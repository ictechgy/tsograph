/**
 * 명령이 쓰는 최소 파일 시스템 경계다.
 *
 * 명령 구현은 이 인터페이스만 받는다. 테스트는 실패 경로(읽기 오류 등)를
 * 가짜 구현으로 재현하고, 실제 실행은 Node 구현을 쓴다.
 */

import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { constants } from 'node:fs';

/** capped read가 한 번에 할당하고 읽는 고정 byte 상한이다. */
const READ_CHUNK_BYTES = 64 * 1024;

/** 경로 하나의 종류·크기·수정 시각이다. */
export interface PathStatus {
  readonly kind: 'file' | 'directory' | 'other';
  readonly size: number;
  readonly modifiedAt: Date;
}

/** 디렉터리 항목 하나다. symlink는 따라가지 않고 종류로만 알린다. */
export interface DirectoryEntry {
  readonly name: string;
  readonly kind: 'file' | 'directory' | 'symlink' | 'other';
}

/** 명령이 필요로 하는 파일 시스템 연산이다. 실패는 예외로 알린다. */
export interface CommandFileSystem {
  /** symlink·`..`를 푼 절대 경로(POSIX realpath)를 돌려준다. */
  realPath(path: string): Promise<string>;
  /** 경로의 종류·크기·mtime을 돌려준다. */
  status(path: string): Promise<PathStatus>;
  /** 파일 바이트를 읽는다. 상한이 있으면 oversized 판정을 위해 최대 상한+1 byte만 돌려준다. */
  readBytes(path: string, maximumBytes?: number): Promise<Uint8Array>;
  /** 선택 기능이다. 고정 chunk로 최대 상한+1 byte만 읽고 조기 종료에도 handle을 닫는다. */
  readChunks?(path: string, maximumBytes: number): AsyncIterable<Uint8Array>;
  /** 디렉터리 항목을 읽는다(순서 보장 없음). symlink를 따라가지 않는다. */
  listDirectory(path: string): Promise<readonly DirectoryEntry[]>;
}

/**
 * Node `fs/promises` 기반 구현을 만든다.
 *
 * @returns 실제 파일 시스템 구현
 */
export function createNodeFileSystem(): CommandFileSystem {
  return {
    realPath: (path) => realpath(path),
    status: async (path) => {
      const stats = await stat(path);
      const kind = stats.isFile() ? 'file' : stats.isDirectory() ? 'directory' : 'other';
      return { kind, size: stats.size, modifiedAt: stats.mtime };
    },
    readBytes: (path, maximumBytes) => maximumBytes === undefined
      ? readFile(path)
      : readBytesWithin(path, maximumBytes),
    readChunks: readChunksWithin,
    listDirectory: async (path) => {
      const entries = await readdir(path, { withFileTypes: true });
      return entries.map((entry) => ({ name: entry.name, kind: directoryEntryKind(entry) }));
    },
  };
}

/** 실제 regular file만 한 handle에서 읽으며 경로 교체와 성장도 고정 read 예산을 넘지 못한다. */
async function* readChunksWithin(path: string, maximumBytes: number): AsyncGenerator<Uint8Array> {
  const budget = readBudget(maximumBytes);
  // 지원하지 않는 host에서는 보호를 생략해 open하지 않는다. 기존 readBytes 경로는 유지한다.
  if (!constants.O_NOFOLLOW || !constants.O_NONBLOCK) throw new Error('safe chunked reads are unavailable');
  const before = await lstat(path, { bigint: true });
  if (!before.isFile()) throw new Error('not a regular file');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('file identity changed');
    let total = 0;
    while (total < budget) {
      const chunk = Buffer.allocUnsafe(Math.min(READ_CHUNK_BYTES, budget - total));
      const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      yield chunk.subarray(0, bytesRead);
    }
  } finally { await handle.close(); }
}

/**
 * 파일을 고정 크기 chunk로 상한+1 byte까지만 읽는다.
 *
 * 블로킹 없이(`O_NONBLOCK`) 열고 연 핸들이 일반 파일일 때만 읽는다. 호출자가 종류를 확인한 뒤 경로가 FIFO나 장치로
 * 바뀌어도 쓰는 쪽을 기다리거나 끝없이 읽지 않는다. 명령 인자로 받은 경로는 symlink일 수 있어 링크는 따라간다.
 *
 * @param path 읽을 파일
 * @param maximumBytes 호출자가 허용하는 최대 byte 수
 * @returns EOF까지의 bytes 또는 oversized를 증명하는 최대 `maximumBytes + 1` bytes
 */
async function readBytesWithin(path: string, maximumBytes: number): Promise<Uint8Array> {
  const budget = readBudget(maximumBytes);
  /* node:coverage ignore next */
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    if (!(await handle.stat()).isFile()) throw new Error('not a regular file');
    while (total < budget) {
      const length = Math.min(READ_CHUNK_BYTES, budget - total);
      const chunk = Buffer.allocUnsafe(length);
      const { bytesRead } = await handle.read(chunk, 0, length, null);
      if (bytesRead === 0) break;
      chunks.push(chunk.subarray(0, bytesRead));
      total += bytesRead;
    }
    return Buffer.concat(chunks, total);
  } finally {
    await handle.close();
  }
}

/** cap+1도 safe integer인 bounded read 예산으로 검증한다. */
function readBudget(maximumBytes: number): number {
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0 || maximumBytes >= Number.MAX_SAFE_INTEGER) {
    throw new RangeError('maximumBytes must be a nonnegative safe integer smaller than Number.MAX_SAFE_INTEGER');
  }
  return maximumBytes + 1;
}

/**
 * Node 디렉터리 항목의 종류를 고른다.
 *
 * @param entry `readdir(withFileTypes)` 항목
 * @returns 항목 종류
 */
function directoryEntryKind(entry: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }): DirectoryEntry['kind'] {
  if (entry.isSymbolicLink()) return 'symlink';
  if (entry.isFile()) return 'file';
  return entry.isDirectory() ? 'directory' : 'other';
}
