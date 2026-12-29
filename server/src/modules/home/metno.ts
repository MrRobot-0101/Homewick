/**
 * MET Norway Locationforecast 2.0 (https://api.met.no/weatherapi/locationforecast/2.0/documentation): the
 * default forecast provider. Free to use commercially under NLOD 2.0 / CC BY 4.0 with attribution, on these
 * conditions from MET's Terms of Service (https://api.met.no/doc/TermsOfService), which this module follows:
 *
 *  - every request identifies the application and a contact (the User-Agent from core/providers);
 *  - coordinates have at most 4 decimals;
 *  - a forecast is not asked for again before its `Expires` time, and repeat requests send `If-Modified-Since`;
 *  - HTTP 429 (throttled) backs off; 203 means the product is deprecated (logged for the operator).
 *
 * The answer is a timeseries in UTC: hourly for about two and a half days, then every six hours. This module
 * turns it into the same StoredWeather shape the Open-Meteo parser produces, so Discover, Ember and the wall
 * display do not need to know which provider answered.
 */
import type { HouseholdSettings, IsoDateTime, WeatherCondition, WeatherDay, WeatherHour, WeatherNow } from '@homewick/shared';
import { addDays, localDate, zonedToUtc } from '../../core/util.js';
import { isRecord } from './common.js';
import { outdoorScore, type StoredWeather } from './weather.js';

export const MET_FORECAST_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const FORECAST_DAYS = 10;
const HOUR_MS = 3_600_000;

type Units = HouseholdSettings['units'];

export function buildMetUrl(latitude: number, longitude: number): string {
  // MET refuses more than 4 decimals (and caches better with fewer).
  // Two decimal places: about 1 km. Enough for a forecast; the home's exact location never leaves the household.
  return `${MET_FORECAST_URL}?lat=${latitude.toFixed(2)}&lon=${longitude.toFixed(2)}`;
}

/* ───────────────────────────── Symbols ───────────────────────────── */

const SYMBOLS: Record<string, { condition: WeatherCondition; summary: string; night?: string }> = {
  clearsky: { condition: 'clear', summary: 'Sunny', night: 'Clear' },
  fair: { condition: 'clear', summary: 'Mostly sunny', night: 'Mostly clear' },
  partlycloudy: { condition: 'partly-cloudy', summary: 'Partly cloudy' },
  cloudy: { condition: 'cloudy', summary: 'Overcast' },
  fog: { condition: 'fog', summary: 'Fog' },
  lightrain: { condition: 'rain', summary: 'Light rain' },
  rain: { condition: 'rain', summary: 'Rain' },
  heavyrain: { condition: 'heavy-rain', summary: 'Heavy rain' },
  lightrainshowers: { condition: 'rain', summary: 'Light showers' },
  rainshowers: { condition: 'rain', summary: 'Showers' },
  heavyrainshowers: { condition: 'heavy-rain', summary: 'Heavy showers' },
  lightsleet: { condition: 'sleet', summary: 'Light sleet' },
  sleet: { condition: 'sleet', summary: 'Sleet' },
  heavysleet: { condition: 'sleet', summary: 'Heavy sleet' },
  lightsleetshowers: { condition: 'sleet', summary: 'Light sleet showers' },
  sleetshowers: { condition: 'sleet', summary: 'Sleet showers' },
  heavysleetshowers: { condition: 'sleet', summary: 'Heavy sleet showers' },
  lightsnow: { condition: 'snow', summary: 'Light snow' },
  snow: { condition: 'snow', summary: 'Snow' },
  heavysnow: { condition: 'snow', summary: 'Heavy snow' },
  lightsnowshowers: { condition: 'snow', summary: 'Light snow showers' },
  snowshowers: { condition: 'snow', summary: 'Snow showers' },
  heavysnowshowers: { condition: 'snow', summary: 'Heavy snow showers' },
};

/** "lightrainshowers_day" → condition and wording. Every "…andthunder" symbol is a thunderstorm. Unknown: cloudy. */
export function describeMetSymbol(code: unknown, isDay = true): { condition: WeatherCondition; summary: string } {
  if (typeof code !== 'string' || !code) return { condition: 'cloudy', summary: 'Cloudy' };
  const base = code.replace(/_(day|night|polartwilight)$/, '');
  if (base.includes('thunder')) return { condition: 'thunder', summary: 'Thunderstorm' };
  const info = SYMBOLS[base];
  if (!info) return { condition: 'cloudy', summary: 'Cloudy' };
  return { condition: info.condition, summary: !isDay && info.night ? info.night : info.summary };
}

