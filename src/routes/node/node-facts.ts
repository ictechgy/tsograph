/**
 * 펼친 Node 라우트를 isthmus `route-decl` 사실과 서버 측 한계로 바꾼다.
 *
 * - 정적 경로는 대안마다 정규 템플릿·빈 값 변형·0세그먼트 catch-all 접두사 decl로 펼치고 method마다 사실 하나를 낸다.
 *   접두사 decl의 `catchAllPrefix`는 isthmus가 `symbol.usr`를 요구하므로 usr가 있을 때만 단다.
 * - 옮기지 못한 경로는 dynamic 사실이고, 증명한 정적 접두사가 있으면 `dynamicScope`를 싣는다(`methods`는 ANY 전용이라
 *   싣지 않는다). 같은 원인의 `route-coverage:` 한계도 같은 상한으로 스코프를 단다.
 * - 조건부 등록(if·반복문·단락 평가 등)은 선언 대신 스코프 있는 `route-coverage:`다(pythograph Django와 같은 결정).
 * - 스코프는 한계가 가릴 수 있는 **모든** 요청의 상한일 때만 싣는다. 하나라도 상한을 증명하지 못하면 그 한계는 스코프
 *   없이 문서 전체에 적용한다.
 * - 어댑터가 펼치는 동안 사실 수의 하한을 세게 해(NodeFactBudget) 사실 상한을 넘는 입력은 다 펼치기 전에 멈춘다.
 */

import type { HttpMethod, ParamConstraint, RouteDeclFact, RouteDeclMethod } from '../../exchange/bridge-facts.ts';
import { dynamicScopeProblem } from '../../exchange/dynamic-scope.ts';
import { sanitizeDynamicChannel } from '../../openapi/path-template.ts';
import type { RouteFactLimitCause } from '../route-document.ts';
import type { FlatProvided, FlatRoute, FrameworkRoutes } from './flat-route.ts';
import { isNodeTestPath, type NodeProject } from './node-project.ts';
import { expandVariant, type ExpandedTemplate, MAX_TEMPLATE_VARIANTS, prefixTemplates } from './path-model.ts';

/** 한계 하나의 요청 상한이다(스코프 항목에서 인덱스를 뺀 모양). */
export interface LimitationRange {
  readonly templates?: readonly string[];
  readonly templatePrefixes?: readonly string[];
  readonly templateSuffixes?: readonly string[];
  readonly methods?: readonly HttpMethod[];
}

/** 한계 문장과, 증명했으면 상한이다. */
export interface LimitationEntry {
  readonly text: string;
  readonly range?: LimitationRange;
  /** 찾은 등록을 선언으로 내지 못한 한계면 true다. 그 핸들러는 그래프에서 진입점 표식이 없다. 파일·설정을 못 읽은 한계는 아니다. */
  readonly withheld?: true;
}

/** 스코프 원소 수 상한이다. 넘으면 스코프를 생략한다(문서 전체 효과, 안전한 쪽). */
const MAX_SCOPE_ELEMENTS = 2000;

/** 사실 조립 입력이다. */
export interface NodeFactsInput {
  readonly project: NodeProject;
  readonly frameworks: readonly FrameworkRoutes[];
  readonly service: string | undefined;
  readonly includeTests: boolean;
  /** 문서가 registration-order인지(아니면 `order`를 떼고 순서 한계도 내지 않는다) */
  readonly registrationOrder: boolean;
}

/** 조립 결과다. */
export interface NodeFacts {
  readonly facts: RouteDeclFact[];
  readonly limitations: LimitationEntry[];
}

/** 한계 계수를 모으는 상자다. */
interface Tally {
  readonly conditional: ScopeAccumulator;
  readonly unsupportedVerbs: ScopeAccumulator;
  readonly dynamic: ScopeAccumulator;
  readonly base: ScopeAccumulator;
  readonly orderless: ScopeAccumulator;
  inline: number;
  missingUsr: number;
  capped: number;
}

