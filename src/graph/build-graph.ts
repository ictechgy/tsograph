/**
 * 프로젝트 하나의 호출 그래프를 만든다.
 *
 * 단계: 라우트 추출(진입점·라우트 파일) → 소스 파일 모으기(schema와 같은 걷기 규칙, Prisma 생성 클라이언트
 * 제외, 라우트 파일 추가) → Program/TypeChecker → 1단계 노드(선언·export 노드) → 재정의 표 → 2단계 간선
 * (호출·참조·클래스 암묵 간선·export 별칭) → 진입점 표식 → 디스패치(bound·candidate 간선) → limitation 조립.
 *
 * 노드 파일은 프로젝트 안 소스뿐이다. `node_modules`·lib·생성 코드의 선언은 노드가 되지 않고 그리로
 * 가는 호출은 외부로 센다.
 */

import { existsSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, posix, relative, resolve } from 'node:path';

import ts from 'typescript';

import type { CommandFileSystem } from '../cli/file-system.ts';
import { isSafeIdentifier, type RouteDeclFact } from '../exchange/bridge-facts.ts';
import { compareStrings } from '../exchange/sorted-json.ts';
import { DEFAULT_PAGE_EXTENSIONS } from '../routes/next-config.ts';
import { emptyNextRoutesResult, type NextRoutesResult } from '../routes/next-routes.ts';
import { extractProjectRoutes, isProjectTestPath, projectTestSourceRule, type TestSourceRule } from '../routes/project-routes.ts';
import { assembleRouteDocument, type RouteFactLimitCause, RouteFactLimitError } from '../routes/route-document.ts';
import { collectProjectFiles, type ProjectFiles } from '../schema/project-files.ts';
import { MAX_SOURCE_BYTES, ProjectReader } from '../schema/project-reader.ts';
import { loadPrismaProject } from '../schema/prisma-project.ts';
import { isSourceFileName } from '../schema/source-module.ts';
import { SYNTAX_DEPTH_CAUSE } from '../schema/syntax-depth.ts';
import { readBoundedFileBytes } from './bounded-config-reader.ts';
import { addClassEdges, addOverrides } from './class-relations.ts';
import { BoundedFunctionResolver, collectBindingCensus } from './bounded-function-bindings.ts';
import { createModuleResolver, importsTestSources, resolveDispatch } from './dispatch.ts';
import { collectFileEdges, type EdgeGaps, type PendingDispatch } from './edge-collector.ts';
import { createEffectManifest, effectEmitPolicy, selectEffectManifest, type EffectBuildBudget, type EffectInventory } from './effect-inventory.ts';
import { type EntryInput, isFrameworkFile, markEntryPoints } from './entry-points.ts';
import { type ExportLinkGaps, linkExportNodes, type PendingExport, registerExportNodes } from './export-nodes.ts';
import { buildFileIndex, type FlowIndex, mergeFlowIndexViews } from './flow-index.ts';
import {
  type CallGraph,
  type CallStatistics,
  DISPATCH_MODES,
  EDGE_EVIDENCE_ORDER,
  type DispatchMode,
  type GraphNode,
  type GraphEdge,
  GraphStore,
  UNRESOLVED_REASONS,
  type UnresolvedReason,
} from './graph-model.ts';
import { collectFileNodes } from './node-collector.ts';
import { configImportIsBlocked, configParseGaps, configRootGaps, createGraphPrograms, PLAN_SCOPED_CONFIG_GAP, GraphProjectInputError, resolutionOptionsIgnored, sourceEntryKey, type ProgramConfigStatus } from './program.ts';
import { isMarkedPrivate, isPublishableManifest } from './publishable-manifest.ts';
import { TargetResolver } from './target-resolver.ts';
import { scopeIdOf } from './symbol-ids.ts';
import { gitignoreSelectionLimitation } from '../scan/gitignore.ts';

/** `vercel.json` 최대 크기(바이트)다. */
const MAX_VERCEL_CONFIG_BYTES = 1024 * 1024;

/** `package.json` 최대 크기(바이트)다. */
const MAX_PACKAGE_JSON_BYTES = 1024 * 1024;

/** limitation 한 줄에 싣는 parse-error 파일 수 상한이다. */
const MAX_PARSE_ERROR_FILES = 10;

/** 패키지를 스캔 밖 코드가 가져다 쓰는 공개 패키지로 보게 하는 `package.json` 필드다. */
const PUBLIC_ENTRY_FIELDS: readonly string[] = ['main', 'module', 'exports', 'bin', 'types', 'typings', 'browser'];

/** 선언 파일 이름 패턴이다(루트 파일로만 넣고 노드는 만들지 않는다). */
const declarationFileName = /\.d\.[cm]?ts$/u;

/** 모은 입력 파일이다. */
interface GraphInputs {
  /** 노드 파일(프로젝트 기준 경로 → 절대 경로), 정렬 */
  readonly sources: ReadonlyMap<string, string>;
  /** 루트로만 넣는 선언 파일 절대 경로 */
  readonly declarations: readonly string[];
  readonly walk: ProjectFiles;
  readonly oversized: number;
  /** 걷기가 따로 건너뛴 디렉터리(Prisma 생성 출력)다. 설정이 고르는 루트 파일도 같은 디렉터리를 뺀다. */
  readonly excludedDirectories: ReadonlySet<string>;
}

/** 라우트 쪽 입력이다. */
interface RouteInputs {
  readonly extraction: NextRoutesResult;
  readonly facts: readonly RouteDeclFact[];
  readonly pageExtensions: readonly string[];
  /**
   * 라우트 문서가 사실 상한 실패로 끝나 facts가 비었으면 그 원인이다(Next 라우트가 없는 Node 백엔드도 포함). 사실 수 초과와
   * Node 라우터 펼치기 상한 초과를 나눠 진입점 한계 문장이 실제 원인을 가리키게 한다. 상한 안이면 undefined다.
   */
  readonly factLimitCause: RouteFactLimitCause | undefined;
  /** Node 등록을 선언으로 내지 못한 원인과 건수다. 그 핸들러는 진입점 표식이 없다. */
  readonly withheldRegistrations: readonly string[];
  /** routes와 같은 테스트 소스 판정 규칙이다(production·test 프로그램을 나눌 때 쓴다). */
  readonly testSources: TestSourceRule;
}

/** limitation을 만드는 데 필요한 계수다. */
interface GraphCounts {
  readonly declarationsOnly: boolean;
  readonly inventorySummary: Pick<EffectInventory, 'enumeration' | 'reasons'> | undefined;
  readonly proofDiagnostics: ReadonlySet<string> | undefined;
  readonly boundedSemantic?: BoundedSemanticSummary;
  readonly calls: CallStatistics;
  readonly gaps: EdgeGaps;
  readonly config: ProgramConfigStatus;
  readonly inputs: GraphInputs;
  readonly parseErrorFiles: readonly string[];
  /** 구문 중첩이 상한을 넘거나 파싱이 호출 스택을 넘겨 노드 파일이 되지 못한 소스의 프로젝트 기준 경로(경로 순) */
  readonly deeplyNestedFiles: readonly string[];
  /** 같은 이유로 Program에서 뺀 소스 밖 입력(선언·패키지·설정이 고른 파일) 수 */
  readonly deeplyNestedInputs: number;
  /** 걷기가 골랐지만 compiler host가 읽지 못해 노드 파일이 되지 못한 소스 수 */
  readonly unreadableSources: number;
  /** 선언이 아닌 내보내기의 export 노드 중 `alias` 간선을 잇지 못한 것의 원인별 수 */
  readonly exportGaps: ExportLinkGaps;
  readonly unmatchedCrons: number;
  readonly cronConfigUnreadable: boolean;
  /** 라우트 사실을 진입점 표식에 쓰지 못한 사실 상한 실패의 원인(없으면 undefined) */
  readonly routeFactLimit: RouteFactLimitCause | undefined;
  /** Node 등록을 선언으로 내지 못한 원인과 건수({@link RouteInputs}) */
  readonly withheldRegistrations: readonly string[];
  /** bound의 열린 프로그램 판정 이유(없으면 닫힌 프로그램) */
  readonly openProgram: OpenProgramReason | undefined;
  /** 닫힌 프로그램에서 일부 파일을 연 중첩 공개·판단 불가 manifest의 프로젝트 기준 경로 */
  readonly openManifests: readonly string[];
  /** 닫힌 프로그램에서 진입점 필드 없이 게시할 수 있어({@link isPublishableManifest}) 일부 파일을 연 중첩 manifest의 프로젝트 기준 경로 */
  readonly openPublishableManifests: readonly string[];
}

