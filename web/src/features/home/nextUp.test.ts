import { describe, expect, it } from 'vitest';
import type { EventOccurrence } from '@homewick/shared';
import { lowerFirst, nextUp, untilText } from './nextUp';

const ev = (over: Partial<EventOccurrence>): EventOccurrence =>
  ({ id: 'e', occurrenceId: 'o', title: 'Event', allDay: false, memberIds: [], source: 'local', isRecurring: false, occurrenceStart: '', occurrenceEnd: '', ...over }) as EventOccurrence;
const at = (day: string, time: string, over: Partial<EventOccurrence> = {}) =>
  ev({ occurrenceId: `${day}-${time}-${over.title ?? ''}`, occurrenceStart: new Date(`${day}T${time}:00`).toISOString(), occurrenceEnd: new Date(`${day}T${time}:00`).toISOString(), ...over });

describe('untilText', () => {
  it('says hours plainly instead of "in 60 min"', () => {
    expect(untilText(60)).toBe('in 1 hour');
    expect(untilText(120)).toBe('in 2 hours');
    expect(untilText(90)).toBe('in 1 hr 30 min');
    expect(untilText(25)).toBe('in 25 min');
    expect(untilText(0)).toBe('in 1 min');
  });
});

describe('nextUp', () => {
  const now = new Date('2026-12-18T07:30:00');

  it('is the next timed event today with its countdown', () => {
    const r = nextUp([at('2026-12-18', '07:00', { title: 'Gone' }), at('2026-12-18', '10:00', { title: 'Later' }), at('2026-12-18', '08:30', { title: 'School run' })], now, 'me');
    expect(r?.event?.title).toBe('School run');
    expect(r?.when).toBe('in 1 hour');
    expect(r?.tomorrow).toBe(false);
  });

  it('keeps all-day notes apart from the appointment, and leaves birthdays to the greeting', () => {
    const r = nextUp([ev({ title: 'Library books due', allDay: true, occurrenceStart: '2026-12-18', occurrenceEnd: '2026-12-18' }), ev({ title: 'Mia', source: 'birthday', allDay: true, occurrenceStart: '2026-12-18', occurrenceEnd: '2026-12-18' })], now, 'me');
    expect(r?.event).toBeNull();
    expect(r?.allDay.map((e) => e.title)).toEqual(['Library books due']);
  });

  it('says Tomorrow once today’s last timed event has started', () => {
    const late = new Date('2026-12-18T21:00:00');
    const r = nextUp([at('2026-12-18', '18:00', { title: 'Swim' }), at('2026-12-19', '08:30', { title: 'School run' })], late, 'me');
    expect(r?.event?.title).toBe('School run');
    expect(r?.when).toBe('Tomorrow');
    expect(r?.day).toBe('2026-12-19');
  });

  it('is null on an empty day, and ignores other people’s events', () => {
    expect(nextUp([], now, 'me')).toBeNull();
    expect(nextUp([at('2026-12-18', '09:00', { memberIds: ['someone-else'] })], now, 'me')).toBeNull();
  });
});

describe('lowerFirst', () => {
  it('lowers a leading capital but leaves acronyms alone', () => {
    expect(lowerFirst('Chicken breasts')).toBe('chicken breasts');
    expect(lowerFirst('BBQ ribs')).toBe('BBQ ribs');
  });
});
