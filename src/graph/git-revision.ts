/**
 * 프로젝트 루트 git 저장소의 HEAD 커밋을 읽는다(`revision`).
 *
 * git을 실행하지 않고 `.git`의 HEAD·ref 파일만 읽는다. 작업 트리 변경은 반영하지 않으므로 그래프 내용
 * 신원은 `graphRevision`(내용 해시)이 맡고, `revision`은 어느 커밋에서 분석했는지 알리는 정보다.
 * `.git`이 파일이면(worktree·submodule) `gitdir:`를 따라가고, ref는 gitdir → commondir → packed-refs 순으로 찾는다.
 *
 * 분석 대상 저장소는 믿지 않는다. `.git` 안의 글자(HEAD의 ref 이름, `gitdir:`, `commondir`)와 symlink가 프로젝트
 * 밖 파일을 가리키게 만들 수 있고, 그 파일이 16진 40·64자면 내용이 `revision`으로 새어 나간다. 그래서
 * (1) ref 이름은 git이 받는 모양만 받고, (2) 메타데이터 파일은 symlink를 따라가지 않으며 중간 디렉터리도 symlink면
 * 읽지 않고, (3) 프로젝트 밖 git 디렉터리는 그 디렉터리가 이 프로젝트를 되가리킬 때만 쓰며, (4) commondir는
 * `<common>/worktrees/<name>` 구조의 `<common>`일 때만 쓴다.
 */

import { lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { readBoundedFileBytes } from './bounded-config-reader.ts';

/** 커밋 id 형식(SHA-1 40자, SHA-256 64자)이다. */
const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** HEAD·ref·packed-refs·commondir·`.git` 포인터 파일 하나의 최대 byte 수다. */
const MAX_GIT_METADATA_BYTES = 1024 * 1024;

/** ref 이름 한 세그먼트에 git이 받지 않는 글자다(제어 문자·공백·DEL·역슬래시·`~^:?*[`). */
const forbiddenReferenceCharacter = /[\u0000-\u0020\u007f\\~^:?*[]/u;

/** 포인터 파일(`gitdir:`, `commondir`, 되가리킴)의 경로에 받지 않는 글자다. */
const forbiddenPointerCharacter = /[\u0000-\u001f\u007f]/u;

/** HEAD와 ref를 읽을 디렉터리들이다. */
interface GitLayout {
  /** HEAD가 있는 git 디렉터리다. */
  readonly gitDirectory: string;
  /** ref를 찾을 디렉터리다(gitdir, 그리고 worktree면 공용 디렉터리). */
  readonly referenceDirectories: readonly string[];
}

/**
 * HEAD 커밋 id를 읽는다.
 *
 * @param project 프로젝트 realpath
 * @returns 커밋 id. 저장소가 없거나 읽지 못하면 undefined
 */
export function readGitRevision(project: string): string | undefined {
  const layout = locateGitLayout(project);
  if (layout === undefined) return undefined;
  const head = readHead(layout.gitDirectory);
  if (head === undefined) return undefined;
  if (objectId.test(head)) return head;
  const reference = /^ref: (\S+)$/u.exec(head)?.[1];
  if (reference === undefined || !isSafeReferenceName(reference)) return undefined;
  return layout.referenceDirectories
    .map((directory) => readReference(directory, reference))
    .find((value) => value !== undefined);
}

/**
 * symbolic ref 대상이 `refs/` 아래의 정상 이름인지 본다.
 *
 * `refs/../../outside/token` 같은 이름은 `join`에서 git 디렉터리 밖으로 풀린다. git의 ref 이름 규칙 가운데
 * 경로 탈출과 관련된 것을 모두 적용한다: `refs/`로 시작하고, 빈 세그먼트·`.`·`..`·`.`으로 시작하는 세그먼트·
 * `..`·역슬래시·제어 문자·공백이 없으며, `/`·`.`·`.lock`으로 끝나지 않는다.
 *
 * @param reference HEAD가 가리키는 이름
 * @returns 읽어도 되는 이름이면 true
 */
export function isSafeReferenceName(reference: string): boolean {
  if (!reference.startsWith('refs/') || reference.endsWith('.') || reference.includes('@{')) return false;
  const segments = reference.split('/');
  return segments.length >= 2 && segments.every((segment) => (
    segment !== ''
    && !segment.startsWith('.')
    && !segment.includes('..')
    && !segment.endsWith('.lock')
    && !forbiddenReferenceCharacter.test(segment)
  ));
}

/**
 * 프로젝트 루트의 git 디렉터리를 찾는다(부모 디렉터리는 찾지 않는다).
 *
 * `.git`이 symlink면 따라가지 않는다. `.git` 파일의 `gitdir:`가 프로젝트 밖을 가리키면 그 디렉터리가 이
 * 프로젝트를 되가리킬 때만(worktree의 `gitdir` 파일, submodule·분리 git 디렉터리의 `core.worktree`) 받는다.
 * 그렇지 않으면 저장소 글자 하나로 디스크의 다른 저장소 HEAD를 읽게 만들 수 있다.
 *
 * @param project 프로젝트 realpath
 * @returns 읽을 디렉터리들 또는 undefined
 */
function locateGitLayout(project: string): GitLayout | undefined {
  const dotGit = join(project, '.git');
  const kind = entryKind(dotGit);
  if (kind === 'directory') return layoutOf(dotGit, project);
  if (kind !== 'file') return undefined;
  const pointer = /^gitdir: (.+)$/u.exec(readText(dotGit) ?? '')?.[1];
  if (pointer === undefined || forbiddenPointerCharacter.test(pointer)) return undefined;
  const gitDirectory = canonicalDirectory(resolve(project, pointer));
  if (gitDirectory === undefined) return undefined;
  if (!isWithin(project, gitDirectory) && !pointsBackTo(gitDirectory, project)) return undefined;
  return layoutOf(gitDirectory, project);
}

/**
 * git 디렉터리 하나에서 ref를 찾을 디렉터리를 정한다.
 *
 * @param gitDirectory HEAD가 있는 디렉터리
 * @param project 프로젝트 realpath
 * @returns 읽을 디렉터리들
 */
function layoutOf(gitDirectory: string, project: string): GitLayout {
  const common = commonDirectory(gitDirectory, project);
  return { gitDirectory, referenceDirectories: common === undefined ? [gitDirectory] : [gitDirectory, common] };
}

/**
 * worktree의 공용 git 디렉터리를 찾는다.
 *
 * git은 worktree 관리 디렉터리 `<common>/worktrees/<name>`에 `commondir`(`../..`)를 쓴다. 그 구조와 맞는
 * `<common>`만 받는다. `commondir`에 다른 경로를 적어 임의 디렉터리의 `refs/…`·`packed-refs`를 읽게 하는 것을 막는다.
 *
 * 프로젝트 안의 git 디렉터리가 프로젝트 밖 공용 디렉터리를 쓰는 것도 받지 않는다(프로젝트 디렉터리 이름이
 * `worktrees`면 위 구조 검사만으로는 부모 디렉터리가 공용 디렉터리로 보인다).
 *
 * @param gitDirectory worktree 관리 디렉터리일 수 있는 git 디렉터리
 * @param project 프로젝트 realpath
 * @returns 공용 디렉터리 또는 undefined(worktree가 아니거나 구조가 다름)
 */
function commonDirectory(gitDirectory: string, project: string): string | undefined {
  const text = readText(join(gitDirectory, 'commondir'));
  if (text === undefined || text === '' || forbiddenPointerCharacter.test(text)) return undefined;
  if (basename(dirname(gitDirectory)) !== 'worktrees') return undefined;
  const expected = canonicalDirectory(dirname(dirname(gitDirectory)));
  const named = canonicalDirectory(resolve(gitDirectory, text));
  if (expected === undefined || named !== expected) return undefined;
  return isWithin(project, gitDirectory) && !isWithin(project, expected) ? undefined : expected;
}

/**
 * 프로젝트 밖 git 디렉터리가 이 프로젝트의 것인지 본다.
 *
 * worktree 관리 디렉터리는 `gitdir` 파일에 작업 트리의 `.git` 경로를, submodule과 `--separate-git-dir` 저장소는
 * `config`의 `core.worktree`에 작업 트리 경로를 적는다. 둘 중 하나가 이 프로젝트를 가리켜야 한다.
 *
 * @param gitDirectory 프로젝트 밖 git 디렉터리(realpath)
 * @param project 프로젝트 realpath
 * @returns 되가리키면 true
 */
function pointsBackTo(gitDirectory: string, project: string): boolean {
  const linked = readText(join(gitDirectory, 'gitdir'));
  if (linked !== undefined && isSamePath(gitDirectory, linked, join(project, '.git'))) return true;
  const worktree = coreWorktree(readText(join(gitDirectory, 'config')) ?? '');
  return worktree !== undefined && isSamePath(gitDirectory, worktree, project);
}

/**
 * git config 텍스트에서 `[core]`의 `worktree` 값을 읽는다.
 *
 * 되가리킴 확인에만 쓰므로 include·이스케이프는 풀지 않는다. 읽지 못하면 되가리킴이 없는 것으로 본다.
 *
 * @param config `config` 파일 텍스트
 * @returns 경로 글자 또는 undefined
 */
function coreWorktree(config: string): string | undefined {
  let inCore = false;
  let found: string | undefined;
  for (const line of config.split('\n')) {
    const section = /^\s*\[\s*([^\]\s"]+)\s*(?:"[^"]*")?\s*\]/u.exec(line);
    if (section !== null) {
      inCore = section[1]!.toLowerCase() === 'core';
      continue;
    }
    const value = inCore ? /^\s*worktree\s*=\s*(.*?)\s*$/iu.exec(line)?.[1] : undefined;
    if (value !== undefined) found = value.replace(/^"(.*)"$/u, '$1');
  }
  return found === undefined || found === '' ? undefined : found;
}

/**
 * 포인터 글자가 기대한 경로와 같은 곳인지 realpath로 비교한다.
 *
 * @param base 상대 경로의 기준 디렉터리
 * @param pointer 파일에 적힌 경로
 * @param expected 기대한 경로
 * @returns 같은 파일 시스템 항목이면 true
 */
function isSamePath(base: string, pointer: string, expected: string): boolean {
  if (forbiddenPointerCharacter.test(pointer)) return false;
  try {
    return realpathSync(resolve(base, pointer)) === realpathSync(expected);
  } catch {
    // 없는 경로는 되가리킴이 아니다.
    return false;
  }
}

/**
 * HEAD 내용을 읽는다.
 *
 * 옛 git은 HEAD를 `refs/heads/<branch>`로 가는 symlink로 두었다. 링크를 따라가 읽지 않고 링크 글자 자체를
 * symbolic ref 이름으로 본다(이름 검증은 호출자가 한다). 그래서 HEAD 링크로 다른 파일을 읽게 만들 수 없다.
 *
 * @param gitDirectory git 디렉터리
 * @returns HEAD 텍스트(커밋 id 또는 `ref: …`) 또는 undefined
 */
function readHead(gitDirectory: string): string | undefined {
  const path = join(gitDirectory, 'HEAD');
  if (entryKind(path) !== 'symlink') return readText(path);
  try {
    return `ref: ${readlinkSync(path)}`;
  } catch {
    // 읽는 사이 바뀐 링크는 HEAD 없음으로 본다.
    /* node:coverage ignore next */
    return undefined;
  }
}

/**
 * ref 하나를 loose 파일 또는 packed-refs에서 읽는다.
 *
 * loose ref의 중간 디렉터리(`refs`, `refs/heads`, …)가 symlink면 그 아래를 읽지 않는다.
 *
 * @param directory git 디렉터리
 * @param reference 검증된 `refs/…` 이름
 * @returns 커밋 id 또는 undefined
 */
function readReference(directory: string, reference: string): string | undefined {
  const segments = reference.split('/');
  if (hasPlainDirectories(directory, segments.slice(0, -1))) {
    const loose = readText(join(directory, ...segments));
    if (loose !== undefined && objectId.test(loose)) return loose;
  }
  const packed = readText(join(directory, 'packed-refs')) ?? '';
  for (const line of packed.split('\n')) {
    const [id, name] = line.split(' ');
    if (name === reference && id !== undefined && objectId.test(id)) return id;
  }
  return undefined;
}

/**
 * 기준 디렉터리 아래의 중간 경로 요소가 모두 symlink가 아닌 디렉터리인지 본다.
 *
 * @param base 기준 디렉터리
 * @param segments 차례로 내려갈 이름
 * @returns 모두 실제 디렉터리면 true
 */
function hasPlainDirectories(base: string, segments: readonly string[]): boolean {
  let cursor = base;
  for (const segment of segments) {
    cursor = join(cursor, segment);
    if (entryKind(cursor) !== 'directory') return false;
  }
  return true;
}

/**
 * 경로 자체의 종류를 본다(symlink를 따라가지 않는다).
 *
 * @param path 절대 경로
 * @returns 종류. 없거나 볼 수 없으면 undefined
 */
function entryKind(path: string): 'file' | 'directory' | 'symlink' | 'other' | undefined {
  try {
    const status = lstatSync(path);
    if (status.isSymbolicLink()) return 'symlink';
    if (status.isDirectory()) return 'directory';
    return status.isFile() ? 'file' : 'other';
  } catch {
    // 없는 경로는 호출자가 다음 후보에서 찾는다.
    return undefined;
  }
}

/**
 * 디렉터리의 realpath를 구한다.
 *
 * @param path 절대 경로
 * @returns realpath 또는 undefined(없거나 디렉터리가 아님)
 */
function canonicalDirectory(path: string): string | undefined {
  try {
    const real = realpathSync(path);
    return lstatSync(real).isDirectory() ? real : undefined;
  } catch {
    // 없는 git 디렉터리는 저장소 없음으로 본다.
    return undefined;
  }
}

/**
 * 경로가 디렉터리 안(또는 그 디렉터리)인지 본다.
 *
 * @param root 기준 디렉터리 realpath
 * @param path 확인할 realpath
 * @returns 안이면 true
 */
function isWithin(root: string, path: string): boolean {
  const child = relative(root, path);
  return !isAbsolute(child) && child.split(/[\\/]/u)[0] !== '..';
}

/**
 * 작은 텍스트 파일을 읽어 앞뒤 공백을 뗀다.
 *
 * 마지막 경로 요소가 symlink면 읽지 않는다(`O_NOFOLLOW`가 없는 플랫폼은 `lstat`으로 먼저 거른다). FIFO·장치 같은
 * 일반 파일이 아닌 대상과 1 MiB를 넘는 파일도 기다리거나 끝없이 읽지 않고 읽지 못한 것으로 본다.
 *
 * @param path 절대 경로
 * @returns 텍스트 또는 undefined(없음·읽기 실패). 없는 ref 파일은 호출자가 다음 후보(commondir·packed-refs)에서 찾는다.
 */
function readText(path: string): string | undefined {
  if (entryKind(path) !== 'file') return undefined;
  const read = readBoundedFileBytes(path, MAX_GIT_METADATA_BYTES, { noFollow: true });
  return read.ok ? read.bytes.toString('utf8').trim() : undefined;
}
