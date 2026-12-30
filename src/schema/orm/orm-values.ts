/**
 * ORM·드라이버 값의 출처를 구문과 이름 해석만으로 판정하는 평가기다.
 *
 * 식 하나가 "Drizzle 테이블 객체", "TypeORM 저장소", "knex 인스턴스", "D1 바인딩" 같은 값인지를
 * 선언·초기값·타입 표기·데코레이터를 따라가며 판정한다. ORM별 판정(어떤 import의 어떤 호출이 무엇을
 * 만드는가)은 `OrmValueRules`로 꽂는다 — 평가기 자체는 ORM을 모른다. 증명하지 못한 값은 `unknown`이며,
 * 호출자는 unknown 수신자를 사실로 내지 않는다(같은 이름의 다른 메서드를 테이블 사용으로 오독하지 않기 위해).
 */

import ts from 'typescript';

import type { SymbolWrites } from '../../scan/write-index.ts';
import { type BindingOrigin, type OrmBinder } from './orm-binder.ts';
import type { DrizzleTable, SequelizeModel, TypeormEntity } from './orm-model.ts';

/** 평가 결과다. ORM과 무관한 값은 `unknown`이다. */
export type OrmValue =
  | { readonly kind: 'unknown' }
  /** 해석하지 않은 외부 패키지 export다. `name`은 `*`·`default`·`a.b` 꼴 경로다. */
  | { readonly kind: 'external'; readonly module: string; readonly name: string }
  | { readonly kind: 'module'; readonly sourceFile: ts.SourceFile }
  | { readonly kind: 'object'; readonly node: ts.ObjectLiteralExpression }
  | { readonly kind: 'string'; readonly value: string; readonly node: ts.StringLiteralLike }
  | { readonly kind: 'function'; readonly node: ts.SignatureDeclaration }
  | { readonly kind: 'drizzle-schema'; readonly schema: string | undefined }
  | { readonly kind: 'drizzle-creator'; readonly rename: ((name: string) => string) | undefined }
  | { readonly kind: 'drizzle-table'; readonly table: DrizzleTable }
  /** `schema`는 관계형 쿼리 스키마를 주는 식(`drizzle(c, { schema })`) 또는 타입 인자(`typeof schema`)다. */
  | { readonly kind: 'drizzle-db'; readonly schema: DrizzleSchemaSource }
  | { readonly kind: 'drizzle-query'; readonly schema: DrizzleSchemaSource }
  /** 증명된 Drizzle 클라이언트에서 시작한 쿼리 빌더(`db.select()`, `db.update(t).set(…)`)와 그 서브쿼리·CTE(`….as('q')`)다. */
  | { readonly kind: 'drizzle-builder' }
  | { readonly kind: 'typeorm-entity'; readonly entity: TypeormEntity }
  | { readonly kind: 'typeorm-repository'; readonly entity: TypeormEntity }
  | { readonly kind: 'typeorm-manager' }
  | { readonly kind: 'sequelize' }
  | { readonly kind: 'sequelize-model'; readonly model: SequelizeModel }
  | { readonly kind: 'knex' }
  | { readonly kind: 'sql-client'; readonly driver: string }
  | { readonly kind: 'sql-tag'; readonly driver: string };

/** 모름 값이다. */
export const UNKNOWN: OrmValue = { kind: 'unknown' };

/** 평가 깊이 상한이다. 긴 초기값·반환 사슬을 끊는다. */
const MAX_DEPTH = 48;

/**
 * 문맥에 기댄 타입 값을 다시 계산하는 횟수 상한이다. 정확한 재사용 조건이 맞지 않는 넓은 순환(여러 선언이 서로의
 * `typeof`를 합 타입으로 참조)은 계산 중인 선언 집합마다 다시 계산해야 해서 선언 수에 지수적으로 늘어난다. 상한을
 * 넘으면 그런 재계산을 모르는 값으로 끊고 limitation으로 알린다. 보통 코드는 다시 계산할 일이 거의 없다.
 */
const MAX_CONTEXTUAL_RECOMPUTATIONS = 10_000;

/** 비어 있는 노드 집합이다(문맥 조건이 없는 자리에 공유한다). */
const NO_NODES: ReadonlySet<ts.Node> = new Set();

/** 비어 있는 식 집합이다(깊이로 끊은 식이 없는 자리에 공유한다). */
const NO_EXPRESSIONS: ReadonlySet<ts.Expression> = new Set();

/** 깊이 상한·순환 감지에 걸리지 않고 계산한 타입 값이다. */
interface SettledType {
  readonly value: OrmValue;
  /** 계산 안에서 가장 깊게 진입한 평가 깊이와 이 타입의 진입 깊이의 차다. */
  readonly span: number;
}

/**
 * 깊이 상한·순환 감지에 걸려 문맥에 기댄 타입 값과, 그 값을 다시 써도 되는 문맥 조건이다. 같은 진입 깊이에서 아래
 * 조건이 모두 맞으면 다시 계산해도 같은 길로 같은 자리에서 끊기므로 값이 같다.
 */
interface CutType {
  readonly value: OrmValue;
  /** 계산이 순환 감지로 끊은 바깥 노드(진입 전부터 계산 중이던 노드)다. 모두 지금도 계산 중이어야 한다. */
  readonly outer: ReadonlySet<ts.Node>;
  /** 계산이 끝까지 계산한 선언이다. 하나라도 지금 계산 중이면 다시 계산할 때 그 자리에서 끊긴다. */
  readonly inner: ReadonlySet<ts.Node>;
  /** 계산이 깊이 상한으로 끊은 식이다. 그 뒤 메모되면 다시 계산할 때 그 자리에서 메모를 읽으므로 값이 달라질 수 있다. */
  readonly depthCuts: ReadonlySet<ts.Expression>;
}

/** 계산 중인 타입 값 하나가 모으는 문맥 조건이다(필요할 때만 집합을 만든다). */
interface TypeFrame {
  /** 이 타입 값의 진입 깊이다. */
  readonly entry: number;
  /** `CutType.outer`의 재료다. */
  outer: Set<ts.Node> | undefined;
  /** `CutType.inner`의 재료다. */
  inner: Set<ts.Node> | undefined;
  /** `CutType.depthCuts`의 재료다. */
  depthCuts: Set<ts.Expression> | undefined;
}

/**
 * ORM별 판정 규칙이다. 각 메서드는 판정하지 못하면 undefined를 돌려 다음 규칙에 넘긴다.
 */
export interface OrmValueRules {
  /** `callee(...)` 호출. `callee`는 호출 대상 식의 값이다. */
  call?(callee: OrmValue, node: ts.CallExpression): OrmValue | undefined;
  /** `receiver.method(...)` 호출. */
  methodCall?(receiver: OrmValue, method: string, node: ts.CallExpression): OrmValue | undefined;
  /** `new callee(...)`. */
  construct?(callee: OrmValue, node: ts.NewExpression): OrmValue | undefined;
  /** `receiver.name` 접근. */
  member?(receiver: OrmValue, name: string, node: ts.Expression): OrmValue | undefined;
  /** 타입 참조. `target`은 타입 이름의 값(외부 import·전역 이름 등)이다. */
  typeReference?(target: OrmValue | { readonly kind: 'global'; readonly name: string }, node: ts.TypeReferenceNode): OrmValue | undefined;
  /** 클래스 선언의 값(엔터티·모델 클래스). */
  classValue?(node: ts.ClassLikeDeclaration): OrmValue | undefined;
  /** 데코레이터가 값을 정하는 매개변수·필드(`@InjectRepository(User)`). */
  decorated?(decorators: readonly ts.Decorator[]): OrmValue | undefined;
  /** 호출 인자인 콜백의 매개변수(`knex.transaction(trx => …)`). */
  callbackParameter?(call: ts.CallExpression, callee: OrmValue, parameterIndex: number): OrmValue | undefined;
  /** 식별자가 선언되지 않은 전역 이름일 때. */
  global?(name: string, node: ts.Identifier): OrmValue | undefined;
}

/** 값 평가기다. 프로젝트 하나에 하나를 둔다. */
export class OrmEvaluator {
  /** 이름 해석기다. */
  readonly binder: OrmBinder;
  /** ORM별 규칙이다. */
  private readonly rules: OrmValueRules[] = [];
  /** 식 노드 → 값 메모다. */
  private readonly memo = new Map<ts.Node, OrmValue>();
  /** 대체식의 왼쪽을 "값이 있을 때의 값"으로 읽는 동안 쓰는 메모다(같은 식이라도 보통 값과 다를 수 있다). */
  private readonly presentMemo = new Map<ts.Node, OrmValue>();
  /** 대체식의 왼쪽을 읽는 중인 깊이다(0이면 보통 평가). */
  private presenting = 0;
  /**
   * 타입 노드 → 값 메모다. 깊이 상한·순환 감지에 한 번도 걸리지 않고 계산한 값만 둔다. 같은 별칭을 여러 번
   * 참조하는 합 타입 사슬을 참조마다 다시 펼치면 비용이 분기^깊이로 커진다. 깊이 폭을 함께 둬, 더 깊은 위치에서
   * 다시 계산했다면 상한에 걸렸을 자리에는 쓰지 않는다.
   */
  private readonly typeMemo = new Map<ts.TypeNode, SettledType>();
  /**
   * 깊이 상한·순환 감지에 걸려 문맥에 기댄 타입 값을 진입 깊이별로 둔 메모다. 노드만으로 메모하면 깊은 위치에서
   * 끊긴 값이 얕은 위치의 평가를 덮으므로 진입 깊이가 같고, 계산 중인 노드와 식 메모가 `CutType`의 조건에 맞을
   * 때만 다시 쓴다. 순환으로 끊긴 값은 그 순간 계산 중이던 선언에, 깊이로 끊긴 값은 그 식이 아직 메모되지 않았음에
   * 기대므로, 깊이만 같다고 다시 쓰면 평가 순서에 따라 사실이 사라진다.
   */
  private readonly cutTypeMemo = new Map<ts.TypeNode, Map<number, CutType[]>>();
  /**
   * 타입 표기 멤버 탐색 메모다: 타입 노드·인터페이스 선언 → `깊이:이름` → 멤버 타입(없으면 null).
   * 탐색은 구문과 이름 해석만 보는 순수 함수라 `resetCache` 뒤에도 그대로 맞는다.
   */
  private readonly memberTypeMemo = new Map<ts.Node, Map<string, ts.TypeNode | null>>();
  /** 계산 중인 노드 → 계산을 시작한 평가 깊이다(순환 감지, 끊은 노드가 어느 타입 값의 바깥인지 판정). */
  private readonly computing = new Map<ts.Node, number>();
  /** 계산 중인 타입 값의 문맥 조건이다(안쪽이 뒤). */
  private readonly typeFrames: TypeFrame[] = [];
  /** 현재 평가 깊이다. */
  private depth = 0;
  /** 지금 계산 중인 타입 값 안에서 가장 깊게 진입한 평가 깊이다(메모한 값의 깊이 폭을 잰다). */
  private reach = 0;
  /** 깊이 상한·순환 감지로 평가를 끊은 누적 횟수다. 계산 전후 값이 다르면 그 결과는 문맥에 기댄 것이다. */
  private cutoffs = 0;
  /** 문맥에 기댄 타입 값을 조건이 맞지 않아 다시 계산한 누적 횟수다. */
  private recomputations = 0;
  /** 재계산 상한을 넘어 타입 값을 모르는 값으로 끊은 적이 있는지 여부다. */
  private truncated = false;

