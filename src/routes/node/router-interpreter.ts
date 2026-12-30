/**
 * Node 라우터 등록을 실행 순서대로 모으는 정적 해석기다. 분석 대상 코드는 실행하지 않는다.
 *
 * 걷기 규칙:
 * - 모든 프로젝트 모듈의 최상위 문장을 모듈 프레임에서 순서대로 걷는다.
 * - 호출 식은 평가 순서(수신자 체인·인자 → 호출)로 본다. 인자로 넘긴 함수 식(핸들러·콜백)은 지금 실행되지 않으므로 걷지
 *   않는다.
 * - 프레임워크 어댑터의 멤버 이름(`get`·`use`·`route`…)을 부르는 호출은 수신자를 라우터 대상으로 풀어 어댑터가 사건으로
 *   기록한다.
 * - 라우터를 인자로 받거나 라우터를 만드는 프로젝트 함수 호출(`registerRoutes(app)`, `createApp()`)은 새 프레임에서 그
 *   본문을 걷는다(매개변수 → 호출 인자 바인딩, 깊이 상한). 같은 호출·프레임은 한 번만 걷는다. 본문에 라우터 문법이 없는 함수는
 *   걷지 않는다 — 인자로 라우터를 넘기는데 걷지 않은 호출(받은 라우터를 다른 도우미에 넘기기만 하는 함수, 풀지 못한 프로젝트 쪽 함수)은
 *   그 아래 등록이 빠질 수 있으므로 호출 자리 수를 센다(`unfollowedRouterCalls`, 패키지·lib 함수는 세지 않는다).
 * - if·switch·반복문·catch·`?:`·`&&`·`||`·`??` 아래의 사건은 조건부로 표시한다. 조건 없는 `return`·`throw`·`break`·`continue` 뒤의
 *   문장은 실행되지 않으므로 걷지 않고, 조건부로 빠져나갈 수 있는 문장(`if (!enabled) return;`) 뒤의 사건은 조건부다.
 * - 수신자 식이 여러 대상 중 하나로 풀리면(`?:`·`||`·`??`의 갈래, 다시 대입되는 변수의 후보 값, return이 여러 개인 함수) 그 대상에
 *   대한 사건은 조건부다. 다시 대입되는 변수를 초기값 하나로 접지 않는다.
 * - 매개변수는 호출 인자에 자리대로 묶는다. TypeScript의 `this` 의사 매개변수는 자리를 차지하지 않고, 전개 인자(`...args`)부터
 *   뒤와 나머지 매개변수는 묶지 않는다. 구조 분해 매개변수(`{ app }`)는 인자의 객체 리터럴 속성으로 묶는다. 라우터를 담은 인자를
 *   묶지 못하면 그 아래 등록이 빠질 수 있어 호출 자리를 센다(`unboundRouterArguments`).
 * - 등록 모양의 호출은 사실이나 한계 중 하나를 남긴다: 이름을 계산하는 멤버(`app[method]('/x', h)`)는 그 경로를 미확정으로 알리고,
 *   수신자 체인이 어댑터가 모르는 메서드를 거치거나 다른 함수의 지역 라우터라 따라가지 못하면 호출 자리를 센다
 *   (`unfollowedRegistrations`). 묶인 인자가 없는 매개변수에 핸들러를 등록하면 그 함수를 끝내 호출로 들어가지 못했을 때 센다
 *   (`unresolvedParameterRoutes`).
 * - 라우터 문법이 없는 프로젝트 함수라도 이미 있는 라우터를 돌려주면(`const getApp = () => app`, `get server() { return this.app; }`)
 *   본문은 걷지 않고 return 식만 읽는다.
 * - 걷지 않은 함수·콜백이 아는 라우터를 프로젝트 함수에 넘기면(`connect().then(() => { users(app); })`) 다른 독립 프레임보다 먼저
 *   걷는다. 받는 함수를 그 라우터에 묶어 따라가고, 풀지 못하면 `unfollowedRouterCalls`로 센다.
 * - 기다리지 않은 async 함수 호출 안에서 `await`를 지난 뒤의 사건은 경계를 적어 둔다({@link AsyncBoundary}). 호출자의 뒤 문장이
 *   먼저 돌기 때문이다. `await boot()`처럼 기다린 호출은 호출자와 같은 흐름이다.
 * - 어느 프레임에서도 걷지 않은 함수 중 라우터 문법이 있는 것은 마지막에 독립 프레임으로 걷는다(프로젝트 밖에서 부르는
 *   `export default function (app: Hono)` 등). 이 사건들은 타임라인 뿌리가 달라 순서를 증명하지 않는다.
 */

import ts from 'typescript';

import { createBoundedResolutionHost, resolveProgramModule } from '../../graph/program.ts';
import { createWriteIndex, isThisParameter, type WriteIndex } from '../../scan/write-index.ts';
import { resolveHandler } from './handler-ref.ts';
import type { NodeProject } from './node-project.ts';
import {
  type AsyncBoundary,
  type Binding,
  type EventSite,
  type Frame,
  type HandlerInfo,
  type PathArgument,
  type PathValue,
  type RouterEvent,
  type RouterInstance,
  type RouterTarget,
  STANDALONE_ROOT,
} from './router-model.ts';
import { enclosingFunction, packageBindingOf, requireBinding, resolveAlias, symbolAt, unwrap, valueSymbolAt } from './symbols.ts';
import {
  booleanOption,
  declarationValue,
  findBinding,
  frameForDeclaration,
  isSingleObject,
  lookupProperty,
  type PropertyLookup,
  referencedExpression,
  resolveBooleanValue,
  resolveStringValue,
  type ValueEnvironment,
} from './value-resolver.ts';

/** 함수 호출을 따라 들어가는 최대 깊이다. */
export const MAX_CALL_DEPTH = 8;

/** 라우터를 담을 수 있는지 볼 때 식 안으로 들어가는 최대 깊이다({@link RouterInterpreter.mayCarryRouter}). */
const MAX_CARRIER_DEPTH = 4;

/** 한 번의 해석에서 걷는 최대 호출 프레임 수다(거대한 프로젝트에서 끝없이 돌지 않게 한다). */
export const MAX_FRAMES = 20_000;

/**
 * 라우터에 부르지만 라우터를 돌려주지 않는다고 아는 멤버다. 이 결과에 부르는 `get('/x', …)`(`app.listen(0).get(…)`)은 등록이 아니다.
 */
const NON_ROUTER_RESULTS: ReadonlySet<string> = new Set([
  'listen', 'inject', 'ready', 'close', 'request', 'fetch', 'callback', 'address', 'server', 'url', 'match', 'fire', 'createContext',
]);

/** 어댑터가 만드는 인스턴스 명세다. */
export interface InstanceSpec {
  readonly kind: RouterInstance['kind'];
  readonly options?: Readonly<Record<string, unknown>>;
  readonly parent?: RouterTarget;
}

/** 어댑터가 쓰는 해석기 기능이다. */
export interface InterpreterContext extends ValueEnvironment {
  readonly project: NodeProject;
  resolveTargets(expression: ts.Expression, frame: Frame): readonly RouterTarget[];
  resolvePath(expression: ts.Expression, frame: Frame): PathValue;
  /** 문자열 하나 또는 문자열 배열 리터럴을 경로 인자 목록으로 푼다 */
  resolvePaths(expression: ts.Expression, frame: Frame): PathArgument[];
  resolveBoolean(expression: ts.Expression, frame: Frame): boolean | undefined;
  booleanOption(options: ts.Expression | undefined, name: string, frame: Frame, fallback: boolean): boolean | undefined;
  lookupProperty(expression: ts.Expression, name: string, frame: Frame): PropertyLookup;
  resolveHandler(expression: ts.Expression, frame: Frame, nextParameterIndex: number, call: ts.Node): HandlerInfo;
  /** 식별자·속성 접근이 가리키는 값 식과 평가 프레임(변수 초기값·바인딩·객체 속성) */
  resolveReference(expression: ts.Expression, frame: Frame): { readonly expression: ts.Expression; readonly frame: Frame } | undefined;
  /**
   * 등록 호출의 첫 인자가 경로(문자열)인지 본다: 리터럴·확정한 문자열이면 경로, 함수·라우터·패키지 미들웨어로 풀리면 아니다.
   * 둘 다 아니면 타입이 문자열 계열이거나, 뒤에 인자가 더 있을 때(`use(prefix, router)`처럼 경로 자리) 경로로 본다 — 모르는
   * 경로는 dynamic·base가 되어 안전하지만, 경로를 미들웨어로 잘못 보면 붙인 라우터가 루트에 있다고 거짓으로 내게 된다.
   */
  isPathArgument(expression: ts.Expression, frame: Frame, hasMoreArguments?: boolean): boolean;
  /** 식이 가리키는 프로젝트 함수(플러그인·팩토리)와 그 정의 프레임 */
  resolveFunction(expression: ts.Expression, frame: Frame): { readonly node: ts.SignatureDeclaration; readonly frame: Frame } | undefined;
  /** 함수 본문을 새 프레임에서 걷는다(첫 매개변수에 대상을 묶을 수 있다) */
  interpretFunction(fn: ts.SignatureDeclaration, definitionFrame: Frame, site: EventSite, firstParameter?: readonly RouterTarget[]): void;
  instance(spec: InstanceSpec, framework: RouterInstance['framework'], node: ts.Node, frame: Frame): RouterInstance;
  emit(event: RouterEvent): void;
  /** 해석 대상 파일인지(테스트 소스 제외 등, 프로젝트 기준 경로) */
  includesFile(path: string): boolean;
  /** 상대 `require('…')`가 가리키는 프로젝트 소스(TS 파일에서도 Program과 같은 옵션으로 푼다) */
  requiredModule(call: ts.CallExpression): ts.SourceFile | undefined;
}

/** 프레임워크 어댑터다. */
export interface FrameworkAdapter {
  readonly framework: RouterInstance['framework'];
  /** 수신자를 풀어 볼 멤버 이름 */
  readonly memberNames: ReadonlySet<string>;
  /** 라우터 생성 식이면 명세를 돌려준다 */
  creation(node: ts.CallExpression | ts.NewExpression, context: InterpreterContext): InstanceSpec | undefined;
  /** 대상의 멤버 호출이 돌려주는 대상(체이닝·파생) */
  chain(target: RouterTarget, member: string, call: ts.CallExpression, frame: Frame, context: InterpreterContext): readonly RouterTarget[];
  /** 대상의 멤버 호출을 사건으로 기록한다 */
  record(target: RouterTarget, member: string, call: ts.CallExpression, site: EventSite, context: InterpreterContext): void;
  /** 타입 주석으로만 라우터임을 아는 매개변수의 명세 */
  opaque?(parameter: ts.ParameterDeclaration, context: InterpreterContext): InstanceSpec | undefined;
}

/** 해석 결과다. */
export interface InterpretationResult {
  readonly instances: readonly RouterInstance[];
  readonly events: readonly RouterEvent[];
  /** 깊이·프레임 상한으로 따라가지 못한 호출 수 */
  readonly truncatedCalls: number;
  /** 라우터를 인자로 넘기지만 본문에 라우터 문법이 없어 걷지 않은 프로젝트 함수 호출 자리 수 */
  readonly unfollowedRouterCalls: number;
  /** 라우터를 담은 인자를 함수의 매개변수에 묶지 못한 호출 자리 수(전개 인자·나머지 매개변수·풀지 못한 구조 분해) */
  readonly unboundRouterArguments: number;
  /** 인자를 라우터로 풀지 못한 (타입 주석 없는) 매개변수에 경로와 핸들러를 등록하는 모양의 호출 자리 수 */
  readonly unresolvedParameterRoutes: number;
  /** 따라가지 못하는 쓰기를 거친 라우터 참조 수 */
  readonly unfollowedWriteRouters: number;
  /** 라우터에서 온 값인데 모르는 메서드나 다른 함수의 지역 변수를 거쳐 라우터로 풀지 못한 등록 호출 자리 수 */
  readonly unfollowedRegistrations: number;
}

/** 문장을 걸은 뒤 제어가 어디로 가는지다. */
type Completion =
  /** 다음 문장으로 이어진다 */
  | 'continues'
  /** 경우에 따라 감싼 문장 목록을 빠져나간다(조건부 `return` 등): 뒤 문장은 조건부다 */
  | 'may-exit'
  /** 언제나 빠져나간다(`return`·`throw`·`break`·`continue`): 뒤 문장은 실행되지 않는다 */
  | 'exits';

/**
 * 프로젝트를 해석한다.
 *
 * @param project 프로젝트
 * @param adapters 감지한 프레임워크 어댑터
 * @param includeFile 해석할 파일인지(테스트 소스 제외 등)
 * @returns 인스턴스·사건
 */
export function interpretProject(project: NodeProject, adapters: readonly FrameworkAdapter[], includeFile: (path: string) => boolean): InterpretationResult {
  const interpreter = new RouterInterpreter(project, adapters, includeFile);
  for (const [path, sourceFile] of project.files) {
    if (includeFile(path)) interpreter.walkModule(sourceFile);
  }
  for (const [path, sourceFile] of project.files) {
    if (includeFile(path)) interpreter.walkRouterPassingFunctions(sourceFile);
  }
  for (const [path, sourceFile] of project.files) {
    if (includeFile(path)) interpreter.walkStandaloneFunctions(sourceFile);
  }
  return interpreter.result();
}

