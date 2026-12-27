/**
 * TypeORM 엔터티 선언과 DataSource 이름 옵션을 모으고, TypeORM 값 판정 규칙을 제공한다.
 *
 * 이름 규칙(typeorm 1.1.1·0.3.31 `naming-strategy/DefaultNamingStrategy.js`·`util/StringUtils.js`로 확인):
 *
 * - 테이블: `@Entity('name')`·`@Entity({ name })` 값, 없으면 `snakeCase(클래스 이름)`(`tableName`).
 *   DataSource `entityPrefix`가 앞에 붙는다(`prefixTableName`). `@ChildEntity`는 부모 엔터티 테이블이다.
 * - 컬럼: 데코레이터 옵션 `name`, 없으면 속성 이름 그대로(`columnName`). 임베디드는
 *   `camelCase(접두사들.join('_')) + titleCase(이름)`.
 * - 조인 컬럼(`@ManyToOne`, `@JoinColumn`이 붙은 `@OneToOne`): `camelCase(속성 + '_' + 대상 주 키 속성)`
 *   (`joinColumnName`).
 * - 조인 테이블(`@JoinTable`): `snakeCase(소유 테이블 + '_' + 속성 + '_' + 대상 테이블)`(`joinTableName`, 접두사 전
 *   이름), 컬럼은 `camelCase(테이블 + '_' + 주 키 컬럼)`(`joinTableColumnName`). 같은 이름이면 `_1`·`_2`가 붙는다.
 * - 사용자 `namingStrategy`가 보이면 명시 이름만 확정하고 나머지는 dynamic·생략한다(`orm-naming-unverified:`).
 */

import ts from 'typescript';

import type { SourceModule } from '../source-module.ts';
import { dynamicChannel } from '../relation-facts.ts';
import { bump, type OrmCounts, unwrap, walk } from './orm-facts.ts';
import { type OrmColumn, qualifiedChannel, type TableName, type TypeormEntity, type TypeormRelation } from './orm-model.ts';
import { type OrmEvaluator, type OrmValue, type OrmValueRules, propertyNameText } from './orm-values.ts';

/** 표면 이름이다. */
export const TYPEORM = 'typeorm';

/** 엔터티를 선언하는 클래스 데코레이터다. */
const entityDecorators: ReadonlySet<string> = new Set(['Entity', 'ViewEntity', 'ChildEntity']);

/** 컬럼을 선언하는 속성 데코레이터다. */
const columnDecorators: ReadonlySet<string> = new Set([
  'Column', 'PrimaryColumn', 'PrimaryGeneratedColumn', 'CreateDateColumn', 'UpdateDateColumn', 'DeleteDateColumn',
  'VersionColumn', 'ViewColumn',
]);

/** 주 키 컬럼 데코레이터다. */
const primaryDecorators: ReadonlySet<string> = new Set(['PrimaryColumn', 'PrimaryGeneratedColumn']);

/** 관계 데코레이터 → 종류다. */
const relationDecorators: ReadonlyMap<string, TypeormRelation['kind']> = new Map([
  ['ManyToOne', 'many-to-one'], ['OneToOne', 'one-to-one'], ['OneToMany', 'one-to-many'], ['ManyToMany', 'many-to-many'],
]);

/** DataSource 수준 이름 옵션이다. */
interface NamingOptions {
  readonly custom: boolean;
  /** 테이블 이름 접두사다. undefined면 비리터럴이라 모든 테이블 이름이 dynamic이다. */
  readonly prefix: string | undefined;
  readonly schema: string | undefined;
}

/** 임베디드를 펼치는 깊이 상한이다. 순환하지 않는 긴 임베드 사슬은 이 깊이까지 따라간다. */
const MAX_EMBEDDED_DEPTH = 16;

/** 스키마 이름을 받는 드라이버(`buildTableName`이 스키마를 붙인다)다. */
const schemaDrivers: ReadonlySet<string> = new Set(['postgres', 'cockroachdb', 'mssql', 'sap', 'oracle', 'aurora-postgres']);

/** TypeORM 선언 목록이다. */
export class TypeormCatalog {
  /** 평가기다. */
  private readonly evaluator: OrmEvaluator;
  /** 계수다. */
  private readonly counts: OrmCounts;
  /** 클래스 → 엔터티다. */
  private readonly entities = new Map<ts.ClassLikeDeclaration, TypeormEntity>();
  /** 엔터티 클래스 → 선언 데코레이터 이름이다. */
  private readonly pending = new Map<ts.ClassLikeDeclaration, { readonly kind: string; readonly call: ts.CallExpression }>();
  /** 데코레이터 호출 → 옵션 객체 메모다(읽지 못한 인자를 한 번만 센다). */
  private readonly optionsMemo = new Map<ts.CallExpression, ts.ObjectLiteralExpression | undefined | null>();
  /** DataSource 이름 옵션이다. */
  private naming: NamingOptions = { custom: false, prefix: '', schema: undefined };
  /**
   * 이름 옵션을 확정했는지 여부다. 수집 중 평가(호출 사슬 등)가 엔터티를 먼저 만들면 접두사가 빠지므로,
   * 확정 전에는 엔터티를 만들지 않는다.
   */
  private ready = false;

  /**
   * @param evaluator 평가기
   * @param counts 계수
   */
  constructor(evaluator: OrmEvaluator, counts: OrmCounts) {
    this.evaluator = evaluator;
    this.counts = counts;
  }

  /** 모든 엔터티다(발견 순). */
  get all(): readonly TypeormEntity[] {
    return [...this.entities.values()];
  }

  /**
   * DataSource 옵션과 엔터티 클래스를 모은다.
   *
   * @param modules 소스 모듈
   */
  discover(modules: readonly SourceModule[]): void {
    const optionObjects: (ts.Expression | undefined)[] = [];
    for (const module of modules) {
      walk(module.sourceFile, (node) => {
        if (ts.isClassLike(node)) this.noteEntityClass(node);
        else if (ts.isCallExpression(node) || ts.isNewExpression(node)) this.noteDataSource(node, optionObjects);
      });
    }
    this.naming = this.namingOptions(optionObjects);
    this.ready = true;
    this.evaluator.resetCache();
    for (const declaration of [...this.pending.keys()]) this.entityOf(declaration);
  }

