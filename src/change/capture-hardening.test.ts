/**
 * 병렬 감사(2026-12-26)에서 나온 change 캡처 결함의 회귀 테스트다.
 * git 격리·저장소 루트 고정·시간 상한·배치 blob 읽기·sparse checkout·큰 파일·frozen 경계를 다룬다.
 * fixture는 임시 디렉터리에 합성한 저장소만 쓴다.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';

import { createNodeFileSystem } from '../cli/file-system.ts';
import { runCli } from '../cli/run-cli.ts';
import { CAPTURE_LIMITS, CaptureError, capture, contentDigest } from './capture.ts';
import { captureGitSkip, gitFixture } from './git-fixture.test.ts';
import { analyzeChange, changedFiles } from './impact.ts';

const common = { maxDepth: 128, maxReached: 100_000, dispatch: 'bound' as const, toolVersion: 'test', generatedAt: new Date('2026-12-26T00:00:00Z') };
const posixOnly = process.platform === 'win32' ? 'POSIX shell fixture' : captureGitSkip;

/** 실제 git 위치다. */
function realGit(): string {
  return realpathSync(execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim());
}

/** PATH를 바꾼 채 실행하고 원래 값으로 되돌린다. */
function withPath<T>(entries: readonly string[], run: () => T): T {
  const original = process.env.PATH;
  process.env.PATH = entries.join(delimiter);
  try { return run(); } finally { process.env.PATH = original; }
}

/** 프로젝트 밖 임시 디렉터리를 만들고 콜백(비동기 포함)이 끝난 뒤 지운다. */
async function withOutside(run: (outside: string) => void | Promise<void>): Promise<void> {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-capture-hardening-')));
  try { await run(outside); } finally { rmSync(outside, { recursive: true, force: true }); }
}

/** 호출 인자와 `GIT_*` 환경을 기록한 뒤 실제 git으로 넘기는 실행 파일을 심는다. */
function plantRecordingGit(directory: string, log: string): void {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, 'git'), `#!/bin/sh\nPATH=/usr/bin:/bin\n{ printf 'ARGS %s\\n' "$*"; env | grep '^GIT_' | sed 's/^/ENV /'; } >> '${log}'\nexec '${realGit()}' "$@"\n`, { mode: 0o755 });
}

/** 파일들을 쓰고 한 커밋으로 만든다. */
function commitFiles(repo: ReturnType<typeof gitFixture>, files: Record<string, string | Buffer>, message = 'fixture'): string {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(repo.root, path)), { recursive: true });
    writeFileSync(join(repo.root, path), content);
  }
  repo.git(['add', '-A']);
  repo.git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', message]);
  return repo.git(['rev-parse', 'HEAD']).toString('ascii').trim();
}

test('현재 디렉터리 하위 어디에 있는 git도 고르지 않는다 (Devin TSOGRAPH-M1)', { skip: posixOnly }, async () => {
  const repo = gitFixture();
  const originalDirectory = process.cwd();
  try {
    await withOutside((outside) => {
      writeFileSync(join(repo.root, 'main.ts'), 'export const main = 1;\n');
      const log = join(outside, 'log');
      const nested = join(outside, 'workspace', 'tools', 'bin');
      plantRecordingGit(nested, log);
      process.chdir(join(outside, 'workspace'));
      assert.throws(() => withPath([nested], () => capture(repo.root)),
        (error: unknown) => error instanceof CaptureError && /trusted Git executable unavailable/u.test(error.message));
      assert.ok(withPath([nested, dirname(realGit())], () => capture(repo.root)).files.has('main.ts'));
      assert.equal(existsSync(log), false);
      // 현재 디렉터리 밖이면 같은 실행 파일을 고른다(대조군).
      process.chdir(originalDirectory);
      assert.ok(withPath([nested], () => capture(repo.root)).files.has('main.ts'));
      assert.equal(existsSync(log), true);
    });
  } finally {
    process.chdir(originalDirectory);
    repo.close();
  }
});

