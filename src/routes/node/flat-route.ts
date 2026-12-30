/**
 * 프레임워크 어댑터가 mount를 펼쳐 만든 최종 라우트(요청 경로 기준)와, 그 과정의 공통 도우미다.
 *
 * - 등록 순서: 인스턴스를 만든 타임라인 뿌리 안에서 일어난 사건만 위치로 정렬해 순서를 증명한다. 다른 뿌리의 사건(다른
 *   모듈이 import한 라우터에 등록 등)은 실행 순서를 모르므로 `order` 없이 낸다.
 * - 복사 mount(Hono `route()`, @koa/router 중첩 `use`)는 mount 시점까지 자식에 등록된 라우트만 복사한다. 같은 뿌리에서
 *   mount 뒤에 등록한 사건은 그 mount 아래에 없다.
 */

import type { HttpMethod, PathAnchor, RouteDeclMethod, RouteOrder } from '../../exchange/bridge-facts.ts';
import type { CompiledPath } from './path-model.ts';
import { type AsyncBoundary, comparePositions, type EventSite, happensBefore, STANDALONE_ROOT, type HandlerInfo, type RouterEvent, type RouterInstance } from './router-model.ts';

/** 요청 경로 기준으로 펼친 라우트 하나다. */
export interface FlatRoute {
  readonly handler: HandlerInfo;
  /** 계약 밖이라 내지 않은 동사 */
  readonly unsupportedMethods: readonly string[];
  readonly methods: readonly RouteDeclMethod[];
  readonly path: CompiledPath;
  /** dynamic channel에 쓸 원문(접두사 포함) */
  readonly rawPath: string;
  readonly anchor: PathAnchor;
  /** 위치로 쓸 노드(경로 인자, 없으면 등록 호출) */
  readonly locationNode: import('typescript').Node;
  readonly order: RouteOrder | undefined;
  /** 프레임워크의 끝 슬래시 규칙(빈 값 변형·catch-all 템플릿은 조립할 때 따로 정한다) */
  readonly trailingSlash: 'strict' | 'optional' | undefined;
  readonly caseInsensitive: boolean;
  readonly narrowed: boolean;
  /** 조건부 등록이면 true(사실 대신 스코프 있는 `route-coverage:` 한계로 낸다) */
  readonly conditional: boolean;
}

/** mount를 펼친 제공 경로(정적 파일·모르는 패키지 등)다. */
export interface FlatProvided {
  readonly prefixKind: 'framework-provided-routes' | 'route-coverage';
  readonly description: string;
  /** 받을 수 있는 요청의 상한. 증명하지 못했으면 undefined(문서 전체 효과)다. */
  readonly scope: { readonly templatePrefixes: readonly string[]; readonly methods?: readonly HttpMethod[] } | undefined;
}

/** 프레임워크 하나의 추출 결과다. */
export interface FrameworkRoutes {
  readonly framework: import('./router-model.ts').NodeFramework;
  readonly dispatch: 'specificity' | 'registration-order';
  readonly routes: readonly FlatRoute[];
  readonly provided: readonly FlatProvided[];
  /** 요청을 넘긴다고 본 미들웨어 등록 수 */
  readonly middlewareCount: number;
  /** 프레임워크별 추가 한계 문장(서버 측 접두사로 시작한다) */
  readonly notes: readonly string[];
}

/** 조건부 mount 아래를 펼치는 중인지 세는 상태다(펼치기 문맥이 구현한다). */
export interface ConditionScope {
  /** 지금 펼치는 자리 위에 있는 조건부 mount 수. 0보다 크면 그 아래 등록은 모두 조건부다 */
  conditionalDepth: number;
}

/**
 * mount 하나의 자식을 펼친다. 조건부 mount(`if (flag) app.use('/admin', router)`, `app.use('/x', flag ? a : b)`)면 그 아래를 걷는
 * 동안 조건부 깊이를 올려, 자식 라우터에 조건 없이 등록한 라우트도 이 경로에서는 조건부가 되게 한다.
 *
 * @param scope 조건 상태
 * @param conditional 이 mount가 조건부인지
 * @param walk 자식을 펼치는 일
 */
