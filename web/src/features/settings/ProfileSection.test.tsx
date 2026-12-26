import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { Member } from '@homewick/shared';

/** The birthday on your own profile. */

const seen = vi.hoisted(() => ({ me: undefined as unknown }));

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
  useMutation: () => ({ mutate: () => undefined, isPending: false }),
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: seen.me, refresh: async () => undefined }) }));
vi.mock('../../lib/hooks', () => ({ useSettings: () => undefined }));
vi.mock('../auth/AuthPages', () => ({ AVATAR_OPTIONS: ['x'] }));
vi.mock('./signOutWarning', () => ({ useSignOutWarning: () => null }));
vi.mock('./DevicesSection', () => ({ DevicesSection: () => null }));
vi.mock('./ForgetChoice', () => ({ ForgetChoice: () => null }));
vi.mock('./SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <>{children}</> }));

import { ProfileSection } from './ProfileSection';

const profile = (role: Member['role'], birthday: string | null) => {
  seen.me = { id: 'm1', name: 'Kit', avatar: 'x', color: '#000000', role, birthday, hasPin: true } as Member;
  return renderToStaticMarkup(<ProfileSection />);
};

describe('your birthday on your profile', () => {
  it('is shown to a child, who is told to ask a family admin to change it', () => {
    const page = profile('child', '2016-05-03');
    expect(page).toContain('3 May 2016');
    expect(page).toContain('Ask a family admin to change your birthday.');
    expect(page).not.toContain('type="date"');
    expect(profile('child', null)).toContain('Not added yet');
  });

  it('is changed by a grown-up as before', () => {
    for (const role of ['adult', 'admin'] as const) {
      const page = profile(role, '1985-05-03');
      expect(page).toContain('type="date"');
      expect(page).not.toContain('Ask a family admin to change');
    }
  });
});
