/** fetch·axios·ky 호출을 JS route-call 문서로 만든다. 분석 대상 코드는 실행하지 않는다. */
import { join, relative } from 'node:path';
import ts from 'typescript';
import { formatBridgeTimestamp, type BridgeLocation, type HttpMethod } from '../../exchange/bridge-facts.ts';
import { readBoundedFileBytes } from '../../graph/bounded-config-reader.ts';
import { scopeIdOf } from '../../graph/symbol-ids.ts';
import { configImportIsBlocked, unresolvedProgramModuleTarget } from '../../graph/program.ts';
import { SYNTAX_DEPTH_CAUSE } from '../../schema/syntax-depth.ts';
import { compilerConfigGaps, hasParseErrors, isNodeTestPath, loadNodeProjects, type NodeProject } from '../node/node-project.ts';
import { declarationOf, packageBindingOf, symbolAt, unwrap } from '../node/symbols.ts';
import { MAX_ROUTE_FACTS, RouteFactLimitError } from '../route-document.ts';
import { ClientValues, configValue, DEFAULT_CLIENT_MUTATION_BUDGET, type ClientConfig, type ClientMutationBudget } from './client-values.ts';
import { ClientWrappers } from './client-wrappers.ts';
import { typedClientMethodOf, unresolvedTypedClientMethodOf, type TypedClientModels } from './typed-client-model.ts';
import { composeUrl, type ComposedUrl, type UrlJoin } from './url-compose.ts';

/** 호출 사실의 위치와 impact id다. */
export interface ClientRouteFact extends ComposedUrl {
  readonly kind: 'route-call';
  readonly method?: HttpMethod;
  readonly methodDynamic?: true;
  readonly service?: string;
  readonly testSource?: true;
  readonly location: BridgeLocation;
  readonly symbol: { readonly qualifiedName: string; readonly usr: string };
}
/** routes --role client 문서다. 서버 dispatch 정책은 호출 문서에 싣지 않는다. */
export interface ClientRouteDocument {
  readonly format: 'bridge-facts'; readonly version: 1;
  readonly tool: { readonly name: 'tsograph'; readonly version: string };
  readonly generatedAt: string; readonly platform: 'js'; readonly target: 'http';
  readonly roles: readonly ['client']; readonly sourceSets: { readonly tests: 'included' | 'excluded' };
  readonly project: string; readonly service?: string;
  readonly facts: readonly ClientRouteFact[]; readonly limitations: readonly string[];
}
/** 패키지 provenance로 확인한 클라이언트와 누적 설정이다. */
interface Client { readonly library: 'axios' | 'ky'; readonly configs: readonly ClientConfig[]; readonly unsafe: boolean }
/** 요청 호출의 인자 바인딩이다. */
interface Sink {
  readonly library: 'fetch' | 'axios' | 'ky' | 'typed'; readonly configs: readonly ClientConfig[];
  readonly path?: ts.Expression | undefined; readonly forcedMethod?: string; readonly unsafe: boolean;
  readonly typedBase?: string; readonly typedService?: string;
}
/** 계약 동사 집합이다. */
const methods = new Set<string>(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE']);
/** ky major를 읽는 루트 `package.json` 최대 크기(바이트)다. */
const MAX_KY_MANIFEST_BYTES = 1024 * 1024;

/** const 별칭·import·create/extend를 심볼로 따라가 클라이언트를 식별한다. */
function clientOf(expression: ts.Expression, values: ClientValues, depth = 0): Client | undefined {
  if (depth > 16) return undefined;
  const node = unwrap(expression);
  const root = values.rootSymbol(node);
  const unsafe = configImportIsBlocked(values.project.program, node.getSourceFile().fileName)
    || (values.project.configStatus.compilerContexts ?? 1) > 1 || values.mutationAnalysisIncomplete || root !== undefined && values.mutated.has(root);
  const binding = packageBindingOf(values.project.checker, node);
  if (binding !== undefined && ['default', '*'].includes(binding.name) && (binding.module === 'axios' || binding.module === 'ky')) {
    // 패키지 전역 객체의 변경(`axios.defaults.baseURL = …`, interceptor 등록)은 어느 파일에서 했든, 패키지를 설치했든 안 했든 같다.
    return { library: binding.module, configs: [], unsafe: unsafe || values.packageIsMutated(binding.module) };
  }
  if (ts.isIdentifier(node)) {
    const declaration = declarationOf(values.project.checker, node);
    if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined
      && (declaration.parent.flags & ts.NodeFlags.Const) !== 0 && values.project.pathOf(declaration.getSourceFile()) !== undefined) {
      const client = clientOf(declaration.initializer, values, depth + 1);
      return client === undefined ? undefined : { ...client, unsafe: client.unsafe || unsafe };
    }
  }
  if (ts.isPropertyAccessExpression(node) && node.name.text === 'default') return clientOf(node.expression, values, depth + 1);
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && ['create', 'extend'].includes(node.expression.name.text)) {
    const parent = clientOf(node.expression.expression, values, depth + 1);
    if (parent === undefined || (parent.library === 'axios' && node.expression.name.text === 'extend')) return undefined;
    const inherits = parent.library === 'axios' || node.expression.name.text === 'extend';
    return { ...parent, configs: [...(inherits ? parent.configs : []), values.config(node.arguments[0])], unsafe: parent.unsafe };
  }
  return undefined;
}

