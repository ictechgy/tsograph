/**
 * 프로젝트 루트의 `package.json`과 잠금 파일에서 의존성의 주 버전을 읽는다(버전 구간 판정은 루트 밖 `package.json`과 잠금 파일의 중첩
 * 설치까지 본다 — {@link ProjectDependencies.versionWithin}).
 *
 * 경로 문법이 주 버전마다 다른 프레임워크(Express 4의 path-to-regexp 0.1과 Express 5의 8, @koa/router 13의 6과 14의 8)는
 * 설치된 주 버전을 알아야 한다. 잠금 파일(프로젝트 루트의 `package-lock.json`·`npm-shrinkwrap.json`·`pnpm-lock.yaml`·
 * `yarn.lock`·`bun.lock`)의 최상위 설치 버전을 먼저 보고, 없으면 `package.json` 범위가 한 주 버전에만 걸릴 때 그 값을 쓴다.
 * 그 밖(태그·`*`·여러 주 버전에 걸친 범위)은 모른다고 보고 호출자가 limitation으로 알린다.
 */

import { parse as parseYaml } from 'yaml';

import type { CommandFileSystem } from '../../cli/file-system.ts';
import { readBoundedConfigText } from '../../graph/bounded-config-reader.ts';
import { collectProjectFiles } from '../../schema/project-files.ts';
import { lookupEntry } from '../project-scan.ts';
import { readTextFile } from '../text-file.ts';

/** 잠금 파일·package.json 최대 크기(바이트)다. */
export const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;

/** 의존성 섹션 이름이다. */
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/** 프로젝트 루트에서 읽는 잠금 파일 이름이다(이 순서로 근거를 모은다). */
const LOCKFILE_NAMES = ['package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock'] as const;

/** 패키지 이름 → 설치 버전 목록 조회 함수다. */
type VersionLookup = (name: string) => readonly string[];

/**
 * 잠금 파일 하나의 조회 함수다. `top`은 프로젝트 루트에서 풀리는 최상위 설치 버전(npm `node_modules/<이름>`, pnpm 루트 importer),
 * `anywhere`는 잠금 파일 어디에 있든 모든 설치 버전(중첩 `node_modules/<이름>`, 모든 workspace importer)이다.
 *
 * npm·pnpm·yarn 잠금 파일은 한 번만 파싱·스캔해 만들고 이름마다 조회만 한다. 프레임워크마다 처음부터 다시 파싱하면
 * 수 MiB pnpm 잠금 파일에서 확인할 프레임워크 수만큼(최대 5번) YAML 파싱 시간이 곱해진다.
 */
interface LockfileIndex {
  readonly top: VersionLookup;
  readonly anywhere: VersionLookup;
}

/** yarn 잠금 파일 항목 하나(머리 줄의 키 목록과 그 아래 첫 `version` 값)다. */
interface YarnEntry {
  /** 앞 따옴표를 뗀 키(`<이름>@<범위>…`) */
  readonly keys: readonly string[];
  /** 설치 버전 */
  readonly version: string;
}

/**
 * 루트 package.json 상태다. `unusable`은 파일은 있는데 선언을 읽지 못한 경우(깨진 JSON, UTF-8 아님, 크기 상한 초과,
 * symlink)다 — 없는 것과 달리 프레임워크를 감지하지 못한 이유를 limitation으로 알려야 한다.
 */
export type ManifestState = 'absent' | 'parsed' | 'unusable';

/** 읽은 프로젝트 의존성이다. */
export interface ProjectDependencies {
  /** 루트 package.json 상태 */
  readonly manifest: ManifestState;
  /** 선언한 이름 → 범위 문자열 */
  readonly declared: ReadonlyMap<string, string>;
  /** 이름 → 확정한 주 버전(잠금 파일 우선). 모르면 없다. */
  majorOf(name: string): number | undefined;
  /**
   * 프로젝트 어디서든 설치될 수 있는 버전이 모두 `[low, high)` 안이면 true, 모두 밖이면 false, 정하지 못하면 undefined다. 후보는
   * 잠금 파일 어디에든 있는 설치 버전(중첩 `node_modules`, 모든 workspace importer — 없으면 루트 선언 범위)과, 루트 밖 모든
   * `package.json`의 선언 범위다({@link decideWithin}). workspace 패키지가 다른 버전을 고정하면 그 패키지의 파일은 그 버전으로 풀리므로
   * 루트 것만 보면 안 된다. 루트 밖 `package.json`은 처음 물을 때 한 번 찾는다.
   */
  versionWithin(name: string, low: string, high: string): boolean | undefined;
}

