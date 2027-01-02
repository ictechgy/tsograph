# Changelog

이 프로젝트의 주요 변경 사항을 기록한다.

## [Unreleased]

## [0.14.0] - 2027-01-02

### Added

- `tsograph mcp`: read-only MCP stdio server conforming to the 9-tool v1 standard (`summary`, `query`, `impact`, `change_impact`, `routes`, `schema` with 4-version negotiation and dual `structuredContent` output).

## [0.13.0] - 2027-01-01

### Added

- `tsograph impact` and `tsograph reach`: add `--format agent` compact 1-line-per-symbol output (with
  caller `file:line`, source line preview on `--project` runs, bounded line cap, and 1-line summary of
  repo-wide limitations) while keeping `--format json` as the default.

## [0.12.1] - 2026-12-30

Opus 5.6 리뷰(2026-12-28, 0.12.0 기준)에서 확인된 High·Medium 결함을 고쳤다. 항목 끝의 괄호는 리뷰의 발견 번호다.

### Fixed

- routes: 인스턴스를 돌려주는 체인 메서드 뒤의 라우트가 한계도 없이 사라지던 문제를 고쳤다(H-1). Fastify `withTypeProvider`·
  `setErrorHandler`·`addHook`·`decorate*` 등, Hono `onError`·`notFound`, Express `param`·`engine`, @koa/router `param` 뒤의 등록을
  읽는다. 라우터에서 왔지만 모르는 메서드를 거친 값에 하는 등록은 `route-coverage:`로 센다.
- routes: `throw`만 하거나 응답 객체를 다른 함수에 넘기기만 하는 `use()` 함수(`throw new NotFoundError()`, `sendNotFound(res)`)를
  `ANY /{**}`로 확정하던 문제를 고쳤다(H-2). 404인지 모르므로 `route-coverage:`로 알린다. 그 한계의 문구가 바뀌었다.
- schema: CTE 안과 CTE 뒤의 `UPDATE`가 쓰는 테이블이 빠지던 문제를 고쳤다(H-3).
- schema: Prisma 인자의 관계 필드(`include`·`select`·관계 필터·중첩 쓰기·`orderBy`·`_count`)가 쓰는 테이블과 암시적 다대다 조인
  테이블을 낸다(H-4). 변수·전개·계산된 키라 관계를 담았는지 모르는 값은 새 한계 `unresolved-prisma-relations:`로 센다.
- routes: 계산된 멤버 등록(`app[method](path, h)`)이 조용히 빠지던 문제를 고쳤다(M-1). 이름이 상수면 사실이고, 아니면 그 경로의
  `route-coverage:`다. 객체 배열을 도는 등록(`[{ p: '/a' }, { p: '/b' }].forEach((r) => app.get(r.p, h))`)의 경로를 첫 원소로
  확정하던 문제도 고쳐 dynamic으로 낸다.
- routes: NestJS `@Sse()`(GET)와 `@RequestMapping({ path, method })`를 읽는다(M-2). method를 읽지 못하면 `route-coverage:`로 센다.
  같은 이유로 빠지던 `@QueryMethod()`는 계약 밖 동사로 알린다.
- routes: 기다리지 않은 async 함수의 `await` 뒤 등록에 틀린 `order`를 싣던 문제를 고쳤다(M-3). 앞지를 수 있는 등록이 있으면 순서를
  싣지 않는다.
- routes: @koa/router 15.0.0까지 `prefix()`가 이미 등록한 레이어 앞에 누적되는 것을 반영하고(15.1.0부터는 갈아 끼운다),
  `register()`를 읽는다(M-4). 버전을 정하지 못했는데 두 규칙이 다르면 dynamic이다. 전환 버전은 실제 라우터를 실행해 확인했다.
- schema: SQL 어휘 처리를 고쳤다(M-5). 괄호 조인의 첫 테이블, 인용 별칭 뒤의 목록, `COPY`, `STRAIGHT_JOIN`, `UPDATE IGNORE`를 읽고
  달러 인용 문자열 안은 읽지 않는다(함수·`DO` 본문은 읽는다). `\`와 `#`는 방언마다 뜻이 달라, 해석에 따라 관계가 갈리면 공통
  관계만 내고 미해석(dynamic) 하나를 더한다.

위 수정본(`ec5c611`)의 이중 리뷰(Opus 5.6·Astra 6.3, 2026-12-30)에서 확인된 새 회귀와 High 결함도 고쳤다. 괄호의 번호는 두 리뷰의
발견 번호다.

- routes: 콜백 안에서 앱을 프로젝트 함수에 넘기는 등록(`connect().then(() => { users(app); })`)을 읽는다(Opus H-1). 어느 함수인지
  모르거나(`[users, posts].forEach((r) => r(app))`) 타입 없는 매개변수를 라우터로 묶지 못한 등록은 `route-coverage:`로 센다.
- routes: 이미 있는 앱을 돌려주는 함수·메서드·getter(`const getApp = () => app`) 뒤의 등록을 읽고, 어느 라우터인지 모르면
  `route-coverage:`로 센다(Opus H-2). 계산된 이름으로만 등록하는 도우미가 돌려준 라우터에 이어 붙인 등록이 빠지던 회귀도
  고쳤다(Astra H01).
- routes: 라우터 후보를 다 풀지 못한 계산된 멤버 등록(`r[method]('/ping', h)`)의 한계가 아는 후보의 경로로만 좁혀지던 문제를
  고쳤다(Astra H02). 범위 없는 한계를 더한다.
- routes: 묶이지 않은 콜백 매개변수의 속성(`[a, b].slice(1).forEach((r) => app[r.method](r.path, h))`)을 원소 하나의 값으로
  확정하던 문제를 고쳤다(Astra H03). 객체가 하나임을 증명한 속성만 확정한다.
- routes: @koa/router `register()`의 method 배열이 변수면 `ANY`로 내던 회귀를 고쳤다(Astra H04). 바뀌지 않는 변수는 읽고, 빈 배열은
  미들웨어로 보며, 읽지 못하면 그 경로의 `route-coverage:`다. 미들웨어가 `scheduled` 진입점이 되던 문제도 사라진다.
- routes: 응답 체인의 결과를 넘기는 404 도우미(`missing(res.type('txt'))`)를 `ANY /{**}`로 확정하던 문제를 고쳤다(Astra H07).
- routes: 기다리지 않은 async 함수가 `await` 뒤에 자식 라우터에 한 등록을, 이미 복사를 끝낸 Hono `route()`·@koa/router 중첩
  `use()`의 라우트로 내던 문제를 고쳤다(Astra H08). 복사됐는지 정하지 못하면 조건부다.
- routes: @koa/router 등록마다 뒤의 `prefix()`를 복제해 등록 수와 `prefix()` 수의 곱만큼 들던 회귀를 고쳤다(Astra M07).
- graph·reach·impact·change-impact: `routes`가 찾고도 사실로 내지 못한 등록의 원인과 건수를 `entry-points:`로 알린다(Astra M06).
  예전에는 핸들러에 `route-handler` 표식이 없는 이유가 드러나지 않았다.
- schema: Prisma 관계 필터의 `false`·`null` 비교가 반대편 테이블을 지우던 문제를 고쳤다(Astra H05, Opus M-2).
- schema: Prisma 관계 선택에서 뒤에 덮은 값과 상수로 배제된 갈래(`{ ...{ posts: true }, posts: false }`, `false && true`)의
  테이블까지 내던 회귀를 고쳤다(Astra H06). 모르는 전개가 덮을 수 있는 앞의 키는 확정하지 않고 `unresolved-prisma-relations:`로 센다.
- schema: 증명된 Drizzle 클라이언트의 테이블 인자를 풀지 못하면 사용이 통째로 빠지던 문제를 고쳤다(Opus H-3). dynamic 사실로 내고,
  `alias()`·`aliasedTable()`은 원래 테이블로 읽는다.
- schema: 달러 인용 구분자를 찾는 시간이 입력 길이의 제곱이던 회귀를 고쳤다(Opus M-1).

첫 리뷰의 H-3·M-5 SQL 규칙은 아직 공유 벡터(`conformance/sql-relations.json`)와 형제 도구에 없다. 벡터를 고치려면 isthmus와 다른
생산자를 함께 바꿔야 해서 미뤘고, 그때까지 이런 SQL에서는 도구마다 관계가 다를 수 있다.

## [0.12.0] - 2026-12-27

4개 모델 병렬 감사(2026-12-26, `8b762d5` 기준)에서 확인된 결함을 고쳤다. 항목 끝의 괄호는 감사 보고서의 발견 번호다.
그 수정본(`f967195`)의 재검토(Astra R1, 2026-12-26)에서 확인된 결함도 고쳤고, 그 항목은 괄호에 "재검토 H1"처럼 적었다.
두 번째 재검토(Astra R2, 2026-12-27, `10975b8` 기준)의 항목은 "재검토 2차 H1"처럼 적었다.
세 번째 재검토(Astra R3, 2026-12-27, `b259c95` 기준)의 항목은 "재검토 3차 H1"처럼 적었다.
네 번째 재검토(Astra R4, 2026-12-27, `a523be5` 기준)의 항목은 "재검토 4차 H1"처럼 적었다.
다섯 번째 재검토(Astra R5, 2026-12-27, `d341ada` 기준)의 항목은 "재검토 5차 H1"처럼 적었다.
여섯 번째 재검토(Astra R6, 2026-12-27, `2347b1d` 기준)의 항목은 "재검토 6차 H1"처럼 적었다.

### Security

- graph·reach·impact: `revision`을 채우려고 `.git`을 읽을 때 프로젝트 밖 파일을 읽던 문제를 고쳤다(Devin TSOGRAPH-C1).
  `.git/HEAD`가 `ref: refs/../../../outside/token`이면 `join`이 git 디렉터리 밖으로 풀렸고, 그 파일이 16진 40·64자면 내용이
  `revision`으로 출력됐다. `gitdir:`·`commondir`·symlink로도 같은 일이 가능했다. 이제 symbolic ref는 정상 `refs/…` 이름만 받고
  (`..`·`.`·빈 세그먼트·앞뒤 `/`·역슬래시·제어 문자·공백 거부), `.git` 포인터·`HEAD`·`commondir`·`packed-refs`·loose ref는
  `O_NOFOLLOW | O_NONBLOCK`으로 열어 일반 파일일 때만 읽으며, `.git` 자체와 ref의 중간 디렉터리가 symlink면 읽지 않는다. 프로젝트 밖
  `gitdir:`는 그 디렉터리가 이 프로젝트를 되가리킬 때만(worktree의 `gitdir` 파일, submodule의 `core.worktree`) 쓰고, `commondir`는
  `<common>/worktrees/<name>` 구조의 `<common>`일 때만 쓴다. 바뀌는 동작: 옛 symlink `HEAD`는 따라가지 않고 링크 글자를 ref 이름으로
  읽으며(정상 저장소의 결과는 같다), `--separate-git-dir` 저장소와 symlink인 `.git`은 `revision`을 싣지 않는다.
- change-impact: git 실행 격리를 강화했다(Devin TSOGRAPH-M1, Fable L2·L3, Opus M4·L3, Astra M16). 현재 디렉터리 바로 아래뿐 아니라
  그 하위 어디에 있는 git도 고르지 않는다(현재 디렉터리가 실행 중인 Node를 담고 있으면 예외). 호출마다 `GIT_ALLOW_PROTOCOL=""`·
  `GIT_CONFIG_NOSYSTEM=1`·`GIT_CEILING_DIRECTORIES`·`-c protocol.allow=never`·`-c core.hooksPath=/dev/null`을 더했고, 상속된 `GIT_*`를
  대소문자와 상관없이 지운다. `rev-parse --show-toplevel`이 `--project`와 다르면 거부한다(하위 디렉터리의 빈 `.git`으로 부모 저장소의
  설정·커밋을 쓰던 문제). git 호출은 60초, 캡처 하나는 120초 상한이고 넘으면 SIGTERM을 무시할 수 없도록 SIGKILL로 끊는다(예전에는
  SIGTERM을 무시하는 자식이 끝날 때까지 기다렸다). 작업 트리 파일은 `lstat` 확인 뒤 `O_NOFOLLOW | O_NONBLOCK`으로 열고 연 핸들의
  `fstat`이 같은 일반 파일일 때만 읽어, 확인과 열기 사이에 symlink·FIFO로 바뀐 경로를 읽거나 기다리지 않는다. 명령이 쓰는 상한 읽기
  (`readBytes`)도 블로킹 없이 열고 일반 파일일 때만 읽는다.

### Fixed

- routes(Express): `for await` 반복문과 `await using` 선언을 중단 지점으로 세지 않던 문제를 고쳤다(재검토 6차 H1).
  `res.status(404).sendFile(path); for await (const _ of [done]) {} res.status(200);`은 실제 404인데 뒤의 쓰기를 같은 틱의 쓰기로
  읽어 200 라우트로 확정했다. `for await`는 돌 때마다, 그리고 끝날 때도 다음 값을 기다리므로 `await`와 같게 본다: 나중에 보내는
  호출 뒤에 그런 반복문을 지나 쓴 상태는 `route-coverage:`다.
- routes(Node 공통)·schema(ORM): 초기값·대입보다 먼저 불릴 수 있는 함수의 읽기를 뒤의 값으로 확정하던 두 경로를 고쳤다(재검토 6차
  H2·H6). (가) 내보낸 함수·클래스는 다른 모듈이 부른다: `import './setup.js'; var part; export function mount(a) { a.get('/api/' +
  part, h); } part = 'old';`에서 `setup.js`가 이 모듈을 되불러 `mount()`를 부르면 `part`는 아직 `undefined`인데 `/api/old`를 냈다.
  이제 파일이 그 대입보다 먼저 불러오는 모듈(정적 import는 자리와 상관없이, `require()`·`import()`는 앞에 있는 것)이 import를
  따라 그 파일로 되돌아오면(풀지 못한 상대 경로 포함) 내보낸 이름으로 닿는 함수의 읽기와 다른 파일에서의 읽기를 모르는 값으로
  둔다. Nest의 `static register()`가 읽는 모듈 수준 값도 같은 규칙이다. (나) 클래스의 `static {}` 블록과 정적 필드 초기값은 클래스를
  정의하는 자리에서 실행된다: `class C { static { this.mount(); } static mount() { … part … } } part = 'old';`와 `static { this.mount(); }
  static part = 'old';`의 읽기를 확정하지 않는다. 바뀌는 동작: 순환 import가 있는 모듈의 내보낸 함수가 읽는 `var`·한 번 대입한
  `let`은 dynamic이 될 수 있다(`let`·`const` 초기값은 그대로다).
- routes(Express 계열): 라우터 후보 가운데 일부만 풀었을 때 푼 후보의 경로만으로 한계 범위를 좁히던 문제를 고쳤다(재검토 6차 H3).
  `const routers = [b]; let { r } = false ? { r: a } : { r: routers[0] }; r.get('/ping', h);`는 실제 `/b/ping`인데 범위가 `/a/ping`
  뿐이었다. 속성을 찾고도 값을 라우터로 풀지 못한 갈래, 조건식·`||`·`??`의 풀지 못한 한쪽(`flag ? a : routers[0]`), 풀지 못한
  초기값·대입값(`let r = a; if (flag) r = routers[0]`)이 있으면 범위 없는 `route-coverage:`를 함께 낸다. `null`·`undefined`(전역
  값일 때만)·리터럴처럼 라우터가 아님이 보이는 값은 세지 않는다.
- routes(Fastify): 순환 import가 아니면 다른 파일의 `fp(routes)`를 언제나 등록보다 앞선 쓰기로 보던 문제를 고쳤다(재검토 6차 H4).
  `entry.js`가 `import './mount.js'; import { routes } from './routes.js'; fp(routes);`이고 `mount.js`가 `routes.js`에서 바로 가져와
  `app.register(routes, { prefix: '/v1' }); await app.ready();`를 하면 실제 `/v1/x`인데 `/x`를 냈다. 쓰는 파일이 플러그인을 선언한
  파일이 아니면 등록하는 파일이 그 파일을 불러올 때만(`export default fp(routes)`를 가져와 등록) 쓰기가 앞이라고 보고, 아니면
  접두사를 모르는 값으로 둔다.
- routes(Nest): 구조 분해 **대입**의 기본값을 늘 실행되는 자리로 보던 문제를 고쳤다(재검토 6차 H5). `({ x = apply(app) } = { x: true })`·
  `[x = apply(app)] = [true]`·`({ k: x = cfg() } = opts)`의 기본값은 값이 없을 때만 평가하므로 그 안의 `setGlobalPrefix()`는 조건
  아래 호출이다(`unresolved-route-prefix:`). 예전에는 선언 패턴의 기본값만 조건으로 보았다.
- client-facts(axios): 검사되지 않은 값 위의 리터럴 타입 표기를 믿던 문제와 원시값 사전 조회를 변경으로 세던 문제를 고쳤다(재검토
  6차 H7). `const key: 'get' = JSON.parse('"defaults"'); axios[key].baseURL = …`의 키는 실제 `defaults`인데 표기 `'get'`만 보고
  변경 가능성을 지웠다. `any` 값을 초기값·단언 대상으로 가진 키는 모르는 키로 본다(`declare const key: 'get'`과 타입이 정해진
  초기값은 그대로 믿는다). 반대로 `Record<string, string>`처럼 원시값만 담는 사전의 `bag[key]`는 `defaults`를 내줄 수 없으므로
  세지 않는다 — 예전에는 axios와 무관한 사전 조회 하나가 그 파일의 호출을 미확정으로 만들었다.
- schema(ORM): 지역 변수로 가린 `undefined`를 값 없음으로 읽던 문제를 고쳤다(재검토 6차 H8). `const undefined = 'id';
  text(undefined)`의 인자는 문자열 `'id'`인데 이름만 보고 인자가 없는 것으로 읽어 객체 키를 컬럼 이름으로 확정했다. 같은 파일이
  `undefined`라는 이름을 선언하면(변수·매개변수·구조 분해 원소·함수·클래스·import) 그 이름을 보통 변수처럼 따라간다.
- schema(Drizzle): 갈래로 고른 옵션에서 꺼낸 `schema`와 객체 하나로 준 갈래 인자를 "스키마 없음"으로 읽던 문제를 고쳤다(재검토 6차
  H9). `const opts = flag ? { schema: { row: actual } } : {}; drizzle(client, { schema: opts.schema })`와 `drizzle(opts!)`는 한
  갈래가 스키마를 주는데 export 이름을 키로 삼아 `db.query.decoy`를 `decoy` 테이블로 확정했다. 스키마·옵션 값의 후보(조건식·
  `??`·`||`·`&&`의 갈래, 변수의 초기값과 모든 대입값, 그런 객체에서 꺼낸 속성)를 모아, 후보가 둘 이상이거나 객체 리터럴이 있으면
  읽지 못한 스키마로 본다(dynamic 사실과 `orm-naming-unverified:`).
- schema(Prisma): 설정 객체의 메서드가 바꾼 필드와, 읽은 스키마가 모두 MongoDB일 때의 읽지 못한 패키지를 놓치던 문제를 고쳤다
  (재검토 6차 H10). (가) `module.exports = { schema: 'old.prisma', typedSql: { path: 'old' }, configure() { this.schema = …;
  this.typedSql.path = …; } }; module.exports.configure();`는 부른 멤버 이름 `configure`만 건드린 것으로 적어 두 경로를 옛 값으로
  확정했다. 설정 객체의 메서드 호출은 모든 필드를, 설정 리터럴의 메서드·접근자·함수 멤버가 `this`로 쓰는 자리는 그 필드를 바뀐
  것으로 센다(`unresolved-prisma-config:`·`unresolved-typed-sql:`). (나) 읽은 스키마가 MongoDB 하나뿐이면 프로젝트 전체의 delegate
  접근을 건너뛰어, 설정을 풀지 못한 PostgreSQL 패키지의 `db.order.findMany()`가 사실 없이 사라졌다. 제 스키마를 읽지 못한 패키지가
  있으면 건너뛰지 않는다: 그 패키지의 호출은 dynamic 사실이고, 읽은 MongoDB 스키마의 모델·delegate는 여전히 내지 않는다
  (`non-relational-stores:` 문장은 "1 of 1 Prisma schema(s) …"가 된다).
- schema(Prisma): `.js`로 끝나는 상대 import를 옆의 `.ts`에만 잇던 문제를 고쳤다(재검토 6차 H11). 진입점 `list.js`가
  `require('./bridge.js')`로 넘기고 `bridge.js`가 패키지 밖 `tools/list.ts`를 다시 내보내는데 옆에 `bridge.ts`가 있으면, TypeScript
  해석대로 `bridge.ts`에만 이어 `tools/list.ts`가 가져간 패키지와 이어지지 않았고 그 함수의 `db.order`를 다른 패키지의 테이블로
  확정했다. `.js`·`.cjs`·`.mjs`로 끝나는 상대 지정자(`exports`가 없는 패키지의 하위 경로 포함)는 적힌 파일이 스캔한 소스면 그
  파일과 TypeScript가 고른 파일을 **모두** import 그래프에 잇고, tsconfig가 고른 프로그램의 소스 닫힘도 두 파일을 다 따라간다.
  클라이언트 바인딩의 출처를 따라가는 해석은 그대로 TypeScript 해석을 쓴다.
- routes(Next): 논리 대입으로 옮겨 담은 설정 별칭을 놓치던 문제를 고쳤다(재검토 6차 M2). `let alias; alias ??= config;
  alias.basePath = '/new';`(`||=`·`&&=` 포함)의 쓰기가 `config`에 닿지 않아 `basePath`를 옛 값으로 확정했다. `+=` 같은 계산 대입은
  새 값을 만들므로 별칭이 아니다.
- schema(Sequelize): 옵션 객체의 속성을 단언한 인자를 연결 문자열로 읽던 문제를 고쳤다(재검토 6차 M6). `const cfg = { db: flag ?
  { define: { underscored: true } } : 'sqlite::memory:' }; new Sequelize(cfg.db as string)`의 인자는 옵션 객체일 수 있는데 단언만
  보고 전역 `define`이 없다고 확정했다. `cfg.db`·`cfg['db']`는 `cfg`의 객체 리터럴에서 그 속성 값을 찾아 같은 규칙으로 보고, 찾지
  못하면(바뀌는 객체, 전개, 호출 결과) `cfg`가 `any`로 선언됐을 때만 옵션 객체일 수 있다고 본다. `process.env.X as string`은 그대로
  연결 문자열이다.
- routes(Express): 나중에 보내는 응답 호출을 호출한 자리에서 상태가 고정된 것으로 보던 문제를 고쳤다(재검토 5차 H1, 회귀).
  `app.use((q, res) => { res.sendFile(path); res.status(404); })`는 실제 404인데 `ANY /{**}` 선언이 됐다. `sendFile`·`sendfile`·
  `download`와 콜백 없는 `render`는 파일·템플릿을 처리한 뒤에 헤더를 쓰므로, 같은 틱에 뒤따라 쓴 상태가 보낸 상태다. 그런 호출
  뒤에 `await`·`yield`를 지나거나 나중에 도는 함수 안에서 쓴 상태는 전송보다 먼저인지 모르므로 `route-coverage:`로 낸다. 콜백을
  준 `render`는 스스로 보내지 않는 것으로 읽는다. `res.redirect(404, '/gone')`처럼 인자가 둘인 `redirect`는 첫 인자를 상태로
  읽는다(예전에는 302로 고정했다). 바뀌는 동작: 나중에 보내는 호출 뒤에 `await`를 두고 상태를 쓰는 처리기는 한계가 된다.
- routes·schema: 초기값보다 먼저 불리는 함수가 읽는 `var`를 초기값으로 확정하던 문제를 고쳤다(재검토 5차 H2·H9·H6, 회귀).
  `mount(app); { var part = 'old'; } function mount(a) { a.get('/api/' + part, h); }`는 `part`가 undefined일 때 등록하는데
  `/api/old`를 냈다. 다른 함수 안의 읽기는 그 함수가 초기값보다 먼저 불릴 수 있는지를 따진다: 이름으로만 닿는 함수(함수 선언,
  변수에 담은 함수 식·화살표 함수, 변수에 담은 객체·클래스의 메서드)는 그 이름이 초기값보다 앞에서 또는 먼저 불릴 수 있는 다른
  함수 안에서 쓰였는지로, 인자로 바로 넘긴 함수와 즉시 실행 함수는 초기값보다 앞에 있는지로 본다. 앞에서 만들고 초기값 뒤에서만
  부르는 함수는 그대로 초기값을 읽는다. Drizzle의 `const db = make(); { var extra = { row }; } function make() { return
  drizzle(client, { schema: { row: actual, ...extra } }); }`는 `db.query.row`가 `live`인데 `decoy`를 냈고, 이제 dynamic 사실과
  `orm-naming-unverified:`다. NestJS 동적 모듈의 `if (flag) { var extra = { controllers: [A] }; return …; } return { module:
  Feature, controllers: [B], ...extra }`는 마지막 `return`의 `extra`가 undefined인데 `/a/x`를 선언으로 냈고, 이제 초기값을
  거쳤는지 모르는 `var`를 읽지 않아 그 목록을 `route-coverage:`로 낸다.
- schema(Drizzle): 갈래로 고른 `schema`·옵션을 "스키마 없음"으로 보고 export 이름으로 대신하던 문제를 고쳤다(재검토 5차 H9).
  `drizzle(client, { schema: schema ?? { row: actual } })`의 `db.query.row`는 `live`일 수 있는데 `decoy`를 냈다. 조건식·`??`·
  `||`·`&&`로 고른 값과 그런 값을 담은 변수, 본문을 읽을 수 있는 프로젝트 함수가 돌려줬지만 한 객체로 정해지지 않는 값은 읽지 못한
  스키마다(dynamic 사실과 `orm-naming-unverified:`). 본문이 없는 선언(`declare function load(): any`)과 패키지 함수의 결과는
  예전처럼 export 이름으로 찾는다.
- schema(Prisma): `typedSql` 하나를 바꾼 `prisma.config.*`의 스키마까지 버려, 그 패키지의 호출을 다른 패키지의 스키마 이름으로
  확정하던 문제를 고쳤다(재검토 5차 H10, 회귀). sql·pg 두 패키지가 `Order`를 두고 pg만 `@@map("orders2")`를 쓸 때, pg의
  `module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'sql' } }; const c = module.exports.typedSql;
  c.path = 'live'`는 설정 전체를 읽지 못한 것이 되어 pg 스키마가 빠졌고, pg의 `db.order`(실제 `orders2`)가 sql의 `Order`가 됐다.
  이제 변경을 최상위 필드별로 센다: `typedSql`을 바꾸거나 별칭에 담으면 `typedSql.path`만 읽지 못함이고(`unresolved-typed-sql:`,
  TypedSQL 파일만 뺀다) `schema`는 그대로 읽는다. `schema`를 바꾸면 `schema`만, 어느 필드인지 모르는 변경(객체 전체의 별칭·인자,
  계산한 키로 쓰기)은 둘 다 읽지 못함이다. 제 스키마를 가리켰지만 읽지 못한 패키지(읽지 못한 설정, 없는 경로, `--project` 밖의
  스키마)는 이름 표 없는 범위로 남겨, 그 패키지의 파일과 그 파일에 import로 이어진 파일의 클라이언트 호출을 다른 패키지의
  스키마로 정하지 않고 dynamic으로 낸다(다른 패키지의 사실은 그대로다). 계산한 속성 키도 읽는다: `const k = 'path'; … typedSql:
  { path: 'old', [k]: 'live' }`는 실제 로더가 `live`를 읽는데 `old`를 확정했다. 문자열 리터럴이나 문자열로 초기화한 최상위
  `const`인 키는 그 이름으로 읽고(같은 키는 마지막이 이긴다), 풀지 못한 키는 그 객체의 어느 속성이든 덮었을 수 있어 읽지 못함이다.
  그 키의 접근자·메서드(`get schema() { … }`)도 읽지 못함이다. 바뀌는 동작: `typedSql`만 바꾼 설정은 `unresolved-prisma-config:`
  대신 `unresolved-typed-sql:`을 내고 스키마 사실을 낸다. 다른 필드(`datasource` 등)만 바꾼 설정은 두 경로를 그대로 읽는다.
- schema(Prisma): `exports`가 가리킨 `.js` 파일이 있는데 옆의 `.ts`로 바꿔 잇던 문제를 고쳤다(재검토 5차 H11, 회귀).
  `"exports": { "./list": "./src/list.js" }`인 sql 패키지에 `src/list.js`(패키지 밖 `tools/list.ts`를 다시 내보낸다)와
  `src/list.ts`(`decoy`)가 함께 있으면 Node는 `.js`를 연다. TypeScript 해석대로 `list.ts`에 이어 `tools/list.ts`가 pg와 이어지지
  않았고, pg가 넘긴 클라이언트의 `db.order`(실제 `orders2`)를 `Order`로 확정했다. 표가 가리킨 파일이 디스크에 있으면 그 파일이
  진입점이다: 스캔한 소스면 그 파일에 잇고, 아니면(JSON 등) 풀지 않아 그 범위 전체를 건너온 것으로 본다. 그 파일이 없을 때만
  빌드 전 소스(`list.ts`)로 바꿔 찾는다.
