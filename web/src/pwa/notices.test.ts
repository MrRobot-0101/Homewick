import { describe, expect, it, vi } from 'vitest';
import {
  ActionGuard,
  NOT_SAVED_BODY,
  OwnClosures,
  actionFor,
  barView,
  buildActions,
  chooseToClose,
  classifyActReply,
  closeEverything,
  closedByHand,
  followTrail,
  handleClick,
  handlePush,
  itemPath,
  maxActionsFrom,
  noticeIdOf,
  outcomeText,
  parsePush,
  planShowing,
  readNoticeData,
  resolveTarget,
  rowView,
  startTrail,
  takeNotificationParam,
  topicsAfterPress,
  withNotificationParam,
  type ClickPorts,
  type NoticeOptions,
  type PushPorts,
  type ShownNotice,
} from './notices';

/* ───────── fakes ───────── */

interface Fake extends ShownNotice {
  closed: boolean;
}
const note = (id: string, extra: Record<string, unknown> = {}): Fake => {
  const n: Fake = { tag: `homewick-${id}`, data: { url: '/x', id, kind: 'chore', ...extra }, closed: false, close() { n.closed = true; } };
  return n;
};

function pushPorts(over: Partial<PushPorts> = {}, listed: ShownNotice[] = []) {
  const log: string[] = [];
  const shown: { title: string; options: NoticeOptions }[] = [];
  const ports: PushPorts = {
    maxActions: 2,
    show: async (title, options) => {
      log.push('show');
      shown.push({ title, options });
    },
    list: async () => {
      log.push('list');
      return listed;
    },
    windowVisible: async () => false,
    setBadge: vi.fn(async () => undefined),
    ...over,
  };
  return { ports, log, shown };
}

const normal = { title: 'Bins out', body: 'Tonight', url: '/bins', kind: 'bin', id: 'n1' };

/* ───────── buttons ───────── */

describe('buttons', () => {
  it('only offers words this worker knows, labelled by us, up to the most the browser shows', () => {
    expect(buildActions(['done', 'fed', 'used'], 2)).toEqual([
      { action: 'done', title: 'Done' },
      { action: 'fed', title: 'Fed' },
    ]);
    expect(buildActions(['done', 'format-disk', 42, null, 'done'], 5)).toEqual([{ action: 'done', title: 'Done' }]);
    expect(buildActions(['done'], 0)).toEqual([]);
    expect(buildActions('done', 2)).toEqual([]);
    expect(buildActions(['toString', '__proto__', 'constructor'], 2)).toEqual([]);
  });
  it('shows none where notifications cannot have buttons, two where the browser does not say', () => {
    expect(maxActionsFrom(undefined, false)).toBe(0);
    expect(maxActionsFrom(undefined, true)).toBe(2);
    expect(maxActionsFrom(3, true)).toBe(3);
    expect(maxActionsFrom(0, true)).toBe(0);
    expect(maxActionsFrom(Number.NaN, true)).toBe(2);
    expect(maxActionsFrom(-1, true)).toBe(0);
  });
  it('never takes a label from the message', () => {
    const p = parsePush({ ...normal, actions: ['done'], labels: { done: 'Wipe everything' }, actionTitles: ['Wipe everything'] });
    expect(buildActions(p.actions, 2)).toEqual([{ action: 'done', title: 'Done' }]);
  });
});

/* ───────── parsing ───────── */

