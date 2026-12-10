# Image for the API, the worker and the one-shot migration job (same image,
# different command). Runs TypeScript via tsx: there is no build step.
# Build from the repo root: docker build -f apps/api/Dockerfile -t chema-api .
#   api:     (default CMD)
#   worker:  node --import tsx apps/api/src/worker.ts
#   migrate: node --import tsx packages/shared/src/db/cli.ts
FROM node:22-alpine
WORKDIR /app
RUN npm install -g pnpm@10.33.0
COPY . .
RUN pnpm install --frozen-lockfile && pnpm store prune
ENV NODE_ENV=production PORT=7600 HOST=0.0.0.0
# Encrypted document blobs (named volume inherits this ownership on first mount).
RUN mkdir -p /data/blobs /data/anchors && chown node:node /data/blobs /data/anchors
USER node
EXPOSE 7600
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:7600/health >/dev/null || exit 1
CMD ["node", "--import", "tsx", "apps/api/src/server.ts"]
