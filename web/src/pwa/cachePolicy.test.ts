import { describe, expect, it } from 'vitest';
import { savedAtOf } from '../lib/freshness';
import { answerEndsCopy, apiRequestIsCacheable, copyToKeep, copyToServe, endsAtUpdate, responseIsCacheable } from './cachePolicy';

const read = (pathname: string, destination = '') => apiRequestIsCacheable({ method: 'GET', pathname, destination });

describe('offline cache policy', () => {
  it('keeps ordinary read models for offline use', () => {
    for (const p of ['/api/events', '/api/members', '/api/lists', '/api/chores', '/api/meals/recipes', '/api/notifications', '/api/money/summary', '/api/settings', '/api/licence']) expect(read(p)).toBe(true);
  });
  it('never keeps navigations or downloads', () => {
    expect(read('/api/events', 'document')).toBe(false);
    expect(read('/api/events', 'image')).toBe(false);
    expect(apiRequestIsCacheable({ method: 'POST', pathname: '/api/events', destination: '' })).toBe(false);
  });
  it('never keeps private or secret areas', () => {
    for (const p of ['/api/admin/export', '/api/admin/backups', '/api/licence/download', '/api/security/devices', '/api/calendar/export', '/api/calendar/feeds', '/api/discover/feeds/links', '/api/auth/status', '/api/medicines/export', '/api/stream'])
      expect(read(p)).toBe(false);
  });
  it('never keeps what only an admin may read, the activity log, or the reminders still to come', () => {
    for (const p of ['/api/integrations', '/api/integrations/sources/deal-feeds', '/api/activity', '/api/storage', '/api/onboarding', '/api/discover/admin/sources', '/api/discover/regional', '/api/discover/planner/children', '/api/notifications/upcoming'])
      expect(read(p), p).toBe(false);
    for (const p of ['/api/discover/planner', '/api/notifications']) expect(read(p), p).toBe(true);
  });
  it('never keeps one notification (it says whether it has been dealt with), but still keeps the feed', () => {
    expect(read('/api/notifications/item/abc123')).toBe(false);
    expect(read('/api/notifications')).toBe(true);
    expect(read('/api/notifications/unread-count')).toBe(true);
  });
  it('never keeps medicines, what was said to Ember, or where people are', () => {
    for (const p of [
      '/api/medicines', '/api/medicines/today', '/api/medicines/people/m1', '/api/medicines/abc',
      '/api/assistant/chat', '/api/assistant/conversations', '/api/assistant/conversations/c1', '/api/assistant/memory', '/api/assistant/personal',
      '/api/assistant/pending', '/api/assistant/briefing', '/api/admin/ember/children', '/api/admin/ember/children/conversations/c1',
      '/api/location', '/api/location/family', '/api/location/travel', '/api/location/settings', '/api/places', '/api/places/p1', '/api/place-reminders',
    ])
      expect(read(p), p).toBe(false);
  });
  it('never keeps the reads that gather from those areas, address searches, or who is in', () => {
    for (const p of ['/api/search', '/api/trash', '/api/geocode', '/api/geocode/lookup', '/api/smarthome', '/api/smarthome/summary', '/api/smarthome/display/controls', '/api/discover/planner/areas'])
      expect(read(p), p).toBe(false);
    for (const p of ['/api/smarthome/status', '/api/discover/planner']) expect(read(p), p).toBe(true);
  });
  it('drops a kept copy when Homewick refuses the address, or the answer is one never to keep', async () => {
    const own = (status: number) => Response.json({ error: 'refused', message: 'No' }, { status });
    const answer = (cacheControl: string) => Response.json([], { headers: { 'cache-control': cacheControl } });
    for (const status of [401, 403, 404]) expect(await answerEndsCopy(own(status)), String(status)).toBe(true);
    expect(await answerEndsCopy(answer('no-store'))).toBe(true);
    expect(await answerEndsCopy(answer('private, no-cache'))).toBe(false);
    expect(await answerEndsCopy(own(500))).toBe(false);
  });
  it('keeps the copy when the refusal is not Homewick’s own, as from a proxy while the server restarts', async () => {
    for (const status of [401, 403, 404]) {
      expect(await answerEndsCopy(new Response('404 page not found', { status })), String(status)).toBe(false);
      expect(await answerEndsCopy(new Response('<h1>Sign in</h1>', { status, headers: { 'content-type': 'text/html' } })), String(status)).toBe(false);
      expect(await answerEndsCopy(Response.json({ error: 'Not Found' }, { status })), String(status)).toBe(false);
      expect(await answerEndsCopy(new Response('{', { status, headers: { 'content-type': 'application/json' } })), String(status)).toBe(false);
    }
    expect(await answerEndsCopy(new Response('<h1>Welcome</h1>', { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } }))).toBe(false);
  });
  it('drops the kept notification list, and addresses that are not kept, when a new version takes over', () => {
    for (const p of ['/api/notifications', '/api/medicines']) expect(endsAtUpdate(p), p).toBe(true);
    for (const p of ['/api/events', '/api/notifications/unread-count']) expect(endsAtUpdate(p), p).toBe(false);
  });
  it('still keeps the switches the app needs to draw itself offline, and areas that only sound similar', () => {
    for (const p of ['/api/assistant/status', '/api/assistant/prefs', '/api/location/prefs', '/api/medicines-not-this', '/api/locations', '/api/placeholders']) expect(read(p), p).toBe(true);
  });
  it('refuses responses marked no-store or as a download', () => {
    const h = (o: Record<string, string>) => new Headers(o);
    expect(responseIsCacheable(200, h({}))).toBe(true);
    expect(responseIsCacheable(200, h({ 'cache-control': 'no-store' }))).toBe(false);
    expect(responseIsCacheable(200, h({ 'cache-control': 'private, No-Store' }))).toBe(false);
    expect(responseIsCacheable(200, h({ 'content-disposition': 'attachment; filename="x.tar.gz"' }))).toBe(false);
    expect(responseIsCacheable(206, h({}))).toBe(false);
  });
  it('marks a kept copy with when it was saved, and leaves the answer itself alone', async () => {
    const answer = Response.json([{ id: 1 }], { headers: { 'x-other': 'kept' } });
    const copy = copyToServe(copyToKeep(answer.clone(), 1_700_000_000_000));
    expect(savedAtOf(answer.headers)).toBeNull();
    expect(savedAtOf(copy.headers)).toBe(1_700_000_000_000);
    expect(copy.headers.get('x-other')).toBe('kept');
    expect(await copy.json()).toEqual([{ id: 1 }]);
  });
  it('dates a copy from before copies were marked by the server, and never takes one for a fresh answer', () => {
    const date = 'Tue, 22 Dec 2026 14:32:00 GMT';
    expect(savedAtOf(copyToServe(Response.json([], { headers: { date } })).headers)).toBe(Date.parse(date));
    expect(savedAtOf(copyToServe(Response.json([])).headers)).toBe(0);
  });
});
