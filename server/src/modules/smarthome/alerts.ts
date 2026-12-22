/**
 * Door and window alerts: something left open, everyone out with something open, and the
 * bedtime check. Evaluated when a door, window, lock or person changes and on every tick.
 *
 * Homewick keeps its own episodes rather than trusting Home Assistant's `last_changed`, which
 * moves when someone goes from one zone to another, when a sensor briefly drops out, and when
 * Home Assistant restarts:
 *  - "open since" per door, window, garage door and lock: starts when it is first seen open,
 *    ends only when it is seen closed (or is left out of Homewick);
 *  - "everyone left at": starts when every matched person is seen away, ends only when someone
 *    is seen home.
 * "No signal" (`unavailable`/`unknown`) never starts or ends an episode. Each alert's dedupe
 * key names its episode, so one episode means one message.
 *
 * Alerts go to the grown-ups unless the family picked people, and always to named members —
 * never to wall displays, and never to children unless someone chose them.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, SmartAlertSettings, SmartOpening } from '@homewick/shared';
import { handleSubject, type NotificationAbout, type SubjectState } from '../../core/notification-subjects.js';
import { localDate, localTime } from '../../core/util.js';
import { isAvailable, readOpening, readPerson } from './read.js';
import type { Runtime } from './runtime.js';
import type { Thing } from './store.js';

/** How long everyone must have been out before saying so (phones flap at the edge of the garden). */
export const AWAY_GRACE_MS = 3 * 60_000;
/** The bedtime check goes out from the chosen time until this long after it. */
const BEDTIME_WINDOW_MIN = 120;

const OPENING_KINDS: Thing['kind'][] = ['door', 'window', 'garage', 'lock'];

const sent = new WeakMap<Runtime, Set<string>>();

export function listOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** When Homewick first saw each open thing open (ms), by thing id. */
export function openSince(rt: Runtime): Record<ID, number> {
  return rt.store.kv<Record<ID, number>>('openSince', () => ({}));
}

/** The people "everyone" means: included, matched to someone in the family, and who chose to show it. */
export function trackedPeople(rt: Runtime): Thing[] {
  const members = new Set(rt.members().map((m) => m.id));
  const shown = rt.store.presenceShown();
  return rt.store.things().filter((t) => t.kind === 'person' && rt.visible(t) && t.memberId !== null && members.has(t.memberId) && shown.has(t.memberId));
}

const startOf = (lastChanged: string, now: number): number => {
  const t = Date.parse(lastChanged);
  return Number.isFinite(t) ? Math.min(t, now) : now;
};

/** Bring the episodes up to date with what Home Assistant says now. Cheap; safe to call often. */
export function trackEpisodes(rt: Runtime): boolean {
  const now = rt.now().getTime();
  const store = rt.store;

  const before = openSince(rt);
  const next: Record<ID, number> = {};
  for (const t of store.things()) {
    if (!OPENING_KINDS.includes(t.kind) || !rt.visible(t)) continue;
    const s = rt.stateOf(t);
    const known = before[t.id];
    if (!isAvailable(s)) {
      // No signal: the episode (if any) carries on untouched.
      if (known !== undefined) next[t.id] = known;
      continue;
    }
    if (readOpening(t, s).open) next[t.id] = known ?? startOf(s.last_changed, now);
  }
  const episodesChanged = JSON.stringify(next) !== JSON.stringify(before);
  if (episodesChanged) store.setKv('openSince', next);

  const was = store.kv<number | null>('everyoneLeftAt', () => null);
  let left = was;
  const people = trackedPeople(rt);
  if (!people.length) left = null;
  else {
    const states = people.map((p) => rt.stateOf(p));
    if (states.some((s) => isAvailable(s) && readPerson(s).home === true)) left = null;
    else if (left === null && states.every((s) => isAvailable(s) && readPerson(s).home === false)) {
      left = Math.max(...states.map((s) => startOf(s!.last_changed, now)));
    }
    // Otherwise someone has no signal: neither a departure nor a return.
  }
  if (left !== was) store.setKv('everyoneLeftAt', left);
  return episodesChanged || left !== was;
}

/** When the last person left, if every (matched, non-hidden) person is away; null otherwise. */
export function everyoneAwaySince(rt: Runtime): number | null {
  return rt.store.kv<number | null>('everyoneLeftAt', () => null);
}

