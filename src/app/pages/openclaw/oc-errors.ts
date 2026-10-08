/**
 * 게이트웨이(OpenClaw) 오류 → 한국어. 화면에는 영어 원문을 그대로 보이지 않는다.
 * 원문은 details.raw에 남겨 개발자 도구에서만 볼 수 있다.
 *
 * code:
 *   PAIRING   기기 승인/서명 문제 — 자동 재연결해도 풀리지 않으므로 재시도 루프를 멈춘다
 *   AUTH      RCC 인증(trusted-proxy) 거부 — 새로고침·재로그인 필요(재시도 중지)
 *   CONFLICT  설정이 그사이 바뀜(baseHash) — 다시 불러와 재시도
 *   그 밖     원래 코드 유지
 */
export interface OcGatewayErrorKo { message: string; code: string; fatal: boolean }

const HANGUL = /[\uAC00-\uD7A3]/;

export function gatewayErrorKo(raw: string, code = 'ERROR', details: unknown = null): OcGatewayErrorKo {
  const msg = String(raw || '').trim();
  const d = (details && typeof details === 'object' ? details : {}) as Record<string, unknown>;
  const detailCode = String(d['code'] ?? d['reason'] ?? '');
  const hay = `${msg} ${detailCode}`;
  // RCC 프록시가 만든 한국어 사유(정책 거부 등)는 그대로
  if (HANGUL.test(msg)) return { message: msg, code, fatal: false };
  if (/pairing[ -_]?required|not[ -_]?paired|re-?approv|identity changed|metadata-upgrade|role-upgrade|scope-upgrade|pairing/i.test(hay)) {
    return { code: 'PAIRING', fatal: true, message: '게이트웨이가 이 연결의 기기 승인을 요구했습니다. RCC가 기기 신원을 대신 승인하도록 바뀌었으니 페이지를 새로고침하세요. 계속되면 RCC 관리자에게 알려 주세요.' };
  }
  if (/device[ -_]?(signature|nonce|identity mismatch|id-mismatch|public[ -_]?key|auth)|signature (expired|invalid)/i.test(hay)) {
    return { code: 'PAIRING', fatal: true, message: '게이트웨이가 기기 서명을 확인하지 못했습니다. 페이지를 새로고침하세요(컴퓨터 시계가 크게 틀리면 맞춘 뒤 다시 시도).' };
  }
  if (/unauthori[sz]ed|forbidden|trusted[ -_]?proxy|auth(entication)? (required|failed)|origin not allowed/i.test(hay)) {
    return { code: 'AUTH', fatal: true, message: '게이트웨이가 RCC 인증을 거부했습니다(세션 만료 가능). 페이지를 새로고침해 다시 로그인하세요.' };
  }
  if (/changed since last load|base ?hash|conflict/i.test(hay)) {
    return { code: 'CONFLICT', fatal: false, message: '그사이 다른 곳에서 설정이 바뀌었습니다. 최신 설정을 다시 불러온 뒤 저장하세요.' };
  }
  if (/protocol/i.test(hay)) return { code, fatal: false, message: '게이트웨이 프로토콜 버전이 맞지 않습니다. 페이지를 새로고침하세요.' };
  if (/scope/i.test(hay)) return { code, fatal: false, message: '이 작업에 필요한 권한 범위를 게이트웨이가 허용하지 않았습니다.' };
  if (/time(d)? ?out/i.test(hay)) return { code, fatal: false, message: '게이트웨이 응답 시간이 초과되었습니다. 잠시 후 다시 시도하세요.' };
  if (/rate ?limit|too many/i.test(hay)) return { code, fatal: false, message: '요청이 너무 많습니다. 잠시 후 다시 시도하세요.' };
  if (/unknown method|not (found|supported)|unsupported/i.test(hay)) return { code, fatal: false, message: '게이트웨이가 이 기능을 지원하지 않거나 대상을 찾지 못했습니다.' };
  if (/invalid|required|must|expected|schema|validation/i.test(hay)) return { code, fatal: false, message: '게이트웨이가 입력값을 받아들이지 않았습니다. 값을 확인한 뒤 다시 시도하세요.' };
  if (/restart|shutting down|unavailable|econn|socket hang up/i.test(hay)) return { code, fatal: false, message: '게이트웨이가 잠시 응답하지 않습니다(재시작 중일 수 있음). 잠시 후 다시 시도하세요.' };
  return { code, fatal: false, message: `게이트웨이가 요청을 처리하지 못했습니다(${code}).` };
}
