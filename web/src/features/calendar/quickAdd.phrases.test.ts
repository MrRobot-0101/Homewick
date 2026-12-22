/** Quick add, phrase by phrase: what is understood, what is pointed out and what is reported as not understood. */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { isDayString, isTimeString } from './dates';
import { parseQuickAdd, QUICK_ADD_MAX, type QuickAddResult, type QuickPerson } from './quickAdd';

// Friday 18 December 2026, 09:00.
const NOW = new Date(2026, 11, 18, 9, 0);
const PEOPLE: QuickPerson[] = [
  { id: 'sam', name: 'Sam', child: true },
  { id: 'mia', name: 'Mia Jones', child: true },
  { id: 'alexs', name: 'Alex Smith' },
  { id: 'alexr', name: 'Alex Reed' },
  { id: 'will', name: 'Will' },
  { id: 'zoe', name: 'Zoë' },
  { id: 'may', name: 'May' },
];
const parse = (text: string, now = NOW, weekStartsOn: 0 | 1 = 1) => parseQuickAdd(text, now, weekStartsOn, { people: PEOPLE, me: 'alexs' });
const said = (r: QuickAddResult) => r.unrecognised.map((u) => `${u.reason}: ${u.text}`);
const noted = (r: QuickAddResult) => r.notes.map((n) => `${n.kind}: ${n.text}`);

type Row = [text: string, expected: Partial<QuickAddResult>];
const table = (name: string, rows: Row[]) => describe(name, () => it.each(rows)('%s', (text, expected) => expect(parse(text)).toMatchObject(expected)));

/** Everything was understood and only one reading was likely. */
const clear = { unrecognised: [], notes: [] };

table('whole lines', [
  ['Dentist for Sam Tuesday 3:30', { title: 'Dentist', date: '2026-12-22', time: '15:30', endTime: null, memberIds: ['sam'], unrecognised: [], notes: [{ kind: 'half-day', text: '3:30', time: '15:30' }] }],
  ['Swimming every Thursday 4pm to 5', { title: 'Swimming', date: '2026-12-24', time: '16:00', endTime: '17:00', repeat: { freq: 'weekly', weekday: 3 }, ...clear }],
  ['Half term 15 Feb to 19 Feb', { title: 'Half term', date: '2027-02-15', endDate: '2027-02-19', allDay: true, ...clear }],
  ['Swimming every Thursday 4pm to 5 at Leisure Centre for Sam and Mia', { title: 'Swimming', memberIds: ['sam', 'mia'], location: 'Leisure Centre', time: '16:00', endTime: '17:00', ...clear }],
  ['at the O2, London: concert Saturday 7pm', { date: '2026-12-19', time: '19:00' }],
]);

table('several days', [
  ['Camp 15-19 Feb', { title: 'Camp', date: '2027-02-15', endDate: '2027-02-19', allDay: true, ...clear }],
  ['Camp 15th to 19th of February', { title: 'Camp', date: '2027-02-15', endDate: '2027-02-19' }],
  ['Camp Feb 15-19', { title: 'Camp', date: '2027-02-15', endDate: '2027-02-19' }],
  ['Camp from 15/2/27 to 19/2/27', { title: 'Camp', date: '2027-02-15', endDate: '2027-02-19' }],
  ['Camp Mon 15 Feb – Fri 19 Feb', { title: 'Camp', date: '2027-02-15', endDate: '2027-02-19', ...clear }],
  ['Half term 15 Feb until 19 Feb', { title: 'Half term', date: '2027-02-15', endDate: '2027-02-19', ...clear }],
  ['Away between 2 May and 5 May', { title: 'Away', date: '2027-05-02', endDate: '2027-05-05' }],
  ['Christmas in Wales 28 Dec to 3 Jan', { title: 'Christmas in Wales', date: '2026-12-28', endDate: '2027-01-03', ...clear }],
  ['Camping Saturday to Tuesday', { title: 'Camping', date: '2026-12-19', endDate: '2026-12-22', ...clear }],
  ['Nan staying tomorrow until Tuesday', { title: 'Nan staying', date: '2026-12-19', endDate: '2026-12-22' }],
  ['Paris Sat 2 Jan 10am to Tue 5 Jan 4pm', { title: 'Paris', date: '2027-01-02', endDate: '2027-01-05', time: '10:00', endTime: '16:00', allDay: false, ...clear }],
  ['Holiday in 3 weeks for 5 days', { title: 'Holiday', date: '2027-01-08', endDate: '2027-01-12', allDay: true }],
]);

