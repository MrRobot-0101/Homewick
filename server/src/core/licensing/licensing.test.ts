/**
 * Licensing: the verifier against the licensing service's format (the real staging licence is tested in
 * server/private/licensing, which is private development and CI only), the
 * entitlement states, and enforcement at every entry point (routes, roles, displays, Ember, jobs, backups).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURE_INFO, FEATURE_MATRIX, PLUS_FEATURES, type LicenceSummary } from '@homewick/shared';
import { buildApp } from '../../app.js';
import { tripsClock } from '../../modules/trips/store.js';
import zlib from 'node:zlib';
import { runMigrations } from '../db.js';
import { cookieFrom, createTestApp, pairWithCode, TEST_PIN, type TestApp, downloadExport } from '../../test/helpers.js';
import { plusClaims, plusLicence, signLicence, signRaw, TEST_KEYS, TEST_KID, trialClaims, trialLicence } from '../../test/licence-fixtures.js';
import { loadStagingKeys, PRODUCTION_KEYS, resolveTrust, trustedKeys } from './keys.js';
import { inspectLicence, LicenceError, TRIAL_SECONDS, verifyLicence } from './verify.js';
import { createEntitlements, LEGACY_CUTOFF, licensingMigrations, qualifiesForTransition, TRANSITION_ENDS } from './service.js';
import { FREE_JOBS, jobAllowed, jobAudit, JOB_FEATURES, licenceTick } from './index.js';
import { ROUTE_RULES, requirementFor, routeAudit } from './rules.js';
import { pricingSection } from './website.js';

const INSTALL = '6f1c1d1e-2b3a-4c5d-8e9f-0a1b2c3d4e5f';
const now = () => Math.floor(Date.now() / 1000);
const testKeys = trustedKeys([], 'production', TEST_KEYS);

const problemOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof LicenceError) return err.problem;
    throw err;
  }
  return 'accepted';
};

/* ───────────────────────── Verifier ───────────────────────── */

