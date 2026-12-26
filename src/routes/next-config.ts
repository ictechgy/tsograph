/**
 * `next.config.*`에서 라우트 경로에 영향을 주는 값을 실행 없이 읽는다.
 *
 * 확인한 Next.js 16.2.7 동작(`next/dist` 소스와 번들 문서):
 * - 설정 파일 후보와 우선순위: `next.config.js` → `.mjs` → `.ts`(런타임이 TypeScript를 지원하면
 *   `.mts`도) — `shared/lib/constants.js`의 `CONFIG_FILES`와 `find-up` 순서.
 * - 기본값: `basePath: ''`, `trailingSlash: false`, `skipTrailingSlashRedirect` 없음,
 *   `pageExtensions: ['tsx', 'ts', 'jsx', 'js']` — `server/config-shared.js`.
 * - `rewrites`·`redirects`·`i18n`은 파일 라우트가 아닌 경로를 만든다(모델링하지 않는다).
 * - `assetPrefix`가 있으면 `<assetPrefix의 경로>/_next/:path+`를 `/_next/:path+`로 보내는 rewrite가 자동으로
 *   붙는다(`lib/load-custom-routes.js`). `/_next` 제공 경로의 스코프를 좁힐 때 쓴다.
 *
 * 설정은 객체 리터럴까지 정적으로 따라갈 수 있을 때만 값을 확정한다. 함수 내보내기·
 * 비리터럴 값은 `unknown`, 감싼 호출(`withX(config)`)은 안쪽 리터럴을 읽되 감쌌다는 사실을 남긴다.
 *
 * - 감싼 함수가 경로 설정을 그대로 두는 것으로 아는 패키지({@link PASS_THROUGH_WRAPPER_MODULES})에서 온 것일 때만 안쪽
 *   리터럴의 값을 최종 값으로 쓴다. 프로젝트 함수나 모르는 패키지의 래퍼는 `basePath`를 바꿔 돌려줄 수 있으므로 경로 설정을
 *   모두 모르는 값으로 둔다.
 * - 내보낸 뒤 `module.exports.basePath = …`·`exports.basePath = …`로 덮어쓴 키는 리터럴의 값이 최종 값이 아니므로 모른다.
 */

import ts from 'typescript';

import {
  indexModuleBindings,
  MAX_RESOLUTION_DEPTH,
  type ModuleBindings,
  resolveBoolean,
  resolveExpression,
  resolveString,
  resolveStringArray,
  unwrapExpression,
} from './static-values.ts';

/** Next.js가 찾는 설정 파일 이름(우선순위 순)이다. `.mts`는 런타임 지원 조건부라 마지막이다. */
export const NEXT_CONFIG_FILE_NAMES = ['next.config.js', 'next.config.mjs', 'next.config.ts', 'next.config.mts'] as const;

/** 기본 `pageExtensions`다. */
export const DEFAULT_PAGE_EXTENSIONS: readonly string[] = ['tsx', 'ts', 'jsx', 'js'];

/** 정적으로 확정한 값 또는 확정하지 못함이다. */
export type Resolved<T> = { readonly kind: 'known'; readonly value: T } | { readonly kind: 'unknown' };

/** 파일 라우트 밖 경로를 만드는 설정 키다. */
export type FrameworkRouteKey = 'rewrites' | 'redirects' | 'i18n';

