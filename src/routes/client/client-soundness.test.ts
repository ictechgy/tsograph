/**
 * 클라이언트 라우트 추출이 증명하지 못한 URL·method를 정적 사실로 확정하지 않는지 검사한다(감사에서 재현한 모양).
 *
 * 패키지 fixture는 설치한 경우(`node_modules/axios`의 타입 선언)와 설치하지 않은 경우를 모두 실행한다 — 설치 여부에 따라
 * import 심볼이 풀리는 선언이 달라, 한쪽만 검사하면 다른 쪽의 거짓 사실이 드러나지 않는다.
 */

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { createNodeFileSystem } from '../../cli/file-system.ts';
import { runRoutesCommand } from '../../cli/routes-command.ts';

/** 테스트가 보는 사실 모양이다. */
interface CallFact {
  readonly channel: string | null;
  readonly method?: string;
  readonly methodDynamic?: boolean;
  readonly dynamic: boolean;
  readonly pathAnchor: string;
}

/** 설치한 axios를 흉내 내는 최소 타입 선언이다(합성). */
const INSTALLED_AXIOS: Record<string, string> = {
  'node_modules/axios/package.json': '{"name":"axios","version":"1.20.0","types":"index.d.ts"}',
  'node_modules/axios/index.d.ts': [
    'export interface AxiosInstance {',
    '  defaults: { baseURL?: string; method?: string; headers: Record<string, string> };',
    '  interceptors: { request: { use(handler: (value: any) => any): number }; response: { use(handler: (value: any) => any): number } };',
    '  get(url: string, config?: object): Promise<unknown>;',
    '  request(config: object): Promise<unknown>;',
    '  (config: object): Promise<unknown>;',
    '  (url: string, config?: object): Promise<unknown>;',
    '}',
    'export interface AxiosStatic extends AxiosInstance { create(config?: object): AxiosInstance; }',
    'declare const axios: AxiosStatic;',
    'export default axios;',
    '',
  ].join('\n'),
};

/**
 * 합성 프로젝트에서 client routes 명령을 실행해 사실을 `[channel, method 또는 'dynamic', pathAnchor]`로 줄인다.
 *
 * @param files 프로젝트 기준 경로 → 내용
 * @returns 줄인 사실(문서 순서)
 */
