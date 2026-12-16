/** A present's receipt stays hidden from the person it is for, whichever order the areas register in. */
import { afterEach, describe, expect, it } from 'vitest';
import type { GiftIdea } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { modules } from '../index.js';

let t: TestApp | null = null;
afterEach(async () => {
  await t?.close();
  t = null;
});

describe('files on presents', () => {
  it('are hidden from the person the present is for even when attachments registers after occasions', async () => {
    const original = [...modules];
    // Put the attachments area last, after occasions and everything else.
    const files = modules.find((m) => m.name === 'attachments');
    expect(files, 'the attachments area exists').toBeTruthy();
    modules.splice(0, modules.length, ...original.filter((m) => m !== files), files!);
    try {
      t = await createTestApp();
    } finally {
      modules.splice(0, modules.length, ...original);
    }
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const gift = (await t.api<GiftIdea>('POST', '/api/occasions/gifts', { recipient: { type: 'member', id: sam.member.id }, name: 'Scarf', price: 20, occasionId: 'christmas' })).body;

    const boundary = '----guard-order';
    const payload = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="ownerType"\r\n\r\noccasions.gift\r\n--${boundary}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${gift.id}\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="receipt.txt"\r\nContent-Type: text/plain\r\n\r\nreceipt\r\n--${boundary}--\r\n`);
    const up = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie: t.cookie } });
    expect(up.statusCode).toBe(200);

    const url = `/api/attachments?ownerType=occasions.gift&ownerId=${gift.id}`;
    expect(JSON.parse((await t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } })).body)).toHaveLength(1);
    expect((await t.app.inject({ method: 'GET', url, headers: { cookie: sam.cookie } })).statusCode).toBe(404);
  });
});