table('times', [
  ['Dinner tonight at 8', { title: 'Dinner', date: '2026-12-18', time: '20:00', ...clear }],
  ['Dinner Tuesday evening at 8', { title: 'Dinner', date: '2026-12-22', time: '20:00', ...clear }],
  ['Run tomorrow morning at 6', { title: 'Run', time: '06:00', ...clear }],
  ['Run tomorrow at 6 in the morning', { title: 'Run', time: '06:00', ...clear }],
  ['Quiz Tuesday 7pm to 9', { time: '19:00', endTime: '21:00', ...clear }],
  ['Quiz Tuesday 10am to 2', { time: '10:00', endTime: '14:00' }],
  ['Class Tuesday 7:30-9:30', { time: '19:30', endTime: '21:30' }],
  ['Class Tuesday 11:30 to 1:00', { time: '11:30', endTime: '13:00' }],
  ['Class Tuesday 3 - 4pm', { time: '15:00', endTime: '16:00', ...clear }],
  ['Class Tuesday between 2 and 4', { title: 'Class', time: '14:00', endTime: '16:00' }],
  ['Film tomorrow 15:00-16:45', { time: '15:00', endTime: '16:45', ...clear }],
  ['Party Saturday 8pm to midnight', { title: 'Party', date: '2026-12-19', time: '20:00', endTime: '00:00', ...clear }],
  ['Lunch Tuesday noon to 2', { title: 'Lunch', time: '12:00', endTime: '14:00', ...clear }],
  ['Lunch Tuesday 12 noon', { title: 'Lunch', time: '12:00', ...clear }],
  ['Lunch Tuesday 12pm', { title: 'Lunch', time: '12:00', ...clear }],
  ['Meet Tuesday half three to quarter past four', { title: 'Meet', time: '15:30', endTime: '16:15' }],
  ['Meeting Tuesday 1530hrs', { title: 'Meeting', time: '15:30', ...clear }],
  ['Meeting Tuesday at 1530', { title: 'Meeting', time: '15:30', ...clear }],
  ['Dentist Tue 3.30pm', { title: 'Dentist', time: '15:30', ...clear }],
  ['Dentist Tue 03:30', { time: '03:30', ...clear }],
  ['Dentist Tue 2pm for 45 minutes', { title: 'Dentist', time: '14:00', endTime: '14:45', ...clear }],
  ['Dentist Tue 2pm for an hour and a half', { title: 'Dentist', time: '14:00', endTime: '15:30', ...clear }],
  ['Inset day all day Tuesday', { title: 'Inset day', date: '2026-12-22', allDay: true, time: null, ...clear }],
]);

table('days', [
  ['Dentist Tue 12 Jan 3pm', { title: 'Dentist', date: '2027-01-12', time: '15:00', ...clear }],
  ['Dentist 13/1/27', { date: '2027-01-13', ...clear }],
  ['Dentist 13.01.2027', { title: 'Dentist', date: '2027-01-13', time: null }],
  ['Exam 2027-02-15 09:00', { title: 'Exam', date: '2027-02-15', time: '09:00' }],
  ['Trip on Tuesday 22nd', { title: 'Trip', date: '2026-12-22', ...clear }],
  ['Rent due on the 5th', { title: 'Rent due', date: '2027-01-05', ...clear }],
  ['Dentist Tuesday week 2pm', { title: 'Dentist', date: '2026-12-29', time: '14:00', ...clear }],
  ['Dentist a week on Tuesday', { title: 'Dentist', date: '2026-12-29' }],
  ['Dentist the day after tomorrow', { title: 'Dentist', date: '2026-12-20' }],
  ['Dentist in 10 days', { title: 'Dentist', date: '2026-12-28' }],
  ["Sunday lunch at Nan's next Tuesday 1pm", { title: 'Sunday lunch', location: "Nan's", date: '2026-12-22' }],
  ['Leap party 29 Feb 2028', { title: 'Leap party', date: '2028-02-29' }],
]);

