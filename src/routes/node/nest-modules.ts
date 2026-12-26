/**
 * NestJS 모듈 그래프(`@Module({ imports, controllers })`)와 `RouterModule` 모듈 경로를 읽는다.
 *
 * 확인한 @nestjs/core@12.1.2 `scanner.js`(`scanForModules`·`reflectControllers`)·`router/router-module.js` 동작:
 * - 컨트롤러는 **모듈 메타데이터**의 `controllers`에 있을 때만 등록된다. 그래서 이름이 `controllers`인 아무 객체 속성이 아니라
 *   `@Module()` 인자, 동적 모듈을 돌려주는 정적 메서드의 반환 객체, `Test.createTestingModule()` 인자만 읽는다.
 * - 앱은 `NestFactory.create()`에 준 루트 모듈에서 `imports`를 따라 닿는 모듈만 싣는다.
 *
 * 목록을 끝까지 읽지 못하면 그 사실을 세어 돌려준다 — 읽지 못한 원소로만 등록한 컨트롤러·모듈을 조용히 빠뜨리거나
 * 없는 것으로 확정하지 않기 위해서다.
 */

import ts from 'typescript';

import { arrayLiteralOf, constantString, type NestScan, objectLiteralOf, optionProperty } from './nest-values.ts';
import { declarationOf, packageBindingOf, unwrap } from './symbols.ts';

/** 모듈을 가리키는 열쇠다(모듈 클래스, 또는 `Test.createTestingModule()`에 준 메타데이터 리터럴). */
export type ModuleKey = ts.ClassDeclaration | ts.ObjectLiteralExpression;

/** 목록 원소 하나와 그 원소가 조건부로만 들어가는지다. */
interface ListElement {
  readonly node: ts.Expression;
  readonly conditional: boolean;
}

/** 모듈 하나가 등록하는 컨트롤러와 가져오는 모듈이다. */
export interface NestModule {
  readonly key: ModuleKey;
  /** `controllers`에 든 클래스(조건부로만 들어가면 conditional) */
  readonly controllers: { readonly declaration: ts.ClassDeclaration; readonly conditional: boolean }[];
  /** `imports`에 든 프로젝트 모듈 */
  readonly imports: { readonly module: ModuleKey; readonly conditional: boolean }[];
  /** `controllers` 목록을 끝까지 읽지 못한 메타데이터 수 */
  unresolvedControllerLists: number;
  /** `imports` 목록을 끝까지 읽지 못한 메타데이터 수 */
  unresolvedImportLists: number;
}

/** 모듈 그래프다. */
export interface NestModules {
  /** 프로젝트의 모든 모듈(발견 순서) */
  readonly all: readonly NestModule[];
  /** 열쇠로 모듈을 찾는다(모듈이 아니면 undefined) */
  readonly moduleOf: (key: ModuleKey) => NestModule | undefined;
  /** `Test.createTestingModule()` 메타데이터로 만든 모듈 */
  readonly testing: readonly NestModule[];
}

/** 목록·전개·동적 모듈을 따라가는 최대 깊이다(순환 참조 방지). */
const MAX_LIST_DEPTH = 8;

/**
 * 분석할 소스에서 모듈 그래프를 만든다.
 *
 * @param scan 문맥
 * @returns 모듈 그래프
 */
