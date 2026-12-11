import { describe, expect, it } from 'vitest';
import { describeAction } from './action-summary.js';

const opts = { tz: 'Europe/London', timeFormat: '24h' as const, today: '2026-12-11', eventTitle: 'Badminton', recurring: true };

describe('Ember action summaries', () => {
  it('describes a repeating calendar change without internal IDs or RRULE syntax', () => {
    const summary = describeAction('update_event', { eventId: 'private-event-id', start: '2026-12-13T09:00', repeat: 'FREQ=WEEKLY;BYDAY=SU', scope: 'all' }, opts);
    expect(summary).toContain('Badminton');
    expect(summary).toContain('whole series');
    expect(summary).toContain('Sundays every week at 09:00');
    expect(summary).not.toMatch(/private-event-id|FREQ=|BYDAY=|eventId|scope:/);
  });
  it('retains the target and scope for deletion', () => {
    expect(describeAction('delete_event', { eventId: 'private-event-id', scope: 'one', occurrenceStart: '2026-12-13T09:00:00Z' }, opts)).toContain('only the occurrence on Sunday 13 December');
  });
  it('keeps important spending and device details readable', () => {
    expect(describeAction('log_spending', { amount: 23.4, category: 'Groceries' }, opts)).toContain('£23.40 spent on Groceries');
    expect(describeAction('control_lights', { room: 'Kitchen', allOff: true }, opts)).toBe('Turn off all lights in Kitchen');
    expect(describeAction('remember', { for: 'me', note: 'I like tea' }, opts)).toBe('Remember this just for you. I like tea');
  });
});
