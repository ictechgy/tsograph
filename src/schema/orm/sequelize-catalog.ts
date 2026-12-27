/**
 * Sequelize 6 모델 선언·연관·전역 `define` 옵션을 모으고, Sequelize 값 판정 규칙을 제공한다.
 *
 * 이름 규칙(sequelize 6.37.8 `lib/model.js` `init`·`_addDefaultAttributes`, `lib/associations/*.js`로 확인):
 *
 * - 테이블: `tableName`, 없으면 `freezeTableName ? modelName : underscoredIf(pluralize(modelName), underscored)`.
 *   모델 옵션은 `new Sequelize(…, { define })`의 전역 옵션 위에 덮인다(`Utils.merge`).
 * - 컬럼: 속성의 `field`, 없으면 `underscoredIf(속성 이름, underscored)`. `VIRTUAL` 속성은 컬럼이 아니다.
 *   주 키가 없으면 `id`가, `timestamps`(기본 true)면 `createdAt`·`updatedAt`이, `paranoid`면 `deletedAt`이,
 *   `version`이면 `version`이 더해진다(이름은 옵션 문자열로 바뀐다).
 * - 외래 키: `belongsTo`는 `camelize(as ?? 대상 단수 + '_' + 대상 주 키)`를 원본에, `hasMany`는
 *   `camelize(원본 단수 + '_' + 원본 주 키)`를 대상에, `hasOne`은 `camelize(singularize(as ?? 원본 이름) + '_' + 원본 주 키)`를
 *   대상에 더한다. `belongsToMany`의 `through` 문자열은 그대로 조인 테이블 이름이다.
 */

import ts from 'typescript';

import type { SourceModule } from '../source-module.ts';
import { dynamicChannel } from '../relation-facts.ts';
import { bump, type OrmCounts, unwrap, walk } from './orm-facts.ts';
import { camelize, pluralize, singularize, underscore } from './inflection.ts';
import {
  type ExtraDeclaration, type OrmColumn, qualifiedChannel, type SequelizeModel, type SequelizeModelOptions, type TableName,
} from './orm-model.ts';
import { enclosingClass, objectMember, type OrmEvaluator, type OrmValue, type OrmValueRules, propertyNameText } from './orm-values.ts';

/** 표면 이름이다. */
export const SEQUELIZE = 'sequelize';

/** 연관 메서드다. */
const associationMethods: ReadonlySet<string> = new Set(['belongsTo', 'hasMany', 'hasOne', 'belongsToMany']);

/** 전역 `define` 옵션(여럿이 다르면 undefined)이다. */
type GlobalDefine = SequelizeModelOptions | undefined;

/** Sequelize 선언 목록이다. */
export class SequelizeCatalog {
  /** 평가기다. */
  private readonly evaluator: OrmEvaluator;
  /** 계수다. */
  private readonly counts: OrmCounts;
  /** `define` 호출·`init` 호출의 클래스 → 모델이다. */
  private readonly models = new Map<ts.Node, SequelizeModel>();
  /** 연관 호출이다. */
  private readonly associationCalls: ts.CallExpression[] = [];
  /** 연관이 만든 조인 테이블·외래 키 선언이다. */
  readonly extras: ExtraDeclaration[] = [];
  /** 외래 키 컬럼 선언(모델, 속성, 컬럼, 위치)이다. */
  readonly foreignKeys: { readonly model: SequelizeModel; readonly key: string; readonly column: string; readonly node: ts.Node }[] = [];
  /** 전역 define 옵션이다. */
  private define: GlobalDefine = {};
  /** 이름 옵션을 확정하지 못한 모델이다(기본 컬럼 이름·조인 테이블을 만들지 않는다). */
  private readonly unverifiedModels = new WeakSet<SequelizeModel>();

  /**
   * @param evaluator 평가기
   * @param counts 계수
   */
  constructor(evaluator: OrmEvaluator, counts: OrmCounts) {
    this.evaluator = evaluator;
    this.counts = counts;
  }

  /** 모든 모델이다(발견 순). */
  get all(): readonly SequelizeModel[] {
    return [...new Set(this.models.values())];
  }

  /**
   * 인스턴스 옵션·모델 선언·연관을 모은다.
   *
   * @param modules 소스 모듈
   */
  discover(modules: readonly SourceModule[]): void {
    const calls: ts.CallExpression[] = [];
    const constructions: ts.NewExpression[] = [];
    for (const module of modules) {
      walk(module.sourceFile, (node) => {
        if (ts.isCallExpression(node)) calls.push(node);
        else if (ts.isNewExpression(node)) constructions.push(node);
      });
    }
    this.define = this.globalDefine(constructions);
    for (const call of calls) this.discoverCall(call);
    this.evaluator.resetCache();
    for (const call of this.associationCalls) this.associate(call);
  }

  /**
   * 이름으로 모델을 찾는다(유일할 때만).
   *
   * @param name 모델 이름
   * @returns 모델 또는 undefined
   */
  modelNamed(name: string): SequelizeModel | undefined {
    const matches = this.all.filter((model) => model.name === name);
    return matches.length === 1 ? matches[0] : undefined;
  }

  /**
   * 식이 가리키는 모델이다. 정적 메서드의 `this`는 감싼 모델 클래스이고, `associate(models)` 관용구의
   * `models.User`는 이름으로 찾는다.
   *
   * @param expression 식
   * @returns 모델 또는 undefined
   */
  modelOf(expression: ts.Expression): SequelizeModel | undefined {
    if (expression.kind === ts.SyntaxKind.ThisKeyword) {
      const owner = enclosingClass(expression);
      return owner === undefined ? undefined : this.models.get(owner);
    }
    const value = this.evaluator.valueOf(expression);
    if (value.kind === 'sequelize-model') return value.model;
    const inner = unwrap(expression);
    if (ts.isPropertyAccessExpression(inner) && isAssociateModelsParameter(inner.expression)) return this.modelNamed(inner.name.text);
    return undefined;
  }

  /**
   * Sequelize 값 판정 규칙이다.
   *
   * @returns 규칙
   */
  rules(): OrmValueRules {
    return {
      construct: (callee) => (isSequelizeClass(callee) ? { kind: 'sequelize' } : undefined),
      classValue: (node) => modelValue(this.models.get(node)),
      call: (_callee, node) => modelValue(this.models.get(node)),
      methodCall: (receiver, method, node) => {
        if (receiver.kind !== 'sequelize' || method !== 'model') return undefined;
        const [argument] = node.arguments;
        return argument !== undefined && ts.isStringLiteralLike(argument) ? modelValue(this.modelNamed(argument.text)) : undefined;
      },
      member: (receiver, name, node) => this.memberRule(receiver, name, node),
      typeReference: (target) => (target.kind === 'external' && target.module === SEQUELIZE && target.name === 'Sequelize' ? { kind: 'sequelize' } : undefined),
    };
  }

