/**
 * 해석 프레임 안에서 식의 정적 값(문자열·불리언·객체 속성)을 구한다.
 *
 * 식별자는 매개변수 바인딩(호출 인자), `const`·초기값 있는 변수, import한 상수, 열거형 멤버, `as const` 객체 속성까지
 * 따라간다. 템플릿 문자열과 `+` 연결은 앞부분이 확정되면 `partial`로 돌려준다 — 경로 앞부분만 증명해도
 * `dynamicScope` 접두사로 쓸 수 있기 때문이다. 확정하지 못하면 `unknown`이고 호출자가 dynamic·limitation으로 낸다.
 *
 * 초기값으로 되돌려 읽는 것은 그 값이 그대로일 때만이다. 선언 뒤에 다시 쓰이는 바인딩(`let p = '/a'; p = '/b'`, 본문에서
 * 다시 쓰는 매개변수)과 속성이 바뀔 수 있는 객체(`opts.prefix = '/v2'`, 별칭·도우미를 통한 쓰기, `Object.assign`)는
 * {@link WriteIndex}로 걸러 모르는 값으로 둔다 — 쓰기가 사용 지점보다 뒤인지는 따지지 않는다.
 *
 * 경로 문자열 하나를 구하는 작업에는 단계 예산과 합성 길이 상한을 둔다. 깊이 상한만으로는 같은 상수를 여러 번
 * 보간하는 상수 사슬(`c1`이 템플릿에서 `c0`을, `c2`가 `c1`을 여러 번 보간하는 식)이 span 수의 거듭제곱만큼 해석을
 * 늘리고, 큰 리터럴을 거듭 이어 붙인 값은 V8 문자열 한도를 넘는다. 넘으면 그때까지 증명한 앞부분만 `partial`로 낸다.
 */

import ts from 'typescript';

import { rootAccess, staticInitializerReaches, type WriteIndex } from '../../scan/write-index.ts';
import type { Binding, Frame, PathValue } from './router-model.ts';
import { enclosingFunction, requireBinding, resolveAlias, symbolAt, unwrap, valueSymbolAt } from './symbols.ts';

/** 값 추적 최대 깊이다. 순환 참조를 끊는다. */
export const MAX_VALUE_DEPTH = 16;

/**
 * 경로 문자열 하나를 구할 때 거치는 최대 해석 단계(식 하나를 구하는 호출) 수다. 실제 경로 식은 수십 단계 안에서
 * 끝나므로 넉넉히 잡고, 넘으면 남은 식을 모르는 값으로 본다.
 */
export const MAX_VALUE_STEPS = 4096;

/**
 * 템플릿·`+` 연결로 합성한 경로 문자열의 최대 길이(UTF-16 단위)다. 정규 템플릿 상한(2,048자)보다 훨씬 크게 둔다 —
 * 파라미터 이름이 긴 경로(`/users/:aaaa…`)는 원문이 길어도 짧은 템플릿이 되기 때문이다.
 */
export const MAX_PATH_VALUE_LENGTH = 65_536;

/** 경로 문자열 하나를 구하는 동안 함께 쓰는 작업 예산이다. 최상위 호출마다 새로 만든다. */
export interface ValueBudget {
  /** 지금까지 쓴 해석 단계 수 */
  steps: number;
}

/** 객체 속성 조회 결과다. */
export type PropertyLookup =
  | { readonly kind: 'found'; readonly expression: ts.Expression; readonly frame: Frame }
  | { readonly kind: 'absent' }
  /**
   * 객체를 확정하지 못했거나 전개·계산된 키가 있어 속성이 있을 수 있다. `settled`는 객체까지는 찾았지만 값을 정할 수 없다는
   * 뜻이다(전개·계산된 키·`__proto__`·변형·재대입) — 이때는 속성 심볼의 선언으로 돌아가 읽으면 안 된다.
   */
  | { readonly kind: 'unknown'; readonly settled?: true };

