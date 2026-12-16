import { beforeEach, describe, expect, it } from 'vitest';
import { forgetJoinCode, readJoinCode } from './joinCode';

function fakeWindow(url: string) {
  const u = new URL(url, 'https://home.example');
  const win = {
    location: { pathname: u.pathname, search: u.search, hash: u.hash },
    history: {
      state: null as unknown,
      replaceState(_d: unknown, _t: string, next?: string | URL | null) {
        const n = new URL(String(next), 'https://home.example');
        win.location = { pathname: n.pathname, search: n.search, hash: n.hash };
      },
    },
  };
  return win;
}

describe('readJoinCode', () => {
  beforeEach(() => forgetJoinCode());
  it('reads the code once and takes it out of the address bar', () => {
    const win = fakeWindow('/join?code=abc123');
    expect(readJoinCode(win)).toBe('abc123');
    expect(win.location.search).toBe('');
    expect(win.location.pathname).toBe('/join');
    // Still there for the page after the address has been cleaned.
    expect(readJoinCode(win)).toBe('abc123');
  });
  it('keeps other query parameters and returns null when there is no code', () => {
    const win = fakeWindow('/join?code=x&a=1');
    readJoinCode(win);
    expect(win.location.search).toBe('?a=1');
    forgetJoinCode();
    expect(readJoinCode(fakeWindow('/join'))).toBeNull();
  });
});