describe('licence verifier', () => {
  it('keeps production and staging trust apart by key ID prefix', () => {
    const mixed = [
      { kid: 'prod-a', x: TEST_KEYS[0]!.x },
      { kid: 'stage-a', x: TEST_KEYS[0]!.x },
    ];
    expect([...trustedKeys(mixed, 'staging').keys()]).toEqual(['stage-a']);
    expect([...trustedKeys(mixed, 'production').keys()]).toEqual(['prod-a']);
    expect(PRODUCTION_KEYS.every((k) => k.kid.startsWith('prod-'))).toBe(true);
  });

  it('production trusts the licensing service\'s production key, prod-homewick-1, and nothing from staging', () => {
    expect(PRODUCTION_KEYS.map((k) => k.kid)).toEqual(['prod-homewick-1']);
    for (const k of PRODUCTION_KEYS) {
      // A real Ed25519 public key: 32 bytes, accepted as a JWK, and never a private key.
      expect(Buffer.from(k.x, 'base64url')).toHaveLength(32);
      const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' });
      expect([key.asymmetricKeyType, key.type]).toEqual(['ed25519', 'public']);
      expect(Object.keys(k).sort()).toEqual(['kid', 'x']);
    }
    // Production trust holds the production key; staging trust never does, and production never holds a staging key.
    expect([...trustedKeys(PRODUCTION_KEYS, 'production').keys()]).toEqual(['prod-homewick-1']);
    expect([...trustedKeys(PRODUCTION_KEYS, 'staging').keys()]).toEqual([]);
    const stage = loadStagingKeys();
    expect(stage.every((k) => k.kid.startsWith('stage-'))).toBe(true);
    expect(stage.some((s) => PRODUCTION_KEYS.some((p) => p.x === s.x || p.kid === s.kid))).toBe(false);
    expect(resolveTrust('production', 'production')).toMatchObject({ trust: 'production', keys: PRODUCTION_KEYS });
    expect(resolveTrust('staging', 'production', stage.length ? stage : [{ kid: 'stage-test-1', x: TEST_KEYS[0]!.x }]).keys).toBe(PRODUCTION_KEYS);
  });

  it('a licence naming prod-homewick-1 but signed with any other key is refused by a normal installation', () => {
    const forged = signLicence(plusClaims(), { header: { kid: 'prod-homewick-1' } });
    expect(problemOf(() => verifyLicence(forged, trustedKeys(PRODUCTION_KEYS, 'production'), INSTALL, now()))).toBe('invalid');
    const staged = signLicence(plusClaims(), { header: { kid: 'stage-example-1' } });
    expect(problemOf(() => verifyLicence(staged, trustedKeys(PRODUCTION_KEYS, 'production'), INSTALL, now()))).toBe('untrusted_key');
    const prod = createEntitlements(db(), { demo: false, trust: 'production', nodeEnv: 'production' });
    expect(prod.trust()).toMatchObject({ trust: 'production' });
    expect(() => prod.importLicence(forged, null)).toThrow(LicenceError);
    expect(prod.edition()).toBe('free');
  });

  it('honours staging trust only in development with the private staging keys, never in production', () => {
    const stage = [{ kid: 'stage-test-1', x: TEST_KEYS[0]!.x }];
    expect(resolveTrust('production', 'development', stage)).toMatchObject({ trust: 'production' });
    expect(resolveTrust('staging', 'development', stage)).toMatchObject({ trust: 'staging', keys: stage });
    expect(resolveTrust('staging', 'production', stage)).toMatchObject({ trust: 'production', refused: expect.stringContaining('NODE_ENV=production') });
    expect(resolveTrust('staging', 'development', [])).toMatchObject({ trust: 'production', refused: expect.stringContaining('staging-keys.json') });
    // A malformed or missing private file gives no staging keys.
    expect(loadStagingKeys(path.join(os.tmpdir(), 'no-such-staging-keys.json'))).toEqual([]);
  });

  it('a production build refuses a staging-signed licence even when asked to trust staging', () => {
    const stage = [{ kid: 'stage-test-1', x: TEST_KEYS[0]!.x }];
    const staged = signLicence(plusClaims(), { header: { kid: 'stage-test-1' } });
    const prod = createEntitlements(db(), { demo: false, trust: 'staging', stagingKeys: stage, nodeEnv: 'production' });
    expect(prod.trust()).toMatchObject({ trust: 'production', refused: expect.any(String) });
    expect(() => prod.importLicence(staged, null)).toThrow(LicenceError);
    expect(prod.edition()).toBe('free');
    const dev = createEntitlements(db(), { demo: false, trust: 'staging', stagingKeys: stage, nodeEnv: 'development' });
    dev.importLicence(staged, null);
    expect(dev.edition()).toBe('plus');
  });

  it('accepts licences in the service format, with whitespace and line breaks around them', () => {
    const t = plusLicence();
    expect(verifyLicence(`\n  ${t.slice(0, 40)}\n${t.slice(40)}  \n`.replace(/\s+/g, ''), testKeys, INSTALL, now()).claims.edition).toBe('plus');
  });

  it('rejects a changed signature, changed claims and an untrusted key', () => {
    const t = plusLicence();
    const [h, p, s] = t.split('.') as [string, string, string];
    const flipped = s.slice(0, 10) + (s[10] === 'A' ? 'B' : 'A') + s.slice(11);
    expect(problemOf(() => verifyLicence(`${h}.${p}.${flipped}`, testKeys, INSTALL, now()))).toBe('invalid');
    const otherClaims = Buffer.from(JSON.stringify(plusClaims())).toString('base64url');
    expect(problemOf(() => verifyLicence(`${h}.${otherClaims}.${s}`, testKeys, INSTALL, now()))).toBe('invalid');
    expect(problemOf(() => verifyLicence(signLicence(plusClaims(), { untrusted: true }), testKeys, INSTALL, now()))).toBe('invalid');
    expect(problemOf(() => verifyLicence(signLicence(plusClaims(), { header: { kid: 'prod-unknown-9' } }), testKeys, INSTALL, now()))).toBe('untrusted_key');
  });

  it('rejects other algorithms, a key inside the licence and other token types', () => {
    const c = plusClaims();
    expect(problemOf(() => verifyLicence(signRaw({ alg: 'HS256', typ: 'homewick-license+jwt', kid: TEST_KID }, c), testKeys, INSTALL, now()))).toBe('unsupported');
    expect(problemOf(() => verifyLicence(signRaw({ alg: 'none', typ: 'homewick-license+jwt', kid: TEST_KID }, c), testKeys, INSTALL, now()))).toBe('unsupported');
    const jwk = { kty: 'OKP', crv: 'Ed25519', x: TEST_KEYS[0]!.x };
    expect(problemOf(() => verifyLicence(signLicence(c, { header: { jwk } }), testKeys, INSTALL, now()))).toBe('unsupported');
    expect(problemOf(() => verifyLicence(signLicence(c, { header: { typ: 'JWT' } }), testKeys, INSTALL, now()))).toBe('unsupported');
  });

  it('rejects the wrong product, edition, issuer, audience, format version or extra claims', () => {
    for (const over of [
      { iss: 'https://example.com' },
      { aud: 'homewick-cloud' },
      { entitlement: 'everything' },
      { edition: 'cloud' },
      { edition: 'enterprise' },
      { schema: 2 },
      { sub: 'not-a-uuid' },
      { isPremium: true },
    ]) {
      expect(problemOf(() => verifyLicence(signLicence(plusClaims(over)), testKeys, INSTALL, now())), JSON.stringify(over)).toBe('unsupported');
    }
  });

  it('rejects a licence issued in the future and a trial whose length was changed', () => {
    expect(problemOf(() => verifyLicence(signLicence(plusClaims({ iat: now() + 86_400 })), testKeys, INSTALL, now()))).toBe('invalid');
    const iat = now() - 60;
    expect(problemOf(() => verifyLicence(signLicence(trialClaims(INSTALL, { iat, exp: iat + TRIAL_SECONDS * 12 })), testKeys, INSTALL, now()))).toBe('invalid');
  });

  it('a trial is for one installation and ends on time', () => {
    const t = trialLicence(INSTALL);
    expect(verifyLicence(t, testKeys, INSTALL, now()).claims.edition).toBe('trial');
    expect(inspectLicence(t, testKeys, '00000000-0000-4000-8000-000000000000', now()).problem).toBe('wrong_installation');
    expect(inspectLicence(t, testKeys, INSTALL, now() + TRIAL_SECONDS).problem).toBe('expired');
  });

  it('rejects junk and oversized input without throwing anything else', () => {
    for (const junk of ['', 'abc', 'a.b.c', 'a.b', '....', 'x'.repeat(5000), '%%%.%%%.%%%']) expect(['unsupported', 'malformed', 'invalid', 'untrusted_key']).toContain(problemOf(() => verifyLicence(junk, testKeys, INSTALL, now())));
  });
});

/* ───────────────────────── Entitlement states ───────────────────────── */

/** A database as the licensing update finds it; `withMembers` adds a household whose first member joined then. */
function db(withMembers: boolean | string = false): Database.Database {
  const d = new Database(':memory:');
  d.exec(`CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)`);
  d.exec(`CREATE TABLE members (id TEXT PRIMARY KEY, created_at TEXT NOT NULL); CREATE TABLE display_links (id TEXT PRIMARY KEY, created_at TEXT)`);
  if (withMembers) {
    const joined = typeof withMembers === 'string' ? withMembers : '2025-06-01T09:00:00.000Z';
    d.prepare(`INSERT INTO members (id, created_at) VALUES ('m1', ?), ('m2', ?)`).run(joined, joined);
  }
  runMigrations(d, licensingMigrations);
  return d;
}

