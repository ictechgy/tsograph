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

test('use() 함수의 404 판정은 응답 매개변수의 상태를 종료 경로마다 본다', async () => {
  // PR #64 재검토 H1: 본문 값을 고르는 `?:` 때문에 항상 404인 처리기가 ANY `/`·`/{**}` 선언이 되어, 없는 경로를 부르는
  // 호출이 모두 일치했다. 반대로 `row.status = 404`(200으로 JSON을 보낸다)는 선언도 한계도 없이 빠졌다.
  const express = await scanNodeProject(expressApp([
    "app.get('/ok', (req, res) => res.end());",
    "app.use('/report', (req, res) => { const row = {}; row.status = 404; res.json(row); });",
    "app.use('/maybe', (req, res) => { res.status(req.query.found ? 200 : 404).end(); });",
    "app.use((req, res) => res.status(404).send(req.query.debug ? 'detail' : 'Not found'));",
  ]));
  assert.deepEqual(factLines(express), ['ANY root /report optional #1 ci prefix', 'ANY root /report/{**} - #1 ci', 'GET root /ok optional #0 ci']);
  // 404만 응답하는지 증명하지 못한 함수는 끝이 열린 선언이 아니라 그 접두사의 한계다.
  const unclear = limitationsWith(express, 'route-coverage: 1 registration(s) of a use() function that writes a 404 status on some paths');
  assert.deepEqual(unclear.map((entry) => entry.scope?.['templatePrefixes']), [['/maybe']]);

  const koa = await scanNodeProject({
    'package.json': packageJson({ koa: '2.15.3', '@koa/router': '13.1.0' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': [
      "const Koa = require('koa');",
      "const Router = require('@koa/router');",
      'const app = new Koa();',
      'const router = new Router();',
      "router.use('/report', (ctx) => { const row = {}; row.status = 404; ctx.body = row; });",
      "router.use('/maybe', (ctx) => { ctx.status = ctx.query.found ? 200 : 404; });",
      "router.use('/gone', (ctx) => { ctx.status = 404; ctx.body = ctx.query.debug ? 'detail' : 'Not found'; });",
      'app.use(router.routes());',
      'module.exports = app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(koa).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /report', 'ANY root /report/{**}']);
  assert.equal(limitationsWith(koa, 'route-coverage: 1 registration(s) of a use() function that writes a 404 status on some paths').length, 1);
});

/** 따라가지 못하는 쓰기를 거친 라우터 참조 한계의 앞부분이다. */
const UNFOLLOWED_WRITE = 'route-coverage: 1 router reference(s) go through a variable or property written in a way tsograph does not follow';

test('읽기보다 늦은 유일 대입과 반복문이 다시 선언한 var는 경로로 확정하지 않는다', async () => {
  // PR #64 재검토 H2: 실제 경로는 `/api/undefined`·`/new`인데 `/api/v2`·`/old`를 정적 사실로 냈다.
  const late = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "let suffix; app.get('/api/' + suffix, h); suffix = 'v2';",
    "var p = '/old'; for (var p of ['/new']) {} app.get(p, h);",
    // 읽기보다 앞선 유일 대입은 그대로 읽는다.
    "let early; early = 'v1'; app.get('/api/' + early, h);",
  ]));
  assert.deepEqual(factLines(late), [
    'GET root /api/v1 optional #2 ci',
    'GET root /api/{dynamic} - dynamic{"templatePrefixes":["/api"]} #0 ci',
    'GET root {dynamic} - dynamic{"templatePrefixes":["/"]} #1 ci',
  ]);
});

