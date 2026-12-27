/**
 * `prisma.config.*`에서 스키마·TypedSQL 경로를 정적으로 읽는다.
 *
 * 설정 파일은 코드라 실행하지 않는다(분석 대상 코드를 실행하지 않는 제품 불변 조건). default
 * export 객체(`defineConfig({...})`, 객체 리터럴, 같은 파일의 const, `satisfies`·`as` 래퍼)의
 * `schema`와 `typedSql.path`가 문자열 리터럴일 때만 값으로 인정한다. 그 밖의 식(`path.join(...)`,
 * 환경 변수)은 "읽지 못함"으로 알려 호출자가 추측 대신 limitation을 내게 한다.
 *
 * 인자를 그대로 돌려주는 호출은 `prisma/config`(또는 그것이 다시 내보내는 `@prisma/config`)에서 가져온
 * `defineConfig`뿐이다. 프로젝트 함수(`adjust({...})`)는 다른 객체를 돌려줄 수 있어 풀지 않는다. 설정 객체를 담은
 * const의 속성을 뒤에서 바꾸거나(`c.schema = …`, 구조 분해 대입 `({ schema: c.schema } = …)`) 다른 곳에 넘기면 리터럴의 값을
 * 믿지 않는다. `require('prisma/config')`는 파일이 `require`라는 이름을 따로 선언하지 않을 때만(Node의 `createRequire()`로 만든
 * 로더 제외) 설정 모듈이다.
 *
 * 변경은 **최상위 필드별로** 센다. `module.exports.typedSql`을 바꾸거나 다른 이름에 담으면 `typedSql.path`만 믿지 않고,
 * 건드리지 않은 `schema`는 그대로 읽는다. 어느 필드인지 모르는 변경(객체 전체를 넘기기, 계산한 키로 쓰기)만 둘 다 버린다.
 * 예전에는 어떤 변경이든 설정 전체를 버려, `typedSql` 하나를 바꾼 패키지의 스키마가 통째로 빠지고 그 패키지의 호출이 다른
 * 패키지의 스키마 이름으로 확정됐다(재검토 5차 H10).
 */

import ts from 'typescript';

import { parseWithinSyntaxDepth, TOO_DEEP } from './syntax-depth.ts';

/** 설정 속성 하나의 정적 값이다. */
export type ConfigValue =
  | { readonly kind: 'absent' }
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'unresolved' };

/** 설정 파일에서 읽은 경로들이다. 경로는 설정 파일 디렉터리 기준 원문이다. */
export interface PrismaConfigPaths {
  readonly schema: ConfigValue;
  readonly typedSqlPath: ConfigValue;
}

/** Prisma 7이 찾는 설정 파일 후보다(c12 탐색 순서, 디렉터리 기준 상대 경로). */
export const PRISMA_CONFIG_CANDIDATES: readonly string[] = [
  ...['js', 'ts', 'mjs', 'cjs', 'mts', 'cts'].map((extension) => `prisma.config.${extension}`),
  ...['js', 'ts', 'mjs', 'cjs', 'mts', 'cts'].map((extension) => `.config/prisma.${extension}`),
  ...['js', 'ts', 'mjs', 'cjs', 'mts', 'cts'].map((extension) => `.config/prisma.config.${extension}`),
];

const ABSENT: ConfigValue = { kind: 'absent' };
const UNRESOLVED: ConfigValue = { kind: 'unresolved' };

/** 설정 객체에서 선언 뒤에 바뀌었을 수 있는 최상위 필드다. */
interface TouchedFields {
  /** 어느 필드인지 모르는 변경(객체 전체를 넘기기, 계산한 키로 쓰기)이 있으면 true다. */
  all: boolean;
  /** 바뀌었을 수 있는 최상위 키다. */
  readonly keys: Set<string>;
}

/** 값 참조 하나가 설정 객체에 하는 일이다: 읽기만 하면 `'read'`, 바꿀 수 있으면 그 최상위 키(모르면 undefined)다. */
type Touch = 'read' | { readonly key: string | undefined };

/** 어느 필드인지 모르는 변경이다. */
const ANY_FIELD: Touch = { key: undefined };

/**
 * 변경 하나를 필드 목록에 적는다.
 *
 * @param touched 필드 목록(갱신된다)
 * @param touch 값 참조가 하는 일
 */
function recordTouch(touched: TouchedFields, touch: Touch): void {
  if (touch === 'read') return;
  if (touch.key === undefined) touched.all = true;
  else touched.keys.add(touch.key);
}

