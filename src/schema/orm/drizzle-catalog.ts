/**
 * Drizzle ORM 테이블 선언·관계 설정·casing 옵션을 모으고, Drizzle 값 판정 규칙을 제공한다.
 *
 * 이름 규칙(drizzle-orm 0.45.3 소스로 확인, docs/PERSISTENCE.md):
 *
 * - 테이블: `pgTable(name, …)`·`sqliteTable`·`mysqlTable`·`singlestoreTable`·`gelTable`의 첫 인자 그대로
 *   (`pg-core/table.js` `pgTableWithSchema(name, …)` — 변환 없음). `pgSchema('s').table(name)`은 `s.name`,
 *   `pgTableCreator(fn)`은 `fn(name)`이다(정적으로 계산되는 템플릿·연결만 풀고 나머지는 dynamic).
 * - 컬럼: 빌더 첫 인자가 비지 않은 문자열이면 그 이름(`utils.js` `getColumnNameAndConfig`), 아니면 객체 키
 *   (`column-builder.js` `setName`, `keyAsName: true`). 키 이름 컬럼만 `drizzle(…, { casing })`의
 *   `snake_case`·`camelCase` 변환을 받는다(`casing.js` `CasingCache.getColumnCasing`). 명시 이름과 테이블
 *   이름은 casing을 받지 않는다.
 */

import { basename } from 'node:path';

import ts from 'typescript';

import type { SourceModule } from '../source-module.ts';
import { bump, type OrmCounts, unwrap, walk } from './orm-facts.ts';
import { type DrizzleTable, type OrmColumn, qualifiedChannel, type TableName } from './orm-model.ts';
import { type DrizzleSchemaSource, isNullish, objectMember, type OrmEvaluator, type OrmValue, type OrmValueRules, propertyNameText, UNKNOWN } from './orm-values.ts';
import { dynamicChannel } from '../relation-facts.ts';

/** 표면 이름(계수·limitation용)이다. */
export const DRIZZLE = 'drizzle';

/** 테이블·뷰를 만드는 함수가 있는 모듈 → 함수 이름이다. */
const tableFactories: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['drizzle-orm/pg-core', new Set(['pgTable', 'pgView', 'pgMaterializedView'])],
  ['drizzle-orm/mysql-core', new Set(['mysqlTable', 'mysqlView'])],
  ['drizzle-orm/sqlite-core', new Set(['sqliteTable', 'sqliteView'])],
  ['drizzle-orm/singlestore-core', new Set(['singlestoreTable'])],
  ['drizzle-orm/gel-core', new Set(['gelTable'])],
]);

/** 스키마 객체를 만드는 함수 이름이다(`pgSchema('auth').table(…)`). */
const schemaFactories: ReadonlySet<string> = new Set(['pgSchema', 'mysqlSchema', 'mysqlDatabase', 'singlestoreSchema', 'gelSchema']);

/** 테이블 이름 변환 함수를 받는 생성기 이름이다. */
const creatorFactories: ReadonlySet<string> = new Set(['pgTableCreator', 'mysqlTableCreator', 'sqliteTableCreator', 'singlestoreTableCreator']);

/** 스키마 객체에서 테이블·뷰를 만드는 메서드다. */
const schemaTableMethods: ReadonlySet<string> = new Set(['table', 'view', 'materializedView']);

/** 테이블 별칭을 만드는 함수다(`alias(users, 'u')`). 별칭은 첫 인자의 테이블을 읽는다. */
const aliasFactories: ReadonlySet<string> = new Set(['alias', 'aliasedTable']);

/** 클라이언트·트랜잭션에서 쿼리 빌더를 여는 메서드다. */
const builderMethods: ReadonlySet<string> = new Set(['select', 'selectDistinct', 'selectDistinctOn', 'with', '$with', 'insert', 'update', 'delete']);

/** 빌더를 이어 돌려주는 메서드다. 결과 행의 메서드(`rows.map(…)`)까지 빌더로 보지 않게 이름을 좁힌다. */
const builderChainMethods: ReadonlySet<string> = new Set([
  ...builderMethods, 'from', 'innerJoin', 'leftJoin', 'rightJoin', 'fullJoin', 'crossJoin', 'leftJoinLateral', 'innerJoinLateral', 'crossJoinLateral',
  'where', 'groupBy', 'having', 'orderBy', 'limit', 'offset', 'for', '$dynamic', 'as', 'values', 'set', 'returning', 'onConflictDoNothing',
  'onConflictDoUpdate', 'onDuplicateKeyUpdate', 'union', 'unionAll', 'intersect', 'intersectAll', 'except', 'exceptAll',
]);

/** casing 옵션 값(없음은 `none`)이다. */
type Casing = 'none' | 'snake_case' | 'camelCase';

/**
 * 모듈 지정자가 drizzle-orm 패키지(또는 하위 경로)인지 본다.
 *
 * @param module 지정자
 * @returns drizzle-orm이면 true
 */
export function isDrizzleModule(module: string): boolean {
  return module === 'drizzle-orm' || module.startsWith('drizzle-orm/');
}

/** Drizzle 선언 목록이다. */
export class DrizzleCatalog {
  /** 평가기다. */
  private readonly evaluator: OrmEvaluator;
  /** 계수다. */
  private readonly counts: OrmCounts;
  /** 선언 호출 → 테이블이다. */
  private readonly tablesByCall = new Map<ts.CallExpression, DrizzleTable>();
  /** `relations(table, …)` 호출이다. */
  private readonly relationCalls: ts.CallExpression[] = [];
  /** 테이블 → 관계 키 → 대상 테이블 메모다. */
  private readonly relationMemo = new Map<DrizzleTable, ReadonlyMap<string, DrizzleTable>>();
  /**
   * 관계형 쿼리 스키마 식·타입(없으면 undefined) → 키 → 테이블 메모다. 메모가 없으면 `db.query.<key>` 호출마다 스키마의
   * 모든 export를 다시 평가해, 비용이 호출 수 × export 수가 된다. 선언 탐색이 끝난 사용 스캔에서만 묻고 그동안 평가기
   * 메모를 비우지 않으므로, 깊이 상한·순환 감지에 걸리지 않고 만든 표는 다시 계산해도 같다(걸린 표는 두지 않는다).
   */
  private readonly relationalMemo = new Map<DrizzleSchemaSource, ReadonlyMap<string, DrizzleTable>>();
  /** 프로젝트 casing(여럿이거나 비리터럴이면 undefined)이다. */
  private casing: Casing | undefined = 'none';