  /**
   * 클래스의 엔터티다(부모 엔터티를 먼저 만든다).
   *
   * @param declaration 클래스
   * @returns 엔터티 또는 undefined
   */
  entityOf(declaration: ts.ClassLikeDeclaration): TypeormEntity | undefined {
    const built = this.entities.get(declaration);
    if (built !== undefined || !this.ready) return built;
    const marker = this.pending.get(declaration);
    if (marker === undefined) return undefined;
    this.pending.delete(declaration);
    const entity = this.buildEntity(declaration, marker.kind, marker.call);
    this.entities.set(declaration, entity);
    return entity;
  }

  /**
   * 관계의 대상 엔터티다.
   *
   * @param relation 관계
   * @returns 엔터티 또는 undefined
   */
  targetOf(relation: TypeormRelation): TypeormEntity | undefined {
    if (relation.target === undefined) return undefined;
    const value = this.evaluator.valueOf(relation.target);
    return value.kind === 'typeorm-entity' ? value.entity : this.entityByName(relation.target);
  }

  /**
   * 엔터티의 조인 컬럼 이름들이다(`@ManyToOne`, `@JoinColumn`이 붙은 `@OneToOne`).
   *
   * @param entity 소유 엔터티
   * @param property 관계 속성 이름
   * @returns DB 컬럼 이름들(확정하지 못하면 빈 목록)
   */
  joinColumns(entity: TypeormEntity, property: string): string[] {
    const relation = entity.relations.get(property);
    if (relation === undefined || !ownsJoinColumn(relation)) return [];
    const configured = this.joinColumnOptions(relation.joinColumn);
    if (configured === null) return [];
    if (configured.length === 0) return this.derivedJoinColumns(relation, property, undefined);
    return configured.flatMap((options) => this.joinColumnNames(relation, property, options));
  }

  /**
   * `@JoinColumn` 옵션 하나의 컬럼 이름들이다. 명시 이름·참조 속성을 읽지 못하면 기본 이름으로 넘어가지 않고 비운다.
   *
   * @param relation 관계
   * @param property 관계 속성 이름
   * @param options 옵션 객체
   * @returns 컬럼 이름들(확정하지 못하면 빈 목록)
   */
  private joinColumnNames(relation: TypeormRelation, property: string, options: ts.ObjectLiteralExpression): string[] {
    const explicit = this.stringOption(options, 'name');
    if (explicit === null) return [];
    if (explicit !== undefined) return [explicit];
    const referenced = this.stringOption(options, 'referencedColumnName');
    return referenced === null ? [] : this.derivedJoinColumns(relation, property, referenced);
  }

  /**
   * `@JoinColumn` 옵션 객체들이다(객체 하나 또는 객체 배열, 옵션을 담은 변수도 따라간다).
   *
   * @param call 데코레이터 호출 또는 undefined
   * @returns 옵션 객체 목록, 읽지 못한 인자가 있으면 null
   */
  private joinColumnOptions(call: ts.CallExpression | undefined): ts.ObjectLiteralExpression[] | null {
    const [first] = call?.arguments ?? [];
    if (first === undefined) return [];
    const inner = unwrap(first);
    const items = ts.isArrayLiteralExpression(inner) ? inner.elements : [inner];
    const objects = items.map((item) => this.optionObject(item));
    return objects.every((object) => object !== undefined) ? objects as ts.ObjectLiteralExpression[] : this.unread();
  }

  /**
   * 식이 가리키는 옵션 객체 리터럴이다(리터럴 또는 그것을 담은 변수·반환값).
   *
   * @param expression 식
   * @returns 객체 리터럴 또는 undefined
   */
  private optionObject(expression: ts.Expression): ts.ObjectLiteralExpression | undefined {
    const inner = unwrap(expression);
    if (ts.isObjectLiteralExpression(inner)) return inner;
    if (ts.isSpreadElement(inner) || ts.isOmittedExpression(inner)) return undefined;
    const value = this.evaluator.valueOf(inner);
    return value.kind === 'object' ? value.node : undefined;
  }

  /**
   * 읽지 못한 선언 부분 하나를 세고 null을 돌려준다. 읽지 못한 이름은 기본 이름으로 추측하지 않는다.
   *
   * @returns null
   */
  private unread(): null {
    bump(this.counts.unreadableDeclarations, TYPEORM);
    this.counts.namingUnverified.add(`${TYPEORM}: some table, column, or join names are set by options that could not be read statically; those names are not emitted and the affected table names are dynamic`);
    return null;
  }

  /**
   * 이름을 주지 않은 조인 컬럼 이름이다(`joinColumnName(속성, 참조 속성)`).
   *
   * @param relation 관계
   * @param property 관계 속성 이름
   * @param referenced 참조 속성(없으면 대상 주 키 전부)
   * @returns 컬럼 이름들(확정하지 못하면 빈 목록)
   */
  private derivedJoinColumns(relation: TypeormRelation, property: string, referenced: string | undefined): string[] {
    const target = this.targetOf(relation);
    if (target === undefined || this.naming.custom) return [];
    const keys = referenced === undefined ? target.primaryKeys : [referenced];
    return keys.map((key) => camelCase(`${property}_${key}`));
  }

  /**
   * `@JoinTable` 조인 테이블의 이름과 컬럼이다.
   *
   * @param entity 소유 엔터티
   * @param property 관계 속성 이름
   * @returns 테이블·컬럼 또는 undefined(조인 테이블 없음·확정 불가)
   */
  joinTable(entity: TypeormEntity, property: string): { readonly table: TableName; readonly columns: string[] } | undefined {
    const relation = entity.relations.get(property);
    if (relation?.kind !== 'many-to-many' || relation.joinTable === undefined) return undefined;
    const target = this.targetOf(relation);
    const options = this.decoratorOptions(relation.joinTable);
    const explicit = options === undefined || options === null ? options : this.stringOption(options, 'name');
    const ownSchema = options === undefined || options === null ? options : this.stringOption(options, 'schema');
    const derived = target?.baseTable === undefined || entity.baseTable === undefined || this.naming.custom
      ? undefined
      : snakeCase(`${entity.baseTable}_${property}_${target.baseTable}`);
    const name = explicit ?? derived;
    if (options === null || explicit === null || ownSchema === null || name === undefined || this.naming.prefix === undefined) {
      return { table: { channel: dynamicChannel(relation.joinTable.getText()), dynamic: true }, columns: [] };
    }
    return { table: { channel: qualifiedChannel(ownSchema ?? entity.schema, this.naming.prefix + name), dynamic: false }, columns: this.joinTableColumns(entity, target, options) };
  }

