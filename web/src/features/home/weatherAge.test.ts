import { describe, expect, it } from 'vitest';
import type { WeatherForecast } from '@homewick/shared';
import { displayableForecast, staleForecastNote } from './weatherAge';

const clock = (d: Date) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
const local = (s: string) => new Date(s); // no offset: local time, like the household's clock
const forecast = (over: Partial<WeatherForecast>): WeatherForecast => ({
  available: true,
  locationName: 'Blackpool',
  units: 'metric',
  fetchedAt: local('2026-12-15T14:15:00').toISOString(),
  current: null,
  hourly: [],
  daily: [],
  ...over,
});

describe('staleForecastNote', () => {
  it('says nothing for an up-to-date forecast', () => {
    expect(staleForecastNote(forecast({ stale: undefined }), local('2026-12-15T15:00:00'), clock)).toBeNull();
    expect(staleForecastNote(undefined, local('2026-12-15T15:00:00'), clock)).toBeNull();
    expect(staleForecastNote(forecast({ stale: true, fetchedAt: null }), local('2026-12-15T15:00:00'), clock)).toBeNull();
  });

  it('says when a stale forecast is from: the time today, the weekday this week, the date before that', () => {
    const stale = forecast({ stale: true });
    expect(staleForecastNote(stale, local('2026-12-15T18:30:00'), clock)).toBe('Forecast from 14:15 — couldn’t update');
    expect(staleForecastNote(stale, local('2026-12-16T09:00:00'), clock)).toBe('Forecast from Tue 14:15 — couldn’t update');
    expect(staleForecastNote(stale, local('2026-12-23T09:00:00'), clock)).toBe('Forecast from 15 Dec 14:15 — couldn’t update');
  });

  it('counts days by the calendar it is given, not the device’s own', () => {
    const stale = forecast({ stale: true });
    // A wall display set to another zone: for the household the forecast is from the day before.
    const householdDay = (d: Date) => (d.getTime() === local('2026-12-15T14:15:00').getTime() ? '2026-12-14' : '2026-12-15');
    expect(staleForecastNote(stale, local('2026-12-15T18:30:00'), clock, householdDay)).toBe('Forecast from Mon 14:15 — couldn’t update');
  });

  it('says only since when it could not update, once the forecast is too old to show', () => {
    const gone = forecast({ available: false, stale: true });
    expect(staleForecastNote(gone, local('2026-12-20T09:00:00'), clock)).toBe('Couldn’t update the forecast since Tue 14:15');
  });
});

describe('displayableForecast (the wall display)', () => {
  const now = { temperature: 9, feelsLike: 7, condition: 'cloudy', summary: 'Cloudy', isDay: true } as unknown as NonNullable<WeatherForecast['current']>;

  it('shows an up-to-date forecast, and nothing when there is none', () => {
    expect(displayableForecast(forecast({ current: now }))).not.toBeNull();
    expect(displayableForecast(undefined)).toBeNull();
    expect(displayableForecast(forecast({ available: false, fetchedAt: null }))).toBeNull();
    expect(displayableForecast(forecast({ current: null }))).toBeNull();
  });

  it('keeps a stale forecast with no "now", for its days and its note', () => {
    expect(displayableForecast(forecast({ stale: true }))).not.toBeNull();
  });

  it('keeps a forecast too old to show at all, so the screen can say since when it could not update', () => {
    const gone = displayableForecast(forecast({ available: false, stale: true }));
    expect(gone).not.toBeNull();
    expect(staleForecastNote(gone, local('2026-12-20T09:00:00'), clock)).toBe('Couldn’t update the forecast since Tue 14:15');
  });
});
