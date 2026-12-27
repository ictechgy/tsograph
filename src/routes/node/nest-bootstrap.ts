/**
 * NestJS 앱별 부트스트랩 설정(전역 접두사·URI 버전·HTTP 어댑터)을 읽는다.
 *
 * `NestFactory.create()` 호출 하나가 앱 하나다. 그 결과가 흘러가는 바인딩(직접 담은 변수, `let app; app = …`, `const alias = app`,
 * 도우미 함수의 매개변수 `configure(app)`, 앱을 돌려주는 함수의 호출 결과, `.then((app) => …)`)을 따라가 그 바인딩에 대한
 * `setGlobalPrefix()`·`enableVersioning()`만 그 앱의 설정으로 읽는다.
 *
 * 증명하지 못하면 "설정 없음"이 아니라 모름이다: 어느 앱의 것인지 정하지 못한 설정 호출이 하나라도 있으면 모든 앱의 그 설정을
 * 모르는 값으로 두고, 조건 아래의 호출·같은 앱에 둘 이상인 호출·읽지 못한 인자도 모름이다. 값을 두 번 이상 받는 변수
 * (`let active = a; active = b;`)는 설정 호출 시점에 어느 앱을 담는지 몰라 그 변수를 거친 흐름이 모두 모호하고, 바깥 변수의 앱을
 * 설정하는 클로저(`const cfg = () => app.setGlobalPrefix('api')`)는 조건 없이 한 번 불리는 것이 보일 때만 실행된 것으로 본다.
 * 모르는 접두사는 `pathAnchor: "base"`로 나간다.
 */

import ts from 'typescript';

import { arrayLiteralOf, constantString, isConditionalSite, type NestScan, objectLiteralOf, optionOf, optionProperty, stableValue, variableSymbol } from './nest-values.ts';
import { normalizeNestPath } from './nest-modules.ts';
import { packageBindingOf, unwrap } from './symbols.ts';

/** `VERSION_NEUTRAL` 표시다. */
export const NEUTRAL = Symbol('VERSION_NEUTRAL');

/** 버전 값(문자열 또는 VERSION_NEUTRAL)이다. */
export type VersionValue = string | typeof NEUTRAL;

/** 앱 하나의 부트스트랩 설정이다. */
export interface NestBootstrap {
  /** 전역 접두사(없으면 ''). 확정하지 못했으면 undefined */
  readonly globalPrefix: string | undefined;
  /** 전역 접두사 제외 경로(리터럴만). 확정하지 못했으면 undefined */
  readonly excluded: readonly { readonly path: string; readonly method: string | undefined }[] | undefined;
  /** URI 버전 설정(없으면 undefined). 확정하지 못했으면 'unknown' */
  readonly versioning: { readonly type: 'uri' | 'other'; readonly prefix: string; readonly defaultVersion: readonly VersionValue[] | undefined } | undefined | 'unknown';
  /** HTTP 어댑터. 정하지 못했으면 'unknown'(경로 문법·끝 슬래시 규칙을 모른다) */
  readonly adapter: 'express' | 'fastify' | 'unknown';
  /** `routeResolutionStrategy` 옵션이 있을 수 있으면 true(등록 순서를 바꾼다) */
  readonly reordered: boolean;
  /** 부트스트랩을 찾았는지 */
  readonly found: boolean;
}

/** `NestFactory.create()` 호출 하나로 만든 앱이다. */
export interface NestApp {
  /** 루트 모듈 인자(없으면 undefined) */
  readonly root: ts.Expression | undefined;
  readonly bootstrap: NestBootstrap;
}

/** 부트스트랩을 읽은 결과다. */
export interface NestBootstraps {
  readonly apps: readonly NestApp[];
  /** 어느 앱의 것인지 조건 없이 하나로 정하지 못한 `setGlobalPrefix()`·`enableVersioning()` 호출 수 */
  readonly unprovenConfigCalls: number;
}

/** 앱에 귀속한 설정 호출 하나다. */
interface ConfigCall {
  readonly call: ts.CallExpression;
  readonly conditional: boolean;
}

/** 앱 하나를 만드는 호출과 그 앱에 귀속한 설정 호출이다. */
interface AppRecord {
  readonly create: ts.CallExpression;
  /** `createNestApplication()`으로 만든 테스트 앱이면 true(라우트를 내는 앱이 아니다) */
  readonly testing: boolean;
  readonly prefixCalls: ConfigCall[];
  readonly versioningCalls: ConfigCall[];
}

/** 바인딩이 담을 수 있는 앱(색인 → 그 흐름이 조건부·모호한지)이다. */
type AppFlow = Map<number, boolean>;

/** 설정 메서드 이름이다. */
const CONFIG_METHODS = new Set(['setGlobalPrefix', 'enableVersioning']);

/** 수신자(`this`)를 그대로 돌려줘 이어 부를 수 있는 앱 메서드다(`app.setGlobalPrefix('api').enableVersioning()`). */
const CHAINABLE_METHODS = new Set(['setGlobalPrefix', 'enableVersioning', 'useGlobalPipes', 'useGlobalFilters', 'useGlobalInterceptors', 'useGlobalGuards', 'use', 'enableCors', 'enableShutdownHooks', 'useLogger']);

