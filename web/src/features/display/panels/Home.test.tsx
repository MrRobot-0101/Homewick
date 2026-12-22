import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmartHomeSummary } from '@homewick/shared';

type Asked = { queryKey: unknown[]; refetchInterval?: number | (() => number); refetchIntervalInBackground?: boolean };
const seen = vi.hoisted(() => ({ asked: [] as Asked[], live: false }));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({}),
  useQuery: (options: Asked) => {
    seen.asked.push(options);
    return { data: undefined };
  },
}));
vi.mock('../../../lib/realtime', async (original) => ({
  ...(await original<typeof import('../../../lib/realtime')>()),
  useLiveStreamOpen: () => seen.live,
}));
vi.mock('../../auth/StepUpDialog', () => ({ useStepUp: () => ({ dialog: null, run: vi.fn() }) }));

import { DisplayCtx } from '../kiosk';
import { HomePanel } from './Home';

const summary: SmartHomeSummary = { connected: true, headline: 'using 412 W', home: [], away: [], powerNow: 412, open: [], lightsOn: 0, appliances: [], heating: null, solar: null };
const controls = () => seen.asked.find((q) => q.queryKey.join('/') === 'smarthome/display/controls');
const every = () => {
  const interval = controls()?.refetchInterval;
  return typeof interval === 'function' ? interval() : interval;
};

describe('the smart home buttons on a wall display', () => {
  beforeEach(() => {
    seen.asked = [];
    seen.live = false;
  });

  it('are checked every 5 minutes while the live connection is up, and every minute without it', () => {
    renderToStaticMarkup(<HomePanel summary={{ ...summary, controls: true }} />);
    expect(every()).toBe(60_000);
    // The panel draws again when the connection comes back.
    seen.live = true;
    seen.asked = [];
    renderToStaticMarkup(<HomePanel summary={{ ...summary, controls: true }} />);
    expect(every()).toBe(5 * 60_000);
    expect(controls()?.refetchIntervalInBackground).toBe(true);
  });

  it('are checked only every 30 minutes at night, but every minute again without the live connection', () => {
    const night = { u: 10, mode: 'portrait', night: true, quiet: true, resting: false, host: null } as const;
    const draw = () => renderToStaticMarkup(<DisplayCtx.Provider value={night}><HomePanel summary={{ ...summary, controls: true }} /></DisplayCtx.Provider>);
    seen.live = true;
    draw();
    expect(every()).toBe(30 * 60_000);
    seen.live = false;
    seen.asked = [];
    draw();
    expect(every()).toBe(60_000);
  });

  it('are not asked for when nothing was chosen for this display', () => {
    expect(renderToStaticMarkup(<HomePanel summary={{ ...summary, controls: false }} />)).toContain('using 412 W');
    expect(controls()).toBeUndefined();
  });

  it('are still asked for when an older server does not say', () => {
    renderToStaticMarkup(<HomePanel summary={summary} />);
    expect(controls()).toBeDefined();
  });
});
