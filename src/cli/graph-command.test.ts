import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { CallGraph } from '../graph/graph-model.ts';
import { graphOutputChunks } from '../graph/graph-output.ts';
import { createTraversalDocument } from '../graph/traversal-document.ts';
import { stackExhaustionFailure } from './command-result.ts';
import { createNodeFileSystem } from './file-system.ts';
import { type GraphEnvironment, graphUsage, impactUsage, reachUsage, render, runGraphCommand, runImpactCommand, runReachCommand } from './graph-command.ts';
import { runCli } from './run-cli.ts';
import { ambientTypesFreeConfig } from './testing.test.ts';

const fixture = realpathSync(fileURLToPath(new URL('../../fixtures/graph/next-prisma/', import.meta.url)));
const fixedNow = new Date('2026-09-27T00:00:00.000Z');

test('들여쓰기만 출력 상한을 넘으면 사실을 보존한 압축 JSON으로 출력한다', () => {
  const document = { z: [{ b: 2, a: 1 }, { b: 4, a: 3 }], a: '경로' };
  const result = render(document, 65);
  assert.equal(result.exitCode, 0, result.standardError);
  assert.deepEqual(JSON.parse(result.standardOutput), document);
  assert.ok(result.standardOutput.length <= 65);
  assert.ok(result.standardOutput.endsWith('\n'));
  assert.equal(render(document, 20).exitCode, 2);
});

/**
 * 실행 환경을 만든다.
 *
 * @param overrides 바꿀 필드
 * @returns 실행 환경
 */
function environment(overrides: Partial<GraphEnvironment> = {}): GraphEnvironment {
  return { fileSystem: createNodeFileSystem(), toolVersion: '9.9.9', now: () => fixedNow, ...overrides };
}

/** 노드 셋·간선 둘의 작은 그래프다(주입용). */
const tinyGraph: CallGraph = {
  nodes: ['a.ts#a', 'a.ts#b', 'a.ts#page'].map((id) => ({
    id, kind: 'function', location: { path: 'a.ts', line: 1, column: 1 }, ...(id === 'a.ts#page' ? { entries: ['page' as const] } : {}),
  })),
  edges: [{ from: 'a.ts#a', to: 'a.ts#b', kinds: ['call'], evidence: 'direct' }, { from: 'a.ts#page', to: 'a.ts#b', kinds: ['jsx'], evidence: 'direct' }],
  limitations: ['unresolved-calls: 1 call(s) could not be linked to a project declaration and were not guessed (parameter: 1)', 'non-http-entries: 1 symbol(s) are entry points without a route-decl fact (page: 1); isthmus cannot reach them through the http join'],
  limitationsByMode: Object.fromEntries(['direct', 'bound', 'candidates'].map((mode) => [mode, [
    'unresolved-calls: 1 call(s) could not be linked to a project declaration and were not guessed (parameter: 1)',
    'non-http-entries: 1 symbol(s) are entry points without a route-decl fact (page: 1); isthmus cannot reach them through the http join',
  ]])) as unknown as CallGraph['limitationsByMode'],
  statistics: { files: 1, calls: { resolved: 2, external: 0, missingDependencies: 0, unresolved: { parameter: 1, interface: 0, untyped: 0, computed: 0, indirect: 0, 'unresolved-import': 0 }, dispatch: { bound: 0, boundPartial: 0, candidate: 0, candidatePartial: 0, overBudget: 0 } } },
};

test('graph streams JSON or NDJSON with backpressure and reports sink failures without leaking input', async () => {
  for (const format of ['json', 'ndjson']) {
    const chunks: string[] = [];
    const result = await runGraphCommand(['--project', '.', '--format', format], environment({
      buildGraph: async () => tinyGraph,
      graphOutput: async (chunk) => { await Promise.resolve(); chunks.push(chunk); },
    }));
    assert.equal(result.exitCode, 0, result.standardError);
    assert.equal(result.standardOutput, '');
    const output = chunks.join('');
    if (format === 'json') assert.equal(JSON.parse(output).nodes.length, 3);
    else assert.equal(output.trim().split('\n').map((line) => JSON.parse(line)).filter((row) => row.record === 'node').length, 3);
  }
  const failed = await runGraphCommand(['--project', '.'], environment({ buildGraph: async () => tinyGraph,
    graphOutput: async () => { throw new Error('/secret/output/path'); } }));
  assert.equal(failed.exitCode, 2);
  assert.match(failed.standardError, /graph output/);
  assert.ok(!failed.standardError.includes('/secret'));
});

/**
 * 임시 프로젝트를 만들어 검사에 넘기고 지운다.
 *
 * @param files 프로젝트 기준 경로 → 내용
 * @param run 프로젝트 realpath를 받는 검사
 */
async function withTemporaryProject(files: Readonly<Record<string, string>>, run: (project: string) => Promise<void>): Promise<void> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-graph-cli-')));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(project, path, '..'), { recursive: true });
      writeFileSync(join(project, path), content);
    }
    await run(project);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

test('explicit config and workspace are passed only to live graph inputs', async () => {
  await withTemporaryProject({ 'config/check.json': '{}' }, async (project) => {
    let received: unknown;
    const result = await runGraphCommand(['--project', project, '--tsconfig', 'config/check.json', '--workspace', project], environment({
      buildGraph: async (_project, _fs, options) => { received = options; return tinyGraph; },
    }));
    assert.equal(result.exitCode, 0, result.standardError);
    assert.deepEqual(received, { tsconfig: 'config/check.json', workspace: project });
  });
  const failed = await runReachCommand(['--graph-file', 'file.json', '--tsconfig', 'config.json', 'a.ts#a'], environment());
  assert.equal(failed.exitCode, 64);
});

