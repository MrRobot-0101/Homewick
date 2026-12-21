/** The demo household never reads a council notice: it does not even try to go outside. */
import { afterEach, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { councilState } from './council/index.js';

vi.mock('../../core/demo.js', async (orig) => ({ ...(await orig<typeof import('../../core/demo.js')>()), networkGuardActive: () => true }));

let t: TestApp;
afterEach(async () => {
  await t?.close();
});

it('makes no request for the council notice while the demo network guard is on', async () => {
  t = await createTestApp();
  const asked: string[] = [];
  councilState(t.app).fetch = async (input) => {
    asked.push(String(input));
    return new Response('', { status: 200 });
  };
  t.app.db.prepare(`INSERT INTO home_council (id, council_id, council_name, provider, uprn, created_at) VALUES (1, 'WyreCouncil', 'Wyre Council', 'helper', '100000000001', '2026-12-01T00:00:00Z')`).run();
  await councilState(t.app).tick();
  expect(asked).toEqual([]);
});
