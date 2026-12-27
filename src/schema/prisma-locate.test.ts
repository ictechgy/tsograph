import assert from 'node:assert/strict';
import { constants, mkdirSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

import { extractPersistenceFacts, type ExtractionResult } from './extract.ts';
import { extractProject, factLines, prismaBase, withProject } from './testing.test.ts';

/** 모델 하나짜리 스키마다. */
const oneModel = (name: string): string => `model ${name} {\n  id Int @id\n}\n`;

/** Prisma 버전만 고정한 package.json·잠금 파일이다. */
const versionFiles = (version: string): Record<string, string> => ({
  'package.json': JSON.stringify({ dependencies: { prisma: version } }),
  'package-lock.json': JSON.stringify({ packages: { 'node_modules/prisma': { version } } }),
});

/** 프로젝트 밖에만 있는 모델이다. 사실에 이 이름이 나오면 링크를 따라간 것이다. */
const outsideModel = 'model OutsideSecret {\n  id Int @id\n  apiKey String\n}\n';

/** 프로젝트 밖에만 있는 TypedSQL 파일 내용이다. */
const outsideSql = 'SELECT * FROM outside_secret_table\n';

/** TypedSQL을 켠 저장소 안 스키마다. */
const typedSqlSchema = `generator client {\n  provider = "prisma-client-js"\n  previewFeatures = ["typedSql"]\n}\n${oneModel('InRepo')}`;

/** 링크를 따라가지 않았을 때 하나만 남는 skipped-symlinks 문장이다. */
const oneSkippedSymlink = 'skipped-symlinks: 1 symbolic link(s) were not followed';

/**
 * 임시 디렉터리에 프로젝트 루트 `app/`과 형제인 프로젝트 밖 `outside/`를 만들고, 링크를 건 뒤 `app/`을 추출한다.
 *
 * @param files 임시 디렉터리 기준 경로 → 내용(`app/` 쪽에는 Prisma 7.8.0 버전 파일이 더해진다)
 * @param links 임시 디렉터리 기준 링크 경로 → 대상 경로
 * @returns `app/`의 추출 결과
 */
function extractLinkedApp(files: Record<string, string>, links: Record<string, string>): ExtractionResult {
  const versions = Object.entries(versionFiles('7.8.0')).map(([path, text]) => [`app/${path}`, text]);
  return withProject({ ...Object.fromEntries(versions), ...files }, (root) => {
    for (const [link, target] of Object.entries(links)) {
      mkdirSync(dirname(join(root, link)), { recursive: true });
      symlinkSync(join(root, target), join(root, link));
    }
    return extractPersistenceFacts(join(root, 'app'));
  });
}

/**
 * 프로젝트 밖 이름이 든 사실 채널만 뽑는다.
 *
 * @param result 추출 결과
 * @returns 채널 목록(링크를 따라가지 않았으면 비어 있다)
 */
function outsideChannels(result: ExtractionResult): string[] {
  return result.facts.map((fact) => fact.channel).filter((channel) => /outside/iu.test(channel));
}

/**
 * skipped-symlinks limitation만 뽑는다.
 *
 * @param result 추출 결과
 * @returns limitation 목록
 */
function symlinkLines(result: ExtractionResult): string[] {
  return result.limitations.filter((line) => line.startsWith('skipped-symlinks:'));
}

/**
 * 추출 결과의 스키마 관계 채널만 뽑는다.
 *
 * @param files 프로젝트 파일
 * @returns `path channel` 목록
 */
function schemaChannels(files: Record<string, string>): string[] {
  return extractProject(files).facts
    .filter((fact) => fact.method === undefined && fact.location.path.endsWith('.prisma'))
    .map((fact) => `${fact.location.path} ${fact.channel}`);
}

test('설정의 schema 폴더는 하위 폴더까지 .prisma 파일을 모두 읽는다', () => {
  assert.deepEqual(schemaChannels({
    ...versionFiles('7.8.0'),
    'prisma.config.ts': "export default { schema: 'db' };\n",
    'db/main.prisma': 'datasource db {\n  provider = "postgresql"\n}\n',
    'db/models/a.prisma': oneModel('Alpha'),
    'db/models/deep/b.prisma': oneModel('Beta'),
    'db/models/notes.txt': 'model Ignored {}',
  }), ['db/models/a.prisma Alpha', 'db/models/deep/b.prisma Beta']);
});

test('설정이 없으면 schema.prisma를 prisma/schema.prisma보다 먼저 한 파일만 읽는다', () => {
  assert.deepEqual(schemaChannels({
    ...versionFiles('7.8.0'),
    'schema.prisma': oneModel('RootModel'),
    'prisma/schema.prisma': oneModel('NestedModel'),
    'prisma/other.prisma': oneModel('Other'),
  }), ['schema.prisma RootModel']);
});

test('.config/prisma.ts와 schema 없는 설정은 기본 위치로 간다', () => {
  assert.deepEqual(schemaChannels({
    ...versionFiles('7.8.0'),
    '.config/prisma.ts': "export default { migrations: { path: 'x' } };\n",
    'prisma/schema.prisma': oneModel('Nested'),
  }), ['prisma/schema.prisma Nested']);
});

test('package.json prisma.schema는 6.x 이하에서만 쓴다', () => {
  const files = (version: string): Record<string, string> => ({
    'package.json': JSON.stringify({ dependencies: { prisma: version }, prisma: { schema: 'db/app.prisma' } }),
    'db/app.prisma': oneModel('Legacy'),
    'prisma/schema.prisma': oneModel('Default'),
  });
  assert.deepEqual(schemaChannels(files('6.5.0')), ['db/app.prisma Legacy']);
  assert.deepEqual(schemaChannels(files('7.8.0')), ['prisma/schema.prisma Default']);
});

test('모노레포 패키지의 스키마도 찾고 조인 루트 기준 경로로 낸다', () => {
  assert.deepEqual(schemaChannels({
    'packages/api/package.json': JSON.stringify({ devDependencies: { prisma: '7.8.0' } }),
    'packages/api/prisma/schema.prisma': oneModel('ApiModel'),
    'packages/web/package.json': JSON.stringify({ dependencies: { react: '19' } }),
    'packages/web/prisma/schema.prisma': oneModel('NotPrisma'),
  }), ['packages/api/prisma/schema.prisma ~ApiModel'.replace('~', '')]);
});

test('읽지 못한 설정·없는 경로·의존만 있는 프로젝트는 limitation으로 알린다', () => {
  const unresolved = extractProject({ ...versionFiles('7.8.0'), 'prisma.config.ts': "export default { schema: process.env.SCHEMA };\n" });
  assert.ok(unresolved.limitations.some((line) => line.startsWith('unresolved-prisma-config: 1 ')));
  assert.ok(!unresolved.limitations.some((line) => line.startsWith('prisma-schema-not-found')));
  const missing = extractProject({ ...versionFiles('7.8.0'), 'prisma.config.ts': "export default { schema: 'nowhere' };\n" });
  assert.ok(missing.limitations.some((line) => line.startsWith('missing-prisma-schemas: 1 ')));
  const emptyFolder = extractProject({ ...versionFiles('7.8.0'), 'prisma.config.ts': "export default { schema: 'db' };\n", 'db/readme.md': '' });
  assert.ok(emptyFolder.limitations.some((line) => line.startsWith('missing-prisma-schemas: 1 ')));
  const none = extractProject(versionFiles('7.8.0'));
  assert.ok(none.limitations.some((line) => line.startsWith('prisma-schema-not-found: ')));
  assert.deepEqual(extractProject({ 'package.json': '{broken' }).limitations, []);
});

test('프로젝트 밖 스키마와 스키마 폴더의 심볼릭 링크는 읽지 않고 센다', () => {
  withProject({ 'outside/schema.prisma': oneModel('Outside'), 'app/package.json': JSON.stringify({ dependencies: { prisma: '7.8.0' } }) }, (root) => {
    mkdirSync(join(root, 'app', 'db'));
    symlinkSync(join(root, 'outside', 'schema.prisma'), join(root, 'app', 'db', 'linked.prisma'));
    const inFolder = extractPersistenceFacts(join(root, 'app'));
    assert.deepEqual(inFolder.facts, []);
    assert.ok(inFolder.limitations.some((line) => line.startsWith('skipped-symlinks: 1 ')));
  });
  withProject({ 'outside/schema.prisma': oneModel('Outside'), 'app/prisma.config.ts': "export default { schema: '../outside/schema.prisma' };\n" }, (root) => {
    const outside = extractPersistenceFacts(join(root, 'app'));
    assert.deepEqual(outside.facts, []);
    assert.ok(outside.limitations.some((line) => line.startsWith('schema-outside-project: 1 ')));
  });
});

test('중간 디렉터리 링크를 거친 Prisma 설정·스키마·TypedSQL은 읽지 않고 한 번만 센다', {
  skip: process.platform === 'win32',
}, () => {
  const outside = {
    'outside/prisma/schema.prisma': outsideModel,
    'outside/prisma/sql/leak.sql': outsideSql,
    'outside/sql/leak.sql': outsideSql,
    'outside/notes.txt': outsideModel,
    'outside/config/prisma.ts': "export default { schema: 'schema.prisma' };\n",
    'outside/config/schema.prisma': outsideModel,
  };
  const typedSqlConfig = "export default { schema: 'prisma/schema.prisma', typedSql: { path: 'queries/sql' } };\n";
  const cases: [string, Record<string, string>, Record<string, string>, boolean][] = [
    ['기본 위치 prisma/ 링크', {}, { 'app/prisma': 'outside/prisma' }, false],
    ['.config/ 링크의 설정 파일', {}, { 'app/.config': 'outside/config' }, false],
    ['설정 schema 경로의 중간 링크', { 'app/prisma.config.ts': "export default { schema: 'ext/notes.txt' };\n" }, { 'app/ext': 'outside' }, false],
    ['설정 schema 폴더 링크', { 'app/prisma.config.ts': "export default { schema: 'db' };\n" }, { 'app/db': 'outside/prisma' }, false],
    ['TypedSQL 기본 디렉터리 링크', { 'app/prisma/schema.prisma': typedSqlSchema }, { 'app/prisma/sql': 'outside/sql' }, true],
    ['설정 typedSql.path의 중간 링크', { 'app/prisma.config.ts': typedSqlConfig, 'app/prisma/schema.prisma': typedSqlSchema }, { 'app/queries': 'outside' }, true],
  ];
  for (const [name, files, links, hasRepoSchema] of cases) {
    const result = extractLinkedApp({ ...outside, ...files }, links);
    assert.deepEqual(outsideChannels(result), [], name);
    assert.deepEqual(symlinkLines(result), [oneSkippedSymlink], name);
    assert.ok(!result.limitations.some((line) => line.startsWith('missing-prisma-schemas:')), name);
    assert.equal(result.facts.some((fact) => fact.channel === 'InRepo'), hasRepoSchema, name);
  }
});

test('걷기가 들어가지 않는 경로의 링크도 세고 스키마 폴더 안 링크는 걷기와 이중으로 세지 않는다', {
  skip: process.platform === 'win32',
}, () => {
  const hidden = extractLinkedApp({
    'app/prisma.config.ts': "export default { schema: 'prisma/schema.prisma', typedSql: { path: '.db/sql' } };\n",
    'app/prisma/schema.prisma': typedSqlSchema,
    'app/.db/readme.md': '',
    'outside/sql/leak.sql': outsideSql,
  }, { 'app/.db/sql': 'outside/sql' });
  assert.deepEqual(outsideChannels(hidden), []);
  assert.deepEqual(symlinkLines(hidden), [oneSkippedSymlink]);
  const folder = extractLinkedApp({
    'app/prisma.config.ts': "export default { schema: 'db' };\n",
    'app/db/main.prisma': oneModel('InRepo'),
    'outside/schema.prisma': outsideModel,
  }, { 'app/db/linked.prisma': 'outside/schema.prisma' });
  assert.deepEqual(factLines(folder), ['db/main.prisma:1:7 InRepo @InRepo', 'db/main.prisma:2:3 InRepo.id @InRepo.id']);
  assert.deepEqual(symlinkLines(folder), [oneSkippedSymlink]);
});

test('마지막 요소 링크 스키마는 지금처럼 읽기에서 거부해 읽지 못한 파일로 센다', {
  skip: !constants.O_NOFOLLOW,
}, () => {
  const result = extractLinkedApp({ 'outside/schema.prisma': outsideModel }, { 'app/prisma/schema.prisma': 'outside/schema.prisma' });
  assert.deepEqual(outsideChannels(result), []);
  assert.ok(result.limitations.includes('unreadable-sources: 1 file(s) and 0 directory entr(ies) could not be read and were skipped'));
  assert.deepEqual(symlinkLines(result), [oneSkippedSymlink]);
});

test('MongoDB datasource는 사실을 내지 않고 이름 규칙 불확정은 limitation이다', () => {
  const mongo = extractProject({
    ...versionFiles('7.8.0'),
    'prisma/schema.prisma': 'datasource db {\n  provider = "mongodb"\n}\n' + oneModel('Doc'),
    'src/a.ts': "import { PrismaClient } from '@prisma/client';\nnew PrismaClient().doc.findMany();\n",
  });
  assert.deepEqual(mongo.facts, []);
  assert.ok(mongo.limitations.some((line) => line.startsWith('non-relational-stores: the Prisma datasource provider is mongodb')));
  const unknown = extractProject({ 'prisma/schema.prisma': oneModel('Order') + oneModel('item'), 'package.json': '{}' });
  assert.deepEqual(factLines(unknown), [
    'prisma/schema.prisma:1:7 Order dyn @Order',
    'prisma/schema.prisma:4:7 item @item',
    'prisma/schema.prisma:5:3 item.id @item.id',
  ]);
  assert.ok(unknown.limitations.some((line) => line.startsWith('prisma-naming-unverified: no Prisma package version was found in a lockfile or package.json; 1 table name(s)')));
  const family = extractProject({ ...prismaBase, 'pnpm-lock.yaml': "packages:\n  '@prisma/orm-family-sql@8.0.0-rc.5':\n" });
  assert.ok(family.limitations.some((line) => line.startsWith('prisma-8-surface-unscanned: ')));
  assert.ok(factLines(family).includes('prisma/schema.prisma:13:7 Post dyn @Post'));
});

test('TypedSQL 파일은 previewFeatures에 typedSql이 있을 때만 읽는다', () => {
  const schema = (features: string): string => `generator client {\n  provider = "prisma-client-js"\n  previewFeatures = [${features}]\n}\n${oneModel('Report')}`;
  const sql = { 'prisma/sql/topReports.sql': 'SELECT * FROM "Report" r\nJOIN {missing} ON true\n' };
  const on = extractProject({ ...versionFiles('7.8.0'), 'prisma/schema.prisma': schema('"typedSql"'), ...sql });
  assert.deepEqual(factLines(on).filter((line) => line.includes('.sql')), [
    'prisma/sql/topReports.sql:1:1 SELECT * FROM "Report" r JOIN {missing} ON true dyn @prisma/sql/topReports.sql#topReports',
    'prisma/sql/topReports.sql:1:10 Report @prisma/sql/topReports.sql#topReports',
  ]);
  const off = extractProject({ ...versionFiles('7.8.0'), 'prisma/schema.prisma': schema(''), ...sql });
  assert.deepEqual(factLines(off).filter((line) => line.includes('.sql')), []);
  const unresolved = extractProject({
    ...versionFiles('7.8.0'),
    'prisma.config.ts': "export default { schema: 'prisma/schema.prisma', typedSql: { path: dir } };\n",
    'prisma/schema.prisma': schema('"typedSql"'),
    'generator.prisma': '',
  });
  assert.ok(unresolved.limitations.some((line) => line.startsWith('unresolved-typed-sql: 1 ')));
});

test('리터럴이 아닌 generator output은 limitation으로 알린다', () => {
  const result = extractProject({
    ...versionFiles('7.8.0'),
    'prisma/schema.prisma': `generator client {\n  provider = "prisma-client"\n  output = env("OUT")\n}\n${oneModel('Thing')}`,
  });
  assert.ok(result.limitations.some((line) => line.startsWith('unresolved-generator-outputs: 1 ')));
});

test('서로 다른 패키지의 스키마는 provider와 TypedSQL 활성화를 따로 판정한다', () => {
  const generator = (features: string): string => `generator client {\n  provider = "prisma-client-js"\n  previewFeatures = [${features}]\n}\n`;
  const manifest = (version: string): string => JSON.stringify({ dependencies: { prisma: version, '@prisma/client': version } });
  const sqlPackage = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('6.5.0'),
    'packages/sql/prisma/schema.prisma': 'datasource db {\n  provider = "postgresql"\n}\n' + oneModel('Order'),
    'packages/sql/src/a.ts': "import { PrismaClient } from '@prisma/client';\nconst prisma = new PrismaClient();\nexport async function run() { await prisma.order.findMany(); await prisma.doc.findMany(); }\n",
  };
  const alone = extractProject(sqlPackage);
  // 예전에는 MongoDB 패키지 하나를 더하면 SQL 패키지의 `Order`·`id`와 사용 사실이 모두 사라졌다.
  const mixed = extractProject({
    ...sqlPackage,
    'packages/doc/package.json': manifest('6.5.0'),
    'packages/doc/prisma/schema.prisma': 'datasource db {\n  provider = "mongodb"\n}\n' + oneModel('Doc'),
  });
  const orderFacts = (lines: readonly string[]): string[] => lines.filter((line) => line.includes(' Order'));
  assert.equal(orderFacts(factLines(alone)).length, 3);
  assert.deepEqual(orderFacts(factLines(mixed)), orderFacts(factLines(alone)));
  // MongoDB 스키마의 모델·delegate는 사실이 아니다(dynamic으로도 내지 않는다).
  assert.deepEqual(factLines(mixed).filter((line) => /Doc|doc/u.test(line)), []);
  assert.ok(mixed.limitations.includes('non-relational-stores: 1 of 2 Prisma schema(s) use the mongodb datasource provider; their collections are outside the relation join and are not emitted'));
  // TypedSQL: A 패키지만 켜면 A의 sql 폴더만 읽는다. 예전에는 어느 generator든 켜면 B의 `Other`도 사실이 됐다.
  const typed = (aFeatures: string): string[] => factLines(extractProject({
    'package.json': '{}',
    'packages/a/package.json': manifest('7.8.0'),
    'packages/a/prisma/schema.prisma': generator(aFeatures) + oneModel('A'),
    'packages/a/prisma/sql/q.sql': 'SELECT * FROM "Mine"\n',
    'packages/b/package.json': manifest('7.8.0'),
    'packages/b/prisma/schema.prisma': generator('') + oneModel('B'),
    'packages/b/prisma/sql/q.sql': 'SELECT * FROM "Other"\n',
  })).filter((line) => line.includes('.sql'));
  assert.deepEqual(typed('"typedSql"').map((line) => line.split(' ')[1]), ['Mine']);
  assert.deepEqual(typed(''), []);
});

