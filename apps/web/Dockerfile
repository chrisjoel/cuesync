FROM node:22-alpine

WORKDIR /repo
RUN corepack enable
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node apps/web/package.json ./apps/web/package.json
COPY --chown=node:node packages/client-kit/package.json ./packages/client-kit/package.json
COPY --chown=node:node packages/contracts/package.json ./packages/contracts/package.json
COPY --chown=node:node packages/offline-sync/package.json ./packages/offline-sync/package.json
RUN chown node:node /repo
USER node
RUN pnpm install --frozen-lockfile --filter @cuesync/web...

COPY --chown=node:node apps/web/index.html ./apps/web/index.html
COPY --chown=node:node apps/web/src ./apps/web/src
COPY --chown=node:node apps/web/public ./apps/web/public
COPY --chown=node:node apps/web/vite.config.ts ./apps/web/vite.config.ts
COPY --chown=node:node apps/web/tsconfig.json ./apps/web/tsconfig.json
COPY --chown=node:node apps/edge-gateway/src/fecabi.ts ./apps/edge-gateway/src/fecabi.ts
COPY --chown=node:node packages/client-kit/src ./packages/client-kit/src
COPY --chown=node:node packages/contracts/src ./packages/contracts/src
COPY --chown=node:node packages/offline-sync/src ./packages/offline-sync/src

ENV HOST=0.0.0.0
EXPOSE 5173
CMD ["pnpm", "--filter", "@cuesync/web", "dev", "--host", "0.0.0.0"]
