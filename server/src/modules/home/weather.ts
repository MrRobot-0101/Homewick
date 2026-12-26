import type { FastifyInstance } from 'fastify';
import type {
  HouseholdSettings,
  IsoDateTime,
  WeatherCondition,
  WeatherDay,
  WeatherForecast,
  WeatherHour,
  WeatherNow,
} from '@homewick/shared';
import { dataFetch } from '../../core/data-proxy.js';
import type { Migration } from '../../core/types.js';
import { localDate, nowIso, zonedToUtc } from '../../core/util.js';
import { providerDefinition } from '../../core/providers/registry.js';
import { failureReason, fetchJson, isRealDate, isRecord, ProviderError, readJson, reportHealth, safeTimezone, warn } from './common.js';
import { buildMetUrl, carryToday, parseMetNorway } from './metno.js';

export const weatherMigrations: Migration[] = [
  {
    id: 'home-001-weather-cache',
    sql: `CREATE TABLE home_weather_cache (
      cache_key TEXT PRIMARY KEY,
      fetched_at TEXT NOT NULL,
      payload TEXT NOT NULL
    );`,
  },
];

/** Open-Meteo's free endpoint: non-commercial use only. Kept for the demo's simulated forecast; never called live. */
export const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
/** Open-Meteo's commercial endpoint (an API key from a paid subscription; core/providers 'open-meteo-forecast'). */
export const COMMERCIAL_FORECAST_URL = 'https://customer-api.open-meteo.com/v1/forecast';
/** After HTTP 429 (throttled), leave the provider alone this long. */
export const WEATHER_THROTTLED_MS = 15 * 60_000;
/** How long a fetched forecast is served without asking the provider again. */
export const WEATHER_TTL_MS = 30 * 60_000;
/** The longest a provider's `Expires` is taken at its word, counted from when the forecast was fetched. */
export const WEATHER_MAX_HOLD_MS = 6 * 3_600_000;
/** After a failed fetch, wait this long before trying again (stale data is served meanwhile). */
export const WEATHER_RETRY_MS = 2 * 60_000;
/**
 * A forecast this old has missed several refreshes (one every WEATHER_TTL_MS): it is still shown, but marked `stale`
 * with its fetch time, and without the "now" conditions, which were only true when it was fetched.
 */
export const WEATHER_STALE_MS = 3 * 3_600_000;
/** Past this, a forecast that couldn't be updated is not shown at all (only that it couldn't be updated). */
export const WEATHER_MAX_AGE_MS = 24 * 3_600_000;
const FORECAST_DAYS = 10;
const HOUR_MS = 3_600_000;

type Units = HouseholdSettings['units'];

/* ───────────────────────────── WMO weather codes ───────────────────────────── */

interface CodeInfo {
  condition: WeatherCondition;
  summary: string;
  /** Wording after dark, where "sunny" would be wrong. */
  night?: string;
}

/** WMO 4677 interpretation codes as used by Open-Meteo. */
const WMO: Record<number, CodeInfo> = {
  0: { condition: 'clear', summary: 'Sunny', night: 'Clear' },
  1: { condition: 'clear', summary: 'Mostly sunny', night: 'Mostly clear' },
  2: { condition: 'partly-cloudy', summary: 'Partly cloudy' },
  3: { condition: 'cloudy', summary: 'Overcast' },
  45: { condition: 'fog', summary: 'Fog' },
  48: { condition: 'fog', summary: 'Freezing fog' },
  51: { condition: 'drizzle', summary: 'Light drizzle' },
  53: { condition: 'drizzle', summary: 'Drizzle' },
  55: { condition: 'drizzle', summary: 'Heavy drizzle' },
  56: { condition: 'sleet', summary: 'Light freezing drizzle' },
  57: { condition: 'sleet', summary: 'Freezing drizzle' },
  61: { condition: 'rain', summary: 'Light rain' },
  63: { condition: 'rain', summary: 'Rain' },
  65: { condition: 'heavy-rain', summary: 'Heavy rain' },
  66: { condition: 'sleet', summary: 'Light freezing rain' },
  67: { condition: 'sleet', summary: 'Freezing rain' },
  71: { condition: 'snow', summary: 'Light snow' },
  73: { condition: 'snow', summary: 'Snow' },
  75: { condition: 'snow', summary: 'Heavy snow' },
  77: { condition: 'snow', summary: 'Snow grains' },
  80: { condition: 'rain', summary: 'Light showers' },
  81: { condition: 'rain', summary: 'Showers' },
  82: { condition: 'heavy-rain', summary: 'Heavy showers' },
  85: { condition: 'snow', summary: 'Light snow showers' },
  86: { condition: 'snow', summary: 'Heavy snow showers' },
  95: { condition: 'thunder', summary: 'Thunderstorm' },
  96: { condition: 'thunder', summary: 'Thunderstorm with hail' },
  99: { condition: 'thunder', summary: 'Thunderstorm with heavy hail' },
};