const symbolIsDay = (code: unknown): boolean | null =>
  typeof code !== 'string' ? null : code.endsWith('_night') ? false : code.endsWith('_day') || code.endsWith('_polartwilight') ? true : null;

/* ───────────────────────────── Sun ───────────────────────────── */

const rad = Math.PI / 180;

/**
 * Sunrise and sunset (UTC instants) for a calendar day at a place: the sunrise equation (NOAA-style solar
 * position, within a minute or two), with the usual −0.833° for refraction and the sun's radius. Null in polar
 * day or night.
 */
export function sunTimes(date: string, latitude: number, longitude: number): { sunrise: Date; sunset: Date } | null {
  const [y, m, d] = date.split('-').map(Number);
  const noonUtc = Date.UTC(y, m - 1, d, 12);
  const jd = noonUtc / 86_400_000 + 2440587.5;
  const n = Math.round(jd - 2451545.0 + 0.0008);
  const jStar = n - longitude / 360;
  const M = (357.5291 + 0.98560028 * jStar) % 360;
  const C = 1.9148 * Math.sin(M * rad) + 0.02 * Math.sin(2 * M * rad) + 0.0003 * Math.sin(3 * M * rad);
  const lambda = (M + C + 180 + 102.9372) % 360;
  const jTransit = 2451545.0 + jStar + 0.0053 * Math.sin(M * rad) - 0.0069 * Math.sin(2 * lambda * rad);
  const sinDec = Math.sin(lambda * rad) * Math.sin(23.4397 * rad);
  const cosDec = Math.cos(Math.asin(sinDec));
  const cosW = (Math.sin(-0.833 * rad) - Math.sin(latitude * rad) * sinDec) / (Math.cos(latitude * rad) * cosDec);
  if (cosW > 1 || cosW < -1) return null;
  const w = Math.acos(cosW) / rad;
  const toDate = (j: number) => new Date(Math.round((j - 2440587.5) * 86_400_000));
  return { sunrise: toDate(jTransit - w / 360), sunset: toDate(jTransit + w / 360) };
}

/* ───────────────────────────── Feels like ───────────────────────────── */

/** Apparent temperature (°C) from air temperature (°C), wind (km/h) and humidity (%): wind chill or heat index. */
export function feelsLikeC(tempC: number, windKmh: number, humidity: number): number {
  if (tempC <= 10 && windKmh > 4.8) {
    const v = Math.pow(windKmh, 0.16);
    return 13.12 + 0.6215 * tempC - 11.37 * v + 0.3965 * tempC * v;
  }
  if (tempC >= 27 && humidity >= 40) {
    const T = (tempC * 9) / 5 + 32;
    const R = humidity;
    const hiF = -42.379 + 2.04901523 * T + 10.14333127 * R - 0.22475541 * T * R - 0.00683783 * T * T - 0.05481717 * R * R + 0.00122874 * T * T * R + 0.00085282 * T * R * R - 0.00000199 * T * T * R * R;
    return ((hiF - 32) * 5) / 9;
  }
  return tempC;
}

/* ───────────────────────────── Parsing ───────────────────────────── */

