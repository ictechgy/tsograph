/**
 * 프로젝트에서 Prisma 관련 입력(버전·스키마 파일·generator 출력·TypedSQL 파일)을 모은다.
 *
 * 추출의 첫 단계다. 파일 트리는 한 번만 걷고, 이후 단계는 이 결과만 본다.
 */

import { basename, dirname, join, resolve } from 'node:path';
import { readdirSync } from 'node:fs';

import { compareStrings } from '../exchange/sorted-json.ts';
import { isWithinDirectory } from './module-resolver.ts';
import { buildPrismaCatalog, type LoadedSchemaFile, mergePrismaCatalogs, type PrismaCatalog, stringProperty } from './prisma-catalog.ts';
import { locatePrismaSchemas, readManifest, type SchemaLocation, type SchemaRoot } from './prisma-locate.ts';
import { parsePrismaSchema, type PrismaBlock } from './prisma-schema.ts';
import type { NamedPackage, SchemaScope } from './prisma-scope.ts';
import {
  decideNamingRules,
  LOCKFILE_NAMES,
  type NamingDecision,
  type ObservedVersion,
  type TrackedPackage,
  versionFromSpecifier,
  versionsFromLockfile,
} from './prisma-version.ts';
import { collectProjectFiles, type ProjectFiles, toPosixRelative } from './project-files.ts';
import { LinkFreePaths, type ProjectReader } from './project-reader.ts';
import { isSourceFileName } from './source-module.ts';
import { SourceText } from './source-text.ts';

/** 클라이언트 import를 추적하는 generator provider다. */
const clientGenerators: ReadonlySet<string> = new Set(['prisma-client-js', 'prisma-client']);

/** 모은 Prisma 입력이다. */
export interface PrismaProject {
  readonly walk: ProjectFiles;
  readonly naming: NamingDecision;
  readonly location: SchemaLocation;
  readonly schemaFiles: readonly LoadedSchemaFile[];
  readonly catalog: PrismaCatalog | undefined;
  /**
   * 스키마 루트마다의 소유 범위와 그 스키마만의 이름 표다(스키마 파일이 있는 루트만). 제 스키마를 가리켰지만 읽지 못한 패키지도
   * 이름 표 없는 범위로 들어 있다.
   */
  readonly scopes: readonly SchemaScope[];
  /** 이름이 있는 package.json이다(다른 패키지의 스키마를 이름으로 가져오는 import를 알아보는 데 쓴다). */
  readonly packages: readonly NamedPackage[];
  /** generator output 절대 디렉터리다(소스 스캔에서 제외하고 import 출처로 쓴다). */
  readonly outputDirectories: readonly string[];
  /** TypedSQL `.sql` 파일 절대 경로다. */
  readonly typedSqlFiles: readonly string[];
  /** 프로젝트 안 Prisma 의존 흔적(package.json 의존 또는 버전 관측)이 있는지다. */
  readonly usesPrisma: boolean;
  readonly counts: PrismaProjectCounts;
}

/** 입력 단계의 공백 계수다. */
export interface PrismaProjectCounts {
  schemasOutsideProject: number;
  unresolvedGeneratorOutputs: number;
  /** 프로젝트 루트이거나 그 조상이라 소스 제외·출처 판정에 쓰지 않은 generator output 수다. */
  generatorOutputsContainingProject: number;
  unresolvedTypedSql: number;
  /** 스키마·설정·TypedSQL 탐색이 따라가지 않은 링크 중 걷기가 세지 않은 수다(걷기 계수에 더한다). */
  skippedSymlinks: number;
}

/**
 * 프로젝트의 Prisma 입력을 모은다.
 *
 * @param root 프로젝트 realpath
 * @param reader 파일 읽기 도우미
 * @returns Prisma 입력
 */
