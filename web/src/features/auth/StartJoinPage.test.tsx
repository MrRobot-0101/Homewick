import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The wall display set-up link, opened on a device somebody is already using. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
const seen = vi.hoisted(() => ({ auth: {} as Record<string, unknown>, post: vi.fn(), confirm: vi.fn(), navigate: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => seen.navigate }));
vi.mock('../../lib/auth', () => ({ useAuth: () => seen.auth }));
vi.mock('../../lib/api', async (original) => ({ ...(await original<object>()), api: { post: seen.post } }));
vi.mock('../../lib/startSite', () => ({ takeTicket: () => 't'.repeat(43), backToStart: () => undefined }));
vi.mock('../../ui', () => ({ confirmDialog: seen.confirm, LoadingBlock: () => null }));
vi.mock('./AuthPages', () => ({ AuthFrame: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { StartJoinPage } from './StartJoinPage';

beforeEach(() => {
  vi.stubGlobal('navigator', { userAgent: 'test' });
  seen.post.mockReset().mockResolvedValue({});
  seen.confirm.mockReset();
  seen.navigate.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

async function open(me: { name: string } | null, device: Record<string, string>) {
  seen.auth = { me, status: { device }, refresh: async () => undefined };
  await act(async () => createRoot(page.container()).render(<StartJoinPage />));
  await act(() => new Promise((r) => setTimeout(r, 10)));
}
const ticket = { ticket: 't'.repeat(43) };

describe('the set-up link for a wall display', () => {
  it('asks before signing somebody out, and sends nothing if they cancel', async () => {
    seen.confirm.mockResolvedValue(false);
    await open({ name: 'Anna' }, { status: 'approved', kind: 'member' });
    expect(seen.confirm).toHaveBeenCalledTimes(1);
    expect(seen.post).not.toHaveBeenCalled();
    expect(seen.navigate).toHaveBeenCalledWith('/', { replace: true });
  });

  it('asks on a trusted family phone with nobody signed in, and says so once they agree', async () => {
    seen.confirm.mockResolvedValue(true);
    await open(null, { status: 'approved', kind: 'member' });
    expect(seen.post).toHaveBeenCalledWith('/api/auth/device/start-ticket', { ...ticket, replaceSession: true });
  });

  it('goes straight ahead on a new display', async () => {
    await open(null, { status: 'none' });
    expect(seen.confirm).not.toHaveBeenCalled();
    expect(seen.post).toHaveBeenCalledWith('/api/auth/device/start-ticket', ticket);
  });
});
