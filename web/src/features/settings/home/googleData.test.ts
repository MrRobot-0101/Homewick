import { afterEach, describe, expect, it, vi } from 'vitest';
import { setSessionOwner } from '../../../lib/sessionOwner';
import { ownAnswer } from './googleData';

describe('an answer about one member’s Google connection', () => {
  afterEach(() => setSessionOwner(null));

  it('is used while they are still signed in', () => {
    const use = vi.fn();
    const options = ownAnswer<string, void>(use);
    setSessionOwner('anna');
    const stillHere = options.onMutate();
    options.onSuccess('status', undefined, stillHere);
    expect(use).toHaveBeenCalledWith('status', undefined);
  });

  it('is dropped once they have signed out, whoever signs in next', () => {
    const use = vi.fn();
    const options = ownAnswer<string, void>(use);
    setSessionOwner('anna');
    const stillHere = options.onMutate();
    setSessionOwner(null);
    options.onSuccess('status', undefined, stillHere);
    setSessionOwner('ben');
    options.onSuccess('status', undefined, stillHere);
    expect(use).not.toHaveBeenCalled();
  });
});