table('repeats the calendar has', [
  ['Gym every Monday and Wednesday 7pm', { title: 'Gym', date: '2026-12-21', repeat: { freq: 'weekly', weekday: 0, weekdays: [0, 2] }, ...clear }],
  ['Piano Mondays, Wednesdays and Fridays 4pm', { title: 'Piano', date: '2026-12-18', repeat: { freq: 'weekly', weekday: 0, weekdays: [0, 2, 4] } }],
  ['School run every Monday to Friday 8:30am', { title: 'School run', date: '2026-12-21', repeat: { freq: 'weekdays' }, ...clear }],
  ['Judo every weekend 9am', { title: 'Judo', date: '2026-12-19', repeat: { freq: 'weekly', weekday: 5, weekdays: [5, 6] } }],
  ['Bins alternate Tuesdays', { title: 'Bins', repeat: { freq: 'fortnightly', weekday: 1 } }],
  ['Piano fortnightly on Mondays 4pm', { title: 'Piano', repeat: { freq: 'fortnightly', weekday: 0 }, ...clear }],
  ['Bath every evening at 6', { title: 'Bath', time: '18:00', repeat: { freq: 'daily' }, ...clear }],
  ['MOT once a year 4 March', { title: 'MOT', date: '2027-03-04', repeat: { freq: 'yearly' } }],
  ['Club every Tuesday from 5 January to 2 March', { title: 'Club', date: '2027-01-05', endDate: null, until: '2027-03-02', ...clear }],
  ['Club every Tuesday 6pm to 2 March', { title: 'Club', date: '2026-12-22', time: '18:00', endTime: null, until: '2027-03-02' }],
  ['Choir every Thursday 7pm until Thu 11 Feb', { title: 'Choir', until: '2027-02-11', ...clear }],
  ['Pay rent on the 1st of every month', { title: 'Pay rent', date: '2027-01-01', repeat: { freq: 'monthly' }, ...clear }],
  ['Judo Tuesdays 5pm 10 times', { title: 'Judo', count: 10, until: null, ...clear }],
  ['Judo every Tuesday 5pm for 6 weeks', { title: 'Judo', date: '2026-12-22', until: '2027-02-01', count: null, ...clear }],
  ['Holiday club every year 2 Aug to 6 Aug', { title: 'Holiday club', date: '2027-08-02', endDate: '2027-08-06', repeat: { freq: 'yearly' } }],
  ['Swimming except bank holidays every Monday 5pm', { title: 'Swimming', time: '17:00', repeat: { freq: 'weekly', weekday: 0 } }],
]);

describe('people', () => {
  it.each<[string, string, string[]]>([
    ['Dentist for sam Tuesday', 'Dentist', ['sam']],
    ['Swimming for Sam, Mia and Zoe tomorrow', 'Swimming', ['sam', 'mia', 'zoe']],
    ['Eye test for Mia Jones tomorrow', 'Eye test', ['mia']],
    ['Eye test for Alex Reed tomorrow', 'Eye test', ['alexr']],
    ['Eye test for me tomorrow', 'Eye test', ['alexs']],
    ['Panto for the kids tomorrow', 'Panto', ['sam', 'mia']],
    ['Sam dentist tomorrow', 'Sam dentist', ['sam']],
    ['Lunch with Sam tomorrow', 'Lunch with Sam', ['sam']],
    ['Dentist for Will tomorrow', 'Dentist', ['will']],
    ['Scan for May 4 Jan', 'Scan', ['may']],
  ])('%s', (text, title, memberIds) => expect(parse(text)).toMatchObject({ title, memberIds, unrecognised: [] }));

  it.each<[string, string]>([
    ['Will the plumber come Tuesday', 'mentioned: Will'], // a name that is also a word needs "for"
    ['Collect Sam Tuesday', 'mentioned: Sam'],
    ["Sam's party Tuesday", 'mentioned: Sam'],
  ])('picks nobody for %s, and says so', (text, note) => {
    const r = parse(text);
    expect(r.memberIds).toEqual([]);
    expect(noted(r)).toContain(note);
  });

  it('asks which Alex, and leaves the words in the title', () => {
    const r = parse('Dentist for Alex Tuesday 3pm');
    expect(r).toMatchObject({ title: 'Dentist for Alex', memberIds: [] });
    expect(said(r)).toEqual(['name: for Alex']);
  });

  it('does not find a name inside another word, or a month in a date', () => {
    expect(parse('Samba class Tuesday 7pm')).toMatchObject({ title: 'Samba class', memberIds: [], notes: [] });
    expect(parse('Party for May 4')).toMatchObject({ date: '2027-05-04', memberIds: [] });
    expect(parse('Present for Nan tomorrow')).toMatchObject({ title: 'Present for Nan', memberIds: [] });
  });

  it('reads "for everyone" as nobody in particular', () => {
    expect(parse('Panto for everyone tomorrow')).toMatchObject({ title: 'Panto', memberIds: [], everyone: true });
  });
});

