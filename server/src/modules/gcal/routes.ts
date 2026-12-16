/** HTTP routes for Google Calendar sync: connect / disconnect, choosing calendars, "Sync now". */
import crypto from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { GoogleCalendarInfo, GoogleCalendarLink, GoogleImportResult, GoogleSendPreview, GoogleSyncStatus, ID } from '@homewick/shared';
import { badRequest, httpError, notFound, originOf, parse, secureCookie } from '../../core/util.js';
import type { Store as CalendarStore } from '../calendar/store.js';
import { CALENDAR_SCOPE, GoogleApiError, consentUrl, emailFromIdToken, exchangeCode, fetchEmail, isTransient, listCalendars, revokeToken, type GoogleCalendarEntry } from './google.js';
import type { GcalState } from './state.js';
import { IMPORT_FUTURE_MAX, IMPORT_PAST_MAX, type Account, type Link } from './store.js';
import { NotConfigured, ReconnectNeeded, clampMonths } from './sync.js';

const STATE_TTL_MS = 10 * 60_000;
/** How long "save my calendars" waits for the first sync of newly ticked calendars before answering anyway. */
const FIRST_SYNC_WAIT_MS = 25_000;
const SETTINGS_PATH = '/settings/calendars';
/** The setup guide, when a connect was started from its "Connect services" step. */
const SETUP_PATH = '/settings/setup';
/** Held by the browser that pressed Connect, so only that browser can finish the connection. */
const CONNECT_COOKIE = 'homewick_gcal_connect';
const stateDigest = (value: string): string => crypto.createHash('sha256').update(value).digest('hex');

const linkInput = z.object({
  googleCalendarId: z.string().min(1).max(500),
  categoryId: z.string().min(1).max(64).nullable().optional(),
  memberIds: z.array(z.string().min(1).max(64)).max(100).optional(),
  direction: z.enum(['two-way', 'import-only']).optional(),
  pushTarget: z.boolean().optional(),
  pushFamilyEvents: z.boolean().optional(),
});
const linksInput = z.object({ links: z.array(linkInput).max(50), confirmSend: z.boolean().optional() });
const connectInput = z.object({ returnTo: z.enum(['web', 'app']).optional(), page: z.enum(['calendars', 'setup']).optional() });
const optionsInput = z
  .object({
    sendToGoogle: z.boolean().optional(),
    confirmSendToGoogle: z.boolean().optional(),
    importPastMonths: z.number().int().min(0).max(IMPORT_PAST_MAX).optional(),
    importFutureMonths: z.number().int().min(1).max(IMPORT_FUTURE_MAX).optional(),
  })
  .strict();
const importInput = z
  .object({
    pastMonths: z.number().int().min(0).max(IMPORT_PAST_MAX).optional(),
    futureMonths: z.number().int().min(1).max(IMPORT_FUTURE_MAX).optional(),
  })
  .strict();
const previewQuery = z.object({ calendar: z.string().min(1).max(500).optional(), family: z.enum(['0', '1']).optional() }).strict();
const dismissInput = z.object({ ids: z.array(z.string().min(1).max(64)).max(100).optional() }).strict();

const canWrite = (accessRole: string | undefined): boolean => accessRole === 'owner' || accessRole === 'writer';

const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/**
 * The page the phone's browser lands on when "Connect" was started inside the
 * Android app: the app's own sign-in lives in the app, not in this browser, so
 * it hands straight back with a `homewick://open` link the app understands.
 */
function handBackPage(path: string, ok: boolean): string {
  const link = `homewick://open?path=${encodeURIComponent(path)}`;
  const heading = ok ? 'Google Calendar is connected' : "That didn't work";
  const line = ok ? 'You can go back to Homewick now to choose which calendars to keep in step.' : 'Nothing was connected. Go back to Homewick to try again.';
  return `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="0;url=${escapeHtml(link)}">
<title>Homewick</title>
<style>
  body { font: 1rem/1.5 system-ui, sans-serif; margin: 0; min-height: 100vh; display: grid; place-items: center; }
  main { max-width: 22rem; padding: 2rem 1.5rem; text-align: center; }
  h1 { font-size: 1.375rem; margin: 0 0 0.5rem; }
  a { display: inline-block; margin-top: 1rem; padding: 0.75rem 1.5rem; border: 1px solid; border-radius: 999px; font-weight: 600; text-decoration: none; color: inherit; }
</style>
</head>
<body>
<main>
  <h1>${escapeHtml(heading)}</h1>
  <p>${escapeHtml(line)}</p>
  <a href="${escapeHtml(link)}">Back to Homewick</a>
</main>
</body>
</html>`;
}

