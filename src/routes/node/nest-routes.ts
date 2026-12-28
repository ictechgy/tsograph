/**
 * NestJS 10–12 컨트롤러 라우트를 데코레이터에서 추출한다.
 *
 * 확인한 @nestjs/core@12.1.2(`router/routes-resolver.js`·`router-explorer.js`·`route-path-factory.js`·`router-module.js`·
 * `legacy-route-converter.js`, `nest-application.js`, `scanner.js`, `metadata-scanner.js`)와 @nestjs/common@12.1.2
 * (`decorators/http/*`, `utils/shared.utils.js`), @nestjs/core 10.4.19·11.2.7의 같은 파일, @nestjs/platform-express@12.1.2
 * 동작(오라클 실행으로 재확인):
 * - 경로 = [전역 접두사] + [URI 버전 `/<prefix><version>`] + [RouterModule 모듈 경로] + [컨트롤러 경로] + [메서드 경로]이고,
 *   조각은 `stripEndSlash(a) + addLeadingSlash(b)`로 잇고 끝 슬래시를 뗀다(`RoutePathFactory.create`). `@Get()`의 경로는 `/`다.
 * - 모듈 메타데이터의 `controllers`에 든 컨트롤러만, 앱의 루트 모듈에서 `imports`로 닿는 모듈의 것만 등록된다
 *   ({@link readNestModules}). 컨트롤러 안 메서드는 프로토타입의 메서드(정적 멤버 제외, 이름이 문자열·계산된 키여도 포함)를
 *   정의 순서(`getAllMethodNames`, 상속 메서드는 뒤)로 등록한다. Express 어댑터는 등록 순서 라우터라 컨트롤러 하나를 group으로
 *   순서를 싣는다(다른 컨트롤러와는 비교하지 않는다). `@Next()`를 받는 핸들러, host·헤더 버전 필터(맞지 않으면 `next()`)가 붙은
 *   라우트, `routeResolutionStrategy`를 켠 앱은 순서를 싣지 않는다. Fastify 어댑터는 find-my-way라 구체성이다.
 * - Express 어댑터는 Nest 10이 Express 4(path-to-regexp 0.1), 11·12가 Express 5에 `LegacyRouteConverter`(`*`→`{*path}`)를 거친
 *   path-to-regexp 8이다. Express 기본값이라 대소문자 무시·끝 슬래시 선택이다.
 * - 전역 접두사·버전은 앱(`NestFactory.create()` 호출)마다 따로 읽는다({@link readNestBootstraps}). 모듈에 닿는 앱들의 설정이
 *   서로 다르거나 읽지 못했으면 접두사를 모르는 값(`pathAnchor: "base"`)으로 낸다.
 *
 * 읽지 못한 값은 "없음"이나 기본값으로 바꾸지 않는다: 경로는 dynamic, 접두사는 base, 등록 여부는 `route-coverage:`로 낸다.
 */

import ts from 'typescript';

import type { RouteDeclMethod } from '../../exchange/bridge-facts.ts';
import { scopeIdOf } from '../../graph/symbol-ids.ts';
import { createWriteIndex } from '../../scan/write-index.ts';
import { compileExpress4Path } from './express4-path.ts';
import type { FlatRoute, FrameworkRoutes } from './flat-route.ts';
import { compileFindMyWayPath } from './fmw-path.ts';
import { groupName } from './group-name.ts';
import { NEUTRAL, type NestApp, type NestBootstrap, readNestBootstraps, versionList, type VersionValue } from './nest-bootstrap.ts';
import { isStatic, type NestModule, type NestModules, normalizeNestPath, readNestModules, routerModulePaths, type RouterModulePaths, type RouterPathSource } from './nest-modules.ts';
import { type NestScan, objectLiteralOf, optionProperty, propertyKey, stringList } from './nest-values.ts';
import type { DetectedFrameworks } from './node-frameworks.ts';
import type { NodeProject } from './node-project.ts';
import type { CompiledPath } from './path-model.ts';
import { compilePte8Path } from './pte8-path.ts';
import type { HandlerInfo } from './router-model.ts';
import { declarationOf, packageBindingOf, unwrap } from './symbols.ts';

/** 요청 매핑 데코레이터 → method다(`RequestMethod`). */
const MAPPING_DECORATORS: Readonly<Record<string, RouteDeclMethod | string>> = {
  Get: 'GET', Post: 'POST', Put: 'PUT', Delete: 'DELETE', Patch: 'PATCH', Options: 'OPTIONS', Head: 'HEAD', All: 'ANY',
  Sse: 'GET', Search: 'SEARCH', Propfind: 'PROPFIND', Proppatch: 'PROPPATCH', Mkcol: 'MKCOL', Copy: 'COPY', Move: 'MOVE', Lock: 'LOCK', Unlock: 'UNLOCK', Query: 'QUERY', QueryMethod: 'QUERY',
};

/** `RequestMethod` 열거형 이름 → method다. */
const REQUEST_METHODS: Readonly<Record<string, string>> = Object.fromEntries(Object.values(MAPPING_DECORATORS).map((verb) => [verb === 'ANY' ? 'ALL' : verb, verb]));

/** 계약 method다. */
const CONTRACT_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'HEAD', 'ANY']);

/** 컨트롤러 하나다. */
interface ControllerInfo {
  readonly node: ts.ClassDeclaration;
  readonly paths: readonly string[] | undefined;
  readonly hasHost: boolean;
  readonly version: readonly VersionValue[] | undefined | 'unknown';
}

