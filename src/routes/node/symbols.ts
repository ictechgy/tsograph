/**
 * TypeChecker로 식별자·import를 선언까지 따라가는 도우미다.
 *
 * 의존성 패키지의 타입 선언이 없어도(`node_modules` 미설치) 동작해야 하므로, 패키지 import는 `getAliasedSymbol`로
 * 풀지 않고 import 선언의 모듈 지정자와 가져온 이름만 본다(`packageBindingOf`). 프로젝트 안의 import·재수출·
 * 기본 내보내기는 `getAliasedSymbol`로 선언까지 간다.
 */

import ts from 'typescript';

/** 패키지에서 가져온 이름이다(`import express from 'express'` → `{module: 'express', name: 'default'}`). */
export interface PackageBinding {
  readonly module: string;
  /** `default`, `*`(네임스페이스·CommonJS 전체), 또는 가져온 이름 */
  readonly name: string;
}

/**
 * 식을 감싼 괄호·타입 단언·`satisfies`·non-null·`await`를 벗긴다.
 *
 * @param expression 식
 * @returns 벗긴 식
 */
export function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current) || ts.isTypeAssertionExpression(current) || ts.isAwaitExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * 노드의 심볼을 얻는다. 없으면 undefined다.
 *
 * @param checker TypeChecker
 * @param node 식별자 등
 * @returns 심볼
 */
export function symbolAt(checker: ts.TypeChecker, node: ts.Node): ts.Symbol | undefined {
  try {
    return checker.getSymbolAtLocation(node);
  } catch {
    // 구문 오류가 있는 파일에서 checker가 던지는 경우는 해석하지 못한 것으로 본다.
    return undefined;
  }
}

/**
 * 식별자가 읽는 **값**의 심볼을 얻는다. 축약 속성의 이름(`{ app }`의 `app`)은 그 자리의 심볼이 객체의 속성이라, 값인 같은 이름의
 * 변수·매개변수 심볼로 바꿔 준다.
 *
 * @param checker TypeChecker
 * @param identifier 식별자
 * @returns 값 심볼
 */
export function valueSymbolAt(checker: ts.TypeChecker, identifier: ts.Identifier): ts.Symbol | undefined {
  const parent = identifier.parent as ts.Node | undefined;
  if (parent !== undefined && ts.isShorthandPropertyAssignment(parent) && parent.name === identifier) {
    try {
      return checker.getShorthandAssignmentValueSymbol(parent);
    } catch {
      // 구문 오류가 있는 파일에서 checker가 던지는 경우는 해석하지 못한 것으로 본다.
      return undefined;
    }
  }
  return symbolAt(checker, identifier);
}

/**
 * 별칭(import·재수출)을 끝까지 따라간다. 풀 수 없으면 원래 심볼이다.
 *
 * @param checker TypeChecker
 * @param symbol 심볼
 * @returns 풀린 심볼
 */
export function resolveAlias(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  if ((symbol.flags & ts.SymbolFlags.Alias) === 0) return symbol;
  try {
    const target = checker.getAliasedSymbol(symbol);
    return target.declarations === undefined || target.declarations.length === 0 ? symbol : target;
  } catch {
    // 모듈을 찾지 못한 import는 별칭 그대로 둔다(호출자가 패키지 바인딩으로 본다).
    return symbol;
  }
}

/**
 * 식별자가 가리키는 첫 선언을 얻는다(별칭을 푼 뒤).
 *
 * @param checker TypeChecker
 * @param identifier 식별자
 * @returns 선언 또는 undefined
 */
export function declarationOf(checker: ts.TypeChecker, identifier: ts.Node): ts.Declaration | undefined {
  const symbol = symbolAt(checker, identifier);
  if (symbol === undefined) return undefined;
  const resolved = resolveAlias(checker, symbol);
  return resolved.valueDeclaration ?? resolved.declarations?.[0];
}

