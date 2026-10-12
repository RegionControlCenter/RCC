'use strict';
/**
 * OpenClaw 2026.9.8 config coverage for the editable RCC system console.
 *
 * Single source for (1) the frame policy (which config paths a console save may
 * change), (2) the start-up merge (which persisted paths survive a restart),
 * (3) the Korean reasons shown for locked settings and (4) the coverage table
 * in docs/design/OPENCLAW-CONFIG-COVERAGE.md (scripts/gen-config-coverage.js).
 *
 * Classes
 *   A  editable directly in the console; persisted on the system gateway PVC and
 *      recorded in console.agent_config_revision.
 *   B  editable, but validated by RCC policy (models on the RCC provider + model
 *      allowlist, approved internal MCP targets, egress-allowlisted providers,
 *      session-only automation delivery). mirror:'llm'|'catalog' keys are also
 *      written to console.agent_policy (RCC LLM page) and regenerated from it.
 *   C  permanently locked for security: the RCC-generated value always wins.
 *   R  read-only page content (no config key), listed for completeness.
 *
 * Classification is longest-prefix match on config path segments ('*' matches
 * one segment). A path with no matching rule is C (fail closed). Any segment
 * that looks like a credential is C regardless of its rule.
 */

const PAGES = Object.freeze([
  // id, Korean label (Control UI ko), route, kind: config | rpc | readonly
  { id: 'profile', label: '프로필', route: '/settings/profile', kind: 'rpc' },
  { id: 'appearance', label: '화면 설정', route: '/settings/appearance', kind: 'config' },
  { id: 'notifications', label: '알림', route: '/settings/notifications', kind: 'rpc' },
  { id: 'connection', label: 'Gateway(연결)', route: '/settings/connection', kind: 'readonly' },
  { id: 'channels', label: '채널', route: '/settings/channels', kind: 'config' },
  { id: 'communications', label: '커뮤니케이션', route: '/settings/communications', kind: 'config' },
  { id: 'talk', label: '음성 대화', route: '/settings/talk', kind: 'config' },
  { id: 'devices', label: '기기', route: '/settings/devices', kind: 'rpc' },
  { id: 'cloud-workers', label: '클라우드 워커', route: '/settings/cloud-workers', kind: 'config' },
  { id: 'agents', label: '에이전트', route: '/settings/agents', kind: 'config' },
  { id: 'ai-agents', label: '에이전트 기본 설정', route: '/settings/ai-agents', kind: 'config' },
  { id: 'model-providers', label: '모델', route: '/settings/model-providers', kind: 'config' },
  { id: 'search', label: '검색', route: '/settings/search', kind: 'config' },
  { id: 'plugins', label: '플러그인', route: '/plugins', kind: 'rpc' },
  { id: 'plugin-settings', label: '플러그인 설정', route: '/settings/plugins', kind: 'config' },
  { id: 'skills-hub', label: 'Skills', route: '/skills', kind: 'rpc' },
  { id: 'skill-workshop', label: '스킬 워크숍', route: '/skills/workshop', kind: 'rpc' },
  { id: 'skills', label: 'Skills 설정', route: '/settings/skills', kind: 'config' },
  { id: 'mcp', label: 'MCP', route: '/settings/mcp', kind: 'config' },
  { id: 'memory', label: '메모리', route: '/settings/memory', kind: 'config' },
  { id: 'automation', label: '자동화', route: '/settings/automation', kind: 'config' },
  { id: 'security', label: '개인정보 보호 및 보안', route: '/settings/security', kind: 'config' },
  { id: 'secrets', label: '비밀 정보', route: '/settings/secrets', kind: 'config' },
  { id: 'approvals', label: '승인', route: '/settings/approvals', kind: 'rpc' },
  { id: 'infrastructure', label: '인프라', route: '/settings/infrastructure', kind: 'config' },
  { id: 'labs', label: '실험실', route: '/settings/labs', kind: 'config' },
  { id: 'advanced', label: '고급', route: '/settings/advanced', kind: 'config' },
  { id: 'debug', label: '디버그', route: '/debug', kind: 'readonly' },
  { id: 'logs', label: '로그', route: '/logs', kind: 'readonly' },
  { id: 'updates', label: '업데이트', route: '/settings/updates', kind: 'config' },
  { id: 'about', label: '정보', route: '/settings/about', kind: 'readonly' },
]);

