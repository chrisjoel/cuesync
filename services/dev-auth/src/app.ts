import Fastify, { type FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { z } from 'zod';
import { DEMO_TENANT } from '@cuesync/contracts';
import type { SigningKey } from './keys';
import { DUMMY, UserStore, verifyPassword, type UserRecord } from './users';

export interface AuthOptions {
  store: UserStore;
  key: SigningKey;
  issuer: string;
  audience: string;
  tokenTtlSeconds?: number;
  logger?: boolean;
}

const Register = z.object({
  username: z.string().regex(/^[a-zA-Z0-9_.-]{3,24}$/, '3-24 letters, digits, _ . -'),
  password: z.string().min(8).max(128),
  displayName: z.string().trim().min(1).max(40).optional(),
});
const Login = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(128) });

/** 5 failed logins per username+IP per 5 minutes. In-memory: fine for dev; real IdPs do this for you. */
const MAX_FAILS = 5;
const WINDOW_MS = 5 * 60_000;

export function buildApp(opts: AuthOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? true, bodyLimit: 8 * 1024 });
  const ttl = opts.tokenTtlSeconds ?? 8 * 3600;
  const fails = new Map<string, { n: number; first: number }>();

  async function issue(user: UserRecord) {
    const expiresAt = Math.floor(Date.now() / 1000) + ttl;
    const token = await new SignJWT({ tenant_id: DEMO_TENANT, roles: user.roles, name: user.displayName })
      .setProtectedHeader({ alg: 'EdDSA', kid: opts.key.kid })
      .setSubject(user.id)
      .setIssuer(opts.issuer)
      .setAudience(opts.audience)
      .setIssuedAt()
      .setExpirationTime(expiresAt)
      .sign(opts.key.privateKey);
    return {
      token,
      expiresAt: expiresAt * 1000,
      user: {
        id: user.id,
        username: user.username,
        displayName: user.displayName,
        roles: user.roles,
        tenantId: DEMO_TENANT,
      },
    };
  }

  app.get('/healthz', async () => ({ status: 'ok' }));
  app.get('/.well-known/jwks.json', async () => ({ keys: [opts.key.publicJwk] }));

  app.post('/register', async (req, reply) => {
    const body = Register.safeParse(req.body);
    if (!body.success)
      return reply
        .code(400)
        .send({ error: 'invalid_input', details: body.error.issues.map((i) => i.message) });
    // Self-registration ALWAYS creates a plain player. Staff accounts are seeded by the operator, never self-service.
    const user = await opts.store.create({
      username: body.data.username,
      displayName: body.data.displayName ?? body.data.username,
      password: body.data.password,
      roles: ['player'],
    });
    if (!user) return reply.code(409).send({ error: 'username_taken' });
    return reply.code(201).send(await issue(user));
  });

  app.post('/login', async (req, reply) => {
    const body = Login.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_input' });
    const failKey = `${body.data.username.toLowerCase()}|${req.ip}`;
    const f = fails.get(failKey);
    if (f && Date.now() - f.first < WINDOW_MS && f.n >= MAX_FAILS)
      return reply.code(429).send({ error: 'too_many_attempts' });

    const user = opts.store.find(body.data.username);
    // Always run one password check (against a dummy when the user is unknown) so timing does not reveal which usernames exist.
    const ok = await verifyPassword(body.data.password, user ?? DUMMY);
    if (!user || !ok) {
      const fresh = !f || Date.now() - f.first >= WINDOW_MS;
      fails.set(failKey, { n: fresh ? 1 : f.n + 1, first: fresh ? Date.now() : f.first });
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    fails.delete(failKey);
    return issue(user);
  });

  return app;
}