async function scanCalls(files: Record<string, string>): Promise<[string | null, string, string][]> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-client-soundness-')));
  try {
    for (const [path, content] of Object.entries({ 'package.json': '{"dependencies":{"axios":"1.20.0"}}', ...files })) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    const result = await runRoutesCommand(['--role', 'client', '--project', root], { fileSystem: createNodeFileSystem(), toolVersion: '0.0.0-test', now: () => new Date(0) });
    assert.equal(result.exitCode, 0, result.standardError);
    const document = JSON.parse(result.standardOutput) as { facts: CallFact[] };
    return document.facts.map((fact) => [fact.channel, fact.methodDynamic === true ? 'dynamic' : fact.method ?? '-', fact.pathAnchor]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('axios 전역 기본값·interceptor 변경은 설치 여부·파일과 무관하게 모든 axios 호출의 경로를 모르는 값으로 만든다', async () => {
  const calls = "import axios from 'axios';\nexport const api = axios.create();\nexport function load() { return [axios.get('/users'), api.get('/inst')]; }\n";
  const mutations = ["axios.defaults.baseURL = 'https://x.test/base';", 'axios.interceptors.request.use((value) => value);', "Object.assign(axios.defaults, { baseURL: 'https://x.test/base' });"];
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    for (const mutation of mutations) {
      // 실제 URL은 `https://x.test/base/users`다(axios.getUri). 예전에는 설치한 경우와 다른 파일에서 바꾼 경우 `/users`를 root로 냈다.
      // 요청 interceptor는 config를 바꿔 돌려줄 수 있어 method도 선언대로가 아닐 수 있다(재검토 H7).
      const method = mutation.includes('interceptors') ? 'dynamic' : 'GET';
      const sameFile = await scanCalls({ ...installed, 'src/api.ts': `${calls}${mutation}\n` });
      assert.deepEqual(sameFile, [[null, method, 'base'], [null, method, 'base']], `${label}, same file: ${mutation}`);
      const otherFile = await scanCalls({ ...installed, 'src/api.ts': calls, 'src/main.ts': `import axios from 'axios';\n${mutation}\n` });
      assert.deepEqual(otherFile, [[null, method, 'base'], [null, method, 'base']], `${label}, other file: ${mutation}`);
    }
    // 바꾸지 않으면 그대로 확정한다.
    assert.deepEqual(await scanCalls({ ...installed, 'src/api.ts': calls }), [['/users', 'GET', 'root'], ['/inst', 'GET', 'root']], label);
  }
});

test('지역 require()로 받은 axios의 전역 변경도 다른 파일의 axios 호출에 전한다', async () => {
  const api = "import axios from 'axios';\nimport './init';\nconst api = axios.create();\naxios.get('/users');\napi.get('/inst');\n";
  const config = { 'tsconfig.json': '{"compilerOptions":{"module":"commonjs","esModuleInterop":true,"target":"ES2022","strict":true}}' };
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    // 실제 axios 1.20.0(재검토 H7): `/v2/users`·`/v2/inst`. 예전에는 TS 파일의 `local`을 프로젝트 변수로만 보아 root `/users`·`/inst`를 냈다.
    for (const init of ["export {};\nconst local = require('axios');\nlocal.defaults.baseURL = 'https://example.test/v2';\n", "export {};\ndeclare const require: (id: string) => any;\nconst local = require('axios');\nlocal.defaults.baseURL = 'https://example.test/v2';\n", "export {};\nconst local = require('axios').default;\nlocal.defaults.baseURL = 'https://example.test/v2';\n"]) {
      assert.deepEqual(await scanCalls({ ...installed, ...config, 'src/init.ts': init, 'src/api.ts': api }), [[null, 'GET', 'base'], [null, 'GET', 'base']], `${label}: ${init}`);
    }
    // 실제: 직접 호출은 POST `/other`다. 예전에는 GET `/users`를 냈다.
    const intercepted = "export {};\nconst local = require('axios');\nlocal.interceptors.request.use((c: any) => ({ ...c, url: '/other', method: 'post' }));\n";
    assert.deepEqual(await scanCalls({ ...installed, ...config, 'src/init.ts': intercepted, 'src/api.ts': api }), [[null, 'dynamic', 'base'], [null, 'dynamic', 'base']], label);
    // 바꾸지 않는 require()는 그대로 확정한다.
    assert.deepEqual(await scanCalls({ ...installed, ...config, 'src/init.ts': "export {};\nconst local = require('axios');\nvoid local.defaults.baseURL;\n", 'src/api.ts': api }), [['/users', 'GET', 'root'], ['/inst', 'GET', 'root']], label);
  }
});

test('요청 interceptor를 등록한 인스턴스의 호출만 method를 모르는 값으로 내고, 응답 interceptor는 method를 바꾸지 않는다', async () => {
  const instance = "import axios from 'axios';\nconst api = axios.create();\napi.interceptors.request.use((c: any) => ({ ...c, url: '/other', method: 'post' }));\naxios.get('/users');\napi.get('/inst');\n";
  assert.deepEqual(await scanCalls({ ...INSTALLED_AXIOS, 'src/api.ts': instance }), [['/users', 'GET', 'root'], [null, 'dynamic', 'base']]);
  // 응답 interceptor만 쓰는 프로젝트는 요청을 바꾸는 근거가 없어 선언한 method를 그대로 둔다(URL은 변경된 클라이언트라 모른다).
  const response = "import axios from 'axios';\nconst api = axios.create();\napi.interceptors.response.use((r: any) => r);\napi.get('/inst');\n";
  assert.deepEqual(await scanCalls({ ...INSTALLED_AXIOS, 'src/api.ts': response }), [[null, 'GET', 'base']]);
  // interceptor 객체를 구조 분해로 꺼내도 요청 쪽에 닿을 수 있다.
  const destructured = "import axios from 'axios';\nconst { interceptors } = axios;\ninterceptors.request.use((c: any) => ({ ...c, method: 'post' }));\naxios.get('/users');\n";
  assert.deepEqual(await scanCalls({ ...INSTALLED_AXIOS, 'src/api.ts': destructured }), [[null, 'dynamic', 'base']]);
});

