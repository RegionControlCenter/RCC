FROM node:22-bookworm-slim@sha256:c3de60bf2f9dd0ac6370e6117950ff62d6e339527e7472301c9c78a017978392
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY model.mjs server.mjs ./
# Pin both upstream library and model revision. Runtime never downloads models.
RUN node --input-type=module -e "import {loadModel} from './model.mjs';const m=await loadModel();await m('query: 준비',{pooling:'mean',normalize:true});" \
 && chown -R 1001:1001 /app
USER 1001
ENV HF_HUB_OFFLINE=1
EXPOSE 8080
CMD ["node","server.mjs"]
