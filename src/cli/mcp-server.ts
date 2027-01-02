/**
 * `tsograph mcp` — 9개 그래프 도구 공통 MCP 규격(v1) stdio 서버.
 *
 * stdio 위에서 newline-delimited JSON-RPC 2.0을 말한다. 각 도구는 기존 CLI
 * 실행 경로(`runCli`)를 그대로 호출하는 읽기 전용 트랜스포트이며, 성공 응답은
 * `content[0].text`와 `structuredContent`를 함께 반환한다.
 */

import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Readable, Writable } from 'node:stream';

import { DISPATCH_MODES } from '../graph/graph-model.ts';
import type { CliEnvironment } from './run-cli.ts';
import { mcpUsage, runCli } from './run-cli.ts';

export { mcpUsage };

/** 공통 MCP 규격 v1 지원 프로토콜 버전 목록이다. */
export const SUPPORTED_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

/** JSON-RPC 한 줄 최대 크기(LF 제외 원시 UTF-8 1 MiB)다. */
export const MAX_MCP_LINE_BYTES = 1024 * 1024;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

/** MCP 서버 시작 옵션이다. */
export interface McpServerConfig {
  readonly mode: 'harvest' | 'snapshot';
  readonly project?: string;
  readonly graphFile?: string;
}

interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties: false;
  };
}

const DISPATCH_PROPERTY = {
  type: 'string',
  enum: [...DISPATCH_MODES],
  description: 'Edge evidence scope: direct, bound (default), or candidates.',
} as const;

const TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: 'summary',
    description: 'Summarize the configured project or saved graph snapshot (node/edge counts, revision, limitations).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'query',
    description: 'Find symbols reachable from a target symbol ID (forward dependencies via tsograph reach).',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string', minLength: 1, description: 'Graph symbol ID to inspect.' },
        depth: { type: 'integer', minimum: 1, maximum: 128, description: 'Maximum traversal depth.' },
        limit: { type: 'integer', minimum: 1, maximum: 100_000, description: 'Maximum reached symbols.' },
        dispatch: DISPATCH_PROPERTY,
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'impact',
    description: 'Find symbols that reach the given symbol IDs (reverse dependents via tsograph impact).',
    inputSchema: {
      type: 'object',
      properties: {
        symbols: {
          type: 'array',
          items: { type: 'string', minLength: 1 },
          minItems: 1,
          description: 'Graph symbol IDs to compute reverse impact for.',
        },
        depth: { type: 'integer', minimum: 1, maximum: 128, description: 'Maximum traversal depth.' },
        limit: { type: 'integer', minimum: 1, maximum: 100_000, description: 'Maximum reached symbols.' },
        dispatch: DISPATCH_PROPERTY,
      },
      required: ['symbols'],
      additionalProperties: false,
    },
  },
  {
    name: 'change_impact',
    description: 'Compare Git base/head or working-tree changes in live --project mode (tsograph change-impact).',
    inputSchema: {
      type: 'object',
      properties: {
        base: { type: 'string', minLength: 1, description: 'Git base revision.' },
        head: { type: 'string', minLength: 1, description: 'Optional Git head revision (omit for working tree).' },
        depth: { type: 'integer', minimum: 1, maximum: 128, description: 'Maximum traversal depth.' },
        limit: { type: 'integer', minimum: 1, maximum: 100_000, description: 'Maximum reached symbols.' },
        dispatch: DISPATCH_PROPERTY,
      },
      required: ['base'],
      additionalProperties: false,
    },
  },
  {
    name: 'routes',
    description: 'Extract HTTP server route-decl or client route-call facts in live --project mode.',
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', enum: ['server', 'client'], description: 'Declaration side (server) or client side.' },
        service: { type: 'string', minLength: 1, description: 'Optional service identifier.' },
      },
      required: ['role'],
      additionalProperties: false,
    },
  },
  {
    name: 'schema',
    description: 'Extract persistence relation-use facts (Prisma/ORM/SQL) in live --project mode.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
];

