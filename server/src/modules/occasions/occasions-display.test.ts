/** What a wall display is told about dates of birth: the day and month, never the year; an age only in what is coming up. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OccasionView } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN, withoutIdsOrTimes } from '../../test/helpers.js';
import { occasionsState } from './state.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  occasionsState(t.app).now = () => new Date('2026-12-07T10:00:00.000Z');
});
afterEach(() => t.close());

const get = async (cookie: string, url: string) => {
  const res = await t.app.inject({ method: 'GET', url, headers: { cookie } });
  return { status: res.statusCode, body: res.json() as any };
};

describe('dates of birth on a wall display', () => {
  it('shows a display the day and month of a birthday with no birth year, and the age in what is coming up', async () => {
    const sam = await t.api('POST', '/api/members', { parentPin: TEST_PIN, name: 'Sam', role: 'child', birthday: '2018-12-20' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    const wall = (await t.pairDisplay('Hall')).cookie;

    const display = (await get(wall, '/api/occasions')).body as OccasionView[];
    const birthday = display.find((o) => o.id.includes(sam.body.id) && o.kind === 'birthday')!;
    expect(birthday).toMatchObject({ date: '2000-12-20', yearKnown: false, years: null, yearsLabel: null, nextDate: '2026-12-20' });
    expect(withoutIdsOrTimes(JSON.stringify(display))).not.toContain('2018');

    // Grown-ups and the admin still get the full date and the age.
    for (const cookie of [jo.cookie, t.cookie]) {
      const full = ((await get(cookie, '/api/occasions')).body as OccasionView[]).find((o) => o.id === birthday.id)!;
      expect(full).toMatchObject({ date: '2018-12-20', yearKnown: true, years: 8 });
      expect(full.yearsLabel).toBeTruthy();
    }
    // What is coming up says how old they will be, on the wall as for a grown-up.
    const agenda = async (cookie: string) => ((await get(cookie, '/api/agenda?from=2026-12-07&to=2026-12-31')).body as { id: string; detail: string | null }[]).find((i) => i.id === `occasion:${birthday.id}:2026`)!;
    expect((await agenda(wall)).detail).toBe('Turning 8');
    expect((await agenda(jo.cookie)).detail).toBe('Turning 8');
    // One occasion, asked for by id, follows the same rule.
    expect(((await get(wall, `/api/occasions/${birthday.id}`)).body as OccasionView).date).toBe('2000-12-20');
  });
});
