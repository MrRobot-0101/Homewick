import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { PetProfile } from '@homewick/shared';

/** Changing a pet's medicine: what the editor sends. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
type Box = { value: string; onChange: (e: { target: { value: string } }) => void };
const seen = vi.hoisted(() => ({ boxes: [] as unknown[], edit: undefined as undefined | (() => void), sent: [] as unknown[] }));

vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Card: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  SectionTitle: () => null,
  IconButton: (p: { label: string; onClick: () => void }) => (p.label === 'Edit Tablet' && (seen.edit = p.onClick), null),
  TextInput: (p: unknown) => (seen.boxes.push(p), null),
  Button: () => null,
  EmptyState: () => null,
  MemberPicker: () => null,
  Select: () => null,
  Switch: () => null,
  TextArea: () => null,
  confirmDialog: async () => true,
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdult: true, me: { id: 'a' } }) }));
vi.mock('../../lib/hooks', () => ({ useSettings: () => undefined, useTimeFormatter: () => () => '' }));
vi.mock('./api', () => ({
  petsApi: { updateMedication: (_id: string, body: unknown) => void seen.sent.push(body) },
  usePetsAction: () => ({ mutate: (go: () => void) => go(), isPending: false }),
}));
vi.mock('./doses', () => ({ DoseLog: () => null, useGiveDose: () => ({ give: () => undefined, busy: false, ui: null }) }));
vi.mock('./parts', () => ({ Pill: () => null, Who: () => null }));
vi.mock('./TodayBoard', () => ({ DoseRow: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MedicationSection } from './sections/Medication';

describe('changing a pet’s medicine', () => {
  it('sends only the field that was edited, although the stock moved meanwhile', async () => {
    const med = { id: 'm1', name: 'Tablet', dose: '1 tablet', instructions: '', schedule: 'daily', times: ['08:00'], intervalDays: null, intervalMonths: null, startDate: '2026-12-01', endDate: null, giverId: null, stock: 20, lowStockAt: 5, unit: 'tablet', doseQuantity: 1, maxPerDose: null, minHoursBetween: 12, maxDoses: null, maxDosesHours: null, active: true, status: 'active', recentDoses: [] };
    const profile = (stock: number) => ({ pet: { id: 'p1', name: 'Rex', childrenCan: { medicateIds: [] } }, medications: [{ ...med, stock }], dosesToday: [] }) as unknown as PetProfile;
    const root = createRoot(page.container());
    await act(async () => root.render(<MedicationSection profile={profile(20)} />));
    await act(async () => seen.edit!());
    await act(async () => root.render(<MedicationSection profile={profile(19)} />));
    await act(async () => (seen.boxes as Box[]).filter((b) => b.value === '1 tablet').at(-1)!.onChange({ target: { value: 'Half a tablet' } }));
    await act(async () => page.propsOf<{ onSubmit: (e: unknown) => void }>('form').onSubmit({ preventDefault: () => undefined }));
    expect(seen.sent).toEqual([{ dose: 'Half a tablet' }]);
    await act(async () => root.unmount());
  });
});