export function walkMounted(scope: ConditionScope, conditional: boolean, walk: () => void): void {
  if (!conditional) return walk();
  scope.conditionalDepth += 1;
  try {
    walk();
  } finally {
    scope.conditionalDepth -= 1;
  }
}

/**
 * mount 사건의 자식 하나가 조건부로 붙는지 본다: mount 호출이 조건 아래이거나, 붙이는 값이 여러 후보 중 하나다.
 *
 * @param site mount 호출 위치
 * @param child 붙인 대상
 * @returns 조건부면 true
 */
export function isConditionalMount(site: EventSite, child: import('./router-model.ts').RouterTarget): boolean {
  return site.conditional || child.conditional === true;
}

/** 순서 번호를 매기는 계수기다. */
export interface OrderCounter {
  readonly group: string | undefined;
  next: number;
  /** 등록 키 → 매긴 순서(Express route 빌더처럼 한 레이어에 method를 더하는 등록은 같은 index를 쓴다) */
  readonly assigned?: Map<string, import('../../exchange/bridge-facts.ts').RouteOrder>;
}

/** mount 복사 시점 제한이다. 같은 뿌리에서 이 mount 뒤에 일어난 사건은 복사되지 않는다. */
export interface CopyCutoff {
  readonly mount: EventSite;
}

/**
 * 인스턴스의 사건을 (순서를 증명한 것, 증명하지 못한 것)으로 나눈다. 앞쪽은 위치 순이다. 기다리지 않은 async 호출에서 `await`
 * 뒤에 일어난 사건은 호출자의 뒤 사건보다 나중일 수 있어, 그런 사건이 있으면 순서를 증명하지 않는다. 복사 시점보다 먼저인지 정하지
 * 못한 사건은 조건부로 바꿔 순서를 증명하지 못한 쪽에 둔다.
 *
 * @param instance 인스턴스
 * @param events 그 인스턴스를 대상으로 한 사건
 * @param cutoff 복사 mount 시점 제한
 * @returns 나눈 사건
 */
export function partitionEvents(instance: RouterInstance, events: readonly RouterEvent[], cutoff: CopyCutoff | undefined): { ordered: RouterEvent[]; unordered: RouterEvent[] } {
  const visible = copiedEvents(events, cutoff);
  const positioned = visible.filter((event) => !event.site.conditional && event.site.frame.root === instance.frame.root)
    .sort((left, right) => comparePositions(left.site.position, right.site.position));
  const overtaken = overtakenBoundaries(visible, instance.frame.root);
  const ordered = positioned.filter((event) => event.site.suspendedIn === undefined || !overtaken(event.site.suspendedIn));
  const proven = new Set(ordered);
  return { ordered, unordered: visible.filter((event) => !proven.has(event)) };
}

/**
 * async 경계의 `await` 뒤 사건을 앞지를 수 있는 사건이 경계 밖에 있는지 보는 함수를 만든다: 호출보다 뒤에 있는 사건(호출자는
 * 기다리지 않고 이어 간다)이거나, 다른 경계의 `await` 뒤 사건이다. 앱을 만들고 등록하고 `listen`까지 한 async 함수 안에서 끝내는
 * 흔한 모양은 경계 밖에 사건이 없어 순서를 그대로 증명한다. 넘기는 미들웨어는 요청을 받지 않으므로 보지 않는다.
 *
 * @param events 같은 인스턴스의 사건
 * @param root 인스턴스를 만든 타임라인 뿌리
 * @returns 경계 → 앞지를 사건이 있으면 true
 */
