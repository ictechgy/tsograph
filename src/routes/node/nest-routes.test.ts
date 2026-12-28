/**
 * NestJS 추출 규칙(부트스트랩·버전·모듈 경로·어댑터)을 합성 임시 프로젝트로 검사한다(오라클 fixture가 덮지 않는 분기).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { factLines, limitationsWith, packageJson, scanNodeProject } from './testing.test.ts';

/** 흔한 컨트롤러·모듈이다. */
const controllerFiles: Record<string, string> = {
  'src/items.controller.ts': [
    "import { Controller, Get, Post, Search } from '@nestjs/common';",
    "const BASE = 'items';",
    'class BaseController {',
    "  @Get('inherited')",
    "  inherited() { return 'i'; }",
    '}',
    '@Controller([BASE, `goods`])',
    'export class ItemsController extends BaseController {',
    '  @Get()',
    "  list() { return 'l'; }",
    '  @Post(process.env.P as string)',
    "  dynamic() { return 'd'; }",
    '  @Search()',
    "  search() { return 's'; }",
    '}',
  ].join('\n'),
  'src/root.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller()\nexport class RootController {\n  @Get(['a', 'b'])\n  ab() { return 'ab'; }\n}\n",
  'src/app.module.ts': [
    "import { Module } from '@nestjs/common';",
    "import { RouterModule } from '@nestjs/core';",
    "import { ItemsController } from './items.controller.js';",
    "import { RootController } from './root.controller.js';",
    '@Module({ controllers: [ItemsController] })',
    'export class ItemsModule {}',
    '@Module({ controllers: [RootController] })',
    'export class ChildModule {}',
    // RouterModule은 경로만 붙인다. 모듈은 `imports`에도 있어야 앱에 실린다.
    "@Module({ imports: [ItemsModule, ChildModule, RouterModule.register([{ path: 'shop', module: ItemsModule, children: [{ path: 'child', module: ChildModule }] }])] })",
    'export class AppModule {}',
  ].join('\n'),
};

test('Fastify 어댑터·모듈 경로·배열 경로·상속 메서드·비표준 동사를 다룬다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/core': '11.1.0', '@nestjs/common': '11.1.0', '@nestjs/platform-fastify': '11.1.0' }),
    ...controllerFiles,
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { FastifyAdapter } from '@nestjs/platform-fastify';\nimport { AppModule } from './app.module.js';\nasync function bootstrap() {\n  const app = await NestFactory.create(AppModule, new FastifyAdapter());\n  app.setGlobalPrefix('/api/');\n}\nvoid bootstrap();\n",
  });
  assert.equal(document.dispatch, 'specificity');
  assert.deepEqual(factLines(document), [
    'GET root /api/shop/child/a strict',
    'GET root /api/shop/child/b strict',
    'GET root /api/shop/goods strict',
    'GET root /api/shop/goods/inherited strict',
    'GET root /api/shop/items strict',
    'GET root /api/shop/items/inherited strict',
    'POST root /api/shop/goods/{dynamic} - dynamic',
    'POST root /api/shop/items/{dynamic} - dynamic',
  ].sort().map((line) => line.replace('/{dynamic} - dynamic', '/{dynamic} - dynamic')));
  assert.equal(limitationsWith(document, 'route-coverage: 2 route registration(s) also accept HTTP verbs').length, 1);
});

test('부트스트랩이 없으면 base 앵커이고, 헤더 버전·routeResolutionStrategy는 순서를 싣지 않는다', async () => {
  const noBootstrap = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/core': '10.4.0', '@nestjs/common': '10.4.0' }),
    ...controllerFiles,
  });
  assert.ok(noBootstrap.facts.every((fact) => fact.pathAnchor === 'base'));
  assert.equal(limitationsWith(noBootstrap, 'unresolved-route-prefix: no NestFactory.create()').length, 1);

  const header = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/core': '12.0.0', '@nestjs/common': '12.0.0', '@nestjs/platform-express': '12.0.0' }),
    'src/v.controller.ts': "import { Controller, Get, Version } from '@nestjs/common';\n@Controller('v')\nexport class VController {\n  @Get('x')\n  @Version(['1', '2'])\n  x() { return 'x'; }\n  @Get('y')\n  y() { return 'y'; }\n}\n",
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { VController } from './v.controller.js';\n@Module({ controllers: [VController] })\nexport class AppModule {}\n",
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { VersioningType } from '@nestjs/common';\nimport { AppModule } from './app.module.js';\nexport async function create() {\n  const app = await NestFactory.create(AppModule, { routeResolutionStrategy: 'specificity' });\n  app.enableVersioning({ type: VersioningType.HEADER, header: 'X-V' });\n  return app;\n}\n",
  });
  assert.deepEqual(factLines(header), ['GET root /v/x optional ci narrowed', 'GET root /v/y optional ci']);
});

