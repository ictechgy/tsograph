/**
 * Node 백엔드(Hono·Express·Fastify·Koa·NestJS) 라우트 추출의 진입점이다.
 *
 * 흐름: `package.json`·잠금 파일로 프레임워크 감지 → 감지했으면 프로젝트 Program 준비 → 라우터 해석(사건 수집) →
 * 프레임워크별 mount 펼치기 → 사실·한계 조립. 감지한 프레임워크가 없으면 Program을 만들지 않는다(Next.js 전용 프로젝트의
 * 비용과 결과가 바뀌지 않게 하기 위해서다).
 */

import type { CommandFileSystem } from '../../cli/file-system.ts';
import { MAX_ROUTE_FACTS, type RouteFactLimitCause } from '../route-document.ts';
import { readProjectDependencies } from './dependency-versions.ts';
import { expressAdapter, flattenExpress } from './express-adapter.ts';
import { fastifyAdapterFor, flattenFastify } from './fastify-adapter.ts';
import type { FrameworkRoutes } from './flat-route.ts';
import { flattenHono, honoAdapter } from './hono-adapter.ts';
import { flattenKoa, koaAdapter } from './koa-adapter.ts';
import { extractNestRoutes } from './nest-routes.ts';
import { NodeFactBudget } from './node-facts.ts';
import { type DetectedFrameworks, detectFrameworks, hasNodeFramework } from './node-frameworks.ts';
import { hasParseErrors, isNodeTestPath, loadNodeProjects, type NodeProject } from './node-project.ts';
import { type FrameworkAdapter, interpretProject } from './router-interpreter.ts';

/** 추출 입력이다. */
export interface NodeRoutesInput {
  readonly fileSystem: CommandFileSystem;
  readonly project: string;
  readonly includeTests: boolean;
}

/** 추출 결과다. */
export interface NodeRoutesResult {
  readonly detected: DetectedFrameworks;
  /** 여러 compiler 문맥의 AST는 각 분석과 함께 유지하고 문서화한 문자열 사실만 합친다. */
  readonly contexts?: readonly NodeRoutesResult[];
  /** 프레임워크를 감지해 분석했으면 있다 */
  readonly analysis?: {
    readonly project: NodeProject;
    readonly frameworks: readonly FrameworkRoutes[];
    readonly truncatedCalls: number;
    /** 라우터를 인자로 넘기지만 본문에 라우터 문법이 없어 걷지 않은 프로젝트 함수 호출 자리 수 */
    readonly unfollowedRouterCalls: number;
    /** 라우터를 담은 인자를 매개변수에 묶지 못한 호출 자리 수 */
    readonly unboundRouterArguments: number;
    /** 인자를 라우터로 풀지 못한 매개변수에 대한 라우트 등록 모양의 호출 자리 수 */
    readonly unresolvedParameterRoutes: number;
    /** 따라가지 못하는 쓰기(구조 분해·반복문 대상·복합 대입·별칭을 통한 속성 쓰기)를 거친 라우터 참조 수 */
    readonly unfollowedWriteRouters: number;
    /** 라우터에서 온 값인데 라우터로 풀지 못한 수신자에 대한 등록 모양의 호출 자리 수 */
    readonly unfollowedRegistrations: number;
    /** 분석한(테스트 제외 등) 파일 중 구문 오류가 있는 파일 수 */
    readonly syntaxErrorFiles: number;
    /** 분석할(테스트 제외 등) 파일 중 구문 중첩이 상한을 넘거나 파싱이 호출 스택을 넘겨 Program에서 뺀 파일 수 */
    readonly deeplyNestedFiles: number;
    /**
     * 펼치기를 상한에서 멈췄으면 그 원인이다: 펼친 라우트가 낼 사실의 하한이 사실 상한을 넘었거나(`facts`), 펼친 라우트 수가
     * 펼치기 상한을 넘었다(`flattened-routes`). 원인이 있으면 frameworks는 일부뿐이고, 문서 조립은 그 원인을 실은 사실 상한
     * 실패(RouteFactLimitError)로 끝난다. 상한 안이면 undefined다.
     */
    readonly factLimitCause: RouteFactLimitCause | undefined;
  };
}

/**
 * 프레임워크를 감지한다(Program은 만들지 않는다).
 *
 * @param fileSystem 파일 시스템
 * @param project 프로젝트 realpath
 * @returns 감지 결과
 */
