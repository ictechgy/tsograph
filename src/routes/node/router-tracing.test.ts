/**
 * 라우터를 함수·콜백·getter·계산된 이름으로 건네는 코드의 회귀 검사다(2026-12-30 이중 리뷰): 등록은 사실이나 한계 중 하나를
 * 남겨야 하고, 값을 하나로 증명하지 못한 이름·경로를 확정 사실로 내지 않는다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { factLines, limitationsWith, type NodeDocumentView, packageJson, scanNodeProject } from './testing.test.ts';

/** 콜백·매개변수로 받은 라우터를 따라가지 못한 한계의 앞부분이다. */
const UNRESOLVED_PARAMETER = 'route registration call(s) are made on a function parameter';

/** 라우터를 넘겼지만 걷지 않은 호출의 한계다. */
const UNFOLLOWED_CALL = 'call(s) pass a router to a project function';

/** 라우터에서 온 값에 한 등록의 한계다. */
const UNFOLLOWED_REGISTRATION = 'registration call(s) are made on a value that comes from a router';

/** 라우터 후보를 다 알지 못한 참조의 한계다. */
const UNFOLLOWED_WRITE = 'router reference(s) go through a variable or property';

/** 이름을 계산한 멤버로 등록한 한계다. */
const COMPUTED_NAME = 'a route whose method name is computed';

/**
 * Express 앱 하나짜리 TS 프로젝트를 스캔한다.
 *
 * @param body `app`과 `h`를 쓰는 문장
 * @returns 문서
 */
function scanExpress(...body: readonly string[]): Promise<NodeDocumentView> {
  return scanNodeProject({
    'package.json': packageJson({ express: '5.1.0' }),
    'src/app.ts': ["import express from 'express';", 'const h = (req: any, res: any) => { res.end(); };', 'export const app = express();', ...body].join('\n'),
  });
}

/**
 * CommonJS Express 앱을 스캔한다. `src/users.js`는 매개변수에 타입이 없는 등록 함수다.
 *
 * @param body `app`·`users`·`posts`를 쓰는 문장
 * @param files 더하거나 바꿀 파일
 * @returns 문서
 */
function scanCommonJs(body: string, files: Record<string, string> = {}): Promise<NodeDocumentView> {
  return scanNodeProject({
    'package.json': packageJson({ express: '5.1.0' }),
    'src/app.js': `const express = require('express');\nconst app = express();\nconst users = require('./users');\nconst posts = require('./posts');\n${body}\nmodule.exports = app;\n`,
    'src/users.js': "module.exports = function (app) { app.get('/users', (req, res) => res.json([])); };\n",
    'src/posts.js': "module.exports = function (app) { app.get('/posts', (req, res) => res.json([])); };\n",
    ...files,
  });
}

/**
 * 문서의 `route-coverage:` 한계 가운데 문구가 든 것의 스코프를 고른다.
 *
 * @param document 문서
 * @param phrase 문구
 * @returns 스코프 목록(스코프 없는 한계는 undefined)
 */
function coverageScopes(document: NodeDocumentView, phrase: string): (Record<string, unknown> | undefined)[] {
  return limitationsWith(document, 'route-coverage: ').filter((entry) => entry.text.includes(phrase)).map((entry) => entry.scope);
}

test('계산된 이름으로 등록하는 도우미가 돌려준 라우터에 이어 붙인 등록도 읽는다', async () => {
  // Astra H01: 본문만 걷고 반환값을 버려 `POST /y`가 사실도 한계도 없이 사라졌다.
  const expected = ['GET root /x optional #0 ci', 'POST root /y optional #1 ci'];
  for (const key of ["'get'", 'M']) {
    assert.deepEqual(factLines(await scanExpress("const M = 'get';", `function install(r: any) { r[${key}]('/x', h); return r; }`, "install(app).post('/y', h);")), expected, key);
  }
  const unknown = await scanExpress('declare const M: string;', "function install(r: any) { r[M]('/x', h); return r; }", "install(app).post('/y', h);");
  assert.equal(factLines(unknown).some((line) => line.startsWith('POST root /y')), true);
  assert.deepEqual(coverageScopes(unknown, COMPUTED_NAME), [{ templatePrefixes: ['/x'] }]);
});