/** 프로젝트에서 선언한 동명 함수는 global fetch로 보지 않는다. */
function isGlobal(expression: ts.Expression, name: string, values: ClientValues): boolean {
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node) && node.name.text === name && ts.isIdentifier(node.expression)
    && ['globalThis', 'window', 'self'].includes(node.expression.text)) return isGlobal(node.expression, node.expression.text, values);
  if (!ts.isIdentifier(node) || node.text !== name) return false;
  const symbol = symbolAt(values.project.checker, node);
  return symbol === undefined || !(symbol.declarations ?? []).some((d) => values.project.pathOf(d.getSourceFile()) !== undefined);
}

/**
 * 식이 문자열 URL임을 증명한다: 문자열 리터럴·템플릿, 상수로 풀리는 문자열, 또는 타입이 문자열 계열인 식이다. 타입을 모르는
 * 값(`any`, JavaScript의 매개변수)과 객체 타입은 axios 설정 객체일 수 있다.
 *
 * @param expression 첫 인자 식
 * @param values 값 해석기
 * @returns 문자열 URL이면 true
 */
function isProvenUrl(expression: ts.Expression, values: ClientValues): boolean {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node) || values.string(node) !== undefined) return true;
  let type: ts.Type;
  try {
    type = values.project.checker.getTypeAtLocation(node);
  } catch {
    // 구문 오류가 있는 파일에서 checker가 던지면 증명하지 못한 것으로 본다.
    return false;
  }
  const parts = type.isUnion() ? type.types : [type];
  return parts.every((part) => (part.flags & ts.TypeFlags.StringLike) !== 0);
}

