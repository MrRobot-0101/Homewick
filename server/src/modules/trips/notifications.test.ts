import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AppNotification, TravelDocumentView, TripDetail } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../notifications/service.js';
import { sendDocumentWarnings } from './index.js';
import { tripsClock } from './store.js';

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const plus = (days: number): string => new Date(Date.parse('2026-12-07T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);

let t: TestApp;
let kit: { member: { id: string }; cookie: string };

const feed = async (cookie: string) => {
  const res = await t.app.inject({ method: 'GET', url: '/api/notifications', headers: { cookie } });
  return (res.json() as AppNotification[]).filter((n) => n.kind === 'trip');
};
const flush = async () => {
  getRuntime(t.app).flush();
  await getRuntime(t.app).idle();
};

beforeEach(async () => {
  t = await createTestApp();
  tripsClock(t.app).now = () => new Date(NOW);
  kit = await t.addMember({ name: 'Kit', role: 'child' });
});
afterEach(() => t.close());

describe('a passport warning', () => {
  async function warned() {
    const trip = (await t.api<TripDetail>('POST', '/api/trips', { name: 'Algarve', country: 'Portugal', startDate: plus(60), endDate: plus(67), status: 'booked' })).body;
    const doc = (await t.api<TravelDocumentView>('POST', '/api/trips/documents', { memberId: t.admin.id, type: 'passport', issueDate: '2022-02-01', expiryDate: plus(65) })).body;
    expect(await sendDocumentWarnings(t.app)).toBe(1);
    await getRuntime(t.app).idle();
    return { trip, doc };
  }

  it('goes to grown-ups, has no button, and ends when the passport is put right', async () => {
    const { doc } = await warned();
    const [mine] = await feed(t.cookie);
    expect(mine).toMatchObject({ kind: 'trip' });
    expect(mine!.actions).toBeUndefined();
    expect(mine!.outcome).toBeUndefined();
    expect(await feed(kit.cookie)).toEqual([]);
    await t.api('PATCH', `/api/trips/documents/${doc.id}`, { expiryDate: '2034-01-01' });
    await flush();
    expect((await feed(t.cookie))[0]!.outcome).toBe('done');
  });

  it('ends when the trip is deleted, and stays while the problem is still there', async () => {
    const { trip } = await warned();
    await flush();
    expect((await feed(t.cookie))[0]!.outcome).toBeUndefined();
    await t.api('DELETE', `/api/trips/${trip.id}`);
    await flush();
    expect((await feed(t.cookie))[0]!.outcome).toBe('done');
  });
});
