# PolyON OS Shell 업무·명령 커버리지 평가

작성: 2026-10-11. 범위: 가져온 원본과 현재 PolyON 소스 전수 대조 및 직전 배포 시험 기록 검토. 이번 작업에서 운영 설정 변경·배포·변경 실행은 하지 않았다.

## 판정

**현재 13개 명령으로 모든 RCC 운영 업무를 보장할 수 없다.** 명령 미등록, 실행기 미연결, 정책 비활성, 관측 정보 부족이 각각 존재한다. Shell 구조 자체의 제약은 아니다. 기존 PolyON 기능을 공통 계약에 연결하거나, 없는 도메인 실행·검증 기능을 추가하면 확장할 수 있다.

원본 기본 명령은 **57개(조회38/변경19)**, PolyON은 **13개(조회·계획11/제안·요청2)**다. 두 집합은 업무와 제품 구조가 다르므로 13/57을 이식률로 표시하면 안 된다. 원본의 command-providers.js는 설치 모듈의 서명된 명령 계약을 동적으로 읽는다. packages/contracts/fixtures의 Kubernetes·Ceph·관측 명령은 계약 시험 자료이며, 실제 설치·가용 명령 수로 합산하지 않았다. 원본57개는 전체 생태계 명령의 상한이 아니다.

원본 기준: OpenSphere-console dd70d2158c5461a6bc5864da1ee0cfff0555cea4, IMPORT-REVISION.txt. PolyON 기준: 현재 작업 사본 backend/os-shell/commands.js 및 실행 경로. 라이브 카탈로그를 이번에 재수집하지 않았으므로 모든 호스트·사용자의 현재 권한을 보장하는 보고서는 아니다.

## 1. 업무별 지원과 공백

| 업무 | 조회·증거 | 변경·실행 | 결과 검증 | 판정/보강 |
|---|---|---|---|---|
| Pod 장애 조사 | 상태·상세·이벤트·현재/직전 로그 | 조사만 지원 | 상태 재조회 가능; 업무 응답 검증은 별도 | 기본 조사 가능. 자원 추세·최근 배포 변경 증거 보강 |
| 워크로드 재시작·확장·배포 복구 | 지정 리소스 상세 | 변경 제안 가능. 기존 rcc-agent-k8s 적용 실행기 미연결 | 전용 작업 상태·rollout·서비스 검증 명령 없음 | 제안만 가능. 실제 조치 완료로 보고하면 안 됨 |
| Ingress 생성·수정 | 계획에서 서비스/포트/class 확인 | 전용 승인 실행기 구현·배포. 두 지정 namespace, 제한된 선언만 | spec 재조회 및 공개IPv4 루트 HTTPS 확인 | 부분 지원. 실제2인 승인→운영 쓰기 전체 시험 미수행 |
| 도메인 연결 | A/AAAA/CNAME 조회 | DNS 쓰기 명령 없음; 관리 대상 정보 대기 | 공개 DNS·HTTPS 부분 확인 | 조회만 가능 |
| 인증서 | HTTPS 신뢰·만료 확인 | 기존 Traefik letsencrypt 계획 지원. cert-manager 계획은 컨트롤러·Issuer 필요 | 실제 TLS 확인 | 기존 경로 검증 가능. CC1 cert-manager 미설치 |
| k3s 설정 | 호스트 권한·수집 시각·관리 파일digest | tlsSans/maxPods/podPidsLimit 계획·유지보수 요청. CC1 실제 실행 비활성 | 실행 코드에 service active/Node Ready/복구 경로 | 계획 가능, 현재 실운영 변경 불가. 모든 k3s 옵션 지원 아님 |
| 호스트 사용량·추세 | Beszel 시계열 API 이미 구현(1h/12h/24h/1w/30d) | 해당 없음 | 출처·관측 시각·누락/신선도 확인 필요 | 기존 기능을 Shell에 연결하면 됨. 실시간 데이터 가용성 별도 검증 |
| 호스트 로그·서비스 재시작 등 | journal.query 등 기존 작업 API | 기존 typed 작업·승인·영수증 경로 있음 | 작업 상세·서명 결과 경로 있음 | Shell 에이전트 연결 미구현. 호스트별 권한/기능 활성화 확인 필수 |
| 백업·복구 점검 | 에이전트 증거 명령 없음 | 현재13개에 해당 명령 없음 | 복구 성공 증거·복원 시험 조회 없음 | 소유자/제품/저장소 확인 후 도메인 계약 필요 |
| 운영 문서 | manual-api 읽기·검색 기존 구현 | 읽기 전용 | 문서 revision/출처 제공 필요 | Shell 도구 미연결. 새 문서 엔진 재개발보다 기존 기능 연결 우선 |
| 장기 작업·변경 추적 | 세션 연속성·제안 목록 있음 | 제안/요청이 승인·적용과 분리 | 에이전트용 원요청 상태·결과 조회 보강 필요 | 작업 식별자로 추적해야 함. 대화의 완료 표현을 증거로 쓰지 않음 |
| 스킬·기억·전문 에이전트 | 기본 스킬 읽기는 활용 | 기억·하위 에이전트 도구 차단 유지 | 필요 기능별 별도 검증 | 원본 R2D2 재구현 대신 OpenClaw 기능을 적절히 사용 |

