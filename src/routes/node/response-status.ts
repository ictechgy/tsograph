/**
 * `use()`에 넘긴 함수가 "찾지 못함" 처리기인지 판정한다.
 *
 * 끝에 붙인 404 처리기(`app.use((req, res) => res.status(404).send(…))`)는 선언 없는 경로를 받는 라우트가 아니다. 이것을
 * 끝이 열린 ANY 라우트로 내면 없는 경로를 부르는 클라이언트 호출이 모두 일치해 오류가 사라진다. 반대로 정상 응답도 하는 함수를
 * 빼면 그 경로의 선언과 한계가 함께 사라진다. 그래서 본문에 숫자 404가 있는지나 갈래가 있는지를 보지 않고,
 * **응답 매개변수에 쓴 상태**를 **종료 경로마다** 따라간다.
 *
 * - 상태 쓰기는 응답 매개변수에서 시작한 수신자에만 있다: `res.status(n)`·`res.sendStatus(n)`·`res.writeHead(n)`·
 *   `res.statusCode = n`·`res.redirect(…)`, Koa의 `ctx.status = n`·`ctx.response.status = n`·`ctx.throw(n)`·`ctx.redirect(…)`.
 *   이름만 `status`인 다른 객체(`row.status = 404`)와 응답 객체의 하위 객체(`res.locals.status = 404`)는 응답 상태가 아니다.
 * - 응답 객체는 매개변수 자신, 그 매개변수로 초기화하고 다시 대입하지 않는 지역 변수(`const out = res`), 응답 객체를 돌려주는
 *   메서드의 결과(`res.type('txt')`, `res.set(…)`, Node의 `res.setHeader(…)`·`res.on(…)`), Koa의 `ctx.response`·`ctx.res`다.
 *   그 밖으로 응답 객체가 넘어갔는데 본문에 404 쓰기 모양이 있으면 누가 쓰는지 증명하지 못한 것이라 미확정이다. 무엇을
 *   돌려주는지 모르는 메서드의 결과(`res.custom().status(404)`), 계산한 키(`res[k](404)`), `.call`·`.apply`로 쓴 404도 같다.
 * - 스스로 응답하는 자리(전송, 상태 쓰기, Koa `ctx.body = …`, `stream.pipe(res)`)가 하나도 없는데 `throw`하거나 응답 객체를 다른
 *   함수에 넘기면 상태는 오류 처리기나 그 함수가 정한다. 404 쓰기 모양이 없어도 미확정이다(리뷰 H-2).
 * - `.send(cond ? 'a' : 'b')`처럼 본문 값을 고르는 갈래는 상태를 바꾸지 않는다. 갈래 안에 상태 쓰기가 있을 때만 경로가 갈린다.
 * - 헤더를 보내는 호출(`end`·`send`·`json`·`sendStatus`·`writeHead`·`write`·Express `redirect` 등)이 실행되면 그때의 상태가
 *   **전송된 상태로 고정**된다. 체인은 안쪽 수신자부터 실행 순서대로 따라가므로 `res.status(404).end().status(200)`은 404로,
 *   `res.end().status(404)`는 기본 상태로 응답한다. 전송 전에 계산한 키로 부른 호출(`res.status(404)[k](200)`)은 상태를 다시
 *   쓸 수 있어 404를 증명하지 못한다.
 *
 * 판정은 셋이다. 모든 종료 경로의 상태가 404면 `not-found`, 404를 쓰지 않거나 다른 상태로 끝나는 경로가 분명히 있으면
 * `responds`, 404를 쓰지만 모든 경로가 그런지 증명하지 못하면 `unclear`다(호출자가 `route-coverage:`로 알린다).
 */

import ts from 'typescript';

import { unwrap } from './symbols.ts';

/** `use()` 함수의 응답 판정이다. */
export type FallbackVerdict = 'not-found' | 'responds' | 'unclear';

/** 아직 상태를 쓰지 않았다(프레임워크 기본 상태로 응답한다). */
const UNSET = 1;
/** 마지막으로 쓴 상태가 404다. */
const NOT_FOUND = 2;
/** 마지막으로 쓴 상태가 404가 아니거나 값을 모른다. */
const OTHER = 4;
/** 아직 헤더를 보내지 않은 상태 비트 전체다. */
const PENDING = UNSET | NOT_FOUND | OTHER;
/** 헤더를 보낸 뒤의 상태는 같은 비트를 이만큼 올려 둔다(뒤의 상태 쓰기가 바꾸지 못한다). */
const SENT_SHIFT = 3;
/** 나중에 보내는 호출(`sendFile()`·`download()`·콜백 없는 `render()`)이 시작됐고 아직 헤더는 나가지 않았을 수 있다. */
const LATER = 64;
/** 나중에 보내는 호출 뒤에 제어가 이벤트 루프로 돌아갔다(`await`, 안쪽 함수): 헤더가 이미 나갔는지 모른다. */
const UNTIMED = 128;

/** 인자로 상태를 정하는 멤버다. */
const STATUS_CALLS: ReadonlySet<string> = new Set(['status', 'sendStatus', 'writeHead', 'throw']);
/** 대입으로 상태를 정하는 속성이다. */
const STATUS_PROPERTIES: ReadonlySet<string> = new Set(['status', 'statusCode']);
/**
 * 응답 객체 자신을 돌려주는 메서드다: Express 5 `response.js`의 `return this`, Node `ServerResponse`·`OutgoingMessage`의
 * 헤더·소켓 메서드, `EventEmitter`의 리스너 메서드다. 예전에는 Express 메서드만 알아서 `res.setHeader(…).status(404).end()`의
 * 404 쓰기를 응답과 무관한 호출로 봤다(재검토 3차 H1).
 */
