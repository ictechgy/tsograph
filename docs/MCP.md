# MCP 서버 (`tsograph mcp`)

`tsograph mcp`는 9개 그래프 도구 공통 MCP 규격(v1)을 따르는 읽기 전용 stdio JSON-RPC 2.0 서버다.

## 실행

```bash
# 라이브 프로젝트 분석 모드 (기본: 현재 작업 디렉터리)
tsograph mcp --project /path/to/project

# 사전 생성한 스냅샷 질의 모드
tsograph mcp --graph-file /path/to/graph.json
```

클라이언트 설정 예시:

```json
{
  "mcpServers": {
    "tsograph": {
      "command": "tsograph",
      "args": ["mcp", "--project", "/path/to/project"]
    }
  }
}
```

## 프로토콜 및 응답

- Transport: stdio newline-delimited JSON-RPC 2.0 (라인 상한 1 MiB)
- 지원 프로토콜 버전: `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`
- 응답 형식: `content[0].text`(JSON 문자열)와 `structuredContent`(동일 JSON 객체) 이중 출력

## 제공 도구

| 도구 | 설명 | 필수 인자 |
|---|---|---|
| `summary` | 프로젝트 또는 스냅샷 요약 (`nodeCount`, `edgeCount`, `graphRevision`, `limitations`) | 없음 |
| `query` | 대상 심볼 ID의 정방향 의존성 탐색 (`tsograph reach`) | `target` |
| `impact` | 대상 심볼 ID들의 역방향 영향 탐색 (`tsograph impact`) | `symbols[]` |
| `change_impact` | Git `base`/`head` 또는 작업 트리 변경 영향 (`--project` 모드 전용) | `base` |
| `routes` | HTTP `route-decl`/`route-call` 사실 추출 (`--project` 모드 전용) | `role` (`server`\|`client`) |
| `schema` | 영속성 `relation-use` 사실 추출 (`--project` 모드 전용) | 없음 |
