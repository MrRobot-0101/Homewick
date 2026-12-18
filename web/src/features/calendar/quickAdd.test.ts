import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from './quickAdd';
import { withQuickAdd, type Draft } from './editorModel';

// Friday 18 December 2026, 09:00 (Europe/London is UTC in December, and the parser reads local wall-clock time).
const NOW = new Date(2026, 11, 18, 9, 0);
const parse = (text: string) => parseQuickAdd(text, NOW, 1);

describe('quick add: series end', () => {
  it.each(['except school holidays until 12 February', 'until 12 February except school holidays'])('keeps the end in %s', (suffix) => {
    const r = parse('Training every Monday at 5pm ' + suffix);
    expect(r.until).toBe('2027-02-12');
    expect(r.unrecognised).toEqual([{ text: 'except school holidays', reason: 'exclusion', field: 'notes' }]);
  });

  it.each([
    ['quarter to 8am', '07:45'], ['quarter to eight', '07:45'], ['half past 6pm', '18:30'],
    ['quarter to twelve pm', '11:45'], ['quarter to 12am', '23:45'], ['ten past twelve am', '00:10'],
  ])('resolves the target hour in %s', (phrase, time) => {
    expect(parse('Gym tomorrow at ' + phrase)).toMatchObject({ title: 'Gym', time, unrecognised: [] });
  });

  it('reads "until 12 February" as the end of the series, not the first date', () => {
    const r = parse('School run every weekday at 8:30am until 12 February');
    expect(r.title).toBe('School run');
    expect(r.date).toBe('2026-12-21'); // Friday 08:30 has gone, so the next weekday is Monday
    expect(r.time).toBe('08:30');
    expect(r.repeat).toEqual({ freq: 'weekdays' });
    expect(r.until).toBe('2027-02-12');
    expect(r.unrecognised).toEqual([]);
  });

  it('keeps an explicit weekday', () => {
    const r = parse('School run every Monday at 8:30am until 12 February');
    expect(r.date).toBe('2026-12-21');
    expect(r.repeat).toEqual({ freq: 'weekly', weekday: 0 });
    expect(r.until).toBe('2027-02-12');
  });

  it('keeps an explicit weekday even when a first date is given', () => {
    const r = parse('Club every Tuesday from 5 January until 2 March');
    expect(r.repeat?.weekday).toBe(1);
  });

  it('reads an end with a year, and the other date orders', () => {
    expect(parse('Choir every Thursday at 7pm until 3 Feb 2027').until).toBe('2027-02-03');
    expect(parse('Choir every Thursday at 7pm till February 3rd').until).toBe('2027-02-03');
    expect(parse('Choir every Thursday at 7pm until 3/2').until).toBe('2027-02-03');
  });

  it('still reads a time range with "until"', () => {
    const r = parse('Workshop tomorrow 3pm until 4:30pm');
    expect(r.time).toBe('15:00');
    expect(r.endTime).toBe('16:30');
    expect(r.until).toBeNull();
    expect(r.unrecognised).toEqual([]);
  });

  it('flags an end that cannot be read, or that has nothing to end', () => {
    expect(parse('Choir every Thursday until the end of term').unrecognised).toMatchObject([{ reason: 'end', field: 'end', text: 'until the end of term' }]);
    expect(parse('Dentist tomorrow at 2pm until 5 January').unrecognised).toMatchObject([{ reason: 'end-without-repeat' }]);
    expect(parse('Choir every Thursday until 12 November 2026').unrecognised).toMatchObject([{ reason: 'end-before-start' }]);
  });
});

describe('quick add: things it cannot hold', () => {
  it('flags an exclusion and keeps it out of the title', () => {
    const r = parse('Swimming every Monday at 5pm except school holidays');
    expect(r.title).toBe('Swimming');
    expect(r.time).toBe('17:00');
    expect(r.repeat).toEqual({ freq: 'weekly', weekday: 0 });
    expect(r.unrecognised).toEqual([{ text: 'except school holidays', reason: 'exclusion', field: 'notes' }]);
  });
});