const FLUENT_CALLS: ReadonlySet<string> = new Set([
  'status', 'type', 'contentType', 'set', 'header', 'append', 'cookie', 'clearCookie', 'links', 'location', 'vary', 'attachment',
  'format', 'send', 'json', 'jsonp', 'sendStatus', 'writeHead',
  'setHeader', 'removeHeader', 'appendHeader', 'flushHeaders', 'setTimeout', 'cork', 'uncork', 'end',
  'on', 'once', 'addListener', 'off', 'removeListener', 'removeAllListeners', 'prependListener', 'prependOnceListener', 'setMaxListeners',
]);
/** 응답 객체가 아닌 값을 돌려주는 조회 메서드다(결과를 변수에 담아도 응답 객체가 넘어간 것이 아니다). */
const VALUE_CALLS: ReadonlySet<string> = new Set([
  'get', 'getHeader', 'getHeaders', 'getHeaderNames', 'hasHeader', 'write', 'emit', 'listenerCount', 'listeners', 'eventNames', 'is',
]);
/**
 * 헤더를 **호출하는 그 자리에서** 보내는 메서드다. 실행되면 그때의 상태가 전송되고, 뒤에 이은 `status()`·`statusCode =`는 보낸
 * 상태를 바꾸지 못한다(Express 5 `response.js`와 Node `ServerResponse`: `write`·`flushHeaders`도 암묵 헤더를 보낸다). 예전에는
 * 체인 바깥쪽의 상태 쓰기를 마지막 상태로 봐서 `res.status(404).end().status(200)`을 정상 응답으로, `res.end().status(404)`를
 * 404로 봤다(재검토 4차 H1).
 */
const SENDING_CALLS: ReadonlySet<string> = new Set(['end', 'send', 'json', 'jsonp', 'sendStatus', 'writeHead', 'write', 'flushHeaders']);
/**
 * 헤더를 **나중에** 보내는 메서드다. Express의 `sendFile()`·`download()`는 파일을 비동기로 열고, `render()`는 뷰 엔진이 끝난 뒤에
 * 보낸다. 그래서 같은 동기 흐름에서 바로 뒤에 쓴 상태가 보낸 상태다(`res.sendFile(p); res.status(404)`는 404로 파일을 보낸다).
 * 예전에는 이 호출도 그 자리에서 상태를 고정한다고 보아 그 처리기를 정상 응답으로 읽었다(재검토 5차 H1).
 */
const DEFERRED_SENDING_CALLS: ReadonlySet<string> = new Set(['sendFile', 'sendfile', 'download', 'render']);
/** 응답 객체에서 또 다른 응답 객체로 가는 속성이다(Koa `ctx.response`, 그 아래 Node 응답 `ctx.res`). */
const RESPONSE_PROPERTIES: ReadonlySet<string> = new Set(['response', 'res']);

/**
 * 함수가 응답 매개변수에 쓰는 상태로 "찾지 못함" 처리기인지 판정한다.
 *
 * @param fn 함수
 * @param responseIndex 응답 객체가 오는 매개변수 위치(Express `res`는 1, Koa `ctx`는 0)
 * @returns 판정
 */
export function classifyFallback(fn: ts.SignatureDeclaration, responseIndex: number): FallbackVerdict {
  const body = (fn as { body?: ts.Node }).body;
  if (body === undefined) return 'responds';
  const parameters = fn.parameters.filter((parameter) => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));
  const parameter = parameters[responseIndex];
  const response = parameter?.dotDotDotToken === undefined ? parameter?.name : undefined;
  // 응답 객체를 이름으로 받지 않으면(구조 분해·나머지 매개변수·매개변수 없음) 상태 쓰기를 따라갈 수 없다. 404 쓰기 모양이
  // 있으면 미확정이다.
  if (response === undefined || !ts.isIdentifier(response)) {
    return mentionsNotFoundWrite(body) || new StatusFlow('', new Set()).endsByThrowing(body, parameter === undefined) ? 'unclear' : 'responds';
  }
  // Koa의 `ctx.redirect()`는 상태와 Location만 정하고 보내지 않는다. Express의 `res.redirect()`는 바로 보낸다.
  return new StatusFlow(response.text, responseAliases(body, response.text), responseIndex !== 0).verdict(body);
}

/**
 * 응답 객체를 가리키는 지역 이름을 모은다: 매개변수 자신과, 응답 객체로 초기화하고 다시 대입하지 않는 변수다
 * (`const out = res`, `const typed = out.type('txt')`). 본문에서 다시 대입하거나 두 번 선언한 이름은 넣지 않는다 — 그 이름이
 * 언제 응답 객체인지 증명하지 못한다.
 *
 * @param body 함수 본문
 * @param response 응답 매개변수 이름
 * @returns 응답 객체를 가리키는 이름
 */
function responseAliases(body: ts.Node, response: string): Set<string> {
  const declarations: ts.VariableDeclaration[] = [];
  const declared = new Map<string, number>();
  const unstable = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      declarations.push(node);
      declared.set(node.name.text, (declared.get(node.name.text) ?? 0) + 1);
    } else if (ts.isParameter(node) || ts.isBindingElement(node)) {
      if (ts.isIdentifier(node.name)) unstable.add(node.name.text);
    } else if (ts.isBinaryExpression(node) && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment) {
      collectAssignedNames(node.left, unstable);
    } else if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) {
      collectAssignedNames(node.initializer, unstable);
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  const aliases = new Set<string>([response]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const declaration of declarations) {
      const name = (declaration.name as ts.Identifier).text;
      if (aliases.has(name) || unstable.has(name) || declared.get(name) !== 1 || declaration.initializer === undefined) continue;
      if (!isResponseExpression(declaration.initializer, aliases)) continue;
      aliases.add(name);
      grew = true;
    }
  }
  return aliases;
}

/**
 * 대입 대상(구조 분해 패턴 포함)에 직접 나오는 식별자 이름을 모은다.
 *
 * @param target 대입의 왼쪽
 * @param names 이름 집합(갱신된다)
 */
function collectAssignedNames(target: ts.Node, names: Set<string>): void {
  const node = ts.isExpression(target) ? unwrap(target) : target;
  if (ts.isIdentifier(node)) names.add(node.text);
  else if (ts.isArrayLiteralExpression(node)) node.elements.forEach((element) => collectAssignedNames(ts.isSpreadElement(element) ? element.expression : element, names));
  else if (ts.isObjectLiteralExpression(node)) {
    for (const property of node.properties) {
      if (ts.isShorthandPropertyAssignment(property)) names.add(property.name.text);
      else if (ts.isPropertyAssignment(property)) collectAssignedNames(property.initializer, names);
      else if (ts.isSpreadAssignment(property)) collectAssignedNames(property.expression, names);
    }
  } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) collectAssignedNames(node.left, names);
}

