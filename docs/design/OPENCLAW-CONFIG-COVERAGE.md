# OpenClaw 설정 커버리지 (RCC 콘솔, OpenClaw 2026.10.2)

> 생성 파일 — 직접 고치지 말고 `backend/opensphere-console-backend/agent-console-coverage.js`를 고친 뒤
> `node backend/opensphere-console-backend/scripts/gen-config-coverage.js` 를 실행한다. 정책(agent-console-policy.js)과
> 시작 시 병합(enforceConfig, rcc-policy.json)이 같은 모듈을 쓰므로 이 표가 곧 집행 규칙이다.

- 대상: OpenClaw 2026.10.2 (b8952d4) — 스키마 출처 `ghcr.io/openclaw/openclaw@sha256:904a62cb9502358de9a4441cb7f579ae94c346cfa9ccbdd2502d43c1ac66e77e (isolated synthetic config schema)`
- 스키마 최상위 키 45개, 3단계까지 키 경로 1684개(`openclaw-2026.10.2-config-keys.json`) — 모두 아래 규칙으로 분류됨(규칙 없는 키 = C).
- Control UI 설정 앱 28개 화면(사이드바 27 + 에이전트 기본 설정) 각각의 키를 화면별로 나눴다.

## 분류 기준

| 분류 | 의미 | 집행 |
|---|---|---|
| **A** 편집 | 콘솔(네이티브 Control UI)에서 바로 저장 | `config.patch/apply` 통과 → 게이트웨이가 PVC(`/home/node/.openclaw/openclaw.json`)에 저장 → RCC가 `console.agent_config_revision`에 diff 감사(비밀값 가림) → 재시작 시 병합 유지 |
| **B** RCC 정책 | 저장 가능하지만 RCC 정책 검사 통과 필요 | 모델: `rcc/` 제공자 + `llm_allowed_models` 허용 목록, 저장 후 `agent_policy`(llm_model/system_model·llm_fallbacks·llm_catalog)에 동기화(LLM 화면과 일치, 키는 Secret 유지). 외부 송신(TTS·음성·웹 검색·미디어·메모리 검색): `AGENT_CONSOLE_EGRESS_PROVIDERS` 허용 공급자만, 엔드포인트·키 필드 금지. MCP: `AGENT_CONSOLE_MCP_TARGETS`의 승인된 내부 URL만(stdio·헤더·인증 금지). cron: agentTurn/systemEvent만(명령·스크립트·웹훅·외부 채널 전달 금지) |
| **C** 잠금 | 보안상 항상 RCC 값 | 저장 요청은 RCC가 `RCC 정책: 잠긴 설정(C)…— <사유>` 한국어 메시지로 거부, 시작 시 RCC 생성값으로 되돌림 |
| 읽기 전용 | 설정 키 없는 상태·로그·정보 화면 | 읽기 메서드만 허용 |

## 요약

- 설정 규칙 164개: **A 26 · B 34 · C 104**
- 게이트웨이 메서드(설정 키가 아닌 화면 기능) 35개: A 9 · B 4 · C 18 · 읽기 전용 4
- 스키마 키 경로 1684개의 실효 분류: A 149 · B 120 · C 1415
- 이전(이번 변경 전) 상태: 편집 가능 22 · 잠김 137 · 깨짐 9

### 화면별

| 화면 | 경로 | A | B | C | 읽기 |
|---|---|---|---|---|---|
| 프로필 (`profile`) | `/settings/profile` | 1 | 0 | 1 | 0 |
| 화면 설정 (`appearance`) | `/settings/appearance` | 2 | 0 | 1 | 0 |
| 알림 (`notifications`) | `/settings/notifications` | 1 | 0 | 1 | 0 |
| Gateway(연결) (`connection`) | `/settings/connection` | 0 | 0 | 1 | 1 |
| 채널 (`channels`) | `/settings/channels` | 0 | 0 | 4 | 0 |
| 커뮤니케이션 (`communications`) | `/settings/communications` | 2 | 1 | 0 | 0 |
| 음성 대화 (`talk`) | `/settings/talk` | 0 | 1 | 0 | 0 |
| 기기 (`devices`) | `/settings/devices` | 0 | 0 | 2 | 0 |
| 클라우드 워커 (`cloud-workers`) | `/settings/cloud-workers` | 0 | 0 | 2 | 0 |
| 에이전트 (`agents`) | `/settings/agents` | 3 | 14 | 25 | 0 |
| 에이전트 기본 설정 (`ai-agents`) | `/settings/ai-agents` | 4 | 10 | 25 | 0 |
| 모델 (`model-providers`) | `/settings/model-providers` | 0 | 1 | 3 | 0 |
| 검색 (`search`) | `/settings/search` | 0 | 1 | 3 | 0 |
| 플러그인 (`plugins`) | `/plugins` | 1 | 2 | 2 | 0 |
| 플러그인 설정 (`plugin-settings`) | `/settings/plugins` | 0 | 2 | 1 | 0 |
| Skills (`skills-hub`) | `/skills` | 1 | 1 | 1 | 0 |
| 스킬 워크숍 (`skill-workshop`) | `/skills/workshop` | 1 | 0 | 0 | 0 |
| Skills 설정 (`skills`) | `/settings/skills` | 4 | 0 | 1 | 0 |
| MCP (`mcp`) | `/settings/mcp` | 1 | 1 | 4 | 0 |
| 메모리 (`memory`) | `/settings/memory` | 1 | 2 | 3 | 0 |
| 자동화 (`automation`) | `/settings/automation` | 5 | 2 | 14 | 0 |
| 개인정보 보호 및 보안 (`security`) | `/settings/security` | 0 | 0 | 2 | 0 |
| 비밀 정보 (`secrets`) | `/settings/secrets` | 0 | 0 | 2 | 0 |
| 승인 (`approvals`) | `/settings/approvals` | 0 | 0 | 1 | 0 |
| 인프라 (`infrastructure`) | `/settings/infrastructure` | 0 | 0 | 5 | 0 |
| 실험실 (`labs`) | `/settings/labs` | 2 | 0 | 3 | 0 |
| 고급 (`advanced`) | `/settings/advanced` | 6 | 0 | 13 | 0 |
| 디버그 (`debug`) | `/debug` | 0 | 0 | 0 | 1 |
| 로그 (`logs`) | `/logs` | 0 | 0 | 0 | 1 |
| 업데이트 (`updates`) | `/settings/updates` | 0 | 0 | 2 | 0 |
| 정보 (`about`) | `/settings/about` | 0 | 0 | 0 | 1 |