test('두 패키지의 스키마가 같은 모델 이름을 쓰면 파일이 속한 패키지의 스키마로 delegate를 정한다', () => {
  const manifest = (name: string): string => JSON.stringify({ name, dependencies: { prisma: '6.5.0', '@prisma/client': '6.5.0' } });
  const datasource = (provider: string): string => `datasource db {\n  provider = "${provider}"\n}\n`;
  const usage = (specifier: string): string =>
    `import { PrismaClient } from '${specifier}';\nconst prisma = new PrismaClient();\nexport async function run() { await prisma.order.findMany({ select: { id: true } }); }\n`;
  const sqlPackage = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql'),
    'packages/sql/prisma/schema.prisma': datasource('postgresql') + oneModel('Order'),
    'packages/sql/src/a.ts': usage('@prisma/client'),
  };
  const docPackage = {
    'packages/doc/package.json': manifest('@fixture/doc'),
    'packages/doc/prisma/schema.prisma': datasource('mongodb') + oneModel('Order'),
    'packages/doc/src/b.ts': usage('@prisma/client'),
  };
  const usageLines = (files: Record<string, string>): string[] => factLines(extractProject(files)).filter((line) => line.includes('/src/'));
  const alone = usageLines(sqlPackage);
  assert.equal(alone.length, 2);
  assert.ok(alone.every((line) => line.includes(' Order') && !line.includes(' dyn')));
  // 재검토 H11: 예전에는 MongoDB 패키지가 같은 이름의 모델을 가지면 SQL 쪽 `Order`·`Order.id`가 dynamic 하나로 줄었다.
  // MongoDB 패키지의 같은 호출은 SQL 관계가 아니라 사실로 내지 않는다.
  assert.deepEqual(usageLines({ ...sqlPackage, ...docPackage }), alone);
  // 관계형 스키마 둘이 같은 이름을 써도 각 패키지의 테이블로 정한다.
  const second = {
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': `${datasource('postgresql')}model Order {\n  id Int @id\n  @@map("orders2")\n}\n`,
    'packages/pg/src/b.ts': usage('@prisma/client'),
  };
  const both = usageLines({ ...sqlPackage, ...second });
  assert.equal(both.filter((line) => line.includes(' orders2') && line.includes('packages/pg/src/b.ts')).length, 2);
  assert.deepEqual(both.filter((line) => line.includes('packages/sql/src/a.ts')), alone);
  // 다른 패키지의 클라이언트가 건너올 길(상대 import·패키지 이름 import·밖에 둔 generator output·읽지 못한 output)이
  // 있으면 이름만으로 스키마를 정하지 않는다.
  const crossings: Record<string, string>[] = [
    { 'packages/sql/src/c.ts': "export { run } from '../../doc/src/b';\n" },
    { 'packages/sql/src/c.ts': "export { run } from '@fixture/doc/src/b';\n" },
    {
      'packages/doc/prisma/schema.prisma': `${datasource('mongodb')}generator client {\n  provider = "prisma-client"\n  output = "../../../generated/doc"\n}\n${oneModel('Order')}`,
      'packages/sql/src/a.ts': usage('../../../generated/doc/client'),
    },
    { 'packages/doc/prisma/schema.prisma': `${datasource('mongodb')}generator client {\n  provider = "prisma-client"\n  output = env("OUT")\n}\n${oneModel('Order')}` },
  ];
  for (const crossing of crossings) {
    const lines = usageLines({ ...sqlPackage, ...docPackage, ...crossing }).filter((line) => line.includes('packages/sql/src/a.ts'));
    assert.equal(lines.length, 1);
    assert.ok(lines[0]!.includes(' prisma.order dyn'));
  }
});

