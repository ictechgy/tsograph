/**
 * 하위 명령 분배기다.
 *
 * argv를 명령별 구현으로 넘기고, 도움말·버전·모르는 명령을 처리한다. 파일
 * 시스템과 시계는 주입받아 프로세스 없이 테스트할 수 있게 한다.
 */

import {
  type CommandResult,
  inputFailure,
  success,
  usageFailure,
} from './command-result.ts';
import type { CommandFileSystem } from './file-system.ts';
import type { GraphOutputSink } from '../graph/graph-output.ts';
import { encodeSortedJsonWithinLimit } from '../exchange/sorted-json.ts';
import { GitignoreInputError, gitignoreSelectionLimitation, withGitignoreSelection } from '../scan/gitignore.ts';
import { graphUsage, impactUsage, reachUsage, runGraphCommand, runImpactCommand, runReachCommand } from './graph-command.ts';
import { navigationUsage, runNavigationCommand } from './navigation-command.ts';
import { changeUsage, runChangeCommand } from './change-command.ts';
import { openApiUsage, runOpenApiCommand } from './openapi-command.ts';
import { routesUsage, runRoutesCommand } from './routes-command.ts';
import { runSchemaCommand, schemaUsage } from './schema-command.ts';

/** 분배기가 명령 구현에 넘기는 실행 환경이다. */
export interface CliEnvironment {
  /** 출력 문서의 `tool.version`과 `--version`에 쓰는 도구 버전이다. */
  readonly toolVersion: string;
  /** 명령이 쓰는 파일 시스템이다. */
  readonly fileSystem: CommandFileSystem;
  /** 문서 추출 시각(`generatedAt`)을 정하는 시계다. */
  readonly now: () => Date;
  /** graph 명령만 사용하는 선택적 스트리밍 출력 경계다. */
  readonly graphOutput?: GraphOutputSink;
}

/** `tsograph mcp` 도움말이다. */
export const mcpUsage = `Usage: tsograph mcp [--project <root> | --graph-file <path>]

Serve tsograph analysis tools over MCP stdio (newline-delimited JSON-RPC 2.0, v1 standard).
Defaults to --project . when neither --project nor --graph-file is given.

Options:
  --project <root>      Project root to analyze on demand (live harvest mode)
  --graph-file <path>   Pre-built tsograph-graph snapshot to query (snapshot mode)
  --help                Show this help

Exit codes: 0 clean EOF shutdown, 64 usage error.
`;

/** 명령 이름 → 사용법이다. */
const commandUsages: ReadonlyMap<string, string> = new Map([
  ['openapi', openApiUsage],
  ['routes', routesUsage],
  ['schema', schemaUsage],
  ['graph', graphUsage],
  ['navigation', navigationUsage],
  ['reach', reachUsage],
  ['impact', impactUsage],
  ['change-impact', changeUsage],
  ['mcp', mcpUsage],
]);

/** 최상위 도움말이다. 명령이 늘면 여기에 한 줄씩 추가한다. */
export const rootHelp = `Usage: tsograph <command> [options]

Commands:
  openapi      Convert an OpenAPI 2.0/3.0/3.1 spec into isthmus route-contract facts
  routes       Extract server route-decl or web/React Native client route-call facts
  schema       Extract Prisma, ORM (Drizzle/TypeORM/Sequelize), query-builder, and SQL relation-use facts
  graph        Build the TypeScript/JavaScript call graph snapshot
  navigation   Extract configured screen URL mappings with project graph identities
  reach        Symbols reachable from ids (isthmus language-traversal, dependencies)
  impact       Symbols that reach ids (isthmus language-traversal, dependents)
  change-impact Compare Git base/head or working-tree changes with isolated before/after paths
  mcp          Serve tsograph analysis tools over MCP stdio (v1 standard)
  help         Show command help

Options:
  --help       Show this help
  --version    Print the tsograph version
  --respect-gitignore  Select live project entries with project-local .gitignore rules
                       (graph/reach/impact/routes/schema/navigation/change-impact)
`;

/**
 * argv(노드 실행 파일과 스크립트 경로를 뗀 인자)를 실행한다.
 *
 * @param arguments_ 사용자가 준 인자 목록
 * @param environment 도구 버전·파일 시스템·시계
 * @returns 프로세스 경계에 쓸 결과
 */
/** 선택적 소스 정책은 동시 CLI API 호출에서도 실행별로 격리한다. */
export async function runCli(arguments_: readonly string[], environment: CliEnvironment): Promise<CommandResult> {
  const separator = arguments_.indexOf('--');
  const options = separator < 0 ? arguments_ : arguments_.slice(0, separator);
  const valueOptions = new Set(['--project', '--role', '--service', '--client-model', '--router-model', '--tsconfig', '--workspace',
    '--format', '--generated-at', '--graph-file', '--max-depth', '--max-reached', '--base', '--head', '--dispatch']);
  const positions = options.flatMap((argument, index) => argument === '--respect-gitignore' && !valueOptions.has(options[index - 1] ?? '') ? [index] : []);
  const count = positions.length;
  if (count === 0) return dispatchCli(arguments_, environment);
  const command = arguments_[0];
  if (count !== 1 || !['graph', 'reach', 'impact', 'routes', 'schema', 'navigation', 'change-impact'].includes(command ?? '')
    || options.includes('--graph-file')) return usageFailure('tsograph: --respect-gitignore is a single live-project option; it cannot select entries in saved graphs.\n' + rootHelp);
  const stripped = arguments_.filter((_argument, index) => !positions.includes(index));
  return withGitignoreSelection(async () => {
    try { return describeGitignoreSelection(await dispatchCli(stripped, environment)); }
    catch (error) { if (error instanceof GitignoreInputError) return inputFailure(error.message); throw error; }
  });
}

