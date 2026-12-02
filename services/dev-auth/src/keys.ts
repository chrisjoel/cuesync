import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { exportJWK, generateKeyPair, importJWK, type JWK, type CryptoKey } from 'jose';

export interface SigningKey {
  kid: string;
  privateKey: CryptoKey;
  publicJwk: JWK;
}

/**
 * EdDSA (Ed25519) key pair. Persisted to disk in dev so tokens survive a restart of this service
 * (otherwise every restart would log everybody out).
 */
export async function loadOrCreateKey(file?: string): Promise<SigningKey> {
  if (file) {
    try {
      const saved = JSON.parse(await readFile(file, 'utf8')) as {
        kid: string;
        privateJwk: JWK;
        publicJwk: JWK;
      };
      return {
        kid: saved.kid,
        privateKey: (await importJWK(saved.privateJwk, 'EdDSA')) as CryptoKey,
        publicJwk: saved.publicJwk,
      };
    } catch {
      /* generate below */
    }
  }
  const { publicKey, privateKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
  const kid = `dev-${Date.now()}`;
  const publicJwk = { ...(await exportJWK(publicKey)), alg: 'EdDSA', use: 'sig', kid };
  if (file) {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(
      file,
      JSON.stringify({ kid, privateJwk: await exportJWK(privateKey), publicJwk }, null, 2),
      {
        mode: 0o600,
      },
    );
  }
  return { kid, privateKey, publicJwk };
}
