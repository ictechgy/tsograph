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
  // 재검토 5차 H10: 변경은 최상위 필드별로 센다. `schema`만 바꾸면 `typedSql.path`는 그대로 읽고, 그 반대도 같다. 객체 전체를
  // 넘기거나 별칭에 담으면 어느 필드가 바뀌는지 몰라 둘 다 읽지 못함이다.
  const oldSchema = { kind: 'literal', value: 'old.prisma' };
  const sqlPath = { kind: 'literal', value: 'sql' };
  const changes: [string, object, object][] = [
    ["c.schema = 'live.prisma';", unresolved, sqlPath],
    ["c['schema'] = 'live.prisma';", unresolved, sqlPath],
    ['delete c.schema;', unresolved, sqlPath],
    ["c.typedSql.path = 'x';", oldSchema, unresolved],
    ["c.typedSql = { path: 'x' };", oldSchema, unresolved],
    ['delete c.typedSql;', oldSchema, unresolved],
    ["c.datasource = { url: 'x' };", oldSchema, sqlPath],
    ["Object.assign(c, { schema: 'live.prisma' });", unresolved, unresolved],
    ['tweak(c);', unresolved, unresolved],
    ['const d = c; d.schema = 1;', unresolved, unresolved],
    ["c[key] = 'live.prisma';", unresolved, unresolved],
  ];
  for (const [change, schema, typedSqlPath] of changes) {
    const text = `const c = { schema: 'old.prisma', typedSql: { path: 'sql' } };\n${change}\nexport default c;\n`;
    assert.deepEqual(readPrismaConfig('prisma.config.ts', text), { schema, typedSqlPath }, change);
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
  // 쓴 필드만 읽지 못함이다(재검토 5차 H10): `c.schema`를 바꿔도 `typedSql.path`는 그대로 읽는다.
  for (const write of [
    "({ schema: c.schema } = { schema: 'live.prisma' });",
    "[c.schema] = ['live.prisma'];",
    "({ nested: { schema: c.schema } } = { nested: { schema: 'live.prisma' } });",
    "({ schema: c.schema = 'live.prisma' } = {});",
    "for (c.schema of ['live.prisma']) {}",
  ]) assert.deepEqual(readPrismaConfig('prisma.config.mjs', `const c = { schema: 'old.prisma', typedSql: { path: 'sql' } };\n${write}\nexport default c;\n`), { schema: unresolved, typedSqlPath: { kind: 'literal', value: 'sql' } }, write);
  assert.deepEqual(readPrismaConfig('prisma.config.mjs', "const c = { schema: 'old.prisma', typedSql: { path: 'sql' } };\n({ ...c.typedSql } = { path: 'live' });\nexport default c;\n"),
    { schema: { kind: 'literal', value: 'old.prisma' }, typedSqlPath: unresolved });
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

test('typedSql만 바꾼 설정은 schema를 그대로 읽고, 계산한 키는 풀리는 것만 읽는다', () => {
  // PR #64 재검토 5차 H10: `typedSql`의 별칭·변경은 `typedSql.path`만 못 읽게 한다. 예전에는 설정 전체를 버려 그 패키지의
  // 스키마가 통째로 빠지고, 그 패키지의 `db.order`가 다른 패키지의 스키마 이름으로 확정됐다.
  const unresolved = { kind: 'unresolved' };
  const schema = { kind: 'literal', value: 'prisma/schema.prisma' };
  const base = "module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'sql' } };";
  for (const change of [
    "const c = module.exports.typedSql; c.path = 'live';",
    "Object.assign((module.exports).typedSql, { path: 'live' });",
    "module.exports.typedSql.path = 'live';",
    "exports.typedSql = { path: 'live' };",
    'delete module.exports.typedSql;',
  ]) assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\n${change}\n`), { schema, typedSqlPath: unresolved }, change);
  // `schema` 자신을 바꾸면 `schema`만, 어느 필드인지 모르면(객체 전체의 별칭, 계산한 키) 둘 다 읽지 못함이다.
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\nmodule.exports.schema = 'live.prisma';\n`), { schema: unresolved, typedSqlPath: { kind: 'literal', value: 'sql' } });
  for (const change of ["const c = module.exports; c.typedSql.path = 'live';", "module.exports[key].path = 'live';", 'tweak(module.exports);']) {
    assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\n${change}\n`), { schema: unresolved, typedSqlPath: unresolved }, change);
  }
  // 다른 필드를 바꾸는 것은 두 경로와 상관없다.
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', `${base}\nmodule.exports.datasource = { url: 'x' };\n`), { schema, typedSqlPath: { kind: 'literal', value: 'sql' } });

  // 계산한 키: 문자열 리터럴이거나 문자열로 초기화한 최상위 const면 그 키로 읽는다(같은 키는 마지막이 이긴다). 실제 로더는
  // `live`를 읽는데 예전에는 계산한 키를 없는 속성으로 넘겨 앞의 `old`를 확정했다.
  const live = { kind: 'literal', value: 'live' };
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', "const k = 'path';\nmodule.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'old', [k]: 'live' } };\n"), { schema, typedSqlPath: live });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const k = 'schema' as const;\nexport default { schema: 'old.prisma', [k]: 'live' };\n").schema, live);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "export default { schema: 'old.prisma', ['schema']: 'live' };\n").schema, live);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const k = 'typedSql';\nexport default { schema: 'live', [k]: { path: 'live' } };\n"), { schema: live, typedSqlPath: live });
  // 뒤에 같은 키를 다시 쓰면 그 값이고, 다른 키로 풀리는 계산한 키는 상관없다.
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const k = 'schema';\nexport default { [k]: 'old.prisma', schema: 'live' };\n").schema, live);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "const k = 'other';\nexport default { schema: 'live', [k]: 'x' };\n").schema, live);
  // 풀지 못한 키(환경 변수, 호출, `let`, 가져온 이름)는 어느 속성이든 덮었을 수 있다.
  for (const key of ['process.env.KEY', 'name()', 'k', 'imported']) {
    const text = `import { imported } from './keys.js';\nlet k = 'schema';\nexport default { schema: 'old.prisma', typedSql: { path: 'old', [${key}]: 'live' }, [${key}]: 'live' };\n`;
    assert.deepEqual(readPrismaConfig('prisma.config.ts', text), { schema: unresolved, typedSqlPath: unresolved }, key);
  }
  // 그 키의 접근자·메서드는 문자열 리터럴이 아니다.
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "export default { get schema() { return 'live.prisma'; } };\n").schema, unresolved);
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "export default { schema() { return 'live.prisma'; } };\n").schema, unresolved);
});

test('설정 객체의 메서드를 부르거나 메서드가 this로 필드를 바꾸면 그 필드의 리터럴 값을 믿지 않는다', () => {
  // PR #64 재검토 6차 H10(@prisma/config 7.8.0): `module.exports = { schema: 'old.prisma', typedSql: { path: 'old' }, configure()
  // { this.schema = 'prisma/schema.prisma'; this.typedSql.path = 'live'; } }; module.exports.configure();`의 로더는 바뀐 값을
  // 읽는다. 예전에는 부른 멤버 이름 `configure`만 건드린 것으로 적어 두 경로를 옛 값으로 확정했다.
  const unresolved = { kind: 'unresolved' };
  const both = { schema: unresolved, typedSqlPath: unresolved };
  const fields = "schema: 'old.prisma', typedSql: { path: 'old' }";
  const configure = "configure() { this.schema = 'prisma/schema.prisma'; this.typedSql.path = 'live'; delete this.configure; }";
  for (const text of [
    `module.exports = { ${fields}, ${configure} };\nmodule.exports.configure();\n`,
    // 본문을 보지 못하는 메서드 호출도 수신 객체 전체를 바꿀 수 있다.
    `const tweak = require('./tweak.cjs');\nmodule.exports = { ${fields}, configure: tweak };\nmodule.exports.configure();\n`,
    `const c = { ${fields}, init: require('./tweak.cjs') };\nc.init();\nmodule.exports = c;\n`,
    `module.exports = { ${fields}, init: require('./tweak.cjs') };\nexports['init']?.();\n`,
    // 부르는 자리가 보이지 않아도(별칭, `.call`, 접근자) 메서드가 `this`로 바꾸는 필드는 믿지 않는다.
    `module.exports = { ${fields}, ${configure} };\nconst run = module.exports.configure;\nrun.call(module.exports);\n`,
    `export default { ${fields}, get ready() { this.schema = 'live.prisma'; return Object.assign(this.typedSql, { path: 'live' }); } };\n`,
    `export default { ${fields}, apply: function () { patch(this); } };\n`,
    `export default { ${fields}, later() { return () => { this.schema = 'live.prisma'; this.typedSql = { path: 'live' }; }; } };\n`,
  ]) assert.deepEqual(readPrismaConfig(text.includes('export default') ? 'prisma.config.ts' : 'prisma.config.cjs', text), both, text);
  // 메서드가 건드리는 필드만 믿지 않는다. 안쪽 객체의 메서드는 그 최상위 필드만 건드린다.
  const schema = { kind: 'literal', value: 'old.prisma' };
  const typedSqlPath = { kind: 'literal', value: 'old' };
  assert.deepEqual(readPrismaConfig('prisma.config.ts', `export default { ${fields}, move() { this.typedSql.path = 'live'; } };\n`), { schema, typedSqlPath: unresolved });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', `export default { ${fields}, move() { this.schema = 'live.prisma'; } };\n`), { schema: unresolved, typedSqlPath });
  assert.deepEqual(readPrismaConfig('prisma.config.ts', "export default { schema: 'old.prisma', typedSql: { path: 'old', set(p) { this.path = p; } } };\n"), { schema, typedSqlPath: unresolved });
  assert.deepEqual(readPrismaConfig('prisma.config.cjs', `module.exports = { ${fields} };\nmodule.exports.typedSql.toString();\n`), { schema, typedSqlPath: unresolved });
  // `this`를 읽기만 하는 메서드, 화살표 함수의 `this`, 안쪽 보통 함수의 `this`는 설정을 바꾸지 않는다.
  for (const member of ["describe() { return this.schema; }", "label: () => this.schema = 'x'", "make() { return function () { this.schema = 'x'; }; }"]) {
    assert.deepEqual(readPrismaConfig('prisma.config.ts', `export default { ${fields}, ${member} };\n`), { schema, typedSqlPath }, member);
  }
});
