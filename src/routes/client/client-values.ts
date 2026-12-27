/** 실행 없이 불변 상수와 요청 설정을 읽는다. 심볼로 스코프·import를 구분한다. */
import ts from 'typescript';
import { createWriteIndex, type WriteIndex } from '../../scan/write-index.ts';
import { declarationOf, packageBindingOf, resolveAlias, symbolAt, unwrap } from '../node/symbols.ts';
import { isNodeTestPath, type NodeProject } from '../node/node-project.ts';
import type { UrlPart } from './url-compose.ts';

/**
 * 최상위 변경 질의 하나(알 수 없는 호출 지점 하나, 색인·변경 표시 지점 하나)가 쓸 수 있는 작업 단위 상한이다.
 *
 * 예전에는 이 값을 프로젝트 전체가 함께 써서, HTTP와 무관한 파일 수만으로 예산이 바닥났다. 지금은 질의마다 새로 채우고,
 * 질의 사이에는 방문 메모(`#mutationVisited`·`#assignmentExpansionVisited`)를 유지해 이미 본 상태는 1단위만 쓴다.
 * 실측에서 질의 하나의 최댓값은 tsograph 비테스트 소스 149파일(2.2 Mi 문자)에서 6,269단위, 합성 5,000파일에서 14단위였다.
 * 값은 예전 전역 예산과 같게 두어, 속성 2만 개 객체 하나를 넘기는 단일 질의 폭주는 예전처럼 끊긴다.
 */
const MAX_MUTATION_QUERY_WORK = 20_000;
/**
 * 분석 소스 UTF-16 코드 단위 하나가 단계(색인, 변경 질의)마다 보태는 작업 단위다.
 *
 * 질의마다 예산을 새로 채워도 단계 전체 작업은 max(질의 상한, 이 값 × 분석 소스 길이)를 넘지 않는다. 그래서 상태
 * projection이 갈라지는 적대 입력에서도 작업 총량이 입력 크기에 선형이다(속성 19,000개 객체를 호출 19,000개가 서로 다른
 * 속성으로 넘기는 765 KB 파일은 이 상한이 없으면 약 3.6억 단위다). 실측 단계 작업은 소스 단위당 tsograph 비테스트 소스 전체
 * 0.48, 가장 무거운 단일 파일 2.54(`value-flow.ts`), fixture 0.03~0.18이었다.
 */
const MUTATION_WORK_PER_SOURCE_UNIT = 8;
/**
 * wrapper 호출 하나를 다시 검사하는 최대 횟수(재검사 회차 수)다. 회차마다 아직 증명된 wrapper 호출을 모두 한 번씩 다시 본다.
 *
 * 예전에는 재검사 총횟수 20,000을 프로젝트 전체가 함께 써서, wrapper 호출이 2만 개를 넘으면 첫 회차만으로 미완이 됐다.
 * 회차는 탈출이 다음 wrapper를 무너뜨리는 사슬 길이만큼만 필요하다. 예전 총횟수 상한 안에서 끝나던 분석은 회차마다 남은
 * 호출이 하나 이상 줄어 199회차를 넘지 않으므로, 200회차는 그런 분석을 모두 그대로 끝낸다. 회차마다 전체 AST를 다시
 * 색인하므로 최악 시간도 예전 상한과 같은 차수다.
 */
const MAX_ESCAPE_RECHECK_ROUNDS = 200;
const MAX_PROJECTION_DEPTH = 16;
/** URL 식 하나를 조각으로 펼칠 때 거치는 최대 단계(`parts`·query 꼬리 판정 호출) 수다. 실제 URL 식은 수십 단계면 끝난다. */
const MAX_URL_PART_STEPS = 4096;
/** 템플릿·`+` 연결 하나가 낼 수 있는 최대 URL 조각 수다. */
const MAX_URL_PARTS = 1024;
/** 템플릿·`+` 연결 하나가 낸 조각의 리터럴 길이(UTF-16 단위) 합 상한이다. 정규 템플릿 상한(2,048자)보다 훨씬 크게 둔다. */
const MAX_URL_LITERAL_LENGTH = 65_536;
type ProjectionKey = string | number;
type ClosedNonClassProof = number | false | undefined;
type NamespaceRuntimeValue = ts.Expression | ts.ClassLikeDeclaration | ts.FunctionDeclaration;
type MutationWork = { readonly kind: 'value'; readonly expression: ts.Expression;
  readonly contentsMayEscape: boolean; readonly projection: readonly ProjectionKey[];
  readonly unresolvedIsIncomplete: boolean; readonly wholeContentsEscape: boolean }
  | { readonly kind: 'capture'; readonly node: ts.Node; readonly projection: readonly ProjectionKey[];
    readonly unresolvedIsIncomplete: boolean; readonly wholeContentsEscape: boolean }
  | { readonly kind: 'callable'; readonly expression: ts.Expression; readonly projection: readonly ProjectionKey[];
    readonly unresolvedIsIncomplete: boolean; readonly wholeContentsEscape: boolean };
interface MutationSource {
  readonly expression: ts.Expression;
  /** null은 rest/computed source라 후속 projection을 보존할 수 없다는 뜻이다. */
  readonly sourceProjection: readonly ProjectionKey[] | null;
  /** null은 dynamic store key라 어느 target projection과도 겹칠 수 있다는 뜻이다. */
  readonly targetProjection: readonly ProjectionKey[] | null;
}
interface ClassSource extends MutationSource {
  readonly mode: 'inherit' | 'value' | 'callable';
  readonly isStatic: boolean;
}
interface ClassReturnRoot {
  readonly targetProjection: readonly ProjectionKey[] | null;
  readonly body: ts.Block;
  readonly mode: 'value' | 'callable';
  readonly isStatic: boolean;
}
interface PendingClassStore {
  readonly target: ts.Expression;
  readonly expression: ts.Expression;
  readonly sourceProjection: readonly ProjectionKey[] | null;
  staticDestinationFound: boolean;
}

/** URL 식 하나를 펼치는 동안 함께 쓰는 작업 예산이다. */
interface UrlPartBudget {
  steps: number;
  /** 단계 예산이나 조각 상한을 넘었는지. 넘으면 URL 전체를 모르는 값으로 본다. */
  exceeded: boolean;
}

/** 설정 변경 분석의 작업 예산이다. 테스트는 작은 값을 주입해 질의 단위 동작을 확인한다. */
export interface ClientMutationBudget {
  /** 최상위 질의 하나가 쓸 수 있는 작업 단위 수다. */
  readonly queryWork: number;
  /** 단계마다 분석 소스 UTF-16 코드 단위 하나가 단계 전체 상한에 보태는 작업 단위 수다. */
  readonly workPerSourceUnit: number;
  /** wrapper 호출 하나를 다시 검사하는 최대 회차 수다. */
  readonly escapeRecheckRounds: number;
}

/** 기본 변경 분석 예산이다. 값의 근거는 각 상수 주석에 있다. */
export const DEFAULT_CLIENT_MUTATION_BUDGET: ClientMutationBudget = {
  queryWork: MAX_MUTATION_QUERY_WORK, workPerSourceUnit: MUTATION_WORK_PER_SOURCE_UNIT,
  escapeRecheckRounds: MAX_ESCAPE_RECHECK_ROUNDS,
};

/** 한 단계(색인 또는 변경 질의)의 누적 작업과, 상한에 한 번이라도 닿았는지다. */
interface MutationPhase { work: number; exhausted: boolean }

/** null은 전개·변경으로 전체 설정을 알 수 없다는 뜻이다. */
export type ClientConfig = ReadonlyMap<string, ts.Expression> | null;
/** 속성 없음(undefined)과 값 미상(null)을 구분한다. */
export type ConfigValue = ts.Expression | undefined | null;

/** 분석 중인 프로젝트의 변경 가능 심볼과 상수 해석기를 소유한다. */
export class ClientValues {
  readonly project: NodeProject;
  readonly mutated = new Set<ts.Symbol>();
  /**
   * 바인딩 자체를 다시 쓰는 자리(`request = other`)의 색인이다. `mutated`는 값의 내용 변경을 따라가므로 본문이 있는 함수
   * 선언의 재대입을 담지 않는다. 래퍼 요약은 이 색인으로 "호출 시점에도 그 함수인지"를 따로 확인한다.
   */
  readonly writes: WriteIndex;
  /**
   * 기본·네임스페이스로 가져온 값이 바뀌거나 밖으로 흘러간 패키지 이름이다(`axios.defaults.baseURL = …`,
   * `axios.interceptors.request.use(…)`). 패키지의 전역 객체는 파일마다 import 심볼이 다르고 설치 여부에 따라 풀리는 선언도
   * 달라서, 심볼이 아니라 패키지 이름으로 모든 파일에 전한다.
   */
  readonly #mutatedPackages = new Set<string>();
  /** 분석하는 소스에 요청 interceptor를 다룰 수 있는 `interceptors` 접근이 있는지다({@link requestInterceptorsSeen}). */
  #requestInterceptorsSeen = false;
  /** 분석하는 소스에 기본 method를 바꿀 수 있는 `defaults` 접근이 있는지다({@link defaultMethodSeen}). */
  #defaultMethodSeen = false;
  readonly #mutatedThisFields = new Set<ts.Symbol>();
  readonly #mutatedPrototypes = new Set<ts.Symbol>();
  #mutationAnalysisIncomplete = false;
  #queryNode: ts.Node | undefined;
  readonly #incompleteCauses = new Set<ts.Node>();
  #unlocatedIncomplete = false;