/** Map a WMO weather code to our condition + a short human label. Unknown codes read as cloudy. */
export function describeWeatherCode(code: unknown, isDay = true): { condition: WeatherCondition; summary: string } {
  const info = typeof code === 'number' ? WMO[code] : undefined;
  if (!info) return { condition: 'cloudy', summary: 'Cloudy' };
  return { condition: info.condition, summary: !isDay && info.night ? info.night : info.summary };
}

/* ─────────────────────────────── Outdoor score ─────────────────────────────── */

const CONDITION_PENALTY: Record<WeatherCondition, number> = {
  clear: 0,
  'partly-cloudy': 0,
  cloudy: 5,
  fog: 15,
  drizzle: 15,
  rain: 25,
  'heavy-rain': 40,
  snow: 30,
  sleet: 35,
  thunder: 45,
};

/**
 * 0–100: how good a day is for being outdoors. Starts at 100 and loses points
 * for the chance and amount of rain, an uncomfortable temperature (ideal is a
 * 16–24 °C high), wind above a stiff breeze, and the kind of weather itself.
 */
export function outdoorScore(
  day: { condition: WeatherCondition; tempMax: number; precipitationChance: number; precipitationMm: number; windSpeedMax: number },
  units: Units,
): number {
  const tempC = units === 'imperial' ? ((day.tempMax - 32) * 5) / 9 : day.tempMax;
  const windKmh = units === 'imperial' ? day.windSpeedMax * 1.609344 : day.windSpeedMax;

  let score = 100;
  score -= 0.35 * clamp(day.precipitationChance, 0, 100);
  score -= Math.min(25, Math.max(0, day.precipitationMm) * 2.5);
  if (tempC < 16) score -= Math.min(35, (16 - tempC) * 2.5);
  else if (tempC > 24) score -= Math.min(30, (tempC - 24) * 3);
  if (windKmh > 20) score -= Math.min(25, (windKmh - 20) * 0.8);
  score -= CONDITION_PENALTY[day.condition];
  return Math.round(clamp(score, 0, 100));
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/* ─────────────────────────── Open-Meteo → our shapes ────────────────────────── */

/** Everything parsed from one provider response; sliced to "next 24 h / from today" at serve time. */
export interface StoredWeather {
  fetchedAt: IsoDateTime;
  units: Units;
  current: WeatherNow | null;
  /** Every forecast hour returned (≈ 10 days), ascending. */
  hours: WeatherHour[];
  days: WeatherDay[];
  /** Which provider answered (attribution is shown with the forecast). Absent in rows written before 0.8.2. */
  provider?: WeatherProviderId;
  /** The provider's `Expires`: not asked again before this (MET Norway's terms). */
  expiresAt?: IsoDateTime | null;
  /** The provider's `Last-Modified`, sent back as `If-Modified-Since`. */
  lastModified?: string | null;
}

export type WeatherProviderId = 'met-norway' | 'open-meteo-forecast';

export function buildForecastUrl(latitude: number, longitude: number, timezone: string, units: Units, base = FORECAST_URL, apiKey?: string): string {
  const params = new URLSearchParams({
    // Two decimal places: about 1 km. Enough for a forecast; the home's exact location never leaves the household.
    latitude: latitude.toFixed(2),
    longitude: longitude.toFixed(2),
    timezone,
    current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
    hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
    daily:
      'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset,uv_index_max',
    forecast_days: String(FORECAST_DAYS),
  });
  if (units === 'imperial') {
    params.set('temperature_unit', 'fahrenheit');
    params.set('wind_speed_unit', 'mph');
  }
  if (apiKey) params.set('apikey', apiKey);
  return `${base}?${params.toString()}`;
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const percent = (v: unknown): number => Math.round(clamp(num(v) ?? 0, 0, 100));
const flag = (v: unknown, fallback: boolean): boolean => (v === 1 || v === true ? true : v === 0 || v === false ? false : fallback);

/**
 * Open-Meteo returns wall-clock times with no offset ("2026-12-06T14:00") when
 * a timezone is requested. It applies ONE offset to the whole response and
 * reports it as `utc_offset_seconds`, so when that is present we undo exactly
 * that; otherwise we resolve the wall-clock time in the household timezone.
 */
function localTimeConverter(tz: string, utcOffsetSeconds: unknown): (local: unknown) => IsoDateTime | null {
  const fixedMs = num(utcOffsetSeconds) === null ? null : (utcOffsetSeconds as number) * 1000;
  return (local) => {
    if (typeof local !== 'string') return null;
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local);
    if (!m) return null;
    const date = `${m[1]}-${m[2]}-${m[3]}`;
    if (!isRealDate(date) || Number(m[4]) > 23 || Number(m[5]) > 59) return null;
    if (fixedMs !== null) {
      return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - fixedMs).toISOString();
    }
    return zonedToUtc(tz, date, `${m[4]}:${m[5]}`).toISOString();
  };
}

