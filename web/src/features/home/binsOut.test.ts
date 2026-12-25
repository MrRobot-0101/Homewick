import { describe, expect, it } from 'vitest';
import { phrase } from './BinsCard';
import { canPutOut, markPutOut, putOutText, type Collection } from './binsOut';

const bin = { id: 'b1', name: 'Green', color: '#0a0', icon: '' };
const col = (date: string, extra: Partial<Collection> = {}): Collection => ({ date, bins: [bin], moved: false, ...extra });

describe('canPutOut', () => {
  const now = new Date(2026, 11, 21, 18, 0);
  it('offers today and tomorrow only', () => {
    expect(canPutOut('2026-12-21', now)).toBe(true);
    expect(canPutOut('2026-12-22', now)).toBe(true);
    expect(canPutOut('2026-12-23', now)).toBe(false);
    expect(canPutOut('2026-12-20', now)).toBe(false);
  });
});

describe('putOutText', () => {
  const names = new Map([['m1', 'Sam']]);
  it('names the person when known', () => {
    expect(putOutText({ by: 'm1', at: 'x' }, (id) => names.get(id))).toBe('Put out by Sam');
  });
  it('says only "Put out" for the wall display or someone unknown', () => {
    expect(putOutText({ by: null, at: 'x' }, (id) => names.get(id))).toBe('Put out');
    expect(putOutText({ by: 'gone', at: 'x' }, (id) => names.get(id))).toBe('Put out');
  });
});

describe('markPutOut', () => {
  it('marks only that date and can take the mark back', () => {
    const list = [col('2026-12-21'), col('2026-12-28')];
    const marked = markPutOut(list, '2026-12-21', { by: 'm1', at: 'now' });
    expect(marked[0]?.putOut).toEqual({ by: 'm1', at: 'now' });
    expect(marked[1]?.putOut).toBeUndefined();
    expect(markPutOut(marked, '2026-12-21', null)[0]?.putOut).toBeNull();
    expect(list[0]?.putOut).toBeUndefined();
  });
  it('leaves other shapes alone', () => {
    const other = { bins: [] };
    expect(markPutOut(other, '2026-12-21', null)).toBe(other);
    expect(markPutOut(undefined, '2026-12-21', null)).toBeUndefined();
  });
});

describe('what the Bins card says', () => {
  const evening = new Date(2026, 11, 21, 18, 0);
  const morning = new Date(2026, 11, 22, 7, 0);
  it('asks for them to be put out until someone has', () => {
    expect(phrase('2026-12-22', evening)).toMatchObject({ title: 'Tonight — put them out', urgent: true });
    expect(phrase('2026-12-22', evening, true)).toEqual({ title: 'Tomorrow', sub: 'Tuesday 22 Dec', urgent: false });
    expect(phrase('2026-12-22', morning).urgent).toBe(true);
    expect(phrase('2026-12-22', morning, true)).toMatchObject({ title: 'Today', urgent: false });
  });
});