/** 라우트 경로에 영향을 주는 설정 값이다. */
export interface NextRouteConfig {
  /** 설정 파일 이름(프로젝트 루트 기준). 없으면 undefined */
  readonly fileName: string | undefined;
  readonly basePath: Resolved<string>;
  readonly trailingSlash: Resolved<boolean>;
  readonly skipTrailingSlashRedirect: Resolved<boolean>;
  readonly pageExtensions: Resolved<readonly string[]>;
  /** 설정에 있는 rewrites·redirects·i18n 키(정렬) */
  readonly frameworkRouteKeys: readonly FrameworkRouteKey[];
  /** 따라가지 못한 전개·계산된 키가 있어 설정 키 목록이 완전하지 않으면 true */
  readonly hasUnknownKeys: boolean;
  /** 설정에 `assetPrefix` 키가 있으면 true. `/_next` 자산이 다른 경로 접두사로도 제공된다. */
  readonly hasAssetPrefix: boolean;
  /** 내보낸 설정을 감싼 함수 호출 수. 0보다 크면 감싼 함수가 라우트를 더했을 수 있다. */
  readonly wrapperCalls: number;
  /** 그중 경로 설정을 그대로 둔다고 알지 못하는 래퍼(프로젝트 함수·모르는 패키지) 호출 수. 0보다 크면 경로 설정을 모른다. */
  readonly unknownWrapperCalls: number;
  /** 내보낸 값을 객체 리터럴로 따라가지 못했으면 이유, 아니면 undefined */
  readonly unresolvedReason: UnresolvedConfigReason | undefined;
}

/** 설정 객체를 확정하지 못한 이유다. */
export type UnresolvedConfigReason = 'no-export' | 'function-export' | 'non-literal-export' | 'syntax-error' | 'too-deep' | 'unreadable' | 'symlink';

/** 설정 파일이 없을 때의 값(Next 기본값)이다. */
export const DEFAULT_NEXT_ROUTE_CONFIG: NextRouteConfig = {
  fileName: undefined,
  basePath: { kind: 'known', value: '' },
  trailingSlash: { kind: 'known', value: false },
  skipTrailingSlashRedirect: { kind: 'known', value: false },
  pageExtensions: { kind: 'known', value: DEFAULT_PAGE_EXTENSIONS },
  frameworkRouteKeys: [],
  hasUnknownKeys: false,
  hasAssetPrefix: false,
  wrapperCalls: 0,
  unknownWrapperCalls: 0,
  unresolvedReason: undefined,
};

/**
 * 받은 설정의 `basePath`·`trailingSlash`·`skipTrailingSlashRedirect`·`pageExtensions`를 그대로 두는 것으로 아는 래퍼 패키지다
 * (webpack·turbopack 설정, 환경 변수, rewrites만 더한다): `@next/bundle-analyzer`, `@next/mdx`, `@sentry/nextjs`의
 * `withSentryConfig`, `next-intl/plugin`, `next-pwa`.
 */
const PASS_THROUGH_WRAPPER_MODULES: ReadonlySet<string> = new Set(['@next/bundle-analyzer', '@next/mdx', '@sentry/nextjs', 'next-intl/plugin', 'next-pwa']);

/** 객체 리터럴에서 읽은 키 → 값 식 목록과, 모르는 키가 섞였는지다. */
interface ConfigProperties {
  readonly values: ReadonlyMap<string, ts.Expression | undefined>;
  /** 전개·계산된 키처럼 어떤 키가 있는지 확정하지 못하는 요소가 있으면 true */
  readonly hasUnknownKeys: boolean;
}

/** 내보낸 값을 따라간 결과다. */
type ExportResolution =
  | { readonly kind: 'object'; readonly object: ts.ObjectLiteralExpression; readonly wrapperCalls: number; readonly unknownWrapperCalls: number }
  | { readonly kind: 'unresolved'; readonly reason: UnresolvedConfigReason; readonly wrapperCalls: number };

/**
 * 설정 파일 텍스트에서 라우트 설정을 읽는다.
 *
 * @param fileName 설정 파일 이름
 * @param sourceFile 파싱한 설정 파일
 * @param hasSyntaxErrors 파서가 구문 오류를 보고했는지
 * @returns 라우트 설정
 */