/**
 * 설정 파일 텍스트에서 경로를 읽는다.
 *
 * @param fileName 파일 이름(스크립트 종류 판정용)
 * @param text 파일 텍스트
 * @returns 경로들. default export 객체를 찾지 못하면 둘 다 unresolved
 */
export function readPrismaConfig(fileName: string, text: string): PrismaConfigPaths {
  const kind = /\.[cm]?js$/u.test(fileName) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  // 파서가 스택을 넘기거나 구문이 소스와 같은 깊이 상한을 넘는 설정은 값을 읽지 않는다(읽지 못한 설정과 같은 계수).
  const sourceFile = parseWithinSyntaxDepth(() => ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, kind));
  if (sourceFile === TOO_DEEP) return { schema: UNRESOLVED, typedSqlPath: UNRESOLVED };
  const touched: TouchedFields = { all: false, keys: new Set() };
  const config = defaultExportObject(sourceFile, touched);
  if (config !== undefined) {
    recordExportTouches(sourceFile, config, touched);
    recordMethodTouches(config, config, undefined, touched);
  }
  if (config === undefined || touched.all) return { schema: UNRESOLVED, typedSqlPath: UNRESOLVED };
  const typedSql = propertyValue(config, 'typedSql');
  return {
    schema: touched.keys.has('schema') ? UNRESOLVED : stringValue(propertyValue(config, 'schema')),
    typedSqlPath: touched.keys.has('typedSql') ? UNRESOLVED : typedSql === 'absent' ? ABSENT : nestedString(typedSql, 'path'),
  };
}

/** `defineConfig`를 내보내는 Prisma 설정 모듈이다(`prisma/config`는 `@prisma/config`를 다시 내보낸다). */
const CONFIG_MODULES: ReadonlySet<string> = new Set(['prisma/config', '@prisma/config']);


/**
 * default export(ESM `export default`, CJS `module.exports =`)의 설정 객체 리터럴을 찾는다. default export가 둘 이상이면
 * (뒤의 `module.exports =`가 앞을 덮는다) 어느 것도 확정하지 않는다.
 *
 * @param sourceFile 소스 파일
 * @param touched 바뀌었을 수 있는 필드(갱신된다)
 * @returns 객체 리터럴 또는 undefined
 */
function defaultExportObject(sourceFile: ts.SourceFile, touched: TouchedFields): ts.ObjectLiteralExpression | undefined {
  const exported: ts.Expression[] = [];
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement)) exported.push(statement.expression);
    else if (ts.isExpressionStatement(statement) && isModuleExportsAssignment(statement.expression)) {
      exported.push((statement.expression as ts.BinaryExpression).right);
    }
  }
  return exported.length === 1 ? configObject(exported[0]!, sourceFile, touched) : undefined;
}

/**
 * 식을 설정 객체 리터럴로 푼다(래퍼·`prisma/config`의 `defineConfig` 호출·같은 파일의 const). const를 거치면 그 이름으로
 * 한 변경을 필드 목록에 적는다.
 *
 * @param expression 식
 * @param sourceFile 소스 파일
 * @param touched 바뀌었을 수 있는 필드(갱신된다)
 * @param depth 재귀 깊이(순환 방지)
 * @returns 객체 리터럴 또는 undefined
 */
function configObject(expression: ts.Expression, sourceFile: ts.SourceFile, touched: TouchedFields, depth = 0): ts.ObjectLiteralExpression | undefined {
  if (depth > 8) return undefined;
  const inner = unwrap(expression);
  if (ts.isObjectLiteralExpression(inner)) return inner;
  if (ts.isCallExpression(inner) && inner.arguments.length === 1 && isDefineConfig(inner.expression, sourceFile)) {
    return configObject(inner.arguments[0]!, sourceFile, touched, depth + 1);
  }
  if (ts.isIdentifier(inner)) {
    const initializer = constInitializer(sourceFile, inner.text);
    const literal = initializer === undefined ? undefined : configObject(initializer, sourceFile, touched, depth + 1);
    if (literal !== undefined) recordBindingTouches(sourceFile, inner, literal, touched);
    return literal;
  }
  return undefined;
}

/**
 * 호출 대상이 Prisma 설정 모듈에서 가져온 `defineConfig`인지 본다: `import { defineConfig } from 'prisma/config'`(별칭
 * 포함), 이름공간·기본 import나 `require('prisma/config')`의 `.defineConfig`, `require` 구조 분해. 같은 이름의 최상위
 * 선언이 하나 더 있으면(가린 바인딩) 인정하지 않는다.
 *
 * @param callee 호출 대상 식
 * @param sourceFile 소스 파일
 * @returns 맞으면 true
 */
