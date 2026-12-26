/**
 * What to do with notifications, decided in plain functions. Kept free of worker and DOM globals (like cachePolicy.ts) so it
 * can be tested on its own: the service worker (src/sw.ts) and the page (pwa/screen.ts) hand in small objects that stand for
 * the real notifications, the network and the windows.
 *
 * Two rules run through all of it:
 *  - Words, labels, methods and addresses never come from a push message. A button is one of the words this file knows,
 *    its label comes from NOTIFICATION_ACTION_LABELS, and an id is only ever sent in a JSON body (or, once checked against
 *    isNoticeId, as one query parameter).
 *  - A normal push always shows a notification, before any tidying. iPhones cancel the subscription of a site that does
 *    not, and Chrome shows its own "updated in the background" message.
 */
import { NOTIFICATION_ACTION_LABELS, type AppNotification, type NotificationActionId, type NotificationOutcome } from '@homewick/shared';

/* ───────────────────────────── Words and addresses ───────────────────────────── */

export const ACT_PATH = '/api/notifications/act';
export const CLOSED_PATH = '/api/notifications/closed';
export const SHOWING_PATH = '/api/notifications/showing';
export const READ_PATH = '/api/notifications/read';
export const ITEM_PATH = '/api/notifications/item/';
/** Who is signed in on this device, asked before a push is shown. Asking does not count as using the session. */
export const WHO_PATH = '/api/auth/who';
export const WHO_TIMEOUT_MS = 4_000;
/** Added to the address of a window opened by tapping a notification, and removed again once the app has read it. */
export const NOTIFICATION_PARAM = 'notification';
/** One system notification per Homewick notification: the tag is how a later one replaces it, and how we find it again. */
export const TAG_PREFIX = 'homewick-';

/** Ids are made of letters, digits, "-" and "_" (server/src/core/util.ts). Anything else is not one of ours. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
export const isNoticeId = (value: unknown): value is string => typeof value === 'string' && ID_PATTERN.test(value);

const ACTION_WORDS = new Set<string>(Object.keys(NOTIFICATION_ACTION_LABELS));
export const isActionWord = (value: unknown): value is NotificationActionId => typeof value === 'string' && ACTION_WORDS.has(value);

/** The words this worker knows, once each, in the order they came. */
export function knownActions(list: unknown): NotificationActionId[] {
  if (!Array.isArray(list)) return [];
  const out: NotificationActionId[] = [];
  for (const word of list) if (isActionWord(word) && !out.includes(word)) out.push(word);
  return out;
}

/** How many buttons the browser can show: none where notifications have no buttons at all, two where it does not say. */
export function maxActionsFrom(raw: unknown, supported: boolean): number {
  if (!supported) return 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.max(0, Math.floor(raw));
  return 2;
}

/** The buttons to put on a notification: known words, labelled by us, no more than the browser shows. */
export function buildActions(words: unknown, maxActions: number): { action: NotificationActionId; title: string }[] {
  return knownActions(words)
    .slice(0, Math.max(0, maxActions))
    .map((action) => ({ action, title: NOTIFICATION_ACTION_LABELS[action] }));
}

export const tagFor = (id: string | null): string | undefined => (id ? `${TAG_PREFIX}${id}` : undefined);

/* ───────────────────────────── The message and what we keep with a notification ───────────────────────────── */

/** What the server sends (server/src/modules/notifications/service.ts), after checking every field. */
export interface ParsedPush {
  title: string;
  body: string;
  url: string;
  kind: string;
  id: string | null;
  actions: NotificationActionId[];
  clear: string[];
  clearOnly: boolean;
  /** The member it was sent to. Null for a wall display's, which is for the whole household. */
  to: string | null;
  /** The unread count for the badge, when the message has one. */
  unread: number | null;
}

const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

export function parsePush(raw: unknown): ParsedPush {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const clear = Array.isArray(o.clear) ? [...new Set(o.clear.filter(isNoticeId))].slice(0, 100) : [];
  const unread = typeof o.unread === 'number' && Number.isInteger(o.unread) && o.unread >= 0 ? Math.min(o.unread, 99_999) : null;
  return {
    title: text(o.title, 300) || 'Homewick',
    body: text(o.body, 1000),
    url: text(o.url, 2000) || '/',
    kind: text(o.kind, 40) || 'system',
    id: isNoticeId(o.id) ? o.id : null,
    actions: knownActions(o.actions),
    clear,
    clearOnly: o.clearOnly === true,
    to: isNoticeId(o.to) ? o.to : null,
    unread,
  };
}