/** AST·checker를 보유하지 않는 문맥별 호출 진단이다. */
type CallDiagnosticCounts = Pick<GraphCounts, 'calls' | 'gaps' | 'exportGaps' | 'openProgram' | 'openManifests' | 'openPublishableManifests'>;

/** 직렬화할 DTO와 숫자 진단만 보존하여 끝난 Program을 해제할 수 있게 한다. */
interface ContextGraphResult {
  readonly graph: CallGraph;
  readonly diagnostics: CallDiagnosticCounts;
}

/**
 * bound 디스패치가 내보낸 선언을 스캔 밖에서 부를 수 있다고 보는 이유다. `publishable-package`는 진입점 필드 없이 게시할 수 있는
 * 루트 패키지({@link isPublishableManifest})다. `exports`가 없어 모든 파일을 경로로 가져다 쓸 수 있다.
 */
type OpenProgramReason = 'public-package' | 'publishable-package' | 'unreadable-manifest' | 'incomplete-scan';

/**
 * 호출 그래프를 만든다.
 *
 * @param project 프로젝트 realpath
 * @param fileSystem 라우트 추출용 파일 시스템
 * @returns 그래프
 */
/** 명시 설정은 선택한 프로젝트의 checker에 적용하며 workspace는 노드 소유 경계를 넓힌다. */
export interface GraphBuildOptions {
  readonly tsconfig?: string;
  readonly workspace?: string;
}

export async function buildCallGraph(project: string, fileSystem: CommandFileSystem, options: GraphBuildOptions = {}): Promise<CallGraph> {
  const selectedProject = project;
  const config = options.tsconfig;
  if (options.workspace !== undefined) {
    try {
      const workspace = realpathSync(options.workspace);
      const descendant = relative(workspace, realpathSync(project));
      if (descendant.split(/[\\/]/u)[0] === '..' || isAbsolute(descendant) || !statSync(workspace).isDirectory()) throw new GraphProjectInputError('workspace');
      project = workspace;
    } catch { throw new GraphProjectInputError('workspace'); }
  }
  const routes = await loadRouteInputs(project, fileSystem, { root: selectedProject, ...(config === undefined ? {} : { tsconfig: config }) });
  const inputs = collectGraphInputs(project, routes.extraction);
  const gitignoreLimitation = gitignoreSelectionLimitation();
  // 설정이 고르는 루트 파일도 소스 걷기와 같은 경계(`--workspace`면 workspace)와 제외 디렉터리를 따른다.
  const boundary = { root: project, excludedDirectories: inputs.excludedDirectories };
  const results: ContextGraphResult[] = [];
  for (const { program, checker, status, deeplyNestedSources, excludedSources, ownedSources } of createGraphPrograms(
    selectedProject, [...inputs.sources.values(), ...inputs.declarations], config, boundary,
  )) {
  const files = nodeFiles(program, inputs.sources);
  const deeplyNestedFiles = [...inputs.sources].filter(([, absolute]) => deeplyNestedSources.has(resolve(absolute))).map(([path]) => path);
  const deeplyNestedInputs = deeplyNestedSources.size - deeplyNestedFiles.length + (status.deeplyNestedCompilerInputs ?? 0);
  // 걷기가 고른 소스 중 Program에 없는 것은 compiler host가 읽지 못했다(권한·걷기 뒤 삭제·TypeScript가 다른 경로로
  // 읽는 백슬래시 이름). host의 'unreadable' 전체를 세면 TypeScript의 존재 탐침(ENOENT)까지 섞이므로 기대 소스와 대조한다.
  // 구문 깊이 상한으로 뺀 소스는 원인이 달라 따로 센다.
  const excludedSourceCount = [...inputs.sources.values()].filter((path) => excludedSources.has(resolve(path))).length;
  const unreadableSources = inputs.sources.size - files.size - deeplyNestedFiles.length - excludedSourceCount;
  const walk = inputs.walk;
  const compilerInputsIncomplete = (status.oversizedCompilerInputs ?? 0) > 0 || deeplyNestedInputs > 0;
  // 경계 밖이거나, 이름으로 적었지만 걷기가 건너뛰는 디렉터리·symlink라 쓰지 않았거나, 상한 뒤라 열거하지 못한 설정 루트는
  // 설정을 다 반영하지 못한 것이라 읽지 못한 설정처럼 본다.
  const configRootsIncomplete = (status.outsideConfigRoots ?? 0) > 0 || (status.excludedConfigRoots ?? 0) > 0
    || status.configRootsTruncated === true || (status.excludedSourceRoots ?? 0) > 0
    || (status.conflictingConfigSourceCount ?? 0) > 0 || status.configOwnershipIncomplete === true || (status.contextBoundaryImports ?? 0) > 0 || status.contextBudgetExceeded === true
    || status.pnpLoaderOnly === true || (status.pnpIssues?.length ?? 0) > 0 || (status.declarationOutputImports ?? 0) > 0
    || (status.configBudgetSources ?? 0) > 0 || resolutionOptionsIgnored(status);
  const coverageComplete = gitignoreLimitation === undefined && !compilerInputsIncomplete && !status.configUnreadable && !configRootsIncomplete && !walk.truncated && inputs.oversized === 0
    && walk.unreadableDirectories === 0 && walk.skippedSymlinks === 0 && walk.unsafeNames === 0 && unreadableSources === 0
    && deeplyNestedFiles.length === 0;
  // 성공한 파일 목록으로 기대 분모를 줄이지 않는다. 원래 소유권 계획에 속한 입력은
  // 읽기 실패·예산·구문 실패가 있어도 independent effect witness에 남아야 한다.
  const expectedSources = ownedSources === undefined ? inputs.sources
    : new Map([...inputs.sources].filter(([, absolute]) => ownedSources.has(resolve(absolute))));
  const analysis = analyzeFiles(program, checker, files, expectedSources, coverageComplete, routes.testSources);
  const crons = readCronPaths(project);
  const entryInput: EntryInput = {
    routeFacts: routes.facts,
    cronPaths: crons.paths,
    appDirectory: routes.extraction.routerDirectories.appDirectory,
    pagesDirectory: routes.extraction.routerDirectories.pagesDirectory,
    pageExtensions: routes.pageExtensions,
    sourceEntries: new Set(program.getRootFileNames().map(path => sourceEntryKey(relative(project, path).replaceAll('\\', '/')))),
  };
  const unmatchedCrons = markEntryPoints(analysis.store, files, entryInput);
  const parseErrorFiles = collectParseErrorFiles(files);
  const openProgram = gitignoreLimitation !== undefined || compilerInputsIncomplete || configRootsIncomplete ? 'incomplete-scan'
    : openProgramReason(project, inputs, parseErrorFiles.length + deeplyNestedFiles.length, unreadableSources);
  const frameworkFiles = new Set([...files.keys()].filter((path) => isFrameworkFile(path, entryInput)));
  const nested = openProgram === undefined ? nestedOpenPackages(project, files.keys()) : { openFiles: new Set<string>(), manifests: [], publishableManifests: [] };
  if (analysis.kind === 'full') {
    resolveDispatch({ ...analysis, program, checker, files, openProgram: openProgram !== undefined, openFiles: nested.openFiles, frameworkFiles });
  }
  const nodes = analysis.store.nodes();
  const counts: GraphCounts = {
    ...analysis, config: status, inputs, parseErrorFiles, deeplyNestedFiles, deeplyNestedInputs, unreadableSources, unmatchedCrons, openProgram,
    openManifests: nested.manifests,
    openPublishableManifests: nested.publishableManifests,
    cronConfigUnreadable: crons.unreadable,
    routeFactLimit: routes.factLimitCause ?? (routes.facts.length === 0 && routes.extraction.routes.length > 0 ? 'facts' : undefined),
    withheldRegistrations: routes.withheldRegistrations,
  };
  const environmentLimits: string[] = [...(routes.extraction.scopeLimitations ?? [])];
  if (gitignoreLimitation !== undefined) environmentLimits.push(gitignoreLimitation);
  if ((walk.skippedLoaders ?? 0) > 0) environmentLimits.push(`source-scope: ${walk.skippedLoaders} PnP loader file(s) were excluded from source entries; loaders are never executed`);
  if (options.workspace !== undefined) environmentLimits.push('workspace-config: sources use their nearest or referenced compiler config; incompatible type-checking contexts are separate and cross-context imports remain unresolved');
  const limitationsByMode = Object.fromEntries(DISPATCH_MODES.map((mode) => [mode, [...buildLimitations(nodes, counts, mode), ...environmentLimits]])) as Record<DispatchMode, string[]>;
  const limitations = [...buildLimitations(nodes, counts, 'snapshot'), ...environmentLimits];
  const ownedNodes = nodes.filter(node => ownedSources === undefined || ownedSources.has(resolve(project, node.location.path)));
  const ownedIds = new Set(ownedNodes.map(node => node.id));
  results.push({ graph: { nodes: ownedNodes, edges: analysis.store.edges().filter(edge => ownedIds.has(edge.from) && ownedIds.has(edge.to)), limitations, limitationsByMode, statistics: { files: files.size, calls: analysis.calls } },
    diagnostics: { calls: analysis.calls, gaps: analysis.gaps, exportGaps: analysis.exportGaps, openProgram, openManifests: nested.manifests,
      openPublishableManifests: nested.publishableManifests } });
  }
  return mergeContextGraphs(results);
}