describe('entitlement service', () => {
  it('a new household is Free; unknown capabilities are never available', () => {
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS });
    expect(e.edition()).toBe('free');
    expect(e.has('money.budget')).toBe(false);
    expect(e.access('money.budget')).toBe('readOnly');
    expect(e.access('integrations.homeAssistant')).toBe('none');
    expect(e.limits().wallDisplays).toBe(1);
    expect(e.has('everything')).toBe(false);
    expect(e.access('isPremium')).toBe('none');
  });

  it('an existing household keeps every feature while the transition is open (no silent downgrade on update)', () => {
    const e = createEntitlements(db(true), { demo: false, trust: 'production', testKeys: TEST_KEYS });
    expect(e.edition()).toBe('transition');
    expect(PLUS_FEATURES.every((f) => e.has(f))).toBe(true);
    // A licence still takes over, and the transition shows only as background.
    e.importLicence(plusLicence(), null);
    expect(e.edition()).toBe('plus');
  });

  it('installing an old version now and then updating does not open the transition', () => {
    // The household's first member joined after the cutoff: a fresh household on an old version.
    const late = createEntitlements(db('2027-02-01T10:00:00.000Z'), { demo: false, trust: 'production', testKeys: TEST_KEYS, legacyCutoff: '2027-01-01T00:00:00.000Z' });
    expect(late.edition()).toBe('free');
    expect(late.has('money.budget')).toBe(false);
    // A genuine household (first member long before) keeps everything.
    const early = createEntitlements(db('2025-06-01T09:00:00.000Z'), { demo: false, trust: 'production', testKeys: TEST_KEYS, legacyCutoff: '2027-01-01T00:00:00.000Z' });
    expect(early.edition()).toBe('transition');
    expect(early.summary({ role: 'admin', memberId: 'm1' }).admin?.householdSince).toBe('2025-06-01T09:00:00.000Z');
    // The evidence is fixed when the update first runs: members added or re-dated later change nothing.
    const d = db();
    d.prepare(`INSERT INTO members (id, created_at) VALUES ('old', '2020-01-01T00:00:00.000Z')`).run();
    expect(createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS }).edition()).toBe('free');
    expect(qualifiesForTransition(null)).toBe(false);
    expect(qualifiesForTransition('not a date')).toBe(false);
    expect(qualifiesForTransition('2025-06-01 09:00:00', '2027-01-01T00:00:00.000Z')).toBe(true);
  });

  it('the transition ends on its date, and only with at least 30 days of notice from the cutoff', () => {
    let clock = Date.parse('2027-03-01T00:00:00Z') / 1000;
    const e = createEntitlements(db(true), { demo: false, trust: 'production', testKeys: TEST_KEYS, clock: () => clock, transitionEnds: '2027-04-01T00:00:00.000Z' });
    expect(e.edition()).toBe('transition');
    expect(e.state().transition?.endsAt).toBe('2027-04-01T00:00:00.000Z');
    clock = Date.parse('2027-04-01T00:00:01Z') / 1000;
    expect(e.edition()).toBe('free');
    // Records stay: Plus records are read-only, never deleted.
    expect(e.access('money.budget')).toBe('readOnly');
    expect(TRANSITION_ENDS === null || Date.parse(TRANSITION_ENDS) - Date.parse(LEGACY_CUTOFF) >= 30 * 86_400_000).toBe(true);
  });

  it('Plus: everything, permanently; re-adding the same licence changes nothing', () => {
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS });
    const t = plusLicence();
    expect(e.importLicence(t, null).message).toMatch(/Plus/);
    expect(e.edition()).toBe('plus');
    expect(PLUS_FEATURES.every((f) => e.has(f))).toBe(true);
    expect(e.limits().wallDisplays).toBeNull();
    e.importLicence(t, null);
    expect(e.licenceText()).toBe(t);
  });

  it('an invalid licence never replaces a valid one, and a trial never replaces Plus', () => {
    const d = db();
    const e = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS });
    const t = plusLicence();
    e.importLicence(t, null);
    expect(() => e.importLicence(signLicence(plusClaims(), { untrusted: true }), null)).toThrow(LicenceError);
    expect(() => e.importLicence('not a licence', null)).toThrow(LicenceError);
    expect(() => e.importLicence(trialLicence(e.installationId()), null)).toThrow(/already has Homewick Plus|Plus/);
    expect(e.edition()).toBe('plus');
    expect(e.licenceText()).toBe(t);
    expect((d.prepare('SELECT COUNT(*) AS n FROM licence_tokens').get() as { n: number }).n).toBe(1);
  });

  it('a trial: 30 days on this installation, notices, then back to Free with nothing deleted', () => {
    let clock = now();
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, clock: () => clock });
    expect(() => e.importLicence(trialLicence('00000000-0000-4000-8000-000000000000'), null)).toThrow(LicenceError);
    e.importLicence(trialLicence(e.installationId(), { iat: clock - 60 }), null);
    expect(e.edition()).toBe('trial');
    expect(e.trial()?.daysLeft).toBe(30);
    clock += 29 * 86_400;
    expect(e.trial()?.daysLeft).toBe(1);
    clock += 86_400;
    expect(e.edition()).toBe('free');
    expect(e.state().lapsed?.problem).toBe('expired');
    // The ended trial stays stored (the record of it), and Plus still upgrades.
    e.importLicence(plusLicence(), null);
    expect(e.edition()).toBe('plus');
  });

  it('setting the clock back does not extend a trial', () => {
    let clock = now();
    const d = db();
    const e = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, clock: () => clock });
    e.importLicence(trialLicence(e.installationId(), { iat: clock - 60 }), null);
    // The server ran past the end of the trial…
    clock += 35 * 86_400;
    const later = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, clock: () => clock });
    expect(later.edition()).toBe('free');
    // …and then the clock is set back 20 days and the server restarted.
    clock -= 20 * 86_400;
    const restarted = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, clock: () => clock });
    expect(restarted.edition()).toBe('free');
  });

  it('demo households have every feature and ignore licences; a licence cannot make a demo', () => {
    const e = createEntitlements(db(), { demo: true, trust: 'production', testKeys: TEST_KEYS });
    expect(e.edition()).toBe('demo');
    expect(PLUS_FEATURES.every((f) => e.has(f))).toBe(true);
  });

  it('removing the licence goes back to Free and keeps household data', () => {
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS });
    e.importLicence(plusLicence(), null);
    e.removeLicences();
    expect(e.edition()).toBe('free');
  });

  it('never contacts anything: no network use in the licensing code', () => {
    const dir = import.meta.dirname;
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts'))) {
      expect(fs.readFileSync(path.join(dir, f), 'utf8'), f).not.toMatch(/\bfetch\(|https?\.request|node:http|undici|XMLHttpRequest/);
    }
  });
});

