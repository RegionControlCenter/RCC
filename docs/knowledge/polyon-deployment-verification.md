# PolyON 배포 검증과 승인된 복구

## 배포 후 검증
승인 계획의 각 컴포넌트 이미지와 실제 Pod 이미지를 대조한다. 부분 배포는 서로 다른 태그일 수 있다. observedGeneration, updated/ready/available/total replicas와 원하는 replicas를 확인한다. 배포 시점 이후 Warning·영향 범위를 조사한다. 이 문서에 실제 최신 이미지 태그·현재 정상 여부는 고정하지 않는다.

## 승인된 재시작
지원 namespace polyon-rcc-change에서 deployment_restart_plan을 조회한다. expectedUid·expectedGeneration 그대로 deployment_restart_request에 전달하고 안정된 requestId를 유지한다. 요청은 실행 완료가 아니다. 권한 있는 사용자의 명시적 승인·고정 커밋·전용 reconciler를 거친다. 운영 namespace를 우회하거나 자유로운 shell로 변경하지 않는다.

## 원요청 추적과 중복 방지
타임아웃·불확실한 응답은 request_status로 원래 Shell 요청·proposal·host operation을 추적한다. 새 requestId로 같은 조치를 무작정 재제출하지 않는다. Applied 영수증은 과거 실행 기록이지 현재 건강 상태가 아니다. 동일 승인 재시작은 marker로 중복 적용을 막고 UID/generation 변경은 충돌로 처리한다.

## 롤아웃과 서비스 검증
적용 후 deployment_verify에 namespace/name·원래 expectedUid/restartRequest를 지정한다. 연결 Ingress가 Deployment를 선택하는지 확인하고 공개 HTTPS·인증서를 검증한다. Ingress가 없으면 HTTP ClusterIP Service 내부 루트 응답을 service로 확인한다. 내부 HTTP 200은 공개 TLS·업무 기능 정상의 증명이 아니다. 미검증 범위를 명시한다.

## 실패와 복구
롤아웃 실패·가용 복제본 부족이면 원요청·이벤트·로그를 조사하고 복구 제안을 검토한다. 적용된 조치를 새 요청으로 반복하지 않는다. 복구·업무 기능 검증을 실제 증거 없이 완료로 말하지 않는다. 이 문서는 검증 기준이며 실제 장애 사례가 아니다.
