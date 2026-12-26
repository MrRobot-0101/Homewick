import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { TripBooking, TripDetail } from '@homewick/shared';

/** The trip and booking sheets: what they send, and who they start a split with. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  patches: [] as Record<string, unknown>[],
  dates: [] as { value: string; onChange(e: { target: { value: string } }): void }[],
  status: '',
  people: undefined as unknown as (ids: string[]) => void,
  hint: undefined as string | undefined,
  going: [] as string[],
  press: {} as Record<string, () => void>,
  countriesFailed: false,
}));
vi.mock('../../lib/hooks', () => ({ useMembers: () => ['mum', 'dad'].map((id) => ({ id, name: id })) }));
vi.mock('../../lib/licence', () => ({ PlusButton: () => null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('./api', () => ({
  useCountries: () => ({ data: [], isSuccess: !seen.countriesFailed }),
  useCreateTrip: () => ({ mutate: () => undefined }),
  useUpdateTrip: () => ({ mutate: (v: { patch: Record<string, unknown> }) => void seen.patches.push(v.patch) }),
  useCreateBooking: () => ({ mutate: () => undefined }),
  useUpdateBooking: () => ({ mutate: () => undefined }),
}));
vi.mock('../costs/CostSplitEditor', () => ({ CostSplitEditor: (p: { going: { memberId: string }[] }) => ((seen.going = p.going.map((g) => g.memberId)), null) }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: (p: { type?: string } & (typeof seen.dates)[number]) => (p.type === 'date' && seen.dates.push(p), null),
  TextArea: () => null,
  Select: () => null,
  Switch: () => null,
  Button: () => null,
  Chip: () => null,
  EmojiPicker: () => null,
  ColorPicker: () => null,
  MemberPicker: (p: { onChange: typeof seen.people }) => ((seen.people = p.onChange), null),
  SegmentedControl: (p: { value: string }) => ((seen.status = p.value), null),
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({
  EmojiPicker: () => null,
  ColorPicker: () => null,
  Group: (p: { label: string; hint?: string; children: ReactNode }) => {
    if (p.label === 'Who’s going?') seen.hint = p.hint;
    return p.children;
  },
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BookingEditor } from './BookingEditor';
import { TripEditor } from './TripEditor';

afterEach(() => {
  seen.patches.length = 0;
  seen.dates.length = 0;
});

const trip = (over: object) =>
  ({ id: 't1', name: 'Wales', emoji: '🏖️', destination: '', country: '', startDate: null, endDate: null, memberIds: [], travellerIds: ['mum', 'dad'], unassigned: false, status: 'planned', color: '#000000', notes: '', timezone: null, ...over }) as unknown as TripDetail;

async function open(node: ReactNode) {
  await act(async () => createRoot(page.container()).render(node));
}
const save = () => act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
const leaving = (value: string) => act(async () => seen.dates.at(-2)!.onChange({ target: { value } }));

describe('editing a trip', () => {
  it('does not turn a trip with nobody left on it into one for everyone', async () => {
    await open(<TripEditor open trip={trip({ unassigned: true, travellerIds: [] })} onClose={() => undefined} />);
    expect(seen.hint).toMatch(/Nobody is named/);
    await save();
    expect(seen.patches[0]).not.toHaveProperty('memberIds');
  });

  it('sends who is going when it is chosen', async () => {
    await open(<TripEditor open trip={trip({ memberIds: ['mum'] })} onClose={() => undefined} />);
    await act(async () => seen.people([]));
    expect(seen.hint).toBe('Blank means the whole family');
    await save();
    expect(seen.patches[0]).toMatchObject({ memberIds: [] });
  });

  it('plans an idea that is given dates, and shows that it has', async () => {
    await open(<TripEditor open trip={trip({ status: 'idea' })} onClose={() => undefined} />);
    await leaving('2027-02-15');
    expect(seen.status).toBe('planned');
    await save();
    expect(seen.patches[0]).toMatchObject({ status: 'planned', startDate: '2027-02-15' });
  });

  it('keeps what has been entered when the country list cannot be read again', async () => {
    const root = createRoot(page.container());
    const sheet = () => <TripEditor open trip={trip({ status: 'idea' })} onClose={() => undefined} />;
    await act(async () => root.render(sheet()));
    await leaving('2027-02-15');
    seen.countriesFailed = true;
    await act(async () => root.render(sheet()));
    await save();
    seen.countriesFailed = false;
    expect(seen.patches[0]).toMatchObject({ startDate: '2027-02-15' });
  });
});

describe('splitting a booking’s cost', () => {
  const booking = (costSplit: object | null) =>
    ({ id: 'b1', type: 'ferry', title: '', provider: '', reference: '', startDate: null, startTime: null, endDate: null, endTime: null, place: '', fromPlace: '', toPlace: '', flightNumber: '', checkInOpensHours: null, memberIds: [], cost: 240, paid: 0, balanceDueDate: null, cancelBy: null, costSplit, contactPhone: '', contactUrl: '', notes: '' }) as unknown as TripBooking;

  it('starts with everyone going on a trip for the whole family', async () => {
    await open(<BookingEditor trip={trip({})} target={{ booking: booking(null) }} onClose={() => undefined} />);
    expect(seen.going).toEqual(['mum', 'dad']);
  });

  it('adds nobody to a split already saved for the whole trip', async () => {
    await open(<BookingEditor trip={trip({})} target={{ booking: booking({ split: 'equal', dueBy: null, shares: [{ memberId: 'mum', guestId: null, name: 'mum', amount: 240, paid: false }] }) }} onClose={() => undefined} />);
    expect(seen.going).toEqual([]);
  });
});
