---
name: rcc-pod-failure
description: Pod 장애(CrashLoopBackOff, ImagePullBackOff, Pending, OOMKilled, Readiness 실패) 원인 분석 절차.
version: "1.0.0"
---

# Pod 장애 분석

1. `describe_resource`(kind Pod)로 상태·컨테이너 상태·마지막 종료 사유(`lastState.terminated.reason`, exitCode)를 확인한다.
2. `list_events`(해당 네임스페이스)에서 그 Pod/ReplicaSet 관련 Warning을 시간순으로 본다.
3. 증상별 점검:
   - **CrashLoopBackOff / Error**: `pod_logs`(직전 컨테이너 포함 짧은 tail)로 스택/설정 오류 확인. exitCode 137=종료/OOM, 1=앱 오류.
   - **OOMKilled**: limits.memory 대비 사용 추정. 게이트웨이 기본은 요청 1Gi/한도 2Gi.
   - **ImagePullBackOff**: CC1은 로컬 import 이미지(`docker.io/library/polyon-rcc-*:<tag>`)를 쓰므로 태그 오타·노드 미반입을 의심.
   - **Pending**: 이벤트의 `FailedScheduling`(자원 부족, PVC 미바인딩, 노드 선택자).
   - **Readiness 실패**: 프로브 경로·포트, 의존 서비스(Supabase/Gitea) 상태, NetworkPolicy 차단 가능성.
4. 결론은 "근거 → 가장 가능성 높은 원인 → 확인 방법 → 조치안" 순서. 조치가 매니페스트 변경이면 `rcc-rollback-proposal` 또는 `propose_change`로 PR 제안만 한다.
