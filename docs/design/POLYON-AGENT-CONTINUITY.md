# PolyON internal agent continuity (2026-10-09)

OpenClaw is PolyON's internal agent execution engine, not a separately managed external product. PolyON authentication/authorization remains authoritative. An agent, a human identity, and a conversation are distinct objects, not separate human accounts.

## Runtime contract

- Server-verified actor owns `agent_session`. A deterministic, backend-only native key `agent:default:polyon:<session UUID>` is sent through `x-openclaw-session-key`; browser routing keys are never accepted.
- Normal turns send only new input. Existing UI histories bootstrap once (up to 500 complete messages, preserving up to 64,000 characters/message). Older UI history is not claimed to be migrated in full.
- Every user gateway receives its own 2Gi persistent home. System gateways preserve editable config; user gateways reseed locked/rendered config while retaining native execution state. Existing namespace/RBAC/tool restrictions stay unchanged. Deployments already use Recreate to prevent simultaneous gateway writers.
- Native transcripts/session management provide execution context. Supabase stores UI projections, tool evidence, governed proposals, usage, and the durable request ledger. These are not independent competing execution histories.
- Existing retention days feed native maintenance. Native lifecycle deletion archives then deletes with `expectedSessionId`, using read/write operator scopes, not admin. Native deleted transcript archives have an explicit 1-hour maintenance retention (physical cleanup follows upstream maintenance; logical deletion is immediate). A durable cleanup outbox retries retention-triggered native deletion.

## Execution state

Migration 0039 adds `agent_turn`, native bootstrap metadata, atomic claim/finish procedures, and the cleanup outbox. Backend-only writer grants and user-owned SELECT RLS preserve the existing trust boundary.

- Idempotency UUID + request digest identifies one execution. Reusing a key for a different payload is rejected. A partial unique index and transaction advisory lock allow only one running turn per user, preserving existing MCP evidence correlation.
- A 45-second execution lease is renewed every 10 seconds; partial text checkpoints follow renewal. Atomic completion is fenced by owner and a live lease. Another backend instance cannot replay a recorded request or overwrite an interrupted execution.
- Expired leases become `interrupted`; pending assistant projections become `aborted`, retaining partial text. No automatic mutation/task replay is performed. Recovery is evaluated on conversation read/new claim. Actual backend crash may take up to 45 seconds after the last renewal to become interrupted.
- Browser disconnection detaches delivery, not execution. Explicit POST `/api/agent/chat/stop` validates ownership before cancellation; timeout or lease failure cancels execution. Stop currently targets the active backend instance (CC1 runs one backend replica); multi-replica distributed cancellation is not claimed.
- UI restores only the last session ID from per-user local storage, fetches authoritative content, polls running executions, and clears state on identity switch/logout. Stale responses from the previous identity are ignored. No conversation content is stored locally.

## Verification

- 453 backend tests passed, including 8 new continuity cases (native key reuse/isolation, single import, durable deduplication, partial stream rejection, disconnect/explicit stop, stale lease recovery, cross-instance state, current-template readiness).
- Actual PostgreSQL/backend-role transaction verified claim, duplicate/conflicting payload, live-user lock, expired recovery, ownership, cleanup outbox, and rollback of test data.
- Actual Angular store/browser fixture verified saved session restoration, pending display, polling, identity switch, stale-response rejection and logout reset.
- Isolated CC1 gateway using installed OpenClaw 2026.9.8 retained a test marker across gateway restart. Read/write-only lifecycle cleanup was tested against that gateway.
- Deployed-code integration with a controlled pre-authenticated test actor exercised actual backend-role PostgREST, runtime controller, native inference, atomic completion, fresh-backend-instance deduplication, continuation, UI projections and native deletion. This does not bypass or claim real-browser login verification. Isolated test data/runtime/PVC were removed.
- CC1 backend `continuity-ready-20261009`, web `80a2001-continuity-20261009`: rollout passed; public main chunk SHA-256 matches the build.
- Production web build passed (existing initial bundle budget warning). Two older broad RCC source contracts still assert pre-existing obsolete route/menu structure; the backend suite above passes independently. Real end-user login/browser flows are not inferred from controlled fixtures.

## Scope boundaries

This phase does not enable native skill loading, memory search, subagents, shell access or automatic change execution. It establishes execution continuity for subsequent capability integration. Native session persistence does not guarantee unlimited model context, nor automatic process continuation after a crash. Long-history compression and workload-specific acceptance are later capability tests.