/** 값 해석에 필요한 환경이다(해석기가 준다). */
export interface ValueEnvironment {
  readonly checker: ts.TypeChecker;
  /** 분석 대상 소스의 재대입·변형 색인 */
  readonly writes: WriteIndex;
  /** 파일의 모듈 프레임 */
  moduleFrame(sourceFile: ts.SourceFile): Frame;
  /**
   * 속성 조회가 "객체까지는 찾았지만 그 속성의 값을 정하지 못함"으로 끝났음을 알린다(바뀔 수 있는 속성, 전개·계산된 키).
   * 조회한 쪽이 결과를 변수에 옮겨 담아도 "모르는 값이 섞였다"는 사실을 잃지 않게 하려는 것이다.
   */
  noteUnsettledProperty?(): void;
}

/**
 * 프레임 체인에서 심볼의 바인딩을 찾는다.
 *
 * @param frame 프레임
 * @param symbol 심볼
 * @returns 바인딩 또는 undefined
 */
export function findBinding(frame: Frame | undefined, symbol: ts.Symbol): Binding | undefined {
  for (let current = frame; current !== undefined; current = current.parent) {
    const binding = current.bindings.get(symbol);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/**
 * 선언의 초기값을 평가할 프레임을 고른다: 지금 프레임 체인 중 선언을 감싼 함수의 프레임, 모듈 최상위면 모듈 프레임.
 *
 * @param environment 환경
 * @param declaration 선언
 * @param frame 지금 프레임
 * @returns 프레임 또는 undefined(해석하지 않은 함수의 지역 변수)
 */
export function frameForDeclaration(environment: ValueEnvironment, declaration: ts.Node, frame: Frame): Frame | undefined {
  const owner = enclosingFunction(declaration);
  if (owner === undefined) return environment.moduleFrame(declaration.getSourceFile());
  for (let current: Frame | undefined = frame; current !== undefined; current = current.parent) {
    if (current.functionNode === owner) return current;
  }
  return undefined;
}

/**
 * 식을 경로 문자열 값으로 구한다.
 *
 * 단계 예산을 다 쓰면 그 식은 `unknown`이다. 템플릿·연결은 모르는 조각에서 멈추므로 나머지 식은 더 해석하지 않고,
 * 결과는 그때까지 증명한 앞부분의 `partial`이 된다(호출자의 기존 dynamic·limitation 경로).
 *
 * @param environment 환경
 * @param expression 식
 * @param frame 프레임
 * @param depth 추적 깊이
 * @param budget 작업 예산. 생략하면 이 호출을 최상위로 보고 새 예산을 쓴다.
 * @returns 문자열 값
 */
export function resolveStringValue(environment: ValueEnvironment, expression: ts.Expression, frame: Frame, depth = 0, budget: ValueBudget = { steps: 0 }): PathValue {
  budget.steps += 1;
  if (depth > MAX_VALUE_DEPTH || budget.steps > MAX_VALUE_STEPS) return { kind: 'unknown' };
  const node = unwrap(expression);
  if (ts.isStringLiteralLike(node)) return { kind: 'literal', text: node.text };
  if (ts.isTemplateExpression(node)) return templateValue(environment, node, frame, depth, budget);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return concatValue(environment, node, frame, depth, budget);
  const reference = referencedExpression(environment, node, frame);
  if (reference !== undefined) return resolveStringValue(environment, reference.expression, reference.frame, depth + 1, budget);
  const constant = constantString(environment.checker, node);
  return constant === undefined ? { kind: 'unknown' } : { kind: 'literal', text: constant };
}

/**
 * 템플릿 문자열을 구한다. 보간을 확정하지 못하거나 합성 길이 상한을 넘으면 그 앞까지가 `partial`이다.
 *
 * @param environment 환경
 * @param node 템플릿 식
 * @param frame 프레임
 * @param depth 추적 깊이
 * @param budget 작업 예산
 * @returns 문자열 값
 */
function templateValue(environment: ValueEnvironment, node: ts.TemplateExpression, frame: Frame, depth: number, budget: ValueBudget): PathValue {
  let text = node.head.text;
  for (const span of node.templateSpans) {
    const value = resolveStringValue(environment, span.expression, frame, depth + 1, budget);
    if (value.kind !== 'literal') return { kind: 'partial', head: value.kind === 'partial' ? text + value.head : text };
    if (exceedsPathValueLength(text, value.text, span.literal.text)) return { kind: 'partial', head: text };
    text += value.text + span.literal.text;
  }
  return { kind: 'literal', text };
}

/**
 * `a + b` 문자열 연결을 구한다. 합성 길이 상한을 넘으면 왼쪽까지가 `partial`이다.
 *
 * @param environment 환경
 * @param node 이항 식
 * @param frame 프레임
 * @param depth 추적 깊이
 * @param budget 작업 예산
 * @returns 문자열 값
 */
function concatValue(environment: ValueEnvironment, node: ts.BinaryExpression, frame: Frame, depth: number, budget: ValueBudget): PathValue {
  const left = resolveStringValue(environment, node.left, frame, depth + 1, budget);
  if (left.kind !== 'literal') return left.kind === 'partial' ? left : { kind: 'unknown' };
  const right = resolveStringValue(environment, node.right, frame, depth + 1, budget);
  if (right.kind === 'literal') return exceedsPathValueLength(left.text, right.text) ? { kind: 'partial', head: left.text } : { kind: 'literal', text: left.text + right.text };
  return { kind: 'partial', head: right.kind === 'partial' ? left.text + right.head : left.text };
}

/**
 * 조각들을 이으면 합성 길이 상한을 넘는지 본다. 문자열을 실제로 만들기 전에 길이만 더한다.
 *
 * @param pieces 이을 조각
 * @returns 상한을 넘으면 true
 */
function exceedsPathValueLength(...pieces: readonly string[]): boolean {
  return pieces.reduce((total, piece) => total + piece.length, 0) > MAX_PATH_VALUE_LENGTH;
}

/**
 * 열거형 멤버처럼 checker가 아는 상수 문자열을 얻는다.
 *
 * @param checker TypeChecker
 * @param node 식
 * @returns 문자열 또는 undefined
 */
function constantString(checker: ts.TypeChecker, node: ts.Expression): string | undefined {
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return undefined;
  const value = checker.getConstantValue(node);
  return typeof value === 'string' ? value : undefined;
}

/**
 * 식별자·속성 접근이 가리키는 값 식을 찾는다: 매개변수 바인딩, 변수 초기값, 객체 속성 값.
 *
 * @param environment 환경
 * @param node 식
 * @param frame 프레임
 * @returns 값 식과 평가 프레임, 없으면 undefined
 */
export function referencedExpression(environment: ValueEnvironment, node: ts.Expression, frame: Frame): { expression: ts.Expression; frame: Frame } | undefined {
  if (ts.isIdentifier(node)) return identifierValue(environment, node, frame);
  if (ts.isPropertyAccessExpression(node) || (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression))) {
    const name = ts.isPropertyAccessExpression(node) ? node.name.text : (node.argumentExpression as ts.StringLiteralLike).text;
    const lookup = lookupProperty(environment, node.expression, name, frame);
    if (lookup.kind === 'found') return { expression: lookup.expression, frame: lookup.frame };
    if (lookup.kind === 'unknown' && lookup.settled === true) return undefined;
    return memberValue(environment, node, frame);
  }
  return undefined;
}

/**
 * 속성 접근의 심볼(네임스페이스 import 멤버, 클래스 정적 필드 등)을 따라 값 식을 찾는다.
 *
 * @param environment 환경
 * @param node 속성 접근 식
 * @param frame 프레임
 * @returns 값 식과 평가 프레임, 없으면 undefined
 */
function memberValue(environment: ValueEnvironment, node: ts.PropertyAccessExpression | ts.ElementAccessExpression, frame: Frame): { expression: ts.Expression; frame: Frame } | undefined {
  const symbol = symbolAt(environment.checker, ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
  const declaration = symbol === undefined ? undefined : resolveAlias(environment.checker, symbol).valueDeclaration;
  return declaration === undefined || !isSingleObject(environment, node.expression, frame) ? undefined : declarationValue(environment, declaration, frame, node);
}

/**
 * 속성을 읽는 식이 실행 시 객체 하나임을 증명했는지 본다. 속성 심볼은 타입에서 오므로, 값을 따라가지 못한 식에 심볼의 선언을 쓰면
 * 여러 객체 중 하나를 고르게 된다: `[a, b].slice(1).forEach((r) => app[r.method](r.path, h))`의 원소 타입은 `a`와 `b`를 하나로 합쳐
 * `r.path`가 언제나 `a`의 속성을 가리키고, 실제로는 등록하지 않는 `a`의 라우트만 사실로 나왔다. 그래서 import·`require`한 모듈,
 * `this`, 객체 리터럴·`new`, 그것을 담은 변수·속성·묶인 매개변수만 하나로 본다. 묶이지 않은 매개변수, 반복문 변수, 구조 분해 원소, 고른
 * 값(`?:`), 다른 호출 결과는 증명하지 못한다.
 *
 * @param environment 환경
 * @param expression 객체 식
 * @param frame 프레임
 * @param depth 따라간 깊이
 * @returns 객체 하나면 true
 */
export function isSingleObject(environment: ValueEnvironment, expression: ts.Expression, frame: Frame, depth = 0): boolean {
  if (depth > MAX_VALUE_DEPTH) return false;
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node)) return isSingleObject(environment, node.expression, frame, depth + 1);
  if (ts.isCallExpression(node)) return requireBinding(node) !== undefined || (isObjectFreeze(node) && isSingleObject(environment, node.arguments[0]!, frame, depth + 1));
  if (!ts.isIdentifier(node)) return node.kind === ts.SyntaxKind.ThisKeyword || node.kind === ts.SyntaxKind.SuperKeyword || ts.isObjectLiteralExpression(node) || ts.isNewExpression(node);
  const symbol = valueSymbolAt(environment.checker, node);
  if (symbol === undefined) return false;
  const binding = findBinding(frame, symbol);
  if (binding !== undefined) return binding.expression !== undefined && isSingleObject(environment, binding.expression, binding.frame, depth + 1);
  const declaration = resolveAlias(environment.checker, symbol).valueDeclaration;
  if (declaration === undefined || ts.isParameter(declaration) || ts.isBindingElement(declaration)) return false;
  if (ts.isExportAssignment(declaration)) return isSingleObject(environment, declaration.expression, frame, depth + 1);
  // 클래스·enum·namespace·모듈은 이름이 곧 그 객체다.
  if (!ts.isVariableDeclaration(declaration)) return true;
  if (declaration.initializer !== undefined) return !environment.writes.isReassigned(symbol) && isSingleObject(environment, declaration.initializer, frame, depth + 1);
  const assigned = environment.writes.soleAssignment(symbol, node);
  return assigned !== undefined && isSingleObject(environment, assigned, frame, depth + 1);
}

