/**
 * NestJS 모듈 그래프(`@Module({ imports, controllers })`)와 `RouterModule` 모듈 경로를 읽는다.
 *
 * 확인한 @nestjs/core@12.1.2 `scanner.js`(`scanForModules`·`reflectControllers`)·`router/router-module.js` 동작:
 * - 컨트롤러는 **모듈 메타데이터**의 `controllers`에 있을 때만 등록된다. 그래서 이름이 `controllers`인 아무 객체 속성이 아니라
 *   `@Module()` 인자, 동적 모듈을 돌려주는 정적 메서드의 반환 객체, `Test.createTestingModule()` 인자만 읽는다.
 * - 앱은 `NestFactory.create()`에 준 루트 모듈에서 `imports`를 따라 닿는 모듈만 싣는다.
 * - 동적 모듈(`Feature.register()`가 돌려준 `{ module: Feature, controllers }`)은 정적 `Feature`와 다른 모듈 인스턴스다
 *   (`reflectControllers`가 정적 메타데이터와 그 import의 동적 메타데이터를 합친다). 그래서 정적 메서드마다 모듈을 따로 두고,
 *   그 메서드를 import한 모듈에서만 닿게 한다 — 쓰지 않는 모듈이 import한 동적 모듈의 컨트롤러가 정적 `Feature`에 섞이지 않는다.
 * - `RouterModule.register()`의 모듈 경로는 그 호출을 `imports`에 둔 모듈이 앱에 실릴 때만 적용된다. 그래서 호출을 import한
 *   모듈에 달아 두고, 앱별 도달성과 합치는 일은 쓰는 쪽({@link routerModulePaths})에 맡긴다.
 *
 * 목록을 끝까지 읽지 못하면 그 사실을 세어 돌려준다 — 읽지 못한 원소로만 등록한 컨트롤러·모듈을 조용히 빠뜨리거나
 * 없는 것으로 확정하지 않기 위해서다.
 */

import ts from 'typescript';

import { arrayLiteralOf, constantString, type NestScan, objectLiteralOf, optionProperty, stableValue } from './nest-values.ts';
import { declarationOf, packageBindingOf, unwrap } from './symbols.ts';

/**
 * 모듈을 가리키는 열쇠다: 모듈 클래스, `Test.createTestingModule()`에 준 메타데이터 리터럴, 동적 모듈을 돌려주는 정적 메서드
 * (메서드를 찾지 못한 동적 모듈은 그 호출 식).
 */
export type ModuleKey = ts.ClassDeclaration | ts.ObjectLiteralExpression | ts.MethodDeclaration | ts.CallExpression;

/** `imports`에 든 `RouterModule.register()` 호출 하나다. */
export interface RouterRegistration {
  readonly call: ts.CallExpression;
  /** 조건부로만 들어가는 원소면 true */
  readonly conditional: boolean;
}

/** 목록 원소 하나와 그 원소가 조건부로만 들어가는지다. */
interface ListElement {
  readonly node: ts.Expression;
  readonly conditional: boolean;
}

/** 모듈 하나가 등록하는 컨트롤러와 가져오는 모듈이다. */
export interface NestModule {
  readonly key: ModuleKey;
  /** 이 모듈의 클래스(동적 모듈이면 그 바탕 클래스). RouterModule 경로는 클래스로 찾는다. 테스트 모듈은 undefined */
  readonly owner: ts.ClassDeclaration | undefined;
  /** `imports`에 든 `RouterModule.register()` 호출 */
  readonly routerRegistrations: RouterRegistration[];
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
  /** 프로젝트의 모든 모듈(발견 순서). 루트 인자의 동적 모듈처럼 나중에 푼 모듈도 담는다 */
  readonly all: readonly NestModule[];
  /** 열쇠로 모듈을 찾는다(모듈이 아니면 undefined) */
  readonly moduleOf: (key: ModuleKey) => NestModule | undefined;
  /** 모듈을 가리키는 식(루트 모듈 인자)을 열쇠로 푼다. 동적 모듈이면 그 모듈을 그래프에 더한다 */
  readonly resolve: (expression: ts.Expression) => ModuleKey | 'package' | 'unknown';
  /** 프로젝트의 모든 `RouterModule.register()` 호출(모듈의 `imports`에 달지 못한 것 포함) */
  readonly routerCalls: readonly ts.CallExpression[];
  /** `Test.createTestingModule()` 메타데이터로 만든 모듈 */
  readonly testing: readonly NestModule[];
}

