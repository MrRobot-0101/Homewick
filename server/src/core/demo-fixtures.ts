/**
 * Fixed, fictional answers for the read-only feeds the demo's pages show, served in-process by
 * the demo network guard (`demo.ts`) instead of contacting the real service. Nothing here leaves
 * the machine. Dates follow "today", so the demo always looks current.
 *
 *  - api.met.no Locationforecast       the same made-up forecast, in MET Norway's shape (the default provider)
 *  - api.open-meteo.com/v1/forecast    a made-up ten-day forecast (mild, bright spells, one wet day)
 *  - www.gov.uk/bank-holidays.json     England and Wales bank holidays, worked out by rule
 *  - geocoding-api.open-meteo.com and api.postcodes.io (postcodes, outcodes, places)   a few made-up places round Larkmoor (`demo-places.ts`)
 *
 * Anything else outside is refused.
 */
import { simulatedPlaceSearch, simulatedPlacesLookup, simulatedPostcodeLookup } from './demo-places.js';
import { addDays, localDate, zonedToUtc } from './util.js';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'x-homewick-simulated': 'demo' } });

/** A local answer for `url`, or null when the demo has none (the guard then refuses it). */
export function demoFixture(url: URL): Response | null {
  if (url.hostname === 'api.open-meteo.com' && url.pathname === '/v1/forecast') return json(simulatedForecast(url));
  if ((url.hostname === 'customer-api.open-meteo.com') && url.pathname === '/v1/forecast') return json(simulatedForecast(url));
  if (url.hostname === 'api.met.no' && url.pathname.startsWith('/weatherapi/locationforecast/2.0/')) return json(simulatedMetForecast(url));
  if (url.hostname === 'www.gov.uk' && url.pathname === '/bank-holidays.json') return json(simulatedBankHolidays());
  if (url.hostname === 'geocoding-api.open-meteo.com' && url.pathname === '/v1/search') return json(simulatedPlaceSearch(url));
  if (url.hostname === 'api.postcodes.io' && url.pathname === '/places') return json(simulatedPlacesLookup(url));
  if (url.hostname === 'api.postcodes.io' && /^\/(postcodes|outcodes)\/[^/]+$/.test(url.pathname)) {
    // An unknown postcode is a 404, as from the real service: the geocoder then tries the place names.
    const found = simulatedPostcodeLookup(url);
    return found ? json(found) : json({ status: 404, error: 'Postcode not found' }, 404);
  }
  return null;
}

/* ───────────────────────────────── Weather ───────────────────────────────── */

/** Typical daytime highs by month (°C), so the made-up weather suits the season. */
const SEASON_MAX = [7, 8, 11, 14, 17, 20, 22, 22, 19, 15, 10, 8];
/** Ten days of pattern: WMO code, offset from the seasonal high, rain chance, rain mm, wind km/h. */
const PATTERN: [number, number, number, number, number][] = [
  [2, 0, 15, 0, 14],
  [1, 1, 5, 0, 10],
  [80, -1, 60, 3.2, 22],
  [3, -1, 30, 0.4, 18],
  [1, 2, 5, 0, 9],
  [0, 3, 0, 0, 8],
  [2, 1, 20, 0.2, 12],
  [61, -2, 70, 5.1, 26],
  [3, 0, 35, 0.6, 16],
  [2, 1, 10, 0, 11],
];

const fahrenheit = (c: number): number => Math.round((c * 9) / 5 + 32);

