import { createRemoteJWKSet, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import type { Role } from '@cuesync/contracts';

export interface AuthEnv {
  JWKS_URL: string;
  JWT_ISSUER: string;
  JWT_AUDIENCE: string;
}

export interface Claims extends JWTPayload {
  tenant_id: string;
  roles: Role[];
  /** display name (optional) */
  name?: string;
}

/** Constant-time string comparison (Workers have no node:crypto by default). Only the length can leak. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

let cachedJwks: JWTVerifyGetKey | undefined;

/** Pull the bearer token from the Authorization header (or ?access_token= for WebSocket handshakes). */
export function extractToken(req: Request): string | null {
  const header = req.headers.get('authorization');
  if (header) {
    const match = /^Bearer (.+)$/i.exec(header);
    return match?.[1] ?? null;
  }
  // Browsers cannot set headers on WebSocket handshakes, so we accept the token in the query string
  // for the /live route only (the caller decides where this is allowed).
  return new URL(req.url).searchParams.get('access_token');
}

/**
 * Verify signature, issuer, audience and expiry. Returns the claims, or null for ANY failure
 * (we never tell the client why - that would help an attacker).
 */
export async function verifyJwt(
  token: string,
  env: AuthEnv,
  keyResolver?: JWTVerifyGetKey, // injectable for tests
): Promise<Claims | null> {
  try {
    cachedJwks ??= createRemoteJWKSet(new URL(env.JWKS_URL), { cooldownDuration: 30_000 });
    const { payload } = await jwtVerify(token, keyResolver ?? cachedJwks, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      algorithms: ['RS256', 'EdDSA'], // an explicit allow-list blocks the classic "alg: none" attack
      clockTolerance: 5,
    });
    if (typeof payload.tenant_id !== 'string' || !Array.isArray(payload.roles)) return null;
    return payload as Claims;
  } catch {
    return null;
  }
}

export const STAFF_ROLES: Role[] = ['venue_admin', 'organizer', 'platform_admin'];

export function isStaff(claims: Claims): boolean {
  return claims.roles.some((r) => STAFF_ROLES.includes(r));
}

export interface AccessEnv {
  /** Team name in https://<team>.cloudflareaccess.com */
  ACCESS_TEAM_DOMAIN?: string;
  /** Access application audience (AUD) tag */
  ACCESS_AUD?: string;
}

const accessJwks = new Map<string, JWTVerifyGetKey>();

/**
 * Verify a Cloudflare Access assertion. Fail closed: missing config, a bad signature,
 * the wrong issuer/audience, or an empty subject all return false.
 * A client-supplied header is not trusted just because it is present.
 */
export async function verifyAccessJwt(
  token: string,
  env: AccessEnv,
  keyResolver?: JWTVerifyGetKey,
): Promise<boolean> {
  const team = env.ACCESS_TEAM_DOMAIN?.trim() ?? '';
  const aud = env.ACCESS_AUD?.trim() ?? '';
  if (!token || !team || !aud || !/^[\w-]+$/.test(team)) return false;
  try {
    let keys = keyResolver;
    if (!keys) {
      keys = accessJwks.get(team);
      if (!keys) {
        keys = createRemoteJWKSet(new URL(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`), {
          cooldownDuration: 30_000,
        });
        accessJwks.set(team, keys);
      }
    }
    const { payload } = await jwtVerify(token, keys, {
      issuer: `https://${team}.cloudflareaccess.com`,
      audience: aud,
      algorithms: ['RS256'],
      clockTolerance: 5,
    });
    return typeof payload.sub === 'string' && payload.sub.length > 0;
  } catch {
    return false;
  }
}