/** What a notification carries for when it is tapped. `settled` marks the quiet note put in place of one that was dealt with. */
export interface NoticeData {
  url: string;
  id: string | null;
  kind: string;
  actions?: NotificationActionId[];
  settled?: true;
}

/** Reads the data of a notification that may have been made by an older worker (url, id and kind only). */
export function readNoticeData(raw: unknown): NoticeData {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const actions = knownActions(o.actions);
  return {
    url: typeof o.url === 'string' && o.url ? o.url : '/',
    id: isNoticeId(o.id) ? o.id : null,
    kind: typeof o.kind === 'string' && o.kind ? o.kind : 'system',
    ...(actions.length ? { actions } : {}),
    ...(o.settled === true ? { settled: true as const } : {}),
  };
}

/** The options for showNotification, as a plain object. */
export interface NoticeOptions {
  body: string;
  icon: string;
  badge: string;
  tag?: string;
  lang: string;
  data: NoticeData;
  actions?: { action: string; title: string }[];
  silent?: boolean;
}

/** Full-bleed tile: Android crops the large icon to a circle, which the rounded home-screen tile does not survive well. */
const ICON = '/icons/notification-192.png';
const BADGE = '/icons/badge-96.png';

export function buildOptions(p: { body: string; url: string; id: string | null; kind: string; actions?: NotificationActionId[]; tag?: string }, maxActions: number): NoticeOptions {
  const actions = buildActions(p.actions, maxActions);
  const data: NoticeData = { url: p.url, id: p.id, kind: p.kind, ...(p.actions?.length ? { actions: knownActions(p.actions) } : {}) };
  return { body: p.body, icon: ICON, badge: BADGE, tag: p.tag ?? tagFor(p.id), lang: 'en-GB', data, ...(actions.length ? { actions } : {}) };
}

/** The quiet note that takes the place of the last notification when everything on screen was dealt with elsewhere. */
export function buildSettledOptions(push: ParsedPush, tag: string | undefined): NoticeOptions {
  return {
    body: push.body,
    icon: ICON,
    badge: BADGE,
    tag,
    lang: 'en-GB',
    silent: true,
    data: { url: push.url, id: push.id, kind: push.kind, settled: true },
  };
}

/** What a notification looks like to the logic below: enough to find it, and to take it down. */
export interface ShownNotice {
  tag: string;
  data: unknown;
  close(): void;
}

/** The id of one of our notifications: from its data, or failing that from its tag. Null for anything that is not ours. */
export function noticeIdOf(n: { tag: string; data: unknown }): string | null {
  const fromData = readNoticeData(n.data).id;
  if (fromData) return fromData;
  if (n.tag.startsWith(TAG_PREFIX)) {
    const rest = n.tag.slice(TAG_PREFIX.length);
    if (isNoticeId(rest)) return rest;
  }
  return null;
}
export const isSettledNote = (n: { data: unknown }): boolean => readNoticeData(n.data).settled === true;
/** Ours at all: carries one of our ids. (Every notification this origin shows is ours; this keeps odd ones out of what we send.) */
export const isOurs = (n: { tag: string; data: unknown }): boolean => noticeIdOf(n) !== null || isSettledNote(n);

/* ───────────────────────────── Closing our own, quietly ───────────────────────────── */

/**
 * Remembers which notifications we took down ourselves, so the "swept away by hand" report is only sent for the ones a
 * person closed. Entries are forgotten after a minute: the close event, if the browser sends one, comes straight away.
 */
export class OwnClosures {
  private readonly at = new Map<string, number>();
  constructor(private readonly now: () => number = Date.now, private readonly keepMs = 60_000) {}
  mark(id: string | null): void {
    if (!id) return;
    this.prune();
    this.at.set(id, this.now());
  }
  /** True once, when `id` was closed by us. */
  take(id: string | null): boolean {
    if (!id) return false;
    this.prune();
    return this.at.delete(id);
  }
  private prune(): void {
    const cutoff = this.now() - this.keepMs;
    for (const [id, t] of this.at) if (t < cutoff) this.at.delete(id);
  }
}

