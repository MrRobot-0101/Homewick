import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSessionOwner } from '../../lib/sessionOwner';
import { followCommand } from './api';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('following up a slow device', () => {
  it('asks and says nothing once someone else is signed in', async () => {
    const asked = vi.fn(async () => Response.json({ outcome: 'confirmed' }));
    vi.stubGlobal('fetch', asked);
    setSessionOwner('anna');
    const outcome = followCommand({ outcome: 'pending', commandId: 'c1' } as never, 'Hall light');
    setSessionOwner('ben');
    await vi.advanceTimersByTimeAsync(2_000);
    await expect(outcome).resolves.toBeNull();
    expect(asked).not.toHaveBeenCalled();
  });
});