test('다른 패키지가 클라이언트를 넘겨 부르는 함수는 제 패키지 스키마로 확정하지 않고, 패키지 밖 파일은 가져온 생성 클라이언트의 스키마를 쓴다', () => {
  const manifest = (name: string): string => JSON.stringify({ name, dependencies: { prisma: '6.5.0', '@prisma/client': '6.5.0' } });
  const schema = (provider: string, body: string): string => `datasource db {\n  provider = "${provider}"\n}\ngenerator client {\n  provider = "prisma-client"\n  output = "../generated"\n}\n${body}`;
  const mapped = 'model Order {\n  id Int @id\n  @@map("orders2")\n}\n';
  const list = "import type { PrismaClient } from '../generated/client';\nexport function list(db: PrismaClient) { return db.order.findMany({ select: { id: true } }); }\n";
  const own = "import { PrismaClient } from '../generated/client';\nconst prisma = new PrismaClient();\nexport async function run() { await prisma.order.findMany({ select: { id: true } }); }\n";
  const packages = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql'),
    'packages/sql/prisma/schema.prisma': schema('postgresql', oneModel('Order')),
    'packages/sql/src/list.ts': list,
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': schema('postgresql', mapped),
  };
  const usageLines = (files: Record<string, string>, file: string): string[] => factLines(extractProject(files)).filter((line) => line.includes(file)).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
  // 재검토 2차 H11: pg가 제 클라이언트를 넘기면 `db.order`는 `orders2`다. 예전에는 list.ts가 sql 패키지에 있다는 것만 보고 `Order`를 냈다.
  for (const specifier of ['../../sql/src/list', '@fixture/sql/src/list']) {
    const crossed = { ...packages, 'packages/pg/src/main.ts': `import { PrismaClient } from '../generated/client';\nimport { list } from '${specifier}';\nexport const rows = () => list(new PrismaClient());\n` };
    assert.deepEqual(usageLines(crossed, 'packages/sql/src/list.ts'), ['db.order dyn'], specifier);
  }
  // 재검토 3차 H11: 함수가 패키지 밖 파일(`tools/list.ts`)에 있고 sql 패키지가 다시 내보내기만 해도 같다. 예전에는 패키지 이름으로
  // 쓴 하위 경로 import를 묶음으로 잇지 못해 `tools/list.ts`의 `db.order`를 sql 스키마의 `Order`로 확정했다(pg가 넘기면 `orders2`).
  const outside = "import type { PrismaClient } from '../packages/sql/generated/client';\nexport function list(db: PrismaClient) { return db.order.findMany({ select: { id: true } }); }\n";
  const reexported = { ...packages, 'tools/list.ts': outside, 'packages/sql/src/list.ts': "export { list } from '../../../tools/list';\n" };
  for (const specifier of ['../../sql/src/list', '@fixture/sql/src/list', '@fixture/sql/src/list.ts', '@fixture/sql/lib/unbuilt']) {
    const crossed = { ...reexported, 'packages/pg/src/main.ts': `import { PrismaClient } from '../generated/client';\nimport { list } from '${specifier}';\nexport const rows = () => list(new PrismaClient());\n` };
    assert.deepEqual(usageLines(crossed, 'tools/list.ts'), ['db.order dyn'], specifier);
  }
  // 재검토 4차 H11: 패키지에 `exports`가 있으면 그 표가 진입점을 정한다. `"./list": "./src/list.js"`인데 디렉터리에서 바로 찾아
  // 진입점이 아닌 `sql/list.ts`에 이으면, 실제 진입점이 다시 내보내는 `tools/list.ts`가 pg와 이어지지 않아 `Order`로 확정됐다.
  const exporting = (exports: unknown): Record<string, string> => ({
    ...reexported,
    'packages/sql/package.json': JSON.stringify({ name: '@fixture/sql', dependencies: { prisma: '6.5.0', '@prisma/client': '6.5.0' }, exports }),
    'packages/sql/list.ts': 'export const decoy = 1;\n',
    'packages/pg/src/main.ts': "import { PrismaClient } from '../generated/client';\nimport { list } from '@fixture/sql/list';\nexport const rows = () => list(new PrismaClient());\n",
  });
  for (const exports of [
    { './list': './src/list.js' },
    { './list': './src/list.ts' },
    { './list': { types: './dist/list.d.ts', default: './src/list.js' } },
    { './list': { import: { default: './src/list.js' }, require: './src/list.js' } },
    // 조건마다 다른 파일, 패턴, 빌드 산출물, 없는 키는 진입점을 증명하지 못한다(그 범위 전체를 건너온 것으로 본다).
    { './list': { import: './src/list.js', require: './list.js' } },
    { './*': './src/*.js' },
    { './list': './dist/list.js' },
    { './other': './src/list.js' },
    { './list': null },
    './src/list.js',
  ]) assert.deepEqual(usageLines(exporting(exports), 'tools/list.ts'), ['db.order dyn'], JSON.stringify(exports));
  // `.`의 대상도 표에서 읽는다(문자열 줄임 표기 포함).
  for (const exports of ['./src/list.js', { '.': './src/list.js' }, { default: './src/list.js' }]) {
    const files = { ...exporting(exports), 'packages/pg/src/main.ts': "import { PrismaClient } from '../generated/client';\nimport { list } from '@fixture/sql';\nexport const rows = () => list(new PrismaClient());\n" };
    assert.deepEqual(usageLines(files, 'tools/list.ts'), ['db.order dyn'], JSON.stringify(exports));
  }
  // 건너오는 import가 없으면 `exports`가 있어도 가져온 생성 클라이언트의 스키마를 쓴다.
  assert.deepEqual(usageLines({ ...exporting({ './list': './src/list.js' }), 'packages/pg/src/main.ts': own }, 'tools/list.ts'), ['Order', 'Order.id']);
  // 한 겹 더 다시 내보내도(`index.ts` → `list.ts` → `tools/list.ts`) 이어진다.
  const chained = { ...reexported, 'packages/sql/src/index.ts': "export * from './list';\n", 'packages/pg/src/main.ts': "import { PrismaClient } from '../generated/client';\nimport { list } from '@fixture/sql/src/index';\nexport const rows = () => list(new PrismaClient());\n" };
  assert.deepEqual(usageLines(chained, 'tools/list.ts'), ['db.order dyn']);
  // 건너오는 import가 없으면 패키지 밖 파일도 가져온 생성 클라이언트의 스키마를 쓴다.
  assert.deepEqual(usageLines({ ...reexported, 'packages/pg/src/main.ts': own }, 'tools/list.ts'), ['Order', 'Order.id']);
  // 묶음 밖의 파일은 그대로 제 패키지의 테이블이고, 건너오는 import가 없으면 list.ts도 그렇다.
  const apart = { ...packages, 'packages/pg/src/main.ts': own, 'packages/sql/src/own.ts': own };
  assert.deepEqual(usageLines(apart, 'packages/sql/src/list.ts'), ['Order', 'Order.id']);
  assert.deepEqual(usageLines(apart, 'packages/sql/src/own.ts'), ['Order', 'Order.id']);
  assert.deepEqual(usageLines(apart, 'packages/pg/src/main.ts'), ['orders2', 'orders2.id']);
  // 패키지 밖(루트)의 파일이 한 패키지의 생성 클라이언트를 경로로 가져오면 그 스키마를 쓴다. 예전에는 같은 이름의 MongoDB 모델이
  // 다른 패키지에 있기만 해도 dynamic 하나로 줄었다.
  const rooted = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql'),
    'packages/sql/prisma/schema.prisma': schema('postgresql', oneModel('Order')),
    'packages/doc/package.json': manifest('@fixture/doc'),
    'packages/doc/prisma/schema.prisma': schema('mongodb', oneModel('Order')),
    'tools/report.ts': "import { PrismaClient } from '../packages/sql/generated/client';\nconst prisma = new PrismaClient();\nexport async function run() { await prisma.order.findMany({ select: { id: true } }); }\n",
  };
  assert.deepEqual(usageLines(rooted, 'tools/report.ts'), ['Order', 'Order.id']);
  // 그 파일을 다른 패키지가 불러 제 클라이언트를 넘길 수 있거나, 어느 스키마의 것인지 모르는 기본 위치 클라이언트를 함께 쓰면 정하지 않는다.
  const called = { ...rooted, 'packages/doc/src/main.ts': "import { run } from '../../../tools/report';\nexport const go = run;\n" };
  assert.deepEqual(usageLines(called, 'tools/report.ts'), ['prisma.order dyn']);
  const ambient = { ...rooted, 'tools/report.ts': rooted['tools/report.ts'].replace("export async", "import type { Prisma } from '@prisma/client';\nexport type P = Prisma.JsonValue;\nexport async") };
  assert.deepEqual(usageLines(ambient, 'tools/report.ts'), ['prisma.order dyn']);
});