  /**
   * 멤버 규칙: `sequelize.models.User`.
   *
   * @param receiver 수신자 값
   * @param name 멤버 이름
   * @param node 접근 식
   * @returns 값 또는 undefined
   */
  private memberRule(receiver: OrmValue, name: string, node: ts.Expression): OrmValue | undefined {
    if (!ts.isPropertyAccessExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'models') return undefined;
    if (this.evaluator.valueOf(node.expression.expression).kind !== 'sequelize') return undefined;
    return receiver.kind === 'unknown' ? modelValue(this.modelNamed(name)) : undefined;
  }

  /**
   * `new Sequelize(…, { define })`의 전역 옵션을 정한다. 여럿이 다르면 limitation과 함께 undefined다.
   *
   * @param constructions 모든 new 식
   * @returns 전역 옵션
   */
  private globalDefine(constructions: readonly ts.NewExpression[]): GlobalDefine {
    const seen = new Map<string, SequelizeModelOptions>();
    for (const node of constructions) {
      if (!isSequelizeClass(this.evaluator.valueOf(node.expression))) continue;
      const options = constructorOptions(node.arguments ?? [], this.evaluator);
      // 옵션을 줬는데 읽지 못했으면(다시 대입한 변수, 호출 결과) `define`이 있을 수 있어 기본값으로 확정하지 않는다.
      if (options === 'unknown') return this.unverifiedDefine();
      const define = options === undefined ? undefined : this.evaluator.propertyOf(options, 'define');
      const value = define === undefined || define === null ? undefined : this.evaluator.valueOf(define);
      const read = value?.kind === 'object' ? this.readOptions(value.node).verified : define === undefined ? {} : undefined;
      if (read === undefined) return this.unverifiedDefine();
      seen.set(JSON.stringify(read), read);
    }
    this.evaluator.resetCache();
    if (seen.size > 1) return this.unverifiedDefine();
    return [...seen.values()][0] ?? {};
  }

  /**
   * 전역 옵션을 확정하지 못했음을 기록한다.
   *
   * @returns undefined
   */
  private unverifiedDefine(): GlobalDefine {
    this.counts.namingUnverified.add(`${SEQUELIZE}: global define options differ across Sequelize instances or are not literals; derived table and column names are dynamic or omitted`);
    return undefined;
  }

  /**
   * 호출 하나가 모델 선언·연관이면 기록한다.
   *
   * @param call 호출 식
   */
  private discoverCall(call: ts.CallExpression): void {
    const callee = call.expression;
    if (!ts.isPropertyAccessExpression(callee)) return;
    const method = callee.name.text;
    if (associationMethods.has(method)) this.associationCalls.push(call);
    else if (method === 'define') this.discoverDefine(call, callee.expression);
    else if (method === 'init') this.discoverInit(call, callee.expression);
  }

  /**
   * `sequelize.define('Name', attrs, options)`을 기록한다. 수신자가 Sequelize 인스턴스이거나, 모르는 수신자라도
   * 속성 객체가 `DataTypes`를 쓰면(`module.exports = (sequelize, DataTypes) => …` 관용구) 인정한다.
   *
   * @param call define 호출
   * @param receiver 수신자 식
   */
  private discoverDefine(call: ts.CallExpression, receiver: ts.Expression): void {
    const [nameArgument, attributes, options] = call.arguments;
    if (nameArgument === undefined || attributes === undefined) return;
    const isInstance = this.evaluator.valueOf(receiver).kind === 'sequelize';
    if (!isInstance && !this.usesDataTypes(attributes)) return;
    const name = this.evaluator.valueOf(nameArgument);
    const modelName = name.kind === 'string' ? name.value : undefined;
    const symbol = modelName ?? dynamicChannel(nameArgument.getText());
    this.models.set(call, this.buildModel(modelName, symbol, attributes, options, nameArgument));
  }

  /**
   * `class User extends Model {}; User.init(attrs, { sequelize, … })`를 기록한다.
   *
   * @param call init 호출
   * @param receiver 수신자 식(클래스 또는 정적 메서드의 `this`)
   */
  private discoverInit(call: ts.CallExpression, receiver: ts.Expression): void {
    const declaration = receiver.kind === ts.SyntaxKind.ThisKeyword ? enclosingClass(call) : this.classOf(receiver);
    const [attributes, options] = call.arguments;
    if (declaration === undefined || attributes === undefined || !this.extendsModel(declaration, 0)) return;
    const object = options === undefined ? undefined : this.objectOf(options);
    const modelNameExpression = object === undefined ? undefined : this.evaluator.propertyOf(object, 'modelName');
    const modelNameValue = modelNameExpression === undefined || modelNameExpression === null ? undefined : this.evaluator.valueOf(modelNameExpression);
    const className = declaration.name?.text;
    const modelName = modelNameExpression === undefined ? className : modelNameValue?.kind === 'string' ? modelNameValue.value : undefined;
    const model = this.buildModel(modelName, modelName ?? className ?? 'default', attributes, options, declaration.name ?? call);
    this.models.set(declaration, model);
    this.models.set(call, model);
  }

  /**
   * 식이 가리키는 프로젝트 클래스다.
   *
   * @param expression 식
   * @returns 클래스 또는 undefined
   */
  private classOf(expression: ts.Expression): ts.ClassLikeDeclaration | undefined {
    const inner = unwrap(expression);
    const origin = this.evaluator.binder.originOf(ts.isPropertyAccessExpression(inner) ? inner.name : inner);
    return origin.kind === 'declaration' && ts.isClassLike(origin.declaration) ? origin.declaration : undefined;
  }

  /**
   * 클래스가 Sequelize `Model`을 (프로젝트 클래스를 거쳐) 상속하는지 본다.
   *
   * @param declaration 클래스
   * @param depth 상속 깊이
   * @returns 상속하면 true
   */
  private extendsModel(declaration: ts.ClassLikeDeclaration, depth: number): boolean {
    const clause = declaration.heritageClauses?.find((candidate) => candidate.token === ts.SyntaxKind.ExtendsKeyword);
    const expression = clause?.types[0]?.expression;
    if (expression === undefined || depth > 8) return false;
    const value = this.evaluator.valueOf(expression);
    if (value.kind === 'external' && value.module === SEQUELIZE && (value.name === 'Model' || value.name.endsWith('.Model'))) return true;
    const base = this.classOf(expression);
    return base !== undefined && this.extendsModel(base, depth + 1);
  }

