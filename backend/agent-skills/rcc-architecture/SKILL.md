---
name: rcc-architecture
description: PolyON RCC(CC1) 구성·네임스페이스·Supabase·Gitea·인증·NetworkPolicy·배포·매뉴얼 지식. RCC 구조나 "어디서 무엇이 도는지" 질문에 먼저 읽는다.
version: "1.1.0"
---

# RCC 아키텍처 지식 (CC1, rcc.cc1.opl.io.kr)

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
- Ingress/Certificate 쓰기는 **Gitea PR**로만: 요청 → `rcc-agent-network/` PR → 별도 운영자 승인 → 병합·서명 검증 → polyon-network-reconciler → 적용 spec 조회. 현재 실행기는 이 네트워크 범위만 담당한다. 다른 `rcc-agent-k8s/` 변경은 실행기가 확인되지 않았으므로 자동 적용을 약속하지 않는다.
- k3s 호스트 설정은 별도의 typed host operation `k3s.configure` 경로다. Shell은 요청만 만들며 호스트 권한·정책·유지보수·권한 있는 사용자 승인·서명 계획·노드 실행기·복구 검증을 통과해야 한다. 기존 CC1 호스트 실행은 기본 비활성이다.
- 에이전트는 `propose_change`로 PR만 만든다. 직접 적용·재시작·삭제는 하지 않는다.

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