test('git 호출마다 전송 프로토콜·시스템 설정·hook·fsmonitor를 끄고 상속된 GIT_*를 지운다 (Opus L3, Astra M16)', { skip: posixOnly }, async () => {
  const repo = gitFixture();
  const inheritedDirectory = process.env.GIT_DIR;
  try {
    await withOutside((outside) => {
      const commit = commitFiles(repo, { 'main.ts': 'export const main = 1;\n' });
      const log = join(outside, 'log');
      plantRecordingGit(join(outside, 'bin'), log);
      process.env.GIT_DIR = join(outside, 'elsewhere');
      withPath([join(outside, 'bin')], () => capture(repo.root, commit));
      const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean);
      const calls = lines.filter((line) => line.startsWith('ARGS '));
      assert.ok(calls.length >= 3);
      for (const call of calls) {
        for (const option of ['--no-lazy-fetch', '-c core.fsmonitor=false', '-c core.hooksPath=/dev/null', '-c protocol.allow=never']) {
          assert.ok(call.includes(option), `${option}: ${call}`);
        }
      }
      const environment = new Set(lines.filter((line) => line.startsWith('ENV ')).map((line) => line.slice(4)));
      for (const entry of ['GIT_ALLOW_PROTOCOL=', 'GIT_CONFIG_NOSYSTEM=1', 'GIT_NO_LAZY_FETCH=1', 'GIT_OPTIONAL_LOCKS=0', 'GIT_TERMINAL_PROMPT=0',
        `GIT_CEILING_DIRECTORIES=${dirname(repo.root)}`]) assert.ok(environment.has(entry), entry);
      assert.ok(![...environment].some((entry) => entry.startsWith('GIT_DIR=')));
    });
  } finally {
    if (inheritedDirectory === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = inheritedDirectory;
    repo.close();
  }
});

test('하위 디렉터리의 빈 .git으로 부모 저장소를 캡처하지 않는다 (Fable L3)', { skip: captureGitSkip }, () => {
  const repo = gitFixture();
  try {
    const commit = commitFiles(repo, { 'sub/a.ts': 'export const a = 1;\n' });
    mkdirSync(join(repo.root, 'sub', '.git'));
    for (const revision of [commit, undefined]) {
      assert.throws(() => capture(join(repo.root, 'sub'), revision), (error: unknown) => error instanceof CaptureError);
    }
    assert.ok(capture(repo.root, commit).files.has('sub/a.ts'));
  } finally { repo.close(); }
});

test('SIGTERM을 무시하는 git도 캡처 시간 상한에서 끝난다 (Astra M16)', { skip: posixOnly }, async () => {
  const repo = gitFixture();
  try {
    await withOutside((outside) => {
      writeFileSync(join(repo.root, 'main.ts'), 'export const main = 1;\n');
      mkdirSync(join(outside, 'bin'));
      // SIGTERM을 무시한 채 20초를 버틴다. exec로 바꿔 셸 아래에 남는 손자 프로세스가 없게 한다.
      writeFileSync(join(outside, 'bin', 'git'), "#!/bin/sh\nPATH=/usr/bin:/bin\ntrap '' TERM\nexec sleep 20\n", { mode: 0o755 });
      const started = Date.now();
      assert.throws(() => withPath([join(outside, 'bin')], () => capture(repo.root, undefined, { deadlineMilliseconds: 400 })),
        (error: unknown) => error instanceof CaptureError && /time budget/u.test(error.message));
      assert.ok(Date.now() - started < 10_000, `elapsed ${Date.now() - started}ms`);
      // 이미 지난 상한은 git을 띄우지 않는다.
      assert.throws(() => withPath([join(outside, 'bin')], () => capture(repo.root, undefined, { deadlineMilliseconds: 0 })),
        (error: unknown) => error instanceof CaptureError && /time budget/u.test(error.message));
    });
  } finally { repo.close(); }
});

