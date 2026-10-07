# RCC 내장 AI 에이전트 — PHASE 1 설계

상태: 승인된 방향(2026-10-04). 대상: CC1(`polyon-rcc*` 네임스페이스).
최종 목표: OpenClaw를 RCC의 **기본 내장 에이전트**로 흡수하고, RCC 관리 메뉴에서만 관리하며,
RCC 모니터링·유지보수(이후 확장) 전용 에이전트로 최적화한다.

## 1. 불변 제약
| 제약 | 구현 위치 |
| --- | --- |
| 사용자 대화는 사용자별 격리 | 사용자별 OpenClaw 게이트웨이(`agent-<hash>`), MCP 토큰 = HMAC(master, hash) |
| 쓰기는 K8s 변경 PR만(Gitea, 2인 승인) | MCP 도구는 읽기 + `propose_change`만. 반영은 기존 reconciler |
| 대화는 Supabase에 보관 기간과 함께 저장 | `console.agent_session/agent_message`(+retention purge) |
| Control UI 쓰기·터미널·플러그인 노출 금지 | Control UI는 RCC에 노출하지 않는다. RCC 자체 화면만 제공(`/agent`, `/manage/openclaw/*`) |
| 관리자는 남의 대화 내용을 읽지 않는다 | 관리 API는 메타데이터(건수·시간·토큰·상태)만 반환. 게이트웨이 로그는 마스킹·대화 본문 제외 |

## 2. 아키텍처
```
브라우저 ── /agent, 헤더 패널, "에이전트에게 묻기"
   │ (Supabase 세션 JWT, /api/agent/* SSE)
polyon-rcc-backend (agent-api.js)
   ├─ 사용자 경로: user → 사용자 게이트웨이(polyon-rcc-agent/agent-<hash>) → rccops MCP(토큰 바인딩)
   ├─ 시스템 경로: 스케줄러 → rcc-system-agent 게이트웨이 → rccops MCP(시스템 토큰, 읽기 전용)
   ├─ Supabase: 세션/메시지/증거/제안/정책/감사/시스템 보고서
   └─ 알림: notification API(시스템 점검 경고·위험)
rcc-ops-mcp (polyon-rcc-agent) ── K8s 읽기 SA + propose_change → Gitea PR
```
- 게이트웨이는 신뢰 프록시 인증으로 백엔드만 호출할 수 있고, NetworkPolicy가 ingress를 백엔드로 제한한다.
- 스트리밍: 백엔드 SSE(`session/runtime/delta/evidence/proposal/error/done`), nginx `proxy_buffering off`.

## 3. 구성요소
> **2026-10-07 내비게이션 변경(현행):** 1단 사이드바 **AI 에이전트**는 OpenClaw 관리 메뉴(`/agent/*`: OpenClaw 콘솔(기본) · 개요 · LLM · API 키 · 게이트웨이 · 시스템 에이전트 · 스킬 · 도구 · 세션 · 사용량 · 감사 · 보존 정책 · 버전 · 상태)다. 대화창은 헤더 **AI 에이전트** 버튼의 오른쪽 패널뿐이며 전체 화면 `/agent` 대화 페이지는 없어졌다. 예전 `/manage/openclaw/*`·`/manage/agent`는 `/agent/*`로 넘어간다. 아래 1–2항의 `/agent` 전체 화면·`/manage/openclaw` 서술은 PHASE 1 당시 기록이다.

1. **채팅 UX(웹)** — 루트 스토어 `AgentChatStore`(대화 상태 단일화)를 헤더 패널과 전체 화면 `/agent`가 공유.
   - 사이드바 "AI 에이전트"(health OK일 때), 헤더 아이콘에 글자 라벨, 검색은 "AI 에이전트 대화"(/agent)와 "OpenClaw 관리"(/manage/openclaw)로 분리. 관리 화면은 관리 → OpenClaw 관리 그룹(8개 하위 화면).
   - "에이전트에게 묻기": K8s 리소스 상세(Pod/Service 등 전 리소스)·진단 카드·알림 화면에서 `/agent?ask=<문맥>`으로 이동해 입력창을 미리 채운다(자동 전송하지 않음).
2. **관리 → AI 에이전트 탭** — 개요 / LLM / 게이트웨이 / 시스템 에이전트 / 스킬·도구 / 세션·제안 / 사용량·감사 / 보관.
   - 게이트웨이: 사용자 게이트웨이 목록(해시만, 이메일 비노출), 상태·리소스·이미지·config digest, 정리된 설정(비밀값 제거),
     허용 도구, MCP 상태, 최근 로그(마스킹, 최대 200줄), 시작(scale 1)·중지(scale 0)·재시작(rollout).
