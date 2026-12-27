/**
 * 설정 파일 같은 작은 모듈에서 **실행 없이 확정되는** 값만 읽는 도우미다.
 *
 * 식별자는 같은 파일 최상위의 `const` 선언 초기값으로만 따라간다. 재할당·속성 변경·
 * `Object.assign`의 대상이 된 이름은 초기값이 최종값이라는 근거가 없어 따라가지 않는다.
 * 확정하지 못하면 undefined를 돌려주고 호출자가 limitation으로 낸다.
 */

import ts from 'typescript';

/** 식별자 추적의 최대 깊이다. `const a = b; const b = a` 같은 순환을 끊는다. */
export const MAX_RESOLUTION_DEPTH = 16;

/** 파일 하나의 최상위 `const` 선언과 변경된 이름 집합이다. */
export interface ModuleBindings {
  readonly sourceFile: ts.SourceFile;
  /** 최상위 `const 이름 = 초기값`(단순 식별자 바인딩만) */
  readonly constants: ReadonlyMap<string, ts.Expression>;
  /** 할당·증감·`Object.assign`으로 값이나 속성이 바뀔 수 있는 이름 */
  readonly mutated: ReadonlySet<string>;
}

/**
 * 파일의 최상위 상수와 변경된 이름을 모은다.
 *
 * @param sourceFile 파싱한 파일
 * @returns 바인딩 색인
 */
export function indexModuleBindings(sourceFile: ts.SourceFile): ModuleBindings {
  const constants = new Map<string, ts.Expression>();
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined) {
        constants.set(declaration.name.text, declaration.initializer);
      }
    }
  }
  return { sourceFile, constants, mutated: withAliasedMutations(collectMutatedNames(sourceFile), collectAliasEdges(sourceFile)) };
}

/**
 * 별칭을 거친 변경을 원래 이름에도 적는다: `const d = c; d.basePath = '/new'`는 `c`가 가리키는 객체를 바꾼다. 예전에는 `d`만
 * 변경된 이름이어서 `c`의 초기값을 그대로 읽었다.
 *
 * @param mutated 변경된 이름(갱신된다)
 * @param aliases 별칭 이름 → 그 별칭이 가리키는 객체의 뿌리 이름
 * @returns 별칭의 원래 이름까지 더한 집합
 */
function withAliasedMutations(mutated: Set<string>, aliases: readonly (readonly [string, string])[]): Set<string> {
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, target] of aliases) {
      if (!mutated.has(name) || mutated.has(target)) continue;
      mutated.add(target);
      grew = true;
    }
  }
  return mutated;
}

/**
 * 파일 어디서든(중첩 블록·함수 안 포함) 다른 이름의 객체를 옮겨 담는 자리를 모은다: 변수 선언(`const alias = config`,
 * `const part = config.images`, `const { images } = config`)과 단순·논리 대입(`alias = config`, `alias ??= config`)이다. 스코프를 따지지 않고 이름으로만
 * 잇는다 — 같은 이름의 다른 변수까지 이어져도 "바뀔 수 있음"이 늘 뿐이다. 예전에는 최상위 `const`만 보아
 * `if (true) { const alias = config; ({ basePath: alias.basePath } = …) }`의 쓰기가 `config`에 닿지 않았다(재검토 3차 M2).
 *
 * 오른쪽이 객체·배열 리터럴이나 갈래가 있는 식이면 그 안에 담긴 이름이 모두 원본이다: `const { config: alias } = { config }`와
 * `({ config: alias } = { config })`의 `alias`는 `config`와 같은 객체다. 키를 맞춰 보지 않고 패턴이 묶는 모든 이름을 리터럴에 담긴
 * 모든 이름에 잇는다. 예전에는 오른쪽이 이름이나 속성 접근일 때만 이어, 리터럴에 담았다 꺼낸 별칭의 쓰기가 `config`에 닿지
 * 않았다(재검토 4차 M2). 구조 분해 원소·매개변수의 기본값도 그 이름의 원본이다.
 *
 * @param sourceFile 파싱한 파일
 * @returns (별칭 이름, 원본 뿌리 이름) 목록
 */