/** 비교할 수 있는 `major.minor.patch` 버전이다. */
type Version = readonly [number, number, number];

/**
 * 프로젝트 루트의 의존성을 읽는다. symlink인 파일은 따라가지 않는다.
 *
 * @param fileSystem 파일 시스템
 * @param project 프로젝트 realpath
 * @returns 의존성
 */
export async function readProjectDependencies(fileSystem: CommandFileSystem, project: string): Promise<ProjectDependencies> {
  const manifest = await readManifest(fileSystem, project);
  const declared = manifest.declared ?? new Map<string, string>();
  const lockfiles: LockfileIndex[] = [];
  for (const name of LOCKFILE_NAMES) {
    const text = await readRootFile(fileSystem, project, name);
    if (text !== undefined) lockfiles.push(lazyLockfileIndex(name, text));
  }
  const cache = new Map<string, number | undefined>();
  let nested: NestedDeclarations | undefined;
  return {
    manifest: manifest.state,
    declared,
    majorOf: (name) => {
      if (!cache.has(name)) cache.set(name, decideMajor(name, declared.get(name), lockfiles));
      return cache.get(name);
    },
    versionWithin: (name, low, high) => {
      nested ??= nestedDeclarations(project);
      const candidates = { locked: lockfiles.flatMap((lookup) => lookup.anywhere(name)), range: declared.get(name), nested: nested(name) };
      return decideWithin(candidates, parseVersion(low)!, parseVersion(high)!);
    },
  };
}

/** 이름 → 루트 밖 `package.json`들이 선언한 범위 목록(찾기가 불완전하거나 읽지 못한 `package.json`이 있으면 undefined)이다. */
type NestedDeclarations = (name: string) => readonly string[] | undefined;

/**
 * 루트 밖 `package.json`을 모두 찾아 의존성 선언을 읽는다(한 번만 걷는다). 소스 걷기와 같은 규칙(`node_modules`·`dist` 같은 이름과 점
 * 디렉터리는 건너뛰고 symlink는 따라가지 않는다)이고, 걷기가 상한에 걸리거나 읽지 못한 디렉터리·따라가지 않은 symlink·금지 문자 이름이
 * 있거나, 찾은 `package.json`을 읽지 못하면 다른 선언이 숨어 있을 수 있어 모든 이름에 undefined다.
 *
 * @param project 프로젝트 realpath
 * @returns 조회 함수
 */
function nestedDeclarations(project: string): NestedDeclarations {
  const walk = collectProjectFiles(project, { includeFile: (name) => name === 'package.json', excludedDirectories: new Set() });
  if (walk.truncated || walk.unreadableDirectories > 0 || walk.skippedSymlinks > 0 || walk.unsafeNames > 0) return () => undefined;
  const manifests: Map<string, string>[] = [];
  for (const [path, absolute] of walk.files) {
    if (path === 'package.json') continue;
    const read = readBoundedConfigText(absolute, MAX_MANIFEST_BYTES, { noFollow: true });
    const ranges = read.ok ? declaredRanges(read.text) : undefined;
    if (ranges === undefined) return () => undefined;
    manifests.push(ranges);
  }
  return (name) => manifests.flatMap((ranges) => (ranges.has(name) ? [ranges.get(name)!] : []));
}

/** 설치될 수 있는 버전의 근거다. */
interface VersionCandidates {
  /** 잠금 파일 어디에든 있는 설치 버전 */
  readonly locked: readonly string[];
  /** 루트 `package.json`의 선언 범위 */
  readonly range: string | undefined;
  /** 루트 밖 `package.json`의 선언 범위(모르면 undefined) */
  readonly nested: readonly string[] | undefined;
}

