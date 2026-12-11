/**
 * Licences for tests, shaped exactly as the licensing service signs them (EdDSA compact JWS,
 * typ homewick-license+jwt, the same claims), but signed by a key made fresh for each test process.
 * That key reaches an app only through the `licenceTestKeys` config override, never from the environment,
 * so nothing here can unlock a real installation.
 */
import crypto, { randomUUID } from 'node:crypto';

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
export const TEST_KID = 'test-licensing-1';
export const TEST_KEYS = [{ kid: TEST_KID, x: (publicKey.export({ format: 'jwk' }) as { x: string }).x }];

/** A second key the app does not trust. */
const other = crypto.generateKeyPairSync('ed25519');

const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

export interface SignOptions {
  header?: Record<string, unknown>;
  /** Sign with a key the app does not trust. */
  untrusted?: boolean;
}

/** Sign any header and claims (for malformed-licence tests). */
export function signRaw(header: Record<string, unknown>, claims: Record<string, unknown>, opts: { untrusted?: boolean } = {}): string {
  const input = `${b64(header)}.${b64(claims)}`;
  const sig = crypto.sign(null, Buffer.from(input), opts.untrusted ? other.privateKey : privateKey);
  return `${input}.${sig.toString('base64url')}`;
}

export function plusClaims(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: 'https://licence.homewick.app',
    aud: 'homewick-self-hosted',
    sub: randomUUID(),
    iat: Math.floor(Date.now() / 1000) - 60,
    jti: randomUUID(),
    schema: 1,
    entitlement: 'all_self_hosted',
    edition: 'plus',
    ...over,
  };
}

export function trialClaims(installationId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const iat = (over.iat as number | undefined) ?? Math.floor(Date.now() / 1000) - 60;
  return plusClaims({ edition: 'trial', iat, exp: iat + 30 * 86_400, installation_id: installationId, ...over });
}

export function signLicence(claims: Record<string, unknown>, opts: SignOptions = {}): string {
  return signRaw({ alg: 'EdDSA', typ: 'homewick-license+jwt', kid: TEST_KID, ...opts.header }, claims, opts);
}

export const plusLicence = (over: Record<string, unknown> = {}) => signLicence(plusClaims(over));
export const trialLicence = (installationId: string, over: Record<string, unknown> = {}) => signLicence(trialClaims(installationId, over));

/** A Homewick Cloud licence's claims: bound to the household, one billing period long (30 days unless given). */
export function cloudClaims(installationId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const iat = (over.iat as number | undefined) ?? Math.floor(Date.now() / 1000) - 60;
  return {
    iss: 'https://licence.homewick.app',
    aud: 'homewick-cloud',
    sub: randomUUID(),
    iat,
    jti: randomUUID(),
    schema: 1,
    entitlement: 'cloud_subscription',
    edition: 'cloud',
    exp: iat + 30 * 86_400,
    installation_id: installationId,
    subscription_id: randomUUID(),
    ...over,
  };
}

export const cloudLicence = (installationId: string, over: Record<string, unknown> = {}) => signLicence(cloudClaims(installationId, over));
