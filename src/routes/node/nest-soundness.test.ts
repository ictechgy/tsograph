/**
 * NestJS 추출이 "읽지 못함"을 "없음"·기본값으로 확정하지 않는지 검사한다(감사에서 재현한 모양을 합성 프로젝트로 줄인 것).
 *
 * 허용하는 결과는 실제 Nest가 등록하는 경로와 같은 정적 사실, 또는 dynamic·`pathAnchor: "base"`·조건부와 그 limitation뿐이다.
 * 주석의 "실제"는 감사 보고서가 NestJS 11에서 실행해 확인한 경로다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { factLines, limitationsWith, type NodeDocumentView, packageJson, scanNodeProject } from './testing.test.ts';

/** `NestFactory.create(AppModule)`만 하는 부트스트랩이다. */
const PLAIN_MAIN = "import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module.js';\nexport async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  await app.listen(3000);\n}\n";

/**
 * Nest 프로젝트 하나를 스캔한다(Express 어댑터, Nest 11).
 *
 * @param files 소스 파일
 * @param dependencies 추가 의존성
 * @returns 문서
 */
function scanNest(files: Record<string, string>, dependencies: Record<string, string> = {}): Promise<NodeDocumentView> {
  return scanNodeProject({ 'package.json': packageJson({ '@nestjs/core': '11.1.0', '@nestjs/common': '11.1.0', ...dependencies }), ...files });
}

/**
 * 컨트롤러 하나(`@Controller('u')`의 `GET me`)와 그것만 등록한 `AppModule`이다.
 *
 * @returns 소스 파일
 */
function singleController(): Record<string, string> {
  return {
    'src/u.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('u')\nexport class UController {\n  @Get('me')\n  me() { return 'm'; }\n}\n",
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { UController } from './u.controller.js';\n@Module({ controllers: [UController] })\nexport class AppModule {}\n",
  };
}

/**
 * `AppModule`을 만든 뒤 주어진 줄로 앱을 설정하는 `main.ts`다.
 *
 * @param lines `bootstrap()` 본문
 * @param prelude 함수 밖에 둘 줄
 * @returns 소스
 */
function mainWith(lines: readonly string[], prelude: readonly string[] = []): string {
  return ["import { NestFactory } from '@nestjs/core';", "import { type INestApplication, VersioningType, RequestMethod } from '@nestjs/common';", "import { AppModule } from './app.module.js';", ...prelude, 'export async function bootstrap() {', ...lines.map((line) => `  ${line}`), '}', ''].join('\n');
}

test('Nest 앱 설정은 도우미 함수·나눠 쓴 대입·별칭·이어 부른 호출을 따라가 접두사와 버전을 붙인다', async () => {
  const cases: [string, string][] = [
    // 실제 `/api/v1/u/me`. 예전에는 도우미 안의 설정을 버리고 `/u/me`를 root로 냈다.
    [mainWith(['const app = await NestFactory.create(AppModule);', 'configure(app);', 'await app.listen(3000);'], ["function configure(app: INestApplication) { app.setGlobalPrefix('api'); app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' }); }"]), 'GET root /api/v1/u/me optional #0 ci'],
    // 실제 `/api/u/me`(버전 없는 컨트롤러는 `enableVersioning()` 기본 URI 버전에서도 버전 조각이 없다).
    [mainWith(['let app: INestApplication;', 'app = await NestFactory.create(AppModule);', "app.setGlobalPrefix('api');", 'app.enableVersioning();']), 'GET root /api/u/me optional #0 ci'],
    [mainWith(['const app = await NestFactory.create(AppModule);', 'const alias = app;', "alias.setGlobalPrefix('v1');"]), 'GET root /v1/u/me optional #0 ci'],
    [mainWith(["(await NestFactory.create(AppModule)).setGlobalPrefix('api').enableVersioning({ type: VersioningType.URI, defaultVersion: '2' });"]), 'GET root /api/v2/u/me optional #0 ci'],
    [mainWith(['const app = await make();', "app.setGlobalPrefix('made');"], ['async function make() { return await NestFactory.create(AppModule); }']), 'GET root /made/u/me optional #0 ci'],
    [mainWith(["await NestFactory.create(AppModule).then((app) => { app.setGlobalPrefix('then'); return app.listen(3000); });"]), 'GET root /then/u/me optional #0 ci'],
  ];
  for (const [main, expected] of cases) {
    const document = await scanNest({ ...singleController(), 'src/main.ts': main });
    assert.deepEqual(factLines(document), [expected], main);
    assert.equal(limitationsWith(document, 'unresolved-route-prefix:').length, 0, main);
  }
});

test('조건부·귀속하지 못한·거듭 부른 Nest 설정 호출은 접두사를 확정하지 않고 base로 낸다', async () => {
  const mains = [
    // 환경에 따라 `/api/u/me` 또는 `/u/me`다.
    mainWith(['const app = await NestFactory.create(AppModule);', "if (process.env.P) app.setGlobalPrefix('api');"]),
    mainWith(['const app = await NestFactory.create(AppModule);', "if (process.env.SKIP) return;", "app.setGlobalPrefix('api');"]),
    mainWith(['const app = await NestFactory.create(AppModule);', "if (process.env.P) configure(app);"], ["function configure(app: INestApplication) { app.setGlobalPrefix('api'); }"]),
    // 수신자가 어느 앱인지 풀지 못한 설정 호출이 있으면 "설정 없음"으로 읽지 않는다.
    mainWith(['const holder = { app: await NestFactory.create(AppModule) };', "holder.app.setGlobalPrefix('api');"]),
    mainWith(['const app = await NestFactory.create(AppModule);', "app.setGlobalPrefix('a');", "app.setGlobalPrefix('b');"]),
    mainWith(['const app = await NestFactory.create(AppModule);', 'app.setGlobalPrefix(process.env.PREFIX as string);']),
    mainWith(['const app = await NestFactory.create(AppModule);', 'app.enableVersioning({ ...versioning });'], ["const versioning = { type: VersioningType.URI, defaultVersion: '1' };", 'versioning.defaultVersion = process.env.V as string;']),
  ];
  for (const main of mains) {
    const document = await scanNest({ ...singleController(), 'src/main.ts': main });
    assert.deepEqual(factLines(document), ['GET base /u/me optional #0 ci'], main);
    assert.ok(limitationsWith(document, 'unresolved-route-prefix:').length >= 1, main);
  }
  const unattributed = await scanNest({ ...singleController(), 'src/main.ts': mains[3]! });
  assert.equal(limitationsWith(unattributed, 'unresolved-route-prefix: 1 NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied').length, 1);
});

