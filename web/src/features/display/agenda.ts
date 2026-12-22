/**
 * Household agenda items (a vet visit, a birthday, a holiday starting, food to use up) for the
 * "Coming up" panel, with anything the calendar already shows taken out so nothing is said twice.
 *
 * An item is left out when:
 *  - it is not for a wall display: adults-only, or hidden from anybody (a present). The server
 *    already withholds these from a real display; this keeps an adult's preview honest too;
 *  - the server says the calendar shows it (`onCalendar`): by `eventId` when there is one — the
 *    item goes only if that event is really among the events on screen — and otherwise (a family
 *    member's birthday) whenever the calendar has loaded;
 *  - the family typed the same thing into the calendar by hand: an event or holiday on the same
 *    day whose title is the same words, or contains them whole ("Christmas" / "Christmas Day").
 */
import type { AgendaItem, EventOccurrence, Holiday, IsoDate } from '@homewick/shared';
import { occursOn } from './time';

/** Lower-case words only: emoji, punctuation and the kind of apostrophe do not make two titles different. */
function words(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** The same words, or one title contains the other as whole words (and is more than a scrap). */
function sameThing(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length >= 4 && ` ${long} `.includes(` ${short} `);
}

export interface AgendaDay {
  date: IsoDate;
  items: AgendaItem[];
}

/**
 * The agenda items worth adding to the days `first`…`last`, by day.
 * A thing that spans days (a trip) is listed once: on its first day, or on `first` when already under way.
 * `events` is undefined while the calendar has not loaded (nothing is then assumed to be on it). `timeZone` is the
 * household's, which decides the day an event is on.
 */
export function agendaExtras(items: AgendaItem[], events: EventOccurrence[] | undefined, holidays: Holiday[], first: IsoDate, last: IsoDate, timeZone?: string): Map<IsoDate, AgendaItem[]> {
  const out = new Map<IsoDate, AgendaItem[]>();
  const seen = new Set<string>();
  const eventIds = new Set((events ?? []).map((e) => e.id));

  for (const item of items) {
    if (!item || typeof item.date !== 'string' || typeof item.title !== 'string') continue;
    if (item.adultOnly || (Array.isArray(item.hiddenFrom) && item.hiddenFrom.length > 0)) continue;

    const end = item.endDate && item.endDate > item.date ? item.endDate : item.date;
    const day = item.date < first && end >= first ? first : item.date;
    if (day < first || day > last) continue;

    const key = `${item.module}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    if (item.eventId) {
      if (eventIds.has(item.eventId)) continue;
    } else if (item.onCalendar && events !== undefined) {
      continue;
    }

    const title = words(item.title);
    const typedIn =
      (events ?? []).some((e) => occursOn(e, day, timeZone) && sameThing(title, words(e.title))) ||
      holidays.some((h) => h.date <= day && day <= (h.endDate || h.date) && sameThing(title, words(h.name)));
    if (typedIn) continue;

    const list = out.get(day);
    if (list) list.push(item);
    else out.set(day, [item]);
  }
  return out;
}
