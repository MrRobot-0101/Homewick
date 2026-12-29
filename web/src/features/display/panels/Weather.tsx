import { format, parseISO } from 'date-fns';
import { Droplets, Umbrella } from 'lucide-react';
import clsx from 'clsx';
import type { WeatherForecast, WeatherHour } from '@homewick/shared';
import { useTimeFormatter } from '../../../lib/hooks';
import { dayAt, useClock, useToday, useZone } from '../time';
import { WeatherIcon, WET } from '../WeatherIcon';
import { SimulatedTag } from '../../demo';
import { WeatherCredit } from '../../../ui/WeatherCredit';
import { staleForecastNote } from '../../home/weatherAge';

const deg = (n: number): string => `${Math.round(n)}°`;

/** One plain sentence about rain over the next few hours. */
function rainOutlook(forecast: WeatherForecast, hourMs: number, fmt: (d: Date | string) => string): { text: string; wet: boolean } {
  const now = forecast.current;
  const hours: WeatherHour[] = forecast.hourly.filter((h) => new Date(h.time).getTime() >= hourMs).slice(0, 6);
  const snowy = (h: { condition: WeatherHour['condition'] }) => h.condition === 'snow' || h.condition === 'sleet';
  if (now && WET.has(now.condition)) {
    const dry = hours.find((h) => (h.precipitationChance === null || h.precipitationChance < 30) && !WET.has(h.condition));
    return { text: dry ? `Easing off around ${fmt(dry.time)}` : 'Set in for the next few hours', wet: true };
  }
  if (!hours.length) return { text: '', wet: false };
  const known = hours.filter((h): h is WeatherHour & { precipitationChance: number } => h.precipitationChance !== null);
  if (known.length !== hours.length) {
    const wet = hours.find((h) => WET.has(h.condition) || (h.precipitationChance !== null && h.precipitationChance >= 30));
    return wet ? { text: `${snowy(wet) ? 'Snow' : 'Rain'} possible from ${fmt(wet.time)}`, wet: true } : { text: '', wet: false };
  }
  const peak = known.reduce((a, b) => (b.precipitationChance > a.precipitationChance ? b : a));
  if (peak.precipitationChance < 30) return { text: 'Dry for the next few hours', wet: false };
  const first = known.find((h) => h.precipitationChance >= 30) ?? peak;
  const what = snowy(first) ? 'snow' : 'rain';
  const pct = Math.round(peak.precipitationChance);
  const label = what === 'snow' ? 'Snow' : 'Rain';
  return { text: `${label} ${pct >= 60 ? 'from' : 'possible from'} ${fmt(first.time)} · ${pct}%`, wet: true };
}

/** Right now: a big temperature and icon, what it's doing, what it feels like, and whether to take a coat. */
export function WeatherNow({ forecast, className }: { forecast: WeatherForecast; className?: string }) {
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  const hourMs = useClock((m) => m - (m % 3_600_000));
  const now = forecast.current;
  const staleNote = staleForecastNote(forecast, new Date(hourMs), fmt, (d) => dayAt(d.getTime(), zone));
  if (!now) {
    if (!staleNote) return null;
    return (
      <section className={clsx('wd-now', 'wd-now--stale', className)} aria-label="Weather now">
        <div className="wd-now__text">
          <p className="wd-now__stale">{staleNote}</p>
          <WeatherCredit forecast={forecast} link={false} className="wd-now__credit" />
        </div>
      </section>
    );
  }
  const rain = rainOutlook(forecast, hourMs, fmt);
  const showFeels = Math.abs(now.feelsLike - now.temperature) >= 1.5;
  return (
    <section className={clsx('wd-now', className)} aria-label="Weather now">
      <div className="wd-now__main">
        <WeatherIcon condition={now.condition} isDay={now.isDay} className="wd-now__icon" />
        <span className="wd-now__temp">{deg(now.temperature)}</span>
      </div>
      <div className="wd-now__text">
        <p className="wd-now__summary">{now.summary}</p>
        <p className="wd-now__detail">
          {showFeels ? `Feels like ${deg(now.feelsLike)}` : forecast.locationName || `Feels like ${deg(now.feelsLike)}`}
          <SimulatedTag title="A made-up forecast for the demo." />
        </p>
        {rain.text && (
          <p className={clsx('wd-now__rain', rain.wet && 'is-wet')}>
            {rain.wet ? <Umbrella aria-hidden /> : <Droplets aria-hidden />}
            <span>{rain.text}</span>
          </p>
        )}
        {staleNote && <p className="wd-now__stale">{staleNote}</p>}
        <WeatherCredit forecast={forecast} link={false} className="wd-now__credit" />
      </div>
    </section>
  );
}

/** The next five days in a row: icon, high and low, and the chance of rain when it matters. */
export function WeatherDays({ forecast, className }: { forecast: WeatherForecast; className?: string }) {
  const today = useToday();
  const days = forecast.daily.filter((d) => d.date >= today).slice(0, 5);
  if (!days.length) return null;
  return (
    <ol className={clsx('wd-days', className)} aria-label="Five-day forecast">
      {days.map((d) => (
        <li className="wd-day" key={d.date}>
          <span className="wd-day__name">{d.date === today ? 'Today' : format(parseISO(d.date), 'EEE')}</span>
          <WeatherIcon condition={d.condition} className="wd-day__icon" />
          <span className="wd-day__temps">
            <b>{deg(d.tempMax)}</b>
            <i>{deg(d.tempMin)}</i>
          </span>
          {d.precipitationChance !== null && <span className={clsx('wd-day__rain', d.precipitationChance < 30 && 'is-dry')}>
            <Droplets aria-hidden />
            {Math.round(d.precipitationChance)}%
          </span>}
        </li>
      ))}
    </ol>
  );
}

/** Weather as its own panel (when it is not sharing the hero band with the clock). */
export function WeatherPanel({ forecast, variant }: { forecast: WeatherForecast; variant: 'band' | 'stack' }) {
  return (
    <section className={clsx('wd-weather', `wd-weather--${variant}`)} aria-label="Weather">
      <WeatherNow forecast={forecast} />
      <WeatherDays forecast={forecast} />
    </section>
  );
}