/**
 * `Object.freeze(x)`인지 본다. 인자를 그대로 돌려준다.
 *
 * @param call 호출 식
 * @returns 그렇다면 true
 */
function isObjectFreeze(call: ts.CallExpression): boolean {
  const callee = unwrap(call.expression);
  return call.arguments.length === 1 && ts.isPropertyAccessExpression(callee) && callee.name.text === 'freeze' && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object';
}

/**
 * 식별자의 값 식을 찾는다.
 *
 * @param environment 환경
 * @param identifier 식별자
 * @param frame 프레임
 * @returns 값 식과 평가 프레임, 없으면 undefined
 */
function identifierValue(environment: ValueEnvironment, identifier: ts.Identifier, frame: Frame): { expression: ts.Expression; frame: Frame } | undefined {
  const symbol = valueSymbolAt(environment.checker, identifier);
  if (symbol === undefined) return undefined;
  const binding = findBinding(frame, symbol);
  if (binding !== undefined) {
    // 본문에서 다시 쓰는 매개변수(`prefix = prefix || '/x'`)는 호출 인자가 그 값이라는 근거가 없다.
    if (binding.expression === undefined || environment.writes.isReassigned(symbol)) return undefined;
    return { expression: binding.expression, frame: binding.frame };
  }
  const declaration = resolveAlias(environment.checker, symbol).valueDeclaration;
  if (declaration === undefined) return undefined;
  return declarationValue(environment, declaration, frame, identifier);
}

