import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Member } from '@homewick/shared';

type Mutation = { mutationFn: (v?: unknown) => Promise<unknown>; onSuccess: (r: unknown, v?: unknown) => unknown };
type Props = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({
  mutations: [] as unknown[],
  roles: undefined as undefined | ((role: string) => void),
  notices: [] as unknown[],
  asked: [] as { title: string; body?: unknown }[],
  confirmed: [] as { title: string; body?: unknown }[],
  remove: vi.fn(),
  patch: vi.fn(),
}));

vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: () => undefined, setQueryData: () => undefined }),
  useMutation: (options: unknown) => (seen.mutations.push(options), { mutate: () => undefined, isPending: false }),
}));
vi.mock('react-router-dom', async (original) => ({ ...(await original<object>()), useNavigate: () => () => undefined }));
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'alex' }, isAdmin: true, refresh: async () => undefined }) }));
vi.mock('../../lib/hooks', () => ({ useSettings: () => ({ security: { childPinsRequired: false } }), useTimeFormatter: () => () => '' }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { patch: seen.patch }, apiRequest: seen.remove }));
vi.mock('../auth/ParentPin', () => ({
  withParentPin: (options: { title: string; body?: unknown }, run: (pin: string) => unknown) => (seen.asked.push(options), Promise.resolve(run('1234'))),
}));
vi.mock('../auth/AuthPages', () => ({ AVATAR_OPTIONS: ['x'] }));
vi.mock('./JoinDialogs', () => ({ AddGrownUpDialog: () => null, PhoneLinkDialog: () => null, unusedLook: () => ({ avatar: 'x', color: '#000000' }) }));
vi.mock('./ProfileSection', () => ({ ROLE_LABEL: {}, withCurrent: (l: string[]) => l }));
vi.mock('./SettingsSection', () => ({ SettingsSection: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('./components', () => ({
  formatList: (l: string[]) => l.join(' and '),
  pinProblem: () => null,
  ErrorNote: () => null,
  FormGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  LinkHandover: () => null,
  Notice: ({ children }: { children?: ReactNode }) => (seen.notices.push(children), null),
  Panel: ({ children }: { children: ReactNode }) => <>{children}</>,
  Pill: () => null,
  PinField: () => null,
}));
vi.mock('../../ui', () => ({
  Modal: ({ children }: { children: ReactNode }) => <>{children}</>,
  SegmentedControl: ({ options, onChange }: Props) => {
    if (options[0].value === 'admin') seen.roles = onChange;
    return null;
  },
  Avatar: () => null,
  Button: () => null,
  ColorPicker: () => null,
  EmojiPicker: () => null,
  Field: () => null,
  IconButton: () => null,
  LoadingBlock: () => null,
  Switch: () => null,
  TextInput: () => null,
  SWATCHES: ['#000000'],
  confirmDialog: async (o: { title: string; body?: unknown }) => (seen.confirmed.push(o), false),
  toast: () => undefined,
  toastError: () => undefined,
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemberDialog, SigningInSettings } from './FamilySection';

const person = (id: string, name: string, role: Member['role'], hasPin: boolean) => ({ id, name, role, hasPin, avatar: 'x', color: '#000000', birthday: null, createdAt: '2026-01-01T00:00:00Z' }) as Member;
const alex = person('alex', 'Alex', 'admin', true);
const sam = person('sam', 'Sam', 'adult', true);
const kit = person('kit', 'Kit', 'child', false);
const words = (node: unknown) => renderToStaticMarkup(<>{node as ReactNode}</>);
/** The dialog's two changes, as its last render handed them over: saving, then removing. */
const mutations = () => seen.mutations.slice(-2) as [Mutation, Mutation];

async function open(node: ReactNode) {
  const root = createRoot(page.container());
  await act(async () => root.render(node));
}

beforeEach(() => {
  seen.mutations = [];
  seen.notices = [];
  seen.asked = [];
  seen.confirmed = [];
  seen.remove.mockReset();
  seen.patch.mockReset();
});

describe('removing a person', () => {
  it('says beforehand which devices are signed out and which stay trusted', async () => {
    seen.remove.mockResolvedValue({});
    await open(<MemberDialog member={sam} members={[alex, sam, kit]} onClose={() => undefined} />);
    await act(async () => void (await mutations()[1].mutationFn()));
    expect(seen.asked[0]!.body).toContain('signed out for good, unless a grown-up or a child with a PIN uses it too. Those stay trusted.');
    expect(seen.asked[0]!.body).toContain('as a child without a PIN');
    expect(seen.asked[0]!.body).toContain('keeps working until you reset it');
  });

  it('then names both kinds, with a way to Trusted devices', async () => {
    await open(<MemberDialog member={sam} members={[alex, sam]} onClose={() => undefined} />);
    await act(async () => void (await mutations()[1].onSuccess({ signedOut: ['Sam’s phone'], stillTrusted: ['Family computer'] })));
    expect(words(seen.confirmed[0]!.body)).toContain('Signed out for good: Sam’s phone.');
    expect(words(seen.confirmed[0]!.body)).toContain('Still trusted: Family computer.');
    expect(seen.confirmed[0]).toMatchObject({ confirmLabel: 'Open Trusted devices' });
  });
});

describe('making a child without a PIN a grown-up', () => {
  it('says they are signed out, and goes on to their new link', async () => {
    const invited = vi.fn();
    seen.patch.mockResolvedValue({ ...kit, role: 'adult' });
    await open(<MemberDialog member={kit} members={[alex, kit]} onClose={() => undefined} onInvite={invited} />);
    await act(async () => seen.roles!('adult'));
    expect(seen.notices.map(words).join(' ')).toContain('out everywhere');
    let saved: unknown;
    await act(async () => void (saved = await mutations()[0].mutationFn()));
    expect(seen.asked[0]!.body).toContain('signed out everywhere');
    await act(async () => void (await mutations()[0].onSuccess(saved)));
    expect(invited).toHaveBeenCalledWith(expect.objectContaining({ id: 'kit' }), '1234');
  });
});

describe('changing between grown-up and child', () => {
  it('says that location sharing is switched off and the admins are told', async () => {
    seen.patch.mockResolvedValue({ ...sam, role: 'child' });
    await open(<MemberDialog member={sam} members={[alex, sam]} onClose={() => undefined} />);
    await act(async () => seen.roles!('child'));
    await act(async () => void (await mutations()[0].mutationFn()));
    expect(seen.asked[0]!.body).toBe('If Sam shares their location, that is switched off and the admins are told.');
  });
});

describe('children need a PIN', () => {
  it('says who is signed out and needs a PIN or a link', async () => {
    seen.patch.mockResolvedValue({});
    await open(<SigningInSettings members={[alex, kit]} />);
    const update = seen.mutations.at(-1) as Mutation;
    await act(async () => void (await update.mutationFn(true)));
    expect(seen.asked[0]!.body).toContain('Children without a PIN are signed out.');
    await act(async () => void (await update.onSuccess({}, true)));
    expect(seen.confirmed[0]!.body).toContain('Kit has no PIN, so is signed out.');
  });
});

describe('saving a change to someone', () => {
  it('sends only what was changed since the dialog opened', async () => {
    seen.patch.mockResolvedValue(sam);
    await open(<MemberDialog member={sam} members={[alex, sam]} onClose={() => undefined} />);
    await act(async () => void (await mutations()[0].mutationFn()));
    // Nothing was touched, so a colour or birthday set elsewhere meanwhile is not put back.
    expect(seen.patch).toHaveBeenCalledWith('/api/members/sam', {});
  });
});
