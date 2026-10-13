# OpenClaw Control UI → RCC 네이티브 화면 대응표

> 자동 생성 문서 — `node scripts/gen-openclaw-native-ui.mjs` (원본: `src/app/pages/openclaw/oc-catalog.ts`). 직접 고치지 마세요.

- 대상: OpenClaw 2026.10.2 (b8952d4) 고정 이미지(`ghcr.io/openclaw/openclaw@sha256:904a62cb9502358de9a…`)의 Control UI 라우트 58개 + RCC 전용 화면 목록
- 화면 59개 = 네이티브 구현 43개 + 잠금(화면은 표시, 사유 카드) 16개 — 빠진 화면 없음(계약 테스트 `rcc-openclaw-native-ui.test.js`)
- 구현: Angular 22 + Clarity(RCC 디자인 시스템), 1단 `AI 에이전트` 진입 링크 + 2단 OpenClaw 원본 그룹·순서·SVG 아이콘 메뉴(Angular/Clarity, 운영·RCC 관리는 별도 그룹) + 네이티브 콘텐츠
- 호출 경로: 브라우저 → `POST /api/agent/console/session`(RCC 세션 + console.agent.admin; 중요 변경은 AAL2, HttpOnly 쿠키 티켓) → `wss://…/api/agent/console/<system|me>`(RCC 정책 중계: A/B/C 검사, 한국어 잠금 사유, 플러그인 공급망 검사, `agent_config_revision`/`agent_audit_event` 감사, 시스템 에이전트 PVC 저장) → OpenClaw 게이트웨이 프로토콜 v4(기기 서명)
- 설정 편집: `config.schema`(게이트웨이 단일 원본)로 폼을 그리는 스키마 기반 편집기. 키마다 A/B/C 표시, C는 입력 잠금, 저장은 `config.patch`(JSON Merge Patch)
- 설정 키 1684개 전부 도달 가능(`oc-schema.spec.ts`), 최상위 키 45개 전부 설정 섹션에 배정(전체 설정(일반)은 전체 트리)
- 세션: 목록·메타데이터만(대화 본문은 관리자도 열지 않음). 대화는 RCC 오른쪽 AI 대화 패널(변경 없음)
- 메서드 표기: `허용` / ~~`잠김`~~🔒 (시스템 게이트웨이 RCC 정책 기준, 잠긴 메서드는 화면에서 버튼 비활성 + 한국어 사유)

분류: **A** A 편집 · **B** B RCC 정책 · **C** C 잠금 · **R** 읽기 전용 · **M** 혼합(A/B/C)

## 주 메뉴(2단 AI 에이전트 → OpenClaw)

