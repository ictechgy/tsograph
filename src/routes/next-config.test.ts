import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TOO_DEEP } from '../schema/syntax-depth.ts';
import { DEFAULT_PAGE_EXTENSIONS, type NextRouteConfig, readNextRouteConfig } from './next-config.ts';
import { parseSource, scriptKindOf } from './source-file.ts';

/** 설정 텍스트를 읽는다. */
function read(text: string, fileName = 'next.config.ts'): NextRouteConfig {
  const parsed = parseSource(fileName, text, scriptKindOf(fileName)!);
  if (parsed === TOO_DEEP) throw new Error('test source unexpectedly exceeded the syntax depth limit');
  return readNextRouteConfig(fileName, parsed.sourceFile, parsed.hasSyntaxErrors);
}

/** 확정 값이면 값을, 아니면 'unknown'을 돌려준다. */
function valueOf<T>(resolved: { kind: 'known'; value: T } | { kind: 'unknown' }): T | 'unknown' {
  return resolved.kind === 'known' ? resolved.value : 'unknown';
}

test('타입 주석·satisfies·as가 붙은 const 객체를 export default로 읽는다', () => {
  const config = read([
    "import type { NextConfig } from 'next';",
    "const prefix = '/docs';",
    'const nextConfig: NextConfig = ({',
    '  basePath: prefix,',
    '  trailingSlash: true,',
    "  'skipTrailingSlashRedirect': false,",
    "  pageExtensions: ['page.tsx', `page.ts`],",
    '  async headers() { return []; },',
    '} satisfies NextConfig) as NextConfig;',
    'export default nextConfig;',
  ].join('\n'));
  assert.equal(valueOf(config.basePath), '/docs');
  assert.equal(valueOf(config.trailingSlash), true);
  assert.equal(valueOf(config.skipTrailingSlashRedirect), false);
  assert.deepEqual(valueOf(config.pageExtensions), ['page.tsx', 'page.ts']);
  assert.deepEqual(config.frameworkRouteKeys, []);
  assert.equal(config.hasUnknownKeys, false);
  assert.equal(config.unresolvedReason, undefined);
  assert.equal(config.fileName, 'next.config.ts');
});

test('module.exports와 없는 키는 Next 기본값이다', () => {
  const config = read('module.exports = { reactStrictMode: true };', 'next.config.js');
  assert.equal(valueOf(config.basePath), '');
  assert.equal(valueOf(config.trailingSlash), false);
  assert.deepEqual(valueOf(config.pageExtensions), DEFAULT_PAGE_EXTENSIONS);
  const equals = read('const c = { basePath: "/x" };\nexport = c;');
  assert.equal(valueOf(equals.basePath), '/x');
});

test('rewrites·redirects·i18n 키는 framework 경로 근거로 남긴다', () => {
  const config = read("export default { async rewrites() { return []; }, redirects: async () => [], i18n: { locales: ['en'], defaultLocale: 'en' } };", 'next.config.mjs');
  assert.deepEqual(config.frameworkRouteKeys, ['i18n', 'redirects', 'rewrites']);
});

test('감싼 호출은 첫 인자를 따라가고 호출 수를 센다', () => {
  const config = read([
    "const withA = (c: object) => c; const withB = (o: object) => (c: object) => c;",
    "const base = { basePath: '/app' };",
    'export default withA(withB({ enabled: true })(base), { silent: true });',
  ].join('\n'));
  // 프로젝트 함수 래퍼는 basePath를 바꿔 돌려줄 수 있어 안쪽 리터럴의 값을 최종 값으로 쓰지 않는다.
  assert.equal(valueOf(config.basePath), 'unknown');
  assert.equal(config.wrapperCalls, 2);
  assert.equal(config.unknownWrapperCalls, 2);
  const known = read("import withMDX from '@next/mdx';\nimport * as Sentry from '@sentry/nextjs';\nexport default Sentry.withSentryConfig(withMDX({ extension: /\\.mdx$/ })({ basePath: '/app', trailingSlash: true }));");
  assert.equal(valueOf(known.basePath), '/app');
  assert.equal(valueOf(known.trailingSlash), true);
  assert.deepEqual([known.wrapperCalls, known.unknownWrapperCalls], [2, 0]);
  // 가져온 이름을 다시 대입하면 어느 함수를 부르는지 모른다.
  const reassigned = read("let withMDX = require('@next/mdx')();\nwithMDX = (config) => ({ ...config, basePath: '/other' });\nmodule.exports = withMDX({ basePath: '/app' });");
  assert.equal(valueOf(reassigned.basePath), 'unknown');
});