/** 함수 결과·별칭을 따라가는 최대 깊이다. */
const MAX_FLOW_DEPTH = 6;

/**
 * 분석할 소스에서 앱별 부트스트랩을 읽는다.
 *
 * @param scan 문맥
 * @param adapters 감지한 어댑터 패키지
 * @returns 앱 목록과 귀속하지 못한 설정 호출 수
 */
export function readNestBootstraps(scan: NestScan, adapters: readonly ('express' | 'fastify')[]): NestBootstraps {
  const collected = collectCalls(scan);
  const records: AppRecord[] = collected.creates.map((entry) => ({ ...entry, prefixCalls: [], versioningCalls: [] }));
  const flows = appFlows(scan, records, collected.identifiers);
  let unattributedPrefix = 0;
  let unattributedVersioning = 0;
  for (const call of collected.configs) {
    const versioning = (call.expression as ts.PropertyAccessExpression).name.text === 'enableVersioning';
    const receiver = (call.expression as ts.PropertyAccessExpression).expression;
    const flow = receiverFlow(scan, receiver, records, flows, 0);
    if (flow === undefined || flow.size === 0) {
      if (versioning) unattributedVersioning += 1;
      else unattributedPrefix += 1;
      continue;
    }
    for (const [index, uncertain] of flow) {
      const conditional = uncertain || isConditionalSite(call) || !runsWithApp(scan, collected.identifiers, call, receiver, records[index]!.create, 0);
      (versioning ? records[index]!.versioningCalls : records[index]!.prefixCalls).push({ call, conditional });
    }
  }
  let unproven = unattributedPrefix + unattributedVersioning;
  const apps: NestApp[] = [];
  for (const record of records) {
    const prefixProven = unattributedPrefix === 0 && isProven(record.prefixCalls);
    const versioningProven = unattributedVersioning === 0 && isProven(record.versioningCalls);
    if (record.testing) continue;
    unproven += (isProven(record.prefixCalls) ? 0 : record.prefixCalls.length) + (isProven(record.versioningCalls) ? 0 : record.versioningCalls.length);
    apps.push({
      root: record.create.arguments[0],
      bootstrap: {
        ...(prefixProven ? globalPrefixOf(scan, record.prefixCalls[0]?.call) : { globalPrefix: undefined, excluded: undefined }),
        versioning: versioningProven ? versioningOf(scan, record.versioningCalls[0]?.call) : 'unknown',
        adapter: adapterOf(scan, record.create, adapters),
        reordered: mayReorder(scan, record.create),
        found: true,
      },
    });
  }
  return { apps, unprovenConfigCalls: unproven };
}

/**
 * 앱에 귀속한 설정 호출을 그대로 읽어도 되는지 본다(없거나, 조건 없는 호출 하나).
 *
 * @param calls 귀속한 호출
 * @returns 읽어도 되면 true
 */
function isProven(calls: readonly ConfigCall[]): boolean {
  return calls.length === 0 || (calls.length === 1 && !calls[0]!.conditional);
}

/**
 * 설정 호출이 그 앱이 만들어진 실행에서 조건 없이 실행되는지 본다(감싼 함수가 불리는 조건까지).
 *
 * 설정 호출이 모듈 최상위에 있거나, 그 호출을 감싼 함수가 앱을 만든 함수이거나, 수신자의 뿌리(이어 부른 호출을 벗긴 식)가 그 함수
 * 안에서 선언된 변수면(매개변수, 또는 바깥 변수를 옮겨 담지 않은 지역 변수: 넘어온 흐름의 조건은 흐름이 이미 싣고 있다) 실행된다.
 * 바깥 변수를 옮겨 담은 지역 변수(`const alias = app`)는 그 바깥 변수로 다시 따진다. 그 밖은 바깥 변수의 앱을 설정하는 클로저다 — 이름 있는 함수이고
 * 그 이름의 쓰임이 조건 없는 호출 하나뿐이며 그 호출 자리가 다시 같은 조건을 채울 때만 실행된 것으로 본다. `if (flag) cfg();`,
 * 부르지 않는 클로저, 다른 곳에 넘긴 클로저는 실행을 증명하지 못한다.
 *
 * @param scan 문맥
 * @param identifiers 이름별 식별자
 * @param site 설정 호출(또는 그 호출을 담은 함수를 부르는 자리)
 * @param receiver 설정 호출의 수신자
 * @param create 앱 생성 호출
 * @param depth 호출 자리를 거슬러 올라간 깊이
 * @returns 실행이 증명되면 true
 */
