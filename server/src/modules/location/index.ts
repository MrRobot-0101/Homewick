/**
 * Location-aware smart reminders.
 *
 * Strictly opt-in per member (off by default). A grown-up's sharing is only
 * ever switched on by that person. A child's is switched on by an admin (the
 * parents and guardians decide); the child can always turn it off. A grown-up
 * who is made a child keeps their own say. Each person
 * chooses who receives it (everyone / the grown-ups / chosen people / nobody)
 * and can pause it. Only the last known position is
 * stored, for at most the household's retention time (24 hours unless an
 * admin changes it); opting out or pausing deletes it at once. Location never
 * goes into the activity log or search, and the wall display shows at most
 * "At home" / "Out" for people who chose that. See `engine.ts` for the rules and
 * `geo.ts` / `leave.ts` for the pure maths.
 */
import { z } from 'zod';
import type { ChildLocationSharing, LocationAdminSettings, LocationPrefs, MemberLocation, Place, PlaceReminder, TravelEstimate } from '@homewick/shared';
import type { AuthContext, HomewickModule } from '../../core/types.js';
import { forbidden, httpError, parse } from '../../core/util.js';
import { DEFAULT_PREFS, MAX_PAUSE_MINUTES, MAX_RETENTION_HOURS, MIN_RETENTION_HOURS, createLocationEngine, migrations } from './engine.js';

// Strict: there is no field that names another member, so nobody can change someone else's sharing here.
// The one exception is its own route below: an admin turning a child's sharing on or off.
const prefsPatch = z
  .object({
    sharing: z.boolean().optional(),
    visibleToFamily: z.boolean().optional(),
    travelMode: z.enum(['drive', 'walk', 'cycle', 'transit']).optional(),
    shareWith: z.enum(['everyone', 'adults', 'chosen', 'nobody']).optional(),
    shareWithMemberIds: z.array(z.string().min(1).max(64)).max(50).optional(),
    chosen: z.object({ id: z.string().min(1).max(64), on: z.boolean() }).strict().optional(),
    forMember: z.string().min(1).max(64).optional(),
    showOnDisplay: z.boolean().optional(),
    pauseMinutes: z.number().int().min(0).max(MAX_PAUSE_MINUTES).nullable().optional(),
  })
  .strict();

const settingsPatch = z.object({ retentionHours: z.number().int().min(MIN_RETENTION_HOURS).max(MAX_RETENTION_HOURS).optional() }).strict();

const locationUpdate = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracyM: z.number().min(0).optional(),
  recordedAt: z.string().datetime({ offset: true }).optional(),
  forMember: z.string().min(1).max(64).optional(),
});

