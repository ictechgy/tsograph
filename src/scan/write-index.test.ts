/**
 * 쓰기·변형 색인을 메모리 안의 합성 소스로 검사한다.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';

import ts from 'typescript';

import { createWriteIndex, type WriteIndex } from './write-index.ts';

/** 검사용 프로그램과 색인이다. */
interface Indexed {
  readonly index: WriteIndex;
  /** 파일 최상위(또는 함수 안)에서 이름으로 찾은 첫 선언의 심볼 */
  symbol(name: string): ts.Symbol;
  /** `read(name)` 호출의 인자 자리에 쓴 그 이름의 식별자(값을 읽는 자리) */
  readSite(name: string): ts.Identifier;
}

/**
 * 메모리 안의 파일로 프로그램을 만들고 색인을 붙인다.
 *
 * @param files 파일 이름 → 내용
 * @returns 색인과 심볼 조회
 */
function indexed(files: Record<string, string>): Indexed {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, noEmit: true, types: [] };
  const names = Object.keys(files).map((name) => `/virtual/${name}`);
  const host: ts.CompilerHost = {
    fileExists: (path) => names.includes(path),
    readFile: (path) => files[path.replace('/virtual/', '')],
    getSourceFile: (path, version) => (names.includes(path) ? ts.createSourceFile(path, files[path.replace('/virtual/', '')]!, version, true) : undefined),
    getDefaultLibFileName: () => '/virtual/lib.d.ts',
    writeFile: () => undefined,
    getCurrentDirectory: () => '/virtual',
    getCanonicalFileName: (path) => path,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };
  const program = ts.createProgram(names, options, host);
  const checker = program.getTypeChecker();
  const sources = names.map((name) => program.getSourceFile(name)!);
  const index = createWriteIndex(checker, () => sources);
  const symbol = (name: string): ts.Symbol => {
    let found: ts.Symbol | undefined;
    const visit = (node: ts.Node): void => {
      if (found !== undefined) return;
      if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isFunctionDeclaration(node) || ts.isBindingElement(node)) && node.name !== undefined && ts.isIdentifier(node.name) && node.name.text === name) {
        found = checker.getSymbolAtLocation(node.name);
        return;
      }
      ts.forEachChild(node, visit);
    };
    for (const source of sources) visit(source);
    assert.ok(found !== undefined, `선언 ${name}을 찾지 못했다`);
    return found;
  };
  const readSite = (name: string): ts.Identifier => {
    let found: ts.Identifier | undefined;
    const visit = (node: ts.Node): void => {
      if (found !== undefined) return;
      const argument = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'read' ? node.arguments[0] : undefined;
      if (argument !== undefined && ts.isIdentifier(argument) && argument.text === name) found = argument;
      else ts.forEachChild(node, visit);
    };
    for (const source of sources) visit(source);
    assert.ok(found !== undefined, `read(${name})를 찾지 못했다`);
    return found;
  };
  return { index, symbol, readSite };
}

test('재대입: 단순·복합 대입, 증감, 구조 분해 대입, 반복문 대상, 재선언을 모두 쓰기로 본다', () => {
  const { index, symbol } = indexed({
    'a.ts': [
      "let plain = 'a'; plain = 'b';",
      "let compound = 'a'; compound += 'b';",
      'let counted = 0; counted++;',
      'let logical: string | undefined; logical ??= "x";',
      "let picked = 'a'; ({ picked } = { picked: 'b' });",
      "let renamed = 'a'; ({ other: renamed = 'z' } = { other: 'b' });",
      "let listed = 'a'; [listed] = ['b'];",
      "let rested: string[] = []; [...rested] = ['b'];",
      "let looped = 'a'; for (looped of ['b']) {}",
      "let keyed = 'a'; for (keyed in { b: 1 }) {}",
      "var twice = 'a'; var twice = 'b';",
      "const stable = 'a'; let untouched = 'b';",
      'function declared() {} function other() {} (declared as unknown) = other;',
    ].join('\n'),
  });
  for (const name of ['plain', 'compound', 'counted', 'logical', 'picked', 'renamed', 'listed', 'rested', 'looped', 'keyed', 'twice', 'declared']) {
    assert.equal(index.isReassigned(symbol(name)), true, name);
  }
  for (const name of ['stable', 'untouched', 'other']) assert.equal(index.isReassigned(symbol(name)), false, name);
  assert.equal(index.writes(symbol('plain'))?.plain, true);
  assert.equal(index.writes(symbol('compound'))?.plain, false);
  assert.equal(index.writes(symbol('stable')), undefined);
});

test('초기값 없는 변수의 같은 블록 유일 대입만 초기값처럼 읽는다', () => {
  const { index, symbol } = indexed({
    'a.ts': [
      'let sole; sole = 1;',
      'let guarded; if (Math) { guarded = 1; }',
      'let twice; twice = 1; twice = 2;',
      'let initialized = 0; initialized = 1;',
      'let nested; function later() { nested = 1; }',
    ].join('\n'),
  });
  assert.equal(index.soleAssignment(symbol('sole'), undefined)?.getText(), '1');
  for (const name of ['guarded', 'twice', 'initialized', 'nested']) assert.equal(index.soleAssignment(symbol(name), undefined), undefined, name);
});