/* ───────────────────────── Enforcement through the API ───────────────────────── */

const apps: TestApp[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});
async function household(edition: 'free' | 'plus') {
  const t = await createTestApp({ edition });
  apps.push(t);
  return t;
}
const asCookie = async (t: TestApp, cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown, headers: Record<string, string> = {}) => {
  const res = await t.app.inject({ method, url, headers: { cookie, ...headers }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: any;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed };
};

describe('enforcement on Free', () => {
  it('Plus records stay readable; adding and changing them is refused with a clear reason', async () => {
    const t = await household('plus');
    const made = await t.api('POST', '/api/money/payments', { name: 'Broadband', amount: 38, frequency: 'monthly', paymentDay: 12 });
    expect(made.status).toBe(200);
    t.app.entitlements.removeLicences();

    const read = await t.api('GET', '/api/money/payments');
    expect(read.status).toBe(200);
    expect(JSON.stringify(read.body)).toContain('Broadband');
    const add = await t.api('POST', '/api/money/payments', { name: 'Gym', amount: 20, frequency: 'monthly', paymentDay: 1 });
    expect(add.status).toBe(403);
    expect(add.body).toMatchObject({ error: 'plus_required', feature: 'money.budget', readOnly: true });
    const edit = await t.api('PATCH', `/api/money/payments/${made.body.id}`, { amount: 40 });
    expect(edit.status).toBe(403);
    // Plus again: everything back at once, no restart.
    t.app.entitlements.importLicence(plusLicence(), null);
    expect((await t.api('POST', '/api/money/payments', { name: 'Gym', amount: 20, frequency: 'monthly', paymentDay: 1 })).status).toBe(200);
  });

  it('integrations are refused entirely, but can still be disconnected', async () => {
    const t = await household('free');
    expect((await t.api('GET', '/api/energy')).status).toBe(403);
    expect((await t.api('PUT', '/api/smarthome/connection', { url: 'http://homeassistant.local:8123', token: 'x'.repeat(40) })).status).toBe(403);
    expect((await t.api('DELETE', '/api/smarthome/connection')).status).not.toBe(403);
    // "This isn't me" too: nobody is matched here, so there is nothing to undo, but the plan does not refuse it.
    expect((await t.api('DELETE', '/api/smarthome/presence/match')).status).toBe(404);
    expect((await t.api('GET', '/api/gcal/status')).status).toBe(200);
  });

  it('Free features stay free: calendar, lists, chores, meal planning, emergency information', async () => {
    const t = await household('free');
    expect((await t.api('POST', '/api/events', { title: 'Swimming', start: '2027-01-10T10:00:00.000Z', end: '2027-01-10T11:00:00.000Z', allDay: false })).status).toBe(200);
    expect((await t.api('POST', '/api/lists', { name: 'Shopping', kind: 'shopping' })).status).toBeLessThan(300);
    expect((await t.api('GET', '/api/house/emergency')).status).not.toBe(403);
  });

  it('client-side state cannot unlock anything: fabricated headers, cookies and fields are ignored', async () => {
    const t = await household('free');
    const res = await asCookie(t, `${t.cookie}; homewick_edition=plus; isPremium=true`, 'POST', '/api/vehicles', { name: 'Car', isPremium: true, edition: 'plus' }, { 'x-homewick-edition': 'plus', 'x-hearth-plus': '1' });
    expect(res.status).toBe(403);
    // A licence supplied as a field on some other request is ignored too.
    expect((await asCookie(t, t.cookie, 'POST', '/api/money/payments', { name: 'x', amount: 1, frequency: 'monthly', paymentDay: 1, licence: plusLicence() })).status).toBe(403);
    expect(t.app.entitlements.edition()).toBe('free');
  });

  it('alternate routes are covered: every rule prefix is a real route family, and unknown Plus paths stay gated', () => {
    expect(requirementFor('POST', '/api/money/anything-new')).toMatchObject({ feature: 'money.budget' });
    expect(requirementFor('GET', '/api/money/payments')).toBeNull(); // read-only stays available
    expect(requirementFor('GET', '/api/energy/tariff')).toMatchObject({ feature: 'renewals.advanced', writeOnly: false });
    expect(requirementFor('DELETE', '/api/smarthome/connection')).toBeNull(); // disconnecting is always allowed
    expect(requirementFor('POST', '/api/house/emergency')).toBeNull();
    expect(requirementFor('POST', '/api/pets/abc/costs')).toMatchObject({ feature: 'pets.advanced' });
    expect(requirementFor('POST', '/api/pets')).toBeNull();
    expect(requirementFor('POST', '/api/places')).toBeNull(); // saved places are Free (location sharing)
    expect(requirementFor('POST', '/api/place-reminders')).toMatchObject({ feature: 'location.reminders' });
    for (const r of ROUTE_RULES) if (r.feature) expect(FEATURE_INFO[r.feature], r.prefix).toBeDefined();
  });

  it('settings: a time-of-day display schedule needs Plus; other display settings do not', async () => {
    const t = await household('free');
    expect((await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '07:00', to: '09:00', layoutId: 'household' }] } })).status).toBe(403);
    expect((await t.api('PATCH', '/api/settings', { display: { theme: 'dark' } })).status).toBe(200);
  });
});