test('내보낸 뒤 module.exports·exports의 속성에 쓴 키는 리터럴 값으로 확정하지 않는다', () => {
  const overwritten = read("const config = { basePath: '/first', trailingSlash: true };\nmodule.exports = config;\nmodule.exports.basePath = '/second';", 'next.config.js');
  assert.equal(valueOf(overwritten.basePath), 'unknown');
  assert.equal(valueOf(overwritten.trailingSlash), true);
  const added = read("module.exports = { basePath: '/b' };\nexports.rewrites = async () => [];\ndelete module.exports.trailingSlash;", 'next.config.js');
  assert.equal(valueOf(added.basePath), '/b');
  assert.equal(valueOf(added.trailingSlash), 'unknown');
  assert.deepEqual(added.frameworkRouteKeys, ['rewrites']);
  const computed = read("module.exports = { basePath: '/b' };\nmodule.exports[process.env.KEY] = '/x';", 'next.config.js');
  assert.equal(valueOf(computed.basePath), 'unknown');
  assert.equal(computed.hasUnknownKeys, true);
  const nested = read("module.exports = { basePath: '/b', i18n: { locales: ['en'] } };\nmodule.exports.i18n.defaultLocale = 'en';", 'next.config.js');
  assert.equal(valueOf(nested.basePath), '/b');
});

test('내보낸 객체를 별칭·module[\'exports\']로 고치거나 다른 코드에 넘기면 리터럴 값으로 확정하지 않는다', () => {
  const basePath = (text: string, fileName = 'next.config.js'): string | 'unknown' => valueOf(read(text, fileName).basePath);
  const literal = "module.exports = { basePath: '/old', trailingSlash: true };\n";
  // 재검토 M2: 실제 값은 `/new`다. 예전에는 `module.exports.<키>`·`exports.<키>` 꼴의 쓰기만 봐서 `/old`를 냈다.
  const alias = read(`${literal}const cfg = module.exports;\ncfg.basePath = '/new';`, 'next.config.js');
  assert.equal(valueOf(alias.basePath), 'unknown');
  assert.equal(valueOf(alias.trailingSlash), true);
  assert.equal(alias.hasUnknownKeys, false);
  const element = read(`${literal}module['exports'].basePath = '/new';`, 'next.config.js');
  assert.equal(valueOf(element.basePath), 'unknown');
  assert.equal(valueOf(element.trailingSlash), true);
  for (const write of [
    'const cfg = module.exports;\nconst again = cfg;\nagain.basePath = \'/new\';',
    "({ basePath: module.exports.basePath } = { basePath: '/new' });",
    "[(module.exports as any).basePath] = ['/new'];",
    "for (module.exports.basePath of ['/new']) {}",
  ]) assert.equal(basePath(literal + write, 'next.config.ts'), 'unknown', write);
  // 객체 자체를 값으로 넘기면 어떤 키가 바뀌는지 모른다.
  for (const escape of [
    'const cfg = module.exports;\ntweak(cfg);',
    'tweak(module.exports);',
    'tweak(module);',
    "const m = module;\nm.exports.basePath = '/new';",
    "const { exports: e } = module;\ne.basePath = '/new';",
    "let cfg;\ncfg = module.exports;\ncfg.basePath = '/new';",
    "Object.assign(module['exports'], { basePath: '/new' });",
    "module[process.env.KEY].basePath = '/new';",
    "if (process.env.CI) module.exports = { basePath: '/new' };",
    "const all = { module };",
  ]) {
    const config = read(literal + escape, 'next.config.js');
    assert.deepEqual([valueOf(config.basePath), valueOf(config.trailingSlash), config.hasUnknownKeys], ['unknown', 'unknown', true], escape);
  }
  // 읽기만 하는 쓰임과 이름만 같은 속성은 그대로다.
  for (const harmless of [
    'const cfg = module.exports;\nconsole.log(cfg.basePath, typeof module, typeof module.exports, module.id);',
    "const webpack = (config) => { config.module.rules.push({}); config.exports = {}; return { module: config.module, exports: 1 }; };",
    'console.log(module.exports.i18n?.locales);',
  ]) assert.equal(basePath(literal + harmless), '/old', harmless);
  assert.equal(basePath("module['exports'] = { basePath: '/element' };"), '/element');
  // 배열인 pageExtensions는 읽어 간 값이나 메서드 호출로도 바뀐다.
  const extensions = "module.exports = { basePath: '/old', pageExtensions: ['tsx'] };\n";
  for (const change of ["module.exports.pageExtensions.push('mdx');", "const e = module.exports.pageExtensions;\ne.push('mdx');", "const e = module.exports[process.env.KEY];"]) {
    const config = read(extensions + change, 'next.config.js');
    assert.deepEqual([valueOf(config.basePath), valueOf(config.pageExtensions)], ['/old', 'unknown'], change);
  }
  // const 별칭을 거친 변경은 원래 이름도 따라가지 않는다.
  assert.equal(basePath("const c = { basePath: '/old' };\nconst d = c;\nd.basePath = '/new';\nexport default c;", 'next.config.mjs'), 'unknown');
});

