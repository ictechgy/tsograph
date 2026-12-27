/** Git 객체와 작업 트리를 따로 고정한다. 분석 대상 명령·필터·hook은 실행하지 않는다. */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** 캡처 예산이다. 초과하면 부분 캡처를 분석하지 않는다. */
export const CAPTURE_LIMITS = { files: 20_000, fileBytes: 4 * 1024 * 1024, totalBytes: 128 * 1024 * 1024 } as const;
/** git 호출 하나와 캡처 하나 전체의 시간 상한(ms)이다. 캡처 상한은 여러 호출의 누적 시간도 묶는다. */
export const CAPTURE_TIME_LIMITS = { gitCallMilliseconds: 60_000, captureMilliseconds: 120_000 } as const;
/**
 * 내용이 고정된 입력과 생략 범위다.
 *
 * `unread`는 바이트를 싣지 않은 큰 비소스 파일의 경로 → Git blob id다. 두 캡처의 id를 비교해 변경 여부만 알린다.
 */
export interface Capture {
  readonly files: ReadonlyMap<string, Buffer>;
  readonly unread: ReadonlyMap<string, string>;
  readonly digest: string;
  readonly revision?: string;
  readonly kind: 'git' | 'working-tree';
  readonly omitted: number;
}
/** 캡처 선택 사항이다. */
export interface CaptureOptions {
  /** 같은 저장소의 여러 캡처가 함께 쓰는 blob id → 내용 캐시다. before·after가 공유하는 blob을 한 번만 읽는다. */
  readonly blobs?: Map<string, Buffer>;
  /** 캡처 전체 시간 상한(ms). 테스트가 줄여 쓴다. */
  readonly deadlineMilliseconds?: number;
}
/** 예상한 입력 실패다. 원문 경로나 git stderr를 공개하지 않는다. */
export class CaptureError extends Error {}

/** 컴파일러와 그래프가 내용을 읽는 파일 이름이다. 이 파일이 예산을 넘으면 생략하지 않고 캡처를 거부한다. */
const analysisInput = /\.(?:[cm]?[jt]sx?|json|prisma|ya?ml)$/iu;
/** Git이 일반 파일로 저장하는 tree·index mode다. symlink(120000)와 gitlink(160000)는 캡처하지 않는다. */
const regularModes: ReadonlySet<string> = new Set(['100644', '100755']);
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
/** Windows에는 `O_NOFOLLOW`·`O_NONBLOCK`이 없어 0이 된다. */
/* node:coverage ignore next 2 */
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;
const NON_BLOCKING = constants.O_NONBLOCK ?? 0;

/** 경로가 디렉터리 안(또는 그 디렉터리)인지 OS realpath 표기끼리 비교한다. */
function isInsideRoot(path: string, root: string): boolean {
  const inside = relative(root, path);
  return !(inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside));
}

/**
 * 프로젝트 밖의 절대 PATH 항목에서만 git 실행 파일을 찾는다.
 *
 * 루트·현재 디렉터리·후보를 모두 OS realpath(`realpathSync.native`)로 정규화해 비교한다. JavaScript realpath는 받은
 * 대소문자를 그대로 두므로, 대소문자를 무시하는 파일 시스템에서는 `…/proj/bin`이 `…/Proj` 안을 가리켜도 밖으로 보였다.
 * 호출자가 넘긴 루트 표기를 믿지 않고 여기서 정규화한다.
 *
 * 현재 디렉터리 아래 어디에 있든(`./tools/bin/git`) 고르지 않는다. 현재 디렉터리는 흔히 분석 대상 저장소나 그 상위
 * 작업 공간이기 때문이다. 예외는 현재 디렉터리가 파일 시스템 루트(`/`, `C:\`)일 때 하나뿐이다: 모든 경로가 그 아래라
 * 검사하면 컨테이너의 기본 작업 디렉터리 `/`에서 모든 git이 거부된다. 예전에는 현재 디렉터리가 실행 중인 Node를 담고
 * 있기만 하면(홈 디렉터리, Node를 vendoring한 작업 공간) 이 검사를 통째로 건너뛰어, 그 작업 공간에 심은 git을 골랐다
 * (재검토 M3). 저장소 루트 안의 git은 어느 경우에도 고르지 않는다.
 */
