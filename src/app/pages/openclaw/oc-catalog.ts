/**
 * OpenClaw 2026.9.8(이미지 digest d9af04f6…) Control UI 화면 전체 → RCC 네이티브 화면 대응표.
 *
 * 단일 원본:
 *   - RCC 사이드바 'AI 에이전트 → OpenClaw' 메뉴와 /agent/oc/* 라우트
 *   - 화면 목록(전체 화면) 페이지의 커버리지 표(완료/잠금)
 *   - docs/design/OPENCLAW-NATIVE-UI.md (scripts/gen-openclaw-native-ui.mjs)
 *   - backend/dupa-control/rcc-agent-contract.test.js (고정 이미지의 라우트가 하나도 빠지지 않았는지)
 *
 * Angular 의존성 없음(node --test에서 그대로 import).
 *
 * cls: 화면 단위 정책 분류
 *   A  편집 가능(바로 저장, PVC + 감사)
 *   B  편집 가능(RCC 정책 검사 후 저장)
 *   C  잠금(보안상 RCC에서 제공하지 않음 — 화면은 보이되 잠금 사유를 표시)
 *   R  읽기 전용
 *   M  혼합(같은 화면 안에 A/B/C 항목이 섞임, 항목별 분류는 설정 편집기·버튼에 표시)
 * view: 네이티브 화면 종류(oc-pages.ts의 컴포넌트)
 */
export type OcClass = 'A' | 'B' | 'C' | 'R' | 'M';
export type OcView =
  | 'dashboard' | 'agents' | 'agent-settings' | 'sessions' | 'activity' | 'automations' | 'plugins' | 'plugin-settings'
  | 'skills' | 'skill-workshop' | 'skill-settings' | 'approvals' | 'usage' | 'logs' | 'systems' | 'devices' | 'channels'
  | 'debug' | 'about' | 'updates' | 'connection' | 'profile' | 'appearance' | 'secrets' | 'model-providers' | 'config'
  | 'notifications' | 'chat' | 'locked' | 'settings' | 'screens' | 'meetings' | 'question' | 'approval' | 'apps';

export interface OcScreen {
  /** Control UI 라우트 id(As 표의 키) */
  id: string;
  /** Control UI 경로(별칭 포함) */
  ocPath: string;
  aliases?: string[];
  /** RCC 네이티브 경로(/agent/oc/ 아래) */
  rcc: string;
  label: string;
  group: 'main' | 'settings' | 'more';
  view: OcView;
  cls: OcClass;
  /** 이 화면이 부르는 게이트웨이 메서드(고정 번들 분석 결과) */
  methods: string[];
  /** 설정 편집 화면이면 다루는 설정 루트 경로 */
  configPaths?: string[];
  /** 잠금(C) 화면의 한국어 사유 / 혼합 화면의 비고 */
  note?: string;
}

const S = (s: OcScreen) => Object.freeze(s);