## 스키마 최상위 키

| 키 | 화면 | 규칙 | 하위 키(≤3단계) A / B / C | 사유 |
|---|---|---|---|---|
| `$schema` | 고급 | C 잠금 | 0 / 0 / 1 | 설정 스키마 참조는 엔진 메타데이터: 사용자 편집 금지 |
| `accessGroups` | 고급 | C 잠금 | 0 / 0 / 6 | 외부 채널 접근 그룹 — 접근 제어는 RCC RBAC |
| `acp` | 인프라 | C 잠금 | 0 / 0 / 14 | ACP = 외부 코딩 에이전트 프로세스 실행 |
| `agents` | 에이전트 | A 편집 | 51 / 15 / 28 | 이름·이모지·아바타·설명·생각/추론 수준·응답 동작·스킬 목록 등 |
| `approvals` | 개인정보 보호 및 보안 | C 잠금 | 0 / 0 / 14 | 실행·플러그인 승인 전달(채널) — 승인 우회 방지 |
| `attachments` | 고급 | A 편집 | 2 / 0 / 0 | 첨부 파일 보관 시간 |
| `auth` | 모델 | C 잠금 | 0 / 0 / 7 | 모델 인증 프로필 = 자격 증명(LLM 키는 RCC LLM · API 키 페이지) |
| `bindings` | 자동화 | C 잠금 | 0 / 0 / 1 | 채널 라우팅·ACP 바인딩 — 외부 채널 잠금 |
| `broadcast` | 채널 | C 잠금 | 0 / 0 / 6 | 다중 채널 브로드캐스트 |
| `browser` | 인프라 | C 잠금 | 0 / 0 / 34 | 브라우저 자동화 = 임의 웹 접근·코드 실행(SSRF) |
| `channels` | 채널 | C 잠금 | 0 / 0 / 790 | 외부 메신저 채널 = 대화 외부 반출 경로(RCC는 알림을 자체 채널로만 전송) |
| `cloudWorkers` | 클라우드 워커 | C 잠금 | 0 / 0 / 11 | 원격 클라우드 워커 = 외부 컴퓨트·코드 실행 |
| `commands` | 자동화 | C 잠금 | 3 / 0 / 10 | 채팅 명령 권한은 RCC가 관리 |
| `cron` | 자동화 | B RCC 정책 | 0 / 12 / 13 | 자동화(크론): 켜기·보관·누락 처리. 작업은 agentTurn/systemEvent·세션 전달만(명령/스크립트/웹훅/외부 채널 불가) |
| `desktop` | 실험실 | C 잠금 | 0 / 0 / 6 | 데스크톱 공유·원격 제어 |
| `diagnostics` | 고급 | A 편집 | 4 / 0 / 18 | 진단 플래그·캐시 추적(게이트웨이 내부) |
| `discovery` | 인프라 | C 잠금 | 0 / 0 / 5 | mDNS·광역 검색 = 게이트웨이 광고 |
| `env` | 고급 | C 잠금 | 0 / 0 / 5 | 환경 변수·셸 env = 비밀값 주입·명령 실행 경로 |
| `gateway` | 인프라 | C 잠금 | 0 / 0 / 88 | 게이트웨이 인증·trusted-proxy·바인드·Control UI 경로·HTTP 엔드포인트는 RCC가 생성 |
| `hooks` | 자동화 | C 잠금 | 2 / 0 / 28 | 외부 웹훅 수신(HTTP 인그레스)·Gmail 연동 |
| `logging` | 고급 | C 잠금 | 4 / 0 / 7 | 로그 경로·마스킹·감사는 RCC 감사 요건 |
| `mcp` | MCP | C 잠금 | 1 / 13 / 11 | MCP 설정은 RCC가 관리 |
| `memory` | 메모리 | A 편집 | 1 / 16 / 4 | 메모리 인용 표시 |
| `messages` | 커뮤니케이션 | A 편집 | 23 / 0 / 0 | 응답 접두사·반응·대기열 등 메시지 동작 |
| `meta` | 고급 | C 잠금 | 0 / 0 / 6 | 게이트웨이가 자동 기록하는 버전·이행 메타데이터: 사용자 편집 금지, 엔진 기록 보존 |
| `models` | 모델 | C 잠금 | 0 / 0 / 21 | RCC 용도별 제공자: 제공자·Base URL·여러 키는 RCC LLM · API 키 페이지(허용 호스트 + K8s Secret) |
| `nodeHost` | 인프라 | C 잠금 | 0 / 0 / 17 | 노드 호스트 = 원격 에이전트/워커 실행 |
| `plugins` | 플러그인 설정 | C 잠금 | 0 / 2 / 80 | 플러그인 전역 켜기·로드 경로·슬롯·전역 허용/거부 목록은 RCC가 관리(설치·켜기/끄기는 플러그인 페이지) |
| `proxy` | 고급 | C 잠금 | 0 / 0 / 6 | egress 프록시 = 네트워크 경로 변경 |
| `secrets` | 비밀 정보 | C 잠금 | 0 / 0 / 26 | 비밀은 K8s Secret + SecretRef(RCC_LLM_API_KEY·RCC_MCP_TOKEN)로만 |
| `security` | 개인정보 보호 및 보안 | C 잠금 | 0 / 0 / 7 | 보안 감사·설치 정책은 RCC 보안 기준 |
| `session` | 에이전트 기본 설정 | A 편집 | 27 / 0 / 17 | 세션 범위·리셋·스레드 바인딩·전송 정책 |
| `skills` | Skills 설정 | C 잠금 | 8 / 0 / 18 | 스킬 외부 디렉터리·설치 관리자(패키지 관리자 실행)·워처는 RCC가 관리(스킬 설치·워크숍은 Skills 페이지 RPC로 허용) |
| `storage` | 고급 | C 잠금 | 0 / 0 / 5 | 저장소·암호화·외부 공급자 연결은 RCC가 관리: 업스트림 추가로 자동 개방하지 않음 |
| `surfaces` | 채널 | C 잠금 | 0 / 0 / 3 | 전송 표면(채널)별 정책 — 외부 채널은 잠금 |
| `talk` | 음성 대화 | B RCC 정책 | 0 / 24 / 1 | 실시간 음성 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `telemetry` | 고급 | C 잠금 | 0 / 0 / 3 | 외부 텔레메트리 전송(egress) |
| `tools` | 에이전트 기본 설정 | C 잠금 | 7 / 13 / 81 | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `transcripts` | 커뮤니케이션 | A 편집 | 3 / 0 / 0 | 녹취록 저장 켜기/자동 시작 |
| `tts` | 커뮤니케이션 | B RCC 정책 | 0 / 25 / 1 | TTS 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef; 요약 모델은 RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `ui` | 화면 설정 | A 편집 | 13 / 0 / 0 | Control UI 언어·테마·채팅 표시 설정 |
| `update` | 업데이트 | C 잠금 | 0 / 0 / 5 | 이미지는 digest 고정, 업데이트는 RCC 배포 파이프라인만 |
| `wizard` | 고급 | C 잠금 | 0 / 0 / 9 | 설정 마법사 상태는 RCC 프로비저닝이 소유 |
| `worktreeAcceleration` | 고급 | C 잠금 | 0 / 0 / 1 | git 워크트리 기능은 RCC에서 사용하지 않음 |
| `worktreeRoot` | 고급 | C 잠금 | 0 / 0 / 1 | git 워크트리 = 파일시스템 쓰기. 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |

## 전체 표 (화면 → 키)

규칙은 가장 긴 접두사가 이긴다(`*` = 한 단계 와일드카드). 비밀값 모양의 키(token·secret·password·apiKey·headers·env·auth·baseUrl 등)는 어느 규칙 아래에서도 C다.

### 프로필 — `/settings/profile`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:users.setDisplayName / users.setAvatar / users.prefs.set` | 편집 가능 | A 편집 | — | 게이트웨이 사용자 프로필(PVC 상태 디렉터리), 감사 기록 |
| `rpc:users.github.* / users.authConnect.*` | 깨짐(오류) | C 잠금 | — | 외부 계정 연결 = 자격 증명 |

### 화면 설정 — `/settings/appearance`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `ui` | 편집 가능 | A 편집 | — | Control UI 언어·테마·채팅 표시 설정 |
| `rpc:themes.set` | 편집 가능 | A 편집 | — | 테마 선택 |
| `rpc:themes.import` | 잠김 | C 잠금 | — | 외부 테마 가져오기(코드/자산) |

### 알림 — `/settings/notifications`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `browser:notifications` | 편집 가능 | A 편집 | — | 브라우저 로컬 알림 설정(서버 저장 없음) |
| `rpc:push.*` | 잠김 | C 잠금 | — | 웹 푸시 = 외부 푸시 서비스 egress |

### Gateway(연결) — `/settings/connection`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `browser:Gateway URL·자격 증명` | 잠김 | C 잠금 | — | RCC 프록시 경로 + 서명 쿠키 티켓으로 고정(브라우저에서 바꾸면 임베드가 끊김) |
| `rpc:health / status (연결 상태)` | 편집 가능 | 읽기 전용 | — | 읽기 전용 |

