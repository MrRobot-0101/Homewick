import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import type { DeviceSession } from '@homewick/shared';

type Mutation = { mutationFn: (v?: unknown) => Promise<unknown>; onSuccess: (r: unknown) => unknown };
const seen = vi.hoisted(() => ({ mutations: [] as unknown[], logout: vi.fn(), remove: vi.fn(), asked: [] as { body?: unknown; confirmLabel?: string }[], went: vi.fn() }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
  useQuery: () => ({ data: [], isLoading: false, isError: false }),
  useMutation: (options: unknown) => (seen.mutations.push(options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'anna' }, isAdmin: false, logout: seen.logout }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [] }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), apiRequest: seen.remove }));
vi.mock('../auth/ParentPin', () => ({ withParentPinIfAsked: (_options: unknown, run: (pin?: string) => unknown) => run() }));
vi.mock('./signOutWarning', () => ({ useSignOutWarning: () => undefined }));
vi.mock('react-router-dom', () => ({ useNavigate: () => seen.went }));
vi.mock('../../ui', async (original) => ({ ...(await original<object>()), toast: () => undefined, confirmDialog: async (o: { body?: unknown }) => (seen.asked.push(o), true) }));

import { DevicesSection } from './DevicesSection';
import { ForgetChoice } from './ForgetChoice';

beforeEach(() => {
  seen.mutations = [];
  seen.asked = [];
  seen.logout.mockReset();
  seen.remove.mockReset();
});

it('signs this device out the ordinary way, so nothing of the person is left behind', async () => {
  renderToStaticMarkup(<DevicesSection mine />);
  const signOut = seen.mutations[0] as Mutation;
  await signOut.mutationFn({ d: { id: 's1', current: true } as DeviceSession, forget: false });
  expect(seen.logout).toHaveBeenCalledTimes(1);
  expect(seen.remove).not.toHaveBeenCalled();
  await signOut.mutationFn({ d: { id: 's2', current: false } as DeviceSession, forget: false });
  expect(seen.remove).toHaveBeenCalledWith('DELETE', '/api/auth/devices/s2', { forget: false, parentPin: undefined });
  expect(seen.logout).toHaveBeenCalledTimes(1);
});

it('says that a device not forgotten stays trusted', () => {
  expect(renderToStaticMarkup(<ForgetChoice choice={{ forget: false }} />)).toContain('it stays trusted and a child with no PIN can still sign in on it');
});

it('after signing out the others, names the devices that stay trusted and says what to do', async () => {
  renderToStaticMarkup(<DevicesSection mine />);
  const others = seen.mutations[1] as Mutation;
  await others.onSuccess({ signedOut: 1 });
  expect(seen.asked).toEqual([]);
  await others.onSuccess({ signedOut: 1, stillTrusted: ['Family computer', 'Kit’s tablet'] });
  expect(seen.asked[0]!.body).toContain('Still trusted: Family computer and Kit’s tablet.');
  expect(seen.asked[0]!.body).toContain('ask a family admin to remove it in Trusted devices');
  // Not an admin: there is no page to send them to.
  expect(seen.went).not.toHaveBeenCalled();
});