test('전역 접두사 제외(객체)·모르는 접두사·모르는 버전 설정을 다룬다', async () => {
  const base = {
    'package.json': packageJson({ '@nestjs/core': '12.1.0', '@nestjs/common': '12.1.0' }),
    'src/h.controller.ts': "import { Controller, Get, Post } from '@nestjs/common';\n@Controller('h')\nexport class HController {\n  @Get()\n  get() { return 'g'; }\n  @Post()\n  post() { return 'p'; }\n}\n",
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { HController } from './h.controller.js';\n@Module({ controllers: [HController] })\nexport class AppModule {}\n",
  };
  const excluded = await scanNodeProject({
    ...base,
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { RequestMethod } from '@nestjs/common';\nimport { AppModule } from './app.module.js';\nexport async function create() {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix('api', { exclude: [{ path: 'h', method: RequestMethod.GET }] });\n  app.enableVersioning({ type: VersioningType.URI, prefix: false, defaultVersion: '3' });\n  return app;\n}\nimport { VersioningType } from '@nestjs/common';\n",
  });
  assert.deepEqual(factLines(excluded), ['GET root /3/h optional #0 ci', 'POST root /api/3/h optional #1 ci']);
  const unknown = await scanNodeProject({
    ...base,
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module.js';\nexport async function create(options: object) {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix(process.env.PREFIX as string);\n  app.enableVersioning(options as never);\n  return app;\n}\n",
  });
  assert.deepEqual(factLines(unknown), ['GET base /h optional #0 ci', 'POST base /h optional #1 ci']);
});

test('읽지 못한 전역 접두사 제외는 base 앵커로 낮추고, 리터럴 제외는 대소문자를 가리지 않는다', async () => {
  const base = {
    'package.json': packageJson({ '@nestjs/core': '11.1.0', '@nestjs/common': '11.1.0' }),
    'src/h.controller.ts': "import { Controller, Get } from '@nestjs/common';\n@Controller('h')\nexport class HController {\n  @Get(':id')\n  one() { return 'o'; }\n  @Get()\n  list() { return 'l'; }\n}\n",
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { HController } from './h.controller.js';\n@Module({ controllers: [HController] })\nexport class AppModule {}\n",
  };
  const main = (exclude: string): string => `import { NestFactory } from '@nestjs/core';\nimport { AppModule } from './app.module.js';\nexport async function create() {\n  const app = await NestFactory.create(AppModule);\n  app.setGlobalPrefix('api', { exclude: ${exclude} });\n  return app;\n}\n`;
  const parameterized = await scanNodeProject({ ...base, 'src/main.ts': main("['h/:id']") });
  assert.deepEqual(factLines(parameterized), ['GET base /h optional #1 ci', 'GET base /h/{} optional #0 ci']);
  const upper = await scanNodeProject({ ...base, 'src/main.ts': main("['H']") });
  assert.deepEqual(factLines(upper), ['GET root /api/h/{} optional #0 ci', 'GET root /h optional #1 ci']);
});