function isDefineConfig(callee: ts.Expression, sourceFile: ts.SourceFile): boolean {
  const target = unwrap(callee);
  if (ts.isIdentifier(target)) return topLevelBindings(sourceFile, target.text).join() === 'defineConfig';
  if (!ts.isPropertyAccessExpression(target) || target.name.text !== 'defineConfig') return false;
  const owner = unwrap(target.expression);
  if (ts.isIdentifier(owner)) return topLevelBindings(sourceFile, owner.text).join() === '*';
  return ts.isCallExpression(owner) && requiredConfigModule(owner);
}

/**
 * 최상위에서 이름을 묶는 선언들이 Prisma 설정 모듈의 무엇을 가리키는지 모은다: export 이름, 모듈 전체면 `*`, 설정 모듈이
 * 아닌 선언이면 `?`다. 호출자는 결과가 정확히 하나의 기대한 값일 때만 인정한다.
 *
 * @param sourceFile 소스 파일
 * @param name 지역 이름
 * @returns 선언마다 가리키는 것
 */
function topLevelBindings(sourceFile: ts.SourceFile, name: string): string[] {
  const found: string[] = [];
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) found.push(...importedNames(statement, name));
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) found.push(...requiredNames(declaration, name));
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name?.text === name) found.push('?');
  }
  return found;
}

/**
 * import 선언이 이름을 묶으면 그것이 가리키는 것을 돌려준다.
 *
 * @param statement import 선언
 * @param name 지역 이름
 * @returns 가리키는 것(묶지 않으면 빈 목록)
 */
function importedNames(statement: ts.ImportDeclaration, name: string): string[] {
  const clause = statement.importClause;
  const isConfigModule = ts.isStringLiteralLike(statement.moduleSpecifier) && CONFIG_MODULES.has(statement.moduleSpecifier.text);
  const found: string[] = [];
  if (clause?.name?.text === name) found.push(isConfigModule ? '*' : '?');
  const bindings = clause?.namedBindings;
  if (bindings !== undefined && ts.isNamespaceImport(bindings) && bindings.name.text === name) found.push(isConfigModule ? '*' : '?');
  if (bindings !== undefined && ts.isNamedImports(bindings)) {
    for (const element of bindings.elements) {
      if (element.name.text === name) found.push(isConfigModule ? (element.propertyName ?? element.name).text : '?');
    }
  }
  return found;
}

/**
 * 변수 선언이 이름을 묶으면 그것이 가리키는 것을 돌려준다(`const x = require('prisma/config')`, `const { defineConfig } = …`).
 *
 * @param declaration 변수 선언
 * @param name 지역 이름
 * @returns 가리키는 것(묶지 않으면 빈 목록)
 */
function requiredNames(declaration: ts.VariableDeclaration, name: string): string[] {
  const initializer = declaration.initializer === undefined ? undefined : unwrap(declaration.initializer);
  const isConst = (declaration.parent.flags & ts.NodeFlags.Const) !== 0;
  const isConfigModule = isConst && initializer !== undefined && ts.isCallExpression(initializer) && requiredConfigModule(initializer);
  if (ts.isIdentifier(declaration.name)) return declaration.name.text === name ? [isConfigModule ? '*' : '?'] : [];
  if (!ts.isObjectBindingPattern(declaration.name)) return declaration.name.getText().includes(name) ? ['?'] : [];
  const found: string[] = [];
  for (const element of declaration.name.elements) {
    if (!ts.isIdentifier(element.name)) found.push('?');
    else if (element.name.text === name) {
      const key = element.propertyName ?? element.name;
      found.push(isConfigModule && element.dotDotDotToken === undefined && ts.isIdentifier(key) ? key.text : '?');
    }
  }
  return found;
}

/**
 * 호출이 `require('prisma/config')`(또는 `@prisma/config`)인지 본다.
 *
 * @param call 호출 식
 * @returns 맞으면 true
 */
function requiredConfigModule(call: ts.CallExpression): boolean {
  const [argument] = call.arguments;
  return ts.isIdentifier(call.expression) && call.expression.text === 'require' && call.arguments.length === 1
    && argument !== undefined && ts.isStringLiteralLike(argument) && CONFIG_MODULES.has(argument.text)
    && requireIsLoader(call.getSourceFile());
}

/** 파일 → 그 파일의 `require`가 CommonJS 로더인지 메모다. */
const requireLoaderMemo = new WeakMap<ts.SourceFile, boolean>();

/** Node의 `createRequire`를 내보내는 모듈 지정자다. */
const NODE_MODULE_SPECIFIERS: ReadonlySet<string> = new Set(['module', 'node:module']);