/** 라우트 요청만 선택한다. create·extend·일반 객체의 get은 요청이 아니다. */
function sinkOf(call: ts.CallExpression, values: ClientValues, wrappers: ClientWrappers | undefined, models: TypedClientModels | undefined, depth = 0,
  substitutions: ReadonlyMap<ts.Symbol, ts.Expression> = new Map()): Sink | undefined {
  if (depth > 8) { wrappers?.markIncomplete(); return undefined; }
  const callee = unwrap(call.expression);
  const substitute = (expression: ts.Expression): ts.Expression => {
    const symbol = ts.isIdentifier(unwrap(expression)) ? symbolAt(values.project.checker, unwrap(expression)) : undefined;
    return symbol === undefined ? expression : substitutions.get(symbol) ?? expression;
  };
  if (isGlobal(callee, 'fetch', values)) return { library: 'fetch', path: call.arguments[0] === undefined ? undefined : substitute(call.arguments[0]), configs: [values.config(call.arguments[1] === undefined ? undefined : substitute(call.arguments[1]))], unsafe: false };
  const member = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
  const direct = clientOf(callee, values);
  const client = direct ?? (ts.isPropertyAccessExpression(callee) ? clientOf(callee.expression, values) : undefined);
  if (client !== undefined) {
    const aliases = client.library === 'axios' ? ['get', 'head', 'post', 'put', 'patch', 'delete', 'options'] : ['get', 'head', 'post', 'put', 'patch', 'delete'];
    if (direct === undefined && !(client.library === 'axios' && member === 'request') && !aliases.includes(member ?? '')) return undefined;
    const fixed = direct === undefined && member !== 'request' ? member!.toUpperCase() : undefined;
    const firstArgument = call.arguments[0] === undefined ? undefined : substitute(call.arguments[0]);
    const first = firstArgument === undefined ? undefined : values.resolve(firstArgument);
    const objectCall = client.library === 'axios' && fixed === undefined && (firstArgument === undefined || first !== undefined && ts.isObjectLiteralExpression(first));
    // `axios(arg)`·`axios.request(arg)`의 인자가 설정 객체일 수 있으면(문자열 URL임을 증명하지 못함) method·url을 모른다.
    // 예전에는 호출 결과 같은 인자에서 둘째 인자가 없다는 것을 "설정에 method 없음"으로 읽어 GET을 확정했다.
    if (client.library === 'axios' && fixed === undefined && !objectCall && firstArgument !== undefined && !isProvenUrl(firstArgument, values)) {
      return { library: 'axios', configs: [...client.configs, null], unsafe: client.unsafe };
    }
    const configArgument = objectCall ? call.arguments[0] : call.arguments[fixed !== undefined && ['POST', 'PUT', 'PATCH'].includes(fixed) && client.library === 'axios' ? 2 : 1];
    const configs = [...client.configs, values.config(configArgument === undefined ? undefined : substitute(configArgument))];
    const url = objectCall ? configValue(configs, 'url') : call.arguments[0] === undefined ? undefined : substitute(call.arguments[0]);
    return { library: client.library, configs, ...(url == null ? {} : { path: url }), ...(fixed === undefined ? {} : { forcedMethod: fixed }), unsafe: client.unsafe };
  }
  const typed = typedClientMethodOf(call, models, values.project.checker, values.project.pathOf)
    ?? unresolvedTypedClientMethodOf(call, models, values.project.checker, (specifier, source) => {
      const target = unresolvedProgramModuleTarget(values.project.program, specifier, source.fileName);
      return target === undefined ? undefined : relative(values.project.root, target).replaceAll('\\', '/');
    });
  if (typed !== undefined) {
    const pathArgument = call.arguments[typed.method.pathArgument];
    // 모델은 후보 근거다. escape·재대입·method 변경 뒤에도 호출 위치를 보존하되
    // 모델의 URL·동사가 실행 시점에도 유지된다는 보장은 하지 않는다.
    return { library: 'typed', configs: [], ...(pathArgument === undefined ? {} : { path: substitute(pathArgument) }),
      forcedMethod: typed.method.method, typedBase: typed.method.base, ...(typed.method.service === undefined ? {} : { typedService: typed.method.service }),
      unsafe: typed.uncertain === true || configImportIsBlocked(values.project.program, call.getSourceFile().fileName)
        || (values.project.configStatus.compilerContexts ?? 1) > 1 || values.mutationAnalysisIncomplete || values.receiverIsMutated(typed.receiver) };
  }
  if (call.questionDotToken !== undefined) return undefined;
  const forwarded = wrappers?.target(callee);
  if (forwarded === undefined || forwarded.parameters.length !== call.arguments.length) return undefined;
  const bindings = new Map<ts.Symbol, ts.Expression>();
  for (let index = 0; index < forwarded.parameters.length; index++) {
    const parameter = forwarded.parameters[index]!, argument = call.arguments[index];
    const symbol = ts.isIdentifier(parameter.name) ? symbolAt(values.project.checker, parameter.name) : undefined;
    if (symbol === undefined || argument === undefined || ts.isSpreadElement(argument)) return undefined;
    bindings.set(symbol, substitute(argument));
  }
  return sinkOf(forwarded.call, values, wrappers, models, depth + 1, bindings);
}

