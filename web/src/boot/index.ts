/**
 * Starts the app again when its own script fails to download (a change of network, a short outage, a restart of
 * Homewick). Without this the page would stay empty until somebody reloaded it, which nobody does on a wall display.
 *
 * It cannot be part of that script, so it is a small file of its own (web/scripts/boot-script.ts): not written into
 * the page, to keep the content security policy as strict as it is, and with a hash in its name, so a browser that
 * has opened Homewick before already has it when the network fails. The page names it twice, in case its first
 * download is lost along with the others; the second copy does nothing if the first one ran.
 *
 * Only a reload will do: a page does not ask again for a script it names, and Safari and older versions of Firefox
 * remember that a module failed.
 * It reloads only once Homewick answers, after a pause that grows with every reload up to five minutes, and never
 * once the app has started, so nothing anybody typed can be lost.
 */
import { displayServerHealthy } from '../features/display/recovery';
import { MSG_SKIP_WAITING } from '../pwa/shared';
import { START_TRIES_KEY } from './progress';

const PAUSES_S = [2, 5, 15, 60, 300];
const SERVER_AWAY_S = 10;

let planned = false;
/** The message in index.html, which the app replaces as it starts. */
const waiting = () => document.getElementById('starting') !== null;
const after = (seconds: number, fn: () => Promise<void>) => void setTimeout(() => void fn().catch(() => undefined), seconds * 1000);

async function startAgain(tries: number): Promise<void> {
  if (!waiting()) return;
  if (!(await displayServerHealthy())) return after(SERVER_AWAY_S, () => startAgain(tries));
  // It was not a passing failure: the service worker may be handing out a page whose script is gone. Fetch the new version.
  if (tries > 0) await newVersion().catch(() => undefined);
  // If this cannot be saved it throws, and there is no reload: without the count it could go round and round.
  sessionStorage.setItem(START_TRIES_KEY, String(tries + 1));
  if (waiting()) window.location.reload();
}

async function newVersion(): Promise<void> {
  const reg = await navigator.serviceWorker?.getRegistration();
  if (!reg) return;
  await Promise.race([reg.update(), new Promise((done) => setTimeout(done, 5000))]);
  reg.waiting?.postMessage({ type: MSG_SKIP_WAITING });
}

function plan(): void {
  if (planned) return;
  planned = true;
  let tries = 0;
  try {
    tries = Number(sessionStorage.getItem(START_TRIES_KEY)) || 0;
  } catch {
    return; // no storage: the link in the message is there
  }
  after(PAUSES_S[Math.min(tries, PAUSES_S.length - 1)]!, () => startAgain(tries));
}

const page = document.documentElement;
if (!page.hasAttribute('data-boot')) {
  page.setAttribute('data-boot', '');

  window.addEventListener(
    'error',
    (event) => {
      if (event.target instanceof HTMLScriptElement && event.target.type === 'module') plan();
    },
    true, // failed downloads do not bubble
  );
  // The copy at the end of the page may have missed that. By 'load' the app's script has run or failed, so if the
  // message is still there after the pause, it failed.
  if (document.body) window.addEventListener('load', plan);

  // The link works without this, but would drop a "#…" at the end of the address.
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || !event.target.closest('#starting a')) return;
    event.preventDefault();
    window.location.reload();
  });
}
