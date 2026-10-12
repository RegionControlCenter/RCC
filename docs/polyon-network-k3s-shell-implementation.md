# PolyON CC1 네트워크·k3s OS Shell 1차 적용 보고

- 작성: 2026-10-11, 한국 시간
- 대상: https://rcc.cc1.opl.io.kr
- 범위: 사용자 승인에 따른 PolyON 내부 OpenClaw 운영 도구 구현·배포·조회 시험
- 현재 판정: **독립적으로 진행 가능한 1차 구현·배포 완료. DNS 자동 변경 연결은 대상 정보 대기. k3s 운영 호스트 실행 권한은 기존 비활성 상태 유지.**

용어: OS Shell (OpenSphere Shell), DNS (Domain Name System), HTTPS (Hypertext Transfer Protocol Secure), TLS (Transport Layer Security), PR (Pull Request), JSON (JavaScript Object Notation), SHA-256 (Secure Hash Algorithm 256-bit), UTC (Coordinated Universal Time).

## 1. 적용한 기능

### Ingress·도메인·인증서

- `ingress_plan`: 네임스페이스·서비스 포트·IngressClass 확인 후 생성/수정 선언을 반환한다. 적용하지 않는다.
- `tlsResolver: letsencrypt`: CC1에 이미 설정된 Traefik 인증서 resolver를 확인해 라우팅 annotation을 생성한다. 별도 인증서 시스템 설치 없이 기존 발급 경로를 활용한다.
- `domain_status`: A/AAAA/CNAME 조회만 제공한다. 레코드를 변경하지 않는다.
- `ingress_verify`: 기존 Ingress에 등록된 공개 IPv4 주소로 연결을 고정하고 루트 HTTPS 응답·인증서 신뢰·만료일을 확인한다. 사설/예약 주소를 거부하고 리다이렉트를 따라가지 않는다. 업무 기능 정상까지 증명하는 것은 아니다.
- `certificate_plan`: cert-manager API와 Ready 상태의 namespaced Issuer가 있을 때만 Certificate 선언을 만든다. CC1에는 현재 cert-manager가 없으며, 기존 Traefik 발급 경로를 우선 사용한다. 개인 키를 읽거나 선언에 넣지 않는다.

### 승인된 네트워크 변경 적용

기존 CC1에는 승인·병합·변경 대기열은 있었지만 실제 적용 실행기와 `claim_change_reconcile` 함수가 없었다. 이번에 다음을 추가했다.

1. `rcc-agent-network/` 전용 변경 계약과 `polyon-network-reconciler` 실행기.
2. 생성자와 다른 운영자의 기존 승인·병합 절차를 통과한 변경만 대기열에서 가져온다.
3. 병합 커밋에 고정된 문서를 백엔드에서 읽고 요청·대상·내용 digest·typed 선언을 대조한다.
4. 지정된 네임스페이스(`polyon-rcc`, `polyon-rcc-change`)의 Ingress/Certificate 생성·수정만 허용한다. 다른 종류나 임의 annotation은 실행하지 않는다.
5. 강제 소유권 탈취 없이 server-side apply하고 실제 spec을 다시 읽어 적용 결과를 기록한다.
6. 적용 확인, 도메인 라우팅, 인증서 발급 완료, HTTPS 검증을 서로 구분한다.

실행기는 전용 인증 정보를 사용하며 Gitea 쓰기 자격증명을 갖지 않는다. Secret 조회나 Deployment 변경 권한도 없다. 기존 `rcc-agent-k8s/` 변경 대기열은 처리하지 않는다. 따라서 다른 종류의 기존 제안까지 자동 적용된다고 해석하면 안 된다.

### k3s 서버·노드 설정

1차 지원 옵션은 TLS SAN 호스트명, `maxPods`, `podPidsLimit`이다. 임의 서버 옵션·파일 경로·셸 명령은 지원하지 않는다.

- `node_config_status`: 등록 호스트의 최신 수집 시각·실행 권한·PolyON 관리 파일 digest를 확인한다. 설정 파일 내용이나 키는 반환하지 않는다.
- `k3s_config_plan`: 지원 옵션만 포함한 관리 drop-in 계획을 생성한다. 실행 권한은 이 계획 명령이 판정하지 않으므로 `executionAvailable: null`을 반환하고 상태 조회 도구를 안내한다.
- `node_config_request`: 최신 파일 digest와 계획을 고정한 `k3s.configure` 유지보수 요청을 만든다. 즉시 실행하는 명령이 아니다.
- 기존 호스트 작업 체계의 추가 인증·정책·유지보수·별도 승인·서명 계획·작업 상태 기록을 사용한다.
- 노드 실행기는 `/etc/rancher/k3s/config.yaml.d/90-polyon-managed.yaml`만 변경한다. 다른 설정을 덮어쓰지 않는다.
- 부작용 이전에 관리 파일의 복구 정보를 내구성 있는 작업 저장소에 기록한다. 재기동 후 service active와 해당 Kubernetes Node Ready를 확인한다.
- 적용 실패와 재시작 중단을 위한 복구 경로가 있으며, 사람이 중간에 수정한 파일은 자동 복구로 덮어쓰지 않는다.
- **CC1 호스트의 기존 `operationsEnabled=false`는 변경하지 않았다. `k3sEnabled=false`이며, 실행 활성화·유지보수 정책은 별도 운영 설정이다. 실행 코드가 배포됐다고 노드 변경이 활성화된 것은 아니다.**

## 2. 실제 시험 결과

로그인된 Macmini Chrome의 기존 대시보드·대화 화면에서 에이전트를 통해 시험했다.