  /**
   * @param evaluator 평가기
   * @param counts 계수
   */
  constructor(evaluator: OrmEvaluator, counts: OrmCounts) {
    this.evaluator = evaluator;
    this.counts = counts;
  }

  /** 모든 테이블 선언이다(발견 순). */
  get tables(): readonly DrizzleTable[] {
    return [...this.tablesByCall.values()];
  }

  /**
   * 모듈에서 casing·테이블·관계 선언을 모은다. casing을 먼저 모아야 키 이름 컬럼을 풀 수 있다.
   *
   * @param modules 소스 모듈
   * @param scanCalls 호출 식을 하나하나 평가해 `drizzle()`·테이블·관계 선언을 찾을지 여부다. Drizzle 값은 `drizzle-orm`
   *   지정자에서만 생기므로, 프로젝트에 그 지정자가 없으면 false로 넘겨 늘 빈 결과인 평가를 건너뛴다. 그래도
   *   `drizzle.config.*`의 casing은 읽는다(설정 파일은 보통 `drizzle-kit`만 가져온다).
   */
  discover(modules: readonly SourceModule[], scanCalls: boolean): void {
    const calls: ts.CallExpression[] = [];
    if (scanCalls) for (const module of modules) walk(module.sourceFile, (node) => { if (ts.isCallExpression(node)) calls.push(node); });
    this.casing = this.projectCasing(calls, modules);
    for (const call of calls) this.discoverCall(call);
  }

  /**
   * 관계형 쿼리 스키마(`drizzle(c, { schema })`의 값 또는 `typeof schema` 타입)의 키 → 테이블 표다. 스키마 식·타입마다
   * 한 번만 만든다(평가 깊이 상한·순환 감지에 걸린 표만 다시 만든다). 스키마를 풀지 못하면 프로젝트의 export 이름이
   * 유일한 테이블로 대신한다(스키마 키는 export 이름이다). 다만 옵션을 줬는데 읽지 못한 경우(`'unknown'`)는 키가 어느 테이블인지
   * 모르므로 빈 표다 — 쓰는 쪽이 dynamic 사실과 limitation으로 낸다.
   *
   * @param schema 스키마 식·타입, undefined, 또는 `'unknown'`
   * @returns 키 → 테이블(읽기 전용, 호출자끼리 공유한다)
   */
  relationalTables(schema: DrizzleSchemaSource): ReadonlyMap<string, DrizzleTable> {
    const cached = this.relationalMemo.get(schema);
    if (cached !== undefined) return cached;
    const cutoffsBefore = this.evaluator.cutoffCount;
    const tables = this.schemaTables(schema);
    // 평가를 끊은 표는 계산 순서에 기대므로 메모하지 않는다(다음 호출이 예전처럼 다시 계산한다).
    if (this.evaluator.cutoffCount === cutoffsBefore) this.relationalMemo.set(schema, tables);
    return tables;
  }

  /**
   * `relationalTables`의 계산 본문이다(메모 없이 스키마 값을 풀어 표를 만든다).
   *
   * @param schema 스키마 식·타입, undefined, 또는 `'unknown'`
   * @returns 키 → 테이블
   */
  private schemaTables(schema: DrizzleSchemaSource): ReadonlyMap<string, DrizzleTable> {
    if (schema === 'unknown') return this.unreadSchema();
    if (schema === undefined) return this.exportNameIndex();
    const value = ts.isTypeNode(schema) ? this.evaluator.typeValue(schema) : this.evaluator.valueOf(schema);
    const tables = new Map<string, DrizzleTable>();
    if (this.collectSchemaTables(value, tables, 0)) return tables;
    // 스키마 객체를 찾았는데 끝까지 읽지 못했거나(선언 뒤에 바뀐 키, 풀지 못한 전개, 모르는 값이 덮은 키), 다시 대입·변형되는
    // 변수나 그 변수의 속성(`opts.schema`)으로 줬으면 키가 어느 테이블인지 모른다. 예전에는 변수 자체를 줄 때만 보아,
    // `opts.schema = …` 뒤의 `drizzle(client, { schema: opts.schema })`가 `db.query.row`를 export `row`의 테이블에 붙였다
    // (재검토 2차 H9). 값의 출처가 아예 보이지 않는 스키마(호출 결과, 타입으로만 아는 `typeof schema`)는 예전처럼 export
    // 이름으로 대신한다.
    // 속성으로 꺼낸 스키마(`{ schema: opts.schema }`)도 그 속성의 값까지 따라가 본다: 어느 갈래에든 스키마 객체가 적혀 있거나 값이
    // 여러 갈래로 갈리면 "줬지만 읽지 못한 스키마"다. 예전에는 `opts = { schema: flag ? { row: actual } : undefined }`의 조건식이
    // 미상이 된 것을 속성 읽기가 "스키마 없음"으로 전해 export 이름 `row`(`decoy`)로 대신했다(재검토 6차 H9).
    const rewritten = !ts.isTypeNode(schema) && (value.kind === 'object' || this.isRewrittenBinding(schema) || isUndecidedValue(schema, this.evaluator));
    return rewritten ? this.unreadSchema() : this.exportNameIndex();
  }