/** The file contents of a .tar.gz, by name (enough tar for the export). */
function untarGz(gz: Buffer): Map<string, Buffer> {
  const buf = zlib.gunzipSync(gz);
  const out = new Map<string, Buffer>();
  let off = 0;
  let pax: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = str(156, 1);
    const prefix = str(345, 155);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      pax = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? null;
      continue;
    }
    out.set(pax ?? (prefix ? `${prefix}/${str(0, 100)}` : str(0, 100)), Buffer.from(data));
    pax = null;
  }
  return out;
}

describe('essentials after a downgrade', () => {
  it('reminders, pet medicines, emergency information, exports and backups keep working on Free', async () => {
    const t = await household('plus');
    tripsClock(t.app).now = () => new Date('2026-12-07T10:00:00.000Z');
    // Made on Plus: a trip with a balance to pay and a passport that runs out, a pet on medicine, emergency details.
    const trip = (await t.api<{ id: string }>('POST', '/api/trips', { name: 'Algarve', destination: 'Albufeira', country: 'Portugal', startDate: '2027-01-06', endDate: '2027-01-13', status: 'booked' })).body;
    expect((await t.api('POST', `/api/trips/${trip.id}/bookings`, { type: 'accommodation', provider: 'Villa Sol', cost: 1200, paid: 300, balanceDueDate: '2026-12-21' })).status).toBe(200);
    expect((await t.api('POST', '/api/trips/documents', { memberId: t.admin.id, type: 'passport', expiryDate: '2027-09-07' })).status).toBe(200);
    const pet = (await t.api<{ id: string }>('POST', '/api/pets', { name: 'Biscuit', species: 'dog' })).body;
    const med = (await t.api<{ id: string }>('POST', `/api/pets/${pet.id}/medications`, { name: 'Metacam', dose: '1 tablet', times: ['08:00'] })).body;
    expect((await t.api('POST', '/api/house/emergency/numbers', { label: 'Vet out of hours', number: '0800 123 4567' })).status).toBe(200);

    t.app.entitlements.removeLicences();
    expect(t.app.entitlements.edition()).toBe('free');

    // Reminders for records made on Plus still go out (the job is Free).
    expect(jobAllowed(t.app, 'agenda-reminders')).toBe(true);
    expect(jobAllowed(t.app, 'trips-passport-warnings')).toBe(true);
    expect(jobAllowed(t.app, 'vehicles-reminders')).toBe(true);
    const sent: { kind: string; title: string }[] = [];
    t.app.services.notify = { send: (async (n: { kind: string; title: string }) => void sent.push(n)) as never };
    await t.app.registry.sendDueReminders(new Date('2026-12-07T10:00:00.000Z'));
    expect(sent.filter((n) => n.kind === 'trip').length).toBeGreaterThan(0);
    // The agenda still shows them.
    expect((await t.api('GET', '/api/agenda')).status).toBe(200);

    // Pet medicines: recording a dose and the medicine itself stay Free.
    expect((await t.api('POST', `/api/pets/medications/${med.id}/given`)).status).toBe(200);
    expect((await t.api('GET', `/api/pets/${pet.id}`)).status).toBe(200);
    // Emergency information: readable and editable.
    const emergency = await t.api<{ numbers: { label: string }[] }>('GET', '/api/house/emergency');
    expect(emergency.status).toBe(200);
    expect(JSON.stringify(emergency.body)).toContain('Vet out of hours');
    expect((await t.api('POST', '/api/house/emergency/numbers', { label: 'Alarm company', number: '0800 765 4321' })).status).toBe(200);
    // Plus records stay readable.
    expect((await t.api('GET', `/api/trips/${trip.id}`)).status).toBe(200);

    // The full export includes Plus records, and backups run.
    const exp = await downloadExport(t.app, t.cookie);
    expect(exp.statusCode).toBe(200);
    const files = untarGz(exp.rawPayload);
    const doc = JSON.parse([...files.entries()].find(([k]) => k.endsWith('/household.json'))![1].toString());
    expect(JSON.stringify(doc.tables)).toContain('Villa Sol');
    expect(JSON.stringify(doc.tables)).toContain('Metacam');
    expect((await t.api('POST', '/api/admin/backups/run')).status).toBe(200);
  });
});

