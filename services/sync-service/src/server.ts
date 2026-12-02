import { buildApp } from './app';
import { makeApplyMutation } from './apply';
import { InMemoryMutationStore } from './store';

const port = Number(process.env.PORT ?? 8080);
const originSecret = process.env.ORIGIN_SHARED_SECRET;

if (!originSecret) {
  // The business logic calls other services with this secret: without it there is nothing useful to do.
  console.error(
    'ORIGIN_SHARED_SECRET is required (set the same value on every service and on the edge gateway)',
  );
  process.exit(1);
}

const applyMutation = makeApplyMutation({
  secret: originSecret,
  ticketUrl: process.env.TICKET_SERVICE_URL ?? 'http://127.0.0.1:8082',
  gatewayUrl: process.env.GATEWAY_INTERNAL_URL ?? 'http://127.0.0.1:8787',
  leaderboardUrl: process.env.LEADERBOARD_URL ?? 'http://127.0.0.1:8084',
});

const app = buildApp({ store: new InMemoryMutationStore(), originSecret, applyMutation });

// Kubernetes sends SIGTERM before killing a pod: finish in-flight requests, then exit.
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    app.log.info({ signal }, 'shutting down');
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

app.listen({ port, host: '0.0.0.0' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
