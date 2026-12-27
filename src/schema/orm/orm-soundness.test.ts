import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSafeIdentifier } from '../../exchange/bridge-facts.ts';
import { extractProject } from '../testing.test.ts';
import { ormLines, usrLines } from './testing.test.ts';

/**
 * 사실 줄에서 위치를 떼고 `channel[.method][ dyn]`만 남긴다(어느 이름이 정적으로 나왔는지만 본다).
 *
 * @param files 프로젝트 기준 경로 → 내용
 * @returns 이름 목록
 */
function names(files: Record<string, string>): string[] {
  return ormLines(files).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
}

test('갈래마다 다른 문자열·객체는 한쪽 테이블로 확정하지 않고 dynamic으로 낸다', () => {
  // 예전에는 종류만 같으면 첫 갈래를 골라 `orders_archive`·`x_archive`·`v1_t`만 정적 사실로 냈다.
  const knex = names({
    'src/a.ts': [
      "import knex from 'knex';",
      'const db = knex({});',
      "const table = (old: boolean) => { if (old) return 'orders_archive'; return 'orders'; };",
      'declare const a: boolean;',
      "db(table(a)).select('id');",
      "db(a ? 'x_archive' : 'x_live').select('id');",
      "const T = a ? { t: 'v1_t' } : { t: 'v2_t' };",
      "db(T.t).select('id');",
      "db(a ? 'same' : 'same').select('id');",
      '',
    ].join('\n'),
  });
  assert.deepEqual(knex, ['table(a) dyn', "a ? 'x_archive' : 'x_live' dyn", 'T.t dyn', 'same', 'same.id']);
  const pg = names({ 'src/a.ts': "import { Pool } from 'pg';\nconst pool = new Pool();\ndeclare const a: boolean;\npool.query(a ? 'select * from q_one' : 'select * from q_two');\n" });
  assert.deepEqual(pg, ["a ? 'select * from q_one' : 'select * from q_two' dyn"]);
});

test('모르는 값의 대체값(?? ·||)과 false인 조건의 첫 갈래를 테이블 이름으로 확정하지 않는다', () => {
  const lines = names({
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "export const t1 = pgTable(process.env.X ? 'big' : 'small', { id: text() });",
      'const flag = false;',
      "export const t2 = pgTable(flag ? 'old' : 'live', { id: text() });",
      "export const t3 = pgTable(process.env.TABLE ?? 'defaults', { id: text() });",
      "export const t4 = pgTable(process.env.TABLE || 'fallback', { id: text() });",
      // 왼쪽이 null 리터럴이면 오른쪽이 값이다.
      "export const t5 = pgTable(null ?? 'nullish_ok', { id: text() });",
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['nullish_ok', 'nullish_ok.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 4);
  // 수신자 종류(클라이언트)는 모르는 왼쪽의 대체값으로 읽는다: 지연 초기화 관용구의 SQL을 잃지 않는다.
  const client = names({ 'src/a.ts': "import { Pool } from 'pg';\nconst pool = (globalThis as any).pool ?? new Pool();\npool.query('select * from kept_t');\n" });
  assert.deepEqual(client, ['kept_t']);
});

test('다시 대입한 let과 속성을 바꾼 객체의 초기값으로 이름을 확정하지 않는다', () => {
  // 실행하면 `after`·`renamed`·`archived_orders`다. 예전에는 초기값 `before`·`c_table`·`orders`를 정적 사실로 냈다.
  const drizzle = names({
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "let n = 'before'; n = 'after';",
      'export const t1 = pgTable(n, { id: text() });',
      "const names = { c: 'c_table' }; names.c = 'renamed';",
      'export const t2 = pgTable(names.c, { id: text() });',
      "const alias = { c: 'aliased' }; const same = alias; same.c = 'changed';",
      'export const t3 = pgTable(alias.c, { id: text() });',
      "const base = { c: 'spread_src' }; Object.assign(base, { c: 'assigned' });",
      'export const t4 = pgTable({ ...base }.c, { id: text() });',
      // 바뀌지 않는 객체와, 같은 값으로만 다시 대입한 변수는 그대로 읽는다.
      "const ok = { c: 'ok_table' };",
      'export const t5 = pgTable(ok.c, { id: text() });',
      "let same2 = 'stay'; same2 = 'stay';",
      'export const t6 = pgTable(same2, { id: text() });',
      '',
    ].join('\n'),
  });
  assert.deepEqual(drizzle.filter((line) => !line.endsWith(' dyn')), ['ok_table', 'ok_table.id', 'stay', 'stay.id']);
  assert.equal(drizzle.filter((line) => line.endsWith(' dyn')).length, 4);
  const knex = names({ 'src/a.ts': "import knex from 'knex';\nconst db = knex({});\nlet table = 'orders'; table = 'archived_orders';\ndb(table).select('id');\n" });
  assert.deepEqual(knex, ['table dyn']);
});

test('컨테이너에 담아 넘긴 객체를 구조 분해한 매개변수로 바꾸면 초기값으로 이름을 확정하지 않는다', () => {
  // 실행하면 `new_t`다. 예전에는 `{ options: opts }`를 구조 분해한 매개변수의 속성 쓰기를 `opts`에 잇지 못해 `old_t`를 냈다(재검토 H2).
  const mutated = names({
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "const opts = { name: 'old_t' };",
      "function update({ options }: { options: { name: string } }) { options.name = 'new_t'; }",
      'update({ options: opts });',
      'export const t = pgTable(opts.name, { id: text() });',
      '',
    ].join('\n'),
  });
  assert.deepEqual(mutated.filter((line) => !line.endsWith(' dyn')), []);
  assert.equal(mutated.length > 0, true);
});

test('+=로 이어 붙이거나 다시 대입한 SQL 변수는 인자 전체를 dynamic으로 낸다', () => {
  // 예전에는 `pool.query(q)`가 초기값만 읽어 `extra_t` 조인 없이 `base_t`만 확정했다. 리터럴 자체의 관계는 그대로 남는다.
  const result = extractProject({
    'src/a.ts': [
      "import { Pool } from 'pg';",
      'const pool = new Pool();',
      'declare const a: boolean;',
      "export async function joined() { let q = 'SELECT id FROM base_t'; if (a) q += ' JOIN extra_t ON true'; return pool.query(q); }",
      "export async function swapped() { let s = 'SELECT id FROM first_tbl'; s = 'SELECT id FROM second_tbl'; return pool.query(s); }",
      '',
    ].join('\n'),
  });
  const lines = usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1));
  assert.deepEqual(lines, ['base_t @src/a.ts#joined', 'q dyn @src/a.ts#joined', 'first_tbl @src/a.ts#swapped', 'second_tbl @src/a.ts#swapped', 's dyn @src/a.ts#swapped']);
  assert.ok(result.limitations.some((line) => line.startsWith('dynamic-relation-names: 2 ')));
});

/** TypeORM import 한 줄이다. */
const typeormImport = "import { Entity, Column, PrimaryColumn, ManyToMany, JoinTable, ManyToOne, JoinColumn, DataSource, TableInheritance } from 'typeorm';";