/** 정적 해석기 본체다. */
class RouterInterpreter implements InterpreterContext {
  readonly project: NodeProject;
  readonly checker: ts.TypeChecker;
  readonly writes: WriteIndex;
  private readonly adapters: readonly FrameworkAdapter[];
  private readonly memberNames: ReadonlySet<string>;
  private readonly moduleFrames = new Map<ts.SourceFile, Frame>();
  private readonly instances = new Map<string, RouterInstance>();
  private readonly events: RouterEvent[] = [];
  private readonly targetCache = new Map<ts.Node, Map<string, readonly RouterTarget[]>>();
  private readonly resolving = new Set<string>();
  /**
   * 지금 풀고 있는 라우터 대상에 "값을 정하지 못한 속성"이 섞였는지다. 바뀔 수 있는 속성(`alias.r = b` 뒤의 `box.r`)을 읽으면
   * 선다. 대상 목록은 변수 초기값·대입·인자를 거치며 옮겨지므로, 목록과 따로 이 표시를 함께 옮긴다.
   */
  private unknownTarget = false;
  /** 대상 캐시의 항목 중 모르는 값이 섞인 것(식 → 프레임 id)이다. */
  private readonly unknownTargetCache = new Map<ts.Node, Set<string>>();
  private readonly callFrames = new Map<string, Frame>();
  private readonly interpretedFunctions = new Set<ts.Node>();
  private readonly activeFunctions = new Set<ts.Node>();
  private readonly routerSyntaxCache = new Map<ts.Node, boolean>();
  /** 포함 파일·지정자별 `require` 해석 결과다. 같은 require를 프레임마다 다시 해석하지 않는다. */
  private readonly requiredModules = new Map<string, ts.SourceFile | undefined>();
  /** 지금 해석 중인 `require`가 상한을 넘은 package.json을 만났는지 여부다. */
  private resolutionOversized = false;
  /** compiler host와 같은 상한으로 package.json을 읽는 해석 host다. */
  private readonly resolutionHost = createBoundedResolutionHost(() => { this.resolutionOversized = true; });
  private frameCount = 0;
  private truncatedCalls = 0;
  /** 라우터를 인자로 넘기지만 걷지 않은 프로젝트 함수 호출 자리(여러 프레임에서 만나도 한 번 센다) */
  private readonly unfollowedRouterCalls = new Set<ts.Node>();
  /** 라우터를 담은 인자를 매개변수에 묶지 못한 호출 자리 */
  private readonly unboundRouterArguments = new Set<ts.Node>();
  /** 인자를 라우터로 풀지 못한 매개변수에 대한 라우트 등록 모양의 호출 자리 */
  private readonly unresolvedParameterRoutes = new Set<ts.Node>();
  /** 묶인 인자가 없는 매개변수에 핸들러를 등록하는 호출 → 그 호출을 걸은 독립 프레임의 함수 */
  private readonly unboundParameterRoutes = new Map<ts.Node, ts.Node>();
  /** 호출이나 콜백으로 (매개변수를 묶어) 들어간 함수. 독립 프레임으로만 걸은 함수와 구분한다. */
  private readonly enteredFunctions = new Set<ts.Node>();
  /** 본문을 걷지 않고 return 식만 읽는 프레임({@link returnedTargets}) */
  private readonly passiveFrames = new Map<string, Frame>();
  /** return 식을 읽는 중인 함수(재귀 방지) */
  private readonly returningFunctions = new Set<ts.Node>();
  /** 따라가지 못하는 쓰기(구조 분해·반복문 대상·복합 대입·별칭을 통한 속성 쓰기)를 거친 라우터 참조 자리(선언 또는 등록 호출) */
  private readonly unfollowedWriteRouters = new Set<ts.Node>();
  /** 라우터에서 온 값인데 라우터로 풀지 못한 수신자에 대한 등록 모양의 호출 자리 */
  private readonly unfollowedRegistrations = new Set<ts.Node>();
  private readonly computedRegistrationCache = new Map<ts.Node, boolean>();
  /** 파일별 식별자 글자 → 나온 횟수(참조 없는 함수 선언을 가리는 데 쓴다) */
  private readonly identifierCounts = new Map<ts.SourceFile, Map<string, number>>();

  /** 해석 대상 파일인지(테스트 소스 제외 등) */
  private readonly includeFile: (path: string) => boolean;

  /**
   * @param project 프로젝트
   * @param adapters 어댑터
   * @param includeFile 해석할 파일인지
   */
  constructor(project: NodeProject, adapters: readonly FrameworkAdapter[], includeFile: (path: string) => boolean) {
    this.project = project;
    this.checker = project.checker;
    this.adapters = adapters;
    this.includeFile = includeFile;
    // 해석하지 않는 파일(테스트 소스)의 쓰기는 실행되는 앱의 값을 바꾸지 않으므로 색인에 넣지 않는다.
    this.writes = createWriteIndex(project.checker, () => [...project.files].filter(([path]) => includeFile(path)).map(([, sourceFile]) => sourceFile));
    this.memberNames = new Set(adapters.flatMap((adapter) => [...adapter.memberNames]));
  }

  /** @inheritdoc */
  includesFile(path: string): boolean {
    return this.includeFile(path);
  }

  /**
   * 해석 결과를 돌려준다.
   *
   * @returns 결과
   */
  result(): InterpretationResult {
    // 독립 프레임으로 먼저 걸은 뒤 다른 호출이 인자를 묶어 들어간 함수의 등록은 그 호출에서 읽었다.
    for (const [call, walked] of this.unboundParameterRoutes) if (!this.enteredFunctions.has(walked)) this.unresolvedParameterRoutes.add(call);
    return { instances: [...this.instances.values()], events: this.events, truncatedCalls: this.truncatedCalls, unfollowedRouterCalls: this.unfollowedRouterCalls.size, unboundRouterArguments: this.unboundRouterArguments.size, unresolvedParameterRoutes: this.unresolvedParameterRoutes.size, unfollowedWriteRouters: this.unfollowedWriteRouters.size, unfollowedRegistrations: this.unfollowedRegistrations.size };
  }

  /**
   * 모듈 최상위를 걷는다.
   *
   * @param sourceFile 소스
   */
  walkModule(sourceFile: ts.SourceFile): void {
    this.walkStatements(sourceFile.statements, this.moduleFrame(sourceFile), false);
  }

  /**
   * 어느 프레임에서도 걷지 않은 라우터 문법 함수를 독립 프레임으로 걷는다.
   *
   * @param sourceFile 소스
   */
  walkStandaloneFunctions(sourceFile: ts.SourceFile): void {
    this.walkAlone(sourceFile, (node) => this.hasRouterSyntax(node) || this.hasComputedRegistration(node));
  }

  /**
   * 걷지 않은 함수 중 아는 라우터를 프로젝트 함수에 넘기는 것을 독립 프레임으로 걷는다. 받는 함수를 독립 프레임으로 걷기 전에
   * 불러야 그 함수의 매개변수가 라우터에 묶인다. 예전에는 콜백 본문에 라우터 문법이 없으면 보지 않아, DB 연결 뒤에 라우트를 붙이는
   * 앱(`connect().then(() => { users(app); })`)의 라우트가 사실도 한계도 없이 사라졌다.
   *
   * @param sourceFile 소스
   */
  walkRouterPassingFunctions(sourceFile: ts.SourceFile): void {
    this.walkAlone(sourceFile, (node, frame) => !this.isUnreferencedFunction(node, sourceFile) && this.passesRouterOn(node, frame));
  }

  /**
   * 아직 걷지 않은 함수 가운데 고른 것을 독립 프레임으로 걷는다.
   *
   * @param sourceFile 소스
   * @param selects 걸을 함수인지
   */
  private walkAlone(sourceFile: ts.SourceFile, selects: (node: ts.SignatureDeclaration, frame: Frame) => boolean): void {
    const visit = (node: ts.Node): void => {
      if (isWalkableFunction(node) && !this.interpretedFunctions.has(node)) {
        const frame = this.standaloneFrame(node, sourceFile);
        if (selects(node, frame)) {
          this.interpretedFunctions.add(node);
          this.walkFunctionBody(node, this.newFrame(frame));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }

  /**
   * 함수의 독립 프레임을 만든다. 조건 아래에서 정의한 함수(`if (flag) { exports.setup = (app) => … }`)는 정의 자체가 조건부다.
   * 내보내지도 참조하지도 않는 함수 선언은 프로젝트 밖에서도 부를 수 없으니, 그 등록을 선언으로 내지 않는다.
   *
   * @param node 함수
   * @param sourceFile 소스
   * @returns 프레임
   */
  private standaloneFrame(node: ts.SignatureDeclaration, sourceFile: ts.SourceFile): Frame {
    const path = this.project.pathOf(sourceFile) ?? sourceFile.fileName;
    const root = `${STANDALONE_ROOT}${path}:${node.getStart(sourceFile)}`;
    const conditional = isDefinedUnderCondition(node) || this.isUnreferencedFunction(node, sourceFile);
    return { id: root, root, timeline: [], parent: this.moduleFrame(sourceFile), functionNode: node, bindings: new Map(), conditional, depth: 1, awaits: { count: 0 } };
  }

  /**
   * 함수가 자기 본문(중첩 함수 제외)에서 아는 라우터를 프로젝트 쪽 함수에 넘기는지 본다. 모든 함수에 묻는 질문이라, 이름 해석만으로
   * 답할 수 있는 인자(변수, `this`의 필드, 그것을 담은 리터럴)만 본다.
   *
   * @param fn 함수
   * @param frame 함수의 독립 프레임
   * @returns 넘기면 true
   */
  private passesRouterOn(fn: ts.SignatureDeclaration, frame: Frame): boolean {
    const visit = (node: ts.Node): boolean => {
      if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
      if (ts.isCallExpression(node) && node.arguments.some((argument) => mayNameRouter(argument) && this.mayCarryRouter(argument, frame, 0))) {
        const member = memberNameOf(node.expression);
        if ((member === undefined || !this.memberNames.has(member)) && !this.isExternalCallee(node.expression)) return true;
      }
      return ts.forEachChild(node, visit) === true;
    };
    const { body } = fn as { body?: ts.Node };
    return body !== undefined && visit(body);
  }

  /**
   * 함수 선언이 내보내지지 않았고 같은 파일에서 이름이 한 번(선언 자신)만 나오는지 본다. 그런 함수는 어디서도 부를 수 없다.
   *
   * @param node 함수
   * @param sourceFile 소스
   * @returns 참조 없는 함수 선언이면 true
   */
  private isUnreferencedFunction(node: ts.SignatureDeclaration, sourceFile: ts.SourceFile): boolean {
    if (!ts.isFunctionDeclaration(node) || node.name === undefined) return false;
    if ((ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0) return false;
    // 스크립트 파일(모듈 구문 없음)의 최상위 함수는 전역이라 다른 파일에서 부를 수 있다.
    if (ts.isSourceFile(node.parent) && !ts.isExternalModule(sourceFile) && (sourceFile as { commonJsModuleIndicator?: ts.Node }).commonJsModuleIndicator === undefined) return false;
    let counts = this.identifierCounts.get(sourceFile);
    if (counts === undefined) {
      counts = new Map();
      const tally = counts;
      const visit = (child: ts.Node): void => {
        if (ts.isIdentifier(child)) tally.set(child.text, (tally.get(child.text) ?? 0) + 1);
        ts.forEachChild(child, visit);
      };
      visit(sourceFile);
      this.identifierCounts.set(sourceFile, counts);
    }
    return counts.get(node.name.text) === 1;
  }

  /**
   * 파일의 모듈 프레임을 얻는다(없으면 만든다).
   *
   * @param sourceFile 소스
   * @returns 모듈 프레임
   */
  moduleFrame(sourceFile: ts.SourceFile): Frame {
    let frame = this.moduleFrames.get(sourceFile);
    if (frame === undefined) {
      const path = this.project.pathOf(sourceFile) ?? sourceFile.fileName;
      frame = { id: `module:${path}`, root: `module:${path}`, timeline: [], parent: undefined, functionNode: undefined, bindings: new Map(), conditional: false, depth: 0, awaits: { count: 0 } };
      this.moduleFrames.set(sourceFile, frame);
    }
    return frame;
  }

  // --- 값 해석 ---

  /** @inheritdoc */
  resolvePath(expression: ts.Expression, frame: Frame): PathValue {
    return resolveStringValue(this, expression, frame);
  }

  /** @inheritdoc */
  resolvePaths(expression: ts.Expression, frame: Frame): PathArgument[] {
    const node = unwrap(expression);
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.map((element) => ({ value: ts.isSpreadElement(element) ? { kind: 'unknown' } : this.resolvePath(element, frame), node: element }));
    }
    return [{ value: this.resolvePath(expression, frame), node: expression }];
  }

  /** @inheritdoc */
  resolveBoolean(expression: ts.Expression, frame: Frame): boolean | undefined {
    return resolveBooleanValue(this, expression, frame);
  }

  /** @inheritdoc */
  booleanOption(options: ts.Expression | undefined, name: string, frame: Frame, fallback: boolean): boolean | undefined {
    return booleanOption(this, options, name, frame, fallback);
  }

  /** @inheritdoc */
  lookupProperty(expression: ts.Expression, name: string, frame: Frame): PropertyLookup {
    return lookupProperty(this, expression, name, frame);
  }

  /** @inheritdoc */
  resolveHandler(expression: ts.Expression, frame: Frame, nextParameterIndex: number, call: ts.Node): HandlerInfo {
    return resolveHandler({ checker: this.checker, pathOf: (sourceFile) => this.project.pathOf(sourceFile), writes: this.writes }, expression, frame, nextParameterIndex, call);
  }

  /** @inheritdoc */
  isPathArgument(expression: ts.Expression, frame: Frame, hasMoreArguments = false): boolean {
    const node = unwrap(expression);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isRegularExpressionLiteral(node)) return true;
    if (ts.isArrayLiteralExpression(node)) return node.elements.length > 0 && !ts.isSpreadElement(node.elements[0]!) && this.isPathArgument(node.elements[0]!, frame, hasMoreArguments);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isObjectLiteralExpression(node)) return false;
    if (this.resolvePath(node, frame).kind !== 'unknown') return true;
    if (this.resolveTargets(node, frame).length > 0 || this.resolveFunction(node, frame) !== undefined) return false;
    if (isStringTyped(this.checker, node)) return true;
    const callee = ts.isCallExpression(node) ? node.expression : node;
    return hasMoreArguments && packageBindingOf(this.checker, callee) === undefined && !ts.isCallExpression(node);
  }

  /** @inheritdoc */
  resolveReference(expression: ts.Expression, frame: Frame): { readonly expression: ts.Expression; readonly frame: Frame } | undefined {
    return referencedExpression(this, unwrap(expression), frame);
  }

  /** @inheritdoc */
  resolveFunction(expression: ts.Expression, frame: Frame): { readonly node: ts.SignatureDeclaration; readonly frame: Frame } | undefined {
    return this.functionOf(unwrap(expression), frame, 0);
  }

  /**
   * 식이 가리키는 프로젝트 함수를 찾는다(바인딩·변수·import·CommonJS `require`를 따라간다).
   *
   * @param node 식
   * @param frame 프레임
   * @param depth 추적 깊이
   * @returns 함수와 정의 프레임
   */
  private functionOf(node: ts.Expression, frame: Frame, depth: number): { readonly node: ts.SignatureDeclaration; readonly frame: Frame } | undefined {
    if (depth > MAX_CALL_DEPTH) return undefined;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return this.isProjectNode(node) ? { node, frame } : undefined;
    if (ts.isCallExpression(node)) {
      const module = this.requiredModule(node);
      const exported = module === undefined ? undefined : this.moduleExportExpression(module, 'default');
      return exported === undefined ? undefined : this.functionOf(unwrap(exported.expression), exported.frame, depth + 1);
    }
    if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return undefined;
    const symbol = ts.isIdentifier(node) ? valueSymbolAt(this.checker, node) : symbolAt(this.checker, node.name);
    if (symbol === undefined) return undefined;
    // 다시 대입되는 함수 이름(`register = other`)·매개변수는 호출 시점에 어느 함수인지 모른다.
    if (this.writes.isReassigned(symbol) && this.writes.soleAssignment(symbol, node) === undefined) return undefined;
    const binding = findBinding(frame, symbol);
    if (binding?.expression !== undefined) return this.functionOf(unwrap(binding.expression), binding.frame, depth + 1);
    const declaration = resolveAlias(this.checker, symbol).valueDeclaration;
    if (declaration === undefined || !this.isProjectNode(declaration)) return undefined;
    if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) {
      const definition = frameForDeclaration(this, declaration, frame) ?? this.moduleFrame(declaration.getSourceFile());
      return { node: declaration, frame: definition };
    }
    const value = declarationValue(this, declaration, frame, node);
    return value === undefined ? undefined : this.functionOf(unwrap(value.expression), value.frame, depth + 1);
  }