/**
 * 파일 안의 `require`가 CommonJS 로더인지 본다. 파일이 `require`라는 이름을 선언하면(변수·함수·매개변수·import, 어느 스코프든)
 * `require('prisma/config')`가 설정 모듈을 준다고 증명하지 못한다 — `const require = () => ({ defineConfig: (c) => ({ ...c,
 * schema: 'live.prisma' }) })` 같은 지역 함수일 수 있다. `module`·`node:module`의 `createRequire(…)`로 만든 것만 로더로 둔다.
 *
 * @param sourceFile 소스 파일
 * @returns 로더면 true
 */
function requireIsLoader(sourceFile: ts.SourceFile): boolean {
  const known = requireLoaderMemo.get(sourceFile);
  if (known !== undefined) return known;
  const loader = bindingNames(sourceFile, 'require').every((name) => isCreateRequireBinding(name, sourceFile))
    && !isReassignedName(sourceFile, 'require');
  requireLoaderMemo.set(sourceFile, loader);
  return loader;
}

/**
 * 파일에서 그 이름을 선언하는 식별자를 모은다(변수·구조 분해·매개변수·함수·클래스·import, 모든 스코프).
 *
 * @param sourceFile 소스 파일
 * @param text 이름
 * @returns 선언 이름 식별자
 */
