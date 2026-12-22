import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** What people are told on an address that is not https: the card on Today, and the phone install help. */

const auth = vi.hoisted(() => ({ isAdmin: true }));
vi.mock('../../lib/auth', () => ({ useAuth: () => auth }));

import { AppNudge } from './AppNudge';
import { InstallHelp } from '../settings/AboutSection';

const DAY = 86_400_000;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
const COMPUTER = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36';

let saved: Map<string, string>;
function browser({ secure, userAgent = COMPUTER }: { secure: boolean; userAgent?: string }) {
  vi.stubGlobal('window', {
    isSecureContext: secure,
    location: { origin: secure ? 'https://homewick.example' : 'http://192.168.1.20:4000' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal('navigator', { userAgent, maxTouchPoints: 0 });
}
const html = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );

beforeEach(() => {
  auth.isAdmin = true;
  saved = new Map();
  vi.stubGlobal('localStorage', { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => void saved.set(k, v) });
});
afterEach(() => vi.unstubAllGlobals());

describe('the card on Today', () => {
  it('tells an admin on plain http that PINs and sign-ins can be read, and where to go', () => {
    browser({ secure: false });
    const out = html(<AppNudge />);
    expect(out).toContain('could read PINs and sign-ins');
    expect(out).toContain('href="/settings/about/install"');
    expect(out).toContain('aria-label="Not now"');
  });
  it('is not shown on a secure address, or to anyone who is not an admin', () => {
    browser({ secure: true });
    expect(html(<AppNudge />)).toBe('');
    browser({ secure: false });
    auth.isAdmin = false;
    expect(html(<AppNudge />)).toBe('');
  });
  it('stays away for its week, then comes back; the install card takes its place meanwhile', () => {
    browser({ secure: false, userAgent: IPHONE });
    saved.set('homewick-address-nudge-until', String(Date.now() + DAY));
    const out = html(<AppNudge />);
    expect(out).not.toContain('PINs');
    expect(out).toContain('Add Homewick to your Home Screen');
    saved.set('homewick-address-nudge-until', String(Date.now() - 1));
    expect(html(<AppNudge />)).toContain('could read PINs and sign-ins');
  });
});

describe('the phone install help', () => {
  it('says so to admins, with the way to set up https', () => {
    browser({ secure: false });
    const out = html(<InstallHelp />);
    expect(out).toContain('notifications won&#x27;t work');
    expect(out).toContain('could also read PINs and sign-ins');
    expect(out).toContain('docs/INSTALL.md#https-needed-for-phones');
  });
  it('keeps the shorter notice for everyone else, and none on a secure address', () => {
    browser({ secure: false });
    auth.isAdmin = false;
    const out = html(<InstallHelp />);
    expect(out).toContain('notifications won&#x27;t work');
    expect(out).not.toContain('PINs');
    auth.isAdmin = true;
    browser({ secure: true });
    expect(html(<InstallHelp />)).not.toContain('set-notice--warning');
  });
});