/**
 * 사실과 한계를 조립한다.
 *
 * @param input 입력
 * @returns 사실·한계
 */
export function buildNodeFacts(input: NodeFactsInput): NodeFacts {
  const tally: Tally = {
    conditional: new ScopeAccumulator(),
    unsupportedVerbs: new ScopeAccumulator(),
    dynamic: new ScopeAccumulator(),
    base: new ScopeAccumulator(),
    orderless: new ScopeAccumulator(),
    inline: 0,
    missingUsr: 0,
    capped: 0,
  };
  const facts: RouteDeclFact[] = [];
  for (const framework of input.frameworks) {
    const built = framework.routes.flatMap((route) => routeFacts(input, route, tally));
    // 인자 펼침(`push(...)`)은 사실 수만큼 스택 슬롯을 써서 약 12만 개부터 RangeError가 난다. 하나씩 넣어야
    // 사실 상한(RouteFactLimitError) 판정까지 간다.
    for (const entry of framework.dispatch === 'specificity' ? dropShadowedEmptyVariants(built) : built) facts.push(entry.fact);
  }
  const limitations = [
    ...tallyLimitations(tally, input.registrationOrder),
    ...providedLimitations(input.frameworks.flatMap((framework) => framework.provided)),
    ...middlewareLimitations(input.frameworks),
    ...input.frameworks.flatMap((framework) => framework.notes.map((text) => ({ text, ...(text.startsWith('route-coverage: ') ? { withheld: true as const } : {}) }))),
  ];
  return { facts, limitations };
}

/** 사실과, 빈 값 변형으로 만든 사실인지다. */
interface BuiltFact {
  readonly fact: RouteDeclFact;
  readonly emptyVariant: boolean;
}

/**
 * 구체성 라우터(find-my-way)에서 명시적 정적 선언과 같은 (method, 템플릿)인 빈 값 변형을 뺀다. 정적 노드가 빈 파라미터보다
 * 먼저 맞으므로 그 변형은 요청을 받지 않는다(남기면 같은 키의 거짓 충돌이 된다).
 *
 * @param built 조립한 사실
 * @returns 남길 사실
 */
function dropShadowedEmptyVariants(built: readonly BuiltFact[]): BuiltFact[] {
  const explicit = new Set(built.filter((entry) => !entry.emptyVariant).map((entry) => `${entry.fact.pathAnchor} ${entry.fact.channel}`));
  const explicitMethods = new Map<string, Set<string>>();
  for (const entry of built.filter((item) => !item.emptyVariant)) {
    const key = `${entry.fact.pathAnchor} ${entry.fact.channel}`;
    explicitMethods.set(key, (explicitMethods.get(key) ?? new Set()).add(entry.fact.method));
  }
  return built.filter((entry) => {
    const key = `${entry.fact.pathAnchor} ${entry.fact.channel}`;
    if (!entry.emptyVariant || !explicit.has(key)) return true;
    const methods = explicitMethods.get(key)!;
    return !(methods.has('ANY') || methods.has(entry.fact.method));
  });
}

/**
 * 라우트 하나를 사실로 바꾼다. 조건부·비표준 동사는 사실 대신 한계 계수로 센다.
 *
 * @param input 입력
 * @param route 라우트
 * @param tally 계수
 * @returns 사실 목록(빈 값 변형 표시 포함)
 */
