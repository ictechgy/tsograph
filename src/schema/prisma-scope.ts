/**
 * 스키마 루트마다의 소유 범위(패키지 디렉터리)와, 범위 사이를 건너는 import가 없는지를 본다.
 *
 * 모노레포에서 두 패키지의 스키마가 같은 모델 이름(`Order`)을 쓰면 합친 이름 표는 그 delegate를 어느 스키마의 것인지
 * 정하지 못한다. 그때 파일이 속한 패키지의 스키마로 좁히려면, 다른 패키지의 생성 클라이언트가 이 파일에 닿을 길이 없다는
 * 근거가 있어야 한다. 그 근거가 없으면 좁히지 않고 합친 표의 판정(dynamic)을 그대로 둔다.
 *
 * 근거는 두 겹이다. (1) 다른 범위가 밖에서 닿지 않는다(그 범위의 소스·generator output·패키지 이름을 가져오는 import가 범위
 * 밖에 없다). (2) 파일과 import로 이어진 파일 묶음(가져오는 쪽·가져온 쪽 모두) 안에 다른 범위의 파일도, 다른 범위를 가리키는
 * import도 없다 — 클라이언트는 import한 모듈이 돌려주는 값으로도, 이 파일의 함수를 부르는 쪽이 넘기는 인자로도 건너온다.
 * 어느 패키지에도 속하지 않는 파일은 그 묶음이 가리키는 범위가 하나일 때 그 범위의 스키마를 쓴다
 * (`import { PrismaClient } from './packages/sql/generated/client'`).
 */

import { dirname, relative, sep } from 'node:path';

import { isWithinDirectory, type ModuleResolver } from './module-resolver.ts';
import type { PrismaCatalog } from './prisma-catalog.ts';

/** 스키마 루트 하나의 소유 범위다. */
export interface SchemaScope {
  /** 이 스키마를 찾은 기준 디렉터리(패키지 디렉터리)다. */
  readonly baseDirectories: readonly string[];
  /** 이 스키마만으로 만든 이름 표다. 제 스키마를 가리켰지만 읽지 못한 패키지의 범위는 undefined다(이름을 모른다). */
  readonly catalog: PrismaCatalog | undefined;
  /** 이 스키마의 클라이언트 generator output 절대 디렉터리다. */
  readonly outputDirectories: readonly string[];
  /** output 위치를 모두 읽었는지다. 읽지 못한 output은 클라이언트가 어디에 생기는지 모른다. */
  readonly outputsResolved: boolean;
}

/** 이름이 있는 package.json 하나다. */
export interface NamedPackage {
  readonly name: string;
  /** package.json이 있는 절대 디렉터리다. */
  readonly directory: string;
  /** package.json의 `exports` 값이다. 그 키가 없으면 속성 자체가 없다(하위 경로를 디렉터리에서 바로 찾는다). */
  readonly exports?: unknown;
}

/**
 * 패키지 `exports`에서 하위 경로 하나가 가리키는 파일(패키지 디렉터리 기준 `./…`)을 찾는다. 글자가 정확히 같은 키만 읽는다.
 * 조건에 따라 갈리는 대상은 `types`를 뺀 모든 조건이 한 파일을 가리킬 때만 그 파일이다. 키가 없거나 패턴(`./*`)으로만 맞거나
 * 조건마다 다른 파일이면 어느 파일이 실제 진입점인지 증명하지 못한다.
 *
 * @param exports package.json의 `exports` 값
 * @param subpath 하위 경로(`.` 또는 `./list`)
 * @returns 대상 파일, 하나로 정하지 못하면 undefined
 */
function exportTarget(exports: unknown, subpath: string): string | undefined {
  // 키가 모두 `.`로 시작하면 하위 경로 표이고, 아니면 값 전체가 `.`의 대상이다(문자열·조건 객체 줄임 표기).
  const table = isRecord(exports) && Object.keys(exports).every((key) => key.startsWith('.')) ? exports : { '.': exports };
  return Object.hasOwn(table, subpath) ? uniqueTarget(table[subpath], 0) : undefined;
}