test('전개는 따라갈 수 있으면 펼치고, 없으면 모르는 키로 표시한다', () => {
  const merged = read("const shared = { basePath: '/s', trailingSlash: true };\nexport default { ...shared, trailingSlash: false };");
  assert.equal(valueOf(merged.basePath), '/s');
  assert.equal(valueOf(merged.trailingSlash), false);
  const opaque = read("import shared from './shared';\nexport default { ...shared, poweredByHeader: false };");
  assert.equal(valueOf(opaque.basePath), 'unknown');
  assert.equal(opaque.hasUnknownKeys, true);
  const computed = read("const key = 'basePath';\nexport default { [key]: '/x', trailingSlash: true };");
  assert.equal(valueOf(computed.basePath), 'unknown');
  assert.equal(valueOf(computed.trailingSlash), true);
});

test('비리터럴 값·변경된 이름·순환은 unknown이다', () => {
  const nonLiteral = read('export default { basePath: process.env.BASE_PATH, trailingSlash: !!process.env.X, pageExtensions: [...exts] };');
  assert.equal(valueOf(nonLiteral.basePath), 'unknown');
  assert.equal(valueOf(nonLiteral.trailingSlash), 'unknown');
  assert.equal(valueOf(nonLiteral.pageExtensions), 'unknown');
  const methodValue = read('export default { get basePath() { return "/x"; } };');
  assert.equal(valueOf(methodValue.basePath), 'unknown');
  const mutations = [
    "const c = { basePath: '/a' };\nc.basePath = '/b';\nexport default c;",
    "const c = { basePath: '/a' };\nObject.assign(c, { basePath: '/b' });\nexport default c;",
    "let n = 0; const c = { basePath: '/a' };\nn++;\nexport default c;",
  ];
  assert.equal(read(mutations[0]!).unresolvedReason, 'non-literal-export');
  assert.equal(read(mutations[1]!).unresolvedReason, 'non-literal-export');
  assert.equal(valueOf(read(mutations[2]!).basePath), '/a');
  const shorthand = read("const basePath = '/sh';\nexport default { basePath };");
  assert.equal(valueOf(shorthand.basePath), '/sh');
  const cycle = read('const a = b; const b = a;\nexport default a;');
  assert.equal(cycle.unresolvedReason, 'non-literal-export');
  const arrayValue = read("const e = ['ts', 1];\nexport default { pageExtensions: e, basePath: 5 };");
  assert.equal(valueOf(arrayValue.pageExtensions), 'unknown');
  assert.equal(valueOf(arrayValue.basePath), 'unknown');
});

