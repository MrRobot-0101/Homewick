/**
 * Bin days from the council: one connection per household, refreshed nightly.
 *
 * How the dates combine with what the family entered by hand (the rule lives
 * in ../bins.ts, `scheduled`):
 *
 *  - a bin the connection feeds takes its collections from the fetched dates
 *    for as long as they reach — up to the last fetched date its repeat rule
 *    is not consulted at all;
 *  - after the last fetched date the bin's own repeat rule carries on, if it
 *    has one, and those collections are flagged `estimated`;
 *  - moves and cancellations the family entered still apply on top;
 *  - bins the connection does not feed behave exactly as before.
 *
 * Refreshing: a ten-minute tick (`council-bins`) fetches when the connection's
 * `next_refresh_at` has passed — once a night between 02:00 and 05:00 local
 * time, at a random minute — or when a fed bin's fetched dates have run out
 * and the last attempt was six hours ago or more. A failed fetch is tried
 * again after about six hours; the last known dates stay in use meanwhile.
 * After failures on three days running the admins get one notification; the
 * next success clears all of that.
 *
 * Files: types.ts (provider interface, failures, tidying), list.ts +
 * councils.json (the helper's council list), helper.ts (the optional Python
 * helper), builtin/ (councils built in), match.ts (name/colour/icon guesses).
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type {
  Bin,
  CouncilAddress,
  CouncilBinMapping,
  CouncilBinsStatus,
  CouncilCheckResult,
  CouncilCollection,
  CouncilConnection,
  CouncilDisconnectResult,
  CouncilFailure,
  CouncilInfo,
  ID,
  IsoDate,
  SessionRole,
} from '@homewick/shared';
import { dataFetch } from '../../../core/data-proxy.js';
import type { Migration } from '../../../core/types.js';
import { addDays, badRequest, httpError, localDate, notFound, parse, zonedToUtc } from '../../../core/util.js';
import type { BinsInternals } from '../bins.js';
import { queryString, reportHealth, safeTimezone } from '../common.js';
import { builtinCouncils } from './builtin/index.js';
import { createHelper, type Helper } from './helper.js';
import { installedCouncils, snapshotCouncils, type CouncilEntry } from './list.js';
import { lookFor, suggestBins, tidyName } from './match.js';
import {
  LookupFailure,
  failureMessage,
  normaliseCollections,
  normalisePostcode,
  normaliseType,
  typeKey,
  type BuiltinCouncil,
  type FetchFn,
  type LookupDetails,
  type RawCollection,
} from './types.js';

export const councilMigrations: Migration[] = [
  {
    id: 'home-005-council',
    sql: `
      CREATE TABLE home_council (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        council_id TEXT NOT NULL,
        council_name TEXT NOT NULL,
        provider TEXT NOT NULL,
        postcode TEXT NOT NULL DEFAULT '',
        house_number TEXT NOT NULL DEFAULT '',
        uprn TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL DEFAULT '',
        address_label TEXT NOT NULL DEFAULT '',
        mappings TEXT NOT NULL DEFAULT '[]',
        collections TEXT NOT NULL DEFAULT '[]',
        last_fetched_at TEXT,
        last_attempt_at TEXT,
        last_error TEXT,
        consecutive_failures INTEGER NOT NULL DEFAULT 0,
        failed_days INTEGER NOT NULL DEFAULT 0,
        last_failed_day TEXT,
        alerted INTEGER NOT NULL DEFAULT 0,
        next_refresh_at TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export const TICK_EVERY_MS = 10 * MINUTE;
/** A failed fetch is tried again after this long (plus up to a quarter of an hour). */
export const RETRY_AFTER_MS = 6 * HOUR;
/** The nightly fetch happens at a random moment in the three hours from this local time. */
export const NIGHTLY_FROM = '02:00';
export const NIGHTLY_WINDOW_MS = 3 * HOUR;
/** Failures on this many days running → one notification to the admins. */
export const ALERT_AFTER_FAILED_DAYS = 3;
/** Pause between two checks, or two address searches, from the set-up screen. */
export const CHECK_COOLDOWN_MS = 3_000;
/** A successful check is reused by a save that follows within this long, so the council is not asked twice. */
const CHECK_REUSE_MS = 10 * MINUTE;

/* ───────────────────────────────── State ─────────────────────────────────── */