describe('places', () => {
  it.each<[string, string, string]>([
    ['Lunch at Village Hall Tuesday 1pm', 'Lunch', 'Village Hall'],
    ['Lunch Tuesday 1pm @ Village Hall', 'Lunch', 'Village Hall'],
    ['Party at 3pm tomorrow at Riverside Hall, Exampleton', 'Party', 'Riverside Hall, Exampleton'],
    ['Football at Pitch 3 tomorrow 10am', 'Football', 'Pitch 3'],
    ['Meeting at 10 Downing Street Tuesday 3pm', 'Meeting', '10 Downing Street'],
    ['Meeting at 10 Downing Street Tuesday', 'Meeting', '10 Downing Street'],
    ["Tea at Sam's tomorrow 4pm with cake", 'Tea with cake', "Sam's"],
    ["At Gran's Sunday", "Gran's", "Gran's"],
    ['Look at new kitchens tomorrow', 'Look at new kitchens', ''],
  ])('%s', (text, title, location) => expect(parse(text)).toMatchObject({ title, location, unrecognised: [] }));
});

describe('two readings: the likelier one is used and pointed out', () => {
  it.each<[string, string, Partial<QuickAddResult>]>([
    ['Dentist Tuesday 3:30', 'half-day: 3:30', { time: '15:30' }],
    ['Dentist Tuesday at 9', 'half-day: 9', { time: '09:00' }],
    ['Dinner at 8 on Saturday', 'half-day: 8', { time: '20:00' }],
    ['Monday club on Tuesday 4pm', 'other-day: Monday', { title: 'Monday club', date: '2026-12-22' }],
    ['Dentist 3/4 2pm', 'day-first: 3/4', { date: '2027-04-03' }],
    ['Dentist Friday 2pm', 'today: Friday', { date: '2026-12-18' }],
    ['Dentist 1 December', 'next-year: 1 December', { date: '2027-12-01' }],
    ['Drinks tonight', 'evening: tonight', { time: '19:00' }],
    ['Coffee Tuesday morning', 'no-time: morning', { allDay: true, time: null }],
    ['Party 31 Dec midnight', 'midnight: midnight', { date: '2026-12-31', time: '00:00' }],
    ['Fireworks tonight at midnight', 'midnight: midnight', { date: '2026-12-19', time: '00:00' }],
    ['Night shift Tuesday 10pm to 6am', 'overnight: 06:00', { time: '22:00', endTime: '06:00' }],
    ['Club every Monday from 5 January', 'moved: 2027-01-05', { date: '2027-01-11' }],
  ])('%s', (text, note, expected) => {
    const r = parse(text);
    expect(r).toMatchObject(expected);
    expect(noted(r)).toContain(note);
  });

  it('"next Tuesday" is next week\'s, and only needs saying when there is a nearer one', () => {
    const monday = new Date(2026, 11, 14, 9, 0);
    expect(parse('Dentist next Tuesday 2pm', monday)).toMatchObject({ date: '2026-12-22', notes: [{ kind: 'next', text: 'next Tuesday', date: '2026-12-22' }] });
    expect(parse('Dentist this Tuesday 2pm', monday)).toMatchObject({ date: '2026-12-15', notes: [] });
    expect(parse('Dentist next Tuesday 2pm')).toMatchObject({ date: '2026-12-22', notes: [] });
    // Where the week starts on a Sunday, next week's Sunday is a different one.
    expect(parse('Lunch next Sunday', monday, 1).date).toBe('2026-12-27');
    expect(parse('Lunch next Sunday', monday, 0).date).toBe('2026-12-20');
  });

  it('a range that is going on now is this one, not next year\'s', () => {
    expect(parse('Half term 15 Feb to 19 Feb', new Date(2027, 1, 17, 9, 0))).toMatchObject({ date: '2027-02-15', endDate: '2027-02-19' });
    expect(parse('Half term 15 Feb to 19 Feb', new Date(2027, 1, 20, 9, 0))).toMatchObject({ date: '2028-02-15', endDate: '2028-02-19' });
  });
});

