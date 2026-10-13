# CC1 Argo CD bootstrap and operations

## Installed scope (2026-10-13)

Explicit operator authorization: Telegram message `47581`, “Ok, 계획대로 진행해”.
This is an initial installation, not a completed RCC deployment adapter or an
OpenClaw engine update. Existing `polyon/cc1-config` remains unchanged.

- Argo CD **v3.5.5**, non-high-availability, four core pods on the existing ARM64 node.
- Private internal Gitea repository **`polyon/rcc-gitops`**.
- Manual Applications `rcc-cc1-web` and `rcc-cc1-pilot`.
- Production ownership is only `Deployment` and `Service` named
  `polyon-rcc/polyon-rcc-web`. The existing Ingress, credentials and service
  selector/ports were not transferred or changed.
- No automated sync, self-heal, prune, force/replace, or cascading-delete finalizer.
- Cluster-wide workload writes and reads of production Secrets are denied.
- The default project is restricted. `rcc-platform` cannot target `argocd` or
  introduce Secrets, persistent volumes, cluster resources or access-control objects.

The current web artifact is unchanged. Its containerd manifest alias is:

```text
docker.io/library/polyon-rcc-web@sha256:c826b204299882cfd51af45b55e252cafc145fe43c4e2073593c61902540f720
```

`imagePullPolicy: Never` deliberately fails rather than falling back to an
unpublished `docker.io/library/polyon-rcc-web` registry name. A cached digest
alias is not an external image publication. Import the protected image archive
and re-check the exact manifest/config digests before recovering onto a new node.

## Reviewable source

`cc1/vendor/install.yaml` is the unmodified upstream v3.5.5 release bundle.
SHA-256: `90dc9094bf4c5964afd9c0e35d735e1c2fcbbda4f8e36799c092d9864ed65f50`.
`build-bootstrap.mjs` checks this hash and the ARM64 image/signature binding before
rendering a restricted bundle. The official Argo CD index signature was verified
with a release-specific GitHub Actions identity and issuer; the selected ARM64
manifest is in that signed index. Independent SLSA provenance was **not** found
and is not reported as verified. Redis/Dex/pilot architecture and digests were
checked; they are not represented as having the same Argo CD publisher signature.

```sh
node deploy/argocd/build-bootstrap.mjs deploy/argocd/rendered
node --test deploy/argocd/bootstrap.test.mjs deploy/argocd/delivery.test.mjs \
  deploy/rcc/delivery-filter.test.mjs backend/dupa-control/rcc-deployment-contract.test.js
bash -n deploy/rcc/deploy-cc1.sh
git diff --check
```

For a reviewed bootstrap/recovery, stream local manifests through the existing
remote wrapper. A local `-f` pathname is not visible on the remote node.

```sh
./deploy/rcc/kubectl-cc1 apply --server-side --field-manager=rcc-argocd-bootstrap \
  --dry-run=server -f - < deploy/argocd/rendered/namespaces.yaml
./deploy/rcc/kubectl-cc1 apply --server-side --field-manager=rcc-argocd-bootstrap \
  --dry-run=server -f - < deploy/argocd/rendered/crds.yaml
```

Apply namespaces and established custom resource definitions before runtime;
review the actual diff before each subsequent apply. Never add `--force-conflicts`
to bypass another writer. The already-existing default project's bootstrap fields
were explicitly inspected and changed with UID/generation preconditions, not force.
Do not apply the unmodified upstream bundle directly: it restores broader roles
and policies which this installation deliberately restricts.

## Gitea authority and credentials

- `rcc-argocd-read`: restricted bot, `read:repository`, only this private repository.
- `rcc-gitops-publisher`: restricted bot, repository read/write, no repository admin.
- Existing `polyon-review` and `polyon-control`: review and merge; their original
  repository, credentials and protection rules are preserved.
- `main`: signed commits, one content-bound approval, required status
  `rcc/delivery-conformance`, no direct/force push or administrator bypass.

Reader and publisher tokens reside in
`polyon-rcc/rcc-gitops-service-credentials`; only the reader is copied into
`argocd/rcc-gitops-repository`. No token is stored in a Git URL or this source tree.
`setup-gitea.py` is a **CC1 operator bootstrap** helper and runs remotely, only
after a verified backup. It contains the narrowly scoped initialization fix for
Gitea 1.26.3's newly created, restricted token-only bots; it never changes a human
account's password policy.

`publish-reviewed.py` revalidates an exact proposed workload against the frozen
baseline before publishing it, binds a status/review to its digest, verifies the
candidate and merge signatures, and rereads uncertain merge results. Its bootstrap
authorization is not a fabricated RCC user login or an implemented production
approval API. Subsequent business changes need their own authorization and a
reviewed delivery policy; do not reuse message `47581` for unrelated releases.

## Private operator access

No public Argo CD domain, ingress or new identity-provider client was created.
Use a private SSH-authenticated loopback tunnel:

