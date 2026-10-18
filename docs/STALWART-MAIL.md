# PolyON Mail · Stalwart management

## Scope and navigation

`/mail` is an administrator-only native RCC page. The fixed icon rail and global
search link to it. `/mail/domains`, `/mail/accounts`, and `/mail/queue` support
lists, direct detail URLs, browser history, and explicit confirmation dialogs.
It is not an iframe or an automatic redirect to the upstream administrator UI.

Both `cmars.kr` and `sigmadrive.net` are served by the same Stalwart instance.
The former SigmaDrive mail destination is not used. The common canonical mail
host is `mail.cmars.kr`; both domains have matching `mail`, `smtp`, and `webmail`
entry points. Webmail is a separate JMAP application at
`https://webmail.cmars.kr/`; the SigmaDrive webmail hostname redirects there.

## Management boundary

The fixed `/api/platform/mail` endpoints use the existing console-administrator
authorization and multi-factor mutation policy. General RCC users cannot access
them. The backend reads with a dedicated, limited Stalwart service identity.
Writes go to the private `stalwart-control` service, which accepts only these
validated management routes and the console actor. It does not accept arbitrary
JMAP, mailbox-reading, mail-sending, impersonation, or arbitrary upstream URLs.

The private writer inherits Stalwart's ordinary User permissions because the
server requires a creator to hold the permissions it grants to a new User. It
also has the explicit management and reload/cache actions required by the
verified operations. Its credential is mounted only in the mail namespace.
The RCC backend's limited read identity is not broadened. The private service
is restricted by NetworkPolicy and has no public ingress.

Supported operations:

- Operational status, observed backup results, direct-delivery connectivity,
  certificate names and expiry, domains, accounts, and queued-envelope metadata.
- Domain registration and enabled/description changes. DNS and certificate
  management remain explicit; recommended DNS text is not evidence of published DNS.
- Ordinary mailbox creation, quota/description/login settings and password reset.
  Administrator and custom-role service accounts are protected from this editor.
- Retry the existing selected queue item, or cancel that selected item.
  Neither action creates a new mail submission.

Passwords, authentication objects, private keys and mailbox contents are not
included in reads or audit records. Password reset replaces existing password
and app credentials; the confirmation explains this. Unknown write results must
be checked by refreshing before another attempt; no automatic mutation replay
is performed. Request identifiers are audit correlation, not a durable write journal.

## Backend configuration

Read-only directory mounts, not embedded application secrets:

```
RCC_STALWART_URL=http://stalwart-primary.polyon-mail.svc.cluster.local:8080
RCC_STALWART_CREDENTIAL_FILE=/var/run/rcc-stalwart/credentials.json
RCC_STALWART_BROKER_URL=http://stalwart-control.polyon-mail.svc.cluster.local:8082
RCC_STALWART_BROKER_TOKEN_FILE=/var/run/rcc-stalwart/broker-token
RCC_STALWART_OPERATIONS_FILE=/var/run/rcc-mail-operations/operations.json
```

The credential Secret is `polyon-stalwart-management`; the non-secret operational
ConfigMap is `polyon-mail-operational-status`. Existing backend security context,
authentication, deployment settings, Argo permissions and application identities
are preserved. Web image changes use the existing reviewed/signed GitOps delivery.

## Operational facts and limitations

Stalwart v0.16.26 uses private OCI Object Storage for mail/attachment blobs and
a local persistent volume for RocksDB metadata. Encrypted cold backups include
owned volumes, configuration and all blobs. The daily backup window is 04:15
Asia/Seoul; a single-node installation briefly pauses the mail services.

Stalwart is configured for direct receiving and direct MX delivery, not a
mandatory external relay. At installation, outbound TCP port 25 to multiple
external MX servers timed out even though host and OCI security rules allowed
egress. External direct delivery is therefore incomplete. Webmail currently
limits recipients to the two installed domains. A successful internal mail test
or a healthy application pod does not prove external delivery.

The node public address was ephemeral and lacked a PTR record at assessment.
Resolve the provider-side outbound path and stable-address/reverse-DNS conditions
before enabling external recipients. The status page shows observed connection
results, and marks operational snapshots older than 15 minutes as needing a check.

## Verification

Run `npm run test:mail` with the project's Node 24 runtime. Browser checks use
sanitized actual read responses with isolated mutations; synthetic queue tests
are explicitly separated from real-server mailbox/domain checks. Live canaries
must not impersonate a production user or submit external mail.

Build the Angular application without modifying the frozen original Argo assets,
verify source/dist manual contracts, and compare all original Argo and signed
plugin files with the deployed parent image before release.

## Product logo

The owner-provided Stalwart asset is served unchanged from
`/logos/products/stalwart.svg`, using the provided statically.io logo source.
The fixed rail displays it at 32px; native management headers use 64px (48px
on mobile). It does not replace PolyON branding or other product logos.
