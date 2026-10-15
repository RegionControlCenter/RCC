---
name: rcc-rollback-proposal
description: 문제가 생긴 변경을 되돌리는 롤백 제안 절차. 롤백은 직접 실행하지 않고 propose_change로 Gitea PR만 만든다.
version: "1.1.0"
---

# 롤백 제안

## 중앙 대상 유지
- `agent_status.managedClusters`에서 대상을 발견하고 `fleet_status`로 현재 상태를 확인한다. CC1도 포함해 모든 Kubernetes 조회·계획·검증에 같은 `clusterId`를 명시한다. 전체 상태 질문은 여러 대상을 각각 읽고, 변경 대상이 모호하면 필요한 대상만 확인한다.
- `route_evaluate`를 쓰는 진단·재시작 경로에도 `intent.target.clusterId`를 넣는다. 계획의 `clusterUid`를 변경 요청의 `expectedClusterUid`에 그대로 보존하고, UID·세대·안정된 요청 식별자를 함께 유지한다. 원격 실패를 CC1 조회나 새 요청으로 대체하지 않는다.
- 중앙 대표 주소는 https://rcc.opl.io.kr 이다. CC1 전용 앱·이미지 반입·저장소·인증서 지식을 SP1·CC2의 현재 구성으로 가정하지 않는다. 대상의 등록 변경 범위와 실제 계획을 확인한다. Linux 보고 조회는 OS 변경 권한이 아니다.


원칙: 에이전트는 롤백을 **실행하지 않는다**. 근거를 모아 **변경 제안(PR)** 만 만든다. 권한 있는 사용자 승인과 reconciler가 반영한다.

1. 근거 수집: 장애 시점, 현재 이미지/설정, 직전 정상 상태(이전 ReplicaSet 이미지 태그, 이벤트)를 `describe_resource`/`list_events`로 확인한다.
2. 대상 결정: 실행 가능한 대상 범위인지 확인한다. 중앙 Deployment 이미지 롤백은 polyon-rcc-change의 set-image와 검토 UID/세대/clusterUid를 사용한다. 임의 매니페스트나 제안 스키마만 보고 실행 지원을 약속하지 않는다. Secret/RBAC/보호 네임스페이스는 제안할 수 없다.
3. 제안 작성(`propose_change`): 제목 "rollback: <대상> → <이전 태그/값>", 사유에 근거(시각·이벤트·이미지)를 적는다. 변경은 최소 범위(이미지 태그 또는 해당 필드)로 한다.
4. 사용자에게 안내: PR 링크, "아직 적용되지 않음", 승인 후 확인할 검증 항목(`rcc-post-deploy-verify`).
5. RCC 앱 자체(web/backend) 롤백은 배포 스크립트 경로(이전 태그 재배포)이므로 운영자 절차로 안내하고, 필요하면 근거 요약만 제공한다.
