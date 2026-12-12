import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import clsx from 'clsx';
import { CalendarCheck, PartyPopper } from 'lucide-react';
import type { FreeDay, IsoDate, WeatherDay } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useSettings } from '../../lib/hooks';
import { Card, Spinner } from '../../ui';
import { useFreeDays, useWeather } from './data';
import { toIso } from './format';
import { WeatherIcon } from './WeatherIcon';
import { WeatherCredit } from '../../ui/WeatherCredit';

const OUTLOOK_DAYS = 7;
const FREE_LOOKAHEAD_DAYS = 27;
const MAX_FREE_CHIPS = 8;

function scoreTone(score: number): 'good' | 'fair' | 'poor' {
  return score >= 65 ? 'good' : score >= 40 ? 'fair' : 'poor';
}

/** Five-dot scale for `WeatherDay.outdoorScore` (0–100). */
function OutdoorDots({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, score));
  const filled = Math.round(clamped / 20);
  const tone = scoreTone(clamped);
  return (
    <span className={clsx('dsc-dots', `dsc-dots--${tone}`)} role="img" aria-label={`Outdoor score ${Math.round(clamped)} out of 100, ${tone}`}>
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className={clsx('dsc-dots__dot', i < filled && 'is-on')} />
      ))}
    </span>
  );
}

function dayWord(date: IsoDate, today: IsoDate): string {
  const diff = differenceInCalendarDays(parseISO(date), parseISO(today));
  return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : format(parseISO(date), 'EEEE');
}

/** One plain sentence explaining what the forecast means for getting out. */
function verdict(days: WeatherDay[], free: Map<IsoDate, FreeDay>, today: IsoDate): string | null {
  if (!days.length) return null;
  const best = days.reduce((a, b) => (b.outdoorScore > a.outdoorScore ? b : a));
  const name = dayWord(best.date, today);
  const detail = `${best.summary.toLowerCase()}, ${Math.round(best.tempMax)}°`;
  const clear = free.get(best.date)?.free ? ' — and nobody has plans' : '';
  if (best.outdoorScore >= 65) return `${name} looks best for getting outside: ${detail}${clear}.`;
  if (best.outdoorScore >= 40) return `${name} is the best bet outdoors: ${detail}${clear}.`;
  const inSentence = name === 'Today' || name === 'Tomorrow' ? name.toLowerCase() : name;
  return `Not much of a week for the outdoors — ${inSentence} is the pick of the bunch (${detail}).`;
}

/**
 * The reasoning behind the suggestions, made visible: the next week's weather
 * with an outdoor score per day, and which upcoming days the family has free.
 */