  /**
   * 식이 다시 대입되거나 속성이 바뀌는 프로젝트 변수, 또는 그런 변수에서 꺼낸 속성(`opts.schema`)인지 본다
   * (`let s = {…}; s = {…};`, `s.row = other`). 바뀌지 않는 지역 변수는 초기값과 구조 분해의 원본을 따라가 다시 따진다:
   * `const schema = opts.schema`·`const { schema } = opts`도 바뀐 `opts`에서 꺼낸 값이다. 예전에는 뿌리 이름만 보아 별칭에 한 번
   * 옮겨 담으면 export 이름으로 대신했다(재검토 3차 H9). 읽는 자리에서 초기값을 거쳤는지 증명하지 못한 `var`
   * (`if (flag) { var schema = { row: actual }; }`)도 어느 값인지 모르는 변수다 — export 이름으로 대신하면 `db.query.row`가
   * 실제와 다른 테이블에 붙는다(재검토 4차 H9). 갈래 중 하나를 고르는 식(`schema ?? { row: actual }`, `a || b`, `flag ? a : b`)도
   * 여기까지 왔으면 어느 갈래인지 정하지 못한 것이다 — 스키마가 눈앞에 쓰여 있는데 export 이름으로 대신하면 안 된다(재검토 5차 H9).
   * 본문이 보이는 프로젝트 함수의 호출 결과(`schema: build()`)도 같다: 본문을 읽고도 값을 하나로 정하지 못한 것이다. 본문이 없는
   * 선언(`declare function load(): any`)과 패키지 함수의 결과만 출처가 보이지 않는 값으로 남는다.
   *
   * @param expression 식
   * @param depth 초기값을 따라간 깊이
   * @returns 그런 변수·식이면 true
   */
  private isRewrittenBinding(expression: ts.Expression, depth = 0): boolean {
    let node = unwrap(expression);
    if (ts.isAwaitExpression(node)) node = unwrap(node.expression);
    if (isUndecidedChoice(node) || this.callsReadableFunction(node)) return true;
    while (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) node = unwrap(node.expression);
    if (!ts.isIdentifier(node)) return false;
    const origin = this.evaluator.binder.originOf(node);
    const declaration = origin.kind === 'declaration' ? origin.declaration : undefined;
    const symbol = declaration !== undefined && (ts.isVariableDeclaration(declaration) || ts.isBindingElement(declaration) || ts.isParameter(declaration)) ? this.evaluator.binder.declaredSymbol(declaration) : undefined;
    if (symbol === undefined) return false;
    const writes = this.evaluator.binder.writes;
    if (writes.isReassigned(symbol) || writes.isMutated(symbol) || writes.isDeeplyMutated(symbol)) return true;
    if (declaration !== undefined && ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined && !this.evaluator.binder.writes.initializerReaches(declaration, node)) return true;
    if (depth > MAX_ALIAS_DEPTH) return true;
    const source = declaration === undefined ? undefined : bindingSource(declaration);
    return source !== undefined && this.isRewrittenBinding(source, depth + 1);
  }


  /**
   * 식이 본문이 보이는 프로젝트 함수(함수 선언, 함수 식·화살표 함수를 담은 변수)의 호출인지 본다.
   *
   * @param node 껍질을 벗긴 식
   * @returns 맞으면 true
   */
  private callsReadableFunction(node: ts.Expression): boolean {
    if (!ts.isCallExpression(node)) return false;
    const callee = unwrap(node.expression);
    if (!ts.isIdentifier(callee)) return false;
    const origin = this.evaluator.binder.originOf(callee);
    if (origin.kind !== 'declaration') return false;
    const declaration = origin.declaration;
    if (ts.isFunctionDeclaration(declaration)) return declaration.body !== undefined;
    if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return false;
    const value = unwrap(declaration.initializer);
    return ts.isArrowFunction(value) || ts.isFunctionExpression(value);
  }

  /**
   * 읽지 못한 스키마의 표(비어 있다)를 돌려주고 그 사실을 limitation으로 남긴다. `db.query.<key>`는 dynamic 사실로 나간다.
   *
   * @returns 빈 표
   */
  private unreadSchema(): ReadonlyMap<string, DrizzleTable> {
    this.counts.namingUnverified.add(`${DRIZZLE}: drizzle() options or their schema could not be read (a reassigned variable, a later property write, an unresolved spread or a computed value); db.query keys are not tied to tables and their usage is dynamic`);
    return new Map();
  }

  /**
   * 테이블의 관계 설정(`relations(table, ({ one, many }) => ({ key: one(target) }))`) 키 → 대상 테이블이다.
   *
   * @param table 원본 테이블
   * @returns 키 → 대상 테이블
   */
  relationsOf(table: DrizzleTable): ReadonlyMap<string, DrizzleTable> {
    const cached = this.relationMemo.get(table);
    if (cached !== undefined) return cached;
    const result = new Map<string, DrizzleTable>();
    for (const call of this.relationCalls) {
      const [source, config] = call.arguments;
      if (source === undefined || config === undefined) continue;
      const value = this.evaluator.valueOf(source);
      if (value.kind === 'drizzle-table' && value.table === table) this.readRelationConfig(config, result);
    }
    this.relationMemo.set(table, result);
    return result;
  }

  /**
   * Drizzle 값 판정 규칙이다.
   *
   * @returns 규칙
   */
  rules(): OrmValueRules {
    return {
      call: (callee, node) => this.callRule(callee, node),
      methodCall: (receiver, method, node) => {
        if (receiver.kind === 'drizzle-schema' && schemaTableMethods.has(method)) return tableValue(this.tablesByCall.get(node));
        if (receiver.kind === 'drizzle-db' && (method === '$withAuth' || method === '$withCache')) return receiver;
        const continues = receiver.kind === 'drizzle-db' ? builderMethods : receiver.kind === 'drizzle-builder' ? builderChainMethods : undefined;
        return continues?.has(method) === true ? { kind: 'drizzle-builder' } : undefined;
      },
      member: (receiver, name) => (receiver.kind === 'drizzle-db' && name === 'query' ? { kind: 'drizzle-query', schema: receiver.schema } : undefined),
      typeReference: (target, node) => drizzleDatabaseType(target, node),
      callbackParameter: (call, callee, index) => {
        const method = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '';
        if (callee.kind === 'drizzle-builder' && method === 'as' && index === 0) return callee;
        return callee.kind === 'drizzle-db' && method === 'transaction' && index === 0 ? callee : undefined;
      },
    };
  }

  /**
   * 호출 규칙: 테이블 선언 호출, `pgSchema`·`pgTableCreator`·`drizzle()`·`alias()` 호출.
   *
   * @param callee 호출 대상 값
   * @param node 호출 식
   * @returns 값 또는 undefined
   */
  private callRule(callee: OrmValue, node: ts.CallExpression): OrmValue | undefined {
    const table = this.tablesByCall.get(node);
    if (table !== undefined) return tableValue(table);
    if (callee.kind !== 'external' || !isDrizzleModule(callee.module)) return undefined;
    if (schemaFactories.has(callee.name)) return { kind: 'drizzle-schema', schema: literalArgument(node.arguments[0], this.evaluator) };
    if (creatorFactories.has(callee.name)) return { kind: 'drizzle-creator', rename: renameFunction(node.arguments[0]) };
    if (aliasFactories.has(callee.name) && node.arguments[0] !== undefined) {
      const aliased = this.evaluator.valueOf(node.arguments[0]);
      return aliased.kind === 'drizzle-table' ? aliased : undefined;
    }
    if (callee.name === 'drizzle') return { kind: 'drizzle-db', schema: drizzleSchemaOption(node, this.evaluator) };
    return undefined;
  }

