import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, differenceInCalendarDays, format, isValid, parseISO } from 'date-fns';
import { Cake, GraduationCap, Landmark, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import type { Holiday, Member } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { NextUp } from './NextUpCard';
import { isoDate, relativeDay } from './time';

type NoteKind = 'birthday' | 'bank' | 'school';
interface Note {
  key: string;
  kind: NoteKind;
  /** 0 = today; used to sort the most pressing first. */
  daysAway: number;
  lead: string;
  detail?: string;
}

const ICONS: Record<NoteKind, LucideIcon> = { birthday: Cake, bank: Landmark, school: GraduationCap };
/** How far ahead a birthday or holiday earns a mention. */
const LOOKAHEAD_DAYS = 7;

function greetingFor(hour: number): string {
  if (hour < 5) return 'Hello';
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** Days until this member's next birthday (29 Feb is kept on 28 Feb in ordinary years), plus the age they reach. */
function nextBirthday(member: Member, now: Date): { daysAway: number; age: number | null } | null {
  if (!member.birthday) return null;
  const born = parseISO(member.birthday);
  if (!isValid(born)) return null;
  for (const year of [now.getFullYear(), now.getFullYear() + 1]) {
    const lastOfMonth = new Date(year, born.getMonth() + 1, 0).getDate();
    const date = new Date(year, born.getMonth(), Math.min(born.getDate(), lastOfMonth));
    const daysAway = differenceInCalendarDays(date, now);
    if (daysAway < 0) continue;
    const age = year - born.getFullYear();
    return { daysAway, age: age > 0 && age < 120 ? age : null };
  }
  return null;
}

function birthdayNotes(members: Member[], meId: string | undefined, now: Date): Note[] {
  const notes: Note[] = [];
  for (const m of members) {
    const next = nextBirthday(m, now);
    if (!next || next.daysAway > LOOKAHEAD_DAYS) continue;
    const mine = m.id === meId;
    // My own birthday today is already the greeting itself.
    if (mine && next.daysAway === 0) continue;
    const when = relativeDay(isoDate(addDays(now, next.daysAway)), next.daysAway);
    const whose = mine ? 'Your birthday' : `${m.name}’s birthday`;
    notes.push({
      key: `birthday-${m.id}`,
      kind: 'birthday',
      daysAway: next.daysAway,
      lead: next.daysAway === 0 ? `It’s ${m.name}’s birthday today` : `${whose} is ${when}`,
      detail: !mine && next.age ? (next.daysAway === 0 ? `${next.age} today` : `turning ${next.age}`) : undefined,
    });
  }
  return notes;
}

function holidayNotes(holidays: Holiday[], now: Date): Note[] {
  const today = isoDate(now);
  const notes: Note[] = [];
  for (const h of holidays) {
    const end = h.endDate || h.date;
    if (end < today) continue;
    const daysAway = Math.max(0, differenceInCalendarDays(parseISO(h.date), now));
    if (daysAway > LOOKAHEAD_DAYS) continue;
    const key = `${h.type}-${h.date}-${h.name}`;
    if (h.type === 'bank') {
      notes.push({ key, kind: 'bank', daysAway, lead: `Bank holiday ${relativeDay(h.date, daysAway)}`, detail: h.name });
    } else if (end === h.date) {
      notes.push({ key, kind: 'school', daysAway, lead: h.name, detail: `No school ${relativeDay(h.date, daysAway)}` });
    } else if (daysAway === 0) {
      notes.push({ key, kind: 'school', daysAway, lead: h.name, detail: end === today ? 'Last day today' : `Until ${format(parseISO(end), 'EEE d MMM')}` });
    } else {
      notes.push({ key, kind: 'school', daysAway, lead: h.name, detail: `Start${/s$/i.test(h.name) ? '' : 's'} ${relativeDay(h.date, daysAway)}` });
    }
  }
  return notes;
}

/** "Good morning, Sam", today's date written out, and any birthday / holiday worth knowing about. */
export function Greeting({ now, showNext = true }: { now: Date; showNext?: boolean }) {
  const { me } = useAuth();
  const members = useMembers();
  const today = isoDate(now);
  const horizon = isoDate(addDays(now, LOOKAHEAD_DAYS));

  const holidays = useQuery({
    queryKey: ['holidays', 'home', today, horizon],
    queryFn: () => api.get<Holiday[]>(`/api/holidays${qs({ from: today, to: horizon })}`),
    staleTime: 60 * 60_000,
  });

  const myBirthday = Boolean(me && nextBirthday(me, now)?.daysAway === 0);
  const notes = useMemo(() => {
    const all = [...birthdayNotes(members, me?.id, now), ...holidayNotes(Array.isArray(holidays.data) ? holidays.data : [], now)];
    const order: NoteKind[] = ['birthday', 'bank', 'school'];
    return all.sort((a, b) => a.daysAway - b.daysAway || order.indexOf(a.kind) - order.indexOf(b.kind)).slice(0, 3);
    // `today` (not `now`) so the list is only rebuilt when the day changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members, me?.id, holidays.data, today]);

  const hello = myBirthday ? 'Happy birthday' : greetingFor(now.getHours());

  return (
    <header className="home-greeting">
      <p className="home-greeting__date">
        <time dateTime={today}>{format(now, 'EEEE d MMMM')}</time>
      </p>
      <h1 className="home-greeting__hello">
        {hello}
        {me ? (
          <>
            , <span className="home-greeting__name">{me.name}</span>
          </>
        ) : null}
      </h1>
      {showNext && <NextUp now={now} />}
      {notes.length > 0 && (
        <ul className="home-notes">
          {notes.map((n) => {
            const Icon = ICONS[n.kind];
            return (
              <li key={n.key} className={clsx('home-note', `home-note--${n.kind}`, n.daysAway === 0 && 'is-today')}>
                <span className="home-note__icon">
                  <Icon size={16} aria-hidden />
                </span>
                <span className="home-note__text">
                  <strong>{n.lead}</strong>
                  {n.detail && <span> · {n.detail}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </header>
  );
}