/** 모듈 하나에 적용할 부트스트랩과, 그 모듈이 조건부로만 실리는지다. */
interface ModuleBootstrap {
  readonly bootstrap: NestBootstrap;
  readonly conditional: boolean;
}

/** 추출하며 센, 조용히 빠질 수 있는 등록이다. */
interface NestGaps {
  /** `controllers`에 있지만 `@Controller()`를 읽지 못한 클래스 */
  readonly unreadControllers: Set<ts.ClassDeclaration>;
  /** 프로젝트가 정의한 데코레이터만 붙었거나 `@RequestMapping()`의 method를 읽지 못한 컨트롤러 메서드 */
  readonly unreadMethods: Set<ts.MethodDeclaration>;
}

/**
 * NestJS 라우트를 추출한다.
 *
 * @param project 프로젝트
 * @param nest 감지 결과
 * @param includeFile 분석할 파일인지
 * @returns 프레임워크 결과(어댑터의 dispatch 방식마다 하나)
 */
export function extractNestRoutes(project: NodeProject, nest: NonNullable<DetectedFrameworks['nest']>, includeFile: (path: string) => boolean): FrameworkRoutes[] {
  const files = [...project.files].filter(([path]) => includeFile(path)).map(([, sourceFile]) => sourceFile);
  const scan: NestScan = { project, checker: project.checker, files, writes: createWriteIndex(project.checker, () => files) };
  const modules = readNestModules(scan);
  const bootstraps = readNestBootstraps(scan, nest.adapters);
  const reach = reachOf(modules, bootstraps.apps);
  const modulePathOf = modulePathResolver(scan, modules, reach);
  const fallback: NestBootstrap = { globalPrefix: '', excluded: [], versioning: undefined, adapter: nest.adapters.length === 1 && nest.adapters[0] === 'fastify' ? 'fastify' : 'express', reordered: false, found: false };
  const gaps: NestGaps = { unreadControllers: new Set(), unreadMethods: new Set() };
  const routes: FlatRoute[] = [];
  for (const registration of controllerRegistrations(modules, bootstraps.apps, reach, fallback, modulePathOf)) {
    const controller = controllerOf(scan, registration.declaration);
    if (controller === undefined) gaps.unreadControllers.add(registration.declaration);
    else routes.push(...controllerRoutes(scan, controller, registration.modulePath, registration.bootstrap, nest, registration.conditional, gaps));
  }
  const notes = nestNotes(modules, bootstraps, reach, gaps);
  const ordered = routes.filter((route) => route.trailingSlash !== 'strict');
  const specific = routes.filter((route) => route.trailingSlash === 'strict');
  const results: FrameworkRoutes[] = [];
  // 라우트가 없을 때의 dispatch는 앱들의 어댑터(앱이 없으면 설치한 어댑터 패키지)로 정한다.
  const adapters = bootstraps.apps.length === 0 ? [fallback.adapter] : bootstraps.apps.map((app) => app.bootstrap.adapter);
  const emptyDispatch = adapters.every((adapter) => adapter === 'fastify') ? 'specificity' : 'registration-order';
  if (ordered.length > 0 || specific.length === 0) results.push({ framework: 'nest', dispatch: ordered.length === 0 ? emptyDispatch : 'registration-order', routes: ordered, provided: [], middlewareCount: 0, notes });
  if (specific.length > 0) results.push({ framework: 'nest', dispatch: 'specificity', routes: specific, provided: [], middlewareCount: 0, notes: results.length === 0 ? notes : [] });
  return results;
}

/** 컨트롤러 하나를 어떤 설정·모듈 경로로 등록하는지다. */
interface ControllerRegistration {
  readonly declaration: ts.ClassDeclaration;
  readonly modulePath: string | null;
  readonly bootstrap: NestBootstrap;
  conditional: boolean;
}

/**
 * 등록되는 컨트롤러를 모듈 순서대로 모은다. 같은 컨트롤러가 같은 설정·모듈 경로로 여러 모듈에 실리면(정적 모듈과 그 동적 모듈이
 * 정적 `controllers`를 함께 가진다) 한 번만 내고, 하나라도 조건 없이 실리면 조건 없는 등록이다.
 *
 * @param modules 모듈 그래프
 * @param apps 앱 목록
 * @param reach 도달 결과
 * @param fallback 앱이 없을 때의 설정
 * @param modulePathOf 모듈의 RouterModule 경로
 * @returns 등록 목록
 */
function controllerRegistrations(modules: NestModules, apps: readonly NestApp[], reach: NestReach, fallback: NestBootstrap, modulePathOf: (module: NestModule) => string | null): ControllerRegistration[] {
  const registrations: ControllerRegistration[] = [];
  const seen = new Map<ts.ClassDeclaration, ControllerRegistration[]>();
  for (const module of modules.all) {
    const applied = moduleBootstrap(module, modules, apps, reach, fallback);
    if (applied === undefined) continue;
    const modulePath = modulePathOf(module);
    for (const entry of module.controllers) {
      const conditional = applied.conditional || entry.conditional;
      const known = seen.get(entry.declaration) ?? [];
      const same = known.find((registration) => registration.modulePath === modulePath && bootstrapKey(registration.bootstrap) === bootstrapKey(applied.bootstrap));
      if (same !== undefined) {
        same.conditional &&= conditional;
        continue;
      }
      const registration: ControllerRegistration = { declaration: entry.declaration, modulePath, bootstrap: applied.bootstrap, conditional };
      seen.set(entry.declaration, [...known, registration]);
      registrations.push(registration);
    }
  }
  return registrations;
}