/** 서로 다른 checker의 객체를 버리고 각 소유 문맥의 문자열 결과만 합친다. */
function mergeContextGraphs(contexts: readonly ContextGraphResult[]): CallGraph {
  if (contexts.length === 1) return contexts[0]!.graph;
  const graphs = contexts.map(context => context.graph);
  const nodes: GraphNode[] = [], edges: GraphEdge[] = [];
  const calls = createCallStatistics();
  for (const graph of graphs) {
    for (const node of graph.nodes) nodes.push(node);
    for (const edge of graph.edges) edges.push(edge);
    calls.resolved += graph.statistics.calls.resolved;
    calls.external += graph.statistics.calls.external;
    calls.missingDependencies += graph.statistics.calls.missingDependencies;
    for (const reason of UNRESOLVED_REASONS) calls.unresolved[reason] += graph.statistics.calls.unresolved[reason];
    for (const key of ['bound', 'boundPartial', 'candidate', 'candidatePartial', 'overBudget'] as const) calls.dispatch[key] += graph.statistics.calls.dispatch[key];
    for (const kind of ['identifier', 'property', 'element', 'other'] as const) {
      const count = graph.statistics.calls.indirectSites?.[kind];
      if (count !== undefined) { calls.indirectSites ??= {}; calls.indirectSites[kind] = (calls.indirectSites[kind] ?? 0) + count; }
    }
  }
  const diagnostics: CallDiagnosticCounts = { calls, gaps: mergeContextGaps(contexts),
    exportGaps: {
      unresolved: contexts.reduce((sum, context) => sum + context.diagnostics.exportGaps.unresolved, 0),
      typeOnly: contexts.reduce((sum, context) => sum + context.diagnostics.exportGaps.typeOnly, 0),
    }, openProgram: undefined, openManifests: [],
    openPublishableManifests: [] };
  const limits = (view: LimitationView): string[] => mergeContextLimitations(contexts, diagnostics, view);
  return { nodes: nodes.sort((a, b) => compareStrings(a.id, b.id)),
    edges: edges.sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to) || EDGE_EVIDENCE_ORDER.indexOf(a.evidence) - EDGE_EVIDENCE_ORDER.indexOf(b.evidence)),
    limitations: limits('snapshot'),
    limitationsByMode: Object.fromEntries(DISPATCH_MODES.map(mode => [mode, limits(mode)])) as Record<DispatchMode, string[]>,
    statistics: { files: graphs.reduce((sum, graph) => sum + graph.statistics.files, 0), calls } };
}

/** 관점별 차감을 다시 계산할 수 있도록 지역 공백을 문자열 파싱 없이 합한다. */
function mergeContextGaps(contexts: readonly ContextGraphResult[]): EdgeGaps {
  const result: EdgeGaps = { partial: {}, bound: {}, boundPartial: {}, candidate: {}, candidatePartial: {}, overriddenCalls: 0 };
  for (const { diagnostics } of contexts) {
    result.overriddenCalls += diagnostics.gaps.overriddenCalls;
    for (const key of ['partial', 'bound', 'boundPartial', 'candidate', 'candidatePartial'] as const) {
      for (const reason of UNRESOLVED_REASONS) {
        const count = diagnostics.gaps[key][reason];
        if (count !== undefined) result[key][reason] = (result[key][reason] ?? 0) + count;
      }
    }
  }
  return result;
}

/** 호출 숫자는 모드별 합계로 만들고, 나머지 지역 경고는 문맥 범위를 명시한다. */
function mergeContextLimitations(contexts: readonly ContextGraphResult[], counts: CallDiagnosticCounts, view: LimitationView): string[] {
  const result = new Set(callLimitations(counts, view));
  const countedCalls = /^(?:unresolved-calls|partial-dispatch|missing-dependencies|overridden-methods|unresolved-export-aliases|type-only-export-aliases|dispatch-budget|candidate-dispatch):|^bound-dispatch: \d+ /u;
  // 읽지 못한 설정 문장(config-unreadable:, 주 설정의 could not be parsed)은 문맥이 아니라 소유권 계획을 기준으로 하므로 어느 접두사
  // (graph-config:, Next 진입 범위의 route-coverage: …)로 붙든 문맥마다 같은 문장이다. PLAN_SCOPED_CONFIG_GAP으로 알아봐 문맥 표시 없이
  // 하나로 합친다(경로에 공백이 있어도 문장 꼬리로 맞춘다).
  const globalInputs = /^(?:oversized-sources:|skipped-symlinks:|unsafe-names:|scan-truncated:)|^unreadable-sources: \d+ directory|^graph-config: config-(?:conflict|ownership|budget):/u;
  for (const [index, { graph }] of contexts.entries()) {
    const lines = view === 'snapshot' ? graph.limitations : graph.limitationsByMode[view];
    for (const line of lines) {
      if (countedCalls.test(line)) continue;
      result.add(globalInputs.test(line) || PLAN_SCOPED_CONFIG_GAP.test(line) ? line : `${line}; compiler-context: ${index + 1}/${contexts.length}`);
    }
  }
  return [...result].sort(compareStrings);
}

/**
 * bound 디스패치가 프로그램을 열린 것으로 봐야 하는 이유다: 공개 패키지(스캔 밖 코드가 내보낸 선언을
 * 가져다 쓴다)이거나, 스캔이 불완전해(건너뛴 파일·디렉터리·symlink·금지 문자 이름, 컴파일러가 읽지 못한 소스,
 * 구문 오류) 보지 못한 호출자가 있을 수 있다.
 *
 * @param project 프로젝트 realpath
 * @param inputs 입력 파일
 * @param parseErrors 구문 오류이거나 구문 깊이 상한으로 뺀 파일 수
 * @param unreadableSources 걷기가 골랐지만 compiler host가 읽지 못한 소스 수
 * @returns 이유, 닫힌 프로그램이면 undefined
 */
function openProgramReason(project: string, inputs: GraphInputs, parseErrors: number, unreadableSources: number): OpenProgramReason | undefined {
  const manifest = readManifestEntry(project);
  if (manifest !== 'private') return manifest;
  const walk = inputs.walk;
  const incomplete = walk.truncated || inputs.oversized > 0 || walk.unreadableDirectories > 0 || walk.skippedSymlinks > 0
    || walk.unsafeNames > 0 || unreadableSources > 0 || parseErrors > 0;
  return incomplete ? 'incomplete-scan' : undefined;
}

/**
 * 프로젝트 루트 `package.json`이 공개 진입점 필드(main·module·exports·bin·types·typings·browser)를 선언했는지
 * 본다. 필드를 선언하면 `"private": true`여도 공개로 본다(기존 규칙: 선언한 진입점은 `bin`처럼 스캔 밖에서 불러올 수 있다).
 * 필드가 없어도 게시할 수 있는 패키지(문자열 `name`, `"private": true` 아님 — {@link isPublishableManifest})는 `exports`가 없어
 * 소비자가 모든 파일을 경로로 가져다 쓸 수 있으므로 공개로 본다. 필드가 없고 문자열 `name`이 없거나 `"private": true`이면 닫힌 쪽이다.
 * 파일이 없으면 공개 표식도 없다. 있는데 1 MiB를 넘거나 JSON 객체로 읽지 못하면 판단할 수 없으므로
 * 열린 쪽으로 본다(추측하지 않는다). symlink·FIFO·장치 같은 일반 파일이 아닌 것도 읽지 못한 것으로 본다.
 *
 * @param project 프로젝트 realpath
 * @returns 공개 패키지·게시 가능 패키지·판단 불가·비공개
 */