test('--tsconfig는 realpath가 --project 안인 일반 파일이면 받은 경로를 그대로 넘기고 밖이면 그래프를 만들지 않고 64다', async () => {
  await withTemporaryProject({ 'tsconfig.json': '{}', 'configs/base.json': '{}' }, async (project) => {
    const accepted: unknown[] = [];
    const builder = environment({ buildGraph: async (_project, _fs, options) => { accepted.push(options?.tsconfig); return tinyGraph; } });
    const inside = [join(project, 'tsconfig.json')];
    if (process.platform !== 'win32') {
      // 설정 디렉터리(상대 옵션 기준)는 TypeScript처럼 받은 경로로 정하므로 링크도 풀지 않고 넘긴다.
      symlinkSync(join(project, 'configs/base.json'), join(project, 'linked.json'));
      inside.push('linked.json');
    }
    for (const tsconfig of inside) {
      const result = await runGraphCommand(['--project', project, '--tsconfig', tsconfig], builder);
      assert.equal(result.exitCode, 0, result.standardError);
    }
    assert.deepEqual(accepted, inside);

    const outsideRoot = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-graph-outside-')));
    try {
      writeFileSync(join(outsideRoot, 'tsconfig.json'), '{}');
      let builds = 0;
      const counted = environment({ buildGraph: async () => { builds++; return tinyGraph; } });
      for (const [run, usage] of [[runGraphCommand, graphUsage], [runReachCommand, reachUsage], [runImpactCommand, impactUsage]] as const) {
        const result = await run(['--project', project, '--tsconfig', join(outsideRoot, 'tsconfig.json'), ...(run === runGraphCommand ? [] : ['a.ts#a'])], counted);
        assert.equal(result.exitCode, 64, result.standardError);
        assert.equal(result.standardOutput, '');
        assert.ok(result.standardError.startsWith('tsograph: the --tsconfig file is outside --project; '), result.standardError);
        assert.ok(result.standardError.endsWith(`\n${usage}`));
        assert.ok(!result.standardError.includes(outsideRoot));
      }
      assert.equal(builds, 0);
    } finally {
      rmSync(outsideRoot, { recursive: true, force: true });
    }
  });
});

test('explicit input failures keep actionable reasons and internal builder failures remain internal', async () => {
  const invalid = await runGraphCommand(['--project', fixture, '--tsconfig', 'missing.json'], environment());
  assert.equal(invalid.exitCode, 2);
  assert.match(invalid.standardError, /--tsconfig must name a readable compiler config file inside --project/);
  await withTemporaryProject({ 'tsconfig.json': JSON.stringify({ extends: './missing-base.json' }), 'src/a.ts': 'export const a = 1;\n' }, async (project) => {
    // 고른 설정은 안에 있지만 extends를 읽지 못하는 경우는 Program 단계의 원인 문구다.
    const brokenExtends = await runGraphCommand(['--project', project, '--tsconfig', 'tsconfig.json'], environment());
    assert.equal(brokenExtends.exitCode, 2);
    assert.match(brokenExtends.standardError, /explicit compiler config and its extends must be readable JSON files within 1 MiB/);
  });
  await assert.rejects(runGraphCommand(['--project', '.'], environment({ buildGraph: async () => { throw new TypeError('internal'); } })), TypeError);
  const fake = { ...createNodeFileSystem(), realPath: async (path: string) => path === 'workspace' ? '/work/unsafe\n' : '/work/project',
    status: async () => ({ kind: 'directory' as const, size: 0, modifiedAt: fixedNow }) };
  let builds = 0;
  const unsafe = await runGraphCommand(['--project', 'project', '--workspace', 'workspace'], environment({ fileSystem: fake,
    buildGraph: async () => { builds++; return tinyGraph; } }));
  assert.equal(unsafe.exitCode, 2);
  assert.match(unsafe.standardError, /workspace path contains/);
  assert.equal(builds, 0);
});

test('그래프 생성 중 스택 초과는 graph·reach·impact 모두 공용 원인 문구의 2이고 다른 RangeError는 전파한다', async () => {
  const exhausted = environment({ buildGraph: async () => { throw new RangeError('Maximum call stack size exceeded'); } });
  assert.deepEqual(await runGraphCommand(['--project', '.'], exhausted), stackExhaustionFailure());
  assert.deepEqual(await runReachCommand(['--project', '.', 'a.ts#a'], exhausted), stackExhaustionFailure());
  assert.deepEqual(await runImpactCommand(['--project', '.', 'a.ts#a'], exhausted), stackExhaustionFailure());
  await assert.rejects(runGraphCommand(['--project', '.'], environment({ buildGraph: async () => { throw new RangeError('Map maximum size exceeded'); } })),
    { name: 'RangeError', message: 'Map maximum size exceeded' });
});

test('--generated-at은 시각을 고정하고 잘못된 값은 64다', async () => {
  const env = environment({ now: () => new Date('2030-01-01T00:00:00.000Z'), buildGraph: async () => tinyGraph });
  const fixed = JSON.parse((await runReachCommand(['--project', '.', '--generated-at', '2026-01-02T03:04:05Z', 'a.ts#a'], env)).standardOutput);
  assert.equal(fixed.generatedAt, '2026-01-02T03:04:05.000Z');
  const snapshot = JSON.parse((await runGraphCommand(['--project', '.', '--generated-at', '2026-01-02T03:04:05.123Z'], env)).standardOutput);
  assert.equal(snapshot.generatedAt, '2026-01-02T03:04:05.123Z');
  for (const value of ['2026-02-30T00:00:00Z', 'yesterday', '2026-01-02T03:04:05+09:00']) {
    assert.equal((await runReachCommand(['--project', '.', '--generated-at', value, 'a.ts#a'], env)).exitCode, 64, value);
    assert.equal((await runGraphCommand(['--project', '.', '--generated-at', value], env)).exitCode, 64, value);
  }
  assert.equal((await runReachCommand(['--project', '.', '--max-depth', '129', 'a.ts#a'], env)).exitCode, 64);
  assert.equal((await runReachCommand(['--project', '.', '--max-reached', '100001', 'a.ts#a'], env)).exitCode, 64);
});

test('graph는 결정적인 스냅샷과 graphRevision을 낸다', async () => {
  const first = await runGraphCommand(['--project', fixture, '--format', 'json'], environment());
  assert.equal(first.exitCode, 0, first.standardError);
  const second = await runGraphCommand(['--project', fixture], environment());
  assert.equal(first.standardOutput, second.standardOutput);
  const document = JSON.parse(first.standardOutput);
  assert.equal(document.format, 'tsograph-graph');
  assert.equal(document.version, 1);
  assert.equal(document.platform, 'js');
  assert.equal(document.project, fixture);
  assert.equal(document.generatedAt, '2026-09-27T00:00:00.000Z');
  assert.match(document.graphRevision, /^sha256:[0-9a-f]{64}$/u);
  assert.ok(document.nodes.some((node: { id: string }) => node.id === 'src/lib/jobs.ts#listJobs'));
  assert.equal(document.revision, undefined);
});