/**
 * `exports` 대상 하나가 가리키는 파일이 하나면 그 파일이다.
 *
 * @param target 대상(문자열, 조건 객체, 그 밖)
 * @param depth 조건 객체를 따라간 깊이
 * @returns 대상 파일, 하나로 정하지 못하면 undefined
 */
function uniqueTarget(target: unknown, depth: number): string | undefined {
  if (typeof target === 'string') return target.startsWith('./') && !target.includes('*') ? target : undefined;
  if (!isRecord(target) || depth > 8) return undefined;
  const files = new Set<string>();
  for (const [condition, value] of Object.entries(target)) {
    if (condition === 'types') continue;
    const file = uniqueTarget(value, depth + 1);
    if (file === undefined) return undefined;
    files.add(file);
  }
  const [only] = files;
  return files.size === 1 ? only : undefined;
}

/**
 * JSON 객체(배열·null 제외)인지 본다.
 *
 * @param value 값
 * @returns 객체면 true
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 경로를 소유한 범위를 찾는다. 기준 디렉터리가 겹치면 가장 깊은 쪽이 소유한다.
 *
 * @param scopes 범위 목록
 * @param path 절대 경로
 * @returns 소유 범위. 어느 기준 디렉터리 아래도 아니면 undefined
 */
export function owningScope(scopes: readonly SchemaScope[], path: string): SchemaScope | undefined {
  let owner: SchemaScope | undefined;
  let depth = -1;
  for (const scope of scopes) {
    for (const base of scope.baseDirectories) {
      if (base.length > depth && isWithinDirectory(path, base)) {
        owner = scope;
        depth = base.length;
      }
    }
  }
  return owner;
}

/** 어느 스키마의 것인지 지정자만으로는 모르는 기본 위치 클라이언트다(`@prisma/client`, `.prisma/client`). */
const AMBIENT_CLIENT = /^(?:@prisma\/client|\.prisma\/client)(?:\/|$)/u;

/** import로 이어진 파일 묶음 하나의 판정 재료다. */
interface ComponentEvidence {
  /** 묶음의 파일이 속한 범위와 묶음의 import가 가리키는 범위다. */
  readonly scopes: Set<SchemaScope>;
  /** 어느 범위에도 속하지 않는 파일이 기본 위치 클라이언트를 가져오는지다. */
  unownedAmbient: boolean;
  /** 묶음 안에 소스 파일(generator output 제외)이 있는 범위다. */
  readonly sourceOwners: Set<SchemaScope>;
}

/** 범위를 건너는 import와, import로 이어진 파일 묶음을 모아 파일마다 쓸 스키마를 정한다. */
export class ScopeIsolation {
  /** 범위 목록이다. */
  private readonly scopes: readonly SchemaScope[];
  /** 이름이 있는 패키지다. */
  private readonly packages: readonly NamedPackage[];
  /** 지정자 해석기다. */
  private readonly resolver: ModuleResolver;
  /** 밖에서 가져온 적이 있는 범위다. */
  private readonly reached = new Set<SchemaScope>();
  /** 파일 → 같은 묶음의 대표 파일이다(union-find). */
  private readonly parents = new Map<string, string>();
  /** 파일 → 그 파일의 import가 가리키는 범위다. */
  private readonly fileTargets = new Map<string, Set<SchemaScope>>();
  /** 기본 위치 클라이언트를 가져오는 파일이다. */
  private readonly ambient = new Set<string>();
  /** 어느 파일인지 풀지 못한 import로 밖에서 소스를 가져간 범위다(그 범위의 어느 함수가 밖의 클라이언트를 받는지 모른다). */
  private readonly opaquelyEntered = new Set<SchemaScope>();
  /** 그중 스키마를 읽지 못한 범위의 파일이 가져간 범위다(이름을 모르는 클라이언트가 그 범위의 함수에 올 수 있다). */
  private readonly enteredFromUnread = new Set<SchemaScope>();
  /** 대표 파일 → 묶음의 판정 재료다(첫 조회 때 만든다). */
  private components: Map<string, ComponentEvidence> | undefined;