test('함수·비객체 내보내기, 내보내기 없음, 구문 오류는 확정하지 못한 설정이다', () => {
  const cases: [string, string][] = [
    ['export default (phase: string) => ({ basePath: "/x" });', 'function-export'],
    ['export default function config() { return {}; }', 'function-export'],
    ['module.exports = async function () { return {}; };', 'function-export'],
    ['export default loadConfig();', 'non-literal-export'],
    ['export default 42;', 'non-literal-export'],
    ['export default undefinedName;', 'non-literal-export'],
    ['const c = {};', 'no-export'],
    ['export default { basePath: ', 'syntax-error'],
  ];
  for (const [text, reason] of cases) {
    const config = read(text);
    assert.equal(config.unresolvedReason, reason, text);
    assert.equal(valueOf(config.basePath), 'unknown', text);
    assert.equal(config.hasUnknownKeys, true, text);
  }
  const deepWrappers = read(`export default ${'w('.repeat(20)}{ basePath: '/x' }${')'.repeat(20)};`);
  assert.equal(deepWrappers.unresolvedReason, 'non-literal-export');
});

test('숫자·문자열 키와 깊은 전개 체인도 결정적으로 처리한다', () => {
  const keys = read("export default { 1: 'x', 'trailingSlash': true };");
  assert.equal(valueOf(keys.trailingSlash), true);
  const chain = Array.from({ length: 20 }, (_, index) => `const s${index} = { ...s${index + 1} };`).join('\n');
  const deep = read(`${chain}\nconst s20 = { basePath: '/deep' };\nexport default { ...s0 };`);
  assert.equal(valueOf(deep.basePath), 'unknown');
});

