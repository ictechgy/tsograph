/**
 * `package.json`으로 Node 백엔드 프레임워크를 감지하고 확인한 주 버전과 대조한다.
 *
 * 감지는 프로젝트 루트 `package.json`의 의존성 선언으로만 한다(설치된 `node_modules`는 읽지 않는다). 확인한 주 버전
 * (Hono 4, Express 4·5, Fastify 4·5, @koa/router·koa-router 12–15, NestJS 10–12)이 아니거나 잠금 파일·범위로 정하지
 * 못하면 `route-framework-version-unknown:` 한계를 낸다. 경로 문법이 주 버전마다 다른 경우(Express, @koa/router)는 두
 * 문법이 같은 결과를 낼 때만 정적 사실로 낸다.
 */

import type { ProjectDependencies } from './dependency-versions.ts';

/** 감지한 프레임워크와 버전이다. */
export interface DetectedFrameworks {
  readonly hono?: { readonly major: number | undefined };
  readonly express?: { readonly major: number | undefined };
  /** `pluginEncapsulate`는 설치될 수 있는 `fastify-plugin`이 `encapsulate` 옵션을 읽는지 처음 물을 때 정하는 함수다({@link fastifyPluginEncapsulate}) */
  readonly fastify?: { readonly major: number | undefined; readonly pluginEncapsulate: FastifyPluginEncapsulateLookup };
  /** `prefixReplaces`는 {@link koaPrefixReplaces}를 처음 물을 때 정하는 함수다 */
  readonly koa?: { readonly routerPackage: string | undefined; readonly routerMajor: number | undefined; readonly prefixReplaces: () => boolean | undefined };
  readonly nest?: { readonly major: number | undefined; readonly adapters: readonly ('express' | 'fastify')[]; readonly expressMajor: number | undefined };
  /** `next` 의존성 선언 */
  readonly next: boolean;
  /** 라우트를 모델링하지 않는 서버 프레임워크 이름(정렬) */
  readonly unsupported: readonly string[];
  /** 확인한 주 버전과 다르거나 정하지 못한 패키지(정렬) */
  readonly unverified: readonly string[];
  /** 루트 package.json이 있는데 읽지 못했는지(감지 결과를 믿을 수 없다) */
  readonly manifestUnusable: boolean;
}

/** 확인한 주 버전이다. */
const VERIFIED_MAJORS: Readonly<Record<string, readonly number[]>> = {
  hono: [4],
  express: [4, 5],
  fastify: [4, 5],
  '@koa/router': [12, 13, 14, 15],
  'koa-router': [12, 13, 14],
  '@nestjs/core': [10, 11, 12],
};

/** 라우트를 모델링하지 않는 서버 프레임워크·확장이다. 선언만 있어도 `route-coverage:`로 알린다. */
const UNSUPPORTED_SERVER_PACKAGES = [
  '@adonisjs/core', '@feathersjs/feathers', '@hapi/hapi', '@hono/zod-openapi', '@tinyhttp/app', '@trpc/server', 'elysia', 'h3',
  'hapi', 'hyper-express', 'itty-router', 'micro', 'polka', 'restify', 'sails', 'ultimate-express',
];

/**
 * 의존성에서 프레임워크를 감지한다.
 *
 * @param dependencies 프로젝트 의존성
 * @returns 감지 결과
 */
export function detectFrameworks(dependencies: ProjectDependencies): DetectedFrameworks {
  const has = (name: string): boolean => dependencies.declared.has(name);
  const unverified = new Set<string>();
  const verify = (name: string): number | undefined => {
    const major = dependencies.majorOf(name);
    if (major === undefined || !VERIFIED_MAJORS[name]!.includes(major)) unverified.add(name);
    return major;
  };
  const routerPackage = ['@koa/router', 'koa-router'].find(has);
  const nestAdapters = (['express', 'fastify'] as const).filter((adapter) => has(`@nestjs/platform-${adapter}`));
  const nestMajor = has('@nestjs/core') ? verify('@nestjs/core') : undefined;
  return {
    ...(has('hono') ? { hono: { major: verify('hono') } } : {}),
    ...(has('express') ? { express: { major: verify('express') } } : {}),
    ...(has('fastify') ? { fastify: { major: verify('fastify'), pluginEncapsulate: memoized(() => fastifyPluginEncapsulate(dependencies)) } } : {}),
    ...(has('koa') || routerPackage !== undefined ? { koa: { routerPackage, routerMajor: routerPackage === undefined ? undefined : verify(routerPackage), prefixReplaces: memoized(() => koaPrefixReplaces(dependencies, routerPackage)) } } : {}),
    ...(has('@nestjs/core') ? { nest: { major: nestMajor, adapters: nestAdapters.length === 0 ? ['express'] : nestAdapters, expressMajor: nestExpressMajor(nestMajor) } } : {}),
    next: has('next'),
    unsupported: UNSUPPORTED_SERVER_PACKAGES.filter(has),
    unverified: [...unverified].sort(),
    manifestUnusable: dependencies.manifest === 'unusable',
  };
}