  /**
   * 노드가 분석 대상 프로젝트 파일에 있는지 본다.
   *
   * @param node 노드
   * @returns 프로젝트 파일이면 true
   */
  private isProjectNode(node: ts.Node): boolean {
    return this.project.pathOf(node.getSourceFile()) !== undefined;
  }

  // --- 라우터 대상 해석 ---

  /** @inheritdoc */
  resolveTargets(expression: ts.Expression, frame: Frame): readonly RouterTarget[] {
    const node = unwrap(expression);
    let byFrame = this.targetCache.get(node);
    const cached = byFrame?.get(frame.id);
    if (cached !== undefined) {
      if (this.unknownTargetCache.get(node)?.has(frame.id) === true) this.unknownTarget = true;
      return cached;
    }
    const key = `${frame.id}\u0000${node.pos}:${node.end}:${node.getSourceFile().fileName}`;
    if (this.resolving.has(key)) return [];
    this.resolving.add(key);
    const outer = this.unknownTarget;
    this.unknownTarget = false;
    const targets = this.computeTargets(node, frame);
    if (this.unknownTarget) {
      const frames = this.unknownTargetCache.get(node) ?? new Set<string>();
      this.unknownTargetCache.set(node, frames.add(frame.id));
    }
    this.unknownTarget ||= outer;
    this.resolving.delete(key);
    if (byFrame === undefined) {
      byFrame = new Map();
      this.targetCache.set(node, byFrame);
    }
    byFrame.set(frame.id, targets);
    return targets;
  }

  /**
   * 식의 라우터 대상을 계산한다.
   *
   * @param node 벗긴 식
   * @param frame 프레임
   * @returns 대상 목록
   */
  private computeTargets(node: ts.Expression, frame: Frame): readonly RouterTarget[] {
    if (ts.isIdentifier(node)) return this.identifierTargets(node, frame);
    if (ts.isNewExpression(node)) return this.creationTargets(node, frame);
    if (ts.isCallExpression(node)) return this.callTargets(node, frame);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return this.memberTargets(node, frame);
    if (ts.isConditionalExpression(node)) return this.choiceTargets([node.whenTrue, node.whenFalse], frame);
    if (ts.isBinaryExpression(node)) return this.binaryTargets(node, frame);
    return [];
  }

  /**
   * 여러 갈래 중 하나가 값이 되는 식의 대상이다: 갈래마다의 대상을 합친 **조건부** 후보다. 한 갈래는 라우터로 풀었는데 다른
   * 갈래의 값을 풀지 못했으면(`false ? a : routers[0]`) 후보 목록이 실제 라우터를 모두 담지 못한 것이므로 "정하지 못함"을 남긴다
   * ({@link noteUnreadCandidates}).
   *
   * @param branches 갈래 식
   * @param frame 프레임
   * @returns 조건부 대상 목록
   */
  private choiceTargets(branches: readonly ts.Expression[], frame: Frame): readonly RouterTarget[] {
    const resolved = branches.map((branch) => ({ expression: branch, targets: this.resolveTargets(branch, frame) }));
    this.noteUnreadCandidates(resolved);
    return conditionalTargets(resolved.flatMap((entry) => entry.targets));
  }

  /**
   * 후보 가운데 일부만 라우터로 풀었으면 "정하지 못함"을 남긴다. 풀지 못한 후보(`routers[0]`, 호출 결과, 매개변수)는 앱의 어느
   * 라우터든 될 수 있으므로, 푼 후보의 경로만 범위로 삼으면 실제 라우터의 경로가 범위 밖에 남는다. 예전에는 푼 후보만 범위에
   * 넣어 `let { r } = false ? { r: a } : { r: routers[0] }`의 실제 `/b/ping`이 빠졌다(재검토 6차 H3). 라우터가 아님이 보이는
   * 값(`null`·`undefined`·리터럴)과 모든 후보를 풀지 못한 경우는 그대로 둔다.
   *
   * @param candidates 후보 식과 그 대상
   */
  private noteUnreadCandidates(candidates: readonly { readonly expression: ts.Expression; readonly targets: readonly RouterTarget[] }[]): void {
    if (hasUnreadCandidate(this.checker, candidates)) this.unknownTarget = true;
  }

