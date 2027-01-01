# tsograph

<img src="https://raw.githubusercontent.com/ictechgy/tsograph/main/icon.png" alt="tsograph의 물총새 마스코트" width="112" height="112" align="right">

**에이전트는 `grep`한다. `tsograph`는 TypeScript/JavaScript 저장소에서 `grep`이 증명하지 못하는 것을 답한다. 이 함수를 실제로 누가 부르는지, 핸들러가 어떤 URL을 받는지, 라우트가 어떤 테이블에 닿는지.**

[English](README.md)

`grep`은 `listJobs`라는 글자를 찾는다. 하지만 그것이 호출인지 재내보내기인지 가리지 못하고, 인터페이스 너머의 `this.deps.store.findItem()`을 따라가지 못하며, `/api` 아래에 붙인 `router.get('/users')`가 `/api/users`를 받는다는 것도 알지 못한다. `tsograph`는 프로젝트를 실행하지 않고 TypeScript 컴파일러 API로 읽어 라우트, HTTP 호출, 테이블 사용, 호출 그래프를 정적 사실로 낸다. 증명하지 못한 부분은 추측하지 않고 `limitations`에 적는다.

## 30초 빠른 시작

```sh
npm install -g tsograph    # Node.js 22.18.0 이상

# listJobs를 바꾸면 어디가 영향을 받나? 심볼 하나에 한 줄, 에이전트 컨텍스트에 맞춘 출력이다.
tsograph impact --project . --format agent 'src/lib/jobs.ts#listJobs'
```

```text
[IMPACT] listJobs | reached:5 | depth:2 | dispatch:bound
  d1 src/app/api/jobs/route.ts:8 GET [direct] | export async function GET() {
  d1 src/components/job-list.tsx:3 JobList [direct] | export async function JobList() {
  d1 src/lib/index.ts:1 listJobs [direct] | export { listJobs, createJob as addJob } from './jobs';
  d1 src/lib/jobs.ts:18 countJobs [direct] | export default async function countJobs() {
  d2 src/app/jobs/page.tsx:4 JobsPage [direct] | export default async function JobsPage() {
unknown: 6 repo-wide limitation(s) (see --format json)
```

한 줄이 영향받는 심볼 하나다. root에서의 깊이, `파일:줄`, 이름, 근거 등급, 그 줄의 소스 순서로 적는다. 마지막 줄은 분석이 증명하지 못한 한계의 수라서, 결과가 비어 있어도 "영향 없음"으로 읽지 않게 한다. 위는 이 저장소의 합성 프로젝트 `fixtures/graph/next-prisma`의 출력이다.