/** 앱에서 닿는 모듈을 읽은 결과다. */
interface NestReach {
  /** 앱(목록 순서)마다 닿는 모듈 → 조건부로만 닿는지 */
  readonly perApp: readonly ReadonlyMap<NestModule, boolean>[];
  /** 루트 모듈을 정하지 못한 앱 수 */
  readonly unresolvedRoots: number;
  /** 닿는 모듈을 끝까지 따라가지 못했으면 true(읽지 못한 루트·`imports`가 있다) */
  readonly incomplete: boolean;
}

/**
 * 앱마다 루트 모듈에서 `imports`를 따라 닿는 모듈을 모은다.
 *
 * @param modules 모듈 그래프
 * @param apps 앱 목록
 * @returns 도달 결과
 */
function reachOf(modules: NestModules, apps: readonly NestApp[]): NestReach {
  let unresolvedRoots = 0;
  let incomplete = false;
  const perApp = apps.map((app) => {
    const reached = new Map<NestModule, boolean>();
    const rootKey = app.root === undefined || ts.isSpreadElement(app.root) ? 'unknown' : modules.resolve(app.root);
    const root = rootKey === 'unknown' || rootKey === 'package' ? undefined : modules.moduleOf(rootKey);
    if (root === undefined) {
      unresolvedRoots += 1;
      incomplete = true;
      return reached;
    }
    const visit = (module: NestModule, conditional: boolean): void => {
      const known = reached.get(module);
      if (known !== undefined && (!known || conditional)) return;
      reached.set(module, conditional);
      if (module.unresolvedImportLists > 0) incomplete = true;
      for (const imported of module.imports) {
        const target = modules.moduleOf(imported.module);
        if (target === undefined) incomplete = true;
        else visit(target, conditional || imported.conditional);
      }
    };
    visit(root, false);
    return reached;
  });
  return { perApp, unresolvedRoots, incomplete };
}

/**
 * 모듈 하나에 적용할 부트스트랩을 정한다.
 *
 * - 앱이 없으면 접두사를 모르는 기본 설정이다(`found: false` → base).
 * - 테스트 모듈(`Test.createTestingModule()`)은 어느 앱 설정도 받지 않으므로 접두사를 모른다.
 * - 모듈에 닿는 앱들의 설정이 같으면 그 설정, 다르면 모르는 설정이다.
 * - 어느 앱에서도 닿지 않는 모듈은 등록되지 않는다. 다만 그래프를 끝까지 읽지 못했으면 읽지 못한 경로로 닿을 수 있어 조건부로 낸다.
 *
 * @param module 모듈
 * @param modules 모듈 그래프
 * @param apps 앱 목록
 * @param reach 도달 결과
 * @param fallback 앱이 없을 때의 설정
 * @returns 적용할 설정, 등록되지 않으면 undefined
 */
function moduleBootstrap(module: NestModule, modules: NestModules, apps: readonly NestApp[], reach: NestReach, fallback: NestBootstrap): ModuleBootstrap | undefined {
  if (apps.length === 0) return { bootstrap: fallback, conditional: false };
  const reaching = apps.flatMap((app, index) => {
    const conditional = reach.perApp[index]!.get(module);
    return conditional === undefined ? [] : [{ bootstrap: app.bootstrap, conditional }];
  });
  if (reaching.length > 0) return { bootstrap: mergedBootstrap(reaching.map((entry) => entry.bootstrap)), conditional: reaching.every((entry) => entry.conditional) };
  const unknown = { ...mergedBootstrap(apps.map((app) => app.bootstrap)), globalPrefix: undefined, excluded: undefined, versioning: 'unknown' as const };
  if (modules.testing.includes(module)) return { bootstrap: unknown, conditional: false };
  return reach.incomplete ? { bootstrap: mergedBootstrap(apps.map((app) => app.bootstrap)), conditional: true } : undefined;
}

/**
 * 여러 앱의 설정을 하나로 합친다. 모두 같으면 그 설정, 다르면 접두사·버전을 모르는 설정이다(어댑터도 다르면 모름).
 *
 * @param bootstraps 설정 목록(하나 이상)
 * @returns 합친 설정
 */
function mergedBootstrap(bootstraps: readonly NestBootstrap[]): NestBootstrap {
  const first = bootstraps[0]!;
  if (bootstraps.every((bootstrap) => bootstrapKey(bootstrap) === bootstrapKey(first))) return first;
  return {
    globalPrefix: undefined,
    excluded: undefined,
    versioning: 'unknown',
    adapter: bootstraps.every((bootstrap) => bootstrap.adapter === first.adapter) ? first.adapter : 'unknown',
    reordered: bootstraps.some((bootstrap) => bootstrap.reordered),
    found: true,
  };
}

/**
 * 설정이 같은지 비교할 열쇠다(`VERSION_NEUTRAL`과 undefined도 구별한다).
 *
 * @param bootstrap 설정
 * @returns 열쇠
 */
function bootstrapKey(bootstrap: NestBootstrap): string {
  return JSON.stringify(bootstrap, (_key, value: unknown) => (value === NEUTRAL ? { neutral: true } : value === undefined ? { missing: true } : value));
}

