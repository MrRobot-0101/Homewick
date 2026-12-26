import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MoneyCategory, MoneyIncome, MoneySpend, RegularPayment, SavingsGoal } from '@homewick/shared';

/** The Money forms: what they hold while someone types, and what they send when saved. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** Every text box drawn, newest last, and what each save was given. */
const seen = vi.hoisted(() => ({ toasts: [] as string[], boxes: [] as { placeholder?: string; type?: string; value: string; onChange: (e: unknown) => void }[], sent: [] as unknown[], categories: [] as unknown[] }));

vi.mock('../../ui', () => ({
  Modal: ({ open, children }: { open: boolean; children: unknown }) => (open ? children : null),
  Field: ({ children }: { children: unknown }) => children,
  TextInput: (props: (typeof seen.boxes)[number]) => (seen.boxes.push(props), null),
  Button: () => null,
  Checkbox: () => null,
  SegmentedControl: () => null,
  Select: () => null,
  Switch: () => null,
  TextArea: () => null,
  confirmDialog: async () => true,
  toast: (text: string) => void seen.toasts.push(text),
  toastError: () => undefined,
}));
vi.mock('../../lib/auth', () => {
  const signedIn = { me: { id: 'a' } };
  return { useAuth: () => signedIn };
});
vi.mock('../../lib/licence', () => ({ PlusButton: () => null }));
vi.mock('../../shell/areas', () => ({ useModuleEnabled: () => () => true }));
vi.mock('./parts', () => ({
  AmountInput: (p: { value: string; placeholder?: string; onChange: (v: string) => void }) => (
    seen.boxes.push({ placeholder: p.placeholder ?? 'amount', value: p.value, onChange: (e) => p.onChange(e as string) }), null
  ),
  PeoplePicker: () => null,
}));
vi.mock('./api', () => {
  const save = () => ({ mutate: (input: unknown) => seen.sent.push(input), isPending: false });
  return {
    useCategories: (all?: boolean) => ({ data: (seen.categories as MoneyCategory[]).filter((c) => all || !c.archived) }),
    useCommitments: () => ({ data: [] }),
    useSaveSpend: save,
    useSaveIncome: save,
    useSaveGoal: save,
    useAddPriceChange: () => ({ mutate: (input: unknown, on: { onSuccess: (saved: unknown) => void }) => (seen.sent.push(input), on.onSuccess({ priceUpdated: false })), isPending: false }),
    useSavePayment: save,
    useSaveCategory: save,
    useAddContribution: save,
    useDeleteCategory: save,
    useDeleteIncome: save,
    useDeleteSpend: save,
  };
});

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { IncomeSheet, SpendSheet } from './BudgetSheets';
import { GoalEditor } from './GoalSheets';
import { PaymentEditor } from './PaymentEditor';
import { PriceChangeSheet } from './PriceChangeSheet';

beforeEach(() => {
  seen.boxes.length = 0;
  seen.sent.length = 0;
  seen.toasts.length = 0;
});

async function draw() {
  const root = createRoot(page.container());
  return (node: ReactNode) => act(async () => root.render(node));
}
const box = (placeholder: string) => seen.boxes.filter((b) => b.placeholder === placeholder).at(-1)!;
const submit = () => act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
const nothing = () => undefined;

describe('a form that is open', () => {
  it('keeps what has been typed when the page behind it is drawn again', async () => {
    const goal = { id: 'g', name: 'Holiday', emoji: '🏖️', target: 900, targetDate: null, monthlyContribution: null } as SavingsGoal;
    const forms: [string, () => ReactNode][] = [
      ['Summer holiday', () => <GoalEditor target={{}} onClose={nothing} />],
      ['Summer holiday', () => <GoalEditor target={{ goal: { ...goal } }} onClose={nothing} />],
      ['Take-home pay, child benefit…', () => <IncomeSheet target={{}} onClose={nothing} />],
    ];
    for (const [placeholder, form] of forms) {
      const show = await draw();
      await show(form());
      await act(async () => box(placeholder).onChange({ target: { value: 'Half typed' } }));
      await show(form());
      expect(box(placeholder).value).toBe('Half typed');
      await show(null);
    }
  });
});