/**
 * 설치될 수 있는 버전이 구간 `[low, high)` 안인지 정한다. 후보 구간은 잠금 파일 버전(하나라도 있으면 루트 선언 범위 대신 쓴다 — 잠금
 * 파일이 그 선언을 푼 결과다)과 루트 밖 선언 범위다(그 패키지가 루트 잠금 파일 밖에서 설치됐을 수 있어 늘 넣는다). 후보가 모두 구간 안이면
 * true, 모두 밖이면 false, 섞이거나 읽지 못한 후보가 있거나 후보가 없으면 undefined다.
 *
 * @param candidates 버전 근거
 * @param low 구간 아래(포함)
 * @param high 구간 위(제외)
 * @returns 안이면 true, 밖이면 false, 모르면 undefined
 */
function decideWithin(candidates: VersionCandidates, low: Version, high: Version): boolean | undefined {
  if (candidates.nested === undefined) return undefined;
  const points = candidates.locked.map((text) => {
    const version = parseVersion(text);
    return version === undefined ? undefined : { low: version, high: [version[0], version[1], version[2] + 1] as Version };
  });
  const declared = candidates.locked.length > 0 || candidates.range === undefined ? [] : [candidates.range];
  const intervals = [...points, ...[...declared, ...candidates.nested].map(rangeBounds)];
  if (intervals.length === 0 || intervals.some((bounds) => bounds === undefined)) return undefined;
  const inside = intervals.map((bounds) => compareVersions(bounds!.low, low) >= 0 && compareVersions(bounds!.high, high) <= 0);
  const outside = intervals.map((bounds) => compareVersions(bounds!.high, low) <= 0 || compareVersions(bounds!.low, high) >= 0);
  return inside.every(Boolean) ? true : outside.every(Boolean) ? false : undefined;
}

/**
 * 선언 범위가 허용하는 버전 구간 `[low, high)`이다. 정확한 버전(`4.5.1`·`=4.5.1`·`v4.5.1`), `^M.m.p`(M ≥ 1이면 다음 주 버전 전까지),
 * `~M.m.p`(다음 부 버전 전까지)만 읽는다. 그 밖(태그·`*`·`x`·여러 조건·`^0.x`·프리릴리스)은 undefined다.
 *
 * @param range 범위
 * @returns 구간 또는 undefined
 */
export function rangeBounds(range: string): { readonly low: Version; readonly high: Version } | undefined {
  const match = /^([\^~=v]?)\s*(\d+\.\d+\.\d+)$/u.exec(range.trim().replace(/^npm:[^@]+@/u, ''));
  const low = match === null ? undefined : parseVersion(match[2]!);
  if (low === undefined) return undefined;
  const [major, minor, patch] = low;
  if (match![1] === '^') return major === 0 ? undefined : { low, high: [major + 1, 0, 0] };
  if (match![1] === '~') return { low, high: [major, minor + 1, 0] };
  return { low, high: [major, minor, patch + 1] };
}

/**
 * `major.minor.patch` 문자열을 읽는다(앞의 `v` 허용). 프리릴리스·빌드 표식이 붙으면 구간 비교를 하지 않으려고 undefined다.
 *
 * @param text 버전 문자열
 * @returns 버전 또는 undefined
 */
function parseVersion(text: string): Version | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/u.exec(text.trim());
  return match === null ? undefined : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/**
 * 두 버전을 비교한다.
 *
 * @param left 왼쪽
 * @param right 오른쪽
 * @returns 왼쪽이 작으면 음수, 같으면 0, 크면 양수
 */
