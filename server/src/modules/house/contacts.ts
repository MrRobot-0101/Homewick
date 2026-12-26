/**
 * Trusted tradespeople (adults only), and the emergency page — numbers to ring and where things
 * are — which is the one part of the house module that children and the wall display can read.
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { HouseContact, HouseDisplayAddress, HouseEmergencyInfo, HouseEmergencyNumber, HousePlace } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, notFound, nowIso, parse } from '../../core/util.js';
import { ADULT, idParam, insertRow, toColumns, updateRow, zDate, zName, zText, type HouseCtx } from './common.js';
import { changesOf, keepDeleted, logActivity, text, yesNo } from './platform.js';
import type { SettingsStore } from './settings.js';

// Single quotes inside the seed text are doubled for SQL.
const sql = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The UK national numbers Homewick starts with. Lines with no number are for the family to fill in. */
const SEED_NUMBERS: { id: string; label: string; number: string; note: string }[] = [
  { id: 'seed-999', label: 'Emergency services', number: '999', note: 'Fire, police, ambulance or coastguard — when someone is in danger.' },
  { id: 'seed-gas', label: 'Gas emergency', number: '0800 111 999', note: 'Smell gas? Open the windows, do not touch light switches, go outside and ring. Free, 24 hours.' },
  { id: 'seed-power', label: 'Power cut', number: '105', note: 'Free from any phone. Puts you through to the local electricity network.' },
  { id: 'seed-nhs', label: 'NHS 111', number: '111', note: 'Urgent medical help when it is not a 999 emergency.' },
  { id: 'seed-police', label: 'Police (not an emergency)', number: '101', note: 'To report something that does not need an immediate response.' },
  { id: 'seed-water', label: 'Water supplier (leak or no water)', number: '', note: 'Your water company’s 24-hour line, for a burst pipe in the street or no water.' },
  { id: 'seed-insurer', label: 'Home insurance claims line', number: '', note: 'The 24-hour claims number on your policy, for a flood, fire or break-in.' },
];

const SEED_PLACES: { id: string; label: string; hint: string; adultsOnly?: boolean }[] = [
  { id: 'seed-stopcock', label: 'Stopcock', hint: 'Turns off the water to the whole house. Turn it clockwise to shut it.' },
  { id: 'seed-fuse-box', label: 'Fuse box', hint: 'Also called the consumer unit. The big switch turns everything off.' },
  { id: 'seed-gas-valve', label: 'Gas shut-off valve', hint: 'The lever by the gas meter. A quarter turn, so it sits across the pipe, shuts off the gas.' },
  { id: 'seed-electric-meter', label: 'Electricity meter', hint: '' },
  { id: 'seed-water-meter', label: 'Water meter', hint: 'Often under a small cover in the pavement or the front garden.' },
  { id: 'seed-boiler', label: 'Boiler', hint: 'Where it is, and its make and model for when you ring an engineer.' },
  { id: 'seed-loft-hatch', label: 'Loft hatch', hint: '' },
  { id: 'seed-first-aid', label: 'First aid kit', hint: '' },
  { id: 'seed-torch', label: 'Torch', hint: 'For when the lights go out.' },
  { id: 'seed-spare-keys', label: 'Spare keys', hint: 'Only grown-ups can see this line.', adultsOnly: true },
];

export const contactsMigrations: Migration[] = [
  {
    id: 'house-007-contacts',
    sql: `
      CREATE TABLE house_contacts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        trade TEXT NOT NULL DEFAULT '',
        company TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        website TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        rating INTEGER,
        last_used TEXT,
        would_use_again INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_emergency_numbers (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        number TEXT NOT NULL DEFAULT '',
        note TEXT NOT NULL DEFAULT '',
        adults_only INTEGER NOT NULL DEFAULT 0,
        built_in INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE house_places (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        location TEXT NOT NULL DEFAULT '',
        hint TEXT NOT NULL DEFAULT '',
        adults_only INTEGER NOT NULL DEFAULT 0,
        built_in INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0
      );
      ${SEED_NUMBERS.map((n, i) => `INSERT INTO house_emergency_numbers (id, label, number, note, adults_only, built_in, sort) VALUES (${sql(n.id)}, ${sql(n.label)}, ${sql(n.number)}, ${sql(n.note)}, 0, 1, ${i});`).join('\n      ')}
      ${SEED_PLACES.map((p, i) => `INSERT INTO house_places (id, label, location, hint, adults_only, built_in, sort) VALUES (${sql(p.id)}, ${sql(p.label)}, '', ${sql(p.hint)}, ${p.adultsOnly ? 1 : 0}, 1, ${i});`).join('\n      ')}
    `,
  },
];