/**
 * 식별자·속성 접근이 패키지에서 가져온 이름인지 본다. `import`·`import =`·`require` 세 형태를 받는다. 상대·절대 경로
 * 모듈(프로젝트 파일)은 패키지가 아니라서 undefined다.
 *
 * @param checker TypeChecker
 * @param expression 식별자 또는 `ns.member`
 * @returns 패키지 바인딩 또는 undefined
 */
export function packageBindingOf(checker: ts.TypeChecker, expression: ts.Expression): PackageBinding | undefined {
  const binding = anyModuleBinding(checker, expression);
  return binding !== undefined && isPackageSpecifier(binding.module) ? binding : undefined;
}

/**
 * 식별자·속성 접근이 가져온 모듈과 이름이다(프로젝트 모듈 포함).
 *
 * @param checker TypeChecker
 * @param expression 식별자 또는 `ns.member`
 * @returns 바인딩 또는 undefined
 */
function anyModuleBinding(checker: ts.TypeChecker, expression: ts.Expression): PackageBinding | undefined {
  const node = unwrap(expression);
  if (ts.isPropertyAccessExpression(node)) {
    const base = anyModuleBinding(checker, node.expression);
    if (base === undefined) return undefined;
    return base.name === '*' || base.name === 'default' ? { module: base.module, name: node.name.text } : undefined;
  }
  if (ts.isCallExpression(node)) return requireBinding(node);
  if (!ts.isIdentifier(node)) return undefined;
  const symbol = symbolAt(checker, node);
  const declaration = symbol?.declarations?.[0];
  return declaration === undefined ? undefined : bindingOfDeclaration(declaration);
}

/**
 * import·require 선언에서 패키지 바인딩을 만든다.
 *
 * @param declaration 선언
 * @returns 바인딩 또는 undefined
 */
function bindingOfDeclaration(declaration: ts.Declaration): PackageBinding | undefined {
  if (ts.isImportSpecifier(declaration)) {
    const module = moduleText(declaration.parent.parent.parent.moduleSpecifier);
    return module === undefined ? undefined : { module, name: (declaration.propertyName ?? declaration.name).text };
  }
  if (ts.isImportClause(declaration)) {
    const module = moduleText(declaration.parent.moduleSpecifier);
    return module === undefined ? undefined : { module, name: 'default' };
  }
  if (ts.isNamespaceImport(declaration)) {
    const module = moduleText(declaration.parent.parent.moduleSpecifier);
    return module === undefined ? undefined : { module, name: '*' };
  }
  if (ts.isImportEqualsDeclaration(declaration) && ts.isExternalModuleReference(declaration.moduleReference)) {
    const module = moduleText(declaration.moduleReference.expression);
    return module === undefined ? undefined : { module, name: '*' };
  }
  if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) return variableBinding(declaration);
  if (ts.isBindingElement(declaration)) return destructuredBinding(declaration);
  return undefined;
}

/**
 * `const x = require('m')`·`const x = require('m').y`의 바인딩이다.
 *
 * @param declaration 변수 선언
 * @returns 바인딩 또는 undefined
 */
function variableBinding(declaration: ts.VariableDeclaration): PackageBinding | undefined {
  if (!ts.isIdentifier(declaration.name)) return undefined;
  const initializer = unwrap(declaration.initializer!);
  if (ts.isCallExpression(initializer)) return requireBinding(initializer);
  if (ts.isPropertyAccessExpression(initializer) && ts.isCallExpression(unwrap(initializer.expression))) {
    const base = requireBinding(unwrap(initializer.expression) as ts.CallExpression);
    return base === undefined ? undefined : { module: base.module, name: initializer.name.text };
  }
  return undefined;
}

/**
 * `const { Router } = require('express')`의 바인딩이다.
 *
 * @param element 구조 분해 원소
 * @returns 바인딩 또는 undefined
 */
function destructuredBinding(element: ts.BindingElement): PackageBinding | undefined {
  const pattern = element.parent;
  if (!ts.isObjectBindingPattern(pattern) || !ts.isVariableDeclaration(pattern.parent) || pattern.parent.initializer === undefined) return undefined;
  const initializer = unwrap(pattern.parent.initializer);
  const base = ts.isCallExpression(initializer) ? requireBinding(initializer) : undefined;
  const property = element.propertyName ?? element.name;
  if (base === undefined || !ts.isIdentifier(property)) return undefined;
  return { module: base.module, name: property.text };
}