/** Turn a raw Open-Meteo forecast response into our stored shape. Throws when it is not a usable forecast. */
export function parseOpenMeteo(raw: unknown, tz: string, units: Units, fetchedAt: IsoDateTime = nowIso()): StoredWeather {
  if (!isRecord(raw)) throw new Error('Unexpected forecast response');
  if (raw.error) throw new Error(`Forecast provider error: ${String(raw.reason ?? 'unknown')}`);
  const toUtc = localTimeConverter(tz, raw.utc_offset_seconds);

  const hourly = isRecord(raw.hourly) ? raw.hourly : {};
  const hTemp = list(hourly.temperature_2m);
  const hRain = list(hourly.precipitation_probability);
  const hCode = list(hourly.weather_code);
  const hDay = list(hourly.is_day);
  const hours: WeatherHour[] = [];
  list(hourly.time).forEach((t, i) => {
    const time = toUtc(t);
    const temperature = num(hTemp[i]);
    if (!time || temperature === null) return;
    const isDay = flag(hDay[i], true);
    hours.push({
      time,
      temperature,
      condition: describeWeatherCode(hCode[i], isDay).condition,
      precipitationChance: percent(hRain[i]),
      isDay,
    });
  });
  hours.sort((a, b) => a.time.localeCompare(b.time));

  const daily = isRecord(raw.daily) ? raw.daily : {};
  const dCode = list(daily.weather_code);
  const dMax = list(daily.temperature_2m_max);
  const dMin = list(daily.temperature_2m_min);
  const dChance = list(daily.precipitation_probability_max);
  const dSum = list(daily.precipitation_sum);
  const dWind = list(daily.wind_speed_10m_max);
  const dRise = list(daily.sunrise);
  const dSet = list(daily.sunset);
  const dUv = list(daily.uv_index_max);
  const days: WeatherDay[] = [];
  list(daily.time).forEach((d, i) => {
    const tempMax = num(dMax[i]);
    const tempMin = num(dMin[i]);
    if (!isRealDate(d) || tempMax === null || tempMin === null) return;
    const { condition, summary } = describeWeatherCode(dCode[i], true);
    const partial = {
      condition,
      tempMax,
      precipitationChance: percent(dChance[i]),
      precipitationMm: Math.max(0, num(dSum[i]) ?? 0),
      windSpeedMax: Math.max(0, num(dWind[i]) ?? 0),
    };
    days.push({
      date: d,
      summary,
      tempMin,
      ...partial,
      // Polar day/night has no sunrise or sunset; fall back to a nominal 06:00–18:00 so the shape stays valid.
      sunrise: toUtc(dRise[i]) ?? zonedToUtc(tz, d, '06:00').toISOString(),
      sunset: toUtc(dSet[i]) ?? zonedToUtc(tz, d, '18:00').toISOString(),
      uvIndexMax: Math.max(0, num(dUv[i]) ?? 0),
      outdoorScore: outdoorScore(partial, units),
    });
  });
  days.sort((a, b) => a.date.localeCompare(b.date));

  if (days.length === 0 && hours.length === 0) throw new Error('Forecast response held no usable data');

  let current: WeatherNow | null = null;
  if (isRecord(raw.current)) {
    const c = raw.current;
    const temperature = num(c.temperature_2m);
    if (temperature !== null) {
      const isDay = flag(c.is_day, true);
      current = {
        time: toUtc(c.time) ?? fetchedAt,
        temperature,
        feelsLike: num(c.apparent_temperature) ?? temperature,
        ...describeWeatherCode(c.weather_code, isDay),
        windSpeed: Math.max(0, num(c.wind_speed_10m) ?? 0),
        humidity: percent(c.relative_humidity_2m),
        isDay,
      };
    }
  }

  return { fetchedAt, units, current, hours, days };
}