export function simulatedForecast(url: URL, now = new Date()): unknown {
  const tz = url.searchParams.get('timezone') || 'Europe/London';
  const imperial = url.searchParams.get('temperature_unit') === 'fahrenheit';
  const t = (c: number): number => (imperial ? fahrenheit(c) : Math.round(c * 10) / 10);
  const w = (kmh: number): number => (imperial ? Math.round(kmh * 0.621) : kmh);
  const today = localDate(tz, now);
  const month = Number(today.slice(5, 7)) - 1;
  const base = SEASON_MAX[month];
  const sunrise = month >= 3 && month <= 8 ? '05:40' : '07:50';
  const sunset = month >= 3 && month <= 8 ? '20:45' : '16:10';

  const daily = { time: [] as string[], weather_code: [] as number[], temperature_2m_max: [] as number[], temperature_2m_min: [] as number[], precipitation_probability_max: [] as number[], precipitation_sum: [] as number[], wind_speed_10m_max: [] as number[], sunrise: [] as string[], sunset: [] as string[], uv_index_max: [] as number[] };
  const hourly = { time: [] as string[], temperature_2m: [] as number[], precipitation_probability: [] as number[], weather_code: [] as number[], is_day: [] as number[] };
  for (let d = 0; d < 10; d++) {
    const date = addDays(today, d);
    const [code, off, rain, mm, wind] = PATTERN[d];
    const max = base + off;
    const min = max - 6;
    daily.time.push(date);
    daily.weather_code.push(code);
    daily.temperature_2m_max.push(t(max));
    daily.temperature_2m_min.push(t(min));
    daily.precipitation_probability_max.push(rain);
    daily.precipitation_sum.push(mm);
    daily.wind_speed_10m_max.push(w(wind));
    daily.sunrise.push(`${date}T${sunrise}`);
    daily.sunset.push(`${date}T${sunset}`);
    daily.uv_index_max.push(month >= 4 && month <= 7 ? 5 : 1);
    for (let h = 0; h < 24; h++) {
      const hh = String(h).padStart(2, '0');
      const isDay = `${hh}:00` >= sunrise && `${hh}:00` < sunset;
      // Coolest just before dawn, warmest mid-afternoon.
      const curve = (1 - Math.cos(((h - 5 + 24) % 24) / 24 * Math.PI * 2)) / 2;
      hourly.time.push(`${date}T${hh}:00`);
      hourly.temperature_2m.push(t(min + (max - min) * curve));
      hourly.precipitation_probability.push(Math.max(0, rain - (isDay ? 0 : 10)));
      hourly.weather_code.push(code);
      hourly.is_day.push(isDay ? 1 : 0);
    }
  }
  const hourNow = Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(now));
  const i = hourNow;
  const currentTime = `${today}T${String(hourNow).padStart(2, '0')}:00`;
  return {
    latitude: Number(url.searchParams.get('latitude') ?? 0),
    longitude: Number(url.searchParams.get('longitude') ?? 0),
    timezone: tz,
    simulated: true,
    current: {
      time: currentTime,
      temperature_2m: hourly.temperature_2m[i],
      apparent_temperature: Math.round((hourly.temperature_2m[i] - (imperial ? 3 : 2)) * 10) / 10,
      relative_humidity_2m: 72,
      weather_code: PATTERN[0][0],
      wind_speed_10m: w(12),
      is_day: hourly.is_day[i],
    },
    hourly,
    daily,
  };
}

/** WMO code (as in PATTERN) → MET Norway symbol. */
const MET_SYMBOL: Record<number, string> = { 0: 'clearsky', 1: 'fair', 2: 'partlycloudy', 3: 'cloudy', 61: 'rain', 80: 'lightrainshowers' };