test('수신자 후보를 다 풀지 못하면 계산된 이름의 등록에도 범위 없는 한계를 남긴다', async () => {
  // Astra H02: 실제로는 `b`에 등록되는데 유일한 한계의 범위가 `/a/ping`이었다.
  const mounts = ['const a = express.Router(), b = express.Router();', "app.use('/a', a); app.use('/b', b);", "const method = process.env.POST ? 'post' : 'get';"];
  for (const call of ["(r as any)[method]('/ping', h);", "r.get('/ping', h);"]) {
    const document = await scanExpress(...mounts, 'const routers = [b];', 'const r = false ? a : routers[0];', call);
    assert.deepEqual(factLines(document), [], call);
    assert.deepEqual(coverageScopes(document, UNFOLLOWED_WRITE), [undefined], call);
  }
  // 대조군: 수신자를 하나로 풀면 범위를 유지한다.
  const known = await scanExpress(...mounts, "(a as any)[method]('/ping', h);");
  assert.deepEqual(coverageScopes(known, COMPUTED_NAME), [{ templatePrefixes: ['/a/ping'] }]);
  assert.deepEqual(coverageScopes(known, UNFOLLOWED_WRITE), []);
});

test('묶이지 않은 콜백 매개변수의 속성은 원소 하나의 값으로 확정하지 않는다', async () => {
  // Astra H03: 원소 타입이 `a`와 `b`를 합쳐, 제거한 원소의 `GET /a`만 사실로 나왔다.
  const entries = "const a = { method: 'get', path: '/a' }, b = { method: 'post', path: '/b' };";
  for (const list of ['[a, b].slice(1)', '[b, a].slice(1)', '[a, b]']) {
    const document = await scanExpress(entries, `${list}.forEach((r) => (app as any)[r.method](r.path, h));`);
    assert.deepEqual(factLines(document), [], list);
    assert.deepEqual(coverageScopes(document, COMPUTED_NAME), [undefined], list);
    const paths = await scanExpress(entries, `${list}.forEach((r) => app.get(r.path, h));`);
    assert.deepEqual(factLines(paths), ['GET root {dynamic} - dynamic{"templatePrefixes":["/"]} ci'], list);
  }
  const grown = await scanExpress("const defs = [{ p: '/a' }];", "defs.push({ p: '/b' });", 'defs.forEach((r) => app.get(r.p, h));');
  assert.deepEqual(factLines(grown), ['GET root {dynamic} - dynamic{"templatePrefixes":["/"]} ci']);
  // 라우터를 담은 속성도 같다: 두 라우터 중 하나에만 붙었다고 하지 않는다.
  const routers = await scanExpress('const a = express.Router(), b = express.Router();', "app.use('/a', a); app.use('/b', b);", "[{ r: a }, { r: b }].forEach((x) => x.r.get('/z', h));");
  assert.deepEqual(factLines(routers), []);
  assert.deepEqual(coverageScopes(routers, UNFOLLOWED_WRITE), [undefined]);
});

test('객체 하나로 증명한 속성은 계속 확정한다', async () => {
  const cases: [string, string[]][] = [
    ["const C = { p: '/a', m: 'get' }; const D = C; (app as any)[D.m](D.p, h);", ['GET root /a optional #0 ci']],
    ["function reg(o: { p: string }) { app.get(o.p, h); } reg({ p: '/a' });", ['GET root /a optional #0 ci']],
    ["enum P { a = '/a' } app.get(P.a, h);", ['GET root /a optional #0 ci']],
    ["class C { static p = '/a'; q = '/q'; reg() { app.get(this.q, h); } } app.get(C.p, h); new C().reg();", ['GET root /a optional #0 ci', 'GET root /q optional #1 ci']],
  ];
  for (const [body, expected] of cases) assert.deepEqual(factLines(await scanExpress(body)), expected, body);
  const imported = await scanNodeProject({
    'package.json': packageJson({ express: '5.1.0' }),
    'src/c.ts': "export const p = '/a';\nexport const o = { q: '/b', n: { r: '/c' } };\nexport default { s: '/d' };\n",
    'src/app.ts': "import express from 'express';\nimport * as c from './c';\nimport d, { o } from './c';\nconst h = (req: any, res: any) => { res.end(); };\nconst app = express();\napp.get(c.p, h);\napp.get(c.o.q, h);\napp.get(o.n.r, h);\napp.get(d.s, h);\n",
  });
  assert.deepEqual(factLines(imported), ['GET root /a optional #0 ci', 'GET root /b optional #1 ci', 'GET root /c optional #2 ci', 'GET root /d optional #3 ci']);
});

