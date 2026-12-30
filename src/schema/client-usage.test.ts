import assert from 'node:assert/strict';
import { test } from 'node:test';

import { extractProject, factLines, prismaBase } from './testing.test.ts';

/**
 * 스키마 사실을 뺀 소스 사실 줄만 돌려준다.
 *
 * @param files 추가 파일
 * @returns 사실 줄
 */
function sourceFacts(files: Record<string, string>): string[] {
  return factLines(extractProject({ ...prismaBase, ...files })).filter((line) => !line.startsWith('prisma/'));
}

test('모듈에서 export한 클라이언트의 delegate 호출과 인자 키를 읽는다', () => {
  const lines = sourceFacts({
    'src/db.ts': "import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n",
    'src/users.ts': [
      "import { prisma } from './db';",
      'export async function findUser(email: string) {',
      '  return prisma.user.findFirst({ where: { email, posts: {} }, select: { id: true } });',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, [
    'src/users.ts:3:17 users @src/users.ts#findUser',
    'src/users.ts:3:43 users.email_address @src/users.ts#findUser',
    'src/users.ts:3:73 users.id @src/users.ts#findUser',
  ]);
});

test('출처를 증명하지 못한 수신자와 같은 이름의 다른 메서드는 사실이 아니다', () => {
  const result = extractProject({
    ...prismaBase,
    'src/other.ts': [
      'const cache = new Map<string, number>();',
      'export function drop(key: string, ctx: any) {',
      '  cache.delete(key);',
      '  return ctx.db.user.findMany();',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(factLines(result).filter((line) => line.startsWith('src/')), []);
  assert.ok(result.limitations.some((line) => line.startsWith('unresolved-client-receivers: 1 ')));
});

test('매개변수·지역 변수가 바깥 클라이언트를 가리면 클라이언트가 아니다', () => {
  const lines = sourceFacts({
    'src/shadow.ts': [
      "import { PrismaClient } from '@prisma/client';",
      'const prisma = new PrismaClient();',
      'export function a(prisma: { user: { findMany(): void } }) { prisma.user.findMany(); }',
      'export function b() { const prisma = { user: 1 }; return prisma.user; }',
      'export function c() { return prisma.post.count(); }',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, ['src/shadow.ts:5:37 Post @src/shadow.ts#c']);
});

test('트랜잭션 콜백·TransactionClient 타입·클래스 필드·팩토리·$extends를 추적한다', () => {
  const lines = sourceFacts({
    'src/db.ts': [
      "import { PrismaClient, Prisma } from '@prisma/client';",
      'type Tx = Prisma.TransactionClient;',
      'type Db = Omit<PrismaClient, "$connect"> | undefined;',
      'function make(): PrismaClient { return new PrismaClient(); }',
      'const base = make();',
      'const extended = base.$extends({});',
      'export async function run(tx: Tx, db: Db) {',
      '  await base.$transaction(async (inner) => inner.user.count());',
      '  await tx.post.count();',
      '  await db!.post.count();',
      '  await extended.user.count();',
      '}',
      'export class Repo {',
      '  private readonly field: PrismaClient = base;',
      '  constructor(private readonly db: PrismaClient) {}',
      '  list() { return [this.db.user.findMany(), this.field.post.findMany()]; }',
      '  detached() { return function () { return this.db.user.findMany(); }; }',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, [
    'src/db.ts:8:50 users @src/db.ts#run.base.$transaction()',
    'src/db.ts:9:12 Post @src/db.ts#run',
    'src/db.ts:10:13 Post @src/db.ts#run',
    'src/db.ts:11:18 users @src/db.ts#run',
    'src/db.ts:16:28 users @src/db.ts#Repo.list',
    'src/db.ts:16:56 Post @src/db.ts#Repo.list',
  ]);
});

test('$queryRaw 태그 템플릿은 보간을 바인드 파라미터로 보고 관계 자리 보간만 dynamic이다', () => {
  const result = extractProject({
    ...prismaBase,
    'src/raw.ts': [
      "import { PrismaClient, Prisma } from '@prisma/client';",
      'const prisma = new PrismaClient();',
      'const tail = Prisma.sql`ORDER BY id`;',
      'export async function q(id: number, table: string) {',
      '  await prisma.$queryRaw`SELECT * FROM users u JOIN "Post" p ON p."authorId" = u.id WHERE u.id = ${id} ${tail}`;',
      '  await prisma.$executeRaw`DELETE FROM ${Prisma.raw(\'"Post"\')} WHERE id = ${id}`;',
      '  await prisma.$queryRaw`SELECT 1 FROM ${table}`;',
      '  await prisma.$queryRaw(Prisma.sql`SELECT * FROM ${Prisma.sql`users`}${Prisma.empty}`);',
      '  await prisma.$queryRaw(tail);',
      '  await prisma.$queryRaw(buildQuery());',
      '}',
      'declare function buildQuery(): any;',
      '',
    ].join('\n'),
  });
  assert.deepEqual(factLines(result).filter((line) => line.startsWith('src/')), [
    'src/raw.ts:5:25 Post @src/raw.ts#q',
    'src/raw.ts:5:25 users @src/raw.ts#q',
    'src/raw.ts:6:27 Post @src/raw.ts#q',
    'src/raw.ts:7:25 SELECT 1 FROM ? dyn @src/raw.ts#q',
    'src/raw.ts:8:36 users @src/raw.ts#q',
    'src/raw.ts:10:26 buildQuery() dyn @src/raw.ts#q',
  ]);
  assert.ok(result.limitations.some((line) => line.startsWith('dynamic-relation-names: 2 ')));
});

test('SQL 텍스트의 CTE 이름·함수 인자 안의 FROM·IS DISTINCT FROM 피연산자는 relation-use도 dynamic 사실도 아니다', () => {
  // 예전에는 `recent`·`createdAt`가 relation-use로, `IS DISTINCT FROM ${kind}`의 바인드 자리가 미해석 dynamic 사실로
  // 나가 isthmus가 거짓 relation-use-without-decl error를 냈다.
  const result = extractProject({
    ...prismaBase,
    'src/cte.ts': [
      "import { PrismaClient } from '@prisma/client';",
      'const prisma = new PrismaClient();',
      'export async function q(since: Date, kind: string) {',
      '  await prisma.$queryRaw`WITH recent AS (SELECT * FROM users WHERE id > ${since}) SELECT * FROM recent`;',
      '  await prisma.$queryRaw`SELECT EXTRACT(YEAR FROM "createdAt") FROM "Post" WHERE kind IS DISTINCT FROM ${kind}`;',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(factLines(result).filter((line) => line.startsWith('src/')), [
    'src/cte.ts:4:25 users @src/cte.ts#q',
    'src/cte.ts:5:25 Post @src/cte.ts#q',
  ]);
  assert.ok(!result.limitations.some((line) => line.startsWith('dynamic-relation-names:')));
});

test('$queryRawUnsafe는 리터럴·같은 파일 const를 읽고 보간 템플릿은 dynamic이다', () => {
  const lines = sourceFacts({
    'src/unsafe.ts': [
      "import { PrismaClient } from '@prisma/client';",
      'const prisma = new PrismaClient();',
      'const SQL = "SELECT * FROM users WHERE id = $1";',
      'let mutable = "SELECT * FROM mutable_table";',
      'export async function u(table: string) {',
      '  await prisma.$queryRawUnsafe(SQL, 1);',
      "  await prisma.$executeRawUnsafe('UPDATE \"Post\" SET title = $1', 'x');",
      '  await prisma.$queryRawUnsafe(`SELECT * FROM ${table}`);',
      '  await prisma.$queryRawUnsafe(mutable);',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, [
    'src/unsafe.ts:4:15 mutable_table @src/unsafe.ts#mutable',
    'src/unsafe.ts:6:32 users @src/unsafe.ts#u',
    'src/unsafe.ts:7:34 Post @src/unsafe.ts#u',
    'src/unsafe.ts:8:32 `SELECT * FROM ${table}` dyn @src/unsafe.ts#u',
    'src/unsafe.ts:9:32 mutable dyn @src/unsafe.ts#u',
  ]);
});

test('게이트 없는 리터럴은 대문자 SQL만 읽고 소문자 SQL은 건너뛴 수로 센다', () => {
  const result = extractProject({
    'src/sql.ts': [
      "export const a = 'SELECT id FROM accounts';",
      "export const b = 'select id from ignored';",
      'export const c = `INSERT INTO audit_log (x) VALUES (${1})`;',
      'export const d = `update the ${"doc"}`;',
      "import type { X } from 'SELECT FROM y';",
      '',
    ].join('\n'),
  });
  assert.deepEqual(factLines(result), [
    'src/sql.ts:1:18 accounts @src/sql.ts#a',
    'src/sql.ts:3:18 `INSERT INTO audit_log (x) VALUES (${1})` dyn @src/sql.ts#c',
  ]);
  assert.ok(result.limitations.some((line) => line.startsWith('skipped-sql-literals: 2 ')));
});

test('알 수 없는 delegate와 계산된 delegate 접근은 dynamic이다', () => {
  const lines = sourceFacts({
    'src/dyn.ts': [
      "import { PrismaClient } from '@prisma/client';",
      'const prisma = new PrismaClient();',
      'export function f(name: string) { prisma.missing; prisma[name]; prisma["post"].count(); prisma.$disconnect(); }',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, [
    'src/dyn.ts:3:42 prisma.missing dyn @src/dyn.ts#f',
    'src/dyn.ts:3:58 prisma[name] dyn @src/dyn.ts#f',
    'src/dyn.ts:3:72 Post @src/dyn.ts#f',
  ]);
});

test('재수출·이름공간 import·default export·CommonJS·동적 import를 따라간다', () => {
  const lines = sourceFacts({
    'src/client.ts': "import { PrismaClient } from '@prisma/client';\nconst client = new PrismaClient();\nexport default client;\nexport { client as named };\n",
    'src/index.ts': "export { default as db } from './client';\nexport * from './client';\n",
    'src/cjs.cjs': "const { PrismaClient } = require('@prisma/client');\nconst prisma = new PrismaClient();\nmodule.exports = { prisma };\n",
    'src/use.ts': [
      "import { db, named } from './index';",
      "import * as clientModule from './client';",
      "import main from './client';",
      "const { prisma } = require('./cjs.cjs');",
      'export async function use() {',
      '  db.user.count(); named.post.count(); main.user.count(); prisma.post.count();',
      "  const { named: late } = await import('./client');",
      '  late.user.count(); clientModule.named.post.count();',
      '}',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines, [
    'src/use.ts:6:6 users @src/use.ts#use',
    'src/use.ts:6:26 Post @src/use.ts#use',
    'src/use.ts:6:45 users @src/use.ts#use',
    'src/use.ts:6:66 Post @src/use.ts#use',
    'src/use.ts:8:8 users @src/use.ts#use',
    'src/use.ts:8:41 Post @src/use.ts#use',
  ]);
});

test('generator output 경로의 클라이언트를 tsconfig paths로 인식하고 생성물은 스캔하지 않는다', () => {
  const lines = sourceFacts({
    'prisma/schema.prisma': prismaBase['prisma/schema.prisma']!.replace(
      'provider = "prisma-client-js"', 'provider = "prisma-client"\n  output = "../src/generated/prisma"'),
    'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
    'src/generated/prisma/client.ts': "export const PrismaClient = class {};\nconst SQL = 'SELECT * FROM generated_only';\n",
    'src/lib/db.ts': "import { PrismaClient } from '@/generated/prisma/client';\nexport const prisma: PrismaClient = make();\ndeclare function make(): any;\n",
    'src/lib/use.ts': "import { prisma } from '@/lib/db';\nexport const count = () => prisma.user.count();\n",
  });
  assert.deepEqual(lines, ['src/lib/use.ts:2:35 users @src/lib/use.ts#count']);
});

test('지원 표면 밖 DB 패키지는 파일 수로만 센다', () => {
  const result = extractProject({
    'src/a.ts': "import { Kysely } from 'kysely';\nimport objection from 'objection/lib';\nexport { Kysely, objection };\n",
    'src/b.ts': "const mongoose = require('mongoose');\nexport async function f() { await import('slonik'); return mongoose; }\n",
  });
  assert.deepEqual(result.facts, []);
  assert.ok(result.limitations.includes('unsupported-db-packages: 2 source file(s) use SQL packages outside the supported surface: kysely (1), objection (1), slonik (1)'));
  assert.ok(result.limitations.includes('non-relational-stores: 1 source file(s) import non-SQL persistence packages outside the relation join: mongoose (1)'));
});

/** 관계 종류를 고루 담은 스키마다: 일대다, 암시적 다대다, `@@map`, 무시한 모델, 관계 없는 모델. */
const relationSchema = [
  'generator client {', '  provider = "prisma-client-js"', '}',
  'datasource db {', '  provider = "postgresql"', '}',
  'model User {', '  id Int @id', '  name String', '  audits Audit[]', '  posts Post[]', '  profile Profile?', '  secrets Secret[]', '  @@map("users")', '}',
  'model Audit {', '  id Int @id', '  userId Int', '  user User @relation(fields: [userId], references: [id])', '}',
  'model Post {', '  id Int @id', '  title String', '  authorId Int', '  author User @relation(fields: [authorId], references: [id])', '  tags Tag[]', '}',
  'model Tag {', '  id Int @id', '  posts Post[]', '}',
  'model Profile {', '  id Int @id', '  bio String', '  active Boolean', '  userId Int @unique', '  user User @relation(fields: [userId], references: [id])', '}',
  'model Secret {', '  id Int @id', '  userId Int', '  user User @relation(fields: [userId], references: [id])', '  @@ignore', '}',
  'model Plain {', '  id Int @id', '}', '',
].join('\n');

/**
 * 식 하나가 쓰는 테이블(컬럼 제외, 이름순)과 읽지 못한 관계 값 limitation을 돌려준다.
 *
 * @param expression `prisma`를 쓰는 식
 * @returns 테이블과 limitation의 개수 부분
 */
function relationTables(expression: string): { tables: string[]; unresolved: string | undefined } {
  const result = extractProject({
    ...prismaBase,
    'prisma/schema.prisma': relationSchema,
    'src/q.ts': [
      "import { PrismaClient, Prisma } from '@prisma/client';", 'const prisma = new PrismaClient();',
      'declare const v: any; declare const flag: boolean;', `export const q = () => ${expression};`, '',
    ].join('\n'),
  });
  const facts = result.facts.filter((fact) => fact.location.path === 'src/q.ts' && fact.method === undefined);
  return {
    tables: [...new Set(facts.map((fact) => `${fact.channel}${fact.dynamic ? ' dyn' : ''}`))].sort(),
    unresolved: result.limitations.find((entry) => entry.startsWith('unresolved-prisma-relations: '))?.split(' ')[1],
  };
}

test('delegate 인자의 관계 필드는 가리키는 모델의 테이블과 조인 테이블을 낸다', () => {
  // 예전에는 delegate 자신의 테이블만 내고 관계로 읽고 쓰는 테이블은 한계도 없이 빠졌다(리뷰 H-4).
  const cases: [string, string[]][] = [
    ['prisma.user.create({ data: { id: 1, audits: { create: { id: 1 } } } })', ['Audit', 'users']],
    ['prisma.user.findFirst({ where: { audits: { some: { id: 1 } } } })', ['Audit', 'users']],
    ['prisma.user.findMany({ include: { posts: true } })', ['Post', 'users']],
    ['prisma.user.update({ where: { id: 1 }, data: { posts: { deleteMany: {} } } })', ['Post', 'users']],
    ['prisma.user.findMany({ select: { posts: { where: { tags: { none: {} } }, select: { id: true } } } })', ['Post', 'Tag', '_PostToTag', 'users']],
    ['prisma.audit.findMany({ where: { OR: [{ user: { profile: { is: { bio: "x" } } } }, { NOT: { user: { posts: { every: { id: 1 } } } } }] } })', ['Audit', 'Post', 'Profile', 'users']],
    ['prisma.audit.findMany({ orderBy: [{ user: { profile: { bio: "asc" } } }] })', ['Audit', 'Profile', 'users']],
    ['prisma.user.findMany({ orderBy: { posts: { _count: "desc" } } })', ['Post', 'users']],
    ['prisma.user.findMany({ include: { _count: { select: { audits: true } } } })', ['Audit', 'users']],
    ['prisma.user.findMany({ include: { _count: true } })', ['Audit', 'Post', 'users']],
    ['prisma.post.upsert({ where: { id: 1 }, create: { title: "a", tags: { connectOrCreate: { where: { id: 1 }, create: { id: 1 } } } }, update: { author: { update: { profile: { create: { bio: "b" } } } } } })', ['Post', 'Profile', 'Tag', '_PostToTag', 'users']],
    ['prisma.user.update({ where: { id: 1 }, data: { posts: { update: { where: { id: 1 }, data: { tags: { set: [] } } } } } })', ['Post', 'Tag', '_PostToTag', 'users']],
    ['prisma.user.update({ where: { id: 1 }, data: { posts: { create: [{ title: "a", tags: { connect: [{ id: 1 }] } }] } } })', ['Post', 'Tag', '_PostToTag', 'users']],
    ['prisma.user.findMany({ include: flag ? { posts: true } : { audits: true } })', ['Audit', 'Post', 'users']],
    ['prisma.user.findMany({ include: { ...(flag && { posts: true }), ["audits"]: true } })', ['Audit', 'Post', 'users']],
    // 대조: 관계를 끄는 값·빈 객체·스칼라·무시한 모델·관계 이름과 같은 다른 모델의 키는 사용이 아니다.
    ['prisma.user.findMany({ include: { posts: false, audits: undefined, profile: Prisma.skip } })', ['users']],
    ['prisma.user.findMany({ where: { posts: {}, audits: { some: undefined }, name: "x" }, orderBy: { id: "asc" } })', ['users']],
    ['prisma.user.findMany({ include: { secrets: true } })', ['users']],
    ['prisma.plain.findMany({ where: { posts: { some: { id: 1 } } } })', ['Plain']],
    ['prisma.user.findMany(undefined)', ['users']],
  ];
  for (const [expression, tables] of cases) {
    assert.deepEqual(relationTables(expression), { tables, unresolved: undefined }, expression);
  }
});

test('관계를 담았는지 읽지 못한 Prisma 인자 값은 개수로 센다', () => {
  const deep = `${'{ user: { posts: { some: { author: { audits: { some: '.repeat(4)}{ id: 1 }${' } } } } } }'.repeat(4)}`;
  const cases: [string, string[], string | undefined][] = [
    ['prisma.user.findMany(v)', ['users'], '1'],
    ['prisma.user.findMany({ ...v, where: v })', ['users'], '2'],
    // 뒤의 모르는 전개는 앞의 `where`를 덮을 수 있어, 그 전개 하나만 읽지 못한 값이다.
    ['prisma.user.findMany({ where: v, ...v })', ['users'], '1'],
    ['prisma.user.create({ data: { ...v, name: "x" } })', ['users'], '1'],
    ['prisma.user.findMany({ include: { [v]: true } })', ['users'], '1'],
    ['prisma.user.findMany({ include: { posts: flag || false } })', ['Post', 'users'], '1'],
    ['prisma.audit.findMany({ where: { user: v } })', ['Audit', 'users'], '1'],
    ['prisma.audit.update({ where: { id: 1 }, data: { user: { update: { ...v } } } })', ['Audit', 'users'], '1'],
    ['prisma.user.findMany({ include() { return v; } })', ['users'], '1'],
    ['prisma.user.findMany({ include: { posts() { return v; } }, where: { posts() { return v; } } })', ['Post', 'users'], '2'],
    [`prisma.audit.findMany({ where: ${deep} })`, ['Audit', 'Post', 'users'], '1'],
    // 대조: 관계가 없는 모델의 값과 스칼라 필드의 값은 다른 테이블을 쓸 수 없다.
    ['prisma.plain.findMany({ where: v })', ['Plain'], undefined],
    ['prisma.user.findMany({ where: { id: v }, take: v })', ['users'], undefined],
  ];
  for (const [expression, tables, unresolved] of cases) {
    assert.deepEqual(relationTables(expression), { tables, unresolved }, expression);
  }
});

test('관계 필터의 false·null 비교도 반대편 테이블을 읽는다', () => {
  // Astra H05·Opus M-2: 선택을 끄는 값과 필터 피연산자를 같은 규칙으로 걸러, `active: false`면 Profile이 빠졌다.
  const both = ['Profile', 'users'];
  const cases: [string, string[]][] = [
    ['{ profile: { active: true } }', both],
    ['{ profile: { active: false } }', both],
    ['{ profile: { is: { active: false } } }', both],
    ['{ profile: { isNot: { active: false } } }', both],
    // 외래 키가 Profile 쪽이라 행이 있는지는 Profile을 봐야 안다.
    ['{ profile: null }', both],
    ['{ profile: { is: null } }', both],
    ['{ profile: { isNot: null } }', both],
    // 대조군: 생략한 값과 빈 조건은 관계를 읽지 않는다.
    ['{ profile: undefined }', ['users']],
    ['{}', ['users']],
  ];
  for (const [where, tables] of cases) assert.deepEqual(relationTables(`prisma.user.findMany({ where: ${where} })`), { tables, unresolved: undefined }, where);
  // 외래 키를 가진 쪽의 null 비교는 자기 열만 본다.
  assert.deepEqual(relationTables('prisma.audit.findMany({ where: { user: null } })'), { tables: ['Audit'], unresolved: undefined });
  assert.deepEqual(relationTables("prisma.audit.findMany({ where: { user: { name: '' } } })"), { tables: ['Audit', 'users'], unresolved: undefined });
});

test('관계 선택은 마지막 값과 실행될 갈래만 읽는다', () => {
  // Astra H06: 뒤에서 덮은 값과 상수로 배제된 갈래까지 합쳐, 끈 관계의 테이블을 사용했다고 냈다.
  const cases: [string, string[], string?][] = [
    ['{ ...{ posts: true }, posts: false }', ['users']],
    ['{ posts: false && true }', ['users']],
    ['{ posts: false ? true : false }', ['users']],
    ['{ posts: true, ...{ posts: false } }', ['users']],
    ['{ posts: false, ...{ posts: true } }', ['Post', 'users']],
    ['{ posts: true && true }', ['Post', 'users']],
    ['{ posts: true ? true : false }', ['Post', 'users']],
    // 실행 시 조건은 후보를 모두 남긴다.
    ['{ posts: flag }', ['Post', 'users'], '1'],
    ['{ ...(flag ? { posts: true } : {}) }', ['Post', 'users']],
    // 모르는 전개가 뒤에 오면 앞의 값을 확정하지 않고 센다. 앞에 오면 뒤의 값이 이긴다.
    ['{ posts: true, ...v }', ['users'], '1'],
    ['{ ...v, posts: true }', ['Post', 'users'], '1'],
  ];
  for (const [include, tables, unresolved] of cases) assert.deepEqual(relationTables(`prisma.user.findMany({ include: ${include} })`), { tables, unresolved }, include);
});