describe('reading a push', () => {
  it('copes with anything', () => {
    for (const raw of [null, undefined, 7, 'text', [], {}]) {
      const p = parsePush(raw);
      expect(p.title).toBe('Homewick');
      expect(p.url).toBe('/');
      expect(p.id).toBeNull();
      expect(p.clear).toEqual([]);
      expect(p.clearOnly).toBe(false);
    }
  });
  it('keeps only well-formed ids and counts', () => {
    const p = parsePush({ ...normal, id: 'a b', clear: ['ok1', '../x', 5, 'ok1', 'a/b'], unread: -1 });
    expect(p.id).toBeNull();
    expect(p.clear).toEqual(['ok1']);
    expect(p.unread).toBeNull();
    expect(parsePush({ unread: 0 }).unread).toBe(0);
    expect(parsePush({ unread: 2.5 }).unread).toBeNull();
    expect(parsePush({ clearOnly: 'yes' }).clearOnly).toBe(false);
  });
  it('reads the data of a notification made by an older worker', () => {
    expect(readNoticeData({ url: '/chores', id: 'n1', kind: 'chore' })).toEqual({ url: '/chores', id: 'n1', kind: 'chore' });
    expect(readNoticeData(undefined)).toEqual({ url: '/', id: null, kind: 'system' });
  });
});

/* ───────── a normal push ───────── */

describe('a normal push', () => {
  it('shows the notification with buttons, tag and data', async () => {
    const { ports, shown } = pushPorts();
    await handlePush({ ...normal, actions: ['done', 'taken', 'fed'] }, ports);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toBe('Bins out');
    expect(shown[0]!.options.tag).toBe('homewick-n1');
    expect(shown[0]!.options.actions).toEqual([
      { action: 'done', title: 'Done' },
      { action: 'taken', title: 'Taken' },
    ]);
    expect(shown[0]!.options.data).toEqual({ url: '/bins', id: 'n1', kind: 'bin', actions: ['done', 'taken', 'fed'] });
  });
  it('shows no buttons where there are none, and from an older server', async () => {
    const a = pushPorts({ maxActions: 0 });
    await handlePush({ ...normal, actions: ['done'] }, a.ports);
    expect(a.shown[0]!.options.actions).toBeUndefined();
    const b = pushPorts();
    await handlePush(normal, b.ports);
    expect(b.shown[0]!.options.actions).toBeUndefined();
  });
  it('shows a plain one for text that is not JSON-shaped', async () => {
    const { ports, shown } = pushPorts();
    await handlePush({ body: 'hello' }, ports);
    expect(shown[0]!.title).toBe('Homewick');
    expect(shown[0]!.options.body).toBe('hello');
  });
  it('closes what the push names, after showing, but never itself, and clears quiet notes', async () => {
    const old = note('old');
    const same = note('n1');
    const quiet = note('q', { settled: true });
    const keep = note('keep');
    const { ports, log } = pushPorts({}, [old, same, quiet, keep]);
    await handlePush({ ...normal, clear: ['old', 'n1'], unread: 3 }, ports);
    expect(log[0]).toBe('show');
    expect(old.closed).toBe(true);
    expect(same.closed).toBe(false);
    expect(quiet.closed).toBe(true);
    expect(keep.closed).toBe(false);
    expect(ports.setBadge).toHaveBeenCalledWith(3);
  });
  it('clears the badge for an unread count of zero, and leaves it alone without one', async () => {
    const a = pushPorts();
    await handlePush({ ...normal, unread: 0 }, a.ports);
    expect(a.ports.setBadge).toHaveBeenCalledWith(0);
    const b = pushPorts();
    await handlePush(normal, b.ports);
    expect(b.ports.setBadge).not.toHaveBeenCalled();
  });
  it('shows something first even if closing, listing and the badge all throw', async () => {
    const bad: Fake = { ...note('old'), close() { throw new Error('no'); } };
    for (const list of [async () => { throw new Error('list'); }, async () => [bad]]) {
      const { ports, log, shown } = pushPorts({ list, setBadge: async () => { throw new Error('badge'); } });
      const out = await handlePush({ ...normal, clear: ['old'], unread: 2 }, ports);
      expect(out).toBe('shown');
      expect(log[0]).toBe('show');
      expect(shown).toHaveLength(1);
    }
  });
  it('shows a bare one when the browser refuses the options', async () => {
    const calls: NoticeOptions[] = [];
    const { ports } = pushPorts({
      show: async (_t, o) => {
        calls.push(o);
        if (o.actions) throw new TypeError('bad actions');
      },
    });
    const out = await handlePush({ ...normal, actions: ['done'] }, ports);
    expect(out).toBe('shown');
    expect(calls).toHaveLength(2);
    expect(calls[1]!.actions).toBeUndefined();
    expect(calls[1]!.tag).toBe('homewick-n1');
  });
  it('is not stopped by a failing window check or a message without a title', async () => {
    const { ports, shown } = pushPorts({ windowVisible: async () => { throw new Error('x'); } });
    await handlePush({ body: 'x', clear: ['a'] }, ports);
    expect(shown).toHaveLength(1);
  });
});