  /**
   * @param scopes 범위 목록
   * @param packages 이름이 있는 패키지
   * @param resolver 지정자 해석기
   */
  constructor(scopes: readonly SchemaScope[], packages: readonly NamedPackage[], resolver: ModuleResolver) {
    this.scopes = scopes;
    this.packages = packages;
    this.resolver = resolver;
  }

  /**
   * import 하나를 본다. 가져오는 파일의 범위가 아닌 범위를 가리키면 그 범위를 "밖에서 닿는" 범위로 적고, 가져오는 파일과
   * 가져온 파일을 한 묶음으로 잇는다.
   *
   * @param importer 가져오는 파일 절대 경로
   * @param specifier import 지정자
   */
  observe(importer: string, specifier: string): void {
    this.components = undefined;
    const from = owningScope(this.scopes, importer);
    const direct = this.resolver.resolveCandidates(specifier, importer);
    const candidates = direct.length > 0 ? direct : this.resolveThroughPackage(importer, specifier);
    const resolved = candidates[0];
    const targets = this.targets(importer, specifier, resolved);
    let known = this.fileTargets.get(importer);
    if (known === undefined) this.fileTargets.set(importer, known = new Set());
    for (const [target, source] of targets) {
      known.add(target);
      if (target === from) continue;
      this.reached.add(target);
      // 파일로 풀리지 않은 소스 import(패키지 `exports`로만 풀리는 하위 경로 등)는 묶음으로 잇지 못하므로 그 범위 전체를 건너온 것으로 본다.
      if (source && resolved === undefined) {
        this.opaquelyEntered.add(target);
        if (from !== undefined && from.catalog === undefined) this.enteredFromUnread.add(target);
      }
    }
    if (AMBIENT_CLIENT.test(specifier)) this.ambient.add(importer);
    // 적힌 `.js`와 옆의 `.ts`가 함께 있으면 둘 다 잇는다: 어느 쪽이 돌든 그 파일이 다시 내보내는 함수가 가져간 쪽과 이어진다.
    this.join(importer, importer);
    for (const candidate of candidates) this.join(importer, candidate);
  }

  /**
   * 워크스페이스 패키지 이름으로 쓴 지정자(`@fixture/sql/src/list`)를 그 패키지 디렉터리 아래의 소스 파일로 푼다. 설치된
   * `node_modules` 링크가 없어도 이름과 디렉터리는 안다. 예전에는 이런 import를 묶음으로 잇지 못해, 그 파일이 다시 내보내는
   * 패키지 밖 파일(`tools/list.ts`)이 가져간 쪽과 이어지지 않았다(재검토 3차 H11).
   *
   * 패키지에 `exports`가 있으면 Node와 TypeScript처럼 그 표를 **먼저** 읽는다. 표가 하위 경로를 한 파일로 정하지 못하면 풀지
   * 않는다 — 호출자가 그 범위 전체를 건너온 것으로 본다. 예전에는 디렉터리에서 바로 찾아, `"./list": "./src/list.js"`인 패키지의
   * `@fixture/sql/list`를 진입점이 아닌 `sql/list.ts`에 이었다(재검토 4차 H11).
   *
   * 표가 가리킨 파일이 디스크에 있으면 그 파일이 진입점이다(Node는 적힌 경로를 그대로 연다). 스캔한 소스면 그 파일에 잇고,
   * 아니면 풀지 않는다. 그 파일이 없을 때만 TypeScript처럼 확장자를 바꿔 찾는다(빌드 전의 `./src/list.js` → `list.ts`). 예전에는
   * `src/list.js`와 `src/list.ts`가 함께 있을 때 늘 `list.ts`에 이어, 실제 진입점 `list.js`가 다시 내보내는 패키지 밖 함수가
   * 가져간 쪽과 이어지지 않았다(재검토 5차 H11).
   *
   * `exports`가 없는 패키지의 하위 경로(`@fixture/sql/src/list.js`)는 상대 import와 같게 적힌 파일과 바꿔 찾은 파일을 모두 준다
   * (재검토 6차 H11).
   *
   * @param importer 가져오는 파일 절대 경로
   * @param specifier import 지정자
   * @returns 소스 절대 경로 목록, 풀지 못하면 비어 있다
   */
  private resolveThroughPackage(importer: string, specifier: string): string[] {
    for (const pkg of this.packages) {
      if (specifier !== pkg.name && !specifier.startsWith(`${pkg.name}/`)) continue;
      const subpath = `.${specifier.slice(pkg.name.length)}`;
      const target = 'exports' in pkg ? exportTarget(pkg.exports, subpath) : subpath;
      if (target === undefined) continue;
      const literal = 'exports' in pkg ? this.resolver.literalFile(`${pkg.directory}${target.slice(1)}`, importer) : undefined;
      if (literal !== undefined) return literal === 'unscanned' ? [] : [literal];
      const offset = relative(dirname(importer), `${pkg.directory}${target.slice(1)}`).split(sep).join('/');
      const resolved = this.resolver.resolveCandidates(offset.startsWith('.') ? offset : `./${offset}`, importer);
      if (resolved.length > 0) return resolved;
    }
    return [];
  }