function routeFacts(input: NodeFactsInput, route: FlatRoute, tally: Tally): BuiltFact[] {
  const shape = takeShape(route);
  if (shape.kind === 'capped') tally.capped += 1;
  const methods = route.methods;
  const scopeMethods = methods.includes('ANY') ? undefined : (methods as HttpMethod[]);
  if (route.conditional) {
    tally.conditional.add(shape.range(route.anchor), scopeMethods);
    return [];
  }
  if (route.unsupportedMethods.length > 0) tally.unsupportedVerbs.add(shape.range(route.anchor), undefined);
  if (methods.length === 0) return [];
  countHandler(route, tally);
  const order = input.registrationOrder ? route.order : undefined;
  if (input.registrationOrder && order === undefined) tally.orderless.add(shape.range(route.anchor), scopeMethods);
  if (route.anchor === 'base') tally.base.add(shape.kind === 'static' ? { templateSuffixes: shape.templates.map((entry) => entry.channel) } : undefined, undefined);
  if (shape.kind !== 'static') {
    const scope = dynamicScopeOf(route, shape.prefixes);
    tally.dynamic.add(scope, scopeMethods);
    return methods.map((method) => ({ fact: dynamicFact(input, route, method, scope, order), emptyVariant: false }));
  }
  return shape.templates.flatMap((template) => methods.map((method) => ({ fact: staticFact(input, route, method, template, order), emptyVariant: template.emptyVariant })));
}

/** 라우트 경로의 사실 모양이다. */
type RouteShape =
  | { readonly kind: 'static'; readonly templates: readonly ExpandedTemplate[]; range(anchor: string): LimitationRange | undefined }
  | { readonly kind: 'dynamic' | 'capped'; readonly prefixes: readonly string[] | undefined; range(anchor: string): LimitationRange | undefined };

/**
 * 사실 하한을 세며(NodeFactBudget) 계산한 라우트의 사실 모양이다. 사실을 조립할 때 같은 라우트의 템플릿을 다시 펼치지 않으려고
 * 둔다(없으면 계수가 켜진 입력에서 라우트마다 펼치기를 두 번 한다). 라우트는 바뀌지 않는 값이고, 조립이 꺼내 쓰면 지워 남은
 * 조립·직렬화 동안 붙잡지 않는다.
 */
const countedShapes = new WeakMap<FlatRoute, RouteShape>();

/**
 * 사실 하한을 셀 라우트의 모양이다(라우트마다 한 번 센다). 계산한 모양은 사실 조립이 꺼내 쓰도록 남긴다.
 *
 * @param route 라우트
 * @returns 모양
 */
function countedShapeOf(route: FlatRoute): RouteShape {
  const shape = computeShape(route);
  countedShapes.set(route, shape);
  return shape;
}

/**
 * 사실을 조립할 라우트의 모양이다. 사실 하한을 세며 계산해 둔 모양이 있으면 꺼내고 지운다.
 *
 * @param route 라우트
 * @returns 모양
 */
function takeShape(route: FlatRoute): RouteShape {
  const shape = countedShapes.get(route);
  if (shape === undefined) return computeShape(route);
  countedShapes.delete(route);
  return shape;
}

/**
 * 라우트 경로를 펼친 템플릿 또는 dynamic 모양으로 만든다.
 *
 * @param route 라우트
 * @returns 모양
 */
function computeShape(route: FlatRoute): RouteShape {
  if (route.path.kind === 'dynamic') {
    const prefixes = route.path.prefixes === undefined ? undefined : prefixTemplates(route.path.prefixes);
    return dynamicShape(route.path.reason === 'expansion-capped' ? 'capped' : 'dynamic', prefixes);
  }
  const { variants } = route.path;
  const capped = (): RouteShape => dynamicShape('capped', prefixTemplates(variants));
  // 대안마다 템플릿이 하나 이상이라, 대안이나 모은 템플릿이 상한을 넘는 즉시 끝까지 펼친 결과와 같은 상한 초과다.
  if (variants.length > MAX_TEMPLATE_VARIANTS) return capped();
  const templates: ExpandedTemplate[] = [];
  for (const variant of variants) {
    const expanded = expandVariant(variant);
    if (expanded === undefined) return capped();
    templates.push(...expanded);
    if (templates.length > MAX_TEMPLATE_VARIANTS) return capped();
  }
  return {
    kind: 'static',
    templates,
    range: (anchor) => (anchor === 'root' ? { templates: templates.map((entry) => entry.channel) } : { templateSuffixes: templates.map((entry) => entry.channel) }),
  };
}

