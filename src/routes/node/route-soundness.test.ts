/**
 * 서버 라우트 해석의 건전성 회귀 검사다(2026-12-26 병렬 감사): 조건부 mount, 재대입·변형된 값, return·throw 뒤 문장,
 * 매개변수 바인딩, 풀지 못한 라우터 인자, "찾지 못함" 처리기, 라우트 없는 mount DAG.
 *
 * 공통 기준: 확정하지 못한 것은 정적 root 사실로 내지 않는다 — 조건부·모르는 값은 `route-coverage:`·`unresolved-route-prefix:`
 * 한계(가능하면 스코프와 함께)로 낸다.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createNodeFileSystem } from '../../cli/file-system.ts';
import { runRoutesCommand } from '../../cli/routes-command.ts';
import { ambientTypesFreeConfig } from '../../cli/testing.test.ts';
import { factLines, limitationsWith, type NodeDocumentView, packageJson, scanNodeProject } from './testing.test.ts';

/** 조건부 등록 한계의 앞부분이다. */
const CONDITIONAL = 'route-coverage: ';

/**
 * Express 앱 하나짜리 JS 프로젝트를 만든다.
 *
 * @param body `app`을 만든 뒤의 문장
 * @returns 프로젝트 파일
 */
function expressApp(body: readonly string[]): Record<string, string> {
  return {
    'package.json': packageJson({ express: '4.21.2' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': ["const express = require('express');", 'const app = express();', ...body, 'module.exports = app;'].join('\n'),
  };
}

/**
 * 조건부 등록 한계 하나의 템플릿 스코프를 얻는다.
 *
 * @param document 문서
 * @returns 템플릿 목록(한계가 없으면 undefined)
 */
function conditionalTemplates(document: NodeDocumentView): unknown {
  return limitationsWith(document, CONDITIONAL).find((entry) => entry.text.includes('run only under a condition'))?.scope?.['templates'];
}

test('Express: 조건부 mount 아래의 라우트는 그 경로에서만 조건부이고, 같은 라우터의 조건 없는 mount는 선언으로 남는다', async () => {
  // Astra H04·Fable H2·Opus H2: 예전에는 /maybe/ping도 root 정적 사실이었다.
  const document = await scanNodeProject(expressApp([
    'const r = express.Router();',
    "r.get('/ping', (req, res) => res.end());",
    'const mounted = false;',
    "app.use('/sure', r);",
    "if (mounted) app.use('/maybe', r);",
  ]));
  assert.deepEqual(factLines(document), ['GET root /sure/ping optional #0 ci']);
  assert.deepEqual(conditionalTemplates(document), ['/maybe/ping']);
});

test('Express: `?:`·`||`·`??`로 고른 라우터의 mount는 모든 후보가 조건부다', async () => {
  const document = await scanNodeProject(expressApp([
    "const a = express.Router(); a.get('/a', (req, res) => res.end());",
    "const b = express.Router(); b.get('/b', (req, res) => res.end());",
    "app.use('/t', process.env.X ? a : b);",
    "app.use('/o', process.env.Y || a);",
    "app.use('/n', globalThis.custom ?? b);",
  ]));
  assert.deepEqual(factLines(document), []);
  assert.deepEqual(conditionalTemplates(document), ['/n/b', '/o/a', '/t/a', '/t/b']);
});

test('Koa: 조건부 app.use(router.routes())와 조건부 중첩 mount 아래는 조건부다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ koa: '2.15.3', '@koa/router': '13.1.0' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': [
      "const Koa = require('koa');",
      "const Router = require('@koa/router');",
      'const app = new Koa();',
      "const debug = new Router({ prefix: '/debug' });",
      "debug.get('/state', (ctx) => { ctx.body = 1; });",
      'const nested = new Router();',
      "nested.get('/n', (ctx) => { ctx.body = 1; });",
      'const api = new Router();',
      "if (process.env.N) api.use('/nested', nested.routes());",
      "api.get('/always', (ctx) => { ctx.body = 1; });",
      "if (process.env.NODE_ENV !== 'production') app.use(debug.routes());",
      'app.use(api.routes());',
      'module.exports = app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /always optional #0 ci']);
  assert.deepEqual(conditionalTemplates(document), ['/debug/state', '/nested/n']);
});

test('Hono: if·`&&`·`?:` 아래의 route() mount는 조건부이고 조건 없는 mount는 선언이다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ hono: '4.6.14' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.ts': [
      "import { Hono } from 'hono';",
      'const app = new Hono();',
      'const debug = new Hono();',
      "debug.get('/state', (c) => c.text('x'));",
      'const always = new Hono();',
      "always.get('/ok', (c) => c.text('x'));",
      "if (process.env.DEBUG) app.route('/debug', debug);",
      "process.env.ADMIN && app.route('/admin', debug);",
      "app.route('/pick', process.env.X ? debug : always);",
      "app.route('/always', always);",
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /always/ok strict #0']);
  assert.deepEqual(conditionalTemplates(document), ['/admin/state', '/debug/state', '/pick/ok', '/pick/state']);
});