function gitExecutable(root: string): string {
  let canonicalRoot: string;
  let workingDirectory: string;
  try {
    canonicalRoot = realpathSync.native(root);
    workingDirectory = realpathSync.native(process.cwd());
  } catch { throw new CaptureError('trusted Git executable unavailable'); }
  const workingDirectoryIsFilesystemRoot = dirname(workingDirectory) === workingDirectory;
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(directory)) continue;
    const candidate = join(directory, process.platform === 'win32' ? 'git.exe' : 'git');
    try {
      const actual = realpathSync.native(candidate);
      if (!statSync(actual).isFile() || isInsideRoot(actual, canonicalRoot)) continue;
      if (!workingDirectoryIsFilesystemRoot && isInsideRoot(actual, workingDirectory)) continue;
      return actual;
    } catch { /* 존재하지 않는 PATH 항목은 건너뛴다. */ }
  }
  throw new CaptureError('trusted Git executable unavailable');
}

/** 캡처 시간 상한을 넘겼을 때의 문구다. */
const TIME_BUDGET_EXCEEDED = 'Git capture exceeded its time budget';

/** 한 캡처 동안 쓰는 git 실행기다. `input`은 도구가 만든 object id 목록만 받는다. */
type GitRunner = (args: readonly string[], options?: { readonly maxBuffer?: number; readonly input?: Buffer }) => Buffer;

/**
 * Git 객체·파일 이름만 읽는 실행기를 만든다. diff, checkout, status, textconv를 실행하지 않는다.
 *
 * 실행 파일은 캡처마다 한 번만 고른다(blob마다 PATH를 다시 훑지 않는다). 신뢰할 실행 파일이 없다는 진단은
 * 실행 실패 문구로 덮지 않는다.
 *
 * 격리: 상속된 `GIT_*`를 지우고(Windows는 이름 대소문자를 가리지 않는다), 시스템 설정·전송 프로토콜·hook·fsmonitor를
 * 끄며, 저장소 탐색이 `--project`의 부모로 올라가지 못하게 한다. 호출마다 남은 캡처 시간 안에서만 기다리고, 시간이
 * 다하면 SIGTERM을 무시할 수 없도록 바로 SIGKILL로 끝낸다(읽기 전용 명령이라 강제 종료로 남는 잠금이 없다).
 *
 * @param root 저장소 루트 realpath
 * @param deadline 캡처가 끝나야 하는 시각(ms, `Date.now()` 기준)
 */
function gitRunner(root: string, deadline: number): GitRunner {
  const executable = gitExecutable(root);
  const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith('GIT_')));
  const env = {
    ...inherited, GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: dirname(root),
  };
  const isolation = ['--no-lazy-fetch', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false',
    '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.allow=never'];
  return (args, options = {}) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new CaptureError(TIME_BUDGET_EXCEEDED);
    try {
      return execFileSync(executable, [...isolation, ...args], {
        cwd: root, env, windowsHide: true,
        timeout: Math.min(CAPTURE_TIME_LIMITS.gitCallMilliseconds, remaining), killSignal: 'SIGKILL',
        maxBuffer: options.maxBuffer ?? CAPTURE_LIMITS.totalBytes,
        ...(options.input === undefined ? { stdio: ['ignore', 'pipe', 'pipe'] } : { input: options.input, stdio: ['pipe', 'pipe', 'pipe'] }),
      });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ETIMEDOUT') throw new CaptureError(TIME_BUDGET_EXCEEDED);
      if (code === 'ENOBUFS') throw new CaptureError('capture byte budget exceeded');
      throw new CaptureError('Git capture failed (requires Git 2.45+, local objects and a repository root)');
    }
  };
}

