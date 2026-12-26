import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { Medicine } from '@homewick/shared';

/** The medicine editor and the sheet for ticking off a dose: what they send, and what they keep when the answer is no. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
type Box = { value: string; onChange: (e: { target: { value: string } }) => void };
const seen = vi.hoisted(() => ({ boxes: [] as unknown[], note: undefined as unknown, notesShown: 0, toasts: [] as string[] }));

vi.mock('../../ui', async () => {
  const { useEffect } = await import('react');
  /** The sheet's note box, counted while it is on screen. */
  function TextArea(p: { value: string; placeholder?: string }) {
    const note = p.placeholder === 'With breakfast';
    if (note) seen.note = p;
    useEffect(() => {
      if (!note) return;
      seen.notesShown++;
      return () => void seen.notesShown--;
    }, [note]);
    return null;
  }
  return {
    TextArea,
    Modal: ({ children }: { children: ReactNode }) => children,
    Field: ({ children }: { children: ReactNode }) => children,
    TextInput: (p: unknown) => (seen.boxes.push(p), null),
    Button: () => null,
    IconButton: () => null,
    SegmentedControl: () => null,
    Select: () => null,
    Switch: () => null,
    confirmDialog: async () => true,
    toast: (text: string) => void seen.toasts.push(text),
    toastError: () => undefined,
  };
});
vi.mock('../../lib/hooks', () => ({ useSettings: () => ({ timezone: 'Europe/London' }), useTimeFormatter: () => () => '' }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { until } from '../../test/page';
import { useLogDose } from './doses';
import { MedicineEditor } from './Editor';

let sent: { path: string; body: Record<string, unknown> }[];
let answer: () => Response;
beforeEach(() => {
  sent = [];
  seen.boxes = [];
  answer = () => Response.json({ recentLogs: [] });
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (init.method !== 'GET') sent.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return answer();
  });
});

const client = new QueryClient();
const show = (node: ReactNode) => <QueryClientProvider client={client}>{node}</QueryClientProvider>;
const submit = () => act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
const box = (value: string) => (seen.boxes as Box[]).filter((b) => b.value === value).at(-1)!;

describe('changing a medicine', () => {
  it('sends only the field that was edited, although the stock moved meanwhile', async () => {
    const med = { id: 'm1', name: 'Tablet', strength: '10 mg', dose: '1 tablet', instructions: '', prescriber: '', schedule: 'daily', times: ['08:00'], weekdays: [], minHoursBetween: null, maxPer24h: null, startDate: '2026-12-01', endDate: null, stock: 20, lowStockAt: 5, active: true } as unknown as Medicine;
    const root = createRoot(page.container());
    await act(async () => root.render(show(<MedicineEditor memberId="a" whose="your" med={med} onClose={() => undefined} />)));
    await act(async () => root.render(show(<MedicineEditor memberId="a" whose="your" med={{ ...med, stock: 19 }} onClose={() => undefined} />)));
    await act(async () => box('1 tablet').onChange({ target: { value: '2 tablets' } }));
    await submit();
    await until(act, () => sent.length === 1);
    expect(sent[0]!.body).toEqual({ dose: '2 tablets' });
    await act(async () => root.unmount());
  });
});

describe('ticking off a dose the server already has', () => {
  it('keeps the sheet open, with the note', async () => {
    let more!: ReturnType<typeof useLogDose>['more'];
    function Screen() {
      const logger = useLogDose();
      more = logger.more;
      return logger.ui;
    }
    const root = createRoot(page.container());
    await act(async () => root.render(show(<Screen />)));
    await act(async () => more({ medicineId: 'm1', name: 'Tablet', whose: 'your', schedule: 'daily', time: '00:00', canOverride: false }));
    await act(async () => (seen.note as Box).onChange({ target: { value: 'With breakfast' } }));
    answer = () => Response.json({ error: 'already_logged', message: 'The 00:00 dose was already taken.' }, { status: 409 });
    await submit();
    await until(act, () => seen.toasts.includes('The 00:00 dose was already taken.'));
    expect(sent[0]!.body).toMatchObject({ time: '00:00', note: 'With breakfast' });
    expect(seen.notesShown).toBe(1);
    expect((seen.note as Box).value).toBe('With breakfast');
    await act(async () => root.unmount());
  });
});
