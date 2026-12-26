import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { emberDietaryConsent, type AssistantStatus, type EmberDietaryState, type EmberPersonal } from '@homewick/shared';

/** Your own Ember settings: quick changes add up, and agreeing records the words that were on screen. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** What is on screen, by its words: the last handler and state drawn for each. */
const drawn = vi.hoisted(() => new Map<string, { press: (value?: boolean) => void; disabled?: boolean }>());

vi.mock('../../ui', () => {
  const none = () => null;
  return {
    Button: (p: { children: string; disabled?: boolean; onClick: () => void }) => {
      if (typeof p.children === 'string') drawn.set(p.children, { press: () => p.onClick(), disabled: p.disabled });
      return null;
    },
    Checkbox: (p: { onChange: (v: boolean) => void }) => (drawn.set('tick', { press: () => p.onChange(true) }), null),
    Switch: (p: { label: string; onChange: (v: boolean) => void }) => (drawn.set(p.label, { press: (v = true) => p.onChange(v) }), null),
    Card: (p: { children: ReactNode }) => p.children,
    Modal: (p: { children: ReactNode; footer: ReactNode }) => [p.children, p.footer],
    Field: none,
    EmptyState: none,
    LoadingBlock: none,
    IconButton: none,
    SectionTitle: none,
    SegmentedControl: none,
    TextInput: none,
    confirmDialog: none,
    toast: none,
    toastError: none,
  };
});
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ me: { id: 'm1', name: 'Sam' } }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => undefined }));
vi.mock('./Ember', () => ({ Ember: () => null }));

import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { until } from '../../test/page';
import { AssistantSettings } from './AssistantSettings';
import { DietarySharingSwitch, dietarySharingKey } from './DietarySharing';
import { PersonalSettings } from './PersonalSettings';

afterEach(() => {
  drawn.clear();
  vi.restoreAllMocks();
});

async function show(element: ReactElement, qc: QueryClient) {
  const root = createRoot(page.container());
  await act(async () => root.render(<QueryClientProvider client={qc}>{element}</QueryClientProvider>));
}
const client = () => new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });

it('sends each change on its own, the next only once the one before is saved', async () => {
  const personal: EmberPersonal = { displayName: 'Ember', length: 'normal', style: 'friendly', memory: true, localOnly: false };
  const sent: unknown[] = [];
  const answer: (() => void)[] = [];
  vi.spyOn(api, 'get').mockImplementation(() => new Promise(() => undefined));
  vi.spyOn(api, 'put').mockImplementation((_url, body) => {
    sent.push(body);
    return new Promise((resolve) => answer.push(() => resolve({ ...personal, ...(body as object) })));
  });
  const qc = client();
  qc.setQueryData(['assistant', 'personal'], personal);
  await show(<PersonalSettings status={{ child: false, cloudProvider: null } as AssistantStatus} />, qc);

  await act(async () => {
    drawn.get('Only use AI on our own network')!.press(true);
    drawn.get('Straight to the point')!.press(true);
  });
  await until(act, () => sent.length === 1);
  await act(() => new Promise((r) => setTimeout(r, 20)));
  expect(sent).toEqual([{ localOnly: true }]);
  await act(async () => answer[0]());
  await until(act, () => sent.length === 2);
  expect(sent[1]).toEqual({ style: 'concise' });
  await act(async () => answer[1]());
});

it('saves briefing choices the same way', async () => {
  const sent: unknown[] = [];
  const answer: (() => void)[] = [];
  vi.spyOn(api, 'get').mockImplementation(() => new Promise(() => undefined));
  vi.spyOn(api, 'put').mockImplementation((_url, body) => {
    sent.push(body);
    return new Promise((resolve) => answer.push(() => resolve(body)));
  });
  const qc = client();
  qc.setQueryData(['assistant', 'status'], { available: true, chat: true, child: false });
  qc.setQueryData(['assistant', 'prefs'], { morningBriefing: false, eveningBriefing: false, weeklyPreview: true, proactiveNudges: true });
  await show(<AssistantSettings />, qc);

  await act(async () => {
    drawn.get('Weekly preview')!.press(false);
    drawn.get('Helpful nudges')!.press(false);
  });
  await until(act, () => sent.length === 1);
  await act(() => new Promise((r) => setTimeout(r, 20)));
  expect(sent).toEqual([{ weeklyPreview: false }]);
  await act(async () => answer[0]());
  await until(act, () => sent.length === 2);
  expect(sent[1]).toEqual({ proactiveNudges: false });
  await act(async () => answer[1]());
});

describe('sharing allergies and diets', () => {
  const shown = emberDietaryConsent('self-hosted').version;
  const open = async (version: string) => {
    const state: EmberDietaryState = {
      allowed: true,
      emberAgreed: true,
      version,
      hosting: 'self-hosted',
      people: [{ memberId: 'm1', name: 'Sam', role: 'adult', sharing: false, record: null, canGive: true, canWithdraw: true }],
    };
    const post = vi.spyOn(api, 'post').mockResolvedValue(state);
    const qc = client();
    qc.setQueryData(dietarySharingKey, state);
    await show(<DietarySharingSwitch memberId="m1" meId="m1" state={state} />, qc);
    await act(async () => drawn.get('Share my allergies and diets with Ember')!.press(true));
    await act(async () => drawn.get('tick')!.press());
    return post;
  };

  it('records the version of the words on screen', async () => {
    const post = await open(shown);
    await act(async () => drawn.get('Share with Ember')!.press());
    await until(act, () => post.mock.calls.length === 1);
    expect(post.mock.calls[0][1]).toEqual({ version: shown, accept: true });
  });

  it('cannot be agreed to from a page older than the wording', async () => {
    await open(`${shown}-newer`);
    expect(drawn.get('Share with Ember')!.disabled).toBe(true);
  });
});
