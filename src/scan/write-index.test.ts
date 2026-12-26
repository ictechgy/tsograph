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
  return { index, symbol };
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
  assert.equal(index.soleAssignment(symbol('sole'))?.getText(), '1');
  for (const name of ['guarded', 'twice', 'initialized', 'nested']) assert.equal(index.soleAssignment(symbol(name)), undefined, name);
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