  /**
   * 이항 식의 대상: `a || b`·`a ?? b`는 두 피연산자, `a && b`는 오른쪽이 조건부 후보다. 쉼표 식은 오른쪽 값이다.
   *
   * @param node 이항 식
   * @param frame 프레임
   * @returns 대상 목록
   */
  private binaryTargets(node: ts.BinaryExpression, frame: Frame): readonly RouterTarget[] {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.CommaToken) return this.resolveTargets(node.right, frame);
    if (kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) return this.choiceTargets([node.left, node.right], frame);
    return kind === ts.SyntaxKind.AmpersandAmpersandToken ? conditionalTargets(this.resolveTargets(node.right, frame)) : [];
  }

  /**
   * 식별자의 대상: 바인딩, 선언 초기값, 타입 주석으로만 아는 매개변수.
   *
   * @param node 식별자
   * @param frame 프레임
   * @returns 대상 목록
   */
  private identifierTargets(node: ts.Identifier, frame: Frame): readonly RouterTarget[] {
    const symbol = valueSymbolAt(this.checker, node);
    return symbol === undefined ? [] : this.symbolTargets(symbol, frame, node);
  }

  /**
   * 심볼의 대상: 바인딩, 선언 초기값, 타입 주석으로만 아는 매개변수, 모듈 기본 내보내기.
   *
   * @param symbol 심볼
   * @param frame 프레임
   * @param read 값을 읽는 자리(한 번만 대입한 변수의 실행 순서를 본다)
   * @returns 대상 목록
   */
  private symbolTargets(symbol: ts.Symbol, frame: Frame, read: ts.Node): readonly RouterTarget[] {
    const binding = findBinding(frame, symbol);
    const resolved = resolveAlias(this.checker, symbol);
    const declaration = resolved.valueDeclaration ?? resolved.declarations?.[0];
    if (this.writes.isReassigned(symbol) && this.writes.soleAssignment(symbol, read) === undefined) return this.reassignedTargets(symbol, binding, declaration, frame);
    if (binding === undefined) return declaration === undefined ? [] : this.declaredTargets(declaration, frame, read);
    const bound = this.bindingTargets(binding);
    // 인자를 라우터로 풀지 못했어도(`helper(routers[0])`) 타입 주석이 라우터인 매개변수면 붙는 위치를 모르는 라우터로 본다 — 그 위의
    // 등록을 조용히 버리지 않고 base 앵커 사실로 남긴다.
    if (bound.length > 0 || binding.expression === undefined || declaration === undefined || !ts.isParameter(declaration)) return bound;
    return this.opaqueTargets(declaration);
  }

  /**
   * 선언이 가리키는 대상: 모듈 기본 내보내기, 타입 주석으로만 아는 매개변수, 선언의 값 식.
   *
   * @param declaration 선언
   * @param frame 프레임
   * @param read 값을 읽는 자리
   * @returns 대상 목록
   */
  private declaredTargets(declaration: ts.Declaration, frame: Frame, read: ts.Node): readonly RouterTarget[] {
    if (ts.isSourceFile(declaration)) return this.moduleDefaultTargets(declaration);
    if (ts.isParameter(declaration)) return this.opaqueTargets(declaration);
    if (ts.isBindingElement(declaration)) return this.destructuredTargets(declaration, frame);
    const value = declarationValue(this, declaration, frame, read);
    return value === undefined ? this.unreachedInitialTargets(declaration, frame, read) : this.resolveTargets(value.expression, value.frame);
  }

  /**
   * 초기값을 거쳤는지 증명하지 못한 `var`(`if (flag) { var r = app; } r.get('/x', h)`)의 대상이다. 그 자리의 값은 초기값이거나
   * 아직 `undefined`이므로 초기값의 라우터를 **조건부** 후보로 돌려준다. 예전에는 후보를 버려 그 위의 등록이 선언도 한계도 없이
   * 사라졌다(재검토 4차 H2).
   *
   * @param declaration 선언
   * @param frame 프레임
   * @param read 값을 읽는 자리
   * @returns 조건부 대상 목록(해당하지 않으면 빈 목록)
   */
  private unreachedInitialTargets(declaration: ts.Declaration, frame: Frame, read: ts.Node): readonly RouterTarget[] {
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined || this.writes.initializerReaches(declaration, read)) return [];
    const evaluation = frameForDeclaration(this, declaration, frame);
    return evaluation === undefined ? [] : conditionalTargets(this.resolveTargets(declaration.initializer, evaluation));
  }

  /**
   * 변수 선언의 객체 구조 분해 원소(`const { r } = box`)가 가리키는 대상이다. 원본 객체의 그 속성을 읽는 것과 같다. 속성이
   * 바뀔 수 있으면 조회가 "정하지 못함"을 알려 그 위의 등록이 범위 없는 한계가 된다.
   *
   * 원소에 기본값이 있으면(`{ r = a }`) 속성이 없을 때는 기본값이 값이고, 속성이 있어도 그 값이 `undefined`일 수 있으므로 속성의
   * 값과 기본값이 모두 **조건부** 후보다. 예전에는 기본값을 보지 않아 `let { r = a } = { r: false ? b : undefined }`의 실제 라우터
   * `a`가 후보에서 빠졌다(재검토 4차 H3).
   *
   * 원본이 갈래로 고른 값이면(`false ? {} : { r: b }`, `box ?? { r: b }`) 갈래마다 따로 읽어 후보를 합친다: 어느 갈래가 값인지
   * 정하지 않으므로 모두 조건부다. 예전에는 갈래로 고른 원본을 읽지 못한 것으로만 보고 기본값 `a` 하나를 후보로 삼아, 실제 라우터
   * `b`의 경로가 범위에서 빠졌다(재검토 5차 H3).
   *
   * @param element 구조 분해 원소
   * @param frame 프레임
   * @returns 대상 목록
   */
  private destructuredTargets(element: ts.BindingElement, frame: Frame): readonly RouterTarget[] {
    const pattern = element.parent;
    const declaration = pattern.parent;
    const key = element.propertyName ?? element.name;
    if (!ts.isObjectBindingPattern(pattern) || !ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return [];
    if (element.dotDotDotToken !== undefined || !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))) return [];
    const evaluation = frameForDeclaration(this, declaration, frame);
    if (evaluation === undefined) return [];
    const fallback = element.initializer === undefined ? [] : this.resolveTargets(element.initializer, evaluation);
    const branches = choiceBranches(declaration.initializer, 0);
    const unread = { found: false };
    if (branches.length === 1) {
      const targets = this.propertyTargets(declaration.initializer, key.text, fallback, evaluation, unread);
      if (unread.found && targets.length > 0) this.unknownTarget = true;
      return targets;
    }
    const candidates = new Set<RouterTarget>();
    for (const branch of branches) for (const target of this.propertyTargets(branch, key.text, fallback, evaluation, unread)) candidates.add(target);
    // 속성을 찾고도 그 값을 라우터로 풀지 못한 갈래가 있으면(`{ r: routers[0] }`) 다른 갈래의 후보만으로는 모자란다(재검토 6차 H3).
    if (unread.found && candidates.size > 0) this.unknownTarget = true;
    return conditionalTargets([...candidates]);
  }

  /**
   * 원본 객체 하나에서 구조 분해 원소가 받는 대상이다({@link destructuredTargets}의 한 갈래).
   *
   * @param source 원본 객체 식
   * @param name 속성 이름
   * @param fallback 원소 기본값의 대상(없으면 빈 목록)
   * @param frame 원본을 평가할 프레임
   * @param unread 속성을 찾고도 그 값을 라우터로 풀지 못했으면 `found`를 켠다(라우터가 아님이 보이는 값은 제외)
   * @returns 대상 목록
   */
  private propertyTargets(source: ts.Expression, name: string, fallback: readonly RouterTarget[], frame: Frame, unread: { found: boolean }): readonly RouterTarget[] {
    const lookup = lookupProperty(this, source, name, frame);
    if (lookup.kind === 'absent') return fallback;
    // 원본의 속성을 읽지 못했으면 기본값만으로는 후보가 모자란다. 기본값을 후보로 돌려주더라도 "정하지 못함"은 따로 남겨야 그 위의
    // 등록이 범위 없는 한계가 된다(재검토 5차 H3). 기본값이 없을 때도 같다: 후보가 없다고 등록을 조용히 버리지 않는다.
    if (lookup.kind === 'unknown') this.unknownTarget = true;
    const found = lookup.kind === 'found' ? this.resolveTargets(lookup.expression, lookup.frame) : [];
    if (lookup.kind === 'found' && found.length === 0 && !isPlainlyNotRouter(this.checker, lookup.expression)) unread.found = true;
    // 속성의 값이 조건 없이 라우터면 `undefined`가 아니므로 기본값은 쓰이지 않는다.
    if (fallback.length === 0 || (found.length > 0 && found.every((target) => target.conditional !== true))) return found;
    return conditionalTargets([...new Set([...found, ...fallback])]);
  }

  /**
   * 속성 조회가 값을 정하지 못했음을 적는다({@link ValueEnvironment.noteUnsettledProperty}).
   */
  noteUnsettledProperty(): void {
    this.unknownTarget = true;
  }

  /**
   * 다시 대입되는 변수·매개변수의 대상이다. 사용 지점에 어느 값이 들어 있는지 증명하지 않으므로 초기값(매개변수는 호출 인자)과
   * 단순 대입의 우변을 모두 **조건부** 후보로 돌려준다 — 그 위의 등록은 선언이 아니라 `route-coverage:` 범위가 된다.
   *
   * @param symbol 심볼
   * @param binding 매개변수 바인딩(있으면)
   * @param declaration 선언
   * @param frame 프레임
   * @returns 조건부 대상 목록
   */
  private reassignedTargets(symbol: ts.Symbol, binding: Binding | undefined, declaration: ts.Declaration | undefined, frame: Frame): readonly RouterTarget[] {
    const candidates: RouterTarget[] = [];
    // 구조 분해로 선언한 변수(`let { r } = { r: a }`)의 초기값도 후보다. 예전에는 초기값을 빼고 대입한 값만 후보로 삼아,
    // `if (false) r = b` 뒤의 등록이 실제 라우터 `a`의 경로를 범위에서 빠뜨렸다(재검토 3차 H3). 초기값을 풀지 못하면(배열 패턴,
    // 매개변수 패턴) 후보 목록이 실제 값을 모두 담지 못한 것이다.
    let unreadInitial = false;
    // 초기값·대입값 가운데 라우터로 풀지 못한 것이 있으면(`let r = a; if (flag) r = routers[0]`) 푼 후보만으로는 모자란다(재검토 6차 H3).
    const sources: { expression: ts.Expression; targets: readonly RouterTarget[] }[] = [];
    if (binding !== undefined) candidates.push(...this.bindingTargets(binding));
    else if (declaration !== undefined && ts.isParameter(declaration)) candidates.push(...this.opaqueTargets(declaration));
    else if (declaration !== undefined && ts.isBindingElement(declaration)) {
      const initial = this.destructuredTargets(declaration, frame);
      candidates.push(...initial);
      unreadInitial = initial.length === 0;
    } else if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
      const evaluation = frameForDeclaration(this, declaration, frame);
      if (evaluation !== undefined) sources.push({ expression: declaration.initializer, targets: this.resolveTargets(declaration.initializer, evaluation) });
    }
    const writes = this.writes.writes(symbol);
    for (const assignment of writes?.assignments ?? []) {
      const evaluation = frameForDeclaration(this, assignment, frame);
      if (evaluation !== undefined) sources.push({ expression: assignment.right, targets: this.resolveTargets(assignment.right, evaluation) });
    }
    candidates.push(...sources.flatMap((source) => source.targets));
    // 읽는 자리(등록 호출)가 "정하지 못함"을 범위 없는 한계로 남긴다. 값을 정하지 못한 속성(`r = box.r`)이 이미 남긴 표시와 겹쳐도 한 번이다.
    if (candidates.length > 0 && sources.some((source) => source.targets.length === 0 && !isPlainlyNotRouter(this.checker, source.expression))) this.unknownTarget = true;
    // 구조 분해 대입(`[r] = [b]`)·반복문 대상·복합 대입은 우변을 따라가지 않는다. 후보 목록이 실제 값을 모두 담지 못하므로,
    // 아는 후보의 경로만 범위로 삼으면 나머지 라우터의 실제 경로가 오류로 남는다. 범위 없는 한계로 알린다.
    if ((writes?.plain === false || unreadInitial) && candidates.length > 0 && declaration !== undefined) this.unfollowedWriteRouters.add(declaration);
    return conditionalTargets([...new Set(candidates)]);
  }

  /**
   * 바인딩의 대상을 얻는다.
   *
   * @param binding 바인딩
   * @returns 대상 목록
   */
  private bindingTargets(binding: Binding): readonly RouterTarget[] {
    if (binding.targets !== undefined) return binding.targets;
    return binding.expression === undefined ? [] : this.resolveTargets(binding.expression, binding.frame);
  }

  /**
   * 타입 주석(`app: Hono`)으로만 라우터임을 아는 매개변수의 대상이다. 붙는 위치를 모르므로 opaque 인스턴스다.
   *
   * @param parameter 매개변수
   * @returns 대상 목록
   */
  private opaqueTargets(parameter: ts.ParameterDeclaration): readonly RouterTarget[] {
    for (const adapter of this.adapters) {
      const spec = adapter.opaque?.(parameter, this);
      if (spec !== undefined) {
        const frame = this.moduleFrame(parameter.getSourceFile());
        return [{ instance: this.instance(spec, adapter.framework, parameter, frame), basePaths: [] }];
      }
    }
    return [];
  }

  /**
   * 생성 식의 대상이다.
   *
   * @param node 생성 식
   * @param frame 프레임
   * @returns 대상 목록
   */
  private creationTargets(node: ts.NewExpression | ts.CallExpression, frame: Frame): readonly RouterTarget[] {
    for (const adapter of this.adapters) {
      const spec = adapter.creation(node, this);
      if (spec !== undefined) return [{ instance: this.instance(spec, adapter.framework, node, frame), basePaths: [] }];
    }
    return [];
  }

  /**
   * 호출 식의 대상: 생성, `require`한 프로젝트 모듈, 대상의 체이닝 멤버, 라우터를 돌려주는 프로젝트 함수.
   *
   * @param node 호출 식
   * @param frame 프레임
   * @returns 대상 목록
   */
  private callTargets(node: ts.CallExpression, frame: Frame): readonly RouterTarget[] {
    const created = this.creationTargets(node, frame);
    if (created.length > 0) return created;
    const module = this.requiredModule(node);
    if (module !== undefined) return this.moduleDefaultTargets(module);
    const member = this.memberOf(node.expression, frame);
    if (member !== undefined) {
      const receivers = this.resolveTargets(receiverOf(node.expression)!, frame);
      if (receivers.length > 0) {
        return receivers.flatMap((receiver) => {
          const chained = this.adapterOf(receiver).chain(receiver, member, node, frame, this);
          return receiver.conditional === true ? conditionalTargets(chained) : chained;
        });
      }
    }
    const fn = this.functionOf(unwrap(node.expression), frame, 0);
    if (fn === undefined) return [];
    if (!this.entersCall(fn.node, node, frame)) return this.returnedTargets(fn.node, fn.frame, node, frame);
    const callFrame = this.interpretCall(fn.node, fn.frame, node, frame, false);
    return callFrame === undefined ? [] : this.returnTargets(fn.node, callFrame);
  }

  /**
   * 호출한 프로젝트 함수의 본문을 걸을지 정한다. 호출을 방문할 때와 반환값을 읽을 때가 같은 조건을 써야 한다: 예전에는 계산된
   * 이름으로만 등록하는 도우미(`function install(r) { r[M]('/x', h); return r }`)의 본문은 걷고 반환값은 버려, `install(app).post(…)`가
   * 사실도 한계도 없이 사라졌다.
   *
   * @param fn 함수
   * @param call 호출 식
   * @param frame 호출한 프레임
   * @returns 걸으면 true
   */
  private entersCall(fn: ts.SignatureDeclaration, call: ts.CallExpression, frame: Frame): boolean {
    return this.hasRouterSyntax(fn) || (this.hasComputedRegistration(fn) && this.passesRouter(call, frame));
  }

  /**
   * 본문을 걷지 않는 함수가 돌려주는 대상이다(`const getApp = () => app`, 클래스의 getter). 라우터 문법이 없는 함수라 return 식만 읽는다.
   * 매개변수가 없으면 어느 호출이든 값이 같으므로 프레임을 함께 쓴다.
   *
   * @param fn 함수·메서드·getter
   * @param definitionFrame 정의 프레임
   * @param use 호출 식이나 속성 접근
   * @param frame 읽는 프레임
   * @returns 대상 목록
   */
  private returnedTargets(fn: ts.SignatureDeclaration, definitionFrame: Frame, use: ts.Expression, frame: Frame): readonly RouterTarget[] {
    const passive = this.passiveFrame(fn, definitionFrame, use, frame);
    if (passive === undefined || this.returningFunctions.has(fn)) return [];
    this.returningFunctions.add(fn);
    const targets = this.returnTargets(fn, passive);
    this.returningFunctions.delete(fn);
    return targets;
  }

  /**
   * return 식만 읽을 함수의 프레임을 얻는다. 사건을 기록하지 않으므로 위치는 뜻이 없다.
   *
   * @param fn 함수
   * @param definitionFrame 정의 프레임
   * @param use 호출 식이나 속성 접근
   * @param frame 읽는 프레임
   * @returns 프레임. 제너레이터거나 상한을 넘으면 undefined
   */
  private passiveFrame(fn: ts.SignatureDeclaration, definitionFrame: Frame, use: ts.Expression, frame: Frame): Frame | undefined {
    if ((fn as { asteriskToken?: ts.Node }).asteriskToken !== undefined) return undefined;
    const site = fn.parameters.length === 0 ? fn : use;
    const owner = fn.parameters.length === 0 ? definitionFrame : frame;
    const key = `${owner.id}>return:${site.pos}:${site.end}:${this.project.pathOf(site.getSourceFile()) ?? site.getSourceFile().fileName}`;
    const existing = this.passiveFrames.get(key);
    if (existing !== undefined) return existing;
    // 라우터와 무관한 깊은 호출도 여기로 오므로 깊이 상한은 세지 않는다. 라우터를 넘긴 호출이면 `unfollowedRouterCalls`가 센다.
    if (frame.depth >= MAX_CALL_DEPTH || this.passiveFrames.size >= MAX_FRAMES) return undefined;
    const bindings = new Map<ts.Symbol, Binding>();
    if (ts.isCallExpression(use)) this.bindArguments(fn, use, frame, bindings);
    const passive: Frame = { id: key, root: frame.root, timeline: frame.timeline, parent: definitionFrame, functionNode: fn, bindings, conditional: frame.conditional, depth: frame.depth + 1, boundary: frame.boundary, awaits: frame.awaits };
    this.passiveFrames.set(key, passive);
    return passive;
  }

  /**
   * 속성 접근의 대상: `require('./x').router`, 네임스페이스 import 멤버, `this.app`, 객체 속성.
   *
   * @param node 속성 접근
   * @param frame 프레임
   * @returns 대상 목록
   */
  private memberTargets(node: ts.PropertyAccessExpression | ts.ElementAccessExpression, frame: Frame): readonly RouterTarget[] {
    const name = memberNameOf(node);
    if (name === undefined) return [];
    const base = unwrap(node.expression);
    if (ts.isCallExpression(base)) {
      const module = this.requiredModule(base);
      const exported = module === undefined ? undefined : this.moduleExportExpression(module, name);
      if (exported !== undefined) return this.resolveTargets(exported.expression, exported.frame);
    }
    const lookup = lookupProperty(this, node.expression, name, frame);
    if (lookup.kind === 'found') return this.resolveTargets(lookup.expression, lookup.frame);
    // 객체까지는 찾았지만 그 속성이 바뀔 수 있으면(`alias.r = b`) 선언의 초기값으로 되돌려 읽지 않는다.
    if (lookup.kind === 'unknown' && lookup.settled === true) return [];
    const symbol = symbolAt(this.checker, ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
    const declaration = symbol === undefined ? undefined : resolveAlias(this.checker, symbol).valueDeclaration;
    if (declaration === undefined) return [];
    const targets = this.memberDeclarationTargets(declaration, node, frame);
    // `[{ r: a }, { r: b }].forEach((x) => x.r.get('/p', h))`의 `x.r`은 선언이 하나로 보여도 값이 여럿일 수 있다.
    if (targets.length === 0 || isSingleObject(this, node.expression, frame)) return targets;
    this.unknownTarget = true;
    return conditionalTargets(targets);
  }

  /**
   * 속성 선언이 가리키는 대상이다: 선언의 값 식이거나, getter의 return 식이다.
   *
   * @param declaration 속성 선언
   * @param node 속성 접근
   * @param frame 프레임
   * @returns 대상 목록
   */
  private memberDeclarationTargets(declaration: ts.Declaration, node: ts.PropertyAccessExpression | ts.ElementAccessExpression, frame: Frame): readonly RouterTarget[] {
    if (ts.isGetAccessorDeclaration(declaration)) {
      if (!this.isProjectNode(declaration)) return [];
      return this.returnedTargets(declaration, frameForDeclaration(this, declaration, frame) ?? this.moduleFrame(declaration.getSourceFile()), node, frame);
    }
    const value = declarationValue(this, declaration, frame, node);
    return value === undefined ? [] : this.resolveTargets(value.expression, value.frame);
  }

  /**
   * 함수 본문의 return 식(화살표 식 본문 포함)이 가리키는 대상이다. return이 둘 이상이면 어느 것이 실행되는지 모르므로
   * 모두 조건부 후보다.
   *
   * @param fn 함수
   * @param frame 호출 프레임
   * @returns 대상 목록
   */
  private returnTargets(fn: ts.SignatureDeclaration, frame: Frame): readonly RouterTarget[] {
    const returns = returnStatements(fn);
    const targets = returns.flatMap((expression) => (expression === undefined ? [] : this.resolveTargets(expression, frame)));
    return returns.length > 1 ? conditionalTargets(targets) : targets;
  }

  /**
   * 대상의 프레임워크 어댑터를 얻는다.
   *
   * @param target 대상
   * @returns 어댑터
   */
  private adapterOf(target: RouterTarget): FrameworkAdapter {
    return this.adapters.find((adapter) => adapter.framework === target.instance.framework)!;
  }

  // --- 모듈 ---

  /**
   * `require('<프로젝트 상대 경로>')`가 가리키는 프로젝트 소스를 찾는다.
   *
   * @param call 호출 식
   * @returns 소스 또는 undefined
   */
  requiredModule(call: ts.CallExpression): ts.SourceFile | undefined {
    const binding = requireBinding(call);
    if (binding === undefined || !binding.module.startsWith('.')) return undefined;
    const containingFile = call.getSourceFile().fileName;
    const key = `${containingFile}\u0000${binding.module}`;
    if (!this.requiredModules.has(key)) this.requiredModules.set(key, this.resolveRequire(binding.module, containingFile));
    return this.requiredModules.get(key);
  }

  /**
   * 상대 `require` 지정자를 Program과 같은 옵션·바이트 상한으로 풀어 프로젝트 소스를 찾는다.
   *
   * 해석 중 상한을 넘은 package.json을 만나면 TypeScript는 그 파일을 없는 것으로 보고 `index` 같은 대체 경로로
   * 이어 간다. 실제 `main`과 다를 수 있는 그 결과를 추측해 쓰지 않고 미해석으로 둔다. ModuleResolutionCache를
   * 쓰지 않는 것도 그래서다: 캐시는 package.json 내용을 해석 사이에 공유해 상한 초과가 첫 해석에서만 보인다.
   *
   * @param module 상대 지정자
   * @param containingFile require가 있는 파일
   * @returns 소스 또는 undefined
   */
  private resolveRequire(module: string, containingFile: string): ts.SourceFile | undefined {
    this.resolutionOversized = false;
    const resolved = resolveProgramModule(this.project.program, module, containingFile, this.resolutionHost);
    if (this.resolutionOversized || resolved === undefined) return undefined;
    const sourceFile = this.project.program.getSourceFile(resolved.resolvedFileName);
    return sourceFile !== undefined && this.isProjectNode(sourceFile) ? sourceFile : undefined;
  }

  /**
   * 모듈의 기본 내보내기(ESM `export default`, CommonJS `module.exports =`) 대상이다.
   *
   * @param sourceFile 소스
   * @returns 대상 목록
   */
  private moduleDefaultTargets(sourceFile: ts.SourceFile): readonly RouterTarget[] {
    const exported = this.moduleExportExpression(sourceFile, 'default');
    return exported === undefined ? [] : this.resolveTargets(exported.expression, exported.frame);
  }

  /**
   * 모듈이 내보낸 이름의 값 식을 찾는다. CommonJS `module.exports = x`는 `default`이고, 그 객체 리터럴의 속성과
   * `exports.name = x`는 이름 내보내기다.
   *
   * @param sourceFile 소스
   * @param name 내보낸 이름
   * @returns 값 식과 모듈 프레임
   */
  private moduleExportExpression(sourceFile: ts.SourceFile, name: string): { expression: ts.Expression; frame: Frame } | undefined {
    const frame = this.moduleFrame(sourceFile);
    const assigned: { expression: ts.Expression; frame: Frame }[] = [];
    for (const statement of sourceFile.statements) {
      if (ts.isExportAssignment(statement) && name === 'default') return { expression: statement.expression, frame };
      const assignment = commonJsAssignment(statement);
      if (assignment === undefined) continue;
      if (assignment.name === name) assigned.push({ expression: assignment.value, frame });
      else if (assignment.name === 'default' && name !== 'default') {
        const lookup = lookupProperty(this, assignment.value, name, frame);
        if (lookup.kind === 'found') assigned.push({ expression: lookup.expression, frame: lookup.frame });
      }
    }
    // 같은 이름을 두 번 내보내면(`module.exports = a; module.exports = b`) 첫 값이 마지막 값이라는 근거가 없다.
    if (assigned.length > 1) return undefined;
    if (assigned.length === 1) return assigned[0];
    const moduleSymbol = symbolAt(this.checker, sourceFile);
    const exported = moduleSymbol === undefined ? undefined : this.checker.getExportsOfModule(moduleSymbol).find((symbol) => symbol.name === name);
    const declaration = exported === undefined ? undefined : resolveAlias(this.checker, exported).valueDeclaration;
    if (declaration === undefined) return undefined;
    if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration)) return undefined;
    return declarationValue(this, declaration, frame, undefined);
  }

  // --- 인스턴스·사건 ---

  /** @inheritdoc */
  instance(spec: InstanceSpec, framework: RouterInstance['framework'], node: ts.Node, frame: Frame): RouterInstance {
    const key = `${framework}\u0000${frame.id}\u0000${node.pos}:${node.end}:${node.getSourceFile().fileName}`;
    let instance = this.instances.get(key);
    if (instance === undefined) {
      instance = { id: this.instances.size, framework, kind: spec.kind, node, frame, options: spec.options ?? {}, ...(spec.parent === undefined ? {} : { parent: spec.parent }) };
      this.instances.set(key, instance);
    }
    return instance;
  }

  /** @inheritdoc */
  emit(event: RouterEvent): void {
    this.events.push(event);
  }

  /** @inheritdoc */
  interpretFunction(fn: ts.SignatureDeclaration, definitionFrame: Frame, site: EventSite, firstParameter?: readonly RouterTarget[]): void {
    const bindings = new Map<ts.Symbol, Binding>();
    const first = fn.parameters.find((parameter) => !isThisParameter(parameter));
    if (firstParameter !== undefined && first !== undefined && ts.isIdentifier(first.name)) {
      const symbol = symbolAt(this.checker, first.name);
      if (symbol !== undefined) bindings.set(symbol, { expression: undefined, frame: site.frame, targets: firstParameter });
    }
    this.enterFunction(fn, definitionFrame, site.node, site.frame, site.conditional, bindings);
  }

  /**
   * 함수 호출을 새 프레임에서 걷는다. 같은 (호출, 프레임)은 한 번만 걷는다.
   *
   * @param fn 함수
   * @param definitionFrame 함수를 정의한 프레임
   * @param call 호출 식
   * @param frame 호출한 프레임
   * @param conditional 호출이 조건부인지
   * @returns 호출 프레임(상한 초과·재귀면 undefined)
   */
  private interpretCall(fn: ts.SignatureDeclaration, definitionFrame: Frame, call: ts.CallExpression, frame: Frame, conditional: boolean): Frame | undefined {
    const bindings = new Map<ts.Symbol, Binding>();
    if (!this.bindArguments(fn, call, frame, bindings)) this.unboundRouterArguments.add(call);
    return this.enterFunction(fn, definitionFrame, call, frame, conditional, bindings);
  }

  /**
   * 매개변수를 호출 인자에 자리대로 묶는다. `this` 의사 매개변수는 자리를 차지하지 않는다. 전개 인자를 만나면 그 뒤의 자리는 실행 시
   * 길이에 달렸으므로 묶지 않고, 나머지 매개변수도 묶지 않는다(묶지 않은 매개변수는 모르는 값이다).
   *
   * @param fn 함수
   * @param call 호출 식
   * @param frame 호출한 프레임
   * @param bindings 채울 바인딩
   * @returns 라우터를 담은 인자를 모두 묶었으면 true
   */
  private bindArguments(fn: ts.SignatureDeclaration, call: ts.CallExpression, frame: Frame, bindings: Map<ts.Symbol, Binding>): boolean {
    const parameters = fn.parameters.filter((parameter) => !isThisParameter(parameter));
    let bound = 0;
    let complete = true;
    for (const parameter of parameters) {
      const argument = call.arguments[bound];
      if (parameter.dotDotDotToken !== undefined || (argument !== undefined && ts.isSpreadElement(argument))) break;
      if (ts.isIdentifier(parameter.name)) {
        const symbol = symbolAt(this.checker, parameter.name);
        if (symbol !== undefined) bindings.set(symbol, { expression: argument, frame });
      } else if (argument !== undefined && !this.bindPattern(parameter.name, argument, frame, bindings) && this.mayCarryRouter(argument, frame, 0)) {
        complete = false;
      }
      bound += 1;
    }
    return complete && !call.arguments.slice(bound).some((argument) => this.mayCarryRouter(argument, frame, 0));
  }

  /**
   * 구조 분해 매개변수(`{ app, options: { prefix } }`)의 원소를 인자 객체의 속성 값에 묶는다. 객체 패턴에서 이름을 정적으로 아는
   * 원소만 묶는다.
   *
   * @param pattern 매개변수 패턴
   * @param argument 인자 식
   * @param frame 인자를 평가할 프레임
   * @param bindings 채울 바인딩
   * @returns 모든 원소를 묶었으면 true
   */
  private bindPattern(pattern: ts.BindingPattern, argument: ts.Expression, frame: Frame, bindings: Map<ts.Symbol, Binding>): boolean {
    if (!ts.isObjectBindingPattern(pattern)) return false;
    let complete = true;
    for (const element of pattern.elements) {
      const key = element.dotDotDotToken !== undefined ? undefined : bindingKey(element);
      const lookup = key === undefined ? undefined : lookupProperty(this, argument, key, frame);
      if (lookup?.kind !== 'found') {
        complete = false;
        continue;
      }
      if (ts.isIdentifier(element.name)) {
        const symbol = symbolAt(this.checker, element.name);
        if (symbol !== undefined) bindings.set(symbol, { expression: lookup.expression, frame: lookup.frame });
      } else if (!this.bindPattern(element.name, lookup.expression, lookup.frame, bindings)) {
        complete = false;
      }
    }
    return complete;
  }

  /**
   * 함수 본문을 새 프레임에서 걷는다.
   *
   * @param fn 함수
   * @param definitionFrame 정의 프레임(어휘적 부모)
   * @param call 호출 노드(위치·키)
   * @param frame 호출한 프레임
   * @param conditional 호출이 조건부인지
   * @param bindings 매개변수 바인딩
   * @returns 호출 프레임(상한 초과·재귀면 undefined)
   */
  private enterFunction(fn: ts.SignatureDeclaration, definitionFrame: Frame, call: ts.Node, frame: Frame, conditional: boolean, bindings: Map<ts.Symbol, Binding>): Frame | undefined {
    // 프레임 id는 group 이름의 해시에 들어가므로 절대 경로가 아니라 프로젝트 기준 경로로 만든다(기계마다 같게).
    const key = `${frame.id}>${call.pos}:${call.end}:${this.project.pathOf(call.getSourceFile()) ?? call.getSourceFile().fileName}`;
    const existing = this.callFrames.get(key);
    if (existing !== undefined) return existing;
    if (frame.depth >= MAX_CALL_DEPTH || this.frameCount >= MAX_FRAMES || this.activeFunctions.has(fn)) {
      this.truncatedCalls += 1;
      return undefined;
    }
    const detached = isAsyncFunction(fn) && !isAwaited(call);
    const callFrame = this.newFrame({
      id: key,
      root: frame.root,
      timeline: [...frame.timeline, call.getStart()],
      parent: definitionFrame,
      functionNode: fn,
      bindings,
      conditional: frame.conditional || conditional,
      depth: frame.depth + 1,
      boundary: detached ? { outer: frame.boundary, timeline: [...frame.timeline, call.getStart()], outerAwaits: frame.awaits.count, suspended: false } : frame.boundary,
      awaits: detached ? { count: 0 } : frame.awaits,
    });
    this.callFrames.set(key, callFrame);
    this.interpretedFunctions.add(fn);
    this.enteredFunctions.add(fn);
    this.activeFunctions.add(fn);
    // 본문을 걷는 동안의 조회(경로·옵션의 속성)는 지금 풀고 있는 대상과 무관하다. 표시가 새지 않게 되돌린다.
    const unknownTarget = this.unknownTarget;
    this.walkFunctionBody(fn, callFrame);
    this.unknownTarget = unknownTarget;
    this.activeFunctions.delete(fn);
    return callFrame;
  }

  /**
   * 프레임을 만들고 수를 센다.
   *
   * @param frame 프레임
   * @returns 같은 프레임
   */
  private newFrame(frame: Frame): Frame {
    this.frameCount += 1;
    return frame;
  }

  /**
   * 함수 본문을 걷는다.
   *
   * @param fn 함수
   * @param frame 프레임
   */
  private walkFunctionBody(fn: ts.SignatureDeclaration, frame: Frame): void {
    const body = (fn as { body?: ts.Node }).body;
    if (body === undefined) return;
    if (ts.isBlock(body)) this.walkStatements(body.statements, frame, false);
    else this.walkExpression(body as ts.Expression, frame, false);
  }

  /**
   * 함수에 라우터 문법(어댑터 멤버 호출·생성 식)이 있는지 본다(결과 캐시).
   *
   * @param fn 함수
   * @returns 있으면 true
   */
  private hasRouterSyntax(fn: ts.Node): boolean {
    const cached = this.routerSyntaxCache.get(fn);
    if (cached !== undefined) return cached;
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) && this.looksLikeRouterSyntax(node)) {
        found = true;
        return;
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(fn, visit);
    this.routerSyntaxCache.set(fn, found);
    return found;
  }

  /**
   * 함수에 이름을 계산하는 멤버 호출(`app[method](path, handler)`)이 있는지 본다(결과 캐시). 흔한 모양(`table[key](a, b)`)이라
   * {@link hasRouterSyntax}와 섞지 않는다 — 섞으면 라우터와 무관한 함수까지 따라가 깊이·프레임 상한을 쓴다.
   *
   * @param fn 함수
   * @returns 있으면 true
   */
  private hasComputedRegistration(fn: ts.Node): boolean {
    const cached = this.computedRegistrationCache.get(fn);
    if (cached !== undefined) return cached;
    const visit = (node: ts.Node): boolean => (ts.isCallExpression(node) && node.arguments.length >= 2 && isComputedMember(node.expression)) || ts.forEachChild(node, visit) === true;
    const found = ts.forEachChild(fn, visit) === true;
    this.computedRegistrationCache.set(fn, found);
    return found;
  }

  /**
   * 호출이 라우터 문법처럼 보이는지 본다(멤버 이름 또는 생성 식).
   *
   * @param node 호출·new 식
   * @returns 그렇다면 true
   */
  private looksLikeRouterSyntax(node: ts.CallExpression | ts.NewExpression): boolean {
    const member = memberNameOf(node.expression);
    if (member !== undefined && this.memberNames.has(member)) return true;
    return this.adapters.some((adapter) => adapter.creation(node, this) !== undefined);
  }

  // --- 문장·식 걷기 ---

  /**
   * 문장 목록을 순서대로 걷는다. 언제나 빠져나가는 문장을 만나면 멈추고, 빠져나갈 수 있는 문장 뒤는 조건부로 걷는다.
   *
   * @param statements 문장 목록
   * @param frame 프레임
   * @param conditional 조건부인지
   * @returns 목록을 걸은 뒤의 제어 흐름
   */
  private walkStatements(statements: readonly ts.Statement[], frame: Frame, conditional: boolean): Completion {
    let state: Completion = 'continues';
    for (const statement of statements) {
      const completion = this.walkStatement(statement, frame, conditional || state === 'may-exit');
      // 조건 없는 return·throw·break·continue 뒤의 문장은 실행되지 않는다.
      if (completion === 'exits') return 'exits';
      if (completion === 'may-exit') state = 'may-exit';
    }
    return state;
  }

  /**
   * 문장 하나를 걷는다.
   *
   * @param statement 문장
   * @param frame 프레임
   * @param conditional 조건부인지
   * @returns 문장을 걸은 뒤의 제어 흐름
   */
  private walkStatement(statement: ts.Statement, frame: Frame, conditional: boolean): Completion {
    if (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return 'continues';
    if (ts.isBlock(statement)) return this.walkStatements(statement.statements, frame, conditional);
    if (ts.isIfStatement(statement)) {
      this.walkExpression(statement.expression, frame, conditional);
      const whenTrue = this.walkStatement(statement.thenStatement, frame, true);
      const whenFalse = statement.elseStatement === undefined ? 'continues' : this.walkStatement(statement.elseStatement, frame, true);
      return joinBranches(whenTrue, whenFalse);
    }
    if (ts.isTryStatement(statement)) return this.walkTry(statement, frame, conditional);
    if (ts.isIterationStatement(statement, false) || ts.isSwitchStatement(statement)) {
      const awaits = ts.isForOfStatement(statement) && statement.awaitModifier !== undefined;
      if (awaits) this.walkExpression(statement.expression, frame, conditional);
      if (awaits) suspend(frame);
      ts.forEachChild(statement, (child) => (awaits && child === statement.expression ? undefined : this.walkNode(child, frame, true)));
      // 본문은 실행되지 않을 수도 있다. break·continue는 이 문장 안에서 끝나고, return·throw·레이블 점프만 밖으로 나간다.
      return leavesEnclosingStatement(statement) ? 'may-exit' : 'continues';
    }
    if (ts.isLabeledStatement(statement)) return this.walkStatement(statement.statement, frame, conditional) === 'continues' ? 'continues' : 'may-exit';
    ts.forEachChild(statement, (child) => this.walkNode(child, frame, conditional));
    // `await using`은 블록을 나갈 때 기다린다. 그 자리를 따로 표시하지 않고 선언 뒤를 모두 지났을 수 있다고 본다.
    if (ts.isVariableStatement(statement) && (statement.declarationList.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) suspend(frame);
    return ts.isReturnStatement(statement) || ts.isThrowStatement(statement) || ts.isBreakStatement(statement) || ts.isContinueStatement(statement) ? 'exits' : 'continues';
  }

  /**
   * try 문을 걷는다. catch 블록은 조건부다. finally가 언제나 빠져나가면 문장 전체가 그렇다.
   *
   * @param statement try 문
   * @param frame 프레임
   * @param conditional 조건부인지
   * @returns 문장을 걸은 뒤의 제어 흐름
   */
  private walkTry(statement: ts.TryStatement, frame: Frame, conditional: boolean): Completion {
    const tried = this.walkStatements(statement.tryBlock.statements, frame, conditional);
    const caught = statement.catchClause === undefined ? undefined : this.walkStatements(statement.catchClause.block.statements, frame, true);
    const body = caught === undefined ? tried : joinBranches(tried, caught);
    if (statement.finallyBlock === undefined) return body;
    const final = this.walkStatements(statement.finallyBlock.statements, frame, conditional || body !== 'continues');
    return final === 'continues' ? body : final === 'exits' ? 'exits' : body === 'exits' ? 'exits' : 'may-exit';
  }

  /**
   * 문장·식 노드를 걷는다.
   *
   * @param node 노드
   * @param frame 프레임
   * @param conditional 조건부인지
   */
  private walkNode(node: ts.Node, frame: Frame, conditional: boolean): void {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (isStatementNode(node)) {
      this.walkStatement(node, frame, conditional);
      return;
    }
    if (ts.isExpression(node)) return this.walkExpression(node, frame, conditional);
    ts.forEachChild(node, (child) => this.walkNode(child, frame, conditional));
  }

  /**
   * 식을 평가 순서로 걷는다.
   *
   * @param node 식
   * @param frame 프레임
   * @param conditional 조건부인지
   */
  private walkExpression(node: ts.Expression, frame: Frame, conditional: boolean): void {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isConditionalExpression(node)) {
      this.walkExpression(node.condition, frame, conditional);
      this.walkExpression(node.whenTrue, frame, true);
      this.walkExpression(node.whenFalse, frame, true);
      return;
    }
    if (ts.isBinaryExpression(node) && isShortCircuit(node.operatorToken.kind)) {
      this.walkExpression(node.left, frame, conditional);
      this.walkExpression(node.right, frame, true);
      return;
    }
    if (ts.isCallExpression(node)) {
      this.walkExpression(node.expression, frame, conditional);
      for (const argument of node.arguments) this.walkExpression(argument, frame, conditional);
      this.visitCall(node, frame, conditional);
      return;
    }
    ts.forEachChild(node, (child) => this.walkNode(child, frame, conditional));
    if (ts.isAwaitExpression(node)) suspend(frame);
  }

  /**
   * 호출 하나를 처리한다: 라우터 멤버 호출이면 어댑터가 기록하고, 아니면 라우터 문법이 있는 프로젝트 함수를 따라 들어간다.
   *
   * @param call 호출 식
   * @param frame 프레임
   * @param conditional 조건부인지
   */
  private visitCall(call: ts.CallExpression, frame: Frame, conditional: boolean): void {
    const member = this.memberOf(call.expression, frame);
    if (member === undefined && isComputedMember(call.expression) && this.visitComputedMember(call, call.expression, frame, conditional)) return;
    if (member !== undefined && this.memberNames.has(member)) {
      const receivers = this.resolveTargets(receiverOf(call.expression)!, frame);
      // 수신자를 푸는 길에 값을 정하지 못한 속성이 있었으면(`const r = box.r`, `r = box.r`, `const { r } = box`), 아는 후보가
      // 있어도 그 후보의 경로만으로는 실제 라우터를 덮지 못한다. 예전에는 표시가 변수 하나를 건너면 사라져, 선언도 한계도 없이
      // 빠지거나 아는 후보(`/a/ping`)만 범위가 됐다(재검토 2차 H3).
      const unknownTarget = this.takeUnknownTarget(receiverOf(call.expression)!, frame);
      if (unknownTarget && (receivers.length > 0 || looksLikeRouteRegistration(call))) this.unfollowedWriteRouters.add(call);
      else if (receivers.length === 0 && looksLikeRouteRegistration(call) && this.hasUnfollowedWrite(receiverOf(call.expression)!, frame)) this.unfollowedWriteRouters.add(call);
      if (receivers.length > 0) {
        for (const receiver of receivers) this.adapterOf(receiver).record(receiver, member, call, this.site(call, frame, conditional || receiver.conditional === true), this);
        return;
      }
      if (looksLikeRouteRegistration(call) && this.isUnresolvedArgument(receiverOf(call.expression)!, frame)) this.unresolvedParameterRoutes.add(call);
      else if (looksLikeRegistration(call, member) && this.comesFromRouter(receiverOf(call.expression)!, frame)) this.unfollowedRegistrations.add(call);
      else this.noteUnboundParameterRoute(call, member, frame);
    }
    // `setup.call(null, app)`·`setup.apply(null, [app])`·`setup.bind(null, app)`은 프로젝트 함수에 라우터를 넘기지만 따라 걷지 않는다.
    const indirect = indirectCallee(call.expression);
    if (indirect !== undefined && this.functionOf(unwrap(indirect), frame, 0) !== undefined) {
      if (this.passesRouter(call, frame)) this.unfollowedRouterCalls.add(call);
      return;
    }
    const fn = this.functionOf(unwrap(call.expression), frame, 0);
    if (fn !== undefined && this.entersCall(fn.node, call, frame)) {
      this.interpretCall(fn.node, fn.frame, call, frame, conditional);
      return;
    }
    // 수신자를 풀지 못한 라우터 API 호출(`app.use(router.routes())`)은 걷지 않은 프로젝트 함수가 아니라 다른 공백이라 여기서 세지 않는다
    // (같은 이름의 프로젝트 메서드로 풀리면 센다).
    const routerApi = fn === undefined && member !== undefined && this.memberNames.has(member);
    if (!routerApi && (fn !== undefined || !this.isExternalCallee(call.expression)) && this.passesRouter(call, frame)) this.unfollowedRouterCalls.add(call);
  }

  /**
   * 멤버 호출 대상의 이름이다. 계산된 키(`app[method]`)는 이 프레임에서 확정한 문자열일 때만 이름이다.
   *
   * @param callee 호출 대상 식
   * @param frame 프레임
   * @returns 이름 또는 undefined
   */
  private memberOf(callee: ts.Expression, frame: Frame): string | undefined {
    if (!isComputedMember(callee)) return memberNameOf(callee);
    const key = this.resolvePath(callee.argumentExpression, frame);
    return key.kind === 'literal' ? key.text : undefined;
  }

  /**
   * 이름을 정하지 못한 멤버로 라우트를 등록하는 호출(`['get', 'post'].forEach((m) => app[m]('/x', h))`)을 처리한다. 어떤 method인지,
   * 등록인지조차 모르므로 사실 대신 그 경로 아래를 미확정으로 알린다. 예전에는 이름이 없으면 수신자를 보지 않아 사실도 한계도 없이
   * 빠졌다(리뷰 M-1). 수신자 후보를 다 풀지 못했으면 아는 후보의 경로만으로는 실제 등록을 덮지 못하므로 이름 있는 멤버와 같이 범위 없는
   * 한계도 남긴다.
   *
   * @param call 호출 식
   * @param callee 계산된 멤버 접근
   * @param frame 프레임
   * @param conditional 조건부인지
   * @returns 라우터에 대한 등록 모양의 호출이면 true
   */
  private visitComputedMember(call: ts.CallExpression, callee: ts.ElementAccessExpression, frame: Frame, conditional: boolean): boolean {
    const receivers = this.resolveTargets(callee.expression, frame);
    const unknownTarget = this.takeUnknownTarget(callee.expression, frame);
    if (receivers.length === 0) {
      if (!looksLikeRouteRegistration(call)) return false;
      if (unknownTarget || this.hasUnfollowedWrite(callee.expression, frame)) this.unfollowedWriteRouters.add(call);
      else if (this.isUnresolvedArgument(callee.expression, frame)) this.unresolvedParameterRoutes.add(call);
      else if (this.comesFromRouter(callee.expression, frame)) this.unfollowedRegistrations.add(call);
      else {
        this.noteUnboundParameterRoute(call, '', frame);
        return false;
      }
      return true;
    }
    let registers = false;
    for (const receiver of receivers) {
      for (const prefix of this.computedPaths(receiver, call, frame)) {
        registers = true;
        const target: RouterTarget = receiver.routePath === undefined ? receiver : { instance: receiver.instance, basePaths: receiver.basePaths };
        this.emit({ kind: 'provided', target, prefix, methods: undefined, prefixKind: 'route-coverage', description: 'a route whose method name is computed (router[method](path, handler))', site: this.site(call, frame, conditional || receiver.conditional === true) });
      }
    }
    if (registers && unknownTarget) this.unfollowedWriteRouters.add(call);
    return registers;
  }

  /**
   * 이름을 모르는 멤버 호출이 등록하는 경로다. 경로일 수 없는 첫 인자(이벤트 이름, 함수)면 등록이 아니다.
   *
   * @param receiver 라우터 대상
   * @param call 호출 식
   * @param frame 프레임
   * @returns 경로 인자(등록 모양이 아니면 빈 목록)
   */
  private computedPaths(receiver: RouterTarget, call: ts.CallExpression, frame: Frame): readonly PathArgument[] {
    if (receiver.routePath !== undefined) return call.arguments.length === 0 ? [] : [receiver.routePath];
    const koa = receiver.instance.framework === 'koa';
    if (call.arguments.length < 2 || (koa && receiver.instance.kind === 'app')) return [];
    // `router[method]('name', '/path', h)`: @koa/router는 첫 인자로 이름을 받을 수 있다.
    const named = koa && call.arguments.length >= 3 && this.isPathArgument(call.arguments[1]!, frame);
    const argument = call.arguments[named ? 1 : 0]!;
    if (!this.isPathArgument(argument, frame, true)) return [];
    return this.resolvePaths(argument, frame).filter(({ value }) => value.kind === 'unknown' || /^(?:$|[/*])/u.test(value.kind === 'literal' ? value.text : value.head));
  }

  /**
   * 라우터로 풀지 못한 수신자가 그래도 라우터에서 온 값인지 본다: 라우터에 어댑터가 모르는 메서드를 부른 결과
   * (`app.custom().get('/x', h)`), 걷지 않은 콜백이 참조하는 바깥 함수의 지역 라우터, 라우터를 돌려주지만 어느 것인지 풀지 못한 프로젝트
   * 함수·getter, 라우터를 담은 배열·객체의 원소, 생성자가 라우터를 넣은 필드다. 라우터가 아닌 값을 돌려준다고 아는 메서드(`listen`,
   * `inject` 등)는 제외한다. 예전에는 수신자가 라우터임을 풀고도 이 정보를 버려 그 뒤의 등록이 모두 사실도 한계도 없이 사라졌다(리뷰 H-1).
   *
   * @param receiver 수신자 식
   * @param frame 프레임
   * @param followed 이미 따라간 깊이
   * @returns 그렇다면 true
   */
  private comesFromRouter(receiver: ts.Expression, frame: Frame, followed = 0): boolean {
    let current = { expression: unwrap(receiver), frame };
    for (let depth = followed; depth < MAX_CALL_DEPTH; depth++) {
      const { expression: node } = current;
      if (ts.isCallExpression(node)) {
        const base = receiverOf(node.expression);
        const member = this.memberOf(node.expression, current.frame);
        const receivers = base === undefined ? [] : this.resolveTargets(base, current.frame);
        if (receivers.length > 0) return member === undefined || (!this.memberNames.has(member) && !NON_ROUTER_RESULTS.has(member));
        if (this.returnsRouter(this.functionOf(unwrap(node.expression), current.frame, 0), node, current.frame, depth)) return true;
        if (base === undefined || (member !== undefined && NON_ROUTER_RESULTS.has(member))) return false;
        current = { expression: unwrap(base), frame: current.frame };
        continue;
      }
      if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
      const reference = referencedExpression(this, node, current.frame);
      if (reference === undefined) return ts.isIdentifier(node) ? this.isLocalRouter(node) : this.isRouterMember(node, current.frame, depth);
      current = { expression: unwrap(reference.expression), frame: reference.frame };
    }
    return false;
  }

  /**
   * 함수의 return 식 중 라우터이거나 라우터에서 온 값이 있는지 본다.
   *
   * @param fn 함수(찾지 못했으면 undefined)
   * @param use 호출 식이나 속성 접근
   * @param frame 읽는 프레임
   * @param depth 따라간 깊이
   * @returns 있으면 true
   */
  private returnsRouter(fn: { readonly node: ts.SignatureDeclaration; readonly frame: Frame } | undefined, use: ts.Expression, frame: Frame, depth: number): boolean {
    const passive = fn === undefined ? undefined : this.passiveFrame(fn.node, fn.frame, use, frame);
    if (passive === undefined) return false;
    return returnStatements(fn!.node).some((expression) => expression !== undefined && (this.resolveTargets(expression, passive).length > 0 || this.comesFromRouter(expression, passive, depth + 1)));
  }

  /**
   * 값을 풀지 못한 속성 접근이 라우터일 수 있는지 본다: getter, 생성자·메서드가 `this.app = express()`로 채운 필드, 라우터를 담은
   * 배열·객체의 원소(`routers[0]`)다.
   *
   * @param node 속성 접근
   * @param frame 프레임
   * @param depth 따라간 깊이
   * @returns 그렇다면 true
   */
  private isRouterMember(node: ts.PropertyAccessExpression | ts.ElementAccessExpression, frame: Frame, depth: number): boolean {
    const declaration = memberNameOf(node) === undefined ? undefined : symbolAt(this.checker, ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression)?.valueDeclaration;
    if (declaration !== undefined && this.isProjectNode(declaration)) {
      if (ts.isGetAccessorDeclaration(declaration)) return this.returnsRouter({ node: declaration, frame: this.moduleFrame(declaration.getSourceFile()) }, node, frame, depth);
      if (fieldAssignments(declaration).some((value) => this.isCreation(value))) return true;
    }
    return this.resolveTargets(node.expression, frame).length === 0 && this.mayCarryRouter(node.expression, frame, 0);
  }

  /**
   * 식이 라우터 생성 식인지 본다.
   *
   * @param expression 식
   * @returns 그렇다면 true
   */
  private isCreation(expression: ts.Expression): boolean {
    const value = unwrap(expression);
    return (ts.isCallExpression(value) || ts.isNewExpression(value)) && this.adapters.some((adapter) => adapter.creation(value, this) !== undefined);
  }

  /**
   * 묶인 인자가 없는 매개변수(`module.exports = function (app) { app.get('/users', h); }`)에 핸들러를 등록하는 호출을 적어 둔다. 그
   * 함수를 끝내 인자를 묶어 들어가지 못하면 등록이 통째로 빠지므로 한계로 센다. 라우터 타입이 붙은 매개변수는 이미 base 사실로 나온다.
   *
   * @param call 호출 식
   * @param member 멤버 이름
   * @param frame 프레임
   */
  private noteUnboundParameterRoute(call: ts.CallExpression, member: string, frame: Frame): void {
    if (frame.functionNode === undefined || this.isUnreferencedFunction(frame.functionNode, call.getSourceFile()) || !this.registersHandler(call, member, frame)) return;
    if (this.isUnboundParameter(receiverOf(call.expression)!, frame)) this.unboundParameterRoutes.set(call, frame.functionNode);
  }

  /**
   * 호출이 경로에 핸들러·라우터를 붙이는 모양인지 본다. 수신자의 타입을 모르는 자리에 쓰므로 {@link looksLikeRouteRegistration}보다
   * 좁다: `cache.put('/x', value)`·`axios.get('/x', options)`를 세지 않게 함수나 라우터인 인자가 있어야 한다.
   *
   * @param call 호출 식
   * @param member 멤버 이름
   * @param frame 프레임
   * @returns 등록 모양이면 true
   */
  private registersHandler(call: ts.CallExpression, member: string, frame: Frame): boolean {
    if (looksLikeRouteRegistration(call)) return call.arguments.slice(1).some((argument) => this.isHandlerLike(argument, frame, 0));
    if (['use', 'route', 'register'].includes(member)) return call.arguments.some((argument) => this.resolveTargets(argument, frame).length > 0);
    // `app.route('/x').get(h)`
    const base = unwrap(receiverOf(call.expression)!);
    return ts.isCallExpression(base) && memberNameOf(base.expression) === 'route' && base.arguments.length === 1 && call.arguments.some((argument) => this.isHandlerLike(argument, frame, 0));
  }

  /**
   * 인자가 핸들러(함수, 함수를 감싼 호출, 그 배열)나 라우터인지 본다.
   *
   * @param expression 인자
   * @param frame 프레임
   * @param depth 들어간 깊이
   * @returns 그렇다면 true
   */
  private isHandlerLike(expression: ts.Expression, frame: Frame, depth: number): boolean {
    if (depth > MAX_CARRIER_DEPTH) return false;
    const node = unwrap(expression);
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return true;
    if (ts.isArrayLiteralExpression(node)) return node.elements.some((element) => this.isHandlerLike(element, frame, depth + 1));
    if (ts.isCallExpression(node) && node.arguments.some((argument) => this.isHandlerLike(argument, frame, depth + 1))) return true;
    if (this.functionOf(node, frame, 0) !== undefined && !ts.isCallExpression(node)) return true;
    return this.resolveTargets(node, frame).length > 0 || this.checker.getTypeAtLocation(node).getCallSignatures().length > 0;
  }

  /**
   * 수신자의 뿌리가 이 프레임 어디에서도 묶지 않은 매개변수인지 본다. 체인(`app.route('/x').get(h)`), 매개변수를 담은 변수, 생성자
   * 매개변수를 넣은 필드(`this.app = app`)를 따라간다.
   *
   * @param receiver 수신자 식
   * @param frame 프레임
   * @returns 그렇다면 true
   */
  private isUnboundParameter(receiver: ts.Expression, frame: Frame): boolean {
    let current = { expression: unwrap(receiver), frame };
    for (let depth = 0; depth < MAX_CALL_DEPTH; depth++) {
      const { expression: node } = current;
      if (ts.isCallExpression(node)) {
        const base = receiverOf(node.expression);
        if (base === undefined) return false;
        current = { expression: unwrap(base), frame: current.frame };
        continue;
      }
      if (!ts.isIdentifier(node) && !ts.isPropertyAccessExpression(node)) return false;
      const reference = referencedExpression(this, node, current.frame);
      if (reference === undefined) return this.isParameterValue(node, current.frame);
      current = { expression: unwrap(reference.expression), frame: reference.frame };
    }
    return false;
  }

  /**
   * 값을 풀지 못한 이름·필드가 매개변수의 값인지 본다. 패키지가 선언한 타입이 붙은 매개변수(`client: AxiosInstance`)는 라우터가 아니라고
   * 본다(라우터 타입이면 어댑터가 이미 읽었다).
   *
   * @param node 식별자나 속성 접근
   * @param frame 프레임
   * @returns 그렇다면 true
   */
  private isParameterValue(node: ts.Identifier | ts.PropertyAccessExpression, frame: Frame): boolean {
    const symbol = ts.isIdentifier(node) ? valueSymbolAt(this.checker, node) : symbolAt(this.checker, node.name);
    const declaration = symbol?.valueDeclaration;
    if (symbol === undefined || declaration === undefined || !this.isProjectNode(declaration)) return false;
    if (ts.isPropertyAccessExpression(node) && !ts.isParameter(declaration)) {
      return fieldAssignments(declaration).some((value) => {
        const source = unwrap(value);
        return ts.isIdentifier(source) && this.isParameterValue(source, frame);
      });
    }
    let owner: ts.Node = declaration;
    while (ts.isBindingElement(owner)) owner = owner.parent.parent;
    if (!ts.isParameter(owner) || findBinding(frame, symbol)?.expression !== undefined) return false;
    const type = this.checker.getTypeAtLocation(node);
    const declarations = (type.aliasSymbol ?? type.symbol)?.declarations ?? [];
    return declarations.length === 0 || declarations.some((entry) => this.isProjectNode(entry));
  }

  /**
   * 식별자가 라우터 생성 식으로 초기화한 변수인지 본다(프레임을 찾지 못해 값으로 풀지 못한 경우에 쓴다).
   *
   * @param node 식별자
   * @returns 그렇다면 true
   */
  private isLocalRouter(node: ts.Identifier): boolean {
    const declaration = valueSymbolAt(this.checker, node)?.valueDeclaration;
    return declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined && this.isCreation(declaration.initializer);
  }

  /**
   * 방금 푼 식의 대상에 값을 정하지 못한 속성이 섞였는지 캐시에서 읽는다.
   *
   * @param expression 방금 `resolveTargets`로 푼 식
   * @param frame 프레임
   * @returns 섞였으면 true
   */
  private takeUnknownTarget(expression: ts.Expression, frame: Frame): boolean {
    return this.unknownTargetCache.get(unwrap(expression))?.has(frame.id) === true;
  }

  /**
   * 수신자의 값이 따라가지 못하는 쓰기로 정해질 수 있는지 본다: 구조 분해·반복문 대상·복합 대입으로 쓰는 변수
   * (`let r; [r] = [b]`), 또는 바뀔 수 있는 객체 속성(`alias.r = b` 뒤의 `box.r`).
   *
   * @param receiver 수신자 식
   * @param frame 프레임
   * @returns 그렇다면 true
   */
  private hasUnfollowedWrite(receiver: ts.Expression, frame: Frame): boolean {
    const node = unwrap(receiver);
    if (ts.isIdentifier(node)) {
      const symbol = valueSymbolAt(this.checker, node);
      return symbol !== undefined && this.writes.writes(symbol)?.plain === false;
    }
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
    const name = memberNameOf(node);
    if (name === undefined) return false;
    const lookup = lookupProperty(this, node.expression, name, frame);
    return lookup.kind === 'unknown' && lookup.settled === true;
  }

  /**
   * 수신자가 지금 프레임에서 인자에 묶였지만 그 인자를 라우터로 풀지 못한 매개변수인지 본다(`helper(registry.get('a'))`의 `r`).
   *
   * @param receiver 수신자 식
   * @param frame 프레임
   * @returns 그렇다면 true
   */
  private isUnresolvedArgument(receiver: ts.Expression, frame: Frame): boolean {
    const node = unwrap(receiver);
    const symbol = ts.isIdentifier(node) ? valueSymbolAt(this.checker, node) : undefined;
    const binding = symbol === undefined ? undefined : findBinding(frame, symbol);
    return binding !== undefined && binding.expression !== undefined;
  }

  /**
   * 축약 속성(`{ app }`)의 값이 라우터로 풀리는지 본다. 축약 속성 이름의 심볼은 속성이라 값 심볼(같은 이름의 변수·매개변수)로 푼다.
   *
   * @param property 축약 속성
   * @param frame 프레임
   * @returns 라우터면 true
   */
  private shorthandCarriesRouter(property: ts.ShorthandPropertyAssignment, frame: Frame): boolean {
    const value = this.checker.getShorthandAssignmentValueSymbol(property);
    return value !== undefined && this.symbolTargets(value, frame, property.name).length > 0;
  }

  /**
   * 호출 대상이 패키지·표준 라이브러리 함수인지 본다: 패키지에서 가져온 바인딩이거나, 별칭을 따라간 심볼의 선언이 모두 프로젝트 밖(의존성·
   * lib 선언)에 있다. 그런 함수에 라우터를 넘기는 것(`cors(app)`, `console.log(app)`)은 프로젝트 등록을 숨기지 않는다고 보아 세지 않는다.
   * 풀지 못한 프로젝트 쪽 대상(매개변수로 받은 함수, `import x = require()` 객체의 메서드, 계산된 대상)은 세는 쪽에 둔다.
   *
   * @param callee 호출 대상 식
   * @returns 패키지·lib 함수면 true
   */
  private isExternalCallee(callee: ts.Expression): boolean {
    if (packageBindingOf(this.checker, callee) !== undefined) return true;
    const node = unwrap(callee);
    const name = ts.isIdentifier(node) ? node : ts.isPropertyAccessExpression(node) ? node.name : undefined;
    const symbol = name === undefined ? undefined : symbolAt(this.checker, name);
    const declarations = symbol === undefined ? [] : resolveAlias(this.checker, symbol).declarations ?? [];
    if (declarations.length > 0 && declarations.every((declaration) => !this.isProjectNode(declaration))) return true;
    // `new Promise((resolve) => { app.listen(0, () => resolve(app)); })`의 `resolve`는 프로젝트의 매개변수지만 lib가 준 함수다.
    if (declarations.length !== 1 || !ts.isParameter(declarations[0]!)) return false;
    const signatures = this.checker.getTypeAtLocation(node).getCallSignatures();
    return signatures.length > 0 && signatures.every(({ declaration }) => declaration !== undefined && !this.isProjectNode(declaration));
  }

  /**
   * 호출 인자 중 라우터 대상으로 풀리는 것이 있는지 본다. 본문에 라우터 문법이 없거나 풀지 못한 프로젝트 쪽 함수는 걷지 않으므로, 라우터를
   * 받아 다른 도우미에 넘기기만 하는 함수(`mount(app)` → `inner(app)` → `app.register(…)`) 아래 등록은 빠질 수 있다 — 그런 호출을 세어
   * 조용히 빠지지 않게 한다. 그 함수를 따라 걷지 않는 것은 걷기가 조건부 `return` 뒤·`?:` 수신자·제너레이터 본문을 무조건 실행으로 보아, 실제로 등록되지
   * 않는 경로를 사실로 내게 되기 때문이다(실제 fastify 실행으로 확인).
   *
   * @param call 호출 식
   * @param frame 프레임
   * @returns 라우터를 넘기면 true
   */
  private passesRouter(call: ts.CallExpression, frame: Frame): boolean {
    return call.arguments.some((argument) => this.mayCarryRouter(argument, frame, 0));
  }

  /**
   * 식이 라우터 대상이거나 라우터를 담을 수 있는지 본다: 그 자체가 라우터로 풀리거나, `||`·`??`·`&&`·쉼표의 피연산자, `?:`의 갈래, 배열
   * 원소, 객체 리터럴 속성 값(축약·전개 포함), 펼친 인자, 그런 리터럴을 담은 변수(`const config = { app }`)가 그렇다(깊이 4까지).
   * 세기에만 쓰므로 넓게 본다.
   *
   * @param expression 식
   * @param frame 프레임
   * @param depth 들어간 깊이
   * @returns 담을 수 있으면 true
   */
  private mayCarryRouter(expression: ts.Expression, frame: Frame, depth: number): boolean {
    if (depth > MAX_CARRIER_DEPTH) return false;
    const node = unwrap(expression);
    const inner = (child: ts.Expression): boolean => this.mayCarryRouter(child, frame, depth + 1);
    if (ts.isSpreadElement(node)) return inner(node.expression);
    if (ts.isBinaryExpression(node) && (isShortCircuit(node.operatorToken.kind) || node.operatorToken.kind === ts.SyntaxKind.CommaToken)) return inner(node.left) || inner(node.right);
    if (ts.isConditionalExpression(node)) return inner(node.whenTrue) || inner(node.whenFalse);
    if (ts.isArrayLiteralExpression(node)) return node.elements.some(inner);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) => (ts.isPropertyAssignment(property) ? inner(property.initializer)
        : ts.isShorthandPropertyAssignment(property) ? this.shorthandCarriesRouter(property, frame) : ts.isSpreadAssignment(property) && inner(property.expression)));
    }
    if (this.resolveTargets(node, frame).length > 0) return true;
    if (!ts.isIdentifier(node)) return false;
    const reference = referencedExpression(this, node, frame);
    const value = reference === undefined ? undefined : unwrap(reference.expression);
    return value !== undefined && (ts.isObjectLiteralExpression(value) || ts.isArrayLiteralExpression(value)) && this.mayCarryRouter(value, reference!.frame, depth + 1);
  }

  /**
   * 호출의 사건 위치를 만든다. 호출은 수신자 체인과 인자를 모두 평가한 **뒤** 실행되므로 호출 식의 끝 위치를 쓴다
   * (`app.get().post()`의 안쪽 호출이 먼저 끝나고, `app.route('/x', createSub())`의 팩토리 안 등록이 mount보다 앞선다).
   *
   * @param call 호출 식
   * @param frame 프레임
   * @param conditional 조건부인지
   * @returns 사건 위치
   */
  private site(call: ts.CallExpression, frame: Frame, conditional: boolean): EventSite {
    return { frame, position: [...frame.timeline, call.getEnd()], conditional: conditional || frame.conditional, node: call, suspendedIn: suspendedBoundary(frame.boundary), awaits: frame.awaits.count };
  }
}

/**
 * 프레임이 `await`를 지났음을 적는다. 조건부 `await`도 지났을 수 있으므로 적는다.
 *
 * @param frame 프레임
 */
function suspend(frame: Frame): void {
  frame.awaits.count += 1;
  if (frame.boundary !== undefined) frame.boundary.suspended = true;
}

/**
 * 지금 자리를 감싼 경계 중 `await`를 지난 가장 안쪽 경계다.
 *
 * @param boundary 프레임의 경계
 * @returns 경계 또는 undefined(모두 호출자와 같은 틱이다)
 */
function suspendedBoundary(boundary: AsyncBoundary | undefined): AsyncBoundary | undefined {
  let current = boundary;
  while (current !== undefined && !current.suspended) current = current.outer;
  return current;
}

/**
 * 함수가 `async`인지 본다.
 *
 * @param fn 함수
 * @returns async면 true
 */
function isAsyncFunction(fn: ts.SignatureDeclaration): boolean {
  return ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true;
}

/**
 * 호출 결과를 그 자리에서 기다리는지 본다(`await boot()`, `await boot().catch(log)`).
 *
 * @param call 호출 노드
 * @returns 기다리면 true
 */
function isAwaited(call: ts.Node): boolean {
  let node = call;
  for (;;) {
    const { parent } = node;
    if (ts.isAwaitExpression(parent)) return true;
    const chained = ts.isPropertyAccessExpression(parent) && ['then', 'catch', 'finally'].includes(parent.name.text) && ts.isCallExpression(parent.parent) && parent.parent.expression === parent;
    if (chained) node = parent.parent;
    else if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent)) node = parent;
    else return false;
  }
}