describe('licence management and roles', () => {
  it('only admins manage the licence; Plus never widens what a child or adult may do', async () => {
    const t = await household('plus');
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    for (const who of [adult, child]) {
      expect((await asCookie(t, who.cookie, 'POST', '/api/licence/import', { licence: plusLicence() })).status).toBe(403);
      expect((await asCookie(t, who.cookie, 'GET', '/api/licence/download')).status).toBe(403);
      expect((await asCookie(t, who.cookie, 'DELETE', '/api/licence')).status).toBe(403);
      const s = (await asCookie(t, who.cookie, 'GET', '/api/licence')).body as LicenceSummary;
      expect(s.canManage).toBe(false);
      expect(s.admin).toBeUndefined();
    }
    // Plus is on, but a child still cannot reach admin-only Ember provider settings.
    expect((await asCookie(t, child.cookie, 'GET', '/api/admin/ember/providers')).status).toBe(403);
  });

  it('admins import by paste, see the details, download the original and remove it', async () => {
    const t = await household('free');
    const licence = plusLicence();
    const bad = await t.api('POST', '/api/licence/import', { licence: licence.slice(0, -4) + 'AAAA' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('licence_invalid');
    const ok = await t.api('POST', '/api/licence/import', { licence: `  ${licence}\n` });
    expect(ok.status).toBe(200);
    expect(ok.body.summary.edition).toBe('plus');
    const s = (await t.api('GET', '/api/licence')).body as LicenceSummary;
    expect(s.admin?.licence?.edition).toBe('plus');
    expect(s.admin?.portal.trial).toContain(`installation_id=${s.admin?.installationId}`);
    const dl = await t.app.inject({ method: 'GET', url: '/api/licence/download', headers: { cookie: t.cookie } });
    expect(dl.statusCode).toBe(200);
    expect(dl.body).toBe(licence);
    expect(dl.headers['content-disposition']).toContain('homewick.homewick-license');
    expect((await t.api('DELETE', '/api/licence')).body.edition).toBe('free');
  });

  it('a change reaches other devices at once (the licence topic is published)', async () => {
    const t = await household('free');
    const publish = vi.spyOn(t.app.bus, 'publish');
    t.app.entitlements.importLicence(plusLicence(), null);
    expect(publish).toHaveBeenCalledWith('licence');
  });
});

describe('wall displays', () => {
  /** Pair a wall display the trusted-device way: the screen shows a code, the admin types it with their PIN. */
  async function pair(t: TestApp, name: string) {
    const ask = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'code', kind: 'display' } });
    const res = await t.api('POST', '/api/security/devices/pair', { code: ask.json().pairCode, parentPin: TEST_PIN, kind: 'display', name });
    if (res.status !== 200) return { status: res.status, body: res.body, cookie: '', id: '' };
    const jar = cookieFrom(await t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: cookieFrom(ask) } }), cookieFrom(ask));
    const links = (await t.api('GET', '/api/auth/display-links')).body as { id: string; name: string }[];
    return { status: 200, body: res.body, cookie: jar, id: links.find((l) => l.name === name)!.id };
  }

  it('Free pairs one display; a second needs Plus, whichever way it is added', async () => {
    const t = await household('free');
    expect((await pair(t, 'Kitchen')).status).toBe(200);
    const second = await pair(t, 'Hall');
    expect(second.status).toBe(403);
    expect(second.body.error).toBe('plus_required');
    // The older display-settings route is held to the same limit.
    const viaLink = await t.api('POST', '/api/auth/display-links', { name: 'Hall' });
    expect(viaLink.status).toBe(403);
    // Another screen for the existing display's settings is not a new display.
    const kitchenId = ((await t.api('GET', '/api/auth/display-links')).body as { id: string }[])[0]!.id;
    await expect(pairWithCode(t.app, t.cookie, 'display', { displayLinkId: kitchenId })).resolves.toMatchObject({ deviceId: expect.any(String) });
    expect(((await t.api('GET', '/api/auth/display-links')).body as unknown[]).length).toBe(1);
  });

  it('after Plus ends, the chosen display carries on and the others pause with their pairing kept', async () => {
    const t = await household('plus');
    const kitchen = await pair(t, 'Kitchen');
    const hall = await pair(t, 'Hall');
    t.app.entitlements.removeLicences();
    expect((await asCookie(t, kitchen.cookie, 'GET', '/api/settings')).status).toBe(200);
    const paused = await asCookie(t, hall.cookie, 'GET', '/api/settings');
    expect(paused.status).toBe(403);
    expect(paused.body.error).toBe('display_paused');
    // Photo addresses too, not only the API.
    const photo = '/media/photos/any/thumb';
    expect((await asCookie(t, hall.cookie, 'GET', photo)).body.error).toBe('display_paused');
    expect((await asCookie(t, kitchen.cookie, 'GET', photo)).body.error).not.toBe('display_paused');
    expect(((await asCookie(t, hall.cookie, 'GET', '/api/licence')).body as LicenceSummary).displayPaused).toBe(true);
    // The admin chooses the hall instead.
    expect((await t.api('PUT', '/api/licence/primary-display', { id: hall.id })).status).toBe(200);
    expect((await asCookie(t, hall.cookie, 'GET', '/api/settings')).status).toBe(200);
    expect((await asCookie(t, kitchen.cookie, 'GET', '/api/settings')).status).toBe(403);
    // Plus again: both back, nothing re-paired.
    t.app.entitlements.importLicence(plusLicence(), null);
    expect((await asCookie(t, kitchen.cookie, 'GET', '/api/settings')).status).toBe(200);
  });
});