/** Presses of a button while the same notification's earlier press is still being sent. */
export class ActionGuard {
  private readonly busy = new Set<string>();
  begin(id: string): boolean {
    if (this.busy.has(id)) return false;
    this.busy.add(id);
    return true;
  }
  end(id: string): void {
    this.busy.delete(id);
  }
}

/* ───────────────────────────── A push arrives ───────────────────────────── */

export interface PushPorts {
  /** How many buttons the browser shows (maxActionsFrom). */
  maxActions: number;
  show(title: string, options: NoticeOptions): Promise<void>;
  list(): Promise<ShownNotice[]>;
  /** A Homewick window is open and in view. */
  windowVisible(): Promise<boolean>;
  /** 0 clears the number. */
  setBadge(count: number): Promise<void>;
  /**
   * Whose session this browser has now (a member's id, or `display:<id>`): null for nobody, undefined when Homewick
   * cannot be asked (away from home, say).
   */
  whoIsHere?(): Promise<string | null | undefined>;
  /** Goes up each time everything shown is taken down. */
  sweeps?(): number;
  /** Nobody is signed in here any more: what was kept and shown for them goes. */
  sessionGone?(): Promise<void>;
}

async function attempt(step: () => Promise<unknown> | unknown): Promise<boolean> {
  try {
    await step();
    return true;
  } catch {
    return false;
  }
}

function closeAll(notes: ShownNotice[]): Promise<boolean[]> {
  return Promise.all(notes.map((n) => attempt(() => n.close())));
}

export type PushOutcome = 'shown' | 'cleared' | 'quiet' | 'failed';

/**
 * One push. Who is signed in here is asked first. A normal one then shows its notification before anything else is tried,
 * and nothing after can stop that. A "clear
 * only" one takes notifications down, and puts a quiet note in place of the last one only when nothing else of ours would
 * be left to see (a browser would otherwise show its own message, or give up on this site's subscription).
 */
export async function handlePush(raw: unknown, ports: PushPorts): Promise<PushOutcome> {
  const push = parsePush(raw);
  // A push is shown in full only to whoever it was sent to. With no answer at all it is shown, as a family's phones
  // are often out of reach of a Homewick kept at home.
  const here = await askWhoIsHere(ports);
  if (here === null || (here !== undefined && push.to !== null && push.to !== here)) return handleElsewhere(push, here, ports);
  return push.clearOnly ? handleClearOnly(push, ports) : handleNormal(push, ports);
}

async function askWhoIsHere(ports: PushPorts): Promise<string | null | undefined> {
  if (!ports.whoIsHere) return undefined;
  const ask = () => ports.whoIsHere!().catch(() => undefined);
  const since = ports.sweeps?.();
  const here = await ask();
  // Signed in or out on this device while asking: the answer may be about the person before.
  return ports.sweeps?.() === since ? here : ask();
}

/** Its own tag, so these never pile up, and marked as a quiet note, so an open app takes it down. */
const ELSEWHERE_TAG = 'not-signed-in-here';
export const ELSEWHERE_BODY = 'A notification arrived for someone who isn’t signed in here.';

/** A push for someone else, or for nobody: a browser insists on showing something, so it says no more than that. */
async function handleElsewhere(push: ParsedPush, here: string | null, ports: PushPorts): Promise<PushOutcome> {
  if (here === null) await attempt(() => ports.sessionGone?.());
  const options: NoticeOptions = { body: ELSEWHERE_BODY, icon: ICON, badge: BADGE, tag: ELSEWHERE_TAG, lang: 'en-GB', silent: true, data: { url: '/', id: null, kind: 'system', settled: true } };
  const shown = await attempt(() => ports.show('Homewick', options));
  await closeAll((await listSafely(ports)).filter((n) => n.tag !== ELSEWHERE_TAG && push.clear.includes(noticeIdOf(n) ?? '')));
  if (here === null) await attempt(() => ports.setBadge(0));
  return shown ? 'quiet' : 'failed';
}

async function handleNormal(push: ParsedPush, ports: PushPorts): Promise<PushOutcome> {
  const options = buildOptions(push, ports.maxActions);
  // If the browser refuses the buttons (or anything else in the options), the plain notification still goes out.
  let shown = await attempt(() => ports.show(push.title, options));
  if (!shown) {
    const bare: NoticeOptions = { body: push.body, icon: ICON, badge: BADGE, tag: options.tag, lang: 'en-GB', data: { url: push.url, id: push.id, kind: push.kind } };
    shown = await attempt(() => ports.show(push.title, bare));
  }
  // Everything below is tidying. It never throws, and never undoes what was shown.
  const listed = await listSafely(ports);
  const mine = tagFor(push.id);
  const toClose = listed.filter((n) => {
    if (mine && n.tag === mine) return false;
    if (push.id && noticeIdOf(n) === push.id) return false;
    const id = noticeIdOf(n);
    return isSettledNote(n) || (id !== null && push.clear.includes(id));
  });
  await closeAll(toClose);
  if (push.unread !== null) await attempt(() => ports.setBadge(push.unread!));
  return shown ? 'shown' : 'failed';
}