## 2. 기존 PolyON 리소스 재사용 후보

- backend/opensphere-console-backend/beszel-metrics-api.js: 권한·호스트 바인딩·범위 제한된 시계열 읽기. 현재 Shell에 없음. **지표 기능 자체가 전혀 없는 것이 아니라 에이전트 노출이 빠진 것**이다.
- manual-api.js: 출하 문서 조회·검색. 의미 검색·임베딩·수집 시스템까지 존재한다고 해석하지 않는다.
- operation-api.js: 15개 typed 작업 유형. 아래 모든 유형은 소스 구현 목록이지 CC1 활성 기능 목록이 아니다. journal.query, service.restart, host.reboot, package.refresh, package.update, kernel.update, network.configure, mount.configure, filesystem.grow, osimage.stage, osimage.rollback, ssh.protection.enable, ssh.ban, ssh.unban, k3s.configure. 현재 agent 연결은 제한된 k3s 계획/상태/요청뿐이다.
- agent-api.js: 사용자 대화·세션·제안·승인·스킬 정책. 변경 작업 상태 조회와 에이전트 호출 계약은 추가 연결 필요.
- backend/network-reconciler: 승인 네트워크 변경만 적용. 다른 워크로드 변경 대기열을 처리하지 않는다.

## 3. 보강 우선순위

1. **P0: 실행 결과 추적** — 원래 요청/제안/호스트 작업 식별자로 대기·승인·적용·실패·불확실·검증을 조회. 완료된 변경을 다시 제출하지 않고 조사할 수 있어야 함.
2. **P1: 운영 증거 확장** — 기존 Beszel 지표·호스트 로그·문서 조회를 연결하고, 배포 이력/원하는세대·관측세대/rollout 증거를 추가. 원인 판정의 신뢰도를 먼저 올림.
3. **P1: 대표 복구 작업 완결** — 재시작 또는 배포 롤백 한 업무를 정해 계획→승인→적용→rollout→서비스 확인까지 연결. 기존 승인 체계를 사용하고 실제 적용 실행기 공백부터 해소.
4. **P2: 네트워크·k3s 완결** — 승인된 시험 대상으로 Ingress 전체 변경 경로 검증. DNS 관리 대상 확정 후 쓰기 연결. k3s는 유지보수·실행 활성화가 준비된 대상에서 제한 옵션을 검증.
5. **P3: 백업·복구와 나머지 제품 업무** — 실제 제품 소유자의 상태·실행·증거 계약에 맞춰 확장. 원본 R2D2 정책·모듈 명령을 무조건 복사하지 않음.

위 명령 이름과 계획은 보강 제안이며 이번 평가에서 새 명령을 구현하지 않았다.

## 4. 충분성을 유지하는 방법

업무 목록을 제품 지원 계약으로 유지하고 각 업무에 discover/read/plan/apply/status/verify 단계와 필요 권한·실행기를 연결한다. 일반 read가 아니라 계획이거나 verify인 현재 명령도 실제 의미를 구분해 표기해야 한다. 스킬이 요구하는 도구·인자·결과 필드가 실제 카탈로그와 맞는지 검사한다.

회귀 검증은 ①명령 존재·인자 계약 ②서버 권한·실행기 가용성 ③현실적인 장애/정상 시나리오 ④같은 작업 식별자에 대한 결과 검증을 포함한다. 한 업무의 모든 필요한 단계가 통과해야 지원 완료로 표시한다. 미지원일 때는 이유·빠진 기능을 반환하며 임의 셸 실행으로 우회하지 않는다. 기존537건 통과는 당시 구현의 회귀 결과이지 모든 업무 지원의 보장이 아니다.

## 5. 현재 PolyON 명령 전수 목록

| 명령 | 에이전트 도구 | 계약 종류 |
|---|---|---|
| `polyon.certificate.plan` | `certificate_plan` | read |
| `polyon.node.config.status` | `node_config_status` | read |
| `polyon.node.config.request` | `node_config_request` | proposal |
| `polyon.k3s.config.plan` | `k3s_config_plan` | read |
| `polyon.ingress.verify` | `ingress_verify` | read |
| `polyon.ingress.plan` | `ingress_plan` | read |
| `polyon.domain.status` | `domain_status` | read |
| `polyon.cluster.summary` | `cluster_summary` | read |
| `polyon.pods.list` | `list_pods` | read |
| `polyon.resources.describe` | `describe_resource` | read |
| `polyon.events.list` | `list_events` | read |
| `polyon.pods.logs` | `pod_logs` | read |
| `polyon.changes.propose` | `propose_change` | proposal |

## 6. 원본 기본57개 전수 대응표