test('blob은 파일 수와 무관하게 cat-file --batch 한 번으로 읽고 같은 id는 다시 읽지 않는다 (Fable M7, Opus M4)', { skip: posixOnly }, async () => {
  const repo = gitFixture();
  try {
    await withOutside(async (outside) => {
      const files: Record<string, string> = {};
      for (let index = 0; index < 1500; index++) files[`src/dir${index % 30}/file${index}.ts`] = `export const value${index} = ${index};\n`;
      // 같은 내용의 파일 둘은 blob 하나다.
      files['same/a.ts'] = 'export const same = 1;\n';
      files['same/b.txt'] = 'export const same = 1;\n';
      const base = commitFiles(repo, files);
      const head = commitFiles(repo, { 'src/dir0/file0.ts': 'export const value0 = -1;\n' }, 'edit');
      const log = join(outside, 'log');
      plantRecordingGit(join(outside, 'bin'), log);
      const started = Date.now();
      const { before, after } = withPath([join(outside, 'bin')], () => {
        const blobs = new Map<string, Buffer>();
        return { before: capture(repo.root, base, { blobs }), after: capture(repo.root, head, { blobs }), blobs };
      });
      const elapsed = Date.now() - started;
      assert.equal(before.files.size, 1502);
      assert.equal(after.files.get('src/dir0/file0.ts')!.toString(), 'export const value0 = -1;\n');
      assert.equal(before.files.get('src/dir7/file7.ts')!.toString(), 'export const value7 = 7;\n');
      assert.deepEqual(changedFiles(before, after).map((row) => row.path), ['src/dir0/file0.ts']);
      const calls = readFileSync(log, 'utf8').split('\n').filter((line) => line.startsWith('ARGS '));
      // 캡처 하나는 show-toplevel·rev-parse·ls-tree·cat-file 네 번이다. 파일 수만큼 늘지 않는다.
      assert.equal(calls.length, 8, calls.join('\n'));
      assert.equal(calls.filter((line) => line.includes('cat-file --batch')).length, 2);
      assert.ok(elapsed < 20_000, `elapsed ${elapsed}ms`);
      // 실제 CLI도 같은 저장소를 끝까지 분석한다.
      const report = await analyzeChange({ ...common, project: repo.root, base, head });
      assert.deepEqual(report.changes.map((row) => row.path), ['src/dir0/file0.ts']);
      assert.ok(report.cost.preparationMilliseconds < 20_000);
    });
  } finally { repo.close(); }
});

test('sparse checkout이 펼치지 않은 파일은 삭제가 아니고, 작업 트리에서 지운 파일은 삭제다 (Astra H14)', { skip: captureGitSkip }, async () => {
  const repo = gitFixture();
  try {
    const base = commitFiles(repo, {
      'keep/a.ts': 'export function a() { return 1; }\n',
      'keep/gone.ts': 'export function gone() { return 1; }\n',
      'skip/b.ts': 'export function b() { return 1; }\n',
    });
    repo.git(['sparse-checkout', 'set', '--cone', 'keep']);
    assert.equal(existsSync(join(repo.root, 'skip', 'b.ts')), false);
    assert.equal(repo.git(['ls-files', '-t', 'skip/b.ts']).toString().trim(), 'S skip/b.ts');
    const clean = capture(repo.root);
    assert.equal(clean.omitted, 0);
    assert.equal(clean.files.get('skip/b.ts')!.toString(), 'export function b() { return 1; }\n');
    assert.deepEqual(changedFiles(capture(repo.root, base), clean), []);
    const unchanged = await analyzeChange({ ...common, project: repo.root, base });
    assert.deepEqual(unchanged.changes, []);
    assert.equal(unchanged.after.input.omittedFiles, 0);
    assert.equal(unchanged.after.seeds.length, 0);
    // 실제 삭제·미추적 추가·staged 변경은 그대로 보인다.
    rmSync(join(repo.root, 'keep', 'gone.ts'));
    writeFileSync(join(repo.root, 'keep', 'new.ts'), 'export function added() { return 1; }\n');
    writeFileSync(join(repo.root, 'keep', 'a.ts'), 'export function a() { return 2; }\n');
    repo.git(['add', 'keep/a.ts']);
    const report = await analyzeChange({ ...common, project: repo.root, base });
    assert.deepEqual(report.changes.map((row) => [row.path, row.status]), [['keep/a.ts', 'modified'], ['keep/gone.ts', 'deleted'], ['keep/new.ts', 'added']]);
    assert.ok(report.limitations.some((line) => line.includes('skip-worktree')));
  } finally { repo.close(); }
});

