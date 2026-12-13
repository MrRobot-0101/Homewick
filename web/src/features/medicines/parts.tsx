import { Info } from 'lucide-react';
import { MEDICINE_NOTE, type ID, type Medicine } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMemberMap, useSettings } from '../../lib/hooks';
import { timeLabel } from '../pets/format';

/** The note every Medicines screen carries, word for word. */
export function MedicineNote() {
  return (
    <p className="meds-note">
      <Info size={18} aria-hidden /> <span>{MEDICINE_NOTE}</span>
    </p>
  );
}

/** Names as the viewer reads them: "You" / "Sam", and "your" / "Sam’s". */
export function usePeopleWords(): { nameOf: (id: ID | null) => string; whose: (id: ID) => string; isMe: (id: ID | null) => boolean } {
  const { me } = useAuth();
  const members = useMemberMap();
  const isMe = (id: ID | null) => Boolean(id && me && id === me.id);
  return {
    isMe,
    nameOf: (id) => (isMe(id) ? 'you' : (members.get(id ?? '')?.name ?? 'someone who has left')),
    whose: (id) => (isMe(id) ? 'your' : `${members.get(id)?.name ?? 'their'}’s`),
  };
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "08:00 and 20:00, Mon, Wed, Fri" / "As needed". */
export function useScheduleText(): (m: Pick<Medicine, 'schedule' | 'times' | 'weekdays'>) => string {
  const tf = useSettings()?.timeFormat;
  return (m) => {
    if (m.schedule === 'as-needed') return 'As needed';
    const times = m.times.map((t) => timeLabel(t, tf));
    const at = times.length > 1 ? `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}` : (times[0] ?? '');
    const days = m.weekdays.length === 0 || m.weekdays.length === 7 ? 'every day' : [...m.weekdays].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DAYS[d]).join(', ');
    return `${at}, ${days}`;
  };
}

/** The limits from the label, in words; null when none were typed in. */
export function limitsText(m: Pick<Medicine, 'minHoursBetween' | 'maxPer24h'>): string | null {
  const parts: string[] = [];
  if (m.minHoursBetween !== null) parts.push(`at least ${m.minHoursBetween} ${m.minHoursBetween === 1 ? 'hour' : 'hours'} between doses`);
  if (m.maxPer24h !== null) parts.push(`at most ${m.maxPer24h} in 24 hours`);
  if (!parts.length) return null;
  const text = parts.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
