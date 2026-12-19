import { describe, expect, it } from 'vitest';
import type { ModuleKey } from '@homewick/shared';
import { quickActionsFor } from './quickActions';

const except = (...off: ModuleKey[]) => (m: ModuleKey) => !off.includes(m);

describe('quickActionsFor', () => {
  it('offers all four when everything is on', () => {
    expect(quickActionsFor(except(), true)).toEqual(['event', 'list', 'ember', 'photos']);
  });
  it('drops Add photos when photos is off', () => {
    expect(quickActionsFor(except('photos'), true)).toEqual(['event', 'list', 'ember']);
  });
  it('drops Add to list when lists is off', () => {
    expect(quickActionsFor(except('lists'), true)).toEqual(['event', 'ember', 'photos']);
  });
  it('drops Ember when it is not available', () => {
    expect(quickActionsFor(except(), false)).toEqual(['event', 'list', 'photos']);
  });
  it('keeps Add event when everything else is off', () => {
    expect(quickActionsFor(except('photos', 'lists'), false)).toEqual(['event']);
    expect(quickActionsFor(except('photos'), false)).toEqual(['event', 'list']);
  });
});
