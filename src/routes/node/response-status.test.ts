/**
 * `use()` 함수의 "찾지 못함" 판정을 검증한다(PR #64 재검토 H1): 응답 매개변수에 쓴 상태만, 종료 경로마다 본다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import ts from 'typescript';

import { classifyFallback, type FallbackVerdict } from './response-status.ts';

/**
 * 함수 식 소스를 판정한다.
 *
 * @param source 함수 식
 * @param responseIndex 응답 매개변수 위치
 * @returns 판정
 */
function verdictOf(source: string, responseIndex = 1): FallbackVerdict {
  const file = ts.createSourceFile('a.js', `const handler = ${source};`, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const declaration = (file.statements[0] as ts.VariableStatement).declarationList.declarations[0]!;
  return classifyFallback(declaration.initializer as ts.ArrowFunction, responseIndex);
}

test('응답 매개변수에 쓴 404가 모든 종료 경로에 있으면 찾지 못함 처리기다', () => {
  const notFound = [
    // 본문 값을 고르는 갈래는 상태를 바꾸지 않는다(재검토 H1의 회귀 사례).
    "(req, res) => res.status(404).send(req.query.debug ? 'detail' : 'Not found')",
    "(req, res) => { res.status(404).json({ error: req.query.verbose && 'missing' }); }",
    '(req, res) => { if (req.query.a) return res.sendStatus(404); res.statusCode = 404; res.end(); }',
    "(req, res) => { switch (req.method) { case 'GET': res.status(404); break; default: res.writeHead(404); } res.end(); }",
    '(req, res) => { for (const x of req.items) { if (x) res.status(200); else continue; } res.status(404).end(); }',
    '(req, res) => { while (req.more()) { if (req.stop) break; } res.type("txt").status(404).end(); }',
    '(req, res) => { try { log(req); } catch (error) { report(error); } finally { done(); } res.status(404).end(); }',
    // 응답을 안쪽 함수에 맡긴 바깥 함수의 종료는 응답이 아니다.
    '(req, res) => { find().then(() => res.status(404).end()); }',
    'function (req, res) { function reply() { res.status(404).end(); } setTimeout(reply, 1); }',
    // 같은 이름으로 가린 안쪽 함수의 쓰기는 응답과 무관하다.
    '(req, res) => { res.status(404).end(); items.forEach((res) => { res.status = 200; }); }',
  ];
  for (const source of notFound) assert.equal(verdictOf(source), 'not-found', source);
  assert.equal(verdictOf('(ctx) => { ctx.status = 404; }', 0), 'not-found');
  assert.equal(verdictOf("(ctx) => { ctx.response.status = 404; ctx.body = ctx.query.a ? 'a' : 'b'; }", 0), 'not-found');
  assert.equal(verdictOf('(ctx) => ctx.throw(404)', 0), 'not-found');
  assert.equal(verdictOf('function (this, req, res) { res.status(404).end(); }'.replace('this, ', 'this: unknown, '), 1), 'not-found');
});

test('404를 쓰지 않거나 다른 상태로 끝나는 경로가 분명하면 정상 응답도 하는 처리기다', () => {
  const responds = [
    // 이름만 status인 다른 객체는 응답 상태가 아니다(재검토 H1: 200으로 `{ status: 404 }`를 보낸다).
    '(req, res) => { const row = {}; row.status = 404; res.json(row); }',
    '(req, res) => { res.json({ pageSize: 404 }); }',
    '(req, res) => { if (!req.query.q) { res.status(404).end(); return; } res.json({}); }',
    '(req, res) => { if (req.query.q) res.status(404); res.end(); }',
    '(req, res) => { try { work(); res.status(404).end(); } catch (error) { res.status(500).end(); } }',
    '(req, res) => { res.status(404); res.redirect("/login"); }',
    '(req, res) => { find().then((user) => { if (!user) return res.status(404).end(); res.json(user); }); }',
    '(req, res) => { res.status(code).end(); }',
    '(req, res) => { do { res.status(404); } while (false); res.status(200).end(); }',
    "(req, res) => { switch (req.method) { case 'GET': res.status(404); break; } res.end(); }",
    '(req, res) => { box.res = 1; const { res: other } = box; send({ res: 404 }); res.end(); }',
  ];
  for (const source of responds) assert.equal(verdictOf(source), 'responds', source);
  assert.equal(verdictOf('(ctx) => { if (!ctx.query.q) { ctx.status = 404; return; } ctx.body = {}; }', 0), 'responds');
  assert.equal(verdictOf('(req) => { req.log(404); }'), 'responds');
  // 본문 없는 선언(오버로드 등)은 판정할 것이 없다.
  const file = ts.createSourceFile('a.ts', 'declare function handler(req: unknown, res: unknown): void;', ts.ScriptTarget.Latest, true);
  assert.equal(classifyFallback(file.statements[0] as ts.FunctionDeclaration, 1), 'responds');
});

test('404를 쓰지만 모든 경로가 그런지 증명하지 못하면 미확정이다', () => {
  const unclear = [
    '(req, res) => { res.status(req.query.x ? 404 : 200).end(); }',
    // 응답 객체를 넘겨받은 쪽이 상태를 바꿀 수 있다.
    '(req, res) => { res.status(404); render(res); }',
    '(req, res) => { res.status(404); return view({ res }); }',
    // 모든 경로가 throw로 끝나면 응답 상태는 오류 처리기가 정한다.
    '(req, res) => { res.status(404); throw new Error("x"); }',
    // 바깥도 응답 객체를 쓰고 안쪽 함수도 쓰면 바깥 종료가 응답인지 알 수 없다.
    '(req, res) => { res.set("x", "1"); find().then(() => res.status(404).end()); }',
    '(req, res) => { try { work(); } finally { res.status(404); } res.end(); }',
    '(req, res) => { outer: for (;;) { for (;;) { res.status(404); continue outer; } } }',
    // 응답 객체를 이름으로 받지 않으면 상태 쓰기를 따라갈 수 없다.
    '(req, { reply }) => { reply.status(404).end(); }',
    '(req, ...rest) => { rest[0].status(404).end(); }',
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  assert.equal(verdictOf('(req, { json }) => { json({}); }'), 'responds');
});