function compareVersions(left: Version, right: Version): number {
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/**
 * 루트 package.json을 읽어 상태와 선언 범위를 돌려준다.
 *
 * @param fileSystem 파일 시스템
 * @param project 프로젝트 realpath
 * @returns 상태와 선언 범위(읽지 못했으면 undefined)
 */
async function readManifest(fileSystem: CommandFileSystem, project: string): Promise<{ state: ManifestState; declared: Map<string, string> | undefined }> {
  if ((await lookupEntry(fileSystem, project, 'package.json')).kind === 'absent') return { state: 'absent', declared: undefined };
  const text = await readRootFile(fileSystem, project, 'package.json');
  const declared = text === undefined ? undefined : declaredRanges(text);
  return { state: declared === undefined ? 'unusable' : 'parsed', declared };
}

/**
 * 루트의 일반 파일 하나를 텍스트로 읽는다.
 *
 * @param fileSystem 파일 시스템
 * @param project 프로젝트 realpath
 * @param name 파일 이름
 * @returns 텍스트 또는 undefined
 */
async function readRootFile(fileSystem: CommandFileSystem, project: string, name: string): Promise<string | undefined> {
  if ((await lookupEntry(fileSystem, project, name)).kind !== 'file') return undefined;
  const read = await readTextFile(fileSystem, `${project}/${name}`, MAX_MANIFEST_BYTES);
  return read.kind === 'text' ? read.text : undefined;
}

/**
 * package.json 텍스트에서 선언 범위를 모은다.
 *
 * @param text package.json 텍스트
 * @returns 이름 → 범위, 깨진 JSON이면 undefined
 */
export function declaredRanges(text: string): Map<string, string> | undefined {
  const ranges = new Map<string, string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 깨진 package.json은 선언을 알 수 없다는 뜻이다. 호출자가 `unusable` 상태로 limitation을 낸다.
    return undefined;
  }
  for (const field of DEPENDENCY_FIELDS) {
    const section = isRecord(parsed) ? parsed[field] : undefined;
    if (!isRecord(section)) continue;
    for (const [name, range] of Object.entries(section)) {
      if (typeof range === 'string' && !ranges.has(name)) ranges.set(name, range);
    }
  }
  return ranges;
}

/**
 * 처음 조회할 때 잠금 파일을 한 번만 색인하는 조회 함수를 만든다.
 *
 * 프레임워크를 하나도 확인하지 않는 프로젝트(Next 전용 등)는 잠금 파일을 파싱하지 않는다(예전처럼 조회할 때만 파싱한다).
 *
 * @param file 파일 이름
 * @param text 텍스트
 * @returns 조회 함수
 */
function lazyLockfileIndex(file: string, text: string): LockfileIndex {
  let index: LockfileIndex | undefined;
  return {
    top: (name) => (index ??= indexLockfile(file, text)).top(name),
    anywhere: (name) => (index ??= indexLockfile(file, text)).anywhere(name),
  };
}

/**
 * 주 버전을 정한다: 잠금 파일의 최상위 버전들이 한 주 버전이면 그 값, 아니면 선언 범위의 주 버전.
 *
 * @param name 패키지 이름
 * @param range 선언 범위
 * @param lockfiles 잠금 파일별 조회 함수
 * @returns 주 버전 또는 undefined
 */
function decideMajor(name: string, range: string | undefined, lockfiles: readonly LockfileIndex[]): number | undefined {
  const majors = new Set(lockfiles.flatMap((lookup) => lookup.top(name)).map(majorOfVersion).filter((major) => major !== undefined));
  if (majors.size === 1) return [...majors][0];
  if (majors.size > 1) return undefined;
  return range === undefined ? undefined : majorOfRange(range);
}

/**
 * semver 문자열의 주 버전이다.
 *
 * @param version 버전
 * @returns 주 버전 또는 undefined
 */
function majorOfVersion(version: string): number | undefined {
  const match = /^v?(\d+)\.\d+\.\d+/u.exec(version.trim());
  return match === null ? undefined : Number(match[1]);
}

/**
 * 범위가 한 주 버전에만 걸리면 그 값이다(`4.1.0`·`^4.1.0`·`~4.1.0`·`4.x`·`4`·`>=4.0.0 <5`).
 *
 * @param range 범위
 * @returns 주 버전 또는 undefined
 */
export function majorOfRange(range: string): number | undefined {
  const trimmed = range.trim().replace(/^npm:[^@]+@/u, '');
  const single = /^[\^~=v]?\s*(\d+)(?:\.(?:\d+|x|\*)(?:\.(?:\d+|x|\*))?(?:-[0-9A-Za-z.-]+)?)?$/u.exec(trimmed);
  if (single !== null && !(trimmed.startsWith('^') && single[1] === '0')) return Number(single[1]);
  const bounded = /^>=\s*(\d+)\.\d+(?:\.\d+)?\s+<\s*(\d+)(?:\.0){0,2}$/u.exec(trimmed);
  if (bounded !== null && Number(bounded[2]) === Number(bounded[1]) + 1) return Number(bounded[1]);
  return undefined;
}

