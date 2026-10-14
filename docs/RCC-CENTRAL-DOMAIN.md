# 중앙 RCC 대표 주소

대표 주소는 `https://rcc.opl.io.kr`이다. RCC는 현재 CC1에서 실행되고 CC1·SP1·CC2를 별도 클러스터로 관리한다. 공개 도메인이 바뀌어도 기존 `controlCenterId=cc1`, 클러스터 고유 식별자, 사용자·호스트·감사 자료를 바꾸거나 클러스터를 합치지 않는다.

변경 범위: DNS·신뢰된 HTTPS, Traefik Ingress, Supabase Auth의 사이트·콜백·토큰 발급 주소, 백엔드·알림의 공개 주소와 토큰 발급자, Storage·Directus 공개 주소, Okta RCC/Directus 콜백·로그아웃·신뢰 Origin, OpenClaw 콘솔 Origin, 중앙 호스트 보고 주소. 기존 CC2 독립 RCC의 설정은 보존한다.

외부 키·비밀·인증 코드를 저장소에 저장하지 않는다. 전환은 구 주소를 잠시 함께 제공하며 새 주소의 실제 로그인과 보고 수신을 확인한 뒤 구 주소의 브라우저 링크를 대표 주소로 안내한다. 기존 서명된 보고의 POST를 무조건 다른 호스트로 리디렉션하지 않는다.
