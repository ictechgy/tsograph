import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readPrismaConfig } from './prisma-config.ts';

test('default export 설정 객체의 리터럴 schema·typedSql.path를 읽는다', () => {
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "import { defineConfig } from 'prisma/config';\nexport default defineConfig({ schema: 'db/schema.prisma', typedSql: { path: 'db/sql' } });\n"), {
    schema: { kind: 'literal', value: 'db/schema.prisma' },
    typedSqlPath: { kind: 'literal', value: 'db/sql' },
  });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const config = { 'schema': `db` } satisfies object;\nexport default (config as object);\n").schema,
    { kind: 'literal', value: 'db' });
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', "module.exports = { migrations: {} };\n"), {
    schema: { kind: 'absent' },
    typedSqlPath: { kind: 'absent' },
  });
});

test('리터럴이 아닌 값·펼침·단축 속성·default export 없음은 읽지 못함이다', () => {
  const unresolved = { kind: 'unresolved' };
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "import path from 'node:path';\nexport default { schema: path.join('a', 'b'), typedSql: base };\n"),
    { schema: unresolved, typedSqlPath: unresolved });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'export default { ...shared, typedSql: { ...x } };\n'), { schema: unresolved, typedSqlPath: unresolved });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'const schema = "a";\nexport default { schema };\n').schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'export const config = { schema: "a" };\n'), { schema: unresolved, typedSqlPath: unresolved });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'export default make();\n').schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'let c = { schema: "a" };\nexport default c;\n').schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', 'export default a.b;\n').schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.mjs', 'exports.x = 1;\nexport default { typedSql: "x" };\n').typedSqlPath, unresolved);
});

test('파서가 스택을 넘기거나 구문 깊이 상한을 넘는 설정은 읽지 못함이고 명령을 멈추지 않는다', () => {
  const unresolved = { kind: 'unresolved' };
  const parens = `export default { schema: ${'('.repeat(3_000)}"a"${')'.repeat(3_000)} };\n`;
  const concatenation = `export default { schema: ${Array.from({ length: 3_000 }, () => '"a"').join(' + ')} };\n`;
  for (const text of [parens, concatenation]) {
    assert.deepEqual(readPrismaConfig('prisma.config.ts', text), { schema: unresolved, typedSqlPath: unresolved });
  }
});

