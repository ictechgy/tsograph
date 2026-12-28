/**
 * Prisma Client 인자 안의 관계 필드를 따라가 연산이 함께 쓰는 테이블을 읽는다.
 *
 * `include`·`select`·`where`·`orderBy`·`data`(중첩 쓰기)는 관계 필드 이름으로 다른 모델을 읽거나 쓴다. 관계가 어느 모델을
 * 가리키는지는 스키마 이름 표가 정하고, 암시적 다대다면 조인 테이블도 함께 쓴다. 관계를 끄는 값(`false`·`undefined`·`null`)과
 * 빈 객체는 사용이 아니다. 값이 변수·전개·호출이라 관계를 담았는지 모르면 사실 대신 개수로 센다. 컬럼은 최상위 키에서만 읽는
 * 기존 규칙을 그대로 두고 여기서는 테이블만 낸다.
 */

import ts from 'typescript';

import { unwrap } from './orm/orm-facts.ts';
import type { CatalogModel, CatalogRelation } from './prisma-catalog.ts';

/** 관계를 따라가는 깊이 상한이다. 넘으면 읽지 않은 값으로 센다. */
const MAX_RELATION_DEPTH = 16;

/** 인자 객체의 키 → 그 값을 읽는 방법이다. */
const argumentReaders: ReadonlyMap<string, 'selection' | 'filter' | 'write' | 'order'> = new Map([
  ['select', 'selection'], ['include', 'selection'], ['where', 'filter'], ['cursor', 'filter'],
  ['data', 'write'], ['create', 'write'], ['update', 'write'], ['orderBy', 'order'],
]);

/** 같은 모델의 조건을 묶는 키다. */
const logicalKeys: ReadonlySet<string> = new Set(['AND', 'OR', 'NOT']);

/** 관계 조건의 연산자다. 안쪽 객체가 대상 모델의 조건이다. */
const relationFilterKeys: ReadonlySet<string> = new Set(['some', 'every', 'none', 'is', 'isNot']);

/** 관계 자리의 읽기 결과를 받는 곳이다. */
export interface RelationTarget {
  /**
   * 관계 사용 하나를 받는다.
   *
   * @param relation 관계
   * @param at 위치로 쓸 관계 키 노드
   */
  readonly use: (relation: CatalogRelation, at: ts.Node) => void;
  /** 관계를 담았는지 모르는 값 하나를 받는다. */
  readonly unresolved: () => void;
}

/** 객체 항목 하나다. 값이 없으면 메서드처럼 값으로 읽지 못하는 항목이다. */
interface Entry {
  readonly key: string;
  readonly value: ts.Expression | undefined;
  readonly at: ts.Node;
}

/** delegate 연산 하나의 인자를 읽는다. */
export class PrismaRelationReader {
  /** 결과를 받는 곳이다. */
  private readonly target: RelationTarget;
  /** 이미 센 읽지 못한 값이다. 한 객체를 연산 이름과 필드 이름으로 두 번 읽어도 한 번만 센다. */
  private readonly counted = new Set<ts.Node>();

  /**
   * @param target 결과를 받는 곳
   */
  constructor(target: RelationTarget) {
    this.target = target;
  }

  /**
   * 연산 인자(또는 관계 아래의 같은 모양 객체)를 읽는다.
   *
   * @param value 인자 식
   * @param model 인자의 모델
   * @param depth 따라간 깊이
   */
  readArguments(value: ts.Expression, model: CatalogModel, depth = 0): void {
    for (const { key, value: inner, at } of this.entries(value, model, depth)) {
      const reader = argumentReaders.get(key);
      if (reader === undefined) continue;
      if (inner === undefined) this.unresolved(model, at);
      else if (reader === 'selection') this.readSelection(inner, model, depth);
      else if (reader === 'filter') this.readFilter(inner, model, depth);
      else if (reader === 'write') this.readWrite(inner, model, depth);
      else this.readOrder(inner, model, depth);
    }
  }

  /**
   * `include`·`select` 객체를 읽는다.
   *
   * @param value 값
   * @param model 모델
   * @param depth 깊이
   */
  private readSelection(value: ts.Expression, model: CatalogModel, depth: number): void {
    for (const { key, value: inner, at } of this.entries(value, model, depth)) {
      if (key === '_count' && inner !== undefined) {
        this.readCount(inner, model, at, depth);
        continue;
      }
      const relation = model.relations.get(key);
      if (relation === undefined) continue;
      const values = inner === undefined ? [] : enabledValues(inner);
      if (inner !== undefined && values.length === 0) continue;
      this.target.use(relation, at);
      if (inner === undefined) this.unresolved(relation.target, at);
      for (const entry of values) if (entry.kind !== ts.SyntaxKind.TrueKeyword) this.readArguments(entry, relation.target, depth + 1);
    }
  }

