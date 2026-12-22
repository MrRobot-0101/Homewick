/**
 * Access headers: extra HTTP request headers that a reverse proxy in front of
 * this Homewick insists on (Pangolin, Cloudflare Access…). The family types them
 * into the (retired) Android app's connect screen; see ./index.
 *
 * The app adds them natively to every request that has no body (pages,
 * scripts, images, the service worker's own fetches). It cannot do that for
 * requests WITH a body — a WebView does not show those to the app — so this
 * module adds them from inside the page, to `fetch` and `XMLHttpRequest`
 * calls that go to this page's own origin. Requests to any other origin are
 * never touched: the headers are secrets.
 *
 * How they get here: before any page script runs, the app defines
 * `window.__homewickAccessHeaders` (only in documents of the server's origin).
 * `installAccessHeaders()` reads it once, removes it, and keeps the values in
 * this module — never in storage, never in a log, never in a URL.
 */
import { warn } from './capacitor';

interface AccessHeader {
  readonly name: string;
  readonly value: string;
}

interface ShellWindow {
  __homewickAccessHeaders?: unknown;
}

let headers: readonly AccessHeader[] = [];
let installed = false;

function readFromShell(): AccessHeader[] {
  const list: AccessHeader[] = [];
  try {
    const w = window as unknown as ShellWindow;
    const raw = w.__homewickAccessHeaders;
    if (Array.isArray(raw)) {
      for (const item of raw as unknown[]) {
        const h = item as Partial<AccessHeader> | null;
        if (h && typeof h.name === 'string' && typeof h.value === 'string' && h.name && h.value) list.push({ name: h.name, value: h.value });
      }
    }
    try {
      delete w.__homewickAccessHeaders;
    } catch {
      /* not configurable: leave it */
    }
  } catch {
    /* no shell, no headers */
  }
  return list;
}

function isSameOrigin(url: string | URL): boolean {
  try {
    return new URL(String(url), window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

function wrapFetch(list: readonly AccessHeader[]): void {
  const original = window.fetch;
  if (typeof original !== 'function') return;

  const wrapped = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    let nextInit = init;
    try {
      const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
      if (isSameOrigin(request ? request.url : String(input))) {
        // `init.headers`, when given, replaces the Request's own headers — so start from whichever applies.
        const merged = new Headers(init?.headers ?? request?.headers);
        let added = false;
        for (const h of list) {
          if (merged.has(h.name)) continue; // the caller set this one itself; leave it alone
          merged.set(h.name, h.value);
          added = true;
        }
        if (added) {
          nextInit = { ...init, headers: merged };
          // If the server ever redirects this request to another site, fail rather than follow it there
          // with the headers attached. (Callers that chose a mode keep it.)
          if (!request && nextInit.mode === undefined) nextInit.mode = 'same-origin';
        }
      }
    } catch {
      nextInit = init;
    }
    return original.call(window, input, nextInit);
  };
  window.fetch = wrapped;
}

function wrapXhr(list: readonly AccessHeader[]): void {
  if (typeof XMLHttpRequest === 'undefined') return;
  const proto = XMLHttpRequest.prototype;
  const open = proto.open;
  const send = proto.send;
  const setRequestHeader = proto.setRequestHeader;
  /** Per request: does it go to this origin, and which headers did the caller set itself? */
  const state = new WeakMap<XMLHttpRequest, { ours: boolean; set: Set<string> }>();

  proto.open = function (this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]): void {
    try {
      state.set(this, { ours: isSameOrigin(url), set: new Set() });
    } catch {
      /* fall through to the original */
    }
    (open as (...args: unknown[]) => void).call(this, method, url, ...rest);
  } as typeof proto.open;

  proto.setRequestHeader = function (this: XMLHttpRequest, name: string, value: string): void {
    try {
      state.get(this)?.set.add(String(name).toLowerCase());
    } catch {
      /* fall through to the original */
    }
    setRequestHeader.call(this, name, value);
  };

  proto.send = function (this: XMLHttpRequest, body?: Parameters<typeof send>[0]): void {
    try {
      const s = state.get(this);
      if (s?.ours) {
        for (const h of list) {
          if (s.set.has(h.name.toLowerCase())) continue;
          s.set.add(h.name.toLowerCase());
          setRequestHeader.call(this, h.name, h.value);
        }
      }
    } catch {
      /* send it as it is */
    }
    send.call(this, body);
  };
}

/**
 * Called first thing by `initNative()`, before the app makes its first API
 * call. Does nothing unless the Android app handed over access headers.
 */
export function installAccessHeaders(): void {
  if (installed) return;
  installed = true;
  const list = readFromShell();
  if (list.length === 0) return;
  headers = list;
  try {
    wrapFetch(list);
  } catch (err) {
    warn('could not add access headers to fetch', err);
  }
  try {
    wrapXhr(list);
  } catch (err) {
    warn('could not add access headers to XMLHttpRequest', err);
  }
}

/**
 * True when this page is inside the Android app and the app sends access
 * headers. `EventSource` cannot carry request headers, so `lib/realtime.ts`
 * uses the fetch-based reader in `./eventStream` when this is true.
 */
export function accessHeadersActive(): boolean {
  return headers.length > 0;
}

/** The header names only (for Settings → About). Values never leave this module. */
export function accessHeaderNames(): string[] {
  return headers.map((h) => h.name);
}
