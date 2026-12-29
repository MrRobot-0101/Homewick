import { useId, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, ChevronDown, CloudOff, MapPin, Sunrise, Sunset, Umbrella } from 'lucide-react';
import clsx from 'clsx';
import type { WeatherCondition, WeatherForecast, WeatherHour } from '@homewick/shared';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Card, IconButton } from '../../ui';
import { Skeleton } from './parts';
import { isoDate } from './time';
import { WeatherIcon, isWet, weatherTone } from './WeatherIcon';
import { SimulatedTag } from '../demo';
import { WeatherCredit } from '../../ui/WeatherCredit';
import { staleForecastNote } from './weatherAge';

const HOURS_SHOWN = 12;
const deg = (n: number) => `${Math.round(n)}°`;

function wetWord(condition: WeatherCondition): string {
  if (condition === 'snow') return 'Snow';
  if (condition === 'sleet') return 'Sleet';
  if (condition === 'thunder') return 'Thunderstorms';
  if (condition === 'drizzle') return 'Drizzle';
  return 'Rain';
}

/** One plain sentence about the next change worth planning around, or null when nothing changes. */
function outlook(wetNow: boolean, hours: WeatherHour[], clock: (d: string) => string): string | null {
  const later = hours.slice(1);
  if (!wetNow) {
    const next = later.find((h) => isWet(h.condition) && (h.precipitationChance === null || h.precipitationChance >= 40));
    return next ? `${wetWord(next.condition)} likely from around ${clock(next.time)}` : null;
  }
  const dry = later.find((h) => !isWet(h.condition) && (h.precipitationChance === null || h.precipitationChance < 40));
  return dry ? `Should ease off around ${clock(dry.time)}` : null;
}

function WeatherSkeleton() {
  return (
    <Card className="home-weather" padded={false}>
      <div className="home-weather__now" role="status" aria-label="Loading the weather">
        <div className="home-weather__current">
          <Skeleton width={56} height={56} radius="50%" />
          <Skeleton width={72} height={44} />
          <div className="home-weather__words">
            <Skeleton width={110} height={16} />
            <Skeleton width={80} height={12} />
          </div>
        </div>
        <Skeleton width="70%" height={14} />
      </div>
      <div className="home-weather__hours home-weather__hours--skeleton" aria-hidden>
        {Array.from({ length: 7 }, (_, i) => (
          <Skeleton key={i} width={44} height={76} radius="var(--radius-md)" />
        ))}
      </div>
    </Card>
  );
}

