/** 기존 심볼 기반 impact와 구별되는 실제 Git 변경 명령이다. */
import { CaptureError } from '../change/capture.ts';
import { analyzeChange } from '../change/impact.ts';
import { FrozenInputError } from '../graph/frozen-inputs.ts';
import { DISPATCH_MODES, type DispatchMode } from '../graph/graph-model.ts';
import { encodeSortedJsonWithinLimit } from '../exchange/sorted-json.ts';
import { inputFailure, success, usageFailure, type CommandResult } from './command-result.ts';
import { parseArguments } from './parse-arguments.ts';
import type { CliEnvironment } from './run-cli.ts';

/** 독립 캡처와 정적 결과의 범위를 설명한다. */
export const changeUsage = `Usage: tsograph change-impact --project <repository-root> --base <commit> [--head <commit>] [--max-depth <1-128>] [--max-reached <1-100000>] [--dispatch direct|bound|candidates]

Compare frozen Git base/head sources, or base against tracked and nonignored untracked working-tree
files when --head is omitted. Analyze before/after independently; preserve deleted callers and
content digests. Seeds cover whole changed files. Output is review evidence and always incomplete,
never a safety verdict or permission to skip tests. Existing impact <id> remains one-snapshot traversal.
Optional --respect-gitignore selects entries using each captured project-local .gitignore.
Git >=2.45, locally available objects and UTF-8 file path names are required. No target code or package install is run.
Exit codes: 0 report produced, 2 input/capture/output failure, 64 usage error.
`;

/** bounded 양의 정수 옵션을 읽는다. */
function bounded(value: string | undefined, maximum: number): number | undefined {
  if (value === undefined) return maximum;
  return /^[1-9]\d{0,5}$/u.test(value) && Number(value) <= maximum ? Number(value) : undefined;
}

/** 인자를 검증하고 변경 보고서를 출력한다. */
export async function runChangeCommand(args: readonly string[], environment: CliEnvironment): Promise<CommandResult> {
  const parsed = parseArguments(args, ['--project', '--base', '--head', '--max-depth', '--max-reached', '--dispatch'], ['--help']);
  if (parsed?.booleanFlags.has('--help')) return success(changeUsage);
  const project = parsed?.valueFlags.get('--project'), base = parsed?.valueFlags.get('--base');
  const maxDepth = bounded(parsed?.valueFlags.get('--max-depth'), 128), maxReached = bounded(parsed?.valueFlags.get('--max-reached'), 100_000);
  const dispatch = parsed?.valueFlags.get('--dispatch') ?? 'bound';
  if (parsed === undefined || parsed.positionals.length > 0 || project === undefined || base === undefined || maxDepth === undefined || maxReached === undefined || !(DISPATCH_MODES as readonly string[]).includes(dispatch)) return usageFailure(changeUsage);
  try {
    const head = parsed.valueFlags.get('--head');
    const report = await analyzeChange({ project, base, ...(head === undefined ? {} : { head }), maxDepth, maxReached, dispatch: dispatch as DispatchMode, toolVersion: environment.toolVersion, generatedAt: environment.now() });
    const encoded = encodeSortedJsonWithinLimit(report, 16 * 1024 * 1024);
    return encoded === undefined ? inputFailure('change report exceeds output budget; lower --max-reached') : success(encoded);
  } catch (error) { return captureFailure(error); }
}

/**
 * 캡처·분석 실패를 원인이 드러나는 입력 실패로 바꾼다.
 *
 * `CaptureError`와 `FrozenInputError`의 문구는 경로 원문과 git stderr를 담지 않는 고정 문장이라 그대로 낸다. 모든
 * 실패를 한 문장으로 뭉치면 사용자가 고칠 대상(예산·리비전·저장소 루트·실행 파일)을 알 수 없다. 그 밖의 예외는
 * 도구 결함일 수 있으므로 입력 실패로 숨기지 않고 다시 던져 내부 오류 경로(`runCliSafely`)로 보낸다.
 *
 * @param error 캡처·분석이 던진 값
 * @returns 종료 코드 2 결과
 */
function captureFailure(error: unknown): CommandResult {
  if (error instanceof CaptureError) {
    return inputFailure(`change capture failed: ${error.message}; check Git 2.45+, local revisions, repository root, UTF-8 paths, stable sources and capture budgets`);
  }
  if (error instanceof FrozenInputError) return inputFailure(`change analysis failed: ${error.message}`);
  throw error;
}
