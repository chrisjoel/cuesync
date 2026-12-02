# Build context = repository root:  docker build -f services/sync-service/Dockerfile .
# Multi-stage: the final image has NO compiler, NO pnpm, NO source - only one bundled JS file.

# ---- build stage ----
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages ./packages
COPY services/sync-service ./services/sync-service
RUN pnpm install --frozen-lockfile --filter "@cuesync/sync-service..."
RUN pnpm --filter @cuesync/sync-service build

# ---- runtime stage ----
FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/sync-service/dist/server.js ./server.js
USER node
EXPOSE 8080
CMD ["node", "server.js"]