/** 열쇠로 모듈을 찾고 만드는 등록부다. */
interface ModuleRegistry {
  /** 이미 만든 모듈(없으면 undefined) */
  readonly get: (key: ModuleKey) => NestModule | undefined;
  /** 빈 모듈을 만들어 등록한다 */
  readonly create: (key: ModuleKey, owner: ts.ClassDeclaration | undefined) => NestModule;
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
  const registry: ModuleRegistry = {
    get: (key) => modules.get(key),
    create: (key, owner) => {
      const created = emptyModule(key, owner);
      modules.set(key, created);
      return created;
    },
  };
  const testing: NestModule[] = [];
  const routerCalls: ts.CallExpression[] = [];
  for (const sourceFile of scan.files) {
    const visit = (node: ts.Node): void => {
      if (ts.isClassDeclaration(node)) {
        const argument = moduleDecoratorArgument(scan, node);
        if (argument !== undefined && !modules.has(node)) readMetadata(scan, registry.create(node, node), argument.expression, registry, 0);
      } else if (ts.isCallExpression(node) && isRouterRegister(scan, node)) {
        routerCalls.push(node);
      } else if (ts.isCallExpression(node) && isTestingModuleCall(scan, node) && node.arguments[0] !== undefined) {
        const literal = objectLiteralOf(scan, node.arguments[0]);
        if (literal !== undefined && !modules.has(literal)) {
          const module = registry.create(literal, undefined);
          testing.push(module);
          readMetadata(scan, module, literal, registry, 0);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sourceFile);
  }
  return {
    get all() {
      return [...modules.values()];
    },
    moduleOf: (key) => modules.get(key),
    resolve: (expression) => importedModule(scan, expression, registry, 0),
    routerCalls,
    testing,
  };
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
 * @param registry 모듈 등록부
 * @param depth 동적 모듈을 따라간 깊이
 */
function readMetadata(scan: NestScan, module: NestModule, metadata: ts.Expression | undefined, registry: ModuleRegistry, depth: number): void {
  if (metadata === undefined) return;
  const literal = objectLiteralOf(scan, metadata);
  if (literal === undefined) {
    module.unresolvedControllerLists += 1;
    module.unresolvedImportLists += 1;
    return;
  }
  readControllers(scan, module, literal);
  readImports(scan, module, literal, registry, depth);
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
 * `RouterModule.register()`는 모듈 경로를 주는 import라 이 모듈에 달아 둔다.
 *
 * @param scan 문맥
 * @param module 모듈(갱신)
 * @param literal 메타데이터 리터럴
 * @param registry 모듈 등록부
 * @param depth 동적 모듈을 따라간 깊이
 */
function readImports(scan: NestScan, module: NestModule, literal: ts.ObjectLiteralExpression, registry: ModuleRegistry, depth: number): void {
  const lookup = optionProperty(scan, literal, 'imports');
  if (lookup.kind === 'absent') return;
  const list = lookup.kind === 'found' ? listElements(scan, lookup.expression, false, 0) : { elements: [], complete: false };
  let complete = list.complete;
  for (const element of list.elements) {
    const registration = routerRegistrationOf(scan, element.node);
    if (registration !== undefined) {
      module.routerRegistrations.push({ call: registration, conditional: element.conditional });
      continue;
    }
    const imported = importedModule(scan, element.node, registry, depth);
    if (imported === 'unknown') complete = false;
    else if (imported !== 'package') module.imports.push({ module: imported, conditional: element.conditional });
  }
  if (!complete) module.unresolvedImportLists += 1;
}

/**
 * `imports` 원소가 `RouterModule.register()` 호출이면(그 호출을 담은 바뀌지 않는 변수 포함) 호출을 돌려준다.
 *
 * @param scan 문맥
 * @param element 원소 식
 * @returns 호출 또는 undefined
 */
function routerRegistrationOf(scan: NestScan, element: ts.Expression): ts.CallExpression | undefined {
  const node = unwrap(element);
  const value = ts.isIdentifier(node) ? stableValue(scan, node)?.expression : node;
  const call = value === undefined ? undefined : unwrap(value);
  return call !== undefined && ts.isCallExpression(call) && isRouterRegister(scan, call) ? call : undefined;
}

/**
 * `RouterModule.register(…)` 호출인지 본다(`@nestjs/core`).
 *
 * @param scan 문맥
 * @param call 호출
 * @returns 맞으면 true
 */
function isRouterRegister(scan: NestScan, call: ts.CallExpression): boolean {
  if (!ts.isPropertyAccessExpression(call.expression) || call.expression.name.text !== 'register') return false;
  const binding = packageBindingOf(scan.checker, call.expression.expression);
  return binding?.module === '@nestjs/core' && binding.name === 'RouterModule';
}

/**
 * `imports` 원소 하나가 가리키는 모듈이다: 모듈 클래스, `forwardRef(() => 모듈)`, 프로젝트 클래스의 정적 메서드가 돌려주는
 * 동적 모듈(`Feature.register()`).
 *
 * @param scan 문맥
 * @param element 원소 식
 * @param registry 모듈 등록부
 * @param depth 동적 모듈을 따라간 깊이
 * @returns 모듈 열쇠, 패키지 모듈이면 `'package'`, 정하지 못하면 `'unknown'`
 */
function importedModule(scan: NestScan, element: ts.Expression, registry: ModuleRegistry, depth: number): ModuleKey | 'package' | 'unknown' {
  const node = unwrap(element);
  if (packageBindingOf(scan.checker, ts.isCallExpression(node) ? calleeRoot(node.expression) : node) !== undefined && !isForwardRef(scan, node)) return 'package';
  if (ts.isIdentifier(node)) return classOf(scan, node) ?? 'unknown';
  if (!ts.isCallExpression(node) || depth > MAX_LIST_DEPTH) return 'unknown';
  if (isForwardRef(scan, node)) {
    const target = node.arguments[0] === undefined ? undefined : unwrap(node.arguments[0]);
    const body = target !== undefined && ts.isArrowFunction(target) && !ts.isBlock(target.body) ? target.body : undefined;
    return body === undefined ? 'unknown' : importedModule(scan, body, registry, depth + 1);
  }
  return dynamicModule(scan, node, registry, depth);
}

/**
 * `클래스.정적메서드()`가 돌려주는 동적 모듈을 정적 모듈과 따로 둔 모듈로 만든다(메서드마다 하나). 그 모듈은 바탕 클래스의
 * `@Module()` 메타데이터와 메서드가 돌려준 메타데이터를 함께 가진다. 반환 객체를 읽지 못하면 그 모듈의 목록이 불완전하다고 센다.
 *
 * @param scan 문맥
 * @param call 호출
 * @param registry 모듈 등록부
 * @param depth 따라간 깊이
 * @returns 모듈 열쇠 또는 `'unknown'`
 */
function dynamicModule(scan: NestScan, call: ts.CallExpression, registry: ModuleRegistry, depth: number): ModuleKey | 'unknown' {
  const callee = unwrap(call.expression);
  if (!ts.isPropertyAccessExpression(callee)) return 'unknown';
  const owner = classOf(scan, callee.expression);
  if (owner === undefined) return 'unknown';
  const method = owner.members.find((member): member is ts.MethodDeclaration => ts.isMethodDeclaration(member) && isStatic(member) && ts.isIdentifier(member.name) && member.name.text === callee.name.text);
  const key: ModuleKey = method ?? call;
  if (registry.get(key) !== undefined) return key;
  const returned = method === undefined ? undefined : returnedExpressions(method);
  // `module`이 가리키는 클래스를 정하지 못하면 어느 모듈의 컨트롤러가 붙는지 모른다. 예전에는 정적 메서드를 가진 클래스로 대신해,
  // `const target = Actual; return { module: target };`에서 실제 `/b/x` 대신 `Feature`의 `/a/x`를 냈다(재검토 2차 H6).
  // 메서드를 이 클래스에서 찾지 못하면(상속한 `forRoot()` 등) 관례대로 그 클래스의 동적 모듈로 보고 목록만 불완전하다고 센다.
  // 메서드가 있는데 값 없는 return이 섞였거나 본문이 없으면 무엇을 돌려주는지 모른다.
  const base = method === undefined ? owner : returned === undefined ? undefined : commonModuleBase(scan, returned, owner);
  if (base === undefined) return 'unknown';
  const module = registry.create(key, base);
  // 순환 import(`forwardRef`)는 위에서 등록한 모듈을 다시 만나 멈춘다.
  const decorator = moduleDecoratorArgument(scan, base);
  if (decorator !== undefined) readMetadata(scan, module, decorator.expression, registry, depth + 1);
  if (returned === undefined) {
    module.unresolvedControllerLists += 1;
    module.unresolvedImportLists += 1;
  } else {
    mergeBranchMetadata(module, returned.map((metadata) => {
      const branch = emptyModule(key, base);
      readMetadata(scan, branch, metadata, registry, depth + 1);
      return branch;
    }));
  }
  return key;
}

/**
 * 아직 아무것도 읽지 않은 모듈을 만든다(등록하지 않는다).
 *
 * @param key 모듈 열쇠
 * @param owner 바탕 클래스
 * @returns 빈 모듈
 */
function emptyModule(key: ModuleKey, owner: ts.ClassDeclaration | undefined): NestModule {
  return { key, owner, routerRegistrations: [], controllers: [], imports: [], unresolvedControllerLists: 0, unresolvedImportLists: 0 };
}

/**
 * return마다 따로 읽은 메타데이터를 모듈 하나에 합친다. 모든 return이 싣는 컨트롤러·import는 그대로 싣고, 일부 return만 싣는 것은
 * 어느 갈래가 실행되는지 모르므로 **조건부**로 싣는다. 비교는 식의 글자가 아니라 풀어낸 클래스·모듈로 한다: 갈래마다 따로 선언한
 * 같은 이름(`const controllers = [A]` / `const controllers = [B]`)은 글자가 같아도 다른 값이다. 예전에는 글자가 같으면 첫 return을
 * 읽어, 실제 `/b/x` 대신 없는 `/a/x`를 선언으로 냈다(재검토 4차 H6).
 *
 * @param module 모듈(갱신)
 * @param branches return마다 읽은 메타데이터
 */
function mergeBranchMetadata(module: NestModule, branches: readonly NestModule[]): void {
  module.controllers.push(...sharedOrConditional(branches.map((branch) => branch.controllers), (entry) => entry.declaration));
  module.imports.push(...sharedOrConditional(branches.map((branch) => branch.imports), (entry) => entry.module));
  module.routerRegistrations.push(...sharedOrConditional(branches.map((branch) => branch.routerRegistrations), (entry) => entry.call));
  if (branches.some((branch) => branch.unresolvedControllerLists > 0)) module.unresolvedControllerLists += 1;
  if (branches.some((branch) => branch.unresolvedImportLists > 0)) module.unresolvedImportLists += 1;
}

/**
 * 갈래마다의 목록을 하나로 합친다. 모든 갈래에 있는 항목은 (어느 갈래에서든 조건부였으면 조건부로) 한 번 싣고, 일부 갈래에만 있는
 * 항목은 조건부로 싣는다.
 *
 * @param lists 갈래마다의 목록
 * @param identity 항목이 가리키는 대상(같은 대상인지 비교한다)
 * @returns 합친 목록
 */
function sharedOrConditional<T extends { readonly conditional: boolean }>(lists: readonly (readonly T[])[], identity: (entry: T) => unknown): T[] {
  const merged = new Map<unknown, T>();
  for (const list of lists) {
    for (const entry of list) {
      const id = identity(entry);
      const everywhere = lists.every((other) => other.some((candidate) => identity(candidate) === id));
      const seen = merged.get(id);
      const conditional = !everywhere || entry.conditional || seen?.conditional === true;
      merged.set(id, { ...(seen ?? entry), conditional });
    }
  }
  return [...merged.values()];
}

/**
 * 메서드의 모든 return이 가리키는 바탕 클래스가 하나면 그 클래스다. return이 여럿이어도 모두 같은 `module`이면 그 모듈이다
 * (`if (flag) return { module: Actual }; return { module: Actual };`). 예전에는 return이 둘 이상이면 읽지 않고 정적 메서드를 가진
 * 클래스로 대신해, 실제 `/b/x` 대신 `Feature`의 `/a/x`를 냈다(재검토 3차 H6). return이 없거나, 하나라도 풀지 못하거나, 서로 다른
 * 클래스를 가리키면 추측하지 않는다.
 *
 * @param scan 문맥
 * @param returned 반환 식 목록
 * @param owner 정적 메서드를 가진 클래스
 * @returns 바탕 클래스, 하나로 정하지 못하면 undefined
 */
function commonModuleBase(scan: NestScan, returned: readonly ts.Expression[], owner: ts.ClassDeclaration): ts.ClassDeclaration | undefined {
  const bases = new Set(returned.map((expression) => dynamicModuleBase(scan, expression, owner)));
  const [only] = bases;
  return bases.size === 1 ? only : undefined;
}

/**
 * 동적 모듈 메타데이터의 `module`이 가리키는 바탕 클래스다. `module` 키가 없는 리터럴이면 정적 메서드를 가진 클래스로 본다.
 * 리터럴을 읽지 못하거나 `module`의 값이 프로젝트 클래스로 풀리지 않으면 추측하지 않는다.
 *
 * @param scan 문맥
 * @param metadata 돌려준 메타데이터 식
 * @param owner 정적 메서드를 가진 클래스
 * @returns 바탕 클래스, 정하지 못하면 undefined
 */
function dynamicModuleBase(scan: NestScan, metadata: ts.Expression, owner: ts.ClassDeclaration): ts.ClassDeclaration | undefined {
  const literal = objectLiteralOf(scan, metadata);
  const lookup = literal === undefined ? undefined : optionProperty(scan, literal, 'module');
  if (lookup === undefined) return undefined;
  if (lookup.kind === 'found') return aliasedClassOf(scan, lookup.expression, 0);
  return lookup.kind === 'absent' ? owner : undefined;
}

/**
 * 식이 가리키는 프로젝트 클래스를 바뀌지 않는 변수 별칭(`const target = Actual`)까지 따라가 찾는다.
 *
 * @param scan 문맥
 * @param expression 식
 * @param depth 따라간 깊이
 * @returns 클래스 또는 undefined
 */
function aliasedClassOf(scan: NestScan, expression: ts.Expression, depth: number): ts.ClassDeclaration | undefined {
  const direct = classOf(scan, expression);
  const node = unwrap(expression);
  if (direct !== undefined || !ts.isIdentifier(node) || depth > MAX_LIST_DEPTH) return direct;
  const value = stableValue(scan, node);
  return value === undefined ? undefined : aliasedClassOf(scan, value.expression, depth + 1);
}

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

/** 모듈 경로를 읽을 `RouterModule.register()` 호출 하나와, 그 호출이 앱에 확실히 실리는지다. */
export interface RouterPathSource {
  readonly call: ts.CallExpression;
  /** 앱이 조건 없이 싣는 모듈의 `imports`에 조건 없이 든 호출이면 true */
  readonly certain: boolean;
}

/**
 * `RouterModule.register([...])` 호출들의 모듈 경로를 모은다(`flattenRoutePaths`·`normalizePath`와 같은 규칙). 실리는지 확실하지
 * 않은 호출이 이름 붙인 모듈은 경로가 있을 수도 없을 수도 있어 "정하지 못한 경로"로 둔다.
 *
 * @param scan 문맥
 * @param sources 읽을 호출
 * @returns 모듈 경로
 */
export function routerModulePaths(scan: NestScan, sources: readonly RouterPathSource[]): RouterModulePaths {
  const result: RouterModulePaths = { paths: new Map(), unknown: false };
  for (const source of sources.filter((entry) => entry.certain)) readRegistration(scan, source.call, result);
  for (const source of sources.filter((entry) => !entry.certain)) {
    const maybe: RouterModulePaths = { paths: new Map(), unknown: false };
    readRegistration(scan, source.call, maybe);
    for (const module of maybe.paths.keys()) result.paths.set(module, undefined);
    if (maybe.unknown) result.unknown = true;
  }
  return result;
}

/**
 * `RouterModule.register()` 호출 하나의 라우트 배열을 읽어 결과에 더한다.
 *
 * @param scan 문맥
 * @param call 호출
 * @param result 결과(갱신)
 */
function readRegistration(scan: NestScan, call: ts.CallExpression, result: RouterModulePaths): void {
  if (call.arguments[0] === undefined) result.unknown = true;
  else collectRoutes(scan, call.arguments[0], '', result, 0);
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
