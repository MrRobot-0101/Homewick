/**
 * Backup and restore, as docs/BACKUP.md describes it: a live SQLite backup plus a copy of the
 * photos/ and attachments/ folders must be a complete household. Also: starting again on the same
 * data is harmless (every migration is applied once).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { cookieFrom, deviceOnly, TEST_PIN } from './helpers.js';
import { plusLicence, TEST_KEYS } from './licence-fixtures.js';

const dirs: string[] = [];
const apps: FastifyInstance[] = [];

function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-backup-'));
  dirs.push(dir);
  return dir;
}

async function open(dataDir: string): Promise<FastifyInstance> {
  const app = await buildApp({ dataDir, dbFile: path.join(dataDir, 'hearth.db'), disableJobs: true, webDist: path.join(dataDir, 'no-web'), licenceTestKeys: TEST_KEYS });
  apps.push(app);
  return app;
}

function caller(app: FastifyInstance, cookie: string) {
  return async <T = any>(method: 'GET' | 'POST', url: string, payload?: unknown) => {
    const res = await app.inject({ method, url, payload: payload as object, headers: { cookie } });
    return { status: res.statusCode, body: (res.headers['content-type'] ?? '').toString().includes('json') ? (res.json() as T) : (null as T), raw: res.rawPayload };
  };
}

const cookieOf = (res: { cookies: { name: string; value: string }[] }, extra = '') => cookieFrom(res, extra);

function upload(ownerType: string, ownerId: string, name: string, data: Buffer) {
  const boundary = '----hearth-backup-test';
  const field = (k: string, v: string) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`);
  return {
    payload: Buffer.concat([
      field('ownerType', ownerType),
      field('ownerId', ownerId),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/pdf\r\n\r\n`),
      data,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close().catch(() => undefined);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe('backup and restore', () => {
  it('a live database backup plus the file folders restores the whole household', async () => {
    const liveDir = tmp();
    const app = await open(liveDir);
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { householdName: 'Backup Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.59, timezone: 'Europe/London' },
    });
    const cookie = cookieOf(setup);
    const memberId = (setup.json() as { member: { id: string } }).member.id;
    const api = caller(app, cookie);
    // Plus, added as a licence file: it lives in the database, so the backup carries it.
    const licence = plusLicence();
    expect((await api('POST', '/api/licence/import', { licence })).status).toBe(200);

    // A little of everything that matters to a family.
    const item = await api<{ id: string }>('POST', '/api/house/items', { name: 'Boiler', room: 'Kitchen', warrantyEnds: '2029-01-01' });
    expect(item.status).toBeLessThan(300);
    expect((await api('POST', '/api/money/payments', { name: 'Broadband', amount: 38, frequency: 'monthly', paymentDay: 12 })).status).toBeLessThan(300);
    expect((await api('POST', '/api/pets', { name: 'Biscuit', species: 'dog' })).status).toBeLessThan(300);
    expect((await api('POST', '/api/trips', { name: 'Cornwall', startDate: '2027-07-24', endDate: '2027-07-31' })).status).toBeLessThan(300);

    const receipt = Buffer.concat([Buffer.from('%PDF-1.4\n'), crypto.randomBytes(20_000)]);
    const up = await app.inject({ method: 'POST', url: '/api/attachments', headers: { cookie, ...upload('house.item', item.body.id, 'boiler-receipt.pdf', receipt).headers }, payload: upload('house.item', item.body.id, 'boiler-receipt.pdf', receipt).payload });
    expect(up.statusCode).toBeLessThan(300);
    const attachmentId = (up.json() as { id: string }[])[0]!.id;

    // The backup, taken while Homewick is running.
    const restoredDir = tmp();
    const source = new Database(path.join(liveDir, 'hearth.db'), { readonly: true });
    await source.backup(path.join(restoredDir, 'hearth.db'));
    source.close();
    for (const folder of ['photos', 'attachments']) {
      if (fs.existsSync(path.join(liveDir, folder))) fs.cpSync(path.join(liveDir, folder), path.join(restoredDir, folder), { recursive: true });
    }
    expect(fs.existsSync(path.join(restoredDir, 'attachments'))).toBe(true);

    // Something that happens after the backup must not be in it.
    await api('POST', '/api/house/items', { name: 'Bought after the backup' });

    const restored = await open(restoredDir);
    const login = await restored.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(cookie) }, payload: { memberId, pin: TEST_PIN } });
    expect(login.statusCode).toBe(200);
    const again = caller(restored, cookieOf(login, deviceOnly(cookie)));

    const items = (await again<{ items: { name: string }[] }>('GET', '/api/house/items')).body.items.map((i) => i.name);
    expect(items).toEqual(['Boiler']);
    expect(JSON.stringify((await again('GET', '/api/money/payments')).body)).toContain('Broadband');
    expect(JSON.stringify((await again('GET', '/api/pets')).body)).toContain('Biscuit');
    expect(JSON.stringify((await again('GET', '/api/trips')).body)).toContain('Cornwall');
    const file = await again('GET', `/api/attachments/${attachmentId}/file`);
    expect(file.status).toBe(200);
    expect(file.raw.equals(receipt)).toBe(true);
    // The restored household is still Plus, with the same licence.
    expect(restored.entitlements.edition()).toBe('plus');
    expect(restored.entitlements.licenceText()).toBe(licence);
  });

  it('without the attachments folder the record survives and the missing file fails kindly', async () => {
    const liveDir = tmp();
    const app = await open(liveDir);
    const setup = await app.inject({
      method: 'POST',
      url: '/api/auth/setup',
      payload: { householdName: 'Backup Family', member: { name: 'Alex', pin: TEST_PIN }, locationName: 'Bristol', latitude: 51.45, longitude: -2.59, timezone: 'Europe/London' },
    });
    const cookie = cookieOf(setup);
    const memberId = (setup.json() as { member: { id: string } }).member.id;
    const api = caller(app, cookie);
    app.entitlements.importLicence(plusLicence(), memberId);
    const item = await api<{ id: string }>('POST', '/api/house/items', { name: 'Boiler' });
    const form = upload('house.item', item.body.id, 'receipt.pdf', Buffer.from('%PDF-1.4\nhello'));
    const up = await app.inject({ method: 'POST', url: '/api/attachments', headers: { cookie, ...form.headers }, payload: form.payload });
    const attachmentId = (up.json() as { id: string }[])[0]!.id;

    const restoredDir = tmp();
    const source = new Database(path.join(liveDir, 'hearth.db'), { readonly: true });
    await source.backup(path.join(restoredDir, 'hearth.db'));
    source.close(); // database only: the attachments folder was forgotten

    const restored = await open(restoredDir);
    const login = await restored.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceOnly(cookie) }, payload: { memberId, pin: TEST_PIN } });
    const again = caller(restored, cookieOf(login, deviceOnly(cookie)));
    expect((await again<{ items: unknown[] }>('GET', '/api/house/items')).body.items).toHaveLength(1);
    const file = await restored.inject({ method: 'GET', url: `/api/attachments/${attachmentId}/file`, headers: { cookie: cookieOf(login, deviceOnly(cookie)) } });
    expect(file.statusCode).toBe(404);
  });

  it('starting again on the same data applies nothing twice', async () => {
    const dir = tmp();
    const first = await open(dir);
    await first.close();
    const count = () => {
      const db = new Database(path.join(dir, 'hearth.db'), { readonly: true });
      const n = (db.prepare('SELECT COUNT(*) AS n FROM _migrations').get() as { n: number }).n;
      db.close();
      return n;
    };
    const before = count();
    const second = await open(dir);
    await second.close();
    expect(count()).toBe(before);
    expect(before).toBeGreaterThan(30);
  });
});