/**
 * `require('m')` 호출이면 `{module: 'm', name: '*'}`다.
 *
 * @param call 호출 식
 * @returns 바인딩 또는 undefined
 */
export function requireBinding(call: ts.CallExpression): PackageBinding | undefined {
  if (!ts.isIdentifier(call.expression) || call.expression.text !== 'require' || call.arguments.length !== 1) return undefined;
  if (isLocalRequire(call.expression)) return undefined;
  const module = moduleText(call.arguments[0]!);
  return module === undefined ? undefined : { module, name: '*' };
}

/**
 * 이 자리의 `require`가 CommonJS 로더가 아니라 프로젝트가 선언한 같은 이름의 바인딩(매개변수, 지역 함수·변수, 반복문 변수,
 * import)인지 어휘 스코프로 본다. `const require = createRequire(import.meta.url)`은 Node의 로더를 만드는 표준 모양이라 로더로
 * 두되, 그 `createRequire`가 `module`·`node:module`에서 온 것일 때만이다.
 *
 * @param identifier 호출 대상 `require`
 * @returns 지역 바인딩이면 true
 */
function isLocalRequire(identifier: ts.Identifier): boolean {
  const found = nearestBinding(identifier, 'require');
  if (found === undefined) return false;
  return !(found.kind === 'variable' && ts.isIdentifier(found.declaration.name) && isCreateRequireCall(found.declaration.initializer));
}

/** 어휘 스코프에서 찾은 이름의 바인딩이다. */
type LexicalBinding =
  /** 변수 선언(`const x = …`, `const { x } = …`) */
  | { readonly kind: 'variable'; readonly declaration: ts.VariableDeclaration; readonly element: ts.BindingElement | undefined }
  /** `import` 선언이 들여온 이름 */
  | { readonly kind: 'import'; readonly module: string | undefined; readonly imported: string }
  /** 매개변수, 함수·클래스 선언, catch 변수처럼 값의 출처를 따라가지 않는 바인딩 */
  | { readonly kind: 'other' };

/**
 * 식별자가 있는 자리에서 보이는 가장 가까운 같은 이름의 바인딩을 구문만으로 찾는다(TypeChecker 없이, `declare` 선언 제외).
 * 반복문 머리의 변수(`for (const require of …)`)와 함수·catch 매개변수, 블록의 선언을 안쪽 스코프부터 본다.
 *
 * @param identifier 식별자
 * @param name 찾는 이름
 * @returns 바인딩, 프로젝트가 선언하지 않았으면 undefined
 */
function nearestBinding(identifier: ts.Node, name: string): LexicalBinding | undefined {
  let inner: ts.Node = identifier;
  for (let node = identifier.parent as ts.Node | undefined; node !== undefined; inner = node, node = node.parent) {
    if (ts.isFunctionLike(node) && node.parameters.some((parameter) => bindsName(parameter.name, name))) return { kind: 'other' };
    if ((ts.isFunctionExpression(node) || ts.isClassExpression(node)) && node.name?.text === name) return { kind: 'other' };
    if (ts.isCatchClause(node) && node.variableDeclaration !== undefined && bindsName(node.variableDeclaration.name, name)) return { kind: 'other' };
    if ((ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) && node.initializer !== undefined && ts.isVariableDeclarationList(node.initializer)) {
      // 반복문 머리의 변수는 반복마다 값을 받으므로 초기값이 있어도 출처를 따라가지 않는다.
      if (node.initializer.declarations.some((declaration) => bindsName(declaration.name, name))) return { kind: 'other' };
    }
    const statements = ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node) || ts.isCaseClause(node) || ts.isDefaultClause(node) ? node.statements : undefined;
    for (const statement of statements ?? []) {
      const found = statementBinding(statement, name);
      if (found !== undefined) return found;
    }
    // `var`는 중첩 블록에 있어도 감싼 함수(또는 파일) 전체에서 보인다. 예전에는 블록의 직접 문장만 보아
    // `function run() { if (true) { var require = …; } require('axios'); }`의 `require`를 Node의 로더로 읽었다(재검토 2차 M1).
    // 다만 매개변수 기본값 식은 본문과 다른 스코프에서 평가되어 본문의 `var`를 보지 못한다:
    // `function run(p = require('axios').get('/real')) { var require = …; }`의 기본값 속 `require`는 바깥의 로더다(재검토 3차 M1).
    const inParameters = ts.isFunctionLike(node) && inner !== (node as { body?: ts.Node }).body;
    if (!inParameters && (ts.isFunctionLike(node) || ts.isSourceFile(node) || ts.isModuleBlock(node) || ts.isClassStaticBlockDeclaration(node))) {
      const hoisted = hoistedVarBinding(node, name);
      if (hoisted !== undefined) return hoisted;
    }
  }
  return undefined;
}

