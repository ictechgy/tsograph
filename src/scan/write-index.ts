/**
 * 프로젝트 소스의 "쓰기"를 모은 색인이다: 바인딩 재대입과 객체 변형.
 *
 * 값 해석기들은 식별자를 선언의 초기값으로 되돌려 읽는다. 그 값이 사용 지점까지 그대로라는 근거가 없으면(선언 뒤
 * 재대입, 별칭·도우미를 통한 속성 쓰기) 초기값은 실행 시 값이 아니므로 정적 사실로 내면 안 된다. 이 색인은 "그대로가
 * 아닐 수 있다"를 넓게 답한다 — 쓰기가 사용 지점보다 뒤인지, 실제로 실행되는지는 따지지 않는다(모르면 접지 않는다).
 *
 * 모으는 쓰기:
 * - 재대입: `x = …`·복합 대입(`+=`·`||=` …)·`++`/`--`·구조 분해 대입의 대상·`for (x of …)`/`for (x in …)`의 대상·
 *   같은 이름의 `var`·함수 재선언.
 * - 변형: `o.p = …`·`o[k] = …`·`delete o.p`·`Object.assign(o, …)`·`Object.defineProperty(o, …)`·
 *   `Object.setPrototypeOf(o, …)`·`Reflect.set(o, …)`·배열 변형 메서드(`push`·`splice` …).
 * - 별칭: `const a = o`, `const { p } = o`, `{ inner: o }`, `[o]`, `{ ...o }`, `holder.x = o`, 프로젝트 함수의 매개변수 ←
 *   호출 인자. 별칭에 대한 변형은 원본에도 전파한다.
 *
 * 알려진 경계: 호출이 돌려준 값(`const a = identity(o)`)과 콜백 매개변수(`list.forEach((o) => …)`)는 별칭으로 잇지 않는다.
 * 메서드 호출의 인자는 호출 대상을 이름으로 찾을 수 있을 때만(`this.m()`, 클래스 정적 메서드, 객체 리터럴 변수의 메서드) 잇는다.
 *
 * checker에는 식별자의 이름 해석만 묻는다. 속성 이름의 심볼(`o.p`의 `p`)은 수신자의 타입을 계산해야 얻을 수 있고, 그 계산은
 * 무관한 식(콜백 매개변수의 문맥 타입 → 호출 인자 전체)까지 검사하게 만들어 병적인 입력에서 끝나지 않는다. 그래서 멤버 쓰기는
 * 뿌리 바인딩(또는 `this`를 쓴 클래스·함수)과 속성 이름으로 센다.
 */

import ts from 'typescript';

/** 바인딩 하나에 대한 쓰기 기록이다. */
export interface SymbolWrites {
  /** 쓰기 횟수(선언의 초기값은 세지 않는다) */
  readonly count: number;
  /** 식별자에 대한 단순 `=` 대입 식 */
  readonly assignments: readonly ts.BinaryExpression[];
  /** 모든 쓰기가 식별자에 대한 단순 `=` 대입인지(복합 대입·증감·구조 분해·반복문 대상이 없다) */
  readonly plain: boolean;
}

/** 쓰기·변형 색인이다. */
export interface WriteIndex {
  /** 심볼의 쓰기 기록(쓰기가 없으면 undefined) */
  writes(symbol: ts.Symbol): SymbolWrites | undefined;
  /** 선언 뒤에 바인딩이 다시 쓰일 수 있는지(재선언 포함) */
  isReassigned(symbol: ts.Symbol): boolean;
  /**
   * 초기값 없이 선언한 변수에 같은 블록의 문장 수준 대입이 정확히 하나일 때 그 우변이다(`let app; app = create();`).
   * 그 대입은 조건 없이 한 번 실행되므로 초기값처럼 읽을 수 있다. 다만 읽는 자리가 대입보다 먼저 실행될 수 있으면
   * (`let s; use(s); s = 'v2'`) 그때의 값은 `undefined`이므로 우변을 돌려주지 않는다.
   *
   * @param symbol 변수
   * @param read 값을 읽는 자리. 다른 모듈에서 읽는 내보낸 값처럼 자리를 모르면 undefined(순서를 따지지 않는다).
   */
  soleAssignment(symbol: ts.Symbol, read: ts.Node | undefined): ts.Expression | undefined;
  /**
   * `var` 선언의 초기값이 읽는 자리에서 이미 실행됐다고 볼 수 있는지 본다. `var`는 함수 전체에서 보이므로 조건 아래 블록의
   * 초기값(`if (flag) { var s = 'v2'; }`)이나 읽기보다 뒤에 있는 초기값, 초기값보다 먼저 불릴 수 있는 함수(같은 파일에서
   * 먼저 부르거나, 순환 import로 다른 모듈이 먼저 부르는 내보낸 함수)의 읽기는 읽는 값이 아닐 수 있다. `let`·`const`는 언제나 닿는다.
   *
   * @param declaration 초기값이 있는 변수 선언
   * @param read 읽는 자리(모르면 undefined)
   */
  initializerReaches(declaration: ts.VariableDeclaration, read: ts.Node | undefined): boolean;
  /**
   * 심볼이 가리키는 객체의 자기 속성이 바뀔 수 있는지 본다.
   *
   * @param symbol 객체를 담은 바인딩
   * @param property 속성 이름. 생략하면 어느 속성이든 본다.
   */
  isMutated(symbol: ts.Symbol, property?: string): boolean;
  /** 심볼이 가리키는 객체 안쪽(속성 값인 객체의 속성)이 바뀔 수 있는지 */
  isDeeplyMutated(symbol: ts.Symbol): boolean;
  /**
   * 멤버 `owner.name`에 대한 직접 쓰기 횟수다(이름을 모르는 쓰기 `owner[k] = …`도 센다).
   *
   * @param owner 뿌리 바인딩의 선언 노드, 또는 `this.name = …`을 쓴 자리의 클래스·함수({@link thisContainer})
   * @param name 속성 이름
   */
  memberWrites(owner: ts.Node, name: string): number;
  /** 속성 접근 `x.name`·`this.name`이 가리키는 멤버에 대한 직접 쓰기 횟수다(뿌리를 정하지 못하면 0) */
  memberWritesAt(access: ts.PropertyAccessExpression | ts.ElementAccessExpression): number;
}

/** 별칭이 원본과 맺는 관계다. 변형을 원본으로 옮길 때의 규칙이 다르다. */
type AliasKind =
  /** 같은 객체(`const a = o`, 매개변수 ← 인자) */
  | 'same'
  /** 별칭이 원본의 일부(`const a = o.p`, `const { p } = o`): 별칭의 변형은 원본 안쪽의 변형이다 */
  | 'part'
  /** 별칭이 원본을 담는다(`{ inner: o }`, `[o]`, `holder.x = o`): 별칭 안쪽의 변형은 원본 자기 속성의 변형이다 */
  | 'inside'
  /** 별칭이 원본의 얕은 복사(`{ ...o }`): 별칭 안쪽의 변형은 원본 안쪽의 변형이다 */
  | 'copy';

/** 식이 가리킬 수 있는 원본 하나다. */
interface AliasSource {
  readonly key: ts.Node;
  readonly kind: AliasKind;
  /** `inside`일 때 원본이 몇 겹 안에 담겼는지다(`{ a: o }`는 1, `{ root: { a: o } }`는 2). 없으면 1이다. */
  readonly depth?: number;
}

/**
 * 원본을 한 겹 더 담은 관계를 만든다. 이미 담긴 원본은 깊이가 하나 는다.
 *
 * @param source 원본
 * @returns 한 겹 더 담은 원본
 */
function wrapped(source: AliasSource): AliasSource {
  return { key: source.key, kind: 'inside', depth: source.kind === 'inside' ? (source.depth ?? 1) + 1 : 1 };
}

/**
 * 구조 분해로 한 겹 벗긴 관계를 만든다. 한 겹 안에 담긴 원본은 원본 자신이고, 더 깊이 담긴 원본은 한 겹 덜 담긴 것이며,
 * 그 밖에는 원본의 일부다.
 *
 * @param source 원본
 * @returns 한 겹 벗긴 원본
 */
function unwrapped(source: AliasSource): AliasSource {
  if (source.kind !== 'inside') return { key: source.key, kind: 'part' };
  const depth = source.depth ?? 1;
  return depth <= 1 ? { key: source.key, kind: 'same' } : { key: source.key, kind: 'inside', depth: depth - 1 };
}

/**
 * 펼침(`[...x]`, `{ ...x }`, `f(...x)`)으로 옮겨 담은 관계를 만든다. 펼침은 겹을 더하지 않는다: `x`가 담은 원본은 새 컨테이너에도
 * 같은 깊이로 담기고(`[...[o]]`의 `o`는 한 겹 안이다), `x` 자신은 얕게 복사된다. 예전에는 배열 펼침을 한 겹 더 담은 것으로 세어
 * `update([...[opts]])`의 구조 분해가 `opts`에 닿지 못했다(재검토 3차 H2).
 *
 * @param source 펼친 식의 원본
 * @returns 새 컨테이너에서 본 원본
 */