export function readNestModules(scan: NestScan): NestModules {
  const modules = new Map<ModuleKey, NestModule>();
  const ensure = (key: ModuleKey): NestModule => {
    const existing = modules.get(key);
    if (existing !== undefined) return existing;
    const created: NestModule = { key, controllers: [], imports: [], unresolvedControllerLists: 0, unresolvedImportLists: 0 };
    modules.set(key, created);
    return created;
  };
  const testing: NestModule[] = [];
  for (const sourceFile of scan.files) {
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node)) {
        const argument = moduleDecoratorArgument(scan, node);
        if (argument !== undefined) readMetadata(scan, ensure(node), argument.expression, ensure, 0);
      } else if (ts.isCallExpression(node) && isTestingModuleCall(scan, node) && node.arguments[0] !== undefined) {
        const literal = objectLiteralOf(scan, node.arguments[0]);
        if (literal !== undefined && !modules.has(literal)) {
          const module = ensure(literal);
          testing.push(module);
          readMetadata(scan, module, literal, ensure, 0);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return { all: [...modules.values()], moduleOf: (key) => modules.get(key), testing };
}

/**
 * 클래스의 `@Module(메타데이터)` 인자를 찾는다.
 *
 * @param scan 문맥
 * @param node 클래스
 * @returns 인자 식(`@Module()`처럼 인자가 없으면 빈 객체로 본다), 모듈이 아니면 undefined
 */
function moduleDecoratorArgument(scan: NestScan, node: ts.ClassDeclaration): { readonly expression: ts.Expression | undefined } | undefined {
  for (const decorator of ts.canHaveDecorators(node) ? ts.getDecorators(node) ?? [] : []) {
    const expression = decorator.expression;
    if (!ts.isCallExpression(expression)) continue;
    const binding = packageBindingOf(scan.checker, expression.expression);
    if (binding?.module === '@nestjs/common' && binding.name === 'Module') return { expression: expression.arguments[0] };
  }
  return undefined;
}

/**
 * `Test.createTestingModule(메타데이터)` 호출인지 본다(`@nestjs/testing`).
 *
 * @param scan 문맥
 * @param call 호출
 * @returns 맞으면 true
 */
function isTestingModuleCall(scan: NestScan, call: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'createTestingModule') return false;
  const binding = packageBindingOf(scan.checker, call.expression.expression);
  return binding?.module === '@nestjs/testing' && binding.name === 'Test';
}

/**
 * 모듈 메타데이터 하나의 `controllers`·`imports`를 모듈에 더한다.
 *
 * @param scan 문맥
 * @param module 모듈(갱신)
 * @param metadata 메타데이터 식(없으면 빈 메타데이터)
 * @param ensure 열쇠의 모듈을 만들거나 찾는 함수
 * @param depth 동적 모듈을 따라간 깊이
 */
function readMetadata(scan: NestScan, module: NestModule, metadata: ts.Expression | undefined, ensure: (key: ModuleKey) => NestModule, depth: number): void {
  if (metadata === undefined) return;
  const literal = objectLiteralOf(scan, metadata);
  if (literal === undefined) {
    module.unresolvedControllerLists += 1;
    module.unresolvedImportLists += 1;
    return;
  }
  readControllers(scan, module, literal);
  readImports(scan, module, literal, ensure, depth);
}

/**
 * 메타데이터의 `controllers`를 읽는다. Nest는 원소를 펼치지 않으므로(`reflectControllers`) 클래스 식별자만 받는다.
 *
 * @param scan 문맥
 * @param module 모듈(갱신)
 * @param literal 메타데이터 리터럴
 */
function readControllers(scan: NestScan, module: NestModule, literal: ts.ObjectLiteralExpression): void {
  const lookup = optionProperty(scan, literal, 'controllers');
  if (lookup.kind === 'absent') return;
  const list = lookup.kind === 'found' ? listElements(scan, lookup.expression, false, 0) : { elements: [], complete: false };
  let complete = list.complete;
  for (const element of list.elements) {
    const declaration = classOf(scan, element.node);
    if (declaration === undefined) complete = false;
    else module.controllers.push({ declaration, conditional: element.conditional });
  }
  if (!complete) module.unresolvedControllerLists += 1;
}

/**
 * 메타데이터의 `imports`를 읽는다. 패키지 모듈(`TypeOrmModule.forRoot()` 등)은 프로젝트 컨트롤러를 싣지 않으므로 건너뛴다.
 *
 * @param scan 문맥
 * @param module 모듈(갱신)
 * @param literal 메타데이터 리터럴
 * @param ensure 열쇠의 모듈을 만들거나 찾는 함수
 * @param depth 동적 모듈을 따라간 깊이
 */