function readManifestEntry(project: string): 'public-package' | 'publishable-package' | 'unreadable-manifest' | 'private' {
  const manifest = readManifestObject(join(project, 'package.json'));
  // 없는 package.json은 공개 표식이 없다는 뜻이다. 그 밖의 읽기 실패(권한·링크·비일반 파일·상한·JSON 아님)는 판단할 수 없다.
  if (manifest === 'missing') return 'private';
  if (manifest === 'unreadable') return 'unreadable-manifest';
  if (PUBLIC_ENTRY_FIELDS.some((field) => field in manifest)) return 'public-package';
  return isPublishableManifest(manifest) ? 'publishable-package' : 'private';
}

/**
 * package.json을 JSON 객체로 읽는다. symlink·FIFO·장치·1 MiB 초과·JSON 객체가 아닌 내용은 판단할 수 없는 것으로 본다.
 *
 * @param path manifest 절대 경로
 * @returns 객체, 없음, 또는 판단 불가
 */
function readManifestObject(path: string): object | 'missing' | 'unreadable' {
  const read = readBoundedFileBytes(path, MAX_PACKAGE_JSON_BYTES, { noFollow: true });
  if (!read.ok) return read.reason === 'missing' ? 'missing' : 'unreadable';
  try {
    // BOM을 지우지 않고 UTF-8로 읽는다. routes의 manifest 읽기처럼 BOM이 붙은 파일은 JSON으로 보지 않는다.
    const manifest: unknown = JSON.parse(read.bytes.toString('utf8'));
    return typeof manifest !== 'object' || manifest === null || Array.isArray(manifest) ? 'unreadable' : manifest;
  } catch {
    // JSON이 아니면 공개 진입점을 알 수 없다 — 열린 쪽으로 본다.
    return 'unreadable';
  }
}

/**
 * 패키지 경계가 아니라 하위 디렉터리의 module 형식만 정하는 manifest(`{"type":"module"}`)인지 본다. 이름·공개 진입점·
 * `private`가 없으면 게시 단위를 정하지 않으므로, 열림 판정은 상위 manifest가 한다.
 *
 * @param manifest JSON 객체
 * @returns 형식 표식뿐이면 true
 */
function isFormatMarkerManifest(manifest: object): boolean {
  return !('name' in manifest) && !('private' in manifest) && !PUBLIC_ENTRY_FIELDS.some((field) => field in manifest);
}

/**
 * 루트 아래 workspace 패키지가 연 노드 파일과, 그렇게 판정한 manifest의 프로젝트 기준 경로다. 공개 진입점 필드를 선언했거나
 * 읽지 못한 manifest(`manifests`)와 진입점 필드 없이 게시할 수 있어 열린 manifest(`publishableManifests`)를 나눠
 * limitation 문장이 실제 근거를 말하게 한다.
 */
interface NestedOpenPackages {
  readonly openFiles: ReadonlySet<string>;
  readonly manifests: readonly string[];
  readonly publishableManifests: readonly string[];
}

/** 중첩 manifest 하나가 그 아래 파일을 여는 근거다. */
interface OpenManifest {
  readonly path: string;
  readonly cause: 'declared' | 'publishable';
}

/**
 * 노드 파일마다 루트 아래에서 가장 가까운 package.json을 보고, 게시할 수 있는 공개 패키지(공개 진입점 필드가 있고
 * `"private": true`가 아니거나, 필드 없이 게시할 수 있음 — `exports`가 없어 모든 파일을 경로로 가져다 쓸 수 있다)이거나
 * 읽을 수 없는 manifest에 속한 파일을 연다.
 * 루트 manifest는 {@link readManifestEntry}가 프로그램 전체 기준으로 따로 본다. private workspace 패키지는 게시할 수 없어
 * 소비자가 같은 workspace(스캔 안)에 있다.
 *
 * @param project 프로젝트 realpath
 * @param paths 노드 파일의 프로젝트 기준 경로
 * @returns 열린 파일과 근거 manifest
 */
function nestedOpenPackages(project: string, paths: Iterable<string>): NestedOpenPackages {
  const byDirectory = new Map<string, OpenManifest | null>();
  const openManifest = (directory: string): OpenManifest | null => {
    if (directory === '.' || directory === '') return null;
    const cached = byDirectory.get(directory);
    if (cached !== undefined) return cached;
    const manifest = readManifestObject(join(project, directory, 'package.json'));
    const result = manifest === 'missing' || (manifest !== 'unreadable' && isFormatMarkerManifest(manifest)) ? openManifest(posix.dirname(directory))
      : nestedManifestOpening(manifest, posix.join(directory, 'package.json'));
    byDirectory.set(directory, result);
    return result;
  };
  const openFiles = new Set<string>();
  const manifests = new Set<string>();
  const publishableManifests = new Set<string>();
  for (const path of paths) {
    const manifest = openManifest(posix.dirname(path));
    if (manifest === null) continue;
    openFiles.add(path);
    (manifest.cause === 'declared' ? manifests : publishableManifests).add(manifest.path);
  }
  return { openFiles, manifests: [...manifests].sort(compareStrings), publishableManifests: [...publishableManifests].sort(compareStrings) };
}

/**
 * 패키지 경계인 중첩 manifest 하나가 그 아래 파일을 여는지와 근거를 정한다. 읽지 못하면 판단할 수 없어 연다.
 *
 * @param manifest 읽은 JSON 객체 또는 판단 불가
 * @param path manifest의 프로젝트 기준 경로
 * @returns 여는 근거, 닫혀 있으면 null
 */
function nestedManifestOpening(manifest: object | 'unreadable', path: string): OpenManifest | null {
  if (manifest === 'unreadable') return { path, cause: 'declared' };
  if (PUBLIC_ENTRY_FIELDS.some((field) => field in manifest)) return isMarkedPrivate(manifest) ? null : { path, cause: 'declared' };
  return isPublishableManifest(manifest) ? { path, cause: 'publishable' } : null;
}

/** 노드·간선 분석 결과다. */
interface FileAnalysisBase {
  /** 모든 소유 파일의 의미 연결이 보류되어 선언·미해석 호출 계수만 내는지다. */
  readonly declarationsOnly: boolean;
  readonly store: GraphStore;
  readonly calls: CallStatistics;
  readonly gaps: EdgeGaps;
  /** export 노드 중 `alias` 간선을 잇지 못한 것의 원인별 수 */
  readonly exportGaps: ExportLinkGaps;
  readonly inventorySummary: Pick<EffectInventory, 'enumeration' | 'reasons'> | undefined;
  readonly proofDiagnostics: ReadonlySet<string> | undefined;
}

/** 전체 proof index를 가진 경로만 ValueFlow·candidate·carrier 해석에 접근한다. */
interface FullFileAnalysis extends FileAnalysisBase {
  readonly kind: 'full';
  readonly resolver: TargetResolver;
  readonly productionResolver: TargetResolver;
  /** 모든 소스 파일 색인을 합친 direct 해석·전체 dispatch 공용 색인 */
  readonly flowIndex: FlowIndex;
  readonly productionFlowIndex: FlowIndex;
  readonly testPaths: ReadonlySet<string>;
  readonly separateTests: boolean;
  readonly overrides: ReadonlyMap<string, readonly string[]>;
  readonly pending: readonly PendingDispatch[];
}

/** 실제 proof cap 뒤의 관찰 범위와 보수적 거부 수다. 소스·checker를 담지 않는다. */
interface BoundedSemanticSummary {
  readonly files: number;
  readonly writtenNames: number;
  readonly unsafeFiles: number;
  readonly incompleteFiles: number;
}

/** 빈 flow map을 완전한 증명처럼 전달할 수 없도록 타입도 분리한다. */
interface BoundedFileAnalysis extends FileAnalysisBase {
  readonly kind: 'bounded';
  readonly boundedSemantic: BoundedSemanticSummary;
}