function overtakenBoundaries(events: readonly RouterEvent[], root: string): (boundary: AsyncBoundary) => boolean {
  const cache = new Map<AsyncBoundary, boolean>();
  // 뒤에서부터 보면 뒤에 사건이 있는 경계는 첫 비교에서 끝난다(경계마다 앞 사건을 모두 다시 보지 않는다).
  const candidates = events.filter((event) => event.kind !== 'middleware' && event.site.frame.root === root)
    .sort((left, right) => comparePositions(right.site.position, left.site.position));
  return (boundary) => {
    let found = cache.get(boundary);
    if (found === undefined) {
      found = candidates.some(({ site }) => !isInside(site.frame.boundary, boundary)
        && (site.suspendedIn !== undefined || comparePositions(site.position, boundary.timeline) > 0));
      cache.set(boundary, found);
    }
    return found;
  };
}

/**
 * 경계가 다른 경계 자신이거나 그 안인지 본다.
 *
 * @param inner 안쪽 후보
 * @param boundary 기준 경계
 * @returns 안이면 true
 */
function isInside(inner: AsyncBoundary | undefined, boundary: AsyncBoundary): boolean {
  for (let current = inner; current !== undefined; current = current.outer) if (current === boundary) return true;
  return false;
}

/**
 * 복사 mount가 옮기는 사건이다. 다른 모듈의 최상위 사건은 먼저 실행돼 복사된 것으로 보고, 독립 프레임(언제 부르는지 모르는 함수·콜백)의
 * 사건은 정하지 못한다(`later().then(() => child.get('/late', h))`). 예전에는 소스 위치만 견주어, 기다리지
 * 않은 async 함수가 `await` 뒤에 등록한 라우트(부모에는 없다)를 부모의 라우트로 확정했다.
 *
 * @param events 자식의 사건
 * @param cutoff 복사 시점 제한(없으면 모두 보인다)
 * @returns 복사된 사건과, 복사됐는지 정하지 못해 조건부로 바꾼 사건
 */
function copiedEvents(events: readonly RouterEvent[], cutoff: CopyCutoff | undefined): readonly RouterEvent[] {
  if (cutoff === undefined) return events;
  const { mount } = cutoff;
  return events.flatMap((event): RouterEvent[] => {
    const { root } = event.site.frame;
    const copied = root === mount.frame.root ? happensBefore(event.site, mount) : root.startsWith(STANDALONE_ROOT) ? undefined : true;
    if (copied === undefined) return [{ ...event, site: { ...event.site, conditional: true } }];
    return copied ? [event] : [];
  });
}

/**
 * 순서를 증명한 등록이면 다음 번호를 매긴다. 같은 등록(노드, 경로 원소)은 같은 번호다.
 *
 * @param counter 계수기(group이 없으면 순서를 싣지 않는다)
 * @param isOrdered 순서를 증명했는지
 * @param registration 등록 노드와 경로 원소 번호
 * @returns order 또는 undefined
 */
export function takeOrder(counter: OrderCounter, isOrdered: boolean, registration?: { node: import('typescript').Node; element: number }): RouteOrder | undefined {
  if (counter.group === undefined || !isOrdered) return undefined;
  const key = registration === undefined ? undefined : `${registration.node.pos}:${registration.node.end}:${registration.node.getSourceFile().fileName}#${registration.element}`;
  const existing = key === undefined ? undefined : counter.assigned?.get(key);
  if (existing !== undefined) return existing;
  const order = { group: counter.group, index: counter.next };
  counter.next += 1;
  if (key !== undefined) counter.assigned?.set(key, order);
  return order;
}

/**
 * 사건을 대상 인스턴스별로 묶는다.
 *
 * @param events 사건
 * @returns 인스턴스 → 사건
 */
export function eventsByInstance(events: readonly RouterEvent[]): Map<RouterInstance, RouterEvent[]> {
  const grouped = new Map<RouterInstance, RouterEvent[]>();
  for (const event of events) {
    const list = grouped.get(event.target.instance) ?? [];
    list.push(event);
    grouped.set(event.target.instance, list);
  }
  return grouped;
}
