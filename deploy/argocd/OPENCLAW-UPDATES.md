# CC1 OpenClaw engine update via Argo CD

Initial authorization: Telegram 47623, OpenClaw 2026.10.1 → 2026.10.2.

- Argo manages the images of the existing system gateway and the currently stopped personal gateway only.
- RCC keeps configuration, Secrets, Services, PVCs, scaling and runtime lifecycle. No new personal gateway is started by this update.
- RCC reads the live engine images before configuration reconciliation and uses UID/resourceVersion guards. A concurrent image update conflicts rather than restoring the old approved image.
- Argo ignores non-image fields with `RespectIgnoreDifferences=true`; each reviewed delivery additionally validates the complete frozen baseline, allowing only verified image changes.
- Keep container/init-container `name` merge keys in the comparison. Ignoring them causes Argo's strategic three-way merge to fail before sync; frozen baseline validation already prevents identity changes.
- The new controller Role permits update/patch only on the two named existing Deployments, plus read/watch of runtime descendants. No create/delete, Secret/PVC/RBAC or scale-subresource write is granted.
- Native-view access is extended only to Application/project metadata. No native gateway log permission or deployment mutation permission is granted to browser viewers.
- Repository credentials are project-scoped. Run `python3 deploy/argocd/configure-openclaw-updates.py 47623` before comparison/sync: it adds a separate repository Secret for `rcc-openclaw-updates` using the existing restricted `rcc-argocd-read` token. The original `rcc-platform` credential is neither widened nor rotated. The helper refuses mismatched existing credentials; no token is committed to Git or printed.

For each release: discover exact stable metadata/digest → full change/scope review → contract tests → verified native backup/off-node copies → isolated backup-copy probe → content-bound signed/reviewed Gitea change → exact-revision system sync → native version/config/protocol/state checks → stopped-personal image sync → final preservation/observation evidence.

The initial operation uses the existing private bootstrap operator, never a browser administrator credential. It does not enable automatic promotion, auto-sync, force, prune, or deletion finalizers. Fully unattended future promotion is not claimed.

Before syncing, compare current Deployment UID/spec against the reviewed baseline. Take a new baseline rather than overwriting an intervening RCC configuration change. For rollback, publish the previous verified image through the same review path; if state migration is incompatible, stop the affected gateway and restore the protected pre-update state under explicit operator recovery authority. Never restore complete old Secret/ConfigMap objects over unrelated changes.

Source authority boundaries: `check-delivery.mjs`, `publish-reviewed.py`, `cc1/openclaw-update.yaml`, and `backend/opensphere-console-backend/agent-runtime.js`.
