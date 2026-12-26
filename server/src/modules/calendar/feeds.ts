/** Subscribed calendars (ICS feeds), .ics file import, and the household's own ICS export. */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CalendarExportInfo, CalendarFeed, ID } from '@homewick/shared';
import { whoDid } from '../../core/platform/names.js';
import { badRequest, httpError, newId, notFound, nowIso, originOf, parse } from '../../core/util.js';
import { buildIcs, parseIcs, type IcsEvent } from './ics.js';
import { fetchCalendarText, normaliseFeedUrl } from './net.js';
import { TooMuchRepeating, rehearseRepeat, withRepeatBudget } from './recurrence.js';
import { startFloatOf } from './occurrences.js';
import type { EventRecord, Store } from './store.js';

const HOUR = 3_600_000;
const MAX_IMPORT_BYTES = 10 * 1024 * 1024;
const TOKEN_KEY = 'ical_token';
/** A subscribed calendar with more repeating events than can be worked through is not tried again for this long. */
const RETRY_AFTER_MS = 24 * HOUR;
const waitKey = (id: ID): string => `feed-wait:${id}`;

const feedInput = z.object({
  name: z.string().trim().min(1).max(80),
  url: z.string().trim().min(1).max(2000),
  categoryId: z.string().min(1).nullable().optional(),
  memberIds: z.array(z.string().min(1)).max(100).optional(),
});

/** What makes two versions of a feed event "the same" (so an unchanged feed does not churn). */
const fingerprint = (e: Pick<EventRecord, 'title' | 'description' | 'location' | 'allDay' | 'start' | 'end' | 'rrule' | 'exdates' | 'tz' | 'categoryId' | 'memberIds'>) =>
  JSON.stringify([e.title, e.description, e.location, e.allDay, e.start, e.end, e.rrule, e.exdates, e.tz, e.categoryId, e.memberIds]);