test('컨테이너에 담아 넘긴 객체를 구조 분해한 매개변수로 바꾸면 Fastify 옵션의 prefix를 확정하지 않는다', async () => {
  // PR #64 재검토 H2: `update({ options: opts })`가 `options.prefix = '/new'`로 바꾸는데 `/old/x`를 냈다(실제는 `/new/x`).
  const document = await scanNodeProject({
    'package.json': packageJson({ fastify: '5.2.1' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': [
      "const fastify = require('fastify');",
      'const app = fastify();',
      "async function routes(instance) { instance.get('/x', async () => 1); }",
      "const opts = { prefix: '/old' };",
      "function update({ options }) { options.prefix = '/new'; }",
      'update({ options: opts });',
      'app.register(routes, opts);',
      'module.exports = app;',
    ].join('\n'),
  });
  assert.equal(factLines(document).some((line) => line.includes('/old')), false, factLines(document).join('\n'));
  assert.equal(document.facts.every((fact) => fact.dynamic === true || fact.pathAnchor === 'base'), true);
});

test('구조 분해 대입·별칭 속성 쓰기를 거친 라우터는 아는 후보로 범위를 좁히지 않고 범위 없는 한계로 알린다', async () => {
  // PR #64 재검토 H3: `[r] = [b]` 뒤의 등록은 실제로 `/b/ping`인데 한계 범위가 `/a/ping`뿐이라 isthmus가 `/b/ping` 호출을 오류로 냈다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);"];
  const destructured = await scanNodeProject(expressApp([...routers, "let r = a; [r] = [b]; r.get('/ping', h);"]));
  assert.deepEqual(factLines(destructured), []);
  const unscoped = limitationsWith(destructured, UNFOLLOWED_WRITE);
  assert.equal(unscoped.length, 1);
  assert.equal(unscoped[0]!.scope, undefined);

  // 초기값이 없어 후보가 하나도 없을 때도 등록을 조용히 버리지 않는다.
  const bare = await scanNodeProject(expressApp([...routers, "let r; [r] = [b]; r.get('/ping', h);"]));
  assert.deepEqual(factLines(bare), []);
  assert.equal(limitationsWith(bare, UNFOLLOWED_WRITE).length, 1);

  // 별칭으로 바꾼 속성은 선언의 초기값(`a`)으로 되돌려 읽지 않는다. 예전에는 `/a/ping`을 정적 사실로 냈다.
  const aliased = await scanNodeProject(expressApp([...routers, 'const box = { r: a }; const alias = box; alias.r = b;', "box.r.get('/ping', h);"]));
  assert.deepEqual(factLines(aliased), []);
  assert.equal(limitationsWith(aliased, UNFOLLOWED_WRITE).length, 1);

  // 단순 재대입은 후보를 모두 알므로 지금처럼 후보 경로를 범위로 낸다.
  const plain = await scanNodeProject(expressApp([...routers, "let r = a; r = b; r.get('/ping', h);"]));
  assert.deepEqual(conditionalTemplates(plain), ['/a/ping', '/b/ping']);
  assert.equal(limitationsWith(plain, UNFOLLOWED_WRITE).length, 0);
});

test('다시 대입한 핸들러 이름은 초기값의 함수로 판단하지 않는다', async () => {
  // PR #64 재검토 H3: `f = (q, s, next) => next()`로 바꾼 뒤에도 처음의 종료 처리기로 보아 `/api`를 끝이 열린 ANY 선언으로 냈다.
  const document = await scanNodeProject(expressApp([
    'let f = (q, s) => s.end(); f = (q, s, next) => next();',
    "app.use('/api', f);",
    'const holder = { h: (q, s) => s.end() }; holder.h = (q, s, next) => next();',
    "app.use('/held', holder.h);",
    // 읽기 전에 한 번만 대입한 이름은 그 함수다.
    "let once; once = (q, s) => s.end(); app.use('/once', once);",
  ]));
  assert.deepEqual(factLines(document), ['ANY root /once optional #0 ci prefix', 'ANY root /once/{**} - #0 ci']);
  // 두 등록(`/api`·`/held`)은 선언이 아니라 풀지 못한 값의 한계다. 한 문장으로 세고 범위는 두 접두사의 합집합이다(재검토 2차 H12).
  assert.deepEqual(limitationsWith(document, 'route-coverage: 2 registration(s) of a value passed to use() that tsograph could not resolve').map((entry) => entry.scope), [{ templatePrefixes: ['/api', '/held'] }]);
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

/** 404를 쓰지만 모든 응답이 404인지 증명하지 못한 use() 함수의 한계 앞부분이다. */
const UNCLEAR_404 = 'registration(s) of a use() function that writes a 404 status on some paths';

test('같은 원인의 범위 있는 한계 둘은 범위를 합치고, 범위 없는 등록이 섞일 때만 문서 전체 한계다', async () => {
  // PR #64 재검토 2차 H12: `/a`와 `/b`에 한 번씩 등록하면 같은 문장 둘이 하나로 줄면서 스코프가 사라져, 무관한 `/z` 호출의
  // 오류까지 경고로 낮아졌다. 합친 스코프는 `/a`·`/b`뿐이라 `/z`는 여전히 한계 밖이다.
  const uncertain = "(q, s) => s.status(q.query.t ? 404 : 200).end()";
  const two = await scanNodeProject(expressApp([`app.use('/a', ${uncertain});`, `app.use('/b', ${uncertain});`]));
  assert.deepEqual(limitationsWith(two, 'route-coverage: ').map((entry) => [entry.text.includes(`2 ${UNCLEAR_404}`), entry.scope]), [[true, { templatePrefixes: ['/a', '/b'] }]]);
  const scopes = two.limitationScopes ?? [];
  assert.equal(scopes.some((scope) => (scope.templatePrefixes ?? []).some((prefix) => prefix === '/' || '/z'.startsWith(prefix))), false);
  // 하나일 때는 예전과 같다.
  const one = await scanNodeProject(expressApp([`app.use('/a', ${uncertain});`]));
  assert.deepEqual(limitationsWith(one, 'route-coverage: ').map((entry) => entry.scope), [{ templatePrefixes: ['/a'] }]);
  // 접두사를 모르는 등록이 섞이면 어디를 덮는지 증명하지 못하므로 문서 전체 한계다.
  const mixed = await scanNodeProject(expressApp([`app.use('/a', ${uncertain});`, `app.use(process.env.PREFIX, ${uncertain});`]));
  assert.deepEqual(limitationsWith(mixed, 'route-coverage: ').filter((entry) => entry.text.includes(UNCLEAR_404)).map((entry) => [entry.text.includes(`2 ${UNCLEAR_404}`), entry.scope]), [[true, undefined]]);
});

test('use() 함수의 404 판정은 응답 별칭과 응답을 돌려주는 메서드를 따라가고 res.locals는 응답 상태로 보지 않는다', async () => {
  // PR #64 재검토 2차 H1: `const out = res; out.status(404).end()`는 항상 404인데 ANY `/`·`/{**}` 선언이 됐고,
  // `res.locals.status = 404; res.json(res.locals)`(200)은 선언도 한계도 없이 빠졌다.
  const document = await scanNodeProject(expressApp([
    "app.use('/report', (q, res) => { res.locals.status = 404; res.json(res.locals); });",
    "app.use('/ok', (q, res) => { const out = res; out.json({}); });",
    "app.use('/typed', (q, res) => { const out = res; const typed = out.type('txt'); typed.status(404).send('no'); });",
    "app.use('/fluent', (q, res) => res.type('txt').set('X-A', '1').status(404).send('no'));",
    'app.use((q, res) => { const out = res; out.status(404).end(); });',
  ]));
  assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /ok', 'ANY root /ok/{**}', 'ANY root /report', 'ANY root /report/{**}']);
  assert.deepEqual(limitationsWith(document, 'route-coverage: '), []);

  // 별칭이 응답 객체인지 증명하지 못하면(재대입·조건식·늦은 대입) 끝이 열린 선언 대신 그 접두사의 한계다.
  const unproven = await scanNodeProject(expressApp([
    "app.use('/re', (q, res) => { let out = res; out = q.other; out.status(404).end(); });",
    "app.use('/cond', (q, res) => { const out = q.x ? res : q.other; out.status(404).end(); });",
    "app.use('/late', (q, res) => { let out; out = res; out.status(404).end(); });",
  ]));
  assert.deepEqual(factLines(unproven), []);
  assert.deepEqual(limitationsWith(unproven, 'route-coverage: ').map((entry) => [entry.text.includes(`3 ${UNCLEAR_404}`), entry.scope]), [[true, { templatePrefixes: ['/cond', '/late', '/re'] }]]);
});

test('조건 아래 블록의 var 대입은 블록 밖의 읽기를 확정하지 않는다', async () => {
  // PR #64 재검토 2차 H2: `if (false) { var suffix; suffix = 'v2'; }` 뒤의 `/api/` + suffix는 실제 `/api/undefined`인데 `/api/v2`였다.
  const document = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "if (false) { var suffix; suffix = 'v2'; }",
    "app.get('/api/' + suffix, h);",
    "try { var tried; tried = 'v3'; } catch {}",
    "app.get('/try/' + tried, h);",
    // 같은 문장 목록 안의 읽기와 함수 본문의 var는 그대로 읽는다.
    "let early; early = 'v1'; app.get('/top/' + early, h);",
    "function setup() { var inner; inner = 'v4'; app.get('/fn/' + inner, h); }",
    'setup();',
  ]));
  assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /api/{dynamic}', 'GET root /fn/v4', 'GET root /top/v1', 'GET root /try/{dynamic}']);
});

