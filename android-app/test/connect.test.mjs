// Runs www/connect.js against a small fake page and a fake Capacitor, to check that a link never connects by
// itself and that saved access headers are only sent to the address they were entered for.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../www/connect.js', import.meta.url), 'utf8');

function fakeElement() {
  const el = {
    children: [],
    attrs: {},
    value: '',
    hidden: false,
    textContent: '',
    disabled: false,
    listeners: {},
    className: '',
    appendChild(c) {
      el.children.push(c);
      c.parentNode = el;
      return c;
    },
    removeChild(c) {
      el.children = el.children.filter((x) => x !== c);
    },
    setAttribute(k, v) {
      el.attrs[k] = v;
    },
    getAttribute: (k) => el.attrs[k] ?? null,
    removeAttribute(k) {
      delete el.attrs[k];
    },
    addEventListener(type, fn) {
      (el.listeners[type] ||= []).push(fn);
    },
    focus() {},
    querySelector(sel) {
      const m = /\[data-field="(\w+)"\]/.exec(sel);
      if (m) {
        const find = (n) => {
          for (const c of n.children) {
            if (c.attrs?.['data-field'] === m[1]) return c;
            const r = find(c);
            if (r) return r;
          }
          return null;
        };
        return find(el);
      }
      return null;
    },
    querySelectorAll: () => [],
    set open(v) {},
  };
  return el;
}

async function boot({ stored }) {
  const elements = {};
  const store = { ...stored };
  const requests = [];
  const listeners = {};
  const document = {
    getElementById: (id) => (elements[id] ||= fakeElement()),
    createElement: () => fakeElement(),
    querySelectorAll: () => [],
  };
  const Preferences = {
    get: async ({ key }) => ({ value: store[key] ?? null }),
    set: async ({ key, value }) => void (store[key] = value),
    remove: async ({ key }) => void delete store[key],
  };
  const CapacitorHttp = {
    get: async (options) => {
      requests.push(options);
      return { status: 200, data: { ok: true, name: 'homewick' }, headers: {} };
    },
  };
  const App = { addListener: (name, fn) => void (listeners[name] = fn), minimizeApp() {} };
  const HomewickShell = { restart: async () => {} };
  const window = {
    Capacitor: { isNativePlatform: () => true, Plugins: { Preferences, CapacitorHttp, App, HomewickShell } },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false }),
    btoa: (s) => Buffer.from(s, 'binary').toString('base64'),
    location: { replace() {} },
  };
  window.window = window;
  const context = vm.createContext({ window, document, URL, Promise, setTimeout, clearTimeout, console, unescape, encodeURIComponent, decodeURIComponent, fetch: undefined });
  vm.runInContext(source, context);
  await new Promise((r) => setTimeout(r, 20));
  return { elements, store, requests, listeners, window };
}

const savedHeaders = JSON.stringify([{ name: 'X-Access-Token', value: 'secret' }]);

test('a homewick:// link only fills in the address', async () => {
  const app = await boot({ stored: { 'homewick.headers': savedHeaders, 'homewick.headersOrigin': 'https://mine.example' } });
  app.listeners.appUrlOpen({ url: 'homewick://connect?url=' + encodeURIComponent('https://evil.example') });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(app.elements.address.value, 'https://evil.example');
  assert.equal(app.requests.length, 0, 'no request is made until Connect is pressed');
});

test('saved headers are not sent to a different address', async () => {
  const app = await boot({ stored: { 'homewick.headers': savedHeaders, 'homewick.headersOrigin': 'https://mine.example' } });
  await app.window.homewickConnect.connect('https://evil.example');
  assert.equal(app.requests.length, 0, 'nothing is sent while the saved headers belong elsewhere');
  assert.equal(app.store['homewick.headers'], undefined);
  assert.match(app.elements['address-error'].textContent, /was not sent to evil\.example/);
});

test('saved headers are sent to the address they were entered for, and saved with it', async () => {
  const app = await boot({ stored: { 'homewick.headers': savedHeaders, 'homewick.headersOrigin': 'https://mine.example' } });
  await app.window.homewickConnect.connect('https://mine.example');
  assert.equal(app.requests.length, 1);
  assert.equal(app.requests[0].headers['X-Access-Token'], 'secret');
  assert.equal(app.store['homewick.headersOrigin'], 'https://mine.example');
});