3. **RCC 운영 스킬 팩** — `backend/agent-skills/<name>/SKILL.md`(저장소 버전 관리, frontmatter `version`, 백엔드 이미지에 포함).
   백엔드가 공용 ConfigMap `polyon-rcc-agent/polyon-agent-skills`로 게시하고, 각 게이트웨이는 켠 스킬만 `/rcc-skills`에 **읽기 전용** 마운트
   (버전 산출물·롤링 기준). 모델에는 켠 스킬 본문을 게이트웨이 `AGENTS.md`(부트스트랩 컨텍스트)에 넣어 전달한다.
   OpenClaw 스킬 로더는 fs `read` 도구가 필요하므로 쓰지 않는다(`agents.defaults.skills=[]`, `read`/`group:fs`/exec 거부 유지;
   CC1 실측: `skills_read`는 존재하지 않는 도구로 무시됨). 스킬 팩 digest가 바뀌면 게이트웨이가 다음 대화에서 갱신된다.
   스킬: rcc-architecture, rcc-health-check, rcc-pod-failure, rcc-cert-disk-backup, rcc-post-deploy-verify, rcc-rollback-proposal.
4. **시스템 에이전트** — 상시 1개 게이트웨이 `polyon-rcc-agent/rcc-system-agent`(사용자 게이트웨이와 같은 매니페스트 빌더,
   주체 = 고정 시스템 UUID). 도구는 읽기 전용만(`propose_change` 제외: 설정·MCP toolFilter에서 빠지고, 백엔드도 시스템 턴의 제안을 403으로 거부).
   - 스케줄: 백엔드 스케줄러(OpenClaw cron은 `group:automation` 거부 유지). 기본 60분, 관리자 설정 15–1440분.
   - 결과: `console.agent_system_report`에 저장(상태 ok/warn/critical/failed, 요약, 발견 사항, 모델, 도구 호출 수).
     warn 이상이면 RCC 알림 생성(Supabase `audit.event`, actor_type `system` → 헤더 알림함, console-admins 대상).
   - 관리자 제어: 켜기/끄기, 주기, 모델(LLM 설정 모델 중 선택), "지금 점검".

## 4. 권한
| 동작 | 권한 |
| --- | --- |
| 대화(/agent, 패널, 묻기) | `console.agent.use` |
| 관리 화면 조회/설정, 게이트웨이 제어, 시스템 에이전트 제어, 스킬 on/off | `console.agent.admin` + AAL2(step-up) |
| 변경 제안 승인 | `console.agent.approve`(2인, 제안자 본인 제외) |
| 게이트웨이 로그 | 컨트롤러 Role에 `pods/log`(get) 추가 — `polyon-rcc-agent` 네임스페이스 한정 Role |
| 시스템 게이트웨이 MCP | 읽기 도구만(toolFilter), 시스템 토큰은 사용자 토큰과 다른 HMAC 도메인 |

## 5. 데이터 모델(Supabase `console` 스키마, 추가분)
- `agent_policy`(기존) + `enabled_skills text[]`, `system_enabled bool`, `system_interval_minutes int(15–1440)`, `system_model text`, `system_report_retention_days int` — 마이그레이션 `0036_rcc_agent_phase1.sql`(deploy-cc1.sh가 0035 다음에 적용).
- `agent_system_report(id, trigger, status running|ok|warn|critical|failed, summary, findings jsonb, report, model, session_id, tool_calls, duration_ms, notified, started_at, finished_at)` —
  기본 보관 90일(스케줄러가 정리), 백엔드 역할만 접근(authenticated 불가), 관리 API로만 조회. 시스템 세션은 고정 시스템 주체로 저장되어 사용자 대화와 분리.
- 사용자 대화 테이블(기존)은 변경 없음. 관리자 조회는 집계 뷰/메타데이터만.

## 6. UI 요약
- `/agent`: 좌측 세션 목록(새 대화·삭제), 우측 대화(스트리밍, 근거/변경 제안 구분), 상단 상태(런타임·모델), `?ask=` 프리필.
- 헤더: 'AI 에이전트' 버튼 / Ctrl·⌘+J → 오른쪽 도킹 패널(`os-agent-dock`, 셸 `.content-container`의 마지막 열, 340–920px, 기본 400px, 900px 이하 겹침). 상태는 `rcc.agentDock.v1.<user>`(localStorage).
- 관리 → OpenClaw 관리 → **OpenClaw 콘솔**(`/manage/openclaw/console`): Control UI iframe(`/api/agent/console/<system|me>/<view>`), 백엔드 `agent-console.js` 프록시(HTTP+WS, 서명 쿠키, 매 요청 권한·AAL2·Origin 확인), nginx `^~ /api/agent/console/` WS upgrade.

| Control UI 화면 | 시스템 게이트웨이(read) | 내 게이트웨이(read+write) |
|---|---|---|
| Settings → Agents / Models / MCP / About | 읽기 | 읽기 |
| Sessions · Usage · Activity · Logs · Skills | 읽기 | 읽기 |
| Chat | 기록 읽기, 전송 불가 | 전송 가능(본인 대화만) |
| 저장(agents.update, config.*) · 설치 · exec · 채널 연결 | 거부 | 거부 |
- 관리: 위 탭 구성. 대화 본문은 어떤 관리 탭에도 나타나지 않는다.

## 7. 증분 배포 순서
1) 채팅 메뉴·페이지·묻기 → 2) 관리 탭 골격 + 게이트웨이 탭(+pods/log Role) → 3) 스킬 팩 → 4) 시스템 에이전트 + 예약 점검.
각 증분은 계약 테스트 → 전체 테스트 → 커밋·push → 스냅샷 → CC1 배포 → 검증 순으로 진행한다.
