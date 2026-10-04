FROM docker.io/library/node:24-alpine@sha256:ebfe2f90462722a7a4de65e91990e97fe0d401c70e0e762c5b53302f905ec1c1
WORKDIR /app
COPY --chmod=644 package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY --chmod=644 server.js ./
USER 10001:10001
EXPOSE 3000
CMD ["node", "server.js"]