/**
 * 이름을 계산하는 멤버 접근(`app[method]`)인지 본다. 문자열 리터럴 키는 점 접근과 같다.
 *
 * @param callee 호출 대상 식
 * @returns 그렇다면 true
 */
function isComputedMember(callee: ts.Expression): callee is ts.ElementAccessExpression {
  return ts.isElementAccessExpression(callee) && !ts.isStringLiteralLike(callee.argumentExpression);
}

/**
 * 어댑터가 아는 멤버 호출이 등록 모양인지 본다. 라우터에서 온 값에만 쓰므로 {@link looksLikeRouteRegistration}보다 넓다: 경로를 둘째로
 * 받는 호출(Hono `on`, Koa 이름 있는 라우트)과 `use`·`route`·`register`도 센다.
 *
 * @param call 호출 식
 * @param member 멤버 이름
 * @returns 등록 모양이면 true
 */
function looksLikeRegistration(call: ts.CallExpression, member: string): boolean {
  if (looksLikeRouteRegistration(call)) return true;
  if (['use', 'route', 'register'].includes(member)) return call.arguments.length > 0;
  const second = call.arguments.length < 3 ? undefined : unwrap(call.arguments[1]!);
  return second !== undefined && ts.isStringLiteralLike(second) && second.text.startsWith('/');
}

