import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Bin, BinCollection, BinOverride, GeocodeOutcome, GeocodeResult, Holiday, WeatherCondition, WeatherForecast } from '@homewick/shared';
import { buildApp } from '../../app.js';
import { cookieFrom, createTestApp, deviceOnly, TEST_PIN, type TestApp } from '../../test/helpers.js';
import { scrub } from './common.js';
import { addDays } from '../../core/util.js';
import { expandBinDates, normaliseBinRule } from './bins.js';
import { GEOCODE_RATE_LIMIT } from './geocode.js';
import { parseBankHolidays } from './holidays.js';
import { createWeatherService, describeWeatherCode, outdoorScore, parseOpenMeteo } from './weather.js';
import { describeMetSymbol, feelsLikeC, parseMetNorway, sunTimes } from './metno.js';
import { providerConfig } from '../../core/config.js';
import { setOutboundTransport, type OutboundInit } from '../../core/outbound.js';
import { councilState } from './council/index.js';

/* ───────────────────────────── fetch stubbing ───────────────────────────── */

type Handler = (url: URL) => Response | Promise<Response>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

/** Stub `fetch`, routing by hostname. A host with no handler behaves like a blocked network. */
function stubFetch(routes: Record<string, Handler>) {
  const mock = vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const handler = routes[url.hostname];
    if (!handler) throw new TypeError('fetch failed');
    return handler(url);
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

const urlsOf = (mock: ReturnType<typeof stubFetch>) => mock.mock.calls.map((c) => new URL(String(c[0])));
const offline: Handler = () => {
  throw new TypeError('fetch failed');
};

/* ─────────────────────────────── Fixtures ──────────────────────────────── */

const pad = (n: number) => String(n).padStart(2, '0');

/** Daily WMO codes used by the forecast fixture, day 0 first. */
const DAILY_CODES = [3, 61, 0, 2, 95, 71, 45, 82, 66, 53];

/**
 * A response shaped like Open-Meteo's /v1/forecast for the variables we ask
 * for: wall-clock times with no offset, 10 days, 240 hours.
 */
function openMeteoFixture(opts: {
  startDate: string;
  currentTime: string;
  utcOffsetSeconds?: number;
  timezone?: string;
  imperial?: boolean;
  /** Local clock times of sunrise/sunset, "HH:mm". */
  sun?: [string, string];
}) {
  const { startDate, currentTime, imperial = false } = opts;
  const [sunrise, sunset] = opts.sun ?? ['08:02', '16:03'];
  const dayHours = [Number(sunrise.slice(0, 2)) + 1, Number(sunset.slice(0, 2))];
  const temp = (c: number) => (imperial ? Math.round((c * 9) / 5 + 32) : c);
  const wind = (kmh: number) => (imperial ? Math.round(kmh / 1.609344) : kmh);

  const hourly = {
    time: [] as string[],
    temperature_2m: [] as number[],
    precipitation_probability: [] as (number | null)[],
    weather_code: [] as number[],
    is_day: [] as number[],
  };
  const daily = {
    time: [] as string[],
    weather_code: DAILY_CODES,
    temperature_2m_max: [] as number[],
    temperature_2m_min: [] as number[],
    precipitation_probability_max: [20, 85, 0, 10, 90, 70, 15, 100, 60, 45],
    precipitation_sum: [0.2, 6.4, 0, 0, 12.8, 3.1, 0, 24.5, 2.2, 0.9],
    wind_speed_10m_max: [14.2, 28.6, 9.1, 12.4, 46.8, 18.2, 6.3, 38.9, 22.0, 16.1].map(wind),
    sunrise: [] as string[],
    sunset: [] as string[],
    uv_index_max: [0.8, 0.4, 1.1, 0.9, 0.3, 0.5, 0.6, 0.2, 0.4, null],
  };
  for (let d = 0; d < 10; d++) {
    const date = addDays(startDate, d);
    daily.time.push(date);
    daily.temperature_2m_max.push(temp(9 + d));
    daily.temperature_2m_min.push(temp(3 + d));
    daily.sunrise.push(`${date}T${sunrise}`);
    daily.sunset.push(`${date}T${sunset}`);
    for (let h = 0; h < 24; h++) {
      hourly.time.push(`${date}T${pad(h)}:00`);
      hourly.temperature_2m.push(temp(d + h / 10));
      // Open-Meteo has no precipitation probability for the far end of the forecast.
      hourly.precipitation_probability.push(d >= 8 ? null : (h * 5) % 105);
      hourly.weather_code.push(h % 2 === 0 ? 3 : 61);
      hourly.is_day.push(h >= dayHours[0] && h <= dayHours[1] ? 1 : 0);
    }
  }

  return {
    latitude: 51.46,
    longitude: -2.5999997,
    generationtime_ms: 0.21,
    ...(opts.utcOffsetSeconds === undefined ? {} : { utc_offset_seconds: opts.utcOffsetSeconds }),
    timezone: opts.timezone ?? 'Europe/London',
    timezone_abbreviation: 'GMT',
    elevation: 11,
    current_units: {
      time: 'iso8601',
      interval: 'seconds',
      temperature_2m: imperial ? '°F' : '°C',
      apparent_temperature: imperial ? '°F' : '°C',
      relative_humidity_2m: '%',
      weather_code: 'wmo code',
      wind_speed_10m: imperial ? 'mp/h' : 'km/h',
      is_day: '',
    },
    current: {
      time: currentTime,
      interval: 900,
      temperature_2m: temp(8.4),
      apparent_temperature: temp(5.9),
      relative_humidity_2m: 81,
      weather_code: 61,
      wind_speed_10m: wind(17.3),
      is_day: 1,
    },
    hourly_units: { time: 'iso8601', temperature_2m: imperial ? '°F' : '°C', precipitation_probability: '%', weather_code: 'wmo code', is_day: '' },
    hourly,
    daily_units: { time: 'iso8601', weather_code: 'wmo code', sunrise: 'iso8601', sunset: 'iso8601', precipitation_sum: 'mm' },
    daily,
  };
}

const winterForecast = (extra: Partial<Parameters<typeof openMeteoFixture>[0]> = {}) =>
  openMeteoFixture({ startDate: '2026-12-06', currentTime: '2026-12-06T14:15', utcOffsetSeconds: 0, ...extra });

const placeSearchFixture = {
  results: [
    {
      id: 4959473,
      name: 'Bristol',
      latitude: 43.95757,
      longitude: -69.50977,
      elevation: 29,
      feature_code: 'PPL',
      country_code: 'US',
      admin1_id: 4971068,
      timezone: 'America/New_York',
      population: 2755,
      country_id: 6252001,
      country: 'United States',
      admin1: 'Maine',
      admin2: 'Lincoln',
    },
    {
      id: 2654675,
      name: 'Bristol',
      latitude: 51.45523,
      longitude: -2.59665,
      elevation: 11,
      feature_code: 'PPLA2',
      country_code: 'GB',
      admin1_id: 6269131,
      admin2_id: 3333134,
      timezone: 'Europe/London',
      population: 617280,
      country_id: 2635167,
      country: 'United Kingdom',
      admin1: 'England',
      admin2: 'Bristol',
    },
    {
      id: 1880252,
      name: 'Singapore',
      latitude: 1.28967,
      longitude: 103.85007,
      country_code: 'SG',
      timezone: 'Asia/Singapore',
      country: 'Singapore',
    },
  ],
  generationtime_ms: 0.61,
};

const postcodeFixture = {
  status: 200,
  result: {
    postcode: 'BS1 4DJ',
    quality: 1,
    eastings: 358530,
    northings: 172655,
    country: 'England',
    nhs_ha: 'South West',
    longitude: -2.597927,
    latitude: 51.451327,
    european_electoral_region: 'South West',
    primary_care_trust: 'Bristol',
    region: 'South West',
    lsoa: 'Bristol 032B',
    msoa: 'Bristol 032',
    incode: '4DJ',
    outcode: 'BS1',
    parliamentary_constituency: 'Bristol Central',
    admin_district: 'Bristol, City of',
    parish: 'Bristol, City of, unparished area',
    admin_county: null,
    admin_ward: 'Central',
    ced: null,
    codes: { admin_district: 'E06000023', admin_county: 'E99999999', admin_ward: 'E05010892', parish: 'E43000019' },
  },
};

/** SYNTHETIC rows in the shape of postcodes.io's /places answer (OS Open Names). Made-up places and values. */
const placeRow = (name: string, type: string, county: string, region: string, country: string, latitude: number, longitude: number, extra: Record<string, unknown> = {}) => ({
  name_1: name,
  local_type: type,
  county_unitary: county,
  district_borough: '',
  region,
  country,
  outcode: 'XX1',
  latitude,
  longitude,
  code: `osgb-${name}`,
  ...extra,
});
const placesFixture = (rows: unknown[] | null) => ({ status: 200, result: rows });

const outcodeFixture = {
  status: 200,
  result: {
    outcode: 'BS1',
    longitude: -2.5945,
    latitude: 51.4531,
    northings: 172855,
    eastings: 358780,
    admin_district: ['Bristol, City of'],
    parish: ['Bristol, City of, unparished area'],
    admin_county: [],
    admin_ward: ['Central', 'Hotwells and Harbourside'],
    country: ['England'],
  },
};

const bankHolidayFixture = () => ({
  'england-and-wales': {
    division: 'england-and-wales',
    events: [
      { title: 'Summer bank holiday', date: '2026-08-31', notes: '', bunting: true },
      { title: 'Christmas Day', date: '2026-12-25', notes: '', bunting: true },
      { title: 'Boxing Day', date: '2026-12-28', notes: 'Substitute day', bunting: true },
      { title: 'New Year’s Day', date: '2027-01-01', notes: '', bunting: true },
      { title: 'Good Friday', date: '2027-03-26', notes: '', bunting: false },
      { title: 'Easter Monday', date: '2027-03-29', notes: '', bunting: true },
    ],
  },
  scotland: {
    division: 'scotland',
    events: [
      { title: 'St Andrew’s Day', date: '2026-11-30', notes: '', bunting: true },
      { title: 'Christmas Day', date: '2026-12-25', notes: '', bunting: true },
      { title: 'Boxing Day', date: '2026-12-28', notes: 'Substitute day', bunting: true },
      { title: 'New Year’s Day', date: '2027-01-01', notes: '', bunting: true },
      { title: '2nd January', date: '2027-01-04', notes: 'Substitute day', bunting: true },
      { title: 'Good Friday', date: '2027-03-26', notes: '', bunting: false },
    ],
  },
  'northern-ireland': {
    division: 'northern-ireland',
    events: [
      { title: 'Christmas Day', date: '2026-12-25', notes: '', bunting: true },
      { title: 'Boxing Day', date: '2026-12-28', notes: 'Substitute day', bunting: true },
      { title: 'New Year’s Day', date: '2027-01-01', notes: '', bunting: true },
      { title: 'St Patrick’s Day', date: '2027-03-17', notes: '', bunting: true },
    ],
  },
});

/* ──────────────────────────────── Harness ──────────────────────────────── */

/** Sunday 6 December 2026, 14:20 in Bristol (GMT). */
const NOW = '2026-12-06T14:20:00.000Z';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let t: TestApp;

async function setUp(now = NOW, env: Record<string, string> = {}, cloud = false) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  t = await createTestApp(Object.keys(env).length || cloud ? { config: { providers: providerConfig(env, cloud) } } : {});
}

/** A server whose operator holds an Open-Meteo commercial subscription (recorded approval + key). */
const OPEN_METEO_LICENSED = { HOMEWICK_PROVIDER_APPROVALS: 'open-meteo-forecast=OM-TEST,open-meteo-geocoding=OM-TEST', HOMEWICK_OPEN_METEO_API_KEY: 'om-test-key' };

const advance = (ms: number) => vi.setSystemTime(new Date(Date.now() + ms));

async function as(cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body === undefined ? {} : { payload: body as object }) });
  return { status: res.statusCode, body: res.json() };
}

async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Hall')).cookie;
}