  /**
   * 속성 객체가 `DataTypes.X`·`Sequelize.X`를 쓰는지 본다(모르는 수신자 `define`의 증거).
   *
   * @param attributes 속성 식
   * @returns 쓰면 true
   */
  private usesDataTypes(attributes: ts.Expression): boolean {
    const object = this.objectOf(attributes);
    if (object === undefined) return false;
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)
        && (node.expression.text === 'DataTypes' || node.expression.text === 'Sequelize')) found = true;
      else ts.forEachChild(node, visit);
    };
    visit(object);
    return found;
  }

  /**
   * 모델을 만든다.
   *
   * @param modelName 모델 이름(비리터럴이면 undefined)
   * @param symbol 선언 사실 심볼
   * @param attributes 속성 식
   * @param optionsExpression 옵션 식
   * @param node 테이블 사실 위치
   * @returns 모델
   */
  private buildModel(
    modelName: string | undefined, symbol: string, attributes: ts.Expression, optionsExpression: ts.Expression | undefined, node: ts.Node,
  ): SequelizeModel {
    const object = optionsExpression === undefined ? undefined : this.objectOf(optionsExpression);
    const read = object === undefined ? undefined : this.readOptions(object);
    const own = read === undefined ? (optionsExpression === undefined ? {} : undefined) : read.verified;
    const options = own === undefined || this.define === undefined ? undefined : mergeOptions(this.define, own);
    const name = modelName ?? symbol;
    const underscored = options?.underscored ?? false;
    const table = this.tableName(modelName, options ?? explicitNaming(read === undefined ? own : read.naming), node);
    const model: SequelizeModel = {
      symbol, node, name, table, underscored, options: options ?? {},
      attributes: new Map(), primaryKey: 'id',
      singular: options?.singular ?? singularize(name), plural: options?.plural ?? pluralize(name),
    };
    const primary = this.readAttributes(attributes, model, options !== undefined);
    if (options !== undefined) addDefaultAttributes(model, options, primary, node);
    const built = { ...model, primaryKey: primary ?? 'id' };
    if (options === undefined) this.unverifiedModels.add(built);
    return built;
  }

  /**
   * 모델 테이블 이름이다.
   *
   * @param modelName 모델 이름
   * @param options 병합 옵션(확정하지 못하면 undefined)
   * @param node 위치
   * @returns 테이블 이름
   */
  private tableName(modelName: string | undefined, options: SequelizeModelOptions | undefined, node: ts.Node): TableName {
    const name = options === undefined ? undefined : derivedTableName(modelName, options);
    if (options === undefined || name === undefined) return { channel: dynamicChannel(`sequelize model ${modelName ?? node.getText()}`), dynamic: true };
    return { channel: qualifiedChannel(options.schema, name), dynamic: false };
  }


  /**
   * 속성 객체를 읽어 모델에 넣는다.
   *
   * @param attributes 속성 식
   * @param model 모델(속성이 추가된다)
   * @param namesKnown 옵션을 확정해 기본 컬럼 이름을 낼 수 있는지 여부
   * @param depth 스프레드를 따라간 깊이
   * @returns 주 키 속성 이름 또는 undefined
   */
  private readAttributes(attributes: ts.Expression, model: SequelizeModel, namesKnown: boolean, depth = 0): string | undefined {
    const object = this.objectOf(attributes);
    if (object === undefined || depth > 4) {
      bump(this.counts.unreadableDeclarations, SEQUELIZE);
      return undefined;
    }
    let primary: string | undefined;
    for (const property of object.properties) {
      const found = ts.isSpreadAssignment(property)
        ? this.readAttributes(property.expression, model, namesKnown, depth + 1)
        : this.readAttribute(property, model, namesKnown);
      primary ??= found;
    }
    return primary;
  }

  /**
   * 속성 하나를 모델에 넣는다. `VIRTUAL` 속성은 컬럼이 아니라 건너뛴다.
   *
   * @param property 속성 멤버
   * @param model 모델(속성이 추가된다)
   * @param namesKnown 기본 컬럼 이름을 낼 수 있는지 여부
   * @returns 주 키면 속성 이름
   */
  private readAttribute(property: ts.ObjectLiteralElementLike, model: SequelizeModel, namesKnown: boolean): string | undefined {
    const key = property.name === undefined ? undefined : propertyNameText(property.name);
    if (key === undefined || !ts.isPropertyAssignment(property)) {
      bump(this.counts.unreadableDeclarations, SEQUELIZE);
      return undefined;
    }
    const definition = this.objectOf(property.initializer);
    if (isVirtual(definition ?? property.initializer)) return undefined;
    const field = definition === undefined ? undefined : this.stringOption(definition, 'field');
    // 읽지 못한 `field`는 속성 이름으로 대체하지 않는다(컬럼을 내지 않는다).
    const column = field === null ? undefined : field ?? (namesKnown ? underscoredIf(key, model.underscored) : undefined);
    model.attributes.set(key, { key, column, node: property.name });
    return definition !== undefined && this.evaluator.propertyOf(definition, 'primaryKey')?.kind === ts.SyntaxKind.TrueKeyword ? key : undefined;
  }

  /**
   * 옵션 객체의 이름 관련 옵션을 읽는다. 읽지 못한 옵션(비리터럴·가려진 스프레드·선언 뒤에 바뀌는 속성)이 하나라도
   * 있으면 그 옵션을 "지정하지 않음"으로 보고 기본 이름을 내지 않도록 전체를 확정하지 못한 것으로 돌려준다.
   *
   * @param object 옵션 객체
   * @returns 읽은 옵션
   */
  private readOptions(object: ts.ObjectLiteralExpression): ReadOptions {
    const unread = new Set<string>();
    const text = (source: ts.ObjectLiteralExpression, key: string): string | undefined => known(this.stringOption(source, key), key, unread);
    const flag = (key: string): boolean | undefined => known(this.booleanOption(object, key), key, unread);
    const named = (key: string): string | false | undefined => known(this.nameOrFalse(object, key), key, unread);
    const name = this.evaluator.propertyOf(object, 'name');
    const names = name === undefined || name === null ? undefined : this.objectOf(name);
    if (name !== undefined && names === undefined) unread.add('name');
    const options: SequelizeModelOptions = {
      tableName: text(object, 'tableName'),
      freezeTableName: flag('freezeTableName'),
      underscored: flag('underscored'),
      timestamps: flag('timestamps'),
      paranoid: flag('paranoid'),
      createdAt: named('createdAt'),
      updatedAt: named('updatedAt'),
      deletedAt: named('deletedAt'),
      version: known(this.versionOption(object), 'version', unread),
      schema: text(object, 'schema'),
      singular: names === undefined ? undefined : text(names, 'singular'),
      plural: names === undefined ? undefined : text(names, 'plural'),
    };
    if (unread.size > 0) {
      this.counts.namingUnverified.add(`${SEQUELIZE}: some model or define options that set table or column names could not be read statically; those tables are dynamic unless tableName is explicit, and derived column names are omitted`);
    }
    const namingRead = !unread.has('tableName') && !unread.has('schema');
    return { verified: unread.size === 0 ? options : undefined, naming: namingRead ? options : undefined };
  }

  /**
   * 불리언 옵션이다(스프레드를 따라간다).
   *
   * @param object 옵션 객체
   * @param key 옵션 이름
   * @returns true·false, 없으면 undefined, 읽지 못하면 null
   */
  private booleanOption(object: ts.ObjectLiteralExpression, key: string): boolean | undefined | null {
    const member = this.evaluator.propertyOf(object, key);
    if (member === undefined) return undefined;
    if (member === null || (member.kind !== ts.SyntaxKind.TrueKeyword && member.kind !== ts.SyntaxKind.FalseKeyword)) {
      bump(this.counts.unreadableDeclarations, SEQUELIZE);
      return null;
    }
    return member.kind === ts.SyntaxKind.TrueKeyword;
  }

  /**
   * 문자열 또는 `false`인 옵션이다(`createdAt: 'created'`·`createdAt: false`).
   *
   * @param object 옵션 객체
   * @param key 옵션 이름
   * @returns 문자열·false, 없거나 true면 undefined, 읽지 못하면 null
   */
  private nameOrFalse(object: ts.ObjectLiteralExpression, key: string): string | false | undefined | null {
    const member = this.evaluator.propertyOf(object, key);
    if (member === undefined || member?.kind === ts.SyntaxKind.TrueKeyword) return undefined;
    if (member?.kind === ts.SyntaxKind.FalseKeyword) return false;
    return this.stringOption(object, key);
  }

  /**
   * `version` 옵션이다(문자열 이름 또는 true).
   *
   * @param object 옵션 객체
   * @returns 이름·true·false, 없으면 undefined, 읽지 못하면 null
   */
  private versionOption(object: ts.ObjectLiteralExpression): string | boolean | undefined | null {
    const member = this.evaluator.propertyOf(object, 'version');
    if (member?.kind === ts.SyntaxKind.TrueKeyword) return true;
    return this.nameOrFalse(object, 'version');
  }

  /**
   * 연관 호출 하나를 적용한다: 외래 키 속성을 모델에 더하고, 조인 테이블 선언을 만든다.
   *
   * @param call 연관 호출
   */
  private associate(call: ts.CallExpression): void {
    const callee = call.expression as ts.PropertyAccessExpression;
    const source = this.modelOf(callee.expression);
    const [targetExpression, optionsExpression] = call.arguments;
    const target = targetExpression === undefined ? undefined : this.modelOf(targetExpression);
    if (source === undefined || target === undefined) return;
    const options = optionsExpression === undefined ? undefined : this.objectOf(optionsExpression);
    const as = options === undefined ? undefined : this.stringOption(options, 'as');
    const association = { call, source, target, options, as };
    // 읽지 못한 `as`로는 기본 외래 키 이름을 만들지 않는다.
    const aliased = (fallback: (alias: string | undefined) => string) => (): string | undefined => (as === null ? undefined : fallback(as));
    switch (callee.name.text) {
      case 'belongsTo': this.addForeignKey(source, this.foreignKeyName(options, aliased((alias) => camelize(`${alias ?? target.singular}_${target.primaryKey}`))), options, callee.name); break;
      case 'hasMany': this.addForeignKey(target, this.foreignKeyName(options, () => camelize(`${source.singular}_${source.primaryKey}`)), options, callee.name); break;
      case 'hasOne': this.addForeignKey(target, this.foreignKeyName(options, aliased((alias) => camelize(`${singularize(alias ?? source.name)}_${source.primaryKey}`))), options, callee.name); break;
      default: this.addJunction(association, callee.name);
    }
  }

  /**
   * `foreignKey` 옵션(문자열 또는 `{ name }`)의 속성 이름, 없으면 기본 이름이다.
   *
   * @param options 연관 옵션
   * @param fallback 기본 이름 계산
   * @returns 속성 이름 또는 undefined(비리터럴)
   */
  private foreignKeyName(options: ts.ObjectLiteralExpression | undefined, fallback: () => string | undefined): string | undefined {
    const member = options === undefined ? undefined : this.evaluator.propertyOf(options, 'foreignKey');
    if (member === undefined) return fallback();
    const value = member === null ? undefined : this.evaluator.valueOf(member);
    if (value?.kind === 'string') return value.value;
    if (value?.kind === 'object') {
      const name = this.stringOption(value.node, 'name');
      return name === undefined ? this.stringOption(value.node, 'fieldName') ?? undefined : name ?? undefined;
    }
    bump(this.counts.unreadableDeclarations, SEQUELIZE);
    return undefined;
  }

  /**
   * 외래 키 속성을 모델에 더하고 선언을 기록한다. 이미 있는 속성이면 그 컬럼을 쓴다.
   *
   * @param owner 외래 키를 갖는 모델
   * @param key 속성 이름
   * @param options 연관 옵션(`foreignKey.field`)
   * @param node 위치(연관 메서드 이름)
   */
  private addForeignKey(owner: SequelizeModel, key: string | undefined, options: ts.ObjectLiteralExpression | undefined, node: ts.Node): void {
    if (key === undefined || owner.table.dynamic) return;
    const existing = owner.attributes.get(key);
    // 이미 있는 속성의 컬럼을 확정하지 못했으면 연관 옵션·기본 이름으로 대체하지 않는다.
    if (existing !== undefined && existing.column === undefined) return;
    const derived = this.define === undefined || this.unverifiedModels.has(owner) ? undefined : underscoredIf(key, owner.underscored);
    const field = existing === undefined ? this.foreignKeyField(options, 'foreignKey') : undefined;
    const column = existing?.column ?? (field === null ? undefined : field ?? derived);
    if (column === undefined) return;
    if (existing === undefined) owner.attributes.set(key, { key, column, node });
    this.foreignKeys.push({ model: owner, key, column, node });
  }

  /**
   * `foreignKey: { field }`처럼 명시한 컬럼 이름이다.
   *
   * @param options 연관 옵션
   * @param key `foreignKey`·`otherKey`
   * @returns 컬럼 이름, 없으면 undefined, 읽지 못하면 null
   */
  private foreignKeyField(options: ts.ObjectLiteralExpression | undefined, key: string): string | undefined | null {
    const member = options === undefined ? undefined : this.evaluator.propertyOf(options, key);
    if (member === null) return null;
    const value = member === undefined ? undefined : this.evaluator.valueOf(member);
    return value?.kind === 'object' ? this.stringOption(value.node, 'field') : undefined;
  }

  /**
   * `belongsToMany`의 조인 테이블을 만든다(문자열 `through`) 또는 조인 모델에 외래 키를 더한다.
   *
   * @param association 연관 정보
   * @param node 위치
   */
  private addJunction(association: Association, node: ts.Node): void {
    const { source, target, options, as } = association;
    const through = (options === undefined ? undefined : this.evaluator.propertyOf(options, 'through')) ?? undefined;
    const throughValue = through === undefined ? undefined : this.evaluator.valueOf(through);
    const throughName = throughValue?.kind === 'string' ? throughValue.value
      : throughValue?.kind === 'object' ? this.stringOption(throughValue.node, 'model') ?? undefined : undefined;
    const isSelf = source === target;
    const foreignKey = this.foreignKeyName(options, () => camelize(`${source.singular}_${source.primaryKey}`));
    const otherKey = this.otherKeyName(options, () => (isSelf && as === null ? undefined : camelize(`${isSelf && typeof as === 'string' ? singularize(as) : target.singular}_${target.primaryKey}`)));
    const throughModel = throughName === undefined && through !== undefined ? this.modelOf(through) : undefined;
    if (throughModel !== undefined) {
      this.addForeignKey(throughModel, foreignKey, options, node);
      this.addForeignKey(throughModel, otherKey, undefined, node);
      return;
    }
    if (throughName === undefined || this.define === undefined || this.unverifiedModels.has(source)) {
      bump(this.counts.unreadableDeclarations, SEQUELIZE);
      return;
    }
    this.extras.push(this.junctionDeclaration(association, throughName, [foreignKey, otherKey], node));
  }

  /**
   * `otherKey` 옵션의 속성 이름, 없으면 기본 이름이다.
   *
   * @param options 연관 옵션
   * @param fallback 기본 이름 계산
   * @returns 속성 이름 또는 undefined
   */
  private otherKeyName(options: ts.ObjectLiteralExpression | undefined, fallback: () => string | undefined): string | undefined {
    const member = options === undefined ? undefined : this.evaluator.propertyOf(options, 'otherKey');
    if (member === undefined) return fallback();
    const value = member === null ? undefined : this.evaluator.valueOf(member);
    if (value?.kind === 'string') return value.value;
    return value?.kind === 'object' ? this.stringOption(value.node, 'name') ?? undefined : undefined;
  }

  /**
   * 문자열 `through`의 조인 테이블 선언이다. 조인 모델은 원본 모델 옵션(`underscored`·타임스탬프 이름·스키마)을
   * 물려받고(`associations/mixin.js`), 타임스탬프는 연관·전역 옵션을 따른다.
   *
   * @param association 연관 정보
   * @param table 조인 테이블 이름
   * @param keys 외래 키 속성 이름
   * @param node 위치
   * @returns 추가 선언
   */
  private junctionDeclaration(association: Association, table: string, keys: readonly (string | undefined)[], node: ts.Node): ExtraDeclaration {
    const { source, options } = association;
    const inherited = source.options;
    const ownTimestamps = options === undefined ? undefined : this.booleanOption(options, 'timestamps');
    // 읽지 못한 `timestamps`는 켜진 것으로 추측하지 않는다(타임스탬프 컬럼을 내지 않는다).
    const timestamps = ownTimestamps === null ? false : ownTimestamps ?? this.define?.timestamps ?? true;
    const junction: SequelizeModelOptions = { ...inherited, paranoid: false, timestamps, tableName: table };
    const columns = keys.filter((key): key is string => key !== undefined).map((key) => underscoredIf(key, junction.underscored));
    for (const [attribute] of timestampAttributes(junction)) columns.push(underscoredIf(attribute, junction.underscored));
    return { symbol: `${source.symbol}.${table}`, node, table: { channel: qualifiedChannel(junction.schema, table), dynamic: false }, columns };
  }

  /**
   * 식이 객체 리터럴(또는 그것을 담은 const)이면 돌려준다.
   *
   * @param expression 식
   * @returns 객체 리터럴 또는 undefined
   */
  private objectOf(expression: ts.Expression): ts.ObjectLiteralExpression | undefined {
    const inner = unwrap(expression);
    if (ts.isObjectLiteralExpression(inner)) return inner;
    const value = this.evaluator.valueOf(inner);
    return value.kind === 'object' ? value.node : undefined;
  }

  /**
   * 옵션 객체의 문자열 속성이다. "없음"과 "읽지 못함"을 구분한다: 읽지 못한 명시 이름을 기본 이름으로 대체하면 없는
   * 테이블·컬럼을 정적 사실로 내게 된다.
   *
   * @param object 옵션 객체
   * @param key 속성 이름
   * @returns 문자열, 속성이 없으면 undefined, 읽지 못하면(비리터럴·가려진 스프레드·바뀌는 객체) null(계수한다)
   */
  private stringOption(object: ts.ObjectLiteralExpression, key: string): string | undefined | null {
    const member = this.evaluator.propertyOf(object, key);
    if (member === undefined) return undefined;
    const value = member === null ? undefined : this.evaluator.valueOf(member);
    if (value?.kind === 'string') return value.value;
    bump(this.counts.unreadableDeclarations, SEQUELIZE);
    return null;
  }
}