async function listSafely(ports: PushPorts): Promise<ShownNotice[]> {
  try {
    return (await ports.list()) ?? [];
  } catch {
    return [];
  }
}

async function handleClearOnly(push: ParsedPush, ports: PushPorts): Promise<PushOutcome> {
  let listed: ShownNotice[];
  try {
    listed = (await ports.list()) ?? [];
  } catch {
    // We cannot tell what is on screen. A quiet note is safer than nothing: nothing can cost the subscription.
    const ok = await attempt(() => ports.show(push.title, buildSettledOptions(push, tagFor(push.id))));
    if (push.unread !== null) await attempt(() => ports.setBadge(push.unread!));
    return ok ? 'quiet' : 'failed';
  }
  const named = listed.filter((n) => {
    const id = noticeIdOf(n);
    return id !== null && push.clear.includes(id);
  });
  if (push.unread !== null) await attempt(() => ports.setBadge(push.unread!));
  // The last one stays until we know whether it is to be swapped for a note (a new notification with the same tag replaces it).
  // There may be none left (swept away by hand while offline, say); the browser still expects this push to leave something to see.
  const last = named.at(-1);
  await closeAll(named.slice(0, -1));
  const others = listed.filter((n) => !named.includes(n));
  // If we cannot tell whether a window is in view, assume not: a quiet note costs little, a missing one can cost the subscription.
  let visible = false;
  try {
    visible = await ports.windowVisible();
  } catch {
    /* assume not */
  }
  if (visible || others.length > 0) {
    if (last) await closeAll([last]);
    return 'cleared';
  }
  const ok = await attempt(() => ports.show(push.title, buildSettledOptions(push, last?.tag || tagFor(push.id))));
  if (!ok && last) await closeAll([last]);
  return ok ? 'quiet' : 'failed';
}

/** Every notification on screen: someone signed in, signed out, joined or set up on this device, or changed role. */
export async function closeEverything(ports: Pick<PushPorts, 'list'>): Promise<void> {
  const listed = await (async () => {
    try {
      return (await ports.list()) ?? [];
    } catch {
      return [];
    }
  })();
  await closeAll(listed);
}

/* ───────────────────────────── A notification is tapped, or one of its buttons ───────────────────────────── */

/** Only ever our own pages, whatever the message says. */
export function resolveTarget(rawUrl: string, origin: string): { path: string; href: string } {
  let target = new URL('/', origin);
  try {
    const candidate = new URL(rawUrl, origin);
    if (candidate.origin === origin) target = candidate;
  } catch {
    /* keep the home page */
  }
  return { path: target.pathname + target.search + target.hash, href: target.href };
}

/** The address for a new window: the page as asked for, with the notification's id as one extra parameter. */
export function withNotificationParam(href: string, id: string | null): string {
  if (!isNoticeId(id)) return href;
  const url = new URL(href);
  url.searchParams.set(NOTIFICATION_PARAM, id);
  return url.href;
}

/** The page's side of the same: take the id out of the query string. `search` is the cleaned query to put back. */
export function takeNotificationParam(search: string): { id: string | null; search: string } {
  const params = new URLSearchParams(search);
  const value = params.get(NOTIFICATION_PARAM);
  if (value === null) return { id: null, search };
  params.delete(NOTIFICATION_PARAM);
  const rest = params.toString();
  return { id: isNoticeId(value) ? value : null, search: rest ? `?${rest}` : '' };
}

export const itemPath = (id: unknown): string | null => (isNoticeId(id) ? `${ITEM_PATH}${encodeURIComponent(id)}` : null);