### 채널 — `/settings/channels`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `surfaces` | 잠김 | C 잠금 | — | 전송 표면(채널)별 정책 — 외부 채널은 잠금 |
| `channels` | 깨짐(오류) | C 잠금 | — | 외부 메신저 채널 = 대화 외부 반출 경로(RCC는 알림을 자체 채널로만 전송) |
| `broadcast` | 잠김 | C 잠금 | — | 다중 채널 브로드캐스트 |
| `rpc:channels.start / logout / pairing.approve, wizard.*` | 깨짐(오류) | C 잠금 | — | 외부 메신저 채널 연결 |

### 커뮤니케이션 — `/settings/communications`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `messages` | 편집 가능 | A 편집 | — | 응답 접두사·반응·대기열 등 메시지 동작 |
| `transcripts` | 잠김 | A 편집 | — | 녹취록 저장 켜기/자동 시작 |
| `tts` | 잠김 | B RCC 정책 | egress 허용 공급자 | TTS 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef; 요약 모델은 RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |

### 음성 대화 — `/settings/talk`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `talk` | 잠김 | B RCC 정책 | egress 허용 공급자 | 실시간 음성 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |

### 기기 — `/settings/devices`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `gateway.nodes` | 잠김 | C 잠금 | — | 노드 페어링·원격 실행 |
| `rpc:device.pair.* / node.pair.* (승인·삭제), exec.approvals.node.*` | 깨짐(오류) | C 잠금 | — | 기기·노드 페어링 = 원격 실행 대상 추가 |

### 클라우드 워커 — `/settings/cloud-workers`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `cloudWorkers` | 잠김 | C 잠금 | — | 원격 클라우드 워커 = 외부 컴퓨트·코드 실행 |
| `rpc:environments.* / crabbox.*` | 잠김 | C 잠금 | — | 원격 환경 생성 |

### 에이전트 — `/settings/agents`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `agents` | 편집 가능 | A 편집 | — | 이름·이모지·아바타·설명·생각/추론 수준·응답 동작·스킬 목록 등 |
| `agents.ownership` | 편집 가능 | C 잠금 | — | 에이전트 소유권 = 사용자 접근 제어(RCC RBAC) |
| `agents.entries.rcc-coding.model` | 잠김 | C 잠금 | — | 코딩 모델은 RCC LLM · API 키의 코딩 용도로 연결 |
| `agents.entries.*.id` | 잠김 | C 잠금 | — | 에이전트 ID·추가/삭제는 RCC가 관리 |
| `agents.entries.*.default` | 편집 가능 | C 잠금 | — | 기본 에이전트 지정은 RCC가 관리 |
| `agents.entries.*.model` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.entries.*.utilityModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.entries.*.decisionModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.entries.*.models` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.entries.*.modelPolicy` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.entries.*.memory` | 편집 가능 | B RCC 정책 | egress 허용 공급자 | 에이전트별 메모리 검색: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `agents.entries.*.tts` | 편집 가능 | B RCC 정책 | egress 허용 공급자 | 에이전트별 TTS: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `agents.entries.*.workspace` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.entries.*.cwd` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.entries.*.agentDir` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.entries.*.tools` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `agents.entries.*.sandbox` | 잠김 | C 잠금 | — | 샌드박스 = 실행 격리 경계 |
| `agents.entries.*.heartbeat` | 잠김 | C 잠금 | — | 무인 주기 실행 — RCC 스케줄러가 소유 |
| `agents.entries.*.subagents` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `agents.entries.*.runtime` | 잠김 | C 잠금 | — | 에이전트 런타임(외부 하네스/ACP) |
| `agents.entries.*.embeddedAgent` | 편집 가능 | C 잠금 | — | 에이전트 런타임 하네스(외부 프로세스) |
| `agents.list.*.id` | 잠김 | C 잠금 | — | 에이전트 ID·추가/삭제는 RCC가 관리 |
| `agents.list.*.default` | 편집 가능 | C 잠금 | — | 기본 에이전트 지정은 RCC가 관리 |
| `agents.list.*.model` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.list.*.utilityModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.list.*.decisionModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.list.*.models` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.list.*.modelPolicy` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 에이전트별 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.list.*.memory` | 편집 가능 | B RCC 정책 | egress 허용 공급자 | 에이전트별 메모리 검색: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `agents.list.*.tts` | 편집 가능 | B RCC 정책 | egress 허용 공급자 | 에이전트별 TTS: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `agents.list.*.workspace` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.list.*.cwd` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.list.*.agentDir` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.list.*.tools` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `agents.list.*.sandbox` | 잠김 | C 잠금 | — | 샌드박스 = 실행 격리 경계 |
| `agents.list.*.heartbeat` | 잠김 | C 잠금 | — | 무인 주기 실행 — RCC 스케줄러가 소유 |
| `agents.list.*.subagents` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `agents.list.*.runtime` | 잠김 | C 잠금 | — | 에이전트 런타임(외부 하네스/ACP) |
| `agents.list.*.embeddedAgent` | 편집 가능 | C 잠금 | — | 에이전트 런타임 하네스(외부 프로세스) |
| `rpc:agents.update (name·emoji·avatar)` | 편집 가능 | A 편집 | — | 에이전트 표시 정보 |
| `rpc:agents.files.set (SOUL·IDENTITY·USER·TOOLS·MEMORY.md)` | 편집 가능 | A 편집 | — | 페르소나 파일(PVC 작업 공간), AGENTS.md는 RCC 관리 |
| `rpc:agents.create / agents.delete` | 잠김 | C 잠금 | — | 에이전트 추가·삭제는 RCC가 관리 |

