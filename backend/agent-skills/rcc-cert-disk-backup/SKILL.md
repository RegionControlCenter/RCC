---
name: rcc-cert-disk-backup
description: 인증서(TLS)·디스크(PVC)·백업/복구 증거 점검. 만료, 용량, 백업 공백 질문에 사용한다.
version: "1.0.0"
---

# 인증서 · 디스크 · 백업 점검

## 인증서
- RCC Ingress `polyon-rcc/polyon-rcc`는 traefik `certresolver: letsencrypt`로 TLS를 받는다(cert-manager Certificate 리소스 없음).
- `describe_resource`(Ingress)로 TLS 설정을 확인하고, traefik 관련 Warning 이벤트(ACME 실패)를 `list_events`로 본다.
- 만료일 자체는 도구로 직접 읽을 수 없다. 확인하지 못했다고 밝히고, 브라우저/`openssl s_client` 확인을 운영자에게 안내한다.

## 디스크(PVC)
- 주요 PVC: `polyon-rcc-data/polyon-supabase-postgres-data`(20Gi), `polyon-supabase-storage-data`(50Gi), `polyon-rcc-change/polyon-gitea-data`(10Gi), `polyon-gitea-postgres-data`(8Gi).
- `describe_resource`(PersistentVolumeClaim)로 Bound 상태·용량을 확인한다. 사용률은 도구로 얻을 수 없으면 BBSS 화면(관리 → Backbone Service Stack)을 안내한다.
- 이벤트의 `FreeDiskSpaceFailed`, `Evicted`, `DiskPressure`는 WARN 이상으로 본다.

## 백업 · 복구 증거
- 복구 증거 계약: `opensphere-platform-recovery-evidence`(체크섬·검증 시각·승인 상태만, 위치·키는 콘솔 밖).
- 백업 실행기는 별도 Job(`backup-supabase`, `backup-gitea`, `drill-*`)이며 채팅에서 실행할 수 없다.
- CC1에 백업 CronJob이 없으면 "예약 백업 없음"을 WARN 발견 사항으로 보고하고, 실행은 운영자 절차로 안내한다.