test('axios(arg)·axios.request(arg)의 인자가 문자열 URL임을 증명하지 못하면 method를 GET으로 확정하지 않는다', async () => {
  const facts = await scanCalls({
    ...INSTALLED_AXIOS,
    'src/api.ts': [
      "import axios from 'axios';",
      // 실행하면 POST·DELETE만 보낸다. 예전에는 둘째 인자가 없다는 것을 "method 없음"으로 읽어 GET을 냈다.
      "export function dispatch(cfg: { url: string; method: 'POST' | 'DELETE' }) { return axios(cfg); }",
      'export function send(cfg: object) { return axios.request(cfg); }',
      "declare function buildPostConfig(): { url: string; method: 'POST' };",
      'export function built() { return axios(buildPostConfig()); }',
      // 문자열로 증명되는 인자는 URL이다(method는 설정이 없으므로 GET).
      'export function byUrl(url: string) { return axios(url); }',
      "export function literal() { return axios('/literal'); }",
      "const options = { method: 'post' };",
      "export function configured() { return axios('/configured', options); }",
    ].join('\n'),
  });
  assert.deepEqual(facts, [[null, 'dynamic', 'base'], [null, 'dynamic', 'base'], [null, 'dynamic', 'base'], [null, 'GET', 'base'], ['/literal', 'GET', 'root'], ['/configured', 'POST', 'root']]);
  // JavaScript의 매개변수는 타입을 몰라 설정 객체일 수 있다.
  assert.deepEqual(await scanCalls({ 'src/api.js': "import axios from 'axios';\nexport function send(cfg) { return axios(cfg); }\n" }), [[null, 'dynamic', 'base']]);
});

test('다시 대입한 함수 선언은 HTTP 래퍼로 따라가지 않는다', async () => {
  // 마지막 줄은 실행하면 `noop`을 부른다. 예전에는 원래 선언의 요약으로 정적 GET `/changed`를 냈다.
  const reassigned = await scanCalls({ 'src/a.js': ['export {};', 'function request(url) { return fetch(url); }', 'function noop(url) { return 1; }', 'request = noop;', "request('/changed');"].join('\n') });
  assert.deepEqual(reassigned.filter(([channel]) => channel === '/changed'), []);
  const conditional = await scanCalls({ 'src/a.js': ['export {};', 'function request(url) { return fetch(url); }', 'if (globalThis.offline) request = () => 1;', "request('/maybe');"].join('\n') });
  assert.deepEqual(conditional.filter(([channel]) => channel === '/maybe'), []);
  // 다시 대입하지 않는 함수와, 같은 이름의 매개변수만 다시 대입한 경우는 그대로 따라간다.
  const stable = await scanCalls({ 'src/a.js': ['export {};', 'function request(url) { return fetch(url); }', 'function other(request) { request = null; return request; }', "request('/kept');"].join('\n') });
  assert.deepEqual(stable.filter(([channel]) => channel === '/kept'), [['/kept', 'GET', 'root']]);
});

