/**
 * 라우트 등록의 핸들러 인자를 tsograph 심볼 id(`symbol.usr`)로 옮긴다.
 *
 * usr는 핸들러 함수 **본문 코드가 속하는 그래프 노드**다(`src/graph/symbol-ids.ts`의 `scopeIdOf`). 그래서 이름 있는
 * 함수·메서드·`const h = () => …`는 그 선언 id가 되고, 등록 호출에 바로 넘긴 인라인 함수(감싼 `asyncHandler(fn)`
 * 포함)는 인라인 콜백 id가 된다(`src/app.ts#<module>.app.get("/x")`). 인라인 함수가 자기 노드를 얻지 못해 본문이
 * 감싼 선언(또는 모듈 스코프)에 귀속하는 경우 — 계산된 이름 멤버 안, 호출 인자가 아닌 자리(옵션 객체의 `handler:`) —
 * 만 `inline`으로 표시해 호출자가 `framework-dispatch-unmodeled:` 한계로 알린다.
 *
 * `mayCallNext`는 핸들러가 요청을 다음 등록으로 넘길 수 있는지다. `next` 자리의 매개변수(Express 셋째, Hono·Koa 둘째)나
 * 나머지 매개변수가 있거나 함수를 찾지 못하면 true다. 이런 등록에는 `order`를 싣지 않는다(isthmus 계약).
 */

import ts from 'typescript';

import { scopeIdOf } from '../../graph/symbol-ids.ts';
import type { Frame, HandlerInfo } from './router-model.ts';
import { resolveAlias, symbolAt, unwrap } from './symbols.ts';
import { findBinding } from './value-resolver.ts';

/** 핸들러 추적 최대 깊이다. */
const MAX_HANDLER_DEPTH = 8;

/** 핸들러 해석에 필요한 환경이다. */
export interface HandlerEnvironment {
  readonly checker: ts.TypeChecker;
  /** 프로젝트 파일이면 기준 경로 */
  pathOf(sourceFile: ts.SourceFile): string | undefined;
}

/** 찾은 핸들러 함수다. */
interface FoundFunction {
  readonly node: ts.SignatureDeclaration & { readonly body?: ts.Node | undefined };
  /** 등록 호출 인자에 바로 쓴 함수 식, 또는 그 인자인 감싼 호출(`asyncHandler(…)`)에 바로 쓴 함수 식이면 true(이름 참조는 false) */
  readonly inline: boolean;
}

/**
 * 핸들러 식을 해석한다.
 *
 * @param environment 환경
 * @param expression 핸들러 식
 * @param frame 프레임
 * @param nextParameterIndex `next`가 오는 매개변수 위치(0부터)
 * @param call 등록 호출(인라인·외부 핸들러의 이름에 쓴다)
 * @returns 핸들러 정보
 */
export function resolveHandler(environment: HandlerEnvironment, expression: ts.Expression, frame: Frame, nextParameterIndex: number, call: ts.Node): HandlerInfo {
  const found = findFunction(environment, expression, frame, true, 0);
  const path = found === undefined ? undefined : environment.pathOf(found.node.getSourceFile());
  if (found === undefined || path === undefined || found.node.body === undefined) {
    const callPath = environment.pathOf(call.getSourceFile()) ?? call.getSourceFile().fileName;
    return { usr: undefined, qualifiedName: scopeIdOf(call, callPath), inline: false, mayCallNext: true };
  }
  const usr = scopeIdOf(found.node.body, path);
  const sharesEnclosingNode = found.inline && usr === scopeIdOf(found.node, path);
  return { usr, qualifiedName: usr, inline: sharesEnclosingNode, mayCallNext: mayCallNext(found.node, nextParameterIndex) };
}

/**
 * 핸들러 식이 가리키는 함수를 찾는다.
 *
 * @param environment 환경
 * @param expression 식
 * @param frame 프레임
 * @param direct 등록 호출 인자에 바로 쓴 식인지
 * @param depth 추적 깊이
 * @returns 함수 또는 undefined
 */
function findFunction(environment: HandlerEnvironment, expression: ts.Expression, frame: Frame | undefined, direct: boolean, depth: number): FoundFunction | undefined {
  if (depth > MAX_HANDLER_DEPTH) return undefined;
  const node = unwrap(expression);
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return { node, inline: direct };
  if (ts.isCallExpression(node)) return wrappedFunction(environment, node, frame, depth);
  if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) return referencedFunction(environment, node, frame, depth);
  return undefined;
}

/**
 * `wrap(fn)`·`fn.bind(x)` 같은 감싼 핸들러에서 안쪽 함수를 찾는다. 함수형 인자 중 마지막 것을 쓴다
 * (`asyncHandler(fn)`·`withAuth(opts, fn)`). 감싼 함수는 받은 핸들러를 그대로 부른다고 본다(문서화한 가정).
 *
 * @param environment 환경
 * @param call 호출 식
 * @param frame 프레임
 * @param depth 추적 깊이
 * @returns 함수 또는 undefined
 */
function wrappedFunction(environment: HandlerEnvironment, call: ts.CallExpression, frame: Frame | undefined, depth: number): FoundFunction | undefined {
  if (ts.isPropertyAccessExpression(call.expression) && call.expression.name.text === 'bind') {
    return findFunction(environment, call.expression.expression, frame, false, depth + 1);
  }
  for (const argument of [...call.arguments].reverse()) {
    const found = findFunction(environment, argument, frame, false, depth + 1);
    if (found !== undefined) return { node: found.node, inline: found.inline || isInlineFunction(argument) };
  }
  return undefined;
}