### 에이전트 기본 설정 — `/settings/ai-agents`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `agents.defaults` | 편집 가능 | A 편집 | — | 전체 에이전트 기본 동작(생각 수준·타임아웃·압축·컨텍스트·스트리밍 등) |
| `agents.defaults.model` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 · agent_policy 동기화(llm) | 기본/대체 모델 → agent_policy(LLM 페이지)와 동기화, RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.utilityModel` | 잠김 | C 잠금 | — | 보조 모델은 RCC LLM · API 키의 용도별 연결에서 관리 |
| `agents.defaults.decisionModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.imageModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.mediaModels` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.voiceModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.pdfModel` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.models` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.modelPolicy` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 | 보조 모델: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `agents.defaults.params` | 편집 가능 | A 편집 | — | 모델 파라미터(temperature 등) |
| `agents.defaults.workspace` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.defaults.cwd` | 편집 가능 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.defaults.repoRoot` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.defaults.sessionStore` | 편집 가능 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `agents.defaults.skipBootstrap` | 잠김 | C 잠금 | — | RCC AGENTS.md(보안 규칙)만 부트스트랩 |
| `agents.defaults.skipOptionalBootstrapFiles` | 편집 가능 | C 잠금 | — | RCC AGENTS.md(보안 규칙)만 부트스트랩 |
| `agents.defaults.sandbox` | 잠김 | C 잠금 | — | 샌드박스 = 실행 격리 경계 |
| `agents.defaults.elevatedDefault` | 잠김 | C 잠금 | — | 권한 상승(elevated) 실행 |
| `agents.defaults.heartbeat` | 잠김 | C 잠금 | — | 무인 주기 실행 — 시스템 점검은 RCC 스케줄러가 소유 |
| `agents.defaults.subagents` | 잠김 | C 잠금 | — | 하위 에이전트 = 도구 표면 확대. 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `agents.defaults.embeddedAgent` | 편집 가능 | C 잠금 | — | 에이전트 런타임 하네스(외부 프로세스) |
| `agents.defaults.systemAgent` | 편집 가능 | C 잠금 | — | 내장 시스템 에이전트 런타임 |
| `agents.defaults.authInheritance` | 잠김 | C 잠금 | — | 인증 프로필 상속 = 자격 증명 |
| `agents.defaults.cliBackends` | 잠김 | C 잠금 | — | CLI 백엔드 = 외부 프로세스 실행 |
| `agents.defaults.tools` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `tools` | 잠김 | C 잠금 | — | 도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인) |
| `tools.loopDetection` | 잠김 | A 편집 | — | 반복 호출 감지(안전 장치, 도구 표면 불변) |
| `tools.media` | 잠김 | B RCC 정책 | egress 허용 공급자 | 미디어 이해 모델·제공자: RCC 제공자(rcc/*) 모델만, 허용 목록 검사 / 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `tools.links` | 잠김 | B RCC 정책 | egress 허용 공급자 | 링크 이해(URL 가져오기): 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |
| `tools.exec` | 잠김 | C 잠금 | — | 셸 실행(exec) — 영구 차단 |
| `tools.elevated` | 잠김 | C 잠금 | — | 권한 상승 실행 — 영구 차단 |
| `tools.github` | 잠김 | C 잠금 | — | GitHub 직접 쓰기 = PR·권한 있는 사용자 승인 우회 |
| `tools.message` | 잠김 | C 잠금 | — | 외부 메시지 전송 |
| `session` | 잠김 | A 편집 | — | 세션 범위·리셋·스레드 바인딩·전송 정책 |
| `session.store` | 잠김 | C 잠금 | — | 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `session.maintenance` | 잠김 | C 잠금 | — | 세션 보관·정리는 RCC 보존 정책이 소유 |
| `session.sharing` | 잠김 | C 잠금 | — | 공개 공유 링크 = 대화 외부 노출 |
| `session.identityLinks` | 잠김 | C 잠금 | — | 외부 채널 신원 연결 |

### 모델 — `/settings/model-providers`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `auth` | 잠김 | C 잠금 | — | 모델 인증 프로필 = 자격 증명(LLM 키는 RCC LLM · API 키 페이지) |
| `models` | 잠김 | C 잠금 | — | RCC 용도별 제공자: 제공자·Base URL·여러 키는 RCC LLM · API 키 페이지(허용 호스트 + K8s Secret) |
| `models.providers.rcc.models` | 잠김 | B RCC 정책 | 모델 허용 목록(rcc/*) + agent_policy 동기화 · agent_policy 동기화(catalog) | RCC 제공자 모델 목록(id·name) → agent_policy.llm_catalog 동기화, RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `rpc:models.authSetApiKey / authLogin / probe` | 잠김 | C 잠금 | — | 모델 키·로그인 = 자격 증명(K8s Secret만) |

### 검색 — `/settings/search`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `tools.web` | 잠김 | B RCC 정책 | egress 허용 공급자 | 웹 검색·가져오기 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef (web 도구 자체는 RCC 거부 목록에 남음) |
| `tools.web.fetch.ssrfPolicy` | 잠김 | C 잠금 | — | SSRF 보호 완화 = 내부망 접근 |
| `tools.web.fetch.useTrustedEnvProxy` | 잠김 | C 잠금 | — | egress 프록시 경로 변경 |
| `rpc:webSearch.test` | 잠김 | C 잠금 | — | 외부 검색 제공자 호출 |

### 플러그인 — `/plugins`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:plugins.catalog.* / plugins.list / search / inspect` | 편집 가능 | A 편집 | — | 마켓플레이스 검색·카테고리·추천/인기·상세(읽기) |
| `rpc:plugins.install` | 잠김 | B RCC 정책 | — | ClawHub 카탈로그(공식·ClawHub)만, 정확한 버전 고정, 이름·버전·게시자·검증 등급을 감사 기록. 외부 제공자·외부 서비스 범주(웹·메일·연동·음성 등, egress 허용 목록 밖)·외부 채널·MCP 서버를 추가하거나 보안 검사 위험·RCC 잠금 기능(브라우저·컴퓨터 제어·셸 샌드박스 등)이면 한국어 사유로 거부. 운영자는 패키지 이름을 AGENT_CONSOLE_EGRESS_PROVIDERS에 추가해 개별 허용 |
| `rpc:plugins.uninstall / setEnabled / reload / refresh` | 잠김 | B RCC 정책 | — | 삭제·켜기/끄기·재로드(감사 기록). RCC 잠금 플러그인은 켤 수 없음 |
| `rpc:plugins.install (npm·git·로컬·아카이브·마켓플레이스)` | 잠김 | C 잠금 | — | 카탈로그 밖 설치 소스 = 공급망 위험 |
| `rpc:plugins.credentials.inspect / controlUi.reload / sessionAction` | 잠김 | C 잠금 | — | 플러그인 자격 증명 조회·사용자 지정 UI·세션 동작 |