function bindingNames(sourceFile: ts.SourceFile, text: string): ts.Identifier[] {
  const found: ts.Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === text && isBindingName(node)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * 파일이 그 이름에 다시 대입하는지 본다(`require = …`, `({ require } = …)`, `for (require of …)`). 선언이 없는 전역
 * `require`도 대입하면 로더가 아닐 수 있다.
 *
 * @param sourceFile 소스 파일
 * @param text 이름
 * @returns 대입하면 true
 */
function isReassignedName(sourceFile: ts.SourceFile, text: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === text) {
      found = ts.isShorthandPropertyAssignment(node.parent) ? isAssignmentTarget(node.parent.parent) : isAssignmentTarget(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

/**
 * 식별자가 이름을 선언하는 자리인지 본다.
 *
 * @param node 식별자
 * @returns 선언 이름이면 true
 */
function isBindingName(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) return parent.name === node;
  if (ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isClassDeclaration(parent) || ts.isClassExpression(parent)) return parent.name === node;
  return (ts.isImportClause(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceImport(parent) || ts.isImportEqualsDeclaration(parent)) && parent.name === node;
}

/**
 * `require` 선언이 `const require = createRequire(…)`이고 그 `createRequire`가 `module`·`node:module`에서 가져온 유일한
 * 바인딩인지 본다.
 *
 * @param name `require` 선언 이름
 * @param sourceFile 소스 파일
 * @returns 맞으면 true
 */
function isCreateRequireBinding(name: ts.Identifier, sourceFile: ts.SourceFile): boolean {
  const declaration = name.parent;
  const initializer = ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined ? unwrap(declaration.initializer) : undefined;
  if (initializer === undefined || !ts.isCallExpression(initializer) || !ts.isIdentifier(initializer.expression) || initializer.expression.text !== 'createRequire') return false;
  const [only, ...others] = bindingNames(sourceFile, 'createRequire');
  if (only === undefined || others.length > 0 || !ts.isImportSpecifier(only.parent)) return false;
  const specifier = only.parent.parent.parent.parent.moduleSpecifier;
  return (only.parent.propertyName ?? only.parent.name).text === 'createRequire' && ts.isStringLiteralLike(specifier) && NODE_MODULE_SPECIFIERS.has(specifier.text);
}

/**
 * 설정 객체를 담은 const를 이 참조 말고 어디서 바꿀 수 있는지 모은다. 속성 쓰기(`c.schema = …`, `delete c.x`)와 멤버를 값으로
 * 넘기기(`const t = c.typedSql`)는 그 최상위 필드를, 객체 전체를 넘기기(`Object.assign(c, …)`, 인자·별칭·전개)와 계산한 키는
 * 모든 필드를 건드린 것이다 — 그 필드의 리터럴 값이 export 시점의 값이라고 증명하지 못한다. 이름만 보므로 안쪽 스코프의 같은
 * 이름도 보수적으로 센다.
 *
 * @param sourceFile 소스 파일
 * @param reference 설정으로 이어지는 참조(이 식별자는 세지 않는다)
 * @param config 그 const가 담은 설정 객체 리터럴(읽은 멤버가 객체인지 본다)
 * @param touched 바뀌었을 수 있는 필드(갱신된다)
 */
function recordBindingTouches(sourceFile: ts.SourceFile, reference: ts.Identifier, config: ts.ObjectLiteralExpression, touched: TouchedFields): void {
  const visit = (node: ts.Node): void => {
    if (touched.all) return;
    if (ts.isIdentifier(node) && node.text === reference.text && node !== reference && isValueUse(node)) recordTouch(touched, touchOf(node, config));
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/**
 * 식별자가 값을 가리키는 자리인지 본다(선언 이름, 속성 이름·키는 아니다).
 *
 * @param node 식별자
 * @returns 값 참조면 true
 */
function isValueUse(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.name === node) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  return !ts.isTypeNode(parent);
}

/**
 * 값 참조가 속성을 읽기만 하는 자리(`c.schema`, `c.typedSql.path`)인지 본다. 사슬을 감싼 괄호·타입 단언·non-null은 값을
 * 바꾸지 않으므로 벗기고 본다. 예전에는 괄호에서 멈춰 `delete (module.exports.schema)`·`(c.schema)++`·
 * `(module.exports).schema = …`를 읽기로 봤다(재검토 3차 H10).
 *
 * 읽은 멤버가 **객체**면(`c.typedSql`) 그 값을 받은 쪽이 속성을 바꿀 수 있다: `Object.assign(c.typedSql, { path: 'live' })`,
 * `const t = c.typedSql; t.path = 'live'`. 그래서 설정 리터럴에서 그 경로의 값이 문자열 같은 원시 리터럴이거나 없는 키일 때,
 * 또는 값을 어디에도 넘기지 않는 자리(식 문장, 조건, 비교, `typeof`)일 때만 읽기다. 예전에는 사슬의 끝이 어디로 가는지 보지 않아
 * 바뀐 `typedSql.path` 대신 리터럴의 `'old'`를 확정했다(재검토 4차 H10).
 *
 * 읽기가 아니면 사슬의 첫 키가 바뀔 수 있는 최상위 필드다. 키가 없거나(객체 자체를 쓴다) 계산한 키면 어느 필드인지 모른다.
 * 설정 객체의 메서드를 부르면(`module.exports.configure()`, `c.init()`) 그 본문의 `this`가 설정 객체라 어느 필드든 바꿀 수 있다.
 * 예전에는 부른 멤버의 이름(`configure`)만 건드린 것으로 적어, `configure() { this.schema = …; this.typedSql.path = … }`가 바꾼
 * 두 경로를 리터럴의 옛 값으로 확정했다(재검토 6차 H10). 안쪽 객체의 메서드(`c.typedSql.set()`)는 그 최상위 필드만 건드린다.
 *
 * @param node 식별자(또는 설정 객체의 메서드 안에서 그 객체를 가리키는 `this`)
 * @param config 그 이름이 가리키는 설정 객체 리터럴. 주지 않으면 읽은 값이 객체인지 따지지 않는다
 * @param skip 사슬 앞에서 건너뛸 키 수(`module.exports.x`의 `exports`)
 * @returns 읽기만 하면 `'read'`, 아니면 바뀔 수 있는 최상위 키
 */
function touchOf(node: ts.Expression, config?: ts.ObjectLiteralExpression, skip = 0): Touch {
  let top: ts.Expression = node;
  const keys: (string | undefined)[] = [];
  for (;;) {
    const parent = top.parent;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === top) keys.push(parent.name.text);
    else if (ts.isElementAccessExpression(parent) && parent.expression === top) {
      const key = unwrap(parent.argumentExpression);
      keys.push(ts.isStringLiteralLike(key) ? key.text : undefined);
    } else if (!isTransparentWrapper(parent)) break;
    top = parent;
  }
  const touch: Touch = { key: keys[skip] };
  if (keys.length === 0 || isAssignmentTarget(top)) return touch;
  const parent = top.parent;
  if (ts.isDeleteExpression(parent) || ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return touch;
  if ((ts.isCallExpression(parent) && parent.expression === top) || (ts.isTaggedTemplateExpression(parent) && parent.tag === top)) {
    return keys.length - skip <= 1 ? ANY_FIELD : touch;
  }
  return config === undefined || !handsOutObject(config, keys.slice(skip)) || isValueDiscarded(top) ? 'read' : touch;
}

/**
 * 설정 객체 리터럴에 적힌 메서드·접근자·함수 식이 `this`로 바꿀 수 있는 필드를 적는다. 그 함수를 누가 언제 부르는지는 따지지
 * 않는다(접근자는 읽기만 해도 돌고, 메서드는 별칭이나 `.call()`로도 불린다): `this.schema = …`는 `schema`를,
 * `this.typedSql.path = …`는 `typedSql`을, `this` 자체를 넘기면 모든 필드를 건드린 것이다. 안쪽 객체(`typedSql: { set(p) {
 * this.path = p; } }`)의 `this`는 그 객체라서 그 최상위 필드를 건드린다. 화살표 함수의 `this`는 설정 객체가 아니므로 보지 않는다.
 *
 * @param config 설정 객체 리터럴(읽은 멤버가 객체인지 본다)
 * @param object 살필 객체 리터럴(설정 자신 또는 그 안쪽 객체)
 * @param field 안쪽 객체가 속한 최상위 필드. 설정 자신이면 undefined
 * @param touched 바뀌었을 수 있는 필드(갱신된다)
 */
function recordMethodTouches(config: ts.ObjectLiteralExpression, object: ts.ObjectLiteralExpression, field: Touch | undefined, touched: TouchedFields): void {
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property) || ts.isShorthandPropertyAssignment(property)) continue;
    const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : property;
    if (ts.isObjectLiteralExpression(value)) {
      recordMethodTouches(config, value, field ?? { key: propertyKey(property.name) }, touched);
      continue;
    }
    const body = ts.isMethodDeclaration(value) || ts.isAccessor(value) || ts.isFunctionExpression(value) ? value.body : undefined;
    if (body === undefined) continue;
    for (const receiver of ownThisReferences(body)) recordTouch(touched, field ?? touchOf(receiver, config));
  }
}

/**
 * 함수 본문에서 그 함수 자신의 `this`를 가리키는 자리를 모은다. 안쪽의 보통 함수와 클래스는 `this`가 따로라서 들어가지 않고,
 * 화살표 함수는 바깥의 `this`를 이어받으므로 들어간다.
 *
 * @param body 함수 본문
 * @returns `this` 식 목록
 */
function ownThisReferences(body: ts.Node): ts.Expression[] {
  const found: ts.Expression[] = [];
  const visit = (node: ts.Node): void => {
    if (node.kind === ts.SyntaxKind.ThisKeyword) found.push(node as ts.Expression);
    else if (ts.isArrowFunction(node) || !(ts.isFunctionLike(node) || ts.isClassLike(node))) ts.forEachChild(node, visit);
  };
  ts.forEachChild(body, visit);
  return found;
}

/**
 * 값 참조가 속성을 읽기만 하는 자리인지 본다({@link touchOf}의 판정).
 *
 * @param node 식별자
 * @returns 읽기만 하면 true
 */
function isPlainRead(node: ts.Identifier): boolean {
  return touchOf(node) === 'read';
}

/**
 * 설정 리터럴에서 키 경로를 읽은 값이 바꿀 수 있는 객체일 수 있는지 본다. 원시 리터럴(문자열·숫자·불리언·null·템플릿)과 없는
 * 키는 아니다. 객체·배열 리터럴, 다른 이름, 호출 결과, 계산한 키, 전개에 가린 키는 객체일 수 있다.
 *
 * @param config 설정 객체 리터럴
 * @param keys 키 경로(계산한 키는 undefined)
 * @returns 객체일 수 있으면 true
 */
function handsOutObject(config: ts.ObjectLiteralExpression, keys: readonly (string | undefined)[]): boolean {
  let value: ts.Expression = config;
  for (const key of keys) {
    const inner = unwrap(value);
    if (!ts.isObjectLiteralExpression(inner)) return !isPrimitiveLiteral(inner);
    if (key === undefined) return true;
    const next = propertyValue(inner, key);
    if (next === 'absent') return false;
    if (next === 'unresolved') return true;
    value = next;
  }
  return !isPrimitiveLiteral(unwrap(value));
}

/**
 * 식이 바꿀 수 없는 원시 값의 리터럴인지 본다.
 *
 * @param node 식(껍질을 벗긴 것)
 * @returns 원시 리터럴이면 true
 */
function isPrimitiveLiteral(node: ts.Expression): boolean {
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isTemplateExpression(node)
    || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword;
}

/**
 * 식의 값이 어디에도 넘어가지 않는 자리인지 본다: 식 문장, `if`·`while`·`?:`의 조건, 비교 연산의 피연산자, `typeof`·`void`.
 *
 * @param expression 식
 * @returns 값을 버리거나 판정에만 쓰면 true
 */
function isValueDiscarded(expression: ts.Expression): boolean {
  const parent = expression.parent;
  if (ts.isExpressionStatement(parent) || ts.isTypeOfExpression(parent) || ts.isVoidExpression(parent)) return true;
  if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === expression) return true;
  if (ts.isConditionalExpression(parent)) return parent.condition === expression;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  return operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsEqualsToken
    || operator === ts.SyntaxKind.EqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsToken;
}