  /**
   * `_count` 선택을 읽는다. `true`는 모든 목록 관계를 센다.
   *
   * @param value 값
   * @param model 모델
   * @param at `_count` 키 노드
   * @param depth 깊이
   */
  private readCount(value: ts.Expression, model: CatalogModel, at: ts.Node, depth: number): void {
    for (const entry of enabledValues(value)) {
      if (entry.kind === ts.SyntaxKind.TrueKeyword) {
        for (const relation of model.relations.values()) if (relation.isList) this.target.use(relation, at);
      } else {
        this.readArguments(entry, model, depth + 1);
      }
    }
  }

  /**
   * `where` 조건을 읽는다.
   *
   * @param value 값(배열이면 원소마다)
   * @param model 모델
   * @param depth 깊이
   */
  private readFilter(value: ts.Expression, model: CatalogModel, depth: number): void {
    for (const { key, value: inner, at } of this.entries(value, model, depth)) {
      if (logicalKeys.has(key) && inner !== undefined) {
        this.readFilter(inner, model, depth + 1);
        continue;
      }
      const relation = model.relations.get(key);
      if (relation === undefined || !this.usesRelation(relation, inner, at)) continue;
      for (const nested of this.entries(inner!, relation.target, depth + 1)) {
        if (relationFilterKeys.has(nested.key) && nested.value !== undefined) this.readFilter(nested.value, relation.target, depth + 2);
      }
      // `where: { author: { name: 'x', team: { … } } }`는 `is`를 줄여 쓴 대상 모델의 조건이다.
      if (!relation.isList) this.readFilter(inner!, relation.target, depth + 1);
    }
  }

  /**
   * `data`·`create`·`update`의 중첩 쓰기를 읽는다.
   *
   * @param value 값(배열이면 원소마다)
   * @param model 모델
   * @param depth 깊이
   */
  private readWrite(value: ts.Expression, model: CatalogModel, depth: number): void {
    for (const { key, value: inner, at } of this.entries(value, model, depth)) {
      const relation = model.relations.get(key);
      if (relation === undefined || !this.usesRelation(relation, inner, at)) continue;
      for (const operation of this.entries(inner!, relation.target, depth + 1)) {
        if (operation.value !== undefined) this.readWriteOperation(operation.key, operation.value, relation.target, depth + 2);
      }
    }
  }

  /**
   * 중첩 쓰기 연산 하나(`create`, `connectOrCreate`, `updateMany` 등)의 값을 읽는다.
   *
   * @param operation 연산 이름
   * @param value 값
   * @param model 대상 모델
   * @param depth 깊이
   */
  private readWriteOperation(operation: string, value: ts.Expression, model: CatalogModel, depth: number): void {
    if (operation === 'create') {
      this.readWrite(value, model, depth);
    } else if (['connect', 'disconnect', 'set', 'delete', 'deleteMany'].includes(operation)) {
      this.readFilter(value, model, depth);
    } else if (['createMany', 'connectOrCreate', 'update', 'updateMany', 'upsert'].includes(operation)) {
      this.readArguments(value, model, depth);
      // 일대일 `update: { name: 'x' }`는 `data` 없이 필드를 바로 적는다.
      if (operation === 'update') this.readWrite(value, model, depth);
    }
  }

  /**
   * `orderBy`를 읽는다.
   *
   * @param value 값(배열이면 원소마다)
   * @param model 모델
   * @param depth 깊이
   */
  private readOrder(value: ts.Expression, model: CatalogModel, depth: number): void {
    for (const { key, value: inner, at } of this.entries(value, model, depth)) {
      const relation = model.relations.get(key);
      if (relation !== undefined && this.usesRelation(relation, inner, at)) this.readOrder(inner!, relation.target, depth + 1);
    }
  }

  /**
   * 조건·쓰기·정렬의 관계 값이 실제 사용이면 알리고, 안쪽을 더 읽을 수 있는지 돌려준다. 빈 객체와 모든 연산이 꺼진
   * 객체(`{ create: undefined }`)는 사용이 아니다.
   *
   * @param relation 관계
   * @param value 관계 키의 값
   * @param at 관계 키 노드
   * @returns 값을 따라 내려갈 수 있으면 true
   */
  private usesRelation(relation: CatalogRelation, value: ts.Expression | undefined, at: ts.Node): boolean {
    if (value !== undefined && !enabledValues(value).some(isPopulated)) return false;
    this.target.use(relation, at);
    if (value === undefined) this.unresolved(relation.target, at);
    return value !== undefined;
  }

