import { describe, expect, it } from 'vitest';
import { changedFields, rebase } from './draft';

const opened = { name: 'Oak House', timeFormat: '24h', tags: ['a'] };

describe('a settings form left open while someone else saves', () => {
  it('follows their change in every field not edited here, and keeps what was', () => {
    const draft = { ...opened, name: 'Elm House' };
    const theirs = { ...opened, timeFormat: '12h' };
    expect(rebase(draft, opened, theirs)).toEqual({ name: 'Elm House', timeFormat: '12h', tags: ['a'] });
  });

  it('sends only the fields that were edited', () => {
    expect(changedFields(opened, { ...opened, tags: ['a'] })).toEqual({});
    expect(changedFields(opened, { ...opened, name: 'Elm House' })).toEqual({ name: 'Elm House' });
  });
});