function collectAliasEdges(sourceFile: ts.SourceFile): [string, string][] {
  const edges: [string, string][] = [];
  const add = (names: readonly string[], source: ts.Expression | undefined): void => {
    for (const root of source === undefined ? [] : heldRoots(source, 0)) for (const name of names) if (name !== root) edges.push([name, root]);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node)) add(boundNames(node.name), node.initializer);
    // 기본값도 그 이름이 담을 수 있는 값이다: `const { alias = config } = {}`, `function f(alias = config)`, `({ alias = config } = {})`.
    // 예전에는 선언·대입의 오른쪽만 이어 기본값으로 받은 별칭의 쓰기가 `config`에 닿지 않았다(재검토 5차 M2).
    else if ((ts.isBindingElement(node) || ts.isParameter(node)) && node.initializer !== undefined) add(boundNames(node.name), node.initializer);
    else if (ts.isShorthandPropertyAssignment(node) && node.objectAssignmentInitializer !== undefined) add([node.name.text], node.objectAssignmentInitializer);
    // 이름에 담는 대입만 별칭이다. `module.exports = config` 같은 속성 대입은 내보낸 뒤의 키별 쓰기 규칙이 따로 본다.
    // 논리 대입(`alias ??= config`, `alias ||= config`, `alias &&= config`)도 오른쪽을 그 이름에 담을 수 있다. 예전에는 `=`만 보아
    // `let alias; alias ??= config; alias.basePath = '/new'`의 쓰기가 `config`에 닿지 않았다(재검토 6차 M2).
    else if (ts.isBinaryExpression(node) && isNameAssignment(node.operatorToken.kind)) add(assignedNames(node.left, 0), node.right);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return edges;
}

/**
 * 식의 값이 가리키거나 담고 있을 수 있는 객체의 뿌리 이름들이다: 이름·속성 접근의 뿌리, 객체·배열 리터럴에 담긴 값(전개 포함),
 * 조건식과 `||`·`&&`·`??`·쉼표의 갈래다. 호출 결과는 따라가지 않는다.
 *
 * @param expression 식
 * @param depth 리터럴·갈래를 따라 들어간 깊이
 * @returns 뿌리 이름 목록
 */
function heldRoots(expression: ts.Expression, depth: number): string[] {
  const inner = unwrapExpression(expression);
  if (depth > 32) return [];
  if (ts.isObjectLiteralExpression(inner)) {
    return inner.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) return heldRoots(property.initializer, depth + 1);
      if (ts.isShorthandPropertyAssignment(property)) return [property.name.text];
      return ts.isSpreadAssignment(property) ? heldRoots(property.expression, depth + 1) : [];
    });
  }
  if (ts.isArrayLiteralExpression(inner)) return inner.elements.flatMap((element) => heldRoots(ts.isSpreadElement(element) ? element.expression : element, depth + 1));
  if (ts.isConditionalExpression(inner)) return [...heldRoots(inner.whenTrue, depth + 1), ...heldRoots(inner.whenFalse, depth + 1)];
  if (ts.isBinaryExpression(inner) && isValueChoice(inner.operatorToken.kind)) return [...heldRoots(inner.left, depth + 1), ...heldRoots(inner.right, depth + 1)];
  const root = rootName(inner);
  return root === undefined ? [] : [root];
}

/**
 * 오른쪽 값을 왼쪽 이름에 그대로 담을 수 있는 대입 연산자(`=`와 논리 대입 `??=`·`||=`·`&&=`)인지 본다. `+=` 같은 계산 대입은
 * 새 값을 만들므로 별칭이 아니다.
 *
 * @param kind 연산자 토큰 종류
 * @returns 그렇다면 true
 */
function isNameAssignment(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.EqualsToken || kind === ts.SyntaxKind.QuestionQuestionEqualsToken
    || kind === ts.SyntaxKind.BarBarEqualsToken || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken;
}

/**
 * 두 피연산자 중 하나가 결과 값이 되는 연산자(`||`·`&&`·`??`·쉼표)인지 본다.
 *
 * @param kind 연산자 토큰 종류
 * @returns 그렇다면 true
 */
function isValueChoice(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.CommaToken;
}

/**
 * 대입의 왼쪽이 값을 담는 이름들이다: 식별자 자신, 그리고 구조 분해 대입 패턴 안에서 이름에 바로 담는 대상
 * (`({ config: alias } = …)`, `[alias] = …`, 기본값·나머지 포함)이다. 속성에 쓰는 대상(`alias.basePath`)은 이름을 새로 묶지 않는다.
 *
 * @param target 대입의 왼쪽
 * @param depth 패턴을 따라 들어간 깊이
 * @returns 이름 목록
 */