/** `tsograph mcp` CLI 인자를 파싱한다. */
export function parseMcpArguments(
  args: readonly string[],
  cwd: string = process.cwd(),
): { readonly kind: 'help' } | { readonly kind: 'error'; readonly message: string } | { readonly kind: 'ok'; readonly config: McpServerConfig } {
  let project: string | undefined;
  let graphFile: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i]!;
    if (token === '--help' || token === '-h') {
      return { kind: 'help' };
    }
    if (token === '--project' || token === '--dir') {
      if (project !== undefined) return { kind: 'error', message: `duplicate ${token} option.\n${mcpUsage}` };
      const value = args[++i];
      if (!value || value.startsWith('-')) return { kind: 'error', message: `${token} requires a directory path.\n${mcpUsage}` };
      project = resolve(cwd, value);
      continue;
    }
    if (token === '--graph-file' || token === '--graph') {
      if (graphFile !== undefined) return { kind: 'error', message: `duplicate ${token} option.\n${mcpUsage}` };
      const value = args[++i];
      if (!value || value.startsWith('-')) return { kind: 'error', message: `${token} requires a file path.\n${mcpUsage}` };
      graphFile = resolve(cwd, value);
      continue;
    }
    return { kind: 'error', message: `tsograph mcp: unknown option "${token}".\n${mcpUsage}` };
  }

  if (project !== undefined && graphFile !== undefined) {
    return { kind: 'error', message: `tsograph mcp: specify either --project or --graph-file, not both.\n${mcpUsage}` };
  }
  if (graphFile !== undefined) {
    return { kind: 'ok', config: { mode: 'snapshot', graphFile } };
  }
  return { kind: 'ok', config: { mode: 'harvest', project: project ?? resolve(cwd) } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function jsonRpcResult(id: unknown, result: unknown): string {
  return `${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`;
}

function jsonRpcError(id: unknown, code: number, message: string): string {
  return `${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`;
}

function toolError(message: string): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: message }],
    isError: true,
  };
}

function toolSuccess(envelope: Record<string, unknown>): Record<string, unknown> {
  return {
    content: [{ type: 'text', text: JSON.stringify(envelope) }],
    structuredContent: envelope,
    isError: false,
  };
}

function validateNoFlagPrefix(name: string, value: string): string | undefined {
  if (value.startsWith('-')) {
    return `${name} must not start with "-"`;
  }
  return undefined;
}

function readOptionalInt(
  args: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
): { readonly ok: true; readonly value?: number } | { readonly ok: false; readonly message: string } {
  if (args[key] === undefined) return { ok: true };
  const raw = args[key];
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    return { ok: false, message: `${key} must be an integer in ${min}..${max}` };
  }
  return { ok: true, value: raw };
}

function readOptionalDispatch(
  args: Record<string, unknown>,
): { readonly ok: true; readonly value?: string } | { readonly ok: false; readonly message: string } {
  if (args.dispatch === undefined) return { ok: true };
  if (typeof args.dispatch !== 'string' || !(DISPATCH_MODES as readonly string[]).includes(args.dispatch)) {
    return { ok: false, message: `dispatch must be one of: ${DISPATCH_MODES.join(', ')}` };
  }
  return { ok: true, value: args.dispatch };
}

function checkAllowedKeys(args: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(args)) {
    if (!allowedSet.has(key)) return `unknown argument "${key}"`;
  }
  return undefined;
}

/** 단일 JSON-RPC 요청 객체를 처리하고 응답 문자열(알림이면 null)을 돌려준다. */
export async function handleMcpMessage(
  rawText: string,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<string | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return jsonRpcError(null, PARSE_ERROR, 'Parse error: invalid JSON');
  }

  if (Array.isArray(parsed)) {
    return jsonRpcError(null, INVALID_REQUEST, 'Batch requests are not supported');
  }
  if (!isRecord(parsed) || parsed.jsonrpc !== '2.0' || typeof parsed.method !== 'string') {
    const id = isRecord(parsed) && 'id' in parsed ? parsed.id : null;
    return jsonRpcError(id, INVALID_REQUEST, 'Invalid JSON-RPC 2.0 request');
  }

  // 알림에는 응답하지 않는다.
  if (parsed.method.startsWith('notifications/') || !('id' in parsed)) {
    return null;
  }

  const id = parsed.id;
  switch (parsed.method) {
    case 'initialize':
      return handleInitialize(id, parsed.params, environment.toolVersion);
    case 'ping':
      return jsonRpcResult(id, {});
    case 'tools/list':
      return jsonRpcResult(id, { tools: TOOL_DEFINITIONS });
    case 'tools/call':
      return jsonRpcResult(id, await handleToolCall(parsed.params, config, environment));
    default:
      return jsonRpcError(id, METHOD_NOT_FOUND, `Method not found: ${parsed.method}`);
  }
}