function spliced(source: AliasSource): AliasSource {
  return source.kind === 'same' ? { key: source.key, kind: 'copy' } : source;
}

/** 객체 하나의 변형 상태다. */
interface Mutation {
  /** 바뀌는 자기 속성 이름. `null`이면 어느 속성이든 바뀔 수 있다. */
  names: Set<string> | null;
  /** 안쪽 객체가 바뀌는지 */
  deep: boolean;
}

/** 수신자 객체를 바꾸는 배열 메서드 이름이다. */
const ARRAY_MUTATORS: ReadonlySet<string> = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'copyWithin']);

/** 첫 인자 객체를 바꾸는 `Object`·`Reflect` 정적 메서드 이름이다. */
const OBJECT_MUTATORS: ReadonlySet<string> = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'set', 'deleteProperty']);

/**
 * 쓰기·변형 색인을 만든다. 실제 수집은 첫 질의 때 한 번 한다(색인을 쓰지 않는 실행은 비용을 내지 않는다).
 *
 * @param checker TypeChecker
 * @param sourceFiles 쓰기를 모을 프로젝트 소스(의존성 선언 파일은 넣지 않는다)
 * @returns 색인
 */
export function createWriteIndex(checker: ts.TypeChecker, sourceFiles: () => Iterable<ts.SourceFile>): WriteIndex {
  let collected: CollectedWrites | undefined;
  const state = (): CollectedWrites => (collected ??= new WriteCollector(checker).collect(sourceFiles()));
  const keyOf = (symbol: ts.Symbol): ts.Node | undefined => symbolKey(checker, symbol);
  const writes = (symbol: ts.Symbol): SymbolWrites | undefined => {
    const key = keyOf(symbol);
    return key === undefined ? undefined : state().writes.get(key);
  };
  const mutation = (symbol: ts.Symbol): Mutation | undefined => {
    const key = keyOf(symbol);
    return key === undefined ? undefined : state().mutations.get(key);
  };
  const order = createModuleOrder(checker);
  return {
    writes,
    isReassigned: (symbol) => writes(symbol) !== undefined || isRedeclared(checker, symbol),
    soleAssignment: (symbol, read) => soleAssignmentOf(checker, symbol, writes(symbol), read, order),
    initializerReaches: (declaration, read) => initializerReaches(declaration, read, order),
    isMutated: (symbol, property) => {
      const found = mutation(symbol);
      if (found === undefined) return false;
      if (found.names === null) return true;
      return property === undefined ? found.names.size > 0 : found.names.has(property);
    },
    isDeeplyMutated: (symbol) => mutation(symbol)?.deep === true,
    memberWrites: (owner, name) => memberCount(state().members, owner, name),
    memberWritesAt: (access) => {
      const { root, isThis, name, depth } = rootAccess(access);
      if (depth !== 1 || name === undefined) return 0;
      const owner = isThis ? thisContainer(access) : root === undefined ? undefined : identifierKey(checker, root);
      return owner === undefined ? 0 : memberCount(state().members, owner, name);
    },
  };
}

/** 수집 결과다. 키는 심볼의 선언 노드다(지역 심볼과 내보내기 심볼이 같은 선언을 가리킨다). */
interface CollectedWrites {
  readonly writes: ReadonlyMap<ts.Node, SymbolWrites>;
  readonly mutations: ReadonlyMap<ts.Node, Mutation>;
  /** 멤버 소유자 → 속성 이름(모르면 `*`) → 직접 쓰기 횟수 */
  readonly members: ReadonlyMap<ts.Node, ReadonlyMap<string, number>>;
}

/**
 * 멤버 하나의 직접 쓰기 횟수를 읽는다.
 *
 * @param members 멤버 쓰기 표
 * @param owner 소유자
 * @param name 속성 이름
 * @returns 횟수
 */
function memberCount(members: CollectedWrites['members'], owner: ts.Node, name: string): number {
  const counts = members.get(owner);
  return counts === undefined ? 0 : (counts.get(name) ?? 0) + (counts.get('*') ?? 0);
}

/**
 * 식별자가 가리키는 선언을 색인 키로 얻는다.
 *
 * @param checker TypeChecker
 * @param identifier 식별자
 * @returns 선언 키 또는 undefined
 */
function identifierKey(checker: ts.TypeChecker, identifier: ts.Identifier): ts.Node | undefined {
  let symbol: ts.Symbol | undefined;
  try {
    symbol = checker.getSymbolAtLocation(identifier);
  } catch {
    // 구문 오류가 있는 파일에서 checker가 던지면 모르는 것으로 둔다.
    return undefined;
  }
  return symbol === undefined ? undefined : symbolKey(checker, symbol);
}

/**
 * import 별칭을 원래 심볼까지 따라간다. 풀 수 없으면 그대로다.
 *
 * @param checker TypeChecker
 * @param symbol 심볼
 * @returns 풀린 심볼
 */
function resolvedSymbol(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Symbol {
  if ((symbol.flags & ts.SymbolFlags.Alias) === 0) return symbol;
  try {
    const target = checker.getAliasedSymbol(symbol);
    return target.declarations !== undefined && target.declarations.length > 0 ? target : symbol;
  } catch {
    // 모듈을 찾지 못한 import는 별칭 선언 자체를 키로 쓴다.
    return symbol;
  }
}

/**
 * 심볼을 색인 키(선언 노드)로 바꾼다. import 별칭은 원래 선언까지 따라간다.
 *
 * @param checker TypeChecker
 * @param symbol 심볼
 * @returns 선언 노드 또는 undefined
 */
function symbolKey(checker: ts.TypeChecker, symbol: ts.Symbol): ts.Node | undefined {
  const resolved = resolvedSymbol(checker, symbol);
  return resolved.valueDeclaration ?? resolved.declarations?.[0];
}

/**
 * 같은 이름으로 값이 두 번 이상 선언됐는지 본다(`var p = 'a'; var p = 'b'`, 함수 재선언). 첫 선언의 초기값은 마지막 값이 아니다.
 *
 * @param checker TypeChecker
 * @param symbol 심볼
 * @returns 재선언이면 true
 */
function isRedeclared(checker: ts.TypeChecker, symbol: ts.Symbol): boolean {
  const declarations = resolvedSymbol(checker, symbol).declarations ?? [];
  const valued = declarations.filter((declaration) => (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined)
    || (ts.isFunctionDeclaration(declaration) && declaration.body !== undefined));
  return valued.length > 1;
}

/**
 * 초기값 없는 변수의 유일한 문장 수준 대입을 찾는다.
 *
 * @param checker TypeChecker
 * @param symbol 심볼
 * @param writes 쓰기 기록
 * @param read 값을 읽는 자리(모르면 undefined)
 * @param order 모듈 평가 순서
 * @returns 우변 또는 undefined
 */
function soleAssignmentOf(checker: ts.TypeChecker, symbol: ts.Symbol, writes: SymbolWrites | undefined, read: ts.Node | undefined, order: ModuleOrder): ts.Expression | undefined {
  if (writes === undefined || writes.count !== 1 || !writes.plain || writes.assignments.length !== 1) return undefined;
  const declaration = symbolKey(checker, symbol);
  if (declaration === undefined || !ts.isVariableDeclaration(declaration) || declaration.initializer !== undefined) return undefined;
  const statement = declaration.parent.parent;
  const assignment = writes.assignments[0]!;
  if (!ts.isVariableStatement(statement) || !ts.isExpressionStatement(assignment.parent)) return undefined;
  if (assignment.parent.parent !== statement.parent) return undefined;
  if (read !== undefined && !dominatesRead(unconditionalHolder(statement), read)) return undefined;
  return read === undefined || runsBefore(assignment, read, order) ? assignment.right : undefined;
}

/**
 * `var` 선언의 초기값이 읽는 자리에서 이미 실행됐다고 볼 수 있는지 본다. `var`는 함수 전체에서 보이므로 조건 아래 블록의
 * 초기값(`if (flag) { var s = 'v2'; }`)이나 읽기보다 뒤에 있는 초기값은 읽는 값이 아닐 수 있다(그때 값은 `undefined`다).
 * `let`·`const`는 선언한 블록 안에서만 보이고 초기화 전에는 읽지 못하므로 언제나 닿는다. 예전에는 초기값이 있기만 하면 그 값으로
 * 확정해 `if (false) { var s = 'v2'; } app.get('/api/' + s, h)`가 `/api/v2`가 됐다(재검토 3차 H2).
 *
 * @param declaration 초기값이 있는 변수 선언
 * @param read 읽는 자리(모르면 undefined)
 * @param order 모듈 평가 순서
 * @returns 초기값을 거쳤다고 볼 수 있으면 true
 */
function initializerReaches(declaration: ts.VariableDeclaration, read: ts.Node | undefined, order: ModuleOrder): boolean {
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list) || (list.flags & ts.NodeFlags.BlockScoped) !== 0) return true;
  // `for (var i = 0; …)`의 초기값은 그 반복문에 닿으면 실행된다.
  const block = unconditionalHolder(list.parent);
  if (read === undefined) return ts.isSourceFile(block) || (ts.isBlock(block) && ts.isFunctionLike(block.parent));
  if (!dominatesRead(block, read)) return false;
  // 읽기가 안쪽 함수에 있어도 그 함수가 초기값보다 먼저 불릴 수 있다(`mount(app); { var part = 'old'; } function mount(a) { … part … }`).
  // 예전에는 다른 함수의 읽기면 초기값을 거쳤다고 보아, 실제 `undefined`인 값을 초기값으로 확정했다(재검토 5차 H2·H9).
  return runsBefore(declaration, read, order);
}