function runsWithApp(scan: NestScan, identifiers: ReadonlyMap<string, readonly ts.Identifier[]>, site: ts.Node, receiver: ts.Expression, create: ts.CallExpression, depth: number): boolean {
  const fn = enclosingFunctionOf(site);
  if (fn === undefined || fn === enclosingFunctionOf(create)) return true;
  const node = chainRoot(receiver);
  if (!ts.isIdentifier(node)) {
    // 앱이 프로젝트 함수의 반환값으로 왔다(`apply(getApp())`, `const a = getApp()`). 그 함수가 앱을 새로 만들어 돌려주면 이 자리가 곧
    // 앱이 생기는 자리라 뒤따르는 설정은 실행된다. 이미 있는 앱을 꺼내 주기만 하면 이 자리를 감싼 함수가 실행되는지를 식별자로
    // 읽을 때와 똑같이 따진다. 예전에는 식별자가 아니면 실행된 것으로 읽어, `if (false) cfg();`로만 불리는 클로저의
    // `apply(getApp())`이 준 접두사를 확정했다(재검토 4차 H5).
    const called = ts.isCallExpression(node) ? calledFunction(scan, node.expression) : undefined;
    if (called === undefined || createsApp(scan, called, create, 0)) return true;
    const outer = depth > MAX_FLOW_DEPTH ? undefined : soleUnconditionalCall(scan, identifiers, fn);
    return outer !== undefined && runsWithApp(scan, identifiers, outer, receiver, create, depth + 1);
  }
  const symbol = variableSymbol(scan, node);
  const declaration = symbol?.valueDeclaration;
  if (symbol !== undefined && declaration !== undefined && isWithin(declaration, fn)) {
    // 함수 안에서 선언한 변수여도 바깥 변수의 앱을 옮겨 담은 것이면(`const alias = app`) 그 바깥 변수로 다시 따진다. 예전에는 지역
    // 변수라는 것만 보고 실행된 것으로 읽어, `if (flag) cfg();`로만 불리는 클로저의 접두사를 확정했다(재검토 2차 H5).
    if (depth > MAX_FLOW_DEPTH) return false;
    return localSources(scan, symbol, declaration).every((source) => runsWithApp(scan, identifiers, site, source, create, depth + 1));
  }
  const call = depth > MAX_FLOW_DEPTH ? undefined : soleUnconditionalCall(scan, identifiers, fn);
  return call !== undefined && runsWithApp(scan, identifiers, call, receiver, create, depth + 1);
}

/**
 * 함수가 불릴 때 그 앱을 새로 만드는지 본다: 앱 생성 호출이 그 함수 안에 있거나, 그 함수가 부르는 프로젝트 함수가 그렇다.
 *
 * @param scan 문맥
 * @param fn 함수
 * @param create 앱 생성 호출
 * @param depth 따라간 깊이
 * @returns 새로 만들면 true
 */
function createsApp(scan: NestScan, fn: ts.SignatureDeclaration, create: ts.CallExpression, depth: number): boolean {
  if (isWithin(create, fn)) return true;
  if (depth > MAX_FLOW_DEPTH) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || (node !== fn && ts.isFunctionLike(node))) return;
    if (ts.isCallExpression(node)) {
      const called = calledFunction(scan, node.expression);
      if (called !== undefined && called !== fn && createsApp(scan, called, create, depth + 1)) found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return found;
}

/**
 * 수신자 식에서 이어 부른 호출과 `await`를 벗긴 뿌리 식이다(`app.useGlobalPipes().setGlobalPrefix('api')`의 `app`).
 *
 * @param expression 수신자 식
 * @returns 뿌리 식
 */
function chainRoot(expression: ts.Expression): ts.Expression {
  let node = unwrap(expression);
  for (let depth = 0; depth <= MAX_FLOW_DEPTH; depth += 1) {
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && CHAINABLE_METHODS.has(node.expression.name.text)) node = unwrap(node.expression.expression);
    else break;
  }
  return node;
}

/**
 * 지역 변수가 값을 받는 식(초기값과 단순 대입의 오른쪽)의 뿌리 식이다. 매개변수는 넘어온 흐름이 조건을 싣고 있어 따질 것이 없다.
 *
 * @param scan 문맥
 * @param symbol 변수 심볼
 * @param declaration 변수 선언
 * @returns 뿌리 식 목록
 */
function localSources(scan: NestScan, symbol: ts.Symbol, declaration: ts.Declaration): ts.Expression[] {
  if (!ts.isVariableDeclaration(declaration)) return [];
  const values = [...(declaration.initializer === undefined ? [] : [declaration.initializer]), ...(scan.writes.writes(symbol)?.assignments ?? []).map((assignment) => assignment.right)];
  return values.map(chainRoot);
}

/**
 * 노드가 조상 노드 안에 있는지 본다.
 *
 * @param node 노드
 * @param ancestor 조상 후보
 * @returns 안에 있으면 true
 */