test('상수 배열·펼침 controllers와 두 모듈 등록을 읽고, 읽지 못한 목록은 알린다', async () => {
  const controllersFile = "import { Controller, Get } from '@nestjs/common';\n@Controller('a')\nexport class AController {\n  @Get()\n  a() { return 'a'; }\n}\n@Controller('b')\nexport class BController {\n  @Get()\n  b() { return 'b'; }\n}\n";
  const document = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/core': '11.1.0', '@nestjs/common': '11.1.0', '@nestjs/platform-fastify': '11.1.0' }),
    'src/c.controller.ts': controllersFile,
    'src/app.module.ts': [
      "import { Module } from '@nestjs/common';",
      "import { RouterModule } from '@nestjs/core';",
      "import { AController, BController } from './c.controller.js';",
      'const SHARED = [AController] as const;',
      '@Module({ controllers: [...SHARED, BController] })',
      'export class OneModule {}',
      '@Module({ controllers: SHARED })',
      'export class TwoModule {}',
      "@Module({ imports: [OneModule, TwoModule, RouterModule.register([{ path: 'two', module: TwoModule }])] })",
      'export class AppModule {}',
    ].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { FastifyAdapter } from '@nestjs/platform-fastify';\nimport { AppModule } from './app.module.js';\nexport async function create() {\n  return await NestFactory.create(AppModule, new FastifyAdapter());\n}\n",
  });
  assert.deepEqual(factLines(document), ['GET root /a strict', 'GET root /b strict', 'GET root /two/a strict']);
  assert.equal(limitationsWith(document, 'route-coverage:').length, 0);

  const unresolved = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/core': '11.1.0', '@nestjs/common': '11.1.0' }),
    'src/c.controller.ts': controllersFile,
    'src/app.module.ts': "import { Module } from '@nestjs/common';\nimport { AController, BController } from './c.controller.js';\nfunction pick() { return [AController]; }\n@Module({ controllers: [BController, ...pick()] })\nexport class AppModule {}\n",
  });
  assert.deepEqual(factLines(unresolved), ['GET base /b optional #0 ci']);
  assert.equal(limitationsWith(unresolved, 'route-coverage: 1 NestJS module controllers list(s) could not be fully read statically').length, 1);
});

test('@RequestMapping()과 @Sse()를 읽고, method를 읽지 못하면 route-coverage다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ '@nestjs/common': '11.0.0', '@nestjs/core': '11.0.0', '@nestjs/platform-express': '11.0.0' }),
    'tsconfig.json': JSON.stringify({ compilerOptions: { experimentalDecorators: true, module: 'nodenext', target: 'es2022', skipLibCheck: true, types: [] }, include: ['src'] }),
    'src/c.controller.ts': [
      "import { Controller, Get, QueryMethod, RequestMapping, RequestMethod, Sse } from '@nestjs/common';",
      "const OPTIONS = { path: 'const', method: RequestMethod.PUT };",
      'declare const pick: any;',
      "@Controller('c')",
      'export class CController {',
      "  @RequestMapping({ path: 'rm', method: RequestMethod.POST }) a() { return 1; }",
      "  @Sse('ev') b() { return 1; }",
      "  @RequestMapping({ path: ['x', 'y'] }) c() { return 1; }",
      '  @RequestMapping(OPTIONS) d() { return 1; }',
      "  @RequestMapping({ path: 'all', method: RequestMethod.ALL }) e() { return 1; }",
      '  @RequestMapping() f() { return 1; }',
      '  @RequestMapping({ method: RequestMethod.DELETE }) g() { return 1; }',
      "  @RequestMapping({ path: 'm1', method: pick }) h() { return 1; }",
      '  @RequestMapping(pick) i() { return 1; }',
      "  @Sse('m2', pick) j() { return 1; }",
      '  @RequestMapping({ path: pick, method: RequestMethod.PATCH }) k() { return 1; }',
      "  @Get('plain') l() { return 1; }",
      "  @QueryMethod('query') m() { return 1; }",
      '  helper() { return 1; }',
      '}',
    ].join('\n'),
    'src/main.ts': "import { NestFactory } from '@nestjs/core';\nimport { Module } from '@nestjs/common';\nimport { CController } from './c.controller.js';\n@Module({ controllers: [CController] })\nexport class AppModule {}\nexport async function bootstrap() {\n  const app = await NestFactory.create(AppModule);\n  await app.listen(3000);\n}\n",
  });
  assert.deepEqual(factLines(document).map((line) => line.replace(/ #\d+ ci$/u, '')), [
    'ANY root /c/all optional',
    'DELETE root /c optional',
    'GET root /c optional',
    'GET root /c/ev optional',
    'GET root /c/plain optional',
    'GET root /c/x optional',
    'GET root /c/y optional',
    'PATCH root /c/{dynamic} - dynamic',
    'POST root /c/rm optional',
    'PUT root /c/const optional',
  ]);
  assert.equal(limitationsWith(document, 'route-coverage: 3 NestJS controller method(s) carry only decorators defined in the project').length, 1);
  assert.equal(limitationsWith(document, 'route-coverage: 1 route registration(s) also accept HTTP verbs outside').length, 1);
});
