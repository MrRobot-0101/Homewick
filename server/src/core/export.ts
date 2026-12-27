/**
 * Household export: everything the family has entered, for an admin to download and keep or take elsewhere.
 *
 * `GET /api/admin/export?photos=none|display|original&documents=0|1&keepLocation=0|1` (admins) streams
 * `homewick-export-YYYY-MM-DD.tar.gz`, written with node's zlib and the small tar writer below (no extra
 * dependencies):
 *
 *   README.txt         what each file is
 *   household.json     every record of every area, with ids kept so relationships survive
 *   csv/<table>.csv    one spreadsheet per table people use (events, lists, chores, money, renewals,
 *                      vehicles, pets, house, meals, occasions, trips, family members)
 *   photos/<albumId>/<photoId>.<ext>        when asked: display-size copies, or the originals
 *   documents/<attachmentId>/<file name>   when asked: attached documents
 *
 * It includes surprise presents and private notes (it is the household's own data, and only admins can
 * download it). It never includes credentials: sign-ins, PINs, invite codes, wall-display keys, push
 * keys, Google tokens, API keys, the private calendar link, or private calendar-feed addresses.
 * Location is taken out of photos and pictures unless the admin asks to keep it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ExportSummary } from '@homewick/shared';
import { appVersion } from './backup.js';
import { sanitiseSettings } from './settings.js';
import { httpError, localDate, nowIso, parse } from './util.js';

/* ───────────────────────────── A minimal tar writer (POSIX ustar + pax for long names) ───────────────────────────── */

const BLOCK = 512;

function octal(n: number, width: number): string {
  return `${n.toString(8).padStart(width - 1, '0')}\0`;
}

function header(name: string, size: number, mtime: Date, type: '0' | '5' | 'x', prefix = ''): Buffer {
  const h = Buffer.alloc(BLOCK, 0);
  h.write(name, 0, 100, 'utf8');
  h.write(octal(type === '5' ? 0o755 : 0o644, 8), 100, 8, 'ascii');
  h.write(octal(0, 8), 108, 8, 'ascii');
  h.write(octal(0, 8), 116, 8, 'ascii');
  h.write(octal(size, 12), 124, 12, 'ascii');
  h.write(octal(Math.floor(mtime.getTime() / 1000), 12), 136, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii'); // checksum placeholder
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  h.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return h;
}

const pad = (size: number) => Buffer.alloc((BLOCK - (size % BLOCK)) % BLOCK, 0);

/** Split a path into ustar's prefix (≤155 bytes) and name (≤100 bytes), or null when it can't be. */
function splitName(p: string): { name: string; prefix: string } | null {
  if (Buffer.byteLength(p) <= 100) return { name: p, prefix: '' };
  for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) {
    const prefix = p.slice(0, i);
    const name = p.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return { name, prefix };
  }
  return null;
}

function paxRecord(key: string, value: string): string {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}

/** Tar header block(s) for one entry. */
export function tarEntryHeader(p: string, size: number, mtime = new Date(), dir = false): Buffer {
  const type = dir ? '5' : '0';
  const split = splitName(p);
  if (split) return header(split.name, size, mtime, type, split.prefix);
  const pax = Buffer.from(paxRecord('path', p), 'utf8');
  return Buffer.concat([header('PaxHeader', pax.length, mtime, 'x'), pax, pad(pax.length), header(p.slice(-100).replace(/^\/+/, ''), size, mtime, type)]);
}

export type TarSource =
  | { path: string; data: Buffer }
  /** `unread` is called when the file can't be read, so that it can be named to whoever gets the archive. */
  | { path: string; file: string; unread?: () => void; transform?: (buf: Buffer) => Promise<Buffer | null> };