export interface CouncilState {
  /** How built-in providers reach the council. Tests swap in a scripted fake. */
  fetch: FetchFn;
  /** The clock, for refresh timing and cooldowns. */
  now: () => Date;
  /** 0..1, for the jitter in refresh times. */
  random: () => number;
  helper: Helper;
  /** One pass of the background job: fetch if it is time. Says what it did. */
  tick(): Promise<'no-connection' | 'not-due' | 'refreshed' | 'failed'>;
}

const states = new WeakMap<FastifyInstance, CouncilState>();

/** The council connection's state for an app (tests use it to script the council and move the clock). */
export function councilState(app: FastifyInstance): CouncilState {
  const state = states.get(app);
  if (!state) throw new Error('The home module is not registered on this app');
  return state;
}

/* ───────────────────────────────── Storage ───────────────────────────────── */

interface Row {
  council_id: string;
  council_name: string;
  provider: string;
  postcode: string;
  house_number: string;
  uprn: string;
  url: string;
  address_label: string;
  mappings: string;
  collections: string;
  last_fetched_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
  consecutive_failures: number;
  failed_days: number;
  last_failed_day: string | null;
  alerted: number;
  next_refresh_at: string | null;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

/* ───────────────────────────────── Councils ──────────────────────────────── */

interface Resolved {
  info: CouncilInfo;
  /** The helper's entry (helper councils). */
  entry: CouncilEntry | null;
  builtin: BuiltinCouncil | null;
}

const fromEntry = (e: CouncilEntry): CouncilInfo => ({
  id: e.id,
  name: e.name,
  aliases: e.aliases,
  provider: 'helper',
  addressSearch: false,
  fields: e.fields,
  urlTemplate: e.urlTemplate,
  needsBrowser: e.needsBrowser,
  note: e.note,
});

const fromBuiltin = (b: BuiltinCouncil, entry: CouncilEntry | undefined): CouncilInfo => ({
  id: b.id,
  name: b.name,
  aliases: b.aliases ?? entry?.aliases ?? [],
  provider: 'builtin',
  addressSearch: typeof b.searchAddresses === 'function',
  fields: b.fields,
  urlTemplate: null,
  needsBrowser: false,
  note: b.note ?? '',
});

/** Built-in councils first, then the helper's, each by name. A council with a built-in provider always uses it. */
function resolveCouncils(helperList: CouncilEntry[]): Map<string, Resolved> {
  const byId = new Map(helperList.map((e) => [e.id, e]));
  const out = new Map<string, Resolved>();
  for (const b of [...builtinCouncils].sort((a, c) => a.name.localeCompare(c.name, 'en-GB'))) {
    out.set(b.id, { info: fromBuiltin(b, byId.get(b.id)), entry: null, builtin: b });
  }
  for (const e of helperList) if (!out.has(e.id)) out.set(e.id, { info: fromEntry(e), entry: e, builtin: null });
  return out;
}

/* ───────────────────────────────── Schemas ───────────────────────────────── */

const text = (max: number) => z.string().max(max).optional();
const lookupFields = {
  councilId: z.string().min(1).max(100),
  postcode: text(20),
  houseNumber: text(200),
  uprn: text(60),
  url: text(2100),
  addressLabel: text(300),
};
const lookupSchema = z.object(lookupFields);
const typeField = z.string().min(1).max(200);
const mappingSchema = z.discriminatedUnion('action', [
  z.object({ type: typeField, action: z.literal('existing'), binId: z.string().min(1) }),
  z.object({
    type: typeField,
    action: z.literal('new'),
    name: z.string().trim().min(1).max(60).optional(),
    color: z
      .string()
      .trim()
      .regex(/^#[0-9a-fA-F]{6}$/, 'expected a hex colour like #2E7D32')
      .optional(),
    icon: z.string().trim().min(1).max(16).optional(),
  }),
  z.object({ type: typeField, action: z.literal('ignore') }),
]);
const connectionSchema = z.object({ ...lookupFields, mappings: z.array(mappingSchema).max(200).optional(), createMissing: z.boolean().optional() });
const addressSearchSchema = z.object({ councilId: z.string().min(1).max(100), postcode: z.string().max(20) });

// eslint-disable-next-line no-control-regex
const oneLine = (s: string | undefined) => (s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The address details for a council, checked and tidied: only the boxes that
 * council uses are kept (nothing else is ever passed on), and each must look
 * like what it claims to be. Throws a 400 saying which box is wrong.
 */
export function detailsFor(info: CouncilInfo, input: z.infer<typeof lookupSchema>, urlHost: string | null): LookupDetails {
  const f = info.fields;
  const details: LookupDetails = { postcode: '', houseNumber: '', uprn: '', url: '', addressLabel: oneLine(input.addressLabel).slice(0, 200) };

  if (f.postcode) {
    const raw = oneLine(input.postcode);
    if (!raw) throw badRequest('postcode: enter your postcode');
    const postcode = normalisePostcode(raw);
    if (!postcode) throw badRequest("postcode: that doesn't look like a UK postcode");
    details.postcode = postcode;
  }
  if (f.houseNumber) {
    details.houseNumber = oneLine(input.houseNumber);
    if (details.houseNumber.length > 100) throw badRequest('houseNumber: that is too long');
  }
  if (f.uprn) {
    details.uprn = oneLine(input.uprn).replace(/\s+/g, '');
    if (details.uprn && !/^[A-Za-z0-9]{1,20}$/.test(details.uprn)) throw badRequest('uprn: a UPRN is a number of up to 12 digits');
  }
  if (info.addressSearch) {
    if (!details.uprn) throw badRequest('uprn: choose your address from the list first');
  } else if (f.houseNumber && f.uprn) {
    if (!details.houseNumber && !details.uprn) throw badRequest('houseNumber: enter your house name or number, or your UPRN');
  } else {
    if (f.houseNumber && !details.houseNumber) throw badRequest('houseNumber: enter your house name or number');
    if (f.uprn && !details.uprn) throw badRequest('uprn: enter your UPRN');
  }
  if (f.url) {
    const raw = oneLine(input.url);
    if (!raw) throw badRequest('url: paste the web address of your bin-day page');
    if (raw.length > 2000) throw badRequest('url: that web address is too long');
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw badRequest('url: that is not a complete web address (it should start with https://)');
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw badRequest('url: the web address should start with https://');
    if (/X{4,}/.test(raw)) throw badRequest('url: replace the XXXX part with the details from your own bin-day page');
    // The helper will fetch this address from the server, so it has to be the council's own site.
    const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
    if (urlHost && bare(parsed.hostname) !== bare(urlHost)) throw badRequest(`url: the web address should be on ${urlHost}`);
    details.url = parsed.href;
  }
  return details;
}

const hostOf = (url: string | null): string | null => {
  try {
    return url ? new URL(url).hostname : null;
  } catch {
    return null;
  }
};

/* ─────────────────────────────────── Module ────────────────────────────────── */

export function registerCouncil(app: FastifyInstance, bins: BinsInternals): CouncilState {
  const db = app.db;
  const q = {
    get: db.prepare('SELECT * FROM home_council WHERE id = 1'),
    remove: db.prepare('DELETE FROM home_council WHERE id = 1'),
    upsert: db.prepare(
      `INSERT INTO home_council (id, council_id, council_name, provider, postcode, house_number, uprn, url, address_label, mappings, collections,
         last_fetched_at, last_attempt_at, last_error, consecutive_failures, failed_days, last_failed_day, alerted, next_refresh_at, created_at)
       VALUES (1, @council_id, @council_name, @provider, @postcode, @house_number, @uprn, @url, @address_label, @mappings, @collections,
         @last_fetched_at, @last_attempt_at, @last_error, @consecutive_failures, @failed_days, @last_failed_day, @alerted, @next_refresh_at, @created_at)
       ON CONFLICT(id) DO UPDATE SET council_id = excluded.council_id, council_name = excluded.council_name, provider = excluded.provider,
         postcode = excluded.postcode, house_number = excluded.house_number, uprn = excluded.uprn, url = excluded.url,
         address_label = excluded.address_label, mappings = excluded.mappings, collections = excluded.collections,
         last_fetched_at = excluded.last_fetched_at, last_attempt_at = excluded.last_attempt_at, last_error = excluded.last_error,
         consecutive_failures = excluded.consecutive_failures, failed_days = excluded.failed_days, last_failed_day = excluded.last_failed_day,
         alerted = excluded.alerted, next_refresh_at = excluded.next_refresh_at`,
    ),
    setMappings: db.prepare('UPDATE home_council SET mappings = ? WHERE id = 1'),
    success: db.prepare(
      `UPDATE home_council SET collections = @collections, last_fetched_at = @at, last_attempt_at = @at, last_error = NULL,
         consecutive_failures = 0, failed_days = 0, last_failed_day = NULL, alerted = 0, next_refresh_at = @next WHERE id = 1`,
    ),
    failure: db.prepare(
      `UPDATE home_council SET last_attempt_at = @at, last_error = @error, consecutive_failures = consecutive_failures + 1,
         failed_days = @failed_days, last_failed_day = @day, alerted = @alerted, next_refresh_at = @next WHERE id = 1`,
    ),
  };

  const state: CouncilState = {
    // `globalThis.fetch` looked up on every call (so a test replacing the global is honoured), or the data relay.
    fetch: (input, init) => dataFetch(input, init),
    now: () => new Date(),
    random: Math.random,
    helper: createHelper(
      { python: app.config.councilBinsPython, webdriver: app.config.councilBinsWebdriver, timeoutMs: app.config.councilBinsTimeoutMs },
      (message, detail) => app.log.warn({ detail }, message),
    ),
    tick: () => tick(),
  };
  states.set(app, state);
  app.addHook('onClose', async () => state.helper.close());

  const timezone = () => safeTimezone(app.settings.get().timezone);
  const today = (): IsoDate => localDate(timezone(), state.now());
  const iso = (d: Date = state.now()) => d.toISOString();
  const row = () => q.get.get() as Row | undefined;

  /** The helper's state, looked at again when it has been missing for a minute or present for six hours. */
  async function probe(force = false) {
    const cached = await state.helper.probe(force);
    if (force) return cached;
    const age = Date.now() - cached.checkedAt;
    return age > (cached.available ? 6 * HOUR : MINUTE) ? state.helper.probe(true) : cached;
  }

  async function councils(): Promise<Map<string, Resolved>> {
    const helper = await probe();
    return resolveCouncils((helper.available ? installedCouncils(helper.inputJson) : null) ?? snapshotCouncils());
  }
  async function council(id: string): Promise<Resolved> {
    const found = (await councils()).get(id);
    if (!found) throw badRequest("councilId: that council isn't in the list");
    return found;
  }
  const urlHostOf = (c: Resolved) => hostOf(c.entry?.urlTemplate ?? null);

  const failure = (err: unknown, name: string): CouncilFailure => {
    const reason = err instanceof LookupFailure ? err.reason : 'changed';
    return { reason, message: failureMessage(reason, name), at: iso() };
  };

  /* ───────────────────────────── One lookup at a time ───────────────────────── */

  let chain: Promise<unknown> = Promise.resolve();
  function exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  }
  const ctx = () => ({ fetch: state.fetch, timezone: timezone() });

  /** Ask the council. Resolves upcoming collections (never an empty list); rejects with a `LookupFailure`. */
  function lookup(c: Resolved, details: LookupDetails): Promise<CouncilCollection[]> {
    return exclusive(async () => {
      let rows: RawCollection[];
      try {
        rows = c.builtin ? await c.builtin.fetchCollections(details, ctx()) : await state.helper.run(c.entry!, details, timezone());
      } catch (err) {
        if (err instanceof LookupFailure) {
          app.log.warn({ council: c.info.id, reason: err.reason, detail: err.detail }, 'council bin lookup failed');
          throw err;
        }
        app.log.warn({ council: c.info.id, err }, 'council bin lookup failed unexpectedly');
        throw new LookupFailure('changed', err instanceof Error ? err.message : String(err));
      }
      const list = normaliseCollections(Array.isArray(rows) ? rows : [], today());
      if (list.length === 0) throw new LookupFailure('no_dates', rows.length ? 'every date listed has passed' : 'nothing listed');
      return list;
    });
  }

  /** The set-up screen's buttons: one request at a time, with a short pause between two of the same kind. */
  const interactive = { busy: false, last: { check: 0, addresses: 0 } };
  async function guarded<T>(kind: 'check' | 'addresses', fn: () => Promise<T>): Promise<T> {
    if (interactive.busy) throw httpError(429, 'busy', 'Homewick is still asking the council. Give it a moment.');
    if (state.now().getTime() - interactive.last[kind] < CHECK_COOLDOWN_MS) throw httpError(429, 'slow_down', 'Give it a few seconds, then try again.');
    interactive.busy = true;
    try {
      return await fn();
    } finally {
      interactive.busy = false;
      interactive.last[kind] = state.now().getTime();
    }
  }

  /** The last successful check, so that Save straight after Check does not ask the council again. */
  let lastCheck: { key: string; collections: CouncilCollection[]; at: number } | null = null;
  const checkKey = (id: string, d: LookupDetails) => JSON.stringify([id, d.postcode, d.houseNumber, d.uprn, d.url]);

  /* ─────────────────────────────── Applying a fetch ─────────────────────────── */

  const mappingsOf = (r: Row): CouncilBinMapping[] =>
    parseJson<CouncilBinMapping[]>(r.mappings, []).filter((m) => m && typeof m.type === 'string' && (m.binId === null || typeof m.binId === 'string'));
  const collectionsOf = (r: Row): CouncilCollection[] => parseJson<CouncilCollection[]>(r.collections, []).filter((c) => c && typeof c.type === 'string' && typeof c.date === 'string');

  /** Hand each fed bin its dates from a fetch. Runs inside the caller's transaction. */
  function distribute(mappings: CouncilBinMapping[], collections: CouncilCollection[], from: IsoDate): void {
    const binOf = new Map(mappings.filter((m) => m.binId).map((m) => [typeKey(m.type), m.binId as ID]));
    const dates = new Map<ID, IsoDate[]>([...binOf.values()].map((id) => [id, []]));
    for (const c of collections) {
      const id = binOf.get(typeKey(c.type));
      if (id) dates.get(id)!.push(c.date);
    }
    for (const [id, list] of dates) {
      bins.setDates(id, list, from); // the council lists none for this bin → none are known
      bins.dropStaleOverrides(id, from);
    }
  }

  /** When to fetch next after a success: tomorrow's small hours (tonight's, when that is still more than half a day away). */
  function nextNightly(now: Date): Date {
    const tz = timezone();
    const jitter = Math.floor(state.random() * NIGHTLY_WINDOW_MS);
    const day = localDate(tz, now);
    for (const d of [day, addDays(day, 1), addDays(day, 2)]) {
      const at = new Date(zonedToUtc(tz, d, NIGHTLY_FROM).getTime() + jitter);
      if (at.getTime() - now.getTime() >= 12 * HOUR) return at;
    }
    return new Date(now.getTime() + 24 * HOUR);
  }

  function recordSuccess(collections: CouncilCollection[]): void {
    const r = row();
    if (!r) return;
    const now = state.now();
    db.transaction(() => {
      distribute(mappingsOf(r), collections, today());
      q.success.run({ collections: JSON.stringify(collections), at: iso(now), next: iso(nextNightly(now)) });
    })();
    app.bus.publish('bins');
    reportHealth(app, 'council-bins', true, `Bin days fetched from ${r.council_name}`, { council: r.council_name, provider: r.provider, collections: collections.length });
  }

  function recordFailure(f: CouncilFailure): void {
    const r = row();
    if (!r) return;
    const now = state.now();
    const day = today();
    const failedDays = r.last_failed_day === day ? r.failed_days : r.failed_days + 1;
    const alert = failedDays >= ALERT_AFTER_FAILED_DAYS && r.alerted === 0;
    q.failure.run({
      at: iso(now),
      error: JSON.stringify(f),
      failed_days: failedDays,
      day,
      alerted: alert ? 1 : r.alerted,
      next: iso(new Date(now.getTime() + RETRY_AFTER_MS + Math.floor(state.random() * 15 * MINUTE))),
    });
    app.bus.publish('bins');
    reportHealth(app, 'council-bins', false, `${r.council_name}: ${f.message}`, { council: r.council_name, provider: r.provider, reason: f.reason, failedDays });
    if (alert) alertAdmins(r, day);
  }

  /** One nudge to the people who can do something about it. Never throws. */
  function alertAdmins(r: Row, day: IsoDate): void {
    try {
      const admins = app
        .listMembers()
        .filter((m) => m.role === 'admin')
        .map((m) => m.id);
      if (admins.length === 0) return;
      const sent = app.services.notify?.send({
        kind: 'system',
        title: "Bin days haven't updated",
        body: `Homewick hasn't been able to get bin days from ${r.council_name} for ${ALERT_AFTER_FAILED_DAYS} days. The last dates it knew are still showing. Open Settings → Bin days to see what's wrong.`,
        url: '/settings/bins',
        memberIds: admins,
        dedupeKey: `council-bins-failing:${r.council_id}:${day}`,
      });
      Promise.resolve(sent).catch((err) => app.log.warn({ err }, 'council bins notification failed'));
    } catch (err) {
      app.log.warn({ err }, 'council bins notification failed');
    }
  }

  const detailsOf = (r: Row): LookupDetails => ({ postcode: r.postcode, houseNumber: r.house_number, uprn: r.uprn, url: r.url, addressLabel: r.address_label });

  /** Fetch for the saved connection and record how it went. Shared by the button and the job; never rejects. */
  let refreshing: Promise<boolean> | null = null;
  function refresh(): Promise<boolean> {
    refreshing ??= (async () => {
      const r = row();
      if (!r) return false;
      try {
        const c = (await councils()).get(r.council_id);
        if (!c) throw new LookupFailure(r.provider === 'helper' && !(await probe()).available ? 'not_installed' : 'unknown_council');
        if (c.info.provider === 'helper' && !(await probe()).available) throw new LookupFailure('not_installed');
        const collections = await lookup(c, detailsOf(r));
        if (row()?.council_id !== r.council_id) return false; // disconnected or changed meanwhile
        recordSuccess(collections);
        return true;
      } catch (err) {
        if (row()?.council_id === r.council_id) recordFailure(failure(err, r.council_name));
        return false;
      }
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  /** Has a fed bin's list of fetched dates reached its end (nothing after today)? */
  function runningOut(r: Row): boolean {
    const fed = new Set(mappingsOf(r).filter((m) => m.binId).map((m) => typeKey(m.type)));
    const last = new Map<string, IsoDate>();
    for (const c of collectionsOf(r)) {
      const key = typeKey(c.type);
      if (fed.has(key) && c.date > (last.get(key) ?? '')) last.set(key, c.date);
    }
    const day = today();
    return [...last.values()].some((date) => date <= day);
  }

  async function tick(): Promise<'no-connection' | 'not-due' | 'refreshed' | 'failed'> {
    const r = row();
    if (!r) return 'no-connection';
    const now = state.now().getTime();
    const due = !r.next_refresh_at || now >= Date.parse(r.next_refresh_at);
    const sinceAttempt = r.last_attempt_at ? now - Date.parse(r.last_attempt_at) : Infinity;
    if (!due && !(runningOut(r) && sinceAttempt >= RETRY_AFTER_MS)) return 'not-due';
    return (await refresh()) ? 'refreshed' : 'failed';
  }

  app.scheduler.every('council-bins', TICK_EVERY_MS, () => tick(), { runAtStart: true });

  // A deleted bin stops being fed: its council bin is treated as one the family chose to ignore.
  bins.onDeleted((id) => {
    const r = row();
    if (!r) return;
    const mappings = mappingsOf(r);
    if (!mappings.some((m) => m.binId === id)) return;
    q.setMappings.run(JSON.stringify(mappings.map((m) => (m.binId === id ? { ...m, binId: null } : m))));
  });

  /* ─────────────────────────────────── Status ───────────────────────────────── */

  async function status(role: SessionRole): Promise<CouncilBinsStatus> {
    const helper = await probe();
    const all = await councils();
    const builtin = [...all.values()].filter((c) => c.info.provider === 'builtin').length;
    const r = row();
    let connection: CouncilConnection | null = null;
    if (r) {
      const grownUp = role === 'admin' || role === 'adult';
      const mappings = mappingsOf(r);
      const day = today();
      const collections = collectionsOf(r).filter((c) => c.date >= day);
      const decided = new Set(mappings.map((m) => typeKey(m.type)));
      const unmapped = [...new Map(collections.filter((c) => !decided.has(typeKey(c.type))).map((c) => [typeKey(c.type), c.type])).values()];
      connection = {
        councilId: r.council_id,
        councilName: r.council_name,
        provider: all.get(r.council_id)?.info.provider ?? (r.provider === 'builtin' ? 'builtin' : 'helper'),
        // Where the family lives is for the grown-ups who set this up, not for a child's phone or a wall display.
        postcode: grownUp ? r.postcode : '',
        houseNumber: grownUp ? r.house_number : '',
        uprn: grownUp ? r.uprn : '',
        url: grownUp ? r.url : '',
        addressLabel: grownUp ? r.address_label : '',
        mappings,
        unmappedTypes: unmapped,
        collections,
        lastFetchedAt: r.last_fetched_at,
        lastAttemptAt: r.last_attempt_at,
        lastError: parseJson<CouncilFailure | null>(r.last_error, null),
        consecutiveFailures: r.consecutive_failures,
        nextRefreshAt: r.next_refresh_at,
      };
    }
    return {
      builtinCouncils: builtin,
      helper: { available: helper.available, version: helper.version, browser: state.helper.webdriver() !== null, councils: all.size - builtin },
      connection,
    };
  }

  /* ─────────────────────────────────── Routes ───────────────────────────────── */

  app.get('/api/bins/council', async (req): Promise<CouncilBinsStatus> => {
    const role = req.auth!.role;
    // "Look again" after installing the helper, without restarting the server.
    if (queryString(req.query, 'recheck') === '1' && (role === 'admin' || role === 'adult')) await probe(true);
    return status(role);
  });

  app.get('/api/bins/council/councils', async (): Promise<CouncilInfo[]> => [...(await councils()).values()].map((c) => c.info));

  app.post('/api/bins/council/addresses', { config: { adult: true } }, async (req): Promise<CouncilAddress[]> => {
    const input = parse(addressSearchSchema, req.body);
    const c = await council(input.councilId);
    const search = c.builtin?.searchAddresses;
    if (!search) throw badRequest("councilId: this council's addresses can't be searched — fill in the boxes instead");
    const postcode = normalisePostcode(oneLine(input.postcode));
    if (!postcode) throw badRequest("postcode: that doesn't look like a UK postcode");
    return guarded('addresses', async () => {
      try {
        const found = await exclusive(() => search.call(c.builtin, postcode, ctx()));
        return found
          .filter((a) => a && typeof a.id === 'string' && a.id !== '' && typeof a.label === 'string')
          .map((a) => ({ id: a.id, label: oneLine(a.label).slice(0, 200) || a.id }));
      } catch (err) {
        const f = failure(err, c.info.name);
        app.log.warn({ council: c.info.id, reason: f.reason, detail: err instanceof LookupFailure ? err.detail : String(err) }, 'council address search failed');
        throw httpError(502, `council_${f.reason}`, f.message);
      }
    });
  });

  app.post('/api/bins/council/check', { config: { adult: true } }, async (req): Promise<CouncilCheckResult> => {
    const input = parse(lookupSchema, req.body);
    const c = await council(input.councilId);
    const details = detailsFor(c.info, input, urlHostOf(c));
    return guarded('check', async () => {
      try {
        if (c.info.provider === 'helper' && !(await probe()).available) throw new LookupFailure('not_installed');
        const collections = await lookup(c, details);
        lastCheck = { key: checkKey(c.info.id, details), collections, at: state.now().getTime() };
        return { ok: true, collections, suggestions: suggestBins(collections.map((x) => x.type), bins.list()) };
      } catch (err) {
        return { ok: false, failure: failure(err, c.info.name) };
      }
    });
  });

  app.put('/api/bins/council', { config: { adult: true } }, async (req): Promise<CouncilBinsStatus> => {
    const input = parse(connectionSchema, req.body);
    const c = await council(input.councilId);
    const details = detailsFor(c.info, input, urlHostOf(c));
    const key = checkKey(c.info.id, details);
    const before = row();
    const sameAddress = before !== undefined && checkKey(before.council_id, detailsOf(before)) === key;

    // The collections to start from: a check made just now, else what this same connection already holds, else ask.
    let collections: CouncilCollection[];
    let fresh = true;
    if (lastCheck && lastCheck.key === key && state.now().getTime() - lastCheck.at < CHECK_REUSE_MS) {
      collections = lastCheck.collections;
    } else if (sameAddress && before.last_fetched_at) {
      collections = collectionsOf(before);
      fresh = false;
    } else {
      try {
        if (c.info.provider === 'helper' && !(await probe()).available) throw new LookupFailure('not_installed');
        collections = await lookup(c, details);
      } catch (err) {
        const f = failure(err, c.info.name);
        throw httpError(502, `council_${f.reason}`, `${f.message} Nothing has been saved.`);
      }
    }
    const day = today();
    collections = collections.filter((x) => x.date >= day);

    // Decisions already made for this council stand unless this request says otherwise.
    const decided = new Map<string, CouncilBinMapping>();
    if (before && before.council_id === c.info.id) for (const m of mappingsOf(before)) decided.set(typeKey(m.type), m);
    const wanted = new Map((input.mappings ?? []).map((m) => [typeKey(normaliseType(m.type)), m]));
    for (const m of wanted.values()) {
      if (m.action === 'existing' && !bins.find(m.binId)) throw badRequest(`mappings: there is no bin to put "${m.type}" with — it may have been deleted`);
    }

    db.transaction(() => {
      const firstDate = (type: string) => collections.find((x) => typeKey(x.type) === typeKey(type))?.date ?? day;
      const make = (type: string, look: Partial<Pick<Bin, 'name' | 'color' | 'icon'>>): ID => {
        const guess = lookFor(type);
        // A guessed name that another bin already has would make two bins nobody can tell apart: keep the council's words then.
        const taken = bins.list().some((b) => b.name.trim().toLowerCase() === guess.name.toLowerCase());
        const name = look.name ?? ((taken && tidyName(type)) || guess.name);
        return bins.create({ name, color: look.color ?? guess.color, icon: look.icon ?? guess.icon, startDate: firstDate(type) }).id;
      };
      for (const [k, m] of wanted) {
        const type = normaliseType(m.type);
        if (m.action === 'ignore') decided.set(k, { type, binId: null });
        else if (m.action === 'existing') decided.set(k, { type, binId: m.binId });
        else decided.set(k, { type, binId: make(type, m) });
      }
      if (input.createMissing) {
        for (const type of new Set(collections.map((x) => x.type))) {
          if (!decided.has(typeKey(type))) decided.set(typeKey(type), { type, binId: make(type, {}) });
        }
      }
      const mappings = [...decided.values()].filter((m) => m.binId === null || bins.find(m.binId) !== null);
      const fed = new Set(mappings.map((m) => m.binId).filter((id): id is ID => id !== null));

      // Bins that are no longer fed lose the dates that were fetched for them (they belonged to that link).
      for (const id of bins.linkedIds()) if (!fed.has(id)) bins.clearDates(id);
      bins.setLinked([...fed]);
      distribute(mappings, collections, day);

      const now = state.now();
      const keep = sameAddress ? before : undefined;
      q.upsert.run({
        council_id: c.info.id,
        council_name: c.info.name,
        provider: c.info.provider,
        postcode: details.postcode,
        house_number: details.houseNumber,
        uprn: details.uprn,
        url: details.url,
        address_label: details.addressLabel,
        mappings: JSON.stringify(mappings),
        collections: JSON.stringify(collections),
        last_fetched_at: fresh ? iso(now) : (keep?.last_fetched_at ?? null),
        last_attempt_at: fresh ? iso(now) : (keep?.last_attempt_at ?? null),
        last_error: fresh ? null : (keep?.last_error ?? null),
        consecutive_failures: fresh ? 0 : (keep?.consecutive_failures ?? 0),
        failed_days: fresh ? 0 : (keep?.failed_days ?? 0),
        last_failed_day: fresh ? null : (keep?.last_failed_day ?? null),
        alerted: fresh ? 0 : (keep?.alerted ?? 0),
        next_refresh_at: fresh ? iso(nextNightly(now)) : (keep?.next_refresh_at ?? null),
        created_at: iso(now),
      });
    })();
    lastCheck = null;
    app.bus.publish('bins');

    // Saved from what was already held: bring it up to date now. A failure here is recorded, not thrown.
    if (!fresh) await refresh();
    return status(req.auth!.role);
  });

  app.post('/api/bins/council/refresh', { config: { adult: true } }, async (req): Promise<CouncilBinsStatus> => {
    if (!row()) throw notFound('Bin days are not connected to a council');
    await refresh();
    return status(req.auth!.role);
  });

  app.delete('/api/bins/council', { config: { adult: true } }, async (req): Promise<CouncilDisconnectResult> => {
    const r = row();
    if (!r) throw notFound('Bin days are not connected to a council');
    const raw = queryString(req.query, 'keep');
    if (raw !== undefined && raw !== '0' && raw !== '1') throw badRequest('keep: expected 1 (keep the dates already fetched) or 0');
    const keep = raw !== '0';

    const result: CouncilDisconnectResult = { ok: true, kept: 0, removed: 0, needSchedule: [] };
    db.transaction(() => {
      const fed = bins.linkedIds();
      bins.setLinked([]);
      for (const id of fed) {
        const bin = bins.find(id);
        if (!bin) continue;
        if (keep) {
          // The fetched dates stay as one-off dates until they run out; after that the bin needs a repeat of its own.
          result.kept++;
          if (!bin.rrule) result.needSchedule.push({ id: bin.id, name: bin.name });
        } else if (bin.rrule) {
          bins.clearDates(id); // back to its own repeat schedule
          bins.dropStaleOverrides(id, today());
          result.kept++;
        } else {
          bins.remove(id); // nothing of its own to show
          result.removed++;
        }
      }
      q.remove.run();
    })();
    lastCheck = null;
    app.bus.publish('bins');
    return result;
  });

  return state;
}
