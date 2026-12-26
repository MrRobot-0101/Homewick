import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { emberDisclaimer, type EmberAdminState, type EmberMemberAccess, type EmberSafetySettings } from '@homewick/shared';

/** Ember's settings pages: quick changes add up, and agreeing records the words that were on screen. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** What is on screen, by its words: the last handler and state drawn for each. */
const drawn = vi.hoisted(() => new Map<string, { press: (value?: boolean) => void; disabled?: boolean; revert?: number }>());

vi.mock('../../ui', () => {
  const none = () => null;
  return {
    Button: (p: { children: string; disabled?: boolean; onClick: () => void }) => (drawn.set(p.children, { press: () => p.onClick(), disabled: p.disabled }), null),
    Checkbox: (p: { onChange: (v: boolean) => void }) => (drawn.set('tick', { press: () => p.onChange(true) }), null),
    Chip: (p: { children: string; onClick: () => void }) => {
      // Both lists of categories use the same words: the first is the one for children.
      if (!drawn.has(`chip ${p.children}`)) drawn.set(`chip ${p.children}`, { press: () => p.onClick() });
      return null;
    },
    Modal: (p: { open: boolean; children: ReactNode; footer: ReactNode }) => (p.open ? [p.children, p.footer] : null),
    Switch: none,
    IconButton: none,
    Select: none,
    TextArea: none,
    TextInput: none,
    toast: none,
    toastError: none,
  };
});
vi.mock('../settings/components', () => ({
  FormGroup: (p: { children: ReactNode }) => p.children,
  Panel: (p: { children: ReactNode }) => p.children,
  Pill: () => null,
  Notice: (p: { title: string }) => (drawn.set(p.title, { press: () => undefined }), null),
}));
vi.mock('../settings/SettingsSection', () => ({ SettingsSection: (p: { children: ReactNode }) => p.children }));
vi.mock('./parts', () => ({
  Advanced: (p: { children: ReactNode }) => p.children,
  NumberField: (p: { label: string; revert?: number; onChange: (v: number) => void }) => (drawn.set(p.label, { press: (v) => p.onChange(v as unknown as number), revert: p.revert }), null),
}));
/** How many PIN boxes to answer with Cancel; otherwise a change goes through as sent. */
const pin = vi.hoisted(() => ({ cancel: 0 }));
vi.mock('../auth/ParentPin', () => ({
  withParentPin: (_opts: unknown, run: (parentPin: string) => unknown) => run('1234'),
  withParentPinIfAsked: (_opts: unknown, run: () => unknown) => (pin.cancel-- > 0 ? Promise.resolve(null) : run()),
}));

import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { until } from '../../test/page';
import { AccessPanel, SafeguardingPanel } from './AccessPanels';
import { emberAdminKeys } from './data';
import { EmberConsentDialog } from './EmberConsent';

/** Taken down after each test, so that an earlier page never draws over a later one. */
const roots: ReturnType<typeof createRoot>[] = [];

afterEach(async () => {
  await act(async () => roots.splice(0).forEach((r) => r.unmount()));
  drawn.clear();
  pin.cancel = 0;
  vi.restoreAllMocks();
});

async function show(element: ReactElement, qc = new QueryClient()) {
  const root = createRoot(page.container());
  roots.push(root);
  await act(async () => root.render(<QueryClientProvider client={qc}>{element}</QueryClientProvider>));
}

/** A server that answers each save only when told to. */
function slowServer<T>(answerTo: (body: never) => T) {
  const sent: unknown[] = [];
  const answer: (() => void)[] = [];
  vi.spyOn(api, 'put').mockImplementation((_url, body) => {
    sent.push(body);
    const saved = answerTo(body as never);
    return new Promise((resolve) => answer.push(() => resolve(saved)));
  });
  return { sent, answer };
}

async function twoTaps(server: ReturnType<typeof slowServer>, first: string, second: string) {
  await act(async () => {
    drawn.get(first)!.press();
    drawn.get(second)!.press();
  });
  await until(act, () => server.sent.length === 1);
  await act(async () => server.answer[0]());
  await until(act, () => server.sent.length === 2);
  await act(async () => server.answer[1]());
}

describe('two quick taps', () => {
  const member: EmberMemberAccess = { memberId: 'm1', name: 'Sam', role: 'adult', enabled: true, explicit: true, dailyMessages: null, groups: null, localOnly: false, approvedBy: null, approvedAt: null };
  const state = {
    config: { enabled: true, safeguarding: { providerModeration: false, moderationProviderId: null, requireModerationForChildren: false } },
    members: [member],
    tools: [{ group: 'lists' }, { group: 'meals' }, { group: 'trips' }],
    safety: { childRestricted: [], householdRestricted: [] },
    providers: [],
    catalog: [],
  } as unknown as EmberAdminState;

  it('on a person’s areas remove both, sending only the areas', async () => {
    let kept = member;
    const server = slowServer((body: Partial<EmberMemberAccess>) => (kept = { ...kept, ...body }));
    const qc = new QueryClient();
    qc.setQueryData(emberAdminKeys.state, state);
    await show(<AccessPanel state={state} />, qc);
    await twoTaps(server, 'chip Lists', 'chip Meals');
    expect(server.sent).toEqual([{ groups: ['meals', 'trips'] }, { groups: ['trips'] }]);
  });

  it('put a cancelled number back although another change was made straight after it', async () => {
    const server = slowServer((body: Partial<EmberMemberAccess>) => ({ ...member, ...body }));
    const qc = new QueryClient();
    qc.setQueryData(emberAdminKeys.state, state);
    await show(<AccessPanel state={state} />, qc);
    pin.cancel = 1;
    await act(async () => {
      drawn.get('AI messages a day')!.press(50 as unknown as boolean);
      drawn.get('chip Lists')!.press();
    });
    await until(act, () => server.sent.length === 1);
    await act(async () => server.answer[0]());
    expect(server.sent).toEqual([{ groups: ['meals', 'trips'] }]);
    await until(act, () => drawn.get('AI messages a day')!.revert === 1);
  });

  it('on the restricted categories keep both', async () => {
    let kept: EmberSafetySettings = state.safety;
    const server = slowServer((body: Partial<EmberSafetySettings>) => (kept = { ...kept, ...body }));
    const qc = new QueryClient();
    qc.setQueryData(emberAdminKeys.state, state);
    await show(<SafeguardingPanel state={state} />, qc);
    await twoTaps(server, 'chip Gambling', 'chip Violence');
    expect(server.sent).toEqual([{ childRestricted: ['gambling'] }, { childRestricted: ['gambling', 'violence'] }]);
  });
});

describe('agreeing to the privacy note', () => {
  const shown = emberDisclaimer('self-hosted').version;
  const dialog = async (disclaimerVersion: string) => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({});
    await show(<EmberConsentDialog open onClose={() => undefined} enable consent={{ disclaimerVersion, hosting: 'self-hosted', record: null, needed: true, notice: false }} />);
    await act(async () => drawn.get('tick')!.press());
    return post;
  };

  it('records the version of the words on screen', async () => {
    const post = await dialog(shown);
    expect(drawn.get('Switch Ember on')!.disabled).toBe(false);
    await act(async () => drawn.get('Switch Ember on')!.press());
    await until(act, () => post.mock.calls.length === 1);
    expect(post.mock.calls[0][1]).toMatchObject({ version: shown });
  });

  it('asks for a reload when the server has a newer note than this page', async () => {
    await dialog(`${shown}-newer`);
    expect(drawn.get('Switch Ember on')!.disabled).toBe(true);
    expect(drawn.has('Reload Homewick first')).toBe(true);
  });
});
