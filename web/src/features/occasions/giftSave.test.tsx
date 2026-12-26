import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { GiftIdea } from '@homewick/shared';

/** The present sheet, while someone else is shopping. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ typed: {} as Record<string, (e: { target: { value: string } }) => void>, status: undefined as unknown as (s: string) => void, sent: [] as unknown[], adult: true, files: 0 }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'mum' }, isAdult: seen.adult }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [] }));
vi.mock('../../lib/licence', () => ({ PlusButton: () => null }));
vi.mock('../attachments/Attachments', () => ({ Attachments: () => ((seen.files += 1), null) }));
vi.mock('./api', () => ({
  useOccasions: () => ({ data: [] }),
  usePeople: () => ({ data: [] }),
  useOccasionsSettings: () => ({ data: undefined }),
  useSaveGift: () => ({ mutate: (v: unknown) => void seen.sent.push(v), isPending: false }),
  useDeleteGift: () => ({ mutate: () => undefined }),
}));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextArea: (p: { onChange: (e: { target: { value: string } }) => void }) => ((seen.typed.notes = p.onChange), null),
  TextInput: () => null,
  Select: () => null,
  Switch: () => null,
  Button: () => null,
  confirmDialog: async () => true,
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({
  Choice: (p: { onChange: (s: string) => void }) => ((seen.status = p.onChange), null),
  Group: ({ children }: { children: ReactNode }) => children,
  FormError: () => null,
  MemberChips: () => null,
  MoneyInput: () => null,
  RecipientPicker: () => null,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { GiftEditor } from './GiftEditor';

afterEach(() => (seen.sent.length = 0));

const lego = {
  id: 'g1',
  recipient: { type: 'member', id: 'kit' },
  name: 'Lego',
  price: 25,
  shop: '',
  link: '',
  occasionId: null,
  buyerId: null,
  status: 'idea',
  notes: '',
  hiddenFrom: [],
  hideFromChildren: false,
  createdBy: 'mum',
} as unknown as GiftIdea;

async function open(gift: GiftIdea = lego) {
  const root = createRoot(page.container());
  await act(async () => root.render(<GiftEditor target={{ gift }} onClose={() => undefined} />));
  return () => act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
}

describe('saving a present', () => {
  it('sends only what was changed here, so “Bought it” from another phone stays', async () => {
    const save = await open();
    await act(async () => seen.typed.notes!({ target: { value: 'The space one' } }));
    await save();
    expect(seen.sent).toEqual([{ id: 'g1', input: { notes: 'The space one' } }]);
  });

  it('says who is buying when a bought present is taken back a step', async () => {
    for (const buyerId of ['dad', null]) {
      const save = await open({ ...lego, status: 'given', buyerId });
      await act(async () => seen.status('bought'));
      await save();
      expect(seen.sent.pop()).toEqual({ id: 'g1', input: { status: 'bought', buyerId } });
    }
  });

  it('still says how far along it is when that is changed here', async () => {
    const save = await open();
    await act(async () => seen.status('bought'));
    await save();
    expect(seen.sent).toEqual([{ id: 'g1', input: { status: 'bought' } }]);
  });
});

describe('the receipt part of a present', () => {
  const shown = async (adult: boolean, createdBy: string) => {
    seen.adult = adult;
    seen.files = 0;
    await open({ ...lego, createdBy });
    seen.adult = true;
    return seen.files > 0;
  };

  it('is there for a grown-up, and for a child on their own idea only', async () => {
    expect(await shown(true, 'dad')).toBe(true);
    expect(await shown(false, 'mum')).toBe(true);
    expect(await shown(false, 'dad')).toBe(false);
  });
});