- routes(Express 등): 갈래로 고른 객체를 구조 분해한 라우터의 후보를 기본값 하나로 줄이던 문제를 고쳤다(재검토 5차 H3, 회귀).
  `let { r = a } = false ? {} : { r: b }; if (false) r = a; r.get('/ping', h)`는 실제 `/b/ping`인데 범위가 `/a/ping`뿐이었다.
  원본이 조건식·`??`·`||`로 고른 값이면 갈래마다 속성을 읽어 후보를 합치고(모두 조건부), 읽지 못한 갈래가 있으면 읽은 후보의
  범위와 함께 범위 없는 `route-coverage:`를 남긴다. 기본값이 없는 `const { r } = flag ? { r: a } : { r: b }`의 등록도 이제 조용히
  빠지지 않고 두 경로의 범위로 남는다.
- routes(Fastify): 등록하는 파일이 최상위 `await`로 플러그인을 먼저 돌리는 순환 import에서 뒤늦은 `fp()`를 등록보다 앞이라고
  확정하던 문제를 고쳤다(재검토 5차 H4). 진입 파일이 `import './mount.js'` 뒤에 `export async function routes(a) { … } fp(routes);`를
  두고, `mount.js`가 그 `routes`를 가져와 `app.register(routes, { prefix: '/v1' }); await app.ready();`를 최상위에서 하면 실제
  경로는 `/v1/x`인데 `/x`를 냈다. 쓰기가 있는 파일이 등록하는 파일을 불러오고, 등록하는 파일이 쓰기가 있는 파일을 (다른 파일을
  거쳐서라도) 불러오며, 그 순환에서 불러온 파일 어느 하나에 최상위 `await`가 있으면 건너뛰는지 모르는 것으로 본다(접두사까지만
  아는 dynamic). 최상위 `await`가 없는 순환과 순환이 없는 등록은 그대로 `fp()`가 먼저다.
- routes(NestJS): 매개변수 기본값과 선택적 호출의 인자를 조건 없이 실행되는 자리로 보던 문제를 고쳤다(재검토 5차 H5).
  `function setup(x: unknown = apply(app)) {} setup(true)`와 `opts.run?.(apply(app))`의 `apply(app)`는 실행되지 않을 수 있는데
  그 안의 `setGlobalPrefix('api')`를 확정해 `/api/a/x`를 냈다(실제 `/a/x`). 매개변수·구조 분해 원소의 기본값, 선택적 호출·접근의
  인자, `&&=`·`||=`·`??=`의 오른쪽을 조건 아래의 자리로 센다(`unresolved-route-prefix:`, base).
- routes(client): 문자열 색인 타입으로 넓힌 수신 객체와 초기값을 읽지 못한 리터럴 타입 키로 꺼낸 axios `defaults`를 놓치던 문제를
  고쳤다(재검토 5차 H7). `const bag: Record<string, any> = axios; const key: 'defaults' = JSON.parse('"defaults"');
  const d = bag[key]; d.method = 'post'; axios('/users')`는 POST인데 GET을 확정했다. 키의 초기값을 읽지 못하면 키의 타입으로
  판정하고, 수신 객체의 타입이 문자열 색인을 가지면 어느 문자열 키로든 `defaults`를 내줄 수 있다고 본다. 리터럴 타입이
  `defaults`·`interceptors`가 아닌 키(`'get'`)와 바로 부르는 `bag[method]('/x')`는 그대로다.
- schema(ORM): 선택적 사슬을 거친 값의 대체값과 nullish일 수 있는 이름 인자로 이름을 확정하던 문제를 고쳤다(재검토 5차 H8).
  `pgTable(cfg?.names.table ?? 'live', …)`는 `cfg`가 없으면 사슬 전체가 undefined라 `live`인데, 사슬의 끝만 보고 `old`를 냈다.
  선택적 사슬 안의 접근·호출은 nullish일 수 있는 값이다. `pgTable('t', { live: text(false ? 'old' : void 0) })`의 열 이름은 키
  `live`인데 `old`를 냈다: 이름을 정하는 값의 조건식에 nullish 갈래가 있으면 남은 갈래의 문자열로 확정하지 않는다(대체값을 고르는
  `x ?? 'name'`의 왼쪽으로 읽을 때는 예전처럼 그 값을 본다). 열 이름 인자가 문자열일 수도 nullish일 수도 있으면 그 문자열로도
  키로도 확정하지 않고 그 컬럼을 내지 않는다. 바뀌는 동작: TypeORM `@Entity(flag ? 'old' : undefined)`와 Sequelize
  `tableName: flag ? 'old' : undefined`처럼 nullish 갈래가 있는 이름 인자도 dynamic이다.
- routes(Next): 구조 분해 원소·매개변수의 기본값으로 받은 설정 객체의 별칭을 거친 변경을 놓치던 문제를 고쳤다(재검토 5차 M2).
  `const config = { basePath: '/old' }; { const { alias = config } = {}; ({ basePath: alias.basePath } = { basePath: '/new' }); }
  export default config`는 Next가 `/new`를 읽는데 `/old/api/items`를 냈다. 기본값 식도 별칭으로 이어 `non-literal-export`로 낸다.
- schema(Sequelize): `as string`으로 단언한 옵션 객체를 연결 문자열로 읽던 문제를 고쳤다(재검토 5차 M6).
  `const opts: any = { dialect: 'postgres', define: { freezeTableName: true } }; let uri: string = opts as string;
  if (false) uri = 'postgres://localhost'; new Sequelize(uri)`의 모델 `Pet`은 테이블 `Pet`인데 `Pets`를 확정했다. `as string`·
  `<string>` 단언과 괄호는 값을 바꾸지 않으므로 안의 값을 본다: 객체·배열 리터럴이나 그런 값을 담은(또는 다시 대입받은) 변수,
  그런 값이 갈래에 있는 식이면 옵션 객체일 수 있다. `process.env.DATABASE_URL as string`은 그대로 연결 문자열이다.
- routes(Express·Koa): 헤더를 보낸 뒤의 상태 쓰기를 보낸 상태로 읽던 문제를 고쳤다(재검토 4차 H1, 회귀).
  `app.use((q, res) => res.status(404).end().status(200))`은 보낸 상태가 404인데 `ANY /{**}` 선언이 됐고, 반대로
  `res.end().status(404)`는 기본 상태로 응답하는 라우트인데 404 처리기로 빠졌다. 헤더를 보내는 호출(`end`·`send`·`json`·`jsonp`·
  `sendStatus`·`sendFile`·`download`·`render`·`writeHead`·`write`·`flushHeaders`, Express의 `redirect`)이 실행되면 그때의 상태를
  보낸 상태로 고정하고, 그 뒤의 쓰기는 판정을 바꾸지 않는다(Koa의 `ctx.redirect()`는 보내지 않는다). 404를 쓴 함수에서 어느
  멤버인지 모르는 호출·대입이 응답에 있으면(`res.setHeader('X', '1').status(404); const k = 'status'; res[k](200).end()`) 404가
  풀렸을 수 있으므로 404 처리기로 빼지 않고 그 접두사의 `route-coverage:`로 낸다. 바뀌는 동작: 404를 쓰는 처리기가 응답에
  계산한 키·`.call`·`.apply`를 함께 쓰면 예전에는 404 처리기였던 것도 한계가 된다.
- routes·schema: 조건 없이 실행되는 블록 안의 `var` 초기값을 실행되지 않은 것으로 보던 문제를 고쳤다(재검토 4차 H2·H9,
  회귀). `app.get('/ok', h); { var r = app; } r.get('/x', h)`는 실제 `/x`가 200인데 `/ok`만 냈고, `if (true) { … }`로 감싸도
  같았다. 초기값이 읽기에 닿는지는 선언을 감싼 문장을 거슬러 올라가며 따진다: 그냥 블록, 조건이 리터럴로 정해진 `if`의 실행되는
  갈래, 자기 레이블로 빠져나가지 않는 레이블 문장은 조건이 아니다. 조건을 모르는 `if`·죽은 갈래·반복문·`switch`·`try`에서 멈춘다.
  닿는지 모르는 `var`로 받은 라우터는 초기값의 라우터를 조건부 후보로 두어, 그 위의 등록이 사라지지 않고 `route-coverage:`와
  템플릿 스코프로 남는다. Drizzle에서는 같은 판정을 `drizzle()`의 `schema`에 썼다: `{ var schema = { row: actual }; }
  const db = drizzle(client, { schema })`의 `db.query.row`는 실제 `live`인데 export 이름 `row`의 `decoy`를 냈다. 초기값을
  거쳤는지 모르는 `var`(`if (flag) { var schema = … }`)로 준 스키마는 export 이름으로 대신하지 않고 dynamic 사실과
  `orm-naming-unverified:`로 낸다.
- routes(NestJS): 동적 모듈 메서드의 `return`마다 다른 메타데이터를 식의 글자로 비교해 같다고 보던 문제를 고쳤다(재검토 4차
  H6, 회귀). `static register() { if (flag) { const controllers = [A]; return { module: Feature, controllers }; }
  const controllers = [B]; return { module: Feature, controllers }; }`는 `flag`가 거짓이면 `/b/x`만 있는데 `/a/x`를 확정하고
  `/b/x`를 빠뜨렸다. 이제 `return`마다 메타데이터를 따로 읽어 풀어낸 컨트롤러·import(선언 기준)로 비교한다: 모든 `return`이 싣는
  것은 그대로 싣고, 일부만 싣는 것은 조건부(`route-coverage:`와 템플릿 스코프)다. 바뀌는 동작: `controllers: []`와 목록 없음처럼
  풀어낸 결과가 같은 갈래는 이제 한계를 내지 않는다.
- schema(Prisma): `prisma.config.*`의 객체인 멤버를 다른 곳에 넘기거나 별칭에 담아 고친 것을 읽기로 보던 문제를 고쳤다
  (재검토 4차 H10, 회귀). `module.exports = { schema: 'prisma/schema.prisma', typedSql: { path: 'old' } };
  Object.assign((module.exports).typedSql, { path: 'live' })`와 `const c = config.typedSql; c.path = 'live'`는 실제 로더가 `live`를
  읽는데 `old`의 SQL을 확정했다. 내보낸 객체에서 꺼낸 멤버의 값이 문자열 같은 원시 리터럴이 아니면, 값이 버려지거나 판정에만
  쓰이는 자리(식 문장, `typeof`, `if`·`while`·조건식의 조건, `===` 비교)만 읽기로 보고 그 밖은 `unresolved-prisma-config:`로
  낸다. 바뀌는 동작: 객체인 멤버를 인자로 넘기기만 하는 설정 파일도 정하지 않는다.
- schema(Prisma): 워크스페이스 패키지의 하위 경로를 `exports` 표를 건너뛰고 같은 이름의 파일로 풀던 문제를 고쳤다(재검토 4차
  H11, 회귀). sql 패키지가 `"exports": { "./list": "./src/list.js" }`를 두고 별개의 `list.ts`도 가진 상태에서 pg 패키지가
  `@fixture/sql/list`의 `list(db)`에 제 클라이언트를 넘기면 `db.order`는 `orders2`인데 `Order`를 냈다. `package.json`에 `exports`가
  있으면 그 표를 먼저 읽는다: 문자열 대상과, `types`를 뺀 조건이 모두 같은 파일을 가리키는 조건 객체만 풀고, 없는 키·`*` 패턴·
  조건마다 다른 대상은 풀지 않아 그 import로 건너온 패키지를 정하지 않는다. `exports`가 없는 패키지만 디렉터리의 파일로 푼다.
- routes(Express 등): 구조 분해 원소의 기본값을 라우터 후보에서 빼고, 객체·배열에 담았다가 꺼낸 별칭이 원본의 변경을 보지
  못하던 문제를 고쳤다(재검토 4차 H3). `let { r = a } = { r: false ? b : undefined }; if (false) r = b; r.get('/ping', h)`는 실제
  `/a/ping`인데 범위가 `/b/ping`뿐이었다. 속성이 없으면 기본값이 값이고, 속성의 값이 조건 없이 라우터가 아니면 기본값과 함께
  조건부 후보다. `const holder = { box }; const alias = holder.box; box.h = nextFn;` 뒤의 `app.use('/held', alias.h)`는 통과
  미들웨어인데 초기값의 종료 처리기로 보아 그 아래 경로가 한계 없이 빠졌다. 쓰기 색인은 원본이 바뀌면 그것을 담은 컨테이너의
  안쪽이 바뀐 것으로 보고, 깊게 바뀐 원본의 일부·복사본을 가리키는 이름도 바뀔 수 있다고 본다.
- routes(Fastify): 순환 import로 등록 함수가 플러그인을 거꾸로 가져오는 경우의 뒤늦은 skip-override 쓰기를 등록보다 앞선 것으로
  보던 문제를 고쳤다(재검토 4차 H4). 진입점이 `routes`를 내보내고 `fp(routes, { name: (await mount(app), 'late') })`를 부르는데
  다른 모듈의 `mount(a)`가 진입점에서 `routes`를 가져와 `a.register(routes, { prefix: '/v1' }); await a.ready()`를 하면 실제 경로는
  `/v1/x`인데 `/x`를 냈다. 쓰는 파일과 등록하는 파일이 서로를 import로 닿을 수 있으면(다시 내보내기, `await import()` 포함) 쓰는
  식의 인자 안에서 등록이 먼저 실행됐을 수 있으므로 순서를 정하지 않고 접두사를 모르는 값으로 둔다.
- routes(NestJS): 조건부로만 불리는 클로저가 도우미의 반환값으로 꺼낸 앱을 넘기면 그 설정을 확정하던 문제를 고쳤다(재검토 4차
  H5). `function getApp() { return app; } function apply(a) { a.setGlobalPrefix('api'); } const cfg = () => apply(getApp());
  if (false) cfg();`는 실제 `/a/x`인데 `/api/a/x`를 냈다. 이미 있는 앱을 꺼내 주기만 하는 함수의 결과는 받은 자리를 감싼 함수가
  조건 없이 실행되는지를 설정 호출과 같은 규칙으로 따지고, 앱을 새로 만들어 돌려주는 함수(`createApp()`)의 결과는 받은 자리가 곧
  앱이 생기는 자리라 그대로다.
- routes(client): 타입 표기로 넓힌 상수 키와 값을 모르는 키로 꺼낸 axios `defaults`의 변경을 놓치던 문제를 고쳤다(재검토 4차
  H7). `const key: string = 'defaults'; const d = axios[key]; d.method = 'post'; axios('/users')`는 실제 POST인데 GET을 냈다.
  키가 `const`면 타입 표기와 상관없이 초기값을 읽고, 값을 모르는 키로 꺼낸 것도 `defaults`일 수 있다고 보아 그 클라이언트의 호출을
  `methodDynamic`·`pathAnchor: "base"`로 낸다. 바로 부르는 `axios[method]('/x')`는 값을 꺼내 담는 것이 아니라 그대로다.
- schema(ORM 공통): `satisfies`·타입 단언으로 감싼 nullish일 수 있는 값의 `??`·`||` 대체값을 버리던 문제를 고쳤다(재검토 4차
  H8). `export const table = (false ? 'old' : null) satisfies string | null`을 `import * as names`로 읽은
  `pgTable(names.table ?? 'live', …)`는 실제 `live`인데 `old`를 냈다. 값을 읽을 때와 nullish를 따질 때 모두 괄호·`as`·`satisfies`·
  `<T>` 단언·`!`를 벗기고, nullish 판정은 `await`도 벗기며 `void` 식을 nullish로 본다.
- routes(Next.js): `next.config.*`에서 객체·배열 리터럴에 담았다가 꺼낸 별칭을 거친 쓰기를 놓치던 문제를 고쳤다(재검토 4차 M2).
  `const { config: alias } = { config }; ({ basePath: alias.basePath } = { basePath: '/new' });`는 Next가 `/new`를 읽는데 `/old`를
  확정했다. 별칭은 리터럴·펼침·조건식·`||`·`&&`·`??`·쉼표 식 안에 담긴 이름과, 구조 분해 대입의 대상 이름까지 잇는다.
- schema(Sequelize): `: string`으로 선언한 변수의 초기값이 `any` 값이어도 연결 URI로 보던 문제를 고쳤다(재검토 4차 M6).
  `const opts: any = { dialect: 'postgres', define: { freezeTableName: true } }; let uri: string = opts; if (false) uri =
  'postgres://localhost'; new Sequelize(uri)`는 실제 `Pet`인데 기본 복수형 `Pets`를 냈다. `: string` 표기는 초기값과 다시 대입한
  값이 모두 문자열로 보일 때만 믿는다. 바뀌는 동작: `const uri: string = getUrl()`처럼 문자열인지 보이지 않는 초기값의 변수는 URI로
  확정하지 않는다.
- routes: 한계마다의 스코프는 상한 안인데 문서 전체로는 isthmus 상한을 넘어 문서째 거부되던 문제를 고쳤다(재검토 3차 H12).
  서로 다른 패키지의 미들웨어 6개를 리터럴 경로 1,667개에 붙이면(`app.use(['/p0', …, '/p1666'], m0, …, m5)`) 스코프 경로 원소가
  10,002개가 되어 isthmus가 `Too many scoped channels or path templates.`로 끝났다. 이제 문서 전체에서 스코프 항목 1,000개와 경로
  원소 합 10,000개를 넘기게 되는 스코프는 통째로 빼고, 그 문장은 스코프 없는 문서 전체 한계로 남긴다(범위를 넓히는 쪽이라 안전하다).
- routes(Express·Koa): Node 응답 메서드로 이은 404 처리기를 끝이 열린 ANY 라우트로 내던 문제를 고쳤다(재검토 3차 H1, 회귀).
  `app.use((q, res) => res.setHeader('X-Mode', 'x').status(404).end())`와 `res.on('finish', …).status(404).end()`는 항상 404인데
  `ANY /{**}` 선언이 됐다. 응답 객체를 돌려주는 메서드에 Node `ServerResponse`·`OutgoingMessage`의 헤더 메서드와 `EventEmitter`의
  리스너 메서드를 더했고, 문자열 키의 대괄호 접근(`res['status'](404)`)을 점 접근과 같게 읽는다. 목록에 없는 메서드의 결과
  (`res.custom().status(404)`, `const out = res.custom(); out.status(404)`), 계산한 키(`res[k](404)`), `.call`·`.apply`에 쓴 404는
  응답 상태일 수 있으므로 선언 대신 그 접두사의 `route-coverage:`로 낸다.
- routes·schema: 펼침으로 옮겨 담은 객체의 변형과, 실행됐다고 볼 수 없는 `var` 초기값을 놓치던 문제를 고쳤다(재검토 3차 H2,
  회귀). `const opts = { prefix: '/old' }; function update([o]) { o.prefix = '/new'; } update([...[opts]])`는 실제 `/new/x`인데
  배열 펼침을 한 겹 더 담은 것으로 세어 `/old/x`를 냈다(`pgTable(opts.name, …)`도 같았다). 이제 배열·객체 펼침은 겹을 더하지
  않고, 펼친 인자(`update(...[opts])`)도 남은 매개변수에 묶는다(예전에는 펼친 인자에서 멈췄다). `if (false) { var s = 'v2'; }`
  뒤의 `'/api/' + s`는 실제 `/api/undefined`인데 `/api/v2`였다. 초기값이 있는 `var`는 선언이 함수 본문·모듈 최상위(또는 읽는
  자리를 품은 블록)에 있고 같은 함수에서 읽기보다 앞일 때만 읽는다. Drizzle 등 ORM 이름에도 같은 규칙을 적용했다.
- schema(Prisma): `prisma.config.*`의 쓰기 대상을 괄호나 타입 단언으로 감싸면 읽기로 보던 문제를 고쳤다(재검토 3차 H10, 회귀).
  `module.exports = { schema: 'old.prisma' }; delete (module.exports.schema);`는 실제 로더가 `old.prisma`를 읽지 않는데 그 경로로
  확정했다. `delete (…)`, `(…)++`, `--(…)`, `(module.exports).schema = …`, `(c.schema as string) = …`, `c!.schema = …`를 모두
  쓰기로 보고 `unresolved-prisma-config:`로 낸다. 괄호로 감싸 읽기만 하는 자리는 그대로 읽기다.
- schema(Prisma): 패키지가 패키지 밖 파일에서 다시 내보내는 함수를 그 패키지의 스키마로 확정하던 문제를 고쳤다(재검토 3차 H11,
  회귀). `tools/list.ts`의 `list(db)`를 `packages/sql/src/list.ts`가 다시 내보내고 pg 패키지가 `@fixture/sql/src/list`로 가져와 제
  클라이언트를 넘기면 `db.order`는 `orders2`인데 `Order`를 냈다(상대 경로 import는 이미 dynamic이었다). 워크스페이스 패키지 이름의
  하위 경로를 그 패키지 디렉터리의 소스 파일로 풀어 import 묶음에 잇고, 그래도 풀리지 않는 import로 건너온 패키지는 그 소스와
  import로 이어진 패키지 밖 파일까지 정하지 않는다.
- routes(Express 등): 구조 분해로 선언한 라우터의 초기값을 후보에서 빼고, 원본으로 바꾼 속성을 별칭으로 읽으면 초기값으로 보던
  문제를 고쳤다(재검토 3차 H3). `let { r } = { r: a }; if (false) r = b; r.get('/ping', h)`는 실제 `/a/ping`인데 범위가
  `/b/ping`뿐이었다. 이제 구조 분해 초기값도 조건부 후보이고, 초기값을 풀지 못하는 패턴(`let [r] = [a]`)은 범위 없는
  `route-coverage:`를 함께 낸다. 쓰기 색인은 같은 객체를 가리키는 이름을 한 동치류로 본다: `const alias = box; box.h = nextFn;` 뒤의
  `app.use('/held', alias.h)`를 초기값의 통과 미들웨어로 보지 않고(예전에는 종료 처리기의 경로가 한계 없이 빠졌다), 원본의 안쪽이
  바뀌면 그 일부를 가리키는 별칭(`const part = outer.inner`)의 속성도 바뀔 수 있다고 본다.
- routes(Fastify): 쓰는 식의 인자 안에서 등록하거나 바인딩을 넘긴 뒤늦은 skip-override 쓰기를 등록보다 앞선 것으로 보던 문제를
  고쳤다(재검토 3차 H4). `fp(routes, { name: (await mount(app, routes), 'late') })`에서 다른 모듈의 `mount`가
  `a.register(p, { prefix: '/v1' }); await a.ready()`를 하면 실제 경로는 `/v1/x`인데 `/x`를 냈다. `fp()`는 인자를 다 평가한 뒤에
  쓰므로 늦은 쓰기의 때를 쓰는 식의 끝으로 잡는다: 그 식 안의 등록·`mount(app, routes)`·`await`는 모두 쓰기보다 앞이고, 쓰는 식이
  직접 받는 대상(`fp(routes)`의 `routes`, `routes[key] = true`의 `routes`)만 넘긴 것이 아니다.
- routes(NestJS): 조건부로만 불리는 클로저가 도우미에 넘긴 앱의 설정을 확정하던 문제를 고쳤다(재검토 3차 H5).
  `function apply(a) { a.setGlobalPrefix('api'); } const cfg = () => apply(app); if (false) cfg();`는 실제 `/a/x`인데 `/api/a/x`를
  냈다. 앱을 넘기는 자리(호출 인자, 바깥 변수 대입, `.then()` 콜백)가 그 앱을 만든 실행에서 조건 없이 실행되는지를 설정 호출과 같은
  규칙으로 따져, 아니면 그 뒤의 흐름 전체를 조건부로 둔다(`pathAnchor: "base"`와 `unresolved-route-prefix:`).
- routes(NestJS): `return`이 둘 이상인 동적 모듈 메서드를 읽지 않고 정적 메서드를 가진 클래스로 대신하던 문제를 고쳤다(재검토 3차
  H6). `static register() { if (flag) return { module: Actual }; return { module: Actual }; }`는 실제 `/b/x`인데 `Feature`의
  `/a/x`를 냈다. 모든 `return`의 `module`이 같은 클래스면 그 클래스를 바탕으로 삼고, 갈래가 서로 다른 클래스를 가리키거나 하나라도
  풀지 못하거나 값 없는 `return`이 섞이면 어느 쪽도 내지 않고 `route-coverage:`로 알린다. 갈래마다 메타데이터가 다르면 바탕 모듈의
  컨트롤러만 내고 목록이 불완전하다고 센다.
- routes(client): 대괄호·구조 분해로 꺼낸 axios `defaults` 별칭의 변경과, `create()`에 준 method의 변경을 놓치던 문제를 고쳤다
  (재검토 3차 H7). `const d = axios['defaults']; d.method = 'post'; axios('/users')`는 실제 POST인데 GET이었고,
  `d.baseURL = 'https://example.test/base'`면 실제 `/base/users`인데 `/users`였으며, `axios.create({ method: 'put' })` 뒤
  `api.defaults.method = 'post'`면 실제 POST인데 PUT이었다. 문자열·상수 키의 대괄호 접근과 구조 분해(`const { defaults: d } = axios`,
  `({ defaults: d } = axios)`)로 통째로 꺼낸 `defaults`도 그 클라이언트의 변경으로 세고, 호출이 직접 method를 쓰지 않았으면 create
  설정의 method가 있어도 바뀐 클라이언트의 호출은 `methodDynamic`이다.
- schema(ORM 공통): 이름공간 import를 거친 nullish일 수 있는 값의 `??`·`||` 대체값을 버리고 왼쪽으로 확정하던 문제를 고쳤다
  (재검토 3차 H8). `names.ts`의 `export const table = false ? 'old' : null`을 `import * as names`로 읽은
  `pgTable(names.table ?? 'live', …)`는 실제 `live`인데 `old`를 냈다. 이름공간 멤버(`names.table`, `names['table']`, 다시 내보낸
  이름, `export * as`)와 기본 import(`export default 식`)의 선언까지 따라가 nullish일 수 있는지 보고, 풀지 못한 멤버는 그럴 수
  있다고 본다.
- schema(Drizzle): 바뀐 옵션·스키마를 지역 변수에 한 번 옮겨 담으면 export 이름으로 대신하던 문제를 고쳤다(재검토 3차 H9).
  `opts.schema = { row: actual }; const schema = opts.schema; drizzle(client, { schema })`와, 다시 대입한 하나뿐인 옵션을 옮겨 담은
  `const cfg = opts; drizzle(cfg)`는 실제 `live`인데 export 이름 `row`의 `decoy`를 냈다. 바뀌지 않는 지역 변수는 초기값과 구조
  분해의 원본(`const { schema } = opts`)을 따라가 다시 따지고, 읽지 못하면 dynamic 사실과 `orm-naming-unverified:`로 낸다.
- routes(client): 함수 본문의 `var require`가 매개변수 기본값 식의 `require`까지 가린다고 보던 문제를 고쳤다(재검토 3차 M1).
  `function run(p = require('axios').get('/real')) { if (true) { var require = () => ({}); } } run()`은 실제 GET `/real`인데 호출을
  놓쳤다. 매개변수 기본값은 본문과 다른 스코프에서 평가되므로 끌어올린 `var`는 본문 안의 식별자에만 적용한다.
- routes(Next.js): `next.config.*`에서 중첩 블록·함수 안에 선언한 별칭을 거친 쓰기를 놓치던 문제를 고쳤다(재검토 3차 M2).
  `const config = { basePath: '/old' }; if (true) { const alias = config; ({ basePath: alias.basePath } = { basePath: '/new' }); }`는
  Next가 `/new`를 읽는데 `/old`를 확정했다. 별칭은 파일 어디서든(변수 선언, 이름에 담는 대입, `const { images } = config`·
  `const images = config.images`처럼 꺼낸 일부) 이름으로 잇는다.
- schema(Sequelize): `: string`으로 선언한 변수에 `any` 값을 다시 대입해도 연결 URI로 보던 문제를 고쳤다(재검토 3차 M6).
  `let uri: string = …; const opts: any = { dialect: 'postgres', define: { freezeTableName: true } }; uri = opts; new Sequelize(uri)`는
  실제 `Pet`인데 기본 복수형 `Pets`를 냈다. `: string` 표기는 다시 대입한 값이 모두 문자열로 보일 때만 믿는다.
- routes(Fastify): 뒤늦은 skip-override 쓰기의 순서를 두 군데에서 잘못 확정하던 문제를 고쳤다(재검토 2차 H4).
  `app.register(routes, { prefix: '/v1' }); fp(routes, { name: (await app.ready(), 'late') })`는 `fp()`가 인자를 다 평가한 뒤에
  쓰므로 실제 경로가 `/v1/x`인데, `await`가 쓰는 식 안에 있어 늦은 쓰기로 보지 않고 `/x`를 냈다. 다른 모듈의 도우미에
  `mount(app, routes); await app.ready(); fp(routes);`로 넘기면 등록 호출이 다른 파일에 있어 "등록하는 쪽이 플러그인 모듈을 다
  평가한 뒤"로 읽고 역시 `/x`를 냈다. 이제 쓰는 식 안의 `await`도 늦은 쓰기로 세고, 플러그인을 선언한 파일이 쓰기보다 앞에서
  (또는 함수 안에서) 바인딩을 읽어 넘기면 순서를 모르는 것으로 보아 접두사를 모르는 dynamic으로 낸다.