/** What came back from the server for a button: done; the notification is gone or out of date; or anything else. */
export type ActReply = 'done' | 'gone' | 'open';
export function classifyActReply(status: number, code?: string | null, outcome?: string | null): ActReply {
  // "Already" can mean it was deleted or moved rather than done. Then the app opens and says so, instead of looking like a success.
  if (status >= 200 && status < 300) return outcome === 'gone' ? 'open' : 'done';
  if (status === 404 || code === 'out_of_date') return 'gone';
  return 'open';
}

/** No answer is not the same as "it did not happen", so it does not claim that. Pressing again is safe: the server does a thing once. */
export const NOT_SAVED_BODY = 'No answer from Homewick. Check your connection and press again.';
/** How long a press waits for an answer. A phone may stop the worker soon after, and the press would vanish without a word. */
export const ACT_TIMEOUT_MS = 15_000;

export interface ClickInput {
  /** `event.action`: empty for a tap on the notification itself. */
  action: string;
  title: string;
  data: unknown;
}

export interface ClickPorts {
  maxActions: number;
  /** Sends one JSON POST. Rejects when there is no connection; otherwise says how it went. */
  post(path: string, body: unknown): Promise<{ status: number; code?: string | null; outcome?: string | null }>;
  /** Takes this notification down (marking it as ours). */
  close(): void;
  /** Shows a notification again, with the same tag. */
  show(title: string, options: NoticeOptions): Promise<void>;
  /** Tapped as usual: mark it read, then focus a window or open one. A null id marks nothing and adds nothing to the address. */
  open(url: string, id: string | null): Promise<void>;
}

export type ClickOutcome = 'opened' | 'done' | 'kept' | 'gone' | 'ignored';

/** The word to send for this press: one we know, that this notification offered. Anything else is a plain tap. */
export function actionFor(action: string, data: NoticeData): NotificationActionId | null {
  if (!isActionWord(action)) return null;
  if (!data.id || data.settled) return null;
  return data.actions?.includes(action) ? action : null;
}

export async function handleClick(input: ClickInput, ports: ClickPorts, guard: ActionGuard): Promise<ClickOutcome> {
  const data = readNoticeData(input.data);
  const action = actionFor(input.action, data);
  if (!action || !data.id) {
    await attempt(() => ports.close());
    await ports.open(data.url, data.id);
    return 'opened';
  }
  const id = data.id;
  if (!guard.begin(id)) return 'ignored';
  try {
    let reply: ActReply;
    try {
      const res = await ports.post(ACT_PATH, { id, action });
      reply = classifyActReply(res.status, res.code, res.outcome);
    } catch {
      // No connection: it was not saved, so it stays where it is, with its buttons, and says so.
      const options = buildOptions({ body: NOT_SAVED_BODY, url: data.url, id, kind: data.kind, actions: data.actions }, ports.maxActions);
      options.silent = true;
      await attempt(() => ports.show(input.title, options));
      return 'kept';
    }
    await attempt(() => ports.close());
    if (reply === 'done') return 'done';
    if (reply === 'gone') {
      await ports.open(data.url, null);
      return 'gone';
    }
    await ports.open(data.url, id);
    return 'opened';
  } finally {
    guard.end(id);
  }
}

/** The swept-away report: not for what we took down ourselves, nor a quiet note. */
export function closedByHand(data: unknown, own: OwnClosures): string | null {
  const d = readNoticeData(data);
  if (!d.id || d.settled) return null;
  return own.take(d.id) ? null : d.id;
}

/* ───────────────────────────── The page keeps the screen in step ───────────────────────────── */

export interface ScreenPlan<T> {
  /** Ids to ask about: ours, not quiet notes, once each. */
  ids: string[];
  ours: T[];
  /** Quiet notes: taken down whatever the server says. */
  settled: T[];
}

export function planShowing<T extends { tag: string; data: unknown }>(notes: T[]): ScreenPlan<T> {
  const ours = notes.filter((n) => !isSettledNote(n) && noticeIdOf(n) !== null);
  const settled = notes.filter(isSettledNote);
  const ids = [...new Set(ours.map((n) => noticeIdOf(n)!))].slice(0, 100);
  return { ids, ours, settled };
}

/** Which to take down once the server has answered. */
export function chooseToClose<T extends { tag: string; data: unknown }>(plan: ScreenPlan<T>, close: unknown): T[] {
  const named = new Set(Array.isArray(close) ? close.filter(isNoticeId) : []);
  return [...plan.settled, ...plan.ours.filter((n) => named.has(noticeIdOf(n)!))];
}

/* ───────────────────────────── What the app shows about one notification ───────────────────────────── */

