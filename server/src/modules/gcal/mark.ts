/**
 * The mark Homewick puts on the copies it makes in Google Calendar, so that it knows them for its own after the
 * account has been disconnected and connected again (when the record of what was sent has gone).
 *
 * A copy carries its Homewick event's id and, beside it, a signature made only here that fits that one Homewick event,
 * Google calendar and Google event.
 */
import crypto from 'node:crypto';
import type { Store as CalendarStore } from '../calendar/store.js';
import type { GoogleEvent } from './google.js';

/** Both left out of household exports like any other secret (their names say so), so they are made again together. */
const SECRET_KEY = 'gcal_signing_secret';
/** When this household started signing: copies made before then carry no signature. */
const SINCE_KEY = 'gcal_signing_secret_since';

export function createMarks(cal: CalendarStore, now: () => number) {
  function stored(key: string, make: () => string): string {
    let value = cal.meta(key);
    if (value === null) {
      value = make();
      cal.setMeta(key, value);
    }
    return value;
  }
  const secret = (): string => stored(SECRET_KEY, () => crypto.randomBytes(32).toString('base64url'));
  const since = (): number => Number(stored(SINCE_KEY, () => String(now())));
  const sign = (eventId: string, calendarId: string, googleEventId: string): string =>
    crypto.createHmac('sha256', secret()).update(JSON.stringify([eventId, calendarId, googleEventId])).digest('base64url');

  return {
    since,
    /** Make the secret, and note when, the first time this version runs. */
    prepare(): void {
      secret();
      since();
    },
    /** The private properties of a copy Homewick is about to create. */
    propertiesFor: (eventId: string, calendarId: string, googleEventId: string): Record<string, string> => ({
      homewickId: eventId,
      homewickSig: sign(eventId, calendarId, googleEventId),
    }),
    /** Is this Google event, on this calendar, the copy Homewick made of that event? */
    signed(g: GoogleEvent, calendarId: string, eventId: string): boolean {
      const given = g.extendedProperties?.private?.homewickSig;
      if (typeof given !== 'string') return false;
      const a = Buffer.from(given);
      const b = Buffer.from(sign(eventId, calendarId, g.id));
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    },
  };
}

export type Marks = ReturnType<typeof createMarks>;