test('Nest 앱이 여럿이면 설정을 앱마다 따로 적용하고, 같은 모듈에 닿는 앱들의 설정이 다르면 base로 낸다', async () => {
  const controllers = {
    'src/a.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('alpha')\nexport class AlphaController {\n  @Get()\n  a() { return 'a'; }\n}\n",
    'src/b.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('beta')\nexport class BetaController {\n  @Get()\n  b() { return 'b'; }\n}\n",
    'src/modules.ts': "import { Module } from '@nestjs/common';\nimport { AlphaController } from './a.controller.js';\nimport { BetaController } from './b.controller.js';\n@Module({ controllers: [AlphaController] })\nexport class First {}\n@Module({ controllers: [BetaController] })\nexport class Second {}\n",
  };
  const main = (second: string): string => ["import { NestFactory } from '@nestjs/core';", "import { First, Second } from './modules.js';", 'export async function bootstrap() {', '  const first = await NestFactory.create(First);', "  first.setGlobalPrefix('v1');", `  const second = await NestFactory.create(${second});`, '  await Promise.all([first.listen(3000), second.listen(3001)]);', '}', ''].join('\n');
  // 실제 `/v1/alpha`와 `/beta`. 예전에는 첫 앱의 접두사를 둘째 앱에도 붙여 `/v1/beta`를 냈다.
  assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': main('Second') })), ['GET root /beta optional #0 ci', 'GET root /v1/alpha optional #0 ci']);
  // 같은 모듈을 설정이 다른 두 앱이 싣는다(`/v1/alpha`와 `/alpha`): 어느 접두사인지 하나로 정할 수 없다.
  const shared = await scanNest({ ...controllers, 'src/main.ts': main('First') });
  assert.deepEqual(factLines(shared), ['GET base /alpha optional #0 ci']);
  // 한 변수가 두 앱을 차례로 담으면 그 변수에 대한 설정이 어느 앱의 것인지 가리지 못한다.
  const reused = await scanNest({ ...controllers, 'src/main.ts': ["import { NestFactory } from '@nestjs/core';", "import { First, Second } from './modules.js';", 'export async function bootstrap() {', '  let app = await NestFactory.create(First);', "  app.setGlobalPrefix('v1');", '  app = await NestFactory.create(Second);', '}', ''].join('\n') });
  assert.deepEqual(factLines(reused), ['GET base /alpha optional #0 ci', 'GET base /beta optional #0 ci']);
});

test('앱을 다시 담은 별칭과 조건부로 부르는 클로저의 Nest 설정은 한 앱의 접두사로 확정하지 않는다', async () => {
  const controllers = {
    'src/a.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class AController {\n  @Get('x')\n  x() { return 'a'; }\n}\n",
    'src/b.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('b')\nexport class BController {\n  @Get('x')\n  x() { return 'b'; }\n}\n",
    'src/modules.ts': "import { Module } from '@nestjs/common';\nimport { AController } from './a.controller.js';\nimport { BController } from './b.controller.js';\n@Module({ controllers: [AController] })\nexport class First {}\n@Module({ controllers: [BController] })\nexport class Second {}\n",
  };
  const main = (lines: readonly string[]): string => ["import { NestFactory } from '@nestjs/core';", "import { First, Second } from './modules.js';", 'declare const flag: boolean;', 'export async function bootstrap() {', '  const a = await NestFactory.create(First);', '  const b = await NestFactory.create(Second);', ...lines.map((line) => `  ${line}`), '}', ''].join('\n');
  const unproven = 'unresolved-route-prefix: 1 NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied';
  // 실제 Nest 11(재검토 H5): `/a/x`와 `/v1/b/x`. 예전에는 `active`가 거친 두 앱 모두에 `v1`을 붙여 `/v1/a/x`를 냈다.
  const alias = await scanNest({ ...controllers, 'src/main.ts': main(['let active = a;', 'active = b;', "active.setGlobalPrefix('v1');"]) });
  assert.deepEqual(factLines(alias), ['GET base /a/x optional #0 ci', 'GET base /b/x optional #0 ci']);
  assert.equal(limitationsWith(alias, 'unresolved-route-prefix: 2 NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied').length, 1);
  // 다시 담은 별칭에서 이어진 바인딩(도우미의 매개변수)도 어느 앱인지 모른다.
  const forwarded = await scanNest({ ...controllers, 'src/main.ts': main(['let active = a;', 'active = b;', 'configure(active);', "function configure(app: { setGlobalPrefix(prefix: string): void }) { app.setGlobalPrefix('v1'); }"]) });
  assert.deepEqual(factLines(forwarded), ['GET base /a/x optional #0 ci', 'GET base /b/x optional #0 ci']);
  // 초기값 없이 선언하고 한 번 대입한 변수는 하나만 담는다.
  const single = await scanNest({ ...controllers, 'src/main.ts': main(['let active: typeof a;', 'active = b;', "active.setGlobalPrefix('v1');"]) });
  assert.deepEqual(factLines(single), ['GET root /a/x optional #0 ci', 'GET root /v1/b/x optional #0 ci']);
  // 조건부로 부르는 클로저의 설정은 꺼진 실행에서 적용되지 않는다. 예전에는 `/api/a/x`를 확정했다.
  for (const lines of [["const cfg = () => a.setGlobalPrefix('api');", 'if (flag) cfg();'], ["const cfg = () => a.setGlobalPrefix('api');"], ["const cfg = () => a.setGlobalPrefix('api');", 'setTimeout(cfg, 0);'], ["const cfg = () => a.setGlobalPrefix('api');", 'cfg();', 'cfg();']]) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main(lines) });
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci', 'GET root /b/x optional #0 ci'], lines.join(' '));
    assert.equal(limitationsWith(document, unproven).length, 1, lines.join(' '));
  }
  // 클로저 안에서 앱을 지역 별칭에 옮겨 담거나 이어 부른 호출 끝에서 설정해도 같다(재검토 2차 H5). 예전에는 수신자가 지역 변수이거나
  // 식별자가 아니라는 것만 보고 실행된 것으로 읽어 `/api/a/x`를 확정했다(실제 Nest 11: flag가 꺼지면 `/a/x`).
  const aliased = [
    "const cfg = () => { const alias = a; alias.setGlobalPrefix('api'); };",
    "const cfg = () => { const one = a; const two = one; two.setGlobalPrefix('api'); };",
    "const cfg = () => { let alias: typeof a; alias = a; alias.setGlobalPrefix('api'); };",
    "const cfg = () => { a.useGlobalPipes().setGlobalPrefix('api'); };",
    "const cfg = () => { a.enableCors().enableVersioning(); };",
  ];
  for (const closure of aliased) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main([closure, 'if (flag) cfg();']) });
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci', 'GET root /b/x optional #0 ci'], closure);
    assert.equal(limitationsWith(document, unproven).length, 1, closure);
  }
  for (const closure of aliased.slice(0, 4)) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main([closure, 'cfg();']) });
    assert.deepEqual(factLines(document), ['GET root /api/a/x optional #0 ci', 'GET root /b/x optional #0 ci'], closure);
  }
  // 조건 없이 한 번 부르는 클로저와, 앱을 만든 함수 안에서 바깥 변수에 담아 설정한 앱은 그대로 읽는다.
  const once = await scanNest({ ...controllers, 'src/main.ts': main(["const cfg = () => a.setGlobalPrefix('api');", 'cfg();']) });
  assert.deepEqual(factLines(once), ['GET root /api/a/x optional #0 ci', 'GET root /b/x optional #0 ci']);
  const outer = ["import { NestFactory } from '@nestjs/core';", "import { First } from './modules.js';", 'let app: Awaited<ReturnType<typeof NestFactory.create>>;', 'export async function bootstrap() {', '  app = await NestFactory.create(First);', "  app.setGlobalPrefix('api');", '}', ''].join('\n');
  assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': outer })), ['GET root /api/a/x optional #0 ci']);
});