  /**
   * @param binder 이름 해석기
   */
  constructor(binder: OrmBinder) {
    this.binder = binder;
  }

  /**
   * 깊이 상한·순환 감지로 평가를 끊은 누적 횟수다. 호출자는 계산 전후 값을 비교해, 그 결과가 진행 중인 계산·깊이에
   * 기댄 것인지(다른 순서로 다시 계산하면 달라질 수 있어 메모하면 안 되는지) 안다.
   */
  get cutoffCount(): number {
    return this.cutoffs;
  }

  /**
   * 문맥에 기댄 타입 값의 재계산이 상한(`MAX_CONTEXTUAL_RECOMPUTATIONS`)을 넘어 일부 값을 모르는 값으로 끊었는지
   * 여부다. 참이면 그 값에 기댄 사용이 빠졌을 수 있으므로 호출자가 limitation으로 알린다.
   */
  get evaluationTruncated(): boolean {
    return this.truncated;
  }

  /**
   * 규칙을 더한다. 먼저 더한 규칙이 우선한다.
   *
   * @param rules 규칙
   */
  addRules(rules: OrmValueRules): void {
    this.rules.push(rules);
  }

  /** 메모를 비운다. 선언 수집이 끝나 규칙의 답이 바뀔 수 있을 때 부른다. */
  resetCache(): void {
    this.memo.clear();
    this.presentMemo.clear();
    this.typeMemo.clear();
    this.cutTypeMemo.clear();
  }

  /**
   * 식의 값을 돌려준다.
   *
   * @param expression 식
   * @returns 값
   */
  valueOf(expression: ts.Expression): OrmValue {
    // 대체식의 왼쪽을 읽는 동안에는 조건식의 nullish 갈래를 빼고 읽으므로({@link presentValue}) 메모를 따로 둔다.
    const memo = this.presenting > 0 ? this.presentMemo : this.memo;
    const cached = memo.get(expression);
    if (cached !== undefined) return cached;
    if (this.computing.has(expression)) return this.cycleCut(expression);
    if (this.depth >= MAX_DEPTH) return this.depthCut(expression);
    this.enter(expression);
    try {
      const value = this.compute(expression);
      memo.set(expression, value);
      return value;
    } finally {
      this.leave(expression);
    }
  }

  /**
   * 타입 표기의 값을 돌려준다. 같은 노드는 한 번만 계산한다(문맥에 기댄 값은 같은 진입 깊이에서 문맥 조건이 맞을
   * 때만 다시 쓴다).
   *
   * @param type 타입 노드
   * @returns 값
   */
  typeValue(type: ts.TypeNode): OrmValue {
    const settled = this.settledType(type);
    if (settled !== undefined) return settled;
    if (this.depth >= MAX_DEPTH) return this.cutOff(UNKNOWN);
    const cuts = this.cutTypeMemo.get(type)?.get(this.depth);
    if (cuts === undefined) return this.computeTypeValue(type);
    const fitting = cuts.find((cut) => this.fits(cut));
    return fitting === undefined ? this.recomputeTypeValue(type) : this.reuseCut(fitting);
  }

  /**
   * 문맥 조건이 맞는 메모가 없는 타입 값을 다시 계산한다. 재계산 상한을 넘었으면 계산하지 않고 모름 값으로 끊는다.
   *
   * @param type 타입 노드
   * @returns 값
   */
  private recomputeTypeValue(type: ts.TypeNode): OrmValue {
    if (this.recomputations >= MAX_CONTEXTUAL_RECOMPUTATIONS) {
      this.truncated = true;
      return this.cutOff(UNKNOWN);
    }
    this.recomputations++;
    return this.computeTypeValue(type);
  }

  /**
   * 문맥에 기댄 타입 값을 지금 다시 써도 되는지 본다: 끊은 바깥 노드가 모두 아직 계산 중이고, 끝까지 계산한 선언은
   * 하나도 계산 중이 아니며, 깊이로 끊은 식이 아직 메모되지 않았다.
   *
   * @param cut 문맥에 기댄 타입 값
   * @returns 다시 써도 되면 true
   */
  private fits(cut: CutType): boolean {
    for (const node of cut.outer) if (!this.computing.has(node)) return false;
    for (const node of this.computing.keys()) if (cut.inner.has(node)) return false;
    return !this.anyMemoized(cut.depthCuts);
  }

  /**
   * 식 가운데 하나라도 메모되었는지 본다.
   *
   * @param expressions 식
   * @returns 메모된 식이 있으면 true
   */
  private anyMemoized(expressions: ReadonlySet<ts.Expression>): boolean {
    for (const expression of expressions) if (this.memo.has(expression)) return true;
    return false;
  }

  /**
   * 문맥에 기댄 타입 값을 다시 쓴다. 그 값의 문맥 조건을 감싼 타입 값에 넘기고 끊김으로 센다.
   *
   * @param cut 문맥에 기댄 타입 값
   * @returns 값
   */
  private reuseCut(cut: CutType): OrmValue {
    const frame = this.typeFrames.at(-1);
    if (frame !== undefined) this.mergeContext(frame, cut);
    return this.cutOff(cut.value);
  }

  /**
   * 안쪽 타입 값의 문맥 조건을 감싼 타입 값에 더한다. 바깥 노드는 감싼 타입 값보다 먼저 계산을 시작한 것만 남긴다
   * (나중에 시작한 노드에서 끊긴 자리는 감싼 타입 값을 다시 계산해도 같은 길로 다시 끊긴다).
   *
   * @param frame 감싼 타입 값의 문맥 조건
   * @param cut 안쪽 타입 값의 문맥 조건
   */
  private mergeContext(frame: TypeFrame, cut: CutType): void {
    for (const node of cut.outer) if (this.startedBefore(node, frame)) (frame.outer ??= new Set()).add(node);
    for (const node of cut.inner) (frame.inner ??= new Set()).add(node);
    for (const expression of cut.depthCuts) (frame.depthCuts ??= new Set()).add(expression);
  }

  /**
   * 계산 중인 노드가 타입 값보다 먼저 계산을 시작했는지(그 타입 값의 바깥인지) 본다. 노드는 계산 중이어야 한다.
   *
   * @param node 계산 중인 노드
   * @param frame 타입 값의 문맥 조건
   * @returns 바깥이면 true
   */
  private startedBefore(node: ts.Node, frame: TypeFrame): boolean {
    return this.computing.get(node)! < frame.entry;
  }

  /**
   * 노드 계산을 시작한다(순환 감지에 등록하고 깊이를 내린다).
   *
   * @param node 식 또는 선언
   */
  private enter(node: ts.Node): void {
    this.computing.set(node, this.depth);
    this.descend();
  }

  /**
   * 노드 계산을 끝낸다.
   *
   * @param node 식 또는 선언
   */
  private leave(node: ts.Node): void {
    this.depth--;
    this.computing.delete(node);
  }

  /**
   * 계산 중인 노드를 다시 만나 끊는다. 끊은 노드가 지금 타입 값보다 먼저 계산을 시작했으면 그 타입 값은 이 노드가
   * 계산 중인 문맥에서만 같은 값이므로 바깥 노드로 적는다.
   *
   * @param node 다시 만난 노드
   * @returns 모름 값
   */
  private cycleCut(node: ts.Node): OrmValue {
    const frame = this.typeFrames.at(-1);
    if (frame !== undefined && this.startedBefore(node, frame)) (frame.outer ??= new Set()).add(node);
    return this.cutOff(UNKNOWN);
  }

  /**
   * 깊이 상한에서 식 평가를 끊는다. 그 식이 나중에 메모되면 같은 자리를 다시 계산할 때 메모를 읽으므로, 감싼 타입
   * 값은 그 식이 아직 메모되지 않은 동안만 다시 쓸 수 있다.
   *
   * @param expression 끊은 식
   * @returns 모름 값
   */
  private depthCut(expression: ts.Expression): OrmValue {
    const frame = this.typeFrames.at(-1);
    if (frame !== undefined) (frame.depthCuts ??= new Set()).add(expression);
    return this.cutOff(UNKNOWN);
  }

