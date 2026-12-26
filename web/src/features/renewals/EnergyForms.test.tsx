import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EnergyTariff } from '@homewick/shared';

/** “Your tariff”: the page around the form is told when saving is over, even if the form has gone by then. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const toasts = vi.hoisted(() => [] as string[]);
/** What the price-cap form was last given. */
const seen = vi.hoisted(() => ({ choose: undefined as undefined | ((v: string) => void), boxes: [] as { onChange: (e: unknown) => void }[] }));
vi.mock('../../ui', () => ({
  Button: () => null,
  Field: ({ children }: { children: unknown }) => children,
  Modal: ({ children }: { children: unknown }) => children,
  SegmentedControl: (p: { onChange: (v: string) => void }) => ((seen.choose = p.onChange), null),
  Switch: () => null,
  TextInput: (p: (typeof seen.boxes)[number]) => (seen.boxes.push(p), null),
  toast: (text: string) => void toasts.push(text),
  toastError: () => undefined,
}));

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { until } from '../../test/page';
import { useDeleteRenewal } from './api';
import { capQuarters, QuoteSheet, TariffForm } from './EnergyForms';

afterEach(() => vi.unstubAllGlobals());

describe('saving the tariff', () => {
  it('finishes although the first save swaps the form for the comparison', async () => {
    let answer!: () => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = () => resolve(new Response('{"updatedAt":"x"}', { status: 200 })))));
    const tariff = { type: 'variable', exitFee: 0, electricityUnitRate: 25, electricityStandingCharge: 50, gasUnitRate: null, gasStandingCharge: null } as EnergyTariff;
    const busy: boolean[] = [];
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <TariffForm tariff={tariff} formId="t" onBusy={(b) => busy.push(b)} />
        </QueryClientProvider>,
      ),
    );
    await act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
    await until(act, () => Boolean(answer));
    await act(async () => root.unmount());
    await act(async () => answer());
    await until(act, () => busy.length === 2);
    expect(busy).toEqual([true, false]);
  });
});

describe('deleting a renewal', () => {
  it('says so, although its page is left before the server answers', async () => {
    let answer!: () => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = () => resolve(new Response('{"ok":true}', { status: 200 })))));
    function Press() {
      const remove = useDeleteRenewal();
      return <form onSubmit={() => remove.mutate('r1')} />;
    }
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Press />
        </QueryClientProvider>,
      ),
    );
    await act(async () => page.propsOf<{ onSubmit: () => void }>('form').onSubmit());
    await until(act, () => Boolean(answer));
    await act(async () => root.unmount());
    await act(async () => answer());
    await until(act, () => toasts.includes('Deleted'));
  });
});

describe('typing in the price cap', () => {
  it('offers this quarter and the next only near the end of a quarter', () => {
    expect(capQuarters('2026-11-20')).toBeNull();
    expect(capQuarters('2027-01-02')).toBeNull();
    expect(capQuarters('2026-12-28')).toEqual([
      { value: '2026-10-01', label: 'Oct–Dec 2026' },
      { value: '2027-01-01', label: 'Jan–Mar 2027' },
    ]);
  });

  it('asks which months the figures are for before saving them then', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));
    const sent: Record<string, unknown>[] = [];
    vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => (sent.push(JSON.parse(String(init.body)) as Record<string, unknown>), Response.json({})));
    const root = createRoot(page.container());
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <QuoteSheet target={{ priceCap: true, hasGas: false }} onClose={() => undefined} />
        </QueryClientProvider>,
      ),
    );
    // The boxes of each drawing, in order: name, electricity unit rate, electricity standing charge.
    await act(async () => seen.boxes.at(-2)!.onChange({ target: { value: '26' } }));
    await act(async () => seen.boxes.at(-1)!.onChange({ target: { value: '52' } }));
    const save = () => act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
    await save();
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(sent).toEqual([]);
    await act(async () => seen.choose!('2027-01-01'));
    await save();
    await until(act, () => sent.length === 1);
    expect(sent[0]).toMatchObject({ isPriceCap: true, periodFrom: '2027-01-01', electricityUnitRate: 26, electricityStandingCharge: 52 });
    await act(async () => root.unmount());
    vi.useRealTimers();
  });
});
