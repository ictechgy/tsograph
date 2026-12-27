/**
 * route-decl 문서 조립의 limitation 병합 검사다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { mergeLimitationEntries } from './route-document.ts';

test('같은 문장의 limitation은 스코프를 합집합으로 묶고, 스코프 없는 항목이 섞일 때만 문서 전체 한계다', () => {
  // 재검토 2차 H12: 예전에는 스코프가 다르면 스코프를 버려 `/a`·`/b`의 한계가 무관한 `/z`까지 덮었다.
  const merged = mergeLimitationEntries([
    { text: 'x: same', range: { templatePrefixes: ['/b'], methods: ['GET'] } },
    { text: 'y: other', range: { templates: ['/only'] } },
    { text: 'x: same', range: { templatePrefixes: ['/a', '/b'], templates: ['/t'], methods: ['POST'] } },
    { text: 'x: same', range: { templateSuffixes: ['/tail'], methods: ['GET'] } },
  ]);
  assert.deepEqual(merged, [
    { text: 'x: same', range: { templates: ['/t'], templatePrefixes: ['/a', '/b'], templateSuffixes: ['/tail'], methods: ['GET', 'POST'] } },
    { text: 'y: other', range: { templates: ['/only'] } },
  ]);
  // method를 제한하지 않은 항목이 섞이면 모든 method다.
  assert.deepEqual(mergeLimitationEntries([
    { text: 'x', range: { templatePrefixes: ['/a'], methods: ['GET'] } },
    { text: 'x', range: { templatePrefixes: ['/b'] } },
  ]), [{ text: 'x', range: { templatePrefixes: ['/a', '/b'] } }]);
  // 스코프를 증명하지 못한 항목이 하나라도 있으면 문서 전체에 적용한다(뒤에 스코프 있는 항목이 와도 그대로다).
  assert.deepEqual(mergeLimitationEntries([
    { text: 'x', range: { templatePrefixes: ['/a'] } },
    { text: 'x' },
    { text: 'x', range: { templatePrefixes: ['/b'] } },
  ]), [{ text: 'x' }]);
});
