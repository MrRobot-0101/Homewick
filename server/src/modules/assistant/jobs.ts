/**
 * Ember's background work, as one function of the clock: `runTick(app, state, now)`.
 * The scheduler calls it every minute; tests call it with whatever `now` they like.
 *
 * - Scheduled briefings: each member's morning / evening briefing at their chosen
 *   local time, a Sunday-evening preview of the week, and a household morning
 *   briefing for the wall display. Each is generated once per day and kind.
 * - Proactive nudges: rain on an outdoor-looking plan in the next few hours, and
 *   two of tomorrow's plans overlapping. At most a couple per member per day.
 */
import { accessFor, emberAllowedFor, policyFor } from './access.js';
import { policyRefusal } from './tool-policy.js';
import type { FastifyInstance } from 'fastify';
import type { Briefing, BriefingKind, EventOccurrence, ID, IsoDate, WeatherForecast } from '@homewick/shared';
import { addDays, localDate, localTime, weekday } from '../../core/util.js';
import { TEMPORARY_BRIEFING, findClashes, generateBriefing, involves, toEv, wetDuring, type Ev, type WetKind } from './briefing.js';
import { fmtTime, minutesOf } from './format.js';
import type { AssistantState } from './state.js';

/** When the wall display's morning briefing is written (household local time). */
export const HOUSEHOLD_MORNING_TIME = '06:00';
/** A briefing whose minute was missed (server asleep, restart) is still sent up to this long afterwards. */
export const CATCH_UP_MINUTES = 120;
export const MAX_NUDGES_PER_DAY = 2;
/** Nudges stay quiet outside these local hours. */
export const NUDGE_HOURS = { from: '07:00', to: '21:30' };
/** Tomorrow's overlaps are pointed out from this time of day. */
export const CLASH_NUDGE_FROM = '17:00';
/** Rain nudges look this far ahead, and not at things about to start. */
const RAIN_LOOKAHEAD_MS = 3 * 60 * 60_000;
const RAIN_MIN_NOTICE_MS = 15 * 60_000;
const KEEP_DAYS = 30;
/** Usage rows (no content) feed the dashboard's history; activity is the admin's log. */
export const USAGE_KEEP_DAYS = 400;
export const ACTIVITY_KEEP_DAYS = 365;

/**
 * Retention, once a day whatever Ember's switch says: conversations older than the household's
 * retention period (Settings → Ember AI; none means keep), old usage and activity, expired cache
 * entries and pending confirmations.
 */
export function pruneEmber(state: AssistantState, today: IsoDate, now: Date): void {
  const days = state.ember.config().privacy.retentionDays;
  const dayMs = 86_400_000;
  state.ember.prune({
    conversationsBefore: days === null ? null : new Date(now.getTime() - days * dayMs).toISOString(),
    usageBefore: addDays(today, -USAGE_KEEP_DAYS),
    activityBefore: new Date(now.getTime() - ACTIVITY_KEEP_DAYS * dayMs).toISOString(),
    nowIso: now.toISOString(),
  });
  state.prunedOn = today;
}

const due = (target: string, nowTime: string): boolean => {
  const late = minutesOf(nowTime) - minutesOf(target);
  return late >= 0 && late < CATCH_UP_MINUTES;
};

export interface TickResult {
  briefings: Briefing[];
  nudges: number;
}

async function push(
  app: FastifyInstance,
  input: { kind: 'digest' | 'event'; body: string; url: string; memberId: ID; dedupeKey: string },
): Promise<void> {
  try {
    await app.services.notify?.send({
      kind: input.kind,
      title: 'Ember',
      body: input.body,
      url: input.url,
      memberIds: [input.memberId],
      pref: 'assistantBriefings',
      dedupeKey: input.dedupeKey,
    });
  } catch (err) {
    app.log.warn({ err }, 'assistant: could not send notification');
  }
}

async function scheduledBriefing(
  app: FastifyInstance,
  state: AssistantState,
  kind: BriefingKind,
  memberId: ID | null,
  today: IsoDate,
  now: Date,
): Promise<Briefing | null> {
  const key = `briefing:${kind}:${memberId ?? 'household'}:${today}`;
  if (!state.store.claim(key, 'briefing', memberId, today)) return null;
  const briefing = await generateBriefing(app, state, { kind, memberId, now });
  if (briefing.id === TEMPORARY_BRIEFING) {
    state.store.releaseBriefing(key);
    return null;
  }
  if (memberId) await push(app, { kind: 'digest', body: briefing.headline, url: '/assistant', memberId, dedupeKey: `assistant:${kind}:${memberId}:${today}` });
  return briefing;
}

const WET_NUDGE: Record<WetKind, string> = { rain: 'Rain is likely', snow: 'Snow is forecast', thunderstorms: 'Thunderstorms are forecast' };