/**
 * 문장이 실행되면 반드시 함께 실행되는 가장 바깥의 문장 목록(블록·소스 파일·case 절)이나 문장을 찾는다. 그냥 블록
 * (`{ var r = app; }`), 조건이 정적으로 정해진 `if`의 실행되는 갈래(`if (true) { … }`, `if (false) … else { … }`), 밖으로
 * 빠져나가지 않는 레이블 문장은 앞 문장에 이어 조건 없이 실행되므로 건너 올라간다. 조건을 모르는 `if`·죽은 갈래·반복문·
 * `switch`·`try`·함수 본문에서 멈춘다. 예전에는 블록 안이기만 하면 조건 아래로 봐서 `{ var r = app; } r.get('/x', h)`의
 * 라우트와 `{ var schema = { row: actual }; }`의 Drizzle 스키마를 읽지 못했다(재검토 4차 H2·H9).
 *
 * @param statement 문장
 * @returns 그 문장을 조건 없이 실행하는 가장 바깥의 문장 목록 또는 감싼 문장
 */
export function unconditionalHolder(statement: ts.Node): ts.Node {
  let current = statement;
  for (;;) {
    const parent: ts.Node | undefined = current.parent;
    if (parent === undefined) return current;
    if (ts.isSourceFile(parent)) return parent;
    if (ts.isBlock(parent)) {
      const owner = parent.parent;
      if (ts.isBlock(owner) || ts.isSourceFile(owner) || ts.isCaseOrDefaultClause(owner) || ts.isModuleBlock(owner)) current = parent;
      else if (alwaysRunsChild(owner, parent)) current = owner;
      else return parent;
    } else if (alwaysRunsChild(parent, current)) current = parent;
    else return parent;
  }
}

/**
 * 감싼 문장이 실행되면 그 자식 문장도 반드시 실행되는지 본다: 조건이 정적으로 참인 `if`의 then, 거짓인 `if`의 else, 자기
 * 레이블로 빠져나가는 `break`가 없는 레이블 문장이다.
 *
 * @param owner 감싼 문장
 * @param child 자식 문장
 * @returns 반드시 실행되면 true
 */
function alwaysRunsChild(owner: ts.Node, child: ts.Node): boolean {
  if (ts.isIfStatement(owner)) {
    const truth = staticTruth(owner.expression);
    return truth !== undefined && (truth ? owner.thenStatement === child : owner.elseStatement === child);
  }
  return ts.isLabeledStatement(owner) && !breaksOut(owner.statement, owner.label.text);
}

/**
 * 조건식이 리터럴만으로 참·거짓이 정해지는지 본다(`true`, `false`, `0`, `''`, `null`, `!…`, 괄호). 이름(`undefined`,
 * `DEBUG`)은 가려지거나 바뀔 수 있어 정하지 않는다.
 *
 * @param expression 조건식
 * @returns 참·거짓, 정하지 못하면 undefined
 */
export function staticTruth(expression: ts.Expression): boolean | undefined {
  let node = expression;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return false;
  if (ts.isNumericLiteral(node)) return Number(node.text) !== 0;
  if (ts.isStringLiteralLike(node)) return node.text !== '';
  if (ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken) {
    const inner = staticTruth(node.operand);
    return inner === undefined ? undefined : !inner;
  }
  return undefined;
}

/**
 * 문장 안(안쪽 함수 제외)에 주어진 레이블로 빠져나가는 `break`·`continue`가 있는지 본다.
 *
 * @param statement 레이블이 붙은 문장
 * @param label 레이블 이름
 * @returns 있으면 true
 */
function breaksOut(statement: ts.Node, label: string): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || ts.isFunctionLike(node)) return;
    if ((ts.isBreakStatement(node) || ts.isContinueStatement(node)) && node.label?.text === label) found = true;
    else ts.forEachChild(node, visit);
  };
  visit(statement);
  return found;
}

/**
 * 선언과 대입이 놓인 문장 목록이 읽는 자리를 품는지 본다. `var`는 블록 밖에서도 읽을 수 있어서, `if (flag) { var s; s = 'v2'; }`
 * 뒤의 읽기는 그 대입을 거쳤다고 볼 수 없다(예전에는 같은 함수 안에서 대입이 앞에 있기만 하면 그 값으로 확정했다 — 재검토 2차
 * H2). 다른 파일의 읽기는 대입이 모듈 최상위 문장일 때만 거친다.
 *
 * @param block 선언과 대입의 부모(블록·소스 파일·case 절)
 * @param read 읽는 자리
 * @returns 읽기가 그 문장 목록 안이면 true
 */
function dominatesRead(block: ts.Node, read: ts.Node): boolean {
  if (ts.isSourceFile(block)) return true;
  if (read.getSourceFile() !== block.getSourceFile()) return false;
  // 함수 본문은 그 함수 안의 모든 읽기를 품는다. 그 밖의 블록은 조건·반복·try 아래일 수 있으므로 읽기가 블록 안에 있어야 한다.
  for (let current: ts.Node | undefined = read; current !== undefined; current = current.parent) if (current === block) return true;
  return false;
}

/**
 * 문장 수준 대입이 읽는 자리보다 먼저 실행된다고 볼 수 있는지 본다.
 *
 * - 다른 파일에서 읽으면 그 모듈의 최상위 문장이 끝난 뒤라고 본다. 다만 그 모듈이 대입보다 먼저 불러오는 모듈이 순환 import로
 *   되돌아오면({@link ModuleOrder.reentersBefore}) 그쪽은 대입 전의 값을 읽을 수 있다.
 * - 같은 함수(또는 모듈 최상위) 안이면 대입이 읽기보다 앞에 있어야 한다.
 * - 읽기가 안쪽 함수에 있으면 그 함수가 대입이 끝나기 전에 불릴 수 없어야 한다({@link mayRunBefore}):
 *   `f(); s = 'v2'; function f() { use(s); }`의 `f`는 대입보다 먼저 불린다.
 *
 * @param assignment 대입 식
 * @param read 읽는 자리
 * @param order 모듈 평가 순서
 * @returns 먼저 실행되면 true
 */
function runsBefore(assignment: ts.Node, read: ts.Node, order: ModuleOrder): boolean {
  if (read.getSourceFile() !== assignment.getSourceFile()) return !order.reentersBefore(assignment.getSourceFile(), assignment.end);
  const home = functionContainer(assignment);
  let outermost: ts.Node | undefined;
  for (let container = functionContainer(read); container !== home; container = functionContainer(container)) {
    if (ts.isSourceFile(container)) return false;
    outermost = container;
  }
  if (outermost === undefined) return read.pos >= assignment.end;
  let known = earlyRuns.get(outermost);
  if (known === undefined) earlyRuns.set(outermost, known = new Map());
  let early = known.get(assignment.end);
  if (early === undefined) known.set(assignment.end, early = mayRunBefore(home, outermost, assignment.end, new Set(), order));
  return !early;
}

/** 함수 → (대입이 끝나는 위치 → 그 전에 불릴 수 있는지) 기억이다. 같은 함수 안의 읽기마다 파일을 다시 걷지 않는다. */
const earlyRuns = new WeakMap<ts.Node, Map<number, boolean>>();

