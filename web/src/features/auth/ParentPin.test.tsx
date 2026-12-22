import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../../lib/api';
import { withParentPinIfAsked } from './ParentPin';

const refused = (code: string) => new ApiRequestError(403, code, 'No');

describe('asking for the PIN only when the server does', () => {
  it('sends the change without a PIN first, and does not ask when that is enough', async () => {
    const run = vi.fn(async (_pin?: string) => 'saved');
    expect(await withParentPinIfAsked({ title: 'Save?' }, run)).toBe('saved');
    expect(run.mock.calls).toEqual([[]]);
  });

  it('opens the PIN prompt when the server asks for one', async () => {
    const run = vi.fn((_pin?: string) => Promise.reject(refused('parent_pin_required')));
    // No prompt is mounted in this test, so reaching for it is what shows.
    await expect(withParentPinIfAsked({ title: 'Save?' }, run)).rejects.toThrow('The PIN prompt is not ready yet');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('passes every other refusal on', async () => {
    const err = refused('managed_by_cloud');
    await expect(withParentPinIfAsked({ title: 'Save?' }, () => Promise.reject(err))).rejects.toBe(err);
  });
});