/**
 * 호출이 경로와 핸들러를 등록하는 모양인지 본다: 첫 인자가 `/`로 시작하는 문자열·템플릿이고 인자가 둘 이상이다. 같은 이름의
 * 다른 메서드(`map.get(key)`, `cache.delete(key)`)를 등록으로 세지 않기 위한 좁은 판정이다.
 *
 * @param call 호출 식
 * @returns 등록 모양이면 true
 */
function looksLikeRouteRegistration(call: ts.CallExpression): boolean {
  const first = call.arguments[0] === undefined ? undefined : unwrap(call.arguments[0]);
  if (first === undefined || call.arguments.length < 2) return false;
  const head = ts.isStringLiteralLike(first) ? first.text : ts.isTemplateExpression(first) ? first.head.text : undefined;
  return head !== undefined && head.startsWith('/');
}

/**
 * `f.call(…)`·`f.apply(…)`·`f.bind(…)`의 `f`다.
 *
 * @param callee 호출 대상 식
 * @returns 간접 호출의 함수 식 또는 undefined
 */
function indirectCallee(callee: ts.Expression): ts.Expression | undefined {
  const node = unwrap(callee);
  return ts.isPropertyAccessExpression(node) && ['call', 'apply', 'bind'].includes(node.name.text) ? node.expression : undefined;
}