interface ContactRow {
  id: string;
  name: string;
  trade: string;
  company: string;
  phone: string;
  email: string;
  website: string;
  notes: string;
  rating: number | null;
  last_used: string | null;
  would_use_again: number | null;
  created_at: string;
}
interface NumberRow {
  id: string;
  label: string;
  number: string;
  note: string;
  adults_only: number;
  built_in: number;
}
interface PlaceRow {
  id: string;
  label: string;
  location: string;
  hint: string;
  adults_only: number;
  built_in: number;
}

const CONTACT_COLUMNS = {
  name: 'name',
  trade: 'trade',
  company: 'company',
  phone: 'phone',
  email: 'email',
  website: 'website',
  notes: 'notes',
  rating: 'rating',
  lastUsed: 'last_used',
  wouldUseAgain: 'would_use_again',
};
const contactFields = {
  name: zName(80),
  trade: zText(40),
  company: zText(80),
  phone: zText(40),
  email: zText(120),
  website: zText(200),
  notes: zText(2000),
  rating: z.number().int().min(1).max(5).nullable(),
  lastUsed: zDate.nullable(),
  wouldUseAgain: z.boolean().nullable(),
};
const contactCreate = z.object(contactFields).partial().required({ name: true });
const contactPatch = z.object(contactFields).partial();

/**
 * Does a line's label sound like something only the grown-ups should see ("Alarm code", "Key safe",
 * "Wi-Fi password", "Safe PIN")? A new line like that starts hidden from children and the wall
 * display unless the adult says otherwise. Smoke and fire alarms and detectors are for everyone.
 */
export function looksPrivate(label: string): boolean {
  const rest = label.replace(/\b(smoke|fire|heat|carbon(\s+monoxide)?|co)\s+(alarms?|detectors?|panels?)\b/gi, ' ');
  return /\b(alarms?|codes?|keys?|key\s?safes?|key\s?box(es)?|lock\s?box(es)?|safes?|passwords?|passcodes?|pins?|combinations?)\b/i.test(rest);
}

const numberFields = { label: zName(80), number: zText(40), note: zText(300), adultsOnly: z.boolean() };
const numberCreate = z.object(numberFields).partial().required({ label: true });
const numberPatch = z.object(numberFields).partial();
const placeFields = { label: zName(80), where: zText(400), adultsOnly: z.boolean() };
const placeCreate = z.object(placeFields).partial().required({ label: true });
const placePatch = z.object(placeFields).partial();

const toContact = (r: ContactRow): HouseContact => ({
  id: r.id,
  name: r.name,
  trade: r.trade,
  company: r.company,
  phone: r.phone,
  email: r.email,
  website: r.website,
  notes: r.notes,
  rating: r.rating,
  lastUsed: r.last_used,
  wouldUseAgain: r.would_use_again === null ? null : r.would_use_again === 1,
  createdAt: r.created_at,
});
const toNumber = (r: NumberRow): HouseEmergencyNumber => ({ id: r.id, label: r.label, number: r.number, note: r.note, adultsOnly: r.adults_only === 1, builtIn: r.built_in === 1 });
const toPlace = (r: PlaceRow): HousePlace => ({ id: r.id, label: r.label, where: r.location, hint: r.hint, adultsOnly: r.adults_only === 1, builtIn: r.built_in === 1 });

const isAdult = (req: FastifyRequest): boolean => req.auth?.role === 'admin' || req.auth?.role === 'adult';

const UK_POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

/** A word a street's name ends with. */
const STREET_END = 'road|rd|street|lane|ln|avenue|ave|close|drive|way|crescent|terrace|mews';
/** "St" and "Dr" end a name only after another word, and not before one like "Mary's": those are "Saint" and "Doctor". */
const SHORT_END = '(?<=\\S\\s+)(?:st|dr)(?!\\.?\\s+[a-z]+[\'’]s\\b)';
/** A word that ends a street's name but just as often a house's or a place's. */
const PLACE_END = 'court|place|gardens|grove|hill|walk|rise|row|square|park|green|view|meadows?|end|gate|parade|croft|fields?|vale|mount|circus|quay|wharf|yard|chase|drove|broadway';
const endingIn = (words: string) => new RegExp(`^.*\\b(${words})\\b\\.?(\\s+(north|south|east|west)\\b)?`, 'i');
const ENDS_AS_STREET = endingIn(`${STREET_END}|${SHORT_END}`);
const ENDS_AS_EITHER = endingIn(`${STREET_END}|${SHORT_END}|${PLACE_END}`);
/** "12", "12a", "12-14", "12/14", "No. 12" at the start of a line. */
const HOUSE_NUMBER = /^(?:(?:no\.?|number)\s*)?\d+[a-z]?(?:\s*[-–/&]\s*\d+[a-z]?)*(?![a-z0-9])[\s.,:]*/i;
/** A house's own name: one of these words with more than the street's ending after it. */
const HOUSE_NAME = new RegExp(`\\b(cottage|house|farm|lodge|villa|bungalow|barn)\\b(?!\\s+(${STREET_END}|st|dr|${PLACE_END})\\b)`, 'i');