test('앱이 싣지 않는 모듈의 RouterModule 경로와 동적 모듈 컨트롤러를 실리는 모듈에 섞지 않는다', async () => {
  const controllers = "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class AController {\n  @Get('x')\n  x() { return 'a'; }\n}\n@Controller('b')\nexport class BController {\n  @Get('x')\n  x() { return 'b'; }\n}\n";
  const project = (modules: readonly string[], root: string): Record<string, string> => ({
    'src/controllers.ts': controllers,
    'src/modules.ts': ["import { Module } from '@nestjs/common';", "import { RouterModule } from '@nestjs/core';", "import { AController, BController } from './controllers.js';", 'declare const flag: boolean;', ...modules, ''].join('\n'),
    'src/main.ts': ["import { NestFactory } from '@nestjs/core';", `import { ${root} } from './modules.js';`, 'export async function bootstrap() {', `  const app = await NestFactory.create(${root});`, '  await app.listen(3000);', '}', ''].join('\n'),
  });
  const first = '@Module({ controllers: [AController] })\nexport class First {}';
  const routing = "RouterModule.register([{ path: 'debug', module: First }])";
  // 실제 Nest 11(재검토 H6): `First`만 부팅하면 `/a/x`다. 예전에는 쓰지 않는 모듈의 RouterModule 경로를 붙여 `/debug/a/x`를 냈다.
  const unused = await scanNest(project([first, `@Module({ imports: [First, ${routing}] })\nexport class Unused {}`], 'First'));
  assert.deepEqual(factLines(unused), ['GET root /a/x optional #0 ci']);
  assert.equal(limitationsWith(unused, 'unresolved-route-prefix:').length, 0);
  // 그 모듈을 부팅하면 경로가 붙는다(직접 쓴 호출과 바뀌지 않는 변수에 담은 호출).
  const booted = (modules: readonly string[]): Record<string, string> => project(modules, 'Root');
  assert.deepEqual(factLines(await scanNest(booted([first, `@Module({ imports: [First, ${routing}] })\nexport class Root {}`]))), ['GET root /debug/a/x optional #0 ci']);
  assert.deepEqual(factLines(await scanNest(booted([first, `const routes = ${routing};`, '@Module({ imports: [First, routes] })\nexport class Root {}']))), ['GET root /debug/a/x optional #0 ci']);
  // 조건부로만 import한 RouterModule과, 어느 모듈의 imports에도 달지 못한 호출이 이름 붙인 모듈은 경로를 모른다.
  for (const modules of [[first, `@Module({ imports: [First, ...(flag ? [${routing}] : [])] })\nexport class Root {}`], [first, `export function routes() { return ${routing}; }`, '@Module({ imports: [First] })\nexport class Root {}']]) {
    const document = await scanNest(booted(modules));
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci'], modules.join(' '));
    assert.equal(limitationsWith(document, 'unresolved-route-prefix:').length, 1, modules.join(' '));
  }
  // 실제 Nest 11: Root가 정적 `Feature`만 import하면 `/b/x`는 없다. 예전에는 쓰지 않는 모듈이 import한 동적 모듈의 컨트롤러를 정적 모듈에 합쳤다.
  const feature = '@Module({ controllers: [AController] })\nexport class Feature {\n  static debug() { return { module: Feature, controllers: [BController] }; }\n}';
  const dynamicUnused = await scanNest(booted([feature, '@Module({ imports: [Feature] })\nexport class Root {}', '@Module({ imports: [Feature.debug()] })\nexport class Unused {}']));
  assert.deepEqual(factLines(dynamicUnused), ['GET root /a/x optional #0 ci']);
  assert.equal(limitationsWith(dynamicUnused, 'route-coverage:').length, 0);
  // 동적 모듈을 import하면 정적 메타데이터와 돌려준 메타데이터의 컨트롤러가 모두 실리고, 정적 모듈과 함께 import해도 한 번만 낸다.
  const both = ['GET root /a/x optional #0 ci', 'GET root /b/x optional #0 ci'];
  assert.deepEqual(factLines(await scanNest(booted([feature, '@Module({ imports: [Feature.debug()] })\nexport class Root {}']))), both);
  assert.deepEqual(factLines(await scanNest(booted([feature, '@Module({ imports: [Feature, Feature.debug()] })\nexport class Root {}']))), both);
  // RouterModule 경로는 모듈 클래스로 찾으므로 동적 모듈에도 붙는다.
  assert.deepEqual(factLines(await scanNest(booted([feature, "@Module({ imports: [Feature.debug(), RouterModule.register([{ path: 'm', module: Feature }])] })\nexport class Root {}"]))), ['GET root /m/a/x optional #0 ci', 'GET root /m/b/x optional #0 ci']);
});

test('Nest HTTP 어댑터는 변수에 담은 FastifyAdapter와 타입 인자로도 정하고, 정하지 못하면 경로를 dynamic으로 낸다', async () => {
  const fastify = { '@nestjs/platform-fastify': '11.1.0' };
  const main = (create: readonly string[]): string => ["import { NestFactory } from '@nestjs/core';", "import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';", "import { AppModule } from './app.module.js';", 'export async function bootstrap(given: unknown) {', ...create.map((line) => `  ${line}`), '  await app.listen(3000);', '}', ''].join('\n');
  // 예전에는 인라인 `new FastifyAdapter()`만 알아봐, 변수에 담으면 Express 규칙(끝 슬래시 선택·대소문자 무시·등록 순서)으로 냈다.
  for (const create of [['const adapter = new FastifyAdapter();', 'const app = await NestFactory.create(AppModule, adapter);'], ['const app = await NestFactory.create<NestFastifyApplication>(AppModule, given as never);']]) {
    const document = await scanNest({ ...singleController(), 'src/main.ts': main(create) }, fastify);
    assert.deepEqual(factLines(document), ['GET root /u/me strict'], create.join(' '));
    assert.equal(document.dispatch, 'specificity');
  }
  const unknown = await scanNest({ ...singleController(), 'src/main.ts': main(['const app = await NestFactory.create(AppModule, given as never);']) }, fastify);
  assert.deepEqual(factLines(unknown), ['GET root /u/me - dynamic']);
  // Fastify 어댑터 패키지가 없으면 읽지 못한 둘째 인자는 옵션이다.
  const options = await scanNest({ ...singleController(), 'src/main.ts': main(['const app = await NestFactory.create(AppModule, given as never);']).replace("import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';\n", '') });
  assert.deepEqual(factLines(options), ['GET root /u/me optional ci']);
});

