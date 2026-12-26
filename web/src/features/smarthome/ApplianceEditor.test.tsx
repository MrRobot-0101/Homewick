import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { SmartApplianceConfig, SmartHomeSetup } from '@homewick/shared';

/** Typing into the fine-tuning boxes. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
type Box = { value: string | number; onChange(e: { target: { value: string } }): void };
const seen = vi.hoisted(() => ({
  boxes: {} as Record<string, unknown>,
  errors: {} as Record<string, string | undefined>,
  label: '',
  fineTune: () => undefined as void,
  save: { disabled: false, press: () => undefined as void },
  saved: [] as unknown[],
}));
vi.mock('./api', () => ({
  useCreateAppliance: () => ({ isPending: false, mutate: () => undefined }),
  useUpdateAppliance: () => ({ isPending: false, mutate: (v: unknown) => seen.saved.push(v) }),
  useDeleteAppliance: () => ({ isPending: false, mutate: () => undefined }),
}));
vi.mock('../../ui', () => ({
  Button: (p: { children: ReactNode; disabled?: boolean; onClick(): void }) => (p.children === 'Save' && (seen.save = { disabled: Boolean(p.disabled), press: p.onClick }), null),
  Checkbox: () => null,
  EmojiPicker: () => null,
  Field: ({ label, error, children }: { label: string; error?: string; children: ReactNode }) => {
    // Two boxes are both called "…for (minutes)": the first is the one for starting.
    seen.label = label === '…for (minutes)' && seen.label.startsWith('Running') ? 'start minutes' : label;
    seen.errors[seen.label] = error;
    return children;
  },
  MemberPicker: () => null,
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => [children, footer],
  SegmentedControl: () => null,
  Select: () => null,
  Switch: () => null,
  TextInput: (p: object) => ((seen.boxes[seen.label] = p), null),
  confirmDialog: async () => false,
  toast: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ApplianceEditor } from './ApplianceEditor';

const appliance: SmartApplianceConfig = { id: 'w', name: 'Washing machine', icon: '🧺', kind: 'washer', mode: 'power', sensorId: 's', startWatts: 10, startMinutes: 2, stopWatts: 5, stopMinutes: 4, runningStates: [], notify: false, notifyMemberIds: [], doorId: null, nudgeMinutes: null };
const setup = { applianceSensors: { power: [{ id: 's', name: 'Plug' }], state: [], doors: [] } } as unknown as SmartHomeSetup;
const box = () => seen.boxes['Running above (watts)'] as Box;
const type = (value: string) => act(async () => box().onChange({ target: { value } }));

describe('an appliance’s fine-tuning numbers', () => {
  it('can be emptied and typed again, and are not saved while empty', async () => {
    // The fine-tuning is behind a plain button, which is drawn for real and pressed.
    await act(async () => createRoot(page.container()).render(<ApplianceEditor setup={setup} appliance={appliance} onClose={() => undefined} />));
    await act(async () => page.propsOf<{ onClick(): void }>('button').onClick());
    expect(box().value).toBe('10');

    await type('1');
    await type('');
    expect(box().value).toBe('');
    expect(seen.errors['Running above (watts)']).toBe('Type a number.');
    expect(seen.save.disabled).toBe(true);

    await type('2');
    await type('25');
    expect(box().value).toBe('25');
    expect(seen.save.disabled).toBe(false);
    await act(async () => seen.save.press());
    expect(seen.saved).toMatchObject([{ id: 'w', patch: { startWatts: 25, stopWatts: 5 } }]);
  });
});