export function WeatherOutlook({ onPickDay }: { onPickDay: (date: IsoDate) => void }) {
  const { isAdmin } = useAuth();
  const today = toIso(new Date());
  const lookahead = toIso(addDays(parseISO(today), FREE_LOOKAHEAD_DAYS));
  const weather = useWeather();
  const settings = useSettings();
  // Unknown until settings load; only blame a missing location when we know it is missing.
  const hasLocation = settings ? settings.latitude !== null && settings.longitude !== null : true;
  const freeDays = useFreeDays(today, lookahead);

  const freeByDate = useMemo(() => new Map((freeDays.data ?? []).map((d) => [d.date, d])), [freeDays.data]);
  const days = useMemo(() => (weather.data?.available ? weather.data.daily.filter((d) => d.date >= today).slice(0, OUTLOOK_DAYS) : []), [weather.data, today]);
  const now = weather.data?.available ? weather.data.current : null;

  // Days worth planning around: nothing in the calendar, and a weekend or a holiday.
  const highlights = useMemo(
    () => (freeDays.data ?? []).filter((d) => d.date >= today && d.free && (d.isWeekend || d.holiday)).slice(0, MAX_FREE_CHIPS),
    [freeDays.data, today],
  );

  const sentence = verdict(days, freeByDate, today);

  return (
    <Card className="dsc-outlook">
      <header className="dsc-outlook__head">
        <div className="dsc-outlook__titles">
          <h2>The week ahead</h2>
          {weather.data?.available && weather.data.locationName && <span className="muted">{weather.data.locationName}</span>}
        </div>
        {now && (
          <div className="dsc-outlook__now" aria-label={`Now ${Math.round(now.temperature)} degrees, ${now.summary}`}>
            <WeatherIcon condition={now.condition} night={!now.isDay} size={22} />
            <strong className="tabular">{Math.round(now.temperature)}°</strong>
            <span className="muted">{now.summary}</span>
          </div>
        )}
      </header>

      {weather.isPending ? (
        <div className="dsc-outlook__loading muted">
          <Spinner size={18} />
          <span>Checking the forecast…</span>
        </div>
      ) : days.length > 0 ? (
        <>
          <ol className="dsc-days" aria-label="Seven-day outlook">
            {days.map((d) => {
              const free = freeByDate.get(d.date);
              const isToday = d.date === today;
              return (
                <li key={d.date} className={clsx('dsc-day', isToday && 'is-today', free?.holiday && 'is-holiday')} title={free?.holiday ?? undefined}>
                  <span className="dsc-day__name">{isToday ? 'Today' : format(parseISO(d.date), 'EEE')}</span>
                  <span className="dsc-day__num tabular">{format(parseISO(d.date), 'd')}</span>
                  <WeatherIcon condition={d.condition} size={24} title={d.summary} />
                  <span className="dsc-day__temp tabular">
                    {Math.round(d.tempMax)}°<span className="sr-only"> high</span>
                  </span>
                  <OutdoorDots score={d.outdoorScore} />
                  {free ? (
                    <span className={clsx('dsc-day__plans', free.free && 'is-free')}>{free.free ? 'Free' : free.eventCount > 0 ? `${free.eventCount} on` : 'Busy'}</span>
                  ) : (
                    <span className="dsc-day__plans" aria-hidden="true">
                      &nbsp;
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
          <div className="dsc-outlook__foot">
            {sentence && <p className="dsc-outlook__verdict">{sentence}</p>}
            <p className="dsc-outlook__legend muted">
              <span className="dsc-dots dsc-dots--good" aria-hidden="true">
                {[0, 1, 2, 3, 4].map((i) => (
                  <span key={i} className={clsx('dsc-dots__dot', i < 4 && 'is-on')} />
                ))}
              </span>
              More dots, better for being outdoors
            </p>
            <WeatherCredit forecast={weather.data} className="dsc-outlook__credit" />
          </div>
        </>
      ) : (
        <p className="dsc-outlook__none muted">
          {weather.isError || weather.data?.available || hasLocation ? (
            "The forecast isn't available right now, so ideas can't lean on the weather. They'll catch up when it's back."
          ) : isAdmin ? (
            <>
              No forecast yet. <Link to="/settings">Set your location in Settings</Link> and ideas will follow the weather.
            </>
          ) : (
            'No forecast yet. Ask a family admin to set your location in Settings and ideas will follow the weather.'
          )}
        </p>
      )}

      {highlights.length > 0 && (
        <div className="dsc-free">
          <h3 className="dsc-free__title">
            <CalendarCheck size={16} aria-hidden="true" />
            Free days coming up
          </h3>
          <ul className="dsc-free__list">
            {highlights.map((d) => {
              const label = `${format(parseISO(d.date), 'EEE d')} — ${d.holiday ?? 'free'}`;
              return (
                <li key={d.date}>
                  <button type="button" className={clsx('dsc-freeday', d.holiday && 'dsc-freeday--holiday')} onClick={() => onPickDay(d.date)} title={`See what's on ${format(parseISO(d.date), 'EEEE d MMMM')}`}>
                    {d.holiday && <PartyPopper size={14} aria-hidden="true" />}
                    <span>{label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Card>
  );
}