/** 연관 호출 하나의 정보다. */
interface Association {
  readonly call: ts.CallExpression;
  readonly source: SequelizeModel;
  readonly target: SequelizeModel;
  readonly options: ts.ObjectLiteralExpression | undefined;
  /** 별칭(`as`)이다. 읽지 못하면 null이다. */
  readonly as: string | undefined | null;
}

/** 옵션 객체 하나를 읽은 결과다. */
interface ReadOptions {
  /** 모든 이름 옵션을 읽었을 때의 옵션이다. 하나라도 읽지 못했으면 undefined다. */
  readonly verified: SequelizeModelOptions | undefined;
  /** `tableName`·`schema`를 읽었을 때의 옵션이다(명시 테이블 이름만 정하는 데 쓴다). 읽지 못했으면 undefined다. */
  readonly naming: SequelizeModelOptions | undefined;
}

/**
 * 읽은 옵션 값에서 "읽지 못함"(null)을 걸러 내고 그 키를 적는다.
 *
 * @param value 옵션 값(읽지 못하면 null)
 * @param key 옵션 이름
 * @param unread 읽지 못한 옵션 이름(추가된다)
 * @returns 값 또는 undefined
 */
function known<T>(value: T | undefined | null, key: string, unread: Set<string>): T | undefined {
  if (value === null) unread.add(key);
  return value ?? undefined;
}