export function loadPrismaProject(root: string, reader: ProjectReader): PrismaProject {
  const walk = collectProjectFiles(root, { includeFile: isInterestingFile, excludedDirectories: new Set() });
  const byName = (predicate: (name: string) => boolean): string[] =>
    [...walk.files.values()].filter((path) => predicate(basename(path)));
  const packageFiles = byName((name) => name === 'package.json');
  const observed = observeVersions(root, byName((name) => LOCKFILE_NAMES.includes(name)), packageFiles, reader);
  const naming = decideNamingRules(observed);
  const paths = new LinkFreePaths(root);
  const location = locatePrismaSchemas({
    root,
    configFiles: byName((name) => /^prisma\.config\.[cm]?[jt]s$/u.test(name)),
    packageFiles,
    observedVersions: observed,
    reader,
    paths,
  });
  const counts: PrismaProjectCounts = {
    schemasOutsideProject: 0, unresolvedGeneratorOutputs: 0, generatorOutputsContainingProject: 0, unresolvedTypedSql: 0, skippedSymlinks: 0,
  };
  const schemaFiles = loadSchemaFiles(root, location, reader, counts);
  const bySchema = filesBySchemaRoot(root, location, schemaFiles);
  const scopes = [...schemaScopes(root, bySchema, naming), ...unreadScopes(location, bySchema)];
  const catalog = mergePrismaCatalogs(scopes.flatMap((scope) => scope.catalog ?? []));
  const generators = generatorBlocks(root, schemaFiles);
  const sqlFiles = typedSqlFiles(root, bySchema, counts, paths);
  counts.skippedSymlinks = [...paths.skippedLinks].filter((link) => !walk.skippedSymlinkPaths.has(link)).length;
  return {
    walk,
    naming,
    location,
    schemaFiles,
    catalog,
    scopes,
    packages: namedPackages(packageFiles, reader),
    outputDirectories: outputDirectories(root, generators, counts),
    typedSqlFiles: sqlFiles,
    usesPrisma: observed.length > 0 || packageFiles.some((path) => manifestUsesPrisma(path, reader)),
    counts,
  };
}

/**
 * 스키마 루트마다 그 스키마만의 이름 표와 소유 범위를 만든다. 스키마 파일이 없는 루트(다른 루트가 먼저 가져간 파일뿐인
 * 루트)는 뺀다. output 계수는 프로젝트 전체 계수와 겹치지 않게 따로 센다.
 *
 * @param root 프로젝트 realpath
 * @param bySchema 스키마 루트 → 그 루트의 스키마 파일
 * @param naming 이름 규칙 판정
 * @returns 범위 목록(루트 순)
 */
function schemaScopes(root: string, bySchema: ReadonlyMap<SchemaRoot, readonly LoadedSchemaFile[]>, naming: NamingDecision): SchemaScope[] {
  const scopes: SchemaScope[] = [];
  for (const [schemaRoot, files] of bySchema) {
    if (files.length === 0) continue;
    const own: PrismaProjectCounts = {
      schemasOutsideProject: 0, unresolvedGeneratorOutputs: 0, generatorOutputsContainingProject: 0, unresolvedTypedSql: 0, skippedSymlinks: 0,
    };
    const outputs = outputDirectories(root, generatorBlocks(root, files), own);
    scopes.push({
      baseDirectories: schemaRoot.baseDirectories,
      catalog: buildPrismaCatalog(files, naming.rules),
      outputDirectories: outputs,
      outputsResolved: own.unresolvedGeneratorOutputs === 0 && own.generatorOutputsContainingProject === 0,
    });
  }
  return scopes;
}

/**
 * 제 스키마를 가리켰지만 읽지 못한 패키지의 범위를 만든다: 설정을 읽지 못했거나 가리킨 경로가 없거나, 스키마 파일이 모두
 * 프로젝트 밖이라 하나도 읽지 못한 루트다. 이름 표가 없는 범위로 남겨, 그 패키지의 파일이 다른 패키지의 스키마 이름을 빌리지
 * 않게 한다. 예전에는 이런 패키지가 범위 목록에서 빠져, 스키마가 하나만 남은 것처럼 그 패키지의 `db.order`를 다른 패키지의
 * 테이블로 확정했다(재검토 5차 H10).
 *
 * @param location 스키마 탐색 결과
 * @param bySchema 스키마 루트 → 그 루트의 스키마 파일
 * @returns 이름 표 없는 범위 목록
 */
