# PolyON Mail · complete Stalwart management

## Scope and navigation

`/mail` opens the complete Stalwart management workspace within RCC. Its canonical
route is `/mail/manage`; the `path` query parameter preserves the selected original
page for direct links and reloads. Management, Settings and Account retain the
original lists, detail/edit forms, search and edition/permission restrictions.
This is not an external link or a hand-selected replacement for the original UI.

The complete, version-matched `stalwartlabs/webui` v1.0.11 application lives in
`vendor/stalwart-webui`. The running Stalwart v0.16.26 server supplies its schema:
150 objects, 360 forms, 72 lists and three layouts at integration time. With the
installed Community edition and full administrator identity, 130 original menu
links are available; 12 original edition-restricted entries remain restricted.
They are not silently replaced or unlocked by RCC.

The four native quick-operation areas remain separate: `/mail/overview`,
`/mail/domains`, `/mail/accounts` and `/mail/queue`. They keep their narrow API,
explicit confirmation dialogs, ordinary-mailbox protection and operational facts.

Both `cmars.kr` and `sigmadrive.net` use the same Stalwart instance. The former
SigmaDrive mail destination is not used. The canonical mail host is
`smtp.cmars.kr`. Mail exchange, authenticated submission, mailbox access and
JMAP use `smtp.cmars.kr` / `smtp.sigmadrive.net` for the corresponding domain.
Webmail is a separate JMAP application at `https://mail.cmars.kr/` and
`https://mail.sigmadrive.net/`, with host-bound sessions. Each legacy `webmail`
host redirects to its own domain's `mail` root, discarding old paths and queries.
The shared public address, ordinary accounts, message data and existing delivery
queue are preserved. The reverse-name target for future provider configuration
is now `smtp.cmars.kr`; the earlier support follow-up mentioned `mail.cmars.kr`
before this role change. No new provider comment has been sent by this update.

## Complete-management authentication and transport

The same-origin `/stalwart-console/` subapplication isolates original styles from
the RCC shell. A per-load challenge and exact parent/source/origin checks bridge
the existing RCC administrator session. Only the actual RCC access token enters
frame memory; it is not persisted there, embedded at build time or placed in URLs.
Logout, identity changes and destruction clear the connection. Direct standalone
frame access asks the operator to reconnect through RCC, not enter a Stalwart
administrator password. No synthetic production user token or forged user session
is used.

`/api/platform/mail-console` authenticates every request with the existing RCC
console-administrator policy. Reads can use a valid ordinary assurance session;
mutations and active delivery diagnostics require the existing `aal2` additional
authentication. A pre-write MFA denial opens RCC's existing challenge. Completing
it does not replay the write: the operator must select Save/Create again. Unknown
write outcomes must be checked before retrying. Request IDs correlate audit intent
and are not a durable idempotency journal.

Only the versioned original protocol routes and server-schema object methods are
accepted. The fixed private `stalwart-console-control:8083` broker uses a dedicated
Stalwart **Admin** service identity, `rcc-full-console@cmars.kr`, because complete
management needs broader authority than the original four quick-operation areas.
Its password is mounted only in the mail namespace. RCC receives only a separate
broker token. This is an explicit new full-management identity; the existing
limited reader and narrow writer are not broadened. There is no public broker
Ingress, arbitrary upstream URL, authentication bypass or automatic mutation retry.

The original Account section refers to the connected Stalwart administration
identity, not a mailbox user's RCC identity. Ordinary mailbox management remains
under Management → Directory → Accounts. Service-identity credential rotation must
also update the private credential Secret to preserve the management connection.

Original metrics/tracing/delivery streams use authenticated fetch streaming. RCC
and short-lived stream tokens travel in headers, not browser URLs. Streams stop on
connection teardown and cannot outlive the RCC token or the server-side duration
limit. Features restricted by the installed edition retain their original status.

## Native quick-operation boundary

The fixed `/api/platform/mail` endpoints keep console-admin authorization and
multi-factor mutation policy. Reads use the dedicated limited identity. Writes
use the existing private `stalwart-control:8082` service with validated routes,
not arbitrary JMAP, impersonation, mailbox reading or mail sending.

Supported quick operations are observed operational/backup/delivery status;
domain registration and enabled/description changes; ordinary mailbox creation,
quota/description/login changes and password reset; and selected queue retry or
cancel. Password reset replaces password and app credentials as explained by its
confirmation. Administrator and custom-role accounts are protected in this editor.
Passwords, private keys and message contents do not enter quick reads or audits.

## Backend configuration

Read-only directory mounts, never embedded application secrets:

```
RCC_STALWART_URL=http://stalwart-primary.polyon-mail.svc.cluster.local:8080
RCC_STALWART_CREDENTIAL_FILE=/var/run/rcc-stalwart/credentials.json
RCC_STALWART_BROKER_URL=http://stalwart-control.polyon-mail.svc.cluster.local:8082
RCC_STALWART_BROKER_TOKEN_FILE=/var/run/rcc-stalwart/broker-token
RCC_STALWART_OPERATIONS_FILE=/var/run/rcc-mail-operations/operations.json
RCC_STALWART_CONSOLE_BROKER_URL=http://stalwart-console-control.polyon-mail.svc.cluster.local:8083
RCC_STALWART_CONSOLE_TOKEN_FILE=/var/run/rcc-stalwart-full-console/broker-token
```

