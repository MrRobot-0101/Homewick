/**
 * The shopping card on Today (web/src/features/home/shopping.ts): which items it shows while some are being
 * ticked off, how many it says are left, and the words a screen reader hears. Pure logic, no browser.
 */
import { describe, expect, it } from 'vitest';
import { nameContainsLabel, type ListItem } from '@homewick/shared';
import { itemName, shoppingChips, tickAnnouncement, tickLabel } from '../../../web/src/features/home/shopping';

let n = 0;
const item = (text: string, extra: Partial<ListItem> = {}): ListItem => ({
  id: `i${++n}`,
  listId: 'shop',
  text,
  quantity: '',
  section: '',
  notes: '',
  done: false,
  doneBy: null,
  doneAt: null,
  assigneeId: null,
  dueDate: null,
  sortOrder: n,
  createdBy: null,
  createdAt: new Date(Date.UTC(2026, 11, 12, 9, n)).toISOString(),
  ...extra,
});

describe('shoppingChips', () => {
  it('shows what is still to get, newest first, and leaves out what was ticked off before', () => {
    const milk = item('Milk');
    const old = item('Eggs', { done: true });
    const bread = item('Bread');
    const { shown, toGet, hidden } = shoppingChips([milk, old, bread], new Set(), 6);
    expect(shown.map((i) => i.text)).toEqual(['Bread', 'Milk']);
    expect(toGet).toBe(2);
    expect(hidden).toBe(0);
  });

  it('keeps an item just ticked off in its place, without counting it as still to get', () => {
    const milk = item('Milk');
    const bread = item('Bread', { done: true });
    const jam = item('Jam');
    const { shown, toGet, hidden } = shoppingChips([milk, bread, jam], new Set([bread.id]), 6);
    expect(shown.map((i) => i.text)).toEqual(['Jam', 'Bread', 'Milk']);
    expect(toGet).toBe(2);
    expect(hidden).toBe(0);
  });

  it('says how many more are on the list than fit on the card', () => {
    const items = Array.from({ length: 9 }, (_, i) => item(`Thing ${i}`));
    expect(shoppingChips(items, new Set(), 6)).toMatchObject({ toGet: 9, hidden: 3 });
    // One of the six shown is ticked off but still showing: eight left to get, five of them shown.
    const ticked = { ...items[8]!, done: true };
    const after = shoppingChips([...items.slice(0, 8), ticked], new Set([ticked.id]), 6);
    expect(after.shown).toHaveLength(6);
    expect(after).toMatchObject({ toGet: 8, hidden: 3 });
    // Once it has gone, the next one moves up.
    expect(shoppingChips([...items.slice(0, 8), ticked], new Set(), 6)).toMatchObject({ toGet: 8, hidden: 2 });
  });

  it('a tick made on another phone takes the item off straight away', () => {
    const milk = item('Milk', { done: true });
    expect(shoppingChips([milk], new Set(), 6)).toMatchObject({ shown: [], toGet: 0, hidden: 0 });
  });
});

describe('words', () => {
  it('names the button by what it does, with the words on the chip in it', () => {
    const milk = item('Milk');
    expect(tickLabel(milk)).toBe('Tick off Milk');
    expect(tickLabel({ ...milk, done: true })).toBe('Put back Milk');
    const eggs = item('Eggs', { quantity: '12' });
    expect(tickLabel(eggs)).toBe('Tick off Eggs × 12');
    expect(nameContainsLabel(tickLabel(eggs), 'Eggs × 12')).toBe(true);
    expect(itemName(eggs)).toBe('Eggs × 12');
  });

  it('says what happened', () => {
    expect(tickAnnouncement(item('Milk'), true)).toBe('Milk ticked off');
    expect(tickAnnouncement(item('Milk'), false)).toBe('Milk put back');
  });
});