function unreadScopes(location: SchemaLocation, bySchema: ReadonlyMap<SchemaRoot, readonly LoadedSchemaFile[]>): SchemaScope[] {
  const claimed = new Set<string>();
  for (const [schemaRoot, files] of bySchema) {
    if (files.length > 0) for (const path of schemaRoot.files) claimed.add(path);
  }
  // 파일을 하나도 읽지 못한 루트만이다. 다른 루트가 먼저 가져간 파일뿐인 루트는 그 루트의 범위가 이미 있다.
  const unloaded = [...bySchema]
    .filter(([schemaRoot, files]) => files.length === 0 && !schemaRoot.files.some((path) => claimed.has(path)))
    .flatMap(([schemaRoot]) => schemaRoot.baseDirectories);
  return [...new Set([...location.unreadBases, ...unloaded])].sort(compareStrings)
    .map((base) => ({ baseDirectories: [base], catalog: undefined, outputDirectories: [], outputsResolved: true }));
}

/**
 * 이름이 있는 package.json을 모은다.
 *
 * @param packageFiles package.json 절대 경로
 * @param reader 파일 읽기 도우미
 * @returns 이름과 디렉터리
 */
function namedPackages(packageFiles: readonly string[], reader: ProjectReader): NamedPackage[] {
  const packages: NamedPackage[] = [];
  for (const path of packageFiles) {
    const manifest = readManifest(path, reader);
    const name = manifest?.name;
    if (manifest === undefined || typeof name !== 'string' || name === '') continue;
    packages.push('exports' in manifest ? { name, directory: dirname(path), exports: manifest.exports } : { name, directory: dirname(path) });
  }
  return packages;
}

/**
 * 트리 탐색에서 모을 파일인지 본다. 선언 파일(`.d.ts`)은 소스로 파싱하지 않고, Cloudflare D1 바인딩 선언
 * (`wrangler types`가 만드는 `interface Env { DB: D1Database }`)을 찾을 때만 읽는다.
 *
 * @param name 파일 이름
 * @returns 모으면 true
 */
function isInterestingFile(name: string): boolean {
  return isSourceFileName(name) || isDeclarationFileName(name) || name === 'package.json' || LOCKFILE_NAMES.includes(name);
}

/**
 * 파일 이름이 TypeScript 선언 파일인지 본다.
 *
 * @param name 파일 이름
 * @returns 선언 파일이면 true
 */
export function isDeclarationFileName(name: string): boolean {
  return /\.d\.[cm]?ts$/u.test(name);
}

/**
 * 잠금 파일(없으면 package.json 명세)에서 Prisma 패키지 버전을 모은다.
 *
 * @param root 프로젝트 realpath
 * @param lockfiles 잠금 파일 절대 경로
 * @param packageFiles package.json 절대 경로
 * @param reader 파일 읽기 도우미
 * @returns 관찰 버전
 */
function observeVersions(root: string, lockfiles: readonly string[], packageFiles: readonly string[], reader: ProjectReader): ObservedVersion[] {
  const observed: ObservedVersion[] = [];
  for (const path of lockfiles) {
    const text = reader.read(path)?.text;
    if (text === undefined) continue;
    const source = toPosixRelative(root, path);
    for (const entry of versionsFromLockfile(basename(path), text)) observed.push({ ...entry, source });
  }
  if (observed.length > 0) return observed;
  for (const path of packageFiles) observed.push(...manifestVersions(root, path, reader));
  return observed;
}

/**
 * package.json 의존성 명세에서 버전을 뽑는다(잠금 파일이 없을 때만).
 *
 * @param root 프로젝트 realpath
 * @param path package.json 절대 경로
 * @param reader 파일 읽기 도우미
 * @returns 관찰 버전. 범위를 정할 수 없는 명세는 버전 없는 'unknown'으로 싣는다
 */
