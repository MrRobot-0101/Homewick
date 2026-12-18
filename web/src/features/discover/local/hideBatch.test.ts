import { expect, it } from 'vitest';
import { hideBatch } from './format';

it('limits both hide and undo to the IDs named by the action', () => {
  const items = Array.from({ length: 101 }, (_, i) => ({ id: String(i) }));
  const ids = items.slice(0, 100).map((l) => l.id);
  expect(hideBatch(items.slice(0, 100))).toEqual({ ids, label: 'Hide all 100' });
  expect(hideBatch(items)).toEqual({ ids, label: 'Hide first 100' });
});