/**
 * `fastify-plugin`이 `encapsulate: true`를 읽는지다. `'honored'`면 그 옵션을 준 플러그인에 skip-override를 쓰지 않고(캡슐화),
 * `'ignored'`면 옵션과 상관없이 skip-override를 쓴다. 정하지 못하면 undefined다.
 */
export type FastifyPluginEncapsulate = 'honored' | 'ignored' | undefined;

/**
 * {@link FastifyPluginEncapsulate}를 처음 물을 때 정하는 함수다. 루트 밖 `package.json`을 찾는 걷기가 들어 있어, `encapsulate: true`를 쓰지
 * 않는 프로젝트는 걷지 않는다.
 */
export type FastifyPluginEncapsulateLookup = () => FastifyPluginEncapsulate;

/**
 * 함수의 값을 처음 부를 때 한 번만 계산한다.
 *
 * @param compute 계산
 * @returns 메모한 함수
 */
function memoized<T>(compute: () => T): () => T {
  let done = false;
  let value: T;
  return () => {
    if (!done) {
      value = compute();
      done = true;
    }
    return value;
  };
}

/**
 * 라우터의 `prefix()`가 이미 등록한 레이어의 접두사를 갈아 끼우는지(true), 그 앞에 덧붙이는지(false) 정한다. 실제 실행으로 확인했다:
 * @koa/router 12.0.2·13.1.1·14.0.0·15.0.0과 koa-router 12.0.1·13.0.1·14.0.0은 덧붙이고, @koa/router 15.1.0·15.7.0은 갈아 끼운다.
 * 확인하지 않은 다음 주 버전(16 이상)과 구간을 정하지 못한 경우는 모른다.
 *
 * @param dependencies 프로젝트 의존성
 * @param routerPackage 라우터 패키지 이름
 * @returns 갈아 끼우면 true, 덧붙이면 false, 모르면 undefined
 */
function koaPrefixReplaces(dependencies: ProjectDependencies, routerPackage: string | undefined): boolean | undefined {
  if (routerPackage === undefined) return undefined;
  if (dependencies.versionWithin(routerPackage, '15.1.0', '16.0.0') === true) return true;
  return dependencies.versionWithin(routerPackage, '0.0.0', '15.1.0') === true ? false : undefined;
}

/**
 * 설치될 수 있는 `fastify-plugin`이 `encapsulate` 옵션을 읽는지 정한다. 프로젝트 어디서든 설치될 수 있는 버전(잠금 파일의 중첩 설치·모든
 * workspace importer, 루트 밖 `package.json`의 선언)이 모두 같은 쪽이어야 한다 — workspace 패키지가 4.2.1을 고정하면 그 파일은 4.2.1로
 * 풀린다(실제 실행으로 확인). 배포본 소스로 확인했다: 4.3.0·4.4.0·4.5.0·4.5.1·5.0.0·5.0.1·
 * 5.1.0·6.0.0·6.0.1은 `fn[Symbol.for('skip-override')] = options.encapsulate !== true`이고, 1.6.1·2.3.4·3.0.1·4.0.0·4.1.0·4.2.0·4.2.1은 늘
 * `true`를 쓴다(그 옵션은 4.3.0에서 들어왔다; 실제 fastify 4.29.1·5.12.8 실행은 3.0.1·4.2.1·4.3.0·4.5.1·5.1.0·6.0.1). 확인하지 않은 다음
 * 주 버전(7 이상)과 구간을 정하지 못한 경우는 모른다.
 *
 * @param dependencies 프로젝트 의존성
 * @returns 읽음·무시·모름
 */
function fastifyPluginEncapsulate(dependencies: ProjectDependencies): FastifyPluginEncapsulate {
  if (dependencies.versionWithin('fastify-plugin', '4.3.0', '7.0.0') === true) return 'honored';
  return dependencies.versionWithin('fastify-plugin', '0.0.0', '4.3.0') === true ? 'ignored' : undefined;
}

/**
 * NestJS 주 버전의 Express 어댑터가 쓰는 Express 주 버전이다(@nestjs/platform-express 10은 express 4.21, 11·12는 5.2).
 *
 * @param nestMajor NestJS 주 버전
 * @returns Express 주 버전 또는 undefined
 */
function nestExpressMajor(nestMajor: number | undefined): number | undefined {
  if (nestMajor === 10) return 4;
  if (nestMajor === 11 || nestMajor === 12) return 5;
  return undefined;
}

/**
 * Node 백엔드 프레임워크를 하나라도 감지했는지 본다.
 *
 * @param detected 감지 결과
 * @returns 감지했으면 true
 */
export function hasNodeFramework(detected: DetectedFrameworks): boolean {
  return detected.hono !== undefined || detected.express !== undefined || detected.fastify !== undefined || detected.koa !== undefined || detected.nest !== undefined;
}
