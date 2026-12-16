/**
 * An invite, PIN reset or recovery link carries its code in the address (/join?code=…). The code is read once, kept
 * in memory for the page that uses it, and taken out of the address bar so it does not sit in the history, a
 * bookmark or a screen share.
 */
interface AddressBar {
  location: { pathname: string; search: string; hash: string };
  history: { state: unknown; replaceState(data: unknown, unused: string, url?: string | URL | null): void };
}

let held: string | null = null;

/** The code from the address (removing it from there the first time it is seen), or the one already read. */
export function readJoinCode(win: AddressBar = window): string | null {
  const params = new URLSearchParams(win.location.search);
  if (params.has('code')) {
    held = params.get('code') ?? '';
    params.delete('code');
    const rest = params.toString();
    win.history.replaceState(win.history.state, '', win.location.pathname + (rest ? `?${rest}` : '') + win.location.hash);
  }
  return held;
}

/** The code has been used or abandoned. */
export function forgetJoinCode(): void {
  held = null;
}
