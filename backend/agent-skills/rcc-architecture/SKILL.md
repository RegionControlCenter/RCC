---
name: rcc-architecture
description: PolyON 중앙 RCC 구성·네임스페이스·Supabase·Gitea·인증·NetworkPolicy·배포·매뉴얼 지식. RCC 구조나 "어디서 무엇이 도는지" 질문에 먼저 읽는다.
version: "1.4.0"
---

# 중앙 RCC 아키텍처 지식 (rcc.opl.io.kr)

## 중앙 대상 유지
- `agent_status.managedClusters`에서 대상을 발견하고 `fleet_status`로 현재 상태를 확인한다. CC1도 포함해 모든 Kubernetes 조회·계획·검증에 같은 `clusterId`를 명시한다. 전체 상태 질문은 여러 대상을 각각 읽고, 변경 대상이 모호하면 필요한 대상만 확인한다.
- `route_evaluate`를 쓰는 진단·재시작 경로에도 `intent.target.clusterId`를 넣는다. 계획의 `clusterUid`를 변경 요청의 `expectedClusterUid`에 그대로 보존하고, UID·세대·안정된 요청 식별자를 함께 유지한다. 원격 실패를 CC1 조회나 새 요청으로 대체하지 않는다.
- 중앙 대표 주소는 https://rcc.opl.io.kr 이다. CC1 전용 앱·이미지 반입·저장소·인증서 지식을 SP1·CC2의 현재 구성으로 가정하지 않는다. 대상의 등록 변경 범위와 실제 계획을 확인한다. Linux 보고 조회는 OS 변경 권한이 아니다.


- 중앙 RCC는 CC1에 위치하며 CC1·SP1·CC2를 별도 관리 대상으로 조회·승인형 제어한다. 공개 대표 주소는 https://rcc.opl.io.kr 이며, 물리 호스트·기존 controlCenterId는 바꾸지 않는다.
- 변경 대상은 clusterId와 고유 clusterUid로 구분하며, 원격 연결 오류를 CC1 자료로 대체하지 않는다. 등록됐다는 사실과 실제 현재 상태를 구분한다.

## 네임스페이스와 워크로드
| 네임스페이스 | 워크로드 | 역할 |
| --- | --- | --- |
| `polyon-rcc` | `polyon-rcc-web`(nginx, Angular 셸), `polyon-rcc-backend`(Node API, 컨테이너 `api`), `polyon-rcc-maintenance`(같은 이미지, 유지보수 코디네이터), `polyon-notification-dispatcher`(외부 알림 채널) | RCC 앱 평면. Ingress `polyon-rcc`(traefik, TLS certresolver `letsencrypt`) |
| `polyon-rcc-data` | `polyon-supabase-postgres`(StatefulSet, PVC 20Gi), `polyon-supabase-auth`(GoTrue), `polyon-supabase-rest`(PostgREST), `polyon-supabase-storage`(PVC 50Gi) | 인증·권한·업무 데이터·감사의 정본(Supabase) |
| `polyon-rcc-change` | `polyon-gitea`(PVC 10Gi), `polyon-gitea-postgres`(PVC 8Gi) | 선언형 변경 정본(Gitea, 저장소 `polyon/cc1-config`, 보호 브랜치 권한 있는 사용자 승인) |
| `polyon-rcc-agent` | `rcc-ops-mcp`(읽기 전용 K8s 도구 + 변경 제안), 사용자별 `oc-<hash>` 게이트웨이, `rcc-system-agent` | AI 에이전트 평면 |

## 인증·권한
- 로그인은 Supabase Auth(GoTrue) 세션. 관리 쓰기는 MFA(AAL2) step-up이 필요하다.
- 권한 예: `console.agent.use`, `console.agent.admin`, `console.agent.approve`, `console.git.change`. console-admins 역할이 관리 기능을 가진다.
- 백엔드는 Supabase에 `opensphere_console_backend` 역할(NOBYPASSRLS)로 접근하며 RLS가 사용자별 행을 지킨다.