// [path, class, page, reason, extra]. prev = status before this change in the
// RCC console (editable | locked | broken), for the coverage table.
const R = (path, cls, page, why, extra = {}) => Object.freeze({ path, cls, page, why, ...extra });
const FS = '파일시스템 경로·작업 공간은 RCC가 관리(PVC)';
const TOOLS = '도구 표면은 RCC 허용 목록 + 거부 목록이 단일 소유(직접 클러스터 쓰기·exec 차단, 변경은 propose_change PR·권한 있는 사용자 승인)';
const MODEL = 'RCC 제공자(rcc/*) 모델만, 허용 목록 검사';
const EGRESS = '외부 제공자 = egress: AGENT_CONSOLE_EGRESS_PROVIDERS 허용 목록만, 키는 SecretRef';

const RULES = Object.freeze([
  R('$schema', 'C', 'advanced', '설정 스키마 참조는 엔진 메타데이터: 사용자 편집 금지', { engineOwned: true }),
  R('storage', 'C', 'advanced', '저장소·암호화·외부 공급자 연결은 RCC가 관리: 업스트림 추가로 자동 개방하지 않음'),
  // ── 고급(advanced) / top level ─────────────────────────────────────────
  R('meta', 'C', 'advanced', '게이트웨이가 자동 기록하는 버전·이행 메타데이터: 사용자 편집 금지, 엔진 기록 보존', { prev: 'editable', engineOwned: true }),
  R('meta.migrations', 'C', 'advanced', '엔진 소유 상태 이행 기록: 사용자 편집 금지, 엔진이 기록한 값은 재시작 시 보존', { engineOwned: true }),
  R('env', 'C', 'advanced', '환경 변수·셸 env = 비밀값 주입·명령 실행 경로', { prev: 'locked' }),
  R('wizard', 'C', 'advanced', '설정 마법사 상태는 RCC 프로비저닝이 소유', { prev: 'locked' }),
  R('diagnostics', 'A', 'advanced', '진단 플래그·캐시 추적(게이트웨이 내부)', { prev: 'locked' }),
  R('diagnostics.otel', 'C', 'advanced', '외부 OTel 수집기로 대화·도구 내용 반출(egress)', { prev: 'locked' }),
  R('logging', 'C', 'advanced', '로그 경로·마스킹·감사는 RCC 감사 요건', { prev: 'locked' }),
  R('logging.level', 'A', 'advanced', '로그 수준', { prev: 'locked' }),
  R('logging.consoleLevel', 'A', 'advanced', '콘솔 로그 수준', { prev: 'locked' }),
  R('logging.consoleStyle', 'A', 'advanced', '콘솔 로그 형식', { prev: 'locked' }),
  R('logging.maxFileBytes', 'A', 'advanced', '로그 파일 크기 한도', { prev: 'locked' }),
  R('telemetry', 'C', 'advanced', '외부 텔레메트리 전송(egress)', { prev: 'locked' }),
  R('accessGroups', 'C', 'advanced', '외부 채널 접근 그룹 — 접근 제어는 RCC RBAC', { prev: 'locked' }),
  R('worktreeRoot', 'C', 'advanced', `git 워크트리 = 파일시스템 쓰기. ${FS}`, { prev: 'locked' }),
  R('worktreeAcceleration', 'C', 'advanced', 'git 워크트리 기능은 RCC에서 사용하지 않음', { prev: 'locked' }),
  R('attachments', 'A', 'advanced', '첨부 파일 보관 시간', { prev: 'locked' }),
  R('surfaces', 'C', 'channels', '전송 표면(채널)별 정책 — 외부 채널은 잠금', { prev: 'locked' }),
  R('proxy', 'C', 'advanced', 'egress 프록시 = 네트워크 경로 변경', { prev: 'locked' }),
  R('secrets', 'C', 'secrets', '비밀은 K8s Secret + SecretRef(RCC_LLM_API_KEY·RCC_MCP_TOKEN)로만', { prev: 'broken' }),
  R('auth', 'C', 'model-providers', '모델 인증 프로필 = 자격 증명(LLM 키는 RCC LLM · API 키 페이지)', { prev: 'locked' }),
  R('update', 'C', 'updates', '이미지는 digest 고정, 업데이트는 RCC 배포 파이프라인만', { prev: 'locked' }),
  R('ui', 'A', 'appearance', 'Control UI 언어·테마·채팅 표시 설정', { prev: 'editable' }),

  // ── 커뮤니케이션 ─────────────────────────────────────────────────────────
  R('messages', 'A', 'communications', '응답 접두사·반응·대기열 등 메시지 동작', { prev: 'editable' }),
  R('transcripts', 'A', 'communications', '녹취록 저장 켜기/자동 시작', { prev: 'locked' }),
  R('tts', 'B', 'communications', `TTS 제공자: ${EGRESS}; 요약 모델은 ${MODEL}`, { prev: 'locked', check: 'egress' }),

  // ── 채널 ─────────────────────────────────────────────────────────────────
  R('channels', 'C', 'channels', '외부 메신저 채널 = 대화 외부 반출 경로(RCC는 알림을 자체 채널로만 전송)', { prev: 'broken' }),
  R('bindings', 'C', 'automation', '채널 라우팅·ACP 바인딩 — 외부 채널 잠금', { prev: 'locked' }),
  R('broadcast', 'C', 'channels', '다중 채널 브로드캐스트', { prev: 'locked' }),

  // ── 음성 대화 ─────────────────────────────────────────────────────────────
  R('talk', 'B', 'talk', `실시간 음성 제공자: ${EGRESS}`, { prev: 'locked', check: 'egress' }),

  // ── 에이전트 / 에이전트 기본 설정 ─────────────────────────────────────────
  R('agents', 'A', 'agents', '이름·이모지·아바타·설명·생각/추론 수준·응답 동작·스킬 목록 등', { prev: 'editable' }),
  R('agents.ownership', 'C', 'agents', '에이전트 소유권 = 사용자 접근 제어(RCC RBAC)', { prev: 'editable' }),
  R('agents.defaults', 'A', 'ai-agents', '전체 에이전트 기본 동작(생각 수준·타임아웃·압축·컨텍스트·스트리밍 등)', { prev: 'editable' }),
  R('agents.defaults.model', 'B', 'ai-agents', `기본/대체 모델 → agent_policy(LLM 페이지)와 동기화, ${MODEL}`, { prev: 'locked', check: 'models', mirror: 'llm' }),
  R('agents.defaults.utilityModel', 'C', 'ai-agents', '보조 모델은 RCC LLM · API 키의 용도별 연결에서 관리', { prev: 'locked' }),
  ...['decisionModel', 'imageModel', 'mediaModels', 'voiceModel', 'pdfModel', 'models', 'modelPolicy'].map((k) => R(`agents.defaults.${k}`, 'B', 'ai-agents', `보조 모델: ${MODEL}`, { prev: 'locked', check: 'models' })),
  R('agents.defaults.params', 'A', 'ai-agents', '모델 파라미터(temperature 등)', { prev: 'editable' }),
  R('agents.defaults.workspace', 'C', 'ai-agents', FS, { prev: 'locked' }),
  R('agents.defaults.cwd', 'C', 'ai-agents', FS, { prev: 'editable' }),
  R('agents.defaults.repoRoot', 'C', 'ai-agents', FS, { prev: 'locked' }),
  R('agents.defaults.sessionStore', 'C', 'ai-agents', FS, { prev: 'editable' }),
  R('agents.defaults.skipBootstrap', 'C', 'ai-agents', 'RCC AGENTS.md(보안 규칙)만 부트스트랩', { prev: 'locked' }),
  R('agents.defaults.skipOptionalBootstrapFiles', 'C', 'ai-agents', 'RCC AGENTS.md(보안 규칙)만 부트스트랩', { prev: 'editable' }),
  R('agents.defaults.sandbox', 'C', 'ai-agents', '샌드박스 = 실행 격리 경계', { prev: 'locked' }),
  R('agents.defaults.elevatedDefault', 'C', 'ai-agents', '권한 상승(elevated) 실행', { prev: 'locked' }),
  R('agents.defaults.heartbeat', 'C', 'ai-agents', '무인 주기 실행 — 시스템 점검은 RCC 스케줄러가 소유', { prev: 'locked' }),
  R('agents.defaults.subagents', 'C', 'ai-agents', `하위 에이전트 = 도구 표면 확대. ${TOOLS}`, { prev: 'locked' }),
  R('agents.defaults.embeddedAgent', 'C', 'ai-agents', '에이전트 런타임 하네스(외부 프로세스)', { prev: 'editable' }),
  R('agents.defaults.systemAgent', 'C', 'ai-agents', '내장 시스템 에이전트 런타임', { prev: 'editable' }),
  R('agents.defaults.authInheritance', 'C', 'ai-agents', '인증 프로필 상속 = 자격 증명', { prev: 'locked' }),
  R('agents.defaults.cliBackends', 'C', 'ai-agents', 'CLI 백엔드 = 외부 프로세스 실행', { prev: 'locked' }),
  R('agents.defaults.tools', 'C', 'ai-agents', TOOLS, { prev: 'locked' }),
  R('agents.defaults.experimental', 'A', 'labs', '실험 기능(결정 도우미 등)', { prev: 'editable' }),
  R('agents.entries.rcc-coding.model', 'C', 'agents', '코딩 모델은 RCC LLM · API 키의 코딩 용도로 연결', { prev: 'locked' }),
  ...['entries.*', 'list.*'].flatMap((e) => [
    R(`agents.${e}.id`, 'C', 'agents', '에이전트 ID·추가/삭제는 RCC가 관리', { prev: 'locked' }),
    R(`agents.${e}.default`, 'C', 'agents', '기본 에이전트 지정은 RCC가 관리', { prev: 'editable' }),
    R(`agents.${e}.model`, 'B', 'agents', `에이전트별 모델: ${MODEL}`, { prev: 'locked', check: 'models' }),
    ...['utilityModel', 'decisionModel', 'models', 'modelPolicy'].map((k) => R(`agents.${e}.${k}`, 'B', 'agents', `에이전트별 보조 모델: ${MODEL}`, { prev: 'locked', check: 'models' })),
    R(`agents.${e}.memory`, 'B', 'agents', `에이전트별 메모리 검색: ${EGRESS}`, { prev: 'editable', check: 'egress' }),
    R(`agents.${e}.tts`, 'B', 'agents', `에이전트별 TTS: ${EGRESS}`, { prev: 'editable', check: 'egress' }),
    ...['workspace', 'cwd', 'agentDir'].map((k) => R(`agents.${e}.${k}`, 'C', 'agents', FS, { prev: 'locked' })),
    R(`agents.${e}.tools`, 'C', 'agents', TOOLS, { prev: 'locked' }),
    R(`agents.${e}.sandbox`, 'C', 'agents', '샌드박스 = 실행 격리 경계', { prev: 'locked' }),
    R(`agents.${e}.heartbeat`, 'C', 'agents', '무인 주기 실행 — RCC 스케줄러가 소유', { prev: 'locked' }),
    R(`agents.${e}.subagents`, 'C', 'agents', TOOLS, { prev: 'locked' }),
    R(`agents.${e}.runtime`, 'C', 'agents', '에이전트 런타임(외부 하네스/ACP)', { prev: 'locked' }),
    R(`agents.${e}.embeddedAgent`, 'C', 'agents', '에이전트 런타임 하네스(외부 프로세스)', { prev: 'editable' }),
  ]),

  // ── 모델 ─────────────────────────────────────────────────────────────────
  R('models', 'C', 'model-providers', 'RCC 용도별 제공자: 제공자·Base URL·여러 키는 RCC LLM · API 키 페이지(허용 호스트 + K8s Secret)', { prev: 'locked' }),
  R('models.providers.rcc.models', 'B', 'model-providers', `RCC 제공자 모델 목록(id·name) → agent_policy.llm_catalog 동기화, ${MODEL}`, { prev: 'locked', check: 'models', mirror: 'catalog' }),

  // ── 검색 / 미디어 / 링크 (tools.*) ───────────────────────────────────────
  R('tools', 'C', 'ai-agents', TOOLS, { prev: 'locked' }),
  R('tools.loopDetection', 'A', 'ai-agents', '반복 호출 감지(안전 장치, 도구 표면 불변)', { prev: 'locked' }),
  R('tools.toolSearch', 'A', 'labs', '도구 스키마 지연 로딩(도구 표면 불변)', { prev: 'locked' }),
  R('tools.web', 'B', 'search', `웹 검색·가져오기 제공자: ${EGRESS} (web 도구 자체는 RCC 거부 목록에 남음)`, { prev: 'locked', check: 'egress' }),
  R('tools.web.fetch.ssrfPolicy', 'C', 'search', 'SSRF 보호 완화 = 내부망 접근', { prev: 'locked' }),
  R('tools.web.fetch.useTrustedEnvProxy', 'C', 'search', 'egress 프록시 경로 변경', { prev: 'locked' }),
  R('tools.media', 'B', 'ai-agents', `미디어 이해 모델·제공자: ${MODEL} / ${EGRESS}`, { prev: 'locked', check: 'egress' }),
  R('tools.links', 'B', 'ai-agents', `링크 이해(URL 가져오기): ${EGRESS}`, { prev: 'locked', check: 'egress' }),
  R('tools.codeMode', 'C', 'labs', '코드 실행 런타임(Node/QuickJS)', { prev: 'locked' }),
  R('tools.exec', 'C', 'ai-agents', '셸 실행(exec) — 영구 차단', { prev: 'locked' }),
  R('tools.elevated', 'C', 'ai-agents', '권한 상승 실행 — 영구 차단', { prev: 'locked' }),
  R('tools.github', 'C', 'ai-agents', 'GitHub 직접 쓰기 = PR·권한 있는 사용자 승인 우회', { prev: 'locked' }),
  R('tools.message', 'C', 'ai-agents', '외부 메시지 전송', { prev: 'locked' }),

  // ── 보안 / 승인 ─────────────────────────────────────────────────────────
  R('security', 'C', 'security', '보안 감사·설치 정책은 RCC 보안 기준', { prev: 'locked' }),
  R('approvals', 'C', 'security', '실행·플러그인 승인 전달(채널) — 승인 우회 방지', { prev: 'locked' }),

  // ── 자동화 ───────────────────────────────────────────────────────────────
  R('commands', 'C', 'automation', '채팅 명령 권한은 RCC가 관리', { prev: 'locked' }),
  R('commands.native', 'A', 'automation', '채널 기본 명령 등록', { prev: 'locked' }),
  R('commands.nativeSkills', 'A', 'automation', '스킬 명령 등록', { prev: 'locked' }),
  R('commands.text', 'A', 'automation', '텍스트 명령(/help 등) 인식', { prev: 'locked' }),
  R('commands.bash', 'C', 'automation', '채팅 ! 셸 명령 = exec', { prev: 'locked' }),
  R('commands.bashForegroundMs', 'C', 'automation', '채팅 ! 셸 명령 = exec', { prev: 'locked' }),
  R('commands.config', 'C', 'automation', '채팅에서 설정 변경 = RCC 정책 우회', { prev: 'locked' }),
  R('commands.mcp', 'C', 'automation', '채팅에서 MCP 서버 변경 = RCC 정책 우회', { prev: 'locked' }),
  R('commands.plugins', 'C', 'automation', '채팅에서 플러그인 설치', { prev: 'locked' }),
  R('commands.debug', 'C', 'automation', '런타임 디버그 명령', { prev: 'locked' }),
  R('commands.restart', 'C', 'automation', '게이트웨이 재시작 명령', { prev: 'locked' }),
  R('commands.ownerAllowFrom', 'C', 'automation', '명령 권한자 = 접근 제어(RCC RBAC)', { prev: 'locked' }),
  R('commands.allowFrom', 'C', 'automation', '명령 권한자 = 접근 제어(RCC RBAC)', { prev: 'locked' }),
  R('hooks', 'C', 'automation', '외부 웹훅 수신(HTTP 인그레스)·Gmail 연동', { prev: 'locked' }),
  R('hooks.internal.enabled', 'A', 'automation', '내장 훅(세션 메모리·부트 등) 켜기/끄기', { prev: 'locked' }),
  R('hooks.internal.entries', 'A', 'automation', '내장 훅 개별 켜기/끄기', { prev: 'locked' }),
  R('cron', 'B', 'automation', '자동화(크론): 켜기·보관·누락 처리. 작업은 agentTurn/systemEvent·세션 전달만(명령/스크립트/웹훅/외부 채널 불가)', { prev: 'locked', check: 'cron' }),
  R('cron.triggers', 'C', 'automation', '스크립트 트리거 = 코드 실행', { prev: 'locked' }),
  R('cron.webhookSsrfPolicy', 'C', 'automation', '웹훅 SSRF 보호 완화 = 내부망 접근', { prev: 'locked' }),

  // ── 세션 ─────────────────────────────────────────────────────────────────
  R('session', 'A', 'ai-agents', '세션 범위·리셋·스레드 바인딩·전송 정책', { prev: 'locked' }),
  R('session.store', 'C', 'ai-agents', FS, { prev: 'locked' }),
  R('session.maintenance', 'C', 'ai-agents', '세션 보관·정리는 RCC 보존 정책이 소유', { prev: 'locked' }),
  R('session.sharing', 'C', 'ai-agents', '공개 공유 링크 = 대화 외부 노출', { prev: 'locked' }),
  R('session.identityLinks', 'C', 'ai-agents', '외부 채널 신원 연결', { prev: 'locked' }),

  // ── 인프라 / 기기 / 클라우드 / 실험실 ───────────────────────────────────
  R('gateway', 'C', 'infrastructure', '게이트웨이 인증·trusted-proxy·바인드·Control UI 경로·HTTP 엔드포인트는 RCC가 생성', { prev: 'locked' }),
  R('gateway.nodes', 'C', 'devices', '노드 페어링·원격 실행', { prev: 'locked' }),
  R('gateway.controlUi.experimental', 'C', 'labs', '사용자 지정 플러그인 UI = 로그인 권한으로 플러그인 JS 실행', { prev: 'locked' }),
  R('browser', 'C', 'infrastructure', '브라우저 자동화 = 임의 웹 접근·코드 실행(SSRF)', { prev: 'locked' }),
  R('nodeHost', 'C', 'infrastructure', '노드 호스트 = 원격 에이전트/워커 실행', { prev: 'locked' }),
  R('discovery', 'C', 'infrastructure', 'mDNS·광역 검색 = 게이트웨이 광고', { prev: 'locked' }),
  R('acp', 'C', 'infrastructure', 'ACP = 외부 코딩 에이전트 프로세스 실행', { prev: 'locked' }),
  R('cloudWorkers', 'C', 'cloud-workers', '원격 클라우드 워커 = 외부 컴퓨트·코드 실행', { prev: 'locked' }),
  R('desktop', 'C', 'labs', '데스크톱 공유·원격 제어', { prev: 'locked' }),

  // ── 메모리 ───────────────────────────────────────────────────────────────
  R('memory', 'A', 'memory', '메모리 인용 표시', { prev: 'locked' }),
  R('memory.search', 'B', 'memory', `메모리 검색·임베딩 제공자: ${EGRESS}; 모델은 ${MODEL}`, { prev: 'locked', check: 'egress' }),
  R('memory.search.extraPaths', 'C', 'memory', `추가 색인 경로 = 파일시스템 읽기 범위. ${FS}`, { prev: 'locked' }),
  R('memory.search.store', 'C', 'memory', `색인 저장 경로. ${FS}`, { prev: 'locked' }),
  R('plugins.entries.*.config.dreaming', 'B', 'memory', `드리밍(메모리 정리): 모델은 ${MODEL}`, { prev: 'locked', check: 'egress' }),

  // ── MCP ──────────────────────────────────────────────────────────────────
  R('mcp', 'C', 'mcp', 'MCP 설정은 RCC가 관리', { prev: 'locked' }),
  R('mcp.sessionIdleTtlMs', 'A', 'mcp', 'MCP 세션 유휴 만료', { prev: 'locked' }),
  R('mcp.servers', 'B', 'mcp', '추가 MCP 서버: 승인된 내부 대상(AGENT_CONSOLE_MCP_TARGETS)만, stdio(command)·헤더·토큰 불가', { prev: 'locked', check: 'mcp' }),
  R('mcp.servers.rccops', 'C', 'mcp', 'RCC MCP 대상·토큰·toolFilter는 RCC가 관리(클러스터 쓰기는 propose_change만)', { prev: 'locked' }),
  R('mcp.apps', 'C', 'mcp', 'MCP 앱 UI 샌드박스 원본·포트 = 게이트웨이 노출면', { prev: 'locked' }),

  // ── Skills / 플러그인 ────────────────────────────────────────────────────
  R('skills', 'C', 'skills', '스킬 외부 디렉터리·설치 관리자(패키지 관리자 실행)·워처는 RCC가 관리(스킬 설치·워크숍은 Skills 페이지 RPC로 허용)', { prev: 'locked' }),
  R('skills.allowBundled', 'A', 'skills', '번들 스킬 허용 목록', { prev: 'locked' }),
  R('skills.limits', 'A', 'skills', '스킬 프롬프트 한도', { prev: 'locked' }),
  R('skills.entries.*.enabled', 'A', 'skills', '스킬 켜기/끄기', { prev: 'editable' }),
  R('plugins', 'C', 'plugin-settings', '플러그인 전역 켜기·로드 경로·슬롯·전역 허용/거부 목록은 RCC가 관리(설치·켜기/끄기는 플러그인 페이지)', { prev: 'locked' }),
  R('plugins.entries.*.enabled', 'B', 'plugin-settings', '플러그인 켜기/끄기: RCC 잠금 플러그인(브라우저·컴퓨터 제어·코드 실행·외부 채널·비밀 저장소 등)은 켤 수 없음', { prev: 'locked', check: 'plugin' }),
  R('plugins.entries.*.config', 'B', 'plugin-settings', `플러그인 설정: ${EGRESS}`, { prev: 'locked', check: 'egress' }),
]);

