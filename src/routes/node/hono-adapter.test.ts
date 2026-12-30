/**
 * Hono 어댑터의 해석·펼치기 규칙을 합성 임시 프로젝트로 검사한다(오라클 fixture가 덮지 않는 분기).
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { runMainGuarded } from '../../cli/testing.test.ts';
import { factLines, limitationsWith, type NodeDocumentView, packageJson, scanNodeProject } from './testing.test.ts';

/** 기본 package.json이다. */
const hono = packageJson({ hono: '^4.6.0' });

test('타입 주석으로만 아는 Hono 매개변수는 base 앵커이고 접미사 스코프를 단다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/register.ts': "import { Hono } from 'hono';\nexport default function register(app: Hono) {\n  app.get('/items/:id', (c) => c.text('x'));\n}\n",
  });
  assert.deepEqual(factLines(document), ['GET base /items/{} -']);
  assert.deepEqual(limitationsWith(document, 'unresolved-route-prefix:').map((entry) => entry.scope), [{ templateSuffixes: ['/items/{}'] }]);
  assert.equal(document.facts[0]!.order, undefined);
});

test('hono/quick 프리셋과 사용자 router 옵션은 끝 슬래시 규칙을 싣지 않는다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/a.ts': "import { Hono } from 'hono/quick';\nconst app = new Hono();\napp.get('/q', (c) => c.text('q'));\nexport default app;\n",
    'src/b.ts': "import { Hono } from 'hono';\nimport { RegExpRouter } from 'hono/router/reg-exp-router';\nconst app = new Hono({ router: new RegExpRouter() });\napp.get('/r', (c) => c.text('r'));\nexport default app;\n",
  });
  assert.deepEqual(factLines(document), ['GET root /q - #0', 'GET root /r - #0']);
});

test('정적으로 모르는 method·경로·붙인 대상은 dynamic·base·한계로 낸다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/index.ts': [
      "import { Hono } from 'hono';",
      "import { serveStatic } from '@hono/node-server/serve-static';",
      'const app = new Hono();',
      'const verb = process.env.VERB as string;',
      "app.on(verb, '/dyn-method', (c) => c.text('m'));",
      "app.query('/search', (c) => c.text('s'));",
      "app.on(['PURGE', 'GET'], '/purge', (c) => c.text('p'));",
      "app.get((c) => c.text('no path'));",
      "app.use('/static/*', serveStatic({ root: './' }));",
      "app.mount('/legacy', (request: Request) => new Response('legacy'));",
      'app.route(process.env.PREFIX as string, new Hono().get(\'/under\', (c) => c.text(\'u\')));',
      "app.route('/lost', globalThis.unknownApp);",
      'app.route(`/v/${process.env.V}`, new Hono().get(\'/x\', (c) => c.text(\'x\')));',
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), [
    'ANY root /dyn-method strict',
    'GET base /under strict #3',
    'GET root /purge strict #1',
    'GET root /v/{dynamic} - dynamic{"templatePrefixes":["/v"]} #4',
    'GET root /{dynamic} - dynamic{"templatePrefixes":["/"]} #2',
  ]);
  assert.equal(limitationsWith(document, 'route-coverage: 2 route registration(s) also accept HTTP verbs').length, 1);
  const provided = limitationsWith(document, 'framework-provided-routes:');
  assert.deepEqual(provided.map((entry) => entry.scope), [{ templatePrefixes: ['/static'] }]);
  const coverage = limitationsWith(document, 'route-coverage: 1 registration(s) of');
  assert.deepEqual(coverage.map((entry) => entry.scope).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [{ templatePrefixes: ['/legacy'] }, { templatePrefixes: ['/lost'] }]);
  assert.equal(limitationsWith(document, 'route-coverage: 2 route declaration(s) have paths').length, 1);
});

test('basePath 파생·체인·import한 앱과 다른 모듈의 등록은 순서를 가려 싣는다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/app.ts': "import { Hono } from 'hono';\nexport const app = new Hono({ strict: false });\napp.get('/a', (c) => c.text('a'));\n",
    'src/extra.ts': "import { app } from './app.ts';\napp.get('/b', (c) => c.text('b'));\nconst v1 = app.basePath('/v1');\nv1.get('/c', (c) => c.text('c')).post((c) => c.text('d'));\n",
  });
  assert.deepEqual(factLines(document), ['GET root /a optional #0', 'GET root /b optional', 'GET root /v1/c optional', 'POST root /v1/c optional']);
  assert.equal(limitationsWith(document, 'route-dispatch-order-unknown: 3').length, 1);
});