### 플러그인 설정 — `/settings/plugins`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `plugins` | 잠김 | C 잠금 | — | 플러그인 전역 켜기·로드 경로·슬롯·전역 허용/거부 목록은 RCC가 관리(설치·켜기/끄기는 플러그인 페이지) |
| `plugins.entries.*.enabled` | 잠김 | B RCC 정책 | — | 플러그인 켜기/끄기: RCC 잠금 플러그인(브라우저·컴퓨터 제어·코드 실행·외부 채널·비밀 저장소 등)은 켤 수 없음 |
| `plugins.entries.*.config` | 잠김 | B RCC 정책 | egress 허용 공급자 | 플러그인 설정: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef |

### Skills — `/skills`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:skills.install (ClawHub·업로드) / skills.upload.*` | 깨짐(오류) | B RCC 정책 | — | 스킬 설치: ClawHub 슬러그·버전 또는 업로드(sha256)를 감사 기록. 의존 바이너리 설치(패키지 관리자 실행)는 불가 |
| `rpc:skills.library.* (쓰기)` | 깨짐(오류) | A 편집 | — | 스킬 라이브러리 저장·수정·활성화(PVC 작업 공간, 감사 기록) |
| `rpc:skills.bins` | 잠김 | C 잠금 | — | 스킬 의존 바이너리 = 노드 실행 |

### 스킬 워크숍 — `/skills/workshop`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:skills.proposals.* / skills.curator.*` | 깨짐(오류) | A 편집 | — | 스킬 워크숍 제안 생성·검토·적용·격리, 큐레이터 고정(감사 기록). exec 등 도구 표면은 RCC 거부 목록 유지 |

### Skills 설정 — `/settings/skills`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `skills` | 잠김 | C 잠금 | — | 스킬 외부 디렉터리·설치 관리자(패키지 관리자 실행)·워처는 RCC가 관리(스킬 설치·워크숍은 Skills 페이지 RPC로 허용) |
| `skills.allowBundled` | 잠김 | A 편집 | — | 번들 스킬 허용 목록 |
| `skills.limits` | 잠김 | A 편집 | — | 스킬 프롬프트 한도 |
| `skills.entries.*.enabled` | 편집 가능 | A 편집 | — | 스킬 켜기/끄기 |
| `rpc:skills.update (enabled)` | 편집 가능 | A 편집 | — | 스킬 켜기/끄기(API 키·env는 불가) |

### MCP — `/settings/mcp`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `mcp` | 잠김 | C 잠금 | — | MCP 설정은 RCC가 관리 |
| `mcp.sessionIdleTtlMs` | 잠김 | A 편집 | — | MCP 세션 유휴 만료 |
| `mcp.servers` | 잠김 | B RCC 정책 | 승인된 내부 MCP 대상 | 추가 MCP 서버: 승인된 내부 대상(AGENT_CONSOLE_MCP_TARGETS)만, stdio(command)·헤더·토큰 불가 |
| `mcp.servers.rccops` | 잠김 | C 잠금 | — | RCC MCP 대상·토큰·toolFilter는 RCC가 관리(클러스터 쓰기는 propose_change만) |
| `mcp.apps` | 잠김 | C 잠금 | — | MCP 앱 UI 샌드박스 원본·포트 = 게이트웨이 노출면 |
| `rpc:mcp.authLogin / mcp.app.callTool` | 잠김 | C 잠금 | — | MCP 인증·직접 도구 호출 |

