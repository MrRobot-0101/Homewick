/** How quick add's reading of a line is shown before saving: what it will create, and what it could not read. */
import { addDays, format } from 'date-fns';
import { atTime, isDayString, isTimeString, joinList, parseDay, type TimeFormatter } from './dates';
import type { Draft } from './editorModel';
import { deviceToHome, homeInstant, homeWall } from './homeTime';
import type { QuickAddResult, QuickNote, QuickPerson, QuickUnrecognised } from './quickAdd';
import { buildRRule, describeRRule } from './recurrence';

export interface QuickRow {
  label: string;
  value: string;
}

export interface QuickReading {
  rows: QuickRow[];
  /** Phrases that were not understood, each with a plain explanation. */
  problems: { item: QuickUnrecognised; message: string }[];
  /** Readings that could have gone another way, in plain words. */
  notes: string[];
  /** True when something was understood (so rows are worth showing). */
  understood: boolean;
}

const REASONS: Record<QuickUnrecognised['reason'], string> = {
  exclusion: 'Homewick cannot skip dates yet. Add it to the notes, or end the series before the break.',
  end: 'This end is not a date Homewick can read. Choose the last date under Stops.',
  'end-before-start': 'This is before the first event. Check the date under Stops.',
  'end-without-repeat': 'Only repeating events can have an end. Choose how often it repeats, or remove this.',
  repeat: 'Homewick cannot repeat an event this way. Choose the nearest under Repeat, or remove this.',
  date: 'It has not been used as a date. Check the start date.',
  weekday: 'The day and the date do not match. The date was used, so check it is the one you mean.',
  'span-time': 'An event over several days needs a time for both the first and the last day, so it was left as all day. For the same time each day, choose a repeat.',
  'all-day': 'An all-day event has no time, so this was left out.',
  time: 'Homewick could not read it as a time. Check the start and end times.',
  'maybe-time': 'If this is a time, add am or pm, or write “at” before it.',
  duration: 'Homewick needs a start, and no other end, to work this out. Set the end yourself.',
  name: 'More than one person has this name. Choose them under Who’s going.',
};

/** What the button beside a problem says; it takes the person to the field that settles it. */
export const FIX_LABELS: Record<QuickUnrecognised['field'], string> = {
  end: 'Set the end',
  notes: 'Add to notes',
  repeat: 'Choose a repeat',
  start: 'Check the date',
  'last-day': 'Set the last day',
  time: 'Set the time',
  people: 'Choose who',
};

export interface ReadingContext {
  people?: QuickPerson[];
  /** The household's time zone. */
  zone?: string;
  /** True when more is typed than a first word, so it is worth saying that no day was found. */
  settled?: boolean;
}

const dayText = (day: string) => format(parseDay(day), 'EEE d MMM yyyy');

/** A time on the clock as text. It is put on a day with no clock change, or 01:30 would turn into 02:30 on the night it is skipped. */
const timeText = (time: string, fmt: TimeFormatter) => fmt(atTime('2024-01-01', time));

function noteText(n: QuickNote, fmt: TimeFormatter): string {
  const day = n.date ? dayText(n.date) : '';
  const time = n.time ? timeText(n.time, fmt) : '';
  switch (n.kind) {
    case 'half-day':
      return `“${n.text}” has no am or pm. It was read as ${time}.`;
    case 'evening':
      return `No time was given for “${n.text}”, so it starts at ${time}.`;
    case 'no-time':
      return `“${n.text}” is not an exact time, so this is an all-day event.`;
    case 'midnight':
      return `Midnight was read as the very start of ${day}.`;
    case 'early':
      return `“${n.text}” at night is after midnight, so it was read as ${time} on ${day}.`;
    case 'overnight':
      return `This ends at ${time} on the next day.`;
    case 'next':
      return `“${n.text}” was read as ${day}. A week earlier would be ${format(addDays(parseDay(n.date!), -7), 'EEE d MMM')}.`;
    case 'weeks-from':
      return `“${n.text}” was read as ${day}, not as how long it lasts.`;
    case 'today':
      return `“${n.text}” was read as today. For next week, write “next ${n.text}”.`;
    case 'other-day':
      return `“${n.text}” stayed in the title. The day used is ${day}.`;
    case 'day-first':
      return `“${n.text}” was read day first: ${format(parseDay(n.date!), 'd MMMM')}.`;
    case 'next-year':
      return `“${n.text}” has gone this year, so it was read as ${day}.`;
    case 'moved':
      return `${dayText(n.text)} is not one of these days, so the first one is ${day}.`;
    case 'with':
      return `Only ${n.text} is picked. Add anyone else under Who’s going.`;
    case 'mentioned':
      return `“${n.text}” stayed in the title and is not picked as going. To pick someone, write “for ${n.text}” or choose them under Who’s going.`;
  }
}

