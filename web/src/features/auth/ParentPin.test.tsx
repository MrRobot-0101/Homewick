import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());
/** What the box on screen was last given. */
const box = vi.hoisted(() => ({ open: false, title: '', close: () => {}, cancel: () => {}, type: (_pin: string) => {} }));
vi.mock('../../ui', () => ({
  Modal: ({ open, title, onClose, children }: { open: boolean; title?: string; onClose: () => void; children: ReactNode }) => {
    Object.assign(box, { open, title, close: onClose });
    return open ? <>{children}</> : null;
  },
  Field: ({ children }: { children: ReactNode }) => <>{children}</>,
  TextInput: ({ onChange }: { onChange: (e: { target: { value: string } }) => void }) => ((box.type = (value) => onChange({ target: { value } })), null),
  Button: ({ children, onClick }: { children: string; onClick?: () => void }) => (onClick && (box.cancel = onClick), null),
}));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ApiRequestError } from '../../lib/api';
import { PIN_WAIT_MS, ParentPinHost, withParentPin, withParentPinIfAsked } from './ParentPin';

const refused = (code: string) => new ApiRequestError(403, code, 'No');

describe('asking for the PIN only when the server does', () => {
  it('sends the change without a PIN first, and does not ask when that is enough', async () => {
    const run = vi.fn(async (_pin?: string) => 'saved');
    expect(await withParentPinIfAsked({ title: 'Save?' }, run)).toBe('saved');
    expect(run.mock.calls).toEqual([[]]);
  });

  it('opens the PIN prompt when the server asks for one', async () => {
    const run = vi.fn((_pin?: string) => Promise.reject(refused('parent_pin_required')));
    // No prompt is mounted in this test, so reaching for it is what shows.
    await expect(withParentPinIfAsked({ title: 'Save?' }, run)).rejects.toThrow('The PIN prompt is not ready yet');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('passes every other refusal on', async () => {
    const err = refused('managed_by_cloud');
    await expect(withParentPinIfAsked({ title: 'Save?' }, () => Promise.reject(err))).rejects.toBe(err);
  });
});

describe('closing the box once the PIN has been sent', () => {
  afterEach(() => vi.useRealTimers());

  /** The box open with a PIN sent, and the change not yet answered. */
  async function sent(title: string) {
    const root = createRoot(page.container());
    await act(async () => root.render(<ParentPinHost />));
    let answer!: (value: string) => void;
    const told = vi.fn();
    await act(async () => void withParentPin({ title }, () => new Promise<string>((r) => (answer = r))).then(told, (err: Error) => told(err.message)));
    await act(async () => box.type('1234'));
    await act(async () => void page.propsOf<{ onSubmit(e: unknown): void }>('form').onSubmit({ preventDefault: () => undefined }));
    return { root, told, answer: (value: string) => act(async () => answer(value)) };
  }

  it('does not report it cancelled: the box waits for the answer', async () => {
    const { root, told, answer } = await sent('Make a link?');
    await act(async () => box.cancel());
    await act(async () => box.close());
    expect(told).not.toHaveBeenCalled();
    expect(box.open).toBe(true);
    await answer('the link');
    expect(told).toHaveBeenCalledWith('the link');
    expect(box.open).toBe(false);
    await act(async () => root.unmount());
  });

  it('can be closed when no answer comes, saying it may still go through; a late one leaves the next box alone', async () => {
    vi.useFakeTimers();
    const { root, told, answer } = await sent('Remove the device?');
    await act(async () => void vi.advanceTimersByTime(PIN_WAIT_MS));
    await act(async () => box.close());
    expect(told).toHaveBeenCalledWith(expect.stringContaining('may still go through'));
    expect(box.open).toBe(false);
    await act(async () => void withParentPin({ title: 'Add someone?' }, async () => 'added'));
    await answer('late');
    expect(box.open).toBe(true);
    expect(box.title).toBe('Add someone?');
    await act(async () => root.unmount());
  });
});

describe('two changes asking for the PIN close together', () => {
  const submit = () => act(async () => void page.propsOf<{ onSubmit(e: unknown): void }>('form').onSubmit({ preventDefault: () => undefined }));

  it('asks for them one after the other, and both get an answer', async () => {
    const root = createRoot(page.container());
    await act(async () => root.render(<ParentPinHost />));
    const first = vi.fn();
    const second = vi.fn();
    const run = vi.fn(async (_pin: string) => 'saved');
    await act(async () => {
      void withParentPin({ title: 'Lift a category?' }, async () => 'lifted').then(first);
      void withParentPin({ title: 'Stop checking?' }, run).then(second);
    });
    expect(box.title).toBe('Lift a category?');
    await act(async () => box.cancel());
    expect(first).toHaveBeenCalledWith(null);
    expect(second).not.toHaveBeenCalled();
    expect(box.open).toBe(true);
    expect(box.title).toBe('Stop checking?');
    await act(async () => box.type('1234'));
    await submit();
    expect(run).toHaveBeenCalledWith('1234');
    expect(second).toHaveBeenCalledWith('saved');
    expect(box.open).toBe(false);
    await act(async () => root.unmount());
  });
});