/**
 * 잠금 파일에서 패키지의 최상위 설치 버전을 뽑는다.
 *
 * @param file 파일 이름
 * @param text 텍스트
 * @param name 패키지 이름
 * @returns 버전 목록
 */
export function lockedVersions(file: string, text: string, name: string): string[] {
  return [...indexLockfile(file, text).top(name)];
}

/**
 * 잠금 파일 어디에든(중첩 `node_modules`, 모든 workspace importer) 있는 패키지의 설치 버전을 뽑는다.
 *
 * @param file 파일 이름
 * @param text 텍스트
 * @param name 패키지 이름
 * @returns 버전 목록
 */
export function lockedVersionsAnywhere(file: string, text: string, name: string): string[] {
  return [...indexLockfile(file, text).anywhere(name)];
}

/**
 * 잠금 파일을 형식에 맞게 한 번 파싱·스캔해 이름별 조회 함수를 만든다.
 *
 * bun 텍스트 잠금 파일은 파싱하지 않고 지금처럼 이름마다 리터럴로 시작하는 정규식으로 찾는다. 모든 이름을 한 번에 모으는
 * 범용 정규식보다 빠르기 때문이다(4 MiB 파일에서 이름 5개 약 1 ms 대 범용 1회 약 20 ms).
 *
 * @param file 파일 이름
 * @param text 텍스트
 * @returns 조회 함수
 */
function indexLockfile(file: string, text: string): LockfileIndex {
  if (file === 'package-lock.json' || file === 'npm-shrinkwrap.json') return npmIndex(text);
  if (file === 'pnpm-lock.yaml') return pnpmIndex(text);
  if (file === 'yarn.lock') {
    const lookup = yarnIndex(text);
    return { top: lookup, anywhere: lookup };
  }
  return { top: (name) => bunVersions(text, name, false), anywhere: (name) => bunVersions(text, name, true) };
}

/**
 * npm 잠금 파일(v2+ `packages["node_modules/<name>"]`, v1 `dependencies`)의 조회 함수다. `anywhere`는 v2+의 중첩 키
 * (`packages/api/node_modules/<name>`, `node_modules/a/node_modules/<name>`)와 v1의 중첩 `dependencies`까지 모은다.
 *
 * @param text 텍스트
 * @returns 조회 함수
 */
function npmIndex(text: string): LockfileIndex {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // 깨진 잠금 파일은 근거로 쓰지 않는다(package.json 범위로 판단한다).
    return { top: () => [], anywhere: () => [] };
  }
  const document = isRecord(parsed) ? parsed : {};
  const packages = isRecord(document['packages']) ? document['packages'] : {};
  const dependencies = isRecord(document['dependencies']) ? document['dependencies'] : {};
  const versionOf = (entry: unknown): string[] => (isRecord(entry) && typeof entry['version'] === 'string' ? [entry['version']] : []);
  return {
    top: (name) => {
      const entry = packages[`node_modules/${name}`];
      return isRecord(entry) && typeof entry['version'] === 'string' ? [entry['version']] : versionOf(dependencies[name]);
    },
    anywhere: (name) => [
      ...Object.entries(packages).flatMap(([key, entry]) => (key === `node_modules/${name}` || key.endsWith(`/node_modules/${name}`) ? versionOf(entry) : [])),
      ...legacyVersions(dependencies, name),
    ],
  };
}

/**
 * npm v1 잠금 파일의 중첩 `dependencies` 트리에서 이름의 버전을 모두 모은다(재귀 없이 걷는다).
 *
 * @param dependencies 최상위 `dependencies`
 * @param name 패키지 이름
 * @returns 버전 목록
 */
