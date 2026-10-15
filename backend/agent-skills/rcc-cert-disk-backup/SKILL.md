---
name: rcc-cert-disk-backup
description: Ingress·도메인·HTTPS 인증서 계획 및 검증, 디스크·백업 증거 점검. 라우팅 설정, 인증서 만료, 용량 질문에 사용한다.
version: "1.2.0"
---

# 인증서 · 디스크 · 백업 점검

## 중앙 대상 유지
- `agent_status.managedClusters`에서 대상을 발견하고 `fleet_status`로 현재 상태를 확인한다. CC1도 포함해 모든 Kubernetes 조회·계획·검증에 같은 `clusterId`를 명시한다. 전체 상태 질문은 여러 대상을 각각 읽고, 변경 대상이 모호하면 필요한 대상만 확인한다.
- `route_evaluate`를 쓰는 진단·재시작 경로에도 `intent.target.clusterId`를 넣는다. 계획의 `clusterUid`를 변경 요청의 `expectedClusterUid`에 그대로 보존하고, UID·세대·안정된 요청 식별자를 함께 유지한다. 원격 실패를 CC1 조회나 새 요청으로 대체하지 않는다.
- 중앙 대표 주소는 https://rcc.opl.io.kr 이다. CC1 전용 앱·이미지 반입·저장소·인증서 지식을 SP1·CC2의 현재 구성으로 가정하지 않는다. 대상의 등록 변경 범위와 실제 계획을 확인한다. Linux 보고 조회는 OS 변경 권한이 아니다.


## 인증서
- RCC Ingress `polyon-rcc/polyon-rcc`는 traefik `certresolver: letsencrypt`로 TLS를 받는다(cert-manager Certificate 리소스 없음).
- `describe_resource`(Ingress)로 TLS 설정을 확인하고, traefik 관련 Warning 이벤트(ACME 실패)를 `list_events`로 본다.
- `domain_status`로 A/AAAA/CNAME을 관찰한다. 이 도구는 DNS 레코드를 변경하지 않는다.
- `ingress_verify`에 namespace/name을 주면 기존 Ingress의 공개 IPv4 HTTPS 루트와 신뢰 인증서·만료일을 확인한다. 사설 주소·리다이렉트는 따라가지 않는다. 업무 기능의 정상 동작까지 확인한 것으로 과장하지 않는다.
- 새 라우팅은 `ingress_plan`으로 기존 service/port/class를 검증한다. CC1 인증서는 `tlsResolver: letsencrypt`를 우선 사용한다. 이 옵션은 기존 Traefik resolver 설정을 확인하며 새 인증서 발급 시스템을 설치하지 않는다.
- 계획의 manifest만 `propose_change`에 전달한다. 생성자도 승인 권한과 추가 인증이 있으면 자신의 변경을 승인할 수 있다. 병합 후 polyon-network-reconciler가 승인된 Ingress/Certificate만 적용하고 실제 spec을 재조회한다. 적용 상태, DNS 라우팅, 인증서 발급, HTTPS 검증은 각각 구분한다.
- DNS 쓰기 도구는 아직 없다. 관리 서버·영역·권한이 확정되지 않으면 자동 연결을 약속하지 않는다.
- `certificate_plan`은 cert-manager API와 Ready namespaced Issuer가 있을 때만 사용한다. CC1에 현재 없는 것을 설치됐다고 가정하지 않는다.

## Ingress 삭제 제어
- 삭제 가능 여부·실행기 상태는 `agent_status`의 실제 제공 기능으로 확인한다. 질문만으로 임의 대상을 선택하거나 삭제하지 않는다.
- 정확한 namespace/name과 사유를 확인하고 `ingress_delete_plan`으로 경로 영향을 검토한다. 계획은 변경이 아니다.
- `propose_change`에 operation=delete, kind=Ingress, title/reason, 검토한 expectedUid/expectedGeneration/expectedResourceDigest와 안정적인 requestId를 전달한다. 반환된 승인 요청을 사용자에게 안내한다.
- 실제 승인 후 `request_status`(type=proposal, id=원래 proposal 식별자)에서 담당 실행기와 영수증을 확인한다. 삭제 승인 없이 완료라고 말하지 않는다.
- 대상 식별자나 설정 변경, 실패·결과 불명은 원래 요청을 조사한다. 새 식별자를 만들어 재삭제하거나 finalizer를 제거하지 않는다.
- RCC 관리 Ingress, 다른 관리자·Git 소유 자원, Certificate 삭제는 이 경로로 제어하지 않는다. 연결된 Service·비밀·인증서는 삭제하지 않는다.

## k3s 설정
- `node_config_status`로 controlCenterId/hostId의 등록·최신 snapshot·k3sEnabled·설정 digest를 확인한다. 파일 내용·키를 읽지 않는다.
- `k3s_config_plan`은 tlsSans, maxPods, podPidsLimit만 받는다. 설정 경로나 임의 플래그·명령은 받지 않는다.
- `node_config_request`는 최신 digest와 계획 content를 고정한 유지보수 요청이다. 실행이 아니다. 호스트 실행 권한, 추가 인증, 정책·유지보수 창·별도 승인자가 필요하다. 비활성이면 이를 그대로 보고한다.
- 실제 실행은 관리 drop-in만 백업·적용하고 k3s 재기동 뒤 service active/Node Ready를 확인한다. 실패 시 복구하며, 중간의 사람 편집은 덮어쓰지 않는다. Node Ready만으로 모든 업무 서비스 정상 판정을 내리지 않는다.

## Linux 인스턴스와 디스크
- `host_status`로 중앙 호스트 목록과 실제 hostId를 발견하고 필요한 상세의 루트 파일시스템·메모리·부하·실패 서비스를 읽는다. `controlCenterId`를 클러스터 이름으로 추측하지 않는다. 수집 시각·지연·부분 수집을 함께 보고하며 스냅샷 접근으로 유지보수가 가능하다고 말하지 않는다.

## 디스크(PVC)
- 주요 PVC: `polyon-rcc-data/polyon-supabase-postgres-data`(20Gi), `polyon-supabase-storage-data`(50Gi), `polyon-rcc-change/polyon-gitea-data`(10Gi), `polyon-gitea-postgres-data`(8Gi).
- `describe_resource`(PersistentVolumeClaim)로 Bound 상태·용량을 확인한다. 사용률은 도구로 얻을 수 없으면 BBSS 화면(관리 → Backbone Service Stack)을 안내한다.
- 이벤트의 `FreeDiskSpaceFailed`, `Evicted`, `DiskPressure`는 WARN 이상으로 본다.

## 백업 · 복구 증거
- 복구 증거 계약: `opensphere-platform-recovery-evidence`(체크섬·검증 시각·승인 상태만, 위치·키는 콘솔 밖).
- 백업 실행기는 별도 Job(`backup-supabase`, `backup-gitea`, `drill-*`)이며 채팅에서 실행할 수 없다.
- CC1에 백업 CronJob이 없으면 "예약 백업 없음"을 WARN 발견 사항으로 보고하고, 실행은 운영자 절차로 안내한다.