/** Everything that is open or unlocked right now among the things the family included; `since` is when Homewick first saw it open. */
export function openThings(rt: Runtime): SmartOpening[] {
  const since = openSince(rt);
  return rt.store
    .things()
    .filter((t) => OPENING_KINDS.includes(t.kind) && rt.visible(t))
    .map((t) => readOpening(t, rt.stateOf(t)))
    .filter((o) => o.available && o.open)
    .map((o) => (since[o.id] !== undefined ? { ...o, since: new Date(since[o.id]).toISOString() } : o));
}

/** Who door alerts go to: the people chosen (any since removed are skipped), otherwise every grown-up. */
export function alertRecipients(rt: Runtime, settings: SmartAlertSettings): ID[] {
  // Only grown-ups: these say what is unlocked and when everyone is out. Nobody grown-up picked means all of them.
  const grownUps = rt.members().filter((m) => m.role === 'admin' || m.role === 'adult').map((m) => m.id);
  const chosen = settings.memberIds.filter((id) => grownUps.includes(id));
  return chosen.length ? chosen : grownUps;
}

function describeOpen(open: SmartOpening[]): string {
  const ajar = open.filter((o) => o.kind !== 'lock').map((o) => o.name);
  const unlocked = open.filter((o) => o.kind === 'lock').map((o) => o.name);
  const parts: string[] = [];
  if (ajar.length) parts.push(`${listOf(ajar)} ${ajar.length === 1 ? 'is' : 'are'} open`);
  if (unlocked.length) parts.push(`${listOf(unlocked)} ${unlocked.length === 1 ? 'is' : 'are'} unlocked`);
  const text = parts.join(', and ');
  return text ? `${text}.` : '';
}

const minutesOfDay = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

export async function evaluateAlerts(rt: Runtime): Promise<void> {
  if (!rt.configured() || !rt.setupDone() || !rt.client?.connected) return;
  // The notices about an opening that has since closed end when the area says something changed; the episodes are
  // what they look at, so say so once they are up to date.
  if (trackEpisodes(rt)) rt.publishSoon();
  const notify = rt.app.services.notify;
  if (!notify) return;
  const settings: SmartAlertSettings = rt.store.alerts();
  if (settings.leftOpenMinutes === null && !settings.everyoneLeft && !settings.bedtimeCheck) return;
  const memberIds = alertRecipients(rt, settings);
  if (!memberIds.length) return;

  let done = sent.get(rt);
  if (!done) sent.set(rt, (done = new Set()));
  const send = async (key: string, title: string, body: string, about: NotificationAbout) => {
    if (done.has(key)) return;
    done.add(key);
    if (done.size > 500) done.clear();
    await notify.send({ kind: 'smarthome', title, body, url: '/smarthome', memberIds, dedupeKey: key, about });
  };

  const now = rt.now();
  const open = openThings(rt);

  if (settings.leftOpenMinutes !== null) {
    for (const o of open) {
      if (o.kind === 'lock' || !o.since) continue;
      const minutes = Math.floor((now.getTime() - Date.parse(o.since)) / 60_000);
      if (minutes < settings.leftOpenMinutes) continue;
      await send(`smarthome:left-open:${o.id}:${o.since}`, `${o.name} left open`, `It has been open for ${minutes >= 120 ? `${Math.floor(minutes / 60)} hours` : `${minutes} minutes`}.`, { type: 'smarthome', id: `left-open:${o.id}`, slot: o.since });
    }
  }

  if (settings.everyoneLeft && open.length) {
    const since = everyoneAwaySince(rt);
    if (since !== null && now.getTime() - since >= AWAY_GRACE_MS) {
      await send(`smarthome:everyone-left:${new Date(since).toISOString()}`, open.length === 1 ? 'Everyone is out and something is open' : `Everyone is out and ${open.length} things are open`, describeOpen(open), { type: 'smarthome', id: 'everyone-left', slot: new Date(since).toISOString() });
    }
  }

  if (settings.bedtimeCheck) {
    const tz = rt.timezone();
    const today = localDate(tz, now);
    const mins = minutesOfDay(localTime(tz, now));
    const start = minutesOfDay(settings.bedtimeTime);
    if (mins >= start && mins < start + BEDTIME_WINDOW_MIN && rt.store.kv<string | null>('bedtime', () => null) !== today) {
      rt.store.setKv('bedtime', today);
      if (open.length) {
        const lightsOn = rt.store.things().filter((t) => rt.lightLike(t) && rt.visible(t) && rt.stateOf(t)?.state === 'on').length;
        const lights = lightsOn ? ` ${lightsOn === 1 ? 'One light is' : `${lightsOn} lights are`} still on.` : '';
        await send(`smarthome:bedtime:${today}`, `Bedtime check: ${open.length === 1 ? 'one thing' : `${open.length} things`} still open`, `${describeOpen(open)}${lights}`, { type: 'smarthome', id: 'bedtime', date: today });
      }
    }
  }
}