export const OC_SCREENS: ReadonlyArray<OcScreen> = Object.freeze([
  // ── 메인 메뉴 ────────────────────────────────────────────────────────────
  S({ id: 'dashboard', ocPath: '/dashboard', rcc: 'dashboard', label: '대시보드', group: 'main', view: 'dashboard', cls: 'R',
    methods: ['health', 'status', 'system.info', 'diagnostics.lanes', 'models.list', 'cron.status', 'usage.status', 'agents.list'] }),
  S({ id: 'agents-home', ocPath: '/agents', rcc: 'agents', label: '에이전트', group: 'main', view: 'agents', cls: 'M',
    methods: ['agents.list', 'agent.identity.get', 'agents.files.list', 'agents.files.get', 'agents.files.set', 'agents.update', 'tools.catalog'],
    note: '이름·이모지·페르소나 파일(SOUL·IDENTITY·USER·TOOLS·MEMORY.md)은 A, AGENTS.md는 RCC 관리, 에이전트 추가·삭제는 C' }),
  S({ id: 'sessions', ocPath: '/sessions', aliases: ['/settings/sessions'], rcc: 'sessions', label: '세션', group: 'main', view: 'sessions', cls: 'M',
    methods: ['sessions.list', 'sessions.catalog.list', 'sessions.reset', 'sessions.compact', 'sessions.delete', 'sessions.patch'],
    note: '목록·메타데이터만 표시(대화 본문은 열지 않음 — 관리자도 다른 사용자의 대화 내용을 읽지 않음). 초기화·압축·삭제는 감사 기록' }),
  S({ id: 'activity', ocPath: '/activity', rcc: 'activity', label: '활동', group: 'main', view: 'activity', cls: 'R',
    methods: ['sessions.list', 'artifacts.list', 'audit.run.inspect'], note: '최근 실행·세션 활동 메타데이터(본문 제외)' }),
  S({ id: 'cron', ocPath: '/automations', aliases: ['/cron'], rcc: 'automations', label: '자동화(크론)', group: 'main', view: 'automations', cls: 'B',
    methods: ['cron.list', 'cron.status', 'cron.get', 'cron.runs', 'cron.add', 'cron.update', 'cron.remove', 'cron.run'],
    note: '작업은 agentTurn/systemEvent · 세션 전달만, 모델 rcc/* (명령·스크립트·웹훅·외부 채널 불가)' }),
  S({ id: 'plugins', ocPath: '/plugins', rcc: 'plugins', label: '플러그인(마켓플레이스)', group: 'main', view: 'plugins', cls: 'B',
    methods: ['plugins.catalog.browse', 'plugins.catalog.categories', 'plugins.catalog.get', 'plugins.inspect', 'plugins.list', 'plugins.install', 'plugins.uninstall', 'plugins.setEnabled', 'plugins.skills.read', 'tools.catalog'],
    note: 'ClawHub 카탈로그(공식·ClawHub)만, 버전 고정·egress/채널/MCP/보안 검사, 이름·버전 감사 기록' }),
  S({ id: 'skills', ocPath: '/skills', rcc: 'skills', label: '스킬', group: 'main', view: 'skills', cls: 'M',
    methods: ['skills.status', 'skills.search', 'skills.detail', 'skills.install', 'skills.update', 'skills.library.list', 'skills.library.read', 'skills.library.save', 'skills.library.mutate', 'skills.securityVerdicts'],
    note: 'ClawHub 설치(B, 감사), 켜기/끄기(A), 의존 바이너리 설치(C)' }),
  S({ id: 'skill-workshop', ocPath: '/skills/workshop', rcc: 'skills/workshop', label: '스킬 워크숍', group: 'main', view: 'skill-workshop', cls: 'A',
    methods: ['skills.proposals.list', 'skills.proposals.inspect', 'skills.proposals.evaluate', 'skills.proposals.apply', 'skills.proposals.reject', 'skills.proposals.requestRevision', 'skills.proposals.quarantine', 'skills.workshop.read'] }),
  S({ id: 'approvals', ocPath: '/settings/approvals', rcc: 'approvals', label: '승인', group: 'main', view: 'approvals', cls: 'R',
    methods: ['approval.history', 'exec.approval.list', 'exec.approval.grants.list', 'plugin.approval.list', 'openclaw.approval.list'],
    note: '조회만 — 승인 처리(허가)·허용 목록 철회는 C' }),
  S({ id: 'usage', ocPath: '/usage', rcc: 'usage', label: '사용량', group: 'main', view: 'usage', cls: 'R',
    methods: ['sessions.usage', 'usage.status', 'sessions.usage.timeseries'] }),
  S({ id: 'logs', ocPath: '/logs', rcc: 'logs', label: '로그', group: 'main', view: 'logs', cls: 'R', methods: ['logs.tail'] }),
  S({ id: 'systems', ocPath: '/systems', rcc: 'systems', label: '시스템 · 환경', group: 'main', view: 'systems', cls: 'R',
    methods: ['environments.list', 'node.list', 'system.info'] }),
  S({ id: 'settings', ocPath: '/settings', rcc: 'settings', label: '설정', group: 'main', view: 'settings', cls: 'M', methods: [], note: '설정 섹션 목록' }),

  // ── 설정 섹션 (/agent/oc/settings/*) ─────────────────────────────────────
  S({ id: 'config', ocPath: '/settings/general', aliases: ['/config'], rcc: 'settings/general', label: '전체 설정(일반)', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.schema', 'config.schema.lookup', 'config.patch'], configPaths: [''],
    note: '게이트웨이 설정 스키마 전체(약 1,550개 키)를 트리·검색으로 편집. 키마다 A/B/C 표시' }),
  S({ id: 'agents', ocPath: '/settings/agents', rcc: 'settings/agents', label: '에이전트 설정', group: 'settings', view: 'agent-settings', cls: 'M',
    methods: ['config.get', 'config.schema', 'config.patch', 'agents.list', 'agents.update', 'agents.files.list', 'agents.files.get', 'agents.files.set'],
    configPaths: ['agents.ownership', 'agents.list', 'agents.entries'] }),
  S({ id: 'ai-agents', ocPath: '/settings/ai-agents', aliases: ['/ai-agents'], rcc: 'settings/ai-agents', label: '에이전트 기본 설정', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.schema', 'config.patch', 'tools.catalog'], configPaths: ['agents.defaults', 'session', 'tools'] }),
  S({ id: 'model-providers', ocPath: '/settings/model-providers', aliases: ['/model-providers'], rcc: 'settings/model-providers', label: '모델', group: 'settings', view: 'model-providers', cls: 'M',
    methods: ['models.list', 'models.authStatus', 'config.get', 'config.patch'], configPaths: ['models', 'auth'],
    note: 'RCC 단일 제공자(rcc): 모델 목록은 B(LLM 정책 동기화), 키·로그인·프로브는 C(LLM · API 키 페이지)' }),
  S({ id: 'model-setup', ocPath: '/settings/model-setup', aliases: ['/model-setup'], rcc: 'settings/model-setup', label: '모델 설정 마법사', group: 'settings', view: 'locked', cls: 'C',
    methods: ['openclaw.setup.detect', 'openclaw.setup.verify', 'agents.update'],
    note: '설정 마법사는 RCC 프로비저닝이 소유합니다. 모델·키는 AI 에이전트 → LLM · API 키에서 바꿉니다.' }),
  S({ id: 'communications', ocPath: '/settings/communications', aliases: ['/communications'], rcc: 'settings/communications', label: '커뮤니케이션', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.patch'], configPaths: ['messages', 'transcripts', 'tts'] }),
  S({ id: 'channels', ocPath: '/settings/channels', aliases: ['/channels'], rcc: 'settings/channels', label: '채널', group: 'settings', view: 'channels', cls: 'C',
    methods: ['channels.status', 'channels.pairing.list', 'plugins.list', 'wizard.next', 'wizard.cancel'], configPaths: ['channels', 'surfaces', 'broadcast'],
    note: '외부 메신저 채널은 대화가 밖으로 나가는 경로라 영구 잠금(상태 조회만)' }),
  S({ id: 'talk', ocPath: '/settings/talk', rcc: 'settings/talk', label: '음성 대화', group: 'settings', view: 'config', cls: 'B',
    methods: ['talk.catalog', 'voicewake.get', 'config.get', 'config.patch'], configPaths: ['talk'] }),
  S({ id: 'search', ocPath: '/settings/search', rcc: 'settings/search', label: '검색', group: 'settings', view: 'config', cls: 'B',
    methods: ['webSearch.status', 'webSearch.test', 'config.get', 'config.patch'], configPaths: ['tools.web'] }),
  S({ id: 'memory', ocPath: '/settings/memory', rcc: 'settings/memory', label: '메모리', group: 'settings', view: 'config', cls: 'M',
    methods: ['doctor.memory.status', 'memory.search', 'config.get', 'config.patch'], configPaths: ['memory'] }),
  S({ id: 'mcp', ocPath: '/settings/mcp', aliases: ['/mcp'], rcc: 'settings/mcp', label: 'MCP', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.patch'], configPaths: ['mcp'] }),
  S({ id: 'skill-settings', ocPath: '/settings/skills', rcc: 'settings/skills', label: '스킬 설정', group: 'settings', view: 'skill-settings', cls: 'M',
    methods: ['skills.status', 'skills.update', 'config.get', 'config.patch'], configPaths: ['skills'] }),
  S({ id: 'plugin-settings', ocPath: '/settings/plugins', rcc: 'settings/plugins', label: '플러그인 설정', group: 'settings', view: 'plugin-settings', cls: 'B',
    methods: ['plugins.list', 'plugins.setEnabled', 'plugins.uninstall', 'config.get', 'config.patch'], configPaths: ['plugins'] }),
  S({ id: 'automation', ocPath: '/settings/automation', aliases: ['/automation'], rcc: 'settings/automation', label: '자동화 설정', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.patch', 'commands.list'], configPaths: ['cron', 'commands', 'hooks', 'bindings'] }),
  S({ id: 'security', ocPath: '/settings/security', rcc: 'settings/security', label: '개인정보 보호 및 보안', group: 'settings', view: 'config', cls: 'C',
    methods: ['config.get'], configPaths: ['security', 'approvals'] }),
  S({ id: 'secrets', ocPath: '/settings/secrets', rcc: 'settings/secrets', label: '비밀 정보', group: 'settings', view: 'secrets', cls: 'C',
    methods: ['secrets.store.list', 'secrets.store.set', 'secrets.store.delete'], configPaths: ['secrets'],
    note: '비밀은 K8s Secret + SecretRef로만(목록 조회만, 값·쓰기 불가)' }),
  S({ id: 'appearance', ocPath: '/settings/appearance', aliases: ['/appearance'], rcc: 'settings/appearance', label: '화면 설정', group: 'settings', view: 'appearance', cls: 'A',
    methods: ['themes.list', 'themes.get', 'themes.set', 'config.get', 'config.patch'], configPaths: ['ui'] }),
  S({ id: 'profile', ocPath: '/settings/profile', aliases: ['/profile'], rcc: 'settings/profile', label: '프로필', group: 'settings', view: 'profile', cls: 'M',
    methods: ['users.self', 'users.list', 'users.setDisplayName', 'users.prefs.get', 'users.prefs.set', 'users.authConnect.catalog', 'users.github.status'],
    note: '표시 이름은 A, 외부 계정 연결(GitHub·모델 계정)은 C' }),
  S({ id: 'notifications', ocPath: '/settings/notifications', rcc: 'settings/notifications', label: '알림', group: 'settings', view: 'notifications', cls: 'C',
    methods: ['push.web.vapidPublicKey', 'push.web.subscribe', 'push.web.preferences.get'],
    note: '웹 푸시는 외부 푸시 서비스 egress라 잠금. RCC 알림은 헤더 알림(종)으로 받습니다.' }),
  S({ id: 'connection', ocPath: '/settings/connection', rcc: 'settings/connection', label: '게이트웨이 연결', group: 'settings', view: 'connection', cls: 'R',
    methods: ['connect', 'health', 'status'], note: 'RCC 프록시 경로 + 서명 쿠키 티켓 + 기기 서명으로 고정' }),
  S({ id: 'devices', ocPath: '/settings/devices', aliases: ['/nodes'], rcc: 'settings/devices', label: '기기 · 노드', group: 'settings', view: 'devices', cls: 'M',
    methods: ['device.pair.list', 'node.list', 'node.pair.list', 'device.pair.remove', 'device.token.revoke', 'node.pair.remove'],
    configPaths: ['gateway.nodes'], note: '목록 조회(R). 페어링 승인·삭제·토큰 회전은 원격 실행 대상 변경이라 C' }),
  S({ id: 'device', ocPath: '/settings/device', rcc: 'settings/device', label: '이 기기', group: 'settings', view: 'connection', cls: 'R',
    methods: ['connect'], note: '이 브라우저의 기기 신원(RCC가 자동 등록, 관리자 범위 상한)' }),
  S({ id: 'device-permissions', ocPath: '/settings/device/permissions', rcc: 'settings/device-permissions', label: '기기 권한', group: 'settings', view: 'locked', cls: 'C',
    methods: ['device.scopes.requestUpgrade', 'device.scopes.waitUpgrade'], note: '기기 권한 상승 요청은 영구 잠금입니다(범위는 RCC가 정한 상한으로 고정).' }),
  S({ id: 'cloud-workers', ocPath: '/settings/cloud-workers', rcc: 'settings/cloud-workers', label: '클라우드 워커', group: 'settings', view: 'locked', cls: 'C',
    methods: ['environments.list', 'environments.prepare', 'environments.destroy', 'crabbox.images.list', 'projects.list'], configPaths: ['cloudWorkers'],
    note: '원격 클라우드 워커 = 외부 컴퓨트·코드 실행이라 영구 잠금입니다.' }),
  S({ id: 'infrastructure', ocPath: '/settings/infrastructure', aliases: ['/infrastructure'], rcc: 'settings/infrastructure', label: '인프라', group: 'settings', view: 'config', cls: 'C',
    methods: ['config.get'], configPaths: ['gateway', 'browser', 'nodeHost', 'discovery', 'acp', 'proxy'] }),
  S({ id: 'labs', ocPath: '/settings/labs', rcc: 'settings/labs', label: '실험실', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.patch'], configPaths: ['agents.defaults.experimental', 'tools.toolSearch', 'tools.codeMode', 'desktop', 'gateway.controlUi.experimental'] }),
  S({ id: 'advanced', ocPath: '/settings/advanced', rcc: 'settings/advanced', label: '고급', group: 'settings', view: 'config', cls: 'M',
    methods: ['config.get', 'config.patch'], configPaths: ['$schema', 'storage', 'meta', 'env', 'wizard', 'diagnostics', 'logging', 'telemetry', 'accessGroups', 'worktreeRoot', 'worktreeAcceleration', 'attachments'] }),
  S({ id: 'updates', ocPath: '/settings/updates', rcc: 'settings/updates', label: '업데이트', group: 'settings', view: 'updates', cls: 'R',
    methods: ['update.status', 'update.run', 'update.runs.get'], configPaths: ['update'],
    note: '이미지는 digest 고정 — 업데이트 실행은 RCC 배포 파이프라인만(C)' }),
  S({ id: 'about', ocPath: '/settings/about', rcc: 'settings/about', label: '정보', group: 'settings', view: 'about', cls: 'R', methods: ['system.info', 'status'] }),
  S({ id: 'lobsterdex', ocPath: '/settings/lobsterdex', aliases: ['/lobsterdex'], rcc: 'settings/lobsterdex', label: 'Lobsterdex', group: 'settings', view: 'locked', cls: 'R',
    methods: [], note: 'Control UI의 장식용 마스코트 도감(설정·데이터 없음). RCC에서는 정보만 표시합니다.' }),

  // ── 기타 화면 (/agent/oc/<id>) ────────────────────────────────────────────
  S({ id: 'chat', ocPath: '/chat', rcc: 'chat', label: '채팅', group: 'more', view: 'chat', cls: 'R', methods: ['chat.history', 'chat.send', 'sessions.resolve'],
    note: 'RCC 오른쪽 AI 대화 패널(헤더 AI 에이전트 버튼)이 대화 화면입니다.' }),
  S({ id: 'new-session', ocPath: '/new', rcc: 'new', label: '새 세션', group: 'more', view: 'chat', cls: 'R', methods: ['sessions.create', 'projects.list'],
    note: '새 대화는 RCC 오른쪽 AI 대화 패널에서 시작합니다.' }),
  S({ id: 'terminal', ocPath: '/terminal', rcc: 'terminal', label: '터미널', group: 'more', view: 'locked', cls: 'C', methods: ['terminal.attach', 'terminal.list', 'terminal.close', 'terminal.upload'],
    note: '터미널(셸 실행)은 영구 잠금입니다(gateway.terminal.enabled=false).' }),
  S({ id: 'dashboards', ocPath: '/dashboards', rcc: 'dashboards', label: '사용자 대시보드', group: 'more', view: 'locked', cls: 'C', methods: ['dashboards.list', 'board.widget.appView'],
    note: '사용자 지정 대시보드 위젯은 플러그인 UI 코드를 실행하므로 잠금입니다. 상태는 대시보드 화면에서 봅니다.' }),
  S({ id: 'custodian', ocPath: '/custodian', rcc: 'custodian', label: '관리 도우미(Custodian)', group: 'more', view: 'locked', cls: 'C', methods: ['openclaw.chat', 'openclaw.chat.history', 'openclaw.changes.list'],
    note: '게이트웨이 자체 설정을 대화로 바꾸는 도우미는 RCC 정책·감사를 우회하므로 잠금입니다(설정은 RCC 설정 화면에서).' }),
  S({ id: 'meetings', ocPath: '/meetings', rcc: 'meetings', label: '회의 기록', group: 'more', view: 'meetings', cls: 'R', methods: ['transcripts.status', 'transcripts.summarize'],
    note: '녹취 상태 조회(R). 외부 회의 녹취 연결은 잠금' }),
  S({ id: 'apps', ocPath: '/apps', rcc: 'apps', label: '앱', group: 'more', view: 'apps', cls: 'R', methods: ['plugins.uiDescriptors', 'plugins.controlUi.list'],
    note: '플러그인이 기여한 UI 목록(읽기). 사용자 지정 플러그인 UI 실행은 잠금(gateway.controlUi.experimental.customPlugins=false)' }),
  S({ id: 'portals', ocPath: '/portals', rcc: 'portals', label: '포털', group: 'more', view: 'locked', cls: 'C', methods: ['portal.list', 'portal.close', 'environments.status'],
    note: '포털(로컬 포트 공개)은 게이트웨이 노출면이라 잠금입니다.' }),
  S({ id: 'workboard', ocPath: '/workboard', rcc: 'workboard', label: '작업 보드', group: 'more', view: 'locked', cls: 'C', methods: ['board.get', 'board.data.read', 'board.action', 'board.event'],
    note: '세션 작업 보드는 위젯 동작(board.action) 실행 표면이라 잠금입니다. 세션 목록은 세션 화면에서 봅니다.' }),
  S({ id: 'worktrees', ocPath: '/worktrees', aliases: ['/settings/worktrees'], rcc: 'worktrees', label: '워크트리', group: 'more', view: 'locked', cls: 'C', methods: ['worktrees.list', 'worktrees.remove', 'worktrees.gc', 'worktrees.restore'],
    note: 'git 워크트리 = 파일시스템 쓰기라 RCC에서 사용하지 않습니다.' }),
  S({ id: 'memory-import', ocPath: '/memory-import', aliases: ['/settings/memory-import'], rcc: 'memory-import', label: '메모리 가져오기', group: 'more', view: 'locked', cls: 'C',
    methods: ['migrations.memory.plan', 'migrations.memory.apply', 'memory.sessionBackfill.preview', 'memory.sessionBackfill.apply'],
    note: '다른 도우미 파일 가져오기(파일시스템 읽기)는 잠금입니다.' }),
  S({ id: 'debug', ocPath: '/debug', rcc: 'debug', label: '디버그', group: 'more', view: 'debug', cls: 'R', methods: ['status', 'health', 'diagnostics.lanes', 'sessions.list'] }),
  S({ id: 'plugin', ocPath: '/plugin', rcc: 'plugin-page', label: '플러그인 페이지', group: 'more', view: 'locked', cls: 'C', methods: ['plugins.controlUi.list', 'plugin.surface.refresh'],
    note: '플러그인이 기여한 사용자 지정 페이지는 플러그인 JS를 로그인 권한으로 실행하므로 잠금입니다.' }),
  S({ id: 'approval', ocPath: '/approve', rcc: 'approve', label: '승인 요청', group: 'more', view: 'approval', cls: 'R', methods: ['approval.get', 'approval.resolve'],
    note: '승인 요청 조회(R). 승인 처리는 C' }),
  S({ id: 'question', ocPath: '/ask', rcc: 'ask', label: '질문 카드', group: 'more', view: 'question', cls: 'R', methods: ['question.list', 'question.get'],
    note: '대기 중인 질문 조회(R). 답변은 RCC 대화 패널에서' }),
  S({ id: 'screens', ocPath: '', rcc: 'screens', label: '전체 화면 목록', group: 'main', view: 'screens', cls: 'R', methods: [], note: 'RCC 전용: 모든 Control UI 화면과 커버리지' }),
]);

/**
 * 고정 이미지(OpenClaw 2026.9.8, control-ui-core 라우트 표 As + 승인/질문)의 라우트 id 전체.
 * 계약 테스트가 OC_SCREENS에 하나도 빠지지 않았는지 확인한다.
 */
export const PINNED_CONTROL_UI_ROUTES: ReadonlyArray<string> = Object.freeze([
  'settings', 'chat', 'terminal', 'dashboard', 'dashboards', 'custodian', 'new-session', 'activity', 'meetings', 'apps', 'portals',
  'agents-home', 'agents', 'channels', 'connection', 'config', 'profile', 'communications', 'appearance', 'lobsterdex', 'device',
  'device-permissions', 'notifications', 'security', 'secrets', 'advanced', 'approvals', 'automation', 'mcp', 'memory', 'search',
  'talk', 'infrastructure', 'labs', 'updates', 'about', 'ai-agents', 'model-setup', 'model-providers', 'memory-import', 'workboard',
  'worktrees', 'sessions', 'systems', 'usage', 'debug', 'logs', 'skill-workshop', 'skills', 'skill-settings', 'plugins',
  'plugin-settings', 'cron', 'devices', 'cloud-workers', 'plugin', 'approval', 'question',
]);

export const OC_BASE = '/agent/oc';
export function ocUrl(s: Pick<OcScreen, 'rcc'>): string { return `${OC_BASE}/${s.rcc}`; }
export function screenByRcc(rcc: string): OcScreen | null { return OC_SCREENS.find((s) => s.rcc === rcc) ?? null; }
export function screenById(id: string): OcScreen | null { return OC_SCREENS.find((s) => s.id === id) ?? null; }

export const CLASS_LABEL: Record<OcClass, string> = { A: 'A 편집', B: 'B RCC 정책', C: 'C 잠금', R: '읽기 전용', M: '혼합(A/B/C)' };