export function readNextRouteConfig(fileName: string, sourceFile: ts.SourceFile, hasSyntaxErrors: boolean): NextRouteConfig {
  if (hasSyntaxErrors) return unresolvedConfig(fileName, 'syntax-error', 0);
  const bindings = indexModuleBindings(sourceFile);
  const exported = findExportedExpression(sourceFile);
  if (exported === undefined) return unresolvedConfig(fileName, 'no-export', 0);
  const resolution = resolveConfigObject(exported, bindings, { wrapperCalls: 0, unknownWrapperCalls: 0 }, 0);
  if (resolution.kind === 'unresolved') return unresolvedConfig(fileName, resolution.reason, resolution.wrapperCalls);
  const properties = overwriteExportedKeys(readObjectProperties(resolution.object, bindings, 0), sourceFile, resolution.unknownWrapperCalls > 0);
  return {
    fileName,
    basePath: readValue(properties, 'basePath', '', (value) => resolveString(value, bindings)),
    trailingSlash: readValue(properties, 'trailingSlash', false, (value) => resolveBoolean(value, bindings)),
    skipTrailingSlashRedirect: readValue(properties, 'skipTrailingSlashRedirect', false, (value) => resolveBoolean(value, bindings)),
    pageExtensions: readValue<readonly string[]>(properties, 'pageExtensions', DEFAULT_PAGE_EXTENSIONS, (value) => resolveStringArray(value, bindings)),
    frameworkRouteKeys: (['i18n', 'redirects', 'rewrites'] as const).filter((key) => properties.values.has(key)),
    hasUnknownKeys: properties.hasUnknownKeys,
    hasAssetPrefix: properties.values.has('assetPrefix'),
    wrapperCalls: resolution.wrapperCalls,
    unknownWrapperCalls: resolution.unknownWrapperCalls,
    unresolvedReason: undefined,
  };
}

/** 경로에 영향을 주는 설정 키다. */
const ROUTE_CONFIG_KEYS = ['basePath', 'trailingSlash', 'skipTrailingSlashRedirect', 'pageExtensions'] as const;

/**
 * 리터럴에서 읽은 속성에, 리터럴 밖에서 바뀔 수 있는 키를 "있지만 값을 모름"으로 덮어쓴다: 내보낸 뒤 `module.exports.<키> = …`·
 * `exports.<키> = …`로 쓴 키, 그리고 모르는 래퍼를 거쳤을 때의 경로 설정 키다. 키를 정하지 못한 쓰기(`module.exports[k] = …`,
 * `Object.assign(module.exports, …)`)는 모든 경로 설정 키를 모르게 하고 키 목록도 완전하지 않다고 표시한다.
 *
 * @param properties 리터럴에서 읽은 속성
 * @param sourceFile 설정 파일
 * @param hasUnknownWrapper 모르는 래퍼를 거쳤는지
 * @returns 덮어쓴 속성
 */
function overwriteExportedKeys(properties: ConfigProperties, sourceFile: ts.SourceFile, hasUnknownWrapper: boolean): ConfigProperties {
  const writes = exportedKeyWrites(sourceFile);
  if (writes.keys.size === 0 && !writes.unknownKey && !hasUnknownWrapper) return properties;
  const values = new Map(properties.values);
  for (const key of writes.keys) values.set(key, undefined);
  if (writes.unknownKey || hasUnknownWrapper) for (const key of ROUTE_CONFIG_KEYS) values.set(key, undefined);
  return { values, hasUnknownKeys: properties.hasUnknownKeys || writes.unknownKey };
}

/** 내보낸 객체의 속성에 쓴 키와, 키를 정하지 못한 쓰기가 있는지다. */
interface ExportedWrites {
  readonly keys: Set<string>;
  unknownKey: boolean;
}

/**
 * 파일에서 CommonJS가 내보내는 객체(`module.exports`·`module['exports']`·`exports`와 그 객체를 담은 최상위 const 별칭)를
 * 쓰는 자리를 모은다. 이해하는 쓰임만 허용하고 나머지는 모두 "어떤 키든 바뀔 수 있음"으로 센다:
 *
 * - 속성 쓰기(대입·복합 대입·증감·`delete`·구조 분해 대입의 대상·`for…of` 대상), 속성을 거친 호출
 *   (`module.exports.pageExtensions.push(…)`), `Object.assign(module.exports.i18n, …)`은 그 키를 쓴 것이다.
 * - 객체 자체를 값으로 넘기는 쓰임(`tweak(module.exports)`, `let cfg = module.exports`, `Object.assign(module.exports, …)`,
 *   `const m = module`)은 키를 정하지 못한 쓰기다.
 * - 최상위 `module.exports = …` 문, 최상위 const 별칭 선언, `typeof`, 원시 값 속성의 읽기는 쓰기가 아니다.
 *
 * 예전에는 `module.exports.<키>`·`exports.<키>` 꼴의 쓰기만 봐서 `const cfg = module.exports; cfg.basePath = '/new'`와
 * `module['exports'].basePath = '/new'`를 놓쳤다(재검토 M2).
 *
 * @param sourceFile 설정 파일
 * @returns 쓴 키와, 키를 정하지 못한 쓰기가 있는지
 */