test('유일 대입은 읽는 자리보다 먼저 실행될 때만 읽는다', () => {
  // PR #64 재검토 H2: `let suffix; app.get('/api/' + suffix, h); suffix = 'v2'`의 읽기 시점 값은 undefined인데 'v2'로 읽었다.
  const { index, symbol, readSite } = indexed({
    'a.ts': [
      'declare function read(value: unknown): void;',
      'let early; read(early); early = 1;',
      'let after; after = 1; read(after);',
      // 대입 뒤에서 정의한 함수 식은 대입보다 먼저 불릴 수 없다.
      'let arrow; arrow = 1; const later = () => read(arrow);',
      // 대입보다 앞에서 정의한 함수는 대입 전에 불릴 수 있다.
      'let before; const sooner = () => read(before); sooner(); before = 1;',
      // 끌어올려지는 함수 선언은 대입 앞에서 그 이름을 쓰면 먼저 불릴 수 있다.
      'let hoisted; hoistedReader(); hoisted = 1; function hoistedReader() { read(hoisted); }',
      'let quiet; quiet = 1; function quietReader() { read(quiet); }',
      'let deep; deep = 1; const outer = () => () => read(deep);',
      'export let shared; shared = 1;',
      'function scope() { let local; local = 1; return () => read(local); }',
    ].join('\n'),
    'b.ts': "import { shared } from './a.ts';\ndeclare function read(value: unknown): void;\nread(shared);\n",
  });
  const assigned = (name: string): string | undefined => index.soleAssignment(symbol(name), readSite(name))?.getText();
  for (const name of ['after', 'arrow', 'quiet', 'deep', 'local']) assert.equal(assigned(name), '1', name);
  for (const name of ['early', 'before', 'hoisted']) assert.equal(assigned(name), undefined, name);
  // 다른 모듈에서 읽는 내보낸 값은 그 모듈의 최상위 문장이 끝난 뒤다.
  assert.equal(index.soleAssignment(symbol('shared'), readSite('shared'))?.getText(), '1');
});

test('반복문이 다시 선언한 var와 컨테이너를 구조 분해한 매개변수의 쓰기를 원본에 잇는다', () => {
  // PR #64 재검토 H2: `var p = '/old'; for (var p of ['/new']) {}`와 `update({ options: opts })`의 `options.prefix = …`.
  const { index, symbol } = indexed({
    'a.ts': [
      "var p = '/old'; for (var p of ['/new']) {}",
      "var k = 'a'; for (var k in {}) {}",
      "var pair = 'a'; for (var [pair] of [['b']]) {}",
      'const untouched = 1; for (const each of [1]) { untouched; }',
      "const opts = { prefix: '/old', other: 1 };",
      "function update({ options }: { options: { prefix: string } }) { options.prefix = '/new'; }",
      'update({ options: opts });',
      "const listed = { name: 'a' };",
      "function first([item]: { name: string }[]) { item.name = 'b'; }",
      'first([listed]);',
      "const direct = { name: 'a', inner: { x: 1 } };",
      'function part({ inner }: { inner: { x: number } }) { inner.x = 2; }',
      'part(direct);',
    ].join('\n'),
  });
  for (const name of ['p', 'k', 'pair']) assert.equal(index.isReassigned(symbol(name)), true, name);
  assert.equal(index.writes(symbol('p'))?.plain, false);
  assert.equal(index.isReassigned(symbol('untouched')), false);
  assert.equal(index.isMutated(symbol('opts'), 'prefix'), true);
  assert.equal(index.isMutated(symbol('opts'), 'other'), false);
  assert.equal(index.isMutated(symbol('listed'), 'name'), true);
  // 객체 자신을 구조 분해하면 원소는 그 객체의 일부다: 안쪽 변형이고 자기 속성 쓰기는 아니다.
  assert.equal(index.isMutated(symbol('direct')), false);
  assert.equal(index.isDeeplyMutated(symbol('direct')), true);
});