/** A tar stream (uncompressed) of the given entries; entries are produced lazily so memory stays small. */
export async function* tarStream(entries: AsyncIterable<TarSource> | Iterable<TarSource>): AsyncGenerator<Buffer> {
  for await (const e of entries) {
    if ('data' in e) {
      yield tarEntryHeader(e.path, e.data.length);
      yield e.data;
      yield pad(e.data.length);
      continue;
    }
    if (e.transform) {
      let raw: Buffer;
      try {
        raw = await fsp.readFile(e.file);
      } catch {
        e.unread?.();
        continue;
      }
      let buf: Buffer | null;
      try {
        buf = await e.transform(raw);
      } catch {
        buf = null;
      }
      if (!buf) continue;
      yield tarEntryHeader(e.path, buf.length);
      yield buf;
      yield pad(buf.length);
      continue;
    }
    // Opened before its header is written: a file that can't be opened is left out whole.
    let handle: fsp.FileHandle;
    let st: fs.Stats;
    try {
      handle = await fsp.open(e.file, 'r');
    } catch {
      e.unread?.();
      continue;
    }
    try {
      st = await handle.stat();
      yield tarEntryHeader(e.path, st.size, st.mtime);
      let written = 0;
      try {
        for await (const chunk of handle.createReadStream({ autoClose: false })) {
          const b = chunk as Buffer;
          const room = st.size - written;
          if (room <= 0) break;
          const piece = b.length > room ? b.subarray(0, room) : b;
          written += piece.length;
          yield piece;
        }
      } catch {
        e.unread?.(); // part of it, then: the rest of its space is filled with zeros
      }
      if (written < st.size) yield Buffer.alloc(st.size - written, 0); // the file shrank while we read it
      yield pad(st.size);
    } finally {
      await handle.close();
    }
  }
  yield Buffer.alloc(BLOCK * 2, 0);
}

/* ───────────────────────────── What goes in ───────────────────────────── */

/** Tables never exported: sign-ins and keys, and caches or bookkeeping that are not the family's records. */
const EXCLUDED_TABLES = new Set([
  'sessions',
  'invites',
  'display_links',
  'push_subscriptions',
  'notification_deliveries',
  'push_vapid',
  'gcal_oauth_states',
  'settings', // exported, without its secrets, as household.json → household
  'sqlite_sequence',
  '_migrations', // listed in household.json → migrations
  'home_weather_cache',
  'discover_event_cache',
  'discover_postcodes', // where venues are, looked up from public postcode data
  'discover_feed_cache',
  'location_geocode_cache',
  'location_last', // live whereabouts are not a record
  'location_leave_sent',
  'integration_health',
  'backup_runs',
  'backup_restore_tests',
  'backup_settings',
  'platform_trash', // deleted things, kept only so they can be put back
  'attachments_held',
  'assistant_job_keys',
  'renewals_reminder_log',
  'notification_state',
  'smarthome_samples',
  'request_log', // the offline outbox's request ids: bookkeeping, forgotten after two weeks
  // Ember: each person's conversations and memories are private to them (a child's included), so an
  // admin's export never carries them. Briefings, the response cache and pending confirmations are
  // regenerated or short-lived.
  'assistant_conversations',
  'assistant_messages',
  'assistant_briefings',
  'ember_memory',
  'ember_cache',
  'ember_pending',
  // Medicines are health records, private to each person and the carers they choose (an admin is not one
  // by default), so an admin's household export never carries them. Each person downloads their own from
  // Medicines (GET /api/medicines/export); backups keep everything.
  'medicines',
  'medicines_doses',
  'medicines_people',
  // Notifications are messages to one person (a medicine reminder among them): not the household's records.
  'notifications',
  // Plan my day: what each person told Ember they like, what it picked up, their marks, votes, feedback and
  // suggestions are private to that person. Places come from outside providers and are only a cache.
  'planner_taste',
  'planner_taste_topics',
  'planner_signals',
  'planner_place_marks',
  'planner_proactive',
  'planner_proactive_prefs',
  'planner_votes',
  'planner_feedback',
  'planner_confirmations',
  'planner_places',
  'planner_regional',
  'discover_idea_taps',
  'discover_event_marks',
  'discover_kept_marks',
  // Which browsers and phones are trusted, and who has used each, is the server's own bookkeeping, like sign-ins.
  'devices',
  'auth_device_members',
]);

/**
 * Things that belong to one person, not to the household: left out unless they are the exporting admin's own.
 * (Things the household shares but hides from some people, presents for instance, are household records and
 * stay in: the export page says so.) Returns false for a row to leave out.
 */