function exportedKeyWrites(sourceFile: ts.SourceFile): ExportedWrites {
  const writes: ExportedWrites = { keys: new Set<string>(), unknownKey: false };
  const aliases = exportsAliases(sourceFile);
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && isValueReference(node)) {
      if (node.text === 'module') recordModuleUse(node, aliases, writes);
      else if (node.text === 'exports' || aliases.has(node.text)) recordExportsUse(node, aliases, writes);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return writes;
}

/**
 * 내보낸 객체를 담은 최상위 const 이름을 모은다(`const cfg = module.exports`, 그 별칭의 별칭).
 *
 * @param sourceFile 설정 파일
 * @returns 별칭 이름
 */
function exportsAliases(sourceFile: ts.SourceFile): Set<string> {
  const aliases = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement) || (statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined || aliases.has(declaration.name.text)) continue;
        if (!isExportsObject(unwrapExpression(declaration.initializer), aliases)) continue;
        aliases.add(declaration.name.text);
        grew = true;
      }
    }
  }
  return aliases;
}

/**
 * `module` 참조 하나를 본다. `module.exports`·`module['exports']`는 내보낸 객체의 쓰임으로 넘기고, 다른 이름의 속성 읽기와
 * `typeof module`은 지나친다. `module` 자체를 값으로 쓰거나 계산된 키로 읽으면 내보낸 객체가 어디로 가는지 모른다.
 *
 * @param node `module` 식별자
 * @param aliases 내보낸 객체의 별칭
 * @param writes 쓰기 기록(갱신된다)
 */
function recordModuleUse(node: ts.Identifier, aliases: ReadonlySet<string>, writes: ExportedWrites): void {
  const access = outermost(node).parent;
  if (ts.isTypeOfExpression(access)) return;
  const member = (ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) && unwrapExpression(access.expression) === node
    ? memberName(access)
    : 'unknown';
  if (member === 'exports') recordExportsUse(access as ts.Expression, aliases, writes);
  else if (member === 'unknown') writes.unknownKey = true;
}

/**
 * 내보낸 객체를 가리키는 식 하나의 쓰임을 분류해 적는다.
 *
 * @param node 내보낸 객체 식(`module.exports`, `exports`, 별칭)
 * @param aliases 내보낸 객체의 별칭
 * @param writes 쓰기 기록(갱신된다)
 */
function recordExportsUse(node: ts.Expression, aliases: ReadonlySet<string>, writes: ExportedWrites): void {
  let top = outermost(node);
  let key: string | undefined;
  while ((ts.isPropertyAccessExpression(top.parent) || ts.isElementAccessExpression(top.parent)) && top.parent.expression === top) {
    key ??= memberName(top.parent);
    top = outermost(top.parent);
  }
  if (key === undefined) {
    if (!isHarmlessObjectUse(node, top, aliases)) writes.unknownKey = true;
    return;
  }
  const parent = top.parent;
  const written = isWriteTarget(top)
    || (ts.isCallExpression(parent) && (parent.expression === top || (isObjectMutator(parent.expression) && parent.arguments[0] === top)));
  // 배열인 `pageExtensions`는 읽어 간 값으로도 바뀐다(`const e = module.exports.pageExtensions; e.push('mdx')`).
  if (!written && key !== 'unknown' && key !== 'pageExtensions') return;
  if (key === 'unknown' && written) writes.unknownKey = true;
  else writes.keys.add(key === 'unknown' ? 'pageExtensions' : key);
}

