/**
 * Prisma Client 인자 안의 관계 필드를 따라가 연산이 함께 쓰는 테이블을 읽는다.
 *
 * `include`·`select`·`where`·`orderBy`·`data`(중첩 쓰기)는 관계 필드 이름으로 다른 모델을 읽거나 쓴다. 관계가 어느 모델을
 * 가리키는지는 스키마 이름 표가 정하고, 암시적 다대다면 조인 테이블도 함께 쓴다. 값이 변수·전개·호출이라 관계를 담았는지 모르면
 * 사실 대신 개수로 센다. 컬럼은 최상위 키에서만 읽는 기존 규칙을 그대로 두고 여기서는 테이블만 낸다.
 *
 * - 선택·쓰기에서 `false`·`null`·`undefined`·`Prisma.skip`은 관계를 끄는 값이다. 조건(`where`)에서는 `undefined`·`Prisma.skip`만
 *   생략이고, `false`·`null`은 비교할 값이다(`{ profile: { active: false } }`). 빈 객체는 어디서든 사용이 아니다.
 * - 관계의 `null` 조건(`profile: null`, `is: null`, `isNot: null`)은 외래 키가 상대 테이블에 있을 때만 상대 테이블을 읽는다.
 * - 한 객체에서 같은 키는 마지막 값이 이긴다. 전개한 객체의 키도 그 자리에서 앞의 값을 덮고, 갈래로 고른 전개는 후보를 합친다.
 *   내용을 모르는 전개나 계산된 키가 뒤에 오면 앞의 값이 남는지 알 수 없으므로 앞의 관계를 확정하지 않고 읽지 못한 값으로 센다.
 * - 리터럴만으로 정해지는 조건(`false && x`, `true ? a : b`)은 실행되는 갈래만 읽는다.
 */

import ts from 'typescript';

import { staticTruth } from '../scan/write-index.ts';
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

/** 값이 `null`이면 관계의 `null` 조건인 연산자다. */
const nullableFilterKeys: ReadonlySet<string> = new Set(['is', 'isNot']);

/** 값이 놓인 자리다. 조건에서는 `false`·`null`이 비교할 값이고, 그 밖에서는 관계를 끄는 값이다. */
type ValueRole = 'filter' | 'setting';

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
      const values = inner === undefined ? [] : enabledValues(inner, 'setting');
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
    for (const entry of enabledValues(value, 'setting')) {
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
      if (relation === undefined || !this.usesRelation(relation, inner, at, 'filter')) continue;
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
      if (relation === undefined || !this.usesRelation(relation, inner, at, 'setting')) continue;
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
      if (relation !== undefined && this.usesRelation(relation, inner, at, 'setting')) this.readOrder(inner!, relation.target, depth + 1);
    }
  }

  /**
   * 조건·쓰기·정렬의 관계 값이 실제 사용이면 알리고, 안쪽을 더 읽을 수 있는지 돌려준다. 빈 객체와 모든 연산이 꺼진
   * 객체(`{ create: undefined }`)는 사용이 아니다. 이 모델이 외래 키를 가지면 관계의 `null` 조건도 상대 테이블을 읽지 않는다.
   *
   * @param relation 관계
   * @param value 관계 키의 값
   * @param at 관계 키 노드
   * @param role 값이 놓인 자리
   * @returns 값을 따라 내려갈 수 있으면 true
   */
  private usesRelation(relation: CatalogRelation, value: ts.Expression | undefined, at: ts.Node, role: ValueRole): boolean {
    if (value !== undefined && !enabledValues(value, role).some((inner) => isPopulated(inner, relation, role))) return false;
    this.target.use(relation, at);
    if (value === undefined) this.unresolved(relation.target, at);
    return value !== undefined;
  }

  /**
   * 값이 될 수 있는 객체 리터럴들의 항목을 모은다. 배열은 원소마다, 조건식은 갈래마다 읽고, 객체 하나의 항목은 {@link readObject}가
   * 정한다.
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
      for (const expression of enabledValues(current, 'setting')) {
        if (ts.isArrayLiteralExpression(expression)) {
          for (let index = expression.elements.length - 1; index >= 0; index--) pending.push(expression.elements[index]!);
        } else if (ts.isObjectLiteralExpression(expression)) {
          const { entries, unread } = readObject(expression);
          for (const node of unread) this.unresolved(model, node);
          for (const candidates of entries.values()) for (const entry of candidates) result.push(entry);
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

/** 객체 리터럴 하나를 읽은 결과다. */
interface ObjectReading {
  /** 키 → 마지막에 남을 수 있는 값들이다. 갈래로 고른 전개가 있으면 후보가 여럿이다. */
  readonly entries: Map<string, Entry[]>;
  /** 읽지 못한 전개와 계산된 키다. */
  readonly unread: ts.Node[];
}