type FileAnalysis = FullFileAnalysis | BoundedFileAnalysis;

/**
 * 노드 파일을 두 단계로 분석한다: 노드(선언·export 노드)와 재정의 표 → 간선(호출·참조·클래스·별칭).
 *
 * @param program Program
 * @param checker TypeChecker
 * @param files 노드 파일
 * @param expectedPaths 프로젝트 상대 경로 → authoritative 절대 입력 경로
 * @param coverageComplete 파일 걷기와 compiler 설정을 빠짐없이 해석했는지
 * @param testSources 테스트 소스 판정 규칙(routes와 같다: Node 백엔드면 `test/` 등도 테스트)
 * @returns 저장소와 계수
 */
function analyzeFiles(program: ts.Program, checker: ts.TypeChecker, files: ReadonlyMap<string, ts.SourceFile>, expectedPaths: ReadonlyMap<string, string>, coverageComplete: boolean, testSources: TestSourceRule): FileAnalysis {
  const store = new GraphStore();
  const classes = new Map([...files].map(([path, sourceFile]) => [path, collectFileNodes(store, path, sourceFile).classes]));
  const pendingExports: PendingExport[] = [...files].flatMap(([path, sourceFile]) => registerExportNodes(store, path, sourceFile));
  const pathByFile = new Map([...files].map(([path, sourceFile]) => [sourceFile, path]));
  // 소유 설정이 모두 보류된 문맥은 아래에서 선언과 unresolved 계수만 낸다. 소비할
  // semantic 간선이 없는데도 전체 flow/type 색인을 만들면 큰 프로젝트에서 힙만 소모한다.
  // 기대 파일은 누락 witness로 남겨 effect inventory가 완전하다고 인증하지 못하게 한다.
  const declarationsOnly = files.size > 0 && [...files.values()].every(file => configImportIsBlocked(program, file.fileName));
  const resolveModule = createModuleResolver(program, checker);
  const testPaths = new Set([...files.keys()].filter((path) => isProjectTestPath(path, testSources)));
  const separateTests = !declarationsOnly && testPaths.size > 0 && !importsTestSources(files, testPaths, resolveModule);
  const expectedFiles = new Map([...expectedPaths].map(([path, absolute]) => [absolute, declarationsOnly ? undefined : files.get(path)]));
  const effectBudget: EffectBuildBudget = { visited: 0, records: 0 };
  const emitPolicy = effectEmitPolicy(program.getCompilerOptions());
  const wholeManifest = createEffectManifest(expectedFiles, 'whole', resolveModule, coverageComplete, effectBudget, checker, emitPolicy);
  const productionManifest = separateTests
    ? selectEffectManifest(wholeManifest, new Map([...expectedPaths]
      .filter(([path]) => !testPaths.has(path))
      .map(([path, absolute]) => [absolute, files.get(path)])), 'production')
    : wholeManifest;
  // 작은 파일 하나의 cap은 별도 지역 증명까지 불가능하다는 뜻이 아니다. 실제 전체
  // quota가 소진된 계획에서만 큰 eager index를 보류하며 기존 지역 증명은 유지한다.
  if (wholeManifest.buildCapped && effectBudget.aggregateCapped === true && !declarationsOnly) {
    return analyzeBoundedBindings(program, checker, files, store, testPaths, separateTests, pendingExports.length);
  }
  function* fileIndexes(): Generator<{ index: FlowIndex; production: boolean }> {
    if (!declarationsOnly) for (const [path, sourceFile] of files) {
      yield { index: buildFileIndex(checker, sourceFile, resolveModule, effectBudget, emitPolicy), production: !testPaths.has(path) };
    }
  }
  const merged = mergeFlowIndexViews(fileIndexes(), wholeManifest, separateTests ? productionManifest : undefined);
  const flowIndex = { ...merged.whole, proofProgram: program, proofDiagnostics: new Set<string>() };
  const productionFlowIndex = separateTests
    ? { ...merged.production, proofProgram: program, proofDiagnostics: flowIndex.proofDiagnostics }
    : flowIndex;
  const matchesProject = projectSpecifierMatcher(program.getCompilerOptions());
  const projectSpecifier = (specifier: string, sourceFile?: ts.SourceFile) =>
    (sourceFile !== undefined && configImportIsBlocked(program, sourceFile.fileName)) || matchesProject(specifier);
  const resolver = new TargetResolver(
    checker,
    store,
    (sourceFile) => pathByFile.get(sourceFile),
    projectSpecifier,
    flowIndex,
    (sourceFile) => program.isSourceFileDefaultLibrary(sourceFile),
  );
  const productionResolver = separateTests
    ? new TargetResolver(
      checker,
      store,
      (sourceFile) => pathByFile.get(sourceFile),
      projectSpecifier,
      productionFlowIndex,
      (sourceFile) => program.isSourceFileDefaultLibrary(sourceFile),
    )
    : resolver;
  const overrides = new Map<string, string[]>();
  if (!declarationsOnly) for (const [path, declarations] of classes) declarations.forEach((declaration) => addOverrides(overrides, checker, resolver, path, declaration));
  const calls = createCallStatistics();
  const gaps: EdgeGaps = { partial: {}, bound: {}, boundPartial: {}, candidate: {}, candidatePartial: {}, overriddenCalls: 0 };
  const pending: PendingDispatch[] = [];
  for (const [path, sourceFile] of files) {
    if (configImportIsBlocked(program, sourceFile.fileName)) {
      // 소유 설정이 모호하면 선언은 남기되 임의 checker의 호출·alias 간선을 확정하지 않는다.
      const unresolved = (node: ts.Node): void => {
        if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
          calls.unresolved['unresolved-import']++;
          store.countUnresolved(scopeIdOf(node, path), undefined);
        }
        ts.forEachChild(node, unresolved);
      };
      unresolved(sourceFile);
      continue;
    }
    const edgeResolver = separateTests && !testPaths.has(path) ? productionResolver : resolver;
    collectFileEdges({ checker, store, resolver: edgeResolver, overrides, calls, gaps, pending }, path, sourceFile);
    classes.get(path)!.forEach((declaration) => addClassEdges(store, resolver, path, declaration));
  }
  return {
    kind: 'full',
    store, resolver, productionResolver, flowIndex, productionFlowIndex, testPaths, separateTests,
    declarationsOnly,
    inventorySummary: flowIndex.effectInventory === undefined ? undefined
      : { enumeration: flowIndex.effectInventory.enumeration, reasons: flowIndex.effectInventory.reasons },
    proofDiagnostics: flowIndex.proofDiagnostics,
    overrides, pending, calls, gaps,
    exportGaps: linkExportNodes(store, checker, (sourceFile) => {
      const path = pathByFile.get(sourceFile);
      return separateTests && path !== undefined && !testPaths.has(path) ? productionResolver : resolver;
    }, pendingExports.filter(entry => !configImportIsBlocked(program, entry.name.getSourceFile().fileName))),
  };
}

/** 실제 cap 상태를 보존하며 모든 AST의 바인딩 쓰기를 먼저 센 뒤 제한된 호출만 해석한다. */
function analyzeBoundedBindings(program: ts.Program, checker: ts.TypeChecker, files: ReadonlyMap<string, ts.SourceFile>,
  store: GraphStore, testPaths: ReadonlySet<string>, separateTests: boolean, unlinkedExports: number): BoundedFileAnalysis {
  const census = collectBindingCensus(files.values());
  const production = separateTests ? collectBindingCensus([...files].filter(([path]) => !testPaths.has(path)).map(([, file]) => file)) : census;
  const pathByFile = new Map([...files].map(([path, file]) => [file, path]));
  const createResolver = (input: typeof census) => new BoundedFunctionResolver(checker, store, file => pathByFile.get(file), input,
    program.getCompilerOptions().module, file => configImportIsBlocked(program, file.fileName));
  const wholeResolver = createResolver(census);
  const productionResolver = production === census ? wholeResolver : createResolver(production);
  const calls = createCallStatistics();
  const gaps: EdgeGaps = { partial: {}, bound: {}, boundPartial: {}, candidate: {}, candidatePartial: {}, overriddenCalls: 0 };
  for (const [path, sourceFile] of files) {
    collectFileEdges({ checker, store, resolver: separateTests && !testPaths.has(path) ? productionResolver : wholeResolver,
      overrides: new Map(), calls, gaps, pending: [], references: false, deferDispatch: false }, path, sourceFile);
  }
  // 이 경로는 export 노드를 잇지 않으므로 타입 전용 여부도 가리지 않고 모두 해석하지 못한 것으로 센다(예전과 같다).
  return { kind: 'bounded', declarationsOnly: false, store, calls, gaps, exportGaps: { unresolved: unlinkedExports, typeOnly: 0 },
    inventorySummary: { enumeration: 'incomplete', reasons: ['build-cap', 'proof-index-unavailable'] }, proofDiagnostics: undefined,
    boundedSemantic: { files: files.size, writtenNames: census.writtenNames.size, unsafeFiles: census.unsafeFiles.size, incompleteFiles: census.incompleteFiles.size } };
}