test('@Controller 옵션의 축약·문자열 키·전개를 실제 값으로 읽고, 읽지 못하면 dynamic·narrowed·base로 낸다', async () => {
  const project = (controller: readonly string[], main = PLAIN_MAIN): Record<string, string> => ({
    'src/c.controller.ts': ["import { Controller, Get } from '@nestjs/common';", ...controller, 'export class CController {', "  @Get('x')", "  x() { return 'x'; }", '}', ''].join('\n'),
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { CController } from './c.controller.js';\n@Module({ controllers: [CController] })\nexport class AppModule {}\n",
    'src/main.ts': main,
  });
  const versioned = mainWith(['const app = await NestFactory.create(AppModule);', 'app.enableVersioning({ type: VersioningType.URI });']);
  const cases: [readonly string[], string, string][] = [
    // 실제 `/orders/x`. 예전에는 축약 속성을 "path 없음"으로 읽어 `/x`를 냈다.
    [["const path = 'orders';", '@Controller({ path })'], PLAIN_MAIN, 'GET root /orders/x optional #0 ci'],
    [["@Controller({ 'path': 'quoted' })"], PLAIN_MAIN, 'GET root /quoted/x optional #0 ci'],
    // 실제 `/spread/x`이고 host 조건이 붙는다.
    [["const base = { path: 'spread', host: 'admin.example.test' };", '@Controller({ ...base })'], PLAIN_MAIN, 'GET root /spread/x optional ci narrowed'],
    [['@Controller({ path: \'users\', "host": \'admin.example.test\' })'], PLAIN_MAIN, 'GET root /users/x optional ci narrowed'],
    // 실제 `/v2/users/x`.
    [["const path = 'users';", "const version = '2';", '@Controller({ path, version })'], versioned, 'GET root /v2/users/x optional #0 ci'],
    [["const options = { path: 'held' };", '@Controller(options)'], PLAIN_MAIN, 'GET root /held/x optional #0 ci'],
    // 전개한 객체를 읽지 못하면 path·host·version 모두 모른다.
    [['declare const base: { path: string };', '@Controller({ ...base })'], PLAIN_MAIN, 'GET base /{dynamic}/x - dynamic ci narrowed'],
    [["let path = 'a';", "if (process.env.P) path = 'b';", '@Controller({ path })'], PLAIN_MAIN, 'GET root /{dynamic}/x - dynamic #0 ci'],
    [["const options = { path: 'held' };", "options.path = 'changed';", '@Controller(options)'], PLAIN_MAIN, 'GET root /{dynamic}/x - dynamic #0 ci'],
  ];
  for (const [controller, main, expected] of cases) {
    assert.deepEqual(factLines(await scanNest(project(controller, main))), [expected], controller.join(' '));
  }
});

test('전역 접두사 exclude와 RouterModule 경로를 변수·축약으로 써도 읽고, 읽지 못하면 base로 낸다', async () => {
  const health = {
    'src/h.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('health')\nexport class HController {\n  @Get()\n  check() { return 'ok'; }\n}\n",
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { HController } from './h.controller.js';\n@Module({ controllers: [HController] })\nexport class AppModule {}\n",
  };
  // 실제 `/health`. 예전에는 축약한 `exclude`를 빈 목록으로 읽어 `/api/health`를 냈다.
  const excluded = await scanNest({ ...health, 'src/main.ts': mainWith(['const app = await NestFactory.create(AppModule);', "app.setGlobalPrefix('api', { exclude });"], ["const exclude = ['health'];"]) });
  assert.deepEqual(factLines(excluded), ['GET root /health optional #0 ci']);
  const mutated = await scanNest({ ...health, 'src/main.ts': mainWith(['const app = await NestFactory.create(AppModule);', "app.setGlobalPrefix('api', { exclude });"], ["const exclude = ['health'];", "exclude.push('other');"]) });
  assert.deepEqual(factLines(mutated), ['GET base /health optional #0 ci']);

  const feature = (register: string, prelude = ''): Record<string, string> => ({
    'src/a.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller({ 'path': 'users' })\nexport class ControllerA {\n  @Get('name')\n  echo() { return 'A'; }\n}\n",
    'src/app.module.ts': ["import { Module } from '@nestjs/common';", "import { RouterModule } from '@nestjs/core';", "import { ControllerA } from './a.controller.js';", '@Module({ controllers: [ControllerA] })', 'export class Feature {}', prelude, `@Module({ imports: [Feature, RouterModule.register(${register})] })`, 'export class AppModule {}', ''].join('\n'),
    'src/main.ts': PLAIN_MAIN,
  });
  // 실제 `/api/users/name`. 예전에는 변수에 담은 routes와 문자열 키 path를 읽지 못해 `/name`을 root로 냈다.
  assert.deepEqual(factLines(await scanNest(feature('routes', "const routes = [{ path: 'api', module: Feature }];"))), ['GET root /api/users/name optional #0 ci']);
  assert.deepEqual(factLines(await scanNest(feature("[{ 'path': 'api', 'module': Feature }]"))), ['GET root /api/users/name optional #0 ci']);
  // 읽지 못한 routes는 어느 모듈이 경로를 받는지 모른다.
  assert.deepEqual(factLines(await scanNest(feature('buildRoutes()', 'declare function buildRoutes(): never[];'))), ['GET base /users/name optional #0 ci']);
  assert.deepEqual(factLines(await scanNest(feature('routes', "const routes = [{ path: 'api', module: Feature }];\nroutes.length = 0;"))), ['GET base /users/name optional #0 ci']);
});

test('모듈 메타데이터의 controllers만 등록으로 읽고, 무관한 객체와 바뀐 배열은 등록으로 확정하지 않는다', async () => {
  const controllers = "import { Controller, Get } from '@nestjs/common';\n@Controller('debug')\nexport class Ghost {\n  @Get()\n  g() { return 'g'; }\n}\n@Controller('live')\nexport class Live {\n  @Get()\n  l() { return 'l'; }\n}\n";
  const project = (module: readonly string[]): Record<string, string> => ({
    'src/c.controller.ts': controllers,
    'src/app.module.ts': ["import { Module } from '@nestjs/common';", "import { Ghost, Live } from './c.controller.js';", ...module, 'export class AppModule {}', ''].join('\n'),
    'src/main.ts': PLAIN_MAIN,
  });
  // 실제 `/live`만. 예전에는 무관한 `{ controllers: [Ghost] }`로 `/debug`를 내고, 축약한 `controllers`의 `/live`를 빠뜨렸다.
  const unrelated = await scanNest(project(['export const meta = { controllers: [Ghost] };', 'const controllers = [Live];', '@Module({ controllers })']));
  assert.deepEqual(factLines(unrelated), ['GET root /live optional #0 ci']);
  assert.equal(limitationsWith(unrelated, 'route-coverage:').length, 0);
  // 실제 `/live`(원소를 바꿨다). 초기값의 `/debug`를 확정하지 않고 읽지 못한 목록으로 알린다.
  const mutated = await scanNest(project(['const list = [Ghost];', 'list[0] = Live;', '@Module({ controllers: list })']));
  assert.deepEqual(factLines(mutated), []);
  assert.equal(limitationsWith(mutated, 'route-coverage: 1 NestJS module controllers list(s) could not be fully read statically').length, 1);
  const quoted = await scanNest(project(["@Module({ 'controllers': [Live] })"]));
  assert.deepEqual(factLines(quoted), ['GET root /live optional #0 ci']);
  const spread = await scanNest(project(['declare const extra: object;', '@Module({ controllers: [Live], ...extra })']));
  assert.deepEqual(factLines(spread), []);
  assert.equal(limitationsWith(spread, 'route-coverage: 1 NestJS module controllers list(s) could not be fully read statically').length, 1);
});