function isWithin(node: ts.Node, ancestor: ts.Node): boolean {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * 이름 있는 함수의 이름이 조건 없는 직접 호출 하나로만 쓰이면 그 호출을 돌려준다. 쓰임이 없거나 둘 이상이거나, 호출이 아닌 쓰임
 * (다른 함수에 넘김, 내보내기)이 있으면 언제·몇 번 불리는지 몰라 undefined다.
 *
 * @param scan 문맥
 * @param identifiers 이름별 식별자
 * @param fn 함수
 * @returns 유일한 호출 또는 undefined
 */
function soleUnconditionalCall(scan: NestScan, identifiers: ReadonlyMap<string, readonly ts.Identifier[]>, fn: ts.SignatureDeclaration): ts.CallExpression | undefined {
  const name = functionName(fn);
  const symbol = name === undefined ? undefined : variableSymbol(scan, name);
  if (name === undefined || symbol === undefined || scan.writes.isReassigned(symbol) || isExported(fn)) return undefined;
  const uses = (identifiers.get(name.text) ?? []).filter((identifier) => identifier !== name && variableSymbol(scan, identifier) === symbol);
  const [use] = uses;
  if (uses.length !== 1 || use === undefined || !ts.isCallExpression(use.parent) || use.parent.expression !== use) return undefined;
  return isConditionalSite(use.parent) ? undefined : use.parent;
}

/**
 * 함수(또는 그 함수를 담은 변수 문)가 `export`로 내보내졌는지 본다(다른 모듈이 부를 수 있다).
 *
 * @param fn 함수
 * @returns 내보냈으면 true
 */
function isExported(fn: ts.SignatureDeclaration): boolean {
  const holder = ts.isFunctionDeclaration(fn) ? fn : fn.parent.parent.parent;
  return ts.canHaveModifiers(holder) && (ts.getModifiers(holder) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword);
}

/**
 * 변수가 값을 두 번 이상 받을 수 있는지 본다. 그런 변수는 설정 호출 시점에 어느 값을 담는지 순서를 따지지 않고는 모른다.
 * `let app; app = await create();`처럼 초기값 없이(또는 `null`·`undefined`로) 선언하고 한 번 대입한 변수는 하나만 담는다.
 *
 * @param scan 문맥
 * @param symbol 변수 심볼
 * @returns 둘 이상 받을 수 있으면 true
 */
function holdsSeveralValues(scan: NestScan, symbol: ts.Symbol): boolean {
  const writes = scan.writes.writes(symbol);
  if (writes === undefined) return false;
  if (!writes.plain) return true;
  const declaration = symbol.valueDeclaration;
  const initializer = declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined ? unwrap(declaration.initializer) : undefined;
  const initialized = declaration !== undefined && !ts.isVariableDeclaration(declaration) ? true : initializer !== undefined && initializer.kind !== ts.SyntaxKind.NullKeyword && !(ts.isIdentifier(initializer) && initializer.text === 'undefined');
  return writes.count + (initialized ? 1 : 0) > 1;
}

/**
 * 앱 생성 호출, 설정 호출, 이름별 식별자를 한 번에 모은다.
 *
 * @param scan 문맥
 * @returns 모은 호출과 식별자 색인
 */
function collectCalls(scan: NestScan): { creates: { create: ts.CallExpression; testing: boolean }[]; configs: ts.CallExpression[]; identifiers: Map<string, ts.Identifier[]> } {
  const creates: { create: ts.CallExpression; testing: boolean }[] = [];
  const configs: ts.CallExpression[] = [];
  const identifiers = new Map<string, ts.Identifier[]>();
  for (const sourceFile of scan.files) {
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node)) {
        const list = identifiers.get(node.text);
        if (list === undefined) identifiers.set(node.text, [node]);
        else list.push(node);
      } else if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.name.text;
        if (name === 'create' && isNestFactory(scan, node.expression.expression)) creates.push({ create: node, testing: false });
        else if (name === 'createNestApplication') creates.push({ create: node, testing: true });
        else if (CONFIG_METHODS.has(name)) configs.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { creates, configs, identifiers };
}

/**
 * 식이 `@nestjs/core`의 `NestFactory`인지 본다.
 *
 * @param scan 문맥
 * @param expression 식
 * @returns 맞으면 true
 */
function isNestFactory(scan: NestScan, expression: ts.Expression): boolean {
  const binding = packageBindingOf(scan.checker, expression);
  return binding?.module === '@nestjs/core' && binding.name === 'NestFactory';
}

/**
 * 앱이 흘러가는 바인딩을 고정점까지 따라가 "심볼 → 담을 수 있는 앱"을 만든다.
 *
 * @param scan 문맥
 * @param records 앱 목록
 * @param identifiers 이름별 식별자
 * @returns 심볼별 앱 흐름
 */
function appFlows(scan: NestScan, records: readonly AppRecord[], identifiers: ReadonlyMap<string, readonly ts.Identifier[]>): Map<ts.Symbol, AppFlow> {
  const flows = new Map<ts.Symbol, AppFlow>();
  const pending: ts.Symbol[] = [];
  const add = (symbol: ts.Symbol | undefined, index: number, uncertain: boolean): void => {
    if (symbol === undefined) return;
    // 값을 여러 번 받는 변수를 거친 흐름은 모호하다(`let active = a; active = b;` 뒤의 `active`는 `a`가 아니다). 그 모호함은
    // 이 변수에서 이어지는 바인딩으로도 전파된다.
    const ambiguous = uncertain || holdsSeveralValues(scan, symbol);
    const flow = flows.get(symbol) ?? new Map<number, boolean>();
    const known = flow.get(index);
    if (known !== undefined && (known || !ambiguous)) return;
    flow.set(index, ambiguous);
    flows.set(symbol, flow);
    pending.push(symbol);
  };
  // 앱을 넘기는 자리(호출 인자, 바깥 변수 대입)가 조건부로만 불리는 클로저 안이면 그 뒤의 흐름도 조건부다. 예전에는 넘기는 자리의
  // 문장만 보고 `const cfg = () => apply(app); if (false) cfg();`의 `apply` 안 설정을 확정했다(재검토 3차 H5).
  const runs = (site: ts.Node, value: ts.Expression, index: number): boolean => runsWithApp(scan, identifiers, site, value, records[index]!.create, 0);
  const context: FlowContext = { scan, identifiers, add, runs };
  records.forEach((record, index) => flowFromExpression(context, record.create, index, false, 0));
  // 한 변수가 서로 다른 앱 생성 결과를 직접 담으면(`app = create(A); … app = create(B)`) 어느 앱의 설정인지 가릴 수 없다.
  for (const flow of flows.values()) {
    if (flow.size > 1) for (const index of flow.keys()) flow.set(index, true);
  }
  for (let symbol = pending.shift(); symbol !== undefined; symbol = pending.shift()) {
    for (const [index, uncertain] of [...flows.get(symbol)!]) flowFromSymbol(context, symbol, index, uncertain);
  }
  return flows;
}