describe('not understood: reported, never dropped', () => {
  it.each<[string, string[], Partial<QuickAddResult>]>([
    ['Trip 31 Feb', ['date: 31 Feb'], { title: 'Trip 31 Feb', date: null }],
    ['Dentist Wed 12 Jan 3pm', ['weekday: Wed 12 Jan'], { date: '2027-01-12' }],
    ['Book club first Monday of the month 7pm', ['repeat: first Monday of the month'], { title: 'Book club', repeat: null, date: null }],
    ['Bins every 3 weeks on Tuesday', ['repeat: every 3 weeks'], { title: 'Bins', repeat: null, date: '2026-12-22' }],
    ['Physio twice a week 9am', ['repeat: twice a week'], { repeat: null }],
    ['Party Saturday 3 to 5', ['maybe-time: 3 to 5'], { title: 'Party 3 to 5', allDay: true }],
    ['Dentist Tuesday 25:00', ['time: 25:00'], { title: 'Dentist 25:00', time: null }],
    ['Dentist Tuesday 13pm', ['time: 13pm'], { time: null }],
    ['Drinks 7ish Saturday', ['time: 7ish'], { time: null }],
    ['Camp 15 Feb 1530', ['maybe-time: 1530'], { title: 'Camp 1530', date: '2027-02-15' }],
    ['Meds every day 8am and 8pm', ['time: 8pm'], { time: '08:00' }],
    ['Dentist Tuesday or Wednesday 3pm', ['date: or Wednesday'], { date: '2026-12-22' }],
    ['Football camp Monday to Friday 9am to 3pm', ['span-time: 9am to 3pm'], { allDay: true, date: '2026-12-21', endDate: '2026-12-25' }],
    ['Camp 15 Feb 9am to 19 Feb', ['span-time: 9am'], { allDay: true, date: '2027-02-15', endDate: '2027-02-19' }],
    ['Story at bedtime Tuesday', ['time: at bedtime'], { title: 'Story at bedtime', location: '' }],
    ['Drinks Christmas Eve', ['date: Christmas Eve'], { date: null }],
    ['Barbecue next weekend', ['date: next weekend'], { date: null }],
    ['Camp 19 Feb to 15 Feb', ['date: 15 Feb'], { date: '2027-02-19', endDate: null }],
    ['Training every Monday 5pm term time only', ['exclusion: term time only'], { title: 'Training' }],
    ['Dentist Tuesday for 2 hours', ['duration: for 2 hours'], { title: 'Dentist', allDay: true }],
  ])('%s', (text, reasons, expected) => {
    const r = parse(text);
    expect(said(r)).toEqual(reasons);
    expect(r).toMatchObject(expected);
  });
});

/* A Monday, when the nearest Tuesday is still this week's. */
const MONDAY = new Date(2026, 11, 14, 9, 0);
const SATURDAY = new Date(2026, 11, 19, 10, 0);
const tableAt = (name: string, now: Date, rows: Row[]) => describe(name, () => it.each(rows)('%s', (text, expected) => expect(parse(text, now)).toMatchObject(expected)));