  /**
   * 값이 될 수 있는 객체 리터럴들의 항목을 모은다. 배열은 원소마다, 조건식은 갈래마다, 전개는 전개한 객체를 이어 읽는다.
   *
   * @param value 값
   * @param model 값의 모델(관계가 없으면 읽지 못해도 잃는 것이 없다)
   * @param depth 깊이
   * @returns 항목 목록
   */
  private entries(value: ts.Expression, model: CatalogModel, depth: number): Entry[] {
    if (depth > MAX_RELATION_DEPTH) {
      this.unresolved(model, value);
      return [];
    }
    const result: Entry[] = [];
    const pending = [value];
    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
      for (const expression of enabledValues(current)) {
        if (ts.isArrayLiteralExpression(expression)) {
          pending.push(...[...expression.elements].reverse());
        } else if (ts.isObjectLiteralExpression(expression)) {
          for (const property of expression.properties) {
            if (ts.isSpreadAssignment(property)) {
              pending.push(property.expression);
              continue;
            }
            const key = staticKey(property.name);
            if (key === undefined) this.unresolved(model, property);
            else result.push({ key, value: propertyValue(property), at: property.name });
          }
        } else if (!isScalarLiteral(expression)) {
          this.unresolved(model, expression);
        }
      }
    }
    return result;
  }

  /**
   * 읽지 못한 값을 센다. 모델에 관계가 없으면 그 값이 다른 테이블을 쓸 수 없으므로 세지 않는다.
   *
   * @param model 값의 모델
   * @param node 읽지 못한 값
   */
  private unresolved(model: CatalogModel, node: ts.Node): void {
    if (model.relations.size === 0 || this.counted.has(node)) return;
    this.counted.add(node);
    this.target.unresolved();
  }
}

/**
 * 객체 항목의 값 식이다. 줄임 속성은 이름이 곧 값이다.
 *
 * @param property 항목
 * @returns 값 식 또는 undefined(메서드·접근자)
 */
function propertyValue(property: Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>): ts.Expression | undefined {
  if (ts.isPropertyAssignment(property)) return property.initializer;
  return ts.isShorthandPropertyAssignment(property) ? property.name : undefined;
}

/**
 * 속성 이름의 정적 키다.
 *
 * @param name 속성 이름
 * @returns 키 또는 undefined(계산된 이름)
 */
function staticKey(name: ts.PropertyName): string | undefined {
  if (ts.isComputedPropertyName(name)) return ts.isStringLiteralLike(name.expression) ? name.expression.text : undefined;
  return name.text;
}

/**
 * 식이 될 수 있는 값들을 돌려준다: 래퍼를 벗기고 조건식·단락 평가는 갈래로 나누며, 관계를 끄는 값은 뺀다.
 *
 * @param expression 식
 * @returns 값 식 목록
 */
function enabledValues(expression: ts.Expression): ts.Expression[] {
  const inner = unwrap(expression);
  if (ts.isConditionalExpression(inner)) return [...enabledValues(inner.whenTrue), ...enabledValues(inner.whenFalse)];
  if (ts.isBinaryExpression(inner)) {
    const operator = inner.operatorToken.kind;
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken) return enabledValues(inner.right);
    if (operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken) {
      return [...enabledValues(inner.left), ...enabledValues(inner.right)];
    }
  }
  return isDisabled(inner) ? [] : [inner];
}

/**
 * 관계를 끄는 값(`false`·`null`·`undefined`·`Prisma.skip`)인지 본다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 끄는 값이면 true
 */
function isDisabled(expression: ts.Expression): boolean {
  return expression.kind === ts.SyntaxKind.FalseKeyword || expression.kind === ts.SyntaxKind.NullKeyword
    || (ts.isIdentifier(expression) && expression.text === 'undefined')
    || (ts.isPropertyAccessExpression(expression) && expression.name.text === 'skip' && expression.expression.getText() === 'Prisma');
}

/**
 * 객체가 아닌 리터럴 값인지 본다. 관계를 담을 수 없으므로 읽지 못한 값이 아니다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 리터럴이면 true
 */
function isScalarLiteral(expression: ts.Expression): boolean {
  return ts.isStringLiteralLike(expression) || ts.isNumericLiteral(expression) || expression.kind === ts.SyntaxKind.TrueKeyword;
}

/**
 * 값에 켜진 내용이 있는지 본다. 빈 객체와 모든 항목이 꺼진 객체는 사용이 아니다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 내용이 있으면 true
 */
function isPopulated(expression: ts.Expression): boolean {
  if (!ts.isObjectLiteralExpression(expression)) return true;
  return expression.properties.some((property) => {
    const value = ts.isSpreadAssignment(property) ? property.expression : propertyValue(property);
    return value === undefined || enabledValues(value).length > 0;
  });
}