/**
 * dynamic 모양을 만든다.
 *
 * @param kind dynamic 또는 상한 초과
 * @param prefixes 증명한 접두사 템플릿
 * @returns 모양
 */
function dynamicShape(kind: 'dynamic' | 'capped', prefixes: readonly string[] | undefined): RouteShape {
  return { kind, prefixes, range: (anchor) => (anchor === 'root' && prefixes !== undefined && prefixes.length > 0 ? { templatePrefixes: prefixes } : undefined) };
}

/**
 * 라우트가 반드시 내는 사실 하나의 (앵커, dynamic, channel)이다. 정적 경로는 첫 대안의 기본 템플릿이다 — 빈 값 변형이
 * 아니라서 구체성 라우터의 그림자 제거(dropShadowedEmptyVariants)에도 남는다. 그 밖에는 dynamic 사실의 원문 channel이다.
 *
 * @param route 라우트
 * @returns 정체성 문자열(앵커·종류 뒤에 channel)
 */
function factChannelOf(route: FlatRoute): string {
  const shape = countedShapeOf(route);
  return shape.kind === 'static' ? `${route.anchor} static ${shape.templates[0]!.channel}` : `${route.anchor} dynamic ${sanitizeDynamicChannel(route.rawPath)}`;
}

/**
 * 핸들러 관련 계수(인라인, usr 없음)를 센다.
 *
 * @param route 라우트
 * @param tally 계수
 */
function countHandler(route: FlatRoute, tally: Tally): void {
  if (route.handler.usr === undefined) tally.missingUsr += 1;
  else if (route.handler.inline) tally.inline += 1;
}

/**
 * dynamic 사실의 `dynamicScope`를 만든다. 루트 앵커에서 접두사를 증명했을 때만 싣는다.
 *
 * @param route 라우트
 * @param prefixes 접두사 템플릿
 * @returns 스코프 또는 undefined
 */
function dynamicScopeOf(route: FlatRoute, prefixes: readonly string[] | undefined): LimitationRange | undefined {
  if (route.anchor !== 'root' || prefixes === undefined || prefixes.length === 0) return undefined;
  const scope = { templatePrefixes: prefixes };
  const probe = { kind: 'route-decl', method: route.methods[0], pathAnchor: route.anchor, dynamic: true, dynamicScope: scope };
  return dynamicScopeProblem(probe) === undefined ? scope : undefined;
}

/**
 * 정적 사실 하나를 만든다.
 *
 * @param input 입력
 * @param route 라우트
 * @param method method
 * @param template 펼친 템플릿
 * @param order 순서
 * @returns 사실
 */
function staticFact(input: NodeFactsInput, route: FlatRoute, method: RouteDeclMethod, template: ExpandedTemplate, order: FlatRoute['order']): RouteDeclFact {
  const hasUsr = route.handler.usr !== undefined;
  const trailingSlash = trailingSlashOf(route, template);
  return {
    ...commonFields(input, route, method, order),
    channel: template.channel,
    dynamic: false,
    ...(trailingSlash === undefined ? {} : { trailingSlash }),
    ...(template.catchAllPrefix && hasUsr ? { catchAllPrefix: true as const } : {}),
    ...(template.constraints.length === 0 ? {} : { paramConstraints: template.constraints as ParamConstraint[] }),
  } as RouteDeclFact;
}

/**
 * 펼친 템플릿 하나의 끝 슬래시 규칙이다. catch-all로 끝나면 싣지 않고, 빈 값 변형은 strict다. 끝 슬래시를 떼고 비교하는
 * 라우터(optional)에서 `/`로 끝나는 템플릿은 두 형태가 같은 핸들러에 닿는지 증명하지 못해 싣지 않는다.
 *
 * @param route 라우트
 * @param template 펼친 템플릿
 * @returns 규칙 또는 undefined
 */
