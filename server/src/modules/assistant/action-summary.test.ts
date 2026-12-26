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
  it('says whose name a chore is ticked off in', () => {
    expect(describeAction('complete_chore', { chore: 'Bins', member: 'Sam', date: '2026-12-10' }, opts)).toBe('Mark the chore “Bins” as done. Credited to Sam. Thursday 10 December');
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
  it('names everything that will be saved with a renewal, a meal, a reading and a reminder', () => {
    const cases: [string, Record<string, unknown>, string[]][] = [
      ['add_renewal', { kind: 'car-insurance', title: 'Car', renewalDate: '2027-01-05', provider: 'Acme', price: 30, pricePeriod: 'month', repeatMonths: 6, autoRenews: true, notes: 'Policy 12', members: ['Jo'] }, ['car insurance', 'With Acme', '£30.00 a month', 'every 6 months', 'Renews by itself', 'Notes: Policy 12', 'by Jo']],
      ['add_renewal', { kind: 'other', title: 'Club', renewalDate: '2027-01-05', repeatMonths: null, autoRenews: false }, ['Does not repeat', 'Does not renew by itself']],
      ['create_place_reminder', { place: 'School', trigger: 'arrive', text: 'Kit', list: 'Shopping', repeat: true }, ['Opens the list: Shopping', 'Every time']],
      ['plan_meals', { meals: [{ date: '2026-12-13', title: 'Takeaway', note: 'Use the voucher' }] }, ['Use the voucher']],
      ['log_meter_reading', { meter: 'gas', value: 5, date: '2026-12-11', time: '08:30', source: 'smart-meter', kind: 'meter-change', newSerial: 'G42', note: 'New one' }, ['At 08:30', 'From: smart meter', 'New meter number: G42', 'Notes: New one']],
      ['update_vehicle', { vehicle: 'Van', miles: 100, doneOn: '2026-12-01' }, ['Read on Tuesday 1 December']],
      ['mark_pet_care', { what: 'walked', pet: 'Rex', minutes: 20 }, ['20 minutes']],
      ['update_event', { eventId: 'x', repeat: 'FREQ=MONTHLY;BYMONTHDAY=3', scope: 'all' }, ['every month on day 3']],
      ['update_event', { eventId: 'x', repeat: 'FREQ=DAILY;INTERVAL=2;COUNT=4', scope: 'all' }, ['FREQ=DAILY;INTERVAL=2;COUNT=4']],
    ];
    for (const [tool, input, words] of cases) for (const word of words) expect(describeAction(tool, input, opts), tool).toContain(word);
  });
  it('keeps important spending and device details readable', () => {
    expect(describeAction('log_spending', { amount: 23.4, category: 'Groceries' }, opts)).toContain('£23.40 spent on Groceries');
    expect(describeAction('control_lights', { room: 'Kitchen', allOff: true }, opts)).toBe('Turn off all lights in Kitchen');
    expect(describeAction('remember', { for: 'me', note: 'I like tea' }, opts)).toBe('Remember this just for you. I like tea');
  });
});