test('Express: 재대입된 접두사·변형된 옵션·본문에서 다시 쓴 매개변수는 초기값으로 접지 않는다', async () => {
  // Astra H05·Fable H3·Opus H5의 표: 예전에는 /api/users, /v1/cfg, /given/x가 root 정적 사실이었다.
  const document = await scanNodeProject(expressApp([
    "const router = express.Router(); router.get('/users', (req, res) => res.end());",
    "let basePath = '/api';",
    "if (process.env.API_VERSION) basePath = '/api/' + process.env.API_VERSION;",
    'app.use(basePath, router);',
    "const cfg = { prefix: '/v1' };",
    "cfg.prefix = '/v2';",
    "const second = express.Router(); second.get('/cfg', (req, res) => res.end());",
    'app.use(cfg.prefix, second);',
    "const third = express.Router(); third.get('/x', (req, res) => res.end());",
    "function mount(target, prefix) { prefix = '/override'; target.use(prefix, third); }",
    "mount(app, '/given');",
  ]));
  assert.deepEqual(factLines(document), ['GET base /cfg optional #1 ci', 'GET base /users optional #0 ci', 'GET base /x optional #2 ci']);
  assert.deepEqual(limitationsWith(document, 'unresolved-route-prefix: 3 route declaration(s)').map((entry) => entry.scope), [{ templateSuffixes: ['/cfg', '/users', '/x'] }]);
});

test('Express: 다시 쓰이지 않는 let과 선언 뒤 한 번 대입한 변수는 그대로 읽는다(과잉 보수 방지)', async () => {
  const document = await scanNodeProject(expressApp([
    "let prefix = '/kept';",
    'let r;',
    'r = express.Router();',
    "r.get('/one', (req, res) => res.end());",
    'app.use(prefix, r);',
    "const options = { prefix: '/opt', other: 1 };",
    'options.other = 2;',
    "const second = express.Router(); second.get('/two', (req, res) => res.end());",
    'app.use(options.prefix, second);',
  ]));
  assert.deepEqual(factLines(document), ['GET root /kept/one optional #0 ci', 'GET root /opt/two optional #1 ci']);
});

test('Express: 다시 대입한 라우터 변수의 등록은 어느 라우터에 붙는지 몰라 모두 조건부다', async () => {
  // 실제로는 /x/two만 등록된다. 예전에는 /x/one과 /x/two가 모두 사실이었다.
  const document = await scanNodeProject(expressApp([
    'let r = express.Router();',
    "r.get('/one', (req, res) => res.end());",
    'r = express.Router();',
    "r.get('/two', (req, res) => res.end());",
    "app.use('/x', r);",
  ]));
  assert.deepEqual(factLines(document), []);
  assert.deepEqual(conditionalTemplates(document), ['/x/one', '/x/two']);
});

test('Fastify: 변형·재대입·도우미가 바꾼 register 옵션의 prefix는 모르는 값이고, 그대로인 옵션은 확정한다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ fastify: '5.2.0' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': [
      "const fastify = require('fastify');",
      'const app = fastify();',
      "async function users(s) { s.get('/list', async () => 1); }",
      "const opts = { prefix: '/v1' };",
      'const alias = opts;',
      "alias.prefix = '/v2';",
      'app.register(users, opts);',
      "let p = '/a';",
      "p = '/b';",
      'app.register(users, { prefix: p });',
      "const o3 = { prefix: '/orig' };",
      "function withOpts(o) { o.prefix = '/mut'; }",
      'withOpts(o3);',
      'app.register(users, o3);',
      "const stable = { prefix: '/stable' };",
      'app.register(users, stable);',
      'module.exports = app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /stable/list strict', 'GET root {dynamic} - dynamic{"templatePrefixes":["/"]}']);
  assert.equal(limitationsWith(document, 'route-coverage: 3 route declaration(s) have paths tsograph could not translate').length, 1);
});