  /**
   * 호출 하나가 테이블 선언·관계 설정이면 기록한다.
   *
   * @param call 호출 식
   */
  private discoverCall(call: ts.CallExpression): void {
    const callee = this.evaluator.valueOf(call.expression);
    if (callee.kind === 'external' && isDrizzleModule(callee.module) && callee.name === 'relations') {
      this.relationCalls.push(call);
      return;
    }
    const target = this.tableTarget(call, callee);
    if (target !== undefined) this.tablesByCall.set(call, this.buildTable(call, target));
  }

  /**
   * 호출이 테이블 선언이면 스키마와 이름 변환을 돌려준다.
   *
   * @param call 호출 식
   * @param callee 호출 대상 값
   * @returns 선언 대상 또는 undefined
   */
  private tableTarget(call: ts.CallExpression, callee: OrmValue): TableTarget | undefined {
    if (callee.kind === 'external' && tableFactories.get(callee.module)?.has(callee.name) === true) {
      return { schema: undefined, rename: (name) => name, dynamicSchema: false };
    }
    if (callee.kind === 'drizzle-creator') return { schema: undefined, rename: callee.rename, dynamicSchema: false };
    const expression = call.expression;
    if (!ts.isPropertyAccessExpression(expression) || !schemaTableMethods.has(expression.name.text)) return undefined;
    const owner = this.evaluator.valueOf(expression.expression);
    if (owner.kind !== 'drizzle-schema') return undefined;
    return { schema: owner.schema, rename: (name) => name, dynamicSchema: owner.schema === undefined };
  }

  /**
   * 테이블 선언을 만든다.
   *
   * @param call 선언 호출
   * @param target 스키마·이름 변환
   * @returns 테이블
   */
  private buildTable(call: ts.CallExpression, target: TableTarget): DrizzleTable {
    const [nameArgument, columnsArgument] = call.arguments;
    const written = literalArgument(nameArgument, this.evaluator);
    const renamed = written === undefined || target.rename === undefined ? undefined : target.rename(written);
    const table: TableName = renamed === undefined || target.dynamicSchema
      ? { channel: dynamicChannel(call.getText()), dynamic: true }
      : { channel: qualifiedChannel(target.schema, renamed), dynamic: false };
    const columns = new Map<string, OrmColumn>();
    if (columnsArgument !== undefined) this.readColumns(columnsArgument, columns, 0);
    return {
      table, columns, call,
      symbol: declarationName(call) ?? written ?? '<table>', node: nameArgument ?? call,
    };
  }

  /**
   * 컬럼 정의 인자(객체 리터럴, `(t) => ({…})`, 스프레드)를 읽는다.
   *
   * @param argument 컬럼 인자
   * @param columns 키 → 컬럼(추가된다)
   * @param depth 스프레드를 따라간 깊이
   */
  private readColumns(argument: ts.Expression, columns: Map<string, OrmColumn>, depth: number): void {
    const object = this.columnObject(argument);
    if (object === undefined || depth > 4) {
      bump(this.counts.unreadableDeclarations, DRIZZLE);
      return;
    }
    for (const property of object.properties) {
      if (ts.isSpreadAssignment(property)) {
        this.readColumns(property.expression, columns, depth + 1);
        continue;
      }
      const key = property.name === undefined ? undefined : propertyNameText(property.name);
      const builder = columnBuilder(property);
      if (key === undefined || builder === undefined) {
        bump(this.counts.unreadableDeclarations, DRIZZLE);
        continue;
      }
      columns.set(key, { key, column: this.columnName(key, builder), node: property.name ?? property });
    }
  }

  /**
   * 컬럼 인자의 객체 리터럴을 찾는다(화살표 함수 본문, 같은 프로젝트 const 포함).
   *
   * @param argument 컬럼 인자
   * @returns 객체 리터럴 또는 undefined
   */
  private columnObject(argument: ts.Expression): ts.ObjectLiteralExpression | undefined {
    const inner = unwrap(argument);
    if (ts.isObjectLiteralExpression(inner)) return inner;
    if (ts.isArrowFunction(inner) && !ts.isBlock(inner.body)) return this.columnObject(inner.body);
    const value = this.evaluator.valueOf(inner);
    return value.kind === 'object' ? value.node : undefined;
  }

  /**
   * 컬럼 빌더 호출의 DB 컬럼 이름이다.
   *
   * @param key 객체 키
   * @param builder 빌더 뿌리 호출(`text('name')`)
   * @returns 컬럼 이름. casing을 확정하지 못한 키 이름 컬럼이면 undefined
   */
  private columnName(key: string, builder: ts.CallExpression): string | undefined {
    const [first] = builder.arguments;
    if (first === undefined || ts.isObjectLiteralExpression(unwrap(first)) || isNullish(first)) return this.keyColumn(key);
    const value = this.evaluator.valueOf(first);
    if (value.kind !== 'string') {
      bump(this.counts.unreadableDeclarations, DRIZZLE);
      return undefined;
    }
    const named = value.value.length > 0 ? value.value : this.keyColumn(key);
    // 이름 인자가 `undefined`일 수 있으면(`text(flag ? 'old' : void 0)`) Drizzle은 그때 객체 키를 이름으로 쓴다. 두 이름이 다르면
    // 어느 쪽인지 모른다. 예전에는 nullish 갈래를 빼고 읽은 값으로 확정해 실제 `live` 열을 `old`로 냈다(재검토 5차 H8).
    if (!this.evaluator.mayBeNullish(first) || named === this.keyColumn(key)) return named;
    bump(this.counts.unreadableDeclarations, DRIZZLE);
    return undefined;
  }