  /**
   * TypeORM 값 판정 규칙이다.
   *
   * @returns 규칙
   */
  rules(): OrmValueRules {
    return {
      classValue: (node) => entityValue(this.entityOf(node)),
      call: (callee, node) => this.callRule(callee, node),
      methodCall: (receiver, method, node) => this.methodRule(receiver, method, node),
      construct: (callee) => (isTypeorm(callee, 'DataSource') || isTypeorm(callee, 'Connection') ? { kind: 'typeorm-manager' } : undefined),
      member: (receiver, name) => (name === 'manager' && (receiver.kind === 'typeorm-manager' || receiver.kind === 'typeorm-repository')
        ? { kind: 'typeorm-manager' } : undefined),
      typeReference: (target, node) => this.typeRule(target, node),
      decorated: (decorators) => this.decoratedRule(decorators),
      callbackParameter: (call, callee, index) => {
        const method = ts.isPropertyAccessExpression(call.expression) ? call.expression.name.text : '';
        return callee.kind === 'typeorm-manager' && method === 'transaction' && index === 0 ? { kind: 'typeorm-manager' } : undefined;
      },
    };
  }

  /**
   * 호출 규칙: `getRepository(User)`·`getManager()`.
   *
   * @param callee 호출 대상 값
   * @param node 호출 식
   * @returns 값 또는 undefined
   */
  private callRule(callee: OrmValue, node: ts.CallExpression): OrmValue | undefined {
    if (isTypeorm(callee, 'getRepository') || isTypeorm(callee, 'getTreeRepository')) return this.repositoryOf(node.arguments[0]);
    if (isTypeorm(callee, 'getManager') || isTypeorm(callee, 'getConnection')) return { kind: 'typeorm-manager' };
    return undefined;
  }

  /**
   * 메서드 호출 규칙: `x.getRepository(User)`(엔터티 인자가 증거), 저장소 확장, 쿼리 러너.
   *
   * @param receiver 수신자 값
   * @param method 메서드 이름
   * @param node 호출 식
   * @returns 값 또는 undefined
   */
  private methodRule(receiver: OrmValue, method: string, node: ts.CallExpression): OrmValue | undefined {
    if (method === 'getRepository' || method === 'getTreeRepository') return this.repositoryOf(node.arguments[0]);
    if (receiver.kind === 'typeorm-repository' && method === 'extend') return receiver;
    if (receiver.kind === 'typeorm-manager' && method === 'withRepository') {
      const [argument] = node.arguments;
      return argument === undefined ? undefined : this.evaluator.valueOf(argument);
    }
    if (receiver.kind === 'typeorm-manager' && (method === 'createQueryRunner' || method === 'initialize')) return { kind: 'typeorm-manager' };
    return undefined;
  }

  /**
   * 타입 규칙: `Repository<User>`, `EntityManager`·`DataSource`·`QueryRunner`.
   *
   * @param target 타입 이름의 값
   * @param node 타입 참조
   * @returns 값 또는 undefined
   */
  private typeRule(target: OrmValue | { readonly kind: 'global' }, node: ts.TypeReferenceNode): OrmValue | undefined {
    if (target.kind !== 'external' || target.module !== 'typeorm') return undefined;
    if (target.name === 'Repository' || target.name === 'TreeRepository') {
      const [argument] = node.typeArguments ?? [];
      const entity = argument === undefined ? undefined : this.evaluator.typeValue(argument);
      return entity?.kind === 'typeorm-entity' ? { kind: 'typeorm-repository', entity: entity.entity } : undefined;
    }
    return ['EntityManager', 'DataSource', 'Connection', 'QueryRunner'].includes(target.name) ? { kind: 'typeorm-manager' } : undefined;
  }

  /**
   * 데코레이터 규칙: NestJS `@InjectRepository(User)`·`@InjectDataSource()`·`@InjectEntityManager()`.
   *
   * @param decorators 데코레이터
   * @returns 값 또는 undefined
   */
  private decoratedRule(decorators: readonly ts.Decorator[]): OrmValue | undefined {
    for (const decorator of decorators) {
      const call = decorator.expression;
      if (!ts.isCallExpression(call)) continue;
      const callee = this.evaluator.valueOf(call.expression);
      if (callee.kind !== 'external' || callee.module !== '@nestjs/typeorm') continue;
      if (callee.name === 'InjectRepository') return this.repositoryOf(call.arguments[0]);
      if (callee.name === 'InjectDataSource' || callee.name === 'InjectEntityManager') return { kind: 'typeorm-manager' };
    }
    return undefined;
  }

  /**
   * 엔터티 인자의 저장소 값이다.
   *
   * @param argument 엔터티 식
   * @returns 저장소 값 또는 undefined
   */
  private repositoryOf(argument: ts.Expression | undefined): OrmValue | undefined {
    const value = argument === undefined ? undefined : this.evaluator.valueOf(argument);
    return value?.kind === 'typeorm-entity' ? { kind: 'typeorm-repository', entity: value.entity } : undefined;
  }

  /**
   * 클래스에 엔터티 데코레이터가 있으면 기록한다.
   *
   * @param node 클래스
   */
  private noteEntityClass(node: ts.ClassLikeDeclaration): void {
    for (const decorator of ts.getDecorators(node) ?? []) {
      const name = this.typeormDecorator(decorator);
      if (name !== undefined && entityDecorators.has(name) && ts.isCallExpression(decorator.expression)) {
        this.pending.set(node, { kind: name, call: decorator.expression });
        return;
      }
    }
  }

