import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';

import { createNodeFileSystem } from './file-system.ts';
import {
  handleMcpMessage,
  MAX_MCP_LINE_BYTES,
  parseMcpArguments,
  runMcpStdio,
  SUPPORTED_PROTOCOL_VERSIONS,
} from './mcp-server.ts';

function makeEnv() {
  return {
    toolVersion: '0.13.0',
    fileSystem: createNodeFileSystem(),
    now: () => new Date('2027-01-02T00:00:00.000Z'),
  };
}

function makeTempTsProject(): string {
  const dir = mkdtempSync(join(tmpdir(), 'tsograph-mcp-test-'));
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', strict: true } }),
  );
  writeFileSync(
    join(dir, 'app.ts'),
    [
      'export function leaf(): number { return 1; }',
      'export function caller(): number { return leaf() + 1; }',
    ].join('\n'),
  );
  return dir;
}

test('parseMcpArguments parses --project, --graph-file, aliases, and rejects conflicts', () => {
  assert.equal(parseMcpArguments(['--help']).kind, 'help');
  const def = parseMcpArguments([], '/tmp/proj');
  assert.equal(def.kind, 'ok');
  if (def.kind === 'ok') {
    assert.equal(def.config.mode, 'harvest');
    assert.equal(def.config.project, '/tmp/proj');
  }
  const snap = parseMcpArguments(['--graph', 'g.json'], '/tmp/proj');
  assert.equal(snap.kind, 'ok');
  if (snap.kind === 'ok') {
    assert.equal(snap.config.mode, 'snapshot');
    assert.equal(snap.config.graphFile, '/tmp/proj/g.json');
  }
  assert.equal(parseMcpArguments(['--project', '.', '--graph-file', 'g.json']).kind, 'error');
  assert.equal(parseMcpArguments(['--unknown']).kind, 'error');
});

test('initialize negotiates all 4 standard versions and rejects invalid params', async () => {
  const env = makeEnv();
  const config = { mode: 'harvest' as const, project: '/tmp' };

  for (const version of SUPPORTED_PROTOCOL_VERSIONS) {
    const raw = await handleMcpMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: version, capabilities: {}, clientInfo: { name: 't', version: '1' } },
      }),
      config,
      env,
    );
    const parsed = JSON.parse(raw!);
    assert.equal(parsed.result.protocolVersion, version);
    assert.equal(parsed.result.serverInfo.name, 'tsograph');
  }

  const fallback = JSON.parse(
    (await handleMcpMessage(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'initialize',
        params: { protocolVersion: '1999-01-01', capabilities: {} },
      }),
      config,
      env,
    ))!,
  );
  assert.equal(fallback.result.protocolVersion, '2025-11-25');

  const invalid = JSON.parse(
    (await handleMcpMessage(
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: 123 } }),
      config,
      env,
    ))!,
  );
  assert.equal(invalid.error.code, -32602);
});

test('tools/call summary, query, impact return dual content + structuredContent on a real project', async () => {
  const project = makeTempTsProject();
  try {
    const env = makeEnv();
    const config = { mode: 'harvest' as const, project };

    const summaryRes = JSON.parse(
      (await handleMcpMessage(
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'summary', arguments: {} } }),
        config,
        env,
      ))!,
    );
    assert.equal(summaryRes.result.isError, false);
    assert.deepEqual(summaryRes.result.structuredContent, JSON.parse(summaryRes.result.content[0].text));
    assert.equal(summaryRes.result.structuredContent.tool, 'tsograph');
    assert.equal(summaryRes.result.structuredContent.mode, 'harvest');
    assert.ok(summaryRes.result.structuredContent.nodeCount >= 2);

    const impactRes = JSON.parse(
      (await handleMcpMessage(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'tools/call',
          params: { name: 'impact', arguments: { symbols: ['ts:app.ts#leaf'] } },
        }),
        config,
        env,
      ))!,
    );
    assert.equal(impactRes.result.isError, false);
    assert.deepEqual(impactRes.result.structuredContent, JSON.parse(impactRes.result.content[0].text));

    const flagGuard = JSON.parse(
      (await handleMcpMessage(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'change_impact', arguments: { base: '--evil' } },
        }),
        config,
        env,
      ))!,
    );
    assert.equal(flagGuard.result.isError, true);
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

test('runMcpStdio handles oversized frame, invalid JSON, notification silence, and EOF exit 0', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks: string[] = [];
  output.setEncoding('utf8');
  output.on('data', (c: string) => chunks.push(c));

  const done = runMcpStdio(input, output, { mode: 'harvest', project: '/tmp' }, makeEnv());
  input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  input.write('{bad\n');
  input.write(`{"jsonrpc":"2.0","id":1,"method":"ping","pad":"${'x'.repeat(MAX_MCP_LINE_BYTES + 32)}"}\n`);
  input.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
  input.end();

  const code = await done;
  assert.equal(code, 0);
  const lines = chunks.join('').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].error.code, -32700);
  assert.equal(lines[1].error.code, -32700);
  assert.equal(lines[2].id, 2);
  assert.deepEqual(lines[2].result, {});
});
