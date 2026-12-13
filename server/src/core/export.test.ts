import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { tarEntryHeader, tarStream, toCsv } from './export.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

/** Read a .tar (ustar + pax path records) into a map of path → bytes. */
function untar(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  let paxPath: string | null = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const str = (a: number, n: number) => h.subarray(a, a + n).toString('utf8').replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12).trim() || '0', 8);
    const type = str(156, 1);
    // Checksum must be right, or tar tools reject the file.
    const stored = parseInt(str(148, 8).trim(), 8);
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]!;
    expect(sum).toBe(stored);
    const prefix = str(345, 155);
    const name = prefix ? `${prefix}/${str(0, 100)}` : str(0, 100);
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8'));
      paxPath = m ? m[1]! : null;
      continue;
    }
    out.set(paxPath ?? name, Buffer.from(data));
    paxPath = null;
  }
  return out;
}

async function download(query = '', cookie = t.cookie) {
  const res = await t.app.inject({ method: 'GET', url: `/api/admin/export${query}`, headers: { cookie } });
  return res;
}

const find = (files: Map<string, Buffer>, suffix: string) => [...files.entries()].find(([p]) => p.endsWith(suffix))?.[1];

describe('household export', () => {
  it('writes a valid tar with long names', async () => {
    const long = `a/${'b'.repeat(120)}/${'c'.repeat(90)}.txt`;
    const veryLong = `x/${'y'.repeat(300)}.txt`;
    const chunks: Buffer[] = [];
    for await (const c of tarStream([
      { path: 'short.txt', data: Buffer.from('hi') },
      { path: long, data: Buffer.from('long') },
      { path: veryLong, data: Buffer.from('very long') },
    ]))
      chunks.push(c);
    const files = untar(Buffer.concat(chunks));
    expect(files.get('short.txt')?.toString()).toBe('hi');
    expect(files.get(long)?.toString()).toBe('long');
    expect(files.get(veryLong)?.toString()).toBe('very long');
    expect(tarEntryHeader('x', 0).length).toBe(512);
  });

  it('CSV cells are quoted and formula-looking text is defused', () => {
    const csv = toCsv([{ a: 'plain', b: 'with, comma', c: '=HYPERLINK("x")', d: -5, e: null }]);
    expect(csv).toContain('plain,"with, comma","\'=HYPERLINK(""x"")",-5,');
  });

  it('exports every record with ids so relationships survive, plus CSVs and a README', async () => {
    const list = (await t.api('POST', '/api/lists', { name: 'Camping kit', type: 'todo' })).body;
    expect(list.id).toBeTruthy();
    const item = (await t.api('POST', `/api/lists/${list.id}/items`, { text: 'Tent pegs' })).body;
    const res = await download();
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/gzip');
    expect(String(res.headers['content-disposition'])).toMatch(/attachment; filename="homewick-export-\d{4}-\d{2}-\d{2}\.tar\.gz"/);
    const files = untar(zlib.gunzipSync(res.rawPayload));
    const doc = JSON.parse(find(files, '/household.json')!.toString());
    expect(doc.format).toBe('homewick-export');
    const lists = doc.tables.lists as { id: string; name: string }[];
    const items = doc.tables.list_items as { id: string; list_id: string; text: string }[];
    expect(lists.find((l) => l.name === 'Camping kit')?.id).toBe(list.id);
    expect(items.find((i) => i.id === item.id)?.list_id).toBe(list.id);
    expect(doc.migrations).toContain('onboarding-001-init');
    expect(doc.household.householdName).toBe('Test Family');
    expect(find(files, '/csv/list_items.csv')!.toString()).toContain('Tent pegs');
    expect(find(files, '/csv/members.csv')!.toString()).toContain('Alex');
    expect(find(files, '/README.txt')!.toString()).toContain('INCLUDING surprise presents');
  });

  it('never exports credentials', async () => {
    const secrets = {
      anthropicApiKey: 'sk-ant-api03-EXPORTSECRET',
      dvlaApiKey: 'dvla-EXPORTSECRET',
      googleClientSecret: 'GOCSPX-EXPORTSECRET',
      homeAssistantToken: 'eyJhbGciOiJIUzI1NiJ9.EXPORTSECRET.sig',
      ticketmasterApiKey: 'tm-EXPORTSECRET',
    };
    t.app.settings.patch({ integrations: secrets } as never);
    // The private calendar link.
    const ical = (await t.api('GET', '/api/calendar/export')).body as { url?: string; token?: string };
    // A secret that someone pasted into a note.
    await t.api('POST', '/api/lists', { name: `Key is ${secrets.dvlaApiKey}`, type: 'todo' });
    await t.addMember({ name: 'Sam', role: 'adult' });
    await t.api('POST', '/api/auth/invites', { memberId: t.admin.id }).catch(() => undefined);
    const files = untar(zlib.gunzipSync((await download()).rawPayload));
    const all = [...files.values()].map((b) => b.toString('utf8')).join('\n');
    expect(all).not.toContain('EXPORTSECRET');
    expect(all).not.toContain('pin_hash');
    expect(all).not.toContain('token_hash');
    expect(all).not.toContain(TEST_PIN === '' ? 'x' : '$scrypt');
    const token = ical.url?.match(/ical\/([^.]+)\.ics/)?.[1] ?? ical.token;
    if (token) expect(all).not.toContain(token);
    const doc = JSON.parse(find(files, '/household.json')!.toString());
    for (const table of ['sessions', 'invites', 'display_links', 'push_subscriptions', 'push_vapid', 'gcal_oauth_states', 'settings']) {
      expect(doc.tables[table]).toBeUndefined();
    }
    expect(doc.household.integrations).toEqual({ dealFeeds: [] });
  });

  it('leaves out Ember conversations and memories, which are private to each person', async () => {
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    const db = t.app.db;
    const now = new Date().toISOString();
    db.prepare('INSERT INTO assistant_conversations (id, member_id, title, preview, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run('c1', kid.member.id, 'PRIVATECHAT', 'PRIVATECHAT', now, now);
    db.prepare("INSERT INTO assistant_messages (id, conversation_id, role, text, created_at) VALUES ('m1', 'c1', 'user', 'PRIVATECHAT message', ?)").run(now);
    db.prepare("INSERT INTO ember_memory (id, scope, member_id, text, created_by, created_at, updated_at) VALUES ('n1', 'personal', ?, 'PRIVATENOTE', ?, ?, ?)").run(t.admin.id, t.admin.id, now, now);
    const files = untar(zlib.gunzipSync((await download()).rawPayload));
    const all = [...files.values()].map((b) => b.toString('utf8')).join('\n');
    expect(all).not.toContain('PRIVATECHAT');
    expect(all).not.toContain('PRIVATENOTE');
  });

  it('includes photos and documents only when asked, with location taken out by default', async () => {
    // Stand in for an uploaded photo and document by writing their rows and files directly.
    const db = t.app.db;
    const now = new Date().toISOString();
    db.prepare(`INSERT INTO albums (id, title, description, date, created_at) VALUES ('alb1', 'Beach', '', NULL, ?)`).run(now);
    db.prepare(`INSERT INTO photos (id, album_id, caption, width, height, created_at, original_ext, original_mime) VALUES ('ph1', 'alb1', 'Sandcastle', 10, 10, ?, 'jpg', 'image/jpeg')`).run(now);
    const pdir = path.join(t.app.config.dataDir, 'photos', 'alb1');
    fs.mkdirSync(pdir, { recursive: true });
    const sharp = (await import('sharp')).default;
    const jpeg = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } })
      .jpeg()
      .withExif({ IFD0: { Make: 'Test' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '51/1 27/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '2/1 35/1 0/1' } } as never)
      .toBuffer();
    fs.writeFileSync(path.join(pdir, 'ph1.original.jpg'), jpeg);
    fs.writeFileSync(path.join(pdir, 'ph1.display.webp'), Buffer.from('display-copy'));
    const cols = (db.prepare('PRAGMA table_info(attachments)').all() as { name: string }[]).map((c) => c.name);
    const docRow: Record<string, unknown> = { id: 'doc1', owner_type: 'house.item', owner_id: 'x', name: 'Boiler manual.pdf', mime: 'application/pdf', size: 9, label: '', has_thumb: 0, uploaded_by: t.admin.id, created_at: now };
    const keys = Object.keys(docRow).filter((k) => cols.includes(k));
    db.prepare(`INSERT INTO attachments (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...keys.map((k) => docRow[k]));
    fs.mkdirSync(path.join(t.app.config.dataDir, 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(t.app.config.dataDir, 'attachments', 'doc1.file'), '%PDF-1.4');

    let files = untar(zlib.gunzipSync((await download()).rawPayload));
    expect([...files.keys()].some((p) => p.includes('/photos/'))).toBe(false);
    expect([...files.keys()].some((p) => p.includes('/documents/'))).toBe(false);

    files = untar(zlib.gunzipSync((await download('?photos=display&documents=1')).rawPayload));
    expect(find(files, '/photos/alb1/ph1.webp')?.toString()).toBe('display-copy');
    expect(find(files, '/documents/doc1/Boiler manual.pdf')?.toString()).toBe('%PDF-1.4');

    const exifr = (await import('exifr')).default;
    expect(await exifr.gps(jpeg)).toBeTruthy();
    files = untar(zlib.gunzipSync((await download('?photos=original')).rawPayload));
    const original = find(files, '/photos/alb1/ph1.jpg')!;
    expect(original).toBeTruthy();
    expect(await exifr.gps(original).catch(() => undefined)).toBeFalsy();

    files = untar(zlib.gunzipSync((await download('?photos=original&keepLocation=1')).rawPayload));
    expect(await exifr.gps(find(files, '/photos/alb1/ph1.jpg')!)).toBeTruthy();
  });

  it('includes surprise presents, because it is the household’s own data', async () => {
    const kid = await t.addMember({ name: 'Kid', role: 'child' });
    const gift = await t.api('POST', '/api/occasions/gifts', { recipient: { type: 'member', id: kid.member.id }, name: 'Secret bike' });
    expect(gift.status, JSON.stringify(gift.body)).toBe(200);
    const files = untar(zlib.gunzipSync((await download()).rawPayload));
    expect(find(files, '/household.json')!.toString()).toContain('Secret bike');
    expect(find(files, '/csv/occasions_gifts.csv')!.toString()).toContain('Secret bike');
    // The child can't download it.
    expect((await download('', kid.cookie)).statusCode).toBe(403);
  });

  it('is admin-only, including the summary, for adults, children, wall displays and the signed-out', async () => {
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    for (const cookie of [adult.cookie, child.cookie]) {
      expect((await download('', cookie)).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'GET', url: '/api/admin/export/summary', headers: { cookie } })).statusCode).toBe(403);
    }
    const display = await displayCookie(t);
    expect((await download('', display)).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/export' })).statusCode).toBe(401);
    const summary = await t.api('GET', '/api/admin/export/summary');
    expect(summary.status).toBe(200);
    expect(summary.body.tables.some((x: { file: string }) => x.file === 'csv/calendar_events.csv')).toBe(true);
    expect((await download('?photos=everything')).statusCode).toBe(400);
  });
});
