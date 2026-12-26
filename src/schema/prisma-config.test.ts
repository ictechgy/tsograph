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