  /**
   * `new DataSource({…})`·`createConnection({…})`·`TypeOrmModule.forRoot({…})`의 옵션 식을 기록한다.
   *
   * @param node 호출·new 식
   * @param options 옵션 식 목록(추가된다)
   */
  private noteDataSource(node: ts.CallExpression | ts.NewExpression, options: (ts.Expression | undefined)[]): void {
    const callee = this.evaluator.valueOf(node.expression);
    if (callee.kind !== 'external') return;
    const [first] = node.arguments ?? [];
    if (callee.module === 'typeorm' && ['DataSource', 'Connection', 'createConnection'].includes(callee.name)) options.push(first);
    if (callee.module === '@nestjs/typeorm' && callee.name === 'TypeOrmModule.forRoot') options.push(first);
    if (callee.module === '@nestjs/typeorm' && callee.name === 'TypeOrmModule.forRootAsync') options.push(this.factoryOptions(first));
  }

  /**
   * `forRootAsync({ useFactory })`의 팩토리가 돌려주는 옵션 식이다.
   *
   * @param argument forRootAsync 인자
   * @returns 옵션 식 또는 undefined
   */
  private factoryOptions(argument: ts.Expression | undefined): ts.Expression | undefined {
    const object = argument === undefined ? undefined : unwrap(argument);
    const fn = object !== undefined && ts.isObjectLiteralExpression(object) ? factoryFunction(object) : undefined;
    const value = fn === undefined ? undefined : this.evaluator.returnValue(fn);
    if (value?.kind === 'object') return value.node;
    this.counts.namingUnverified.add(`${TYPEORM}: TypeOrmModule.forRootAsync options could not be read; the default naming strategy without entityPrefix is assumed`);
    return undefined;
  }

  /**
   * DataSource 옵션들에서 이름 옵션을 정한다. 여러 DataSource가 있으면 모두 같은 값만 쓴다: 접두사가 다르면
   * 테이블 이름을 확정하지 못하고(dynamic), 스키마가 다르면 한정하지 않는다(비한정 이름은 조인에서 그대로 맞는다).
   *
   * @param optionObjects 옵션 식들
   * @returns 이름 옵션
   */
  private namingOptions(optionObjects: readonly (ts.Expression | undefined)[]): NamingOptions {
    const all: NamingOptions[] = [];
    let custom = false;
    for (const expression of optionObjects) {
      if (expression === undefined) continue;
      const value = this.evaluator.valueOf(expression);
      if (value.kind === 'object') {
        const read = this.readNaming(value.node);
        custom ||= read.custom;
        all.push(read);
        continue;
      }
      // 옵션을 줬는데 읽지 못했으면(다시 대입한 변수, 호출 결과) "옵션 없음"이 아니다: namingStrategy·entityPrefix가 있을 수 있다.
      this.counts.namingUnverified.add(`${TYPEORM}: DataSource options could not be read (a reassigned variable, a call result or another computed value); namingStrategy and entityPrefix are unknown, so only explicitly named columns are emitted and table names are dynamic`);
      all.push({ custom: true, prefix: undefined, schema: undefined });
    }
    if (custom) {
      this.counts.namingUnverified.add(`${TYPEORM}: a custom namingStrategy is configured; only explicitly named tables and columns are emitted, other table names are dynamic`);
    }
    const prefixes = new Set(all.map((options) => options.prefix));
    if (prefixes.size > 1) this.counts.namingUnverified.add(`${TYPEORM}: DataSource options disagree on entityPrefix; table names are dynamic`);
    const schemas = new Set(all.map((options) => options.schema));
    return {
      custom: all.some((options) => options.custom),
      prefix: prefixes.size === 0 ? '' : prefixes.size === 1 ? [...prefixes][0] : undefined,
      schema: schemas.size === 1 ? [...schemas][0] : undefined,
    };
  }

  /**
   * 옵션 객체 하나의 이름 옵션을 읽는다.
   *
   * @param object 옵션 객체
   * @returns 이름 옵션
   */
  private readNaming(object: ts.ObjectLiteralExpression): NamingOptions {
    const strategy = this.evaluator.propertyOf(object, 'namingStrategy');
    const prefixExpression = this.evaluator.propertyOf(object, 'entityPrefix');
    if (strategy === null || prefixExpression === null) {
      this.counts.namingUnverified.add(`${TYPEORM}: DataSource options set namingStrategy or entityPrefix through a spread or a later property write that could not be read; only explicitly named columns are emitted and table names are dynamic`);
    }
    const prefixValue = prefixExpression === undefined || prefixExpression === null ? undefined : this.evaluator.valueOf(prefixExpression);
    if (prefixValue !== undefined && prefixValue.kind !== 'string') {
      this.counts.namingUnverified.add(`${TYPEORM}: entityPrefix is not a string literal; table names are dynamic`);
    }
    const prefix = prefixExpression === null ? undefined : prefixValue === undefined ? '' : prefixValue.kind === 'string' ? prefixValue.value : undefined;
    const driver = this.stringOption(object, 'type', true);
    const schema = typeof driver === 'string' && schemaDrivers.has(driver) ? this.stringOption(object, 'schema') ?? undefined : undefined;
    return { custom: strategy !== undefined, prefix, schema };
  }

  /**
   * 엔터티를 만든다.
   *
   * @param declaration 클래스
   * @param kind 엔터티 데코레이터 이름
   * @param call 데코레이터 호출
   * @returns 엔터티
   */
  private buildEntity(declaration: ts.ClassLikeDeclaration, kind: string, call: ts.CallExpression): TypeormEntity {
    const className = declaration.name?.text ?? 'default';
    const parent = kind === 'ChildEntity' ? this.parentEntity(declaration) : undefined;
    const given = parent !== undefined ? undefined : this.givenName(call);
    const ownSchema = parent !== undefined ? undefined : this.entitySchema(call);
    const schema = parent?.schema ?? ownSchema ?? this.naming.schema;
    const baseTable = parent?.baseTable ?? (given === null ? undefined : given ?? (this.naming.custom ? undefined : snakeCase(className)));
    const table: TableName = parent?.table ?? (baseTable === undefined || ownSchema === null || this.naming.prefix === undefined
      ? { channel: dynamicChannel(`${call.getText()} class ${className}`), dynamic: true }
      : { channel: qualifiedChannel(schema, this.naming.prefix + baseTable), dynamic: false });
    const columns = new Map<string, OrmColumn>();
    const primaryKeys: string[] = [];
    const relations = new Map<string, TypeormRelation>();
    for (const owner of this.classChain(declaration)) this.readMembers(owner, columns, primaryKeys, relations);
    this.addDiscriminator(declaration, columns);
    return { declaration, symbol: className, node: declaration.name ?? call, baseTable, schema, table, columns, primaryKeys, relations };
  }