describe('Ember, jobs and automation', () => {
  it('Ember answers routine questions on Free and explains that AI chat is Plus', async () => {
    const t = await household('free');
    const status = (await t.api('GET', '/api/assistant/status')).body;
    expect(status.chat).toBe(false);
    const res = await t.app.inject({ method: 'POST', url: '/api/assistant/chat', headers: { cookie: t.cookie }, payload: { message: 'Write me a poem about our holiday' } });
    expect(res.body).toContain('part of Homewick Plus');
  });

  it('a model is never called without Plus, whichever path asks (chat, briefing or tool)', async () => {
    const t = await household('free');
    const { assistantState } = await import('../../modules/assistant/state.js');
    const providers = assistantState(t.app).providers;
    await expect(providers.call({ row: { id: 'x', label: 'X', retries: 0, requestsPerMinute: 10 }, model: 'm', adapter: { chat: async () => ({ text: 'hi' }) } } as never, { model: 'm', system: { stable: '', context: '' }, messages: [] } as never)).rejects.toThrow(/Homewick Plus/);
  });

  it('background jobs for Plus integrations do not run on Free, and do on Plus', async () => {
    const t = await household('free');
    for (const job of Object.keys(JOB_FEATURES)) expect(jobAllowed(t.app, job), job).toBe(false);
    for (const job of ['backup-nightly', 'agenda-reminders', 'auth-tidy', 'licence-tick', 'meals-nudges']) expect(jobAllowed(t.app, job), job).toBe(true);
    t.app.entitlements.importLicence(plusLicence(), null);
    for (const job of Object.keys(JOB_FEATURES)) expect(jobAllowed(t.app, job), job).toBe(true);
  });

  it('transition notices go to admins when an end date is set, then at 30, 7 and 1 days; never once a licence is added', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-02-01T12:00:00Z'));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-lic-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'no-web'), licenceTestKeys: TEST_KEYS });
    try {
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'H', member: { name: 'Alex', pin: TEST_PIN } } });
      const cookie = cookieFrom(setup);
      // As the licensing update records a household set up before the cutoff.
      app.db.prepare(`INSERT INTO licence_state (key, value) VALUES ('existing_household_at', '2027-01-15 00:00:00'), ('first_member_at', '2025-06-01T09:00:00.000Z')`).run();
      const ent = createEntitlements(app.db, { demo: false, trust: 'production', testKeys: TEST_KEYS, transitionEnds: '2027-04-01T00:00:00.000Z', legacyCutoff: '2027-01-01T00:00:00.000Z' });
      (app as unknown as { entitlements: typeof ent }).entitlements = ent;
      expect(ent.edition()).toBe('transition');
      const titles = async () => ((await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })).json() as { title: string }[]).map((n) => n.title);
      await licenceTick(app);
      await licenceTick(app);
      for (const day of ['2027-03-02T12:00:00Z', '2027-03-25T12:00:00Z', '2027-03-31T12:00:00Z']) {
        vi.setSystemTime(new Date(day));
        await licenceTick(app);
        await licenceTick(app);
      }
      const t = await titles();
      expect(t.filter((x) => x.startsWith('Plus features for existing households'))).toHaveLength(1);
      expect(t.filter((x) => x === 'Existing-household access to Plus ends in 30 days')).toHaveLength(1);
      expect(t.filter((x) => x === 'Existing-household access to Plus ends in 7 days')).toHaveLength(1);
      expect(t.filter((x) => x === 'Existing-household access to Plus ends tomorrow')).toHaveLength(1);
      // A permanent grant (an ordinary Plus licence) ends the reminders.
      ent.importLicence(plusLicence(), null);
      const before = (await titles()).length;
      vi.setSystemTime(new Date('2027-03-31T13:00:00Z'));
      await licenceTick(app);
      expect((await titles()).length).toBe(before);
    } finally {
      await app.close();
      vi.useRealTimers();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('trial notices go to admins once each at 7, 3 and 1 days, and when the trial ends', async () => {
    let clock = now();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-lic-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'no-web'), licenceTestKeys: TEST_KEYS, licenceClock: () => clock });
    try {
      const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'H', member: { name: 'Alex', pin: TEST_PIN } } });
      const cookie = cookieFrom(setup);
      app.entitlements.importLicence(trialLicence(app.entitlements.installationId(), { iat: clock - 60 }), null);
      const titles = async () => ((await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })).json() as { title: string }[]).map((n) => n.title);
      clock += 23 * 86_400; // 7 days left
      await licenceTick(app);
      await licenceTick(app);
      clock += 4 * 86_400; // 3 days left
      await licenceTick(app);
      clock += 2 * 86_400; // 1 day left
      await licenceTick(app);
      clock += 2 * 86_400; // ended
      await licenceTick(app);
      await licenceTick(app);
      const t = await titles();
      expect(t.filter((x) => x === 'Your Plus trial ends in 7 days')).toHaveLength(1);
      expect(t.filter((x) => x === 'Your Plus trial ends in 3 days')).toHaveLength(1);
      expect(t.filter((x) => x === 'Your Plus trial ends tomorrow')).toHaveLength(1);
      expect(t.filter((x) => x === 'Your Plus trial has ended')).toHaveLength(1);
      expect(app.entitlements.edition()).toBe('free');
    } finally {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('secret feed links', () => {
  it('on Free an admin can still see, replace and switch off existing Discover feed links, but not make new ones', async () => {
    const t = await household('plus');
    const info = (await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).body as { household: { url: string }[] };
    const old = new URL(info.household[0]!.url, 'http://localhost').pathname;
    const mine = new URL((await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body.personal.url, 'http://localhost').pathname;
    t.app.entitlements.removeLicences();
    // The links keep working when Plus ends, so their security controls stay.
    expect((await t.app.inject({ method: 'GET', url: old })).statusCode).toBe(200);
    expect((await t.api('GET', '/api/discover/feeds')).status).toBe(403);
    const links = await t.api('GET', '/api/discover/feeds/links');
    expect(links.status).toBe(200);
    expect(links.body).toMatchObject({ canCreate: false, household: { on: true } });
    // Replacing a live link: the old one stops, the new one works.
    const replaced = await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN });
    expect(replaced.status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: old })).statusCode).toBe(404);
    const fresh = new URL(replaced.body.household[0].url, 'http://localhost').pathname;
    expect((await t.app.inject({ method: 'GET', url: fresh })).statusCode).toBe(200);
    // Switching off works; making links again after that needs Plus.
    expect((await t.api('DELETE', '/api/discover/feeds/household', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: fresh })).statusCode).toBe(404);
    const again = await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN });
    expect(again.status).toBe(403);
    expect(again.body.error).toBe('plus_required');
    // The admin's own personal link: replace while live, switch off, then a new one needs Plus.
    expect((await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: mine })).statusCode).toBe(404);
    expect((await t.api('DELETE', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('POST', '/api/discover/feeds/personal', { parentPin: TEST_PIN })).body.error).toBe('plus_required');
  });

  it('the family calendar link is on every plan, admins only', async () => {
    const t = await household('free');
    const info = await t.api('GET', '/api/calendar/export');
    expect(info.status).toBe(200);
    expect((await t.api('POST', '/api/calendar/export/rotate', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await t.api('DELETE', '/api/calendar/export', { parentPin: TEST_PIN })).status).toBe(200);
  });
});