```sh
ssh -o BatchMode=yes -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:18080:127.0.0.1:18080 cc1-k3s \
  'sudo k3s kubectl -n argocd port-forward --address 127.0.0.1 svc/argocd-server 18080:443'
```

Argo CD browser address: `https://127.0.0.1:18080`. The bootstrap certificate is
self-signed only behind this private tunnel. `operator-api.py` refuses credential-
bearing session/settings export and uses this exact loopback address. It verifies
the server version, changes the initial password, verifies login, then deletes only
the newly generated initial-password copy. The operator credential is in
`argocd/rcc-argocd-operator`; the short-lived local session is mode `0600` under the
private workspace `secure/` directory, never in Git or the report attachment.

## Manual sync and completion

Inspect the current operation before repeating a request whose result is unknown.
Select an exact approved **commit**, not an unresolved `main`, and leave prune
and force false. `wait-application.py` checks the exact operation revision and
application health; an immediate old `kubectl rollout status` is insufficient.

```sh
python3 deploy/argocd/operator-api.py request GET /api/v1/applications/rcc-cc1-web
python3 deploy/argocd/wait-application.py rcc-cc1-web <approved-commit> Healthy
```

Acceptance also requires service response, running image identity and the actual
authenticated user path. Sync `Succeeded` alone is not a successful release.
The isolated pilot demonstrated this: the deliberately failing process produced
`Succeeded` sync with `Degraded` health, then a signed recovery restored HTTP.
The initial web takeover preserves the exact previous application bytes; a
production downgrade to a different business version has not been tested.

The legacy `deploy/rcc/deploy-cc1.sh` now checks ownership twice and filters only
these two web identities from its apply stream. A verified absent namespace still
supports a fresh installation, while transport/unknown-owner errors fail closed.
Building a web image in the legacy deployer does **not** deploy it after handoff.
Its output explicitly reports `WEB_IMAGE_BUILT_NOT_APPLIED`.

## Monitoring and the first observation window

`cc1/monitoring.yaml`: actual Prometheus collection for the controller, repository
server and API server, plus degraded/drift/missing-metrics rules.
`cc1/dashboard.yaml`: six-panel dashboard provisioned by the existing Grafana
sidecar, datasource UID `prometheus`, dashboard UID `rcc-argocd-cc1`.
Dashboard provisioning and query responses were checked; browser rendering is not
claimed. No new observability server is installed.

The existing Alertmanager initially routes to `null`, and RCC has no registered
notification channel. Thus rule evaluation works, but external alert delivery is
not verified/configured. Keep this distinction until a recipient and a real
delivery path are confirmed.

```sh
python3 deploy/argocd/observe-cc1.py \
  /Users/jupiter/.openclaw/workspace/reports/2026-10-13-argocd-cc1-installation
```

This read-only checker records actual health, all three metrics endpoints, four
core pods, public asset hashes, untouched workloads and historical samples.
At 24 hours it also requires at least 95% of expected 30-second samples. It does
not claim an authenticated user journey. Scheduled checks at 1/6/24 hours and a
main-session continuation after 24 hours are recorded in the execution evidence.
They do not deploy anything or expand resource ownership.

## Backup and recovery

Protected CC1 path: `/var/lib/r2d2-upgrades/argocd-cc1-20261013/`.
Protected off-node path: `/Users/jupiter/.openclaw/secure/argocd-cc1-20261013/`.
Neither is a report directory or source repository.

The encrypted `.tar.gz.age` backups authenticate-decrypted to the exact recorded
plaintext hashes. The private identity is separate from the archives. Gitea
database restoration succeeded in two isolated probe databases, and the native
delivery Git repository was extracted separately and passed full Git integrity
checking. No production database was restored. The post-install snapshot includes
new Argo CD credentials, Applications, monitoring and `rcc-gitops`.

Gitea's root filesystem and `/tmp` are read-only; `/tmp/gitea` is its existing
writable temporary mount. Put native dump output there, not in `/tmp` directly.
Keep PostgreSQL dump and native repository/config files as a matching set and
verify the recorded Git head. Do not publish raw backups or the private identity.

Recovery order: infrastructure/storage → original secrets and Gitea state →
restricted pinned Argo CD bootstrap → repository/operator credential restore →
projects/Applications → exact manifest/image comparison → manual workload sync →
real service and authenticated user verification. Restore the cached web archive
before syncing with `Never` on a clean node. Never delete an Application/namespace/
persistent volume as a routine rollback, and do not give Argo CD ownership of
Gitea or databases to eliminate the bootstrap dependency.

## Remaining gates

1. Complete and evaluate the minimum 24-hour observation window.
2. Verify authenticated RCC login/chat/tools/additional-authentication paths and a
   distinct previous business version before declaring full operational acceptance.
3. Configure an authorized private image registry: current GitHub credentials
   returned HTTP 403 for package access, so no RCC image was published there.
4. Confirm a notification recipient and test delivery; public domain/single-sign-on
   requires separate registered client/callback/group settings before exposure.
