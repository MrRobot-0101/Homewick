import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The confirm dialog sits above the sign-in screen: a question does not outlive the session that asked it. */

const page = await vi.hoisted(async () => (await import('../test/page')).standInPage());
vi.mock('react-dom', async (original) => ({ ...(await original<typeof import('react-dom')>()), createPortal: () => null }));

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { setSessionOwner } from '../lib/sessionOwner';
import { confirmDialog, Modal, UiProvider } from './index';

beforeEach(() => vi.stubGlobal('navigator', { userAgent: 'test' }));
afterEach(() => vi.unstubAllGlobals());

async function ask() {
  await act(async () => createRoot(page.container()).render(<UiProvider>{null}</UiProvider>));
  const answered: boolean[] = [];
  await act(async () => void confirmDialog({ title: 'Delete the present for Sam?' }).then((v) => answered.push(v)));
  return answered;
}
const settle = () => act(() => new Promise((r) => setTimeout(r, 10)));

// First in the file: the tests below leave a question open, which keeps the page from scrolling.
it('leaves the page scrolling again when an editor and the question over it close together', async () => {
  const { style } = (page.document as unknown as { body: { style: { overflow?: string } } }).body;
  style.overflow = '';
  const root = createRoot(page.container());
  // The editor is higher up the tree than the question, as a page is above the confirm dialog.
  const draw = (editor: boolean, question: boolean) =>
    act(async () =>
      root.render(
        <>
          <Modal open={editor} onClose={() => undefined} title="Bin">
            {null}
          </Modal>
          <Modal open={question} onClose={() => undefined} title="Delete bin?">
            {null}
          </Modal>
        </>,
      ),
    );
  await draw(true, false);
  await draw(true, true);
  expect(style.overflow).toBe('hidden');
  await draw(false, false);
  expect(style.overflow).toBe('');
});

it('is answered “no” when somebody else is signed in, or nobody', async () => {
  for (const next of ['ben', null]) {
    setSessionOwner('anna');
    const answered = await ask();
    await act(async () => setSessionOwner(next));
    await settle();
    expect(answered).toEqual([false]);
  }
});

it('is answered “no” as soon as the server says nobody is signed in', async () => {
  setSessionOwner('anna');
  const answered = await ask();
  await act(async () => void page.window.dispatchEvent(new Event('homewick:unauthenticated')));
  await settle();
  expect(answered).toEqual([false]);
});

it('stays open when somebody signs in where nobody was', async () => {
  setSessionOwner(null);
  const answered = await ask();
  await act(async () => setSessionOwner('anna'));
  await settle();
  expect(answered).toEqual([]);
});
