FROM node:22-alpine

WORKDIR /repo
RUN corepack enable
COPY --chown=node:node package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY --chown=node:node services/comptoir/package.json ./services/comptoir/package.json
RUN chown node:node /repo
USER node
RUN pnpm install --frozen-lockfile --filter @cuesync/comptoir...

COPY --chown=node:node services/comptoir/src ./services/comptoir/src
COPY --chown=node:node infra/db/migrations ./infra/db/migrations

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
EXPOSE 8080
CMD ["node_modules/.bin/tsx", "services/comptoir/src/server.ts"]