const halfDay = (text: string, time: string) => ({ unrecognised: [], notes: [{ kind: 'half-day' as const, text, time }] });
table('a time and then a place', [
  ['Dentist tomorrow at 3 at Mill Lane', { title: 'Dentist', date: '2026-12-19', time: '15:00', allDay: false, location: 'Mill Lane', ...halfDay('3', '15:00') }],
  ['Football tomorrow at 3 at the park', { title: 'Football', time: '15:00', location: 'the park', ...halfDay('3', '15:00') }],
  ['Football every Tuesday at 6 at the park', { title: 'Football', time: '18:00', repeat: { freq: 'weekly', weekday: 1 }, location: 'the park', ...halfDay('6', '18:00') }],
  ['Football tomorrow at 10 in the park', { title: 'Football in the park', time: '10:00', ...halfDay('10', '10:00') }],
  ['Car service tomorrow at 9 at Mill Road', { title: 'Car service', time: '09:00', location: 'Mill Road', ...halfDay('9', '09:00') }],
  ['Car service every Tuesday at 9 at Mill Road', { time: '09:00', location: 'Mill Road', repeat: { freq: 'weekly', weekday: 1 } }],
  ['Picnic tomorrow at 1530 at Victoria Park', { title: 'Picnic', time: '15:30', location: 'Victoria Park', ...clear }],
  ['Picnic every Saturday at 1530 at Victoria Park', { time: '15:30', location: 'Victoria Park', repeat: { freq: 'weekly', weekday: 5 }, ...clear }],
  ['Football at 3 tomorrow Victoria Park', { title: 'Football Victoria Park', time: '15:00' }],
  ['Dinner at seven tomorrow at Mill Lane', { title: 'Dinner', time: '19:00', location: 'Mill Lane', ...halfDay('seven', '19:00') }],
  ['Dinner at Seven Oaks tomorrow', { title: 'Dinner', time: null, location: 'Seven Oaks' }],
  ['Meeting tomorrow at 10 Downing Street', { title: 'Meeting', time: null, location: '10 Downing Street', ...clear }],
  ['Dentist tomorrow at 25:00 at Mill Road', { time: null, location: 'Mill Road', unrecognised: [{ text: '25:00', reason: 'time', field: 'time' }] }],
]);

tableAt('next week and later, typed on a Monday', MONDAY, [
  ['Dentist Tuesday next week 3pm', { title: 'Dentist', date: '2026-12-22', time: '15:00', ...clear }],
  ['Dentist next week Tuesday 3pm', { title: 'Dentist', date: '2026-12-22', ...clear }],
  ['Dentist next week on Tuesday 3pm', { title: 'Dentist', date: '2026-12-22', ...clear }],
  ['Dentist Tuesday 3pm next week', { title: 'Dentist', date: '2026-12-22', time: '15:00', ...clear }],
  ['Dentist next Tuesday next week', { title: 'Dentist', date: '2026-12-22', ...clear }],
  ['Dentist Friday next week', { title: 'Dentist', date: '2026-12-25', ...clear }],
  ['Dentist Tuesday this week', { title: 'Dentist', date: '2026-12-15', ...clear }],
  ['Camp Monday to Friday next week', { title: 'Camp', date: '2026-12-21', endDate: '2026-12-25', ...clear }],
  ['Dentist two weeks on Tuesday', { title: 'Dentist', date: '2026-12-29', ...clear }],
  ['Dentist a fortnight on Tuesday', { title: 'Dentist', date: '2026-12-29', ...clear }],
  ['Dentist a week from Tuesday', { title: 'Dentist', date: '2026-12-22', unrecognised: [], notes: [{ kind: 'weeks-from', text: 'a week from Tuesday', date: '2026-12-22' }] }],
  ['Away for a week from Tuesday', { title: 'Away', date: '2026-12-15', endDate: '2026-12-21', ...clear }],
  ['Dentist 2 weeks today', { title: 'Dentist', date: '2026-12-28', ...clear }],
  ['Dentist two weeks tomorrow', { title: 'Dentist', date: '2026-12-29', ...clear }],
  ['Football every Saturday starting next week 9am', { title: 'Football', date: '2026-12-26', repeat: { freq: 'weekly', weekday: 5 }, ...clear }],
  ["Plan next week's menu Tuesday", { title: "Plan next week's menu", date: '2026-12-15', ...clear }],
]);

describe('a day that was found, with words about another one left over', () => {
  it.each<[string, string, string | null, Date?]>([
    ['Dentist Tuesday after next', 'date: after next', '2026-12-15', MONDAY],
    ['Football every Saturday from January 9am', 'date: from January', '2026-12-19', MONDAY],
    ['Gym every Tuesday next week', 'date: next week', '2026-12-15', MONDAY],
    ['Holiday 2 weeks Saturday', 'date: 2 weeks', '2026-12-19', MONDAY],
    ['Party Saturday in January', 'date: in January', '2026-12-19', MONDAY],
    ['Dentist 3 June next year', 'date: next year', '2027-06-03', MONDAY],
    ['Dentist Tuesday this week', 'date: this week', '2026-12-22'], // typed on a Friday
    ['Dentist last Tuesday 3pm', 'date: last Tuesday', null],
  ])('%s', (text, reason, date, now = NOW) => {
    const r = parse(text, now);
    expect(said(r)).toEqual([reason]);
    expect(r.date).toBe(date);
  });
});