/**
 * 식이 응답 객체 자신인지 본다: 응답 이름, 응답 객체를 돌려주는 메서드의 결과(`res.type('txt')`), Koa의 `ctx.response`·`ctx.res`다.
 * `res.locals`처럼 응답 객체에 달린 다른 객체는 응답 객체가 아니다.
 *
 * @param expression 식
 * @param names 응답 객체를 가리키는 이름
 * @returns 응답 객체면 true
 */
function isResponseExpression(expression: ts.Expression, names: ReadonlySet<string>): boolean {
  let node: ts.Expression = unwrap(expression);
  for (;;) {
    if (ts.isIdentifier(node)) return names.has(node.text);
    const member = memberOf(node);
    if (member !== undefined && member.name !== undefined && RESPONSE_PROPERTIES.has(member.name)) node = unwrap(member.object);
    else if (ts.isCallExpression(node)) {
      const callee = memberOf(unwrap(node.expression));
      if (callee === undefined || callee.name === undefined || !FLUENT_CALLS.has(callee.name)) return false;
      node = unwrap(callee.object);
    } else return false;
  }
}

/**
 * 속성 접근 하나의 대상과 이름이다. 문자열 키의 대괄호 접근(`res['status']`)은 점 접근과 같다. 계산한 키는 이름을 모른다.
 *
 * @param node 식
 * @returns 대상과 이름(이름을 모르면 undefined), 속성 접근이 아니면 undefined
 */
function memberOf(node: ts.Node): { object: ts.Expression; name: string | undefined } | undefined {
  if (ts.isPropertyAccessExpression(node)) return { object: node.expression, name: node.name.text };
  if (!ts.isElementAccessExpression(node)) return undefined;
  const key = unwrap(node.argumentExpression);
  return { object: node.expression, name: ts.isStringLiteralLike(key) ? key.text : undefined };
}

/**
 * 식이 응답 이름에서 시작해 **무엇을 돌려주는지 모르는 호출이나 계산한 키**를 거친 체인인지 본다(`res.custom().x`, `res[k]`).
 * 그 결과는 응답 객체 자신일 수 있다. 속성 접근만 거친 체인(`res.locals`)은 응답 객체에 달린 다른 객체다.
 *
 * @param expression 식
 * @param names 응답 객체를 가리키는 이름
 * @returns 응답 객체일 수 있으면 true
 */
function mayBeResponseChain(expression: ts.Expression, names: ReadonlySet<string>): boolean {
  let opaque = false;
  let node: ts.Expression = unwrap(expression);
  for (;;) {
    if (ts.isIdentifier(node)) return opaque && names.has(node.text);
    const member = memberOf(node);
    if (member !== undefined) {
      if (member.name === undefined) opaque = true;
      node = unwrap(member.object);
    } else if (ts.isCallExpression(node)) {
      opaque = true;
      node = unwrap(node.expression);
    } else if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    else return false;
  }
}

/**
 * 수신자와 상관없이 404 상태 쓰기 모양이 본문에 있는지 본다(응답 매개변수를 모를 때만 쓴다).
 *
 * @param body 함수 본문
 * @returns 있으면 true
 */
