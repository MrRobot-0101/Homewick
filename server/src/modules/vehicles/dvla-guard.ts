/**
 * Every DVLA look-up goes through here, so that Homewick stays a polite, light user of DVLA's
 * Vehicle Enquiry Service whoever (or whatever) is asking:
 *
 *  - a cache: an answer for a registration is kept for a day (per key), so the add-a-car form, the
 *    weekly check and "Check now" do not ask twice about the same car;
 *  - an app-wide limit, far below DVLA's own: at most 20 look-ups an hour and 100 a day;
 *  - backing off: when DVLA says it is busy (429) or does not answer, nobody asks again for a
 *    minute, then two, four… up to six hours, until a look-up works;
 *  - the integrations page hears about every real look-up, good or bad (`health.report('dvla')`),
 *    marked as not checked against the live service. The key never goes into a message.
 *
 * Per-vehicle limits (once a day by hand unless an admin asks, the weekly check) are in routes.ts and jobs.ts.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DvlaLookup } from '@homewick/shared';
import { looksLikeRegistration, lookupVehicle, normaliseRegistration } from './dvla.js';
import { stateKeys, vehiclesState } from './state.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const DVLA_CACHE_MS = 24 * HOUR;
export const DVLA_PER_HOUR = 20;
export const DVLA_PER_DAY = 100;
const KEY_COOLDOWN = 'dvla.cooldown';
const KEY_CALLS = 'dvla.calls';

/** After `failures` busy or unanswered look-ups in a row: 1 minute, doubling, at most 6 hours. */
export const dvlaCooldownMs = (failures: number): number => Math.min(6 * HOUR, MINUTE * 2 ** Math.max(0, failures - 1));

export const keyFingerprint = (key: string): string => createHash('sha256').update(key).digest('hex').slice(0, 12);

interface Cached {
  at: string;
  key: string;
  result: DvlaLookup;
}

const timeText = (ms: number, tz: string): string => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: tz });

/** `ownLimit`: Homewick's own limit was reached, so DVLA was not asked. Nothing is wrong with the vehicle or with DVLA. */
export type GuardedLookup = DvlaLookup & { ownLimit?: true };

export interface DvlaGuard {
  /**
   * Ask DVLA about a registration (or answer from the day's cache). `fresh` skips the cache (an
   * admin asking on purpose); the app-wide limits always apply. Never throws.
   */
  lookup(registration: string, opts?: { fresh?: boolean }): Promise<GuardedLookup>;
}

export function createDvlaGuard(app: FastifyInstance, tz: () => string): DvlaGuard {
  const state = vehiclesState(app);

  const report = (status: 'ok' | 'warning' | 'error' | 'off', message: string | null, detail: Record<string, string | number | boolean | null> = {}): void => {
    try {
      app.services.health?.report('dvla', { label: 'DVLA vehicle look-up', status, message, ok: status === 'ok', verified: false, detail });
    } catch (err) {
      app.log.error({ err }, 'vehicles: could not report DVLA health');
    }
  };

  async function lookup(raw: string, opts: { fresh?: boolean } = {}): Promise<GuardedLookup> {
    const key = app.settings.get().integrations.dvlaApiKey ?? '';
    const registration = normaliseRegistration(raw);
    // "Not set up", or not a registration number at all: answered without asking anyone, and not counted.
    if (!key || !looksLikeRegistration(registration)) return lookupVehicle(state.fetch, key, registration);
    const print = keyFingerprint(key);
    const now = state.now().getTime();

    if (!opts.fresh && registration) {
      const cached = state.kv.get<Cached>(stateKeys.dvlaCache(registration));
      if (cached && cached.key === print && now - Date.parse(cached.at) < DVLA_CACHE_MS) return cached.result;
    }

    const cooldown = state.kv.get<{ until: string; failures: number }>(KEY_COOLDOWN);
    if (cooldown && Date.parse(cooldown.until) > now) {
      return { ok: false, reason: 'busy', message: `DVLA was not answering properly a moment ago, so Homewick is giving it a rest until ${timeText(Date.parse(cooldown.until), tz())}. Try again after that.` };
    }

    // App-wide limits: count real calls in the last hour and day.
    const calls = (state.kv.get<string[]>(KEY_CALLS) ?? []).filter((at) => now - Date.parse(at) < 24 * HOUR);
    const lastHour = calls.filter((at) => now - Date.parse(at) < HOUR).length;
    if (lastHour >= DVLA_PER_HOUR || calls.length >= DVLA_PER_DAY) {
      return { ok: false, reason: 'busy', message: 'Homewick has asked DVLA about a lot of vehicles recently. Try again a little later.', ownLimit: true };
    }
    state.kv.set(KEY_CALLS, [...calls, new Date(now).toISOString()]);

    const result = await lookupVehicle(state.fetch, key, registration);
    if (state.closed) return result;

    if (result.ok || result.reason === 'not-found' || result.reason === 'bad-registration') {
      state.kv.remove(KEY_COOLDOWN);
      // A known answer is worth keeping for a day; "not found" too (it will not change by asking again today).
      if (result.ok || result.reason === 'not-found') state.kv.set(stateKeys.dvlaCache(registration), { at: new Date(now).toISOString(), key: print, result } satisfies Cached);
      report('ok', result.ok ? null : 'The last registration asked about was not found by DVLA.', { lastLookup: new Date(now).toISOString() });
    } else if (result.reason === 'busy' || result.reason === 'unavailable') {
      const failures = (cooldown?.failures ?? 0) + 1;
      state.kv.set(KEY_COOLDOWN, { until: new Date(now + dvlaCooldownMs(failures)).toISOString(), failures });
      report(result.reason === 'busy' ? 'warning' : 'error', result.reason === 'busy' ? 'DVLA said it was busy (too many look-ups). Homewick is backing off.' : "DVLA didn't answer properly. Homewick will try again later.", {
        failuresInARow: failures,
      });
    } else if (result.reason === 'key-rejected') {
      report('error', 'DVLA turned the key down. An admin should check it under Vehicles → DVLA look-up.');
    }
    return result;
  }

  return { lookup };
}
