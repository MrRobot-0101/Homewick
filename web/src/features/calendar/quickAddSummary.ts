/** How quick add's reading of a line is shown before saving: what it will create, and what it could not read. */
import { format } from 'date-fns';
import { atTime, isDayString, parseDay, type TimeFormatter } from './dates';
import type { Draft } from './editorModel';
import type { QuickAddResult, QuickUnrecognised } from './quickAdd';
import { buildRRule, describeRRule } from './recurrence';

export interface QuickRow {
  label: string;
  value: string;
}

export interface QuickReading {
  rows: QuickRow[];
  /** Phrases that were not understood, each with a plain explanation. */
  problems: { item: QuickUnrecognised; message: string }[];
  /** True when something was understood (so rows are worth showing). */
  understood: boolean;
}

const REASONS: Record<QuickUnrecognised['reason'], string> = {
  exclusion: 'Homewick cannot skip dates yet. Add it to the notes, or end the series before the break.',
  end: 'This end is not a date Homewick can read. Choose the last date under Stops.',
  'end-before-start': 'This is before the first event. Check the date under Stops.',
  'end-without-repeat': 'Only repeating events can have an end. Choose how often it repeats, or remove this.',
};

/** `draft` is the form after the line was applied, so the rows match what Save would create. */
export function readQuickAdd(parsed: QuickAddResult, draft: Draft, fmt: TimeFormatter): QuickReading {
  const rows: QuickRow[] = [];
  const problems = parsed.unrecognised.map((item) => ({ item, message: REASONS[item.reason] }));
  const understood = Boolean(parsed.date || parsed.time || parsed.allDay || parsed.repeat);
  if (understood && isDayString(draft.startDate)) {
    const day = format(parseDay(draft.startDate), 'EEE d MMM yyyy');
    rows.push({ label: 'First on', value: draft.allDay ? `${day}, all day` : `${day}, ${fmt(atTime(draft.startDate, draft.startTime))}${isDayString(draft.endDate) && parsed.endTime ? ` to ${fmt(atTime(draft.endDate, draft.endTime))}` : ''}` });
    if (parsed.repeat) {
      const start = draft.allDay ? parseDay(draft.startDate) : atTime(draft.startDate, draft.startTime);
      rows.push({ label: 'Repeats', value: describeRRule(buildRRule({ ...draft.repeat, ends: 'never' }, draft.startDate), start).replace(/^E/, 'e') });
      const r = draft.repeat;
      rows.push({
        label: 'Stops',
        value: problems.some((p) => p.item.field === 'end') && r.ends === 'never' ? 'not set yet' : r.ends === 'until' && isDayString(r.until) ? `after ${format(parseDay(r.until), 'EEE d MMM yyyy')}` : r.ends === 'count' ? `after ${r.count} times` : 'never',
      });
    }
  }
  return { rows, problems, understood };
}