test('reach는 language-traversal v1(dependencies)을 낸다', async () => {
  const result = await runReachCommand(['--project', fixture, 'src/app/api/jobs/route.ts#POST', 'src/app/api/health/route.ts#GET', 'src/app/api/jobs/route.ts#POST'], environment());
  assert.equal(result.exitCode, 0, result.standardError);
  const document = JSON.parse(result.standardOutput);
  assert.equal(document.format, 'language-traversal');
  assert.equal(document.version, 1);
  assert.deepEqual(document.tool, { name: 'tsograph', version: '9.9.9' });
  assert.equal(document.direction, 'dependencies');
  assert.equal(document.truncated, false);
  assert.equal(document.truncationReasons, undefined);
  assert.deepEqual(document.roots.map((root: { id: string }) => root.id), ['src/app/api/jobs/route.ts#POST', 'src/app/api/health/route.ts#GET']);
  assert.deepEqual(document.roots[0].symbol, { usr: 'src/app/api/jobs/route.ts#POST', qualifiedName: 'src/app/api/jobs/route.ts#POST' });
  const audit = document.reached.find((entry: { symbol: { usr: string } }) => entry.symbol.usr === 'src/lib/audit.ts#audit');
  assert.deepEqual(audit, {
    symbol: {
      usr: 'src/lib/audit.ts#audit', qualifiedName: 'src/lib/audit.ts#audit', kind: 'function',
      location: { path: 'src/lib/audit.ts', line: 3, column: 23 },
    },
    via: 'src/lib/jobs.ts#createJob', depth: 3, roots: [0], relationships: ['call'], evidence: 'direct',
  });
  // POST는 인라인 콜백(`withAuth(async …)`)을 `contains`로 담는다.
  const callback = document.reached.find((entry: { symbol: { usr: string } }) => entry.symbol.usr === 'src/app/api/jobs/route.ts#POST.withAuth()');
  assert.deepEqual([callback.via, callback.depth, callback.relationships], ['src/app/api/jobs/route.ts#POST', 1, ['contains']]);
  assert.equal(document.dispatch, 'bound');
  assert.ok(document.limitations.some((line: string) => line.startsWith('unresolved-calls:')));
  assert.ok(!document.limitations.some((line: string) => line.startsWith('non-http-entries:')));
});

test('impact는 dependents 방향이고 비HTTP 진입점을 이 문서 범위로 센다', async () => {
  const result = await runImpactCommand(['--project', fixture, '--max-depth', '3', 'src/lib/jobs.ts#createJob'], environment());
  const document = JSON.parse(result.standardOutput);
  assert.equal(document.direction, 'dependents');
  assert.deepEqual(document.reached.map((entry: { symbol: { usr: string }; depth: number }) => `${entry.depth} ${entry.symbol.usr}`), [
    '1 src/app/api/jobs/route.ts#POST.withAuth()',
    '1 src/app/jobs/actions.ts#createJobAction',
    '1 src/lib/index.ts#addJob',
    '2 src/app/api/jobs/route.ts#POST',
    '2 src/app/jobs/page.tsx#JobsPage',
    '2 src/lib/hof.ts#withAuth',
    '3 src/app/api/jobs/route.ts#<module>',
  ]);
  assert.equal(document.reached.find((entry: { symbol: { usr: string } }) => entry.symbol.usr === 'src/lib/hof.ts#withAuth')?.evidence, 'bound');
  assert.equal(document.truncated, false);
  assert.deepEqual(document.limitations.filter((line: string) => line.startsWith('non-http-entries:')), [
    'non-http-entries: 2 symbol(s) are entry points without a route-decl fact (page: 1, server-action: 1); isthmus cannot reach them through the http join',
  ]);
  const cut = JSON.parse((await runImpactCommand(['--project', fixture, '--max-depth', '1', '--max-reached', '1', 'src/lib/jobs.ts#createJob'], environment())).standardOutput);
  assert.equal(cut.truncated, true);
  assert.deepEqual(cut.truncationReasons, ['depth', 'max-reached']);
});

test('root이기도 한 도우미는 다른 root 인덱스만 달고 reached에 나온다', async () => {
  const result = await runReachCommand(['--project', fixture, 'src/app/api/jobs/route.ts#POST', 'src/lib/jobs.ts#createJob'], environment());
  const document = JSON.parse(result.standardOutput);
  const byUsr = new Map(document.reached.map((entry: { symbol: { usr: string } }) => [entry.symbol.usr, entry]));
  assert.deepEqual(byUsr.get('src/lib/jobs.ts#createJob'), {
    symbol: { usr: 'src/lib/jobs.ts#createJob', qualifiedName: 'src/lib/jobs.ts#createJob', kind: 'function', location: { path: 'src/lib/jobs.ts', line: 8, column: 23 } },
    via: 'src/app/api/jobs/route.ts#POST.withAuth()', depth: 2, roots: [0], relationships: ['call'], evidence: 'direct',
  });
  const audit = byUsr.get('src/lib/audit.ts#audit') as { via: string; depth: number; roots: number[] };
  assert.deepEqual([audit.via, audit.depth, audit.roots], ['src/lib/jobs.ts#createJob', 1, [0, 1]]);
  assert.ok(!byUsr.has('src/app/api/jobs/route.ts#POST'));
});

test('--entry-points는 실제 페이지·액션 표식을 내고 기본 순회는 옛 소비자와 호환된다', async () => {
  const args = ['--project', fixture, '--max-depth', '3', 'src/lib/jobs.ts#createJob'];
  const legacy = JSON.parse((await runImpactCommand(args, environment())).standardOutput);
  assert.ok(legacy.reached.every((row: any) => row.symbol.entries === undefined));
  const result = await runImpactCommand([...args, '--entry-points'], environment());
  assert.equal(result.exitCode, 0, result.standardError);
  const marked = JSON.parse(result.standardOutput);
  assert.deepEqual(marked.reached.filter((row: any) => row.symbol.entries).map((row: any) => [row.symbol.usr, row.symbol.entries]), [
    ['src/app/jobs/actions.ts#createJobAction', ['server-action']],
    ['src/app/api/jobs/route.ts#POST', ['route-handler']],
    ['src/app/jobs/page.tsx#JobsPage', ['page']],
  ]);
  const reached = await runReachCommand(['--project', fixture, '--entry-points', 'src/app/jobs/page.tsx#JobsPage'], environment());
  assert.equal(reached.exitCode, 0, reached.standardError);
  const root = JSON.parse(reached.standardOutput).roots[0];
  assert.deepEqual(root.symbol.entries, ['page']);
  assert.equal(root.symbol.location.path, 'src/app/jobs/page.tsx');
  const plain = await runReachCommand(['--project', fixture, 'src/app/jobs/page.tsx#JobsPage'], environment());
  assert.equal(plain.exitCode, 0, plain.standardError);
  assert.deepEqual(JSON.parse(plain.standardOutput).roots[0].symbol, {
    usr: 'src/app/jobs/page.tsx#JobsPage', qualifiedName: 'src/app/jobs/page.tsx#JobsPage',
  });
});