test('제 스키마를 읽지 못한 패키지의 호출은 다른 패키지의 스키마 이름을 빌리지 않고, typedSql만 바꾼 설정은 스키마를 그대로 읽는다', () => {
  // PR #64 재검토 5차 H10: pg의 설정이 `typedSql`만 바꿨는데 설정 전체를 버려 pg 스키마가 통째로 빠졌고, 스키마가 sql 하나만 남은
  // 것처럼 pg의 `db.order`(실제 `orders2`)가 sql의 `Order`로 확정됐다.
  const manifest = (name: string): string => JSON.stringify({ name, dependencies: { prisma: '6.19.2', '@prisma/client': '6.19.2' } });
  const schema = (body: string): string => `datasource db {\n  provider = "postgresql"\n}\ngenerator client {\n  provider = "prisma-client-js"\n  previewFeatures = ["typedSql"]\n}\n${body}`;
  const usage = "import { PrismaClient } from '@prisma/client';\nconst db = new PrismaClient();\nexport async function run() { await db.order.findMany({ select: { id: true } }); }\n";
  const packages = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql'),
    'packages/sql/prisma/schema.prisma': schema(oneModel('Order')),
    'packages/sql/src/a.ts': usage,
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': schema('model Order {\n  id Int @id\n  @@map("orders2")\n}\n'),
    'packages/pg/src/b.ts': usage,
    'packages/pg/sql/q.sql': 'SELECT id FROM old_sql\n',
    'packages/pg/live/q.sql': 'SELECT id FROM live_sql\n',
  };
  const run = (config: string): { lines: string[]; limitations: readonly string[] } => {
    const result = extractProject({ ...packages, 'packages/pg/prisma.config.cjs': `${config}\n` });
    const lines = factLines(result).filter((line) => line.includes('/src/') || line.includes('.sql:')).map((line) => `${line.slice(0, line.indexOf(':'))} ${line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @'))}`);
    return { lines, limitations: result.limitations };
  };
  const sqlOwn = ['packages/sql/src/a.ts Order', 'packages/sql/src/a.ts Order.id'];
  const pgOwn = ['packages/pg/src/b.ts orders2', 'packages/pg/src/b.ts orders2.id'];
  const base = "module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'sql' } };";
  assert.deepEqual(run(base).lines, ['packages/pg/sql/q.sql old_sql', ...pgOwn, ...sqlOwn]);
  // typedSql만 바꾼 설정: 스키마는 읽고, 어느 디렉터리인지 모르는 TypedSQL 파일만 읽지 않는다.
  for (const change of ["const c = module.exports.typedSql; c.path = 'live';", "Object.assign((module.exports).typedSql, { path: 'live' });"]) {
    const changed = run(`${base} ${change}`);
    assert.deepEqual(changed.lines, [...pgOwn, ...sqlOwn], change);
    assert.ok(changed.limitations.some((line) => line.startsWith('unresolved-typed-sql: 1 ')), change);
    assert.ok(!changed.limitations.some((line) => line.startsWith('unresolved-prisma-config:')), change);
  }
  // 계산한 키가 풀리면 그 값의 디렉터리를 읽는다(실제 로더는 `live`를 읽는다).
  assert.deepEqual(run("const k = 'path'; module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'sql', [k]: 'live' } };").lines,
    ['packages/pg/live/q.sql live_sql', ...pgOwn, ...sqlOwn]);
  // 스키마 경로 자체를 읽지 못한 패키지: 그 패키지의 호출은 dynamic이고, 다른 패키지의 사실은 그대로다.
  for (const [config, limitation] of [
    ['module.exports = { schema: process.env.SCHEMA };', 'unresolved-prisma-config: 1 '],
    [`${base} module.exports.schema = 'live.prisma';`, 'unresolved-prisma-config: 1 '],
    [`${base} const c = module.exports; c.schema = 'live.prisma';`, 'unresolved-prisma-config: 1 '],
    ["module.exports = { schema: 'prisma/schema.prisma', [process.env.KEY]: 'live.prisma' };", 'unresolved-prisma-config: 1 '],
    ["module.exports = { schema: 'nowhere.prisma' };", 'missing-prisma-schemas: 1 '],
  ] as const) {
    const unread = run(config);
    assert.deepEqual(unread.lines, ['packages/pg/src/b.ts db.order dyn', ...sqlOwn], config);
    assert.ok(unread.limitations.some((line) => line.startsWith(limitation)), config);
  }
  // 읽지 못한 패키지가 다른 패키지의 함수에 제 클라이언트를 넘기면 그 함수의 호출도 확정하지 않는다(상대 경로·패키지 이름 모두).
  const list = "import type { PrismaClient } from '@prisma/client';\nexport function list(db: PrismaClient) { return db.order.findMany({ select: { id: true } }); }\n";
  for (const specifier of ['../../sql/src/list', '@fixture/sql/src/list', '@fixture/sql/lib/unbuilt']) {
    const crossed = extractProject({
      ...packages,
      'packages/pg/prisma.config.cjs': 'module.exports = { schema: process.env.SCHEMA };\n',
      'packages/sql/src/list.ts': list,
      'packages/pg/src/main.ts': `import { PrismaClient } from '@prisma/client';\nimport { list } from '${specifier}';\nexport const rows = () => list(new PrismaClient());\n`,
    });
    const lines = factLines(crossed).filter((line) => line.includes('packages/sql/src/list.ts')).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
    assert.deepEqual(lines, ['db.order dyn'], specifier);
  }
  // 루트의 설정을 읽지 못해도 제 스키마를 읽은 하위 패키지의 사실은 남고, 루트에 속한 파일만 dynamic이다.
  const rooted = extractProject({
    ...packages,
    'prisma.config.ts': 'export default { schema: process.env.SCHEMA };\n',
    'scripts/report.ts': usage,
  });
  const rootedLines = factLines(rooted).filter((line) => line.includes('/src/') || line.startsWith('scripts/')).map((line) => `${line.slice(0, line.indexOf(':'))} ${line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @'))}`);
  assert.deepEqual(rootedLines, [...pgOwn, ...sqlOwn, 'scripts/report.ts db.order dyn']);
  // 스키마가 `--project` 밖이라 읽지 못한 패키지도 같다(파일은 있지만 읽지 않는다).
  const outside = extractLinkedApp({
    ...Object.fromEntries(Object.entries(packages).map(([path, text]) => [`app/${path}`, text])),
    'app/packages/pg/prisma.config.cjs': "module.exports = { schema: '../../../outside/schema.prisma' };\n",
    'outside/schema.prisma': schema('model Order {\n  id Int @id\n  @@map("orders3")\n}\n'),
  }, {});
  const outsideLines = factLines(outside).filter((line) => line.includes('/src/')).map((line) => `${line.slice(0, line.indexOf(':'))} ${line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @'))}`);
  assert.deepEqual(outsideLines, ['packages/pg/src/b.ts db.order dyn', ...sqlOwn]);
  assert.ok(outside.limitations.some((line) => line.startsWith('schema-outside-project: 1 ')));
});