/** 상대 일반 파일만 임시 캡처에 쓴다. Windows 별칭·경로 탈출도 거부한다. */
function safePath(path: string): boolean {
  return path.length > 0 && !/[\\:\u0000-\u001f\u007f]/u.test(path) && !isAbsolute(path)
    && path.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

/**
 * 파일 경로와 실제 바이트를 함께 해시한다. topology hash와 달리 함수 본문 변경도 구별한다.
 *
 * 바이트를 싣지 않은 큰 파일(`unread`)은 경로와 Git blob id를 더한다. 예전에는 실은 파일만 해시해서, 5 MiB 자산만 바뀐
 * 두 캡처의 digest가 같았고 작업 트리를 두 번 읽어 비교하는 안정성 검사도 그 변경을 보지 못했다(재검토 M4). 큰 파일이
 * 없는 캡처의 digest는 그대로다.
 *
 * @param files 경로 → 바이트
 * @param unread 바이트를 싣지 않은 파일의 경로 → Git blob id
 * @returns `sha256:<hex>`
 */
export function contentDigest(files: ReadonlyMap<string, Buffer>, unread: ReadonlyMap<string, string> = new Map()): string {
  const hash = createHash('sha256');
  const byPath = <T>([a]: readonly [string, T], [b]: readonly [string, T]): number => a < b ? -1 : a > b ? 1 : 0;
  for (const [path, bytes] of [...files].sort(byPath)) hash.update(JSON.stringify([path, bytes.length])).update(bytes);
  // 실은 파일 행은 원소가 둘, 싣지 않은 파일 행은 셋이라 서로 같은 바이트열이 되지 않는다.
  for (const [path, blob] of [...unread].sort(byPath)) hash.update(JSON.stringify([path, 'blob', blob]));
  return `sha256:${hash.digest('hex')}`;
}

/** 작업 트리 파일 하나를 읽은 결과다. */
type WorkingFile =
  | { readonly kind: 'bytes'; readonly bytes: Buffer }
  /** 경로가 없다(작업 트리에서 지운 파일). */
  | { readonly kind: 'missing' }
  /** symlink를 거치거나 일반 파일이 아니다. */
  | { readonly kind: 'special' }
  /** 파일당 예산을 넘는다. `blob`은 바이트를 보관하지 않고 계산한 Git blob id다. */
  | { readonly kind: 'oversized'; readonly blob: string };

/**
 * 작업 트리의 일반 파일 하나를 읽는다. symlink는 어느 경로 요소에서도 따라가지 않는다.
 *
 * 경로 요소를 `lstat`으로 확인한 뒤 `O_NOFOLLOW | O_NONBLOCK`으로 열고, 연 핸들의 `fstat`이 방금 확인한 것과 같은
 * 일반 파일(장치·inode)일 때만 그 핸들에서 읽는다. 확인과 열기 사이에 경로가 프로젝트 밖으로 가는 symlink나 FIFO로
 * 바뀌어도 그 내용을 읽거나 쓰는 쪽을 기다리지 않는다. 확인 뒤 파일이 커져도 예산+1 byte만 읽는다.
 *
 * @param root 저장소 루트
 * @param path 저장소 기준 경로
 * @param hashAlgorithm 큰 파일의 blob id를 계산할 알고리즘(저장소 object format)
 * @param checkDeadline 캡처 시간 상한을 넘겼으면 던지는 확인
 */
function readWorkingFile(root: string, path: string, hashAlgorithm: () => string, checkDeadline: () => void): WorkingFile {
  let cursor = root;
  let expected;
  try {
    for (const part of path.split('/')) {
      cursor = join(cursor, part);
      expected = lstatSync(cursor, { bigint: true });
      if (expected.isSymbolicLink()) return { kind: 'special' };
    }
  } catch (error) {
    // 없는 경로는 삭제다. 부모가 파일로 바뀐 경우(ENOTDIR)도 그 경로의 파일은 없다.
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'missing' };
    /* node:coverage ignore next */
    return { kind: 'special' };
  }
  /* node:coverage ignore next */
  if (expected === undefined || !expected.isFile()) return { kind: 'special' };
  let descriptor: number;
  try { descriptor = openSync(cursor, constants.O_RDONLY | NO_FOLLOW | NON_BLOCKING); }
  catch { return { kind: 'special' }; }
  try {
    const opened = fstatSync(descriptor, { bigint: true });
    if (!opened.isFile() || opened.dev !== expected.dev || opened.ino !== expected.ino) return { kind: 'special' };
    if (opened.size > BigInt(CAPTURE_LIMITS.fileBytes)) return { kind: 'oversized', blob: hashOpenFile(descriptor, Number(opened.size), hashAlgorithm(), checkDeadline) };
    const bytes = readOpenFile(descriptor);
    return bytes.length > CAPTURE_LIMITS.fileBytes ? { kind: 'oversized', blob: '' } : { kind: 'bytes', bytes };
  } finally { closeSync(descriptor); }
}

