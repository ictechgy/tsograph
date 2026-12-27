/**
 * NestJS 추출이 데코레이터·설정 인자의 값을 읽는 공용 규칙이다.
 *
 * Nest 메타데이터는 실행 시점의 최종 값으로 정해진다. 그래서 "읽지 못함"을 "없음"으로 바꾸지 않도록 모든 조회를
 * 찾음·없음·모름 세 상태로 돌려준다: 축약 속성(`{ path }`), 문자열 키(`{ 'path': … }`), 전개(`{ ...base }`)를 실제 값으로
 * 풀고, 풀지 못한 전개·계산된 키·접근자·`__proto__`는 모름이다. 변수는 다시 대입하거나 속성·원소를 바꾼 흔적이 없을 때만
 * 초기값으로 읽는다({@link WriteIndex}).
 */

import ts from 'typescript';

import type { WriteIndex } from '../../scan/write-index.ts';
import type { NodeProject } from './node-project.ts';
import { declarationOf, resolveAlias, unwrap, valueSymbolAt } from './symbols.ts';

/** NestJS 추출 한 번이 함께 쓰는 문맥이다. */
export interface NestScan {
  readonly project: NodeProject;
  readonly checker: ts.TypeChecker;
  /** 분석할 소스(테스트 포함 여부를 반영한 목록) */
  readonly files: readonly ts.SourceFile[];
  /** 분석할 소스 전체의 쓰기·변형 색인 */
  readonly writes: WriteIndex;
}

/** 객체 리터럴 속성 조회 결과다. `unknown`은 속성이 있는지, 어떤 값인지 정하지 못했다는 뜻이다. */
export type OptionLookup = { readonly kind: 'found'; readonly expression: ts.Expression } | { readonly kind: 'absent' } | { readonly kind: 'unknown' };

/** 변수·전개를 따라가는 최대 깊이다(순환 참조 방지). */
const MAX_VALUE_DEPTH = 8;

/**
 * 식별자가 읽는 변수의 심볼이다(축약 속성의 이름은 같은 이름의 변수로, import 별칭은 원래 선언으로 푼다).
 *
 * @param scan 문맥
 * @param identifier 식별자
 * @returns 심볼 또는 undefined
 */
export function variableSymbol(scan: NestScan, identifier: ts.Identifier): ts.Symbol | undefined {
  const symbol = valueSymbolAt(scan.checker, identifier);
  return symbol === undefined ? undefined : resolveAlias(scan.checker, symbol);
}

/**
 * 식별자가 가리키는 변수의 값 식을 돌려준다. 다시 대입하지 않는 변수의 초기값, 또는 초기값 없이 선언하고 같은 블록에서
 * 한 번만 대입한 값만 인정한다.
 *
 * @param scan 문맥
 * @param identifier 식별자
 * @returns 값 식과 심볼, 정하지 못하면 undefined
 */
export function stableValue(scan: NestScan, identifier: ts.Identifier): { readonly expression: ts.Expression; readonly symbol: ts.Symbol } | undefined {
  const symbol = variableSymbol(scan, identifier);
  const declaration = symbol?.valueDeclaration;
  if (symbol === undefined || declaration === undefined || !ts.isVariableDeclaration(declaration) || !ts.isIdentifier(declaration.name)) return undefined;
  if (declaration.initializer === undefined) {
    const assigned = scan.writes.soleAssignment(symbol, identifier);
    return assigned === undefined ? undefined : { expression: assigned, symbol };
  }
  // 읽는 자리에서 초기값을 거쳤는지 모르는 `var`는 아직 `undefined`일 수 있다. 예전에는 초기값이 있기만 하면 읽어서,
  // `if (flag) { var extra = { controllers: [A] }; return …; } return { controllers: [B], ...extra };`의 둘째 return이 `A`를 실었다
  // (재검토 5차 H6).
  if (scan.writes.isReassigned(symbol) || !scan.writes.initializerReaches(declaration, identifier)) return undefined;
  return { expression: declaration.initializer, symbol };
}

/**
 * 식이 가리키는 객체 리터럴을 돌려준다(직접 쓴 리터럴, 또는 바뀌지 않는 변수에 담은 리터럴).
 *
 * @param scan 문맥
 * @param expression 식
 * @param depth 따라간 깊이
 * @returns 객체 리터럴 또는 undefined(정하지 못함)
 */
