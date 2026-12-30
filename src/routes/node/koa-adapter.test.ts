/**
 * Koa + @koa/router 어댑터의 해석·펼치기 규칙을 합성 임시 프로젝트로 검사한다(오라클 fixture가 덮지 않는 분기).
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { factLines, limitationsWith, type NodeDocumentView, packageJson, scanNodeProject } from './testing.test.ts';

test('prefix() 호출·exclusive·host·redirect·정적 파일·끝을 여는 함수를 다룬다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': '15.1.0', 'koa-static': '5.0.0' }),
    'src/app.ts': [
      "import Koa from 'koa';",
      "import Router from '@koa/router';",
      "import serve from 'koa-static';",
      'const app = new Koa();',
      "const router = new Router({ exclusive: true, host: 'api.example.com' });",
      "router.prefix('/v2');",
      "router.get('/a', (ctx) => { ctx.body = 'a'; });",
      "router.redirect('/old', '/v2/a');",
      "router.use(async (ctx, next) => { await next(); });",
      "router.use('/term', (ctx) => { ctx.body = 'term'; });",
      'app.use(router.routes());',
      "app.use(serve('public'));",
      "app.use((ctx) => { ctx.body = 'last'; });",
      "app.use((ctx) => { ctx.status = 404; });",
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), [
    'ANY root / optional #0 prefix',
    'ANY root /v2/old optional ci narrowed',
    'ANY root /v2/term optional ci narrowed prefix',
    'ANY root /v2/term/{**} - ci narrowed',
    'ANY root /{**} - #0',
    'GET root /v2/a optional ci narrowed',
  ]);
  assert.equal(limitationsWith(document, 'route-dispatch-order-unknown: 3 route declaration(s) belong to an exclusive').length, 1);
  assert.deepEqual(limitationsWith(document, 'framework-provided-routes:').map((entry) => entry.scope), [{ templatePrefixes: ['/'], methods: ['GET', 'HEAD'] }]);
  assert.equal(limitationsWith(document, 'missing-route-usrs: 1').length, 1);
});

test('@koa/router 13(잠금 파일)은 path-to-regexp 6 문법이고 앱에 붙지 않은 라우터는 base다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ '@koa/router': '^13.0.0' }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/@koa/router': { version: '13.1.1' } } }),
    'src/router.js': "const Router = require('@koa/router');\nconst router = new Router({ strict: true, sensitive: true, prefix: '/p/' });\nrouter.get('/users/:id?', (ctx) => { ctx.body = 'u'; });\nrouter.get('/', (ctx) => { ctx.body = 'root'; });\nmodule.exports = router;\n",
  });
  assert.deepEqual(factLines(document), ['GET base /p/ strict #1', 'GET base /p/users strict #0', 'GET base /p/users/{} strict #0']);
});

test('라우터 버전을 모르면 두 문법이 같을 때만 정적 사실이다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ koa: '*', 'koa-router': 'latest' }),
    'src/app.ts': "import Koa from 'koa';\nimport Router from 'koa-router';\nconst app = new Koa();\nconst router = new Router();\nrouter.get('/same/:id', (ctx) => { ctx.body = 's'; });\nrouter.get('/opt/:id?', (ctx) => { ctx.body = 'o'; });\nconst nested = new Router();\nnested.get('/n', (ctx) => { ctx.body = 'n'; });\nrouter.use(['/x', '/y'], nested.routes());\nrouter.use(process.env.P as string, nested.routes());\napp.use(router.routes());\nexport default app;\n",
  });
  assert.deepEqual(factLines(document), [
    'GET root /opt/:id%3F - dynamic{"templatePrefixes":["/opt"]} #1 ci',
    'GET root /same/{} optional #0 ci',
    // 같은 중첩 레이어를 여러 접두사로 복제해도 소스 위치가 같은 한 등록이다(같은 index).
    'GET root /x/n optional #2 ci',
    'GET root /y/n optional #2 ci',
    'GET root {dynamic} - dynamic #2 ci',
  ]);
  assert.equal(limitationsWith(document, 'route-framework-version-unknown:').length, 1);
});

test('펼친 핸들러는 usr 없는 선언이고, 풀지 못한 routes() 값은 route-coverage다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': '15.7.0' }),
    'src/app.ts': [
      "import Koa from 'koa';",
      "import Router from '@koa/router';",
      'declare const handlers: Koa.Middleware[];',
      'declare const other: Router;',
      'const router = new Router();',
      "router.get('/s', ...handlers);",
      'const app = new Koa();',
      'app.use(router.routes());',
      'app.use([other][0]!.routes());',
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /s optional ci']);
  assert.equal(limitationsWith(document, 'route-coverage: 1 registration(s) of a value passed to use() that tsograph could not resolve').length, 1);
});

test('prefix()는 라우터 15.0.0까지 등록 시점마다 누적되고 15.1.0부터 갈아 끼운다', async () => {
  const scan = (version: string, body: readonly string[]): ReturnType<typeof scanNodeProject> => scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': version }),
    'src/app.ts': ["import Koa from 'koa';", "import Router from '@koa/router';", 'const app = new Koa();', "const h = (ctx: any) => { ctx.body = 'x'; };", ...body, 'app.use(r.routes());', 'export default app;'].join('\n'),
  });
  const review = ["const r = new Router({ prefix: '/p' });", "r.get('/a', h);", "r.prefix('/pre');", "r.get('/b', h);", "r.register('/reg', ['GET'], h);"];
  // 실제 라우터의 `stack`: 12.0.2·13.1.1·14.0.0·15.0.0은 `/pre/p/a`, 15.1.0·15.7.0은 `/pre/a`다.
  for (const version of ['12.0.2', '13.1.1', '^14.0.0', '15.0.0']) {
    assert.deepEqual(factLines(await scan(version, review)), ['GET root /pre/b optional #1 ci', 'GET root /pre/p/a optional #0 ci', 'GET root /pre/reg optional #2 ci'], version);
  }
  for (const version of ['15.1.0', '^15.7.0']) {
    assert.deepEqual(factLines(await scan(version, review)), ['GET root /pre/a optional #0 ci', 'GET root /pre/b optional #1 ci', 'GET root /pre/reg optional #2 ci'], version);
  }
  // 버전을 모르거나 범위가 두 규칙에 걸치면 두 규칙이 같은 등록만 확정한다.
  for (const version of ['*', '^15.0.0']) {
    assert.deepEqual(factLines(await scan(version, review)), ['GET root /pre/b optional #1 ci', 'GET root /pre/reg optional #2 ci', 'GET root {dynamic} - dynamic #0 ci'], version);
  }
  // 대조군: 접두사 없이 만든 라우터는 두 규칙이 같다. 조건부 prefix()는 확정하지 않는다.
  for (const version of ['13.1.1', '15.1.0', '*']) assert.deepEqual(factLines(await scan(version, ['const r = new Router();', "r.get('/a', h);", "r.prefix('/v/');"])), ['GET root /v/a optional #0 ci'], version);
  assert.deepEqual(factLines(await scan('13.1.1', ["const r = new Router({ prefix: '/p' });", "if (process.env.X) r.prefix('/v');", "r.get('/a', h);"])), ['GET root {dynamic} - dynamic #0 ci']);
  // 중첩 라우터는 복제된 뒤의 자기 prefix()를 따르지 않고, 부모의 prefix()는 복제된 레이어에도 붙는다. 모르는 조각의 바깥은 유지한다.
  const nested = ["const n = new Router({ prefix: '/n' });", "n.get('/a', h);", 'const r = new Router();', "r.use('/m', n.routes());", "n.prefix('/late');", "r.prefix('/out');"];
  assert.deepEqual(factLines(await scan('13.1.1', nested)), ['GET root /out/m/n/a optional #0 ci']);
  assert.deepEqual(factLines(await scan('13.1.1', ['const r = new Router({ prefix: `/t/${process.env.T}` });', "r.get('/a', h);", "r.prefix('/out');"])), ['GET root /out/t/{dynamic} - dynamic{"templatePrefixes":["/out/t"]} #0 ci']);
});

test('register()와 param() 뒤의 등록을 읽고, 읽지 못한 register()는 route-coverage다', async () => {
  const scan = (body: string): ReturnType<typeof scanNodeProject> => scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': '15.1.0' }),
    'src/app.ts': `import Koa from 'koa';\nimport Router from '@koa/router';\nconst app = new Koa();\nconst h = (ctx: any) => { ctx.body = 'x'; };\nconst mw = async (ctx: any, next: any) => { await next(); };\nconst r = new Router();\n${body}\napp.use(r.routes());\nexport default app;\n`,
  });
  const document = await scan("r.register('/a', ['get', 'POST'], [mw, h], { name: 'a' });\nr.register(['/b', '/c'], ['PURGE', 'PUT'], h);\nr.register('/none', [], mw);\nr.param('id', mw).get('/p/:id', h);");
  assert.deepEqual(factLines(document), ['GET root /a optional #0 ci', 'GET root /p/{} optional #3 ci', 'POST root /a optional #0 ci', 'PUT root /b optional #1 ci', 'PUT root /c optional #2 ci']);
  assert.deepEqual(limitationsWith(document, 'route-coverage:').map((entry) => entry.text), ["route-coverage: 2 route registration(s) also accept HTTP verbs outside the contract's method set; those verbs are not emitted"]);
  for (const call of ["r.register('/a', ['GET'], h, { end: false });", "r.register('/a', ['GET'], h, { prefix: '/z' });", "r.register('/a', 'GET' as any as string, h);", 'declare const args: any[];\nr.register(...args);', 'declare const o: any;\nr.register("/a", ["GET"], h, o);']) {
    const unread = await scan(call);
    assert.deepEqual(factLines(unread), [], call);
    assert.equal(limitationsWith(unread, 'route-coverage:').filter((entry) => entry.text.includes('register()')).length, 1, call);
  }
  // register()가 돌려주는 것은 레이어라 이어 부른 get은 라우트가 아니다.
  assert.deepEqual(factLines(await scan("r.register('/a', ['GET'], h);\n(r.register('/b', ['GET'], h) as any).get('/not', h);")), ['GET root /a optional #0 ci', 'GET root /b optional #1 ci']);
});

test('register()의 method 배열은 변수·펼침을 따라 읽고, 읽지 못하면 ANY가 아니라 그 경로의 route-coverage다', async () => {
  const scan = (body: string): ReturnType<typeof scanNodeProject> => scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': '15.1.0' }),
    'src/app.ts': `import Koa from 'koa';\nimport Router from '@koa/router';\nconst app = new Koa();\nconst h = (ctx: any) => { ctx.body = 'x'; };\nconst r = new Router();\n${body}\napp.use(r.routes());\nexport default app;\n`,
  });
  // Astra H04: 빈 배열이면 라우트가 아닌 넘기는 레이어다. 예전에는 모두 `ANY /a`였다.
  const known: [string, string[]][] = [
    ["const verbs: string[] = [];\nr.register('/a', verbs, h);", []],
    ["const verbs = ['POST'];\nr.register('/a', verbs, h);", ['POST root /a optional #0 ci']],
    ["const verbs = ['POST'];\nr.register('/a', ['get', ...verbs], h);", ['GET root /a optional #0 ci', 'POST root /a optional #0 ci']],
    ["function add(verbs: string[]) { r.register('/a', verbs, h); }\nadd(['PUT']);", ['PUT root /a optional #0 ci']],
  ];
  for (const [body, expected] of known) {
    const document = await scan(body);
    assert.deepEqual(factLines(document), expected, body);
    assert.deepEqual(limitationsWith(document, 'route-coverage:'), [], body);
  }
  const unknown: [string, string[]][] = [
    ["declare const verbs: string[];\nr.register('/a', verbs, h);", []],
    ["const verbs: string[] = [];\nverbs.push('GET');\nr.register('/a', verbs, h);", []],
    ["let verbs = ['POST'];\nverbs = ['GET'];\nr.register('/a', verbs, h);", []],
    ["declare const verb: string;\nr.register('/a', ['GET', verb], h);", ['GET root /a optional #0 ci']],
  ];
  for (const [body, expected] of unknown) {
    const document = await scan(body);
    assert.deepEqual(factLines(document), expected, body);
    const coverage = limitationsWith(document, 'route-coverage:');
    assert.deepEqual(coverage.map((entry) => [entry.text.includes('whose method list tsograph could not read'), entry.scope]), [[true, { templatePrefixes: ['/a'] }]], body);
  }
});

test('라우트와 prefix()가 많아도 등록마다 뒤의 접두사를 복제하지 않는다', async () => {
  // Astra M07: 라우트 8,000개와 prefix() 8,000번이면 접두사 참조 6,400만 개를 만들었다.
  const count = 8_000;
  const source = ["import Koa from 'koa';", "import Router from '@koa/router';", 'const app = new Koa();', 'const r = new Router();', "const h = (ctx: any) => { ctx.body = 'x'; };",
    ...Array.from({ length: count }, (_, index) => `r.get('/r${index}', h);`), ...Array.from({ length: count }, () => "r.prefix('/p');"), 'app.use(r.routes());', 'export default app;'].join('\n');
  // 배열 `slice`가 돌려준 원소 수를 센다. 시간보다 기계에 덜 매인다.
  const original = Array.prototype.slice;
  let copied = 0;
  let document: NodeDocumentView;
  try {
    Array.prototype.slice = function (this: unknown[], ...range: [number?, number?]) {
      const result = original.apply(this, range);
      copied += result.length;
      return result;
    };
    document = await scanNodeProject({ 'package.json': packageJson({ koa: '3.0.0', '@koa/router': '15.1.0' }), 'src/app.ts': source });
  } finally {
    Array.prototype.slice = original;
  }
  assert.equal(document.facts.length, count);
  assert.equal(document.facts.every((fact) => fact.channel.startsWith('/p/r')), true);
  assert.ok(copied < count * 200, `${copied}`);
});

test('누적 접두사가 경로 문자열 상한을 넘으면 앞부분만 확정한다', async () => {
  const piece = `/${'p'.repeat(999)}`;
  const document = await scanNodeProject({
    'package.json': packageJson({ koa: '3.0.0', '@koa/router': '13.1.1' }),
    'src/app.ts': ["import Koa from 'koa';", "import Router from '@koa/router';", 'const app = new Koa();', 'const r = new Router();', "r.get('/a', (ctx: any) => { ctx.body = 'x'; });", ...Array.from({ length: 70 }, () => `r.prefix('${piece}');`), 'app.use(r.routes());', 'export default app;'].join('\n'),
  });
  assert.deepEqual(document.facts.map((fact) => [fact.dynamic, fact.channel.startsWith(piece)]), [[true, true]]);
});