/**
 * 함수(또는 파일) 안의 중첩 문장에서 그 이름을 선언하는 `var`를 찾는다(안쪽 함수·클래스는 제 스코프라 건너뛴다). 선언이 하나면 그
 * 변수의 바인딩이고, 둘 이상이면 어느 초기값인지 몰라 출처를 따라가지 않는 바인딩이다.
 *
 * @param scope 함수·파일
 * @param name 찾는 이름
 * @returns 바인딩 또는 undefined
 */
function hoistedVarBinding(scope: ts.Node, name: string): LexicalBinding | undefined {
  const found: ts.VariableDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isModuleDeclaration(node)) return;
    if (ts.isVariableDeclarationList(node) && (node.flags & ts.NodeFlags.BlockScoped) === 0 && !(ts.isVariableStatement(node.parent) && isAmbient(node.parent))) {
      for (const declaration of node.declarations) {
        if (bindsName(declaration.name, name)) found.push(declaration);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(scope, visit);
  const [declaration] = found;
  if (declaration === undefined) return undefined;
  // 반복문 머리의 `var`는 반복마다 값을 받으므로 초기값을 따라가지 않는다.
  const loopHead = !ts.isVariableStatement(declaration.parent.parent);
  if (found.length > 1 || loopHead) return { kind: 'other' };
  return { kind: 'variable', declaration, element: ts.isIdentifier(declaration.name) ? undefined : topLevelElement(declaration.name, name) };
}

/**
 * 문장이 그 이름의 바인딩을 선언하면 돌려준다(`declare` 선언은 값을 만들지 않으므로 제외).
 *
 * @param statement 문장
 * @param name 찾는 이름
 * @returns 바인딩 또는 undefined
 */
function statementBinding(statement: ts.Statement, name: string): LexicalBinding | undefined {
  if (isAmbient(statement)) return undefined;
  if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name) return { kind: 'other' };
  if (ts.isImportEqualsDeclaration(statement) && statement.name.text === name) {
    const reference = statement.moduleReference;
    return { kind: 'import', module: ts.isExternalModuleReference(reference) ? moduleText(reference.expression) : undefined, imported: '*' };
  }
  if (ts.isImportDeclaration(statement)) return importBinding(statement, name);
  if (!ts.isVariableStatement(statement)) return undefined;
  for (const declaration of statement.declarationList.declarations) {
    if (bindsName(declaration.name, name)) return { kind: 'variable', declaration, element: ts.isIdentifier(declaration.name) ? undefined : topLevelElement(declaration.name, name) };
  }
  return undefined;
}

/**
 * `import` 선언이 그 이름을 들여오면 모듈과 들여온 이름을 돌려준다.
 *
 * @param statement import 선언
 * @param name 찾는 이름
 * @returns 바인딩 또는 undefined
 */