function handleInitialize(id: unknown, params: unknown, toolVersion: string): string {
  if (!isRecord(params)) {
    return jsonRpcError(id, INVALID_PARAMS, 'initialize params must be an object');
  }
  const requested = params.protocolVersion;
  if (typeof requested !== 'string' || requested.length === 0) {
    return jsonRpcError(id, INVALID_PARAMS, 'initialize.params.protocolVersion must be a non-empty string');
  }
  if (params.capabilities !== undefined && !isRecord(params.capabilities)) {
    return jsonRpcError(id, INVALID_PARAMS, 'initialize.params.capabilities must be an object');
  }
  if (params.clientInfo !== undefined && !isRecord(params.clientInfo)) {
    return jsonRpcError(id, INVALID_PARAMS, 'initialize.params.clientInfo must be an object');
  }

  const negotiated = (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)
    ? requested
    : SUPPORTED_PROTOCOL_VERSIONS[0];

  return jsonRpcResult(id, {
    protocolVersion: negotiated,
    capabilities: { tools: { listChanged: false } },
    serverInfo: { name: 'tsograph', version: toolVersion },
  });
}

async function handleToolCall(
  params: unknown,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  if (!isRecord(params) || typeof params.name !== 'string' || params.name.length === 0) {
    return toolError('tools/call requires a non-empty tool name');
  }
  const args = params.arguments === undefined ? {} : params.arguments;
  if (!isRecord(args)) {
    return toolError('tools/call arguments must be an object');
  }

  switch (params.name) {
    case 'summary':
      return runSummaryTool(args, config, environment);
    case 'query':
      return runTraversalTool('reach', args, config, environment);
    case 'impact':
      return runTraversalTool('impact', args, config, environment);
    case 'change_impact':
      return runChangeImpactTool(args, config, environment);
    case 'routes':
      return runRoutesTool(args, config, environment);
    case 'schema':
      return runSchemaTool(args, config, environment);
    default:
      return toolError(`Unknown tool "${params.name}"; call tools/list for supported tools.`);
  }
}

async function runSummaryTool(
  args: Record<string, unknown>,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  const keyError = checkAllowedKeys(args, []);
  if (keyError) return toolError(keyError);

  if (config.mode === 'snapshot' && config.graphFile) {
    let raw: string;
    try {
      const stat = statSync(config.graphFile);
      if (!stat.isFile()) return toolError('configured --graph-file is not a regular file');
      raw = readFileSync(config.graphFile, 'utf8');
    } catch {
      return toolError('failed to read configured --graph-file');
    }
    try {
      const doc = JSON.parse(raw) as Record<string, unknown>;
      const nodes = Array.isArray(doc.nodes) ? doc.nodes.length : undefined;
      const edges = Array.isArray(doc.edges) ? doc.edges.length : undefined;
      return toolSuccess({
        tool: 'tsograph',
        version: environment.toolVersion,
        status: 'ok',
        mode: 'snapshot',
        graphRevision: typeof doc.graphRevision === 'string' ? doc.graphRevision : null,
        nodeCount: nodes ?? null,
        edgeCount: edges ?? null,
        truncated: false,
        limitations: Array.isArray(doc.limitations) ? doc.limitations : [],
      });
    } catch {
      return toolError('configured --graph-file is not valid JSON');
    }
  }

  let captured = '';
  const result = await runCli(['graph', '--project', config.project!, '--format', 'json'], {
    ...environment,
    graphOutput: async (chunk: string) => {
      captured += chunk;
    },
  });
  const stdout = captured || result.standardOutput;
  if (result.exitCode !== 0 || !stdout.startsWith('{')) {
    return toolError(result.standardError.trim() || `graph summary failed (exit ${result.exitCode})`);
  }
  const doc = JSON.parse(stdout) as Record<string, unknown>;
  const nodes = Array.isArray(doc.nodes) ? doc.nodes.length : 0;
  const edges = Array.isArray(doc.edges) ? doc.edges.length : 0;
  return toolSuccess({
    tool: 'tsograph',
    version: environment.toolVersion,
    status: 'ok',
    mode: 'harvest',
    graphRevision: typeof doc.graphRevision === 'string' ? doc.graphRevision : null,
    nodeCount: nodes,
    edgeCount: edges,
    truncated: false,
    limitations: Array.isArray(doc.limitations) ? doc.limitations : [],
  });
}