/** The same made-up forecast in MET Norway's Locationforecast shape (UTC timeseries, °C, m/s). */
export function simulatedMetForecast(url: URL, now = new Date()): unknown {
  const tz = 'Europe/London';
  const lat = Number(url.searchParams.get('lat') ?? 0);
  const lon = Number(url.searchParams.get('lon') ?? 0);
  const om = simulatedForecast(new URL(`https://api.open-meteo.com/v1/forecast?timezone=${tz}&latitude=${lat}&longitude=${lon}`), now) as {
    hourly: { time: string[]; temperature_2m: number[]; precipitation_probability: number[]; weather_code: number[]; is_day: number[] };
    daily: { time: string[]; precipitation_sum: number[]; wind_speed_10m_max: number[]; uv_index_max: number[] };
  };
  const timeseries = om.hourly.time.map((local, i) => {
    const dayIndex = Math.floor(i / 24);
    const symbol = `${MET_SYMBOL[om.hourly.weather_code[i]] ?? 'cloudy'}_${om.hourly.is_day[i] ? 'day' : 'night'}`;
    const wet = om.hourly.precipitation_probability[i] >= 40;
    return {
      time: zonedToUtc(tz, local.slice(0, 10), local.slice(11, 16)).toISOString().replace('.000Z', 'Z'),
      data: {
        instant: { details: { air_temperature: om.hourly.temperature_2m[i], relative_humidity: 72, wind_speed: Math.round((om.daily.wind_speed_10m_max[dayIndex] / 3.6) * 10) / 10, ultraviolet_index_clear_sky: om.daily.uv_index_max[dayIndex] } },
        next_1_hours: { summary: { symbol_code: symbol }, details: { precipitation_amount: wet ? Math.round((om.daily.precipitation_sum[dayIndex] / 24) * 10) / 10 : 0, probability_of_precipitation: om.hourly.precipitation_probability[i] } },
      },
    };
  });
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties: { meta: { updated_at: now.toISOString(), simulated: true }, timeseries } };
}

/* ─────────────────────────────── Bank holidays ─────────────────────────────── */

/** Easter Sunday (Anonymous Gregorian algorithm). */
function easter(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const dow = (date: string): number => new Date(`${date}T12:00:00Z`).getUTCDay();
/** First (n = 1) or last (n = -1) Monday of a month. */
function monday(year: number, month: number, n: 1 | -1): string {
  const mm = String(month).padStart(2, '0');
  if (n === 1) {
    let d = `${year}-${mm}-01`;
    while (dow(d) !== 1) d = addDays(d, 1);
    return d;
  }
  let d = addDays(`${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`, -1);
  while (dow(d) !== 1) d = addDays(d, -1);
  return d;
}

function englandAndWales(year: number): { title: string; date: string }[] {
  const out: { title: string; date: string }[] = [];
  let newYear = `${year}-01-01`;
  while (dow(newYear) === 0 || dow(newYear) === 6) newYear = addDays(newYear, 1);
  out.push({ title: 'New Year’s Day', date: newYear });
  const e = easter(year);
  out.push({ title: 'Good Friday', date: addDays(e, -2) }, { title: 'Easter Monday', date: addDays(e, 1) });
  out.push({ title: 'Early May bank holiday', date: monday(year, 5, 1) });
  out.push({ title: 'Spring bank holiday', date: monday(year, 5, -1) });
  out.push({ title: 'Summer bank holiday', date: monday(year, 8, -1) });
  // Christmas and Boxing Day, moved to the next weekdays when they fall at a weekend.
  const xmas = `${year}-12-25`;
  const boxing = `${year}-12-26`;
  const wd = dow(xmas);
  const xmasObserved = wd === 6 ? `${year}-12-27` : wd === 0 ? `${year}-12-27` : xmas;
  const boxingObserved = wd === 5 ? `${year}-12-28` : wd === 6 ? `${year}-12-28` : wd === 0 ? `${year}-12-26` : boxing;
  out.push({ title: 'Christmas Day', date: xmasObserved }, { title: 'Boxing Day', date: boxingObserved });
  return out;
}

export function simulatedBankHolidays(now = new Date()): unknown {
  const year = Number(localDate('Europe/London', now).slice(0, 4));
  const events = [year - 1, year, year + 1].flatMap(englandAndWales).map((e) => ({ ...e, notes: '', bunting: true }));
  return {
    'england-and-wales': { division: 'england-and-wales', events },
    scotland: { division: 'scotland', events },
    'northern-ireland': { division: 'northern-ireland', events },
  };
}

