import { afterEach, describe, expect, it, vi } from 'vitest';
import type { EmberConfig } from '@homewick/shared';

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());

import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { until } from '../../test/page';
import type { ParentPinOptions } from '../auth/ParentPin';
import { configChanges, emberAdminKeys, saveEmberConfig, useSaveConfig } from './data';

const asked: ParentPinOptions[] = [];
let typed: string | undefined;

// The real helper sends the change first and asks only when the server says it needs the PIN; `typed` stands in for that.
vi.mock('../auth/ParentPin', () => ({
  withParentPin: vi.fn(),
  withParentPinIfAsked: (opts: ParentPinOptions, run: (pin?: string) => Promise<unknown>) => {
    asked.push(opts);
    return run(typed);
  },
}));

const config = { privacy: { retentionDays: 30 } } as unknown as EmberConfig;

afterEach(() => {
  asked.length = 0;
  typed = undefined;
  vi.restoreAllMocks();
});

describe('saving Ember’s settings', () => {
  it('goes through the PIN prompt, and sends the PIN only once one is typed', async () => {
    const put = vi.spyOn(api, 'put').mockResolvedValue(config);
    await saveEmberConfig(config);
    expect(put).toHaveBeenLastCalledWith('/api/admin/ember/config', config);
    typed = '739104';
    await saveEmberConfig(config);
    expect(put).toHaveBeenLastCalledWith('/api/admin/ember/config', { ...config, parentPin: '739104' });
    expect(asked[0]).toMatchObject({ title: 'Keep chats for less time?', danger: true });
  });
});

const whole = {
  enabled: true,
  currency: 'GBP',
  tools: { money: false, smarthome: false, disabled: [] as string[] },
  privacy: { memory: true, retentionDays: 90, allowCloud: true, dietaryOptIn: true },
} as unknown as EmberConfig;

describe('quick changes to Ember’s settings', () => {
  it('are told apart setting by setting', () => {
    expect(configChanges(whole, structuredClone(whole))).toBeNull();
    expect(configChanges(whole, { ...whole, enabled: false, tools: { ...whole.tools, disabled: ['get_lists'] } })).toEqual({ enabled: false, tools: { disabled: ['get_lists'] } });
  });

  it('are sent one after the other, each with only what it changed', async () => {
    const sent: unknown[] = [];
    const answer: (() => void)[] = [];
    let kept = whole;
    vi.spyOn(api, 'put').mockImplementation((_url, body) => {
      sent.push(body);
      const change = body as Partial<EmberConfig>;
      kept = { ...kept, ...change, privacy: { ...kept.privacy, ...change.privacy } };
      const saved = kept;
      return new Promise((resolve) => answer.push(() => resolve(saved)));
    });
    let save!: ReturnType<typeof useSaveConfig>;
    function Page() {
      save = useSaveConfig();
      return null;
    }
    const qc = new QueryClient();
    qc.setQueryData(emberAdminKeys.state, { config: whole });
    await act(async () => createRoot(page.container()).render(createElement(QueryClientProvider, { client: qc }, createElement(Page))));

    await act(async () => {
      save.mutate((c) => ({ ...c, enabled: false }));
      save.mutate((c) => ({ ...c, privacy: { ...c.privacy, allowCloud: false } }));
    });
    await until(act, () => sent.length === 1);
    await act(() => new Promise((r) => setTimeout(r, 20)));
    expect(sent).toEqual([{ enabled: false }]);
    await act(async () => answer[0]());
    await until(act, () => sent.length === 2);
    expect(sent[1]).toEqual({ privacy: { allowCloud: false } });
    await act(async () => answer[1]());
    expect(kept).toMatchObject({ enabled: false, privacy: { allowCloud: false, memory: true } });
  });
});