/**
 * 선언의 값 식을 찾는다(변수 초기값, 기본 내보내기 식, 객체 속성, 축약 속성).
 *
 * 선언 뒤에 다시 쓰이는 변수와 속성은 초기값이 실행 시 값이라는 근거가 없으므로 값이 없다고 답한다. 초기값 없이 선언하고
 * 같은 블록에서 한 번만 대입한 변수(`let app; app = create();`)는 그 우변을 초기값처럼 읽는다.
 *
 * @param environment 환경
 * @param declaration 선언
 * @param frame 프레임
 * @param read 값을 읽는 자리. 한 번만 대입한 변수는 그 대입이 읽기보다 먼저 실행될 때만 읽는다. 자리를 모르면 undefined.
 * @returns 값 식과 평가 프레임, 없으면 undefined
 */
export function declarationValue(environment: ValueEnvironment, declaration: ts.Declaration, frame: Frame, read: ts.Node | undefined): { expression: ts.Expression; frame: Frame } | undefined {
  const evaluation = frameForDeclaration(environment, declaration, frame);
  if (evaluation === undefined) return undefined;
  if (ts.isVariableDeclaration(declaration)) {
    if (!ts.isIdentifier(declaration.name)) return undefined;
    const symbol = symbolAt(environment.checker, declaration.name);
    if (declaration.initializer === undefined) {
      const assigned = symbol === undefined ? undefined : environment.writes.soleAssignment(symbol, read);
      return assigned === undefined ? undefined : { expression: assigned, frame: evaluation };
    }
    if (symbol !== undefined && environment.writes.isReassigned(symbol)) return undefined;
    if (!environment.writes.initializerReaches(declaration, read)) return undefined;
    return { expression: declaration.initializer, frame: evaluation };
  }
  if (ts.isExportAssignment(declaration)) return { expression: declaration.expression, frame: evaluation };
  if (isRewrittenMember(environment, declaration)) return undefined;
  if (ts.isPropertyAssignment(declaration)) return { expression: declaration.initializer, frame: evaluation };
  if (ts.isPropertyDeclaration(declaration) && declaration.initializer !== undefined) {
    // 정적 필드보다 앞에서 실행되는 `static {}` 블록이 부른 메서드는 아직 `undefined`인 필드를 읽는다(재검토 6차 H2).
    return staticInitializerReaches(declaration, read) ? { expression: declaration.initializer, frame: evaluation } : undefined;
  }
  if (ts.isShorthandPropertyAssignment(declaration)) return { expression: declaration.name, frame: evaluation };
  if (ts.isEnumMember(declaration) && declaration.initializer !== undefined) return { expression: declaration.initializer, frame: evaluation };
  if (ts.isBinaryExpression(declaration)) return { expression: declaration.right, frame: evaluation };
  if (ts.isPropertyAccessExpression(declaration) && ts.isBinaryExpression(declaration.parent) && declaration.parent.left === declaration) {
    return { expression: declaration.parent.right, frame: evaluation };
  }
  return undefined;
}

