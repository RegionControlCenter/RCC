# rcc-ops-mcp — read-only Kubernetes MCP server for the RCC AI agent.
# Build from `backend/`: docker build -f rcc-ops-mcp/Dockerfile .
FROM docker.io/library/node:22-alpine@sha256:16e22a550f3863206a3f701448c45f7912c6896a62de43add43bb9c86130c3e2
RUN apk upgrade --no-cache \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
COPY rcc-ops-mcp/server.js ./server.js
COPY --chown=1001:1001 os-shell /os-shell
COPY rcc-ops-mcp/tools.js /rcc-ops-mcp/tools.js
COPY rcc-ops-mcp/tools.js ./tools.js
COPY rcc-ops-mcp/package.json ./package.json
# One HMAC implementation shared with the Console Backend.
COPY opensphere-console-backend/agent-internal-signature.js ./agent-internal-signature.js
RUN chown -R 1001:1001 /app && chmod -R u=rwX,go=rX /app
ENV PORT=8090
EXPOSE 8090
USER 1001
CMD ["node", "/app/server.js"]