  /**
   * 문맥과 무관하게 메모한 타입 값을 돌려준다. 지금 깊이에서 다시 계산했다면 깊이 상한에 걸렸을 값이면
   * undefined다(그때는 다시 계산해 상한이 끊는 위치를 메모 전과 같게 둔다).
   *
   * @param type 타입 노드
   * @returns 값 또는 undefined
   */
  private settledType(type: ts.TypeNode): OrmValue | undefined {
    const settled = this.typeMemo.get(type);
    if (settled === undefined || this.depth + settled.span >= MAX_DEPTH) return undefined;
    this.reach = Math.max(this.reach, this.depth + settled.span);
    return settled.value;
  }

  /**
   * 타입 값을 계산해 메모에 둔다. 계산 안에서 닿은 가장 깊은 진입 깊이를 바깥 계산에 넘긴다.
   *
   * @param type 타입 노드
   * @returns 값
   */
  private computeTypeValue(type: ts.TypeNode): OrmValue {
    const frame: TypeFrame = { entry: this.depth, outer: undefined, inner: undefined, depthCuts: undefined };
    const outerReach = this.reach;
    const cutoffsBefore = this.cutoffs;
    this.typeFrames.push(frame);
    this.reach = frame.entry;
    this.descend();
    try {
      const value = this.computeType(type);
      if (this.cutoffs === cutoffsBefore) this.typeMemo.set(type, { value, span: this.reach - frame.entry });
      else this.rememberCut(type, frame, value);
      return value;
    } finally {
      this.depth--;
      this.typeFrames.pop();
      this.reach = Math.max(outerReach, this.reach);
    }
  }

  /**
   * 평가 깊이를 한 단계 내린다. 진입 깊이를 `reach`에 반영해 메모한 타입 값의 깊이 폭을 잴 수 있게 한다.
   */
  private descend(): void {
    this.reach = Math.max(this.reach, this.depth);
    this.depth++;
  }

  /**
   * 문맥에 기댄 타입 값을 진입 깊이별 메모에 두고, 그 문맥 조건을 감싼 타입 값에 넘긴다(감싼 값도 같은 문맥에 기댄다).
   * 깊이로 끊은 식이 이미 메모된 값은 다시 쓸 일이 없으므로 함께 버린다.
   *
   * @param type 타입 노드
   * @param frame 이 타입 값의 문맥 조건
   * @param value 값
   */
  private rememberCut(type: ts.TypeNode, frame: TypeFrame, value: OrmValue): void {
    const cut: CutType = { value, outer: frame.outer ?? NO_NODES, inner: frame.inner ?? NO_NODES, depthCuts: frame.depthCuts ?? NO_EXPRESSIONS };
    const byDepth = this.cutTypeMemo.get(type) ?? new Map<number, CutType[]>();
    const current = (byDepth.get(frame.entry) ?? []).filter((known) => !this.anyMemoized(known.depthCuts));
    byDepth.set(frame.entry, [...current, cut]);
    this.cutTypeMemo.set(type, byDepth);
    const parent = this.typeFrames.at(-2);
    if (parent !== undefined) this.mergeContext(parent, cut);
  }

  /**
   * 깊이 상한·순환 감지로 끊었음을 기록하고 값을 그대로 돌려준다. 바깥 계산이 문맥에 기댄 결과임을 알게 한다.
   *
   * @param value 끊은 자리의 값
   * @returns 같은 값
   */
  private cutOff(value: OrmValue): OrmValue {
    this.cutoffs++;
    return value;
  }

  /**
   * 선언의 값을 돌려준다(변수 초기값·타입 표기·클래스·함수·매개변수).
   *
   * @param declaration 선언
   * @returns 값
   */
  declarationValue(declaration: ts.Declaration): OrmValue {
    if (this.computing.has(declaration)) return this.cycleCut(declaration);
    if (this.depth >= MAX_DEPTH) return this.cutOff(UNKNOWN);
    // 선언은 메모하지 않으므로, 이 선언이 나중에 계산 중일 때 감싼 타입 값을 다시 계산하면 여기서 끊긴다.
    const frame = this.typeFrames.at(-1);
    if (frame !== undefined) (frame.inner ??= new Set()).add(declaration);
    this.enter(declaration);
    try {
      return this.computeDeclaration(declaration);
    } finally {
      this.leave(declaration);
    }
  }

  /**
   * 이름 해석 결과를 값으로 바꾼다.
   *
   * @param origin 해석 결과
   * @param node 이름 노드(전역 규칙용)
   * @returns 값
   */
  originValue(origin: BindingOrigin, node: ts.Node): OrmValue {
    switch (origin.kind) {
      case 'external': return { kind: 'external', module: origin.module, name: origin.name };
      case 'module': return { kind: 'module', sourceFile: origin.sourceFile };
      case 'declaration': return this.unreachedInitializer(origin.declaration, node) ?? this.declarationValue(origin.declaration);
      case 'global': return ts.isIdentifier(node) ? this.firstRule((rules) => rules.global?.(origin.name, node)) : UNKNOWN;
      default: return UNKNOWN;
    }
  }

