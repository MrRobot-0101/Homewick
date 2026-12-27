/**
 * Background work: keeping half-hourly prices fresh, the weekly DVLA check, reminders for work
 * that falls due by mileage, the optional evening "plug in tonight" message, and the optional
 * forecourt fuel prices. Every function here is safe to call as often as you like and never
 * throws; tests call them directly with the module's clock and fetch replaced.
 */
import { hostReaches } from '../../core/reach.js';
import type { FastifyInstance } from 'fastify';
import type { DvlaLookup, VehicleDetail } from '@homewick/shared';
import { entitled } from '../../core/licensing/index.js';
import type { Actor } from '../../core/types.js';
import { addDays, localDate, localTime, newId, zonedToUtc } from '../../core/util.js';
import { costPhrase } from './charging.js';
import { addMonths } from './dates.js';
import { createDvlaGuard, keyFingerprint as fingerprint, type DvlaGuard, type GuardedLookup } from './dvla-guard.js';
import { averagePrices, FEED_TTL_MS, feedRetryAfterMs, fetchFeeds } from './fuelprices.js';
import { motRules, typeFromApproval } from './mot.js';
import { fetchAgileRates, findAgileProduct, isAgileRegion } from './octopus.js';
import { RECORD } from './platform.js';
import { safeTimezone, stateKeys, vehiclesState } from './state.js';
import { isPlugIn, KIND_META, remindsItself, type AgileCache, type DateRow, type DvlaAttempt, type Store, type StoredDvlaSnapshot, type VehicleRow } from './store.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const DVLA_EVERY_MS = 7 * DAY;
const KEY_EVENING = 'job.eveningDate';
/** DVLA's records can lag a renewal: for this long after something is marked done, an earlier date from DVLA is not believed. */
const DVLA_LAG_DAYS = 56;
/** A battery level typed in by hand is good enough for the evening message for this long. */
const EVENING_LEVEL_MAX_AGE_MS = 48 * HOUR;
/** Reminders go out from this time of day, the same as the household's other reminders. */
const REMIND_FROM = '08:30';
/** The evening message is checked for every ten minutes: a later time than this could fall between the last check and midnight. */
const LATEST_EVENING = '23:45';
export const CALCULATED_NOTE = 'First MOT, worked out from when it was first registered. Check the V5C (or GOV.UK) for the exact day.';

/** How long the weekly check leaves a vehicle after failed look-ups in a row: a day, doubling each time, at most a week. */
export const dvlaRetryAfterMs = (failures: number): number => Math.min(7 * DAY, DAY * 2 ** Math.max(0, failures - 1));

/** "In 3 weeks" — the same wording as the household's other reminders. */
function whenText(days: number): string {
  if (days < 0) return 'Overdue';
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 14) return `In ${days} days`;
  if (days < 60) return `In about ${Math.round(days / 7)} weeks`;
  return `In about ${Math.round(days / 30)} months`;
}

/** Whether the cached half-hourly prices should be fetched again. Tomorrow's prices come out around 4pm. */
export function agileStale(cache: AgileCache, region: string, now: Date, tz: string): boolean {
  const sinceAttempt = cache.attemptedAt ? now.getTime() - Date.parse(cache.attemptedAt) : Infinity;
  if (cache.region !== region || !cache.fetchedAt) return sinceAttempt >= MINUTE;
  if (sinceAttempt < 10 * MINUTE) return false;
  if (now.getTime() - Date.parse(cache.fetchedAt) > 6 * HOUR) return true;
  const knownUntil = cache.rates.length ? cache.rates[cache.rates.length - 1].to : 0;
  if (localTime(tz, now) >= '16:00' && knownUntil < zonedToUtc(tz, addDays(localDate(tz, now), 1), '22:00').getTime()) return sinceAttempt >= 30 * MINUTE;
  return false;
}

/** One round of a key date's work: the date it is set for and when it was last done. It changes when either does. */
export const roundOf = (d: { due_date: string | null; last_done_date: string | null }): string => `${d.due_date ?? '-'}|${d.last_done_date ?? '-'}`;

