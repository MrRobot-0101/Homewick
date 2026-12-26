import { describe, expect, it } from 'vitest';
import { carerChange } from './Settings';

describe('ticking a carer', () => {
  it('sends only that one person', () => {
    expect(carerChange('m2', false)).toEqual({ carer: { id: 'm2', on: false } });
    expect(carerChange('m3', true)).toEqual({ carer: { id: 'm3', on: true } });
  });
});
