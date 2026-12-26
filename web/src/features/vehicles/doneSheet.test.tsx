import { describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { VehicleDetail, VehicleKeyDate } from '@homewick/shared';

/** “Serviced”, without knowing what the odometer said. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ sent: [] as { input: { miles?: number | null } }[] }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock('../../lib/licence', () => ({ PlusButton: () => null, usePlusLocked: () => false }));
vi.mock('./api', () => ({ calls: {}, useAct: () => ({ mutate: (v: { input: { miles?: number | null } }) => void seen.sent.push(v), isPending: false }) }));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  TextInput: () => null,
  TextArea: () => null,
  Select: () => null,
  Button: () => null,
  Card: () => null,
  SegmentedControl: () => null,
  confirmDialog: async () => true,
  toast: () => undefined,
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({ NumField: () => null, Basis: () => null, DuePill: () => null, SectionTitle: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { DoneSheet } from './KeyDates';

describe('marking a service done', () => {
  it('leaves the odometer optional when the service also falls due by miles', async () => {
    const date = { id: 'd1', kind: 'service', title: 'Service', dueDate: '2027-01-01', repeatMonths: 12, intervalMiles: 10_000, cost: null, provider: '' } as unknown as VehicleKeyDate;
    await act(async () => createRoot(page.container()).render(<DoneSheet v={{ id: 'v1' } as VehicleDetail} date={date} onClose={() => undefined} />));
    await act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
    expect(seen.sent[0]?.input.miles).toBeNull();
  });
});
