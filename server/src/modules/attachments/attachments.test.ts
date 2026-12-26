import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment } from '@homewick/shared';
import { createTestApp as createBareApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { realRecord } from '../../test/records.js';
import { contentDisposition, extensionOf, MAX_NAME_LENGTH, nameForMessage, sanitiseName, withExtension } from './names.js';
import { isAdultOnly } from './index.js';

/** Files only hang off records of an area that has registered itself: these tests use a made-up area, "demo". */
async function createTestApp(): Promise<TestApp> {
  const made = await createBareApp();
  made.app.services.attachments!.guard!('demo.', () => true);
  return made;
}

/* ───────────────────────────── Fixtures ───────────────────────────── */

const blank = (width: number, height: number, color = '#c0392b') => sharp({ create: { width, height, channels: 3, background: color } });
const png = (w = 40, h = 30) => blank(w, h).png().toBuffer();
const jpeg = (w = 40, h = 30) => blank(w, h).jpeg().toBuffer();
const webp = (w = 40, h = 30) => blank(w, h).webp().toBuffer();
const gif = (w = 40, h = 30) => blank(w, h).gif().toBuffer();

/** A JPEG stored sideways (80×60) with EXIF orientation 6 — a 60×80 portrait once turned the right way up. */
const sidewaysJpeg = () => blank(80, 60, '#0000ff').withMetadata({ orientation: 6 }).jpeg().toBuffer();

const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
  'latin1',
);
/** One stored zip entry (local file header + data): enough of a container for the type check. */
function zipEntry(name: string, data: string): Buffer {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(name.length, 26);
  head.writeUInt32LE(data.length, 18);
  head.writeUInt32LE(data.length, 22);
  return Buffer.concat([head, Buffer.from(name, 'latin1'), Buffer.from(data, 'latin1')]);
}
/** A plain zip archive (no document inside). */
const ZIP = Buffer.concat([zipEntry('stuff/readme.txt', 'hello'), Buffer.alloc(32, 1)]);
/** Office 2007+ (docx, xlsx, pptx): a zip with a [Content_Types].xml part. */
const OOXML = Buffer.concat([zipEntry('[Content_Types].xml', '<?xml version="1.0"?><Types/>'), zipEntry('word/document.xml', '<w:document/>')]);
/** OpenDocument: a zip whose first entry is "mimetype". */
const ODT = Buffer.concat([zipEntry('mimetype', 'application/vnd.oasis.opendocument.text'), zipEntry('content.xml', '<office:document/>')]);
/** A .docx carrying a macro project. */
const MACRO_DOCX = Buffer.concat([OOXML, zipEntry('word/vbaProject.bin', 'macro')]);
const OLE = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(64, 1)]);
const HTML = Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>');
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>');

interface UploadFile {
  name: string;
  type?: string;
  data: Buffer;
  field?: string;
}

function multipart(fields: [string, string][], files: UploadFile[], filesFirst = false) {
  const boundary = `----hearth-test-${Math.random().toString(36).slice(2)}`;
  const fieldChunks = fields.map(([name, value]) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  const fileChunks = files.flatMap((f) => [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${f.field ?? 'file'}"; filename="${f.name}"\r\nContent-Type: ${f.type ?? 'application/octet-stream'}\r\n\r\n`),
    f.data,
    Buffer.from('\r\n'),
  ]);
  const chunks = filesFirst ? [...fileChunks, ...fieldChunks] : [...fieldChunks, ...fileChunks];
  return { payload: Buffer.concat([...chunks, Buffer.from(`--${boundary}--\r\n`)]), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

interface UploadOpts {
  ownerType?: string;
  ownerId?: string;
  label?: string;
  cookie?: string;
  filesFirst?: boolean;
  /** Replace the form fields entirely. */
  fields?: [string, string][];
}

async function upload(t: TestApp, files: UploadFile[], o: UploadOpts = {}) {
  const fields: [string, string][] = o.fields ?? [
    ['ownerType', o.ownerType ?? 'demo.record'],
    ['ownerId', o.ownerId ?? 'rec1'],
    ...(o.label !== undefined ? ([['label', o.label]] as [string, string][]) : []),
  ];
  const { payload, headers } = multipart(fields, files, o.filesFirst);
  const res = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie: o.cookie ?? t.cookie } });
  return { status: res.statusCode, body: res.json() as any, headers: res.headers };
}

const as = (t: TestApp, cookie: string | null, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload ? { payload } : {}) });

const listUrl = (ownerType: string, ownerId: string) => `/api/attachments?ownerType=${encodeURIComponent(ownerType)}&ownerId=${encodeURIComponent(ownerId)}`;
const list = async (t: TestApp, ownerType = 'demo.record', ownerId = 'rec1') => (await t.api<Attachment[]>('GET', listUrl(ownerType, ownerId))).body;

const storeDir = (t: TestApp) => path.join(t.app.config.dataDir, 'attachments');
const storedFiles = (t: TestApp) =>
  fs.existsSync(storeDir(t))
    ? fs
        .readdirSync(storeDir(t))
        .filter((f) => f !== '.tmp')
        .sort()
    : [];
const tmpFiles = (t: TestApp) => (fs.existsSync(path.join(storeDir(t), '.tmp')) ? fs.readdirSync(path.join(storeDir(t), '.tmp')) : []);

/** Every file anywhere under the data dir, relative paths. */
function walk(dir: string, base = dir): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? walk(full, base) : [path.relative(base, full)];
  });
}

/** A signed-in wall display. */
async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

/* ───────────────────────────── Names (unit) ───────────────────────────── */

