import type { FastifyInstance } from 'fastify';
import type {
  BinCollection,
  ChoreOccurrence,
  EventOccurrence,
  HouseholdSettings,
  ID,
  IsoDate,
  Member,
  NotificationPrefs,
  UpcomingReminder,
} from '@homewick/shared';
import { addDays, isIsoDate, localDate, localParts, zonedToUtc } from '../../core/util.js';
import { moduleForKind } from '../../core/modules.js';
import type { NotificationAbout } from '../../core/notification-subjects.js';
import { getRuntime } from './service.js';

/** A reminder for one member. `id` doubles as the dedupe key (unique per recipient). */
export interface DueReminder extends UpcomingReminder {
  memberId: ID;
  /** The preference that gates it (already checked here; passed on to `notify.send`). */
  pref: keyof NotificationPrefs;
  /** After this the reminder is stale and is not worth delivering (also bounds how long a push service may hold it). */
  expiresAt?: string;
  /** What it is about, so it can offer a button and go away once dealt with. */
  about?: NotificationAbout;
}

/** The places reminders come from. A failure in one is remembered on its own so it can be retried. */
export type ReminderSource = 'events' | 'bins' | 'chores' | 'digest';
const SOURCES: ReminderSource[] = ['events', 'bins', 'chores', 'digest'];
const SOURCE_OF_KIND: Partial<Record<DueReminder['kind'], ReminderSource>> = { event: 'events', bin: 'bins', chore: 'chores', digest: 'digest' };

/** Local time a member is nudged about their own unfinished chores. */
export const CHORE_REMINDER_TIME = '16:00';
/** All-day event reminders count back from this local hour on the day. */
const ALL_DAY_ANCHOR_HOUR = 9;
/** How far past the window we look for events whose reminders fall inside it (covers "4 weeks before"). */
const EVENT_LOOKAHEAD_DAYS = 29;
const MINUTE = 60_000;
/** A timed event's reminder is dropped once it began this long ago: telling someone about it then is noise. */
export const EXPIRES_AFTER_START_MS = 30 * MINUTE;
const DAY = 86_400_000;