/* ───────── clear only ───────── */

describe('a push that only takes notifications down', () => {
  const clearOnly = { title: 'Done by Sam', body: 'Feed Biscuit', url: '/pets', kind: 'pet', id: 'last', clearOnly: true, unread: 1 };
  it('closes what is showing and shows nothing when some other Homewick notification remains', async () => {
    const a = note('a');
    const other = note('other');
    const { ports, shown } = pushPorts({}, [a, other]);
    expect(await handlePush({ ...clearOnly, clear: ['a'] }, ports)).toBe('cleared');
    expect(a.closed).toBe(true);
    expect(other.closed).toBe(false);
    expect(shown).toHaveLength(0);
  });
  it('shows nothing when a Homewick window is in view', async () => {
    const a = note('a');
    const { ports, shown } = pushPorts({ windowVisible: async () => true }, [a]);
    await handlePush({ ...clearOnly, clear: ['a'] }, ports);
    expect(a.closed).toBe(true);
    expect(shown).toHaveLength(0);
  });
  it('shows nothing when none of the ids were on screen', async () => {
    const other = note('other');
    const { ports, shown } = pushPorts({}, [other]);
    expect(await handlePush({ ...clearOnly, clear: ['a'] }, ports)).toBe('cleared');
    expect(shown).toHaveLength(0);
    expect(other.closed).toBe(false);
  });
  it('swaps the last one for a quiet note with the same tag, no buttons, marked as settled', async () => {
    const a = note('a');
    const b = note('b');
    const { ports, shown } = pushPorts({}, [a, b]);
    expect(await handlePush({ ...clearOnly, clear: ['a', 'b'], actions: ['done'] }, ports)).toBe('quiet');
    expect(a.closed).toBe(true);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.title).toBe('Done by Sam');
    expect(shown[0]!.options.body).toBe('Feed Biscuit');
    expect(shown[0]!.options.tag).toBe('homewick-b');
    expect(shown[0]!.options.silent).toBe(true);
    expect(shown[0]!.options.actions).toBeUndefined();
    expect(shown[0]!.options.data.settled).toBe(true);
  });
  it('counts a quiet note already showing as another notification', async () => {
    const a = note('a');
    const quiet = note('q', { settled: true });
    const { ports, shown } = pushPorts({}, [a, quiet]);
    await handlePush({ ...clearOnly, clear: ['a'] }, ports);
    expect(shown).toHaveLength(0);
  });
  it('still shows the quiet note when it cannot tell what is on screen', async () => {
    const { ports, shown } = pushPorts({ list: async () => { throw new Error('x'); } });
    expect(await handlePush({ ...clearOnly, clear: ['a'] }, ports)).toBe('quiet');
    expect(shown).toHaveLength(1);
  });
  it('treats an unreadable window check as no window', async () => {
    const a = note('a');
    const { ports, shown } = pushPorts({ windowVisible: async () => { throw new Error('x'); } }, [a]);
    await handlePush({ ...clearOnly, clear: ['a'] }, ports);
    expect(shown).toHaveLength(1);
  });
  it('sets the badge', async () => {
    const { ports } = pushPorts({}, []);
    await handlePush({ ...clearOnly, clear: ['a'] }, ports);
    expect(ports.setBadge).toHaveBeenCalledWith(1);
  });
  it('an older worker would show title and body as an ordinary notification (what the server sends is enough)', () => {
    const p = parsePush({ ...clearOnly, clear: ['a'] });
    expect(p.title).toBe('Done by Sam');
    expect(p.body).toBe('Feed Biscuit');
  });
});