export interface Jobs {
  /** Fetch half-hourly prices if they are due (or `force`). Resolves when done; never rejects. */
  refreshAgile(force?: boolean): Promise<void>;
  /**
   * Ask DVLA about one vehicle and apply what it says. `manual` (someone asked) also restores a tax or
   * MOT date the family had deleted; `fresh` (an admin asked) skips the day's cache.
   */
  refreshDvla(vehicleId: string, opts?: { manual?: boolean; fresh?: boolean; actor?: Actor }): Promise<GuardedLookup & { cleared?: string }>;
  /** The registration is about to change: keep what was looked up under the old one, to compare the next answer with. */
  rememberLookedUp(current: VehicleRow): void;
  /** DVLA look-ups by registration, through the cache and limits. */
  dvla: DvlaGuard;
  /**
   * Keep a worked-out first MOT in step with the vehicle: add one when there is no MOT date yet and
   * the rules give a date still to come, or move one Homewick worked out earlier. Never touches a date
   * from DVLA or one the family entered. Returns true when something changed.
   */
  syncCalculatedMot(vehicleId: string): boolean;
  /** Fetch forecourt prices if the feeds are on and the prices are due (or `force`). Never rejects. */
  refreshFuelPrices(force?: boolean): Promise<void>;
  /** The weekly check of every vehicle with a registration. Returns how many were refreshed. */
  refreshDvlaAll(): Promise<number>;
  /** Send tonight's charging messages if it is time. Returns how many were sent. */
  eveningRun(): Promise<number>;
  /** Send reminders for key dates that fall due by mileage (each stage once). Returns how many were sent. */
  mileageReminders(): Promise<number>;
}