/**
 * 모델을 값으로 감싼다.
 *
 * @param model 모델 또는 undefined
 * @returns 값 또는 undefined
 */
function modelValue(model: SequelizeModel | undefined): OrmValue | undefined {
  return model === undefined ? undefined : { kind: 'sequelize-model', model };
}

/**
 * 값이 `Sequelize` 클래스(이름 있는 export 또는 CommonJS 모듈 자체)인지 본다.
 *
 * @param value 값
 * @returns 맞으면 true
 */
function isSequelizeClass(value: OrmValue): boolean {
  return value.kind === 'external' && value.module === SEQUELIZE && ['Sequelize', '*', 'default', 'Sequelize.Sequelize'].includes(value.name);
}

/**
 * 식이 `associate(models)` 메서드·함수의 첫 매개변수인지 본다(sequelize-cli 관용구).
 *
 * @param expression 식
 * @returns 맞으면 true
 */
function isAssociateModelsParameter(expression: ts.Expression): boolean {
  if (!ts.isIdentifier(expression)) return false;
  for (let current: ts.Node | undefined = expression.parent; current !== undefined; current = current.parent) {
    if (!ts.isFunctionLike(current)) continue;
    const first = current.parameters[0];
    const name = current.name !== undefined && ts.isIdentifier(current.name) ? current.name.text
      : ts.isPropertyAssignment(current.parent) || ts.isBinaryExpression(current.parent) ? associateTargetName(current.parent) : undefined;
    return name === 'associate' && first !== undefined && ts.isIdentifier(first.name) && first.name.text === expression.text;
  }
  return false;
}