/**
 * 모듈의 RouterModule 경로를 앱별 도달성으로 정하는 함수를 만든다.
 *
 * `RouterModule.register()`의 경로는 그 호출을 `imports`에 둔 모듈이 앱에 실릴 때만 적용된다. 그래서 모듈에 닿는 앱마다 그 앱이
 * 싣는 모듈의 호출만 읽고, 닿는 앱들의 경로가 다르면 모르는 값이다. 실리는지 확실하지 않은 호출(조건부 import·조건부로 닿는 모듈,
 * 어느 모듈의 `imports`에도 달지 못한 호출, 그래프를 끝까지 읽지 못했을 때 닿지 않은 모듈의 호출)이 이름 붙인 모듈도 모른다.
 * 앱이 없거나 어느 앱에서도 닿지 않는 모듈(테스트 모듈, 읽지 못한 경로로 닿을 수 있는 모듈)은 프로젝트의 모든 호출을 읽는다.
 *
 * @param scan 문맥
 * @param modules 모듈 그래프
 * @param reach 도달 결과
 * @returns 모듈 → 경로(없으면 `''`, 확정하지 못했으면 null)
 */
function modulePathResolver(scan: NestScan, modules: NestModules, reach: NestReach): (module: NestModule) => string | null {
  const everywhere = memo(() => routerModulePaths(scan, modules.routerCalls.map((call) => ({ call, certain: true }))));
  const perApp = reach.perApp.map((reached) => memo(() => routerModulePaths(scan, appRouterSources(modules, reached, reach.incomplete))));
  return (module) => {
    const paths = perApp.filter((_, index) => reach.perApp[index]!.has(module)).map((pathsOf) => pathIn(module, pathsOf()));
    if (paths.length === 0) return pathIn(module, everywhere());
    return paths.every((path) => path === paths[0]) ? paths[0]! : null;
  };
}

/**
 * 앱 하나가 읽을 `RouterModule.register()` 호출과 그 확실함을 모은다.
 *
 * @param modules 모듈 그래프
 * @param reached 그 앱이 닿는 모듈 → 조건부로만 닿는지
 * @param incomplete 닿는 모듈을 끝까지 따라가지 못했는지
 * @returns 읽을 호출
 */
function appRouterSources(modules: NestModules, reached: ReadonlyMap<NestModule, boolean>, incomplete: boolean): RouterPathSource[] {
  const sources: RouterPathSource[] = [];
  const attributed = new Set<ts.CallExpression>();
  for (const module of modules.all) {
    const conditional = reached.get(module);
    for (const registration of module.routerRegistrations) {
      attributed.add(registration.call);
      if (conditional !== undefined) sources.push({ call: registration.call, certain: !conditional && !registration.conditional });
      else if (incomplete) sources.push({ call: registration.call, certain: false });
    }
  }
  for (const call of modules.routerCalls) {
    if (!attributed.has(call)) sources.push({ call, certain: false });
  }
  return sources;
}

/**
 * 값을 처음 쓸 때 한 번만 계산한다.
 *
 * @param compute 계산
 * @returns 값을 돌려주는 함수
 */
function memo<T>(compute: () => T): () => T {
  let value: { readonly current: T } | undefined;
  return () => (value ??= { current: compute() }).current;
}

/**
 * 읽은 모듈 경로에서 모듈 하나의 경로를 찾는다(동적 모듈은 바탕 클래스로 찾는다).
 *
 * @param module 모듈
 * @param modulePaths 읽은 모듈 경로
 * @returns 경로(없으면 `''`), 확정하지 못했으면 null
 */
function pathIn(module: NestModule, modulePaths: RouterModulePaths): string | null {
  if (modulePaths.unknown) return null;
  if (module.owner === undefined || !modulePaths.paths.has(module.owner)) return '';
  return modulePaths.paths.get(module.owner) ?? null;
}

/**
 * 조용히 빠질 수 있는 등록·설정을 limitation 문장으로 만든다.
 *
 * @param modules 모듈 그래프
 * @param bootstraps 부트스트랩 결과
 * @param reach 도달 결과
 * @param gaps 추출하며 센 공백
 * @returns 문장 목록
 */
function nestNotes(modules: NestModules, bootstraps: ReturnType<typeof readNestBootstraps>, reach: NestReach, gaps: NestGaps): string[] {
  const notes: string[] = [];
  if (bootstraps.apps.length === 0) notes.push('unresolved-route-prefix: no NestFactory.create() bootstrap was found in the project; the global prefix and versioning are unknown, so NestJS routes use pathAnchor base');
  if (bootstraps.unprovenConfigCalls > 0) {
    notes.push(`unresolved-route-prefix: ${bootstraps.unprovenConfigCalls} NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied to one NestFactory.create() application as its single unconditional setting; the global prefix or versioning is unknown, so affected routes use pathAnchor base`);
  }
  const unresolvedLists = modules.all.reduce((sum, module) => sum + module.unresolvedControllerLists, 0);
  if (unresolvedLists > 0) {
    notes.push(`route-coverage: ${unresolvedLists} NestJS module controllers list(s) could not be fully read statically; controllers registered only through the unread entries are missing`);
  }
  const unresolvedImports = modules.all.reduce((sum, module) => sum + module.unresolvedImportLists, 0) + reach.unresolvedRoots;
  if (unresolvedImports > 0) {
    notes.push(`route-coverage: ${unresolvedImports} NestJS module imports list(s) or root module(s) could not be fully read statically; controllers of modules reached only through the unread entries are reported as conditional or missing`);
  }
  if (gaps.unreadControllers.size > 0) {
    notes.push(`route-coverage: ${gaps.unreadControllers.size} class(es) listed in NestJS module controllers have no @Controller() decorator tsograph could read (for example a project wrapper built with applyDecorators()); their routes are missing`);
  }
  if (gaps.unreadMethods.size > 0) {
    notes.push(`route-coverage: ${gaps.unreadMethods.size} NestJS controller method(s) carry only decorators defined in the project (for example a wrapper around @Get()) or a request mapping whose method could not be read; routes they declare are missing`);
  }
  return notes;
}

