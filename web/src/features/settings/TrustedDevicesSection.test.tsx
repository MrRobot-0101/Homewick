import type { ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { TrustedDevice } from '@homewick/shared';

type Mutation = { mutationFn: (v: unknown) => Promise<unknown>; onSuccess: (r: unknown, v: unknown) => Promise<unknown> };
const seen = vi.hoisted(() => ({ mutations: [] as unknown[], asked: [] as { body?: string }[], confirmed: [] as { title: string; body?: unknown }[], go: vi.fn(), activity: undefined as object | undefined }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: () => undefined }),
  useQuery: ({ queryKey }: { queryKey: string[] }) => (queryKey[0] === 'activity' && seen.activity) || { data: undefined, isLoading: true, isError: false },
  useMutation: (options: unknown) => (seen.mutations.push(options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('react-router-dom', async (original) => ({ ...(await original<object>()), useNavigate: () => seen.go }));
vi.mock('../../lib/hooks', () => ({
  useSettings: () => undefined,
  useMembers: () => [
    { id: 'kim', name: 'Kim', role: 'admin', hasPin: true },
    { id: 'sam', name: 'Sam', role: 'adult', hasPin: true },
  ],
}));
vi.mock('../../lib/realtime', () => ({ useLiveStreamOpen: () => true }));
vi.mock('../auth/ParentPin', () => ({ withParentPin: (options: { body?: string }, run: (pin: string) => unknown) => (seen.asked.push(options), Promise.resolve(run('1234'))) }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { post: async () => ({ ok: true }) } }));
vi.mock('../../ui', async (original) => ({
  ...(await original<object>()),
  LoadingBlock: () => null,
  Button: ({ children }: { children: ReactNode }) => <>{children}</>,
  confirmDialog: async (o: { title: string; body?: unknown }) => (seen.confirmed.push(o), true),
  toast: () => undefined,
}));

import { renderToStaticMarkup } from 'react-dom/server';
import { TrustedDevicesSection } from './TrustedDevicesSection';

const request = (id: string, name: string, via: TrustedDevice['via']) => ({ id: 'r1', device: 'Safari on iPhone', via, requestedBy: { id, name } }) as TrustedDevice;
const decide = () => {
  renderToStaticMarkup(<TrustedDevicesSection />);
  return seen.mutations[0] as Mutation;
};

beforeEach(() => {
  seen.mutations = [];
  seen.asked = [];
  seen.confirmed = [];
  seen.activity = undefined;
  seen.go.mockReset();
});

it('says when the person asking is an admin, who can change family settings', async () => {
  const m = decide();
  await m.mutationFn({ d: request('kim', 'Kim', 'sign-in'), approve: true });
  await m.mutationFn({ d: request('sam', 'Sam', 'sign-in'), approve: true });
  expect(seen.asked[0]!.body).toContain('Kim asked for it and is an admin, so family settings can be changed on it.');
  expect(seen.asked[1]!.body).toContain('It can\'t change family settings.');
});

it('after turning down a device that used someone’s link, offers the way to a new PIN', async () => {
  const m = decide();
  const variables = { d: request('sam', 'Sam', 'invite'), approve: false };
  await m.mutationFn(variables);
  expect(seen.asked[0]!.body).toContain('may know their PIN');
  await m.onSuccess({ ok: true }, variables);
  expect(seen.confirmed[0]!.body).toContain('Send a PIN reset link in Settings → Family.');
  expect(seen.go).toHaveBeenCalledWith('/settings/family');
});

it('says recent activity did not load, rather than that there was none', () => {
  seen.activity = { data: undefined, isLoading: false, isError: true, error: new Error('Can’t reach Homewick'), refetch: () => undefined };
  const html = renderToStaticMarkup(<TrustedDevicesSection />);
  expect(html).not.toContain('Nothing yet.');
  expect(html).toContain('That didn');
});
