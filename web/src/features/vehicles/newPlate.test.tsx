import { describe, expect, it, vi } from 'vitest';
import type { FormEvent, ReactNode } from 'react';
import type { VehicleDetail } from '@homewick/shared';

/** A new registration saved on a car, while DVLA cannot answer. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ said: [] as string[], retype: (_e: { target: { value: string } }) => undefined as void }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock('../../lib/licence', () => ({ PlusButton: () => null }));
vi.mock('../../shell/areas', () => ({ useSmartHomeOffered: () => true }));
vi.mock('./api', () => ({
  calls: { update: 'update', dvlaRefresh: 'refresh' },
  useDvlaStatus: () => ({ data: { configured: true } }),
  useAct: (call: string) => ({
    mutate: (_v: unknown, done: { onSuccess(): void }) => call === 'update' && done.onSuccess(),
    mutateAsync: async () => {
      throw new Error('DVLA is busy.');
    },
    isPending: false,
  }),
}));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  Button: () => null,
  MemberPicker: () => null,
  Select: () => null,
  TextArea: () => null,
  TextInput: (p: { placeholder?: string; onChange: (e: { target: { value: string } }) => void }) => (p.placeholder === 'AB12 CDE' && (seen.retype = p.onChange), null),
  toast: (message: string) => void seen.said.push(message),
  toastError: () => undefined,
}));
vi.mock('./parts', () => ({ MoreOptions: () => null, NumField: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { VehicleEditor } from './VehicleEditor';

describe('a new registration on a car', () => {
  it('says when DVLA could not check it', async () => {
    const vehicle = { id: 'v1', nickname: 'Fiesta', registration: 'AB12CDE', make: 'Ford', model: '', colour: '', fuel: 'petrol', driverIds: [], sensors: {}, notes: '', year: null, batteryKwh: null, milesPerKwh: null, chargerKw: null, mpg: null, targetPercent: 80, readyBy: '07:00', vehicleType: null, jurisdiction: null, firstRegistered: null, annualMiles: null, chargingLossPercent: null, currentValue: null } as unknown as VehicleDetail;
    await act(async () => createRoot(page.container()).render(<VehicleEditor open vehicle={vehicle} onClose={() => undefined} />));
    await act(async () => seen.retype({ target: { value: 'CD34 EFG' } }));
    await act(async () => page.propsOf<{ onSubmit(e: FormEvent): void }>('form').onSubmit({ preventDefault: () => undefined } as FormEvent));
    expect(seen.said).toContain('Saved, but DVLA could not check the new registration. The car’s details and dates have been kept. DVLA is busy.');
  });
});