interface Step {
  time: number;
  temp: number | null;
  humidity: number | null;
  windMs: number | null;
  uv: number | null;
  next1: { symbol: string | null; mm: number | null; chance: number | null } | null;
  next6: { symbol: string | null; mm: number | null; chance: number | null } | null;
  next12: { symbol: string | null; chance: number | null } | null;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round1 = (n: number) => Math.round(n * 10) / 10;

function period(v: unknown): { symbol: string | null; mm: number | null; chance: number | null } | null {
  if (!isRecord(v)) return null;
  const summary = isRecord(v.summary) ? v.summary : {};
  const details = isRecord(v.details) ? v.details : {};
  return {
    symbol: typeof summary.symbol_code === 'string' ? summary.symbol_code : null,
    mm: num(details.precipitation_amount),
    chance: num(details.probability_of_precipitation),
  };
}

function steps(raw: unknown): Step[] {
  if (!isRecord(raw) || !isRecord(raw.properties) || !Array.isArray(raw.properties.timeseries)) throw new Error('Unexpected forecast response');
  const out: Step[] = [];
  for (const t of raw.properties.timeseries) {
    if (!isRecord(t) || typeof t.time !== 'string' || !isRecord(t.data)) continue;
    const time = Date.parse(t.time);
    if (!Number.isFinite(time)) continue;
    const instant = isRecord(t.data.instant) && isRecord(t.data.instant.details) ? t.data.instant.details : {};
    out.push({
      time,
      temp: num(instant.air_temperature),
      humidity: num(instant.relative_humidity),
      windMs: num(instant.wind_speed),
      uv: num(instant.ultraviolet_index_clear_sky),
      next1: period(t.data.next_1_hours),
      next6: period(t.data.next_6_hours),
      next12: period(t.data.next_12_hours),
    });
  }
  return out.sort((a, b) => a.time - b.time);
}

/** Turn a MET Norway Locationforecast "complete" answer into the stored shape (temperatures and wind in `units`). */
export function parseMetNorway(raw: unknown, place: { latitude: number; longitude: number }, tz: string, units: Units, fetchedAt: IsoDateTime, now = Date.parse(fetchedAt)): StoredWeather {
  const series = steps(raw);
  if (!series.length) throw new Error('Forecast response held no usable data');
  const imperial = units === 'imperial';
  const t = (c: number) => (imperial ? round1((c * 9) / 5 + 32) : round1(c));
  const wind = (ms: number) => (imperial ? round1(ms * 2.236936) : round1(ms * 3.6));

  const sunCache = new Map<string, { sunrise: Date; sunset: Date } | null>();
  const sunFor = (date: string) => {
    if (!sunCache.has(date)) sunCache.set(date, sunTimes(date, place.latitude, place.longitude));
    return sunCache.get(date)!;
  };
  const isDayAt = (time: number, symbol: string | null): boolean => {
    const bySymbol = symbolIsDay(symbol);
    if (bySymbol !== null) return bySymbol;
    const sun = sunFor(localDate(tz, new Date(time)));
    // Polar day or night: summer in that hemisphere means the sun stays up.
    if (!sun) {
      const month = new Date(time).getUTCMonth();
      return (month >= 3 && month <= 8) === place.latitude > 0;
    }
    return time >= sun.sunrise.getTime() && time < sun.sunset.getTime();
  };

  // Hours: the hourly part of the series (each step with a next-hour period).
  const hours: WeatherHour[] = [];
  for (const s of series) {
    if (s.temp === null || !s.next1) continue;
    const isDay = isDayAt(s.time, s.next1.symbol);
    const chance = s.next1.chance ?? s.next6?.chance;
    hours.push({
      time: new Date(s.time).toISOString(),
      temperature: t(s.temp),
      condition: describeMetSymbol(s.next1.symbol, isDay).condition,
      precipitationChance: chance == null ? null : Math.round(Math.min(100, Math.max(0, chance))),
      isDay,
    });
  }

  // Days: group by household-local date. Rain is summed without counting a period twice (hourly periods
  // first, then six-hourly ones once the series thins out).
  interface Acc { temps: number[]; mm: number; chance: number | null; windMs: number; uv: number; steps: Step[] }
  const byDay = new Map<string, Acc>();
  let coveredUntil = -Infinity;
  for (const s of series) {
    const date = localDate(tz, new Date(s.time));
    let acc = byDay.get(date);
    if (!acc) byDay.set(date, (acc = { temps: [], mm: 0, chance: null, windMs: 0, uv: 0, steps: [] }));
    acc.steps.push(s);
    if (s.temp !== null) acc.temps.push(s.temp);
    if (s.windMs !== null) acc.windMs = Math.max(acc.windMs, s.windMs);
    if (s.uv !== null) acc.uv = Math.max(acc.uv, s.uv);
    // The hour's own chance where there is one. A longer period counts only when most of it falls in this day:
    // the six hours from 22:00 are mostly tomorrow's.
    const left = zonedToUtc(tz, addDays(date, 1), '00:00').getTime() - s.time;
    const mostly = (hours: number) => left > (hours * HOUR_MS) / 2;
    const chance = s.next1?.chance ?? (mostly(6) ? s.next6?.chance : null) ?? (mostly(12) ? s.next12?.chance : null);
    if (chance != null) acc.chance = Math.max(acc.chance ?? 0, chance);
    if (s.time >= coveredUntil) {
      if (s.next1 && s.next1.mm !== null) {
        acc.mm += s.next1.mm;
        coveredUntil = s.time + HOUR_MS;
      } else if (s.next6 && s.next6.mm !== null) {
        acc.mm += s.next6.mm;
        coveredUntil = s.time + 6 * HOUR_MS;
      }
    }
  }

  const days: WeatherDay[] = [];
  for (const [date, acc] of [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    // A day the series only touches at midnight says nothing about its weather.
    if (acc.temps.length < 2) continue;
    const noon = zonedToUtc(tz, date, '12:00').getTime();
    const near = (pick: (s: Step) => string | null | undefined, target: number) =>
      acc.steps.filter((s) => pick(s)).sort((a, b) => Math.abs(a.time - target) - Math.abs(b.time - target))[0];
    const morning = zonedToUtc(tz, date, '06:00').getTime();
    const daySymbolStep = near((s) => s.next12?.symbol, morning) ?? near((s) => s.next6?.symbol, noon) ?? near((s) => s.next1?.symbol, noon);
    const symbol = daySymbolStep?.next12?.symbol ?? daySymbolStep?.next6?.symbol ?? daySymbolStep?.next1?.symbol ?? null;
    const { condition, summary } = describeMetSymbol(symbol, true);
    const sun = sunFor(date);
    const partial = {
      condition,
      tempMax: t(Math.max(...acc.temps)),
      precipitationChance: acc.chance === null ? null : Math.round(Math.min(100, acc.chance)),
      precipitationMm: round1(acc.mm),
      windSpeedMax: wind(acc.windMs),
    };
    days.push({
      date,
      summary,
      tempMin: t(Math.min(...acc.temps)),
      ...partial,
      sunrise: (sun?.sunrise ?? zonedToUtc(tz, date, '06:00')).toISOString(),
      sunset: (sun?.sunset ?? zonedToUtc(tz, date, '18:00')).toISOString(),
      uvIndexMax: round1(acc.uv),
      outdoorScore: outdoorScore(partial, units),
    });
    if (days.length >= FORECAST_DAYS) break;
  }

  // Now: the latest step at or before the present (or the first one).
  const nowStep = [...series].reverse().find((s) => s.time <= now && s.temp !== null) ?? series.find((s) => s.temp !== null) ?? null;
  let current: WeatherNow | null = null;
  if (nowStep && nowStep.temp !== null) {
    const symbol = nowStep.next1?.symbol ?? nowStep.next6?.symbol ?? null;
    const isDay = isDayAt(nowStep.time, symbol);
    const windKmh = (nowStep.windMs ?? 0) * 3.6;
    current = {
      time: new Date(nowStep.time).toISOString(),
      temperature: t(nowStep.temp),
      feelsLike: t(feelsLikeC(nowStep.temp, windKmh, nowStep.humidity ?? 0)),
      ...describeMetSymbol(symbol, isDay),
      windSpeed: wind(nowStep.windMs ?? 0),
      humidity: Math.round(Math.min(100, Math.max(0, nowStep.humidity ?? 0))),
      isDay,
    };
  }

  if (!days.length && !hours.length) throw new Error('Forecast response held no usable data');
  return { fetchedAt, units, current, hours, days };
}

/* ───────────────────────────── Today so far ───────────────────────────── */

/**
 * MET's series starts at about the present hour, so on its own a new answer knows nothing of today's earlier
 * temperatures, and late at night has too little left to make a day at all. Today's earlier hours are carried over
 * from the forecast held before, and today's high and low cover them. Rain stays what is still to come.
 */
export function carryToday(next: StoredWeather, previous: StoredWeather | null, tz: string): StoredWeather {
  if (!previous) return next;
  const today = localDate(tz, new Date(next.fetchedAt));
  const isToday = (h: WeatherHour) => localDate(tz, new Date(h.time)) === today;
  const from = next.hours[0]?.time ?? next.fetchedAt;
  const hours = [...previous.hours.filter((h) => h.time < from && isToday(h)), ...next.hours];
  const base = next.days.find((d) => d.date === today) ?? previous.days.find((d) => d.date === today);
  if (!base) return { ...next, hours };
  const temps = hours.filter(isToday).map((h) => h.temperature);
  const widened = { ...base, tempMax: Math.max(base.tempMax, ...temps), tempMin: Math.min(base.tempMin, ...temps) };
  const day = { ...widened, outdoorScore: outdoorScore(widened, next.units) };
  return { ...next, hours, days: [day, ...next.days.filter((d) => d.date > today)] };
}
