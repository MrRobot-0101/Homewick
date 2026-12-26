import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** The name of a spot picked on the map. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  pin: undefined as unknown as (p: { lat: number; lon: number }) => Promise<void>,
  name: undefined as unknown as { value: string; onChange(e: { target: { value: string } }): void },
  drop: undefined as unknown as () => void,
  nearest: [] as ({ name: string; address: string } | Error)[],
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdmin: false }) }));
vi.mock('./data', () => ({
  useMapStatus: () => ({ tiles: true, search: true, attribution: [] }),
  searchPlaces: async () => [],
  reversePlace: async () => {
    const next = seen.nearest.shift()!;
    if (next instanceof Error) throw next;
    return next;
  },
}));
vi.mock('./LazyPlaceMap', () => ({ LazyPlaceMap: (p: { onPin: typeof seen.pin }) => ((seen.pin = p.onPin), null) }));
vi.mock('./MapCredit', () => ({ MapCredit: () => null }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: (p: typeof seen.name & { maxLength?: number }) => (p.maxLength === 120 && (seen.name = p), null),
  Button: (p: { children: ReactNode; onClick?: () => void }) => (p.children === 'Or drop a pin on the map' && (seen.drop = p.onClick!), null),
  Checkbox: () => null,
  LoadingBlock: () => null,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { PlacePicker } from './PlacePicker';

async function open() {
  const root = createRoot(page.container());
  await act(async () => root.render(<PlacePicker initial={null} onClose={() => undefined} onPick={() => undefined} />));
  await act(async () => seen.drop());
  return async (found: (typeof seen.nearest)[number]) => {
    seen.nearest.push(found);
    await act(async () => seen.pin({ lat: 51.5, lon: -2.5 }));
  };
}

describe('moving the pin', () => {
  it('brings the new spot’s name with it', async () => {
    const tap = await open();
    await tap({ name: '12 Example Road', address: '12 Example Road, Sampletown' });
    expect(seen.name.value).toBe('12 Example Road');
    await tap({ name: '5 Sample Close', address: '5 Sample Close, Sampletown' });
    expect(seen.name.value).toBe('5 Sample Close');
    await tap(new Error('no answer'));
    expect(seen.name.value).toBe('Pinned place');
  });

  it('keeps a name that was typed', async () => {
    const tap = await open();
    await tap({ name: '12 Example Road', address: '12 Example Road, Sampletown' });
    await act(async () => seen.name.onChange({ target: { value: 'Robin’s party' } }));
    await tap({ name: '5 Sample Close', address: '5 Sample Close, Sampletown' });
    expect(seen.name.value).toBe('Robin’s party');
  });
});
