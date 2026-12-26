import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { Plan } from '@homewick/shared';

/** The sheet for choosing who a plan is shared with, while the plan changes on another screen. */

const page = await vi.hoisted(async () => (await import('../../../test/page')).standInPage());
const seen = vi.hoisted(() => ({}) as { picker: { value: string[]; onChange(ids: string[]): void }; save: { onClick(): void } });
vi.mock('../../../ui', async (original) => ({
  ...(await original<typeof import('../../../ui')>()),
  Modal: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => [children, footer],
  MemberPicker: (props: typeof seen.picker) => ((seen.picker = props), null),
  Button: (props: typeof seen.save) => ((seen.save = props), null),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ShareSheet } from './PlanView';

let sent: unknown[];
beforeEach(() => {
  sent = [];
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('fetch', async (_path: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)));
    return Response.json({ id: 'p1' });
  });
});
afterEach(() => vi.unstubAllGlobals());

const plan = (version: number, sharedWith: string[]) => ({ id: 'p1', version, ownerId: 'me', sharedWith, request: { modes: [] } }) as unknown as Plan;

async function open(first: Plan) {
  const client = new QueryClient();
  const root = createRoot(page.container());
  const show = (p: Plan) =>
    act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <ShareSheet plan={p} onClose={() => undefined} />
        </QueryClientProvider>,
      ),
    );
  await show(first);
  const save = () => act(async () => (seen.save.onClick(), await new Promise((r) => setTimeout(r, 20))));
  return { show, save };
}

describe('saving who a plan is shared with', () => {
  it('does not add back someone taken off on another screen while the sheet was open', async () => {
    const sheet = await open(plan(1, ['bea', 'cal']));
    await sheet.show(plan(2, ['cal']));
    expect(seen.picker.value).toEqual(['cal']);
    await sheet.save();
    expect(sent).toEqual([{ version: 2, memberIds: ['cal'] }]);
  });

  it('keeps the ticks made here on top of the list as it is now', async () => {
    const sheet = await open(plan(1, ['bea', 'cal']));
    await act(async () => seen.picker.onChange(['bea', 'dee']));
    await sheet.show(plan(2, ['cal', 'eve']));
    await sheet.save();
    expect(sent).toEqual([{ version: 2, memberIds: ['eve', 'dee'] }]);
  });
});