test('실제 cron 핸들러의 두 진입점 종류는 정렬된 목록으로 전달한다', async () => {
  const id = 'src/app/api/cron/cleanup/route.ts#GET';
  const result = await runReachCommand(['--project', fixture, '--entry-points', id], environment());
  assert.equal(result.exitCode, 0, result.standardError);
  const marked = JSON.parse(result.standardOutput);
  assert.deepEqual(marked.roots[0].symbol.entries, ['route-handler', 'scheduled']);
  assert.ok(marked.reached.every((row: any) => row.symbol.entries === undefined ||
    row.symbol.entries.every((value: string, index: number, all: string[]) => index === 0 || all[index - 1]! < value)));
});

test('root이기도 한 진입점의 표식은 두 항목에서 같고 해석하지 못한 root는 표식을 지어내지 않는다', async () => {
  const env = environment({ buildGraph: async () => tinyGraph });
  const result = await runImpactCommand(['--project', '.', '--entry-points', 'a.ts#b', 'a.ts#page', 'missing'], env);
  assert.equal(result.exitCode, 64);
  const marked = JSON.parse(result.standardOutput);
  assert.deepEqual(marked.roots[1].symbol.entries, ['page']);
  assert.deepEqual(marked.reached.find((row: any) => row.symbol.usr === 'a.ts#page').symbol.entries, ['page']);
  assert.deepEqual(marked.roots[2], { id: 'missing' });
  assert.equal((await runGraphCommand(['--project', '.', '--entry-points'], env)).exitCode, 64);
});