  /**
   * 읽는 자리에서 아직 실행됐다고 볼 수 없는 `var` 초기값이면 그 값 대신 쓸 값이다. 조건 아래 블록의 초기값
   * (`if (flag) { var name = 'old'; }`)과 읽기보다 뒤에 있는 초기값은 읽는 값이 아닐 수 있으므로 타입 표기만 본다
   * (재검토 3차 H2).
   *
   * @param declaration 선언
   * @param read 읽는 자리
   * @returns 대신 쓸 값, 초기값을 믿어도 되면 undefined
   */
  private unreachedInitializer(declaration: ts.Declaration, read: ts.Node): OrmValue | undefined {
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined || this.binder.writes.initializerReaches(declaration, read)) return undefined;
    return declaration.type === undefined ? UNKNOWN : this.typeValue(declaration.type);
  }

  /**
   * 함수가 돌려주는 값이다: 반환 타입 표기, 식 본문, 또는 모든 return 식이 같은 값일 때 그 값.
   *
   * @param node 함수 노드
   * @returns 값
   */
  returnValue(node: ts.SignatureDeclaration): OrmValue {
    if (node.type !== undefined) return this.typeValue(unwrapPromise(node.type));
    const body = (node as ts.FunctionLikeDeclaration).body;
    if (body === undefined) return UNKNOWN;
    if (!ts.isBlock(body)) return this.valueOf(body);
    const values = returnExpressions(body).map((expression) => this.valueOf(expression));
    return sameValue(values);
  }

  /**
   * 객체 값의 멤버 값을 돌려준다(`receiver.name`과 같은 규칙).
   *
   * @param receiver 수신자 값
   * @param name 멤버 이름
   * @param node 접근 식(규칙용)
   * @returns 값
   */
  memberValue(receiver: OrmValue, name: string, node: ts.Expression): OrmValue {
    if (receiver.kind === 'module') {
      const origin = this.binder.exportsOf(receiver.sourceFile).get(name);
      return origin === undefined ? UNKNOWN : this.originValue(origin, node);
    }
    if (receiver.kind === 'external' && (receiver.name === '*' || receiver.name === 'default')) {
      return { kind: 'external', module: receiver.module, name };
    }
    if (receiver.kind === 'object') {
      const initializer = this.propertyOf(receiver.node, name);
      if (initializer === null) return UNKNOWN;
      if (initializer !== undefined) return this.valueOf(initializer);
    }
    const ruled = this.firstRule((rules) => rules.member?.(receiver, name, node));
    if (ruled.kind !== 'unknown') return ruled;
    return receiver.kind === 'external' ? { kind: 'external', module: receiver.module, name: `${receiver.name}.${name}` } : UNKNOWN;
  }

  /**
   * 객체 리터럴의 속성 값 식을 스프레드까지 따라 찾는다(뒤의 속성이 앞을 덮는다). 그 객체를 담은 변수의 속성이 선언
   * 뒤에 바뀌면(`T.u = 'b'`, `Object.assign(T, …)`) 리터럴의 값을 믿지 않는다.
   *
   * @param object 객체 리터럴
   * @param name 속성 이름
   * @param depth 스프레드 깊이
   * @returns 값 식, 없으면 undefined, 풀지 못한 스프레드가 가리거나 선언 뒤의 쓰기가 바꿀 수 있으면 null
   */
  propertyOf(object: ts.ObjectLiteralExpression, name: string, depth = 0): ts.Expression | undefined | null {
    if (this.memberMutated(object, name)) return null;
    for (let index = object.properties.length - 1; index >= 0; index--) {
      const property = object.properties[index]!;
      if (ts.isPropertyAssignment(property) && propertyNameText(property.name) === name) return property.initializer;
      if (ts.isShorthandPropertyAssignment(property) && property.name.text === name) return property.name;
      if (!ts.isSpreadAssignment(property)) continue;
      const spread = depth > 4 ? UNKNOWN : this.valueOf(property.expression);
      if (spread.kind !== 'object') return null;
      const found = this.propertyOf(spread.node, name, depth + 1);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * 규칙을 차례로 물어 첫 답을 돌려준다.
   *
   * @param ask 규칙 하나에 묻는 함수
   * @returns 첫 답 또는 unknown
   */
  private firstRule(ask: (rules: OrmValueRules) => OrmValue | undefined): OrmValue {
    for (const rules of this.rules) {
      const value = ask(rules);
      if (value !== undefined) return value;
    }
    return UNKNOWN;
  }

  /**
   * 식 종류별 계산이다.
   *
   * @param expression 식
   * @returns 값
   */
  private compute(expression: ts.Expression): OrmValue {
    if (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression) || ts.isSatisfiesExpression(expression)
      || ts.isAwaitExpression(expression)) {
      return this.valueOf(expression.expression);
    }
    if (ts.isAsExpression(expression) || ts.isTypeAssertionExpression(expression)) {
      const typed = this.typeValue(expression.type);
      return typed.kind === 'unknown' ? this.valueOf(expression.expression) : typed;
    }
    if (ts.isIdentifier(expression)) return this.originValue(this.binder.originOf(expression), expression);
    if (ts.isPropertyAccessExpression(expression)) return this.propertyAccess(expression);
    if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) {
      return this.memberValue(this.valueOf(expression.expression), expression.argumentExpression.text, expression);
    }
    if (ts.isCallExpression(expression)) return this.callValue(expression);
    if (ts.isNewExpression(expression)) return this.firstRule((rules) => rules.construct?.(this.valueOf(expression.expression), expression));
    return this.literalValue(expression);
  }

  /**
   * 리터럴·조건·이항 식의 값이다.
   *
   * @param expression 식
   * @returns 값
   */
  private literalValue(expression: ts.Expression): OrmValue {
    if (ts.isStringLiteralLike(expression)) return { kind: 'string', value: expression.text, node: expression };
    if (ts.isObjectLiteralExpression(expression)) return { kind: 'object', node: expression };
    if (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)) return { kind: 'function', node: expression };
    if (ts.isConditionalExpression(expression)) {
      const value = sameValue([expression.whenTrue, expression.whenFalse].filter((branch) => !isNullish(branch)).map((branch) => this.valueOf(branch)));
      // nullish 갈래가 있으면 이 식은 값이 없을 수도 있다. 이름을 정하는 값(문자열·객체·테이블 등)은 "없으면 기본 이름"으로 읽히므로
      // 다른 갈래로 확정하지 않는다: `text(flag ? 'old' : void 0)`·`@Entity(flag ? 'old' : undefined)`의 실제 이름은 기본 이름일 수
      // 있다(재검토 5차 H8). 클라이언트·저장소 같은 수신자 종류는 값이 없으면 호출 자체가 없으므로 그대로 읽는다. 대체식의 왼쪽을
      // 읽는 중이면 nullish 갈래는 대체식이 오른쪽 값과 견주어 따지므로 값이 있는 갈래를 그대로 돌려준다.
      const optional = this.presenting === 0 && (isNullish(expression.whenTrue) || isNullish(expression.whenFalse));
      return optional && NAMING_KINDS.has(value.kind) ? UNKNOWN : value;
    }
    if (ts.isBinaryExpression(expression) && isFallbackOperator(expression.operatorToken.kind)) return this.fallbackValue(expression);
    return UNKNOWN;
  }

  /**
   * 식이 값을 가질 때의 값이다: 변수·속성·호출을 따라가며 만나는 조건식의 nullish 갈래를 빼고 읽는다. 대체식(`??`·`||`)의 왼쪽만
   * 이렇게 읽는다 — 값이 없는 경우는 대체식이 {@link mayBeNullish}로 따로 따진다.
   *
   * @param expression 식
   * @returns 값이 있을 때의 값
   */
  private presentValue(expression: ts.Expression): OrmValue {
    this.presenting++;
    try {
      return this.valueOf(expression);
    } finally {
      this.presenting--;
    }
  }

  /**
   * `left ?? right`·`left || right`의 값이다. 왼쪽이 `null`·`undefined` 리터럴이면 오른쪽이고, 왼쪽을 알면 왼쪽이다
   * (`||`에서 빈 문자열은 오른쪽). 왼쪽을 모르면 오른쪽이 클라이언트·저장소 같은 수신자 종류일 때만 오른쪽으로 읽는다
   * (`globalThis.pool ?? new Pool()`): 이름을 정하는 값(문자열·객체·함수·테이블·엔터티)은 왼쪽이 실행 중에 다른 값을
   * 줄 수 있으므로 모른다(`process.env.TABLE ?? 'defaults'`).
   *
   * @param expression `??`·`||` 식
   * @returns 값
   */
  private fallbackValue(expression: ts.BinaryExpression): OrmValue {
    if (isNullish(skipExpressionWrappers(expression.left))) return this.valueOf(expression.right);
    // 왼쪽은 값이 있을 때의 값으로 읽는다: nullish 갈래는 아래에서 오른쪽 값과 견주어 따진다.
    const left = this.presentValue(expression.left);
    const isLogicalOr = expression.operatorToken.kind === ts.SyntaxKind.BarBarToken;
    if (left.kind === 'string' && left.value === '' && isLogicalOr) return this.valueOf(expression.right);
    // 왼쪽이 `cond ? 'old' : null`처럼 nullish일 수 있으면 오른쪽도 결과일 수 있다: 두 값이 같을 때만 그 값이다.
    if (left.kind !== 'unknown') return this.mayBeNullish(expression.left, 0) ? sameValue([left, this.valueOf(expression.right)]) : left;
    const right = this.valueOf(expression.right);
    return NAMING_KINDS.has(right.kind) ? UNKNOWN : right;
  }

  /**
   * 식이 `null`·`undefined`가 될 수 있는지 구문으로 본다: nullish 리터럴, nullish 갈래가 있는 조건식, 오른쪽이 nullish일 수 있는
   * `??`·`||`, 그런 식을 초기값·대입값으로 가진 변수, 그런 식을 값으로 가진 객체 속성(`names.table`), 그런 식을 돌려주는 프로젝트
   * 함수의 호출(`getName()`)이다. 조건식의 값({@link literalValue})은 nullish 갈래를 빼고 읽으므로, 대체식(`??`·`||`)은 이것으로
   * 빠진 갈래를 되살린다. 속성·호출을 거치면 갈래가 사라져 `names.table ?? 'live'`가 `'old'`로 굳던 것을 막는다(재검토 2차 H8).
   * 출처를 따라가지 못한 속성·구조 분해·매개변수는 nullish일 수 있다고 본다.
   *
   * @param expression 식
   * @param depth 변수·갈래를 따라간 깊이
   * @returns nullish일 수 있으면 true(깊이 상한을 넘으면 그럴 수 있다고 본다)
   */
  mayBeNullish(expression: ts.Expression, depth = 0): boolean {
    let node = skipExpressionWrappers(expression);
    // `await`는 값을 꺼낼 뿐이라 기다린 식이 nullish일 수 있으면 결과도 그렇다.
    while (ts.isAwaitExpression(node)) node = skipExpressionWrappers(node.expression);
    if (depth > 8 || isNullish(node)) return true;
    if (ts.isConditionalExpression(node)) return this.mayBeNullish(node.whenTrue, depth + 1) || this.mayBeNullish(node.whenFalse, depth + 1);
    if (ts.isBinaryExpression(node) && isFallbackOperator(node.operatorToken.kind)) return this.mayBeNullish(node.right, depth + 1);
    if (ts.isPropertyAccessExpression(node)) return this.memberMayBeNullish(node, node.name.text, depth);
    if (ts.isElementAccessExpression(node)) return !ts.isStringLiteralLike(node.argumentExpression) || this.memberMayBeNullish(node, node.argumentExpression.text, depth);
    if (ts.isCallExpression(node)) return this.callMayBeNullish(node, depth);
    if (!ts.isIdentifier(node)) return false;
    const origin = this.binder.originOf(node);
    return origin.kind === 'declaration' && this.declarationMayBeNullish(origin.declaration, depth);
  }

  /**
   * 선언이 담은 값이 nullish일 수 있는지 본다: 변수의 초기값과 대입값, `export default 식`의 식이다. 구조 분해 원소와 매개변수는
   * 출처를 따라가지 않으므로 그럴 수 있다고 본다. 함수·클래스 선언은 값이 있다.
   *
   * @param declaration 선언
   * @param depth 깊이
   * @returns nullish일 수 있으면 true
   */
  private declarationMayBeNullish(declaration: ts.Declaration, depth: number): boolean {
    if (ts.isBindingElement(declaration) || ts.isParameter(declaration)) return true;
    if (ts.isExportAssignment(declaration)) return this.mayBeNullish(declaration.expression, depth + 1);
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return false;
    const symbol = this.binder.declaredSymbol(declaration);
    const assigned = symbol === undefined ? [] : this.binder.writes.writes(symbol)?.assignments ?? [];
    return [declaration.initializer, ...assigned.map((assignment) => assignment.right)].some((value) => this.mayBeNullish(value, depth + 1));
  }

  /**
   * `owner.name`·`owner['name']`이 nullish일 수 있는지 본다. 수신자가 객체 리터럴로 풀리고 그 속성의 값 식이 nullish가 아닐 때만
   * 아니다(없는 속성은 `undefined`다).
   *
   * @param access 접근 식
   * @param name 속성 이름
   * @param depth 깊이
   * @returns nullish일 수 있으면 true
   */
  private memberMayBeNullish(access: ts.PropertyAccessExpression | ts.ElementAccessExpression, name: string, depth: number): boolean {
    // 선택적 체인은 앞의 어느 `?.`에서든 끊기면 식 전체가 `undefined`다: `cfg?.names.table`의 `.table`에는 `?.`가 없어도 그렇다.
    // 예전에는 그 접근 자신의 `?.`만 봐서 `cfg?.names.table ?? 'live'`의 왼쪽을 `'old'`로 확정했다(재검토 5차 H8).
    if ((access.flags & ts.NodeFlags.OptionalChain) !== 0) return true;
    const owner = this.valueOf(access.expression);
    // 이름공간 import(`import * as names from './names'`)의 멤버는 그 모듈이 내보낸 선언이다. 예전에는 객체 리터럴만 따라가
    // `names.table ?? 'live'`의 nullish 갈래를 잊고 `'old'`로 확정했다(재검토 3차 H8).
    if (owner.kind === 'module') {
      const origin = this.binder.exportsOf(owner.sourceFile).get(name);
      if (origin === undefined) return true;
      return origin.kind === 'declaration' ? this.declarationMayBeNullish(origin.declaration, depth) : origin.kind === 'unknown';
    }
    if (owner.kind !== 'object') return owner.kind === 'unknown';
    const found = this.propertyOf(owner.node, name, 0);
    return found === undefined || found === null || this.mayBeNullish(found, depth + 1);
  }

  /**
   * 호출 결과가 nullish일 수 있는지 본다. 프로젝트 함수면 반환 타입 표기나 return 식을 보고, 규칙이 값을 정한 호출(`pgTable()`,
   * `drizzle()`)은 객체를 돌려주므로 아니다.
   *
   * @param call 호출 식
   * @param depth 깊이
   * @returns nullish일 수 있으면 true
   */
  private callMayBeNullish(call: ts.CallExpression, depth: number): boolean {
    if ((call.flags & ts.NodeFlags.OptionalChain) !== 0) return true;
    const callee = this.callableValue(this.valueOf(call.expression));
    if (callee.kind !== 'function') return false;
    const fn = callee.node;
    if (fn.type !== undefined) return mentionsNullishType(fn.type);
    const body = (fn as ts.FunctionLikeDeclaration).body;
    if (body === undefined) return true;
    if (!ts.isBlock(body)) return this.mayBeNullish(body, depth + 1);
    return mayReturnNothing(body) || returnExpressions(body).some((value) => this.mayBeNullish(value, depth + 1));
  }

  /**
   * `a.b` 접근의 값이다. `this.x`는 클래스 멤버 선언을 본다.
   *
   * @param expression 접근 식
   * @returns 값
   */
  private propertyAccess(expression: ts.PropertyAccessExpression): OrmValue {
    const name = expression.name.text;
    if (expression.expression.kind === ts.SyntaxKind.ThisKeyword) return this.thisMember(expression, name);
    const value = this.memberValue(this.valueOf(expression.expression), name, expression);
    return value.kind === 'unknown' ? this.declaredMember(expression.expression, name) : value;
  }

  /**
   * 수신자의 선언 타입 표기에서 멤버 타입을 찾아 값으로 읽는다(`deps.db`에서 `deps: { db: D1Database }`).
   *
   * @param receiver 수신자 식
   * @param name 멤버 이름
   * @returns 값
   */
  private declaredMember(receiver: ts.Expression, name: string): OrmValue {
    const type = this.declaredType(receiver, 0);
    const member = type === undefined ? undefined : this.memberType(type, name, 0);
    return member === undefined ? UNKNOWN : this.typeValue(member);
  }

  /**
   * 식의 선언 타입 표기다(식별자·`a.b` 사슬·구조 분해 매개변수).
   *
   * @param expression 식
   * @param depth 깊이
   * @returns 타입 노드 또는 undefined
   */
  private declaredType(expression: ts.Expression, depth: number): ts.TypeNode | undefined {
    if (depth > 8) return undefined;
    const inner = skipExpressionWrappers(expression);
    if (ts.isPropertyAccessExpression(inner)) {
      const owner = this.declaredType(inner.expression, depth + 1);
      return owner === undefined ? undefined : this.memberType(owner, inner.name.text, 0);
    }
    if (!ts.isIdentifier(inner)) return undefined;
    const origin = this.binder.originOf(inner);
    return origin.kind === 'declaration' ? this.declarationType(origin.declaration, depth) : undefined;
  }

  /**
   * 선언의 타입 표기다. 매개변수 구조 분해 원소는 매개변수 타입의 멤버 타입이다.
   *
   * @param declaration 선언
   * @param depth 깊이
   * @returns 타입 노드 또는 undefined
   */
  private declarationType(declaration: ts.Declaration, depth: number): ts.TypeNode | undefined {
    if (ts.isParameter(declaration) || ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration)
      || ts.isPropertySignature(declaration)) {
      return declaration.type;
    }
    if (!ts.isBindingElement(declaration) || !ts.isObjectBindingPattern(declaration.parent)) return undefined;
    const key = declaration.propertyName ?? declaration.name;
    const owner = declaration.parent.parent;
    const ownerType = ts.isBindingElement(owner) ? this.declarationType(owner, depth + 1) : (owner as ts.ParameterDeclaration | ts.VariableDeclaration).type;
    if (ownerType === undefined || (!ts.isIdentifier(key) && !ts.isStringLiteral(key))) return undefined;
    return this.memberType(ownerType, key.text, 0);
  }

  /**
   * 타입 표기(타입 리터럴, 프로젝트 인터페이스·타입 별칭, 교차·합 타입)에서 멤버의 타입 표기를 찾는다.
   *
   * @param type 타입 노드
   * @param name 멤버 이름
   * @param depth 깊이
   * @returns 멤버 타입 노드 또는 undefined
   */
  private memberType(type: ts.TypeNode, name: string, depth: number): ts.TypeNode | undefined {
    if (depth > 8) return undefined;
    return this.memoizedMember(type, name, depth, () => this.findMemberType(type, name, depth));
  }

  /**
   * `memberType`의 계산 본문이다(메모 없이 한 단계를 푼다).
   *
   * @param type 타입 노드
   * @param name 멤버 이름
   * @param depth 깊이
   * @returns 멤버 타입 노드 또는 undefined
   */
  private findMemberType(type: ts.TypeNode, name: string, depth: number): ts.TypeNode | undefined {
    if (ts.isParenthesizedTypeNode(type)) return this.memberType(type.type, name, depth + 1);
    if (ts.isTypeLiteralNode(type)) return memberSignatureType(type.members, name);
    if (ts.isIntersectionTypeNode(type) || ts.isUnionTypeNode(type)) {
      for (const member of type.types) {
        const found = this.memberType(member, name, depth + 1);
        if (found !== undefined) return found;
      }
      return undefined;
    }
    if (!ts.isTypeReferenceNode(type)) return undefined;
    const origin = this.binder.originOf(ts.isIdentifier(type.typeName) ? type.typeName : type.typeName.right);
    if (origin.kind !== 'declaration') return undefined;
    if (ts.isTypeAliasDeclaration(origin.declaration)) return this.memberType(origin.declaration.type, name, depth + 1);
    return ts.isInterfaceDeclaration(origin.declaration) ? this.interfaceMember(origin.declaration, name, depth) : undefined;
  }

  /**
   * 인터페이스(와 그것이 확장한 프로젝트 인터페이스)의 멤버 타입이다.
   *
   * @param declaration 인터페이스
   * @param name 멤버 이름
   * @param depth 깊이
   * @returns 멤버 타입 노드 또는 undefined
   */
  private interfaceMember(declaration: ts.InterfaceDeclaration, name: string, depth: number): ts.TypeNode | undefined {
    return this.memoizedMember(declaration, name, depth, () => this.findInterfaceMember(declaration, name, depth));
  }

  /**
   * (노드, 이름, 깊이)마다 멤버 타입 탐색을 한 번만 한다. 같은 인터페이스·별칭을 여러 경로로 만나는 선언이
   * 분기^깊이로 다시 탐색되지 않게 한다. 깊이까지 키에 넣어 깊이 상한이 끊는 위치를 그대로 지킨다.
   *
   * @param node 타입 노드 또는 인터페이스 선언
   * @param name 멤버 이름
   * @param depth 깊이
   * @param find 메모가 없을 때의 탐색
   * @returns 멤버 타입 노드 또는 undefined
   */
  private memoizedMember(node: ts.Node, name: string, depth: number, find: () => ts.TypeNode | undefined): ts.TypeNode | undefined {
    let byKey = this.memberTypeMemo.get(node);
    if (byKey === undefined) {
      byKey = new Map();
      this.memberTypeMemo.set(node, byKey);
    }
    const key = `${depth}:${name}`;
    const known = byKey.get(key);
    if (known !== undefined) return known ?? undefined;
    const found = find();
    byKey.set(key, found ?? null);
    return found;
  }

  /**
   * `interfaceMember`의 계산 본문이다(자기 멤버, 그다음 확장한 프로젝트 인터페이스 순).
   *
   * @param declaration 인터페이스
   * @param name 멤버 이름
   * @param depth 깊이
   * @returns 멤버 타입 노드 또는 undefined
   */
  private findInterfaceMember(declaration: ts.InterfaceDeclaration, name: string, depth: number): ts.TypeNode | undefined {
    const own = memberSignatureType(declaration.members, name);
    if (own !== undefined) return own;
    for (const clause of declaration.heritageClauses ?? []) {
      for (const base of clause.types) {
        const origin = ts.isIdentifier(base.expression) ? this.binder.originOf(base.expression) : undefined;
        if (origin?.kind !== 'declaration' || !ts.isInterfaceDeclaration(origin.declaration) || depth > 8) continue;
        const found = this.interfaceMember(origin.declaration, name, depth + 1);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  /**
   * `this.name`의 값이다: 감싼 클래스의 필드·생성자 매개변수 속성, 없으면 규칙(`this.env.DB` 등).
   *
   * @param expression 접근 식
   * @param name 멤버 이름
   * @returns 값
   */
  private thisMember(expression: ts.PropertyAccessExpression, name: string): OrmValue {
    const owner = enclosingClass(expression);
    const member = owner === undefined ? undefined : classMember(owner, name);
    if (member !== undefined) return this.declarationValue(member);
    const ruled = this.firstRule((rules) => rules.member?.(UNKNOWN, name, expression));
    if (ruled.kind !== 'unknown' || owner === undefined) return ruled;
    return this.firstRule((rules) => rules.member?.(this.classSelf(owner), name, expression));
  }

  /**
   * 클래스 인스턴스 자신(`this`)의 값이다. 사용자 저장소(`extends Repository<User>`)만 의미가 있다.
   *
   * @param owner 클래스
   * @returns 값
   */
  classSelf(owner: ts.ClassLikeDeclaration): OrmValue {
    for (const clause of owner.heritageClauses ?? []) {
      if (clause.token !== ts.SyntaxKind.ExtendsKeyword) continue;
      for (const type of clause.types) {
        const value = this.heritageValue(type);
        if (value.kind === 'typeorm-repository') return value;
      }
    }
    return UNKNOWN;
  }

  /**
   * 상속 절의 타입(`Repository<User>`)을 타입 참조처럼 평가한다.
   *
   * @param type 상속 절 타입
   * @returns 값
   */
  heritageValue(type: ts.ExpressionWithTypeArguments): OrmValue {
    const target = this.valueOf(type.expression);
    const reference = ts.factory.createTypeReferenceNode('__heritage__', type.typeArguments);
    (reference as { parent?: ts.Node }).parent = type;
    return this.firstRule((rules) => rules.typeReference?.(target, reference));
  }

  /**
   * 호출 식의 값이다: `require`·동적 import, 메서드 호출 규칙, 호출 규칙, 프로젝트 함수의 반환 값.
   *
   * @param expression 호출 식
   * @returns 값
   */
  private callValue(expression: ts.CallExpression): OrmValue {
    const callee = expression.expression;
    const specifier = moduleLoadSpecifier(expression);
    if (specifier !== undefined) return this.originValue(this.binder.moduleOrigin(specifier, expression.getSourceFile()), expression);
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = callee.expression.kind === ts.SyntaxKind.ThisKeyword ? this.thisValue(callee) : this.valueOf(callee.expression);
      const ruled = this.firstRule((rules) => rules.methodCall?.(receiver, callee.name.text, expression));
      if (ruled.kind !== 'unknown') return ruled;
    }
    const calleeValue = this.callableValue(this.valueOf(callee));
    const ruled = this.firstRule((rules) => rules.call?.(calleeValue, expression));
    if (ruled.kind !== 'unknown') return ruled;
    return calleeValue.kind === 'function' ? this.returnValue(calleeValue.node) : UNKNOWN;
  }

  /**
   * 호출 대상이 CommonJS 모듈(`require('./m')(…)`)이면 `module.exports`의 값으로 바꾼다.
   *
   * @param value 호출 대상 값
   * @returns 호출할 값
   */
  private callableValue(value: OrmValue): OrmValue {
    if (value.kind !== 'module') return value;
    const exported = this.binder.commonJsDefault(value.sourceFile);
    return exported === undefined ? value : this.valueOf(exported);
  }

  /**
   * `this`의 값이다(감싼 클래스 기준).
   *
   * @param node `this`를 담은 식
   * @returns 값
   */
  thisValue(node: ts.Node): OrmValue {
    const owner = enclosingClass(node);
    return owner === undefined ? UNKNOWN : this.classSelf(owner);
  }

  /**
   * 선언 종류별 계산이다.
   *
   * @param declaration 선언
   * @returns 값
   */
  private computeDeclaration(declaration: ts.Declaration): OrmValue {
    if (ts.isVariableDeclaration(declaration)) return this.variableValue(declaration);
    if (ts.isBindingElement(declaration)) return this.bindingElementValue(declaration);
    if (ts.isParameter(declaration)) return this.parameterValue(declaration);
    if (ts.isPropertyDeclaration(declaration)) return this.propertyValue(declaration);
    if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) {
      return this.firstRule((rules) => rules.classValue?.(declaration));
    }
    if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return { kind: 'function', node: declaration };
    if (ts.isExportAssignment(declaration)) return this.valueOf(declaration.expression);
    if (ts.isPropertyAssignment(declaration)) return this.valueOf(declaration.initializer);
    if (ts.isBinaryExpression(declaration) && declaration.operatorToken.kind === ts.SyntaxKind.EqualsToken) return this.valueOf(declaration.right);
    if (ts.isShorthandPropertyAssignment(declaration)) return this.originValue(this.binder.originOf(declaration.name), declaration.name);
    return UNKNOWN;
  }

  /**
   * 변수 선언의 값이다. 초기값을 먼저 보고, 없거나 모르면 타입 표기를 본다.
   *
   * @param declaration 변수 선언
   * @returns 값
   */
  private variableValue(declaration: ts.VariableDeclaration): OrmValue {
    const fromInitializer = declaration.initializer === undefined || !ts.isIdentifier(declaration.name)
      ? UNKNOWN
      : this.assignedValue(declaration, declaration.initializer);
    if (fromInitializer.kind !== 'unknown' || declaration.type === undefined) return fromInitializer;
    return this.typeValue(declaration.type);
  }

  /**
   * 초기값 있는 변수가 읽는 자리에서 가질 값이다. 다시 대입되는 `let`·`var`는 초기값과 모든 대입의 우변이 같은 값일
   * 때만 그 값이다(`let t = 'one'; t = 'two'`는 모른다, 복합 대입·증감·구조 분해 대입이 있으면 모른다). 속성이 바뀌는
   * 변수가 자기 초기값이 아닌 객체(함수가 돌려준 객체 등)를 가리키면 그 객체의 속성을 믿지 않는다.
   *
   * @param declaration 변수 선언
   * @param initializer 초기값
   * @returns 값
   */
  private assignedValue(declaration: ts.VariableDeclaration, initializer: ts.Expression): OrmValue {
    const initial = this.valueOf(initializer);
    const symbol = this.binder.declaredSymbol(declaration);
    if (symbol === undefined) return initial;
    const index = this.binder.writes;
    const value = index.isReassigned(symbol) ? this.reassignedValue(initial, index.writes(symbol)) : initial;
    if (value.kind !== 'object' || objectAnchor(value.node) !== undefined) return value;
    return index.isMutated(symbol) || index.isDeeplyMutated(symbol) ? UNKNOWN : value;
  }

  /**
   * 다시 대입되는 변수의 값이다: 모든 쓰기가 단순 `=`이고 초기값·우변이 모두 같은 값이면 그 값이다.
   *
   * @param initial 초기값의 값
   * @param writes 쓰기 기록(다시 선언만 됐으면 undefined)
   * @returns 값
   */
  private reassignedValue(initial: OrmValue, writes: SymbolWrites | undefined): OrmValue {
    if (writes === undefined || !writes.plain) return UNKNOWN;
    return sameValue([initial, ...writes.assignments.map((assignment) => this.valueOf(assignment.right))]);
  }

  /**
   * 객체 리터럴의 자기 속성 `name`이 선언 뒤에 바뀔 수 있는지 본다. 리터럴이 변수 초기값(또는 그 안쪽)이면 그 변수에
   * 대한 속성 쓰기·`Object.assign`·별칭을 통한 쓰기를 쓰기 색인에 묻는다.
   *
   * @param object 객체 리터럴
   * @param name 속성 이름
   * @returns 바뀔 수 있으면 true
   */
  private memberMutated(object: ts.ObjectLiteralExpression, name: string): boolean {
    const anchor = objectAnchor(object);
    const symbol = anchor === undefined ? undefined : this.binder.declaredSymbol(anchor.declaration);
    if (anchor === undefined || symbol === undefined) return false;
    return anchor.depth === 0 ? this.binder.writes.isMutated(symbol, name) : this.binder.writes.isDeeplyMutated(symbol);
  }

  /**
   * 구조 분해 원소(`const { DB } = c.env`)의 값이다.
   *
   * @param element 구조 분해 원소
   * @returns 값
   */
  private bindingElementValue(element: ts.BindingElement): OrmValue {
    const destructured = this.destructuredValue(element);
    // `let { table } = { table: 'before' }; table = 'after';`: 구조 분해로 만든 지역 변수도 다시 대입될 수 있다.
    const symbol = this.binder.declaredSymbol(element);
    if (symbol === undefined || !this.binder.writes.isReassigned(symbol)) return destructured;
    return this.reassignedValue(destructured, this.binder.writes.writes(symbol));
  }

  /**
   * 구조 분해 원소가 선언될 때 받는 값이다(그 뒤의 대입은 보지 않는다).
   *
   * @param element 구조 분해 원소
   * @returns 값
   */
  private destructuredValue(element: ts.BindingElement): OrmValue {
    const pattern = element.parent;
    const owner = pattern.parent;
    if (!ts.isObjectBindingPattern(pattern)) return UNKNOWN;
    if (!ts.isVariableDeclaration(owner) || owner.initializer === undefined) {
      const declared = this.declarationType(element, 0);
      return declared === undefined ? UNKNOWN : this.typeValue(declared);
    }
    const key = element.propertyName ?? element.name;
    if (!ts.isIdentifier(key) && !ts.isStringLiteral(key)) return UNKNOWN;
    const value = this.memberValue(this.valueOf(owner.initializer), key.text, owner.initializer);
    if (value.kind !== 'unknown') return value;
    const declared = this.declarationType(element, 0);
    return declared === undefined ? UNKNOWN : this.typeValue(declared);
  }

  /**
   * 매개변수의 값이다: 타입 표기, 데코레이터, 알려진 호출의 콜백 매개변수 순이다.
   *
   * @param parameter 매개변수
   * @returns 값
   */
  private parameterValue(parameter: ts.ParameterDeclaration): OrmValue {
    const decorated = this.decoratedValue(parameter);
    if (decorated.kind !== 'unknown') return decorated;
    if (parameter.type !== undefined) {
      const typed = this.typeValue(parameter.type);
      if (typed.kind !== 'unknown') return typed;
    }
    return this.callbackParameterValue(parameter);
  }

  /**
   * 콜백 인자의 매개변수면 그 호출의 규칙에 묻는다.
   *
   * @param parameter 매개변수
   * @returns 값
   */
  private callbackParameterValue(parameter: ts.ParameterDeclaration): OrmValue {
    const fn = parameter.parent;
    const call = fn.parent;
    if (!ts.isCallExpression(call) || !call.arguments.includes(fn as ts.Expression)) return UNKNOWN;
    const index = fn.parameters.indexOf(parameter);
    const callee = call.expression;
    const calleeValue = ts.isPropertyAccessExpression(callee) ? this.valueOf(callee.expression) : this.valueOf(callee);
    return this.firstRule((rules) => rules.callbackParameter?.(call, calleeValue, index));
  }

  /**
   * 클래스 필드의 값이다: 데코레이터, 타입 표기, 초기값 순이다.
   *
   * @param property 필드 선언
   * @returns 값
   */
  private propertyValue(property: ts.PropertyDeclaration): OrmValue {
    const decorated = this.decoratedValue(property);
    if (decorated.kind !== 'unknown') return decorated;
    if (property.type !== undefined) {
      const typed = this.typeValue(property.type);
      if (typed.kind !== 'unknown') return typed;
    }
    return property.initializer === undefined ? UNKNOWN : this.valueOf(property.initializer);
  }

  /**
   * 데코레이터가 정하는 값이다.
   *
   * @param node 데코레이터를 가질 수 있는 노드
   * @returns 값
   */
  private decoratedValue(node: ts.HasDecorators): OrmValue {
    const decorators = ts.getDecorators(node) ?? [];
    return decorators.length === 0 ? UNKNOWN : this.firstRule((rules) => rules.decorated?.(decorators));
  }

  /**
   * 타입 종류별 계산이다.
   *
   * @param type 타입 노드
   * @returns 값
   */
  private computeType(type: ts.TypeNode): OrmValue {
    if (ts.isParenthesizedTypeNode(type)) return this.typeValue(type.type);
    if (ts.isUnionTypeNode(type)) return sameValue(type.types.filter((member) => !isNullishType(member)).map((member) => this.typeValue(member)));
    if (ts.isIntersectionTypeNode(type)) return firstKnown(type.types.map((member) => this.typeValue(member)));
    if (ts.isTypeQueryNode(type)) return this.entityValue(type.exprName);
    if (!ts.isTypeReferenceNode(type)) return UNKNOWN;
    const wrapped = passThroughArgument(type);
    if (wrapped !== undefined) return this.typeValue(wrapped);
    const returned = returnTypeArgument(type);
    if (returned !== undefined) return this.typeQueryReturn(returned);
    return this.typeReferenceValue(type);
  }

  /**
   * `ReturnType<typeof f>`의 값이다.
   *
   * @param query `typeof f`
   * @returns 값
   */
  private typeQueryReturn(query: ts.TypeQueryNode): OrmValue {
    const target = this.entityValue(query.exprName);
    return target.kind === 'function' ? this.returnValue(target.node) : UNKNOWN;
  }

  /**
   * 타입 참조의 값이다. 프로젝트 타입 별칭은 펼치고, 나머지는 규칙에 묻는다.
   *
   * @param type 타입 참조
   * @returns 값
   */
  private typeReferenceValue(type: ts.TypeReferenceNode): OrmValue {
    const name = type.typeName;
    const origin = this.binder.originOf(ts.isIdentifier(name) ? name : name.right);
    if (origin.kind === 'declaration' && ts.isTypeAliasDeclaration(origin.declaration)) return this.typeValue(origin.declaration.type);
    let target: OrmValue | { readonly kind: 'global'; readonly name: string };
    if (origin.kind === 'global') target = { kind: 'global', name: origin.name };
    else if (origin.kind === 'declaration' && (ts.isClassDeclaration(origin.declaration) || ts.isClassExpression(origin.declaration))) {
      target = this.declarationValue(origin.declaration);
    } else if (ts.isQualifiedName(name) && origin.kind === 'unknown') target = this.qualifiedTarget(name);
    else target = this.originValue(origin, name);
    const ruled = this.firstRule((rules) => rules.typeReference?.(target, type));
    // 엔터티·모델 클래스 타입(`Repository<Book>`의 `Book`, `user: User`)은 그 클래스 값으로 읽는다.
    return ruled.kind === 'unknown' && isClassValue(target) ? target : ruled;
  }

  /**
   * 한정 타입 이름(`Knex.Transaction`)의 대상이다. 왼쪽이 외부 이름공간이면 경로를 잇는다.
   *
   * @param name 한정 이름
   * @returns 대상 값
   */
  private qualifiedTarget(name: ts.QualifiedName): OrmValue {
    const left = this.entityValue(name.left);
    if (left.kind === 'external') return { kind: 'external', module: left.module, name: left.name === '*' || left.name === 'default' ? name.right.text : `${left.name}.${name.right.text}` };
    return UNKNOWN;
  }

  /**
   * 값 위치 엔터티 이름(`typeof a.b`)의 값이다.
   *
   * @param name 엔터티 이름
   * @returns 값
   */
  private entityValue(name: ts.EntityName): OrmValue {
    if (ts.isIdentifier(name)) return this.originValue(this.binder.originOf(name), name);
    return this.memberValue(this.entityValue(name.left), name.right.text, name.right as unknown as ts.Expression);
  }
}