  /**
   * `@Entity`의 명시 테이블 이름이다(문자열 첫 인자 또는 옵션 `name`).
   *
   * @param call 데코레이터 호출
   * @returns 이름, 없으면 undefined, 읽지 못하면 null(클래스 이름으로 추측하지 않고 dynamic으로 낸다)
   */
  private givenName(call: ts.CallExpression): string | undefined | null {
    const [first] = call.arguments;
    if (first === undefined) return undefined;
    const value = this.evaluator.valueOf(first);
    if (value.kind === 'string') return value.value.length > 0 ? value.value : undefined;
    const options = this.decoratorOptions(call);
    if (options === null) return null;
    if (options === undefined) return this.unread();
    const name = this.stringOption(options, 'name');
    return name === null ? null : name === undefined || name.length === 0 ? undefined : name;
  }

  /**
   * `@Entity` 옵션의 `schema`다.
   *
   * @param call 데코레이터 호출
   * @returns 스키마, 없으면 undefined, 읽지 못하면 null(한정하지 않은 이름으로 추측하지 않고 dynamic으로 낸다)
   */
  private entitySchema(call: ts.CallExpression): string | undefined | null {
    const options = this.decoratorOptions(call);
    return options === undefined || options === null ? options : this.stringOption(options, 'schema');
  }

  /**
   * `@ChildEntity` 클래스가 상속한 엔터티다.
   *
   * @param declaration 클래스
   * @returns 부모 엔터티 또는 undefined
   */
  private parentEntity(declaration: ts.ClassLikeDeclaration): TypeormEntity | undefined {
    const base = this.baseClass(declaration);
    return base === undefined ? undefined : this.entityOf(base);
  }

