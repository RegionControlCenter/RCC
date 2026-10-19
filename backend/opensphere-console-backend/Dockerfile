# Console Backend — Supabase-authenticated policy and API boundary.
FROM docker.io/library/node:22-alpine@sha256:16e22a550f3863206a3f701448c45f7912c6896a62de43add43bb9c86130c3e2
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app/opensphere-console-backend
# Build with `docker build -f opensphere-console-backend/Dockerfile .` from
# `backend/`, so the API and Dispatcher share one validated input contract.
COPY opensphere-console-backend/server.js ./server.js
COPY opensphere-console-backend/supabase-auth.js ./supabase-auth.js
COPY opensphere-console-backend/cli-token-policy.js ./cli-token-policy.js
COPY opensphere-console-backend/notification-api.js ./notification-api.js
COPY opensphere-console-backend/external-channel-api.js ./external-channel-api.js
COPY opensphere-console-backend/recovery-owner.js ./recovery-owner.js
COPY opensphere-console-backend/kubernetes-read-proxy.js ./kubernetes-read-proxy.js
COPY --chown=1001:1001 kubernetes-clusters /app/kubernetes-clusters
COPY opensphere-console-backend/argocd-status.js ./argocd-status.js
COPY opensphere-console-backend/argocd-console.js ./argocd-console.js
COPY opensphere-console-backend/argocd-native.js ./argocd-native.js
COPY opensphere-console-backend/mail-extensions-api.js ./mail-extensions-api.js
COPY opensphere-console-backend/mail-ai-gateway.js ./mail-ai-gateway.js
COPY opensphere-console-backend/stalwart-api.js ./stalwart-api.js
COPY opensphere-console-backend/stalwart-console-api.js ./stalwart-console-api.js
COPY opensphere-console-backend/stalwart-console-objects.json ./stalwart-console-objects.json
COPY opensphere-console-backend/agent-signature.js ./agent-signature.js
COPY opensphere-console-backend/host-api.js ./host-api.js
COPY opensphere-console-backend/prometheus-metrics.js ./prometheus-metrics.js
COPY opensphere-console-backend/pod-metrics.js ./pod-metrics.js
COPY opensphere-console-backend/beszel-metrics-api.js ./beszel-metrics-api.js
COPY opensphere-console-backend/host-metrics-router.js ./host-metrics-router.js
COPY opensphere-console-backend/bbss-status.js ./bbss-status.js
COPY opensphere-console-backend/admin-overview-status.js ./admin-overview-status.js
COPY opensphere-console-backend/manual-api.js ./manual-api.js
COPY opensphere-console-backend/domain-knowledge.js ./domain-knowledge.js
COPY opensphere-console-backend/knowledge-embedding-client.js ./knowledge-embedding-client.js
COPY manual-seeds/polyon-domain-knowledge.json /app/manual-seeds/polyon-domain-knowledge.json
COPY opensphere-console-backend/operation-api.js ./operation-api.js
COPY opensphere-console-backend/maintenance-coordinator.js ./maintenance-coordinator.js
COPY opensphere-console-backend/maintenance-client.js ./maintenance-client.js
# RCC AI agent: per-user OpenClaw runtime controller and /api/agent surface.
COPY opensphere-console-backend/agent-session-rpc.js ./agent-session-rpc.js
COPY opensphere-console-backend/agent-model-rpc.js ./agent-model-rpc.js
COPY opensphere-console-backend/agent-api.js ./agent-api.js
COPY opensphere-console-backend/agent-llm-profiles.js ./agent-llm-profiles.js
COPY opensphere-console-backend/agent-llm-consumers.js ./agent-llm-consumers.js
COPY opensphere-console-backend/agent-route-catalog.js ./agent-route-catalog.js
COPY opensphere-console-backend/agent-route-policy.js ./agent-route-policy.js
COPY opensphere-console-backend/agent-route-state.js ./agent-route-state.js
COPY opensphere-console-backend/agent-route-engine.js ./agent-route-engine.js
COPY opensphere-console-backend/agent-route-validation.js ./agent-route-validation.js
COPY --chown=1001:1001 os-shell /app/os-shell
COPY rcc-ops-mcp/tools.js /app/rcc-ops-mcp/tools.js
COPY opensphere-console-backend/agent-console.js ./agent-console.js
COPY opensphere-console-backend/agent-console-ws.js ./agent-console-ws.js
COPY opensphere-console-backend/agent-console-device.js ./agent-console-device.js
COPY opensphere-console-backend/agent-console-policy.js ./agent-console-policy.js
COPY opensphere-console-backend/agent-console-methods.js ./agent-console-methods.js
COPY opensphere-console-backend/agent-console-coverage.js ./agent-console-coverage.js
COPY opensphere-console-backend/agent-openclaw.js ./agent-openclaw.js
COPY opensphere-console-backend/openclaw-release.json ./openclaw-release.json
COPY opensphere-console-backend/agent-release-state.js ./agent-release-state.js
COPY opensphere-console-backend/agent-self-status.js ./agent-self-status.js
COPY opensphere-console-backend/agent-fleet-status.js ./agent-fleet-status.js
COPY opensphere-console-backend/r2d2-build.json ./r2d2-build.json
COPY opensphere-console-backend/agent-runtime.js ./agent-runtime.js
COPY opensphere-console-backend/gateway-resources.js ./gateway-resources.js
COPY opensphere-console-backend/agent-internal-signature.js ./agent-internal-signature.js
COPY opensphere-console-backend/agent-telegram.js ./agent-telegram.js
COPY opensphere-console-backend/agent-transport-auth.js ./agent-transport-auth.js
COPY opensphere-console-backend/agent-skills.js ./agent-skills.js
# RCC ops skills pack (versioned in the repo, published read-only to gateways).
COPY agent-skills ./agent-skills
# The maintenance service shares this image but runs as a different workload
# with a different ServiceAccount and a different command.
COPY rcc-maintenance/server.js /app/rcc-maintenance/server.js
COPY notification-dispatcher/contract.js /app/notification-dispatcher/contract.js
# Manual content is served read-only from this generated seed. It is a build
# artifact of `npm run manual:seed` (backend/manual-seeds).
COPY manual-seeds/opensphere-core-manuals.json \
     /app/manual-seeds/opensphere-core-manuals.json
RUN chown -R 1001:1001 /app \
    && chmod -R u=rwX,go=rX /app
ENV PORT=8080
EXPOSE 8080
USER 1001
CMD ["node", "/app/opensphere-console-backend/server.js"]