/* ───────────── Ending the notices ───────────── */

const registeredFor = new WeakSet<FastifyInstance>();

const grownUp = (rt: Runtime, memberId: ID): boolean => rt.members().some((m) => m.id === memberId && (m.role === 'admin' || m.role === 'adult'));

/** Is anything still open? A thing with no signal that was open when the signal went counts as open: it is not known to be shut. */
function anythingOpen(rt: Runtime): boolean {
  const since = openSince(rt);
  for (const t of rt.store.things()) {
    if (!OPENING_KINDS.includes(t.kind) || !rt.visible(t)) continue;
    const s = rt.stateOf(t);
    if (!isAvailable(s)) {
      if (since[t.id] !== undefined) return true;
    } else if (readOpening(t, s).open) return true;
  }
  return false;
}

/**
 * What the smart home notices are about, and when each ends. None has a button: a door cannot be shut from here, and
 * the others are only looked at. Whenever the house cannot be read (not set up, not connected, a thing with no
 * signal) the answer is "still open", never "done".
 *
 *   left-open:<thing>   (slot: when it was first seen open)  ends when that thing is seen shut or locked
 *   everyone-left       (slot: when the last person left)    ends when someone is home, or nothing is open
 *   bedtime             (date: the day)                      ends when nothing is open, or the day is over
 *   appliance:<id>      (slot: the cycle, then | and finished or nudge) ends when it is emptied or started again
 *   boost:<thing>                                            ends when the heating is no longer boosting
 */
export function registerSmartNotices(app: FastifyInstance, current: () => Runtime | undefined): void {
  // The runtime is made again when the connection is set up afresh (and by tests); the handler is registered once and asks for the live one.
  if (registeredFor.has(app)) return;
  registeredFor.add(app);
  handleSubject(app, 'smarthome', {
    topics: ['smarthome'],
    state(about, memberId): SubjectState {
      const rt = current();
      if (!rt) return { open: true };
      if (!grownUp(rt, memberId) && !about.id.startsWith('appliance:')) return { open: false, how: 'gone' };
      const colon = about.id.indexOf(':');
      const kind = colon < 0 ? about.id : about.id.slice(0, colon);
      const ref = colon < 0 ? '' : about.id.slice(colon + 1);

      if (kind === 'appliance') {
        const a = rt.store.appliance(ref);
        if (!a) return { open: false, how: 'gone' };
        const cycle = (about.slot ?? '').split('|')[0];
        // A new cycle has begun, so this one is no longer the news.
        if (a.state.cycleId !== cycle) return { open: false, how: 'gone' };
        return a.state.finishedAt === null ? { open: false, how: 'done' } : { open: true };
      }

      // Everything below reads the house as it is now; without a working link to it, nothing can be said to be settled.
      if (!rt.configured() || !rt.client?.connected) return { open: true };

      if (kind === 'left-open' || kind === 'boost') {
        const t = rt.store.thing(ref);
        // A zone hidden from the family can still be boosting; only a door or window that is no longer watched is over.
        if (!t || (kind === 'left-open' && !rt.visible(t))) return { open: false, how: 'gone' };
        const s = rt.stateOf(t);
        if (!isAvailable(s)) return { open: true };
        if (kind === 'boost') return s.attributes.preset_mode === 'boost' ? { open: true } : { open: false, how: 'done' };
        if (readOpening(t, s).open) {
          // Shut and opened again since: that is another episode, with its own notice if it lasts.
          const since = openSince(rt)[t.id];
          return since !== undefined && about.slot && new Date(since).toISOString() !== about.slot ? { open: false, how: 'done' } : { open: true };
        }
        return { open: false, how: 'done' };
      }
      if (kind === 'everyone-left') {
        const since = everyoneAwaySince(rt);
        if (since === null || new Date(since).toISOString() !== about.slot) return { open: false, how: 'done' };
        return anythingOpen(rt) ? { open: true } : { open: false, how: 'done' };
      }
      if (kind === 'bedtime') {
        if (about.date && about.date < localDate(rt.timezone(), rt.now())) return { open: false, how: 'expired' };
        return anythingOpen(rt) ? { open: true } : { open: false, how: 'done' };
      }
      return { open: true };
    },
  });
}