async function runTraversalTool(
  command: 'reach' | 'impact',
  args: Record<string, unknown>,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  const allowed = command === 'reach' ? ['target', 'depth', 'limit', 'dispatch'] : ['symbols', 'depth', 'limit', 'dispatch'];
  const keyError = checkAllowedKeys(args, allowed);
  if (keyError) return toolError(keyError);

  let ids: string[];
  if (command === 'reach') {
    if (typeof args.target !== 'string' || args.target.length === 0) {
      return toolError('target must be a non-empty string');
    }
    ids = [args.target];
  } else {
    if (!Array.isArray(args.symbols) || args.symbols.length === 0 || !args.symbols.every((s) => typeof s === 'string' && s.length > 0)) {
      return toolError('symbols must be a non-empty array of strings');
    }
    ids = args.symbols as string[];
  }

  const depth = readOptionalInt(args, 'depth', 1, 128);
  if (!depth.ok) return toolError(depth.message);
  const limit = readOptionalInt(args, 'limit', 1, 100_000);
  if (!limit.ok) return toolError(limit.message);
  const dispatch = readOptionalDispatch(args);
  if (!dispatch.ok) return toolError(dispatch.message);

  const argv: string[] = [command, '--format', 'json'];
  if (config.mode === 'snapshot' && config.graphFile) {
    argv.push('--graph-file', config.graphFile);
  } else {
    argv.push('--project', config.project!);
  }
  if (depth.value !== undefined) argv.push('--max-depth', String(depth.value));
  if (limit.value !== undefined) argv.push('--max-reached', String(limit.value));
  if (dispatch.value !== undefined) argv.push('--dispatch', dispatch.value);
  argv.push('--', ...ids);

  const result = await runCli(argv, environment);
  return wrapCliJsonResult(result, config.mode, environment.toolVersion);
}

async function runChangeImpactTool(
  args: Record<string, unknown>,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  const keyError = checkAllowedKeys(args, ['base', 'head', 'depth', 'limit', 'dispatch']);
  if (keyError) return toolError(keyError);
  if (config.mode !== 'harvest' || !config.project) {
    return toolError('change_impact requires live --project mode (not --graph-file)');
  }
  if (typeof args.base !== 'string' || args.base.length === 0) {
    return toolError('base must be a non-empty string');
  }
  const baseFlagErr = validateNoFlagPrefix('base', args.base);
  if (baseFlagErr) return toolError(baseFlagErr);
  if (args.head !== undefined) {
    if (typeof args.head !== 'string' || args.head.length === 0) {
      return toolError('head must be a non-empty string when provided');
    }
    const headFlagErr = validateNoFlagPrefix('head', args.head);
    if (headFlagErr) return toolError(headFlagErr);
  }

  const depth = readOptionalInt(args, 'depth', 1, 128);
  if (!depth.ok) return toolError(depth.message);
  const limit = readOptionalInt(args, 'limit', 1, 100_000);
  if (!limit.ok) return toolError(limit.message);
  const dispatch = readOptionalDispatch(args);
  if (!dispatch.ok) return toolError(dispatch.message);

  const argv: string[] = ['change-impact', '--project', config.project, '--base', args.base];
  if (typeof args.head === 'string') argv.push('--head', args.head);
  if (depth.value !== undefined) argv.push('--max-depth', String(depth.value));
  if (limit.value !== undefined) argv.push('--max-reached', String(limit.value));
  if (dispatch.value !== undefined) argv.push('--dispatch', dispatch.value);

  const result = await runCli(argv, environment);
  return wrapCliJsonResult(result, config.mode, environment.toolVersion);
}

async function runRoutesTool(
  args: Record<string, unknown>,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  const keyError = checkAllowedKeys(args, ['role', 'service']);
  if (keyError) return toolError(keyError);
  if (config.mode !== 'harvest' || !config.project) {
    return toolError('routes requires live --project mode (not --graph-file)');
  }
  if (args.role !== 'server' && args.role !== 'client') {
    return toolError('role must be "server" or "client"');
  }
  const argv: string[] = ['routes', '--role', args.role, '--project', config.project, '--format', 'json'];
  if (args.service !== undefined) {
    if (typeof args.service !== 'string' || args.service.length === 0) {
      return toolError('service must be a non-empty string when provided');
    }
    const flagErr = validateNoFlagPrefix('service', args.service);
    if (flagErr) return toolError(flagErr);
    argv.push('--service', args.service);
  }
  const result = await runCli(argv, environment);
  return wrapCliJsonResult(result, config.mode, environment.toolVersion);
}

