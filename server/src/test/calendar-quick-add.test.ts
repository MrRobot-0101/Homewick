/** Calendar quick add (web/src/features/calendar/quickAdd.ts + editorModel.ts) and the "Every weekday" repeat. */
import { describe, expect, it } from 'vitest';
import { parseQuickAdd } from '../../../web/src/features/calendar/quickAdd';
import { draftToInput, newDraft, withQuickAdd } from '../../../web/src/features/calendar/editorModel';
import { buildRRule, parseRepeat } from '../../../web/src/features/calendar/recurrence';

// Saturday 12 December 2026, 15:30 local time.
const now = new Date(2026, 11, 12, 15, 30);
const apply = (text: string) => {
  const blank = newDraft({}, now);
  return draftToInput(withQuickAdd(blank, parseQuickAdd(text, now, 1), blank));
};

describe('quick add', () => {
  it('makes a date with no time an all-day event, as the "Got it" line shows', () => {
    expect(parseQuickAdd('Meet Sam next Friday', now)).toMatchObject({ title: 'Meet Sam', date: '2026-12-18', time: null, allDay: true });
    expect(apply("Nan's birthday 4 March")).toMatchObject({ title: "Nan's birthday", allDay: true, start: '2027-03-04', end: '2027-03-04' });
    expect(apply("Grandma's birthday 9 February")).toMatchObject({ allDay: true, start: '2027-02-09' });
    // A time still makes a timed event.
    expect(apply('Dentist Tue 3pm')).toMatchObject({ title: 'Dentist', allDay: false });
  });

  it('understands "every Monday" and friends, and keeps them out of the title', () => {
    const swim = parseQuickAdd('Swimming every Monday 5pm', now);
    expect(swim).toMatchObject({ title: 'Swimming', date: '2026-12-14', time: '17:00', allDay: false, repeat: { freq: 'weekly', weekday: 0 } });
    expect(apply('Swimming every Monday 5pm')).toMatchObject({ title: 'Swimming', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
    expect(apply('Bins every week on Tuesday')).toMatchObject({ title: 'Bins', rrule: 'FREQ=WEEKLY;BYDAY=TU' });
    expect(apply('Piano Thursdays 4pm')).toMatchObject({ title: 'Piano', rrule: 'FREQ=WEEKLY;BYDAY=TH' });
    expect(apply('Brownies every other Wednesday 6pm')).toMatchObject({ title: 'Brownies', rrule: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=WE' });
    expect(apply('School run every weekday 8:30am')).toMatchObject({ title: 'School run', rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' });
    expect(apply('Take vitamins every day 8am')).toMatchObject({ title: 'Take vitamins', rrule: 'FREQ=DAILY' });
    expect(apply('Book club monthly 12 Jan 7pm')).toMatchObject({ title: 'Book club', rrule: 'FREQ=MONTHLY' });
    expect(apply('Dentist Tue 3pm').rrule).toBeNull();
  });

  it('does not put "Saturday at 10" typed on Saturday afternoon in the past', () => {
    expect(parseQuickAdd('Football at 10 on Saturday', now)).toMatchObject({ date: '2026-12-19', time: '10:00' });
    expect(parseQuickAdd('Football at 6pm on Saturday', now)).toMatchObject({ date: '2026-12-12', time: '18:00' });
    // Repeats start on the next day they can: not on a Saturday for weekdays, not this morning.
    expect(parseQuickAdd('Gym every weekday 7am', now)).toMatchObject({ date: '2026-12-14', time: '07:00', allDay: false });
    expect(parseQuickAdd('Vitamins every day 8am', now)).toMatchObject({ date: '2026-12-13', allDay: false });
    expect(parseQuickAdd('Vitamins every day 8pm', now)).toMatchObject({ date: null, time: '20:00' });
    expect(parseQuickAdd('Park run every Saturday 9am', now)).toMatchObject({ date: '2026-12-19', repeat: { freq: 'weekly', weekday: 5 } });
  });
});

describe('"Every weekday" repeat', () => {
  it('reads a Mon–Fri rule as every weekday, and writes it back unchanged', () => {
    const state = parseRepeat('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '2027-01-04');
    expect(state.freq).toBe('weekdays');
    expect(buildRRule(state, '2027-01-04')).toBe('FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    expect(parseRepeat('FREQ=WEEKLY;BYDAY=MO,WE', '2027-01-04').freq).toBe('weekly');
  });
});