/**
 * 타입 멤버 목록에서 이름 있는 속성 시그니처의 타입을 찾는다.
 *
 * @param members 타입 멤버
 * @param name 멤버 이름
 * @returns 타입 노드 또는 undefined
 */
function memberSignatureType(members: ts.NodeArray<ts.TypeElement>, name: string): ts.TypeNode | undefined {
  for (const member of members) {
    if (ts.isPropertySignature(member) && propertyNameText(member.name) === name) return member.type;
  }
  return undefined;
}

/**
 * 값을 바꾸지 않는 껍질(괄호, `as`·`satisfies`·`<T>` 단언, non-null `!`)을 벗긴다. 타입 표기는 실행 중의 값을 바꾸지
 * 못하므로 값 평가와 nullish 판정이 같은 식을 보게 한다. 예전에는 `satisfies`와 `<T>` 단언을 벗기지 않아
 * `(false ? 'old' : null) satisfies string | null`의 nullish 갈래를 잊었다(재검토 4차 H8).
 *
 * @param expression 식
 * @returns 벗긴 식
 */
function skipExpressionWrappers(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (isValueWrapper(current)) current = (current as ts.ParenthesizedExpression).expression;
  return current;
}

/**
 * Drizzle 관계형 쿼리 스키마의 출처다: 스키마 식·타입, 없음(undefined), 또는 `'unknown'`(옵션을 줬지만 읽지 못함 — 변수에 다시
 * 대입한 옵션, 선언 뒤에 쓴 `schema` 속성, 풀지 못한 전개). `'unknown'`은 "스키마 없음"이 아니므로 export 이름으로 대신하지 않는다.
 */