test('설정 메서드가 바꾼 스키마 경로는 믿지 않고, 읽은 스키마가 모두 MongoDB여도 읽지 못한 패키지의 호출은 dynamic으로 낸다', () => {
  // PR #64 재검토 6차 H10. (가) `configure() { this.schema = …; }`를 부른 설정의 옛 `schema` 값으로 스키마를 읽어 사실을 확정했다.
  // (나) 읽은 스키마가 MongoDB 하나뿐이면 프로젝트 전체의 delegate 접근을 건너뛰어, 설정을 풀지 못한 PostgreSQL 패키지의
  // `db.order.findMany()`가 사실 없이 사라졌다.
  const manifest = (name: string): string => JSON.stringify({ name, dependencies: { prisma: '7.8.0', '@prisma/client': '7.8.0' } });
  const schema = (provider: string, body: string): string => `datasource db {\n  provider = "${provider}"\n}\n${body}`;
  const usage = "import { PrismaClient } from '@prisma/client';\nconst db = new PrismaClient();\nexport async function run() { await db.order.findMany({ select: { id: true } }); }\n";
  const run = (files: Record<string, string>): { lines: string[]; limitations: readonly string[] } => {
    const result = extractProject({ 'package.json': '{}', ...files });
    const lines = factLines(result).filter((line) => line.includes('/src/')).map((line) => `${line.slice(0, line.indexOf(':'))} ${line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @'))}`);
    return { lines, limitations: result.limitations };
  };
  const pg = (config: string): Record<string, string> => ({
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': schema('postgresql', 'model Order {\n  id Int @id\n  @@map("orders2")\n}\n'),
    'packages/pg/prisma/old.prisma': schema('postgresql', oneModel('Order')),
    'packages/pg/prisma.config.cjs': `${config}\n`,
    'packages/pg/src/b.ts': usage,
  });
  const pgDynamic = ['packages/pg/src/b.ts db.order dyn'];
  // (가) 메서드 호출·`this` 쓰기로 바뀐 `schema`: 옛 경로의 `Order`로 확정하지 않는다.
  for (const config of [
    "module.exports = { schema: 'prisma/old.prisma', configure() { this.schema = 'prisma/schema.prisma'; } };\nmodule.exports.configure();",
    "module.exports = { schema: 'prisma/old.prisma', configure: require('./tweak.cjs') };\nmodule.exports.configure();",
    "module.exports = { schema: 'prisma/old.prisma', get ready() { this.schema = 'prisma/schema.prisma'; return true; } };",
  ]) {
    const changed = run(pg(config));
    assert.deepEqual(changed.lines, pgDynamic, config);
    assert.ok(changed.limitations.some((line) => line.startsWith('unresolved-prisma-config: 1 ')), config);
  }
  assert.deepEqual(run(pg("module.exports = { schema: 'prisma/old.prisma', describe() { return this.schema; } };")).lines, ['packages/pg/src/b.ts Order', 'packages/pg/src/b.ts Order.id']);
  // (나) MongoDB 패키지와 설정을 풀지 못한 PostgreSQL 패키지: pg의 호출은 dynamic 사실이고, MongoDB 쪽은 여전히 내지 않는다.
  const doc = {
    'packages/doc/package.json': manifest('@fixture/doc'),
    'packages/doc/prisma/schema.prisma': schema('mongodb', oneModel('Order') + oneModel('Doc')),
    'packages/doc/prisma.config.cjs': "module.exports = { schema: 'prisma/schema.prisma' };\nmodule.exports.datasource = { url: process.env.MONGO_URL };\n",
    'packages/doc/src/a.ts': usage.replace('await db.order', 'await db.doc.findMany(); await db.order'),
  };
  const unresolved = "module.exports = { schema: 'prisma/' + ['schema', 'prisma'].join('.') };";
  const mixed = run({ ...doc, ...pg(unresolved) });
  assert.deepEqual(mixed.lines, pgDynamic);
  assert.ok(mixed.limitations.some((line) => line.startsWith('unresolved-prisma-config: 1 ')));
  assert.ok(mixed.limitations.includes('non-relational-stores: 1 of 1 Prisma schema(s) use the mongodb datasource provider; their collections are outside the relation join and are not emitted'));
  assert.ok(!factLines(extractProject({ 'package.json': '{}', ...doc, ...pg(unresolved) })).some((line) => /Doc|doc\b/u.test(line.slice(line.indexOf(' ')))));
  // 없는 스키마 경로를 가리킨 패키지도 같다.
  assert.deepEqual(run({ ...doc, ...pg("module.exports = { schema: 'nowhere.prisma' };") }).lines, pgDynamic);
  // 읽지 못한 패키지가 없으면 MongoDB만 있는 프로젝트의 delegate 접근은 그대로 사실이 아니다.
  const alone = run(doc);
  assert.deepEqual(alone.lines, []);
  assert.ok(alone.limitations.some((line) => line.startsWith('non-relational-stores: the Prisma datasource provider is mongodb')));
});