test('TypeORM: 옵션 변수는 따라가고, 읽지 못한 명시 이름은 기본 이름으로 대체하지 않는다', () => {
  // TypeORM 1.1.1 실제 스키마: `real_email`, 조인 테이블 `jt(my_user, my_tag)`. 예전에는 `users.email`·`users.dyn`·
  // `jt.usersId`·`jt.tagsId`를 정적 사실로 냈다.
  const result = extractProject({
    'src/a.ts': [
      typeormImport,
      "const opts = { name: 'real_email' };",
      "const mut = { name: 'm1' }; mut.name = 'm2';",
      "const jc = { name: 'owner_ref' };",
      "@Entity('users') export class User {",
      '  @PrimaryColumn() id!: number;',
      '  @Column(opts) email!: string;',
      '  @Column({ name: process.env.COL }) dyn!: string;',
      '  @Column(mut) mutated!: string;',
      "  @Column('varchar') plain!: string;",
      "  @ManyToMany(() => Tag) @JoinTable({ name: 'jt', joinColumns: [{ name: 'my_user' }], inverseJoinColumns: [{ name: 'my_tag' }] }) tags!: Tag[];",
      '  @ManyToOne(() => Tag) @JoinColumn(jc) owner!: Tag;',
      '  @ManyToOne(() => Tag) @JoinColumn({ name: process.env.FK }) other!: Tag;',
      '}',
      "@Entity('tags') export class Tag { @PrimaryColumn() id!: number; }",
      "@Entity({ name: 'scoped', schema: process.env.SCHEMA }) export class Scoped { @PrimaryColumn() id!: number; }",
      '',
    ].join('\n'),
  });
  const lines = usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
  assert.deepEqual(lines, [
    'users', 'users.id', 'users.real_email', 'users.plain', 'jt', 'jt.my_tag', 'jt.my_user', 'users.owner_ref', 'tags', 'tags.id',
    "Entity({ name: 'scoped', schema: process.env.SCHEMA }) class Scoped dyn",
  ]);
  assert.deepEqual(result.limitations.filter((line) => line.startsWith('orm-') || line.startsWith('unreadable-orm')), [
    'orm-naming-unverified: typeorm: some table, column, or join names are set by options that could not be read statically; those names are not emitted and the affected table names are dynamic',
    'unreadable-orm-declarations: 4 ORM declaration part(s) (spreads, computed keys, non-literal names or options) could not be read statically and were not emitted: typeorm (4)',
  ]);
});

test('TypeORM: 조인 테이블의 읽지 못한 이름·복수형 옵션과 판별 컬럼을 추측하지 않는다', () => {
  const lines = names({
    'src/a.ts': [
      typeormImport,
      "@Entity('a') export class A {",
      '  @PrimaryColumn() id!: number;',
      "  @ManyToMany(() => B) @JoinTable({ name: process.env.JT }) dynamicTable!: B[];",
      "  @ManyToMany(() => B) @JoinTable({ name: 'half', joinColumn: { name: 'a_ref' }, inverseJoinColumns: [{ name: process.env.B }] }) half!: B[];",
      "  @ManyToMany(() => B) @JoinTable({ name: 'refd', joinColumns: [{ referencedColumnName: 'id' }] }) refd!: B[];",
      '}',
      "@Entity('b') @TableInheritance({ column: { name: process.env.KIND } }) export class B { @PrimaryColumn() id!: number; }",
      '',
    ].join('\n'),
  });
  // `half`는 읽은 쪽(`a_ref`)만, `refd`는 이름을 준 쪽이 없어 반대쪽 기본 이름(`bId`)만 낸다. 판별 컬럼 `type`은 내지 않는다.
  assert.deepEqual(lines, ['a', 'a.id', 'JoinTable({ name: process.env.JT }) dyn', 'half', 'half.a_ref', 'refd', 'refd.bId', 'b', 'b.id']);
});

test('TypeORM: prefix 없이 자기 자신을 임베드해도 멈추고, 순환 없는 긴 무접두사 사슬은 끝까지 편다', () => {
  // 예전에는 깊이를 접두사 수로 세어 `prefix: false` 순환이 호출 스택을 넘겼다(schema 명령 종료 코드 2).
  const result = extractProject({
    'src/a.ts': [
      typeormImport,
      'export class Meta { @Column() note!: string; @Column(() => Meta, { prefix: false }) self!: Meta; }',
      'export class L3 { @Column() deep!: string; }',
      'export class L2 { @Column(() => L3, { prefix: false }) l3!: L3; }',
      'export class L1 { @Column(() => L2, { prefix: false }) l2!: L2; }',
      '@Entity() export class User { @PrimaryColumn() id!: number; @Column(() => Meta, { prefix: false }) meta!: Meta; @Column(() => L1, { prefix: false }) l1!: L1; }',
      '',
    ].join('\n'),
  });
  assert.deepEqual(usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1)), [
    'user @src/a.ts#model:User',
    'user.id @src/a.ts#model:User.id',
    'user.note @src/a.ts#model:User.meta.note',
    'user.deep @src/a.ts#model:User.l1.l2.l3.deep',
  ]);
  assert.ok(result.limitations.some((line) => line.startsWith('unreadable-orm-declarations: 1 ')));
});

test('TypeORM: 선언 뒤에 namingStrategy·entityPrefix를 써 넣은 DataSource 옵션은 기본 이름을 확정하지 않는다', () => {
  const result = extractProject({
    'src/a.ts': [
      typeormImport,
      '@Entity() export class PlainThing { @PrimaryColumn() id!: number; @Column() firstName!: string; }',
      "const options: any = { type: 'postgres' };",
      "options.namingStrategy = {}; options.entityPrefix = 'pfx_';",
      'export const ds = new DataSource(options);',
      '',
    ].join('\n'),
  });
  assert.deepEqual(usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1)), ['Entity() class PlainThing dyn @src/a.ts#model:PlainThing']);
  assert.ok(result.limitations.some((line) => line.includes('DataSource options set namingStrategy or entityPrefix through a spread or a later property write')));
});

test('Sequelize: 읽지 못한 tableName·field·옵션과 선언 뒤에 바꾼 옵션으로 기본 이름을 내지 않는다', () => {
  const head = "const { Sequelize, DataTypes } = require('sequelize');\nconst sequelize = new Sequelize('sqlite::memory:');\n";
  // 예전에는 `{ tableName: process.env.T }`를 "지정하지 않음"으로 보고 테이블 `Pets`를 정적 사실로 냈다.
  const env = extractProject({
    'src/a.js': `${head}const Pet = sequelize.define('Pet', { name: DataTypes.STRING }, { tableName: process.env.T });\n`
      + "const Fix = sequelize.define('Fix', { nick: { type: DataTypes.STRING, field: process.env.F }, ok: DataTypes.STRING }, { tableName: 'fix_rows', underscored: process.env.U === '1' });\nmodule.exports = { Pet, Fix };\n",
  });
  assert.deepEqual(usrLines(env).map((line) => line.slice(line.indexOf(' ') + 1)), ['sequelize model Pet dyn @src/a.js#model:Pet', 'fix_rows @src/a.js#model:Fix']);
  assert.ok(env.limitations.some((line) => line.startsWith('orm-naming-unverified: sequelize: some model or define options')));
  assert.ok(env.limitations.some((line) => line.startsWith('unreadable-orm-declarations: 3 ')));
  // 실행하면 `freezeTableName: true`라 테이블은 `BlogPost`다. 예전에는 초기값으로 `BlogPosts`를 냈다.
  const mutated = names({
    'src/a.js': `${head}const opts = { freezeTableName: false }; opts.freezeTableName = true;\nconst BlogPost = sequelize.define('BlogPost', { title: DataTypes.STRING }, opts);\n`
      + "const Plain = sequelize.define('Plain', { firstName: DataTypes.STRING });\nmodule.exports = { BlogPost, Plain };\n",
  });
  assert.deepEqual(mutated, ['sequelize model BlogPost dyn', 'Plains', 'Plains.createdAt', 'Plains.id', 'Plains.updatedAt', 'Plains.firstName']);
  // 전역 define을 조건부로 바꾸면 컬럼 이름이 `first_name`일 수도 있다.
  const define = extractProject({
    'src/a.js': "const { Sequelize, DataTypes } = require('sequelize');\nconst defineOptions = { underscored: false }; if (process.env.SNAKE) defineOptions.underscored = true;\n"
      + "const sequelize = new Sequelize('sqlite::memory:', { define: defineOptions });\nconst User = sequelize.define('User', { firstName: DataTypes.STRING });\nmodule.exports = { User };\n",
  });
  assert.deepEqual(usrLines(define).map((line) => line.slice(line.indexOf(' ') + 1)), ['sequelize model User dyn @src/a.js#model:User']);
  assert.ok(define.limitations.some((line) => line.includes('global define options differ across Sequelize instances or are not literals')));
});