test('여러 겹의 컨테이너에 담아 넘긴 객체를 구조 분해한 매개변수로 바꾸면 Fastify 옵션의 prefix를 확정하지 않는다', async () => {
  // PR #64 재검토 2차 H2: `update({ root: { options: opts } })`가 `{ root: { options } }`로 받아 `options.prefix = '/new'`로
  // 바꾸는데 한 겹만 벗겨 `/old/x`를 냈다(실제는 `/new/x`).
  const scan = (lines: readonly string[]): Promise<NodeDocumentView> => scanNodeProject({
    'package.json': packageJson({ fastify: '5.2.1' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': ["const fastify = require('fastify');", 'const app = fastify();', "async function routes(instance) { instance.get('/x', async () => 1); }", "const opts = { prefix: '/old' };", ...lines, 'app.register(routes, opts);', 'module.exports = app;'].join('\n'),
  });
  for (const lines of [
    ["function update({ root: { options } }) { options.prefix = '/new'; }", 'update({ root: { options: opts } });'],
    ["function update([[options]]) { options.prefix = '/new'; }", 'update([[opts]]);'],
    ["function update({ a: { b: { c } } }) { c.prefix = '/new'; }", 'update({ a: { b: { c: opts } } });'],
    ["function update({ root }) { root.options.prefix = '/new'; }", 'update({ root: { options: opts } });'],
    ["function update(box) { box.root.options.prefix = '/new'; }", 'update({ root: { options: opts } });'],
  ]) {
    const document = await scan(lines);
    assert.equal(factLines(document).some((line) => line.includes('/old')), false, lines.join(' '));
    assert.equal(document.facts.length > 0 && document.facts.every((fact) => fact.dynamic === true || fact.pathAnchor === 'base'), true, lines.join(' '));
  }
  // 읽기만 하는 도우미는 그대로 확정한다(과잉 보수 방지).
  const readOnly = await scan(['function peek({ root: { options } }) { return options.prefix; }', 'peek({ root: { options: opts } });']);
  assert.deepEqual(factLines(readOnly).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /old/x']);
});

test('바뀔 수 있는 속성에서 옮겨 담은 라우터·핸들러는 아는 후보로 확정하거나 범위를 좁히지 않는다', async () => {
  // PR #64 재검토 2차 H3: `alias.r = b` 뒤 `const r = box.r; r.get('/ping', h)`는 선언도 한계도 없었고, `let r = a; r = box.r`는
  // `/a/ping`만 범위여서 실제 200인 `/b/ping`이 isthmus 오류로 남았다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);", 'const box = { r: a }; const alias = box; alias.r = b;'];
  for (const lines of [
    ["const r = box.r; r.get('/ping', h);"],
    ["const r = box.r; const s = r; s.get('/ping', h);"],
    ["const { r } = box; r.get('/ping', h);"],
    ["let r = a; r = box.r; r.get('/ping', h);"],
    ["const r = process.env.X ? box.r : a; r.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    const unscoped = limitationsWith(document, UNFOLLOWED_WRITE);
    assert.deepEqual(unscoped.map((entry) => entry.scope), [undefined], lines.join(' '));
  }
  // 바뀌지 않는 속성에서 옮겨 담은 라우터는 그대로 확정한다.
  const clean = await scanNodeProject(expressApp([...routers.slice(0, 5), 'const box = { r: a };', "const r = box.r; r.get('/ping', h);", "const { r: again } = box; again.get('/pong', h);"]));
  assert.deepEqual(factLines(clean).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /a/ping', 'GET root /a/pong']);
  assert.equal(limitationsWith(clean, UNFOLLOWED_WRITE).length, 0);

  // 별칭으로 바꾼 핸들러 속성은 초기값의 종료 함수로 판단하지 않는다(직접 읽기와 옮겨 담은 읽기 모두).
  const handlers = await scanNodeProject(expressApp([
    'const held = { h: (q, s) => s.end() }; const other = held; other.h = (q, s, next) => next();',
    "app.use('/held', held.h);",
    "const copied = held.h; app.use('/copied', copied);",
    'const kept = { h: (q, s) => s.end() };',
    "app.use('/kept', kept.h);",
  ]));
  assert.deepEqual(factLines(handlers).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /kept', 'ANY root /kept/{**}']);
  assert.deepEqual(limitationsWith(handlers, 'route-coverage: 2 registration(s) of a value passed to use() that tsograph could not resolve').map((entry) => entry.scope), [{ templatePrefixes: ['/copied', '/held'] }]);
});

test('스코프의 경로 원소 합이 문서 상한을 넘으면 넘기는 스코프만 문서 전체 한계로 두어 isthmus가 문서를 받게 한다', async () => {
  // 재검토 3차 H12: 패키지 미들웨어 6개 × 리터럴 경로 1,667개 = 10,002개는 isthmus의 문서당 상한(10,000)을 넘어 문서째 거부됐다.
  const paths = Array.from({ length: 1667 }, (_, index) => `'/p${index}'`).join(', ');
  const app = (count: number): Record<string, string> => {
    const names = Array.from({ length: count }, (_, index) => `m${index}`);
    return {
      'package.json': packageJson({ express: '5.2.1', ...Object.fromEntries(names.map((name) => [`pkg-${name}`, '1.0.0'])) }),
      'server.js': ["const express = require('express');", ...names.map((name) => `const ${name} = require('pkg-${name}');`), 'const app = express();', `app.use([${paths}], ${names.join(', ')});`, 'app.listen(3000);'].join('\n'),
    };
  };
  const size = (document: NodeDocumentView): number => (document.limitationScopes ?? []).reduce((sum, scope) => sum + ((scope['templatePrefixes'] as string[] | undefined)?.length ?? 0), 0);
  const six = await scanNodeProject(app(6));
  const provided = limitationsWith(six, 'framework-provided-routes: 1667 registration(s) of middleware from pkg-m');
  assert.equal(provided.length, 6);
  assert.equal(provided.filter((entry) => entry.scope !== undefined).length, 5);
  assert.equal(size(six), 5 * 1667);
  // 상한 안이면 모두 좁힌다.
  const five = await scanNodeProject(app(5));
  assert.equal(limitationsWith(five, 'framework-provided-routes: 1667 registration(s) of middleware from pkg-m').filter((entry) => entry.scope !== undefined).length, 5);
  assert.equal(size(five), 5 * 1667);
});

test('Node 응답 메서드로 이은 404 처리기는 끝이 열린 ANY가 아니고, 모르는 메서드를 거친 404는 한계로 낸다', async () => {
  // PR #64 재검토 3차 H1: 아래 두 처리기는 항상 404인데 `ANY /{**}` 선언이 되어 없는 경로를 부르는 호출이 모두 일치했다.
  const document = await scanNodeProject(expressApp([
    "app.get('/x', (q, res) => res.end());",
    "app.use((q, res) => res.setHeader('X-Mode', 'x').status(404).end());",
    "app.use((q, res) => res.on('finish', () => {}).status(404).end());",
  ]));
  assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /x']);
  assert.deepEqual(limitationsWith(document, 'route-coverage: '), []);

  const unproven = await scanNodeProject(expressApp([
    "app.use('/custom', (q, res) => res.custom('x').status(404).end());",
    "app.use('/call', (q, res) => { res.status.call(res, 404); res.end(); });",
  ]));
  assert.deepEqual(factLines(unproven), []);
  assert.deepEqual(limitationsWith(unproven, 'route-coverage: ').map((entry) => [entry.text.includes(`2 ${UNCLEAR_404}`), entry.scope]), [[true, { templatePrefixes: ['/call', '/custom'] }]]);
});

test('조건 아래 블록이나 읽기보다 뒤에 있는 var 초기값은 읽는 값으로 확정하지 않는다', async () => {
  // PR #64 재검토 3차 H2: `if (false) { var s = 'v2'; } app.get('/api/' + s, h)`는 실제 `/api/undefined`인데 `/api/v2`였다.
  const document = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "if (false) { var s = 'v2'; }",
    "app.get('/api/' + s, h);",
    "if (false) var bare = 'v5';",
    "app.get('/bare/' + bare, h);",
    "app.get('/early/' + late, h);",
    "var late = 'v6';",
    // 최상위·함수 본문·for 머리의 초기값과 let·const는 그대로 읽는다.
    "var top = 'v1'; app.get('/top/' + top, h);",
    "for (var head = 'v3'; false;) {}",
    "app.get('/for/' + head, h);",
    "function setup() { var inner = 'v4'; { const scoped = 'v7'; app.get('/fn/' + inner + '/' + scoped, h); } }",
    'setup();',
    "function later() { app.get('/hoisted/' + top, h); }",
    'later();',
  ]));
  assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), [
    'GET root /api/{dynamic}', 'GET root /bare/{dynamic}', 'GET root /early/{dynamic}', 'GET root /fn/v4/v7', 'GET root /for/v3', 'GET root /hoisted/v1', 'GET root /top/v1',
  ]);
});

test('펼침으로 옮겨 담아 넘긴 객체를 매개변수로 바꾸면 Fastify 옵션의 prefix를 확정하지 않는다', async () => {
  // PR #64 재검토 3차 H2: `update([...[opts]])`가 `[o]`로 받아 `o.prefix = '/new'`로 바꾸는데, 배열 펼침을 한 겹 더 담은 것으로
  // 세어 `/old/x`를 냈다(실제는 `/new/x`).
  const scan = (lines: readonly string[]): Promise<NodeDocumentView> => scanNodeProject({
    'package.json': packageJson({ fastify: '5.2.1' }),
    'tsconfig.json': ambientTypesFreeConfig,
    'src/app.js': ["const fastify = require('fastify');", 'const app = fastify();', "async function routes(instance) { instance.get('/x', async () => 1); }", "const opts = { prefix: '/old' };", ...lines, 'app.register(routes, opts);', 'module.exports = app;'].join('\n'),
  });
  for (const lines of [
    ["function update([o]) { o.prefix = '/new'; }", 'update([...[opts]]);'],
    ["function update([o]) { o.prefix = '/new'; }", 'const list = [opts];', 'update([...list]);'],
    ["function update([o]) { o.prefix = '/new'; }", 'update([...[...[opts]]]);'],
    ["function update({ a }) { a.prefix = '/new'; }", 'update({ ...{ a: opts } });'],
    ["function update(o) { o.prefix = '/new'; }", 'update(...[opts]);'],
    ["function update(first, o) { o.prefix = '/new'; }", 'update(1, ...[opts]);'],
    ["function update(...list) { list[0].prefix = '/new'; }", 'update(...[opts]);'],
  ]) {
    const document = await scan(lines);
    assert.equal(factLines(document).some((line) => line.includes('/old')), false, lines.join(' '));
    assert.equal(document.facts.length > 0 && document.facts.every((fact) => fact.dynamic === true || fact.pathAnchor === 'base'), true, lines.join(' '));
  }
  // 읽기만 하는 도우미와, 얕은 복사본의 자기 속성만 바꾸는 도우미는 그대로 확정한다(과잉 보수 방지).
  for (const lines of [
    ['function peek([o]) { return o.prefix; }', 'peek([...[opts]]);'],
    ["function update(o) { o.prefix = '/new'; }", 'update({ ...opts });'],
  ]) {
    assert.deepEqual(factLines(await scan(lines)).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /old/x'], lines.join(' '));
  }
});

test('구조 분해로 선언하고 다시 대입한 라우터는 초기값도 후보이고, 원본으로 바꾼 속성은 별칭으로 읽어도 바뀐 것이다', async () => {
  // PR #64 재검토 3차 H3: `let { r } = { r: a }; if (false) r = b; r.get('/ping', h)`는 실제 `/a/ping`인데 범위가 `/b/ping`뿐이었다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);"];
  const conditional = 'route-coverage: 2 route registration(s) run only under a condition';
  for (const lines of [
    ["let { r } = { r: a }; if (false) r = b; r.get('/ping', h);"],
    ["const box = { r: a }; let { r } = box; if (false) r = b; r.get('/ping', h);"],
    ["let { r: s } = { r: a }; if (process.env.X) s = b; s.get('/ping', h);"],
    // 매개변수 패턴은 호출 인자에서 초기값을 얻는다.
    ["function setup({ r }) { if (process.env.X) r = b; r.get('/ping', h); }", 'setup({ r: a });'],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    assert.deepEqual(limitationsWith(document, conditional).map((entry) => entry.scope), [{ methods: ['GET'], templates: ['/a/ping', '/b/ping'] }], lines.join(' '));
  }
  // 초기값을 풀지 못하는 패턴(배열, 나머지 원소)은 후보가 실제 값을 모두 담지 못하므로 범위 없는 한계를 함께 낸다.
  for (const lines of [
    ["let [r] = [a]; if (false) r = b; r.get('/ping', h);"],
    ["let { ...rest } = { r: a }; if (false) rest = b; rest.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    assert.deepEqual(limitationsWith(document, UNFOLLOWED_WRITE).map((entry) => entry.scope), [undefined], lines.join(' '));
  }

  // 같은 객체를 가리키는 이름은 한 동치류다: 원본 이름으로 바꾼 속성을 별칭으로 읽어도 초기값의 함수가 아니다.
  // 예전에는 `alias.h`를 초기값의 통과 미들웨어로 보고 실제 종료 처리기의 경로를 한계 없이 뺐다.
  const handlers = await scanNodeProject(expressApp([
    'const first = (q, s, next) => next();',
    'const box = { h: first }; const alias = box; const third = alias; box.h = (q, s) => s.end();',
    "app.use('/held', alias.h);",
    "app.use('/third', third.h);",
    'const inner = { h: first }; const outer = { inner }; const part = outer.inner; outer.inner.h = (q, s) => s.end();',
    "app.use('/part', part.h);",
    'const kept = { h: (q, s) => s.end() }; const same = kept;',
    "app.use('/kept', same.h);",
  ]));
  assert.deepEqual(factLines(handlers).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /kept', 'ANY root /kept/{**}']);
  assert.deepEqual(limitationsWith(handlers, 'route-coverage: 3 registration(s) of a value passed to use() that tsograph could not resolve').map((entry) => entry.scope), [{ templatePrefixes: ['/held', '/part', '/third'] }]);
});

test('헤더를 보낸 뒤에 쓴 상태와 전송 전의 계산한 호출을 실행 순서대로 따져 404 처리기를 가린다', async () => {
  // PR #64 재검토 4차 H1: `res.status(404).end().status(200)`은 404를 보내는데 `ANY /{**}` 선언이 됐고, `res.end().status(404)`는
  // 200을 보내는데 선언에서 빠졌다. `res.status(404)[k](200).end()`는 실제 200인데 한계 없이 빠졌다.
  const document = await scanNodeProject(expressApp([
    "app.get('/x', (q, res) => res.end());",
    "app.use('/sent', (q, res) => res.end().status(404));",
    "const k = 'status';",
    "app.use('/computed', (q, res) => res.setHeader('X-Mode', 'x').status(404)[k](200).end());",
    'app.use((q, res) => res.status(404).end().status(200));',
  ]));
  assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /sent', 'ANY root /sent/{**}', 'GET root /x']);
  assert.deepEqual(limitationsWith(document, 'route-coverage: ').map((entry) => [entry.text.includes(`1 ${UNCLEAR_404}`), entry.scope]), [[true, { templatePrefixes: ['/computed'] }]]);
});

test('조건 없이 실행되는 블록의 var 초기값은 그대로 읽고, 거쳤는지 모르는 var로 받은 라우터의 등록은 조건부 후보로 남긴다', async () => {
  // PR #64 재검토 4차 H2: `{ var r = app; } r.get('/x', h)`의 실제 `/x`가 선언도 한계도 없이 빠졌다(`if (true)`로 감싸도 같았다).
  const always = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "{ var r1 = app; } r1.get('/block', h);",
    "if (true) { var r2 = app; } r2.get('/true', h);",
    "if (false) {} else { var r3 = app; } r3.get('/else', h);",
    "if (!0) var r4 = app; r4.get('/bare', h);",
    "label: { var r5 = app; } r5.get('/label', h);",
    "{ { var s = 'v2'; } } app.get('/api/' + s, h);",
    "function setup() { { var r6 = app; } r6.get('/fn', h); }",
    'setup();',
  ]));
  assert.deepEqual(factLines(always).map((line) => line.split(' ').slice(0, 3).join(' ')), [
    'GET root /api/v2', 'GET root /bare', 'GET root /block', 'GET root /else', 'GET root /fn', 'GET root /label', 'GET root /true',
  ]);
  assert.deepEqual(limitationsWith(always, 'route-coverage: '), []);

  // 조건을 모르는 if, 죽은 갈래, 반복문, switch, try, 밖으로 빠져나가는 레이블 블록은 초기값을 거쳤다고 볼 수 없다. 그 자리의 값은
  // 초기값이거나 undefined이므로 초기값의 라우터를 조건부 후보로 남긴다.
  const maybe = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "if (process.env.X) { var c1 = app; } c1.get('/cond', h);",
    "if (false) { var c2 = app; } c2.get('/dead', h);",
    "for (const i of []) { var c3 = app; } c3.get('/loop', h);",
    "switch (process.env.X) { case 'a': var c4 = app; } c4.get('/switch', h);",
    "try { var c5 = app; } catch {} c5.get('/try', h);",
    "out: { if (process.env.X) break out; var c6 = app; } c6.get('/break', h);",
    "c7.get('/early', h); var c7 = app;",
  ]));
  assert.deepEqual(factLines(maybe), []);
  assert.deepEqual(limitationsWith(maybe, 'route-coverage: 7 route registration(s) run only under a condition').map((entry) => entry.scope), [
    { methods: ['GET'], templates: ['/break', '/cond', '/dead', '/early', '/loop', '/switch', '/try'] },
  ]);
});

test('구조 분해 원소의 기본값도 라우터 후보이고, 컨테이너에 담았다 꺼낸 별칭은 원본의 변경을 본다', async () => {
  // PR #64 재검토 4차 H3: `let { r = a } = { r: false ? b : undefined }; if (false) r = b; r.get('/ping', h)`는 실제 `/a/ping`인데
  // 기본값을 후보에 넣지 않아 범위가 `/b/ping`뿐이었다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);"];
  for (const lines of [
    ["let { r = a } = { r: false ? b : undefined }; if (false) r = b; r.get('/ping', h);"],
    ["const { r = a } = { r: false ? b : undefined }; r.get('/ping', h);"],
    ["const box = { r: process.env.X ? b : undefined }; const { r: s = a } = box; s.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    assert.deepEqual(limitationsWith(document, 'route-coverage: ').map((entry) => [entry.text.includes('run only under a condition'), entry.scope]), [[true, { methods: ['GET'], templates: ['/a/ping', '/b/ping'] }]], lines.join(' '));
  }
  // 속성이 아예 없으면 기본값이 값이고, 속성이 조건 없이 라우터면 기본값은 쓰이지 않는다(과잉 보수 방지).
  const absent = await scanNodeProject(expressApp([...routers, "const { r = a } = {}; r.get('/ping', h);", "const { s = a } = { s: b }; s.get('/pong', h);"]));
  assert.deepEqual(factLines(absent).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /a/ping', 'GET root /b/pong']);
  assert.deepEqual(limitationsWith(absent, 'route-coverage: '), []);

  // 원본을 객체·배열에 담았다가 꺼낸 별칭은 원본과 같은 객체다: 원본 이름으로 바꾼 속성을 별칭으로 읽어도 초기값의 함수가 아니다.
  // 예전에는 `alias.h`를 초기값의 통과 미들웨어로 보고 실제 종료 처리기의 경로를 한계 없이 뺐다.
  const handlers = await scanNodeProject(expressApp([
    'const first = (q, s, next) => next();',
    'const box = { h: first }; const holder = { box }; const alias = holder.box; box.h = (q, s) => s.end();',
    "app.use('/held', alias.h);",
    'const item = { h: first }; const list = [item]; const picked = list[0]; item.h = (q, s) => s.end();',
    "app.use('/listed', picked.h);",
    'const leaf = { h: first }; const mid = { leaf }; const top = { mid }; const deep = top.mid.leaf; leaf.h = (q, s) => s.end();',
    "app.use('/deep', deep.h);",
    'const named = { h: first }; const wrap = { inner: named }; const { inner } = wrap; named.h = (q, s) => s.end();',
    "app.use('/named', inner.h);",
    // 바뀌지 않는 원본은 컨테이너를 거쳐도 그대로 읽는다.
    'const kept = { h: (q, s) => s.end() }; const keeper = { kept }; const same = keeper.kept;',
    "app.use('/kept', same.h);",
  ]));
  assert.deepEqual(factLines(handlers).map((line) => line.split(' ').slice(0, 3).join(' ')), ['ANY root /kept', 'ANY root /kept/{**}']);
  assert.deepEqual(limitationsWith(handlers, 'route-coverage: 4 registration(s) of a value passed to use() that tsograph could not resolve').map((entry) => entry.scope), [{ templatePrefixes: ['/deep', '/held', '/listed', '/named'] }]);
});

test('초기값보다 먼저 불릴 수 있는 함수가 읽는 var는 초기값으로 확정하지 않는다', async () => {
  // PR #64 재검토 5차 H2. 실제 Express: `mount(app); { var part = 'old'; } function mount(a) { a.get('/api/' + part, h); }`는
  // `part`가 undefined일 때 등록해 `/api/undefined`다. 예전에는 다른 함수 안의 읽기를 늘 초기값 뒤로 보고 `/api/old`를 냈다.
  const early = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "mount1(app); { var p1 = 'old'; } function mount1(a) { a.get('/one/' + p1, h); }",
    "mount2(app); var p2 = 'old'; function mount2(a) { a.get('/two/' + p2, h); }",
    "const mount3 = (a) => { a.get('/three/' + p3, h); }; mount3(app); var p3 = 'old';",
    "const api4 = { mount(a) { a.get('/four/' + p4, h); } }; api4.mount(app); var p4 = 'old';",
    "(function () { app.get('/five/' + p5, h); })(); var p5 = 'old';",
  ]));
  assert.deepEqual(factLines(early).map((line) => line.split(' ').slice(0, 3).join(' ')), [
    'GET root /five/{dynamic}', 'GET root /four/{dynamic}', 'GET root /one/{dynamic}', 'GET root /three/{dynamic}', 'GET root /two/{dynamic}',
  ]);
  assert.deepEqual(limitationsWith(early, 'route-coverage: 5 route declaration(s) have paths tsograph could not translate').map((entry) => entry.scope), [
    { methods: ['GET'], templatePrefixes: ['/five', '/four', '/one', '/three', '/two'] },
  ]);
  // 초기값을 거친 뒤에만 불리는 함수는 자리가 앞이어도 그 값을 읽는다(과잉 보수 방지).
  const late = await scanNodeProject(expressApp([
    'const h = (req, res) => res.end();',
    "function mount1(a) { a.get('/one/' + p1, h); } { var p1 = 'old'; } mount1(app);",
    "const mount3 = (a) => { a.get('/three/' + p3, h); }; var p3 = 'old'; mount3(app);",
    "const mount3b = function inner(a) { a.get('/threeb/' + p3b, h); }; var p3b = 'old'; mount3b(app);",
    "const api4 = { mount(a) { a.get('/four/' + p4, h); } }; var p4 = 'old'; api4.mount(app);",
    "var p5 = 'old'; (function () { app.get('/five/' + p5, h); })();",
    "var p6 = 'old'; function mount6(a) { a.get('/six/' + p6, h); } module.exports.mount6 = mount6; mount6(app);",
  ]));
  assert.deepEqual(factLines(late).map((line) => line.split(' ').slice(0, 3).join(' ')), [
    'GET root /five/old', 'GET root /four/old', 'GET root /one/old', 'GET root /six/old', 'GET root /three/old', 'GET root /threeb/old',
  ]);
  assert.deepEqual(limitationsWith(late, 'route-coverage: '), []);
});

test('순환 import로 다른 모듈이 먼저 부르는 내보낸 함수와 static 블록이 먼저 부르는 메서드의 읽기는 뒤의 대입값으로 확정하지 않는다', async () => {
  // PR #64 재검토 6차 H2. 실제 Express 5.2.1(ESM): `entry.js`가 `import './setup.js'; var part; export function mount(a) {
  // a.get('/api/' + part, h); } part = 'old';`이고 `setup.js`가 `entry.js`에서 `mount`를 가져와 최상위에서 부르면, import는
  // 본문보다 먼저 평가되므로 `part`가 undefined일 때 등록한다(`/api/undefined`). 예전에는 같은 파일 안에서 이름을 쓰는 자리만
  // 보아 `/api/old`를 확정했다.
  const manifest = JSON.stringify({ type: 'module', dependencies: { express: '4.21.2' } });
  const setup = "import express from 'express';\nimport { mount } from './entry.js';\nexport const app = express();\nmount(app);\n";
  const scan = (entry: string, setupSource = setup): Promise<NodeDocumentView> => scanNodeProject({ 'package.json': manifest, 'tsconfig.json': ambientTypesFreeConfig, 'src/entry.js': entry, 'src/setup.js': setupSource });
  const route = "a.get('/api/' + part, (q, r) => r.end());";
  for (const entry of [
    `import './setup.js';\nvar part;\nexport function mount(a) { ${route} }\npart = 'old';\n`,
    `import './setup.js';\nexport function mount(a) { ${route} }\nvar part = 'old';\n`,
    `var part;\nfunction mount(a) { ${route} }\npart = 'old';\nexport { mount };\nimport './setup.js';\n`,
  ]) {
    const document = await scan(entry);
    assert.deepEqual(factLines(document).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /api/{dynamic}'], entry);
  }
  // 되돌아오는 import가 없으면 다른 모듈은 이 모듈이 끝난 뒤에야 함수를 받는다: 그대로 읽는다(과잉 보수 방지).
  const acyclic = await scan(`import { app } from './setup.js';\nvar part;\nexport function mount(a) { ${route} }\npart = 'old';\nmount(app);\n`, "import express from 'express';\nexport const app = express();\n");
  assert.deepEqual(factLines(acyclic).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /api/old']);
  // 내보내지 않은 함수는 순환 import가 있어도 다른 모듈이 부르지 못한다.
  const hidden = await scan(`import { app } from './setup.js';\nvar part;\nfunction mount(a) { ${route} }\npart = 'old';\nmount(app);\n`, "import express from 'express';\nimport './entry.js';\nexport const app = express();\n");
  assert.deepEqual(factLines(hidden).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /api/old']);

  // 클래스 본문은 위에서 아래로 실행된다: `static { this.mount(); }`는 뒤의 대입·뒤의 정적 필드 초기값보다 먼저 메서드를 부른다.
  const head = "import express from 'express';\nconst app = express();\nconst h = (q, r) => r.end();\n";
  const single = (body: string): Promise<NodeDocumentView> => scanNodeProject({ 'package.json': manifest, 'tsconfig.json': ambientTypesFreeConfig, 'src/entry.js': head + body });
  for (const body of [
    "var part;\nclass C { static { this.mount(); } static mount() { app.get('/c/' + part, h); } }\npart = 'old';\n",
    "var part;\nclass C { static done = C.mount(); static mount() { app.get('/c/' + part, h); } }\npart = 'old';\n",
    "class C { static { this.mount(); } static part = 'old'; static mount() { app.get('/c/' + this.part, h); } }\n",
    "class C { static { C.mount(); } static part = 'old'; static mount() { app.get('/c/' + C.part, h); } }\n",
  ]) assert.deepEqual(factLines(await single(body)).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /c/{dynamic}'], body);
  // 클래스를 정의할 때 실행되는 코드가 없거나 필드보다 뒤에 있으면 그대로 읽는다.
  for (const body of [
    "var part;\nclass C { static mount(a) { a.get('/c/' + part, h); } }\npart = 'old';\nC.mount(app);\n",
    "class C { static part = 'old'; static { this.mount(); } static mount() { app.get('/c/' + this.part, h); } }\n",
    "class C { static part = 'old'; static mount(a) { a.get('/c/' + C.part, h); } }\nC.mount(app);\n",
  ]) assert.deepEqual(factLines(await single(body)).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /c/old'], body);
});

test('갈래로 고른 객체를 구조 분해한 라우터는 갈래마다의 값과 기본값을 모두 후보로 남긴다', async () => {
  // PR #64 재검토 5차 H3: `let { r = a } = false ? {} : { r: b }; if (false) r = a; r.get('/ping', h)`는 실제 `/b/ping`인데
  // 갈래로 고른 원본을 읽지 못하고 기본값 `a`만 후보로 삼아 범위가 `/a/ping`뿐이었다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);"];
  for (const lines of [
    ["let { r = a } = false ? {} : { r: b }; if (false) r = a; r.get('/ping', h);"],
    ["const { r = a } = false ? {} : { r: b }; r.get('/ping', h);"],
    ["const { r } = process.env.X ? { r: a } : { r: b }; r.get('/ping', h);"],
    ["const { r = a } = (process.env.X ? undefined : { r: b }) ?? {}; r.get('/ping', h);"],
    ["const first = {}; const { r = a } = process.env.X ? first : { r: b }; r.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    assert.deepEqual(limitationsWith(document, 'route-coverage: ').filter((entry) => entry.text.includes('run only under a condition')).map((entry) => entry.scope), [{ methods: ['GET'], templates: ['/a/ping', '/b/ping'] }], lines.join(' '));
  }
  // 읽지 못한 갈래가 있으면 후보 목록이 모자란다: 읽은 후보의 범위와 함께 "정하지 못함"을 범위 없는 한계로 남긴다.
  const unread = await scanNodeProject(expressApp([...routers, "const { r = a } = process.env.X ? load() : { r: b }; r.get('/ping', h);"]));
  assert.deepEqual(factLines(unread), []);
  assert.equal(limitationsWith(unread, 'route-coverage: ').some((entry) => entry.text.includes('router reference(s) go through a variable or property') && entry.scope === undefined), true);
  // 갈래가 아닌 원본은 그대로다(과잉 보수 방지).
  const plain = await scanNodeProject(expressApp([...routers, "const { r = a } = {}; r.get('/ping', h);", "const { s = a } = { s: b }; s.get('/pong', h);"]));
  assert.deepEqual(factLines(plain).map((line) => line.split(' ').slice(0, 3).join(' ')), ['GET root /a/ping', 'GET root /b/pong']);
});

test('후보 가운데 일부만 라우터로 풀었으면 푼 후보의 경로만으로 한계 범위를 좁히지 않는다', async () => {
  // PR #64 재검토 6차 H3: `const routers = [b]; let { r } = false ? { r: a } : { r: routers[0] }; if (false) r = a;
  // r.get('/ping', h)`는 실제 `/b/ping`이다. 속성을 찾고도 값(`routers[0]`)을 라우터로 풀지 못한 갈래가 있는데 다른 갈래의 `a`만
  // 후보로 삼아 범위가 `/a/ping`뿐이었다. 풀지 못한 후보는 어느 라우터든 될 수 있으므로 범위 없는 한계를 함께 남긴다.
  const routers = ['const h = (req, res) => res.end();', 'const a = express.Router();', 'const b = express.Router();', "app.use('/a', a);", "app.use('/b', b);", 'const routers = [b];'];
  const unfollowed = 'router reference(s) go through a variable or property';
  for (const lines of [
    ["let { r } = false ? { r: a } : { r: routers[0] }; if (false) r = a; r.get('/ping', h);"],
    ["const { r } = false ? { r: a } : { r: routers[0] }; r.get('/ping', h);"],
    ["const { r = a } = { r: routers[0] }; r.get('/ping', h);"],
    ["const { r } = process.env.X ? { r: a } : { r: pick() }; r.get('/ping', h);"],
    // 구조 분해가 아닌 갈래·대체식·다시 대입도 같은 후보 목록이다.
    ["const r = false ? a : routers[0]; r.get('/ping', h);"],
    ["const r = routers[1] || a; r.get('/ping', h);"],
    ["const r = routers[1] ?? a; r.get('/ping', h);"],
    ["let r = a; if (false) r = routers[0]; r.get('/ping', h);"],
    ["let r = routers[0]; if (false) r = a; r.get('/ping', h);"],
    // 같은 이름으로 가린 `undefined`는 전역 값이 아니라 풀지 못한 후보다.
    ["const undefined = routers[0]; const r = false ? a : undefined; r.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.deepEqual(factLines(document), [], lines.join(' '));
    const coverage = limitationsWith(document, 'route-coverage: ');
    assert.equal(coverage.some((entry) => entry.text.includes(unfollowed) && entry.scope === undefined), true, lines.join(' '));
    assert.deepEqual(coverage.filter((entry) => entry.text.includes('run only under a condition')).map((entry) => entry.scope?.['templates']), [['/a/ping']], lines.join(' '));
  }
  // 라우터가 아님이 보이는 갈래(`undefined`·`null`)와 모든 갈래를 푼 경우는 범위 있는 한계뿐이다(과잉 보수 방지).
  for (const lines of [
    ["const r = process.env.X ? a : undefined; r.get('/ping', h);"],
    ["const r = null ?? a; r.get('/ping', h);"],
    ["let r = null; if (process.env.X) r = a; r.get('/ping', h);"],
    ["const { r = a } = { r: undefined }; r.get('/ping', h);"],
    ["const r = process.env.X ? a : b; r.get('/ping', h);"],
  ]) {
    const document = await scanNodeProject(expressApp([...routers, ...lines]));
    assert.equal(limitationsWith(document, 'route-coverage: ').some((entry) => entry.text.includes(unfollowed)), false, lines.join(' '));
  }
});

/** 프레임워크 하나의 앱 소스를 훑는다. */
const scanApp = (dependencies: Record<string, string>, source: string): ReturnType<typeof scanNodeProject> => scanNodeProject({ 'package.json': packageJson(dependencies), 'src/app.ts': source });

/** Express 앱 소스의 앞부분이다. */
const EXPRESS_HEAD = "import express from 'express';\nconst h = (req: any, res: any) => { res.end(); };\nconst app = express();\n";

test('인스턴스를 돌려주는 체인 메서드 뒤의 등록을 잃지 않고, 모르는 멤버 뒤의 등록은 센다', async () => {
  const cases: [Record<string, string>, string, string][] = [
    [{ fastify: '5.2.0' }, "import Fastify from 'fastify';\nconst app = Fastify().withTypeProvider<any>();\napp.get('/a', async () => 1);", '/a'],
    [{ fastify: '5.2.0' }, "import Fastify from 'fastify';\nconst app = Fastify();\napp.setErrorHandler(() => {}).get('/a', async () => 1);", '/a'],
    [{ hono: '4.6.0' }, "import { Hono } from 'hono';\nconst app = new Hono().onError((e, c) => c.text('e'));\napp.get('/a', (c) => c.text('a'));", '/a'],
    [{ express: '5.1.0' }, `${EXPRESS_HEAD}app.param('id', (req: any, res: any, next: any) => next()).get('/a', h);`, '/a'],
  ];
  for (const [dependencies, source, path] of cases) {
    const document = await scanApp(dependencies, source);
    assert.equal(factLines(document).filter((line) => line.startsWith(`GET root ${path} `)).length, 1, source);
    assert.equal(limitationsWith(document, 'route-coverage:').length, 0, source);
  }
  const unknown = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}(app as any).decorated().get('/a', h);`);
  assert.deepEqual(factLines(unknown), []);
  assert.equal(limitationsWith(unknown, 'route-coverage: 1 registration call(s) are made on a value that comes from a router').length, 1);
  // 대조군: 서버 객체에 부르는 get은 등록이 아니다.
  const server = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}app.get('/a', h);\n(app.listen(3) as any).get('/b', h);`);
  assert.equal(factLines(server).length, 1);
  assert.equal(limitationsWith(server, 'route-coverage:').length, 0);
});

test('계산된 멤버 등록은 상수면 사실이고 아니면 route-coverage다', async () => {
  const constant = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}const M = 'post';\napp[M]('/a', h);\napp['get']('/b', h);`);
  assert.deepEqual(factLines(constant), ['GET root /b optional #1 ci', 'POST root /a optional #0 ci']);
  assert.equal(limitationsWith(constant, 'route-coverage:').length, 0);
  const dynamic = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}declare const m: 'get' | 'post';\napp[m]('/a', h);`);
  assert.deepEqual(factLines(dynamic), []);
  const [note, ...rest] = limitationsWith(dynamic, 'route-coverage:');
  assert.equal(rest.length, 0);
  assert.match(note!.text, /method name is computed/u);
  assert.deepEqual(note!.scope, { templatePrefixes: ['/a'] });
});

test('여러 객체를 도는 등록은 첫 원소의 경로로 확정하지 않는다', async () => {
  const many = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}[{ p: '/z' }, { p: '/y' }].forEach((r) => app.get(r.p, h));`);
  assert.equal(factLines(many).some((line) => line.includes(' /z ') || line.includes(' /y ')), false);
  assert.equal(many.limitations.length > 0, true);
});

test('기다리지 않은 async 등록의 await 뒤에는 순서를 싣지 않고, 기다린 등록에는 싣는다', async () => {
  const boot = "async function boot() {\n  app.get('/early', h);\n  await Promise.resolve();\n  app.get('/late', h);\n}\n";
  const floating = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}${boot}boot();\napp.get('/:any', h);`);
  assert.deepEqual(factLines(floating), ['GET root /early optional #0 ci', 'GET root /late optional ci', 'GET root /{} optional #1 ci']);
  const awaited = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}${boot}await boot();\napp.get('/:any', h);`);
  assert.deepEqual(factLines(awaited), ['GET root /early optional #0 ci', 'GET root /late optional #1 ci', 'GET root /{} optional #2 ci']);
  const contained = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}${boot}boot();`);
  assert.deepEqual(factLines(contained), ['GET root /early optional #0 ci', 'GET root /late optional #1 ci']);
});

test('응답을 다른 함수에 맡기거나 던지기만 하는 use()는 ANY로 확정하지 않는다', async () => {
  for (const fn of [
    "(req: any, res: any) => { throw new Error('nope'); }",
    '(req: any, res: any) => { send404(res); }',
  ]) {
    const document = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}declare function send404(res: any): void;\napp.get('/a', h);\napp.use(${fn});`);
    assert.deepEqual(factLines(document), ['GET root /a optional #0 ci'], fn);
    assert.equal(limitationsWith(document, 'route-coverage: ').filter((entry) => entry.text.includes('a use() function')).length, 1, fn);
  }
  // 대조군: 직접 200으로 답하는 함수는 그대로 끝이 열린 라우트다.
  const responds = await scanApp({ express: '5.1.0' }, `${EXPRESS_HEAD}app.use((req: any, res: any) => { res.send('ok'); });`);
  assert.equal(factLines(responds).some((line) => line.startsWith('ANY root /{**}')), true);
});