async function runSchemaTool(
  args: Record<string, unknown>,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<Record<string, unknown>> {
  const keyError = checkAllowedKeys(args, []);
  if (keyError) return toolError(keyError);
  if (config.mode !== 'harvest' || !config.project) {
    return toolError('schema requires live --project mode (not --graph-file)');
  }
  const result = await runCli(['schema', '--project', config.project, '--format', 'json'], environment);
  return wrapCliJsonResult(result, config.mode, environment.toolVersion);
}

function wrapCliJsonResult(
  result: { readonly standardOutput: string; readonly standardError: string; readonly exitCode: number },
  mode: 'harvest' | 'snapshot',
  toolVersion: string,
): Record<string, unknown> {
  // stdout에 JSON 문서가 있으면 notFound(64) 포함 정상 분석 보고서다.
  if (result.standardOutput.startsWith('{')) {
    try {
      const data = JSON.parse(result.standardOutput) as Record<string, unknown>;
      const truncated = Boolean(data.truncated ?? (isRecord(data.summary) ? data.summary.truncated : false));
      const limitations = Array.isArray(data.limitations) ? data.limitations : [];
      const status = result.exitCode === 64 ? 'not_found' : 'ok';
      return toolSuccess({
        tool: 'tsograph',
        version: toolVersion,
        status,
        mode,
        truncated,
        limitations,
        data,
      });
    } catch {
      return toolError('internal error: CLI produced invalid JSON');
    }
  }
  return toolError(result.standardError.trim() || `tsograph failed with exit code ${result.exitCode}`);
}

/**
 * stdio 스트림 위에서 MCP 세션을 EOF까지 실행한다.
 */
export async function runMcpStdio(
  input: Readable,
  output: Writable,
  config: McpServerConfig,
  environment: CliEnvironment,
): Promise<number> {
  const write = (chunk: string): Promise<void> =>
    new Promise((resolveWrite, rejectWrite) => {
      output.write(chunk, (error) => {
        if (error) rejectWrite(error);
        else resolveWrite();
      });
    });

  let buffered = Buffer.alloc(0);
  let discardingOversize = false;

  const processLine = async (rawBytes: Buffer): Promise<void> => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text: string;
    try {
      text = decoder.decode(rawBytes).replace(/\r$/, '');
    } catch {
      await write(jsonRpcError(null, PARSE_ERROR, 'Parse error: invalid UTF-8'));
      return;
    }
    if (text.length === 0) return;
    const response = await handleMcpMessage(text, config, environment);
    if (response !== null) {
      await write(response);
    }
  };

  for await (const rawChunk of input) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as string, 'utf8');
    let offset = 0;
    while (offset < chunk.length) {
      const nl = chunk.indexOf(0x0a, offset);
      if (discardingOversize) {
        if (nl === -1) break;
        discardingOversize = false;
        offset = nl + 1;
        await write(jsonRpcError(null, PARSE_ERROR, `Frame exceeds ${MAX_MCP_LINE_BYTES} byte limit`));
        continue;
      }
      if (nl === -1) {
        const tail = chunk.subarray(offset);
        if (buffered.length + tail.length > MAX_MCP_LINE_BYTES) {
          buffered = Buffer.alloc(0);
          discardingOversize = true;
        } else {
          buffered = Buffer.concat([buffered, tail]);
        }
        break;
      }
      const part = chunk.subarray(offset, nl);
      offset = nl + 1;
      if (buffered.length + part.length > MAX_MCP_LINE_BYTES) {
        buffered = Buffer.alloc(0);
        await write(jsonRpcError(null, PARSE_ERROR, `Frame exceeds ${MAX_MCP_LINE_BYTES} byte limit`));
        continue;
      }
      const lineBytes = buffered.length > 0 ? Buffer.concat([buffered, part]) : part;
      buffered = Buffer.alloc(0);
      await processLine(lineBytes);
    }
  }

  if (discardingOversize) {
    await write(jsonRpcError(null, PARSE_ERROR, `Frame exceeds ${MAX_MCP_LINE_BYTES} byte limit`));
  } else if (buffered.length > 0) {
    await processLine(buffered);
  }
  return 0;
}