  /**
   * 클래스와 상속한 프로젝트 클래스들이다(조상 먼저). TypeORM은 상속한 컬럼을 물려준다.
   *
   * @param declaration 클래스
   * @returns 조상부터의 클래스 목록
   */
  private classChain(declaration: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration[] {
    const chain: ts.ClassLikeDeclaration[] = [];
    for (let current: ts.ClassLikeDeclaration | undefined = declaration; current !== undefined && chain.length < 16; current = this.baseClass(current)) {
      if (chain.includes(current)) break;
      chain.unshift(current);
    }
    return chain;
  }

  /**
   * 클래스의 프로젝트 부모 클래스다.
   *
   * @param declaration 클래스
   * @returns 부모 클래스 또는 undefined
   */
  private baseClass(declaration: ts.ClassLikeDeclaration): ts.ClassLikeDeclaration | undefined {
    const clause = declaration.heritageClauses?.find((candidate) => candidate.token === ts.SyntaxKind.ExtendsKeyword);
    const expression = clause?.types[0]?.expression;
    if (expression === undefined) return undefined;
    const origin = this.evaluator.binder.originOf(ts.isPropertyAccessExpression(expression) ? expression.name : expression);
    return origin.kind === 'declaration' && ts.isClassLike(origin.declaration) ? origin.declaration : undefined;
  }

  /**
   * 클래스 멤버의 컬럼·관계를 읽는다.
   *
   * @param owner 클래스
   * @param columns 속성 → 컬럼(추가된다)
   * @param primaryKeys 주 키 속성(추가된다)
   * @param relations 속성 → 관계(추가된다)
   */
  private readMembers(owner: ts.ClassLikeDeclaration, columns: Map<string, OrmColumn>, primaryKeys: string[], relations: Map<string, TypeormRelation>): void {
    for (const member of owner.members) {
      if (!ts.isPropertyDeclaration(member)) continue;
      const property = propertyNameText(member.name);
      if (property === undefined) continue;
      const decorators = this.memberDecorators(member);
      const column = decorators.find((entry) => columnDecorators.has(entry.name));
      if (column !== undefined) this.readColumn(property, member, column, columns, primaryKeys);
      const relation = decorators.find((entry) => relationDecorators.has(entry.name));
      if (relation !== undefined) relations.set(property, this.readRelation(member, relation, decorators));
    }
  }

  /**
   * 컬럼 데코레이터 하나를 읽는다. 임베디드(`@Column(() => Name)`)는 대상 클래스 컬럼을 접두사와 함께 펼친다.
   *
   * @param property 속성 이름
   * @param member 필드 선언
   * @param decorator 컬럼 데코레이터
   * @param columns 속성 → 컬럼(추가된다)
   * @param primaryKeys 주 키 속성(추가된다)
   */
  private readColumn(property: string, member: ts.PropertyDeclaration, decorator: NamedDecorator, columns: Map<string, OrmColumn>, primaryKeys: string[]): void {
    const [first] = decorator.call.arguments;
    const options = this.decoratorOptions(decorator.call);
    if (first !== undefined && isFunctionExpression(first)) {
      this.readEmbedded(property, member, first, options, columns, [], new Set());
      return;
    }
    const explicit = options === undefined || options === null ? options : this.stringOption(options, 'name');
    columns.set(property, { key: property, column: explicit === null ? undefined : explicit ?? (this.naming.custom ? undefined : property), node: member.name });
    const primary = primaryDecorators.has(decorator.name) || (options !== undefined && options !== null && isTrue(this.evaluator.propertyOf(options, 'primary')));
    if (primary && !primaryKeys.includes(property)) primaryKeys.push(property);
  }

  /**
   * 임베디드 컬럼을 펼친다(중첩 임베디드 포함).
   *
   * @param property 임베디드 속성 이름
   * @param member 필드 선언(위치)
   * @param factory `() => Name`
   * @param options 임베디드 옵션
   * @param columns 속성 경로 → 컬럼(추가된다)
   * @param outerPrefixes 바깥 임베디드 접두사(읽지 못한 접두사가 있으면 undefined)
   * @param active 지금 펼치는 중인 임베디드 클래스들(자기 자신을 다시 임베드하는 순환을 끊는다)
   */
  private readEmbedded(
    property: string, member: ts.PropertyDeclaration, factory: ts.Expression, options: ts.ObjectLiteralExpression | undefined | null,
    columns: Map<string, OrmColumn>, outerPrefixes: readonly string[] | undefined, active: ReadonlySet<ts.ClassLikeDeclaration>,
  ): void {
    const target = embeddedClass(factory, this.evaluator);
    // 접두사 수가 아니라 펼치는 중인 클래스로 끊는다: `prefix: false`는 접두사를 늘리지 않아 순환이 끝나지 않는다.
    if (target === undefined || active.has(target) || active.size >= MAX_EMBEDDED_DEPTH) {
      bump(this.counts.unreadableDeclarations, TYPEORM);
      return;
    }
    const ownPrefix = this.embeddedPrefix(property, options);
    const prefixes = outerPrefixes === undefined || ownPrefix === undefined ? undefined : [...outerPrefixes, ...ownPrefix];
    const nested = new Set([...active, target]);
    for (const inner of target.members) {
      if (!ts.isPropertyDeclaration(inner)) continue;
      const name = propertyNameText(inner.name);
      const decorator = name === undefined ? undefined : this.memberDecorators(inner).find((entry) => columnDecorators.has(entry.name));
      if (name === undefined || decorator === undefined) continue;
      const [first] = decorator.call.arguments;
      const innerOptions = this.decoratorOptions(decorator.call);
      if (first !== undefined && isFunctionExpression(first)) {
        this.readEmbedded(`${property}.${name}`, member, first, innerOptions, columns, prefixes, nested);
        continue;
      }
      const explicit = innerOptions === undefined || innerOptions === null ? innerOptions : this.stringOption(innerOptions, 'name');
      const column = this.naming.custom || explicit === null || prefixes === undefined ? undefined : embeddedColumnName(explicit ?? name, prefixes);
      columns.set(`${property}.${name}`, { key: `${property}.${name}`, column, node: member.name });
    }
  }

  /**
   * 임베디드 한 단계의 접두사(`buildPartialPrefix`)다.
   *
   * @param property 속성 이름
   * @param options 임베디드 옵션
   * @returns 접두사 목록(비었으면 접두사 없음), 읽지 못하면 undefined(속성 이름으로 추측하지 않는다)
   */
  private embeddedPrefix(property: string, options: ts.ObjectLiteralExpression | undefined | null): string[] | undefined {
    if (options === null) return undefined;
    const expression = options === undefined ? undefined : this.evaluator.propertyOf(options, 'prefix');
    if (expression === undefined || expression?.kind === ts.SyntaxKind.TrueKeyword) return [property];
    if (expression?.kind === ts.SyntaxKind.FalseKeyword) return [];
    const value = expression === null ? undefined : this.evaluator.valueOf(expression);
    if (value?.kind === 'string') return value.value.length === 0 ? [] : [value.value];
    this.unread();
    return undefined;
  }

  /**
   * 관계 데코레이터 하나를 읽는다.
   *
   * @param member 필드 선언
   * @param decorator 관계 데코레이터
   * @param decorators 같은 필드의 데코레이터
   * @returns 관계
   */
  private readRelation(member: ts.PropertyDeclaration, decorator: NamedDecorator, decorators: readonly NamedDecorator[]): TypeormRelation {
    const [first] = decorator.call.arguments;
    const target = first === undefined ? undefined : relationTargetExpression(first);
    return {
      kind: relationDecorators.get(decorator.name)!,
      target,
      joinColumn: decorators.find((entry) => entry.name === 'JoinColumn')?.call,
      joinTable: decorators.find((entry) => entry.name === 'JoinTable')?.call,
      node: member.name,
    };
  }

  /**
   * `@TableInheritance` 판별 컬럼(`column.name`, 기본 `type`)을 더한다.
   *
   * @param declaration 클래스
   * @param columns 속성 → 컬럼(추가된다)
   */
  private addDiscriminator(declaration: ts.ClassLikeDeclaration, columns: Map<string, OrmColumn>): void {
    const decorator = (ts.getDecorators(declaration) ?? []).find((entry) => this.typeormDecorator(entry) === 'TableInheritance');
    if (decorator === undefined || !ts.isCallExpression(decorator.expression)) return;
    const name = this.discriminatorName(this.decoratorOptions(decorator.expression));
    if (name !== null && !columns.has(name)) columns.set(name, { key: name, column: name, node: decorator.expression });
  }

  /**
   * `@TableInheritance` 옵션이 정한 판별 컬럼 이름이다.
   *
   * @param options 데코레이터 옵션
   * @returns 이름(옵션이 없으면 `type`), 읽지 못하면 null
   */
  private discriminatorName(options: ts.ObjectLiteralExpression | undefined | null): string | null {
    if (options === null) return null;
    const column = options === undefined ? undefined : this.evaluator.propertyOf(options, 'column');
    if (column === undefined) return 'type';
    const value = column === null ? undefined : this.evaluator.valueOf(column);
    if (value?.kind === 'string') return value.value;
    if (value?.kind !== 'object') return this.unread();
    const name = this.stringOption(value.node, 'name');
    return name === null ? null : name ?? 'type';
  }

  /**
   * 조인 테이블 컬럼 이름이다(`joinColumn`·`inverseJoinColumn` 옵션 우선).
   *
   * @param entity 소유 엔터티
   * @param target 대상 엔터티
   * @param options `@JoinTable` 옵션
   * @returns 컬럼 이름 목록
   */
  private joinTableColumns(entity: TypeormEntity, target: TypeormEntity | undefined, options: ts.ObjectLiteralExpression | undefined): string[] {
    const own = this.junctionSide(entity, options, 'joinColumn');
    const inverse = target === undefined ? [] : this.junctionSide(target, options, 'inverseJoinColumn');
    if (own === null || inverse === null) return [...(own ?? []), ...(inverse ?? [])];
    if (own.length === 1 && inverse.length === 1 && own[0] === inverse[0]) return [`${own[0]}_1`, `${inverse[0]}_2`];
    return [...own, ...inverse];
  }

  /**
   * 조인 테이블 한쪽의 컬럼 이름들이다.
   *
   * @param side 그쪽 엔터티
   * @param options `@JoinTable` 옵션
   * @param key `joinColumn`·`inverseJoinColumn`(복수형 `joinColumns`·`inverseJoinColumns`도 읽는다)
   * @returns 컬럼 이름 목록, 명시 이름을 읽지 못하면 null
   */
  private junctionSide(side: TypeormEntity, options: ts.ObjectLiteralExpression | undefined, key: 'joinColumn' | 'inverseJoinColumn'): string[] | null {
    const explicit = options === undefined ? undefined : this.junctionNames(options, key);
    if (explicit !== undefined) return explicit;
    if (side.baseTable === undefined || this.naming.custom) return [];
    return side.primaryKeys.map((property) => camelCase(`${side.baseTable}_${side.columns.get(property)?.column ?? property}`));
  }

  /**
   * `@JoinTable` 옵션이 한쪽에 준 명시 컬럼 이름들이다. TypeORM은 단수형(`joinColumn`)이 있으면 그것을, 없으면 복수형
   * (`joinColumns: [{ name }, …]`)을 쓴다.
   *
   * @param options `@JoinTable` 옵션
   * @param key 단수형 키
   * @returns 이름 목록, 옵션이 없으면 undefined, 읽지 못하면 null
   */
  private junctionNames(options: ts.ObjectLiteralExpression, key: 'joinColumn' | 'inverseJoinColumn'): string[] | undefined | null {
    const single = this.evaluator.propertyOf(options, key);
    const plural = this.evaluator.propertyOf(options, `${key}s`);
    if (single === null || plural === null) return this.unread();
    if (single !== undefined) return this.junctionColumnName(single, true);
    if (plural === undefined) return undefined;
    const list = unwrap(plural);
    if (!ts.isArrayLiteralExpression(list)) return this.unread();
    const names: string[] = [];
    for (const element of list.elements) {
      const name = this.junctionColumnName(element, false);
      if (name === undefined || name === null) return name === null ? null : this.unread();
      names.push(...name);
    }
    return names;
  }

  /**
   * 조인 테이블 컬럼 옵션 하나(`{ name, referencedColumnName }`)의 명시 이름이다.
   *
   * @param expression 옵션 식
   * @param allowDefault 이름도 참조 컬럼도 없는 옵션을 "옵션 없음"으로 볼지 여부(단수형만: 주 키로 만든 기본 이름)
   * @returns 이름 하나를 담은 목록, 기본 이름을 쓰면 undefined, 읽지 못하면 null
   */
  private junctionColumnName(expression: ts.Expression, allowDefault: boolean): string[] | undefined | null {
    const object = this.optionObject(expression);
    if (object === undefined) return this.unread();
    const name = this.stringOption(object, 'name');
    if (name === null) return null;
    if (name !== undefined) return [name];
    // 이름 없이 참조 컬럼만 준 옵션은 그 컬럼으로 이름을 만든다: 주 키 기본 이름으로 넘기지 않는다.
    return allowDefault && this.evaluator.propertyOf(object, 'referencedColumnName') === undefined ? undefined : this.unread();
  }

  /**
   * 관계 대상이 문자열 엔터티 이름(`@ManyToOne('User')`)이면 클래스 이름으로 찾는다.
   *
   * @param target 대상 식
   * @returns 엔터티 또는 undefined
   */
  private entityByName(target: ts.Expression): TypeormEntity | undefined {
    if (!ts.isStringLiteralLike(target)) return undefined;
    const matches = [...this.entities.values()].filter((entity) => entity.symbol === target.text);
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * 필드의 TypeORM 데코레이터들이다.
   *
   * @param member 필드 선언
   * @returns 이름·호출 목록
   */
  private memberDecorators(member: ts.PropertyDeclaration): NamedDecorator[] {
    const result: NamedDecorator[] = [];
    for (const decorator of ts.getDecorators(member) ?? []) {
      const name = this.typeormDecorator(decorator);
      if (name !== undefined && ts.isCallExpression(decorator.expression)) result.push({ name, call: decorator.expression });
    }
    return result;
  }

  /**
   * 데코레이터가 `typeorm`에서 가져온 것이면 export 이름을 돌려준다.
   *
   * @param decorator 데코레이터
   * @returns 이름 또는 undefined
   */
  private typeormDecorator(decorator: ts.Decorator): string | undefined {
    const expression = ts.isCallExpression(decorator.expression) ? decorator.expression.expression : decorator.expression;
    const value = this.evaluator.valueOf(expression);
    return value.kind === 'external' && value.module === TYPEORM ? value.name : undefined;
  }

  /**
   * 옵션 객체의 문자열 속성이다. "없음"과 "읽지 못함"을 구분한다: 읽지 못한 명시 이름을 기본 이름으로 대체하면 없는
   * 테이블·컬럼을 정적 사실로 내게 된다.
   *
   * @param object 옵션 객체
   * @param key 속성 이름
   * @param quiet 읽지 못해도 계수하지 않을지 여부(드라이버 종류처럼 이름과 무관한 옵션)
   * @returns 문자열, 속성이 없으면 undefined, 읽지 못하면(비리터럴·가려진 스프레드·바뀌는 객체) null
   */
  private stringOption(object: ts.ObjectLiteralExpression, key: string, quiet = false): string | undefined | null {
    const member = this.evaluator.propertyOf(object, key);
    if (member === undefined) return undefined;
    const value = member === null ? undefined : this.evaluator.valueOf(member);
    if (value?.kind === 'string') return value.value;
    return quiet ? null : this.unread();
  }

  /**
   * 데코레이터 인자 중 옵션 객체다. 객체 리터럴뿐 아니라 옵션을 담은 변수(`@Column(opts)`)도 따라간다. 타입 문자열·
   * 대상 팩토리·배열처럼 옵션이 아닌 인자는 건너뛴다.
   *
   * @param call 데코레이터 호출 또는 undefined
   * @returns 객체 리터럴, 옵션 인자가 없으면 undefined, 옵션일 수 있는 인자를 읽지 못하면 null
   */
  private decoratorOptions(call: ts.CallExpression | undefined): ts.ObjectLiteralExpression | undefined | null {
    if (call === undefined) return undefined;
    if (!this.optionsMemo.has(call)) this.optionsMemo.set(call, this.readDecoratorOptions(call));
    return this.optionsMemo.get(call);
  }

  /**
   * 데코레이터 호출의 옵션 인자를 읽는다(`decoratorOptions`가 호출마다 한 번만 부른다).
   *
   * @param call 데코레이터 호출
   * @returns 객체 리터럴, 옵션 인자가 없으면 undefined, 읽지 못하면 null
   */
  private readDecoratorOptions(call: ts.CallExpression): ts.ObjectLiteralExpression | undefined | null {
    for (const argument of call.arguments) {
      const inner = unwrap(argument);
      if (ts.isObjectLiteralExpression(inner)) return inner;
      if (isNonOptionArgument(inner)) continue;
      const value = this.evaluator.valueOf(inner);
      if (value.kind === 'object') return value.node;
      if (value.kind !== 'string' && value.kind !== 'function' && value.kind !== 'typeorm-entity') return this.unread();
    }
    return undefined;
  }
}

/** 이름을 확인한 데코레이터 호출이다. */
interface NamedDecorator {
  readonly name: string;
  readonly call: ts.CallExpression;
}

/**
 * 엔터티를 값으로 감싼다.
 *
 * @param entity 엔터티 또는 undefined
 * @returns 값 또는 undefined
 */
function entityValue(entity: TypeormEntity | undefined): OrmValue | undefined {
  return entity === undefined ? undefined : { kind: 'typeorm-entity', entity };
}

/**
 * 값이 `typeorm`의 이름 있는 export인지 본다.
 *
 * @param value 값
 * @param name export 이름
 * @returns 맞으면 true
 */
function isTypeorm(value: OrmValue, name: string): boolean {
  return value.kind === 'external' && value.module === TYPEORM && value.name === name;
}

/**
 * 관계가 조인 컬럼을 소유하는지 본다(`@ManyToOne` 항상, `@OneToOne`은 `@JoinColumn`이 있을 때).
 *
 * @param relation 관계
 * @returns 소유하면 true
 */
function ownsJoinColumn(relation: TypeormRelation): boolean {
  return relation.kind === 'many-to-one' || (relation.kind === 'one-to-one' && relation.joinColumn !== undefined);
}

/**
 * `forRootAsync` 옵션의 `useFactory` 함수다(화살표·함수 식 값 또는 메서드 축약형).
 *
 * @param object forRootAsync 옵션 객체
 * @returns 함수 노드 또는 undefined
 */
function factoryFunction(object: ts.ObjectLiteralExpression): ts.SignatureDeclaration | undefined {
  for (const property of object.properties) {
    if (property.name === undefined || propertyNameText(property.name) !== 'useFactory') continue;
    if (ts.isMethodDeclaration(property)) return property;
    const value = ts.isPropertyAssignment(property) ? unwrap(property.initializer) : undefined;
    if (value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))) return value;
  }
  return undefined;
}

