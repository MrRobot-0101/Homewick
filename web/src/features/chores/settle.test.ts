import { describe, expect, it } from 'vitest';
import { settle } from './settle';

const c = (id: string, done: boolean) => ({ id, done });

describe('settle', () => {
  it('puts unfinished chores first and finished ones in the completed group', () => {
    const r = settle([c('a', true), c('b', false), c('c', true), c('d', false)], new Set());
    expect(r.open.map((o) => o.id)).toEqual(['b', 'd']);
    expect(r.completed.map((o) => o.id)).toEqual(['a', 'c']);
  });

  it('keeps a just-ticked chore in place until its undo window ends', () => {
    const r = settle([c('a', false), c('b', true), c('c', false)], new Set(['b']));
    expect(r.open.map((o) => o.id)).toEqual(['a', 'b', 'c']);
    expect(r.completed).toEqual([]);
  });
});
