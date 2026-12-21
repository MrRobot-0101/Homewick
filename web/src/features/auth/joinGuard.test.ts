import { describe, expect, it, vi } from 'vitest';
import { askBeforeReplacing, replaceSessionQuestion, whoWouldBeSignedOut } from './joinGuard';

const sam = { id: 'm1', name: 'Sam' };

describe('opening an invite on a device that is already signed in', () => {
  it('names who would be signed out, but not for their own invite or when nobody is signed in', () => {
    expect(whoWouldBeSignedOut(sam, null)).toEqual(sam);
    expect(whoWouldBeSignedOut(sam, 'm2')).toEqual(sam);
    expect(whoWouldBeSignedOut(sam, 'm1')).toBeNull();
    expect(whoWouldBeSignedOut(null, 'm2')).toBeNull();
  });

  it('asks in plain words with Continue and Cancel', () => {
    const q = replaceSessionQuestion(sam);
    expect(q.body).toBe('This device is signed in as Sam. Open this invite as a new person here? Sam will be signed out on this device.');
    expect(q.confirmLabel).toBe('Continue');
    expect(q.cancelLabel).toBe('Cancel');
  });

  it('sends the explicit flag only after Continue', async () => {
    const ask = vi.fn(async () => true);
    expect(await askBeforeReplacing(sam, ask)).toEqual({ replaceSession: true });
    expect(ask).toHaveBeenCalledOnce();
  });

  it('leaves everything alone after Cancel', async () => {
    expect(await askBeforeReplacing(sam, async () => false)).toBeNull();
  });

  it('does not ask, and sends no flag, when nobody would be signed out', async () => {
    const ask = vi.fn(async () => true);
    expect(await askBeforeReplacing(null, ask)).toEqual({});
    expect(ask).not.toHaveBeenCalled();
  });
});
