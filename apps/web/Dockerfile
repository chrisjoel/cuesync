FROM node:22-alpine

WORKDIR /repo
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter @cuesync/web...

ENV HOST=0.0.0.0
EXPOSE 5173
CMD ["pnpm", "--filter", "@cuesync/web", "dev", "--host", "0.0.0.0"]