## 변경 통제
- 자기 버전·기능은 `agent_status`로 확인한다. 폴 (Pol) 빌드, 실행 중인 OpenClaw 엔진, 설정된 모델, 현재 제공 도구를 구분하며 문서 버전이나 승인된 이미지가 실행 증거는 아니다.
- Ingress 제어는 검토 → `propose_change` → Gitea PR (Pull Request) → 권한 있는 사용자 승인 → 병합 → polyon-network-reconciler → 영수증 검증이다. 생성자는 승인 권한과 추가 인증이 있으면 자신의 요청도 승인할 수 있다. 에이전트 자체에 직접 변경 권한이 없다는 이유로 지원하는 승인형 제어까지 불가능하다고 답하지 않는다.
- 생성·수정은 `ingress_plan`, 삭제는 `ingress_delete_plan`을 먼저 사용한다. 삭제에는 검토한 expectedUid/expectedGeneration/expectedResourceDigest가 필수다. 실행기는 식별자와 설정을 다시 확인하고 원자적 삭제 조건을 사용하며, 없어진 것을 관측한 뒤 성공 영수증을 남긴다. 결과 불명은 재삭제하지 않는다.
- 중앙 원격 변경의 관리 범위는 등록된 대상의 polyon-rcc-change다. 기존 로컬 경로의 네트워크 범위는 polyon-rcc와 polyon-rcc-change다. RCC 관리 Ingress(polyon-rcc/polyon-rcc), 다른 관리자나 Git이 소유한 Ingress, Certificate 삭제는 제외한다. Certificate는 typed apply만 지원한다. 다른 `rcc-agent-k8s/` 자원 변경은 자동 적용을 약속하지 않는다.
- `request_status`로 원래 요청의 승인·실행 상태를 읽는다. 제안·승인 대기·적용·접속 검증·업무 정상은 구분한다.
- k3s 호스트 설정은 별도의 typed host operation `k3s.configure` 경로다. Shell은 요청만 만들며 호스트 권한·정책·유지보수·권한 있는 사용자 승인·서명 계획·노드 실행기·복구 검증을 통과해야 한다. 기존 CC1 호스트 실행은 기본 비활성이다.
- Deployment 재시작은 제공된 `deployment_restart_plan`과 `deployment_restart_request`의 설치된 제한 실행 범위에서만 승인형으로 요청한다. 셸이나 임의 삭제로 우회하지 않는다.

## NetworkPolicy (기본 거부 + 명시 허용)
- `polyon-rcc`: `polyon-rcc-default-deny-ingress`, web/backend/maintenance ingress 정책. 백엔드는 web, Gitea(웹훅 8080) 등에서만 들어온다.
- `polyon-rcc-data`: `polyon-supabase-default-deny`, postgres/console ingress.
- `polyon-rcc-change`: `polyon-gitea-default-deny-ingress`, api/postgres ingress.
- `polyon-rcc-agent`: `agent-default-deny`, 게이트웨이 ingress는 백엔드만, MCP ingress는 게이트웨이만, MCP egress는 DNS·API 서버·백엔드 내부 엔드포인트만.

## 배포
- `deploy/rcc/deploy-cc1.sh`: arm64 이미지 빌드(태그 `<commit12>-<UTC시각>`) → k3s import → Supabase/Gitea 권위 설치 → 에이전트 평면 → web/backend/RBAC/Ingress 적용 → 내부 HTTP·권위 준비 확인 → Headlamp 무변경 확인.
- 이미지: `polyon-rcc-web`, `polyon-rcc-backend`(maintenance 공용), `polyon-rcc-ops-mcp`. 롤백은 이전 태그로 되돌리는 변경으로 한다.

## 매뉴얼
- RCC 매뉴얼은 `/manual`(문서 소스 `docs/manual/*`, 예: `RCC-AI-AGENT.md`, `02-K8S-CLUSTER-CEPH.md`, `03-USER-AUTH.md`). 답변에서 관련 매뉴얼 경로를 안내할 수 있다.

## 답변 원칙
- 위 지식은 배경일 뿐이다. 현재 상태는 반드시 rccops 도구로 확인한 근거로 말한다.

## 중앙 현황 조회
- 홈 대시보드는 등록 클러스터 카드와 Linux 보고 목록을 표시한다. 22는 `fleet_status`로 노드·활성 파드 준비·완료 작업·버전·현재 프로세서/메모리와 측정 범위를 읽는다. 등록, 현재 관측, 이력, 실제 업무 기능은 구분한다.
- `host_status`는 기존 호스트 읽기 권한·센터 배정을 재검증해 목록/상세를 제공한다. 실제 호스트 식별자로 조회하며 중앙 controlCenterId는 cc1로 유지될 수 있다. 운영체제·커널·가동 시간·루트 디스크·부하·실패 서비스·부분 수집을 보고할 수 있지만 원격 OS 실행 권한을 추가한 것은 아니다.