test('prisma/config의 defineConfig만 인자를 그대로 돌려주는 호출로 풀고, 프로젝트 함수는 풀지 않는다', () => {
  const unresolved = { kind: 'unresolved' };
  const literal = { kind: 'literal', value: 'old.prisma' };
  // Prisma 7.8.0은 `adjust`가 돌려준 `live.prisma`를 읽는다. 예전에는 인자 하나인 호출이면 무엇이든 벗겨 `old.prisma`를 골랐다.
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const adjust = (c: any) => ({ ...c, schema: 'live.prisma' });\nexport default adjust({ schema: 'old.prisma' });\n"),
    { schema: unresolved, typedSqlPath: unresolved });
  // 가져오지 않았거나 다른 모듈에서 온 `defineConfig`, 같은 이름의 프로젝트 함수도 풀지 않는다.
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "export default defineConfig({ schema: 'old.prisma' });\n").schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "import { defineConfig } from './local';\nexport default defineConfig({ schema: 'old.prisma' });\n").schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.js', "const { defineConfig } = require('prisma/config');\nfunction defineConfig(c) { return {}; }\nmodule.exports = defineConfig({ schema: 'old.prisma' });\n").schema, unresolved);
  // 별칭 import, 이름공간 import, require 구조 분해·멤버 접근, `@prisma/config`는 같은 함수다.
  for (const text of [
    "import { defineConfig as define } from 'prisma/config';\nexport default define({ schema: 'old.prisma' });\n",
    "import * as prisma from 'prisma/config';\nexport default prisma.defineConfig({ schema: 'old.prisma' });\n",
    "import { defineConfig } from '@prisma/config';\nconst c = { schema: 'old.prisma' };\nexport default defineConfig(c);\n",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.ts', text).schema, literal);
  for (const text of [
    "const { defineConfig } = require('prisma/config');\nmodule.exports = defineConfig({ schema: 'old.prisma' });\n",
    "const config = require('prisma/config');\nmodule.exports = config.defineConfig({ schema: 'old.prisma' });\n",
    "module.exports = require('prisma/config').defineConfig({ schema: 'old.prisma' });\n",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', text).schema, literal);
});

test('선언 뒤에 바뀌거나 다른 곳으로 넘어간 설정 객체는 리터럴 값을 믿지 않는다', () => {
  const unresolved = { kind: 'unresolved' };
  // Prisma 7.8.0은 `live.prisma`를 읽는다. 예전에는 초기값 `old.prisma`를 골랐다.
  for (const change of ["c.schema = 'live.prisma';", "c['schema'] = 'live.prisma';", 'delete c.schema;', "Object.assign(c, { schema: 'live.prisma' });", 'tweak(c);', 'const d = c; d.schema = 1;', "c.typedSql.path = 'x';"]) {
    const text = `const c = { schema: 'old.prisma', typedSql: { path: 'sql' } };\n${change}\nexport default c;\n`;
    assert.deepEqual(readPrismaConfig('prisma.config.ts', text), { schema: unresolved, typedSqlPath: unresolved }, change);
  }
  // 읽기만 하는 참조는 값을 바꾸지 않는다.
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const c = { schema: 'old.prisma' };\nconsole.log(c.schema);\nexport default c;\n").schema, { kind: 'literal', value: 'old.prisma' });
  // CommonJS export 객체의 멤버를 따로 쓰거나 export를 다시 대입한 경우도 마찬가지다.
  for (const text of [
    "module.exports = { schema: 'old.prisma' };\nmodule.exports.schema = 'live.prisma';\n",
    "module.exports = { schema: 'old.prisma' };\nObject.assign(module.exports, { schema: 'live.prisma' });\n",
    "module.exports = { schema: 'old.prisma' };\nmodule.exports = { schema: 'live.prisma' };\n",
    "module.exports = { schema: 'old.prisma' };\ndelete module.exports.schema;\n",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', text).schema, unresolved, text);
});

test('파일이 선언한 require는 설정 모듈의 로더로 보지 않는다', () => {
  const unresolved = { kind: 'unresolved' };
  const literal = { kind: 'literal', value: 'old.prisma' };
  const use = "const { defineConfig } = require('prisma/config');\nexport default defineConfig({ schema: 'old.prisma' });\n";
  // 실제 모듈의 export는 `live.prisma`다(재검토 H10). 예전에는 `require('prisma/config')`라는 글자만 보고 `old.prisma`를 골랐다.
  for (const shadow of [
    "const require = () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) });",
    "function require() { return { defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) }; }",
    "import require from './loader.js';",
    "import { load as require } from './loader.js';",
    // 이름만 같은 프로젝트 함수가 만든 `require`도 로더가 아니다.
    "function createRequire() { return () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) }); }\nconst require = createRequire();",
    "import { createRequire } from './loader.js';\nconst require = createRequire(import.meta.url);",
    // 로더로 만든 뒤 다시 대입한 `require`와 선언 없이 덮어쓴 전역 `require`도 로더가 아니다.
    "import { createRequire } from 'node:module';\nlet require = createRequire(import.meta.url);\nrequire = () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) });",
    "require = () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) });",
    "({ require } = { require: () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) }) });",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.mjs', `${shadow}\n${use}`), { schema: unresolved, typedSqlPath: unresolved }, shadow);
  assert.deepEqual(readPrismaConfig('prisma.config.mjs', `const require = () => ({ defineConfig: (c) => ({ schema: 'live.prisma' }) });\nexport default require('prisma/config').defineConfig({ schema: 'old.prisma' });\n`).schema, unresolved);
  // Node의 `createRequire()`로 만든 로더와 선언하지 않은 CommonJS `require`는 그대로 읽는다.
  for (const loader of ["import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);", "import { createRequire } from 'module';\nconst require = createRequire(import.meta.url);", '']) {
    assert.deepEqual(readPrismaConfig('prisma.config.mjs', `${loader}\n${use}`).schema, literal, loader);
  }
});

test('구조 분해 대입의 대상으로 쓴 설정 속성은 쓰기다', () => {
  const unresolved = { kind: 'unresolved' };
  // 실제 모듈의 export는 `live.prisma`다(재검토 H10). 예전에는 `c.schema`를 속성 읽기로 세어 `old.prisma`를 골랐다.
  for (const write of [
    "({ schema: c.schema } = { schema: 'live.prisma' });",
    "[c.schema] = ['live.prisma'];",
    "({ nested: { schema: c.schema } } = { nested: { schema: 'live.prisma' } });",
    "({ schema: c.schema = 'live.prisma' } = {});",
    "({ ...c.typedSql } = { path: 'live' });",
    "for (c.schema of ['live.prisma']) {}",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.mjs', `const c = { schema: 'old.prisma', typedSql: { path: 'sql' } };\n${write}\nexport default c;\n`), { schema: unresolved, typedSqlPath: unresolved }, write);
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', "module.exports = { schema: 'old.prisma' };\n({ schema: module.exports.schema } = { schema: 'live.prisma' });\n").schema, unresolved);
  // 재검토 2차 H10: export 객체의 별칭과 대괄호 접근으로 쓴 멤버도 쓰기다(실제 로더는 `live.prisma`를 읽는다).
  for (const change of [
    "const cfg = module.exports;\ncfg.schema = 'live.prisma';",
    "module['exports'].schema = 'live.prisma';",
    "const { exports: cfg } = module;\ncfg.schema = 'live.prisma';",
    "const m = module;\nm.exports.schema = 'live.prisma';",
    "tweak(module.exports);",
    "module.exports['schema'] = 'live.prisma';",
    "if (process.env.LIVE) module.exports = { schema: 'live.prisma' };",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', `module.exports = { schema: 'old.prisma' };\n${change}\n`).schema, unresolved, change);
  // 재검토 3차 H10: 피연산자·대상을 괄호나 타입 단언으로 감싸도 쓰기다(실제 로더는 `old.prisma`를 읽지 않는다).
  for (const change of [
    'delete (module.exports.schema);',
    'delete ((module.exports).schema);',
    '(module.exports.schema)++;',
    '--(module.exports.schema);',
    "(module.exports).schema = 'live.prisma';",
    "(module.exports.schema) = 'live.prisma';",
    'delete (exports.schema);',
    "(exports).schema = 'live.prisma';",
    "(module).exports.schema = 'live.prisma';",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', `module.exports = { schema: 'old.prisma' };\n${change}\n`).schema, unresolved, change);
  for (const change of ['delete (c.schema);', '(c.schema)++;', "(c).schema = 'live.prisma';", "(c.schema as string) = 'live.prisma';", "c!.schema = 'live.prisma';", 'delete (<any>c).schema;']) {
    assert.deepEqual(readPrismaConfig('prisma.config.ts', `const c = { schema: 'old.prisma' };\n${change}\nexport default c;\n`).schema, unresolved, change);
  }
  // 괄호로 감싸 읽기만 하는 것은 값을 바꾸지 않는다.
  for (const read of ['console.log((module.exports.schema));', 'console.log((module.exports).schema, typeof (exports.schema));']) {
    assert.deepEqual(readPrismaConfig('prisma.config.cjs', `module.exports = { schema: 'old.prisma' };\n${read}\n`).schema, { kind: 'literal', value: 'old.prisma' }, read);
  }
  // export 객체의 멤버를 읽기만 하거나 `module`의 다른 멤버를 읽는 것은 값을 바꾸지 않는다.
  for (const read of ['console.log(module.exports.schema);', 'console.log(module.id, exports.schema);']) {
    assert.deepEqual(readPrismaConfig('prisma.config.cjs', `module.exports = { schema: 'old.prisma' };\n${read}\n`).schema, { kind: 'literal', value: 'old.prisma' }, read);
  }
  // 대입의 오른쪽에서 읽기만 하는 속성은 그대로다.
  assert.deepEqual(readPrismaConfig('prisma.config.mjs', "const c = { schema: 'old.prisma' };\nconst copy = {};\n({ schema: copy.schema } = { schema: c.schema });\nexport default c;\n").schema, { kind: 'literal', value: 'old.prisma' });
});

test('객체인 멤버를 변경 함수에 넘기거나 별칭에 담으면 그 안의 경로를 리터럴 값으로 확정하지 않는다', () => {
  // PR #64 재검토 4차 H10: 실제 로더는 `live`를 읽는데, `(module.exports).typedSql`을 읽기로만 보고 `old`를 확정했다.
  const unresolved = { kind: 'unresolved' };
  const base = "module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'old' } };";
  for (const change of [
    "Object.assign((module.exports).typedSql, { path: 'live' });",
    "Object.assign(module.exports.typedSql, { path: 'live' });",
    "Object.assign(exports.typedSql, { path: 'live' });",
    "const c = (module.exports).typedSql; c.path = 'live';",
    "const c = module.exports['typedSql']; c.path = 'live';",
    "const { typedSql } = { typedSql: module.exports.typedSql }; typedSql.path = 'live';",
    "tweak(module.exports.typedSql);",
    "let c; c = exports.typedSql; c.path = 'live';",
    "[module.exports.typedSql].forEach((t) => { t.path = 'live'; });",
    "const c = module.exports[key]; c.path = 'live';",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\n${change}\n`).typedSqlPath, unresolved, change);
  for (const change of [
    "Object.assign(config.typedSql, { path: 'live' });",
    "const c = config.typedSql; c.path = 'live';",
    "const c = (config as any).typedSql; c.path = 'live';",
    "tweak(config['typedSql']);",
  ]) {
    assert.deepEqual(readPrismaConfig('prisma.config.ts', `const config = { schema: 'prisma/schema.prisma', typedSql: { path: 'old' } };\n${change}\nexport default config;\n`).typedSqlPath, unresolved, change);
    assert.deepEqual(readPrismaConfig('prisma.config.ts', `import { defineConfig } from 'prisma/config';\nconst config = defineConfig({ schema: 'prisma/schema.prisma', typedSql: { path: 'old' } });\n${change}\nexport default config;\n`).typedSqlPath, unresolved, change);
  }
  // 원시 값인 멤버를 넘기거나, 객체인 멤버를 판정에만 쓰거나, 그 안의 문자열을 읽는 것은 값을 바꾸지 못한다(과잉 보수 방지).
  for (const read of [
    'console.log(module.exports.schema, module.exports.typedSql.path);',
    'const s = exports.schema; const p = (module.exports).typedSql.path;',
    "if (module.exports.typedSql) console.log('typed');",
    "if (typeof exports.typedSql === 'object' && module.exports.typedSql !== null) console.log(exports.missing);",
    'module.exports.typedSql;',
  ]) {
    assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\n${read}\n`), { schema: { kind: 'literal', value: 'prisma/schema.prisma' }, typedSqlPath: { kind: 'literal', value: 'old' } }, read);
  }
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const config = { schema: 'prisma/schema.prisma', typedSql: { path: 'old' } };\nconsole.log(config.schema, config.typedSql.path);\nexport default config;\n").typedSqlPath, { kind: 'literal', value: 'old' });
});