심볼 id는 `<프로젝트 기준 상대 경로>#<선언 경로>`다. `src/lib/jobs.ts#listJobs`는 그 파일의 함수 `listJobs`를 가리킨다([심볼 id](#심볼-id)). 다른 명령은 다음과 같다.

```sh
tsograph reach  --project . --format agent 'src/app/api/jobs/route.ts#GET'   # 이 핸들러는 무엇에 의존하나?
tsograph routes --role server --project . --service my-api > routes.json     # 서버가 선언한 라우트
tsograph routes --role client --project ./web --service my-api > calls.json  # 클라이언트의 fetch·axios·ky 호출
tsograph schema --project . > relations.json                                 # 코드가 쓰는 테이블과 컬럼
```

## 언제 `grep`·LSP를 쓰고, 언제 `tsograph`를 쓰나

| 작업 | 맞는 도구 | 이유 |
| --- | --- | --- |
| 유일한 이름·문자열·설정 키 찾기 | **`grep`** | 밀리초에 끝나고 준비가 필요 없으며, 이름이 유일하면 그것으로 정확하다 |
| 편집 중 정의로 이동, 이름 바꾸기, 직접 호출자 보기 | **LSP**(`tsserver`) | 에디터 안에서 바로 쓰고, 저장하지 않은 변경도 따라간다 |
| 재내보내기·콜백·인터페이스/DI 호출을 넘어, 어떤 심볼에 닿는 것 전부 또는 그 심볼이 닿는 것 전부 | **`tsograph impact`·`reach`** | 여러 단계의 호출 관계를 상한이 있는 답 하나로 내고, 줄마다 `direct`·`bound`·`candidate` 근거를 단다 |
| 핸들러가 실제로 받는 URL(마운트 접두사, `basePath`, Next.js 파일 라우트)과 그 URL을 부르는 `fetch`·axios·ky 호출 | **`tsograph routes`** | 경로는 여러 파일에 걸쳐 조립되고, 소스에 적힌 문자열은 그 조각일 뿐이다 |
| 라우트 뒤의 테이블·컬럼(Prisma, Drizzle, TypeORM, Sequelize, knex, 원시 SQL) | **`tsograph schema` + `reach`** | ORM 이름을 테이블 이름으로 바꾸는 규칙은 `grep`이 적용하지 못한다 |
| 서버 변경이 다른 저장소·다른 언어의 웹·iOS·Android 호출부를 깨는지 | **[`isthmus`](https://github.com/ictechgy/isthmus)** | 언어 사이를 잇는 일은 isthmus가 하고, tsograph는 TS/JS 사실만 낸다 |

tsograph의 비용과 한계:

- **`grep`보다 느리다.** 먼저 TypeScript Program을 만든다. 위의 작은 fixture가 약 0.5초이고, 프로젝트가 클수록 오래 걸린다.
- **정적 분석이다.** `any`, 계산된 이름, 스캔 밖에서 주입되는 값을 거치는 호출은 풀지 않고 빈틈(`unresolvedCalls`,
  `limitations`)으로 센다.
- **종료 코드 `0`과 빈 결과는 완전성의 증거가 아니다.** 영향이 없다고 결론 내리기 전에 `unknown:` 줄이나 `limitations`를
  읽는다.
- **타입 검사기도 린터도 아니다.** 진단을 계산하지 않고, 분석 대상 코드를 실행하지 않는다.

## 정문은 `isthmus`다

tsograph는 [isthmus](https://github.com/ictechgy/isthmus)의 **TypeScript / JavaScript engine**(엔진)이다. 진입점은 isthmus 하나다. isthmus가 `package.json` 프로젝트를 알아보고 `tsograph`를 실행한 뒤, 그 `bridge-facts` 문서를 다른 언어 엔진(Swift의 cartograph, Kotlin의 kartograph, Dart의 dartograph, Go의 gartograph, Rust의 rustograph, Python의 pythograph, SQL의 schemagraph)의 문서와 잇는다.

```sh
npm install -g isthmus-cli tsograph

# ./web이 부르는 라우트를 ./server가 아직 받는가? package.json 프로젝트마다 tsograph가 실행된다.
isthmus try ./server ./web
```

질문이 TypeScript/JavaScript 프로젝트 하나 안에서 끝나거나, isthmus가 받는 사실을 그대로 보고 싶을 때 `tsograph`를 직접 쓴다. 각 엔진은 자기 언어에서 본 것만 보고하고, 조인과 판정은 isthmus가 한다. 특정 tsograph 실행 파일을 쓰려면 `isthmus try --tsograph <bin>`으로 지정한다.

---

이 checkout의 대상은 **0.13.0**이다. 같은 버전의 발행은 [npm](https://www.npmjs.com/package/tsograph)에서 확인한다. 릴리스별 변경은 [변경 기록](CHANGELOG.md)에, 기여 규칙은 [Contributing](https://github.com/ictechgy/tsograph/blob/main/CONTRIBUTING.md)(영어)에 있다.

| 쓰려는 것 | isthmus-cli |
|---|---|
| HTTP 문서(`target: "http"`)를 `check`(`--pairs` 포함)·`query`·`trace`·`diff --http`로 읽기 | 0.10.0 이상(0.9.0 이하는 거부한다) |
| 비 HTTP 진입점 표시(`--entry-points`) | 0.12.0 이상(0.11.0은 `symbol.entries`를 거부한다) |
| strict trailing-slash optional catch-all prefix | 0.14.0 이상(0.13.0은 거부한다) |

`trace`는 `language-traversal` v1도 읽는다. 구현되지 않은 확장 필드는 명시적 초안으로 남기고 입력 오류로 거부한다.

## 상태

| 영역 | 상태 |
|---|---|
| `tsograph openapi`: OpenAPI 2.0/3.0/3.1 → `route-contract` 사실 | 구현됨 |
| `tsograph routes --role server`: Next.js App Router route handler·Pages Router API route → `route-decl` 사실 | 구현됨 |
| `tsograph navigation`: 설정한 화면 URL 매핑 → 정확한 프로젝트 그래프 identity ([규칙](docs/NAVIGATION.md)) | 구현됨 |
| `tsograph routes --role server`: Node 백엔드 — Hono 4, Express 4·5, Fastify 4·5, Koa + @koa/router 12–15, NestJS 10–12 → `route-decl` 사실([규칙](docs/NODE-ROUTES.md)) | 구현됨 |
| `tsograph schema`: Prisma 스키마·Prisma Client·원시 SQL → persistence `relation-use` 사실 | 구현됨 |
| `tsograph schema`: Drizzle·TypeORM·Sequelize 6·knex·원시 SQL 드라이버(`pg`·`mysql2`·SQLite·libSQL·postgres.js·Neon·Vercel Postgres·PlanetScale)·Cloudflare D1 | 구현됨([docs/PERSISTENCE.md](docs/PERSISTENCE.md)) |
| Kysely·Objection·MikroORM·pg-promise·sequelize-typescript·MSSQL·Oracle·slonik relation-use | 계획(현재는 limitation으로 센다) |
| `tsograph graph`·`reach`·`impact`: TypeScript/JavaScript 호출 그래프 → isthmus `language-traversal` v1 | 구현됨 |
| 인터페이스·의존성 주입 디스패치: `bound`·`candidate` 간선, `--dispatch`, root별 하한 `evidence`, `unresolvedCalls` | 구현됨 |
| `tsograph routes --role client`: 웹/React Native fetch·axios·ky route-call | 구현됨 |

## 요구 사항

- Node.js 22.18.0 이상
- 문서를 이으려면 isthmus-cli 0.10.0 이상(`npm install -g isthmus-cli`)
- `tsograph change-impact`에는 Git 2.45 이상(`git --no-lazy-fetch`를 쓴다. Ubuntu 24.04 기본 Git 2.43에서는 코드 2로
  실패한다). 다른 명령은 Git을 실행하지 않고 `.git` 메타데이터 파일에서 `revision`만 읽는다.
- 분석 대상 프로젝트의 TypeScript는 쓰지 않는다. tsograph는 TypeScript 5.9.3을 내장해 compiler 설정을 읽는다.

<details>
<summary>TypeScript 5.9.3보다 새 compiler 옵션의 처리</summary>

5.9.3이 모르는 옵션 값(예: 더 새 `target`·`lib`)은 옵션 하나씩 버리고, 새 `target`·`lib` 값은 ESNext로, 새 `module`· `moduleResolution` 값은 짝이 Node 모드면 NodeNext, 아니면 ESNext·bundler 해석으로 근사하며, 나머지 설정은 유지한다. `compiler-options:`가 버린 알려진 옵션 이름과 모르는 옵션 수를 알린다. 버린 값이 module 해석에 영향을 주면(`module`· `moduleResolution`·`baseUrl`·`paths`·`customConditions` 등) 스캔을 불완전으로 보아 `bound` 증명과 effect inventory가 근사에 기대지 않는다.

</details>

## 설치

```sh
npm install -g tsograph
tsograph --version
```

## `tsograph openapi`

```sh
tsograph openapi <spec-file> --service <name> [--project <root>] [--format json]
```

Swagger 2.0 또는 OpenAPI 3.0.x/3.1.x 스펙 하나(JSON·YAML)를 읽어 bridge-facts v1 문서를 표준
출력에 쓴다. `platform: "openapi"`, `target: "http"`, `roles: ["server"]`이고, (경로, method)
operation마다 `route-contract` 사실이 하나다.

- `--service`(필수): 문서와 모든 사실에 싣는 서비스 신원.
- `--project`: 조인 루트. `project`는 그 POSIX realpath이고 `location.path`는 그 기준 상대 경로다.
  기본값은 스펙 파일의 디렉터리다. 스펙이 프로젝트 밖에 있으면 사용법 오류다.
- `--data-contracts`: 제한된 primitive `dataContract` v1 근거를 명시적으로 요청한다. data-contract v1을 지원하는
  소비자가 필요하다.
- 종료 코드: `0` 성공(사실 0건도 성공이며 완전성의 증거가 아니다), `2` 읽을 수 없거나 잘못된
  스펙(원인과 해결 방향을 알리되 스펙 원문·절대 경로는 싣지 않는다), `64` 사용법 오류. `1`은 예약.

출력 예시는 [README.md](README.md#tsograph-openapi)에 있다(키 정렬·두 칸 들여쓰기 JSON).

### 사실을 만드는 규칙

(경로, method) operation 하나가 사실 하나가 되고, 키는 정규 경로 템플릿이다.

<details>
<summary>필드 규칙: <code>channel</code>·<code>method</code>·<code>location</code>·심볼·서버 우선순위</summary>

- **channel**: 정규 경로 템플릿. 서버 경로 접두사(3.x `servers`, 2.0 `basePath`)를 앞에 붙이고
  scheme·host·port는 버린다. 세그먼트 전체 파라미터는 `{}`, 부분 세그먼트 파라미터는 리터럴 골격
  (`/files/{}.json`), 파라미터가 둘 이상인 세그먼트는 `dynamic`이다. 리터럴은 RFC 3986 pchar와
  대문자 `%XX`를 쓰고 unreserved 문자는 인코딩하지 않는다. 중복·끝 슬래시와 대소문자는 보존한다.
  query 파라미터와 헤더는 키에 들어가지 않는다.
- **method**: operation 키의 대문자. 키는 대소문자를 구분한다(`GET:`은 operation이 아니다).
  `trace`는 3.x에서만 operation이다.
- **location**: operation의 method 키 위치. 소스 파일 기준 1부터 시작하는 줄과 1부터 시작하는
  UTF-8 바이트 열이다. 열은 소스 오프셋에서 구하므로 같은 줄 앞의 이스케이프(JSON·YAML 큰따옴표
  문자열의 `\u0041`·`\"`·`\n`)는 디코드한 값이 아니라 쓰인 바이트 그대로 센다. 앞의 BOM은 세지 않는다.
- **symbol.qualifiedName**·**operationId**: operationId가 있으면 싣는다(`usr` 없음).
- 서버 우선순위: operation `servers` > path item `servers` > 루트 `servers` > 기본값 `/`.
  빈 `servers` 배열은 없는 것과 같다.

</details>

### fail-closed 결정

증명할 수 없는 값은 추측하지 않는다. `pathAnchor: "base"`, `dynamic: true`, 초안의 계약 측
limitation 접두사를 써서 isthmus가 거짓 error 대신 판정을 낮추게 한다.

<details>
<summary>사례별 결정</summary>

- **경로의 서버 변수**: `enum`이 있으면 값마다 사실을 낸다(조합 256개 상한). `default`만 있는
  변수는 클라이언트가 바꿀 수 있는 열린 값이라 접두사를 **확정하지 않는다** — 변수 뒤 리터럴
  꼬리와 `pathAnchor: "base"`를 쓰고 문서에 `unresolved-contract-servers:`를 싣는다. 리터럴
  authority 없이 앞에 오는 변수(`{base}/v1`)는 경로를 바꿀 수 있어 역시 확정하지 않는다.
- **host의 열린 변수**는 host 라벨 안쪽에 있을 때만 경로와 무관하다고 본다. 조건은 모두다:
  URL에 리터럴 `scheme://` 또는 `//`가 있고, authority에 userinfo(`@`)가 없고, 변수가 host 끝보다
  앞에서 끝나고(authority/경로 경계나 port에 닿지 않음), 기본값에 `/`·`@`·`:`·`[`·`]`가 없다.
  그래서 `https://{tenant}.example.com/api`는 `root`다(테넌트 서브도메인이 흔하고, OpenAPI 변수는
  URL 템플릿의 치환 값이다). 나머지는 `base`다: `https://api{env}/x`(경계에 붙은 빈·미선언 변수),
  `https://{host}/api`(host 전체를 차지해 경계에 닿음), `https://h:{port}/api`,
  `https://{user}@h/api`, `enum` 없는 scheme 변수(`{scheme}://h/api`).
- **상대 서버 URL**(`v1`, `./v1`)은 문서를 제공하는 위치 기준이라 역시 `base`다. `/v1`은 절대
  경로라 `root`다.
- **여러 서버**의 경로 접두사가 다르면 확정한 접두사마다 사실을 낸다. 일부만 확정되면 `root`와
  `base` 사실을 함께 낸다.
- **해석기마다 갈리는 표기**: 서버 URL·`basePath`의 `.`·`..` 세그먼트(`%2E` 포함), 백슬래시, 탭·
  줄바꿈은 WHATWG와 RFC 3986 해석 결과가 달라 `base`다. 값에 `?`·`#`가 든 열린 변수도 `base`다.
- **Swagger 2.0 `basePath`**가 `/`로 시작하지 않거나 중괄호·`?`·`#`를 포함하면 `base`다.
- **경로 키의 dot 세그먼트**(`/a/../b`, `/a/%2E/b`)는 클라이언트 URL 정규화가 지우므로 `dynamic`이다.
- **`$ref`**: path item(3.1 `components.pathItems` 포함)의 로컬 JSON Pointer(`#/...`)만 최대 16단계
  따라간다. 로컬이 아니거나 깨졌거나 순환하는 참조는 `contract-coverage:`로 센다. 네트워크는 쓰지
  않는다.
- **건너뛴 입력은 조용히 버리지 않고 센다**: `/`로 시작하지 않는 paths 키, 객체가 아닌 path
  item·operation, 모르는 path item 필드, dynamic 템플릿은 `contract-coverage:`로 알린다. 금지 문자가
  있거나 1,024자를 넘는 operationId는 빼고 `unsafe-operation-ids:`(정보용)로 센다.
- **3.1 `webhooks`**는 서비스가 보내는 요청이지 제공하는 라우트가 아니라 내지 않는다.
- **2,048자를 넘는 템플릿**은 소비자가 거부하므로 `dynamic`으로 낸다.

</details>

### 입력 안전

스펙은 신뢰하지 않는 입력으로 다룬다. 크기, 중첩, alias 확장, 출력에 모두 상한을 두고, 아무것도 내려받거나 실행하지 않는다.

<details>
<summary>상한과 중복 키 처리</summary>

- 스펙은 16 MiB 이하, 유효한 UTF-8, YAML 문서 하나여야 한다.
- 파싱 전 선형 사전 검사로 값 수 추정치(쉼표 + 콜론 + 줄바꿈)를 1,500,000, flow 중첩 깊이를
  1,000으로 제한한다. YAML 파서가 노드마다 약 1 KB를 써서 더 큰 입력은 메모리를 다 쓸 수 있다.
  아주 큰 스펙은 나눈다.
- 중복 매핑 키는 선형 시간 검사로 찾는다(파서 내장 검사는 매핑 크기에 대해 제곱 시간이다).
  처리는 위치에 따라 다르다.
  - **거부(코드 2)**: 사실이나 그 위치를 바꿀 수 있는 곳. 모든 루트 키(`openapi`·`swagger`·
    `servers`·`basePath`·`host`·`paths` 등), `paths` 안의 키, path item의 모든 키(로컬 `$ref`로
    따라간 것 포함), tsograph가 읽는 operation 키(`operationId`·`servers`), 서버 객체와 서버
    변수의 모든 키, 따라간 `$ref` 포인터가 지나가는 각 키다.
  - **무시**: 그 밖의 곳(예: `components.schemas`, 설명, 예시, 쓰지 않는 components, operation의
    `responses`). 파싱을 계속하고 **첫 번째** 값을 쓰며(어느 사실에도 영향이 없다), 공백이 보이도록
    정보용 limitation `duplicate-mapping-keys: <count> duplicate key(s) outside route-bearing
    sections were ignored (first at line N)`을 싣는다.
- alias·컬렉션 매핑 키는 거부한다.
- YAML merge key(`<<`)는 무시하지 않고 거부한다. 다른 도구는 펼치므로 조용히 버리면 `servers`가
  사라질 수 있다. alias는 미리 만든 색인으로 따라가고 역참조는 100,000회로 제한한다. 사용자
  태그는 실행하지 않고, 트리를 JS 객체로 바꾸지 않는다.
- 사전 검사는 block(들여쓰기) 중첩을 세지 않는다. 파서가 이를 자원 오류로 알리고, 파서가 던지는
  스택 초과도 코드 2로 바꾼다. 그 밖의 예상하지 못한 내부 예외도 스택 트레이스나 스펙 원문 없이
  `internal error (<kind>)`와 코드 2로 끝난다.
- 사실은 최대 100,000개(사실을 만들기 전에 센다)이고, 출력은 isthmus 파일당 입력 상한인
  16 Mi 문자 안이어야 한다. 넘으면 부분 문서 대신 실패한다.

</details>

## `tsograph routes --role server`

```sh
tsograph routes --role server --project <root> [--service <name>] [--include-tests] [--format json]
```

Next.js 프로젝트나 Node 백엔드(Hono·Express·Fastify·Koa + @koa/router·NestJS)를 스캔해 bridge-facts v1
문서를 표준 출력에 쓴다: `platform: "js"`, `target: "http"`, `roles: ["server"]`, `dispatch`, `sourceSets`,
(라우트, HTTP method)마다 `route-decl` 사실 하나. 분석 대상 코드는 실행하지 않고 네트워크 접근도 하지 않는다.
Next.js route 파일은 TypeScript 파서로 읽기만 하고, Node 백엔드는 라우터를 파일 사이로 따라가려고 `tsograph graph`와
같은 방식의 TypeScript `Program`으로 읽는다. 아래 [Node 백엔드](#node-백엔드)를 본다.

<details>
<summary>옵션과 종료 코드</summary>

- `--role server`(이 절의 필수 옵션): 선언을 추출한다. `--role client`는 [아래](#tsograph-routes---role-client)에 설명한 HTTP 호출 위치를 추출한다.
- `--project`(필수): 프로젝트 루트(`package.json`, `next.config.*`, `app/`·`pages/`가 있는 곳). `project`는
  그 POSIX realpath이고 `location.path`는 그 기준 상대 경로다. Node 프레임워크는 루트 `package.json` 의존성으로
  감지하고, Next.js는 `next`가 선언됐거나 `next.config.*`가 있거나 Node 백엔드 프레임워크를 하나도 감지하지 못했을 때
  스캔한다.
- `--service`: 문서와 모든 사실에 싣는 서비스 신원.
- `--include-tests`: 테스트로 보이는 route 파일도 `testSource: true`와 `sourceSets.tests: "included"`로
  낸다. 없으면 건너뛰고 `sourceSets.tests: "excluded"`를 선언한다. 테스트 경로는 `*.test.*`·`*.spec.*`와
  `__tests__/`·`__mocks__/` 아래 파일이다. Next.js에서 `test/` 폴더는 실제 URL 세그먼트라
  (`app/api/test/route.ts`는 `/api/test`) 테스트로 보지 않고, Node 백엔드에서는 `test/`·`tests/`·`e2e/` 아래 파일과
  `*.e2e-spec.*`·`*.e2e.*`도 테스트다.
- 종료 코드: `0` 성공(사실 0건도 성공이며 완전성의 증거가 아니다), `2` 읽을 수 없는 프로젝트나 상한을
  넘는 출력(사실 100,000개 초과, 16 Mi 문자 초과), `64` 사용법 오류. route 파일 하나를 읽지 못하는 것은
  실패가 아니라 limitation이다. 여러 경로에 붙인 Node 라우터는 같은 사실로 합쳐지거나 사실을 내지 않는(조건부)
  등록까지 세어 200,000개까지만 펼친다. 넘으면 사실 수가 아니라 펼친 등록 수를 원인으로 든 문구로 `2`다.
  구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘긴 소스는 그 파일만 뺀다. Next.js route 파일은 건너뛰고 Node 백엔드
  소스는 Program에서 빼며 둘 다 `route-coverage:`로 센다. 그런 `next.config.*`는 읽지 못한 설정
  (`unresolved-route-prefix:`)으로 본다. 그래도 분석이 호출 스택을 넘기면 `2`이며,
  `schema`·`routes`·`graph`/`reach`/`impact`·`navigation`이 원인과 함께 그런 파일을 빼거나 나누라는 같은 문구를 쓰고
  부분 문서는 내지 않는다.

</details>

### 확인한 Next.js 동작(next 16.2.7)

아래 규칙은 추측하지 않고 `next@16.2.7` 패키지(`dist/` 소스와 `dist/docs/`의 번들 문서)로 확인했다.

<details>
<summary>확인한 규칙 표</summary>

| 규칙 | `next/dist` 출처 |
|---|---|
| `app/`·`pages/`는 프로젝트 루트를 먼저, 없으면 `src/`를 본다 | `lib/find-pages-dir.js`(`findDir`) |
| route handler는 `pageExtensions`마다 `route.<ext>`다(기본 `tsx`·`ts`·`jsx`·`js`, `.mts`는 기본값이 **아니다**) | `server/lib/find-page-file.js`, `server/config-shared.js` |
| 핸들러 method는 내보낸 이름 `GET`·`HEAD`·`OPTIONS`·`POST`·`PUT`·`DELETE`·`PATCH`다. 소문자 이름과 `default`는 핸들러가 아니다 | `server/web/http.js`, `server/route-modules/app-route/module.js` |
| `HEAD`(GET이 있을 때)와 `OPTIONS`는 자동 구현되므로 decl로 내지 **않는다**(isthmus가 `head-as-get`·`options-any`로 맞춘다) | `server/route-modules/app-route/helpers/auto-implement-methods.js` |
| route group `(name)`과 `@slot` 세그먼트는 경로에서 빠진다 | `shared/lib/router/utils/app-paths.js`(`normalizeAppPath`), `shared/lib/segment.js` |
| `_`로 시작하는 파일·폴더는 App Router 스캔에서 빠지고, `%5F`는 리터럴 밑줄이다 | `build/route-discovery.js`(`ignorePartFilter`), project-structure 문서 |
| 동적 세그먼트는 세그먼트 전체일 때만이다: `[x]` → `{}`, `[...x]` → `{**}`(1개 이상), `[[...x]]` → 0개 이상. `[[x]]`, 끝이 아닌 catch-all, `.`로 시작하는 이름, 반복된 이름은 빌드 오류다 | `shared/lib/router/utils/sorted-routes.js`, `route-regex.js` |
| `pages/api` 아래(와 `pages/api.<ext>`)의 페이지 확장자 파일은 `.d.ts`를 빼고 모두 API route다. 여기서는 `_`에 특별한 뜻이 없고, 핸들러가 모든 method를 받는다 | `lib/is-api-route.js`, `build/route-discovery.js`, API Routes 문서 |
| Pages Router API route도 `[...x]`와 optional `[[...x]]`를 지원한다(`pages/api/post/[[...slug]].js`는 `/api/post`와 그 아래 경로에 맞는다) | API Routes 문서("Optional catch all API routes"), `server/route-matchers/pages-api-route-matcher.js`(`RouteMatcher` + `getRouteRegex`) |
| 설정 파일은 `next.config.js`, `.mjs`, `.ts` 순서로 찾는다(`.mts`는 런타임이 TypeScript를 지원할 때만) | `shared/lib/constants.js`(`CONFIG_FILES`) |
| `basePath`는 빈 문자열이거나 `/`로 시작하고 `/`로 끝나지 않아야 한다 | `server/config.js` |
| 끝 슬래시: `trailingSlash: false`(기본)면 `/x/`를 `/x`로 308 redirect하고, `true`면 마지막 세그먼트가 `name.ext` 모양이거나 `.well-known` 아래가 아닌 한 `/x`를 `/x/`로 보낸다. `skipTrailingSlashRedirect: true`면 redirect가 없고 매칭은 끝 슬래시를 무시한다 | `lib/load-custom-routes.js`, `server/lib/router-utils/filesystem.js` |
| `proxy.<ext>`·`middleware.<ext>`는 `app`/`pages` 옆(루트 또는 `src/`)에 둔다 | `build/index.js`, `lib/constants.js` |
| 메타데이터 파일(`sitemap`·`robots`·`manifest`·`icon`·`apple-icon`·`opengraph-image`·`twitter-image`·`favicon.ico`)은 framework 라우트를 만든다 | `lib/metadata/is-metadata-route.js` |
| `public/`은 사이트 루트, 루트의 구 규칙 `static/`은 `/static`, 빌드 자산은 `/_next/static`, 이미지 최적화는 `/_next/image`, Pages Router 데이터는 `/_next/data/<buildId>/` 아래로 제공한다. 모두 `basePath` 뒤다 | `server/lib/router-utils/filesystem.js`(`getItem`) |
| `public/`·`static/`·`/_next/static`에서 제공하는 파일은 `GET`·`HEAD`에만 답한다(그 밖은 405) | `server/lib/router-server.js` |
| `i18n`이 있으면 정적 파일을 기본 locale 접두사 아래에서도 찾고, `assetPrefix`가 있으면 `<assetPrefix 경로>/_next/:path+`를 `/_next/:path+`로 rewrite한다 | `server/lib/router-utils/filesystem.js`, `lib/load-custom-routes.js` |
| 라우팅은 가장 구체적인 후보를 고른다(정적 > `[x]` > `[...x]` > `[[...x]]`). 그래서 문서는 `dispatch: "specificity"`다 | `shared/lib/router/utils/sorted-routes.js` |

</details>

### 사실을 만드는 규칙

App Router `route` 파일은 내보낸 HTTP method마다 `route-decl` 사실 하나를, Pages Router API 파일은 `ANY` 사실 하나를 낸다.

<details>
<summary>필드 규칙: 내보내기 형태·<code>channel</code>·<code>[[...x]]</code>·<code>trailingSlash</code>·<code>location</code>·심볼</summary>

- **내보내기 형태**: `export [async] function GET`, `export const GET = …`, 구조 분해
  (`export const { GET, POST } = handlers`), `export { handler as GET }`, 재내보내기
  (`export { GET } from './impl'`, `export { x as POST } from '…'`). Next는 내보낸 **이름**으로
  고르므로 값이 다른 모듈에서 와도 이름은 확정된다. 타입 전용·`declare` 내보내기는 뺀다.
- **확정할 수 없는 내보내기**는 추측하지 않는다: `export * from '…'`와 CommonJS 할당
  (`module.exports`·`exports.x`·`export =`)은 `route-coverage:`로 센다.
- **Pages Router**: API 파일마다 `ANY` decl 하나, 위치는 `export default`(없으면 첫 CommonJS 내보내기)다.
  정적으로 보이는 기본 내보내기가 없는 파일은 내지 않고 `route-coverage:`로 센다(`pages/api` 아래 둔
  도우미 파일이 출력에 섞이지 않는다).
- **channel**: `basePath` + 폴더 경로의 정규 템플릿. 정적 세그먼트는 `tsograph openapi`와 같은 RFC 3986
  리터럴 정규화를 쓴다(`café` → `caf%C3%A9`). 대괄호와 다른 글자가 섞인 세그먼트(`v[id]`)는 Next.js가
  문서화하지 않았고 라우터와 정규식 생성기가 다르게 해석하므로 `dynamic`과 `route-coverage:`로 낸다.
- **`[[...x]]`**는 `{**}` decl과 catch-all을 뗀 접두사 decl을 함께 낸다(계약의 0세그먼트 펼침). 접두사
  decl은 `catchAllPrefix: true`를 단다(`{**}` decl과 같은 method·symbol·location). isthmus가 이 표식에
  `symbol.usr`를 요구하므로 usr가 없는 CommonJS 핸들러는 표식 없는 접두사 decl을 낸다.
- **trailingSlash**: 위 redirect 규칙으로 한 형태가 정규이면 `strict`(channel은 그 형태), redirect가 없어
  두 형태가 모두 핸들러에 닿으면 `optional`(`skipTrailingSlashRedirect: true`, `.well-known`, 두 redirect에
  모두 걸리지 않는 점 있는 마지막 세그먼트), 파라미터 값에 달렸거나 설정 값이 리터럴이 아니면 생략
  (unknown)한다. `caseInsensitive`는 증명하지 못했으므로 내지 않는다.
- **location**: 내보낸 이름 토큰(`GET`, Pages Router는 `default`)의 1부터 시작하는 줄과 UTF-8 바이트 열.
  앞의 BOM은 3바이트로 센다.
- **symbol.qualifiedName**: `<프로젝트 기준 파일 경로>#<내보낸 이름>`, 예: `src/app/api/items/route.ts#GET`,
  `pages/api/hello.ts#default`.
- **symbol.usr**: 핸들러의 tsograph 그래프 id([심볼 id](#심볼-id)). 이름 있는 기본 내보내기
  (`export default function handler` → `pages/api/hello.ts#handler`, 안쪽 코드가 `handler`에 귀속되므로)를
  빼면 `qualifiedName`과 같다. 별칭·구조 분해·재내보내기(`export { GET } from './impl'`,
  `export const { GET } = h`)는 `<파일>#<내보낸 이름>`을 유지하고, `tsograph graph`가 같은 id의 export 노드와
  실제 선언으로 가는 `alias` 간선을 만든다. CommonJS 핸들러(`module.exports = …`)는 usr가 없고
  `missing-route-usrs:`로 센다.

</details>

### 설정과 limitation

`next.config.*`는 실행하지 않고 정적으로 읽는다. 증명하지 못한 설정은 `pathAnchor: "base"`나 계약의 닫힌 목록에 있는 limitation이 되므로, isthmus는 거짓 오류를 내는 대신 판정을 낮춘다.

<details>
<summary>설정을 읽는 규칙과 상황별 결과</summary>

`next.config.*`는 정적으로 읽는다: `export default`·`module.exports`·`export =`를 `const` 바인딩,
`satisfies`/`as`, 따라갈 수 있는 전개까지 따라간다. 재할당·속성 변경(파일 어디서든 — 중첩 블록·함수 안 포함 — 선언한
별칭이나 `const { images } = config`처럼 꺼낸 일부, `const { config: alias } = { config }`처럼 객체·배열 리터럴에 담았다가
꺼낸 별칭, `const { alias = config } = {}`처럼 구조 분해 원소·매개변수의 기본값으로 받은 별칭을 거친 변경,
`({ basePath: alias.basePath } = …)` 같은 구조 분해 대입의 대상, `delete`, 반복문이 값을 넣는 대상 포함)·`Object.assign`
대상이 된 이름은 따라가지 않고, 내보낸 뒤에 쓴 키(`module.exports.basePath = …`, `module['exports'].basePath = …`,
`exports.basePath = …`, `const cfg = module.exports; cfg.basePath = …` 같은 별칭을 거친 쓰기)는 모르는 값이다.
내보낸 객체 자체를 다른 코드에 넘기면(`tweak(module.exports)`, `let cfg = module.exports`, `const m = module`) 경로
설정을 모두 모른다.

| 상황 | 결과 |
|---|---|
| 설정이 함수·비객체를 내보내거나, 내보내기가 없거나, 구문 오류이거나, 구문 중첩이 400단을 넘음(또는 파싱이 호출 스택을 넘김) | `pathAnchor: "base"` + `unresolved-route-prefix:` |
| `basePath`가 문자열 리터럴이 아니거나 Next.js가 거부하는 값 | `pathAnchor: "base"` + `unresolved-route-prefix:` |
| 설정을 `@next/bundle-analyzer`·`@next/mdx`·`@sentry/nextjs`·`next-intl/plugin`·`next-pwa`의 래퍼로 감쌈(`basePath`·`trailingSlash`·`pageExtensions`를 그대로 둔다) | 안쪽 리터럴 값을 쓰고 `root`, 그리고 `unresolved-route-prefix:`(감싼 함수가 라우트를 더할 수 있다) |
| 설정을 그 밖의 호출로 감쌈(프로젝트 함수, 목록에 없는 패키지) | `basePath`·`trailingSlash`·`pageExtensions`를 모른다: `pathAnchor: "base"` + `unresolved-route-prefix:` |
| `pageExtensions`가 리터럴 문자열 배열이 아님 | 기본 확장자 + `route-coverage:` |
| `rewrites`·`redirects`·`i18n`, 또는 열거할 수 없는 키 | `framework-provided-routes:` |
| `proxy`/`middleware` 파일, 메타데이터 파일, 비어 있지 않은 `public/`·구 규칙 `static/` | `framework-provided-routes:`(합성 decl 없음) |
| `app/`이나 `pages/` 디렉터리가 있음 | `/_next` 엔드포인트의 `framework-provided-routes:` |
| route 파일 위에 `@slot`·intercepting route(`(.)x`) 폴더 | 모델링하지 않음(Next 문서가 페이지에 대해서만 설명), `route-coverage:` |
| `app`·`pages`·`src`·`src/app`·`src/pages`가 symlink | 따라가지 않음(Next는 그 후보를 고르므로 `src/`로 내려가지도 않는다), 위치를 적은 `route-coverage:` |
| `next.config.*`가 symlink | 읽지 않고 `pathAnchor: "base"` + `unresolved-route-prefix:`. 끊어진 symlink는 Next의 `existsSync`처럼 없는 파일로 본다 |
| `package.json`이 symlink | 읽지 않고 `route-framework-version-unknown:` |
| `public/`이나 proxy/middleware 파일이 symlink | 읽지 않되 `framework-provided-routes:` 근거로는 남긴다 |
| Next가 거부하는 세그먼트 이름, 구문 오류, 읽을 수 없거나 크거나 UTF-8이 아닌 파일, 구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘긴 route 파일(건너뜀), 비JavaScript 확장자, symlink(따라가지 않음), 금지 문자가 든 이름, 스캔 상한(항목 200,000개, 깊이 64) | `route-coverage:` |
| `package.json`에 `next`가 없거나 범위가 주 버전 16에 한정되지 않음 | `route-framework-version-unknown:` |
| `app/`·`pages/` 디렉터리가 없음 | 사실 0건 + `route-coverage:` |
| 핸들러를 CommonJS(`module.exports = …`)로 내보냄 | `symbol.usr` 없는 사실 + `missing-route-usrs:` |

서버 측 접두사는 모두 계약의 닫힌 목록에서 쓴다. 그래서 isthmus는 각각을 서버 측 공백으로 읽고
`route-call-without-decl`을 거짓 error 대신 `-unverified`로 내린다. limitation에는 개수와 프로젝트 기준
이름만 싣는다.

</details>

<details>
<summary>limitation 스코프</summary>

**limitation 스코프.** 스코프 없는 한계는 문서의 모든 호출에 적용된다. framework 제공 경로가 받을 수 있는
요청의 상한을 증명할 수 있으면 `limitationScopes` 항목(isthmus "http limitation 스코프")을 더해, 그 안의
호출만 `-unverified`가 되게 한다. 문서 하나는 스코프 항목 1,000개와 스코프 경로 원소(`templates` +
`templatePrefixes` + `templateSuffixes`) 10,000개까지만 싣는다(isthmus가 받는 상한). 넘기게 되는 스코프는 빼고 그 한계는
문서 전체에 적용한다.

| 한계 | 스코프 | 조건 |
|---|---|---|
| `public/` | `templatePrefixes: [basePath 또는 "/"]`, `methods: ["GET", "HEAD"]` | 설정을 끝까지 확정함(감싼 호출·열거할 수 없는 키 없음, 유효한 리터럴 `basePath`이거나 없음) |
| 구 규칙 `static/` | `templatePrefixes: [basePath + "/static"]`, `methods: ["GET", "HEAD"]` | 위 조건과 `i18n` 없음 |
| `/_next` | `templatePrefixes: [basePath + "/_next"]`(method는 엔드포인트마다 달라 생략) | 위 조건, `i18n` 없음, `assetPrefix` 없음 |

그 밖의 framework 제공 경로(proxy/middleware, 메타데이터 파일, `rewrites`·`redirects`·`i18n`)와 모든
`route-coverage:`·`unresolved-route-prefix:` 공백은 스코프 없이 남는다. `public/`을 파일 목록으로 좁히지
않는 이유는 빌드 단계가 그곳에 파일을 만들 수 있어(서비스 워커, 사이트맵 생성기 등) 저장소의 파일이 제공
파일 전체라는 상한을 증명하지 못하기 때문이다. 그래서 `basePath`가 없으면 `GET`·`HEAD` 호출은 여전히 판정할
수 없고 다른 method는 판정할 수 있다. 스코프 항목은 내기 전에 계약 모양으로 검증한다
(`src/exchange/http-limitation-scope.ts`).

</details>

### 결정 사항(초안과 다른 부분)

tsograph가 계약 초안과 다르게 정한 부분과 그 이유다.

<details>
<summary>결정 네 가지</summary>

- **qualifiedName은 내보내기, usr는 그래프 노드.** `<file>#<export>`는 Next.js가 호출하는 모듈 내보내기를
  가리키고, `symbol.usr`는 같은 (모듈 경로, 내보낸 이름) 쌍에서 만든 `tsograph graph`/`reach`/`impact`의
  핸들러 id다.
- **optional catch-all 접두사와 usr.** isthmus는 `catchAllPrefix` decl에 `symbol.usr`를 요구한다. usr가 없는
  CommonJS 핸들러의 접두사 decl은 일반 decl로 낸다. Next.js는 같은 자리의 명시 라우트를 빌드 오류(E458)로
  막으므로 명시 decl과 충돌하지 않는다. 대신 `route-decl-without-call`·드리프트 경고에 나타날 수 있다.
- **아는 래퍼만 `root`를 유지한다.** `withX(config)`를 모두 basePath 미상으로 보면 실제 프로젝트 대부분이
  `base`가 되므로, 위 목록 패키지의 래퍼는 안쪽 리터럴을 쓴다. 그 밖의 래퍼는 다른 `basePath`를 돌려줄 수
  있고(프로젝트 함수가 흔히 그렇다) 틀린 `root` 경로가 `base` 경로보다 나쁘므로 설정을 모르는 값으로 둔다.
- **설정은 프로젝트 루트에서만 찾는다.** Next.js는 부모 디렉터리도 찾는다(`find-up`). `next.config.*`가 있는
  디렉터리를 넘긴다.

</details>

### Node 백엔드

확인한 패키지 소스가 붙은 전체 규칙표, 디스패치 모델, 오라클 결과는 [docs/NODE-ROUTES.md](docs/NODE-ROUTES.md)에 있다.
모든 규칙은 npm 패키지(Hono 4.13.12, Express 4.22.3·5.2.1과 path-to-regexp 0.1.13·8.4.2, Fastify 4.29.1·5.12.5와
find-my-way 8.2.2·9.9.0, @koa/router 15.7.0·13.1.1, NestJS 12.1.2)에서 읽었고 `fixtures/node/`의 합성 fixture를 실행해
다시 확인했다.

<details>
<summary>등록·경로 문법·디스패치·플래그·심볼 id·limitation</summary>

- **등록**: 모듈 최상위를 순서대로 걷고 라우터를 넘겨받거나 만들며 등록 문법이 있는 프로젝트 함수(`registerRoutes(app)`, `createApp()`,
  Fastify 플러그인)를 따라가는 정적 해석기가 모은다(그 밖의 프로젝트 함수에 라우터를 넘기는 호출은 걷지 않고 `route-coverage:`로 센다). `app.METHOD`·`all`·`on`·`route()` 빌더, 접두사가 붙은
  `use()`·`route()`·`register()` mount, Hono `basePath()`, @koa/router `prefix`, Fastify `prefix`·`fastify-plugin`(4.3.0부터의
  `encapsulate: true` 포함), NestJS
  `@Controller`·`@Get`…·`@Sse`·`@RequestMapping`과 `setGlobalPrefix`·URI 버전·`RouterModule`을 다룬다. 값은 `const`·import·열거형·`as const` 객체·
  템플릿 문자열·CommonJS `require`/`module.exports`로 따라간다. 경로 값 하나는 4,096단계와 이은 템플릿·`+` 문자열 64 KiB
  안에서만 구해, 같은 상수를 거듭 보간하는 상수 사슬도 작업이 불어나지 않는다. 넘으면 증명한 앞부분만 쓰고 사실은 `dynamic`이다.
- **경로 문법**: 라우터마다 옮긴다 — Hono 패턴, path-to-regexp 0.1(Express 4)·8(Express 5, @koa/router 14 이상)·
  6(@koa/router 12–13), find-my-way(Fastify, NestJS Fastify 어댑터). 선택 세그먼트는 템플릿 여러 개, 0세그먼트 catch-all은
  `catchAllPrefix` decl, 빈 값을 받는 find-my-way 파라미터는 빈 값 변형, 파라미터 정규식은 `paramConstraints`(`int`·`slug`·
  `regex`)다. 계약 문법으로 쓸 수 없으면 `dynamic`이고, 정적 접두사를 증명하면 `dynamicScope`를 싣는다.
- **디스패치**: Hono·Express·Koa·NestJS(Express)는 먼저 맞는 등록이 받으므로, 이들이 있는 문서는 `registration-order`이고
  `order: {group, index}`를 싣는다(group은 요청을 받는 앱, NestJS는 컨트롤러 하나). 요청을 넘길 수 있는 핸들러(`next`
  매개변수, `@Next()`), 조건부·다른 모듈 등록, exclusive Koa 라우터, NestJS host·헤더 버전 필터는 `order` 없이
  `route-dispatch-order-unknown:`으로 알린다. Fastify·Next.js는 `specificity`이고 섞인 문서에서는 순서 없이 낸다.
- **표식**: `trailingSlash`·`caseInsensitive`는 라우터 옵션을 따른다(Express·Koa 기본은 대소문자 무시·끝 슬래시 선택, Hono·
  Fastify 기본은 strict·대소문자 구분). Fastify `constraints`, Koa `host`, NestJS host·버전 필터는 `narrowed`다.
- **symbol.usr**: 핸들러 본문이 속한 그래프 노드다. 이름 있는 함수·메서드면 그 id(`src/lib/books.ts#listBooks`,
  `src/users.controller.ts#UsersController.findOne`), 인라인 핸들러(감싼 `asyncHandler(async (req, res) => …)` 포함)면
  [인라인 콜백 id](#인라인-콜백-id)(`src/app.ts#<module>.app.get("/users")`)다. 그 핸들러 안의 relation-use도 같은 id라
  trace가 형제 핸들러를 끌어오지 않고 route → 핸들러 → 테이블로 잇는다. 자기 노드를 얻지 못한 인라인 핸들러(계산된 이름
  멤버 안)만 감싼 id를 쓰고 `framework-dispatch-unmodeled:`로 알린다. `tsograph graph`가 이 핸들러를 `route-handler`
  진입점으로 표시한다.
- **limitation**(상한을 증명하면 스코프를 단다): 조건부 등록·계약 밖 동사(`route-coverage:` + 템플릿), 모르는 mount 접두사·
  타입으로만 아는 라우터(`pathAnchor: "base"`와 `templateSuffixes`를 단 `unresolved-route-prefix:`), 정적 파일 미들웨어와
  모르는 패키지 미들웨어·플러그인(붙인 접두사를 단 `framework-provided-routes:`, 정적 파일은 `GET`·`HEAD`), 프로젝트 밖
  핸들러(`missing-route-usrs:`), 확인하지 않은 주 버전(`route-framework-version-unknown:`), 모델링하지 않는 서버
  프레임워크·symlink·크기 초과·구문 오류 파일(`route-coverage:`). `next`를 부르는 미들웨어와 잘 알려진 패키지(cors·helmet·
  본문 파서·Hono 내장·Fastify 공식 플러그인 대부분)는 요청을 넘긴다고 본다. `next`를 받지 않는 `use()` 함수는 끝이 열린
  `ANY` 라우트다. 404 처리기는 예외다. 응답 매개변수의 상태가 모든 종료 경로에서 404인 함수는 라우트가 아니고, 404를 쓰지만
  모든 경로가 그런지 증명하지 못했거나 `throw`만 하거나 응답을 다른 함수에 넘기기만 하는 함수는 끝이 열린 선언 대신 그 접두사의 `route-coverage:`로 알린다.

</details>

<details>
<summary>오라클: 프레임워크별 정밀도와 재현율</summary>

**오라클.** `experiments/node-routes-oracle/run-oracle.mjs <스크래치>`가 fixture마다 스크래치 사본에 npm 레지스트리로 설치하고
실제 프레임워크로 불러와(Hono `app.request`, Express·Koa·NestJS는 127.0.0.1 임시 포트, Fastify `inject`) 요청이 닿는 핸들러와
tsograph 사실이 예측한 핸들러를 대조한다 — 다른 method, 끝 슬래시를 바꾼 경로, 대문자 경로, 프레임워크 자신의 라우트 표로 만든
요청까지. 2026-09-30 기록(`src/routes/node/oracle-replay.test.ts`가 오프라인으로 다시 본다):

| fixture | 프레임워크 | 정밀도(정적 사실) | 재현율(응답한 라우트) |
|---|---|---|---|
| `hono-app` | Hono 4.13.12 | 27/27 | 29/29 |
| `hono-loose-app` | Hono 4.13.12, `strict: false` | 4/4 | 4/4 |
| `express4-app` | Express 4.22.3(CommonJS) | 22/22 | 34/34 |
| `express5-app` | Express 5.2.1(ESM TypeScript) | 14/14 | 13/13 |
| `koa-app` | Koa 3.2.1 + @koa/router 15.7.0 | 18/18 | 18/18 |
| `koa13-app` | Koa 2.16.4 + @koa/router 13.1.1 | 10/10 | 10/10 |
| `fastify5-app` | Fastify 5.12.5 + fastify-plugin | 27/27 | 29/29 |
| `fastify4-app` | Fastify 4.29.1, `ignoreTrailingSlash` | 5/5 | 5/5 |
| `nest-app` | NestJS 12.1.2 + platform-express | 13/13 | 18/18 |

</details>

### isthmus로 검증

fixture 문서는 isthmus 소비자를 통과하고 의도한 판정을 낸다.

<details>
<summary>명령과 결과</summary>

`fixtures/next/`의 합성 fixture를 isthmus `main` 소비자로 확인했다(이 소비자는 isthmus-cli 0.10.0에 발행됐다):

```sh
tsograph openapi fixtures/next/app-router/openapi.yaml --service demo --project fixtures/next/app-router > contract.json
tsograph routes --role server --project fixtures/next/app-router --service demo > decl.json
# client.json: roles ["client"], 같은 project·service의 사실 0건 문서
node <isthmus>/src/cli/main.ts check contract.json decl.json client.json
```

check는 코드 0으로 끝나고 의도한 드리프트를 보고한다(`GET /api/health`·`PUT /api/items/{}`의
`route-contract-without-decl`, 스펙에 없는 핸들러의 `route-decl-without-contract`).

`fixtures/node/` 문서는 isthmus `2954375`로 확인했다: `check`가 모든 문서를 받고(파라미터 라우트 뒤에 등록한 Hono 리터럴
라우트의 `route-decl-shadowed`, 선언 없는 호출의 error, `dynamicScope` 안 호출의 `-unverified`), `trace`가 핸들러 usr를
`tsograph reach` forward 분석으로 잇는다.

</details>

## `tsograph routes --role client`

```sh
tsograph routes --role client --project <root> [--service <name>] [--client-model <file>] [--tsconfig <file>] [--include-tests] [--format json]
```

전역 `fetch`(웹·React Native), 심볼 provenance가 있는 axios import·`create` 인스턴스,
ky import·`create`/`extend` 인스턴스를 `platform: "js"`, `target: "http"`, `roles: ["client"]`로 낸다.
`symbol.usr`는 화면 콜백을 포함한 감싸는 선언의 그래프 id이며, 위치는 1 기반 UTF-8 바이트 열이다.
테스트 소스는 `--include-tests`로 포함할 때만 `testSource: true`를 단다.

`thttp(url, options)` 같은 프로젝트 래퍼도 단일 return 또는 arrow 식이 필수 인자를 증명된
fetch·axios·ky 호출에 그대로 넘기면 따라간다. 불변 함수 별칭과 닫힌 const 객체의 메서드,
직접 async 반환을 지원하며 사실은 바깥 호출 지점에 귀속한다. export·탈출 또는 표현하지 못한
진입이 있으면 내부의 dynamic 요청도 남겨 알려진 호출이 다른 가능한 진입을 가리지 않게 한다.

예시: 호출을 뽑은 다음, 그 호출을 하는 심볼이 바뀌면 어디가 영향을 받는지 묻는다.

```sh
tsograph routes --role client --project ./web --service example-api > calls.json
# 그 호출을 하는 심볼(사실마다 감싸는 그래프 id를 symbol.usr에 싣는다)의 영향 범위.
# id에 공백이 들어갈 수 있어 NUL로 구분해 넘긴다. -r은 id가 없으면 실행하지 않는다.
jq -j '[.facts[].symbol.usr // empty] | unique[] | (. + "\u0000")' calls.json | xargs -0 -r tsograph impact --project ./web
```

<details>
<summary>URL 결합 규칙과 상한</summary>

axios 1.20.0·ky 1.10.0(`prefixUrl`)·ky 2.1.0(`prefix`/`baseUrl`) 결합을 isthmus 공유 벡터와 실제
로컬 HTTP 요청 27개로 검증했다. ky 설정은 1 MiB 안의 symlink가 아닌 일반 파일인 루트 `package.json`에 선언된 major가
명확해야 한다(symlink·FIFO·장치는 따라가거나 기다리지 않는다). 전체 세그먼트 보간만 `{}`가
되고 부분 보간은 dynamic이다. query·fragment·userinfo를 제거하고 고엔트로피·웹훅 경로를 마스킹한다.
요청 URL 하나는 4,096단계 안에서 펼치고, 템플릿·`+` 연결 하나는 조각 1,024개·리터럴 64 KiB까지만 받는다.
넘으면 URL 전체를 모르는 값으로 본다(`channel: null`, `pathAnchor: "base"`).

</details>

<details>
<summary>dynamic으로 남는 것: 변경된 클라이언트, interceptor, 증명 범위 밖의 래퍼</summary>

미상 전개, 변경되거나 외부로 넘겨진 설정, interceptor·hook·adapter 및 미확정 동사는 `dynamic`·
`methodDynamic`·`pathAnchor: "base"`·limitation으로 보존한다. 패키지 전역 클라이언트의 변경
(`axios.defaults.baseURL = …`, `axios.interceptors.request.use(…)`)은 패키지 이름으로 맞추므로, 패키지를
설치했든 안 했든 모든 파일의 axios 호출과 `axios.create()` 인스턴스에 전해진다(TypeScript 파일의
`const local = require('axios')`로 한 변경 포함). 요청 interceptor는 다른 config를 돌려줄 수 있으므로, 분석하는
소스가 `interceptors`를 읽으면(`interceptors.response`만 쓰는 접근 제외; 구조 분해 대입과 상수 키·값을 모르는
대괄호 키도 읽기로 센다) 변경·유출된 클라이언트의 axios 호출은 `methodDynamic`이기도 하다. `defaults.method`는
method를 쓰지 않은 호출에 적용되므로, 소스가 `defaults`를 `method`가 아닌 이름 있는 속성(`defaults.baseURL`)으로
이어지지 않게 읽으면 변경·유출된 클라이언트의 그런 호출(`axios('/users')`, `axios({ url })`)은 `methodDynamic`이다.
`defaults`를 통째로 꺼내면(`const d = axios.defaults`, `axios['defaults']`, `const { defaults: d } = axios`) 그
클라이언트의 변경으로 센다. 키가 상수면 타입 표기로 넓혀도 초기값을 읽고(`const key: string = 'defaults'; axios[key]`), 값을
모르는 키로 꺼낸 것(`axios[key]`, 바로 부르는 `axios[method]('/x')`는 제외)도 `defaults`일 수 있다고 본다. 초기값을 읽지 못한 키는
타입으로 판정하고(`const key: 'defaults' = JSON.parse(…)`), 문자열 색인 타입으로 넓힌 수신 객체(`const bag: Record<string, any> = axios;
bag[key]`)는 그런 키 어느 것으로도 `defaults`를 내줄 수 있다고 본다(`Record<string, string>`처럼 원시값만 담는 사전은 그럴 수
없어 세지 않는다). `any` 값 위에 적은 타입 표기·단언은 컴파일러가 검사하지 않으므로 `const key: 'get' = JSON.parse(…)`는 모르는
키이고, `declare const key: 'get'`과 타입이 정해진 초기값은 표기를 믿는다. `axios.create()`에 준 `method`도 인스턴스의 기본값이라, `api.defaults.method = 'post'`가
있으면 `api('/users')`도 `methodDynamic`이다. `axios(arg)`·
`axios.request(arg)`의 인자가 문자열 URL임을 증명하지 못하면 설정 객체일 수 있어 `methodDynamic`이고,
`__proto__: 값`이 있는 옵션 객체는 `method`를 물려받을 수 있어 역시 모르는 설정이다. 다시 대입한 함수 선언
(`request = other`)은 래퍼로 따라가지 않고, `require('axios')`는 `require`가 매개변수·반복문 변수·지역 선언이
아닌 자리에서만 패키지 가져오기다(`const require = createRequire(…)`는 `createRequire`가 `module`·`node:module`에서
온 것일 때만 로더다. 함수 본문의 `var require`는 그 함수의 매개변수 기본값 식에 있는 `require`를 가리지 않는다 —
기본값은 본문과 다른 스코프에서 평가된다). 추가 문장·인자 변환·default/rest가 있는
래퍼, 클래스 메서드, URL/Request 객체, 계산된 메서드,
런타임 설정, ky prefix+baseUrl 동시 사용, 전역 fetch 교체는 증명 범위 밖이다. 0건이어도 coverage 한계가 남는다.
건너뛴 프로젝트 소스, 해석하지 못한 `tsconfig.json`/`jsconfig.json`(기본 compiler 옵션을 써서 경로 별칭이 풀리지
않을 수 있음), 프로젝트 밖을 가리키거나 건너뛰는 디렉터리·symlink 경로를 이름으로 적은 설정 `include`·`files` 항목
([`tsograph graph`](#tsograph-graph-tsograph-reach-tsograph-impact)와 같은 걷기 정책이라 compiler 루트 파일로 쓰지 않음),
4 MiB를 넘는 compiler 입력도 `tsograph graph`와 같은 원인 문구로 `route-call-coverage:`에 알린다.
구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘긴 소스(선언·패키지 입력 포함)는 그 파일만 compiler Program에서
빼고 여기서 센다. 생성·압축 파일 하나가 실행 전체를 실패시키지 않는다([구문 깊이](#tsograph-schema)).
라이브러리는 오라클용 개발 의존성이며 CLI는 분석 대상 코드를 실행하지 않는다.

설정 변경 분석 예산은 프로젝트 전체가 아니라 지점마다 둔다. 탈출 지점(알 수 없는 호출의 인자·수신자, `new`,
tagged template)과 색인 지점은 하나마다 20,000단계를 쓰고, 이미 본 상태는 지점 사이에 함께 쓴다. 단계 전체는 분석
소스 문자당 8단계, wrapper 호출 재검사는 200회차까지라 무관한 파일 수가 결과를 바꾸지 않는다. 예산을 넘은 지점은
무엇을 바꿀 수 있었는지 좁히지 못하므로 `route-call-coverage:`로 변경 분석 미완을 알리고 axios·ky 클라이언트와
요청 설정을 모두 dynamic으로 둔다.

무관한 클래스 필드에 primitive 결과를 저장하는 것은 HTTP 클라이언트를 오염시키지 않는다. 알려진 수신자·설정 별칭의
변경은 해당 심볼에 한정하고, 출처를 모르는 객체나 provenance 예산 중단은 전체 미완으로 유지한다. 변경 limitation에는
원인 수와 제한된 상대 위치를, 구문 오류에는 해당 파일 위치를 싣는다. 이는 정적 타입을 이용한 관찰이다.
클래스 필드 변경은 선언별로 추적하므로 한 인스턴스의 변경이 같은 필드 선언을 쓰는 다른 인스턴스의 호출도 보수적으로
dynamic으로 만들 수 있다. 다른 인스턴스가 실제로 변경됐다는 증거는 아니다.

</details>

tsograph가 들여다보지 못하는 transport는 `--client-model`로 선언할 수 있다. [명시적 client 모델](docs/CLIENT-MODELS.md)을 참고한다.

<details>
<summary>client 모델과 <code>--client-model</code>·<code>--tsconfig</code> 경로 규칙</summary>

주입형 transport는 `--client-model client-model.json`으로 정확한 소스 type/class, 메서드,
HTTP 동사, 경로 인자, base 접두사를 선언할 수 있다. 전역 이름·메서드 모양 대신 선언 identity로
매칭한다. 미상 URL 선행 값과 `{{NAME}}` 빌드 토큰에서 복원한 경로는 dynamic으로 유지한다.
변경 분석이 미완이면 모델 호출은 사라지지 않고 모델의 동사·`service`와 `channel: null`·`pathAnchor: "base"`의
dynamic 사실로 남는다. escape·변경된 modeled 수신자도 알려진 호출 위치를 dynamic 후보로 보존한다. 모델 동사는 선언된
근거이며 교체된 메서드가 실제 HTTP를 수행한다는 증거가 아니다. `base` 생략만 빈 문자열로 기본 처리하고 잘못된 값은
정확한 JSON pointer를 가진 입력 오류로 남긴다. [명시적 client 모델](docs/CLIENT-MODELS.md)을 참고한다.

`--client-model`과 `--tsconfig`(client Program의 compiler 설정)는 realpath가 `--project` 안인 일반 파일만 받는다. 상대 경로는
`--project` 기준이고 절대 경로도 안이면 받는다. 직접이든 symlink로든 `--project` 밖이면 `openapi`·`navigation`·
`graph`/`reach`/`impact`와 같은 사용법 오류(`64`)이고, 없거나 읽지 못하는 파일·1 MiB를 넘는 설정은 `2`다.

</details>

## `tsograph schema`

```sh
tsograph schema --project <root> [--format json]
```

프로젝트의 Prisma 스키마, Prisma Client 사용, Node ORM·SQL 드라이버 사용([Node ORM과 SQL 드라이버](#node-orm과-sql-드라이버)),
SQL 텍스트를 읽어 bridge-facts v1 문서를 표준 출력에 쓴다. `platform: "js"`, `target: "persistence"`(사실이 없으면 `null`), 관찰한 관계·컬럼 참조마다
`relation-use` 사실 하나다. isthmus가 `docs/GRAPH-EXCHANGE.md` persistence 규칙으로
`platform: "sql"` 문서(schemagraph `facts --document <catalog>`)와 조인한다.

<details>
<summary>옵션·종료 코드·걷기 정책·메모리·구문 깊이</summary>

- `--project`(필수): 조인 루트. `project`는 그 POSIX realpath이고 모든 `location.path`는 그 기준
  상대 경로다. 소스를 모을 때 심볼릭 링크는 따라가지 않는다. 모듈 해석은 실제 경로가 프로젝트 안에
  머무는 링크로만 설정과 `package.json`을 읽는다.
- 종료 코드: `0` 성공(사실 0건도 성공이며 완전성의 증거가 아니다), `2` 읽을 수 없는 프로젝트·
  사실 100,000개 초과·출력 16 Mi 문자 초과, `64` 사용법 오류. `1`은 예약이다. 깊이 중첩된 소스는 실행 전체를
  실패시키지 않고 그 파일만 빠진다(아래 구문 깊이 항목). 그래도 분석이 호출 스택을 넘기면 `2`이며,
  `schema`·`routes`·`graph`/`reach`/`impact`·`navigation`이 원인과 함께 그런 파일을 빼거나 나누라는 같은 문구를 쓰고
  부분 문서는 내지 않는다.
- 탐색에서 건너뛰는 것: `node_modules`, `dist`, `build`, `out`, `coverage`, 점 디렉터리, Prisma
  generator 출력 디렉터리(프로젝트 루트나 그 조상으로 풀리는 output은 이 제외에도 클라이언트 출처 판정에도 쓰지 않고 `unresolved-generator-outputs:`로 알린다), 4 MiB 넘는 파일(개수로 센다). 모을 파일이나 내려갈 디렉터리의 이름에 교환 형식이 금지하는 문자(C0·C1 제어 문자, DEL, U+2028/U+2029, 짝 없는 서러게이트)가 있으면 건너뛰고 `unsafe-names:`로 센다(`graph`도 같은 접두사를 쓰고, 이 걷기를 함께 쓰는 Node 백엔드·client·navigation 스캔은 `route-coverage:`·`route-call-coverage:`·`navigation-project-coverage:`로 알린다). 경로에 그런 문자가 든 Prisma 스키마·TypedSQL 사실도 내지 않고 `unsafe-names:`로 센다. 소스는 열린 일반 파일 핸들에서 바이트 상한을 지키므로 메타데이터 확인 뒤 파일이 커져도 우회하지 못한다. FIFO는 기다리지 않고 거부한다. `O_NOFOLLOW` 지원 플랫폼에서는 마지막 파일 링크도 거부하지만 모든 부모 디렉터리의 원자적 검사를 보장하지 않는다. Prisma 설정·스키마·TypedSQL 위치는 탐색 밖에서 조립하므로 `--project` 아래 경로 요소마다 먼저 `lstat`으로 확인한다. 중간에 링크 디렉터리(`prisma/`, `.config/`, `prisma/sql/`)가 있으면 읽지 않고 `skipped-symlinks:`에 한 번만 센다. `*.d.ts`는 소스로 파싱하지 않고 Cloudflare D1 바인딩
  선언을 찾을 때만 읽는다.
- 메모리: 소스 파일 하나의 스캔이 끝나면 그 파일의 구문 트리를 바로 놓는다. 파일 사이 단계는 노드가 없는 파일별
  요약(import·export 표, 패키지 이름)과 소스 텍스트만 들고 있다가, 뒤 단계가 트리를 다시 필요로 하면 텍스트에서 다시
  파싱한다. 그래서 최대 메모리는 모든 구문 트리의 합이 아니라 소스 텍스트 크기를 따라 는다. 예외는 ORM·SQL 드라이버
  단계([Node ORM과 SQL 드라이버](#node-orm과-sql-드라이버))다. 지원 패키지를 가져오거나 `D1Database`를 언급하는 소스가
  하나라도 있으면 그 이름 해석기가 모든 소스로 TypeScript Program 하나를 만든다. 그래서 그 단계가 끝날 때까지 모든
  트리를 붙잡고, 그 뒤에야 파일마다 놓는다. 그런 대형 저장소는 여전히 V8 기본 힙을 넘길 수 있고, 그때 프로세스는 종료
  코드 계약 밖에서 중단된다. 더 좁은 `--project`를 주거나 `NODE_OPTIONS=--max-old-space-size=<MiB>`로 힙을 늘린다.
- 구문 깊이: 파싱 직후 소스마다 구문 트리 깊이를 재귀 없이 잰다. 400단보다 깊게 중첩되거나 파싱이 호출 스택을 넘긴
  소스(생성·압축 코드의 긴 `||`·메서드 사슬, 괄호 수백 겹 등)는 뒤 단계에서 모두 빼고 경로와 함께 `parse-errors:`에
  싣는다. 나머지 소스는 그대로 분석하고, 뺀 파일을 가리키는 import는 추적하지 않는다. D1 바인딩을 읽는 선언 파일도
  같은 규칙이고, 그런 `prisma.config`는 `unresolved-prisma-config:`로 센다. 상한은 TypeScript 바인더가 넘치기 시작한
  깊이(`||` 사슬 640단, Node 22 실측)보다 넉넉히 낮고, 공개 npm 소스의 최대 깊이는 220 안팎이다.

</details>

### 사실

| 원천 | `channel` | `method` | `location` | `symbol.qualifiedName` |
|---|---|---|---|---|
| Prisma `model`/`view` | 해석한 테이블 이름 | — | 모델 이름 | `Model` |
| Prisma 스칼라 필드 | 해석한 테이블 이름 | 해석한 컬럼 | 필드 이름 | `Model.field` |
| 암시적 다대다 | `_<관계 이름>` | —와 `A`, `B` | 첫 관계 필드 | `Model.field` |
| `client.<delegate>` 접근 | 모델의 테이블 | — | delegate 이름 | 감싸는 선언 |
| delegate 호출 인자 | 모델의 테이블 | 컬럼 | 객체 키·문자열 | 감싸는 선언 |
| 원시 SQL(`$queryRaw`·`$executeRaw`·`Prisma.sql`·`…Unsafe`·TypedSQL·대문자 리터럴) | 쓰인 그대로의 관계 | — | SQL 리터럴(TypedSQL은 키워드) | 감싸는 선언 |
| Drizzle 테이블·TypeORM 엔터티·Sequelize 모델 선언 | 해석한 테이블 이름 | —와 해석한 컬럼 | 테이블 이름·클래스·모델 이름, 컬럼 키 | `table`·`table.key`(`Entity`, `Model.attribute`) |
| ORM·드라이버 쿼리(빌더·저장소·모델 메서드·드라이버 SQL) | 해석한 테이블 이름 | 읽었을 때 컬럼 | 테이블 인자·메서드 이름·SQL 인자 | 감싸는 선언 |

<details>
<summary>channel 표기·심볼 형식·선언 id</summary>

채널은 코드·매핑이 쓴 그대로다. 한정됐으면(`@@schema`, `FROM s.t`) `schema.table`, 아니면
비한정이다 — PostgreSQL 기본 스키마는 연결 설정이 정하므로 `public` 같은 값을 추측하지 않는다.
이름 자체에 `.`가 있으면(`@@map("a.b")`, SQL의 `"a.b"`) 한 세그먼트로 `a%2Eb`처럼 escape하고,
`%`는 `%25`로 escape한다.

**심볼 형식.** 소스 사실은 `<프로젝트 기준 POSIX 경로>#<이름>(.<이름>)*`이고 바깥 선언부터 적는다.
함수 선언, 이름 있는 클래스·클래스 식, 메서드, 접근자, 클래스 필드, `constructor`, 이름 없는 default
export(`export default <식>`의 식 포함)의 `default`, 모듈 최상위 변수 또는 함수 값 초기값 안에 사실이 있는 변수
(`src/lib/jobs.ts#listJobs`, `src/repo.ts#Repo.save`, `src/api.ts#handlers.GET`). 호출·`new` 인자로 바로 넘긴
화살표·함수 식(인라인 콜백)은 콜백 식이 속한 스코프 id 뒤에 자기 조각을 붙인다(`src/app.ts#<module>.app.get("/users")`,
`src/lib/jobs.ts#listJobs.items.map()`, [인라인 콜백 id](#인라인-콜백-id)). 그 밖의 이름 없는 함수(JSX 속성 값, 즉시
실행 함수, 조건식 값)는 투명하다. 계산된 이름이 끼면 심볼을 만들지 않고, 모듈 최상위 문장에는 심볼이 없다 — 이런 사실은
`missing-relation-usrs:`(isthmus 체인 전용 접두사, 정보용)로 센다. 스키마 사실은 모델 이름(`Job`, `Job.title`), TypedSQL 사실은
`<경로>#<파일 이름>`이다.

소스 사실은 `qualifiedName`과 같은 값의 `symbol.usr`도 싣는다. 감싸는 선언의 tsograph 그래프
id([심볼 id](#심볼-id))라서 `tsograph reach` 출력과 relation-use 사실을 정확한 문자열 일치로 이을 수 있다.
스키마 선언 사실과 TypedSQL 사실도 안정 usr를 싣지만, 그래프 노드가 **아닌** 이름공간을 쓴다:
`<스키마 경로>#model:<Model>`·`#model:<Model.field>`(예: `prisma/schema.prisma#model:Job`,
`prisma/schema.prisma#model:Job.title`, 암시적 다대다 조인 테이블은 `#model:Book.tags`)와
`<sql 경로>#typedsql:<이름>`. Node ORM 선언은 선언 소스 파일을 경로로 삼아 같은 `#model:` 이름공간을 쓴다
(`src/db/schema.ts#model:users`, `src/entities/user.ts#model:User.email`, `src/models/post.js#model:BlogPost.authorId`) —
isthmus capture에 새 표식이 필요 없다. 선언 측 사실이라 어떤 순회에도 나오지 않으며, isthmus `trace`는 모든 순회에 없는
id를 "심볼 없음"이 아니라 "닿지 않음"으로 읽는다.

</details>

### Prisma 스키마 위치(Prisma 7.8.0 CLI 규칙)

프로젝트 루트, `prisma.config.*`가 있는 디렉터리, `prisma`·`@prisma/client`에 의존하는
package.json이 있는 패키지마다:

1. `prisma.config.{js,ts,mjs,cjs,mts,cts}`, `.config/prisma.*`, `.config/prisma.config.*` 중 첫
   설정 파일. default export(`defineConfig({...})`, 객체 리터럴, 같은 파일 `const`)의 `schema`가
   문자열 리터럴일 때만 읽는다. 디렉터리면 다중 파일 스키마이고 그 아래 `.prisma`를 재귀로 모두 읽는다.
2. `schema`가 없으면 `<기준>/schema.prisma`, 그다음 `<기준>/prisma/schema.prisma` 한 파일.
3. package.json `"prisma": { "schema" }`는 설치된 Prisma가 6.x 이하일 때만 쓴다(7.x는 읽지 않는다).

<details>
<summary>해석하지 못한 설정, 스키마 루트별 판정, 여러 패키지의 같은 이름 모델</summary>

리터럴이 아닌 설정 값(`path.join(...)`, 환경 변수)은 추측하지 않는다: `unresolved-prisma-config:`.
`prisma/config`(또는 `@prisma/config`)에서 가져온 `defineConfig`가 아닌 호출을 거친 설정과, 선언 뒤에
바뀌거나(`c.schema = …`, `Object.assign(c, …)`, `({ schema: c.schema } = …)` 같은 구조 분해 대입) 다른 코드로
넘어간 설정 객체도 마찬가지다. CommonJS 설정에서는 모듈 최상위의 `module.exports = …`와 멤버를 읽기만 하는 자리가
아닌 `module`·`exports` 사용(`const cfg = module.exports; cfg.schema = …`, `module['exports'].schema = …`)이 모두 그런
변경이다. 대상을 괄호나 타입 단언으로 감싸도 쓰기다(`delete (module.exports.schema)`, `(c.schema)++`). 설정 객체의 메서드를
부르면(`module.exports.configure()`) 어느 필드든 바뀔 수 있다고 보고, 설정 리터럴의 메서드·접근자·함수 멤버가 `this`로 쓰는
필드(`configure() { this.schema = …; this.typedSql.path = …; }`)는 어디서 부르든 바뀐 것으로 센다.
객체인 멤버를 다른 곳에 넘기거나 별칭에 담는 것도 그렇다(`Object.assign((module.exports).typedSql, { path: 'live' })`,
`const t = config.typedSql; t.path = 'live'`): 문자열 같은 원시 값인 멤버와 판정에만 쓰는 자리(`if (config.typedSql)`)만 읽기다.
변경은 최상위 필드별로 센다: `typedSql`을 바꾸거나 별칭에 담아도 `schema`는 그대로 읽고(스키마는 읽고 TypedSQL 파일만
`unresolved-typed-sql:`로 빼 둔다), `schema`를 바꿔도 `typedSql.path`는 그대로 읽는다. 어느 필드인지 모르는 변경(객체 전체를 넘기거나
별칭에 담기, 계산한 키로 쓰기)만 둘 다 버린다. 계산한 속성 키는 문자열 리터럴이거나 문자열로 초기화한 최상위 `const`일 때 읽는다
(`const k = 'path'; … typedSql: { path: 'old', [k]: 'live' }`는 `live`). 그 밖의 계산한 키는 그 객체의 어느 속성이든 덮었을 수 있다.
`require('prisma/config')`는 파일이 `require`를 따로 선언하지 않았을 때만
인정한다(`module`·`node:module`의 `createRequire`로 만든 `require`는 그대로 로더다).
설정한 경로가 없으면 `missing-prisma-schemas:`. 제 스키마를 가리켰지만 읽지 못한 패키지(읽지 못한 설정, 없는 경로, `--project` 밖의
스키마)도 패키지 경계는 남는다: 그 패키지의 파일과, 그 파일에 import로 이어진 파일의 Prisma 클라이언트 호출은 다른 패키지의 스키마로
정하지 않고 `dynamic`으로 낸다.

스키마 루트마다 따로 판정한다. 한 패키지의 `mongodb` 스키마가 다른 패키지의 SQL 스키마 사실을 지우지 않고,
한 스키마의 `previewFeatures = ["typedSql"]`이 다른 스키마의 `sql/` 폴더를 읽게 하지 않는다.

두 패키지의 스키마가 같은 모델 이름을 쓰면(PostgreSQL 패키지와 MongoDB 패키지의 `Order`) `prisma.order`는 파일이
속한 패키지의 스키마로 정한다. 속한 패키지는 스키마를 찾은 디렉터리 중 그 파일을 품는 가장 깊은 디렉터리다. 다른
패키지 밖의 소스가 그 패키지 안을 가져오지 않고(상대·`paths` import, `package.json` 이름, generator `output`),
다른 스키마의 generator `output`이 모두 문자열 리터럴일 때만 그렇게 한다. 그 파일과 import로 이어진 파일 묶음
(가져오는 쪽·가져온 쪽 모두)도 그 패키지 하나 안에 있어야 한다: 클라이언트는 가져온 모듈이 돌려주는 값으로도,
부르는 쪽이 넘기는 인자로도 건너오므로, 다른 패키지가 가져다 제 클라이언트로 부르는 `list(db)`의 `db.order`는
`dynamic`으로 남는다. 워크스페이스 패키지 이름에 하위 경로를 붙인 import(`@fixture/sql/src/list`)는 그 패키지
디렉터리 안의 파일로 풀어 따라가므로(그 패키지의 `package.json`에 `exports`가 있으면 그 표를 먼저 읽어 `"./list": "./src/list.js"`가
가리키는 파일로 풀고 — 적힌 파일이 디스크에 있으면 그 파일이다(Node는 옆에 `list.ts`가 있어도 `list.js`를 연다). 없을 때만 같은 이름의
TypeScript 소스로 푼다 — 표가 한 파일로 정하지 못하는 하위 경로 — 없는 키, 패턴, 조건마다 다른 대상 — 는 풀지 않는다), 그 패키지가 패키지 밖 파일(`tools/list.ts`)에서 다시 내보내기만 하는 함수도
부르는 쪽과 이어진다. 그래도 파일로 풀리지 않는 그 패키지 소스 import는 그 패키지의 모든 파일과, 그 소스와 import로
이어진 모든 파일에 그렇게 센다. 어느 패키지에도 속하지 않는 파일은 그 묶음이 가리키는 범위가 하나일 때 그 스키마를 쓴다
(`import { PrismaClient } from './packages/sql/generated/client'`). 단 그런 파일이 지정자만으로는 스키마를 알 수
없는 기본 위치 클라이언트(`@prisma/client`)도 가져오면 정하지 않는다. 아니면 이름만으로 스키마를 고르지 않고
`dynamic`으로 둔다. `mongodb` 패키지 안의 사용은 사실로 내지 않는다. 다른 패키지의 스키마를 읽지 못했으면, 읽은 스키마가 모두
`mongodb`여도 그 패키지의 사용은 `dynamic` 사실로 낸다(`unresolved-prisma-config:`·`missing-prisma-schemas:`와 함께).
`.js`·`.cjs`·`.mjs`로 끝나는 상대 import·`require`는 적힌 파일에 잇고, 같은 이름의 TypeScript 소스가 함께 있으면 그쪽에도
잇는다(`bridge.js`와 `bridge.ts`가 나란히 있는 `require('./bridge.js')`): 둘 중 어느 쪽이 도는지는 실행 방식에 달렸다.

</details>

### Prisma 이름 규칙

고정 버전의 Prisma 소스로 확인했다(`@prisma/internals@7.8.0`이 고정한 prisma-engines 커밋,
`@prisma/client-generator-ts@7.8.0`, `@prisma/client-common@7.8.0`,
`@prisma/orm-family-sql@8.0.0-rc.1`–`rc.12`).

<details>
<summary>테이블·컬럼·관계 이름 규칙과 버전 선택</summary>

- **테이블**: `@@map` 값, 없으면 모델 이름 그대로(`psl/parser-database/src/walkers/model.rs`
  `database_name()`). `@prisma/orm-family-sql` 8.0.0-rc.1–rc.11은 첫 글자를 소문자로 바꾸고
  (`lowerFirst(model.name)`), rc.12가 모델 이름 그대로로 되돌렸다(`defaultTableName`, 릴리스 노트).
- **컬럼**: `@map` 값, 없으면 필드 이름(`walkers/scalar_field.rs`, 8.x도 같다).
- **스키마**: `@@schema("s")`가 테이블을 한정한다(6.13부터 GA, PostgreSQL·CockroachDB·SQL Server).
  없으면 비한정이다.
- **암시적 다대다**: 테이블은 `_` + 관계 이름. 기본 관계 이름은 두 모델 이름을 코드 포인트 순
  (대문자가 소문자보다 앞)으로 이은 `<A>To<B>`, `@relation("Name")`이면 `_Name`, 컬럼은 `A`·`B`,
  스키마는 모델 `A`의 스키마다. 63자를 넘는 이름은 잘림 규칙을 추측하지 않고 dynamic으로 낸다.
  Prisma 8 네이티브 PSL에는 암시적 다대다가 없다.
- **내지 않는 것**: 관계 필드, `@ignore` 필드, `@@ignore` 모델(클라이언트에 없다), composite `type`,
  datasource provider가 `mongodb`인 스키마의 모든 모델(`non-relational-stores:`). `Unsupported("…")` 필드는
  컬럼이라 낸다.
- **클라이언트 delegate**: 모델 이름의 첫 글자만 소문자(`uncapitalize`). 런타임이 모델 이름 그대로의
  키도 받으므로 그것도 인정한다.

**버전 선택.** 잠금 파일(`pnpm-lock.yaml`, `package-lock.json`, `npm-shrinkwrap.json`,
`yarn.lock`, `bun.lock`)에서, 잠금 파일이 Prisma를 담지 않으면 package.json의 정확한 버전·`^`·`~`
명세에서 읽는다. `prisma`·`@prisma/client` 2.x–7.x는 Prisma 7 규칙, `@prisma/orm-family-sql`은 8.x
규칙을 고른다(8.x `prisma` 패키지는 다른 CLI라 무시한다). 버전을 모르거나 확인하지 않은 버전
(예: rc.13 이상, 8.0.0)이거나 규칙이 여럿 설치됐으면 후보 규칙을 모두 평가해, 같은 이름은 내고 갈리는
이름은 컬럼 없는 dynamic 사실로 내며 `prisma-naming-unverified:`를 싣는다. 이 limitation은 확인하지 않은
버전을 semver와 짧은 범위·태그 명세(`^7`, `latest`, `workspace:*`)만 원문으로 적고, git·URL·파일·`npm:` 별칭
명세는 자격 증명과 로컬 경로를 옮기지 않도록 `<git specifier>` 같은 범주로 바꾸며 최대 10개만 적는다.
Prisma 8 contract 파일과 클라이언트 API는 읽지 않는다(`prisma-8-surface-unscanned:`).

</details>

### Prisma Client 사용

수신자의 출처가 구문으로 증명될 때만 클라이언트로 본다. 타입 검사기를 돌리지 않고 아무것도
실행하지 않는다.

<details>
<summary>인정하는 클라이언트, 컬럼 사실, 관계 필드</summary>

- `@prisma/client`(`/edge`·`/wasm` 등), `.prisma/client`, generator `output` 디렉터리(스키마 파일 기준,
  상대 경로·tsconfig/jsconfig `paths`로 맞추며 생성물이 커밋되지 않았어도 된다)에서 가져온
  `PrismaClient`의 `new PrismaClient(...)`
- `PrismaClient`·`Prisma.TransactionClient`, 그 지역 별칭, `Omit/Pick/Readonly/NonNullable/Required<…>`,
  교차 타입, `typeof client`, 이를 상속한 인터페이스로 표기한 선언, 그리고 반환 타입(또는 `Promise<…>`)을
  그렇게 표기한 함수
- 한쪽이 클라이언트인 `a ?? b`·`a || b`(`globalThis.prisma ?? new PrismaClient()`),
  `client.$extends(...)`, `client.$transaction(async (tx) => …)` 콜백의 첫 매개변수, 클래스 필드와
  생성자 매개변수 속성(`this.db`)
- 파일 사이 바인딩: 이름·default·이름공간 import, 재수출, `export *`, CommonJS
  `require`·`module.exports`, `await import(...)`. TypeScript 모듈 해석기와 가장 가까운
  `tsconfig.json`/`jsconfig.json`(프로젝트 안으로 제한)으로 풀고 고정점까지 반복한다. 설정과 그
  `extends` 사슬, `package.json`은 실제 경로가 프로젝트 안인 1 MiB 이하 일반 파일만 읽는다. 프로젝트 안
  링크(링크로 둔 tsconfig, 프로젝트 안 저장소로 가는 pnpm `node_modules` 링크)는 따라가고 실제 경로가
  프로젝트 밖인 파일은 읽지 않는다. 경로로나 링크로(예: 저장소가 `--project` 위에 있는 pnpm 워크스페이스
  하위 패키지) 프로젝트 밖에 있는 `extends` 대상과 `package.json`은 없는 파일로 본다. TypeScript가 그
  `extends`만 건너뛰고 설정 자체의 옵션(`paths`·`baseUrl`)은 그대로 쓴다. 설정 파일 자체가 프로젝트
  밖이거나, 설정·`extends` 파일이 상한을 넘거나 읽을 수 없으면 `unreadable-module-configs:`로 세고 그 아래
  import는 기본 해석을 쓴다.

지역 변수·매개변수는 바깥 클라이언트를 가린다. 출처를 추적하지 못한 수신자의
`x.<delegate>.<operation>(...)` 모양 호출은 내지 않고 `unresolved-client-receivers:`로 센다. 증명된
클라이언트의 모르는·계산된 delegate(`prisma[name]`)는 dynamic 사실이다.

컬럼 사실은 delegate 호출 객체 리터럴의 `select`·`omit`·`where`·`data`·`cursor`·`create`·`update`·
`orderBy` 최상위 키와 `distinct`·`by` 문자열 중, 그 모델의 스칼라 필드인 것만 낸다.

그 인자의 관계 필드(`include`·`select`·관계 필터·중첩 쓰기·`orderBy`·`_count`)는 가리키는 모델의 테이블과 암시적
다대다 관계의 조인 테이블을 더한다. 관련 모델의 컬럼은 내지 않는다. 관계 필드를 담았을 수 있지만 읽지 못한 값(변수·전개·
계산된 키·호출 결과)은 `unresolved-prisma-relations:`로 센다. 키마다 마지막 값과 실행될 갈래만 읽는다: 뒤에서 덮은 값과 상수로
배제된 갈래(`false && true`)는 빼고, 모르는 전개는 앞의 키를 확정하지 않는다. 관계 필터의 `false`·`null`은 비교라, 외래 키가 반대편에
있으면 `{ profile: null }`도 그 테이블을 읽는다. fluent API(`findUnique(…).posts()`)는 읽지 않는다.

</details>

### SQL 텍스트

SQL은 가족 공유 어휘 추출기(dartograph `sql_relations.dart`·cartograph `SqlRelations.swift`를 옮기고 같은
벡터로 검증한 포트)로 읽어, 그 벡터가 다루는 SQL은 생산자와 무관하게 같은 관계가 된다. tsograph에는 아직 공유
벡터에 없는 규칙도 있어, 이런 SQL에서는 다른 생산자와 결과가 다를 수 있다.

<details>
<summary>읽는 문장, 보간, 관계 사용으로 보지 않는 이름</summary>

- CTE 본문 안과 CTE 목록 뒤의 `UPDATE`, 괄호 조인의 첫 테이블(`FROM (a JOIN b …)`), 인용 별칭, `COPY t`,
  `STRAIGHT_JOIN`, `UPDATE [LOW_PRIORITY] [IGNORE] t`의 테이블을 읽는다.
- 달러 인용 문자열은 건너뛴다(함수·`DO` 본문은 읽는다).
- 문자열 안의 역슬래시와 `#`는 방언마다 뜻이 다르다. 해석에 따라 관계가 갈리면 공통 관계만 내고 미해석 피연산자
  (dynamic 사실) 하나를 더한다.

- `$queryRaw`·`$executeRaw` 태그 템플릿과 `Prisma.sql` 조각: 보간은 바인드 파라미터라 `?`
  플레이스홀더로 바꾼다. 중첩 `Prisma.sql`, `Prisma.raw('리터럴')`, `Prisma.empty`는 펼친다. 관계 자리의
  플레이스홀더(`FROM ${table}`)는 미해석 피연산자라 dynamic 사실 하나를 더한다.
- `$queryRawUnsafe`·`$executeRawUnsafe`: 문자열 리터럴·같은 파일 `const`는 읽고, 보간 템플릿과 그 밖의
  식은 dynamic 사실이다(가족 규칙).
- TypedSQL: generator가 `typedSql` preview를 켜면 설정 `typedSql.path` 또는 `<스키마 루트>/sql`의
  최상위 `.sql` 파일을 읽는다.
- 그 밖의 문자열 리터럴은 SQL 동사와 관계 키워드가 대문자일 때만 읽는다(strict). 소문자 SQL처럼 보이는
  리터럴은 `skipped-sql-literals:`로 센다.

추출기는 다음 세 경우의 이름을 relation-use로 내지 않는다. persistence 생산자 계열이 공통 사례(같은 SQL 문자열과
기대 관계)로 고정한 규칙이다.

- 함수 인자 안의 `FROM`: 그 `FROM`을 감싼 가장 안쪽 `(`가 함수 이름(SQL 절 키워드가 아닌 비인용 이름) 바로 뒤에
  있고 그 괄호가 `SELECT`·`WITH`·`VALUES`로 시작하지 않으면 관계가 아니다. 예: `EXTRACT(YEAR FROM created_at)`,
  `TRIM(BOTH ' ' FROM name)`, `SUBSTRING(name FROM 2 FOR 3)`. 하위 질의(`FROM (SELECT …)`·`IN (SELECT …)`)와 CTE
  본문(`AS MATERIALIZED (DELETE FROM t …)`)의 `FROM`은 그대로 관계다. 다른 키워드 뒤 괄호 속 문장
  (`COPY (DELETE FROM t …)` 등)은 함수 인자로 읽으므로 그 `FROM`은 관계를 내지 않는다.
- 같은 문장(`;`로 나뉜 구간)이 정의한 CTE 이름을 가리키는 한정자 없는 피연산자
  (`WITH recent AS (…) SELECT * FROM recent`). 비인용 이름끼리는 대소문자를 무시하고 인용 이름은 그대로 비교한다.
  `public.recent`는 CTE가 아니다. CTE 본문이 읽는 관계는 그대로 내지만, 테이블과 같은 이름의 CTE는 그 문장의
  테이블 사용도 가린다.
- `IS [NOT] DISTINCT FROM`의 `FROM`.

이 셋은 미해석 피연산자로도 세지 않으므로 그 자리의 바인드 플레이스홀더(`$queryRaw`의
`IS DISTINCT FROM ${value}`)는 dynamic 사실을 더하지 않는다. 이 규칙이 알아보는 단어는 strict 모드에서도
대소문자를 가리지 않는다.

</details>

### Node ORM과 SQL 드라이버

이름 규칙·출처·오라클은 [docs/PERSISTENCE.md](docs/PERSISTENCE.md)에 있다.

<details>
<summary>해석 방법과 라이브러리별 규칙</summary>

- **해석.** 프로젝트 소스만 담은 TypeScript Program(lib·`node_modules` 없음, 프로젝트 안 모듈 해석)의 심볼 해석만
  쓴다. 아무것도 실행하지 않고 추론한 타입도 쓰지 않는다. 패키지 값은 import 지정자와 이름으로 식별한다. 수신자는
  출처(초기값, 반환 값, 타입 표기와 그 멤버, 데코레이터, 콜백 매개변수, import·CommonJS `require`·`module.exports`)를
  증명했을 때만 인정한다. 지원 패키지를 import하거나 `D1Database`를 언급하는 소스가 없으면 이 단계를 건너뛴다.
- **값이 하나일 때만 확정한다.** 이름은 모든 갈래가 같은 값일 때만 정적이다: 조건식의 두 갈래, 모든 `return`, `let`의
  초기값과 모든 대입(`a ? 'x_archive' : 'x_live'`, `let t = 'one'; t = 'two'`는 dynamic, `sql += ' JOIN …'`이 있으면
  호출 인자가 dynamic). 선언 뒤에 바꾼 객체의 속성(`T.u = 'b'`, `Object.assign(T, …)`)은 리터럴에서 읽지 않는다.
  `env.TABLE ?? 'defaults'`는 왼쪽을 몰라 dynamic이다. TypeORM·Sequelize의 이름 옵션이 있지만 읽지 못하면
  (`{ name: process.env.COL }`, `{ tableName: process.env.T }`, 바뀐 옵션 객체) 기본 이름으로 대체하지 않는다: 테이블은
  dynamic, 컬럼은 생략하고 `orm-naming-unverified:`·`unreadable-orm-declarations:`로 알린다.
- **Drizzle**(drizzle-orm 0.45.3): 테이블은 쓴 그대로(`pgTable`·`sqliteTable`·`mysqlTable`·뷰·`pgSchema().table`·
  정적으로 계산되는 `pgTableCreator`). 컬럼은 빌더 이름, 없으면 객체 키 — 모든 `drizzle()` 호출과 `drizzle.config.*`의
  `casing`(`snake_case`·`camelCase`)이 같을 때만 변환한다. 사용: 테이블 인자의 `from`·`insert`·`update`·`delete`·조인·
  `$count`, `t.column`, `.values()`·`.set()` 키, `columns`·`with`(`relations()` 경유)가 있는
  `db.query.<key>.findMany/findFirst`, `sql` 템플릿.
- **TypeORM**(1.1.1·0.3.31): `@Entity` 이름 또는 `snakeCase(클래스)`, `entityPrefix`, 스키마; 컬럼 `name` 또는 속성;
  임베디드 접두사; 조인 컬럼 `camelCase(속성_참조)`; 조인 테이블 `snakeCase(소유_속성_대상)`과 `camelCase(테이블_주키)`
  컬럼. 사용자 `namingStrategy`면 명시 이름만 남긴다. 사용: 저장소, ActiveRecord 엔터티, 엔터티 인자의 EntityManager
  호출, QueryBuilder 엔터티·별칭, `query(sql)`.
- **Sequelize 6**(6.37.8, inflection 1.13.4): `tableName`, 없으면 `modelName`(freeze) 또는
  `underscoredIf(pluralize(modelName))`; `field` 또는 `underscoredIf(속성)`; 자동 `id`·타임스탬프; 연관 외래 키와 문자열
  `through` 조인 테이블. 사용: 모델 메서드, `include`, `where`·`attributes`·값 키, `sequelize.query(sql)`.
- **knex**(3.3.0): `knex('t')`, `from`·`into`·`table`·조인(`'t as a'`, `{ a: 't' }`, `withSchema`), 한정했거나 테이블이
  하나인 사슬의 컬럼, `knex.raw(sql)`. `knex.schema` DDL은 무시한다.
- **원시 드라이버와 D1**: 증명한 클라이언트의 `query`·`execute`·`prepare`·`exec`·`run`·`all`·`get`·`each` SQL, libSQL
  `batch`, `postgres`·`neon`·`@vercel/postgres` 태그 템플릿, D1 바인딩(`D1Database`로 선언된 속성의 `env.DB` —
  `.d.ts` 포함 — 과 `D1Database` 표기). 게이트가 받은 보간 템플릿 문자열은 원문에 이름으로 쓴 관계와 dynamic 사실
  하나를 낸다.

모든 규칙은 `experiments/orm-naming-oracle`이 검증한다: 합성 fixture를 실제 라이브러리로 실행해(sql.js의 drizzle-kit
DDL, TypeORM `sqljs` synchronize, pg-mem의 Sequelize, knex `toSQL()`) 이름을 기록하고, `src/schema/orm/oracle.test.ts`가
오프라인으로 대조한다(기록 시점 100% 일치).

</details>

### 지원 표면 밖

Kysely, Objection, MikroORM, pg-promise, sequelize-typescript 모델, `sqlite` 래퍼, MSSQL, Oracle, slonik의
쿼리는 해석하지 않는다. 이를 쓰는 파일 수를 `unsupported-db-packages:`로, Mongoose·MongoDB·DynamoDB·Firebase·
Redis는 `non-relational-stores:`로 센다. 그 파일의 대문자 SQL 리터럴은 여전히 SQL 텍스트로 읽는다.

### limitation 접두사

`prisma-schema-not-found:`, `unresolved-prisma-config:`, `missing-prisma-schemas:`,
`schema-outside-project:`, `non-relational-stores:`, `prisma-naming-unverified:`,
`prisma-8-surface-unscanned:`, `unparsed-schema-lines:`, `unresolved-field-types:`,
`ignored-prisma-elements:`, `unresolved-generator-outputs:`, `unresolved-typed-sql:`,
`unsupported-db-packages:`, `dynamic-relation-names:`, `skipped-sql-literals:`,
`unresolved-client-receivers:`, `unresolved-prisma-relations:`, `unresolved-orm-receivers:`, `orm-naming-unverified:`,
`unreadable-orm-declarations:`, `orm-evaluation-truncated:`, `provenance-truncated:`,
`missing-relation-usrs:`, `invalid-relation-names:`, `unreadable-sources:`, `oversized-sources:`,
`parse-errors:`, `unreadable-module-configs:`, `skipped-symlinks:`, `unsafe-names:`,
`scan-truncated:`. 모두 호출 측 한계라 isthmus가
심각도를 바꾸지 않으며, 조인하지 못한 dynamic 사실은 isthmus가 직접 센다(`unjoined-dynamic-relations`).

### 카탈로그와 조인

schemagraph는 DDL 파일을 직접 읽지 않으므로, Prisma 마이그레이션 폴더의 카탈로그는 임시
데이터베이스에서 모은다. `prisma/migrations/*/migration.sql`을 버릴 PostgreSQL에 순서대로 적용한 뒤:

```sh
schemagraph scan "postgres://…/scratch" --source-id prisma-migrations --emit-document catalog.json -o graph.json
schemagraph facts --document catalog.json --project <root> -o sql-facts.json
tsograph schema --project <root> > js-facts.json
isthmus check --pairs js-facts.json sql-facts.json
```

`fixtures/schema/prisma-app`은 자체 마이그레이션을 가진 합성 프로젝트다. 이렇게 조인하면 오류가 없다
(`@@ignore` 모델에 대한 예상된 `relation-decl-without-use-unverified` 경고 하나).

`fixtures/schema/drizzle-d1-app`(Hono·Drizzle·원시 D1 SQL)은 마이그레이션으로 만든 SQLite 카탈로그와 조인한다
(`sqlite3 app.db < migrations/0000_init.sql`과 `0001_audit.sql` 뒤 `schemagraph scan "sqlite:app.db" …`): 오류·경고 없이
관계 5개와 컬럼 14개가 짝지어진다. 라우트 핸들러가 이름 있는 함수면 `tsograph reach`와
`schemagraph impact --format language-traversal`로 `isthmus trace`가 라우트에서 테이블과 DB 의존자까지 잇는다
([docs/PERSISTENCE.md](docs/PERSISTENCE.md#isthmus와-잇기)).

## `tsograph graph`, `tsograph reach`, `tsograph impact`

```sh
tsograph graph  --project <root> [--tsconfig <file>] [--workspace <root>] [--generated-at <timestamp>] [--format json|ndjson]
tsograph reach  (--project <root> [--tsconfig <file>] [--workspace <root>] | --graph-file <snapshot.json>) [--max-depth <n>] [--max-reached <n>] [--dispatch direct|bound|candidates] [--entry-points] [--generated-at <timestamp>] [--format json|agent] <id>...
tsograph impact (--project <root> [--tsconfig <file>] [--workspace <root>] | --graph-file <snapshot.json>) [--max-depth <n>] [--max-reached <n>] [--dispatch direct|bound|candidates] [--entry-points] [--generated-at <timestamp>] [--format json|agent] <id>...
```

TypeScript 컴파일러 API로 프로젝트의 TypeScript/JavaScript 호출 그래프를 만든다(루트 `tsconfig.json`,
없으면 `jsconfig.json`, 둘 다 없으면 번들러식 기본값 위의 `Program`·`TypeChecker`, `allowJs`는 항상 켠다).
분석 대상 코드는 실행하지 않고 진단도 계산하지 않는다. 읽을 수 있는 설정이 없으면 자동 타입 루트
(`node_modules/@types`)를 설정이 루트에 있을 때처럼 프로젝트 루트와 그 상위에서 찾는다. 그래서 결과가 실행 위치에
따라 달라지지 않는다. Node 백엔드·client·navigation의 Program도 같다.

- `graph`는 `tsograph-graph` v1 스냅샷(tsograph 자체 형식, isthmus 입력 아님)을 낸다: `nodes`(`id`·`kind`·
  `location`·선택 `entries`·선택 `unresolvedCalls`), `edges`(`from`·`to`·`kinds`·`evidence`), `statistics`,
  `limitations`, `limitationsByMode`(`--dispatch` 모드 `direct`·`bound`·`candidates`별 정확한 limitation), `graphRevision`,
  읽을 수 있으면 `revision`. 스냅샷은 모든 근거 등급을 나타낸다
  ([인터페이스 디스패치](#인터페이스-디스패치boundcandidate-간선) 참고): 심볼 쌍마다 근거 등급별 간선은 많아야 하나이고,
  같은 쌍의 더 강한 간선들이 종류를 모두 덮는 약한 간선은 어느 모드의 순회도 바꾸지 못하므로 뺀다. 노드
  `unresolvedCalls`는 상한 없는 정확한 수다.
- `reach`는 root id에서 닿는 심볼(`direction: "dependencies"`), `impact`는 root에 닿는 심볼
  (`direction: "dependents"`)을 isthmus
  [`language-traversal` v1](https://github.com/ictechgy/isthmus/blob/main/docs/LANGUAGE-TRAVERSAL.md)로 낸다.
- id는 [심볼 id](#심볼-id)다. `tsograph routes`·`tsograph schema` 출력의 `symbol.usr`와 같은 문자열이다.
  중복 id는 처음 나온 순서로 한 번만 둔다(그 순서가 `reached[].roots` 인덱스의 뜻이다).

<details>
<summary>compiler 설정, <code>--workspace</code>, 읽는 파일의 범위</summary>

`--tsconfig`는 `--project` 안의 JSON compiler 설정 파일을 명시한다(상대 경로는 `--project` 기준, 절대 경로도 realpath가
안이면 받는다). 상대 옵션은 받은 경로의 디렉터리에서 해석한다. 명시한 설정이 잘못되면 기본값으로 숨기지 않고 실패한다.
직접이든 symlink로든 `--project` 밖 설정은 분석 전에 사용법 오류(`64`)다(안의 설정이 밖의 공용 설정을 `extends`하는 것은
된다). 없거나 읽지 못하는 설정·1 MiB를 넘는 설정은 `2`다. `routes --role client`·`navigation`의 `--tsconfig`도 같다.
`--workspace`는 프로젝트를 포함하는
소스 경계와 그 기준 id를 선택해 패키지 간 호출을 연결한다. 파일별 nearest/reference 설정을 사용하고 호환되지 않는
타입 문맥 간 import는 미해결로 남긴다. 서버 프레임워크 발견은 여전히 workspace 루트 manifest를 사용한다. 의존성·빌드 디렉터리와
symlink는 제외하며, `tsconfig.json`/`jsconfig.json`의 `include`·`files`가 고르는 루트 파일에도 같은 걷기 정책을 적용한다
(`--project` 안, `--workspace`를 주면 그 안; `node_modules`·`dist`·`build`·`out`·`coverage`·점·Prisma 생성 출력 디렉터리 제외;
symlink는 따라가지 않음; 디렉터리 항목은 500,000개까지만 열거). 시작 디렉터리가 그 루트 밖인 include 패턴과 루트 밖
`files` 항목은 열거하지도 루트 파일로 쓰지도 않고 `graph-config:`로 센다. 문장은 스캔 루트의 설정이면 설정 파일 이름을, 아니면 그 패턴을
적은 설정의 프로젝트 기준 경로(`packages/a/tsconfig.json`; `--workspace`면 workspace 기준)를 쓴다. 이름으로 적은 `files` 항목이나 와일드카드 없는
include 경로가 그 제외 디렉터리 안이거나 symlink를 거치면 역시 쓰지 않고 같은 곳에 센다. 그 디렉터리에서 글롭이 고를
파일은 걷기처럼 세지 않는다. 두 곳의 파일 모두 프로젝트 소스가 import하거나 참조하면 읽는다.
루트 `package.json`·`vercel.json`은 1 MiB 안의 symlink가 아닌 일반 파일일 때만 읽는다. symlink·FIFO·장치·권한
실패는 따라가거나 기다리지 않고 읽지 못한 것으로 알린다(`bound-dispatch:`, `entry-points:`). 지원 밖이거나 불완전한 정적 PnP 의존성 입력을 명시하고 `.pnp.cjs`는 실행하지 않는다.

</details>

<details>
<summary>스냅샷·NDJSON·크기 상한</summary>

CLI의 graph JSON은 문서 전체 문자열 없이 순서대로 쓴다. `--format ndjson`은
`tsograph-graph-ndjson` v1 header 뒤에 노드·간선 하나씩을 행으로 내보낸다. 그래프·compiler
상태는 여전히 메모리에 존재한다. bridge-facts·순회는 교환 상한을, in-memory 명령 API는 제한된
String 반환 계약을 유지한다. 저장 순회는 128 MiB 이내의 검증된 JSON·NDJSON 스냅샷을 읽으며 현재
소스·설정·Git을 조회하지 않는다. 더 큰 NDJSON은 별도 chunk reader로 실제 입력1GiB·header8MiB·record256KiB,
노드500,000개·간선2,000,000개와 보관 가중치512MiB 상한 안에서 읽는다. ID·소스 경로 문자열을 공유하며,
가중치는 UTF16 payload와 고정 record overhead의 admission 예산이지 실제 RSS 측정·보장이 아니다.
일반 JSON/text API의128MiB 상한은 유지한다. 큰 입력은 chunk 기능이 있는 파일 시스템이 필요하다.
Node reader는 no-follow/nonblocking regular-file 읽기와 열린 파일의 신원을 검사하며, 지원하지 않는
host에서는 무제한 읽기로 대체하지 않고 실패한다. 캡처된 project·revision·hash와 가능한 mode별 한계를 보존한다.
옛 스냅샷은 전역 한계와 mode 정보 부재를 명시한다. NDJSON의 header 개수·행 순서·참조 무결성·
그래프 해시를 검사하고 잘리거나 변조된 입력은 거부한다. 작은 경로는 제한된 전체 입력과 복원된 그래프를
보관하고, 큰 경로는 bounded record 한 개와 검증된 그래프를 보관한다. 순회 색인은 별도이므로 streaming을
전체 메모리 보장으로 보지 않는다. 실제 EOF·개수·graphRevision 검증 전에는 순회 결과를 반환하지 않는다.
코드 변경 뒤에는 다시 캡처한다.
`graph`는 쓰기 전에 읽기 쪽의 노드·id·limitation 검사를 그대로 돌린다. 그래서 종료 코드 `0`으로 쓴 스냅샷은 (위 크기 상한 안에서)
`--graph-file`이 받는다. 노드 id는 8,192자 이하이고, 파일 경계는 노드의 `location.path` 바로 뒤의 `#`다. 경로에 `#`가 든
파일(`#entry.ts`)도 왕복한다. id가 더 길거나 소스 경로에 역슬래시·제어 문자가 든 그래프는 쓰지 않고, 그 이름을 담지 않은 문구와
종료 코드 `2`로 끝낸다.

</details>

<details>
<summary>그래프 노드가 아닌 root id와 종료 코드</summary>

- **그래프 노드가 아닌 root**는 cartograph·kartograph처럼 계약의 `root-not-found` 규칙을 따른다. 나머지 root로 문서를
  그대로 내고, 그런 id는 요청한 자리의 `roots` 항목에 원문 `id`만 두고 **`symbol`을 싣지 않는다**(isthmus `trace`는
  symbol이 있는 root만 잇는다). 문서에는 `truncated: true`, `truncationReasons`의 `root-not-found`, `root-not-found:`
  limitation 하나를 단다. 그리고 **문서를 출력한 뒤 `64`로 끝나며** 표준 오류에 id 목록을 알린다 — 종료 코드를 보는
  파이프라인은 오타에 여전히 멈추고, 부분 순회를 받는 호출자(예: `acceptExitCodes: [0, 64]`를 준 isthmus capture)는 문서를
  읽는다. 순수 사용법 오류는 표준 출력이 비어 있어 구별된다. 그래프 노드인 root가 하나도 없으면 `reached`가 빈 문서다.
  limitation과 표준 오류는 두 종류를 구별한다: `#model:`·`#typedsql:` [선언 id](#사실)는 어떤 순회도 닿지 않는 것으로
  이미 아는 비노드 id이고(순회 root에서 빼면 된다), 그 밖은 모르는 id다. 형제 생산자처럼 strict 옵션은 따로 없다.
- 종료 코드: `0` 성공, `2` 프로젝트를 읽을 수 없거나 출력이 16 Mi 문자를 넘음(문서 없음), `64` 사용법 오류(표준 출력 비어
  있음) 또는 root-not-found(문서 출력). 구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘긴 소스는 그 파일만
  compiler Program에서 뺀다. 노드가 없고 `parse-errors:`에 실리며 분석 완전성을 인정하지 않는다. 그래도 분석이 호출
  스택을 넘기면 `2`이며, `schema`·`routes`·`graph`/`reach`/`impact`·`navigation`이 원인과 함께 그런 파일을 빼거나
  나누라는 같은 문구를 쓰고 부분 문서는 내지 않는다.

</details>

### 에이전트용 압축 출력(`--format agent`)

`reach`와 `impact`는 `--format agent`를 받는다. 같은 순회를 심볼 하나에 한 줄인 텍스트로 낸다. 기본값은 그대로 `--format json`이고, isthmus가 읽는 것도 JSON뿐이다.

```sh
tsograph impact --project fixtures/graph/next-prisma --format agent 'src/lib/jobs.ts#listJobs'
```

```text
[IMPACT] listJobs | reached:5 | depth:2 | dispatch:bound
  d1 src/app/api/jobs/route.ts:8 GET [direct] | export async function GET() {
  d1 src/components/job-list.tsx:3 JobList [direct] | export async function JobList() {
  d1 src/lib/index.ts:1 listJobs [direct] | export { listJobs, createJob as addJob } from './jobs';
  d1 src/lib/jobs.ts:18 countJobs [direct] | export default async function countJobs() {
  d2 src/app/jobs/page.tsx:4 JobsPage [direct] | export default async function JobsPage() {
unknown: 6 repo-wide limitation(s) (see --format json)
```

| 줄 | 내용 |
|---|---|
| 머리 줄 | `[IMPACT]` 또는 `[REACH]`, root 이름(앞의 둘, 그 뒤는 `+N`), 도달한 심볼 수 `reached:`, 가장 깊은 깊이 `depth:`, 모드 `dispatch:`. 순회가 잘렸으면 이유와 함께 `truncated:`를 붙인다 |
| `d<깊이> <경로>:<줄> <이름> [<근거>] \| <소스 줄>` | 도달한 심볼 하나. 순서는 JSON 문서와 같다(깊이, 그다음 id). 소스 줄은 `--project`에서 읽어 72자로 자른다. `--graph-file` 입력에는 소스 줄이 없다 |
| `... +N more (re-run with --format json for full list)` | 심볼 줄이 20개를 넘으면 나온다. 전체 수는 머리 줄에 그대로 있다 |
| `not-found: <ids>` | 그래프 노드가 아닌 root id(앞의 다섯). JSON과 마찬가지로 종료 코드는 `64`다 |
| `unknown: N repo-wide limitation(s) (see --format json)` | 문서에 실린 `limitations`의 수. 문장은 JSON 출력에만 있다 |

이 fixture에서 텍스트는 559바이트, JSON 문서는 4,068바이트다. 텍스트에는 `via`·`roots`·`relationships`·`unresolvedCalls`와 limitation 문장이 없으므로, 심볼까지의 경로나 빈틈의 원인이 필요하면 `--format json`을 쓴다.

### 노드와 간선

노드는 프로젝트 자체 소스 파일에서만 만든다(`tsograph schema`와 같은 걷기 규칙, Prisma generator 출력 제외,
모든 라우트 파일 포함). `node_modules`·TypeScript lib·생성 클라이언트의 선언은 노드가 아니고, 그리로 가는
호출은 외부로 센다.

<details>
<summary>노드 종류, 간선 종류, 호출을 잇는 방법</summary>

| 노드 종류 | 뜻 |
|---|---|
| `module` | `<경로>#<module>`: 최상위 문장과 이름 있는 선언 밖의 코드 |
| `function`·`method`·`constructor`·`accessor`·`class`·`field`·`variable` | 심볼 id 규칙이 이름 붙이는 선언(함수 값 변수·객체 속성·[인라인 콜백](#인라인-콜백-id)은 `function`) |
| `export` | 그 자체가 선언이 아닌 내보내기(별칭·재내보내기·구조 분해) |

| 간선 종류 | 뜻 |
|---|---|
| `call` | 직접 호출(태그 템플릿·데코레이터·`super(...)` 포함) |
| `new` | `new C()` → 본문 있는 생성자, 없으면 클래스 노드 |
| `callback` | 함수 값을 인자로 넘김(`items.map(format)`, `withAuth(handler)`) |
| `reference` | 그 밖의 함수 값 참조(`export default handler`, `{ onClick: h }`, `action={fn}`) |
| `jsx` | JSX 컴포넌트(`<JobList />`, `<화면 />`): TypeScript 규칙으로 내장 태그(ASCII 소문자로 시작하거나 이름에 `-`가 있음)가 아닌 모든 태그 |
| `alias` | export 노드 → 해석한 선언 |
| `initializer` | 생성자·클래스 → 인스턴스 필드 초기값, 생성자 없는 파생 클래스 → 기반 생성, 모듈 스코프 → 최상위 변수 초기값·static 필드 |
| `contains` | 인라인 콜백을 어휘적으로 담은 노드 → 콜백 노드(`<경로>#<module>` → `<경로>#<module>.app.get("/users")`). 콜백을 부르는 쪽(`app.get`, `items.map`)은 대개 외부라, 이 간선이 담은 노드에서의 도달과 콜백 안에서의 역방향 영향을 잇는다. 콜백이 실제로 실행되는지는 증명하지 않는다. 인라인 콜백에 노드가 없던 때는 그 코드가 담은 노드에 귀속했으므로 도달 집합은 같다 |

호출은 checker 심볼로 모듈을 넘어 잇는다: named/default/namespace import, 재내보내기(`export *` 포함),
경로 별칭, 값 별칭(`const h = g`), 구조 분해(`const { GET } = handlers`, `const { f } = await import('./m')`),
객체 리터럴 멤버. 추측하지 않는다.

- 인터페이스·타입 리터럴 시그니처로 부른 메서드는 수신자가 `new C()`·객체 리터럴로 초기화된 `const` 변수나
  `readonly` 필드일 때만 `direct`로 잇는다(그때 구현이 증명된다). union 수신자는 본문 있는 멤버를 모두 잇고,
  증명하지 못한 부분은 `partial-dispatch:`로 센다. 남은 인터페이스 호출은
  [인터페이스 디스패치](#인터페이스-디스패치boundcandidate-간선)가 추측 대신 `bound`·`candidate` 간선으로 잇는다.
- 하위 클래스가 재정의한 메서드 호출은 정적으로 해석한 선언에만 잇고 `overridden-methods:`로 센다.
- 매개변수·`any`·계산된 호출 대상·함수가 아닌 값·풀리지 않는 프로젝트 import를 거친 호출은 간선 없이
  `unresolved-calls:`에 이유별로 센다.
- 닫힌 callback 매개변수, 프로젝트 함수가 반환한 지역 callback, 안전하게 읽은 이름 있는 메서드는
  호출 가능 값 흐름으로 증명해 `bound` 근거로 잇는다. 닫힌 프로젝트 함수 선언(본문 하나)에
  화살표·함수 식 callback을 직접 넘긴 경우에는 그 함수의 callback 직접 호출 인자도 읽으며, 반환된
  closure 안의 호출도 따른다. 팩터리가 받는 callback 매개변수는 단순 식별자여야 하며
  기본값·나머지·대입·탈출 참조가 없어야 한다. 인자 위치를 가리는 전개도 미해석으로 둔다. callable 흐름은 전부 증명해야 하므로
  객체와 함수가 섞이거나 모르는 값이 있으면 원래 공백을 남기고 타입 후보를 열거하지 않는다.
- 타입 선언을 찾지 못한 패키지(의존성 미설치, 타입 없는 패키지)를 거친 호출은 외부이고
  `missing-dependencies:`로 센다.
- 모듈 스코프는 import하는 쪽에서 잇지 않는다(import 시점 부수 효과는 `<module>` 노드에 남는다).

</details>

### 인터페이스 디스패치(bound·candidate 간선)

모든 간선은 근거 등급 `evidence`를 싣는다. 등급은 포개진다: `direct` 그래프 ⊂ `bound` 그래프 ⊂ `candidate` 그래프.

| `evidence` | 뜻 |
|---|---|
| `direct` | checker 심볼(또는 위의 수신자 고정 초기값)로 대상을 증명했다. |
| `bound` | 인터페이스·구조 타입 수신자 호출(`this.deps.store.findItem()`, `repository.save()`)이나 닫힌 callable 값 호출(`invoke(callback)`, `make()()`)이고, 스캔한 프로젝트 안에서 관찰한 수신자·호출 가능 값이 모두 본문 있는 프로젝트 구현·호출 가능 선언으로 해석된다. 대상마다 `bound` 간선 하나(같은 쌍의 더 강한 간선이 이미 덮으면 뺀다 — 스냅샷 규칙). |
| `candidate` | 흐름을 다 증명하지 못해, 구현할 수 있는 프로젝트 클래스·객체 전부로 잇는다: 수신자 인터페이스를 `implements`로 선언한 클래스(직접, 기반 클래스, 확장 인터페이스를 거쳐), 그리고 타입이 수신자 타입에 대입 가능한 클래스·객체 리터럴(`TypeChecker.isTypeAssignableTo`, 고정한 TypeScript 5.9.3의 공개 API, 타입 매개변수 수신자는 제약 타입). 과대 근사다. |

<details>
<summary><code>bound</code> 값을 증명하는 방법</summary>

`bound` 값을 구하는 방법(전체 프로그램, 문맥·경로 비민감): `new C(...)`, 객체 리터럴, `this`(감싼 클래스와
프로젝트 하위 클래스), 변수 초기값과 모든 대입, 매개변수(기본값과, 함수 선언·`const`에 담긴 함수·생성자의 모든
호출 위치의 같은 자리 인자 — `super(...)`와 생성자 없는 하위 클래스의 암묵 `super` 포함), 객체 구조 분해, 객체
리터럴·클래스 인스턴스의 속성(초기값·매개변수 속성·getter 반환값, 그리고 쓰기 수신자 타입에 그 값이 올 수 없는 경우를
뺀 모든 같은 이름 속성 쓰기 — 쓰기 수신자 식의 흐름이 알려져 있고 비어 있지 않으며 그 값(클래스면 프로젝트 하위 클래스
인스턴스 포함)을 담지 않을 때만 뺀다. 구조적 대입, 공통 상위 타입을 거친 배열 공변성, 메서드 매개변수 이변성 때문에
형변환 없이도 어느 타입 자리에든 값이 들어갈 수 있어 타입만으로는 빼지 않는다), 호출한 함수의 반환 값(인터페이스 타입 팩터리는 수신자
값으로 푼다), `await`·`?:`·`??`·`||`·`&&`·쉼표 연산자. 호출·속성을 거쳐 자기 자신에게 흘러드는 자리
(`this.store = this.store.withCache()`, 재귀 래퍼)는 고정점까지 되풀이한다. `new ItemHandler({ store: new SqlItemStore(client) })`,
`createLookup({ store })`, `new ItemService(sql)`, 기본 매개변수 DI(`store: ItemStore = new MemoryItemStore()`),
팩터리로 만든 모듈 싱글턴 같은 조립 지점을 모듈을 넘어 따라간다.

반사 대상이 모르는 경우에만 반환 의존성 컨테이너의 identity를 좁게 증명한다. 이름이 있고 안정적이며 닫힌
프로젝트 `FunctionDeclaration`이 동기·비제너레이터로 반환한 객체 리터럴이 정적 own-data 속성만 가지면
무관한 모르는 반사 대상과 분리할 수 있다(전개·계산 키·메서드/접근자·`__proto__`·`then`은 거부). 팩터리의
모든 사용은 호출 결과를 단순한 한 단계 객체 구조 분해로 바로 받거나, 안정한 wrapper의 직접 식별자 호출에
팩터리를 정확한 인자로 넘겨 그 wrapper 매개변수가 같은 투영만 해야 한다. 앞쪽 전개, optional/default/rest
또는 대입된 매개변수, 전달·전체 객체 alias/반환/인자 전달, lexical `arguments`, 열린 속성·opaque import,
async/generator 팩터리는 계속 모름이다. 알려진 반사 대상은 항상 막고, 이 예외는 구조적 타입의 비겹침을
사용하지 않는다. named import는 허용하지만 namespace/member와 괄호로 감싼 함수 호출은 의도적으로 미룬다.

같은 external-module 파일의 private cache 리터럴도 같은 증명을 쓸 수 있다. 최상위 `let` 슬롯 하나의
초기값이 없거나 `null`, shadow되지 않은 전역 `undefined`이고, 리터럴을 버리는 직접 `memo =` 또는
`memo ??=` 표현문 대입으로 정확히 한 번만 만들 때만 허용한다. 안정한 닫힌 named 함수는 그 슬롯을
반환할 수 있고, 다른 슬롯 읽기는 `memo`, `!memo`, `null`/전역 `undefined`와의 동등·부등 비교인 좁은
조건 guard여야 한다. 버리는 `memo = null`/전역 `undefined` 초기화는 허용하지만 export, 전체 객체 사용,
멤버 읽기, setter, 복합·논리 대입, 추가 객체 대입은 계속 모름이다.

관찰한 mutation은 연산·수신자·키·값/source/descriptor·prototype 인자를 내부 색인에 보존한다.
`Object.setPrototypeOf`, `Reflect.setPrototypeOf`, `__proto__` 쓰기는 해당 수신자의 증명을 무효화한다.
mutator 값 탈출·불완전한 별칭과 `__defineGetter__`/`__defineSetter__`는 opaque mutation으로 남긴다.
declaration file이나 무관한 키 이름만으로 부수효과가 없다고 판단하지 않는다.

좁은 생성자 carrier 증명은 정확한 의존성 객체 리터럴을 모르는 반사 대상과 분리할 수 있다. 닫힌 비내보내기
프로젝트 클래스, private readonly 매개변수 속성, 완전한 instance 소비·projection 감사와 로컬로 증명한
mutation 효과가 필요하다. optional Date callback도 명시적인 own data 속성으로 있어야 한다. genuine
`undefined`·`null`은 기본값 선택을 증명하며, 정확히 감사한 Date 화살표도 직접 공급할 수 있다. 누락된 키는 `toString`·
`constructor` 같은 상속 속성이 기본값 호출을 막을 수 있어 미해석으로 남긴다. cast와 optional 타입은
런타임 부재의 근거가 아니다. 초기 carrier 메서드는 runtime 매개변수가 없어야 하며, 허용하는 instance 호출도
인자가 없어야 한다. 감사한 wrapper의 필수 identifier 전달만 유지하고, default나 암묵적 `arguments` 누출은
증명하지 않는다. default/rest/구조 분해
매개변수·decorator·async/generator 실행 및 증명하지 못한 암묵적·coercion 평가도 불확실성을 유지한다.
매개변수 속성의 저장·인스턴스 필드·메서드 slot의 충돌과 setter 가로채기는 class-field emit 옵션과 독립적으로
감사한다. TypeScript private/readonly 자체는 런타임 소유권 근거가 아니다. instance/bag 탈출, 별칭, accessor,
상속, 위험한 callback과 증명하지 못한 mutation 수신자는 계속 미해석이다. 과거 허용했던 optional 누락이나
감사하지 않은 진입 효과도 candidate 또는 미해석으로 바뀔 수 있다. private primitive object/array literal의
기존 own data slot 쓰기만 완전한 사용 감사 안에서 무관한 mutation으로 분리할 수 있다. 배열 타입·spread 배열·
임의 factory·`map().sort().map()`은 이 증명이 아니다.

확장 carrier 증명은 exact literal 의존성 bag으로 직접·무조건 실행하는 최상위 `const` 생성 한 곳을
인정한다. 기존 프로젝트 정책으로 닫힌 정적 import/export 별칭을 포함해 class와 instance의 모든
런타임 사용을 감사한다. 두 번째 생성·생성자 값 별칭·factory·subclass·탈출·런타임 namespace/enum
병합·CJS·미해석 참조는 확장 격리 자격을 얻지 않는다. 일반 반복 생성의 기존 가능한 target은 유지한다.

의존성은 같은 모듈에서 controller보다 먼저 생성해야 한다. import한 의존성의 초기화, 필요한 binding
이전의 초기화 시점 호출, 관련 런타임 import 순환은 증명하지 않는다. 의존성 생성자는 없거나
매개변수 없는 빈 본문이어야 하고, 초기화한 필드는 primitive literal 또는 인증된 primitive helper
결과여야 한다. 미사용 메서드도 모두 동기이며 본문이 비었거나 감사한 primitive 결과를 반환해야 한다.
필수 identifier 매개변수는 실제 호출마다 완전한 출처 증명을 요구한다. public 메서드도 같은 런타임 검사를 거친다. 예를 들면 다음과 같다.

```ts
class Port { send() { return 1; } }
class Controller {
  tick: () => Date;
  constructor(private readonly inputs: { port: Port; tick?: () => Date }) {
    this.tick = inputs.tick ?? (() => new Date());
  }
  run() { this.tick(); return this.inputs.port.send(); }
}
const live = new Port();
const controller = new Controller({ port: live, tick: undefined });
controller.run();
```

이 문법 안에서 `Controller.run → Port.send`는 `bound` 근거를 얻는다. class 평가·생성·매개변수 속성
저장·projection·지연 Date 생성·호출은 각각 감사한 효과 모델을 요구한다. 열거된 효과에 맞는 모델이
없으면 새 증명을 막으며, 완성된 목록만으로 순수하다고 판단하지 않는다. 기존 canonical private
own-slot 쓰기는 별도 검사를 유지한다. 일반적인 부수효과가 있는 의존 메서드·미지원 helper·callback·
factory는 이 증명 밖에 남긴다. 증명 구축과 캐시 재생은 member·endpoint 순회를 포함해 기존
20,000단계·깊이 256·식 frame 400의 상한을 함께 적용한다.

이름 있는 동기 함수 선언은 필수 identifier 매개변수·primitive literal·앞서 초기화된 불변 primitive
지역 변수·인증된 다른 helper 호출로 수신자 없는 primitive 결과를 만들 수 있다. 초기화 식과 캡처한
binding마다 primitive 출처와 inert한 평가를 모두 증명해야 한다. 필드 생성과 정적 import/reexport
호출을 포함해 실제 사용마다 캡처 초기화가 먼저여야 하며, 함수 선언 위치만으로는 부족하다.
닫힌 default import와 public 의존 메서드에도 같은 검사를 적용한다. helper 쓰기·탈출·별칭 또는
런타임 순환·산술·강제 변환·미인증 속성 접근·closure·`this`·`arguments`·스케줄링·default/rest/구조 분해
매개변수·모르는 인자나 보호된 객체 인자는 미해석으로 남긴다. 완료된 helper summary만 proof DAG를
통해 정확한 효과 위치를 인증하며, 문법상 후보 표시는 권한을 주지 않는다. 탈출하는 컨테이너와 일반
컨테이너 factory는 미증명으로 남긴다.

carrier와 의존 메서드는 실제 모든 호출의 인자 수가 정확하고 primitive 인자의 출처가 증명될 때 필수
identifier 매개변수를 받을 수 있다. 인자 평가는 왼쪽부터 감사하며, 완료된 helper·의존 summary를
그 호출에서 구체화한다. interface나 type-literal 주석은 수신자 권한이 아니므로 실제 singleton 생성·
정확한 bag·안정한 endpoint를 확인해야 한다. 캡처는 각 실제 메서드 진입 시점에 검사한다. 지원하는
exported 무매개변수 arrow는 명시적인 ESM 모듈 초기화 완료와 모든 로컬·imported 호출을 검사하며,
기존 동기 inline wrapper는 바깥 호출을 진입으로 사용한다. body 캡처가 없어도 binding 초기화 순서를
검사한다. 조기 초기화·순환·재진입·스케줄링 또는 탈출한 callback은 미증명으로 남긴다. 모르는 인자나
보호 객체·이를 담은 wrapper·callback·spread·누락 또는 초과 인자·매개변수 쓰기·미증명 진입은 새 증명을
막는다. 의존 생성자는 기존의 없음 또는 빈 본문·무매개변수 문법을 유지한다.

인증된 helper·carrier 메서드·의존 메서드에서는 직접 만든 primitive 객체·배열 리터럴을 외부로
탈출하지 않는 임시 값으로 사용할 수 있다. 불변 별칭은 기존 canonical own-data 슬롯을 읽거나
대입하고 그 슬롯의 인증된 primitive 값을 반환할 수 있다. 초기화 식과 대입 값마다 출처와 inert한
평가를 증명하며, 모든 별칭·runtime 참조·실제 진입을 감사한다. 배열의 hole·spread·길이 변경·새
index 생성·mutator 메서드는 허용하지 않는다. 객체는 중복 없는 정적 own-data 키가 필요하며,
accessor·동적/중복 키·prototype 관련 연산·컨테이너 탈출은 미증명으로 남긴다. 타입과 `as const`는
런타임 소유권이나 descriptor 근거가 아니다.

같은 완료된 confinement 인증서가 쓰기 수신자, 배열 별칭·참조, 마지막 mutation record 각각을
검증해야 한다. 위치 whitelist나 다른 root의 인증서로 이 권한을 얻을 수 없다. 분석기에 등록된
primitive-effects producer만 발급하며, 범용 DAG의 완료 결과나 공개된 가변 witness 객체는 권한이
아니다. 캐시 값을 공개하기 전에 필요한 proof·슬롯·쓰기·별칭·참조를 비공개 snapshot으로 보관한다.
불투명한 효과·알려진
반사 대상·intrinsic 변경·불안정한 borrowed endpoint·모델과 맞지 않는 효과는 확장 격리를 계속 막는다.
일반 factory·callback·재진입·스케줄링·비동기 서비스·일반 효과가 있는 메서드는 이 문법 밖에 남긴다.

일반 선언 메서드의 target identity는 carrier 필드·bag 격리와 따로 검사한다. 진입·인자가 inert한 동일 클래스의
직접 메서드 호출은 반환하거나 불변 지역 변수에 저장할 때 target을 유지할 수 있다.
`const result = await this.method(value); return result`도 메서드 조회가 suspension보다 먼저 일어난다.
수신자 생성도 교체 객체 반환·instance 탈출 없이 별도 진입·저장 감사를 통과해야 한다.
호출 뒤의 결과 처리는 이후의 보호된 사용을 인증하지 않는다. 조회 전에 모르는 callback·의존성 호출·
이전 suspension이 있으면 계속 미해석이며, Date 타입 필드 자체는 부수효과가 없다는 증명이 아니다.
carrier 상속 클래스는 실제 subclass 생성자 증명이 필요해 이번 릴리스에서 보수적으로 남긴다.
일반 wrapper·factory에 격리 자격을 주지 않으며, 정확한 비공개 단일 속성 holder를 감사한 직접 호출로만
소비하는 경우에만 기존 일반 수신자 경로를 유지한다.
수신자 증명은 여전히 정확한 생성자 bag 리터럴과 class 값의 전체 사용 감사를 요구하므로, bag 변수나
추가 `instanceof` 사용은 미해석으로 남긴다. 완료된 carrier 증명이 인정한 memo 투영·wrapper callback의
메서드 target은 유지한다. 일반 메서드 복구는 현재 메서드의 조회 뒤를 포함해 클래스 전체의 보호된
`this` 소비를 감사한다. 뒤의 탈출도 다음 호출의 target을 바꿀 수 있기 때문이다. 보호된 `this`를 받지 않는
호출 뒤 결과 처리는 계속 지원한다.

private 최상위 `const registry = new Map()`은 실제 TypeScript default library의 생성자/API 선언과 mutation 범위를
확인한 경우 `get`으로 프로젝트 factory 값을 전달한다. 직접 `get/set/has/delete/clear/keys`와 readonly `size`만
허용하고 `set` 결과는 버려야 한다. 별칭·export·인자 전달·반사·computed/detached/optional 호출·chaining·`forEach`·
`values`·`entries`는 opaque다. 모르는 키는 모든 등록 값을 포함하며, 정확한 primitive literal·immutable const 별칭·
조건식 합집합만 키 일치를 좁힌다. Map은 primitive 종류를 구분하고 `-0`과 `0`을 같게 본다. symbol/object/enum/call
유래 키는 추측하지 않는다. delete/clear 후에도 문맥 비민감 분석의 가능한 값은 보존하고 iterator 결과는 opaque다.

mutation 범위는 분석한 파일 어디에도 다음이 없을 때만 깨끗하다: `Object`·`Reflect` mutator나 그 별칭,
`eval`·`Function`·`Proxy`, 수신자가 `Object`·`Reflect`일 수 있는 계산 키 읽기(`any`·`unknown`·`Record<string, unknown>` 같은
index signature 타입·`JSON.parse(…)[k]`·풀리지 않은 import를 거친 읽기), 객체 literal로 증명되지 않은 수신자의 속성 쓰기
(예: `this.n = this.n + 1`), `with` 문, 값 바인딩이 있는 `vm`·`node:vm` import(타입 전용 import는 제외),
`data:`·`http(s):`·`blob:` 모듈 지정자, handler가 문자열일 수 있는(`string`·`any`·`unknown`) `setTimeout`·`setInterval` 호출
(`g["setTimeout"]` 같은 문자열 키 포함), 호출 밖에서 값으로 쓴 `setTimeout`·`setInterval`(`const later = setTimeout`,
`run(setTimeout)`). 프로젝트 소스가 구현한 같은 이름의 메서드는 timer가 아니다. 하나만 있어도 프로그램 전체의 증명이 닫히므로 실제로는 작은 프로그램에만 적용되고
큰 프로그램은 `candidate` 간선을 유지한다. 프로젝트 밖 모듈의 부수효과 import는 내장 객체를 바꾸지 않는다고 가정한다.

호출 가능 값도 같은 흐름 엔진을 쓴다. 함수 선언·함수 값 초기화와 관찰한 대입, 닫힌 callback 매개변수와 익명 인라인
callback의 직접 호출, 함수·getter 반환값, 생성자 대입·기본값, 안전하게 읽은 객체·클래스 메서드를 따라간다. 인라인
callback은 직접 호출 인자이면서 본문이 하나인 닫힌 프로젝트 함수 선언에서만 연결한다. 이름 있는 함수 식,
callback 매개변수 대입·탈출, 전개, 열린·프로젝트 밖 팩터리, 모르는 호출 인자는 미해석으로 둔다. 함수 객체 속성,
데코레이터·증명할 수 없는 몽키 패치 메서드, 반사적 쓰기, 열린 export·진입점, 모르는 값도 미해석으로 둔다. callable
증명에 실패하면 원래 `parameter`·`indirect`·`computed` 이유를 유지하고 candidate 간선을 만들지 않는다. 이 범위 안에서
닫힌 wrapper가 `make()` 같은 callable 매개변수를 부를 때도 그 흐름이 프로젝트 함수 본문으로 전부 증명되면 따른다.
알려진 값과 모르는 값의 혼합, 모르는 값으로 재대입, 열린 wrapper, 외부 maker 값은 계속 미해석이다.

설치된 Next.js **16.2.7**의 `unstable_cache`에는 SDK별 callback 실행 위임 모델 하나를 적용한다.
import가 프로젝트 밖 SDK 선언으로 해석되는 named import(이름 별칭 포함) 또는 직접 namespace 멤버여야 하고,
직접 factory 호출이나 최대 16단계 immutable `const` wrapper 별칭만 따른다. 인라인 함수·안정한 프로젝트 함수 선언/import·immutable 식별자 별칭의
callable 흐름이 전부 해석되면 wrapper 호출에서 callback으로 `bound` 간선을 낸다. 캐시 hit는 callback 실행을 건너뛸 수 있으므로 이 간선은
가능한 실행 경로를 뜻한다. 캐시 읽기는 JSON을 역직렬화하므로 반환 값은 계속 opaque이고, wrapper의 호출 인자를
callback 매개변수 흐름으로 전달하지 않는다. 다른 SDK 버전, 프로젝트 shadow·augmentation, mutable/속성 별칭,
주입된 callback 매개변수, optional/spread 호출, 열린 프로그램·opaque import·namespace 값 탈출·관찰된 SDK 쓰기는 미해석으로 둔다.
SDK 실행이나 네트워크 요청은 하지 않는다.

</details>

<details>
<summary><code>bound</code>의 보장·전제·예산과 <code>unresolvedCalls</code></summary>

`bound`가 보장하는 것과 보장하지 않는 것:

- **보장**(아래 전제 아래): 호출 위치에서 실행될 수 있는 구현이 빠지지 않고, 이은 구현은 모두 프로젝트 어딘가에서
  수신자로 흘러드는 것이 관찰됐다.
- **보장하지 않음**: 이은 구현이 모든 경로·모든 호출자에서 실행된다는 것. 흐름이 문맥에 민감하지 않아, 두 조립
  지점에서 두 저장소로 조립된 공유 핸들러는 두 저장소 모두에 bound된다(`fixtures/graph/di-dispatch`:
  `ItemHandler.get` → `SqlItemStore.findItem`·`MemoryItemStore.findItem`). 쓰이지 않는 조립 지점도 센다.
- **전제: 스캔한 프로젝트가 프로그램 전체다.** 스캔 밖 코드가 값을 넣을 수 있는 자리는 흐름을 모름으로 보고
  `bound`를 내지 않는다: 진입점(과 진입점 export가 별칭·참조하는 함수)의 매개변수, 진입점 파일의 내보내기, 동적
  `import()`/`require()`로 불리거나 네임스페이스가 값으로 쓰인 모듈의 내보내기, 메서드·객체 리터럴 멤버·콜백의
  매개변수(호출자를 다 셀 수 없다), 호출 대상 밖에서 참조된 함수·클래스(값으로 넘김, `.call`/`.bind`, JSX, 태그
  템플릿), 데코레이터가 붙은 클래스(DI 컨테이너가 만든다)와 데코레이터가 붙은 메서드·필드·접근자, `new this()`를 쓰는
  클래스, `new`·`extends`·static 접근 밖에서 값으로 쓰인 클래스(mixin이 하위 클래스를 만들 수 있다)의 `this`, 이름이 같은
  멤버가 호출 대상 밖에서 읽히는(`h.run.bind(x)`, `const { run } = h`, `({ run } = h)`) 메서드의 `this`(쓰기와 같은 규칙으로
  그 읽기의 수신자 흐름이 클래스·하위 클래스를 담지 않음을 증명하지 못하면), 불러온 모듈에서
  재내보내기 배럴(`export *`·`export { x } from`·`export * as ns`)로 닿는 내보내기, `declare`한 값.
  루트 `package.json`이 `main`·`module`·`exports`·`bin`·`types`·`typings`·`browser`를 선언했거나(`"private": true`와 함께여도
  연다: 선언한 진입점은 `bin`처럼 스캔 밖에서 불러올 수 있다), 그 필드 없이 게시할 수 있거나(문자열 `name`이 있고
  `"private": true`가 아님: `exports`가 없으면 소비자가 `lib/src/main.js`처럼 아무 파일이나 경로로 가져다 쓰고, `main`이 없으면
  패키지 이름 자체가 기본 index 파일로 해석된다. express 4와 `@nestjs/core` 10이 이렇게 게시된다), `package.json`을 1 MiB 안에서
  JSON 객체로 읽지 못하거나, 스캔이 불완전하면(건너뛴·너무 큰·읽지 못한·symlink·금지 문자 이름 파일, 구문 오류) 모든 내보낸
  함수·클래스와 비공개가 아닌 속성도 열린 자리로 보고, 문서가 `bound-dispatch:`로 알린다. 그 필드가 없고 `"private": true`이거나
  문자열 `name`이 없는 루트 `package.json`, 또는 루트 `package.json`이 없으면 닫힌 프로그램이다. private는 boolean `true`만 본다:
  npm은 truthy `private`를 모두 게시하지 않지만 Yarn 4는 boolean만 읽어 `"private": "true"`를 게시하므로, 다른 값은 열린 쪽에 둔다.
  루트 아래 파일은 가장 가까운 `package.json`을 본다(`{"type":"module"}`처럼 `name`·`private`·진입점 필드가 없는 manifest는
  module 형식만 정하므로 그 위의 manifest가 정한다). 그 필드를 선언하고 `"private": true`가 아니거나 manifest를 읽지 못한
  workspace 패키지는 자기 파일의 내보낸 함수·클래스를 열고, 보수적으로 프로그램 전체의 비공개가 아닌 속성을 연다
  (`bound-dispatch: nested package.json file(s) declare public entry points …`). 그 필드 없이 게시할 수 있는 workspace 패키지도
  똑같이 연다(`bound-dispatch: nested package.json file(s) have a string name without "private": true and no entry fields …`).
  `"private": true`인 workspace 패키지는 그 필드가 있든 없든 게시할 수 없어 소비자가 스캔한 workspace 안에 있다. 호출자가 모두 프로젝트 안인 내보낸 함수는 닫혀 있고,
  프로젝트 안 호출자가 없는 내보낸 함수는 관찰된 흐름이 없어 bound하지 않는다. 닫힌 쪽으로 실패한다: 색인된 호출
  위치가 없는 함수·생성자는 모름이다(기본 매개변수 값만으로 흐름 전체라고 보지 않는다). 단 엄격한 문법 재검사로 참조가
  전혀 없음을 증명하면 — 분석한 파일 전체에서 이름이나 별칭 지역 이름과 텍스트가 같은 식별자·`#이름`·문자열 리터럴 토큰이
  그 심볼 자신의 선언 이름뿐이면 — "호출 없음"으로 본다. 구조 분해 속성 이름·속성 접근 이름·`export default`·타입 자리·
  이름이 같은 다른 심볼 등 그 밖의 등장은 모두 증명 실패다. 참조 색인은 값 자리의 모든
  식별자, 모든 속성 접근 이름(파일 안 `namespace App`의 `new App.Repo(…)`, `globalThis.f` 포함), 모든 문자열 리터럴
  원소 접근(`App["load"](…)`)을 checker로 푼다. 식별자·속성 사슬(`App.Repo`, `helpers.sub`)·리터럴 원소 접근으로 닿은
  모듈·값 네임스페이스가 값으로 쓰이거나(인자, `const { run } = App.Repo` 같은 구조 분해 초기값, 전개) 계산된 키로
  읽히면(`App.Repo[key]`) 멤버 전부를 연다. 프레임워크 파일(App Router `route`·특수 파일, `pages/` 아래 전부, `proxy`·`middleware`·
  `instrumentation` — `export * from`만 있어도)의 내보내기와 그것이 재내보내는 선언 전부, 그리고 ES 모듈이 아닌 파일
  (스크립트·CommonJS)의 최상위 선언도 열린 자리다. 여러 번 선언한 변수(`var x = a; var x = b;`)는 모든 초기값을 합친다.
- **모델링하지 않음**(문서화한 공백): 색인하지 못한 prototype API, `eval`, 라이브러리 코드로 나갔다 돌아오는 값, 라이브러리 코드가 바꾸는 속성. 의존성이 설치되지
  않으면 그 타입은 오류 타입이라 `any`로 센다. 그 API를 거친 값은 모름이라, 그런 값 위의 같은 이름 쓰기·메서드
  읽기가 관계없는 클래스의 bound를 막을 수 있다(bound가 줄 뿐 틀리지 않는다). 지정자가 문자열이 아닌 동적 `import()`/`require()`와 파일 패턴
  로더(`import.meta.glob`·`require.context`)는 모든 내보내기를 연다. `Object.assign`·`Object.defineProperty(ies)`·`Reflect.set`·`Reflect.defineProperty`·
  `Reflect.deleteProperty`의 대상은 보수적으로 다룬다(그 속성·멤버는 모름, 정적으로 해석한 멤버 호출도 포함).
  위의 좁은 반환 리터럴·생성자 carrier identity 증명은 모르는 대상에만 적용하는 예외이며, 알려진 반사 대상은 여전히 리터럴을 막는다.
  계산된 키 쓰기·삭제(`obj[key] = v`, `delete obj[key]`)도 그 수신자의 속성을 모름으로 연다. 값을 모르는 반사 대상은
  정적 타입을 보존하며, 닫혀 있고 밖으로 새지 않은 nominal 클래스 계보에서 그 클래스와 모든 프로젝트 하위 클래스가
  대상 타입과 겹칠 수 없을 때만 제외한다. 구조적으로 서로 대입할 수 없는 타입도 교차 객체로 겹칠 수 있으므로 계속 모름이다.
  `any`·`unknown`·generic/instantiable 대상 타입에는 이 제외 규칙을 쓰지 않는다. 메서드를 바꾸는 같은 이름 속성 쓰기(몽키 패치)가 있으면 그 메서드는
  bound하지 않는다.
- **테스트 소스는 별개 프로그램이다.** 테스트 소스는 `routes`와 같은 규칙이다: `*.test.*`·`*.spec.*`·`__tests__/`·
  `__mocks__/`이고, Node 백엔드 프레임워크를 감지하면(서버 라우트 발견과 같은 감지) `test/`·`tests/`·`e2e/` 아래 파일과
  `*.e2e-spec.*`·`*.e2e.*`도 테스트다. 다만 Next.js 라우터 디렉터리(`app`·`pages` 또는 `src/app`·`src/pages`) 안은
  폴더 이름이 URL 세그먼트라 이 추가 규칙을 쓰지 않는다(`app/api/test/route.ts`는 운영 소스). 테스트 소스가 아닌
  파일의 호출은 테스트 소스를 뺀 프로그램으로 흐름·후보를 구한다. 그래서 테스트가 주입한 목(mock)이 운영 간선을
  막지도 않고 테스트 구현을 운영 간선에 더하지도 않는다. 테스트 소스 안의 호출은 프로젝트 전체로 구한다. 테스트가
  아닌 파일이 테스트 소스를 import하면 모든 호출을 전체로 구한다.
- 독립적인 실행 효과 목록은 전체·운영 분석의 기대 소스와 파일 색인, 소스 revision, runtime 모듈 간선,
  실행 연산을 대조한다. 열거·참조 및 별칭 폐쇄·초기화 범위·ambient 안전성은 별도 판정이며, 열거가
  완료되어도 모르는 효과가 남을 수 있다. 참조·별칭 폐쇄는 실행 위치의 근거를 대조한다.
  불완전한 범위는 새 효과 인증을 막고 기존 디스패치는 각자의
  검증을 유지한다. 목록 구축은 방문 노드 1,000,000개·보존 기록 1,000,000개·파일당 추가 노드 100,000개로
  제한한다. 반복 수집은 상한을 공유하며 각 순회의 작업과 참조·별칭·토큰 근거의 보존을 합산한다.
  초기화 범위는 정적 간선과 인식된 로더 출처의 모듈 로드 범위이며 실행 순서는 별도 증명이 필요하다.
  일반 반사·임의 팩터리는 호출·속성 효과를 모름으로 남기므로 이 판정으로 실제 모듈 로드나 ambient 안전성을
  인증하지 않는다. runtime CJS import-equals의
  로더 평가는 모름으로 남는다. 실제 플랫폼 로더의 동적 접근과 플랫폼 루트의 외부 전달은 모듈 로드의
  불투명한 근거로 남긴다. 잘못된 색인 part로 범위를 인증하지 않는다.
  구축 상한 초과는 `effect-inventory: incomplete(build-cap)`으로 알리며 흐름 질의 예산을
  소비하거나 부분 목록을 안전하다고 인증하지 않는다. 그 밖의 누락·불일치는
  `effect-inventory: incomplete(coverage)`로 알린다. 이 effect-inventory 한계는 전체 관점의 열거 범위를 보고한다.
  후속 효과 인증은 선택한 관점의 참조 폐쇄와 모듈 로드 범위를 직접 검사해야 한다. 열거 완료만으로 두 판정이나 초기화
  순서를 인증하지 않는다.
- carrier 증명 결과는 성공·의미적 거부·불완전한 범위·순환·자원 초과를 구분한다. 인증서는
  Program/checker, 선택한 소스 관점, manifest, 정책, 증명 버전, allocation 정체성과 의존 권한에 묶인다.
  의존 증명을 실행하기 전에 모드·권한을 검사하며 확장 증명이 실패해도 legacy 증명을 다시 시도하지 않는다.
  완료한 AST 증명은 거부된 의존성까지 같은 순서와 비용으로 재생하고 현재 진입 조건과 공유 간선의
  깊이·식 frame 상한을 다시 검사한다. legacy 디스패치·identity 결과로 새 ambient·primitive 효과·confinement
  권한을 부여하지 않는다.
  정책 판정은 step·깊이·식 frame을 검사한 뒤 cold 생성과 warm 재생의 같은 위치에서 읽는다.
  질의마다 정책·대상별 첫 판정값을 snapshot으로 유지하며 새 질의는 현재 정책을 다시 읽는다.
  guard 실패는 불완전한 결과이며 완료 방문으로 남기거나 같은 질의의 재시도로 인증서를 승인하지 않는다.
- 흐름 질의마다 고정 예산이 있다(20,000단계, 중첩 자리 256개, 중첩 식 400개). 넘으면 모름이고
  그 수를 `dispatch-budget:`으로 알린다. 이름으로 찾는 속성 쓰기·멤버 읽기·수신자 흐름은 질의 사이에 메모해, 흔한 멤버
  이름이 예산을 태우지 않는다(같은 이름 쓰기·떼어 낸 읽기가 1,500개인 합성 모듈 1,500개에서 21.7초 → 2.5초).
  예상 밖 내부 `RangeError`는 실패로 전파하며 캐시한 거부나 모르는 흐름 결과로 바꾸지 않는다.

`unresolvedCalls`는 노드·모드마다, 노드 자신의 호출 위치(호출·`new`·태그 템플릿·데코레이터·JSX) 중 그 모드에서
간선이 없거나 대상의 일부만 이은 수다: `direct`는 그런 위치 전부, `bound`는 `bound` 간선으로 이은 대기
호출을 빼고, `candidates`는 `candidate` 간선으로 이은 것도 뺀다. 의존성으로 가는 호출은 외부이지 미해석이 아니다.
매개변수로 받은 콜백 실행은 호출자 쪽 `callback` 간선이 도달을 덮더라도 센다.

</details>

### 진입점

| `entries` | 근거 |
|---|---|
| `route-handler` | 프로젝트 `tsograph routes` route-decl 사실의 `symbol.usr`(테스트 소스 제외) |
| `scheduled` | 템플릿이 `vercel.json` `crons[].path`와 맞는 GET/ANY route 핸들러(Vercel은 cron을 GET으로 부른다) |
| `server-action` | `'use server'` 모듈의 내보내기, 본문이 `'use server'`로 시작하는 함수 |
| `page` | App Router 특수 파일(`page`·`layout`·`template`·`default`·`error`·`not-found`·`loading` …)의 기본 내보내기와 `generateMetadata`·`generateStaticParams` 등, Pages Router 페이지(기본 내보내기, `getServerSideProps`·`getStaticProps` 등) |
| `metadata-route` | `sitemap`·`robots`·`manifest`·아이콘·Open Graph 이미지 파일의 기본 내보내기 |
| `middleware` | `proxy.<ext>`·`middleware.<ext>`의 `proxy`·`middleware`·기본 내보내기 |
| `instrumentation` | `instrumentation.<ext>`의 `register`·`onRequestError` |

<details>
<summary>비 HTTP 진입점, 표시하지 않는 종류, <code>--entry-points</code></summary>

isthmus http 조인으로 닿는 것은 `route-handler`뿐이다. `reach`·`impact` 문서는 root·도달 심볼 중 그 밖의
진입점을 `non-http-entries:`로 세어, isthmus `trace`가 route 누락 대신 `non-http-entry` gap으로 보고할 수
있게 한다.

이 표 밖의 진입점 종류는 표시하지 않으므로 isthmus 조인의 root도 아니고 `non-http-entries:`에도 세지 않는다:
`package.json`의 `bin`·`main`·`exports` 대상, serverless handler(AWS Lambda `handler`, Cloudflare Workers
`fetch`·`scheduled`·`queue`), queue·event 소비자(NestJS `@Cron`·`@MessagePattern`·`@EventPattern`, BullMQ processor),
GraphQL resolver, CLI 스크립트와 테스트 러너. 그 호출자는 그래프 간선으로 남지만, 그 영향은 비HTTP 진입점 gap으로 보고되지 않는다.

`reach`·`impact --entry-points`는 root·도달 심볼에 관찰한 `symbol.entries`를 추가하고, 표시된 root의 위치도 싣는다.
isthmus-cli 0.12.0 이상은 relation·심볼·파일 선택에서 비HTTP 진입점을 API 영향과 함께 보고한다. page 표식에는
layout·특수 파일도 들어 전부 RSC라는 뜻이 아니다. 기본 옵션은 꺼져 있어 출력 호환을 유지한다. 발행된
isthmus-cli 0.11.0은 `symbol.entries`를 거부하므로 소비자를 먼저 업그레이드한다.

</details>

### language-traversal 출력

`reach`와 `impact`는 isthmus `language-traversal` v1 문서 하나를 쓴다. `--format agent`는 같은 문서를 텍스트로 낸다.

<details>
<summary>문서의 필드</summary>

- `dispatch`: 쓴 모드(`--dispatch`, 기본 `bound`). `direct`는 `direct` 간선만(디스패치 이전 동작), `bound`는
  `direct`·`bound`, `candidates`는 모든 간선을 따른다. 계약상 `dispatch`를 싣는 것은 모든 도달 심볼에
  `evidence`를 싣고, 잇지 못한 호출이 하나 이상인 모든 root·도달 심볼에 `unresolvedCalls`를 싣는다는 선언이다.
- `roots[]`: 입력 순서의 `{ id, symbol: { usr, qualifiedName }, unresolvedCalls? }`.
- `reached[]`: `{ symbol: { usr, qualifiedName, kind, location }, via, depth, roots, relationships, evidence,
  unresolvedCalls? }`, (`depth`, `usr`) 순. `depth`는 가장 가까운 root까지의 거리, `via`는 가장 가까운 root에서의 최단 경로의
  직전 심볼(같으면 작은 root 인덱스, 그다음 작은 선행 id, 깊이 1이면 root id), `roots`는 그 심볼에 닿는 모든 root 인덱스, `relationships`는 `via`와 심볼 사이 간선 종류다(모드가 허용하는 근거
  등급의 간선을 합친다). `depth`·`via`·`roots`·`relationships`는 모드가 허용하는 전체 그래프 기준이다.
- `evidence`는 **root별 하한**이다: 깊이 상한 안에서 심볼에 닿는 root 각각(64개 상한으로 목록에서 빠진 root 포함,
  심볼 자신 제외)에 대해, 그 등급의 간선만으로 깊이 상한 안에서 그 root에서 닿는 가장 강한 등급을 구하고, 그중
  가장 약한 것이다. 그래서 `"direct"`는 그 심볼에 닿는 모든 root가 `direct` 간선만으로 닿는다는 뜻이다. 등급별
  최단 경로는 `via` 사슬과 다를 수 있다. 깊이 예산 안에서 `direct`가 아닌 간선의 출발점에 닿지 못하는 root는
  모든 등급에서 똑같이 닿으므로, 나머지 root만 root당 비트 하나로 정확히 비교한다.
- `unresolvedCalls`(1~1,000,000, 0이면 생략)는 [위](#인터페이스-디스패치boundcandidate-간선)의 노드별 모드 계수다.
  다른 root에서 닿은 root는 `roots[]`와 `reached[]`에 같은 값을 싣는다. 1,000,000을 넘으면 1,000,000으로 싣고 문서에
  `unresolved-calls-capped:`를 더한다. 그래프 스냅샷은 정확한 수를 싣는다.
- 정확한 등급 비교는 심볼·등급마다 비교 대상 root당 비트 하나가 든다. 이것이 64 MiB를 넘으면 `evidence`는 root에서 닿는
  출발점을 가진 `direct`가 아닌 간선 중 심볼의 위쪽에 있는 것의 가장 약한 등급으로 근사한다(없으면 `direct`). root별
  하한보다 약하게 적을 수는 있어도 부풀리지 않으며, 문서에 `evidence-approximated:`를 더한다.
- **다른** root에서 닿는 root도 `reached`에 싣는다(핸들러 A가 부르는 도우미 H도 root면 H는
  `roots: [A의 인덱스]`). 그 `roots`에는 자기 인덱스를 넣지 않고, `depth`·`via`도 그 다른 root들 기준이다
  (`via`는 다른 root id일 수 있다). 자기 자신에게서만(순환으로) 닿는 root는 싣지 않는다. 경로는 다른 root를
  지날 수 있고, 그 너머 심볼은 두 root 인덱스를 모두 싣는다.
- 예산: `--max-depth` 1–128(기본 128), `--max-reached` 최대 100,000(기본 100,000). 예산이 순회를 자르면
  `truncated: true`와 `truncationReasons`(`depth`·`max-reached`)를 싣는다. 한 심볼의 root 인덱스가 64개를
  넘으면 작은 64개만 싣고 `rootsTruncated: true`를 단다.
- 순회는 root마다 따로 도는 탐색이 아니라 모든 root를 한 번에 출발시키는 단계 동기 단일 패스다. 더 작은 root
  인덱스를 이미 65개 가진 심볼에서는 더 큰 root가 전파를 멈춘다 — 싣는 `roots`·`depth`·`via`를 더는 바꾸지
  못하기 때문이다. 이 규칙은 작은 인덱스 root가 먼저 닿는 심볼에서만 root 기록을 65개 남짓으로 묶는다. 큰 인덱스
  root가 먼저 닿는 심볼은 작은 인덱스 65개가 차기 전에 들어온 root를 모두 들므로, 심볼당 작업은 root 수에 따라
  늘 수 있다. root별 알고리즘과의 동등성은 무작위 테스트로
  확인한다. root 인덱스가 넘치면(`rootsTruncated: true`) `depth` 이유는 깊이 상한 때문에 심볼이 빠졌을 때
  싣고, 한 root의 출처만 잘린 경우에는 싣지 않는다. `max-reached`로도 잘린 문서에서는 버린 심볼의 root
  초과도 `rootsTruncated`로 알린다.
- `graphRevision`은 노드 id·종류·진입점·모드별 미해석 호출 수와 간선(근거 포함)의 `sha256:` 해시다(위치 제외).
  같은 그래프의 `graph`·`reach`·`impact`는 `--dispatch` 모드와 관계없이 같은 값을 싣는다. `revision`은 `.git`에서 읽은 프로젝트 루트의 git `HEAD` 커밋이다
  (작업 트리 변경은 반영하지 않는다). 분석 대상 저장소는 믿지 않는다. git 메타데이터는 1 MiB 안의 symlink가 아닌 일반 파일일 때만
  읽는다(`.git`·ref·`packed-refs`·중간 `refs/…` 디렉터리가 symlink거나 FIFO·장치면 `revision`을 싣지 않는다. 옛 symlink `HEAD`는
  따라가지 않고 링크 글자를 ref 이름으로만 읽는다). symbolic ref는 정상 `refs/…` 이름이어야 하고(`..`·`.`·빈 세그먼트·역슬래시·제어 문자
  거부), 프로젝트 밖 `gitdir:`는 그 디렉터리가 이 프로젝트를 되가리킬 때만(worktree의 `gitdir` 파일, submodule의 `core.worktree`),
  `commondir`는 `<common>/worktrees/<name>` 구조의 `<common>`일 때만 쓴다. `--separate-git-dir`로 만든 저장소는 되가리킴이 없어
  `revision`을 싣지 않는다.
- `limitations`는 모드의 그래프 limitation과 이 문서 범위의 `non-http-entries:`다. `unresolved-calls:`·
  `partial-dispatch:` 계수는 모드가 이은 인터페이스 호출을 빼고, `bound-dispatch:`·`candidate-dispatch:`는 모드의
  디스패치 간선이 이은 호출 수를 알린다. 스냅샷은 `unresolved-calls:`를 `direct` 기준으로 세고 두 디스패치 줄을
  모두 싣는다.
- `--generated-at`은 `generatedAt`을 고정해 바이트 단위로 같은 출력을 만든다.

</details>

<details>
<summary>예시: 라우트에서의 reach, 인터페이스 디스패치</summary>

예시(합성 `fixtures/graph/next-prisma`, 줄임):

```sh
tsograph reach --project fixtures/graph/next-prisma --generated-at 2026-09-27T00:00:00.000Z 'src/app/api/jobs/route.ts#POST'
```

```json
{
  "direction": "dependencies",
  "format": "language-traversal",
  "generatedAt": "2026-09-27T00:00:00.000Z",
  "dispatch": "bound",
  "graphRevision": "sha256:8af7fab5…",
  "limitations": ["unresolved-calls: 6 call(s) could not be linked to a project declaration and were not guessed (parameter: 1, interface: 1, untyped: 1, computed: 1, indirect: 1, unresolved-import: 1)", "…"],
  "platform": "js",
  "project": "/work/example",
  "reached": [
    { "depth": 1, "evidence": "direct", "relationships": ["call"], "roots": [0],
      "symbol": { "kind": "function", "location": { "column": 17, "line": 3, "path": "src/lib/hof.ts" },
                  "qualifiedName": "src/lib/hof.ts#withAuth", "usr": "src/lib/hof.ts#withAuth" },
      "unresolvedCalls": 1, "via": "src/app/api/jobs/route.ts#POST" },
    { "depth": 1, "evidence": "direct", "relationships": ["call"], "roots": [0],
      "symbol": { "kind": "function", "location": { "column": 23, "line": 8, "path": "src/lib/jobs.ts" },
                  "qualifiedName": "src/lib/jobs.ts#createJob", "usr": "src/lib/jobs.ts#createJob" },
      "via": "src/app/api/jobs/route.ts#POST" },
    { "depth": 2, "evidence": "direct", "relationships": ["call"], "roots": [0],
      "symbol": { "kind": "function", "location": { "column": 23, "line": 3, "path": "src/lib/audit.ts" },
                  "qualifiedName": "src/lib/audit.ts#audit", "usr": "src/lib/audit.ts#audit" },
      "via": "src/lib/jobs.ts#createJob" }
  ],
  "roots": [{ "id": "src/app/api/jobs/route.ts#POST",
              "symbol": { "qualifiedName": "src/app/api/jobs/route.ts#POST", "usr": "src/app/api/jobs/route.ts#POST" } }],
  "tool": { "name": "tsograph", "version": "0.1.0" },
  "truncated": false,
  "version": 1
}
```

`tsograph schema`의 relation-use 사실(`symbol.usr` ∈ 도달 집합 ∪ {핸들러})과 이으면 `POST /api/jobs`는
`jobs`와 `AuditLog`에 닿는다. 같은 문서가 isthmus의 `language-traversal` 파서와 `isthmus trace`(`forward` 분석의
route 선택, `reverse` 분석의 심볼 선택)를 통과하고, `dispatch`·`evidence`·`unresolvedCalls`를 실은 문서도 통과한다.
isthmus-cli 0.10.0 이상이 읽는다.

디스패치 예시(합성 `fixtures/graph/di-dispatch`, 줄임): `GET /api/items`는 `primaryHandler.get()`을 부르고, 그
안의 `this.deps.store.findItem()`은 `ItemStore` 인터페이스를 거친다. `PATCH`는 Next.js가 채우는 매개변수로
저장소를 받으므로 흐름을 모른다.

```sh
tsograph reach --project fixtures/graph/di-dispatch 'src/app/api/items/route.ts#GET' 'src/app/api/items/route.ts#PATCH'
```

```json
{
  "dispatch": "bound",
  "reached": [
    { "depth": 1, "evidence": "direct", "roots": [0], "symbol": { "usr": "src/lib/handler.ts#ItemHandler.get", "…": "…" }, "via": "src/app/api/items/route.ts#GET" },
    { "depth": 2, "evidence": "bound", "roots": [0], "symbol": { "usr": "src/lib/store.ts#SqlItemStore.findItem", "…": "…" }, "via": "src/lib/handler.ts#ItemHandler.get" },
    { "depth": 3, "evidence": "bound", "roots": [0], "symbol": { "usr": "src/lib/store.ts#SqlClient.query", "…": "…" }, "via": "src/lib/store.ts#SqlItemStore.findItem" }
  ],
  "roots": [
    { "id": "src/app/api/items/route.ts#GET", "symbol": { "…": "…" } },
    { "id": "src/app/api/items/route.ts#PATCH", "symbol": { "…": "…" }, "unresolvedCalls": 1 }
  ]
}
```

`--dispatch direct`면 저장소 메서드에 닿지 않고, `--dispatch candidates`면 `PATCH`도 두 저장소에 닿으며
`SqlClient.query`는 `"candidate"`가 된다(PATCH는 candidate 간선으로만 닿는다).

</details>

### 그래프 limitation 접두사

그래프가 메우지 못한 빈틈은 모두 아래 접두사 중 하나로 센다. limitation에는 건수만 싣고 소스 원문이나 절대 경로는 싣지 않는다.

<details>
<summary>접두사와 각 접두사가 coverage에 뜻하는 것</summary>

`unresolved-calls:`, `partial-dispatch:`, `bound-dispatch:`, `candidate-dispatch:`, `dispatch-budget:`,
`overridden-methods:`, `missing-dependencies:`,
호출 그래프 compiler도 tsconfig 루트·전이 import·선언·패키지 입력 각각에 4 MiB 읽기 상한을 적용한다. 생략한 입력은 `oversized-compiler-inputs:`로 알리고 분석 완전성을 인정하지 않는다.
스캔 루트 밖이거나, 건너뛰는 디렉터리·symlink 경로를 이름으로 적었거나, 열거 상한 뒤라 쓰지 않은 설정 루트도 `graph-config:`로 알리고 분석 완전성을 인정하지 않는다.
읽지 못한 설정도 `graph-config:`로 알린다. type-checking 문맥이 아니라 소유권 계획의 주 설정(루트 설정, `--tsconfig`로 고른 설정)을 기준으로 나눠, 주 설정은 `<이름> could not be parsed; default compiler options were used, so path aliases may not resolve`(스캔 루트 밖이면 경로)로, 그 밖에 읽지 못한 소유 설정은 모두 한 줄 `config-unreadable: N compiler config(s) read for <결과> could not be parsed, so path aliases and imports in the sources they own may not resolve; files: [<스캔 루트 기준 경로>]; omitted: M`으로 알린다(그 소스는 소유권 충돌로 import를 미해결로 남기거나 기본 옵션을 쓴다). `<결과>`는 그 계획이 설정을 읽은 목적이다: graph `calls`, `routes --role server` `route registrations`, `--role client` `requests`, `navigation` `screen registrations`, Next.js route 파일 범위 `Next convention discovery`. Next 범위는 route 파일과 루트 설정의 `include`만 보므로 server 문서에 범위와 수가 다른 목록 둘이 함께 나올 수 있다. 두 문장은 문맥·접두사와 상관없이 같아서 범위마다 한 번씩만 나오고, 여러 경로(symlink 디렉터리)로 읽어 실패한 같은 파일은 실패한 경로 중 경로 순 첫 경로로 한 번만 적는다. 다른 경로로 잘 읽힌 경로를 적지 않는다.
걷기가 골랐지만 compiler가 읽지 못한 소스(권한, 걷기 뒤 삭제, TypeScript가 경로 구분자로 읽는 백슬래시가 든 이름)는 노드가 되지 않으며 `unreadable-sources:`로 세고 역시 분석 완전성을 인정하지 않는다.
구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘긴 소스·선언·패키지 입력도 같은 방식으로 Program에서 빠지고 `parse-errors:`로 알린다(소스는 경로와 함께). 역시 분석 완전성을 인정하지 않는다.

`unresolved-export-aliases:`, `type-only-export-aliases:`, `graph-config:`, `parse-errors:`, `oversized-sources:`,
`unreadable-sources:`, `skipped-symlinks:`, `unsafe-names:`, `scan-truncated:`, `entry-points:`, `non-http-entries:`, 그리고
`reach`·`impact` 문서에만 `evidence-approximated:`·`unresolved-calls-capped:`.
개수만 싣고 소스 원문·절대 경로는 싣지 않는다.
`entry-points:`는 `routes`가 찾고도 사실로 내지 못한 Node 등록의 원인과 건수도 싣는다. 그 핸들러에는 `route-handler` 표식이 없다.

</details>

## `tsograph navigation`

```sh
tsograph navigation --project <root> --router-model <file> [--tsconfig <file>] [--generated-at <timestamp>] [--format json]
```

명시적 router-models v1 JSON 파일을 읽어 `navigation-facts` v1 화면-경로 기록을 정적으로 뽑는다. URL 패턴이 어떤 화면을 여는지를 정확한 프로젝트 그래프 id와 함께 낸다. factory나 화면이 프로젝트 선언 하나로 해석되지 않는 경로는 건수를 센 limitation과 함께 dynamic 사실로 남는다. 모델 형식, lazy 화면, wildcard 한계는 [navigation 모델](docs/NAVIGATION.md)에 있다.

## 실제 변경 분석

```sh
tsograph change-impact --project . --base HEAD~1 --head HEAD
```

두 커밋을 비교한다. `--head`를 생략하면 base와 작업 트리 변경을 비교한다. 변경 전과 후의 그래프를 따로 고정하므로 삭제된 caller가 남고 두 시점의 간선이 섞이지 않는다. 보고서에는 신선도 해시, 파일 단위 seed 이유, 전파 경로, 미매핑 파일과 한계를 싣는다. 결과는 검토 후보 목록이고 언제나 불완전하다. 실패를 예측하지 않으며 테스트를 생략해도 된다는 허가도 아니다. 기존 `impact <id>`는 그대로다. Git 2.45 이상이 필요하고, 범위와 예산은 [변경 분석](docs/CHANGE-IMPACT.md)에 있다.

## 심볼 id

`tsograph graph`/`reach`/`impact`의 노드, route-decl 사실의 `symbol.usr`, relation-use 사실의 `symbol.usr`가
한 가지 id 형식을 같이 쓴다. 그래서 isthmus가 정확한 문자열 일치만으로 셋을 잇는다.

```text
<프로젝트 기준 POSIX 경로>#<선언 경로>
```

- 선언 경로는 schema [심볼 형식](#사실)과 같다. 감싸는 선언 이름을 바깥부터 `.`으로 잇는다:
  `src/lib/jobs.ts#listJobs`, `src/lib/repo.ts#Repo.save`, `src/lib/repo.ts#Repo.constructor`,
  `src/auth.ts#handlers.GET`, `src/app/api/items/[id]/route.ts#GET`, `pages/api/hello.ts#handler`.
- 이름 있는 선언 밖의 코드(최상위 문장, 계산된 이름 멤버와 그 안의 콜백)는 모듈 스코프 `<경로>#<module>`에 속한다.
- 인라인 콜백은 자기 id를 갖는다: [인라인 콜백 id](#인라인-콜백-id).

<details>
<summary>나머지 id 규칙: 문자열 리터럴 이름, 기본 내보내기, export 노드, 합쳐지는 선언, 선언 측 id</summary>

- 문자열 리터럴로 이름 붙인 멤버는 그 글자를 그대로 쓴다. 다만 교환 계약이 식별자에 금지하는 글자는 이스케이프로 쓴다. 제어 문자·U+2028·
  U+2029·짝 없는 서로게이트는 `\uxxxx`(소문자 16진수 네 자리)로, 역슬래시는 `\\`로 쓴다. 그래서 `Api` 안의 `'a\nb'() {}`는
  `#Api.a\u000ab`이고, 서로 다른 이름이 같은 id가 되지 않는다. 문자열 리터럴 내보내기 이름과 ORM 선언 심볼(문자열 모델 이름으로 만든 `#model:` id)도 같다. 이런 글자가 없는 이름의 id는
  그대로다.
- 이름 없는 기본 내보내기는 `<경로>#default`다(`export default <식>` 포함).
- 그 자체가 이름 있는 선언이 아닌 내보내기(`export { a as GET }`, `export { GET } from './impl'`,
  `export const { GET } = handlers`, `export let x;`)는 `<경로>#<내보낸 이름>` export 노드가 되고, 해석한
  대상으로 `alias` 간선을 잇는다. 해석하지 못한 대상은 `unresolved-export-aliases:`로 센다. `type` 없이 다시 내보낸 이름이
  타입만 가리키면(interface, type alias, 값 없는 namespace, JSDoc `@typedef`) export 노드는 남지만 런타임 선언이 없으므로
  `alias` 간선이 없고 대신 `type-only-export-aliases:`로 센다.
- 같은 id가 되는 선언(오버로드, getter/setter 쌍, 형제 블록의 같은 이름 함수)은 한 노드다.
- 선언 측 relation-use 사실은 `#model:`·`#typedsql:` id를 쓴다([사실](#사실)). 이 id는 그래프 노드가 아니다.
  Node ORM 선언(Drizzle 테이블·TypeORM 엔터티·Sequelize 모델)도 `#model:`을 쓴다.

</details>

### 인라인 콜백 id

호출·`new`의 인자로 바로 넘긴 화살표·함수 식(괄호·`as`·`satisfies`·non-null 래퍼는 벗긴다)은 그래프 노드다. id는 다음과 같다.

```text
<콜백 식이 속한 스코프 id>.<호출 대상>(<키 인자>)[~<n>]
```

<details>
<summary>스코프·기준 호출·callee·키·충돌·안정성·다루지 않는 것</summary>

- **스코프.** 앞부분은 콜백 안의 코드가 아니라 콜백 식 자신의 위치가 정한다. 모듈 최상위 콜백은 `<경로>#<module>` 아래,
  `listJobs` 안의 콜백은 `#listJobs` 아래, 다른 콜백 안의 콜백은 그 콜백 id 아래다(`#<module>.describe("suite").it("works")`).
  호출 결과를 받는 지역 변수는 조각이 아니다(`load` 안의 `const rows = ids.map(cb)`는 `#load.ids.map()`). 그래서 앞부분은
  언제나 콜백을 담은 노드이고, 그래프가 그 노드에서 `contains` 간선으로 잇는다.
- **기준 호출.** 콜백을 받은 호출이 다시 다른 호출의 인자면 인자 사슬의 가장 바깥 호출이 이름을 준다.
  `app.get('/x', asyncHandler(async (req, res) => …))`는 감싸지 않은 핸들러처럼 `app.get("/x")`다.
- **호출 대상.** 식별자·`this`·`super`·속성 접근·문자열 키 원소 접근의 사슬을 쓴 그대로 옮긴다(`app.get`,
  `this.router.post`, `db["run"]`). 사슬 안의 호출·`new`·그 밖의 식은 `…`로 줄인다(`new Hono().get('/a', …)` →
  `….get("/a")`). 그래서 체인의 앞 등록이 뒤 핸들러 id에 스며들지 않는다. `new` 기준 호출은 `new <대상>`이다(`new Promise()`).
- **키 인자.** 앞쪽의 정적 키 인자 최대 2개를 `,`로 잇는다: 문자열 리터럴(JSON 인용), 템플릿 리터럴(치환은 이름 사슬이면
  `${이름}`, 아니면 `${…}`), 이름 사슬(`books.post(BOOKS)`, `authors.get(PATHS.authors)`), 그런 키만 담은 배열
  (`books.on(["PUT","PATCH"],"/b")`). 다른 인자에서 멈추고, 없으면 빈 괄호다(`useEffect()`). 64 UTF-16 단위를 넘는 문자열은
  서러게이트 쌍을 가르지 않고 자른 뒤 `…`를 붙이고, C1 제어 문자·U+2028/U+2029는 `\uXXXX`로 쓴다(계약이 심볼 이름에 제어
  문자를 금지한다).
- **겹침.** 앞부분과 조각이 같은 콜백(같은 경로 두 번 등록, 한 호출의 인라인 함수 여럿, 반복한 `useEffect`)은 소스 순서로
  번호를 매겨 두 번째부터 `~2`, `~3`…을 붙인다.
- **안정성.** 줄·열에 기대지 않으므로 무관한 수정(선언·다른 콜백 추가, 줄 이동, 다른 라우트 경로 수정, 다른 스코프의 콜백
  추가)에 그대로다. 콜백 자신의 앞부분·호출 대상·키 인자가 바뀌거나, 앞부분과 조각이 같은 콜백이 앞에 끼면(뒤 콜백의
  `~n`이 밀린다) 바뀐다.
- **덮지 않는 것.** 계산된 이름 멤버 안의 콜백은 이름을 만들지 않고(추측하지 않는다) 모듈 스코프에 남는다. 호출 인자가
  아닌 함수는 기존 규칙 그대로다: 객체 리터럴 속성(`{ handler: async () => … }`는 `…handler`), 변수 초기값, JSX 속성 값과
  즉시 실행 함수(투명).

</details>

## 프로젝트 범위·compiler 설정·출력 상한

`graph`·`reach`·`impact`, `routes`, `navigation`, `schema`가 함께 쓰는 규칙이다.

- **아무것도 실행하지 않는다.** 분석 대상 코드, 설정 파일, PnP loader, factory, lazy loader는 읽기만 하고 실행하지 않으며,
  네트워크를 쓰지 않는다.
- **종료 코드.** `0` 성공(사실 0건도 성공이며 완전성의 증거가 아니다), `2` 입력·출력 실패, `64` 사용법 오류. `1`은 예약이다.
- **진입 파일.** `tsconfig.json`·`jsconfig.json`의 `files`·`include`·`exclude`가 진입 파일을 고른다. import된 파일은 진입에서
  빠져도 분석에 들어올 수 있다. 소스마다 가장 가까운 설정이나 명시적으로 참조된 설정을 쓴다
  ([설정 범위](docs/CONFIG-SCOPE.md)).
- **걷는 동안 건너뛰는 것.** `node_modules`, `dist`, `build`, `out`, `coverage`, 점으로 시작하는 디렉터리, Prisma generator 출력
  디렉터리, symlink.
  `--respect-gitignore`를 주면 프로젝트 내부 `.gitignore` 규칙도 적용한다(기본 off,
  [선택 범위·예산](docs/GITIGNORE.md)).
- **Yarn PnP** 메타데이터는 정적으로 읽는다([정적 PnP 범위·한계](docs/STATIC-PNP.md)).
- **파일 하나가 실행 전체를 실패시키지 않는다.** 4 MiB를 넘는 소스나 구문 중첩이 400단을 넘는 소스는 그 파일만 빼고
  `limitations`에 센다.
- **출력 상한.** bridge-facts 문서는 사실 100,000건, 16 Mi 문자까지다. 어느 쪽이든 넘으면 부분 문서를 쓰지 않고 실패한다.

<details>
<summary>JSON 배치와 출력 초과</summary>

JSON은 키 정렬과 읽기 쉬운 들여쓰기를 유지한다. 들여쓰기 때문에만 교환 상한인 16 Mi 문자를
넘으면 같은 문서 전체를 압축 JSON으로 낸다. 사실·데이터 상한은 유지하며 압축 후에도 넘으면
부분 문서 없이 실패한다. 깊이 중첩된 파일을 뺀 뒤에도 분석이 호출 스택을 넘기면 출력 초과가 아니라
그 원인으로 알린다. 큰 순회는 `--max-depth`·`--max-reached`로 명시적인 잘림을 요청할 수 있다.

</details>

<details>
<summary>진입 파일, 소유 설정, 타입이 빌드 산출물을 가리키는 패키지</summary>

graph·Next/Node/client routes·navigation·schema의 `files`·`include`·`exclude`는 진입 파일을 고른다. import 의존성은
진입에서 제외됐어도 분석에 들어올 수 있다. 가까운 설정이나 명시 project reference의 소유 설정을 사용하므로 두 앱이
각각 `baseUrl: "./src"`를 써도 각 앱 내부 별칭과 import한 패키지 내부 별칭을 올바른 위치에서 해석한다.
같은 타입 의미는 하나의 Program을 쓰고 다른 의미는 독립 Program으로 분석한다. 문맥 간 import와 모호하거나 누락된
소유권은 미해결로 남긴다. 산출물만 정하는 옵션(`rootDir`·`outDir`·`declarationDir`·`composite`·source map·주석 옵션)은
Program을 나누지 않는다. workspace 패키지의 `exports`·`types`가 프로젝트 안 빌드 산출물(`packages/lib/dist/index.d.ts`)을
가리키면 declaration map, 그 산출물을 낸 설정의 `declarationDir`/`outDir`과 `rootDir`(composite면 설정 디렉터리, 아니면
공통 소스 디렉터리), 손으로 쓴 선언 옆 같은 이름의 JavaScript 구현 중 하나가 스캔한 소스 하나를 가리킬 때 그 소스로
되짚는다. 그렇지 않으면 호출은 외부로 남고 `graph-config: declaration-outputs:`가 import 수를 센다.
이 수에는 스캔이 소스로 분석하지 않는 파일(빌드 산출물 선언끼리, 스캔하지 않은 빌드 출력 JavaScript)이 한 import도 들어 있다. 그런
import가 있으면 문장이 그 수를 따로 말한다(`N of them are made by files that are not analyzed as sources either …, so no calls are taken
from those files`; `routes --role server`는 `route registrations`, `--role client`는 `requests`, `navigation`은 `screen registrations`).
그 파일들에서는 아무것도 뽑지 않기 때문이다. `files:` 목록(최대 10개, 경로 순)은 스캔한 소스가 import한 선언을 다른 빌드 산출물에서만 닿는
선언보다 먼저 고른다.
`outDir`/`rootDir` 대응은 배치만 보는 추론이라, TypeScript 소스면 선언이 내보내는 이름(값·타입, `default`, `export =`, `export *`가
끌어오는 이름)이 모두 그 소스의 export에도 있을 때만 잇는다. 이름이 빠졌거나 선언 파일 자체를 읽지 못하면(읽기·구문 깊이 실패)
잇지 않고, 선언 옆 같은 이름 `.js`(그 산출물 루트의 빌드 출력)로도 돌리지 않으며
`graph-config: declaration-outputs:`에 센다(`N of them reach a source through declarationDir/outDir and rootDir that does not export every
name …`). 그래서 번들러가 그 설정의 `outDir`에 배치가 다른 `.d.ts`를 덮어써도 잘못된 `direct` 간선 대신 한계로 알린다. `export *`는
프로젝트 안 대상만 표 하나당 1,024개 파일까지 따라간다. 따라가지 않는 대상(읽지 않는 `node_modules`·프로젝트 밖 대상, 해석·읽기에 실패한
대상, JavaScript 대상, 예산 밖 대상)은 소스의 같은 상대 위치에 같은 지정자가 있으면 맞는다(tsc는 지정자를 쓴 그대로 옮기고 손으로 쓴
`src/*.d.ts`를 `outDir`로 복사하지 않는다). 외부 대상은 소스가 같은 파일을 다시 내보내도 맞고, 절대 지정자는 쓴 그대로 비교한다. 소스
쪽에 이름을 읽지 못한 경로 `export *`가 있으면 선언 쪽이 소스 쪽에서 읽지 못한 이름을 읽었을 수 있으므로 위치만 비교하고 이름은
대조하지 않는다. 해석하지 못한 상대·절대 지정자(체크아웃에 없는 생성 소스와 남아 있는 선언), 해석했지만 읽지 못한 프로젝트 안 대상(4 MiB
읽기 상한을 넘는 생성 소스와 그보다 작은 선언), JavaScript 대상, 예산 밖 대상이 해당한다. 그런 재내보내기가 하나라도 있으면 선언 파일에
직접 쓴 이름까지 대조하지 않는다. 해석하지 못한 bare 지정자(`export * from "not-installed-dep"`)는 해당하지 않는다. 선언 쪽도 같은 설정·같은
패키지에서 똑같이 해석하지 못하므로 결과가 설치 여부에 달리지 않는다. 소스 폐쇄에 JavaScript 모듈이 있으면(CommonJS 소스, `export *`로 다시 내보낸 JavaScript) tsc가 이름을 checker로
정하므로 대조하지 않고 예전처럼 잇는다. 남은 통과 사례: 선언 이름을 모두 내보내는 다른 소스, export 이름이 없는 선언(`export {}`,
`declare global`만 있음), 같은 이름의 값이 있는 타입 전용 이름(종류를 구별하지 않는다), 대응 소스가 JavaScript이거나 이름을 읽지 못한 경로
`export *`가 있는 덮어쓴 선언(위치가 맞으면).
declaration map(emit한 도구가 적은 소스 기록)과 손으로 쓴 선언 옆 같은 이름 JavaScript 형제(TypeScript 자신의 `x.d.ts`/`x.js` 짝짓기)는
이름을 대조하지 않으므로, 덮어쓴 선언 옆에 남은 오래된 `.d.ts.map`은 그대로 믿는다. 이름이 맞지 않은 선언을 import하는 설정은 문맥
공유 검사에서 소유 파일 밖 선언을 읽는 것으로 보여 따로 type-checking 문맥을 받을 수 있고, 그 경계를 넘는 import는
`config-context-boundary:`로 센다.
준비 예산과 남은 한계는 [설정 범위](docs/CONFIG-SCOPE.md)에 있다.

</details>

<details>
<summary>큰 프로젝트: 소유 문맥과 제한된 분석</summary>

소유 문맥은 순차 처리하며 총 그룹 수 때문에 모든 의미 호출을 포기하지 않는다. 큰 계획에서는 새 AST를
`ParseForTypeErrors`로 만들어 JS JSDoc 타입과 TS 타입 오류에 필요한 문서를 유지하고 TS 문서 전용 태그 AST만 생략한다.
일반 Program API의 기본 문서 동작은 유지한다. 파일별 flow 색인을 whole/production view에 스트리밍하여 임시 맵의
동시 보유를 줄이며 독립 effect witness·미해결 호출·불완전 coverage는 유지한다.
독립 effect manifest가 기존 전체 방문/기록 quota를 소진하면 해당 문맥은 제한된 함수 바인딩 분석을 사용한다. 전체 AST 쓰기 census는
보수적 거부 필터이며 대상은 checker가 선택한 재대입 없는 ESM 함수 선언으로만 고른다. 멤버·생성자·간접·참조·export alias·
flow dispatch 관계는 미해결로 남고 `analysis-partial: bounded-function-bindings`와 stderr 경고를 출력한다. cap에 도달하지 않은
작은 문맥은 전체 분석을 유지하며 파일별 cap만 도달한 경우 기존 지역 증명을 일괄 포기하지 않는다. 소스나 roots를 빼지 않으며
종료 0은 저장 성공이지 의미 분석 완전성의 보증이 아니다.

</details>

<details>
<summary>Yarn PnP, <code>.gitignore</code>, Next.js convention 진입점, 공유 navigation route 배열</summary>

PnP loader는 소스 진입에서 제외하고 실행하지 않는다. compiler 기반 graph·Node/client routes·navigation은 유계 `.pnp.data.json` 또는 상수 `RAW_RUNTIME_STATE` literal과 ZIP 안 선언을 정적으로 읽는다. [정적 PnP 범위·한계](docs/STATIC-PNP.md)를 참고한다. 지원 밖 metadata는 명시적 미해결로 남는다. PnP 범위의 서로 다른 소유 설정은 compiler 옵션이 같아도 global/type universe를 분리한다.
프로젝트 내부 `.gitignore` 진입 선택은 `--respect-gitignore`로 켠다(기본 off). [선택 범위·예산](docs/GITIGNORE.md)을 참고한다. lazy 화면의 명시적 근거와 wildcard 한계는 [navigation 모델](docs/NAVIGATION.md)에 있다.

Next convention 선언과 graph의 convention 진입점도 이 범위를 쓴다. 제외된 page/route를 import하면 그래프 의존성은
남아도 convention 진입점으로 올리지 않는다. 제외 수를 limitation으로 남기며 런타임에 해당 경로가 없다는 보장이 아니다.
navigation은 owned import·재내보내기·const 별칭을 거친 공유 route 배열의 경로·화면 후보를 복원하되, 생략된 소스나
외부 소비자의 변경 가능성 때문에 dynamic으로 유지한다. 관찰한 쓰기·unknown escape는 미상 dynamic 사실로 남긴다.
무인자 owned factory가 단일 fresh literal 배열을 호출·효과 없이 반환하는 경우만 정적 생성 근거로 읽는다.
공유 배열 반환·효과/재귀가 있는 factory·`Object.freeze`는 불변 증명이 아니다. factory·PnP·lazy loader를 실행하지
않으며 교환 필드·버전은 바꾸지 않는다. factory children은 중첩 literal 배열만 받으며, 공유 별칭은 이전 반환값을
통해 변경될 수 있어 미상으로 남긴다. 진입 파일 비교는 파일시스템의 대소문자 구분을 따르고 별개 파일은 합치지 않는다.

</details>

## 개발

```sh
npm ci
npm run verify   # 타입 검사, 라인·분기·함수 90% 게이트 테스트, clean build, CLI 계약
node --test src/openapi/path-template.test.ts   # 집중 실행
```

<details>
<summary>conformance·오라클 테스트가 고정하는 것</summary>

`src/schema/sql-relations.test.ts`는 가족 공유 SQL 관계 벡터(cartograph `SqlRelationsTests`·
dartograph `sql_relations_test`와 같은 기대값)를 담는다.

`src/openapi/conformance.test.ts`는 isthmus 공유 벡터 `conformance/http-template.json`이 있으면
(`TSOGRAPH_CONFORMANCE_DIR`, `./conformance/`, 형제 `../isthmus/conformance/`) 템플릿 정규화기를
그 벡터로 검증하고, 없으면 이유를 알리고 건너뛴다.

`src/exchange/http-limitation-scope.test.ts`는 벤더링한 모든 벡터 파일을 `conformance/SHA256SUMS`와
대조하고, `conformance/http-limitation-scope.json`의 `scope.validate` 사례로 스코프 검증기를 검사하며,
`routes` 스코프가 기대는 `scope.applies` 사례를 고정한다. `src/exchange/dispatch-order.test.ts`는
`conformance/http-dispatch.json`의 `dispatch.validate` 사례를, `src/exchange/dynamic-scope.test.ts`는
`scope.dynamic-validate` 사례를 실행하고, `routes`는 같은 검증기로 `order`·`dynamicScope`를 내기 전에 검사한다.

`src/routes/node/node-conformance.test.ts`는 확인한 Node 경로 문법 변환표(Hono, path-to-regexp 0.1·6·8, find-my-way,
NestJS 옛 경로 변환기)를 패키지 출처와 함께 고정하고, `src/routes/node/oracle-replay.test.ts`는
`experiments/node-routes-oracle/recorded/`의 오라클 기록을 다시 본다.

`src/routes/conformance.test.ts`는 Next fixture가 내는 모든 정적 channel을 벤더링한
`conformance/http-template.json`의 문법 사례로 검사하고, 확인한 Next.js 변환표(`next/dist` 출처 포함)를
isthmus 벡터 모양으로 두어 `producer:nextjs` 사례로 올릴 수 있게 한다.

</details>

## 라이선스

MIT. 영구 무료, 텔레메트리 없음.
