/**
 * Licensing on the server: the entitlement service (`app.entitlements`), the request gate, wall display
 * limits, the Settings → Licence routes and the trial reminders. See docs/licensing/README.md.
 *
 * Licensing sits beside sign-in and household permissions, never in place of them: the gate runs after the
 * sign-in guard, so a route a child or a wall display may not use is refused for that reason first, and Plus
 * never opens anything a person's role does not allow.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { FeatureId, LicenceImportResult, LicenceSummary } from '@homewick/shared';
import { HttpError, forbidden, parse } from '../util.js';
import { requirementFor } from './rules.js';
import { createEntitlements, plusRequired, LicenceError, TRANSITION_NOTICE_DAYS, type EntitlementService } from './service.js';
import { MAX_TOKEN_LENGTH } from './verify.js';

export { licensingMigrations, plusRequired, type EntitlementService } from './service.js';
export { requirementFor } from './rules.js';

/**
 * Background jobs that belong to a Plus capability (by job name). They are paused, not removed, while the
 * capability is unavailable: their settings and connections are kept. Jobs not listed here are Free (or check
 * inside, where one job does Free and Plus work).
 */
export const JOB_FEATURES: Readonly<Record<string, FeatureId>> = {
  'gcal-sync': 'calendar.googleSync',
  'council-bins': 'bins.councilIntegration',
  'discover-refresh': 'discover.localIntegrations',
  'discover-sources': 'discover.localIntegrations',
  'vehicles-prices': 'vehicles.evCharging',
  'vehicles-evening': 'vehicles.evCharging',
  'vehicles-fuel': 'vehicles.evCharging',
  'vehicles-dvla': 'vehicles.manage',
  'location-leave-now': 'location.reminders',
  // Price feeds: attractions' standard prices and the energy price cap.
  'discover-attraction-prices': 'discover.localIntegrations',
  'renewals-price-cap': 'renewals.advanced',
};

/**
 * Background jobs that keep running on Free, each with why. A job must be in JOB_FEATURES or here: the route
 * audit test fails on a new job in neither, so a premium job cannot quietly run unrestricted.
 */
export const FREE_JOBS: Readonly<Record<string, string>> = {
  'discover-planner': 'Plan my day: proactive suggestions and learning housekeeping',
  'discover-regional': 'Plan my day: regional catalogue refresh, only when Homewick Cloud configures it',
  'agenda-reminders': 'event and to-do reminders (essential)',
  'notifications-reminders': 'reminder delivery (essential)',
  'pets-nudges': 'feeding, walk and medicine reminders (essential)',
  'medicines-reminders': "people's medicine reminders: due, one follow-up, running low (essential)",
  'vehicles-reminders': 'MOT, tax, insurance and service dates already recorded (essential, kept after a downgrade)',
  'renewals-daily': 'renewal reminders; tariff checks are checked inside (renewals.advanced)',
  'meals-nudges': 'meal plan nudges; pantry use-by nudges are checked inside (meals.pantry)',
  'assistant-tick': 'built-in briefings; AI wording is checked inside (ember.aiProviders)',
  'smarthome-tick': 'does nothing without Plus (checked inside: integrations.homeAssistant)',
  'trips-passport-warnings': 'passport expiry warnings for trips already recorded (essential)',
  'money-daily': 'applies recorded price changes and keeps month snapshots (no outside calls)',
  'calendar-feed-sync': 'calendar subscriptions (ICS), part of Free',
  'calendar-repeat-ends': 'works out where stored repeating events end (no outside calls)',
  'home-weather-refresh': 'weather, part of Free',
  'home-bank-holidays': 'bank holidays, part of Free',
  'discover-offers-expiry': 'expires offers typed in by hand (no outside calls)',
  'occasions-tidy': 'housekeeping',
  'location-prune': 'deletes old location history (privacy)',
  'backup-nightly': 'backups (essential)',
  'licence-tick': 'licence and trial state',
  'update-check': 'looks for a new version of Homewick, once an admin has said yes',
  'auth-tidy': 'housekeeping',
  'notifications-prune': 'housekeeping',
  'notifications-sweep': 'takes down reminders that no longer matter (essential)',
  'attachments-orphans': 'housekeeping',
  'photos-orphans': 'housekeeping',
  'platform-tidy': 'housekeeping',
};