/** 앱 흐름을 따라가는 동안 함께 쓰는 값이다. */
interface FlowContext {
  readonly scan: NestScan;
  readonly identifiers: ReadonlyMap<string, readonly ts.Identifier[]>;
  /** 심볼이 앱을 담을 수 있다고 기록한다(uncertain이면 그 흐름은 조건부·모호하다) */
  readonly add: (symbol: ts.Symbol | undefined, index: number, uncertain: boolean) => void;
  /** 앱 값을 넘기는 자리가 그 앱을 만든 실행에서 조건 없이 실행된다고 증명되는지 본다({@link runsWithApp}) */
  readonly runs: (site: ts.Node, value: ts.Expression, index: number) => boolean;
}

/**
 * 앱 값을 내는 식(생성 호출, 앱을 돌려주는 함수의 호출, 앱을 담은 식별자)이 어디로 흘러가는지 기록한다.
 *
 * @param context 흐름 문맥
 * @param expression 앱 값을 내는 식
 * @param index 앱 색인
 * @param uncertain 이미 조건부·모호한 흐름인지
 * @param depth 함수 결과를 따라간 깊이
 */
function flowFromExpression(context: FlowContext, expression: ts.Expression, index: number, uncertain: boolean, depth: number): void {
  let child: ts.Node = expression;
  let parent = expression.parent as ts.Node | undefined;
  while (parent !== undefined && (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent) || ts.isNonNullExpression(parent) || ts.isTypeAssertionExpression(parent) || ts.isAwaitExpression(parent))) {
    child = parent;
    parent = parent.parent;
  }
  if (parent === undefined) return;
  if (ts.isVariableDeclaration(parent) && parent.initializer === child && ts.isIdentifier(parent.name)) {
    context.add(variableSymbol(context.scan, parent.name), index, uncertain);
  } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === child && ts.isIdentifier(unwrap(parent.left))) {
    context.add(variableSymbol(context.scan, unwrap(parent.left) as ts.Identifier), index, uncertain || isConditionalSite(parent) || !context.runs(parent, expression, index));
  } else if (ts.isCallExpression(parent) && parent.arguments.includes(child as ts.Expression)) {
    flowIntoParameter(context, parent, parent.arguments.indexOf(child as ts.Expression), index, uncertain || !context.runs(parent, expression, index));
  } else if (ts.isPropertyAccessExpression(parent) && parent.expression === child && parent.name.text === 'then' && ts.isCallExpression(parent.parent) && parent.parent.expression === parent) {
    flowIntoCallback(context, parent.parent.arguments[0], index, uncertain || isConditionalSite(parent.parent) || !context.runs(parent.parent, expression, index));
  } else if (ts.isReturnStatement(parent) || (ts.isArrowFunction(parent) && parent.body === child)) {
    flowFromFunctionResult(context, enclosingFunctionOf(parent), index, uncertain, depth);
  }
}

/**
 * 앱을 담은 심볼의 사용처를 보고 다음 바인딩으로 흘려 보낸다.
 *
 * @param context 흐름 문맥
 * @param symbol 앱을 담은 심볼
 * @param index 앱 색인
 * @param uncertain 조건부·모호한 흐름인지
 */
function flowFromSymbol(context: FlowContext, symbol: ts.Symbol, index: number, uncertain: boolean): void {
  for (const identifier of context.identifiers.get(symbol.name) ?? []) {
    if (!isValueReference(identifier) || variableSymbol(context.scan, identifier) !== symbol) continue;
    flowFromExpression(context, identifier, index, uncertain, 0);
  }
}

/**
 * 식별자가 변수의 값을 읽는 자리인지 구문만으로 거른다. 속성 이름(`x.app`, `{ app: … }`)과 선언·대입의 왼쪽은 값 참조가 아니다 —
 * 속성 이름의 심볼을 checker에 물으면 수신자 타입 계산이 따라와 비싸므로 묻기 전에 뺀다.
 *
 * @param identifier 식별자
 * @returns 값 참조일 수 있으면 true
 */
function isValueReference(identifier: ts.Identifier): boolean {
  const parent = identifier.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === identifier;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) return parent.left !== identifier;
  if (ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent) || ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isBindingElement(parent)) return false;
  if (ts.isPropertyAssignment(parent)) return parent.initializer === identifier;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isPropertyDeclaration(parent)) return parent.initializer === identifier;
  return !(ts.isMethodDeclaration(parent) || ts.isFunctionDeclaration(parent) || ts.isClassDeclaration(parent) || ts.isPropertySignature(parent) || ts.isMethodSignature(parent) || ts.isJsxAttribute(parent));
}

