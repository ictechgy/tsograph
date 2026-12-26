/**
 * 스키마 루트마다의 소유 범위(패키지 디렉터리)와, 범위 사이를 건너는 import가 없는지를 본다.
 *
 * 모노레포에서 두 패키지의 스키마가 같은 모델 이름(`Order`)을 쓰면 합친 이름 표는 그 delegate를 어느 스키마의 것인지
 * 정하지 못한다. 그때 파일이 속한 패키지의 스키마로 좁히려면, 다른 패키지의 생성 클라이언트가 이 파일에 닿을 길이 없다는
 * 근거가 있어야 한다. 그 근거가 없으면 좁히지 않고 합친 표의 판정(dynamic)을 그대로 둔다.
 */

import { isWithinDirectory, type ModuleResolver } from './module-resolver.ts';
import type { PrismaCatalog } from './prisma-catalog.ts';

/** 스키마 루트 하나의 소유 범위다. */
export interface SchemaScope {
  /** 이 스키마를 찾은 기준 디렉터리(패키지 디렉터리)다. */
  readonly baseDirectories: readonly string[];
  /** 이 스키마만으로 만든 이름 표다. */
  readonly catalog: PrismaCatalog;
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

/** 범위 밖에서 그 범위 안(소스·generator output·패키지 이름)을 가져오는 import를 모은다. */
export class ScopeIsolation {
  /** 범위 목록이다. */
  private readonly scopes: readonly SchemaScope[];
  /** 이름이 있는 패키지다. */
  private readonly packages: readonly NamedPackage[];
  /** 지정자 해석기다. */
  private readonly resolver: ModuleResolver;
  /** 밖에서 가져온 적이 있는 범위다. */
  private readonly reached = new Set<SchemaScope>();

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
   * import 하나를 본다. 가져오는 파일의 범위가 아닌 범위를 가리키면 그 범위를 "밖에서 닿는" 범위로 적는다.
   *
   * @param importer 가져오는 파일 절대 경로
   * @param specifier import 지정자
   */
  observe(importer: string, specifier: string): void {
    const from = owningScope(this.scopes, importer);
    for (const target of this.targets(importer, specifier)) {
      if (target !== from) this.reached.add(target);
    }
  }

  /**
   * 파일이 속한 패키지의 스키마 이름 표를 돌려준다. 다른 범위가 하나라도 밖에서 닿거나 output 위치를 모르면 돌려주지
   * 않는다 — 그 범위의 클라이언트가 이 파일에 올 수 있어 이름만으로 스키마를 정할 수 없다.
   *
   * @param path 파일 절대 경로
   * @returns 그 파일의 스키마 이름 표 또는 undefined
   */
  ownCatalog(path: string): PrismaCatalog | undefined {
    const owner = owningScope(this.scopes, path);
    if (owner === undefined) return undefined;
    const closed = this.scopes.every((scope) => scope === owner || (scope.outputsResolved && !this.reached.has(scope)));
    return closed ? owner.catalog : undefined;
  }

  /**
   * 지정자가 가리킬 수 있는 범위를 모은다: 해석된 소스·경로 후보가 속한 범위, 후보가 든 generator output의 범위,
   * 지정자와 이름이 같은 패키지가 속한 범위다.
   *
   * @param importer 가져오는 파일 절대 경로
   * @param specifier import 지정자
   * @returns 가리킬 수 있는 범위
   */
  private targets(importer: string, specifier: string): Set<SchemaScope> {
    const found = new Set<SchemaScope>();
    const resolved = this.resolver.resolve(specifier, importer);
    const paths = [...this.resolver.lexicalCandidates(specifier, importer), ...(resolved === undefined ? [] : [resolved])];
    for (const pkg of this.packages) {
      if (specifier === pkg.name || specifier.startsWith(`${pkg.name}/`)) paths.push(pkg.directory);
    }
    for (const path of paths) {
      const owner = owningScope(this.scopes, path);
      if (owner !== undefined) found.add(owner);
      for (const scope of this.scopes) {
        if (scope.outputDirectories.some((directory) => isWithinDirectory(path, directory))) found.add(scope);
      }
    }
    return found;
  }
}