export function objectLiteralOf(scan: NestScan, expression: ts.Expression, depth = 0): ts.ObjectLiteralExpression | undefined {
  const node = unwrap(expression);
  if (ts.isObjectLiteralExpression(node)) return node;
  if (!ts.isIdentifier(node) || depth > MAX_VALUE_DEPTH) return undefined;
  const value = stableValue(scan, node);
  if (value === undefined || scan.writes.isMutated(value.symbol) || scan.writes.isDeeplyMutated(value.symbol)) return undefined;
  return objectLiteralOf(scan, value.expression, depth + 1);
}

/**
 * 식이 가리키는 배열 리터럴을 돌려준다(직접 쓴 리터럴, 또는 원소를 바꾸지 않는 변수에 담은 리터럴).
 *
 * @param scan 문맥
 * @param expression 식
 * @param depth 따라간 깊이
 * @returns 배열 리터럴 또는 undefined(정하지 못함)
 */
export function arrayLiteralOf(scan: NestScan, expression: ts.Expression, depth = 0): ts.ArrayLiteralExpression | undefined {
  const node = unwrap(expression);
  if (ts.isArrayLiteralExpression(node)) return node;
  if (!ts.isIdentifier(node) || depth > MAX_VALUE_DEPTH) return undefined;
  const value = stableValue(scan, node);
  if (value === undefined || scan.writes.isMutated(value.symbol) || scan.writes.isDeeplyMutated(value.symbol)) return undefined;
  return arrayLiteralOf(scan, value.expression, depth + 1);
}

/**
 * 속성 이름의 문자열 키다(식별자, 문자열·숫자 리터럴, 리터럴을 쓴 계산된 키).
 *
 * @param name 속성 이름
 * @returns 키 또는 undefined(실행해야 아는 계산된 키)
 */
export function propertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrap(name.expression);
    return ts.isStringLiteralLike(inner) || ts.isNumericLiteral(inner) ? inner.text : undefined;
  }
  return undefined;
}

/**
 * 객체 리터럴에서 속성 하나의 최종 값을 JavaScript 순서대로 찾는다(뒤에 쓴 속성·전개가 앞을 덮는다).
 *
 * @param scan 문맥
 * @param object 객체 리터럴
 * @param name 속성 이름
 * @param depth 전개를 따라간 깊이
 * @returns 조회 결과
 */
export function optionProperty(scan: NestScan, object: ts.ObjectLiteralExpression, name: string, depth = 0): OptionLookup {
  let state: OptionLookup = { kind: 'absent' };
  let hasPrototype = false;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = depth > MAX_VALUE_DEPTH ? undefined : objectLiteralOf(scan, property.expression);
      const inner: OptionLookup = spread === undefined ? { kind: 'unknown' } : optionProperty(scan, spread, name, depth + 1);
      if (inner.kind !== 'absent') state = inner;
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      if (property.name.text === name) state = { kind: 'found', expression: property.name };
      continue;
    }
    const key = propertyKey(property.name);
    if (key === undefined) state = { kind: 'unknown' };
    else if (key === name) state = ts.isPropertyAssignment(property) ? { kind: 'found', expression: property.initializer } : { kind: 'unknown' };
    else if (key === '__proto__' && ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)) hasPrototype = true;
  }
  return state.kind === 'absent' && hasPrototype ? { kind: 'unknown' } : state;
}

/**
 * 옵션 식에서 속성 하나를 찾는다. 옵션 식을 객체 리터럴로 정하지 못하면 모른다.
 *
 * @param scan 문맥
 * @param options 옵션 식
 * @param name 속성 이름
 * @returns 조회 결과
 */
export function optionOf(scan: NestScan, options: ts.Expression, name: string): OptionLookup {
  const object = objectLiteralOf(scan, options);
  return object === undefined ? { kind: 'unknown' } : optionProperty(scan, object, name);
}

/**
 * 상수 문자열(리터럴, 바뀌지 않는 변수, 열거형 멤버, 바뀌지 않는 객체의 속성, 상수만 이은 템플릿·`+`)을 읽는다.
 *
 * @param scan 문맥
 * @param expression 식
 * @param depth 추적 깊이
 * @returns 문자열 또는 undefined(정하지 못함)
 */