function trailingSlashOf(route: FlatRoute, template: ExpandedTemplate): 'strict' | 'optional' | undefined {
  if (template.endsWithCatchAll) return undefined;
  if (template.emptyTail) return 'strict';
  if (route.trailingSlash === 'optional' && template.channel !== '/' && template.channel.endsWith('/')) return undefined;
  return route.trailingSlash;
}

/**
 * dynamic 사실 하나를 만든다.
 *
 * @param input 입력
 * @param route 라우트
 * @param method method
 * @param scope 스코프
 * @param order 순서
 * @returns 사실
 */
function dynamicFact(input: NodeFactsInput, route: FlatRoute, method: RouteDeclMethod, scope: LimitationRange | undefined, order: FlatRoute['order']): RouteDeclFact {
  return {
    ...commonFields(input, route, method, order),
    channel: sanitizeDynamicChannel(route.rawPath),
    dynamic: true,
    ...(scope === undefined ? {} : { dynamicScope: scope }),
  } as RouteDeclFact;
}

/**
 * 모든 사실이 공유하는 필드다.
 *
 * @param input 입력
 * @param route 라우트
 * @param method method
 * @param order 순서
 * @returns 공통 필드
 */
function commonFields(input: NodeFactsInput, route: FlatRoute, method: RouteDeclMethod, order: FlatRoute['order']): Omit<RouteDeclFact, 'channel' | 'dynamic'> {
  const location = input.project.locationOf(route.locationNode);
  const handler = route.handler;
  return {
    kind: 'route-decl',
    method,
    pathAnchor: route.anchor,
    ...(input.service === undefined ? {} : { service: input.service }),
    ...(input.includeTests && isNodeTestPath(location.path) ? { testSource: true as const } : {}),
    ...(route.caseInsensitive ? { caseInsensitive: true as const } : {}),
    ...(route.narrowed ? { narrowed: true as const } : {}),
    ...(order === undefined ? {} : { order }),
    location,
    symbol: { qualifiedName: handler.qualifiedName, ...(handler.usr === undefined ? {} : { usr: handler.usr }) },
  };
}

/**
 * 계수에서 한계를 만든다.
 *
 * @param tally 계수
 * @param registrationOrder registration-order 문서인지
 * @returns 한계 목록
 */
function tallyLimitations(tally: Tally, registrationOrder: boolean): LimitationEntry[] {
  const entries: LimitationEntry[] = [];
  const push = (accumulator: ScopeAccumulator, text: (count: number) => string, withheld = false): void => {
    if (accumulator.count > 0) entries.push({ ...accumulator.entry(text(accumulator.count)), ...(withheld ? { withheld } : {}) });
  };
  push(tally.conditional, (count) => `route-coverage: ${count} route registration(s) run only under a condition (if, switch, loop, catch, or short-circuit expression); they are not emitted as declarations`, true);
  push(tally.unsupportedVerbs, (count) => `route-coverage: ${count} route registration(s) also accept HTTP verbs outside the contract's method set; those verbs are not emitted`, true);
  push(tally.dynamic, (count) => `route-coverage: ${count} route declaration(s) have paths tsograph could not translate into a canonical template; their facts are dynamic`);
  push(tally.base, (count) => `unresolved-route-prefix: ${count} route declaration(s) sit behind a mount prefix or router attachment tsograph could not resolve; they use pathAnchor base`);
  if (registrationOrder) push(tally.orderless, (count) => `route-dispatch-order-unknown: ${count} route declaration(s) carry no order (a handler that may pass the request on with next(), a registration outside the app's own module or behind a condition, or a router that picks by specificity)`);
  if (tally.inline > 0) entries.push({ text: `framework-dispatch-unmodeled: ${tally.inline} route handler(s) are inline functions without their own graph node (inside a computed-name member, or not passed as a call argument); their symbol.usr is the enclosing declaration or module scope, so reach from them includes sibling code` });
  if (tally.missingUsr > 0) entries.push({ text: `missing-route-usrs: ${tally.missingUsr} route declaration(s) have handlers defined outside the project or that tsograph could not resolve; they carry no symbol.usr` });
  if (tally.capped > 0) entries.push({ text: `route-template-expansion-capped: ${tally.capped} route path(s) expand to more than ${MAX_TEMPLATE_VARIANTS} templates (optional segments or empty-value variants); their facts are dynamic` });
  return entries;
}

