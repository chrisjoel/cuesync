FROM node:22-alpine

WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter @cuesync/comptoir...

ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
EXPOSE 8080
USER node
CMD ["node_modules/.bin/tsx", "services/comptoir/src/server.ts"]
