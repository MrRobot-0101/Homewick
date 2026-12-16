import { describe, expect, it } from 'vitest';
import { apiRequestIsCacheable, responseIsCacheable } from './cachePolicy';

const read = (pathname: string, destination = '') => apiRequestIsCacheable({ method: 'GET', pathname, destination });

describe('offline cache policy', () => {
  it('keeps ordinary read models for offline use', () => {
    for (const p of ['/api/events', '/api/members', '/api/lists', '/api/chores', '/api/meals/recipes', '/api/notifications', '/api/money/summary']) expect(read(p)).toBe(true);
  });
  it('never keeps navigations or downloads', () => {
    expect(read('/api/events', 'document')).toBe(false);
    expect(read('/api/events', 'image')).toBe(false);
    expect(apiRequestIsCacheable({ method: 'POST', pathname: '/api/events', destination: '' })).toBe(false);
  });
  it('never keeps private or secret areas', () => {
    for (const p of ['/api/admin/export', '/api/admin/backups', '/api/licence', '/api/licence/download', '/api/security/devices', '/api/settings', '/api/calendar/export', '/api/calendar/feeds', '/api/discover/feeds/links', '/api/auth/status', '/api/medicines/export', '/api/stream'])
      expect(read(p)).toBe(false);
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