test('모르는 id는 문서에 root-not-found로 남기고 64로 끝나며 표준 오류에 목록을 알린다', async () => {
  const ids = Array.from({ length: 22 }, (_, index) => `x.ts#missing${index}`);
  const result = await runReachCommand(['--project', '.', ...ids, 'a.ts#a'], environment({ buildGraph: async () => tinyGraph }));
  assert.equal(result.exitCode, 64);
  assert.match(result.standardError, /22 root id\(s\) are not graph nodes/u);
  assert.match(result.standardError, /x\.ts#missing19 \(unknown id\)\n {2}… and 2 more/u);
  assert.doesNotMatch(result.standardError, /a\.ts#a/u);
  const document = JSON.parse(result.standardOutput);
  assert.equal(document.roots.length, 23);
  assert.deepEqual(document.roots[22], { id: 'a.ts#a', symbol: { usr: 'a.ts#a', qualifiedName: 'a.ts#a' } });
  assert.deepEqual(document.reached.map((entry: { symbol: { usr: string }; roots: number[] }) => [entry.symbol.usr, entry.roots]), [['a.ts#b', [22]]]);
});

/** 스키마 선언 id다. schema가 선언 쪽 relation-use에 싣는, 그래프 노드가 아닌 usr다. */
const modelId = 'prisma/schema.prisma#model:Job';

test('선언 id·모르는 id가 섞여도 아는 root로 문서를 내고 인덱스는 요청 순서를 따른다', async () => {
  const known = ['src/app/api/jobs/route.ts#POST', 'src/lib/jobs.ts#createJob'];
  const requested = [modelId, known[0]!, 'src/nope.ts#missing', 'prisma/sql/x.sql#typedsql:x', known[1]!];
  const result = await runReachCommand(['--project', fixture, ...requested], environment());
  assert.equal(result.exitCode, 64);
  assert.match(result.standardError, /^tsograph: 3 root id\(s\) are not graph nodes;/u);
  assert.match(result.standardError, /prisma\/schema\.prisma#model:Job \(schema declaration id; never a graph node\)\n {2}src\/nope\.ts#missing \(unknown id\)\n {2}prisma\/sql\/x\.sql#typedsql:x \(schema declaration id; never a graph node\)\n$/u);
  const document = JSON.parse(result.standardOutput);
  assert.deepEqual(document.roots.map((root: { id: string; symbol?: unknown }) => [root.id, root.symbol !== undefined]), requested.map((id) => [id, known.includes(id)]));
  assert.equal(document.truncated, true);
  assert.deepEqual(document.truncationReasons, ['root-not-found']);
  assert.deepEqual(document.limitations.filter((line: string) => line.startsWith('root-not-found:')), [
    "root-not-found: 3 requested root(s) are not graph nodes and are listed without symbol: 2 Prisma schema/TypedSQL declaration id(s) (#model:, #typedsql:), which are declaration-side relation-use ids and never graph nodes, so no traversal reaches them; leave them out of traversal roots; 1 unknown id(s); pass graph node ids from 'tsograph graph --project <root>'",
  ]);
  const baseline = JSON.parse((await runReachCommand(['--project', fixture, ...known], environment())).standardOutput);
  const toRequested = [1, 4];
  assert.deepEqual(document.reached, baseline.reached.map((entry: { roots: number[] }) => ({ ...entry, roots: entry.roots.map((index) => toRequested[index]) })));
  assert.deepEqual(document.limitations.filter((line: string) => !line.startsWith('root-not-found:')), baseline.limitations);
});

test('모르는 id만 받으면 빈 도달 목록의 문서를 내고 64로 끝난다', async () => {
  const result = await runImpactCommand(['--project', fixture, '--max-depth', '1', modelId], environment());
  assert.equal(result.exitCode, 64);
  const document = JSON.parse(result.standardOutput);
  assert.deepEqual(document.roots, [{ id: modelId }]);
  assert.deepEqual(document.reached, []);
  assert.equal(document.truncated, true);
  assert.deepEqual(document.truncationReasons, ['root-not-found']);
  assert.ok(document.limitations.some((line: string) => line.startsWith('root-not-found: 1 requested root(s) are not graph nodes and are listed without symbol: 1 Prisma schema/TypedSQL declaration id(s)')));
  assert.ok(!document.limitations.some((line: string) => line.includes('unknown id(s)')));
});

test('깊이 잘림과 root-not-found는 정렬된 이유로 함께 실린다', async () => {
  const result = await runImpactCommand(['--project', fixture, '--max-depth', '1', 'src/lib/jobs.ts#createJob', 'src/nope.ts#missing'], environment());
  assert.equal(result.exitCode, 64);
  const document = JSON.parse(result.standardOutput);
  assert.deepEqual(document.truncationReasons, ['depth', 'root-not-found']);
  assert.ok(document.limitations.includes("root-not-found: 1 requested root(s) are not graph nodes and are listed without symbol: 1 unknown id(s); pass graph node ids from 'tsograph graph --project <root>'"));
});

test('root-not-found 문서도 출력 상한을 넘으면 문서 없이 2다', async () => {
  const hugeRoots = Array.from({ length: 10_000 }, (_, index) => `x.ts#${'m'.repeat(1_700)}${index}`);
  const result = await runReachCommand(['--project', '.', ...hugeRoots], environment({ buildGraph: async () => tinyGraph }));
  assert.equal(result.exitCode, 2);
  assert.equal(result.standardOutput, '');
});

test('주입 그래프: root 밖 진입점은 세지 않고 그래프 limitation은 싣는다', async () => {
  const result = await runReachCommand(['--project', '.', 'a.ts#a'], environment({ buildGraph: async () => tinyGraph }));
  const document = JSON.parse(result.standardOutput);
  assert.deepEqual(document.limitations, [tinyGraph.limitations[0]]);
  const page = JSON.parse((await runReachCommand(['--project', '.', 'a.ts#page'], environment({ buildGraph: async () => tinyGraph }))).standardOutput);
  assert.deepEqual(page.limitations, tinyGraph.limitations);
});

test('잘못된 호출은 64, 읽을 수 없는 프로젝트·과대 출력은 2다', async () => {
  const env = environment({ buildGraph: async () => tinyGraph });
  const reachCases = [[], ['a.ts#a'], ['--project', '.'], ['--project', '.', '--format', 'yaml', 'a'], ['--project', '.', '--max-depth', '0', 'a'],
    ['--project', '.', '--max-reached', 'x', 'a'], ['--project', '.', 'bad\u0001id'], ['--bogus'], ['--project', '.', '--dispatch', 'all', 'a.ts#a'],
    ['--project', '.', ...Array.from({ length: 10_001 }, (_, index) => `i${index}`)]];
  for (const args of reachCases) assert.equal((await runReachCommand(args, env)).exitCode, 64, JSON.stringify(args).slice(0, 80));
  for (const args of [[], ['x'], ['--project', '.', '--format', 'yaml'], ['--nope']]) {
    assert.equal((await runGraphCommand(args, env)).exitCode, 64, JSON.stringify(args));
  }
  assert.equal((await runGraphCommand(['--help'], env)).standardOutput, graphUsage);
  assert.equal((await runReachCommand(['--help'], env)).standardOutput, reachUsage);
  assert.equal((await runImpactCommand(['--help'], env)).standardOutput, impactUsage);
  const missing = await runGraphCommand(['--project', '/nonexistent/tsograph-graph'], env);
  assert.equal(missing.exitCode, 2);
  assert.doesNotMatch(missing.standardError, /nonexistent/u);
  assert.equal((await runReachCommand(['--project', fileURLToPath(import.meta.url), 'a'], env)).exitCode, 2);
  const unsafe = await runGraphCommand(['--project', '.'], environment({
    fileSystem: { ...createNodeFileSystem(), realPath: async () => '/tmp/a\u0085b', status: async () => ({ kind: 'directory', size: 0, modifiedAt: fixedNow }) },
  }));
  assert.equal(unsafe.exitCode, 2);
  const tooLong = render({ text: 'x'.repeat(100) }, 50);
  assert.equal(tooLong.exitCode, 2);
  assert.match(tooLong.standardError, /--max-depth/u);
});

test('분배기가 graph·reach·impact와 도움말을 안다', async () => {
  const env = environment({ buildGraph: async () => tinyGraph });
  assert.match((await runCli(['--help'], env)).standardOutput, /reach {8}Symbols reachable/u);
  assert.match((await runCli(['help', 'impact'], env)).standardOutput, /^Usage: tsograph impact/u);
  assert.equal((await runCli(['graph', '--project', '.'], env)).exitCode, 0);
  assert.equal((await runCli(['reach', '--project', '.', 'a.ts#a'], env)).exitCode, 0);
  assert.equal((await runCli(['impact', '--project', '.', 'a.ts#b'], env)).exitCode, 0);
});

test('unresolvedCalls 상한(1,000,000)을 넘으면 상한으로 싣고 limitation으로 알린다(스냅샷은 정확한 수)', async () => {
  const heavy: CallGraph = {
    ...tinyGraph,
    nodes: tinyGraph.nodes.map((node) => (node.id === 'a.ts#b' ? { ...node, unresolvedCalls: { direct: 2_000_000, bound: 2_000_000 } } : node)),
  };
  const env = environment({ buildGraph: async () => heavy });
  const document = JSON.parse((await runReachCommand(['--project', '.', 'a.ts#a'], env)).standardOutput);
  assert.equal(document.reached[0].unresolvedCalls, 1_000_000);
  assert.ok(document.limitations.includes('unresolved-calls-capped: 1 symbol(s) have more than 1000000 unresolved call sites; unresolvedCalls reports 1000000 for them (the graph snapshot keeps the exact counts)'));
  const snapshot = JSON.parse((await runGraphCommand(['--project', '.'], env)).standardOutput);
  assert.equal(snapshot.nodes.find((node: { id: string }) => node.id === 'a.ts#b').unresolvedCalls.bound, 2_000_000);
  const direct = JSON.parse((await runReachCommand(['--project', '.', '--dispatch', 'candidates', 'a.ts#a'], env)).standardOutput);
  assert.equal(direct.reached[0].unresolvedCalls, undefined);
  assert.ok(!direct.limitations.some((line: string) => line.startsWith('unresolved-calls-capped:')));
});

test('근거 등급을 근사한 문서는 evidence-approximated limitation을 싣는다', () => {
  const document = createTraversalDocument({
    graph: tinyGraph, graphRevision: 'sha256:0', direction: 'dependencies', dispatch: 'candidates',
    roots: { requestedIds: ['a.ts#a'], resolvedIds: ['a.ts#a'], unresolved: new Map() },
    header: { toolVersion: '0', generatedAt: fixedNow, project: '/work/x', revision: undefined },
    result: { reached: [], truncationReasons: [], rootsTruncated: false, evidenceApproximated: true },
  });
  assert.ok(document.limitations.some((line) => line.startsWith('evidence-approximated: ')));
});

test('저장한 실제 그래프는 소스를 지운 뒤에도 재빌드 없이 reach와 impact를 순회한다', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-saved-graph-')));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'package.json'), '{"type":"module"}');
    writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"},"include":["src"]}');
    writeFileSync(join(root, 'src/index.ts'), 'export function start() { return finish(); }\nexport function finish() { return 1; }\n');
    const snapshotResult = await runGraphCommand(['--project', root], environment());
    assert.equal(snapshotResult.exitCode, 0, snapshotResult.standardError);
    const graphFile = join(root, 'graph.json');
    writeFileSync(graphFile, snapshotResult.standardOutput);
    rmSync(join(root, 'src'), { recursive: true });

    let builds = 0;
    const savedEnvironment = environment({ buildGraph: async () => { builds++; throw new Error('must not build'); } });
    const reach = await runReachCommand(['--graph-file', graphFile, 'src/index.ts#start'], savedEnvironment);
    assert.equal(reach.exitCode, 0, reach.standardError);
    const reached = JSON.parse(reach.standardOutput);
    assert.deepEqual(reached.reached.map((row: { symbol: { usr: string } }) => row.symbol.usr), ['src/index.ts#finish']);
    assert.equal(reached.project, root);
    assert.equal('revision' in reached, false);
    assert.equal(reached.graphRevision, JSON.parse(snapshotResult.standardOutput).graphRevision);
    assert.ok(!reached.limitations.some((line: string) => line.startsWith('saved-graph-mode-limitations:')));

    const ndjsonFile = join(root, 'graph.ndjson');
    writeFileSync(ndjsonFile, [...graphOutputChunks(JSON.parse(snapshotResult.standardOutput), 'ndjson')].join(''));
    const ndjsonReach = await runReachCommand(['--graph-file', ndjsonFile, 'src/index.ts#start'], savedEnvironment);
    assert.equal(ndjsonReach.exitCode, 0, ndjsonReach.standardError);
    assert.deepEqual(JSON.parse(ndjsonReach.standardOutput), reached);
    const ndjsonImpact = await runImpactCommand(['--graph-file', ndjsonFile, 'src/index.ts#finish'], savedEnvironment);
    assert.equal(ndjsonImpact.exitCode, 0, ndjsonImpact.standardError);
    assert.deepEqual(JSON.parse(ndjsonImpact.standardOutput).reached
      .map((row: { symbol: { usr: string } }) => row.symbol.usr), ['src/index.ts#start']);

    const legacy = JSON.parse(snapshotResult.standardOutput);
    delete legacy.limitationsByMode;
    writeFileSync(graphFile, JSON.stringify(legacy));
    const legacyReach = await runReachCommand(['--graph-file', graphFile, 'src/index.ts#start'], savedEnvironment);
    assert.ok(JSON.parse(legacyReach.standardOutput).limitations.some((line: string) => line.startsWith('saved-graph-mode-limitations:')));

    const impact = await runImpactCommand(['--graph-file', graphFile, 'src/index.ts#finish'], savedEnvironment);
    assert.equal(impact.exitCode, 0, impact.standardError);
    assert.deepEqual(JSON.parse(impact.standardOutput).reached
      .map((row: { symbol: { usr: string } }) => row.symbol.usr), ['src/index.ts#start']);
    assert.equal(builds, 0);

    const enhanced = JSON.parse(snapshotResult.standardOutput);
    enhanced.revision = 'a'.repeat(40);
    enhanced.limitations = ['snapshot-wide: retained'];
    enhanced.limitationsByMode = {
      direct: ['snapshot-wide: retained', 'direct-only: retained'],
      bound: ['snapshot-wide: retained', 'bound-only: retained'],
      candidates: ['snapshot-wide: retained', 'candidate-only: retained'],
    };
    writeFileSync(graphFile, JSON.stringify(enhanced));
    const candidate = await runReachCommand(
      ['--graph-file', graphFile, '--dispatch', 'candidates', 'src/index.ts#start'], savedEnvironment,
    );
    assert.equal(candidate.exitCode, 0, candidate.standardError);
    const candidateDocument = JSON.parse(candidate.standardOutput);
    assert.equal(candidateDocument.revision, 'a'.repeat(40));
    assert.deepEqual(candidateDocument.limitations,
      ['snapshot-wide: retained', 'candidate-only: retained',
        `saved-graph-input: built by tsograph ${enhanced.tool.version} at ${enhanced.generatedAt}; sources were not re-read; graphRevision verifies topology, not limitation, location or statistics integrity`]);

    const missing = await runReachCommand(['--graph-file', graphFile, 'src/index.ts#missing'], savedEnvironment);
    assert.equal(missing.exitCode, 64);
    assert.deepEqual(JSON.parse(missing.standardOutput).roots, [{ id: 'src/index.ts#missing' }]);

    const exclusive = await runReachCommand(
      ['--project', root, '--graph-file', graphFile, 'src/index.ts#start'], savedEnvironment,
    );
    assert.equal(exclusive.exitCode, 64);
    assert.equal(exclusive.standardOutput, '');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('저장 그래프의 endpoint·revision·duplicate·UTF-8·크기·읽기 실패는 문서 없이 2다', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-invalid-saved-graph-')));
  try {
    const result = await runGraphCommand(['--project', root], environment({ buildGraph: async () => tinyGraph }));
    assert.equal(result.exitCode, 0, result.standardError);
    const base = JSON.parse(result.standardOutput);
    const cases: [string, (document: any) => void, RegExp][] = [
      ['endpoint.json', (document) => { document.edges[0].to = 'a.ts#missing'; }, /endpoint/u],
      ['revision.json', (document) => { document.graphRevision = `sha256:${'0'.repeat(64)}`; }, /graphRevision/u],
      ['duplicate.json', (document) => { document.nodes.push(structuredClone(document.nodes[0])); }, /duplicate/u],
      ['schema.json', (document) => { document.extra = true; }, /tsograph-graph version 1/u],
    ];
    for (const [name, mutate, diagnostic] of cases) {
      const document = structuredClone(base);
      mutate(document);
      const path = join(root, name);
      writeFileSync(path, JSON.stringify(document));
      const loaded = await runReachCommand(['--graph-file', path, 'a.ts#a'], environment());
      assert.equal(loaded.exitCode, 2, name);
      assert.equal(loaded.standardOutput, '', name);
      assert.match(loaded.standardError, diagnostic, name);
      assert.doesNotMatch(loaded.standardError, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
    }

    const invalidUtf8 = join(root, 'invalid-utf8.json');
    writeFileSync(invalidUtf8, new Uint8Array([0xff]));
    const utf8 = await runReachCommand(['--graph-file', invalidUtf8, 'a.ts#a'], environment());
    assert.equal(utf8.exitCode, 2);
    assert.equal(utf8.standardOutput, '');
    assert.match(utf8.standardError, /UTF-8/u);

    const unreadable = await runReachCommand(['--graph-file', join(root, 'missing.json'), 'a.ts#a'], environment());
    assert.equal(unreadable.exitCode, 2);
    assert.equal(unreadable.standardOutput, '');
    assert.match(unreadable.standardError, /readable saved graph file/u);

    let read = false;
    const bounded = environment({ fileSystem: {
      realPath: async () => '/virtual/graph.json',
      status: async () => ({ kind: 'file' as const, size: 128 * 1024 * 1024 + 1, modifiedAt: fixedNow }),
      readBytes: async () => { read = true; return new Uint8Array(); },
      listDirectory: async () => [],
    } });
    const oversized = await runReachCommand(['--graph-file', 'graph.json', 'a.ts#a'], bounded);
    assert.equal(oversized.exitCode, 2);
    assert.equal(oversized.standardOutput, '');
    assert.match(oversized.standardError, /134217728 bytes/u);
    assert.equal(read, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('금지 문자 이름 파일이 있는 프로젝트의 graph 출력도 reach --graph-file로 다시 읽힌다', {
  skip: process.platform === 'win32',
}, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-unsafe-graph-')));
  try {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'package.json'), '{"private":true}');
    writeFileSync(join(root, 'src/index.ts'), 'export function start() { return finish(); }\nexport function finish() { return 1; }\n');
    writeFileSync(join(root, 'src/a\u001bb.ts'), 'export function hidden() { return 1; }\n');
    // 저장소 @types/node를 읽지 않는 설정이다(검사와 무관한 Program 비용).
    writeFileSync(join(root, 'tsconfig.json'), ambientTypesFreeConfig);
    const snapshot = await runGraphCommand(['--project', root], environment());
    assert.equal(snapshot.exitCode, 0, snapshot.standardError);
    const graphFile = join(root, 'graph.json');
    writeFileSync(graphFile, snapshot.standardOutput);
    const reach = await runReachCommand(['--graph-file', graphFile, 'src/index.ts#start'], environment());
    assert.equal(reach.exitCode, 0, reach.standardError);
    const document = JSON.parse(reach.standardOutput);
    assert.deepEqual(document.reached.map((row: { symbol: { usr: string } }) => row.symbol.usr), ['src/index.ts#finish']);
    assert.ok(document.limitations.some((line: string) => line.startsWith('unsafe-names: 1 file or directory name(s)')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


/** 부분 선언 출력은 저장 성공과 의미 분석 완료를 구분해 알린다. */
test('declaration-only graph warns in stderr for JSON and NDJSON, streamed and in-memory', async () => {
  const graph = { ...tinyGraph, limitations: ['analysis-partial: declaration-only; semantic edges unavailable'] };
  for (const format of ['json', 'ndjson']) {
    for (const streaming of [false, true]) {
      const chunks: string[] = [];
      const result = await runGraphCommand(['--project', '.', '--format', format], environment({
        buildGraph: async () => graph,
        ...(streaming ? { graphOutput: async (chunk: string) => { chunks.push(chunk); } } : {}),
      }));
      assert.equal(result.exitCode, 0, 'output write contract is retained');
      assert.match(result.standardError, /partial declaration-only graph; semantic dependency edges were not analyzed/);
      assert.ok((streaming ? chunks.join('') : result.standardOutput).includes('analysis-partial: declaration-only;'));
    }
  }
  const zeroEdges = await runGraphCommand(['--project', '.'], environment({ buildGraph: async () => ({ ...tinyGraph, edges: [], limitations: [] }) }));
  assert.equal(zeroEdges.standardError, '', 'zero edges without a real partial diagnostic do not trigger a warning');
});

/** 저장에 성공한 bounded 그래프도 전체 의미 분석 완료로 보이지 않게 한다. */
test('bounded semantic graph reports its proof-budget partial status in every output path', async () => {
  const graph = { ...tinyGraph, limitations: ['analysis-partial: bounded-function-bindings; effect proof cap reached'] };
  for (const format of ['json', 'ndjson']) for (const streaming of [false, true]) {
    const chunks: string[] = [];
    const result = await runGraphCommand(['--project', '.', '--format', format], environment({ buildGraph: async () => graph,
      ...(streaming ? { graphOutput: async (chunk: string) => { chunks.push(chunk); } } : {}),
    }));
    assert.equal(result.exitCode, 0);
    assert.match(result.standardError, /partial bounded semantic graph/);
    assert.ok((streaming ? chunks.join('') : result.standardOutput).includes('analysis-partial: bounded-function-bindings;'));
  }
});

/**
 * 합성 프로젝트를 임시 디렉터리에 쓴다.
 *
 * @param files 프로젝트 기준 경로와 내용
 * @returns 실제 경로로 푼 프로젝트 루트
 */
function writeSyntheticProject(files: Readonly<Record<string, string>>): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-roundtrip-')));
  writeFileSync(join(root, 'package.json'), '{"type":"module"}');
  writeFileSync(join(root, 'tsconfig.json'), '{"compilerOptions":{"target":"ES2022"},"include":["*.ts"]}');
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text);
  return root;
}

test('저장에 성공한 그래프는 경로에 #가 있어도 JSON과 NDJSON 모두 다시 읽힌다', async () => {
  // 예전에는 id의 첫 `#`를 파일 경계로 보아, `#entry.ts`가 하나만 있어도 다른 루트 질의까지 파일 전체를 거부했다.
  const root = writeSyntheticProject({
    'index.ts': "import { enter } from './#entry.ts';\nexport function start() { return enter(); }\n",
    '#entry.ts': 'export function enter() { return leaf(); }\nfunction leaf() { return 1; }\n',
    'a#b.ts': 'export function mid() { return 1; }\n',
  });
  try {
    for (const format of ['json', 'ndjson']) {
      const saved = await runGraphCommand(['--project', root, '--format', format], environment());
      assert.equal(saved.exitCode, 0, saved.standardError);
      const graphFile = join(root, `graph.${format}`);
      writeFileSync(graphFile, saved.standardOutput);
      const savedEnvironment = environment({ buildGraph: async () => { throw new Error('must not build'); } });
      const reach = await runReachCommand(['--graph-file', graphFile, 'index.ts#start'], savedEnvironment);
      assert.equal(reach.exitCode, 0, reach.standardError);
      assert.deepEqual(JSON.parse(reach.standardOutput).reached.map((row: { symbol: { usr: string } }) => row.symbol.usr),
        ['#entry.ts#enter', '#entry.ts#leaf']);
      // `#`로 시작하는 경로의 심볼도 루트로 쓸 수 있고, 가운데 `#`가 든 경로도 그대로 읽힌다.
      const impact = await runImpactCommand(['--graph-file', graphFile, '#entry.ts#leaf'], savedEnvironment);
      assert.equal(impact.exitCode, 0, impact.standardError);
      assert.deepEqual(JSON.parse(impact.standardOutput).reached.map((row: { symbol: { usr: string } }) => row.symbol.usr),
        ['#entry.ts#enter', 'index.ts#start']);
      const middle = await runReachCommand(['--graph-file', graphFile, 'a#b.ts#mid'], savedEnvironment);
      assert.equal(middle.exitCode, 0, middle.standardError);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('다시 읽지 못할 만큼 긴 심볼 id는 저장 단계에서 이름 없이 거부하고, 한도 안의 id는 왕복한다', async () => {
  // 예전에는 8,192자를 넘는 id도 종료 코드 0으로 저장한 뒤, 같은 CLI가 그 파일을 유효하지 않은 노드라며 거부했다.
  const longName = `f${'a'.repeat(8_199)}`;
  const fits = `g${'b'.repeat(8_192 - 'index.ts#'.length - 1)}`;
  const tooLong = writeSyntheticProject({ 'index.ts': `export function ${longName}() { return 1; }\n` });
  const withinLimit = writeSyntheticProject({ 'index.ts': `export function ${fits}() { return 1; }\n` });
  try {
    for (const format of ['json', 'ndjson']) {
      const refused = await runGraphCommand(['--project', tooLong, '--format', format], environment());
      assert.equal(refused.exitCode, 2);
      assert.equal(refused.standardOutput, '');
      assert.match(refused.standardError, /longer than 8192 characters/u);
      assert.ok(!refused.standardError.includes('aaaa'), '오류 문구에 소스의 이름을 담지 않는다');
      const streamed: string[] = [];
      const refusedStream = await runGraphCommand(['--project', tooLong, '--format', format],
        environment({ graphOutput: async (chunk) => { streamed.push(chunk); } }));
      assert.equal(refusedStream.exitCode, 2);
      assert.deepEqual(streamed, [], '거부한 그래프는 한 조각도 쓰지 않는다');

      const saved = await runGraphCommand(['--project', withinLimit, '--format', format], environment());
      assert.equal(saved.exitCode, 0, saved.standardError);
      const graphFile = join(withinLimit, `graph.${format}`);
      writeFileSync(graphFile, saved.standardOutput);
      const reach = await runReachCommand(['--graph-file', graphFile, `index.ts#${fits}`], environment());
      assert.equal(reach.exitCode, 0, reach.standardError);
    }
  } finally {
    rmSync(tooLong, { recursive: true, force: true });
    rmSync(withinLimit, { recursive: true, force: true });
  }
});

/**
 * 합성 프로젝트를 만들어 실행한다.
 *
 * @param files 경로 → 내용
 * @param run 실행할 검사
 */
async function withFiles(files: Record<string, string>, run: (project: string) => Promise<void>): Promise<void> {
  const project = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-graph-routes-')));
  try {
    for (const [path, content] of Object.entries(files)) writeFileSync(join(project, path), content);
    await run(project);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
}

test('라우트로 확정하지 못한 등록이 있으면 graph·reach·impact가 entry-points 한계로 알린다', async () => {
  // Astra M06: 핸들러에 진입점 표식이 없는 이유가 어디에도 없었다.
  const files = (app: string): Record<string, string> => ({
    'package.json': JSON.stringify({ name: 'fixture', private: true, dependencies: { express: '5.1.0' } }),
    'tsconfig.json': ambientTypesFreeConfig,
    'app.ts': `import express from 'express';\nconst app = express();\nexport function sendOK(r: any) { r.send('ok'); }\nfunction handle(req: any, res: any) { sendOK(res); }\n${app}\n`,
  });
  const entryPoints = (output: string): string[] => (JSON.parse(output) as { limitations: string[] }).limitations.filter((line) => line.startsWith('entry-points: '));
  await withFiles(files("app.use('/ok', handle);"), async (project) => {
    const graph = await runGraphCommand(['--project', project], environment());
    assert.equal(entryPoints(graph.standardOutput).length, 1, graph.standardOutput);
    assert.match(entryPoints(graph.standardOutput)[0]!, /^entry-points: some HTTP handlers may lack the route-handler mark: 1 registration\(s\) of /u);
    for (const dispatch of ['direct', 'bound', 'candidates']) {
      const args = ['--project', project, '--dispatch', dispatch, '--entry-points', 'app.ts#sendOK'];
      const impact = await runImpactCommand(args, environment());
      assert.deepEqual(entryPoints(impact.standardOutput), entryPoints(graph.standardOutput), dispatch);
      assert.deepEqual(entryPoints((await runReachCommand(args, environment())).standardOutput), entryPoints(graph.standardOutput), dispatch);
      // 확정하지 못한 핸들러를 진입점으로 올리지는 않는다.
      const handler = JSON.parse(impact.standardOutput).reached.find((row: any) => row.symbol.usr === 'app.ts#handle');
      assert.equal(handler.symbol.entries, undefined, dispatch);
    }
  });
  // 대조군: 순서나 경로만 모르는 선언은 표식이 있으므로 한계가 없다.
  for (const app of ["app.get('/ok', handle);", 'declare const p: string;\napp.get(p, handle);', "setTimeout(() => { app.get('/ok', handle); }, 1);"]) {
    await withFiles(files(app), async (project) => {
      const graph = JSON.parse((await runGraphCommand(['--project', project], environment())).standardOutput);
      assert.deepEqual(graph.nodes.find((node: any) => node.id === 'app.ts#handle').entries, ['route-handler'], app);
      assert.deepEqual(entryPoints(JSON.stringify(graph)), [], app);
    });
  }
});

test('Koa register()의 method 변수에 GET이 없으면 cron 경로와 같아도 scheduled가 아니다', async () => {
  // Astra H04: method를 모르는 ANY로 내서 미들웨어·POST 전용 레이어가 예약 진입점이 됐다.
  for (const [verbs, expected] of [['[]', undefined], ["['POST']", ['route-handler']], ["['GET']", ['route-handler', 'scheduled']]] as const) {
    await withFiles({
      'package.json': JSON.stringify({ name: 'fixture', private: true, dependencies: { koa: '3.0.0', '@koa/router': '15.1.0' } }),
      'tsconfig.json': ambientTypesFreeConfig,
      'vercel.json': '{"crons":[{"path":"/never","schedule":"0 0 * * *"}]}',
      'app.ts': `import Koa from 'koa';\nimport Router from '@koa/router';\nconst app = new Koa();\nconst r = new Router();\nfunction h(ctx: any) { ctx.body = 'x'; }\nconst verbs: string[] = ${verbs};\nr.register('/never', verbs, h);\napp.use(r.routes());\n`,
    }, async (project) => {
      const graph = JSON.parse((await runGraphCommand(['--project', project], environment())).standardOutput);
      assert.deepEqual(graph.nodes.find((node: any) => node.id === 'app.ts#h').entries, expected, verbs);
    });
  }
});
