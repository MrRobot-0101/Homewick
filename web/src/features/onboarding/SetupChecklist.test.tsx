import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnboardingState, SetupItem } from '@homewick/shared';

/** The short checklist on Today: who sees it, at which address, and what it leaves out while it is there. */

const auth = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../lib/auth', () => ({ useAuth: () => auth }));

import { AvailableUpdateCard } from '../admin/AvailableUpdateCard';
import { FinishSettingUpCard } from './FinishSettingUpCard';
import { ONBOARDING_KEY } from './api';

const list = (over: Partial<Record<SetupItem['id'], SetupItem['state']>> = {}): SetupItem[] =>
  (['home', 'bins', 'family', 'https', 'install', 'notifications', 'display'] as const).map((id) => ({ id, state: over[id] ?? 'todo' }));

function state(checklist: SetupItem[] | null, over: Partial<OnboardingState> = {}): OnboardingState {
  return { steps: [{ id: 'household', state: 'todo', hasData: false }], current: 'household', finished: false, dismissed: false, checklist, updatedAt: null, ...over };
}

function browser(secure: boolean) {
  vi.stubGlobal('window', { isSecureContext: secure, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }), addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('navigator', { userAgent: 'test', maxTouchPoints: 0 });
}

const html = (data?: OnboardingState) => {
  const qc = new QueryClient();
  if (data) qc.setQueryData(ONBOARDING_KEY, data);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <FinishSettingUpCard>
          <p>the install card</p>
        </FinishSettingUpCard>
      </MemoryRouter>
    </QueryClientProvider>,
  );
};

beforeEach(() => {
  auth.isAdmin = true;
  browser(true);
});
afterEach(() => vi.unstubAllGlobals());

describe('the checklist on Today', () => {
  it('counts what is done, keeps what is left with a way to it and to skip it, and stands in for the install card', () => {
    const out = html(state(list({ home: 'done', bins: 'skipped' })));
    expect(out).toContain('1 of 6 done');
    expect(out).toContain('href="/settings/family"');
    expect(out).toContain('aria-label="Skip Wall display"');
    expect(out).not.toContain('aria-label="Skip Home and weather"');
    expect(out).not.toContain('aria-label="Skip Bin days"');
    expect(out).toContain('Bin days, skipped');
    expect(out).not.toContain('the install card');
  });

  it('on plain http asks for an https address in place of what needs one', () => {
    browser(false);
    const http = html(state(list()));
    expect(http).toContain('0 of 5 done');
    expect(http).toContain('Set up an https address');
    expect(http).toContain('Others on your network could read PINs and sign-ins');
    expect(http).not.toContain('Skip Notifications');
    expect(http).not.toContain('Skip Homewick on your phone');
    browser(true);
    const https = html(state(list()));
    expect(https).not.toContain('https address');
    expect(https).toContain('Skip Notifications');
  });

  it('is not shown to anyone who is not an admin; they keep the install card', () => {
    auth.isAdmin = false;
    expect(html(state(list()))).toBe('<p>the install card</p>');
  });

  it('without a checklist, the card there was before and the install card are both as they were', () => {
    const before = html(state(null));
    expect(before).toContain('Next: your household');
    expect(before).toContain('the install card');
    expect(html(state(null, { finished: true, dismissed: true }))).toBe('<p>the install card</p>');
  });

  it('shows nothing until it is known whether there is one', () => {
    expect(html()).toBe('');
  });
});

describe('the question about new versions', () => {
  const asks = (data: OnboardingState) => {
    const qc = new QueryClient();
    qc.setQueryData(['settings', 'update-check'], { available: true, enabled: false, offer: true, running: '0.9.12', checkedAt: null, failed: false, update: null, closed: false });
    qc.setQueryData(ONBOARDING_KEY, data);
    return renderToStaticMarkup(
      <QueryClientProvider client={qc}>
        <AvailableUpdateCard />
      </QueryClientProvider>,
    );
  };
  it('waits until the checklist has gone, even when every step of the guide is done', () => {
    const guideDone = { current: null, finished: true };
    expect(asks(state(list(), guideDone))).toBe('');
    expect(asks(state(null, guideDone))).toContain('Yes, tell me');
  });
});
