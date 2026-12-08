/**
 * Nothing in the demo household can belong to anyone real: every number plate, postcode, phone number
 * and e-mail address in the seed and the demo files follows the rules in demo-fiction.ts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HOME_ADDRESS, HOME_POSTCODE, isDramaNumber, isExampleEmail, isFictionalPostcode, isUnissuablePlate, PLATES } from './demo-fiction.js';
import { DEMO_PLACES } from './core/demo-places.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEMO_FILES = [
  'seed.ts',
  'demo-fiction.ts',
  'core/demo-fixtures.ts',
  'core/demo-places.ts',
  'core/demo-household.ts',
  'modules/discover/sources/demo.ts',
  'modules/smarthome/fake/house.ts',
  'modules/assistant/demo.ts',
].map((f) => ({ name: f, text: fs.readFileSync(path.join(here, f), 'utf8') }));

const all = (re: RegExp): { file: string; match: string }[] => DEMO_FILES.flatMap((f) => [...f.text.matchAll(re)].map((m) => ({ file: f.name, match: m[0] })));

describe('the rules', () => {
  it('number plates: only the never-issued "00" age identifier passes', () => {
    expect(isUnissuablePlate('LK00 HWK')).toBe(true);
    expect(isUnissuablePlate('lk00hwk')).toBe(true);
    for (const real of ['WU73 KZT', 'WR15 OXB', 'AB51 ABC', 'LK0 HWK', 'L00 HWK', 'LK00 HW']) expect(isUnissuablePlate(real), real).toBe(false);
  });

  it('phone numbers: only Ofcom’s drama ranges pass', () => {
    for (const ok of ['01632 960381', '01632960000', '07700 900999', '+44 7700 900123']) expect(isDramaNumber(ok), ok).toBe(true);
    for (const real of ['0117 496 0000', '01632 961000', '07700 901000', '07911 123456', '0800 111 999', '999']) expect(isDramaNumber(real), real).toBe(false);
  });

  it('postcodes: only the made-up LK area passes', () => {
    for (const ok of ['LK4 7WB', 'lk12 6lo', 'LK15 4BW']) expect(isFictionalPostcode(ok), ok).toBe(true);
    for (const real of ['BS1 4DJ', 'L4 7WB', 'SW1A 1AA', 'LK4']) expect(isFictionalPostcode(real), real).toBe(false);
  });

  it('e-mail: only example.com passes', () => {
    expect(isExampleEmail('dave.hughes@example.com')).toBe(true);
    expect(isExampleEmail('a@mail.example.com')).toBe(true);
    for (const real of ['dave@moorside-heating.example', 'kate@gmail.com', 'x@example.co.uk', 'x@notexample.com']) expect(isExampleEmail(real), real).toBe(false);
  });
});

describe('the demo household', () => {
  it('drives cars whose plates can never be issued', () => {
    for (const plate of Object.values(PLATES)) expect(isUnissuablePlate(plate), plate).toBe(true);
    // Every plate-shaped string anywhere in the demo files, too.
    const plates = all(/\b[A-Z]{2}\d{2} ?[A-Z]{3}\b/g);
    expect(plates.length).toBeGreaterThan(0);
    for (const p of plates) expect(isUnissuablePlate(p.match), `${p.file}: ${p.match}`).toBe(true);
    // No plate is built from a real age identifier any more.
    expect(DEMO_FILES.find((f) => f.name === 'seed.ts')!.text).not.toMatch(/plateAge|registration: `/);
  });

  it('lives at a made-up address with a postcode in an area that does not exist', () => {
    expect(isFictionalPostcode(HOME_POSTCODE)).toBe(true);
    expect(HOME_ADDRESS).toContain(HOME_POSTCODE);
    expect(DEMO_PLACES.every((p) => isFictionalPostcode(p.postcode))).toBe(true);
    const postcodes = all(/\b[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}\b/g);
    expect(postcodes.length).toBeGreaterThan(0);
    for (const p of postcodes) expect(isFictionalPostcode(p.match), `${p.file}: ${p.match}`).toBe(true);
  });

  it('has only drama phone numbers', () => {
    const phones = all(/(?:\+44 ?|\b0)\d{3,4} ?\d{3} ?\d{3,4}\b/g);
    expect(phones.length).toBeGreaterThan(5);
    for (const p of phones) expect(isDramaNumber(p.match), `${p.file}: ${p.match}`).toBe(true);
  });

  it('has only example.com e-mail addresses and websites', () => {
    const emails = all(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g).filter((e) => !/@hearth\b|@\w+\.(ts|js)$/.test(e.match));
    expect(emails.length).toBeGreaterThan(0);
    for (const e of emails) expect(isExampleEmail(e.match), `${e.file}: ${e.match}`).toBe(true);
    // The made-up businesses' websites are on the seed's example.com (real brands keep their real sites).
    const seedSites = [...DEMO_FILES.find((f) => f.name === 'seed.ts')!.text.matchAll(/website: '([^']+)'/g)].map((m) => m[1]);
    for (const w of seedSites) expect(w).toMatch(/^https:\/\/([a-z0-9-]+\.)*example\.com(\/|$)/);
  });

  it('leaves out the real-looking details the earlier demo had', () => {
    const seed = DEMO_FILES.find((f) => f.name === 'seed.ts')!.text;
    for (const gone of ['Crackwell Street', 'Example Road', 'Example Lane', 'Ashgrove', 'Petwise', 'C02FJ3XLQ6L4', '977200', 'K7Q2LM', 'Camping de la Plage', 'Coast and Country']) expect(seed, gone).not.toContain(gone);
  });
});