test('구조 분해 대입·delete·반복문 대상으로 바꾼 설정 객체는 별칭을 거쳐도 리터럴 값으로 확정하지 않는다', () => {
  // Next 15는 `/new`를 읽는다(재검토 2차 M2). 예전에는 왼쪽이 패턴인 대입을 쓰기로 보지 않아 초기값 `/old`를 확정했다.
  const config = "const config = { basePath: '/old' };\nconst alias = config;\n";
  for (const write of [
    "({ basePath: alias.basePath } = { basePath: '/new' });",
    "[alias.basePath] = ['/new'];",
    "({ nested: { basePath: alias.basePath } } = { nested: { basePath: '/new' } });",
    "({ basePath: alias.basePath = '/new' } = {});",
    "({ ...alias.extra } = { basePath: '/new' });",
    "for (alias.basePath of ['/new']) {}",
    'delete alias.basePath;',
    "({ basePath: config.basePath } = { basePath: '/new' });",
  ]) assert.equal(read(`${config}${write}\nexport default config;`, 'next.config.mjs').unresolvedReason, 'non-literal-export', write);
  // 재검토 5차 M2: 구조 분해 원소·매개변수의 기본값으로 들어간 객체도 별칭이다(Next는 `/new`를 읽는다). 예전에는 기본값을
  // 별칭으로 잇지 않아 `/old`를 확정했다.
  for (const write of [
    "{ const { alias = config } = {}; ({ basePath: alias.basePath } = { basePath: '/new' }); }",
    "{ const [alias = config] = []; alias.basePath = '/new'; }",
    "{ const { nested: { alias = config } = {} } = {}; delete alias.basePath; }",
    "function tweak(alias = config) { alias.basePath = '/new'; }\ntweak();",
    "const tweak = ({ alias = config } = {}) => { alias.basePath = '/new'; };\ntweak();",
    "{ let alias; ({ alias = config } = {}); alias.basePath = '/new'; }",
  ]) assert.equal(read(`const config = { basePath: '/old' };\n${write}\nexport default config;`, 'next.config.mjs').unresolvedReason, 'non-literal-export', write);
  // 재검토 6차 M2: 논리 대입으로 담은 객체도 별칭이다(Next 16은 `/new`를 읽는다). 예전에는 `=`만 이어 `/old`를 확정했다.
  for (const write of [
    "let alias;\nalias ??= config;\nalias.basePath = '/new';",
    "let alias;\nalias ||= config;\ndelete alias.basePath;",
    "let alias = {};\nalias &&= config;\n({ basePath: alias.basePath } = { basePath: '/new' });",
    "{ let alias; alias ??= false ? {} : config; alias.basePath = '/new'; }",
  ]) assert.equal(read(`const config = { basePath: '/old' };\n${write}\nexport default config;`, 'next.config.mjs').unresolvedReason, 'non-literal-export', write);
  // 계산 대입(`+=`)은 새 값을 만들므로 별칭이 아니다: 그 이름에 쓴 것이 설정에 닿지 않는다.
  assert.equal(valueOf(read("const config = { basePath: '/old' };\nlet text = '';\ntext += config;\ntext.basePath = '/new';\nexport default config;", 'next.config.mjs').basePath), '/old');
  // 기본값으로 들어가도 읽기만 하면 그대로 읽는다.
  assert.equal(valueOf(read("const config = { basePath: '/old' };\n{ const { alias = config } = {}; console.log(alias.basePath); }\nexport default config;", 'next.config.mjs').basePath), '/old');
  // 재검토 3차 M2: 중첩 블록·함수 안에서 선언한 별칭, 속성·구조 분해로 꺼낸 일부, 대입으로 만든 별칭을 거친 쓰기도 같다.
  const base = "const config = { basePath: '/old', images: { path: '/img' } };\n";
  for (const write of [
    "if (true) { const alias = config; ({ basePath: alias.basePath } = { basePath: '/new' }); }",
    "{ const alias = config; alias.basePath = '/new'; }",
    "function tweak() { const alias = config; alias.basePath = '/new'; }\ntweak();",
    "if (true) { const first = config; { const second = first; delete second.basePath; } }",
    "let alias;\nalias = config;\nalias.basePath = '/new';",
    "if (true) { const { images } = config; images.path = '/new'; }",
    "if (true) { const images = config.images; images.path = '/new'; }",
  ]) assert.equal(read(`${base}${write}\nexport default config;`, 'next.config.mjs').unresolvedReason, 'non-literal-export', write);
  // 재검토 4차 M2: 객체·배열 리터럴에 담았다가 구조 분해로 꺼낸 별칭도 같은 객체다. 실제 Next 16은 `/new`인데 `/old`를 냈다.
  for (const write of [
    "if (true) { const { config: alias } = { config }; ({ basePath: alias.basePath } = { basePath: '/new' }); }",
    "{ const { c: alias } = { c: config }; alias.basePath = '/new'; }",
    "{ const [alias] = [config]; alias.basePath = '/new'; }",
    "{ let alias; ({ config: alias } = { config }); alias.basePath = '/new'; }",
    "{ let alias; [alias] = [config]; delete alias.basePath; }",
    "{ const holder = { config }; const { config: alias } = holder; alias.basePath = '/new'; }",
    "{ const alias = process.env.X ? config : {}; alias.basePath = '/new'; }",
    "{ const { ...rest } = { ...{ inner: config } }; rest.inner.basePath = '/new'; }",
  ]) assert.equal(read(`${base}${write}\nexport default config;`, 'next.config.mjs').unresolvedReason, 'non-literal-export', write);
  // 리터럴에 담았다 꺼낸 별칭으로 읽기만 하면 그대로 확정한다.
  assert.equal(valueOf(read(`${base}{ const { config: alias } = { config }; console.log(alias.basePath); }\nexport default config;`, 'next.config.mjs').basePath), '/old');
  // 중첩 블록의 별칭으로 읽기만 하면 그대로 확정한다.
  assert.equal(valueOf(read(`${base}if (true) { const alias = config; console.log(alias.basePath); }\nexport default config;`, 'next.config.mjs').basePath), '/old');
  // 대입의 오른쪽에서 읽기만 하거나 다른 객체에 쓰는 구조 분해는 설정을 바꾸지 않는다.
  const reads = `${config}const copy = {};\n({ basePath: copy.basePath } = { basePath: alias.basePath });\nexport default config;`;
  assert.equal(valueOf(read(reads, 'next.config.mjs').basePath), '/old');
});