describe('signing in or out', () => {
  it('takes every notification down, even when one will not close', async () => {
    const a = note('a');
    const b: Fake = { ...note('b'), close() { throw new Error('no'); } };
    const c = note('c');
    await closeEverything({ list: async () => [a, b, c] });
    expect([a.closed, c.closed]).toEqual([true, true]);
    await expect(closeEverything({ list: async () => { throw new Error('x'); } })).resolves.toBeUndefined();
  });
});

/* ───────── tapping ───────── */

function clickPorts(over: Partial<ClickPorts> = {}) {
  const calls = { posts: [] as { path: string; body: unknown }[], closed: 0, shown: [] as { title: string; options: NoticeOptions }[], opened: [] as { url: string; id: string | null }[] };
  const ports: ClickPorts = {
    maxActions: 2,
    post: async (path, body) => {
      calls.posts.push({ path, body });
      return { status: 200 };
    },
    close: () => {
      calls.closed++;
    },
    show: async (title, options) => {
      calls.shown.push({ title, options });
    },
    open: async (url, id) => {
      calls.opened.push({ url, id });
    },
    ...over,
  };
  return { ports, calls };
}
const data = { url: '/chores', id: 'n1', kind: 'chore', actions: ['done', 'fed'] };

describe('a button pressed', () => {
  it('sends the id and the word, same-origin JSON path fixed by us, and closes on success', async () => {
    const { ports, calls } = clickPorts();
    expect(await handleClick({ action: 'done', title: 'Bins', data }, ports, new ActionGuard())).toBe('done');
    expect(calls.posts).toEqual([{ path: '/api/notifications/act', body: { id: 'n1', action: 'done' } }]);
    expect(calls.closed).toBe(1);
    expect(calls.opened).toEqual([]);
  });
  it('keeps it, with the same tag, buttons and data and a body asking for another press, when there is no answer', async () => {
    const { ports, calls } = clickPorts({ post: async () => { throw new TypeError('Failed to fetch'); } });
    expect(await handleClick({ action: 'done', title: 'Bins', data }, ports, new ActionGuard())).toBe('kept');
    expect(calls.closed).toBe(0);
    expect(calls.opened).toEqual([]);
    expect(calls.shown).toHaveLength(1);
    const { title, options } = calls.shown[0]!;
    expect(title).toBe('Bins');
    expect(options.tag).toBe('homewick-n1');
    expect(options.body).toBe(NOT_SAVED_BODY);
    expect(options.body).toMatch(/press again/i);
    expect(options.actions?.map((a) => a.action)).toEqual(['done', 'fed']);
    expect(options.data).toEqual(data);
  });
  it('closes and opens the app when it is gone or out of date', async () => {
    for (const reply of [{ status: 404 }, { status: 409, code: 'out_of_date' }]) {
      const { ports, calls } = clickPorts({ post: async () => reply });
      expect(await handleClick({ action: 'done', title: 'x', data }, ports, new ActionGuard())).toBe('gone');
      expect(calls.closed).toBe(1);
      expect(calls.opened).toEqual([{ url: '/chores', id: null }]);
    }
  });
  it('opens the app at that notification for any other failure, and never counts it as done', async () => {
    for (const reply of [{ status: 401 }, { status: 403 }, { status: 409, code: 'no_action' }, { status: 500 }, { status: 302 }]) {
      const { ports, calls } = clickPorts({ post: async () => reply });
      expect(await handleClick({ action: 'done', title: 'x', data }, ports, new ActionGuard())).toBe('opened');
      expect(calls.opened).toEqual([{ url: '/chores', id: 'n1' }]);
    }
  });
  it('ignores a second press while one is in flight, then works again', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { ports, calls } = clickPorts({
      post: async (path, body) => {
        calls.posts.push({ path, body });
        await gate;
        return { status: 200 };
      },
    });
    const guard = new ActionGuard();
    const first = handleClick({ action: 'done', title: 'x', data }, ports, guard);
    expect(await handleClick({ action: 'done', title: 'x', data }, ports, guard)).toBe('ignored');
    release();
    expect(await first).toBe('done');
    expect(calls.posts).toHaveLength(1);
    expect(await handleClick({ action: 'done', title: 'x', data }, ports, guard)).toBe('done');
  });
  it('lets the next press through after a failure', async () => {
    const guard = new ActionGuard();
    const bad = clickPorts({ post: async () => { throw new Error('offline'); } });
    await handleClick({ action: 'done', title: 'x', data }, bad.ports, guard);
    const good = clickPorts();
    expect(await handleClick({ action: 'done', title: 'x', data }, good.ports, guard)).toBe('done');
  });
});