/**
 * 후보 가운데 라우터로 푼 것과 풀지 못한 것이 섞였는지 본다. 라우터가 아님이 보이는 후보는 풀지 못한 것으로 세지 않는다.
 *
 * @param checker TypeChecker
 * @param candidates 후보 식과 그 대상
 * @returns 섞였으면 true
 */
function hasUnreadCandidate(checker: ts.TypeChecker, candidates: readonly { readonly expression: ts.Expression; readonly targets: readonly RouterTarget[] }[]): boolean {
  if (candidates.every((candidate) => candidate.targets.length === 0)) return false;
  return candidates.some((candidate) => candidate.targets.length === 0 && !isPlainlyNotRouter(checker, candidate.expression));
}

/**
 * 식의 값이 라우터가 아님이 구문으로 보이는지 본다: `null`·`undefined`·`void 0`, 문자열·숫자·불리언 리터럴, 객체·배열 리터럴,
 * 함수·클래스 식이다. 이런 값은 "풀지 못한 라우터 후보"가 아니다(`flag ? router : undefined`). `undefined`는 전역 값일 때만
 * 그렇다: `const undefined = routers[0]`처럼 같은 이름으로 선언한 변수는 풀지 못한 후보다.
 *
 * @param checker TypeChecker
 * @param expression 식
 * @returns 라우터가 아니면 true
 */