/**
 * 속성·대입 선언이 가리키는 멤버가 선언 뒤에 다시 쓰이는지 본다(`Config.prefix = '/v2'`, `this.prefix = …`를 두 번).
 * 대입이 곧 선언인 멤버(JS의 `fn.prefix = …`, `this.x = …`)는 그 대입 하나까지가 선언이다. 쓰기는 뿌리 이름과 속성 이름으로
 * 센다(속성 심볼을 물으면 수신자의 타입 계산이 따라온다).
 *
 * @param environment 환경
 * @param declaration 선언
 * @returns 다시 쓰이면 true
 */
function isRewrittenMember(environment: ValueEnvironment, declaration: ts.Declaration): boolean {
  const { writes } = environment;
  if (ts.isPropertyDeclaration(declaration)) {
    const name = propertyKey(declaration.name);
    return name === undefined || writes.memberWrites(declaration.parent, name) > 0;
  }
  if (ts.isPropertyAssignment(declaration) || ts.isShorthandPropertyAssignment(declaration)) {
    const holder = declaration.parent.parent;
    const name = propertyKey(declaration.name);
    return name !== undefined && ts.isVariableDeclaration(holder) && writes.memberWrites(holder, name) > 0;
  }
  const access = ts.isBinaryExpression(declaration) ? declaration.left : declaration;
  return (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) && writes.memberWritesAt(access) > 1;
}