test('루트 모듈에서 닿지 않는 모듈의 컨트롤러는 내지 않고, 조건부·읽지 못한 imports로만 닿으면 조건부로 낸다', async () => {
  const sources = (imports: string, prelude = ''): Record<string, string> => ({
    'src/c.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('dead')\nexport class DeadController {\n  @Get('x')\n  x() { return 'x'; }\n}\n@Controller('admin')\nexport class AdminController {\n  @Get()\n  a() { return 'a'; }\n}\n@Controller('core')\nexport class CoreController {\n  @Get()\n  c() { return 'c'; }\n}\n",
    'src/app.module.ts': ["import { Module, forwardRef, type DynamicModule } from '@nestjs/common';", "import { AdminController, CoreController, DeadController } from './c.controller.js';", '@Module({ controllers: [DeadController] })', 'export class NeverImportedModule {}', '@Module({ controllers: [AdminController] })', 'export class AdminModule {}', '@Module({})', 'export class DynamicFeature {', '  static register(): DynamicModule { return { module: DynamicFeature, controllers: [CoreController] }; }', '}', prelude, `@Module({ imports: ${imports} })`, 'export class AppModule {}', ''].join('\n'),
    'src/main.ts': PLAIN_MAIN,
  });
  // 어느 모듈도 import하지 않은 모듈은 Nest가 싣지 않는다. 예전에는 `/dead/x`를 냈다.
  const reached = await scanNest(sources('[forwardRef(() => AdminModule), DynamicFeature.register()]'));
  assert.deepEqual(factLines(reached), ['GET root /admin optional #0 ci', 'GET root /core optional #0 ci']);
  assert.equal(limitationsWith(reached, 'route-coverage:').length, 0);
  // 조건부로만 import하는 모듈의 라우트는 사실이 아니라 스코프 있는 route-coverage다.
  const conditional = await scanNest(sources("[DynamicFeature.register(), ...(process.env.ENABLE_ADMIN ? [AdminModule] : [])]"));
  assert.deepEqual(factLines(conditional), ['GET root /core optional #0 ci']);
  assert.deepEqual(limitationsWith(conditional, 'route-coverage: 1 route registration(s) run only under a condition').map((entry) => entry.scope), [{ templates: ['/admin'], methods: ['GET'] }]);
  // imports를 읽지 못하면 닿지 않는 모듈도 실릴 수 있다: 사실로 확정하지도, 조용히 빼지도 않는다.
  const unread = await scanNest(sources('pick()', 'declare function pick(): never[];'));
  assert.deepEqual(factLines(unread), []);
  assert.equal(limitationsWith(unread, 'route-coverage: 1 NestJS module imports list(s) or root module(s) could not be fully read statically').length, 1);
  // `DynamicFeature.register()`를 부르는 자리가 보이지 않아 그 동적 모듈의 컨트롤러는 읽지 않는다(위 문장의 "missing").
  assert.equal(limitationsWith(unread, 'route-coverage: 2 route registration(s) run only under a condition').length, 1);
});

test('정적 메서드는 라우트가 아니고, 문자열·계산된 이름 메서드와 상속한 컨트롤러는 라우트다', async () => {
  const document = await scanNest({
    'src/t.controller.ts': [
      "import { Controller, Get, applyDecorators } from '@nestjs/common';",
      'const ApiGet = (path: string) => applyDecorators(Get(path));',
      'const ApiController = (path: string) => applyDecorators(Controller(`api/${path}`));',
      "const KEY = 'computed';",
      "@Controller('t')",
      'export class TController {',
      "  @Get('hi') static hello() { return 'h'; }",
      "  @Get('world') 'foo-bar'() { return 'w'; }",
      "  @Get('two') ['two']() { return 't'; }",
      "  @Get('key') [KEY]() { return 'k'; }",
      "  @ApiGet('custom') custom() { return 'c'; }",
      '}',
      "@Controller('base')",
      'export class BaseController {',
      "  @Get('shared') shared() { return 's'; }",
      '}',
      'export class ChildController extends BaseController {}',
      "@ApiController('wrapped')",
      'export class WrappedController {',
      "  @Get('w') w() { return 'w'; }",
      '}',
    ].join('\n'),
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { ChildController, TController, WrappedController } from './t.controller.js';\n@Module({ controllers: [TController, ChildController, WrappedController] })\nexport class AppModule {}\n",
    'src/main.ts': PLAIN_MAIN,
  });
  // 실제 등록: `/t/world`·`/t/two`·`/t/key`·`/t/custom`·`/base/shared`·`/api/wrapped/w`. 정적 `hello`의 `/t/hi`는 없다.
  assert.deepEqual(factLines(document), ['GET root /base/shared optional #0 ci', 'GET root /t/key optional #2 ci', 'GET root /t/two optional #1 ci', 'GET root /t/world optional #0 ci']);
  assert.equal(limitationsWith(document, 'route-coverage: 1 class(es) listed in NestJS module controllers have no @Controller() decorator tsograph could read').length, 1);
  assert.equal(limitationsWith(document, 'route-coverage: 1 NestJS controller method(s) carry only decorators defined in the project').length, 1);
});

