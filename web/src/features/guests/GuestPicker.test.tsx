import { expect, it, vi } from 'vitest';

/** Choosing a saved guest from the keyboard. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const added = vi.hoisted(() => vi.fn());
vi.mock('./data', () => {
  const guests = [
    { id: 'brian', name: 'Brian' },
    { id: 'briony', name: 'Briony' },
  ];
  return { useGuests: () => guests, useGuestMap: () => new Map(), useGuestMutations: () => ({ create: { mutate: added, isPending: false } }) };
});
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdult: true }) }));
vi.mock('../../ui', () => ({ toastError: () => undefined }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GuestPicker } from './GuestPicker';

interface Box {
  onFocus(): void;
  onChange(e: { target: { value: string } }): void;
  onKeyDown(e: { key: string; preventDefault(): void }): void;
  'aria-activedescendant'?: string;
}

it('takes the row the arrow keys are on when Enter is pressed, and nobody before a row is chosen', async () => {
  const changed = vi.fn();
  await act(async () => createRoot(page.container()).render(<GuestPicker value={[]} onChange={changed} />));
  const box = () => page.propsOf<Box>('input');
  const press = (key: string) => act(async () => box().onKeyDown({ key, preventDefault: () => undefined }));
  await act(async () => box().onFocus());
  await act(async () => box().onChange({ target: { value: 'Bri' } }));

  await press('Enter');
  expect(changed).not.toHaveBeenCalled();
  expect(added).not.toHaveBeenCalled();

  // Down past both names and "Add", round to the top again, then back up one to "Add" and one more to Briony.
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) await press(key);
  expect(box()['aria-activedescendant']).toMatch(/-1$/);
  await press('Enter');
  expect(changed).toHaveBeenCalledWith(['briony']);
  expect(added).not.toHaveBeenCalled();
});