test('exports가 가리킨 .js 파일이 있으면 옆의 .ts가 아니라 그 파일을 진입점으로 잇는다', () => {
  // PR #64 재검토 5차 H11: `"./list": "./src/list.js"`인데 `src/list.js`(패키지 밖 `tools/list.ts`를 다시 내보낸다)와
  // `src/list.ts`(`decoy`)가 함께 있으면 Node는 `.js`를 연다. 예전에는 확장자를 바꿔 `list.ts`에 이어 `tools/list.ts`가 pg와
  // 이어지지 않았고, pg가 넘긴 클라이언트의 `db.order`(실제 `orders2`)를 sql의 `Order`로 확정했다.
  const manifest = (name: string, extra: object = {}): string => JSON.stringify({ name, dependencies: { prisma: '6.19.2', '@prisma/client': '6.19.2' }, ...extra });
  const schema = (body: string): string => `datasource db {\n  provider = "postgresql"\n}\ngenerator client {\n  provider = "prisma-client"\n  output = "../generated"\n}\n${body}`;
  const crossing = "import { PrismaClient } from '../generated/client';\nimport { list } from '@fixture/sql/list';\nexport const rows = () => list(new PrismaClient());\n";
  const files = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql', { exports: { './list': './src/list.js' } }),
    'packages/sql/prisma/schema.prisma': schema(oneModel('Order')),
    'packages/sql/src/list.js': "exports.list = require('../../../tools/list.ts').list;\n",
    'packages/sql/src/list.ts': 'export const decoy = 1;\n',
    'tools/list.ts': "import type { PrismaClient } from '../packages/sql/generated/client';\nexport function list(db: PrismaClient) { return db.order.findMany({ select: { id: true } }); }\n",
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': schema('model Order {\n  id Int @id\n  @@map("orders2")\n}\n'),
    'packages/pg/src/main.ts': crossing,
  };
  const usageLines = (project: Record<string, string>): string[] => factLines(extractProject(project)).filter((line) => line.includes('tools/list.ts')).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
  assert.deepEqual(usageLines(files), ['db.order dyn']);
  const tsconfig = JSON.stringify({
    compilerOptions: { allowJs: true, noEmit: true, module: 'nodenext', moduleResolution: 'nodenext', allowImportingTsExtensions: true },
    files: ['packages/sql/src/list.js', 'packages/sql/src/list.ts', 'tools/list.ts', 'packages/pg/src/main.ts'],
  });
  assert.deepEqual(usageLines({ ...files, 'tsconfig.json': tsconfig }), ['db.order dyn']);
  // 진입점 `.js`가 그 함수를 내보내지 않으면(옆의 `.ts`만 다시 내보낸다) pg는 그 함수에 닿지 않는다: 가져온 생성 클라이언트의 스키마다.
  const decoyEntry = { ...files, 'packages/sql/src/list.js': 'exports.decoy = 1;\n', 'packages/sql/src/list.ts': "export { list } from '../../../tools/list';\n" };
  assert.deepEqual(usageLines(decoyEntry), ['Order', 'Order.id']);
  // 스캔하지 않는 파일(JSON)이 진입점이면 어느 소스에도 잇지 못한다: 그 범위 전체를 건너온 것으로 본다.
  const opaque = { ...files, 'packages/sql/package.json': manifest('@fixture/sql', { exports: { './list': './src/list.json' } }), 'packages/sql/src/list.json': '{}' };
  assert.deepEqual(usageLines(opaque), ['db.order dyn']);
  // `.js`가 없을 때만 빌드 전 소스(`list.ts`)로 바꿔 찾는다.
  const { 'packages/sql/src/list.js': _removed, ...unbuilt } = files;
  assert.deepEqual(usageLines({ ...unbuilt, 'packages/sql/src/list.ts': "export { list } from '../../../tools/list';\n" }), ['db.order dyn']);
  assert.deepEqual(usageLines({ ...unbuilt, 'packages/sql/src/list.ts': "export { list } from '../../../tools/list';\n", 'packages/pg/src/main.ts': "export const none = 1;\n" }), ['Order', 'Order.id']);
});