// Gateway methods (not openclaw.json) that the settings pages call, for the table.
const RPC_ROWS = Object.freeze([
  R('rpc:users.setDisplayName / users.setAvatar / users.prefs.set', 'A', 'profile', '게이트웨이 사용자 프로필(PVC 상태 디렉터리), 감사 기록', { prev: 'editable' }),
  R('rpc:users.github.* / users.authConnect.*', 'C', 'profile', '외부 계정 연결 = 자격 증명', { prev: 'broken' }),
  R('rpc:themes.set', 'A', 'appearance', '테마 선택', { prev: 'editable' }),
  R('rpc:themes.import', 'C', 'appearance', '외부 테마 가져오기(코드/자산)', { prev: 'locked' }),
  R('browser:notifications', 'A', 'notifications', '브라우저 로컬 알림 설정(서버 저장 없음)', { prev: 'editable' }),
  R('rpc:push.*', 'C', 'notifications', '웹 푸시 = 외부 푸시 서비스 egress', { prev: 'locked' }),
  R('rpc:channels.start / logout / pairing.approve, wizard.*', 'C', 'channels', '외부 메신저 채널 연결', { prev: 'broken' }),
  R('rpc:device.pair.* / node.pair.* (승인·삭제), exec.approvals.node.*', 'C', 'devices', '기기·노드 페어링 = 원격 실행 대상 추가', { prev: 'broken' }),
  R('rpc:environments.* / crabbox.*', 'C', 'cloud-workers', '원격 환경 생성', { prev: 'locked' }),
  R('rpc:agents.update (name·emoji·avatar)', 'A', 'agents', '에이전트 표시 정보', { prev: 'editable' }),
  R('rpc:agents.files.set (SOUL·IDENTITY·USER·TOOLS·MEMORY.md)', 'A', 'agents', '페르소나 파일(PVC 작업 공간), AGENTS.md는 RCC 관리', { prev: 'editable' }),
  R('rpc:agents.create / agents.delete', 'C', 'agents', '에이전트 추가·삭제는 RCC가 관리', { prev: 'locked' }),
  R('rpc:models.authSetApiKey / authLogin / probe', 'C', 'model-providers', '모델 키·로그인 = 자격 증명(K8s Secret만)', { prev: 'locked' }),
  R('rpc:webSearch.test', 'C', 'search', '외부 검색 제공자 호출', { prev: 'locked' }),
  R('rpc:plugins.catalog.* / plugins.list / search / inspect', 'A', 'plugins', '마켓플레이스 검색·카테고리·추천/인기·상세(읽기)', { prev: 'editable' }),
  R('rpc:plugins.install', 'B', 'plugins', 'ClawHub 카탈로그(공식·ClawHub)만, 정확한 버전 고정, 이름·버전·게시자·검증 등급을 감사 기록. 외부 제공자·외부 서비스 범주(웹·메일·연동·음성 등, egress 허용 목록 밖)·외부 채널·MCP 서버를 추가하거나 보안 검사 위험·RCC 잠금 기능(브라우저·컴퓨터 제어·셸 샌드박스 등)이면 한국어 사유로 거부. 운영자는 패키지 이름을 AGENT_CONSOLE_EGRESS_PROVIDERS에 추가해 개별 허용', { prev: 'locked', check: 'plugin' }),
  R('rpc:plugins.uninstall / setEnabled / reload / refresh', 'B', 'plugins', '삭제·켜기/끄기·재로드(감사 기록). RCC 잠금 플러그인은 켤 수 없음', { prev: 'locked', check: 'plugin' }),
  R('rpc:plugins.install (npm·git·로컬·아카이브·마켓플레이스)', 'C', 'plugins', '카탈로그 밖 설치 소스 = 공급망 위험', { prev: 'locked' }),
  R('rpc:plugins.credentials.inspect / controlUi.reload / sessionAction', 'C', 'plugins', '플러그인 자격 증명 조회·사용자 지정 UI·세션 동작', { prev: 'locked' }),
  R('rpc:skills.update (enabled)', 'A', 'skills', '스킬 켜기/끄기(API 키·env는 불가)', { prev: 'editable' }),
  R('rpc:skills.install (ClawHub·업로드) / skills.upload.*', 'B', 'skills-hub', '스킬 설치: ClawHub 슬러그·버전 또는 업로드(sha256)를 감사 기록. 의존 바이너리 설치(패키지 관리자 실행)는 불가', { prev: 'broken', check: 'skill' }),
  R('rpc:skills.library.* (쓰기)', 'A', 'skills-hub', '스킬 라이브러리 저장·수정·활성화(PVC 작업 공간, 감사 기록)', { prev: 'broken' }),
  R('rpc:skills.proposals.* / skills.curator.*', 'A', 'skill-workshop', '스킬 워크숍 제안 생성·검토·적용·격리, 큐레이터 고정(감사 기록). exec 등 도구 표면은 RCC 거부 목록 유지', { prev: 'broken' }),
  R('rpc:skills.bins', 'C', 'skills-hub', '스킬 의존 바이너리 = 노드 실행', { prev: 'locked' }),
  R('rpc:mcp.authLogin / mcp.app.callTool', 'C', 'mcp', 'MCP 인증·직접 도구 호출', { prev: 'locked' }),
  R('rpc:migrations.memory.*', 'C', 'memory', '다른 도우미 파일 가져오기(파일시스템)', { prev: 'locked' }),
  R('rpc:cron.add / cron.update / cron.remove / cron.run', 'B', 'automation', '자동화 작업: agentTurn/systemEvent·세션 전달만, 모델 rcc/*', { prev: 'locked', check: 'cron' }),
  R('rpc:secrets.store.set / delete / resolve', 'C', 'secrets', '비밀 저장소 쓰기 — K8s Secret만', { prev: 'broken' }),
  R('rpc:approval.resolve / exec.approval.resolve / grants.revoke', 'C', 'approvals', '승인 처리 = 실행 허가(조회만 허용)', { prev: 'locked' }),
  R('rpc:update.run', 'C', 'updates', '업데이트 실행', { prev: 'locked' }),
  R('browser:Gateway URL·자격 증명', 'C', 'connection', 'RCC 프록시 경로 + 서명 쿠키 티켓으로 고정(브라우저에서 바꾸면 임베드가 끊김)', { prev: 'locked' }),
  R('rpc:status / health / diagnostics.stability', 'R', 'debug', '읽기 전용(설정 키 없음)', { prev: 'editable' }),
  R('rpc:logs.tail', 'R', 'logs', '읽기 전용(설정 키 없음)', { prev: 'editable' }),
  R('rpc:system.info / update.status', 'R', 'about', '읽기 전용(설정 키 없음)', { prev: 'editable' }),
  R('rpc:health / status (연결 상태)', 'R', 'connection', '읽기 전용', { prev: 'editable' }),
]);