/**
 * 서버 라우트(Next.js·Node 백엔드)를 추출한다(테스트 소스 제외, routes 명령과 같은 규칙). 같은 추출 결과(프레임워크 감지·
 * 라우터 디렉터리)로 테스트 소스 판정 규칙도 정해, 진입점과 production·test 분리가 한 규칙을 따르게 한다.
 *
 * @param project 프로젝트 realpath
 * @param fileSystem 파일 시스템
 * @returns 추출 결과·route-decl 사실·페이지 확장자·테스트 소스 규칙
 */
async function loadRouteInputs(project: string, fileSystem: CommandFileSystem, compilerScope: { root: string; tsconfig?: string }): Promise<RouteInputs> {
  const routes = await extractProjectRoutes(fileSystem, project, false, compilerScope);
  const extraction = routes.next?.extraction ?? emptyNextRoutesResult();
  const config = routes.next?.config;
  const pageExtensions = config?.pageExtensions.kind === 'known' ? config.pageExtensions.value : DEFAULT_PAGE_EXTENSIONS;
  let facts: readonly RouteDeclFact[] = [];
  let withheldRegistrations: readonly string[] = [];
  let factLimitCause: RouteFactLimitCause | undefined;
  try {
    const assembled = assembleRouteDocument({
      next: routes.next, node: routes.node, project, service: undefined, includeTests: false, toolVersion: '', generatedAt: new Date(0),
    });
    facts = assembled.document.facts;
    withheldRegistrations = assembled.withheldRegistrations;
  } catch (error) {
    // 사실 상한 초과면 진입점 표식 없이 계속하고 limitation으로 알린다(buildLimitations의 routeFactLimit).
    // Next 라우트가 없는 Node 백엔드도 알리도록 상한 초과와 그 원인을 따로 기록한다.
    factLimitCause = error instanceof RouteFactLimitError ? error.limitCause : undefined;
    facts = [];
  }
  return { extraction, facts, pageExtensions, factLimitCause, withheldRegistrations, testSources: projectTestSourceRule(routes) };
}

/**
 * 노드 파일과 루트 선언 파일을 모은다. schema와 같은 걷기 규칙이고 Prisma 생성 클라이언트는 뺀다.
 * 걷기 규칙이 건너뛰는 이름(`build/` 등) 아래의 라우트 파일도 넣는다.
 *
 * @param project 프로젝트 realpath
 * @param extraction 라우트 추출 결과
 * @returns 입력 파일
 */
function collectGraphInputs(project: string, extraction: NextRoutesResult): GraphInputs {
  const generated = new Set(loadPrismaProject(project, new ProjectReader()).outputDirectories);
  const walk = collectProjectFiles(project, {
    includeFile: (name) => isSourceFileName(name) || declarationFileName.test(name),
    excludedDirectories: generated,
  });
  const sources = new Map<string, string>();
  const declarations: string[] = [];
  let oversized = 0;
  const candidates = [...walk.files, ...extraction.routes.map((route): [string, string] => [route.file, join(project, route.file)])];
  for (const [path, absolute] of candidates) {
    if (declarationFileName.test(path)) {
      declarations.push(absolute);
    } else if (!sources.has(path)) {
      if (isOversized(absolute)) oversized++;
      else sources.set(path, absolute);
    }
  }
  const sorted = new Map([...sources].sort(([left], [right]) => compareStrings(left, right)));
  return { sources: sorted, declarations, walk, oversized, excludedDirectories: generated };
}

/**
 * 파일이 schema와 같은 크기 상한(4 MiB)을 넘는지 본다. 읽지 못하면 넘는 것으로 본다.
 *
 * @param absolute 절대 경로
 * @returns 넘으면 true
 */
function isOversized(absolute: string): boolean {
  try {
    return statSync(absolute).size > MAX_SOURCE_BYTES;
  } catch {
    // 사이에 사라졌거나 권한이 없는 파일은 노드 파일로 쓰지 않는다(크기 초과와 같은 계수로 알린다).
    return true;
  }
}

/**
 * Program의 소스 파일 중 노드 파일을 고른다. compiler host가 읽지 못해 SourceFile이 없는 소스는 빠지며,
 * 호출자가 기대 소스 수와의 차이로 그 수를 센다.
 *
 * @param program Program
 * @param sources 노드 파일(프로젝트 기준 경로 → 절대 경로)
 * @returns 프로젝트 기준 경로 → 소스 파일(경로 순)
 */
function nodeFiles(program: ts.Program, sources: ReadonlyMap<string, string>): Map<string, ts.SourceFile> {
  const files = new Map<string, ts.SourceFile>();
  for (const [path, absolute] of sources) {
    const sourceFile = program.getSourceFile(resolve(absolute));
    if (sourceFile !== undefined) files.set(path, sourceFile);
  }
  return files;
}

/**
 * import 지정자가 프로젝트 모듈을 가리키는지 판정하는 함수를 만든다: 상대·절대 경로, tsconfig `paths` 패턴.
 *
 * @param options 컴파일러 옵션
 * @returns 판정 함수
 */
export function projectSpecifierMatcher(options: ts.CompilerOptions): (specifier: string) => boolean {
  const patterns = Object.keys(options.paths ?? {}).map((key) => {
    const star = key.indexOf('*');
    return star === -1 ? { prefix: key, suffix: '', exact: true } : { prefix: key.slice(0, star), suffix: key.slice(star + 1), exact: false };
  });
  return (specifier) => specifier.startsWith('.') || specifier.startsWith('/')
    || patterns.some((pattern) => (pattern.exact ? specifier === pattern.prefix
      : specifier.startsWith(pattern.prefix) && specifier.endsWith(pattern.suffix) && specifier.length >= pattern.prefix.length + pattern.suffix.length));
}

/**
 * 0으로 시작하는 호출 통계를 만든다.
 *
 * @returns 통계
 */
function createCallStatistics(): CallStatistics {
  return {
    resolved: 0,
    external: 0,
    missingDependencies: 0,
    unresolved: Object.fromEntries(UNRESOLVED_REASONS.map((reason) => [reason, 0])) as CallStatistics['unresolved'],
    dispatch: { bound: 0, boundPartial: 0, candidate: 0, candidatePartial: 0, overBudget: 0 },
  };
}

/**
 * 구문 오류가 있는 노드 파일의 프로젝트 상대 경로다.
 *
 * @param files 노드 파일
 * @returns 경로 순 파일 목록
 */
function collectParseErrorFiles(files: ReadonlyMap<string, ts.SourceFile>): string[] {
  return [...files].filter(([, sourceFile]) =>
    ((sourceFile as unknown as { parseDiagnostics?: readonly unknown[] }).parseDiagnostics?.length ?? 0) > 0)
    .map(([path]) => path)
    .sort(compareStrings);
}

/** `vercel.json`에서 읽은 cron 경로다. */
interface CronPaths {
  readonly paths: readonly string[];
  /** 파일이 있지만 1 MiB 안의 일반 파일 JSON으로 읽지 못했는지 여부 */
  readonly unreadable: boolean;
}

/**
 * `vercel.json`의 `crons[].path`를 읽는다(실행하지 않는 JSON 읽기). 없으면 빈 목록이다.
 *
 * @param project 프로젝트 realpath
 * @returns cron 경로와 읽기 실패 여부
 */