test('.js로 끝나는 상대 import는 적힌 파일과 옆의 .ts를 모두 import 그래프에 잇는다', () => {
  // PR #64 재검토 6차 H11: 진입점 `list.js`가 `require('./bridge.js')`로 넘기고 `bridge.js`가 패키지 밖 `tools/list.ts`를 다시
  // 내보내는데 옆에 `bridge.ts`(`decoy`)가 있으면, 예전에는 `./bridge.js`를 `bridge.ts`에만 이어 `tools/list.ts`가 pg와 이어지지
  // 않았다. pg가 넘긴 클라이언트의 `db.order`(실제 `orders2`)를 sql의 `Order`로 확정했다.
  const manifest = (name: string, extra: object = {}): string => JSON.stringify({ name, dependencies: { prisma: '6.19.2', '@prisma/client': '6.19.2' }, ...extra });
  const schema = (body: string): string => `datasource db {\n  provider = "postgresql"\n}\ngenerator client {\n  provider = "prisma-client"\n  output = "../generated"\n}\n${body}`;
  const crossing = (specifier: string): string => `import { PrismaClient } from '../generated/client';\nimport { list } from '${specifier}';\nexport const rows = () => list(new PrismaClient());\n`;
  const own = "import { PrismaClient } from '../generated/client';\nexport const rows = () => new PrismaClient().order.findMany({ select: { id: true } });\n";
  const files = {
    'package.json': '{}',
    'packages/sql/package.json': manifest('@fixture/sql', { exports: { './list': './src/list.js' } }),
    'packages/sql/prisma/schema.prisma': schema(oneModel('Order')),
    'packages/sql/src/list.js': "exports.list = require('./bridge.js').list;\n",
    'packages/sql/src/bridge.js': "exports.list = require('../../../tools/list.ts').list;\n",
    'packages/sql/src/bridge.ts': 'export const decoy = 1;\n',
    'tools/list.ts': "import type { PrismaClient } from '../packages/sql/generated/client';\nexport function list(db: PrismaClient) { return db.order.findMany({ select: { id: true } }); }\n",
    'packages/pg/package.json': manifest('@fixture/pg'),
    'packages/pg/prisma/schema.prisma': schema('model Order {\n  id Int @id\n  @@map("orders2")\n}\n'),
    'packages/pg/src/main.ts': crossing('@fixture/sql/list'),
  };
  const usageLines = (project: Record<string, string>): string[] => factLines(extractProject(project)).filter((line) => line.includes('tools/list.ts')).map((line) => line.slice(line.indexOf(' ') + 1, line.lastIndexOf(' @')));
  assert.deepEqual(usageLines(files), ['db.order dyn']);
  // tsconfig가 `files`로 고른 프로그램에서도 적힌 `.js`를 따라간다.
  const tsconfig = JSON.stringify({
    compilerOptions: { allowJs: true, noEmit: true, module: 'nodenext', moduleResolution: 'nodenext', allowImportingTsExtensions: true },
    files: ['packages/sql/src/list.js', 'packages/sql/src/bridge.js', 'packages/sql/src/bridge.ts', 'tools/list.ts', 'packages/pg/src/main.ts'],
  });
  assert.deepEqual(usageLines({ ...files, 'tsconfig.json': tsconfig }), ['db.order dyn']);
  // 확장자·문법이 달라도 같다: `.cjs`·`.mjs`, ESM `export … from`, 상대 경로로 바로 가져온 `.js`, `exports` 없는 패키지의 하위 경로.
  const variants: Record<string, string>[] = [
    { 'packages/sql/src/list.js': "exports.list = require('./bridge.cjs').list;\n", 'packages/sql/src/bridge.cjs': files['packages/sql/src/bridge.js'], 'packages/sql/src/bridge.cts': 'export const decoy = 1;\n' },
    { 'packages/sql/src/list.js': "export { list } from './bridge.mjs';\n", 'packages/sql/src/bridge.mjs': "export { list } from '../../../tools/list.ts';\n", 'packages/sql/src/bridge.mts': 'export const decoy = 1;\n' },
    { 'packages/sql/src/list.js': "export { list } from './bridge.js';\n", 'packages/sql/src/bridge.js': "export { list } from '../../../tools/list.ts';\n" },
    { 'packages/pg/src/main.ts': crossing('../../sql/src/bridge.js') },
    { 'packages/sql/package.json': manifest('@fixture/sql'), 'packages/pg/src/main.ts': crossing('@fixture/sql/src/bridge.js') },
  ];
  for (const variant of variants) assert.deepEqual(usageLines({ ...files, ...variant }), ['db.order dyn'], JSON.stringify(variant));
  // 옆의 `.ts`가 다시 내보내는 쪽이어도(빌드 전 소스) 그대로 잇는다: 두 후보를 모두 본다.
  const swapped = { ...files, 'packages/sql/src/bridge.js': 'exports.decoy = 1;\n', 'packages/sql/src/bridge.ts': "export { list } from '../../../tools/list';\n" };
  assert.deepEqual(usageLines(swapped), ['db.order dyn']);
  // 어느 후보도 패키지 밖 함수로 이어지지 않거나 건너오는 import가 없으면 가져온 생성 클라이언트의 스키마다.
  assert.deepEqual(usageLines({ ...files, 'packages/sql/src/bridge.js': 'exports.decoy = 1;\n' }), ['Order', 'Order.id']);
  assert.deepEqual(usageLines({ ...files, 'packages/pg/src/main.ts': own }), ['Order', 'Order.id']);
});