function importBinding(statement: ts.ImportDeclaration, name: string): LexicalBinding | undefined {
  const clause = statement.importClause;
  const module = moduleText(statement.moduleSpecifier);
  if (clause?.name?.text === name) return { kind: 'import', module, imported: 'default' };
  const named = clause?.namedBindings;
  if (named === undefined) return undefined;
  if (ts.isNamespaceImport(named)) return named.name.text === name ? { kind: 'import', module, imported: '*' } : undefined;
  const element = named.elements.find((entry) => entry.name.text === name);
  return element === undefined ? undefined : { kind: 'import', module, imported: (element.propertyName ?? element.name).text };
}

/**
 * 객체 구조 분해 패턴의 첫 단계에서 그 이름을 묶는 원소다(`const { createRequire } = …`). 중첩 패턴·배열 패턴이면 undefined다.
 *
 * @param pattern 패턴
 * @param name 찾는 이름
 * @returns 원소 또는 undefined
 */
function topLevelElement(pattern: ts.BindingPattern, name: string): ts.BindingElement | undefined {
  if (!ts.isObjectBindingPattern(pattern)) return undefined;
  return pattern.elements.find((element) => ts.isIdentifier(element.name) && element.name.text === name && element.dotDotDotToken === undefined);
}

/**
 * 문장이 `declare`로 타입만 알리는 선언인지 본다. `declare const require: any`는 값을 만들지 않고 런타임의 CommonJS 로더에
 * 타입을 붙일 뿐이라 지역 바인딩이 아니다.
 *
 * @param statement 문장
 * @returns ambient 선언이면 true
 */
function isAmbient(statement: ts.Statement): boolean {
  return ts.canHaveModifiers(statement) && ts.getModifiers(statement)?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword) === true;
}

/**
 * 바인딩 이름(식별자 또는 구조 분해 패턴)이 그 이름을 묶는지 본다.
 *
 * @param name 바인딩 이름
 * @param text 찾는 이름
 * @returns 묶으면 true
 */
function bindsName(name: ts.BindingName, text: string): boolean {
  if (ts.isIdentifier(name)) return name.text === text;
  return name.elements.some((element) => !ts.isOmittedExpression(element) && bindsName(element.name, text));
}

/** Node의 `createRequire`를 내보내는 모듈 지정자다. */
const NODE_MODULE_SPECIFIERS = new Set(['module', 'node:module']);

/** 출처를 따지는 중인 `createRequire` 호출이다(`require`와 `createRequire`가 서로를 초기값으로 쓰는 순환을 끊는다). */
const createRequireInProgress = new Set<ts.Node>();

/**
 * 초기값이 Node의 `createRequire(…)` 호출인지 본다. 이름만 같은 프로젝트 함수(`function createRequire() { … }`)가 만든 값은
 * CommonJS 로더가 아니므로, 호출 대상이 `module`·`node:module`에서 온 것일 때만 인정한다: `import { createRequire } from`,
 * `const { createRequire } = require('module')`, 그 모듈의 기본·네임스페이스 가져오기의 `.createRequire`,
 * `require('module').createRequire`.
 *
 * @param initializer 초기값
 * @returns 맞으면 true
 */
function isCreateRequireCall(initializer: ts.Expression | undefined): boolean {
  const node = initializer === undefined ? undefined : unwrap(initializer);
  if (node === undefined || !ts.isCallExpression(node) || createRequireInProgress.has(node)) return false;
  createRequireInProgress.add(node);
  try {
    const callee = unwrap(node.expression);
    if (ts.isIdentifier(callee)) return callee.text === 'createRequire' && nodeModuleMember(callee) === 'createRequire';
    if (!ts.isPropertyAccessExpression(callee) || callee.name.text !== 'createRequire') return false;
    const owner = unwrap(callee.expression);
    if (ts.isCallExpression(owner)) return isNodeModule(requireBinding(owner));
    return ts.isIdentifier(owner) && ['default', '*'].includes(nodeModuleMember(owner) ?? '');
  } finally {
    createRequireInProgress.delete(node);
  }
}

/**
 * 식별자가 `module`·`node:module`에서 들여온 바인딩이면 들여온 이름(`createRequire`, `default`, `*`)을 돌려준다.
 *
 * @param identifier 식별자
 * @returns 들여온 이름, 그 모듈의 것이 아니면 undefined
 */