/**
 * 객체 리터럴에서 키마다 마지막에 남는 값을 정한다. 뒤의 같은 키와 전개한 객체의 키가 앞의 값을 덮는다. 내용을 모르는 전개나 계산된
 * 키가 오면 앞의 값이 남는지 알 수 없으므로 그때까지의 값을 버리고 읽지 못한 것으로 돌려준다. 예전에는 모든 값을 모아
 * `{ ...{ posts: true }, posts: false }`를 `posts`를 쓰는 것으로 봤다.
 *
 * @param object 객체 리터럴
 * @returns 키마다의 값과 읽지 못한 항목
 */
function readObject(object: ts.ObjectLiteralExpression): ObjectReading {
  const reading: ObjectReading = { entries: new Map(), unread: [] };
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property)) {
      mergeSpread(reading, property.expression);
      continue;
    }
    const key = staticKey(property.name);
    if (key === undefined) {
      reading.entries.clear();
      reading.unread.push(property);
    } else {
      reading.entries.set(key, [{ key, value: propertyValue(property), at: property.name }]);
    }
  }
  return reading;
}

/**
 * 전개 하나를 객체에 겹친다. 펼칠 값이 하나로 정해지면 그 키들이 앞의 값을 덮고, 갈래가 여럿이면 모든 갈래에 있는 키만 앞의 값을
 * 덮고 나머지는 후보로 더한다(`...(flag && { posts: true })`).
 *
 * @param reading 지금까지 읽은 객체(갱신된다)
 * @param expression 펼친 식
 */
function mergeSpread(reading: ObjectReading, expression: ts.Expression): void {
  const branches: ObjectReading[] = [];
  let unknown = false;
  for (const value of possibleValues(expression)) {
    if (value === undefined || isDisabled(value) || isScalarLiteral(value)) {
      branches.push({ entries: new Map(), unread: [] });
    } else if (ts.isObjectLiteralExpression(value)) {
      const branch = readObject(value);
      branches.push(branch);
      if (branch.unread.length > 0) unknown = true;
      for (const node of branch.unread) reading.unread.push(node);
    } else {
      unknown = true;
      reading.unread.push(value);
    }
  }
  if (unknown) reading.entries.clear();
  const counts = new Map<string, number>();
  for (const { entries } of branches) for (const key of entries.keys()) counts.set(key, (counts.get(key) ?? 0) + 1);
  for (const [key, count] of counts) if (count === branches.length) reading.entries.delete(key);
  for (const { entries } of branches) {
    for (const [key, candidates] of entries) {
      const existing = reading.entries.get(key);
      if (existing === undefined) reading.entries.set(key, candidates);
      else for (const candidate of candidates) existing.push(candidate);
    }
  }
}

/**
 * 식이 될 수 있는 값들을 돌려준다: 래퍼를 벗기고 조건식·단락 평가는 갈래로 나눈다. 리터럴만으로 정해지는 조건은 실행되는 갈래만
 * 남긴다. `flag && x`의 왼쪽이 값이 되는 경우처럼 거짓인 값이라는 것만 아는 갈래는 undefined다.
 *
 * @param expression 식
 * @returns 값 식 목록
 */
function possibleValues(expression: ts.Expression): (ts.Expression | undefined)[] {
  const inner = unwrap(expression);
  if (ts.isConditionalExpression(inner)) {
    const truth = truthOf(inner.condition);
    return [...(truth === false ? [] : possibleValues(inner.whenTrue)), ...(truth === true ? [] : possibleValues(inner.whenFalse))];
  }
  if (!ts.isBinaryExpression(inner)) return [inner];
  const operator = inner.operatorToken.kind;
  if (operator === ts.SyntaxKind.AmpersandAmpersandToken) {
    const truth = truthOf(inner.left);
    if (truth === false) return possibleValues(inner.left);
    return truth === true ? possibleValues(inner.right) : [undefined, ...possibleValues(inner.right)];
  }
  if (operator === ts.SyntaxKind.BarBarToken) {
    const truth = truthOf(inner.left);
    if (truth === true) return possibleValues(inner.left);
    const left = truth === false ? [] : possibleValues(inner.left).filter((value) => value !== undefined && truthOf(value) !== false);
    return [...left, ...possibleValues(inner.right)];
  }
  if (operator === ts.SyntaxKind.QuestionQuestionToken) {
    const left = possibleValues(inner.left);
    const present = left.filter((value) => value === undefined || !isNullish(value));
    // 왼쪽이 될 수 있는 값이 모두 `null`·`undefined`가 아닌 리터럴이면 오른쪽은 쓰이지 않는다.
    const settled = present.length === left.length && left.every((value) => value !== undefined && isLiteralValue(value));
    return settled ? present : [...present, ...possibleValues(inner.right)];
  }
  return [inner];
}

