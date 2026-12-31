import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatAgentTraversal } from './agent-format.ts';
import type { LanguageTraversalDocument } from './traversal-document.ts';

function sampleDocument(reachedCount: number, withMissingRoot = false): LanguageTraversalDocument {
  const reached = Array.from({ length: reachedCount }, (_, idx) => ({
    symbol: {
      usr: `src/caller${idx}.ts#handle${idx}`,
      qualifiedName: `src/caller${idx}.ts#handle${idx}`,
      kind: 'function',
      location: { path: `src/caller${idx}.ts`, line: idx + 10, column: 1 },
    },
    via: 'src/target.ts#targetFn',
    depth: idx < 2 ? 1 : 2,
    roots: [0],
    evidence: 'direct' as const,
  }));

  return {
    format: 'language-traversal',
    version: 1,
    tool: { name: 'tsograph', version: '0.12.1' },
    generatedAt: '2026-12-31T00:00:00.000Z',
    platform: 'js',
    project: '/work/demo',
    graphRevision: 'sha256:abc',
    direction: 'dependents',
    dispatch: 'bound',
    roots: [
      {
        id: 'src/target.ts#targetFn',
        symbol: {
          usr: 'src/target.ts#targetFn',
          qualifiedName: 'src/target.ts#targetFn',
          kind: 'function',
          location: { path: 'src/target.ts', line: 5, column: 1 },
        },
      },
      ...(withMissingRoot ? [{ id: 'src/missing.ts#nope' }] : []),
    ],
    reached,
    truncated: withMissingRoot,
    ...(withMissingRoot ? { truncationReasons: ['root-not-found' as const] } : {}),
    limitations: ['dynamic-calls: 12', 'eval-or-function: 1'],
  };
}

describe('formatAgentTraversal (--format agent)', () => {
  it('renders a compact 1-line-per-caller packet much smaller than JSON', async () => {
    const doc = sampleDocument(3);
    const jsonSize = Buffer.byteLength(JSON.stringify(doc, null, 2), 'utf8');
    const out = await formatAgentTraversal(doc, {
      projectRoot: '/work/demo',
      readSourceLine: async (_root, rel, line) => `export function callFrom_${rel}_${line}() { targetFn(); }`,
    });

    assert.match(out, /^\[IMPACT\] targetFn \(src\/target\.ts:5\) \| reached:3 \| depth:2 \| dispatch:bound/);
    assert.match(out, /d1 src\/caller0\.ts:10 handle0 \[direct\] \| export function callFrom_src\/caller0\.ts_10/);
    assert.match(out, /unknown: 2 repo-wide limitation\(s\) \(see --format json\)/);
    assert.ok(Buffer.byteLength(out, 'utf8') < jsonSize / 3);
  });

  it('caps displayed lines and reports omitted count and missing roots', async () => {
    const doc = sampleDocument(25, true);
    const out = await formatAgentTraversal(doc, { maxLines: 5 });

    assert.match(out, /\.\.\. \+20 more \(re-run with --format json for full list\)/);
    assert.match(out, /not-found: src\/missing\.ts#nope/);
    assert.match(out, /truncated:root-not-found/);
  });
});