describe('a tap', () => {
  it('is a plain tap for no action, an unknown one, one the notification did not offer, or one from an older worker', async () => {
    for (const action of ['', 'delete-everything', 'taken', 'toString']) {
      const { ports, calls } = clickPorts();
      expect(await handleClick({ action, title: 'x', data }, ports, new ActionGuard())).toBe('opened');
      expect(calls.posts).toEqual([]);
      expect(calls.opened).toEqual([{ url: '/chores', id: 'n1' }]);
    }
    // Made by a worker from before buttons: no actions in its data.
    const { ports, calls } = clickPorts();
    await handleClick({ action: 'done', title: 'x', data: { url: '/chores', id: 'n1', kind: 'chore' } }, ports, new ActionGuard());
    expect(calls.posts).toEqual([]);
    expect(calls.opened).toEqual([{ url: '/chores', id: 'n1' }]);
  });
  it('a quiet note never acts', () => {
    expect(actionFor('done', { ...data, settled: true } as never)).toBeNull();
  });
  it('maps replies', () => {
    expect(classifyActReply(200)).toBe('done');
    expect(classifyActReply(204)).toBe('done');
    expect(classifyActReply(404)).toBe('gone');
    expect(classifyActReply(409, 'out_of_date')).toBe('gone');
    expect(classifyActReply(409, 'no_action')).toBe('open');
    expect(classifyActReply(401)).toBe('open');
    expect(classifyActReply(500)).toBe('open');
  });
});

describe('addresses', () => {
  const origin = 'https://home.example';
  it('only opens our own pages', () => {
    expect(resolveTarget('/chores?view=week#a', origin)).toEqual({ path: '/chores?view=week#a', href: 'https://home.example/chores?view=week#a' });
    expect(resolveTarget('https://evil.example/x', origin).path).toBe('/');
    expect(resolveTarget('//evil.example/x', origin).path).toBe('/');
    expect(resolveTarget('javascript:alert(1)', origin).path).toBe('/');
  });
  it('carries the id in the address of a new window, once, only when it is a clean id', () => {
    expect(withNotificationParam('https://home.example/chores', 'n1')).toBe('https://home.example/chores?notification=n1');
    expect(withNotificationParam('https://home.example/chores?view=week', 'n1')).toBe('https://home.example/chores?view=week&notification=n1');
    expect(withNotificationParam('https://home.example/chores?notification=zz', 'n1')).toBe('https://home.example/chores?notification=n1');
    expect(withNotificationParam('https://home.example/chores', null)).toBe('https://home.example/chores');
    expect(withNotificationParam('https://home.example/chores', 'a&b=c')).toBe('https://home.example/chores');
  });
  it('takes the id out of the address again', () => {
    expect(takeNotificationParam('?notification=n1')).toEqual({ id: 'n1', search: '' });
    expect(takeNotificationParam('?view=week&notification=n1&x=2')).toEqual({ id: 'n1', search: '?view=week&x=2' });
    expect(takeNotificationParam('?view=week')).toEqual({ id: null, search: '?view=week' });
    expect(takeNotificationParam('?notification=../x')).toEqual({ id: null, search: '' });
    expect(takeNotificationParam('')).toEqual({ id: null, search: '' });
  });
  it('builds the item address only from a clean id', () => {
    expect(itemPath('abc_123-X')).toBe('/api/notifications/item/abc_123-X');
    expect(itemPath('../act')).toBeNull();
    expect(itemPath('a/b')).toBeNull();
    expect(itemPath('')).toBeNull();
    expect(itemPath(null)).toBeNull();
  });
});

