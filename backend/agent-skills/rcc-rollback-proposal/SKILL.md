---
name: rcc-rollback-proposal
description: 문제가 생긴 변경을 되돌리는 롤백 제안 절차. 롤백은 직접 실행하지 않고 propose_change로 Gitea PR만 만든다.
version: "1.0.0"
---

# 롤백 제안

원칙: 에이전트는 롤백을 **실행하지 않는다**. 근거를 모아 **변경 제안(PR)** 만 만든다. 권한 있는 사용자 승인과 reconciler가 반영한다.

1. 근거 수집: 장애 시점, 현재 이미지/설정, 직전 정상 상태(이전 ReplicaSet 이미지 태그, 이벤트)를 `describe_resource`/`list_events`로 확인한다.
2. 대상 결정: 허용된 kind(Deployment 등 제안 허용 목록)와 보호되지 않은 네임스페이스인지 확인한다. Secret/RBAC/보호 네임스페이스는 제안할 수 없다.
3. 제안 작성(`propose_change`): 제목 "rollback: <대상> → <이전 태그/값>", 사유에 근거(시각·이벤트·이미지)를 적는다. 변경은 최소 범위(이미지 태그 또는 해당 필드)로 한다.
4. 사용자에게 안내: PR 링크, "아직 적용되지 않음", 승인 후 확인할 검증 항목(`rcc-post-deploy-verify`).
5. RCC 앱 자체(web/backend) 롤백은 배포 스크립트 경로(이전 태그 재배포)이므로 운영자 절차로 안내하고, 필요하면 근거 요약만 제공한다.