describe('quick add: spoken times', () => {
  it('reads "half past two" as 14:30, not all day', () => {
    const r = parse('Dentist tomorrow at half past two');
    expect(r.title).toBe('Dentist');
    expect(r.date).toBe('2026-12-19');
    expect(r.time).toBe('14:30');
    expect(r.allDay).toBe(false);
  });
  it('reads quarter and o\'clock phrases', () => {
    expect(parse('Pickup tomorrow quarter to three').time).toBe('14:45');
    expect(parse('Pickup tomorrow ten past four').time).toBe('16:10');
    expect(parse('Tea tomorrow at 5 o\'clock').time).toBe('17:00');
    expect(parse('Lunch tomorrow half past 12').time).toBe('12:30');
  });
});

describe('quick add: existing phrases', () => {
  it('Badminton every other Monday at 7pm is fortnightly at 19:00', () => {
    const r = parse('Badminton every other Monday at 7pm');
    expect(r.title).toBe('Badminton');
    expect(r.repeat).toEqual({ freq: 'fortnightly', weekday: 0 });
    expect(r.time).toBe('19:00');
    expect(r.date).toBe('2026-12-21');
    expect(r.until).toBeNull();
    expect(r.unrecognised).toEqual([]);
  });
  it('plain phrases are unchanged', () => {
    expect(parse('Dentist Tue 3pm')).toMatchObject({ title: 'Dentist', date: '2026-12-22', time: '15:00' });
    expect(parse('Swimming tomorrow 16:30-17:15')).toMatchObject({ date: '2026-12-19', time: '16:30', endTime: '17:15' });
    expect(parse("Gran's birthday 12 Jan")).toMatchObject({ title: "Gran's birthday", date: '2027-01-12', allDay: true });
    expect(parse('Workshop from 9 to 11am')).toMatchObject({ time: '09:00', endTime: '11:00' });
  });
});

describe('quick add in the editor draft', () => {
  const blank: Draft = {
    title: '', description: '', location: '', allDay: false, startDate: '2026-12-18', startTime: '10:00', endDate: '2026-12-18', endTime: '11:00',
    categoryId: null, memberIds: [], reminders: [], repeat: { freq: 'none', weekdays: [], ends: 'never', until: '', count: '10', custom: null },
  } as unknown as Draft;
  it('puts the end date into the Stops field', () => {
    const d = withQuickAdd(blank, parse('School run every weekday at 8:30am until 12 February'), blank);
    expect(d.startDate).toBe('2026-12-21');
    expect(d.repeat).toMatchObject({ freq: 'weekdays', ends: 'until', until: '2027-02-12' });
  });
  it('keeps Mondays', () => {
    const d = withQuickAdd(blank, parse('School run every Monday at 8:30am until 12 February'), blank);
    expect(d.repeat).toMatchObject({ freq: 'weekly', weekdays: [0], ends: 'until', until: '2027-02-12' });
  });
});

describe('quick add reading', () => {
  it('lists the first date, repeat and end, and the part it did not understand', async () => {
    const { readQuickAdd } = await import('./quickAddSummary');
    const blank = { title: '', description: '', location: '', allDay: false, startDate: '2026-12-18', startTime: '10:00', endDate: '2026-12-18', endTime: '11:00', categoryId: null, memberIds: [], reminders: [], repeat: { freq: 'none', weekdays: [], ends: 'never', until: '', count: '10', custom: null } } as unknown as Draft;
    const fmt = (v: string | Date) => { const d = new Date(v); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    const parsed = parse('Swimming every Monday at 5pm until 12 February except school holidays');
    const reading = readQuickAdd(parsed, withQuickAdd(blank, parsed, blank), fmt);
    expect(reading.rows).toEqual([
      { label: 'First on', value: 'Mon 21 Dec 2026, 17:00' },
      { label: 'Repeats', value: 'every week on Monday' },
      { label: 'Stops', value: 'after Fri 12 Feb 2027' },
    ]);
    expect(reading.problems.map((p) => p.item.text)).toEqual(['except school holidays']);
  });
});
