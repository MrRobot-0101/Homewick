/** Shared pieces used by several calendar views: weather glyphs, day decorations, event rows and the day panel. */
import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import { Link } from 'react-router-dom';
import { Cloud, CloudDrizzle, CloudFog, CloudHail, CloudLightning, CloudRain, CloudRainWind, CloudSnow, CloudSun, MapPin, Plus, Repeat, Sun, Trash2, type LucideIcon } from 'lucide-react';
import { labelInName, type Holiday, type WeatherCondition } from '@homewick/shared';
import { useCategories, useMembers } from '../../lib/hooks';
import { AvatarStack } from '../../ui';
import type { DayDecor } from './data';
import { OFFER_LAYER_ICON } from '../discover/offers/calendarLayer';
import { dayTimeLabel, joinList, longDay, occAriaLabel, parseDay, relativeDay, type Occ, type TimeFormatter } from './dates';

/** Inline style carrying an event's colour to CSS. */
export const eventColor = (color: string): CSSProperties => ({ '--ev': color }) as CSSProperties;

const WEATHER_ICONS: Record<WeatherCondition, LucideIcon> = {
  clear: Sun,
  'partly-cloudy': CloudSun,
  cloudy: Cloud,
  fog: CloudFog,
  drizzle: CloudDrizzle,
  rain: CloudRain,
  'heavy-rain': CloudRainWind,
  snow: CloudSnow,
  sleet: CloudHail,
  thunder: CloudLightning,
};

export function WeatherGlyph({ condition, size = 14 }: { condition: WeatherCondition; size?: number }) {
  const Icon = WEATHER_ICONS[condition] ?? Cloud;
  return <Icon size={size} aria-hidden="true" />;
}

/**
 * Whether to print a holiday's name on a day. Bank holidays always; a school holiday that runs for
 * weeks is named where it starts and at the start of each row, and is otherwise just a tint.
 */
export function showHolidayLabel(holiday: Holiday, day: string, column: number): boolean {
  return holiday.type === 'bank' || holiday.date === day || column === 0;
}

/** Words for a day's decorations, for screen readers. */
export function decorSummary(decor: DayDecor | undefined): string[] {
  if (!decor) return [];
  const out: string[] = [];
  for (const h of decor.holidays) out.push(h.type === 'bank' ? `Bank holiday: ${h.name}` : h.name);
  if (decor.bins.length) out.push(`${decor.bins.map((b) => b.name).join(' and ')} bin collection`);
  if (decor.weather) out.push(`${decor.weather.summary}, high ${Math.round(decor.weather.tempMax)} degrees`);
  if (decor.bills?.length) out.push(`${decor.bills.length} bill${decor.bills.length === 1 ? '' : 's'} due`);
  for (const o of decor.offers ?? []) out.push(o.title);
  if (decor.localEvents?.length) out.push(`${decor.localEvents.length} local event${decor.localEvents.length === 1 ? '' : 's'}`);
  return out;
}

/** Compact marks for a day: small bin pictures and the forecast icon with the day's high. */
export function DecorMarks({ decor, weather = true, bins = true }: { decor: DayDecor | undefined; weather?: boolean; bins?: boolean }) {
  if (!decor) return null;
  const showBins = bins && decor.bins.length > 0;
  const showWeather = weather && decor.weather;
  const dueBills = decor.bills?.length ?? 0;
  const offers = decor.offers?.length ?? 0;
  const local = decor.localEvents?.length ?? 0;
  if (!showBins && !showWeather && !dueBills && !offers && !local) return null;
  return (
    <span className="cal-marks" aria-hidden="true">
      {local > 0 && (
        <span className="cal-localmark" title={decor.localEvents!.map((e) => e.title).join(', ')}>
          ✦
        </span>
      )}
      {offers > 0 && (
        <span className="cal-offermark" title={decor.offers!.map((o) => o.title).join(', ')}>
          {OFFER_LAYER_ICON[decor.offers![0]!.layer]}
        </span>
      )}
      {dueBills > 0 && (
        <span className="cal-billmark" title={decor.bills!.map((b) => `${b.label}: ${moneyText(b.amount)}`).join(', ')}>
          £
        </span>
      )}
      {showBins && (
        <span className="cal-bins" title={`${decor.bins.map((b) => b.name).join(', ')} collection${decor.binsMoved ? ' (moved)' : ''}`}>
          {/* A small bin picture in each bin's colour, so the mark says "bin day" without a legend. */}
          {decor.bins.slice(0, 3).map((b) => (
            <Trash2 key={b.id} className="cal-binicon" style={{ color: b.color }} strokeWidth={2.5} />
          ))}
        </span>
      )}
      {showWeather && decor.weather && (
        <span className="cal-wx" title={decor.weather.summary}>
          <WeatherGlyph condition={decor.weather.condition} />
          <span className="tabular">{Math.round(decor.weather.tempMax)}°</span>
        </span>
      )}
    </span>
  );
}