/**
 * 제공 경로 한계를 만든다. 같은 (종류, 설명)은 한 문장으로 세고 스코프는 합집합으로 묶는다.
 *
 * 예전에는 스코프가 다르면 따로 세어, `/a`와 `/b`에 한 번씩 등록한 같은 원인이 "1 registration(s) …"이라는 같은 문장 둘이
 * 됐다. 문서 조립이 같은 문장을 하나로 줄이면서 스코프를 버려, `/a`·`/b`로 좁혀야 할 한계가 문서 전체에 걸렸고 무관한
 * `/z` 호출의 오류까지 경고로 낮췄다(재검토 2차 H12). 이제 스코프가 있는 등록끼리는 접두사·method를 합치고 건수를 더한다.
 * 스코프를 증명하지 못한 등록이 하나라도 섞였을 때만 문서 전체 한계다.
 *
 * @param provided 제공 경로 목록
 * @returns 한계 목록
 */
function providedLimitations(provided: readonly FlatProvided[]): LimitationEntry[] {
  const grouped = new Map<string, { readonly entry: FlatProvided; readonly scope: ScopeAccumulator }>();
  for (const entry of provided) {
    const key = JSON.stringify([entry.prefixKind, entry.description]);
    const group = grouped.get(key) ?? { entry, scope: new ScopeAccumulator() };
    grouped.set(key, group);
    group.scope.add(entry.scope === undefined ? undefined : { templatePrefixes: entry.scope.templatePrefixes }, entry.scope?.methods);
  }
  return [...grouped.values()].map(({ entry, scope }) => ({
    ...scope.entry(`${entry.prefixKind}: ${scope.count} registration(s) of ${entry.description} can answer requests that have no route declaration in the project`),
    ...(entry.prefixKind === 'route-coverage' ? { withheld: true as const } : {}),
  }));
}

/**
 * 미들웨어 한계(체인 전용)다.
 *
 * @param frameworks 프레임워크 결과
 * @returns 한계 목록
 */
function middlewareLimitations(frameworks: readonly FrameworkRoutes[]): LimitationEntry[] {
  const count = frameworks.reduce((sum, framework) => sum + framework.middlewareCount, 0);
  if (count === 0) return [];
  return [{ text: `framework-dispatch-unmodeled: ${count} middleware registration(s) run before route handlers and are treated as passing every request on; their code is not attached to handler usrs` }];
}

/** 한계 하나의 스코프를 모은다. 상한을 증명하지 못한 항목이 하나라도 있으면 스코프가 없다. */
class ScopeAccumulator {
  count = 0;
  private unscoped = false;
  private readonly templates = new Set<string>();
  private readonly prefixes = new Set<string>();
  private readonly suffixes = new Set<string>();
  private methods: Set<HttpMethod> | undefined = new Set();

  /**
   * 항목 하나를 더한다.
   *
   * @param range 항목의 경로 상한(없으면 증명하지 못함)
   * @param methods 항목의 method(없으면 모든 method)
   */
  add(range: LimitationRange | undefined, methods: readonly HttpMethod[] | undefined): void {
    this.count += 1;
    if (range === undefined) {
      this.unscoped = true;
      return;
    }
    range.templates?.forEach((template) => this.templates.add(template));
    range.templatePrefixes?.forEach((prefix) => this.prefixes.add(prefix));
    range.templateSuffixes?.forEach((suffix) => this.suffixes.add(suffix));
    if (methods === undefined) this.methods = undefined;
    else methods.forEach((method) => this.methods?.add(method));
  }