/**
 * 객체 식의 속성 `name`이 초기값과 달라질 수 있는지 본다: 객체를 담은 바인딩이 다시 쓰이거나, 그 속성(또는 접근 사슬의
 * 중간 객체)이 바뀔 수 있다.
 *
 * @param environment 환경
 * @param node 객체 식(벗긴 것)
 * @param name 찾는 속성 이름(생략하면 어느 속성이든 본다)
 * @returns 달라질 수 있으면 true
 */
export function mayHaveChanged(environment: Pick<ValueEnvironment, 'checker' | 'writes'>, node: ts.Expression, name?: string): boolean {
  const { writes, checker } = environment;
  if (ts.isIdentifier(node)) {
    const symbol = valueSymbolAt(checker, node);
    if (symbol === undefined) return false;
    return writes.isMutated(symbol, name) || (writes.isReassigned(symbol) && writes.soleAssignment(symbol, node) === undefined);
  }
  if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return false;
  const access = rootAccess(node);
  const symbol = access.root === undefined ? undefined : symbolAt(checker, access.root);
  if (symbol === undefined) return false;
  if (writes.isDeeplyMutated(symbol) || (writes.isReassigned(symbol) && writes.soleAssignment(symbol, node) === undefined)) return true;
  return access.name === undefined ? writes.isMutated(symbol) : writes.isMutated(symbol, access.name);
}

/**
 * 식을 객체 리터럴로 풀어 속성 값을 찾는다. 전개(`...x`)·계산된 키가 있거나 객체가 바뀔 수 있으면 모른다고 본다.
 *
 * @param environment 환경
 * @param expression 객체 식
 * @param name 속성 이름
 * @param frame 프레임
 * @param depth 추적 깊이
 * @returns 조회 결과
 */
export function lookupProperty(environment: ValueEnvironment, expression: ts.Expression, name: string, frame: Frame, depth = 0): PropertyLookup {
  const lookup = lookupPropertyValue(environment, expression, name, frame, depth);
  if (depth === 0 && lookup.kind === 'unknown' && lookup.settled === true) environment.noteUnsettledProperty?.();
  return lookup;
}

/**
 * {@link lookupProperty}의 본체다(알림 없이 조회만 한다).
 *
 * @param environment 환경
 * @param expression 객체 식
 * @param name 속성 이름
 * @param frame 프레임
 * @param depth 추적 깊이
 * @returns 조회 결과
 */