test('매개변수·지역 선언으로 가린 require는 패키지 로더로 보지 않는다', async () => {
  // 실행하면 문자열을 돌려줄 뿐 요청하지 않는다. 예전에는 `require('axios')`라는 글자만 보고 정적 GET `/local`을 냈다.
  const shadowed = await scanCalls({ 'src/a.js': ['export {};', "function run(require) { const axios = require('axios'); const send = (p) => axios.get(p); return send('/local'); }", 'run(() => ({ get: (p) => p }));'].join('\n') });
  assert.deepEqual(shadowed, []);
  const local = await scanCalls({ 'src/a.js': ['export {};', 'function require(name) { return { get: (p) => p }; }', "const axios = require('axios');", "axios.get('/local');"].join('\n') });
  assert.deepEqual(local, []);
  // 진짜 CommonJS 로더와 `createRequire()`로 만든 로더는 그대로 알아본다.
  assert.deepEqual(await scanCalls({ 'src/a.cjs': "const axios = require('axios');\naxios.get('/real');\n" }), [['/real', 'GET', 'root']]);
  assert.deepEqual(await scanCalls({ 'src/a.mjs': "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nconst axios = require('axios');\naxios.get('/created');\n" }), [['/created', 'GET', 'root']]);
  // 반복문 머리가 묶은 `require`도 지역 바인딩이다(재검토 M1). 예전에는 블록의 선언만 보아 정적 GET `/local`을 냈다.
  for (const head of ['for (const require of [() => ({ get: (p) => p })])', 'for (let require = () => ({ get: (p) => p }), i = 0; i < 1; i += 1)', 'for (const require in { axios: 1 })']) {
    assert.deepEqual(await scanCalls({ 'src/a.js': `export {};\n${head} { const a = require('axios'); a.get('/local'); }\n` }), [], head);
  }
  // 중첩 블록의 `var require`는 감싼 함수 전체에서 보인다(재검토 2차 M1). 예전에는 블록의 직접 문장만 보아 GET `/local`을 냈다.
  for (const body of [
    "if (true) { var require = () => ({ get: (p) => p }); } const a = require('axios'); a.get('/local');",
    "try { var require = () => ({ get: (p) => p }); } catch (e) {} const a = require('axios'); a.get('/local');",
    "const a = require('axios'); a.get('/local'); if (true) { var require = () => ({ get: (p) => p }); }",
  ]) assert.deepEqual(await scanCalls({ 'src/a.js': `function run() { ${body} }\nrun();\n` }), [], body);
  // 안쪽 함수·다른 함수의 `var`와 블록 범위 `let`은 바깥의 `require`를 가리지 않고, 중첩 블록의 `var`에 담은 axios는 따라간다.
  for (const body of [
    "function inner() { var require = () => ({ get: (p) => p }); } const a = require('axios'); a.get('/real');",
    "if (true) { let require = () => ({ get: (p) => p }); } const a = require('axios'); a.get('/real');",
    "if (true) { var a = require('axios'); } a.get('/real');",
  ]) assert.deepEqual(await scanCalls({ 'src/a.js': `function run() { ${body} }\nrun();\n` }), [['/real', 'GET', 'root']], body);
  // 매개변수 기본값은 본문과 다른 스코프에서 평가되어 본문의 `var require`를 보지 못한다(재검토 3차 M1: 실제 GET `/real`).
  // 본문 안의 호출은 그대로 가려진다.
  const shadow = "if (true) { var require = () => ({ get: (p) => p }); } require('axios').get('/shadowed');";
  for (const source of [
    `function run(p = require('axios').get('/real')) { ${shadow} }\nrun();\n`,
    `const run = (p = require('axios').get('/real')) => { ${shadow} };\nrun();\n`,
    `class K { run(p = require('axios').get('/real')) { ${shadow} } }\nnew K().run();\n`,
    `function run({ p = require('axios').get('/real') } = {}) { ${shadow} }\nrun();\n`,
  ]) assert.deepEqual(await scanCalls({ 'src/a.js': source }), [['/real', 'GET', 'root']], source);
  // 매개변수 이름이 가린 `require`는 기본값에서도 지역 바인딩이다.
  assert.deepEqual(await scanCalls({ 'src/a.js': "function run(require, p = require('axios').get('/local')) {}\nrun(() => ({ get: (p) => p }));\n" }), []);
  // `createRequire`는 `module`·`node:module`에서 온 것만 로더를 만든다. 이름만 같은 프로젝트 함수가 만든 `require`는 지역 바인딩이다.
  const fake = ['export {};', 'function createRequire() { return () => ({ get: (p) => p }); }', 'const require = createRequire();', "const a = require('axios');", "a.get('/local');"].join('\n');
  assert.deepEqual(await scanCalls({ 'src/a.js': fake }), []);
  assert.deepEqual(await scanCalls({ 'src/a.js': "import { createRequire } from './loader.js';\nconst require = createRequire(import.meta.url);\nconst a = require('axios');\na.get('/local');\n", 'src/loader.js': 'export function createRequire() { return () => ({ get: (p) => p }); }\n' }), []);
  for (const loader of ["import { createRequire } from 'module';\nconst require = createRequire(import.meta.url);", "import * as nodeModule from 'node:module';\nconst require = nodeModule.createRequire(import.meta.url);", "import nodeModule from 'node:module';\nconst require = nodeModule.createRequire(import.meta.url);"]) {
    assert.deepEqual(await scanCalls({ 'src/a.mjs': `${loader}\nconst axios = require('axios');\naxios.get('/created');\n` }), [['/created', 'GET', 'root']], loader);
  }
  // `declare const require`는 값을 만들지 않고 런타임 로더에 타입만 붙인다.
  assert.deepEqual(await scanCalls({ 'src/a.ts': "declare const require: any;\nconst axios = require('axios');\naxios.get('/ambient');\nexport {};\n" }), [['/ambient', 'GET', 'root']]);
});

