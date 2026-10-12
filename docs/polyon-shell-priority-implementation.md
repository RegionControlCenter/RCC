# PolyON OS Shell 우선순위 구현 보고서

작성일: 2026-10-11

## 구현·배포

OpenClaw를 PolyON 내부 실행 엔진으로 유지하고, 기존 권한·승인·감사 경로에 OS Shell 명령을 추가했다. 전체 명령은 13개에서 21개로 증가했다(조회·계획 17개, 제안·요청 4개).

추가 명령:
- request_status: 사용자 소유 원요청·제안·호스트 작업 상태와 실행 기록 조회. 과거 완료와 현재 정상 상태를 구분한다.
- host_metrics: 기존 CC1 Prometheus의 호스트 CPU·메모리·부하 추세. Beszel을 새로 설치하지 않았다. 출처·실측 시각·누락을 반환하며 Pod별 자원 사용량은 아니다.
- manual_search / manual_read: 기존 운영 문서 검색과 버전 고정·페이지 단위 읽기. 문서를 운영 실측 증거로 취급하지 않는다.
- host_journal_request: 기존 typed journal.query 작업 요청. 자유로운 셸 실행이나 호스트 실행 활성화를 제공하지 않는다.
- deployment_restart_plan: 대상 UID·generation·상태를 고정한 재시작 계획.
- deployment_restart_request: 기존 승인 체계로 제출하는 재시작 제안.
- deployment_verify: 롤아웃 및 연결된 Ingress 또는 내부 Service 응답 검증. 내부 HTTP 성공은 업무 기능·공개 인증서 검증과 다르다.

## 변경 실행 경계

전용 polyon-workload-reconciler를 배포했다. 승인된 변경의 고정 커밋·payload·대상 UID·generation을 확인하고 JSON Patch 조건 검사 후 재시작한다. 같은 원요청은 다시 재시작하지 않으며 불확실한 결과는 원요청 추적으로 확인한다.

현재 Deployment 재시작 적용 범위는 polyon-rcc-change 네임스페이스다. 실행기는 주 운영 네임스페이스 Deployment 수정 및 Secret 조회 권한이 없다. 기존 범용 변경 대기열을 활성화하지 않았다. 운영 대상 전체에 대한 변경 기능을 완료했다는 의미는 아니다.

## 검증

- 변경 범위 회귀 시험 577/577 통과; git diff --check 통과.
- 실제 로그인 Chrome 대화에서 문서 검색, 원요청 조회, 재시작 계획 조회를 확인했다.
- 실제 기존 Prometheus에서 1시간 호스트 지표 61개와 실측 시각·출처를 확인했다.
- 실제 에이전트 재시험에서 Prometheus 지표와 Deployment 롤아웃·내부 Service HTTP 200을 확인했다. 시험 서비스의 기본 차단 정책으로 첫 연결은 거부되었고, 시험 Pod에만 백엔드 접근을 허용한 뒤 정상 검증했다. 업무 기능·공개 TLS 정상까지 주장하지 않았다.
- 통제된 실행 시험에서 승인 검사, 최초 패치, 동일 요청 재실행 방지, 상태 변경 감지, 롤아웃 실패 처리를 검증했다.
- 진짜 2인 승인 후 운영 워크로드를 재시작하는 실환경 쓰기 시험은 수행하지 않았다. 승인 절차를 우회하지 않았다.
- 더 넓은 기존 시험 묶음에는 기존 sandbox 주소군 기대값, 로고 경로, 문서 seed 최신성 관련 3개 실패가 남는다. 위 577건 통과와 구분한다.

## 배포 버전

- backend / MCP: workloop-20261011-r4
- workload reconciler: workloop-20261011-r2
- migration: 0045_polyon_work_evidence
- 저장소 스킬·도구 카탈로그 갱신

## 남은 범위

호스트 operationsEnabled 및 k3sEnabled의 기존 비활성 상태를 유지했다. 실제 호스트 로그 수집은 기존 실행 활성화 조건이 충족되어야 한다. DNS 자동 쓰기 관리 대상 지정, Pod별 시계열, 백업·복구 증거, 주 운영 네임스페이스의 대표 복구 승인 시험은 별도로 남는다. 명령 수가 모든 업무의 완결을 보장하지는 않는다.