/**
 * The street of an address, without the house's number or name and without the postcode. Only a line that can
 * be told apart as a street is shown: one that had a house number in front of it, or ends like a street.
 * When in doubt, nothing.
 */
function streetOf(address: string): string {
  const lines: { text: string; numbered: boolean }[] = [];
  let numberAlone = false;
  for (const raw of address.split(/\n|,/)) {
    const line = raw.replace(new RegExp(UK_POSTCODE, 'gi'), '').trim();
    if (!line || /^(flat|apartment|apt|unit)\b/i.test(line)) continue;
    const text = line.replace(HOUSE_NUMBER, '').trim();
    const numbered: boolean = numberAlone || text !== line;
    numberAlone = numbered && !text;
    if (text) lines.push({ text, numbered });
  }
  const shown = (text: string | undefined): string => (text && /[a-z]{2,}/i.test(text) && !/\d/.test(text) ? text : '');
  // Anything after the street on the same line (the town) is left off.
  const cut = (text: string, ending: RegExp) => ending.exec(text)?.[0];

  const numbered = lines.find((l) => l.numbered);
  // The line the house number was on, when it ends like a street.
  const onNumbered = numbered && cut(numbered.text, ENDS_AS_STREET);
  if (onNumbered) return shown(onNumbered);
  // A line that ends like a street, wherever it is: "Rose Cottage, Acorn Road".
  for (const line of lines) {
    const { text } = line;
    const street = cut(text, ENDS_AS_STREET);
    // Beside a numbered line, "St" with more after it is a town's saint: "12 Broadway, Bury St Edmunds".
    const inTown = numbered && street && /\bst\.?$/i.test(street) && street.length < text.length;
    if (street && !inTown && (line.numbered || !HOUSE_NAME.test(street))) return shown(street);
  }
  // Otherwise the line the house number was on: "12 Broadway".
  if (numbered) return shown(cut(numbered.text, ENDS_AS_EITHER) ?? numbered.text);
  // Otherwise "The Green" and the like, but not on the first line, where a house's name goes.
  for (const { text } of lines.slice(1)) {
    const street = cut(text, ENDS_AS_EITHER);
    if (street && !HOUSE_NAME.test(street)) return shown(street);
  }
  return '';
}

/**
 * How much of the address a wall display shows. Anyone walking past can read the wall, so by default it
 * shows none of it; the family can choose the street (without the house number), the postcode, or all of it.
 */
export function addressForDisplay(address: string, mode: HouseDisplayAddress): string {
  const full = address.trim();
  if (!full || mode === 'hidden') return '';
  if (mode === 'full') return full;
  if (mode === 'postcode') {
    const pc = UK_POSTCODE.exec(full);
    return pc ? `${pc[1]} ${pc[2]}`.toUpperCase() : '';
  }
  return streetOf(full);
}

export interface ContactsStore {
  contacts(): HouseContact[];
}