/** 열린 핸들에서 예산+1 byte까지만 읽는다. */
function readOpenFile(descriptor: number): Buffer {
  const chunks: Buffer[] = [];
  let total = 0;
  while (total <= CAPTURE_LIMITS.fileBytes) {
    const chunk = Buffer.alloc(Math.min(64 * 1024, CAPTURE_LIMITS.fileBytes + 1 - total));
    const count = readSync(descriptor, chunk, 0, chunk.length, null);
    if (count === 0) break;
    total += count;
    chunks.push(chunk.subarray(0, count));
  }
  return Buffer.concat(chunks, total);
}

/**
 * 큰 파일의 Git blob id(`blob <size>\0` + 내용의 해시)를 바이트를 보관하지 않고 계산한다.
 *
 * 커밋 쪽 캡처는 같은 파일을 tree의 blob id로만 알기 때문에, 작업 트리 쪽도 같은 식별자로 맞춰야 비교할 수 있다.
 * clean 필터나 줄바꿈 변환이 걸린 파일은 id가 달라 "변경"으로 보일 수 있다(문서의 줄바꿈 규칙과 같다).
 * 파일 크기에는 상한이 없으므로 조각마다 캡처 시간 상한을 확인한다.
 */
function hashOpenFile(descriptor: number, size: number, algorithm: string, checkDeadline: () => void): string {
  const hash = createHash(algorithm).update(`blob ${size}\0`);
  const chunk = Buffer.alloc(64 * 1024);
  let total = 0;
  for (let count = readSync(descriptor, chunk, 0, chunk.length, null); count > 0; count = readSync(descriptor, chunk, 0, chunk.length, null)) {
    total += count;
    hash.update(chunk.subarray(0, count));
    checkDeadline();
  }
  if (total !== size) throw new CaptureError('working tree changed during capture; retry on stable input');
  return hash.digest('hex');
}

/** 캡처할 항목 하나다. `blob`이 있으면 Git 객체에서, 없으면 작업 트리에서 읽는다. */
interface Entry { readonly path: string; readonly mode?: string; readonly blob?: string; readonly size?: number }

/** `ls-tree -r -l -z` 한 행(`<mode> <type> <id> <size>\t<path>`)을 읽는다. */
function treeEntry(row: string): Entry {
  const tab = row.indexOf('\t');
  const [mode, , blob, size] = row.slice(0, tab).split(/ +/u);
  return { path: row.slice(tab + 1), mode: mode!, blob: blob!, ...(size === undefined || size === '-' ? {} : { size: Number(size) }) };
}

/**
 * `ls-files -t -s --cached --others -z` 한 행을 읽는다.
 *
 * 추적 파일은 `<tag> <mode> <id> <stage>\t<path>`, 미추적 파일은 `? <path>`다. tag `S`는 skip-worktree 항목이다.
 * sparse checkout이 펼치지 않은 파일은 작업 트리에 없는 것이 정상이므로 삭제로 보지 않고 인덱스의 blob을 읽는다
 * (Git도 그 항목을 인덱스 내용 그대로라고 본다). 그 밖의 추적·미추적 파일은 작업 트리에서 읽는다.
 */
function indexEntry(row: string): Entry {
  const tab = row.indexOf('\t');
  if (row.startsWith('? ') || tab < 0) return { path: row.slice(2) };
  const [tag, mode, blob] = row.slice(0, tab).split(' ');
  return tag === 'S' ? { path: row.slice(tab + 1), mode: mode!, blob: blob! } : { path: row.slice(tab + 1) };
}

/**
 * Git blob 여러 개를 `cat-file --batch` 한 번으로 읽는다.
 *
 * blob마다 프로세스를 띄우면 1,500파일 저장소의 캡처에만 수십 초가 걸렸다. stdin에는 `ls-tree`·`ls-files`가 돌려준
 * 16진 object id만 쓰므로 분석 대상이 stdin 내용을 정하지 못한다. 캐시에 있는 id는 다시 읽지 않는다.
 *
 * @param git 실행기
 * @param ids 읽을 blob id
 * @param blobs id → 내용 캐시(읽은 내용을 더한다)
 */
