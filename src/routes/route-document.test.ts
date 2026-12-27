/**
 * route-decl 문서 조립의 limitation 병합 검사다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { capLimitationScopes, MAX_LIMITATION_SCOPES, MAX_TOTAL_SCOPED_ITEMS, mergeLimitationEntries } from './route-document.ts';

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

test('문서 전체의 스코프 수와 경로 원소 합이 isthmus 상한을 넘으면 넘기는 스코프를 통째로 뺀다', () => {
  const paths = (count: number, tag: string): string[] => Array.from({ length: count }, (_, index) => `/${tag}${index}`);
  // 재검토 3차 H12: 1,667개 경로의 스코프 6개(10,002개)는 isthmus가 문서째 거부했다. 여섯째를 빼면 8,335개다.
  const six = Array.from({ length: 6 }, (_, limitationIndex) => ({ limitationIndex, templatePrefixes: paths(1667, 'p') }));
  assert.deepEqual(capLimitationScopes(six).map((scope) => scope.limitationIndex), [0, 1, 2, 3, 4]);
  // 세 필드의 원소를 함께 세고, 넘기는 항목 뒤의 작은 항목은 들어갈 수 있으면 남긴다.
  const mixed = [
    { limitationIndex: 0, templates: paths(4000, 't'), templatePrefixes: paths(3000, 'p'), templateSuffixes: paths(2999, 's') },
    { limitationIndex: 1, templates: ['/a', '/b'] },
    { limitationIndex: 2, templateSuffixes: ['/c'], methods: ['GET' as const] },
  ];
  assert.deepEqual(capLimitationScopes(mixed).map((scope) => scope.limitationIndex), [0, 2]);
  // 항목 하나가 상한보다 크면 그 항목만 빠지고, 딱 상한이면 남는다.
  assert.deepEqual(capLimitationScopes([{ limitationIndex: 0, templates: paths(MAX_TOTAL_SCOPED_ITEMS + 1, 't') }, { limitationIndex: 1, templates: ['/a'] }]).map((scope) => scope.limitationIndex), [1]);
  assert.equal(capLimitationScopes([{ limitationIndex: 0, templates: paths(MAX_TOTAL_SCOPED_ITEMS, 't') }]).length, 1);
  // 스코프 수도 상한까지만 싣는다.
  const many = Array.from({ length: MAX_LIMITATION_SCOPES + 5 }, (_, limitationIndex) => ({ limitationIndex, templates: ['/x'] }));
  assert.equal(capLimitationScopes(many).length, MAX_LIMITATION_SCOPES);
});