/**
 * 노드가 안의 식을 그대로 내놓는 껍질(괄호, `as`·`satisfies`·`<T>` 단언, non-null `!`)인지 본다.
 *
 * @param node 노드
 * @returns 껍질이면 true
 */
function isTransparentWrapper(node: ts.Node): node is ts.ParenthesizedExpression | ts.AsExpression | ts.SatisfiesExpression | ts.TypeAssertion | ts.NonNullExpression {
  return ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node);
}

/**
 * 식이 대입의 왼쪽인지 본다: `x.a = …`·복합 대입의 왼쪽, `for (x.a of …)`의 대상, 그리고 구조 분해 대입 패턴 안의 대상
 * (`({ schema: x.a } = …)`, `[x.a] = …`, 기본값 `{ k: x.a = 1 }`, 나머지 `...x.a`)이다.
 *
 * @param expression 식
 * @returns 대입 대상이면 true
 */
function isAssignmentTarget(expression: ts.Node): boolean {
  for (let current = expression; ; ) {
    const parent = current.parent;
    if (ts.isBinaryExpression(parent)) {
      const operator = parent.operatorToken.kind;
      return parent.left === current && operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment;
    }
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === current;
    if (isTransparentWrapper(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)) current = parent;
    else if ((ts.isPropertyAssignment(parent) && parent.initializer === current) || ts.isSpreadAssignment(parent)) current = parent.parent;
    else return false;
  }
}