/** Full-width line of decoration pills for a day heading (agenda, day panel). */
export function DecorLine({ decor }: { decor: DayDecor | undefined }) {
  if (!decor || (!decor.holidays.length && !decor.bins.length && !decor.weather && !decor.bills?.length && !decor.offers?.length && !decor.localEvents?.length)) return null;
  return (
    <div className="cal-decorline">
      {decor.holidays.map((h) => (
        <span key={`${h.type}-${h.name}-${h.date}`} className={clsx('cal-pill', h.type === 'bank' ? 'cal-pill--bank' : 'cal-pill--school')}>
          {h.type === 'bank' ? `Bank holiday · ${h.name}` : h.name}
        </span>
      ))}
      {decor.weather && (
        <span className="cal-pill">
          <WeatherGlyph condition={decor.weather.condition} size={15} />
          <span className="tabular">
            {Math.round(decor.weather.tempMax)}° <span className="cal-pill__dim">/ {Math.round(decor.weather.tempMin)}°</span>
          </span>
          <span className="cal-pill__dim">{decor.weather.summary}</span>
        </span>
      )}
      {decor.bins.length > 0 && (
        <span className="cal-pill">
          <span className="cal-bins" aria-hidden="true">
            {decor.bins.map((b) => (
              <span key={b.id} className="cal-bin" style={{ background: b.color }} />
            ))}
          </span>
          {decor.bins.map((b) => b.name).join(' + ')} bin{decor.bins.length > 1 ? 's' : ''}
          {decor.binsMoved && <span className="cal-pill__dim">moved</span>}
        </span>
      )}
      {decor.bills?.map((b) => (
        <Link key={`${b.ref}-${b.date}`} to={b.url} className="cal-pill cal-pill--bill">
          <span aria-hidden="true">💷</span>
          {b.label}
          <span className="tabular">{moneyText(b.amount)}</span>
          {(b.estimated || b.costKind === 'planned' || b.costKind === 'allowance') && (
            <span className="cal-pill__dim">{b.estimated || b.costKind === 'estimated' ? 'estimate' : b.costKind === 'planned' ? 'planned' : 'budget'}</span>
          )}
        </Link>
      ))}
      {decor.offers?.map((o) => (
        <Link key={o.id} to={`/discover/offers?offer=${encodeURIComponent(o.offerId)}`} className="cal-pill cal-pill--offer">
          <span aria-hidden="true">{OFFER_LAYER_ICON[o.layer]}</span>
          {o.title}
          {o.at && <span className="cal-pill__dim">{new Date(o.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>}
        </Link>
      ))}
      {decor.localEvents?.map((e) => (
        <Link key={`local-${e.id}`} to={`/discover/event/${encodeURIComponent(e.id)}`} className={clsx('cal-pill cal-pill--local', e.status === 'cancelled' && 'is-cancelled')}>
          <span aria-hidden="true">✦</span>
          {e.title}
          {e.status !== 'scheduled' && <span className="cal-pill__dim">{e.status}</span>}
          {!e.allDay && <span className="cal-pill__dim">{new Date(e.start).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</span>}
          {e.town && <span className="cal-pill__dim">{e.town}</span>}
        </Link>
      ))}
    </div>
  );
}

/** "£1,234.56" for the Bills layer. */
const moneyText = (pounds: number) => pounds.toLocaleString('en-GB', { style: 'currency', currency: 'GBP' });

/* ───────── Event row (agenda + day panel) ───────── */

/** Faces shown on a row before "+2". */
const AVATARS = 3;

export function EventRow({ occ, day, fmt, today, onOpen }: { occ: Occ; day: string; fmt: TimeFormatter; today: Date; onOpen: (occ: Occ) => void }) {
  const categories = useCategories();
  const members = useMembers();
  const category = occ.categoryId ? categories.find((c) => c.id === occ.categoryId) : undefined;
  const time = dayTimeLabel(occ, day, fmt);
  const title = occ.title || 'Untitled event';
  // The name starts with what the row shows, in order ("08:30 – 08:55, School run, School, Ashgrove…").
  // The spaces between the parts keep the words apart for assistive tech; in these flex rows they are not drawn.
  const range = !occ.allDay && !occ.banner && time.sub;
  const people = members.filter((m) => occ.memberIds.includes(m.id));
  const label = labelInName(
    occAriaLabel(occ, fmt, today, [range ? `${time.main} – ${time.sub}` : time.main, range ? null : time.sub, title, category?.name, occ.location, people.length > AVATARS ? `+${people.length - AVATARS}` : null]),
    occ.isRecurring && occ.source !== 'birthday' ? 'repeats' : null,
    people.length ? `with ${joinList(people.map((m) => m.name))}` : null,
  );
  return (
    <button type="button" className="cal-row" style={eventColor(occ.color)} onClick={() => onOpen(occ)} aria-label={label}>
      <span className="cal-row__bar" aria-hidden="true" />
      <span className="cal-row__time tabular">
        <span>{time.main}</span>{' '}
        {time.sub && <span className="cal-row__sub">{time.sub}</span>}
      </span>{' '}
      <span className="cal-row__main">
        <span className="cal-row__title">{title}</span>{' '}
        {(occ.location || category || occ.isRecurring) && (
          <span className="cal-row__meta">
            {category && (
              <span className="cal-row__cat">
                <span aria-hidden="true">{category.icon}</span> {category.name}
              </span>
            )}{' '}
            {occ.location && (
              <span className="cal-row__loc">
                <MapPin size={12} aria-hidden="true" />
                <span>{occ.location}</span>
              </span>
            )}
            {occ.isRecurring && occ.source !== 'birthday' && <Repeat size={12} aria-label="Repeats" />}
          </span>
        )}
      </span>
      {' '}
      {occ.memberIds.length > 0 && <AvatarStack memberIds={occ.memberIds} size={26} max={AVATARS} />}
    </button>
  );
}

/* ───────── Day panel (under the phone month grid, and as a sheet elsewhere) ───────── */

export function DayPanel({
  day,
  occs,
  decor,
  fmt,
  today,
  todayKey,
  heading = true,
  onOpen,
  onAdd,
  footer,
}: {
  day: string;
  occs: Occ[];
  decor: DayDecor | undefined;
  fmt: TimeFormatter;
  today: Date;
  todayKey: string;
  heading?: boolean;
  onOpen: (occ: Occ) => void;
  onAdd: (day: string) => void;
  footer?: ReactNode;
}) {
  const date = parseDay(day);
  const relative = relativeDay(day, todayKey);
  return (
    <section className="cal-daypanel" aria-label={longDay(date, today)}>
      {heading && (
        <header className="cal-daypanel__head">
          <h2>
            {relative && <span className="cal-daypanel__rel">{relative}</span>}
            {longDay(date, today)}
          </h2>
        </header>
      )}
      <DecorLine decor={decor} />
      {occs.length ? (
        <ul className="cal-rows">
          {occs.map((o) => (
            <li key={o.occurrenceId}>
              <EventRow occ={o} day={day} fmt={fmt} today={today} onOpen={onOpen} />
            </li>
          ))}
        </ul>
      ) : (
        <button type="button" className="cal-daypanel__empty" onClick={() => onAdd(day)}>
          <span>Nothing planned</span>
          <span className="cal-daypanel__hint">
            <Plus size={14} aria-hidden="true" /> Add something
          </span>
        </button>
      )}
      {footer}
    </section>
  );
}