- routes(NestJS): 조건부로 부르는 클로저가 앱을 지역 별칭에 옮겨 담거나 이어 부른 호출 끝에서 설정하면 전역 접두사·버전을
  확정하던 문제를 고쳤다(재검토 2차 H5). `const cfg = () => { const alias = app; alias.setGlobalPrefix('api'); }; if (flag) cfg();`와
  `app.useGlobalPipes().setGlobalPrefix('api')`는 수신자가 지역 변수이거나 식별자가 아니라는 것만 보고 실행된 것으로 읽혀
  `/api/a/x`가 나왔다(실제는 flag가 꺼지면 `/a/x`). 이제 수신자에서 이어 부른 호출을 벗기고 지역 별칭을 값을 준 바깥 변수까지
  거슬러 올라가 그 클로저가 조건 없이 한 번 불리는지 따지며, 증명하지 못하면 `pathAnchor: "base"`와 접두사 한계를 낸다.
- routes(NestJS): 동적 모듈이 돌려준 `module`을 풀지 못하면 정적 메서드를 가진 클래스로 대신하던 문제를 고쳤다(재검토 2차 H6).
  `Feature.register()`가 `const target = Actual; return { module: target };`을 돌려주면 실제로는 `Actual`의 `/b/x`가 등록되는데
  `Feature`의 `/a/x`만 나왔다. 이제 `module`의 `const` 별칭을 따라가 `Actual`로 풀고, 다시 대입한 변수·호출 결과·뒤따르는
  전개·읽지 못한 반환값처럼 정하지 못하면 그 imports 목록을 읽지 못한 것으로 세어 `route-coverage:`를 낸다.
- routes(client, axios): 구조 분해 대입·상수 키로 꺼낸 `interceptors`와 바뀐 `defaults.method`를 놓쳐 method를 확정하던
  문제를 고쳤다(재검토 2차 H7). `({ interceptors: hooks } = local); hooks.request.use(…)`, `const key = 'interceptors' as const;
  local[key].request.use(…)`는 요청 interceptor를 등록하는데 `interceptors` 읽기로 세지 않아 다른 파일의 `axios.get('/users')`가
  URL만 보류되고 GET으로 남았다(실제 POST `/other`). `local.defaults.method = 'post'` 뒤의 `axios('/users')`도 GET이었다(실제
  POST). 이제 구조 분해 대입·리터럴 타입 키·값을 모르는 키를 `interceptors` 읽기로 세고, `defaults`를 `method`를 피하지 않는
  방식으로 읽는 소스에서는 변경·유출된 클라이언트의 method 없는 호출을 `methodDynamic`으로 낸다. 재현하다 찾은 것:
  `const d = axios.defaults; d.baseURL = …`처럼 통째로 꺼낸 `defaults`로 한 변경이 그 클라이언트의 호출에 전해지지 않아
  root 경로가 확정되던 것도 그 클라이언트의 변경으로 센다.
- schema(ORM): 속성 접근·호출을 거치면 nullish일 수 있다는 사실을 잊어 대체값 앞의 값으로 이름을 굳히던 문제를 고쳤다
  (재검토 2차 H8). `const names = { table: false ? 'old' : null }; pgTable(names.table ?? 'live', …)`와
  `const getName = () => false ? 'old' : null; pgTable(getName() ?? 'live', …)`는 실제 `live`인데 `old`가 나왔다. 이제 객체
  속성의 값 식, 프로젝트 함수의 return 식·반환 타입 표기·값 없이 끝나는 경로까지 따라가 nullish일 수 있으면 두 값이 같을 때만
  확정하고, 출처를 따라가지 못한 속성·구조 분해 변수·매개변수는 nullish일 수 있다고 본다.
- schema(Drizzle): 읽지 못한 옵션·스키마를 export 이름으로 대신하던 남은 세 경로를 막았다(재검토 2차 H9). 바뀐 옵션에서 꺼낸
  `drizzle(client, { schema: opts.schema })`, 다시 대입한 변수를 하나뿐인 인자로 준 `drizzle(opts)`, 모르는 값이 앞의 키를
  덮은 `schema: { ...{ row }, row: choice }`의 `db.query.row`가 `live` 대신 export `row`의 `decoy`에 붙었다. 이제 세 경우 모두
  dynamic 사실과 `orm-naming-unverified:`를 내고, 뒤의 아는 테이블은 앞의 키를 덮는다.
- schema(Prisma): `prisma.config.cjs`의 export 객체를 별칭이나 대괄호 접근으로 바꾸면 놓치던 문제를 고쳤다(재검토 2차 H10).
  `module.exports = { schema: 'old.prisma' }; const cfg = module.exports; cfg.schema = 'live.prisma';`와
  `module['exports'].schema = 'live.prisma';`는 로더가 `live.prisma`를 읽는데 한계 없이 `old.prisma`를 골랐다. 쓰기 모양을
  하나씩 찾던 판정을 허용 목록으로 바꿨다: 모듈 최상위의 `module.exports = …` 왼쪽과 멤버를 읽기만 하는 자리가 아닌
  `module`·`exports` 참조(별칭, 인자, 대괄호 접근, 조건 아래의 대입 포함)가 있으면 `unresolved-prisma-config:`다.
- schema(Prisma): 같은 모델 이름을 쓰는 패키지 사이에서 delegate의 스키마를 잘못 확정하거나 필요 없이 포기하던 문제를
  고쳤다(재검토 2차 H11, 회귀). sql 패키지의 `export function list(db: PrismaClient) { return db.order.findMany(…) }`를 pg
  패키지가 가져와 `list(new PrismaClient())`로 부르면 실제 테이블은 pg의 `orders2`인데, list가 sql 패키지에 있다는 것만 보고
  `Order`·`Order.id`를 냈다. 반대로 패키지 밖 파일은 `./packages/sql/generated/client`를 경로로 가져와도 같은 이름의 MongoDB
  모델이 다른 패키지에 있으면 dynamic이었다. 이제 파일과 import로 이어진 묶음(가져오는 쪽·가져온 쪽 모두)에 다른 범위의
  파일이나 다른 범위를 가리키는 import가 있으면 좁히지 않고, 패키지 밖 파일은 그 묶음이 가리키는 범위가 하나일 때 그
  스키마를 쓴다(기본 위치 `@prisma/client`를 함께 가져오면 정하지 않는다). 파일 단위 판정이라, 다른 패키지가 부르는 함수와
  같은 묶음에 있는 파일은 제 `new PrismaClient()`의 사용도 dynamic으로 남는다.
- routes(client): 중첩 블록에서 선언한 `var require`를 감싼 함수의 바인딩으로 보지 않던 문제를 고쳤다(재검토 2차 M1).
  `function run() { if (true) { var require = () => ({ get: (p) => p }); } const a = require('axios'); a.get('/local'); }`는
  요청을 보내지 않는데 GET `/local`이 나왔다. 구문만으로 바인딩을 찾을 때 함수·파일 안의 중첩 문장에 있는 `var`도 그 스코프의
  선언으로 센다(안쪽 함수의 `var`와 블록 범위 `let`·`const`는 그대로다).
- routes(Next.js): `next.config.*`에서 구조 분해 대입의 대상으로 쓴 속성을 쓰기로 보지 않던 문제를 고쳤다(재검토 2차 M2).
  `const alias = config; ({ basePath: alias.basePath } = { basePath: '/new' }); export default config`는 Next가 `/new`를 읽는데
  root `/old/api/items`가 나왔다. 패턴 안의 대상(중첩·기본값·나머지 포함)과 `delete`·반복문 대상을 변경으로 적고 별칭의
  원래 이름까지 전한다.
- schema(Sequelize): 변수에 옮겨 담은 연결 URI를 읽지 못한 옵션 객체로 보던 회귀를 고쳤다(재검토 2차 M6).
  `const uri = process.env.DATABASE_URL as string; new Sequelize(uri)` 뒤의 `define('Pet', …)`이 dynamic으로 줄었다(실제
  `Pets`). 문자열임이 선언에서 보이는 변수(그런 초기값을 가진 다시 쓰지 않는 변수, `: string` 변수·매개변수)를 문자열
  인자로 읽는다.
- routes: 같은 원인의 범위 있는 한계 둘이 하나로 줄면서 `limitationScopes`를 잃던 문제를 고쳤다(재검토 2차 H12, 회귀).
  `app.use('/a', f)`와 `app.use('/b', f)`(f는 404일 수도 있는 함수)가 같은 문장 "1 registration(s) …" 둘을 만들었고, 문서
  조립이 스코프가 다른 같은 문장을 스코프 없는 한 줄로 합쳐 무관한 `fetch('/z')`의 오류까지 경고로 낮췄다. 이제 제공 경로
  한계는 (종류, 설명)마다 한 문장으로 세고("2 registration(s) …") 스코프는 접두사·method의 합집합이다. 문서 조립도 같은 문장의
  스코프를 합치며, 스코프를 증명하지 못한 항목이 하나라도 섞였을 때만 문서 전체 한계로 둔다.
- routes(Express·Koa): `use()` 함수의 404 판정이 응답 별칭을 놓치고 `res.locals`를 응답으로 읽던 문제를 고쳤다(재검토 2차 H1,
  회귀). `app.use((q, res) => { const out = res; out.status(404).end(); })`는 항상 404인데 `ANY /`·`/{**}` 선언이 됐고,
  `app.use('/report', (q, res) => { res.locals.status = 404; res.json(res.locals); })`(200)은 선언도 한계도 없이 빠졌다. 이제
  응답 객체는 매개변수 자신, 다시 대입하지 않는 지역 별칭, 응답을 돌려주는 메서드의 결과, Koa의 `ctx.response`·`ctx.res`뿐이다.
  응답 객체가 증명하지 못하는 곳(재대입하는 변수·조건식)으로 넘어갔고 본문에 404 쓰기 모양이 있으면 `route-coverage:`다.
- routes·schema: 조건 아래 블록의 `var` 대입과 여러 겹 컨테이너의 구조 분해를 놓치던 문제를 고쳤다(재검토 2차 H2).
  `if (false) { var suffix; suffix = 'v2'; } app.get('/api/' + suffix, h)`가 `/api/v2`를, `function update({ root: { options } })
  { options.prefix = '/new'; } update({ root: { options: opts } }); app.register(routes, opts)`가 `/old/x`를 냈다(실제
  `/api/undefined`·`/new/x`). 이제 한 번만 대입한 변수의 값은 읽는 자리가 선언·대입의 문장 목록 안일 때만 쓰고, 쓰기 색인은
  담은 깊이를 겹마다 세어 구조 분해가 벗긴 만큼만 원본으로 본다. `pgTable(opts.name, …)`도 같은 색인을 쓴다.
- routes(Express 등): 바뀔 수 있는 속성에서 옮겨 담은 라우터·핸들러를 아는 후보로 확정하던 문제를 고쳤다(재검토 2차 H3).
  `const box = { r: a }; const alias = box; alias.r = b;` 뒤의 `const r = box.r; r.get('/ping', h)`는 선언도 한계도 없었고,
  `let r = a; r = box.r`는 `/a/ping`만 한계 범위여서 실제 200인 `/b/ping`이 오류로 남았다. 이제 대상 목록과 함께 "값을 정하지
  못한 속성이 섞였다"는 표시를 변수 초기값·대입·인자·구조 분해 선언 너머로 옮기고, 표시가 있으면 그 등록을 범위 없는
  `route-coverage:`로 알린다. `alias.h = (q, s, next) => next()`로 바꾼 `box.h`도 초기값의 종료 함수로 판단하지 않는다.
- routes(Express·Koa): `use()` 함수의 404 판정이 응답이 아닌 값의 `.status = 404`를 응답으로 읽고, 늘 404로 끝나는 함수를
  라우트로 내던 문제를 고쳤다(재검토 H1). `app.use((req, res) => { res.status(404); res.send(x ? 'a' : 'b'); })`가 `ANY /`와
  `ANY /{**}`로 나왔고, `app.use((req, res) => { const row = {}; row.status = 404; res.json(row); })`는 사실이 없었다. 이제 응답
  매개변수(Express 둘째, Koa 첫째)에 쓴 상태만 보고 종료 경로마다 따진다: 모든 경로가 404면 라우트가 아니고, 404가 아닌 경로가
  증명되면 open-ended 라우트이며, 정하지 못하면(`res.status(x ? 404 : 200)`, 응답을 다른 함수에 넘김, 라벨 붙은 점프, 상태를 쓰는
  `finally`) 사실 없이 그 접두사 범위의 `route-coverage:`로 알린다.
- routes: 읽는 자리보다 늦게 실행되는 유일 대입, 반복문이 다시 선언한 `var`, 컨테이너에 담아 넘긴 객체를 구조 분해한 매개변수의
  쓰기를 놓치던 문제를 고쳤다(재검토 H2). `let suffix; app.get('/api/' + suffix, h); suffix = 'v2';`는 `/api/v2`가 아니라
  `/api/undefined`이고, `var p = '/old'; for (var p of ['/new']) {} app.get(p, h);`는 `/new`이며,
  `function update({ options }) { options.prefix = '/new'; } update({ options: opts });`는 `opts`를 바꾼다. 이제 유일 대입은 읽는
  자리보다 먼저 실행될 때만 값으로 읽고(나중에 불리는 함수 안의 읽기는 그 함수가 대입 뒤에 정의될 때), 나머지는 dynamic이다.
  Fastify `app.register(routes, opts)`의 접두사와 Drizzle `pgTable(opts.name, …)`의 이름도 같은 쓰기 색인을 쓴다.
- routes: 구조 분해 대입·별칭 속성 쓰기로 바뀐 라우터와 다시 대입한 핸들러를 초기값으로 확정하던 문제를 고쳤다(재검토 H3).
  `let r = a; [r] = [b]; r.get('/ping', h);`는 coverage를 `/a/ping`으로 좁혔고, `const alias = box; alias.r = b; box.r.get(…)`은
  `a`에 등록했으며, `let f = (q, s) => s.end(); f = (q, s, next) => next(); app.use('/api', f);`는 첫 함수로 판단했다. 이제 따라가지
  않는 쓰기를 거친 라우터 참조는 범위 없는 `route-coverage:` limitation으로 알리고, 다시 대입한 핸들러 이름은 함수로 풀지 않는다.
- routes(NestJS): 앱을 다시 담은 별칭과 조건부로 부르는 클로저의 설정을 한 앱의 접두사로 확정하던 문제를 고쳤다(재검토 H5).
  `let active = a; active = b; active.setGlobalPrefix('v1');`는 실제로 `/a/x`·`/v1/b/x`인데 두 앱 모두에 `v1`을 붙였고,
  `const cfg = () => app.setGlobalPrefix('api'); if (flag) cfg();`는 꺼진 실행까지 `/api`를 확정했다. 이제 값을 두 번 이상 받는
  변수를 거친 흐름(거기서 이어진 바인딩 포함)은 모호하고, 바깥 변수의 앱을 설정하는 클로저는 내보내지 않은 이름 있는 함수가 조건
  없는 호출 하나로만 쓰일 때만 실행된 것으로 본다. 증명하지 못하면 `pathAnchor: "base"`와 `unresolved-route-prefix:`다.
- routes(NestJS): 앱이 싣지 않는 모듈의 `RouterModule.register()` 경로와 동적 모듈 컨트롤러가 실리는 모듈에 섞이던 문제를
  고쳤다(재검토 H6). `First`만 부팅해도 쓰지 않는 `Unused`가 import한 `RouterModule.register([{ path: 'debug', module: First }])`
  때문에 `/a/x`가 `/debug/a/x`로 나왔고, `Unused`가 import한 `Feature.debug()`의 컨트롤러가 정적 `Feature`에 합쳐져 없는 `/b/x`가
  나왔다. 이제 RouterModule 경로는 그 호출을 `imports`에 둔 모듈이 앱에 실릴 때만 앱별로 적용하고(조건부·달지 못한 호출이 이름
  붙인 모듈은 base), 동적 모듈은 정적 모듈과 따로 두어 그 호출을 import한 모듈에서만 닿는다. 바뀌는 동작: 같은 컨트롤러가 같은
  설정·모듈 경로로 여러 모듈에 실리면 사실을 한 번만 낸다.
- routes(client): TypeScript 파일에서 지역 `require()`로 받은 axios의 전역 변경이 다른 파일의 호출에 전해지지 않던 문제를
  고쳤다(재검토 H7). `init.ts`의 `const local = require('axios'); local.defaults.baseURL = 'https://example.test/v2';`가 있어도
  `api.ts`의 `axios.get('/users')`·`axios.create().get('/inst')`를 root `/users`·`/inst`로 확정했다(실제 `/v2/users`·`/v2/inst`).
  이제 그 변경도 패키지 이름으로 적어 모든 axios 호출을 dynamic으로 낸다. 또 요청 interceptor
  (`interceptors.request.use((c) => ({ ...c, url: '/other', method: 'post' }))`)를 등록할 수 있는 프로젝트에서 변경·유출된
  클라이언트의 axios 호출은 URL뿐 아니라 method도 `methodDynamic: true`로 낸다(전역·인스턴스, ESM·CommonJS 초기화 모두). 바뀌는
  동작: `interceptors`를 읽는 프로젝트(응답 쪽만 쓰는 접근 제외)의 그런 호출은 `method: "GET"` 대신 `methodDynamic`이다.
- routes(client): 반복문 머리가 묶은 `require`와 이름만 같은 `createRequire`를 CommonJS 로더로 읽던 문제를 고쳤다(재검토 M1).
  `for (const require of [() => ({ get: (p) => p })]) { const a = require('axios'); a.get('/local'); }`가 GET `/local`을 냈다.
  이제 `for`·`for…of`·`for…in` 머리의 변수도 지역 바인딩이고, `const require = createRequire(…)`는 `createRequire`가
  `module`·`node:module`에서 온 것(`import { createRequire }`, 기본·네임스페이스 가져오기의 `.createRequire`,
  `require('module')`)일 때만 로더다.
- schema(ORM): nullish일 수 있는 왼쪽의 대체값과 다시 대입한 구조 분해 변수를 초기값으로 확정하던 문제를 고쳤다(재검토 H8).
  `const maybe = false ? 'old' : null; pgTable(maybe ?? 'live', …)`는 `old`를, `let { table } = { table: 'before' };
  table = 'after'; pgTable(table, …)`는 `before`를 냈다(실제 `live`·`after`). 이제 `??`·`||`의 아는 왼쪽이 nullish일 수 있으면
  오른쪽과 같은 값일 때만 그 값이고, 구조 분해로 만든 변수도 쓰기 색인으로 재대입을 본다.
- schema(ORM): 줬지만 읽지 못한 옵션을 "옵션 없음"으로 처리해 다른 이름을 확정하던 문제를 고쳤다(재검토 H9, 회귀). Drizzle은
  `const opts = { schema: { row: actual } }; opts.schema = { row: actual }; drizzle(client, opts)`의 `db.query.row`를 export 이름이
  같은 다른 테이블(`decoy`)로 냈고, TypeORM은 다시 대입한 DataSource 옵션 변수의 `entityPrefix: 'p_'`를 잃어 `rows`를, Sequelize는
  다시 대입한 생성자 옵션의 `define.freezeTableName`을 잃어 `Pets`를 냈다. 이제 세 곳 모두 "읽지 못함"을 쓰는 자리까지 전한다:
  Drizzle은 키를 export 이름으로 대신하지 않고 dynamic 사실로, TypeORM·Sequelize는 테이블 이름을 dynamic으로 내며
  `orm-naming-unverified:`를 남긴다. 바뀌는 동작: `new DataSource(loadOptions())`·`new Sequelize(config)`처럼 옵션 자리의 값을
  객체로 읽지 못하는 프로젝트는 기본 이름을 정적 사실로 내지 않는다(`process.env.X`·문자열 리터럴 같은 연결 문자열 인자와 옵션이
  없는 생성자는 그대로다).
- schema(Prisma): `prisma.config`에서 가려진 `require`와 구조 분해 대입 쓰기를 놓쳐 실제와 다른 스키마를 읽던 문제를 고쳤다
  (재검토 H10). `const require = () => ({ defineConfig: (c) => ({ ...c, schema: 'live.prisma' }) }); const { defineConfig } =
  require('prisma/config'); export default defineConfig({ schema: 'old.prisma' })`와 `const c = { schema: 'old.prisma' };
  ({ schema: c.schema } = { schema: 'live.prisma' }); export default c`가 `old.prisma`를 읽었다. 이제 파일이 `require`를
  선언하면(변수·함수·매개변수·import, `module`·`node:module`의 `createRequire`로 만든 것은 제외) `require('prisma/config')`를
  설정 모듈로 보지 않고, 구조 분해 대입·`for…of`/`for…in`의 대상인 속성 접근을 쓰기로 센다. 둘 다 `unresolved-prisma-config:`다.
- schema(Prisma): 두 패키지의 스키마가 같은 모델 이름을 쓰면 SQL 쪽 delegate 사용이 dynamic 하나로 줄던 문제를 고쳤다
  (재검토 H11). PostgreSQL 패키지와 MongoDB 패키지가 모두 `Order`를 가지면 SQL 패키지의
  `prisma.order.findMany({ select: { id: true } })`가 `Order`·`Order.id` 대신 dynamic `prisma.order`였다. 이제 합친 이름 표에서
  delegate 이름이 여러 스키마에 걸리면 파일이 속한 패키지(스키마를 찾은 디렉터리 중 가장 깊은 곳)의 스키마로 정한다. 다른
  패키지 밖의 소스가 그 패키지 안을 가져오거나(상대·`paths` import, package.json 이름, generator output) 다른 스키마의
  generator output을 읽지 못하면 좁히지 않고 dynamic으로 둔다. MongoDB 패키지 안의 같은 호출은 사실로 내지 않는다.
- change: 현재 디렉터리가 실행 중인 Node를 담고 있으면 그 아래의 git을 고르던 예외를 파일 시스템 루트로 좁혔다(재검토 M3).
  Node를 vendoring한 작업 공간이나 홈 디렉터리에서 실행하면 `./tools/bin/git` 같은 심은 실행 파일도 골랐다. 이제 현재
  디렉터리가 `/`·`C:\`일 때만 현재 디렉터리 검사를 건너뛴다(저장소 안의 git은 어느 경우에도 고르지 않는다). 바뀌는 동작:
  git이 현재 디렉터리 아래에만 있으면(예: 홈 디렉터리에서 실행하고 git이 `~/…/bin`에만 있는 경우) "trusted Git executable
  unavailable"로 거부하므로 다른 디렉터리에서 실행해야 한다.
- change: 바이트를 싣지 않은 큰 파일의 변경이 `contentDigest`와 작업 트리 안정성 검사에 반영되지 않던 문제를 고쳤다
  (재검토 M4). TS 파일 하나와 5 MiB `data.bin`에서 자산만 바꾸면 `changes`는 modified인데 양쪽 `contentDigest`가 같았고,
  두 번 읽는 사이에 자산이 바뀌어도 알지 못했다. 이제 digest에 싣지 않은 파일의 경로와 Git blob id(정렬)를 더한다. 큰 파일이
  없는 캡처의 digest 값은 그대로다.
- change: 캡처 시간 상한을 git 호출에만 적용하던 문제를 고쳤다(재검토 M5). 일반 작업 트리는 `ls-files` 뒤에 git 호출이 없어
  파일 읽기가 120초를 넘겨도 캡처가 성공했다. 이제 작업 트리 파일마다, 큰 파일을 해시하는 조각마다, 캡처를 돌려주기 직전에
  상한을 확인하고 넘으면 종료 코드 2다.
- routes(Next): 내보낸 설정 객체를 별칭이나 `module['exports']`로 고친 쓰기를 놓쳐 옛 `basePath`로 경로를 확정하던 문제를
  고쳤다(재검토 M2). `module.exports = { basePath: '/old' }; const cfg = module.exports; cfg.basePath = '/new'`와
  `module['exports'].basePath = '/new'`가 `/old`를 냈다. 이제 내보낸 객체(`module.exports`·`module['exports']`·`exports`와
  그 객체를 담은 최상위 const 별칭)의 쓰임을 허용 목록으로 본다: 속성 쓰기(구조 분해 대입의 대상 포함)와 속성을 거친 호출은 그
  키를 모르는 값으로 하고, 객체 자체를 값으로 넘기는 쓰임(`tweak(module.exports)`, `let cfg = module.exports`,
  `const m = module`, 최상위가 아닌 `module.exports = …`)은 경로 설정을 모두 모르게 한다. `module['exports'] = {…}`도 내보내기로
  읽고, `const d = c; d.basePath = …`처럼 const 별칭을 거친 변경은 원래 이름(`c`)도 따라가지 않는다.
- routes(Fastify): 최상위 `await` 뒤에 쓴 skip-override를 그보다 앞선 등록에 소급해 접두사 없는 경로로 확정하던 문제를 고쳤다
  (재검토 H4). `app.register(routes, { prefix: '/v1' }); await app.ready(); fp(routes);`는 `ready()`에서 플러그인이 캡슐화된 채
  실행돼 `/v1/x`인데 `/x`를 냈다(`routes[Symbol.for('skip-override')] = true`도 같다). 이제 `await` 뒤의 쓰기는 같은 파일의 모듈
  최상위 등록보다 앞에 있거나, 등록이 다른 파일에 있고 쓰기가 플러그인을 선언한 파일에 있을 때만 참을 쓴 근거다. 그 밖에는 접두사를
  모르는 값(dynamic + `route-coverage:`)으로 낸다. `await` 없이 등록 뒤에 쓴 `fp(routes)`는 그대로 `/x`다.
- graph·reach·impact: 구조 분해한 지역 변수를 다시 대입해도 원래 객체 멤버로 `direct` 간선을 내던 문제를 고쳤다(Astra H13).
  `let { go } = handlers; go = replacement; go();`는 `handlers.go` 직접 호출이 아니다. 쓰기가 있는 구조 분해 바인딩은 `indirect`
  미해석으로 세고, 값 흐름 모드(`bound`)가 실제 후보를 잇는다. 다시 대입하지 않은 바인딩은 그대로 `direct`다.
- graph·reach·impact: 한글 같은 비ASCII 이름의 JSX 컴포넌트(`<화면 />`)에 `jsx` 간선이 없던 문제를 고쳤다(Astra M14). 컴포넌트
  후보를 "ASCII 대문자·`_`·`$`로 시작"으로 고르던 것을 TypeScript의 내장 태그 규칙(ASCII 소문자로 시작하거나 `-`를 담으면 내장)의
  반대로 바꿨다. `<div>`·`<my-element>`는 여전히 간선이 없다.
- graph·routes·schema: 문자열 리터럴 멤버 이름의 제어 문자가 심볼 id에 그대로 들어가 isthmus가 문서 전체를 거부하던 문제를
  고쳤다(Astra M13). `class Api { 'a\nb'() {} }`의 `qualifiedName`·`usr`·그래프 노드 id는 이제 `…#Api.a\u000ab`다. 교환 계약이
  식별자에 금지하는 글자(제어 문자, U+2028, U+2029, 짝 없는 서로게이트)는 `\uxxxx`로, 역슬래시는 `\\`로 쓴다. 문자열 리터럴 내보내기
  이름과 ORM 선언 심볼(`sequelize.define('…')`의 모델 이름이 드는 `#model:` usr)도 같다. 바뀌는 동작: 이름에 역슬래시가 든 멤버의 id는 역슬래시가 둘이 된다. 그런 글자가 없는 이름의 id는 그대로다.
- graph: 종료 코드 0으로 저장한 그래프를 `reach`·`impact --graph-file`이 거부하던 문제를 고쳤다(Astra M12). 읽기 쪽이 id의 첫
  `#`를 파일 경계로 보아 `#entry.ts`처럼 경로에 `#`가 든 파일 하나 때문에 스냅샷 전체가 "invalid or unsorted graph node"였다.
  이제 경계는 검증한 `location.path` 바로 뒤의 `#`다. 또 쓰는 쪽이 읽기 쪽 검사(id 8,192자, 경로 문자, 노드·간선·limitation
  수와 길이)를 그대로 돌려, 다시 읽지 못할 스냅샷은 쓰지 않고 이름 없는 문구와 종료 코드 2로 끝낸다. 바뀌는 동작: 8,192자를 넘는
  심볼 id가 있는 프로젝트의 `graph`는 읽지 못할 파일을 내는 대신 실패한다.
- CLI: `tsograph --help`와 `tsograph schema --help`가 Prisma와 SQL만 적던 것을 고쳐, Drizzle·TypeORM·Sequelize 6·knex·원시 SQL
  드라이버·Cloudflare D1 지원과 `docs/PERSISTENCE.md`를 알린다(Astra L01). `AGENTS.md`의 구현 목록에 `navigation`과
  `change-impact`를 더했다(Fable L5).
- schema: ORM 값 평가기가 서로 다른 값의 합류에서 한쪽 가지를 고르던 문제를 고쳤다(Astra H10, Opus H6). 문자열은 글자로, 객체와
  함수는 리터럴로, 테이블·엔터티·모델은 선언으로 비교한다. `db(a ? 'x_archive' : 'x_live')`, `return` 문자열이 둘인 함수,
  `const T = a ? { t: 'v1_t' } : { t: 'v2_t' }`는 첫 가지가 아니라 dynamic이다. `process.env.TABLE ?? 'defaults'`도 dynamic이다
  (모르는 왼쪽은 `null`과 같지 않다). `globalThis.pool ?? new Pool()` 같은 클라이언트 대체는 그대로 읽는다.