  /**
   * 키 이름 컬럼의 DB 이름이다(casing 적용).
   *
   * @param key 객체 키
   * @returns 컬럼 이름 또는 undefined(casing 미확정)
   */
  private keyColumn(key: string): string | undefined {
    if (this.casing === undefined) return undefined;
    if (this.casing === 'snake_case') return toSnakeCase(key);
    if (this.casing === 'camelCase') return toCamelCase(key);
    return key;
  }

  /**
   * 프로젝트의 casing 옵션을 정한다: 모든 `drizzle()` 호출과 `drizzle.config.*`의 `casing`이 한 값이면 그 값.
   *
   * @param calls 모든 호출 식
   * @param modules 소스 모듈
   * @returns casing 또는 undefined(여럿·비리터럴)
   */
  private projectCasing(calls: readonly ts.CallExpression[], modules: readonly SourceModule[]): Casing | undefined {
    const observed = new Set<Casing | 'unknown'>();
    for (const call of calls) {
      const callee = this.evaluator.valueOf(call.expression);
      if (callee.kind === 'external' && isDrizzleModule(callee.module) && callee.name === 'drizzle') {
        observed.add(casingOption(drizzleOptions(call, this.evaluator), this.evaluator));
      }
    }
    for (const module of modules) {
      if (basename(module.path).startsWith('drizzle.config.')) observed.add(configCasing(module, this.evaluator));
    }
    this.evaluator.resetCache();
    if (observed.size === 0) return 'none';
    const [only] = observed;
    if (observed.size === 1 && only !== 'unknown') return only;
    this.counts.namingUnverified.add(`${DRIZZLE}: the casing option differs across drizzle() calls or drizzle.config, or is not a literal; key-named columns are not emitted`);
    return undefined;
  }

  /**
   * 스키마 값의 테이블을 모은다. 모듈 이름공간, 객체 리터럴(스프레드·축약 속성)을 따라간다.
   *
   * @param value 스키마 값
   * @param tables 키 → 테이블(추가된다)
   * @param depth 깊이
   * @returns 스키마를 풀었으면 true
   */
  private collectSchemaTables(value: OrmValue, tables: Map<string, DrizzleTable>, depth: number): boolean {
    if (depth > 4) return false;
    if (value.kind === 'module') {
      for (const [name, origin] of this.evaluator.binder.exportsOf(value.sourceFile)) {
        const member = this.evaluator.originValue(origin, value.sourceFile);
        if (member.kind === 'drizzle-table') tables.set(name, member.table);
      }
      return true;
    }
    if (value.kind !== 'object') return false;
    for (const property of value.node.properties) {
      if (ts.isSpreadAssignment(property)) {
        if (!this.collectSchemaTables(this.evaluator.valueOf(property.expression), tables, depth + 1)) return false;
        continue;
      }
      const key = property.name === undefined ? undefined : propertyNameText(property.name);
      // 선언 뒤에 바뀌는 키(`schema.row = other`)는 리터럴의 값을 믿지 않는다.
      if (key !== undefined && this.evaluator.propertyOf(value.node, key) === null) return false;
      const member = ts.isPropertyAssignment(property) ? this.evaluator.valueOf(property.initializer)
        : ts.isShorthandPropertyAssignment(property) ? this.evaluator.valueOf(property.name) : UNKNOWN;
      if (key === undefined) continue;
      if (member.kind === 'drizzle-table') {
        tables.set(key, member.table);
        continue;
      }
      // 뒤의 값이 앞의 키를 덮는다(`{ ...{ row }, row: choice }`): 모르는 값이면 그 키가 어느 테이블인지 모르고, 테이블이 아닌
      // 값이면 그 키는 테이블이 아니다. 예전에는 앞에서 넣은 테이블을 그대로 뒀다.
      if (!tables.has(key)) continue;
      if (member.kind === 'unknown') return false;
      tables.delete(key);
    }
    return true;
  }

  /**
   * 테이블을 담은 변수 이름 → 테이블 표다. 같은 이름이 여럿이면 뺀다(추측하지 않는다).
   *
   * @returns 이름 → 테이블
   */
  private exportNameIndex(): ReadonlyMap<string, DrizzleTable> {
    const byName = new Map<string, DrizzleTable | null>();
    for (const table of this.tablesByCall.values()) {
      const name = declarationName(table.call);
      if (name !== undefined) byName.set(name, byName.has(name) ? null : table);
    }
    return new Map([...byName].filter((entry): entry is [string, DrizzleTable] => entry[1] !== null));
  }

  /**
   * 관계 설정 콜백이 돌려주는 객체의 키 → 대상 테이블을 읽는다.
   *
   * @param config 콜백(`({ one, many }) => ({…})`)
   * @param result 키 → 대상(추가된다)
   */
  private readRelationConfig(config: ts.Expression, result: Map<string, DrizzleTable>): void {
    const fn = unwrap(config);
    if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return;
    const body = ts.isBlock(fn.body) ? returnedObject(fn.body) : unwrap(fn.body);
    if (body === undefined || !ts.isObjectLiteralExpression(body)) return;
    for (const property of body.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const key = propertyNameText(property.name);
      const target = relationTarget(property.initializer);
      const value = target === undefined ? UNKNOWN : this.evaluator.valueOf(target);
      if (key !== undefined && value.kind === 'drizzle-table') result.set(key, value.table);
    }
  }
}

/** 테이블 선언의 스키마·이름 변환이다. */
interface TableTarget {
  readonly schema: string | undefined;
  /** 이름 변환(정적으로 풀지 못하면 undefined → dynamic)이다. */
  readonly rename: ((name: string) => string) | undefined;
  /** 스키마 이름이 리터럴이 아닌지 여부다. */
  readonly dynamicSchema: boolean;
}

/**
 * 테이블을 값으로 감싼다.
 *
 * @param table 테이블 또는 undefined
 * @returns 값 또는 undefined
 */
function tableValue(table: DrizzleTable | undefined): OrmValue | undefined {
  return table === undefined ? undefined : { kind: 'drizzle-table', table };
}

/** 관계형 쿼리를 쓸 수 있는 Drizzle 데이터베이스·트랜잭션 타입 이름 꼴이다. */
const databaseTypePattern = /(Database|Transaction)$/u;

