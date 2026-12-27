import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, TEST_PIN, type TestApp, downloadExport } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';
import { ATTACHMENT_TABLES } from '../modules/house/index.js';
import { OWNER_TABLES, tarEntryHeader, tarStream, toCsv } from './export.js';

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
  return downloadExport(t.app, cookie, query);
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
    // Files are exported with the record they hang off.
    db.prepare(`INSERT INTO house_items (id, name, created_at, updated_at) VALUES ('x', 'Boiler', ?, ?)`).run(now, now);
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

describe('household export: what belongs to one person stays with them', () => {
  const doc = async (cookie = t.cookie) => {
    const res = await downloadExport(t.app, cookie);
    expect(res.statusCode).toBe(200);
    const files = untar(zlib.gunzipSync(res.rawPayload));
    return { files, json: JSON.parse(find(files, '/household.json')!.toString()) as { tables: Record<string, Record<string, unknown>[]> }, text: zlib.gunzipSync(res.rawPayload).toString('utf8') };
  };

  it('needs the admin’s PIN, and a ticket works once and only for them', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/admin/export', headers: { cookie: t.cookie } })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'POST', url: '/api/admin/export/ticket', headers: { cookie: t.cookie }, payload: {} })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await t.app.inject({ method: 'POST', url: '/api/admin/export/ticket', headers: { cookie: t.cookie }, payload: { parentPin: '000000' } })).statusCode).toBeGreaterThanOrEqual(400);
    const asked = await t.app.inject({ method: 'POST', url: '/api/admin/export/ticket', headers: { cookie: t.cookie }, payload: { parentPin: TEST_PIN } });
    const { ticket } = asked.json() as { ticket: string };
    // Another admin cannot use it.
    const other = await t.addMember({ name: 'Second admin', role: 'admin' });
    expect((await t.app.inject({ method: 'GET', url: `/api/admin/export?ticket=${ticket}`, headers: { cookie: other.cookie } })).statusCode).toBe(403);
    // Trying it spent it.
    expect((await t.app.inject({ method: 'GET', url: `/api/admin/export?ticket=${ticket}`, headers: { cookie: t.cookie } })).statusCode).toBe(403);
    const again = (await t.app.inject({ method: 'POST', url: '/api/admin/export/ticket', headers: { cookie: t.cookie }, payload: { parentPin: TEST_PIN } })).json() as { ticket: string };
    expect((await t.app.inject({ method: 'GET', url: `/api/admin/export?ticket=${again.ticket}`, headers: { cookie: t.cookie } })).statusCode).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: `/api/admin/export?ticket=${again.ticket}`, headers: { cookie: t.cookie } })).statusCode).toBe(403);
  });

  it('leaves out another grown-up’s private album and private spending, and keeps the admin’s own', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const now = new Date().toISOString();
    const album = t.app.db.prepare("INSERT INTO albums (id, title, description, date, event_id, cover_photo_id, created_by, created_at, private, private_to, keep_location) VALUES (?, ?, '', NULL, NULL, NULL, ?, ?, ?, ?, 0)");
    album.run('alb-sam', 'Sam only: surprise party plans', sam.member.id, now, 1, sam.member.id);
    album.run('alb-mine', 'Admin only: my album', t.admin.id, now, 1, t.admin.id);
    album.run('alb-all', 'Everyone: summer', sam.member.id, now, 0, null);
    const photo = t.app.db.prepare("INSERT INTO photos (id, album_id, caption, width, height, taken_at, favorite, uploaded_by, created_at, original_ext, original_mime, bytes) VALUES (?, ?, ?, 10, 10, NULL, 0, ?, ?, 'jpg', 'image/jpeg', 10)");
    photo.run('ph-sam', 'alb-sam', 'Sam private caption', sam.member.id, now);
    photo.run('ph-all', 'alb-all', 'Beach day', sam.member.id, now);
    const spend = t.app.db.prepare('INSERT INTO money_spends (id, date, amount_pence, category, member_id, note, created_at, created_by, private) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)');
    spend.run('sp-sam', '2026-12-01', 4500, 'gifts', 'Sam private spend note', now, sam.member.id, 1);
    spend.run('sp-mine', '2026-12-01', 1200, 'gifts', 'Admin private spend note', now, t.admin.id, 1);
    spend.run('sp-open', '2026-12-01', 900, 'food', 'Shared spend note', now, sam.member.id, 0);

    const { json, text } = await doc();
    expect(json.tables.albums!.map((a) => a.id).sort()).toEqual(['alb-all', 'alb-mine']);
    expect(json.tables.photos!.map((p) => p.id)).toEqual(['ph-all']);
    expect(json.tables.money_spends!.map((r) => r.id).sort()).toEqual(['sp-mine', 'sp-open']);
    for (const hidden of ['surprise party plans', 'Sam private caption', 'Sam private spend note']) expect(text).not.toContain(hidden);
    // With photos asked for, the private album's files are not there either.
    const withPhotos = await downloadExport(t.app, t.cookie, '?photos=display');
    expect([...untar(zlib.gunzipSync(withPhotos.rawPayload)).keys()].some((k) => k.includes('alb-sam'))).toBe(false);
  });

  it('leaves out what Ember knows about each person, unshared plans, notifications, medicine history and device records', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const now = new Date().toISOString();
    const db = t.app.db;
    db.prepare("INSERT INTO planner_taste (member_id, explicit, learning, paused_until, reset_at, onboarded, temporary, updated_at) VALUES (?, ?, 1, NULL, NULL, 1, '{}', ?)").run(sam.member.id, JSON.stringify({ interests: ['secret-hobby-topic'] }), now);
    db.prepare("INSERT INTO planner_taste_topics (member_id, topic, pinned, forgotten_at, strength) VALUES (?, 'learned-topic-xyz', 0, NULL, 3)").run(sam.member.id);
    const plan = db.prepare("INSERT INTO planner_plans (id, owner_id, status, title, plan_date, version, request, body, shared_with, private, event_id, confirmed_version, confirmed_option, created_at, updated_at) VALUES (?, ?, 'draft', ?, '2027-01-09', 1, '{}', '{}', ?, 0, NULL, NULL, NULL, ?, ?)");
    plan.run('plan-sam-draft', sam.member.id, 'Sam unshared anniversary draft', '[]', now, now);
    plan.run('plan-sam-shared', sam.member.id, 'Shared family Saturday', JSON.stringify([t.admin.id]), now, now);
    plan.run('plan-mine', t.admin.id, 'Admin own draft', '[]', now, now);
    db.prepare("INSERT INTO notifications (id, member_id, kind, title, body, url, dedupe_key, created_at, read_at) VALUES ('n1', ?, 'medicine', 'Time for Sertraline', '50 mg', '', NULL, ?, NULL)").run(sam.member.id, now);
    db.prepare("INSERT INTO platform_activity (id, at, member_id, via_display, module, action, record_type, record_id, summary, changes, url, admin_only, adult_only, hidden_from, member_ids, former_member) VALUES ('act-med', ?, ?, 0, 'medicines', 'took', 'medicines.dose', 'd1', 'took Sertraline 50 mg', '[]', NULL, 0, 0, '[]', '[]', 0)").run(now, sam.member.id);
    db.prepare("INSERT INTO platform_activity (id, at, member_id, via_display, module, action, record_type, record_id, summary, changes, url, admin_only, adult_only, hidden_from, member_ids, former_member) VALUES ('act-list', ?, ?, 0, 'lists', 'created', 'lists.item', 'i1', 'added milk to Shopping', '[]', NULL, 0, 0, '[]', '[]', 0)").run(now, sam.member.id);

    const { json, text } = await doc();
    for (const table of ['planner_taste', 'planner_taste_topics', 'planner_signals', 'planner_votes', 'planner_feedback', 'planner_places', 'notifications', 'notification_deliveries', 'devices']) expect(json.tables[table], table).toBeUndefined();
    expect(json.tables.planner_plans!.map((p) => p.id).sort()).toEqual(['plan-mine', 'plan-sam-shared']);
    expect(json.tables.platform_activity!.map((a) => a.id)).toContain('act-list');
    expect(json.tables.platform_activity!.map((a) => a.id)).not.toContain('act-med');
    for (const hidden of ['secret-hobby-topic', 'learned-topic-xyz', 'unshared anniversary draft', 'Sertraline', 'pair_code_hash', 'request_hash']) expect(text).not.toContain(hidden);
  });
});