describe('swept away by hand', () => {
  it('is reported, unless we took it down ourselves, and not for a quiet note', () => {
    let now = 1000;
    const own = new OwnClosures(() => now);
    expect(closedByHand({ id: 'n1', url: '/' }, own)).toBe('n1');
    own.mark('n2');
    expect(closedByHand({ id: 'n2', url: '/' }, own)).toBeNull();
    expect(closedByHand({ id: 'n2', url: '/' }, own)).toBe('n2'); // only once
    own.mark('n3');
    now += 61_000;
    expect(closedByHand({ id: 'n3', url: '/' }, own)).toBe('n3'); // forgotten after a minute
    expect(closedByHand({ id: 'q', settled: true }, own)).toBeNull();
    expect(closedByHand(null, own)).toBeNull();
  });
});

/* ───────── the page ───────── */

describe('keeping the screen in step', () => {
  it('asks about ours only, once each, and not about quiet notes', () => {
    const a = note('a');
    const dup = { tag: 'homewick-a', data: undefined };
    const q = note('q', { settled: true });
    const foreign = { tag: 'other', data: { x: 1 } };
    const plan = planShowing([a, dup, q, foreign]);
    expect(plan.ids).toEqual(['a']);
    expect(plan.settled).toEqual([q]);
  });
  it('makes no request when nothing of ours is showing', () => {
    expect(planShowing([{ tag: 'x', data: null }]).ids).toEqual([]);
    expect(planShowing([]).ids).toEqual([]);
  });
  it('takes down what the server names, and every quiet note', () => {
    const a = note('a');
    const b = note('b');
    const q = note('q', { settled: true });
    const plan = planShowing([a, b, q]);
    expect(chooseToClose(plan, ['b'])).toEqual([q, b]);
    expect(chooseToClose(plan, [])).toEqual([q]);
    expect(chooseToClose(plan, 'nope')).toEqual([q]);
    expect(chooseToClose(plan, ['zzz'])).toEqual([q]);
  });
  it('finds an id from the tag of a notification made before data held one', () => {
    expect(noticeIdOf({ tag: 'homewick-old1', data: undefined })).toBe('old1');
    expect(noticeIdOf({ tag: 'something', data: undefined })).toBeNull();
  });
});

