import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { IsoDate, WeatherForecast } from '@homewick/shared';

/** When a stale forecast is from: "14:15" today, "Tue 14:15" this week, "12 Dec 14:15" before that. */
function fetchedWhen(at: Date, now: Date, clock: (d: Date) => string, dayOf: (d: Date) => IsoDate): string {
  const day = parseISO(dayOf(at));
  const days = differenceInCalendarDays(parseISO(dayOf(now)), day);
  const time = clock(at).trim();
  if (days <= 0) return time;
  return `${format(day, days < 7 ? 'EEE' : 'd MMM')} ${time}`;
}

/**
 * The plain line for a forecast the server couldn't update (it marks it `stale`): "Forecast from Tue 14:15 —
 * couldn't update", or, once it is too old to show at all, "Couldn't update the forecast since Tue 14:15". Null for
 * an up-to-date forecast. `dayOf` gives the calendar day of an instant: the device's own unless told otherwise.
 */
export function staleForecastNote(
  forecast: WeatherForecast | null | undefined,
  now: Date,
  clock: (d: Date) => string,
  dayOf: (d: Date) => IsoDate = (d) => format(d, 'yyyy-MM-dd'),
): string | null {
  if (!forecast?.stale || !forecast.fetchedAt) return null;
  const at = new Date(forecast.fetchedAt);
  if (Number.isNaN(at.getTime())) return null;
  const when = fetchedWhen(at, now, clock, dayOf);
  return forecast.available ? `Forecast from ${when} — couldn’t update` : `Couldn’t update the forecast since ${when}`;
}

/**
 * The forecast a wall display can show, or null when there is nothing worth a panel. A stale forecast has no "now"
 * (it was only true when fetched) but its days still say what's coming, and that it is old. Past a day the server
 * sends no forecast at all, only when it last had one: that is kept too, so the screen can say since when it couldn't
 * update rather than the weather silently vanishing.
 */
export function displayableForecast(f: WeatherForecast | undefined): WeatherForecast | null {
  if (!f) return null;
  const staleOnly = Boolean(f.stale && f.fetchedAt);
  if (!staleOnly && (!f.available || !f.current)) return null;
  return { ...f, hourly: Array.isArray(f.hourly) ? f.hourly : [], daily: Array.isArray(f.daily) ? f.daily : [] };
}
