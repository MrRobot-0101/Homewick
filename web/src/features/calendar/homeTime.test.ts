/** Quick add on the household's clock: another time zone on the device, and the nights the clocks change. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { draftToInput, newDraft, withQuickAdd, withZoneChange, type Draft } from './editorModel';
import { homeInstant, homeNow, homeToDevice, homeWall } from './homeTime';
import { parseQuickAdd, type QuickPerson } from './quickAdd';
import { readQuickAdd } from './quickAddSummary';

const LONDON = 'Europe/London';
const iso = (day: string, time: string, zone = LONDON) => new Date(homeInstant({ day, time }, zone).ms).toISOString();
const fmt = (v: string | Date) => { const d = new Date(v); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const PEOPLE: QuickPerson[] = [{ id: 'sam', name: 'Sam' }, { id: 'mia', name: 'Mia' }];

/** Type a line at an instant in a household in `zone`, whatever zone this machine is in. */
function type(text: string, at: string, zone = LONDON) {
  const ms = Date.parse(at);
  const blank = newDraft({}, new Date(ms));
  const parsed = parseQuickAdd(text, homeNow(ms, zone), 1, { people: PEOPLE });
  const draft = withQuickAdd(blank, parsed, blank, { toDevice: (w) => homeToDevice(w, zone) });
  return { parsed, draft, input: draftToInput(draft), reading: readQuickAdd(parsed, draft, fmt, { people: PEOPLE, zone, settled: true }) };
}