/** 일반 JSON에 선택 계약을 남긴다. 스트리밍 graph는 생성기가 같은 문장을 미리 싣는다. */
function describeGitignoreSelection(result: CommandResult): CommandResult {
  if (!result.standardOutput.startsWith('{')) return result;
  let document: Record<string, unknown>;
  try { document = JSON.parse(result.standardOutput) as Record<string, unknown>; } catch { return result; }
  if (!Array.isArray(document.limitations)) return result;
  const previous = document.limitations as readonly unknown[];
  const limitations = [...new Set([...previous, gitignoreSelectionLimitation()!])].sort();
  document.limitations = limitations;
  if (Array.isArray(document.limitationScopes)) {
    const scopes = relocateLimitationScopes(document.limitationScopes, previous, limitations);
    if (scopes.length === 0) delete document.limitationScopes; else document.limitationScopes = scopes;
  }
  const text = encodeSortedJsonWithinLimit(document, 16 * 1024 * 1024);
  return text === undefined ? inputFailure('the selected report exceeds its output budget; pass a narrower project.')
    : { ...result, standardOutput: text };
}

/**
 * 문장 목록이 바뀐 뒤 스코프의 `limitationIndex`를 같은 문장의 새 위치로 옮긴다.
 *
 * 스코프는 정렬된 `limitations`의 위치로 문장을 가리킨다. 문장을 더해 다시 정렬하면 위치가 밀리므로, 색인을 그대로
 * 두면 스코프가 다른 문장에 붙고 원래 문장은 전역 한계가 되어 isthmus의 error가 warning으로 낮아진다. 문장을 찾지
 * 못한 스코프는 버린다(그 한계는 문서 전체에 적용되어 거짓 error가 없는 쪽이다).
 *
 * @param scopes 원래 스코프
 * @param previous 원래 문장 목록
 * @param limitations 새 문장 목록
 * @returns 새 위치를 가리키는 스코프(위치 순)
 */
function relocateLimitationScopes(scopes: readonly unknown[], previous: readonly unknown[], limitations: readonly unknown[]): unknown[] {
  const positions = new Map(limitations.map((text, index) => [text, index]));
  return scopes.flatMap((scope) => {
    if (typeof scope !== 'object' || scope === null) return [];
    const index = positions.get(previous[(scope as { limitationIndex?: unknown }).limitationIndex as number]);
    return index === undefined ? [] : [{ ...scope, limitationIndex: index }];
  }).sort((left, right) => left.limitationIndex - right.limitationIndex);
}

async function dispatchCli(
  arguments_: readonly string[],
  environment: CliEnvironment,
): Promise<CommandResult> {
  const [command, ...rest] = arguments_;
  if (command === undefined) return usageFailure(rootHelp);
  if (command === '--help' || command === '-h') return success(rootHelp);
  if (command === '--version') return success(`${environment.toolVersion}\n`);
  if (command === 'help') return runHelp(rest);
  if (command === 'openapi') return runOpenApiCommand(rest, environment);
  if (command === 'routes') return runRoutesCommand(rest, environment);
  if (command === 'schema') return runSchemaCommand(rest, environment);
  if (command === 'graph') return runGraphCommand(rest, environment);
  if (command === 'navigation') return runNavigationCommand(rest, environment);
  if (command === 'reach') return runReachCommand(rest, environment);
  if (command === 'impact') return runImpactCommand(rest, environment);
  if (command === 'change-impact') return runChangeCommand(rest, environment);
  return usageFailure(`tsograph: unknown command; run 'tsograph --help' for the list.\n${rootHelp}`);
}

/**
 * `runCli`를 실행하되, 예상하지 못한 내부 예외도 종료 코드 계약 안의 결과로 바꾼다.
 *
 * 명령 구현은 알려진 실패를 모두 코드 2·64로 돌려준다. 그래도 남은 예외(버그, 런타임 한계)가
 * 프로세스를 스택 트레이스와 계약 밖 종료 코드로 끝내지 않게 한다. 메시지에는 예외 내용을
 * 싣지 않는다 — 입력 원문이나 절대 경로가 섞일 수 있기 때문이다.
 *
 * @param arguments_ 사용자가 준 인자 목록
 * @param environment 도구 버전·파일 시스템·시계
 * @returns 프로세스 경계에 쓸 결과
 */
export async function runCliSafely(
  arguments_: readonly string[],
  environment: CliEnvironment,
): Promise<CommandResult> {
  try {
    return await runCli(arguments_, environment);
  } catch (error) {
    const kind = error instanceof Error ? error.name : 'unknown';
    return inputFailure(`internal error (${kind}); please report it with the command you ran.`);
  }
}

/**
 * `tsograph help [command]`을 처리한다.
 *
 * @param rest `help` 뒤의 인자
 * @returns 도움말(성공) 또는 모르는 명령에 대한 사용법 오류
 */
function runHelp(rest: readonly string[]): CommandResult {
  if (rest.length === 0) return success(rootHelp);
  const usage = rest.length === 1 ? commandUsages.get(rest[0]!) : undefined;
  if (usage !== undefined) return success(usage);
  return usageFailure(`tsograph: no help for that command.\n${rootHelp}`);
}
