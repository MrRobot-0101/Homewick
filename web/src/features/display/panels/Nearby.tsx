import { format, parseISO } from 'date-fns';
import clsx from 'clsx';
import type { HouseholdSettings, IsoDate, NearbyEvent } from '@homewick/shared';
import { useTimeFormatter } from '../../../lib/hooks';
import { FitList } from '../fit';
import { minutesAt, useZone } from '../time';
import { Panel } from './Panel';

function priceText(ev: NearbyEvent): string {
  if (ev.priceFrom === null || ev.priceFrom === undefined) return '';
  if (ev.priceFrom === 0) return 'Free';
  try {
    const amount = new Intl.NumberFormat('en-GB', { style: 'currency', currency: ev.currency || 'GBP', maximumFractionDigits: 0 }).format(ev.priceFrom);
    return `from ${amount}`;
  } catch {
    return '';
  }
}

function distanceText(km: number | null, units: HouseholdSettings['units']): string {
  if (km === null || km === undefined || !Number.isFinite(km)) return '';
  const value = units === 'imperial' ? km * 0.621371 : km;
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${rounded} ${units === 'imperial' ? (rounded === 1 ? 'mile' : 'miles') : 'km'}`;
}

/** Listings give a date alone, or midnight, when only the day is known. */
const timeKnown = (start: string, zone: string | undefined): boolean => start.includes('T') && minutesAt(Date.parse(start), zone) !== 0;

/** A few things on nearby in the next fortnight. */
export function NearbyPanel({ day, events, units, wide }: { day: IsoDate; events: NearbyEvent[]; units: HouseholdSettings['units']; wide: boolean }) {
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  const upcoming = events.filter((e) => e.date >= day).sort((a, b) => a.start.localeCompare(b.start));
  if (!upcoming.length) return null;
  return (
    <Panel name="nearby" title="On nearby" meta="Next two weeks">
      <FitList
        className={clsx('wd-nearby', wide && 'wd-nearby--wide')}
        items={upcoming}
        getKey={(e) => e.id}
        more={(n) => <span className="wd-more">+{n} more</span>}
      >
        {(ev) => {
          const date = parseISO(ev.date);
          const where = [ev.venue, ev.city].filter(Boolean).join(', ');
          const bits = [timeKnown(ev.start, zone) ? `${format(date, 'EEE')} ${fmt(ev.start)}` : format(date, 'EEE'), where, distanceText(ev.distanceKm, units)].filter(Boolean);
          const price = priceText(ev);
          return (
            <div className="wd-near">
              <div className="wd-near__date">
                <i>{format(date, 'MMM')}</i>
                <b>{format(date, 'd')}</b>
              </div>
              <div className="wd-near__main">
                <p className="wd-near__title">{ev.title}</p>
                <p className="wd-near__sub">{bits.join(' · ')}</p>
              </div>
              {price && <span className="wd-near__price">{price}</span>}
            </div>
          );
        }}
      </FitList>
    </Panel>
  );
}