/**
 * 인자 식이 바로 쓴 함수 식인지 본다.
 *
 * @param argument 인자
 * @returns 함수 식이면 true
 */
function isInlineFunction(argument: ts.Expression): boolean {
  const node = unwrap(argument);
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/**
 * 식별자·속성 접근이 가리키는 함수 선언을 찾는다.
 *
 * @param environment 환경
 * @param node 식별자 또는 속성 접근
 * @param frame 프레임
 * @param depth 추적 깊이
 * @returns 함수 또는 undefined
 */
function referencedFunction(environment: HandlerEnvironment, node: ts.Identifier | ts.PropertyAccessExpression, frame: Frame | undefined, depth: number): FoundFunction | undefined {
  const symbol = symbolAt(environment.checker, ts.isIdentifier(node) ? node : node.name);
  if (symbol === undefined) return undefined;
  const binding = frame === undefined ? undefined : findBinding(frame, symbol);
  if (binding?.expression !== undefined) return findFunction(environment, binding.expression, binding.frame, false, depth + 1);
  const declaration = resolveAlias(environment.checker, symbol).valueDeclaration;
  if (declaration === undefined) return undefined;
  if (ts.isFunctionDeclaration(declaration) || ts.isMethodDeclaration(declaration)) return { node: declaration, inline: false };
  const initializer = declarationInitializer(declaration);
  return initializer === undefined ? undefined : findFunction(environment, initializer, undefined, false, depth + 1);
}

/**
 * 변수·속성 선언의 초기값 식이다.
 *
 * @param declaration 선언
 * @returns 초기값 또는 undefined
 */
function declarationInitializer(declaration: ts.Declaration): ts.Expression | undefined {
  if ((ts.isVariableDeclaration(declaration) || ts.isPropertyDeclaration(declaration) || ts.isPropertyAssignment(declaration)) && declaration.initializer !== undefined) {
    return declaration.initializer;
  }
  if (ts.isExportAssignment(declaration)) return declaration.expression;
  return undefined;
}

/**
 * 함수가 `next`를 받을 수 있는지 본다: `next` 자리까지 매개변수가 있거나 나머지 매개변수가 있으면 true다.
 *
 * @param node 함수
 * @param nextParameterIndex `next` 위치
 * @returns 받을 수 있으면 true
 */
function mayCallNext(node: ts.SignatureDeclaration, nextParameterIndex: number): boolean {
  const parameters = node.parameters.filter((parameter) => !(ts.isIdentifier(parameter.name) && parameter.name.text === 'this'));
  return parameters.length > nextParameterIndex || parameters.some((parameter) => parameter.dotDotDotToken !== undefined);
}

/**
 * 함수가 "찾지 못함" 처리기인지 본다: 본문이 갈래 없이(if·switch·`?:`·단락 평가·반복문·try 없음) 404 상태를 쓴다
 * (`res.status(404)`, `res.sendStatus(404)`, `res.writeHead(404)`, `res.statusCode = 404`, `ctx.status = 404`, `ctx.throw(404)`).
 * 갈래가 있는 함수(`if (!found) { res.status(404).end(); return; } res.json(…)`)는 정상 응답도 하므로 처리기가 아니다 — 숫자
 * `404`가 본문에 있다는 것만으로 등록을 버리면 그 경로의 선언과 한계가 함께 사라진다.
 *
 * @param fn 함수
 * @returns 모든 응답이 404면 true
 */
export function respondsOnlyNotFound(fn: ts.SignatureDeclaration): boolean {
  const body = (fn as { body?: ts.Node }).body;
  if (body === undefined) return false;
  let sets = false;
  let branches = false;
  const visit = (node: ts.Node): void => {
    if (branches) return;
    if (node !== fn && ts.isFunctionLike(node)) return;
    if (ts.isIfStatement(node) || ts.isSwitchStatement(node) || ts.isConditionalExpression(node) || ts.isIterationStatement(node, false) || ts.isTryStatement(node)
      || (ts.isBinaryExpression(node) && isBranchingOperator(node.operatorToken.kind))) {
      branches = true;
      return;
    }
    if (isNotFoundStatus(node)) sets = true;
    ts.forEachChild(node, visit);
  };
  visit(body);
  return sets && !branches;
}

/**
 * 노드가 404 상태를 쓰는 식인지 본다(상태를 정하는 호출의 인자, 상태 속성에 대한 대입).
 *
 * @param node 노드
 * @returns 그렇다면 true
 */
function isNotFoundStatus(node: ts.Node): boolean {
  const isNotFound = (value: ts.Expression | undefined): boolean => value !== undefined && ts.isNumericLiteral(unwrap(value)) && (unwrap(value) as ts.NumericLiteral).text === '404';
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    return ['status', 'sendStatus', 'writeHead', 'throw'].includes(node.expression.name.text) && isNotFound(node.arguments[0]);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) {
    return ['status', 'statusCode'].includes(node.left.name.text) && isNotFound(node.right);
  }
  return false;
}

/**
 * 오른쪽을 경우에 따라서만 평가하는 연산자(`&&`·`||`·`??`와 그 대입형)인지 본다.
 *
 * @param kind 연산자
 * @returns 그렇다면 true
 */
function isBranchingOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken
    || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken;
}
