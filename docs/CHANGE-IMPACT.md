# 실제 변경 분석

`tsograph change-impact --project . --base main`은 Git 커밋과 현재 작업 트리(추적 파일·무시하지 않은 미추적 파일)를
비교한다. `--head HEAD`를 함께 주면 두 커밋만 비교한다. 프로젝트 루트는 Git 저장소 루트여야 한다.
Git 2.45 이상과 이미 로컬에 있는 객체가 필요하다. fetch·checkout·패키지 설치·대상 코드 실행은 하지 않는다.

```sh
tsograph change-impact --project . --base HEAD~1 --head HEAD > ../change.json
tsograph change-impact --project . --base HEAD --max-depth 8 --max-reached 500 > ../working-change.json
```

출력 `tsograph-change-impact` v1은 `before`와 `after`에 각각 입력 출처, 실제 파일 바이트의 SHA-256,
변경 파일의 seed 이유, 미매핑 파일, 기존 `language-traversal` 문서와 검토 후보를 담는다. 삭제·이름 변경의
이전 호출자는 before에 남는다. 경로의 `via`는 해당 시점 안에서만 잇는다. 두 그래프의 간선을 합치지 않는다.
정확히 같은 바이트의 삭제/추가 파일은 rename 후보로 연결한다. 줄바꿈 필터로 바이트가 바뀐 파일도 변경으로 본다.

현재 정밀도는 파일 단위다. 변경 파일의 모든 선언을 seed로 선택하며 tsconfig/package 설정 변경은 전체 그래프를
선택할 수 있다. 따라서 같은 파일의 무관한 선언·테스트가 과하게 포함될 수 있다. seed·도달 경로·기존 진입점 표식은
검토 근거이며 실제 실패 예측이나 테스트 생략 허가가 아니다. `status`는 항상 `incomplete`다. 빈 결과도 안전 판정이 아니다.

깊이·출력 행 제한과 기존 미해석 호출/한계는 각 순회 문서에 유지한다. 캡처는 20,000파일, 파일당 4 MiB, 총 128 MiB
상한이며 초과 시 부분 문서를 내지 않고 종료 코드 2다. 파일당 상한을 넘는 파일이 컴파일러가 읽지 않는 종류(자산·바이너리 등
`.ts`·`.js` 계열·`.json`·`.prisma`·`.yaml`이 아닌 파일)면 실패하지 않는다: 바이트를 싣지 않고 `omittedFiles`에 세며, 양쪽의 Git blob
id를 비교해 달라졌으면 `changes`에 `content: "omitted"`로 싣는다(작업 트리 쪽 id는 파일을 흘려 읽어 계산하므로 clean 필터·줄바꿈
변환이 걸린 파일은 변경으로 보일 수 있다). 컴파일러가 읽는 파일이 상한을 넘으면 빼고 분석할 수 없어 예전처럼 거부한다.
Windows에서 만들 수 없는 이름(`con`·`aux`·`nul`·`com1` 같은 예약 이름, `.`이나 공백으로 끝나는 이름, `:`·역슬래시)과 `.git`·`..`
경로 요소가 있는 tree도 거부한다. 실패 문구는 원인(`change capture failed: capture per-file byte budget exceeded` 등)을 그대로
알리고 경로 원문과 git 출력은 싣지 않는다. 예상하지 못한 내부 예외는 입력 실패로 뭉치지 않고 내부 오류로 보고한다. Git 파일 이름은 UTF-8이어야 한다. 잘못된 byte를 U+FFFD로 바꿔 다른 파일과 합치지 않고 입력 오류 2로 거부하며, 원래 유효한 U+FFFD·선두 BOM 이름은 그대로 보존한다. 보고서 상한은 16 Mi 문자다. `cost`는 캡처 준비와 전체 분석 시간을
포함한다. 이 비용과 fixture의 누락/과잉 후보를 실제 앱 전체의 정확도로 일반화하지 않는다.

