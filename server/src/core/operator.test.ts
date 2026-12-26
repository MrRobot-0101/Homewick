/**
 * The server's own command line for whoever hosts the household (core/operator.ts, src/cli.ts):
 * a recovery link for a family admin, and resetting every trusted device. Fictional households only.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { RECOVERY_MINUTES } from './auth.js';
import { cleanOrigin, findMember, listMembers, OperatorError, recoveryLink, resetDevices } from './operator.js';

const PHONE = { 'user-agent': 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36' };
const ORIGIN = 'https://test-family.example';

async function get(app: FastifyInstance, cookie: string, url: string) {
  return app.inject({ method: 'GET', url, headers: { cookie } });
}

const refused = (fn: () => unknown): string => {
  try {
    fn();
  } catch (err) {
    if (err instanceof OperatorError) return err.code;
    throw err;
  }
  return 'not refused';
};

describe('recovery-link', () => {
  let t: TestApp;
  afterEach(async () => t?.close());

  it('is only for a family admin named exactly (or by id), and works once on a new phone', async () => {
    t = await createTestApp();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await t.addMember({ name: 'Robin', role: 'admin' });

    expect(refused(() => recoveryLink(t.app.db, 'Sam', ORIGIN))).toBe('not_admin');
    expect(refused(() => recoveryLink(t.app.db, 'Nobody', ORIGIN))).toBe('unknown_member');
    // Part of a name is not enough.
    expect(refused(() => recoveryLink(t.app.db, 'Ale', ORIGIN))).toBe('unknown_member');
    expect(refused(() => recoveryLink(t.app.db, 'Alex', ''))).toBe('no_public_url');
    expect(refused(() => recoveryLink(t.app.db, 'Alex', 'https://x.example/path'))).toBe('bad_origin');
    expect(refused(() => recoveryLink(t.app.db, 'Alex', 'javascript:alert(1)'))).toBe('bad_origin');
    expect(findMember(t.app.db, sam.member.id).name).toBe('Sam');

    const link = recoveryLink(t.app.db, t.admin.id, `${ORIGIN}/`, 'cloud-support');
    expect(link.member).toEqual({ id: t.admin.id, name: 'Alex' });
    expect(link.url.startsWith(`${ORIGIN}/join?code=`)).toBe(true);
    expect(link.minutes).toBe(RECOVERY_MINUTES);
    const left = (Date.parse(link.expiresAt) - Date.now()) / 60_000;
    expect(left).toBeGreaterThan(RECOVERY_MINUTES - 1);
    expect(left).toBeLessThanOrEqual(RECOVERY_MINUTES);
    // Same name in any case finds the same admin; a second link replaces the first.
    const again = recoveryLink(t.app.db, 'alex', ORIGIN);
    const oldCode = new URL(link.url).searchParams.get('code')!;
    const code = new URL(again.url).searchParams.get('code')!;
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code: oldCode, pin: '918273' } })).statusCode).toBe(410);

    const joined = await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code, pin: '918273' } });
    expect(joined.statusCode).toBe(200);
    expect(joined.json().session).toMatchObject({ role: 'admin', member: { id: t.admin.id } });
    expect(joined.json().device.status).toBe('approved');
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code, pin: '918273' } })).statusCode).toBe(410);

    // The family's activity log says who made it, never the link itself.
    const notes = t.app.db.prepare(`SELECT summary, admin_only FROM platform_activity WHERE action = 'recovery-link'`).all() as { summary: string; admin_only: number }[];
    expect(notes.map((n) => n.summary)).toEqual(['A recovery link for Alex was made by Homewick Cloud support', 'A recovery link for Alex was made by the server’s command line']);
    expect(notes.every((n) => n.admin_only === 1)).toBe(true);
    expect(JSON.stringify(notes)).not.toContain(code);
  });

  it('refuses a name two people share', async () => {
    t = await createTestApp();
    await t.addMember({ name: 'Robin', role: 'admin' });
    // Homewick refuses duplicate names itself, so make one the way an old import might have.
    t.app.db.prepare(`UPDATE members SET name = 'Alex' WHERE name = 'Robin'`).run();
    expect(refused(() => recoveryLink(t.app.db, 'Alex', ORIGIN))).toBe('ambiguous_member');
    expect(listMembers(t.app.db).map((m) => m.role)).toEqual(['admin', 'admin']);
  });

  it('cleans the address it is given', () => {
    expect(cleanOrigin('https://kate.homewick.app/')).toBe('https://kate.homewick.app');
    expect(refused(() => cleanOrigin('https://user:pw@kate.homewick.app'))).toBe('bad_origin');
    expect(refused(() => cleanOrigin('kate.homewick.app'))).toBe('bad_origin');
  });
});

describe('reset-devices', () => {
  let t: TestApp;
  afterEach(async () => t?.close());

  it('signs everyone out everywhere; nothing is trusted until an admin uses a recovery link', async () => {
    t = await createTestApp();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const phone = await t.newDevice();
    const display = await t.pairDisplay('Kitchen');
    // Someone waiting for approval.
    const waiting = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'code' } });
    expect(waiting.statusCode).toBe(200);
    expect((await get(t.app, t.cookie, '/api/members')).statusCode).toBe(200);

    const done = resetDevices(t.app.db, { by: 'cloud-support' });
    expect(done.revoked).toBe(3);
    expect(done.keptDisplays).toBe(0);
    expect(done.expiredRequests).toBe(1);

    for (const cookie of [t.cookie, sam.cookie, display.cookie]) expect((await get(t.app, cookie, '/api/members')).statusCode).toBe(401);
    for (const cookie of [t.deviceCookie, phone.cookie]) expect((await get(t.app, cookie, '/api/auth/status')).json().device.status).not.toBe('approved');
    // A PIN alone gets nobody in.
    const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: t.admin.id, pin: TEST_PIN } });
    expect(login.json().session ?? null).toBeNull();
    expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE status = 'approved'`).get()).toEqual({ n: 0 });
    expect((t.app.db.prepare(`SELECT summary FROM platform_activity WHERE action = 'devices-reset'`).get() as { summary: string }).summary).toMatch(/^Devices reset by Homewick Cloud support: 3 trusted devices removed, everyone signed out$/);

    // The way back: a recovery link for an admin, then they approve everyone else.
    const link = recoveryLink(t.app.db, 'Alex', ORIGIN);
    const joined = await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code: new URL(link.url).searchParams.get('code'), pin: '918273' } });
    expect(joined.json().device.status).toBe('approved');
    expect((await get(t.app, cookieFrom(joined), '/api/security/devices')).statusCode).toBe(200);
  });

  it('ends the links that have not been used yet; a recovery link made afterwards works', async () => {
    t = await createTestApp();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    await t.addMember({ name: 'Robin', role: 'admin' });
    const codeOf = (url: string) => new URL(url).searchParams.get('code')!;
    const recovery = codeOf(recoveryLink(t.app.db, 'Robin', ORIGIN).url);
    const reset = (await t.api<{ code: string }>('POST', `/api/members/${sam.member.id}/reset-pin`, { parentPin: TEST_PIN })).body.code;
    const invite = (await t.api<{ code: string }>('POST', '/api/auth/invites', { role: 'adult', parentPin: TEST_PIN })).body.code;

    resetDevices(t.app.db);
    for (const code of [recovery, reset, invite]) {
      const res = await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code, pin: '918273', member: { name: 'Jo' } } });
      expect(res.statusCode).toBe(410);
    }
    expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM devices WHERE status IN ('approved', 'pending')`).get()).toEqual({ n: 0 });

    const after = codeOf(recoveryLink(t.app.db, 'Alex', ORIGIN).url);
    expect((await t.app.inject({ method: 'POST', url: '/api/auth/join', headers: PHONE, payload: { code: after, pin: '918273' } })).statusCode).toBe(200);
  });

  it('can keep the wall displays', async () => {
    t = await createTestApp();
    const display = await t.pairDisplay('Hall');
    const done = resetDevices(t.app.db, { keepDisplays: true });
    expect(done).toMatchObject({ revoked: 1, keptDisplays: 1 });
    expect((await get(t.app, t.cookie, '/api/members')).statusCode).toBe(401);
    expect((await get(t.app, display.cookie, '/api/auth/display')).statusCode).toBe(200);
  });
});

/* ── The command line itself, as the host runs it, on a throwaway folder. ── */

const serverDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tsx = path.join(serverDir, 'node_modules', '.bin', 'tsx');
const tsxBin = fs.existsSync(tsx) ? tsx : path.join(serverDir, '..', 'node_modules', '.bin', 'tsx');
const made: string[] = [];
afterAll(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function cli(dataDir: string, args: string[], env: Record<string, string> = {}) {
  const e: NodeJS.ProcessEnv = { ...process.env, DATA_DIR: dataDir, ...env };
  delete e.PUBLIC_URL;
  Object.assign(e, env);
  const res = spawnSync(tsxBin, ['src/cli.ts', ...args], { cwd: serverDir, env: e, encoding: 'utf8', timeout: 60_000 });
  if (res.error) throw res.error;
  return { code: res.status, out: res.stdout, err: res.stderr };
}

describe('src/cli.ts', () => {
  it('shows names as text on the terminal, whatever characters were typed into them', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-cli-test-'));
    made.push(dataDir);
    const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Test Family', member: { name: 'Alex', pin: TEST_PIN } } });
    const cookie = cookieFrom(setup);
    const added = await app.inject({ method: 'POST', url: '/api/members', headers: { cookie }, payload: { name: 'Sam\u001b[2J\nAlex', role: 'adult', pin: '582913', parentPin: TEST_PIN } });
    expect(added.statusCode).toBe(200);
    await app.close();

    const shown = 'Sam?[2J?Alex';
    const members = cli(dataDir, ['members']);
    expect(members.out).toContain(`${shown}  (adult, has a PIN)`);
    const several = cli(dataDir, ['reset-pin', 'a']);
    expect(several.err).toContain(`  ${shown}`);
    const reset = cli(dataDir, ['reset-pin', 'Sam'], { PUBLIC_URL: ORIGIN });
    expect(reset.out).toContain(`link for ${shown}.`);
    expect(members.out + several.err + reset.out).not.toContain('\u001b');
  }, 120_000);

  it('speaks JSON for whoever hosts the household', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-cli-test-'));
    made.push(dataDir);
    const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'homewick.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web') });
    const setup = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Test Family', member: { name: 'Alex', pin: TEST_PIN } } });
    expect(setup.statusCode).toBe(200);
    const cookie = cookieFrom(setup);
    expect((await app.inject({ method: 'POST', url: '/api/members', headers: { cookie }, payload: { name: 'Sam', role: 'adult', pin: '582913', parentPin: TEST_PIN } })).statusCode).toBe(200);
    await app.close();

    const members = cli(dataDir, ['members', '--json']);
    expect(members.code).toBe(0);
    expect(JSON.parse(members.out).members.map((m: { name: string; role: string }) => `${m.name}:${m.role}`)).toEqual(['Alex:admin', 'Sam:adult']);
    expect(members.out).not.toMatch(/pin_hash|\$/);

    const noUrl = cli(dataDir, ['recovery-link', 'Alex', '--json']);
    expect(noUrl.code).toBe(2);
    expect(JSON.parse(noUrl.out)).toMatchObject({ ok: false, error: 'no_public_url' });
    expect(JSON.parse(cli(dataDir, ['recovery-link', 'Sam', '--json'], { PUBLIC_URL: ORIGIN }).out).error).toBe('not_admin');

    const link = cli(dataDir, ['recovery-link', 'Alex', '--json', '--by', 'cloud-support'], { PUBLIC_URL: ORIGIN });
    expect(link.code).toBe(0);
    const body = JSON.parse(link.out);
    expect(body).toMatchObject({ ok: true, member: { name: 'Alex' }, minutes: RECOVERY_MINUTES });
    expect(body.url.startsWith(`${ORIGIN}/join?code=`)).toBe(true);
    const viaOrigin = JSON.parse(cli(dataDir, ['recovery-link', body.member.id, '--json', '--origin', 'https://other.example']).out);
    expect(viaOrigin.url.startsWith('https://other.example/join?code=')).toBe(true);
    // Ids are random, and one can look like an option. It must be looked up, not taken for one.
    const dashes = cli(dataDir, ['recovery-link', '--Kq3zV9_xT4wa', '--json', '--origin', 'https://other.example']);
    expect(dashes.code).toBe(2);
    expect(JSON.parse(dashes.out)).toMatchObject({ ok: false, error: 'unknown_member' });

    const reset = cli(dataDir, ['reset-devices', '--keep-displays', '--json', '--by', 'cloud-support']);
    expect(reset.code).toBe(0);
    expect(JSON.parse(reset.out)).toMatchObject({ ok: true, revoked: 1, keptDisplays: 0 });

    // The old command still works as before.
    const old = cli(dataDir, ['reset-pin', 'Sam'], { PUBLIC_URL: ORIGIN });
    expect(old.code).toBe(0);
    expect(old.out).toContain('PIN reset');
  }, 120_000);
});