/** Now, today's range and the next twelve hours. Hides itself when there is nothing trustworthy to show. */
export function WeatherStrip({ now }: { now: Date }) {
  const { isAdmin } = useAuth();
  const fmt = useTimeFormatter();
  const settings = useSettings();
  // Phones show the current conditions in one row; the rest opens on request (wider screens always show it all).
  const [open, setOpen] = useState(false);
  const moreId = useId();
  const q = useQuery({
    queryKey: ['weather', 'home'],
    queryFn: () => api.get<WeatherForecast>('/api/weather'),
    staleTime: 10 * 60_000,
    refetchInterval: 15 * 60_000,
  });

  if (q.isPending) return <WeatherSkeleton />;
  const forecast = q.data;
  if (!forecast) return null;
  const staleNote = staleForecastNote(forecast, now, fmt);
  // A reply written for the place that was set before this one (a late answer, or another device still catching up):
  // never shown under the new name. The forecast is asked for again as soon as the settings say the place changed.
  if (settings && forecast.locationName !== settings.locationName) return <WeatherSkeleton />;

  if (!forecast.available) {
    // A location is set but the forecast could not be fetched: say so quietly rather than asking for a location again.
    if (settings && settings.latitude != null && settings.longitude != null) {
      return (
        <div className="home-nudge" role="status">
          <span className="home-nudge__icon">
            <CloudOff size={20} aria-hidden />
          </span>
          <span className="home-nudge__text">
            <strong>{staleNote ?? (forecast.locationName ? `No forecast for ${forecast.locationName} right now` : 'No forecast right now')}</strong>
          </span>
        </div>
      );
    }
    if (!isAdmin || !settings) return null;
    return (
      <Link to="/settings/household" className="home-nudge">
        <span className="home-nudge__icon">
          <MapPin size={20} aria-hidden />
        </span>
        <span className="home-nudge__text">
          <strong>Set your location for the weather</strong>
        </span>
      </Link>
    );
  }

  // "14:00" stays as it is; "2:00 pm" tightens to "2 pm" so the hourly row stays compact.
  const clock = (d: string) => {
    const t = fmt(d).trim();
    return /[ap]m$/i.test(t) ? t.replace(':00', '') : t;
  };
  const hourStart = new Date(now).setMinutes(0, 0, 0);
  const allHours = Array.isArray(forecast.hourly) ? forecast.hourly : [];
  const upcoming = allHours.filter((h) => new Date(h.time).getTime() >= hourStart);
  const hours = (upcoming.length ? upcoming : allHours).slice(0, HOURS_SHOWN);

  const current = forecast.current;
  const today = isoDate(now);
  const days = Array.isArray(forecast.daily) ? forecast.daily : [];
  const day = days.find((d) => d.date === today) ?? days[0];
  const tomorrow = day ? days[days.indexOf(day) + 1] : undefined;
  // Late at night the forecast may start at tomorrow: its figures are never shown as today's.
  const todays = day?.date === today ? day : undefined;

  // Fall back to the first hour when the provider gave no "current" block.
  const head = current
    ? { temperature: current.temperature, condition: current.condition, isDay: current.isDay, summary: current.summary, feelsLike: current.feelsLike as number | null }
    : hours[0]
      ? { temperature: hours[0].temperature, condition: hours[0].condition, isDay: hours[0].isDay, summary: day?.summary ?? '', feelsLike: null }
      : null;
  if (!head) return null;

  const tone = weatherTone(head.condition, head.isDay);
  const hint = outlook(isWet(head.condition), hours, clock);

  let sun: { rising: boolean; time: string } | null = null;
  if (day?.sunset && new Date(day.sunset).getTime() > now.getTime()) {
    sun = day.sunrise && new Date(day.sunrise).getTime() > now.getTime() ? { rising: true, time: day.sunrise } : { rising: false, time: day.sunset };
  } else if (tomorrow?.sunrise) {
    sun = { rising: true, time: tomorrow.sunrise };
  }


  const showFeels = head.feelsLike !== null && Math.round(head.feelsLike) !== Math.round(head.temperature);

  return (
    <Card className={clsx('home-weather', `home-weather--${tone}`, open && 'is-open')} padded={false}>
      <div className="home-weather__now">
        <div className="home-weather__current">
          <WeatherIcon condition={head.condition} isDay={head.isDay} size={52} />
          <span className="home-weather__temp tabular">
            {Math.round(head.temperature)}
            <span className="home-weather__deg">°</span>
          </span>
          <div className="home-weather__words">
            <strong className="home-weather__summary">{head.summary}</strong>
            <span className="home-weather__sub">
              {showFeels && (
                <span className="home-weather__feels">
                  Feels like {deg(head.feelsLike as number)}
                  {forecast.locationName && ' · '}
                </span>
              )}
              {forecast.locationName}
              <SimulatedTag title="A made-up forecast for the demo." />
            </span>
            {staleNote && <span className="home-weather__stale">{staleNote}</span>}
            {todays && (
              <span className="home-weather__brief tabular">
                High {deg(todays.tempMax)} · Low {deg(todays.tempMin)}{todays.precipitationChance !== null && ` · Rain ${Math.round(todays.precipitationChance)}%`}
              </span>
            )}
          </div>
          <IconButton
            label={open ? 'Hide the hourly forecast' : 'Show the hourly forecast'}
            className="home-weather__toggle"
            aria-expanded={open}
            aria-controls={`${moreId}-now ${moreId}-hours`}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronDown size={20} aria-hidden />
          </IconButton>
        </div>

        <div className="home-weather__more" id={`${moreId}-now`}>
          {(todays || sun) && (
            <ul className="home-weather__stats">
              {todays && (
                <li title="Today’s high and low">
                  <ArrowUp size={14} aria-hidden />
                  <span className="tabular">
                    <span className="sr-only">High </span>
                    {deg(todays.tempMax)}
                  </span>
                  <ArrowDown size={14} aria-hidden />
                  <span className="tabular">
                    <span className="sr-only">Low </span>
                    {deg(todays.tempMin)}
                  </span>
                </li>
              )}
              {todays && todays.precipitationChance !== null && (
                <li title="Chance of rain today">
                  <Umbrella size={14} aria-hidden />
                  <span className="tabular">{Math.round(todays.precipitationChance)}%</span>
                  <span className="sr-only"> chance of rain</span>
                </li>
              )}
              {sun && (
                <li title={sun.rising ? 'Sunrise' : 'Sunset'}>
                  {sun.rising ? <Sunrise size={14} aria-hidden /> : <Sunset size={14} aria-hidden />}
                  <span className="sr-only">{sun.rising ? 'Sunrise ' : 'Sunset '}</span>
                  <span className="tabular">{fmt(sun.time).trim()}</span>
                </li>
              )}
            </ul>
          )}

          {hint && <p className="home-weather__hint">{hint}</p>}
          <WeatherCredit forecast={forecast} className="home-weather__credit" />
        </div>
      </div>

      {hours.length > 1 && (
        <ol className="home-weather__hours" id={`${moreId}-hours`} aria-label="Next 12 hours" tabIndex={0}>
          {hours.map((h, i) => {
            const chance = h.precipitationChance === null ? null : Math.round(h.precipitationChance);
            return (
              <li key={h.time} className={clsx('home-hour', i === 0 && 'is-now')}>
                <span className="home-hour__time">{i === 0 ? 'Now' : clock(h.time)}</span>
                <WeatherIcon condition={h.condition} isDay={h.isDay} size={22} label={h.condition.replace('-', ' ')} />
                <span className="home-hour__temp tabular">{deg(h.temperature)}</span>
                <span className={clsx('home-hour__rain tabular', chance !== null && chance < 20 && 'is-dry')}>{chance !== null && chance >= 20 ? `${chance}%` : '–'}</span>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
