FROM node:22-alpine
WORKDIR /app
COPY contract.js telegram.js server.js external-backup-server.js ./
RUN chown -R node:node /app && chmod -R u=rwX,go=rX /app
USER node
EXPOSE 8081
CMD ["node", "server.js"]