5. Only then review automatic sync or additional fixed services. Backend, runtime
   gateways, data migration, RCC adapter and OpenClaw updater are not silently
   included in this first takeover.

## RCC native status entry (2026-10-13 follow-up, Telegram 47598)

`Argo CD 관리` is a first-level RCC navigation entry at `/argocd`. The RCC Console
administrator role gates the menu, route and every read request. The browser uses
`GET /api/platform/argocd/status`; no Argo CD admin session is forwarded.
`cc1/rcc-status-reader.yaml` grants the existing RCC backend only named-Application
`get` for `rcc-cc1-web` and `rcc-cc1-pilot`, not list/write/Secret access.
This follow-up updates the existing backend and the Argo-owned web release, but
does **not** transfer backend ownership or enable auto-sync, prune or self-heal.
The native page distinguishes sync, health, latest operation, last successful
deployment history, stale compare evidence and unobserved business verification.

## Native Argo CD frontend (Telegram 47612)

The same `/argocd` menu now defaults to a launch panel for the **original Argo CD
frontend** as an independent full-page document, never an iframe. **상태 요약**
retains the independent summary. **원본 관리 화면 열기** replaces the RCC page;
**새 창에서 열기** opens a separate tab on the same authenticated route. This is not
a duplicate implementation of Argo's resource tree, diff, logs or history UI.

`POST /api/platform/argocd/console-session` verifies a real RCC browser login and
the current Console administrator role. A 15-minute, token-expiry-bounded AES-GCM
ticket is HttpOnly/Secure/SameSite=Strict and scoped only to
`/api/platform/argocd/console`. Every native request revalidates the original RCC
bearer and live operator roles. Logout/account switch clears the ticket; stream
leases are bounded by its expiry. CLI/PAT tokens cannot establish this browser
handoff. Opening a read session does not weaken MFA for operational mutations.

A separate tab does not clone RCC sessionStorage. Its initial native requests
use the prepared HttpOnly ticket, but lease renewal needs a real RCC login if
that tab has no RCC session. Use the same-tab launch for login continuity.

The backend injects an API-key-only Argo service account `rcc-console`. The key
has get permission only for `rcc-cc1-web`, `rcc-cc1-pilot`, their logs and the
`rcc-platform` project, with no sync/create/delete/exec/account-administration
permission. Native mutations are also refused at the RCC proxy. The Argo UI can
show supported management actions, but this account cannot bypass the existing
reviewed Git/manual-deployment contract. The private bootstrap `admin` is not
forwarded. Argo sees the delegated service identity; RCC records the real human
subject in the handoff audit and request logs.

The `rcc-platform` kind whitelist includes runtime descendants `Pod` and
`ReplicaSet` so the original resource tree/log viewer can see them. Before this
addition the tree contained only declared Service/Deployment/ConfigMap objects.
This is **visibility, not new delivery authority**: both the content validator
and Kubernetes roles reject direct Pod/ReplicaSet creation or mutation in both
destinations. The existing source/destination/Secret/stateful/cluster boundaries
remain unchanged.

Apply only `cc1/native-access.yaml` after its server-side dry run, then run:

```sh
python3 deploy/argocd/configure-native-console.py 47612
```

This merges only the new account/RBAC entries using resource-version guards and
creates `polyon-rcc/rcc-argocd-console` without printing its values. Mount its
`session-key`, `argo-token`, `ca.crt` read-only at `/var/run/rcc-argocd-console` in
the existing RCC backend and set `RCC_ARGO_CONSOLE_CREDENTIAL_DIR` to that path.
No new Secret-read API permission is granted to the backend. The NetworkPolicy
admits only the RCC backend to the native Argo server. Pod-log reads are granted
only to the Argo server in the two approved application namespaces.

The reverse proxy validates Argo's existing public certificate against its
exact service DNS name, strips browser identity/cookies/authorization, and
rewrites the original HTML base href and adds a small external RCC lease companion.
Before ticket expiry the companion navigates through the real RCC login and back
to an allowlisted native application route; no credential enters the script.
`frame-ancestors 'none'` prevents embedding the native tool. The native JS/CSS remain
unaltered. No public Argo Ingress/DNS, shared admin credential, new Okta client,
disabled Argo auth, or upstream root-path change is introduced; private operator
access and existing observation jobs continue to work.

The native reader token expires after 90 days. Its exact expiry is reported as
non-secret setup evidence. Rotate it before expiry using a new uniquely named
token for the same restricted account; verify the same visibility/can-i checks,
then CAS-update only `argo-token` in the projected Secret over Kubernetes stdin
and revoke the previous token after verification. Keep `session-key` unchanged
during reader-token rotation; rotate it with a backend restart when invalidating
all tickets. If Argo's certificate changes, replace only the public `ca.crt`
after verifying the new certificate. Never disable TLS verification.

Rollback removes the launch entry using a reviewed prior web image and restores
the prior backend image/spec. Remove only this account binding/new native Role
bindings/NetworkPolicy after checking no active reader depends on them. Never
restore complete old Secret/ConfigMap objects over unrelated changes.