export function createJobs(app: FastifyInstance, store: Store): Jobs {
  const state = vehiclesState(app);
  const db = app.db;
  let agileInflight: Promise<void> | null = null;
  let fuelInflight: Promise<void> | null = null;
  const dvla = createDvlaGuard(app, () => store.tz());

  /** Tell an open Money page that a figure it adds up for a car may have changed. */
  const costsChanged = (): void => {
    if (app.moduleEnabled('money')) app.bus.publish('money');
  };

  const health = (name: string, s: Parameters<NonNullable<typeof app.services.health>['report']>[1]): void => {
    try {
      app.services.health?.report(name, s);
    } catch (err) {
      app.log.error({ err }, 'vehicles: could not report integration health');
    }
  };

  const q = {
    setDvla: db.prepare('UPDATE vehicles SET dvla = ?, make = ?, colour = ?, year = ?, first_registered = ?, vehicle_type = ? WHERE id = ?'),
    setDateDueCalculated: db.prepare("UPDATE vehicles_dates SET due_date = ? WHERE id = ? AND source = 'calculated'"),
    insertDate: db.prepare(
      `INSERT INTO vehicles_dates (id, vehicle_id, kind, title, due_date, repeat_months, remind_days_before, notes, source, created_at)
       VALUES (@id, @vehicle_id, @kind, '', @due_date, @repeat_months, @remind_days_before, @notes, @source, @created_at)`,
    ),
    setDateDue: db.prepare("UPDATE vehicles_dates SET due_date = ?, source = 'dvla' WHERE id = ?"),
    clearDateDue: db.prepare('UPDATE vehicles_dates SET due_date = NULL, source = ? WHERE id = ?'),
    deleteDate: db.prepare('DELETE FROM vehicles_dates WHERE id = ?'),
  };

  async function doRefreshAgile(): Promise<void> {
    const setup = store.storedSetup();
    const region = setup.agileRegion;
    if (!isAgileRegion(region)) return;
    const now = state.now();
    const tz = store.tz();
    const before = store.agileCache();
    const mine = before.region === region ? before : { ...before, product: null, fetchedAt: null, rates: [] };
    try {
      const from = new Date(now.getTime() - (now.getTime() % (30 * MINUTE)));
      const to = zonedToUtc(tz, addDays(localDate(tz, now), 2), '00:00');
      // The product code changes once or twice a year: keep using the one we know, and look again if it stops working.
      let product = mine.product;
      let rates = null;
      if (product) {
        try {
          rates = await fetchAgileRates(state.fetch, product, region, from, to);
        } catch {
          product = null;
        }
      }
      if (!product || !rates || rates.length === 0) {
        product = await findAgileProduct(state.fetch, now);
        rates = await fetchAgileRates(state.fetch, product, region, from, to);
      }
      if (state.closed) return;
      if (rates.length === 0) throw new Error('No prices returned');
      store.saveAgile({ product, region, fetchedAt: now.toISOString(), attemptedAt: now.toISOString(), problem: null, rates });
      health('octopus-agile', { label: 'Octopus Agile prices (car charging)', status: 'ok', message: null, ok: true, verified: false, detail: { region, pricesUntil: new Date(rates[rates.length - 1].to).toISOString() } });
      app.bus.publish('vehicles');
      costsChanged();
    } catch {
      if (state.closed) return;
      health('octopus-agile', {
        label: 'Octopus Agile prices (car charging)',
        status: mine.rates.length ? 'warning' : 'error',
        message: "Couldn't fetch half-hourly prices from Octopus. Homewick will keep trying, using the last prices it has.",
        ok: false,
        verified: false,
        detail: { region },
      });
      const cutoff = now.getTime() - HOUR;
      store.saveAgile({
        ...mine,
        region,
        attemptedAt: now.toISOString(),
        rates: mine.rates.filter((r) => r.to > cutoff),
        problem: mine.rates.length ? "Couldn't fetch the latest half-hourly prices, so Homewick is using the last ones it has." : "Couldn't fetch half-hourly prices just now. Homewick will keep trying.",
      });
    }
  }

  async function refreshAgile(force = false): Promise<void> {
    const setup = store.storedSetup();
    if (state.closed || setup.mode !== 'agile' || !isAgileRegion(setup.agileRegion)) return;
    // Half-hourly prices are EV charging (Plus): pages that stay open on Free do not fetch them.
    if (!entitled(app, 'vehicles.evCharging') || !hostReaches(app.config, 'energy-prices')) return;
    if (!force && !agileStale(store.agileCache(), setup.agileRegion, state.now(), store.tz())) return;
    if (force) {
      // Asked by hand: still no more than once a minute for one region.
      const cache = store.agileCache();
      const since = cache.attemptedAt ? state.now().getTime() - Date.parse(cache.attemptedAt) : Infinity;
      if (cache.region === setup.agileRegion && since >= 0 && since < MINUTE) return agileInflight ?? undefined;
    }
    if (!agileInflight) {
      agileInflight = doRefreshAgile()
        .catch((err) => app.log.error({ err }, 'vehicles: price refresh failed'))
        .finally(() => {
          agileInflight = null;
        });
    }
    return agileInflight;
  }

  /**
   * Set a tax or MOT date from DVLA. DVLA wins, with two exceptions, both because its records can
   * lag a renewal: a date it shows in the past does not undo a later one typed in here, and a date
   * that belongs to the renewal the family has just marked as done does not bring it back.
   * A date the family deleted is only put back when they ask (`manual`).
   */
  function applyDate(vehicleId: string, kind: 'mot' | 'tax', date: string | null, today: string, manual: boolean, note = '', source: 'dvla' | 'calculated' = 'dvla'): boolean {
    if (!date) return false;
    const existing = (store.q.dates.all(vehicleId) as DateRow[]).find((d) => d.kind === kind);
    if (!existing) {
      const dismissed = state.kv.get<string[]>(stateKeys.dismissed(vehicleId)) ?? [];
      if (dismissed.includes(kind)) {
        if (!manual) return false;
        const rest = dismissed.filter((k) => k !== kind);
        if (rest.length) state.kv.set(stateKeys.dismissed(vehicleId), rest);
        else state.kv.remove(stateKeys.dismissed(vehicleId));
      }
      q.insertDate.run({
        id: newId(),
        vehicle_id: vehicleId,
        kind,
        due_date: date,
        repeat_months: KIND_META[kind].repeatMonths,
        remind_days_before: JSON.stringify(KIND_META[kind].reminders),
        notes: note,
        source,
        created_at: state.now().toISOString(),
      });
      return true;
    }
    if (existing.due_date === date) return false;
    if (existing.due_date && date < existing.due_date) {
      if (date < today) return false;
      if (existing.last_done_date) {
        // The date that was just dealt with (or an older one still): DVLA has not caught up yet.
        const completed = existing.repeat_months ? addMonths(existing.due_date, -existing.repeat_months) : null;
        if (completed && date <= completed) return false;
        if (date <= addDays(existing.last_done_date, DVLA_LAG_DAYS)) return false;
      }
    }
    q.setDateDue.run(date, existing.id);
    return true;
  }

  function syncCalculatedMot(vehicleId: string, manual = false): boolean {
    const v = store.row(vehicleId);
    if (v.archived) return false;
    const today = store.today();
    const snapshot = store.parseDvla(v.dvla);
    const rules = motRules({ jurisdiction: store.jurisdictionOf(v), vehicleType: store.vehicleTypeOf(v), firstRegistered: v.first_registered ?? snapshot?.firstRegistered ?? null, year: v.year }, today);
    const mots = (store.q.dates.all(v.id) as DateRow[]).filter((d) => d.kind === 'mot');
    if (mots.some((d) => d.source !== 'calculated' || d.last_done_date)) return false; // DVLA's or the family's date wins
    if (!rules.firstMotDue) return false;
    const calculated = mots[0];
    if (calculated) {
      if (calculated.due_date === rules.firstMotDue) return false;
      q.setDateDueCalculated.run(rules.firstMotDue, calculated.id);
      return true;
    }
    // A first MOT already past cannot be the next one: without DVLA's date, Homewick does not guess.
    if (rules.firstMotDue < today) return false;
    return applyDate(v.id, 'mot', rules.firstMotDue, today, manual, CALCULATED_NOTE, 'calculated');
  }

  function rememberLookedUp(current: VehicleRow): void {
    // An earlier one still waiting for its answer is the car the details came from.
    if (!current.registration || state.kv.get(stateKeys.dvlaFormer(current.id))) return;
    let snapshot: Partial<StoredDvlaSnapshot> = {};
    try {
      snapshot = current.dvla ? (JSON.parse(current.dvla) as Partial<StoredDvlaSnapshot>) : {};
    } catch {
      /* an unreadable snapshot says nothing */
    }
    // A snapshot may not have make, colour and year: the day's cache may still have them.
    const answer = state.kv.get<{ result: DvlaLookup }>(stateKeys.dvlaCache(current.registration))?.result;
    const cached = answer?.ok ? answer : null;
    if (!current.dvla && !cached) return;
    const gave = snapshot.gave ?? (cached ? { make: cached.make, colour: cached.colour, year: cached.year } : undefined);
    state.kv.set(stateKeys.dvlaFormer(current.id), { ...snapshot, gave, firstRegistered: snapshot.firstRegistered ?? cached?.firstRegistered ?? null });
  }

  /** DVLA describes another car than before: the make or the month of first registration differ. */
  function differentCar(old: Partial<StoredDvlaSnapshot>, found: Extract<DvlaLookup, { ok: true }>): boolean {
    const differ = (a: string | null | undefined, b: string | null) => !!a && !!b && a.toLowerCase() !== b.toLowerCase();
    return differ(old.gave?.make, found.make) || differ(old.firstRegistered, found.firstRegistered);
  }

  /**
   * Clear what was looked up for another car: details still as that look-up gave them, and its MOT and tax dates
   * unless one has since been marked done. What the family typed in stays. Says what went.
   */
  function clearLookedUp(v: VehicleRow, old: Partial<StoredDvlaSnapshot>): { row: VehicleRow; cleared: string[] } {
    const row = { ...v };
    const gave = old.gave;
    if (gave?.make && row.make === gave.make) row.make = '';
    if (gave?.colour && row.colour === gave.colour) row.colour = '';
    if (gave?.year && row.year === gave.year) row.year = null;
    if (old.firstRegistered && row.first_registered === old.firstRegistered) row.first_registered = null;
    const type = typeFromApproval(old.typeApproval ?? null);
    if (type && row.vehicle_type === type) row.vehicle_type = null;
    const cleared = (['make', 'colour', 'year', 'first_registered', 'vehicle_type'] as const).some((k) => row[k] !== v[k]) ? ['details'] : [];

    for (const d of store.q.dates.all(v.id) as DateRow[]) {
      if ((d.kind !== 'mot' && d.kind !== 'tax') || d.last_done_date) continue;
      const said = d.kind === 'mot' ? old.motExpiryDate : old.taxDueDate;
      // A worked-out MOT stays unless what it was worked out from has just been cleared.
      const workedOut = d.source === 'calculated' && (row.first_registered !== v.first_registered || row.year !== v.year);
      if (d.source !== 'dvla' && !workedOut && !(said && d.due_date === said)) continue;
      if (d.due_date) cleared.push(d.kind === 'mot' ? 'MOT date' : 'tax date');
      if (d.cost === null && !d.provider && !d.policy_number && (!d.notes || d.notes === CALCULATED_NOTE)) {
        q.deleteDate.run(d.id);
        state.kv.remove(stateKeys.reminded(d.id));
      } else {
        // The family has put something of theirs on it: only the date goes.
        q.clearDateDue.run(d.kind === 'mot' ? 'calculated' : 'manual', d.id);
      }
    }
    return { row, cleared };
  }

  /** Returns what was cleared, in words, when the answer turned out to be about another car. */
  function applyDvla(v: VehicleRow, found: Extract<DvlaLookup, { ok: true }>, manual: boolean, actor: Actor): string | undefined {
    const today = store.today();
    let said: string | undefined;
    db.transaction(() => {
      const former = state.kv.get<Partial<StoredDvlaSnapshot>>(stateKeys.dvlaFormer(v.id));
      if (former) {
        state.kv.remove(stateKeys.dvlaFormer(v.id));
        if (differentCar(former, found)) {
          const { row, cleared } = clearLookedUp(v, former);
          v = row;
          if (cleared.length) {
            const list = cleared.length > 1 ? `${cleared.slice(0, -1).join(', ')} and ${cleared[cleared.length - 1]}` : cleared[0];
            const were = cleared.length > 1 || cleared[0] === 'details' ? 'were' : 'was';
            said = `DVLA shows a different car under the new registration, so the old car’s ${list} ${were} cleared.`;
          }
        }
      }
      // DVLA fills in what the family has not said; it never overrides what they chose.
      const vehicleType = v.vehicle_type ?? typeFromApproval(found.typeApproval) ?? null;
      q.setDvla.run(JSON.stringify(store.snapshotOf(found)), v.make || found.make, v.colour || found.colour, v.year ?? found.year, v.first_registered ?? found.firstRegistered, vehicleType, v.id);
      applyDate(v.id, 'tax', found.taxDueDate, today, manual);
      // DVLA's MOT date beats a worked-out one; a worked-out one beats nothing.
      if (found.motExpiryDate) applyDate(v.id, 'mot', found.motExpiryDate, today, manual);
      else syncCalculatedMot(v.id, manual);
    })();
    if (said) {
      try {
        app.services.activity?.record({ module: 'vehicles', action: 'updated', recordType: RECORD.vehicle, recordId: v.id, summary: `${v.nickname}: ${said}`, url: `/vehicles/${v.id}`, actor, adultOnly: true });
      } catch (err) {
        app.log.error({ err }, 'vehicles: could not write to the activity log');
      }
    }
    app.bus.publish('vehicles');
    app.bus.publish('agenda');
    costsChanged();
    return said;
  }

  /** Remember a look-up that did not work, for backing off and for showing on the car's page. */
  function failed(v: VehicleRow, found: Extract<DvlaLookup, { ok: false }>): void {
    const key = app.settings.get().integrations.dvlaApiKey;
    if (!key || found.reason === 'no-key') return;
    const print = fingerprint(key);
    const before = state.kv.get<DvlaAttempt>(stateKeys.dvlaAttempt(v.id));
    const same = before && before.registration === v.registration && before.key === print ? before : null;
    state.kv.set(stateKeys.dvlaAttempt(v.id), { at: state.now().toISOString(), failures: (same?.failures ?? 0) + 1, registration: v.registration, key: print, problem: found.message } satisfies DvlaAttempt);
  }

  async function refreshDvla(vehicleId: string, opts: { manual?: boolean; fresh?: boolean; actor?: Actor } = {}): Promise<GuardedLookup & { cleared?: string }> {
    const v = store.row(vehicleId);
    if (!v.registration) return { ok: false, reason: 'bad-registration', message: 'Add the registration number first.' };
    state.kv.set(stateKeys.dvlaAsked(vehicleId), state.now().toISOString());
    const found = await dvla.lookup(v.registration, { fresh: opts.fresh === true });
    if (state.closed) return found;
    if (found.ok) {
      const now = store.row(vehicleId);
      // Changed while DVLA was being asked: this answer is about the old one.
      if (now.registration !== v.registration) return found;
      const cleared = applyDvla(now, found, opts.manual === true, opts.actor ?? { memberId: null });
      state.kv.remove(stateKeys.dvlaAttempt(vehicleId));
      if (cleared) return { ...found, cleared };
    } else if (!found.ownLimit) {
      failed(v, found);
      app.bus.publish('vehicles');
    }
    return found;
  }

  async function refreshDvlaAll(): Promise<number> {
    const key = app.settings.get().integrations.dvlaApiKey;
    if (state.closed || !key) return 0;
    const print = fingerprint(key);
    /** The earlier failed look-up for this vehicle, if it was with the same registration and key. */
    const attemptOf = (v: VehicleRow): DvlaAttempt | null => {
      const a = state.kv.get<DvlaAttempt>(stateKeys.dvlaAttempt(v.id));
      return a && a.registration === v.registration && a.key === print ? a : null;
    };
    const due = store.rows(false).filter((v) => {
      if (!v.registration) return false;
      let checkedAt = 0;
      try {
        checkedAt = v.dvla ? Date.parse((JSON.parse(v.dvla) as { checkedAt?: string }).checkedAt ?? '') || 0 : 0;
      } catch {
        checkedAt = 0;
      }
      const now = state.now().getTime();
      if (now - checkedAt < DVLA_EVERY_MS) return false;
      // A look-up that keeps failing (no such registration, a key DVLA turns down) is left alone
      // for a day, then a week, until the registration or the key changes.
      const a = attemptOf(v);
      return !a || now - (Date.parse(a.at) || 0) >= dvlaRetryAfterMs(a.failures);
    });
    const markFailed = (v: VehicleRow, problem: string): void => {
      state.kv.set(stateKeys.dvlaAttempt(v.id), { at: state.now().toISOString(), failures: (attemptOf(v)?.failures ?? 0) + 1, registration: v.registration, key: print, problem } satisfies DvlaAttempt);
    };
    let done = 0;
    for (let i = 0; i < due.length; i++) {
      if (state.closed) break;
      const v = due[i];
      try {
        const found = await refreshDvla(v.id);
        if (state.closed) break;
        if (found.ok) {
          done++;
          continue;
        }
        // Homewick's own limit: the ones not yet asked about are left for the next run.
        if (found.ownLimit) break;
        // (refreshDvla has already noted the failure for this vehicle.)
        // No point asking about the rest with a key DVLA has turned down, or while it is busy:
        // they all wait their turn too.
        if (found.reason === 'key-rejected' || found.reason === 'busy' || found.reason === 'unavailable') {
          for (const other of due.slice(i + 1)) markFailed(other, found.message);
          break;
        }
      } catch (err) {
        app.log.error({ err }, 'vehicles: DVLA refresh failed');
        if (!state.closed) markFailed(v, "Couldn't check with DVLA.");
      }
    }
    return done;
  }

  /**
   * Reminders for key dates that also fall due by mileage (a service every 18,000 miles, say).
   * Their date is a projection that moves with every odometer reading, so "exactly N days before"
   * could come round twice, or never. Instead each stage (30 days, 7 days…) is sent once, the
   * first time the date is that close or closer, and remembered until the work is next done.
   */
  async function mileageReminders(): Promise<number> {
    const notify = app.services.notify;
    if (state.closed || !notify) return 0;
    const tz = safeTimezone(app.settings.get().timezone);
    const now = state.now();
    if (localTime(tz, now) < REMIND_FROM) return 0;
    const today = localDate(tz, now);
    const adults = store.adultIds();
    if (!adults.length) return 0;
    let sent = 0;
    for (const v of store.rows(false)) {
      for (const d of store.keyDatesOf(v.id, store.readingsOf(v.id), today)) {
        if (state.closed) return sent;
        if (!remindsItself(d) || d.daysLeft === null) continue;
        const days = d.daysLeft;
        const reached = d.remindDaysBefore.filter((stage) => days <= stage);
        if (!reached.length) continue;
        // One "time round": it starts again when the work is done or the date is changed by hand.
        const cycle = `${d.lastDoneDate ?? ''}|${d.dueMiles ?? ''}|${d.dueDate ?? ''}`;
        const round = roundOf({ due_date: d.dueDate, last_done_date: d.lastDoneDate });
        const memo = state.kv.get<{ cycle: string; sent: number[] }>(stateKeys.reminded(d.id));
        const already = memo && memo.cycle === cycle ? memo.sent : [];
        if (reached.every((stage) => already.includes(stage))) continue;
        const meta = KIND_META[d.kind];
        const detail: string[] = [days < 0 || (d.milesLeft !== null && d.milesLeft <= 0) ? 'Due now' : whenText(days)];
        if (d.milesLeft !== null && d.milesLeft > 0 && d.dueMiles !== null) detail.push(`or at ${d.dueMiles.toLocaleString('en-GB')} miles (about ${d.milesLeft.toLocaleString('en-GB')} to go)`);
        else if (d.dueMiles !== null) detail.push(`it was due at ${d.dueMiles.toLocaleString('en-GB')} miles`);
        if (d.provider) detail.push(d.provider);
        try {
          await notify.send({
            kind: 'vehicle',
            title: `${meta.icon} ${d.kind === 'custom' ? `${v.nickname}: ${d.title}` : `${v.nickname}: ${meta.agenda}`}`,
            body: detail.join(' · '),
            url: `/vehicles/${v.id}`,
            memberIds: adults,
            dedupeKey: `vehicles:due:${d.id}:${cycle}:${Math.min(...reached)}`,
            // Each stage replaces the one before; all end when the work is done or the date is changed.
            about: { type: 'vehicle-date', id: d.id, date: round },
          });
          if (state.closed) return sent;
          state.kv.set(stateKeys.reminded(d.id), { cycle, sent: [...new Set([...already, ...reached])] });
          sent++;
        } catch (err) {
          app.log.error({ err }, 'vehicles: reminder failed');
        }
      }
    }
    return sent;
  }

  async function eveningRun(): Promise<number> {
    const notify = app.services.notify;
    const setup = store.storedSetup();
    if (state.closed || !notify || (!setup.eveningNotify && !setup.lowBatteryNudge)) return 0;
    const now = state.now();
    const tz = safeTimezone(app.settings.get().timezone);
    const today = localDate(tz, now);
    const due = setup.eveningNotifyTime > LATEST_EVENING ? LATEST_EVENING : setup.eveningNotifyTime;
    if (localTime(tz, now) < due) return 0;
    if (state.kv.get<string>(KEY_EVENING) === today) return 0;
    await refreshAgile();
    if (state.closed) return 0;
    const adults = store.adultIds();
    let sent = 0;
    for (const row of store.rows(false)) {
      if (!isPlugIn(row.fuel) || !adults.length) continue;
      let v: VehicleDetail;
      try {
        v = store.detail(row.id);
      } catch {
        continue;
      }
      const plan = v.tonight;
      const b = v.battery;
      const low = setup.lowBatteryNudge && b?.source === 'home-assistant' && b.percent !== null && b.percent < setup.lowBatteryPercent && b.charging === 'not-charging';
      const url = `/vehicles/${v.id}?tab=charging`;
      const window = plan?.window && !plan.flatRate && !plan.finishesLate ? `Cheapest time to charge: ${plan.window.startLabel}–${plan.window.endLabel}, ${costPhrase(plan.window.cost)}.` : null;
      // "Plug in tonight" is only worth saying about a level Homewick actually knows: read from the
      // car just now, or typed in within the last two days. Never about the assumed typical top-up.
      const levelKnown =
        b !== null &&
        b.percent !== null &&
        (b.source === 'home-assistant' || (b.source === 'manual' && b.updatedAt !== null && now.getTime() - Date.parse(b.updatedAt) <= EVENING_LEVEL_MAX_AGE_MS));
      try {
        if (low) {
          await notify.send({
            kind: 'vehicle',
            title: `🔋 ${v.nickname} is at ${Math.round(b!.percent!)}% and not plugged in`,
            body: window ?? 'Worth plugging in tonight.',
            url,
            memberIds: adults,
            dedupeKey: `vehicles:low:${v.id}:${today}`,
          });
          sent++;
        } else if (setup.eveningNotify && levelKnown && plan && plan.status === 'plan' && plan.window && b?.charging !== 'charging') {
          await notify.send({
            kind: 'vehicle',
            title: `🔌 ${v.nickname}: ${plan.headline}`,
            body: plan.detail ?? '',
            url,
            memberIds: adults,
            dedupeKey: `vehicles:evening:${v.id}:${today}`,
          });
          sent++;
        }
      } catch (err) {
        app.log.error({ err }, 'vehicles: evening message failed');
      }
    }
    if (!state.closed) state.kv.set(KEY_EVENING, today);
    return sent;
  }

  /* ───────────────────────────── Forecourt fuel prices ───────────────────────────── */

  async function doRefreshFuel(): Promise<void> {
    const feed = store.fuelFeedConfig();
    const before = store.fuelCache();
    const now = state.now();
    const settings = app.settings.get();
    const home = typeof settings.latitude === 'number' && typeof settings.longitude === 'number' ? { lat: settings.latitude, lon: settings.longitude } : null;
    const result = await fetchFeeds(feed.urls);
    if (state.closed) return;
    const averages = averagePrices(result.sites, home, feed.radiusMiles);
    if (averages) {
      const partial = result.answered < result.asked ? `${result.asked - result.answered} of ${result.asked} price feeds did not answer; the average uses the rest.` : null;
      store.saveFuelCache({ fetchedAt: now.toISOString(), attemptedAt: now.toISOString(), failures: 0, problem: partial, averages });
      health('fuel-prices', {
        label: 'Forecourt fuel prices',
        status: partial ? 'warning' : 'ok',
        message: partial ?? `Average of ${averages.stations} forecourts ${averages.area === 'near-home' ? 'near home' : 'across the UK'}.`,
        ok: true,
        verified: false,
        detail: { feeds: result.asked, answered: result.answered, stations: averages.stations, area: averages.area },
      });
    } else {
      const failures = before.failures + 1;
      const problem = result.asked === 0 ? 'No price feeds have been added yet.' : "Couldn't get forecourt prices from the feeds. Homewick is using your own prices meanwhile and will try again later.";
      store.saveFuelCache({ ...before, attemptedAt: now.toISOString(), failures, problem });
      health('fuel-prices', { label: 'Forecourt fuel prices', status: 'error', message: problem, ok: false, verified: false, detail: { feeds: result.asked, failuresInARow: failures } });
    }
    app.bus.publish('vehicles');
    costsChanged();
  }

  async function refreshFuelPrices(force = false): Promise<void> {
    const feed = store.fuelFeedConfig();
    if (state.closed || !feed.enabled) return;
    const cache = store.fuelCache();
    const now = state.now().getTime();
    if (!force) {
      if (cache.fetchedAt && now - Date.parse(cache.fetchedAt) < FEED_TTL_MS) return;
      if (cache.failures > 0 && cache.attemptedAt && now - Date.parse(cache.attemptedAt) < feedRetryAfterMs(cache.failures)) return;
    }
    if (!fuelInflight) {
      fuelInflight = doRefreshFuel()
        .catch((err) => app.log.error({ err }, 'vehicles: fuel price refresh failed'))
        .finally(() => {
          fuelInflight = null;
        });
    }
    return fuelInflight;
  }

  return { refreshAgile, refreshDvla, rememberLookedUp, refreshDvlaAll, eveningRun, mileageReminders, dvla, syncCalculatedMot: (id) => syncCalculatedMot(id), refreshFuelPrices };
}