- schema: 다시 대입한 `let`/`var`(`let t = 'one'; t = 'two'`, `sql += ' JOIN audit'`)와 선언 뒤에 바뀐 객체 속성
  (`names.c = 'renamed'`, `Object.assign(opts, …)`, 별칭을 통한 쓰기)을 초기값으로 읽던 문제를 고쳤다(Opus M1, Fable M6). ORM
  평가기가 서버 라우트 해석기의 쓰기 색인을 같이 쓴다.
- schema: TypeORM·Sequelize 옵션 조회가 없음·읽음·읽지 못함을 구분한다(Opus H7, Astra M07). `@Column(opts)`·`@JoinColumn(opts)`는
  옵션 변수를 따라가고, `@JoinTable`은 복수형 `joinColumns`/`inverseJoinColumns`를 읽는다. 읽지 못한 이름
  (`{ name: process.env.COL }`, `{ tableName: process.env.T }`, `{ schema: env }`, 읽지 못한 embedded `prefix`, 바뀐 옵션 객체)을
  기본 이름으로 바꾸지 않는다. 테이블은 dynamic, 컬럼은 생략이고 `orm-naming-unverified:`가 알린다. `namingStrategy`·
  `entityPrefix`가 읽지 못한 전개나 나중 속성 쓰기로 정해질 수 있는 DataSource 옵션은 기본 전략을 가정하지 않는다.
- schema: `prefix: false`로 자기 자신을 embed하는 TypeORM 클래스에서 호출 스택이 넘치던 문제를 고쳤다(Astra M09). 펼치는 중인
  클래스에서 재귀를 끊는다. prefix 없는 긴 비순환 사슬은 그대로 펼친다.
- schema: ORM 패키지를 `import x = require('pkg')`나 재내보내기로만 쓰는 프로젝트에서 사실도 한계도 없이 ORM 단계를 건너뛰던
  문제를 고쳤다(Astra M08).
- schema: Drizzle `pgTableCreator`의 이름 변환을 식 본문이나 `return` 하나뿐인 블록에서만 계산한다(Astra M05, Opus L2). 앞선
  조건부 `return`이 있는 본문은 dynamic이다. `drizzle()`의 `schema` 옵션은 덮어쓰는 순서로 읽어 뒤의 전개가 이긴다(Astra M06).
- schema: `prisma.config`는 `prisma/config`(또는 `@prisma/config`)에서 가져온 `defineConfig`로만 벗긴다(Astra H11).
  `adjust({ schema })` 같은 프로젝트 함수, 선언 뒤에 바뀐 설정 객체, 두 번째 `module.exports =`, `module.exports.schema =`는
  리터럴 스키마를 고르지 않고 `unresolved-prisma-config:`로 센다.
- schema: Prisma datasource provider와 `typedSql` preview 기능을 스키마 루트별로 판정한다(Astra H12). 한 패키지의 `mongodb`
  스키마가 다른 패키지 SQL 스키마의 사실을 지우지 않고, 한 스키마의 `typedSql`이 다른 스키마의 `sql/` 폴더를 읽게 하지 않는다.
- `routes --role client`가 `axios.defaults.baseURL = …`·`axios.interceptors.request.use(…)` 같은 전역 변경을 놓쳐 거짓 root
  경로를 내던 문제를 고쳤다. `node_modules/axios`가 설치돼 있으면 변경을 전혀 기록하지 못했고, 설치돼 있지 않으면 다른 파일의
  변경이 전해지지 않았다. 이제 패키지 이름으로 맞춰 모든 파일의 axios 호출과 `axios.create()` 인스턴스에 전한다.
- `axios(buildConfig())`처럼 문자열 URL임을 증명하지 못한 한 인자 `axios(arg)`·`axios.request(arg)`를 `method: "GET"`으로
  확정하지 않고 `methodDynamic: true`로 낸다. 타입이 문자열인 인자(`axios(url)`)는 그대로 URL이다.
- 다시 대입한 함수 선언(`request = noop`)을 HTTP 래퍼로 따라가 실제로 요청하지 않는 호출에 정적 사실을 내던 문제를 고쳤다.
- 매개변수·지역 선언으로 가린 `require`를 패키지 로더로 읽지 않는다(`function run(require) { require('axios') }`).
  `createRequire()`로 만든 로더는 그대로 알아본다. 서버 라우트의 패키지 판정도 같은 규칙을 쓴다.
- `fetch(url, { __proto__: { method: 'POST' } })`처럼 프로토타입으로 설정을 물려받을 수 있는 옵션 객체의 method를 GET으로
  확정하지 않는다.
- `routes --role server`가 Next.js 설정을 내보낸 뒤 `module.exports.basePath = …`·`exports.basePath = …`로 덮어쓴 값을 보지 않고
  객체 리터럴의 `basePath`를 root 사실로 확정하던 문제를 고쳤다. 덮어쓴 키는 모르는 값(`pathAnchor: "base"`)이다.
- Next.js 설정을 프로젝트 함수나 모르는 패키지의 래퍼(`withPlugin({ basePath })`)로 감싸면 안쪽 리터럴의 `basePath`·
  `trailingSlash`·`pageExtensions`를 확정하지 않는다. 경로 설정을 그대로 두는 것으로 아는 래퍼(`@next/bundle-analyzer`,
  `@next/mdx`, `@sentry/nextjs`, `next-intl/plugin`, `next-pwa`)만 예전처럼 안쪽 값을 쓴다.
- `openapi`가 문서 기준 상대 서버 URL의 퍼센트 인코딩한 점 세그먼트(`v1/%2e%2e/v2`)를 접지 않고 `/v1/../v2`를 확정한 base
  꼬리로 남기던 문제를 고쳤다. 이제 `..`와 똑같이 접어 `/v2`로 낸다.
- `routes --role server`의 NestJS 추출이 읽지 못한 값을 "없음"으로 확정하던 문제를 고쳤다.
  - `setGlobalPrefix()`·`enableVersioning()`을 `NestFactory.create()` 호출(앱)마다 따로 읽고, 도우미 함수의 매개변수
    (`configure(app)`), `let app; app = …`, 별칭, 앱을 돌려주는 함수, 이어 부른 호출을 따라간다. 어느 앱의 것인지 정하지 못했거나
    조건 아래·둘 이상인 설정 호출은 접두사를 모르는 값(`pathAnchor: "base"`, `unresolved-route-prefix:`)으로 낸다. 예전에는
    설정을 버리고 접두사 없는 root 경로를 내거나, 한 앱의 접두사를 다른 앱의 라우트에 붙였다.
  - `@Controller()`·`@Module()`·`setGlobalPrefix()`·`enableVersioning()`·`RouterModule.register()` 인자의 축약 속성·문자열
    키·전개·변수에 담은 옵션을 실제 값으로 읽고, 풀지 못하면 dynamic·`narrowed`·base로 낸다.
  - 모듈 메타데이터(`@Module()`, 동적 모듈, `Test.createTestingModule()`)의 `controllers`만 등록으로 읽고, 앱의 루트 모듈에서
    `imports`로 닿는 모듈만 싣는다. 무관한 `{ controllers: [...] }` 객체와 어디서도 import하지 않는 모듈은 사실을 만들지 않고,
    조건부로만 import하는 모듈은 조건부 `route-coverage:`로 낸다.
  - 정적 메서드를 라우트로 내지 않고, 이름이 문자열·계산된 키인 메서드와 조상 클래스의 `@Controller()`를 물려받은
    컨트롤러를 낸다. `applyDecorators()`로 감싼 컨트롤러·매핑 데코레이터는 `route-coverage:`로 센다.
  - 변수에 담은 `new FastifyAdapter()`와 `create<NestFastifyApplication>()`를 Fastify 앱으로 읽는다.
- `routes --role server`가 Fastify에서 `const wrapped = fp(routes); fp(routes, { encapsulate: true })`나
  `plugin[Symbol.for('skip-override')] = false`처럼 감싼 뒤 같은 함수에 다시 쓰는 코드를 접두사 없는 정적 경로로 확정하던
  문제를 고쳤다. 감싼 자리만 보지 않고 그 함수의 모든 쓰기를 함께 보아, 마지막 쓰기를 정하지 못하면 접두사를 모르는 dynamic으로 낸다.
- Fastify에서 풀지 못한 플러그인 값·모르는 패키지 플러그인의 `route-coverage:`·`framework-provided-routes:` 범위를
  `register()`의 `prefix` 아래로 좁히지 않는다. `fastify-plugin`으로 감싼 플러그인은 접두사 밖에 라우트를 등록할 수 있다.
- Fastify 라우트 옵션이 전개·계산된 키로 `prefixTrailingSlash`를 가릴 때 기본값(`both`)으로 `prefix`와 `prefix/`를
  모두 확정하던 문제를 고쳤다. 이제 접두사까지만 아는 dynamic으로 낸다.
- routes(Express·Koa·Hono): 조건부 mount 아래의 라우트를 무조건 등록된 정적 사실로 내던 문제를 고쳤다(Astra H04, Fable H2,
  Opus H2). `if (flag) app.use('/maybe', r)`의 `/maybe/ping`이 root 사실이었다(프로덕션에 없는 디버그 라우터가 선언으로 나갔다).
  mount의 조건을 순서 판정에만 쓰고 자식으로 내려보내지 않았기 때문이다. 이제 조건부 mount 아래는 그 경로에서 조건부
  (`route-coverage:` + 템플릿 스코프)이고, 같은 라우터를 조건 없이 붙인 경로는 그대로 선언이다. `cond ? a : b`·`a || b`·`a ?? b`로
  고른 수신자·자식, return이 여러 개인 팩토리의 반환값도 모든 후보가 조건부다.
- routes(Node): 재대입·변형된 값을 초기값으로 확정하던 문제를 고쳤다(Astra H05, Fable H3, Opus H5). `let p = '/before'; p = '/after';
  app.use(p, r)`가 `/before/ping`으로, `opts.prefix = '/v2'`(별칭·도우미 매개변수를 통한 쓰기 포함)를 거친 Fastify 옵션이 `/v1`로, 본문에서
  다시 쓴 매개변수가 호출 인자 값으로 나왔다. 프로젝트 소스의 쓰기·변형 색인(`src/scan/write-index.ts`)을 두어, 다시 쓰이는 바인딩과
  속성이 바뀔 수 있는 객체는 모르는 값(dynamic·`pathAnchor: "base"`)으로 낸다. 다시 대입한 라우터 변수의 등록은 모든 후보가 조건부다
  (예전에는 버려진 첫 라우터의 `/x/one`도 사실이었다). 다시 쓰이지 않는 `let`과 `let app; app = express();`는 예전처럼 읽는다.
  바뀌는 동작: 같은 이름을 두 번 대입한 CommonJS 내보내기(`module.exports = a; module.exports = b`)는 첫 값으로 읽지 않는다.
- routes(Node): 조건 없는 `return`·`throw` 뒤의 등록을 사실로 내고, 조건부 `return` 뒤의 등록을 무조건으로 보던 문제를 고쳤다
  (Devin TSOGRAPH-H2, Fable M4). 이제 언제나 빠져나가는 문장 뒤는 걷지 않고, 빠져나갈 수 있는 문장 뒤는 조건부다. 조건 아래에서
  정의한 함수(`if (flag) setImmediate(() => app.get(…))`)와 내보내지도 참조하지도 않는 함수 선언의 등록도 선언으로 내지 않는다.
- routes(Node): 매개변수를 인자 자리로만 묶어 라우트를 다른 라우터에 붙이던 문제를 고쳤다(Fable M3, Opus L1). TypeScript의 `this`
  의사 매개변수가 한 칸을 차지해 `reg(admin, pub)`의 `/a-only`가 `/public` 아래로 갔고, `reg(...pair, pub, admin)`도 한 칸씩 밀렸다.
  이제 `this`는 자리를 차지하지 않고, 전개 인자부터 뒤와 나머지 매개변수는 묶지 않는다.
- routes(Node): 라우터를 도우미에 넘기다 잃어도 한계가 비던 문제를 고쳤다(Astra M01, Fable M5). 구조 분해 매개변수
  (`setup({ app })`)는 인자 객체의 속성에 묶어 사실을 내고, 묶지 못한 라우터 인자·객체 변수에 담아 넘긴 라우터(`relay(config)`)·
  `f.call(null, app)`은 `route-coverage:`로 센다. 인자를 라우터로 풀지 못한 매개변수(`helper(routers[0])`)는 타입 주석이 라우터면
  base 사실로, 아니면 `route-coverage:`로 남긴다. 축약 속성(`{ app }`)의 값을 변수로 풀지 못하던 것도 함께 고쳤다.
- routes(Express·Koa): 본문에 숫자 `404`가 있다는 이유로 `use()` 처리기를 통째로 버리던 문제를 고쳤다(Opus M3). 조건에 따라 404도
  내고 정상 응답도 하는 `app.use('/legacy', …)`가 사실도 한계도 없이 빠졌다. 이제 갈래 없이 404 상태를 쓰는 함수만 "찾지 못함"
  처리기로 뺀다.
- routes(Express·Koa·Hono): 라우트 없이 mount와 미들웨어만 곱으로 느는 공유 mount 트리가 지수적으로 펼쳐지던 문제를 고쳤다
  (Astra M10). 펼친 라우트 수만 세던 상한에 걸리지 않았다. 펼치며 지나간 레이어 수에도 상한(800,000)을 두고, 넘으면 종료 코드 `2`와
  `more than 800000 mounted layers` 문구로 끝난다(`graph`는 같은 원인의 `entry-points:` 한계).
- routes `--respect-gitignore`: `limitationScopes[].limitationIndex`가 다른 한계를 가리키던 문제를 고쳤다(Astra H01). 스코프 색인을 만든
  뒤에 `gitignore-selection:` 줄을 끼워 넣고 다시 정렬해, 그 줄보다 뒤에 정렬되는 `route-coverage:`·`route-prefix:` 스코프가 한 칸씩
  밀렸다(범위가 `gitignore-selection:` 문장에 붙었다). 이제 그 줄을 색인을 만들기 전에 넣고, 나중에 한계를 더하는 경로도 문장으로
  색인을 다시 잡는다.
- `--respect-gitignore`: 하위 `.gitignore`의 디렉터리 재포함(`!generated/`)이 무시되던 문제를 고쳤다(Astra M15). 루트가 `generated/`를
  빼고 `pkg/.gitignore`가 `!generated/`로 되살리면 git은 `pkg/generated/x.ts`를 포함하지만 tsograph는 뺐다. 파일 판정에서 부모
  디렉터리를 같은 matcher로 다시 물어, 이미 재포함된 부모가 상위 규칙으로 다시 제외됐기 때문이다. 부모는 내려갈 때 이미 판정했으므로
  이제 파일 자신의 규칙만 본다.
- change-impact: 커밋 캡처가 blob마다 `git cat-file blob` 프로세스를 띄우던 것을 `git cat-file --batch` 한 번으로 바꿨다(Fable M7,
  Opus M4, Devin TSOGRAPH-M1). 크기는 `ls-tree -l`로 먼저 받아 예산을 읽기 전에 판정하고, before·after가 공유하는 blob id는 한 번만
  읽는다. 1,500파일 저장소에서 캡처 준비가 43초(약 3,000회 실행)에서 git 8회 실행으로 줄었다. stdin에는 `ls-tree`·`ls-files`가 돌려준
  16진 id만 쓴다.
- change-impact: sparse checkout이 펼치지 않은 파일(skip-worktree)을 삭제로 보고하던 문제를 고쳤다(Astra H14). `git status`가 깨끗한
  작업 트리에서 `skip/b.ts`가 `status: "deleted"`로 나오고 그 선언이 영향 분석 출발점이 됐다. 이제 `ls-files -t -s`의 `S` 항목은
  인덱스의 blob을 읽고 `omittedFiles`에도 세지 않는다. 작업 트리에서 실제로 지운 파일은 예전처럼 삭제다(이제 `omittedFiles`에는 세지
  않는다).
- change-impact: 임시 디렉터리 조상의 무관한 `node_modules/@types` 하나로 모든 분석이 실패하던 문제를 고쳤다(Fable M8). 컴파일러의
  자동 타입 루트·패키지 탐색이 실체화 위치의 조상(`$TMPDIR/node_modules/…`)까지 올라가는데, 그 경로는 분석 대상과 무관하므로
  거부하지 않고 없는 것으로 답한다. 캡처 안 설정이 밖의 실제 파일을 가리키는 경우(`extends`·`paths`·`typeRoots`)는 예전처럼 거부한다.
- change-impact: 실패 원인을 한 문장으로 뭉치던 것을 고쳤다(Fable L1, Opus L4). `CaptureError`의 고정 문구(리비전·저장소 루트·예산·시간
  상한·실행 파일)를 `change capture failed: …`로 그대로 내고, 예상하지 못한 예외는 입력 실패로 숨기지 않고 내부 오류로 보고한다.
  파일당 4 MiB를 넘는 비소스 파일(자산·바이너리) 하나 때문에 명령 전체가 실패하던 것도 고쳤다: 그런 파일은 `omittedFiles`에 세고
  Git blob id로만 비교해 달라졌으면 `changes`에 `content: "omitted"`로 싣는다. 컴파일러가 읽는 파일이 상한을 넘으면 예전처럼 거부한다.

- routes(server): 타입 주석으로만 아는 `FastifyInstance` 매개변수(fastify-cli가 불러 붙이는 플러그인처럼 붙는 위치를 모르는 인스턴스,
  `pathAnchor: "base"`) 아래에서 `register(plugin, { prefix: '/users' })`의 접두사를 버리던 문제를 고쳤다. 붙는 위치를 모르는 인스턴스를
  "값을 모르는 접두사"로 다뤄 그 아래 플러그인 접두사가 모두 사라졌다: `/users` 플러그인의 `get('/')`·`get('/:id')`·`get('/:id/posts')`가
  `/`·`/{}`·`/{}/posts` base로 나왔고, 접두사 아래 `/`의 `prefixTrailingSlash` 규칙(`/users`와 `/users/`)도 적용되지 않았다. 실제 fastify
  5.12.5·4.29.1에 같은 플러그인을 바깥 접두사 `''`·`/api`로 붙이면 `<바깥>/users`·`<바깥>/users/`·`<바깥>/users/:id`·`<바깥>/users/:id/posts`로
  등록되고 `<바깥>/7`·`<바깥>/orders/7/posts`는 404다. isthmus는 root 호출과 base decl을 세그먼트 경계 suffix로 잇고 리터럴 세그먼트가 없는
  decl은 후보로 쓰지 않으므로, 예전 출력에서 `/{}/posts` base는 없는 경로 `/api/orders/7/posts` 호출의 후보가 됐고 `/api/users/7`·`/api/users`
  호출은 이을 decl이 없었다. 이제 Express·Koa 어댑터처럼 앵커를 접두사 값과 따로 들고 다녀 리터럴 플러그인 접두사를 base 뒤의 꼬리로 잇는다
  (`/users`·`/users/`·`/users/{}`·`/users/{}/posts` base). 값을 모르거나 앞부분만 아는 플러그인 접두사는 예전처럼 알 수 없는 base에 합치되
  그 아래에서 다시 붙인 리터럴 접두사는 이제 남는다(`/inner/z` base). base 아래 `framework-provided-routes:`·`route-coverage:` 제공 경로는
  예전처럼 스코프가 없다. `Fastify()`로 만든 앱(root 앵커)은 이 수정으로 바뀌지 않는다(다음 항목들만 해당한다). 남은 한계: base에 합친
  접두사 아래 경로(`process.env.TENANT` 아래 `/users/:id`)와 리터럴 접두사 아래 경로(`/users` 아래 `/:id`)가 같은 channel(`/users/{}` base)이
  될 수 있어, 실제로는 다른 경로여도 isthmus가 `route-decl-conflict` 경고를 낼 수 있다.