table("til, 'til and dots in a.m. and p.m.", [
  ['Swimming Saturdays 9am til 5 March', { title: 'Swimming', date: '2026-12-19', time: '09:00', until: '2027-03-05', ...clear }],
  ["Swimming Saturdays 9am 'til 5 March", { title: 'Swimming', date: '2026-12-19', until: '2027-03-05', ...clear }],
  ['Football Saturday 10am til 12', { title: 'Football', time: '10:00', endTime: '12:00', ...clear }],
  ['Party Saturday 9pm ’til midnight', { title: 'Party', time: '21:00', endTime: '00:00', ...clear }],
  ['Party tomorrow from 4 til 6', { title: 'Party', time: '16:00', endTime: '18:00', ...halfDay('4 til 6', '16:00') }],
  ['Nan staying tomorrow til Tuesday', { title: 'Nan staying', date: '2026-12-19', endDate: '2026-12-22' }],
  ['Choir every Thursday til the end of term', { title: 'Choir', unrecognised: [{ text: 'til the end of term', reason: 'end', field: 'end' }] }],
  ['Taxi 3p.m. tomorrow', { title: 'Taxi', time: '15:00', ...clear }],
  ['Taxi 3 p.m. tomorrow', { title: 'Taxi', time: '15:00', ...clear }],
  ['Taxi three p.m. tomorrow', { title: 'Taxi', time: '15:00', ...clear }],
  ['Taxi half past 3 p. m. tomorrow', { title: 'Taxi', time: '15:30', ...clear }],
  ['Party tomorrow 3p.m. to 5p.m.', { title: 'Party', time: '15:00', endTime: '17:00', ...clear }],
  ['Party every Saturday from 3 p.m.', { title: 'Party', time: '15:00', repeat: { freq: 'weekly', weekday: 5 }, ...clear }],
  // Reported as typed, so it can be found in the line.
  ['Taxi 13 p.m. tomorrow', { time: null, unrecognised: [{ text: '13 p.m.', reason: 'time', field: 'time' }] }],
]);

table('two numbers that are, or may be, times', [
  ['Swimming Saturday 0900-1000', { title: 'Swimming', time: '09:00', endTime: '10:00', ...clear }],
  ['Class Saturday from 1530 to 1630', { title: 'Class', time: '15:30', endTime: '16:30', ...clear }],
  ['Class Saturday 1530hrs to 1630hrs', { title: 'Class', time: '15:30', endTime: '16:30', ...clear }],
  ['Reunion Saturday 2010-2015', { title: 'Reunion 2010-2015', time: null, unrecognised: [{ text: '2010-2015', reason: 'maybe-time', field: 'time' }] }],
  ['Party for toddlers 3 to 5 Saturday', { time: null, unrecognised: [{ text: '3 to 5', reason: 'maybe-time', field: 'time' }] }],
  ['Party Saturday from 3', { time: null, unrecognised: [{ text: 'from 3', reason: 'maybe-time', field: 'time' }] }],
  ['Party tonight 10 to 2', { time: '19:00', unrecognised: [{ text: '10 to 2', reason: 'maybe-time', field: 'time' }] }],
  ['Disco for ages 5-7 Saturday', { title: 'Disco for ages 5-7', time: null, ...clear }],
]);

tableAt('"for 6 weeks" is counted from the first event', SATURDAY, [
  // 9 o'clock has gone, so it starts a week later and still happens six times: 26 Dec to 30 Jan.
  ['Football every Saturday 9am for 6 weeks', { date: '2026-12-26', until: '2027-02-05', ...clear }],
  ['Football every Saturday 11am for 6 weeks', { date: '2026-12-19', until: '2027-01-29', ...clear }],
  ['Club every Monday from 5 January for 6 weeks', { date: '2027-01-11', until: '2027-02-21' }],
  ['Vitamins every day 9am for 2 weeks', { date: '2026-12-20', until: '2027-01-02', count: null, ...clear }],
  ['Vitamins every day 11am for 2 weeks', { date: null, until: null, count: 14, ...clear }],
  ['Gym every week for 6 weeks', { date: null, unrecognised: [{ text: 'for 6 weeks', reason: 'duration', field: 'end' }] }],
]);