function nodeModuleMember(identifier: ts.Identifier): string | undefined {
  const found = nearestBinding(identifier, identifier.text);
  if (found === undefined || found.kind === 'other') return undefined;
  if (found.kind === 'import') return found.module !== undefined && NODE_MODULE_SPECIFIERS.has(found.module) ? found.imported : undefined;
  const binding = found.element !== undefined ? destructuredBinding(found.element) : ts.isIdentifier(found.declaration.name) && found.declaration.initializer !== undefined ? variableBinding(found.declaration) : undefined;
  return binding !== undefined && isNodeModule(binding) ? binding.name : undefined;
}

/**
 * 바인딩이 `module`·`node:module`의 것인지 본다.
 *
 * @param binding 바인딩
 * @returns 맞으면 true
 */
function isNodeModule(binding: PackageBinding | undefined): boolean {
  return binding !== undefined && NODE_MODULE_SPECIFIERS.has(binding.module);
}

/**
 * 모듈 지정자 문자열을 얻는다.
 *
 * @param node 지정자 식
 * @returns 문자열 또는 undefined
 */
function moduleText(node: ts.Node): string | undefined {
  return ts.isStringLiteralLike(node) ? node.text : undefined;
}

/**
 * 모듈 지정자가 패키지(상대·절대 경로가 아닌 것)인지 본다.
 *
 * @param module 모듈 지정자
 * @returns 패키지면 true
 */
function isPackageSpecifier(module: string): boolean {
  return !module.startsWith('.') && !module.startsWith('/');
}

/**
 * 호출·new 식이 패키지의 특정 이름을 부르는지 본다(`express()`, `new Hono()`, `express.Router()`).
 *
 * @param checker TypeChecker
 * @param callee 호출 대상 식
 * @param modules 패키지 이름 목록
 * @param names 가져온 이름 목록(`default`·`*` 포함 가능)
 * @returns 맞으면 그 바인딩
 */
export function calleeFromPackage(checker: ts.TypeChecker, callee: ts.Expression, modules: readonly string[], names: readonly string[]): PackageBinding | undefined {
  const binding = packageBindingOf(checker, callee);
  return binding !== undefined && modules.includes(binding.module) && names.includes(binding.name) ? binding : undefined;
}

/**
 * 노드를 감싼 가장 가까운 함수형 선언(함수·메서드·화살표·접근자)을 찾는다.
 *
 * @param node 노드
 * @returns 함수형 선언 또는 undefined(모듈 최상위)
 */
export function enclosingFunction(node: ts.Node): ts.SignatureDeclaration | undefined {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isFunctionLike(current)) return current;
  }
  return undefined;
}

/**
 * 라우터·앱 값의 타입에 있는 속성 이름이다. Express `Router`·`Application`은 `route`·`stack`, @koa/router `routes()`의
 * 반환 타입(`RouterComposedMiddleware`)은 `router`, 라우터 자체는 `routes`를 가진다. 일반 미들웨어 함수 타입에는 없다.
 */
const ROUTER_TYPE_MARKERS = ['route', 'routes', 'router', 'stack'] as const;

/**
 * 풀지 못한 `use()` 인자가 라우터(그래서 라우트)를 담을 수 있는지 타입으로 가늠한다. 타입을 모르면(`any`·`unknown`,
 * 해석 실패, 펼침 인자) 담을 수 있다고 본다 — 라우트가 조용히 빠지는 것보다 한계로 알리는 편이 안전하기 때문이다.
 *
 * @param checker TypeChecker
 * @param expression 인자 식
 * @returns 라우터일 수 있으면 true
 */
export function mayCarryRoutes(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  if (ts.isSpreadElement(expression)) return true;
  const type = checker.getTypeAtLocation(expression);
  const parts = type.isUnion() || type.isIntersection() ? type.types : [type];
  return parts.some((part) => (part.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 || ROUTER_TYPE_MARKERS.some((name) => part.getProperty(name) !== undefined));
}