afterEach(async () => {
  await t?.close();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/* ──────────────────────────────── Weather ──────────────────────────────── */

describe('home: weather (Open-Meteo, where the operator holds the commercial subscription)', () => {
  beforeEach(() => setUp(NOW, OPEN_METEO_LICENSED));

  it('maps an Open-Meteo forecast to the contract', async () => {
    const fetchMock = stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast()) });
    const res = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(res.status).toBe(200);
    const w = res.body;

    expect(w).toMatchObject({ available: true, locationName: 'Bristol', units: 'metric', fetchedAt: NOW });
    expect(w.current).toEqual({
      time: '2026-12-06T14:15:00.000Z',
      temperature: 8.4,
      feelsLike: 5.9,
      condition: 'rain',
      summary: 'Light rain',
      windSpeed: 17.3,
      humidity: 81,
      isDay: true,
    });

    // Next 24 hours, starting with the hour in progress.
    expect(w.hourly).toHaveLength(24);
    expect(w.hourly[0]).toEqual({ time: '2026-12-06T14:00:00.000Z', temperature: 1.4, condition: 'cloudy', precipitationChance: 70, isDay: true });
    expect(w.hourly[1]).toMatchObject({ time: '2026-12-06T15:00:00.000Z', condition: 'rain', precipitationChance: 75 });
    expect(w.hourly[3]).toMatchObject({ time: '2026-12-06T17:00:00.000Z', isDay: false });
    expect(w.hourly[23].time).toBe('2026-12-07T13:00:00.000Z');

    // Today + 9 days.
    expect(w.daily).toHaveLength(10);
    expect(w.daily.map((d) => d.date)).toEqual(Array.from({ length: 10 }, (_, i) => addDays('2026-12-06', i)));
    expect(w.daily[0]).toMatchObject({
      date: '2026-12-06',
      condition: 'cloudy',
      summary: 'Overcast',
      tempMax: 9,
      tempMin: 3,
      precipitationChance: 20,
      precipitationMm: 0.2,
      windSpeedMax: 14.2,
      sunrise: '2026-12-06T08:02:00.000Z',
      sunset: '2026-12-06T16:03:00.000Z',
      uvIndexMax: 0.8,
    });
    expect(w.daily.map((d) => d.condition)).toEqual<WeatherCondition[]>([
      'cloudy',
      'rain',
      'clear',
      'partly-cloudy',
      'thunder',
      'snow',
      'fog',
      'heavy-rain',
      'sleet',
      'drizzle',
    ]);
    expect(w.daily[9].uvIndexMax).toBe(0); // provider sent null
    for (const d of w.daily) {
      expect(Number.isInteger(d.outdoorScore)).toBe(true);
      expect(d.outdoorScore).toBeGreaterThanOrEqual(0);
      expect(d.outdoorScore).toBeLessThanOrEqual(100);
    }
    // The clear, calm day beats the stormy and the soaking ones.
    expect(w.daily[2].outdoorScore).toBeGreaterThan(w.daily[4].outdoorScore + 30);
    expect(w.daily[2].outdoorScore).toBeGreaterThan(w.daily[7].outdoorScore + 30);

    const [url] = urlsOf(fetchMock);
    expect(url.origin + url.pathname).toBe('https://customer-api.open-meteo.com/v1/forecast');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: '51.45',
      longitude: '-2.59',
      timezone: 'Europe/London',
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
      hourly: 'temperature_2m,precipitation_probability,weather_code,is_day',
      daily:
        'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,sunrise,sunset,uv_index_max',
      forecast_days: '10',
      apikey: 'om-test-key',
    });
    expect(w.attribution).toMatchObject({ text: 'Weather data by Open-Meteo.com', url: expect.stringContaining('open-meteo.com') });
  });

  it('converts provider-local times to UTC across a DST offset', async () => {
    vi.setSystemTime(new Date('2026-07-01T10:20:00.000Z')); // 11:20 BST
    const summer = { startDate: '2026-07-01', currentTime: '2026-07-01T11:15', sun: ['04:55', '21:30'] as [string, string] };
    stubFetch({ 'customer-api.open-meteo.com': () => json(openMeteoFixture({ ...summer, utcOffsetSeconds: 3600 })) });

    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(w.current?.time).toBe('2026-07-01T10:15:00.000Z');
    expect(w.hourly[0].time).toBe('2026-07-01T10:00:00.000Z'); // 11:00 local
    expect(w.hourly[0].temperature).toBe(1.1);
    expect(w.hourly).toHaveLength(24);
    expect(w.daily[0]).toMatchObject({ date: '2026-07-01', sunrise: '2026-07-01T03:55:00.000Z', sunset: '2026-07-01T20:30:00.000Z' });

    // Without the provider's offset the household timezone resolves the same instants.
    const viaZone = parseOpenMeteo(openMeteoFixture(summer), 'Europe/London', 'metric');
    expect(viaZone.current?.time).toBe('2026-07-01T10:15:00.000Z');
    expect(viaZone.hours[11].time).toBe('2026-07-01T10:00:00.000Z');
    expect(viaZone.days[0].sunset).toBe('2026-07-01T20:30:00.000Z');

    // ...and a zone east of Greenwich goes the other way.
    const tokyo = parseOpenMeteo(openMeteoFixture({ ...summer, timezone: 'Asia/Tokyo' }), 'Asia/Tokyo', 'metric');
    expect(tokyo.hours[0].time).toBe('2026-06-30T15:00:00.000Z');
    expect(tokyo.days[0].date).toBe('2026-07-01');
  });

  it('asks for imperial units and scores them on the same scale', async () => {
    await t.api('PATCH', '/api/settings', { units: 'imperial' });
    const fetchMock = stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast({ imperial: true })) });

    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    const [url] = urlsOf(fetchMock);
    expect(url.searchParams.get('temperature_unit')).toBe('fahrenheit');
    expect(url.searchParams.get('wind_speed_unit')).toBe('mph');
    expect(url.searchParams.has('precipitation_unit')).toBe(false); // precipitationMm stays millimetres
    expect(w.units).toBe('imperial');
    expect(w.current?.temperature).toBe(47);
    expect(w.daily[0].tempMax).toBe(48);

    const metric = parseOpenMeteo(winterForecast(), 'Europe/London', 'metric');
    w.daily.forEach((d, i) => expect(Math.abs(d.outdoorScore - metric.days[i].outdoorScore)).toBeLessThanOrEqual(3));
  });

  it('maps every WMO code group and words clear skies for night', () => {
    const cases: [number, WeatherCondition, string][] = [
      [0, 'clear', 'Sunny'],
      [1, 'clear', 'Mostly sunny'],
      [2, 'partly-cloudy', 'Partly cloudy'],
      [3, 'cloudy', 'Overcast'],
      [45, 'fog', 'Fog'],
      [48, 'fog', 'Freezing fog'],
      [51, 'drizzle', 'Light drizzle'],
      [55, 'drizzle', 'Heavy drizzle'],
      [57, 'sleet', 'Freezing drizzle'],
      [61, 'rain', 'Light rain'],
      [63, 'rain', 'Rain'],
      [65, 'heavy-rain', 'Heavy rain'],
      [67, 'sleet', 'Freezing rain'],
      [71, 'snow', 'Light snow'],
      [75, 'snow', 'Heavy snow'],
      [77, 'snow', 'Snow grains'],
      [80, 'rain', 'Light showers'],
      [82, 'heavy-rain', 'Heavy showers'],
      [86, 'snow', 'Heavy snow showers'],
      [95, 'thunder', 'Thunderstorm'],
      [99, 'thunder', 'Thunderstorm with heavy hail'],
    ];
    for (const [code, condition, summary] of cases) expect(describeWeatherCode(code)).toEqual({ condition, summary });
    expect(describeWeatherCode(0, false)).toEqual({ condition: 'clear', summary: 'Clear' });
    expect(describeWeatherCode(1, false).summary).toBe('Mostly clear');
    expect(describeWeatherCode(63, false).summary).toBe('Rain');
    expect(describeWeatherCode(42)).toEqual({ condition: 'cloudy', summary: 'Cloudy' });
    expect(describeWeatherCode(null)).toEqual({ condition: 'cloudy', summary: 'Cloudy' });
  });

  it('scores days for the outdoors sensibly', () => {
    const day = { condition: 'clear' as WeatherCondition, tempMax: 20, precipitationChance: 0, precipitationMm: 0, windSpeedMax: 8 };
    expect(outdoorScore(day, 'metric')).toBe(100);
    expect(outdoorScore({ ...day, tempMax: 68, windSpeedMax: 5 }, 'imperial')).toBe(100);

    const crisp = outdoorScore({ ...day, tempMax: 5 }, 'metric');
    expect(crisp).toBeGreaterThan(55);
    expect(crisp).toBeLessThan(90);
    expect(outdoorScore({ ...day, tempMax: 34 }, 'metric')).toBeLessThan(80);

    const showery = outdoorScore({ ...day, condition: 'rain', precipitationChance: 60, precipitationMm: 3 }, 'metric');
    expect(showery).toBeLessThan(60);
    const washout = outdoorScore({ condition: 'heavy-rain', tempMax: 6, precipitationChance: 100, precipitationMm: 25, windSpeedMax: 55 }, 'metric');
    expect(washout).toBe(0);

    // More rain, more wind or a worse sky never improves the score.
    expect(outdoorScore({ ...day, precipitationChance: 50 }, 'metric')).toBeLessThan(100);
    expect(outdoorScore({ ...day, windSpeedMax: 45 }, 'metric')).toBeLessThan(outdoorScore({ ...day, windSpeedMax: 25 }, 'metric'));
    expect(outdoorScore({ ...day, condition: 'thunder' }, 'metric')).toBeLessThan(outdoorScore({ ...day, condition: 'cloudy' }, 'metric'));
  });

  it('caches for 30 minutes and serves the stale forecast when the provider fails', async () => {
    let handler: Handler = () => json(winterForecast());
    const fetchMock = stubFetch({ 'customer-api.open-meteo.com': (u) => handler(u) });

    const first = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    advance(29 * MINUTE);
    const second = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.fetchedAt).toBe(first.fetchedAt);

    // Past the TTL with the network down: same data, still a 200.
    advance(2 * MINUTE);
    handler = offline;
    const stale = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(stale.status).toBe(200);
    expect(stale.body).toMatchObject({ available: true, fetchedAt: NOW });
    expect(stale.body.daily).toHaveLength(10);

    // No hammering a provider that just failed.
    await t.api('GET', '/api/weather');
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // A 5xx and a garbage body are failures too.
    advance(3 * MINUTE);
    handler = () => json({ error: true, reason: 'Internal error' }, 500);
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.fetchedAt).toBe(NOW);
    advance(10 * MINUTE);
    handler = () => new Response('<html>Bad gateway</html>', { status: 200 });
    const garbage = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(garbage.status).toBe(200);
    expect(garbage.body.fetchedAt).toBe(NOW);
    expect(fetchMock).toHaveBeenCalledTimes(4);

    // The stale hourly window keeps moving with the clock (it is now 15:04).
    expect(garbage.body.hourly[0].time).toBe('2026-12-06T15:00:00.000Z');
    expect(garbage.body.hourly).toHaveLength(24);

    // Back online: fresh data.
    advance(3 * MINUTE);
    handler = () => json(winterForecast({ currentTime: '2026-12-06T15:00' }));
    const fresh = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(fresh.fetchedAt).toBe(new Date(Date.now()).toISOString());
    expect(fresh.current?.time).toBe('2026-12-06T15:00:00.000Z');
  });

  it('drops days that have passed from a stale forecast and survives a restart via the DB', async () => {
    stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast()) });
    await t.api('GET', '/api/weather');

    vi.stubGlobal('fetch', vi.fn(offline));
    advance(20 * HOUR); // 10:20 the next morning
    // A second service on the same database has nothing in memory, like a restarted server.
    const restarted = createWeatherService(t.app);
    const w = await restarted.forecast();
    expect(w.available).toBe(true);
    expect(w.fetchedAt).toBe(NOW);
    expect(w.daily[0].date).toBe('2026-12-07');
    expect(w.daily).toHaveLength(9);
    expect(w.hourly[0].time).toBe('2026-12-07T10:00:00.000Z');

    // Once nothing in the cache is about today any more, say so rather than show the past.
    advance(20 * DAY);
    expect(await restarted.forecast()).toMatchObject({ available: false, hourly: [], daily: [], current: null });
  });

  it('marks a forecast that could not be updated for over three hours as stale, and stops showing it after a day', async () => {
    stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast()) });
    const fresh = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(fresh.stale).toBeUndefined();
    expect(fresh.current).not.toBeNull();

    vi.stubGlobal('fetch', vi.fn(offline));
    // Up to three hours old: shown as it is, with "now" (missed refreshes are normal for a while).
    advance(3 * HOUR);
    const late = await createWeatherService(t.app).forecast();
    expect(late).toMatchObject({ available: true, fetchedAt: NOW });
    expect(late.stale).toBeUndefined();
    expect(late.current).not.toBeNull();

    // Past three hours: still the forecast, but marked stale with when it is from, and no "now" (it was only true then).
    advance(MINUTE);
    const stale = await createWeatherService(t.app).forecast();
    expect(stale).toMatchObject({ available: true, stale: true, fetchedAt: NOW, current: null });
    expect(stale.hourly[0].time).toBe('2026-12-06T17:00:00.000Z');
    expect(stale.daily[0].date).toBe('2026-12-06');
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body).toMatchObject({ stale: true, current: null });

    // Past a day: not shown as this week's weather at all; only when it is from.
    advance(21 * HOUR);
    const gone = await createWeatherService(t.app).forecast();
    expect(gone).toMatchObject({ available: false, stale: true, fetchedAt: NOW, current: null, hourly: [], daily: [], attribution: null });

    // Back online: fresh again, and the stale mark goes.
    stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast({ currentTime: '2026-12-07T14:15' })) });
    const back = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(back.available).toBe(true);
    expect(back.stale).toBeUndefined();
    expect(back.fetchedAt).toBe(new Date(Date.now()).toISOString());
  });

  it('is unavailable, not an error, with no location or nothing cached', async () => {
    const fetchMock = stubFetch({ 'customer-api.open-meteo.com': offline });
    const down = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(down.status).toBe(200);
    expect(down.body).toEqual({ available: false, locationName: 'Bristol', units: 'metric', fetchedAt: null, current: null, hourly: [], daily: [], attribution: null });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await t.api('PATCH', '/api/settings', { latitude: null, longitude: null, locationName: '' });
    fetchMock.mockClear();
    const nowhere = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(nowhere.status).toBe(200);
    expect(nowhere.body).toMatchObject({ available: false, locationName: '', hourly: [], daily: [] });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keys the cache by location and units, and exposes the service', async () => {
    const fetchMock = stubFetch({ 'customer-api.open-meteo.com': () => json(winterForecast()) });
    await t.api('GET', '/api/weather');
    await t.api('PATCH', '/api/settings', { locationName: 'Edinburgh', latitude: 55.9533, longitude: -3.1883 });
    const moved = await t.app.services.weather!.forecast();
    expect(moved.locationName).toBe('Edinburgh');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(urlsOf(fetchMock)[1].searchParams.get('latitude')).toBe('55.95');

    // Back in Bristol within the TTL: the first answer is still good.
    await t.api('PATCH', '/api/settings', { locationName: 'Bristol', latitude: 51.4545, longitude: -2.5879 });
    await t.app.services.weather!.forecast();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Displays may read the weather; signed-out callers may not.
    expect((await as(await displayCookie(), 'GET', '/api/weather')).status).toBe(200);
    expect((await t.app.inject({ method: 'GET', url: '/api/weather' })).statusCode).toBe(401);
  });
});

/* ──────────────────────────────── Geocode ──────────────────────────────── */