/**
 * 파일이 CommonJS export 객체를 `module.exports = …` 문장 말고 다른 방식으로 건드리는지 본다. 그러면 그 문장의 리터럴이 최종
 * 설정이 아니다. 허용 목록으로 판정한다: 모듈 최상위의 `module.exports = …` 왼쪽과, 멤버를 읽기만 하는 자리
 * (`module.exports.schema`, `exports.schema`, `module.id`)만 건드리지 않은 것이다. 멤버 쓰기(`module.exports.schema = …`,
 * `exports.schema = …`, `delete`, 구조 분해 대입의 대상), 대괄호로 쓴 `module['exports']`, 별칭(`const cfg = module.exports`),
 * 인자로 넘기기(`Object.assign(module.exports, …)`, `tweak(module)`)는 모두 건드린 것이다. 예전에는 쓰기 모양을 하나씩 찾아
 * `const cfg = module.exports; cfg.schema = …`와 `module['exports'].schema = …`를 놓쳤다(재검토 2차 H10).
 *
 * 건드린 자리마다 그 최상위 필드를 적는다: `module.exports.typedSql.path = …`·`const t = module.exports.typedSql`은 `typedSql`만,
 * `module.exports.schema = …`·`delete exports.schema`는 `schema`만이다.
 *
 * @param sourceFile 소스 파일
 * @param config export한 설정 객체 리터럴(읽은 멤버가 객체인지 본다)
 * @param touched 바뀌었을 수 있는 필드(갱신된다)
 */
function recordExportTouches(sourceFile: ts.SourceFile, config: ts.ObjectLiteralExpression, touched: TouchedFields): void {
  const visit = (node: ts.Node): void => {
    if (touched.all) return;
    if (ts.isIdentifier(node) && isValueUse(node)) {
      if (node.text === 'exports') recordTouch(touched, touchOf(node, config));
      else if (node.text === 'module') recordTouch(touched, moduleTouch(node, config));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/**
 * `module` 참조가 export 객체에 하는 일을 본다({@link recordExportTouches}의 허용 목록).
 *
 * @param node `module` 식별자
 * @param config export한 설정 객체 리터럴
 * @returns 읽기만 하면 `'read'`, 아니면 바뀔 수 있는 최상위 키
 */
function moduleTouch(node: ts.Identifier, config: ts.ObjectLiteralExpression): Touch {
  const access = node.parent;
  const exportsAccess = ts.isPropertyAccessExpression(access) && access.expression === node && access.name.text === 'exports';
  // `module.id` 같은 다른 멤버는 읽기만 하면 상관없고, `module['exports']`·`module[key]`·값으로 쓴 `module`은 따라가지 않는다.
  if (!exportsAccess) return ts.isPropertyAccessExpression(access) && access.expression === node && isPlainRead(node) ? 'read' : ANY_FIELD;
  const assignment = access.parent;
  if (isModuleExportsAssignment(assignment as ts.Expression) && (assignment as ts.BinaryExpression).left === access
    && ts.isExpressionStatement(assignment.parent) && ts.isSourceFile(assignment.parent.parent)) return 'read';
  // `module.exports` 자체를 값으로 쓰면(별칭·인자) 그 뒤의 변경을 따라가지 못한다. 멤버는 읽기만 할 때 괜찮다.
  let holder: ts.Node = access;
  while (isTransparentWrapper(holder.parent)) holder = holder.parent;
  const member = holder.parent;
  const readsMember = (ts.isPropertyAccessExpression(member) || ts.isElementAccessExpression(member)) && member.expression === holder;
  return readsMember ? touchOf(node, config, 1) : ANY_FIELD;
}

/**
 * 최상위 `const name = …`의 초기값을 찾는다.
 *
 * @param sourceFile 소스 파일
 * @param name 이름
 * @returns 초기값 또는 undefined
 */
function constInitializer(sourceFile: ts.SourceFile, name: string): ts.Expression | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return declaration.initializer;
    }
  }
  return undefined;
}

