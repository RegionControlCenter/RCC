---
name: rcc-pod-failure
description: Pod 장애(CrashLoopBackOff, ImagePullBackOff, Pending, OOMKilled, Readiness 실패) 원인 분석 절차. 특정 Pod의 장애·재시작·앱 오류 조사에 사용한다.
version: "1.1.0"
---

# Pod 장애 분석

## 범위와 근거
- 읽기 전용 조사다. 사용자 요청이 조사라면 변경 제안을 자동 생성하지 않는다.
- 대상 네임스페이스와 Pod를 명확히 한다. 이름이 없으면 `list_pods`로 후보를 확인하거나 사용자에게 묻는다. 허용되지 않은 네임스페이스는 우회하지 않는다.
- 스킬의 지식은 조사 절차이지 현재 상태의 증거가 아니다. 아래 조회 결과만 현재 근거로 사용한다.

## 절차
1. `describe_resource`(kind `pod`, namespace, name)로 컨테이너 이름·이미지·프로브·requests/limits·현재 상태와 마지막 종료 사유(`lastState.terminated.reason`, exitCode, finishedAt)를 확인한다.
2. `list_events`(namespace, name=Pod 이름)로 관련 Warning·BackOff·FailedScheduling을 확인한다. 시간과 반복 횟수를 대조하며, 오래된 이벤트만으로 현재 장애를 단정하지 않는다.
3. 증상별 점검:
   - **CrashLoopBackOff / Error**: `pod_logs`(namespace=대상 네임스페이스, **pod=Pod 이름**, container=컨테이너 이름, tailLines=50, sinceSeconds=600, previous=true)로 직전 실행의 오류를 확인한다. `pod_logs`의 Pod 이름 매개변수는 `pod`이며 `name`이 아니다. 이전 로그가 없으면 그 사실을 표시하고 필요 시 현재 로그(previous=false)를 조회한다. 앱 오류와 종료 원인을 상태·이벤트·로그로 함께 판단한다.
   - **OOMKilled**: 상태의 명시적 OOMKilled를 근거로 삼는다. exitCode 137만으로 OOM을 확정하지 않는다. 메모리 지표 도구가 없으므로 실제 사용량·추세는 미확인이라고 적는다. 제한값을 사용량으로 오해하지 않는다.
   - **ImagePullBackOff**: 이벤트의 이미지 이름·태그·인증·연결 오류를 대조한다. CC1 로컬 import 이미지 태그 오타·미반입은 후보일 뿐, 실제 확인 전에는 단정하지 않는다.
   - **Pending**: FailedScheduling, 자원 요청, PVC 바인딩, 노드 선택자/taint 정보를 확인한다. 필요한 경우 허용된 종류의 관련 리소스를 describe_resource로 조회한다.
   - **Readiness 실패**: 프로브 경로·포트와 로그·이벤트를 대조한다. 의존 서비스나 정책 차단은 추가 근거가 없으면 가설로 구분한다.
4. 결론은 **근거 → 가장 가능성 높은 원인 → 미확인 항목/추가 확인 방법 → 조치안** 순서다. 근거에 도구 이름·namespace/Pod/container·시각 또는 원문 오류를 명시한다.
5. 사용자가 변경 제안을 요청한 경우에만 `propose_change`를 검토한다. 적용 완료라고 말하지 않는다. 실제 실행은 기존 승인·reconciler 경계에 맡긴다.