export type DrizzleSchemaSource = ts.Expression | ts.TypeNode | undefined | 'unknown';

/**
 * 여러 값이 모두 같은 대상이면 그 값, 아니면 unknown이다(하나라도 모르면 unknown).
 *
 * @param values 값 목록
 * @returns 공통 값
 */
export function sameValue(values: readonly OrmValue[]): OrmValue {
  const [first] = values;
  if (first === undefined || first.kind === 'unknown') return UNKNOWN;
  return values.every((value) => sameTarget(value, first)) ? first : UNKNOWN;
}

/**
 * 두 값이 같은 대상인지 본다. 종류만 같아서는 같지 않다: 문자열은 글자, 객체·함수는 같은 노드, 테이블·엔터티·모델은
 * 같은 선언, 외부 export는 같은 모듈·이름이어야 한다. 비교 방법을 정하지 않은 종류는 다르다고 본다(같은 종류의 두
 * 값을 한쪽으로 확정하지 않기 위해).
 *
 * @param left 왼쪽
 * @param right 오른쪽
 * @returns 같으면 true
 */
function sameTarget(left: OrmValue, right: OrmValue): boolean {
  if (left === right) return true;
  switch (left.kind) {
    case 'string': return right.kind === 'string' && left.value === right.value;
    case 'object': return right.kind === 'object' && left.node === right.node;
    case 'function': return right.kind === 'function' && left.node === right.node;
    case 'module': return right.kind === 'module' && left.sourceFile === right.sourceFile;
    case 'external': return right.kind === 'external' && left.module === right.module && left.name === right.name;
    case 'drizzle-schema': return right.kind === 'drizzle-schema' && left.schema === right.schema;
    case 'drizzle-creator': return right.kind === 'drizzle-creator' && left.rename === right.rename;
    case 'drizzle-table': return right.kind === 'drizzle-table' && left.table === right.table;
    case 'drizzle-db':
    case 'drizzle-query': return right.kind === left.kind && sameSchemaSource(left.schema, right.schema);
    case 'drizzle-builder': return right.kind === 'drizzle-builder';
    case 'typeorm-entity':
    case 'typeorm-repository': return right.kind === left.kind && left.entity === right.entity;
    case 'sequelize-model': return right.kind === 'sequelize-model' && left.model === right.model;
    case 'sql-client':
    case 'sql-tag': return right.kind === left.kind && left.driver === right.driver;
    case 'typeorm-manager':
    case 'sequelize':
    case 'knex': return right.kind === left.kind;
    default: return false;
  }
}

