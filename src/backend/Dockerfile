# Один образ для Backend API, Generation Worker і одноразового сервісу migrate (§2.2.2).
# Збірка з кореня репозиторію: docker build -f src/backend/Dockerfile .
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY src/backend/package.json src/backend/
RUN npm ci --omit=dev --ignore-scripts -w src/backend --include-workspace-root=false \
  && npm cache clean --force

FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4
ENV NODE_ENV=production
# npm і corepack у runtime не потрібні (запуск — node); їх залежності — поверхня атаки (Trivy).
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src/backend/package.json src/backend/
COPY src/backend/src src/backend/src
COPY src/backend/scripts src/backend/scripts
# Специфікація для Swagger UI (/api/docs) поза production.
COPY docs/api/openapi.yaml docs/api/openapi.yaml
# Том File Storage: іменований том успадковує власника каталогу з образу.
RUN mkdir -p /data/files && chown node:node /data/files
WORKDIR /app/src/backend
USER node
EXPOSE 3000
# Worker перевизначає healthcheck у docker-compose (власний порт WORKER_HEALTH_PORT).
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "src/composition/api.js"]