/**
 * 식의 참·거짓이 구문만으로 정해지면 그 값이다. {@link staticTruth}에 `undefined`, 객체·배열 리터럴, 단락 평가를 더한다.
 *
 * @param expression 식
 * @returns 참·거짓, 정하지 못하면 undefined
 */
function truthOf(expression: ts.Expression): boolean | undefined {
  const inner = unwrap(expression);
  if (ts.isObjectLiteralExpression(inner) || ts.isArrayLiteralExpression(inner)) return true;
  if (isNullish(inner)) return false;
  if (ts.isPrefixUnaryExpression(inner) && inner.operator === ts.SyntaxKind.ExclamationToken) {
    const operand = truthOf(inner.operand);
    return operand === undefined ? undefined : !operand;
  }
  if (ts.isBinaryExpression(inner)) {
    const operator = inner.operatorToken.kind;
    if (operator !== ts.SyntaxKind.AmpersandAmpersandToken && operator !== ts.SyntaxKind.BarBarToken) return undefined;
    const left = truthOf(inner.left);
    const right = truthOf(inner.right);
    const decisive = operator === ts.SyntaxKind.BarBarToken;
    if (left === decisive || right === decisive) return decisive;
    return left === undefined || right === undefined ? undefined : !decisive;
  }
  return staticTruth(inner);
}

/**
 * `null`·`undefined` 값인지 본다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 그렇다면 true
 */
function isNullish(expression: ts.Expression): boolean {
  return expression.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(expression) && expression.text === 'undefined');
}

/**
 * 값이 구문에 그대로 보이는 식인지 본다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 그렇다면 true
 */
function isLiteralValue(expression: ts.Expression): boolean {
  return isScalarLiteral(expression) || expression.kind === ts.SyntaxKind.FalseKeyword || ts.isObjectLiteralExpression(expression) || ts.isArrayLiteralExpression(expression);
}

/**
 * 식이 될 수 있는 값 가운데 그 자리에서 생략이 아닌 것들이다.
 *
 * @param expression 식
 * @param role 값이 놓인 자리
 * @returns 값 식 목록
 */
function enabledValues(expression: ts.Expression, role: ValueRole): ts.Expression[] {
  return possibleValues(expression).filter((value): value is ts.Expression => value !== undefined && !(role === 'filter' ? isOmitted(value) : isDisabled(value)));
}

/**
 * 관계를 끄는 값(`false`·`null`·`undefined`·`Prisma.skip`)인지 본다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 끄는 값이면 true
 */
function isDisabled(expression: ts.Expression): boolean {
  return expression.kind === ts.SyntaxKind.FalseKeyword || expression.kind === ts.SyntaxKind.NullKeyword || isOmitted(expression);
}

/**
 * 키를 쓰지 않은 것과 같은 값(`undefined`·`Prisma.skip`)인지 본다.
 *
 * @param expression 래퍼를 벗긴 식
 * @returns 그렇다면 true
 */
function isOmitted(expression: ts.Expression): boolean {
  return (ts.isIdentifier(expression) && expression.text === 'undefined')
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
 * 관계 값에 켜진 내용이 있어 상대 테이블을 쓰는지 본다. 빈 객체와 모든 항목이 꺼진 객체는 사용이 아니다. 조건의 `null`
 * (`profile: null`, `{ is: null }`, `{ isNot: null }`)은 외래 키가 상대 테이블에 있을 때만 사용이다.
 *
 * @param expression 래퍼를 벗긴 식
 * @param relation 관계
 * @param role 값이 놓인 자리
 * @returns 상대 테이블을 쓰면 true
 */
function isPopulated(expression: ts.Expression, relation: CatalogRelation, role: ValueRole): boolean {
  if (expression.kind === ts.SyntaxKind.NullKeyword) return !relation.ownsForeignKey;
  if (!ts.isObjectLiteralExpression(expression)) return expression.kind !== ts.SyntaxKind.FalseKeyword;
  const { entries, unread } = readObject(expression);
  if (unread.length > 0) return true;
  return [...entries.values()].some((candidates) => candidates.some(({ key, value }) => {
    if (value === undefined) return true;
    const values = enabledValues(value, role);
    const isNullCheck = role === 'filter' && nullableFilterKeys.has(key) && relation.ownsForeignKey;
    return values.some((inner) => !(isNullCheck && inner.kind === ts.SyntaxKind.NullKeyword));
  }));
}
