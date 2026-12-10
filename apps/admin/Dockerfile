# Production image for apps/admin (Next.js standalone server).
# Build from the repo root:
#   docker build -f apps/admin/Dockerfile --build-arg NEXT_PUBLIC_API_URL=https://api.example.org -t chema-admin .
# NEXT_PUBLIC_* values are compiled into the browser bundle and the CSP, so
# each environment needs its own image build.
FROM node:22-alpine AS build
WORKDIR /repo
RUN npm install -g pnpm@10.33.0
COPY . .
RUN pnpm install --frozen-lockfile
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_STAFF_SSO=0
ENV NEXT_PUBLIC_STAFF_SSO=$NEXT_PUBLIC_STAFF_SSO
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL NEXT_OUTPUT=standalone NEXT_TELEMETRY_DISABLED=1
RUN test -n "$NEXT_PUBLIC_API_URL" || (echo "NEXT_PUBLIC_API_URL build arg is required" && exit 1)
RUN pnpm --filter @chema/admin build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3001 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /repo/apps/admin/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/admin/.next/static ./apps/admin/.next/static
USER node
EXPOSE 3001
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:3001/login >/dev/null || exit 1
CMD ["node", "apps/admin/server.js"]
