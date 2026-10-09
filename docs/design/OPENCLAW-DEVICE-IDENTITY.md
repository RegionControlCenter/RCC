# OpenClaw 게이트웨이 기기 신원 — RCC가 신뢰의 기준

## 배경 (2026-10-08 17:30 KST 실사용 장애)
- 증상: 네이티브 OpenClaw 화면에서 `pairing required: device identity changed and must be re-approved`, 상태 '다시 연결 중'이 끝없이 반복.
- 원인: 게이트웨이는 기기 키마다 플랫폼·기기 종류를 고정(pin)한다. 상사 브라우저의 키(316bc462…)는 13:25에 예전 iframe Control UI로
  `platform=MacIntel, deviceFamily=Mac`으로 승인되어 있었는데, 네이티브 화면은 같은 키로 `platform=web`(기기 종류 없음)을 보냈다.
  게이트웨이는 이를 `metadata-upgrade`로 보고 수동 재승인 대기(pending, repair)로 돌렸고, trusted-proxy `deviceAutoApprove`는
  새 기기(`not-paired`)와 같은 키의 범위 상향만 자동 승인하므로 아무도 승인할 수 없었다. 화면은 실패한 연결의 1008 종료를
  '게이트웨이 재시작'으로 오인해 3초마다 다시 연결했다.

## 설계
- 브라우저 키를 신뢰하지 않는다. RCC 백엔드가 RCC 세션(console.agent.admin; 중요 변경은 AAL2, 쿠키 티켓·Origin 검증)을 확인한 **뒤에만**
  사용자별·게이트웨이별 Ed25519 신원(`HMAC(AGENT_INTERNAL_KEY, "rcc-openclaw-console-device|v1|<gateway>|<RCC sub>")` 시드)으로
  `connect`에 서명한다(`agent-console-device.js`, 페이로드 v3 = 플랫폼·기기 종류까지 서명). 메타데이터는 항상 `platform=web`, 표시 이름
  `RCC 콘솔 · <sub 앞 8자>`로 고정 → 게이트웨이 trusted-proxy `deviceAutoApprove`(RCC 범위 상한)가 한 번 승인하면 다시 묻지 않는다.
- 브라우저 프로필·키가 바뀌어도(새 노트북, 저장소 삭제, 시크릿 창) 게이트웨이가 보는 기기는 같다.
- 브라우저가 보낸 기기 서명·토큰(`auth`)은 게이트웨이로 보내지 않고, hello-ok의 기기 토큰은 브라우저로 돌려주지 않는다.
- 인증되지 않은 연결은 업그레이드 단계에서 401/403으로 끊기므로 이 서명 경로에 닿지 못한다(페어링을 외부에 열지 않음).
- 두 게이트웨이 모두 프레임 릴레이를 거친다: 시스템(정책 + 신원), 내 게이트웨이(신원만, 나머지 프레임은 그대로).

## 정리·감사
- 시스템 게이트웨이에 연결될 때마다(관리자 범위) `device.pair.list`를 내부 요청으로 읽어
  - 지금 신원이 5분 안에 자동 승인됐으면 `agent_audit_event` `agent.console.device.approved`(사용자, 기기 지문 16자),
  - 같은 RCC 사용자의 예전 RCC 신원(키 교체) → `rotated`, RCC 라벨이 없는 브라우저 키 콘솔 기기 → `legacy-browser-key`로
    `device.pair.remove`(대기 요청은 `device.pair.reject`)하고 `agent.console.device.revoked`를 남긴다.
  - 다른 RCC 사용자의 신원, 노드·CLI·앱 기기는 건드리지 않는다. 내부 요청은 브라우저에 보이지 않는다.
- 내 게이트웨이는 `operator.pairing`/`admin` 범위를 주지 않으므로 목록 조회·정리를 하지 않는다(신원이 고정이라 재승인도 생기지 않음).

## 화면
- 게이트웨이 오류 문구는 `oc-errors.ts`에서 한국어로 바꾼다(원문은 개발자 도구 콘솔에만). 기기 승인·인증 오류는 재시도해도 풀리지 않으므로
  재연결 루프를 돌지 않는다. '다시 시작되는 중'은 게이트웨이가 `shutdown` 이벤트를 보낸 경우에만, 그 밖의 끊김은 '다시 연결하는 중(n/6)'
  으로 3→5→10→20→30→30초 간격 최대 6번.