test('변형: 속성 쓰기·delete·Object.assign·배열 메서드를 이름 단위로 기록한다', () => {
  const { index, symbol } = indexed({
    'a.ts': [
      "const named: any = { prefix: '/a', other: 1 }; named.prefix = '/b';",
      "const quoted: any = { prefix: '/a' }; quoted['prefix'] = '/b';",
      "const computed: any = { prefix: '/a' }; computed[String(1)] = '/b';",
      "const removed: any = { prefix: '/a' }; delete removed.prefix;",
      "const assigned: any = { prefix: '/a' }; Object.assign(assigned, { prefix: '/b' });",
      "const defined: any = { prefix: '/a' }; Reflect.defineProperty(defined, 'prefix', {});",
      'const list: any[] = [1]; list.push(2);',
      "const nested: any = { inner: { prefix: '/a' } }; nested.inner.prefix = '/b';",
      "const clean: any = { prefix: '/a' }; const read = clean.prefix;",
      'declare const Object: any; declare const Reflect: any; declare const String: any;',
    ].join('\n'),
  });
  assert.equal(index.isMutated(symbol('named'), 'prefix'), true);
  assert.equal(index.isMutated(symbol('named'), 'other'), false);
  assert.equal(index.isMutated(symbol('named')), true);
  assert.equal(index.isMutated(symbol('quoted'), 'prefix'), true);
  for (const name of ['computed', 'assigned', 'list']) assert.equal(index.isMutated(symbol(name), 'anything'), true, name);
  assert.equal(index.isMutated(symbol('removed'), 'prefix'), true);
  // Reflect.defineProperty는 OBJECT_MUTATORS의 defineProperty로 잡힌다.
  assert.equal(index.isMutated(symbol('defined'), 'prefix'), true);
  assert.equal(index.isMutated(symbol('nested'), 'inner'), false);
  assert.equal(index.isDeeplyMutated(symbol('nested')), true);
  assert.equal(index.isMutated(symbol('clean')), false);
  assert.equal(index.isDeeplyMutated(symbol('clean')), false);
});

test('별칭·구조 분해·담기·복사·매개변수를 따라 원본의 변형으로 전파한다', () => {
  const { index, symbol } = indexed({
    'a.ts': [
      "const viaAlias: any = { prefix: '/a' }; const alias = viaAlias; const again = alias; again.prefix = '/b';",
      "const viaPart: any = { inner: { prefix: '/a' } }; const { inner } = viaPart; inner.prefix = '/b';",
      "const viaMember: any = { inner: { prefix: '/a' } }; const member = viaMember.inner; member.prefix = '/b';",
      "const viaHolder: any = { prefix: '/a' }; const holder: any = { held: viaHolder }; holder.held.prefix = '/b';",
      "const viaList: any = { prefix: '/a' }; const items = [viaList]; items[0].prefix = '/b';",
      "const viaCopy: any = { inner: { prefix: '/a' } }; const copy = { ...viaCopy }; copy.inner.prefix = '/b';",
      "const copiedOnly: any = { prefix: '/a' }; const shallow = { ...copiedOnly }; shallow.prefix = '/b';",
      "const viaStore: any = { prefix: '/a' }; const store: any = {}; store.kept = viaStore; store.kept.prefix = '/b';",
      "const viaParameter: any = { prefix: '/a' }; function change(options: any) { options.prefix = '/b'; } change(viaParameter);",
      "const viaArrow: any = { prefix: '/a' }; const adjust = (first: number, options: any) => { options.prefix = '/b'; }; adjust(1, viaArrow);",
      "const viaPattern: any = { inner: { prefix: '/a' } }; function unpack({ inner }: any) { inner.prefix = '/b'; } unpack(viaPattern);",
      "const viaThis: any = { prefix: '/a' }; function bound(this: unknown, options: any) { options.prefix = '/b'; } bound(viaThis);",
      "const viaRest: any = { prefix: '/a' }; function many(...all: any[]) { all[0].prefix = '/b'; } many(viaRest);",
      "const viaChoice: any = { prefix: '/a' }; const chosen = Math ? viaChoice : {}; chosen.prefix = '/b';",
      "const passedOnly: any = { prefix: '/a' }; function reads(options: any) { return options.prefix; } reads(passedOnly);",
      'declare const Math: any;',
    ].join('\n'),
  });
  for (const name of ['viaAlias', 'viaParameter', 'viaArrow', 'viaThis', 'viaChoice']) assert.equal(index.isMutated(symbol(name), 'prefix'), true, name);
  for (const name of ['viaPart', 'viaMember', 'viaCopy', 'viaPattern']) {
    assert.equal(index.isDeeplyMutated(symbol(name)), true, name);
    assert.equal(index.isMutated(symbol(name)), false, name);
  }
  for (const name of ['viaHolder', 'viaList', 'viaStore', 'viaRest']) assert.equal(index.isMutated(symbol(name), 'prefix'), true, name);
  for (const name of ['copiedOnly', 'passedOnly']) {
    assert.equal(index.isMutated(symbol(name)), false, name);
    assert.equal(index.isDeeplyMutated(symbol(name)), false, name);
  }
});

test('다른 파일에서 import한 객체의 변형과 내보낸 변수의 재대입을 원래 선언에 기록한다', () => {
  const { index, symbol } = indexed({
    'options.ts': "export const shared: any = { prefix: '/a' };\nexport let exported = '/a';\nexported = '/b';\n",
    'main.ts': "import { shared } from './options';\nshared.prefix = '/b';\n",
  });
  assert.equal(index.isMutated(symbol('shared'), 'prefix'), true);
  assert.equal(index.isReassigned(symbol('exported')), true);
});