/**
 * 내보낸 객체 자체(속성을 거치지 않은 쓰임)가 객체를 바꾸거나 다른 곳으로 넘기지 않는 자리인지 본다: 최상위
 * `module.exports = …` 문의 왼쪽, 별칭 const의 초기값, `typeof`다.
 *
 * @param node 내보낸 객체 식
 * @param top 괄호·단언을 벗겨 올라간 바깥 식
 * @param aliases 내보낸 객체의 별칭
 * @returns 그런 자리면 true
 */
function isHarmlessObjectUse(node: ts.Expression, top: ts.Expression, aliases: ReadonlySet<string>): boolean {
  const parent = top.parent;
  if (ts.isTypeOfExpression(parent)) return true;
  if (ts.isVariableDeclaration(parent)) return parent.initializer === top && ts.isIdentifier(parent.name) && aliases.has(parent.name.text);
  return !ts.isIdentifier(node) && ts.isBinaryExpression(parent) && parent.left === top && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
    && ts.isExpressionStatement(parent.parent) && ts.isSourceFile(parent.parent.parent);
}

/**
 * 식을 감싼 괄호·타입 단언·non-null을 벗겨 올라간 가장 바깥 식을 돌려준다.
 *
 * @param node 식
 * @returns 바깥 식
 */
function outermost(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    (ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isSatisfiesExpression(current.parent)
      || ts.isNonNullExpression(current.parent) || ts.isTypeAssertionExpression(current.parent))
    && current.parent.expression === current
  ) current = current.parent;
  return current;
}

/**
 * 속성 접근의 이름을 돌려준다. 계산된 키는 `'unknown'`이다.
 *
 * @param access 속성·원소 접근
 * @returns 이름 또는 `'unknown'`
 */
function memberName(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): string {
  if (ts.isPropertyAccessExpression(access)) return access.name.text;
  const argument = unwrapExpression(access.argumentExpression);
  return ts.isStringLiteralLike(argument) ? argument.text : 'unknown';
}

/**
 * 식이 쓰기의 대상인지 본다: 대입·복합 대입의 왼쪽, 증감·`delete`의 피연산자, `for (x of …)`의 대상, 구조 분해 대입 패턴 안의
 * 대상(`({ basePath: x } = …)`, `[x] = …`, 기본값, 나머지)이다.
 *
 * @param expression 바깥까지 벗긴 식
 * @returns 쓰기 대상이면 true
 */
function isWriteTarget(expression: ts.Expression): boolean {
  for (let current: ts.Node = expression; ; ) {
    const parent = current.parent;
    if (ts.isBinaryExpression(parent)) {
      return parent.left === current && parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
    }
    if (ts.isDeleteExpression(parent)) return true;
    if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
    if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === current;
    if (ts.isParenthesizedExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent)) current = parent;
    else if ((ts.isPropertyAssignment(parent) && parent.initializer === current) || ts.isSpreadAssignment(parent)) current = parent.parent;
    else return false;
  }
}

/**
 * 식별자가 값을 가리키는 참조인지 본다. 속성 이름(`config.module`, `{ exports: … }`)·선언 이름·타입 자리는 참조가 아니다.
 *
 * @param node 식별자
 * @returns 값 참조면 true
 */
function isValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent) || ts.isTypeQueryNode(parent) || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  const named = parent as ts.Node & { readonly name?: ts.Node; readonly propertyName?: ts.Node };
  return named.name !== node && named.propertyName !== node;
}

/**
 * 식이 CommonJS가 내보내는 객체(`module.exports`·`module['exports']`·`exports` 또는 그 별칭)인지 본다.
 *
 * @param expression 벗긴 식
 * @param aliases 내보낸 객체를 담은 최상위 const 이름
 * @returns 맞으면 true
 */
