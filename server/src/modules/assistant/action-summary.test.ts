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
  it('shows every word that is about to be added, however long', () => {
    const long = `${'word '.repeat(100)}end`;
    for (const [tool, input] of [
      ['add_list_items', { list: 'Shopping', items: [{ text: 'Milk' }, { text: 'Eggs', notes: long }] }],
      ['create_event', { title: 'Swimming', start: '2026-12-13T09:00', description: long }],
      ['update_event', { eventId: 'x', description: long }],
      ['add_meal_request', { meal: 'Pizza', note: long }],
      ['add_to_trip', { kind: 'idea', name: 'Boat trip', notes: long }],
      ['add_gift_idea', { for: 'Jo', name: 'Kite', notes: long }],
      ['mark_home_job_done', { job: 'Gutters', notes: long }],
    ] as const) {
      const summary = describeAction(tool, input, opts);
      expect(summary, tool).toContain(long);
      expect(summary, tool).not.toContain('Confirm the requested change');
    }
    expect(describeAction('add_list_items', { list: 'Shopping', items: [{ text: 'Milk', quantity: '2', assignee: 'Sam' }] }, opts)).toBe('Add to Shopping. Milk (2), for Sam');
  });
  it('keeps important spending and device details readable', () => {
    expect(describeAction('log_spending', { amount: 23.4, category: 'Groceries' }, opts)).toContain('£23.40 spent on Groceries');
    expect(describeAction('control_lights', { room: 'Kitchen', allOff: true }, opts)).toBe('Turn off all lights in Kitchen');
    expect(describeAction('remember', { for: 'me', note: 'I like tea' }, opts)).toBe('Remember this just for you. I like tea');
  });
});
