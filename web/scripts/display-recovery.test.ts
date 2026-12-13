import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayServerHealthy, displayRefreshDelay, recoveryAllowed } from '../../web/src/features/display/recovery.ts';

test('kiosk health checks reject a proxy sign-in page, HTTP errors and malformed health replies', async () => {
  const response = (value: Response): typeof fetch => async () => value;
  assert.equal(await displayServerHealthy(response(Response.json({ ok: true, name: 'hearth' }))), true);
  assert.equal(await displayServerHealthy(response(Response.json({ ok: true, name: 'homewick' }))), true);
  for (const value of [
    new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }),
    Response.json({ ok: true, name: 'proxy' }),
    Response.json({ ok: false, name: 'hearth' }),
    Response.json({ ok: true, name: 'hearth' }, { status: 503 }),
    new Response('invalid', { headers: { 'content-type': 'application/json' } }),
  ]) assert.equal(await displayServerHealthy(response(value)), false);
  assert.equal(await displayServerHealthy(async () => { throw new Error('offline'); }), false);
});
test('scheduled refresh is capped at roughly six hours and retains the early morning refresh', () => {
  const hour = 60 * 60_000;
  assert.equal(displayRefreshDelay(new Date(2026, 11, 11, 12), 0), 6 * hour);
  assert.equal(displayRefreshDelay(new Date(2026, 11, 11, 3), 0), hour);
  assert.equal(displayRefreshDelay(new Date(2026, 11, 11, 4), 0), 6 * hour);
  assert.equal(displayRefreshDelay(new Date(2026, 11, 11, 12), 100 * hour), 6 * hour + 10 * 60_000);
});
test('automatic crash recovery is throttled for the same tab', () => {
  const now = 1_800_000_000_000;
  assert.equal(recoveryAllowed(0, now), true);
  assert.equal(recoveryAllowed(now - 1000, now), false);
  assert.equal(recoveryAllowed(now - 5 * 60_000, now), true);
});
