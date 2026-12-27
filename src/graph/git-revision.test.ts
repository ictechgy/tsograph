import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { linkToDevZero, makeFifo, runNodeGuarded } from '../cli/testing.test.ts';
import { isSafeReferenceName, readGitRevision } from './git-revision.ts';

const sha = 'a'.repeat(40);
const other = 'b'.repeat(40);

/**
 * 임시 디렉터리에 파일을 만들고 콜백 뒤 지운다.
 *
 * @param files 상대 경로 → 내용
 * @param body 콜백
 */
function withFiles(files: Record<string, string>, body: (root: string) => void): void {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-git-')));
  try {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), content);
    }
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('HEAD의 loose ref·packed-refs·분리 HEAD를 읽는다', () => {
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/main\n', 'p/.git/refs/heads/main': `${sha}\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), sha);
  });
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/main\n', 'p/.git/packed-refs': `# pack\n${other} refs/heads/dev\n${sha} refs/heads/main\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), sha);
  });
  withFiles({ 'p/.git/HEAD': `${sha}\n` }, (root) => assert.equal(readGitRevision(join(root, 'p')), sha));
});

test('worktree의 gitdir·commondir를 따라가고, 저장소가 없거나 깨졌으면 undefined다', () => {
  withFiles({
    'p/.git': 'gitdir: ../repo/.git/worktrees/p\n',
    'repo/.git/worktrees/p/HEAD': 'ref: refs/heads/feature\n',
    'repo/.git/worktrees/p/commondir': '../..\n',
    'repo/.git/worktrees/p/gitdir': '../../../../p/.git\n',
    'repo/.git/refs/heads/feature': `${other}\n`,
  }, (root) => assert.equal(readGitRevision(join(root, 'p')), other));
  withFiles({ 'p/x.txt': '' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git/HEAD': 'garbage' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/none\n' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git/x': '' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git': 'not a pointer' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
});

test('옛 git의 symlink HEAD는 링크 글자를 ref 이름으로만 읽는다', { skip: process.platform === 'win32' }, () => {
  withFiles({ 'p/.git/refs/heads/main': `${sha}\n` }, (root) => {
    symlinkSync('refs/heads/main', join(root, 'p/.git/HEAD'));
    assert.equal(readGitRevision(join(root, 'p')), sha);
  });
  // 링크가 프로젝트 밖 파일을 가리키면 그 내용을 읽지 않는다.
  withFiles({ 'p/.git/x': '', 'outside/token': `${sha}\n` }, (root) => {
    symlinkSync('../../outside/token', join(root, 'p/.git/HEAD'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
});

test('HEAD의 ref 이름이 git 디렉터리 밖으로 풀리면 읽지 않는다', () => {
  // Devin TSOGRAPH-C1: `refs/../../../outside/secret_token`이 프로젝트 밖 16진 파일을 revision으로 내보냈다.
  withFiles({ 'p/.git/HEAD': 'ref: refs/../../../outside/secret_token\n', 'outside/secret_token': `${sha}\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/../../../../outside/secret_token\n', 'outside/secret_token': `${sha}\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  for (const name of [
    'refs/..', 'refs/./x', 'refs//x', 'refs/x/', 'refs/a\\b', 'refs/a\u0001b', 'refs/.hidden', 'refs/a..b', 'refs/x.lock',
    'refs/x.', 'refs/a b', 'refs/a:b', 'refs/a@{b', 'refs/', 'heads/main', '/refs/heads/main', 'refs/a\u007fb',
  ]) assert.equal(isSafeReferenceName(name), false, JSON.stringify(name));
  for (const name of ['refs/heads/main', 'refs/heads/feature/a-b_c.d', 'refs/remotes/origin/HEAD', 'refs/heads/한글']) {
    assert.equal(isSafeReferenceName(name), true, name);
  }
});

test('.git·HEAD·ref·packed-refs·중간 디렉터리가 symlink면 따라가지 않는다', { skip: process.platform === 'win32' }, () => {
  // `.git` 자체가 링크
  withFiles({ 'real/HEAD': `${sha}\n`, 'p/x.txt': '' }, (root) => {
    symlinkSync(join(root, 'real'), join(root, 'p/.git'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  // loose ref 파일이 프로젝트 밖 파일로 가는 링크
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/main\n', 'p/.git/refs/heads/x': '', 'outside/token': `${sha}\n` }, (root) => {
    symlinkSync(join(root, 'outside/token'), join(root, 'p/.git/refs/heads/main'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  // 중간 디렉터리 `refs/heads`가 프로젝트 밖 디렉터리로 가는 링크
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/main\n', 'p/.git/refs/x': '', 'outside/main': `${sha}\n` }, (root) => {
    symlinkSync(join(root, 'outside'), join(root, 'p/.git/refs/heads'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  // packed-refs가 프로젝트 밖 파일로 가는 링크
  withFiles({ 'p/.git/HEAD': 'ref: refs/heads/main\n', 'outside/packed': `${sha} refs/heads/main\n` }, (root) => {
    symlinkSync(join(root, 'outside/packed'), join(root, 'p/.git/packed-refs'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  // `.git` 포인터 파일이 링크
  withFiles({ 'p/x.txt': '', 'pointer': 'gitdir: ../real\n', 'real/HEAD': `${sha}\n` }, (root) => {
    symlinkSync(join(root, 'pointer'), join(root, 'p/.git'));
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
});

test('프로젝트 밖 gitdir는 이 프로젝트를 되가리킬 때만 쓰고, commondir는 worktrees 구조일 때만 쓴다', () => {
  // 되가리킴이 없는 다른 저장소의 HEAD는 읽지 않는다.
  withFiles({ 'p/.git': 'gitdir: ../victim/.git\n', 'victim/.git/HEAD': `${sha}\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), undefined);
  });
  // 다른 작업 트리를 가리키는 worktree 관리 디렉터리도 쓰지 않는다.
  withFiles({
    'p/.git': 'gitdir: ../repo/.git/worktrees/q\n',
    'q/.git': 'gitdir: ../repo/.git/worktrees/q\n',
    'repo/.git/worktrees/q/HEAD': `${sha}\n`,
    'repo/.git/worktrees/q/gitdir': '../../../../q/.git\n',
  }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), undefined);
    assert.equal(readGitRevision(join(root, 'q')), sha);
  });
  // submodule·분리 git 디렉터리는 core.worktree로 되가리킨다.
  withFiles({
    'super/sub/.git': 'gitdir: ../.git/modules/sub\n',
    'super/.git/modules/sub/HEAD': 'ref: refs/heads/main\n',
    'super/.git/modules/sub/refs/heads/main': `${other}\n`,
    'super/.git/modules/sub/config': '[core]\n\tbare = false\n\tworktree = ../../../sub\n[remote "origin"]\n\tworktree = /nowhere\n',
  }, (root) => assert.equal(readGitRevision(join(root, 'super/sub')), other));
  withFiles({
    'p/.git': 'gitdir: ../store\n',
    'store/HEAD': `${sha}\n`,
    'store/config': '[core]\n\tworktree = "../elsewhere"\n',
    'elsewhere/x': '',
  }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  // 프로젝트 안 gitdir는 되가리킴 없이 쓴다.
  withFiles({ 'p/.git': 'gitdir: meta\n', 'p/meta/HEAD': `${sha}\n` }, (root) => {
    assert.equal(readGitRevision(join(root, 'p')), sha);
  });
  // commondir가 worktrees 구조의 공용 디렉터리가 아니면 그 아래 ref를 읽지 않는다.
  withFiles({
    'p/.git/HEAD': 'ref: refs/heads/main\n',
    'p/.git/commondir': '../../outside\n',
    'outside/refs/heads/main': `${sha}\n`,
    'outside/packed-refs': `${sha} refs/heads/main\n`,
  }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({
    'p/.git': 'gitdir: ../repo/.git/worktrees/p\n',
    'repo/.git/worktrees/p/HEAD': 'ref: refs/heads/main\n',
    'repo/.git/worktrees/p/gitdir': '../../../../p/.git\n',
    'repo/.git/worktrees/p/commondir': '../../../../outside\n',
    'outside/refs/heads/main': `${sha}\n`,
  }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  // 프로젝트 디렉터리 이름이 worktrees여도 부모 디렉터리를 공용 디렉터리로 쓰지 않는다.
  withFiles({
    'worktrees/.git/HEAD': 'ref: refs/heads/main\n',
    'worktrees/.git/commondir': '../..\n',
    'refs/heads/main': `${sha}\n`,
  }, (root) => assert.equal(readGitRevision(join(root, 'worktrees')), undefined));
  // 제어 문자가 든 포인터와 없는 gitdir는 저장소 없음이다.
  withFiles({ 'p/.git': 'gitdir: ../no\u0001where\n' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git': 'gitdir: ../nowhere\n' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
  withFiles({ 'p/.git': 'gitdir: ../file\n', 'file': '' }, (root) => assert.equal(readGitRevision(join(root, 'p')), undefined));
});

test('실제 git이 만든 worktree·submodule의 HEAD를 읽고 되가리킴 없는 분리 git 디렉터리는 읽지 않는다', (context) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-git-real-')));
  try {
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
    const env = { ...inherited, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
    const git = (cwd: string, args: readonly string[]): string => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    try {
      git(root, ['--version']);
    } catch {
      context.skip('git is not available');
      return;
    }
    mkdirSync(join(root, 'main'));
    git(join(root, 'main'), ['init', '-q', '--template=']);
    writeFileSync(join(root, 'main/a.txt'), 'a');
    git(join(root, 'main'), ['add', 'a.txt']);
    git(join(root, 'main'), ['commit', '-q', '-m', 'one']);
    const commit = git(join(root, 'main'), ['rev-parse', 'HEAD']);
    git(join(root, 'main'), ['worktree', 'add', '-q', '-b', 'side', join(root, 'side')]);
    assert.equal(readGitRevision(join(root, 'main')), commit);
    assert.equal(readGitRevision(join(root, 'side')), commit);
    // submodule의 git 디렉터리는 상위 저장소 `.git/modules` 아래에 있고 core.worktree로 되가리킨다.
    mkdirSync(join(root, 'super'));
    git(join(root, 'super'), ['init', '-q', '--template=']);
    git(join(root, 'super'), ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', join(root, 'main'), 'sub']);
    assert.equal(readGitRevision(join(root, 'super/sub')), commit);
    // `--separate-git-dir`는 되가리킴을 남기지 않는다. 프로젝트 밖 임의 디렉터리와 구분할 수 없어 revision을 내지 않는다.
    mkdirSync(join(root, 'separate'));
    git(join(root, 'separate'), ['init', '-q', '--template=', `--separate-git-dir=${join(root, 'store')}`]);
    writeFileSync(join(root, 'separate/b.txt'), 'b');
    git(join(root, 'separate'), ['add', 'b.txt']);
    git(join(root, 'separate'), ['commit', '-q', '-m', 'two']);
    assert.equal(readGitRevision(join(root, 'separate')), undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('FIFO·장치 링크인 .git·HEAD·commondir·ref·packed-refs는 기다리거나 끝없이 읽지 않고 revision 없음이다', {
  skip: process.platform === 'win32',
}, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tsograph-git-special-')));
  try {
    for (const name of ['a', 'b', 'c', 'd']) mkdirSync(join(root, name, '.git/refs/heads'), { recursive: true });
    mkdirSync(join(root, 'e'));
    makeFifo(join(root, 'a/.git/HEAD'));
    linkToDevZero(join(root, 'b/.git/HEAD'));
    writeFileSync(join(root, 'c/.git/HEAD'), 'ref: refs/heads/main\n');
    makeFifo(join(root, 'c/.git/commondir'));
    writeFileSync(join(root, 'd/.git/HEAD'), 'ref: refs/heads/main\n');
    linkToDevZero(join(root, 'd/.git/refs/heads/main'));
    makeFifo(join(root, 'd/.git/packed-refs'));
    makeFifo(join(root, 'e/.git'));
    // 수정 전 코드는 이 입력에서 멈추거나 메모리를 끝없이 쓰므로 감시하는 자식 프로세스에서 읽는다.
    const module = new URL('./git-revision.ts', import.meta.url).href;
    const script = `import { readGitRevision } from ${JSON.stringify(module)};\n`
      + 'process.stdout.write(JSON.stringify(process.argv.slice(1).map((project) => readGitRevision(project) ?? null)));';
    const projects = ['a', 'b', 'c', 'd', 'e'].map((name) => join(root, name));
    const result = await runNodeGuarded(['--input-type=module', '-e', script, ...projects]);
    assert.equal(result.stopped, undefined);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [null, null, null, null, null]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