describe('home: geocode', () => {
  beforeEach(() => setUp());

  // Before setup anyone may search (the welcome screen does); afterwards only the household's trusted devices.
  const anon = async (q: string) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/geocode?q=${encodeURIComponent(q)}`, headers: { cookie: t.deviceCookie } });
    return { status: res.statusCode, body: res.json() as GeocodeResult[] };
  };

  it('refuses a device the household has not approved once it is set up', async () => {
    const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    expect((await t.app.inject({ method: 'GET', url: '/api/geocode?q=Bristol' })).statusCode).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('stops reading a reply that is far too long, and calls it one it cannot read', async () => {
    let pulled = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(c) {
            if (++pulled > 100) c.close();
            else c.enqueue(new TextEncoder().encode(' '.repeat(100_000)));
          },
        }),
      );
    stubFetch({ 'api.postcodes.io': endless });
    const res = await t.api<GeocodeOutcome>('GET', '/api/geocode/lookup?q=BS1%204DJ');
    expect(res.body.status).toBe('unavailable');
    expect(pulled).toBeLessThan(30); // 2 MB of the 10 on offer
  });

  it('finds places by name on a trusted device without a session, home country first, and caches them', async () => {
    const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    const res = await anon('Bristol');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { name: 'Bristol, England, United Kingdom', latitude: 51.45523, longitude: -2.59665 },
      { name: 'Bristol, Maine, United States', latitude: 43.95757, longitude: -69.50977 },
      { name: 'Singapore', latitude: 1.28967, longitude: 103.85007 },
    ]);

    const [url] = urlsOf(fetchMock);
    expect(url.origin + url.pathname).toBe('https://geocoding-api.open-meteo.com/v1/search');
    expect(Object.fromEntries(url.searchParams)).toEqual({ name: 'Bristol', count: '6', language: 'en' });

    expect((await anon('  bristol ')).body).toEqual(res.body);
    expect(await t.app.services.geocode!.search('BRISTOL')).toEqual(res.body);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('looks UK postcodes up with postcodes.io', async () => {
    const fetchMock = stubFetch({
      'api.postcodes.io': (u) => (u.pathname.startsWith('/outcodes/') ? json(outcodeFixture) : json(postcodeFixture)),
    });
    expect((await anon('bs1 4dj')).body).toEqual([{ name: 'BS1 4DJ, Bristol', latitude: 51.451327, longitude: -2.597927 }]);
    expect(urlsOf(fetchMock)[0].href).toBe('https://api.postcodes.io/postcodes/BS14DJ');

    expect((await anon('BS14DJ')).body[0].name).toBe('BS1 4DJ, Bristol');
    expect((await anon('bs1')).body).toEqual([{ name: 'BS1, Bristol', latitude: 51.4531, longitude: -2.5945 }]);
    expect(urlsOf(fetchMock).at(-1)!.href).toBe('https://api.postcodes.io/outcodes/BS1');
  });

  it('answers [] for an unknown postcode (without asking the town search) and when everything fails', async () => {
    const fetchMock = stubFetch({
      'api.postcodes.io': () => json({ status: 404, error: 'Invalid postcode' }, 404),
      'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.4 }), // no `results` key = no matches
    });
    const unknown = await anon('ZZ9 9ZZ');
    expect(unknown).toEqual({ status: 200, body: [] });
    // A full postcode the provider does not know is "no match": it is never passed on to the town search.
    expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['api.postcodes.io']);

    // Provider down: [] and a 200, and the failure is not cached.
    const down = stubFetch({});
    expect(await anon('Cardiff')).toEqual({ status: 200, body: [] });
    expect(await t.app.services.geocode!.search('Cardiff')).toEqual([]);
    expect(down).toHaveBeenCalledTimes(2);

    stubFetch({ 'geocoding-api.open-meteo.com': () => json({ error: true, reason: 'Parameter count must be between 1 and 100.' }, 400) });
    expect(await anon('Swansea')).toEqual({ status: 200, body: [] });
  });

  it('ignores empty or absurd queries and rate-limits uncached searches', async () => {
    const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    expect((await anon('')).body).toEqual([]);
    expect((await anon('b')).body).toEqual([]);
    expect((await anon('x'.repeat(101))).body).toEqual([]);
    expect((await t.app.inject({ method: 'GET', url: '/api/geocode', headers: { cookie: t.deviceCookie } })).json()).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();

    for (let i = 0; i < GEOCODE_RATE_LIMIT; i++) expect((await anon(`place ${i}`)).status).toBe(200);
    const limited = await t.app.inject({ method: 'GET', url: '/api/geocode?q=one+too+many', headers: { cookie: t.deviceCookie } });
    expect(limited.statusCode).toBe(429);
    expect(limited.json().error).toBe('rate_limited');
    expect(fetchMock).toHaveBeenCalledTimes(GEOCODE_RATE_LIMIT);

    // Cached answers stay free, and the window reopens after a minute.
    expect((await anon('place 3')).status).toBe(200);
    advance(61_000);
    expect((await anon('one too many')).status).toBe(200);
  });
});

/* ────────────────────────────────── Bins ───────────────────────────────── */

describe('home: bins', () => {
  beforeEach(() => setUp());

  const addBin = async (input: Record<string, unknown>) => (await t.api<Bin>('POST', '/api/bins', input)).body;
  const upcoming = async (days?: number) => (await t.api<BinCollection[]>('GET', `/api/bins/upcoming${days === undefined ? '' : `?days=${days}`}`)).body;
  const summary = (list: BinCollection[]) => list.map((c) => `${c.date} ${c.bins.map((b) => b.name).join('+')}${c.moved ? ' (moved)' : ''}`);

  it('creates, lists, updates and deletes bins', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const created = await t.api<Bin>('POST', '/api/bins', { name: ' Recycling ', rrule: 'RRULE:freq=weekly;byday=th', startDate: '2026-12-03' });
    expect(created.status).toBe(200);
    expect(created.body).toEqual({
      id: expect.any(String),
      name: 'Recycling',
      color: '#4B5563',
      icon: '🗑️',
      rrule: 'FREQ=WEEKLY;BYDAY=TH',
      startDate: '2026-12-03',
      notes: '',
      active: true,
    });
    const garden = await addBin({ name: 'Garden', color: '#8d6e63', icon: '🌿', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', startDate: '2026-12-07', notes: 'Brown lid' });
    expect(garden).toMatchObject({ color: '#8D6E63', icon: '🌿', notes: 'Brown lid' });
    expect((await t.api<Bin[]>('GET', '/api/bins')).body.map((b) => b.name)).toEqual(['Recycling', 'Garden']);

    const patched = await t.api<Bin>('PATCH', `/api/bins/${garden.id}`, { name: 'Garden waste', active: false });
    expect(patched.body).toMatchObject({ id: garden.id, name: 'Garden waste', active: false, rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO', notes: 'Brown lid' });
    expect(summary(await upcoming(14))).toEqual(['2026-12-10 Recycling', '2026-12-17 Recycling']); // inactive bins are not collected

    expect((await t.api('DELETE', `/api/bins/${garden.id}`)).body).toEqual({ ok: true });
    expect((await t.api('DELETE', `/api/bins/${garden.id}`)).status).toBe(404);
    expect((await t.api('PATCH', '/api/bins/nope', { name: 'x' })).status).toBe(404);
    expect((await t.api<Bin[]>('GET', '/api/bins')).body).toHaveLength(1);
    expect(publish.mock.calls.filter(([topic]) => topic === 'bins')).toHaveLength(4);
  });

  it('rejects schedules it cannot use', async () => {
    const base = { name: 'Rubbish', startDate: '2026-12-03' };
    for (const rrule of [
      'every thursday',
      'INTERVAL=2;BYDAY=TH',
      'FREQ=HOURLY',
      'FREQ=WEEKLY;BYDAY=XX',
      'FREQ=WEEKLY;BYHOUR=7',
      'DTSTART:20261203T000000Z\nRRULE:FREQ=WEEKLY',
      'FREQ=WEEKLY;UNTIL=20200101',
      'FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30', // can never happen: must be refused quickly, not spin
    ]) {
      const res = await t.api('POST', '/api/bins', { ...base, rrule });
      expect([rrule, res.status, res.body.error]).toEqual([rrule, 400, 'validation']);
    }
    expect((await t.api('POST', '/api/bins', { ...base, rrule: 'FREQ=WEEKLY', startDate: '2026-02-30' })).status).toBe(400);
    expect((await t.api('POST', '/api/bins', { ...base, rrule: 'FREQ=WEEKLY', color: 'green' })).status).toBe(400);
    expect((await t.api('POST', '/api/bins', { rrule: 'FREQ=WEEKLY', startDate: '2026-12-03' })).status).toBe(400);
    const bin = await addBin({ ...base, rrule: 'FREQ=WEEKLY' });
    expect((await t.api('PATCH', `/api/bins/${bin.id}`, { rrule: 'FREQ=NEVER' })).status).toBe(400);
    expect((await t.api<Bin[]>('GET', '/api/bins')).body).toHaveLength(1);
    expect(normaliseBinRule(' rrule:FREQ=MONTHLY;BYDAY=1MO; ', '2026-12-07')).toBe('FREQ=MONTHLY;BYDAY=1MO');
  });

  it('expands a weekly bin from household-local today', async () => {
    await addBin({ name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' });
    // Default is 30 days: Sunday 6 December through 5 January.
    expect(summary(await upcoming())).toEqual(['2026-12-10 Food', '2026-12-17 Food', '2026-12-24 Food', '2026-12-31 Food']);
    expect(summary(await upcoming(4))).toEqual(['2026-12-10 Food']);
    expect(await upcoming(3)).toEqual([]);
    expect(await upcoming(0)).toEqual([]);
    expect((await upcoming(9999)).at(-1)!.date).toBe('2027-04-01'); // capped at 120 days
    expect((await t.api('GET', '/api/bins/upcoming?days=soon')).status).toBe(400);
    expect((await t.api('GET', '/api/bins/upcoming?days=-1')).status).toBe(400);

    // A collection today counts; one that has not started yet does not appear early.
    vi.setSystemTime(new Date('2026-12-10T07:00:00.000Z'));
    expect(summary(await upcoming(7))).toEqual(['2026-12-10 Food', '2026-12-17 Food']);
    await addBin({ name: 'Glass', rrule: 'FREQ=WEEKLY;BYDAY=TU', startDate: '2026-12-22' });
    expect(summary(await upcoming(14))).toEqual(['2026-12-10 Food', '2026-12-17 Food', '2026-12-22 Glass', '2026-12-24 Food']);

    // "Today" is the household's day, not UTC's: 07:00Z on the 10th is already 20:00 in Auckland...
    await t.api('PATCH', '/api/settings', { timezone: 'Pacific/Auckland' });
    vi.setSystemTime(new Date('2026-12-10T11:30:00.000Z')); // ...and 00:30 on Friday the 11th here
    expect(summary(await upcoming(7))).toEqual(['2026-12-17 Food']);
    expect(t.app.services.bins!.upcoming(7)).toEqual(await upcoming(7));
  });

  it('alternates two fortnightly bins and groups bins collected on the same day', async () => {
    const recycling = await addBin({ name: 'Recycling', color: '#1565C0', icon: '♻️', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-03' });
    await addBin({ name: 'Rubbish', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-10' });
    await addBin({ name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-11-05' });
    await addBin({ name: 'Garden', rrule: 'FREQ=MONTHLY;BYDAY=1MO', startDate: '2026-12-07' });

    const list = await upcoming(42);
    expect(summary(list)).toEqual([
      '2026-12-07 Garden',
      '2026-12-10 Rubbish+Food',
      '2026-12-17 Recycling+Food',
      '2026-12-24 Rubbish+Food',
      '2026-12-31 Recycling+Food',
      '2027-01-04 Garden',
      '2027-01-07 Rubbish+Food',
      '2027-01-14 Recycling+Food',
    ]);
    expect(list.every((c) => c.moved === false)).toBe(true);
    expect(list[2].bins[0]).toEqual({ id: recycling.id, name: 'Recycling', color: '#1565C0', icon: '♻️' });

    // Pure calendar dates: the fortnight survives the clocks changing.
    expect(expandBinDates('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', '2026-03-19', '2026-03-01', '2026-04-30')).toEqual(['2026-03-19', '2026-04-02', '2026-04-16', '2026-04-30']);
    expect(expandBinDates('FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', '2026-10-15', '2026-10-15', '2026-11-12')).toEqual(['2026-10-15', '2026-10-29', '2026-11-12']);
  });

  it('marks only the bins that were moved, not the others out the same day', async () => {
    const recycling = await addBin({ name: 'Recycling', rrule: 'FREQ=WEEKLY;BYDAY=TU', startDate: '2026-12-01' });
    await addBin({ name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=WE', startDate: '2026-12-02' });
    await t.api('POST', '/api/bins/overrides', { binId: recycling.id, originalDate: '2026-12-22', newDate: '2026-12-23' });
    const day = (await upcoming(40)).find((c) => c.date === '2026-12-23')!;
    expect(day.moved).toBe(true);
    expect(day.bins.map((b) => [b.name, b.moved ?? false])).toEqual([['Recycling', true], ['Food', false]]);
  });

  it('moves and cancels single collections with overrides', async () => {
    const publish = vi.spyOn(t.app.bus, 'publish');
    const food = await addBin({ name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' });
    const rubbish = await addBin({ name: 'Rubbish', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH', startDate: '2026-12-10' });

    // Christmas week: Thursday's collection moves to Monday the 28th; New Year's Eve is cancelled for food only.
    const moveFood = await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-24', newDate: '2026-12-28' });
    expect(moveFood.status).toBe(200);
    expect(moveFood.body).toEqual({ id: expect.any(String), binId: food.id, originalDate: '2026-12-24', newDate: '2026-12-28' });
    await t.api('POST', '/api/bins/overrides', { binId: rubbish.id, originalDate: '2026-12-24', newDate: '2026-12-28' });
    const cancel = await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-31', newDate: null });
    expect(cancel.body.newDate).toBeNull();

    expect(summary(await upcoming(35))).toEqual([
      '2026-12-10 Food+Rubbish',
      '2026-12-17 Food',
      '2026-12-28 Food+Rubbish (moved)',
      '2027-01-07 Food+Rubbish',
    ]);
    expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body.map((o) => `${o.originalDate}>${o.newDate}`)).toEqual([
      '2026-12-24>2026-12-28',
      '2026-12-24>2026-12-28',
      '2026-12-31>null',
    ]);

    // Posting again for the same collection replaces the change rather than stacking a second one...
    const again = await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-24', newDate: '2026-12-29' });
    expect(again.body.id).toBe(moveFood.body.id);
    // ...as does moving it from the date it currently shows on.
    const fromShown = await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-29', newDate: '2026-12-23' });
    expect(fromShown.body).toEqual({ id: moveFood.body.id, binId: food.id, originalDate: '2026-12-24', newDate: '2026-12-23' });
    expect(summary(await upcoming(24))).toEqual(['2026-12-10 Food+Rubbish', '2026-12-17 Food', '2026-12-23 Food (moved)', '2026-12-28 Rubbish (moved)']);

    // A collection moved onto a day that bin is collected anyway is not listed twice.
    await t.api('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-10', newDate: '2026-12-17' });
    expect(summary(await upcoming(11))).toEqual(['2026-12-10 Rubbish', '2026-12-17 Food']);

    // Only real collections can be changed.
    expect((await t.api('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-25', newDate: null })).status).toBe(400);
    expect((await t.api('POST', '/api/bins/overrides', { binId: 'nope', originalDate: '2026-12-24', newDate: null })).status).toBe(404);
    expect((await t.api('POST', '/api/bins/overrides', { binId: food.id, originalDate: '24/12/2026', newDate: null })).status).toBe(400);
    expect((await t.api('POST', '/api/bins/overrides', { binId: food.id, originalDate: '2026-12-24' })).status).toBe(400);

    // Deleting an override puts the collection back.
    expect((await t.api('DELETE', `/api/bins/overrides/${cancel.body.id}`)).body).toEqual({ ok: true });
    expect((await t.api('DELETE', `/api/bins/overrides/${cancel.body.id}`)).status).toBe(404);
    expect(summary(await upcoming(25)).at(-1)).toBe('2026-12-31 Food');

    // Changing the schedule drops overrides that no longer refer to a collection day; deleting the bin drops the rest.
    await t.api('PATCH', `/api/bins/${food.id}`, { rrule: 'FREQ=WEEKLY;BYDAY=FR', startDate: '2026-12-04' });
    expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body.map((o) => o.binId)).toEqual([rubbish.id]);
    await t.api('DELETE', `/api/bins/${rubbish.id}`);
    expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body).toEqual([]);
    expect(summary(await upcoming(7))).toEqual(['2026-12-11 Food']);
    // Besides 'bins', only the Activity log hears about it (each change to a collection is logged).
    expect(publish.mock.calls.every(([topic]) => topic === 'bins' || topic === 'activity')).toBe(true);
    expect(publish.mock.calls.filter(([topic]) => topic === 'bins').length).toBe(11);
  });

  it('reads a bin that began very long ago, and keeps new ones to sensible dates and numbers', async () => {
    // A bin saved with such a start date is still read: the dates asked about are jumped to.
    expect(expandBinDates('FREQ=DAILY', '0100-01-01', '2026-12-06', '2026-12-09')).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);
    const input = { name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' };
    expect((await t.api('POST', '/api/bins', { ...input, startDate: '0100-01-01' })).status).toBe(400);
    const bin = await addBin(input);
    expect((await t.api('PATCH', `/api/bins/${bin.id}`, { startDate: '0100-01-01' })).status).toBe(400);
    for (let i = 1; i < 50; i++) await addBin(input);
    const extra = await t.api<{ message: string }>('POST', '/api/bins', input);
    expect(extra.status).toBe(400);
    expect(extra.body.message).toContain('up to 50 bins');
  });

  it('refuses a repeat interval that is not a whole number, on a new bin and on an edit', async () => {
    const base = { name: 'Rubbish', startDate: '2026-12-03' };
    const bin = await addBin({ ...base, rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=TH' });
    for (const interval of ['x', '', '0', '-1', '+2', '1.5', '1,2', '1/2', '1e1', '0x2', 'Infinity', '1001', '2;INTERVAL=x', 'x;INTERVAL=2', '2;INTERVAL=3']) {
      const rrule = `FREQ=WEEKLY;INTERVAL=${interval};BYDAY=TH`;
      const made = await t.api('POST', '/api/bins', { ...base, rrule });
      expect([interval, made.status, made.body]).toEqual([interval, 400, { error: 'validation', message: 'rrule: INTERVAL must be a whole number from 1 to 1000' }]);
      expect([interval, (await t.api('PATCH', `/api/bins/${bin.id}`, { rrule })).status]).toEqual([interval, 400]);
    }
    // Nothing was added or changed, and the usual intervals are still taken.
    expect((await t.api<Bin[]>('GET', '/api/bins')).body).toEqual([bin]);
    for (const interval of ['1', '2', '3', '4', '52', '1000']) expect(normaliseBinRule(`FREQ=WEEKLY;INTERVAL=${interval}`, '2026-12-03')).toBe(`FREQ=WEEKLY;INTERVAL=${interval}`);
  });

  it('lives with a saved bin whose repeat interval cannot be read, and keeps everything about it', async () => {
    const bad = await addBin({ name: 'Garden', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03', notes: 'Brown lid' });
    const good = await addBin({ name: 'Food', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' });
    const change = (await t.api<BinOverride>('POST', '/api/bins/overrides', { binId: bad.id, originalDate: '2026-12-24', newDate: '2026-12-28' })).body;
    const save = t.app.db.prepare('UPDATE home_bins SET rrule = ? WHERE id = ?');
    for (const interval of ['X', '', '0', '-1', '1.5', '1,2', '1/2', 'INFINITY', '1E999', '2;INTERVAL=X', 'X;INTERVAL=2']) {
      const rrule = `FREQ=WEEKLY;INTERVAL=${interval}`;
      save.run(rrule, bad.id);
      // It has no collections, and the other bin is unaffected.
      expect([interval, summary(await upcoming(14))]).toEqual([interval, ['2026-12-10 Food', '2026-12-17 Food']]);
      expect((await t.api('POST', '/api/bins/overrides', { binId: bad.id, originalDate: '2026-12-10', newDate: null })).status).toBe(400);
      expect((await t.api<Bin[]>('GET', '/api/bins')).body).toEqual([{ ...bad, rrule }, good]);
      expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body).toEqual([change]);
    }
    // It can be renamed as it is; a new start date alone is refused, as the repeat still needs putting right.
    expect((await t.api<Bin>('PATCH', `/api/bins/${bad.id}`, { name: 'Garden waste' })).body).toMatchObject({ name: 'Garden waste', notes: 'Brown lid' });
    expect((await t.api('PATCH', `/api/bins/${bad.id}`, { startDate: '2026-12-10' })).status).toBe(400);
    expect((await t.api<BinOverride[]>('GET', '/api/bins/overrides')).body).toEqual([change]);
    // Choosing a schedule again brings the collections back, with the change made to one of them.
    expect((await t.api('PATCH', `/api/bins/${bad.id}`, { rrule: 'FREQ=WEEKLY;BYDAY=TH' })).status).toBe(200);
    expect(summary(await upcoming(24))).toEqual(['2026-12-10 Garden waste+Food', '2026-12-17 Garden waste+Food', '2026-12-24 Food', '2026-12-28 Garden waste (moved)']);
  });

  it('gives the same dates as before for saved intervals it can read, however they are written', () => {
    const dates = (interval: string) => expandBinDates(`FREQ=WEEKLY;${interval}`, '2026-12-03', '2026-12-06', '2027-01-20');
    const fortnightly = ['2026-12-17', '2026-12-31', '2027-01-14'];
    for (const interval of ['INTERVAL=2', 'INTERVAL=2 ', 'INTERVAL= 2', 'INTERVAL=+2', 'INTERVAL=02']) expect([interval, dates(interval)]).toEqual([interval, fortnightly]);
    expect(dates('INTERVAL=1')).toHaveLength(6);
    expect(dates('BYDAY=TH')).toHaveLength(6);
    expect(dates('INTERVAL=2000')).toEqual([]);
    expect(expandBinDates('FREQ=DAILY;INTERVAL=10', '2026-12-03', '2026-12-06', '2027-01-05')).toEqual(['2026-12-13', '2026-12-23', '2027-01-02']);
    expect(expandBinDates('FREQ=MONTHLY;INTERVAL=2;BYDAY=1MO', '2026-12-07', '2026-12-06', '2027-05-01')).toEqual(['2026-12-07', '2027-02-01', '2027-04-05']);
    expect(expandBinDates('FREQ=WEEKLY;INTERVAL=2;COUNT=3', '2026-12-03', '2026-12-01', '2027-06-01')).toEqual(['2026-12-03', '2026-12-17', '2026-12-31']);
  });

  it('lets only adults manage bins; everyone can see them', async () => {
    const bin = await addBin({ name: 'Rubbish', rrule: 'FREQ=WEEKLY;BYDAY=TH', startDate: '2026-12-03' });
    const child = await t.addMember({ name: 'Robin', role: 'child' });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const display = await displayCookie();
    const input = { name: 'Glass', rrule: 'FREQ=WEEKLY;BYDAY=MO', startDate: '2026-12-07' };

    expect((await as(child.cookie, 'POST', '/api/bins', input)).status).toBe(403);
    expect((await as(child.cookie, 'PATCH', `/api/bins/${bin.id}`, { name: 'Mine' })).status).toBe(403);
    expect((await as(child.cookie, 'DELETE', `/api/bins/${bin.id}`)).status).toBe(403);
    expect((await as(display, 'POST', '/api/bins', input)).status).toBe(403);
    expect((await t.app.inject({ method: 'GET', url: '/api/bins' })).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'GET', url: '/api/bins/upcoming' })).statusCode).toBe(401);

    for (const cookie of [child.cookie, display]) {
      expect((await as(cookie, 'GET', '/api/bins')).body).toHaveLength(1);
      expect((await as(cookie, 'GET', '/api/bins/upcoming')).body).toHaveLength(4);
      expect((await as(cookie, 'GET', '/api/bins/overrides')).status).toBe(200);
    }

    const glass = await as(adult.cookie, 'POST', '/api/bins', input);
    expect(glass.status).toBe(200);
    expect((await as(adult.cookie, 'PATCH', `/api/bins/${glass.body.id}`, { notes: 'Green box' })).body.notes).toBe('Green box');
    expect((await as(adult.cookie, 'DELETE', `/api/bins/${glass.body.id}`)).status).toBe(200);

    // Moving or cancelling a collection is for grown-ups, like the rest of bin setup.
    const override = { binId: bin.id, originalDate: '2026-12-10', newDate: '2026-12-11' };
    expect((await as(display, 'POST', '/api/bins/overrides', override)).status).toBe(403);
    expect((await as(child.cookie, 'POST', '/api/bins/overrides', override)).status).toBe(403);
    const made = await as(adult.cookie, 'POST', '/api/bins/overrides', override);
    expect(made.status).toBe(200);
    expect((await as(display, 'DELETE', `/api/bins/overrides/${made.body.id}`)).status).toBe(403);
    expect((await as(child.cookie, 'DELETE', `/api/bins/overrides/${made.body.id}`)).status).toBe(403);
    expect((await as(adult.cookie, 'DELETE', `/api/bins/overrides/${made.body.id}`)).status).toBe(200);
  });
});

/* ──────────────────────────────── Holidays ─────────────────────────────── */

describe('home: holidays', () => {
  beforeEach(() => setUp());

  const holidays = async (from: string, to: string) => (await t.api<Holiday[]>('GET', `/api/holidays?from=${from}&to=${to}`)).body;
  const names = (list: Holiday[]) => list.map((h) => `${h.date} ${h.name}`);

  it('returns bank holidays for the configured region and reuses the cache', async () => {
    const fetchMock = stubFetch({ 'www.gov.uk': () => json(bankHolidayFixture()) });

    const england = await holidays('2026-12-01', '2027-03-31');
    expect(urlsOf(fetchMock)[0].href).toBe('https://www.gov.uk/bank-holidays.json');
    expect(england).toEqual<Holiday[]>([
      { date: '2026-12-25', endDate: '2026-12-25', name: 'Christmas Day', type: 'bank' },
      { date: '2026-12-28', endDate: '2026-12-28', name: 'Boxing Day', type: 'bank' },
      { date: '2027-01-01', endDate: '2027-01-01', name: 'New Year’s Day', type: 'bank' },
      { date: '2027-03-26', endDate: '2027-03-26', name: 'Good Friday', type: 'bank' },
      { date: '2027-03-29', endDate: '2027-03-29', name: 'Easter Monday', type: 'bank' },
    ]);
    // Range bounds are inclusive.
    expect(names(await holidays('2026-12-25', '2026-12-25'))).toEqual(['2026-12-25 Christmas Day']);
    expect(await holidays('2026-12-26', '2026-12-27')).toEqual([]);

    // Other regions come from the same cached document.
    await t.api('PATCH', '/api/settings', { bankHolidayRegion: 'scotland' });
    expect(names(await holidays('2026-11-01', '2027-01-31'))).toEqual([
      '2026-11-30 St Andrew’s Day',
      '2026-12-25 Christmas Day',
      '2026-12-28 Boxing Day',
      '2027-01-01 New Year’s Day',
      '2027-01-04 2nd January',
    ]);
    await t.api('PATCH', '/api/settings', { bankHolidayRegion: 'northern-ireland' });
    expect(names(await holidays('2027-03-01', '2027-03-31'))).toEqual(['2027-03-17 St Patrick’s Day']);
    expect(await t.app.services.holidays!.between('2027-03-17', '2027-03-17')).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('works offline from the cache and refreshes weekly in the background', async () => {
    let handler: Handler = () => json(bankHolidayFixture());
    const fetchMock = stubFetch({ 'www.gov.uk': (u) => handler(u) });
    const publish = vi.spyOn(t.app.bus, 'publish');
    await holidays('2026-12-01', '2026-12-31');

    // Six days on, offline: no fetch attempted, cache served.
    handler = offline;
    advance(6 * DAY);
    expect(await holidays('2026-12-01', '2026-12-31')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Past a week, still offline: one attempt, cache still served, then a pause before retrying.
    advance(2 * DAY);
    expect(await holidays('2026-12-01', '2026-12-31')).toHaveLength(2);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await new Promise((r) => setImmediate(r));
    expect(await holidays('2026-12-01', '2026-12-31')).toHaveLength(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(publish).not.toHaveBeenCalledWith('holidays');

    // Back online with an extra bank holiday announced: picked up and announced to clients.
    advance(31 * MINUTE);
    handler = () => {
      const doc = bankHolidayFixture();
      doc['england-and-wales'].events.push({ title: 'Bank holiday for the coronation', date: '2026-12-29', notes: '', bunting: true });
      // A date withdrawn inside the published window goes; a year that merely dropped off the front of the document is kept.
      doc['england-and-wales'].events = doc['england-and-wales'].events.filter((e) => !['Summer bank holiday', 'Boxing Day'].includes(e.title));
      return json(doc);
    };
    await holidays('2026-12-01', '2026-12-31');
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith('holidays'));
    expect(names(await holidays('2026-08-01', '2026-12-31'))).toEqual([
      '2026-08-31 Summer bank holiday',
      '2026-12-25 Christmas Day',
      '2026-12-29 Bank holiday for the coronation',
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(publish.mock.calls.filter(([topic]) => topic === 'holidays')).toHaveLength(1);
  });

  it('adds school holidays that overlap the range, and still answers when gov.uk was never reached', async () => {
    const fetchMock = stubFetch({ 'www.gov.uk': offline });
    await t.api('PATCH', '/api/settings', {
      schoolHolidays: [
        { name: 'Christmas holidays', start: '2026-12-21', end: '2027-01-01' },
        { name: 'February half term', start: '2027-02-15', end: '2027-02-19' },
        { name: 'Autumn half term', start: '2026-10-26', end: '2026-10-30' },
        { name: 'Backwards', start: '2027-01-10', end: '2027-01-05' },
        { name: 'Not dates', start: 'soon', end: 'later' },
      ],
    });

    const res = await t.api<Holiday[]>('GET', '/api/holidays?from=2026-12-01&to=2027-02-28');
    expect(res.status).toBe(200);
    expect(res.body).toEqual<Holiday[]>([
      { date: '2026-12-21', endDate: '2027-01-01', name: 'Christmas holidays', type: 'school' },
      { date: '2027-02-15', endDate: '2027-02-19', name: 'February half term', type: 'school' },
    ]);
    // Overlap is inclusive at both ends, and a range inside a holiday still finds it.
    expect(names(await holidays('2027-01-01', '2027-01-31'))).toEqual(['2026-12-21 Christmas holidays']);
    expect(names(await holidays('2026-12-28', '2026-12-29'))).toEqual(['2026-12-21 Christmas holidays']);
    expect(names(await holidays('2026-12-01', '2026-12-21'))).toEqual(['2026-12-21 Christmas holidays']);
    expect(await holidays('2027-01-02', '2027-02-14')).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(1); // one failed attempt, then it backs off

    // Once gov.uk answers, both kinds are merged in date order (bank first on the same day).
    advance(31 * MINUTE);
    stubFetch({ 'www.gov.uk': () => json(bankHolidayFixture()) });
    await t.api('PATCH', '/api/settings', { schoolHolidays: [{ name: 'Christmas holidays', start: '2026-12-25', end: '2027-01-01' }] });
    expect((await holidays('2026-12-20', '2027-01-05')).map((h) => `${h.date} ${h.type} ${h.name}`)).toEqual([
      '2026-12-25 bank Christmas Day',
      '2026-12-25 school Christmas holidays',
      '2026-12-28 bank Boxing Day',
      '2027-01-01 bank New Year’s Day',
    ]);
  });

  it('validates the range, defaults it, and skips gov.uk for households outside the UK', async () => {
    const fetchMock = stubFetch({ 'www.gov.uk': () => json(bankHolidayFixture()) });
    expect((await t.api('GET', '/api/holidays?from=tomorrow&to=2026-12-31')).status).toBe(400);
    expect((await t.api('GET', '/api/holidays?from=2026-12-31&to=2026-12-01')).status).toBe(400);
    expect((await t.api('GET', '/api/holidays?from=2026-12-01&to=2026-13-01')).status).toBe(400);
    expect(await t.app.services.holidays!.between('nonsense', '2026-12-31')).toEqual([]);

    // No bounds: the year ahead from today.
    expect(names((await t.api<Holiday[]>('GET', '/api/holidays')).body)).toEqual([
      '2026-12-25 Christmas Day',
      '2026-12-28 Boxing Day',
      '2027-01-01 New Year’s Day',
      '2027-03-26 Good Friday',
      '2027-03-29 Easter Monday',
    ]);
    expect((await as(await displayCookie(), 'GET', '/api/holidays?from=2026-12-01&to=2026-12-31')).body).toHaveLength(2);
    expect((await t.app.inject({ method: 'GET', url: '/api/holidays' })).statusCode).toBe(401);

    await t.api('PATCH', '/api/settings', { country: 'FR', schoolHolidays: [{ name: 'Vacances de Noël', start: '2026-12-19', end: '2027-01-04' }] });
    expect(names(await holidays('2026-12-01', '2027-01-31'))).toEqual(['2026-12-19 Vacances de Noël']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('parses the gov.uk document defensively', () => {
    const rows = parseBankHolidays({
      ...bankHolidayFixture(),
      scotland: { division: 'scotland', events: [{ title: 'Hogmanay', date: 'not-a-date' }, { date: '2027-01-01' }, null, { title: ' 2nd January ', date: '2027-01-04' }] },
      wales: { events: [{ title: 'Not a division', date: '2027-03-01' }] },
    });
    expect(rows.filter((r) => r.division === 'scotland')).toEqual([{ division: 'scotland', date: '2027-01-04', title: '2nd January' }]);
    expect(rows.some((r) => r.title === 'Not a division')).toBe(false);
    expect(() => parseBankHolidays({})).toThrow();
    expect(() => parseBankHolidays('<html>')).toThrow();
  });
});

/* ───────────────────────── MET Norway (the default) ───────────────────────── */

/**
 * SYNTHETIC answer in MET Norway's documented Locationforecast 2.0 "complete" shape (UTC times, °C, m/s):
 * hourly for 60 hours from 14:00 UTC on 6 December 2026, then every six hours to day 10. Made-up values.
 */
function metFixture(opts: { start?: string; temp?: (h: number) => number } = {}): unknown {
  const start = Date.parse(opts.start ?? '2026-12-06T14:00:00Z');
  const temp = opts.temp ?? ((h: number) => 6 + 3 * Math.sin((h / 24) * Math.PI * 2));
  const timeseries: unknown[] = [];
  for (let h = 0; h <= 230; h += h < 60 ? 1 : 6) {
    const time = new Date(start + h * 3_600_000).toISOString().replace('.000Z', 'Z');
    const symbol = h < 12 ? 'lightrain' : h < 36 ? 'cloudy' : h < 60 ? 'clearsky' : 'heavyrainandthunder';
    const sfx = (new Date(start + h * 3_600_000).getUTCHours() + 24) % 24 >= 8 && (new Date(start + h * 3_600_000).getUTCHours()) < 16 ? '_day' : '_night';
    const data: Record<string, unknown> = {
      instant: { details: { air_temperature: Math.round(temp(h) * 10) / 10, relative_humidity: 81, wind_speed: 4.8, ultraviolet_index_clear_sky: 0.4 } },
    };
    if (h < 60) data.next_1_hours = { summary: { symbol_code: `${symbol}${symbol === 'cloudy' ? '' : sfx}` }, details: { precipitation_amount: symbol === 'lightrain' ? 0.3 : 0, probability_of_precipitation: symbol === 'lightrain' ? 70 : 5 } };
    data.next_6_hours = { summary: { symbol_code: symbol }, details: { precipitation_amount: symbol === 'heavyrainandthunder' ? 6 : 0.1, probability_of_precipitation: symbol === 'heavyrainandthunder' ? 90 : 10 } };
    if (h % 6 === 0) data.next_12_hours = { summary: { symbol_code: symbol }, details: { probability_of_precipitation: 20 } };
    timeseries.push({ time, data });
  }
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [-2.5879, 51.4545, 20] }, properties: { meta: { updated_at: '2026-12-06T13:50:00Z', units: { air_temperature: 'celsius', wind_speed: 'm/s' } }, timeseries } };
}

const metResponse = (headers: Record<string, string> = {}, status = 200) =>
  new Response(JSON.stringify(metFixture()), { status, headers: { 'content-type': 'application/json', expires: new Date(Date.now() + 45 * MINUTE).toUTCString(), 'last-modified': 'Sun, 06 Dec 2026 13:50:00 GMT', ...headers } });

describe('home: weather (MET Norway, the default provider)', () => {
  beforeEach(() => setUp());

  it('asks MET Norway, identified, with at most 4 decimals, and maps the answer to the same contract', async () => {
    const fetchMock = stubFetch({ 'api.met.no': () => metResponse() });
    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    const [url] = urlsOf(fetchMock);
    expect(url.href).toBe('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=51.45&lon=-2.59');
    const init = (fetchMock.mock.calls[0] as unknown[])[1] as { headers: Record<string, string> };
    expect(init.headers['user-agent']).toMatch(/^Homewick\/\S+ \(\+https:\/\/homewick\.app\/; /);
    expect(fetchMock.mock.calls.every((c) => !String(c[0]).includes('open-meteo'))).toBe(true);

    expect(w).toMatchObject({ available: true, units: 'metric', fetchedAt: NOW });
    expect(w.attribution).toMatchObject({ text: 'Weather data from MET Norway', url: 'https://www.met.no/en' });
    expect(w.current).toMatchObject({ time: '2026-12-06T14:00:00.000Z', condition: 'rain', summary: 'Light rain', windSpeed: 17.3, humidity: 81, isDay: true });
    expect(w.current!.feelsLike).toBeLessThan(w.current!.temperature); // wind chill on a cold, breezy day
    expect(w.hourly).toHaveLength(24);
    expect(w.hourly[0]).toMatchObject({ time: '2026-12-06T14:00:00.000Z', precipitationChance: 70 });
    expect(w.daily.length).toBeGreaterThanOrEqual(9);
    expect(w.daily[0].date).toBe('2026-12-06');
    // Days 4+ come from the six-hourly part: thunder, and rain summed without double counting.
    expect(w.daily[4]).toMatchObject({ condition: 'thunder', precipitationMm: 24, precipitationChance: 90 });
    // Sunrise and sunset worked out locally for Bristol (≈ 08:00 and 16:03 UTC on 6 December).
    expect(Math.abs(Date.parse(w.daily[0].sunrise) - Date.parse('2026-12-06T08:00:00Z'))).toBeLessThan(6 * MINUTE);
    expect(Math.abs(Date.parse(w.daily[0].sunset) - Date.parse('2026-12-06T16:03:00Z'))).toBeLessThan(6 * MINUTE);
  });

  it('never asks again before the answer expires, then asks conditionally', async () => {
    let handler: Handler = () => metResponse();
    const fetchMock = stubFetch({ 'api.met.no': (u) => handler(u) });
    await t.api('GET', '/api/weather');
    advance(40 * MINUTE); // past Homewick's own 30 minutes, inside MET's Expires (45)
    await t.api('GET', '/api/weather');
    expect(await t.app.services.weather!.forecast()).toMatchObject({ available: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    advance(10 * MINUTE);
    handler = () => new Response(null, { status: 304, headers: { expires: new Date(Date.now() + 30 * MINUTE).toUTCString() } });
    const again = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const init = (fetchMock.mock.calls[1] as unknown[])[1] as { headers: Record<string, string> };
    expect(init.headers['if-modified-since']).toBe('Sun, 06 Dec 2026 13:50:00 GMT');
    expect(again).toMatchObject({ available: true, fetchedAt: new Date(Date.now()).toISOString() });
    expect(again.daily.length).toBeGreaterThanOrEqual(9);
  });

  it('backs off for 15 minutes when throttled, serving the last forecast', async () => {
    let handler: Handler = () => metResponse({ expires: new Date(Date.now() + MINUTE).toUTCString() });
    const fetchMock = stubFetch({ 'api.met.no': (u) => handler(u) });
    await t.api('GET', '/api/weather');
    advance(31 * MINUTE);
    handler = () => new Response('slow down', { status: 429 });
    const stale = await t.api<WeatherForecast>('GET', '/api/weather');
    expect(stale.body).toMatchObject({ available: true, fetchedAt: NOW });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    advance(10 * MINUTE);
    await t.api('GET', '/api/weather');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    advance(6 * MINUTE);
    handler = () => metResponse();
    await t.api('GET', '/api/weather');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps missing rain probability distinct from a measured zero', () => {
    const step = (time: string, details: Record<string, number>) => ({
      time,
      data: { instant: { details: { air_temperature: 8 } }, next_1_hours: { summary: { symbol_code: 'rain' }, details } },
    });
    const raw = { properties: { timeseries: [
      step('2026-12-06T15:00:00Z', { precipitation_amount: 4.3 }),
      step('2026-12-06T16:00:00Z', { precipitation_amount: 0 }),
      step('2026-12-07T08:00:00Z', { precipitation_amount: 0, probability_of_precipitation: 0 }),
      step('2026-12-07T09:00:00Z', { precipitation_amount: 0, probability_of_precipitation: 0 }),
    ] } };
    const w = parseMetNorway(raw, { latitude: 51.45, longitude: -2.59 }, 'Europe/London', 'metric', NOW);
    expect(w.days.map((d) => d.precipitationChance)).toEqual([null, 0]);
    expect(w.days[0].precipitationMm).toBe(4.3);
    expect(w.hours.map((h) => h.precipitationChance)).toEqual([null, null, 0, 0]);
  });

  it('counts a period’s chance of rain for the day most of it falls in', () => {
    // A dry Saturday, then rain from 03:00 on Sunday: six-hourly periods, as further ahead.
    const step = (time: string, chance: number) => ({
      time,
      data: { instant: { details: { air_temperature: 8 } }, next_6_hours: { summary: { symbol_code: 'cloudy' }, details: { precipitation_amount: 0, probability_of_precipitation: chance } }, next_12_hours: { details: { probability_of_precipitation: chance } } },
    });
    const raw = { properties: { timeseries: [step('2026-12-12T06:00:00Z', 5), step('2026-12-12T12:00:00Z', 5), step('2026-12-12T18:00:00Z', 10), step('2026-12-12T22:00:00Z', 90), step('2026-12-13T03:00:00Z', 90), step('2026-12-13T09:00:00Z', 90)] } };
    const w = parseMetNorway(raw, { latitude: 51.45, longitude: -2.59 }, 'Europe/London', 'metric', NOW);
    expect(w.days.map((d) => d.precipitationChance)).toEqual([10, 90]);
  });

  it('keeps today’s high and low once the warm hours have passed, and late at night', async () => {
    // Warmest at 15:00 on the first day, then cooling.
    const answer = (start: string) => new Response(JSON.stringify(metFixture({ start, temp: (h) => (Date.parse(start) + h * HOUR === Date.parse('2026-12-06T15:00:00Z') ? 14 : 6) })), { headers: { 'content-type': 'application/json' } });
    let from = '2026-12-06T14:00:00Z';
    stubFetch({ 'api.met.no': () => answer(from) });
    const today = async () => (await t.api<WeatherForecast>('GET', '/api/weather')).body.daily[0];
    expect(await today()).toMatchObject({ date: '2026-12-06', tempMax: 14, tempMin: 6 });
    for (const later of ['2026-12-06T21:00:00Z', '2026-12-06T23:00:00Z']) {
      vi.setSystemTime(new Date(later));
      from = later;
      expect(await today()).toMatchObject({ date: '2026-12-06', tempMax: 14, tempMin: 6 });
    }
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.hourly[0].time).toBe('2026-12-06T23:00:00.000Z');
  });

  it('asks again within hours, however far off the answer says it expires, and stops reading an oversized one', async () => {
    let handler: Handler = () => metResponse({ expires: 'Fri, 01 Jan 2100 00:00:00 GMT' });
    const fetchMock = stubFetch({ 'api.met.no': (u) => handler(u) });
    await t.api('GET', '/api/weather');
    advance(7 * HOUR);
    handler = () => new Response(JSON.stringify({ ...(metFixture() as object), padding: 'x'.repeat(3 * 1024 * 1024) }));
    const after = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(after).toMatchObject({ available: true, stale: true, fetchedAt: NOW });
  });

  it('gives a wall display the town but not the postcode', async () => {
    stubFetch({ 'api.met.no': () => metResponse() });
    const display = await displayCookie();
    for (const [name, shown] of [['BS1 4DJ, Bristol', 'Bristol'], ['BS1, Bristol', 'Bristol'], ['BS1 4DJ', ''], ['Larkmoor, England', 'Larkmoor, England']]) {
      expect((await t.api('PATCH', '/api/settings', { locationName: name, latitude: 51.4545, longitude: -2.5879 })).status).toBe(200);
      expect((await as(display, 'GET', '/api/weather')).body.locationName).toBe(shown);
      expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.locationName).toBe(name);
    }
  });

  it('converts to imperial units', async () => {
    await t.api('PATCH', '/api/settings', { units: 'imperial' });
    stubFetch({ 'api.met.no': () => metResponse() });
    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(w.units).toBe('imperial');
    expect(w.current!.windSpeed).toBe(10.7); // 4.8 m/s
    expect(w.current!.temperature).toBeGreaterThan(40);
  });

  it('is unavailable, with no request at all, when an admin switches MET Norway off', async () => {
    const fetchMock = stubFetch({ 'api.met.no': () => metResponse() });
    expect((await t.api('PATCH', '/api/admin/providers/met-norway', { enabled: false })).status).toBe(200);
    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(w).toMatchObject({ available: false, attribution: null });
    expect(fetchMock).not.toHaveBeenCalled();
    // A forecast cached from another provider is never served under MET's name (cache keys name the provider).
    expect((await t.api('PATCH', '/api/admin/providers/met-norway', { enabled: true })).status).toBe(200);
  });

  it('on Homewick Cloud without an Open-Meteo subscription, uses MET Norway and never the free Open-Meteo endpoint', async () => {
    await t.close();
    await setUp(NOW, {}, true);
    const fetchMock = stubFetch({ 'api.met.no': () => metResponse(), 'api.open-meteo.com': () => json(winterForecast()) });
    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(w.available).toBe(true);
    expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['api.met.no']);
  });

  it('maps MET symbols and works out the sun and feels-like temperature', () => {
    expect(describeMetSymbol('clearsky_night', false)).toEqual({ condition: 'clear', summary: 'Clear' });
    expect(describeMetSymbol('heavyrainshowers_day')).toEqual({ condition: 'heavy-rain', summary: 'Heavy showers' });
    expect(describeMetSymbol('lightssleetshowersandthunder_day').condition).toBe('thunder');
    expect(describeMetSymbol('snow')).toEqual({ condition: 'snow', summary: 'Snow' });
    expect(describeMetSymbol('nonsense')).toEqual({ condition: 'cloudy', summary: 'Cloudy' });
    expect(sunTimes('2026-12-21', 78.2, 15.6)).toBeNull(); // Svalbard in polar night
    const june = sunTimes('2026-06-21', 51.4545, -2.5879)!;
    expect(june.sunrise.toISOString().slice(11, 16)).toMatch(/^03:(5|4)/);
    expect(feelsLikeC(20, 10, 50)).toBe(20);
    expect(feelsLikeC(0, 30, 80)).toBeLessThan(-4);
    expect(feelsLikeC(32, 5, 70)).toBeGreaterThan(35);
    expect(() => parseMetNorway({ properties: {} }, { latitude: 0, longitude: 0 }, 'UTC', 'metric', NOW)).toThrow();
  });
});

describe('home: geocoding licences', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('never sends a Northern Ireland postcode anywhere without the NI licence', async () => {
    await setUp();
    const fetchMock = stubFetch({ 'api.postcodes.io': () => json({ status: 200, result: { postcode: 'BT1 1AA', latitude: 54.6, longitude: -5.93 } }), 'geocoding-api.open-meteo.com': () => json({ results: [] }) });
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=BT1%201AA')).body).toEqual([]);
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=BT7')).body).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    await t.close();
  });

  it('on Homewick Cloud: postcodes and town names via Postcodes.io, never the free Open-Meteo endpoint; Open-Meteo only with the subscription', async () => {
    await setUp(NOW, {}, true);
    let fetchMock = stubFetch({
      'api.postcodes.io': (u) => (u.pathname === '/places' ? json(placesFixture([placeRow('Larkmoor', 'Town', 'Wendleshire', 'East Midlands', 'England', 52.2, -1.2)])) : json({ status: 200, result: { postcode: 'BS1 4DJ', latitude: 51.45, longitude: -2.59, admin_district: 'Bristol, City of' } })),
      'geocoding-api.open-meteo.com': () => json({ results: [] }),
    });
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=BS1%204DJ')).body[0]).toMatchObject({ name: 'BS1 4DJ, Bristol' });
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Larkmoor')).body).toEqual([{ name: 'Larkmoor, Wendleshire', latitude: 52.2, longitude: -1.2 }]);
    expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['api.postcodes.io', 'api.postcodes.io']);
    await t.close();

    await setUp(NOW, OPEN_METEO_LICENSED, true);
    fetchMock = stubFetch({ 'customer-geocoding-api.open-meteo.com': () => json({ results: [{ name: 'Larkmoor', latitude: 52.2, longitude: -1.2, country: 'United Kingdom', country_code: 'GB' }] }) });
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Larkmoor')).body).toHaveLength(1);
    const [url] = urlsOf(fetchMock);
    expect(url.searchParams.get('apikey')).toBe('om-test-key');
    await t.close();
  });
});

describe('home: the data relay (HOMEWICK_DATA_PROXY, Homewick Cloud)', () => {
  const RELAY = 'http://172.29.240.33:18394';
  let relayed: { url: URL; init: OutboundInit }[];

  /** Answer requests sent through the relay (the outbound transport), routing by hostname like `stubFetch`. */
  function stubRelay(routes: Record<string, Handler>) {
    relayed = [];
    setOutboundTransport(async (url, init) => {
      relayed.push({ url, init });
      const handler = routes[url.hostname];
      if (!handler) throw new Error('The proxy refused the connection (HTTP 403)');
      return handler(url);
    });
  }

  afterEach(() => {
    setOutboundTransport(null);
    vi.unstubAllEnvs();
  });

  const hostsRelayed = () => relayed.map((r) => r.url.hostname);

  it('sends the MET Norway forecast through the relay when set, never directly', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    await setUp();
    const direct = stubFetch({});
    stubRelay({ 'api.met.no': () => metResponse() });
    const w = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(w).toMatchObject({ available: true, fetchedAt: NOW });
    expect(direct).not.toHaveBeenCalled();
    expect(relayed).toHaveLength(1);
    expect(relayed[0].url.href).toBe('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=51.45&lon=-2.59');
    expect(relayed[0].init.proxy).toBe(RELAY);
    expect(relayed[0].init.headers?.['user-agent']).toMatch(/^Homewick\//);
  });

  it('on Homewick Cloud, sends the Open-Meteo forecast and place search through the relay', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    await setUp(NOW, OPEN_METEO_LICENSED, true);
    const direct = stubFetch({});
    stubRelay({
      'customer-api.open-meteo.com': () => json(winterForecast()),
      'customer-geocoding-api.open-meteo.com': () => json({ results: [{ name: 'Larkmoor', latitude: 52.2, longitude: -1.2, country: 'United Kingdom', country_code: 'GB' }] }),
    });
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.available).toBe(true);
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Larkmoor')).body).toHaveLength(1);
    expect(direct).not.toHaveBeenCalled();
    expect(hostsRelayed()).toEqual(['customer-api.open-meteo.com', 'customer-geocoding-api.open-meteo.com']);
    expect(relayed.every((r) => r.init.proxy === RELAY)).toBe(true);
  });

  it('sends postcode lookups, place search and bank holidays through the relay', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    await setUp();
    const direct = stubFetch({});
    stubRelay({
      'api.postcodes.io': () => json(postcodeFixture),
      'geocoding-api.open-meteo.com': () => json(placeSearchFixture),
      'www.gov.uk': () => json(bankHolidayFixture()),
    });
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=bs1%204dj')).body[0].name).toBe('BS1 4DJ, Bristol');
    expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Bristol')).body[0].name).toBe('Bristol, England, United Kingdom');
    expect((await t.api<Holiday[]>('GET', '/api/holidays?from=2026-12-01&to=2026-12-31')).body.map((h) => h.name)).toEqual(['Christmas Day', 'Boxing Day']);
    expect(direct).not.toHaveBeenCalled();
    expect(hostsRelayed()).toEqual(['api.postcodes.io', 'geocoding-api.open-meteo.com', 'www.gov.uk']);
    expect(relayed.every((r) => r.init.proxy === RELAY)).toBe(true);
  });

  it('gives built-in councils a fetch that goes through the relay', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    await setUp();
    const direct = stubFetch({});
    stubRelay({ 'bins.example-council.gov.uk': () => json({ ok: true }) });
    const res = await councilState(t.app).fetch('https://bins.example-council.gov.uk/api?uprn=1', { headers: { accept: 'application/json' } });
    expect(await res.json()).toEqual({ ok: true });
    expect(direct).not.toHaveBeenCalled();
    expect(relayed[0].init).toMatchObject({ proxy: RELAY, method: 'GET', headers: { accept: 'application/json' } });
  });

  it('connects directly, as before, when the variable is unset or not an http://host:port address', async () => {
    for (const value of [undefined, 'socks5://172.29.240.33:1080']) {
      if (value) vi.stubEnv('HOMEWICK_DATA_PROXY', value);
      await setUp();
      stubRelay({});
      const direct = stubFetch({ 'api.met.no': () => metResponse(), 'www.gov.uk': () => json(bankHolidayFixture()), 'api.postcodes.io': () => json(postcodeFixture), 'x.example-council.gov.uk': () => json({}) });
      expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.available).toBe(true);
      await t.api('GET', '/api/holidays?from=2026-12-01&to=2026-12-31');
      await t.api('GET', '/api/geocode?q=bs1%204dj');
      await councilState(t.app).fetch('https://x.example-council.gov.uk/');
      expect(urlsOf(direct).map((u) => u.hostname)).toEqual(['api.met.no', 'www.gov.uk', 'api.postcodes.io', 'x.example-council.gov.uk']);
      expect(relayed).toEqual([]);
      await t.close();
    }
  });
});

/* ─────────────────── Location: status, caching, saving, privacy ─────────────────── */

describe('home: location search with a status', () => {
  beforeEach(() => setUp());

  const lookup = async (q: string, cookie = t.deviceCookie) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/geocode/lookup?q=${encodeURIComponent(q)}`, headers: { cookie } });
    return { status: res.statusCode, body: res.json() as GeocodeOutcome };
  };
  const pc = { 'api.postcodes.io': () => json(postcodeFixture) };

  it('says ok with the places, and tells the kind of search', async () => {
    stubFetch(pc);
    const res = await lookup('BS1 4DJ');
    expect(res.body).toMatchObject({ status: 'ok', kind: 'postcode', message: '', results: [{ name: 'BS1 4DJ, Bristol' }] });
  });

  it('says no-match when the provider answers that nothing is there, and remembers that for a while only', async () => {
    const fetchMock = stubFetch({ 'api.postcodes.io': () => json({ status: 404, error: 'Invalid postcode' }, 404) });
    expect((await lookup('ZZ9 9ZZ')).body).toMatchObject({ status: 'no-match', results: [] });
    await lookup('zz9 9zz');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    advance(61 * 60_000);
    await lookup('ZZ9 9ZZ');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('says invalid, and sends nothing, for text that cannot be searched or is a street address', async () => {
    const fetchMock = stubFetch({ ...pc, 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    for (const q of ['b', '??', 'x'.repeat(101), '12 Acorn Road', '12 Acorn Road, BS1 4DJ', 'Flat 3 Acorn House', 'Acorn Road BS1 4DJ']) {
      expect((await lookup(q)).body, q).toMatchObject({ status: 'invalid', results: [] });
    }
    expect(fetchMock).not.toHaveBeenCalled();
    // The existing route still answers with an empty array.
    const old = await t.app.inject({ method: 'GET', url: '/api/geocode?q=12%20Acorn%20Road', headers: { cookie: t.deviceCookie } });
    expect(old.json()).toEqual([]);
  });

  it('says offline, timeout, throttled and unavailable apart, and never remembers them', async () => {
    const cases: [Handler, string][] = [
      [offline, 'offline'],
      [() => {
        throw new DOMException('timed out', 'TimeoutError');
      }, 'timeout'],
      [() => json({}, 429), 'throttled'],
      [() => json({}, 503), 'unavailable'],
      [() => new Response('<html>oops</html>', { status: 200 }), 'unavailable'],
    ];
    for (const [handler, status] of cases) {
      const fetchMock = stubFetch({ 'api.postcodes.io': handler });
      expect((await lookup('BS1 4DJ')).body, status).toMatchObject({ status, results: [] });
      expect((await lookup('BS1 4DJ')).body.status, status).toBe(status);
      expect(fetchMock, `${status} is asked again, not remembered`).toHaveBeenCalledTimes(2);
    }
    // And once it is back, the answer is a real one (the failures left nothing behind).
    stubFetch(pc);
    expect((await lookup('BS1 4DJ')).body.status).toBe('ok');
    // The array route is unchanged for the same failures.
    stubFetch({ 'api.postcodes.io': offline });
    advance(25 * 3_600_000);
    expect((await t.app.inject({ method: 'GET', url: '/api/geocode?q=BS1%204DJ', headers: { cookie: t.deviceCookie } })).json()).toEqual([]);
  });

  it('says disabled when the provider is switched off, does not remember that as "no match", and works again when it is back on', async () => {
    const fetchMock = stubFetch({ ...pc, 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io', { enabled: false })).status).toBe(200);
    expect((await lookup('BS1 4DJ')).body).toMatchObject({ status: 'disabled', kind: 'postcode', results: [] });
    expect((await lookup('Bristol')).body.status).toBe('ok'); // town search is a different provider
    expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['geocoding-api.open-meteo.com']);
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io', { enabled: true })).status).toBe(200);
    expect((await lookup('BS1 4DJ')).body.status).toBe('ok');
    // An answer already remembered is not served once its provider is switched off.
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io', { enabled: false })).status).toBe(200);
    expect((await lookup('BS1 4DJ')).body.status).toBe('disabled');
    expect((await t.app.inject({ method: 'GET', url: '/api/geocode?q=BS1%204DJ', headers: { cookie: t.deviceCookie } })).json()).toEqual([]);
  });

  it('says disabled for Northern Ireland postcodes without the licence, and for town search when every town search is switched off', async () => {
    const fetchMock = stubFetch({ ...pc, 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    expect((await lookup('BT1 1AA')).body).toMatchObject({ status: 'disabled', kind: 'postcode' });
    expect((await lookup('BT7')).body).toMatchObject({ status: 'disabled', kind: 'outcode' });
    expect(fetchMock).not.toHaveBeenCalled();
    await t.close();
    await setUp(NOW, {}, true);
    // Cloud has no Open-Meteo subscription, so its town search is the postcodes.io place list: switch that off and nothing is left.
    expect((await t.api('PATCH', '/api/admin/providers/postcodes-io-places', { enabled: false })).status).toBe(200);
    const cloud = await lookup('Bristol');
    expect(cloud.body).toMatchObject({ status: 'disabled', kind: 'place', results: [] });
    expect(cloud.body.message).toMatch(/postcode/i);
    expect((await lookup('BS1 4DJ')).body.status).toBe('ok'); // postcodes work on Cloud
    expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['api.postcodes.io']);
  });

  it('says throttled when a person asks too often, and cached answers stay free', async () => {
    stubFetch({ 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
    for (let i = 0; i < GEOCODE_RATE_LIMIT; i++) expect((await lookup(`place ${i}`)).body.status).toBe('ok');
    expect((await lookup('one too many')).body).toMatchObject({ status: 'throttled', retryAfterSeconds: 60 });
    expect((await lookup('place 3')).body.status).toBe('ok');
  });

  it('asks for sign-in once the household is set up', async () => {
    expect((await t.app.inject({ method: 'GET', url: '/api/geocode/lookup?q=Bristol' })).statusCode).toBe(401);
  });

  it('the first-run path keeps its own small cache and cannot poison or evict the household’s', async () => {
    await t.close();
    // A server nobody has set up yet.
    const fresh = await buildApp({ dbFile: ':memory:', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-geo-')), disableJobs: true });
    try {
      const fetchMock = stubFetch({ 'api.postcodes.io': () => json(postcodeFixture), 'geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
      const anonymous = (q: string) => fresh.inject({ method: 'GET', url: `/api/geocode/lookup?q=${encodeURIComponent(q)}`, remoteAddress: '203.0.113.9' });
      expect((await anonymous('BS1 4DJ')).json().status).toBe('ok');
      // Fill past the first-run cache: nothing stays beyond its own limit.
      for (let i = 0; i < 20; i++) await anonymous(`town ${i}`);
      const before = fetchMock.mock.calls.length;
      // Set the household up, then the same search from the household is asked afresh (the setup page wrote nothing to the shared cache).
      const setup = await fresh.inject({ method: 'POST', url: '/api/auth/setup', payload: { householdName: 'Test', member: { name: 'Alex', pin: TEST_PIN }, timezone: 'Europe/London' } });
      expect(setup.statusCode).toBe(200);
      const cookie = deviceOnly(cookieFrom(setup));
      const household = await fresh.inject({ method: 'GET', url: '/api/geocode/lookup?q=BS1%204DJ', headers: { cookie } });
      expect(household.json().status).toBe('ok');
      expect(fetchMock.mock.calls.length).toBe(before + 1);
    } finally {
      await fresh.close();
    }
  });
});

describe('home: saving a location', () => {
  beforeEach(() => setUp());
  const patch = (body: unknown) => t.api('PATCH', '/api/settings', body);

  it('refuses one coordinate on its own, or a bad one, and keeps what was saved', async () => {
    expect((await patch({ latitude: 51.5 })).status).toBe(400);
    expect((await patch({ longitude: -2.5 })).status).toBe(400);
    expect((await patch({ latitude: 51.5, longitude: null })).status).toBe(400);
    expect((await patch({ latitude: null, longitude: -2.5 })).status).toBe(400);
    expect((await patch({ latitude: 91, longitude: 0 })).status).toBe(400);
    expect((await patch({ latitude: 0, longitude: 181 })).status).toBe(400);
    expect((await patch({ latitude: 'x', longitude: 0 })).status).toBe(400);
    const s = (await t.api<{ latitude: number; longitude: number; locationName: string }>('GET', '/api/settings')).body;
    expect(s).toMatchObject({ latitude: 51.4545, longitude: -2.5879, locationName: 'Bristol' });
  });

  it('accepts zero, accepts both together, and lets both be cleared together', async () => {
    expect((await patch({ locationName: 'Null Island', latitude: 0, longitude: 0 })).body).toMatchObject({ latitude: 0, longitude: 0, locationName: 'Null Island' });
    expect((await patch({ locationName: 'Cardiff', latitude: 51.48, longitude: -3.18 })).status).toBe(200);
    expect((await patch({ latitude: null, longitude: null })).body).toMatchObject({ latitude: null, longitude: null });
    // Other settings are not held up by a position they do not mention.
    expect((await patch({ postcode: 'BS1 4DJ' })).status).toBe(200);
  });

  it('refuses a half position at setup and creates nobody', async () => {
    await t.close();
    const fresh = await buildApp({ dbFile: ':memory:', dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-geo-')), disableJobs: true });
    try {
      const body = { householdName: 'Test', member: { name: 'Alex', pin: TEST_PIN } };
      const half = await fresh.inject({ method: 'POST', url: '/api/auth/setup', payload: { ...body, locationName: 'Bristol', latitude: 51.4 } });
      expect(half.statusCode).toBe(400);
      // Nothing was created, so setup can still be done.
      const status = await fresh.inject({ method: 'GET', url: '/api/auth/status' });
      expect(status.json().setupComplete).toBe(false);
      expect((await fresh.inject({ method: 'POST', url: '/api/auth/setup', payload: { ...body, locationName: 'Bristol', latitude: 51.4, longitude: -2.6 } })).statusCode).toBe(200);
    } finally {
      await fresh.close();
    }
  });
});

describe('home: the forecast follows the saved location', () => {
  beforeEach(() => setUp());
  const patch = (body: unknown) => t.api('PATCH', '/api/settings', body);

  it('saves a location while the forecast is down, and never shows the old place’s forecast under the new name', async () => {
    stubFetch({ 'api.met.no': () => metResponse() });
    const bristol = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(bristol).toMatchObject({ available: true, locationName: 'Bristol' });

    stubFetch({ 'api.met.no': offline });
    const saved = await patch({ locationName: 'Edinburgh', latitude: 55.9533, longitude: -3.1883 });
    expect(saved.status).toBe(200);
    const edinburgh = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(edinburgh).toMatchObject({ available: false, locationName: 'Edinburgh', current: null, daily: [], hourly: [] });

    // Back to the first place during the outage: ITS last forecast, still with the time it was fetched.
    await patch({ locationName: 'Bristol', latitude: 51.4545, longitude: -2.5879 });
    advance(3 * 3_600_000);
    const again = (await t.api<WeatherForecast>('GET', '/api/weather')).body;
    expect(again.locationName).toBe('Bristol');
    expect(again.fetchedAt).toBe(bristol.fetchedAt);
  });

  it('asks for the new place as soon as it is saved, and tells connected devices to refresh', async () => {
    const fetchMock = stubFetch({ 'api.met.no': () => metResponse() });
    await t.api('GET', '/api/weather');
    const publish = vi.spyOn(t.app.bus, 'publish');
    await patch({ locationName: 'Edinburgh', latitude: 55.9533, longitude: -3.1883 });
    await t.api('GET', '/api/weather');
    const lastUrl = urlsOf(fetchMock).at(-1)!;
    expect(lastUrl.searchParams.get('lat')).toBe('55.95');
    expect(lastUrl.searchParams.get('lon')).toBe('-3.19');
    expect(publish.mock.calls.map((c) => c[0])).toContain('weather');
  });

  it('needs no council helper and works on the Free edition', async () => {
    await t.close();
    await setUp(NOW, {});
    t = await createTestApp({ edition: 'free' });
    const fetchMock = stubFetch({ 'api.met.no': () => metResponse() });
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body.available).toBe(true);
    expect((await patch({ locationName: 'Edinburgh', latitude: 55.9533, longitude: -3.1883 })).status).toBe(200);
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body).toMatchObject({ available: true, locationName: 'Edinburgh' });
    // Only the forecast was asked for: no council, address or property request of any kind.
    expect(new Set(urlsOf(fetchMock).map((u) => u.hostname))).toEqual(new Set(['api.met.no']));
    // And the location code itself has no council in it.
    const source = fs.readFileSync(new URL('./geocode.ts', import.meta.url), 'utf8') + fs.readFileSync(new URL('./weather.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/council|uprn/i);
  });
});

describe('home: diagnostics name the step and leave out what is private', () => {
  beforeEach(() => setUp());

  it('logs and reports a failed search without the postcode, address or reply', async () => {
    const lines: string[] = [];
    const reports: unknown[] = [];
    const health = t.app.services.health!;
    const report = health.report.bind(health);
    health.report = (name, state) => {
      reports.push(state);
      report(name, state);
    };
    const spy = vi.spyOn(t.app.log, 'warn').mockImplementation(((...args: unknown[]) => void lines.push(JSON.stringify(args))) as never);
    // An error that carries the whole address, as some network libraries' do.
    stubFetch({
      'api.postcodes.io': () => {
        throw Object.assign(new TypeError('request to https://api.postcodes.io/postcodes/BS14DJ?lat=51.451327&lon=-2.597927 failed'), { cause: { code: 'ECONNRESET', message: 'secret reply 51.451327' } });
      },
    });
    const res = await t.app.inject({ method: 'GET', url: '/api/geocode/lookup?q=BS1%204DJ', headers: { cookie: t.deviceCookie } });
    expect(res.json().status).toBe('offline');
    expect(reports.length).toBeGreaterThan(0);
    const everything = lines.join('\n') + JSON.stringify(reports) + res.body;
    expect(lines.join('')).toContain('postcode lookup');
    for (const secret of ['BS14DJ', 'BS1 4DJ', '51.451327', '-2.597927', 'secret reply', 'api.postcodes.io/postcodes']) expect(everything).not.toContain(secret);
    spy.mockRestore();
  });

  it('scrubs addresses, postcodes, coordinates, long numbers and keys from any message', () => {
    const text = scrub('GET https://x.example/a?postcode=BS1+4DJ&apikey=abc123 failed for BS1 4DJ at 51.4545,-2.5879 property 100012345678 token=zzz');
    for (const secret of ['https://', 'BS1 4DJ', '51.4545', '-2.5879', '100012345678', 'abc123', 'zzz']) expect(text).not.toContain(secret);
    expect(text).toContain('failed');
  });
});

/* ──────────────── Town search from the postcodes.io place list ──────────────── */

describe('home: town search with the postcodes.io place list', () => {
  const RELAY = 'http://172.29.240.33:18394';
  const places = (rows: unknown[] | null) => ({ 'api.postcodes.io': () => json(placesFixture(rows)) });
  const lookup = async (q: string) => {
    const res = await t.app.inject({ method: 'GET', url: `/api/geocode/lookup?q=${encodeURIComponent(q)}`, headers: { cookie: t.deviceCookie } });
    return res.json() as GeocodeOutcome;
  };
  const newports = [
    placeRow('Newport', 'Hamlet', 'Shropshire', 'West Midlands', 'England', 52.77, -2.37),
    placeRow('Newport', 'City', 'Newport - Casnewydd', 'Wales', 'Wales', 51.5842, -2.9977),
    placeRow('Newport Road', 'Named Road', 'Cardiff', 'Wales', 'Wales', 51.48, -3.16),
    placeRow('Newport', 'Town', 'Isle of Wight', 'South East', 'England', 50.7, -1.29),
    placeRow('Newport Pagnell', 'Town', 'Milton Keynes', 'South East', 'England', 52.0867, -0.7236),
    placeRow('Newport', 'Town', 'Shropshire', 'West Midlands', 'England', 52.7681, -2.3779),
  ];

  afterEach(() => {
    setOutboundTransport(null);
    vi.unstubAllEnvs();
  });

  describe('on Homewick Cloud (no Open-Meteo subscription)', () => {
    beforeEach(() => setUp(NOW, {}, true));

    it('searches the place list, never the free Open-Meteo host, and reads naturally, told apart and sorted', async () => {
      const fetchMock = stubFetch({ ...places(newports), 'geocoding-api.open-meteo.com': () => json(placeSearchFixture), 'customer-geocoding-api.open-meteo.com': () => json(placeSearchFixture) });
      const out = await lookup('Newport');
      expect(out).toMatchObject({ status: 'ok', kind: 'place', message: '' });
      // Exact name first, then cities and towns before the hamlet; the road is not a place; two rows that read the same are offered once.
      expect(out.results.map((r) => r.name)).toEqual(['Newport, Wales', 'Newport, Isle of Wight', 'Newport, Shropshire', 'Newport Pagnell, Milton Keynes']);
      const url = urlsOf(fetchMock)[0];
      expect(url.origin + url.pathname).toBe('https://api.postcodes.io/places');
      expect(url.searchParams.get('q')).toBe('Newport');
      expect(url.searchParams.get('limit')).toBe('20');
      expect(urlsOf(fetchMock).every((u) => u.hostname === 'api.postcodes.io')).toBe(true);
      expect(out.results.length).toBeLessThanOrEqual(6);
      for (const r of out.results) expect(`${r.latitude}`.split('.')[1]?.length ?? 0).toBeLessThanOrEqual(4);
    });

    it('tells two same-named places apart with the country or the next area, and keeps "Poulton-le-Fylde, Lancashire" simple', async () => {
      stubFetch(places([placeRow('Poulton-le-Fylde', 'Town', 'Lancashire', 'North West', 'England', 53.8484, -2.9941), placeRow('Poulton', 'Village', 'Cheshire West and Chester', 'North West', 'England', 53.03, -2.9)]));
      expect((await lookup('Poulton')).results.map((r) => r.name)).toEqual(['Poulton, Cheshire West and Chester', 'Poulton-le-Fylde, Lancashire']);
      stubFetch(places([placeRow('Newport', 'Town', 'Isle of Wight', 'South East', 'England', 50.7, -1.29), placeRow('Newport', 'City', 'Newport - Casnewydd', 'Wales', 'Wales', 51.5842, -2.9977)]));
      expect((await lookup('Newport city')).results.map((r) => r.name)).toEqual(['Newport, Wales', 'Newport, Isle of Wight']);
    });

    it('says no-match (Great Britain only, enter by hand) and remembers it for a while; says ok and remembers that', async () => {
      const fetchMock = stubFetch(places(null));
      const miss = await lookup('Belfast');
      expect(miss).toMatchObject({ status: 'no-match', kind: 'place', results: [] });
      expect(miss.message).toMatch(/Great Britain/);
      expect(miss.message).toMatch(/by hand/);
      await lookup('belfast');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      advance(61 * 60_000);
      await lookup('Belfast');
      expect(fetchMock).toHaveBeenCalledTimes(2);

      stubFetch(places([placeRow('Cardiff', 'City', 'Cardiff', 'Wales', 'Wales', 51.48, -3.18)]));
      expect((await lookup('Cardiff')).results).toEqual([{ name: 'Cardiff, Wales', latitude: 51.48, longitude: -3.18 }]);
      const again = stubFetch({});
      expect((await lookup('cardiff')).status).toBe('ok');
      expect(again).not.toHaveBeenCalled();
    });

    it('keeps the typed statuses apart and never remembers a failure', async () => {
      const cases: [Handler, string][] = [
        [offline, 'offline'],
        [() => {
          throw new DOMException('timed out', 'TimeoutError');
        }, 'timeout'],
        [() => json({}, 429), 'throttled'],
        [() => json({}, 503), 'unavailable'],
      ];
      for (const [handler, status] of cases) {
        const fetchMock = stubFetch({ 'api.postcodes.io': handler });
        expect(await lookup('Cardiff'), status).toMatchObject({ status, results: [] });
        await lookup('Cardiff');
        expect(fetchMock, status).toHaveBeenCalledTimes(2);
      }
    });

    it('sends nothing for street details, and a switched-off place list says disabled and sends nothing', async () => {
      const fetchMock = stubFetch(places([placeRow('Cardiff', 'City', 'Cardiff', 'Wales', 'Wales', 51.48, -3.18)]));
      for (const q of ['12 Acorn Road', 'Flat 3 Acorn House', '12 Acorn Road, BS1 4DJ']) expect((await lookup(q)).status, q).toBe('invalid');
      expect(fetchMock).not.toHaveBeenCalled();
      // The legacy route still answers with an array.
      const old = await t.app.inject({ method: 'GET', url: '/api/geocode?q=Cardiff', headers: { cookie: t.deviceCookie } });
      expect(old.json()).toEqual([{ name: 'Cardiff, Wales', latitude: 51.48, longitude: -3.18 }]);
      expect((await t.api('PATCH', '/api/admin/providers/postcodes-io-places', { enabled: false })).status).toBe(200);
      expect((await lookup('Bristol')).status).toBe('disabled');
      // An answer already remembered is not served once its provider is off.
      expect((await lookup('Cardiff')).status).toBe('disabled');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('never logs or reports what was typed when the search fails', async () => {
      const lines: string[] = [];
      const spy = vi.spyOn(t.app.log, 'warn').mockImplementation(((...args: unknown[]) => void lines.push(JSON.stringify(args))) as never);
      stubFetch({
        'api.postcodes.io': () => {
          throw Object.assign(new TypeError('request to https://api.postcodes.io/places?q=Zzyzxville&limit=20 failed'), { cause: { code: 'ECONNRESET' } });
        },
      });
      const out = await lookup('Zzyzxville');
      expect(out.status).toBe('offline');
      const everything = lines.join('\n') + JSON.stringify(out);
      expect(lines.join('')).toContain('town search');
      expect(everything).not.toContain('Zzyzxville');
      spy.mockRestore();
    });

    it('sends the place search through the relay when HOMEWICK_DATA_PROXY is set', async () => {
      await t.close();
      vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
      await setUp(NOW, {}, true);
      const direct = stubFetch({});
      const relayed: { url: URL; proxy?: string }[] = [];
      setOutboundTransport(async (url, init) => {
        relayed.push({ url, proxy: init.proxy });
        if (url.hostname !== 'api.postcodes.io') throw new Error('The proxy refused the connection (HTTP 403)');
        return json(placesFixture([placeRow('Cardiff', 'City', 'Cardiff', 'Wales', 'Wales', 51.48, -3.18)]));
      });
      expect((await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Cardiff')).body).toHaveLength(1);
      expect(direct).not.toHaveBeenCalled();
      expect(relayed.map((r) => `${r.url.hostname}${r.url.pathname}`)).toEqual(['api.postcodes.io/places']);
      expect(relayed[0].proxy).toBe(RELAY);
    });
  });

  describe('on a self-hosted, non-commercial server', () => {
    beforeEach(() => setUp());

    it('asks Open-Meteo first and does not touch the place list when it finds something', async () => {
      const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json(placeSearchFixture), ...places([placeRow('Bristol', 'City', 'Bristol', 'South West', 'England', 51.45, -2.59)]) });
      expect((await lookup('Bristol')).results[0].name).toBe('Bristol, England, United Kingdom');
      expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['geocoding-api.open-meteo.com']);
    });

    it('falls back to the place list only when Open-Meteo finds nothing for a household in Great Britain', async () => {
      const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.3 }), ...places([placeRow('Tiny Hamlet', 'Hamlet', 'Powys', 'Wales', 'Wales', 52.3, -3.4)]) });
      expect(await lookup('Tiny Hamlet')).toMatchObject({ status: 'ok', results: [{ name: 'Tiny Hamlet, Powys' }] });
      expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['geocoding-api.open-meteo.com', 'api.postcodes.io']);

      // A household elsewhere keeps Open-Meteo's answer alone: no place list, no GB results.
      expect((await t.api('PATCH', '/api/settings', { country: 'US' })).status).toBe(200);
      const other = stubFetch({ 'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.3 }), ...places([placeRow('Tiny Hamlet', 'Hamlet', 'Powys', 'Wales', 'Wales', 52.3, -3.4)]) });
      expect(await lookup('Other Hamlet')).toMatchObject({ status: 'no-match' });
      expect(urlsOf(other).map((u) => u.hostname)).toEqual(['geocoding-api.open-meteo.com']);
    });

    it('keeps Open-Meteo’s "no match" when the fallback fails, without remembering it', async () => {
      const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.3 }), 'api.postcodes.io': offline });
      expect(await lookup('Nowhereville')).toMatchObject({ status: 'no-match' });
      await lookup('Nowhereville');
      expect(fetchMock).toHaveBeenCalledTimes(4);
    });

    it('does not use the place list at all when it is switched off', async () => {
      expect((await t.api('PATCH', '/api/admin/providers/postcodes-io-places', { enabled: false })).status).toBe(200);
      const fetchMock = stubFetch({ 'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.3 }), ...places([placeRow('Tiny Hamlet', 'Hamlet', 'Powys', 'Wales', 'Wales', 52.3, -3.4)]) });
      expect((await lookup('Tiny Hamlet')).status).toBe('no-match');
      expect(urlsOf(fetchMock).map((u) => u.hostname)).toEqual(['geocoding-api.open-meteo.com']);
    });
  });
});

/* ───────────── Weather and location stand on their own ───────────── */

describe('home: weather and location need no council', () => {
  const places = { 'api.postcodes.io': (u: URL) => (u.pathname === '/places' ? json(placesFixture([placeRow('Cardiff', 'City', 'Cardiff', 'Wales', 'Wales', 51.48, -3.18)])) : json(postcodeFixture)) };
  const patch = (body: unknown) => t.api('PATCH', '/api/settings', body);

  async function saveAndShow(how: 'town' | 'postcode' | 'typed') {
    const fetchMock = stubFetch({ ...places, 'geocoding-api.open-meteo.com': () => json({ generationtime_ms: 0.2 }), 'api.met.no': () => metResponse() });
    let place: { name: string; latitude: number; longitude: number };
    if (how === 'town') place = (await t.api<GeocodeResult[]>('GET', '/api/geocode?q=Cardiff')).body[0];
    else if (how === 'postcode') place = (await t.api<GeocodeResult[]>('GET', '/api/geocode?q=BS1%204DJ')).body[0];
    else place = { name: 'Home', latitude: 53.5, longitude: -2.25 };
    expect(place).toBeTruthy();
    expect((await patch({ locationName: place.name, latitude: place.latitude, longitude: place.longitude })).status).toBe(200);
    // What the wall display reads: the same forecast, for this place. It is named without any postcode.
    const forecast = (await as(await displayCookie(), 'GET', '/api/weather')).body as WeatherForecast;
    expect(forecast).toMatchObject({ available: true, locationName: place.name.replace('BS1 4DJ, ', '') });
    expect(forecast.daily.length).toBeGreaterThan(0);
    const asked = urlsOf(fetchMock).filter((u) => u.hostname === 'api.met.no').at(-1)!;
    expect(Number(asked.searchParams.get('lat'))).toBeCloseTo(place.latitude, 1);
    expect(Number(asked.searchParams.get('lon'))).toBeCloseTo(place.longitude, 1);
    // Nothing about a council, address or property was asked for.
    expect(urlsOf(fetchMock).every((u) => ['api.met.no', 'api.postcodes.io', 'geocoding-api.open-meteo.com'].includes(u.hostname))).toBe(true);
  }

  describe.each([
    ['Homewick Cloud', true],
    ['a self-hosted server', false],
  ])('on %s', (_name, cloud) => {
    beforeEach(() => setUp(NOW, {}, cloud));

    // On self-hosted the town search asks Open-Meteo first (it finds nothing here) and then the place list.
    it.each(['town', 'postcode', 'typed'] as const)('saves a location found by %s with no council connection, and the wall display gets its forecast', async (how) => {
      expect((await t.api('PUT', '/api/bins/council', { councilId: 'not-a-supported-council' })).status).toBe(400);
      expect((await t.api<{ connection: unknown }>('GET', '/api/bins/council')).body.connection).toBeNull();
      await saveAndShow(how);
    });
  });

  describe('with no council helper, an unsupported council and on the Free edition', () => {
    it('still saves a location and shows the weather', async () => {
      await setUp();
      await t.close();
      t = await createTestApp({ edition: 'free' });
      // No council helper is installed, and a council that is not in the list cannot be connected.
      expect((await t.api('PUT', '/api/bins/council', { councilId: 'not-a-supported-council' })).status).toBe(403); // not part of the Free edition
      expect((await t.api<{ connection?: unknown }>('GET', '/api/bins/council')).body.connection ?? null).toBeNull();
      await saveAndShow('town');
      await saveAndShow('typed');
    });
  });

  it('saves the location while the forecast provider is down, then shows the forecast once it is back', async () => {
    await setUp();
    stubFetch({ ...places, 'api.met.no': offline });
    const place = (await t.api<GeocodeResult[]>('GET', '/api/geocode?q=BS1%204DJ')).body[0];
    expect((await patch({ locationName: place.name, latitude: place.latitude, longitude: place.longitude })).status).toBe(200);
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body).toMatchObject({ available: false, locationName: place.name });
    expect((await t.api<{ latitude: number }>('GET', '/api/settings')).body.latitude).toBeCloseTo(place.latitude, 4);
    stubFetch({ 'api.met.no': () => metResponse() });
    advance(31 * MINUTE);
    expect((await t.api<WeatherForecast>('GET', '/api/weather')).body).toMatchObject({ available: true, locationName: place.name });
  });
});
