#!/usr/bin/env bash
set -euo pipefail

repo_root=$(cd "$(dirname "$0")/../.." && pwd)
kubectl="$repo_root/deploy/rcc/kubectl-cc1"
base_url="https://rcc.cc1.opl.io.kr/directus"

secret=$("$kubectl" -n directus get secret directus-secrets -o json)
email=$(jq -r '.data["admin-email"]' <<< "$secret" | base64 -d)
password=$(jq -r '.data["admin-password"]' <<< "$secret" | base64 -d)
unset secret
login=$(jq -nc --arg email "$email" --arg password "$password" '{email:$email,password:$password,mode:"json"}')
unset email password
token=$(curl -fsS -H 'Content-Type: application/json' --data "$login" "$base_url/auth/login" | jq -r '.data.access_token')
unset login
test -n "$token" && test "$token" != null

api() {
  local method=$1 path=$2 body=${3:-}
  if [[ -n $body ]]; then
    curl -fsS -X "$method" -H "Authorization: Bearer $token" -H 'Content-Type: application/json' --data "$body" "$base_url$path"
  else
    curl -fsS -X "$method" -H "Authorization: Bearer $token" "$base_url$path"
  fi
}

if ! api GET /collections/sd_pages >/dev/null 2>&1; then
  api POST /collections '{"collection":"sd_pages","meta":{"icon":"web","note":"SIGMA DRIVE public sample page"},"schema":{"name":"sd_pages"},"fields":[{"field":"id","type":"integer","schema":{"is_primary_key":true,"has_auto_increment":true},"meta":{"interface":"input","hidden":true}},{"field":"slug","type":"string","schema":{"is_nullable":false},"meta":{"interface":"input","required":true}},{"field":"status","type":"string","schema":{"default_value":"draft"},"meta":{"interface":"select-dropdown","options":{"choices":[{"text":"Draft","value":"draft"},{"text":"Published","value":"published"}]}}},{"field":"title","type":"string","meta":{"interface":"input","required":true}},{"field":"subtitle","type":"text","meta":{"interface":"input-multiline"}},{"field":"body","type":"text","meta":{"interface":"input-multiline"}}]}' >/dev/null
fi

if ! api GET /collections/sd_features >/dev/null 2>&1; then
  api POST /collections '{"collection":"sd_features","meta":{"icon":"view_module","note":"SIGMA DRIVE public sample cards"},"schema":{"name":"sd_features"},"fields":[{"field":"id","type":"integer","schema":{"is_primary_key":true,"has_auto_increment":true},"meta":{"interface":"input","hidden":true}},{"field":"sort","type":"integer","meta":{"interface":"input"}},{"field":"status","type":"string","schema":{"default_value":"draft"},"meta":{"interface":"select-dropdown","options":{"choices":[{"text":"Draft","value":"draft"},{"text":"Published","value":"published"}]}}},{"field":"title","type":"string","meta":{"interface":"input","required":true}},{"field":"description","type":"text","meta":{"interface":"input-multiline"}}]}' >/dev/null
fi

page_count=$(api GET '/items/sd_pages?filter%5Bslug%5D%5B_eq%5D=home&limit=1' | jq '.data | length')
if [[ $page_count == 0 ]]; then
  api POST /items/sd_pages '{"slug":"home","status":"published","title":"데이터와 경험을 연결하다.","subtitle":"Directus에서 콘텐츠를 수정하면 이 샘플 사이트에 반영됩니다. 모델, 공개 권한, 페이지 렌더링을 한 번에 살펴보세요.","body":"아래 카드는 Directus의 sd_features 컬렉션에서 실시간으로 읽어 옵니다."}' >/dev/null
fi

feature_count=$(api GET '/items/sd_features?limit=1' | jq '.data | length')
if [[ $feature_count == 0 ]]; then
  api POST /items/sd_features '[{"sort":1,"status":"published","title":"구조화된 콘텐츠","description":"제목과 설명을 필드로 분리해, 같은 데이터를 다양한 화면에서 재사용할 수 있습니다."},{"sort":2,"status":"published","title":"공개 상태 관리","description":"초안은 관리자에게만 보이고, 발행된 콘텐츠만 공개 페이지에서 조회됩니다."},{"sort":3,"status":"published","title":"수정 즉시 반영","description":"Directus에서 문구를 바꾼 뒤 페이지를 새로고침해 데이터와 화면의 연결을 확인해 보세요."}]' >/dev/null
fi

unset token
printf 'Directus sample collections and seed content are ready.\n'