test('동적 모듈의 module이 가리키는 클래스는 const 별칭까지 따라가고, 정하지 못하면 정적 메서드의 클래스로 대신하지 않는다', async () => {
  const controller = (name: string, path: string): string => `import { Controller, Get } from '@nestjs/common';\n@Controller('${path}')\nexport class ${name} {\n  @Get('x')\n  x() { return '${path}'; }\n}\n`;
  const project = (body: string, prelude = ''): Record<string, string> => ({
    'src/a.controller.ts': controller('AController', 'a'),
    'src/b.controller.ts': controller('BController', 'b'),
    'src/modules.ts': [
      "import { Module } from '@nestjs/common';", "import { AController } from './a.controller.js';", "import { BController } from './b.controller.js';",
      '@Module({ controllers: [BController] })', 'export class Actual {}', prelude,
      '@Module({ controllers: [AController] })', 'export class Feature {', `  static register(): any { ${body} }`, '}',
      '@Module({ imports: [Feature.register()] })', 'export class Root {}', '',
    ].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { Root } from './modules.js';\nexport async function bootstrap() {\n  const app = await NestFactory.create(Root);\n  await app.listen(3000);\n}\n",
  });
  // 실제 Nest 11(재검토 2차 H6): `module`이 `Actual`이라 `/b/x`만 등록된다. 예전에는 별칭을 풀지 못하고 `Feature`의 `/a/x`를 냈다.
  for (const [body, prelude] of [['const target = Actual; return { module: target };', ''], ['return { module: target };', 'const target = Actual;'], ['return { module: Actual };', '']] as const) {
    assert.deepEqual(factLines(await scanNest(project(body, prelude))), ['GET root /b/x optional #0 ci'], body);
  }
  assert.deepEqual(factLines(await scanNest(project('return { module: Feature };'))), ['GET root /a/x optional #0 ci']);
  // 다시 대입한 변수·호출 결과·뒤따르는 전개·읽지 못한 반환값은 어느 클래스인지 몰라 닿는지를 정하지 않는다.
  const unresolved = 'route-coverage: 1 NestJS module imports list(s) or root module(s) could not be fully read statically';
  for (const [body, prelude] of [
    ['let target: any = Feature; target = Actual; return { module: target };', ''],
    ['return { module: pick() };', 'declare function pick(): any;'],
    ['return { module: Feature, ...extra };', 'declare const extra: any;'],
    ['return build();', 'declare function build(): any;'],
  ] as const) {
    const document = await scanNest(project(body, prelude));
    assert.deepEqual(factLines(document), [], body);
    assert.equal(limitationsWith(document, unresolved).length, 1, body);
  }
  // 재검토 3차 H6: return이 여럿이어도 모두 같은 `module`이면 그 모듈이다(실제 Nest 11: `/b/x`). 예전에는 return이 둘 이상이면 읽지 않고
  // `Feature`의 `/a/x`를 냈다.
  for (const body of [
    'if (flag) return { module: Actual }; return { module: Actual };',
    'const target = Actual; if (flag) { return { module: target }; } return { module: Actual };',
    'switch (String(flag)) { case "true": return { module: Actual }; default: return { module: Actual }; }',
  ]) assert.deepEqual(factLines(await scanNest(project(body, 'declare const flag: boolean;'))), ['GET root /b/x optional #0 ci'], body);
  assert.deepEqual(factLines(await scanNest(project('if (flag) return { module: Feature }; return { module: Feature };', 'declare const flag: boolean;'))), ['GET root /a/x optional #0 ci']);
  // 갈래마다 메타데이터가 다르면 바탕 모듈의 컨트롤러는 그대로 내고, 한 갈래만 싣는 컨트롤러는 조건부로 알린다. 글자가 달라도
  // 풀어낸 목록이 같으면(빈 목록과 키 없음) 다르지 않다(재검토 4차 H6).
  const differing = await scanNest(project('if (flag) return { module: Actual, controllers: [AController] }; return { module: Actual };', 'declare const flag: boolean;'));
  assert.deepEqual(factLines(differing), ['GET root /b/x optional #0 ci']);
  assert.deepEqual(limitationsWith(differing, 'route-coverage: 1 route registration(s) run only under a condition').map((entry) => entry.scope), [{ methods: ['GET'], templates: ['/a/x'] }]);
  const unread = await scanNest(project('if (flag) return { module: Actual, controllers: build() }; return { module: Actual };', 'declare const flag: boolean;\ndeclare function build(): any;'));
  assert.deepEqual(factLines(unread), ['GET root /b/x optional #0 ci']);
  assert.equal(limitationsWith(unread, 'route-coverage: ').length > 0, true);
  const alike = await scanNest(project('if (flag) return { module: Actual, controllers: [] }; return { module: Actual };', 'declare const flag: boolean;'));
  assert.deepEqual([factLines(alike), limitationsWith(alike, 'route-coverage: ')], [['GET root /b/x optional #0 ci'], []]);
  // 갈래가 서로 다른 모듈을 가리키거나 하나라도 풀지 못하면, 또는 return이 없으면 어느 쪽도 확정하지 않는다.
  for (const body of [
    'if (flag) return { module: Feature }; return { module: Actual };',
    'if (flag) return { module: Actual }; return build();',
    'if (flag) return; return { module: Actual };',
    "throw new Error('unsupported');",
  ]) {
    const document = await scanNest(project(body, 'declare const flag: boolean;\ndeclare function build(): any;'));
    assert.deepEqual(factLines(document), [], body);
    assert.equal(limitationsWith(document, unresolved).length, 1, body);
  }
});

test('조건부로만 불리는 클로저가 도우미에 넘긴 앱의 Nest 설정은 여러 단계를 거쳐도 확정하지 않는다', async () => {
  // PR #64 재검토 3차 H5: `function apply(a) { a.setGlobalPrefix('api'); } const cfg = () => apply(app); if (false) cfg();`는 실제
  // `/a/x`인데, 앱을 넘기는 자리의 문장만 보고 `/api/a/x`를 확정했다.
  const controllers = {
    'src/a.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class AController {\n  @Get('x')\n  x() { return 'a'; }\n}\n",
    'src/modules.ts': "import { Module } from '@nestjs/common';\nimport { AController } from './a.controller.js';\n@Module({ controllers: [AController] })\nexport class First {}\n",
  };
  const helpers = ['type App = { setGlobalPrefix(prefix: string): void };', "function apply(a: App) { a.setGlobalPrefix('api'); }", 'function relay(a: App) { apply(a); }'];
  const main = (lines: readonly string[]): string => ["import { NestFactory } from '@nestjs/core';", "import { First } from './modules.js';", 'declare const flag: boolean;', ...helpers, ...lines.filter((line) => line.startsWith('let held')), 'export async function bootstrap() {', '  const app = await NestFactory.create(First);', ...lines.filter((line) => !line.startsWith('let held')).map((line) => `  ${line}`), '}', ''].join('\n');
  const unproven = 'NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied';
  for (const lines of [
    ['const cfg = () => apply(app);', 'if (false) cfg();'],
    ['const cfg = () => apply(app);', 'if (flag) cfg();'],
    ['const cfg = () => relay(app);', 'if (flag) cfg();'],
    ['const cfg = () => apply(app);'],
    ['const cfg = () => { const alias = app; relay(alias); };', 'flag && cfg();'],
    ['let held: App;', 'const cfg = () => { held = app; };', 'if (flag) cfg();', "held.setGlobalPrefix('api');"],
    ['let held: App;', 'const cfg = () => { held = app; relay(held); };', 'if (flag) cfg();'],
  ]) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main(lines) });
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci'], lines.join(' '));
    assert.equal(limitationsWith(document, 'unresolved-route-prefix: ').filter((entry) => entry.text.includes(unproven)).length, 1, lines.join(' '));
  }
  // 조건 없이 한 번 부르는 클로저와 직접 부르는 도우미는 여러 단계를 거쳐도 그대로 읽는다.
  for (const lines of [['const cfg = () => apply(app);', 'cfg();'], ['const cfg = () => relay(app);', 'cfg();'], ['relay(app);'], ['let held: App;', 'held = app;', 'relay(held);']]) {
    assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': main(lines) })), ['GET root /api/a/x optional #0 ci'], lines.join(' '));
  }
  // PR #64 재검토 4차 H5: 앱이 도우미의 반환값으로 넘어와도(`apply(getApp())`) 호출자의 실행 조건은 같다. 예전에는 인자가 식별자일
  // 때만 감싼 클로저가 불리는지 따져, `if (false) cfg();` 아래의 접두사를 `/api/a/x`로 확정했다(실제 `/a/x`).
  const getter = 'function getApp() { return app; }';
  for (const lines of [
    [getter, 'const cfg = () => apply(getApp());', 'if (false) cfg();'],
    [getter, 'const cfg = () => apply(getApp());', 'if (flag) cfg();'],
    [getter, 'const cfg = () => relay(getApp());'],
    [getter, 'const cfg = () => { const a = getApp(); relay(a); };', 'flag && cfg();'],
    [getter, "const cfg = () => { getApp().setGlobalPrefix('api'); };", 'if (flag) cfg();'],
    [getter, "const cfg = () => { const a = getApp(); a.setGlobalPrefix('api'); };", 'if (flag) cfg();'],
    ['const getApp = () => app;', 'const pick = () => getApp();', 'const cfg = () => apply(pick());', 'if (flag) cfg();'],
  ]) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main(lines) });
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci'], lines.join(' '));
    assert.equal(limitationsWith(document, 'unresolved-route-prefix: ').filter((entry) => entry.text.includes(unproven)).length, 1, lines.join(' '));
  }
  // 조건 없이 불리는 자리의 반환값은 그대로 읽는다(과잉 보수 방지).
  for (const lines of [
    [getter, 'apply(getApp());'],
    [getter, 'const cfg = () => apply(getApp());', 'cfg();'],
    [getter, 'const cfg = () => relay(getApp());', 'const run = () => cfg();', 'run();'],
  ]) assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': main(lines) })), ['GET root /api/a/x optional #0 ci'], lines.join(' '));
  // 앱을 새로 만들어 돌려주는 함수의 결과는 받은 자리가 곧 앱이 생기는 자리다: 내보낸 함수 안의 설정도 그대로 읽는다.
  const factory = [
    "import { NestFactory } from '@nestjs/core';", "import { First } from './modules.js';",
    'async function createApp() { return NestFactory.create(First); }', 'async function build() { return createApp(); }',
    "export async function bootstrap() {", '  const app = await build();', "  app.setGlobalPrefix('api');", '  await app.listen(3000);', '}', '',
  ].join('\n');
  assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': factory })), ['GET root /api/a/x optional #0 ci']);
});