function mentionsNotFoundWrite(body: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    const written = statusArgument(node);
    if (written !== undefined && (valueBits(written.value) & NOT_FOUND) !== 0) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** 상태 쓰기 모양 하나다. */
interface StatusWrite {
  /** 상태를 받는 객체 */
  readonly receiver: ts.Expression;
  /** 상태 값(undefined면 404가 아닌 상태) */
  readonly value: ts.Expression | undefined;
  /** 이 모양이 그 멤버를 그 수신자로 부른다고 확정했는지(계산한 키·`.call`·`.apply`는 아니다) */
  readonly proven: boolean;
}

/**
 * 노드가 상태 쓰기 모양이면 수신자와 상태 값이다(수신자가 응답 객체인지는 호출자가 본다). 문자열 키의 대괄호 접근은 점 접근과
 * 같다. 계산한 키(`res[k](404)`)와 `res.status.call(out, 404)`는 어느 멤버가 누구에게 쓰는지 확정하지 못한 쓰기다.
 *
 * @param node 노드
 * @param redirectTakesStatus `redirect()`가 상태 코드 인자를 받는 프레임워크면 true(Express). Koa의 둘째 인자는 대체 URL이다
 * @returns 상태 쓰기, 아니면 undefined
 */
function statusArgument(node: ts.Node, redirectTakesStatus = true): StatusWrite | undefined {
  if (ts.isCallExpression(node)) {
    const callee = memberOf(unwrap(node.expression));
    if (callee === undefined) return undefined;
    if (callee.name === undefined) return { receiver: callee.object, value: node.arguments[0], proven: false };
    if (STATUS_CALLS.has(callee.name)) return { receiver: callee.object, value: node.arguments[0], proven: true };
    if (callee.name === 'redirect') return { receiver: callee.object, value: redirectTakesStatus ? redirectStatus(node.arguments) : undefined, proven: true };
    return node.arguments[0] === undefined ? undefined : reboundStatusCall(callee, node.arguments);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const target = memberOf(unwrap(node.left));
    if (target === undefined) return undefined;
    if (target.name === undefined) return { receiver: target.object, value: node.right, proven: false };
    if (STATUS_PROPERTIES.has(target.name)) return { receiver: target.object, value: node.right, proven: true };
  }
  return undefined;
}

/**
 * Express `res.redirect()`가 보내는 상태 값 식이다. 인자가 하나면 기본 302이고, 둘이면 상태 코드가 앞이다
 * (`res.redirect(404, '/gone')`은 404를 보낸다). Express 4는 뒤에 쓴 상태(`res.redirect('/gone', 404)`)도 받는다. 예전에는 인자
 * 수와 상관없이 404가 아닌 상태로 봤다(재검토 5차 H1).
 *
 * @param args 호출 인자
 * @returns 상태 값 식, 기본 상태면 undefined
 */
function redirectStatus(args: readonly ts.Expression[]): ts.Expression | undefined {
  const [first, second] = args;
  if (first === undefined || second === undefined) return undefined;
  const head = unwrap(first);
  return ts.isStringLiteralLike(head) || ts.isTemplateExpression(head) ? second : first;
}

/**
 * `res.status.call(out, 404)`·`res.status.apply(out, [404])`를 `out`에 쓰는 확정하지 못한 상태 쓰기로 읽는다.
 *
 * @param callee 호출 대상(`<멤버>.call`)
 * @param args 인자
 * @returns 상태 쓰기, 그 모양이 아니면 undefined
 */
function reboundStatusCall(callee: { object: ts.Expression; name: string | undefined }, args: readonly ts.Expression[]): StatusWrite | undefined {
  if (callee.name !== 'call' && callee.name !== 'apply') return undefined;
  const method = memberOf(unwrap(callee.object));
  if (method === undefined || (method.name !== undefined && !STATUS_CALLS.has(method.name))) return undefined;
  const receiver = args[0] as ts.Expression;
  if (callee.name === 'call') return { receiver, value: args[1], proven: false };
  const list = args[1] === undefined ? undefined : unwrap(args[1]);
  return { receiver, value: list !== undefined && ts.isArrayLiteralExpression(list) ? list.elements[0] : args[1], proven: false };
}

/**
 * 상태 값 식이 가질 수 있는 상태다. 리터럴 `404`만 404이고, 식 안에 `404`가 있으면(`found ? 200 : 404`) 둘 다 가능하다.
 *
 * @param value 상태 값
 * @returns 상태 비트
 */
function valueBits(value: ts.Expression | undefined): number {
  if (value === undefined) return OTHER;
  const node = unwrap(value);
  if (ts.isNumericLiteral(node)) return node.text === '404' ? NOT_FOUND : OTHER;
  let mentions = false;
  const visit = (child: ts.Node): void => {
    if (ts.isNumericLiteral(child) && child.text === '404') mentions = true;
    else if (!mentions) ts.forEachChild(child, visit);
  };
  visit(node);
  return mentions ? NOT_FOUND | OTHER : OTHER;
}

/** break·continue가 모이는 곳이다(반복문·switch 하나). */
interface JumpTarget {
  breaks: number;
  continues: number;
  readonly loop: boolean;
}

/**
 * 함수 하나의 상태 흐름이다. 상태는 "지금까지 마지막으로 쓴 상태"의 가능한 집합(비트)이고, 0은 닿지 않는 자리다.
 * 문장을 구조대로 따라가며 return과 본문 끝의 상태를 `exits`에 모은다.
 */
class StatusFlow {
  /** 응답하는 함수들의 종료 지점에서 가능한 상태의 합집합 */
  private exits = 0;
  /** 지금 따라가는 함수 자신의 return 지점 상태 */
  private returns = 0;
  /** 응답 객체를 직접 쓰는 함수가 둘 이상 겹쳤는지(바깥 함수의 종료가 응답인지 알 수 없다) */
  private layered = false;
  /** 404일 수 있는 쓰기가 하나라도 있었는지 */
  private notFoundWritten = false;
  /** 값을 확정하지 못한 404 쓰기(`cond ? 404 : 200`)가 있었는지 */
  private mixedValue = false;
  /** 응답 객체가 다른 곳으로 넘어갔는지(넘겨받은 쪽이 상태를 바꿀 수 있다) */
  private escaped = false;
  /** 이 함수가 스스로 응답하는 자리에 닿았는지(전송, 상태 쓰기, Koa 본문 대입, 스트림 연결) */
  private responded = false;
  /** `throw`에 닿았는지(응답 상태는 오류 처리기가 정한다) */
  private thrown = false;
  /** 증명에 넣지 못한 구조(finally의 상태 쓰기)가 있었는지 */
  private unmodeled = false;
  /** 분석 중인 함수가 응답 객체를 직접 썼는지(함수마다) */
  private touched = false;
  private readonly jumps: JumpTarget[] = [];
  /** 판정하는 함수의 본문(안쪽 함수가 들어올 때 바깥에서 쓸 수 있는 상태를 구한다) */
  private root: ts.Node | undefined;
  /** 응답 객체를 가리키는 이름(매개변수와 다시 대입하지 않는 지역 별칭)이다. */
  private readonly responses: ReadonlySet<string>;
  /** `redirect()`가 헤더를 바로 보내는지(Express는 보내고 Koa는 상태만 정한다) */
  private readonly redirectSends: boolean;

  /**
   * @param response 응답 매개변수 이름
   * @param responses 응답 객체를 가리키는 이름(매개변수 포함)
   * @param redirectSends `redirect()`가 헤더를 바로 보내면 true
   */
  constructor(response: string, responses: ReadonlySet<string> = new Set([response]), redirectSends = true) {
    this.responses = responses;
    this.redirectSends = redirectSends;
  }

  /**
   * 함수 전체를 따라가 판정한다.
   *
   * @param body 본문
   * @returns 판정
   */
  verdict(body: ts.Node): FallbackVerdict {
    this.root = body;
    this.runFunction(body, UNSET);
    // 응답 객체가 따라가지 못하는 곳(재대입하는 변수, 조건식, 다른 함수)으로 넘어갔고 본문에 404 쓰기 모양이 있으면, 그 쓰기가
    // 응답의 상태일 수 있다. 예전에는 `const out = res; out.status(404).end()`를 정상 응답으로 보고 끝이 열린 ANY를 냈다.
    // 스스로 응답한 자리가 없이 `throw`하거나(`throw new NotFoundError()`) 응답 객체를 넘겼으면(`sendNotFound(res)`) 404일 수 있다.
    // 예전에는 본문에 404 쓰기 모양이 없다는 이유로 정상 응답으로 보고 끝이 열린 ANY를 냈다(리뷰 H-2).
    if (!this.notFoundWritten) {
      const delegated = !this.responded && (this.escaped || this.thrown);
      return delegated || (this.escaped && mentionsNotFoundWrite(body)) ? 'unclear' : 'responds';
    }
    if (this.escaped || this.unmodeled || this.exits === 0) return 'unclear';
    if (this.exits === NOT_FOUND) return 'not-found';
    // 404가 아닌 종료가 분명히 있으면 정상 응답도 하는 처리기다. 값이 갈리는 쓰기(`cond ? 404 : 200`)나, 응답을 안쪽 함수에
    // 맡긴 바깥 함수의 종료처럼 실제 응답인지 모르는 종료가 섞이면 증명하지 못한다.
    return this.mixedValue || this.layered ? 'unclear' : 'responds';
  }

  /**
   * 응답 객체를 이름으로 받지 않는 함수가 `throw`로 끝나는지 본다.
   *
   * @param body 본문
   * @param onSomePath 한 경로만 `throw`해도 true로 볼지(응답 객체를 아예 받지 않아 다른 경로도 응답할 수 없을 때)
   * @returns 그렇다면 true
   */
  endsByThrowing(body: ts.Node, onSomePath: boolean): boolean {
    const end = ts.isBlock(body) ? this.statements(body.statements, UNSET) : this.expression(body, UNSET);
    return this.thrown && (onSomePath || (end | this.returns) === 0);
  }

  /**
   * 함수 본문 하나를 따라가 종료 상태를 모은다. 응답 객체를 직접 쓰지 않은 함수의 종료는 응답이 아니므로 세지 않는다
   * (`(req, res) => { find().then(() => res.status(404).end()); }`의 바깥 함수).
   *
   * @param body 본문
   * @param entry 들어올 때의 상태
   */
  private runFunction(body: ts.Node, entry: number): void {
    const outer = { touched: this.touched, returns: this.returns, jumps: this.jumps.splice(0) };
    this.touched = false;
    this.returns = 0;
    const end = ts.isBlock(body) ? this.statements(body.statements, entry) : this.expression(body, entry);
    if (this.touched) {
      if (this.exits !== 0) this.layered = true;
      // 종료 지점의 응답 상태는 이미 보낸 상태이거나, 아직 보내지 않았다면 마지막으로 쓴 상태다.
      const reached = this.returns | end;
      this.exits |= (reached & PENDING) | ((reached >> SENT_SHIFT) & PENDING);
    }
    this.touched = outer.touched;
    this.returns = outer.returns;
    this.jumps.push(...outer.jumps);
  }

  /**
   * 문장 목록을 차례로 따라간다.
   *
   * @param statements 문장 목록
   * @param state 들어올 때의 상태
   * @returns 끝의 상태(0이면 끝에 닿지 않는다)
   */
  private statements(statements: readonly ts.Statement[], state: number): number {
    let current = state;
    for (const statement of statements) {
      if (current === 0) break;
      current = this.statement(statement, current);
    }
    return current;
  }

  /**
   * 문장 하나를 따라간다.
   *
   * @param node 문장
   * @param state 들어올 때의 상태
   * @returns 문장 뒤의 상태
   */
  private statement(node: ts.Statement, state: number): number {
    if (ts.isBlock(node)) return this.statements(node.statements, state);
    if (ts.isIfStatement(node)) {
      const tested = this.expression(node.expression, state);
      return this.statement(node.thenStatement, tested) | (node.elseStatement === undefined ? tested : this.statement(node.elseStatement, tested));
    }
    if (ts.isReturnStatement(node)) {
      this.returns |= node.expression === undefined ? state : this.expression(node.expression, state);
      return 0;
    }
    if (ts.isThrowStatement(node)) {
      this.expression(node.expression, state);
      this.thrown = true;
      return 0;
    }
    if (ts.isBreakStatement(node) || ts.isContinueStatement(node)) return this.jump(node, state);
    if (ts.isSwitchStatement(node)) return this.switchStatement(node, state);
    if (ts.isIterationStatement(node, false)) return this.loop(node, state);
    if (ts.isTryStatement(node)) return this.tryStatement(node, state);
    if (ts.isLabeledStatement(node)) return this.statement(node.statement, state);
    return this.expression(node, state);
  }

  /**
   * break·continue를 가장 가까운 대상에 모은다. 레이블로 건너뛰는 흐름은 따라가지 않고 증명에서 뺀다.
   *
   * @param node 문장
   * @param state 상태
   * @returns 0(뒤 문장에 닿지 않는다)
   */
  private jump(node: ts.BreakStatement | ts.ContinueStatement, state: number): number {
    if (node.label !== undefined) {
      this.unmodeled = true;
      return 0;
    }
    const target = ts.isBreakStatement(node) ? this.jumps.at(-1) : this.jumps.findLast((candidate) => candidate.loop);
    if (target !== undefined && ts.isBreakStatement(node)) target.breaks |= state;
    else if (target !== undefined) target.continues |= state;
    return 0;
  }

  /**
   * switch를 따라간다. 어느 절로든 들어갈 수 있고 절 끝은 다음 절로 흘러간다.
   *
   * @param node switch 문
   * @param state 들어올 때의 상태
   * @returns 문장 뒤의 상태
   */
  private switchStatement(node: ts.SwitchStatement, state: number): number {
    const tested = this.expression(node.expression, state);
    const target: JumpTarget = { breaks: 0, continues: 0, loop: false };
    this.jumps.push(target);
    let fallthrough = 0;
    let hasDefault = false;
    for (const clause of node.caseBlock.clauses) {
      if (ts.isDefaultClause(clause)) hasDefault = true;
      else this.expression(clause.expression, tested);
      fallthrough = this.statements(clause.statements, tested | fallthrough);
    }
    this.jumps.pop();
    return fallthrough | target.breaks | (hasDefault ? 0 : tested);
  }

  /**
   * 반복문을 따라간다. 본문은 0번 이상 돌 수 있으므로 상태가 더 늘지 않을 때까지 되풀이한다(비트 셋이라 곧 멈춘다).
   *
   * `for await (… of …)`는 돌 때마다, 그리고 끝날 때도 다음 값을 기다린다: `await`와 같은 중단 지점이다. 예전에는 `await` 식만
   * 보아 `res.status(404).sendFile(path); for await (const _ of [done]) {} res.status(200);`의 뒤 쓰기를 같은 틱의 쓰기로 읽고
   * 실제 404를 200으로 확정했다(재검토 6차 H1).
   *
   * @param node 반복문
   * @param state 들어올 때의 상태
   * @returns 문장 뒤의 상태
   */
  private loop(node: ts.IterationStatement, state: number): number {
    const target: JumpTarget = { breaks: 0, continues: 0, loop: true };
    const waits = ts.isForOfStatement(node) && node.awaitModifier !== undefined;
    this.jumps.push(target);
    let entry = state;
    for (;;) {
      let head = entry;
      ts.forEachChild(node, (child) => {
        if (child !== node.statement) head = this.expression(child, head);
      });
      if (waits) head = untimed(head);
      const after = this.statement(node.statement, head) | target.continues | head;
      if ((after | entry) === entry) break;
      entry |= after;
    }
    this.jumps.pop();
    return entry | target.breaks;
  }

  /**
   * try를 따라간다. catch는 try 안 어느 지점에서든 들어올 수 있다. finally가 상태를 쓰면 증명에 넣지 않는다.
   *
   * @param node try 문
   * @param state 들어올 때의 상태
   * @returns 문장 뒤의 상태
   */
  private tryStatement(node: ts.TryStatement, state: number): number {
    const tried = this.statements(node.tryBlock.statements, state);
    const caught = node.catchClause === undefined ? 0
      : this.statements(node.catchClause.block.statements, state | tried | this.writtenBits(node.tryBlock));
    const after = tried | caught;
    if (node.finallyBlock === undefined) return after;
    if (this.writtenBits(node.finallyBlock) !== 0) this.unmodeled = true;
    // 앞이 모두 return·throw로 끝나도 finally는 돈다(응답 객체를 넘기는지 보려고 따라간다). 그때는 뒤 문장에 닿지 않는다.
    const finished = this.statements(node.finallyBlock.statements, after === 0 ? state : after);
    return after === 0 ? 0 : finished;
  }

  /**
   * 노드 안(안쪽 함수 제외)의 응답 상태 쓰기가 만들 수 있는 상태를 모은다.
   *
   * @param node 노드
   * @returns 상태 비트
   */
  private writtenBits(node: ts.Node): number {
    let bits = 0;
    const visit = (child: ts.Node): void => {
      if (ts.isFunctionLike(child)) return;
      const written = statusArgument(child, this.redirectSends);
      if (written !== undefined && written.proven && this.isResponse(written.receiver)) bits |= valueBits(written.value);
      ts.forEachChild(child, visit);
    };
    visit(node);
    return bits;
  }

  /**
   * 식(또는 문장으로 분류하지 않은 노드)을 평가 순서대로 따라간다.
   *
   * @param node 노드
   * @param state 들어올 때의 상태
   * @returns 평가 뒤의 상태
   */
  private expression(node: ts.Node, state: number): number {
    if (ts.isFunctionLike(node)) return this.nestedFunction(node, state);
    if (ts.isConditionalExpression(node)) {
      const tested = this.expression(node.condition, state);
      return this.expression(node.whenTrue, tested) | this.expression(node.whenFalse, tested);
    }
    if (ts.isBinaryExpression(node) && isShortCircuit(node.operatorToken.kind)) {
      const left = this.expression(node.left, state);
      return left | this.expression(node.right, left);
    }
    if (ts.isAwaitExpression(node) || ts.isYieldExpression(node) || isAwaitUsing(node)) {
      let waited = state;
      ts.forEachChild(node, (child) => { waited = this.expression(child, waited); });
      return untimed(waited);
    }
    const written = statusArgument(node, this.redirectSends);
    if (written !== undefined) {
      const direct = this.isResponse(written.receiver);
      if (direct && written.proven) return this.write(node, written.value, state);
      // 응답 객체일 수 있는 수신자(무엇을 돌려주는지 모르는 메서드의 결과, 계산한 키, `.call`)에 404를 쓰는 모양이면 응답의 상태일
      // 수 있다. 증명하지 못하므로 미확정으로 남긴다(예전에는 응답과 무관하다고 보고 끝이 열린 ANY를 냈다).
      if (direct || mayBeResponseChain(written.receiver, this.responses)) {
        if ((valueBits(written.value) & NOT_FOUND) !== 0) this.notFoundWritten = true;
        // 404가 아닌 값이어도 어느 멤버를 부르는지 모르는 쓰기는 앞에서 쓴 404를 다른 상태로 되돌릴 수 있다
        // (`res.status(404)[k](200).end()`). 예전에는 이 쓰기를 건너뛰어 실제 200인 처리기를 404로 보고 뺐다(재검토 4차 H1).
        this.unmodeled = true;
      }
    } else if (this.sends(node, SENDING_CALLS)) return this.send(node, state);
    else if (this.sends(node, DEFERRED_SENDING_CALLS)) return this.sendLater(node as ts.CallExpression, state);
    if (this.respondsIndirectly(node)) this.responded = true;
    if (ts.isIdentifier(node) && this.responses.has(node.text) && !isPropertyNamePosition(node)) return this.use(node, state);
    let current = state;
    ts.forEachChild(node, (child) => { current = this.expression(child, current); });
    return current;
  }

  /**
   * 상태 쓰기나 전송 메서드 호출은 아니지만 이 함수가 응답한다고 볼 노드인지 본다: Koa `ctx.body = …`, 스트림을 응답에 잇는
   * `stream.pipe(res)`·`pipeline(stream, res)`, `res.end.call(res)`.
   *
   * @param node 노드
   * @returns 그렇다면 true
   */
  private respondsIndirectly(node: ts.Node): boolean {
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const target = memberOf(unwrap(node.left));
      return !this.redirectSends && target?.name === 'body' && this.isResponse(target.object);
    }
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    const member = memberOf(callee);
    const name = member === undefined ? (ts.isIdentifier(callee) ? callee.text : undefined) : member.name;
    if (name === 'pipe' || name === 'pipeline') return node.arguments.some((argument) => this.isResponse(argument));
    const rebound = member !== undefined && (name === 'call' || name === 'apply') ? memberOf(unwrap(member.object)) : undefined;
    return rebound?.name !== undefined && SENDING_CALLS.has(rebound.name) && this.isResponse(rebound.object);
  }

  /**
   * 응답 상태 쓰기를 반영한다. 수신자와 인자를 먼저 평가한 뒤 상태가 쓴 값으로 바뀐다.
   *
   * @param node 쓰기 노드
   * @param value 상태 값
   * @param state 들어올 때의 상태
   * @returns 쓴 뒤의 상태
   */
  private write(node: ts.Node, value: ts.Expression | undefined, state: number): number {
    let current = state;
    ts.forEachChild(node, (child) => { current = this.expression(child, current); });
    if (current === 0) return 0;
    this.responded = true;
    const sent = current & ~PENDING;
    // 헤더를 이미 보낸 경로에서는 상태 쓰기가 보낸 상태를 바꾸지 못한다. 모든 경로가 그렇다면 이 쓰기는 없는 것과 같다.
    if ((current & PENDING) === 0) return sent;
    // 나중에 보내는 호출 뒤에 이벤트 루프를 거쳤으면 그 호출이 헤더를 이미 보냈는지 모른다: 이 쓰기가 닿는지 증명하지 못한다.
    if ((current & UNTIMED) !== 0) this.unmodeled = true;
    const bits = valueBits(value);
    if ((bits & NOT_FOUND) !== 0) this.notFoundWritten = true;
    if (bits === (NOT_FOUND | OTHER)) this.mixedValue = true;
    return this.sendsWith(node) ? sent | (bits << SENT_SHIFT) : sent | bits;
  }

  /**
   * 상태 쓰기 노드가 상태를 쓰면서 헤더도 보내는 호출인지 본다(`sendStatus(n)`·`writeHead(n)`·Express `redirect()`).
   *
   * @param node 상태 쓰기 노드
   * @returns 헤더도 보내면 true
   */
  private sendsWith(node: ts.Node): boolean {
    if (!ts.isCallExpression(node)) return false;
    const name = memberOf(unwrap(node.expression))?.name;
    return name !== undefined && (SENDING_CALLS.has(name) || (name === 'redirect' && this.redirectSends));
  }

  /**
   * 노드가 응답 객체에 부른, 상태를 쓰지 않고 헤더를 보내는 호출인지 본다(`res.end()`, `res.type('txt').send(…)`).
   *
   * @param node 노드
   * @param names 헤더를 보내는 메서드 이름
   * @returns 그렇다면 true
   */
  private sends(node: ts.Node, names: ReadonlySet<string>): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = memberOf(unwrap(node.expression));
    return callee !== undefined && callee.name !== undefined && names.has(callee.name) && this.isResponse(callee.object);
  }

  /**
   * 헤더를 나중에 보내는 호출을 반영한다. 상태는 고정되지 않고, 이 뒤에 이벤트 루프를 거친 쓰기가 닿는지 모른다는 표시만 남긴다.
   * 마지막 인자가 함수면 콜백이다: 콜백을 준 `render(view, cb)`는 아무것도 보내지 않고(콜백이 직접 보낸다),
   * `sendFile(path, cb)`의 콜백은 전송이 끝나거나 실패한 뒤에 불린다 — 콜백 안의 쓰기는 안쪽 함수 규칙이 따로 따진다.
   *
   * @param node 호출 노드
   * @param state 들어올 때의 상태
   * @returns 호출 뒤의 상태
   */
  private sendLater(node: ts.CallExpression, state: number): number {
    const callee = memberOf(unwrap(node.expression));
    const last = node.arguments.at(-1);
    const callback = last !== undefined && ts.isFunctionLike(unwrap(last));
    let current = this.expression(node.expression, state);
    // 콜백은 호출이 시작된 뒤에 불리므로 나머지 인자를 본 다음, 나중에 보내는 표시를 단 상태로 들어간다.
    for (const argument of node.arguments) if (argument !== last || !callback) current = this.expression(argument, current);
    const sendsItself = !(callback && callee?.name === 'render');
    const after = current === 0 || !sendsItself ? current : current | LATER;
    if (sendsItself) this.responded = true;
    if (callback) this.expression(last!, after);
    return after;
  }

  /**
   * 헤더를 보내는 호출을 반영한다. 수신자와 인자를 먼저 평가한 뒤, 아직 보내지 않은 상태가 보낸 상태로 고정된다.
   *
   * @param node 호출 노드
   * @param state 들어올 때의 상태
   * @returns 보낸 뒤의 상태
   */
  private send(node: ts.Node, state: number): number {
    let current = state;
    ts.forEachChild(node, (child) => { current = this.expression(child, current); });
    this.responded = true;
    return (current & ~PENDING) | ((current & PENDING) << SENT_SHIFT);
  }

  /**
   * 응답 객체 식별자 하나를 본다. 속성 접근·호출의 수신자가 아니면 다른 곳으로 넘어간 것이다.
   *
   * @param node 식별자
   * @param state 상태
   * @returns 상태(그대로)
   */
  private use(node: ts.Identifier, state: number): number {
    this.touched = true;
    const parent = node.parent;
    const isReceiver = parent !== undefined && (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === node;
    if (isReceiver ? this.chainResultKept(node) : !this.declaresAlias(node)) this.escaped = true;
    return state;
  }

  /**
   * 응답 이름에서 시작한 체인(`res.custom()`, `res.type('x')`)의 결과가 응답 객체일 수 있는데 다른 이름·값으로 넘어가는지 본다.
   * 별칭 선언의 초기값과, 값을 버리는 자리(식 문장·return·await·void)는 넘어간 것이 아니다. 조회 메서드(`res.get('x')`)의
   * 결과는 응답 객체가 아니다.
   *
   * @param root 체인의 뿌리(응답 이름)
   * @returns 넘어가면 true
   */
  private chainResultKept(root: ts.Identifier): boolean {
    let top: ts.Node = root;
    let lastCall: string | undefined;
    let endsWithCall = false;
    for (;;) {
      const parent: ts.Node | undefined = top.parent;
      if (parent === undefined) return false;
      const member = memberOf(parent);
      if (member !== undefined && member.object === top) {
        lastCall = member.name;
        endsWithCall = false;
        top = parent;
      } else if (ts.isCallExpression(parent) && parent.expression === top) {
        endsWithCall = true;
        top = parent;
      } else if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent)) top = parent;
      else break;
    }
    // 마지막이 호출이 아니면(`res.headersSent`, `res.locals`) 응답 객체에 달린 다른 값이다. 다만 Koa의 `ctx.res`·`ctx.response`는
    // 응답 객체라 값으로 넘기면(`render(ctx.res)`) 넘어간 것이다.
    if (!endsWithCall && top !== root && this.isResponse(top as ts.Expression)) {
      return !(ts.isVariableDeclaration(top.parent) && ts.isIdentifier(top.parent.name) && this.responses.has(top.parent.name.text));
    }
    if (!endsWithCall || (lastCall !== undefined && VALUE_CALLS.has(lastCall))) return false;
    const holder = top.parent;
    if (ts.isVariableDeclaration(holder)) return !(ts.isIdentifier(holder.name) && this.responses.has(holder.name.text));
    if (ts.isBinaryExpression(holder) && holder.operatorToken.kind === ts.SyntaxKind.EqualsToken && holder.right === top) return true;
    // 응답 객체를 돌려주는 체인을 다른 함수에 넘기면(`missing(res.type('txt'))`) `missing(res)`와 같다. 예전에는 변수에 담을 때만
    // 넘어간 것으로 봐서 그 함수가 404를 써도 정상 응답으로 읽었다. 체인이 이미 헤더를 보냈으면 받은 쪽이 상태를 바꾸지 못한다.
    return isHandedOver(top) && this.isResponse(top as ts.Expression) && !sendsInChain(top as ts.Expression);
  }

  /**
   * 식별자가 응답 별칭 선언의 초기값(`const out = res`)이거나 그 선언의 이름인지 본다. 그 자리는 다른 곳으로 넘기는 것이 아니다.
   *
   * @param node 응답 이름 식별자
   * @returns 별칭 선언의 일부면 true
   */
  private declaresAlias(node: ts.Identifier): boolean {
    let current: ts.Node = node;
    while (ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isNonNullExpression(current.parent) || ts.isSatisfiesExpression(current.parent)) current = current.parent;
    const parent = current.parent;
    return ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) && this.responses.has(parent.name.text);
  }

  /**
   * 안쪽 함수를 따라간다. 언제 불릴지 모르므로 들어올 때의 상태는 지금 상태와 바깥에서 쓸 수 있는 상태의 합집합이다.
   * 같은 이름의 매개변수로 응답 객체를 가리면 그 함수는 응답과 무관하다.
   *
   * @param node 함수
   * @param state 지금 상태
   * @returns 지금 상태(안쪽 함수 정의는 바깥 흐름을 바꾸지 않는다)
   */
  private nestedFunction(node: ts.SignatureDeclaration, state: number): number {
    const body = (node as { body?: ts.Node }).body;
    if (body === undefined || node.parameters.some((parameter) => [...this.responses].some((name) => bindsName(parameter.name, name)))) return state;
    this.runFunction(body, untimed(state) | this.writtenBits(this.root ?? body));
    return state;
  }

  /**
   * 수신자가 응답 객체 자신인지 본다(`res`, 별칭 `out`, `res.type('txt')`, `ctx.response`). 예전에는 응답 이름에서 시작하는
   * 모든 속성 접근을 응답 객체로 봐서 `res.locals.status = 404`를 응답 상태 쓰기로 셌다.
   *
   * @param receiver 수신자 식
   * @returns 그렇다면 true
   */
  private isResponse(receiver: ts.Expression): boolean {
    return isResponseExpression(receiver, this.responses);
  }
}

