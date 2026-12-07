# Build from the repository root: docker build -f examples/sync-server/Dockerfile .
FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable && corepack prepare pnpm@10.28.2 --activate
WORKDIR /repo

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY packages/sync/package.json packages/sync/
COPY packages/sync-server/package.json packages/sync-server/
COPY packages/sync-redis/package.json packages/sync-redis/
# Manifest only: the sync packages name vtt as a dev dependency, which deploy must resolve.
COPY packages/vtt/package.json packages/vtt/
COPY examples/sync-server/package.json examples/sync-server/
RUN pnpm install --frozen-lockfile --filter fieldnotes-sync-server-example...

COPY packages/core packages/core
COPY packages/sync packages/sync
COPY packages/sync-server packages/sync-server
COPY packages/sync-redis packages/sync-redis
COPY examples/sync-server examples/sync-server
RUN pnpm --filter @fieldnotes/core build \
 && pnpm --filter @fieldnotes/sync build \
 && pnpm --filter @fieldnotes/sync-server build \
 && pnpm --filter @fieldnotes/sync-redis build \
 && pnpm --filter fieldnotes-sync-server-example build
# --legacy: pnpm 10 deploy otherwise requires inject-workspace-packages for the whole workspace.
RUN pnpm deploy --filter fieldnotes-sync-server-example --prod --legacy /out

FROM node:24-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ENV NODE_ENV=production
WORKDIR /app
# Root-owned files: the node user can run the app but not rewrite it.
COPY --from=build /out ./
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + (process.env.HEALTH_PATH || '/healthz')).then((r) => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))"
CMD ["node", "dist/server.js"]
