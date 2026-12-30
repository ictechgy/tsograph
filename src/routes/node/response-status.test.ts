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

test('Node 응답·이벤트 메서드로 이은 체인의 404도 응답 상태이고, 무엇을 돌려주는지 모르는 체인의 404는 미확정이다', () => {
  // PR #64 재검토 3차 H1: `res.setHeader(…).status(404).end()`와 `res.on('finish', …).status(404).end()`는 항상 404인데
  // 수신자를 응답 객체로 보지 못해 정상 응답(끝이 열린 ANY)이 됐다.
  const notFound = [
    "(q, res) => res.setHeader('X-Mode', 'x').status(404).end()",
    "(q, res) => res.on('finish', () => {}).status(404).end()",
    "(q, res) => res.once('close', done).appendHeader('X-A', '1').removeHeader('X-B').status(404).end()",
    "(q, res) => { const out = res.setTimeout(10).prependListener('finish', done); out.sendStatus(404); }",
    "(q, res) => res['setHeader']('X-Mode', 'x')['status'](404).end()",
    "(q, res) => { res['statusCode'] = 404; res.end(); }",
    "(q, res) => { res.status(404); const type = res.get('Content-Type'); res.end(type); }",
  ];
  for (const source of notFound) assert.equal(verdictOf(source), 'not-found', source);
  const unclear = [
    // 프로젝트가 붙인 메서드가 응답 객체를 돌려주는지 모른다.
    "(q, res) => res.custom('x').status(404).end()",
    "(q, res) => { res.custom().helper.sendStatus(404); }",
    "(q, res) => { const out = res.custom(); out.status(404).end(); }",
    "(q, res) => { let out; out = res.type('txt'); out.status(404).end(); }",
    '(q, res) => { (await res.prepare()).status(404).end(); }'.replace('(q, res)', 'async (q, res)'),
    // 계산한 키와 `.call`·`.apply`는 어느 멤버를 누구에게 부르는지 확정하지 못한다.
    '(q, res) => { res[q.method](404); res.end(); }',
    '(q, res) => { res[q.key] = 404; res.end(); }',
    '(q, res) => { res.status.call(res, 404); res.end(); }',
    '(q, res) => { res.status.apply(res, [404]); res.end(); }',
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  const responds = [
    // 404가 없는 체인과 응답 객체에 달린 다른 객체는 그대로 정상 응답이다.
    "(q, res) => res.setHeader('X-Mode', 'x').status(200).end()",
    "(q, res) => res.custom('x').status(200).end()",
    '(q, res) => { res.locals.status = 404; res.json(res.locals); }',
    '(q, res) => { res[q.method](200); res.end(); }',
    "(q, res) => { const type = res.get('Content-Type'); res.end(type); }",
    '(q, res) => { other.status.call(other, 404); res.end(); }',
    '(q, res) => { res.end.call(res); }',
  ];
  for (const source of responds) assert.equal(verdictOf(source), 'responds', source);
});

test('헤더를 보낸 뒤의 상태 쓰기는 보낸 상태를 바꾸지 못하고, 전송 전의 계산한 호출은 404를 증명하지 못하게 한다', () => {
  const notFound = [
    // 체인은 안쪽부터 실행된다: end()가 404를 보낸 뒤의 status(200)은 헤더에 닿지 않는다.
    '(q, res) => res.status(404).end().status(200)',
    "(q, res) => res.status(404).send('no').status(200)",
    "(q, res) => { res.status(404).json({}); res.statusCode = 200; }",
    '(q, res) => { res.sendStatus(404); res.status(200); }',
    '(q, res) => { res.writeHead(404); res.statusCode = 200; res.end(); }',
    "(q, res) => { res.statusCode = 404; res.write('no'); res.statusCode = 200; res.end(); }",
  ];
  for (const source of notFound) assert.equal(verdictOf(source), 'not-found', source);
  const responds = [
    // 기본 상태로 보낸 뒤에 쓴 404는 응답 상태가 아니다.
    '(q, res) => res.end().status(404)',
    "(q, res) => { res.send('ok'); res.status(404); }",
    "(q, res) => { res.json({}).status(404); }",
    "(q, res) => { res.write('ok'); res.statusCode = 404; res.end(); }",
    "(q, res) => { res.redirect('/login'); res.status(404); }",
    '(q, res) => { res.sendStatus(200).status(404); }',
  ];
  for (const source of responds) assert.equal(verdictOf(source), 'responds', source);
  const unclear = [
    // 전송 전에 어느 멤버인지 모르는 호출·대입이 끼면 404를 다른 상태로 되돌릴 수 있다.
    "(q, res) => res.setHeader('X-Mode', 'x').status(404)[k](200).end()",
    '(q, res) => { res.status(404); res[k](200); res.end(); }',
    '(q, res) => { res.status(404); res[k] = 200; res.end(); }',
    '(q, res) => { res.status(404); res.status.call(res, 200); res.end(); }',
    // 한 갈래만 먼저 보냈다면 뒤의 쓰기는 보내지 않은 갈래에만 닿는다.
    "(q, res) => { if (q.a) res.end(); res.status(q.b ? 404 : 200); res.end(); }",
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  // Koa의 redirect()는 상태만 정하고 보내지 않으므로 뒤에 쓴 404가 응답 상태다. Node 응답을 직접 끝내면 거기서 고정된다.
  assert.equal(verdictOf("(ctx) => { ctx.redirect('/login'); ctx.status = 404; }", 0), 'not-found');
  assert.equal(verdictOf('(ctx) => { ctx.res.end(); ctx.status = 404; }', 0), 'responds');
  assert.equal(verdictOf('(ctx) => { ctx.status = 404; ctx.res.end(); ctx.status = 200; }', 0), 'not-found');
});

test('sendFile·download·render는 호출한 자리에서 상태를 고정하지 않고, redirect(상태, 주소)는 그 상태로 보낸다', () => {
  // PR #64 재검토 5차 H1. 실제 Express 5.2.1: `sendFile`·`download`는 파일을 확인한 뒤에, 콜백 없는 `render`는 템플릿을 그린
  // 뒤에 헤더를 쓴다. 그래서 같은 틱에 뒤따라 쓴 404가 응답 상태다. 예전에는 호출한 자리에서 고정된 것으로 봐 실제 404를 놓쳤다.
  const notFound = [
    '(q, res) => { res.sendFile(path); res.status(404); }',
    '(q, res) => { res.sendfile(path); res.status(404); }',
    '(q, res) => { res.download(path); res.status(404); }',
    "(q, res) => { res.render('probe'); res.status(404); }",
    '(q, res) => { res.sendFile(path, () => {}); res.status(404); }',
    // 앞에서 쓴 404로 나중에 보내는 것도 그대로 찾지 못함이다.
    '(q, res) => { res.status(404); res.sendFile(path); }',
    '(q, res) => { res.status(404).sendFile(path); }',
    "(q, res) => { res.status(404); res.render('probe'); }",
    // 콜백을 준 `render`는 스스로 보내지 않는다: 뒤의 전송이 응답이다.
    "(q, res) => { res.render('probe', () => {}); res.status(404).end(); }",
    // `redirect(상태, 주소)`는 첫 인자가 상태다(Express 4·5). 주소만 주면 302다.
    "(q, res) => { res.redirect(404, '/gone'); }",
    "(q, res) => { res.redirect(404, '/gone'); res.status(404); }",
  ];
  for (const source of notFound) assert.equal(verdictOf(source), 'not-found', source);
  const responds = [
    '(q, res) => { res.sendFile(path); }',
    // 나중에 보내기 전에 마지막으로 쓴 상태가 응답 상태다.
    '(q, res) => { res.status(404); res.sendFile(path); res.status(200); }',
    "(q, res) => { res.status(404); res.render('probe', () => {}); res.status(200).end(); }",
    "(q, res) => { res.redirect(301, '/gone'); res.status(404); }",
    "(q, res) => { res.redirect('/gone'); res.status(404); }",
  ];
  for (const source of responds) assert.equal(verdictOf(source), 'responds', source);
  const unclear = [
    // `await` 뒤의 쓰기는 나중 전송보다 먼저인지 뒤인지 모른다.
    'async (q, res) => { res.sendFile(path); await later(); res.status(404); }',
    'async (q, res) => { res.status(404); res.sendFile(path); await later(); res.status(200); }',
    // 나중에 도는 다른 함수의 쓰기도 마찬가지다.
    '(q, res) => { res.sendFile(path); setTimeout(() => res.status(404), 0); }',
    "(q, res) => { res.redirect(found ? 302 : 404, '/gone'); }",
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  // 같은 틱에 끝낸 전송은 그대로 고정한다(`await` 앞의 쓰기가 응답 상태다).
  assert.equal(verdictOf('async (q, res) => { await check(); res.status(404).end(); }'), 'not-found');
  assert.equal(verdictOf('(q, res) => { res.end().status(404); }'), 'responds');
  // Koa의 `ctx.redirect(주소, 대체 주소)`는 둘째 인자가 상태가 아니다.
  assert.equal(verdictOf("(ctx) => { ctx.redirect('/login', 404); }", 0), 'responds');
});

test('for await와 await using도 나중에 보내는 호출 뒤의 중단 지점이다', () => {
  // PR #64 재검토 6차 H1. 실제 Express 5.2.1: `res.status(404).sendFile(path)` 뒤에 `for await`로 전송이 끝나기를 기다리면
  // 뒤의 `res.status(200)`은 보낸 404를 바꾸지 못한다. 예전에는 `await` 식만 중단으로 보아 같은 틱의 쓰기로 읽고 200으로 확정했다.
  const unclear = [
    'async (q, res) => { res.status(404).sendFile(path); for await (const _ of [done]) {} res.status(200); }',
    'async (q, res) => { res.status(200).sendFile(path); for await (const _ of [done]) {} res.status(404); }',
    // 값이 없는 반복도 끝을 알려면 한 번은 기다린다.
    'async (q, res) => { res.sendFile(path); for await (const _ of []) {} res.status(404); }',
    // 본문 안의 쓰기도 기다린 뒤다.
    'async (q, res) => { res.sendFile(path); for await (const _ of items) { res.status(404); } }',
    'async (q, res) => { res.sendFile(path); await using lock = take(); res.status(404); }',
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  // 나중에 보내는 호출이 없으면 기다린 뒤의 쓰기도 그대로 응답 상태다. 보통 `for…of`는 기다리지 않는다.
  assert.equal(verdictOf('async (q, res) => { for await (const _ of items) {} res.status(404).end(); }'), 'not-found');
  assert.equal(verdictOf('(q, res) => { res.sendFile(path); for (const _ of items) {} res.status(404); }'), 'not-found');
});

test('스스로 응답하지 않고 throw하거나 응답 객체를 넘기기만 하면 404일 수 있어 미확정이다', () => {
  // 리뷰 H-2: 셋 다 404 쓰기 모양이 본문에 없어 정상 응답(끝이 열린 ANY)이 됐다. 실제 Express 5는 404로 응답한다.
  const unclear = [
    '(req, res) => { throw new NotFoundError(); }',
    '(req, res) => { sendNotFound(res); }',
    '(req, res) => respond(res, 404)',
    '(req, res) => respond(res, code)',
    'async (req, res) => { await reply(req, { res }); }',
    '(req, res) => { if (req.a) throw new NotFoundError(); }',
    "(req, res) => { res.set('X-A', '1'); throw new NotFoundError(); }",
    // 응답 객체를 받지 않는 함수는 `throw` 말고는 응답할 수 없다. 구조 분해로 받으면 모든 경로가 `throw`일 때만 그렇다.
    '() => { throw new NotFoundError(); }',
    '(req) => { if (req.a) throw new NotFoundError(); }',
    '(req, { json }) => { throw new NotFoundError(); }',
  ];
  for (const source of unclear) assert.equal(verdictOf(source), 'unclear', source);
  for (const source of ['(ctx) => { throw createError(404); }', '(ctx) => notFound(ctx)', '(ctx) => { render(ctx.res); }', '(ctx) => { const out = ctx.response; reply(out); }']) {
    assert.equal(verdictOf(source, 0), 'unclear', source);
  }
  const responds = [
    // 한 경로라도 스스로 응답하면 그 경로를 받는 처리기다.
    '(req, res) => { if (!req.user) throw new AuthError(); res.json({}); }',
    '(req, res) => { log(res); res.end(); }',
    '(req, res) => { res.sendFile(path); audit(res); }',
    '(req, res) => { fs.createReadStream(path).pipe(res); }',
    '(req, res) => { pipeline(source, res, done); }',
    '(req, res) => { res.status(202); finish(res); }',
    '(req, { json }) => { if (!req.user) throw new AuthError(); json({}); }',
    // 닿지 않는 throw는 응답을 바꾸지 않는다.
    '(req, res) => { res.end(); return; throw new NotFoundError(); }',
    '(req, res) => { work(req); }',
  ];
  for (const source of responds) assert.equal(verdictOf(source), 'responds', source);
  assert.equal(verdictOf('(ctx) => { ctx.body = render(ctx); }', 0), 'responds');
  assert.equal(verdictOf('(ctx) => { const out = ctx.response; out.body = render(ctx); }', 0), 'responds');
});

test('응답 체인의 결과를 다른 함수에 넘기면 그 함수가 404를 쓸 수 있어 미확정이다', () => {
  // Astra H07: `res.type('txt')`가 돌려준 응답 객체를 넘긴 것을 스스로 응답한 것으로 보아 끝이 열린 ANY가 됐다.
  for (const source of [
    "(req, res) => missing(res.type('txt'))",
    "(req, res) => { missing(res.type('txt')); }",
    "(req, res) => { missing({ res: res.type('txt') }); }",
    "(req, res) => { missing([res.set('X-A', '1')]); }",
    "(req, res) => { missing(req.a ? res.type('txt') : res); }",
  ]) assert.equal(verdictOf(source), 'unclear', source);
  // 대조군: 응답 객체가 아닌 값을 넘기거나, 체인 안에서 이미 보냈거나, 넘긴 뒤 스스로 응답한다.
  assert.equal(verdictOf("(req, res) => { log(res.get('X-A')); res.end(); }"), 'responds');
  assert.equal(verdictOf('(req, res) => { log(res.status(200).end()); }'), 'responds');
  assert.equal(verdictOf('(req, res) => { log(res.status(404).end()); }'), 'not-found');
});