/**
 * 데코레이터가 `@nestjs/common`의 이름이면 그 호출 식을 돌려준다.
 *
 * @param scan 문맥
 * @param decorator 데코레이터
 * @param names 이름 목록
 * @returns 이름과 호출 식
 */
function nestDecorator(scan: NestScan, decorator: ts.Decorator, names: readonly string[]): { name: string; call: ts.CallExpression | undefined } | undefined {
  const expression = decorator.expression;
  const callee = ts.isCallExpression(expression) ? expression.expression : expression;
  const binding = packageBindingOf(scan.checker, callee);
  if (binding?.module !== '@nestjs/common' || !names.includes(binding.name)) return undefined;
  return { name: binding.name, call: ts.isCallExpression(expression) ? expression : undefined };
}

/**
 * 노드의 데코레이터 목록이다.
 *
 * @param node 노드
 * @returns 데코레이터
 */
function decoratorsOf(node: ts.Node): readonly ts.Decorator[] {
  return ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : [];
}

/**
 * 클래스의 컨트롤러 정보를 읽는다. `@Controller()`가 자기에게 없으면 조상 클래스의 것을 쓴다 — Nest는 경로 메타데이터를
 * 프로토타입 사슬로 읽는다(`Reflect.getMetadata`).
 *
 * @param scan 문맥
 * @param node `controllers`에 든 클래스
 * @returns 컨트롤러 정보, `@Controller()`를 찾지 못하면 undefined
 */
function controllerOf(scan: NestScan, node: ts.ClassDeclaration): ControllerInfo | undefined {
  for (let current: ts.ClassDeclaration | undefined = node, depth = 0; current !== undefined && depth < 16; depth++) {
    const decorator = decoratorsOf(current).map((entry) => nestDecorator(scan, entry, ['Controller'])).find((entry) => entry !== undefined);
    if (decorator !== undefined) return controllerInfo(scan, node, decorator.call);
    current = baseClassOf(scan, current);
  }
  return undefined;
}

/**
 * 클래스가 상속한 프로젝트 클래스다.
 *
 * @param scan 문맥
 * @param node 클래스
 * @returns 조상 클래스 또는 undefined
 */
function baseClassOf(scan: NestScan, node: ts.ClassDeclaration): ts.ClassDeclaration | undefined {
  const heritage = node.heritageClauses?.find((clause) => clause.token === ts.SyntaxKind.ExtendsKeyword)?.types[0];
  const base = heritage === undefined ? undefined : declarationOf(scan.checker, heritage.expression);
  return base !== undefined && ts.isClassDeclaration(base) && scan.project.pathOf(base.getSourceFile()) !== undefined ? base : undefined;
}

/**
 * `@Controller(prefixOrOptions)` 인자를 읽는다. 옵션 객체의 속성은 찾음·없음·모름으로 읽어, 모르는 `path`는 dynamic 경로,
 * 모르는 `host`는 조건부 라우트, 모르는 `version`은 모르는 접두사가 되게 한다.
 *
 * @param scan 문맥
 * @param node 클래스
 * @param call 데코레이터 호출
 * @returns 컨트롤러 정보
 */
function controllerInfo(scan: NestScan, node: ts.ClassDeclaration, call: ts.CallExpression | undefined): ControllerInfo {
  const argument = call?.arguments[0];
  if (argument === undefined) return { node, paths: ['/'], hasHost: false, version: undefined };
  if (ts.isSpreadElement(argument)) return { node, paths: undefined, hasHost: true, version: 'unknown' };
  const options = objectLiteralOf(scan, argument);
  if (options === undefined) return { node, paths: stringList(scan, argument, '/'), hasHost: false, version: undefined };
  const path = optionProperty(scan, options, 'path');
  const version = optionProperty(scan, options, 'version');
  return {
    node,
    paths: path.kind === 'absent' ? ['/'] : path.kind === 'found' ? stringList(scan, path.expression, '/') : undefined,
    hasHost: optionProperty(scan, options, 'host').kind !== 'absent',
    version: version.kind === 'absent' ? undefined : version.kind === 'found' ? versionList(scan, version.expression) : 'unknown',
  };
}

/**
 * 클래스와 조상 클래스의 인스턴스 메서드를 등록 순서(자기 메서드 먼저, 같은 이름은 자식이 가린다)로 모은다. 정적 메서드는
 * 프로토타입에 없어 라우트가 되지 않는다. 이름이 문자열·리터럴 계산된 키인 메서드도 등록되고, 실행해야 이름을 아는 메서드는
 * 가림을 판정할 수 없어 그대로 둔다.
 *
 * @param scan 문맥
 * @param node 클래스
 * @returns 메서드 목록
 */
function methodsInOrder(scan: NestScan, node: ts.ClassDeclaration): ts.MethodDeclaration[] {
  const seen = new Set<string>();
  const methods: ts.MethodDeclaration[] = [];
  for (let current: ts.ClassDeclaration | undefined = node, depth = 0; current !== undefined && depth < 16; depth++) {
    for (const member of current.members) {
      if (!ts.isMethodDeclaration(member) || isStatic(member)) continue;
      const name = propertyKey(member.name);
      if (name !== undefined && seen.has(name)) continue;
      if (name !== undefined) seen.add(name);
      methods.push(member);
    }
    current = baseClassOf(scan, current);
  }
  return methods;
}