/**
 * 타입 참조가 Drizzle 데이터베이스 타입(`NodePgDatabase<typeof schema>`, `DrizzleD1Database`)이면 값을 만든다.
 *
 * @param target 타입 이름의 값
 * @param node 타입 참조
 * @returns 값 또는 undefined
 */
function drizzleDatabaseType(target: OrmValue | { readonly kind: 'global' }, node: ts.TypeReferenceNode): OrmValue | undefined {
  if (target.kind !== 'external' || !isDrizzleModule(target.module) || !databaseTypePattern.test(target.name)) return undefined;
  const schema = node.typeArguments?.find((argument) => ts.isTypeQueryNode(argument));
  return { kind: 'drizzle-db', schema };
}

/** 지역 별칭의 초기값을 따라가는 최대 깊이다. */
const MAX_ALIAS_DEPTH = 8;

/**
 * 변수 선언·구조 분해 원소가 값을 받는 식이다(`const s = opts.schema`의 `opts.schema`, `const { schema } = opts`의 `opts`).
 *
 * @param declaration 선언
 * @returns 값을 받는 식, 없으면 undefined
 */
function bindingSource(declaration: ts.Declaration): ts.Expression | undefined {
  let current: ts.Node = declaration;
  while (ts.isBindingElement(current)) current = current.parent.parent;
  return ts.isVariableDeclaration(current) ? current.initializer : undefined;
}

/**
 * `drizzle(client, options)`·`drizzle({ client, … })`의 옵션 객체다. 식별자는 값으로 따라간다. 둘째 인자는 늘 옵션이므로
 * 객체로 읽지 못하면 "옵션 없음"이 아니라 모름이다(`let opts = {…}; opts = {…}; drizzle(client, opts)`). 인자가 하나면 클라이언트·
 * 연결 문자열일 수 있어 객체로 읽힐 때만 옵션이다.
 *
 * @param call drizzle 호출
 * @param evaluator 평가기
 * @returns 옵션 객체, undefined(옵션 없음), 또는 `'unknown'`(줬지만 읽지 못함)
 */
function drizzleOptions(call: ts.CallExpression, evaluator: OrmEvaluator): ts.ObjectLiteralExpression | undefined | 'unknown' {
  const [first, second] = call.arguments;
  if (second !== undefined) return objectOf(second, evaluator) ?? 'unknown';
  if (first === undefined) return undefined;
  return objectOf(first, evaluator) ?? (holdsObjectLiteral(first, evaluator) ? 'unknown' : undefined);
}

/**
 * 식이 객체 리터럴을 받은 적이 있는 변수인지 본다(`let opts = { client, schema }; opts = { … }`). 그런 변수를 하나뿐인 인자로
 * 주면 클라이언트가 아니라 읽지 못한 옵션 객체다. 다른 변수를 옮겨 담은 변수(`const cfg = opts`)는 그 변수로 다시 따진다 —
 * 예전에는 한 번 옮겨 담으면 "옵션 없음"으로 읽었다(재검토 3차 H9). 갈래로 고른 값도 갈래마다 본다:
 * `const opts = flag ? { client, schema } : undefined; drizzle(opts!)`의 `opts`는 옵션 객체일 수 있다. 예전에는 변수의 초기값이
 * 객체 리터럴 그 자체일 때만 알아보아 이 호출을 "옵션 없음"으로 읽고 export 이름으로 대신했다(재검토 6차 H9).
 *
 * @param expression 식
 * @param evaluator 평가기
 * @returns 그런 변수면 true
 */
function holdsObjectLiteral(expression: ts.Expression, evaluator: OrmEvaluator): boolean {
  return candidateValues(expression, evaluator).some((candidate) => ts.isObjectLiteralExpression(candidate));
}

/**
 * 식의 값이 하나로 정해지지 않았거나, 적혀 있는 객체인데 읽지 못한 것인지 본다: 값 후보({@link candidateValues})가 둘 이상이거나
 * 객체 리터럴이면 그렇다. 출처가 보이지 않는 값 하나(호출 결과, 매개변수, import)는 아니다.
 *
 * @param expression 식
 * @param evaluator 평가기
 * @returns 정해지지 않았으면 true
 */
function isUndecidedValue(expression: ts.Expression, evaluator: OrmEvaluator): boolean {
  const candidates = candidateValues(expression, evaluator);
  return candidates.length > 1 || candidates.some((candidate) => ts.isObjectLiteralExpression(candidate));
}

/**
 * 식이 가질 수 있는 값 식을 모은다. 괄호·단언·`await`를 벗기고, 조건식·`??`·`||`·`&&`의 갈래, 변수의 초기값과 단순 대입값,
 * 객체 리터럴에 적힌 속성(`opts.schema`)을 따라간다. 더 따라갈 수 없는 식(리터럴, 호출, 매개변수, import)이 후보다.
 * `const opts = flag ? { client, schema } : undefined; drizzle(opts!)`와 `{ schema: opts.schema }`처럼 한 번 옮겨 담거나 속성으로
 * 꺼낸 값도 어느 갈래에 객체가 적혀 있는지 알아보는 데 쓴다.
 *
 * @param expression 식
 * @param evaluator 평가기
 * @returns 값 후보 식 목록
 */
function candidateValues(expression: ts.Expression, evaluator: OrmEvaluator): ts.Expression[] {
  const found: ts.Expression[] = [];
  collectCandidateValues(expression, evaluator, 0, found);
  return found;
}

/**
 * {@link candidateValues}의 재귀 본문이다.
 *
 * @param expression 식
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @param found 후보를 모으는 목록(갱신된다)
 */
function collectCandidateValues(expression: ts.Expression, evaluator: OrmEvaluator, depth: number, found: ts.Expression[]): void {
  let node = unwrap(expression);
  while (ts.isAwaitExpression(node)) node = unwrap(node.expression);
  const follow = (next: ts.Expression): void => collectCandidateValues(next, evaluator, depth + 1, found);
  if (depth > MAX_ALIAS_DEPTH || found.length > MAX_CANDIDATE_VALUES) {
    found.push(node);
    return;
  }
  if (ts.isConditionalExpression(node)) {
    follow(node.whenTrue);
    follow(node.whenFalse);
    return;
  }
  if (ts.isBinaryExpression(node) && isUndecidedChoice(node)) {
    follow(node.left);
    follow(node.right);
    return;
  }
  const sources = ts.isIdentifier(node) ? variableValues(node, evaluator)
    : ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? memberValues(node, evaluator, depth) : [];
  if (sources.length === 0) found.push(node);
  else for (const source of sources) follow(source);
}

