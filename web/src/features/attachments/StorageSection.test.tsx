import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

/** A storage limit being typed, while files are added elsewhere. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  usage: {} as object,
  choice: undefined as unknown as { value: string; onChange(e: { target: { value: string } }): void },
  custom: undefined as unknown as { value: string; onChange(e: { target: { value: string } }): void },
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isAdmin: true }) }));
vi.mock('../../lib/hooks', () => ({ useMemberMap: () => new Map() }));
vi.mock('./api', () => ({ useStorageUsage: () => ({ data: seen.usage, isPending: false, isError: false }), useSetQuota: () => ({ mutate: () => undefined }) }));
vi.mock('../settings/SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => children }));
vi.mock('../../ui', () => ({
  Card: ({ children }: { children: ReactNode }) => children,
  Field: ({ children }: { children: ReactNode }) => children,
  Select: (p: typeof seen.choice) => ((seen.choice = p), null),
  TextInput: (p: typeof seen.custom) => ((seen.custom = p), null),
  Button: () => null,
  Avatar: () => null,
  EmptyState: () => null,
  LoadingBlock: () => null,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { StorageSection } from './StorageSection';

const usage = (usedBytes: number) => ({ usedBytes, quotaBytes: null, fraction: null, warning: false, full: false, deletedBytes: 0, byArea: [], byMember: [] });

describe('the storage limit', () => {
  it('keeps what is being typed when the figures are read again', async () => {
    seen.usage = usage(1);
    const root = createRoot(page.container());
    await act(async () => root.render(<StorageSection />));
    await act(async () => seen.choice.onChange({ target: { value: 'custom' } }));
    await act(async () => seen.custom.onChange({ target: { value: '75' } }));
    seen.usage = usage(2);
    await act(async () => root.render(<StorageSection />));
    expect(seen.choice.value).toBe('custom');
    expect(seen.custom.value).toBe('75');
  });
});