/**
 * 호출 인자로 넘긴 앱을 프로젝트 함수의 매개변수로 흘려 보낸다. 대상 함수를 정하지 못한 호출은 따라가지 않는다 — 그 안의
 * 설정 호출은 어느 앱에도 귀속되지 않아 전체를 모르는 값으로 만든다.
 *
 * @param context 흐름 문맥
 * @param call 호출
 * @param position 인자 위치
 * @param index 앱 색인
 * @param uncertain 조건부·모호한 흐름인지
 */
function flowIntoParameter(context: FlowContext, call: ts.CallExpression, position: number, index: number, uncertain: boolean): void {
  if (call.arguments.slice(0, position + 1).some(ts.isSpreadElement)) return;
  const fn = calledFunction(context.scan, call.expression);
  if (fn === undefined) return;
  const parameters = fn.parameters.filter((parameter) => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));
  const parameter = parameters[position];
  if (parameter === undefined || parameter.dotDotDotToken !== undefined || !ts.isIdentifier(parameter.name)) return;
  context.add(variableSymbol(context.scan, parameter.name), index, uncertain || isConditionalSite(call));
}

/**
 * `.then((app) => …)` 콜백의 첫 매개변수로 앱을 흘려 보낸다.
 *
 * @param context 흐름 문맥
 * @param callback 콜백 식
 * @param index 앱 색인
 * @param uncertain 조건부·모호한 흐름인지
 */
function flowIntoCallback(context: FlowContext, callback: ts.Expression | undefined, index: number, uncertain: boolean): void {
  const fn = callback === undefined ? undefined : unwrap(callback);
  const parameter = fn !== undefined && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? fn.parameters[0] : undefined;
  if (parameter !== undefined && ts.isIdentifier(parameter.name)) context.add(variableSymbol(context.scan, parameter.name), index, uncertain);
}

/**
 * 앱을 돌려주는 함수의 호출 결과로 앱을 흘려 보낸다. 호출 자리가 둘 이상이면 호출마다 다른 앱 인스턴스라 모호하다.
 *
 * @param context 흐름 문맥
 * @param fn 앱을 돌려주는 함수
 * @param index 앱 색인
 * @param uncertain 조건부·모호한 흐름인지
 * @param depth 따라간 깊이
 */
function flowFromFunctionResult(context: FlowContext, fn: ts.SignatureDeclaration | undefined, index: number, uncertain: boolean, depth: number): void {
  const name = fn === undefined || depth > MAX_FLOW_DEPTH ? undefined : functionName(fn);
  if (name === undefined) return;
  const symbol = variableSymbol(context.scan, name);
  if (symbol === undefined) return;
  const calls = (context.identifiers.get(name.text) ?? []).filter((identifier) => identifier !== name && ts.isCallExpression(identifier.parent) && identifier.parent.expression === identifier && variableSymbol(context.scan, identifier) === symbol);
  for (const identifier of calls) flowFromExpression(context, identifier.parent as ts.CallExpression, index, uncertain || calls.length > 1, depth + 1);
}

/**
 * 함수의 이름 식별자다(함수 선언, 또는 변수에 담은 화살표 함수·함수 식).
 *
 * @param fn 함수
 * @returns 이름 또는 undefined
 */
function functionName(fn: ts.SignatureDeclaration): ts.Identifier | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name;
  const parent = fn.parent;
  return (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && ts.isVariableDeclaration(parent) && parent.initializer === fn && ts.isIdentifier(parent.name) ? parent.name : undefined;
}

/**
 * 노드를 감싼 가장 가까운 함수다.
 *
 * @param node 노드
 * @returns 함수 또는 undefined
 */
function enclosingFunctionOf(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
    if (ts.isFunctionLike(current)) return current;
  }
  return undefined;
}

/**
 * 식별자로 부른 호출의 대상 프로젝트 함수다(다시 대입하지 않는 함수 선언·변수에 담은 함수).
 *
 * @param scan 문맥
 * @param callee 호출 대상 식
 * @returns 함수 또는 undefined
 */
function calledFunction(scan: NestScan, callee: ts.Expression): ts.SignatureDeclaration | undefined {
  const node = unwrap(callee);
  if (!ts.isIdentifier(node)) return undefined;
  const symbol = variableSymbol(scan, node);
  const declaration = symbol?.valueDeclaration;
  if (symbol === undefined || declaration === undefined || scan.writes.isReassigned(symbol)) return undefined;
  if (ts.isFunctionDeclaration(declaration)) return declaration.body === undefined ? undefined : declaration;
  const value = ts.isVariableDeclaration(declaration) ? stableValue(scan, node) : undefined;
  const fn = value === undefined ? undefined : unwrap(value.expression);
  return fn !== undefined && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) ? fn : undefined;
}