function isExportsObject(expression: ts.Expression, aliases: ReadonlySet<string> = new Set()): boolean {
  if (ts.isIdentifier(expression)) return expression.text === 'exports' || aliases.has(expression.text);
  if (!ts.isPropertyAccessExpression(expression) && !ts.isElementAccessExpression(expression)) return false;
  const object = unwrapExpression(expression.expression);
  return ts.isIdentifier(object) && object.text === 'module' && memberName(expression) === 'exports';
}

/**
 * 호출 대상이 첫 인자 객체의 속성을 바꾸는 `Object.assign`·`Object.defineProperty`·`Object.defineProperties`인지 본다.
 *
 * @param callee 호출 대상
 * @returns 맞으면 true
 */
function isObjectMutator(callee: ts.Expression): boolean {
  return ts.isPropertyAccessExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === 'Object'
    && ['assign', 'defineProperty', 'defineProperties'].includes(callee.name.text);
}

/**
 * 설정을 읽지 못했을 때의 값이다. 경로 접두사와 확장자를 모두 모른다고 표시한다.
 *
 * @param fileName 설정 파일 이름
 * @param reason 이유
 * @param wrapperCalls 따라가며 지난 감싼 호출 수
 * @returns 라우트 설정
 */
export function unresolvedConfig(fileName: string, reason: UnresolvedConfigReason, wrapperCalls: number): NextRouteConfig {
  return {
    fileName,
    basePath: { kind: 'unknown' },
    trailingSlash: { kind: 'unknown' },
    skipTrailingSlashRedirect: { kind: 'unknown' },
    pageExtensions: { kind: 'unknown' },
    frameworkRouteKeys: [],
    hasUnknownKeys: true,
    hasAssetPrefix: false,
    wrapperCalls,
    unknownWrapperCalls: 0,
    unresolvedReason: reason,
  };
}

/**
 * 모듈이 내보내는 설정 식을 찾는다: `export default X`, `module.exports = X`, `export = X`.
 *
 * `export default function …`은 함수 설정이라 함수 선언 노드를 식처럼 돌려주지 않고
 * 별도 표식(함수 식)으로 다룬다.
 *
 * @param sourceFile 파싱한 설정 파일
 * @returns 내보낸 식, 함수 선언, 또는 undefined
 */
function findExportedExpression(sourceFile: ts.SourceFile): ts.Expression | ts.FunctionDeclaration | undefined {
  let found: ts.Expression | ts.FunctionDeclaration | undefined;
  for (const statement of sourceFile.statements) {
    if (ts.isExportAssignment(statement)) found = statement.expression;
    if (ts.isFunctionDeclaration(statement) && isDefaultExport(statement)) found = statement;
    if (ts.isExpressionStatement(statement) && isModuleExportsAssignment(statement.expression)) {
      found = (statement.expression as ts.BinaryExpression).right;
    }
  }
  return found;
}

/**
 * 함수 선언이 `export default function`인지 확인한다.
 *
 * @param declaration 함수 선언
 * @returns 기본 내보내기면 true
 */
function isDefaultExport(declaration: ts.FunctionDeclaration): boolean {
  const modifiers = ts.getModifiers(declaration) ?? [];
  return modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword);
}

/**
 * 식이 `module.exports = …` 할당인지 확인한다.
 *
 * @param expression 식 문장의 식
 * @returns module.exports 할당이면 true
 */