무시된 파일·symlink·submodule은 캡처하지 않는다. sparse checkout이 펼치지 않은 파일(`git ls-files -t`의 `S`,
skip-worktree)은 작업 트리에 없어도 삭제로 보지 않고 인덱스의 blob을 읽는다. 작업 트리에서 실제로 지운 추적 파일은 삭제다.
작업 트리 파일은 경로 요소마다 symlink가 아닌지 확인한 뒤 `O_NOFOLLOW | O_NONBLOCK`으로 열고, 연 핸들이 확인한 것과 같은
일반 파일일 때만 읽는다. compiler가 캡처 밖의 실제 설정·소스·타입 선언을 읽어야 하면
내용 신원을 보장할 수 없어 종료 코드 2로 거부한다. 도구와 함께 설치된 TypeScript SDK는 도구 환경으로 허용한다.
캡처를 실체화한 임시 디렉터리의 조상에 있는 `node_modules`(예: `$TMPDIR/node_modules/@types`)는 분석 대상과 무관하므로
거부하지 않고 없는 것으로 본다.

git은 프로젝트 밖(그리고 현재 디렉터리 밖 — 현재 디렉터리가 파일 시스템 루트 `/`·`C:\`일 때만 예외다. 그 밖의 현재
디렉터리는 실행 중인 Node를 담고 있어도 그 아래의 git을 고르지 않는다)의 절대 PATH 항목에서만 고른다. 호출마다 상속된 `GIT_*`를 지우고 `GIT_ALLOW_PROTOCOL=""`·`GIT_CONFIG_NOSYSTEM=1`·
`GIT_CEILING_DIRECTORIES`·`-c protocol.allow=never`·`-c core.hooksPath=/dev/null`·`-c core.fsmonitor=false`를 주며,
`rev-parse --show-toplevel`이 `--project`와 같은 디렉터리인지 확인한다(하위 디렉터리의 빈 `.git`으로 부모 저장소를 쓰지 않는다).
blob은 `ls-tree`·`ls-files`가 돌려준 id만 stdin으로 넘기는 `git cat-file --batch` 한 번으로 읽고, before·after가 공유하는 id는
다시 읽지 않는다. git 호출 하나는 60초, 캡처 하나는 120초 안에 끝나야 하며 넘으면 SIGKILL로 끊고 종료 코드 2다.
캡처 상한은 git 호출뿐 아니라 작업 트리 파일을 읽고 해시하는 동안과 캡처를 돌려주기 직전에도 확인한다.
이전 시점의 외부 의존성은 설치하지 않으므로 각 snapshot의 `limitations`를 읽어야 한다. 선언 없는 설정/API/DB 계약 변경은
`unmappedFiles`에 남을 수 있고 그 런타임 영향은 알 수 없다. 작업 트리는 두 번 읽어 내용이 같을 때만 분석하지만
(`contentDigest`는 실은 파일의 경로·바이트와, 바이트를 싣지 않은 큰 파일의 경로·Git blob id를 함께 해시한다)
파일 시스템의 원자적 snapshot은 아니다. 분석 뒤 새 편집은 새로 분석해야 한다.

기존 `impact <id> --project ...`와 `--graph-file`은 한쪽 그래프 탐색 형식 그대로다. 새 보고서를 기존 Isthmus
`language-traversal` 입력으로 직접 보내지 않는다. 필요한 시점의 `before.traversal` 또는 `after.traversal`을
해당 시점의 bridge facts와 함께 사용해야 한다. 이 도구는 자체 MCP 서버를 제공하지 않으며 CLI JSON을 소비하는
adapter는 전체 보고서의 출처·한계를 보존해야 한다.

## 선택적 HTTP 데이터 계약

`tsograph openapi api.yaml --service api --data-contracts`는 각 route-contract에 `dataContract` v1을 추가한다.
기본 출력은 그대로여서 기존 strict 소비자와 호환된다. 새 옵션은 호환되는 Isthmus의 `diff --http --contracts`와 쓴다.
inline body의 최상위 primitive 속성과 operation 수준 query/header의 명시적 type/nullable/required만 관찰한다.
body 경로는 `/[상태코드/]media-type/property` 형식의 JSON Pointer escaping을 쓴다. 필드는 최대 512개,
경로는 UTF-16 1,024자로 제한한다. `$ref`, 중첩 object, array, 조합/union 타입, path-level parameter, 직렬화 및
validation 조건은 limitation에 남긴다. 미지원 부분을 호환이라고 판정하지 않는다.
같은 위치·경로의 중복 정의는 모두 빼고 모호성 한계를 남기며, 참조된 requestBody/response의 sibling content도 추측하지 않는다.