function readImports(scan: NestScan, module: NestModule, literal: ts.ObjectLiteralExpression, ensure: (key: ModuleKey) => NestModule, depth: number): void {
  const lookup = optionProperty(scan, literal, 'imports');
  if (lookup.kind === 'absent') return;
  const list = lookup.kind === 'found' ? listElements(scan, lookup.expression, false, 0) : { elements: [], complete: false };
  let complete = list.complete;
  for (const element of list.elements) {
    const imported = importedModule(scan, element.node, ensure, depth);
    if (imported === 'unknown') complete = false;
    else if (imported !== 'package') module.imports.push({ module: imported, conditional: element.conditional });
  }
  if (!complete) module.unresolvedImportLists += 1;
}

/**
 * `imports` 원소 하나가 가리키는 모듈이다: 모듈 클래스, `forwardRef(() => 모듈)`, 프로젝트 클래스의 정적 메서드가 돌려주는
 * 동적 모듈(`Feature.register()`).
 *
 * @param scan 문맥
 * @param element 원소 식
 * @param ensure 열쇠의 모듈을 만들거나 찾는 함수
 * @param depth 동적 모듈을 따라간 깊이
 * @returns 모듈 열쇠, 패키지 모듈이면 `'package'`, 정하지 못하면 `'unknown'`
 */
export function importedModule(scan: NestScan, element: ts.Expression, ensure: (key: ModuleKey) => NestModule, depth: number): ModuleKey | 'package' | 'unknown' {
  const node = unwrap(element);
  if (packageBindingOf(scan.checker, ts.isCallExpression(node) ? calleeRoot(node.expression) : node) !== undefined && !isForwardRef(scan, node)) return 'package';
  if (ts.isIdentifier(node)) return classOf(scan, node) ?? 'unknown';
  if (!ts.isCallExpression(node) || depth > MAX_LIST_DEPTH) return 'unknown';
  if (isForwardRef(scan, node)) {
    const target = node.arguments[0] === undefined ? undefined : unwrap(node.arguments[0]);
    const body = target !== undefined && ts.isArrowFunction(target) && !ts.isBlock(target.body) ? target.body : undefined;
    return body === undefined ? 'unknown' : importedModule(scan, body, ensure, depth + 1);
  }
  return dynamicModule(scan, node, ensure, depth);
}

/**
 * `클래스.정적메서드()`가 돌려주는 동적 모듈을 그 클래스의 모듈에 합친다. 반환 객체를 읽지 못하면 그 모듈의 목록이
 * 불완전하다고 센다.
 *
 * @param scan 문맥
 * @param call 호출
 * @param ensure 열쇠의 모듈을 만들거나 찾는 함수
 * @param depth 따라간 깊이
 * @returns 모듈 클래스 또는 `'unknown'`
 */
function dynamicModule(scan: NestScan, call: ts.CallExpression, ensure: (key: ModuleKey) => NestModule, depth: number): ModuleKey | 'unknown' {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return 'unknown';
  const owner = classOf(scan, callee.expression);
  if (owner === undefined) return 'unknown';
  const module = ensure(owner);
  const method = owner.members.find((member): member is ts.MethodDeclaration => ts.isMethodDeclaration(member) && isStatic(member) && ts.isIdentifier(member.name) && member.name.text === callee.name.text);
  const returned = method === undefined ? undefined : returnedExpressions(method);
  if (returned === undefined || returned.length !== 1) {
    module.unresolvedControllerLists += 1;
    module.unresolvedImportLists += 1;
    return owner;
  }
  if (!dynamicModulesRead.has(method!)) {
    dynamicModulesRead.add(method!);
    readMetadata(scan, module, returned[0], ensure, depth + 1);
  }
  return owner;
}

/** 이미 읽은 동적 모듈 메서드다(여러 번 import해도 한 번만 합친다). 노드가 사라지면 함께 비워진다. */
const dynamicModulesRead = new WeakSet<ts.MethodDeclaration>();

/**
 * 메서드가 돌려주는 식 목록이다(중첩 함수 제외). 본문이 없으면 undefined다.
 *
 * @param method 메서드
 * @returns 반환 식 목록
 */