test('예산을 넘는 비소스 파일은 생략하고 blob id로 변경을 알리며, 큰 소스는 거부한다 (Fable L1)', { skip: captureGitSkip }, async () => {
  const repo = gitFixture();
  try {
    const big = Buffer.alloc(CAPTURE_LIMITS.fileBytes + 1024, 0x61);
    const base = commitFiles(repo, { 'main.ts': 'export function main() { return 1; }\n', 'assets/big.bin': big });
    const committed = capture(repo.root, base);
    assert.deepEqual([...committed.files.keys()], ['main.ts']);
    assert.equal(committed.omitted, 1);
    assert.equal(committed.unread.get('assets/big.bin'), repo.git(['rev-parse', `${base}:assets/big.bin`]).toString('ascii').trim());
    // 작업 트리의 같은 파일은 같은 blob id로 계산돼 변경이 아니다.
    const working = capture(repo.root);
    assert.equal(working.unread.get('assets/big.bin'), committed.unread.get('assets/big.bin'));
    assert.deepEqual(changedFiles(committed, working), []);
    // 내용이 바뀌면 바이트 없이도 변경으로 나온다.
    big[0] = 0x62;
    writeFileSync(join(repo.root, 'assets', 'big.bin'), big);
    const report = await analyzeChange({ ...common, project: repo.root, base });
    assert.deepEqual(report.changes, [{ path: 'assets/big.bin', status: 'modified', content: 'omitted' }]);
    assert.deepEqual(report.after.unmappedFiles, ['assets/big.bin']);
    assert.equal(report.after.input.omittedFiles, 1);
    assert.ok(report.limitations.some((line) => line.startsWith('oversized-files:')));
    // 예산 안으로 줄면 한쪽만 바이트가 있어도 변경이고, 지우면 삭제다.
    writeFileSync(join(repo.root, 'assets', 'big.bin'), 'small');
    assert.deepEqual(changedFiles(committed, capture(repo.root)), [{ path: 'assets/big.bin', status: 'modified', content: 'omitted' }]);
    rmSync(join(repo.root, 'assets', 'big.bin'));
    assert.deepEqual(changedFiles(committed, capture(repo.root)), [{ path: 'assets/big.bin', status: 'deleted', content: 'omitted' }]);
    // 컴파일러가 읽는 파일이 예산을 넘으면 빼고 분석하지 않고 거부한다(작업 트리·커밋 모두).
    writeFileSync(join(repo.root, 'huge.ts'), Buffer.concat([Buffer.from('export const x = "'), big, Buffer.from('";\n')]));
    assert.throws(() => capture(repo.root), (error: unknown) => error instanceof CaptureError && /per-file byte budget/u.test(error.message));
    const head = commitFiles(repo, {}, 'huge source');
    assert.throws(() => capture(repo.root, head), (error: unknown) => error instanceof CaptureError && /per-file byte budget/u.test(error.message));
    const env = { fileSystem: createNodeFileSystem(), toolVersion: 'test', now: () => common.generatedAt };
    const failed = await runCli(['change-impact', '--project', repo.root, '--base', base, '--head', head], env);
    assert.equal(failed.exitCode, 2);
    assert.match(failed.standardError, /^tsograph: change capture failed: capture per-file byte budget exceeded; /u);
  } finally { repo.close(); }
});