// Every test runs on a device at home, on one in UTC and on two far away.
describe.each([LONDON, 'UTC', 'America/New_York', 'Pacific/Auckland'])('on a device set to %s', (device) => {
  const machine = process.env.TZ;
  beforeAll(() => {
    process.env.TZ = device;
  });
  afterAll(() => {
    if (machine === undefined) delete process.env.TZ;
    else process.env.TZ = machine;
  });

  it('has that zone', () => expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe(device));

  describe('the clock at home', () => {
    it('turns home times into instants, summer and winter', () => {
      expect(iso('2026-12-22', '15:30')).toBe('2026-12-22T15:30:00.000Z');
      expect(iso('2026-07-14', '15:30')).toBe('2026-07-14T14:30:00.000Z');
      expect(iso('2026-07-14', '15:30', 'Pacific/Auckland')).toBe('2026-07-14T03:30:00.000Z');
      expect(iso('2026-07-14', '15:30', 'Asia/Kolkata')).toBe('2026-07-14T10:00:00.000Z');
    });
    it('knows the hour that is skipped and the hour that comes twice', () => {
      expect(homeInstant({ day: '2027-03-28', time: '01:30' }, LONDON)).toEqual({ ms: Date.parse('2027-03-28T01:30:00Z'), change: 'skipped' });
      expect(homeWall(Date.parse('2027-03-28T01:30:00Z'), LONDON)).toEqual({ day: '2027-03-28', time: '02:30' });
      expect(homeInstant({ day: '2027-10-31', time: '01:30' }, LONDON)).toEqual({ ms: Date.parse('2027-10-31T00:30:00Z'), change: 'twice' });
      for (const time of ['00:59', '02:00', '09:00']) {
        expect(homeInstant({ day: '2027-03-28', time }, LONDON).change).toBeNull();
        expect(homeInstant({ day: '2027-10-31', time }, LONDON).change).toBeNull();
      }
    });
  });

  describe('a line typed into the form', () => {
    it('is saved at the time at home, whatever zone the device is in', () => {
      expect(type('Dentist for Sam Tuesday 3:30', '2026-07-10T09:00:00Z').input).toMatchObject({ title: 'Dentist', memberIds: ['sam'], start: '2026-07-14T14:30:00.000Z', end: '2026-07-14T15:30:00.000Z' });
      expect(type('Dentist Tuesday 3:30pm to 4pm', '2026-07-10T09:00:00Z', 'Asia/Tokyo').input).toMatchObject({ start: '2026-07-14T06:30:00.000Z', end: '2026-07-14T07:00:00.000Z' });
    });
    it('counts "today" from midnight at home', () => {
      // 23:30 on Tuesday in UTC is already Wednesday in London in summer.
      expect(type('Party today', '2026-07-14T23:30:00Z').input).toMatchObject({ allDay: true, start: '2026-07-15' });
      expect(type('Party today', '2026-07-14T23:30:00Z', 'America/New_York').input).toMatchObject({ allDay: true, start: '2026-07-14' });
    });
    it('keeps a weekly event on the day it has at home', () => {
      // 7am on Monday in Auckland is still Sunday in UTC.
      expect(type('Swimming every Monday 7am', '2026-07-10T09:00:00Z', 'Pacific/Auckland').input).toMatchObject({ start: '2026-07-12T19:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=MO' });
    });
    it('shows home times, and says so when the form has others', () => {
      const { reading } = type('Dentist Tuesday 3:30pm', '2026-07-10T09:00:00Z', 'Asia/Tokyo');
      expect(reading.rows).toEqual([{ label: 'When', value: 'Tue 14 Jul 2026, 15:30' }]);
      expect(reading.notes.join(' ')).toContain('not on your home’s time (Asia/Tokyo)');
    });
    it('is moved when the zone at home is only known after it was typed, unless the time was changed by hand', () => {
      const blank = newDraft({}, new Date('2026-07-10T09:00:00Z'));
      const parsed = parseQuickAdd('Dentist for Sam 14 July 3:30pm to 4pm', new Date(2026, 6, 10, 9, 0), 1, { people: PEOPLE });
      const early = (w: { day: string; time: string }) => homeToDevice(w);
      const known = (w: { day: string; time: string }) => homeToDevice(w, 'Asia/Tokyo');
      const typed = { ...withQuickAdd(blank, parsed, blank, { toDevice: early }), title: 'Dentist, by hand', memberIds: ['mia'], location: 'Home' };
      const moved = withZoneChange(typed, parsed, blank, early, known);
      expect(draftToInput(moved)).toMatchObject({ title: 'Dentist, by hand', memberIds: ['mia'], location: 'Home', start: '2026-07-14T06:30:00.000Z', end: '2026-07-14T07:00:00.000Z' });
      const byHand = { ...typed, startTime: '14:00' };
      expect(withZoneChange(byHand, parsed, blank, early, known)).toBe(byHand);
      expect(readQuickAdd(parsed, byHand, fmt, { zone: 'Asia/Tokyo' }).notes.join(' ')).not.toContain('The time typed was read');
    });
    it('says when the clocks change under a time', () => {
      const spring = type('Flight 28 March 1:30am', '2027-03-01T09:00:00Z');
      expect(spring.input.start).toBe('2027-03-28T01:30:00.000Z');
      expect(spring.reading.rows[0].value).toBe('Sun 28 Mar 2027, 02:30');
      expect(spring.reading.notes).toContain('The clocks go forward on Sun 28 Mar 2027 and skip 01:30, so it was moved to 02:30.');
      const autumn = type('Flight 31 October 1:30am', '2027-03-01T09:00:00Z');
      expect(autumn.input.start).toBe('2027-10-31T00:30:00.000Z');
      expect(autumn.reading.notes).toContain('The clocks go back on Sun 31 Oct 2027, so 01:30 comes round twice. The first one was used.');
      // Overnight across the change: the end is still what the clock says.
      expect(type('Party 27 March 11pm to 3am', '2027-03-01T09:00:00Z').input).toMatchObject({ start: '2027-03-27T23:00:00.000Z', end: '2027-03-28T02:00:00.000Z' });
    });
  });

  describe('what the form gets, and what is shown', () => {
    const at = '2026-12-18T09:00:00Z';
    it('fills in several days, several weekdays, a number of times, people and a place', () => {
      expect(type('Half term 15 Feb to 19 Feb', at).input).toMatchObject({ allDay: true, start: '2027-02-15', end: '2027-02-19', rrule: null });
      expect(type('Gym every Monday and Wednesday 7pm', at).input.rrule).toBe('FREQ=WEEKLY;BYDAY=MO,WE');
      expect(type('Judo Tuesdays 5pm 10 times', at).input.rrule).toBe('FREQ=WEEKLY;BYDAY=TU;COUNT=10');
      expect(type('Party for Sam and Mia tomorrow 2pm at Village Hall', at).input).toMatchObject({ title: 'Party', memberIds: ['sam', 'mia'], location: 'Village Hall', place: null });
    });
    it('lists who, where and both days', () => {
      const { reading } = type('Camp for Sam and Mia 15 Feb to 19 Feb at Exampleton', at);
      expect(reading.rows).toEqual([
        { label: 'When', value: 'Mon 15 Feb 2027 to Fri 19 Feb 2027, all day' },
        { label: 'Who', value: 'Sam and Mia' },
        { label: 'Where', value: 'Exampleton' },
      ]);
      expect(reading.notes).toEqual([]);
    });
    it('says what was assumed', () => {
      const notes = (text: string) => type(text, at).reading.notes.filter((n) => !n.startsWith('This device is not on'));
      expect(notes('Dentist Tuesday 3:30')).toEqual(['“3:30” has no am or pm. It was read as 15:30.', 'No end was given, so it was set to an hour after the start.']);
      expect(notes('Night shift Tuesday 10pm to 6am')).toEqual(['This ends at 06:00 on the next day.']);
      expect(type('Night shift Tuesday 10pm to 6am', at).reading.rows).toEqual([{ label: 'When', value: 'Tue 22 Dec 2026, 22:00 to Wed 23 Dec 2026, 06:00' }]);
      expect(type('Dentist sometime', at).reading).toMatchObject({ rows: [], understood: false, notes: [expect.stringContaining('No day was understood')] });
    });

    it('leaves people and places chosen by hand alone until the line says something new about them', () => {
      const blank = newDraft({}, new Date(at));
      const parse = (text: string) => parseQuickAdd(text, homeNow(Date.parse(at), LONDON), 1, { people: PEOPLE });
      const byHand: Draft = { ...blank, memberIds: ['mia'], location: 'Home' };
      const one = withQuickAdd(byHand, parse('Dentist tomorrow'), blank, { previous: parse('Dentist') });
      expect(one).toMatchObject({ memberIds: ['mia'], location: 'Home' });
      const two = withQuickAdd(one, parse('Dentist tomorrow for Sam at Mill Lane'), blank, { previous: parse('Dentist tomorrow') });
      expect(two).toMatchObject({ memberIds: ['sam'], location: 'Mill Lane' });
      const three = withQuickAdd({ ...two, memberIds: ['sam', 'mia'] }, parse('Dentist tomorrow 3pm for Sam at Mill Lane'), blank, { previous: parse('Dentist tomorrow for Sam at Mill Lane') });
      expect(three.memberIds).toEqual(['sam', 'mia']);
      expect(withQuickAdd(three, parse('Dentist'), blank, { previous: parse('Dentist tomorrow 3pm for Sam at Mill Lane') })).toMatchObject({ memberIds: [], location: '' });
    });
  });
});