function returnedExpressions(method: ts.MethodDeclaration): ts.Expression[] | undefined {
  if (method.body === undefined) return undefined;
  const found: ts.Expression[] = [];
  let bare = false;
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      if (node.expression === undefined) bare = true;
      else found.push(node.expression);
      return;
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(method.body, visit);
  return bare ? undefined : found;
}

/**
 * 멤버가 `static`인지 본다.
 *
 * @param member 멤버
 * @returns static이면 true
 */
export function isStatic(member: ts.ClassElement): boolean {
  return ts.canHaveModifiers(member) && (ts.getModifiers(member) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
}

/**
 * 호출 대상 식의 뿌리(`a.b.c()`의 `a`)다.
 *
 * @param callee 호출 대상
 * @returns 뿌리 식
 */
function calleeRoot(callee: ts.Expression): ts.Expression {
  let current = unwrap(callee);
  while (ts.isPropertyAccessExpression(current)) current = unwrap(current.expression);
  return current;
}

/**
 * `forwardRef(() => 모듈)` 호출인지 본다.
 *
 * @param scan 문맥
 * @param node 식
 * @returns 맞으면 true
 */
function isForwardRef(scan: NestScan, node: ts.Expression): boolean {
  if (!ts.isCallExpression(node)) return false;
  const binding = packageBindingOf(scan.checker, node.expression);
  return binding?.module === '@nestjs/common' && binding.name === 'forwardRef';
}

/**
 * 식이 가리키는 프로젝트 클래스 선언이다.
 *
 * @param scan 문맥
 * @param expression 식
 * @returns 클래스 또는 undefined
 */
export function classOf(scan: NestScan, expression: ts.Expression): ts.ClassDeclaration | undefined {
  const node = unwrap(expression);
  const declaration = ts.isIdentifier(node) ? declarationOf(scan.checker, node) : undefined;
  return declaration !== undefined && ts.isClassDeclaration(declaration) && scan.project.pathOf(declaration.getSourceFile()) !== undefined ? declaration : undefined;
}

/**
 * 목록 식을 원소로 편다: 배열 리터럴, 바뀌지 않는 배열 변수, 전개(`...shared`), 조건식(`flag ? [A] : []`, 원소 자리의
 * `flag ? A : B`)을 따라간다. 조건식의 가지는 조건부 원소다.
 *
 * @param scan 문맥
 * @param expression 목록 식
 * @param conditional 이미 조건 아래인지
 * @param depth 따라간 깊이
 * @returns 원소와 목록을 끝까지 읽었는지
 */
function listElements(scan: NestScan, expression: ts.Expression, conditional: boolean, depth: number): { elements: ListElement[]; complete: boolean } {
  const node = unwrap(expression);
  if (depth > MAX_LIST_DEPTH) return { elements: [], complete: false };
  if (ts.isConditionalExpression(node)) {
    const whenTrue = listElements(scan, node.whenTrue, true, depth + 1);
    const whenFalse = listElements(scan, node.whenFalse, true, depth + 1);
    return { elements: [...whenTrue.elements, ...whenFalse.elements], complete: whenTrue.complete && whenFalse.complete };
  }
  const array = arrayLiteralOf(scan, node);
  if (array === undefined) return { elements: [], complete: false };
  const elements: ListElement[] = [];
  let complete = true;
  for (const element of array.elements) {
    if (ts.isOmittedExpression(element)) continue;
    if (ts.isSpreadElement(element)) {
      const spread = listElements(scan, element.expression, conditional, depth + 1);
      elements.push(...spread.elements);
      complete &&= spread.complete;
      continue;
    }
    elements.push(...branchElements(element, conditional));
  }
  return { elements, complete };
}

/**
 * 원소 자리의 조건식(`flag ? A : B`)을 가지별 조건부 원소로 편다.
 *
 * @param element 원소 식
 * @param conditional 이미 조건 아래인지
 * @returns 원소 목록
 */
function branchElements(element: ts.Expression, conditional: boolean): ListElement[] {
  const node = unwrap(element);
  if (!ts.isConditionalExpression(node)) return [{ node, conditional }];
  return [...branchElements(node.whenTrue, true), ...branchElements(node.whenFalse, true)];
}

/** `RouterModule.register()`로 읽은 모듈 경로다. */
export interface RouterModulePaths {
  /** 모듈 클래스 → 모듈 경로(경로를 정하지 못한 모듈은 undefined 값) */
  readonly paths: Map<ts.ClassDeclaration, string | undefined>;
  /** 어느 모듈이 경로를 받는지 정하지 못한 등록이 있으면 true(모든 모듈의 경로를 모른다) */
  unknown: boolean;
}

/**
 * `RouterModule.register([...])`의 모듈 경로를 모은다(`flattenRoutePaths`·`normalizePath`와 같은 규칙).
 *
 * @param scan 문맥
 * @returns 모듈 경로
 */
export function routerModulePaths(scan: NestScan): RouterModulePaths {
  const result: RouterModulePaths = { paths: new Map(), unknown: false };
  for (const sourceFile of scan.files) {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'register') {
        const binding = packageBindingOf(scan.checker, node.expression.expression);
        if (binding?.module === '@nestjs/core' && binding.name === 'RouterModule') {
          if (node.arguments[0] === undefined) result.unknown = true;
          else collectRoutes(scan, node.arguments[0], '', result, 0);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return result;
}

/**
 * RouterModule 라우트 배열 하나를 읽는다. 배열·원소·`module`·`children`을 읽지 못하면 어느 모듈이 경로를 받는지 모르므로
 * 전체를 모름으로 둔다.
 *
 * @param scan 문맥
 * @param routes 라우트 배열 식
 * @param parent 부모 경로
 * @param result 결과(갱신)
 * @param depth 중첩 깊이
 */
function collectRoutes(scan: NestScan, routes: ts.Expression, parent: string, result: RouterModulePaths, depth: number): void {
  const array = depth > MAX_LIST_DEPTH ? undefined : arrayLiteralOf(scan, routes);
  if (array === undefined) {
    result.unknown = true;
    return;
  }
  for (const element of array.elements) {
    const entry = ts.isSpreadElement(element) || ts.isOmittedExpression(element) ? undefined : unwrap(element);
    const declaration = entry === undefined ? undefined : classOf(scan, entry);
    if (declaration !== undefined) {
      if (parent !== '') result.paths.set(declaration, normalizeNestPath(parent));
      continue;
    }
    const object = entry === undefined ? undefined : objectLiteralOf(scan, entry);
    if (object === undefined) result.unknown = true;
    else collectRoute(scan, object, parent, result, depth);
  }
}

/**
 * RouterModule 라우트 객체 하나(`{ path, module, children }`)를 읽는다.
 *
 * @param scan 문맥
 * @param object 라우트 객체
 * @param parent 부모 경로
 * @param result 결과(갱신)
 * @param depth 중첩 깊이
 */
function collectRoute(scan: NestScan, object: ts.ObjectLiteralExpression, parent: string, result: RouterModulePaths, depth: number): void {
  const pathLookup = optionProperty(scan, object, 'path');
  const path = pathLookup.kind === 'found' ? constantString(scan, pathLookup.expression) : undefined;
  const combined = path === undefined ? undefined : normalizeNestPath(normalizeNestPath(parent) + normalizeNestPath(path));
  const moduleLookup = optionProperty(scan, object, 'module');
  if (moduleLookup.kind === 'unknown') result.unknown = true;
  if (moduleLookup.kind === 'found') {
    const module = classOf(scan, moduleLookup.expression);
    if (module === undefined) result.unknown = true;
    else result.paths.set(module, combined);
  }
  const children = optionProperty(scan, object, 'children');
  if (children.kind === 'absent') return;
  if (children.kind === 'unknown' || combined === undefined) result.unknown = true;
  else collectRoutes(scan, children.expression, combined, result, depth + 1);
}

/**
 * Nest `normalizePath`를 옮긴다.
 *
 * @param path 경로
 * @returns 정리한 경로
 */
export function normalizeNestPath(path: string): string {
  return path === '' ? '/' : `/${path.replace(/\/+$/u, '')}`.replace(/\/+/gu, '/');
}