describe('an older spend in a category that has been put away', () => {
  const category = (id: string, archived = false, sort = 0) => ({ id, name: id, emoji: '🛒', builtin: id === 'other', sort, archived, monthlyLimit: null }) as MoneyCategory;
  const spend = (over: Partial<MoneySpend>) => ({ id: 's', date: '2026-12-01', amount: 12, category: 'eating-out', memberId: null, note: '', createdAt: '', private: false, editable: true, ...over }) as MoneySpend;

  it('stays where it is when saved; one with no category left goes under “Everything else”', async () => {
    seen.categories = [category('clothes'), category('eating-out', true, 1), category('other', false, 2)];
    for (const [stored, saved] of [['eating-out', 'eating-out'], ['gone', 'other']]) {
      const target = { spend: spend({ category: stored }) };
      const show = await draw();
      await show(<SpendSheet target={target} onClose={nothing} />);
      await submit();
      expect(seen.sent.at(-1)).toMatchObject({ id: 's', input: { category: saved } });
      await show(null);
    }
  });
});

describe('a payment that has not started', () => {
  const payment = {
    id: 'p', name: 'Gym', amount: 25, kind: 'direct-debit', category: 'other', frequency: 'monthly', paymentDay: 15, nextDate: '2099-03-15', startsOn: '2099-03-15',
    account: '', memberIds: [], essential: true, contractEnd: null, noticeDays: null, endsOn: null, cancelUrl: null, notes: '', trialEnds: null, linked: null,
  } as unknown as RegularPayment;

  it('sends only the new day of the month, so the server keeps the month it starts in', async () => {
    const target = { payment };
    const show = await draw();
    await show(<PaymentEditor target={target} onClose={nothing} />);
    await act(async () => seen.boxes.filter((b) => b.value === '15').at(-1)!.onChange({ target: { value: '20' } }));
    await submit();
    const { input } = seen.sent.at(-1) as { input: Record<string, unknown> };
    expect(input.paymentDay).toBe(20);
    expect(input).not.toHaveProperty('nextDate');
  });
});

describe('quarterly income shown on a shortened date', () => {
  const income = { id: 'i', label: 'Dividends', amount: 90, frequency: 'quarterly', payDay: 30, nextDate: '2099-02-28', memberId: null } as unknown as MoneyIncome;

  it('sends no date unless the date was changed', async () => {
    const target = { income };
    const show = await draw();
    await show(<IncomeSheet target={target} onClose={nothing} />);
    await submit();
    const sent = () => (seen.sent.at(-1) as { input: Record<string, unknown> }).input;
    expect(sent()).not.toHaveProperty('nextDate');
    expect(sent()).not.toHaveProperty('payDay');
    await act(async () => seen.boxes.filter((b) => b.value === '2099-02-28').at(-1)!.onChange({ target: { value: '2099-03-02' } }));
    await submit();
    expect(sent()).toMatchObject({ nextDate: '2099-03-02', payDay: null });
  });
});

describe('an “already saved” amount that is not a number', () => {
  it('is asked about rather than left out', async () => {
    const show = await draw();
    await show(<GoalEditor target={{}} onClose={nothing} />);
    const type = (placeholder: string, value: string) => act(async () => box(placeholder).onChange(placeholder === 'Summer holiday' ? { target: { value } } : value));
    await type('Summer holiday', 'Holiday');
    await type('2,000', '900');
    // Two boxes show “0”: the second is “Already saved”.
    await act(async () => seen.boxes.filter((b) => b.placeholder === '0').at(-1)!.onChange('£200ish'));
    await submit();
    expect(seen.sent).toEqual([]);
    await act(async () => seen.boxes.filter((b) => b.placeholder === '0').at(-1)!.onChange('200'));
    await submit();
    expect(seen.sent.at(-1)).toMatchObject({ input: { startingAmount: 200 } });
  });
});

describe('a back-dated price change that is history only', () => {
  it('says the price stays as it was', async () => {
    const show = await draw();
    await show(<PriceChangeSheet target={{ ref: 'money:pay-p', label: 'Water', price: 35, unit: 'a month', frequency: 'monthly' }} onClose={nothing} />);
    await act(async () => box('amount').onChange('3'));
    await act(async () => seen.boxes.filter((b) => b.type === 'date').at(-1)!.onChange({ target: { value: '2020-12-01' } }));
    await submit();
    expect(seen.toasts).toEqual(['Kept in the history. The price stays £35']);
  });
});
