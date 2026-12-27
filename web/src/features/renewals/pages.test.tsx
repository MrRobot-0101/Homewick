import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EnergyComparison, EnergyTariff, RenewalView } from '@homewick/shared';

/** What the Renewals pages say: the energy card and summary line, the fixed-deal reminder, and a term marked twice. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  renewals: [] as unknown[],
  comparison: undefined as unknown,
  boxes: [] as { value: string; placeholder?: string; onChange: (e: unknown) => void }[],
  answer: undefined as unknown,
  asked: [] as { body?: string }[],
  toasts: [] as string[],
  edits: [] as unknown[],
}));

vi.mock('../../lib/hooks', async (original) => ({ ...(await original<typeof import('../../lib/hooks')>()), useSettings: () => undefined }));
vi.mock('../../ui', () => ({
  Button: ({ children }: { children: unknown }) => children,
  Card: ({ children }: { children: unknown }) => children,
  EmptyState: () => null,
  Field: ({ children }: { children: unknown }) => children,
  IconButton: () => null,
  LoadingBlock: () => null,
  Modal: ({ children }: { children: unknown }) => children,
  Page: ({ children }: { children: unknown }) => children,
  SectionTitle: () => null,
  TextInput: (props: (typeof seen.boxes)[number]) => (seen.boxes.push(props), null),
  confirmDialog: async (ask: { body?: string }) => (seen.asked.push(ask), true),
  toast: (text: string) => seen.toasts.push(text),
  toastError: () => undefined,
}));
vi.mock('../../shell/areas', () => ({ useModuleEnabled: () => () => true }));
vi.mock('./api', () => ({
  useRenewals: () => ({ data: seen.renewals, isPending: false }),
  useEnergyComparison: () => ({ data: seen.comparison }),
  useDeleteManualReference: () => ({ mutate: () => undefined }),
  useRefreshComparison: () => ({ mutate: () => undefined, isPending: false }),
  useCreateRenewal: () => ({ mutate: () => undefined }),
  useUpdateRenewal: () => ({ mutate: (input: unknown) => seen.edits.push(input) }),
  useMarkRenewed: () => ({ mutate: (_input: unknown, on: { onSuccess: (r: unknown) => void }) => on.onSuccess(seen.answer), isPending: false }),
}));
vi.mock('./RenewalCard', () => ({ RenewalCard: () => null }));
vi.mock('./RenewalEditor', () => ({ RenewalEditor: () => null }));
vi.mock('./CompareSheet', () => ({ CompareSheet: () => null }));
vi.mock('./PriceCap', () => ({ CapStaleNote: () => null, PriceCapPanel: () => null, usePriceCap: () => ({}) }));
vi.mock('./EnergyForms', () => ({ QuoteSheet: () => null, TariffForm: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { EnergyPage, FixReminder } from './EnergyPage';
import { ListPage } from './ListPage';
import { RenewedSheet } from './RenewedSheet';

const renewal = (over: Partial<RenewalView>) =>
  ({ id: 'r', kind: 'car-insurance', title: 'Car insurance', provider: 'Admiral', renewalDate: '2099-03-01', repeatMonths: 12, price: 500, pricePeriod: 'year', currency: 'GBP', stage: 'ok', daysLeft: 80, archived: false, history: [], ...over }) as RenewalView;

beforeEach(() => {
  seen.renewals = [];
  seen.comparison = undefined;
  seen.boxes.length = seen.asked.length = seen.toasts.length = seen.edits.length = 0;
});

const list = () => renderToStaticMarkup(<MemoryRouter><ListPage /></MemoryRouter>);

describe('the Renewals list', () => {
  it('does not call energy fine on an out-of-date price cap alone, or on nothing at all', () => {
    const stale = { id: 'price-cap', source: 'price-cap', stale: true };
    for (const references of [[stale], []]) {
      seen.comparison = { available: true, currentAnnualCost: 900, verdict: 'stay', references } as unknown as EnergyComparison;
      expect(list()).toContain('Can’t tell yet');
      expect(list()).not.toContain('Looks fine');
    }
    seen.comparison = { available: true, currentAnnualCost: 900, verdict: 'stay', references: [{ ...stale, stale: false }] } as unknown as EnergyComparison;
    expect(list()).toContain('Looks fine');
  });

  it('does not call energy fine on figures that have not started', () => {
    const stale = { id: 'price-cap', source: 'price-cap', stale: true };
    const ahead = { id: 'manual', source: 'price-cap', stale: false, startsOn: '2027-01-01' };
    seen.comparison = { available: true, currentAnnualCost: 900, verdict: 'stay', references: [stale, ahead] } as unknown as EnergyComparison;
    expect(list()).toContain('Can’t tell yet');
  });

  it('counts as having no price only those without one', () => {
    seen.renewals = [renewal({ id: 'a' }), renewal({ id: 'b', repeatMonths: null, price: 80 })];
    expect(list()).not.toContain('with no price noted');
    seen.renewals.push(renewal({ id: 'c', price: null }));
    expect(list().replace(/<!-- -->/g, '')).toContain('1 with no price noted');
  });
});

describe('price cap figures typed in ahead', () => {
  it('are shown as starting on their date', () => {
    const ahead = { id: 'manual', name: 'Ofgem price cap', source: 'price-cap', startsOn: '2027-01-01', annualCost: 900, saving: 0, electricityUnitRate: 26, electricityStandingCharge: 52, gasUnitRate: null, gasStandingCharge: null, asOf: '2026-12-28', url: null };
    const tariff = { type: 'variable', exitFee: 0, supplier: '', electricityUnitRate: 25, electricityStandingCharge: 50, gasUnitRate: null, gasStandingCharge: null, annualElectricityKwh: null, annualGasKwh: null };
    seen.comparison = { available: true, currentAnnualCost: 900, verdict: 'stay', message: '', tariff, references: [ahead], compareLinks: [], checkedAt: null } as unknown as EnergyComparison;
    const shown = renderToStaticMarkup(<MemoryRouter><EnergyPage /></MemoryRouter>);
    expect(shown.replace(/<!-- -->/g, '')).toContain('Starts 1 January 2027');
  });
});

describe('the reminder offered for a fixed deal', () => {
  it('is not offered once the deal has ended', () => {
    const offer = (fixedUntil: string) => renderToStaticMarkup(<FixReminder tariff={{ type: 'fixed', fixedUntil, supplier: '' } as EnergyTariff} renewals={[]} />);
    expect(offer('2099-11-30')).toContain('Add a reminder');
    expect(offer('2020-11-30')).toBe('');
  });
});

describe('marking a term that someone else has just marked', () => {
  const save = async (typed: string | null) => {
    const root = createRoot(page.container());
    const open = renewal({});
    seen.answer = { ...open, renewalDate: '2100-03-01', alreadyRenewed: true };
    await act(async () => root.render(<RenewedSheet renewal={open} onClose={() => undefined} />));
    if (typed !== null) await act(async () => seen.boxes.filter((b) => b.placeholder === '0.00').at(-1)!.onChange({ target: { value: typed } }));
    await act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
    await act(async () => root.unmount());
  };

  it('says nothing was saved, and offers to keep a new price', async () => {
    await save('512');
    expect(seen.asked[0].body).toContain('Nothing you typed has been saved yet. Save the price of £512');
    expect(seen.edits).toEqual([{ id: 'r', patch: { price: 512 } }]);
  });

  it('only says it is done when nothing was changed', async () => {
    await save(null);
    expect(seen.asked).toEqual([]);
    expect(seen.edits).toEqual([]);
    expect(seen.toasts[0]).toContain('Already marked as renewed');
  });
});