export function constantString(scan: NestScan, expression: ts.Expression, depth = 0): string | undefined {
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node)) return node.text;
  if (depth > MAX_VALUE_DEPTH) return undefined;
  if (ts.isTemplateExpression(node)) {
    const parts = node.templateSpans.map((span) => {
      const value = constantString(scan, span.expression, depth + 1);
      return value === undefined ? undefined : value + span.literal.text;
    });
    return parts.some((part) => part === undefined) ? undefined : node.head.text + parts.join('');
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = constantString(scan, node.left, depth + 1);
    const right = left === undefined ? undefined : constantString(scan, node.right, depth + 1);
    return right === undefined ? undefined : left + right;
  }
  if (ts.isIdentifier(node)) {
    const value = stableValue(scan, node);
    return value === undefined ? undefined : constantString(scan, value.expression, depth + 1);
  }
  if (!ts.isPropertyAccessExpression(node)) return undefined;
  const constant = scan.checker.getConstantValue(node);
  if (typeof constant === 'string') return constant;
  return memberString(scan, node, depth);
}

/**
 * `객체.속성`의 상수 문자열을 읽는다. 바뀌지 않는 객체 리터럴의 속성, 또는 네임스페이스로 가져온 모듈의 바뀌지 않는 변수다.
 *
 * @param scan 문맥
 * @param node 속성 접근
 * @param depth 추적 깊이
 * @returns 문자열 또는 undefined
 */
function memberString(scan: NestScan, node: ts.PropertyAccessExpression, depth: number): string | undefined {
  const receiver = unwrap(node.expression);
  if (!ts.isIdentifier(receiver)) return undefined;
  const object = objectLiteralOf(scan, receiver);
  if (object !== undefined) {
    const lookup = optionProperty(scan, object, node.name.text);
    return lookup.kind === 'found' ? constantString(scan, lookup.expression, depth + 1) : undefined;
  }
  const declaration = declarationOf(scan.checker, receiver);
  if (declaration === undefined || !ts.isSourceFile(declaration)) return undefined;
  const member = declarationOf(scan.checker, node.name);
  if (member === undefined || !ts.isVariableDeclaration(member) || !ts.isIdentifier(member.name)) return undefined;
  return constantString(scan, member.name, depth + 1);
}

/**
 * 문자열 또는 문자열 배열 식을 읽는다. 빈 배열은 기본값이다.
 *
 * @param scan 문맥
 * @param expression 식
 * @param fallback 기본값
 * @returns 문자열 목록 또는 undefined(정하지 못함)
 */
export function stringList(scan: NestScan, expression: ts.Expression, fallback: string): string[] | undefined {
  const array = arrayLiteralOf(scan, expression);
  if (array === undefined) {
    const value = constantString(scan, expression);
    return value === undefined ? undefined : [value];
  }
  const values = array.elements.map((element) => (ts.isSpreadElement(element) || ts.isOmittedExpression(element) ? undefined : constantString(scan, element)));
  if (values.some((entry) => entry === undefined)) return undefined;
  return values.length === 0 ? [fallback] : (values as string[]);
}

/**
 * 노드가 조건 아래에서 실행되는지 본다(감싼 함수 경계까지): if·`?:`·단락 평가의 오른쪽·반복문·switch·catch 안이거나,
 * 같은 블록의 앞 문장에 `return`이 있어 건너뛸 수 있는 자리다. 값이 없을 때만 평가하는 기본값(매개변수 `x = cfg()`, 구조 분해
 * `{ x = cfg() }`)과, 앞이 nullish면 건너뛰는 선택적 체인의 뒷부분(`opts.run?.(cfg())`의 인자, `a?.[cfg()]`의 키)도 조건
 * 아래다. 예전에는 이 자리를 늘 실행된다고 보아 `function setup(x = cfg()) {} setup(true)`의 설정을 확정했다(재검토 5차 H5).
 * 구조 분해 **대입**의 기본값(`({ x = cfg() } = rhs)`, `[x = cfg()] = rhs`, `({ k: x = cfg() } = rhs)`)도 같다: 선언이 아니라
 * 식이라 구문 트리에서는 줄임 속성의 기본값과 리터럴 안의 `=` 식으로 나온다(재검토 6차 H5).
 *
 * @param node 노드
 * @returns 조건 아래면 true
 */
