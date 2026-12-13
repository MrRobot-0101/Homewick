import { useEffect, useState, type CSSProperties } from 'react';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import clsx from 'clsx';
import type { IsoDate, Suggestion, SuggestionKind } from '@homewick/shared';
import { useFitSteps } from '../fit';
import { useDisplay } from '../kiosk';
import { Panel } from './Panel';

const KIND: Record<SuggestionKind, string> = {
  'day-out': 'Day out',
  evening: 'Evening',
  'night-away': 'Night away',
  'at-home': 'At home',
  event: 'What’s on',
  deal: 'Deal',
};

function whenText(date: IsoDate | null, today: IsoDate): string {
  if (!date) return '';
  const d = parseISO(date);
  const diff = differenceInCalendarDays(d, parseISO(today));
  if (Number.isNaN(diff) || diff < 0) return '';
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  return diff < 7 ? format(d, 'EEEE') : format(d, 'EEE d MMM');
}

/** [title lines, reason lines, tight] — `tight` tucks the icon into the label line instead of giving it a row of its own. */
const FITS: readonly (readonly [number, number, boolean])[] = [
  [3, 4, false],
  [3, 3, false],
  [3, 2, false],
  [3, 2, true],
  [3, 1, true],
  [2, 1, true],
  [2, 0, true],
  [1, 0, true],
];

/** One idea at a time from the top few suggestions, gently rotating. */
export function SuggestionsPanel({ day, suggestions, wide }: { day: IsoDate; suggestions: Suggestion[]; wide: boolean }) {
  const { night } = useDisplay();
  const top = suggestions.slice(0, 5);
  const [turn, setTurn] = useState(0);
  const count = top.length;

  useEffect(() => {
    if (count < 2) return;
    const id = window.setInterval(() => setTurn((t) => t + 1), night ? 40_000 : 20_000);
    return () => window.clearInterval(id);
  }, [count, night]);

  const index = count ? turn % count : 0;
  const s = top[index];
  // Fitting, roomiest first. Whole lines only; the title is the last thing to give way.
  const { ref, step } = useFitSteps<HTMLDivElement>(FITS.length - 1, `${s?.id ?? ''}|${wide ? 1 : 0}`);
  const fit = FITS[Math.min(step, FITS.length - 1)]!;

  if (!s) return null;
  const when = whenText(s.date, day);

  const dots =
    count > 1 ? (
      <span className="wd-dots" aria-hidden>
        {top.map((x, i) => (
          <i key={x.id} className={clsx(i === index && 'is-on')} />
        ))}
      </span>
    ) : undefined;

  // Wide (banner) form has no header of its own: the rotation dots ride on the kind line instead, to save height.
  return (
    <Panel name="suggestions" className={clsx(wide && 'is-wide')} title={wide ? undefined : 'How about…'} meta={wide ? undefined : dots}>
      <div className="wd-idea-fit" ref={ref} style={{ '--title-lines': fit[0], '--reason-lines': Math.max(1, fit[1]) } as CSSProperties}>
        <article className={clsx('wd-idea', fit[2] && 'wd-idea--tight')} key={s.id}>
          <span className="wd-idea__icon" aria-hidden>
            {s.icon || '✨'}
          </span>
          <div className="wd-idea__text">
            <p className="wd-idea__kind">
              <span className="wd-idea__label">
                {wide && <em>How about · </em>}
                {KIND[s.kind] ?? 'Idea'}
                {when && <span> · {when}</span>}
              </span>
              {wide && dots}
            </p>
            <h2 className="wd-idea__title">{s.title}</h2>
            {fit[1] > 0 && <p className="wd-idea__reason">{s.reason || s.description}</p>}
          </div>
        </article>
      </div>
    </Panel>
  );
}
