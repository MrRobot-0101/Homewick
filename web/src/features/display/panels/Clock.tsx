import { memo, type ReactNode } from 'react';
import { format } from 'date-fns';
import clsx from 'clsx';
import { useTimeFormatter } from '../../../lib/hooks';
import { Logo } from '../../../ui';
import { minutesAt, useHour, useMinute, useZone } from '../time';

export interface ClockNote {
  key: string;
  icon: ReactNode;
  text: string;
}

function greeting(hour: number): string {
  if (hour < 5) return 'Sleep well';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  if (hour < 22) return 'Good evening';
  return 'Good night';
}

/** The time itself, in the household's zone: the only part of the display that re-renders every minute. */
const Time = memo(function Time() {
  const minute = useMinute();
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  const mins = minutesAt(minute, zone);
  const text = fmt(new Date(minute)).trim();
  const m = /^(.*?)\s*(am|pm)?$/i.exec(text);
  const digits = m?.[1] ?? text;
  const suffix = m?.[2]?.toLowerCase();
  return (
    <time className="wd-clock__time" dateTime={`${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`}>
      {digits}
      {suffix && <span className="wd-clock__ampm">{suffix}</span>}
    </time>
  );
});

/** Weekday and date; changes at midnight. */
const DateLine = memo(function DateLine({ day }: { day: string }) {
  const d = new Date(`${day}T12:00:00`);
  return (
    <p className="wd-clock__date">
      <span className="wd-clock__weekday">{format(d, 'EEEE')}</span> {format(d, 'd MMMM')}
    </p>
  );
});

/**
 * Huge clock, full date, and one line for what makes today special (a bank
 * holiday, a birthday) — or a quiet greeting when nothing does.
 */
export function ClockPanel({ day, notes, solo }: { day: string; notes: ClockNote[]; solo?: boolean }) {
  const hour = useHour();
  return (
    <section className={clsx('wd-clock', solo && 'wd-clock--solo')} aria-label="Clock">
      <DateLine day={day} />
      <Time />
      <p className="wd-clock__notes">
        {notes.length === 0 ? (
          <span className="wd-clock__greeting">{greeting(hour)}</span>
        ) : (
          notes.slice(0, 3).map((n) => (
            <span className="wd-clock__note" key={n.key}>
              {n.icon}
              <span>{n.text}</span>
            </span>
          ))
        )}
      </p>
      <Logo variant="full" size="calc(var(--u) * 2.6)" className="wd-clock__brand" />
    </section>
  );
}