test('fetch 옵션이 __proto__로 물려받을 수 있으면 method를 GET으로 확정하지 않는다', async () => {
  const facts = await scanCalls({
    'src/a.js': [
      'export {};',
      'const send = (u, o) => fetch(u, o);',
      // `new Request(url, options).method`는 POST다. 예전에는 자기 속성에 method가 없다고 GET을 냈다.
      "send('https://example.invalid/proto', { __proto__: { method: 'POST' } });",
      "fetch('https://example.invalid/direct', { __proto__: { method: 'POST' }, cache: 'no-store' });",
      // 계산된 키는 자기 속성을 만들 뿐이지만 설정 읽기가 계산된 키를 추측하지 않아 모르는 설정이고, `__proto__: null`은 물려줄 것이 없다.
      "fetch('https://example.invalid/computed', { ['__proto__']: { method: 'POST' } });",
      "fetch('https://example.invalid/null', { __proto__: null });",
    ].join('\n'),
  });
  assert.deepEqual(facts.map(([channel, method]) => [channel, method]), [[null, 'dynamic'], [null, 'dynamic'], [null, 'dynamic'], ['/null', 'GET']]);
});

test('구조 분해 대입·상수 키로 꺼낸 interceptors와 바뀐 defaults.method도 axios 호출의 method를 모르는 값으로 만든다', async () => {
  const config = { 'tsconfig.json': '{"compilerOptions":{"module":"commonjs","esModuleInterop":true,"target":"ES2022","strict":true}}' };
  const api = "import axios from 'axios';\nimport './init';\naxios.get('/users');\naxios('/plain');\naxios({ url: '/cfg' });\naxios({ url: '/explicit', method: 'put' });\n";
  const init = (lines: readonly string[]): string => ['export {};', "const local = require('axios');", ...lines, ''].join('\n');
  const use = "((c: any) => ({ ...c, url: '/other', method: 'post' }));";
  const held = (methods: readonly string[]): [null, string, string][] => methods.map((method) => [null, method, 'base']);
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    const scan = (lines: readonly string[]): Promise<[string | null, string, string][]> => scanCalls({ ...installed, ...config, 'src/init.ts': init(lines), 'src/api.ts': api });
    // 실제 axios 1.20.0(재검토 2차 H7): 네 호출 모두 POST `/other`다. 예전에는 URL만 보류하고 GET·PUT을 확정했다.
    for (const lines of [
      ['let hooks: any;', '({ interceptors: hooks } = local);', `hooks.request.use${use}`],
      ['let interceptors: any;', '({ interceptors } = local);', `interceptors.request.use${use}`],
      ["const key = 'interceptors' as const;", `local[key].request.use${use}`],
      ["let key: string = 'interceptors';", `local[key].request.use${use}`],
    ]) assert.deepEqual(await scan(lines), held(['dynamic', 'dynamic', 'dynamic', 'dynamic']), `${label}: ${lines.join(' ')}`);
    // 실제: `axios('/plain')`·`axios({ url: '/cfg' })`는 POST다. method를 쓴 호출(`get`, `method: 'put'`)은 그대로다.
    for (const lines of [
      ["local.defaults.method = 'post';"],
      ['const d = local.defaults;', "d.method = 'post';"],
      ['const { defaults } = local;', "defaults.method = 'post';"],
      ["const key = 'defaults' as const;", "local[key].method = 'post';"],
    ]) assert.deepEqual((await scan(lines)).slice(0, 3), held(['GET', 'dynamic', 'dynamic']), `${label}: ${lines.join(' ')}`);
    assert.deepEqual(await scan(["local.defaults.method = 'post';"]), held(['GET', 'dynamic', 'dynamic', 'PUT']), label);
    // 기본 URL만 바꾸면 method는 선언대로이고, 별칭에 꺼낸 `defaults`로 바꾼 기본 URL도 다른 호출에 전한다.
    assert.deepEqual(await scan(["local.defaults.baseURL = 'https://example.test/v2';"]), held(['GET', 'GET', 'GET', 'PUT']), label);
    assert.deepEqual((await scan(['const d = local.defaults;', "d.baseURL = 'https://example.test/v2';"])).map((fact) => fact[2]), ['base', 'base', 'base', 'base'], label);
    // 읽기만 하면 그대로 확정한다.
    assert.deepEqual(await scan(['void local.defaults.baseURL;']), [['/users', 'GET', 'root'], ['/plain', 'GET', 'root'], ['/cfg', 'GET', 'root'], ['/explicit', 'PUT', 'root']], label);
  }
});