  /**
   * 한계 항목을 만든다.
   *
   * @param text 문장
   * @returns 항목
   */
  entry(text: string): LimitationEntry {
    const size = this.templates.size + this.prefixes.size + this.suffixes.size;
    if (this.unscoped || size === 0 || size > MAX_SCOPE_ELEMENTS || [...this.suffixes].some((suffix) => suffix === '/' || suffix.includes('{**}'))) return { text };
    const range: LimitationRange = {
      ...(this.templates.size === 0 ? {} : { templates: [...this.templates].sort() }),
      ...(this.prefixes.size === 0 ? {} : { templatePrefixes: [...this.prefixes].sort() }),
      ...(this.suffixes.size === 0 ? {} : { templateSuffixes: [...this.suffixes].sort() }),
      ...(this.methods === undefined || this.methods.size === 0 ? {} : { methods: [...this.methods].sort() }),
    };
    return { text, range };
  }
}

/**
 * 펼친 라우트 수의 상한을 사실 상한의 몇 배로 둘지다. 같은 사실로 합쳐지는 라우트(정규화하면 같은 경로에 붙인 16단 DAG의 131,072개)는
 * 지금처럼 성공하게 두면서, 그 수가 상한 없이 커지는 입력은 힙이 바닥나기 전에 멈추는 값이다.
 */
export const MAX_FLATTENED_ROUTES_PER_FACT = 2;

/**
 * 펼치며 지나가는 사건(라우트·mount·미들웨어·제공 경로) 수의 상한을 펼친 라우트 상한의 몇 배로 둘지다. 라우트마다 그 위의 mount를
 * 함께 지나가므로 여유를 두되, 라우트 없이 mount·미들웨어만 곱으로 느는 트리는 여기서 멈춘다.
 */
export const MAX_VISITS_PER_FLATTENED_ROUTE = 4;

/**
 * 펼치는 동안 문서가 낼 사실 수의 하한을 센다. 공유 하위 라우터를 여러 경로에 붙이면 펼친 라우트가 mount 단계마다 곱으로
 * 늘어(라우터 22개로 400만 개), 사실을 모두 만든 뒤의 상한 검사(route-document)에 닿기 전에 메모리를 다 쓴다. 그래서
 * 어댑터가 라우트를 펼칠 때마다 세고, 하한이 상한을 넘으면 펼치기를 멈춘다(문서는 사실 상한 실패로 끝난다).
 *
 * 하한은 사실이 반드시 갖는 (method, 앵커, dynamic, channel)이 서로 다른 수다. 이 값이 다른 사실은 중복 제거로 합쳐지지
 * 않으므로, 같은 라우터를 같은 경로(정규화하면 같은 경로 포함)에 거듭 붙여 펼친 라우트가 많아도 거짓으로 상한을 넘지 않는다.
 * 조건부 등록과 계약 method가 없는 등록은 사실을 내지 않으므로 세지 않는다. 사실을 낼 (라우트, method) 쌍이 상한 이하이면
 * 하한도 상한 이하라서, 그 수가 상한을 넘을 때 처음 센다 — 상한 아래 프로젝트는 예전과 같은 일만 한다.
 *
 * 같은 사실로 합쳐지는 라우트도 펼치는 데 시간과 메모리가 든다. 하한만 세면 정규화하면 같은 경로에 거듭 붙인 DAG가 상한에
 * 걸리지 않고 라우트 수백만 개를 다 펼치다 힙이 바닥나므로, 펼친 라우트 수 자체도 [MAX_FLATTENED_ROUTES_PER_FACT]배 상한으로
 * 센다. 넘으면 사실 상한 실패로 끝나되 원인은 펼친 등록 수다({@link NodeFactBudget.exceededCause}) — 사실을 내지 않는 조건부
 * 등록과 같은 사실로 합쳐질 등록도 세므로, 사실 수 초과로 알리면 사실이 거의 없는 프로젝트에 거짓 원인이 된다.
 */