function manifestVersions(root: string, path: string, reader: ProjectReader): ObservedVersion[] {
  const manifest = readManifest(path, reader);
  const result: ObservedVersion[] = [];
  for (const section of ['dependencies', 'devDependencies']) {
    const entries = manifest?.[section];
    if (typeof entries !== 'object' || entries === null) continue;
    for (const name of ['prisma', '@prisma/client', '@prisma/orm-family-sql'] as const satisfies readonly TrackedPackage[]) {
      const specifier = (entries as Record<string, unknown>)[name];
      if (typeof specifier !== 'string') continue;
      result.push({ packageName: name, version: versionFromSpecifier(specifier) ?? specifier, source: toPosixRelative(root, path) });
    }
  }
  return result;
}

/**
 * package.json이 Prisma에 의존하는지 본다.
 *
 * @param path package.json 절대 경로
 * @param reader 파일 읽기 도우미
 * @returns 의존하면 true
 */
function manifestUsesPrisma(path: string, reader: ProjectReader): boolean {
  const manifest = readManifest(path, reader);
  return ['dependencies', 'devDependencies'].some((section) => {
    const entries = manifest?.[section];
    return typeof entries === 'object' && entries !== null
      && ['prisma', '@prisma/client', '@prisma/orm-family-sql'].some((name) => name in entries);
  });
}

/**
 * 스키마 파일을 읽고 파싱한다. 프로젝트 밖 파일은 위치를 표현할 수 없어 읽지 않고 센다.
 *
 * @param root 프로젝트 realpath
 * @param location 스키마 탐색 결과
 * @param reader 파일 읽기 도우미
 * @param counts 계수(갱신된다)
 * @returns 파싱한 스키마 파일(경로 순)
 */
function loadSchemaFiles(root: string, location: SchemaLocation, reader: ProjectReader, counts: PrismaProjectCounts): LoadedSchemaFile[] {
  const paths = [...new Set(location.roots.flatMap((schemaRoot) => schemaRoot.files))].sort(compareStrings);
  const files: LoadedSchemaFile[] = [];
  for (const path of paths) {
    const relative = toPosixRelative(root, path);
    if (relative.startsWith('../') || relative === '..') {
      counts.schemasOutsideProject++;
      continue;
    }
    const text = reader.read(path)?.text;
    if (text !== undefined) files.push({ path: relative, text: new SourceText(text), parsed: parsePrismaSchema(text) });
  }
  return files;
}

/**
 * 읽은 스키마 파일을 스키마 루트별로 나눈다. 서로 다른 패키지의 스키마는 provider·generator·TypedSQL 설정이 독립이라
 * 루트마다 따로 판정한다(여러 파일로 된 한 스키마는 한 루트로 함께 둔다). 두 루트가 같은 파일을 가리키면 앞 루트에만 둔다.
 *
 * @param root 프로젝트 realpath
 * @param location 스키마 탐색 결과
 * @param files 읽은 스키마 파일
 * @returns 스키마 루트 → 그 루트의 파일(읽지 못한 루트는 빈 목록)
 */
function filesBySchemaRoot(root: string, location: SchemaLocation, files: readonly LoadedSchemaFile[]): Map<SchemaRoot, LoadedSchemaFile[]> {
  const unclaimed = new Map(files.map((file) => [file.path, file]));
  const result = new Map<SchemaRoot, LoadedSchemaFile[]>();
  for (const schemaRoot of location.roots) {
    const own: LoadedSchemaFile[] = [];
    for (const path of schemaRoot.files) {
      const relative = toPosixRelative(root, path);
      const file = unclaimed.get(relative);
      if (file === undefined) continue;
      unclaimed.delete(relative);
      own.push(file);
    }
    result.set(schemaRoot, own);
  }
  return result;
}

/** generator 블록과 그 파일의 절대 디렉터리다. */
interface GeneratorBlock {
  readonly block: PrismaBlock;
  readonly directory: string;
}

/**
 * 스키마 파일들의 generator 블록을 모은다.
 *
 * @param root 프로젝트 realpath
 * @param files 스키마 파일
 * @returns generator 블록
 */
function generatorBlocks(root: string, files: readonly LoadedSchemaFile[]): GeneratorBlock[] {
  return files.flatMap((file) => file.parsed.blocks
    .filter((block) => block.kind === 'generator')
    .map((block) => ({ block, directory: dirname(resolve(root, file.path)) })));
}