/**
 * `User.associate = function (models) {…}`·`{ associate: (models) => … }`의 이름 자리다.
 *
 * @param parent 함수의 부모
 * @returns 이름 또는 undefined
 */
function associateTargetName(parent: ts.PropertyAssignment | ts.BinaryExpression): string | undefined {
  if (ts.isPropertyAssignment(parent)) return propertyNameText(parent.name);
  return ts.isPropertyAccessExpression(parent.left) ? parent.left.name.text : undefined;
}

/**
 * `new Sequelize(…)`의 옵션 객체다. Sequelize 6 생성자는 인자 수로 옵션 자리를 정한다: 하나면 그 인자(객체일 때), 둘이면
 * 둘째(`(uri, options)`, 객체일 때), 셋 이상이면 넷째(`(database, username, password, options)`)다. 옵션 자리의 인자를 객체로
 * 읽지 못했고 문자열임이 구문으로 보이지도 않으면 "옵션 없음"이 아니라 모름이다.
 *
 * @param args 인자 목록
 * @param evaluator 평가기
 * @returns 객체 리터럴, undefined(옵션 없음), 또는 `'unknown'`(줬지만 읽지 못함)
 */
function constructorOptions(args: readonly ts.Expression[], evaluator: OrmEvaluator): ts.ObjectLiteralExpression | undefined | 'unknown' {
  const slot = args.length >= 3 ? args[3] : args[args.length - 1];
  if (slot !== undefined) {
    const value = evaluator.valueOf(slot);
    if (value.kind === 'object') return value.node;
    if (value.kind !== 'string' && !looksLikeString(slot, evaluator, 0)) return 'unknown';
  }
  // 옵션 자리가 비었거나 문자열이면, 예전처럼 다른 자리의 객체 인자를 옵션으로 읽는다(`(database, username, { … })`).
  for (let index = args.length - 1; index >= 0; index--) {
    const value = evaluator.valueOf(args[index]!);
    if (value.kind === 'object') return value.node;
  }
  return undefined;
}

/**
 * 식이 문자열임이 구문으로 보이는지 본다: 문자열·템플릿 리터럴, `+` 연결, `process.env.X`·`import.meta.env.X`, `String(…)`,
 * 양쪽이 모두 그런 `??`·`||`, `as string`, 그리고 `: string`으로 선언했거나 그런 식을 초기값으로 가진, 다시 쓰지 않는 변수와
 * `: string` 매개변수다. 연결 URI·비밀번호 같은 인자를 읽지 못한 옵션 객체와 구별하는 데 쓴다. 예전에는 변수를 따라가지 않아
 * `const uri = process.env.DATABASE_URL as string; new Sequelize(uri)`를 읽지 못한 옵션으로 보고 기본 이름을 포기했다
 * (재검토 2차 M6, 회귀).
 *
 * @param expression 식
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 문자열로 보이면 true
 */
function looksLikeString(expression: ts.Expression, evaluator: OrmEvaluator, depth: number): boolean {
  let node = expression;
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) node = node.expression;
  if (depth > 4) return false;
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    // `as string`은 값을 바꾸지 않는다: 안쪽이 눈에 보이는 객체면(`opts as string`) 단언을 믿지 않는다. 예전에는 단언만 보고
    // `let uri: string = opts as string`의 옵션 객체를 연결 URI로 읽었다(재검토 5차 M6).
    if (node.type.kind === ts.SyntaxKind.StringKeyword) return !holdsNonString(node.expression, evaluator, 0);
    return looksLikeString(node.expression, evaluator, depth + 1);
  }
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    if (operator === ts.SyntaxKind.PlusToken) return looksLikeString(node.left, evaluator, depth + 1) || looksLikeString(node.right, evaluator, depth + 1);
    const fallback = operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken;
    return fallback && looksLikeString(node.left, evaluator, depth + 1) && looksLikeString(node.right, evaluator, depth + 1);
  }
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === 'String';
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return isEnvironmentObject(node.expression);
  return ts.isIdentifier(node) && bindingLooksLikeString(node, evaluator, depth);
}

/**
 * 식의 값이 문자열이 아님이 구문으로 보이는지 본다: 객체·배열 리터럴, `new`, 함수·클래스 식, 숫자·불리언·`null` 리터럴, 그리고
 * 그런 값을 초기값·대입값으로 받은 변수와 그런 갈래가 있는 조건식·`??`·`||`다. 타입 단언과 괄호는 벗기고 본다. 호출 결과처럼
 * 보이지 않는 값은 아니라고 답한다(단언을 믿는다).
 *
 * 속성 접근(`cfg.db`)은 그 속성의 값을 따라간다({@link memberSources}): 값이 보이면 그 값으로 답하고, 보이지 않는데 뿌리가
 * `any`로 선언한 변수면 무엇이든 담길 수 있으므로 문자열이 아닐 수 있다고 답한다. 예전에는 속성 접근을 보이지 않는 값으로 넘겨
 * `const cfg: any = { db: true ? { define: { freezeTableName: true } } : undefined }; new Sequelize(cfg.db as string)`의 옵션
 * 객체를 연결 URI로 읽었다(재검토 6차 M6).
 *
 * @param expression 식
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 문자열이 아닌 값을 담을 수 있으면 true
 */
function holdsNonString(expression: ts.Expression, evaluator: OrmEvaluator, depth: number): boolean {
  let node = expression;
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  if (depth > 8) return true;
  if (ts.isObjectLiteralExpression(node) || ts.isArrayLiteralExpression(node) || ts.isNewExpression(node) || ts.isFunctionLike(node) || ts.isClassExpression(node)) return true;
  if (ts.isNumericLiteral(node) || node.kind === ts.SyntaxKind.TrueKeyword || node.kind === ts.SyntaxKind.FalseKeyword || node.kind === ts.SyntaxKind.NullKeyword) return true;
  if (ts.isConditionalExpression(node)) return holdsNonString(node.whenTrue, evaluator, depth + 1) || holdsNonString(node.whenFalse, evaluator, depth + 1);
  if (ts.isBinaryExpression(node)) {
    const operator = node.operatorToken.kind;
    const fallback = operator === ts.SyntaxKind.QuestionQuestionToken || operator === ts.SyntaxKind.BarBarToken;
    return fallback && (holdsNonString(node.left, evaluator, depth + 1) || holdsNonString(node.right, evaluator, depth + 1));
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    if (isEnvironmentObject(node.expression)) return false;
    const members = memberSources(node, evaluator, depth + 1);
    return members === 'opaque' ? rootIsAny(node, evaluator) : members.some((member) => holdsNonString(member, evaluator, depth + 1));
  }
  if (!ts.isIdentifier(node)) return false;
  return (variableSources(node, evaluator) ?? []).some((source) => holdsNonString(source, evaluator, depth + 1));
}

