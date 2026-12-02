import { route, type Env } from './router';

export { QueueRoom } from './queue-room';
export type { Env };

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return route(req, env);
  },
} satisfies ExportedHandler<Env>;
