# Node 백엔드 라우트 선언 규칙 (`tsograph routes --role server`)

tsograph가 Hono·Express·Fastify·Koa(@koa/router)·NestJS 프로젝트에서 isthmus http `route-decl` 사실을 만드는 규칙과, 각
규칙을 확인한 공식 소스를 적는다. 규칙은 추정하지 않고 npm 레지스트리에서 받은 아래 버전의 패키지 소스를 직접 읽어 확인했고,
합성 fixture를 실제 프레임워크로 실행한 오라클로 다시 확인했다(2026-09-30, [오라클](#오라클)).

| 패키지 | 확인한 버전 | 받는 선언 범위(`route-framework-version-unknown:` 기준) |
|---|---|---|
| hono | 4.13.12 | 주 버전 4 |
| express | 4.22.3(path-to-regexp 0.1.13), 5.2.1(router 2.2.0, path-to-regexp 8.4.2) | 주 버전 4·5 |
| fastify | 4.29.1(find-my-way 8.2.2), 5.12.5(find-my-way 9.9.0) | 주 버전 4·5 |
| @koa/router, koa-router | 15.7.0(path-to-regexp 8), 13.1.1(path-to-regexp 6.3.0), koa 3.2.1·2.16.4 | @koa/router 12–15, koa-router 12–14 |
| @nestjs/core·common·platform-express·platform-fastify | 12.1.2(10.4.19·11.2.7의 경로 조립 파일 대조) | 주 버전 10–12 |

프로젝트 루트 `package.json`의 의존성 선언으로 프레임워크를 감지하고, 설치 버전은 루트 잠금 파일(`package-lock.json`·
`npm-shrinkwrap.json`·`pnpm-lock.yaml`·`yarn.lock`·`bun.lock`)의 최상위 버전, 없으면 한 주 버전에만 걸리는 선언 범위로 정한다.
경로 문법이 주 버전마다 다른 경우(Express 4의 path-to-regexp 0.1과 5의 8, @koa/router 13의 6과 14 이상의 8) 주 버전을
모르면 두 문법이 같은 결과를 낼 때만 정적 사실로 내고, 다르면 dynamic이다. 모델링하지 않는 서버 프레임워크(`@hapi/hapi`,
`restify`, `polka`, `h3`, `elysia`, `itty-router`, `@hono/zod-openapi`의 `openapi()` 등)는 선언만 있어도 `route-coverage:`로 알린다.
루트 `package.json`이 있는데 읽지 못하면(깨진 JSON, UTF-8 아님, 16 MiB 초과, symlink) 프레임워크를 감지하지 못한 이유를
`route-coverage:`로 알린다.

분석 대상 코드는 실행하지 않는다. `tsograph graph`와 같은 방식으로 TypeScript `Program`·`TypeChecker`(루트 `tsconfig.json`, 없으면
`jsconfig.json`, 없으면 번들러 해석 기본값, `allowJs` 켬)를 만들어 import·재수출·기본 내보내기·CommonJS `require`를 따라간다.
설정이 없으면 자동 타입 루트(`node_modules/@types`)는 실행 위치가 아니라 프로젝트 루트와 그 상위에서 찾는다.
emit·타입 진단은 하지 않는다. Next.js만 감지한 프로젝트에서는 Program을 만들지 않는다. 설정(`extends` 대상 포함)을 해석하지
못하면 기본 옵션으로 계속하되 경로 별칭이 풀리지 않을 수 있으므로, 4 MiB를 넘어 읽지 않은 compiler 입력과 함께 graph와 같은
원인 문구의 스코프 없는 `route-coverage:`로 알린다. 설정의 `include`·`files`가 고르는 루트 파일은 소스 걷기와 같은 정책을
따른다(프로젝트 안, 의존성·빌드·점·symlink 디렉터리 밖). 프로젝트 밖을 가리키는 항목은 열거하지도 루트 파일로 쓰지도 않고
같은 `route-coverage:`로 센다. 이름으로 적은 `files` 항목이나 와일드카드 없는 include 경로가 그 제외 디렉터리 안이거나
symlink를 거치면 역시 쓰지 않고 센다(그 디렉터리에서 글롭이 고를 파일은 걷기처럼 세지 않는다).

## 해석기

라우터는 여러 파일에 걸쳐 만들고 붙이는 경우가 흔해, 등록 호출을 실행 순서대로 모으는 정적 해석기(`src/routes/node/router-interpreter.ts`)를 쓴다.

- 모든 프로젝트 모듈의 최상위 문장을 모듈 프레임에서 순서대로 걷는다. 호출 식은 수신자 체인·인자를 먼저 평가하고 호출을
  나중에 본다(사건 위치는 호출 식의 끝). 인자로 넘긴 함수 식(핸들러·콜백)은 지금 실행되지 않으므로 걷지 않는다.
  다만 걷지 않은 함수·콜백이 아는 라우터를 프로젝트 함수에 넘기면(`connect().then(() => { users(app); })`) 마지막에 독립 프레임으로
  걸어, 받는 함수의 등록을 그 라우터의 사실로 읽는다(언제 도는지 모르므로 순서는 싣지 않는다). 어느 함수인지 풀지 못하면
  (`[users, posts].forEach((r) => r(app))`) 한계로 센다.
- 프레임워크 멤버(`get`·`use`·`route`·`register`…)를 부르는 호출은 수신자를 라우터 대상으로 푼다: 생성 식(`new Hono()`,
  `express()`, `express.Router()`, `new Koa()`, `new Router()`, `Fastify()`), 다시 쓰이지 않는 변수의 초기값, import·재수출, 기본
  내보내기, CommonJS `module.exports`·`exports.x`·`require('./x')`, 객체 속성, 클래스의 `this.app`, 체이닝, Hono `basePath()` 파생,
  라우터를 돌려주는 프로젝트 팩토리 함수, 이미 있는 라우터를 돌려주는 함수·메서드·getter(`const getApp = () => app`; 라우터 문법이
  없는 본문은 걷지 않고 return 식만 읽는다).
- 객체 속성은 그 객체가 실행 시 하나임을 증명했을 때만(import·`require`한 모듈, `this`, 객체 리터럴·`new`와 그것을 담은 변수·묶인
  매개변수) 선언의 값으로 읽는다. 묶이지 않은 콜백 매개변수의 속성(`[a, b].slice(1).forEach((r) => app[r.method](r.path, h))`)은
  원소 타입이 한 원소의 선언만 가리키므로 경로는 dynamic, method 이름은 모르는 이름이다.
- **값이 그대로일 때만 초기값으로 읽는다.** 선언 뒤에 다시 쓰이는 바인딩(`let p = '/a'; p = '/b'`, 복합 대입·`++`·구조 분해 대입·
  `for…of` 대상, 본문에서 다시 쓰는 매개변수, 재선언)과 속성이 바뀔 수 있는 객체(`opts.prefix = '/v2'`, 별칭·구조 분해·도우미
  매개변수를 통한 쓰기, `delete`, `Object.assign`·`defineProperty`, 배열 변형 메서드)는 프로젝트 소스의 쓰기 색인
  (`src/scan/write-index.ts`)으로 걸러 모르는 값으로 둔다 — 경로는 dynamic·base, 옵션은 미확정이다. 쓰기가 사용 지점보다 뒤인지,
  실제로 실행되는지는 따지지 않는다. 초기값 없이 선언하고 같은 블록에서 한 번만 대입한 변수(`let app; app = express();`)는 그 값을
  읽는다. 읽는 자리가 그 블록 안일 때만이다: `if (flag) { var s; s = 'v2'; }` 뒤에서 읽는 `s`는 모르는 값이다(함수 본문과 모듈
  최상위는 그 안의 모든 읽기를 품는다). 초기값이 있는 `var`도 같다: 조건 아래 블록의 초기값(`if (flag) { var s = 'v2'; }`)과
  같은 함수에서 읽기보다 뒤에 있는 초기값은 읽는 값이 아닐 수 있어 모르는 값이다(`let`·`const`는 그대로 읽는다).
  다른 함수 안에서 읽는 `var`는 그 함수가 초기값보다 먼저 불릴 수 있는지를 본다: `mount(app); var part = 'old';
  function mount(a) { a.get('/api/' + part, h); }`의 `part`는 모르는 값이다. 내보낸 함수·클래스는 다른 모듈도 부를 수 있다:
  그 파일이 초기값(대입)보다 먼저 불러오는 모듈이 import를 따라 그 파일로 되돌아오면(순환 import, 풀지 못한 상대 경로 포함) 그
  모듈이 먼저 부를 수 있으므로 모르는 값이다(`import './setup.js'; var part; export function mount(a) { … part … } part = 'v';`).
  클래스 본문의 `static {}` 블록과 정적 필드 초기값은 클래스를 정의하는 자리에서 적힌 순서대로 실행된다: `this`·클래스 이름을 쓰는
  그런 코드가 있는 클래스의 메서드는 정의와 함께 불릴 수 있고(`static { this.mount(); }`), 그런 코드보다 뒤에 있는 정적 필드를
  메서드에서 읽으면 초기값을 거쳤는지 모른다. 이름으로만 닿는 함수(함수 선언, 변수에 담은 함수 식·
  화살표 함수, 변수에 담은 객체·클래스의 메서드)는 그 이름이 초기값보다 앞에서(또는 먼저 불릴 수 있는 다른 함수 안에서) 쓰였는지로
  따지고, 인자로 바로 넘긴 함수와 즉시 실행 함수는 초기값보다 앞에 있으면 먼저 불릴 수 있다고 본다. 앞에서 만들고 초기값 뒤에서만
  부르는 함수(`const mount = (a) => …; var part = 'old'; mount(app);`)는 초기값을 읽는다.
  앞 문장에 이어 조건 없이 실행되는 자리는 조건 아래가 아니다: 그냥 블록(`{ var r = app; }`), 조건이 리터럴로 정해진 `if`의
  실행되는 갈래(`if (true) { … }`, `if (false) … else { … }`), 자기 레이블로 빠져나가지 않는 레이블 문장의 초기값은 그대로 읽는다.
  조건을 모르는 `if`·죽은 갈래·반복문·`switch`·`try`에서 멈춘다. 초기값을 거쳤는지 모르는 `var`로 받은 **라우터**는 초기값의
  라우터가 조건부 후보라, 그 위의 등록은 사라지지 않고 `route-coverage:`가 된다.
  컨테이너에 담아 넘긴 객체는 담은 겹만큼 구조 분해를 벗겨 따라간다
  (`update({ root: { options: opts } })`를 `{ root: { options } }`로 받으면 `options`가 `opts`다). 펼침은 겹을 더하지 않는다
  (`update([...[opts]])`를 `[o]`로 받으면 `o`가 `opts`다). 펼친 인자(`update(...list)`)의 원소는 남은 매개변수 어디로든 갈 수
  있다고 본다.
  다시 대입되는 **라우터** 변수는 초기값과 대입한 값이 모두 조건부 후보라, 그 위의 등록은 선언이 아니라 `route-coverage:`다.
  구조 분해로 선언한 변수(`let { r } = { r: a }`)의 초기값도 후보이고, 초기값을 풀지 못하는 패턴(`let [r] = [a]`)이면 범위 없는
  한계를 함께 낸다. 구조 분해 원소의 기본값(`let { r = a } = { r: maybe }`)도 후보다: 속성이 없으면 기본값이 값이고, 속성의 값이
  조건 없이 라우터가 아니면 둘 다 조건부다. 원본이 갈래로 고른 값이면(`let { r = a } = flag ? {} : { r: b }`, `box ?? { r: b }`)
  갈래마다 읽어 후보를 합치고(모두 조건부), 읽지 못한 갈래가 있으면 범위 없는 한계를 함께 낸다. 후보 가운데 일부만 라우터로
  풀었을 때도 그렇다: 속성을 찾았지만 값을 풀지 못한 갈래(`false ? { r: a } : { r: routers[0] }`), 조건식·`||`·`??`의 한쪽
  (`flag ? a : routers[0]`), 초기값·대입값의 하나(`let r = a; if (flag) r = routers[0]`)는 어느 라우터든 될 수 있으므로 푼 후보의
  경로만으로 범위를 좁히지 않는다(`null`·`undefined`·리터럴처럼 라우터가 아님이 보이는 값은 제외). 같은 객체를 가리키는 이름은 한 동치류로 본다: `const alias = box; box.h = next;` 뒤의
  `alias.h`도 바뀐 속성이다. 객체·배열에 담았다가 꺼낸 별칭도 같다: `const holder = { box }; const alias = holder.box; box.h = next;`
  뒤의 `alias.h`는 바뀐 속성이다(원본이 바뀌면 그것을 담은 컨테이너의 안쪽이 바뀐 것으로 본다).
  바뀔 수 있는 속성에서 옮겨 담은 라우터(`alias.r = b` 뒤의 `const r = box.r`, `r = box.r`, `const { r } = box`)는 아는 후보가
  있어도 실제 라우터를 덮는다고 증명하지 못하므로, 그 위의 등록은 범위 없는 `route-coverage:`다. 핸들러 속성(`box.h`)도 별칭을
  거친 쓰기가 있으면 초기값의 함수로 판단하지 않는다.
  색인은 식별자의 이름 해석만 쓰므로, 호출이 돌려준 값을 거친 별칭(`const a = identity(opts)`)과 콜백 매개변수, 이름으로 찾을 수 없는
  메서드 호출에 넘긴 객체의 변형은 보지 못한다(남은 한계).
- 라우터를 인자로 받거나 만드는 프로젝트 함수 호출(`registerRoutes(app)`, `createApp()`, Fastify 플러그인)은 새 프레임에서 본문을
  걷는다(매개변수 → 호출 인자 바인딩, 깊이 8, 프레임 20,000개, 재귀는 한 번). 넘으면 `route-coverage:`로 센다. 매개변수는 인자에
  자리대로 묶되 TypeScript의 `this` 의사 매개변수는 자리를 차지하지 않고, 전개 인자(`...args`)부터 뒤와 나머지 매개변수는 묶지 않는다.
  구조 분해 매개변수(`{ app, prefix }`)는 인자 객체 리터럴의 속성에 묶는다. 라우터를 담은 인자를 묶지 못한 호출과
  `f.call(…)`·`f.apply(…)`·`f.bind(…)`로 라우터를 넘기는 호출은 `route-coverage:`로 센다. 인자를 라우터로 풀지 못한 매개변수
  (`helper(routers[0])`)는 타입 주석이 라우터면 붙는 위치를 모르는 라우터(base 사실)로, 아니면 그 위의 등록 모양 호출(`/`로 시작하는
  경로와 핸들러)을 `route-coverage:`로 센다. 본문에 라우터 문법
  (프레임워크 멤버 호출·생성 식)이 없는 함수는 걷지 않는다. 그런 함수(받은 라우터를 다른 도우미에 넘기기만 하는 함수)나 풀지 못한 프로젝트
  쪽 대상에 라우터를 넘기는 호출(인자 자체, `||`·`??`·`&&`·쉼표·`?:`의 피연산자, 배열 원소, 객체 리터럴 속성 값에 라우터가 있음)은 그 아래
  등록이 빠질 수 있어 호출 자리 수를 `route-coverage:`로 센다. 패키지·lib 함수와 수신자를 풀지 못한 라우터 API 호출은 세지 않고, 클로저로
  잡은 라우터는 세지 못한다. 제너레이터 본문은 무조건 실행으로 본다(남은 한계).
- if·switch·반복문·catch·`?:`·`&&`·`||`·`??` 아래의 등록은 **조건부**다. 사실 대신 그 템플릿으로 스코프를 단
  `route-coverage:`로 낸다(pythograph의 Django 조건부 등록과 같은 결정). 조건은 아래로 이어진다:
  - 조건부 **mount**(`if (flag) app.use('/admin', router)`, Hono `flag && app.route(…)`, @koa/router 중첩 `use`) 아래의 라우트는 자식
    라우터에 조건 없이 등록했어도 그 경로에서 조건부다. 같은 라우터를 조건 없이 붙인 다른 경로는 그대로 선언이다.
  - 수신자나 붙이는 값이 여러 후보 중 하나면(`cond ? a : b`, `a || b`, `a ?? b`, return이 여러 개인 팩토리, 다시 대입되는 변수)
    모든 후보에 대한 등록이 조건부다.
  - 조건 없는 `return`·`throw`·`break`·`continue` 뒤의 문장은 걷지 않고, 조건부로 빠져나갈 수 있는 문장(`if (!on) return;`, return이
    든 반복문) 뒤의 등록은 조건부다. 호출이 던지는 예외는 모델링하지 않는다.
  - 조건 아래에서 정의한 함수(조건 아래 콜백 포함)와, 내보내지도 참조하지도 않는 함수 선언을 독립 프레임으로 걸을 때도 조건부다.
- 어느 프레임에서도 걷지 않은 함수 중 라우터 문법이 있는 것(프로젝트 밖에서 부르는 `export default function (app: Hono)`,
  생성자에서 `this.app = express()`)은 마지막에 독립 프레임으로 걷는다. 타입 주석만으로 라우터임을 아는 매개변수(`Hono`,
  Express `Router`·`Express`·`Application`, @koa/router `Router`, `FastifyInstance`)는 붙는 위치를 모르는 라우터로 보고
  `pathAnchor: "base"`와 `unresolved-route-prefix:`로 낸다. 그 아래에서 리터럴 접두사로 붙인 하위 라우터·플러그인은 그 접두사를
  base 뒤의 꼬리로 잇는다(`r.use('/k', sub.routes())` → `/k/x` base, Fastify `register(users, { prefix: '/users' })` → `/users/{}` base).
- 경로 값은 문자열 리터럴, `const`, import한 상수, 열거형 멤버, `as const` 객체 속성, 템플릿 문자열·`+` 연결을 따라간다. 앞부분만
  확정되면(`` `/users/${id}` ``) dynamic 사실의 `dynamicScope` 접두사로 쓴다. 경로 값 하나는 4,096단계(식 하나를 구하는 호출)와
  이은 템플릿·`+` 문자열 64 KiB 안에서만 구한다 — 같은 상수를 거듭 보간하는 상수 사슬은 깊이 상한(16) 안에서도 해석이 보간 수의
  거듭제곱으로 늘기 때문이다. 넘으면 그때까지 증명한 앞부분만 접두사로 쓴다. 등록 호출의 첫 인자는 리터럴·확정 문자열이면 경로,
  함수·라우터·패키지 미들웨어로 풀리면 아니며, 둘 다 아니면 타입이 문자열 계열이거나 뒤에 인자가 더 있을 때 경로로 본다
  (`app.use(process.env.PREFIX, router)`를 루트 mount로 잘못 읽지 않기 위해서다).

## 프레임워크별 규칙

### Hono 4

| 규칙 | 확인한 소스(hono@4.13.12 `dist/`) |
|---|---|
| `app.METHOD(path?, ...handlers)`는 핸들러마다 라우트를 더하고, 경로가 없으면 인스턴스의 마지막 경로를 쓴다(체인 `app.get('/a', h).post(h2)`만 따라가고 문장을 건너면 경로를 모른다). `all`은 모든 method, `on(m, p)`는 method·경로 배열, `query`는 계약 밖 동사 | `hono-base.js` 생성자 |
| HEAD 요청은 GET으로 디스패치한다 → `on('HEAD', …)` 라우트는 요청을 받지 않아 decl로 내지 않는다 | `hono-base.js#dispatch` |
| `use(path?, ...mw)`는 method `ALL`의 미들웨어(기본 경로 `*`). `next`를 받지 않는 함수는 요청을 끝내므로 라우트로 본다 | `hono-base.js` 생성자 |
| `route(path, sub)`는 **호출 시점의** `sub.routes`를 복사한다. `basePath(p)`는 라우터·라우트 배열을 공유하는 복제본. `mount(path, fn)`은 다른 앱을 `path/*`에 붙인다 | `hono-base.js#route`·`#basePath`·`#mount`·`#clone` |
| 경로는 `mergePath(basePath, path)`로 합친다(`/api`+`/`는 `/api`, `/api`+`''`는 `/api/`) | `utils/url.js#mergePath` |
| `:`로 시작하는 세그먼트 전체가 파라미터(`/:id.json`도 이름이 `id.json`), `:name{re}`는 정규식 제약, 세그먼트 중간의 `:`는 리터럴이지만 다른 파라미터와 섞이면 두 라우터가 달라 dynamic | `utils/url.js#getPattern`, `router/reg-exp-router/router.js`, `router/trie-router/node.js` |
| 파라미터는 빈 세그먼트와 맞지 않는다 | `trie-router/node.js#search` |
| 끝 `?`가 있고 `:`가 있으면 `checkOptionalParameter`로 펼친다(끝 `?` 세그먼트에 `:`가 없으면 빈 배열이라 등록되지 않는다) | `utils/url.js#checkOptionalParameter` |
| 끝 `/*`는 앞 경로 자체·끝 슬래시·아래 전부와 맞는다(`/{**}` + 0세그먼트 접두사 + 빈 값 변형). 중간·부분 `*`는 라우터마다 빈 세그먼트 처리가 달라 dynamic | `reg-exp-router/node.js`(`(?:\|/.*)`), `trie-router/node.js` |
| SmartRouter(RegExpRouter·TrieRouter)는 맞는 모든 핸들러를 **등록 순서**로 합성하고 먼저 응답한 핸들러가 이긴다(RegExpRouter는 겹치는 경로가 있으면 `UnsupportedPathError`로 TrieRouter에 넘긴다) | `router/smart-router/router.js`, `trie-router/node.js`(score 정렬), `compose.js` |
| `strict: false`면 요청의 끝 슬래시 하나를 떼고 비교한다. `hono/quick`·`hono/tiny`는 기본에서도 끝 슬래시를 무시했다(오라클) — 끝 슬래시 규칙을 싣지 않는다 | `utils/url.js#getPathNoStrict`, 오라클 |
| 대소문자를 구분하고 퍼센트 인코딩을 디코드한 경로로 비교한다 | `utils/url.js#getPath` |

### Express 4·5

| 규칙 | 확인한 소스 |
|---|---|
| `app.METHOD(path, ...handlers)`·`app.all`은 route 레이어 하나(`router.route(path)`). `route(path).get().post()`는 한 레이어에 method를 더한다. 인자 하나의 `app.get(name)`은 설정 조회 | express 4.22.3 `lib/router/index.js#route`, `lib/application.js` |
| 스택을 등록 순서로 걸어 경로가 맞고 method를 받는 첫 레이어가 받는다(`_handles_method`, HEAD는 GET). `next()`는 다음 레이어로 넘긴다 | express 4 `lib/router/index.js#handle`, router 2.2.0 `index.js` |
| `use(path?, ...fns)`는 끝이 열린 레이어(세그먼트 경계, strict 꺼짐). 라우터·앱은 요청 시점에 걸리는 참조 mount. 자식 경로 `/`는 붙인 경로와 끝 슬래시 형태 모두와 맞는다(`slashAdded`) | express 4 `#use`·`trim_prefix`, router 2.2.0 `#trimPrefix` |
| Express 4: path-to-regexp 0.1은 파라미터 밖 문자를 **정규식 원문**으로 둔다(`?`·`+`·`(`… → dynamic). `.`은 리터럴, `*`는 `(.*)`(빈 값 포함, 끝 세그먼트면 catch-all + 빈 값 변형), `:x?`는 앞 `/`까지 선택, `:x(re)`는 제약, `:x*`는 끝 catch-all, 앞 리터럴·`.:x`는 부분 세그먼트 | path-to-regexp 0.1.13 `index.js` |
| Express 5: path-to-regexp 8은 `:name`(한 글자 이상), `*name`(`/` 포함 한 글자 이상), `{…}` 선택 그룹을 쓰고 `()[]+?!`는 `PathError`. router가 non-strict 경로의 끝 슬래시를 떼고(`loosen`) `trailing: true`로 받는다 | path-to-regexp 8.4.2 `dist/index.js`, router 2.2.0 `lib/layer.js#loosen` |
| 원문(퍼센트 인코딩 그대로) 경로에 매칭하고, 기본은 대소문자 무시·끝 슬래시 선택이다. 앱 설정(`strict routing`·`case sensitive routing`)은 첫 등록 때 라우터를 만들며 읽으므로 그 전에 바꾼 값만 쓴다. `Router({strict, caseSensitive})`는 그 라우터에만 적용된다 | express 4 `lib/application.js#lazyrouter`, `lib/router/layer.js` |

### Fastify 4·5

| 규칙 | 확인한 소스 |
|---|---|
| `fastify.METHOD(url, [options], handler)`·`route({method, url, handler})`, `all`은 지원 method 전부. GET 라우트에는 HEAD가 자동으로 붙는다(`exposeHeadRoutes`) | fastify 5.12.5·4.29.1 `lib/route.js` |
| `register(plugin, {prefix})`는 새 캡슐화 인스턴스와 `buildRoutePrefix` 접두사. `fastify-plugin`(`skip-override`)은 부모 인스턴스를 쓰고 접두사를 무시한다. 단 `fastify-plugin` 4.3.0 이상(배포본 소스 확인: 4.3.0~4.5.1·5.0.0~5.1.0·6.0.0·6.0.1)은 `options.encapsulate !== true`를 쓰고 그 전(1.6.1·2.3.4·3.0.1·4.0.0~4.2.1)은 늘 참을 쓴다(실제 fastify 4.29.1·5.12.8로 3.0.1·4.2.1·4.3.0·4.5.1·5.1.0·6.0.1 실행). 프로젝트 어디서든 설치될 수 있는 버전(잠금 파일 어디에든 있는 설치 버전 — npm 중첩 `node_modules`, pnpm 모든 importer, yarn·bun 모든 항목, 없으면 루트 선언 범위 — 과 루트 밖 모든 `package.json`의 정확한 버전·`^`·`~` 선언)이 모두 [4.3.0, 7.0.0)이면 옵션을 읽고 모두 4.3.0 미만이면 읽지 않는 것으로 보며, 섞이거나 정하지 못하면(루트 밖 `package.json`을 찾는 걷기가 불완전하거나 읽지 못함 포함) 모른다 — workspace 패키지가 다른 버전을 고정하면 그 파일은 그 버전으로 풀린다. 옵션은 호출에 직접 쓴 리터럴만 읽는다: 없음·문자열·`encapsulate`가 없거나 `true`가 아닌 리터럴이면 건너뛴다; 마지막 `encapsulate`가 `true` 키워드이고 옵션을 읽는 버전이면 감싸기가 거짓을 써서, 다른 자리가 그 함수에 skip-override를 쓴 근거가 없을 때만 접두사를 붙인다; 그 밖(버전을 모름, 변수에 담은 옵션, 그 뒤의 전개·계산된 키·접근자·`__proto__`, 리터럴이 아닌 값, 다른 자리의 참 쓰기)은 접두사를 모르는 값으로 본다. 바인딩을 첫 인자로 넘긴 `fp(plugin, { encapsulate: true })`(모듈 최상위·조건 없음, 옵션을 읽는 버전)는 거짓을 쓰는 근거다: 그 근거만 있으면 건너뛰지 않고, 참을 쓰는 근거와 함께 있으면 마지막 쓰기를 몰라 모른다(옵션이 참을 쓰는 것으로 정해지는 두 인자 호출은 참을 쓰는 근거, 정하지 못하면 모름). `register()`에 넘긴 값이 `fp(fn)` 감싸기여도 `fn`·감싼 값에 대한 다른 쓰기(뒤따르는 `fp(fn, { encapsulate: true })`, `plugin[Symbol.for('skip-override')] = false`)를 같은 근거로 함께 보아, 감싼 자리가 참을 써도 다른 쓰기를 정하지 못하면 접두사를 모르는 값으로 본다. 프로젝트 코드가 플러그인 바인딩(변수·함수·객체 속성·네임스페이스 속성)에 `Symbol.for('skip-override')`를 참 리터럴로 모듈 최상위에서 조건 없이 쓰거나(그 심볼을 담은 `const` 키, CommonJS `module.exports[…]`, 다른 이름으로 가져온 바인딩 포함) 그 바인딩을 `fastify-plugin` 한 인자 호출에 넘겨도 같다. 단 참을 쓰는 자리가 그 파일의 최상위 `await`(`for await` 포함) 뒤에 있거나 쓰는 식 안에 쓰기보다 먼저 평가하는 `await`가 있으면(`fp(routes, { name: (await app.ready(), 'late') })` — `fp()`는 인자를 다 평가한 뒤에 쓴다) "늦은 쓰기"다. Fastify는 `ready()`·`listen()`에서 플러그인을 실행하며 그때 심볼을 읽으므로 `app.register(routes, { prefix: '/v1' }); await app.ready(); fp(routes);`는 `/v1/x`이고, `await` 없이 등록 뒤에 쓴 `fp(routes)`는 `/x`다(재검토 H4가 실제 fastify 5 실행으로 보고한 동작). 늦은 쓰기는 같은 파일의 모듈 최상위 등록 호출보다 앞에 있거나, 등록이 다른 파일에 있고 쓰기가 플러그인·바인딩을 선언한 파일에 있으며 그 파일이 쓰기보다 앞에서(또는 함수 안에서) 바인딩을 읽어 넘기지 않을 때(등록하는 모듈은 그 모듈의 평가가 끝난 뒤 실행된다)만 참을 쓴 근거이고, 그 밖(같은 파일의 앞선 등록·함수 안의 등록, 앱을 불러와 기다린 뒤 쓰는 진입 파일, `mount(app, routes); await app.ready(); fp(routes);`처럼 다른 모듈의 도우미가 `await`보다 먼저 등록할 수 있는 파일)은 모른다. 쓰기는 쓰는 식이 끝날 때 일어나므로, 쓰는 식의 인자 안에 있는 등록과 넘기기(`fp(routes, { name: (await mount(app, routes), 'late') })`)도 쓰기보다 앞이다(쓰는 식이 직접 받는 대상 `fp(routes)`의 `routes`는 넘긴 것이 아니다). 쓰기가 있는 파일과 등록하는 파일이 import로 서로를 불러오면(순환 import, 다른 파일을 거친 것과 `import()`·`require()` 포함) 등록하는 쪽이 내보낸 플러그인 함수를 쓰기보다 먼저 받아 등록할 수 있으므로, 바인딩을 넘기지 않는 `fp(routes, { name: (await mount(app), 'late') })`도 순서를 모른다. 쓰기가 있는 파일이 등록하는 파일을 불러오고 그 순환 안에서 불러온 파일 어느 하나가 최상위 `await`를 가지면(`app.register(routes, { prefix: '/v1' }); await app.ready();`), 등록한 플러그인이 쓰기가 있는 파일의 본문보다 먼저 돌 수 있으므로 최상위 `fp(routes)`도 순서를 모른다(최상위 `await`가 없으면 플러그인은 모든 모듈 평가가 끝난 뒤에 돈다). 쓰는 파일이 플러그인을 선언한 파일이 아니면(다른 모듈에서 가져온 함수를 `fp(routes)`로 감싼다) 등록하는 파일이 그 파일을 불러올 때만 쓰기가 등록보다 앞이다: 불러오지 않으면(`entry.js`가 `import './mount.js'; import { routes } from './routes.js'; fp(routes);`이고 `mount.js`가 `routes.js`에서 바로 가져와 등록한다) 순환이 없어도 그 쓰기가 등록한 플러그인보다 먼저 실행되는지 모른다. 다음이면 건너뛰는지 증명하지 못한 것으로 보고 접두사를 모르는 값으로 본다(root는 부모 접두사까지만 아는 dynamic, base는 알 수 없는 base에 합친다): 그 바인딩에 함수 안·조건 아래에서 쓰거나 값·키를 모르게 씀; 바인딩이 `register()` 첫 인자·호출 대상·점 접근·비교·`&&`·쉼표의 왼쪽·바인딩에 대입하는 왼쪽·`console.*` 인자·태그 없는 템플릿 보간(태그 붙은 템플릿의 보간은 태그 함수 인자라 흘러감)·`const` 별칭·대상이 정적으로 하나인 프로젝트 함수의 매개변수(식별자로 부르는, 다시 대입하지 않는 함수 선언·`const` 함수 식; 그 매개변수의 사용을 따라 보고 서로 부르는 도우미는 순환 전체의 근거를 합친다; 반환하면 흘러감) 밖으로 흘러감(객체·배열·다른 변수·반환값·패키지 함수·메서드·`let`·다시 대입하는 함수의 인자); 값의 출처를 따라가지 않는 대상(매개변수·반복 변수·구조 분해·원소 접근·호출 결과)에 그 키를 쓴 곳이 프로젝트에 있음(모든 플러그인); 모듈 객체(네임스페이스 import, `require()`·`import()` 결과와 `import().then` 콜백, `module.exports`·`exports`, TS 네임스페이스, 별칭을 따라가 모듈로 풀리는 이름)가 호출 인자·컨테이너·다른 변수·대입으로 흘러가거나 원소 접근으로 읽힘(그 모듈이 내보낸 값의 플러그인; 별칭을 선언까지 따라가고 `export *`·`export { a } from`·다시 내보낸 네임스페이스를 펼친다; `exports.P = require(…)`·`module.exports = require(…)`처럼 모듈 객체를 내보내는 대입, TS 파일의 `const { a } = require(…)`와 `exports.a = x`는 받는 쪽에서 잇지 못해 그 자체로 흘러감이다; 따라간 `const` 별칭·매개변수가 그렇게 닿아도 플러그인의 근거다). 근거는 등록 호출·플러그인 함수·따라간 바인딩 선언이 있는 파일(테스트 디렉터리 이름이어도), 해석 대상 파일, 해석 대상 파일이 (거쳐서라도) 문자열 지정자로 불러오는 파일에서 모은다. 운영 코드가 불러오는 테스트 경로 파일과 `--include-tests`의 테스트 소스 근거는 테스트 밖 등록을 많아야 모르는 값으로 만든다. 판정 비용은 살펴본 사용 자리 수에 선형이다(순환은 Tarjan 강연결 요소로 재귀 없이 묶는다; 흘러간 모듈 객체는 닿는 내보낸 값마다 근거를 하나 더 두고, 흘려보내는 파일이 많아도 늘 세는 파일은 하나로 줄인다). 남은 한계: 문자열 리터럴이 아닌 `require(x)`·`import(x)`는 따라가지 않는다(그 결과가 흘러가는 것도, 그것으로만 불러오는 테스트 경로 파일의 쓰기도 보지 않는다). 문법에 드러나지 않는 호출(`instanceof`의 `Symbol.hasInstance`, `==`·템플릿이 부르는 변환 메서드, getter·Proxy)로 넘어가는 것은 무해로 센다. 부모 접두사가 `/`로 끝나고 플러그인 접두사가 `/` 아닌 글자로 시작하면 5는 그대로 잇고(`/v1/` + `bare` → `/v1/bare`) 4는 `/`를 더한다(`/v1//bare`). 그 주 버전에서 켜진 `ignoreDuplicateSlashes`(최상위 값은 4·5 모두, `routerOptions` 값은 5만 읽는다)면 겹친 `/`를 줄여 두 주 버전이 같다. 주 버전을 모르면 그 이음 아래 라우트는 부모 접두사까지만 아는 dynamic이고, 접두사 아래 `/` 라우트의 두 decl(`prefix`·`prefix/`)도 dynamic 하나가 된다. 타입으로만 아는 `FastifyInstance`(base) 아래에서는 리터럴 접두사만 꼬리로 잇고, 값을 모르거나 앞부분만 아는 접두사와 주 버전을 몰라 정하지 못한 이음은 알 수 없는 base에 합친다(그 뒤 라우트 경로는 base 꼬리로 남는다). 그래서 base에 합친 접두사 아래 경로(`process.env.TENANT` 아래 `/users/:id`)와 리터럴 접두사 아래 경로(`/users` 아래 `/:id`)가 같은 channel(`/users/{}` base)이 될 수 있고, 실제로는 다른 경로여도 isthmus가 `route-decl-conflict` 경고를 낼 수 있다 | 5.12.5 `lib/plugin-override.js`·`lib/plugin-utils.js#shouldSkipOverride`, 4.29.1 `lib/pluginOverride.js`·`lib/pluginUtils.js` |
| 접두사 아래 `/`는 `prefixTrailingSlash`(기본 `both`: `prefix`와 `prefix/`, `slash`, `no-slash`)대로 등록한다. 옵션 객체의 전개·계산된 키로 그 옵션이 있는지 모르면 기본값으로 읽지 않고 접두사까지만 아는 dynamic으로 낸다 | `lib/route.js#route` |
| find-my-way: 끝 선택 파라미터는 두 경로, `::`는 리터럴 `:`, 제약 없는 파라미터와 `*`는 **빈 값도 받는다**(빈 값 변형 decl), 한 세그먼트에 파라미터가 둘 이상이면 dynamic | find-my-way 9.9.0·8.2.2 `index.js#on`·`#_on`·`#find` |
| 정적 > 파라미터(정규식 먼저) > 와일드카드로 고르고 되돌아간다 → `specificity`. 같은 (method, 템플릿)의 명시적 정적 선언이 있으면 빈 값 변형은 요청을 받지 않아 뺀다 | `lib/node.js#getNextNode` |
| `caseSensitive: false`면 대소문자 무시, `ignoreTrailingSlash`면 끝 슬래시 선택(마지막 세그먼트의 빈 값 변형 없음), `ignoreDuplicateSlashes`면 중복 슬래시를 줄인다. 5는 `routerOptions`에 그 키가 있으면 그 값을, 없으면 최상위 값을 쓰고, 4는 `routerOptions`를 읽지 않아 최상위 값만 쓴다. 주 버전을 모르면 두 값이 같을 때만 그 값을 쓴다. 다르면 `trailingSlash`는 생략하고(모름), 증명했을 때만 싣는 `caseInsensitive`는 싣지 않으며(대소문자를 구분하는 것으로 읽힌다 — 대소문자만 다른 호출은 isthmus에서 `route-case-mismatch` 경고), 겹친 `/`는 줄이지 않는 것으로 컴파일하고 접두사 이음은 위 규칙대로 dynamic이다 | `index.js#find`, fastify 5 `lib/route.js#buildRouterOptions` |
| `constraints`(version·host)가 있는 라우트는 조건부(`narrowed: true`) | find-my-way `lib/constrainer.js` |

### Koa + @koa/router

| 규칙 | 확인한 소스 |
|---|---|
| `router.METHOD([name,] path, ...middleware)`: 둘째 인자가 문자열·정규식이면 첫 인자는 이름. 배열 경로는 레이어 여럿. GET 레이어는 HEAD도 받는다. `all`은 Node `http.METHODS` 전부, `redirect(src, dst)`는 `all` 라우트 | @koa/router 15.7.0 `dist/index.js#_registerMethod`·`#all`·`Layer#_normalizeHttpMethods` |
| `prefix(p)`는 15.1.0부터 모든 레이어의 접두사를 갈아 끼우고, 15.0.0까지는 이미 등록한 레이어 앞에 덧붙인다(`/p`인 라우터의 `/a` → `/pre/p/a`). 버전을 모르는데(`^15.0.0`처럼 걸친 범위 포함) 두 규칙이 다르거나 순서를 모르면 접두사를 모른다. `register(path, methods, middleware, opts)`는 method 배열로 읽는다. 바뀌지 않는 변수·펼침은 따라가고, 빈 배열은 넘기는 레이어다. 배열이나 원소를 읽지 못하면 `ANY`로 내지 않고 읽은 method만 사실로 내며 그 경로를 `route-coverage:`로 알린다. `prefix`·`end`·`strict`·`sensitive`·`pathAsRegExp` 옵션이 있거나 method가 문자열이면(글자마다 method가 된다) `route-coverage:` | 실행 확인(`stack`): @koa/router 12.0.2·13.1.1·14.0.0·15.0.0·15.1.0·15.7.0, koa-router 12.0.1·13.0.1·14.0.0 |
| `routes()`는 경로·method가 맞는 레이어를 **스택 순서**로 합성하고, 맞는 route가 없으면 다음 앱 미들웨어로 넘어간다 → 앱 `use` 순서가 라우터 사이 순서 | `#middleware`·`#match` |
| 레이어 경로에 라우터 `prefix`를 붙인다(`/` 경로는 strict가 아니면 접두사만). `router.use(path, nested.routes())`는 **호출 시점의** 중첩 스택을 복제해 접두사를 붙인다 | `Layer#setPrefix`·`#_applyPrefix`, `#_mountNestedRouter` |
| `exclusive`는 하나의 레이어만 돌려 등록 순서가 아니다(순서를 싣지 않는다). `host`는 라우터 전체가 조건부 | `#_buildMiddlewareChain`, `#matchHost` |
| 기본 대소문자 무시·끝 슬래시 선택(path-to-regexp `trailing`). 끝이 `/`인 경로는 그 슬래시가 필요하다(`/users/`는 `/users`와 맞지 않는다) | path-to-regexp 8.4.2·6.3.0 `tokensToRegexp` |
| @koa/router 12·13(path-to-regexp 6): `:x?` 선택, `:x*`·`:x+` 끝 반복, `(re)` 제약, `./` 접두사. 파라미터 뒤가 아닌 수정자는 `TypeError` | path-to-regexp 6.3.0 `dist/index.js#lexer`·`#parse` |

### NestJS

| 규칙 | 확인한 소스(@nestjs/core·common 12.1.2) |
|---|---|
| 경로 = 전역 접두사 + URI 버전 `/<prefix><version>` + RouterModule 모듈 경로 + 컨트롤러 경로 + 메서드 경로, `stripEndSlash(a) + addLeadingSlash(b)`로 잇고 끝 슬래시를 뗀다. `@Get()`의 경로는 `/` | `router/route-path-factory.js#create`, `common/utils/shared.utils.js`, `decorators/http/request-mapping.decorator.js` |
| `@Sse(path)`는 GET, `@RequestMapping({path, method})`는 기본 경로 `/`·기본 method GET. method는 `RequestMethod.X`만 읽고, 못 읽거나 `@Sse()`에 둘째 인자(11 이상의 method 옵션)가 있으면 `route-coverage:` | @nestjs/common 10.4.19·11.2.7·12.1.2 `decorators/http/sse.decorator.js`·`request-mapping.decorator.js` |
| 모듈 메타데이터의 `controllers`에 든 컨트롤러만 등록하고, 여러 모듈에 있으면 모듈마다 등록한다. 목록 원소는 펼치지 않는다. tsograph는 `@Module()` 인자, 프로젝트 클래스의 정적 메서드가 돌려주는 동적 모듈(`Feature.register()`), `Test.createTestingModule()` 인자만 메타데이터로 읽는다 — 이름이 `controllers`인 다른 객체 속성은 등록이 아니다. 동적 모듈은 정적 `Feature`와 다른 모듈이라 정적 메서드마다 따로 두고(정적 `@Module()` 메타데이터와 돌려준 메타데이터를 함께 가진다) 그 호출을 import한 모듈에서만 닿는다 — 쓰지 않는 모듈이 import한 `Feature.debug()`의 컨트롤러를 정적 `Feature`에 섞지 않는다. 돌려준 메타데이터의 `module`이 가리키는 클래스는 `const` 별칭(`const target = Actual; return { module: target }`)까지 따라가 그 클래스의 `@Module()` 메타데이터를 바탕으로 삼는다. `return`이 여럿이면 모두 같은 클래스를 가리킬 때만 그 클래스이고(`if (flag) return { module: Actual }; return { module: Actual };`), 메타데이터는 `return`마다 따로 읽어 풀어낸 컨트롤러·import로 비교한다: 모든 `return`이 싣는 것은 그대로 싣고 일부만 싣는 것은 조건부(`route-coverage:` + 템플릿 스코프)다. 식의 글자는 비교하지 않는다 — 갈래마다 따로 선언한 `const controllers = [A]`와 `const controllers = [B]`는 글자가 같아도 다른 목록이다. 정하지 못하면(다시 대입한 변수·초기값을 거쳤는지 모르는 `var`(`if (flag) { var extra = { controllers: [A] }; return …; } return { module: Feature, ...extra }`)·호출 결과·뒤따르는 전개·읽지 못한 반환값·서로 다른 클래스를 가리키는 갈래·값 없는 `return`) 정적 메서드를 가진 클래스로 대신하지 않고 그 imports 목록을 읽지 못한 것으로 센다. 같은 컨트롤러가 같은 설정·모듈 경로로 여러 모듈에 실리면 한 번만 낸다. 목록은 배열 리터럴, 다시 대입·변형하지 않는 배열 변수, 펼침(`...shared`), 조건식(`flag ? [A] : []`)을 따라가고, 읽지 못한 원소·메타데이터가 있으면 `route-coverage:`로 알린다 | `scanner.js#reflectControllers`, `router/routes-resolver.js` |
| 앱은 `NestFactory.create()`에 준 루트 모듈에서 `imports`(모듈 클래스, `forwardRef(() => M)`, 동적 모듈)를 따라 닿는 모듈만 싣는다. 어느 앱에서도 닿지 않는 모듈의 컨트롤러는 내지 않는다. 조건식 안에서만 import하는 모듈, 그리고 루트·`imports`를 끝까지 읽지 못했을 때 닿는지 모르는 모듈의 라우트는 조건부(`route-coverage:` + 템플릿 스코프)다. 패키지 모듈(`TypeOrmModule.forRoot()`)은 프로젝트 컨트롤러를 싣지 않는 것으로 본다. 부트스트랩이 없으면 모든 모듈을 닿는 것으로 본다 | `scanner.js#scanForModules` |
| 메서드는 프로토타입의 메서드를 정의 순서(상속 메서드는 뒤)로 등록한다: 정적 메서드는 라우트가 아니고, 이름이 문자열·계산된 키인 메서드는 라우트다. 경로 메타데이터는 프로토타입 사슬로 읽으므로 `@Controller()`가 조상 클래스에만 있어도 컨트롤러다. `controllers`에 있는데 `@Controller()`를 읽지 못한 클래스(`applyDecorators()`로 감싼 데코레이터)와, 프로젝트가 정의한 데코레이터만 붙은 메서드는 `route-coverage:`로 센다 | `metadata-scanner.js#getAllMethodNames`, `router/router-explorer.js` |
| 데코레이터·설정 인자의 객체는 찾음·없음·모름으로 읽는다: 축약(`{ path }`)·문자열 키(`{ 'path': … }`)·전개(`{ ...base }`)·변수에 담은 옵션을 실제 값으로 풀고, 풀지 못한 전개·계산된 키·다시 대입하거나 변형한 변수는 모름이다. 모르는 `path`는 dynamic, 모르는 `host`는 `narrowed`, 모르는 `version`·`exclude`·모듈 경로는 `pathAnchor: "base"`다 | — |
| 전역 접두사·버전은 앱(`NestFactory.create()` 호출)마다 읽는다. 그 결과가 흘러가는 바인딩 — 직접 담은 변수, `let app; app = …`, `const alias = app`, 프로젝트 함수의 매개변수(`configure(app)`), 앱을 돌려주는 함수의 호출 결과, `.then((app) => …)`, 이어 부른 호출 — 에 대한 `setGlobalPrefix()`·`enableVersioning()`만 그 앱의 설정이다. 어느 앱의 것인지 정하지 못한 설정 호출이 하나라도 있으면 모든 앱의 그 설정을 모르는 값으로 두고, 조건 아래의 호출(앞 문장의 `return` 포함)·같은 앱에 둘 이상인 호출도 모름이다(`unresolved-route-prefix:`, base). 값을 두 번 이상 받는 변수(`let active = a; active = b;`)는 설정 호출 시점에 어느 앱을 담는지 몰라 그 변수와 거기서 이어진 바인딩의 설정이 모두 모름이고(초기값 없이 선언해 한 번 대입한 변수는 하나만 담는다), 바깥 변수의 앱을 설정하는 클로저(`const cfg = () => app.setGlobalPrefix('api')`)는 내보내지 않은 이름 있는 함수가 조건 없는 호출 하나로만 쓰일 때만 실행된 것으로 본다(`if (flag) cfg();`, 부르지 않음, 다른 곳에 넘김은 모름). 클로저 안에서 그 앱을 지역 별칭에 옮겨 담거나(`const alias = app; alias.setGlobalPrefix('api')`) 이어 부른 호출 끝에서 설정해도(`app.useGlobalPipes().setGlobalPrefix('api')`) 바깥 변수까지 거슬러 올라가 같은 규칙으로 따진다. 클로저가 그 앱을 도우미에 넘기거나 바깥 변수에 담아도(`const cfg = () => apply(app); if (flag) cfg();`) 넘기는 자리가 실행되는지를 같은 규칙으로 따져, 도우미를 몇 단계 거치든 그 안의 설정은 조건부다. 실행되지 않을 수 있는 자리는 `if`·반복문·`switch`·`try`·단락 연산(`&&`·`||`·`??`와 `&&=`·`||=`·`??=`의 오른쪽)·조건식의 갈래, 그리고 매개변수·구조 분해 원소의 기본값(`function setup(x = apply(app)) {}`, 구조 분해 대입 `({ x = apply(app) } = opts)`·`[x = apply(app)] = list` 포함)과 선택적 호출·접근의 인자(`opts.run?.(apply(app))`)다. 앱이 도우미의 반환값으로 넘어와도 같다(`function getApp() { return app; }`, `const cfg = () => apply(getApp()); if (flag) cfg();`): 이미 있는 앱을 꺼내 주기만 하는 함수의 결과는 받은 자리를 감싼 함수가 실행되는지를 따지고, 앱을 새로 만들어 돌려주는 함수(`createApp()`)의 결과는 받은 자리가 곧 앱이 생기는 자리다. 한 모듈에 닿는 앱들의 설정이 서로 다르면 그 모듈의 라우트도 base다. 어댑터는 `new FastifyAdapter()`·그 값을 담은 변수·타입 인자 `create<NestFastifyApplication>()`로 정하고, Fastify 어댑터 패키지가 있는데 정하지 못하면 경로를 dynamic으로 낸다 | `nest-factory.js#create`, `nest-application.js#setGlobalPrefix`·`#enableVersioning` |
| `setGlobalPrefix(prefix, {exclude})`: 제외는 버전 접두사를 뗀 경로를 `pathToRegexp(path)` 기본값(대소문자 무시)으로 비교한다. tsograph는 리터럴 제외만 옮기고, 파라미터·식이 든 제외는 어느 경로가 접두사를 받는지 모르므로 `pathAnchor: "base"`다. `enableVersioning({type: URI, prefix, defaultVersion})`, `VERSION_NEUTRAL`은 버전 없음 | `route-path-factory.js#isExcludedFromGlobalPrefix`·`#truncateVersionPrefixFromPath`, `middleware/utils.js#mapToExcludeRoute`, `router/utils/exclude-route.util.js` |
| `RouterModule.register([{path, module, children}])`는 `normalizePath`로 모듈 경로를 잇는다(모듈을 싣지는 않는다 — `imports`에도 있어야 한다). 경로는 그 호출을 `imports`에 둔 모듈(직접 쓴 호출, 바뀌지 않는 변수에 담은 호출)이 앱에 실릴 때만 적용하므로 앱마다 그 앱이 싣는 모듈의 호출만 읽고, 모듈에 닿는 앱들의 경로가 다르면 base다. 조건부로 import한 호출·조건부로만 닿는 모듈의 호출, 어느 모듈의 `imports`에도 달지 못한 호출, 그래프를 끝까지 읽지 못했을 때 닿지 않은 모듈의 호출이 이름 붙인 모듈도 경로를 모른다(base). 앱이 없거나 어느 앱에서도 닿지 않는 모듈은 프로젝트의 모든 호출을 읽는다. 라우트 배열·원소·`module`·`children`을 읽지 못하면 어느 모듈이 경로를 받는지 몰라 모든 모듈 경로를 모르는 값(base)으로 둔다 | `router/router-module.js`, `router/utils/flatten-route-paths.util.js` |
| Express 어댑터: Nest 10은 Express 4, 11·12는 Express 5에 `LegacyRouteConverter`(`files/*` → `files/{*path}`)를 거친다. 기본 대소문자 무시·끝 슬래시 선택 | `router/legacy-route-converter.js`, platform-express `express-adapter.js#normalizePath` |
| host 필터·헤더/미디어 타입 버전 필터는 조건이 맞지 않으면 `next()`로 넘긴다 → 조건부(`narrowed`)·순서 없음. `@Next()`를 받는 핸들러도 순서 없음 | `router/router-explorer.js#applyHostFilter`, express-adapter `#applyVersionFilter` |
| `routeResolutionStrategy: 'specificity'`는 등록 순서를 구체성으로 바꾼다(Nest 12) → 순서를 싣지 않는다 | `nest-application.js#registerRouter`, `router/route-specificity-sorter.js` |

## 디스패치 모델

| 프레임워크 | 문서 `dispatch` | `order.group` | 순서를 싣지 않는 등록 |
|---|---|---|---|
| Hono | `registration-order` | 요청을 받는 앱 하나(`hono:<만든 위치>`) | `next`를 받는 핸들러, 조건부, 앱을 만든 타임라인 밖(다른 모듈)의 등록, 동적 method |
| Express | `registration-order` | 루트 앱 하나(붙인 곳을 모르는 라우터는 그 라우터) | 셋째 매개변수 `next`가 있는 핸들러(isthmus #128 규칙), 조건부, 타임라인 밖 |
| Koa | `registration-order` | Koa 앱 하나(붙지 않은 라우터는 그 라우터) | `next`를 받는 핸들러, `exclusive` 라우터, 조건부 |
| NestJS(Express) | `registration-order` | 컨트롤러 하나 — 모듈 순서(DI 스캔)를 정적으로 증명하지 않고 컨트롤러 안의 메서드 순서만 싣는다 | `@Next()`, host·헤더 버전 필터, `routeResolutionStrategy` |
| Fastify, NestJS(Fastify), Next.js | `specificity` | — | — |

- 한 문서는 dispatch가 하나다. 등록 순서 프레임워크의 선언이 하나라도 있으면 `registration-order`이고, 같은 문서의 구체성
  프레임워크 선언(Next·Fastify)은 `order` 없이 내며 `route-dispatch-order-unknown:`으로 알린다(순서 없는 decl은 비교되지 않아
  모호함은 생겨도 거짓 가림은 없다).
- 한 index는 한 등록(소스 위치 하나)이다. method별 사실, 선택 세그먼트·빈 값 변형·catch-all 접두사 decl, Express `route()` 빌더의
  method들, 복사 mount로 여러 접두사에 복제된 같은 레이어는 같은 index를 공유한다. 배열 경로의 원소는 각각 한 등록이다.
  `route()` 빌더의 위치는 method를 다른 함수에서 붙여도 레이어를 스택에 넣는 `route()` 호출의 실행 위치다.
- 순서는 인스턴스를 만든 타임라인 뿌리(모듈 최상위 또는 그 모듈에서 부른 팩토리·등록 함수) 안에서만 위치로 증명한다. 팩토리를
  여러 번 부르면 앱마다 다른 group이다(`<만든 위치>@<프레임 해시>`).
- 내보내기 전에 `order`를 계약 규칙(`src/exchange/dispatch-order.ts`, isthmus `dispatch.validate` 벡터)으로 다시 검사하고, 어긋나면
  순서를 모두 버린다.

## 사실 모양

- **channel**: 요청 경로 기준 정규 템플릿. 리터럴은 `tsograph openapi`와 같은 RFC 3986 정규화, 세그먼트 전체 파라미터는 `{}`,
  부분 세그먼트는 골격(`/files/{}.json`), 끝 catch-all은 `{**}`. 한 세그먼트에 파라미터가 둘 이상, 중간 catch-all, `.`·`..`
  세그먼트, 옮길 수 없는 정규식은 dynamic이다.
- **0세그먼트 catch-all**(Hono `/x/*`, Express `:x*?`, @koa/router `:x*`): `/x/{**}`와 `/x` 접두사 decl(`catchAllPrefix: true`, usr가
  있을 때만)을 함께 낸다. **빈 값 변형**(Express 4 `*`, find-my-way 파라미터·`*`)은 그 자리를 빈 값으로 채운 decl을 같은
  method·symbol·location으로 더한다. 펼친 템플릿이 16개를 넘으면 dynamic과 `route-template-expansion-capped:`다.
  Express는 mount 접두사의 대안을 단계마다 곱하므로(선택 그룹 넷이면 16배), 이은 대안이 2,000개를 넘으면 늘어놓지 않고
  같은 dynamic·`route-template-expansion-capped:`로 내며 그 접두사의 스코프는 싣지 않는다(문서 전체 효과).
  한계 하나의 스코프가 2,000개 안이어도 문서 전체로는 스코프 항목 1,000개·경로 원소 합 10,000개(isthmus 상한)를 넘지 않게,
  넘기게 되는 스코프는 통째로 빼고 그 문장을 문서 전체 한계로 둔다.
- **paramConstraints**: 파라미터 정규식이 숫자만 받으면 `int`, slug 문자(`[-A-Za-z0-9_]`)만 받으면 `slug`, 그 밖은 `regex`와 원문,
  catch-all은 정보용 `path`. `/`를 받을 수 있거나 빈 값을 받는 정규식은 dynamic이다(`.+`는 끝 catch-all).
- **trailingSlash**: 끝 슬래시를 정확히 비교하면 `strict`, 선택이면 `optional`, 빈 값 변형으로 생긴 끝 슬래시는 `strict`, `{**}`로
  끝나면 생략, 옵션을 확정하지 못했으면 생략.
- **caseInsensitive**: Express·Koa·NestJS(Express)의 기본값처럼 대소문자를 무시함을 증명한 경우만(mount 경로를 거친 모든 라우터가
  무시할 때). **narrowed**: Fastify `constraints`, Koa `host`, Nest host·헤더 버전 필터.
- **dynamic 사실의 channel**: 매칭에 쓰지 않는 정보용 원문이다. 증명한 앞부분 뒤에 풀지 못한 자리를 `{dynamic}`으로 적는다
  (`/api/{dynamic}`). 모든 어댑터가 같은 표기를 쓴다.
- **dynamicScope**: dynamic 사실의 증명된 정적 접두사(세그먼트 경계). 루트 앵커에서만 싣고, `methods`는 싣지 않는다(ANY 전용).
- **location**: 경로 인자(없으면 등록 호출, Nest는 메서드 데코레이터의 경로 인자 또는 데코레이터). **symbol**: `usr`는 핸들러 함수
  본문이 속한 그래프 노드(`src/lib/h.ts#listBooks`, `src/app.ts#UsersController.findOne`, 인라인 함수는 인라인 콜백 id
  `src/app.ts#<module>.app.get("/x")` — 규칙은 README의 "인라인 콜백 id"), `qualifiedName`은 같은 문자열이다. 감싼
  핸들러(`asyncHandler(fn)`, `fn.bind(x)`)는 안쪽 함수를 쓰고, 안쪽이 인라인 함수면 id는 등록 호출에서 온다
  (`app.get('/x', asyncHandler(async (req, res) => …))` → `app.get("/x")`).

## 한계와 스코프

| 상황 | 결과 |
|---|---|
| 조건부 등록 | 사실 없음, `route-coverage:` + 그 템플릿·method 스코프 |
| 계산된 멤버 등록(`app[method](path, h)`)의 이름을 모름 | 사실 없음, `route-coverage:` + 그 경로 스코프(이름이 상수면 보통 등록). 수신자 후보를 다 풀지 못했으면 스코프 없는 한계를 더한다 |
| 라우터에서 왔지만 모르는 메서드를 거친 값에 하는 등록(`app.decorated().get('/x', h)`) | 사실 없음, `route-coverage:`(스코프 없음) |
| 묶인 인자가 없는 매개변수에 하는 등록(`module.exports = (app) => { app.get('/x', h); }`를 부르는 곳을 찾지 못함), 어느 것인지 모르는 라우터(`routers[0].get('/x', h)`, 생성자가 채운 `this.app`)에 하는 등록 | 사실 없음, `route-coverage:`(스코프 없음). 라우터 타입이 붙은 매개변수는 base 앵커 사실 |
| 정적으로 모르는 경로 | dynamic 사실 + `dynamicScope`, 같은 원인의 `route-coverage:`도 같은 접두사로 스코프 |
| 모르는 mount 접두사·타입으로만 아는 라우터 | `pathAnchor: "base"`, `unresolved-route-prefix:` + `templateSuffixes` 스코프(`{**}`·루트가 있으면 생략) |
| 계약 밖 동사(`query`, `purge`, `search`…) | 그 동사는 내지 않음, `route-coverage:` + 템플릿 스코프 |
| 정적 파일(`express.static`, `serve-static`, `koa-static`, `@fastify/static`, Hono `serveStatic`) | `framework-provided-routes:` + 붙인 경로 접두사, Express·Koa·Fastify는 `GET`·`HEAD`(Hono `serveStatic`은 method를 보지 않아 생략) |
| 모르는 패키지 미들웨어·플러그인, `@fastify/cors`(OPTIONS), `@fastify/autoload` | `framework-provided-routes:`·`route-coverage:` + 붙인 경로 접두사(없으면 스코프 없음). Fastify에서 모르는 패키지 플러그인과 풀지 못한 플러그인 값은 `fastify-plugin`으로 캡슐화를 껐을 수 있어 `register()`의 `prefix`로 좁히지 않고 부모 인스턴스 접두사까지만 단다 |
| 경로를 붙여 넘긴 값을 풀지 못함(`use('/x', require(dynamic))`), Hono `route()`의 풀지 못한 앱, `mount()` | `route-coverage:` + 그 접두사 |
| 경로 없이 넘긴 값을 풀지 못했고 타입이 라우터일 수 있음(Express·Koa `use(x)`: 타입을 모르거나 `route`·`routes`·`router`·`stack` 속성이 있음) | `route-coverage:` + 붙인 라우터의 접두사. 라우터 표식이 없는 함수 타입은 넘기는 미들웨어 |
| 핸들러가 프로젝트 밖·해석 불가, 마지막 핸들러가 펼침(`get('/x', ...handlers)`) | usr 없음·순서 없음, `missing-route-usrs:`(체인 전용) |
| 자기 노드를 얻지 못한 인라인 핸들러(계산된 이름 멤버 안), 요청을 넘긴다고 본 미들웨어 | `framework-dispatch-unmodeled:`(체인 전용) |
| 순서를 증명하지 못한 decl | `route-dispatch-order-unknown:` + 템플릿 스코프 |
| 확인하지 않은 주 버전, 모델링하지 않는 서버 프레임워크, symlink·크기 초과(4 MiB)·구문 오류 파일, 구문 중첩이 400단을 넘거나 파싱이 호출 스택을 넘겨 Program에서 뺀 파일·선언, 교환 형식이 금지하는 문자가 든 파일·디렉터리 이름, 컴파일러가 읽지 못한 파일(권한, 걷기 뒤 삭제, 백슬래시가 든 이름), 해석하지 못한 `tsconfig.json`·`jsconfig.json`, 프로젝트 밖을 가리키거나 건너뛰는 디렉터리·symlink 경로를 이름으로 적은 설정 `include`·`files` 항목, 4 MiB를 넘는 compiler 입력, 따라가지 못한 호출 | `route-framework-version-unknown:`, `route-coverage:`(스코프 없음) |
| 사실이 100,000개를 넘음(공유 하위 라우터를 여러 경로에 붙이면 펼친 라우트가 mount 단계마다 곱으로 는다) | 부분 문서 없이 종료 코드 `2`. Hono·Express·Koa는 펼치면서 서로 다른 (method, 앵커, channel) 수를 세어 상한을 넘는 즉시 멈춘다. 같은 사실로 합쳐지거나 사실을 내지 않는(조건부) 등록도 펼친 수가 200,000개(사실 상한의 2배)를 넘으면 멈추며, 이때 문구는 사실 수가 아니라 펼친 등록 수(`more than 200000 route registrations`)를 원인으로 든다. `tsograph graph`는 라우트 핸들러를 진입점으로 표시하지 못하고 그 원인의 `entry-points:`로 알린다. 라우트 없이 mount·미들웨어만 곱으로 느는 트리는 펼친 등록 수가 늘지 않으므로, 펼치며 지나간 레이어(라우트·mount·미들웨어·제공 경로)가 800,000개를 넘으면 같은 방식으로 멈추고 `more than 800000 mounted layers`를 원인으로 든다 |

`tsograph graph`·`reach`·`impact`·`change-impact`는 사실만으로 `route-handler`를 표시한다. 등록을 찾고도 사실로 내지 못한 원인(조건부,
모르는 이름, 따라가지 못한 호출 등)은 `entry-points: some HTTP handlers may lack the route-handler mark: <원인과 건수>`로 옮겨 알린다.
사실이 있는 한계(순서·경로만 모름)와, 그래프가 따로 알리는 파일·설정 한계는 옮기지 않는다.

## 결정(초안·형제 도구와 다른 부분)

- **미들웨어는 요청을 넘긴다고 본다.** `use()`의 프로젝트 함수 중 `next`를 받는 것과 알려진 패키지(cors·helmet·morgan·
  body-parser·express.json…·Hono 내장 미들웨어·Fastify 공식 플러그인 대부분)는 라우트를 만들지 않는다고 본다. 인증 실패 401
  같은 응답은 라우트가 아니기 때문이다. `cors`는 OPTIONS 사전 요청에 직접 응답하지만 isthmus가 OPTIONS 호출을 `options-any`로
  이으므로 판정이 바뀌지 않는다. 목록에 없는 패키지는 응답할 수 있다고 보아 제공 경로로 알린다.
- **`next`를 받지 않는 `use()` 함수는 끝이 열린 라우트다**(`/p`와 `/p/{**}`의 ANY). 다만 모든 응답이 404인 "찾지 못함"
  처리기와 넷 매개변수 오류 처리기는 라우트로 내지 않는다 — 선언 없는 모든 경로를 받는 decl이 되어 누락 호출을 모두 가리기
  때문이다. "찾지 못함" 처리기는 **응답 매개변수에 쓴 상태**가 **모든 종료 경로**에서 404인 함수다(`res.status(404)`·
  `sendStatus(404)`·`writeHead(404)`·`statusCode = 404`·`ctx.status = 404`·`ctx.response.status = 404`·`ctx.throw(404)`).
  이름만 `status`인 다른 객체(`row.status = 404`)와 응답 객체의 하위 객체(`res.locals.status = 404`)는 응답 상태가 아니고,
  `.send(debug ? 'a' : 'b')`처럼 본문 값을 고르는 갈래는 상태를 바꾸지 않는다. 응답 객체는 매개변수 자신, 그 매개변수로 초기화하고
  다시 대입하지 않는 지역 변수(`const out = res`), 응답 객체를 돌려주는 메서드의 결과(`res.type('txt')`, `res.set(…)`,
  `res.cookie(…)`, Node의 `res.setHeader(…)`·`res.on(…)`·`res.once(…)` 같은 헤더·리스너 메서드), Koa의 `ctx.response`·`ctx.res`다.
  문자열 키의 대괄호 접근(`res['status'](404)`)은 점 접근과 같다. 헤더를 보내는 호출(`end`·`send`·`json`·`sendStatus`·
  `writeHead`·`write`·`flushHeaders`, Express의 `redirect`)이 실행되면 그때의 상태가 보낸 상태로
  고정되고(`res.redirect(404, '/gone')`처럼 인자가 둘이면 첫 인자가 상태다), 체인은 안쪽 수신자부터 실행 순서대로 따라간다: `res.status(404).end().status(200)`은 404 처리기이고
  `res.end().status(404)`는 기본 상태로 응답하는 라우트다(Koa의 `ctx.redirect()`는 상태만 정하고 보내지 않는다). `sendFile`·`sendfile`·`download`와 콜백 없는 `render`는 파일·템플릿을 처리한 **뒤에** 보내므로 호출한 자리에서 상태를 고정하지 않는다: 같은 틱에 뒤따라 쓴 상태가 보낸 상태다(`res.sendFile(p); res.status(404)`는 404 처리기). 그런 호출 뒤에 `await`·`yield`(`for await` 반복문과 `await using` 선언 포함)나 나중에 도는 함수 안에서 쓴 상태는 전송보다 먼저인지 모르므로 `route-coverage:`다. 콜백을 준 `render`는 스스로 보내지 않는다. 조건에 따라 404도 내고 다른 상태로도 끝나는 함수는 라우트다. 404를 쓰지만 모든 경로가 그런지 증명하지
  못한 함수(`res.status(found ? 200 : 404)`, 응답 객체를 다른 함수에 넘김, 다시 대입하거나 조건식으로 고른 별칭에 쓴 404,
  무엇을 돌려주는지 모르는 메서드의 결과에 쓴 404(`res.custom().status(404)`), 계산한 키나 `.call`·`.apply`로 쓴 404
  (`res[k](404)`, `res.status.call(res, 404)`), 404를 쓴 함수에서 어느 멤버인지 모르는 호출·대입이 상태를 되돌릴 수 있는 경우
  (`res.status(404)[k](200).end()`), 레이블 건너뛰기, finally의 상태 쓰기)는 선언으로 내지 않고 그 접두사에 `route-coverage:`를 낸다. 404 쓰기가 없어도 스스로 응답하는 자리 없이 `throw`하거나 응답 객체를 다른 함수에 넘기는 함수(`throw new NotFoundError()`, `sendNotFound(res)`)도 상태를 모르므로 같다. 같은 원인의 등록이 여럿이면
  한 문장으로 세고 스코프는 접두사의 합집합이다. 접두사를 증명하지 못한 등록이 섞였을 때만 문서 전체 한계다.
- **인라인 핸들러의 usr는 자기 그래프 노드다.** 호출 인자로 넘긴 화살표·함수 식은 그래프·schema·routes가 같은 규칙으로 id를
  짓는다(`<콜백 식이 속한 스코프 id>.<호출 대상>(<키 인자>)[~n]`). 줄·열 대신 등록 호출의 대상과 경로 리터럴을 써서 무관한
  수정에 흔들리지 않게 했고, 겹치면 소스 순서 번호로 가른다. 그래서 핸들러 안의 relation-use가 같은 id를 갖고, reach가 같은
  파일의 형제 핸들러를 끌어오지 않는다. 담은 노드(모듈 스코프 등)에서 콜백으로 `contains` 간선을 이어 담은 노드에서의 도달과
  콜백 안에서의 역방향 영향이 끊기지 않는다. 계산된 이름 멤버 안처럼 이름을 짓지 못하면(추측하지 않는다) 예전처럼 감싼 id를
  쓰고 `framework-dispatch-unmodeled:`로 알린다.
- **NestJS 순서는 컨트롤러 단위다.** 모듈 순서는 DI 스캔 순서라 정적으로 증명하지 않는다. 컨트롤러가 다르면 같은 템플릿이 겹칠 때
  isthmus가 모호함으로 본다(거짓 가림 없음).
- **기다리지 않은 async 호출**(`boot();`)에서 `await` 뒤에 한 등록은 호출자의 뒤 등록보다 나중일 수 있다. 경계 밖에 앞지를 수 있는
  사건이 있으면 `order`를 싣지 않는다. `await boot()`와 등록을 모두 안에서 끝내는 `main()`은 순서를 그대로 싣는다.
  `Promise.all([boot()])`·`return boot()`는 기다리지 않은 것으로 본다. 복사 mount의 시점도 같은 경계로 판단한다(아래).
- **복사 mount의 시점**: Hono `route()`와 @koa/router 중첩 `use()`는 같은 타임라인 뿌리에서 mount 뒤에 등록한 라우트를 복사하지
  않는다. 다른 모듈의 라우터는 import 때 모듈 전체가 먼저 실행되므로 모두 복사된 것으로 본다. 기다리지 않은 async 함수의 `await`
  뒤 등록은 바깥 흐름이 그 사이에 기다린 적이 없으면 mount보다 늦으므로 뺀다(`boot(); app.route('/s', sub)`). 바깥 흐름도 기다렸거나,
  mount와 등록이 모두 밀렸거나, 언제 도는지 모르는 콜백 안의 등록이면 복사됐는지 정하지 못해 조건부로 둔다.

## 오라클

`experiments/node-routes-oracle/run-oracle.mjs <스크래치>`가 합성 fixture(`fixtures/node/*`)를 스크래치 사본에 npm 레지스트리로
설치하고 실제 프레임워크로 불러와(Hono `app.request`, Express·Koa·NestJS는 127.0.0.1 임시 포트, Fastify `inject`) tsograph 문서가
예측한 핸들러와 실제 응답(핸들러마다 고유한 `h:<이름>` 표식)을 대조한다. 탐침은 사실마다 채운 경로(method 그대로, ANY는
GET·POST·DELETE), 다른 method, 끝 슬래시를 바꾼 경로, 대문자 경로, 그리고 프레임워크 자신의 라우트 표(Hono `app.routes`,
Express·Nest 라우터 스택, @koa/router `stack`, find-my-way `on` 기록)를 채운 경로다. 예측은 isthmus 조인 규칙의 축약(method 먼저,
구체성 또는 group 안 index)이고, 조건부(narrowed)·dynamic 선언만 받는 요청은 받든 안 받든 맞는 것으로 본다.

| fixture | 프레임워크 | 정밀도(정적 사실) | 재현율(실제로 응답한 라우트) | 탐침 |
|---|---|---|---|---|
| `hono-app` | Hono 4.13.12 | 27/27 | 29/29 | 139/139 |
| `hono-loose-app` | Hono 4.13.12 (`strict: false`, `basePath`) | 4/4 | 4/4 | 19/19 |
| `express4-app` | Express 4.22.3 (CommonJS) | 22/22 | 34/34 | 134/134 |
| `express5-app` | Express 5.2.1 (ESM TS) | 14/14 | 13/13 | 67/67 |
| `koa-app` | Koa 3.2.1 + @koa/router 15.7.0 | 18/18 | 18/18 | 90/90 |
| `koa13-app` | Koa 2.16.4 + @koa/router 13.1.1 | 10/10 | 10/10 | 48/48 |
| `fastify5-app` | Fastify 5.12.5 + fastify-plugin 5.1.0 | 27/27 | 29/29 | 149/149 |
| `fastify4-app` | Fastify 4.29.1 (`ignoreTrailingSlash`, `caseSensitive: false`) | 5/5 | 5/5 | 39/39 |
| `nest-app` | NestJS 12.1.2 + platform-express | 13/13 | 18/18 | 71/71 |

기록(`experiments/node-routes-oracle/recorded/*.json`)은 절대 경로·시각 없이 문서의 사실·한계와 탐침 판정을 담는다.
`src/routes/node/oracle-replay.test.ts`가 네트워크 없이 지금 문서가 기록과 같은지, 모든 탐침이 통과했는지 다시 본다. 경로 문법
변환표는 `src/routes/node/node-conformance.test.ts`가 출처와 함께 고정한다(isthmus 벡터 모양, 나중에 `producer:tsograph`로 올릴 수
있다).

## isthmus 검증

isthmus `2954375`(origin/main)의 `check`가 모든 fixture 문서를 받는다(사실 0건 client 문서와 함께 종료 코드 0). Hono 문서에 대해
`/users/me`의 `route-decl-shadowed`(먼저 등록한 `/users/:id`), 없는 경로 호출의 `route-call-without-decl` error, dynamic
`dynamicScope` 안 호출의 `-unverified`를 확인했다. `trace`는 `tsograph reach`로 만든 forward 분석과 함께 Hono·Express·Koa·Fastify·
NestJS 문서를 받아 핸들러 usr로 체인을 만들었고, 모든 fixture의 route usr는 `tsograph reach`의 그래프 노드다.
