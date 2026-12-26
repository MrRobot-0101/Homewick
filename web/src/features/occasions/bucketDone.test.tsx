import { describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { BucketListItem } from '@homewick/shared';

/** “We did it!”, for something ticked off before. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ sent: [] as { notes?: string }[] }));
vi.mock('../../lib/licence', () => ({ PlusBadge: () => null, PlusButton: () => null, PlusLock: () => null }));
vi.mock('../attachments/Attachments', () => ({ Attachments: () => null }));
vi.mock('./api', () => ({ useBucketDone: () => ({ mutate: (v: { notes?: string }) => void seen.sent.push(v), isPending: false }) }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: () => null,
  TextArea: () => null,
  Button: () => null,
  toast: () => undefined,
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DoneSheet } from './BucketPage';

describe('ticking something off again', () => {
  it('keeps the line about how it went', async () => {
    const item = { id: 'b1', title: 'See the seals', doneNotes: 'Mia cried with joy' } as BucketListItem;
    await act(async () => createRoot(page.container()).render(<DoneSheet item={item} onClose={() => undefined} onDone={() => undefined} />));
    await act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
    expect(seen.sent[0]?.notes).toBe('Mia cried with joy');
  });
});
