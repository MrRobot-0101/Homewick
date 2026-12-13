/**
 * Licence verification, matching the licensing service's own `verify()` (homewick-licensing src/license.ts)
 * rule for rule:
 *
 *   A licence is a compact JWS. Protected header exactly { alg: "EdDSA", typ: "homewick-license+jwt", kid }.
 *   The key comes from Homewick's trusted list by kid; an unknown kid, or anything but an Ed25519 public key, fails.
 *   Claims, exactly (no others): iss "https://licence.homewick.app", aud "homewick-self-hosted", sub (UUID),
 *   iat, jti (UUID), schema 1, entitlement "all_self_hosted", and edition:
 *     plus  — permanent, no exp, no installation binding;
 *     trial — exp = iat + 30 days exactly, and installation_id = this installation's ID.
 *   Homewick Cloud (managed hosting) licences differ: aud "homewick-cloud", entitlement "cloud_subscription",
 *   edition "cloud", installation_id (this household's ID), subscription_id (the licensing service's subscription reference, e.g. Stripe's sub_…) and exp, at most 400 days
 *   after iat. The licensing service issues a new one each billing period; one stays valid for a grace period
 *   (CLOUD_GRACE_SECONDS) after exp, so a short licensing or renewal outage changes nothing.
 *   iat may not be in the future (a few minutes' clock difference is allowed here); a trial past exp has ended.
 *
 * Errors are `LicenceError` with a short code the UI can explain. Nothing here touches the network.
 */
import { createPublicKey, verify as verifySignature, type KeyObject } from 'node:crypto';
import { z } from 'zod';
import type { LicenceProblem } from '@homewick/shared';
import type { TrustedKey } from './keys.js';

export const ISSUER = 'https://licence.homewick.app';
export const AUDIENCE = 'homewick-self-hosted';
export const CLOUD_AUDIENCE = 'homewick-cloud';
export const TYP = 'homewick-license+jwt';
export const TRIAL_SECONDS = 2_592_000;
/** A Cloud licence's longest term (an annual subscription with room to spare). */
export const CLOUD_MAX_TERM_SECONDS = 400 * 86_400;
/** How long a Cloud licence keeps working after its exp, so a late renewal or licensing outage changes nothing. */
export const CLOUD_GRACE_SECONDS = 7 * 86_400;
/** How far ahead of this server's clock a licence's issue time may be (clocks differ a little). */
export const IAT_LEEWAY_SECONDS = 600;
/** The largest licence text accepted (a real one is about 500 bytes). */
export const MAX_TOKEN_LENGTH = 4096;

export class LicenceError extends Error {
  constructor(
    public problem: LicenceProblem | 'malformed',
    message: string,
  ) {
    super(message);
  }
}

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const int = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const base = { iss: z.literal(ISSUER), sub: uuid, iat: int, jti: uuid, schema: z.literal(1) };
const common = { ...base, aud: z.literal(AUDIENCE), entitlement: z.literal('all_self_hosted') };
const claimsSchema = z.discriminatedUnion('edition', [
  z.strictObject({ ...common, edition: z.literal('plus') }),
  z.strictObject({ ...common, edition: z.literal('trial'), exp: int, installation_id: uuid }),
  z.strictObject({
    ...base,
    aud: z.literal(CLOUD_AUDIENCE),
    entitlement: z.literal('cloud_subscription'),
    edition: z.literal('cloud'),
    exp: int,
    installation_id: uuid,
    subscription_id: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
  }),
]);
const headerSchema = z.strictObject({ alg: z.literal('EdDSA'), typ: z.literal(TYP), kid: z.string().min(1).max(100) });

export type LicenceClaims = z.infer<typeof claimsSchema>;

export interface VerifiedLicence {
  claims: LicenceClaims;
  kid: string;
  token: string;
}

const B64URL = /^[A-Za-z0-9_-]+$/;
/** Strict base64url: the canonical encoding only, so one licence has exactly one text. */
function decodePart(part: string): Buffer {
  if (!B64URL.test(part)) throw new LicenceError('malformed', 'This is not a Homewick licence.');
  const buf = Buffer.from(part, 'base64url');
  if (buf.toString('base64url') !== part) throw new LicenceError('malformed', 'This is not a Homewick licence.');
  return buf;
}

function parseJson(part: string): unknown {
  try {
    return JSON.parse(decodePart(part).toString('utf8'));
  } catch (err) {
    if (err instanceof LicenceError) throw err;
    throw new LicenceError('malformed', 'This is not a Homewick licence.');
  }
}