/** How each background job is available, for the route audit. */
export function jobAudit(names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    [...new Set(names)].sort().map((n) => [n, JOB_FEATURES[n] ? `Plus: ${JOB_FEATURES[n]}` : FREE_JOBS[n] ? `Free: ${FREE_JOBS[n]}` : 'UNCLASSIFIED']),
  );
}

/** May this background job run now? */
export const jobAllowed = (app: FastifyInstance, jobName: string): boolean => {
  const feature = JOB_FEATURES[jobName];
  return !feature || !app.entitlements || app.entitlements.has(feature);
};

const TRIAL_NOTICE_DAYS = [7, 3, 1];

/** What a paused wall display may still ask for: who it is, its licence state, the live update stream (to wake up when Plus is added) and signing out. */
const PAUSED_DISPLAY_PATHS = new Set(['/api/licence', '/api/auth/status', '/api/stream', '/api/auth/logout']);

export function registerLicensing(app: FastifyInstance): EntitlementService {
  const ent = createEntitlements(app.db, {
    demo: app.config.demo,
    trust: app.config.licenceTrust,
    testKeys: app.config.licenceTestKeys,
    clock: app.config.licenceClock,
    cloud: app.config.cloud && { ...app.config.cloud, setupCodeRequired: app.config.setupToken.length > 0 },
    warn: (message) => app.log.warn(message),
  });
  app.decorate('entitlements', ent);
  if (app.config.cloud) app.log.info(`Homewick Cloud: managed licence for installation ${ent.installationId()} (${ent.cloud()?.status ?? 'missing'}).`);
  const trust = ent.trust();
  if (trust.refused) app.log.warn(`Licensing: ${trust.refused}; trusting production keys only.`);
  else if (trust.trust === 'staging') app.log.warn('Licensing: trusting STAGING keys (development only). Production licences are not accepted.');

  // Every open app and wall display hears about a change at once: navigation, locks and displays update
  // without a restart or a reload.
  ent.onChange(() => {
    app.bus.publish('licence');
    app.bus.publish('settings');
  });

  // Wall displays this household has, plus start.homewick.app pairings approved but not yet collected: each of those
  // becomes a display when its screen arrives, so it holds a place until then (or until it expires or is withdrawn).
  const displayCount = () =>
    (app.db.prepare('SELECT COUNT(*) AS n FROM display_links').get() as { n: number }).n +
    (app.db
      .prepare(`SELECT COUNT(*) AS n FROM devices WHERE requested_via = 'start' AND status = 'approved' AND token_hash IS NULL AND request_hash IS NOT NULL AND display_link_id IS NULL AND expires_at >= ?`)
      .get(new Date().toISOString()) as { n: number }).n;

  /* ── The gate: one hook for every API request, after the sign-in guard. ── */
  app.addHook('onRequest', async (req) => {
    const path = req.url.split('?')[0] ?? '';
    // Photo and file addresses (/media/) as well: a paused display is not sent those either.
    if ((!path.startsWith('/api/') && !path.startsWith('/media/')) || !req.auth) return;

    // Wall displays beyond what this edition includes are paused (kept, with their layouts, until Plus returns).
    if (req.auth.role === 'display' && req.homewickDisplay && !ent.has('displays.multiple')) {
      const primary = ent.primaryDisplayId();
      if (primary && req.homewickDisplay.id !== primary && !PAUSED_DISPLAY_PATHS.has(path)) {
        throw new HttpError(403, 'display_paused', 'This wall display is paused. Homewick Free includes one wall display.', { feature: 'displays.multiple' });
      }
    }
    // Pairing another wall display.
    if (req.method === 'POST' && path === '/api/auth/display-links' && !ent.has('displays.multiple')) {
      const limit = ent.limits().wallDisplays;
      if (limit !== null && displayCount() >= limit) throw plusRequired('displays.multiple', false);
    }

    const need = requirementFor(req.method, path);
    if (need && !ent.has(need.feature)) throw plusRequired(need.feature, ent.isReadOnly(need.feature));
  });

  // Pairing a wall display with a code as a new display (not onto existing display settings) adds one, too.
  // Checked before the handler, so a refused pairing spends neither the code nor a PIN attempt.
  app.addHook('preHandler', async (req) => {
    if (req.method !== 'POST' || (req.url.split('?')[0] ?? '') !== '/api/security/devices/pair' || !req.auth) return;
    const body = req.body as { kind?: unknown; displayLinkId?: unknown } | null;
    if (body?.kind !== 'display' || body.displayLinkId || ent.has('displays.multiple')) return;
    const limit = ent.limits().wallDisplays;
    if (limit !== null && displayCount() >= limit) throw plusRequired('displays.multiple', false);
  });

  // Display layouts that change by time of day or kind of day: saving one needs Plus (existing ones are kept, unused).
  app.addHook('preHandler', async (req) => {
    if (req.method !== 'PATCH' || (req.url.split('?')[0] ?? '') !== '/api/settings') return;
    const display = (req.body as { display?: { schedule?: unknown; dayLayouts?: unknown } } | null)?.display;
    if (display && Array.isArray(display.schedule) && display.schedule.length > 0) ent.require('displays.scheduledLayouts');
    if (display?.dayLayouts && typeof display.dayLayouts === 'object' && Object.values(display.dayLayouts).some(Boolean)) ent.require('displays.scheduledLayouts');
  });

  /** The activity log, for admins only (it never holds the licence text). */
  const log = (req: FastifyRequest, action: string, summary: string) => {
    try {
      app.services.activity?.record({ module: 'licence', action, recordType: 'licence', recordId: null, summary, url: '/settings/licence', adminOnly: true, actor: req });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
  };

  /* ── Routes ── */
  const viewer = (req: FastifyRequest) => ({ role: req.auth?.role ?? 'display', memberId: req.auth?.memberId ?? null, displayId: req.homewickDisplay?.id ?? null });

  app.get('/api/licence', async (req): Promise<LicenceSummary> => ent.summary(viewer(req)));

  /** Homewick Cloud: the licence is the Cloud engine's to manage, never added or removed here. */
  const notManaged = () => {
    if (app.config.cloud) throw new HttpError(409, 'managed_by_cloud', 'This household is on Homewick Cloud. Its licence is managed for you; billing is in your Homewick account.');
  };

  app.post('/api/licence/import', { config: { admin: true } }, async (req): Promise<LicenceImportResult> => {
    notManaged();
    const body = parse(z.object({ licence: z.string().min(1).max(MAX_TOKEN_LENGTH * 2) }).strict(), req.body ?? {});
    try {
      const { message } = ent.importLicence(body.licence, req.auth!.memberId);
      log(req, 'licence-imported', `A ${ent.edition() === 'plus' ? 'Plus' : 'trial'} licence was added`);
      return { summary: ent.summary(viewer(req)), message };
    } catch (err) {
      if (err instanceof LicenceError) throw new HttpError(400, 'licence_invalid', err.message, { problem: err.problem });
      throw err;
    }
  });

  app.get('/api/licence/download', { config: { admin: true } }, async (_req, reply) => {
    const text = ent.licenceText();
    if (!text) throw new HttpError(404, 'not_found', 'There is no licence on this server to download.');
    return reply
      .header('Content-Disposition', 'attachment; filename="homewick.homewick-license"')
      .header('Cache-Control', 'no-store')
      .type('application/octet-stream')
      .send(Buffer.from(text));
  });

  app.delete('/api/licence', { config: { admin: true } }, async (req): Promise<LicenceSummary> => {
    notManaged();
    ent.removeLicences();
    log(req, 'licence-removed', 'The licence was removed from this server');
    return ent.summary(viewer(req));
  });

  app.put('/api/licence/primary-display', { config: { admin: true } }, async (req): Promise<LicenceSummary> => {
    const body = parse(z.object({ id: z.string().min(1).max(64) }).strict(), req.body ?? {});
    ent.setPrimaryDisplay(body.id);
    return ent.summary(viewer(req));
  });

  app.scheduler.every('licence-tick', 60_000, () => licenceTick(app), { runAtStart: true });

  return ent;
}

/** Each minute: a trial or the transition ends on time, and admins hear before it does (once per reminder). */
export async function licenceTick(app: FastifyInstance): Promise<void> {
  const ent = app.entitlements;
  ent.refresh();
  const notify = app.services.notify;
  if (!notify) return;
  const admins = app
    .listMembers()
    .filter((m) => m.role === 'admin')
    .map((m) => m.id);
  if (!admins.length) return;
  const t = ent.trial();
  const jti = ent.state().licence?.claims.jti;
  if (t && jti && TRIAL_NOTICE_DAYS.includes(t.daysLeft)) {
    const day = t.daysLeft === 1 ? 'tomorrow' : `in ${t.daysLeft} days`;
    await notify.send({
      kind: 'system',
      title: `Your Plus trial ends ${day}`,
      body: 'Nothing is deleted when it ends: Plus records stay, to view and export. Buy Plus to keep using everything.',
      url: '/settings/licence',
      memberIds: admins,
      dedupeKey: `licence-trial-${jti}-${t.daysLeft}`,
    });
  }
  // The transition: admins hear as soon as an end date is set (it ships at least 30 days ahead), then 30, 7
  // and 1 day before it ends. A household with a licence (a permanent grant, say) hears nothing.
  const endsAt = ent.state().transition?.endsAt;
  if (ent.edition() === 'transition' && endsAt) {
    const daysLeft = Math.ceil((Date.parse(endsAt) - Date.now()) / 86_400_000);
    const when = new Date(endsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    const body = `Households that used Homewick before licensing keep every feature until ${when}. Ask for your free permanent Plus licence from Settings → Licence so nothing changes. Free features and your records are never affected.`;
    await notify.send({
      kind: 'system',
      title: `Plus features for existing households: free permanent licence available`,
      body,
      url: '/settings/licence',
      memberIds: admins,
      dedupeKey: `licence-transition-set-${endsAt}`,
    });
    if (TRANSITION_NOTICE_DAYS.includes(daysLeft)) {
      await notify.send({
        kind: 'system',
        title: `Existing-household access to Plus ends ${daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`}`,
        body,
        url: '/settings/licence',
        memberIds: admins,
        dedupeKey: `licence-transition-${endsAt}-${daysLeft}`,
      });
    }
  }
  // Homewick Cloud: billing emails come from the licensing service; admins also hear here when a renewal is late.
  const cloud = ent.cloud();
  if (cloud?.status === 'grace' && cloud.licenceId && cloud.graceEndsAt) {
    const until = new Date(cloud.graceEndsAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
    await notify.send({
      kind: 'system',
      title: 'Your Homewick Cloud renewal is late',
      body: `Everything keeps working until ${until}. Check your payment details in your Homewick account so nothing changes.`,
      url: '/settings/licence',
      memberIds: admins,
      dedupeKey: `licence-cloud-grace-${cloud.licenceId}`,
    });
  }
  if (cloud?.status === 'lapsed' && cloud.licenceId) {
    await notify.send({
      kind: 'system',
      title: 'Your Homewick Cloud subscription has ended',
      body: 'Homewick is now on Free. Nothing is deleted: Plus records stay, to view and export. Renew in your Homewick account to bring everything back.',
      url: '/settings/licence',
      memberIds: admins,
      dedupeKey: `licence-cloud-lapsed-${cloud.licenceId}`,
    });
  }
  const lapsed = ent.state().lapsed;
  if (ent.edition() === 'free' && lapsed?.problem === 'expired' && lapsed.licence.claims.edition === 'trial') {
    await notify.send({
      kind: 'system',
      title: 'Your Plus trial has ended',
      body: 'Homewick is now on Free. Your Plus records are kept: you can view and export them, and buying Plus brings everything back.',
      url: '/settings/licence',
      memberIds: admins,
      dedupeKey: `licence-trial-ended-${lapsed.licence.claims.jti}`,
    });
  }
}

/** For module code: throws `plus_required` unless the capability is available (a no-op in a bare test app). */
export function requirePlus(app: FastifyInstance, feature: FeatureId): void {
  if (app.entitlements && !app.entitlements.has(feature)) throw plusRequired(feature, app.entitlements.isReadOnly(feature));
}

/** For module code: is this capability available? (true in a bare test app with no licensing). */
export const entitled = (app: FastifyInstance, feature: FeatureId): boolean => !app.entitlements || app.entitlements.has(feature);

export const notAllowed = forbidden;