function readCronPaths(project: string): CronPaths {
  const read = readBoundedFileBytes(join(project, 'vercel.json'), MAX_VERCEL_CONFIG_BYTES, { noFollow: true });
  // vercel.json이 없으면 cron도 없다. 있는데 읽지 못하면(권한·링크·비일반 파일·상한) cron을 알 수 없다고 알린다.
  if (!read.ok) return { paths: [], unreadable: read.reason !== 'missing' };
  try {
    const crons: unknown = (JSON.parse(read.bytes.toString('utf8')) as { crons?: unknown }).crons;
    const entries = Array.isArray(crons) ? crons : [];
    return { paths: entries.flatMap((entry) => (typeof entry?.path === 'string' ? [entry.path as string] : [])), unreadable: false };
  } catch {
    // JSON이 아니면 cron을 알 수 없다 — limitation으로 알린다.
    return { paths: [], unreadable: true };
  }
}

/**
 * limitation을 만드는 관점이다: reach·impact 문서의 디스패치 모드, 또는 모든 간선을 싣는 스냅샷
 * (호출 계수는 direct 기준이고 bound·candidate 계수 줄을 함께 싣는다).
 */
type LimitationView = DispatchMode | 'snapshot';

/**
 * 그래프 limitation을 만든다.
 *
 * @param nodes 출력 노드
 * @param counts 계수
 * @param view 관점
 * @returns limitation 목록(고정 순서)
 */
function buildLimitations(nodes: readonly GraphNode[], counts: GraphCounts, view: LimitationView): string[] {
  const inventory = counts.inventorySummary;
  const coverage = inventory?.enumeration === 'incomplete'
    ? [`effect-inventory: incomplete(${inventory.reasons.includes('build-cap') ? 'build-cap' : 'coverage'}); coverage cannot certify ambient safety.`] : [];
  const partial = counts.boundedSemantic !== undefined
    ? [`analysis-partial: bounded-function-bindings; effect proof cap reached for ${counts.boundedSemantic.files} source file(s); only checker-selected stable ESM function bindings were analyzed; member, constructor, indirect, reference, export-alias and flow-dispatch relationships remain incomplete`,
      `proof-index-budget: binding census retained ${counts.boundedSemantic.writtenNames} conservative write name(s); ${counts.boundedSemantic.unsafeFiles} dynamic-scope/CommonJS file(s) and ${counts.boundedSemantic.incompleteFiles} incomplete-census file(s) cannot certify callable bindings`]
    : counts.declarationsOnly && counts.config.contextBudgetExceeded === true
    ? ['analysis-partial: declaration-only; compiler-context precision budget disabled semantic dependency edges; declaration nodes and unresolved call counts are retained'] : [];
  return [...partial, ...callLimitations(counts, view), ...inputLimitations(counts), ...entryLimitations(nodes, counts), ...coverage, ...[...counts.proofDiagnostics ?? []].sort()];
}

/** 관점에서 아직 잇지 못한 호출 공백을 이유별로 계산한다. */
function remainingDispatchGaps(
  calls: CallStatistics,
  gaps: EdgeGaps,
  view: LimitationView,
): { readonly unresolved: Record<UnresolvedReason, number>; readonly partial: Partial<Record<UnresolvedReason, number>> } {
  const unresolved = { ...calls.unresolved };
  const partial = { ...gaps.partial };
  for (const reason of UNRESOLVED_REASONS) {
    const linkedFull = view === 'bound' ? (gaps.bound[reason] ?? 0)
      : view === 'candidates' ? (gaps.bound[reason] ?? 0) + (gaps.candidate[reason] ?? 0) : 0;
    const linkedPartial = view === 'bound' ? (gaps.boundPartial[reason] ?? 0)
      : view === 'candidates' ? (gaps.boundPartial[reason] ?? 0) + (gaps.candidatePartial[reason] ?? 0) : 0;
    unresolved[reason] = Math.max(0, unresolved[reason] - linkedFull);
    if (partial[reason] !== undefined) partial[reason] = Math.max(0, partial[reason] - linkedPartial);
  }
  return { unresolved, partial };
}

/**
 * 호출 해석 limitation이다. `unresolved-calls:`·`partial-dispatch:`의 인터페이스 계수는 관점의 모드가 이은
 * 호출을 뺀 값이다.
 *
 * @param counts 계수
 * @param view 관점
 * @returns limitation 목록
 */
function callLimitations(counts: CallDiagnosticCounts, view: LimitationView): string[] {
  const { calls, gaps, exportGaps } = counts;
  const remaining = remainingDispatchGaps(calls, gaps, view);
  const result = unresolvedCallLimitations(remaining.unresolved);
  const partial = Object.entries(remaining.partial)
    .filter(([, count]) => count > 0);
  if (partial.length > 0) {
    const total = partial.reduce((sum, [, count]) => sum + count, 0);
    result.push(`partial-dispatch: ${total} call(s) through union or interface types were linked only to the implementations tsograph could prove (${partial.map(([reason, count]) => `${reason}: ${count}`).join(', ')})`);
  }
  result.push(...dispatchLimitations(counts, view));
  if (calls.missingDependencies > 0) {
    result.push(`missing-dependencies: ${calls.missingDependencies} call(s) go through packages whose type declarations could not be resolved (dependencies not installed or untyped); they are treated as external`);
  }
  if (gaps.overriddenCalls > 0) {
    result.push(`overridden-methods: ${gaps.overriddenCalls} call(s) target methods that subclasses override; only the statically resolved declaration is linked`);
  }
  if (exportGaps.unresolved > 0) {
    result.push(`unresolved-export-aliases: ${exportGaps.unresolved} export node(s) could not be linked to the declaration they re-export`);
  }
  if (exportGaps.typeOnly > 0) {
    result.push(`type-only-export-aliases: ${exportGaps.typeOnly} export node(s) re-export names that resolve only to types `
      + '(interfaces, type aliases, or namespaces without values), which have no runtime declaration; they have no alias edge');
  }
  return result;
}

/** 미해석 원인별 계수로 전체 합계와 같은 breakdown을 만든다. */
function unresolvedCallLimitations(unresolved: Record<UnresolvedReason, number>): string[] {
  const total = UNRESOLVED_REASONS.reduce((sum, reason) => sum + unresolved[reason], 0);
  if (total === 0) return [];
  const breakdown = UNRESOLVED_REASONS.filter(reason => unresolved[reason] > 0).map(reason => `${reason}: ${unresolved[reason]}`);
  return [`unresolved-calls: ${total} call(s) could not be linked to a project declaration and were not guessed (${breakdown.join(', ')})`];
}

/**
 * bound·candidate 디스패치 limitation이다. direct 모드 문서에는 싣지 않는다.
 *
 * @param counts 계수
 * @param view 관점
 * @returns limitation 목록
 */
function dispatchLimitations({ calls, gaps, openProgram, openManifests, openPublishableManifests }: CallDiagnosticCounts, view: LimitationView): string[] {
  if (view === 'direct') return [];
  const result: string[] = [];
  const { bound, boundPartial, candidate, candidatePartial } = calls.dispatch;
  const scope = view === 'snapshot' ? ' (followed by reach/impact with --dispatch bound, the default)' : '';
  if (bound + boundPartial > 0) {
    result.push(`bound-dispatch: ${bound + boundPartial} call(s) through deferred interface/callable sites are linked by bound edges${scope}: every observed receiver or callable value within the scanned project is a project implementation or callable declaration; reflective or computed-key writes and values from outside the scan keep affected flows unknown`);
  }
  const hasInterfaceGaps = calls.unresolved.interface + (gaps.partial.interface ?? 0) > 0;
  const callableReasons = ['parameter', 'computed', 'indirect'] as const;
  const hasCallableGaps = callableReasons.some((reason) => calls.unresolved[reason] > 0 || (gaps.partial[reason] ?? 0) > 0);
  if (openProgram !== undefined && (hasInterfaceGaps || hasCallableGaps)) {
    const reason = openProgram === 'public-package' ? 'package.json declares public entry points'
      : openProgram === 'publishable-package' ? 'package.json has a string name without "private": true and no exports field, which lets any file be imported by path'
        : openProgram === 'unreadable-manifest' ? 'package.json could not be read as a JSON object within 1 MiB' : 'the scan is incomplete';
    result.push(hasInterfaceGaps
      ? `bound-dispatch: ${reason}, so exported functions and classes and non-private properties are treated as reachable from unseen code and their flows are not bound`
      : `bound-dispatch: ${reason}, so exported functions and classes and callable parameters are treated as reachable from unseen code and their flows are not bound`);
  }
  if (openProgram === undefined && openManifests.length > 0 && (hasInterfaceGaps || hasCallableGaps)) {
    result.push(`bound-dispatch: nested package.json file(s) declare public entry points or could not be read as a JSON object within 1 MiB: ${listedManifests(openManifests)}; `
      + 'exported functions and classes in those packages and non-private properties throughout the program are treated as reachable from unseen code and their flows are not bound');
  }
  if (openProgram === undefined && openPublishableManifests.length > 0 && (hasInterfaceGaps || hasCallableGaps)) {
    result.push(`bound-dispatch: nested package.json file(s) have a string name without "private": true and no entry fields, which lets any of their files be imported by path: ${listedManifests(openPublishableManifests)}; `
      + 'exported functions and classes in those packages and non-private properties throughout the program are treated as reachable from unseen code and their flows are not bound');
  }
  if (calls.dispatch.overBudget > 0) {
    result.push(`dispatch-budget: ${calls.dispatch.overBudget} deferred interface/callable call(s) exceeded the flow-analysis budget (steps, nesting, or stack); their flows count as unknown and they are not bound`);
  }
  if (view !== 'bound' && candidate + candidatePartial > 0) {
    const candidateScope = view === 'snapshot' ? ' (followed only with --dispatch candidates)' : '';
    result.push(`candidate-dispatch: ${candidate + candidatePartial} call(s) whose receiver flows could not all be proven are linked to every project class or object that implements or is assignable to the receiver type${candidateScope}; these edges over-approximate`);
  }
  return result;
}