test('change-impact는 CaptureError의 원인을 그대로 알리고 경로 원문은 싣지 않는다 (Fable L1, Opus L4)', { skip: captureGitSkip }, async () => {
  const env = { fileSystem: createNodeFileSystem(), toolVersion: 'test', now: () => common.generatedAt };
  const repo = gitFixture();
  try {
    commitFiles(repo, { 'main.ts': 'export const main = 1;\n' });
    const unknown = await runCli(['change-impact', '--project', repo.root, '--base', 'no-such-revision'], env);
    assert.equal(unknown.exitCode, 2);
    assert.match(unknown.standardError, /^tsograph: change capture failed: Git capture failed \(requires Git 2\.45\+/u);
    assert.ok(!unknown.standardError.includes(repo.root));
    mkdirSync(join(repo.root, 'plain'));
    const plain = await runCli(['change-impact', '--project', join(repo.root, 'plain'), '--base', 'HEAD'], env);
    assert.equal(plain.exitCode, 2);
    assert.match(plain.standardError, /change capture failed: --project must be a Git repository root/u);
    assert.ok(!plain.standardError.includes(repo.root));
  } finally { repo.close(); }
});

test('임시 디렉터리 상위의 node_modules/@types가 있어도 분석을 거부하지 않는다 (Fable M8)', { skip: captureGitSkip }, async () => {
  const repo = gitFixture();
  const original = process.env.TMPDIR;
  try {
    await withOutside(async (outside) => {
      const base = commitFiles(repo, {
        'value.ts': 'export function value() { return 1; }\n',
        'caller.ts': "import { value } from './value'; export function caller() { return value(); }\n",
      });
      writeFileSync(join(repo.root, 'value.ts'), 'export function value() { return 2; }\n');
      const types = join(outside, 'node_modules', '@types', 'node');
      mkdirSync(types, { recursive: true });
      writeFileSync(join(types, 'package.json'), '{"name":"@types/node","version":"0.0.0","types":"index.d.ts"}');
      writeFileSync(join(types, 'index.d.ts'), 'declare const unrelatedAncestorType: number;\n');
      mkdirSync(join(outside, 'node_modules', 'left-pad'));
      writeFileSync(join(outside, 'node_modules', 'left-pad', 'package.json'), '{"name":"left-pad","main":"index.js"}');
      writeFileSync(join(outside, 'node_modules', 'left-pad', 'index.js'), 'module.exports = () => 1;\n');
      process.env.TMPDIR = outside;
      const report = await analyzeChange({ ...common, project: repo.root, base });
      assert.deepEqual(report.changes.map((row) => row.path), ['value.ts']);
      assert.ok(report.before.traversal.reached.some((row) => row.symbol.usr === 'caller.ts#caller'));
      assert.ok(report.after.traversal.reached.some((row) => row.symbol.usr === 'caller.ts#caller'));
    });
  } finally {
    if (original === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = original;
    repo.close();
  }
});

test('현재 디렉터리가 Node 실행 파일을 담고 있어도 그 아래의 git은 고르지 않는다 (재검토 M3)', { skip: posixOnly }, async () => {
  const repo = gitFixture();
  const originalDirectory = process.cwd();
  const originalExecPath = process.execPath;
  try {
    await withOutside((outside) => {
      writeFileSync(join(repo.root, 'main.ts'), 'export const main = 1;\n');
      const log = join(outside, 'log');
      const workspace = join(outside, 'workspace');
      const nested = join(workspace, 'tools', 'bin');
      plantRecordingGit(nested, log);
      // Node를 vendoring한 작업 공간이다. 예전에는 이때 현재 디렉터리 검사를 통째로 건너뛰어 심은 git을 골랐다.
      writeFileSync(join(workspace, 'node'), '');
      process.execPath = join(workspace, 'node');
      process.chdir(workspace);
      assert.throws(() => withPath([nested], () => capture(repo.root)),
        (error: unknown) => error instanceof CaptureError && /trusted Git executable unavailable/u.test(error.message));
      assert.equal(existsSync(log), false);
      // 파일 시스템 루트에서는 모든 경로가 현재 디렉터리 아래라 이 검사를 하지 않는다(저장소 안의 git은 여전히 고르지 않는다).
      process.chdir('/');
      assert.ok(withPath([nested], () => capture(repo.root)).files.has('main.ts'));
      assert.equal(existsSync(log), true);
      mkdirSync(join(repo.root, 'bin'));
      writeFileSync(join(repo.root, 'bin', 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      assert.throws(() => withPath([join(repo.root, 'bin')], () => capture(repo.root)),
        (error: unknown) => error instanceof CaptureError && /trusted Git executable unavailable/u.test(error.message));
    });
  } finally {
    process.execPath = originalExecPath;
    process.chdir(originalDirectory);
    repo.close();
  }
});

test('바이트를 싣지 않은 큰 파일만 바뀌어도 digest가 달라진다 (재검토 M4)', { skip: captureGitSkip }, async () => {
  const repo = gitFixture();
  try {
    const big = Buffer.alloc(CAPTURE_LIMITS.fileBytes + 1024 * 1024, 0x61);
    const base = commitFiles(repo, { 'main.ts': 'export const main = 1;\n', 'data.bin': big });
    const edited = Buffer.from(big);
    edited[edited.length - 1] = 0x62;
    const head = commitFiles(repo, { 'data.bin': edited }, 'asset');
    const before = capture(repo.root, base);
    const after = capture(repo.root, head);
    assert.deepEqual([...before.files.keys()], ['main.ts']);
    assert.deepEqual(changedFiles(before, after), [{ path: 'data.bin', status: 'modified', content: 'omitted' }]);
    // 예전에는 실은 파일(main.ts)만 해시해 두 digest가 같았다.
    assert.notEqual(before.digest, after.digest);
    assert.equal(capture(repo.root, head).digest, after.digest);
    // 작업 트리도 같다: 커밋과 같은 내용이면 같은 digest, 자산에 바이트를 더하면 다른 digest다.
    assert.equal(capture(repo.root).digest, after.digest);
    writeFileSync(join(repo.root, 'data.bin'), Buffer.concat([edited, Buffer.from('x')]));
    const grown = capture(repo.root);
    assert.notEqual(grown.digest, after.digest);
    assert.equal(capture(repo.root).digest, grown.digest);
    // 큰 파일이 없는 캡처의 digest는 실은 파일만으로 정한다(예전 값과 같다).
    assert.equal(contentDigest(before.files), contentDigest(before.files, new Map()));
    assert.notEqual(contentDigest(before.files), before.digest);
    const report = await analyzeChange({ ...common, project: repo.root, base });
    assert.notEqual(report.before.input.contentDigest, report.after.input.contentDigest);
  } finally { repo.close(); }
});

test('목록을 받은 뒤 파일을 읽다가 시간 상한을 넘기면 캡처를 돌려주지 않는다 (재검토 M5)', { skip: posixOnly }, async (t) => {
  const repo = gitFixture();
  try {
    await withOutside((outside) => {
      const files: Record<string, string> = {};
      for (let index = 0; index < 20; index++) files[`src/file${index}.ts`] = `export const value${index} = ${index};\n`;
      const commit = commitFiles(repo, files);
      const log = join(outside, 'log');
      plantRecordingGit(join(outside, 'bin'), log);
      const realNow = Date.now.bind(Date);
      // 심은 git이 그 명령을 기록한 뒤부터 시계를 121초 앞당긴다(명령을 띄우기 전의 남은 시간 계산은 그대로다).
      const jumpAfter = (command: string): void => {
        rmSync(log, { force: true });
        t.mock.method(Date, 'now', () => realNow() + (existsSync(log) && readFileSync(log, 'utf8').includes(`ARGS ${command}`) ? 121_000 : 0));
      };
      const exceeded = (error: unknown): boolean => error instanceof CaptureError && /time budget/u.test(error.message);
      try {
        // 작업 트리: ls-files 뒤에는 git 호출이 없다. 예전에는 파일 읽기가 상한을 넘겨도 20개 파일을 돌려줬다.
        jumpAfter('--no-lazy-fetch -c core.fsmonitor=false -c core.untrackedCache=false -c core.hooksPath=/dev/null -c protocol.allow=never ls-files');
        assert.throws(() => withPath([join(outside, 'bin')], () => capture(repo.root)), exceeded);
        t.mock.restoreAll();
        // 커밋: 마지막 git 호출(cat-file) 뒤, 돌려주기 직전에도 확인한다.
        jumpAfter('--no-lazy-fetch -c core.fsmonitor=false -c core.untrackedCache=false -c core.hooksPath=/dev/null -c protocol.allow=never cat-file');
        assert.throws(() => withPath([join(outside, 'bin')], () => capture(repo.root, commit)), exceeded);
      } finally { t.mock.restoreAll(); }
      // 시계가 그대로면 같은 캡처가 성공한다(대조군).
      assert.equal(withPath([join(outside, 'bin')], () => capture(repo.root)).files.size, 20);
      assert.equal(withPath([join(outside, 'bin')], () => capture(repo.root, commit)).files.size, 20);
    });
  } finally { repo.close(); }
});