test('콜백 안에서 앱을 프로젝트 함수에 넘기면 그 함수의 등록을 읽는다', async () => {
  // Opus H-1: 콜백 본문에 라우터 문법이 없으면 보지 않아 사실도 한계도 없었다. 언제 도는지 모르므로 순서는 싣지 않는다.
  for (const body of ["mongoose.connect('x').then(() => { users(app); app.listen(3000); });", 'db.connect((err) => { users(app); });', 'exports.boot = () => { users(app); };']) {
    const document = await scanCommonJs(`posts(app);\n${body}`);
    assert.deepEqual(factLines(document), ['GET root /posts optional #0 ci', 'GET root /users optional ci'], body);
    assert.deepEqual(coverageScopes(document, UNRESOLVED_PARAMETER), [], body);
  }
  // 대조군: 바로 넘기면 순서까지 읽고 한계가 없다.
  const direct = await scanCommonJs('users(app); posts(app);');
  assert.deepEqual(factLines(direct), ['GET root /posts optional #1 ci', 'GET root /users optional #0 ci']);
  assert.deepEqual(limitationsWith(direct, 'route-coverage: '), []);
});

test('어느 함수에 넘기는지 모르거나 매개변수를 라우터로 묶지 못하면 한계로 센다', async () => {
  for (const body of ['[users, posts].forEach((r) => r(app));', "require('fs').readdirSync(dir).forEach((f) => require(dir + f)(app));", 'for (const r of [users, posts]) r(app);']) {
    const document = await scanCommonJs(body);
    assert.deepEqual(factLines(document), [], body);
    assert.deepEqual(coverageScopes(document, UNFOLLOWED_CALL), [undefined], body);
    assert.deepEqual(coverageScopes(document, UNRESOLVED_PARAMETER), [undefined], body);
  }
  // 아무도 부르지 않는 것으로 보이는 등록 함수의 여러 모양.
  const shapes = [
    "module.exports = (app) => { app.route('/r').get((req, res) => res.end()); };",
    "const r = require('express').Router();\nmodule.exports = (app) => { app.use('/api', r); };",
    "module.exports = (app) => { app.get('/w', wrap(async (req, res) => res.end())); };",
    "module.exports = ({ app }) => { app.get('/d', [(req, res) => res.end()]); };",
    "module.exports = (app, verb) => { app[verb]('/c', (req, res) => res.end()); };",
    "module.exports = class { constructor(app) { this.app = app; } routes() { this.app.get('/c', (req, res) => res.end()); } };",
  ];
  for (const source of shapes) assert.deepEqual(coverageScopes(await scanCommonJs('', { 'src/users.js': source, 'src/posts.js': '' }), UNRESOLVED_PARAMETER), [undefined], source);
  // 들어간 함수라도 걷지 않은 안쪽 콜백의 등록은 빠진다.
  const nested = await scanCommonJs('users(app);', { 'src/users.js': "module.exports = (app) => { connect().then(() => { app.get('/late', (req, res) => res.end()); }); };", 'src/posts.js': '' });
  assert.deepEqual(coverageScopes(nested, UNRESOLVED_PARAMETER), [undefined]);
});