function assignedNames(target: ts.Expression, depth: number): string[] {
  const inner = unwrapExpression(target);
  if (depth > 32) return [];
  if (ts.isIdentifier(inner)) return [inner.text];
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) return assignedNames(inner.left, depth + 1);
  if (ts.isArrayLiteralExpression(inner)) return inner.elements.flatMap((element) => assignedNames(ts.isSpreadElement(element) ? element.expression : element, depth + 1));
  if (!ts.isObjectLiteralExpression(inner)) return [];
  return inner.properties.flatMap((property) => {
    if (ts.isPropertyAssignment(property)) return assignedNames(property.initializer, depth + 1);
    if (ts.isShorthandPropertyAssignment(property)) return [property.name.text];
    return ts.isSpreadAssignment(property) ? assignedNames(property.expression, depth + 1) : [];
  });
}

/**
 * 바인딩 이름(식별자 또는 구조 분해 패턴)이 선언하는 이름들이다.
 *
 * @param name 바인딩 이름
 * @returns 선언하는 이름 목록
 */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)));
}

/**
 * 파일 전체에서 값이나 속성이 바뀌는 이름을 모은다.
 *
 * @param sourceFile 파싱한 파일
 * @returns 변경 대상 이름 집합
 */
function collectMutatedNames(sourceFile: ts.SourceFile): Set<string> {
  const mutated = new Set<string>();
  const visit = (node: ts.Node): void => {
    for (const target of mutationTargets(node)) mutated.add(target);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return mutated;
}

/**
 * 노드가 바꾸는 이름들의 루트 이름을 돌려준다: 대입·복합 대입·증감·`delete`의 대상, `Object.assign`의 첫 인자, 반복문이 값을 넣는
 * 대상, 그리고 구조 분해 대입 패턴 안의 대상들이다. 예전에는 왼쪽이 패턴이면 아무 이름도 적지 않아
 * `({ basePath: alias.basePath } = { basePath: '/new' })`가 `alias`(와 그것이 가리키는 `config`)를 바꾸는 것을 놓쳤다(재검토 2차 M2).
 *
 * @param node 임의 노드
 * @returns 변경되는 루트 식별자 이름 목록
 */
function mutationTargets(node: ts.Node): string[] {
  if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) return patternRoots(node.left, 0);
  if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && isUpdateOperator(node.operator)) return patternRoots(node.operand, 0);
  if (ts.isDeleteExpression(node)) return patternRoots(node.expression, 0);
  if ((ts.isForOfStatement(node) || ts.isForInStatement(node)) && !ts.isVariableDeclarationList(node.initializer)) return patternRoots(node.initializer, 0);
  if (ts.isCallExpression(node) && isObjectAssign(node.expression) && node.arguments[0] !== undefined) return patternRoots(node.arguments[0], 0);
  return [];
}

/**
 * 대입 대상 식이 쓰는 루트 이름들이다. 객체·배열 패턴은 안쪽 대상(기본값 `{ k: x = 1 }`, 나머지 `...x` 포함)으로 펼친다.
 *
 * @param target 대입 대상 식
 * @param depth 패턴을 따라 들어간 깊이
 * @returns 루트 식별자 이름 목록
 */
function patternRoots(target: ts.Expression, depth: number): string[] {
  const inner = unwrapExpression(target);
  if (depth > 32) return [];
  if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.EqualsToken) return patternRoots(inner.left, depth + 1);
  if (ts.isSpreadElement(inner)) return patternRoots(inner.expression, depth + 1);
  if (ts.isArrayLiteralExpression(inner)) return inner.elements.flatMap((element) => patternRoots(element, depth + 1));
  if (ts.isObjectLiteralExpression(inner)) {
    return inner.properties.flatMap((property) => {
      if (ts.isPropertyAssignment(property)) return patternRoots(property.initializer, depth + 1);
      if (ts.isShorthandPropertyAssignment(property)) return [property.name.text];
      return ts.isSpreadAssignment(property) ? patternRoots(property.expression, depth + 1) : [];
    });
  }
  const root = rootName(inner);
  return root === undefined ? [] : [root];
}