test('동적 모듈의 return마다 다른 컨트롤러·import는 식의 글자가 같아도 풀어낸 클래스로 비교해 조건부로 낸다', async () => {
  // PR #64 재검토 4차 H6: 갈래마다 따로 선언한 `controllers`는 글자가 같아도 다른 목록이다. flag가 거짓이면 실제 Nest 11은 `/b/x`만
  // 등록하는데, 글자가 같다고 첫 return을 읽어 없는 `/a/x`를 선언으로 내고 `/b/x`는 빠뜨렸다.
  const controller = (name: string, path: string): string => `import { Controller, Get } from '@nestjs/common';\n@Controller('${path}')\nexport class ${name} {\n  @Get('x')\n  x() { return '${path}'; }\n}\n`;
  const project = (body: string): Record<string, string> => ({
    'src/a.controller.ts': controller('AController', 'a'),
    'src/b.controller.ts': controller('BController', 'b'),
    'src/c.controller.ts': controller('CController', 'c'),
    'src/modules.ts': [
      "import { Module } from '@nestjs/common';", "import { AController } from './a.controller.js';", "import { BController } from './b.controller.js';", "import { CController } from './c.controller.js';",
      'declare const flag: boolean;',
      '@Module({ controllers: [AController] })', 'export class ModA {}',
      '@Module({ controllers: [BController] })', 'export class ModB {}',
      '@Module({})', 'export class Feature {', `  static register(): any { ${body} }`, '}',
      '@Module({ imports: [Feature.register()] })', 'export class Root {}', '',
    ].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { Root } from './modules.js';\nexport async function bootstrap() {\n  const app = await NestFactory.create(Root);\n  await app.listen(3000);\n}\n",
  });
  const conditional = 'route-coverage: 2 route registration(s) run only under a condition';
  for (const body of [
    'if (flag) { const controllers = [AController]; return { module: Feature, controllers }; } const controllers = [BController]; return { module: Feature, controllers };',
    'if (flag) { const list = [AController]; return { module: Feature, controllers: list }; } const list = [BController]; return { module: Feature, controllers: list };',
    'if (flag) return { module: Feature, controllers: [AController] }; return { module: Feature, controllers: [BController] };',
    // import 목록도 같다.
    'if (flag) { const imports = [ModA]; return { module: Feature, imports }; } const imports = [ModB]; return { module: Feature, imports };',
  ]) {
    const document = await scanNest(project(body));
    assert.deepEqual(factLines(document), [], body);
    assert.deepEqual(limitationsWith(document, 'route-coverage: ').map((entry) => [entry.text.startsWith(conditional), entry.scope]), [[true, { methods: ['GET'], templates: ['/a/x', '/b/x'] }]], body);
  }
  // 모든 return이 싣는 컨트롤러는 선언으로 남고, 일부 return만 싣는 것만 조건부다.
  const partial = await scanNest(project('if (flag) { const controllers = [CController, AController]; return { module: Feature, controllers }; } const controllers = [CController]; return { module: Feature, controllers };'));
  assert.deepEqual(factLines(partial), ['GET root /c/x optional #0 ci']);
  assert.deepEqual(limitationsWith(partial, 'route-coverage: ').map((entry) => entry.scope), [{ methods: ['GET'], templates: ['/a/x'] }]);
  // 갈래마다 따로 선언했어도 같은 클래스를 가리키면 그대로 선언이다(과잉 보수 방지).
  const same = await scanNest(project('if (flag) { const controllers = [AController]; return { module: Feature, controllers }; } const list = [AController]; return { module: Feature, controllers: list };'));
  assert.deepEqual(factLines(same), ['GET root /a/x optional #0 ci']);
  assert.deepEqual(limitationsWith(same, 'route-coverage: '), []);
});

test('매개변수 기본값·선택적 호출의 인자로 앱을 넘긴 Nest 설정은 실행됐다고 확정하지 않는다', async () => {
  // PR #64 재검토 5차 H5: `function setup(x = cfg()) {} setup(true)`의 기본값과 `opts.run?.(cfg())`의 인자는 실행되지 않을 수
  // 있다(실제 `/a/x`). 예전에는 그 자리를 조건 없는 실행으로 보고 `/api/a/x`를 확정했다.
  const controllers = {
    'src/a.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class AController {\n  @Get('x')\n  x() { return 'a'; }\n}\n",
    'src/modules.ts': "import { Module } from '@nestjs/common';\nimport { AController } from './a.controller.js';\n@Module({ controllers: [AController] })\nexport class First {}\n",
  };
  const helpers = ['type App = { setGlobalPrefix(prefix: string): void };', "function apply(a: App) { a.setGlobalPrefix('api'); }"];
  const main = (lines: readonly string[]): string => ["import { NestFactory } from '@nestjs/core';", "import { First } from './modules.js';", ...helpers, 'export async function bootstrap() {', '  const app = await NestFactory.create(First);', ...lines.map((line) => `  ${line}`), '  await app.listen(3000);', '}', ''].join('\n');
  const unproven = 'NestJS setGlobalPrefix()/enableVersioning() call(s) could not be tied';
  for (const lines of [
    ['function setup(x: unknown = apply(app)) {}', 'setup(true);'],
    ['const setup = (x: unknown = apply(app)) => x;', 'setup(true);'],
    ['const opts: { run?: (x: unknown) => void } = {};', 'opts.run?.(apply(app));'],
    ['const opts: { run?: (x: unknown) => void } = {};', 'opts?.run!(apply(app));'],
    ['const { x = apply(app) } = { x: 1 } as { x?: unknown };'],
    ['const [y = apply(app)] = [1] as unknown[];'],
    ['let done: unknown = 1;', 'done ??= apply(app);'],
    ['let done: unknown = 1;', 'done ||= apply(app);'],
    // 재검토 6차 H5: 구조 분해 **대입**의 기본값은 `BindingElement`가 아니라 줄임 속성의 기본값·리터럴 안의 `=` 식이다.
    ['let x: unknown;', '({ x = apply(app) } = { x: true });'],
    ['let x: unknown;', '[x = apply(app)] = [true];'],
    ['let x: unknown;', '({ k: x = apply(app) } = { k: true });'],
    ['let x: unknown;', '[[x = apply(app)]] = [[true]];'],
    ['let x: unknown;', '({ k: [x = apply(app)] } = { k: [true] });'],
    ['let x: unknown;', '[[x] = [apply(app)]] = [[true]];'],
    ['const cfg = () => apply(app);', 'let x: unknown;', '({ x = cfg() } = { x: true });'],
    ['const cfg = () => apply(app);', 'let x: unknown;', '[x = cfg()] = [true];'],
  ]) {
    const document = await scanNest({ ...controllers, 'src/main.ts': main(lines) });
    assert.deepEqual(factLines(document), ['GET base /a/x optional #0 ci'], lines.join(' '));
    assert.ok(limitationsWith(document, 'unresolved-route-prefix: ').some((entry) => entry.text.includes(unproven)), lines.join(' '));
  }
  // 조건 없이 평가되는 인자·수신 객체는 그대로 읽는다(과잉 보수 방지).
  for (const lines of [
    ['apply(app);'],
    ['const run = (x: unknown) => x;', 'run(apply(app));'],
    ['function setup(x: unknown = 1) {}', 'setup(apply(app));'],
    ['const opts = { run: (x: unknown) => x };', 'opts.run(apply(app));'],
    // 보통 대입의 오른쪽과 구조 분해 대입의 원본은 늘 평가한다.
    ['let x: unknown;', 'x = apply(app);'],
    ['let x: unknown;', '[x] = [apply(app)];'],
    ['let x: unknown;', '({ x } = { x: apply(app) });'],
    ['let x: unknown;', 'const list = [x = apply(app)];'],
  ]) assert.deepEqual(factLines(await scanNest({ ...controllers, 'src/main.ts': main(lines) })), ['GET root /api/a/x optional #0 ci'], lines.join(' '));
});