/**
 * 식의 값이 다른 함수로 넘어가는 자리에 있는지 본다: 호출·`new`의 인자이거나, 인자가 될 배열 원소·객체 속성 값이다. 값을 고르는
 * 갈래(`c ? res.type('a') : out`, `x && res.type('a')`)와 펼침은 감싼 자리로 본다.
 *
 * @param node 식
 * @returns 넘어가면 true
 */
function isHandedOver(node: ts.Node): boolean {
  let current = node;
  for (;;) {
    const { parent } = current;
    if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) return parent.expression !== current;
    if (ts.isArrayLiteralExpression(parent) || ts.isPropertyAssignment(parent)) return true;
    const passes = ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isNonNullExpression(parent) || ts.isSatisfiesExpression(parent)
      || ts.isSpreadElement(parent) || (ts.isConditionalExpression(parent) && parent.condition !== current)
      || (ts.isBinaryExpression(parent) && (isShortCircuit(parent.operatorToken.kind) || (parent.operatorToken.kind === ts.SyntaxKind.CommaToken && parent.right === current)));
    if (!passes) return false;
    current = parent;
  }
}

/**
 * 응답 체인 안에 헤더를 바로 보내는 호출이 있는지 본다(`res.status(404).end()`).
 *
 * @param chain 응답 객체로 풀리는 체인
 * @returns 있으면 true
 */