/**
 * 할당 연산자(`=`, `+=`, `??=` …)인지 확인한다.
 *
 * @param kind 연산자 토큰 종류
 * @returns 할당 연산자면 true
 */
function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/**
 * 증감 연산자(`++`·`--`)인지 확인한다.
 *
 * @param operator 단항 연산자
 * @returns 증감 연산자면 true
 */
function isUpdateOperator(operator: ts.SyntaxKind): boolean {
  return operator === ts.SyntaxKind.PlusPlusToken || operator === ts.SyntaxKind.MinusMinusToken;
}

/**
 * 호출 대상이 `Object.assign`인지 확인한다.
 *
 * @param callee 호출 식의 대상
 * @returns `Object.assign`이면 true
 */
function isObjectAssign(callee: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(callee)
    && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object'
    && callee.name.text === 'assign';
}

/**
 * `a.b[c].d` 같은 접근 식의 루트 식별자 이름이다.
 *
 * @param expression 식
 * @returns 루트 식별자 이름 또는 undefined
 */
function rootName(expression: ts.Expression): string | undefined {
  const inner = unwrapExpression(expression);
  if (ts.isIdentifier(inner)) return inner.text;
  if (ts.isPropertyAccessExpression(inner) || ts.isElementAccessExpression(inner)) return rootName(inner.expression);
  return undefined;
}

/**
 * 값에 영향이 없는 괄호·타입 단언·`satisfies`·non-null 단언을 벗긴다.
 *
 * @param expression 식
 * @returns 벗긴 식
 */
export function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * 식을 벗기고, 변경되지 않은 최상위 상수 식별자면 초기값으로 따라간다.
 *
 * @param expression 식
 * @param bindings 바인딩 색인
 * @param depth 현재 추적 깊이
 * @returns 확정한 식. 순환·변경·깊이 초과면 undefined
 */
export function resolveExpression(
  expression: ts.Expression,
  bindings: ModuleBindings,
  depth = 0,
): ts.Expression | undefined {
  if (depth > MAX_RESOLUTION_DEPTH) return undefined;
  const inner = unwrapExpression(expression);
  if (!ts.isIdentifier(inner)) return inner;
  if (bindings.mutated.has(inner.text)) return undefined;
  const initializer = bindings.constants.get(inner.text);
  return initializer === undefined ? undefined : resolveExpression(initializer, bindings, depth + 1);
}

/**
 * 식이 문자열 리터럴(보간 없는 템플릿 포함)로 확정되면 그 값을 돌려준다.
 *
 * @param expression 식
 * @param bindings 바인딩 색인
 * @returns 문자열 또는 undefined
 */
export function resolveString(expression: ts.Expression, bindings: ModuleBindings): string | undefined {
  const resolved = resolveExpression(expression, bindings);
  if (resolved === undefined) return undefined;
  return ts.isStringLiteral(resolved) || ts.isNoSubstitutionTemplateLiteral(resolved) ? resolved.text : undefined;
}

/**
 * 식이 `true`·`false`로 확정되면 그 값을 돌려준다.
 *
 * @param expression 식
 * @param bindings 바인딩 색인
 * @returns 불리언 또는 undefined
 */
export function resolveBoolean(expression: ts.Expression, bindings: ModuleBindings): boolean | undefined {
  const resolved = resolveExpression(expression, bindings);
  if (resolved?.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (resolved?.kind === ts.SyntaxKind.FalseKeyword) return false;
  return undefined;
}

/**
 * 식이 문자열 리터럴만 담은 배열로 확정되면 그 값을 돌려준다.
 *
 * @param expression 식
 * @param bindings 바인딩 색인
 * @returns 문자열 배열 또는 undefined(전개·비리터럴 원소가 있으면)
 */
export function resolveStringArray(expression: ts.Expression, bindings: ModuleBindings): string[] | undefined {
  const resolved = resolveExpression(expression, bindings);
  if (resolved === undefined || !ts.isArrayLiteralExpression(resolved)) return undefined;
  const values: string[] = [];
  for (const element of resolved.elements) {
    const value = ts.isSpreadElement(element) ? undefined : resolveString(element, bindings);
    if (value === undefined) return undefined;
    values.push(value);
  }
  return values;
}
