import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** The attachment queue while people come and go on one browser. */

const page = await vi.hoisted(async () => (await import('../../test/page')).standInPage());

class Upload {
  static sent: Upload[] = [];
  upload = {};
  status = 0;
  responseText = '';
  headers: Record<string, string> = {};
  aborted = false;
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  open() {}
  setRequestHeader(k: string, v: string) {
    this.headers[k] = v;
  }
  send() {
    Upload.sent.push(this);
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

beforeEach(() => {
  vi.resetModules();
  Upload.sent = [];
  vi.stubGlobal('XMLHttpRequest', Upload);
  vi.stubGlobal('navigator', { userAgent: 'test' });
});
afterEach(() => vi.unstubAllGlobals());

const file = (name: string) => ({ file: new File(['x'], name) });
const settle = () => new Promise((r) => setTimeout(r, 30));

async function open() {
  const owner = await import('../../lib/sessionOwner');
  const uploads = await import('./uploads');
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const shown: { names: string[] } = { names: [] };
  function Rows() {
    shown.names = uploads.useUploads('trips.booking', 'b1').map((u) => u.name);
    return null;
  }
  owner.setSessionOwner('anna');
  const root = createRoot(page.container());
  await act(async () => root.render(<Rows />));
  return { owner, uploads, act, shown };
}

it('neither shows nor sends one person’s files to the next, and sends them when their own person is back', async () => {
  const { owner, uploads, act, shown } = await open();
  await act(async () => uploads.enqueueUploads('trips.booking', 'b1', [file('tickets.pdf'), file('passport.pdf')], null));
  expect(Upload.sent).toHaveLength(1);
  expect(Upload.sent[0]!.headers['X-Homewick-Change-Owner']).toBe('anna');

  await act(async () => owner.setSessionOwner('ben'));
  expect(shown.names).toEqual([]);
  await act(async () => {
    Upload.sent[0]!.answer(201, []);
    await settle();
  });
  expect(Upload.sent).toHaveLength(1);

  await act(async () => {
    owner.setSessionOwner('anna');
    await settle();
  });
  expect(shown.names).toEqual(['passport.pdf']);
  expect(Upload.sent).toHaveLength(2);
});

it('drops the files of a person who signs out, the one on its way included', async () => {
  const { owner, uploads, act, shown } = await open();
  await act(async () => uploads.enqueueUploads('trips.booking', 'b1', [file('tickets.pdf'), file('passport.pdf')], null));
  await act(async () => {
    owner.setSessionOwner(null);
    owner.dropUnsent('anna');
    await settle();
  });
  expect(Upload.sent[0]!.aborted).toBe(true);
  await act(async () => {
    owner.setSessionOwner('anna');
    await settle();
  });
  expect(shown.names).toEqual([]);
  expect(Upload.sent).toHaveLength(1);
});

it('tries a file again under the same id, so a lost answer does not add it twice', async () => {
  const { uploads, act } = await open();
  await act(async () => uploads.enqueueUploads('trips.booking', 'b1', [file('tickets.pdf')], null));
  await act(async () => {
    Upload.sent[0]!.onerror!();
    await settle();
  });
  await act(async () => uploads.retryUpload(1));
  // Still being saved from the first try: it can be tried once more.
  await act(async () => {
    Upload.sent[1]!.answer(409, { error: 'request_in_progress', message: 'This change is already being saved' });
    await settle();
  });
  await act(async () => uploads.retryUpload(1));
  expect(Upload.sent).toHaveLength(3);
  expect(new Set(Upload.sent.map((u) => u.headers['X-Homewick-Request-Id'])).size).toBe(1);
  expect(Upload.sent[0]!.headers['X-Homewick-Request-Id']).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
});

it('holds a new version of the app back while files are going up, and not once they have failed', async () => {
  const { uploads, act } = await open();
  const { workInHand } = await import('../../pwa/busy');
  expect(workInHand()).toBe(false);
  await act(async () => uploads.enqueueUploads('trips.booking', 'b1', [file('tickets.pdf')], null));
  expect(workInHand()).toBe(true);
  await act(async () => {
    Upload.sent[0]!.answer(507, { error: 'error', message: 'No room' });
    await settle();
  });
  expect(workInHand()).toBe(false);
});