async function nudges(app: FastifyInstance, state: AssistantState, now: Date, today: IsoDate, nowTime: string): Promise<number> {
  if (nowTime < NUDGE_HOURS.from || nowTime >= NUDGE_HOURS.to) return 0;
  const { store } = state;
  // Only people Ember is on for: a child who has not been approved gets no nudges at all.
  const recipients = app.listMembers().filter((m) => emberAllowedFor(app, state.ember, m.id) && store.getPrefs(m.id).proactiveNudges);
  if (recipients.length === 0) return 0;

  const settings = app.settings.get();
  const tz = settings.timezone;
  const tomorrow = addDays(today, 1);
  let occurrences: EventOccurrence[] = [];
  try {
    occurrences = app.services.events?.occurrences(today, tomorrow) ?? [];
  } catch (err) {
    app.log.warn({ err }, 'assistant: could not read events for nudges');
    return 0;
  }
  const events = occurrences.map((e) => toEv(tz, e)).filter((e) => !e.birthday);
  const t = (hhmm: string) => fmtTime(hhmm, settings.timeFormat);

  // Only fetch the forecast when something outdoor-looking is coming up soon.
  const soon = events.filter(
    (e) => !e.allDay && e.outdoor && e.startMs - now.getTime() >= RAIN_MIN_NOTICE_MS && e.startMs - now.getTime() <= RAIN_LOOKAHEAD_MS,
  );
  let forecast: WeatherForecast | null = null;
  if (soon.length) {
    try {
      forecast = (await app.services.weather?.forecast()) ?? null;
    } catch {
      forecast = null;
    }
  }
  const wetSoon = soon
    .map((e) => ({ e, wet: wetDuring(forecast, tz, e) }))
    .filter((x): x is { e: Ev; wet: { what: WetKind; time: string | null } } => x.wet !== null);

  const tomorrowsClashes = nowTime >= CLASH_NUDGE_FROM ? findClashes(events.filter((e) => e.date === tomorrow)) : [];

  let sent = 0;
  const config = state.ember.config();
  for (const member of recipients) {
    // Both nudges name what is in the calendar: not for someone whose Ember may not read it.
    if (policyRefusal('get_events', policyFor(accessFor(state.ember, config, member.id, member.role), config)) !== null) continue;
    const candidates: { key: string; body: string; url: string }[] = [];
    for (const { e, wet } of wetSoon) {
      if (!involves(e, member.id)) continue;
      candidates.push({
        key: `nudge:rain:${member.id}:${e.occurrenceId}`,
        body: `${WET_NUDGE[wet.what]} around ${t(wet.time ?? e.time ?? nowTime)} — take a coat to ${e.title}.`,
        url: `/calendar?date=${e.date}`,
      });
    }
    for (const c of tomorrowsClashes) {
      if (!involves(c.a, member.id) || !involves(c.b, member.id)) continue;
      const ids = [c.a.occurrenceId, c.b.occurrenceId].sort().join('+');
      candidates.push({
        key: `nudge:clash:${member.id}:${ids}`,
        body: `Heads up: ${c.a.title} and ${c.b.title} overlap tomorrow${c.b.time ? ` at ${t(c.b.time)}` : ''}.`,
        url: `/calendar?date=${tomorrow}`,
      });
    }
    for (const candidate of candidates) {
      if (store.countClaims('nudge', member.id, today) >= MAX_NUDGES_PER_DAY) break;
      if (!store.claim(candidate.key, 'nudge', member.id, today)) continue;
      await push(app, { kind: 'event', body: candidate.body, url: candidate.url, memberId: member.id, dedupeKey: candidate.key });
      sent++;
    }
  }
  return sent;
}

/** Everything Ember does unprompted, for the minute containing `now`. Safe to call as often as you like. */
export async function runTick(app: FastifyInstance, state: AssistantState, now: Date): Promise<TickResult> {
  const result: TickResult = { briefings: [], nudges: 0 };
  if (state.tickRunning) return result;
  state.tickRunning = true;
  try {
    const tz = app.settings.get().timezone;
    const today = localDate(tz, now);
    const nowTime = localTime(tz, now);
    const isSunday = weekday(today) === 0;
    if (state.prunedOn !== today) pruneEmber(state, today, now);
    const keep = (b: Briefing | null) => {
      if (b) result.briefings.push(b);
    };
    const attempt = async (kind: BriefingKind, memberId: ID | null) => {
      try {
        keep(await scheduledBriefing(app, state, kind, memberId, today, now));
      } catch (err) {
        app.log.error({ err, kind, memberId }, 'assistant: scheduled briefing failed');
      }
    };

    // The household switch turns off every briefing and nudge, including the wall display's.
    if (!state.ember.config().enabled) return result;

    if (due(HOUSEHOLD_MORNING_TIME, nowTime)) {
      await attempt('morning', null);
      state.store.prune(addDays(today, -KEEP_DAYS));
    }

    for (const member of app.listMembers()) {
      if (!emberAllowedFor(app, state.ember, member.id)) continue;
      const prefs = state.store.getPrefs(member.id);
      if (prefs.morningBriefing && due(prefs.morningTime, nowTime)) await attempt('morning', member.id);
      // On Sundays the week-ahead preview takes the evening slot.
      const weeklyTonight = isSunday && prefs.weeklyPreview;
      if (weeklyTonight && due(prefs.eveningTime, nowTime)) await attempt('weekly', member.id);
      if (prefs.eveningBriefing && !weeklyTonight && due(prefs.eveningTime, nowTime)) await attempt('evening', member.id);
    }

    try {
      result.nudges = await nudges(app, state, now, today, nowTime);
    } catch (err) {
      app.log.error({ err }, 'assistant: nudges failed');
    }
  } finally {
    state.tickRunning = false;
  }
  return result;
}