/**
 * 컨트롤러 하나의 라우트를 만든다.
 *
 * @param scan 문맥
 * @param controller 컨트롤러
 * @param modulePath RouterModule 모듈 경로(없으면 `''`, 확정하지 못했으면 null)
 * @param bootstrap 부트스트랩 설정
 * @param nest 감지 결과
 * @param conditional 조건부로만 등록되는지
 * @param gaps 추출하며 센 공백(갱신)
 * @returns 라우트 목록
 */
function controllerRoutes(scan: NestScan, controller: ControllerInfo, modulePath: string | null, bootstrap: NestBootstrap, nest: NonNullable<DetectedFrameworks['nest']>, conditional: boolean, gaps: NestGaps): FlatRoute[] {
  const routes: FlatRoute[] = [];
  const counter = { group: bootstrap.adapter === 'express' ? groupName('nest', scan.project, controller.node.name ?? controller.node) : undefined, next: 0 };
  for (const controllerPath of controller.paths ?? ['{dynamic}']) {
    for (const method of methodsInOrder(scan, controller.node)) {
      const mapping = mappingOf(scan, method);
      if (mapping === undefined) {
        if (hasProjectDecorator(scan, method)) gaps.unreadMethods.add(method);
        continue;
      }
      if (mapping === 'unread') {
        gaps.unreadMethods.add(method);
        continue;
      }
      const { verb, paths: methodPaths, node: pathNode } = mapping;
      const handler = handlerOf(scan, method);
      const methodVersion = methodVersionOf(scan, method);
      const index = counter.next;
      counter.next += 1;
      for (const methodPath of methodPaths ?? ['{dynamic}']) {
        for (const path of fullPaths(bootstrap, modulePath, controllerPath, methodPath, methodVersion ?? controller.version, verb)) {
          routes.push(nestRoute(bootstrap, nest, path, verb, handler, pathNode, counter.group === undefined ? undefined : { group: counter.group, index }, controller, controller.paths === undefined || methodPaths === undefined, conditional));
        }
      }
    }
  }
  return routes;
}

/** 메서드 하나의 요청 매핑이다. */
interface MethodMapping {
  readonly verb: string;
  /** 메서드 경로(읽지 못했으면 undefined) */
  readonly paths: readonly string[] | undefined;
  /** 위치로 쓸 노드(경로 인자, 없으면 데코레이터) */
  readonly node: ts.Node;
}

/**
 * 메서드의 요청 매핑을 읽는다. `@Get(path)` 류와 `@Sse(path)`(GET)는 첫 인자가 경로이고, `@RequestMapping({ path, method })`는
 * 객체에서 읽는다(기본 경로 `/`, 기본 method GET).
 *
 * @param scan 문맥
 * @param method 메서드
 * @returns 매핑, `@nestjs/common`의 매핑 데코레이터가 없으면 undefined, 있지만 method를 읽지 못했으면 'unread'
 */
function mappingOf(scan: NestScan, method: ts.MethodDeclaration): MethodMapping | 'unread' | undefined {
  for (const decorator of decoratorsOf(method)) {
    const found = nestDecorator(scan, decorator, [...Object.keys(MAPPING_DECORATORS), 'RequestMapping']);
    if (found === undefined) continue;
    const argument = found.call?.arguments[0];
    if (found.name === 'RequestMapping') return requestMappingOf(scan, argument, decorator);
    // `@Sse()`의 둘째 인자(method 옵션)는 읽지 않으므로 GET이라고 확정하지 않는다.
    if (found.name === 'Sse' && (found.call?.arguments.length ?? 0) > 1) return 'unread';
    const paths = argument === undefined ? ['/'] : ts.isSpreadElement(argument) ? undefined : stringList(scan, argument, '/');
    return { verb: MAPPING_DECORATORS[found.name]!, paths, node: argument ?? decorator };
  }
  return undefined;
}

/**
 * `@RequestMapping({ path, method })` 인자를 읽는다. method는 `RequestMethod.X`만 읽는다.
 *
 * @param scan 문맥
 * @param argument 인자(없으면 기본값)
 * @param decorator 데코레이터
 * @returns 매핑, method를 읽지 못했으면 'unread'
 */
function requestMappingOf(scan: NestScan, argument: ts.Expression | undefined, decorator: ts.Decorator): MethodMapping | 'unread' {
  if (argument === undefined) return { verb: 'GET', paths: ['/'], node: decorator };
  const options = ts.isSpreadElement(argument) ? undefined : objectLiteralOf(scan, argument);
  if (options === undefined) return 'unread';
  const methodLookup = optionProperty(scan, options, 'method');
  const member = methodLookup.kind === 'found' ? unwrap(methodLookup.expression) : undefined;
  const binding = member !== undefined && ts.isPropertyAccessExpression(member) ? packageBindingOf(scan.checker, member.expression) : undefined;
  const verb = methodLookup.kind === 'absent' ? 'GET'
    : binding?.module === '@nestjs/common' && binding.name === 'RequestMethod' ? REQUEST_METHODS[(member as ts.PropertyAccessExpression).name.text] : undefined;
  if (verb === undefined) return 'unread';
  const path = optionProperty(scan, options, 'path');
  if (path.kind === 'absent') return { verb, paths: ['/'], node: argument };
  return { verb, paths: path.kind === 'found' ? stringList(scan, path.expression, '/') : undefined, node: path.kind === 'found' ? path.expression : argument };
}