- routes(server): Fastify 4의 플러그인 접두사 이음을 fastify 5 규칙으로 계산하던 문제를 고쳤다. 부모 접두사가 `/`로 끝나고 플러그인 접두사가
  `/` 아닌 글자로 시작하면 fastify 5.12.5(`lib/plugin-override.js`)는 그대로 잇지만(`/v1/` + `bare` → `/v1/bare`) 4.29.1(`lib/pluginOverride.js`)은
  `/`를 더한다(`/v1//bare`). 4에서 tsograph는 실제로 등록되지 않는 `/v1/bare/y`를 정적 사실로 냈다(fastify 4.29.1에 실제로 등록하면
  `/v1/bare/y`는 404이고 `/v1//bare/y`가 받는다). 이제 잠금 파일·범위로 정한 주 버전의 규칙을 쓴다. 최상위 `ignoreDuplicateSlashes`가
  켜져 있으면(fastify 4·5 모두 읽는다) find-my-way가 겹친 `/`를 줄여 두 주 버전 모두 `/v1/bare/y`가 받으므로 예전처럼 정적 사실이다
  (`routerOptions.ignoreDuplicateSlashes`는 fastify 5만 읽는다 — 다음 항목). 주 버전을 모르는데 두 규칙이 다르면 그 이음 아래 라우트를 부모
  접두사까지만 아는 dynamic 사실(`dynamicScope` 접두사 `/v1`)로 낸다 — 이때 문서에는 이미 `route-framework-version-unknown:`("주 버전마다
  다른 경로 문법은 dynamic")이 붙는다. 이때 사실 수도 줄 수 있다: 접두사 아래 `/` 라우트는 `prefix`·`prefix/` 두 decl 대신 dynamic 하나가
  되고, `route-coverage: N route declaration(s) have paths … dynamic`은 경로가 아니라 등록을 센다(`^4.0.0 || ^5.0.0`에 `/aa/` → `bb/` →
  `/cc/` → `dd` 사슬이면 사실 7개가 5개). 타입으로만 아는 `FastifyInstance`(base 앵커) 아래에서는 그런 이음을 앞 항목처럼 알 수 없는 base에
  합친다. 두 규칙이 같은 이음(부모가 `/`로 끝나지 않거나 플러그인 접두사가 `/`로 시작)은 주 버전과 상관없이 예전과 같다.
- routes(server): `Fastify({ routerOptions: { … } })`의 `ignoreDuplicateSlashes`·`ignoreTrailingSlash`·`caseSensitive`를 fastify 주 버전과
  상관없이 읽던 문제를 고쳤다. fastify 4.29.1에는 `routerOptions`가 없어 그 값을 무시하고 최상위 값만 쓴다. 예를 들어
  `routerOptions: { ignoreDuplicateSlashes: true }`인 fastify 4 앱은 실제로 `/v1//bare/y`·`/v1/a//b`를 등록하고 `/v1/bare/y`는 404인데
  tsograph는 `/v1/bare/y`·`/v1/a/b`를 냈고, `routerOptions: { caseSensitive: false, ignoreTrailingSlash: true }`면 실제로는 대소문자를 가리고
  끝 슬래시가 엄격한데(`/users`와 `/users/` 둘 다 등록) `trailingSlash: "optional"`·`caseInsensitive`와 `/users` 하나를 냈다. 이제 옵션마다
  최상위 값과 `routerOptions` 값을 따로 읽어, 4는 최상위 값, 5는 `routerOptions` 값(없으면 최상위 값)을 쓴다. 주 버전을 모르면 두 값이 같을
  때만 그 값을 쓴다. 다르면 `trailingSlash`는 생략하고(모름), `caseInsensitive`는 증명했을 때만 싣는 표식이라 싣지 않으며(대소문자를
  구분하는 것으로 읽힌다 — 대소문자만 다른 호출은 isthmus에서 오류가 아니라 `route-case-mismatch` 경고다), 겹친 `/`는 줄이지 않는 것으로
  컴파일하고 갈리는 접두사 이음은 dynamic이다. 최상위 옵션만 쓰는 앱과 fastify 5 앱은 바뀌지 않는다.
- routes(server): 프로젝트 코드가 플러그인 바인딩에 `Symbol.for('skip-override')`를 직접 쓴 Fastify 플러그인의 `prefix`를 붙이던 문제를
  고쳤다. fastify 4.29.1·5.12.8은 `fn[Symbol.for('skip-override')]`가 참이면 새 인스턴스를 만들지 않아 `prefix`를 무시한다(실행으로 확인:
  `manual[Symbol.for('skip-override')] = true; app.register(manual, { prefix: '/p2' })`는 `/manual`). tsograph는 `fastify-plugin` 호출만 알아봐
  `/p2/manual`을 냈다(타입으로만 아는 `FastifyInstance` 아래에서는 앞 항목의 수정 뒤 `/p2/manual` base). 이제 프로젝트 파일에서 그 심볼을
  바꿀 수 있는 자리를 한 번 모아 바인딩(변수·함수·객체 속성·네임스페이스 속성)마다 판정한다.
  - 건너뜀(접두사 무시): 바인딩에 참 리터럴을 모듈 최상위에서 조건 없이 쓴다(그 심볼을 담은 `const` 키, CommonJS `module.exports[…]`,
    다른 이름으로 가져온 바인딩, `plugins.users`·`P.users` 같은 속성 포함). 바인딩을 `fastify-plugin` 한 인자 호출에 넘긴다.
  - 건너뛰는지 모름(접두사를 모르는 값으로 본다: root는 부모 접두사까지만 아는 dynamic 사실, base는 알 수 없는 base에 합친 꼬리): 그 바인딩에
    함수 안·조건 아래에서 쓰거나 값·키를 모르게 쓴다(`= 0`, `delete` 포함). 바인딩이 `register()` 첫 인자·호출 대상·점 접근·비교·
    `&&`·쉼표의 왼쪽·바인딩에 대입하는 왼쪽·`console.*` 인자·태그 없는 템플릿 보간(`` `${users}` ``)·`const` 별칭·대상이 정적으로 하나인
    프로젝트 함수의 매개변수 밖으로 흘러간다(객체·배열·다른 변수·반환값·패키지 함수 인자·태그 붙은 템플릿의 보간(`` tag`${users}` ``) — 패키지
    함수는 `fastify-plugin`처럼 받은 함수에 심볼을 쓸 수 있다). 매개변수를
    따라가는 호출은 식별자로 부르고 그 바인딩이 본문 있는 함수 선언 하나이거나 함수 식·화살표 함수를 초기값으로 둔 `const`이며 프로젝트
    어디서도 다시 대입하지 않을 때뿐이다(그 매개변수의 사용을 따라 본다). 메서드 호출(`helper.prepare(users)` — 재정의할 수 있다), `let`·
    다시 대입한 함수(`prepare = …`, 구조 분해 대입 포함)에 넘기면 실제로 부를 함수를 모른다. 서로 부르는 도우미처럼 따라가는 관계가
    순환하면 순환 전체의 근거를 합친다. 값의 출처를 따라가지 않는 대상(매개변수·반복 변수·구조 분해·원소 접근·호출 결과)에 skip-override
    키를 쓴 곳이 프로젝트에 있다(모든 플러그인). 모듈 객체(네임스페이스 import, `require()`·`import()` 결과와 `import().then` 콜백,
    `module.exports`·`exports`, TS 네임스페이스, 별칭을 따라가 모듈로 풀리는 이름 — `import { P } from './reexp'`, `All.R`)가 호출 인자·
    컨테이너·다른 변수·대입(`exports.P = require('./users')` 포함)으로 흘러가거나 원소 접근으로 읽히면, 그 모듈이 내보낸 값의 플러그인을
    모른다. 내보낸 값은 별칭을 선언까지 따라가고 `export *`·`export { a } from`·다시 내보낸 네임스페이스를 펼친다. 따라간 `const` 별칭이나
    매개변수가 그렇게 닿아도(`export const handle = users`) 그 근거가 플러그인의 것이다.
  - 근거를 모으는 파일: 등록 호출·플러그인 함수·등록 인자에서 따라간 바인딩의 선언이 있는 파일(테스트 디렉터리 이름이어도 서버가 불러 쓰는
    코드다), 해석 대상 파일, 해석 대상 파일이 (거쳐서라도) 문자열 지정자의 import·`require()`·`import()`로 불러오는 파일. 그래서 기본
    실행에서는 운영 코드가 불러오지 않는 테스트 소스를 보지 않는다. 운영 코드가 부수 효과로 불러오는 테스트 경로 파일(`import
    './setup/test/mark.ts'`)과 `--include-tests`의 테스트 소스의 근거는 테스트 소스에 있지 않은 등록을 많아야 모르는 값으로 만든다(테스트
    파일의 `fp(users)`는 운영 등록을 건너뜀으로 단정하지 않는다).
  - 비용: 사용 자리를 이름마다 한 번 묶고 바인딩마다 한 번 분류한다. 순환은 Tarjan 강연결 요소로 재귀 없이 한 번에 묶어, 등록 수·도우미
    순환·사슬 길이와 상관없이 살펴본 사용 수에 선형이다(검사: 같은 이름 플러그인 n개는 16n, 서로 모두 부르는 도우미 k개는 2k(k-1)+2,
    도우미 6,000개 사슬은 호출 스택을 쓰지 않는다). 흘러간 모듈 객체는 그 모듈에서 닿는 내보낸 값마다 근거를 하나 더 둔다(같은 모듈
    객체를 흘려보내는 파일이 많아도 판정에 늘 세는 파일은 하나로 줄인다).
  - 정밀도 비용: 객체·배열·다른 변수·패키지 함수·메서드·다시 대입하는 함수로 흘러간 바인딩은 실제로 건너뛰지 않아도 dynamic이 된다
    (`export const registry = { users }`, `[c]`). 모듈 객체가 흘러가면 그 모듈(다시 내보낸 모듈 포함)이 내보낸 플러그인이 모두 dynamic이다
    (값을 한 겹만 보는 함수에 넘겨 다시 내보낸 네임스페이스 안은 건드리지 않아도 그렇다). TS 파일의 `const { a } = require('./x')`는
    TypeScript가 이름을 내보내기에 잇지 않아 흘러간 것으로 보므로 x의 플러그인이 모두 dynamic이다(JS 파일은 이름마다 별칭으로 잇는다).
    `exports.P = require('./x')`·`module.exports = require('./x')`처럼 모듈 객체를 내보내는 대입도 받는 쪽에서 모듈 객체인지 잇지 못해
    그 자체로 흘러간 것으로 보므로, 아무도 넘기지 않아도 x의 플러그인이 모두 dynamic이다. 같은 이유로 TS 파일의 `exports.a = users`·
    `module.exports = users`도 흘러간 것으로 본다(JS 파일에서는 TypeScript가 그 바인딩의 별칭인 내보내기로 묶는다).
    그런 플러그인의 라우트는 등록마다 부모 접두사까지만 아는 dynamic 사실이 되어 사실 수가 줄 수 있다(라우트 여럿·빈 값 변형이
    dynamic 하나로, 같은 위치면 하나로 합쳐진다). 줄어든 등록은 `route-coverage: N route declaration(s) have paths … dynamic`에 센다.
    `--include-tests`에서 테스트 소스가 바인딩을 패키지 함수에 넘기면 운영 등록도 dynamic이 된다(프로젝트의 테스트 도우미 함수에 넘기는
    것은 매개변수를 따라가 바뀌지 않는다).
  - 남은 한계: 문자열 리터럴이 아닌 `require(x)`·`import(x)`는 따라가지 않는다. 그 결과가 흘러가는 것도, 그것으로만 불러오는 테스트 경로
    파일의 쓰기도(기본 실행) 보지 않는다(해석기도 그 모듈의 등록을 따라가지 않지만, 같은 플러그인을 정적으로 불러와 등록하면 놓친다).
    문법에 드러나지 않는 호출(`users instanceof C`의 `Symbol.hasInstance`, `==`·템플릿이 부르는 변환 메서드, getter·Proxy)로 플러그인이 넘어가는
    것은 비교·판정 자리로 보아 무해로 센다(그 메서드가 `this`에 키를 쓰면 이름으로 잇지 못한 쓰기라 모든 플러그인이 모름이 된다).
- routes(server): `fastify-plugin`으로 감싸면서 `encapsulate: true`를 준 Fastify 플러그인의 `prefix`를 버리던 문제를 고쳤다.
  `fastify-plugin` 4.3.0 이상은 `fn[Symbol.for('skip-override')] = options.encapsulate !== true`라 그 옵션을 주면 캡슐화를 건너뛰지 않아
  접두사가 붙는다(실행으로 확인: fastify 4.29.1 + fastify-plugin 4.3.0·4.5.1, fastify 5.12.8 + 5.1.0·6.0.1에서
  `app.register(fp(enc, { encapsulate: true }), { prefix: '/encap' })`는 `/encap/enc`). tsograph는 감싼 플러그인을 모두 건너뜀으로 보아
  실제로 없는 `/enc`를 정적 사실로 냈다. 그 전 배포본(소스 확인: 1.6.1·2.3.4·3.0.1·4.0.0~4.2.1)은 옵션과 상관없이 참을 쓴다(fastify 4.29.1 +
  3.0.1·4.2.1 실행: `/enc`).
  - 배포본: 프로젝트 어디서든 설치될 수 있는 버전이 모두 [4.3.0, 7.0.0)이면 옵션을 읽고, 모두 4.3.0 미만이면 읽지 않는다고 본다. 후보는 잠금
    파일 어디에든 있는 설치 버전(npm 중첩 `node_modules/fastify-plugin`·v1 중첩 `dependencies`, pnpm의 모든 importer, yarn·bun의 모든 항목 —
    없으면 루트 선언 범위)과 루트 밖 모든 `package.json`의 선언 범위(정확한 버전·`^`·`~`)다. workspace 패키지가 루트와 다른 버전을 고정하면
    (루트 `^4.5.1`, `packages/api` `4.2.1`) 그 패키지 파일은 4.2.1로 풀린다(실행 확인: `/enc`). 정하지 못하면(선언 없음, `^4.0.0`, `4.x`, 7 이상,
    프리릴리스, 후보가 섞임, 루트 밖 `package.json`을 찾는 걷기가 상한·읽지 못한 디렉터리·symlink·금지 문자 이름을 만나거나 그 파일을 읽지
    못함) 모른다. 루트 밖 `package.json`은 `encapsulate: true` 리터럴을 처음 만날 때 한 번 찾는다(소스 걷기와 같은 규칙으로 `node_modules`·
    `dist`·점 디렉터리는 건너뛴다).
  - 옵션은 호출에 직접 쓴 리터럴만 읽는다. 없음·문자열 리터럴·템플릿, `encapsulate`가 없거나 `true`가 아닌 리터럴(`false`·숫자·문자열·
    `null`)이면 예전처럼 건너뛴다. 마지막 `encapsulate`가 `true` 키워드이고 옵션을 읽는 배포본이면 감싸기가 거짓을 쓰므로, 다른 자리가 그
    함수에 skip-override를 쓴 근거(기존 census)가 없을 때만 접두사를 붙이고, 옵션을 읽지 않는 배포본이면 건너뛴다. 그 밖(배포본을 모름,
    변수에 담은 옵션 객체 — 호출 전에 속성을 바꿀 수 있다 —, `encapsulate` 뒤의 전개, 계산된 키, 접근자, `__proto__`, `!0`처럼 리터럴이
    아닌 값, 다른 자리의 참 쓰기)은 건너뛰는지 모르는 것으로 보아 접두사를 모르는 값으로 본다(root는 부모 접두사까지만 아는 dynamic,
    base는 알 수 없는 base에 합친다).
  - census: 바인딩을 첫 인자로 넘긴 `fp(plugin, { encapsulate: true })`(모듈 최상위·조건 없음, 옵션을 읽는 배포본)를 거짓을 쓰는 근거로
    센다(예전에는 두 인자 호출을 모두 모름으로 봤다). 쓰지 않은 심볼은 거짓으로 읽히므로 거짓을 쓰는 근거만 있으면 건너뛰지 않고,
    참을 쓰는 근거와 함께 있으면(같은 파일이든 다른 파일이든) 마지막 쓰기를 몰라 모른다. 그 밖의 두 인자 `fastify-plugin` 호출은 예전처럼
    모름이다.
  - 바뀐 출력: 감싼 플러그인이나 `fp(plugin, { encapsulate: true })`에 넘긴 바인딩을 비어 있지 않은 `prefix`로 등록한 경우만 바뀐다. 정적
    사실이 실제 등록 경로가 되거나(`/enc` → `/encap/enc`, 직접 등록한 바인딩은 dynamic → `/encap/enc`), 정하지 못하면 부모 접두사까지만 아는 dynamic이 된다(`route-coverage: N route declaration(s) have paths … dynamic`에 센다). dynamic이 된
    사실 중에는 예전 값이 실제와 같았던 것도 있다(배포본을 모르는데 실제로는 4.3.0 미만, `encapsulate` 뒤의 전개가 `false`를 줌) — 증명하지
    못한 사실이었다. 남은 한계: CommonJS `require('./p')`로 불러 바로 등록한 감싸기 결과는 원래처럼 풀지 못해 `route-coverage:`로 센다.
- routes(server): 라우터를 인자로 넘기지만 tsograph가 걷지 않는 프로젝트 쪽 함수 호출을 `route-coverage:`로 센다. 해석기는 본문에 라우터
  문법(프레임워크 멤버 호출·생성 식)이 있는 함수만 따라 들어가서, 앱을 받아 다른 도우미에 넘기기만 하는 함수(`mountUsers(app, users)` →
  `inner(app, plugin)` → `app.register(plugin, …)`, Express `require('./routes')(app)` 집계 모듈)나 풀지 못한 대상(매개변수로 받은 함수,
  `import x = require()` 객체의 메서드, 계산된 대상) 아래의 등록이 사실도 한계도 없이 빠졌다(fastify 4.29.1·5.12.8 실행: `/users/:id`). 이제
  그런 호출 자리 수(여러 프레임에서 만나도 한 번)를 `route-coverage: N call(s) pass a router to a project function that has no route
  registration syntax of its own or that tsograph could not resolve; tsograph does not walk such functions, so routes registered by the
  functions they call may be missing`로 낸다. 인자 자체가 라우터로 풀리거나 `||`·`??`·`&&`·쉼표의 피연산자, `?:`의 갈래, 배열 원소, 객체
  리터럴 속성 값(축약·전개 포함)이 그럴 때다. 패키지 함수(`cors(app)`)·lib 함수(`console.log(app)`)에 넘긴 것과 수신자를 풀지 못한 라우터
  API 호출(`unknownApp.use(router.routes())`)은 세지 않는다. 사실은 바뀌지 않는다: 그런 함수를 따라 걷는 방식은 독립 리뷰에서 실제로 등록되지
  않는 경로를 사실로 냈다(걷기가 조건부 `return` 뒤·`?:`로 고른 수신자·제너레이터 본문을 무조건 실행으로 본다, 실행 확인) — 그래서 세기만
  한다. 실제 프로젝트 29개 루트 중 koajs/examples 하나에 이 줄이 생긴다(vhost 예제의 `composer(require('./apps/koa'))`).
  - 남은 한계: 인자로 넘기지 않고 클로저로 잡은 라우터(`function setup() { registerRoutes(app) } setup()`)는 세지 않는다. 라우터 문법이 있는
    함수를 따라갈 때의 기존 거짓 사실은 그대로다(main과 같다): 조건부 `return` 뒤의 등록, 제너레이터 본문, `?:`로 고른 수신자의 두 갈래, 다시
    대입한 `let` 함수·CommonJS 내보내기.
- graph·reach·impact: `type` 없이 다시 내보낸 interface·type alias·값 없는 namespace·JSDoc `@typedef`
  (`export { Config } from './types'`)의 export 노드를 `unresolved-export-aliases:`(대상을 해석하지 못함)로 세던 문제를 고쳤다. 이런
  이름은 타입만 가리켜 런타임 선언이 없으므로(TypeScript는 이 재내보내기를 emit에서 지운다) 이을 대상이 처음부터 없다. 이제 checker가
  별칭을 끝까지 따라간 대상에 값 의미가 없으면 `type-only-export-aliases: N export node(s) re-export names that resolve only to types
  (interfaces, type aliases, or namespaces without values), which have no runtime declaration; they have no alias edge`로 따로 센다.
  노드·간선·`graphRevision`은 바뀌지 않고 limitation만 나뉜다. 값과 합쳐진 이름(같은 이름의 interface와 `const`), enum·const enum,
  값 있는 namespace, 찾지 못한 이름·모듈은 예전처럼 `unresolved-export-aliases:`다. rxjs 7.8.1 소스 패키지에서는
  `unresolved-export-aliases: 31`이 `unresolved-export-aliases: 1`(enum `NotificationKind`) + `type-only-export-aliases: 30`이 됐다.
- graph·reach·impact·routes(server·client)·navigation: `graph-config: declaration-outputs:`(routes server `route-coverage:`, client
  `route-call-coverage:`, navigation `navigation-project-coverage:`도 같은 문장)가 스캔한 소스의 import와 빌드 산출물 선언끼리의 import를 구별하지
  않아, import 수 대부분이 아무것도 뽑지 않는 파일의 것이어도 그렇게 말하지 않고 `files:` 표본(경로 순 10개)이 산출물끼리의 import 대상으로
  차서 스캔한 소스가 실제로 import한 산출물이 빠지던 문제를 고쳤다. 전체 import 수와 스캔 불완전 판정은 그대로 두고, 스캔이 소스로 분석하지
  않는 파일(산출물 선언, 스캔하지 않은 빌드 출력 JavaScript)이 한 import가 있으면 `; N of them are made by files that are not analyzed as sources
  either (for example build output importing build output), so no <결과> are taken from those files`를 붙인다. `<결과>`는 문서마다 다르다:
  graph `calls`, routes server `route registrations`, client `requests`, navigation `screen registrations`. `files:`는 스캔한 소스가 import한
  산출물을 먼저 고른 뒤 경로 순으로 싣는다. yaml 2.9.1 패키지에서는 155개 중 154개가 그런 import이고, 표본에 `util.js`가 실제로 import하는
  `dist/util.d.ts`가 들어간다. 모든 import가 스캔한 소스에서 나오면 출력은 예전과 같다.
- graph·routes(server·client)·navigation·schema·Next 진입 범위: 여러 소유 설정의 공백을 한 문맥 상태로 합칠 때 문장이 문맥의 대표 설정
  이름을 써서 다음과 같은 거짓·모호한 문장이 나던 문제를 고쳤다. 루트 설정이 없는 모노레포에서 중첩 설정 하나를 읽지 못하면 `graph-config:
  undefined could not be parsed; …`·`route-coverage: undefined could not be parsed; …`가 나왔다. 루트 `tsconfig.json`을 잘 읽었어도 중첩
  `jsconfig.json`이나 같은 이름의 `sub/tsconfig.json`을 읽지 못하면 `tsconfig.json could not be parsed; default compiler options were used,
  …`가 나와 루트 설정 탓처럼 읽혔고, 소스가 `sub/`에만 있으면 `sub/tsconfig.json`은 어디에도 이름이 나오지 않았다. 설정 루트 공백도 `… files
  entr(ies) of undefined point outside the scanned root …`이거나, 루트와 중첩 설정이 모두 `tsconfig.json`이면 중첩 설정의 공백을 `… of
  tsconfig.json …`으로 말했다. 이제 읽지 못한 설정을 문맥이 아니라 소유권 계획의 **주 설정**(루트 설정, `--tsconfig`로 고른 설정) 기준으로
  나눈다. 주 설정을 읽지 못했을 때만 예전 문장 `<이름> could not be parsed; default compiler options were used, so path aliases may not resolve`를
  내고(주 설정이 스캔 루트 밖이면 경로로 적는다), 다른 소유 설정을 하나라도 읽지 못하면 그 설정 전부를 `config-unreadable: N compiler config(s)
  read for <결과> could not be parsed, so path aliases and imports in the sources they own may not resolve; files: [<스캔 루트 기준 경로>];
  omitted: M` 한 줄로 알린다(주 설정은 자기 문장이 있으므로 목록에 다시 적지 않는다. 그 소스는 소유권 충돌로 import를 미해결로
  남기거나 기본 옵션을 쓰므로 어느 쪽인지 단정하지 않는다). 그래서 읽지 못한 설정은 모두 어딘가에 이름이 나오고, 잘 읽은 설정을 읽지
  못했다고 하는 문장은 없다. `<결과>`는 그 계획이 무엇을 분석하려고 설정을 읽었는지다: graph `calls`, routes server `route registrations`, client
  `requests`, navigation `screen registrations`, Next 진입 범위 `Next convention discovery`. Next 진입 범위 계획은 route 파일과 루트 설정의
  `include`만 보므로 Node routes 계획보다 적은 설정을 읽을 수 있고, 그래서 한 routes server 문서에 범위가 다른 두 목록(`read for Next convention
  discovery`, `read for route registrations`)이 수가 달라도 함께 나올 수 있다. 두 문장 모두 계획 기준이라 문맥이 나뉘어도 같은 문장이고, graph는
  접두사(`graph-config:`, Next 진입 범위의 `route-coverage:` …)와 상관없이 문맥 표시 없이 하나로 합친다(주 설정 경로에 공백이 있어도 문장
  꼬리로 맞춘다). 같은 설정 파일을 symlink 디렉터리나 대소문자만 다른 경로로 여러 번 읽어 실패하면 한 번만 세고, 실패한 경로 중 경로 순으로
  첫 경로를 적는다. 다른 경로로는 잘 읽힌 파일(상대 `extends`는 링크 경로 기준으로 풀린다)을 실제 경로로 적어 실패했다고 말하지 않는다.
  `--workspace`로 경계를 넓히면 목록에 프로젝트 밖 workspace 설정도 들어가지만 목록은 프로젝트가 아니라 읽은 범위를 말한다. 밖 include·건너뛴 디렉터리의 루트·열거 상한 문장은 스캔 루트의 대표 설정이 낸 것이면 예전처럼 설정 파일 이름을, 아니면 그 공백을 낸
  설정의 스캔 루트 기준 경로(`packages/a/tsconfig.json`, `--workspace`면 `app/tsconfig.json`)를 쓴다. 루트 `tsconfig.json`과 중첩
  `jsconfig.json`이 있을 때 중첩 설정의 건너뛴 `files` 항목을 `persistence-config: … of tsconfig.json …`으로 말하던 것도 `of a/jsconfig.json`이
  된다. 스캔 불완전 판정과 계수는 그대로다. 설치하지 않은 `@tsconfig/node20`·`@docusaurus/tsconfig`를 extends하는 typeorm 저장소(얕은 clone,
  읽지 못한 설정 3개)에서는 `undefined could not be parsed`와 문맥별 `tsconfig.json could not be parsed` 문장이 모두 사라지고 `graph-config:
  config-unreadable: 3 compiler config(s) read for calls could not be parsed, …; files: ["docs/tsconfig.json",
  "packages/legacy-naming-strategies/tsconfig.json","packages/typeorm/tsconfig.json"]; omitted: 0` 한 줄이 생긴다(`route-call-coverage:`는
  `read for requests`로 같은 목록). 노드·간선·통계는 같다.
- graph·reach·impact: `package.json`에 공개 진입점 필드(`main`·`module`·`exports`·`bin`·`types`·`typings`·`browser`)가 하나도
  없지만 게시할 수 있는 패키지(문자열 `name`이 있고 `"private": true`가 아님)를 닫힌 프로그램으로 보고 bound 간선을 내던 문제를
  고쳤다. `exports`가 없는 패키지는 소비자가 `import { run } from 'lib/src/main.js'`처럼 아무 파일이나 경로로 가져다 쓰고, `main`이
  없으면 패키지 이름 자체가 기본 index 파일(`index.js` 등)로 해석된다(express 4.21.2, `@nestjs/core`·`@nestjs/common` 10.4.15가 이렇게
  게시된다). 그래서 진입점 필드를 적은 패키지와 똑같이 스캔 밖 소비자가 내보낸 함수를 자기 콜백으로 부를 수 있다. 이제 루트는
  `bound-dispatch: package.json has a string name without "private": true and no exports field, which lets any file be imported by
  path, so …`, 중첩 workspace 패키지는 `bound-dispatch: nested package.json file(s) have a string name without "private": true and no
  entry fields, which lets any of their files be imported by path: […]; …`로 알리고 루트는 프로그램 전체를, 중첩 패키지는 자기 파일의
  내보낸 함수·클래스를 연다. **bound 간선을 줄이는 변경**이다: ESM `src/main.js`의 `export function run(callback) { return callback(); }`를
  프로젝트 안에서 `run(helper)`로만 부르면 예전에는 `run → helper` bound 간선을 냈지만, 소비자가 깊은 경로로 불러 다른 콜백을 넘기면
  그 간선은 거짓이다. 줄어든 호출은 `unresolved-calls:`의 원인별 계수(예: `parameter`)에 들어간다. 이름만 있고 `private`·진입점 필드가
  없는 앱도 같은 이유로 열린다(그런 공개 앱·템플릿 10개 — umami, jellyfin-web, uptime-kuma, prisma-examples 5개, hono vercel 템플릿,
  medusa starter — 에서는 bound 간선이 하나도 줄지 않았다). 게시하지 않을 앱은 `"private": true`를 적으면 예전처럼 닫힌다.
  `"private": true`이거나 문자열 `name`이 없는 manifest, `{"type":"module"}` 같은 형식 표식 manifest는 예전처럼 닫힌 쪽이다.
  private는 예전처럼 boolean `true`만 본다: npm 10은 truthy `private`를 모두 게시하지 않지만 Yarn 4는 boolean만 읽어
  `"private": "true"`를 게시하므로 다른 값은 열린 쪽에 두고, 문장은 "private가 아니다"라고 단정하지 않는다. 루트가 진입점 필드와
  `"private": true`를 함께 가지면 여는 기존 동작과 중첩 workspace 패키지 규칙(진입점 필드가 있고 `"private": true`가 아니면 연다)은
  그대로다.
- graph·reach·impact: workspace 패키지가 `exports.types`로 프로젝트 안 빌드 산출물(`dist/index.d.ts`)을 가리키면
  앱의 호출이 외부로 조용히 사라지던 문제를 고쳤다. declaration map, 산출물을 낸 설정의 `declarationDir`/`outDir`↔`rootDir`,
  손으로 쓴 선언 옆 JavaScript 구현으로 스캔한 소스 하나를 증명할 때만 그 소스로 잇고, 근거가 없으면
  `graph-config: declaration-outputs:`로 import 수와 산출물 경로를 알리며 프로그램을 열린 쪽(`incomplete-scan`)으로 본다.
  `rootDir`·`declarationDir`·source map 같은 emit 전용 옵션은 더 이상 type-checking 문맥을 나누지 않는다.
- graph·reach·impact·Node routes: 선언 산출물의 `declarationDir`/`outDir`↔`rootDir` 역매핑이 선언 파일을 그 설정이 냈다고 가정해, 번들러가
  같은 `outDir`을 배치가 다른 `.d.ts`로 덮어쓰고 같은 상대 경로에 다른 소스가 있으면 한계 없이 잘못된 `direct` 간선을 내던 문제를
  고쳤다. 이 경로로 잇기 전에 선언이 내보내는 이름(값·타입, `default`, `export =`, `export *`가 끌어오는 이름)이 모두 그 TypeScript
  소스의 export에도 있는지 TypeScript 파서로 대조하고, 빠진 이름이 있거나 선언 파일 자체를 읽지 못하면(읽기·구문 깊이 실패) 잇지
  않는다. 이름이 맞지 않은 선언은 옆의 같은 이름 `.js`(그 산출물 루트의 빌드 출력)로도
  돌리지 않는다. **간선을 줄이는 변경**이지만 이 대조가 잇지 않은 연결은 모두 기존 `graph-config: declaration-outputs:` import 수에
  들어가고(`N of them reach a source through declarationDir/outDir and rootDir that does not export every name …`) 프로그램을 열린
  쪽(`incomplete-scan`)으로 본다. `export *`는 프로젝트 안 대상만 표 하나당 1,024개 파일까지 따라간다. 따라가지 않는 대상(읽지 않는
  `node_modules`·프로젝트 밖 대상, 해석·읽기에 실패한 대상, JavaScript 대상, 예산 밖 대상)은 소스의 같은 상대 위치에 같은 지정자가 있으면
  맞고(tsc는 지정자를 쓴 그대로 옮기고 손으로 쓴 `src/*.d.ts`를 `outDir`로 복사하지 않는다), 외부 대상은 소스가 같은 파일을 다시 내보내도
  맞으며, 절대 지정자는 쓴 그대로 비교한다. 소스 쪽에 이름을 읽지 못한 경로 `export *`(해석하지 못한 상대·절대 지정자, 해석했지만 읽지
  못한 프로젝트 안 대상, JavaScript 대상, 예산 밖 대상; 예: 체크아웃에 없는 생성 소스, 4 MiB를 넘는 생성 소스와 그보다 작은 선언)가 있으면
  위치만 비교하고 선언의 이름은 대조하지 않는다. 해석하지 못한 bare 지정자는 선언 쪽도 똑같이 해석하지 못하므로 이름 대조를 끄지 않는다. 소스 폐쇄에 JavaScript 모듈이 있으면(CommonJS 소스, `export *`로 다시
  내보낸 JavaScript) tsc가 이름을 checker로 정하므로 대조하지 않고 예전처럼 잇는다. declaration map과 손으로 쓴 선언 옆 JavaScript 구현
  근거도 이름을 대조하지 않는다(emit 기록과 TypeScript 자신의 짝짓기라서다). 남은 통과 사례: 같은 이름을 모두 내보내는 다른 소스,
  export 이름이 없는 선언(`export {}`, `declare global`만 있음), 같은 이름의 값이 있는 타입 전용 이름(종류를 구별하지 않는다), JavaScript
  소스나 이름을 읽지 못한 경로 `export *`가 있는 소스를 덮어쓴 선언. 이름이 맞지 않은 선언을 import하는 설정은 문맥 공유 검사에서 프로젝트 밖 선언을 읽는 것으로 보여 따로 type-checking
  문맥을 받을 수 있고, 그 경계를 넘는 import는 `config-context-boundary:`로 센다.
- graph·reach·impact: 공개 패키지 판정이 루트 `package.json`만 봐서, 루트가 private인 모노레포의 게시 가능한
  하위 패키지가 내보낸 흐름을 bound로 닫던 문제를 고쳤다. 파일마다 루트 아래 가장 가까운 `package.json`이 공개 진입점을
  선언하고 `"private": true`가 아니거나 읽을 수 없으면 그 파일의 내보낸 함수·클래스를 열고 속성 쓰기는 프로그램 전체에서
  열린 쪽으로 본다(`bound-dispatch: nested package.json file(s) …`).
- graph·reach·impact: 가장 가까운 compiler 설정이 128개를 넘는 모노레포에서 예산을 넘는 순간 모든 소스의 import를 막아
  그래프 간선이 0개가 되던 문제를 고쳤다. 예산 밖 설정이 소유한 소스만 보류하고, 원인을 소유권 충돌(`config-conflict:`)이
  아니라 `graph-config: config-budget:`으로 알린다.
- graph·reach·impact: solution형 루트의 `references`가 128개 예산을 넘어 소유권 계획이 불완전할 때, 그 때문에만 import를
  보류한 소스를 소유권 충돌(`config-conflict:`)로 세던 문제를 고쳤다. 이제 `config-ownership:` 한계에
  `; N source(s) were left unresolved`로 센다. 옵션이 실제로 다른 소유 설정이나 모호한 reference 소유자는 예전처럼 `config-conflict:`다.
- README: `impact` 대량 실행 예시가 공백이 든 심볼 id를 쪼개던 문제를 고쳤다(`jq -j … "\u0000"` + `xargs -0 -r`).
- graph·reach·impact: native Map·constructor carrier가 기대는 mutation guard가 `with` 문(스크립트 JS), `vm`·`node:vm`
  import·require와 그 `runInThisContext`·`Script`, `data:`·`http(s):`·`blob:` 정적·동적 import, 문자열 타입 `setTimeout`·
  `setInterval` handler로 `Map.prototype`을 바꾸는 코드를 보지 못해 bound 간선이 남던 문제를 고쳤다. 이 자리가 있으면
  증명을 닫아 candidate로 남긴다. timer는 `any`·`unknown` handler, 별칭(`const later = setTimeout`)·값 전달, 문자열 키
  (`g["setTimeout"]`)로 불러도 닫고, 프로젝트가 구현한 같은 이름의 메서드(`cache.setTimeout(key, ms)`)와 타입 전용 `vm`
  import(`import { type Context } from "node:vm"`)는 열지 않는다. README에 clean-view 증명이 발동하는 조건과 부수효과 import
  가정을 적었다.

### Changed

- 공유 적합성 벡터를 isthmus `c76e105c77d4abb4a0036f37cf899b0a7e0fb162`로 다시 반입했다(`http-dispatch.json`의 끝 슬래시 strict
  catch-all 접두사 validate 사례). registration-order 문서의 생산자 검증기가 strict 접두사 `/a/`를 원본 `/a/{**}`와 묶지 못해
  isthmus 0.14.0이 받는 순서를 버릴 수 있었으므로 isthmus `catchAllOriginalTemplates`와 같은 규칙으로 맞췄다.

- 테스트: change 캡처가 필요한 테스트는 로컬 Git이 2.45 미만이면 이유를 남기고 건너뛴다(CI에서는 건너뛰지 않고 실패한다).
  README 요구 사항에 `change-impact`의 Git 2.45+ 요구를 적었다.
- CI: Node 24·26에서도 `npm run verify`를 돌리고, `npm pack` tarball을 격리 prefix에 설치해 같은 CLI 계약을 검사한다
  (`TSOGRAPH_CLI`로 검사할 진입점을 바꿀 수 있다). 게시본 검증(provenance·발행 workflow)은 아니다.

- graph·routes·navigation·schema: 내장 TypeScript 5.9.3이 모르는 compiler 옵션이나 값(`target: "es2025"` 등)이 하나라도
  있으면 설정 전체를 기본값으로 바꿔 `paths`·`include`가 사라지고 "could not be parsed"로 알리던 동작을 바꿨다. 그 옵션만
  버리고(새 `target`·`lib` 값은 ESNext로, 새 `module`·`moduleResolution` 값은 짝이 Node 모드면 NodeNext, 아니면 ESNext·bundler로
  근사) 나머지를 쓰며, `compiler-options:`로 버린 알려진 옵션 이름·모르는 옵션 수와 내장 TypeScript 버전을 알린다. 버린 값이
  module 해석에 영향을 주면(`module`·`moduleResolution`·`baseUrl`·`paths`·`customConditions` 등) 스캔을 불완전으로 본다 — 예전처럼
  닫힌 프로그램으로 bound를 증명하지 않는다. 사용자가 적은 모르는 옵션 이름은 싣지 않는다. `--tsconfig`로 고른 설정도 같은 규칙을 따른다.
  JSON 구문 오류·읽지 못한 `extends`·`include` 형식 오류는 예전처럼 설정을 읽지 못한 것으로 본다.

## [0.11.0] - 2026-11-03

- Refresh shared conformance vectors from isthmus `1d6683ab2cd4f7804370c85d4869501042bc3dec`; execute SQL relation cases directly from the hashed source vector. Document published versus candidate versions and feature-specific consumer requirements.

- 정적 PnP host: Windows slash·상대·dot 경로 정규화를 실제 overlay 사상과 구분한다. 표기 차이로 도구 SDK lib를 거부하거나 예약 `.tsograph-pnp` 실제 파일을 채택하지 않으며 유효한 metadata의 CLI 회귀 실패에는 알려진 issue code만 남긴다.
- 예약 `.tsograph-pnp` 이름의 ZIP·virtual 경로도 물리화 전에 차단한다. 네 가지 host 메서드가 미매핑 실제 파일을 공개하지 않으며 metadata로 실제 등록한 메모리 alias와 합성 directory는 유지한다.

### Breaking

- graph·reach·impact·routes client: realpath가 `--project` 밖인 `--tsconfig`(`../shared/tsconfig.json`, 밖의
  절대 경로, 밖을 가리키는 symlink)는 그래프·compiler Program을 만들기 전에 사용 오류(64)로 끝난다. 예전에는
  검사 없이 그 설정을 그대로 썼다. 밖의 공용 설정은 프로젝트 안 설정의 `extends`로 쓴다(안 설정이 밖 설정을
  `extends`하는 것은 그대로 된다). 상대 경로는 지금처럼 `--project` 기준이고, 절대 경로는 realpath가 안이면 받는다.

### Added

- 큰 저장 NDJSON의 reach/impact:128MiB text 경로와 별도로1GiB 실제 입력·8MiB header·256KiB record·512MiB 보관 가중치 안의 chunk 경로를 추가했다. 기존 node/edge/schema/깊이/UTF8/중복·정렬·참조·hash 방어와 부분 limitation을 유지하고 실제 EOF 뒤에만 순회한다. Node reader는 안전한 regular-file handle과 신원을 확인하며 지원하지 않는 파일 시스템은 명시적으로 실패한다. 큰 그룹의 의미 분석 범위를 확장한 변경은 아니다.

- 정적 PnP: `.pnp.data.json` 또는 상수 `RAW_RUNTIME_STATE` literal을 실행 없이 읽고, Yarn ZIP/virtual peer location을 compiler host에 연결한다. TypeScript의 exports/import·require 조건과 명시 local typeRoots를 유지하며 잘못된 archive·locator 대체·경계 밖 읽기를 거부한다. 실제 Yarn4.18.1 생성물과 정상/부정 회귀를 추가했다. 전체 Yarn 런타임/임의 loader 표현식·사용자 정규식·경계 밖 global cache 지원을 주장하지 않는다.

- `--respect-gitignore`: graph/reach/impact/routes/schema/navigation/change-impact의 진입 선택에 프로젝트 내부 `.gitignore`를 선택적으로 적용한다. 기본 동작·import 의존성 읽기는 유지하며 중첩·negation·escape 규칙, 명시 files 범위, 선택 limitation과 실패 예산을 문서화했다. 전역 Git 설정·추적 신원은 사용하지 않는다.

- `change-impact --project <git-root> --base <commit> [--head <commit>]`: 실제 커밋/작업 트리 변경을 독립 before/after
  그래프에 연결한다. 삭제·rename caller, 내용 해시, seed 이유, 미매핑 파일, 준비 비용과 기존 순회 한계를 보존한다.
- `openapi --data-contracts`: 호환 소비자를 위한 opt-in bounded primitive 데이터 계약 근거다. 기존 출력은 유지한다.

- 자체 NDJSON 그래프를 소스 접근 없이 reach·impact로 다시 읽는다. 행 개수·순서·중복 키·참조·해시를 검증해 잘린 저장물을 정상 그래프로 취급하지 않는다.

### Changed

- PnP의 `@/*`·`~/*`·`$lib/*` 로컬 별칭을 npm 이름 문법과 구분한다. 공유 Program 사전 검사는 기본·import·require 모드를 모두 대조해 한 모드의 미해결을 global 입력 부재로 취급하지 않으며, Git 변경 캡처는 invalid UTF-8 파일명 충돌을 거부하고 유효한 BOM·U+FFFD 이름 신원을 보존한다.

- 정적 PnP의 선택 ZIP 누락은 입력 한계로 남기고, top-level null peer를 fallback pool로 대체하지 않는다. metadata 실패와 독립된 로컬 별칭을 유지하며, 여러 소유 설정의 PnP global universe를 보수적으로 분리한다. ZIP 이름의 BOM·원시 byte 신원을 보존한다.

- graph·routes·navigation·schema·change-impact: 소유 파일의 nearest/reference 설정으로 별칭을 해석한다.
  같은 타입 의미의 경로 옵션은 파일별로 적용하고 다른 타입 의미는 독립 Program에서 분석한다.
  문맥 간 import와 중복 소유권은 미해결로 남기며 직접 명시 typed client sink는 dynamic 위치 후보를 보존한다.
  schema도 같은 entry/import closure를 사용하며 범위 변화와 준비 예산은 `docs/CONFIG-SCOPE.md`에 기록한다.

- schema: Windows의 네이티브 경로와 TypeScript가 정규화한 경로를 같은 스캔 입력으로 조회한다. ORM·드라이버
  import가 전역 이름으로 잘못 분류되어 관계 사실이 누락되던 문제와 이미 분석한 SQL을 미분석으로 다시 세던
  문제를 고친다. 잘못된 tsconfig도 내부 예외 대신 기존 unreadable 한계로 남긴다. 입력 집합 밖 파일은 계속 읽지 않는다.
- Next convention 선언·graph 진입점에 compiler entry 범위를 적용한다. 제외된 파일의 import 의존성은 보존하되
  convention 진입점으로 승격하지 않으며 제외 수와 런타임 미평가 한계를 남긴다.
- navigation: owned import·default export·재내보내기·const 별칭의 공유 route 배열에서 경로/화면 후보를 복원하되
  외부 변경이 미평가이므로 dynamic으로 유지한다. 무인자·단일 fresh literal 반환 factory만 실행 없이 읽는다.
  쓰기·unknown escape·효과/재귀·공유 반환·shallow freeze는 정적 증명으로 쓰지 않는다. 교환 필드·버전은 유지한다.
  factory가 공유 children 별칭을 반환하면 호출 간 변경을 배제하지 않고 null/dynamic으로 남긴다. Next 진입 비교는
  TypeScript host의 파일시스템 대소문자 규칙을 따르며 case-sensitive 시스템의 별개 파일을 합치지 않는다.
- routes client: primitive 반환값을 저장하는 무관한 클래스 필드 변경이 전체 mutation 분석을 미완으로 만들지 않는다.
  실제 receiver·baseURL·method·alias 변경과 unknown escape는 계속 dynamic으로 남긴다. 알려진 typed sink는 변경·escape
  뒤에도 위치를 보존하며 모델 동사는 runtime 보장이 아닌 선언 근거다. 미완 원인 수와 상대 위치, 구문 오류 위치를 알린다.
  생성자 별칭의 prototype 변경과 외부 인스턴스의 필드 쓰기도 선언 심볼로 연결하며 다른 클래스는 오염시키지 않는다.
- client model: `base` 생략만 빈 문자열을 기본값으로 사용한다. null·숫자·위험 값은 JSON pointer와 입력 오류를 유지한다.
- graph·Node/client routes·navigation: tsconfig `files`·`include`·`exclude`로 진입 파일을 고르고 import 의존성 closure와 구분한다.
  `.pnp.*` loader와 TypeScript 소스 옆 중복 JS 진입을 제외한다. 모호한 설정·project reference 소유권은 정적 간선을
  확정하지 않고 미해결 import와 limitation을 낸다. 분리된 타입 문맥 사이의 타입 API 호환성은 아직 검증하지 않는다.
- navigation: 입력 배열의 `for...of` children 재귀를 바깥 등록에만 귀속해 중복 dynamic 사실을 줄인다. splat 경로와 상대 자식은
  router 의미가 미확정인 dynamic 사실이다. 명시적 `lazyScreen` 모델의 literal import는 실행 없이 화면 후보를 붙이되 dynamic을
  유지한다. export const 배열은 불변으로 승격하지 않는다. README의 client 미구현 문구를 현재 동작에 맞게 고쳤다.

- `schema`의 SQL 관계 스캔이 앞선 단어와 괄호 짝을 한 번만 계산해, 세미콜론 없이 `INTO`·`ON`이 반복되거나 괄호가 닫히지
  않은 대형 SQL 리터럴·파일도 어휘 수에 비례한 시간에 끝난다(출력 같음).

- `schema`가 Drizzle·TypeORM 지정자가 없는 프로젝트에서는 두 ORM의 선언 탐색을 건너뛴다. `drizzle.config.*`의 casing은
  그대로 읽는다(출력 같음).

- `schema`가 모듈 export 표와 Drizzle 관계형 쿼리 스키마 표를 파일·스키마마다 한 번만 만들어, `import * as schema`·
  `drizzle(client, { schema })` 앱의 사용 스캔이 테이블 수에 비례해 느려지지 않는다(출력 같음).

- `reach`·`impact`가 정점 id를 정수로 바꿔 순회하고 근거 등급 비교 버퍼를 재사용하며 지배 판정을 정점당 상수 시간에 해,
  root 수백~수천 개 순회가 3~4배 빨라진다(출력 같음).

- `graph`가 노드·간선 레코드를 고정 키 순서로 바로 직렬화하고 JSON 형식도 레코드 하나를 한 조각으로 내, 대형 그래프의
  NDJSON 출력은 약 2배, JSON 출력은 약 4.5배 빨라진다(출력 바이트 같음).

- graph·reach·impact: 반사적 쓰기 대상(`Object.assign(this, …)` 등)의 정체성을 resolver마다 한 번만 계산하고
  해석 결과가 노드일 때만 겹침을 따진다. 그런 대상이 많은 프로젝트에서 직접 간선 수집이 호출 수 × 대상 수로
  느려지지 않는다. 출력은 같다.

- schema: import 해석이 package.json 정보를 실행 내내 한 번만 읽고 없는 경로를 예외 없이 판정한다. Prisma가
  없어도 import가 많은 프로젝트의 schema 명령이 빨라진다(합성 1만 파일에서 약 9초 → 2.6초). 출력은 같다.

- routes server·graph(reach·impact 포함): 루트 잠금 파일(`package-lock.json`·`npm-shrinkwrap.json`·
  `pnpm-lock.yaml`·`yarn.lock`)을 확인하는 프레임워크마다 다시 파싱하지 않고 파일마다 한 번만 색인한다. 수 MiB
  잠금 파일에 프레임워크를 여럿 선언한 프로젝트가 빨라진다. 주 버전 판정은 같다.

- routes server·graph: path-to-regexp 8 경로 컴파일이 파라미터나 끝이 아닌 `/`가 많은 긴 경로에서 길이의
  제곱으로 느려지지 않는다. 출력은 같다.

- schema: SQL 텍스트 관계 추출이 같은 `;` 문장 안의 CTE 이름(`WITH recent AS (…) SELECT * FROM recent`),
  함수 인자 안의 FROM(`EXTRACT(YEAR FROM created_at)`·`TRIM(BOTH ' ' FROM name)`·`SUBSTRING(name FROM 2 FOR 3)`),
  `IS [NOT] DISTINCT FROM`의 피연산자를 relation-use로 내지 않는다. 계열 생산자와 같은 공통 사례 14개(같은 SQL
  문자열과 기대 관계)로 고정했다. 그 자리의 바인드 플레이스홀더(`$queryRaw`의 `IS DISTINCT FROM ${value}`)도
  미해석으로 세지 않아 dynamic 사실과 `dynamic-relation-names:` 계수를 더하지 않는다. 그런 SQL이 거짓 관계
  (`recent`·`created_at`·`$1` 등)를 내 isthmus가 `relation-use-without-decl` error를 내던 문제다. 같은 규칙
  때문에 절 키워드가 아닌 단어 뒤 괄호 속 문장(`COPY (DELETE FROM t …)`)의 FROM과, 테이블과 같은 이름의 CTE를
  정의한 문장 안의 그 테이블 사용도 이제 관계로 나오지 않는다(README `SQL text`).

- routes client: 설정 변경 분석 예산(20,000단계)을 프로젝트 전체가 함께 쓰지 않고 질의(알 수 없는 호출 지점의
  인자·수신자, `new`, tagged template, 색인 지점)마다 따로 둔다. 질의 사이에는 방문 메모를 함께 쓰고, 단계마다
  전체 작업을 분석 소스 문자당 8단계로 묶으며, wrapper 재검사도 프로젝트 총횟수 20,000 대신 호출 지점당
  200회차로 센다. 파일이 수백 개를 넘는 프로젝트에서 HTTP와 무관한 파일 수만으로 axios·ky·init을 준 fetch 호출이
  모두 `channel: null`이 되고 wrapper 경유 호출이 문서에서 사라지던 문제다(합성 1,000~10,000파일: 정적 사실
  0개 → 파일당 4개). 고정 예산을 넘는 질의 하나는 지금처럼 변경 분석 전체를 미완(`route-call-coverage:`)으로 두고
  모든 axios·ky 클라이언트와 요청 설정을 dynamic으로 낸다.

- routes client: 변경 분석이 미완이어도 `--client-model` typed 호출을 버리지 않고 모델의 동사·`service`와
  `channel: null`·`pathAnchor: "base"`의 dynamic 사실로 남긴다. 예전에는 그 호출이 문서에서 사라졌다. 변경을
  확인한 수신자도 위치를 보존하는 dynamic 후보로 남긴다.

- schema: 파일 하나의 스캔을 마치면 그 파일의 구문 트리를 놓고, 파일 사이 단계에는 노드 없는 요약과 소스
  텍스트만 남긴다(트리가 다시 필요한 파일만 다시 파싱한다). 출력은 같다. ORM·SQL 드라이버 이름 해석 단계가 돌지
  않는 합성 프로젝트에서 최대 RSS가 5,000파일 1,020 MiB → 537 MiB, 20,000파일 3,496 MiB → 1,026 MiB로 줄고,
  힙 768 MiB에서 OOM(134)으로 끝나던 5,000·10,000파일 프로젝트가 끝난다. 지원 ORM·SQL 드라이버 패키지를
  import하거나 `D1Database`를 언급하는 소스가 있으면 그 단계의 Program이 모든 트리를 담으므로 그 단계의 최대
  메모리는 그대로다(README `Memory` 항목).

- schema·routes(server·client)·navigation·graph(reach·impact 포함): 구문 중첩이 400단을 넘거나 파싱이 호출
  스택을 넘긴 소스 파일은 그 파일만 분석에서 빼고 나머지를 분석한다(종료 0). 뺀 파일은 schema·graph
  `parse-errors:`, server `route-coverage:`, client `route-call-coverage:`, navigation
  `navigation-source-coverage:`로 알린다. Next.js route 파일은 건너뛰어 `route-coverage:`로 세고, 그런
  `next.config.*`·`prisma.config`는 읽지 못한 설정(`unresolved-route-prefix:`·`unresolved-prisma-config:`)이 된다.
  compiler Program을 쓰는 명령은 선언·패키지 입력에도 같은 상한을 두며, graph는 그런 입력이 있으면 coverage
  완전성을 주장하지 않는다. 예전에는 그런 파일 하나(괄호 수백 겹의 약 2 KB 파일, 640항 `||` 사슬 등)로 문서
  전체가 코드 2로 끝났다. 상한은 실측에서 TypeScript 바인더가 넘친 깊이(`||` 사슬 640단, Node 22)보다 넉넉히
  낮고 공개 npm 소스의 최대 깊이(약 220)보다 높다. 모양에 따라 예전에는 분석되던 깊이 401~1,000의 파일도 이제
  빠진다. 그래도 분석이 호출 스택을 넘기면 지금처럼 공용 문구로 코드 2다.

- graph·reach·impact·routes(Node 백엔드·client)·navigation: tsconfig/jsconfig의 `include`·`files`가 고르는
  compiler 루트 파일을 소스 걷기와 같은 정책으로 거른다. 프로젝트 안(graph는 `--workspace`를 주면 workspace
  안)만 쓰고, `node_modules`·`dist`·`build`·`out`·`coverage`·점 디렉터리 아래(graph는 Prisma 생성 출력 아래도)와
  symlink 경유는 빼며, 디렉터리 항목은 500,000개까지만 열거한다. 시작 디렉터리가 그 밖인 include 패턴과 밖의
  `files` 항목은 열거하지도 루트 파일로 쓰지도 않는다. 이름으로 적은 `files` 항목과 와일드카드 없는 include 경로가
  그 제외 디렉터리 안이거나 symlink를 거치는 경우도 쓰지 않는다(그 디렉터리에서 글롭이 고를 파일은 걷기처럼 세지
  않는다). 그 수와 열거 상한 도달은 `graph-config:`(server `route-coverage:`, client `route-call-coverage:`,
  navigation `navigation-project-coverage:`)로 알리며, graph는 그때 coverage 완전성을 주장하지 않는다. 그런 파일도
  프로젝트 소스가 import하거나 참조하면 지금처럼 읽는다. 로컬 빌드 산출물이 Program에 들어가 수 배 느려지거나(합성
  build/ 3×3 MB: 1.34초 → 0.47초), 4 MiB를 넘는 번들 하나가 `oversized-compiler-inputs:`로 bound 디스패치를
  끄거나, 상위 글롭(`../../**/*`)이 프로젝트 밖 트리를 열거·로드하던 문제다.

- graph·reach·impact·routes(Node 백엔드·client)·navigation: tsconfig/jsconfig가 없거나 읽지 못해 기본 옵션을 쓸
  때 자동 타입 루트(`node_modules/@types`)를 실행 위치가 아니라 프로젝트 루트와 그 상위에서 찾는다(설정이 루트에
  있을 때와 같다). 실행 위치에 따라 타입 해석·외부 호출 판정이 달라지고 프로젝트 자신의 `@types`가 쓰이지 않던
  문제다.

- graph·reach·impact: Node 백엔드 프레임워크(Hono·Express·Fastify·Koa·NestJS)를 감지한 프로젝트는 routes와 같은
  테스트 경로 규칙으로 production·test 프로그램을 나눈다. `*.test.*`·`*.spec.*`·`__tests__/`·`__mocks__/`에 더해
  `test/`·`tests/`·`e2e/` 아래와 `*.e2e-spec.*`·`*.e2e.*`도 테스트 소스다. Next.js 라우터 디렉터리(`app`·`pages`
  또는 `src/app`·`src/pages`) 안은 지금처럼 Next 규칙이라 `app/api/test/route.ts`는 운영 소스로 남는다. `test/`
  아래 목이 운영 bound 간선을 막아 reach가 비고 `unresolved-calls:`만 남거나, 테스트 클래스가 운영 reach에
  bound로 섞이던 문제다. 프레임워크를 감지하지 못한 프로젝트(Next 전용·라이브러리)는 그대로다.

- navigation: `--project` 밖(직접이든 symlink로든)의 `--router-model`·`--tsconfig`는 입력 실패(2) 대신 사용
  오류(64)로 끝나고(openapi 스펙·routes client 모델과 같다), realpath가 `--project` 안이면 절대 경로
  `--tsconfig`도 받는다(예전 2). openapi·routes·schema·navigation·graph가 프로젝트·입력 파일 검증을 한곳에서
  하며, 밖 입력 파일 문구는 `tsograph: <입력> is outside --project; <해결 방향>`에 명령 사용법을 붙인 같은
  형식이다(routes client 모델 문구도 이 형식으로 바뀌고 코드 64는 그대로다). graph·routes client의 없는·읽지
  못하는·1 MiB를 넘는 `--tsconfig`는 지금처럼 2이며 navigation과 같은 문구를 낸다. navigation이 symlink로 고른
  `--tsconfig`는 이제 받은 경로의 디렉터리를 상대 옵션(`baseUrl`·`paths`·`include`·`extends`)의 기준으로 쓴다
  (`tsc -p`·graph·routes client와 같다). 예전에는 링크 대상의 디렉터리가 기준이었다. 그래서 대상 디렉터리 기준으로
  상대 옵션을 적은 링크 설정은 별칭·include 해석과 사실이 달라질 수 있고, limitation에 실리는 설정 이름도 링크
  이름이 된다. 대상 디렉터리 기준이 필요하면 실제 설정 경로를 `--tsconfig`로 준다. 링크가 아닌 설정은 그대로다.

### Fixed

- graph: mutation guard가 `const o = globalThis.Object`·`globalThis.Reflect` alias를 bare `Object`·`Reflect` alias와
  같이 추적한다. 예전에는 alias 대신 전역 심볼을 등록해, FlowIndex가 reflective mutation으로 기록하지 않는 인자 없는
  계산 호출(`o[k]()`)이 있어도 이 guard에 기대는 native Map(재현 확인)·constructor carrier 증명이 열릴 수 있었다. 이제 그런 프로젝트에서는 해당 bound 간선이
  보수적인 candidate 간선으로 바뀔 수 있다(bare alias는 이미 그렇게 닫혔다). bridge-facts(routes·schema·openapi)
  출력과 자기 소스 그래프는 바뀌지 않는다. intrinsic Map 판정은 `globalThis.Map.prototype`·`globalThis["Map"]`·
  `Map["prototype"]` 쓰기도 직접 닫는다(호출자가 먼저 쓰는 clean-view 검사가 이미 닫으므로 출력 변화는 없다).
- graph: mutation guard가 Object·Reflect 수신자를 FlowIndex(`reflectiveOwner`)와 같은 표기로 본다. `globalThis["Object"]`,
  `` globalThis[`Reflect`] ``, 괄호·`as`·`satisfies`·non-null로 감싼 형태를 직접 수신자와 alias 초깃값 모두에서 인정한다.
  alias는 다른 모듈의 import·re-export(`export *`, `export * as ns` 포함)·default import·`export =`·namespace 멤버(`ns.o`,
  `ns["o"]`, dynamic import 결과의 멤버), alias의 alias(단계 상한 없이 guard 예산 안에서, 예산을 넘기면 닫는다),
  선언 초깃값이 소유자인 `let`·`var` alias, mutator·rest·계산 키 구조 분해(`const { defineProperty } = o`,
  `const { [k]: f } = o`)까지 따라가 다시 검사한다. 소유자로 알려진
  alias의 `.set`·계산 멤버 사용은 다시 증명하지 않고 바로 닫는다. FlowIndex는 import를 따라가지 않으므로 다른 모듈 사용은
  이 검사만 본다. 소유자 해석(`intrinsicOwner`)은 16단계 상한을 넘기거나 checker가 실패하면 소유자가 아님을 증명하지 못한
  것으로 보고 닫는다(예전에는 "소유자 아님"으로 열었다).
  예전에는 다른 모듈에서 이런 alias로 `Map.prototype`을 바꿔도(`o["defineProperty"](Map.prototype, …)`, `r.set(Map.prototype, …)`)
  native Map 증명이 열려, 실행 시 다른 구현을 부르는 호출에 잘못된 bound 간선이 나왔다. `export const r = Reflect`처럼 bare
  alias여도 다른 모듈의 `r.set(…)`, 16단계 이상의 alias 사슬 끝의 `.set`·계산 멤버도 놓쳤다.
  출력 변화(graph·reach·impact·change-impact): 위 프로젝트, 같은 표기로 인자 없는 계산 호출(`o[k]()`, `globalThis.Object[k]()`,
  `(Object)[k]()`)을 하는 프로젝트, 그리고 16단계를 넘는 alias 사슬 끝에서 `.set`을 부르는 프로젝트(사슬 시작이
  `new Map()`처럼 소유자가 아니어도 증명하지 못하므로)의 해당 bound 간선이 candidate 간선으로 바뀐다. native Map에서
  재현을 확인했고, 같은 guard를 쓰는 constructor carrier 증명도 같은 보수적 방향으로만 바뀔 수 있다. bridge-facts(routes·schema·openapi·
  navigation)는 이 guard를 import하지 않아 바뀌지 않고, 같은 입력의 자기 소스 그래프는 `generatedAt`을 빼고 바이트 단위로 같다.
  이 항목이 남긴 경로(`export default`, 구조 분해, 속성, 반환값·매개변수, 선언 뒤 대입, 조건식 초깃값, 다른 전역 객체)는 바로
  아래 typed owner 항목이 닫는다. 그래도 남는 경로는 그 항목에 적는다.
- graph: mutation guard가 Object·Reflect 소유자를 표기·변수 alias뿐 아니라 checker 타입으로도 판정한다.
  - 수신자 타입(union 구성원, 타입 매개변수 제약 포함)의 심볼이 default lib에 선언을 하나라도 가진 `ObjectConstructor`·`Reflect`면
    소유자다. `reflect-metadata`의 `declare global { namespace Reflect … }` 같은 증강이 있어도 같다.
  - `any`·`unknown`(풀리지 않는 import의 오류 타입 포함)·제약 없는 타입 매개변수, 그리고 전역 `Object`·`Reflect` 타입이
    대입될 수 있는 구조적 상위 타입(`{}`, `object`, `Function`, `Record<string, unknown>`, 같은 모양의 interface)은
    소유자가 아님을 증명하지 못하므로 닫는다. checker 실패도 닫는다.
  - 문자열 키 멤버(`x["defineProperty"]`)와 구조 분해한 mutator 이름(`const { defineProperty } = x`, `({ set: f } = x)`)을
    점 표기와 같이 본다. `set` 밖의 mutator 이름은 수신자와 무관하게, `set`은 원본이 소유자일 수 있을 때 닫는다.
  - 계산 키 읽기(`x[k]`, 계산 키·rest 구조 분해)는 원본이 소유자일 수 있으면 닫는다(`holder.O[k]`, `({}).constructor[k]`).
  - 소유자를 반사 reader의 대상으로 넘겨 멤버를 꺼내거나(`Reflect.get(Reflect, k)`, `Object.getOwnPropertyDescriptor(s)(Reflect, …)`,
    비mutator literal 이름은 제외), `any`·`unknown` 단언을 거쳐 수신자·alias가 아닌 자리로 보내면(`f(Reflect as any)`) 닫는다.
  - 소유자 값이 받는 자리의 문맥 타입(대입 대상, 매개변수, 반환 타입 …)에 대입될 수 없는 타입 오류 흐름(`m = Reflect`,
    `Map` 매개변수에 `Reflect`)은 닫는다. 타입이 맞는 코드에서는 생기지 않는다.
  - 선언 뒤 대입이 있는 `let`·`var` alias는 초깃값과 함께 사용 자리 타입도 본다. 순수 alias 순환(지역 `const a = b;
    const b = a`, 서로를 re-export)은 실행하면 값이 생기지 않으므로 소유자가 아니다. 16단계 alias 상한 경계는 그대로다.
  이로써 #54 항목이 남긴 경로(`export default Object`·`Reflect`, namespace·dynamic import 결과 구조 분해, 객체 속성·클래스
  static 필드, 함수 반환값·매개변수(기본값, `any`), 선언 뒤 대입, 조건식·`??`·쉼표 초깃값, 대입 패턴·매개변수 기본값·중첩·배열
  구조 분해, `self.Reflect`·`window.Reflect`·`globalThis.globalThis.Reflect`)와 `({}).constructor[k]`가 닫힌다(재현 확인).
  출력 변화(graph·reach·impact·change-impact): 위 경로로 Object·Reflect를 다루는 프로젝트, 그리고 `.set` 수신자나 계산 키
  읽기 원본이 `any`·`unknown`·구조적 상위 타입인 프로젝트에서 이 guard에 기대는 native Map·constructor carrier 증명의 bound
  간선이 candidate 간선으로 바뀔 수 있다. bridge-facts는 이 guard를 import하지 않아 바뀌지 않는다. 같은 입력의 자기 소스·
  vuejs/core·nestjs/nest·typeorm 그래프는 바이트 단위로 같다(네 입력 모두 이 guard가 한 번도 호출되지 않는다).
  - 계산 키 읽기 규칙은 그런 읽기가 프로그램 어디에 하나라도 있으면 증명을 닫는다. 원본이 소유자일 수 있는 계산 키 읽기 수:
    이 저장소는 의존성을 설치한 상태에서 제품 소스 27곳(테스트 포함 29곳)이고, 설치하지 않은 상태에서는 풀리지 않는
    import가 `any`가 되어 제품 소스 88곳(테스트 포함 96곳)이다. vuejs/core는 의존성 없이 제품 소스 399곳(테스트 포함 433곳)이다.
    change-impact는 의존성을 설치하지 않은 캡처를 분석하므로 그 경우에는 의존성 없는 수치가 해당한다. 그래서 clean-view
    증명은 사실상 그런 읽기가 없는 작은 프로그램으로 좁아진다.
  - 계산 키 읽기 하나가 질의 예산(20,000 step)에서 한 step을 쓴다. 무해한 `xs[i]` 읽기 N개를 둔 프로그램에서 예전에는
    N=6,000에서도 증명했지만, 이제는 N=4,000에서 증명하고 N=5,000에서 예산을 넘겨 증명하지 못한다.
  아직 추적하지 않아 실행과 다른 bound 간선이 남는 경우(재현 확인): 단언 없이 `any`·`unknown` 경계를 지난 값을 나중에 다른
  타입으로 다시 받는 흐름. 무관한 타입의 매개변수로 다시 받기(`function patch(m: Map<any, any>) { m.set(…) }`에 `any` 매개변수
  값·`any`를 돌려주는 호출 결과를 넘김), 반환 타입 주석(`function wrap(x: any): Map<…> { return x }`), 타입 술어
  (`x is Map<…>`), 단언 함수(`asserts x is Map<…>`)가 그렇다. 이를 닫으려면 Object·Reflect를 `any`·`unknown` 자리로 넘기는
  모든 사용(`describe(Object)` 같은 무해한 전달 포함)을 닫아야 해 넣지 않았다.