export class NodeFactBudget {
  private readonly keys = new Set<string>();
  private readonly limit: number;
  /** 펼친 라우트 수의 상한이다. 사실 상한의 [MAX_FLATTENED_ROUTES_PER_FACT]배다 */
  private readonly routeLimit: number;
  /** 지금까지 펼친 라우트 수다(조건부·method 없는 등록 포함) */
  private flattened = 0;
  /** 펼치며 지나간 사건 수의 상한이다. 펼친 라우트 상한의 [MAX_VISITS_PER_FLATTENED_ROUTE]배다 */
  private readonly visitLimit: number;
  /** 지금까지 지나간 사건 수다(라우트·mount·미들웨어·제공 경로) */
  private visited = 0;
  /** 세기 전에 모아 둔 라우트다. 처음 센 뒤에는 undefined다 */
  private pending: FlatRoute[] | undefined = [];
  /** 모아 둔 라우트의 (라우트, method) 쌍 수 */
  private pendingFacts = 0;

  /**
   * @param limit 문서 하나의 사실 상한
   */
  constructor(limit: number) {
    this.limit = limit;
    this.routeLimit = limit * MAX_FLATTENED_ROUTES_PER_FACT;
    this.visitLimit = this.routeLimit * MAX_VISITS_PER_FLATTENED_ROUTE;
  }

  /**
   * 사건 하나를 지나간다고 센다. 라우트가 하나도 없는 mount 트리(미들웨어만 둔 라우터를 단계마다 두 경로에 붙인 DAG)는 펼친 라우트
   * 수가 늘지 않아, 이 수를 세지 않으면 방문이 단계마다 곱으로 늘어도 멈추지 않는다.
   *
   * @returns 계속 펼쳐도 되면 true, 상한을 넘었으면 false
   */
  visit(): boolean {
    if (this.isExceeded) return false;
    this.visited += 1;
    return !this.isExceeded;
  }

  /** 하한이나 펼친 라우트 수가 상한을 넘었는지다. 넘었으면 어댑터는 남은 사건을 펼치지 않는다. */
  get isExceeded(): boolean {
    return this.exceededCause !== undefined;
  }

  /**
   * 상한을 넘은 원인이다. 서로 다른 사실 하한이 넘었으면 `facts`, 아니고 펼친 라우트 수가 넘었으면 `flattened-routes`, 둘 다
   * 아니면 undefined다. 사실 하한을 먼저 보는 것은 그쪽이 문서의 사실이 실제로 상한을 넘는다는 증거이기 때문이다.
   */
  get exceededCause(): RouteFactLimitCause | undefined {
    if (this.keys.size > this.limit) return 'facts';
    if (this.flattened > this.routeLimit) return 'flattened-routes';
    return this.visited > this.visitLimit ? 'mounted-layers' : undefined;
  }

  /**
   * 펼친 라우트 하나를 더한다.
   *
   * @param route 펼친 라우트
   */
  add(route: FlatRoute): void {
    this.flattened += 1;
    if (route.conditional || route.methods.length === 0) return;
    if (this.pending === undefined) return this.count(route);
    this.pending.push(route);
    this.pendingFacts += route.methods.length;
    if (this.pendingFacts <= this.limit) return;
    const routes = this.pending;
    this.pending = undefined;
    for (const entry of routes) this.count(entry);
  }

  /**
   * 라우트 하나의 사실 정체성을 센다.
   *
   * @param route 사실을 낼 라우트
   */
  private count(route: FlatRoute): void {
    const channel = factChannelOf(route);
    for (const method of route.methods) this.keys.add(`${method} ${channel}`);
  }
}