/**
 * 설정 호출의 수신자가 담을 수 있는 앱이다. 식별자, 앱 생성 호출 자체(`(await NestFactory.create(M)).setGlobalPrefix()`),
 * 이어 부른 호출(`app.setGlobalPrefix('api').enableVersioning()`)을 받는다.
 *
 * @param scan 문맥
 * @param receiver 수신자 식
 * @param records 앱 목록
 * @param flows 심볼별 앱 흐름
 * @param depth 이어 부른 호출을 따라간 깊이
 * @returns 앱 흐름, 정하지 못하면 undefined
 */
function receiverFlow(scan: NestScan, receiver: ts.Expression, records: readonly AppRecord[], flows: ReadonlyMap<ts.Symbol, AppFlow>, depth: number): AppFlow | undefined {
  const node = unwrap(receiver);
  if (ts.isIdentifier(node)) {
    const symbol = variableSymbol(scan, node);
    return symbol === undefined ? undefined : flows.get(symbol);
  }
  if (!ts.isCallExpression(node) || depth > MAX_FLOW_DEPTH) return undefined;
  const index = records.findIndex((record) => record.create === node);
  if (index >= 0) return new Map([[index, false]]);
  const callee = node.expression;
  return ts.isPropertyAccessExpression(callee) && CHAINABLE_METHODS.has(callee.name.text) ? receiverFlow(scan, callee.expression, records, flows, depth + 1) : undefined;
}

/**
 * 앱 생성 호출의 HTTP 어댑터를 정한다. 어댑터 인자(`new FastifyAdapter()`, 그 값을 담은 바뀌지 않는 변수)를 먼저 보고, 읽지 못하면
 * 타입 인자(`create<NestFastifyApplication>()`)를 본다. 그래도 모르면 Fastify 어댑터 패키지가 있을 때만 모름이다 — 그 패키지가
 * 없으면 Fastify 어댑터를 만들 수 없다.
 *
 * @param scan 문맥
 * @param create 생성 호출
 * @param adapters 감지한 어댑터 패키지
 * @returns 어댑터
 */
function adapterOf(scan: NestScan, create: ts.CallExpression, adapters: readonly ('express' | 'fastify')[]): NestBootstrap['adapter'] {
  const argument = create.arguments[1];
  if (argument === undefined) return 'express';
  let value = ts.isSpreadElement(argument) ? undefined : unwrap(argument);
  if (value !== undefined && ts.isIdentifier(value)) {
    const stable = stableValue(scan, value);
    value = stable === undefined ? undefined : unwrap(stable.expression);
  }
  if (value !== undefined && ts.isObjectLiteralExpression(value)) return 'express';
  const module = value !== undefined && ts.isNewExpression(value) ? packageBindingOf(scan.checker, value.expression)?.module : undefined;
  if (module === '@nestjs/platform-fastify') return 'fastify';
  if (module === '@nestjs/platform-express') return 'express';
  return declaredAdapter(create) ?? (adapters.includes('fastify') ? 'unknown' : 'express');
}

/**
 * 생성 호출의 타입 인자가 말하는 어댑터다(`create<NestFastifyApplication>()`). 값으로 정하지 못했을 때만 쓴다.
 *
 * @param create 생성 호출
 * @returns 어댑터 또는 undefined
 */
function declaredAdapter(create: ts.CallExpression): 'express' | 'fastify' | undefined {
  const type = create.typeArguments?.[0];
  const name = type !== undefined && ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName) ? type.typeName.text : undefined;
  return name === 'NestFastifyApplication' ? 'fastify' : name === 'NestExpressApplication' ? 'express' : undefined;
}

/**
 * 생성 호출의 옵션에 `routeResolutionStrategy`가 있을 수 있는지 본다(읽지 못한 옵션도 있을 수 있는 것으로 본다).
 *
 * @param scan 문맥
 * @param create 생성 호출
 * @returns 있을 수 있으면 true
 */
function mayReorder(scan: NestScan, create: ts.CallExpression): boolean {
  return create.arguments.slice(1).some((argument) => {
    if (ts.isSpreadElement(argument)) return true;
    const value = unwrap(argument);
    if (ts.isNewExpression(value)) return false;
    const object = objectLiteralOf(scan, value);
    if (object === undefined) return ts.isIdentifier(value) ? !isAdapterValue(scan, value) : true;
    return optionProperty(scan, object, 'routeResolutionStrategy').kind !== 'absent';
  });
}

/**
 * 식별자가 `new 어댑터()`를 담은 바뀌지 않는 변수인지 본다(옵션 객체가 아니다).
 *
 * @param scan 문맥
 * @param identifier 식별자
 * @returns 어댑터 값이면 true
 */
function isAdapterValue(scan: NestScan, identifier: ts.Identifier): boolean {
  const stable = stableValue(scan, identifier);
  return stable !== undefined && ts.isNewExpression(unwrap(stable.expression));
}

/**
 * 전역 접두사와 제외 경로를 읽는다. 값을 확정하지 못하면 모른다.
 *
 * @param scan 문맥
 * @param call `setGlobalPrefix` 호출(없으면 접두사 없음)
 * @returns 접두사·제외
 */