/**
 * 식별자가 가리키는 변수가 담을 수 있는 값 식(초기값과 단순 대입의 오른쪽)이다.
 *
 * @param identifier 식별자
 * @param evaluator 평가기
 * @returns 값 식 목록, 변수 선언이 아니면 undefined
 */
function variableSources(identifier: ts.Identifier, evaluator: OrmEvaluator): ts.Expression[] | undefined {
  const origin = evaluator.binder.originOf(identifier);
  const declaration = origin.kind === 'declaration' ? origin.declaration : undefined;
  if (declaration === undefined || !ts.isVariableDeclaration(declaration)) return undefined;
  const symbol = evaluator.binder.declaredSymbol(declaration);
  const assigned = symbol === undefined ? [] : evaluator.binder.writes.writes(symbol)?.assignments ?? [];
  return [...(declaration.initializer === undefined ? [] : [declaration.initializer]), ...assigned.map((assignment) => assignment.right)];
}

/**
 * 속성 접근 `owner.name`이 꺼낼 수 있는 값 식을 모은다. 소유 객체를 변수의 초기값·대입값, 조건식·`??`·`||`의 갈래, 안쪽 속성
 * 접근으로 따라가 객체 리터럴에 닿으면 그 속성의 값 식이다. 객체 리터럴에 닿지 못하거나(호출 결과, 매개변수, import), 속성이
 * 리터럴에 없거나 전개에 가릴 수 있거나, 키를 모르거나, 그 객체가 선언 뒤에 바뀔 수 있으면 `'opaque'`다.
 *
 * @param access 속성 접근
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 값 식 목록 또는 `'opaque'`
 */
function memberSources(access: ts.PropertyAccessExpression | ts.ElementAccessExpression, evaluator: OrmEvaluator, depth: number): ts.Expression[] | 'opaque' {
  const name = ts.isPropertyAccessExpression(access) ? access.name.text
    : ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined;
  const owners = name === undefined ? 'opaque' : objectSources(access.expression, evaluator, depth);
  if (name === undefined || owners === 'opaque') return 'opaque';
  const members: ts.Expression[] = [];
  for (const owner of owners) {
    const member = owner.properties.some((property) => ts.isSpreadAssignment(property)) ? undefined : objectMember(owner, name);
    if (member === undefined) return 'opaque';
    members.push(member);
  }
  return members;
}

/**
 * 식이 가리킬 수 있는 객체 리터럴을 모은다({@link memberSources}의 소유 객체 쪽).
 *
 * @param expression 소유 객체 식
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 객체 리터럴 목록 또는 `'opaque'`
 */
function objectSources(expression: ts.Expression, evaluator: OrmEvaluator, depth: number): ts.ObjectLiteralExpression[] | 'opaque' {
  let node = expression;
  while (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) node = node.expression;
  if (depth > 8) return 'opaque';
  if (ts.isObjectLiteralExpression(node)) return [node];
  let candidates: readonly ts.Expression[] | 'opaque' | undefined;
  if (ts.isConditionalExpression(node)) candidates = [node.whenTrue, node.whenFalse];
  else if (ts.isBinaryExpression(node) && (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || node.operatorToken.kind === ts.SyntaxKind.BarBarToken)) candidates = [node.left, node.right];
  else if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) candidates = memberSources(node, evaluator, depth + 1);
  else if (ts.isIdentifier(node)) candidates = isMutatedBinding(node, evaluator) ? 'opaque' : variableSources(node, evaluator);
  if (candidates === undefined || candidates === 'opaque' || candidates.length === 0) return 'opaque';
  const objects: ts.ObjectLiteralExpression[] = [];
  for (const candidate of candidates) {
    const found = objectSources(candidate, evaluator, depth + 1);
    if (found === 'opaque') return 'opaque';
    objects.push(...found);
  }
  return objects;
}

/**
 * 식별자가 가리키는 객체의 속성(안쪽 포함)이 선언 뒤에 바뀔 수 있는지 본다. 바뀔 수 있으면 리터럴에 적힌 값이 읽는 시점의 값이
 * 아닐 수 있다.
 *
 * @param identifier 식별자
 * @param evaluator 평가기
 * @returns 바뀔 수 있으면 true
 */
function isMutatedBinding(identifier: ts.Identifier, evaluator: OrmEvaluator): boolean {
  const origin = evaluator.binder.originOf(identifier);
  const symbol = origin.kind === 'declaration' ? evaluator.binder.declaredSymbol(origin.declaration) : undefined;
  return symbol !== undefined && (evaluator.binder.writes.isMutated(symbol) || evaluator.binder.writes.isDeeplyMutated(symbol));
}

/**
 * 속성 접근 사슬의 뿌리가 `any`로 선언한 변수·매개변수인지 본다. `any`인 객체의 속성은 표기와 상관없이 무엇이든 담는다.
 *
 * @param access 속성 접근
 * @param evaluator 평가기
 * @returns `any`로 선언했으면 true
 */
function rootIsAny(access: ts.Expression, evaluator: OrmEvaluator): boolean {
  let root = access;
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root) || ts.isParenthesizedExpression(root) || ts.isNonNullExpression(root)) root = root.expression;
  if (!ts.isIdentifier(root)) return false;
  const origin = evaluator.binder.originOf(root);
  const declaration = origin.kind === 'declaration' ? origin.declaration : undefined;
  if (declaration === undefined || (!ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration))) return false;
  return declaration.type?.kind === ts.SyntaxKind.AnyKeyword;
}

/**
 * 식별자가 가리키는 변수·매개변수가 문자열임이 선언에서 보이는지 본다. 다시 쓰는 변수는 초기값을 믿지 않는다. `: string` 표기도
 * 다시 대입한 값이 모두 문자열로 보일 때만 믿는다 — `any` 값은 표기를 거스르지 않고 들어간다:
 * `let uri: string = …; const opts: any = { … }; uri = opts; new Sequelize(uri)`의 `uri`는 옵션 객체다(재검토 3차 M6).
 * 초기값도 같다: `let uri: string = opts`는 처음부터 옵션 객체를 담는다. 초기값이 있으면 그것이 문자열로 보일 때만 표기를 믿는다.
 * 예전에는 다시 대입한 값만 확인해, 초기값이 `any` 옵션 객체인 변수를 URI로 읽고 `freezeTableName`을 놓쳤다(재검토 4차 M6).
 *
 * @param identifier 식별자
 * @param evaluator 평가기
 * @param depth 따라간 깊이
 * @returns 문자열로 보이면 true
 */