/* ───────────────────────────── Formatting ───────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');
const utcNoon = (date: IsoDate) => new Date(`${date}T12:00:00.000Z`);
const shortDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const longDayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
const weekdayFmt = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });

/** "Sat 12 Dec" */
const shortDay = (date: IsoDate) => shortDayFmt.format(utcNoon(date)).replace(/,/g, '');
/** "Saturday 12 December" */
const longDay = (date: IsoDate) => longDayFmt.format(utcNoon(date)).replace(/,/g, '');
const weekdayName = (date: IsoDate) => weekdayFmt.format(utcNoon(date));
const dayDiff = (from: IsoDate, to: IsoDate) => Math.round((utcNoon(to).getTime() - utcNoon(from).getTime()) / DAY);
const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "15:30" or "3:30 pm", per the household setting. */
function clock(tz: string, at: Date, timeFormat: HouseholdSettings['timeFormat']): string {
  const p = localParts(tz, at);
  if (timeFormat === '12h') return `${p.hour % 12 || 12}:${pad(p.minute)} ${p.hour < 12 ? 'am' : 'pm'}`;
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** "today" / "tomorrow" / "on Sat 12 Dec", as seen from the day the reminder fires. */
function relativeDay(fireDate: IsoDate, date: IsoDate): string {
  const diff = dayDiff(fireDate, date);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  return `on ${shortDay(date)}`;
}

function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (m === 0) return `${h} hour${h === 1 ? '' : 's'}`;
  return `${h} hr ${m} min`;
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/* ───────────────────────────── Event reminders ───────────────────────────── */

/** When a reminder `minutes` before an occurrence fires, or null if the occurrence is malformed. */
/**
 * The text of a bin reminder. It follows the date shown (a council's official notice may have moved it: the reminder
 * says so), and a warning from the council's notice is passed on. A bank holiday alone never changes it.
 */
function reminderBody(c: BinCollection): string {
  const moved = c.notes?.find((n) => n.kind === 'council_moved');
  const unclear = c.notes?.find((n) => n.kind === 'council_unclear');
  if (moved) return `The council has moved this collection: it is tomorrow, ${longDay(c.date)}. ${moved.text}`;
  const usual = `Put them out ready for tomorrow's collection (${weekdayName(c.date)}).`;
  // Only some of the bins may be on a different day from usual: the reminder names those.
  const some = c.bins.filter((b) => b.moved).map((b) => b.name);
  let base = usual;
  if (some.length && some.length < c.bins.length) base = `${usual} ${joinNames(some)} ${some.length === 1 ? 'has' : 'have'} moved this time.`;
  else if (c.moved) base = `Collection has moved this time — it is tomorrow, ${longDay(c.date)}.`;
  return unclear ? `${base} ${unclear.text}` : base;
}

export function eventReminderInstant(tz: string, occ: Pick<EventOccurrence, 'allDay' | 'occurrenceStart'>, minutes: number): Date | null {
  if (occ.allDay) {
    const day = occ.occurrenceStart.slice(0, 10);
    if (!isIsoDate(day)) return null;
    // Wall-clock arithmetic from 09:00 on the day, so 900 minutes is always 18:00 the evening before — even across a clock change.
    const [y, mo, d] = day.split('-').map(Number);
    const wall = new Date(Date.UTC(y, mo - 1, d, ALL_DAY_ANCHOR_HOUR, 0) - minutes * MINUTE).toISOString();
    return zonedToUtc(tz, wall.slice(0, 10), wall.slice(11, 16));
  }
  const start = Date.parse(occ.occurrenceStart);
  return Number.isFinite(start) ? new Date(start - minutes * MINUTE) : null;
}

/** Opens the event itself (on its day), as search results do. */
const eventUrl = (day: string, occ: EventOccurrence): string =>
  `/calendar?date=${day}&event=${encodeURIComponent(occ.id)}&occ=${encodeURIComponent(occ.occurrenceStart)}`;

/**
 * The wording of one event reminder, or null when it is no longer worth sending.
 *
 * Scheduled previews can use a countdown. The feed and queued phone pushes may
 * be read much later, so always name the local time and date there.
 */
function eventText(
  occ: EventOccurrence,
  minutes: number,
  fireAt: Date,
  sentAt: Date | null,
  tz: string,
  timeFormat: HouseholdSettings['timeFormat'],
): { title: string; body: string; url: string; expiresAt: string } | null {
  const name = occ.title.trim() || 'Event';
  const fromDate = localDate(tz, sentAt ?? fireAt);
  const location = occ.location?.trim();

  if (occ.allDay) {
    const day = occ.occurrenceStart.slice(0, 10);
    const lastDay = occ.occurrenceEnd?.slice(0, 10);
    const finalDay = lastDay && isIsoDate(lastDay) && lastDay > day ? lastDay : day;
    const expires = zonedToUtc(tz, addDays(finalDay, 1), '00:00');
    if (sentAt && sentAt.getTime() >= expires.getTime()) return null;
    const span = finalDay > day ? `Until ${shortDay(finalDay)}` : 'All day';
    return {
      title: `${name} ${sentAt ? shortDay(day) : relativeDay(fromDate, day)}`,
      body: [span, location].filter(Boolean).join(' · '),
      url: eventUrl(day, occ),
      expiresAt: expires.toISOString(),
    };
  }

  const start = new Date(occ.occurrenceStart);
  const expires = new Date(start.getTime() + EXPIRES_AFTER_START_MS);
  if (sentAt && sentAt.getTime() >= expires.getTime()) return null;
  const day = localDate(tz, start);
  const when = relativeDay(fromDate, day);
  const at = clock(tz, start, timeFormat);
  let title: string;
  if (sentAt) {
    if (sentAt.getTime() >= start.getTime()) title = `${name} started at ${at}`;
    else title = `${name}${day === fromDate ? '' : ` on ${shortDay(day)}`} at ${at}`;
  } else if (minutes <= 0) title = `${name} is starting now`;
  else if (minutes <= 180) title = `${name} in ${duration(minutes)}`;
  else title = `${name} ${when === 'today' ? 'later today' : when}`;
  const whenLabel = sentAt ? shortDay(day) : when.startsWith('on ') ? when.slice(3) : capitalise(when);
  return {
    title,
    body: [`${whenLabel} at ${at}`, location].filter(Boolean).join(' · '),
    url: eventUrl(day, occ),
    expiresAt: expires.toISOString(),
  };
}

/* ───────────────────────────── The engine ───────────────────────────── */

const toDate = (v: Date | string): Date => (v instanceof Date ? v : new Date(v));

/**
 * Every reminder whose fire time lies in the half-open window (from, to] —
 * so back-to-back windows never lose or repeat one. Pure with respect to the
 * app: it only reads (events, bins, chores, prefs, settings) and sends nothing.
 *
 * - Events: each occurrence × each of its `reminders` minutes, for the
 *   event's members (empty = everyone). All-day events count back from 09:00 local.
 * - Bins: at the member's `binReminderTime` the evening before a collection.
 * - Chores: at 16:00 local, a member's own chores for that day still not done.
 * - Digest: at the member's `dailyDigestTime`, a summary of that day.
 *
 * Pass `memberId` to compute for one member only.
 */
export function dueReminders(
  app: FastifyInstance,
  fromInstant: Date | string,
  toInstant: Date | string,
  opts: { memberId?: ID; sentAt?: Date } = {},
): DueReminder[] {
  return computeDue(app, fromInstant, toInstant, opts).due;
}

/**
 * `dueReminders` that also says which sources failed to read (so the minute job can retry them), and can be limited to
 * some sources. `sentAt` is when the reminders will go out: it picks catch-up wording and drops stale ones. Leave it
 * out for "what is coming up" lists, which read as if sent on time.
 */
export function computeDue(
  app: FastifyInstance,
  fromInstant: Date | string,
  toInstant: Date | string,
  opts: { memberId?: ID; sentAt?: Date; sources?: ReadonlySet<ReminderSource> } = {},
): { due: DueReminder[]; failed: Set<ReminderSource> } {
  const failed = new Set<ReminderSource>();
  const from = toDate(fromInstant);
  const to = toDate(toInstant);
  if (!Number.isFinite(from.getTime()) || !Number.isFinite(to.getTime()) || from.getTime() >= to.getTime()) return { due: [], failed };
  const wants = (source: ReminderSource) => !opts.sources || opts.sources.has(source);
  const sentAt = opts.sentAt ?? null;

  const { store } = getRuntime(app);
  const settings = app.settings.get();
  const tz = settings.timezone || 'Europe/London';
  const timeFormat = settings.timeFormat;
  const members = app.listMembers().filter((m) => !opts.memberId || m.id === opts.memberId);
  if (!members.length) return { due: [], failed };
  const prefs = new Map<ID, NotificationPrefs>(members.map((m) => [m.id, store.getPrefs(m.id)]));
  const withPref = (key: keyof NotificationPrefs): Member[] => members.filter((m) => Boolean(prefs.get(m.id)![key]));

  const inWindow = (at: Date) => at.getTime() > from.getTime() && at.getTime() <= to.getTime();
  const firstDay = localDate(tz, from);
  const lastDay = localDate(tz, to);
  const windowDays: IsoDate[] = [];
  for (let d = firstDay; d <= lastDay; d = addDays(d, 1)) windowDays.push(d);

  /** Another module misbehaving must never stop the remaining reminders. */
  const safely = <T>(what: string, source: ReminderSource, fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch (err) {
      app.log.error({ err }, `reminders: ${what} failed`);
      failed.add(source);
      return fallback;
    }
  };

  const out: DueReminder[] = [];

  /* Lazily fetched, shared between the sections below. */
  let binsCache: BinCollection[] | null = null;
  let binsFailed = false;
  const collections = (source: ReminderSource): BinCollection[] => {
    if (binsCache) {
      if (binsFailed) failed.add(source);
      return binsCache;
    }
    // `upcoming` counts from the real today, so ask for enough days to cover the window plus the night before.
    const days = Math.min(90, Math.max(3, Math.ceil((to.getTime() - Date.now()) / DAY) + 3));
    binsCache = safely('bins.upcoming', source, () => app.services.bins?.upcoming(days) ?? [], []).filter(
      (c) => isIsoDate(c.date) && c.bins?.length > 0,
    );
    binsFailed = failed.has(source);
    return binsCache;
  };
  const choreCache = new Map<string, ChoreOccurrence[]>();
  const choreFailed = new Set<string>();
  const choresOn = (day: IsoDate, source: ReminderSource): ChoreOccurrence[] => {
    // A switched-off area keeps its chores but says nothing about them: not in a reminder, nor in the digest.
    if (!app.moduleEnabled('chores')) return [];
    let list = choreCache.get(day);
    if (!list) {
      const before = failed.has(source);
      list = safely('chores.schedule', source, () => app.services.chores?.schedule(day, day) ?? [], []).filter((c) => c.date === day);
      choreCache.set(day, list);
      if (!before && failed.has(source)) choreFailed.add(day);
    } else if (choreFailed.has(day)) failed.add(source);
    return list;
  };
  const eventCache = new Map<string, EventOccurrence[]>();
  const eventsOn = (day: IsoDate): EventOccurrence[] => {
    let list = eventCache.get(day);
    if (!list) {
      // Only the digest asks for a single day. A failed read must not turn into a digest that says "nothing today".
      list = safely('events.occurrences', 'digest', () => app.services.events?.occurrences(day, day) ?? [], []);
      eventCache.set(day, list);
    }
    return list;
  };

  /* ── Events ── */
  const eventMembers = withPref('eventReminders');
  if (wants('events') && eventMembers.length && app.services.events) {
    const occurrences = safely(
      'events.occurrences',
      'events',
      () => app.services.events!.occurrences(addDays(firstDay, -1), addDays(lastDay, EVENT_LOOKAHEAD_DAYS)),
      [],
    );
    for (const occ of occurrences) {
      if (!Array.isArray(occ.reminders) || occ.reminders.length === 0) continue;
      const targets = occ.memberIds?.length ? eventMembers.filter((m) => occ.memberIds.includes(m.id)) : eventMembers;
      if (!targets.length) continue;
      for (const minutes of new Set(occ.reminders)) {
        if (!Number.isFinite(minutes)) continue;
        const fireAt = eventReminderInstant(tz, occ, minutes);
        if (!fireAt || !inWindow(fireAt)) continue;
        const text = eventText(occ, minutes, fireAt, sentAt, tz, timeFormat);
        if (!text) continue;
        for (const m of targets) {
          out.push({
            memberId: m.id,
            pref: 'eventReminders',
            id: `event:${occ.occurrenceId}:${minutes}`,
            kind: 'event',
            ...text,
            fireAt: fireAt.toISOString(),
            // Every reminder for one occurrence is about the same thing, so a later one replaces an earlier one.
            about: { type: 'event', id: occ.id, date: occ.occurrenceStart },
          });
        }
      }
    }
  }

  /* ── Bins: the evening before ── */
  const binMembers = withPref('binReminders');
  if (wants('bins') && binMembers.length && app.services.bins) {
    for (const c of collections('bins')) {
      // Already put out: nothing left to remind anyone of.
      if (c.putOut) continue;
      const evening = addDays(c.date, -1);
      const names = c.bins.map((b) => b.name).join(' + ');
      for (const m of binMembers) {
        const time = prefs.get(m.id)!.binReminderTime;
        const fireAt = zonedToUtc(tz, evening, time);
        if (!inWindow(fireAt)) continue;
        const when = time >= '12:00' ? 'tonight' : 'tomorrow';
        out.push({
          memberId: m.id,
          pref: 'binReminders',
          id: `bin:${c.date}`,
          kind: 'bin',
          title: `Bins ${when}: ${names}`,
          body: reminderBody(c),
          url: '/',
          fireAt: fireAt.toISOString(),
          // Noon on the collection day: after that the lorry has been.
          expiresAt: zonedToUtc(tz, c.date, '12:00').toISOString(),
          about: { type: 'bins-out', id: 'bins', date: c.date },
        });
      }
    }
  }

  /* ── Chores: your own, still not done by late afternoon ── */
  const choreMembers = withPref('choreReminders');
  if (wants('chores') && choreMembers.length && app.services.chores) {
    for (const day of windowDays) {
      const fireAt = zonedToUtc(tz, day, CHORE_REMINDER_TIME);
      if (!inWindow(fireAt)) continue;
      const endOfDay = zonedToUtc(tz, addDays(day, 1), '00:00').toISOString();
      const open = choresOn(day, 'chores').filter((c) => !c.done && c.assigneeId);
      for (const m of choreMembers) {
        const mine = open.filter((c) => c.assigneeId === m.id);
        if (!mine.length) continue;
        const titles = mine.map((c) => c.title);
        out.push({
          memberId: m.id,
          pref: 'choreReminders',
          id: `chore:${day}`,
          kind: 'chore',
          title: mine.length === 1 ? `Still to do today: ${titles[0]}` : `${mine.length} chores still to do today`,
          body: mine.length === 1 ? 'Tick it off once it is done.' : joinNames(titles),
          url: '/chores',
          fireAt: fireAt.toISOString(),
          // The end of that local day (clock changes included): a reminder for today means nothing tomorrow.
          expiresAt: endOfDay,
          // One chore: press "Done" for that person's turn. Several: no button, it just goes once they are all done.
          about: mine.length === 1 ? { type: 'chore', id: mine[0]!.choreId, date: day, slot: m.id } : { type: 'chores-day', id: m.id, date: day },
        });
      }
    }
  }

  /* ── Daily digest ── */
  for (const m of wants('digest') ? withPref('dailyDigest') : []) {
    const time = prefs.get(m.id)!.dailyDigestTime;
    for (const day of windowDays) {
      const fireAt = zonedToUtc(tz, day, time);
      if (!inWindow(fireAt)) continue;
      // Read everything the digest summarises first. If any of it failed, send nothing now: a digest that silently
      // leaves out the day's events is worse than one that arrives a few minutes late (the minute job retries).
      const dayEvents = eventsOn(day);
      const dayChores = choresOn(day, 'digest');
      const dayBins = app.services.bins ? collections('digest') : [];
      if (failed.has('digest')) continue;
      out.push({
        memberId: m.id,
        pref: 'dailyDigest',
        id: `digest:${day}`,
        kind: 'digest',
        title: `Today — ${longDay(day)}`,
        body: digestBody({
          day,
          tz,
          timeFormat,
          events: dayEvents.filter((e) => !e.memberIds?.length || e.memberIds.includes(m.id)),
          chores: dayChores.filter((c) => !c.done && c.assigneeId === m.id),
          bins: dayBins,
        }),
        url: '/',
        fireAt: fireAt.toISOString(),
        expiresAt: zonedToUtc(tz, addDays(day, 1), '00:00').toISOString(),
      });
    }
  }

  return { due: out.sort((a, b) => a.fireAt.localeCompare(b.fireAt) || a.id.localeCompare(b.id) || a.memberId.localeCompare(b.memberId)), failed };
}

const DIGEST_MAX_EVENTS = 5;

function digestBody(input: {
  day: IsoDate;
  tz: string;
  timeFormat: HouseholdSettings['timeFormat'];
  events: EventOccurrence[];
  chores: ChoreOccurrence[];
  bins: BinCollection[];
}): string {
  const { day, tz, timeFormat } = input;
  const lines: string[] = [];

  const entries = input.events
    .map((e) => {
      if (e.allDay) return { sort: `0${e.title}`, text: `All day: ${e.title}` };
      const start = new Date(e.occurrenceStart);
      if (localDate(tz, start) < day) return { sort: `0${e.title}`, text: `Carries on: ${e.title}` };
      return { sort: `1${e.occurrenceStart}`, text: `${clock(tz, start, timeFormat)} ${e.title}` };
    })
    .sort((a, b) => a.sort.localeCompare(b.sort));
  for (const e of entries.slice(0, DIGEST_MAX_EVENTS)) lines.push(e.text);
  if (entries.length > DIGEST_MAX_EVENTS) lines.push(`…and ${entries.length - DIGEST_MAX_EVENTS} more`);

  if (input.chores.length) {
    lines.push(`${input.chores.length === 1 ? 'Chore' : 'Chores'}: ${joinNames(input.chores.map((c) => c.title))}`);
  }

  const today = input.bins.find((c) => c.date === day);
  if (today) lines.push(`Bin day: ${today.bins.map((b) => b.name).join(' + ')}`);
  const tomorrow = input.bins.find((c) => c.date === addDays(day, 1));
  if (tomorrow && !tomorrow.putOut) lines.push(`Bins out tonight: ${tomorrow.bins.map((b) => b.name).join(' + ')}`);

  return lines.length ? lines.join('\n') : 'Nothing in the diary today. Enjoy the quiet.';
}

/* ───────────────────────────── The minute job ───────────────────────────── */

const LAST_TICK_KEY = 'reminders.lastTick';
/** Per source, the start of the window it still owes (a read or a store failed). Survives a restart. */
const FAILED_KEY = 'reminders.failedSince';
/** After downtime we still send what was missed, but only this far back. */
export const MAX_CATCH_UP_MS = 2 * 60 * 60_000;

type FailedSince = Partial<Record<ReminderSource, string>>;

/**
 * Send everything that became due since the previous tick. The previous tick
 * instant is persisted, so a restart neither loses reminders (it catches up,
 * capped at two hours) nor repeats them (window is half-open, and every send
 * carries a dedupe key in case a crash lands between sending and saving).
 *
 * The checkpoint is shared, but a source that could not be read (calendar, bins, chores) or a reminder that could not
 * be stored keeps its own earlier start: it is asked again over the window it missed, up to the same two-hour cap.
 * That re-reads reminders already sent, which is harmless: the dedupe key per member stops a second copy.
 */
export async function runReminderTick(app: FastifyInstance, now: Date = new Date()): Promise<DueReminder[]> {
  const rt = getRuntime(app);
  const stored = lastTickHeld.get(app) ?? rt.store.getState(LAST_TICK_KEY);
  let last = stored ? Date.parse(stored) : NaN;
  // First ever run, or the clock went backwards: just cover the last minute.
  if (!Number.isFinite(last) || last > now.getTime()) last = now.getTime() - MINUTE;
  const floor = now.getTime() - MAX_CATCH_UP_MS;
  const from = Math.max(last, floor);

  const owed = failedHeld.get(app) ?? readFailed(rt.store.getState(FAILED_KEY));
  const windows = new Map<number, ReminderSource[]>();
  for (const source of SOURCES) {
    const since = Date.parse(owed[source] ?? '');
    const start = Number.isFinite(since) && since < from ? Math.max(since, floor) : from;
    windows.set(start, [...(windows.get(start) ?? []), source]);
  }

  const sent: DueReminder[] = [];
  const stillOwed: FailedSince = {};
  for (const [start, sources] of windows) {
    const { due, failed } = computeDue(app, new Date(start), now, { sentAt: now, sources: new Set(sources) });
    for (const r of due) {
      const outcome = deliver(app, rt, r, now);
      if (outcome === 'failed') failed.add(SOURCE_OF_KIND[r.kind] ?? 'events');
      else if (outcome === 'sent') sent.push(r);
    }
    for (const source of sources) if (failed.has(source)) stillOwed[source] = new Date(start).toISOString();
  }

  // Held in memory each minute; written down when something was sent, or every ten minutes. After a restart the
  // catch-up may look back a little further, and the dedupe keys stop anything being sent twice.
  lastTickHeld.set(app, now.toISOString());
  const written = lastTickWritten.get(app) ?? 0;
  const owedJson = JSON.stringify(stillOwed);
  const owedChanged = owedJson !== JSON.stringify(owed);
  failedHeld.set(app, stillOwed);
  try {
    // What is still owed is written straight away, so a restart cannot forget it.
    if (owedChanged) rt.store.setState(FAILED_KEY, owedJson);
    if (sent.length || now.getTime() - written >= 10 * MINUTE) {
      rt.store.setState(LAST_TICK_KEY, now.toISOString());
      lastTickWritten.set(app, now.getTime());
    }
  } catch (err) {
    app.log.error({ err }, 'reminders: saving the checkpoint failed');
  }
  return sent.sort((a, b) => a.fireAt.localeCompare(b.fireAt) || a.id.localeCompare(b.id) || a.memberId.localeCompare(b.memberId));
}
const lastTickHeld = new WeakMap<FastifyInstance, string>();
const lastTickWritten = new WeakMap<FastifyInstance, number>();
const failedHeld = new WeakMap<FastifyInstance, FailedSince>();

function readFailed(raw: string | null): FailedSince {
  try {
    const parsed = raw ? (JSON.parse(raw) as unknown) : null;
    return parsed && typeof parsed === 'object' ? (parsed as FailedSince) : {};
  } catch {
    return {};
  }
}

/** Store one reminder for its member and push it. 'failed' means it was not stored and must be retried. */
function deliver(app: FastifyInstance, rt: ReturnType<typeof getRuntime>, r: DueReminder, now: Date): 'sent' | 'skipped' | 'failed' {
  try {
    // An area the household has switched off stays quiet.
    const area = moduleForKind(r.kind);
    if (area && !app.moduleEnabled(area)) return 'skipped';
    // Do not let a push service hold a reminder past the point it stops being useful.
    const ttlSeconds = r.expiresAt ? Math.floor((Date.parse(r.expiresAt) - now.getTime()) / 1000) : undefined;
    if (ttlSeconds !== undefined && ttlSeconds < 1) return 'skipped';
    const { created } = rt.dispatch({ kind: r.kind, title: r.title, body: r.body, url: r.url, memberIds: [r.memberId], dedupeKey: r.id, pref: r.pref, about: r.about, expiresAt: r.expiresAt }, { ttlSeconds });
    return created.length ? 'sent' : 'skipped';
  } catch (err) {
    app.log.error({ err, kind: r.kind }, 'reminders: storing a reminder failed; it will be retried');
    return 'failed';
  }
}

export const NOTIFICATION_RETENTION_DAYS = 60;

/** Drop notifications older than ~60 days and push subscriptions whose session has gone. */
export function pruneNotifications(app: FastifyInstance, now: Date = new Date()): { notifications: number; subscriptions: number } {
  const { store } = getRuntime(app);
  return {
    notifications: store.pruneNotifications(new Date(now.getTime() - NOTIFICATION_RETENTION_DAYS * DAY).toISOString()),
    subscriptions: store.pruneOrphanSubscriptions(now.toISOString()),
  };
}