/**
 * 데코레이터 인자가 구문만으로 옵션 객체가 아닌지 본다(문자열·숫자 리터럴, 함수 식, 배열).
 *
 * @param expression 래퍼를 벗긴 인자
 * @returns 옵션이 아니면 true
 */
function isNonOptionArgument(expression: ts.Expression): boolean {
  return ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression) || ts.isArrowFunction(expression) || ts.isFunctionExpression(expression)
    || ts.isArrayLiteralExpression(expression);
}

/**
 * 식이 화살표·함수 식인지 본다.
 *
 * @param expression 식
 * @returns 함수 식이면 true
 */
function isFunctionExpression(expression: ts.Expression): boolean {
  const inner = unwrap(expression);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner);
}

/**
 * 관계 대상 식이다: `() => User`·`type => User`의 본문, 또는 문자열 엔터티 이름.
 *
 * @param first 관계 데코레이터 첫 인자
 * @returns 대상 식 또는 undefined
 */
function relationTargetExpression(first: ts.Expression): ts.Expression | undefined {
  const inner = unwrap(first);
  if (ts.isStringLiteralLike(inner)) return inner;
  if ((ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) && !ts.isBlock(inner.body)) return unwrap(inner.body);
  return undefined;
}

/**
 * 임베디드 팩토리(`() => Name`)가 가리키는 클래스다.
 *
 * @param factory 팩토리 식
 * @param evaluator 평가기
 * @returns 클래스 또는 undefined
 */
