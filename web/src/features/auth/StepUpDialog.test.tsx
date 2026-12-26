import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

/** Confirming with a PIN at the wall display, when people walk away from it. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
vi.mock('../../lib/auth', () => ({ useAuth: () => ({ isDisplay: true }) }));
vi.mock('../../lib/hooks', () => ({ useMembers: () => [] }));
vi.mock('../../ui', () => ({ Avatar: () => null, Button: () => null, EmptyState: () => null, Field: () => null, Modal: () => null, TextInput: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { STEP_UP_IDLE_MS, StepUpDialog, useStepUp } from './StepUpDialog';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test', maxTouchPoints: 0 }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a PIN check that answers after its dialog was closed', () => {
  it('does not confirm whatever has been asked for since', async () => {
    let stepUp!: ReturnType<typeof useStepUp>;
    function Panel() {
      stepUp = useStepUp();
      return null;
    }
    await act(async () => createRoot(page.container()).render(<Panel />));
    const dialog = () => stepUp.dialog as ReactElement<{ onDone(grant: unknown): void }>;

    const first = vi.fn(async () => 'first');
    const second = vi.fn(async () => 'second');
    await act(async () => void stepUp.run({ title: 'Heating off' }, first));
    const closedDialog = dialog().props;
    await act(async () => closedDialog.onDone(null));
    await act(async () => void stepUp.run({ title: 'Unlock the door' }, second));

    await act(async () => closedDialog.onDone({ token: 't', expiresAt: '' }));
    expect(second).not.toHaveBeenCalled();
    expect(first).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();

    await act(async () => dialog().props.onDone({ token: 't2', expiresAt: '' }));
    expect(second).toHaveBeenCalledTimes(1);
  });
});

describe('a PIN dialog left open', () => {
  it('closes by itself', async () => {
    vi.useFakeTimers();
    const done = vi.fn();
    const root = createRoot(page.container());
    await act(async () => root.render(<StepUpDialog title="Heating off" onDone={done} />));
    await act(async () => void vi.advanceTimersByTime(STEP_UP_IDLE_MS - 1));
    expect(done).not.toHaveBeenCalled();
    await act(async () => void vi.advanceTimersByTime(1));
    expect(done).toHaveBeenCalledWith(null);
    await act(async () => root.unmount());
  });
});