test('대괄호·구조 분해로 꺼낸 defaults 별칭과 바뀐 인스턴스 기본 method는 axios 호출을 확정하지 않는다', async () => {
  // 실제 axios 1.20.0(재검토 3차 H7): `const d = axios['defaults']; d.method = 'post'; axios('/users')`는 POST이고,
  // `d.baseURL = …`이면 그 아래 경로이며, `axios.create({ method: 'put' })` 뒤 `api.defaults.method = 'post'`면 POST다.
  // 예전에는 차례로 GET `/users`, `/users`, PUT을 확정했다.
  const config = { 'tsconfig.json': '{"compilerOptions":{"module":"commonjs","esModuleInterop":true,"target":"ES2022","strict":true}}' };
  const scan = (lines: readonly string[], installed: Record<string, string>): Promise<[string | null, string, string][]> => scanCalls({ ...installed, ...config, 'src/api.ts': ["import axios from 'axios';", ...lines, ''].join('\n') });
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    for (const lines of [
      ["const d = axios['defaults'];", "d.method = 'post';"],
      ["const key = 'defaults' as const;", 'const d = axios[key];', "d.method = 'post';"],
      ['const { defaults: d } = axios;', "d.method = 'post';"],
      ['let d: any;', '({ defaults: d } = axios);', "d.method = 'post';"],
      ["axios['defaults'].method = 'post';"],
    ]) assert.deepEqual(await scan([...lines, "axios('/users');"], installed), [[null, 'dynamic', 'base']], `${label}: ${lines.join(' ')}`);
    assert.deepEqual((await scan(["const d = axios['defaults'];", "d.baseURL = 'https://example.test/base';", "axios.get('/users');"], installed)).map((fact) => [fact[0], fact[2]]), [[null, 'base']], label);
    // create()에 준 method는 인스턴스의 기본값이라 defaults로 바꿀 수 있다. 호출이 직접 쓴 method와 메서드 호출은 그대로다.
    for (const change of ["api.defaults.method = 'post';", "const d = api['defaults']; d.method = 'post';"]) {
      const facts = await scan(["const api = axios.create({ method: 'put' });", change, "api('/users');", "api({ url: '/cfg' });", "api({ url: '/explicit', method: 'delete' });", "api.get('/got');"], installed);
      assert.deepEqual(facts.map((fact) => fact[1]), ['dynamic', 'dynamic', 'DELETE', 'GET'], `${label}: ${change}`);
    }
    // 바꾸지 않은 인스턴스와 읽기만 하는 대괄호 접근은 그대로 확정한다.
    assert.deepEqual(await scan(["const api = axios.create({ method: 'put' });", "api('/users');"], installed), [['/users', 'PUT', 'root']], label);
    assert.deepEqual(await scan(["void axios['defaults'].baseURL;", "axios('/users');"], installed), [['/users', 'GET', 'root']], label);
  }
});