function isPlainlyNotRouter(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  const node = unwrap(expression);
  if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword) return true;
  if (ts.isIdentifier(node)) return node.text === 'undefined' && (symbolAt(checker, node)?.declarations ?? []).length === 0;
  return ts.isVoidExpression(node) || ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || ts.isNumericLiteral(node)
    || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isClassExpression(node);
}

/**
 * 함수가 돌려주는 식을 모은다(화살표 식 본문 포함, 중첩 함수 제외).
 *
 * @param fn 함수
 * @returns return마다의 식(식 없는 return은 undefined)
 */
function returnStatements(fn: ts.SignatureDeclaration): readonly (ts.Expression | undefined)[] {
  const { body } = fn as { body?: ts.Node };
  if (body === undefined) return [];
  if (!ts.isBlock(body)) return [body as ts.Expression];
  const found: (ts.Expression | undefined)[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) found.push(node.expression);
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

/**
 * 클래스 안에서 필드에 넣는 값(`this.app = …`의 우변)을 모은다.
 *
 * @param declaration 필드 선언
 * @returns 값 식 목록(클래스 필드가 아니면 빈 목록)
 */
function fieldAssignments(declaration: ts.Declaration): readonly ts.Expression[] {
  if (!ts.isPropertyDeclaration(declaration) && !ts.isBinaryExpression(declaration) && !ts.isPropertyAccessExpression(declaration)) return [];
  let owner: ts.Node = declaration;
  while (!ts.isClassLike(owner)) {
    if (ts.isSourceFile(owner)) return [];
    owner = owner.parent;
  }
  const target = ts.isPropertyDeclaration(declaration) ? declaration.name : ts.isBinaryExpression(declaration) ? declaration.left : declaration;
  const name = ts.isPropertyAccessExpression(target) ? target.name.text : ts.isIdentifier(target) || ts.isPrivateIdentifier(target) ? target.text : undefined;
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isClassLike(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)
      && node.left.expression.kind === ts.SyntaxKind.ThisKeyword && node.left.name.text === name) found.push(node.right);
    ts.forEachChild(node, visit);
  };
  if (name !== undefined) ts.forEachChild(owner, visit);
  return found;
}

/**
 * 인자가 라우터를 가리킬 수 있는 이름인지 구문만 본다: 변수, `this`의 필드, 그것을 담은 리터럴·전개다.
 *
 * @param argument 인자
 * @returns 그렇다면 true
 */
function mayNameRouter(argument: ts.Expression): boolean {
  const node = unwrap(argument);
  if (ts.isSpreadElement(node)) return mayNameRouter(node.expression);
  return ts.isIdentifier(node) || ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node)
    || (ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword);
}

/**
 * 대상 목록을 조건부 후보로 표시한다.
 *
 * @param targets 대상 목록
 * @returns 조건부로 표시한 대상 목록
 */
function conditionalTargets(targets: readonly RouterTarget[]): readonly RouterTarget[] {
  return targets.map((target) => (target.conditional === true ? target : { ...target, conditional: true as const }));
}

/**
 * 두 갈래(if의 then·else, try와 catch)를 걸은 결과를 합친다: 둘 다 언제나 빠져나가야 문장도 그렇다.
 *
 * @param left 한 갈래
 * @param right 다른 갈래
 * @returns 합친 제어 흐름
 */
function joinBranches(left: Completion, right: Completion): Completion {
  if (left === 'exits' && right === 'exits') return 'exits';
  return left === 'continues' && right === 'continues' ? 'continues' : 'may-exit';
}

/**
 * 반복문·switch 안에 그 문장 밖으로 나가는 점프(return·throw·레이블 달린 break/continue)가 있는지 본다. 중첩 함수는 보지 않는다.
 *
 * @param statement 반복문·switch
 * @returns 있으면 true
 */
function leavesEnclosingStatement(statement: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node) || ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label !== undefined)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(statement, visit);
  return found;
}

/**
 * 함수가 조건 아래(if·switch·반복문·catch·`?:`·단락 평가의 오른쪽)에서 정의됐는지 본다. 감싼 함수 경계까지만 본다.
 *
 * @param fn 함수
 * @returns 조건 아래면 true
 */
function isDefinedUnderCondition(fn: ts.Node): boolean {
  for (let child: ts.Node = fn, parent = fn.parent; parent !== undefined && !ts.isSourceFile(parent) && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.expression !== child) return true;
    if (ts.isConditionalExpression(parent) && parent.condition !== child) return true;
    if (ts.isBinaryExpression(parent) && isShortCircuit(parent.operatorToken.kind) && parent.right === child) return true;
    if (ts.isIterationStatement(parent, false) || ts.isCaseClause(parent) || ts.isDefaultClause(parent) || ts.isCatchClause(parent)) return true;
  }
  return false;
}

/**
 * 객체 구조 분해 원소가 읽는 속성 이름이다(`{ app }` → `app`, `{ server: app }` → `server`). 계산된 이름은 undefined다.
 *
 * @param element 구조 분해 원소
 * @returns 속성 이름 또는 undefined
 */
function bindingKey(element: ts.BindingElement): string | undefined {
  const name = element.propertyName ?? element.name;
  return ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : undefined;
}

/**
 * 식의 타입이 문자열 계열(문자열, 문자열 리터럴·템플릿 리터럴 타입, 그 합집합과 undefined)인지 본다.
 *
 * @param checker TypeChecker
 * @param node 식
 * @returns 문자열 계열이면 true
 */
function isStringTyped(checker: ts.TypeChecker, node: ts.Expression): boolean {
  let type: ts.Type;
  try {
    type = checker.getTypeAtLocation(node);
  } catch {
    // 타입을 계산하지 못하면 경로로 보지 않는다(미들웨어로 세면 요청을 넘긴다고 볼 뿐이다).
    return false;
  }
  const parts = type.isUnion() ? type.types : [type];
  const meaningful = parts.filter((part) => (part.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null)) === 0);
  return meaningful.length > 0 && meaningful.every((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
}

/**
 * CommonJS 내보내기 대입(`module.exports = x`, `module.exports.name = x`, `exports.name = x`)을 읽는다.
 *
 * @param statement 문장
 * @returns 내보낸 이름(`default`는 `module.exports` 전체)과 값, 아니면 undefined
 */
function commonJsAssignment(statement: ts.Statement): { name: string; value: ts.Expression } | undefined {
  if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) return undefined;
  const { left, operatorToken, right } = statement.expression;
  if (operatorToken.kind !== ts.SyntaxKind.EqualsToken || !ts.isPropertyAccessExpression(left)) return undefined;
  if (isModuleExports(left)) return { name: 'default', value: right };
  if (isModuleExports(left.expression) || (ts.isIdentifier(left.expression) && left.expression.text === 'exports')) return { name: left.name.text, value: right };
  return undefined;
}

/**
 * 식이 `module.exports`인지 본다.
 *
 * @param node 식
 * @returns 그렇다면 true
 */
function isModuleExports(node: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'module' && node.name.text === 'exports';
}

/**
 * 호출 대상 식의 멤버 이름이다(`a.get` → `get`, `a['get']` → `get`).
 *
 * @param callee 호출 대상 식
 * @returns 이름 또는 undefined
 */
export function memberNameOf(callee: ts.Expression): string | undefined {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) return callee.argumentExpression.text;
  return undefined;
}

/**
 * 멤버 호출 대상 식의 수신자 식이다.
 *
 * @param callee 호출 대상 식
 * @returns 수신자 또는 undefined
 */
export function receiverOf(callee: ts.Expression): ts.Expression | undefined {
  return ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? callee.expression : undefined;
}

/**
 * 단락 평가 연산자(`&&`·`||`·`??`와 그 대입형)인지 본다.
 *
 * @param kind 연산자
 * @returns 그렇다면 true
 */
function isShortCircuit(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken
    || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken;
}

/**
 * 노드가 문장인지 본다.
 *
 * @param node 노드
 * @returns 문장이면 true
 */
function isStatementNode(node: ts.Node): node is ts.Statement {
  return ts.isBlock(node) || ts.isVariableStatement(node) || ts.isExpressionStatement(node) || ts.isIfStatement(node)
    || ts.isIterationStatement(node, false) || ts.isReturnStatement(node) || ts.isSwitchStatement(node) || ts.isTryStatement(node)
    || ts.isLabeledStatement(node) || ts.isThrowStatement(node);
}

/**
 * 독립 프레임으로 걸을 수 있는 함수 선언인지 본다(본문 있는 함수·메서드·화살표·함수 식).
 *
 * @param node 노드
 * @returns 그렇다면 true
 */
function isWalkableFunction(node: ts.Node): node is ts.SignatureDeclaration {
  return (ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isConstructorDeclaration(node))
    && node.body !== undefined;
}

/**
 * 노드를 감싼 함수가 없으면(모듈 최상위) true다.
 *
 * @param node 노드
 * @returns 모듈 최상위면 true
 */
export function isModuleLevel(node: ts.Node): boolean {
  return enclosingFunction(node) === undefined;
}

/**
 * 갈래로 고른 식(`c ? x : y`, `x ?? y`, `x || y`)을 값이 될 수 있는 갈래들로 푼다. 괄호·타입 단언은 벗긴다. 갈래가 아니면 식
 * 하나를 그대로 돌려준다.
 *
 * @param expression 식
 * @param depth 따라간 깊이(순환·폭주 방지)
 * @returns 값이 될 수 있는 식 목록
 */
function choiceBranches(expression: ts.Expression, depth: number): ts.Expression[] {
  let inner = expression;
  while (ts.isParenthesizedExpression(inner) || ts.isAsExpression(inner) || ts.isSatisfiesExpression(inner) || ts.isNonNullExpression(inner)) inner = inner.expression;
  if (depth >= 8) return [expression];
  if (ts.isConditionalExpression(inner)) return [...choiceBranches(inner.whenTrue, depth + 1), ...choiceBranches(inner.whenFalse, depth + 1)];
  if (!ts.isBinaryExpression(inner)) return [expression];
  const operator = inner.operatorToken.kind;
  if (operator !== ts.SyntaxKind.QuestionQuestionToken && operator !== ts.SyntaxKind.BarBarToken) return [expression];
  return [...choiceBranches(inner.left, depth + 1), ...choiceBranches(inner.right, depth + 1)];
}