/** proven wrapper body의 내부 호출은 outer invocation fact와 중복하지 않도록 표시한다. */
function forwardedBodies(values: ClientValues, wrappers: ClientWrappers, models: TypedClientModels | undefined): ReadonlySet<ts.CallExpression> {
  const bodies = new Set<ts.CallExpression>();
  for (const target of wrappers.targets()) {
    const coverage = wrappers.coverage(target);
    if (!coverage.closed || coverage.calls.length === 0) continue;
    let represented = true;
    for (const call of coverage.calls) {
      if (wrappers.target(call.expression) !== target || sinkOf(call, values, wrappers, models) === undefined) {
        represented = false; break;
      }
    }
    if (represented) bodies.add(target.call);
  }
  return bodies;
}

/**
 * ky의 선언된 major만 읽는다. 모호한 버전 범위는 추측하지 않는다.
 *
 * 루트 `package.json`은 server 역할처럼 1 MiB 안의 symlink가 아닌 일반 파일일 때만 읽는다. FIFO에서 기다리거나
 * 장치를 끝없이 읽지 않고, 읽지 못하면 major를 모름으로 둔다(호출부가 limitation으로 알린다).
 */
function kyMajor(root: string): number | undefined {
  const read = readBoundedFileBytes(join(root, 'package.json'), MAX_KY_MANIFEST_BYTES, { noFollow: true });
  if (!read.ok) return undefined;
  try {
    const manifest = JSON.parse(read.bytes.toString('utf8')) as { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
    const version = manifest.dependencies?.['ky'] ?? manifest.devDependencies?.['ky'];
    const match = typeof version === 'string' ? /^(?:\^|~)?([12])\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.exec(version) : null;
    return match === null ? undefined : Number(match[1]);
  } catch {
    // JSON 객체가 아닌 manifest에서는 선언된 major를 알 수 없다.
    return undefined;
  }
}

/** 요청 설정에서 결합 방식과 base를 정한다. 미상 값을 base 없음으로 바꾸지 않는다. */
function composition(sink: Sink, values: ClientValues, major: number | undefined): { join: UrlJoin; base: string | null; unsafe: boolean; allowAbsolute: boolean } {
  if (sink.library === 'typed') return { join: 'axios-base-url', base: sink.typedBase ?? '', unsafe: sink.unsafe, allowAbsolute: true };
  let kind: UrlJoin = sink.library === 'axios' ? 'axios-base-url' : 'fetch';
  let field = 'baseURL';
  let unsafe = sink.unsafe || configValue(sink.configs, 'hooks') !== undefined
    || configValue(sink.configs, 'fetch') !== undefined || configValue(sink.configs, 'adapter') !== undefined
    || configValue(sink.configs, 'transformRequest') !== undefined;
  if (sink.library === 'ky') {
    const legacy = configValue(sink.configs, 'prefixUrl');
    const prefix = configValue(sink.configs, 'prefix');
    const base = configValue(sink.configs, 'baseUrl');
    if (legacy !== undefined) { kind = 'ky-prefix-url'; field = 'prefixUrl'; unsafe ||= major !== 1 || prefix !== undefined || base !== undefined; }
    else if (prefix !== undefined) { kind = 'ky-prefix'; field = 'prefix'; unsafe ||= major !== 2 || base !== undefined; }
    else if (base !== undefined) { kind = 'ky-base-url'; field = 'baseUrl'; unsafe ||= major !== 2; }
    else field = '';
  }
  if (sink.library === 'fetch') field = '';
  const baseValue = field === '' ? undefined : configValue(sink.configs, field);
  const base = baseValue === undefined ? '' : values.string(baseValue) ?? null;
  const absolute = configValue(sink.configs, 'allowAbsoluteUrls');
  const resolved = absolute == null ? undefined : values.resolve(absolute);
  if (sink.library === 'axios' && absolute !== undefined && resolved?.kind !== ts.SyntaxKind.TrueKeyword && resolved?.kind !== ts.SyntaxKind.FalseKeyword) unsafe = true;
  return { join: kind, base, unsafe, allowAbsolute: resolved?.kind !== ts.SyntaxKind.FalseKeyword };
}

/**
 * 호출 측 스캔과 사실 조립을 실행한다.
 *
 * `mutationBudget`은 설정 변경 분석의 질의·단계 예산이다. CLI는 기본값을 쓰고, 테스트만 작은 값을 주입한다.
 */
export function extractClientRoutes(root: string, service: string | undefined, includeTests: boolean, toolVersion: string, generatedAt: Date,
  typedModels?: TypedClientModels, tsconfig?: string, mutationBudget?: ClientMutationBudget): ClientRouteDocument {
  const documents: ClientRouteDocument[] = [];
  for (const project of loadNodeProjects(root, tsconfig)) documents.push(extractClientContext(project, service, includeTests, toolVersion, generatedAt, typedModels, mutationBudget));
  const facts = documents.flatMap(document => document.facts);
  if (facts.length > MAX_ROUTE_FACTS) throw new RouteFactLimitError();
  return { ...documents[0]!, facts, limitations: [...new Set(documents.flatMap(document => document.limitations))].sort() };
}

/** checker 객체는 이 문맥 안에서만 사용한다. */
function extractClientContext(project: NodeProject, service: string | undefined, includeTests: boolean, toolVersion: string, generatedAt: Date,
  typedModels?: TypedClientModels, mutationBudget?: ClientMutationBudget): ClientRouteDocument {
  const root = project.root;
  const values = new ClientValues(project, includeTests, mutationBudget);
  const preliminaryWrappers = new ClientWrappers(values, includeTests);
  const deferredWrapperCalls: ts.CallExpression[] = [];
  // 알 수 없는 호출 지점 하나(인자 전체와 수신자)가 변경 질의 하나이고, 질의마다 고정 예산을 새로 쓴다.
  const escapeCall = (call: ts.CallExpression): void => {
    values.beginMutationQuery(call);
    for (const argument of call.arguments) values.markMutated(argument, true);
    const callee = unwrap(call.expression);
    if (ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) {
      if (clientOf(callee.expression, values) === undefined) values.markMutated(callee.expression, true);
    }
  };
  // 알 수 없는 함수에 넘긴 객체·클라이언트는 변경될 수 있다. 모듈 전역 순서와 무관하게 보수적으로 제외한다.
  for (const [path, source] of project.files) {
    if (!includeTests && isNodeTestPath(path)) continue;
    const inspect = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && sinkOf(node, values, undefined, typedModels) === undefined
        && clientOf(node, values) === undefined) {
        if (sinkOf(node, values, preliminaryWrappers, typedModels) === undefined) escapeCall(node);
        else deferredWrapperCalls.push(node);
      } else if (ts.isNewExpression(node)) {
        values.beginMutationQuery(node);
        for (const argument of node.arguments ?? []) values.markMutated(argument, true);
      } else if (ts.isTaggedTemplateExpression(node)) {
        values.beginMutationQuery(node);
        if (ts.isTemplateExpression(node.template)) {
          for (const span of node.template.templateSpans) values.markMutated(span.expression, true);
        }
        const tag = unwrap(node.tag);
        if (ts.isPropertyAccessExpression(tag) || ts.isElementAccessExpression(tag)) {
          values.markMutated(tag.expression, true);
        }
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
  }
  let pendingWrappers = deferredWrapperCalls;
  const recheckRounds = (mutationBudget ?? DEFAULT_CLIENT_MUTATION_BUDGET).escapeRecheckRounds;
  // 회차마다 남은 wrapper 호출을 모두 한 번씩 다시 본다. 호출 지점마다 재검사 횟수(회차)에 상한을 두어 호출 수와 무관하다.
  for (let round = 0; pendingWrappers.length > 0 && !values.mutationAnalysisIncomplete; round++) {
    if (round >= recheckRounds) {
      values.mutationAnalysisIncomplete = true; break;
    }
    const rechecked = new ClientWrappers(values, includeTests);
    const stillProven: ts.CallExpression[] = [];
    const before = values.mutated.size;
    for (const call of pendingWrappers) {
      if (sinkOf(call, values, rechecked, typedModels) === undefined) escapeCall(call);
      else stillProven.push(call);
    }
    if (values.mutationAnalysisIncomplete || values.mutated.size === before) break;
    pendingWrappers = stillProven;
  }
  const wrappers = new ClientWrappers(values, includeTests);
  const activeWrappers = values.mutationAnalysisIncomplete ? undefined : wrappers;
  const wrapperBodies = activeWrappers === undefined ? new Set<ts.CallExpression>() : forwardedBodies(values, activeWrappers, typedModels);
  const major = kyMajor(root);
  const facts: ClientRouteFact[] = [];
  const uncertainReceivers: string[] = [];
  let uncertainReceiverCount = 0;
  const syntaxPositions: string[] = [];
  let syntaxFileCount = 0;
  const limitations = new Set<string>([typedModels === undefined
    ? 'route-call-coverage: only global fetch and symbol-proven axios/ky calls are modeled; computed/global aliases, URL/Request objects, wrappers, custom transports and runtime configuration may add requests'
    : 'route-call-coverage: global fetch, symbol-proven axios/ky calls and explicit typed client model methods are modeled; computed/global aliases, URL/Request objects, wrappers, custom transports and runtime configuration may add requests']);
  for (const [path, source] of project.files) {
    const test = isNodeTestPath(path);
    if (test && !includeTests) continue;
    if (hasParseErrors(source)) {
      syntaxFileCount++;
      if (syntaxPositions.length < 8) {
        const diagnostics = (source as ts.SourceFile & { readonly parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics;
        const position = source.getLineAndCharacterOfPosition(diagnostics?.[0]?.start ?? 0);
        syntaxPositions.push(`${path}:${position.line + 1}:${position.character + 1}`);
      }
    }
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node)) {
        if (wrapperBodies.has(node)) return;
        const sink = sinkOf(node, values, activeWrappers, typedModels);
        if (sink !== undefined) {
          if (facts.length >= MAX_ROUTE_FACTS) throw new RouteFactLimitError();
          const methodExpression = configValue(sink.configs, 'method');
          const method = sink.forcedMethod ?? (methodExpression === undefined ? 'GET' : values.string(methodExpression)?.toUpperCase());
          const options = composition(sink, values, major);
          if (sink.library === 'ky' && major === undefined && options.join !== 'fetch') limitations.add('route-call-coverage: ky URL option dialect requires an unambiguous declared major version (1 or 2)');
          const url = options.unsafe ? { channel: null, dynamic: true, pathAnchor: 'base' as const }
            : composeUrl(values.parts(sink.path), options.join, options.base, options.allowAbsolute);
          if (url.dynamic) limitations.add('dynamic-route-calls: request path or configuration cannot be proven without execution');
          if (url.pathAnchor === 'base') limitations.add('unresolved-route-prefix: request base or relative URL prefix is not statically known');
          if (method === undefined || !methods.has(method)) limitations.add('route-call-coverage: some request methods cannot be proven');
          // 요청 interceptor는 config를 바꿔 돌려줄 수 있어, 변경·유출된 axios 클라이언트의 호출은 method도 선언대로가 아닐 수 있다.
          const intercepted = sink.library === 'axios' && (sink.unsafe || options.unsafe) && values.requestInterceptorsSeen;
          if (intercepted) limitations.add('route-call-coverage: axios request interceptors can replace the request method; calls through a client that is mutated or escapes use methodDynamic');
          // 기본 method(`defaults.method = 'post'`)는 method를 쓰지 않은 호출(`axios('/users')`·`axios({ url })`)에 적용된다.
          // `create({ method: 'put' })`의 method도 인스턴스의 기본값이라 `api.defaults.method = 'post'`로 바뀐다. 예전에는 create 설정에
          // method가 있으면 호출이 직접 쓴 것으로 보고 PUT으로 확정했다(재검토 3차 H7).
          const ownMethod = sink.library === 'axios' ? configValue(sink.configs.slice(-1), 'method') : methodExpression;
          const defaulted = sink.library === 'axios' && sink.forcedMethod === undefined && ownMethod === undefined && (sink.unsafe || options.unsafe) && values.defaultMethodSeen;
          if (defaulted) limitations.add('route-call-coverage: axios defaults can set the request method; calls without a method through a client that is mutated or escapes use methodDynamic');
          if (sink.unsafe) {
            uncertainReceiverCount++;
            if (uncertainReceivers.length < 8) {
              const location = project.locationOf(node);
              uncertainReceivers.push(`${location.path}:${location.line}:${location.column}`);
            }
          }
          const factService = sink.typedService ?? service;
          const id = scopeIdOf(node, path);
          facts.push({ kind: 'route-call', ...url,
            ...(method !== undefined && methods.has(method) && !intercepted && !defaulted ? { method: method as HttpMethod } : { methodDynamic: true }),
            ...(factService === undefined ? {} : { service: factService }), ...(test ? { testSource: true } : {}),
            location: project.locationOf(node), symbol: { qualifiedName: id, usr: id } });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  if (wrappers.incomplete) limitations.add('route-call-coverage: wrapper alias or forwarding analysis exceeded fixed bounds; affected calls remain dynamic');
  if (syntaxFileCount > 0) limitations.add(`route-call-coverage: source syntax errors may hide requests; fileCount=${syntaxFileCount}; positions=${syntaxPositions.join(',')}`);
  if (values.mutationAnalysisIncomplete) limitations.add('route-call-coverage: client configuration mutation analysis is incomplete because provenance was unsupported or fixed bounds were reached; affected configuration remains dynamic; ' + values.mutationDiagnostic());
  if (uncertainReceiverCount > 0) limitations.add(`client-receiver-uncertainty: ${uncertainReceiverCount} known call site(s) retained as dynamic because receiver/configuration mutation or escape is possible; modeled method is declared evidence, not a runtime guarantee; positions=${uncertainReceivers.join(',')}`);
  if (Object.values(project.gaps).some((gap) => Boolean(gap))) limitations.add('route-call-coverage: unreadable, symlinked, oversized or capped project sources were skipped');
  const deeplyNested = project.deeplyNestedFiles.filter((path) => includeTests || !isNodeTestPath(path)).length;
  if (deeplyNested > 0) limitations.add(`route-call-coverage: ${deeplyNested} source file(s) ${SYNTAX_DEPTH_CAUSE} and were not analyzed; requests in them are missing`);
  for (const gap of compilerConfigGaps(project.configStatus, 'requests')) limitations.add(`route-call-coverage: ${gap}`);
  return { format: 'bridge-facts', version: 1, tool: { name: 'tsograph', version: toolVersion }, generatedAt: formatBridgeTimestamp(generatedAt),
    platform: 'js', target: 'http', roles: ['client'], sourceSets: { tests: includeTests ? 'included' : 'excluded' }, project: root,
    ...(service === undefined ? {} : { service }), facts, limitations: [...limitations].sort() };
}