function embeddedClass(factory: ts.Expression, evaluator: OrmEvaluator): ts.ClassLikeDeclaration | undefined {
  const target = relationTargetExpression(factory);
  if (target === undefined || !ts.isIdentifier(target)) return undefined;
  const origin = evaluator.binder.originOf(target);
  return origin.kind === 'declaration' && ts.isClassLike(origin.declaration) ? origin.declaration : undefined;
}

/**
 * 식이 `true` 리터럴인지 본다.
 *
 * @param expression 식 또는 undefined
 * @returns true면 true
 */
function isTrue(expression: ts.Expression | undefined | null): boolean {
  return expression?.kind === ts.SyntaxKind.TrueKeyword;
}

/**
 * 임베디드 컬럼 이름이다(`columnName` with prefixes).
 *
 * @param name 명시 이름 또는 속성 이름
 * @param prefixes 접두사 목록
 * @returns 컬럼 이름
 */
function embeddedColumnName(name: string, prefixes: readonly string[]): string {
  return prefixes.length === 0 ? name : camelCase(prefixes.join('_')) + titleCase(name);
}

/**
 * TypeORM `camelCase`의 포트다(`util/StringUtils.js`).
 *
 * @param text 입력
 * @returns camelCase 문자열
 */
export function camelCase(text: string): string {
  return text.replace(/^([A-Z])|[\s\-_](\w)/g, (_match, first: string | undefined, next: string | undefined) => (next !== undefined ? next.toUpperCase() : first!.toLowerCase()));
}

/**
 * TypeORM `snakeCase`의 포트다(`util/StringUtils.js`).
 *
 * @param text 입력
 * @returns snake_case 문자열
 */
export function snakeCase(text: string): string {
  return text.replace(/([A-Z])([A-Z])([a-z])/g, '$1_$2$3').replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

/**
 * TypeORM `titleCase`의 포트다(`util/StringUtils.js`).
 *
 * @param text 입력
 * @returns 단어 첫 글자만 대문자인 문자열
 */
export function titleCase(text: string): string {
  return text.replace(/\w\S*/g, (word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase());
}
