/**
 * Downloading a part of the app that is only fetched when it is needed. One failed download (a change of network, a
 * short outage, a restart of Homewick) must not leave the page empty.
 */

/** What the server says after a failure: no answer; it still has this version; or it has a newer one. */
export type ServerSays = 'nothing' | 'same version' | 'new version';

export class PartNotLoaded extends Error {
  constructor(readonly server: ServerSays) {
    super('A part of the app could not be downloaded');
  }
}

export interface PartSituation {
  /** A wall display: nobody is there to press a button, so never give up. */
  display: boolean;
  /** Somebody pressed "Try again". */
  asked: boolean;
}

export interface PartTools {
  pause(ms: number): Promise<void>;
  /** Ask again for stylesheets that failed; false while one is still missing. */
  mendStyles(): Promise<boolean>;
  askServer(): Promise<ServerSays>;
  /** Reload the page, onto the new version if there is one. False if now is not the moment, or the last time was too recent. */
  reload(server: ServerSays, asked: boolean): Promise<boolean>;
}

const PAUSES_MS = [1000, 2000, 4000];
/** A wall display goes on after those, up to one try every half minute. */
const DISPLAY_PAUSES_MS = [...PAUSES_MS, 8000, 16_000, 30_000];
/** Long enough for a new version to be fetched and take over. */
const RELOADING_MS = 20_000;

/**
 * Tries a few times with growing pauses, then throws `PartNotLoaded`.
 *
 * Most browsers in use remember that a module failed, and until the page is reloaded every further try fails at once
 * without asking the server: Safari, older versions of Firefox, and Chrome up to 153 at least (159 does not). There is no
 * reliable way to ask which kind this is. So one more try is made, and if that fails too while the server is there, the
 * page is reloaded, as often as `reload` allows. Asking for the part under another address would avoid the
 * reload, but not where a file that the part itself needs was lost, and the app could end up with two copies of one part.
 * A part that is gone from the server because it has a new version needs no further tries.
 */
export async function loadPart<T>(load: () => Promise<T>, { display, asked }: PartSituation, tools: PartTools): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      const part = await load();
      if (await tools.mendStyles()) return part;
    } catch {
      /* below */
    }
    const server = await tools.askServer();
    const pointless = asked || server === 'new version';
    if ((pointless || tries > 1) && server !== 'nothing' && (await tools.reload(server, asked))) await tools.pause(RELOADING_MS);
    if ((pointless || tries > PAUSES_MS.length) && !display) throw new PartNotLoaded(server);
    const pauses = display ? DISPLAY_PAUSES_MS : PAUSES_MS;
    await tools.pause(pauses[Math.min(tries, pauses.length) - 1]!);
  }
}

/** The reloads made because a part did not load: on which page, how many in a row, and when the last one was (epoch ms). */
export interface PartReloads {
  page: string;
  count: number;
  at: number;
}

const LONGEST_MS = 5 * 60_000;

/**
 * What to note down before reloading `page` for a part that did not load, or null if it is too soon after the last time.
 * The first reload is made at once, and then the pauses double from 5 seconds up to 5 minutes, so a part that never
 * loads cannot keep the page reloading. A person is shown the message instead of a second reload within a minute.
 *
 * Parts can be inside one another, so one that did load says nothing about the next: only time, or going to another
 * page, starts the count afresh.
 */
export function nextReload(last: PartReloads | null, page: string, now: number, display: boolean): PartReloads | null {
  const since = last ? now - last.at : 0;
  if (!last || last.page !== page || since < 0 || since > 2 * LONGEST_MS) return { page, count: 1, at: now };
  const pause = Math.min(5000 * 2 ** (last.count - 1), LONGEST_MS);
  return since < Math.max(pause, display ? 0 : 60_000) ? null : { page, count: last.count + 1, at: now };
}