export function registerRoutes(app: FastifyInstance, state: GcalState, cal: CalendarStore): void {
  const { store: gs, engine } = state;

  const isConfigured = (): boolean => {
    const { googleClientId, googleClientSecret } = app.settings.get().integrations;
    return Boolean((googleClientId ?? '').trim() && (googleClientSecret ?? '').trim());
  };
  function credentials(): { clientId: string; clientSecret: string } {
    if (!isConfigured()) {
      throw httpError(409, 'not_configured', "Google Calendar hasn't been set up on this Homewick yet. An admin can add the Google details in Settings → Integrations.");
    }
    const { googleClientId, googleClientSecret } = app.settings.get().integrations;
    return { clientId: googleClientId.trim(), clientSecret: googleClientSecret.trim() };
  }

  const redirectUriFor = (req: FastifyRequest): string => `${originOf(req)}/api/gcal/callback`;

  const liveMembers = (ids: ID[]): ID[] => {
    const known = new Set(app.listMembers().map((m) => m.id));
    return ids.filter((id) => known.has(id));
  };

  const publicLink = (l: Link): GoogleCalendarLink => ({
    id: l.id,
    googleCalendarId: l.googleCalendarId,
    name: l.name,
    categoryId: l.categoryId,
    memberIds: liveMembers(l.memberIds),
    direction: l.direction,
    pushTarget: l.pushTarget,
    pushFamilyEvents: l.pushFamily,
    writable: canWrite(l.accessRole),
    lastSyncedAt: l.lastSyncedAt,
    lastError: l.lastError,
    eventCount: gs.linkEventCount(l.id),
  });

  function statusFor(req: FastifyRequest): GoogleSyncStatus {
    const memberId = req.auth?.memberId ?? null;
    const role = req.auth?.role;
    const account = memberId ? gs.accountOf(memberId) : null;
    const links = account ? gs.linksOf(account.id) : [];
    let lastSyncedAt: string | null = null;
    for (const l of links) if (l.lastSyncedAt && (!lastSyncedAt || l.lastSyncedAt > lastSyncedAt)) lastSyncedAt = l.lastSyncedAt;
    return {
      configured: isConfigured(),
      canConnect: role === 'admin' || role === 'adult',
      connected: Boolean(account),
      email: account?.email || null,
      needsReconnect: account?.needsReconnect ?? false,
      redirectUri: redirectUriFor(req),
      links: links.map(publicLink),
      pendingChanges: account ? gs.pendingCountOf(account.id) : 0,
      sendToGoogle: account?.sendToGoogle ?? false,
      importRange: { pastMonths: account?.importPastMonths ?? 3, futureMonths: account?.importFutureMonths ?? 12 },
      conflicts: account ? gs.conflictsOf(account.id).map(({ id, eventId, title, kept, kind, at }) => ({ id, eventId, title, kept, kind, at })) : [],
      lastSyncedAt,
    };
  }

  /** A line for the household activity log. Connections are a grown-up's own settings: adults only. */
  function logActivity(req: FastifyRequest, action: string, summary: string, changes?: { field: string; from: string | null; to: string | null }[]): void {
    try {
      app.services.activity?.record({
        module: 'gcal',
        action,
        recordType: 'gcal.connection',
        recordId: req.auth?.memberId ?? null,
        summary,
        changes,
        url: SETTINGS_PATH,
        actor: req,
        adultOnly: true,
      });
    } catch {
      /* the log must never break the request */
    }
  }

  const nameOf = (memberId: ID | null | undefined): string => app.listMembers().find((m) => m.id === memberId)?.name ?? 'Someone';

  /** The caller's connected account, or the right refusal. */
  function accountFor(req: FastifyRequest): Account {
    const memberId = req.auth?.memberId;
    const account = memberId ? gs.accountOf(memberId) : null;
    if (!account) throw httpError(409, 'not_connected', 'Connect your Google Calendar first.');
    return account;
  }

  /** Turn a failure talking to Google into an answer a person can act on. */
  function googleFailure(err: unknown): Error {
    if (err instanceof ReconnectNeeded) return httpError(409, 'google_reconnect', 'Google has stopped letting Homewick in. Connect Google Calendar again.');
    if (err instanceof NotConfigured) return httpError(409, 'not_configured', "Google Calendar hasn't been set up on this Homewick yet.");
    if (isTransient(err)) return httpError(502, 'google_unavailable', "Homewick couldn't reach Google just now. Try again in a minute.");
    if (err instanceof GoogleApiError) return httpError(502, 'google_error', `Google answered with an error: ${err.message}`.slice(0, 300));
    return err instanceof Error ? err : new Error('Unexpected failure');
  }

  /* ─────────────────────────────── Status ─────────────────────────────── */

  app.get('/api/gcal/status', async (req): Promise<GoogleSyncStatus> => statusFor(req));

  /* ─────────────────────────────── Connect ────────────────────────────── */

  app.post('/api/gcal/connect', { config: { adult: true } }, async (req, reply): Promise<{ url: string }> => {
    const body = parse(connectInput, req.body ?? {});
    const { clientId } = credentials();
    const memberId = req.auth!.memberId;
    if (!memberId) throw badRequest('Only family members can connect a Google Calendar');
    const now = state.now();
    gs.pruneStates(now);
    const value = crypto.randomBytes(32).toString('base64url');
    const redirectUri = redirectUriFor(req);
    gs.insertState({ state: value, memberId, sessionId: req.auth!.sessionId, redirectUri, returnTo: body.returnTo ?? 'web', ...(body.page === 'setup' ? { page: 'setup' as const } : {}), expiresAt: now + STATE_TTL_MS });
    // In a browser, the connection can only be finished by the browser that started it: a link passed to someone else does nothing.
    // The phone app finishes in the system browser, which has no Homewick sign-in, so there the single-use `state` is what ties it.
    if ((body.returnTo ?? 'web') === 'web') {
      reply.setCookie(CONNECT_COOKIE, stateDigest(value), { path: '/api/gcal', httpOnly: true, sameSite: 'lax', secure: secureCookie(req), maxAge: STATE_TTL_MS / 1000 });
    }
    const existing = gs.accountOf(memberId);
    return { url: consentUrl({ clientId, redirectUri, state: value, loginHint: existing?.email || undefined }) };
  });

  const sessionAlive = app.db.prepare('SELECT 1 AS ok FROM sessions WHERE id = ? AND member_id = ? AND expires_at > ?');

  // Public by necessity: Google sends the browser here, and on Android that is the system browser, which
  // holds no Homewick session. The random, single-use, short-lived `state` is what ties it to whoever pressed Connect.
  app.get<{ Querystring: { state?: string; code?: string; error?: string } }>('/api/gcal/callback', { config: { public: true } }, async (req, reply) => {
    let back = SETTINGS_PATH;
    const finish = (returnTo: 'web' | 'app', result: 'connected' | 'error', reason?: string): FastifyReply => {
      const path = `${back}?google=${result}${reason ? `&reason=${encodeURIComponent(reason)}` : ''}`;
      reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer');
      if (returnTo === 'app') return reply.type('text/html; charset=utf-8').send(handBackPage(path, result === 'connected'));
      return reply.redirect(path);
    };

    const given = typeof req.query.state === 'string' ? req.query.state : '';
    const attempt = given ? gs.takeState(given) : null; // single use: gone from here on, whatever happens next
    if (!attempt || attempt.expiresAt < state.now()) return finish('web', 'error', 'expired');
    const { returnTo, memberId } = attempt;
    if (attempt.page === 'setup') back = SETUP_PATH;
    if (returnTo === 'web') {
      const held = typeof req.cookies?.[CONNECT_COOKIE] === 'string' ? req.cookies[CONNECT_COOKIE]! : '';
      reply.clearCookie(CONNECT_COOKIE, { path: '/api/gcal' });
      if (held !== stateDigest(given)) return finish('web', 'error', 'expired');
    }

    const member = app.listMembers().find((m) => m.id === memberId);
    const stillSignedIn = Boolean(sessionAlive.get(attempt.sessionId, memberId, new Date(state.now()).toISOString()));
    if (!member || member.role === 'child' || !stillSignedIn) return finish(returnTo, 'error', 'expired');

    if (req.query.error) return finish(returnTo, 'error', req.query.error === 'access_denied' ? 'denied' : 'google');
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code) return finish(returnTo, 'error', 'google');
    if (!isConfigured()) return finish(returnTo, 'error', 'not_configured');

    let tokens;
    try {
      tokens = await exchangeCode(state.fetch, credentials(), code, attempt.redirectUri);
    } catch (err) {
      return finish(returnTo, 'error', isTransient(err) ? 'unreachable' : 'exchange');
    }
    // Google lets people untick individual permissions on the consent screen.
    if (tokens.scope && !tokens.scope.split(/\s+/).includes(CALENDAR_SCOPE)) {
      void revokeToken(state.fetch, tokens.refreshToken ?? tokens.accessToken);
      return finish(returnTo, 'error', 'permission');
    }

    const email = emailFromIdToken(tokens.idToken) || (await fetchEmail(state.fetch, tokens.accessToken));
    const existing = gs.accountOf(memberId);
    const sameGoogleAccount = Boolean(existing && (!existing.email || !email || existing.email.toLowerCase() === email.toLowerCase()));
    const refreshToken = tokens.refreshToken ?? (existing && sameGoogleAccount && !existing.needsReconnect ? existing.refreshToken : null);
    if (!refreshToken) return finish(returnTo, 'error', 'no_refresh');

    let eventsChanged = false;
    if (existing && !sameGoogleAccount) {
      // A different Google account: its calendars are not the ones linked before. Events already here stay as Homewick events.
      for (const link of gs.linksOf(existing.id)) {
        engine.unlink(link, false);
        eventsChanged = true;
      }
    }
    const account = gs.saveAccount({ memberId, email, refreshToken, accessToken: tokens.accessToken, accessExpiresAt: state.now() + tokens.expiresIn * 1000 });
    // A different Google account starts with sending to Google off again: it has to be chosen for that account.
    if (existing && !sameGoogleAccount && account.sendToGoogle) gs.setOptions(account.id, { ...account, sendToGoogle: false });
    try {
      app.services.activity?.record({
        module: 'gcal',
        action: existing ? 'updated' : 'created',
        recordType: 'gcal.connection',
        recordId: memberId,
        summary: `${member.name} ${existing ? 'reconnected' : 'connected'} Google Calendar`,
        url: SETTINGS_PATH,
        actor: { memberId },
        adultOnly: true,
      });
    } catch {
      /* never break the callback */
    }
    app.bus.publish('feeds');
    if (eventsChanged) app.bus.publish('events');
    // Pick up where it left off (after a reconnect); a brand-new connection has no calendars chosen yet.
    if (gs.linksOf(account.id).length > 0) void engine.syncAccount(account.id).catch(() => undefined);
    return finish(returnTo, 'connected');
  });

  /* ────────────────────────────── Disconnect ──────────────────────────── */

  // keepEvents=1 (default): events that came from Google stay in Homewick as ordinary events anyone can edit.
  // keepEvents=0: events that came from this account's calendars leave Homewick. Either way Google is not touched:
  // events Homewick sent there stay there, and events made in Homewick always stay in Homewick.
  app.delete<{ Querystring: { keepEvents?: string } }>('/api/gcal/connection', { config: { adult: true } }, async (req): Promise<{ ok: true; removedEvents: number }> => {
    const memberId = req.auth!.memberId;
    const account = memberId ? gs.accountOf(memberId) : null;
    if (!account) throw notFound('No Google Calendar is connected');
    const keep = !['0', 'false', 'no'].includes(String(req.query.keepEvents ?? '1').toLowerCase());
    await engine.idle();
    let removedEvents = 0;
    const hadLinks = gs.linksOf(account.id);
    for (const link of hadLinks) removedEvents += engine.unlink(link, !keep);
    gs.deleteAccount(account.id);
    gs.deleteStatesOf(account.memberId);
    app.bus.publish('feeds');
    if (hadLinks.length > 0) app.bus.publish('events');
    logActivity(req, 'deleted', `${nameOf(account.memberId)} disconnected Google Calendar`);
    // Best effort: if Google cannot be reached the tokens are still gone from here.
    await revokeToken(state.fetch, account.refreshToken);
    return { ok: true, removedEvents };
  });

  /* ─────────────────────────── Choosing calendars ─────────────────────── */

  const toInfo = (c: GoogleCalendarEntry): GoogleCalendarInfo => ({
    id: c.id,
    name: (c.summaryOverride || c.summary || c.id).slice(0, 200),
    primary: c.primary === true,
    accessRole: c.accessRole === 'owner' || c.accessRole === 'writer' || c.accessRole === 'freeBusyReader' ? c.accessRole : 'reader',
    writable: canWrite(c.accessRole),
    color: typeof c.backgroundColor === 'string' && /^#[0-9a-f]{6}$/i.test(c.backgroundColor) ? c.backgroundColor : null,
  });

  async function calendarsOf(account: Account): Promise<GoogleCalendarInfo[]> {
    credentials();
    try {
      const entries = await engine.withToken(account.id, (t) => listCalendars(state.fetch, t));
      return entries
        .map(toInfo)
        // "Free/busy only" calendars have no event details to bring in.
        .filter((c) => c.accessRole !== 'freeBusyReader')
        .sort((a, b) => Number(b.primary) - Number(a.primary) || Number(b.writable) - Number(a.writable) || a.name.localeCompare(b.name));
    } catch (err) {
      throw googleFailure(err);
    }
  }

  app.get('/api/gcal/calendars', { config: { adult: true } }, async (req): Promise<GoogleCalendarInfo[]> => calendarsOf(accountFor(req)));

  app.put('/api/gcal/links', { config: { adult: true } }, async (req): Promise<GoogleSyncStatus> => {
    const account = accountFor(req);
    const body = parse(linksInput, req.body);
    const ids = body.links.map((l) => l.googleCalendarId);
    if (new Set(ids).size !== ids.length) throw badRequest('The same calendar is listed twice');
    if (body.links.filter((l) => l.pushTarget).length > 1) throw badRequest('Only one calendar can take new Homewick events');

    const calendars = new Map((await calendarsOf(account)).map((c) => [c.id, c]));
    const members = new Set(app.listMembers().map((m) => m.id));
    const existing = new Map(gs.linksOf(account.id).map((l) => [l.googleCalendarId, l]));

    const wanted = body.links.map((input) => {
      const calendar = calendars.get(input.googleCalendarId);
      if (!calendar) throw badRequest("One of those calendars isn't in your Google account any more");
      const before = existing.get(input.googleCalendarId);
      const direction = input.direction ?? before?.direction ?? (calendar.writable ? 'two-way' : 'import-only');
      if (direction === 'two-way' && !calendar.writable) {
        throw badRequest(`Google only lets you look at "${calendar.name}", so Homewick can show it but not change it — choose "Google to Homewick only"`);
      }
      const pushTarget = input.pushTarget ?? before?.pushTarget ?? false;
      if (pushTarget && direction !== 'two-way') throw badRequest(`"${calendar.name}" would need to sync both ways before new Homewick events can go there`);
      const categoryId = input.categoryId !== undefined ? input.categoryId : (before?.categoryId ?? null);
      if (categoryId !== null && !cal.category(categoryId)) throw badRequest('That category does not exist');
      const memberIds = [...new Set(input.memberIds ?? before?.memberIds ?? [account.memberId])];
      if (memberIds.some((id) => !members.has(id))) throw badRequest('One of the people chosen for a calendar is not in the family');
      return {
        before,
        values: {
          accountId: account.id,
          googleCalendarId: calendar.id,
          name: calendar.name,
          accessRole: calendar.accessRole,
          categoryId,
          memberIds,
          direction,
          pushTarget,
          pushFamily: pushTarget && (input.pushFamilyEvents ?? before?.pushFamily ?? false),
        },
      };
    });
    if (wanted.filter((w) => w.values.pushTarget).length > 1) throw badRequest('Only one calendar can take new Homewick events');

    // While sending is on, more events leaving Homewick (a calendar newly taking new Homewick events, or newly
    // taking whole-family ones) needs the member's say-so, after the preview (GET /api/gcal/send-preview).
    const widened = account.sendToGoogle
      ? wanted.find(({ before, values }) => values.pushTarget && (!before?.pushTarget || (values.pushFamily && !before.pushFamily)))
      : undefined;
    if (widened && body.confirmSend !== true) {
      throw httpError(409, 'confirm_required', `Check which events would go to "${widened.values.name}" first, then confirm.`);
    }
    const widenedPreview = widened ? engine.previewSend(account.id, { googleCalendarId: widened.values.googleCalendarId, pushFamily: widened.values.pushFamily }) : null;

    await engine.idle();
    const added: Link[] = [];
    let eventsChanged = false;
    gs.transaction(() => {
      const keep = new Set(ids);
      for (const link of existing.values()) {
        if (keep.has(link.googleCalendarId)) continue;
        // Unticked: the events it brought in leave Homewick (like removing a subscribed calendar). Google is not touched.
        engine.unlink(link, true);
        eventsChanged = true;
      }
      for (const { before, values } of wanted) {
        if (!before) {
          added.push(gs.insertLink(values));
          continue;
        }
        const after: Link = { ...before, ...values };
        gs.updateLink(after);
        if (before.categoryId !== after.categoryId || before.direction !== after.direction || JSON.stringify(before.memberIds) !== JSON.stringify(after.memberIds)) {
          engine.relink(before, after);
          eventsChanged = true;
        }
      }
    });
    app.bus.publish('feeds');
    if (eventsChanged) app.bus.publish('events');
    if (widened && widenedPreview) {
      logActivity(req, 'updated', `${nameOf(account.memberId)} chose which Homewick events go to Google Calendar "${widened.values.name}"`, [
        { field: 'New Homewick events go to', from: widened.before?.pushTarget ? widened.values.name : null, to: widened.values.name },
        { field: 'Whole-family events too', from: widened.before?.pushTarget && widened.before.pushFamily ? 'Yes' : 'No', to: widened.values.pushFamily ? 'Yes' : 'No' },
        { field: 'Upcoming events matching, when confirmed', from: null, to: String(widenedPreview.total) },
      ]);
    }

    // Bring newly ticked calendars in straight away so the result (or the reason it failed) comes back with the answer.
    if (added.length > 0) {
      const first = (async () => {
        for (const link of added) await engine.pullLink(link.id);
      })();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([first, new Promise<void>((resolve) => (timer = setTimeout(resolve, FIRST_SYNC_WAIT_MS)))]);
      clearTimeout(timer);
    }
    return statusFor(req);
  });

  /* ───────────────────── Import range and sending to Google ──────────────────── */

  /** What would leave Homewick for the member's Google calendar if sending were on (or `calendar` took new events). */
  app.get('/api/gcal/send-preview', { config: { adult: true } }, async (req): Promise<GoogleSendPreview> => {
    const account = accountFor(req);
    const query = parse(previewQuery, req.query ?? {});
    if (query.calendar && !gs.linksOf(account.id).some((l) => l.googleCalendarId === query.calendar)) throw notFound('That calendar is not synced');
    return engine.previewSend(account.id, query.calendar ? { googleCalendarId: query.calendar, pushFamily: query.family === '1' } : null);
  });

  app.put('/api/gcal/options', { config: { adult: true } }, async (req): Promise<GoogleSyncStatus> => {
    const account = accountFor(req);
    const body = parse(optionsInput, req.body ?? {});
    // Switching sending on lets events leave the household: only with the member's say-so, after the preview.
    const switchingOn = body.sendToGoogle === true && !account.sendToGoogle;
    if (switchingOn && body.confirmSendToGoogle !== true) {
      throw httpError(409, 'confirm_required', 'Check which events would go to Google first, then confirm.');
    }
    const preview = switchingOn ? engine.previewSend(account.id) : null;
    const next = {
      sendToGoogle: body.sendToGoogle ?? account.sendToGoogle,
      importPastMonths: clampMonths(body.importPastMonths ?? account.importPastMonths, 3, IMPORT_PAST_MAX, 0),
      importFutureMonths: clampMonths(body.importFutureMonths ?? account.importFutureMonths, 12, IMPORT_FUTURE_MAX, 1),
    };
    await engine.idle();
    gs.setOptions(account.id, next);
    const changes: { field: string; from: string | null; to: string | null }[] = [];
    if (next.sendToGoogle !== account.sendToGoogle) {
      engine.applySendMode(account.id);
      changes.push({ field: 'Send Homewick changes to Google', from: account.sendToGoogle ? 'On' : 'Off', to: next.sendToGoogle ? 'On' : 'Off' });
      if (preview) {
        changes.push({ field: 'New Homewick events go to', from: null, to: preview.target ? `${preview.target.name}${preview.target.wholeFamily ? ', with whole-family events' : ''}` : 'No calendar chosen yet' });
        changes.push({ field: 'Upcoming events matching, when confirmed', from: null, to: String(preview.total) });
      }
    }
    if (next.importPastMonths !== account.importPastMonths || next.importFutureMonths !== account.importFutureMonths) {
      changes.push({
        field: 'Import range',
        from: `${account.importPastMonths} months back, ${account.importFutureMonths} ahead`,
        to: `${next.importPastMonths} months back, ${next.importFutureMonths} ahead`,
      });
    }
    if (changes.length) {
      const who = nameOf(account.memberId);
      const summary =
        next.sendToGoogle !== account.sendToGoogle
          ? `${who} turned ${next.sendToGoogle ? 'on' : 'off'} sending Homewick changes to Google`
          : `${who} changed how much of Google Calendar is imported`;
      logActivity(req, 'updated', summary, changes);
    }
    app.bus.publish('feeds');
    return statusFor(req);
  });

  /** Bring the member's calendars in again over the import window. Matching makes it safe to repeat. */
  app.post('/api/gcal/import', { config: { adult: true } }, async (req): Promise<GoogleImportResult> => {
    const account = accountFor(req);
    const body = parse(importInput, req.body ?? {});
    credentials();
    if (gs.linksOf(account.id).length === 0) throw badRequest('Tick at least one Google calendar first');
    let outcome;
    try {
      outcome = await engine.importAccount(account.id, {
        pastMonths: body.pastMonths ?? account.importPastMonths,
        futureMonths: body.futureMonths ?? account.importFutureMonths,
      });
    } catch (err) {
      throw googleFailure(err);
    }
    if (outcome.added > 0) logActivity(req, 'created', `${nameOf(account.memberId)} imported ${outcome.added} event${outcome.added === 1 ? '' : 's'} from Google Calendar`);
    return { ...outcome, status: statusFor(req) };
  });

  /** Clear clashes from the list once the member has seen them (`ids` omitted = all). */
  app.post('/api/gcal/conflicts/dismiss', { config: { adult: true } }, async (req): Promise<GoogleSyncStatus> => {
    const account = accountFor(req);
    const body = parse(dismissInput, req.body ?? {});
    gs.dismissConflicts(account.id, body.ids);
    app.bus.publish('feeds');
    return statusFor(req);
  });

  /* ─────────────────────────────── Sync now ───────────────────────────── */

  app.post('/api/gcal/sync', { config: { adult: true } }, async (req): Promise<GoogleSyncStatus> => {
    const account = accountFor(req);
    credentials();
    await engine.syncAccount(account.id);
    return statusFor(req);
  });
}