function legacyVersions(dependencies: Record<string, unknown>, name: string): string[] {
  const versions: string[] = [];
  const pending: Record<string, unknown>[] = [dependencies];
  while (pending.length > 0) {
    const level = pending.pop()!;
    for (const [key, entry] of Object.entries(level)) {
      if (!isRecord(entry)) continue;
      if (key === name && typeof entry['version'] === 'string') versions.push(entry['version']);
      if (isRecord(entry['dependencies'])) pending.push(entry['dependencies']);
    }
  }
  return versions;
}

/**
 * pnpm 잠금 파일의 루트 importer(v6+) 또는 최상위 `dependencies`(v5) 조회 함수다. `anywhere`는 모든 importer(workspace 패키지)를
 * 본다. 의존성 섹션 네 개만 남겨 `packages`·`snapshots` 같은 큰 부분은 파싱 뒤 버린다.
 *
 * @param text 텍스트
 * @returns 조회 함수
 */
function pnpmIndex(text: string): LockfileIndex {
  let parsed: unknown;
  try {
    parsed = parseYaml(text, { maxAliasCount: 100 });
  } catch {
    // 깨진 잠금 파일은 근거로 쓰지 않는다.
    return { top: () => [], anywhere: () => [] };
  }
  const document = isRecord(parsed) ? parsed : {};
  const importers = isRecord(document['importers']) ? document['importers'] : {};
  const sectionsOf = (importer: Record<string, unknown>): Record<string, unknown>[] => DEPENDENCY_FIELDS.map((field) => importer[field]).filter(isRecord);
  const rootSections = sectionsOf(isRecord(importers['.']) ? importers['.'] : document);
  const allSections = Object.keys(importers).length > 0 ? Object.values(importers).filter(isRecord).flatMap(sectionsOf) : rootSections;
  const lookup = (sections: readonly Record<string, unknown>[]): VersionLookup => (name) => sections.flatMap((section) => {
    const entry = section[name];
    const version = isRecord(entry) ? entry['version'] : entry;
    return typeof version === 'string' ? [version.replace(/\(.*$/u, '')] : [];
  });
  return { top: lookup(rootSections), anywhere: lookup(allSections) };
}

/**
 * yarn 잠금 파일(classic `version "x"`, berry `version: x`)의 조회 함수다. 텍스트는 한 번만 줄로 나눠 항목(머리 줄 키와
 * 첫 `version` 값)을 모으고, 이름마다 키가 `<이름>@`로 시작하는 항목의 버전을 파일 순서대로 돌려준다.
 *
 * @param text 텍스트
 * @returns 조회 함수
 */
function yarnIndex(text: string): VersionLookup {
  const entries: YarnEntry[] = [];
  let keys: readonly string[] | undefined;
  for (const line of text.split('\n')) {
    if (line.length > 0 && !line.startsWith(' ') && !line.startsWith('#')) {
      keys = line.replace(/^"/u, '').split(/,\s*/u).map((key) => key.replace(/^"/u, ''));
      continue;
    }
    if (keys === undefined) continue;
    const version = /^ {2}version:? "?([^"\s]+)"?/u.exec(line);
    if (version === null) continue;
    entries.push({ keys, version: version[1]! });
    keys = undefined;
  }
  return (name) => {
    const prefix = `${name}@`;
    return entries.filter((entry) => entry.keys.some((key) => key.startsWith(prefix))).map((entry) => entry.version);
  };
}

/**
 * bun 텍스트 잠금 파일의 `"<name>": ["<name>@x.y.z", …]` 항목이다. `nested`면 workspace·중첩 설치 키(`"api/<name>"`)도 모은다.
 *
 * @param text 텍스트
 * @param name 패키지 이름
 * @param nested 중첩 키도 모을지
 * @returns 버전 목록
 */
function bunVersions(text: string, name: string, nested: boolean): string[] {
  const escaped = name.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&');
  const key = nested ? `"(?:[^"\\n]*/)?${escaped}"` : `"${escaped}"`;
  const pattern = new RegExp(`${key}: \\["${escaped}@(\\d+\\.\\d+\\.\\d+[^"]*)"`, 'gu');
  return [...text.matchAll(pattern)].map((match) => match[1]!);
}

/**
 * JSON 객체인지 본다.
 *
 * @param value 값
 * @returns 객체면 true
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