test('Drizzle: 먼저 끝나는 갈래가 있는 이름 생성기는 dynamic이고, 옵션 전개가 덮은 schema를 쓴다', () => {
  const lines = ormLines({
    'src/a.ts': [
      "import { pgTableCreator, text, pgTable } from 'drizzle-orm/pg-core';",
      "import { drizzle } from 'drizzle-orm/node-postgres';",
      // 실행하면 `tenant_users`다. 예전에는 마지막 return만 보고 `old_users`를 냈다.
      "const make = pgTableCreator((n) => { if (n === 'users') return 'tenant_' + n; return 'old_' + n; });",
      "export const users = make('users', { id: text() });",
      'const ok = pgTableCreator((n) => { return `p_${n}`; });',
      "export const things = ok('things', { id: text() });",
      "export const old = pgTable('old_t', { id: text() });",
      "export const live = pgTable('live_t', { id: text() });",
      'declare const client: any;',
      // 뒤의 전개가 `schema`를 덮는다: `db.query.row`는 `live_t`다. 예전에는 첫 속성의 `old_t`를 냈다.
      'const db = drizzle(client, { schema: { row: old }, ...{ schema: { row: live } } });',
      'export async function run() { return db.query.row.findMany(); }',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.map((line) => line.slice(line.indexOf(' ') + 1)), [
    "make('users', { id: text() }) dyn @src/a.ts#model:users",
    'p_things @src/a.ts#model:things',
    'p_things.id @src/a.ts#model:things.id',
    'old_t @src/a.ts#model:old',
    'old_t.id @src/a.ts#model:old.id',
    'live_t @src/a.ts#model:live',
    'live_t.id @src/a.ts#model:live.id',
    'live_t @src/a.ts#run',
  ]);
});

test('nullish일 수 있는 왼쪽의 대체값과 다시 대입한 구조 분해 변수로 이름을 확정하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 H8): `live`와 `after`다. 예전에는 조건식의 nullish 갈래를 버려 `old`를, 구조 분해 초기값의 `before`를 냈다.
  const lines = names({
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "const maybe = false ? 'old' : null;",
      "export const t1 = pgTable(maybe ?? 'live', { id: text() });",
      "let { table } = { table: 'before' };",
      "table = 'after';",
      'export const t2 = pgTable(table, { id: text() });',
      "let late: string | undefined = 'first';",
      'late = undefined;',
      "export const t3 = pgTable(late || 'second', { id: text() });",
      // 양쪽이 같은 값이면 그 값이고, nullish일 수 없는 왼쪽과 다시 대입하지 않은(또는 같은 값으로만 대입한) 구조 분해는 그대로 읽는다.
      "const same = process.env.X ? 'same_t' : undefined;",
      "export const t4 = pgTable(same ?? 'same_t', { id: text() });",
      "const known = 'known_t';",
      "export const t5 = pgTable(known ?? 'unused', { id: text() });",
      "const { kept } = { kept: 'kept_t' };",
      'export const t6 = pgTable(kept, { id: text() });',
      "let { again } = { again: 'again_t' };",
      "again = 'again_t';",
      'export const t7 = pgTable(again, { id: text() });',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['same_t', 'same_t.id', 'known_t', 'known_t.id', 'kept_t', 'kept_t.id', 'again_t', 'again_t.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 3);
});

test('속성·호출·구조 분해를 거친 nullish일 수 있는 값의 대체값으로 이름을 확정하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 2차 H8): 앞의 일곱 테이블은 모두 `live`다. 예전에는 속성 접근·호출을 거치면 nullish 갈래를 잊어 `old`를 냈다.
  const lines = names({
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      'declare const flag: boolean;',
      "const bag = { table: false ? 'old' : null, inner: { table: false ? 'old' : null } };",
      "export const t1 = pgTable(bag.table ?? 'live', { id: text() });",
      "export const t2 = pgTable(bag['table'] ?? 'live', { id: text() });",
      "export const t3 = pgTable(bag.inner.table || 'live', { id: text() });",
      "const getName = () => false ? 'old' : null;",
      "export const t4 = pgTable(getName() ?? 'live', { id: text() });",
      "function blockName() { if (flag) return 'old'; return null; }",
      "export const t5 = pgTable(blockName() ?? 'live', { id: text() });",
      "function fallsOff() { if (flag) return 'old'; }",
      "export const t6 = pgTable(fallsOff() ?? 'live', { id: text() });",
      "const { picked } = { picked: false ? 'old' : null };",
      "export const t7 = pgTable(picked ?? 'live', { id: text() });",
      // nullish일 수 없는 속성·반환값은 그대로 읽고, 양쪽이 같으면 그 값이다.
      "const plain = { table: 'plain_t', same: flag ? 'same_t' : null };",
      "export const t8 = pgTable(plain.table ?? 'unused', { id: text() });",
      "export const t9 = pgTable(plain.same ?? 'same_t', { id: text() });",
      "const fixed = () => 'fixed_t';",
      "export const t10 = pgTable(fixed() ?? 'unused', { id: text() });",
      "function blockFixed() { return 'block_t'; }",
      "export const t11 = pgTable(blockFixed() ?? 'unused', { id: text() });",
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['plain_t', 'plain_t.id', 'same_t', 'same_t.id', 'fixed_t', 'fixed_t.id', 'block_t', 'block_t.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 7);
});

test('Drizzle: 읽지 못한 drizzle() 옵션·schema는 "없음"이 아니라 모름이라 export 이름으로 대신하지 않는다', () => {
  const schema = "import { pgTable, text } from 'drizzle-orm/pg-core';\nexport const row = pgTable('decoy', { id: text() });\nexport const actual = pgTable('live', { id: text() });\n";
  const usage = (setup: readonly string[]): string[] => {
    const result = extractProject({
      'src/schema.ts': schema,
      'src/db.ts': ["import { drizzle } from 'drizzle-orm/node-postgres';", "import { actual } from './schema';", 'declare const client: any;', ...setup, 'export async function run() { return db.query.row.findMany(); }', ''].join('\n'),
    });
    const lines = usrLines(result).filter((line) => line.startsWith('src/db.ts')).map((line) => line.slice(line.indexOf(' ') + 1));
    return [...lines, ...result.limitations.filter((line) => line.includes('drizzle() options or their schema could not be read')).map(() => 'unread')];
  };
  // 실제(재검토 H9): `db.query.row`는 `live`다. 예전에는 읽지 못한 옵션을 "스키마 없음"으로 보고 export 이름 `row`의 `decoy`를 냈다.
  const unknown = ['db.query.row dyn @src/db.ts#run', 'unread'];
  assert.deepEqual(usage(['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const db = drizzle(client, opts);']), unknown);
  assert.deepEqual(usage(['let opts = { schema: { row: actual } };', 'opts = { schema: { row: actual } };', 'const db = drizzle(client, opts);']), unknown);
  assert.deepEqual(usage(['declare function build(): any;', 'const db = drizzle(client, build());']), unknown);
  assert.deepEqual(usage(['let tables = { row: actual };', 'tables = { row: actual };', 'const db = drizzle(client, { schema: tables });']), unknown);
  assert.deepEqual(usage(['const tables: Record<string, unknown> = { row: actual };', 'tables.row = actual;', 'const db = drizzle(client, { schema: tables });']), unknown);
  // 재검토 2차 H9: 바뀐 옵션에서 꺼낸 속성, 다시 대입한 하나뿐인 인자, 모르는 값이 앞의 키를 덮은 스키마도 `decoy`로 굳지 않는다.
  assert.deepEqual(usage(['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const db = drizzle(client, { schema: opts.schema });']), unknown);
  assert.deepEqual(usage(['const cfg = { db: { schema: { row: actual } } };', 'cfg.db.schema = { row: actual };', 'const db = drizzle(client, { schema: cfg.db.schema });']), unknown);
  assert.deepEqual(usage(['let opts = { client, schema: { row: actual } };', 'opts = { client, schema: { row: actual } };', 'const db = drizzle(opts);']), unknown);
  assert.deepEqual(usage(["import { row } from './schema';", 'let choice: any = row;', 'choice = actual;', 'const db = drizzle(client, { schema: { ...{ row }, row: choice } });']), unknown);
  // 재검토 3차 H9: 바뀐 옵션에서 꺼낸 스키마나 다시 대입한 옵션을 지역 변수에 한 번 옮겨 담아도 같다(실제는 모두 `live`).
  for (const setup of [
    ['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const schema = opts.schema;', 'const db = drizzle(client, { schema });'],
    ['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const first = opts.schema;', 'const second = first;', 'const db = drizzle(client, { schema: second });'],
    ['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const { schema } = opts;', 'const db = drizzle(client, { schema });'],
    ['const opts = { schema: { row: actual } };', 'opts.schema = { row: actual };', 'const cfg = opts;', 'const db = drizzle(client, { schema: cfg.schema });'],
    ['let opts = { client, schema: { row: actual } };', 'opts = { client, schema: { row: actual } };', 'const cfg = opts;', 'const db = drizzle(cfg);'],
    ['let opts = { client, schema: { row: actual } };', 'opts = { client, schema: { row: actual } };', 'const cfg = opts;', 'const again = cfg;', 'const db = drizzle(again);'],
    ['let opts = { schema: { row: actual } };', 'opts = { schema: { row: actual } };', 'const cfg = opts;', 'const db = drizzle(client, cfg);'],
  ]) assert.deepEqual(usage(setup), unknown, setup.join(' '));
  // 재검토 4차 H9: 조건 없이 실행되는 블록의 `var` 스키마는 그대로 읽는다. 3차 수정이 블록 안이기만 하면 읽지 못한 값으로 보고
  // export 이름 `row`의 `decoy`를 냈다(실제 SQL은 `from "live"`).
  for (const setup of [
    ['{ var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['if (true) { var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['if (false) {} else { var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['{ { var schema = { row: actual }; } }', 'const db = drizzle(client, { schema });'],
  ]) assert.deepEqual(usage(setup), ['live @src/db.ts#run'], setup.join(' '));
  // 초기값을 거쳤는지 모르는 `var` 스키마는 export 이름으로 대신하지 않는다(별칭에 옮겨 담아도 같다).
  for (const setup of [
    ['if (process.env.X) { var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['if (false) { var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['for (const i of []) { var schema = { row: actual }; }', 'const db = drizzle(client, { schema });'],
    ['try { var schema = { row: actual }; } catch {}', 'const db = drizzle(client, { schema });'],
    ['if (process.env.X) { var first = { row: actual }; }', 'const schema = first;', 'const db = drizzle(client, { schema });'],
  ]) assert.deepEqual(usage(setup), unknown, setup.join(' '));
  // 바뀌지 않는 옵션은 별칭을 거쳐도 그대로 읽는다.
  assert.deepEqual(usage(['const opts = { schema: { row: actual } };', 'const schema = opts.schema;', 'const db = drizzle(client, { schema });']), ['live @src/db.ts#run']);
  assert.deepEqual(usage(['const opts = { client, schema: { row: actual } };', 'const cfg = opts;', 'const db = drizzle(cfg);']), ['live @src/db.ts#run']);
  // 뒤의 아는 테이블은 앞의 키를 덮고, 바뀌지 않는 옵션의 속성과 하나뿐인 const 옵션 인자는 그대로 읽는다.
  assert.deepEqual(usage(["import { row } from './schema';", 'const db = drizzle(client, { schema: { ...{ row }, row: actual } });']), ['live @src/db.ts#run']);
  assert.deepEqual(usage(['const opts = { schema: { row: actual } };', 'const db = drizzle(client, { schema: opts.schema });']), ['live @src/db.ts#run']);
  assert.deepEqual(usage(['const opts = { client, schema: { row: actual } };', 'const db = drizzle(opts);']), ['live @src/db.ts#run']);
  // 바뀌지 않는 옵션은 그대로 읽고, 옵션이 없거나 값의 출처가 보이지 않는 스키마는 예전처럼 export 이름으로 찾는다.
  assert.deepEqual(usage(['const opts = { schema: { row: actual } };', 'const db = drizzle(client, opts);']), ['live @src/db.ts#run']);
  assert.deepEqual(usage(['const db = drizzle(client);']), ['decoy @src/db.ts#run']);
  assert.deepEqual(usage(['declare function load(): any;', 'const db = drizzle(client, { schema: load() });']), ['decoy @src/db.ts#run']);
});

test('TypeORM·Sequelize: 다시 대입해 읽지 못한 옵션 변수로 entityPrefix·freezeTableName이 없다고 확정하지 않는다', () => {
  // 실제 TypeORM 0.3.26(재검토 H9): `p_rows`다. 예전에는 옵션을 읽지 못하면 접두사 없는 `rows`를 냈다.
  const typeorm = (options: readonly string[]): { lines: string[]; limited: boolean } => {
    const result = extractProject({ 'src/a.ts': [typeormImport, "@Entity('rows') export class Row { @PrimaryColumn() id!: number; }", ...options, 'export const ds = new DataSource(options);', ''].join('\n') });
    return { lines: usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1)), limited: result.limitations.some((line) => line.includes('typeorm: DataSource options could not be read')) };
  };
  const literal = "{ type: 'postgres', entities: [Row], entityPrefix: 'p_' }";
  assert.deepEqual(typeorm([`let options: any = ${literal};`, `options = ${literal};`]), { lines: ["Entity('rows') class Row dyn @src/a.ts#model:Row"], limited: true });
  assert.deepEqual(typeorm(['declare function load(): any;', 'const options = load();']), { lines: ["Entity('rows') class Row dyn @src/a.ts#model:Row"], limited: true });
  assert.deepEqual(typeorm([`const options: any = ${literal};`]), { lines: ['p_rows @src/a.ts#model:Row', 'p_rows.id @src/a.ts#model:Row.id'], limited: false });
  // 실제 Sequelize 6.37.7: `Pet`이다. 예전에는 읽지 못한 생성자 옵션을 건너뛰어 기본 복수형 `Pets`를 냈다.
  const sequelize = (construct: readonly string[]): string[] => {
    const result = extractProject({ 'src/a.ts': ["import { Sequelize, DataTypes } from 'sequelize';", ...construct, "export const Pet = sequelize.define('Pet', { name: DataTypes.STRING });", ''].join('\n') });
    return usrLines(result).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @'))).filter((line) => !line.includes('.'));
  };
  const frozen = '{ define: { freezeTableName: true } }';
  assert.deepEqual(sequelize([`let options: any = ${frozen};`, `options = ${frozen};`, "const sequelize = new Sequelize('sqlite::memory:', options);"]), ['sequelize model Pet dyn']);
  assert.deepEqual(sequelize(['declare function load(): any;', "const sequelize = new Sequelize('db', 'user', 'pass', load());"]), ['sequelize model Pet dyn']);
  assert.deepEqual(sequelize(['declare const config: any;', 'const sequelize = new Sequelize(config);']), ['sequelize model Pet dyn']);
  // 읽을 수 있는 옵션, 옵션 없는 생성자, 문자열임이 보이는 인자는 그대로다.
  assert.deepEqual(sequelize([`const options: any = ${frozen};`, "const sequelize = new Sequelize('sqlite::memory:', options);"]), ['Pet']);
  assert.deepEqual(sequelize(["const sequelize = new Sequelize('sqlite::memory:');"]), ['Pets']);
  assert.deepEqual(sequelize(['const sequelize = new Sequelize(process.env.DATABASE_URL as string);']), ['Pets']);
  assert.deepEqual(sequelize(['declare const config: any;', 'const sequelize = new Sequelize(config.database, config.username, config.password);']), ['Pets']);
  assert.deepEqual(sequelize(["const sequelize = new Sequelize('db', process.env.DB_USER!);"]), ['Pets']);
  // 재검토 2차 M6(회귀): 문자열임이 선언에서 보이는 변수에 옮겨 담은 URI도 옵션 객체가 아니다. 실제와 1차 모두 `Pets`다.
  for (const construct of [
    ['const uri = process.env.DATABASE_URL as string;', 'const sequelize = new Sequelize(uri);'],
    ["const uri: string = process.env.DATABASE_URL ?? 'sqlite::memory:';", 'const sequelize = new Sequelize(uri);'],
    ["const host = 'localhost';", 'const uri = `postgres://${host}/app`;', 'const sequelize = new Sequelize(uri);'],
    ['const first = process.env.DATABASE_URL!;', 'const uri = first;', 'const sequelize = new Sequelize(uri);'],
    ['function connect(uri: string) { return new Sequelize(uri); }', 'const sequelize = connect(process.env.DATABASE_URL!);'],
  ]) assert.deepEqual(sequelize(construct), ['Pets'], construct.join(' '));
  // 재검토 3차 M6: `: string` 변수도 `any` 값을 다시 대입하면 옵션 객체일 수 있다(실제 Sequelize 6: `Pet`). 예전에는 표기만 보고
  // 연결 URI로 읽어 기본 복수형 `Pets`를 냈다.
  for (const construct of [
    ["let uri: string = process.env.DATABASE_URL ?? 'sqlite::memory:';", `const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'uri = opts;', 'const sequelize = new Sequelize(uri);'],
    ["let uri: string = 'sqlite::memory:';", 'declare function load(): any;', 'uri = load();', 'const sequelize = new Sequelize(uri);'],
    ["let uri: string = 'sqlite::memory:';", `[uri] = [${frozen} as any];`, 'const sequelize = new Sequelize(uri);'],
    [`function connect(uri: string) { uri = ${frozen} as any; return new Sequelize(uri); }`, "const sequelize = connect('sqlite::memory:');"],
  ]) assert.deepEqual(sequelize(construct), ['sequelize model Pet dyn'], construct.join(' '));
  // 재검토 4차 M6: 초기값이 `any` 옵션 객체면 다시 대입한 값이 문자열이어도(또는 그 대입이 실행되지 않아도) 옵션 객체일 수 있다.
  // 실제 Sequelize 6: `Pet`. 다시 대입한 값만 확인해 `Pets`를 냈다.
  for (const construct of [
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'let uri: string = opts;', "if (false) uri = 'postgres://localhost';", 'const sequelize = new Sequelize(uri);'],
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'const uri: string = opts;', 'const sequelize = new Sequelize(uri);'],
    ['declare function load(): any;', 'const uri: string = load();', 'const sequelize = new Sequelize(uri);'],
    [`const uri: string = ${frozen} as any;`, 'const sequelize = new Sequelize(uri);'],
    [`const opts: any = ${frozen};`, 'const first: string = opts;', 'const uri: string = first;', 'const sequelize = new Sequelize(uri);'],
    [`function connect(uri: string = ${frozen} as any) { return new Sequelize(uri); }`, 'const sequelize = connect();'],
  ]) {
    // 옵션 객체를 끝까지 읽으면 실제 이름 `Pet`이고, 읽지 못하면 모름이다. 어느 쪽이든 기본 복수형 `Pets`는 아니다.
    const lines = sequelize(construct);
    assert.equal(lines.length === 1 && (lines[0] === 'Pet' || lines[0] === 'sequelize model Pet dyn'), true, `${construct.join(' ')} → ${lines.join()}`);
  }
  // 재검토 5차 M6: `as string`·`<string>`·`satisfies`·괄호는 값을 바꾸지 않는다. 단언 안의 값이 옵션 객체면 옵션 객체다
  // (실제 Sequelize 6: `Pet`). 예전에는 `opts as string`의 표기만 보고 연결 URI로 읽어 `Pets`를 냈다.
  for (const construct of [
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'let uri: string = opts as string;', "if (false) uri = 'postgres://localhost';", 'const sequelize = new Sequelize(uri);'],
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'const uri: string = <string>opts;', 'const sequelize = new Sequelize(uri);'],
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'const uri: string = ((opts) as string);', 'const sequelize = new Sequelize(uri);'],
    [`const opts: any = { dialect: 'postgres', define: { freezeTableName: true } };`, 'const sequelize = new Sequelize(opts as string);'],
    [`const sequelize = new Sequelize(${frozen} as unknown as string);`],
    [`const opts: any = ${frozen};`, "const uri: string = (process.env.LIVE ? opts : 'sqlite::memory:') as string;", 'const sequelize = new Sequelize(uri);'],
    [`let opts: any = 'sqlite::memory:';`, `opts = ${frozen};`, 'const uri: string = opts as string;', 'const sequelize = new Sequelize(uri);'],
  ]) {
    const lines = sequelize(construct);
    assert.equal(lines.length === 1 && (lines[0] === 'Pet' || lines[0] === 'sequelize model Pet dyn'), true, `${construct.join(' ')} → ${lines.join()}`);
  }
  // 재검토 6차 M6: 단언 아래의 속성 접근도 그 속성의 값을 따라간다(실제 Sequelize 6.37.7: `Pet`). 예전에는 속성 접근을 보이지
  // 않는 값으로 넘겨 `cfg.db as string`의 옵션 객체를 연결 URI로 읽고 `Pets`를 냈다.
  for (const construct of [
    [`const cfg: any = { db: true ? ${frozen} : undefined };`, 'const uri = cfg.db as string;', 'const sequelize = new Sequelize(uri);'],
    [`const cfg: any = { db: ${frozen} };`, "const sequelize = new Sequelize(cfg['db'] as string);"],
    [`const cfg: any = { nested: { db: ${frozen} } };`, 'const uri: string = cfg.nested.db as string;', 'const sequelize = new Sequelize(uri);'],
    [`const cfg = { db: false ? 'sqlite::memory:' : ${frozen} };`, 'const sequelize = new Sequelize(cfg.db as unknown as string);'],
    // 값이 보이지 않는 `any` 객체의 속성과, 선언 뒤에 바뀐 객체의 속성은 무엇이든 담을 수 있다.
    ['declare const cfg: any;', 'const sequelize = new Sequelize(cfg.db as string);'],
    ["const cfg: any = { db: 'sqlite::memory:' };", `cfg.db = ${frozen};`, 'const sequelize = new Sequelize(cfg.db as string);'],
  ]) {
    const lines = sequelize(construct);
    assert.equal(lines.length === 1 && (lines[0] === 'Pet' || lines[0] === 'sequelize model Pet dyn'), true, `${construct.join(' ')} → ${lines.join()}`);
  }
  // 단언 안의 값이 옵션 객체로 보이지 않으면(환경 변수, 문자열 변수) 그대로 연결 URI다.
  for (const construct of [
    ["const cfg: any = { db: 'sqlite::memory:' };", 'const sequelize = new Sequelize(cfg.db as string);'],
    ["const cfg = { db: { url: process.env.DATABASE_URL } };", 'const sequelize = new Sequelize(cfg.db.url as string);'],
    ['declare const cfg: { db: string };', 'const sequelize = new Sequelize(cfg.db as string);'],
    ['const sequelize = new Sequelize(process.env.DATABASE_URL as string);'],
    ['const raw = process.env.DATABASE_URL;', 'const uri: string = raw as string;', 'const sequelize = new Sequelize(uri);'],
    ["const raw: unknown = 'sqlite::memory:';", 'const sequelize = new Sequelize(<string>raw);'],
  ]) assert.deepEqual(sequelize(construct), ['Pets'], construct.join(' '));
  // 초기값이 문자열로 보이는 `: string` 변수와 초기값 없는 `: string` 선언은 그대로 연결 URI다.
  assert.deepEqual(sequelize(["const uri: string = process.env.DATABASE_URL ?? 'sqlite::memory:';", 'const sequelize = new Sequelize(uri);']), ['Pets']);
  assert.deepEqual(sequelize(['declare const uri: string;', 'const sequelize = new Sequelize(uri);']), ['Pets']);
  // 문자열로 보이는 값만 다시 대입한 `: string` 변수는 그대로 연결 URI다.
  assert.deepEqual(sequelize(["let uri: string = 'sqlite::memory:';", 'uri = process.env.DATABASE_URL as string;', 'const sequelize = new Sequelize(uri);']), ['Pets']);
  assert.deepEqual(sequelize(["let uri: string = 'postgres://localhost';", "uri = uri + '/app';", 'const sequelize = new Sequelize(uri);']), ['Pets']);
  // 다시 쓰는 변수와 타입을 모르는 변수는 옵션 객체일 수 있어 그대로 모름이다.
  assert.deepEqual(sequelize(['let uri: any = process.env.DATABASE_URL as string;', `uri = ${frozen};`, 'const sequelize = new Sequelize(uri);']), ['sequelize model Pet dyn']);
  assert.deepEqual(sequelize(['declare function load(): any;', 'const uri = load();', 'const sequelize = new Sequelize(uri);']), ['sequelize model Pet dyn']);
});

test('import x = require()만 쓰는 프로젝트도 ORM 단계를 연다', () => {
  // 예전에는 다른 지원 패키지 import가 하나도 없으면 ORM 단계를 건너뛰어 사실도 limitation도 없었다.
  const files = { 'src/a.ts': "import core = require('drizzle-orm/sqlite-core');\nexport const b = core.sqliteTable('b_rows', { id: core.integer() });\n" };
  const expected = ['src/a.ts:2:35 b_rows @src/a.ts#model:b', 'src/a.ts:2:47 b_rows.id @src/a.ts#model:b.id'];
  assert.deepEqual(ormLines(files), expected);
  // 무관한 지원 패키지 import를 더해도 결과가 같다.
  assert.deepEqual(ormLines({ ...files, 'src/other.ts': "import { Pool } from 'pg';\nexport const pool = new Pool();\n" }), expected);
});

test('문자열 모델 이름의 제어 문자는 선언 심볼에서 이스케이프해 교환 계약이 받는 usr를 만든다', () => {
  // 예전에는 `define('Us\ner', …)`의 줄바꿈이 `#model:` usr에 그대로 들어가 소비자가 문서 전체를 거부했다.
  const result = extractProject({
    'src/a.ts': [
      "import { Sequelize, DataTypes } from 'sequelize';",
      "const sequelize = new Sequelize('sqlite::memory:');",
      "export const User = sequelize.define('Us\\ner', { plain: DataTypes.STRING }, { tableName: 'users', timestamps: false });",
      '',
    ].join('\n'),
  });
  const usrs = usrLines(result).map((line) => line.slice(line.indexOf('@') + 1));
  assert.deepEqual(usrs, ['src/a.ts#model:Us\\u000aer', 'src/a.ts#model:Us\\u000aer.id', 'src/a.ts#model:Us\\u000aer.plain']);
  for (const usr of usrs) assert.equal(isSafeIdentifier(usr), true, usr);
});

test('Drizzle: 조건 아래 var 초기값과 펼침으로 넘겨 바꾼 옵션의 이름은 확정하지 않는다', () => {
  // 재검토 3차 H2: `if (false) { var name = 'old'; }` 뒤의 `pgTable(name, …)`과 `update([...[opts]])` 뒤의 `pgTable(opts.name, …)`은
  // 실제 이름이 `old`가 아닌데 `old`를 냈다.
  const lines = names({
    'src/a.js': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "if (false) { var name = 'old'; }",
      'export const t1 = pgTable(name, { id: text() });',
      'export const t2 = pgTable(late, { id: text() });',
      "var late = 'old';",
      "const opts = { name: 'old' };",
      "function update([o]) { o.name = 'live'; }",
      'update([...[opts]]);',
      'export const t3 = pgTable(opts.name, { id: text() });',
      // 최상위에서 읽기보다 앞에 있는 var는 그대로 읽는다.
      "var ok = 'ok_t';",
      'export const t4 = pgTable(ok, { id: text() });',
      // 조건 없이 실행되는 블록과 정적으로 참인 if의 var도 읽기보다 앞이면 그대로 읽는다(재검토 4차 H2).
      "{ var plain = 'plain_t'; }",
      'export const t5 = pgTable(plain, { id: text() });',
      "if (true) { var truthy = 'truthy_t'; }",
      'export const t6 = pgTable(truthy, { id: text() });',
      "out: { if (process.env.X) break out; var left = 'old'; }",
      'export const t7 = pgTable(left, { id: text() });',
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['ok_t', 'ok_t.id', 'plain_t', 'plain_t.id', 'truthy_t', 'truthy_t.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 4);
});

test('이름공간 import·기본 내보내기를 거친 nullish일 수 있는 값의 대체값으로 이름을 확정하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 3차 H8): `names.ts`의 `export const table = false ? 'old' : null`을 `import * as names`로 읽은
  // `pgTable(names.table ?? 'live', …)`는 `live`다. 예전에는 이름공간을 거치면 nullish 갈래를 잊어 `old`를 냈다.
  const lines = names({
    'src/names.ts': [
      "export const table = false ? 'old' : null;",
      "export const plain = 'plain_t';",
      "const inner = false ? 'old' : null;",
      'export { inner as renamed };',
      "export default false ? 'old' : null;",
      '',
    ].join('\n'),
    'src/re.ts': "export * from './names';\nexport * as deep from './names';\n",
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "import * as names from './names';",
      "import fallback from './names';",
      "import * as re from './re';",
      "export const t1 = pgTable(names.table ?? 'live', { id: text() });",
      "export const t2 = pgTable(names['table'] ?? 'live', { id: text() });",
      "export const t3 = pgTable(names.renamed || 'live', { id: text() });",
      "export const t4 = pgTable(fallback ?? 'live', { id: text() });",
      "export const t5 = pgTable(names.default ?? 'live', { id: text() });",
      "export const t6 = pgTable(re.table ?? 'live', { id: text() });",
      "export const t7 = pgTable(re.deep.table ?? 'live', { id: text() });",
      "export const t8 = pgTable(names.missing ?? 'live', { id: text() });",
      // nullish일 수 없는 내보낸 값은 이름공간을 거쳐도 그대로 읽는다.
      "export const t9 = pgTable(names.plain ?? 'unused', { id: text() });",
      "export const t10 = pgTable(re.plain ?? 'unused', { id: text() });",
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['plain_t', 'plain_t.id', 'plain_t', 'plain_t.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 8);
});

test('satisfies·타입 단언·괄호로 감싼 nullish일 수 있는 값의 대체값으로 이름을 확정하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 4차 H8): `export const table = (false ? 'old' : null) satisfies string | null`을 읽은
  // `pgTable(names.table ?? 'live', …)`는 `live`다. `satisfies`를 벗기지 않아 nullish 갈래를 잊고 `old`를 냈다.
  const lines = names({
    'src/names.ts': [
      "export const table = (false ? 'old' : null) satisfies string | null;",
      "export const asserted = (false ? 'old' : null) as string | null;",
      "export const angled = <string | null>(false ? 'old' : null);",
      "export const forced = (false ? 'old' : null)!;",
      "export const nested = ((false ? 'old' : (null as any)) satisfies unknown) as string;",
      "export const voided = false ? 'old' : void 0;",
      "export const plain = ('plain_t' satisfies string) as string;",
      '',
    ].join('\n'),
    'src/a.ts': [
      "import { pgTable, text } from 'drizzle-orm/pg-core';",
      "import * as names from './names';",
      "const local = (false ? 'old' : undefined) satisfies string | undefined;",
      "const holder = { name: (false ? 'old' : null) satisfies string | null };",
      "export const t1 = pgTable(names.table ?? 'live', { id: text() });",
      "export const t2 = pgTable(names.asserted ?? 'live', { id: text() });",
      "export const t3 = pgTable(names.angled ?? 'live', { id: text() });",
      "export const t4 = pgTable(names.forced ?? 'live', { id: text() });",
      "export const t5 = pgTable(names.nested || 'live', { id: text() });",
      "export const t6 = pgTable(names.voided ?? 'live', { id: text() });",
      "export const t7 = pgTable(local ?? 'live', { id: text() });",
      "export const t8 = pgTable(holder.name ?? 'live', { id: text() });",
      "export const t9 = pgTable((names.table satisfies string | null) ?? 'live', { id: text() });",
      "export const t10 = pgTable(((null satisfies null) as any) ?? 'direct_t', { id: text() });",
      // nullish일 수 없는 값은 껍질을 거쳐도 그대로 읽는다.
      "export const t11 = pgTable(names.plain ?? 'unused', { id: text() });",
      '',
    ].join('\n'),
  });
  assert.deepEqual(lines.filter((line) => !line.endsWith(' dyn')), ['direct_t', 'direct_t.id', 'plain_t', 'plain_t.id']);
  assert.equal(lines.filter((line) => line.endsWith(' dyn')).length, 9);
});

test('Drizzle: 초기값보다 먼저 불리는 함수가 읽는 var와 갈래로 고른 schema는 export 이름으로 대신하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 5차 H9): `const db = make(); { var extra = { row }; } function make() { return drizzle(client,
  // { schema: { row: actual, ...extra } }); }`에서 `make()`는 `extra`가 undefined일 때 불려 `db.query.row`는 `live`다. 예전에는
  // 다른 함수 안의 읽기를 늘 초기값 뒤로 보고 `decoy`를 냈다.
  const schema = "import { pgTable, text } from 'drizzle-orm/pg-core';\nexport const row = pgTable('decoy', { id: text() });\nexport const actual = pgTable('live', { id: text() });\n";
  const usage = (setup: readonly string[]): string[] => {
    const result = extractProject({
      'src/schema.ts': schema,
      'src/db.ts': ["import { drizzle } from 'drizzle-orm/node-postgres';", "import { actual, row } from './schema';", 'declare const client: any;', ...setup, 'export async function run() { return db.query.row.findMany(); }', ''].join('\n'),
    });
    const lines = usrLines(result).filter((line) => line.startsWith('src/db.ts')).map((line) => line.slice(line.indexOf(' ') + 1));
    return [...lines, ...result.limitations.filter((line) => line.includes('drizzle() options or their schema could not be read')).map(() => 'unread')];
  };
  const unread = ['db.query.row dyn @src/db.ts#run', 'unread'];
  const make = 'function make() { return drizzle(client, { schema: { row: actual, ...extra } }); }';
  assert.deepEqual(usage(['const db = make();', '{ var extra = { row }; }', make]), unread);
  assert.deepEqual(usage(['const db = make();', 'var extra = { row };', make]), unread);
  assert.deepEqual(usage(['function boot() { return make(); }', 'const db = boot();', 'var extra = { row };', make]), unread);
  // 초기값을 거친 뒤에만 불리는 함수는 그 값을 읽는다: 전개가 `row`를 `decoy`로 덮는다(과잉 보수 방지).
  assert.deepEqual(usage(['{ var extra = { row }; }', 'const db = make();', make]), ['decoy @src/db.ts#run']);
  assert.deepEqual(usage(['const build = () => drizzle(client, { schema: { row: actual, ...extra } });', 'var extra = { row };', 'const db = build();']), ['decoy @src/db.ts#run']);

  // `schema: schema ?? { row: actual }`처럼 갈래로 고른 schema·옵션은 어느 객체인지 모른다. 예전에는 읽지 못한 식을 "schema 없음"으로
  // 보고 export 이름 `row`(`decoy`)로 대신했다.
  for (const setup of [
    ['declare const schema: any;', 'const db = drizzle(client, { schema: schema ?? { row: actual } });'],
    ['declare const flag: boolean;', 'const db = drizzle(client, { schema: flag ? { row } : { row: actual } });'],
    ['declare const maybe: any;', 'const picked = maybe || { row: actual };', 'const db = drizzle(client, { schema: picked });'],
    ['declare const maybe: any;', 'const db = drizzle(client, maybe ?? { schema: { row: actual } });'],
    ['declare const flag: boolean;', 'function build() { if (flag) return { row }; return { row: actual }; }', 'const db = drizzle(client, { schema: build() });'],
  ]) assert.deepEqual(usage(setup), unread, setup.join(' '));
  // 재검토 6차 H9(실제 Drizzle 0.44.0: `from "live"`): 조건식이 미상이 된 것을 속성 읽기·단일 옵션 호출까지 전한다. 예전에는
  // `opts.schema`와 `drizzle(opts!)`가 "schema 없음"으로 읽혀 export 이름 `row`(`decoy`)로 확정됐다.
  for (const setup of [
    ['const opts = { schema: true ? { row: actual } : undefined };', 'const db = drizzle(client, { schema: opts.schema });'],
    ['const opts = true ? { client, schema: { row: actual } } : undefined;', 'const db = drizzle(opts!);'],
    ['declare const flag: boolean;', 'const opts = { schema: flag ? { row: actual } : undefined };', 'const picked = opts.schema;', 'const db = drizzle(client, { schema: picked });'],
    ['declare const flag: boolean;', "const opts = { nested: { schema: flag ? { row: actual } : { row } } };", "const db = drizzle(client, { schema: opts.nested['schema'] });"],
    ['declare const flag: boolean;', 'const base = flag ? { client, schema: { row: actual } } : undefined;', 'const opts = base;', 'const db = drizzle(opts as any);'],
    ['declare const flag: boolean;', 'const opts = (flag && { client, schema: { row: actual } }) || undefined;', 'const db = drizzle(opts!);'],
    ['declare const flag: boolean;', 'const opts = flag ? { schema: { row: actual } } : undefined;', 'const db = drizzle(client, { schema: opts!.schema });'],
  ]) assert.deepEqual(usage(setup), unread, setup.join(' '));
  // 출처가 보이지 않는 값 하나(본문 없는 선언의 결과)와 옵션이 아닌 단일 인자는 예전처럼 export 이름으로 찾는다.
  for (const setup of [
    ['declare function load(): any;', 'const opts = { schema: load() };', 'const db = drizzle(client, { schema: opts.schema });'],
    ['declare const flag: boolean;', 'declare const other: any;', 'const target = flag ? client : other;', 'const db = drizzle(target);'],
    ['const db = drizzle(client);'],
  ]) assert.deepEqual(usage(setup), ['decoy @src/db.ts#run'], setup.join(' '));
  // 한 객체로 정해지는 schema는 그대로 읽는다.
  for (const setup of [
    ['const opts = { schema: { row: actual } };', 'const db = drizzle(client, { schema: opts.schema });'],
    ['const opts = { client, schema: { row: actual } };', 'const db = drizzle(opts);'],
    ['const db = drizzle(client, { schema: { row: actual } });'],
    ['const db = drizzle(client, { schema: null ?? { row: actual } });'],
    ['function build() { return { row: actual }; }', 'const db = drizzle(client, { schema: build() });'],
  ]) assert.deepEqual(usage(setup), ['live @src/db.ts#run'], setup.join(' '));
});

test('선택적 사슬을 거친 값의 대체값과 nullish일 수 있는 열 이름 인자로 이름을 확정하지 않는다', () => {
  // 실제 Drizzle 0.44.0(재검토 5차 H8): `cfg?.names.table ?? 'live'`는 `cfg`가 없으면 사슬 전체가 undefined라 `live`다. 예전에는
  // 사슬의 끝(`.table`)만 보고 nullish일 수 없다고 판단해 `old`를 냈다. `text(false ? 'old' : void 0)`의 열 이름은 키 `live`다.
  const table = (lines: readonly string[]): string[] => names({ 'src/a.ts': ["import { pgTable, text } from 'drizzle-orm/pg-core';", ...lines, ''].join('\n') });
  for (const lines of [
    ["declare const cfg: { names: { table: string } } | undefined;", "export const t = pgTable(cfg?.names.table ?? 'live', { id: text() });"],
    ["const cfg: { names?: { table: string } } = { names: { table: 'old' } };", "export const t = pgTable(cfg.names?.table ?? 'live', { id: text() });"],
    ["const cfg = { names: { table: 'old' } } as { names: { table: string } } | undefined;", "export const t = pgTable(cfg?.names.table || 'live', { id: text() });"],
    ["declare function load(): { table: string } | undefined;", "export const t = pgTable(load()?.table ?? 'live', { id: text() });"],
  ]) {
    const found = table(lines);
    assert.equal(found.length === 1 && found[0]!.endsWith(' dyn'), true, `${lines.join(' ')} → ${found.join()}`);
  }
  // 선택적 사슬이 없는 접근은 그대로 읽는다.
  assert.deepEqual(table(["const cfg = { names: { table: 'old' } };", "export const t = pgTable(cfg.names.table ?? 'live', { id: text() });"]), ['old', 'old.id']);
  // 열 이름 인자가 nullish일 수 있으면 그 문자열로도, 키로도 확정하지 않는다(테이블은 남는다).
  assert.deepEqual(table(["export const t = pgTable('t', { live: text(false ? 'old' : void 0) });"]), ['t']);
  assert.deepEqual(table(['declare const flag: boolean;', "export const t = pgTable('t', { live: text(flag ? 'old' : undefined), kept: text() });"]), ['t', 't.kept']);
  // nullish가 확실한 인자는 키가 열 이름이고, 문자열 인자는 그 문자열이다.
  assert.deepEqual(table(["export const t = pgTable('t', { id: text(undefined), other: text(void 0), named: text('col') });"]), ['t', 't.id', 't.other', 't.col']);
  // 재검토 6차 H8: `undefined`는 지역 변수로 가릴 수 있다(실제 Drizzle 0.44.0의 열은 `id`). 예전에는 이름만 보고 값 없음으로
  // 읽어 키 `logical`을 열 이름으로 확정했다. 가려진 파일에서는 보통 변수처럼 따라간다.
  assert.deepEqual(table(["function make() { const undefined = 'id'; return pgTable('t', { logical: text(undefined) }); }", 'export const t = make();']), ['t', 't.id']);
  assert.deepEqual(table(["function make(undefined: string) { return pgTable('t', { logical: text(undefined), kept: text() }); }", "export const t = make('id');"]), ['t', 't.kept']);
  assert.deepEqual(table(["function make() { const undefined = 'old'; return pgTable(undefined ?? 'live', { id: text() }); }", 'export const t = make();']), ['old', 'old.id']);
  // 속성 이름으로만 쓴 `undefined`는 값을 가리지 않는다.
  assert.deepEqual(table(["const bag = { undefined: 'x' };", "export const t = pgTable('t', { id: text(undefined), tag: text(bag.undefined) });"]), ['t', 't.id', 't.x']);
  // TypeORM·Sequelize의 이름 인자도 같은 값 읽기를 쓴다: nullish 갈래가 있는 이름은 확정하지 않는다.
  const entity = extractProject({ 'src/a.ts': [typeormImport, 'declare const flag: boolean;', "@Entity(flag ? 'old' : undefined) export class Row { @PrimaryColumn() id!: number; }", ''].join('\n') });
  assert.ok(usrLines(entity).every((line) => !line.includes(' old')), usrLines(entity).join());
});
