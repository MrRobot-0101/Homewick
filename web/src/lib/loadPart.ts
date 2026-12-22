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
  /** Reload the page, onto the new version if there is one. False if now is not the moment, or it was tried only just before. */
  reload(server: ServerSays, asked: boolean): Promise<boolean>;
}

const PAUSES_MS = [1000, 2000, 4000];
const DISPLAY_PAUSE_MS = 30_000;
/** Long enough for a new version to be fetched and take over. */
const RELOADING_MS = 20_000;

/**
 * Tries a few times with growing pauses, then throws `PartNotLoaded`.
 *
 * Trying again is enough in Chrome and in Firefox today. Safari and older versions of Firefox can remember that a module
 * failed, and then fail at once without asking the server. Asking for it under another address would get round that, but the app could then hold two copies of
 * one part. So if the server is there and the part still will not load, only a fresh page helps. The same goes for a part
 * that is gone from the server because it has a new version; that needs no further tries.
 */
export async function loadPart<T>(load: () => Promise<T>, { display, asked }: PartSituation, tools: PartTools): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      const part = await load();
      if (await tools.mendStyles()) return part;
    } catch {
      /* below */
    }
    const server = await tools.askServer();
    const enough = asked || tries >= PAUSES_MS.length || server === 'new version';
    if (enough && server !== 'nothing' && (await tools.reload(server, asked))) await tools.pause(RELOADING_MS);
    if (enough && !display) throw new PartNotLoaded(server);
    await tools.pause(PAUSES_MS[tries] ?? DISPLAY_PAUSE_MS);
  }
}