function isModuleExportsAssignment(expression: ts.Expression): boolean {
  if (!ts.isBinaryExpression(expression) || expression.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
  const left = unwrapExpression(expression.left);
  return !ts.isIdentifier(left) && isExportsObject(left);
}

/** 따라가며 센 감싼 호출 수다. */
interface WrapperCounts {
  readonly wrapperCalls: number;
  readonly unknownWrapperCalls: number;
}

/**
 * 내보낸 값을 객체 리터럴까지 따라간다.
 *
 * 감싼 호출(`withA(withB(config))`, `withC(opts)(config)`)은 첫 인자를 따라가고 호출 수를 센다. 래퍼가 경로 설정을 그대로
 * 두는 패키지에서 온 것이 아니면 모르는 래퍼로 따로 센다.
 *
 * @param node 내보낸 식 또는 함수 선언
 * @param bindings 바인딩 색인
 * @param counts 지금까지 지난 감싼 호출 수
 * @param depth 추적 깊이
 * @returns 객체 리터럴 또는 확정 실패 이유
 */
function resolveConfigObject(
  node: ts.Expression | ts.FunctionDeclaration,
  bindings: ModuleBindings,
  counts: WrapperCounts,
  depth: number,
): ExportResolution {
  const { wrapperCalls } = counts;
  if (ts.isFunctionDeclaration(node)) return { kind: 'unresolved', reason: 'function-export', wrapperCalls };
  const resolved = depth > MAX_RESOLUTION_DEPTH ? undefined : resolveExpression(node, bindings);
  if (resolved === undefined) return { kind: 'unresolved', reason: 'non-literal-export', wrapperCalls };
  if (ts.isObjectLiteralExpression(resolved)) return { kind: 'object', object: resolved, ...counts };
  if (ts.isArrowFunction(resolved) || ts.isFunctionExpression(resolved)) {
    return { kind: 'unresolved', reason: 'function-export', wrapperCalls };
  }
  const [first] = ts.isCallExpression(resolved) ? resolved.arguments : [];
  if (first === undefined || !ts.isCallExpression(resolved)) return { kind: 'unresolved', reason: 'non-literal-export', wrapperCalls };
  const unknown = isPassThroughWrapper(resolved.expression, bindings, 0) ? 0 : 1;
  return resolveConfigObject(first, bindings, { wrapperCalls: wrapperCalls + 1, unknownWrapperCalls: counts.unknownWrapperCalls + unknown }, depth + 1);
}

/**
 * 호출 대상이 경로 설정을 그대로 두는 것으로 아는 패키지의 래퍼인지 본다. 가져온 이름(`import withX from 'pkg'`,
 * `import { withSentryConfig } from '@sentry/nextjs'`, 네임스페이스의 멤버), `require('pkg')`, 그리고 그 팩토리를 부른 결과
 * (`require('@next/bundle-analyzer')({ enabled })`, `createNextIntlPlugin()`)를 담은 바뀌지 않는 상수를 따라간다.
 *
 * @param callee 호출 대상 식
 * @param bindings 바인딩 색인
 * @param depth 따라간 깊이
 * @returns 아는 래퍼면 true
 */
function isPassThroughWrapper(callee: ts.Expression, bindings: ModuleBindings, depth: number): boolean {
  if (depth > MAX_RESOLUTION_DEPTH) return false;
  const node = unwrapExpression(callee);
  if (ts.isPropertyAccessExpression(node)) return isPassThroughWrapper(node.expression, bindings, depth + 1);
  if (ts.isCallExpression(node)) {
    const required = requiredModule(node);
    return required === undefined ? isPassThroughWrapper(node.expression, bindings, depth + 1) : PASS_THROUGH_WRAPPER_MODULES.has(required);
  }
  if (!ts.isIdentifier(node) || bindings.mutated.has(node.text)) return false;
  const imported = importedModuleOf(bindings.sourceFile, node.text);
  if (imported !== undefined) return PASS_THROUGH_WRAPPER_MODULES.has(imported);
  const initializer = bindings.constants.get(node.text);
  return initializer !== undefined && isPassThroughWrapper(initializer, bindings, depth + 1);
}

/**
 * `require('모듈')` 호출이면 모듈 이름을 돌려준다.
 *
 * @param call 호출
 * @returns 모듈 이름 또는 undefined
 */
function requiredModule(call: ts.CallExpression): string | undefined {
  const [argument] = call.arguments;
  return ts.isIdentifier(call.expression) && call.expression.text === 'require' && call.arguments.length === 1 && argument !== undefined && ts.isStringLiteralLike(argument) ? argument.text : undefined;
}

/**
 * 파일 최상위 `import` 선언이 그 이름으로 가져온 모듈이다(기본·이름·네임스페이스 가져오기).
 *
 * @param sourceFile 설정 파일
 * @param name 지역 이름
 * @returns 모듈 이름 또는 undefined
 */
function importedModuleOf(sourceFile: ts.SourceFile, name: string): string | undefined {
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    const names = [clause?.name?.text, ...(bindings === undefined ? [] : ts.isNamespaceImport(bindings) ? [bindings.name.text] : bindings.elements.map((element) => element.name.text))];
    if (names.includes(name)) return statement.moduleSpecifier.text;
  }
  return undefined;
}