/** 값 후보를 모으다 멈추는 개수다(갈래가 곱으로 느는 식을 끝까지 펼치지 않는다). */
const MAX_CANDIDATE_VALUES = 64;

/**
 * 식별자가 가리키는 변수의 초기값과 단순 대입값이다.
 *
 * @param identifier 식별자
 * @param evaluator 평가기
 * @returns 값 식 목록(변수 선언이 아니거나 값이 없으면 빈 목록)
 */
function variableValues(identifier: ts.Identifier, evaluator: OrmEvaluator): ts.Expression[] {
  const origin = evaluator.binder.originOf(identifier);
  const declaration = origin.kind === 'declaration' ? origin.declaration : undefined;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return [];
  const symbol = evaluator.binder.declaredSymbol(declaration);
  const assigned = symbol === undefined ? [] : evaluator.binder.writes.writes(symbol)?.assignments ?? [];
  return [...(declaration.initializer === undefined ? [] : [declaration.initializer]), ...assigned.map((assignment) => assignment.right)];
}

/**
 * 속성 접근이 꺼낼 수 있는 값 식이다: 소유 객체의 값 후보 가운데 객체 리터럴에 적힌 그 속성의 값이다. 리터럴에 그 속성이 없으면
 * (전개에 가려졌을 수 있다) 그 리터럴 자체를 후보로 남긴다 — 객체가 적혀 있는데 읽지 못한 것이다.
 *
 * @param access 속성 접근
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 값 식 목록(소유 객체에 객체 리터럴이 없으면 빈 목록)
 */
function memberValues(access: ts.PropertyAccessExpression | ts.ElementAccessExpression, evaluator: OrmEvaluator, depth: number): ts.Expression[] {
  const name = ts.isPropertyAccessExpression(access) ? access.name.text
    : ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined;
  if (name === undefined) return [];
  const owners: ts.Expression[] = [];
  collectCandidateValues(access.expression, evaluator, depth + 1, owners);
  const literals = owners.filter(ts.isObjectLiteralExpression);
  if (literals.length === 0) return [];
  // 객체가 아닌 갈래(`undefined`)에서는 속성을 읽을 수 없으므로 객체 리터럴인 갈래만 따라간다.
  return literals.map((literal) => objectMember(literal, name) ?? literal);
}

/**
 * 식이 객체 리터럴(또는 그것을 담은 const)이면 돌려준다.
 *
 * @param expression 식
 * @param evaluator 평가기
 * @returns 객체 리터럴 또는 undefined
 */
function objectOf(expression: ts.Expression, evaluator: OrmEvaluator): ts.ObjectLiteralExpression | undefined {
  const inner = unwrap(expression);
  if (ts.isObjectLiteralExpression(inner)) return inner;
  const value = evaluator.valueOf(inner);
  return value.kind === 'object' ? value.node : undefined;
}

/**
 * `drizzle()` 옵션의 `schema` 식이다.
 *
 * @param call drizzle 호출
 * @param evaluator 평가기
 * @returns 스키마 식 또는 undefined
 */
function drizzleSchemaOption(call: ts.CallExpression, evaluator: OrmEvaluator): ts.Expression | undefined | 'unknown' {
  const options = drizzleOptions(call, evaluator);
  if (options === undefined || options === 'unknown') return options;
  // 뒤의 속성·전개가 앞을 덮는 순서로 읽는다. 풀지 못한 전개가 가리거나 선언 뒤의 쓰기가 바꿀 수 있으면 `schema`를 모른다 —
  // "스키마 없음"으로 읽으면 export 이름이 같은 다른 테이블로 확정하게 된다.
  const schema = evaluator.propertyOf(options, 'schema');
  return schema === null ? 'unknown' : schema;
}

/**
 * 옵션 객체의 `casing` 값이다.
 *
 * @param options 옵션 객체, undefined(옵션 없음), 또는 `'unknown'`(읽지 못한 옵션)
 * @param evaluator 평가기
 * @returns casing 또는 `unknown`(읽지 못한 옵션·풀지 못한 스프레드·비리터럴·모르는 값)
 */
function casingOption(options: ts.ObjectLiteralExpression | undefined | 'unknown', evaluator: OrmEvaluator): Casing | 'unknown' {
  if (options === undefined) return 'none';
  if (options === 'unknown') return 'unknown';
  const member = evaluator.propertyOf(options, 'casing');
  if (member === null) return 'unknown';
  if (member === undefined) return 'none';
  const value = evaluator.valueOf(member);
  if (value.kind !== 'string') return 'unknown';
  return value.value === 'snake_case' || value.value === 'camelCase' ? value.value : 'unknown';
}

/**
 * `drizzle.config.*`의 기본 내보내기(`defineConfig({…})`·객체)의 casing이다.
 *
 * @param module 설정 모듈
 * @param evaluator 평가기
 * @returns casing 또는 unknown
 */
function configCasing(module: SourceModule, evaluator: OrmEvaluator): Casing | 'unknown' {
  const target = module.exports.get('default');
  if (target === undefined || target.kind === 'reexport') return 'none';
  let expression: ts.Expression | undefined = target.kind === 'expression' ? target.expression : undefined;
  if (target.kind === 'local') {
    const value = evaluator.binder.exportsOf(module.sourceFile).get('default');
    expression = value?.kind === 'declaration' && ts.isVariableDeclaration(value.declaration) ? value.declaration.initializer : undefined;
  }
  const inner = expression === undefined ? undefined : unwrap(expression);
  const options = inner !== undefined && ts.isCallExpression(inner) ? inner.arguments[0] : inner;
  return casingOption(options === undefined ? undefined : objectOf(options, evaluator), evaluator);
}

/**
 * 인자가 정적으로 풀리는 문자열이면 값을 돌려준다.
 *
 * @param argument 인자 식
 * @param evaluator 평가기
 * @returns 문자열 또는 undefined
 */
