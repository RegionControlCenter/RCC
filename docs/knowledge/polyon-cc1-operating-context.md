# PolyON CC1 운영 문맥과 권위 경계

## 제품과 운영 에이전트
현행 제품은 PolyON이다. RCC는 Region Control Center이며 OpenClaw는 PolyON 내부 에이전트 실행 엔진이다. 전용 운영 에이전트 이름은 R2D2(22)이다. OpenSphere는 이전 제품·원본 자산의 이름이며 현행 운영 상태를 대신하지 않는다.

## 서비스 관계
polyon-rcc의 polyon-rcc-web은 화면을 제공하고 polyon-rcc-backend는 인증·권한·도구·승인 요청을 처리한다. polyon-rcc-agent의 rcc-ops-mcp는 OS Shell을 노출한다. 사용자별 OpenClaw는 대화·스킬 실행을 담당한다. polyon-rcc-data 데이터베이스와 polyon-rcc-change Gitea는 저장·변경 관리에 관련된다. 관계 문서는 현재 정상 상태의 증거가 아니다.

## 지표 해석
CC1 기존 Prometheus의 host_metrics는 호스트 CPU·메모리·load1 시계열이다. 호스트 메모리 사용률로 특정 Pod OOM을 단정하지 않는다. host_metrics에는 Pod별 시계열, 디스크·네트워크 지표, 백업·복구 증거가 포함되지 않는다. 별도 pod_metrics(namespace,pod,range)는 현재 Pod UID와 생성 시각에 묶인 CPU cores·메모리 working-set 추세를 제공한다. freshness와 결측을 확인하며 시작 후 5분의 CPU rate는 제공하지 않는다. null·미확인은 0이나 정상이 아니다.

## 지원 범위와 권한
Deployment 재시작 실행기는 현재 polyon-rcc-change GET/PATCH 범위다. polyon-rcc 운영 Deployment 재시작은 이 경로로 지원하지 않는다. 호스트·k3s 변경 비활성 설정을 우회하지 않는다. DNS 자동 쓰기는 관리 대상·영역 지정이 남아 있다. 다른 센터·제품에 이 문서의 적용 범위를 자동 확대하지 않는다.