  /**
   * 파일이 쓸 스키마 이름 표를 돌려준다. 파일이 속한 패키지의 스키마, 속한 패키지가 없으면 그 파일의 묶음이 가리키는 하나뿐인
   * 범위의 스키마다. 다른 범위가 하나라도 밖에서 닿거나 output 위치를 모르거나, 묶음 안에 다른 범위의 파일·import가 있으면
   * 돌려주지 않는다 — 그 범위의 클라이언트가 이 파일에 올 수 있어 이름만으로 스키마를 정할 수 없다. 예전에는 묶음을 보지 않아,
   * 다른 패키지가 가져다 부르는 `list(db)`의 `db.order`를 이 파일의 패키지 스키마로 확정했고(재검토 2차 H11), 패키지 밖 파일은
   * 생성 클라이언트를 경로로 가져와도 늘 dynamic이었다.
   *
   * 스키마를 읽지 못한 패키지의 파일, 그리고 그런 파일과 import로 이어진 파일은 `'unread'`다: 그 패키지의 클라이언트가 어떤
   * 모델 이름을 어느 테이블에 잇는지 모르므로, 합친 표에 이름이 하나뿐이어도 그 이름으로 확정하지 않는다(재검토 5차 H10).
   *
   * @param path 파일 절대 경로
   * @returns 그 파일의 스키마 이름 표, 스키마를 읽지 못한 패키지에 닿으면 `'unread'`, 좁힐 근거가 없으면 undefined
   */
  ownCatalog(path: string): PrismaCatalog | 'unread' | undefined {
    if (this.reachesUnreadScope(path)) return 'unread';
    const bound = this.boundScope(path);
    if (bound === undefined) return undefined;
    const closed = this.scopes.every((scope) => scope === bound || (scope.outputsResolved && !this.reached.has(scope)));
    return closed ? bound.catalog : undefined;
  }

  /**
   * 파일이 스키마를 읽지 못한 범위에 속하거나, 그 묶음 안에 그런 범위의 파일·그런 범위를 가리키는 import가 있거나, 그런 범위가
   * 풀지 못한 import로 가져간 범위의 소스가 있는지 본다.
   *
   * @param path 파일 절대 경로
   * @returns 읽지 못한 스키마의 클라이언트가 이 파일에 올 수 있으면 true
   */
  private reachesUnreadScope(path: string): boolean {
    const owner = owningScope(this.scopes, path);
    if (owner !== undefined && (owner.catalog === undefined || this.enteredFromUnread.has(owner))) return true;
    const evidence = this.componentsByRoot().get(this.find(path));
    if (evidence === undefined) return false;
    return [...evidence.scopes].some((scope) => scope.catalog === undefined)
      || [...evidence.sourceOwners].some((scope) => this.enteredFromUnread.has(scope));
  }