/**
 * 함수가 주어진 위치의 문장이 끝나기 전에 불릴 수 있는지 본다.
 *
 * - 함수 식·화살표 함수·메서드는 값이 만들어진 뒤에만 불리므로, 그 위치보다 뒤에서 만들어지면 불릴 수 없다.
 * - 이름으로만 닿는 함수({@link holderName}: 함수 선언, 변수에 담은 함수 식·객체·클래스의 메서드)는 그 이름을 쓰는 곳으로
 *   따진다: 그 위치보다 앞에서 (함수 밖에서) 이름을 쓰거나, 그 위치 전에 불릴 수 있는 다른 함수가 이름을 쓰면 불릴 수 있다
 *   (`setup(); var s = 'v'; function setup() { f(); } function f() { use(s); }`). 함수 선언은 끌어올려지므로 자리와 상관없다.
 *   `const mount = (a) => use(s); var s = 'v'; mount(app);`처럼 앞에서 만들고 뒤에서만 부르는 함수는 불릴 수 없다.
 * - 이름 없이 넘긴 함수(콜백 인자, 즉시 실행)는 그 위치보다 앞에서 만들어졌으면 불릴 수 있다고 본다.
 * - 클래스의 멤버는 그 클래스의 `static {}` 블록이나 정적 필드 초기값이 클래스를 정의하는 자리에서 부를 수 있다
 *   ({@link runsAtClassDefinition}): `class C { static { this.mount(); } static mount() { use(s); } } s = 'v'`.
 * - 내보낸 이름으로 닿는 함수·클래스는 다른 모듈도 부를 수 있다. 이 모듈이 그 위치보다 먼저 불러오는 모듈이 순환 import로
 *   되돌아오면 그 모듈의 본문이 이 함수를 먼저 부른다: `import './setup.js'; var s; export function mount() { use(s); } s = 'v';`
 *   에서 `setup.js`가 `mount()`를 부를 때 `s`는 아직 `undefined`다. 예전에는 같은 파일 안에서 이름을 쓰는 자리만 보아 이 값을
 *   `'v'`로 확정했다(재검토 6차 H2·H6).
 *
 * @param home 대입이 놓인 함수 또는 소스 파일
 * @param fn 따질 함수(home 바로 아래의 함수)
 * @param end 대입이 끝나는 위치
 * @param seen 이미 따진 함수(순환 방지)
 * @param order 모듈 평가 순서
 * @returns 불릴 수 있으면 true
 */
function mayRunBefore(home: ts.Node, fn: ts.Node, end: number, seen: Set<ts.Node>, order: ModuleOrder): boolean {
  if (!ts.isFunctionDeclaration(fn) && fn.pos >= end) return false;
  if (runsAtClassDefinition(fn)) return true;
  const holder = holderName(fn);
  if (holder === undefined) return true;
  if (ts.isSourceFile(home) && isExportedName(holder, home) && order.reentersBefore(home, end)) return true;
  if (seen.has(fn)) return false;
  seen.add(fn);
  const name = holder.text;
  let found = false;
  const visit = (node: ts.Node, owner: ts.Node | undefined): void => {
    if (found) return;
    if (ts.isIdentifier(node) && node.text === name && node !== holder) {
      // 함수 밖(대입과 같은 층)에서 쓰면 위치로, 다른 함수 안에서 쓰면 그 함수가 먼저 불릴 수 있는지로 따진다.
      found = owner === undefined ? node.pos < end : owner === fn ? false : mayRunBefore(home, owner, end, seen, order);
      return;
    }
    const inner = owner === undefined && node !== home && ts.isFunctionLike(node) ? node : owner;
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(home, undefined);
  return found;
}

/**
 * 함수가 클래스의 멤버이고 그 클래스가 정의되는 자리에서 불릴 수 있는지 본다. `static {}` 블록과 정적 필드의 초기값은 클래스
 * 본문을 위에서 아래로 평가하는 동안 실행되고, 그 안의 `this`·클래스 이름으로 어느 멤버든 부를 수 있다(`this.mount()`,
 * `new this().run()`). 그런 코드가 있는 클래스의 멤버는 클래스 정의와 함께 실행될 수 있다고 본다.
 *
 * @param fn 함수
 * @returns 클래스 정의 때 불릴 수 있으면 true
 */
function runsAtClassDefinition(fn: ts.Node): boolean {
  const owner = ts.isClassLike(fn.parent) ? fn.parent
    : ts.isPropertyDeclaration(fn.parent) && ts.isClassLike(fn.parent.parent) ? fn.parent.parent : undefined;
  if (owner === undefined) return false;
  const name = owner.name?.text;
  return owner.members.some((member) => {
    const eager = eagerClassCode(member);
    return eager !== undefined && eager !== fn && refersToClass(eager, name);
  });
}

/**
 * 클래스 정적 필드의 초기값이 읽는 자리에서 이미 실행됐다고 볼 수 있는지 본다. 클래스 본문의 `static {}` 블록과 정적 필드
 * 초기값은 적힌 순서대로 실행된다: `class C { static { this.mount(); } static part = 'old'; static mount() { use(this.part); } }`의
 * `mount()`는 `part`가 아직 `undefined`일 때 불린다. 필드보다 앞에 클래스의 멤버를 부를 수 있는 코드(`this`·클래스 이름을 쓰는
 * `static {}` 블록이나 정적 필드 초기값)가 있으면 함수 안의 읽기는 초기값을 거쳤는지 모른다. 그런 코드 안에서 직접 읽는
 * 것(필드보다 앞자리)도 그렇다. 인스턴스 필드와, 앞에 그런 코드가 없는 정적 필드는 언제나 닿는다.
 *
 * @param declaration 초기값이 있는 클래스 필드
 * @param read 읽는 자리(모르면 undefined: 순서를 따지지 않는다)
 * @returns 초기값을 거쳤다고 볼 수 있으면 true
 */
export function staticInitializerReaches(declaration: ts.PropertyDeclaration, read: ts.Node | undefined): boolean {
  const owner = declaration.parent;
  if (read === undefined || !ts.isClassLike(owner) || !isStaticMember(declaration)) return true;
  const inFunction = !ts.isSourceFile(functionContainer(read));
  if (!inFunction) return !(read.pos >= owner.pos && read.end <= owner.end && read.pos < declaration.pos);
  const name = owner.name?.text;
  return !owner.members.slice(0, owner.members.indexOf(declaration)).some((member) => {
    const eager = eagerClassCode(member);
    return eager !== undefined && refersToClass(eager, name);
  });
}

/**
 * 클래스 멤버가 클래스를 정의하는 자리에서 실행하는 코드다: `static {}` 블록의 본문과 정적 필드의 초기값이다.
 *
 * @param member 클래스 멤버
 * @returns 실행되는 노드, 없으면 undefined
 */
function eagerClassCode(member: ts.ClassElement): ts.Node | undefined {
  if (ts.isClassStaticBlockDeclaration(member)) return member.body;
  return ts.isPropertyDeclaration(member) && isStaticMember(member) ? member.initializer : undefined;
}

/**
 * 클래스 멤버에 `static` 수식어가 있는지 본다.
 *
 * @param member 멤버
 * @returns 정적 멤버면 true
 */
function isStaticMember(member: ts.ClassElement): boolean {
  return ts.canHaveModifiers(member) && (ts.getModifiers(member) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);
}

/**
 * 노드 안에 `this`나 주어진 클래스 이름이 쓰이는지 본다(그 값으로 클래스의 멤버를 부를 수 있다).
 *
 * @param node 살필 노드
 * @param name 클래스 이름(없으면 `this`만 본다)
 * @returns 쓰이면 true
 */
function refersToClass(node: ts.Node, name: string | undefined): boolean {
  if (node.kind === ts.SyntaxKind.ThisKeyword || (name !== undefined && ts.isIdentifier(node) && node.text === name)) return true;
  return ts.forEachChild(node, (child) => refersToClass(child, name)) === true;
}

/**
 * 이름이 모듈 밖에서 보이는지 본다: 선언에 `export`가 붙었거나(`export function f`, `export class C`, `export const f = …`)
 * `export { f }`로 내보낸 이름이다. 이런 내보내기는 모듈 본문이 실행되기 전에 묶이므로 자리와 상관없다. 값을 내보내는
 * `export default f`·`module.exports = f`는 그 문장이 실행돼야 보이므로, 이름을 쓰는 자리로 따지는 쪽이 맡는다.
 *
 * @param name 선언의 이름
 * @param file 소스 파일
 * @returns 내보낸 이름이면 true
 */
function isExportedName(name: ts.Identifier, file: ts.SourceFile): boolean {
  const declaration = name.parent;
  const holder = ts.isVariableDeclaration(declaration) ? declaration.parent.parent : declaration;
  if (ts.canHaveModifiers(holder) && (ts.getModifiers(holder) ?? []).some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) return true;
  return file.statements.some((statement) => ts.isExportDeclaration(statement) && statement.moduleSpecifier === undefined
    && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)
    && statement.exportClause.elements.some((element) => (element.propertyName ?? element.name).text === name.text));
}