test('타입 표기로 넓힌 상수 키와 값을 모르는 키로 꺼낸 defaults 별칭도 axios 호출을 확정하지 않는다', async () => {
  // 실제 axios 1.20.0(재검토 4차 H7): `const key: string = 'defaults'; const d = axios[key]; d.method = 'post'; axios('/users')`는
  // POST다. 키의 타입이 `string`으로 넓어져 `defaults`로 알아보지 못하고 GET을 확정했다.
  const config = { 'tsconfig.json': '{"compilerOptions":{"module":"commonjs","esModuleInterop":true,"target":"ES2022","strict":false}}' };
  const scan = (lines: readonly string[], installed: Record<string, string>): Promise<[string | null, string, string][]> => scanCalls({ ...installed, ...config, 'src/api.ts': ["import axios from 'axios';", ...lines, ''].join('\n') });
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    for (const lines of [
      ["const key: string = 'defaults';", 'const d = axios[key];', "d.method = 'post';"],
      ["const first: string = 'defaults';", 'const key: string = first;', 'const d = axios[key];', "d.method = 'post';"],
      ["let key: string = 'defaults';", 'const d = axios[key];', "d.method = 'post';"],
      ['declare const key: string;', 'const d = axios[key];', "d.method = 'post';"],
      ["const key: string = 'defaults';", "axios[key].method = 'post';"],
    ]) assert.deepEqual(await scan([...lines, "axios('/users');"], installed), [[null, 'dynamic', 'base']], `${label}: ${lines.join(' ')}`);
    assert.deepEqual((await scan(["const key: string = 'defaults';", 'const d = axios[key];', "d.baseURL = 'https://example.test/base';", "axios.get('/users');"], installed)).map((fact) => [fact[0], fact[2]]), [[null, 'base']], label);
    // 값이 `defaults`가 아닌 상수 키와, 키로 메서드를 골라 바로 부르는 자리는 defaults를 꺼내는 것이 아니다(과잉 보수 방지).
    assert.deepEqual(await scan(["const key: string = 'get';", 'const read = axios[key];', "axios('/users');"], installed), [['/users', 'GET', 'root']], label);
    assert.deepEqual((await scan(['declare const method: string;', "axios[method]('/computed');", "axios('/users');"], installed)).filter((fact) => fact[0] === '/users'), [['/users', 'GET', 'root']], label);
  }
});

