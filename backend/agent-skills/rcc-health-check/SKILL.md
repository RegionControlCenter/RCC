---
name: rcc-health-check
description: RCC 전체 헬스체크 절차(네임스페이스별 워크로드·Pod·이벤트 점검과 판정). "상태 알려줘", "점검해줘", 예약 시스템 점검에 사용한다.
version: "1.0.1"
---

# RCC 헬스체크

## 절차 (읽기 전용)
1. `cluster_summary`로 노드·네임스페이스 개요를 본다.
2. 네임스페이스마다 `list_pods`: `polyon-rcc`, `polyon-rcc-data`, `polyon-rcc-change`. (`polyon-rcc-agent`는 격리되어 rccops 도구로 조회되지 않습니다. 미확인을 경고로 세지 않습니다.)
   - 판정 기준: Running+Ready, 최근 재시작 증가, Pending/CrashLoopBackOff/ImagePullBackOff/Error, 오래된 Terminating.
3. 이상 징후가 있는 네임스페이스는 `list_events`(Warning 위주)로 원인 후보를 모은다.
4. 핵심 워크로드 누락 확인: `polyon-rcc-web`, `polyon-rcc-backend`, `polyon-rcc-maintenance`, `polyon-supabase-postgres-0`, `polyon-supabase-auth|rest|storage`, `polyon-gitea`, `polyon-gitea-postgres`.
   - 에이전트 평면(`rcc-ops-mcp`, `rcc-system-agent`, 사용자별 `oc-<hash>`)은 관리 → AI 에이전트 → 게이트웨이 탭이 따로 점검한다. 이 점검이 실행 중이라는 사실 자체가 MCP·시스템 게이트웨이 가동의 근거다.
   - 과거 재시작 1회처럼 증가하지 않는 이력은 정보로만 적고 WARN 근거로 쓰지 않는다.
5. 필요한 경우에만 `pod_logs`(짧은 tail)로 오류를 확인한다. 로그의 비밀값은 인용하지 않는다.

## 출력 형식
- 첫 줄: 한 문장 요약.
- `- [네임스페이스] 발견 사항` 형태의 목록(정상인 영역은 한 줄로 묶는다).
- 조치 제안(필요할 때만, 적용은 PR 제안으로만).
- 마지막 줄은 반드시 `STATUS: OK` / `STATUS: WARN` / `STATUS: CRITICAL` 중 하나.
  - CRITICAL: 핵심 워크로드 미가동, 데이터 권위(Supabase postgres/Gitea) 장애, 반복 CrashLoop.
  - WARN: 재시작 증가, Warning 이벤트 반복, 일부 Pending, 용량 경고.
