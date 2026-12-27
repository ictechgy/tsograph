/** 변경 분석 동안 compiler 입력을 캡처와 도구에 포함된 TypeScript lib로 제한한다. */
import { AsyncLocalStorage } from 'node:async_hooks';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import ts from 'typescript';

const boundary = new AsyncLocalStorage<{ root: string; rejected: boolean }>();
const sdk = realpathSync(dirname(ts.getDefaultLibFilePath({})));

/** 캡처 밖 입력이 필요해 분석을 거부한 실패다. 문구는 경로를 담지 않는다. */
export class FrozenInputError extends Error {}

/** 경로가 디렉터리 안에 있는지 확인한다. */
function within(root: string, path: string): boolean {
  const child = relative(root, path);
  return !isAbsolute(child) && child.split(/[\\/]/u)[0] !== '..';
}

/**
 * 경로가 캡처 루트의 조상 디렉터리에 있는 `node_modules` 아래인지 본다.
 *
 * 컴파일러는 패키지와 자동 타입 루트(`@types`)를 찾으며 루트의 모든 조상에서 `node_modules`를 살핀다. 캡처는 임시
 * 디렉터리에 실체화되므로 그 조상(`$TMPDIR/node_modules/@types/…`)은 분석 대상 프로젝트와 무관하다.
 *
 * @param root 캡처 루트 realpath
 * @param path 절대 경로
 * @returns 조상의 `node_modules` 탐색 경로면 true
 */
function ancestorPackageProbe(root: string, path: string): boolean {
  for (let ancestor = dirname(root); ; ancestor = dirname(ancestor)) {
    if (within(join(ancestor, 'node_modules'), path)) return true;
    if (dirname(ancestor) === ancestor) return false;
  }
}

/**
 * 외부 입력의 바이트를 읽지 않는다. 존재한 외부 입력은 분석 전체를 거부하게 한다.
 *
 * 예외는 캡처 루트 조상의 `node_modules` 탐색이다. 그 경로는 캡처가 가리킨 입력이 아니라 실체화 위치 때문에 생긴
 * 탐색이라, 무엇이 있든 "없음"으로 답하고 분석을 거부하지 않는다. 그러지 않으면 임시 디렉터리 상위에 무관한
 * `node_modules/@types` 하나가 있다는 이유로 모든 저장소의 분석이 실패한다.
 */
export function frozenInputAllowed(path: string): boolean {
  const state = boundary.getStore();
  if (state === undefined) return true;
  const absolute = resolve(path);
  if (!within(state.root, absolute) && ancestorPackageProbe(state.root, absolute)) return false;
  if (!existsSync(absolute)) return within(state.root, absolute);
  const real = realpathSync(absolute);
  if (within(state.root, real) || real === join(dirname(sdk), 'package.json') || (dirname(real) === sdk && /^lib(?:\..+)?\.d\.ts$/u.test(basename(real)))) return true;
  state.rejected = true;
  return false;
}

/** 비동기 호출별 경계로 일반 impact 모드와 동시에 실행해도 상태를 섞지 않는다. */
export async function withFrozenInputs<T>(root: string, analyze: () => Promise<T>): Promise<T> {
  const state = { root: realpathSync(root), rejected: false };
  const result = await boundary.run(state, analyze);
  if (state.rejected) throw new FrozenInputError('capture analysis requires inputs outside the captured root; external config/dependencies are not frozen');
  return result;
}