/* ───────────────────────────────── Service ─────────────────────────────────── */

interface Location {
  latitude: number;
  longitude: number;
  timezone: string;
  units: Units;
  key: string;
  provider: WeatherProviderId;
}

/**
 * The forecast provider this server may use (core/providers): Open-Meteo where the operator has its commercial
 * subscription, otherwise MET Norway. Null when neither is active (then no forecast request is made at all).
 */
function weatherProvider(app: FastifyInstance): WeatherProviderId | null {
  if (app.providers.permits('open-meteo-forecast')) return 'open-meteo-forecast';
  if (app.providers.permits('met-norway')) return 'met-norway';
  return null;
}

function attributionOf(provider: WeatherProviderId | undefined): WeatherForecast['attribution'] {
  if (!provider) return null;
  const a = providerDefinition(provider).attribution;
  return a ? { text: a.text, url: a.url, ...(a.licence ? { licence: a.licence } : {}) } : null;
}

function locationOf(s: HouseholdSettings, provider: WeatherProviderId): Location | null {
  const { latitude, longitude } = s;
  if (typeof latitude !== 'number' || typeof longitude !== 'number') return null;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
  const timezone = safeTimezone(s.timezone);
  const units: Units = s.units === 'imperial' ? 'imperial' : 'metric';
  // v2 keys name the provider, so a forecast from a provider that is no longer used is never served.
  return { latitude, longitude, timezone, units, provider, key: `v2|${provider}|${latitude.toFixed(3)},${longitude.toFixed(3)}|${units}|${timezone}` };
}

function isStoredWeather(v: unknown): v is StoredWeather {
  return isRecord(v) && typeof v.fetchedAt === 'string' && Array.isArray(v.hours) && Array.isArray(v.days);
}

export interface WeatherService {
  /** The forecast for the household location; never rejects. */
  forecast(): Promise<WeatherForecast>;
  /** Fetch from the provider unless the cache is younger than `maxAgeMs`. Resolves true when new data was stored. */
  refresh(maxAgeMs?: number): Promise<boolean>;
}