test('거쳤는지 모르는 var 초기값을 동적 모듈의 전개·목록으로 읽어 컨트롤러를 확정하지 않는다', async () => {
  // PR #64 재검토 5차 H6: `if (flag) { var extra = { controllers: [A] }; return {…}; } return { module, controllers: [B], ...extra }`의
  // 마지막 return에서 `extra`는 늘 undefined다(실제 `/b/x`). 예전에는 조건 아래의 초기값을 읽어 없는 `/a/x`를 선언으로 냈다.
  const controller = (name: string, path: string): string => `import { Controller, Get } from '@nestjs/common';\n@Controller('${path}')\nexport class ${name} {\n  @Get('x')\n  x() { return '${path}'; }\n}\n`;
  const project = (body: string): Record<string, string> => ({
    'src/a.controller.ts': controller('AController', 'a'),
    'src/b.controller.ts': controller('BController', 'b'),
    'src/modules.ts': [
      "import { Module } from '@nestjs/common';", "import { AController } from './a.controller.js';", "import { BController } from './b.controller.js';",
      'declare const flag: boolean;',
      '@Module({})', 'export class Feature {', `  static register(): any { ${body} }`, '}',
      '@Module({ imports: [Feature.register()] })', 'export class Root {}', '',
    ].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { Root } from './modules.js';\nexport async function bootstrap() {\n  const app = await NestFactory.create(Root);\n  await app.listen(3000);\n}\n",
  });
  for (const body of [
    'if (flag) { var extra: any = { controllers: [AController] }; return { module: Feature, controllers: [BController] }; } return { module: Feature, controllers: [BController], ...extra };',
    'if (flag) { var list: any = [AController]; return { module: Feature, controllers: [BController] }; } return { module: Feature, controllers: list };',
    'const first = { module: Feature, controllers: later }; var later: any = [AController]; return first;',
  ]) {
    const document = await scanNest(project(body));
    assert.ok(!factLines(document).some((line) => line.includes('/a/x')), body);
    assert.ok(limitationsWith(document, 'route-coverage: ').some((entry) => entry.text.includes('could not be fully read')), body);
  }
  // 조건 없이 거치는 var 초기값은 그대로 읽는다(과잉 보수 방지).
  for (const body of [
    '{ var extra: any = { controllers: [AController] }; } return { module: Feature, ...extra };',
    'var extra: any = { controllers: [AController] }; return { module: Feature, controllers: [BController], ...extra };',
    'var list: any = [AController]; return { module: Feature, controllers: list };',
  ]) {
    const document = await scanNest(project(body));
    assert.deepEqual(factLines(document), ['GET root /a/x optional #0 ci'], body);
    assert.deepEqual(limitationsWith(document, 'route-coverage: '), [], body);
  }
});

test('대입보다 먼저 불러온 모듈이 되돌아와 부르는 내보낸 클래스의 정적 메서드는 뒤의 대입값을 읽었다고 확정하지 않는다', async () => {
  // PR #64 재검토 6차 H6. 실제 Nest 11.2.15(CommonJS): feature가 `let extra; @Module({}) export class Feature { static register()
  // { return { module: Feature, controllers: [B], ...extra }; } } require('./modules.js'); extra = { controllers: [A] };`이고
  // modules가 `@Module({ imports: [Feature.register()] })`를 평가하면 `extra`는 아직 undefined라 `/b/x`만 등록된다. 예전에는 같은
  // 파일 안에서 클래스 이름을 쓰는 자리만 보아 뒤의 대입값 `A`를 읽고 없는 `/a/x`를 선언으로 냈다.
  const controller = (name: string, path: string): string => `import { Controller, Get } from '@nestjs/common';\n@Controller('${path}')\nexport class ${name} {\n  @Get('x')\n  x() { return '${path}'; }\n}\n`;
  const project = (tail: readonly string[], imports: readonly string[] = []): Record<string, string> => ({
    'src/a.controller.ts': controller('AController', 'a'),
    'src/b.controller.ts': controller('BController', 'b'),
    'src/feature.ts': [
      "import { Module } from '@nestjs/common';", "import { AController } from './a.controller.js';", "import { BController } from './b.controller.js';", ...imports,
      'declare const require: (id: string) => unknown;',
      'let extra: any;',
      '@Module({})', 'export class Feature {', '  static register(): any { return { module: Feature, controllers: [BController], ...extra }; }', '}',
      ...tail, '',
    ].join('\n'),
    'src/modules.ts': ["import { Module } from '@nestjs/common';", "import { Feature } from './feature.js';", '@Module({ imports: [Feature.register()] })', 'export class Root {}', ''].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport './feature.js';\nimport { Root } from './modules.js';\nexport async function bootstrap() {\n  const app = await NestFactory.create(Root);\n  await app.listen(3000);\n}\n",
  });
  for (const files of [
    project(["require('./modules.js');", 'extra = { controllers: [AController] };']),
    // ESM의 정적 import는 자리와 상관없이 본문보다 먼저 평가된다.
    project(['extra = { controllers: [AController] };'], ["import './modules.js';"]),
  ]) {
    const document = await scanNest(files);
    assert.ok(!factLines(document).some((line) => line.includes('/a/x')), files['src/feature.ts']);
    assert.ok(limitationsWith(document, 'route-coverage: ').some((entry) => entry.text.includes('could not be fully read')), files['src/feature.ts']);
  }
  // 대입 뒤에 불러오거나 되돌아오는 import가 없으면 그 값을 읽는다(과잉 보수 방지).
  for (const files of [
    project(['extra = { controllers: [AController] };', "require('./modules.js');"]),
    project(['extra = { controllers: [AController] };']),
  ]) {
    const document = await scanNest(files);
    assert.deepEqual(factLines(document), ['GET root /a/x optional #0 ci'], files['src/feature.ts']);
    assert.deepEqual(limitationsWith(document, 'route-coverage: '), [], files['src/feature.ts']);
  }
});
