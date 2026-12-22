import type { MouseEvent } from 'react';
import { Clock, MapPin, Users } from 'lucide-react';
import type { EventOccurrence, Member } from '@homewick/shared';
import { useMemberMap, useTimeFormatter } from '../../../lib/hooks';
import { countdownText, whenText } from '../eventText';
import { useMinute, useZone } from '../time';
import { Faces } from './Panel';

/** Covers the row it is in, so the whole row is the target while its words stay ordinary text for a screen reader. */
export function OpenButton({ about, open, controls, onToggle }: { about: string; open: boolean; controls: string; onToggle: (e: MouseEvent<HTMLButtonElement>) => void }) {
  return (
    <button
      type="button"
      className="wd-open"
      aria-label={`More about ${about}`}
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      // A tap does not take the keyboard along, or some older browsers leave a focus ring on the wall.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onToggle}
    />
  );
}

/**
 * Where the board is too full for finger-sized rows, the whole list is one target: a tap beside a row opens the
 * nearest one. (With finger-sized rows there may be empty space below them, and a tap there does nothing.)
 */
export function openNearest(e: MouseEvent<HTMLElement>): void {
  const list = e.currentTarget;
  if (!list.classList.contains('is-snug') || (e.target as Element).closest('.wd-open')) return;
  const away = (el: Element) => {
    const box = el.getBoundingClientRect();
    return Math.hypot(Math.max(box.left - e.clientX, 0, e.clientX - box.right), Math.max(box.top - e.clientY, 0, e.clientY - box.bottom));
  };
  const nearest = Array.from(list.querySelectorAll('.wd-open')).sort((a, b) => away(a) - away(b))[0];
  nearest?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: e.clientX, clientY: e.clientY, detail: 1 }));
}

/**
 * The rest of an event, once it has been tapped. Only what a display may show: never the notes, the exact address,
 * the guests or the cost. A real display is not sent most of those; a grown-up's preview is, so they are left out here too.
 */
export function EventDetails({ id, ev }: { id: string; ev: EventOccurrence }) {
  const now = useMinute();
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  const members = useMemberMap();
  const people = ev.memberIds.map((m) => members.get(m)).filter((m): m is Member => Boolean(m));
  return (
    <div className="wd-about" id={id}>
      <p>
        <Clock aria-hidden />
        <span className="sr-only">When: </span>
        <span className="wd-about__when">
          {whenText(ev, fmt, zone)} · <b>{countdownText(ev, now, zone)}</b>
        </span>
      </p>
      {ev.location && (
        <p>
          <MapPin aria-hidden />
          <span className="sr-only">Where: </span>
          <span className="wd-about__place">{ev.location}</span>
        </p>
      )}
      {(people.length > 0 || ev.memberIds.length === 0) && (
        <p>
          {people.length > 0 ? <Faces members={people} size={2.8} max={4} /> : <Users aria-hidden />}
          <span className="sr-only">Who: </span>
          <span>{people.length > 0 ? people.map((m) => m.name).join(', ') : 'Whole family'}</span>
        </p>
      )}
    </div>
  );
}
