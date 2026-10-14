FROM node:22-alpine
WORKDIR /app
COPY --chown=1001:1001 backend/network-reconciler /app/network-reconciler
COPY --chown=1001:1001 backend/kubernetes-clusters /app/kubernetes-clusters
COPY --chown=1001:1001 backend/os-shell/domains /app/os-shell/domains
USER 1001:1001
CMD ["node","/app/network-reconciler/server.js"]