| 화면 | Control UI 경로 | RCC 경로 | 분류 | 상태 | 게이트웨이 메서드 | 설정 루트 / 비고 |
|---|---|---|---|---|---|---|
| 대시보드 | `/dashboard` | `/agent/oc/dashboard` | R | 구현 | `health` `status` `system.info` `diagnostics.lanes` `models.list` `cron.status` `usage.status` `agents.list` |  |
| 에이전트 | `/agents` | `/agent/oc/agents` | M | 구현 | `agents.list` `agent.identity.get` `agents.files.list` `agents.files.get` `agents.files.set` `agents.update` `tools.catalog` | 이름·이모지·페르소나 파일(SOUL·IDENTITY·USER·TOOLS·MEMORY.md)은 A, AGENTS.md는 RCC 관리, 에이전트 추가·삭제는 C |
| 세션 | `/sessions`<br>`/settings/sessions` | `/agent/oc/sessions` | M | 구현 | `sessions.list` `sessions.catalog.list` `sessions.reset` `sessions.compact` `sessions.delete` `sessions.patch` | 목록·메타데이터만 표시(대화 본문은 열지 않음 — 관리자도 다른 사용자의 대화 내용을 읽지 않음). 초기화·압축·삭제는 감사 기록 |
| 활동 | `/activity` | `/agent/oc/activity` | R | 구현 | `sessions.list` `artifacts.list` `audit.run.inspect` | 최근 실행·세션 활동 메타데이터(본문 제외) |
| 자동화(크론) | `/automations`<br>`/cron` | `/agent/oc/automations` | B | 구현 | `cron.list` `cron.status` `cron.get` `cron.runs` `cron.add` `cron.update` `cron.remove` `cron.run` | 작업은 agentTurn/systemEvent · 세션 전달만, 모델 rcc/* (명령·스크립트·웹훅·외부 채널 불가) |
| 플러그인(마켓플레이스) | `/plugins` | `/agent/oc/plugins` | B | 구현 | `plugins.catalog.browse` `plugins.catalog.categories` `plugins.catalog.get` `plugins.inspect` `plugins.list` `plugins.install` `plugins.uninstall` `plugins.setEnabled` `plugins.skills.read` `tools.catalog` | ClawHub 카탈로그(공식·ClawHub)만, 버전 고정·egress/채널/MCP/보안 검사, 이름·버전 감사 기록 |
| 스킬 | `/skills` | `/agent/oc/skills` | M | 구현 | `skills.status` `skills.search` `skills.detail` `skills.install` `skills.update` `skills.library.list` `skills.library.read` `skills.library.save` `skills.library.mutate` `skills.securityVerdicts` | ClawHub 설치(B, 감사), 켜기/끄기(A), 의존 바이너리 설치(C) |
| 스킬 워크숍 | `/skills/workshop` | `/agent/oc/skills/workshop` | A | 구현 | `skills.proposals.list` `skills.proposals.inspect` `skills.proposals.evaluate` `skills.proposals.apply` `skills.proposals.reject` `skills.proposals.requestRevision` `skills.proposals.quarantine` `skills.workshop.read` |  |
| 승인 | `/settings/approvals` | `/agent/oc/approvals` | R | 구현 | `approval.history` `exec.approval.list` `exec.approval.grants.list` `plugin.approval.list` `openclaw.approval.list` | 조회만 — 승인 처리(허가)·허용 목록 철회는 C |
| 사용량 | `/usage` | `/agent/oc/usage` | R | 구현 | `sessions.usage` `usage.status` `sessions.usage.timeseries` |  |
| 로그 | `/logs` | `/agent/oc/logs` | R | 구현 | `logs.tail` |  |
| 시스템 · 환경 | `/systems` | `/agent/oc/systems` | R | 구현 | `environments.list` `node.list` `system.info` |  |
| 설정 | `/settings` | `/agent/oc/settings` | M | 구현 | — | 설정 섹션 목록 |
| 전체 화면 목록 | (RCC 전용) | `/agent/oc/screens` | R | 구현 | — | RCC 전용: 모든 Control UI 화면과 커버리지 |

## 설정 섹션(/agent/oc/settings/*)

| 화면 | Control UI 경로 | RCC 경로 | 분류 | 상태 | 게이트웨이 메서드 | 설정 루트 / 비고 |
|---|---|---|---|---|---|---|
| 전체 설정(일반) | `/settings/general`<br>`/config` | `/agent/oc/settings/general` | M | 구현 | `config.get` `config.schema` `config.schema.lookup` `config.patch` | `(전체)` — 게이트웨이 설정 스키마 전체(약 1,550개 키)를 트리·검색으로 편집. 키마다 A/B/C 표시 |
| 에이전트 설정 | `/settings/agents` | `/agent/oc/settings/agents` | M | 구현 | `config.get` `config.schema` `config.patch` `agents.list` `agents.update` `agents.files.list` `agents.files.get` `agents.files.set` | `agents.ownership` `agents.list` `agents.entries` |
| 에이전트 기본 설정 | `/settings/ai-agents`<br>`/ai-agents` | `/agent/oc/settings/ai-agents` | M | 구현 | `config.get` `config.schema` `config.patch` `tools.catalog` | `agents.defaults` `session` `tools` |
| 모델 | `/settings/model-providers`<br>`/model-providers` | `/agent/oc/settings/model-providers` | M | 구현 | `models.list` `models.authStatus` `config.get` `config.patch` | `models` `auth` — RCC 단일 제공자(rcc): 모델 목록은 B(LLM 정책 동기화), 키·로그인·프로브는 C(LLM · API 키 페이지) |
| 모델 설정 마법사 | `/settings/model-setup`<br>`/model-setup` | `/agent/oc/settings/model-setup` | C | 잠금(표시) | ~~`openclaw.setup.detect`~~🔒 ~~`openclaw.setup.verify`~~🔒 `agents.update` | 설정 마법사는 RCC 프로비저닝이 소유합니다. 모델·키는 AI 에이전트 → LLM · API 키에서 바꿉니다. |
| 커뮤니케이션 | `/settings/communications`<br>`/communications` | `/agent/oc/settings/communications` | M | 구현 | `config.get` `config.patch` | `messages` `transcripts` `tts` |
| 채널 | `/settings/channels`<br>`/channels` | `/agent/oc/settings/channels` | C | 잠금(표시) | `channels.status` `channels.pairing.list` `plugins.list` ~~`wizard.next`~~🔒 ~~`wizard.cancel`~~🔒 | `channels` `surfaces` `broadcast` — 외부 메신저 채널은 대화가 밖으로 나가는 경로라 영구 잠금(상태 조회만) |
| 음성 대화 | `/settings/talk` | `/agent/oc/settings/talk` | B | 구현 | `talk.catalog` `voicewake.get` `config.get` `config.patch` | `talk` |
| 검색 | `/settings/search` | `/agent/oc/settings/search` | B | 구현 | `webSearch.status` ~~`webSearch.test`~~🔒 `config.get` `config.patch` | `tools.web` |
| 메모리 | `/settings/memory` | `/agent/oc/settings/memory` | M | 구현 | `doctor.memory.status` `memory.search` `config.get` `config.patch` | `memory` |
| MCP | `/settings/mcp`<br>`/mcp` | `/agent/oc/settings/mcp` | M | 구현 | `config.get` `config.patch` | `mcp` |
| 스킬 설정 | `/settings/skills` | `/agent/oc/settings/skills` | M | 구현 | `skills.status` `skills.update` `config.get` `config.patch` | `skills` |
| 플러그인 설정 | `/settings/plugins` | `/agent/oc/settings/plugins` | B | 구현 | `plugins.list` `plugins.setEnabled` `plugins.uninstall` `config.get` `config.patch` | `plugins` |
| 자동화 설정 | `/settings/automation`<br>`/automation` | `/agent/oc/settings/automation` | M | 구현 | `config.get` `config.patch` `commands.list` | `cron` `commands` `hooks` `bindings` |
| 개인정보 보호 및 보안 | `/settings/security` | `/agent/oc/settings/security` | C | 잠금(표시) | `config.get` | `security` `approvals` |
| 비밀 정보 | `/settings/secrets` | `/agent/oc/settings/secrets` | C | 잠금(표시) | `secrets.store.list` ~~`secrets.store.set`~~🔒 ~~`secrets.store.delete`~~🔒 | `secrets` — 비밀은 K8s Secret + SecretRef로만(목록 조회만, 값·쓰기 불가) |
| 화면 설정 | `/settings/appearance`<br>`/appearance` | `/agent/oc/settings/appearance` | A | 구현 | `themes.list` `themes.get` `themes.set` `config.get` `config.patch` | `ui` |
| 프로필 | `/settings/profile`<br>`/profile` | `/agent/oc/settings/profile` | M | 구현 | `users.self` `users.list` `users.setDisplayName` `users.prefs.get` `users.prefs.set` ~~`users.authConnect.catalog`~~🔒 `users.github.status` | 표시 이름은 A, 외부 계정 연결(GitHub·모델 계정)은 C |
| 알림 | `/settings/notifications` | `/agent/oc/settings/notifications` | C | 잠금(표시) | ~~`push.web.vapidPublicKey`~~🔒 ~~`push.web.subscribe`~~🔒 ~~`push.web.preferences.get`~~🔒 | 웹 푸시는 외부 푸시 서비스 egress라 잠금. RCC 알림은 헤더 알림(종)으로 받습니다. |
| 게이트웨이 연결 | `/settings/connection` | `/agent/oc/settings/connection` | R | 구현 | `connect` `health` `status` | RCC 프록시 경로 + 서명 쿠키 티켓 + 기기 서명으로 고정 |
| 기기 · 노드 | `/settings/devices`<br>`/nodes` | `/agent/oc/settings/devices` | M | 구현 | `device.pair.list` `node.list` `node.pair.list` ~~`device.pair.remove`~~🔒 ~~`device.token.revoke`~~🔒 ~~`node.pair.remove`~~🔒 | `gateway.nodes` — 목록 조회(R). 페어링 승인·삭제·토큰 회전은 원격 실행 대상 변경이라 C |
| 이 기기 | `/settings/device` | `/agent/oc/settings/device` | R | 구현 | `connect` | 이 브라우저의 기기 신원(RCC가 자동 등록, 관리자 범위 상한) |
| 기기 권한 | `/settings/device/permissions` | `/agent/oc/settings/device-permissions` | C | 잠금(표시) | ~~`device.scopes.requestUpgrade`~~🔒 ~~`device.scopes.waitUpgrade`~~🔒 | 기기 권한 상승 요청은 영구 잠금입니다(범위는 RCC가 정한 상한으로 고정). |
| 클라우드 워커 | `/settings/cloud-workers` | `/agent/oc/settings/cloud-workers` | C | 잠금(표시) | `environments.list` ~~`environments.prepare`~~🔒 ~~`environments.destroy`~~🔒 ~~`crabbox.images.list`~~🔒 `projects.list` | `cloudWorkers` — 원격 클라우드 워커 = 외부 컴퓨트·코드 실행이라 영구 잠금입니다. |
| 인프라 | `/settings/infrastructure`<br>`/infrastructure` | `/agent/oc/settings/infrastructure` | C | 잠금(표시) | `config.get` | `gateway` `browser` `nodeHost` `discovery` `acp` `proxy` |
| 실험실 | `/settings/labs` | `/agent/oc/settings/labs` | M | 구현 | `config.get` `config.patch` | `agents.defaults.experimental` `tools.toolSearch` `tools.codeMode` `desktop` `gateway.controlUi.experimental` |
| 고급 | `/settings/advanced` | `/agent/oc/settings/advanced` | M | 구현 | `config.get` `config.patch` | `$schema` `storage` `meta` `env` `wizard` `diagnostics` `logging` `telemetry` `accessGroups` `worktreeRoot` `worktreeAcceleration` `attachments` |
| 업데이트 | `/settings/updates` | `/agent/oc/settings/updates` | R | 구현 | `update.status` ~~`update.run`~~🔒 ~~`update.runs.get`~~🔒 | `update` — 이미지는 digest 고정 — 업데이트 실행은 RCC 배포 파이프라인만(C) |
| 정보 | `/settings/about` | `/agent/oc/settings/about` | R | 구현 | `system.info` `status` |  |
| Lobsterdex | `/settings/lobsterdex`<br>`/lobsterdex` | `/agent/oc/settings/lobsterdex` | R | 구현 | — | Control UI의 장식용 마스코트 도감(설정·데이터 없음). RCC에서는 정보만 표시합니다. |

## 기타 화면(/agent/oc/<id>)

| 화면 | Control UI 경로 | RCC 경로 | 분류 | 상태 | 게이트웨이 메서드 | 설정 루트 / 비고 |
|---|---|---|---|---|---|---|
| 채팅 | `/chat` | `/agent/oc/chat` | R | 구현 | `chat.history` `chat.send` `sessions.resolve` | RCC 오른쪽 AI 대화 패널(헤더 AI 에이전트 버튼)이 대화 화면입니다. |
| 새 세션 | `/new` | `/agent/oc/new` | R | 구현 | `sessions.create` `projects.list` | 새 대화는 RCC 오른쪽 AI 대화 패널에서 시작합니다. |
| 터미널 | `/terminal` | `/agent/oc/terminal` | C | 잠금(표시) | ~~`terminal.attach`~~🔒 ~~`terminal.list`~~🔒 ~~`terminal.close`~~🔒 ~~`terminal.upload`~~🔒 | 터미널(셸 실행)은 영구 잠금입니다(gateway.terminal.enabled=false). |
| 사용자 대시보드 | `/dashboards` | `/agent/oc/dashboards` | C | 잠금(표시) | ~~`dashboards.list`~~🔒 ~~`board.widget.appView`~~🔒 | 사용자 지정 대시보드 위젯은 플러그인 UI 코드를 실행하므로 잠금입니다. 상태는 대시보드 화면에서 봅니다. |
| 관리 도우미(Custodian) | `/custodian` | `/agent/oc/custodian` | C | 잠금(표시) | ~~`openclaw.chat`~~🔒 ~~`openclaw.chat.history`~~🔒 ~~`openclaw.changes.list`~~🔒 | 게이트웨이 자체 설정을 대화로 바꾸는 도우미는 RCC 정책·감사를 우회하므로 잠금입니다(설정은 RCC 설정 화면에서). |
| 회의 기록 | `/meetings` | `/agent/oc/meetings` | R | 구현 | `transcripts.status` `transcripts.summarize` | 녹취 상태 조회(R). 외부 회의 녹취 연결은 잠금 |
| 앱 | `/apps` | `/agent/oc/apps` | R | 구현 | `plugins.uiDescriptors` `plugins.controlUi.list` | 플러그인이 기여한 UI 목록(읽기). 사용자 지정 플러그인 UI 실행은 잠금(gateway.controlUi.experimental.customPlugins=false) |
| 포털 | `/portals` | `/agent/oc/portals` | C | 잠금(표시) | `portal.list` ~~`portal.close`~~🔒 `environments.status` | 포털(로컬 포트 공개)은 게이트웨이 노출면이라 잠금입니다. |
| 작업 보드 | `/workboard` | `/agent/oc/workboard` | C | 잠금(표시) | `board.get` `board.data.read` ~~`board.action`~~🔒 ~~`board.event`~~🔒 | 세션 작업 보드는 위젯 동작(board.action) 실행 표면이라 잠금입니다. 세션 목록은 세션 화면에서 봅니다. |
| 워크트리 | `/worktrees`<br>`/settings/worktrees` | `/agent/oc/worktrees` | C | 잠금(표시) | ~~`worktrees.list`~~🔒 ~~`worktrees.remove`~~🔒 ~~`worktrees.gc`~~🔒 ~~`worktrees.restore`~~🔒 | git 워크트리 = 파일시스템 쓰기라 RCC에서 사용하지 않습니다. |
| 메모리 가져오기 | `/memory-import`<br>`/settings/memory-import` | `/agent/oc/memory-import` | C | 잠금(표시) | ~~`migrations.memory.plan`~~🔒 ~~`migrations.memory.apply`~~🔒 ~~`memory.sessionBackfill.preview`~~🔒 ~~`memory.sessionBackfill.apply`~~🔒 | 다른 도우미 파일 가져오기(파일시스템 읽기)는 잠금입니다. |
| 디버그 | `/debug` | `/agent/oc/debug` | R | 구현 | `status` `health` `diagnostics.lanes` `sessions.list` |  |
| 플러그인 페이지 | `/plugin` | `/agent/oc/plugin-page` | C | 잠금(표시) | `plugins.controlUi.list` ~~`plugin.surface.refresh`~~🔒 | 플러그인이 기여한 사용자 지정 페이지는 플러그인 JS를 로그인 권한으로 실행하므로 잠금입니다. |
| 승인 요청 | `/approve` | `/agent/oc/approve` | R | 구현 | `approval.get` ~~`approval.resolve`~~🔒 | 승인 요청 조회(R). 승인 처리는 C |
| 질문 카드 | `/ask` | `/agent/oc/ask` | R | 구현 | `question.list` `question.get` | 대기 중인 질문 조회(R). 답변은 RCC 대화 패널에서 |

## 설정 최상위 키 배정

| 최상위 키 | 설정 섹션 |
|---|---|
| `$schema` | 고급 |
| `accessGroups` | 고급 |
| `acp` | 인프라 |
| `agents` | 에이전트 설정, 에이전트 기본 설정, 실험실 |
| `approvals` | 개인정보 보호 및 보안 |
| `attachments` | 고급 |
| `auth` | 모델 |
| `bindings` | 자동화 설정 |
| `broadcast` | 채널 |
| `browser` | 인프라 |
| `channels` | 채널 |
| `cloudWorkers` | 클라우드 워커 |
| `commands` | 자동화 설정 |
| `cron` | 자동화 설정 |
| `desktop` | 실험실 |
| `diagnostics` | 고급 |
| `discovery` | 인프라 |
| `env` | 고급 |
| `gateway` | 기기 · 노드, 인프라, 실험실 |
| `hooks` | 자동화 설정 |
| `logging` | 고급 |
| `mcp` | MCP |
| `memory` | 메모리 |
| `messages` | 커뮤니케이션 |
| `meta` | 고급 |
| `models` | 모델 |
| `nodeHost` | 인프라 |
| `plugins` | 플러그인 설정 |
| `proxy` | 인프라 |
| `secrets` | 비밀 정보 |
| `security` | 개인정보 보호 및 보안 |
| `session` | 에이전트 기본 설정 |
| `skills` | 스킬 설정 |
| `storage` | 고급 |
| `surfaces` | 채널 |
| `talk` | 음성 대화 |
| `telemetry` | 고급 |
| `tools` | 에이전트 기본 설정, 검색, 실험실 |
| `transcripts` | 커뮤니케이션 |
| `tts` | 커뮤니케이션 |
| `ui` | 화면 설정 |
| `update` | 업데이트 |
| `wizard` | 고급 |
| `worktreeAcceleration` | 고급 |
| `worktreeRoot` | 고급 |

미배정 최상위 키: 0개(모두 전체 설정(일반) 트리에서 편집 가능)