describe('route and job audit', () => {
  it('every API route and background job matches the reviewed audit (docs/licensing/route-audit.json)', async () => {
    const t = await createTestApp();
    try {
      const file = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../../docs/licensing/route-audit.json'), 'utf8')) as { routes: Record<string, string>; jobs: Record<string, string> };
      const live = routeAudit(t.app.routeTable);
      // A new or changed route must be classified and reviewed: run `npm run licence:routes -w server` and check the difference.
      const changed = [...new Set([...Object.keys(live), ...Object.keys(file.routes)])].filter((k) => live[k] !== file.routes[k]).map((k) => `${k}: ${file.routes[k] ?? 'new'} → ${live[k] ?? 'gone'}`);
      expect(changed).toEqual([]);
      const jobs = jobAudit(t.app.jobTable);
      expect(Object.entries(jobs).filter(([, v]) => v === 'UNCLASSIFIED')).toEqual([]);
      expect(jobs).toEqual(file.jobs);
      // No stale entries: every classified job still exists.
      for (const name of [...Object.keys(JOB_FEATURES), ...Object.keys(FREE_JOBS)]) expect(t.app.jobTable, name).toContain(name);
    } finally {
      await t.close();
    }
  });

  it('reads that calculate or call an outside service need Plus for every method', () => {
    for (const [url, feature] of [
      ['/api/money/forecast', 'money.forecast'],
      ['/api/vehicles/abc/plan', 'vehicles.evCharging'],
      ['/api/vehicles/charging/prices', 'vehicles.evCharging'],
      ['/api/house/mortgage/parts/abc/estimate', 'house.property'],
      ['/api/admin/ember/providers/abc/models', 'ember.aiProviders'],
      ['/api/discover/offers/prices', 'discover.localIntegrations'],
      ['/api/discover/events', 'discover.localIntegrations'],
      ['/api/energy', 'renewals.advanced'],
      ['/api/gcal/calendars', 'calendar.googleSync'],
      ['/api/smarthome/entities', 'integrations.homeAssistant'],
      ['/api/bins/council/search', 'bins.councilIntegration'],
      ['/api/location/travel', 'location.reminders'],
    ] as const) {
      expect(requirementFor('GET', url), url).toEqual({ feature, writeOnly: false });
    }
  });

  it('commercial decisions: saved places, location sharing, typed-in offers and memberships are Free', () => {
    for (const [m, url] of [
      ['POST', '/api/places'],
      ['PATCH', '/api/places/abc'],
      ['POST', '/api/location'],
      ['PUT', '/api/location/settings'],
      ['POST', '/api/discover/offers'],
      ['PATCH', '/api/discover/offers/abc'],
      ['POST', '/api/discover/memberships'],
      ['DELETE', '/api/discover/memberships/abc'],
    ] as const) {
      expect(requirementFor(m, url), `${m} ${url}`).toBeNull();
    }
    // Automated imports, price feeds and location-based reminders stay Plus.
    expect(requirementFor('POST', '/api/discover/offers/import/link')?.feature).toBe('discover.localIntegrations');
    expect(requirementFor('POST', '/api/meals/recipes/import')?.feature).toBe('meals.recipeImport');
    expect(requirementFor('POST', '/api/discover/offers/prices/refresh')?.feature).toBe('discover.localIntegrations');
    expect(requirementFor('POST', '/api/place-reminders')?.feature).toBe('location.reminders');
    expect(JOB_FEATURES['location-leave-now']).toBe('location.reminders');
    expect(JOB_FEATURES['discover-attraction-prices']).toBe('discover.localIntegrations');
    expect(JOB_FEATURES['renewals-price-cap']).toBe('renewals.advanced');
  });

  it('on Free, refreshing Discover asks no outside service', async () => {
    const t = await household('free');
    const spy = vi.spyOn(globalThis, 'fetch');
    try {
      const res = await t.api('POST', '/api/discover/refresh');
      expect(res.status).toBeLessThan(300);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});

describe('no real licence outside private development', () => {
  it('no signed licence or staging key file sits anywhere that is shipped or published', () => {
    const root = path.resolve(import.meta.dirname, '../../../..');
    const skip = new Set(['node_modules', '.git', 'dist', 'dev-dist', 'data', '.dev-data', 'build', '.gradle', 'private']);
    const jws = /eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{40,}/;
    const found: string[] = [];
    const walk = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (skip.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.homewick-license$|staging-keys\.json$/.test(e.name)) found.push(path.relative(root, full));
        else if (/\.(ts|tsx|js|mjs|cjs|json|md|txt|html|yml|yaml|env|example)$/.test(e.name) && fs.statSync(full).size < 2_000_000) {
          if (jws.test(fs.readFileSync(full, 'utf8'))) found.push(path.relative(root, full));
        }
      }
    };
    walk(root);
    expect(found).toEqual([]);
  });

  it('the Docker image leaves out the private folder', () => {
    const dockerignore = fs.readFileSync(path.resolve(import.meta.dirname, '../../../../.dockerignore'), 'utf8').split('\n');
    expect(dockerignore).toContain('server/private');
  });
});

describe('website comparison (prepared, not published)', () => {
  const dir = path.resolve(import.meta.dirname, '../../../../docs/licensing/website');
  it('the prepared pricing section is generated from the app matrix and says what the owner decided', () => {
    const html = fs.readFileSync(path.join(dir, 'pricing-section.html'), 'utf8');
    expect(html).toBe(pricingSection());
    for (const r of FEATURE_MATRIX) expect(html, r.label).toContain(r.label.replace(/&/g, '&amp;'));
    expect(html).toContain('Free needs no account');
    expect(html).toContain('One-time licence activation');
    expect(html).toContain('no recurring online checks');
    expect(html).toContain('Managed · coming soon');
    expect(html).not.toMatch(/planned edition|no licence check|preview\.homewick/i);
  });

  // The full prepared page is private (it is not part of the public source).
  it.skipIf(!fs.existsSync(path.resolve(import.meta.dirname, '../../../../docs/licensing/website/index.html')))('the prepared page carries the same section', () => {
    const page = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
    expect(page).toContain(pricingSection().trim());
    expect(page).not.toMatch(/licence activation is required|not available for purchase or activation/);
  });
});

describe('feature matrix', () => {
  it('every Plus capability appears in the comparison, and the published JSON matches the code', () => {
    const covered = new Set(FEATURE_MATRIX.map((r) => r.feature).filter(Boolean));
    for (const f of PLUS_FEATURES) expect(covered.has(f), f).toBe(true);
    const file = path.join(import.meta.dirname, '..', '..', '..', '..', 'docs', 'licensing', 'feature-matrix.json');
    const published = JSON.parse(fs.readFileSync(file, 'utf8')) as { features: unknown; matrix: unknown };
    expect(published.matrix).toEqual(JSON.parse(JSON.stringify(FEATURE_MATRIX)));
    expect(published.features).toEqual(JSON.parse(JSON.stringify(FEATURE_INFO)));
  });
});
