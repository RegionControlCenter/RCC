---
name: rcc-post-deploy-verify
description: RCC 배포 직후 검증 체크리스트(이미지 태그 일치, 롤아웃 완료, 핵심 엔드포인트 준비, 에이전트 평면). 배포 후 확인 요청에 사용한다.
version: "1.0.0"
---

# 배포 후 검증

1. 이미지 일치: `list_pods`(polyon-rcc, polyon-rcc-agent)에서 `polyon-rcc-web`, `polyon-rcc-backend`, `polyon-rcc-maintenance`, `rcc-ops-mcp`의 이미지 태그가 같은 `<commit12>-<UTC>` 인지 확인한다(maintenance는 backend 이미지 공용).
2. 롤아웃: 각 Deployment가 Ready 1/1, 이전 ReplicaSet Pod가 남아 있지 않은지, 재시작 0인지 확인한다.
3. 이벤트: 배포 시각 이후 `list_events`에 Warning(BackOff, Unhealthy, FailedMount)이 없는지 본다.
4. 데이터·변경 권위: `polyon-supabase-postgres-0`, `polyon-gitea` 가 영향받지 않았는지(재시작 없음) 확인한다.
5. 에이전트 평면: `rcc-ops-mcp` Ready, 시스템 에이전트(`rcc-system-agent`) Ready.
6. 결과는 "통과/주의/실패" 표와 근거로 보고하고, 실패 시 `rcc-rollback-proposal`을 따른다.