function literalArgument(argument: ts.Expression | undefined, evaluator: OrmEvaluator): string | undefined {
  if (argument === undefined) return undefined;
  const value = evaluator.valueOf(argument);
  return value.kind === 'string' ? value.value : undefined;
}

/**
 * `pgTableCreator((name) => \`p_${name}\`)`의 이름 변환을 정적으로 만든다. 템플릿·`+` 연결에 매개변수와
 * 문자열 리터럴만 있을 때만 푼다.
 *
 * @param argument 생성기 인자
 * @returns 변환 함수 또는 undefined
 */
function renameFunction(argument: ts.Expression | undefined): ((name: string) => string) | undefined {
  const fn = argument === undefined ? undefined : unwrap(argument);
  if (fn === undefined || (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn))) return undefined;
  const [parameter] = fn.parameters;
  const body = ts.isBlock(fn.body) ? returnedExpression(fn.body) : fn.body;
  if (parameter === undefined || !ts.isIdentifier(parameter.name) || body === undefined) return undefined;
  const pieces = concatenationPieces(unwrap(body), parameter.name.text);
  return pieces === undefined ? undefined : (name) => pieces.map((piece) => piece ?? name).join('');
}

/**
 * 문자열 연결 식을 조각(리터럴 문자열, 매개변수 자리는 null)으로 나눈다.
 *
 * @param expression 식
 * @param parameter 매개변수 이름
 * @returns 조각 목록 또는 undefined(다른 식이 섞임)
 */
function concatenationPieces(expression: ts.Expression, parameter: string): (string | null)[] | undefined {
  if (ts.isIdentifier(expression)) return expression.text === parameter ? [null] : undefined;
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (ts.isTemplateExpression(expression)) {
    const pieces: (string | null)[] = [expression.head.text];
    for (const span of expression.templateSpans) {
      if (!ts.isIdentifier(span.expression) || span.expression.text !== parameter) return undefined;
      pieces.push(null, span.literal.text);
    }
    return pieces;
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = concatenationPieces(unwrap(expression.left), parameter);
    const right = concatenationPieces(unwrap(expression.right), parameter);
    return left === undefined || right === undefined ? undefined : [...left, ...right];
  }
  return undefined;
}

/**
 * 블록 본문이 `return` 문 하나뿐일 때 그 식이다. 앞에 다른 문장이 있으면(`if (…) return a; return b;`) 먼저 끝나는
 * 갈래가 있을 수 있어 마지막 `return`만으로 이름을 확정하지 않는다.
 *
 * @param body 함수 본문
 * @returns return 식 또는 undefined
 */
function returnedExpression(body: ts.Block): ts.Expression | undefined {
  const [statement] = body.statements;
  return body.statements.length === 1 && statement !== undefined && ts.isReturnStatement(statement) ? statement.expression : undefined;
}

/**
 * 블록 본문이 돌려주는 객체 리터럴이다.
 *
 * @param body 함수 본문
 * @returns 객체 리터럴 식 또는 undefined
 */
function returnedObject(body: ts.Block): ts.Expression | undefined {
  const expression = returnedExpression(body);
  return expression === undefined ? undefined : unwrap(expression);
}

/**
 * 컬럼 속성의 빌더 뿌리 호출(`text('name').notNull()`의 `text('name')`)이다.
 *
 * @param property 객체 멤버
 * @returns 뿌리 호출 또는 undefined
 */
function columnBuilder(property: ts.ObjectLiteralElementLike): ts.CallExpression | undefined {
  if (!ts.isPropertyAssignment(property)) return undefined;
  let current = unwrap(property.initializer);
  while (ts.isCallExpression(current) && ts.isPropertyAccessExpression(current.expression)
    && ts.isCallExpression(unwrap(current.expression.expression))) {
    current = unwrap(current.expression.expression);
  }
  return ts.isCallExpression(current) ? current : undefined;
}

/**
 * 관계 값(`one(users, {...})`·`many(posts)`·`r.one(users)`)의 대상 테이블 식이다.
 *
 * @param initializer 관계 값 식
 * @returns 대상 식 또는 undefined
 */
function relationTarget(initializer: ts.Expression): ts.Expression | undefined {
  const call = unwrap(initializer);
  if (!ts.isCallExpression(call)) return undefined;
  const callee = call.expression;
  const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
  return name === 'one' || name === 'many' ? call.arguments[0] : undefined;
}

/**
 * 선언 호출을 담은 변수 이름(`const users = pgTable(…)`)이다.
 *
 * @param call 선언 호출
 * @returns 변수 이름 또는 undefined
 */
export function declarationName(call: ts.Expression): string | undefined {
  let current: ts.Node = call;
  while (ts.isCallExpression(current.parent) || ts.isPropertyAccessExpression(current.parent)
    || ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isSatisfiesExpression(current.parent)) {
    current = current.parent;
  }
  const parent = current.parent;
  return parent !== undefined && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) ? parent.name.text : undefined;
}

/**
 * Drizzle `toSnakeCase`의 포트다(`casing.js`).
 *
 * @param input 키
 * @returns snake_case 이름
 */
export function toSnakeCase(input: string): string {
  const words = input.replace(/['’]/gu, '').match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/gu) ?? [];
  return words.map((word) => word.toLowerCase()).join('_');
}

/**
 * Drizzle `toCamelCase`의 포트다(`casing.js`).
 *
 * @param input 키
 * @returns camelCase 이름
 */
export function toCamelCase(input: string): string {
  const words = input.replace(/['’]/gu, '').match(/[\da-z]+|[A-Z]+(?![a-z])|[A-Z][\da-z]+/gu) ?? [];
  return words.reduce((result, word, index) => result + (index === 0 ? word.toLowerCase() : `${word[0]!.toUpperCase()}${word.slice(1)}`), '');
}

/**
 * 여러 갈래 중 하나가 값이 되는 식인지 본다(`a ?? b`, `a || b`, `a && b`, `flag ? a : b`).
 *
 * @param node 껍질을 벗긴 식
 * @returns 맞으면 true
 */
function isUndecidedChoice(node: ts.Expression): boolean {
  if (ts.isConditionalExpression(node)) return true;
  if (!ts.isBinaryExpression(node)) return false;
  const kind = node.operatorToken.kind;
  return kind === ts.SyntaxKind.QuestionQuestionToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.AmpersandAmpersandToken;
}