describe('attachments: file names', () => {
  it('keeps only the last path segment', () => {
    expect(sanitiseName('../../etc/passwd')).toBe('passwd');
    expect(sanitiseName('..\\..\\windows\\system32\\config.txt')).toBe('config.txt');
    expect(sanitiseName('/var/data/hearth.db')).toBe('hearth.db');
    expect(sanitiseName('C:\\Users\\sam\\Boiler receipt.pdf')).toBe('Boiler receipt.pdf');
    expect(sanitiseName('..')).toBe('');
    expect(sanitiseName('../')).toBe('');
    expect(sanitiseName('./.')).toBe('');
  });

  it('removes control, invisible and awkward characters', () => {
    expect(sanitiseName('rece\u0000ipt\r\n.pdf')).toBe('receipt.pdf');
    expect(sanitiseName('  lots   of\tspace .txt ')).toBe('lots of space .txt');
    expect(sanitiseName('what?<is>:"this"|*.png')).toBe('what is this .png');
    // Right-to-left override, used to make "…exe.gpj" read as "…jpg.exe" backwards.
    expect(sanitiseName('holiday\u202egpj.exe')).toBe('holidaygpj.exe');
    expect(sanitiseName('.htaccess')).toBe('htaccess');
    expect(sanitiseName('...hidden.txt...')).toBe('hidden.txt');
    expect(sanitiseName(undefined)).toBe('');
    expect(sanitiseName(42)).toBe('');
  });

  it('keeps accents and emoji, and caps the length without losing the extension', () => {
    expect(sanitiseName('Reçu café ☕.pdf')).toBe('Reçu café ☕.pdf');
    const long = sanitiseName(`${'a'.repeat(300)}.pdf`);
    expect(Array.from(long).length).toBe(MAX_NAME_LENGTH);
    expect(long.endsWith('.pdf')).toBe(true);
  });

  it('reads a very long name in one go, keeping its start and its extension', () => {
    const from = performance.now();
    for (let i = 0; i < 20; i++) expect(sanitiseName(`a${'.'.repeat(80_000)}b`)).toMatch(/^a\.+b$/);
    expect(performance.now() - from).toBeLessThan(2000);
    const long = sanitiseName(`Boiler ${'receipt '.repeat(2000)}2026.pdf`);
    expect([long.startsWith('Boiler receipt'), long.endsWith('.pdf'), Array.from(long).length]).toEqual([true, true, MAX_NAME_LENGTH]);
    // No emoji is cut in half.
    expect(() => encodeURIComponent(sanitiseName(`${'\u200b'.repeat(379)}a${'😀'.repeat(600)}`))).not.toThrow();
    expect(sanitiseName('trailing. . .')).toBe('trailing');
  });

  it('adds the right extension only when it is missing', () => {
    expect(extensionOf('Photo.JPG')).toBe('jpg');
    expect(extensionOf('no extension')).toBe('');
    expect(withExtension('Photo.JPG', ['jpg', 'jpeg'])).toBe('Photo.JPG');
    expect(withExtension('Boiler receipt', ['pdf'])).toBe('Boiler receipt.pdf');
    expect(withExtension('invoice.html', ['png'])).toBe('invoice.html.png');
    expect(withExtension('', ['png'])).toBe('File.png');
    const capped = withExtension('b'.repeat(MAX_NAME_LENGTH), ['pdf']);
    expect(capped.length).toBe(MAX_NAME_LENGTH);
    expect(capped.endsWith('.pdf')).toBe(true);
  });

  it('builds a header-safe Content-Disposition', () => {
    expect(contentDisposition('inline', 'Boiler receipt.pdf')).toBe(`inline; filename="Boiler receipt.pdf"; filename*=UTF-8''Boiler%20receipt.pdf`);
    const tricky = contentDisposition('attachment', 'a"b\\c\r\nSet-Cookie: x=1;%0d.txt');
    expect(tricky).not.toMatch(/[\r\n]/);
    expect(tricky.startsWith('attachment; filename="')).toBe(true);
    // Exactly the two quotes that wrap the ASCII name.
    expect(tricky.match(/"/g)).toHaveLength(2);
    expect(contentDisposition('inline', 'Reçu café.pdf')).toBe(`inline; filename="Re_u caf_.pdf"; filename*=UTF-8''Re%C3%A7u%20caf%C3%A9.pdf`);
  });

  it('quotes names safely in messages', () => {
    expect(nameForMessage('../x"y.exe')).toBe('"x y.exe"');
    expect(nameForMessage('')).toBe('That file');
  });

  it('knows which owner types are for grown-ups', () => {
    for (const type of ['house.item', 'money.bill', 'vehicles.service', 'renewals.renewal']) expect(isAdultOnly(type)).toBe(true);
    // Paperwork that shows prices, in areas children otherwise use.
    for (const type of ['trips.booking', 'pets.appointment', 'pets.insurance']) expect(isAdultOnly(type)).toBe(true);
    for (const type of ['pets.record', 'pets.pet', 'trips.trip', 'meals.recipe', 'household.thing', 'moneybox.jar']) expect(isAdultOnly(type)).toBe(false);
  });
});

/* ───────────────────────────── Upload, list, serve ───────────────────────────── */

describe('attachments: sending the same upload again', () => {
  it('adds the file once', async () => {
    const t = await createTestApp();
    const { payload, headers } = multipart(
      [
        ['ownerType', 'demo.record'],
        ['ownerId', 'repeat'],
      ],
      [{ name: 'ticket.pdf', data: PDF }],
    );
    const send = () => t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie: t.cookie, 'x-homewick-request-id': 'req-dddddddddddddddd' } });
    const first = await send();
    const again = await send();
    expect(again.statusCode).toBe(first.statusCode);
    expect(again.json()).toEqual(first.json());
    expect(await list(t, 'demo.record', 'repeat')).toHaveLength(1);
    await t.close();
  });
});