/** 모듈 평가 순서에 대한 질의다. */
interface ModuleOrder {
  /**
   * 파일이 주어진 위치보다 먼저 불러오는 모듈 가운데 이 파일을 (다른 모듈을 거쳐서라도) 다시 불러오는 것이 있는지 본다. 그런
   * 모듈은 이 파일의 본문이 그 위치에 이르기 전에 실행되어, 이 파일이 내보낸 함수를 부르거나 `var`를 읽을 수 있다.
   *
   * @param file 소스 파일
   * @param end 위치(정적 import는 자리와 상관없이 본문보다 먼저다. `require()`·`import()`는 이 위치보다 앞에 있는 것만 본다)
   */
  reentersBefore(file: ts.SourceFile, end: number): boolean;
}

/** 파일이 불러오는 모듈 하나다. */
interface ModuleLoad {
  /** 가리키는 프로젝트 소스. 패키지·선언 파일이면 `'external'`, 풀지 못한 상대 경로면 `'unknown'`이다. */
  readonly module: ts.SourceFile | 'external' | 'unknown';
  /** 정적 import·export처럼 본문보다 먼저 평가되는지다. */
  readonly hoisted: boolean;
  /** 불러오는 자리다. */
  readonly pos: number;
}

/**
 * 모듈 평가 순서 질의를 만든다. 지정자는 checker로 풀고, 파일마다 한 번만 훑는다.
 *
 * @param checker TypeChecker
 * @returns 질의
 */
function createModuleOrder(checker: ts.TypeChecker): ModuleOrder {
  const loads = new Map<ts.SourceFile, readonly ModuleLoad[]>();
  const loadsOf = (file: ts.SourceFile): readonly ModuleLoad[] => {
    let found = loads.get(file);
    if (found === undefined) loads.set(file, found = moduleLoads(checker, file));
    return found;
  };
  /** 모듈에서 import를 따라 대상 파일에 닿는지 본다. 풀지 못한 상대 경로를 만나면 닿는다고 본다. */
  const reaches = (from: ts.SourceFile, target: ts.SourceFile): boolean => {
    const seen = new Set<ts.SourceFile>([from]);
    const queue = [from];
    while (queue.length > 0) {
      for (const load of loadsOf(queue.pop()!)) {
        if (load.module === 'unknown' || load.module === target) return true;
        if (load.module === 'external' || seen.has(load.module)) continue;
        seen.add(load.module);
        queue.push(load.module);
      }
    }
    return false;
  };
  const memo = new Map<ts.SourceFile, Map<number, boolean>>();
  return {
    reentersBefore: (file, end) => {
      let known = memo.get(file);
      if (known === undefined) memo.set(file, known = new Map());
      let reenters = known.get(end);
      if (reenters === undefined) {
        reenters = loadsOf(file).some((load) => (load.hoisted || load.pos < end) && load.module !== 'external' && (load.module === 'unknown' || reaches(load.module, file)));
        known.set(end, reenters);
      }
      return reenters;
    },
  };
}

/**
 * 파일이 불러오는 모듈을 모은다: 정적 `import`·`export … from`(타입 전용 제외), `import x = require()`, 그리고 파일 어디든 있는
 * `require('…')`·`import('…')` 호출이다.
 *
 * @param checker TypeChecker
 * @param file 소스 파일
 * @returns 불러오는 모듈 목록
 */
function moduleLoads(checker: ts.TypeChecker, file: ts.SourceFile): ModuleLoad[] {
  const found: ModuleLoad[] = [];
  const add = (specifier: ts.Expression | undefined, hoisted: boolean, pos: number): void => {
    if (specifier !== undefined && ts.isStringLiteralLike(specifier)) found.push({ module: loadedModule(checker, specifier), hoisted, pos });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (node.importClause?.isTypeOnly !== true) add(node.moduleSpecifier, true, node.pos);
      return;
    }
    if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly) add(node.moduleSpecifier, true, node.pos);
      return;
    }
    if (ts.isImportEqualsDeclaration(node)) {
      if (!node.isTypeOnly && ts.isExternalModuleReference(node.moduleReference)) add(node.moduleReference.expression, true, node.pos);
      return;
    }
    if (ts.isCallExpression(node) && node.arguments.length >= 1) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === 'require')) add(node.arguments[0], false, node.pos);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** 코드가 아니라서 다른 모듈을 불러올 수 없는 파일의 확장자다(풀지 못해도 되돌아올 수 없다). */
const INERT_EXTENSION = /\.(?:json|node|wasm|css|scss|sass|less|svg|png|jpe?g|gif|txt|html|md|ya?ml|graphql|gql|sql)$/iu;

/**
 * 모듈 지정자가 가리키는 프로젝트 소스를 찾는다.
 *
 * @param checker TypeChecker
 * @param specifier 지정자
 * @returns 프로젝트 소스, 패키지·선언 파일·코드가 아닌 파일이면 `'external'`, 풀지 못한 상대 경로면 `'unknown'`
 */
function loadedModule(checker: ts.TypeChecker, specifier: ts.StringLiteralLike): ts.SourceFile | 'external' | 'unknown' {
  let declaration: ts.Declaration | undefined;
  try {
    declaration = checker.getSymbolAtLocation(specifier)?.valueDeclaration;
  } catch {
    // 구문 오류가 있는 파일에서 checker가 던지면 풀지 못한 것으로 둔다.
    declaration = undefined;
  }
  if (declaration !== undefined && ts.isSourceFile(declaration)) {
    return declaration.isDeclarationFile || /[\\/]node_modules[\\/]/u.test(declaration.fileName) ? 'external' : declaration;
  }
  // 패키지 이름(`express`, `@nestjs/common`, `node:fs`)은 프로젝트 파일을 되불러오지 않는다. 풀지 못한 상대 경로만 모른다.
  if (!specifier.text.startsWith('.') || INERT_EXTENSION.test(specifier.text)) return 'external';
  return 'unknown';
}

/**
 * 함수에 닿는 유일한 이름을 찾는다: 함수 선언의 이름, 함수 식·화살표 함수를 담은 변수의 이름, 메서드를 가진 객체 리터럴·클래스
 * 식을 담은 변수나 클래스 선언의 이름이다. 그 이름을 쓰지 않고는 함수를 부를 수 없다. 인자로 바로 넘긴 함수나 즉시 실행 함수처럼
 * 이름을 거치지 않고 닿는 함수는 undefined다.
 *
 * @param fn 함수
 * @returns 이름 식별자 또는 undefined
 */
function holderName(fn: ts.Node): ts.Identifier | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name;
  // 메서드·접근자·생성자는 그것을 가진 객체 리터럴·클래스가 값이다.
  let value: ts.Node = ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) ? fn : fn.parent;
  for (;;) {
    if (ts.isClassDeclaration(value)) return value.name;
    const parent: ts.Node = value.parent;
    if (ts.isParenthesizedExpression(parent) || ts.isAsExpression(parent) || ts.isSatisfiesExpression(parent)) value = parent;
    else if ((ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent)) && parent.initializer === value) value = parent.parent;
    else return ts.isVariableDeclaration(parent) && parent.initializer === value && ts.isIdentifier(parent.name) ? parent.name : undefined;
  }
}

/**
 * 노드를 감싼 가장 가까운 함수(없으면 소스 파일)다.
 *
 * @param node 노드
 * @returns 함수 또는 소스 파일
 */
function functionContainer(node: ts.Node): ts.Node {
  let current = node.parent;
  while (current !== undefined && !ts.isFunctionLike(current) && !ts.isSourceFile(current)) current = current.parent;
  return current ?? node.getSourceFile();
}

/** 소스를 걸으며 쓰기·변형·별칭을 모으는 수집기다. */
class WriteCollector {
  private readonly checker: ts.TypeChecker;
  private readonly writes = new Map<ts.Node, { count: number; assignments: ts.BinaryExpression[]; plain: boolean }>();
  private readonly mutations = new Map<ts.Node, Mutation>();
  /** 별칭 키 → 원본 목록 */
  private readonly aliases = new Map<ts.Node, AliasSource[]>();
  private readonly members = new Map<ts.Node, Map<string, number>>();

  /**
   * @param checker TypeChecker
   */
  constructor(checker: ts.TypeChecker) {
    this.checker = checker;
  }

  /**
   * 소스 전체를 모으고 별칭을 따라 변형을 전파한다.
   *
   * @param sourceFiles 소스 목록
   * @returns 수집 결과
   */
  collect(sourceFiles: Iterable<ts.SourceFile>): CollectedWrites {
    for (const sourceFile of sourceFiles) this.visit(sourceFile);
    this.propagate();
    return { writes: this.writes, mutations: this.mutations, members: this.members };
  }

