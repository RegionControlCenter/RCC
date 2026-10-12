# PolyON Pod 장애 조사 절차

## 반복 재시작과 CrashLoopBackOff
파드가 계속 죽거나 재시작하면 namespace·Pod를 확인한다. describe_resource(kind=pod)로 컨테이너 이름, 현재/직전 종료 reason·exitCode·finishedAt, 프로브·이미지·requests/limits를 확인한다. list_events에서 시각이 맞는 BackOff·Unhealthy·Failed를 확인한다. pod_logs의 pod는 실제 Pod 이름이다. container를 지정하고 previous=true로 직전 실행 오류를 읽는다.

## 메모리 부족과 OOMKilled
직전 종료 reason=OOMKilled와 limits, 로그·이벤트 시각을 대조한다. exitCode=137만으로 OOM을 확정하지 않는다. host_metrics는 호스트 메모리 보조 증거이며 Pod 실측 메모리가 아니다. pod_metrics(namespace,pod,range=1h)로 해당 Pod CPU cores·메모리 working-set 시계열을 확인한다. UID·freshness·결측을 확인하고 working-set만으로 OOM을 확정하지 않는다. 시계열이 없으면 미확인을 명시한다. limit 상향·재시작은 조사와 별개인 승인 대상이다.

## 이미지 다운로드 실패 ImagePullBackOff
이미지 문자열과 Failed/ErrImagePull 이벤트로 잘못된 태그·미반입·접근 실패를 구분한다. CC1 로컬 import 이미지는 단일 노드 환경 특성이지만 실제 이벤트 없이 태그 오타를 단정하지 않는다. Secret·토큰 값을 읽거나 출력하지 않는다.

## Pending과 스케줄링 실패
파드가 Pending이면 FailedScheduling 이벤트, requests, PVC 바인딩, nodeSelector, taint/toleration을 확인한다. 허용된 조회만 사용한다. 노드 자원 부족·볼륨 문제·제약 불일치를 근거 없이 하나로 단정하지 않는다.

## 준비 상태 실패와 Readiness
프로브 path·port·scheme을 앱 설정·현재/직전 로그·Unhealthy 이벤트와 대조한다. 연결 Service selector·targetPort와 정책 차단·의존 서비스 실패는 추가 확인할 가설이다. Pod Running만으로 앱 정상 판정을 하지 않는다.

## 결과 보고
근거 → 원인 후보 → 미확인 범위 → 조치안 → 검증 조건 순서로 보고한다. 조사에는 변경 제안을 자동 생성하지 않는다. 문서 sourceId·revision·chunkIndex와 실측 도구·대상·조회 시각을 구분한다. 이 문서는 실제 장애 이력이 아니라 조사 절차다.