function readBlobs(git: GitRunner, ids: Iterable<string>, blobs: Map<string, Buffer>): void {
  const wanted = [...new Set(ids)].filter((id) => !blobs.has(id));
  if (wanted.length === 0) return;
  if (!wanted.every((id) => objectId.test(id))) throw new CaptureError('Git capture failed (requires Git 2.45+, local objects and a repository root)');
  const output = git(['cat-file', '--batch'], { input: Buffer.from(`${wanted.join('\n')}\n`, 'ascii'), maxBuffer: CAPTURE_LIMITS.totalBytes + wanted.length * 128 });
  let offset = 0;
  for (const id of wanted) {
    const lineEnd = output.indexOf(0x0a, offset);
    const header = lineEnd < 0 ? [] : output.toString('ascii', offset, lineEnd).split(' ');
    const size = Number(header[2]);
    if (header[0] !== id || header[1] !== 'blob' || !Number.isSafeInteger(size) || lineEnd + 1 + size >= output.length) {
      throw new CaptureError('Git capture failed (requires Git 2.45+, local objects and a repository root)');
    }
    blobs.set(id, output.subarray(lineEnd + 1, lineEnd + 1 + size));
    offset = lineEnd + 1 + size + 1;
  }
}

/** 캡처 중 쌓는 상태다. */
interface Accumulator { readonly files: Map<string, Buffer>; readonly unread: Map<string, string>; total: number; omitted: number }

/**
 * 파일당 예산을 넘는 파일을 처리한다.
 *
 * 컴파일러가 읽는 파일이면 빼고 분석할 수 없으므로 캡처를 거부한다. 그 밖의 파일(자산·바이너리)은 바이트를 싣지 않고
 * blob id만 남겨, 변경 여부는 알리되 저장소에 큰 파일 하나가 있다고 명령 전체가 실패하지 않게 한다.
 */
function omitOversized(state: Accumulator, path: string, blob: string): void {
  if (analysisInput.test(path) || blob === '') throw new CaptureError('capture per-file byte budget exceeded');
  state.unread.set(path, blob);
  state.omitted++;
}

/** 읽은 파일 하나를 총량 예산 안에서 더한다. */
function addFile(state: Accumulator, path: string, bytes: Buffer): void {
  if (bytes.length > CAPTURE_LIMITS.fileBytes) { omitOversized(state, path, ''); return; }
  if ((state.total += bytes.length) > CAPTURE_LIMITS.totalBytes) throw new CaptureError('capture total byte budget exceeded');
  state.files.set(path, bytes);
}

/** 캡처 목록을 UTF-8 행으로 나눈다. 잘못된 byte를 U+FFFD로 바꿔 다른 이름과 합치지 않는다. */
function listingRows(listing: Buffer): string[] {
  let text: string;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(listing); }
  catch { throw new CaptureError('capture contains non-UTF-8 file path bytes'); }
  const rows = text.split('\0').filter(Boolean);
  if (rows.length > CAPTURE_LIMITS.files) throw new CaptureError('capture file-count budget exceeded');
  return rows;
}

/**
 * Git 커밋 또는 현재 작업 트리(추적·비무시 미추적 파일)를 메모리에 고정한다.
 *
 * 시간 상한은 git 호출뿐 아니라 작업 트리 파일을 읽고 해시하는 반복과 결과를 돌려주기 직전에도 확인한다. 예전에는 git
 * 호출에만 남은 시간을 적용해, 목록을 받은 뒤 파일 읽기가 상한을 넘겨도 캡처가 성공했다(재검토 M5).
 *
 * @param root 저장소 루트
 * @param revision 커밋 표현. 생략하면 작업 트리다.
 * @param options blob 캐시와 시간 상한
 */