/**
 * 객체 리터럴의 키와 값 식을 읽는다. 전개(`...base`)는 따라갈 수 있으면 먼저 펼친다.
 *
 * 메서드·접근자(`async rewrites() {}`)는 키가 있다는 사실만 남기고 값은 undefined다.
 *
 * @param object 객체 리터럴
 * @param bindings 바인딩 색인
 * @param depth 전개 추적 깊이
 * @returns 키 → 값 식과 모르는 키 여부
 */
function readObjectProperties(object: ts.ObjectLiteralExpression, bindings: ModuleBindings, depth: number): ConfigProperties {
  const values = new Map<string, ts.Expression | undefined>();
  let hasUnknownKeys = false;
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      const spread = readSpread(property.expression, bindings, depth);
      spread.values.forEach((value, key) => values.set(key, value));
      hasUnknownKeys ||= spread.hasUnknownKeys;
      continue;
    }
    const key = staticPropertyName(property.name);
    if (key === undefined) {
      hasUnknownKeys = true;
      continue;
    }
    values.set(key, propertyValue(property));
  }
  return { values, hasUnknownKeys };
}

/**
 * 전개 식을 객체 리터럴로 따라가 속성을 읽는다. 따라가지 못하면 모르는 키로 표시한다.
 *
 * @param expression 전개 대상 식
 * @param bindings 바인딩 색인
 * @param depth 전개 추적 깊이
 * @returns 속성과 모르는 키 여부
 */
function readSpread(expression: ts.Expression, bindings: ModuleBindings, depth: number): ConfigProperties {
  const resolved = depth >= MAX_RESOLUTION_DEPTH ? undefined : resolveExpression(expression, bindings);
  if (resolved === undefined || !ts.isObjectLiteralExpression(resolved)) return { values: new Map(), hasUnknownKeys: true };
  return readObjectProperties(resolved, bindings, depth + 1);
}

/**
 * 속성 이름이 정적(식별자·문자열·숫자)이면 텍스트를 돌려준다.
 *
 * @param name 속성 이름 노드
 * @returns 키 텍스트 또는 undefined(계산된 키·private 이름 등)
 */
function staticPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

/**
 * 속성의 값 식이다. 단축 속성은 같은 이름의 식별자, 메서드·접근자는 undefined다.
 *
 * @param property 객체 리터럴 요소(전개 제외)
 * @returns 값 식 또는 undefined
 */
function propertyValue(property: ts.ObjectLiteralElementLike): ts.Expression | undefined {
  if (ts.isPropertyAssignment(property)) return property.initializer;
  if (ts.isShorthandPropertyAssignment(property)) return property.name;
  return undefined;
}

/**
 * 키 하나의 값을 확정한다. 키가 없으면 기본값, 모르는 키가 섞였으면서 키가 없으면 unknown이다.
 *
 * @param properties 읽은 속성
 * @param key 키 이름
 * @param fallback Next 기본값
 * @param resolve 값 식 → 확정 값
 * @returns 확정 값 또는 unknown
 */
function readValue<T>(
  properties: ConfigProperties,
  key: string,
  fallback: T,
  resolve: (value: ts.Expression) => T | undefined,
): Resolved<T> {
  if (!properties.values.has(key)) {
    return properties.hasUnknownKeys ? { kind: 'unknown' } : { kind: 'known', value: fallback };
  }
  const expression = properties.values.get(key);
  const value = expression === undefined ? undefined : resolve(expression);
  return value === undefined ? { kind: 'unknown' } : { kind: 'known', value };
}