The quick-operation Secret is `polyon-stalwart-management`; the full broker-token
Secret is `polyon-stalwart-full-console`. Operational facts use ConfigMap
`polyon-mail-operational-status`. Existing backend security context, authentication,
Argo permissions and application identities are preserved. Web changes use the
existing reviewed/signed GitOps delivery. The opt-in
`deploy/rcc/stalwart-backend.patch.json` records these mounts/environment settings
for restore; apply only after the mail Secrets and services exist.

## Source, build and license

Run `npm run build:stalwart` using Node 24 before building Angular. It compiles the
complete original app with RCC integration and copies it to
`public/stalwart-console/`. Production builds prohibit baked-in access-token and
debug overrides. The “통합 소스” link offers corresponding modified source and
original AGPL/alternative-license notices as `source.tar.gz`; it excludes node
modules, build outputs, local environment files and private application secrets.
The compiled directory is generated and not committed. Upstream source is pinned
with provenance and its original copyright/license notices preserved.

Run `npm run test:mail` with Node 24. Full verification includes all available
original menu routes with actual server responses, a task-owned empty Group's
create/edit/delete round trip, pre-write MFA without automatic replay, and
separate native quick-operation regression checks. Loopback fixtures must never
impersonate production users or submit external mail. Check frozen original Argo
assets, signed plugin files and source/dist manual contracts before release.

## Operational facts and limitations

Stalwart uses private OCI Object Storage for mail/attachment blobs and local
persistent RocksDB metadata. Encrypted cold backups include owned volumes,
configuration and all blobs. Daily backup is 04:15 Asia/Seoul; on a single node,
mail services briefly pause. Restore credentials through private root-only files,
not screenshots, source archives or browser storage.

Direct receiving and MX delivery are configured; no mandatory external relay is
added. Outbound TCP25 to multiple external MX servers timed out despite host and
OCI security egress allowances. External direct delivery is therefore incomplete;
webmail accepts external recipients into Stalwart’s authenticated submission queue
while warning that acceptance is not confirmed delivery. A successful
internal message or healthy Pod does not prove external delivery. The public IP
was ephemeral and lacked a PTR record at assessment. Resolve provider-side
outbound routing and stable-address/reverse-DNS conditions before external use.
A provider investigation draft exists but has not been submitted automatically.

## Product logo

The exact owner-provided Stalwart asset is served unchanged from
`/logos/products/stalwart.svg`. The fixed rail uses 32px and workspace headers
64px (48px mobile). The embedded original application also uses this supplied
asset. PolyON branding and other product logos are not replaced.


## PolyON 자체 고급 관리 (요청 48479)

`/mail/advanced/dashboard`에서 운영 대시보드·조직·수신/발신 이력·실시간 추적·추적 보관·시계열 지표·인공지능 분류·경보·모델 연결·마스킹 주소·메일 보관과 복원을 제공합니다. 원본의 대응 제한 메뉴와 직접 주소도 이 화면으로 연결합니다. 나머지 전체 관리 화면은 유지합니다.

Stalwart Community의 에디션·라이선스 검사는 변경하지 않습니다. 공개판의 실제 지원 경로 위에 독립 처리기와 영속 저장소를 추가한 기능입니다.

- 조직은 도메인별 관리 권한과 배정 용량을 분리합니다. 공유 메일 서버를 사용하며 고유 테넌트 식별자나 물리 저장소 분리를 제공한다고 표시하지 않습니다.
- 추가 인증과 서버 측 권한 검사 후 변경합니다. 조회 전용 구성원은 설정·계정·별칭·경보 확인 상태를 바꿀 수 없습니다.
- 암호화 보관 사본은 설치 이후 주기적으로 수집하며, 원문 다운로드·검증·편지함 복원을 지원합니다. 기본 자동 삭제 안 함입니다. 수집 사이에 삭제된 원문까지 보장하는 법적 보존·삭제 불가 저장소는 아닙니다.
- 자동 인공지능 분류는 꺼져 있습니다. 기존 모델을 선택하고 켜면 메일 내용 일부를 해당 제공자에게 전달합니다. 기본은 관찰이며, 격리 모드를 별도로 선택할 때만 실제 스팸함으로 이동합니다. 모델 인증 정보는 기존 보관소에 남습니다.
- 경보는 관리 화면 안에서 발생·확인·복구를 기록합니다. 외부 통보는 전송하지 않습니다.
- 비공개 처리 서비스와 전용 상태 볼륨을 사용하며, 기존 도메인·메일 계정·웹메일·메일 서버의 저장소는 초기화하지 않습니다. 원문 사본은 기존 비공개 객체 저장소의 별도 경로를 사용합니다.
- 기존 메일 백업 범위에 새 상태 볼륨과 비밀 설정이 포함됩니다. 보관 메타데이터·암호화 키·비공개 사본을 함께 복원해야 하며, 키는 노드 밖의 보호된 보관 장소에도 유지합니다.

모델 연결과 운영 절차의 구현은 PolyON-Mail 저장소의 `extensions/README.md`, RCC 연결은 `deploy/rcc/mail-extensions-backend.patch.json`을 참조합니다. 외부 25번 직접 발신의 사업자 제한은 이 기능 배포와 별개입니다.