function sendsInChain(chain: ts.Expression): boolean {
  for (let node = unwrap(chain); ;) {
    const member = memberOf(ts.isCallExpression(node) ? unwrap(node.expression) : node);
    if (member === undefined) return false;
    if (ts.isCallExpression(node) && member.name !== undefined && SENDING_CALLS.has(member.name)) return true;
    node = unwrap(member.object);
  }
}

/**
 * 노드가 `await using` 선언 목록인지 본다. 범위를 나갈 때 정리를 기다리므로 `await`와 같은 중단 지점으로 센다(선언한 자리에서
 * 미리 센다: 그 뒤의 쓰기가 전송보다 먼저인지 모른다는 쪽으로만 틀린다).
 *
 * @param node 노드
 * @returns 맞으면 true
 */
function isAwaitUsing(node: ts.Node): boolean {
  return ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing;
}

/**
 * 제어가 이벤트 루프로 돌아간 뒤의 상태다. 나중에 보내는 호출이 시작된 경로는 헤더가 이미 나갔는지 모르게 된다.
 *
 * @param state 상태
 * @returns 표시를 더한 상태
 */
function untimed(state: number): number {
  return (state & LATER) !== 0 ? state | UNTIMED : state;
}

/**
 * 식별자가 값 참조가 아니라 속성 이름 자리에 있는지 본다(`box.res`, `{ res: 1 }`, `{ res: local }` 구조 분해의 키).
 *
 * @param node 식별자
 * @returns 속성 이름 자리면 true
 */
function isPropertyNamePosition(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isPropertyAccessExpression(parent) || ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) {
    return parent.name === node;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

/**
 * 바인딩 이름이 주어진 이름을 선언하는지 본다(구조 분해 포함).
 *
 * @param name 바인딩 이름
 * @param text 찾는 이름
 * @returns 선언하면 true
 */
function bindsName(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => !ts.isOmittedExpression(element) && bindsName(element.name, text));
}

/**
 * 오른쪽을 경우에 따라서만 평가하는 연산자(`&&`·`||`·`??`와 그 대입형)인지 본다.
 *
 * @param kind 연산자
 * @returns 그렇다면 true
 */
function isShortCircuit(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken
    || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken;
}