동일 이름 이식 여부가 아니라 업무 의미에 대한 대응이다. 부분 대응은 동등한 계약·전체 검증을 보장하지 않는다.

| 원본 명령 | 원본 종류 | PolyON 대응 | 근거/남은 작업 |
|---|---|---|---|
| `console.release.status` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.registry.connection.status` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.packages.list` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.versions.count` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.versions.list` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.cleanup.plan` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.cleanup.apply` | write | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.versions.restore` | write | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.registry.operation` | read | 미연결: 기존 레지스트리 관리 | 현재 에이전트 도구 없음. 업무 필요성부터 확인 |
| `console.modules.status` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.plan` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.enable` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.disable` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.uninstall` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.rollback` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.update` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.configure` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.candidate.import` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.agent.budget.status` | read | 재설계 대상: 기존 R2D2 정책 | OpenClaw·PolyON 정책으로 대체/재설계 |
| `console.agent.budget.update` | write | 재설계 대상: 기존 R2D2 정책 | OpenClaw·PolyON 정책으로 대체/재설계 |
| `console.agent.semantic-routing.status` | read | 재설계 대상: 기존 R2D2 정책 | OpenClaw·PolyON 정책으로 대체/재설계 |
| `console.agent.semantic-routing.update` | write | 재설계 대상: 기존 R2D2 정책 | OpenClaw·PolyON 정책으로 대체/재설계 |
| `console.setup.read` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.changes.read` | read | 부분 대응: agent-api proposals | 제안·승인 있음. 원본 변경 이력 읽기 도구 미등록 |
| `console.data.catalog` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.audit.events` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.backbone.status` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.source.catalog` | read | 미연결: 소스 읽기·검색 | 현재 도구 없음. 소스는 실운영 증거를 대체하지 않음 |
| `console.source.head` | read | 미연결: 소스 읽기·검색 | 현재 도구 없음. 소스는 실운영 증거를 대체하지 않음 |
| `console.source.read` | read | 미연결: 소스 읽기·검색 | 현재 도구 없음. 소스는 실운영 증거를 대체하지 않음 |
| `console.source.search` | read | 미연결: 소스 읽기·검색 | 현재 도구 없음. 소스는 실운영 증거를 대체하지 않음 |
| `console.manual.catalog` | read | 기존 기능·미연결: manual-api.js | PolyON 문서 읽기 기능 있음. Shell 도구 미등록 |
| `console.manual.search` | read | 기존 기능·미연결: manual-api.js | PolyON 문서 읽기 기능 있음. Shell 도구 미등록 |
| `console.manual.read` | read | 기존 기능·미연결: manual-api.js | PolyON 문서 읽기 기능 있음. Shell 도구 미등록 |
| `console.knowledge.status` | read | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.reembed` | write | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.modules.sync` | write | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.release.inspect` | read | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.release.apply` | write | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.release.operation` | read | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.knowledge.release.resume` | write | 재설계 대상: 기존 Knowledge 소유자 | 문서 검색·수집 기반과 계약 확인 필요 |
| `console.logs.pod` | read | 부분 대응: polyon.pods.logs | 현재/직전 제한 로그 조회. 원본 페이지·소스 변경 계약은 동일하지 않음 |
| `console.agent.history.catalog` | read | 부분 대응: agent-api sessions | 대화 저장·연속성 구현. 과거 대화 검색 도구 미등록 |
| `console.agent.history.read` | read | 부분 대응: agent-api sessions | 대화 저장·연속성 구현. 과거 대화 검색 도구 미등록 |
| `console.agent.memory.list` | read | 미연결: OpenClaw memory | 현재 에이전트 기억 도구 정책 차단 |
| `console.agent.memory.save` | write | 미연결: OpenClaw memory | 현재 에이전트 기억 도구 정책 차단 |
| `console.agent.memory.correct` | write | 미연결: OpenClaw memory | 현재 에이전트 기억 도구 정책 차단 |
| `console.agent.memory.forget` | write | 미연결: OpenClaw memory | 현재 에이전트 기억 도구 정책 차단 |
| `console.skills.catalog` | read | 업스트림 대체: OpenClaw native skills | 기본 스킬 발견·읽기 사용. 원본 명령 직접 이식 아님 |
| `console.skills.read` | read | 업스트림 대체: OpenClaw native skills | 기본 스킬 발견·읽기 사용. 원본 명령 직접 이식 아님 |
| `console.diagnostics.shell` | read | 미연결: 기존 Console 기반 기능 | 현재13개에 대응 없음. PolyON 기능과 필요성 추가 확인 |
| `console.requests.inspect` | read | 부분 대응: createCommandControl.inspect | 공통 계층 요청 조회 구현. 에이전트 전용 조회 도구 미등록 |
| `console.modules.catalog` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.inspect` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.install` | write | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.operation` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
| `console.modules.verify` | read | 재설계 대상: 기존 Extension Controller | PolyON 제품·플러그인 소유자와 실행기에 맞춰야 함 |