export function registerFeeds(app: FastifyInstance, store: Store): void {
  const tz = (): string => app.settings.get().timezone;

  function checkCategory(id: ID | null): ID | null {
    if (id !== null && !store.category(id)) throw badRequest('That category does not exist');
    return id;
  }
  function checkMembers(ids: ID[]): ID[] {
    const known = new Set(app.listMembers().map((m) => m.id));
    if (ids.some((id) => !known.has(id))) throw badRequest('One of the people on this calendar is not in the family');
    return [...new Set(ids)];
  }

  /** A draft's repeat is kept only if it actually lands on a date; otherwise the event stays a one-off. */
  function usableRule(draft: IcsEvent, household: string): string | null {
    if (!draft.rrule) return null;
    try {
      return rehearseRepeat(draft.rrule, startFloatOf(draft, household)) ? draft.rrule : null;
    } catch (err) {
      if (err instanceof TooMuchRepeating) throw err;
      return null;
    }
  }

  /**
   * The repeat each draft will be kept with. All the rules are worked through here, before anything is written and
   * within one budget, so a calendar that would take too long is turned away whole (TooMuchRepeating).
   */
  function usableRules(drafts: IcsEvent[], household: string): Map<IcsEvent, string | null> {
    return withRepeatBudget(() => new Map(drafts.map((d) => [d, usableRule(d, household)])));
  }

  /* ──────────────────────────────── Sync ────────────────────────────── */

  /** Replace a feed's events with `drafts`, keeping ids stable for events seen before. Returns whether anything changed. */
  function writeFeedEvents(feed: CalendarFeed, drafts: IcsEvent[]): boolean {
    const household = tz();
    const now = nowIso();
    const rules = usableRules(drafts, household);
    return store.transaction(() => {
      const existing = new Map<string, EventRecord>();
      for (const e of store.feedEvents(feed.id)) existing.set(e.uid ?? e.id, e);
      let changed = false;
      const kept = new Set<string>();
      for (const draft of drafts) {
        const before = existing.get(draft.uid);
        const rrule = rules.get(draft) ?? null;
        const next: EventRecord = {
          id: before?.id ?? newId(),
          title: draft.title,
          description: draft.description,
          location: draft.location,
          categoryId: feed.categoryId,
          memberIds: feed.memberIds,
          allDay: draft.allDay,
          start: draft.start,
          end: draft.end,
          rrule,
          exdates: rrule ? draft.exdates : [],
          // Subscribed calendars never ping the family: their alarms are left behind.
          reminders: [],
          albumId: null,
          place: null,
          guestIds: [],
          booking: null,
          source: 'feed',
          feedId: feed.id,
          createdBy: null,
          createdAt: before?.createdAt ?? now,
          updatedAt: before?.updatedAt ?? now,
          uid: draft.uid,
          tz: rrule ? draft.tz : null,
          seriesId: null,
          seriesStart: null,
        };
        kept.add(next.id);
        if (before && fingerprint(before) === fingerprint(next)) continue;
        next.updatedAt = now;
        store.saveEvent(next, household);
        changed = true;
      }
      for (const e of existing.values()) {
        if (kept.has(e.id)) continue;
        store.deleteEvent(e.id);
        changed = true;
      }
      store.feedSynced(feed.id, drafts.length);
      return changed;
    });
  }

  const inFlight = new Map<ID, Promise<CalendarFeed | null>>();
  /** Is this calendar being left alone for now (see RETRY_AFTER_MS)? A grown-up can still ask for it. */
  const waiting = (id: ID): boolean => Number(store.meta(waitKey(id)) ?? 0) > Date.now();

  /** Fetch and re-import one feed. Failures are recorded on the feed, never thrown. Null if the feed has gone. */
  function syncFeed(id: ID): Promise<CalendarFeed | null> {
    const running = inFlight.get(id);
    if (running) return running;
    const run = (async (): Promise<CalendarFeed | null> => {
      const feed = store.feed(id);
      if (!feed) return null;
      let eventsChanged = false;
      try {
        const body = await fetchCalendarText(feed.url);
        const drafts = parseIcs(body, tz());
        const current = store.feed(id); // it may have been edited or removed while we were fetching
        if (!current) return null;
        if (current.url !== feed.url) return current;
        eventsChanged = writeFeedEvents(current, drafts);
        store.clearMeta(waitKey(id));
      } catch (err) {
        if (err instanceof TooMuchRepeating && store.feed(id)?.url === feed.url) store.setMeta(waitKey(id), String(Date.now() + RETRY_AFTER_MS));
        const message = err instanceof Error && err.message ? err.message : 'The calendar could not be loaded';
        if (store.feed(id)) store.feedFailed(id, message.slice(0, 300));
      }
      app.bus.publish('feeds');
      if (eventsChanged) app.bus.publish('events');
      return store.feed(id);
    })().finally(() => inFlight.delete(id));
    inFlight.set(id, run);
    return run;
  }

  app.scheduler.every(
    'calendar-feed-sync',
    HOUR,
    async () => {
      for (const feed of store.feeds()) if (!waiting(feed.id)) await syncFeed(feed.id);
    },
    { runAtStart: true },
  );

  /* ─────────────────────────────── Routes ───────────────────────────── */

  /**
   * A subscribed calendar's address is often a secret (a private "secret address" or a token in the path), and a
   * failure message can repeat part of it. Only grown-ups are sent either; everyone else sees the name, people and state.
   */
  const feedFor = (req: FastifyRequest, feed: CalendarFeed): Omit<CalendarFeed, 'url'> & { url?: string } => {
    if (req.auth?.role === 'admin' || req.auth?.role === 'adult') return feed;
    const { url: _url, ...rest } = feed;
    return { ...rest, lastError: feed.lastError ? 'This calendar could not be read.' : null };
  };

  app.get('/api/calendar/feeds', async (req) => store.feeds().map((f) => feedFor(req, f)));

  app.post('/api/calendar/feeds', { config: { adult: true } }, async (req): Promise<CalendarFeed> => {
    const body = parse(feedInput, req.body);
    const created = store.insertFeed({
      name: body.name,
      url: normaliseFeedUrl(body.url),
      categoryId: checkCategory(body.categoryId ?? null),
      memberIds: checkMembers(body.memberIds ?? []),
    });
    app.bus.publish('feeds');
    // First import straight away so the result (or the reason it failed) comes back with the feed.
    return (await syncFeed(created.id)) ?? created;
  });

  app.patch<{ Params: { id: string } }>('/api/calendar/feeds/:id', { config: { adult: true } }, async (req): Promise<CalendarFeed> => {
    const current = store.feed(req.params.id);
    if (!current) throw notFound('No such subscribed calendar');
    const body = parse(feedInput.partial(), req.body ?? {});
    const next: CalendarFeed = {
      ...current,
      name: body.name ?? current.name,
      url: body.url !== undefined ? normaliseFeedUrl(body.url) : current.url,
      categoryId: body.categoryId !== undefined ? checkCategory(body.categoryId) : current.categoryId,
      memberIds: body.memberIds !== undefined ? checkMembers(body.memberIds) : current.memberIds,
    };
    const retagged = next.categoryId !== current.categoryId || JSON.stringify(next.memberIds) !== JSON.stringify(current.memberIds);
    store.transaction(() => {
      store.updateFeed(next);
      if (retagged) store.retagFeedEvents(next.id, next.categoryId, next.memberIds);
    });
    app.bus.publish('feeds');
    if (retagged) app.bus.publish('events');
    if (next.url !== current.url) {
      store.clearMeta(waitKey(next.id));
      return (await syncFeed(next.id)) ?? next;
    }
    return store.feed(next.id) ?? next;
  });

  app.delete<{ Params: { id: string } }>('/api/calendar/feeds/:id', { config: { adult: true } }, async (req) => {
    if (!store.deleteFeed(req.params.id)) throw notFound('No such subscribed calendar');
    // Its events go with it (ON DELETE CASCADE).
    store.clearMeta(waitKey(req.params.id));
    app.bus.publish('feeds');
    app.bus.publish('events');
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/calendar/feeds/:id/sync', async (req) => {
    const known = store.feed(req.params.id);
    if (!known) throw notFound('No such subscribed calendar');
    const adult = req.auth!.role === 'admin' || req.auth!.role === 'adult';
    if (!adult && waiting(known.id)) return feedFor(req, known);
    const feed = await syncFeed(req.params.id);
    if (!feed) throw notFound('No such subscribed calendar');
    return feedFor(req, feed);
  });

  /* ─────────────────────────────── Import ───────────────────────────── */

  async function uploadedIcs(req: FastifyRequest): Promise<string> {
    if (!req.isMultipart()) throw badRequest('Upload the calendar as a file (multipart field "file")');
    let named: Buffer | null = null;
    let first: Buffer | null = null;
    for await (const part of req.parts({ limits: { fileSize: MAX_IMPORT_BYTES, files: 3 } })) {
      if (part.type !== 'file') continue;
      // Always drain the stream, even for a part we will not use.
      const buffer = await part.toBuffer();
      if (part.file.truncated) throw httpError(413, 'too_large', 'That calendar file is too large to import');
      if (part.fieldname === 'file') named ??= buffer;
      first ??= buffer;
    }
    const found = named ?? first;
    if (!found || found.length === 0) throw badRequest('No calendar file was uploaded');
    return new TextDecoder('utf-8').decode(found);
  }

  app.post('/api/calendar/import', async (req): Promise<{ imported: number; added: number; updated: number }> => {
    let source: string;
    try {
      source = await uploadedIcs(req);
    } catch (err) {
      if ((err as { code?: string } | null)?.code === 'FST_REQ_FILE_TOO_LARGE') {
        throw httpError(413, 'too_large', 'That calendar file is too large to import');
      }
      throw err;
    }
    let drafts: IcsEvent[];
    try {
      drafts = parseIcs(source, tz());
    } catch (err) {
      throw badRequest(err instanceof Error ? err.message : 'That calendar file could not be read');
    }

    const household = tz();
    const now = nowIso();
    const actor = req.auth!.memberId;
    const adult = req.auth!.role === 'admin' || req.auth!.role === 'adult';
    let imported = 0;
    let added = 0;
    let rules: Map<IcsEvent, string | null>;
    try {
      rules = usableRules(drafts, household);
    } catch (err) {
      if (err instanceof TooMuchRepeating) throw badRequest(err.message);
      throw err;
    }
    store.transaction(() => {
      for (const draft of drafts) {
        // Homewick's own export lists birthdays; they already exist here as family birthdays.
        if (/^birthday-.+@(homewick|hearth)(#|$)/.test(draft.uid)) continue;
        // Re-importing a file refreshes what an earlier import brought in instead of duplicating it. Only an event that
        // an import made (it keeps the file's own id) is ever refreshed, and a child only refreshes their own: an
        // import never overwrites an event someone added by hand.
        const candidate = store.localByUid(draft.uid);
        const mine = !candidate || adult || candidate.createdBy === actor;
        if (candidate && !mine) continue;
        // An export from Homewick itself names events by their own id (exports from before 0.8.7 end in @hearth): those
        // events are already here, so they are left alone rather than copied or replaced.
        const own = /^(.+)@(?:homewick|hearth)$/.exec(draft.uid);
        if (!candidate && own && store.event(own[1])) continue;
        const before = candidate;
        const rrule = rules.get(draft) ?? null;
        const next: EventRecord = {
          id: before?.id ?? newId(),
          title: draft.title,
          description: draft.description,
          location: draft.location,
          categoryId: before?.categoryId ?? null,
          memberIds: before?.memberIds ?? [],
          seeOnlyIds: before?.seeOnlyIds,
          allDay: draft.allDay,
          start: draft.start,
          end: draft.end,
          rrule,
          exdates: rrule ? draft.exdates : [],
          reminders: draft.reminders,
          albumId: before?.albumId ?? null,
          // Re-importing a file refreshes the event's words and times; where it is and who is coming stay as they were.
          place: before?.place ?? null,
          guestIds: before?.guestIds ?? [],
          booking: before?.booking ?? null,
          source: 'local',
          feedId: null,
          createdBy: before ? before.createdBy : actor,
          createdAt: before?.createdAt ?? now,
          updatedAt: now,
          uid: before?.uid ?? draft.uid,
          tz: rrule ? draft.tz : null,
          seriesId: before?.seriesId ?? null,
          seriesStart: before?.seriesStart ?? null,
        };
        store.saveEvent(next, household);
        imported += 1;
        if (!before) added += 1;
      }
    });
    if (imported > 0) {
      app.bus.publish('events');
      try {
        app.services.activity?.record({ module: 'calendar', action: 'imported', recordType: 'calendar.import', recordId: null, url: '/calendar', summary: `${whoDid(app, req)} imported ${imported === 1 ? '1 event' : `${imported} events`} from a calendar file`, actor: req });
      } catch (err) {
        app.log.warn({ err }, 'could not write to the activity log');
      }
    }
    // `updated` = events this file had already brought in (refreshed, not duplicated).
    return { imported, added, updated: imported - added };
  });

  /* ─────────────────────────────── Export ───────────────────────────── */

  /** 24 random bytes (192 bits), base64url: far beyond guessing, and short enough for a calendar app. */
  const newToken = (): string => crypto.randomBytes(24).toString('base64url');

  /** The feed's token: made the first time anyone asks, '' while an admin has turned the feed off (null = never made). */
  function exportToken(): string {
    let token = store.meta(TOKEN_KEY);
    if (token === null) {
      token = newToken();
      store.setMeta(TOKEN_KEY, token);
    }
    return token;
  }

  function exportInfo(req: FastifyRequest, token: string): CalendarExportInfo {
    if (!token) return { icsUrl: null, webcalUrl: null };
    const icsUrl = `${originOf(req)}/ical/${token}.ics`;
    // webcals:// says the address needs https: a calendar app may take plain webcal:// to mean http.
    return { icsUrl, webcalUrl: icsUrl.replace(/^http(s?):\/\//i, 'webcal$1://') };
  }

  const recordFeed = (req: FastifyRequest, action: string, summary: string) => {
    try {
      app.services.activity?.record({ module: 'auth', url: null, adminOnly: true, action, recordType: 'calendar-feed', recordId: null, summary, actor: { memberId: req.auth?.memberId ?? null, viaDisplay: false } });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
  };

  // The address is a lasting key to the whole calendar that works without signing in, so only admins see it: not
  // children, not other grown-ups, never a wall display (often in a shared room). Every plan: it is not a Plus feature.
  app.get('/api/calendar/export', { config: { admin: true } }, async (req): Promise<CalendarExportInfo> => exportInfo(req, exportToken()));

  // A new address (the old one stops working at once), or turning the feed back on: an admin, with their PIN.
  app.post('/api/calendar/export/rotate', { config: { admin: true } }, async (req): Promise<CalendarExportInfo> => {
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    const parent = app.homewickAuth.confirmParent(req, body.parentPin);
    const token = newToken();
    store.setMeta(TOKEN_KEY, token);
    recordFeed(req, 'calendar-feed-rotated', `${parent.name} made a new calendar feed address; the old one stopped working`);
    // Anyone showing the link should refetch it.
    app.bus.publish('feeds');
    return exportInfo(req, token);
  });

  // Turn the feed off: the address stops working at once and none is handed out until an admin makes a new one.
  app.delete('/api/calendar/export', { config: { admin: true } }, async (req): Promise<CalendarExportInfo> => {
    const body = parse(z.object({ parentPin: z.string().max(12).optional() }), req.body ?? {});
    const parent = app.homewickAuth.confirmParent(req, body.parentPin);
    store.setMeta(TOKEN_KEY, '');
    recordFeed(req, 'calendar-feed-revoked', `${parent.name} turned the calendar feed off; its address stopped working`);
    app.bus.publish('feeds');
    return exportInfo(req, '');
  });

  // The address is replaced when someone stops being an admin (unless the feed is off).
  const replaceAddress = (name: string) => {
    if (!store.meta(TOKEN_KEY)) return;
    store.setMeta(TOKEN_KEY, newToken());
    const summary = `The family calendar address was changed because ${name} is no longer an admin; the old one stopped working`;
    try {
      app.services.activity?.record({ module: 'auth', url: null, adminOnly: true, action: 'calendar-feed-rotated', recordType: 'calendar-feed', recordId: null, summary, actor: { memberId: null, viaDisplay: false } });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
    const admins = app.listMembers().filter((m) => m.role === 'admin').map((m) => m.id);
    void app.services.notify
      ?.send({ kind: 'security', title: 'Family calendar address changed', body: 'Calendar apps using the old address have stopped updating. Add the new one from Settings → Calendars.', url: '/settings/calendars', memberIds: admins })
      .catch((err: unknown) => app.log.warn({ err }, 'could not send the calendar address notification'));
    app.bus.publish('feeds');
  };
  // Their role can only be read before the row goes; the address is replaced once they have gone.
  const leavingAdmins = new Map<ID, string>();
  app.services.members?.beforeRemoved?.((memberId) => {
    const member = app.getMember(memberId);
    if (member.role === 'admin') leavingAdmins.set(memberId, member.name);
  });
  app.services.members?.onRemoved((memberId) => {
    const name = leavingAdmins.get(memberId);
    leavingAdmins.delete(memberId);
    if (name !== undefined) replaceAddress(name);
  });
  app.services.members?.onRoleChanged?.((memberId, { from }) => {
    if (from === 'admin') replaceAddress(app.getMember(memberId).name);
  });

  const sameToken = (given: string, actual: string): boolean => {
    const a = crypto.createHash('sha256').update(given).digest();
    const b = crypto.createHash('sha256').update(actual).digest();
    return crypto.timingSafeEqual(a, b);
  };

  // Public by design: calendar apps (Google Calendar on Android, Apple Calendar…) cannot sign in,
  // so the long random token in the path is the secret.
  app.get<{ Params: { file: string } }>('/ical/:file', { config: { public: true } }, async (req, reply) => {
    const match = /^(.+)\.ics$/i.exec(req.params.file);
    const actual = store.meta(TOKEN_KEY);
    if (!match || !actual || !sameToken(match[1], actual)) throw notFound('Not found');
    const settings = app.settings.get();
    const body = buildIcs({
      name: settings.householdName || 'Homewick',
      timezone: settings.timezone,
      events: store.localEvents(),
      categories: store.categories(),
      members: app.listMembers(),
      birthdayCategoryId: store.birthdayCategoryId(),
    });
    return reply
      .header('content-type', 'text/calendar; charset=utf-8')
      .header('content-disposition', 'inline; filename="homewick.ics"')
      .header('cache-control', 'private, max-age=300')
      .send(body);
  });
}