test('next를 받지 않는 use 함수는 라우트이고, 받는 함수는 넘기는 미들웨어다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/index.ts': "import { Hono } from 'hono';\nconst app = new Hono();\napp.use(async (c, next) => { await next(); });\napp.use('/ping', (c) => c.text('pong'));\nexport default app;\n",
  });
  assert.deepEqual(factLines(document), ['ANY root /ping strict #0']);
  assert.equal(limitationsWith(document, 'framework-dispatch-unmodeled: 1 middleware').length, 1);
});

test('팩토리를 두 번 부르면 앱마다 다른 group이다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/factory.ts': "import { Hono } from 'hono';\nexport function createApp() {\n  const app = new Hono();\n  app.get('/f', (c) => c.text('f'));\n  return app;\n}\n",
    'src/a.ts': "import { createApp } from './factory.ts';\nexport const a = createApp();\n",
    'src/b.ts': "import { createApp } from './factory.ts';\nexport const b = createApp();\n",
  });
  const groups = document.facts.map((fact) => fact.order?.group);
  assert.equal(groups.length, 2);
  assert.notEqual(groups[0], groups[1]);
  assert.ok(groups.every((group) => /^hono:src\/factory\.ts:3:15@[0-9a-f]{8}$/u.test(group ?? '')));
});

test('펼친 핸들러는 usr 없는 선언이고, 펼친 use() 인자는 미들웨어로 센다', async () => {
  const document = await scanNodeProject({
    'package.json': packageJson({ hono: '4.6.0' }),
    'src/app.ts': [
      "import { Hono, type MiddlewareHandler } from 'hono';",
      'declare const handlers: MiddlewareHandler[];',
      'const app = new Hono();',
      'app.use(...handlers);',
      "app.get('/s', ...handlers);",
      "app.on('POST', '/o', ...handlers);",
      'export default app;',
    ].join('\n'),
  });
  assert.deepEqual(factLines(document), ['GET root /s strict', 'POST root /o strict']);
  assert.equal(limitationsWith(document, 'missing-route-usrs: 2 route declaration(s)').length, 1);
  assert.equal(limitationsWith(document, 'framework-dispatch-unmodeled: 1 middleware registration(s)').length, 1);
});

test('인라인 핸들러 usr는 콜백 노드이고, 자기 노드를 얻지 못한 인라인 핸들러만 framework-dispatch-unmodeled로 센다', async () => {
  const document = await scanNodeProject({
    'package.json': hono,
    'src/index.ts': [
      "import { Hono } from 'hono';",
      'const app = new Hono();',
      "app.get('/own', (c) => c.text('own'));",
      '// 감싼 이름 있는 핸들러는 자기 선언 노드라 한계가 아니다.',
      'const wrap = <T>(fn: T): T => fn;',
      "const named = async (c: any) => c.text('named');",
      "app.get('/named', wrap(named));",
      "const key = 'mount';",
      'class Routes {',
      "  [key]() { app.get('/computed', (c) => c.text('computed')); }",
      '}',
      'new Routes()[key]();',
      'export default app;',
    ].join('\n'),
  });
  // 계산된 이름 멤버 안의 콜백은 이름을 만들지 않으므로(추측하지 않는다) 모듈 스코프에 귀속하고 한계로 센다.
  assert.deepEqual(document.facts.map((fact) => `${fact.channel} ${(fact.symbol as { usr?: string }).usr}`), [
    '/computed src/index.ts#<module>',
    '/named src/index.ts#named',
    '/own src/index.ts#<module>.app.get("/own")',
  ]);
  assert.equal(limitationsWith(document, 'framework-dispatch-unmodeled: 1 route handler(s) are inline functions without their own graph node').length, 1);
});

