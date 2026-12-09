/**
 * The public keys Homewick trusts to sign licences. Only public verification keys belong here: the signing
 * keys stay on the licensing service. A licence names its key by `kid`; it can never bring a key of its own.
 *
 * Production and staging are kept apart, and staging is development only:
 *   - Production keys are built in (PRODUCTION_KEYS). A normal installation trusts these and nothing else.
 *   - Staging keys live in server/private/licensing/staging-keys.json, which is excluded from the Docker
 *     image and the public export. Staging trust needs HOMEWICK_LICENCE_TRUST=staging AND that file AND
 *     NODE_ENV other than "production"; otherwise the server trusts production keys only (and logs why).
 *   - The key ID's prefix must match (prod-… / stage-…), as the licensing service enforces when it signs.
 *
 * Rotating a key: add the new key here and keep the old one, so licences it signed keep working. Remove a key
 * only if it was compromised (and say so in the release notes).
 */
import fs from 'node:fs';
import path from 'node:path';

export interface TrustedKey {
  kid: string;
  /** Ed25519 public key, base64url (the JWK `x`). */
  x: string;
}

export type LicenceTrust = 'production' | 'staging';

/**
 * Production signing keys: public Ed25519 verification keys only (JWK kty OKP, crv Ed25519, alg EdDSA). The
 * matching signing keys never leave the licensing service.
 */
export const PRODUCTION_KEYS: readonly TrustedKey[] = [
  // The licensing service's first production key (created December 2026).
  { kid: 'prod-homewick-1', x: 'b75uh7tgB_olZO_WWKrKQZKSO1BkywXm_pXgBTE16D8' },
];

/** Where private development and CI keep the staging verification keys. */
export const STAGING_KEYS_FILE = path.resolve(import.meta.dirname, '../../../private/licensing/staging-keys.json');

const KEY_X = /^[A-Za-z0-9_-]{43}$/;

/** The staging keys from the private file, or none (file absent, unreadable or malformed). */
export function loadStagingKeys(file: string = STAGING_KEYS_FILE): TrustedKey[] {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { keys?: unknown };
    if (!Array.isArray(parsed.keys)) return [];
    return parsed.keys.filter(
      (k): k is TrustedKey =>
        !!k && typeof k === 'object' && typeof (k as TrustedKey).kid === 'string' && (k as TrustedKey).kid.startsWith('stage-') && KEY_X.test(String((k as TrustedKey).x)),
    );
  } catch {
    return [];
  }
}

/**
 * The trust this server actually uses. Staging is honoured only outside production and only where the
 * private staging keys exist; `refused` says why a staging request was turned down.
 */
export function resolveTrust(
  requested: LicenceTrust,
  nodeEnv: string | undefined = process.env.NODE_ENV,
  stagingKeys: readonly TrustedKey[] = requested === 'staging' ? loadStagingKeys() : [],
): { trust: LicenceTrust; keys: readonly TrustedKey[]; refused?: string } {
  if (requested !== 'staging') return { trust: 'production', keys: PRODUCTION_KEYS };
  if (nodeEnv === 'production') return { trust: 'production', keys: PRODUCTION_KEYS, refused: 'staging licence trust is never used when NODE_ENV=production' };
  if (stagingKeys.length === 0) return { trust: 'production', keys: PRODUCTION_KEYS, refused: 'staging licence trust needs server/private/licensing/staging-keys.json (private development and CI only)' };
  return { trust: 'staging', keys: stagingKeys };
}

export function trustedKeys(keys: readonly TrustedKey[], trust: LicenceTrust, testKeys?: readonly TrustedKey[]): ReadonlyMap<string, TrustedKey> {
  if (testKeys) return new Map(testKeys.map((k) => [k.kid, k]));
  const prefix = trust === 'production' ? 'prod-' : 'stage-';
  return new Map(keys.filter((k) => k.kid.startsWith(prefix)).map((k) => [k.kid, k]));
}