export function isConditionalSite(node: ts.Node): boolean {
  for (let child: ts.Node = node, parent = node.parent as ts.Node | undefined; parent !== undefined && !ts.isSourceFile(parent) && !ts.isFunctionLike(parent); child = parent, parent = parent.parent) {
    if (ts.isIfStatement(parent) && parent.expression !== child) return true;
    if (ts.isConditionalExpression(parent) && parent.condition !== child) return true;
    if (ts.isBinaryExpression(parent) && isShortCircuitOperator(parent.operatorToken.kind) && parent.right === child) return true;
    if ((ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.initializer === child) return true;
    if (isAssignmentPatternDefault(parent, child)) return true;
    if (isSkippableChainPart(parent, child)) return true;
    if (ts.isIterationStatement(parent, false) || ts.isCaseClause(parent) || ts.isDefaultClause(parent) || ts.isCatchClause(parent)) return true;
    if (ts.isBlock(parent) && parent.statements.slice(0, parent.statements.indexOf(child as ts.Statement)).some(containsReturn)) return true;
  }
  return false;
}

/**
 * 자식이 구조 분해 대입 패턴의 기본값인지 본다: 줄임 속성의 기본값(`{ x = cfg() }`)이거나, 패턴인 배열·객체 리터럴의 원소·속성
 * 값 자리에 놓인 `대상 = 기본값`의 오른쪽이다. 보통 대입(`x = cfg()`)의 오른쪽은 늘 평가하므로 아니다.
 *
 * @param parent 부모 노드
 * @param child 자식 노드
 * @returns 기본값이면 true
 */
function isAssignmentPatternDefault(parent: ts.Node, child: ts.Node): boolean {
  if (ts.isShorthandPropertyAssignment(parent)) return parent.objectAssignmentInitializer === child;
  if (!ts.isBinaryExpression(parent) || parent.operatorToken.kind !== ts.SyntaxKind.EqualsToken || parent.right !== child) return false;
  return isPatternElement(parent);
}

/**
 * 노드가 구조 분해 대입 패턴(대입의 왼쪽이나 `for…of`·`for…in`의 대상인 배열·객체 리터럴)의 원소·속성 값 자리인지 본다.
 * 패턴 안의 패턴(`[[x = 1]] = rhs`, `({ a: [x = 1] } = rhs)`)과 기본값을 가진 안쪽 패턴(`[[x = 1] = []] = rhs`)도 따라간다.
 *
 * @param node 원소·속성 값 자리의 노드
 * @returns 패턴의 일부면 true
 */
function isPatternElement(node: ts.Node): boolean {
  let current = node;
  for (;;) {
    const holder: ts.Node = current.parent;
    const literal = ts.isArrayLiteralExpression(holder) ? holder
      : (ts.isPropertyAssignment(holder) && holder.initializer === current) || ts.isSpreadElement(holder) || ts.isSpreadAssignment(holder) ? holder.parent
      : undefined;
    if (literal === undefined || !(ts.isArrayLiteralExpression(literal) || ts.isObjectLiteralExpression(literal))) return false;
    let target: ts.Node = literal;
    while (ts.isParenthesizedExpression(target.parent)) target = target.parent;
    const owner = target.parent;
    if ((ts.isForOfStatement(owner) || ts.isForInStatement(owner)) && owner.initializer === target) return true;
    if (ts.isBinaryExpression(owner) && owner.operatorToken.kind === ts.SyntaxKind.EqualsToken && owner.left === target) {
      // 바깥 대입의 왼쪽이면 패턴이다. 그 대입 자체가 또 다른 패턴의 원소(기본값을 가진 안쪽 패턴)여도 마찬가지다.
      return true;
    }
    current = target;
  }
}

/**
 * 단락 평가 연산자(`&&`·`||`·`??`와 그 대입형 `&&=`·`||=`·`??=`)인지 본다.
 *
 * @param kind 연산자 종류
 * @returns 단락 평가면 true
 */
function isShortCircuitOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken
    || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken;
}

/**
 * 자식이 선택적 체인에서 앞이 nullish면 평가하지 않는 부분인지 본다: 체인에 든 호출의 인자와 대괄호 접근의 키다
 * (`opts.run?.(cfg())`, `a?.b(cfg())`, `a?.[cfg()]`). 체인의 뿌리 쪽 식(`cfg()?.run()`의 `cfg()`)은 늘 평가한다.
 *
 * @param parent 부모 노드
 * @param child 자식 노드
 * @returns 건너뛸 수 있는 부분이면 true
 */
function isSkippableChainPart(parent: ts.Node, child: ts.Node): boolean {
  if ((parent.flags & ts.NodeFlags.OptionalChain) === 0) return false;
  return (ts.isCallExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression !== child;
}

/**
 * 문장 안(중첩 함수 제외)에 `return`이 있는지 본다.
 *
 * @param statement 문장
 * @returns 있으면 true
 */
function containsReturn(statement: ts.Node): boolean {
  if (ts.isReturnStatement(statement)) return true;
  if (ts.isFunctionLike(statement)) return false;
  return ts.forEachChild(statement, containsReturn) === true;
}
