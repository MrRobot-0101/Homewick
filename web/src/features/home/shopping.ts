/**
 * What the shopping card on Today shows. Pure, so it can be tested without a browser
 * (server/src/test/home-shopping.test.ts).
 */
import type { ID, ListItem } from '@homewick/shared';

/**
 * The items to show as chips, newest first: everything still to get, plus anything ticked off a moment ago
 * on this screen (`lingering`), which keeps its place, struck through, so it can be put back.
 * `hidden` is how many items still to get did not fit.
 */
export function shoppingChips(items: readonly ListItem[], lingering: ReadonlySet<ID>, limit: number): { shown: ListItem[]; toGet: number; hidden: number } {
  const shown = items
    .filter((i) => !i.done || lingering.has(i.id))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
  const toGet = items.reduce((n, i) => n + (i.done ? 0 : 1), 0);
  const hidden = Math.max(0, toGet - shown.filter((i) => !i.done).length);
  return { shown, toGet, hidden };
}

/** What an item is called on screen: "Milk", or "Milk × 2". */
export const itemName = (item: Pick<ListItem, 'text' | 'quantity'>): string => (item.quantity ? `${item.text} × ${item.quantity}` : item.text);

/** The button's name: what tapping it does, with the words on the chip in it. */
export const tickLabel = (item: Pick<ListItem, 'text' | 'quantity' | 'done'>): string => (item.done ? `Put back ${itemName(item)}` : `Tick off ${itemName(item)}`);

/** What a screen reader hears once the tap has happened. */
export const tickAnnouncement = (item: Pick<ListItem, 'text'>, done: boolean): string => `${item.text} ${done ? 'ticked off' : 'put back'}`;