export async function detectNodeFrameworks(fileSystem: CommandFileSystem, project: string): Promise<DetectedFrameworks> {
  return detectFrameworks(await readProjectDependencies(fileSystem, project));
}

/**
 * Node 백엔드 라우트를 추출한다.
 *
 * @param input 입력
 * @param detected 감지 결과(없으면 새로 감지한다)
 * @returns 추출 결과
 */
export async function extractNodeRoutes(input: NodeRoutesInput, detected?: DetectedFrameworks): Promise<NodeRoutesResult> {
  const frameworks = detected ?? await detectNodeFrameworks(input.fileSystem, input.project);
  if (!hasNodeFramework(frameworks)) return { detected: frameworks };
  const contexts: NodeRoutesResult[] = [];
  for (const project of loadNodeProjects(input.project)) contexts.push(extractNodeContext(input, frameworks, project));
  return contexts.length === 1 ? contexts[0]! : { detected: frameworks, contexts };
}

/** 독립 Program 안에서만 라우터 상태와 checker 신원을 사용한다. */
function extractNodeContext(input: NodeRoutesInput, frameworks: DetectedFrameworks, project: NodeProject): NodeRoutesResult {
  const adapters = adaptersFor(frameworks);
  const includeFile = (path: string): boolean => input.includeTests || !isNodeTestPath(path);
  const interpretation = interpretProject(project, adapters, includeFile);
  const results: FrameworkRoutes[] = [];
  // 공유 라우터를 여러 경로에 붙이는 프레임워크는 펼친 라우트가 mount 단계마다 곱으로 늘 수 있어, 펼치면서 사실 수의
  // 하한을 세고 상한을 넘으면 멈춘다. Fastify는 register마다 해석기가 플러그인 인스턴스를 새로 만들어(프레임 상한) 같은
  // 인스턴스를 다시 걷지 않고, NestJS는 mount를 펼치지 않는다.
  const budget = new NodeFactBudget(MAX_ROUTE_FACTS);
  if (frameworks.hono !== undefined) results.push(flattenHono(project, interpretation.instances, interpretation.events, budget));
  if (frameworks.express !== undefined) results.push(flattenExpress(project, interpretation.instances, interpretation.events, frameworks.express.major, budget));
  if (frameworks.koa !== undefined) results.push(flattenKoa(project, interpretation.instances, interpretation.events, frameworks.koa.routerMajor, frameworks.koa.prefixReplaces, budget));
  if (frameworks.fastify !== undefined) results.push(flattenFastify(project, interpretation.instances, interpretation.events, frameworks.fastify.major));
  if (frameworks.nest !== undefined) results.push(...extractNestRoutes(project, frameworks.nest, includeFile));
  const syntaxErrorFiles = [...project.files].filter(([path, sourceFile]) => includeFile(path) && hasParseErrors(sourceFile)).length;
  const deeplyNestedFiles = project.deeplyNestedFiles.filter(includeFile).length;
  return { detected: frameworks, analysis: {
    project, frameworks: results, truncatedCalls: interpretation.truncatedCalls,
    unfollowedRouterCalls: interpretation.unfollowedRouterCalls, unboundRouterArguments: interpretation.unboundRouterArguments, unresolvedParameterRoutes: interpretation.unresolvedParameterRoutes, unfollowedWriteRouters: interpretation.unfollowedWriteRouters, unfollowedRegistrations: interpretation.unfollowedRegistrations, syntaxErrorFiles, deeplyNestedFiles, factLimitCause: budget.exceededCause,
  } };
}

/**
 * 감지한 프레임워크의 해석 어댑터다(NestJS는 데코레이터 기반이라 해석기를 쓰지 않는다).
 *
 * @param detected 감지 결과
 * @returns 어댑터 목록
 */
function adaptersFor(detected: DetectedFrameworks): FrameworkAdapter[] {
  const adapters: FrameworkAdapter[] = [];
  if (detected.hono !== undefined) adapters.push(honoAdapter);
  if (detected.express !== undefined) adapters.push(expressAdapter);
  if (detected.koa !== undefined) adapters.push(koaAdapter);
  if (detected.fastify !== undefined) adapters.push(fastifyAdapterFor(detected.fastify.pluginEncapsulate));
  return adapters;
}