/**
 * 두 Drizzle 스키마 출처가 같은지 본다: 같은 노드이거나, 같은 파일에서 글자가 같은 식·타입(`typeof schema`를 두 번 쓴
 * 합 타입)이다.
 *
 * @param left 왼쪽 스키마 출처
 * @param right 오른쪽 스키마 출처
 * @returns 같으면 true
 */
function sameSchemaSource(left: DrizzleSchemaSource, right: DrizzleSchemaSource): boolean {
  if (left === right) return true;
  if (left === undefined || right === undefined || left === 'unknown' || right === 'unknown') return false;
  return left.getSourceFile() === right.getSourceFile() && left.getText() === right.getText();
}

/** 이름을 정하는 값의 종류다. 모르는 값의 대체값(`x ?? 'name'`)으로는 확정하지 않는다. */
const NAMING_KINDS: ReadonlySet<OrmValue['kind']> = new Set(['string', 'object', 'function', 'drizzle-schema', 'drizzle-creator', 'drizzle-table', 'typeorm-entity', 'sequelize-model']);

/**
 * 객체 리터럴을 담은 변수 선언과, 리터럴이 그 초기값 안에서 몇 겹 안쪽인지 찾는다(`const o = { a: { b } }`의 안쪽
 * 리터럴은 깊이 1). 변수 초기값이 아니면(인자·반환값·클래스 필드) undefined다.
 *
 * @param object 객체 리터럴
 * @returns 선언과 깊이 또는 undefined
 */
function objectAnchor(object: ts.ObjectLiteralExpression): { readonly declaration: ts.VariableDeclaration; readonly depth: number } | undefined {
  let node: ts.Node = object;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    while (isValueWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent)) return parent.initializer === node && ts.isIdentifier(parent.name) ? { declaration: parent, depth } : undefined;
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) node = parent.parent;
    else if (ts.isArrayLiteralExpression(parent)) node = parent;
    else return undefined;
  }
  return undefined;
}