function belongsInExport(table: string, r: Row, viewerId: string | null, dropped: Set<string>, tables: Record<string, Row[]>): boolean {
  const mine = (v: unknown) => viewerId !== null && v === viewerId;
  const list = (v: unknown): string[] => {
    try {
      const a = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
      return Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  switch (table) {
    case 'albums':
      // A private album with a named owner is that person's alone.
      return r.private !== 1 || !r.private_to || mine(r.private_to);
    case 'photos':
      return !dropped.has(String(r.album_id));
    case 'money_spends':
    case 'money_expenses':
      return r.private !== 1 || mine(r.created_by);
    case 'planner_plans':
      // A plan shared with nobody is its owner's draft.
      return mine(r.owner_id) || list(r.shared_with).length > 0;
    case 'planner_plan_history':
      return !dropped.has(String(r.plan_id));
    case 'planner_challenges':
      return r.scope !== 'personal' || mine(r.owner_id);
    case 'planner_challenge_entries':
      return !dropped.has(String(r.challenge_id));
    case 'platform_activity':
      // Medicines are never exported, so nor is their history; a line meant for certain people stays with them.
      if (r.module === 'medicines' || (typeof r.record_type === 'string' && r.record_type.startsWith('medicines'))) return false;
      if (r.record_id !== null && r.record_id !== undefined && dropped.has(String(r.record_id))) return false;
      // A file that is gone takes its history with it where the record hid it from this person.
      if (r.module === 'attachments' && list(r.hidden_from).some(mine) && !tables.attachments?.some((a) => a.id === r.record_id)) return false;
      return list(r.member_ids).length === 0 || list(r.member_ids).some(mine);
    case 'attachments': {
      // Files go with their record: not there when it was left out, or is waiting in Recently deleted.
      const owners = OWNER_TABLES[String(r.owner_type)];
      if (owners && !tables[owners]?.some((o) => o.id === r.owner_id)) return false;
      return !String(r.owner_type ?? '').startsWith('medicines') && !dropped.has(String(r.owner_id));
    }
    // Saved and hidden offers, one's own Discover choices and who one shares a location with.
    case 'discover_offer_marks':
    case 'location_prefs':
    case 'location_own_say':
      return mine(r.member_id);
    case 'discover_prefs':
      return !String(r.scope).startsWith('member:') || mine(String(r.scope).slice('member:'.length));
    default:
      return true;
  }
}

/** The records files hang off, by the owner type they are filed under. */
export const OWNER_TABLES: Record<string, string> = {
  'house.item': 'house_items',
  'house.job': 'house_jobs',
  'house.mortgage': 'house_mortgages',
  'house.utility': 'house_utilities',
  'house.reading': 'house_meter_readings',
  'house.project': 'house_projects',
  'house.quote': 'house_project_quotes',
  'house.move': 'house_moves',
  'meals.recipe': 'meals_recipes',
  'money.payment': 'money_payments',
  'money.expense': 'money_expenses',
  'occasions.gift': 'occasions_gifts',
  'occasions.bucket': 'occasions_bucket',
  'pets.pet': 'pets',
  'pets.appointment': 'pets_appointments',
  'pets.insurance': 'pets_insurance',
  'pets.record': 'pets_records',
  'renewals.renewal': 'renewals',
  'trips.trip': 'trips',
  'trips.booking': 'trips_bookings',
  'vehicles.vehicle': 'vehicles',
  'vehicles.service': 'vehicles_services',
};

/** Worked through in this order, so a record's photos, files and history follow it out. */
const FILTER_ORDER = [
  'albums',
  'photos',
  'money_spends',
  'money_expenses',
  'planner_plans',
  'planner_plan_history',
  'planner_challenges',
  'planner_challenge_entries',
  'discover_offer_marks',
  'discover_prefs',
  'location_prefs',
  'location_own_say',
  'attachments',
  'platform_activity',
];

/** Columns that hold credentials, wherever they appear. */
const SECRET_COLUMN = /((^|_)(token|access_token|refresh_token|sync_token|secret|client_secret|password|api_key|apikey|private_key|p256dh|auth)|_hash)$/i;
/** Key/value tables: rows whose key names a credential are left out. */
const SECRET_KEY = /(token|secret|password|api_?key|private|credential|pin)/i;

/** Spreadsheets, by the area people know them as. Only tables that exist are written. */
export const CSV_TABLES: { area: string; tables: string[] }[] = [
  { area: 'Family members', tables: ['members'] },
  { area: 'Calendar', tables: ['calendar_events', 'calendar_categories', 'event_guests', 'event_bookings', 'guests', 'cost_shares'] },
  { area: 'Lists', tables: ['lists', 'list_items'] },
  { area: 'Chores', tables: ['chores', 'chore_completions'] },
  { area: 'Money', tables: ['money_payments', 'money_spends', 'money_expenses', 'money_incomes', 'money_goals', 'money_goal_contributions', 'money_categories'] },
  { area: 'Renewals', tables: ['renewals', 'renewals_history'] },
  { area: 'Vehicles', tables: ['vehicles', 'vehicles_dates', 'vehicles_fuel', 'vehicles_charges', 'vehicles_services', 'vehicles_odometer'] },
  { area: 'Pets', tables: ['pets', 'pets_appointments', 'pets_records', 'pets_meds', 'pets_health', 'pets_weights', 'pets_insurance', 'pets_costs'] },
  { area: 'Our home', tables: ['house_items', 'house_jobs', 'house_job_history', 'house_contacts', 'house_utilities', 'house_meters', 'house_meter_readings', 'house_projects', 'house_mortgages', 'house_moves', 'house_move_steps', 'house_move_addresses'] },
  { area: 'Meals', tables: ['meals_recipes', 'meals_plan', 'meals_inventory'] },
  { area: 'Occasions', tables: ['occasions_items', 'occasions_people', 'occasions_gifts', 'occasions_wishlist', 'occasions_bucket', 'occasions_date_ideas', 'occasions_notes'] },
  { area: 'Trips', tables: ['trips', 'trips_bookings', 'trips_packing', 'trips_spends', 'trips_plan_items', 'trips_documents', 'trips_ideas'] },
  { area: 'Photos', tables: ['albums', 'photos'] },
  { area: 'Documents', tables: ['attachments'] },
];

const LABELS: Record<string, string> = {
  members: 'Family members',
  calendar_events: 'Calendar events',
  calendar_categories: 'Calendar categories',
  event_guests: 'Calendar: guests on events',
  event_bookings: 'Calendar: group bookings',
  guests: 'Guests',
  cost_shares: 'Shared costs: who pays what',
  lists: 'Lists',
  list_items: 'List items',
  chores: 'Chores',
  chore_completions: 'Chores done',
};
const labelOf = (table: string, area: string) => LABELS[table] ?? `${area}: ${table.replace(/^[a-z]+_/, '').replace(/_/g, ' ')}`;

type Row = Record<string, unknown>;

/** Everything secret the household has entered, so that no copy of it can slip out in a free-text field. */
function knownSecrets(app: FastifyInstance): string[] {
  const out: string[] = [];
  try {
    const i = app.settings.get().integrations;
    out.push(i.ticketmasterApiKey, i.anthropicApiKey, i.googleClientSecret, i.dvlaApiKey, i.homeAssistantToken);
    // The server's own, where a saved one is used first.
    out.push(app.config.ticketmasterApiKey, app.config.anthropicApiKey, app.config.googleClientSecret, app.config.dvlaApiKey);
  } catch {
    /* ignore */
  }
  // Homewick Cloud's AI gateway credential is never stored, but no copy of it may leave in an export either.
  if (app.config.aiGateway?.token) out.push(app.config.aiGateway.token);
  // Any value stored under a secret-looking key in a key/value table (the private calendar link token, say).
  for (const t of kvTables(app)) {
    try {
      for (const r of app.db.prepare(`SELECT key, value FROM "${t}"`).all() as { key: string; value: unknown }[]) {
        if (SECRET_KEY.test(r.key) && typeof r.value === 'string') out.push(r.value);
      }
    } catch {
      /* not a plain key/value table */
    }
  }
  return out.filter((s) => typeof s === 'string' && s.length >= 6);
}

function tableNames(app: FastifyInstance): string[] {
  return (app.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as { name: string }[]).map((r) => r.name);
}

function kvTables(app: FastifyInstance): string[] {
  return tableNames(app).filter((t) => {
    const cols = (app.db.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name);
    return cols.includes('key') && cols.includes('value');
  });
}

/** A calendar feed's address can carry a private token (Google's "secret address"): keep only where it points. */
function redactFeedUrl(url: unknown): unknown {
  if (typeof url !== 'string') return url;
  try {
    const u = new URL(url.replace(/^webcal:/i, 'https:'));
    return `${u.protocol}//${u.host}/… (full address not exported: it may be private)`;
  } catch {
    return '(address not exported)';
  }
}

/** Rows of a table with credentials taken out. */
export function exportRows(app: FastifyInstance, table: string, secrets: string[]): Row[] {
  const cols = (app.db.prepare(`PRAGMA table_info("${table}")`).all() as { name: string }[]).map((c) => c.name);
  const isKv = cols.includes('key') && cols.includes('value');
  const keep = cols.filter((c) => !SECRET_COLUMN.test(c));
  if (!keep.length) return [];
  const rows = app.db.prepare(`SELECT ${keep.map((c) => `"${c}"`).join(', ')} FROM "${table}"`).all() as Row[];
  const out: Row[] = [];
  for (const r of rows) {
    if (isKv && typeof r.key === 'string' && SECRET_KEY.test(r.key)) continue;
    if (table === 'calendar_feeds' && 'url' in r) r.url = redactFeedUrl(r.url);
    // A source's settings can hold a private calendar address or a key, and so can what it remembers between runs.
    if (table === 'discover_sources') {
      for (const c of ['config', 'cursor']) if (r[c]) r[c] = '(not exported: it may hold a private address)';
    }
    for (const [k, v] of Object.entries(r)) {
      if (typeof v === 'string' && secrets.some((s) => v.includes(s))) r[k] = '(removed: contained a key)';
      else if (Buffer.isBuffer(v)) r[k] = v.toString('base64');
    }
    out.push(r);
  }
  return out;
}

/**
 * A semicolon or tab with a formula after it. After a "+" or "-" it takes more than words to be one (a bracket, a
 * sum, a function call or a "|"), so ";-)" and "; -20 to pay" stay as written.
 */
const INNER_FORMULA = /([;\t]\s*)(?=[=@]|[+\-](?:(?:[^\S\t]|[+\-])*(?:[=@(]|\d[\d.]* *[*/^&+\-])|[^;\t]*?(?:\||[\p{L}\p{N}_.]\()))/gu;

/** One CSV cell. Cells that a spreadsheet would run as a formula get a leading apostrophe. */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  // Formulas are marked after a semicolon or tab too, and after leading spaces.
  s = s.replace(INNER_FORMULA, "$1'");
  if (/^(\s*[=+\-@]|[\t\r])/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Row[]): string {
  if (!rows.length) return '';
  const cols = Object.keys(rows[0]!);
  return `﻿${[cols.map(csvCell).join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))].join('\r\n')}\r\n`;
}

const safeName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 120) || 'file';

export interface ExportOptions {
  photos: 'none' | 'display' | 'original';
  documents: boolean;
  keepLocation: boolean;
}

const README = (o: ExportOptions, when: string, skipped: string[]) => `Homewick household export
=======================

Made ${when} by Homewick ${appVersion()}.

This is everything your household has entered into Homewick, INCLUDING surprise presents, private notes
and adults-only records. Keep it somewhere safe and don't share it with anyone who shouldn't see that.

What's in here
--------------
household.json
    Every record of every area, one list per database table, with each record's id kept, so links
    between records survive (a list item's "list_id" is the "id" of its list, a gift's "recipient_id"
    is a family member's or person's "id", and so on). Fields holding lists or details are stored as
    JSON text, exactly as Homewick keeps them. Amounts named "..._pence" are in pence; other amounts are
    in pounds. Dates are YYYY-MM-DD and times are ISO 8601 (UTC unless they say otherwise).
    "household" holds your settings, and "migrations" lists the database updates this copy has had.

csv/
    The same records as spreadsheets, one per table people use (calendar, lists, chores, money,
    renewals, vehicles, pets, our home, meals, occasions, trips, family members, photos, documents).
    They open in Excel, Numbers, LibreOffice or Google Sheets.
${
  o.photos === 'none'
    ? ''
    : `
photos/<album id>/<photo id>.<type>
    ${o.photos === 'original' ? 'The photos as they were uploaded.' : 'Screen-sized copies of the photos (about 1920 pixels across).'} Match them to albums and captions
    with "photos" and "albums" in household.json or csv/.${o.keepLocation ? '' : '\n    Where a photo was taken has been removed from them.'}
`
}${
  o.documents
    ? `
documents/<document id>/<file name>
    Every attached document (receipts, manuals, policies...). "attachments" in household.json says
    what each one belongs to ("owner_type" and "owner_id").${o.keepLocation ? '' : ' Location has been removed from pictures.'}
`
    : ''
}
What's NOT in here
------------------
Passwords, PINs, sign-ins, invite codes, wall-display keys, notification keys, Google sign-in tokens,
API keys, Home Assistant's token, the private address of Homewick's calendar link and the full addresses
of calendar and deal feeds (they can contain private keys). Deleted things waiting in Recently deleted, live
locations, and caches are not included either. Nor is anything that belongs to one person and
not to the household: Ember conversations and memories, what Ember knows about each person and
their unshared plans, other people's private albums and private spending, saved and hidden offers,
who each person shares their location with, notifications, and
medicines, which are private to each person and the carers they choose (each person can download
their own from Medicines). A backup (Settings → Backups) is the way to keep a
complete copy that Homewick can be restored from; this export is for keeping and reading your data.
${skipped.length ? `\nFiles left out because they couldn't be read or cleaned:\n${skipped.map((s) => `  ${s}`).join('\n')}\n` : ''}`;

/** The addresses of the community calendars, as entered and as fetched: an event with no page of its own links to one. */
function privateFeeds(app: FastifyInstance): Set<string> {
  const out = new Set<string>();
  try {
    const row = app.db.prepare("SELECT config FROM discover_sources WHERE id = 'icsfeeds'").get() as { config: string } | undefined;
    for (const url of JSON.parse(row?.config ?? '[]') as unknown[]) {
      if (typeof url !== 'string' || !url) continue;
      out.add(url).add(url.replace(/^webcals?:\/\//i, 'https://'));
    }
  } catch {
    /* no such table, or nothing readable */
  }
  return out;
}

/** A reminder's firing says when somebody arrived or left: kept only where the app shows it to this person. */
function hideFiring(app: FastifyInstance, rows: Row[], viewerId: string | null): void {
  const shown = new Map((viewerId ? (app.services.location?.remindersFor?.(viewerId) ?? []) : []).map((r) => [r.id, r]));
  for (const r of rows) {
    const seen = shown.get(String(r.id));
    // With no answer for it, a used-up one-off reads as still waiting, as it does in the app.
    r.active = (seen ? seen.active : r.active || (!r.repeats && r.last_fired_at !== null)) ? 1 : 0;
    r.last_fired_at = seen?.lastFiredAt ?? null;
  }
}

/** An outing counted for a challenge keeps its title and town only while its plan is this person's to see. */
function hideOutings(entries: Row[], plans: Row[], viewerId: string | null): void {
  const byId = new Map(plans.map((p) => [p.id, p]));
  for (const e of entries) {
    if (e.source !== 'outing') continue;
    const plan = byId.get(e.plan_id);
    const shared = plan && typeof plan.shared_with === 'string' ? plan.shared_with : '';
    if (plan && viewerId !== null && (plan.owner_id === viewerId || shared.includes(JSON.stringify(viewerId)))) continue;
    e.title = 'An outing';
    e.town = null;
  }
}

/**
 * The tables as this person's export holds them: secrets taken out, and what isn't theirs to have left out.
 * `only` reads just those tables (the Export page's counts).
 */
function exportedTables(app: FastifyInstance, viewerId: string | null, only?: Set<string>): Record<string, Row[]> {
  const secrets = knownSecrets(app);
  const feeds = privateFeeds(app);
  const tables: Record<string, Row[]> = {};
  for (const t of tableNames(app)) {
    if (EXCLUDED_TABLES.has(t) || (only && !only.has(t))) continue;
    tables[t] = exportRows(app, t, secrets);
    for (const r of tables[t]!) for (const [k, v] of Object.entries(r)) if (typeof v === 'string' && feeds.has(v)) r[k] = redactFeedUrl(v);
  }
  // Ids of the records left out, so what hangs off them goes too.
  const dropped = new Set<string>();
  for (const t of FILTER_ORDER) {
    if (!tables[t]) continue;
    tables[t] = tables[t]!.filter((r) => {
      const keep = belongsInExport(t, r, viewerId, dropped, tables);
      if (!keep && r.id !== undefined && r.id !== null) dropped.add(String(r.id));
      return keep;
    });
  }
  hideOutings(tables.planner_challenge_entries ?? [], tables.planner_plans ?? [], viewerId);
  hideFiring(app, tables.place_reminders ?? [], viewerId);
  return tables;
}

/** The household as one JSON document, CSVs, and (optionally) files. */
export async function* exportEntries(app: FastifyInstance, o: ExportOptions, viewerId: string | null = null): AsyncGenerator<TarSource> {
  const when = nowIso();
  const root = `homewick-export-${localDate(app.settings.get().timezone || 'Europe/London')}`;
  const tables = exportedTables(app, viewerId);
  const settings = sanitiseSettings(app.settings.get(), false);
  const { integrations: _integrations, ...household } = settings;
  const doc = {
    format: 'homewick-export',
    formatVersion: 1,
    exportedAt: when,
    appVersion: appVersion(),
    // A deal feed's address can carry a private token, like a calendar feed's.
    household: { ...household, integrations: { dealFeeds: app.settings.get().integrations.dealFeeds.map(redactFeedUrl) } },
    migrations: (app.db.prepare('SELECT id FROM _migrations ORDER BY applied_at, id').all() as { id: string }[]).map((r) => r.id),
    tables,
  };
  yield { path: `${root}/household.json`, data: Buffer.from(JSON.stringify(doc, null, 1)) };

  for (const { tables: names } of CSV_TABLES) {
    for (const t of names) {
      if (!tables[t]) continue;
      yield { path: `${root}/csv/${t}.csv`, data: Buffer.from(toCsv(tables[t]!) || '﻿(no records)\r\n') };
    }
  }

  const skipped: string[] = [];
  const clean = async (buf: Buffer, label: string): Promise<Buffer | null> => {
    if (o.keepLocation) return buf;
    try {
      const { withoutLocation } = await import('../modules/attachments/location.js');
      return (await withoutLocation(buf)).data;
    } catch {
      skipped.push(label);
      return null;
    }
  };

  if (o.photos !== 'none') {
    const dir = path.join(app.config.dataDir, 'photos');
    const photos = (tables.photos ?? []) as { id: string; album_id: string; original_ext?: string }[];
    for (const p of photos) {
      if (!/^[A-Za-z0-9_-]+$/.test(String(p.id)) || !/^[A-Za-z0-9_-]+$/.test(String(p.album_id))) continue;
      if (o.photos === 'display') {
        // Display copies are made by sharp and carry no metadata.
        const label = `photos/${p.album_id}/${p.id}.webp`;
        yield { path: `${root}/${label}`, file: path.join(dir, p.album_id, `${p.id}.display.webp`), unread: () => skipped.push(label) };
      } else {
        const ext = /^[a-z0-9]{1,5}$/.test(String(p.original_ext ?? '')) ? String(p.original_ext) : 'jpg';
        const label = `photos/${p.album_id}/${p.id}.${ext}`;
        yield {
          path: `${root}/${label}`,
          file: path.join(dir, p.album_id, `${p.id}.original.${ext}`),
          unread: () => skipped.push(label),
          transform: (buf) => clean(buf, label),
        };
      }
    }
  }

  if (o.documents) {
    const dir = path.join(app.config.dataDir, 'attachments');
    const docs = (tables.attachments ?? []) as { id: string; name: string; mime?: string; keep_location?: number }[];
    for (const d of docs) {
      if (!/^[A-Za-z0-9_-]+$/.test(String(d.id))) continue;
      const isImage = typeof d.mime === 'string' && d.mime.startsWith('image/');
      const file = path.join(dir, `${d.id}.file`);
      const out = `${root}/documents/${d.id}/${safeName(String(d.name ?? 'file'))}`;
      const unread = () => skipped.push(`documents/${d.id}`);
      if (isImage && !d.keep_location) yield { path: out, file, unread, transform: (buf) => clean(buf, `documents/${d.id}`) };
      else yield { path: out, file, unread };
    }
  }

  // Last, so it can list anything that had to be left out.
  yield { path: `${root}/README.txt`, data: Buffer.from(README(o, when, skipped)) };
}

const optionsSchema = z.object({
  photos: z.enum(['none', 'display', 'original']).default('none'),
  documents: z.enum(['0', '1']).default('0'),
  keepLocation: z.enum(['0', '1']).default('0'),
  ticket: z.string().max(80).default(''),
});

/** A download ticket is good for one download, by the admin who asked, within this long. */
const TICKET_MS = 2 * 60_000;

export function registerExport(app: FastifyInstance): void {
  app.get('/api/admin/export/summary', { config: { admin: true } }, async (req): Promise<ExportSummary> => {
    // Counted as the download will hold them, for whoever is asking.
    const read = new Set([...CSV_TABLES.flatMap((c) => c.tables), ...FILTER_ORDER, ...Object.values(OWNER_TABLES)]);
    read.delete('platform_activity'); // not counted, and long
    const rows = exportedTables(app, req.auth!.memberId, read);
    const tables: ExportSummary['tables'] = [];
    for (const { area, tables: ts } of CSV_TABLES) for (const t of ts) if (rows[t]) tables.push({ file: `csv/${t}.csv`, label: labelOf(t, area), rows: rows[t]!.length });
    const sizeOf = (files: string[]) => files.reduce((n, f) => n + (fs.existsSync(f) ? fs.statSync(f).size : 0), 0);
    const photoRows = (rows.photos ?? []) as { id: string; album_id: string; original_ext: string }[];
    const docRows = (rows.attachments ?? []) as { id: string }[];
    const pdir = path.join(app.config.dataDir, 'photos');
    return {
      tables,
      photos: { count: photoRows.length, bytes: sizeOf(photoRows.map((p) => path.join(pdir, p.album_id, `${p.id}.original.${p.original_ext}`))) },
      documents: { count: docRows.length, bytes: sizeOf(docRows.map((d) => path.join(app.config.dataDir, 'attachments', `${d.id}.file`))) },
    };
  });

  // The download is a plain link (the browser streams it to disk), so it cannot carry a PIN. The admin confirms
  // with their PIN here and gets a ticket for one download; being signed in is not enough to take a copy of
  // everything, so a phone left unlocked cannot be used to.
  const tickets = new Map<string, { memberId: string; expires: number }>();
  const ticketKey = (ticket: string) => crypto.createHash('sha256').update(ticket).digest('hex');
  app.post('/api/admin/export/ticket', { config: { admin: true } }, async (req): Promise<{ ticket: string; expiresInSeconds: number }> => {
    const body = (req.body ?? {}) as { parentPin?: unknown };
    const parent = app.homewickAuth.confirmParent(req, body.parentPin);
    const now = Date.now();
    for (const [k, v] of tickets) if (v.expires <= now) tickets.delete(k);
    const ticket = crypto.randomBytes(24).toString('base64url');
    tickets.set(ticketKey(ticket), { memberId: parent.id, expires: now + TICKET_MS });
    return { ticket, expiresInSeconds: TICKET_MS / 1000 };
  });

  app.get('/api/admin/export', { config: { admin: true } }, async (req, reply) => {
    const q = parse(optionsSchema, req.query ?? {});
    const held = tickets.get(ticketKey(q.ticket));
    tickets.delete(ticketKey(q.ticket));
    if (!q.ticket || !held || held.expires <= Date.now() || held.memberId !== req.auth?.memberId) {
      throw httpError(403, 'pin_required', 'Confirm with your PIN to download the export.');
    }
    const o: ExportOptions = { photos: q.photos, documents: q.documents === '1', keepLocation: q.keepLocation === '1' };
    const day = localDate(app.settings.get().timezone || 'Europe/London');
    app.services.activity?.record({
      module: 'admin',
      action: 'exported',
      recordType: 'household',
      recordId: null,
      summary: `Downloaded a household export${o.photos !== 'none' ? ' with photos' : ''}${o.documents ? `${o.photos !== 'none' ? ' and' : ' with'} documents` : ''}`,
      actor: req,
      adminOnly: true,
    });
    const gzip = zlib.createGzip({ level: 6 });
    const source = Readable.from(tarStream(exportEntries(app, o, held.memberId)));
    source.on('error', (err) => {
      app.log.error({ err }, 'household export failed');
      gzip.destroy(err);
    });
    reply
      .header('content-type', 'application/gzip')
      .header('content-disposition', `attachment; filename="homewick-export-${day}.tar.gz"`)
      .header('cache-control', 'no-store')
      .header('x-content-type-options', 'nosniff');
    return reply.send(source.pipe(gzip));
  });
}