/**
 * 메서드에 프로젝트가 정의한(패키지에서 가져오지 않은) 데코레이터가 있는지 본다. 그런 데코레이터는 `applyDecorators(Get(…))`처럼
 * 요청 매핑을 감쌀 수 있다.
 *
 * @param scan 문맥
 * @param method 메서드
 * @returns 있으면 true
 */
function hasProjectDecorator(scan: NestScan, method: ts.MethodDeclaration): boolean {
  return decoratorsOf(method).some((decorator) => {
    let callee = unwrap(ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression);
    while (ts.isPropertyAccessExpression(callee)) callee = unwrap(callee.expression);
    return packageBindingOf(scan.checker, callee) === undefined;
  });
}

/**
 * 메서드의 핸들러 정보다. `@Next()` 매개변수가 있으면 다음 핸들러로 넘길 수 있다.
 *
 * @param scan 문맥
 * @param method 메서드
 * @returns 핸들러 정보
 */
function handlerOf(scan: NestScan, method: ts.MethodDeclaration): HandlerInfo {
  const path = scan.project.pathOf(method.getSourceFile())!;
  const usr = method.body === undefined ? undefined : scopeIdOf(method.body, path);
  const next = method.parameters.some((parameter) => decoratorsOf(parameter).some((decorator) => nestDecorator(scan, decorator, ['Next']) !== undefined));
  return { usr, qualifiedName: usr ?? scopeIdOf(method, path), inline: false, mayCallNext: next };
}

/**
 * 메서드의 `@Version()` 값이다.
 *
 * @param scan 문맥
 * @param method 메서드
 * @returns 버전 목록, 없음(undefined), 또는 'unknown'
 */
function methodVersionOf(scan: NestScan, method: ts.MethodDeclaration): readonly VersionValue[] | undefined | 'unknown' {
  const decorator = decoratorsOf(method).map((entry) => nestDecorator(scan, entry, ['Version'])).find((entry) => entry !== undefined);
  const argument = decorator?.call?.arguments[0];
  if (argument === undefined) return undefined;
  return ts.isSpreadElement(argument) ? 'unknown' : versionList(scan, argument);
}

/** 조립한 경로 하나다. */
interface NestPath {
  readonly text: string;
  readonly anchor: 'root' | 'base';
  readonly versionFiltered: boolean;
}

/**
 * `RoutePathFactory.create`로 경로를 조립한다.
 *
 * @param bootstrap 부트스트랩 설정
 * @param modulePath 모듈 경로(확정하지 못했으면 null)
 * @param controllerPath 컨트롤러 경로
 * @param methodPath 메서드 경로
 * @param version 버전(메서드 우선, 없으면 컨트롤러, 없으면 기본 버전)
 * @param verb method
 * @returns 경로 목록
 */
function fullPaths(bootstrap: NestBootstrap, modulePath: string | null, controllerPath: string, methodPath: string, version: readonly VersionValue[] | undefined | 'unknown', verb: string): NestPath[] {
  const versioning = bootstrap.versioning;
  // 전역 접두사 제외 목록을 읽지 못했으면 어느 경로가 접두사를 받는지 모르므로 접두사를 모르는 것과 같다.
  const unknownExclusion = bootstrap.globalPrefix !== undefined && bootstrap.globalPrefix !== '' && bootstrap.excluded === undefined;
  const unknownPrefix = bootstrap.globalPrefix === undefined || unknownExclusion || versioning === 'unknown' || version === 'unknown' || modulePath === null;
  const effectiveVersion = version ?? (typeof versioning === 'object' ? versioning.defaultVersion : undefined);
  let paths = [''];
  const versionFiltered = typeof versioning === 'object' && versioning.type === 'other' && effectiveVersion !== undefined;
  if (!unknownPrefix && typeof versioning === 'object' && versioning.type === 'uri' && effectiveVersion !== undefined && effectiveVersion !== 'unknown') {
    paths = effectiveVersion.map((entry) => (entry === NEUTRAL ? '' : `/${versioning.prefix}${entry}`));
  }
  const concat = (base: string, fragment: string): string => stripEndSlash(base) + addLeadingSlash(fragment);
  for (const fragment of [modulePath ?? '', controllerPath, methodPath]) {
    const normalized = addLeadingSlash(fragment);
    if (normalized !== '') paths = paths.map((path) => concat(path, normalized));
  }
  if (!unknownPrefix && bootstrap.globalPrefix !== '') {
    const versionPrefixes = typeof versioning === 'object' && versioning.type === 'uri' && effectiveVersion !== undefined && effectiveVersion !== 'unknown'
      ? effectiveVersion.filter((entry): entry is string => entry !== NEUTRAL).map((entry) => `/${versioning.prefix}${entry}`)
      : [];
    paths = paths.map((path) => (isExcluded(bootstrap, truncateVersion(path, versionPrefixes), verb) ? path : stripEndSlash(bootstrap.globalPrefix!) + path));
  }
  return [...new Set(paths.map((path) => {
    const lead = addLeadingSlash(path === '' ? '/' : path);
    return lead !== '/' ? stripEndSlash(lead) : lead;
  }))].map((text) => ({ text, anchor: unknownPrefix || !bootstrap.found ? 'base' : 'root', versionFiltered }));
}

/**
 * 제외 비교 전에 URI 버전 접두사를 뗀다(`truncateVersionPrefixFromPath`: 앞에서 맞는 첫 버전 접두사를 한 번 지운다).
 *
 * @param path 경로
 * @param versionPrefixes `/<prefix><version>` 목록
 * @returns 뗀 경로
 */
