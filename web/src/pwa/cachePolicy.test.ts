import { describe, expect, it } from 'vitest';
import { apiRequestIsCacheable, responseIsCacheable } from './cachePolicy';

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
});