const SENSITIVE_KEY = '(token|secret|password|passwd|api[-_]?key|apikey|authorization|cookie|credential|headers|^env$|^auth$|baseurl|clientkey|clientcert|privatekey)';
const SENSITIVE_RE = new RegExp(SENSITIVE_KEY, 'i');
const segs = (p) => (Array.isArray(p) ? p.map(String) : String(p).split('.'));
const COMPILED = RULES.map((r) => ({ rule: r, s: segs(r.path) }));
const prefixOf = (rule, path) => rule.length <= path.length && rule.every((x, i) => x === '*' || x === path[i]);

/** Most specific rule for a config path (null = unclassified -> C). */
function ruleFor(p) {
  const path = segs(p);
  let best = null;
  for (const c of COMPILED) if (prefixOf(c.s, path) && (!best || c.s.length > best.s.length)) best = c;
  return best ? best.rule : null;
}
const CREDENTIAL = Object.freeze({ path: '*', cls: 'C', page: 'advanced', why: '자격 증명(토큰·키·헤더·Base URL)은 콘솔에서 바꿀 수 없음 — K8s Secret/SecretRef만' });
const UNCLASSIFIED = Object.freeze({ path: '*', cls: 'C', page: 'advanced', why: 'RCC 분류에 없는 설정(기본 잠금)' });

