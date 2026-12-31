/**
 * `tsograph reach` / `tsograph impact`의 `--format agent` 압축 텍스트 렌더러다.
 *
 * JSON 계약(`--format json`)과 같은 `LanguageTraversalDocument`를 입력으로 받아,
 * 에이전트 컨텍스트를 아끼도록 1심볼=1줄(위치·이름·근거·선택적 소스 미리보기)로 압축하고
 * 전역 `limitations[]`는 개수 요약 1줄로 접는다.
 */

import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { LanguageTraversalDocument } from './traversal-document.ts';

/** 기본 표시 상한(에이전트 1회 응답을 ~250~350토큰 안으로 유지). */
export const DEFAULT_AGENT_MAX_LINES = 20;

const MAX_SOURCE_PREVIEW_CHARS = 72;

export interface AgentFormatOptions {
  /** 소스 줄 미리보기를 읽을 프로젝트 루트(`--project` 입력 시 제공, `--graph-file`이면 생략). */
  readonly projectRoot?: string;
  /** 출력할 최대 도달 심볼 줄 수. */
  readonly maxLines?: number;
  /** 소스 줄 로더(테스트 주입용). */
  readonly readSourceLine?: (rootDir: string, relativePath: string, line: number) => Promise<string>;
}

/**
 * `LanguageTraversalDocument`를 에이전트용 압축 1줄 패킷으로 렌더링한다.
 */
export async function formatAgentTraversal(
  document: LanguageTraversalDocument,
  options: AgentFormatOptions = {},
): Promise<string> {
  const label = document.direction === 'dependents' ? 'IMPACT' : 'REACH';
  const maxLines = options.maxLines ?? DEFAULT_AGENT_MAX_LINES;
  const readLine = options.readSourceLine ?? defaultReadSourceLine;

  const lines: string[] = [];
  const rootSummaries = document.roots.map((root) => {
    if (root.symbol === undefined) return `${root.id} (not-found)`;
    const loc = root.symbol.location;
    const locPart = loc !== undefined ? ` (${loc.path}:${loc.line})` : '';
    return `${shortSymbolName(root.symbol.qualifiedName)}${locPart}`;
  });
  const rootHead = rootSummaries.length <= 2
    ? rootSummaries.join(', ')
    : `${rootSummaries.slice(0, 2).join(', ')} +${rootSummaries.length - 2}`;

  const maxObservedDepth = document.reached.reduce((max, item) => Math.max(max, item.depth), 0);
  const truncTag = document.truncated ? ` | truncated:${(document.truncationReasons ?? []).join(',')}` : '';
  lines.push(
    `[${label}] ${rootHead} | reached:${document.reached.length} | depth:${maxObservedDepth} | dispatch:${document.dispatch}${truncTag}`,
  );

  const visible = document.reached.slice(0, maxLines);
  for (const item of visible) {
    const loc = item.symbol.location;
    const locStr = loc !== undefined ? `${loc.path}:${loc.line}` : item.symbol.usr;
    const name = shortSymbolName(item.symbol.qualifiedName);
    const preview = options.projectRoot !== undefined && loc !== undefined
      ? await readLine(options.projectRoot, loc.path, loc.line)
      : '';
    const extra = preview.length > 0 ? ` | ${preview}` : '';
    lines.push(`  d${item.depth} ${locStr} ${name} [${item.evidence}]${extra}`);
  }

  if (document.reached.length > maxLines) {
    lines.push(`  ... +${document.reached.length - maxLines} more (re-run with --format json for full list)`);
  }

  const missingRoots = document.roots.filter((r) => r.symbol === undefined).map((r) => r.id);
  if (missingRoots.length > 0) {
    lines.push(`not-found: ${missingRoots.slice(0, 5).join(', ')}${missingRoots.length > 5 ? ` +${missingRoots.length - 5}` : ''}`);
  }

  if (document.limitations.length > 0) {
    lines.push(`unknown: ${document.limitations.length} repo-wide limitation(s) (see --format json)`);
  }

  return `${lines.join('\n')}\n`;
}

function shortSymbolName(qualifiedName: string): string {
  const hashIdx = qualifiedName.lastIndexOf('#');
  return hashIdx >= 0 ? qualifiedName.slice(hashIdx + 1) : qualifiedName;
}

async function defaultReadSourceLine(rootDir: string, relativePath: string, line: number): Promise<string> {
  if (line <= 0 || relativePath.length === 0) return '';
  try {
    const text = await readFile(resolve(rootDir, relativePath), 'utf8');
    const sourceLines = text.split('\n');
    return (sourceLines[line - 1] ?? '').trim().slice(0, MAX_SOURCE_PREVIEW_CHARS);
  } catch {
    return '';
  }
}
