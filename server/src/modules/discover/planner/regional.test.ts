import { describe, expect, it } from 'vitest';
import { cellDue } from './regional.js';

const now = Date.parse('2026-12-15T12:00:00Z');
const ago = (min: number) => new Date(now - min * 60_000).toISOString();
const ahead = (min: number) => new Date(now + min * 60_000).toISOString();

describe('when an area is due a catalogue fetch', () => {
  it('fetches an area never asked for straight away', () => {
    expect(cellDue(undefined, now)).toBe(true);
  });
  it('waits out a "not ready, try in 15 minutes" and retries as soon as it has passed', () => {
    expect(cellDue({ fetched_at: null, last_error: 'unavailable', next_try_at: ahead(5) }, now)).toBe(false);
    expect(cellDue({ fetched_at: null, last_error: 'unavailable', next_try_at: ago(1) }, now)).toBe(true);
  });
  it('refreshes a good area every 6 hours, not every 15 minutes', () => {
    expect(cellDue({ fetched_at: ago(30), last_error: null, next_try_at: null }, now)).toBe(false);
    expect(cellDue({ fetched_at: ago(6 * 60), last_error: null, next_try_at: null }, now)).toBe(true);
  });
});