const placeInput = z.object({
  name: z.string().trim().min(1).max(60),
  kind: z.enum(['home', 'school', 'work', 'shop', 'other']).optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  address: z.string().trim().max(200).optional(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusM: z.number().min(50).max(2000).optional(),
});

const reminderInput = z.object({
  memberId: z.string().min(1).nullable().optional(),
  placeId: z.string().min(1),
  trigger: z.enum(['arrive', 'leave']),
  text: z.string().trim().min(1).max(200),
  listId: z.string().min(1).nullable().optional(),
  repeat: z.boolean().optional(),
  active: z.boolean().optional(),
});

const travelQuery = z.object({
  eventId: z.string().min(1),
  occurrenceStart: z.string().min(1).optional(),
});

/** The app says who it was acting for, and is turned down if someone else has signed in since. */
function sameMember(memberId: string, forMember: string | undefined): void {
  if (forMember !== undefined && forMember !== memberId) throw httpError(409, 'someone_else', 'Someone else is signed in now');
}

const mod: HomewickModule = {
  name: 'location',
  migrations,
  register(app) {
    const engine = createLocationEngine(app);

    /* ── Prefs: the opt-in ── */

    app.get('/api/location/prefs', async (req): Promise<LocationPrefs> => {
      const memberId = req.auth!.memberId;
      return memberId ? engine.getPrefs(memberId) : { ...DEFAULT_PREFS };
    });

    // Always the caller's own prefs: the member id comes from the session, never from the request.
    app.put('/api/location/prefs', async (req): Promise<LocationPrefs> => {
      const memberId = req.auth!.memberId;
      if (!memberId) throw forbidden();
      const { forMember, ...patch } = parse(prefsPatch, req.body ?? {});
      sameMember(memberId, forMember);
      return engine.setPrefs(memberId, patch, req);
    });

    /* ── Children: the parents and guardians decide ── */

    app.get('/api/location/children', { config: { admin: true } }, async (): Promise<ChildLocationSharing[]> => engine.childSharing());

    app.put<{ Params: { id: string } }>('/api/location/children/:id', { config: { admin: true } }, async (req): Promise<ChildLocationSharing[]> =>
      engine.setChildSharing(req.params.id, parse(z.object({ sharing: z.boolean() }).strict(), req.body ?? {}).sharing, req),
    );

    /* ── Household settings: how long a position may be kept ── */

    app.get('/api/location/settings', async (req): Promise<LocationAdminSettings> => {
      if (!req.auth!.memberId) throw forbidden();
      return engine.getSettings();
    });

    app.put('/api/location/settings', { config: { admin: true } }, async (req): Promise<LocationAdminSettings> =>
      engine.setSettings(parse(settingsPatch, req.body ?? {}), req),
    );

    /* ── Positions ── */

    app.post('/api/location', async (req): Promise<{ location: MemberLocation | null }> => {
      const memberId = req.auth!.memberId;
      if (!memberId) throw forbidden();
      const { forMember, ...fix } = parse(locationUpdate, req.body);
      sameMember(memberId, forMember);
      return engine.recordFix(memberId, fix);
    });

    app.get('/api/location/family', async (req): Promise<MemberLocation[]> => engine.family(req.auth!));

    app.get('/api/location/travel', async (req): Promise<TravelEstimate> => {
      const query = parse(travelQuery, req.query);
      return engine.travelForEvent(req.auth!.memberId, query.eventId, query.occurrenceStart);
    });

    /* ── Saved places ── */

    // Wall displays only ever need labels, so they get no coordinates of saved places either.
    app.get('/api/places', async (req): Promise<Place[]> => (req.auth!.memberId ? engine.listPlaces() : []));

    app.post('/api/places', { config: { adult: true } }, async (req): Promise<Place> => engine.createPlace(parse(placeInput, req.body)));

    app.patch<{ Params: { id: string } }>('/api/places/:id', { config: { adult: true } }, async (req): Promise<Place> =>
      engine.updatePlace(req.params.id, parse(placeInput.partial(), req.body ?? {})),
    );

    app.delete<{ Params: { id: string } }>('/api/places/:id', { config: { adult: true } }, async (req) => {
      engine.deletePlace(req.params.id);
      return { ok: true };
    });

    /* ── Place reminders ── */

    app.get('/api/place-reminders', async (req): Promise<PlaceReminder[]> => engine.listReminders(req.auth!));

    app.post('/api/place-reminders', async (req): Promise<PlaceReminder> => engine.createReminder(req.auth!, parse(reminderInput, req.body)));

    app.patch<{ Params: { id: string } }>('/api/place-reminders/:id', async (req): Promise<PlaceReminder> =>
      engine.updateReminder(req.auth!, req.params.id, parse(reminderInput.partial(), req.body ?? {})),
    );

    app.delete<{ Params: { id: string } }>('/api/place-reminders/:id', async (req) => {
      engine.deleteReminder(req.auth!, req.params.id);
      return { ok: true };
    });

    /* ── Cross-module service + the "time to leave" job ── */

    app.services.location = {
      lastKnown: (memberId) => engine.lastKnown(memberId),
      travelMinutes: (memberId, destination) => engine.travelMinutes(memberId, destination),
      remindersFor: (viewerId) => engine.listReminders({ memberId: viewerId, role: 'admin' } as AuthContext),
    };

    app.scheduler.every('location-leave-now', 60_000, () => engine.runLeaveNow());
    // Positions older than the household allows are deleted, even if nobody looks.
    app.scheduler.every(
      'location-prune',
      10 * 60_000,
      () => {
        engine.prune();
        engine.pruneLookups();
      },
      { runAtStart: true },
    );

    // Someone removed from the family: their own prefs and position go with them (ON DELETE CASCADE);
    // they also come off everyone's "chosen people".
    app.services.members?.onRemoved((memberId) => engine.forgetMember(memberId));
    // Made a child, or a grown-up: sharing starts again from off.
    app.services.members?.onRoleChanged?.((memberId, { from, to }) => engine.roleChanged(memberId, from, to));
  },
};

export default mod;
