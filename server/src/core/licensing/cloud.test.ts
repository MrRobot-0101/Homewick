/**
 * Homewick Cloud licences: the verifier's rules for them, how a managed household picks them up from the Cloud
 * engine's file, renewals, the grace period, and that self-hosted Homewick never treats one as anything.
 * Signed with a per-process test key (licence-fixtures), never a real one; the Cloud engine itself is not here.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PLUS_FEATURES, type LicenceSummary } from '@homewick/shared';
import { buildApp } from '../../app.js';
import { cloudConfig } from '../config.js';
import { runMigrations } from '../db.js';
import { cookieFrom, TEST_PIN } from '../../test/helpers.js';
import { cloudClaims, cloudLicence, plusLicence, signLicence, TEST_KEYS, trialLicence } from '../../test/licence-fixtures.js';
import { trustedKeys } from './keys.js';
import { CLOUD_GRACE_SECONDS, CLOUD_MAX_TERM_SECONDS, inspectLicence, LicenceError, verifyLicence } from './verify.js';
import { createEntitlements, licensingMigrations, type CloudOptions } from './service.js';
import { licenceTick } from './index.js';

const HOUSE = '0b5e8c1a-7d2f-4e3a-9c1b-2a3d4e5f6a7b';
const OTHER = '9f8e7d6c-5b4a-4321-8fed-cba987654321';
const keys = trustedKeys([], 'production', TEST_KEYS);
const nowS = () => Math.floor(Date.now() / 1000);
const problemOf = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof LicenceError) return err.problem;
    throw err;
  }
  return 'accepted';
};

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
function cloudDir(): CloudOptions & { dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-cloud-'));
  dirs.push(dir);
  return { dir, installationId: HOUSE, licenceFile: path.join(dir, 'cloud', 'licence'), statusFile: path.join(dir, 'cloud', 'status.json') };
}
function db(): Database.Database {
  const d = new Database(':memory:');
  d.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
  d.exec('CREATE TABLE members (id TEXT PRIMARY KEY, created_at TEXT); CREATE TABLE display_links (id TEXT PRIMARY KEY, created_at TEXT)');
  runMigrations(d, licensingMigrations);
  return d;
}
const deliver = (c: CloudOptions, token: string) => {
  fs.mkdirSync(path.dirname(c.licenceFile), { recursive: true });
  fs.writeFileSync(c.licenceFile, `${token}\n`);
};
const status = (c: CloudOptions) => JSON.parse(fs.readFileSync(c.statusFile, 'utf8'));

describe('Cloud licences: the verifier', () => {
  it('accepts a signed Cloud licence for this installation, and keeps it working through the grace period only', () => {
    const iat = nowS() - 60;
    const token = cloudLicence(HOUSE, { iat, exp: iat + 30 * 86_400 });
    expect(verifyLicence(token, keys, HOUSE, nowS()).claims.edition).toBe('cloud');
    expect(inspectLicence(token, keys, HOUSE, iat + 30 * 86_400 + 3600).problem).toBeNull(); // past exp, in grace
    expect(inspectLicence(token, keys, HOUSE, iat + 30 * 86_400 + CLOUD_GRACE_SECONDS).problem).toBe('expired');
    expect(inspectLicence(token, keys, OTHER, nowS()).problem).toBe('wrong_installation');
  });

  it('refuses a Cloud licence that is too long, ends before it starts, or is not shaped exactly as issued', () => {
    const iat = nowS() - 60;
    expect(problemOf(() => verifyLicence(cloudLicence(HOUSE, { iat, exp: iat + CLOUD_MAX_TERM_SECONDS + 1 }), keys, HOUSE, nowS()))).toBe('invalid');
    expect(problemOf(() => verifyLicence(cloudLicence(HOUSE, { iat, exp: iat }), keys, HOUSE, nowS()))).toBe('invalid');
    expect(problemOf(() => verifyLicence(cloudLicence(HOUSE, { iat, exp: iat + 365 * 86_400 }), keys, HOUSE, nowS()))).toBe('accepted');
    // The self-hosted audience or entitlement, a missing subscription or an extra claim: not a Cloud licence.
    // The subscription reference is the licensing service's own (Stripe's sub_… is fine), never free text.
    expect(problemOf(() => verifyLicence(cloudLicence(HOUSE, { iat, subscription_id: 'sub_1QxYz2AbCdEfGh' }), keys, HOUSE, nowS()))).toBe('accepted');
    expect(problemOf(() => verifyLicence(cloudLicence(HOUSE, { iat, subscription_id: 'sub 1; drop' }), keys, HOUSE, nowS()))).toBe('unsupported');
    for (const over of [{ aud: 'homewick-self-hosted' }, { entitlement: 'all_self_hosted' }, { subscription_id: undefined }, { installation_id: undefined }, { plan: 'monthly' }]) {
      expect(problemOf(() => verifyLicence(signLicence(cloudClaims(HOUSE, over)), keys, HOUSE, nowS()))).toBe('unsupported');
    }
    // A Plus or trial licence cannot borrow the Cloud audience either.
    expect(problemOf(() => verifyLicence(plusLicence({ aud: 'homewick-cloud' }), keys, HOUSE, nowS()))).toBe('unsupported');
    // Signed by a key Homewick does not trust.
    expect(problemOf(() => verifyLicence(signLicence(cloudClaims(HOUSE), { untrusted: true }), keys, HOUSE, nowS()))).toBe('invalid');
  });
});

describe('Cloud licences: a managed household', () => {
  it('takes its installation ID from the Cloud engine, even over one it already had', () => {
    const d = db();
    const first = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS });
    expect(first.installationId()).not.toBe(HOUSE);
    const c = cloudDir();
    const warnings: string[] = [];
    const managed = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c, warn: (m) => warnings.push(m) });
    expect(managed.installationId()).toBe(HOUSE);
    expect(warnings.join()).toContain('replaced');
  });

  it('adds the licence the engine delivers by itself, reports it in the status file, and gives every Plus feature', () => {
    const c = cloudDir();
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c });
    expect(e.edition()).toBe('free');
    expect(e.cloud()).toMatchObject({ status: 'missing', lastFile: { ok: false, problem: 'missing' } });
    expect(status(c)).toMatchObject({ schema: 1, installationId: HOUSE, edition: 'free', cloud: { status: 'missing' }, setup: { initialised: false, setupCodeRequired: false } });

    const claims = cloudClaims(HOUSE);
    deliver(c, signLicence(claims));
    expect(e.refresh()).toBe(true);
    expect(e.edition()).toBe('cloud');
    expect(PLUS_FEATURES.every((f) => e.has(f))).toBe(true);
    expect(e.limits().wallDisplays).toBeNull();
    expect(e.cloud()).toMatchObject({ status: 'active', subscriptionId: claims.subscription_id, licenceId: claims.jti, lastFile: { ok: true } });
    expect(status(c)).toMatchObject({ edition: 'cloud', cloud: { status: 'active', licenceId: claims.jti, expiresAt: new Date((claims.exp as number) * 1000).toISOString() } });
    // The status file never holds the signed licence itself.
    expect(fs.readFileSync(c.statusFile, 'utf8')).not.toContain(fs.readFileSync(c.licenceFile, 'utf8').trim().split('.')[2]);
  });

  it('a renewal takes over; an older period arriving late changes nothing; the licence survives a restart', () => {
    const c = cloudDir();
    const d = db();
    const e = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c });
    const iat = nowS() - 60;
    const first = cloudClaims(HOUSE, { iat, exp: iat + 30 * 86_400 });
    const second = cloudClaims(HOUSE, { iat: iat + 10, exp: iat + 60 * 86_400 });
    deliver(c, signLicence(first));
    e.refresh();
    deliver(c, signLicence(second));
    e.refresh();
    expect(e.cloud()?.licenceId).toBe(second.jti);
    deliver(c, signLicence(first));
    e.refresh();
    expect(e.cloud()?.licenceId).toBe(second.jti);
    // Restarted with no file at all (the engine replaced the volume, say): the stored licence still applies.
    fs.rmSync(c.licenceFile);
    const again = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c });
    expect(again.edition()).toBe('cloud');
    expect(again.cloud()).toMatchObject({ status: 'active', licenceId: second.jti, lastFile: { problem: 'missing' } });
  });

  it('a household that starts with a licence already delivered is Cloud from the first request', () => {
    const c = cloudDir();
    deliver(c, cloudLicence(HOUSE));
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c });
    expect(e.edition()).toBe('cloud');
    expect(status(c)).toMatchObject({ edition: 'cloud', cloud: { status: 'active' } });
  });

  it('keeps working in the grace period after a missed renewal, then moves to Free with nothing deleted', () => {
    const c = cloudDir();
    let clock = nowS();
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c, clock: () => clock });
    const claims = cloudClaims(HOUSE, { iat: clock - 60, exp: clock + 86_400 });
    deliver(c, signLicence(claims));
    e.refresh();
    clock += 2 * 86_400; // a day past the end of the period
    e.refresh();
    expect(e.edition()).toBe('cloud');
    expect(e.cloud()?.status).toBe('grace');
    expect(status(c).cloud.status).toBe('grace');
    clock += CLOUD_GRACE_SECONDS;
    e.refresh();
    expect(e.edition()).toBe('free');
    expect(e.cloud()).toMatchObject({ status: 'lapsed', licenceId: claims.jti });
    expect(e.access('trips.manage')).toBe('readOnly');
  });

  it('a household that had members before licensing gets no free transition once its subscription ends', () => {
    const d = new Database(':memory:');
    d.exec('CREATE TABLE IF NOT EXISTS _migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
    d.exec('CREATE TABLE members (id TEXT PRIMARY KEY, created_at TEXT); CREATE TABLE display_links (id TEXT PRIMARY KEY, created_at TEXT)');
    d.exec("INSERT INTO members VALUES ('m1', '2026-01-05T10:00:00.000Z')");
    runMigrations(d, licensingMigrations);
    // Self-hosted, that household keeps everything.
    expect(createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS }).edition()).toBe('transition');
    const c = cloudDir();
    let clock = nowS();
    const e = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c, clock: () => clock });
    expect(e.edition()).toBe('free');
    deliver(c, signLicence(cloudClaims(HOUSE, { iat: clock - 60, exp: clock + 86_400 })));
    e.refresh();
    expect(e.edition()).toBe('cloud');
    clock += 86_400 + CLOUD_GRACE_SECONDS;
    e.refresh();
    expect(e.edition()).toBe('free');
    expect(e.state().transition).toBeNull();
  });

  it('in the grace period the licence is looked at as often as at any other time, not on every question', () => {
    const c = cloudDir();
    let clock = nowS();
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c, clock: () => clock });
    deliver(c, signLicence(cloudClaims(HOUSE, { iat: clock - 60, exp: clock + 86_400 })));
    e.refresh();
    const writes = vi.spyOn(fs, 'renameSync');
    const ask = () => {
      for (let i = 0; i < 5; i++) e.summary({ role: 'admin', memberId: null });
      const n = writes.mock.calls.length;
      writes.mockClear();
      return n;
    };
    // Past the end of the period: seen at once, once.
    clock += 86_400 + 5;
    expect(ask()).toBe(1);
    expect(status(c).cloud.status).toBe('grace');
    expect(ask()).toBe(0);
    clock += 30;
    expect(ask()).toBe(1);
    // And the end of the grace period is seen at once too.
    clock += CLOUD_GRACE_SECONDS;
    expect(e.edition()).toBe('free');
    writes.mockRestore();
  });

  it('a file that is not a valid Cloud licence for this household changes nothing, and says why', () => {
    const c = cloudDir();
    const e = createEntitlements(db(), { demo: false, trust: 'production', testKeys: TEST_KEYS, cloud: c });
    const cases: [string, string][] = [
      ['not a licence', 'malformed'],
      [signLicence(cloudClaims(HOUSE), { untrusted: true }), 'invalid'],
      [cloudLicence(OTHER), 'wrong_installation'],
      [plusLicence(), 'unsupported'],
      [trialLicence(HOUSE), 'unsupported'],
    ];
    for (const [token, problem] of cases) {
      deliver(c, token);
      e.refresh();
      expect(e.edition()).toBe('free');
      expect(e.cloud()?.lastFile).toMatchObject({ ok: false, problem });
    }
    // And Plus cannot be added by hand on a Cloud household either.
    expect(() => e.importLicence(plusLicence(), null)).toThrow(LicenceError);
  });

  it('self-hosted Homewick never accepts or counts a Cloud licence, even one placed straight in the database', () => {
    const d = db();
    const e = createEntitlements(d, { demo: false, trust: 'production', testKeys: TEST_KEYS });
    const token = cloudLicence(e.installationId());
    expect(problemOf(() => e.importLicence(token, null))).toBe('unsupported');
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString()) as { jti: string };
    d.prepare("INSERT INTO licence_tokens (jti, token, edition, imported_at) VALUES (?, ?, 'cloud', ?)").run(claims.jti, token, new Date().toISOString());
    e.refresh();
    expect(e.edition()).toBe('free');
    expect(e.cloud()).toBeNull();
  });
});

describe('Cloud licences: the app', () => {
  async function cloudApp(c: CloudOptions, clock?: () => number) {
    const app = await buildApp({ dbFile: ':memory:', dataDir: path.dirname(path.dirname(c.licenceFile)), disableJobs: true, webDist: '/nonexistent', licenceTestKeys: TEST_KEYS, cloud: c, ...(clock ? { licenceClock: clock } : {}) });
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { householdName: 'Cloud Family', member: { name: 'Sam', pin: TEST_PIN }, locationName: 'Leeds', latitude: 53.8, longitude: -1.55, timezone: 'Europe/London' },
    });
    expect(setup.statusCode).toBe(200);
    return { app, cookie: cookieFrom(setup) };
  }

  it('refuses adding or removing a licence by hand, and shows the managed state', async () => {
    const c = cloudDir();
    const { app, cookie } = await cloudApp(c);
    deliver(c, cloudLicence(HOUSE));
    app.entitlements.refresh();
    const add = await app.inject({ method: 'POST', url: '/api/licence/import', headers: { cookie }, payload: { licence: plusLicence() } });
    expect([add.statusCode, add.json().error]).toEqual([409, 'managed_by_cloud']);
    const remove = await app.inject({ method: 'DELETE', url: '/api/licence', headers: { cookie } });
    expect([remove.statusCode, remove.json().error]).toEqual([409, 'managed_by_cloud']);
    const summary = (await app.inject({ method: 'GET', url: '/api/licence', headers: { cookie } })).json() as LicenceSummary;
    expect(summary.edition).toBe('cloud');
    expect(summary.cloud?.status).toBe('active');
    expect(summary.admin?.installationId).toBe(HOUSE);
    expect(summary.admin?.portal.account).toBe('https://licence.homewick.app/account');
    // The engine can see that the household has been set up: that alone, nothing about who is in it.
    expect(status(c).setup).toEqual({ initialised: true, setupCodeRequired: false });
    expect(JSON.stringify(status(c))).not.toContain('Cloud Family');
    await app.close();
  });

  it('tells admins once when a renewal is late, and once when the subscription has ended', async () => {
    const c = cloudDir();
    let clock = nowS();
    const { app, cookie } = await cloudApp(c, () => clock);
    deliver(c, cloudLicence(HOUSE, { iat: clock - 60, exp: clock + 3600 }));
    app.entitlements.refresh();
    clock += 2 * 3600;
    await licenceTick(app);
    await licenceTick(app);
    clock += CLOUD_GRACE_SECONDS;
    await licenceTick(app);
    await licenceTick(app);
    const list = (await app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } })).json() as { items?: { title: string }[] } | { title: string }[];
    const titles = (Array.isArray(list) ? list : (list.items ?? [])).map((n) => n.title);
    expect(titles.filter((t) => t === 'Your Homewick Cloud renewal is late')).toHaveLength(1);
    expect(titles.filter((t) => t === 'Your Homewick Cloud subscription has ended')).toHaveLength(1);
    expect(titles).not.toContain('Your Plus trial has ended');
    await app.close();
  });
});

describe('Cloud configuration', () => {
  it('is off unless HOMEWICK_CLOUD=1, and a Cloud household without a valid installation ID does not start', () => {
    expect(cloudConfig({}, '/data')).toBeNull();
    expect(() => cloudConfig({ HOMEWICK_CLOUD: '1' }, '/data')).toThrow(/HOMEWICK_INSTALLATION_ID/);
    expect(() => cloudConfig({ HOMEWICK_CLOUD: '1', HOMEWICK_INSTALLATION_ID: 'house-1' }, '/data')).toThrow(/HOMEWICK_INSTALLATION_ID/);
    // A Cloud household is reachable from the internet before it is set up, so setup must ask for a code.
    expect(() => cloudConfig({ HOMEWICK_CLOUD: '1', HOMEWICK_INSTALLATION_ID: HOUSE }, '/data')).toThrow(/HOMEWICK_SETUP_TOKEN \(or the older HEARTH_SETUP_TOKEN\)/);
    expect(() => cloudConfig({ HOMEWICK_CLOUD: '1', HOMEWICK_INSTALLATION_ID: HOUSE, HEARTH_SETUP_TOKEN: 'short' }, '/data')).toThrow(/HEARTH_SETUP_TOKEN/);
    const base = { HOMEWICK_CLOUD: '1', HOMEWICK_INSTALLATION_ID: HOUSE.toUpperCase(), HEARTH_SETUP_TOKEN: 'a-long-random-setup-code' };
    // Without the managed AI gateway a Cloud household does not start, so Ember can never fall back to a household's own key.
    expect(() => cloudConfig(base, '/data')).toThrow(/HOMEWICK_AI_GATEWAY/);
    expect(() => cloudConfig({ ...base, HOMEWICK_AI_GATEWAY_URL: 'http://tenant-bridge-gateway:18391' }, '/data')).toThrow(/HOMEWICK_AI_GATEWAY/);
    const gateway = { HOMEWICK_AI_GATEWAY_URL: 'http://tenant-bridge-gateway:18391', HOMEWICK_AI_GATEWAY_TOKEN: 'x'.repeat(40) };
    // The host may set the setup code under either name: HEARTH_SETUP_TOKEN (as above) or HOMEWICK_SETUP_TOKEN.
    const { HEARTH_SETUP_TOKEN: code, ...renamed } = base;
    expect(cloudConfig({ ...renamed, HOMEWICK_SETUP_TOKEN: code, ...gateway }, '/data')).toEqual(cloudConfig({ ...base, ...gateway }, '/data'));
    expect(cloudConfig({ ...base, ...gateway }, '/data')).toEqual({
      installationId: HOUSE,
      licenceFile: '/data/cloud/licence',
      statusFile: '/data/cloud/status.json',
      restore: false,
    });
    // Restoring from Settings restarts Homewick: only once the host says it restarts it.
    expect(cloudConfig({ ...base, ...gateway, HOMEWICK_CLOUD_RESTORE: '1' }, '/data')?.restore).toBe(true);
    expect(cloudConfig({ ...base, ...gateway, HOMEWICK_CLOUD_RESTORE: 'yes' }, '/data')?.restore).toBe(false);
  });
});