function lookupPropertyValue(environment: ValueEnvironment, expression: ts.Expression, name: string, frame: Frame, depth: number): PropertyLookup {
  if (depth > MAX_VALUE_DEPTH) return { kind: 'unknown' };
  const node = unwrap(expression);
  if (ts.isObjectLiteralExpression(node)) return objectProperty(node, name, frame);
  if (mayHaveChanged(environment, node, name)) return { kind: 'unknown', settled: true };
  const reference = referencedExpression(environment, node, frame);
  if (reference === undefined) return { kind: 'unknown' };
  return lookupPropertyValue(environment, reference.expression, name, reference.frame, depth + 1);
}

/**
 * 객체 리터럴에서 속성 하나를 찾는다. 뒤의 같은 이름이 앞을 덮으므로 마지막 것을 쓴다. `__proto__: base`가 있으면 없는
 * 속성도 상속으로 생길 수 있어 "없음"이라 답하지 않는다.
 *
 * @param node 객체 리터럴
 * @param name 속성 이름
 * @param frame 평가 프레임
 * @returns 조회 결과
 */
function objectProperty(node: ts.ObjectLiteralExpression, name: string, frame: Frame): PropertyLookup {
  let result: PropertyLookup = { kind: 'absent' };
  let inherits = false;
  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      result = { kind: 'unknown', settled: true };
      continue;
    }
    const key = property.name === undefined ? undefined : propertyKey(property.name);
    if (key === undefined) {
      result = { kind: 'unknown', settled: true };
      continue;
    }
    if (key === '__proto__' && ts.isPropertyAssignment(property) && !ts.isComputedPropertyName(property.name)) inherits = true;
    if (key !== name) continue;
    if (ts.isPropertyAssignment(property)) result = { kind: 'found', expression: property.initializer, frame };
    else if (ts.isShorthandPropertyAssignment(property)) result = { kind: 'found', expression: property.name, frame };
    else result = { kind: 'unknown', settled: true };
  }
  return inherits && result.kind === 'absent' ? { kind: 'unknown', settled: true } : result;
}

/**
 * 속성 이름 노드를 문자열로 만든다. 계산된 이름은 undefined다.
 *
 * @param name 속성 이름
 * @returns 문자열 또는 undefined
 */
function propertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  return undefined;
}

/**
 * 식을 불리언으로 구한다.
 *
 * @param environment 환경
 * @param expression 식
 * @param frame 프레임
 * @param depth 추적 깊이
 * @returns 불리언 또는 undefined
 */
export function resolveBooleanValue(environment: ValueEnvironment, expression: ts.Expression, frame: Frame, depth = 0): boolean | undefined {
  if (depth > MAX_VALUE_DEPTH) return undefined;
  const node = unwrap(expression);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  const reference = referencedExpression(environment, node, frame);
  return reference === undefined ? undefined : resolveBooleanValue(environment, reference.expression, reference.frame, depth + 1);
}

/**
 * 속성 이름의 불리언 옵션을 읽는다. 속성이 없으면 기본값, 있는데 확정하지 못하면 undefined다.
 *
 * @param environment 환경
 * @param options 옵션 객체 식(없으면 기본값)
 * @param name 속성 이름
 * @param frame 프레임
 * @param fallback 속성이 없을 때 값
 * @returns 불리언 또는 undefined
 */
export function booleanOption(environment: ValueEnvironment, options: ts.Expression | undefined, name: string, frame: Frame, fallback: boolean): boolean | undefined {
  if (options === undefined) return fallback;
  const lookup = lookupProperty(environment, options, name, frame);
  if (lookup.kind === 'absent') return fallback;
  if (lookup.kind === 'unknown') return undefined;
  return resolveBooleanValue(environment, lookup.expression, lookup.frame);
}