describe('attachments: upload, list, rename, delete', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => vi.restoreAllMocks());

  it('needs a session', async () => {
    expect((await as(t, null, 'GET', listUrl('demo.record', 'rec1'))).statusCode).toBe(401);
    const { payload, headers } = multipart(
      [
        ['ownerType', 'demo.record'],
        ['ownerId', 'rec1'],
      ],
      [{ name: 'a.png', data: await png() }],
    );
    expect((await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers })).statusCode).toBe(401);
  });

  it('starts empty', async () => {
    expect(await list(t)).toEqual([]);
    expect(t.app.services.attachments!.count('demo.record', 'rec1')).toBe(0);
  });

  it('uploads a picture and a PDF in one go and lists them in order', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await upload(
      t,
      [
        { name: 'Vaccination card.png', type: 'image/png', data: await png(800, 600) },
        { name: 'Insurance.pdf', type: 'application/pdf', data: PDF },
      ],
      { label: '  Vet  ' },
    );
    expect(res.status).toBe(200);
    expect(publish).toHaveBeenCalledWith('attachments');
    const [pic, pdf] = res.body as Attachment[];
    expect(pic).toMatchObject({
      ownerType: 'demo.record',
      ownerId: 'rec1',
      name: 'Vaccination card.png',
      mime: 'image/png',
      label: 'Vet',
      uploadedBy: t.admin.id,
      url: `/api/attachments/${pic.id}/file`,
      thumbUrl: `/api/attachments/${pic.id}/thumb`,
    });
    expect(pic.size).toBeGreaterThan(0);
    expect(new Date(pic.createdAt).toISOString()).toBe(pic.createdAt);
    expect(pdf).toMatchObject({ name: 'Insurance.pdf', mime: 'application/pdf', size: PDF.length, label: 'Vet', thumbUrl: null, url: `/api/attachments/${pdf.id}/file` });

    expect(await list(t)).toEqual([pic, pdf]);
    expect(t.app.services.attachments!.count('demo.record', 'rec1')).toBe(2);
    // Other records see nothing of it.
    expect(await list(t, 'demo.record', 'rec2')).toEqual([]);
    expect(await list(t, 'demo.other', 'rec1')).toEqual([]);

    // On disk: ids only, no names, nothing left in the temp folder.
    expect(storedFiles(t)).toEqual([`${pdf.id}.file`, `${pic.id}.file`, `${pic.id}.thumb.jpg`].sort());
    expect(tmpFiles(t)).toEqual([]);
  });

  it('serves pictures and PDFs in the browser, with safe headers', async () => {
    const [pic, pdf] = await list(t);
    const img = await as(t, t.cookie, 'GET', pic.url);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect(img.headers['x-content-type-options']).toBe('nosniff');
    expect(img.headers['cache-control']).toMatch(/^private\b/);
    expect(img.headers['content-disposition']).toBe(`inline; filename="Vaccination card.png"; filename*=UTF-8''Vaccination%20card.png`);
    expect(Number(img.headers['content-length'])).toBe(pic.size);
    expect((await sharp(img.rawPayload).metadata()).width).toBe(800);

    const doc = await as(t, t.cookie, 'GET', pdf.url);
    expect(doc.statusCode).toBe(200);
    expect(doc.headers['content-type']).toBe('application/pdf');
    expect(doc.headers['x-content-type-options']).toBe('nosniff');
    expect(doc.headers['content-disposition']).toMatch(/^inline; filename="Insurance\.pdf"/);
    expect(doc.rawPayload.equals(PDF)).toBe(true);

    // ?download=1 always saves instead of showing.
    for (const a of [pic, pdf]) {
      const dl = await as(t, t.cookie, 'GET', `${a.url}?download=1`);
      expect(dl.statusCode).toBe(200);
      expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="/);
    }

    // Not signed in: nothing.
    expect((await as(t, null, 'GET', pic.url)).statusCode).toBe(401);
    expect((await as(t, null, 'GET', pic.thumbUrl!)).statusCode).toBe(401);
  });

  it('revalidates with an ETag rather than sending the file again', async () => {
    const [pic] = await list(t);
    const first = await as(t, t.cookie, 'GET', pic.url);
    const etag = first.headers.etag as string;
    expect(etag).toBeTruthy();
    const again = await t.app.inject({ method: 'GET', url: pic.url, headers: { cookie: t.cookie, 'if-none-match': etag } });
    expect(again.statusCode).toBe(304);
    expect(again.rawPayload.length).toBe(0);
  });

  it('makes a small JPEG thumbnail for pictures and none for documents', async () => {
    const [pic, pdf] = await list(t);
    const thumb = await as(t, t.cookie, 'GET', pic.thumbUrl!);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.headers['content-type']).toBe('image/jpeg');
    expect(thumb.headers['x-content-type-options']).toBe('nosniff');
    expect(thumb.headers['cache-control']).toMatch(/^private\b/);
    const meta = await sharp(thumb.rawPayload).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(480);
    expect(meta.height).toBe(360);

    expect((await as(t, t.cookie, 'GET', `/api/attachments/${pdf.id}/thumb`)).statusCode).toBe(404);
  });

  it('turns a sideways phone photo the right way up in its thumbnail, and never enlarges', async () => {
    const res = await upload(t, [{ name: 'IMG_0001.jpg', type: 'image/jpeg', data: await sidewaysJpeg() }], { ownerId: 'rotated' });
    expect(res.status).toBe(200);
    const [a] = res.body as Attachment[];
    const meta = await sharp((await as(t, t.cookie, 'GET', a.thumbUrl!)).rawPayload).metadata();
    expect([meta.width, meta.height]).toEqual([60, 80]);
    expect(meta.orientation ?? 1).toBe(1);
  });

  it('accepts the fields after the files too', async () => {
    const res = await upload(t, [{ name: 'late.png', data: await png() }], { ownerId: 'late', filesFirst: true, label: 'Receipt' });
    expect(res.status).toBe(200);
    expect(res.body[0]).toMatchObject({ ownerId: 'late', label: 'Receipt', name: 'late.png' });
  });

  it('ignores file parts in other fields', async () => {
    const res = await upload(
      t,
      [
        { name: 'other.png', data: await png(), field: 'photos' },
        { name: 'mine.png', data: await png() },
      ],
      { ownerId: 'fields' },
    );
    expect(res.status).toBe(200);
    expect((res.body as Attachment[]).map((a) => a.name)).toEqual(['mine.png']);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('renames and relabels, keeping an extension that matches the file', async () => {
    const [pic, pdf] = await list(t);
    const publish = vi.spyOn(t.app.bus, 'publish');

    const renamed = await t.api<Attachment>('PATCH', `/api/attachments/${pic.id}`, { name: '  Rex — jabs 2026  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body).toMatchObject({ id: pic.id, name: 'Rex — jabs 2026.png', label: 'Vet' });
    expect(publish).toHaveBeenCalledWith('attachments');

    // A different extension cannot turn a picture into something else.
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pic.id}`, { name: 'jabs.html' })).body.name).toBe('jabs.html.png');
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pic.id}`, { name: 'Jabs.PNG' })).body.name).toBe('Jabs.PNG');
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pdf.id}`, { name: 'Policy' })).body.name).toBe('Policy.pdf');

    const relabelled = await t.api<Attachment>('PATCH', `/api/attachments/${pdf.id}`, { label: ' Policy   schedule ' });
    expect(relabelled.body).toMatchObject({ name: 'Policy.pdf', label: 'Policy schedule' });
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pdf.id}`, { label: null })).body.label).toBeNull();
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pdf.id}`, { label: 'x' })).body.label).toBe('x');
    expect((await t.api<Attachment>('PATCH', `/api/attachments/${pdf.id}`, { label: '   ' })).body.label).toBeNull();

    // The new name is what a download is called.
    const dl = await as(t, t.cookie, 'GET', `${pdf.url}?download=1`);
    expect(dl.headers['content-disposition']).toBe(`attachment; filename="Policy.pdf"; filename*=UTF-8''Policy.pdf`);

    expect((await list(t)).map((a) => a.name)).toEqual(['Jabs.PNG', 'Policy.pdf']);
  });

  it('refuses bad renames', async () => {
    const [pic] = await list(t);
    for (const name of ['', '   ', '...', '../', '\u0000']) {
      const res = await t.api('PATCH', `/api/attachments/${pic.id}`, { name });
      expect(res.status).toBe(400);
      expect(res.body.message).toBe('Give the file a name');
    }
    expect((await t.api('PATCH', `/api/attachments/${pic.id}`, { label: 'x'.repeat(41) })).status).toBe(400);
    expect((await t.api('PATCH', `/api/attachments/${pic.id}`, { name: 7 })).status).toBe(400);
    expect((await t.api('PATCH', '/api/attachments/nope', { name: 'x' })).status).toBe(404);
    expect((await list(t))[0].name).toBe('Jabs.PNG');
  });

  it('deletes a file: it leaves the record at once, its bytes wait in Recently deleted', async () => {
    const [pic, pdf] = await list(t);
    const publish = vi.spyOn(t.app.bus, 'publish');
    const res = await t.api('DELETE', `/api/attachments/${pic.id}`);
    expect(res).toEqual({ status: 200, body: { ok: true } });
    expect(publish).toHaveBeenCalledWith('attachments');

    expect(await list(t)).toEqual([pdf]);
    // Kept on disk until it is purged from Recently deleted (or gone at once in an app without it).
    const held = t.app.services.trash ? [`${pic.id}.file`, `${pic.id}.thumb.jpg`] : [];
    expect(storedFiles(t).filter((f) => f.startsWith(pic.id))).toEqual(held);
    expect(storedFiles(t)).toContain(`${pdf.id}.file`);
    expect((await as(t, t.cookie, 'GET', pic.url)).statusCode).toBe(404);
    expect((await as(t, t.cookie, 'GET', pic.thumbUrl!)).statusCode).toBe(404);
    expect((await t.api('DELETE', `/api/attachments/${pic.id}`)).status).toBe(404);
    expect((await t.api('PATCH', `/api/attachments/${pic.id}`, { name: 'x' })).status).toBe(404);
  });

  it('reports a file that has gone missing from disk as not found', async () => {
    const [a] = (await upload(t, [{ name: 'gone.png', data: await png() }], { ownerId: 'missing' })).body as Attachment[];
    fs.rmSync(path.join(storeDir(t), `${a.id}.file`));
    expect((await as(t, t.cookie, 'GET', a.url)).statusCode).toBe(404);
  });

  it('counts files per record for a whole owner type in one request', async () => {
    await upload(t, [{ name: 'a.png', data: await png() }, { name: 'b.png', data: await png() }], { ownerType: 'demo.booking', ownerId: 'b1' });
    await upload(t, [{ name: 'c.pdf', data: PDF }], { ownerType: 'demo.booking', ownerId: 'b2' });
    const counts = await t.api<Record<string, number>>('GET', '/api/attachments/counts?ownerType=demo.booking');
    expect(counts).toEqual({ status: 200, body: { b1: 2, b2: 1 } });
    expect((await t.api('GET', '/api/attachments/counts?ownerType=demo.nothing')).body).toEqual({});
    expect((await t.api('GET', '/api/attachments/counts')).status).toBe(400);
    expect((await t.api('GET', '/api/attachments/counts?ownerType=Trips')).status).toBe(400);
  });
});

/* ───────────────────────────── Validation ───────────────────────────── */

describe('attachments: owner validation', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('insists on a well-formed ownerType and a sensible ownerId', async () => {
    const file = [{ name: 'a.png', data: await png() }];
    for (const ownerType of ['', 'house', 'House.item', 'house.Item', 'house.item.part', 'house.item_1', 'house.', '.item', 'house item', 'house.item9', '../etc.passwd', `${'a'.repeat(40)}.${'b'.repeat(40)}`]) {
      expect((await t.api('GET', listUrl(ownerType, 'x'))).status, `GET ${ownerType}`).toBe(400);
      expect((await upload(t, file, { ownerType, ownerId: 'x' })).status, `POST ${ownerType}`).toBe(400);
    }
    for (const ownerId of ['', '   ', 'x'.repeat(101), 'a\u0001b']) {
      expect((await t.api('GET', listUrl('demo.record', ownerId))).status, `GET ${JSON.stringify(ownerId)}`).toBe(400);
    }
    for (const ownerId of ['', '   ', 'x'.repeat(101)]) {
      expect((await upload(t, file, { ownerType: 'demo.record', ownerId })).status, `POST ${JSON.stringify(ownerId)}`).toBe(400);
    }
    expect((await t.api('GET', '/api/attachments')).status).toBe(400);
    expect((await t.api('GET', '/api/attachments?ownerType=demo.record')).status).toBe(400);
    expect((await upload(t, file, { fields: [['ownerId', 'x']] })).status).toBe(400);
    expect((await upload(t, file, { fields: [['ownerType', 'demo.record']] })).status).toBe(400);
    // Hyphens are fine in the second half; ids with dots, dashes and colons are fine.
    expect((await upload(t, file, { ownerType: 'demo.packing-list', ownerId: '2026-12:a.b' })).status).toBe(200);
    expect(await list(t, 'demo.packing-list', '2026-12:a.b')).toHaveLength(1);

    // Nothing from the refused uploads was kept.
    expect(storedFiles(t)).toHaveLength(2);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('refuses an upload with no files, a non-multipart body, and an over-long label', async () => {
    const none = await upload(t, []);
    expect(none.status).toBe(400);
    expect(none.body.message).toMatch(/No files were sent/);

    const json = await t.api('POST', '/api/attachments', { ownerType: 'demo.record', ownerId: 'x' });
    expect(json.status).toBe(400);

    const longLabel = await upload(t, [{ name: 'a.png', data: await png() }], { label: 'x'.repeat(41) });
    expect(longLabel.status).toBe(400);
    expect(tmpFiles(t)).toEqual([]);
    expect(await list(t)).toEqual([]);
  });
});

/* ───────────────────────────── File types ───────────────────────────── */

describe('attachments: what may be uploaded', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  const one = async (file: UploadFile, ownerId = 'types') => upload(t, [file], { ownerId });

  it('keeps pictures, PDFs, text and office documents, typed from their contents', async () => {
    const cases: [UploadFile, string, string][] = [
      [{ name: 'a.jpg', data: await jpeg() }, 'image/jpeg', 'a.jpg'],
      [{ name: 'a.jpeg', data: await jpeg() }, 'image/jpeg', 'a.jpeg'],
      [{ name: 'a.png', data: await png() }, 'image/png', 'a.png'],
      [{ name: 'a.webp', data: await webp() }, 'image/webp', 'a.webp'],
      [{ name: 'a.gif', data: await gif() }, 'image/gif', 'a.gif'],
      [{ name: 'a.avif', data: await blank(40, 30).avif().toBuffer() }, 'image/avif', 'a.avif'],
      [{ name: 'scan.pdf', data: PDF }, 'application/pdf', 'scan.pdf'],
      [{ name: 'notes.txt', data: Buffer.from('Boiler serviced 3 March.\nNext due in a year — £95.\n') }, 'text/plain', 'notes.txt'],
      [{ name: 'readings.csv', data: Buffer.from('date,reading\n2026-01-01,1234\n') }, 'text/csv', 'readings.csv'],
      [{ name: 'README.md', data: Buffer.from('# Manual\n') }, 'text/plain', 'README.md'],
      [{ name: 'letter.rtf', data: Buffer.from('{\\rtf1\\ansi Hello}') }, 'application/rtf', 'letter.rtf'],
      [{ name: 'letter.docx', data: OOXML }, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'letter.docx'],
      [{ name: 'budget.XLSX', data: OOXML }, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'budget.XLSX'],
      [{ name: 'talk.pptx', data: OOXML }, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'talk.pptx'],
      [{ name: 'letter.odt', data: ODT }, 'application/vnd.oasis.opendocument.text', 'letter.odt'],
      [{ name: 'old.doc', data: OLE }, 'application/msword', 'old.doc'],
      [{ name: 'old.xls', data: OLE }, 'application/vnd.ms-excel', 'old.xls'],
      [{ name: 'old.ppt', data: OLE }, 'application/vnd.ms-powerpoint', 'old.ppt'],
    ];
    for (const [file, mime, name] of cases) {
      const res = await one(file);
      expect(res.status, `${file.name}: ${JSON.stringify(res.body)}`).toBe(200);
      expect(res.body[0]).toMatchObject({ mime, name });
      expect(res.body[0].thumbUrl === null, file.name).toBe(!mime.startsWith('image/'));
    }
  });

  it('goes by what the file is, not what it is called or claims to be', async () => {
    // A picture called .html, claimed to be a web page: stored and served as the picture it is.
    const disguised = await one({ name: 'invoice.html', type: 'text/html', data: await png() });
    expect(disguised.status).toBe(200);
    expect(disguised.body[0]).toMatchObject({ mime: 'image/png', name: 'invoice.html.png' });
    const served = await as(t, t.cookie, 'GET', disguised.body[0].url);
    expect(served.headers['content-type']).toBe('image/png');

    // A PDF with no extension gets one.
    expect((await one({ name: 'scan', data: PDF })).body[0]).toMatchObject({ mime: 'application/pdf', name: 'scan.pdf' });
    // A JPEG called .png is filed as a JPEG.
    expect((await one({ name: 'photo.png', type: 'image/png', data: await jpeg() })).body[0]).toMatchObject({ mime: 'image/jpeg', name: 'photo.png.jpg' });
    // No name at all.
    expect((await one({ name: '', type: 'image/png', data: await png() })).body[0]).toMatchObject({ mime: 'image/png', name: 'File.png' });
    // Text with no extension, when the browser said it was plain text.
    expect((await one({ name: 'LICENCE', type: 'text/plain', data: Buffer.from('Words.\n') })).body[0]).toMatchObject({ mime: 'text/plain', name: 'LICENCE.txt' });
  });

  it('turns away web pages, SVG, programs, archives and anything else, with a plain explanation', async () => {
    const refused: UploadFile[] = [
      { name: 'page.html', type: 'text/html', data: HTML },
      { name: 'page.htm', type: 'text/plain', data: HTML },
      { name: 'page', type: 'text/html', data: HTML },
      { name: 'drawing.svg', type: 'image/svg+xml', data: SVG },
      { name: 'drawing.png', type: 'image/png', data: SVG },
      { name: 'drawing', type: 'image/svg+xml', data: SVG },
      { name: 'script.js', type: 'text/javascript', data: Buffer.from('alert(1)') },
      { name: 'setup.exe', type: 'application/x-msdownload', data: Buffer.concat([Buffer.from('MZ'), Buffer.alloc(100)]) },
      { name: 'stuff.zip', type: 'application/zip', data: ZIP },
      { name: 'macro.docm', data: OOXML },
      // An archive (or a different document) wearing a document's name.
      { name: 'renamed.docx', data: ZIP },
      { name: 'renamed.xlsx', data: ODT },
      { name: 'renamed.odt', data: OOXML },
      { name: 'letter.docx', data: OLE },
      { name: 'old.doc', data: ZIP },
      { name: 'old.doc', data: Buffer.from('not really a document') },
      { name: 'clip.mp4', type: 'video/mp4', data: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(64)]) },
      { name: 'data.bin', data: Buffer.from([1, 2, 3, 4, 5]) },
      { name: 'noext', data: Buffer.from('plain words but no hint of a type') },
    ];
    for (const file of refused) {
      const res = await one(file, 'refused');
      expect(res.status, `${file.name} (${file.type})`).toBe(400);
      expect(res.body.message, file.name).toMatch(/can't be added — Homewick keeps photos, PDFs, text files and office documents\.$/);
    }
    expect(await list(t, 'demo.record', 'refused')).toEqual([]);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('turns away documents with macros', async () => {
    const res = await one({ name: 'budget.docx', data: MACRO_DOCX }, 'refused');
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/has macros/);
  });

  it('names the file in the message', async () => {
    const res = await one({ name: 'page.html', data: HTML }, 'refused');
    expect(res.body.message).toBe('"page.html" can\'t be added — Homewick keeps photos, PDFs, text files and office documents.');
  });

  it('turns away damaged pictures, binary "text", empty files and HEIC it cannot open', async () => {
    const broken = await one({ name: 'broken.jpg', data: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('this is not a jpeg at all')]) }, 'refused');
    expect(broken.status).toBe(400);
    expect(broken.body.message).toBe('"broken.jpg" could not be read — the file looks damaged.');

    const binary = await one({ name: 'notes.txt', data: Buffer.from([0x48, 0x69, 0x00, 0x01, 0x02, 0x00]) }, 'refused');
    expect(binary.status).toBe(400);
    expect(binary.body.message).toBe('"notes.txt" doesn\'t look like a text file.');

    const empty = await one({ name: 'empty.pdf', data: Buffer.alloc(0) }, 'refused');
    expect(empty.status).toBe(400);
    expect(empty.body.message).toBe('"empty.pdf" is empty.');

    // The right container, nothing this sharp build can decode.
    const heic = await one({ name: 'IMG_1.HEIC', data: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic'), Buffer.alloc(64)]) }, 'refused');
    expect(heic.status).toBe(400);
    expect(heic.body.message).toMatch(/^"IMG_1\.HEIC" is a HEIC photo, which this server can't open/);

    expect(await list(t, 'demo.record', 'refused')).toEqual([]);
    expect(storedFiles(t).some((f) => f.endsWith('.thumb.jpg') && !fs.existsSync(path.join(storeDir(t), f.replace('.thumb.jpg', '.file'))))).toBe(false);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('keeps the good files from a mixed batch and says how many were skipped', async () => {
    const before = storedFiles(t).length;
    const res = await upload(
      t,
      [
        { name: 'ok.png', data: await png() },
        { name: 'page.html', data: HTML },
        { name: 'ok.pdf', data: PDF },
        { name: 'empty.txt', data: Buffer.alloc(0) },
      ],
      { ownerId: 'mixed' },
    );
    expect(res.status).toBe(200);
    expect((res.body as Attachment[]).map((a) => a.name)).toEqual(['ok.png', 'ok.pdf']);
    expect(res.headers['x-homewick-skipped']).toBe('2');
    expect(storedFiles(t).length).toBe(before + 3); // two files and one thumbnail
    expect(tmpFiles(t)).toEqual([]);

    const allBad = await upload(t, [{ name: 'a.html', data: HTML }, { name: 'b.exe', data: Buffer.from('MZ\u0000\u0000') }], { ownerId: 'mixed' });
    expect(allBad.status).toBe(400);
    expect(allBad.body.message).toMatch(/^None of those 2 files could be added: "a\.html" can't be added — Homewick keeps/);
  });

  it('skips a file over the 40 MB limit', async () => {
    const big = Buffer.alloc(40 * 1024 * 1024 + 1, 0x20);
    big.write('%PDF-1.4\n');
    const res = await one({ name: 'huge.pdf', type: 'application/pdf', data: big }, 'big');
    expect(res.status).toBe(400);
    expect(res.body.message).toBe('"huge.pdf" is larger than 40 MB.');
    expect(await list(t, 'demo.record', 'big')).toEqual([]);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('only ever shows pictures and PDFs in the browser; everything else is a download', async () => {
    const script = '<script>alert(document.cookie)</script>';
    const txt = (await one({ name: 'looks-harmless.txt', type: 'text/html', data: Buffer.from(script) }, 'serve')).body[0] as Attachment;
    const docx = (await one({ name: 'letter.docx', data: OOXML }, 'serve')).body[0] as Attachment;
    const csv = (await one({ name: 'a.csv', data: Buffer.from('a,b\n1,2\n') }, 'serve')).body[0] as Attachment;

    const t1 = await as(t, t.cookie, 'GET', txt.url);
    expect(t1.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(t1.headers['content-disposition']).toMatch(/^attachment; /);
    expect(t1.headers['x-content-type-options']).toBe('nosniff');
    expect(t1.headers['content-security-policy']).toBe("default-src 'none'; sandbox");
    expect(t1.body).toBe(script);

    const d1 = await as(t, t.cookie, 'GET', docx.url);
    expect(d1.headers['content-type']).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(d1.headers['content-disposition']).toMatch(/^attachment; /);
    expect(d1.headers['x-content-type-options']).toBe('nosniff');

    const c1 = await as(t, t.cookie, 'GET', csv.url);
    expect(c1.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(c1.headers['content-disposition']).toMatch(/^attachment; /);

    // Nothing stored is ever served as HTML or SVG, inline or otherwise.
    const all = t.app.db.prepare('SELECT DISTINCT mime FROM attachments').all() as { mime: string }[];
    expect(all.some((r) => /html|svg|xml$|javascript/.test(r.mime))).toBe(false);
  });

  it('sends a row with a type it does not recognise as an opaque download', async () => {
    const a = (await one({ name: 'odd.png', data: await png() }, 'odd')).body[0] as Attachment;
    t.app.db.prepare("UPDATE attachments SET mime = 'text/html' WHERE id = ?").run(a.id);
    const res = await as(t, t.cookie, 'GET', a.url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment; /);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

/* ───────────────────────────── Path traversal ───────────────────────────── */

describe('attachments: names never reach the filesystem', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('stores hostile file names as plain labels, inside the attachments folder only', async () => {
    const before = walk(t.app.config.dataDir).filter((f) => !f.startsWith('attachments'));
    const names = ['../../../etc/passwd.txt', '..\\\\..\\\\evil.txt', '/absolute/path.txt', '....//....//x.txt', '%2e%2e%2fy.txt', '.env.txt', 'a/../../b.txt', 'nul\u0000byte.txt'];
    const res = await upload(
      t,
      names.map((name) => ({ name, type: 'text/plain', data: Buffer.from('hello\n') })),
      { ownerId: 'hostile' },
    );
    expect(res.status).toBe(200);
    const kept = res.body as Attachment[];
    expect(kept).toHaveLength(names.length);
    for (const a of kept) {
      expect(a.name).not.toMatch(/[\\/\u0000-\u001f]/);
      expect(a.name.startsWith('.')).toBe(false);
      expect(a.name.endsWith('.txt')).toBe(true);
    }
    expect(kept.map((a) => a.name)).toEqual(['passwd.txt', 'evil.txt', 'path.txt', 'x.txt', '%2e%2e%2fy.txt', 'env.txt', 'b.txt', 'nulbyte.txt']);

    // Everything written is <id>.file, directly inside <dataDir>/attachments.
    expect(storedFiles(t).sort()).toEqual(kept.map((a) => `${a.id}.file`).sort());
    expect(walk(t.app.config.dataDir).filter((f) => !f.startsWith('attachments'))).toEqual(before);
    for (const f of walk(storeDir(t))) expect(f).toMatch(/^[A-Za-z0-9_-]+\.file$/);

    // And the header a download carries is clean.
    for (const a of kept) {
      const dl = await as(t, t.cookie, 'GET', a.url);
      expect(dl.statusCode).toBe(200);
      expect(String(dl.headers['content-disposition'])).not.toMatch(/[\r\n\\/]|\.\./);
    }
  });

  it('a rename cannot move anything either', async () => {
    const [a] = await list(t, 'demo.record', 'hostile');
    const before = walk(t.app.config.dataDir).sort();
    const res = await t.api<Attachment>('PATCH', `/api/attachments/${a.id}`, { name: '../../../../tmp/owned' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('owned.txt');
    expect(walk(t.app.config.dataDir).sort()).toEqual(before);
  });

  it('ids that are not ids find nothing', async () => {
    const [a] = await list(t, 'demo.record', 'hostile');
    for (const id of ['..', '%2e%2e', '..%2F..%2Fhearth.db', `${a.id}.file`, `${a.id}%2F..%2F${a.id}`, '.tmp', 'x'.repeat(80)]) {
      for (const suffix of ['/file', '/thumb']) {
        const res = await as(t, t.cookie, 'GET', `/api/attachments/${id}${suffix}`);
        expect(res.statusCode, `${id}${suffix}`).toBe(404);
      }
      expect((await as(t, t.cookie, 'DELETE', `/api/attachments/${id}`)).statusCode, id).toBe(404);
    }
    expect((await list(t, 'demo.record', 'hostile')).length).toBe(8);
  });
});

/* ───────────────────────────── Privacy ───────────────────────────── */

describe('attachments: who may see what', () => {
  let t: TestApp;
  let adult: string;
  let child: string;
  let childId: string;
  let display: string;
  const adultOnly: Record<string, Attachment> = {};
  let open: Attachment;

  let houseItemId = '';
  const rid = (ownerType: string) => (ownerType.startsWith('house.') ? houseItemId : 'r1');
  beforeAll(async () => {
    t = await createTestApp();
    adult = (await t.addMember({ name: 'Sam', role: 'adult' })).cookie;
    const robin = await t.addMember({ name: 'Robin', role: 'child' });
    child = robin.cookie;
    childId = robin.member.id;
    display = await displayCookie(t);
    // Every area only takes files for its own records, so these have to be real.
    houseItemId = (await t.api<{ id: string }>('POST', '/api/house/items', { name: 'Boiler' })).body.id;
    for (const ownerType of ['money.payment', 'vehicles.service', 'renewals.renewal']) realRecord(t.app, ownerType, 'r1');
    realRecord(t.app, 'money.payment', 'r2');
    realRecord(t.app, 'pets.record', 'r1');
    for (const ownerType of ['house.item', 'money.payment', 'vehicles.service', 'renewals.renewal']) {
      const res = await upload(t, [{ name: 'private.png', data: await png() }], { ownerType, ownerId: rid(ownerType) });
      expect(res.status).toBe(200);
      adultOnly[ownerType] = res.body[0];
    }
    open = (await upload(t, [{ name: 'jabs.png', data: await png() }], { ownerType: 'pets.record', ownerId: 'r1' })).body[0];
  });
  afterAll(() => t.close());

  it('lets an ordinary adult do everything', async () => {
    const a = adultOnly['house.item'];
    expect((await as(t, adult, 'GET', listUrl('house.item', houseItemId))).json()).toHaveLength(1);
    expect((await as(t, adult, 'GET', a.url)).statusCode).toBe(200);
    expect((await as(t, adult, 'GET', a.thumbUrl!)).statusCode).toBe(200);
    expect((await as(t, adult, 'GET', '/api/attachments/counts?ownerType=money.payment')).json()).toEqual({ r1: 1 });
    expect((await as(t, adult, 'PATCH', `/api/attachments/${a.id}`, { label: 'Receipt' })).statusCode).toBe(200);
    const up = await upload(t, [{ name: 'more.pdf', data: PDF }], { ownerType: 'money.payment', ownerId: 'r2', cookie: adult });
    expect(up.status).toBe(200);
    expect((await as(t, adult, 'DELETE', `/api/attachments/${up.body[0].id}`)).statusCode).toBe(200);
  });

  it('refuses children everything under house, money, vehicles and renewals', async () => {
    for (const [ownerType, a] of Object.entries(adultOnly)) {
      expect((await as(t, child, 'GET', listUrl(ownerType, rid(ownerType)))).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'GET', `/api/attachments/counts?ownerType=${ownerType}`)).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'GET', a.url)).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'GET', `${a.url}?download=1`)).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'GET', a.thumbUrl!)).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'PATCH', `/api/attachments/${a.id}`, { name: 'mine' })).statusCode, ownerType).toBe(403);
      expect((await as(t, child, 'DELETE', `/api/attachments/${a.id}`)).statusCode, ownerType).toBe(403);
      for (const filesFirst of [false, true]) {
        const up = await upload(t, [{ name: 'sneaky.png', data: await png() }], { ownerType, ownerId: rid(ownerType), cookie: child, filesFirst });
        expect(up.status, `${ownerType} upload`).toBe(403);
      }
      // Nothing changed.
      const now = (await t.api<Attachment[]>('GET', listUrl(ownerType, rid(ownerType)))).body;
      expect(now.map((x) => x.name)).toEqual(['private.png']);
    }
    expect(tmpFiles(t)).toEqual([]);
    // No file bytes or names leak in the refusal.
    const res = await as(t, child, 'GET', adultOnly['money.payment'].url);
    expect(res.json()).toEqual({ error: 'forbidden', message: 'Only a grown-up can see these files' });
  });

  it('lets children look at files everywhere else, but not change them', async () => {
    expect((await as(t, child, 'GET', listUrl('pets.record', 'r1'))).json()).toHaveLength(1);
    expect((await as(t, child, 'GET', open.url)).statusCode).toBe(200);
    expect((await as(t, child, 'GET', open.thumbUrl!)).statusCode).toBe(200);
    expect((await as(t, child, 'GET', '/api/attachments/counts?ownerType=pets.record')).json()).toEqual({ r1: 1 });
    // Similar-looking prefixes are not caught by mistake.
    t.app.services.attachments!.guard!('household.', () => true);
    expect((await as(t, child, 'GET', listUrl('household.note', 'r1'))).statusCode).toBe(200);

    // Adding, renaming and removing are for grown-ups unless the owning module says otherwise.
    const up = await upload(t, [{ name: 'drawing.png', data: await png() }], { ownerType: 'pets.record', ownerId: 'r1', cookie: child });
    expect(up.status).toBe(403);
    expect((await as(t, child, 'PATCH', `/api/attachments/${open.id}`, { name: 'Rex' })).statusCode).toBe(403);
    expect((await as(t, child, 'DELETE', `/api/attachments/${open.id}`)).statusCode).toBe(403);
    expect((await as(t, child, 'GET', listUrl('pets.record', 'r1'))).json().map((a: Attachment) => a.name)).toEqual([open.name]);
    expect(tmpFiles(t)).toEqual([]);
  });

  it('lets a module open its records to children, record by record', async () => {
    // "demo.photo": anyone may look; a child may change only the record that is theirs.
    t.app.services.attachments!.guard!('demo.photo', (_type, ownerId, viewer, access) => access === 'read' || viewer.role !== 'child' || ownerId === `mine-${viewer.memberId}`, { childrenMayChange: true });
    // "demo.locked": a guard without the option never lets a child change anything, whatever it returns.
    t.app.services.attachments!.guard!('demo.locked', () => true);

    const mine = await upload(t, [{ name: 'drawing.png', data: await png() }], { ownerType: 'demo.photo', ownerId: `mine-${childId}`, cookie: child });
    expect(mine.status).toBe(200);
    const file = mine.body[0] as Attachment;
    expect((await as(t, child, 'PATCH', `/api/attachments/${file.id}`, { name: 'Rex' })).json().name).toBe('Rex.png');
    expect((await as(t, child, 'DELETE', `/api/attachments/${file.id}`)).statusCode).toBe(200);

    expect((await upload(t, [{ name: 'a.png', data: await png() }], { ownerType: 'demo.photo', ownerId: 'someone-elses', cookie: child })).status).toBe(403);
    expect((await upload(t, [{ name: 'a.png', data: await png() }], { ownerType: 'demo.locked', ownerId: 'x', cookie: child })).status).toBe(403);
    // Grown-ups are unaffected.
    expect((await upload(t, [{ name: 'a.png', data: await png() }], { ownerType: 'demo.locked', ownerId: 'x' })).status).toBe(200);
  });

  it('refuses a wall display everything, whatever the owner type', async () => {
    for (const a of [open, adultOnly['house.item']]) {
      expect((await as(t, display, 'GET', listUrl(a.ownerType, rid(a.ownerType)))).statusCode).toBe(403);
      expect((await as(t, display, 'GET', `/api/attachments/counts?ownerType=${a.ownerType}`)).statusCode).toBe(403);
      expect((await as(t, display, 'GET', a.url)).statusCode).toBe(403);
      expect((await as(t, display, 'GET', a.thumbUrl!)).statusCode).toBe(403);
      expect((await as(t, display, 'PATCH', `/api/attachments/${a.id}`, { name: 'x' })).statusCode).toBe(403);
      expect((await as(t, display, 'DELETE', `/api/attachments/${a.id}`)).statusCode).toBe(403);
      expect((await upload(t, [{ name: 'd.png', data: await png() }], { ownerType: a.ownerType, ownerId: rid(a.ownerType), cookie: display })).status).toBe(403);
    }
    // Even for ids that do not exist, and badly formed requests: 403, not 404 or 400.
    expect((await as(t, display, 'GET', '/api/attachments/nope/file')).statusCode).toBe(403);
    expect((await as(t, display, 'GET', '/api/attachments/nope/thumb')).statusCode).toBe(403);
    expect((await as(t, display, 'GET', '/api/attachments')).statusCode).toBe(403);
    expect((await as(t, display, 'GET', '/api/attachments/counts')).statusCode).toBe(403);
    expect((await t.api<Attachment[]>('GET', listUrl('pets.record', 'r1'))).body).toHaveLength(1);
  });
});

/* ───────────────────────────── Service for other modules ───────────────────────────── */

describe('attachments: removeFor / count', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());
  afterEach(() => vi.restoreAllMocks());

  it('removes every file of one record — rows, files and thumbnails — and leaves the rest', async () => {
    const svc = t.app.services.attachments!;
    const mine = (await upload(t, [{ name: 'a.png', data: await png() }, { name: 'b.pdf', data: PDF }, { name: 'c.jpg', data: await jpeg() }], { ownerType: 'demo.item', ownerId: 'boiler' }))
      .body as Attachment[];
    const sameTypeOtherId = (await upload(t, [{ name: 'd.png', data: await png() }], { ownerType: 'demo.item', ownerId: 'fridge' })).body as Attachment[];
    const sameIdOtherType = (await upload(t, [{ name: 'e.png', data: await png() }], { ownerType: 'demo.room', ownerId: 'boiler' })).body as Attachment[];
    expect(svc.count('demo.item', 'boiler')).toBe(3);
    expect(storedFiles(t)).toHaveLength(9);

    const publish = vi.spyOn(t.app.bus, 'publish');
    expect(svc.removeFor('demo.item', 'boiler')).toBe(3);
    expect(publish).toHaveBeenCalledWith('attachments');

    expect(svc.count('demo.item', 'boiler')).toBe(0);
    expect(await list(t, 'demo.item', 'boiler')).toEqual([]);
    for (const a of mine) {
      expect(storedFiles(t).filter((f) => f.startsWith(a.id))).toEqual([]);
      expect((await as(t, t.cookie, 'GET', a.url)).statusCode).toBe(404);
    }
    // Neighbours untouched.
    expect(svc.count('demo.item', 'fridge')).toBe(1);
    expect(svc.count('demo.room', 'boiler')).toBe(1);
    expect(storedFiles(t).sort()).toEqual([sameTypeOtherId[0], sameIdOtherType[0]].flatMap((a) => [`${a.id}.file`, `${a.id}.thumb.jpg`]).sort());
    expect((await as(t, t.cookie, 'GET', sameTypeOtherId[0].url)).statusCode).toBe(200);
  });

  it('is quiet when there is nothing to remove', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    expect(t.app.services.attachments!.removeFor('demo.item', 'boiler')).toBe(0);
    expect(t.app.services.attachments!.removeFor('nonsense', "'; DROP TABLE attachments; --")).toBe(0);
    expect(publish).not.toHaveBeenCalled();
    expect(t.app.services.attachments!.count('demo.item', 'fridge')).toBe(1);
  });

  it('keeps the uploader when known and forgets them when the member is removed', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const a = (await upload(t, [{ name: 's.png', data: await png() }], { ownerId: 'by-sam', cookie: sam.cookie })).body[0] as Attachment;
    expect(a.uploadedBy).toBe(sam.member.id);
    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const after = await list(t, 'demo.record', 'by-sam');
    expect(after).toHaveLength(1);
    expect(after[0].uploadedBy).toBeNull();
  });
});

describe('attachments: record guards and switched-off areas', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const post = (cookie: string, ownerType: string, ownerId: string) => {
    const boundary = '----homewickguard';
    const head = (name: string, value: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
    const payload = Buffer.concat([
      Buffer.from(head('ownerType', ownerType) + head('ownerId', ownerId) + `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="r.png"\r\nContent-Type: image/png\r\n\r\n`),
      png,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    return t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` } });
  };

  it('a guard hides a record from one person everywhere: list, counts, file, upload, rename, delete', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    // "gift-1" must stay hidden from Sam. (A made-up owner type: the real gift files have their own guard in the occasions module.)
    t.app.services.attachments!.guard!('demo.secret', (_type, ownerId, viewer) => !(ownerId === 'gift-1' && viewer.memberId === sam.member.id));

    const up = await post(t.cookie, 'demo.secret', 'gift-1');
    expect(up.statusCode).toBe(200);
    const id = (up.json() as { id: string }[])[0]!.id;
    await post(t.cookie, 'demo.secret', 'gift-2');

    const asSam = (method: 'GET' | 'PATCH' | 'DELETE', url: string, payload?: object) => t.app.inject({ method, url, headers: { cookie: sam.cookie }, ...(payload ? { payload } : {}) });
    expect((await asSam('GET', '/api/attachments?ownerType=demo.secret&ownerId=gift-1')).statusCode).toBe(404);
    expect((await asSam('GET', '/api/attachments/counts?ownerType=demo.secret')).json()).toEqual({ 'gift-2': 1 });
    expect((await asSam('GET', `/api/attachments/${id}/file`)).statusCode).toBe(404);
    expect((await asSam('GET', `/api/attachments/${id}/thumb`)).statusCode).toBe(404);
    expect((await asSam('PATCH', `/api/attachments/${id}`, { name: 'x' })).statusCode).toBe(404);
    expect((await asSam('DELETE', `/api/attachments/${id}`)).statusCode).toBe(404);
    expect((await post(sam.cookie, 'demo.secret', 'gift-1')).statusCode).toBe(404);

    // Everyone else is unaffected.
    expect((await t.api('GET', '/api/attachments/counts?ownerType=demo.secret')).body).toEqual({ 'gift-1': 1, 'gift-2': 1 });
    expect((await t.api('GET', `/api/attachments/${id}/file`)).status).toBe(200);
  });

  it('takes files only for records that really exist, in every area that has files', async () => {
    const types = ['pets.pet', 'pets.record', 'pets.appointment', 'pets.insurance', 'trips.trip', 'trips.booking', 'meals.recipe', 'money.payment', 'money.expense', 'vehicles.vehicle', 'vehicles.service', 'renewals.renewal'];
    for (const ownerType of types) {
      expect((await post(t.cookie, ownerType, 'made-up')).statusCode, ownerType).toBe(404);
      expect((await t.api('GET', `/api/attachments?ownerType=${ownerType}&ownerId=made-up`)).status, ownerType).toBe(404);
    }
    // Owner types an area does not have at all are refused too.
    for (const ownerType of ['money.bill', 'vehicles.charge', 'trips.packing-list', 'meals.plan']) expect((await post(t.cookie, ownerType, 'x')).statusCode, ownerType).toBe(404);
    for (const ownerType of types.filter((x) => x !== 'money.expense')) {
      realRecord(t.app, ownerType, 'real-1');
      expect((await post(t.cookie, ownerType, 'real-1')).statusCode, ownerType).toBe(200);
      expect((await t.api<unknown[]>('GET', `/api/attachments?ownerType=${ownerType}&ownerId=real-1`)).body, ownerType).toHaveLength(1);
    }
  });

  it('keeps a deleted record’s files, unseen, until it is put back or purged', async () => {
    const pay = (await t.api<{ id: string }>('POST', '/api/money/payments', { name: 'Gym', amount: 30 })).body;
    expect((await post(t.cookie, 'money.payment', pay.id)).statusCode).toBe(200);
    const files = t.app.services.attachments!;
    expect((await t.api('DELETE', `/api/money/payments/${pay.id}`)).status).toBe(200);
    // In Recently deleted: its file is kept, but nobody can list it or add to it.
    expect(files.count('money.payment', pay.id)).toBe(1);
    expect((await t.api('GET', `/api/attachments?ownerType=money.payment&ownerId=${pay.id}`)).status).toBe(404);
    expect((await post(t.cookie, 'money.payment', pay.id)).statusCode).toBe(404);
    const deleted = (await t.api<{ id: string; recordId: string }[]>('GET', '/api/trash')).body.find((d) => d.recordId === pay.id)!;
    expect((await t.api('POST', `/api/trash/${deleted.id}/restore`)).status).toBe(200);
    expect((await t.api<unknown[]>('GET', `/api/attachments?ownerType=money.payment&ownerId=${pay.id}`)).body).toHaveLength(1);
    // Deleted again and purged: now the file goes for good.
    expect((await t.api('DELETE', `/api/money/payments/${pay.id}`)).status).toBe(200);
    const again = (await t.api<{ id: string; recordId: string }[]>('GET', '/api/trash')).body.find((d) => d.recordId === pay.id)!;
    expect((await t.api('DELETE', `/api/trash/${again.id}`)).status).toBe(200);
    expect(files.count('money.payment', pay.id)).toBe(0);
  });

  it('shows a private shared expense’s receipt only to the people in it', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const kim = await t.addMember({ name: 'Kim', role: 'adult' });
    const e = (await t.api<{ id: string }>('POST', '/api/money/expenses', { description: 'Spa day', amount: 120, paidBy: t.admin.id, split: [{ memberId: t.admin.id }, { memberId: sam.member.id }], private: true })).body;
    expect(e.id).toBeTruthy();
    expect((await post(t.cookie, 'money.expense', e.id)).statusCode).toBe(200);
    const listAs = (cookie: string) => t.app.inject({ method: 'GET', url: `/api/attachments?ownerType=money.expense&ownerId=${e.id}`, headers: { cookie } });
    expect((await listAs(sam.cookie)).json()).toHaveLength(1);
    expect((await listAs(kim.cookie)).statusCode).toBe(404);
    expect((await t.app.inject({ method: 'GET', url: '/api/attachments/counts?ownerType=money.expense', headers: { cookie: kim.cookie } })).json()).toEqual({});
  });

  it('files of a switched-off area answer 404 and come back with it', async () => {
    realRecord(t.app, 'pets.record', 'vax-1');
    const up = await post(t.cookie, 'pets.record', 'vax-1');
    const id = (up.json() as { id: string }[])[0]!.id;
    await t.api('PATCH', '/api/settings', { disabledModules: ['pets'] });
    expect((await t.api('GET', '/api/attachments?ownerType=pets.record&ownerId=vax-1')).status).toBe(404);
    expect((await t.api('GET', `/api/attachments/${id}/file`)).status).toBe(404);
    await t.api('PATCH', '/api/settings', { disabledModules: [] });
    expect((await t.api('GET', `/api/attachments/${id}/file`)).status).toBe(200);
  });
});