type ItemFacts = Pick<AppNotification, 'id' | 'actions' | 'outcome' | 'doneBy'>;

/** "Done by Sam", "No longer needed": how a settled notification reads. Null for one that simply ran out (it is shown as it is). */
export function outcomeText(outcome: NotificationOutcome | undefined, doneByName?: string | null): string | null {
  if (outcome === 'done') return doneByName ? `Done by ${doneByName}` : 'Done';
  if (outcome === 'gone' || outcome === 'replaced') return 'No longer needed';
  return null;
}

export interface ButtonView {
  action: NotificationActionId;
  label: string;
}
const buttons = (words: unknown): ButtonView[] => knownActions(words).map((action) => ({ action, label: NOTIFICATION_ACTION_LABELS[action] }));

/**
 * One row of the bell. A row that stands for several notifications (see group.ts) never offers a button: it would not be
 * clear which one it did. A settled one shows how it ended and has no buttons.
 */
export function rowView(ids: string[], byId: ReadonlyMap<string, ItemFacts>, nameOf: (id: string) => string | undefined): { id: string | null; buttons: ButtonView[]; note: string | null } {
  const item = ids.length === 1 ? byId.get(ids[0]!) : undefined;
  if (!item) return { id: null, buttons: [], note: null };
  if (item.outcome) return { id: item.id, buttons: [], note: outcomeText(item.outcome, item.doneBy ? nameOf(item.doneBy) : null) };
  return { id: item.id, buttons: buttons(item.actions), note: null };
}

/** "Already done by Sam", for something dealt with before the person got to it. */
export function alreadyText(outcome: NotificationOutcome | undefined, doneByName?: string | null): string {
  if (outcome === 'done') return doneByName ? `Already done by ${doneByName}` : 'Already done';
  if (outcome === 'gone' || outcome === 'replaced') return 'No longer needed';
  if (outcome === 'expired') return 'That reminder has passed';
  return 'Already dealt with';
}

export type BarView = { kind: 'buttons'; id: string; title: string; buttons: ButtonView[] } | { kind: 'note'; id: string; title: string; text: string } | null;

/** The bar shown when a notification was tapped: its buttons if it still has them, or how it ended ("Already done by Sam"). */
export function barView(item: (ItemFacts & { title: string }) | null | undefined, nameOf: (id: string) => string | undefined): BarView {
  if (!item) return null;
  if (item.outcome) return { kind: 'note', id: item.id, title: item.title, text: alreadyText(item.outcome, item.doneBy ? nameOf(item.doneBy) : null) };
  const list = buttons(item.actions);
  return list.length ? { kind: 'buttons', id: item.id, title: item.title, buttons: list } : null;
}

/**
 * Where the app has been since a notification was tapped. The address changes at once, but the page on screen follows only
 * when it has loaded, so the first move can be the app still on its way to the notification's page.
 */
export interface Trail {
  /** The page the bar belongs to. */
  at: string;
  /** Still on the way there. */
  arriving: boolean;
  left: boolean;
}
export const startTrail = (onScreen: string, address: string): Trail => ({ at: onScreen, arriving: onScreen !== address, left: false });
export function followTrail(trail: Trail, onScreen: string): Trail {
  if (onScreen === trail.at) return trail;
  return trail.arriving ? { at: onScreen, arriving: false, left: false } : { ...trail, left: true };
}

/** The result of a press, in a line for a toast. */
export function pressText(result: 'done' | 'already', item: ItemFacts, nameOf: (id: string) => string | undefined): string {
  return result === 'done' ? 'Done' : alreadyText(item.outcome, item.doneBy ? nameOf(item.doneBy) : null);
}

/** What to refresh after a button: the notifications, and the area the notification was about. */
const KIND_TOPICS: Partial<Record<AppNotification['kind'], string[]>> = {
  event: ['events'],
  bin: ['bins'],
  chore: ['chores'],
  list: ['lists'],
  renewal: ['renewals'],
  occasion: ['occasions'],
  pet: ['pets'],
  medicine: ['medicines'],
  trip: ['trips'],
  house: ['house'],
  money: ['money'],
  vehicle: ['vehicles'],
  meal: ['meals'],
  smarthome: ['smarthome'],
};
export const topicsAfterPress = (kind: AppNotification['kind'] | string): string[] => ['notifications', ...(KIND_TOPICS[kind as AppNotification['kind']] ?? [])];