  /** 원인을 특정하지 못한 provenance나 예산 중단은 전체 범위를 미완으로 둔다. */
  get mutationAnalysisIncomplete(): boolean { return this.#mutationAnalysisIncomplete; }
  set mutationAnalysisIncomplete(value: boolean) {
    this.#mutationAnalysisIncomplete = value;
    if (!value) return;
    if (this.#queryNode === undefined) this.#unlocatedIncomplete = true;
    else this.#incompleteCauses.add(this.#queryNode);
  }

  /** 원문 대신 상대 위치와 원인 수를 노출하며 위치 출력은 고정 상한을 둔다. */
  mutationDiagnostic(): string {
    const locations = [...this.#incompleteCauses].slice(0, 8).map((node) => {
      const location = this.project.locationOf(node);
      return `${location.path}:${location.line}:${location.column}`;
    });
    const count = this.#incompleteCauses.size + (this.#unlocatedIncomplete ? 1 : 0);
    return `causeCount=${count}; positions=${locations.join(',') || 'unavailable'}`
      + (count > locations.length ? `; additionalCauses=${count - locations.length}` : '');
  }
  readonly #assignmentSources = new Map<ts.Symbol, MutationSource[]>();
  readonly #assignmentSourceIndex = new Map<ts.Symbol, Map<string, MutationSource[]>>();
  readonly #classSources = new Map<ts.ClassLikeDeclaration, ClassSource[]>();
  readonly #classSourceIndex = new Map<ts.ClassLikeDeclaration, Map<ts.Expression, Set<string>>>();
  readonly #classReturnRoots = new Map<ts.ClassLikeDeclaration, ClassReturnRoot[]>();
  readonly #materializedClassReturns = new Set<ClassReturnRoot>();
  readonly #unknownMemberStoreSources = new Set<ts.Expression>();
  readonly #subclasses = new Map<ts.ClassLikeDeclaration, Set<ts.ClassLikeDeclaration>>();
  readonly #ownedReceiverCache = new Map<ts.Symbol, Map<string,
    readonly { owner: ts.ClassLikeDeclaration; projection: readonly ProjectionKey[] | null }[]>>();
  readonly #rootClassReferenceCache = new Map<ts.Symbol, readonly ts.ClassLikeDeclaration[]>();
  readonly #ownedRootCacheEligible = new Map<ts.Symbol, boolean>();
  readonly #closedNonClassRoots = new Map<ts.Symbol, number | false>();
  readonly #mutationVisited = new Map<ts.Node, Set<string>>();
  readonly #assignmentExpansionVisited = new Map<ts.Symbol, Set<string>>();
  readonly #queryWorkLimit: number;
  readonly #phaseWorkLimit: number;
  /** 지금 최상위 질의가 쓴 작업 단위다. {@link beginMutationQuery}가 질의마다 0으로 되돌린다. */
  #queryWork = 0;
  /** 색인 단계의 누적 작업이다. 색인이 끝나면 변경 질의 단계의 새 누적으로 바꾼다. */
  #phase: MutationPhase = { work: 0, exhausted: false };
  #classSourceVersion = 0;
  #building = true;
  #bindingGraphComplete = false;

  /**
   * 직접 대입·증감·Object.assign·interceptor 등록의 루트 심볼을 모은다.
   *
   * 색인·변경 표시 패스는 노드 하나를, 뒤따르는 생성·멤버 저장·상속 색인은 항목 하나를 한 질의로 본다.
   */
  constructor(project: NodeProject, includeTests = false, budget: ClientMutationBudget = DEFAULT_CLIENT_MUTATION_BUDGET) {
    this.project = project;
    this.writes = createWriteIndex(project.checker, () => [...project.files].filter(([path]) => includeTests || !isNodeTestPath(path)).map(([, source]) => source));
    this.#queryWorkLimit = budget.queryWork;
    this.#phaseWorkLimit = Math.max(budget.queryWork, budget.workPerSourceUnit * analyzedSourceUnits(project, includeTests));
    const constructions: ts.NewExpression[] = [];
    const classStores: PendingClassStore[] = [];
    const projectClasses = new Set<ts.ClassLikeDeclaration>();
    for (const [path, source] of project.files) {
      if (!includeTests && isNodeTestPath(path)) continue;
      const indexAliases = (node: ts.Node): void => {
        this.beginMutationQuery(node);
        if (ts.isClassLike(node)) projectClasses.add(node);
        if (ts.isPropertyDeclaration(node) && ts.isClassLike(node.parent) && node.initializer !== undefined) {
          const key = staticName(node.name);
          this.#addClassSource(node.parent, key === undefined ? null : [key], node.initializer, [],
            'inherit', staticMember(node));
        }
        if ((ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node)) && ts.isClassLike(node.parent)
          && node.body !== undefined) {
          const key = staticName(node.name);
          this.#addClassReturnRoot(node.parent, key === undefined ? null : [key], node.body,
            ts.isMethodDeclaration(node) ? 'value' : 'callable', staticMember(node));
        }
        if (ts.isConstructorDeclaration(node) && ts.isClassLike(node.parent)) {
          for (const parameter of node.parameters) {
            if (!ts.isIdentifier(parameter.name)) continue;
            const symbol = this.rootSymbol(parameter.name);
            if (symbol !== undefined && parameter.initializer !== undefined) {
              this.#addAssignmentSource(symbol, [], parameter.initializer, []);
            }
            if (ts.isParameterPropertyDeclaration(parameter, node)) {
              this.#addClassSource(node.parent, [parameter.name.text], parameter.name, []);
            }
          }
          if (node.body !== undefined) this.#addClassReturnRoot(node.parent, [], node.body, 'value', false);
        }
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken,
          ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind)) {
          this.#indexAssignmentSources(node.left, node.right);
        }
        if (ts.isForOfStatement(node)) {
          const initializer = node.initializer;
          if (ts.isVariableDeclarationList(initializer)) {
            for (const declaration of initializer.declarations) {
              this.#indexIterationBinding(declaration.name, node.expression);
            }
          } else this.#indexAssignmentSources(initializer, node.expression, null);
        }
        if (ts.isNewExpression(node)) constructions.push(node);
        if (readsMember(project.checker, node, 'interceptors') && !continuesOnlyWith(project.checker, node, 'response', true)) this.#requestInterceptorsSeen = true;
        if (readsMember(project.checker, node, 'defaults') && !continuesOnlyWith(project.checker, node, 'method', false)) this.#defaultMethodSeen = true;
        ts.forEachChild(node, indexAliases);
      };
      indexAliases(source);
    }
    this.#bindingGraphComplete = true;
    for (const construction of constructions) {
      this.beginMutationQuery();
      this.#indexConstructionSources(construction);
    }
    for (const [path, source] of project.files) {
      if (!includeTests && isNodeTestPath(path)) continue;
      const indexStores = (node: ts.Node): void => {
        this.beginMutationQuery(node);
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsToken, ts.SyntaxKind.QuestionQuestionEqualsToken,
          ts.SyntaxKind.BarBarEqualsToken, ts.SyntaxKind.AmpersandAmpersandEqualsToken].includes(node.operatorToken.kind)
          && memberAssignmentTarget(node.left)) {
          this.#collectClassStores(node.left, node.right, [], classStores);
        }
        if (ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer)
          && memberAssignmentTarget(node.initializer)) {
          this.#collectClassStores(node.initializer, node.expression, null, classStores);
        }
        ts.forEachChild(node, indexStores);
      };
      indexStores(source);
    }
    let previousClassSourceVersion: number;
    do {
      previousClassSourceVersion = this.#classSourceVersion;
      for (const store of classStores) {
        this.beginMutationQuery(store.target);
        if (!this.#chargeMutation()) break;
        this.#indexClassStore(store, 'static');
      }
    } while (!this.mutationAnalysisIncomplete && previousClassSourceVersion !== this.#classSourceVersion);
    if (!this.mutationAnalysisIncomplete) for (const store of classStores) {
      this.beginMutationQuery(store.target);
      if (!this.#chargeMutation()) break;
      this.#indexClassStore(store, 'instance');
    }
    if (!this.mutationAnalysisIncomplete) for (const child of projectClasses) {
      const clauses = child.heritageClauses?.filter(clause => clause.token === ts.SyntaxKind.ExtendsKeyword) ?? [];
      if (clauses.length !== 1 || clauses[0]!.types.length !== 1) continue;
      this.beginMutationQuery();
      for (const base of this.#projectClassReferences(clauses[0]!.types[0]!.expression)) {
        const children = this.#subclasses.get(base) ?? new Set();
        children.add(child); this.#subclasses.set(base, children);
      }
    }
    this.#building = false;
    this.#phase = { work: 0, exhausted: false };
    if (!this.mutationAnalysisIncomplete) {
      for (const value of this.#unknownMemberStoreSources) {
        this.beginMutationQuery(value);
        this.markMutated(value, true);
      }
    }
    for (const [path, source] of project.files) {
      if (!includeTests && isNodeTestPath(path)) continue;
      const visit = (node: ts.Node): void => {
        this.beginMutationQuery(node);
        let target: ts.Expression | undefined;
        if (ts.isDeleteExpression(node)) target = node.expression;
        if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment
          && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) this.#markMutationTarget(node.left);
        if (ts.isForOfStatement(node) && !ts.isVariableDeclarationList(node.initializer)) {
          this.#markMutationTarget(node.initializer);
        }
        if (ts.isForInStatement(node) && !ts.isVariableDeclarationList(node.initializer)) {
          this.#markMutationTarget(node.initializer);
        }
        if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)) target = node.operand;
        if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
          if (node.expression.name.text === 'assign' && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object') target = node.arguments[0];
          if (hasInterceptorAccess(node.expression)) target = node.expression.expression;
        }
        // `const d = axios.defaults; d.baseURL = …`: 통째로 꺼낸 `defaults`는 별칭을 거쳐 바뀔 수 있어 그 클라이언트의 변경으로 센다
        // (재검토 2차 H7을 재현하다 찾았다: 별칭으로 바꾼 기본 URL·method가 다른 호출에 전해지지 않았다).
        // 문자열 키의 대괄호 접근(`axios['defaults']`, 상수 키)과 구조 분해(`const { defaults: d } = axios`)로 꺼내도 같다. 예전에는 점
        // 접근만 봐서 `const d = axios['defaults']; d.method = 'post'` 뒤의 `axios('/users')`를 GET으로 확정했다(재검토 3차 H7).
        if (isDefaultsAccess(project.checker, node) && takenAsValue(node)) target = node;
        const destructured = destructuredDefaultsSource(project.checker, node);
        if (destructured !== undefined) this.markMutated(destructured, true, true, false);
        if (target !== undefined) {
          const value = unwrap(target);
          const access = ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value);
          this.markMutated(access ? value.expression : target, access, true, false);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
  }

  #addAssignmentSource(symbol: ts.Symbol, targetProjection: readonly ProjectionKey[] | null,
    expression: ts.Expression, sourceProjection: readonly ProjectionKey[] | null): void {
    const source = { expression, sourceProjection, targetProjection };
    const sources = this.#assignmentSources.get(symbol) ?? [];
    sources.push(source);
    this.#assignmentSources.set(symbol, sources);
    let index = this.#assignmentSourceIndex.get(symbol);
    if (index === undefined) { index = new Map(); this.#assignmentSourceIndex.set(symbol, index); }
    const key = targetProjection === null ? '*' : projectionPath(targetProjection);
    const bucket = index.get(key) ?? [];
    bucket.push(source); index.set(key, bucket);
  }

  #assignmentSourcesFor(symbol: ts.Symbol, projection: readonly ProjectionKey[] | null,
    whole: boolean): readonly MutationSource[] {
    if (whole || projection === null) return this.#assignmentSources.get(symbol) ?? [];
    const index = this.#assignmentSourceIndex.get(symbol);
    if (index === undefined) return [];
    const sources: MutationSource[] = projection.length === 0 ? [] : [...(index.get('*') ?? [])];
    for (let length = 0; length <= projection.length; length++) {
      sources.push(...(index.get(projectionPath(projection.slice(0, length))) ?? []));
    }
    return sources;
  }

  #canCacheOwnedRoot(symbol: ts.Symbol): boolean {
    const cached = this.#ownedRootCacheEligible.get(symbol);
    if (cached !== undefined) return cached;
    let eligible = true;
    for (const source of this.#assignmentSources.get(symbol) ?? []) {
      if (!this.#chargeMutation()) return false;
      if (source.targetProjection?.length !== 0 && !this.#definitelyPrimitive(source.expression)) {
        eligible = false; break;
      }
    }
    if (!this.mutationAnalysisIncomplete) this.#ownedRootCacheEligible.set(symbol, eligible);
    return eligible;
  }

  /** 완성된 binding graph에서 class/instance를 포함하지 않는 닫힌 root만 증명한다. */
  #closedNonClassRoot(symbol: ts.Symbol): boolean {
    if (!this.#bindingGraphComplete || this.mutationAnalysisIncomplete) return false;
    return typeof this.#closedNonClassSymbol(symbol, new Set(), 0) === 'number';
  }

  #closedNonClassSymbol(symbol: ts.Symbol, visiting: Set<ts.Symbol>, depth: number): ClosedNonClassProof {
    if (!this.#chargeMutation() || depth > MAX_PROJECTION_DEPTH) return undefined;
    const cached = this.#closedNonClassRoots.get(symbol);
    if (cached !== undefined) {
      return cached === false || depth + cached <= MAX_PROJECTION_DEPTH ? cached : undefined;
    }
    if (visiting.has(symbol)) {
      this.#closedNonClassRoots.set(symbol, false);
      return false;
    }
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined
      || this.project.pathOf(declaration.getSourceFile()) === undefined) {
      this.#closedNonClassRoots.set(symbol, false);
      return false;
    }
    visiting.add(symbol);
    const initializer = this.#closedNonClassExpression(declaration.initializer, visiting, depth + 1);
    if (typeof initializer !== 'number') {
      visiting.delete(symbol);
      if (initializer === false) this.#closedNonClassRoots.set(symbol, false);
      return initializer;
    }
    let span = 1 + initializer;
    for (const source of this.#assignmentSources.get(symbol) ?? []) {
      if (!this.#chargeMutation()) { visiting.delete(symbol); return undefined; }
      const proof = this.#closedNonClassExpression(source.expression, visiting, depth + 1);
      if (typeof proof !== 'number') {
        visiting.delete(symbol);
        if (proof === false) this.#closedNonClassRoots.set(symbol, false);
        return proof;
      }
      span = Math.max(span, 1 + proof);
    }
    visiting.delete(symbol);
    if (!this.mutationAnalysisIncomplete) this.#closedNonClassRoots.set(symbol, span);
    return span;
  }

  #closedNonClassExpression(expression: ts.Expression, visiting: Set<ts.Symbol>, depth: number): ClosedNonClassProof {
    if (!this.#chargeMutation() || depth > MAX_PROJECTION_DEPTH) return undefined;
    const node = unwrap(expression);
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isBigIntLiteral(node)
      || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword
      || node.kind === ts.SyntaxKind.NullKeyword) return 0;
    if (ts.isIdentifier(node)) {
      const symbol = this.rootSymbol(node);
      if (symbol === undefined) return node.text === 'undefined' ? 0 : false;
      const proof = this.#closedNonClassSymbol(symbol, visiting, depth + 1);
      return typeof proof === 'number' ? 1 + proof : proof;
    }
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return 0;
    if (ts.isConditionalExpression(node)) {
      const whenTrue = this.#closedNonClassExpression(node.whenTrue, visiting, depth + 1);
      if (typeof whenTrue !== 'number') return whenTrue;
      const whenFalse = this.#closedNonClassExpression(node.whenFalse, visiting, depth + 1);
      return typeof whenFalse === 'number' ? 1 + Math.max(whenTrue, whenFalse) : whenFalse;
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
      const left = this.#closedNonClassExpression(node.left, visiting, depth + 1);
      if (typeof left !== 'number') return left;
      const right = this.#closedNonClassExpression(node.right, visiting, depth + 1);
      return typeof right === 'number' ? 1 + Math.max(left, right) : right;
    }
    if (ts.isObjectLiteralExpression(node)) {
      let span = 0;
      for (const property of node.properties) {
        if (!this.#chargeMutation()) return undefined;
        let proof: ClosedNonClassProof;
        if (ts.isPropertyAssignment(property)) {
          proof = this.#closedNonClassExpression(property.initializer, visiting, depth + 1);
        } else if (ts.isShorthandPropertyAssignment(property)) {
          proof = this.#closedNonClassExpression(property.name, visiting, depth + 1);
        } else if (ts.isSpreadAssignment(property)) {
          proof = this.#closedNonClassExpression(property.expression, visiting, depth + 1);
        } else if (ts.isMethodDeclaration(property)) {
          span = Math.max(span, 1); continue;
        } else return false;
        if (typeof proof !== 'number') return proof;
        span = Math.max(span, 1 + proof);
      }
      return span;
    }
    if (ts.isArrayLiteralExpression(node)) {
      let span = 0;
      for (const element of node.elements) {
        if (!this.#chargeMutation()) return undefined;
        if (ts.isOmittedExpression(element)) { span = Math.max(span, 1); continue; }
        const proof = this.#closedNonClassExpression(ts.isSpreadElement(element) ? element.expression : element,
          visiting, depth + 1);
        if (typeof proof !== 'number') return proof;
        span = Math.max(span, 1 + proof);
      }
      return span;
    }
    return false;
  }

  /** immutable assignment edge만 symbol/state별로 한 번 확장한다. */
  #claimAssignmentExpansion(symbol: ts.Symbol, state: string): boolean {
    let states = this.#assignmentExpansionVisited.get(symbol);
    if (states?.has(state) === true) return false;
    if (states === undefined) { states = new Set(); this.#assignmentExpansionVisited.set(symbol, states); }
    states.add(state);
    return true;
  }

  #addClassSource(owner: ts.ClassLikeDeclaration, targetProjection: readonly ProjectionKey[] | null,
    expression: ts.Expression, sourceProjection: readonly ProjectionKey[] | null,
    mode: ClassSource['mode'] = 'inherit', isStatic = false): void {
    let byExpression = this.#classSourceIndex.get(owner);
    if (byExpression === undefined) { byExpression = new Map(); this.#classSourceIndex.set(owner, byExpression); }
    let states = byExpression.get(expression);
    if (states === undefined) { states = new Set(); byExpression.set(expression, states); }
    const state = `${mode}:${isStatic ? 'static' : 'instance'}:${classSourceProjection(targetProjection)}:${classSourceProjection(sourceProjection)}`;
    if (states.has(state)) return;
    states.add(state);
    const sources = this.#classSources.get(owner) ?? [];
    sources.push({ expression, sourceProjection, targetProjection, mode, isStatic });
    this.#classSources.set(owner, sources);
    this.#classSourceVersion++;
  }

  #addClassReturnRoot(owner: ts.ClassLikeDeclaration, targetProjection: readonly ProjectionKey[] | null,
    body: ts.Block, mode: ClassReturnRoot['mode'], isStatic: boolean): void {
    const roots = this.#classReturnRoots.get(owner) ?? [];
    roots.push({ targetProjection, body, mode, isStatic });
    this.#classReturnRoots.set(owner, roots);
  }

  /** nested callable을 실행했다고 가정하지 않고 member 자체의 direct return만 class source로 수집한다. */
  #indexClassReturns(owner: ts.ClassLikeDeclaration, root: ClassReturnRoot): void {
    const { targetProjection, body, mode, isStatic } = root;
    const pending: ts.Node[] = [body];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const current = pending.pop()!;
      if (ts.isReturnStatement(current) && current.expression !== undefined) {
        this.#addClassSource(owner, targetProjection, current.expression, [], mode, isStatic);
        continue;
      }
      if (current !== body && (ts.isFunctionLike(current) || ts.isClassLike(current))) continue;
      ts.forEachChild(current, child => {
        if (ts.isStatement(child) || ts.isBlock(child) || ts.isCaseBlock(child)
          || ts.isCaseClause(child) || ts.isDefaultClause(child) || ts.isCatchClause(child)) pending.push(child);
      });
    }
  }

  /** destructuring store를 static/instance closure에서 공유할 leaf로 한 번만 펼친다. */
  #collectClassStores(target: ts.Expression, source: ts.Expression,
    initialProjection: readonly ProjectionKey[] | null, stores: PendingClassStore[]): void {
    const pending: { readonly target: ts.Expression; readonly expression: ts.Expression;
      readonly sourceProjection: readonly ProjectionKey[] | null }[] = [
      { target, expression: source, sourceProjection: initialProjection },
    ];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const item = pending.pop()!;
      const current = unwrap(item.target);
      if (ts.isObjectLiteralExpression(current)) {
        for (const property of current.properties) {
          if (!this.#chargeMutation()) return;
          if (ts.isSpreadAssignment(property)) {
            pending.push({ target: property.expression, expression: item.expression, sourceProjection: null });
            continue;
          }
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
          const key = property.name === undefined ? undefined : staticName(property.name);
          pending.push({ target: ts.isPropertyAssignment(property) ? property.initializer : property.name,
            expression: item.expression, sourceProjection: item.sourceProjection === null || key === undefined
              ? null : [...item.sourceProjection, key] });
        }
        continue;
      }
      if (ts.isArrayLiteralExpression(current)) {
        for (let index = 0; index < current.elements.length; index++) {
          if (!this.#chargeMutation()) return;
          const element = current.elements[index]!;
          if (ts.isOmittedExpression(element)) continue;
          const rest = ts.isSpreadElement(element);
          pending.push({ target: rest ? element.expression : element, expression: item.expression,
            sourceProjection: rest || item.sourceProjection === null ? null : [...item.sourceProjection, index] });
        }
        continue;
      }
      if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        pending.push({ target: current.left, expression: item.expression, sourceProjection: item.sourceProjection });
        pending.push({ target: current.left, expression: current.right, sourceProjection: [] });
        continue;
      }
      stores.push({ target: current, expression: item.expression, sourceProjection: item.sourceProjection,
        staticDestinationFound: false });
    }
  }

  /** static source closure 뒤에만 instance destination과 unknown fallback을 확정한다. */
  #indexClassStore(store: PendingClassStore, phase: 'static' | 'instance'): void {
    const destinations = this.#classDestinations(store.target, phase);
    if (phase === 'static' && destinations.length > 0) store.staticDestinationFound = true;
    for (const destination of destinations) {
      this.#addClassSource(destination.owner, destination.projection, store.expression, store.sourceProjection,
        'inherit', destination.isStatic);
    }
    if (phase === 'instance' && destinations.length === 0 && !store.staticDestinationFound
      && (ts.isPropertyAccessExpression(store.target) || ts.isElementAccessExpression(store.target))
      && !this.#closedLocalMemberReceiver(store.target.expression)) {
      this.#unknownMemberStoreSources.add(store.expression);
    }
  }

  #classDestinations(expression: ts.Expression, phase: 'static' | 'instance'): readonly {
    readonly owner: ts.ClassLikeDeclaration; readonly projection: readonly ProjectionKey[] | null;
    readonly isStatic: boolean;
  }[] {
    const destinations: { owner: ts.ClassLikeDeclaration; projection: readonly ProjectionKey[] | null;
      isStatic: boolean }[] = [];
    if (phase === 'static') {
      let staticCandidate = unwrap(expression);
      const staticProjection: ProjectionKey[] = [];
      while (ts.isPropertyAccessExpression(staticCandidate) || ts.isElementAccessExpression(staticCandidate)) {
        const key = accessKey(staticCandidate);
        if (key === undefined) break;
        staticProjection.unshift(key);
        const receiver = unwrap(staticCandidate.expression);
        const owners = this.#projectClassReferences(receiver);
        if (owners.length > 0) {
          for (const owner of owners) destinations.push({ owner, projection: [...staticProjection], isStatic: true });
          break;
        }
        staticCandidate = receiver;
      }
      return destinations;
    }
    let current = unwrap(expression);
    const projection: ProjectionKey[] = [];
    let dynamic = false;
    while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      const key = accessKey(current);
      if (key === undefined) dynamic = true;
      else {
        projection.unshift(key);
        if (projection.length > MAX_PROJECTION_DEPTH) {
          this.mutationAnalysisIncomplete = true; return [];
        }
      }
      current = unwrap(current.expression);
    }
    for (const destination of this.#ownedClassReceivers(current, dynamic ? null : projection)) {
      destinations.push({ ...destination, isStatic: false });
    }
    return destinations;
  }

  #closedLocalMemberReceiver(expression: ts.Expression): boolean {
    const receiver = unwrap(expression);
    if (ts.isObjectLiteralExpression(receiver) || ts.isArrayLiteralExpression(receiver)) return true;
    if (!ts.isIdentifier(receiver)) return false;
    const symbol = this.rootSymbol(receiver);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined
      || !ts.isVariableDeclarationList(declaration.parent)
      || (declaration.parent.flags & ts.NodeFlags.Const) === 0) return false;
    const initializer = unwrap(declaration.initializer);
    return ts.isObjectLiteralExpression(initializer) || ts.isArrayLiteralExpression(initializer);
  }

  /** 완성된 assignment graph에서 this/new/container alias의 class receiver와 남은 member path를 찾는다. */
  #ownedClassReceivers(expression: ts.Expression, initialProjection: readonly ProjectionKey[] | null): readonly {
    readonly owner: ts.ClassLikeDeclaration; readonly projection: readonly ProjectionKey[] | null;
  }[] {
    const root = unwrap(expression);
    const cacheSymbol = ts.isIdentifier(root) ? this.rootSymbol(root) : undefined;
    const cacheKey = initialProjection === null ? '*' : projectionPath(initialProjection);
    const cached = cacheSymbol === undefined ? undefined : this.#ownedReceiverCache.get(cacheSymbol)?.get(cacheKey);
    if (cached !== undefined) return cached;
    if (cacheSymbol !== undefined && this.#canCacheOwnedRoot(cacheSymbol)) {
      const closed = this.#closedNonClassRoot(cacheSymbol);
      if (this.mutationAnalysisIncomplete) return [];
      if (closed) {
        let byPath = this.#ownedReceiverCache.get(cacheSymbol);
        if (byPath === undefined) { byPath = new Map(); this.#ownedReceiverCache.set(cacheSymbol, byPath); }
        byPath.set(cacheKey, []);
        return [];
      }
    }
    const pending = [{ expression, projection: initialProjection, depth: 0 }];
    const visited = new Map<ts.Node, Set<string>>();
    const results: { owner: ts.ClassLikeDeclaration; projection: readonly ProjectionKey[] | null }[] = [];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return results;
      const item = pending.pop()!;
      if (item.depth > MAX_PROJECTION_DEPTH) {
        this.mutationAnalysisIncomplete = true; return results;
      }
      const current = unwrap(item.expression);
      const state = item.projection === null ? '*'
        : item.projection.map(projectionState).join('/');
      let states = visited.get(current);
      if (states?.has(state) === true) continue;
      if (states === undefined) { states = new Set(); visited.set(current, states); }
      states.add(state);
      if (current.kind === ts.SyntaxKind.ThisKeyword) {
        const owner = lexicalThisClass(current);
        if (owner !== undefined) results.push({ owner, projection: item.projection });
        continue;
      }
      if (ts.isNewExpression(current)) {
        for (const owner of this.#constructedClasses(current)) results.push({ owner, projection: item.projection });
        continue;
      }
      if (ts.isConditionalExpression(current)) {
        pending.push({ expression: current.whenTrue, projection: item.projection, depth: item.depth + 1 },
          { expression: current.whenFalse, projection: item.projection, depth: item.depth + 1 });
        continue;
      }
      if (ts.isBinaryExpression(current) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(current.operatorToken.kind)) {
        if (current.operatorToken.kind !== ts.SyntaxKind.CommaToken) pending.push({
          expression: current.left, projection: item.projection, depth: item.depth + 1,
        });
        pending.push({ expression: current.right, projection: item.projection, depth: item.depth + 1 });
        continue;
      }
      if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
        const key = accessKey(current);
        pending.push({ expression: current.expression,
          projection: key === undefined || item.projection === null ? null : [key, ...item.projection],
          depth: item.depth + 1 });
        continue;
      }
      if (ts.isObjectLiteralExpression(current)) {
        const key = item.projection?.[0];
        const rest = item.projection === null ? null : item.projection.slice(1);
        for (const property of current.properties) {
          if (!this.#chargeMutation()) return results;
          if (ts.isSpreadAssignment(property)) {
            pending.push({ expression: property.expression, projection: item.projection, depth: item.depth + 1 });
            continue;
          }
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
          const name = property.name === undefined ? undefined : staticName(property.name);
          if (item.projection !== null && property.name !== undefined && !ts.isComputedPropertyName(property.name)
            && name !== String(key)) continue;
          pending.push({ expression: ts.isPropertyAssignment(property) ? property.initializer : property.name,
            projection: rest, depth: item.depth + 1 });
        }
        continue;
      }
      if (ts.isArrayLiteralExpression(current)) {
        if (item.projection === null) {
          for (const element of current.elements) {
            if (!this.#chargeMutation()) return results;
            if (!ts.isOmittedExpression(element)) pending.push({
              expression: ts.isSpreadElement(element) ? element.expression : element,
              projection: null, depth: item.depth + 1,
            });
          }
          continue;
        }
        const key = item.projection[0];
        const index = typeof key === 'number' ? key : key === undefined ? undefined : arrayIndexKey(key);
        if (index === undefined) continue;
        let uncertainIndex = false;
        for (let position = 0; position < current.elements.length && position <= index; position++) {
          if (!this.#chargeMutation()) return results;
          if (ts.isSpreadElement(current.elements[position]!)) { uncertainIndex = true; break; }
        }
        if (uncertainIndex) {
          pending.push({ expression: current, projection: null, depth: item.depth + 1 });
          continue;
        }
        const element = current.elements[index];
        if (element !== undefined && !ts.isOmittedExpression(element)) pending.push({
          expression: ts.isSpreadElement(element) ? element.expression : element,
          projection: item.projection.slice(1), depth: item.depth + 1,
        });
        continue;
      }
      if (!ts.isIdentifier(current)) continue;
      const symbol = this.rootSymbol(current);
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
        pending.push({ expression: declaration.initializer, projection: item.projection, depth: item.depth + 1 });
      } else if (declaration !== undefined && ts.isBindingElement(declaration)) {
        for (const source of bindingSources(declaration)) pending.push({ expression: source.expression,
          projection: source.projection === null || item.projection === null
            ? null : [...source.projection, ...item.projection], depth: item.depth + 1 });
      }
      if (symbol !== undefined) for (const source of this.#assignmentSourcesFor(symbol, item.projection,
        item.projection === null)) {
        let projection = item.projection === null ? source.sourceProjection
          : provenanceProjection(source, item.projection, false);
        if (projection !== undefined && (source.sourceProjection === null || source.targetProjection === null)) {
          projection = null;
        }
        if (projection !== undefined) pending.push({ expression: source.expression,
          projection, depth: item.depth + 1 });
      }
    }
    if (cacheSymbol !== undefined) {
      let byPath = this.#ownedReceiverCache.get(cacheSymbol);
      if (byPath === undefined) { byPath = new Map(); this.#ownedReceiverCache.set(cacheSymbol, byPath); }
      byPath.set(cacheKey, results);
    }
    return results;
  }

  /** 직접 project-class new의 인자를 constructor parameter source에 보수적으로 합친다. */
  #indexConstructionSources(allocation: ts.NewExpression): void {
    const args = allocation.arguments ?? [];
    for (const owner of this.#constructedClasses(allocation)) {
      const constructor = owner.members.find(ts.isConstructorDeclaration);
      if (constructor === undefined) continue;
      for (let index = 0; index < constructor.parameters.length; index++) {
        if (!this.#chargeMutation()) return;
        const parameter = constructor.parameters[index]!;
        if (!ts.isIdentifier(parameter.name)) continue;
        const symbol = this.rootSymbol(parameter.name);
        if (symbol === undefined) continue;
        const argument = args[index];
        if (argument !== undefined && !ts.isSpreadElement(argument)) {
          this.#addAssignmentSource(symbol, [], argument, []);
        } else {
          for (const candidate of args) if (ts.isSpreadElement(candidate)) {
            this.#addAssignmentSource(symbol, [], candidate.expression, null);
          }
        }
      }
    }
  }

  #constructedClasses(allocation: ts.NewExpression): readonly ts.ClassLikeDeclaration[] {
    return this.#projectClassReferences(allocation.expression);
  }

  /** project-owned mutable/conditional class values의 가능한 class source를 bounded하게 합친다. */
  #projectClassReferences(expression: ts.Expression): readonly ts.ClassLikeDeclaration[] {
    const initial = unwrap(expression);
    const cacheSymbol = ts.isIdentifier(initial) ? this.rootSymbol(initial) : undefined;
    if (this.#building && cacheSymbol !== undefined) {
      const closed = this.#closedNonClassRoot(cacheSymbol);
      if (this.mutationAnalysisIncomplete || closed) return [];
    }
    const cached = this.#building || this.mutationAnalysisIncomplete || cacheSymbol === undefined
      ? undefined : this.#rootClassReferenceCache.get(cacheSymbol);
    if (cached !== undefined) return cached;
    const incompleteBefore = this.mutationAnalysisIncomplete;
    const pending: { expression: ts.Expression; projection: readonly ProjectionKey[] | null; depth: number }[] = [
      { expression, projection: [], depth: 0 },
    ];
    const visited = new Map<ts.Node, Set<string>>();
    const classes = new Set<ts.ClassLikeDeclaration>();
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return [...classes];
      const item = pending.pop()!;
      if (item.depth > MAX_PROJECTION_DEPTH) {
        this.mutationAnalysisIncomplete = true; return [...classes];
      }
      const current = unwrap(item.expression);
      const state = item.projection === null ? '*' : item.projection.map(projectionState).join('/');
      let states = visited.get(current);
      if (states?.has(state) === true) continue;
      if (states === undefined) { states = new Set(); visited.set(current, states); }
      states.add(state);
      if (ts.isClassExpression(current) && this.project.pathOf(current.getSourceFile()) !== undefined) {
        if (item.projection === null || item.projection.length === 0) classes.add(current);
        else for (const source of this.#staticClassProjectedSources(current, item.projection)) pending.push({
          expression: source.expression, projection: source.projection, depth: item.depth + 1,
        });
        continue;
      }
      if (ts.isConditionalExpression(current)) {
        pending.push({ expression: current.whenTrue, projection: item.projection, depth: item.depth + 1 },
          { expression: current.whenFalse, projection: item.projection, depth: item.depth + 1 });
        continue;
      }
      if (ts.isBinaryExpression(current) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(current.operatorToken.kind)) {
        if (current.operatorToken.kind !== ts.SyntaxKind.CommaToken) {
          pending.push({ expression: current.left, projection: item.projection, depth: item.depth + 1 });
        }
        pending.push({ expression: current.right, projection: item.projection, depth: item.depth + 1 });
        continue;
      }
      if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
        const key = accessKey(current);
        if (key !== undefined) pending.push({ expression: current.expression,
          projection: item.projection === null ? null : [key, ...item.projection], depth: item.depth + 1 });
        continue;
      }
      if (ts.isObjectLiteralExpression(current) && (item.projection === null || item.projection.length > 0)) {
        const key = item.projection?.[0];
        const rest = item.projection === null ? null : item.projection.slice(1);
        for (const property of current.properties) {
          if (!this.#chargeMutation()) return [...classes];
          if (ts.isSpreadAssignment(property)) {
            pending.push({ expression: property.expression, projection: item.projection, depth: item.depth + 1 });
            continue;
          }
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
          const name = property.name === undefined ? undefined : staticName(property.name);
          if (item.projection !== null && property.name !== undefined && !ts.isComputedPropertyName(property.name)
            && name !== String(key)) continue;
          pending.push({ expression: ts.isPropertyAssignment(property) ? property.initializer : property.name,
            projection: rest, depth: item.depth + 1 });
        }
        continue;
      }
      if (ts.isArrayLiteralExpression(current) && (item.projection === null || item.projection.length > 0)) {
        if (item.projection === null) {
          for (const element of current.elements) {
            if (!this.#chargeMutation()) return [...classes];
            if (!ts.isOmittedExpression(element)) pending.push({
              expression: ts.isSpreadElement(element) ? element.expression : element,
              projection: null, depth: item.depth + 1,
            });
          }
          continue;
        }
        const [key, ...rest] = item.projection;
        const index = typeof key === 'number' ? key : key === undefined ? undefined : arrayIndexKey(key);
        if (index !== undefined) {
          let uncertainIndex = false;
          for (let position = 0; position < current.elements.length && position <= index; position++) {
            if (!this.#chargeMutation()) return [...classes];
            if (ts.isSpreadElement(current.elements[position]!)) { uncertainIndex = true; break; }
          }
          if (uncertainIndex) {
            pending.push({ expression: current, projection: null, depth: item.depth + 1 });
            continue;
          }
          const element = current.elements[index];
          if (element !== undefined && !ts.isOmittedExpression(element)) pending.push({
            expression: ts.isSpreadElement(element) ? element.expression : element,
            projection: rest, depth: item.depth + 1,
          });
        }
        continue;
      }
      if (!ts.isIdentifier(current)) continue;
      const namespaceValues = this.#namespaceProjectedValues(current, item.projection ?? [], item.projection === null);
      if (namespaceValues !== undefined) {
        for (const value of namespaceValues) {
          if (ts.isClassLike(value.node)) {
            if (value.projection.length === 0) classes.add(value.node);
            else for (const source of this.#staticClassProjectedSources(value.node, value.projection)) pending.push({
              expression: source.expression, projection: source.projection, depth: item.depth + 1,
            });
          } else if (ts.isExpression(value.node)) pending.push({ expression: value.node,
            projection: value.projection, depth: item.depth + 1 });
        }
        continue;
      }
      const shorthand = ts.isShorthandPropertyAssignment(current.parent)
        ? this.project.checker.getShorthandAssignmentValueSymbol(current.parent) : undefined;
      const raw = shorthand ?? symbolAt(this.project.checker, current);
      const symbol = raw === undefined ? undefined : resolveAlias(this.project.checker, raw);
      if (symbol === undefined) continue;
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
      if (declaration === undefined || this.project.pathOf(declaration.getSourceFile()) === undefined) continue;
      if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) {
        if (item.projection === null || item.projection.length === 0) classes.add(declaration);
        else for (const source of this.#staticClassProjectedSources(declaration, item.projection)) pending.push({
          expression: source.expression, projection: source.projection, depth: item.depth + 1,
        });
        continue;
      }
      if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
        pending.push({ expression: declaration.initializer, projection: item.projection, depth: item.depth + 1 });
      } else if (ts.isBindingElement(declaration)) {
        for (const source of bindingSources(declaration)) pending.push({ expression: source.expression,
          projection: source.projection === null || item.projection === null
            ? null : [...source.projection, ...item.projection],
          depth: item.depth + 1 });
      }
      for (const source of this.#assignmentSourcesFor(symbol, item.projection, false)) {
        let projection = item.projection === null
          ? source.targetProjection?.length === 0 ? source.sourceProjection : undefined
          : provenanceProjection(source, item.projection, false);
        if (projection !== undefined && (source.sourceProjection === null || source.targetProjection === null)) {
          projection = null;
        }
        if (projection !== undefined) pending.push({ expression: source.expression,
          projection, depth: item.depth + 1 });
      }
    }
    const result = [...classes];
    if (!this.#building && !incompleteBefore && !this.mutationAnalysisIncomplete && cacheSymbol !== undefined) {
      this.#rootClassReferenceCache.set(cacheSymbol, result);
    }
    return result;
  }

  /** 타입 주석이 namespace의 runtime 수신자 출처를 대신하지 못하게 한다. */
  #namespaceValue(expression: ts.Expression): boolean {
    return this.#namespaceModule(expression) !== undefined;
  }

  #namespaceModule(expression: ts.Expression): ts.Symbol | undefined {
    let current = unwrap(expression);
    const visited = new Set<ts.Symbol>();
    for (let depth = 0; depth <= MAX_PROJECTION_DEPTH; depth++) {
      if (!this.#chargeMutation() || !ts.isIdentifier(current)) return undefined;
      const symbol = symbolAt(this.project.checker, current);
      if (symbol === undefined || visited.has(symbol)) return undefined;
      visited.add(symbol);
      const declaration = symbol.declarations?.[0];
      if (declaration !== undefined && ts.isNamespaceImport(declaration)) {
        return declaration.parent.isTypeOnly ? undefined : resolveAlias(this.project.checker, symbol);
      }
      if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined
        || (declaration.parent.flags & ts.NodeFlags.Const) === 0
        || this.project.pathOf(declaration.getSourceFile()) === undefined) return undefined;
      current = unwrap(declaration.initializer);
    }
    this.mutationAnalysisIncomplete = true;
    return undefined;
  }

  #namespaceProjectedValues(expression: ts.Expression, projection: readonly ProjectionKey[], whole: boolean):
    readonly { readonly node: NamespaceRuntimeValue; readonly projection: readonly ProjectionKey[] }[] | undefined {
    const module = this.#namespaceModule(expression);
    if (module === undefined) return undefined;
    const exports = this.project.checker.getExportsOfModule(module);
    const selected = projection.length === 0
      ? whole ? exports : []
      : exports.filter(symbol => symbol.getName() === String(projection[0]));
    const rest = projection.length === 0 ? [] : projection.slice(1);
    const values: { node: NamespaceRuntimeValue; projection: readonly ProjectionKey[] }[] = [];
    for (const exported of selected) {
      if (!this.#chargeMutation()) return values;
      const symbol = resolveAlias(this.project.checker, exported);
      const declaration = symbol.valueDeclaration ?? symbol.declarations?.find(candidate =>
        ts.isVariableDeclaration(candidate) || ts.isBindingElement(candidate) || ts.isFunctionDeclaration(candidate)
        || ts.isClassDeclaration(candidate) || ts.isExportAssignment(candidate));
      if (declaration === undefined) continue;
      if (ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)) {
        values.push({ node: declaration.name, projection: rest });
      } else if (ts.isBindingElement(declaration) && ts.isIdentifier(declaration.name)) {
        values.push({ node: declaration.name, projection: rest });
      } else if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) {
        values.push({ node: declaration, projection: rest });
      } else if (ts.isExportAssignment(declaration)) values.push({ node: declaration.expression, projection: rest });
    }
    return values;
  }

  /** assignment pattern leaf와 RHS projection을 같은 immutable provenance edge로 기록한다. */
  #indexAssignmentSources(target: ts.Expression, source: ts.Expression,
    initialProjection: readonly ProjectionKey[] | null = []): void {
    const pending: { readonly target: ts.Expression; readonly source: ts.Expression;
      readonly sourceProjection: readonly ProjectionKey[] | null }[] = [
      { target, source, sourceProjection: initialProjection },
    ];
    const visited = new Map<ts.Node, Set<string>>();
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const item = pending.pop()!;
      const current = unwrap(item.target);
      if (item.sourceProjection !== null && item.sourceProjection.length > MAX_PROJECTION_DEPTH) {
        this.mutationAnalysisIncomplete = true; return;
      }
      const projectionKey = item.sourceProjection === null ? '*'
        : item.sourceProjection.map(projectionState).join('/');
      let states = visited.get(current);
      if (states?.has(projectionKey) === true) continue;
      if (states === undefined) { states = new Set(); visited.set(current, states); }
      states.add(projectionKey);
      if (ts.isObjectLiteralExpression(current)) {
        for (const property of current.properties) {
          if (!this.#chargeMutation()) return;
          if (ts.isSpreadAssignment(property)) {
            pending.push({ target: property.expression, source: item.source, sourceProjection: null });
            continue;
          }
          if (!ts.isPropertyAssignment(property) && !ts.isShorthandPropertyAssignment(property)) continue;
          const key = property.name === undefined ? undefined : staticName(property.name);
          const projection = item.sourceProjection === null || key === undefined
            ? null : [...item.sourceProjection, key];
          pending.push({ target: ts.isPropertyAssignment(property) ? property.initializer : property.name,
            source: item.source, sourceProjection: projection });
        }
        continue;
      }
      if (ts.isArrayLiteralExpression(current)) {
        for (let index = 0; index < current.elements.length; index++) {
          if (!this.#chargeMutation()) return;
          const element = current.elements[index]!;
          if (ts.isOmittedExpression(element)) continue;
          const rest = ts.isSpreadElement(element);
          pending.push({ target: rest ? element.expression : element, source: item.source,
            sourceProjection: rest || item.sourceProjection === null
              ? null : [...item.sourceProjection, index] });
        }
        continue;
      }
      if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        pending.push({ target: current.left, source: item.source, sourceProjection: item.sourceProjection });
        pending.push({ target: current.left, source: current.right, sourceProjection: [] });
        continue;
      }
      const destination = this.#assignmentDestination(current);
      if (destination === undefined) continue;
      this.#addAssignmentSource(destination.symbol, destination.projection, item.source, item.sourceProjection);
    }
  }

  /** property/index store의 root symbol과 static target path를 분리한다. */
  #assignmentDestination(expression: ts.Expression): {
    readonly symbol: ts.Symbol; readonly projection: readonly ProjectionKey[] | null;
  } | undefined {
    let current = unwrap(expression);
    const projection: ProjectionKey[] = [];
    let dynamic = false;
    while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
      const key = accessKey(current);
      if (key === undefined) dynamic = true;
      else {
        projection.unshift(key);
        if (projection.length > MAX_PROJECTION_DEPTH) {
          this.mutationAnalysisIncomplete = true; return undefined;
        }
      }
      current = unwrap(current.expression);
    }
    if (!ts.isIdentifier(current)) return undefined;
    const symbol = this.rootSymbol(current);
    return symbol === undefined ? undefined : { symbol, projection: dynamic ? null : projection };
  }

  /** for-of binding은 iteration protocol이 재색인하므로 iterable 전체를 보수적 source로 둔다. */
  #indexIterationBinding(name: ts.BindingName, source: ts.Expression): void {
    const pending: ts.BindingName[] = [name];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const current = pending.pop()!;
      if (ts.isIdentifier(current)) {
        const symbol = this.rootSymbol(current);
        if (symbol !== undefined) {
          this.#addAssignmentSource(symbol, [], source, null);
        }
        continue;
      }
      if (ts.isObjectBindingPattern(current)) {
        for (const element of current.elements) pending.push(element.name);
      } else {
        for (const element of current.elements) if (ts.isBindingElement(element)) pending.push(element.name);
      }
    }
  }

  /**
   * 최상위 변경 질의 하나를 시작한다: 알 수 없는 호출의 인자·수신자, `new` 인자, tagged template, 색인·변경 표시 지점 하나.
   *
   * 질의 예산만 새로 채운다. 단계 누적과 방문 메모는 그대로라 같은 상태를 다시 보는 질의는 거의 작업을 쓰지 않는다.
   */
  beginMutationQuery(node?: ts.Node): void { this.#queryWork = 0; this.#queryNode = node; }

  /**
   * 작업 한 단위를 쓴다. 질의 예산이나 단계 상한을 넘으면 그 단계의 남은 작업을 멈추고 분석 전체를 미완으로 둔다.
   *
   * 끊긴 질의가 무엇을 바꿀 수 있었는지는 증명하지 못한다(남은 작업 목록의 루트만 표시하면 별칭의 별칭을 놓친다). 그래서
   * 그 질의만 좁혀 표시하지 않고, 예전 전역 예산을 다 썼을 때처럼 모든 클라이언트·설정을 dynamic으로 둔다.
   */
  #chargeMutation(): boolean {
    const phase = this.#phase;
    if (phase.exhausted || phase.work >= this.#phaseWorkLimit || this.#queryWork >= this.#queryWorkLimit) {
      phase.exhausted = true;
      this.mutationAnalysisIncomplete = true;
      return false;
    }
    phase.work++;
    this.#queryWork++;
    return true;
  }

  /** 대입 pattern은 값 projection이 아니라 실제로 쓰이는 receiver/binding을 순회한다. */
  #markMutationTarget(expression: ts.Expression): void {
    const pending = [expression];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const current = unwrap(pending.pop()!);
      let states = this.#mutationVisited.get(current);
      if (states?.has('target') === true) continue;
      if (states === undefined) { states = new Set(); this.#mutationVisited.set(current, states); }
      states.add('target');
      if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
        this.markMutated(current.expression, true, true, false); continue;
      }
      if (ts.isObjectLiteralExpression(current)) {
        for (const property of current.properties) {
          if (!this.#chargeMutation()) return;
          if (ts.isPropertyAssignment(property)) pending.push(property.initializer);
          else if (ts.isShorthandPropertyAssignment(property)) pending.push(property.name);
          else if (ts.isSpreadAssignment(property)) pending.push(property.expression);
        }
        continue;
      }
      if (ts.isArrayLiteralExpression(current)) {
        for (const element of current.elements) {
          if (!this.#chargeMutation()) return;
          if (!ts.isOmittedExpression(element)) pending.push(ts.isSpreadElement(element) ? element.expression : element);
        }
        continue;
      }
      if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        pending.push(current.left); continue;
      }
      this.markMutated(current, false, true, false);
    }
  }

  /**
   * 변경된 값이 패키지의 기본·네임스페이스 가져오기면 그 패키지를 변경된 것으로 적는다.
   *
   * @param identifier 변경된 값을 가리키는 식별자
   */
  #notePackageMutation(identifier: ts.Identifier): void {
    const binding = packageBindingOf(this.project.checker, identifier);
    if (binding !== undefined && (binding.name === 'default' || binding.name === '*')) this.#mutatedPackages.add(binding.module);
  }

  /**
   * 패키지의 전역 객체(기본·네임스페이스 가져오기)가 프로젝트 어디선가 바뀌거나 밖으로 흘러갔는지 본다.
   *
   * @param module 패키지 이름
   * @returns 바뀔 수 있으면 true
   */
  packageIsMutated(module: string): boolean {
    return this.#mutatedPackages.has(module);
  }

  /**
   * 프로젝트가 요청 interceptor를 등록할 수 있는지다. `interceptors` 속성을 읽는 자리(응답 쪽 `interceptors.response`만 쓰는
   * 접근은 제외)가 분석하는 소스에 하나라도 있으면 true다. 요청 interceptor는 config를 통째로 바꿔 돌려줄 수 있어
   * (`(c) => ({ ...c, url: '/other', method: 'post' })`) 변경·유출된 클라이언트의 호출은 URL뿐 아니라 method도 선언대로라고
   * 볼 수 없다.
   */
  get requestInterceptorsSeen(): boolean { return this.#requestInterceptorsSeen; }

  /**
   * 프로젝트가 axios의 기본 method를 바꿀 수 있는지다(`local.defaults.method = 'post'` 뒤의 `axios('/users')`는 POST다).
   * `defaults` 속성을 읽는 자리 가운데 `method`가 아닌 이름 있는 속성으로 바로 이어지는 접근(`defaults.baseURL`·
   * `defaults.headers`)을 뺀 것 — `defaults.method`, 통째로 꺼내거나 넘긴 `defaults`, 구조 분해, 모르는 키 — 이 분석하는 소스에
   * 하나라도 있으면 true다. 변경·유출된 클라이언트에서 method를 쓰지 않은 호출은 GET으로 확정할 수 없다.
   */
  get defaultMethodSeen(): boolean { return this.#defaultMethodSeen; }

  /** 속성 접근의 루트 식별자에 붙은 심볼이다. */
  rootSymbol(expression: ts.Expression): ts.Symbol | undefined {
    let node = unwrap(expression);
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = unwrap(node.expression);
    if (!ts.isIdentifier(node)) return undefined;
    const shorthand = ts.isShorthandPropertyAssignment(node.parent)
      ? this.project.checker.getShorthandAssignmentValueSymbol(node.parent) : undefined;
    const rawSymbol = shorthand ?? symbolAt(this.project.checker, node);
    const symbol = rawSymbol === undefined ? undefined : resolveAlias(this.project.checker, rawSymbol);
    const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    return declaration !== undefined && this.project.pathOf(declaration.getSourceFile()) !== undefined && ts.isVariableDeclaration(declaration)
      ? symbolAt(this.project.checker, declaration.name) : symbol;
  }

  /** identifier root 외에 this 필드와 관찰한 class prototype 변경도 수신자 후보에 연결한다. */
  receiverIsMutated(expression: ts.Expression): boolean {
    const root = this.rootSymbol(expression);
    if (root !== undefined && this.mutated.has(root)) return true;
    const member = symbolAt(this.project.checker, unwrap(expression));
    if (member !== undefined && this.#mutatedThisFields.has(resolveAlias(this.project.checker, member))) return true;
    if (member?.declarations?.some((declaration) => {
      if (!ts.isPropertyDeclaration(declaration)) return false;
      const declared = symbolAt(this.project.checker, declaration.name);
      return declared !== undefined && this.#mutatedThisFields.has(declared);
    }) === true) return true;
    const pending = [this.project.checker.getTypeAtLocation(expression)];
    const visited = new Set<ts.Type>();
    while (pending.length > 0) {
      const type = pending.pop()!;
      if (visited.has(type)) continue;
      // 상속 확인 자체가 고정 상한을 넘으면 이 수신자만 안전하다고 확정하지 않는다.
      if (visited.size >= 64) return true;
      visited.add(type);
      const typeSymbol = type.getSymbol();
      if (typeSymbol !== undefined && this.#mutatedPrototypes.has(resolveAlias(this.project.checker, typeSymbol))) return true;
      pending.push(...(type.getBaseTypes() ?? []));
    }
    return false;
  }

  #recordReceiverMutation(expression: ts.Expression, depth = 0, seen = new Set<ts.Symbol>()): void {
    if (depth > MAX_PROJECTION_DEPTH) { this.mutationAnalysisIncomplete = true; return; }
    let node = unwrap(expression);
    const members: ts.Symbol[] = [];
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const symbol = symbolAt(this.project.checker, node);
      if (symbol !== undefined) {
        const member = resolveAlias(this.project.checker, symbol);
        members.push(member);
        // w.http의 쓰기와 메서드 안 this.http는 같은 class 필드 선언을 가리킨다.
        // 인스턴스별 별칭 구분은 증명하지 않으므로 그 선언의 수신자를 보수적으로 표시한다.
        for (const declaration of member.declarations ?? []) {
          if (!ts.isPropertyDeclaration(declaration) || !ts.isClassLike(declaration.parent)) continue;
          this.#mutatedThisFields.add(member);
          // 인스턴스 접근의 transient 심볼과 this 접근은 선언은 같아도 심볼 객체가 다를 수 있다.
          const declared = symbolAt(this.project.checker, declaration.name);
          if (declared !== undefined) this.#mutatedThisFields.add(declared);
        }
      }
      if (accessKey(node) === 'prototype') {
        const owner = symbolAt(this.project.checker, node.expression);
        if (owner !== undefined) this.#mutatedPrototypes.add(resolveAlias(this.project.checker, owner));
        // const C = Http의 C는 변수 심볼이지만 C.prototype의 타입은 Http 인스턴스다.
        // 이름이나 initializer 경로를 추측하지 않고 컴파일러가 연결한 원형 타입도 기록한다.
        const instance = this.project.checker.getTypeAtLocation(node).getSymbol();
        if (instance !== undefined) this.#mutatedPrototypes.add(resolveAlias(this.project.checker, instance));
      }
      node = unwrap(node.expression);
    }
    if (node.kind === ts.SyntaxKind.ThisKeyword) {
      for (const member of members) this.#mutatedThisFields.add(member);
    } else if (ts.isIdentifier(node)) {
      const symbol = this.rootSymbol(node);
      const declaration = symbol?.valueDeclaration;
      if (symbol !== undefined && !seen.has(symbol) && declaration !== undefined
        && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
        seen.add(symbol);
        this.#recordReceiverMutation(declaration.initializer, depth + 1, seen);
      }
    }
  }

  /** 같은 객체를 가리키는 상수 별칭과 escape된 컨테이너를 bounded worklist로 변경 대상으로 기록한다. */
  markMutated(expression: ts.Expression, contentsMayEscape = false, unresolvedIsIncomplete = false,
    wholeContentsEscape = contentsMayEscape): void {
    this.#recordReceiverMutation(expression);
    if (this.mutationAnalysisIncomplete) {
      const symbol = this.rootSymbol(expression);
      if (symbol !== undefined) this.mutated.add(symbol);
      return;
    }
    const pending: MutationWork[] = [{ kind: 'value', expression, contentsMayEscape,
      projection: [], unresolvedIsIncomplete, wholeContentsEscape }];
    while (pending.length > 0) {
      if (!this.#chargeMutation()) return;
      const current = pending.pop()!;
      const node = current.kind === 'capture' ? current.node : unwrap(current.expression);
      // primitive 결과는 객체와 별칭을 이루지 않는다. 호출 인자는 별도 escape 순회가
      // 검사한다. unknown/any/object 결과는 좁히지 않고 기존 provenance를 따른다.
      if (current.kind === 'value' && current.contentsMayEscape
        && this.#definitelyPrimitive(node as ts.Expression)) continue;
      if (current.projection.length > MAX_PROJECTION_DEPTH) {
        this.mutationAnalysisIncomplete = true; return;
      }
      const projection = current.projection.map(projectionState).join('/');
      const state = current.kind === 'capture' || current.kind === 'callable'
        ? `${current.kind}:${current.unresolvedIsIncomplete ? 'required' : 'optional'}:${current.wholeContentsEscape ? 'whole' : 'exact'}:${projection}`
        : `${current.contentsMayEscape ? 'escape' : 'direct'}:${current.unresolvedIsIncomplete ? 'required' : 'optional'}:${current.wholeContentsEscape ? 'whole' : 'exact'}:${projection}`;
      let states = this.#mutationVisited.get(node);
      if (states?.has(state) === true) continue;
      if (states === undefined) { states = new Set(); this.#mutationVisited.set(node, states); }
      states.add(state);
      if (current.kind === 'capture') {
        if (ts.isReturnStatement(node) && node.expression !== undefined) {
          pending.push({ kind: 'value', expression: node.expression, contentsMayEscape: true,
            projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          continue;
        }
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) continue;
        let exhausted = false;
        ts.forEachChild(node, child => {
          if (!this.#chargeMutation()) { exhausted = true; return child; }
          pending.push({ ...current, node: child });
          return undefined;
        });
        if (exhausted) return;
        continue;
      }
      if (current.kind === 'callable') {
        if (ts.isConditionalExpression(node)) {
          pending.push({ ...current, expression: node.whenTrue }, { ...current, expression: node.whenFalse });
          continue;
        }
        if (ts.isBinaryExpression(node) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
          if (node.operatorToken.kind !== ts.SyntaxKind.CommaToken) pending.push({ ...current, expression: node.left });
          pending.push({ ...current, expression: node.right });
          continue;
        }
        if (ts.isIdentifier(node)) {
          const namespaceValues = this.#namespaceProjectedValues(node, current.projection, current.wholeContentsEscape);
          if (namespaceValues !== undefined) {
            for (const value of namespaceValues) {
              if (ts.isExpression(value.node)) pending.push({ ...current,
                expression: value.node, projection: value.projection });
              else if (ts.isClassLike(value.node)) this.#enqueueClassSources(value.node,
                { ...current, projection: value.projection }, pending, true);
              else if (ts.isFunctionDeclaration(value.node) && value.node.body !== undefined
                && value.node.parameters.length === 0) {
                pending.push({ kind: 'capture', node: value.node.body, projection: value.projection,
                  unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                  wholeContentsEscape: current.wholeContentsEscape });
              }
            }
            continue;
          }
        }
        if (this.#enqueueCallableShape(node as ts.Expression, current, pending)) continue;
        if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
          if (node.parameters.length !== 0) {
            if (current.unresolvedIsIncomplete) this.mutationAnalysisIncomplete = true;
            continue;
          }
          if (ts.isBlock(node.body)) pending.push({ kind: 'capture', node: node.body,
            projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          else pending.push({ kind: 'value', expression: node.body, contentsMayEscape: true,
            projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          continue;
        }
        if (!ts.isIdentifier(node)) {
          if (current.unresolvedIsIncomplete) this.mutationAnalysisIncomplete = true;
          continue;
        }
        const symbol = this.rootSymbol(node);
        const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
        let found = false;
        if (declaration !== undefined && this.project.pathOf(declaration.getSourceFile()) !== undefined) {
          if (ts.isClassLike(declaration)) {
            this.#enqueueClassSources(declaration, current, pending, true);
            found = true;
          } else if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
            pending.push({ ...current, expression: declaration.initializer }); found = true;
          } else {
            const body = callableBody(declaration);
            if (body !== undefined && ts.isFunctionLike(declaration) && declaration.parameters.length === 0) {
              if (ts.isBlock(body)) pending.push({ kind: 'capture', node: body,
                projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                wholeContentsEscape: current.wholeContentsEscape });
              else pending.push({ kind: 'value', expression: body, contentsMayEscape: true,
                projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                wholeContentsEscape: current.wholeContentsEscape });
              found = true;
            }
          }
        }
        if (symbol !== undefined && this.#claimAssignmentExpansion(symbol, state)) {
          for (const source of this.#assignmentSourcesFor(symbol, current.projection,
            current.wholeContentsEscape)) {
            if (!this.#chargeMutation()) return;
            const projection = provenanceProjection(source, current.projection, current.wholeContentsEscape);
            if (projection === undefined) continue;
            pending.push({ ...current, expression: source.expression, projection,
              wholeContentsEscape: current.wholeContentsEscape || source.sourceProjection === null
                || source.targetProjection === null });
            found = true;
          }
        } else if (symbol !== undefined) found = true;
        if (declaration !== undefined && ts.isBindingElement(declaration)) {
          for (const source of bindingSources(declaration)) {
            if (!this.#chargeMutation()) return;
            pending.push({ ...current, expression: source.expression, projection: source.projection === null
              ? [] : [...source.projection, ...current.projection],
              wholeContentsEscape: current.wholeContentsEscape || source.projection === null });
            found = true;
          }
          if (declaration.initializer !== undefined) {
            pending.push({ ...current, expression: declaration.initializer }); found = true;
          }
        }
        if (!found && current.unresolvedIsIncomplete) this.mutationAnalysisIncomplete = true;
        continue;
      }
      if (ts.isSpreadElement(node)) {
        pending.push({ ...current, expression: node.expression });
        continue;
      }
      if (ts.isConditionalExpression(node)) {
        pending.push({ ...current, expression: node.whenTrue }, { ...current, expression: node.whenFalse });
        continue;
      }
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind)) {
        if (node.operatorToken.kind !== ts.SyntaxKind.CommaToken) pending.push({ ...current, expression: node.left });
        pending.push({ ...current, expression: node.right });
        continue;
      }
      if (ts.isCallExpression(node) && current.contentsMayEscape) {
        if (node.arguments.length !== 0 || node.questionDotToken !== undefined) {
          if (current.unresolvedIsIncomplete) this.mutationAnalysisIncomplete = true;
          continue;
        }
        pending.push({ kind: 'callable', expression: node.expression,
          projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
          wholeContentsEscape: current.wholeContentsEscape });
        continue;
      }
      if (ts.isNewExpression(node) && current.contentsMayEscape) {
        for (const owner of this.#constructedClasses(node)) this.#enqueueClassSources(owner, current, pending, false);
        continue;
      }
      if (ts.isClassExpression(node) && current.contentsMayEscape) {
        this.#enqueueClassSources(node, current, pending, true);
        continue;
      }
      if (ts.isPropertyAccessExpression(node) && current.contentsMayEscape && current.wholeContentsEscape
        && this.#namespaceValue(node.expression)) {
        const owners = this.#projectClassReferences(node);
        if (owners.length > 0) {
          for (const owner of owners) this.#enqueueClassSources(owner, current, pending, true);
          continue;
        }
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        this.#recordReceiverMutation(node);
        const key = accessKey(node);
        if (key === undefined) pending.push({ ...current, expression: node.expression, projection: [], wholeContentsEscape: true });
        else pending.push({ ...current, expression: node.expression, projection: [key, ...current.projection] });
        continue;
      }
      if (node.kind === ts.SyntaxKind.ThisKeyword) {
        const owner = lexicalThisClass(node);
        if (owner === undefined) {
          if (current.unresolvedIsIncomplete) this.mutationAnalysisIncomplete = true;
          continue;
        }
        if (current.projection.length === 0 && !current.wholeContentsEscape) continue;
        if (current.projection.length === 0 && current.wholeContentsEscape) {
          // this 전체를 넘기면 initializer뿐 아니라 필드 자체를 교체할 수 있다.
          for (const member of this.project.checker.getTypeAtLocation(node).getProperties()) {
            if (!this.#chargeMutation()) return;
            this.#mutatedThisFields.add(resolveAlias(this.project.checker, member));
          }
        }
        this.#enqueueClassSources(owner, current, pending, false);
        continue;
      }
      if (current.projection.length > 0) {
        const [key, ...rest] = current.projection;
        if (ts.isObjectLiteralExpression(node) && typeof key === 'string') {
          for (const property of node.properties) {
            if (!this.#chargeMutation()) return;
            if (ts.isSpreadAssignment(property)) {
              pending.push({ ...current, expression: property.expression, projection: current.projection });
              continue;
            }
            const propertyKey = property.name === undefined ? undefined : staticName(property.name);
            if (property.name !== undefined && ts.isComputedPropertyName(property.name)) {
              if (ts.isPropertyAssignment(property)) pending.push({ ...current,
                expression: property.initializer, projection: rest });
              else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)) {
                pending.push({ kind: 'capture', node: property.body ?? property, projection: rest,
                  unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                  wholeContentsEscape: current.wholeContentsEscape });
              }
              continue;
            }
            if (propertyKey !== key) continue;
            if (ts.isPropertyAssignment(property)) pending.push({ ...current, expression: property.initializer, projection: rest });
            else if (ts.isShorthandPropertyAssignment(property)) pending.push({ ...current, expression: property.name, projection: rest });
            else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)) {
              pending.push({ kind: 'capture', node: property.body ?? property, projection: rest,
                unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                wholeContentsEscape: current.wholeContentsEscape });
            }
          }
          continue;
        }
        if (ts.isArrayLiteralExpression(node) && typeof key === 'number') {
          let uncertainIndex = false;
          for (let index = 0; index < node.elements.length && index <= key; index++) {
            if (!this.#chargeMutation()) return;
            if (ts.isSpreadElement(node.elements[index]!)) { uncertainIndex = true; break; }
          }
          if (uncertainIndex) {
            pending.push({ ...current, expression: node, projection: [] });
            continue;
          }
          const element = node.elements[key];
          if (element !== undefined && !ts.isOmittedExpression(element)) pending.push({ ...current,
            expression: ts.isSpreadElement(element) ? element.expression : element, projection: rest });
          continue;
        }
      }
      if (ts.isIdentifier(node)) {
        const namespaceValues = this.#namespaceProjectedValues(node, current.projection, current.wholeContentsEscape);
        if (namespaceValues !== undefined) {
          for (const value of namespaceValues) {
            if (ts.isExpression(value.node)) pending.push({ ...current,
              expression: value.node, projection: value.projection });
            else if (ts.isClassLike(value.node)) this.#enqueueClassSources(value.node,
              { ...current, projection: value.projection }, pending, true);
            else if (value.node.body !== undefined && value.projection.length === 0) {
              pending.push({ kind: 'capture', node: value.node.body, projection: value.projection,
                unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                wholeContentsEscape: true });
            }
          }
          continue;
        }
      }
      const symbol = ts.isIdentifier(node) ? this.rootSymbol(node) : undefined;
      const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
      const callbackBody = symbol === undefined ? undefined : this.#callableBindingBody(symbol);
      // 프로젝트 밖(설치된 패키지의 타입 선언)의 변수는 따라갈 초기값이 없으므로 그 심볼 자체를 변경된 것으로 적는다.
      const externalVariable = declaration !== undefined && ts.isVariableDeclaration(declaration)
        && this.project.pathOf(declaration.getSourceFile()) === undefined;
      const memberChanged = symbol !== undefined && current.projection.length > 0
        && (declaration === undefined || externalVariable || !ts.isVariableDeclaration(declaration) && !ts.isBindingElement(declaration));
      const wholeChanged = symbol !== undefined && current.projection.length === 0
        && callbackBody === undefined
        && (!current.contentsMayEscape || !this.#definitelyPrimitive(node as ts.Expression));
      if (symbol !== undefined && (memberChanged || wholeChanged)) {
        this.mutated.add(symbol);
        this.#notePackageMutation(node as ts.Identifier);
      } else if (symbol !== undefined && current.projection.length > 0) {
        // `const local = require('axios'); local.defaults.baseURL = …`: TS 파일의 `local`은 프로젝트 변수라 위에서 걸리지 않지만,
        // 바뀌는 것은 다른 파일의 `import axios from 'axios'`와 같은 패키지 전역 객체다.
        this.#notePackageMutation(node as ts.Identifier);
      }
      if (ts.isArrowFunction(node) && current.contentsMayEscape) {
        if (ts.isBlock(node.body)) pending.push({ kind: 'capture', node: node.body,
          projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
          wholeContentsEscape: current.wholeContentsEscape });
        else pending.push({ kind: 'value', expression: node.body, contentsMayEscape: true,
          projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
          wholeContentsEscape: current.wholeContentsEscape });
      } else if (ts.isFunctionExpression(node) && current.contentsMayEscape) {
        pending.push({ kind: 'capture', node: node.body, projection: current.projection,
          unresolvedIsIncomplete: current.unresolvedIsIncomplete,
          wholeContentsEscape: current.wholeContentsEscape });
      }
      if (ts.isArrayLiteralExpression(node)) {
        for (const element of node.elements) {
          if (!this.#chargeMutation()) return;
          if (!ts.isOmittedExpression(element)) pending.push({ kind: 'value',
            expression: ts.isSpreadElement(element) ? element.expression : element, contentsMayEscape: true, projection: [],
            unresolvedIsIncomplete: current.unresolvedIsIncomplete, wholeContentsEscape: current.wholeContentsEscape,
          });
        }
      } else if (ts.isObjectLiteralExpression(node)) {
        for (const property of node.properties) {
          if (!this.#chargeMutation()) return;
          if (ts.isPropertyAssignment(property)) pending.push({ kind: 'value', expression: property.initializer,
            contentsMayEscape: true, projection: [], unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          else if (ts.isShorthandPropertyAssignment(property)) pending.push({ kind: 'value', expression: property.name,
            contentsMayEscape: true, projection: [], unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          else if (ts.isSpreadAssignment(property)) pending.push({ kind: 'value', expression: property.expression,
            contentsMayEscape: true, projection: [], unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          else if (ts.isMethodDeclaration(property) || ts.isGetAccessorDeclaration(property)) {
            if (property.body !== undefined) pending.push({ kind: 'capture', node: property.body, projection: [],
              unresolvedIsIncomplete: current.unresolvedIsIncomplete, wholeContentsEscape: true });
          }
        }
      }
      if (symbol === undefined) {
        if (current.unresolvedIsIncomplete && !ts.isObjectLiteralExpression(node) && !ts.isArrayLiteralExpression(node)
          && !ts.isArrowFunction(node) && !ts.isFunctionExpression(node) && !this.#definitelyPrimitive(node as ts.Expression)) {
          this.mutationAnalysisIncomplete = true;
        }
        continue;
      }
      if (declaration !== undefined && ts.isClassLike(declaration) && current.contentsMayEscape) {
        this.#enqueueClassSources(declaration, current, pending, true);
        continue;
      }
      if ((current.contentsMayEscape || current.projection.length > 0)
        && this.#claimAssignmentExpansion(symbol, state)) {
        for (const source of this.#assignmentSourcesFor(symbol, current.projection,
          current.wholeContentsEscape)) {
          if (!this.#chargeMutation()) return;
          const nextProjection = provenanceProjection(source, current.projection, current.wholeContentsEscape);
          if (nextProjection !== undefined) pending.push({ ...current,
            expression: source.expression, projection: nextProjection,
            wholeContentsEscape: current.wholeContentsEscape || source.sourceProjection === null
              || source.targetProjection === null });
        }
      }
      if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
        && (current.wholeContentsEscape || current.projection.length > 0 || ts.isIdentifier(unwrap(declaration.initializer)))) {
        if (current.projection.length > 0 && !canProject(declaration.initializer)) this.mutated.add(symbol);
        else pending.push({ ...current, expression: declaration.initializer });
      } else if (declaration !== undefined && ts.isBindingElement(declaration)) {
        for (const source of bindingSources(declaration)) {
          if (!this.#chargeMutation()) return;
          pending.push({ ...current, expression: source.expression, projection: source.projection === null
            ? [] : [...source.projection, ...current.projection],
            wholeContentsEscape: current.wholeContentsEscape || source.projection === null });
        }
        if (declaration.initializer !== undefined) pending.push({ ...current, expression: declaration.initializer });
      } else {
        const body = declaration === undefined ? undefined : callableBody(declaration);
        if (body !== undefined && current.contentsMayEscape) {
          if (ts.isBlock(body)) pending.push({ kind: 'capture', node: body,
            projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
          else pending.push({ kind: 'value', expression: body, contentsMayEscape: true,
            projection: current.projection, unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
        }
      }
    }
  }

  /** callable source mode에서만 property/array projection을 풀고 일반 mutation 값으로 내리지 않는다. */
  #enqueueCallableShape(node: ts.Expression, current: Extract<MutationWork, { readonly kind: 'callable' }>,
    pending: MutationWork[]): boolean {
    if (ts.isNewExpression(node)) {
      for (const owner of this.#constructedClasses(node)) this.#enqueueClassSources(owner, current, pending, false);
      return true;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const key = accessKey(node);
      pending.push({ ...current, expression: node.expression,
        projection: key === undefined ? [] : [key, ...current.projection],
        wholeContentsEscape: current.wholeContentsEscape || key === undefined });
      return true;
    }
    if (current.projection.length > 0) {
      const [key, ...rest] = current.projection;
      if (ts.isObjectLiteralExpression(node) && typeof key === 'string') {
        for (const property of node.properties) {
          if (!this.#chargeMutation()) return true;
          if (ts.isSpreadAssignment(property)) {
            pending.push({ ...current, expression: property.expression, projection: current.projection });
            continue;
          }
          const name = property.name === undefined ? undefined : staticName(property.name);
          if (property.name !== undefined && ts.isComputedPropertyName(property.name) || name === key) {
            if (ts.isPropertyAssignment(property)) pending.push({ ...current,
              expression: property.initializer, projection: rest });
            else if (ts.isShorthandPropertyAssignment(property)) pending.push({ ...current,
              expression: property.name, projection: rest });
            else if (ts.isMethodDeclaration(property) && property.body !== undefined) {
              pending.push({ kind: 'capture', node: property.body, projection: rest,
                unresolvedIsIncomplete: current.unresolvedIsIncomplete,
                wholeContentsEscape: current.wholeContentsEscape });
            } else if (ts.isGetAccessorDeclaration(property) && property.body !== undefined) {
              this.#enqueueCallableReturns(property.body, { ...current, projection: rest }, pending);
            }
          }
        }
        return true;
      }
      const numeric = typeof key === 'number' ? key : key === undefined ? undefined : arrayIndexKey(key);
      if (ts.isArrayLiteralExpression(node) && numeric !== undefined) {
        let uncertain = false;
        for (let index = 0; index < node.elements.length && index <= numeric; index++) {
          if (!this.#chargeMutation()) return true;
          if (ts.isSpreadElement(node.elements[index]!)) { uncertain = true; break; }
        }
        if (uncertain) {
          pending.push({ ...current, expression: node, projection: [], wholeContentsEscape: true });
        } else {
          const element = node.elements[numeric];
          if (element !== undefined && !ts.isOmittedExpression(element)) pending.push({ ...current,
            expression: ts.isSpreadElement(element) ? element.expression : element, projection: rest });
        }
        return true;
      }
    }
    if (!current.wholeContentsEscape || current.projection.length > 0) return false;
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        if (!this.#chargeMutation()) return true;
        if (!ts.isOmittedExpression(element)) pending.push({ ...current,
          expression: ts.isSpreadElement(element) ? element.expression : element });
      }
      return true;
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (!this.#chargeMutation()) return true;
        if (ts.isPropertyAssignment(property)) pending.push({ ...current, expression: property.initializer });
        else if (ts.isShorthandPropertyAssignment(property)) pending.push({ ...current, expression: property.name });
        else if (ts.isSpreadAssignment(property)) pending.push({ ...current, expression: property.expression });
        else if (ts.isMethodDeclaration(property) && property.body !== undefined) {
          pending.push({ kind: 'capture', node: property.body, projection: current.projection,
            unresolvedIsIncomplete: current.unresolvedIsIncomplete,
            wholeContentsEscape: current.wholeContentsEscape });
        } else if (ts.isGetAccessorDeclaration(property) && property.body !== undefined) {
          this.#enqueueCallableReturns(property.body, current, pending);
        }
      }
      return true;
    }
    return false;
  }

  /** getter가 돌려준 callable source만 callable mode로 이어간다. */
  #enqueueCallableReturns(body: ts.Block, current: Extract<MutationWork, { readonly kind: 'callable' }>,
    pending: MutationWork[]): void {
    const statements: ts.Node[] = [body];
    while (statements.length > 0) {
      if (!this.#chargeMutation()) return;
      const node = statements.pop()!;
      if (ts.isReturnStatement(node) && node.expression !== undefined) {
        pending.push({ ...current, expression: node.expression });
        continue;
      }
      if (node !== body && (ts.isFunctionLike(node) || ts.isClassLike(node))) continue;
      ts.forEachChild(node, child => {
        if (ts.isStatement(child) || ts.isBlock(child) || ts.isCaseBlock(child)
          || ts.isCaseClause(child) || ts.isDefaultClause(child) || ts.isCatchClause(child)) statements.push(child);
      });
    }
  }

  /** class field source를 현재 this/new projection에만 투영한다. */
  #enqueueClassSources(owner: ts.ClassLikeDeclaration,
    current: Exclude<MutationWork, { readonly kind: 'capture' }>,
    pending: MutationWork[], includeStatic: boolean): boolean {
    let found = false;
    const seen = new Set<ts.ClassLikeDeclaration>();
    const classes = [{ candidate: owner, depth: 0 }];
    while (classes.length > 0) {
      if (!this.#chargeMutation()) return found;
      const { candidate, depth } = classes.pop()!;
      if (depth > MAX_PROJECTION_DEPTH) { this.mutationAnalysisIncomplete = true; return found; }
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      const wholeAtPath = current.wholeContentsEscape && current.projection.length === 0;
      this.#materializeClassReturns(candidate, current.projection, wholeAtPath, includeStatic);
      for (const source of this.#classSources.get(candidate) ?? []) {
        if (!this.#chargeMutation()) return found;
        if (source.isStatic && !includeStatic) continue;
        const projection = provenanceProjection(source, current.projection, wholeAtPath);
        if (projection === undefined) continue;
        const wholeContentsEscape = current.wholeContentsEscape && projection.length === 0
          || source.sourceProjection === null || source.targetProjection === null;
        if (current.kind === 'callable' && source.mode === 'value') {
          pending.push({ kind: 'value', expression: source.expression, contentsMayEscape: true, projection,
            unresolvedIsIncomplete: current.unresolvedIsIncomplete, wholeContentsEscape });
        } else pending.push({ ...current, expression: source.expression, projection, wholeContentsEscape });
        found = true;
      }
      for (const base of this.#baseClasses(candidate)) classes.push({ candidate: base, depth: depth + 1 });
      for (const child of this.#subclasses.get(candidate) ?? []) classes.push({ candidate: child, depth: depth + 1 });
    }
    return found;
  }

  #materializeClassReturns(owner: ts.ClassLikeDeclaration, projection: readonly ProjectionKey[],
    whole: boolean, includeStatic: boolean): void {
    for (const root of this.#classReturnRoots.get(owner) ?? []) {
      if (this.#materializedClassReturns.has(root) || root.isStatic && !includeStatic
        || !whole && root.targetProjection !== null
        && !projectionPrefix(root.targetProjection, projection)
        && !projectionPrefix(projection, root.targetProjection)) continue;
      this.#materializedClassReturns.add(root);
      this.#indexClassReturns(owner, root);
    }
  }

  /** class-value projection은 기존 static field/getter source edge만 소비한다. */
  #staticClassProjectedSources(owner: ts.ClassLikeDeclaration, projection: readonly ProjectionKey[]): readonly {
    readonly expression: ts.Expression; readonly projection: readonly ProjectionKey[] | null;
  }[] {
    const projected: { expression: ts.Expression; projection: readonly ProjectionKey[] | null }[] = [];
    const pending = [{ owner, depth: 0 }];
    const seen = new Set<ts.ClassLikeDeclaration>();
    while (pending.length > 0) {
      const item = pending.pop()!;
      if (item.depth > MAX_PROJECTION_DEPTH) {
        this.mutationAnalysisIncomplete = true; return projected;
      }
      if (seen.has(item.owner)) continue;
      seen.add(item.owner);
      this.#materializeClassReturns(item.owner, projection, false, true);
      for (const source of this.#classSources.get(item.owner) ?? []) {
        if (!source.isStatic || !this.#chargeMutation()) continue;
        let next: readonly ProjectionKey[] | null | undefined = provenanceProjection(source, projection, false);
        if (next === undefined) continue;
        if (source.sourceProjection === null || source.targetProjection === null) next = null;
        projected.push({ expression: source.expression, projection: next });
      }
      for (const base of this.#baseClasses(item.owner)) pending.push({ owner: base, depth: item.depth + 1 });
    }
    return projected;
  }

  /** static project-class extends의 가능한 모든 bounded base source를 합친다. */
  #baseClasses(owner: ts.ClassLikeDeclaration): readonly ts.ClassLikeDeclaration[] {
    const clauses = owner.heritageClauses?.filter(clause => clause.token === ts.SyntaxKind.ExtendsKeyword) ?? [];
    if (clauses.length === 0) return [];
    const types = clauses[0]!.types;
    return types.length === 1 ? this.#projectClassReferences(types[0]!.expression) : [];
  }

  /** 외부 escape는 명백한 primitive binding 자체를 변경 가능 객체로 승격하지 않는다. */
  #definitelyPrimitive(expression: ts.Expression): boolean {
    const primitive = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BigIntLike
      | ts.TypeFlags.BooleanLike | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined
      | ts.TypeFlags.Void | ts.TypeFlags.Never;
    const type = this.project.checker.getTypeAtLocation(expression);
    const members = type.isUnion() ? type.types : [type];
    return members.length > 0 && members.every((member) => (member.flags & primitive) !== 0);
  }

  /** callback binding 자체와 callback이 반환해 노출하는 capture 값을 구분한다. */
  #callableBindingBody(symbol: ts.Symbol): ts.ConciseBody | undefined {
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    if (declaration === undefined) return undefined;
    if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
      const initializer = unwrap(declaration.initializer);
      return ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer) ? initializer.body : undefined;
    }
    return callableBody(declaration);
  }

  /** 변경되지 않은 const 초기값만 따라간다. 분석 대상 밖의 선언은 읽지 않는다. */
  resolve(expression: ts.Expression, depth = 0): ts.Expression | undefined {
    if (depth > 16) return undefined;
    const node = unwrap(expression);
    if (!ts.isIdentifier(node)) return node;
    const shorthand = ts.isShorthandPropertyAssignment(node.parent) ? this.project.checker.getShorthandAssignmentValueSymbol(node.parent) : undefined;
    const declaration = shorthand === undefined ? declarationOf(this.project.checker, node) : resolveAlias(this.project.checker, shorthand).declarations?.[0];
    if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined
      || (declaration.parent.flags & ts.NodeFlags.Const) === 0 || this.project.pathOf(declaration.getSourceFile()) === undefined) return undefined;
    const symbol = shorthand ?? symbolAt(this.project.checker, node);
    const declaredSymbol = symbolAt(this.project.checker, declaration.name);
    if ((symbol !== undefined && this.mutated.has(symbol)) || (declaredSymbol !== undefined && this.mutated.has(declaredSymbol))) return undefined;
    return this.resolve(declaration.initializer, depth + 1);
  }

  /** 문자열 리터럴로 확정된 설정 값이다. */
  string(expression: ConfigValue): string | undefined {
    if (expression == null) return undefined;
    const node = this.resolve(expression);
    return node !== undefined && ts.isStringLiteralLike(node) ? node.text : undefined;
  }

  /**
   * 객체 속성을 읽는다. 전개·계산된 이름·메서드가 있으면 추측하지 않는다. `__proto__: 값`은 속성이 아니라 프로토타입을 정하는
   * 구문이라, 그 객체가 `method` 같은 설정을 물려줄 수 있다 — `null`이 아니면 설정 전체를 모르는 값으로 본다.
   */
  config(expression: ts.Expression | undefined): ClientConfig {
    if (expression === undefined) return new Map();
    if (this.mutationAnalysisIncomplete) return null;
    const node = this.resolve(expression);
    if (node === undefined || !ts.isObjectLiteralExpression(node)) return null;
    const properties = new Map<string, ts.Expression>();
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) && property.name.text === '__proto__') {
        if (unwrap(property.initializer).kind !== ts.SyntaxKind.NullKeyword) return null;
      } else if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) properties.set(property.name.text, property.initializer);
      else if (ts.isShorthandPropertyAssignment(property)) properties.set(property.name.text, property.name);
      else return null;
    }
    return properties;
  }

  /**
   * URL 보간을 값·쿼리 꼬리로 구분한다. 깊이와 순환에는 상한을 둔다.
   *
   * 같은 상수를 여러 번 보간하는 상수 사슬은 깊이 상한 안에서도 조각이 span 수의 거듭제곱으로 늘고, 큰 리터럴을 거듭
   * 보간하면 이은 URL이 V8 문자열 한도를 넘는다. 그래서 URL 식 하나마다 단계 예산과 조각 수·리터럴 길이 상한을 두고,
   * 넘으면 URL 전체를 모르는 값 하나로 본다. 펼치다 만 조각을 한 세그먼트 보간(`{}`)으로 남기면 실제보다 좁은 정적
   * 경로를 주장하게 된다.
   */
  parts(expression: ts.Expression | undefined): UrlPart[] {
    const budget: UrlPartBudget = { steps: 0, exceeded: false };
    const parts = this.urlParts(expression, 0, budget);
    return budget.exceeded ? [{ value: true }] : parts;
  }

  /** {@link parts}의 재귀 본체다. 예산을 넘으면 그 식을 값 하나로 두고 예산에 넘었다고 적는다. */
  private urlParts(expression: ts.Expression | undefined, depth: number, budget: UrlPartBudget): UrlPart[] {
    if (expression === undefined || depth > 16 || !chargeUrlStep(budget)) return [{ value: true }];
    const node = this.resolve(expression);
    if (node === undefined) return [{ value: true }];
    if (ts.isStringLiteralLike(node)) return [{ literal: node.text }];
    if (ts.isTemplateExpression(node)) return boundedParts(budget, [{ literal: node.head.text }, ...node.templateSpans.flatMap((span) => [
      ...this.urlParts(span.expression, depth + 1, budget), { literal: span.literal.text },
    ])]);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return boundedParts(budget, [
      ...this.urlParts(node.left, depth + 1, budget), ...this.urlParts(node.right, depth + 1, budget),
    ]);
    if (ts.isConditionalExpression(node) && this.isQuerySuffix(node.whenTrue, depth + 1, budget) && this.isQuerySuffix(node.whenFalse, depth + 1, budget)) return [{ queryTail: true }];
    return [{ value: true }];
  }

  /** 조건식 가지가 빈 문자열 또는 고정된 '?' 접두사인지 증명한다. URL 식의 예산을 함께 쓴다. */
  private isQuerySuffix(expression: ts.Expression, depth: number, budget: UrlPartBudget): boolean {
    if (depth > 16 || !chargeUrlStep(budget)) return false;
    const node = this.resolve(expression);
    if (node === undefined) return false;
    if (ts.isConditionalExpression(node)) return this.isQuerySuffix(node.whenTrue, depth + 1, budget) && this.isQuerySuffix(node.whenFalse, depth + 1, budget);
    const head = this.urlParts(node, depth + 1, budget)[0];
    return head !== undefined && 'literal' in head && (head.literal.startsWith('?') || (head.literal === '' && ts.isStringLiteralLike(node)));
  }
}

/** 변경 분석이 읽는 소스(테스트 제외 규칙 적용)의 UTF-16 코드 단위 합이다. 단계 작업 상한의 크기 기준이다. */
function analyzedSourceUnits(project: NodeProject, includeTests: boolean): number {
  let units = 0;
  for (const [path, source] of project.files) {
    if (includeTests || !isNodeTestPath(path)) units += source.text.length;
  }
  return units;
}

/** URL 식 예산에서 한 단계를 쓴다. 이미 넘었거나 이번에 넘으면 false이고 넘었다고 적는다. */
function chargeUrlStep(budget: UrlPartBudget): boolean {
  budget.steps += 1;
  if (budget.steps > MAX_URL_PART_STEPS) budget.exceeded = true;
  return !budget.exceeded;
}

/** 템플릿·연결이 낸 조각이 조각 수·리터럴 길이 상한 안이면 그대로 두고, 넘으면 예산에 넘었다고 적는다. */
function boundedParts(budget: UrlPartBudget, parts: UrlPart[]): UrlPart[] {
  const literalLength = parts.reduce((total, part) => total + ('literal' in part ? part.literal.length : 0), 0);
  if (parts.length > MAX_URL_PARTS || literalLength > MAX_URL_LITERAL_LENGTH) budget.exceeded = true;
  return budget.exceeded ? [{ value: true }] : parts;
}

/** static member access만 object/array initializer projection으로 보낸다. */
function accessKey(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): ProjectionKey | undefined {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  const argument = access.argumentExpression === undefined ? undefined : unwrap(access.argumentExpression);
  if (argument !== undefined && ts.isStringLiteralLike(argument)) return argument.text;
  if (argument !== undefined && ts.isNumericLiteral(argument)) return Number(argument.text);
  return undefined;
}

function arrayIndexKey(key: string): number | undefined {
  if (!/^(?:0|[1-9][0-9]*)$/u.test(key)) return undefined;
  const value = Number(key);
  return Number.isSafeInteger(value) ? value : undefined;
}

/** class/member store pass는 실제 property/index leaf가 있는 assignment만 방문한다. */
function memberAssignmentTarget(expression: ts.Expression): boolean {
  const pending = [expression];
  while (pending.length > 0) {
    const current = unwrap(pending.pop()!);
    if (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) return true;
    if (ts.isObjectLiteralExpression(current)) {
      for (const property of current.properties) {
        if (ts.isPropertyAssignment(property)) pending.push(property.initializer);
        else if (ts.isSpreadAssignment(property)) pending.push(property.expression);
      }
    } else if (ts.isArrayLiteralExpression(current)) {
      for (const element of current.elements) if (!ts.isOmittedExpression(element)) {
        pending.push(ts.isSpreadElement(element) ? element.expression : element);
      }
    } else if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      pending.push(current.left);
    }
  }
  return false;
}

/** bounded visited state에서 key 종류와 길이를 충돌 없이 직렬화한다. */
function projectionState(key: ProjectionKey): string {
  const value = String(key);
  return `${typeof key === 'number' ? 'n' : 's'}${value.length}:${value}`;
}

function classSourceProjection(projection: readonly ProjectionKey[] | null): string {
  return projection === null ? '*' : `=${projection.map(projectionState).join('/')}`;
}

function projectionPath(keys: readonly ProjectionKey[]): string {
  return keys.map(key => {
    const value = String(key);
    return `${value.length}:${value}`;
  }).join('/');
}

function projectionPrefix(prefix: readonly ProjectionKey[], value: readonly ProjectionKey[]): boolean {
  return prefix.length <= value.length && prefix.every((key, index) => String(key) === String(value[index]));
}

/** target path와 겹치는 assignment/store source의 후속 projection을 계산한다. */
function provenanceProjection(source: MutationSource,
  current: readonly ProjectionKey[], wholeContentsEscape: boolean): readonly ProjectionKey[] | undefined {
  if (source.targetProjection === null) {
    return current.length > 0 || wholeContentsEscape ? [] : undefined;
  }
  if (current.length === 0) {
    if (source.targetProjection.length > 0 && !wholeContentsEscape) return undefined;
    return source.sourceProjection ?? [];
  }
  if (projectionPrefix(source.targetProjection, current)) {
    return source.sourceProjection === null ? []
      : [...source.sourceProjection, ...current.slice(source.targetProjection.length)];
  }
  if (wholeContentsEscape && projectionPrefix(current, source.targetProjection)) return source.sourceProjection ?? [];
  return undefined;
}

/** projection을 정확한 initializer branch로 계속 내릴 수 있는 문법이다. */
function canProject(expression: ts.Expression): boolean {
  const node = unwrap(expression);
  return ts.isIdentifier(node) || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)
    || ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isConditionalExpression(node)
    || ts.isNewExpression(node)
    || ts.isBinaryExpression(node) && [ts.SyntaxKind.CommaToken, ts.SyntaxKind.AmpersandAmpersandToken,
      ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind);
}

/** literal object/binding의 실행 시점 고정 key다. */
function staticName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

/** runtime body를 가진 callable 선언만 capture traversal에 넘긴다. */
function callableBody(node: ts.Node): ts.ConciseBody | undefined {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)
    || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
    ? node.body : undefined;
}

function staticMember(node: ts.ClassElement): boolean {
  return ts.canHaveModifiers(node)
    && ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.StaticKeyword) === true;
}

/** class member와 그 안의 lexical arrow만 instance this source를 소유한다. */
function lexicalThisClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (ts.isArrowFunction(current)) { current = current.parent; continue; }
    if (ts.isPropertyDeclaration(current) && ts.isClassLike(current.parent)) {
      return staticMember(current) ? undefined : current.parent;
    }
    if (ts.isConstructorDeclaration(current) || ts.isMethodDeclaration(current)
      || ts.isGetAccessorDeclaration(current) || ts.isSetAccessorDeclaration(current)) {
      return ts.isClassLike(current.parent) && !staticMember(current) ? current.parent : undefined;
    }
    if (ts.isFunctionLike(current) || ts.isClassStaticBlockDeclaration(current)) return undefined;
    current = current.parent;
  }
  return undefined;
}

/** destructuring binding이 읽은 initializer와 정확한 projection 경로다. */
function bindingSources(declaration: ts.BindingElement): readonly {
  readonly expression: ts.Expression; readonly projection: readonly ProjectionKey[] | null;
}[] {
  let projection: ProjectionKey[] | null = [];
  let element = declaration;
  while (true) {
    const pattern = element.parent;
    if (ts.isObjectBindingPattern(pattern)) {
      if (element.dotDotDotToken !== undefined) projection = null;
      else if (projection !== null) {
        const key = element.propertyName === undefined
          ? ts.isIdentifier(element.name) ? element.name.text : undefined
          : staticName(element.propertyName);
        if (key === undefined) projection = null;
        else {
          projection.unshift(key);
          if (projection.length > MAX_PROJECTION_DEPTH) projection = null;
        }
      }
    } else if (ts.isArrayBindingPattern(pattern)) {
      if (element.dotDotDotToken !== undefined) projection = null;
      else if (projection !== null) {
        const index = pattern.elements.indexOf(element);
        if (index < 0) projection = null;
        else {
          projection.unshift(index);
          if (projection.length > MAX_PROJECTION_DEPTH) projection = null;
        }
      }
    } else return [];
    const owner = pattern.parent;
    if (ts.isBindingElement(owner)) { element = owner; continue; }
    return ts.isVariableDeclaration(owner) && owner.initializer !== undefined
      ? [{ expression: owner.initializer, projection }] : [];
  }
}

/**
 * 노드가 이름이 `name`일 수 있는 속성을 읽는지 본다: `x.name`, `x['name']`, 상수 키 `x[key]`(`const key = 'name' as const`),
 * 구조 분해 선언 `const { name } = x`와 구조 분해 대입 `({ name: local } = x)`다. 값을 정하지 못한 키는 그 이름일 수 있다
 * (재검토 2차 H7: 구조 분해 대입과 상수 키로 꺼낸 `interceptors`를 놓쳐 method를 GET으로 확정했다).
 *
 * @param checker 타입 검사기
 * @param node 노드
 * @param name 속성 이름
 * @returns 읽을 수 있으면 true
 */
function readsMember(checker: ts.TypeChecker, node: ts.Node, name: string): boolean {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === name;
  if (ts.isElementAccessExpression(node)) return keyMayBe(checker, node.argumentExpression, name, node.expression);
  if (ts.isBindingElement(node)) {
    if (!ts.isObjectBindingPattern(node.parent) || node.dotDotDotToken !== undefined) return false;
    const key = node.propertyName ?? node.name;
    return ts.isObjectBindingPattern(key) || ts.isArrayBindingPattern(key) ? false : propertyNameMayBe(checker, key, name);
  }
  if (ts.isShorthandPropertyAssignment(node)) return node.name.text === name && isAssignmentPattern(node.parent);
  return ts.isPropertyAssignment(node) && isAssignmentPattern(node.parent) && propertyNameMayBe(checker, node.name, name);
}

/**
 * 속성 이름 노드가 `name`일 수 있는지 본다(계산된 이름은 키 식으로 따진다).
 *
 * @param checker 타입 검사기
 * @param key 속성 이름
 * @param name 속성 이름
 * @returns 그럴 수 있으면 true
 */
function propertyNameMayBe(checker: ts.TypeChecker, key: ts.PropertyName, name: string): boolean {
  if (ts.isComputedPropertyName(key)) return keyMayBe(checker, key.expression, name, undefined);
  const text = staticName(key);
  return text === undefined || text === name;
}

/**
 * 키 식의 값이 `name`일 수 있는지 본다. 리터럴과 리터럴 타입(`const key = 'interceptors' as const`)은 값으로 정하고, 숫자 키는
 * 아니다. 그 밖의 모르는 키는 수신자 타입에 그 속성이 있거나 타입을 모를 때(`any`)만 그럴 수 있다고 본다.
 *
 * @param checker 타입 검사기
 * @param key 키 식
 * @param name 속성 이름
 * @param receiver 수신자 식(구조 분해의 계산된 키처럼 없으면 undefined)
 * @returns 그럴 수 있으면 true
 */
function keyMayBe(checker: ts.TypeChecker, key: ts.Expression, name: string, receiver: ts.Expression | undefined): boolean {
  const keys = literalKeys(checker, key);
  if (keys !== undefined) return keys.includes(name);
  if (receiver === undefined) return true;
  const type = checker.getTypeAtLocation(receiver);
  if ((type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 || type.getProperty(name) !== undefined) return true;
  // 문자열 인덱스 시그니처로 넓힌 수신자(`const bag: Record<string, any> = axios`)는 어떤 이름이든 가질 수 있다. 예전에는 선언된
  // 속성만 보아 이 별칭으로 꺼낸 `bag[key]`를 놓쳤다(재검토 5차 H7). 다만 꺼낸 값이 원시값뿐인 사전(`Record<string, string>`)은
  // `defaults`·`interceptors` 같은 객체를 내줄 수 없다. 그런 조회까지 세면 axios와 무관한 사전 하나가 모든 호출을 미확정으로
  // 만든다(재검토 6차 H7).
  const indexed = type.getStringIndexType();
  return indexed !== undefined && !isPrimitiveOnly(indexed);
}

/** 객체가 될 수 없는 원시 타입 플래그다. */
const PRIMITIVE_FLAGS = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike | ts.TypeFlags.BigIntLike
  | ts.TypeFlags.ESSymbolLike | ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Never;

/**
 * 타입이 원시값만 가질 수 있는지 본다(유니언은 모든 갈래가 그래야 한다). `any`·`unknown`·객체·타입 매개변수는 객체일 수 있다.
 *
 * @param type 타입
 * @returns 원시값뿐이면 true
 */
function isPrimitiveOnly(type: ts.Type): boolean {
  return (type.isUnion() ? type.types : [type]).every((part) => (part.flags & PRIMITIVE_FLAGS) !== 0);
}

/**
 * 키 식이 가질 수 있는 문자열 값이다(리터럴·리터럴 타입·그 유니언). 숫자 타입은 속성 이름이 아니라 빈 목록이다. 타입 표기로
 * 넓힌 상수(`const key: string = 'defaults'`)는 타입이 `string`이어도 값은 초기값 하나라서 초기값을 읽는다 — 예전에는 타입만 봐서
 * 이 키로 꺼낸 `axios[key]`를 `defaults`로 알아보지 못했다(재검토 4차 H7). 초기값으로 정하지 못하면 타입으로 정한다.
 *
 * @param checker 타입 검사기
 * @param key 키 식
 * @param depth 상수 초기값을 따라간 깊이
 * @returns 값 목록, 정하지 못하면 undefined
 */
function literalKeys(checker: ts.TypeChecker, key: ts.Expression, depth = 0): readonly string[] | undefined {
  const node = unwrap(key);
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (ts.isNumericLiteral(node)) return [];
  const initializer = ts.isIdentifier(node) && depth < 8 ? constInitializerOf(checker, node) : undefined;
  // 초기값을 읽지 못한 상수(`const key: 'defaults' = JSON.parse(…)`)는 선언한 타입으로 본다. 예전에는 초기값만 보고 포기해
  // 리터럴 타입 `'defaults'`인 키를 모르는 키로 넘겼다(재검토 5차 H7).
  const initial = initializer === undefined ? undefined : literalKeys(checker, initializer, depth + 1);
  if (initial !== undefined) return initial;
  // `any` 값은 타입 표기·단언을 거스르지 않고 들어간다: `const key: 'get' = JSON.parse('"defaults"')`의 값은 `defaults`다. 표기가
  // 검사되지 않은 자리의 리터럴 타입은 믿지 않는다. 예전에는 표기 `'get'`만 보고 `defaults`일 가능성을 지웠다(재검토 6차 H7).
  if (holdsUncheckedValue(checker, node)) return undefined;
  const type = checker.getTypeAtLocation(node);
  const keys: string[] = [];
  for (const part of type.isUnion() ? type.types : [type]) {
    if (part.isStringLiteral()) keys.push(part.value);
    else if ((part.flags & ts.TypeFlags.NumberLike) === 0) return undefined;
  }
  return keys;
}

/**
 * 키 식의 타입이 검사되지 않은 값(`any`) 위에 적은 표기·단언인지 본다: `any`인 식을 단언한 것(`x as 'get'`)이거나, 초기값이
 * `any`인 변수(`const key: 'get' = JSON.parse(…)`)를 가리키는 이름이다. 초기값이 없는 선언(`declare const key: 'get'`)과
 * 타입이 정해진 초기값(`const key: 'get' = pick()`)은 표기를 믿는다.
 *
 * @param checker 타입 검사기
 * @param node 껍질을 벗긴 키 식
 * @returns 표기를 믿을 수 없으면 true
 */
function holdsUncheckedValue(checker: ts.TypeChecker, node: ts.Expression): boolean {
  if (!ts.isIdentifier(node)) return isAnyValue(checker, node);
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return false;
  return isAnyValue(checker, declaration.initializer);
}

/**
 * 식이 타입 단언·괄호를 벗기면 `any`인 값인지 본다.
 *
 * @param checker 타입 검사기
 * @param expression 식
 * @returns `any`면 true
 */
function isAnyValue(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  let inner = expression;
  while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isTypeAssertionExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isNonNullExpression(inner)) inner = inner.expression;
  return (checker.getTypeAtLocation(inner).flags & ts.TypeFlags.Any) !== 0;
}

/**
 * 식별자가 `const`로 선언한 변수면 그 초기값이다(다시 대입할 수 없으므로 값이 그것 하나다).
 *
 * @param checker 타입 검사기
 * @param node 식별자
 * @returns 초기값, `const` 변수가 아니면 undefined
 */
function constInitializerOf(checker: ts.TypeChecker, node: ts.Identifier): ts.Expression | undefined {
  const declaration = checker.getSymbolAtLocation(node)?.valueDeclaration;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  return (declaration.parent.flags & ts.NodeFlags.Const) !== 0 ? declaration.initializer : undefined;
}

/**
 * 객체 리터럴이 구조 분해 대입의 대상 자리에 있는지 본다(`({ a: b } = x)`, 중첩 패턴, `for ({ a } of xs)`).
 *
 * @param literal 객체 리터럴
 * @returns 대상 자리면 true
 */
function isAssignmentPattern(literal: ts.Node): boolean {
  let current = literal;
  for (;;) {
    const parent = current.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) current = parent;
    else if (ts.isPropertyAssignment(parent) && parent.initializer === current) current = parent.parent;
    else if (ts.isBinaryExpression(parent)) {
      if (parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken || parent.left !== current) return false;
      // `{ a: { b } = {} }`의 안쪽 `=`는 기본값이라 바깥 패턴으로 더 올라간다.
      if (!ts.isPropertyAssignment(parent.parent) || parent.parent.initializer !== parent) return true;
      current = parent;
    } else return (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === current;
  }
}

/**
 * 속성 읽기가 바로 이어지는 접근으로 범위가 좁혀지는지 본다. `only`가 true면 `name`으로만 이어질 때(`interceptors.response`),
 * false면 `name`이 아닌 것으로만 이어질 때(`defaults.baseURL`) 좁혀진 것이다. 이어지는 접근이 없거나 키를 모르면 좁혀지지 않는다.
 *
 * @param checker 타입 검사기
 * @param node 속성 읽기
 * @param name 이어지는 속성 이름
 * @param only `name`으로만 이어지는지(true) `name`을 피해 이어지는지(false)
 * @returns 좁혀지면 true
 */
function continuesOnlyWith(checker: ts.TypeChecker, node: ts.Node, name: string, only: boolean): boolean {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  let parent = node.parent;
  while (ts.isParenthesizedExpression(parent) || ts.isNonNullExpression(parent) || ts.isAsExpression(parent)) parent = parent.parent;
  const keys = ts.isPropertyAccessExpression(parent) ? [parent.name.text]
    : ts.isElementAccessExpression(parent) && unwrap(parent.expression) === unwrap(node as ts.Expression) ? literalKeys(checker, parent.argumentExpression) : undefined;
  if (keys === undefined) return false;
  return only ? keys.length > 0 && keys.every((key) => key === name) : !keys.includes(name);
}

/**
 * 노드가 `defaults` 속성 접근인지 본다: `x.defaults`, 그리고 키 값이 `defaults`로 정해지는 `x['defaults']`·`x[key]`다. 값을
 * 정하지 못한 키(`let key: string`, 매개변수)는 수신자에 `defaults`가 있을 수 있으면 그럴 수 있다고 본다. 다만 바로 부르는 자리
 * (`api[method]('/users')`)는 메서드를 고르는 것이라 `defaults`를 꺼내는 것이 아니다.
 *
 * @param checker 타입 검사기
 * @param node 노드
 * @returns 맞거나 그럴 수 있으면 true
 */
function isDefaultsAccess(checker: ts.TypeChecker, node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'defaults';
  if (!ts.isElementAccessExpression(node)) return false;
  const keys = literalKeys(checker, node.argumentExpression);
  if (keys !== undefined) return keys.includes('defaults');
  return !isCalled(node) && keyMayBe(checker, node.argumentExpression, 'defaults', node.expression);
}

/**
 * 식이 (괄호·단언을 벗기면) 호출의 대상 자리에 있는지 본다.
 *
 * @param node 식
 * @returns 바로 부르면 true
 */
function isCalled(node: ts.Expression): boolean {
  let current: ts.Node = node;
  while (ts.isParenthesizedExpression(current.parent) || ts.isNonNullExpression(current.parent) || ts.isAsExpression(current.parent)) current = current.parent;
  return ts.isCallExpression(current.parent) && current.parent.expression === current;
}

/**
 * 구조 분해로 `defaults`를 통째로 꺼내는 자리면 그 원본 식이다: `const { defaults: d } = axios`, `({ defaults: d } = axios)`.
 * 안쪽 패턴으로 더 좁혀 꺼내는 것(`{ defaults: { baseURL } }`)은 통째로 꺼내는 것이 아니다.
 *
 * @param checker 타입 검사기
 * @param node 노드
 * @returns 원본 식, 그런 자리가 아니면 undefined
 */
function destructuredDefaultsSource(checker: ts.TypeChecker, node: ts.Node): ts.Expression | undefined {
  if (ts.isBindingElement(node)) {
    const declaration = node.parent.parent;
    if (!ts.isIdentifier(node.name) || !ts.isVariableDeclaration(declaration) || !readsMember(checker, node, 'defaults')) return undefined;
    return declaration.initializer;
  }
  if (!ts.isPropertyAssignment(node) && !ts.isShorthandPropertyAssignment(node)) return undefined;
  const assignment = node.parent.parent;
  if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken || assignment.left !== node.parent) return undefined;
  if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(unwrap(node.initializer))) return undefined;
  return readsMember(checker, node, 'defaults') ? assignment.right : undefined;
}

/**
 * 속성 접근의 값이 더 좁은 속성으로 이어지지 않고 통째로 쓰이는지 본다(별칭에 담기, 인자로 넘기기).
 *
 * @param node 속성 접근
 * @returns 통째로 쓰이면 true
 */
function takenAsValue(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): boolean {
  let current: ts.Node = node;
  while (ts.isParenthesizedExpression(current.parent) || ts.isNonNullExpression(current.parent) || ts.isAsExpression(current.parent)) current = current.parent;
  const parent = current.parent;
  return !((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === current);
}

/** 소스 trivia에 영향받지 않고 interceptor 속성 접근 사슬을 찾는다. */
function hasInterceptorAccess(expression: ts.Expression): boolean {
  let node = unwrap(expression);
  while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if ((ts.isPropertyAccessExpression(node) && node.name.text === 'interceptors')
      || (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'interceptors')) return true;
    node = unwrap(node.expression);
  }
  return false;
}

/** 뒤쪽 override부터 속성을 찾는다. 미상 설정은 앞 설정의 부재 증명을 가린다. */
export function configValue(configs: readonly ClientConfig[], name: string): ConfigValue {
  for (const config of configs.toReversed()) {
    if (config === null) return null;
    if (config.has(name)) return config.get(name)!;
  }
  return undefined;
}