test('선택 세그먼트 16,000개 경로 한 줄도 펼칠 경로를 만들지 않고 상한 초과 dynamic 하나로 끝난다', async () => {
  // 예전에는 펼칠 경로(세그먼트 n개에 O(n²) 문자)를 모두 만들어 컴파일한 뒤에야 상한을 적용해, 133 KB 경로 하나로 V8 힙이
  // 바닥났다(종료 134). 회귀가 생겨도 테스트 프로세스가 아니라 이 검사만 실패하도록 시간·메모리를 감시하는 자식 프로세스로 돌린다.
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-hono-optional-')));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'package.json'), hono);
    const path = Array.from({ length: 16_000 }, (_, index) => `/:p${index}?`).join('');
    writeFileSync(join(root, 'src/index.ts'), `import { Hono } from 'hono';\nconst app = new Hono();\napp.get('${path}', (c) => c.text('x'));\napp.get('/ok', (c) => c.text('ok'));\nexport default app;\n`);
    const result = await runMainGuarded(['routes', '--role', 'server', '--project', root]);
    assert.equal(result.stopped, undefined);
    assert.equal(result.status, 0, result.stderr);
    const document = JSON.parse(result.stdout) as NodeDocumentView;
    assert.deepEqual(factLines(document).map((line) => line.replace(/^GET root \/:p0%3F\S*/u, 'GET root <optional>')).sort(), ['GET root /ok strict #1', 'GET root <optional> - dynamic #0']);
    assert.equal(limitationsWith(document, 'route-template-expansion-capped: 1 route path(s)').length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('기다리지 않은 async 함수가 await 뒤에 한 등록은 route()가 복사하지 않는다', async () => {
  // Astra H08: 소스 위치만 견주어, 부모에 없는 `/s/late`(실제 404)를 순번까지 붙여 확정했다.
  const scan = (...body: string[]): Promise<NodeDocumentView> => scanNodeProject({
    'package.json': packageJson({ hono: '4.6.0' }),
    'src/app.ts': ["import { Hono } from 'hono';", 'const h = (c: any) => c.text("x");', 'declare function later(): Promise<void>;', 'const app = new Hono(), sub = new Hono();', ...body, 'export default app;'].join('\n'),
  });
  const boot = "async function boot() { sub.get('/early', h); await later(); sub.get('/late', h); }";
  const [mount, early, late] = ["app.route('/s', sub);", 'GET root /s/early strict #0', 'GET root /s/late strict #1'];
  const conditional = 'route-coverage: 1 route registration(s) run only under a condition';
  const certain: [string[], string[]][] = [
    [[boot, 'boot();', mount], [early]],
    [[boot, 'await boot();', mount], [early, late]],
    [["sub.get('/early', h);", mount, "sub.get('/late', h);"], [early]],
    // 반대로 mount가 await 뒤로 밀리면 호출 뒤의 등록도 복사된다.
    [["async function attach() { await later(); app.route('/s', sub); }", "sub.get('/early', h);", 'attach();', "sub.get('/late', h);"], [early, late]],
    [["async function all() { await later(); sub.get('/early', h); app.route('/s', sub); sub.get('/late', h); }", 'all();'], [early]],
  ];
  for (const [body, expected] of certain) {
    const document = await scan(...body);
    assert.deepEqual(factLines(document), expected, body.join(' '));
    assert.deepEqual(limitationsWith(document, 'route-coverage: '), [], body.join(' '));
  }
  // 바깥 흐름도 그 사이에 기다렸거나, 둘 다 밀렸거나, 언제 도는지 모르는 콜백이면 정하지 못한다.
  const uncertain = [
    ["async function boot() { await later(); sub.get('/late', h); }", 'boot();', 'await later();', mount],
    ["async function boot() { await later(); sub.get('/late', h); }", "async function attach() { await later(); app.route('/s', sub); }", 'boot(); attach();'],
    ["later().then(() => { sub.get('/late', h); });", mount],
  ];
  for (const body of uncertain) {
    const document = await scan(...body);
    assert.deepEqual(factLines(document), [], body.join(' '));
    assert.deepEqual(limitationsWith(document, conditional).map((entry) => entry.scope), [{ methods: ['GET'], templates: ['/s/late'] }], body.join(' '));
  }
});