test('문자열 색인 타입으로 넓힌 수신 객체와 초기값을 못 읽는 리터럴 타입 키로 꺼낸 defaults 별칭도 axios 호출을 확정하지 않는다', async () => {
  // 실제 axios 1.20.0(재검토 5차 H7): `const bag: Record<string, any> = axios; const key: 'defaults' = JSON.parse('"defaults"');
  // const d = bag[key]; d.method = 'post'; axios('/users')`는 POST다. 수신 객체의 타입에 `defaults` 속성이 보이지 않고 키의
  // 초기값도 읽지 못해 defaults를 꺼낸 것으로 알아보지 못하고 GET을 확정했다.
  const config = { 'tsconfig.json': '{"compilerOptions":{"module":"commonjs","esModuleInterop":true,"target":"ES2022","strict":false}}' };
  const scan = (lines: readonly string[], installed: Record<string, string>): Promise<[string | null, string, string][]> => scanCalls({ ...installed, ...config, 'src/api.ts': ["import axios from 'axios';", ...lines, ''].join('\n') });
  const parsed = "const key: 'defaults' = JSON.parse('\"defaults\"');";
  for (const installed of [{}, INSTALLED_AXIOS]) {
    const label = Object.keys(installed).length === 0 ? 'not installed' : 'installed';
    for (const lines of [
      ['const bag: Record<string, any> = axios;', parsed, 'const d = bag[key];', "d.method = 'post';"],
      ['const bag: Record<string, any> = axios;', 'declare const key: string;', 'const d = bag[key];', "d.method = 'post';"],
      ['const bag: { [name: string]: any } = axios;', parsed, "bag[key].method = 'post';"],
      ['const bag: any = axios;', parsed, 'const d = bag[key];', "d.method = 'post';"],
      [parsed, 'const d = axios[key];', "d.method = 'post';"],
      ["declare const key: 'defaults' | 'interceptors';", 'const d = (axios as any)[key];', "d.method = 'post';"],
    ]) assert.deepEqual(await scan([...lines, "axios('/users');"], installed), [[null, 'dynamic', 'base']], `${label}: ${lines.join(' ')}`);
    // 리터럴 타입이 `defaults`가 아닌 키와, 색인 타입 객체에서 문자열 키로 메서드를 꺼내는 자리는 defaults가 아니다(과잉 보수 방지).
    assert.deepEqual(await scan(["declare const key: 'get';", 'const read = axios[key];', "axios('/users');"], installed), [['/users', 'GET', 'root']], label);
    assert.deepEqual(await scan(["declare function pick(): 'get';", "const key: 'get' = pick();", 'const read = axios[key];', "axios('/users');"], installed), [['/users', 'GET', 'root']], label);
    assert.deepEqual(await scan(['const bag: Record<string, any> = axios;', "const read = bag['get'];", "axios('/users');"], installed), [['/users', 'GET', 'root']], label);
    assert.deepEqual((await scan(['const bag: Record<string, any> = axios;', 'declare const method: string;', "bag[method]('/computed');", "axios('/users');"], installed)).filter((fact) => fact[0] === '/users'), [['/users', 'GET', 'root']], label);
    // 재검토 6차 H7: `any` 초기값 위의 표기·단언은 검사되지 않는다(실제 POST). 예전에는 `key: 'get'`만 보고 GET을 확정했다.
    for (const lines of [
      ["const key: 'get' = JSON.parse('\"defaults\"');", 'const d: any = axios[key];', "d.method = 'post';"],
      ["let key: 'get' = JSON.parse('\"defaults\"');", 'const d: any = axios[key];', "d.method = 'post';"],
      ["const d: any = axios[JSON.parse('\"defaults\"') as 'get'];", "d.method = 'post';"],
    ]) assert.deepEqual(await scan([...lines, "axios('/users');"], installed), [[null, 'dynamic', 'base']], `${label}: ${lines.join(' ')}`);
    // 원시값만 내주는 사전의 조회는 axios 설정과 무관하다: 그 조회를 더해도 결과가 달라지지 않는다.
    const patch = ["axios.defaults.baseURL = '/api';", "axios.patch('/users');"];
    const plain = await scan(patch, installed);
    assert.deepEqual(plain.map((fact) => fact[1]), ['PATCH'], label);
    for (const lookup of [
      ["const dict: Record<string, string> = { a: 'x' };", 'declare const k: string;', 'const label = dict[k];'],
      ['const counts: { [name: string]: number | undefined } = {};', 'declare const k: string;', 'const seen = counts[k];'],
    ]) assert.deepEqual(await scan([...lookup, ...patch], installed), plain, `${label}: ${lookup.join(' ')}`);
  }
});