const early = (text: string, date: string, time: string) => ({ unrecognised: [], notes: [{ kind: 'early' as const, text, date, time }] });
table('small hours at night', [
  ['Night feed tomorrow night at 2', { title: 'Night feed', date: '2026-12-20', time: '02:00', ...early('2', '2026-12-20', '02:00') }],
  ['Night out tomorrow night at 12', { title: 'Night out', date: '2026-12-20', time: '00:00', unrecognised: [], notes: [{ kind: 'midnight', text: '12', date: '2026-12-20' }] }],
  ['Feed tonight at 2am', { date: '2026-12-19', time: '02:00', ...early('2am', '2026-12-19', '02:00') }],
  ['Taxi tonight quarter to 12', { date: '2026-12-18', time: '23:45', ...clear }],
  ['Feed every Friday night at 2 until 5 March', { date: '2026-12-19', time: '02:00', repeat: { freq: 'weekly', weekday: 5 }, until: '2027-03-06' }],
  ['Feed every night at 2', { date: '2026-12-19', time: '02:00', repeat: { freq: 'daily' }, ...clear }],
  // The time does not suit the part of the day, so it is pointed out.
  ['Taxi tomorrow night at 5', { time: '17:00', ...halfDay('5', '17:00') }],
  ['Lunch tomorrow evening at 12', { time: '12:00', ...halfDay('12', '12:00') }],
]);

it('leaves ordinary titles alone', () => {
  for (const title of ['Walk through the woods', 'Year 6 trip', 'Fly to Rome', 'Look at new kitchens', '5-a-side', 'Under 8s 3-2 cup', 'Watch 24 hours in A&E', 'Buy 2 pizzas']) {
    expect(parse(title)).toEqual({ title, date: null, endDate: null, time: null, endTime: null, allDay: false, repeat: null, until: null, count: null, memberIds: [], everyone: false, location: '', unrecognised: [], notes: [] });
  }
});

it('copes with anything typed: real dates and times only, and never an error', () => {
  const word = fc.constantFrom(
    'every', 'other', 'Monday', 'til', 'p.m.', '0900-1000', 'night', 'last', 'fortnight', 'today', 'Tue', 'to', '-', 'until', 'from', '3', '31', '15th', 'Feb', '3/4', '29 Feb', '4pm', '3:30', 'half', 'past', 'two', 'noon', 'midnight', 'tonight', 'next',
    'week', 'for', 'with', 'Sam', 'and', 'at', '@', 'Hall', 'weeks', 'times', 'except', 'the', 'first', 'of', 'month', 'morning', 'all day', 'between', 'in', ',', '.', '’s', '2027',
  );
  fc.assert(
    fc.property(fc.oneof(fc.array(word, { maxLength: 14 }).map((w) => w.join(' ')), fc.string({ maxLength: 60 })), fc.integer({ min: 0, max: 3000 }), (text, day) => {
      const r = parse(text, new Date(2026, 0, 1 + day, 14, 20));
      for (const d of [r.date, r.endDate, r.until]) expect(d === null || isDayString(d)).toBe(true);
      for (const t of [r.time, r.endTime]) expect(t === null || isTimeString(t)).toBe(true);
      if (r.endDate) expect(r.date !== null && r.endDate > r.date).toBe(true);
      if (r.until) expect(r.repeat !== null && r.until >= (r.date ?? '')).toBe(true);
      if (r.endTime) expect(r.time).not.toBeNull();
      if (r.allDay) expect(r.time).toBeNull();
      expect(r.title).not.toMatch(/[\v\f\u2028]/);
    }),
    { numRuns: 1500 },
  );
});

it('stays quick on a long line', () => {
  const started = performance.now();
  for (const unit of ['at ', '1 ', 'every ', 'for Sam and ', 'Mon to ', '3/', ' - ']) parse(unit.repeat(QUICK_ADD_MAX));
  expect(performance.now() - started).toBeLessThan(2000);
});