/**
 * 객체 리터럴에서 속성 값을 찾는다. 펼침(`...x`)이나 어느 키인지 모르는 계산한 키(`[name()]: …`)가 뒤에 있으면 값이 가려질 수
 * 있어 읽지 못함이다. 같은 키를 여러 번 쓰면 마지막이 이긴다: `{ path: 'old', [k]: 'live' }`에서 `const k = 'path'`면 `'live'`다.
 * 예전에는 계산한 키를 없는 속성으로 넘겨 앞의 `'old'`를 확정했다(재검토 5차 H10). 그 키의 접근자·메서드·줄임 속성도 문자열
 * 리터럴이 아니라 읽지 못함이다.
 *
 * @param object 객체 리터럴
 * @param key 속성 이름
 * @returns 값 식, 없으면 'absent', 판정 불가면 'unresolved'
 */
function propertyValue(object: ts.ObjectLiteralExpression, key: string): ts.Expression | 'absent' | 'unresolved' {
  let found: ts.Expression | 'absent' | 'unresolved' = 'absent';
  for (const property of object.properties) {
    const name = ts.isSpreadAssignment(property) ? undefined : propertyKey(property.name);
    if (name === undefined) found = 'unresolved';
    else if (name === key) found = ts.isPropertyAssignment(property) ? property.initializer : 'unresolved';
  }
  return found;
}

/**
 * 속성 값을 문자열 설정 값으로 바꾼다.
 *
 * @param value 속성 값
 * @returns 설정 값
 */
function stringValue(value: ts.Expression | 'absent' | 'unresolved'): ConfigValue {
  if (value === 'absent') return ABSENT;
  if (value === 'unresolved') return UNRESOLVED;
  const inner = unwrap(value);
  return ts.isStringLiteralLike(inner) ? { kind: 'literal', value: inner.text } : UNRESOLVED;
}

/**
 * 중첩 객체(`typedSql: { path: '…' }`)의 문자열 속성을 읽는다.
 *
 * @param value 바깥 속성 값
 * @param key 안쪽 속성 이름
 * @returns 설정 값
 */
function nestedString(value: ts.Expression | 'unresolved', key: string): ConfigValue {
  if (value === 'unresolved') return UNRESOLVED;
  const inner = unwrap(value);
  return ts.isObjectLiteralExpression(inner) ? stringValue(propertyValue(inner, key)) : UNRESOLVED;
}

/**
 * 괄호·`as`·`satisfies` 래퍼를 벗긴다.
 *
 * @param expression 식
 * @returns 벗긴 식
 */
function unwrap(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

/**
 * 속성 이름의 정적 텍스트다. 계산한 키는 문자열 리터럴(`['path']`)이거나 문자열 리터럴로 초기화한 최상위 const(`[k]`)일 때만
 * 읽는다.
 *
 * @param name 속성 이름
 * @returns 텍스트 또는 undefined
 */
function propertyKey(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
  if (!ts.isComputedPropertyName(name)) return undefined;
  const key = unwrap(name.expression);
  if (ts.isStringLiteralLike(key)) return key.text;
  const initializer = ts.isIdentifier(key) ? constInitializer(name.getSourceFile(), key.text) : undefined;
  const value = initializer === undefined ? undefined : unwrap(initializer);
  return value !== undefined && ts.isStringLiteralLike(value) ? value.text : undefined;
}

/**
 * 식이 `module.exports = …`인지 본다.
 *
 * @param expression 식
 * @returns 맞으면 true
 */
function isModuleExportsAssignment(expression: ts.Expression): boolean {
  if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const left = expression.left;
  return ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.expression)
    && left.expression.text === 'module' && left.name.text === 'exports';
}