  /**
   * 노드 하나를 보고 자식으로 내려간다.
   *
   * @param node 노드
   */
  private visit(node: ts.Node): void {
    if (ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)) {
      this.target(node.left, node.operatorToken.kind === ts.SyntaxKind.EqualsToken ? node : undefined);
    } else if ((ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) && isUpdateOperator(node.operator)) {
      this.target(node.operand, undefined);
    } else if (ts.isForInStatement(node) || ts.isForOfStatement(node)) {
      // `for (var p of …)`는 바깥의 `var p`를 다시 선언해 돌 때마다 쓴다. 선언 목록의 이름도 쓰기 대상이다.
      if (ts.isVariableDeclarationList(node.initializer)) for (const declaration of node.initializer.declarations) this.declared(declaration.name);
      else this.target(node.initializer, undefined);
    } else if (ts.isDeleteExpression(node)) {
      this.mutateAccess(node.expression);
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      this.bind(node.name, this.sources(node.initializer, 0));
    } else if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      this.call(node);
    }
    ts.forEachChild(node, (child) => this.visit(child));
  }

  /**
   * 쓰기 대상 식 하나를 기록한다.
   *
   * @param expression 대입 대상(식별자·속성 접근·구조 분해 패턴)
   * @param assignment 단순 `=` 대입이면 그 식
   */
  private target(expression: ts.Expression, assignment: ts.BinaryExpression | undefined): void {
    const node = skipOuter(expression);
    if (ts.isIdentifier(node)) {
      const key = this.keyAt(node);
      if (key === undefined) return;
      this.write(key, assignment);
      if (assignment !== undefined) this.alias(key, this.sources(assignment.right, 0));
      return;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      this.mutateAccess(node);
      const { root, isThis, name, depth } = rootAccess(node);
      const key = root === undefined ? undefined : this.keyAt(root);
      const owner = isThis ? thisContainer(node) : key;
      if (depth === 1 && owner !== undefined) this.memberWrite(owner, name);
      if (key !== undefined && assignment !== undefined) this.alias(key, this.sources(assignment.right, 0).map(wrapped));
      return;
    }
    if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (ts.isPropertyAssignment(property)) this.target(defaultedTarget(property.initializer), undefined);
        else if (ts.isSpreadAssignment(property)) this.target(property.expression, undefined);
        else if (ts.isShorthandPropertyAssignment(property)) {
          const key = this.symbolKeyOf(this.checker.getShorthandAssignmentValueSymbol(property));
          if (key !== undefined) this.write(key, undefined);
        }
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) {
        if (ts.isOmittedExpression(element)) continue;
        this.target(ts.isSpreadElement(element) ? element.expression : defaultedTarget(element), undefined);
      }
    }
  }

  /**
   * 반복문이 선언한 이름(구조 분해 포함)을 쓰기로 센다.
   *
   * @param name 선언 이름
   */
  private declared(name: ts.BindingName): void {
    if (ts.isIdentifier(name)) {
      const key = this.keyAt(name);
      if (key !== undefined) this.write(key, undefined);
      return;
    }
    for (const element of name.elements) if (!ts.isOmittedExpression(element)) this.declared(element.name);
  }

  /**
   * 바인딩 쓰기 하나를 센다.
   *
   * @param key 선언 키
   * @param assignment 단순 대입이면 그 식
   */
  private write(key: ts.Node, assignment: ts.BinaryExpression | undefined): void {
    let record = this.writes.get(key);
    if (record === undefined) {
      record = { count: 0, assignments: [], plain: true };
      this.writes.set(key, record);
    }
    record.count += 1;
    if (assignment === undefined) record.plain = false;
    else record.assignments.push(assignment);
  }

  /**
   * 멤버에 대한 직접 쓰기 하나를 센다.
   *
   * @param owner 소유자(뿌리 바인딩의 선언 또는 `this`의 클래스·함수)
   * @param name 속성 이름(계산된 키면 undefined)
   */
  private memberWrite(owner: ts.Node, name: string | undefined): void {
    let counts = this.members.get(owner);
    if (counts === undefined) {
      counts = new Map();
      this.members.set(owner, counts);
    }
    const key = name ?? '*';
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  /**
   * 속성 접근에 대한 쓰기를 뿌리 객체의 변형으로 기록한다(`o.p = 1` → `o`의 `p`, `o.a.b = 1` → `o`의 안쪽).
   *
   * @param expression 속성 접근 식
   */
  private mutateAccess(expression: ts.Expression): void {
    const node = skipOuter(expression);
    if (!ts.isPropertyAccessExpression(node) && !ts.isElementAccessExpression(node)) return;
    const { root, name, depth } = rootAccess(node);
    const key = root === undefined ? undefined : this.keyAt(root);
    if (key === undefined) return;
    if (depth > 1) this.mutation(key).deep = true;
    else this.addName(key, name);
  }

  /**
   * 자기 속성 하나(모르면 전부)가 바뀐다고 기록한다.
   *
   * @param key 선언 키
   * @param name 속성 이름. undefined면 어느 속성이든.
   */
  private addName(key: ts.Node, name: string | undefined): void {
    const mutation = this.mutation(key);
    if (name === undefined) mutation.names = null;
    else mutation.names?.add(name);
  }

  /**
   * 키의 변형 상태를 얻는다(없으면 만든다).
   *
   * @param key 선언 키
   * @returns 변형 상태
   */
  private mutation(key: ts.Node): Mutation {
    let mutation = this.mutations.get(key);
    if (mutation === undefined) {
      mutation = { names: new Set(), deep: false };
      this.mutations.set(key, mutation);
    }
    return mutation;
  }

  /**
   * 호출 하나를 본다: 객체를 바꾸는 내장 호출과, 프로젝트 함수의 매개변수 ← 인자 별칭.
   *
   * @param node 호출·new 식
   */
  private call(node: ts.CallExpression | ts.NewExpression): void {
    const callee = skipOuter(node.expression);
    const arguments_ = node.arguments ?? [];
    if (ts.isPropertyAccessExpression(callee)) {
      const receiver = skipOuter(callee.expression);
      if (ts.isIdentifier(receiver) && (receiver.text === 'Object' || receiver.text === 'Reflect') && OBJECT_MUTATORS.has(callee.name.text) && arguments_[0] !== undefined) {
        this.mutateWhole(arguments_[0]);
      } else if (ARRAY_MUTATORS.has(callee.name.text)) {
        this.mutateWhole(callee.expression);
      }
    }
    if (arguments_.length === 0) return;
    const parameters = this.parametersOf(callee);
    if (parameters === undefined) return;
    for (const [index, argument] of arguments_.entries()) {
      const parameter = parameters[index];
      if (parameter === undefined) break;
      if (ts.isSpreadElement(argument)) {
        this.spreadArguments(parameters.slice(index), arguments_.slice(index));
        break;
      }
      const sources = this.sources(argument, 0);
      if (parameter.dotDotDotToken !== undefined) {
        this.restArguments(parameter, arguments_.slice(index));
        break;
      }
      this.bind(parameter.name, sources);
    }
  }

  /**
   * 나머지 매개변수(`...items`)는 남은 인자를 담은 배열이다.
   *
   * @param parameter 나머지 매개변수
   * @param rest 남은 인자
   */
  private restArguments(parameter: ts.ParameterDeclaration, rest: readonly ts.Expression[]): void {
    const inside = rest.flatMap((argument) => (ts.isSpreadElement(argument) ? this.sources(argument.expression, 0).map(spliced) : this.sources(argument, 0).map(wrapped)));
    this.bind(parameter.name, inside);
  }

  /**
   * 펼친 인자(`f(...list)`)부터는 어느 원소가 어느 매개변수로 가는지 세지 않는다. 남은 인자의 원소가 남은 매개변수 어디로든
   * 갈 수 있다고 본다. 예전에는 펼친 인자에서 멈춰 `update(...[opts])`의 변형을 놓쳤다.
   *
   * @param parameters 남은 매개변수
   * @param rest 펼친 인자부터 남은 인자
   */
  private spreadArguments(parameters: readonly ts.ParameterDeclaration[], rest: readonly ts.Expression[]): void {
    const elements = rest.flatMap((argument) => (ts.isSpreadElement(argument) ? this.sources(argument.expression, 0).map(unwrapped) : this.sources(argument, 0)));
    for (const parameter of parameters) {
      if (parameter.dotDotDotToken === undefined) this.bind(parameter.name, elements);
      else this.restArguments(parameter, rest);
    }
  }

  /**
   * 식 전체가 가리키는 객체의 자기 속성이 바뀐다고 기록한다(`Object.assign(o, …)`, `list.push(…)`).
   *
   * @param expression 객체 식
   */
  private mutateWhole(expression: ts.Expression): void {
    const node = skipOuter(expression);
    if (ts.isIdentifier(node)) {
      const key = this.keyAt(node);
      if (key !== undefined) this.addName(key, undefined);
      return;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const root = rootAccess(node).root;
      const key = root === undefined ? undefined : this.keyAt(root);
      if (key !== undefined) this.mutation(key).deep = true;
    }
  }

  /**
   * 호출 대상이 본문 있는 프로젝트 함수면 그 매개변수 목록을 얻는다(`this` 의사 매개변수는 뺀다).
   *
   * @param callee 호출 대상 식
   * @returns 매개변수 목록 또는 undefined
   */
  private parametersOf(callee: ts.Expression): readonly ts.ParameterDeclaration[] | undefined {
    const fn = this.calleeFunction(callee);
    if (fn === undefined || fn.getSourceFile().isDeclarationFile) return undefined;
    return fn.parameters.filter((parameter) => !isThisParameter(parameter));
  }

  /**
   * 호출 대상 식이 가리키는 함수를 이름 해석만으로 찾는다: 함수·화살표 변수·클래스(생성자), `this.m`, 클래스의 정적 메서드, 객체
   * 리터럴 변수의 메서드.
   *
   * @param callee 호출 대상 식
   * @returns 함수 또는 undefined
   */
  private calleeFunction(callee: ts.Expression): ts.SignatureDeclaration | undefined {
    if (ts.isIdentifier(callee)) {
      const key = this.keyAt(callee);
      if (key === undefined) return undefined;
      if (ts.isClassLike(key)) return key.members.find(ts.isConstructorDeclaration);
      return functionValue(ts.isVariableDeclaration(key) ? key.initializer : key);
    }
    if (!ts.isPropertyAccessExpression(callee)) return undefined;
    const receiver = skipOuter(callee.expression);
    if (receiver.kind === ts.SyntaxKind.ThisKeyword) {
      const owner = thisContainer(callee);
      return owner !== undefined && ts.isClassLike(owner) ? classMethod(owner, callee.name.text) : undefined;
    }
    const key = ts.isIdentifier(receiver) ? this.keyAt(receiver) : undefined;
    if (key === undefined) return undefined;
    if (ts.isClassLike(key)) return classMethod(key, callee.name.text);
    const literal = ts.isVariableDeclaration(key) && key.initializer !== undefined ? skipOuter(key.initializer) : undefined;
    if (literal === undefined || !ts.isObjectLiteralExpression(literal)) return undefined;
    for (const property of literal.properties) {
      if (property.name === undefined || !ts.isIdentifier(property.name) || property.name.text !== callee.name.text) continue;
      if (ts.isMethodDeclaration(property)) return property;
      if (ts.isPropertyAssignment(property)) return functionValue(property.initializer);
    }
    return undefined;
  }

  /**
   * 선언 이름(식별자·구조 분해 패턴)을 원본에 별칭으로 묶는다. 패턴의 원소는 원본의 일부다. 다만 원본을 **담은** 값
   * (`{ options: opts }`, `[opts]`)을 구조 분해하면 원소가 원본 자신일 수 있으므로 같은 객체로 묶는다 — 그래야
   * `function update({ options }) { options.prefix = …; }`에 `update({ options: opts })`로 넘긴 `opts`의 자기 속성 쓰기가 전파된다.
   * 담은 깊이는 겹마다 하나씩 벗긴다: `update({ root: { options: opts } })`를 `{ root: { options } }`로 받으면 `options`가
   * `opts` 자신이다(예전에는 한 겹만 벗겨 두 겹째부터 "일부"가 됐고, `options.prefix = …`가 `opts`의 안쪽 변경으로만 남았다).
   *
   * @param name 선언 이름
   * @param sources 원본 목록
   */
  private bind(name: ts.BindingName, sources: readonly AliasSource[]): void {
    if (sources.length === 0) return;
    if (ts.isIdentifier(name)) {
      const key = this.keyAt(name);
      if (key !== undefined) this.alias(key, sources);
      return;
    }
    const parts = sources.map(unwrapped);
    for (const element of name.elements) {
      if (!ts.isOmittedExpression(element)) this.bind(element.name, parts);
    }
  }

  /**
   * 별칭 간선을 더한다.
   *
   * @param key 별칭 키
   * @param sources 원본 목록
   */
  private alias(key: ts.Node, sources: readonly AliasSource[]): void {
    if (sources.length === 0) return;
    const existing = this.aliases.get(key);
    if (existing === undefined) this.aliases.set(key, [...sources]);
    else existing.push(...sources);
  }

  /**
   * 식의 값이 가리킬 수 있는 원본 바인딩을 모은다.
   *
   * @param expression 식
   * @param depth 리터럴 안으로 들어간 깊이
   * @returns 원본 목록
   */
  private sources(expression: ts.Expression, depth: number): AliasSource[] {
    if (depth > 8) {
      // 더 들어가지 않는다. 그 안의 바인딩이 몇 겹에 담겼는지 잃으므로, 어느 속성이든 바뀔 수 있다고 적어 초기값으로 접지 않게 한다.
      this.mutateContained(expression);
      return [];
    }
    const node = skipOuter(expression);
    if (ts.isIdentifier(node)) {
      const key = this.keyAt(node);
      return key === undefined ? [] : [{ key, kind: 'same' }];
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const root = rootAccess(node).root;
      const key = root === undefined ? undefined : this.keyAt(root);
      return key === undefined ? [] : [{ key, kind: 'part' }];
    }
    if (ts.isConditionalExpression(node)) return [...this.sources(node.whenTrue, depth + 1), ...this.sources(node.whenFalse, depth + 1)];
    if (ts.isBinaryExpression(node) && isValueJoin(node.operatorToken.kind)) return [...this.sources(node.left, depth + 1), ...this.sources(node.right, depth + 1)];
    const contained = (child: ts.Expression, kind: 'inside' | 'copy'): AliasSource[] =>
      this.sources(child, depth + 1).map((source): AliasSource => (kind === 'inside' ? wrapped(source) : { key: source.key, kind }));
    if (ts.isArrayLiteralExpression(node)) {
      return node.elements.flatMap((element) => {
        if (ts.isOmittedExpression(element)) return [];
        return ts.isSpreadElement(element) ? this.sources(element.expression, depth + 1).map(spliced) : contained(element, 'inside');
      });
    }
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.flatMap((property) => {
        if (ts.isPropertyAssignment(property)) return contained(property.initializer, 'inside');
        if (ts.isSpreadAssignment(property)) return this.sources(property.expression, depth + 1).map(spliced);
        if (!ts.isShorthandPropertyAssignment(property)) return [];
        const key = this.symbolKeyOf(this.checker.getShorthandAssignmentValueSymbol(property));
        return key === undefined ? [] : [{ key, kind: 'inside' as const }];
      });
    }
    return [];
  }

  /**
   * 깊이 상한을 넘겨 따라가지 않은 식 안의 모든 바인딩을 "어느 속성이든 바뀔 수 있음"으로 적는다.
   *
   * @param expression 따라가지 않은 식
   */
  private mutateContained(expression: ts.Node): void {
    const visit = (node: ts.Node): void => {
      if (ts.isFunctionLike(node)) return;
      const key = ts.isIdentifier(node) ? this.keyAt(node) : undefined;
      if (key !== undefined) {
        const mutation = this.mutation(key);
        mutation.names = null;
        mutation.deep = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(expression);
  }

  /**
   * 별칭의 변형을 원본으로 옮긴다(바뀌는 것이 없을 때까지).
   */
  private propagate(): void {
    const holders = this.aliasHolders();
    const pending = [...this.mutations.keys()];
    while (pending.length > 0) {
      const key = pending.pop()!;
      const state = this.mutations.get(key)!;
      for (const source of this.aliases.get(key) ?? []) {
        if (this.transfer(state, source)) pending.push(source.key);
      }
      for (const holder of holders.get(key) ?? []) {
        if (this.transferBack(state, holder)) pending.push(holder.key);
      }
    }
  }

  /**
   * 원본 → 그 원본을 가리키는 별칭 목록을 만든다. 같은 객체를 가리키는 이름들은 한 동치류라서, 원본으로 쓴 변형은 별칭으로
   * 읽을 때도 보여야 한다. 원본을 담은 컨테이너(`const holder = { box }`)와 얕은 복사본도 원본의 변형을 안쪽에서 본다.
   *
   * @returns 원본 키 → (별칭 키, 관계) 목록
   */
  private aliasHolders(): Map<ts.Node, AliasSource[]> {
    const holders = new Map<ts.Node, AliasSource[]>();
    for (const [alias, sources] of this.aliases) {
      for (const source of sources) {
        const known = holders.get(source.key);
        if (known === undefined) holders.set(source.key, [{ key: alias, kind: source.kind }]);
        else known.push({ key: alias, kind: source.kind });
      }
    }
    return holders;
  }

  /**
   * 원본의 변형 상태를 그 원본을 가리키는 별칭 하나에 반영한다. 같은 객체를 가리키는 별칭은 원본과 상태가 같고, 원본의 일부를
   * 가리키는 별칭(`const inner = box.inner`)은 원본 안쪽이 바뀌면 어느 속성이든 바뀔 수 있다. 예전에는 별칭 → 원본으로만 옮겨
   * `const alias = box; box.h = next;` 뒤의 `alias.h`를 초기값으로 읽었다(재검토 3차 H3). 원본을 담은 컨테이너는 원본이 조금이라도
   * 바뀌면 안쪽이 바뀐 것이고, 얕은 복사본은 원본 안쪽이 바뀔 때 그렇다. 예전에는 컨테이너 쪽으로 옮기지 않아
   * `const holder = { box }; const alias = holder.box; box.h = next;` 뒤의 `alias.h`를 초기값으로 읽었다(재검토 4차 H3).
   *
   * @param source 원본의 변형 상태
   * @param holder 별칭과 관계
   * @returns 별칭 상태가 바뀌었으면 true
   */
  private transferBack(source: Mutation, holder: AliasSource): boolean {
    const before = this.mutations.get(holder.key);
    const snapshot = before === undefined ? '' : `${before.names === null ? '*' : before.names.size}:${before.deep}`;
    if (holder.kind === 'same') {
      if (source.names === null || source.names.size > 0 || source.deep) {
        const target = this.mutation(holder.key);
        if (source.names === null) target.names = null;
        else for (const name of source.names) target.names?.add(name);
        target.deep ||= source.deep;
      }
    } else if (holder.kind === 'part') {
      if (source.deep) {
        const target = this.mutation(holder.key);
        target.names = null;
        target.deep = true;
      }
    } else if (source.deep || (holder.kind === 'inside' && (source.names === null || source.names.size > 0))) {
      this.mutation(holder.key).deep = true;
    }
    const after = this.mutations.get(holder.key);
    return (after === undefined ? '' : `${after.names === null ? '*' : after.names.size}:${after.deep}`) !== snapshot;
  }

  /**
   * 별칭의 변형 상태를 원본 하나에 반영한다.
   *
   * @param alias 별칭의 변형 상태
   * @param source 원본과 관계
   * @returns 원본 상태가 바뀌었으면 true
   */
  private transfer(alias: Mutation, source: AliasSource): boolean {
    const shallow = alias.names === null || alias.names.size > 0;
    const before = this.mutations.get(source.key);
    const snapshot = before === undefined ? '' : `${before.names === null ? '*' : before.names.size}:${before.deep}`;
    if (source.kind === 'same') {
      if (shallow || alias.deep) {
        const target = this.mutation(source.key);
        if (alias.names === null) target.names = null;
        else for (const name of alias.names) target.names?.add(name);
        target.deep ||= alias.deep;
      }
    } else if (source.kind === 'part') {
      if (shallow || alias.deep) this.mutation(source.key).deep = true;
    } else if (alias.deep) {
      const target = this.mutation(source.key);
      target.deep = true;
      if (source.kind === 'inside') target.names = null;
    }
    const after = this.mutations.get(source.key);
    return (after === undefined ? '' : `${after.names === null ? '*' : after.names.size}:${after.deep}`) !== snapshot;
  }

  /**
   * 노드 위치의 심볼을 색인 키로 얻는다.
   *
   * @param node 식별자 등
   * @returns 선언 키 또는 undefined
   */
  private keyAt(node: ts.Node): ts.Node | undefined {
    let symbol: ts.Symbol | undefined;
    try {
      symbol = this.checker.getSymbolAtLocation(node);
    } catch {
      // 구문 오류가 있는 파일에서 checker가 던지면 그 쓰기는 모르는 것으로 둔다.
      return undefined;
    }
    return this.symbolKeyOf(symbol);
  }

  /**
   * 심볼을 색인 키로 바꾼다.
   *
   * @param symbol 심볼
   * @returns 선언 키 또는 undefined
   */
  private symbolKeyOf(symbol: ts.Symbol | undefined): ts.Node | undefined {
    return symbol === undefined ? undefined : symbolKey(this.checker, symbol);
  }
}

/**
 * 식을 감싼 괄호·타입 단언·`satisfies`·non-null·`await`를 벗긴다.
 *
 * @param expression 식
 * @returns 벗긴 식
 */
function skipOuter(expression: ts.Expression): ts.Expression {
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
 * 구조 분해 대입의 대상에서 기본값(`x = 1`)을 벗긴다.
 *
 * @param expression 패턴 원소
 * @returns 대상 식
 */
function defaultedTarget(expression: ts.Expression): ts.Expression {
  return ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken ? expression.left : expression;
}

/**
 * 속성 접근 사슬의 뿌리와, 뿌리에 바로 붙은 속성 이름·사슬 길이를 얻는다(`o.a.b` → 뿌리 `o`, 이름 `a`, 길이 2).
 *
 * @param node 속성 접근 식
 * @returns 뿌리 식별자(식별자가 아니면 undefined)·뿌리가 `this`인지·이름(계산된 키면 undefined)·길이
 */
export function rootAccess(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): { root: ts.Identifier | undefined; isThis: boolean; name: string | undefined; depth: number } {
  let current: ts.Expression = node;
  let name: string | undefined;
  let depth = 0;
  while (ts.isPropertyAccessExpression(current) || ts.isElementAccessExpression(current)) {
    name = ts.isPropertyAccessExpression(current) ? current.name.text : literalKey(current.argumentExpression);
    depth += 1;
    current = skipOuter(current.expression);
  }
  return { root: ts.isIdentifier(current) ? current : undefined, isThis: current.kind === ts.SyntaxKind.ThisKeyword, name, depth };
}

/**
 * `this`가 가리키는 객체의 소유자를 구문으로 찾는다: 감싼 클래스(메서드·생성자·필드 초기값), 클래스 밖이면 감싼 일반 함수(생성자
 * 함수), 그것도 없으면 소스 파일. 화살표 함수는 `this`를 바꾸지 않는다.
 *
 * @param node `this`를 쓴 노드
 * @returns 소유자 노드
 */
export function thisContainer(node: ts.Node): ts.Node | undefined {
  for (let current = node.parent; current !== undefined; current = current.parent) {
    if (ts.isClassLike(current) || ts.isSourceFile(current)) return current;
    if (ts.isFunctionDeclaration(current) || ts.isFunctionExpression(current)) return current;
    if (ts.isMethodDeclaration(current) && ts.isObjectLiteralExpression(current.parent)) return current.parent;
  }
  return undefined;
}

/**
 * 노드가 본문 있는 함수 값이면 돌려준다(함수 선언·함수 식·화살표).
 *
 * @param node 선언 또는 초기값
 * @returns 함수 또는 undefined
 */
function functionValue(node: ts.Node | undefined): ts.SignatureDeclaration | undefined {
  if (node === undefined) return undefined;
  const value = ts.isExpression(node) ? skipOuter(node) : node;
  return ts.isFunctionDeclaration(value) || ts.isFunctionExpression(value) || ts.isArrowFunction(value) ? value : undefined;
}

/**
 * 클래스에서 이름이 같은 메서드(본문 있는 것)를 찾는다.
 *
 * @param owner 클래스
 * @param name 메서드 이름
 * @returns 메서드 또는 undefined
 */
function classMethod(owner: ts.ClassLikeDeclaration, name: string): ts.SignatureDeclaration | undefined {
  return owner.members.find((member): member is ts.MethodDeclaration => ts.isMethodDeclaration(member) && member.body !== undefined && ts.isIdentifier(member.name) && member.name.text === name);
}

/**
 * 원소 접근의 키가 리터럴이면 그 글자다.
 *
 * @param argument 키 식
 * @returns 키 또는 undefined
 */
function literalKey(argument: ts.Expression): string | undefined {
  const node = skipOuter(argument);
  return ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ? node.text : undefined;
}

/**
 * 대입 연산자(`=`·복합 대입·논리 대입)인지 본다.
 *
 * @param kind 연산자
 * @returns 대입이면 true
 */
function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

/**
 * 증감 연산자인지 본다.
 *
 * @param kind 연산자
 * @returns `++`·`--`면 true
 */
function isUpdateOperator(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.PlusPlusToken || kind === ts.SyntaxKind.MinusMinusToken;
}

/**
 * 피연산자 중 하나가 결과 값이 되는 연산자(`||`·`??`·`&&`·쉼표)인지 본다.
 *
 * @param kind 연산자
 * @returns 그렇다면 true
 */
function isValueJoin(kind: ts.SyntaxKind): boolean {
  return kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.CommaToken;
}

/**
 * TypeScript의 `this` 의사 매개변수(`function f(this: T, a)`)인지 본다. 실행 시 인자 자리를 차지하지 않는다.
 *
 * @param parameter 매개변수
 * @returns 그렇다면 true
 */
export function isThisParameter(parameter: ts.ParameterDeclaration): boolean {
  return ts.isIdentifier(parameter.name) && parameter.name.escapedText === 'this';
}