/** `draft` is the form after the line was applied, so the rows match what Save would create. */
export function readQuickAdd(parsed: QuickAddResult, draft: Draft, fmt: TimeFormatter, { people = [], zone, settled = false }: ReadingContext = {}): QuickReading {
  const rows: QuickRow[] = [];
  const problems = parsed.unrecognised.map((item) => ({ item, message: REASONS[item.reason] }));
  const notes = parsed.notes.map((n) => noteText(n, fmt));
  const understood = Boolean(parsed.date || parsed.time || parsed.allDay || parsed.repeat);
  if (understood && isDayString(draft.startDate)) {
    const timed = !draft.allDay && isTimeString(draft.startTime);
    // Times are shown as they are at home, which is how they were typed.
    const start = timed ? deviceToHome({ day: draft.startDate, time: draft.startTime }, zone) : { day: draft.startDate, time: '' };
    const end = timed && isDayString(draft.endDate) && isTimeString(draft.endTime) ? deviceToHome({ day: draft.endDate, time: draft.endTime }, zone) : null;
    let value = dayText(start.day);
    if (draft.allDay) value = isDayString(draft.endDate) && draft.endDate > draft.startDate ? `${value} to ${dayText(draft.endDate)}, all day` : `${value}, all day`;
    else if (timed) {
      value += `, ${timeText(start.time, fmt)}`;
      if (end && parsed.endTime) value += ` to ${end.day === start.day ? '' : `${dayText(end.day)}, `}${timeText(end.time, fmt)}`;
    }
    rows.push({ label: parsed.repeat ? 'First on' : 'When', value });
    if (parsed.repeat) {
      const first = draft.allDay || !timed ? parseDay(start.day) : atTime(start.day, start.time);
      rows.push({ label: 'Repeats', value: describeRRule(buildRRule({ ...draft.repeat, ends: 'never' }, start.day), first).replace(/^E/, 'e') });
      const r = draft.repeat;
      rows.push({
        label: 'Stops',
        value: problems.some((p) => p.item.field === 'end') && r.ends === 'never' ? 'not set yet' : r.ends === 'until' && isDayString(r.until) ? `after ${format(parseDay(r.until), 'EEE d MMM yyyy')}` : r.ends === 'count' ? `after ${r.count} times` : 'never',
      });
    }
    if (parsed.time && timed) {
      if (!parsed.endTime) notes.push('No end was given, so it was set to an hour after the start.');
      if (start.day !== draft.startDate || start.time !== draft.startTime) {
        // After a change by hand, the time in the form is no longer the one typed here.
        const how = start.time === parsed.time ? 'The time typed was read as the time at home, and the form below shows it in this device’s time' : 'The form below shows this device’s time';
        notes.push(`This device is not on your home’s time (${zone}). ${how}: ${timeText(draft.startTime, fmt)} on ${dayText(draft.startDate)}.`);
      }
      const typed = [
        [parsed.date ?? start.day, parsed.time],
        ...(parsed.endTime ? [[end?.day ?? start.day, parsed.endTime]] : []),
      ];
      for (const [day, time] of typed) {
        const { change, ms } = homeInstant({ day, time }, zone);
        const shown = timeText(time, fmt);
        if (change === 'skipped') notes.push(`The clocks go forward on ${dayText(day)} and skip ${shown}, so it was moved to ${timeText(homeWall(ms, zone).time, fmt)}.`);
        if (change === 'twice') notes.push(`The clocks go back on ${dayText(day)}, so ${shown} comes round twice. The first one was used.`);
      }
    }
  }
  const names = people.filter((p) => draft.memberIds.includes(p.id)).map((p) => p.name);
  if (parsed.memberIds.length && names.length) rows.push({ label: 'Who', value: joinList(names) });
  else if (parsed.everyone && !draft.memberIds.length) rows.push({ label: 'Who', value: 'everyone' });
  if (parsed.location && draft.location) rows.push({ label: 'Where', value: draft.location });
  if (!parsed.date && isDayString(draft.startDate) && (understood || rows.length > 0 || settled)) {
    notes.push(`No day was understood, so the form has ${dayText(draft.startDate)}${understood || draft.allDay || !isTimeString(draft.startTime) ? '' : ` at ${timeText(draft.startTime, fmt)}`}. Check it before you save.`);
  }
  return { rows, problems, notes, understood };
}