test('조건 없는 return·throw 뒤의 등록은 걷지 않고, 조건부 return 뒤의 등록은 조건부다', async () => {
  // Devin H2·Fable M4: 예전에는 /after·/dead·/thrown이 모두 root 정적 사실이었다.
  const document = await scanNodeProject(expressApp([
    'function setup(target) {',
    "  target.get('/before', (req, res) => res.end());",
    '  if (!process.env.ON) return;',
    "  target.get('/after', (req, res) => res.end());",
    '}',
    'function dead(target) {',
    '  return;',
    "  target.get('/dead', (req, res) => res.end());",
    '}',
    'function thrower(target) {',
    "  throw new Error('x');",
    "  target.get('/thrown', (req, res) => res.end());",
    '}',
    'function looping(target) {',
    '  for (const name of []) { if (name) break; }',
    "  target.get('/after-break', (req, res) => res.end());",
    '  for (const name of []) { if (name) return; }',
    "  target.get('/after-loop-return', (req, res) => res.end());",
    '}',
    'setup(app); dead(app); looping(app);',
    'try { thrower(app); } catch {}',
  ]));
  assert.deepEqual(factLines(document), ['GET root /after-break optional #1 ci', 'GET root /before optional #0 ci']);
  assert.deepEqual(conditionalTemplates(document), ['/after', '/after-loop-return']);
});

test('어디서도 부를 수 없는 함수와 조건 아래 콜백의 등록은 선언으로 내지 않는다', async () => {
  // Fable M4: 예전에는 /dead와 /feature가 root 정적 사실이었다.
  const document = await scanNodeProject(expressApp([
    "function unused() { app.get('/dead', (req, res) => res.end()); }",
    "if (process.env.FEATURE) { setImmediate(() => { app.get('/feature', (req, res) => res.end()); }); }",
    "function used() { app.get('/used', (req, res) => res.end()); }",
    'used();',
  ]));
  assert.deepEqual(factLines(document), ['GET root /used optional #0 ci']);
  assert.deepEqual(conditionalTemplates(document), ['/dead', '/feature']);
});