describe('what the app says', () => {
  const names = (id: string) => ({ sam: 'Sam' } as Record<string, string>)[id];
  it('words how a notification ended', () => {
    expect(outcomeText('done', 'Sam')).toBe('Done by Sam');
    expect(outcomeText('done', null)).toBe('Done');
    expect(outcomeText('gone')).toBe('No longer needed');
    expect(outcomeText('replaced')).toBe('No longer needed');
    expect(outcomeText('expired')).toBeNull();
    expect(outcomeText(undefined)).toBeNull();
  });
  const item = { id: 'n1', title: 'Feed Biscuit', actions: ['fed', 'bogus'] as never };
  it('the bar offers the buttons it still has, and says so when it was done already', () => {
    expect(barView(item, names)).toEqual({ kind: 'buttons', id: 'n1', title: 'Feed Biscuit', buttons: [{ action: 'fed', label: 'Fed' }] });
    expect(barView({ ...item, outcome: 'done', doneBy: 'sam' }, names)).toEqual({ kind: 'note', id: 'n1', title: 'Feed Biscuit', text: 'Already done by Sam' });
    expect(barView({ ...item, outcome: 'done', doneBy: 'gone-member' }, names)).toMatchObject({ text: 'Already done' });
    expect(barView({ ...item, outcome: 'gone' }, names)).toMatchObject({ text: 'No longer needed' });
    expect(barView({ ...item, outcome: 'expired' }, names)).toMatchObject({ kind: 'note' });
    expect(barView({ id: 'n1', title: 'x' }, names)).toBeNull();
    expect(barView(undefined, names)).toBeNull();
  });
  it('the bell shows buttons on a waiting row, the outcome on a settled one, and nothing on a grouped row', () => {
    const byId = new Map([
      ['n1', { id: 'n1', actions: ['done' as const] }],
      ['n2', { id: 'n2', actions: ['done' as const], outcome: 'done' as const, doneBy: 'sam' }],
      ['n3', { id: 'n3', outcome: 'expired' as const }],
      ['n4', { id: 'n4', actions: ['done' as const] }],
    ]);
    expect(rowView(['n1'], byId, names)).toEqual({ id: 'n1', buttons: [{ action: 'done', label: 'Done' }], note: null });
    expect(rowView(['n2'], byId, names)).toEqual({ id: 'n2', buttons: [], note: 'Done by Sam' });
    expect(rowView(['n3'], byId, names)).toEqual({ id: 'n3', buttons: [], note: null });
    expect(rowView(['n1', 'n4'], byId, names)).toEqual({ id: null, buttons: [], note: null });
    expect(rowView(['zzz'], byId, names)).toEqual({ id: null, buttons: [], note: null });
  });
  it('refreshes the notifications and the area after a press', () => {
    expect(topicsAfterPress('pet')).toEqual(['notifications', 'pets']);
    expect(topicsAfterPress('digest')).toEqual(['notifications']);
    expect(topicsAfterPress('mystery')).toEqual(['notifications']);
  });
});

describe('where the app has been since the tap', () => {
  it('arriving at the notification’s page is not leaving it', () => {
    let trail = startTrail('/calendar', '/chores');
    trail = followTrail(trail, '/calendar');
    expect(trail.left).toBe(false);
    trail = followTrail(trail, '/chores');
    expect(trail).toMatchObject({ at: '/chores', left: false });
    expect(followTrail(trail, '/lists').left).toBe(true);
  });
  it('already there: the first move is leaving', () => {
    expect(followTrail(startTrail('/chores', '/chores'), '/lists').left).toBe(true);
    expect(followTrail(startTrail('/chores', '/chores'), '/chores').left).toBe(false);
  });
});

describe('answers that are not quite a success', () => {
  it('deleted or moved opens the app, which says so; done by someone else just goes', () => {
    expect(classifyActReply(200, null, 'gone')).toBe('open');
    expect(classifyActReply(200, null, 'done')).toBe('done');
    expect(classifyActReply(200)).toBe('done');
  });
});

describe('a clearing push for something no longer on screen', () => {
  const run = async (visible: boolean) => {
    const show = vi.fn(async () => undefined);
    const outcome = await handlePush({ title: 'Done by Kit', body: 'Bins', id: 'a', clear: ['a'], clearOnly: true }, { maxActions: 2, show, list: async () => [], windowVisible: async () => visible, setBadge: async () => undefined });
    return { outcome, shown: show.mock.calls.length };
  };
  it('leaves a quiet note, because the browser expects something', async () => expect(await run(false)).toEqual({ outcome: 'quiet', shown: 1 }));
  it('leaves nothing when Homewick is in view', async () => expect(await run(true)).toEqual({ outcome: 'cleared', shown: 0 }));
});
