import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiRequestError } from '../../lib/api';
import { withParentPin } from '../auth/ParentPin';
import { retentionPinPrompt, saveRetention } from './api';

// The PIN dialog itself: here it types 1234, or is cancelled.
const dialog = vi.hoisted(() => ({ cancel: false }));
vi.mock('../auth/ParentPin', () => {
  const withParentPin = vi.fn(async (_opts: unknown, run: (pin: string) => Promise<unknown>) => (dialog.cancel ? null : run('1234')));
  return {
    withParentPin,
    withParentPinIfAsked: async (opts: unknown, run: (pin?: string) => Promise<unknown>) => {
      try {
        return await run();
      } catch (err) {
        if ((err as { code?: string }).code === 'parent_pin_required') return withParentPin(opts, run);
        throw err;
      }
    },
  };
});

const kept = { activityDays: 365, trashDays: 7 };
const needsPin = () => new ApiRequestError(403, 'parent_pin_required', 'Enter your PIN to confirm this.');

describe('keeping history for less time', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.mocked(withParentPin).mockClear();
    dialog.cancel = false;
  });

  it('asks for the PIN when the server does, and sends it with the change', async () => {
    const put = vi.spyOn(api, 'put').mockRejectedValueOnce(needsPin()).mockResolvedValueOnce(kept);
    expect(await saveRetention({ trashDays: 7 })).toEqual(kept);
    expect(put.mock.calls.map((c) => c[1])).toEqual([{ trashDays: 7 }, { trashDays: 7, parentPin: '1234' }]);
    expect(vi.mocked(withParentPin).mock.calls[0]![0]).toEqual(retentionPinPrompt({ trashDays: 7 }));
  });

  it('changes nothing when the dialog is cancelled', async () => {
    dialog.cancel = true;
    const put = vi.spyOn(api, 'put').mockRejectedValueOnce(needsPin());
    expect(await saveRetention({ activityDays: 30 })).toBeNull();
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('says which history it is', () => {
    expect(retentionPinPrompt({ trashDays: 7 }).title).toContain('deleted things');
    expect(retentionPinPrompt({ activityDays: 30 }).title).toContain('activity log');
  });
});