/**
 * 클라이언트 generator의 output 디렉터리를 절대 경로로 모은다(스키마 파일 기준 상대 경로).
 * 프로젝트 루트이거나 그 조상인 output은 빼고 센다 — 소스 제외에 쓰면 모든 소스가 조용히 빠지고,
 * 출처 판정에 쓰면 모든 상대 import가 Prisma 클라이언트로 보인다.
 *
 * @param root 프로젝트 realpath
 * @param generators generator 블록
 * @param counts 계수(갱신된다)
 * @returns 절대 디렉터리(정렬, 중복 없음)
 */
function outputDirectories(root: string, generators: readonly GeneratorBlock[], counts: PrismaProjectCounts): string[] {
  const directories = new Set<string>();
  for (const { block, directory } of generators) {
    const provider = stringProperty(block, 'provider');
    if (provider === undefined || !clientGenerators.has(provider) || !block.properties.has('output')) continue;
    const output = stringProperty(block, 'output');
    const resolved = output === undefined ? undefined : resolve(directory, output);
    if (resolved === undefined) counts.unresolvedGeneratorOutputs++;
    else if (isWithinDirectory(root, resolved)) counts.generatorOutputsContainingProject++;
    else directories.add(resolved);
  }
  return [...directories].sort(compareStrings);
}

/**
 * TypedSQL이 켜진 스키마의 `.sql` 파일을 모은다(설정 `typedSql.path` 또는 `<스키마 루트>/sql`, 최상위만). 미리보기
 * 기능은 스키마(루트)마다 본다: 한 패키지의 generator가 `typedSql`을 켰다고 다른 패키지의 `sql/` 폴더를 읽지 않는다.
 *
 * @param root 프로젝트 realpath
 * @param bySchema 스키마 루트 → 그 루트의 스키마 파일
 * @param counts 계수(갱신된다)
 * @param paths 링크를 따라가지 않는 경로 판정기
 * @returns `.sql` 파일 절대 경로(정렬)
 */
function typedSqlFiles(
  root: string,
  bySchema: ReadonlyMap<SchemaRoot, readonly LoadedSchemaFile[]>,
  counts: PrismaProjectCounts,
  paths: LinkFreePaths,
): string[] {
  const files = new Set<string>();
  for (const [schemaRoot, schemaFiles] of bySchema) {
    if (!enablesTypedSql(generatorBlocks(root, schemaFiles))) continue;
    if (schemaRoot.typedSqlDirectory === 'unresolved') {
      counts.unresolvedTypedSql++;
      continue;
    }
    const directory = schemaRoot.typedSqlDirectory ?? join(schemaRoot.rootDirectory, 'sql');
    for (const file of sqlFilesIn(directory, paths)) if (!toPosixRelative(root, file).startsWith('..')) files.add(file);
  }
  return [...files].sort(compareStrings);
}

/**
 * generator 가운데 `previewFeatures`에 `typedSql`을 켠 것이 있는지 본다.
 *
 * @param generators 한 스키마의 generator 블록
 * @returns 켰으면 true
 */
function enablesTypedSql(generators: readonly GeneratorBlock[]): boolean {
  return generators.some(({ block }) => {
    const features = block.properties.get('previewFeatures');
    return features?.kind === 'list' && features.items.some((item) => item.kind === 'string' && item.value === 'typedSql');
  });
}

/**
 * 디렉터리 최상위의 `.sql` 파일이다. 링크를 거치거나 프로젝트 밖인 디렉터리는 목록을 읽지 않는다
 * (`prisma/sql` 링크 하나로 밖 파일이 TypedSQL 사실이 되지 않게 한다).
 *
 * @param directory 절대 경로
 * @param paths 링크를 따라가지 않는 경로 판정기
 * @returns 파일 절대 경로
 */
function sqlFilesIn(directory: string, paths: LinkFreePaths): string[] {
  if (paths.kind(directory) !== 'directory') return [];
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => join(directory, name))
      .filter((path) => paths.kind(path) === 'file');
  } catch {
    // 읽지 못한 TypedSQL 디렉터리는 파일이 없는 것과 같게 본다(스키마 사실에는 영향이 없다).
    return [];
  }
}