export function registerContacts(ctx: HouseCtx, settings: SettingsStore): ContactsStore {
  const { app, db } = ctx;

  /* ───────── Tradespeople ───────── */

  const contacts = (): HouseContact[] => (db.prepare('SELECT * FROM house_contacts ORDER BY trade COLLATE NOCASE, name COLLATE NOCASE').all() as ContactRow[]).map(toContact);
  const contactRow = (id: string): ContactRow => {
    const row = db.prepare('SELECT * FROM house_contacts WHERE id = ?').get(id) as ContactRow | undefined;
    if (!row) throw notFound('No such contact');
    return row;
  };

  app.get('/api/house/contacts', ADULT, async (): Promise<HouseContact[]> => contacts());

  const contactName = (c: Pick<ContactRow, 'name' | 'trade'>) => (c.trade ? `${c.name} (${c.trade})` : c.name);

  app.post('/api/house/contacts', ADULT, async (req): Promise<HouseContact> => {
    const input = parse(contactCreate, req.body);
    const id = newId();
    insertRow(db, 'house_contacts', { ...toColumns(input, CONTACT_COLUMNS), id, created_at: nowIso() });
    const created = contactRow(id);
    logActivity(ctx, req, { action: 'created', recordType: 'house.contact', recordId: id, summary: `added ${contactName(created)} to the tradespeople`, url: '/house/contacts' });
    app.bus.publish('house');
    return toContact(created);
  });

  app.patch('/api/house/contacts/:id', ADULT, async (req): Promise<HouseContact> => {
    const current = contactRow(idParam(req));
    updateRow(db, 'house_contacts', current.id, toColumns(parse(contactPatch, req.body), CONTACT_COLUMNS));
    const after = contactRow(current.id);
    const changes = changesOf(toContact(current), toContact(after), {
      name: ['Name', text],
      trade: ['Trade', text],
      company: ['Company', text],
      rating: ['Stars', text],
      wouldUseAgain: ['Would use again', yesNo],
    });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.contact', recordId: current.id, summary: `updated ${contactName(after)}`, changes, url: '/house/contacts' });
    app.bus.publish('house');
    return toContact(after);
  });

  app.delete('/api/house/contacts/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = contactRow(idParam(req));
    const ids = (sql: string) => (db.prepare(sql).all(row.id) as { id: string }[]).map((r) => r.id);
    const links = {
      jobs: ids('SELECT id FROM house_jobs WHERE contact_id = ?'),
      history: ids('SELECT id FROM house_job_history WHERE contact_id = ?'),
      quotes: ids('SELECT id FROM house_project_quotes WHERE contact_id = ?'),
    };
    db.transaction(() => {
      db.prepare('DELETE FROM house_contacts WHERE id = ?').run(row.id);
      // Jobs and quotes keep their history; they just stop pointing at someone who is gone.
      db.prepare('UPDATE house_jobs SET contact_id = NULL WHERE contact_id = ?').run(row.id);
      db.prepare('UPDATE house_job_history SET contact_id = NULL WHERE contact_id = ?').run(row.id);
      db.prepare('UPDATE house_project_quotes SET contact_id = NULL WHERE contact_id = ?').run(row.id);
    })();
    keepDeleted(ctx, req, { recordType: 'house.contact', recordId: row.id, title: contactName(row), snapshot: { contact: row, links } });
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.contact', recordId: row.id, summary: `removed ${contactName(row)} from the tradespeople`, url: '/house/contacts' });
    app.bus.publish('house');
    return { ok: true };
  });

  // Putting a tradesperson back links them to the jobs and quotes they were on (unless someone else is there now).
  app.services.trash?.handler('house.contact', {
    module: 'house',
    restore(snapshot) {
      const { contact, links } = snapshot as { contact: ContactRow; links: { jobs: string[]; history: string[]; quotes: string[] } };
      insertRow(db, 'house_contacts', contact as unknown as Record<string, string | number | null>);
      const relink = (table: string, list: string[]) => {
        const stmt = db.prepare(`UPDATE ${table} SET contact_id = ? WHERE id = ? AND contact_id IS NULL`);
        for (const id of list ?? []) stmt.run(contact.id, id);
      };
      relink('house_jobs', links.jobs);
      relink('house_job_history', links.history);
      relink('house_project_quotes', links.quotes);
      app.bus.publish('house');
    },
  });

  /* ───────── Emergency page ───────── */

  /**
   * What a viewer may see. Adults get everything, including lines still to be filled in.
   * Children and the wall display get only filled-in lines that are not marked for adults.
   */
  function emergency(adult: boolean, display = false): HouseEmergencyInfo {
    const numbers = (db.prepare('SELECT * FROM house_emergency_numbers ORDER BY sort, rowid').all() as NumberRow[]).map(toNumber);
    const places = (db.prepare('SELECT * FROM house_places ORDER BY sort, rowid').all() as PlaceRow[]).map(toPlace);
    const address = ctx.kvGet<string>('address') ?? '';
    return {
      // Everyone walking past can read the wall display: it shows only as much of the address as the family chose.
      address: display ? addressForDisplay(address, settings.get().displayAddress) : address,
      numbers: adult ? numbers : numbers.filter((n) => !n.adultsOnly && n.number !== ''),
      places: adult ? places : places.filter((p) => !p.adultsOnly && p.where !== ''),
      // A public demo shows these as examples; the web app renders them as text, never as links.
      ...(app.config.demo ? { demo: true } : {}),
    };
  }

  // No adult flag: anyone signed in — a child, the wall display — can read this one page. A grown-up whose PIN is
  // waiting to be checked or replaced sees what everyone sees until it is done.
  app.get('/api/house/emergency', async (req): Promise<HouseEmergencyInfo> => emergency(isAdult(req) && !req.homewickPinUpdate, req.auth?.role === 'display'));

  app.put('/api/house/emergency/address', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const { address } = parse(z.object({ address: zText(300) }), req.body);
    const had = (ctx.kvGet<string>('address') ?? '') !== '';
    ctx.kvSet('address', address);
    // The address itself is not written to the log.
    logActivity(ctx, req, { action: 'updated', recordType: 'house.address', recordId: null, summary: address ? (had ? 'changed the home address' : 'added the home address') : 'removed the home address', url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });

  const nextSort = (table: string): number => ((db.prepare(`SELECT MAX(sort) AS s FROM ${table}`).get() as { s: number | null }).s ?? -1) + 1;
  const mustExist = (table: string, id: string, what: string): void => {
    if (!db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id)) throw notFound(what);
  };

  app.post('/api/house/emergency/numbers', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const input = parse(numberCreate, req.body);
    if (input.adultsOnly === undefined) input.adultsOnly = looksPrivate(input.label);
    const id = newId();
    insertRow(db, 'house_emergency_numbers', { ...toColumns(input, { label: 'label', number: 'number', note: 'note', adultsOnly: 'adults_only' }), id, built_in: 0, sort: nextSort('house_emergency_numbers') });
    logActivity(ctx, req, { action: 'created', recordType: 'house.emergency-number', recordId: id, summary: `added “${input.label}” to the emergency numbers`, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });
  app.patch('/api/house/emergency/numbers/:id', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const id = idParam(req);
    mustExist('house_emergency_numbers', id, 'No such number');
    const before = db.prepare('SELECT * FROM house_emergency_numbers WHERE id = ?').get(id) as NumberRow;
    updateRow(db, 'house_emergency_numbers', id, toColumns(parse(numberPatch, req.body), { label: 'label', number: 'number', note: 'note', adultsOnly: 'adults_only' }));
    const after = db.prepare('SELECT * FROM house_emergency_numbers WHERE id = ?').get(id) as NumberRow;
    // The number itself is left out of the log (it might be a code); only that it changed.
    const changes = changesOf(toNumber(before), toNumber(after), { label: ['Name', text], adultsOnly: ['Only grown-ups can see it', yesNo] });
    if (before.number !== after.number) changes.push({ field: 'Number', from: null, to: after.number ? 'changed' : 'removed' });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.emergency-number', recordId: id, summary: `updated “${after.label}” in the emergency numbers`, changes, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });
  app.delete('/api/house/emergency/numbers/:id', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const id = idParam(req);
    mustExist('house_emergency_numbers', id, 'No such number');
    const row = db.prepare('SELECT * FROM house_emergency_numbers WHERE id = ?').get(id) as NumberRow;
    db.prepare('DELETE FROM house_emergency_numbers WHERE id = ?').run(id);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.emergency-number', recordId: id, summary: `removed “${row.label}” from the emergency numbers`, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });

  app.post('/api/house/emergency/places', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const input = parse(placeCreate, req.body);
    if (input.adultsOnly === undefined) input.adultsOnly = looksPrivate(input.label);
    const id = newId();
    insertRow(db, 'house_places', { ...toColumns(input, { label: 'label', where: 'location', adultsOnly: 'adults_only' }), id, built_in: 0, sort: nextSort('house_places') });
    logActivity(ctx, req, { action: 'created', recordType: 'house.place', recordId: id, summary: `added “${input.label}” to where things are`, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });
  app.patch('/api/house/emergency/places/:id', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const id = idParam(req);
    mustExist('house_places', id, 'No such place');
    updateRow(db, 'house_places', id, toColumns(parse(placePatch, req.body), { label: 'label', where: 'location', adultsOnly: 'adults_only' }));
    // Where the spare keys are is never written to the log.
    const label = (db.prepare('SELECT label FROM house_places WHERE id = ?').get(id) as { label: string }).label;
    logActivity(ctx, req, { action: 'updated', recordType: 'house.place', recordId: id, summary: `updated where to find “${label}”`, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });
  app.delete('/api/house/emergency/places/:id', ADULT, async (req): Promise<HouseEmergencyInfo> => {
    const id = idParam(req);
    mustExist('house_places', id, 'No such place');
    const label = (db.prepare('SELECT label FROM house_places WHERE id = ?').get(id) as { label: string }).label;
    db.prepare('DELETE FROM house_places WHERE id = ?').run(id);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.place', recordId: id, summary: `removed “${label}” from where things are`, url: '/house/emergency' });
    app.bus.publish('house');
    return emergency(true);
  });

  return { contacts };
}