function globalPrefixOf(scan: NestScan, call: ts.CallExpression | undefined): Pick<NestBootstrap, 'globalPrefix' | 'excluded'> {
  if (call === undefined) return { globalPrefix: '', excluded: [] };
  const [prefixArgument, options] = call.arguments;
  if (prefixArgument === undefined || ts.isSpreadElement(prefixArgument)) return { globalPrefix: undefined, excluded: undefined };
  const globalPrefix = constantString(scan, prefixArgument);
  if (options === undefined) return { globalPrefix, excluded: [] };
  const exclude = ts.isSpreadElement(options) ? { kind: 'unknown' as const } : optionOf(scan, options, 'exclude');
  if (exclude.kind === 'absent') return { globalPrefix, excluded: [] };
  const list = exclude.kind === 'found' ? arrayLiteralOf(scan, exclude.expression) : undefined;
  if (list === undefined) return { globalPrefix, excluded: undefined };
  const excluded = list.elements.map((element) => (ts.isSpreadElement(element) || ts.isOmittedExpression(element) ? undefined : excludedRoute(scan, element)));
  return { globalPrefix, excluded: excluded.some((entry) => entry === undefined) ? undefined : (excluded as { path: string; method: string | undefined }[]) };
}

/**
 * 제외 경로 하나(파라미터 없는 리터럴 문자열 또는 `{path, method: RequestMethod.X}`)를 읽는다.
 *
 * @param scan 문맥
 * @param expression 원소 식
 * @returns 제외 경로 또는 undefined(확정하지 못함)
 */
function excludedRoute(scan: NestScan, expression: ts.Expression): { path: string; method: string | undefined } | undefined {
  const literal = constantString(scan, expression);
  if (literal !== undefined) return /[:*({]/u.test(literal) ? undefined : { path: normalizeNestPath(literal), method: undefined };
  const object = objectLiteralOf(scan, expression);
  if (object === undefined) return undefined;
  const pathLookup = optionProperty(scan, object, 'path');
  const path = pathLookup.kind === 'found' ? constantString(scan, pathLookup.expression) : undefined;
  const methodLookup = optionProperty(scan, object, 'method');
  const method = methodLookup.kind === 'found' ? unwrap(methodLookup.expression) : undefined;
  const methodName = method !== undefined && ts.isPropertyAccessExpression(method) ? method.name.text : undefined;
  if (path === undefined || /[:*({]/u.test(path) || (methodLookup.kind !== 'absent' && methodName === undefined)) return undefined;
  return { path: normalizeNestPath(path), method: methodName === 'ALL' ? undefined : methodName };
}

/**
 * URI 버전 설정을 읽는다.
 *
 * @param scan 문맥
 * @param call `enableVersioning` 호출(없으면 버전 설정 없음)
 * @returns 버전 설정, 없음(undefined), 또는 'unknown'
 */
function versioningOf(scan: NestScan, call: ts.CallExpression | undefined): NestBootstrap['versioning'] {
  if (call === undefined) return undefined;
  const options = call.arguments[0];
  // 인자 없는 `enableVersioning()`은 Nest 기본값인 URI 버전(접두사 `v`)이다(`nest-application.js#enableVersioning`).
  if (options === undefined) return { type: 'uri', prefix: 'v', defaultVersion: undefined };
  const object = ts.isSpreadElement(options) ? undefined : objectLiteralOf(scan, options);
  if (object === undefined) return 'unknown';
  const typeLookup = optionProperty(scan, object, 'type');
  const type = typeLookup.kind === 'found' ? unwrap(typeLookup.expression) : undefined;
  const typeName = type !== undefined && ts.isPropertyAccessExpression(type) ? type.name.text : undefined;
  if (typeName === undefined) return 'unknown';
  const prefixLookup = optionProperty(scan, object, 'prefix');
  const prefix = prefixLookup.kind === 'absent' ? 'v' : prefixLookup.kind === 'unknown' ? undefined : unwrap(prefixLookup.expression).kind === ts.SyntaxKind.FalseKeyword ? '' : constantString(scan, prefixLookup.expression);
  const defaultLookup = optionProperty(scan, object, 'defaultVersion');
  const defaultVersion = defaultLookup.kind === 'absent' ? undefined : defaultLookup.kind === 'unknown' ? 'unknown' : versionList(scan, defaultLookup.expression);
  if (prefix === undefined || defaultVersion === 'unknown') return 'unknown';
  return { type: typeName === 'URI' ? 'uri' : 'other', prefix, defaultVersion };
}

/**
 * 버전 값(문자열, 배열, `VERSION_NEUTRAL`)을 읽는다.
 *
 * @param scan 문맥
 * @param expression 식
 * @returns 버전 목록 또는 'unknown'
 */
export function versionList(scan: NestScan, expression: ts.Expression): readonly VersionValue[] | 'unknown' {
  const single = (entry: ts.Expression): VersionValue | undefined => {
    const inner = unwrap(entry);
    const binding = ts.isIdentifier(inner) ? packageBindingOf(scan.checker, inner) : undefined;
    if (binding?.module === '@nestjs/common' && binding.name === 'VERSION_NEUTRAL') return NEUTRAL;
    return constantString(scan, inner);
  };
  const array = arrayLiteralOf(scan, expression);
  const values = array === undefined ? [single(expression)] : array.elements.map((element) => (ts.isSpreadElement(element) || ts.isOmittedExpression(element) ? undefined : single(element)));
  return values.some((entry) => entry === undefined) ? 'unknown' : [...new Set(values as VersionValue[])];
}