describe('household export: what it leaves out, and what it says it left out', () => {
  const read = async (query = '') => {
    const res = await downloadExport(t.app, t.cookie, query);
    expect(res.statusCode).toBe(200);
    const raw = zlib.gunzipSync(res.rawPayload);
    const files = untar(raw);
    const json = JSON.parse(find(files, '/household.json')!.toString()) as {
      household: { integrations: { dealFeeds: string[] } };
      tables: Record<string, Record<string, unknown>[]>;
    };
    return { files, json, readme: find(files, '/README.txt')!.toString(), text: raw.toString('utf8') };
  };
  const insert = (table: string, row: Record<string, unknown>) =>
    t.app.db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map(() => '?').join(',')})`).run(...Object.values(row));
  const now = () => new Date().toISOString();

  it('keeps each person’s saved offers, Discover choices and location sharing to themselves', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    insert('discover_offers', { id: 'of1', uid: 'u1', source_id: 'manual', source_key: 'k1', origin: 'household', title: 'Zoo tickets', first_seen_at: now(), updated_at: now() });
    for (const member_id of [t.admin.id, sam.member.id]) {
      insert('discover_offer_marks', { offer_id: 'of1', member_id, saved: 1 });
      t.app.db.prepare('INSERT OR REPLACE INTO location_prefs (member_id, sharing, updated_at) VALUES (?, 0, ?)').run(member_id, now());
      t.app.db.prepare('INSERT OR REPLACE INTO location_own_say (member_id, created_at) VALUES (?, ?)').run(member_id, now());
      insert('discover_prefs', { scope: `member:${member_id}`, value: '{}' });
    }
    insert('discover_prefs', { scope: 'household', value: '{}' });
    const { json } = await read();
    expect(json.tables.discover_offers).toHaveLength(1);
    for (const table of ['discover_offer_marks', 'location_prefs', 'location_own_say']) expect(json.tables[table]!.map((r) => r.member_id), table).toEqual([t.admin.id]);
    expect(json.tables.discover_prefs!.map((r) => r.scope).sort()).toEqual(['household', `member:${t.admin.id}`]);
  });

  it('drops the title and town of a counted outing whose plan is not this person’s to see', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const plan = (id: string, shared: string[]) =>
      insert('planner_plans', { id, owner_id: sam.member.id, status: 'draft', title: id, plan_date: '2027-01-09', version: 1, request: '{}', body: '{}', shared_with: JSON.stringify(shared), private: 0, created_at: now(), updated_at: now() });
    plan('plan-kept-back', []);
    plan('plan-with-admin', [t.admin.id]);
    insert('planner_challenges', { id: 'ch1', template: 'custom', title: 'Outings', scope: 'household', owner_id: sam.member.id, target: 5, start_date: '2027-01-01', created_at: now() });
    const entry = (id: string, plan_id: string, title: string, town: string) => insert('planner_challenge_entries', { id, challenge_id: 'ch1', title, date: '2027-01-09', source: 'outing', plan_id, town, created_at: now() });
    entry('e1', 'plan-kept-back', 'Quiet afternoon at the spa', 'Quietville');
    entry('e2', 'plan-with-admin', 'Walk by the river', 'Riverton');
    const { json, text } = await read();
    const entries = new Map(json.tables.planner_challenge_entries!.map((e) => [e.id, e]));
    expect(entries.get('e1')).toMatchObject({ title: 'An outing', town: null });
    expect(entries.get('e2')).toMatchObject({ title: 'Walk by the river', town: 'Riverton' });
    for (const hidden of ['Quiet afternoon', 'Quietville']) expect(text).not.toContain(hidden);
  });

  it('shows when a place reminder fired only where the app would', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    insert('places', { id: 'pl1', name: 'Gym', latitude: 51.4, longitude: -2.6, created_at: now() });
    const reminder = (id: string, member_id: string) =>
      insert('place_reminders', { id, member_id, place_id: 'pl1', trigger_on: 'arrive', text: id, repeats: 0, active: 0, last_fired_at: '2026-12-01T09:30:00.000Z', created_by: t.admin.id, created_at: now() });
    reminder('for-sam', sam.member.id);
    reminder('for-me', t.admin.id);
    const { json } = await read();
    const rows = new Map(json.tables.place_reminders!.map((r) => [r.id, r]));
    expect(rows.get('for-sam')).toMatchObject({ last_fired_at: null, active: 1 });
    expect(rows.get('for-me')).toMatchObject({ last_fired_at: '2026-12-01T09:30:00.000Z', active: 0 });
  });

  it('leaves out the files of a record that is gone, and their history where it was hidden from this person', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    insert('attachments', { id: 'doc-gone', owner_type: 'money.expense', owner_id: 'deleted-expense', name: 'Ring receipt.pdf', mime: 'application/pdf', size: 8, uploaded_by: sam.member.id, created_at: now() });
    const dir = path.join(t.app.config.dataDir, 'attachments');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'doc-gone.file'), 'RECEIPT!');
    const line = (id: string, record_id: string, summary: string) =>
      insert('platform_activity', { id, at: now(), module: 'attachments', action: 'added', record_type: 'attachments.file', record_id, summary, hidden_from: JSON.stringify([t.admin.id]) });
    line('act-gone', 'doc-gone', 'added “Ring receipt.pdf”');
    line('act-deleted', 'doc-deleted', 'deleted “Necklace receipt.pdf”');
    const { files, json, text } = await read('?documents=1');
    expect([...files.keys()].filter((k) => k.includes('/documents/'))).toEqual([]);
    expect(json.tables.attachments).toEqual([]);
    for (const hidden of ['Ring receipt', 'Necklace receipt', 'RECEIPT!']) expect(text).not.toContain(hidden);
    expect((await t.api('GET', '/api/admin/export/summary')).body.documents.count).toBe(0);
  });

  it('knows the table behind every kind of file owner', () => {
    for (const [type, table] of Object.entries({ ...OWNER_TABLES, ...ATTACHMENT_TABLES })) {
      expect(OWNER_TABLES[type], type).toBe(table);
      expect(() => t.app.db.prepare(`SELECT id FROM ${table}`).all(), table).not.toThrow();
    }
  });

  it('keeps calendar and deal feed addresses out, wherever they are stored', async () => {
    const feed = 'https://calendars.example.org/private/abc123.ics';
    const deals = 'https://deals.example.org/feed?key=s3cr3tpart';
    expect((await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [deals] })).status).toBe(200);
    t.app.db.prepare("INSERT OR REPLACE INTO discover_sources (id, config, cursor) VALUES ('icsfeeds', ?, ?)").run(JSON.stringify([feed.replace('https:', 'webcal:')]), JSON.stringify({ v: 1, feeds: { [feed]: { items: [] } } }));
    insert('discover_events', { id: 'ev1', title: 'Club night', uid: 'u-ev1', start_utc: '2027-01-09T19:00:00.000Z', start_date: '2027-01-09', end_date: '2027-01-09', all_day: 0, url: feed, first_seen_at: now(), updated_at: now() });
    const { json, text } = await read();
    expect(json.household.integrations.dealFeeds).toEqual(['https://deals.example.org/… (full address not exported: it may be private)']);
    expect(json.tables.discover_events![0]!.url).toBe('https://calendars.example.org/… (full address not exported: it may be private)');
    for (const hidden of ['abc123', 's3cr3tpart']) expect(text).not.toContain(hidden);
  });

  it('marks formula-looking text after a semicolon, a tab or leading space in the spreadsheets', () => {
    const csv = toCsv([{ a: 'x;=1+1', b: 'y\t@SUM(1)', c: '  =1+1', d: '\n+2', e: 'milk; eggs', f: -5 }]);
    expect(csv.split('\r\n')[1]).toBe('x;\'=1+1,y\t\'@SUM(1),\'  =1+1,"\'\n+2",milk; eggs,-5');
  });

  it('keeps ordinary writing with a semicolon as it is, and still marks a formula after one', () => {
    const cell = (a: string) => toCsv([{ a }]).split('\r\n')[1];
    for (const text of ['See you Friday ;-)', 'balance; -20 to pay', 'shop; - milk', 'ring; +44 7700 900000', 'love;\t-- Mum', 'out; - back (about six)']) expect(cell(text), text).toBe(text);
    for (const [before, after] of [["x;+cmd|' /C calc'!A0", "x;'+cmd|' /C calc'!A0"], ['x; -2 + 3+SUM(A1)', "x; '-2 + 3+SUM(A1)"], ['x;-(1+1)', "x;'-(1+1)"], ['x;-A1&LINK(1)', "x;'-A1&LINK(1)"]]) {
      expect(cell(before!), before).toBe(after);
    }
  });

  it('counts on the Export page what the download will hold', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    insert('albums', { id: 'alb-sam', title: 'Sam only', created_at: now(), private: 1, private_to: sam.member.id });
    insert('albums', { id: 'alb-all', title: 'Everyone', created_at: now() });
    for (const [id, album_id] of [['ph-sam', 'alb-sam'], ['ph-all', 'alb-all']]) insert('photos', { id, album_id, width: 1, height: 1, created_at: now(), original_ext: 'jpg', original_mime: 'image/jpeg' });
    insert('money_spends', { id: 'sp-sam', date: '2026-12-01', amount_pence: 100, category: 'gifts', created_at: now(), created_by: sam.member.id, private: 1 });
    const summary = (await t.api('GET', '/api/admin/export/summary')).body as { tables: { file: string; rows: number }[]; photos: { count: number } };
    const rows = new Map(summary.tables.map((x) => [x.file, x.rows]));
    expect(summary.photos.count).toBe(1);
    expect([rows.get('csv/albums.csv'), rows.get('csv/photos.csv'), rows.get('csv/money_spends.csv')]).toEqual([1, 1, 0]);
  });

  it('names in the README the photos and documents it could not read', async () => {
    insert('albums', { id: 'alb1', title: 'Beach', created_at: now() });
    insert('photos', { id: 'ph1', album_id: 'alb1', width: 1, height: 1, created_at: now(), original_ext: 'jpg', original_mime: 'image/jpeg' });
    insert('house_items', { id: 'it1', name: 'Boiler', created_at: now(), updated_at: now() });
    insert('attachments', { id: 'doc1', owner_type: 'house.item', owner_id: 'it1', name: 'Manual.pdf', mime: 'application/pdf', size: 1, created_at: now() });
    for (const [query, photo] of [['?photos=original&documents=1', 'photos/alb1/ph1.jpg'], ['?photos=display&documents=1', 'photos/alb1/ph1.webp']]) {
      const { readme } = await read(query);
      expect(readme).toContain("Files left out because they couldn't be read or cleaned:");
      expect(readme).toContain(`  ${photo}\n`);
      expect(readme).toContain('  documents/doc1\n');
    }
  });
});