/**
 * limitation에 싣는 manifest 경로 목록이다. 앞의 10개만 JSON 배열로 싣고 나머지는 개수로 센다.
 *
 * @param paths 프로젝트 기준 manifest 경로(정렬됨)
 * @returns 목록 문자열
 */
function listedManifests(paths: readonly string[]): string {
  const shown = paths.slice(0, 10);
  const omitted = paths.length > shown.length ? `; omitted: ${paths.length - shown.length}` : '';
  return `${JSON.stringify(shown)}${omitted}`;
}

/**
 * 입력·설정 limitation이다.
 *
 * @param counts 계수
 * @returns limitation 목록
 */
function inputLimitations(counts: GraphCounts): string[] {
  const { config, inputs, parseErrorFiles, unreadableSources, cronConfigUnreadable, routeFactLimit } = counts;
  const result: string[] = [];
  result.push(...configParseGaps(config, 'calls').map((gap) => `graph-config: ${gap}`));
  result.push(...configRootGaps(config, 'calls').map((gap) => gap.startsWith('pnp-dependencies:') ? gap : `graph-config: ${gap}`));
  if ((config.oversizedCompilerInputs ?? 0) > 0) {
    result.push(`oversized-compiler-inputs: ${config.oversizedCompilerInputs} source, declaration, or package input(s) exceeded 4 MiB; type resolution and calls may be incomplete`);
  }
  if (parseErrorFiles.length > 0) {
    result.push(`parse-errors: ${parseErrorFiles.length} source file(s) have syntax errors; their calls may be incomplete`
      + parseErrorFileSuffix(parseErrorFiles));
  }
  result.push(...deepInputLimitations(counts));
  if (inputs.oversized > 0) result.push(`oversized-sources: ${inputs.oversized} file(s) larger than 4 MiB were skipped`);
  if (inputs.walk.unreadableDirectories > 0) result.push(`unreadable-sources: ${inputs.walk.unreadableDirectories} directory entr(ies) could not be read and were skipped`);
  if (unreadableSources > 0) result.push(`unreadable-sources: ${unreadableSources} source file(s) could not be read by the compiler and were skipped`);
  if (inputs.walk.skippedSymlinks > 0) result.push(`skipped-symlinks: ${inputs.walk.skippedSymlinks} symbolic link(s) were not followed`);
  if (inputs.walk.unsafeNames > 0) {
    result.push(`unsafe-names: ${inputs.walk.unsafeNames} file or directory name(s) contain characters the exchange format forbids and were skipped`);
  }
  if (inputs.walk.truncated) result.push('scan-truncated: the project tree exceeded the directory entry limit; later files were not scanned');
  if (cronConfigUnreadable) result.push('entry-points: vercel.json could not be read as JSON within 1 MiB; scheduled entries are unknown');
  if (routeFactLimit === 'facts') result.push('entry-points: the project produces more route-decl facts than the routes limit; route handlers are not marked');
  if (routeFactLimit === 'flattened-routes') {
    result.push("entry-points: the project's routers expand to more route registrations than the flattening limit when routers mounted at "
      + 'several paths are flattened; route handlers are not marked');
  }
  if (routeFactLimit === 'mounted-layers') {
    result.push("entry-points: the project's routers expand to more mounted layers (routes, mounts and middleware) than the flattening limit when "
      + 'routers mounted at several paths are flattened; route handlers are not marked');
  }
  // 확정하지 못한 등록의 핸들러를 진입점으로 올리지 않는 대신, 표식이 없는 것이 진입점이 아니라는 뜻이 아님을 알린다.
  result.push(...counts.withheldRegistrations.map((cause) => `entry-points: some HTTP handlers may lack the route-handler mark: ${cause}`));
  return result;
}

/**
 * 구문 깊이 상한으로 Program에서 뺀 입력의 limitation이다. 소스는 노드가 없고, 소스 밖 입력은 타입 해석을 막는다.
 *
 * @param counts 계수
 * @returns limitation 목록
 */
function deepInputLimitations({ deeplyNestedFiles, deeplyNestedInputs }: GraphCounts): string[] {
  const result: string[] = [];
  if (deeplyNestedFiles.length > 0) {
    result.push(`parse-errors: ${deeplyNestedFiles.length} source file(s) ${SYNTAX_DEPTH_CAUSE} and were not analyzed; `
      + 'they have no nodes and calls into them stay unlinked' + parseErrorFileSuffix(deeplyNestedFiles));
  }
  if (deeplyNestedInputs > 0) {
    result.push(`parse-errors: ${deeplyNestedInputs} declaration, package, or config-selected input(s) ${SYNTAX_DEPTH_CAUSE} `
      + 'and were not loaded; type resolution and calls may be incomplete');
  }
  return result;
}

/** 안전한 프로젝트 상대 parse-error 파일만 10개 싣고 나머지를 정확히 센다. */
function parseErrorFileSuffix(paths: readonly string[]): string {
  const safe = [...new Set(paths)].filter(isSafeDiagnosticPath).sort(compareStrings);
  const shown = safe.slice(0, MAX_PARSE_ERROR_FILES);
  return `; files: ${JSON.stringify(shown)}; omitted: ${new Set(paths).size - shown.length}`;
}

/** limitation에 그대로 실어도 source/절대 경로/control 문자가 새지 않는 경로인지 본다. */
function isSafeDiagnosticPath(path: string): boolean {
  return isSafeIdentifier(path) && !isAbsolute(path) && !/^[A-Za-z]:/u.test(path)
    && path.split(/[\\/]/u).every((part) => part.length > 0 && part !== '.' && part !== '..');
}

/**
 * 진입점 limitation이다.
 *
 * @param nodes 출력 노드
 * @param counts 계수
 * @returns limitation 목록
 */
function entryLimitations(nodes: readonly GraphNode[], { unmatchedCrons }: GraphCounts): string[] {
  const result = nonHttpEntryLimitations(nodes);
  if (unmatchedCrons > 0) result.push(`entry-points: ${unmatchedCrons} vercel.json cron path(s) match no GET route handler`);
  return result;
}

/**
 * 노드 목록 중 HTTP route 핸들러가 아닌 진입점을 종류별로 센 limitation이다(reach·impact 문서도 쓴다).
 *
 * @param nodes 노드 목록
 * @returns limitation 목록(0 또는 1개)
 */
export function nonHttpEntryLimitations(nodes: readonly GraphNode[]): string[] {
  const counts = new Map<string, number>();
  for (const node of nodes) {
    const entries = node.entries ?? [];
    if (entries.length === 0 || entries.includes('route-handler')) continue;
    for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1);
  }
  if (counts.size === 0) return [];
  const total = nodes.filter((node) => (node.entries ?? []).length > 0 && !node.entries!.includes('route-handler')).length;
  const breakdown = [...counts].sort(([left], [right]) => compareStrings(left, right)).map(([entry, count]) => `${entry}: ${count}`);
  return [`non-http-entries: ${total} symbol(s) are entry points without a route-decl fact (${breakdown.join(', ')}); isthmus cannot reach them through the http join`];
}