test('라우터가 아닌 매개변수와 라이브러리가 준 콜백은 한계로 세지 않는다', async () => {
  const quiet = [
    "export function warm(cache: any, axios: any, v: any) { cache.put('/x', v); axios.get('/u', { headers: {} }); return cache.get('/x'); }",
    'export const start = () => new Promise((resolve) => { app.listen(0, () => resolve(app)); });',
    "function dead(r: any) { r.get('/dead', h); }",
    "const m = new Map(); const getMap = () => m; (getMap() as any).get('/x', h);",
  ];
  for (const body of quiet) {
    const document = await scanExpress("app.get('/x', h);", body);
    assert.deepEqual(factLines(document), ['GET root /x optional #0 ci'], body);
    assert.deepEqual(limitationsWith(document, 'route-coverage: '), [], body);
  }
  const typed = await scanNodeProject({
    'package.json': packageJson({ express: '5.1.0', client: '1.0.0' }),
    'node_modules/client/package.json': '{"name":"client","version":"1.0.0","types":"index.d.ts"}',
    'node_modules/client/index.d.ts': 'export interface Client { get(path: string, done: () => void): void }',
    'src/app.ts': "import express from 'express';\nimport type { Client } from 'client';\nconst app = express();\napp.get('/x', (req: any, res: any) => { res.end(); });\nexport function load(client: Client) { client.get('/u', () => {}); }",
  });
  assert.deepEqual(limitationsWith(typed, 'route-coverage: '), []);
});

test('이미 있는 앱을 돌려주는 함수·메서드·getter 뒤의 등록을 읽는다', async () => {
  // Opus H-2: 라우터 문법이 없는 함수의 반환값을 보지 않아 모두 사실 0개·한계 0개였다.
  const bodies = [
    "const getApp = () => app; getApp().get('/f', h);",
    "const getApp = () => app; const a = getApp(); a.get('/f', h);",
    "function same(r: any) { return r; } same(app).get('/f', h);",
    "class S { private app = express(); getApp() { return this.app; } } new S().getApp().get('/f', h);",
    "class S { app = express(); get server() { return this.app; } } new S().server.get('/f', h);",
  ];
  for (const body of bodies) assert.deepEqual(factLines(await scanExpress(body)), ['GET root /f optional #0 ci'], body);
  const hono = await scanNodeProject({
    'package.json': packageJson({ hono: '4.6.0' }),
    'src/app.ts': "import { Hono } from 'hono';\nconst app = new Hono();\nconst getApp = () => app;\ngetApp().get('/f', (c) => c.text('x'));\nexport default app;",
  });
  assert.deepEqual(factLines(hono), ['GET root /f strict #0']);
});

test('돌려준 라우터를 풀지 못하면 그 뒤의 등록을 한계로 센다', async () => {
  const bodies = [
    "const list = [app]; const getApp = () => list[0]; getApp()!.get('/f', h);",
    "const list = [app]; list[0]!.get('/f', h);",
    "class S { app: any; constructor() { this.app = express(); } get server() { return this.app; } } new S().server.get('/f', h);",
    "class S { app: any; constructor() { this.app = express(); } reg() { this.app.get('/f', h); } } new S().reg();",
  ];
  for (const body of bodies) {
    const document = await scanExpress(body);
    assert.deepEqual(factLines(document), [], body);
    assert.deepEqual(coverageScopes(document, UNFOLLOWED_REGISTRATION), [undefined], body);
  }
  // 어느 라우터를 돌려주는지 모르면 후보마다 조건부다. 자기를 부르는 함수는 끝없이 따라가지 않는다.
  const either = await scanExpress('const other = express.Router();', "app.use('/o', other);", "const pick = (x: any) => { if (x) return app; return other; };", "pick(process.env.X).get('/f', h);");
  assert.deepEqual(factLines(either), []);
  assert.deepEqual(coverageScopes(either, 'run only under a condition'), [{ methods: ['GET'], templates: ['/f', '/o/f'] }]);
  assert.deepEqual(factLines(await scanExpress('function loop(r: any): any { return r.x ? loop(r) : loop(r.y); }', "loop(app).get('/f', h);")), []);
});