- change-impact 캡처: 대소문자를 무시하는 POSIX 파일 시스템(macOS 기본 APFS 등)에서 PATH 항목을 프로젝트와 다른
  대소문자로 쓰면(`…/proj/bin`, 실제 `…/Proj`) 프로젝트 안에 심은 `git`을 밖의 실행 파일로 보고 실행하던 문제를 고친다.
  루트·현재 디렉터리·후보를 OS realpath로 정규화해 비교하고, 실행 파일은 캡처마다 한 번만 고른다. 신뢰할 git이 없다는
  진단도 일반 실행 실패 문구로 덮지 않는다(CLI 문구·종료 코드는 그대로).

- persistence 소스 reader가 파일을 연 뒤 같은 핸들에서 최대 4 MiB+1 바이트만 읽는다. 크기 확인 뒤 커진 파일도
  과대 입력으로 세고 사실을 내지 않으며, FIFO·비일반 파일과 지원 플랫폼의 마지막 파일 링크를 거부한다.

- 호출 그래프의 compiler host에도 파일별 4 MiB 읽기 상한을 적용한다. tsconfig 루트·전이 import·선언 파일이 수집기 제한을 우회하지 못하며, 생략된 compiler 입력을 한계와 불완전한 분석으로 알린다.

- Unicode와 긴 단일 JSON token·NDJSON 행도 출력 write의 64 KiB byte 상한을 지키며 surrogate pair를 보존한다.