const keyCache = new Map<string, KeyObject>();
function publicKeyFor(k: TrustedKey): KeyObject {
  const cacheKey = `${k.kid}:${k.x}`;
  let key = keyCache.get(cacheKey);
  if (!key) {
    key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' });
    if (key.asymmetricKeyType !== 'ed25519' || key.type !== 'public') throw new LicenceError('untrusted_key', 'This licence was not signed by a key Homewick trusts.');
    keyCache.set(cacheKey, key);
  }
  return key;
}

/** Tidy pasted text: surrounding spaces and line breaks (email clients wrap long lines) are not part of it. */
export function normaliseToken(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * Verify a licence's signature and claims. `installationId`: this server's ID (trials are bound to it).
 * `now`: seconds. Throws `LicenceError`; an ended trial throws problem 'expired' (use `inspect` to read one).
 */
export function verifyLicence(token: string, keys: ReadonlyMap<string, TrustedKey>, installationId: string, now: number): VerifiedLicence {
  const v = inspectLicence(token, keys, installationId, now);
  if (v.problem) throw new LicenceError(v.problem, problemMessage(v.problem));
  return v.licence;
}

/** Like `verifyLicence`, but an otherwise genuine licence that has ended (or belongs elsewhere) is returned with its problem. */
export function inspectLicence(
  token: string,
  keys: ReadonlyMap<string, TrustedKey>,
  installationId: string,
  now: number,
): { licence: VerifiedLicence; problem: 'expired' | 'wrong_installation' | null } {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_LENGTH) throw new LicenceError('malformed', 'This is not a Homewick licence.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new LicenceError('malformed', 'This is not a Homewick licence.');
  const [h, p, s] = parts as [string, string, string];

  const header = headerSchema.safeParse(parseJson(h));
  if (!header.success) {
    const raw = parseJson(h) as { alg?: unknown } | null;
    if (raw && typeof raw === 'object' && raw.alg !== 'EdDSA') throw new LicenceError('unsupported', 'This licence uses a signing method Homewick does not accept.');
    throw new LicenceError('unsupported', 'This licence is in a format this version of Homewick does not support.');
  }
  const trusted = keys.get(header.data.kid);
  if (!trusted) throw new LicenceError('untrusted_key', 'This licence was not signed by a key Homewick trusts.');

  const signature = decodePart(s);
  if (signature.length !== 64) throw new LicenceError('invalid', 'This licence’s signature is not valid.');
  const ok = verifySignature(null, Buffer.from(`${h}.${p}`, 'ascii'), publicKeyFor(trusted), signature);
  if (!ok) throw new LicenceError('invalid', 'This licence’s signature is not valid. It may have been changed.');

  const claims = claimsSchema.safeParse(parseJson(p));
  if (!claims.success) throw new LicenceError('unsupported', 'This licence is for a different product or edition, or a newer format.');
  const c = claims.data;
  if (c.iat > now + IAT_LEEWAY_SECONDS) throw new LicenceError('invalid', 'This licence’s issue date is in the future. Check this server’s clock.');
  const licence: VerifiedLicence = { claims: c, kid: header.data.kid, token };
  if (c.edition === 'trial') {
    if (c.exp !== c.iat + TRIAL_SECONDS) throw new LicenceError('invalid', 'This trial licence is not valid.');
    if (c.installation_id.toLowerCase() !== installationId.toLowerCase()) return { licence, problem: 'wrong_installation' };
    if (now >= c.exp) return { licence, problem: 'expired' };
  }
  if (c.edition === 'cloud') {
    if (c.exp <= c.iat || c.exp - c.iat > CLOUD_MAX_TERM_SECONDS) throw new LicenceError('invalid', 'This Homewick Cloud licence is not valid.');
    if (c.installation_id.toLowerCase() !== installationId.toLowerCase()) return { licence, problem: 'wrong_installation' };
    if (now >= c.exp + CLOUD_GRACE_SECONDS) return { licence, problem: 'expired' };
  }
  return { licence, problem: null };
}

export function problemMessage(problem: LicenceProblem | 'malformed'): string {
  switch (problem) {
    case 'expired':
      return 'This licence has ended.';
    case 'wrong_installation':
      return 'This licence was issued for a different Homewick installation.';
    case 'untrusted_key':
      return 'This licence was not signed by a key Homewick trusts.';
    case 'unsupported':
      return 'This licence is in a format this version of Homewick does not support.';
    case 'invalid':
      return 'This licence is not valid.';
    default:
      return 'This is not a Homewick licence.';
  }
}