export function capture(root: string, revision?: string, options: CaptureOptions = {}): Capture {
  if (!existsSync(join(root, '.git'))) throw new CaptureError('--project must be a Git repository root');
  const deadline = Date.now() + (options.deadlineMilliseconds ?? CAPTURE_TIME_LIMITS.captureMilliseconds);
  const checkDeadline = (): void => { if (Date.now() >= deadline) throw new CaptureError(TIME_BUDGET_EXCEEDED); };
  const git = gitRunner(root, deadline);
  requireRepositoryRoot(git, root);
  const commit = revision === undefined ? undefined : git(['rev-parse', '--verify', '--end-of-options', `${revision}^{commit}`]).toString('ascii').trim();
  if (commit !== undefined && !objectId.test(commit)) throw new CaptureError('invalid Git commit');
  const rows = listingRows(git(commit === undefined
    ? ['ls-files', '-t', '-s', '--cached', '--others', '--exclude-standard', '-z']
    : ['ls-tree', '-r', '-l', '-z', commit]));
  const entries = selectEntries(rows.map(commit === undefined ? indexEntry : treeEntry));
  const state: Accumulator = { files: new Map(), unread: new Map(), total: 0, omitted: 0 };
  const blobs = options.blobs ?? new Map<string, Buffer>();
  const fromGit: Entry[] = [];
  let algorithm: string | undefined;
  const hashAlgorithm = (): string => algorithm ??= git(['rev-parse', '--show-object-format']).toString('ascii').trim() === 'sha256' ? 'sha256' : 'sha1';
  for (const entry of entries) {
    if (entry.blob !== undefined) {
      if (!regularModes.has(entry.mode!)) state.omitted++;
      else if (entry.size !== undefined && entry.size > CAPTURE_LIMITS.fileBytes) omitOversized(state, entry.path, entry.blob);
      else fromGit.push(entry);
      continue;
    }
    checkDeadline();
    const read = readWorkingFile(root, entry.path, hashAlgorithm, checkDeadline);
    if (read.kind === 'special') state.omitted++;
    else if (read.kind === 'oversized') omitOversized(state, entry.path, read.blob);
    else if (read.kind === 'bytes') addFile(state, entry.path, read.bytes);
  }
  if (fromGit.reduce((sum, entry) => sum + (entry.size ?? 0), state.total) > CAPTURE_LIMITS.totalBytes) throw new CaptureError('capture total byte budget exceeded');
  readBlobs(git, fromGit.map((entry) => entry.blob!), blobs);
  for (const entry of fromGit) {
    const bytes = blobs.get(entry.blob!)!;
    if (bytes.length > CAPTURE_LIMITS.fileBytes) omitOversized(state, entry.path, entry.blob!);
    else addFile(state, entry.path, bytes);
  }
  const files = new Map([...state.files].sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0));
  const digest = contentDigest(files, state.unread);
  checkDeadline();
  return { files, unread: state.unread, digest, kind: commit === undefined ? 'working-tree' : 'git', ...(commit === undefined ? {} : { revision: commit }), omitted: state.omitted };
}

/**
 * `--project`가 Git이 찾은 저장소의 최상위인지 확인한다.
 *
 * 하위 디렉터리에 빈 `.git`만 있어도 Git은 부모 저장소를 찾아 쓴다. 그러면 `--project` 밖 저장소의 설정과 커밋으로
 * 캡처하게 된다. `GIT_CEILING_DIRECTORIES`가 탐색을 막고, 이 확인이 결과를 다시 대조한다.
 */
function requireRepositoryRoot(git: GitRunner, root: string): void {
  const top = git(['rev-parse', '--show-toplevel']).toString('utf8').replace(/\r?\n$/u, '');
  let same = false;
  try { same = realpathSync.native(top) === realpathSync.native(root); } catch { /* 없는 경로는 루트가 아니다. */ }
  if (!same) throw new CaptureError('--project must be a Git repository root');
}

/** 경로 표기를 검증하고, 같은 경로의 여러 index stage는 첫 행만 남긴다. */
function selectEntries(entries: readonly Entry[]): Entry[] {
  const selected = new Map<string, Entry>();
  const spellings = new Set<string>();
  for (const entry of entries) {
    if (!safePath(entry.path)) throw new CaptureError('capture contains unsupported path spelling');
    if (selected.has(entry.path)) continue;
    const spelling = process.platform === 'win32' ? entry.path.toLowerCase() : entry.path;
    if (spellings.has(spelling)) throw new CaptureError('capture contains colliding file paths');
    spellings.add(spelling);
    selected.set(entry.path, entry);
  }
  return [...selected.values()];
}

/** 빈 임시 디렉터리에 캡처만 쓴다. 외부 의존성 설치나 소스 실행은 하지 않는다. */
export function materialize(captured: Capture, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const [path, bytes] of captured.files) {
    const target = resolve(destination, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: 'wx' });
  }
}