- Ingress 계획: 기존 `polyon-rcc-web` 서비스의 8080 포트, Traefik class, letsencrypt resolver를 확인하고 계획만 반환했다.
- DNS 관찰: `rcc.cc1.opl.io.kr`의 A 주소는 `168.107.19.101`. AAAA/CNAME은 조회 결과 ENODATA.
- HTTPS 검증: 실제 주소에 연결해 200 응답, 인증서 신뢰 성공, 리다이렉트 없음.
- 인증서 만료: Let's Encrypt 발급, **2026-12-31 08:47:26 UTC**. 인증서 정보는 실제 TLS 핸드셰이크에서 확인했다.
- 노드 상태: 등록 활성·최신 수집 상태와 `k3sEnabled=false`를 반환했다.
- k3s 계획: `max-pods=110`, `pod-max-pids=4096` 관리 선언과 content digest를 정상 반환했다.
- 실제 적용 권한 시험: 실행기 ServiceAccount로 서버 dry-run 적용 성공. Secret 조회·Deployment 변경은 권한 없음.
- 실제 조회 시험에서 변경 제안 생성 0건. 시험용 Ingress는 생성되지 않았고 기존 운영 Ingress는 유지됐다.
- k3s service의 활성화 시각은 **2026-05-23 15:51:05 UTC**로, 이번 시험에서 k3s를 재기동하지 않았다. 노드 에이전트만 업데이트했고 활성 상태다.

실측 완료 시간: 첫 구성 갱신/게이트웨이 시작 포함 조회 54.683초, 이후 HTTPS·노드 상태·계획 조회 15.537초, 계획 재조회 7.414초. 이는 이번 요청의 측정값이지 일반 성능 보장값은 아니다.

### 발견해 수정한 문제

- HTTPS 주소 고정 조회에서 Node의 `autoSelectFamily`가 요구하는 lookup 반환 형식과 맞지 않았다. 실제 TCP 연결 회귀 시험을 추가해 수정했고 실제 에이전트 재시험이 성공했다.
- 감사 테이블의 도구명 규칙이 숫자를 허용하지 않아 `k3s_config_plan` 결과 저장이 실패했다. 제한된 영문·숫자·밑줄 규칙으로 보완했고 재시험이 성공했다.
- 계획 명령이 실행 권한을 확인하지 않으면서 `false`로 단정하지 않도록 `null`/미확인으로 명확히 했다.

## 3. 검증 범위와 아직 검증하지 않은 것

- JavaScript 회귀 시험 **537/537 통과**.
- Go 노드 에이전트 전체 패키지 시험 통과. 내구성 기록 우선, 재기동 실패 복구, digest 변경, 사람 편집, 심볼릭 링크, 비허용 설정·권한 거부를 통제된 파일/실행기 환경에서 시험했다.
- 배포된 노드 바이너리와 빌드 산출물의 SHA-256이 일치한다.
- **실제 2인 승인 → 병합 → 운영 Ingress 쓰기 전체 시험은 하지 않았다.** 실행기 접속·권한·서버 dry-run과 통제된 승인 문서/적용/재조회 시험을 수행했다.
- **운영 노드의 k3s 실제 설정 변경·재기동·장애 복구 시험은 하지 않았다.** 실행 권한이 비활성이고 이번 조회 시험에서 재기동을 요청하지 않았다.
- cert-manager Certificate 발급은 현재 컨트롤러가 없어 검증 대상이 아니다. Traefik 경로의 기존 공개 인증서 검증은 성공했다.

## 4. 배포·복구 정보

- 백엔드: `docker.io/library/polyon-rcc-backend:network-shell-20261011-r5`
- 도구 서버: `docker.io/library/polyon-rcc-ops-mcp:network-shell-20261011-r5`
- 네트워크 실행기: `docker.io/library/polyon-network-reconciler:20261011-r3`
- 적용된 DB 마이그레이션: 0041~0044.
- 신규 실행기는 전용 계약의 승인된 작업만 처리한다. 기존 대기열을 일괄 활성화하지 않았다.
- 기존 Deployment 정의는 로컬 보호 파일로 보존했다. 노드 기존 바이너리·설정도 root 소유 백업으로 보존했다. 보고서에 자격증명은 포함하지 않았다.
- 재배포 스크립트와 선언 파일에 이미지·마이그레이션·전용 인증 정보·실행기 설치 경로를 반영했다. 웹 페이지 구성은 변경하지 않았다.

## 5. 남은 입력/작업

1. **DNS 자동 변경:** 사용할 DNS 관리 서버/제공자와 관리할 영역이 필요하다. 조회 기능은 배포됐지만 쓰기 도구는 아직 연결되지 않았다. 대상 정보 답변을 받으면 그 권한 경계에 맞춰 이어서 구현한다.
2. **k3s 실운영 활성화:** 호스트 실행 활성화, 관리 디렉터리 쓰기 sandbox drop-in, 유지보수 정책/창과 별도 승인자 준비가 필요하다. 기존 호스트 권한을 일괄 확대하지 않았다.
3. **변경 전체 시험:** 실제 변경할 도메인·서비스 또는 노드 옵션이 확정되면 기존 승인 체계로 적용 후 서비스와 노드 상태를 대조한다. 지금은 조사/계획/검증과 실행 코드 배포까지 확인한 상태다.

핵심: OpenClaw는 PolyON 내부에서 표준 운영 명령을 선택한다. PolyON의 공통 명령·권한·승인·실행·증거 기록이 실제 운영 권위를 유지한다. 이번 구현을 임의 셸 실행권이나 모든 클러스터 변경의 활성화로 해석하면 안 된다.