/** { cls, rule } for one path, including the credential override and subtree checks. */
function classify(p) {
  const path = segs(p);
  const rule = ruleFor(path) || UNCLASSIFIED;
  if (rule.cls === 'C') return { cls: 'C', rule };
  if (path.some((s) => SENSITIVE_RE.test(s))) return { cls: 'C', rule: CREDENTIAL };
  // Replacing a whole subtree that contains a locked rule is locked.
  const deeper = COMPILED.find((c) => c.rule.cls === 'C' && c.s.length > path.length && path.every((x, i) => c.s[i] === '*' || c.s[i] === x));
  if (deeper) return { cls: 'C', rule: deeper.rule };
  return { cls: rule.cls, rule };
}

/** Serializable rules for the start-up merge: [pattern, persisted?]. Mirrored B keys are regenerated from agent_policy. */
function mergeRules() {
  return {
    rules: RULES.map((r) => [r.path, r.engineOwned === true || (r.cls !== 'C' && !r.mirror)]),
    sensitiveKey: SENSITIVE_KEY,
  };
}

function pageOf(id) { return PAGES.find((p) => p.id === id) || null; }

/** Per-page summary for the RCC console banner and the docs. */
function pageSummary() {
  const all = [...RULES, ...RPC_ROWS];
  return PAGES.map((p) => {
    const rows = all.filter((r) => r.page === p.id);
    const count = (c) => rows.filter((r) => r.cls === c).length;
    return {
      ...p,
      counts: { A: count('A'), B: count('B'), C: count('C'), R: count('R') },
      editable: rows.filter((r) => r.cls === 'A').map((r) => ({ key: r.path, why: r.why })),
      policy: rows.filter((r) => r.cls === 'B').map((r) => ({ key: r.path, why: r.why })),
      locked: rows.filter((r) => r.cls === 'C').map((r) => ({ key: r.path, why: r.why })),
    };
  });
}

module.exports = { PAGES, RULES, RPC_ROWS, SENSITIVE_KEY, ruleFor, classify, mergeRules, pageOf, pageSummary };