function truncateVersion(path: string, versionPrefixes: readonly string[]): string {
  let result = path;
  for (const prefix of versionPrefixes) {
    if (result.startsWith(prefix)) result = result.replace(prefix, '');
  }
  return result;
}

/**
 * 전역 접두사 제외 경로에 걸리는지 본다. 리터럴만 받으므로 문자열로 비교하되, Nest가 제외 경로를 `pathToRegexp(path)`
 * 기본값(`sensitive: false`)으로 컴파일해 대소문자를 가리지 않으므로(`middleware/utils.js` `mapToExcludeRoute`,
 * `router/utils/exclude-route.util.js` `isRouteExcluded`) 소문자로 맞춰 비교한다.
 *
 * @param bootstrap 부트스트랩 설정
 * @param path 접두사 전 경로
 * @param verb method
 * @returns 제외면 true
 */
function isExcluded(bootstrap: NestBootstrap, path: string, verb: string): boolean {
  const target = normalizeNestPath(path).toLowerCase();
  return (bootstrap.excluded ?? []).some((entry) => (entry.method === undefined || entry.method === verb) && target === entry.path.toLowerCase());
}

/**
 * Nest `addLeadingSlash`다.
 *
 * @param path 경로
 * @returns 앞 슬래시를 붙인 경로
 */
function addLeadingSlash(path: string): string {
  if (path === '') return '';
  return path.startsWith('/') || path.startsWith('{/') ? path : `/${path}`;
}

/**
 * Nest `stripEndSlash`다.
 *
 * @param path 경로
 * @returns 끝 슬래시를 뗀 경로
 */
function stripEndSlash(path: string): string {
  return path.endsWith('/') ? path.slice(0, -1) : path;
}

/**
 * Nest 11·12 Express 어댑터의 `LegacyRouteConverter.tryConvert`를 옮긴다.
 *
 * @param route 경로
 * @returns 바꾼 경로
 */
export function convertLegacyRoute(route: string): string {
  const withLeading = route.startsWith('/') ? route : `/${route}`;
  const normalized = route.endsWith('/') ? withLeading : `${withLeading}/`;
  if (normalized.endsWith('/(.*)/')) return route.replace('(.*)', '{*path}');
  if (normalized.endsWith('/*/')) return route.replace('*', '{*path}');
  if (normalized.endsWith('/+/')) return route.replace('/+', '/*path');
  if (normalized.includes('/*/')) return route.replaceAll(/\/\*(?=\/)/gu, (_match, offset: number) => `/*path${offset}`);
  return route;
}

/**
 * 조립한 경로 하나를 어댑터 문법으로 컴파일해 라우트로 만든다.
 *
 * @param bootstrap 부트스트랩 설정
 * @param nest 감지 결과
 * @param path 조립한 경로
 * @param verb method
 * @param handler 핸들러
 * @param locationNode 위치 노드
 * @param order 순서
 * @param controller 컨트롤러
 * @param dynamicSource 컨트롤러·메서드 경로를 확정하지 못했는지
 * @param conditional 조건부로만 등록되는지
 * @returns 라우트
 */
function nestRoute(
  bootstrap: NestBootstrap,
  nest: NonNullable<DetectedFrameworks['nest']>,
  path: NestPath,
  verb: string,
  handler: HandlerInfo,
  locationNode: ts.Node,
  order: { group: string; index: number } | undefined,
  controller: ControllerInfo,
  dynamicSource: boolean,
  conditional: boolean,
): FlatRoute {
  // 어댑터를 모르면 경로 문법도 끝 슬래시·대소문자 규칙도 모르므로 경로를 dynamic으로 낸다.
  const adapter = bootstrap.adapter;
  const compiled: CompiledPath = dynamicSource || adapter === 'unknown' ? { kind: 'dynamic', reason: 'non-literal', prefixes: undefined } : compileNestPath(adapter, nest.expressMajor, path.text);
  const narrowed = controller.hasHost || path.versionFiltered;
  const orderable = order !== undefined && !handler.mayCallNext && !narrowed && !bootstrap.reordered && !conditional;
  const express = adapter === 'express';
  return {
    handler,
    unsupportedMethods: CONTRACT_METHODS.has(verb) ? [] : [verb],
    methods: CONTRACT_METHODS.has(verb) ? [verb as RouteDeclMethod] : [],
    path: compiled,
    rawPath: path.text,
    anchor: path.anchor,
    locationNode,
    order: orderable ? order : undefined,
    trailingSlash: express ? 'optional' : adapter === 'fastify' ? 'strict' : undefined,
    caseInsensitive: express,
    narrowed,
    conditional,
  };
}

/**
 * 어댑터 문법으로 컴파일한다.
 *
 * @param adapter 어댑터
 * @param expressMajor Express 주 버전(Nest 주 버전에서 정함)
 * @param path 경로
 * @returns 컴파일 결과
 */
function compileNestPath(adapter: 'express' | 'fastify', expressMajor: number | undefined, path: string): CompiledPath {
  if (adapter === 'fastify') return compileFindMyWayPath(path, { ignoreTrailingSlash: false, ignoreDuplicateSlashes: false });
  if (expressMajor === 4) return compileExpress4Path(path, false);
  if (expressMajor === 5) return compilePte8Path(convertLegacyRoute(path), true);
  const four = compileExpress4Path(path, false);
  const five = compilePte8Path(convertLegacyRoute(path), true);
  return JSON.stringify(four) === JSON.stringify(five) ? four : { kind: 'dynamic', reason: 'unsupported-syntax', prefixes: undefined };
}