  /**
   * 파일의 묶음이 가리키는 범위가 하나면 그 범위다.
   *
   * @param path 파일 절대 경로
   * @returns 범위, 하나로 정해지지 않으면 undefined
   */
  private boundScope(path: string): SchemaScope | undefined {
    const owner = owningScope(this.scopes, path);
    if (owner !== undefined && this.opaquelyEntered.has(owner)) return undefined;
    const evidence = this.componentsByRoot().get(this.find(path));
    if (evidence === undefined) return owner;
    if (evidence.scopes.size !== 1 || evidence.unownedAmbient) return undefined;
    // 묶음 안에 "풀지 못한 import로 밖에서 가져간" 범위의 소스가 있으면, 그 소스가 다시 내보내는 이 파일의 함수도 밖에서 불릴 수
    // 있다(`packages/sql/src/list.ts`가 `tools/list.ts`를 다시 내보낸다). 그 범위에 속하지 않은 파일도 정하지 않는다.
    if ([...evidence.sourceOwners].some((scope) => this.opaquelyEntered.has(scope))) return undefined;
    const [only] = evidence.scopes;
    return only;
  }

  /**
   * 묶음마다 판정 재료를 모은다(import를 다 본 뒤 한 번).
   *
   * @returns 대표 파일 → 판정 재료
   */
  private componentsByRoot(): Map<string, ComponentEvidence> {
    if (this.components !== undefined) return this.components;
    const components = new Map<string, ComponentEvidence>();
    for (const path of this.parents.keys()) {
      const root = this.find(path);
      let evidence = components.get(root);
      if (evidence === undefined) components.set(root, evidence = { scopes: new Set(), unownedAmbient: false, sourceOwners: new Set() });
      const owner = owningScope(this.scopes, path);
      if (owner !== undefined) evidence.scopes.add(owner);
      if (owner !== undefined && !owner.outputDirectories.some((directory) => isWithinDirectory(path, directory))) evidence.sourceOwners.add(owner);
      else if (this.ambient.has(path)) evidence.unownedAmbient = true;
      for (const target of this.fileTargets.get(path) ?? []) evidence.scopes.add(target);
    }
    this.components = components;
    return components;
  }

  /**
   * 파일의 묶음 대표를 찾는다(경로 압축).
   *
   * @param path 파일 절대 경로
   * @returns 대표 파일
   */
  private find(path: string): string {
    let root = path;
    for (let parent = this.parents.get(root); parent !== undefined && parent !== root; parent = this.parents.get(root)) root = parent;
    for (let current = path; current !== root; ) {
      const next = this.parents.get(current) ?? root;
      this.parents.set(current, root);
      current = next;
    }
    return root;
  }

  /**
   * 두 파일을 한 묶음으로 잇는다.
   *
   * @param left 파일 절대 경로
   * @param right 파일 절대 경로
   */
  private join(left: string, right: string): void {
    for (const path of [left, right]) {
      if (!this.parents.has(path)) this.parents.set(path, path);
    }
    const leftRoot = this.find(left);
    const rightRoot = this.find(right);
    if (leftRoot !== rightRoot) this.parents.set(leftRoot, rightRoot);
  }

  /**
   * 지정자가 가리킬 수 있는 범위를 모은다: 해석된 소스·경로 후보가 속한 범위, 후보가 든 generator output의 범위,
   * 지정자와 이름이 같은 패키지가 속한 범위다. 범위마다 generator output이 아닌 곳(소스)을 가리키는 후보가 있는지도 함께 준다.
   *
   * @param importer 가져오는 파일 절대 경로
   * @param specifier import 지정자
   * @param resolved 해석된 소스 절대 경로(없으면 undefined)
   * @returns 가리킬 수 있는 범위 → 소스를 가리키는지
   */
  private targets(importer: string, specifier: string, resolved: string | undefined): Map<SchemaScope, boolean> {
    const found = new Map<SchemaScope, boolean>();
    const paths = [...this.resolver.lexicalCandidates(specifier, importer), ...(resolved === undefined ? [] : [resolved])];
    for (const pkg of this.packages) {
      if (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`)) paths.push(`${pkg.directory}${specifier.slice(pkg.name.length)}`);
    }
    for (const path of paths) {
      const generated = this.scopes.filter((scope) => scope.outputDirectories.some((directory) => isWithinDirectory(path, directory)));
      for (const scope of generated) found.set(scope, found.get(scope) ?? false);
      const owner = owningScope(this.scopes, path);
      if (owner !== undefined) found.set(owner, found.get(owner) === true || !generated.includes(owner));
    }
    return found;
  }
}