test('`this` 의사 매개변수는 인자 자리를 차지하지 않고, 전개 인자 뒤의 매개변수는 묶지 않는다', async () => {
  // Fable M3·Opus L1: 예전에는 /public/a-only(실제 /admin/a-only)와 /admin/c-only(실제 /public/c-only)가 나왔다.
  const document = await scanNodeProject({
    'package.json': packageJson({ express: '4.21.2' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.ts': [
      "import express, { Router } from 'express';",
      'const app = express();',
      'const admin = Router();',
      'const pub = Router();',
      "function reg(this: void, a: Router, b: Router) { a.get('/a-only', (req, res) => { res.end(); }); }",
      'reg(admin, pub);',
      "function three(a: any, b: any, c: any) { c.get('/c-only', (req: any, res: any) => { res.end(); }); }",
      'const pair = [1, 2] as const;',
      'three(...pair, pub, admin);',
      "app.use('/admin', admin);",
      "app.use('/public', pub);",
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /admin/a-only optional #0 ci']);
  assert.equal(limitationsWith(document, "route-coverage: 1 call(s) pass a router through an argument tsograph could not bind to the function's parameters").length, 1);
});

test('구조 분해 매개변수는 인자 객체의 속성에 묶고, 묶지 못한 라우터 인자와 객체에 담아 넘긴 라우터는 한계로 센다', async () => {
  // Astra M01: 예전에는 사실도 한계도 비어 있었다.
  const document = await scanNodeProject(expressApp([
    "function setup({ app: target, prefix }) { target.get(prefix + '/ok', (req, res) => res.end()); }",
    "setup({ app, prefix: '/d' });",
    "function lost([target]) { target.get('/lost', (req, res) => res.end()); }",
    'lost([app]);',
    'const config = { app };',
    'function relay(c) { inner(c.app); }',
    "function inner(s) { s.get('/inner', (req, res) => res.end()); }",
    'relay(config);',
    "function viaCall(target) { target.get('/via-call', (req, res) => res.end()); }",
    'viaCall.call(null, app);',
  ]));
  assert.deepEqual(factLines(document), ['GET root /d/ok optional #0 ci']);
  assert.equal(limitationsWith(document, "route-coverage: 1 call(s) pass a router through an argument tsograph could not bind to the function's parameters").length, 1);
  assert.equal(limitationsWith(document, 'route-coverage: 2 call(s) pass a router to a project function that has no route registration syntax of its own or that tsograph could not resolve').length, 1);
});

test('풀지 못한 인자로 부른 도우미의 등록: 타입 있는 매개변수는 base 사실로, 타입 없는 매개변수는 한계로 남긴다', async () => {
  // Fable M5: 예전에는 /admin/from-array·/admin/from-map이 사실도 한계도 없이 사라졌다.
  const typed = await scanNodeProject({
    'package.json': packageJson({ express: '4.21.2' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.ts': [
      "import express, { Router } from 'express';",
      'const app = express();',
      'const admin = Router();',
      'const routers: Router[] = [admin];',
      "function helper(r: Router) { r.get('/from-array', (req, res) => { res.end(); }); }",
      'helper(routers[0]!);',
      "admin.get('/known', (req, res) => { res.end(); });",
      "app.use('/admin', admin);",
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(typed), ['GET base /from-array -', 'GET root /admin/known optional #0 ci']);
  assert.deepEqual(limitationsWith(typed, 'unresolved-route-prefix: 1 route declaration(s)').map((entry) => entry.scope), [{ templateSuffixes: ['/from-array'] }]);

  const untyped = await scanNodeProject(expressApp([
    'const admin = express.Router();',
    'const registry = new Map([["a", admin]]);',
    "function helper(r) { r.get('/from-map', (req, res) => res.end()); registry.get('a'); }",
    "helper(registry.get('a'));",
    "app.use('/admin', admin);",
  ]));
  assert.deepEqual(factLines(untyped), []);
  assert.equal(limitationsWith(untyped, 'route-coverage: 1 route registration call(s) are made on a function parameter whose argument tsograph could not resolve to a router').length, 1);
});

test('use() 함수는 모든 응답이 404일 때만 "찾지 못함" 처리기로 빼고, 정상 응답도 하면 끝이 열린 라우트다', async () => {
  // Opus M3: 예전에는 본문에 숫자 404가 있다는 이유로 /legacy가 사실도 한계도 없이 빠졌다.
  const express = await scanNodeProject(expressApp([
    "app.use('/legacy', (req, res) => { if (!req.query.q) { res.status(404).end(); return; } res.json({}); });",
    "app.use('/count', (req, res) => { res.json({ pageSize: 404 }); });",
    "app.use((req, res) => { res.status(404).json({ error: 'not found' }); });",
  ]));
  assert.deepEqual(factLines(express), ['ANY root /count optional #1 ci prefix', 'ANY root /count/{**} - #1 ci', 'ANY root /legacy optional #0 ci prefix', 'ANY root /legacy/{**} - #0 ci']);

  const koa = await scanNodeProject({
    'package.json': packageJson({ koa: '2.15.3', '@koa/router': '13.1.0' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': [
      "const Koa = require('koa');",
      "const Router = require('@koa/router');",
      'const app = new Koa();',
      'const router = new Router();',
      "router.use('/legacy', (ctx) => { if (!ctx.query.q) { ctx.status = 404; return; } ctx.body = {}; });",
      'app.use(router.routes());',
      'app.use((ctx) => { ctx.status = 404; });',
      'module.exports = app;',
    ].join('\n'),
  });
  assert.ok(factLines(koa).some((line) => line.startsWith('ANY root /legacy')), factLines(koa).join('\n'));
});

test('라우트 없이 mount와 미들웨어만 곱으로 느는 DAG는 방문 상한에서 멈추고 그 원인을 알린다', async () => {
  // Astra M10: r0에 미들웨어 하나만 두고 단계마다 앞 라우터를 두 경로에 붙이면 방문이 2^N이 된다. 펼친 라우트 수는 0이라
  // 예전 상한에 걸리지 않았다(깊이 12에서 미들웨어 4,096회, 깊이가 늘면 끝나지 않는다).
  const lines = ["const express = require('express');", 'const app = express();', 'const r0 = express.Router();', 'r0.use((req, res, next) => next());'];
  for (let level = 1; level <= 22; level++) lines.push(`const r${level} = express.Router(); r${level}.use('/a', r${level - 1}); r${level}.use('/b', r${level - 1});`);
  lines.push("app.use('/v1', r22);", 'module.exports = app;');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-mount-dag-')));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'package.json'), packageJson({ express: '4.21.2' }));
    writeFileSync(join(root, 'tsconfig.json'), ambientTypesFreeConfig);
    writeFileSync(join(root, 'src/app.js'), lines.join('\n'));
    const result = await runRoutesCommand(['--role', 'server', '--project', root], { fileSystem: createNodeFileSystem(), toolVersion: '0.0.0-test', now: () => new Date(0) });
    assert.equal(result.exitCode, 2, result.standardError);
    assert.equal(result.standardOutput, '');
    assert.match(result.standardError, /more than 800000 mounted layers \(routes, mounts and middleware\) when routers mounted at several paths are flattened/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('깊이가 얕은 미들웨어 전용 mount DAG는 예전처럼 성공한다', async () => {
  const lines = ['const r0 = express.Router();', 'r0.use((req, res, next) => next());'];
  for (let level = 1; level <= 8; level++) lines.push(`const r${level} = express.Router(); r${level}.use('/a', r${level - 1}); r${level}.use('/b', r${level - 1});`);
  const document = await scanNodeProject(expressApp([...lines, "app.use('/v1', r8);"]));
  assert.deepEqual(factLines(document), []);
});