function bindingLooksLikeString(identifier: ts.Identifier, evaluator: OrmEvaluator, depth: number): boolean {
  const origin = evaluator.binder.originOf(identifier);
  const declaration = origin.kind === 'declaration' ? origin.declaration : undefined;
  if (declaration === undefined || (!ts.isVariableDeclaration(declaration) && !ts.isParameter(declaration))) return false;
  const symbol = evaluator.binder.declaredSymbol(declaration);
  const reassigned = symbol !== undefined && evaluator.binder.writes.isReassigned(symbol);
  if (declaration.type !== undefined) {
    if (declaration.type.kind !== ts.SyntaxKind.StringKeyword) return false;
    if (declaration.initializer !== undefined && !looksLikeString(declaration.initializer, evaluator, depth + 1)) return false;
    if (!reassigned) return true;
    const writes = evaluator.binder.writes.writes(symbol);
    return writes !== undefined && writes.plain && writes.assignments.every((assignment) => looksLikeString(assignment.right, evaluator, depth + 1));
  }
  if (!ts.isVariableDeclaration(declaration) || declaration.initializer === undefined) return false;
  if (symbol === undefined || reassigned) return false;
  return looksLikeString(declaration.initializer, evaluator, depth + 1);
}

/**
 * 식이 환경 변수 객체(`process.env`, `import.meta.env`)인지 본다. 그 속성은 문자열(또는 undefined)이다.
 *
 * @param expression 식
 * @returns 맞으면 true
 */
function isEnvironmentObject(expression: ts.Expression): boolean {
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== 'env') return false;
  const owner = expression.expression;
  return (ts.isIdentifier(owner) && owner.text === 'process') || (ts.isMetaProperty(owner) && owner.name.text === 'meta');
}

/** 전역 define을 확정하지 못했을 때 모델 자신의 옵션만으로 만든 부분 옵션 표식이다. */
const partialOptions = new WeakSet<SequelizeModelOptions>();

/**
 * 전역 define을 확정하지 못했을 때도 모델이 직접 준 이름 옵션(`tableName`, `freezeTableName`, `schema`)으로
 * 테이블 이름을 정할 수 있게 부분 옵션을 만든다. `underscored`·복수화는 전역 옵션에 달려 있어 확정하지 않는다.
 *
 * @param own 모델 옵션(읽지 못했으면 undefined)
 * @returns 부분 옵션 또는 undefined
 */
function explicitNaming(own: SequelizeModelOptions | undefined): SequelizeModelOptions | undefined {
  if (own === undefined || (own.tableName === undefined && own.freezeTableName !== true)) return undefined;
  const partial: SequelizeModelOptions = { tableName: own.tableName, freezeTableName: own.freezeTableName, schema: own.schema };
  partialOptions.add(partial);
  return partial;
}

/**
 * 테이블 이름 규칙(`tableName` → `freezeTableName` → `underscoredIf(pluralize(modelName))`)이다. 부분 옵션은 복수화
 * 규칙을 쓰지 않는다(전역 `underscored`를 모른다).
 *
 * @param modelName 모델 이름
 * @param options 옵션
 * @returns 테이블 이름 또는 undefined(확정 불가)
 */
function derivedTableName(modelName: string | undefined, options: SequelizeModelOptions): string | undefined {
  if (options.tableName !== undefined) return options.tableName;
  if (modelName === undefined) return undefined;
  if (options.freezeTableName === true) return modelName;
  return isPartial(options) ? undefined : underscoredIf(pluralize(modelName), options.underscored);
}

/**
 * 옵션이 전역 define 없이 만든 부분 옵션인지 본다.
 *
 * @param options 옵션
 * @returns 부분 옵션이면 true
 */
function isPartial(options: SequelizeModelOptions): boolean {
  return partialOptions.has(options);
}

/**
 * 전역 define 옵션 위에 모델 옵션을 덮는다(`Utils.merge`: undefined는 덮지 않는다).
 *
 * @param base 전역 옵션
 * @param own 모델 옵션
 * @returns 병합 옵션
 */
function mergeOptions(base: SequelizeModelOptions, own: SequelizeModelOptions): SequelizeModelOptions {
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(own)) if (value !== undefined) result[key] = value;
  return result as SequelizeModelOptions;
}

/**
 * 속성 정의가 `DataTypes.VIRTUAL`(컬럼 없음)인지 본다.
 *
 * @param definition 속성 정의 객체 또는 타입 식
 * @returns VIRTUAL이면 true
 */
function isVirtual(definition: ts.Expression): boolean {
  const type = ts.isObjectLiteralExpression(definition) ? objectMember(definition, 'type') : definition;
  if (type === undefined) return false;
  const inner = ts.isCallExpression(type) ? type.expression : type;
  return ts.isPropertyAccessExpression(inner) && inner.name.text === 'VIRTUAL';
}

/**
 * 조건이 참이면 inflection `underscore`를 적용한다(Sequelize `underscoredIf`).
 *
 * @param text 이름
 * @param condition 적용 여부
 * @returns 이름
 */
export function underscoredIf(text: string, condition: boolean | undefined): string {
  return condition === true ? underscore(text) : text;
}

/**
 * 옵션이 켜는 타임스탬프·버전 속성 이름이다(`init`의 `_timestampAttributes`·`_versionAttribute`).
 *
 * @param options 병합 옵션
 * @returns [속성 이름] 목록
 */
function timestampAttributes(options: SequelizeModelOptions): [string][] {
  const result: [string][] = [];
  if (options.timestamps !== false) {
    if (options.createdAt !== false) result.push([options.createdAt ?? 'createdAt']);
    if (options.updatedAt !== false) result.push([options.updatedAt ?? 'updatedAt']);
    if (options.paranoid === true && options.deletedAt !== false) result.push([options.deletedAt ?? 'deletedAt']);
  }
  if (options.version !== undefined && options.version !== false) result.push([typeof options.version === 'string' ? options.version : 'version']);
  return result;
}

/**
 * 자동 추가 속성(`id`, 타임스탬프, 버전)을 모델에 더한다(`_addDefaultAttributes`).
 *
 * @param model 모델
 * @param options 병합 옵션
 * @param primary 선언한 주 키 속성
 * @param node 위치
 */
function addDefaultAttributes(model: SequelizeModel, options: SequelizeModelOptions, primary: string | undefined, node: ts.Node): void {
  const add = (key: string): void => {
    if (!model.attributes.has(key)) model.attributes.set(key, { key, column: underscoredIf(key, model.underscored), node } satisfies OrmColumn);
  };
  if (primary === undefined) add('id');
  for (const [attribute] of timestampAttributes(options)) add(attribute);
}