/**
 * 노드가 값을 그대로 넘기는 래퍼(괄호·`as`·`satisfies`·non-null·타입 단언)인지 본다.
 *
 * @param node 노드
 * @returns 래퍼면 true
 */
function isValueWrapper(node: ts.Node): boolean {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
    || ts.isTypeAssertionExpression(node);
}

/**
 * 값이 엔터티·모델 클래스인지 본다.
 *
 * @param value 값
 * @returns 클래스 값이면 true
 */
function isClassValue(value: OrmValue | { readonly kind: 'global' }): value is OrmValue {
  return value.kind === 'typeorm-entity' || value.kind === 'sequelize-model';
}

/**
 * 첫 번째로 알려진 값이다.
 *
 * @param values 값 목록
 * @returns 값
 */
function firstKnown(values: readonly OrmValue[]): OrmValue {
  return values.find((value) => value.kind !== 'unknown') ?? UNKNOWN;
}

/** 값을 그대로 넘기는 유틸리티 타입이다. */
const passThroughTypes: ReadonlySet<string> = new Set(['Promise', 'Awaited', 'Readonly', 'NonNullable', 'Required', 'Omit', 'Pick']);

/**
 * `Promise<T>`·`Awaited<T>` 같은 래퍼 타입의 T다.
 *
 * @param type 타입 참조
 * @returns T 또는 undefined
 */
function passThroughArgument(type: ts.TypeReferenceNode): ts.TypeNode | undefined {
  if (!ts.isIdentifier(type.typeName) || !passThroughTypes.has(type.typeName.text)) return undefined;
  return type.typeArguments?.[0];
}

/**
 * `ReturnType<typeof f>`의 `typeof f`다.
 *
 * @param type 타입 참조
 * @returns 타입 질의 또는 undefined
 */
function returnTypeArgument(type: ts.TypeReferenceNode): ts.TypeQueryNode | undefined {
  if (!ts.isIdentifier(type.typeName) || type.typeName.text !== 'ReturnType') return undefined;
  const [argument] = type.typeArguments ?? [];
  return argument !== undefined && ts.isTypeQueryNode(argument) ? argument : undefined;
}

/**
 * `Promise<T>` 반환 타입을 T로 벗긴다.
 *
 * @param type 타입
 * @returns 벗긴 타입
 */
function unwrapPromise(type: ts.TypeNode): ts.TypeNode {
  return ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) && type.typeName.text === 'Promise' && type.typeArguments?.[0] !== undefined
    ? type.typeArguments[0]
    : type;
}

/**
 * 타입 표기에 `null`·`undefined`·`void`·`any`·`unknown`이 들어 있는지 본다.
 *
 * @param type 타입 노드
 * @returns 들어 있으면 true
 */
function mentionsNullishType(type: ts.TypeNode): boolean {
  const nullish = new Set([ts.SyntaxKind.NullKeyword, ts.SyntaxKind.UndefinedKeyword, ts.SyntaxKind.VoidKeyword, ts.SyntaxKind.AnyKeyword, ts.SyntaxKind.UnknownKeyword]);
  const visit = (node: ts.Node): boolean => nullish.has(node.kind) || ts.forEachChild(node, visit) === true;
  return visit(type);
}

/**
 * 함수 본문이 값 없이 끝날 수 있는지 본다: 값 없는 `return;`이 있거나 마지막 문장이 `return`·`throw`가 아니다.
 *
 * @param body 함수 본문
 * @returns 그럴 수 있으면 true
 */
function mayReturnNothing(body: ts.Block): boolean {
  const last = body.statements.at(-1);
  if (last === undefined || (!ts.isReturnStatement(last) && !ts.isThrowStatement(last))) return true;
  let bare = false;
  const visit = (node: ts.Node): void => {
    if (bare || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression === undefined) bare = true;
    else ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return bare;
}

/**
 * 블록의 return 식을 모은다(안쪽 함수는 건너뛴다).
 *
 * @param body 함수 본문
 * @returns return 식 목록
 */
function returnExpressions(body: ts.Block): ts.Expression[] {
  const result: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) && node.expression !== undefined) result.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return result;
}

/**
 * 객체 리터럴에서 이름 있는 멤버의 값 식을 찾는다.
 *
 * @param object 객체 리터럴
 * @param name 멤버 이름
 * @returns 값 식 또는 undefined
 */
export function objectMember(object: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
  for (const property of object.properties) {
    if (ts.isPropertyAssignment(property) && propertyNameText(property.name) === name) return property.initializer;
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === name) return property.name;
  }
  return undefined;
}

/**
 * 속성 이름의 정적 텍스트다(식별자·문자열·숫자).
 *
 * @param name 속성 이름
 * @returns 텍스트 또는 undefined
 */
export function propertyNameText(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/**
 * 노드를 감싼 가장 가까운 클래스다(화살표 함수는 `this`를 이어받으므로 건너뛰고, 일반 함수에서 멈춘다).
 *
 * @param node 노드
 * @returns 클래스 또는 undefined
 */
export function enclosingClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isClassLike(current)) return current;
    if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)) return undefined;
  }
  return undefined;
}

/**
 * 클래스의 이름 있는 필드·생성자 매개변수 속성을 찾는다(없으면 상속한 프로젝트 클래스는 보지 않는다).
 *
 * @param owner 클래스
 * @param name 멤버 이름
 * @returns 선언 또는 undefined
 */
function classMember(owner: ts.ClassLikeDeclaration, name: string): ts.Declaration | undefined {
  for (const member of owner.members) {
    if (ts.isPropertyDeclaration(member) && member.name !== undefined && propertyNameText(member.name) === name) return member;
    if (!ts.isConstructorDeclaration(member)) continue;
    const parameter = member.parameters.find((candidate) => ts.isIdentifier(candidate.name) && candidate.name.text === name
      && (ts.getModifiers(candidate) ?? []).length > 0);
    if (parameter !== undefined) return parameter;
  }
  return undefined;
}

/**
 * 호출이 `require('…')`·`import('…')`면 지정자를 돌려준다. ORM 단계 게이트도 같은 판정을 쓴다(평가기가 외부 값으로
 * 읽는 모듈 로드와 게이트가 보는 모듈 로드가 어긋나지 않게).
 *
 * @param call 호출 식
 * @returns 지정자 또는 undefined
 */
export function moduleLoadSpecifier(call: ts.CallExpression): string | undefined {
  const isLoad = call.expression.kind === ts.SyntaxKind.ImportKeyword
    || (ts.isIdentifier(call.expression) && call.expression.text === 'require');
  const [argument] = call.arguments;
  return isLoad && argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : undefined;
}

/**
 * `??`·`||` 연산자인지 본다.
 *
 * @param kind 연산자 종류
 * @returns 대체 연산자면 true
 */
function isFallbackOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken;
}

/**
 * 식이 null·undefined 리터럴(`null`, `undefined`, `void 0`)인지 본다. 괄호·타입 단언 같은 껍질은 벗기고 본다.
 *
 * `undefined`는 예약어가 아니라 전역 이름이라 지역 변수로 가릴 수 있다: `const undefined = 'id'; text(undefined)`의 인자는
 * 문자열 `'id'`다. 예전에는 이름만 보고 값 없음으로 읽어 실제 열 `id`를 객체 키로 확정했다(재검토 6차 H8). 같은 파일이 그 이름을
 * 선언하면({@link declaresUndefined}) 리터럴로 보지 않고 보통 변수처럼 따라간다.
 *
 * @param expression 식
 * @returns null·undefined면 true
 */
export function isNullish(expression: ts.Expression): boolean {
  const node = skipExpressionWrappers(expression);
  if (node.kind === ts.SyntaxKind.NullKeyword || ts.isVoidExpression(node)) return true;
  return ts.isIdentifier(node) && node.text === 'undefined' && !declaresUndefined(node.getSourceFile());
}

/** 소스 파일 → `undefined`라는 이름을 선언하는지 기억이다. */
const undefinedShadows = new WeakMap<ts.SourceFile, boolean>();

/**
 * 파일이 `undefined`라는 이름의 값을 선언하는지 본다(변수·매개변수·구조 분해 원소·함수·클래스·import). 스코프를 따지지 않고
 * 파일 어디든 선언이 있으면 그렇다고 답한다: 가려지지 않은 자리의 `undefined`까지 변수로 읽혀도 "값을 모름"이 늘 뿐이다.
 * 속성 이름(`{ undefined: 1 }`, `x.undefined`)은 값을 가리지 않는다.
 *
 * @param sourceFile 소스 파일
 * @returns 선언하면 true
 */
function declaresUndefined(sourceFile: ts.SourceFile): boolean {
  const known = undefinedShadows.get(sourceFile);
  if (known !== undefined) return known;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === 'undefined' && bindsValueName(node)) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  undefinedShadows.set(sourceFile, found);
  return found;
}

/**
 * 식별자가 값 이름을 새로 묶는 선언의 이름 자리인지 본다.
 *
 * @param node 식별자
 * @returns 선언의 이름이면 true
 */
function bindsValueName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent) || ts.isFunctionDeclaration(parent)
    || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent) || ts.isEnumDeclaration(parent)
    || ts.isModuleDeclaration(parent) || ts.isImportEqualsDeclaration(parent) || ts.isNamespaceImport(parent) || ts.isImportSpecifier(parent)) {
    return parent.name === node;
  }
  return ts.isImportClause(parent) && parent.name === node;
}

/**
 * 타입이 null·undefined인지 본다.
 *
 * @param type 타입 노드
 * @returns null·undefined 타입이면 true
 */
function isNullishType(type: ts.TypeNode): boolean {
  return type.kind === ts.SyntaxKind.UndefinedKeyword
    || (ts.isLiteralTypeNode(type) && type.literal.kind === ts.SyntaxKind.NullKeyword);
}