### 메모리 — `/settings/memory`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `memory` | 잠김 | A 편집 | — | 메모리 인용 표시 |
| `memory.search` | 잠김 | B RCC 정책 | egress 허용 공급자 | 메모리 검색·임베딩 제공자: 외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef; 모델은 RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `memory.search.extraPaths` | 잠김 | C 잠금 | — | 추가 색인 경로 = 파일시스템 읽기 범위. 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `memory.search.store` | 잠김 | C 잠금 | — | 색인 저장 경로. 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `plugins.entries.*.config.dreaming` | 잠김 | B RCC 정책 | egress 허용 공급자 | 드리밍(메모리 정리): 모델은 RCC 제공자(rcc/*) 모델만, 허용 목록 검사 |
| `rpc:migrations.memory.*` | 잠김 | C 잠금 | — | 다른 도우미 파일 가져오기(파일시스템) |

### 자동화 — `/settings/automation`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `bindings` | 잠김 | C 잠금 | — | 채널 라우팅·ACP 바인딩 — 외부 채널 잠금 |
| `commands` | 잠김 | C 잠금 | — | 채팅 명령 권한은 RCC가 관리 |
| `commands.native` | 잠김 | A 편집 | — | 채널 기본 명령 등록 |
| `commands.nativeSkills` | 잠김 | A 편집 | — | 스킬 명령 등록 |
| `commands.text` | 잠김 | A 편집 | — | 텍스트 명령(/help 등) 인식 |
| `commands.bash` | 잠김 | C 잠금 | — | 채팅 ! 셸 명령 = exec |
| `commands.bashForegroundMs` | 잠김 | C 잠금 | — | 채팅 ! 셸 명령 = exec |
| `commands.config` | 잠김 | C 잠금 | — | 채팅에서 설정 변경 = RCC 정책 우회 |
| `commands.mcp` | 잠김 | C 잠금 | — | 채팅에서 MCP 서버 변경 = RCC 정책 우회 |
| `commands.plugins` | 잠김 | C 잠금 | — | 채팅에서 플러그인 설치 |
| `commands.debug` | 잠김 | C 잠금 | — | 런타임 디버그 명령 |
| `commands.restart` | 잠김 | C 잠금 | — | 게이트웨이 재시작 명령 |
| `commands.ownerAllowFrom` | 잠김 | C 잠금 | — | 명령 권한자 = 접근 제어(RCC RBAC) |
| `commands.allowFrom` | 잠김 | C 잠금 | — | 명령 권한자 = 접근 제어(RCC RBAC) |
| `hooks` | 잠김 | C 잠금 | — | 외부 웹훅 수신(HTTP 인그레스)·Gmail 연동 |
| `hooks.internal.enabled` | 잠김 | A 편집 | — | 내장 훅(세션 메모리·부트 등) 켜기/끄기 |
| `hooks.internal.entries` | 잠김 | A 편집 | — | 내장 훅 개별 켜기/끄기 |
| `cron` | 잠김 | B RCC 정책 | cron 작업 검사(명령·스크립트·웹훅 금지) | 자동화(크론): 켜기·보관·누락 처리. 작업은 agentTurn/systemEvent·세션 전달만(명령/스크립트/웹훅/외부 채널 불가) |
| `cron.triggers` | 잠김 | C 잠금 | — | 스크립트 트리거 = 코드 실행 |
| `cron.webhookSsrfPolicy` | 잠김 | C 잠금 | — | 웹훅 SSRF 보호 완화 = 내부망 접근 |
| `rpc:cron.add / cron.update / cron.remove / cron.run` | 잠김 | B RCC 정책 | cron 작업 검사(명령·스크립트·웹훅 금지) | 자동화 작업: agentTurn/systemEvent·세션 전달만, 모델 rcc/* |

### 개인정보 보호 및 보안 — `/settings/security`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `security` | 잠김 | C 잠금 | — | 보안 감사·설치 정책은 RCC 보안 기준 |
| `approvals` | 잠김 | C 잠금 | — | 실행·플러그인 승인 전달(채널) — 승인 우회 방지 |

### 비밀 정보 — `/settings/secrets`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `secrets` | 깨짐(오류) | C 잠금 | — | 비밀은 K8s Secret + SecretRef(RCC_LLM_API_KEY·RCC_MCP_TOKEN)로만 |
| `rpc:secrets.store.set / delete / resolve` | 깨짐(오류) | C 잠금 | — | 비밀 저장소 쓰기 — K8s Secret만 |

### 승인 — `/settings/approvals`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:approval.resolve / exec.approval.resolve / grants.revoke` | 잠김 | C 잠금 | — | 승인 처리 = 실행 허가(조회만 허용) |

### 인프라 — `/settings/infrastructure`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `gateway` | 잠김 | C 잠금 | — | 게이트웨이 인증·trusted-proxy·바인드·Control UI 경로·HTTP 엔드포인트는 RCC가 생성 |
| `browser` | 잠김 | C 잠금 | — | 브라우저 자동화 = 임의 웹 접근·코드 실행(SSRF) |
| `nodeHost` | 잠김 | C 잠금 | — | 노드 호스트 = 원격 에이전트/워커 실행 |
| `discovery` | 잠김 | C 잠금 | — | mDNS·광역 검색 = 게이트웨이 광고 |
| `acp` | 잠김 | C 잠금 | — | ACP = 외부 코딩 에이전트 프로세스 실행 |

### 실험실 — `/settings/labs`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `agents.defaults.experimental` | 편집 가능 | A 편집 | — | 실험 기능(결정 도우미 등) |
| `tools.toolSearch` | 잠김 | A 편집 | — | 도구 스키마 지연 로딩(도구 표면 불변) |
| `tools.codeMode` | 잠김 | C 잠금 | — | 코드 실행 런타임(Node/QuickJS) |
| `gateway.controlUi.experimental` | 잠김 | C 잠금 | — | 사용자 지정 플러그인 UI = 로그인 권한으로 플러그인 JS 실행 |
| `desktop` | 잠김 | C 잠금 | — | 데스크톱 공유·원격 제어 |

### 고급 — `/settings/advanced`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `$schema` | — | C 잠금 | — | 설정 스키마 참조는 엔진 메타데이터: 사용자 편집 금지 |
| `storage` | — | C 잠금 | — | 저장소·암호화·외부 공급자 연결은 RCC가 관리: 업스트림 추가로 자동 개방하지 않음 |
| `meta` | 편집 가능 | C 잠금 | — | 게이트웨이가 자동 기록하는 버전·이행 메타데이터: 사용자 편집 금지, 엔진 기록 보존 |
| `meta.migrations` | — | C 잠금 | — | 엔진 소유 상태 이행 기록: 사용자 편집 금지, 엔진이 기록한 값은 재시작 시 보존 |
| `env` | 잠김 | C 잠금 | — | 환경 변수·셸 env = 비밀값 주입·명령 실행 경로 |
| `wizard` | 잠김 | C 잠금 | — | 설정 마법사 상태는 RCC 프로비저닝이 소유 |
| `diagnostics` | 잠김 | A 편집 | — | 진단 플래그·캐시 추적(게이트웨이 내부) |
| `diagnostics.otel` | 잠김 | C 잠금 | — | 외부 OTel 수집기로 대화·도구 내용 반출(egress) |
| `logging` | 잠김 | C 잠금 | — | 로그 경로·마스킹·감사는 RCC 감사 요건 |
| `logging.level` | 잠김 | A 편집 | — | 로그 수준 |
| `logging.consoleLevel` | 잠김 | A 편집 | — | 콘솔 로그 수준 |
| `logging.consoleStyle` | 잠김 | A 편집 | — | 콘솔 로그 형식 |
| `logging.maxFileBytes` | 잠김 | A 편집 | — | 로그 파일 크기 한도 |
| `telemetry` | 잠김 | C 잠금 | — | 외부 텔레메트리 전송(egress) |
| `accessGroups` | 잠김 | C 잠금 | — | 외부 채널 접근 그룹 — 접근 제어는 RCC RBAC |
| `worktreeRoot` | 잠김 | C 잠금 | — | git 워크트리 = 파일시스템 쓰기. 파일시스템 경로·작업 공간은 RCC가 관리(PVC) |
| `worktreeAcceleration` | 잠김 | C 잠금 | — | git 워크트리 기능은 RCC에서 사용하지 않음 |
| `attachments` | 잠김 | A 편집 | — | 첨부 파일 보관 시간 |
| `proxy` | 잠김 | C 잠금 | — | egress 프록시 = 네트워크 경로 변경 |

### 디버그 — `/debug`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:status / health / diagnostics.stability` | 편집 가능 | 읽기 전용 | — | 읽기 전용(설정 키 없음) |

### 로그 — `/logs`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:logs.tail` | 편집 가능 | 읽기 전용 | — | 읽기 전용(설정 키 없음) |

### 업데이트 — `/settings/updates`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `update` | 잠김 | C 잠금 | — | 이미지는 digest 고정, 업데이트는 RCC 배포 파이프라인만 |
| `rpc:update.run` | 잠김 | C 잠금 | — | 업데이트 실행 |

### 정보 — `/settings/about`

| 키 / 기능 | 이전 상태 | 분류 | 검사 | 사유 |
|---|---|---|---|---|
| `rpc:system.info / update.status` | 편집 가능 | 읽기 전용 | — | 읽기 전용(설정 키 없음) |

## 남은 한계

- 시작 시 병합은 A/B 키를 PVC에서 그대로 유지한다. B 값은 저장 시점에 검사하므로, 나중에 허용 목록(egress 공급자·MCP 대상·허용 모델)을 줄여도 이미 저장된 값은 다음 저장까지 남는다(모델은 agent_policy에서 재생성되므로 예외).
- `AGENT_CONSOLE_EGRESS_PROVIDERS` 기본값은 비어 있어 TTS·음성·웹 검색·메모리 임베딩의 외부 공급자는 운영자가 허용하기 전까지 꺼짐(none/off/local)만 저장된다.
- MCP는 승인된 내부 대상(기본: rcc-ops-mcp)만 추가할 수 있다. 다른 내부 MCP는 운영자가 `AGENT_CONSOLE_MCP_TARGETS`에 등록해야 한다.
- C 잠금 사유는 게이트웨이 응답 메시지로 전달된다. Control UI가 필드별로 잠금 표시를 하지는 않으므로, RCC 콘솔 상단 띠(현재 화면의 A/B/C 목록과 사유)로 보완한다.
- 플러그인별 설정(`plugins.entries.*.config`)은 메모리 드림(dreaming)만 B로 열었다. 나머지 플러그인 설정·설치·업데이트는 C.