export function createWeatherService(app: FastifyInstance): WeatherService {
  const memory = new Map<string, StoredWeather>();
  const inflight = new Map<string, Promise<StoredWeather | null>>();
  const failedAt = new Map<string, number>();
  let throttledUntil = 0;

  const selectRow = app.db.prepare('SELECT payload FROM home_weather_cache WHERE cache_key = ?');
  const upsertRow = app.db.prepare(
    `INSERT INTO home_weather_cache (cache_key, fetched_at, payload) VALUES (?, ?, ?)
     ON CONFLICT(cache_key) DO UPDATE SET fetched_at = excluded.fetched_at, payload = excluded.payload`,
  );
  const pruneRows = app.db.prepare('DELETE FROM home_weather_cache WHERE fetched_at < ?');

  function cached(key: string): StoredWeather | null {
    const hit = memory.get(key);
    if (hit) return hit;
    try {
      const row = selectRow.get(key) as { payload: string } | undefined;
      const parsed: unknown = row ? JSON.parse(row.payload) : null;
      if (isStoredWeather(parsed)) {
        remember(key, parsed);
        return parsed;
      }
    } catch (err) {
      warn(app, 'weather: unreadable cache row ignored', err);
    }
    return null;
  }

  function remember(key: string, data: StoredWeather): void {
    memory.delete(key);
    memory.set(key, data);
    while (memory.size > 8) memory.delete(memory.keys().next().value as string);
  }

  function fetchFresh(loc: Location): Promise<StoredWeather | null> {
    // Throttled (HTTP 429): no request at all until the back-off is over; the last forecast is served meanwhile.
    if (Date.now() < throttledUntil) {
      failedAt.set(loc.key, Date.now());
      return Promise.resolve(null);
    }
    let pending = inflight.get(loc.key);
    if (!pending) {
      pending = (async () => {
        try {
          const data = loc.provider === 'met-norway' ? await fetchMet(loc) : await fetchOpenMeteo(loc);
          remember(loc.key, data);
          failedAt.delete(loc.key);
          reportHealth(app, 'weather', true, `Forecast updated (${providerDefinition(loc.provider).label})`);
          try {
            upsertRow.run(loc.key, data.fetchedAt, JSON.stringify(data));
            pruneRows.run(new Date(Date.now() - 14 * 24 * HOUR_MS).toISOString());
          } catch (err) {
            warn(app, 'weather: could not persist forecast', err);
          }
          return data;
        } catch (err) {
          failedAt.set(loc.key, Date.now());
          if (err instanceof ProviderError && err.status === 429) throttledUntil = Date.now() + WEATHER_THROTTLED_MS;
          warn(app, 'weather: forecast fetch failed', err);
          reportHealth(app, 'weather', false, `The forecast couldn't be fetched: ${failureReason(err)}. The last forecast is shown meanwhile.`);
          return null;
        } finally {
          inflight.delete(loc.key);
        }
      })();
      inflight.set(loc.key, pending);
    }
    return pending;
  }

  async function fetchOpenMeteo(loc: Location): Promise<StoredWeather> {
    const key = app.config.providers.openMeteoApiKey;
    const raw = await fetchJson(buildForecastUrl(loc.latitude, loc.longitude, loc.timezone, loc.units, COMMERCIAL_FORECAST_URL, key), 8_000, { userAgent: app.providers.userAgent() });
    return { ...parseOpenMeteo(raw, loc.timezone, loc.units), provider: 'open-meteo-forecast', expiresAt: null, lastModified: null };
  }

  /** MET Norway, as its terms ask: identified, conditional, and never before the last answer expires. */
  async function fetchMet(loc: Location): Promise<StoredWeather> {
    const url = buildMetUrl(loc.latitude, loc.longitude);
    const previous = cached(loc.key);
    const headers: Record<string, string> = { accept: 'application/json', 'user-agent': app.providers.userAgent() };
    if (previous?.lastModified) headers['if-modified-since'] = previous.lastModified;
    const res = await dataFetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    const fetchedAt = nowIso();
    const expiresHeader = res.headers.get('expires');
    const expires = expiresHeader && Number.isFinite(Date.parse(expiresHeader)) ? new Date(Date.parse(expiresHeader)).toISOString() : null;
    const lastModified = res.headers.get('last-modified');
    if (res.status === 304 && previous) {
      await res.body?.cancel().catch(() => undefined);
      return { ...previous, fetchedAt, expiresAt: expires ?? previous.expiresAt ?? null, lastModified: lastModified ?? previous.lastModified ?? null };
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new ProviderError(res.status, url);
    }
    // 203: the product is deprecated (MET's way of warning). Still a forecast; the operator should hear of it.
    if (res.status === 203) app.log.warn('weather: MET Norway says this forecast product is deprecated; check its documentation');
    const raw = await readJson(res);
    const parsed = parseMetNorway(raw, { latitude: loc.latitude, longitude: loc.longitude }, loc.timezone, loc.units, fetchedAt);
    const data = carryToday(parsed, previous, loc.timezone);
    return { ...data, provider: 'met-norway', expiresAt: expires, lastModified };
  }

  /** Until when the provider said this answer holds, within reason. 0 when it did not say. */
  const heldUntil = (data: StoredWeather): number => (data.expiresAt ? Math.min(Date.parse(data.expiresAt), Date.parse(data.fetchedAt) + WEATHER_MAX_HOLD_MS) : 0);

  const fresh = (data: StoredWeather, now: number): boolean => {
    if (now < heldUntil(data)) return true;
    return now - Date.parse(data.fetchedAt) < WEATHER_TTL_MS;
  };

  function unavailable(s: HouseholdSettings): WeatherForecast {
    return {
      available: false,
      locationName: s.locationName ?? '',
      units: s.units === 'imperial' ? 'imperial' : 'metric',
      fetchedAt: null,
      current: null,
      hourly: [],
      daily: [],
      attribution: null,
    };
  }

  function shape(data: StoredWeather, s: HouseholdSettings, loc: Location, now: number): WeatherForecast {
    const age = now - Date.parse(data.fetchedAt);
    // Not stale while the provider said its answer holds (MET Norway's Expires), nor when the time can't be read.
    const stale = Number.isFinite(age) && age > WEATHER_STALE_MS && !(now < heldUntil(data));
    // Too old to present as this week's weather: say only when it is from, so the page can say it couldn't update.
    if (stale && age > WEATHER_MAX_AGE_MS) return { ...unavailable(s), fetchedAt: data.fetchedAt, stale: true };
    const today = localDate(loc.timezone, new Date(now));
    // The hour in progress counts as the first of the "next 24".
    const hourly = data.hours.filter((h) => Date.parse(h.time) > now - HOUR_MS).slice(0, 24);
    const daily = data.days.filter((d) => d.date >= today).slice(0, FORECAST_DAYS);
    if (hourly.length === 0 && daily.length === 0) return { ...unavailable(s), ...(stale ? { fetchedAt: data.fetchedAt, stale: true } : {}) }; // cache too old to say anything about today
    return {
      available: true,
      ...(stale ? { stale: true } : {}),
      locationName: s.locationName ?? '',
      units: loc.units,
      fetchedAt: data.fetchedAt,
      // "Now" was measured when the forecast was fetched: hours later it isn't now any more.
      current: stale ? null : data.current,
      hourly,
      daily,
      attribution: attributionOf(data.provider ?? loc.provider),
    };
  }

  return {
    async forecast() {
      const s = app.settings.get();
      try {
        const provider = weatherProvider(app);
        if (!provider) {
          reportHealth(app, 'weather', false, 'No forecast provider is licensed for this server (Settings → Integrations → Data providers).');
          return unavailable(s);
        }
        const loc = locationOf(s, provider);
        if (!loc) return unavailable(s);
        const now = Date.now();
        let data = cached(loc.key);
        const recentlyFailed = now - (failedAt.get(loc.key) ?? -Infinity) < WEATHER_RETRY_MS;
        if (!(data && fresh(data, now)) && !recentlyFailed) data = (await fetchFresh(loc)) ?? data;
        return data ? shape(data, s, loc, Date.now()) : unavailable(s);
      } catch (err) {
        warn(app, 'weather: forecast failed', err);
        return unavailable(s);
      }
    },
    async refresh(maxAgeMs = 0) {
      const provider = weatherProvider(app);
      if (!provider) return false;
      const loc = locationOf(app.settings.get(), provider);
      if (!loc) return false;
      const data = cached(loc.key);
      if (data && maxAgeMs > 0 && Date.now() - Date.parse(data.fetchedAt) < maxAgeMs) return false;
      // MET Norway's terms: not again before the last answer expires, whoever asks.
      if (data && Date.now() < heldUntil(data)) return false;
      return (await fetchFresh(loc)) !== null;
    },
  };
}

/** "BS1 4DJ, Bristol" → "Bristol"; a name that is only a postcode, or its first part, becomes ''. */
function withoutPostcode(name: string): string {
  return name
    .replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi, '')
    .replace(/^\s*[A-Z]{1,2}\d[A-Z\d]?\s*(?=,|$)/i, '')
    .replace(/^[\s,]+|[\s,]+$/g, '');
}

export function registerWeather(app: FastifyInstance): WeatherService {
  const service = createWeatherService(app);

  app.get('/api/weather', async (req): Promise<WeatherForecast> => {
    const forecast = await service.forecast();
    // A wall display may be seen by visitors: it gets the town, not the postcode the place was chosen by.
    return req.auth?.role === 'display' ? { ...forecast, locationName: withoutPostcode(forecast.locationName) } : forecast;
  });

  app.services.weather = { forecast: () => service.forecast() };

  app.scheduler.every(
    'home-weather-refresh',
    WEATHER_TTL_MS,
    async () => {
      // A restart shortly after a fetch should not hit the provider again.
      if (await service.refresh(10 * 60_000)) app.bus.publish('weather');
    },
    { runAtStart: true },
  );

  return service;
}