- `schema`가 같은 타입 별칭을 여러 번 참조하는 합 타입 사슬이나 같은 인터페이스를 여러 경로로 상속한 선언을 참조마다
  다시 펼쳐, 1 KB 미만 파일 하나로도 수 시간 걸리던 문제를 고친다. ORM 값 평가가 타입·멤버 탐색 결과를 메모한다.
  순환 감지·깊이 상한으로 끊긴 값은 그 값이 기댄 문맥(그때 계산 중이던 선언, 아직 메모되지 않은 식)이 같을 때만 다시
  써서 사실과 limitation은 메모 전과 같다. 여러 선언이 서로의 `typeof`를 합 타입으로 참조하는 넓은 순환처럼 그 문맥이
  계속 바뀌는 입력은 다시 계산하는 횟수를 10,000회로 묶고, 넘으면 남은 값을 모르는 값으로 두어 새 limitation
  `orm-evaluation-truncated:`로 알린다.

- 서로를 `require`로 재수출하는 모듈을 이름공간 접근이나 `require` 구조 분해로 쓰면 `schema`가 스택 초과(종료 코드 2)로
  실패하던 문제를 고친다. 순환으로만 이어진 멤버는 모르는 값으로 두고 사실로 내지 않는다. require 사슬은 export마다 한
  번만 따라가므로, 모듈 고리가 커져도 시간이 지수적으로 늘지 않는다.

- schema: Prisma 설정·스키마·스키마 폴더·TypedSQL 위치를 루트부터 경로 요소마다 `lstat`으로 확인해 `prisma/`·
  `.config/`·`prisma/sql/` 같은 디렉터리 링크를 따라가지 않는다. 링크 하나로 프로젝트 밖 스키마·SQL이 저장소
  경로의 사실로 나가던 문제를 고치고, 막은 링크는 걷기와 중복 없이 `skipped-symlinks:`로 센다.

- schema: 프로젝트 루트나 그 조상으로 풀리는 Prisma generator `output`을 소스 제외·클라이언트 출처 판정에 쓰지
  않고 `unresolved-generator-outputs:`로 알린다. 모든 소스가 생성 클라이언트로 빠져 사실이 한계 없이 사라지던
  문제다.

- schema: `prisma-naming-unverified:`에는 확인하지 않은 버전 가운데 semver와 짧은 범위·태그 명세만 원문으로
  싣고, git·URL·파일 경로·npm 별칭 명세는 범주(`<git specifier>` 등)로 바꿔 10개까지만 적는다. 의존성 명세의
  자격 증명·절대 경로가 출력에 실리던 문제다.

- schema: import 해석기가 tsconfig/jsconfig·`extends`·package.json을 실제 경로가 프로젝트 안인 일반 파일만
  1 MiB까지 읽는다. 커밋된 큰 설정 파일이나 밖의 큰 파일로 가는 링크 하나로 V8 메모리가 바닥나(종료 134) 끝나던
  문제를 고친다. 상한을 넘거나 읽을 수 없는 설정·`extends` 파일과 프로젝트 밖으로 가는 설정 파일은
  `unreadable-module-configs:`로 알린다. 링크로 프로젝트 밖에 있는 `extends` 대상(저장소가 `--project` 위에 있는
  pnpm 워크스페이스 하위 패키지 등)은 프로젝트 위 경로의 `extends`처럼 그것만 건너뛰고 설정 자체의 `paths`·
  `baseUrl`은 그대로 쓴다. 프로젝트 안 링크(링크로 둔 tsconfig, 프로젝트 안 pnpm 저장소)는 따라간다.

- graph·routes client: 루트 `package.json`·`vercel.json`·`node_modules/next/package.json`·`.git` 메타데이터와
  client가 ky 주 버전을 읽는 `package.json`을 non-blocking으로 열어 일반 파일만 상한 안에서 읽는다. FIFO에서
  멈추거나 `/dev/zero`로 가는 링크를 끝없이 읽던 문제다. 루트 `package.json`·`vercel.json`은 symlink를 따라가지
  않으며, 읽지 못하면 기존 `bound-dispatch:`(열린 프로그램)·`entry-points:`·`route-call-coverage:` 한계로 알린다.

- routes server·graph: `require`·import 모듈 해석이 compiler host와 같은 4 MiB 상한으로 package.json을 읽는다.
  Node routes는 상한을 넘은 manifest를 거친 `require`를 추측하지 않고 미해석(`route-coverage:`)으로 둔다.
  routes·openapi는 크기 확인 뒤 커진 텍스트 파일·스펙을 상한+1 byte까지만 읽는다.

- graph·schema·routes·navigation: 모을 파일이나 내려갈 디렉터리 이름에 교환 형식이 금지하는 문자(C0·C1 제어
  문자, DEL, U+2028/U+2029, 짝 없는 서러게이트)가 있으면 건너뛰고 `unsafe-names:`(graph·schema)·
  `route-coverage:`(Node)·`route-call-coverage:`(client)·`navigation-project-coverage:`로 알린다. 그런 이름 하나로
  종료 0 문서가 isthmus에 통째로 거부되고 graph 스냅샷을 `reach --graph-file`이 다시 읽지 못하던 문제다. graph는
  이때 스캔을 불완전하다고 보고 bound를 확정하지 않는다.

- graph·routes·client·navigation: 걷기가 골랐지만 compiler가 읽지 못한 소스(권한, 걷기 뒤 삭제, 백슬래시
  이름)를 세어 graph는 `unreadable-sources:`와 열린 프로그램으로, Node routes·client·navigation은 각 coverage
  한계로 알린다. 읽지 못한 구현을 두고 bound를 확정하거나 라우트가 빠진 문서를 한계 없이 내던 문제다.

- routes server·client·navigation: tsconfig/jsconfig 해석 실패(기본 옵션 사용)와 4 MiB를 넘은 compiler 입력을
  graph와 같은 원인 문구로 각 coverage 한계에 싣는다.

- routes·schema·graph(reach·impact 포함)·navigation: 깊이 중첩된 소스(생성·압축 코드의 긴 메서드 사슬·쉼표
  연결 등)로 분석이 호출 스택을 넘기면 원인과 해결 방향(그런 파일을 빼거나 나눠 다시 실행)을 담은 같은 문구로
  코드 2를 낸다. 예전에는 명령마다 internal error·출력 크기 초과·일반 분석 실패로 달리 보고했고,
  `routes --role client`는 분석 중 RangeError를 출력이 16,777,216자를 넘는다고 잘못 보고했다.

- routes server·graph: 사실 상한(100,000개)을 넘는 Node 프로젝트를 코드 2와 상한 문구
  (`more than 100000 route-decl facts`)로 알린다. 사실이 약 12만 개를 넘으면 출력 크기 초과로 잘못 보고하던
  문제와, 공유 하위 라우터를 여러 경로에 붙인 DAG(Express·Hono·Koa)를 다 펼치느라 V8 힙이 바닥나던 문제를
  고친다. 펼치면서 사실 수의 하한을 세어 상한을 넘는 즉시 멈추고, graph는 Next 라우트가 없는 Node 백엔드에서도
  사실 상한 초과를 `entry-points:` 한계로 알린다. 같은 사실로 합쳐지거나 사실을 내지 않는(조건부) 등록도 펼친 수가
  200,000개(사실 상한의 2배)를 넘으면 메모리를 지키려고 펼치기를 멈춘다. 이때는 사실 수가 아니라 펼친 등록 수를
  원인으로 든 문구(`more than 200000 route registrations`, 종료 2)와 그 원인의 `entry-points:` 문장으로 알린다.

- routes server·graph: Express mount 경로의 선택 그룹 대안이 단계마다 곱해져 작은 파일 하나로 V8 힙이 바닥나던
  (종료 134) 문제를 고친다. 이은 대안이 2,000개를 넘으면 늘어놓지 않고 상한 초과 dynamic
  (`route-template-expansion-capped:`)으로 내며, 정적 파일 같은 제공 경로 한계의 스코프는 싣지 않는다.

- routes server·graph: Hono 선택 파라미터가 많은 경로 한 줄이나 path-to-regexp 8(Express 5 등)의 수천 겹 중첩
  선택 그룹이 메모리나 호출 스택을 다 써 문서 전체가 실패하던 문제를 고친다. 그런 경로는 상한 초과 dynamic으로
  내고 다른 라우트는 그대로 낸다.

- routes server·graph: 같은 상수를 거듭 보간하는 상수 사슬이 경로 해석을 거듭제곱으로 늘려 1 KB 미만 파일로도
  분석이 끝나지 않던 문제를 고친다. 경로 값 하나는 4,096단계·이은 문자열 64 KiB 안에서 구하고, 넘으면 증명한
  앞부분만 dynamic 접두사로 쓴다. 큰 리터럴을 거듭 이어 internal error(RangeError)로 끝나던 문제도 함께 고친다.

- routes client: 같은 상수 사슬·query 꼬리 조건 사슬·큰 리터럴 보간이 URL 조각을 거듭제곱으로 펼쳐 멈추거나
  RangeError로 끝나던 문제를 고친다. URL 하나는 4,096단계, 템플릿·연결 하나는 1,024조각·리터럴 64 KiB까지만
  펼치고, 넘으면 URL 전체를 모르는 값(`channel: null`, `pathAnchor: "base"`)으로 낸다.

- graph·reach·impact: bound가 실패한 인터페이스 호출이 많은 대형 프로젝트(공개 패키지·데코레이터 DI)에서
  candidate 탐색이 모든 클래스를 대입 검사하다 TypeScript 관계 캐시 한도(RangeError)로 출력 없이 실패하던
  문제와, 기반 클래스가 순환하는(타입 오류) 프로젝트에서 탐색이 끝나지 않던 문제를 고친다. 메서드와 필수 멤버를
  가질 수 있는 클래스만 검사하고 결과를 수신자 타입별로 재사용한다. candidate 간선은 같다.

- 전체 제품 검사 한도를 CI job 15분 안의 12분으로 늘린다(이전 10분 안의 8분). GitHub ubuntu 러너가 같은
  테스트를 1.7~1.8배 느리게 돌면 정상 러너에서 5분 남짓인 전체 테스트가 8분을 넘겨 미완료(종료 2)로 끝나던
  문제다. 제품 테스트는 모두 실행하며 라인·함수·분기 커버리지 기준 90%를 유지한다.

## [0.10.0] - 2026-10-09

### Added

- source-owned 등록 함수를 설정해 화면 URL과 정확한 그래프 심볼을 `navigation-facts`로 내보낸다. 동적·변경·모호한 등록은 추측하지 않고 한계로 남긴다.

- 선언 identity로 확인하는 명시적 typed HTTP client 모델을 제공한다. 주입형 transport의 동사·경로 인자·base·service를 JSON으로 지정하고 불명확한 수신자는 추측하지 않는다.
- graph CLI의 JSON 스트리밍·NDJSON, 명시 compiler config·workspace 경계 및 저장 그래프의 소스 없는 reach/impact를 제공한다. 캡처 출처와 모드별 한계를 보존한다.
- 구문 오류의 제한된 상대 파일 목록, 간접 호출의 관찰된 식 형태별 통계, PnP 전용 환경 한계를 제공한다.

### Fixed

- 빌드 URL 토큰과 미상 선행 URL 값에서 복원한 경로는 dynamic으로 남긴다. 모델 선택은 파일 순서 대신 선언된 별칭 identity를 우선한다.
- 저장 그래프·모델 읽기에 byte 상한을 적용하고, JSON 숫자는 원문 suffix를 복사하지 않고 읽는다.

## [0.9.0] - 2026-10-08

### Changed

- 승인된 확장 carrier 규칙에서 증명하지 못하는 dependency의 property·conditional 반환 및 인라인 할당은 이전 bound 대신 candidate와 rejection limitation으로 남는다. 확장 증명 실패 뒤 legacy 증명을 재시도하지 않는다.
- 번들 TypeScript SDK AST는 내용 해시·컴파일러 옵션·format을 확인하는 제한된 DocumentRegistry로 재사용한다. 프로젝트 AST·checker·manifest·인증서는 공유하지 않으며 캐시 lease 정리와 fresh host 요청을 보존한다.

### Added

- `thttp` 같은 프로젝트 함수·불변 별칭·닫힌 객체 메서드의 직접 HTTP 전달을 실제 호출 인자로
  해석한다. canonical 참조·탈출 색인과 bounded 별칭/호출 요약·변경 재검사를 사용하고,
  표현하지 못한 진입의 내부 dynamic 요청을 보존해 경로 누락과 잘못된 정적 호출을 막는다.
- JSON 문서의 들여쓰기만 출력 상한을 넘으면 사실 손실 없이 정렬된 압축 표현으로 내보낸다.
  기존 소비자 상한과 사실 수 제한은 유지하고, 실제 데이터가 너무 크면 부분 성공으로 숨기지 않는다.

- 직접 primitive 객체·배열 리터럴의 불변 confined 별칭·기존 canonical own-slot 쓰기·인증된 읽기와
  primitive 반환을 helper·carrier·의존 메서드 효과 증명에 연결한다. 같은 완료 인증서로 mutation의
  수신자, 배열 별칭·참조와 마지막 site record를 검증하며 위치 whitelist나 다른 root의 권한을 빌리지 않는다.
- 인증서 발급은 실제 분석기의 등록된 primitive-effects recipe·root·문맥에 묶는다. 범용 DAG의
  완료 결과를 발급 권한으로 쓰지 않고, 캐시 값 공개 전에 proof·슬롯·쓰기·별칭·참조의 비공개
  snapshot을 보관해 공개된 witness와 collection의 변경으로 권한이 옮겨지지 않게 한다.
- 초기화·대입 값의 출처와 inert 평가, 모든 참조와 실제 진입을 감사한다. hole·spread·길이 변경·새
  슬롯·accessor·동적/중복 키·탈출·prototype/intrinsic 변경·알려진 반사·불안정한 endpoint·미대응
  효과는 보수적으로 남기며 타입·`as const` 표기로 런타임 소유권을 추측하지 않는다.
- carrier·의존 메서드의 필수 identifier 매개변수를 실제 모든 호출의 primitive 출처·inert 평가·정확한
  인자 수와 완료된 summary 구체화로 증명한다. 인자 평가는 왼쪽부터 감사하며 interface·type-literal
  뒤의 실제 singleton 생성과 endpoint를 타입 주석 대신 구조·descriptor 근거로 확인한다.
- type-only 참조와 runtime 호출을 분리하고, 각 메서드·exported arrow·동기 wrapper의 실제 진입에서
  캡처와 binding 초기화 순서를 검사한다. 캡처 없는 조기 alias 호출도 인증을 막으며, wrapper의 바깥
  로컬·imported 호출까지 효과 위치에 연결한다.
- 이름 있는 동기·수신자 없는 primitive helper의 필수 identifier 인자·선행 불변 지역 변수·캡처·
  인증된 helper 합성을 proof DAG로 증명하고 실제 carrier 효과 위치에서 소비한다. 캡처는 실제 사용마다
  초기화 순서를 확인하며 public 의존 메서드와 닫힌 default import도 같은 검사를 적용한다.
- helper 후보 표시는 효과 권한과 분리한다. 감싼 ambient 호출·보호된 객체 인자·지역 변수의 외부 속성
  호출은 인증을 막고, 기존 감싼 생성과 Date 수신자 호출은 보존한다. wrapper의 첫 물리 조회와 모델
  복사도 cold/warm 질의의 동일한 작업·깊이·frame 상한에 청구한다.
- 단일 최상위 exact-bag carrier 생성과 같은 모듈의 선행 sterile dependency를 전체 runtime census·
  binding 순서·descriptor·효과 모델로 증명한다. 미사용 의존 메서드까지 진입·본문을 감사하며,
  닫힌 fixture의 `Controller.run → Port.send`를 `bound`로 연결한다. 반복 생성은 일반 target union을 유지한다.
- 생성·저장·projection·지연 Date·호출과 기존 canonical own-slot 쓰기를 명명 모델로 대조한다.
  class member·인자·endpoint 순회도 기존 query cap과 cold/warm 작업 회계 안에서 검사한다.
- 전체·운영 소스의 독립 manifest와 실행 효과 목록을 대조하고 열거·참조/별칭 폐쇄·초기화 범위·ambient
  안전성을 분리한다. 누락·중복·오래된 색인·모듈 간선 및 실행 기록 불일치는 새 효과 인증을 막는다.
- 효과 목록 구축에 전체 방문 1,000,000개·보존 기록 1,000,000개·파일당 추가 노드 100,000개의 상한을
  적용한다. 반복 순회·참조/별칭/토큰 근거의 보존을 합산한다. 불완전한 목록은 `effect-inventory:` 한계로 알리고 기존 디스패치 질의 예산과 구분한다.
- 플랫폼 로더의 동적 접근·별칭·외부 전달을 불투명한 모듈 로드 근거로 보존한다. 제공된 색인 배열은
  길이를 고정한 제한 순회로 대조하며 잘못된 접근과 상한 초과로 범위를 인증하지 않는다.
- AST proof DAG의 성공·거부·불완전·순환·자원 초과를 구분하고, 문맥·allocation·의존 권한에 묶인
  인증서를 검증한다. cold/warm 질의는 거부된 의존성까지 같은 논리 비용으로 재생하고 공유 간선의
  깊이·식 frame을 검사한다. 호출자가 20,000단계·깊이 256·식 frame 400의 상한을 늘리지 못하게 한다.
- 의존 증명 실행 전 모드·권한 혼합을 거부한다. legacy 결과는 새 효과·confinement 권한을 발급하지 않으며,
  확장 실패를 legacy 재시도로 바꾸거나 내부 `RangeError`를 의미적 거부로 캐시하지 않는다.
- 정책 guard는 원래 작업 위치에서 예산·깊이·식 frame을 청구한 뒤 실행하고 질의별 판정 snapshot을
  같은 순서로 재생한다. 실패한 guard를 완료 방문으로 표시하던 경로를 닫아 같은 질의의 재시도에서도
  stale 인증서를 승인하지 않는다.

## [0.8.1] - 2026-10-05

### Fixed

- 생성자 carrier의 optional callback은 명시적인 own data 속성일 때만 기본값 선택을 증명한다. 상속된
  `toString`·`constructor`를 읽는 누락 키를 Date fallback으로 확정하던 경로를 미해석으로 보존한다.
- carrier 메서드의 매개변수 진입·암묵적 평가를 본문보다 먼저 감사해 default에서 instance가 외부로 전달되는
  경로를 막는다. 초기 runtime 매개변수·async/generator 및 증명하지 못한 평가를 보수적으로 거부한다.
- parameter-property·필드·메서드의 runtime slot 충돌과 prototype-sensitive 저장을 emit 방식에 기대지 않고 감사한다.
- 일반 선언 메서드의 target 조회는 carrier 필드·bag 격리와 분리해, inert한 직접 호출의 반환·지역 저장 및 호출 이후 await에서 기존 target을 보존한다. 조회 전의 모르는 효과는 계속 미해석이다.
- 다른 메서드의 수신자 탈출과 내부 호출 인자를 함께 감사하고, 이미 완료된 carrier 증명의 memo·wrapper 메서드 target을 보존한다. 실제 allocation의 계층·가장 가까운 runtime 멤버와 모순된 직접 target도 값 흐름으로 넘긴다.

## [0.8.0] - 2026-10-04

### Added

- 직접·반사·prototype mutation의 연산·수신자·키·인자 근거를 보존하고, mutator 값 탈출·불완전 별칭·legacy accessor를
  opaque로 유지한다. visible prototype 변경으로 과거 본문을 직접 확정하던 경로를 무효화한다.
- 닫힌 생성자 의존성 carrier와 mutation 부수효과 범위를 제한적으로 증명한다. instance/bag 탈출과 setter 위험,
  Date 기본값·projection 완전성을 확인하며 primitive 배열의 기존 own-index 쓰기도 엄격한 계약 안에서만 분리한다.
- genuine private native Map registry의 factory 반환값을 추적하고, 정확한 primitive 키만 제한적으로 일치를 좁힌다.
  모르는 키·iterator·escape·mutation·SDK 값은 불확실성을 보존하고 delete/clear는 가능한 값을 제거하지 않는다.

## [0.7.0] - 2026-10-03

### Added

- 설치된 Next.js 16.2.7 `next/cache`의 genuine `unstable_cache` wrapper 호출에서 원래 프로젝트 callback으로
  `bound` 실행 위임 간선을 낸다. named import·직접 namespace 멤버와 bounded immutable const wrapper 별칭만
  허용하며, SDK 버전·선언 provenance·관찰된 쓰기를 확인한다. cache hit로 실행이 생략될 수 있고, JSON을 거친
  반환 identity와 callback 매개변수 인자 흐름은 추적하지 않는다. 모르는 callback·변경·shadow·augmentation·
  optional/spread·open/opaque 경로는 미해석으로 보존하고 같은 이름의 일반 프로젝트 함수 흐름은 유지한다.

## [0.6.0] - 2026-10-02

### Added

- 모르는 반사 대상에 대해, 안정한 닫힌 동기 함수가 반환한 plain object literal이 직접 객체 구조 분해 또는
  한 단계의 닫힌 factory wrapper 투영으로만 소비되는 경우에 한해 literal identity를 증명한다. 알려진 반사
  대상, 구조적 타입의 비겹침, 전체 객체 탈출, 전개·계산 키·메서드/접근자·`__proto__`·`then`, spread prefix,
  lexical `arguments`, optional/default/rest/대입·전달 매개변수, 열린·opaque·async/generator factory 경로는 계속 닫힌다.
  named import는 지원하지만 namespace/member와 괄호로 감싼 함수 호출은 보수적으로 미룬다.
- 같은 external-module의 private top-level `let` cache도 직접 버리는 `memo =`/`memo ??=` object write 한 번과
  안정한 반환 factory, 좁은 null/undefined guard만 있을 때 identity를 증명한다. export, 전체 객체·멤버 사용,
  setter, 복합·논리 대입, null/undefined 외 reset, 추가 object write는 닫힌다.

## [0.5.0] - 2026-10-02

### Added

- 닫힌 프로젝트 함수 선언에 직접 넘긴 익명 인라인 화살표·함수 식 callback의 매개변수에, 그 함수가 직접 호출한
  인자의 값을 bound callable 흐름으로 전달한다. 반환 closure 안의 호출과 닫힌 wrapper의 callable 매개변수 호출도
  따른다. 이름 있는 함수 식·전개·대입·탈출·열린 또는 프로젝트 밖 팩터리·혼합되거나 외부인 maker·모르는 호출 인자는
  미해석과 원래 unresolved 계수를 유지한다.

## [0.4.0] - 2026-10-02

### Added

- 호출 그래프가 닫힌 callback 매개변수, 프로젝트 함수가 반환한 callable, 생성자에서 대입한 callback과
  안전하게 읽은 이름 있는 메서드를 bounded value flow로 추적한다. 객체·함수 혼합이나 열린·반사적·몽키 패치
  흐름은 원래 `unresolved-calls:` 이유를 유지하고 candidate로 과대 추정하지 않는다. 이름 있는·계산된 속성
  삭제와 `Reflect.deleteProperty`도 값 모르는 쓰기로 보존하되, 닫힌 nominal 클래스 계보와 겹칠 수 없는 반사
  대상은 관계없는 호출을 오염시키지 않는다.


### Fixed

- 함수 재대입·반사/계산 쓰기·삭제·데코레이터·generic 반사 대상의 불확실성과 getter 실행 효과,
  export binding 별칭, 운영/테스트 분리 및 full/partial 미해석 계수를 보존한다. 호출을 변수 초기화
  노드로 잘못 확정하던 경우는 미해석으로 바로잡으므로 전체 미해석 수가 증가할 수 있다.
- 참조 완전성·callable 경로 조회에 공용 인덱스를 써 반복 AST 순회·경로 맵 재생성을 줄인다.
- 전체 제품 검사 한도를 CI job 10분 안의 8분으로 조정하고 timeout을 미완료로 명시한다.
  제품 검사는 모두 실행하며 라인·함수·분기 커버리지 기준 90%를 유지한다.

## [0.3.0] - 2026-10-01

### Added

- `reach`·`impact --entry-points`가 생산자가 관찰한 페이지·서버 액션 등의 진입점 표식을
  `symbol.entries`에 싣는다. 기본 출력은 유지하며 지원하는 isthmus 소비자에서 비HTTP 영향 보고에 쓴다.

## [0.2.0] - 2026-10-01

### Fixed

- SQL FROM/JOIN의 테이블 값 함수를 관계로 추측하지 않고 미해석 피연산자로 센다.

### Added

- `routes --role client`: 웹·React Native 전역 fetch, axios와 ky 요청을 route-call로 낸다.
  라이브러리별 URL 결합·UTF-8 위치·그래프 심볼 id·테스트 제외·민감 경로 마스킹·보수적 limitation을 검증했다.
  공유 URL 벡터 38개와 실제 HTTP 오라클 27개(axios 1.20.0·ky 1.10.0/2.1.0)를 추가했다.

## [0.1.0] - 2026-09-30

첫 발행이다. npm 패키지 `tsograph`, 실행 명령 `tsograph`. Node.js 22.18.0 이상이 필요하고, 출력을 이으려면
isthmus-cli 0.10.0 이상이 필요하다(http·`trace`·`language-traversal`을 소비하는 첫 isthmus 발행본).

### 요약

- `tsograph openapi`: Swagger 2.0·OpenAPI 3.0.x/3.1.x(JSON·YAML) → isthmus bridge-facts v1 http `route-contract`.
  서버 접두사 합성, 정규 경로 템플릿, fail-closed limitation, 입력 크기·깊이·alias 상한.
- `tsograph routes --role server`: Next.js App Router·Pages Router API와 Node 백엔드(Hono 4, Express 4·5,
  Fastify 4·5, Koa + @koa/router, NestJS 10–12) → http `route-decl`. 등록 순서 디스패치(`order`),
  `paramConstraints`·`dynamicScope`·`limitationScopes`를 싣는다.
- `tsograph schema`: Prisma 스키마·Prisma Client, Drizzle·TypeORM·Sequelize 6·knex, 원시 SQL 드라이버,
  Cloudflare D1, 원시 SQL → persistence `relation-use`. 이름 규칙은 각 라이브러리 소스와 오라클 기록으로 확인했다.
- `tsograph graph`·`reach`·`impact`: TypeScript 컴파일러 API 호출 그래프 → `tsograph-graph` v1 스냅샷과 isthmus
  `language-traversal` v1. 인터페이스·의존성 주입 호출을 `bound`·`candidate` 간선으로 잇고 `--dispatch`
  (기본 `bound`)·root별 `evidence`·`unresolvedCalls`를 낸다.
- 안정 심볼 id: 이름 있는 선언과 인라인 콜백 핸들러가 graph·routes·schema에서 같은 id(`symbol.usr`)를 가져
  isthmus `trace`가 route → 핸들러 → relation-use를 정확한 문자열 일치로 잇는다.

아래는 개발 중 기록한 세부 변경이다.

### Changed — 인라인 콜백 id (graph·reach·impact·routes·schema)

- 호출·`new` 인자로 바로 넘긴 화살표·함수 식(인라인 콜백)이 자기 그래프 노드와 id를 갖는다:
  `<콜백 식이 속한 스코프 id>.<호출 대상>(<키 인자>)[~n]`(`src/app.ts#<module>.app.get("/users")`,
  `src/lib/jobs.ts#listJobs.items.map()`). 감싼 콜백(`asyncHandler(async …)`)은 인자 사슬의 가장 바깥 호출이 이름을 주고,
  호출 대상 사슬 안의 호출·`new`는 `…`로 줄이며, 키 인자는 앞쪽 정적 키(문자열·템플릿·이름 사슬·그 배열) 최대 2개다.
  같은 스코프·같은 조각은 소스 순서로 `~2`…를 붙인다. 줄·열을 쓰지 않아 무관한 수정에 흔들리지 않는다. 규칙은 README
  "Inline callback ids"에 있다.
- graph: 담은 노드에서 콜백 노드로 새 간선 종류 `contains`를 잇는다(kartograph의 어휘적 포함 선례). 콜백을 부르는 쪽이
  대개 외부라, 이 간선이 담은 노드에서의 도달과 콜백 안에서의 역방향 영향을 잇는다. 콜백 안의 호출은 콜백 노드에서 나간다.
- routes: 인라인 핸들러의 `symbol.usr`가 감싼 선언·`<path>#<module>` 대신 핸들러 콜백 id다. 자기 노드를 얻지 못한 인라인
  핸들러(계산된 이름 멤버 안)만 `framework-dispatch-unmodeled:`로 알린다.
- schema: 인라인 콜백 안의 relation-use가 콜백 id를 `symbol.usr`로 싣는다. 모듈 최상위 콜백(`describe`·`it` 테스트 포함)
  안의 사실도 usr가 생겨 `missing-relation-usrs:`가 줄어든다.
- 이름 있는 선언의 id는 그대로다. 인라인 콜백이 없는 프로젝트의 출력은 바이트 단위로 같다. 인라인 콜백이 있으면
  `graphRevision`·그 안의 사실 usr·reach/impact의 depth(콜백 한 단계)가 바뀐다. 함수 안에서 콜백을 품은 초기값을 받은
  지역 변수는 더는 이름 조각이 아니다(예: `const handler = wrap(async () => …)`의 콜백은 `#f.handler`가 아니라 `#f.wrap()`).
  그래서 그 지역 변수를 부른 `handler()`는 `unresolved-calls:`의 `indirect`로 셀 수 있지만, 담은 함수가 `contains`로 콜백을
  이으므로 도달 집합은 같다. 전에는 `const rows = ids.map(async …)` 같은 지역 변수 노드에 들어오는 간선이 없어 담은 함수의
  reach가 콜백 안 호출을 놓쳤는데, 이제 `contains`로 잇는다.
- 합성 fixture `fixtures/graph/hono-d1-inline`·`fixtures/graph/express-pg-inline`(마이그레이션 SQL 포함)과 route → 인라인
  핸들러 → relation-use 사슬 테스트를 더했다. Node 라우트 오라클 기록을 새 usr로 다시 기록했다(모든 탐침 통과).

### Added — schema: Node ORM·원시 SQL 드라이버·Cloudflare D1

- schema: Drizzle·TypeORM·Sequelize 6·knex·원시 SQL 드라이버(`pg`·`mysql2`·`mysql`·`better-sqlite3`·`sqlite3`·
  `@libsql/client`·`postgres`·`@neondatabase/serverless`·`@vercel/postgres`·`@planetscale/database`)·Cloudflare D1의
  테이블·컬럼 선언과 쿼리를 `relation-use` 사실로 낸다. 전에는 이 패키지를 쓰는 파일 수만
  `unsupported-db-packages:`로 셌다. 이름 규칙은 각 라이브러리 소스로 확인했고(Drizzle casing, TypeORM
  `DefaultNamingStrategy`, Sequelize inflection 복수화·`underscored`·연관 외래 키) [docs/PERSISTENCE.md](docs/PERSISTENCE.md)에
  출처와 함께 적었다.
- schema: 이름 해석에 프로젝트 소스만 담은 TypeScript Program의 심볼 해석만 쓴다(lib·`node_modules` 없음, 실행·타입
  추론 없음). 지원 패키지 import나 `D1Database` 언급이 없으면 이 단계를 건너뛴다.
- schema: ORM 선언 사실은 Prisma와 같은 `#model:` 선언 이름공간(`<선언 파일>#model:<테이블 변수·Entity·Model>[.<키>]`)을
  쓴다. 새 이름공간이 없으므로 isthmus capture의 root 위생 표를 바꿀 필요가 없다.
- schema: limitation 접두사 `unresolved-orm-receivers:`·`orm-naming-unverified:`·`unreadable-orm-declarations:`를 더한다.
  `unsupported-db-packages:`에는 Kysely·Objection·MikroORM·pg-promise·sequelize-typescript·`sqlite`·MSSQL·Oracle·slonik만 남는다.
- schema: ORM·드라이버 게이트가 받은 보간 템플릿 문자열(과 그것을 담은 const)은 원문에 이름으로 쓴 관계를 정적 사실로,
  전체를 dynamic 사실로 낸다(`IN (${placeholders})` 관용구). 게이트가 읽은 SQL은 소문자여도 읽고, 게이트 없는 대문자
  SQL 스캔은 같은 리터럴을 다시 읽지 않는다. Prisma `$queryRawUnsafe` 규칙은 바꾸지 않았다.
- schema: `.d.ts` 파일을 탐색에 포함해 D1 바인딩 선언(`interface Env { DB: D1Database }`)만 읽는다(소스로 파싱하지 않는다).
- experiments/orm-naming-oracle: 합성 fixture(`fixtures/schema/{drizzle-d1,typeorm,sequelize,knex}-app`)를 실제 라이브러리로
  실행해(drizzle-kit DDL→sql.js, TypeORM `sqljs`, Sequelize pg-mem, knex `toSQL()`) 이름을 기록하고,
  `src/schema/orm/oracle.test.ts`가 오프라인으로 100% 일치를 검사한다.
- fixtures: `prisma-app`의 지원 표면 밖 예시를 TypeORM에서 Kysely로 바꾼다(TypeORM은 이제 읽는다).

### Added — Node 백엔드 라우트 선언

- routes: `tsograph routes --role server`가 Next.js 밖의 Node 백엔드 — Hono 4, Express 4·5, Fastify 4·5, Koa + @koa/router
  12–15(koa-router 12–14), NestJS 10–12(Express·Fastify 어댑터) — 의 `route-decl`을 낸다. 규칙은 npm 레지스트리에서 받은 패키지
  소스로 확인했고 출처는 `docs/NODE-ROUTES.md`에 적었다. 프레임워크는 루트 `package.json` 의존성으로 감지하고 주 버전은 잠금
  파일(없으면 선언 범위)로 정한다. 경로 문법이 주 버전마다 다른 Express·@koa/router는 주 버전을 모르면 두 문법이 같은 결과일
  때만 정적 사실로 낸다.
- routes: 등록을 실행 순서대로 모으는 정적 해석기를 더한다. 모듈 최상위와 라우터를 넘겨받거나 만드는 프로젝트 함수를
  걷고(깊이 8), import·재수출·CommonJS `require`/`module.exports`·팩토리·`this.app`·Hono `basePath()`·Fastify 플러그인·
  `fastify-plugin`을 따라간다. 조건부 등록은 사실 대신 템플릿 스코프를 단 `route-coverage:`다.
- routes: 등록 순서로 요청을 고르는 Hono·Express·Koa·NestJS(Express)가 있으면 문서가 `dispatch: "registration-order"`이고
  `order: {group, index}`를 싣는다. 요청을 넘길 수 있는 핸들러(`next` 매개변수·`@Next()`), 다른 모듈·조건부 등록, exclusive
  라우터, host·헤더 버전 필터는 순서 없이 `route-dispatch-order-unknown:`으로 알린다(isthmus #128 규칙). 내보내기 전에
  `dispatch.validate` 규칙으로 다시 검사한다.
- routes: `paramConstraints`(`int`·`slug`·`regex`·`path`), `caseInsensitive`, `narrowed`, dynamic 선언의 `dynamicScope`
  (isthmus #133), 0세그먼트 catch-all 접두사 decl, find-my-way·Express 4 `*`의 빈 값 변형 decl을 낸다. 인라인 핸들러의
  `symbol.usr`는 감싼 선언(또는 모듈 스코프)이고 `framework-dispatch-unmodeled:`로 알린다.
- graph: Node 백엔드 라우트 핸들러를 `route-handler` 진입점으로 표시한다.
- experiments: `experiments/node-routes-oracle/`가 합성 fixture 9개를 실제 프레임워크로 실행해 tsograph 예측과 대조한다
  (정밀도·재현율 100%, 탐침 756개). `src/routes/node/oracle-replay.test.ts`가 기록을 오프라인으로 다시 본다.
- conformance: isthmus `2954375`의 공유 벡터로 다시 벤더링하고, `dispatch.validate`·`scope.dynamic-validate` 사례를 제품
  검증기(`src/exchange/dispatch-order.ts`·`dynamic-scope.ts`)로 실행한다.

### Changed

- routes: framework 제공 경로 limitation에 isthmus http `limitationScopes`를 싣는다. `public/`은
  `[basePath 또는 /]` 접두사 + `GET`·`HEAD`, 구 규칙 `static/`은 `basePath/static` + `GET`·`HEAD`, `/_next`는
  `basePath/_next`로 좁힌다(Next.js 16.2.7 `server/lib/router-utils/filesystem.js`·`server/lib/router-server.js`로
  확인). 전에는 `public/`이 하나만 있어도 문서의 모든 호출이 error를 증명할 수 없었다. 설정을 끝까지 확정하지
  못했으면(감싼 호출·열거할 수 없는 키·비리터럴 `basePath`) 스코프를 생략하고, `static/`·`/_next`는 `i18n`(기본
  locale 접두사)이, `/_next`는 `assetPrefix`(자동 rewrite)가 있으면 생략한다. `public/`을 파일 목록으로 좁히지 않는
  이유는 빌드 단계가 그곳에 파일을 만들 수 있어 상한을 증명할 수 없기 때문이다.
- routes: `app/`·`pages/`가 있으면 `/_next` 엔드포인트(빌드 자산·이미지 최적화·데이터 경로)를, 루트 `static/`이
  비어 있지 않으면 구 규칙 정적 파일을 `framework-provided-routes:`로 알린다. 전에는 알리지 않아 이 경로의 호출이
  거짓 error가 될 수 있었다.
- conformance: isthmus `76b6141`의 공유 벡터로 다시 벤더링한다. `url-compose.json`에 더해진 `base-join/spring-*` 13개는
  `producer:kartograph` 대상이고 tsograph는 `url-compose` 사례를 실행하지 않는다. 새 suite `http-dispatch.json`은 해시만
  대조한다 — 서버 문서가 `specificity`라 `order`를 내지 않아 `dispatch.validate`의 대상 필드가 없다.
- conformance: isthmus `78d3dee`의 공유 벡터로 다시 벤더링한다(`http-template.json`의 Spring 사례는
  `producer:kartograph` 대상이라 건너뛰고, 새 suite `http-limitation-scope.json`의 `scope.validate` 사례로 스코프
  검증기를 검사한다). 벤더링한 모든 벡터 파일을 `SHA256SUMS`와 대조한다.

- reach·impact: 그래프 노드가 아닌 root id가 하나라도 있으면 표준 출력 없이 64로 끝나던 동작을 계약(isthmus
  `language-traversal` v1)과 형제 생산자(cartograph·kartograph)에 맞춘다. 나머지 root로 문서를 내고, 그런 id는 요청한
  자리에 `symbol` 없는 `roots` 항목으로 남기며 `truncated: true`·`truncationReasons: ["root-not-found"]`·`root-not-found:`
  limitation을 단 뒤 64로 끝난다. isthmus capture가 relation-use의 선언 쪽 usr(`#model:`·`#typedsql:`)까지 root로 넘기면
  순회 전체가 빈 출력으로 죽던 문제를 고친다. limitation과 표준 오류는 선언 이름공간 id와 모르는 id를 구별해 알린다.

- schema: 스키마 선언 사실(`<스키마 경로>#model:<Model[.field]>`)과 TypedSQL 사실(`<sql 경로>#typedsql:<이름>`)에
  그래프 노드가 아닌 이름공간의 `symbol.usr`를 싣는다. isthmus trace가 이들을 `relation-use-without-symbol`이
  아니라 닿지 않은 선언으로 읽게 하기 위해서다.
- schema: limitation 접두사 `missing-relation-symbols:`를 isthmus 체인 전용 접두사 `missing-relation-usrs:`로
  바꾼다(정보용, 심각도 영향 없음).
- schema: `export default <식>`의 식 안 사실은 심볼 `<경로>#default`를 갖는다(전에는 심볼 없이
  `missing-relation-symbols:`로 셌다). Pages Router 핸들러 id와 같게 하기 위해서다.

### Added

- 인터페이스·의존성 주입 디스패치: 인터페이스·구조 타입 수신자로 부른 메서드 호출(`this.deps.store.findX()`,
  `deps.repository.save()`)을 요구 기반 전체 프로그램 값 흐름으로 잇는다. 수신자로 흘러드는 관찰된 값이 모두
  프로젝트 클래스 인스턴스·객체 리터럴이면 구현마다 `bound` 간선을, 하나라도 모르면(`any`·외부 값·스캔 밖 호출자)
  bound 없이 `implements`하거나 수신자 타입에 대입 가능한(`TypeChecker.isTypeAssignableTo`) 프로젝트 구현 전부로
  `candidate` 간선을 낸다. deps 객체·생성자 매개변수·팩터리·기본 매개변수·모듈 싱글턴·`super` 인자를 따라간다.
  진입점·진입점 파일의 내보내기·동적 import 대상·메서드와 콜백의 매개변수·값으로 새어 나간 함수·데코레이터 클래스는
  열린 자리로 보고, 공개 패키지(`package.json` main·exports 등)나 불완전한 스캔에서는 모든 내보내기와 비공개가 아닌
  속성도 연다. 테스트 소스는 별개 프로그램으로 보아 목이 운영 호출의 bound를 막지 않게 한다. 자기 순환 자리
  (`this.store = this.store.withCache()`)는 고정점까지 되풀이하고, 속성 쓰기·메서드 떼어 내기는 수신자 흐름이 그 값을 담지
  않음이 증명될 때만 제외하며(타입으로는 제외하지 않는다), 반사적 쓰기·메서드 데코레이터·mixin·`bind`·재내보내기 배럴을 거친 동적 import도 열린 자리로 본다.
- 간선 근거 `evidence`(`direct`·`bound`·`candidate`)를 스냅샷에 싣고, 노드별 모드별 미해석 호출 수
  `unresolvedCalls`를 더한다. `graphRevision`이 둘을 덮는다.
- reach·impact `--dispatch direct|bound|candidates`(기본 `bound`)와 language-traversal v1 선택 필드: 문서 `dispatch`,
  `reached[].evidence`(깊이 상한 안에서 닿는 모든 root — 64개 상한으로 빠진 root 포함 — 각각의 가장 강한 등급 중
  가장 약한 것, root별 하한), `reached[].unresolvedCalls`·`roots[].unresolvedCalls`(1~1,000,000, 0이면 생략, root가
  도달 정점이기도 하면 같은 값). 등급 비교는 약한 간선 출발점에 닿는 root만 비트 집합으로 정확히 구한다. 단일 패스
  오라클 테스트를 등급까지 넓혔다. isthmus `feature/trace-evidence-tiers` 파서로 검증했다.
- GLM 리뷰 반영: 참조 색인이 모든 속성 접근 이름·문자열 리터럴 원소 접근을 풀고(파일 안 `namespace`의 `new App.Repo()`,
  `App["load"]()`), 색인된 호출이 없는 함수·생성자는 엄격한 문법 재검사(이름이 같은 토큰이 자기 선언 이름뿐)로 참조가 없음을
  증명할 때만 "호출 없음"으로, 아니면 모름으로 둔다. 속성 사슬 끝의 네임스페이스(`App.Repo[key]`,
  `const { run } = App.Repo`, `helpers.sub[key]`)도 값으로 쓰이면 연다. 되풀이한 `var` 선언은 초기값을 합치고, 프레임워크 파일
  (`export *`만 있는 route 포함)의 재내보내기와 ES 모듈이 아닌 파일의 최상위 선언을 연다. 흐름 질의에 식 깊이 상한과 스택
  초과 → 모름 변환을 두고 `dispatch-budget:`으로 알린다. 이름으로 찾는 쓰기·읽기·수신자 흐름을 메모하고 파일 색인·모듈
  해석을 한 번만 한다(합성 1,500모듈 21.7초 → 2.5초). 근거 등급 비트 집합에 64 MiB 상한과 부풀리지 않는 근사
  (`evidence-approximated:`)를 두고, `unresolvedCalls` 상한 적용을 `unresolved-calls-capped:`로 알린다.
  `limitationsByMode`를 필수로 한다.
- limitation `bound-dispatch:`·`candidate-dispatch:`·`dispatch-budget:`, 문서 전용 `evidence-approximated:`·
  `unresolved-calls-capped:`. reach·impact 문서의 `unresolved-calls:`·`partial-dispatch:`
  인터페이스 계수는 모드가 이은 호출을 뺀다(스냅샷은 direct 기준).
- 합성 fixture `fixtures/graph/di-dispatch`(주입 방식별 bound, 여러 조립 지점의 여러 구현, 증명하지 못하는 자리).
- reach·impact 순회를 root별 탐색에서 다중 출발 단계 동기 단일 패스로 바꾼다(root 10,000개 × 정점 2만 개
  합성 그래프에서 37.2초 → 4.4초). 더 작은 root 65개를 가진 심볼에서 큰 root 전파를 멈추고, via 동률은
  작은 root 인덱스 → 작은 선행 id로 정한다. 옛 알고리즘을 오라클로 둔 무작위 비교 테스트를 더한다.
- 콜백·참조 간선이 값 별칭·속성 별칭·객체 구조 분해를 따라가고, 전개 인자(`emit(...fns)`)를 콜백으로 본다.
- language-traversal v1 개정 반영: 다른 root에서 닿는 root도 `reached`에 싣고(`roots`는 자기 인덱스를 뺀
  다른 root만, depth·via도 그 기준), 자기 자신에게서만 닿는 root는 싣지 않는다. 모든 테이블을 root로 준
  다중 root 순회에서 서로 닿는 root가 사라지던 정보 손실을 막는다.
- `tsograph graph --project <root>`, `tsograph reach --project <root> <id>...`, `tsograph impact --project <root> <id>...`:
  TypeScript 컴파일러 API(Program + TypeChecker, 프로젝트 tsconfig/jsconfig, JS 허용)로 호출 그래프를 만들고,
  스냅샷(`tsograph-graph` v1, `graphRevision` = 노드·간선 해시)과 isthmus `language-traversal` v1
  (`dependencies`·`dependents`, root 출처 보존, depth 1~128, `--max-depth`·`--max-reached`·`truncationReasons`,
  `rootsTruncated`, `--generated-at`, git HEAD `revision`)을 낸다. 모르는 id는 목록과 함께 종료 코드 64다.
- 간선 `call`·`new`·`callback`·`reference`·`jsx`·`alias`·`initializer`. import 별칭·재내보내기·기본 내보내기·
  동적 import 구조 분해·객체 리터럴 멤버를 checker로 잇고, 인터페이스 메서드는 수신자 초기값으로 증명한
  구현만 잇는다. 매개변수·`any`·계산된 호출·풀리지 않는 import는 `unresolved-calls:`, 재정의 메서드는
  `overridden-methods:`, 타입 없는 패키지는 `missing-dependencies:`로 센다(추측하지 않는다).
- 진입점 표식(`route-handler`·`scheduled`(vercel.json crons)·`server-action`·`page`·`metadata-route`·
  `middleware`·`instrumentation`)과 HTTP 밖 진입점의 `non-http-entries:` limitation.
- 합성 fixture `fixtures/graph/next-prisma`(모든 간선 종류, 모듈 사이 해석, 순환, 다중 root, route → 테이블)와
  isthmus `language-traversal` 파서·`trace`로 왕복 검증했다.
- 안정 심볼 id 형식 `<프로젝트 기준 POSIX 경로>#<선언 경로>`(모듈 스코프 `#<module>`, 이름 없는 기본 내보내기
  `#default`, 별칭·재내보내기·구조 분해 내보내기는 `#<내보낸 이름>` export 노드)를 정하고, 이 값을 routes
  route-decl과 schema relation-use(소스 사실만)의 `symbol.usr`로 싣는다. `qualifiedName`은 그대로다.
  isthmus trace가 생산자 id를 정확한 문자열 일치로만 잇기 때문이다.
- routes: optional catch-all 접두사 decl에 `catchAllPrefix: true`를 단다(usr가 생겨 isthmus 요구를 채운다).
  usr가 없는 CommonJS 핸들러는 표식 없이 내고 `missing-route-usrs:`로 센다.
- `tsograph routes --role server --project <root> [--service <name>] [--include-tests] [--format json]`:
  Next.js App Router route handler(`app/**/route.<ext>`, `src/app` 포함)와 Pages Router API route
  (`pages/api/**`)를 isthmus bridge-facts v1 http 문서(`platform: "js"`, `roles: ["server"]`,
  `dispatch: "specificity"`, `sourceSets`, `route-decl` 사실)로 낸다. Next.js 동작은 next@16.2.7 패키지의
  소스·번들 문서로 확인했고(README 표), isthmus main 소비자로 검증했다.
- 내보내기 형태(함수·const·구조 분해·`export { x as GET }`·재내보내기)를 이름으로 확정하고, `export *`·
  CommonJS는 추측하지 않고 `route-coverage:`로 센다. Pages Router는 method를 알 수 없어 `ANY`다.
- 경로: route group 생략, `_` 비공개 폴더 제외, `[x]` → `{}`, `[...x]` → `{**}`, `[[...x]]` → `{**}`와
  접두사 decl, basePath 접두사, trailingSlash·skipTrailingSlashRedirect에 따른 `strict`/`optional`.
  `@slot`·intercepting route·부분 동적 세그먼트·Next가 거부하는 이름은 모델링하지 않고 limitation으로 낸다.
- `next.config.*`를 실행 없이 읽는다. 함수 내보내기·비리터럴 basePath는 `pathAnchor: "base"`와
  `unresolved-route-prefix:`, rewrites·redirects·i18n·proxy/middleware·메타데이터 파일·`public/`은
  `framework-provided-routes:`, package.json의 next 범위가 16.x가 아니면 `route-framework-version-unknown:`.
- 결정: `symbol.qualifiedName`을 `<파일>#<내보낸 이름>`으로 둔다. 감싼 설정(`withX(config)`)은 안쪽 리터럴을 쓰고 `unresolved-route-prefix:`로
  알린다.
- symlink 규칙을 최상위 후보까지 넓힌다: `app`·`pages`·`src`·`src/app`·`src/pages`·`public`·`next.config.*`·
  `package.json`이 symlink면 `stat` 대신 부모 목록으로 판별해 따라가지 않는다(프로젝트 밖 트리·설정을 읽던
  문제 수정). 최상위 라우터 위치는 `route-coverage:`에 이름을 적고, symlink 설정은 `unresolved-route-prefix:`와
  base 앵커, 끊어진 symlink는 없는 파일로 본다. Pages Router optional catch-all API route 지원을 Next 문서와
  matcher 소스로 확인해 테스트로 고정한다.
- `CommandFileSystem.listDirectory`(symlink를 따라가지 않는 디렉터리 읽기)와 `RouteDeclFact`·
  `RouteDeclDocument` 교환 타입을 더한다. 구문 트리를 읽기 위해 `typescript`를 런타임 의존성으로 옮긴다.
- `tsograph schema --project <root> [--format json]`: Prisma 스키마·Prisma Client 사용·원시 SQL을
  isthmus bridge-facts v1 persistence 문서(`platform: "js"`, `target: "persistence"`,
  `relation-use` 사실)로 바꾼다. schemagraph 카탈로그 문서와 isthmus `check --pairs`로 왕복 검증했다.
- Prisma 스키마: prisma.config·기본 위치·다중 파일 폴더 탐색(7.8.0 CLI 규칙), 모델 테이블·스칼라
  컬럼·암시적 다대다 조인 테이블(`_AToB`, `A`·`B`) 사실, `@map`·`@@map`·`@@schema`·`@ignore`·
  `@@ignore`·composite type·`Unsupported` 처리. 이름 규칙은 Prisma 소스로 확인한 버전 범위만 인정하고
  (잠금 파일로 판정), 모르는 버전은 규칙마다 갈리는 이름만 dynamic과 `prisma-naming-unverified:`로 낸다.
- Prisma Client: 구문으로 증명한 클라이언트 출처(생성·타입 표기·팩토리·`$transaction` 콜백·클래스
  멤버·파일 사이 import/재수출/CommonJS/동적 import 고정점)만 인정하고, delegate 접근과 호출 인자의
  스칼라 필드 키를 사실로 낸다. 추적하지 못한 수신자는 개수로만 센다.
- 원시 SQL: dartograph·cartograph와 같은 공유 SQL 관계 추출기 포트와 같은 벡터. `$queryRaw` 태그
  템플릿 보간은 바인드 파라미터로 읽고, `…Unsafe` 보간·비리터럴은 dynamic, TypedSQL `.sql`, 대문자
  SQL 리터럴을 읽는다.
- 심볼 형식 `<경로>#<선언 이름>`(스키마 사실은 모델 이름), 지원 표면 밖 ORM·드라이버·D1·비관계 저장소
  사용 계수 limitation.
- `tsograph openapi <spec> --service <name> [--project <root>] [--format json]`:
  Swagger 2.0·OpenAPI 3.0.x/3.1.x(JSON·YAML)를 isthmus bridge-facts v1 http 문서
  (`platform: "openapi"`, `target: "http"`, `roles: ["server"]`, `route-contract` 사실)로 바꾼다.
  isthmus http 절은 아직 초안이며, 이 출력은 개발 중인 isthmus 소비자로 왕복 검증했다.
- 서버 경로 접두사 합성(3.x servers·path/operation 수준 재정의, 2.0 basePath), 정규 경로 템플릿
  (세그먼트 전체 `{}`, 부분 세그먼트 골격, RFC 3986 percent-encoding), UTF-8 바이트 열 위치.
- fail-closed 규칙: 열린 서버 변수·상대 서버 URL·잘못된 basePath는 `pathAnchor: "base"`와
  `unresolved-contract-servers:`, 다중 파라미터 세그먼트·읽지 못한 path item·모르는 필드는
  `contract-coverage:`로 알린다.
- 서버 URL의 열린 변수는 리터럴 host 라벨 안쪽일 때만 경로와 무관하다고 본다.
  `https://api{env}/x`처럼 authority/경로 경계에 붙은 빈·미선언 변수가 root로 확정되던 문제를
  고치고, 경계·port·userinfo·scheme에 닿는 변수는 base로 낸다.
- 파서가 던지는 스택 초과와 예상하지 못한 내부 예외도 종료 코드 2로 끝낸다.
- 중복 매핑 키 처리를 위치별로 나눈다: 루트·`paths`·path item(`$ref`로 따라간 것 포함)·
  읽는 operation 키·서버 객체와 변수·따라간 포인터 키의 중복은 코드 2로 거부하고, 그 밖
  (`components.schemas` 등)의 중복은 첫 값을 쓰고 `duplicate-mapping-keys:` limitation으로 알린다.
  실제 스펙이 schemas의 중복 정의 하나로 전체 거부되던 문제를 고친다.
- 입력 안전: 16 MiB 상한, 엄격한 UTF-8, 단일 YAML 문서, 파싱 전 노드 수·flow 깊이 사전 검사,
  선형 시간 중복 키 검사, merge key·alias 키 거부, alias 역참조 상한, 로컬 `$ref`만, 사실
  100,000개(생성 전 계수)·출력 16 Mi 문자 상한, operationId 1,024자 상한.
- isthmus `conformance/http-template.json` 공유 벡터 훅(벡터가 없으면 건너뜀).
- 저장소 골격: TypeScript ESM CLI, `node --test` 타입 제거 실행, 커버리지 90% 게이트,
  clean build와 CLI 계약 검증, CI(ubuntu·macos).
