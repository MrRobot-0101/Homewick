/**
 * What Homewick remembers about the smart home: the rooms and things it found (the allow-list),
 * the family's choices, appliance cycles in progress, a few hours of power samples for the
 * sparkline — and the access token, which is kept here rather than in the household
 * settings because those are sent in full to admin browsers.
 */
import type Database from 'better-sqlite3';
import type { ID, SmartAlertSettings, SmartApplianceConfig, SmartEnergySetup, SmartHistorySettings, SmartPermissions, SmartThingKind } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, nowIso } from '../../core/util.js';
import { initialCycle, type CycleState } from './appliances.js';
import { ENERGY_ROLES } from './discover.js';

export const smarthomeMigrations: Migration[] = [
  {
    id: 'smarthome-001-init',
    sql: `
      CREATE TABLE smarthome_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE smarthome_rooms (
        id TEXT PRIMARY KEY,
        area_id TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        icon TEXT NOT NULL,
        renamed INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE smarthome_things (
        id TEXT PRIMARY KEY,
        entity_id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        original_name TEXT NOT NULL,
        icon TEXT NOT NULL,
        room_id TEXT REFERENCES smarthome_rooms(id) ON DELETE SET NULL,
        included INTEGER NOT NULL DEFAULT 0,
        renamed INTEGER NOT NULL DEFAULT 0,
        room_chosen INTEGER NOT NULL DEFAULT 0,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        present INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE smarthome_appliances (
        id TEXT PRIMARY KEY,
        config TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE smarthome_samples (
        series TEXT NOT NULL,
        ts INTEGER NOT NULL,
        value REAL NOT NULL,
        PRIMARY KEY (series, ts)
      );
      CREATE TABLE smarthome_presence_hidden (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE
      );
    `,
  },
  {
    // A plug an admin has said has a lamp on it is treated as a light (children may use it).
    id: 'smarthome-002-lamp-plugs',
    sql: `ALTER TABLE smarthome_things ADD COLUMN lamp INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Children and wall displays may only use the things a grown-up has chosen for each of them.
    // subject is "member:<id>" or "display:<display link id>". Starts empty (nothing is assumed).
    id: 'smarthome-003-allow-lists',
    sql: `
      CREATE TABLE smarthome_access (
        subject TEXT NOT NULL,
        thing_id TEXT NOT NULL REFERENCES smarthome_things(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (subject, thing_id)
      );
      CREATE INDEX smarthome_samples_ts ON smarthome_samples (ts);
    `,
  },
  {
    // Whether someone is home is shown only when that person has switched it on themselves
    // (the same promise as Location). Nobody starts switched on — including anyone an earlier
    // version matched by name. (The old "hidden" list is simply no longer read.)
    id: 'smarthome-004-presence-opt-in',
    sql: `
      CREATE TABLE smarthome_presence_shown (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // A row only: matches made before now that nobody has switched on can still be corrected by an admin.
    id: 'smarthome-005-open-matches',
    sql: `
      INSERT OR IGNORE INTO smarthome_kv (key, value, updated_at)
      SELECT 'openMatches', json_group_array(DISTINCT member_id), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      FROM smarthome_things
      WHERE kind = 'person' AND member_id IS NOT NULL AND member_id NOT IN (SELECT member_id FROM smarthome_presence_shown);
    `,
  },
];

/** Who an allow-list belongs to. */
export type AccessSubject = `member:${string}` | `display:${string}`;

export interface Room {
  id: ID;
  areaId: string;
  name: string;
  icon: string;
  renamed: boolean;
  hidden: boolean;
  sort: number;
}

export interface Thing {
  id: ID;
  /** Home Assistant's identifier. Server-side only: never sent to a browser. */
  entityId: string;
  kind: SmartThingKind;
  name: string;
  originalName: string;
  icon: string;
  roomId: ID | null;
  included: boolean;
  renamed: boolean;
  roomChosen: boolean;
  /** For people: the family member this is. */
  memberId: ID | null;
  present: boolean;
  /** Plugs only: an admin has said a lamp is plugged in, so it counts as a light. */
  lamp: boolean;
}

export interface Appliance {
  id: ID;
  config: Omit<SmartApplianceConfig, 'id'>;
  state: CycleState;
}

interface RoomRow {
  id: string;
  area_id: string;
  name: string;
  icon: string;
  renamed: number;
  hidden: number;
  sort: number;
}
interface ThingRow {
  id: string;
  entity_id: string;
  kind: SmartThingKind;
  name: string;
  original_name: string;
  icon: string;
  room_id: string | null;
  included: number;
  renamed: number;
  room_chosen: number;
  member_id: string | null;
  present: number;
  lamp: number;
}

const toRoom = (r: RoomRow): Room => ({ id: r.id, areaId: r.area_id, name: r.name, icon: r.icon, renamed: Boolean(r.renamed), hidden: Boolean(r.hidden), sort: r.sort });
const toThing = (r: ThingRow): Thing => ({
  id: r.id,
  entityId: r.entity_id,
  kind: r.kind,
  name: r.name,
  originalName: r.original_name,
  icon: r.icon,
  roomId: r.room_id,
  included: Boolean(r.included),
  renamed: Boolean(r.renamed),
  roomChosen: Boolean(r.room_chosen),
  memberId: r.member_id,
  present: Boolean(r.present),
  lamp: Boolean(r.lamp),
});

export const DEFAULT_ENERGY = (): SmartEnergySetup => ({
  roles: Object.fromEntries(ENERGY_ROLES.map((r) => [r, null])) as SmartEnergySetup['roles'],
  counting: {},
  batteryPositiveIsDischarging: false,
  gridPositiveIsExport: false,
});
export const DEFAULT_ALERTS = (): SmartAlertSettings => ({ leftOpenMinutes: null, memberIds: [], everyoneLeft: false, bedtimeCheck: false, bedtimeTime: '22:30' });
export const DEFAULT_PERMISSIONS = (): SmartPermissions => ({ children: 'lights', display: 'view' });
export const DEFAULT_HISTORY = (): SmartHistorySettings => ({ hours: 48, longerDays: 30, longer: [] });
/** The family's safe heating ranges, by heating zone. */
export type HeatingLimits = Record<ID, { min: number | null; max: number | null }>;

export type Store = ReturnType<typeof createStore>;

export function createStore(db: Database.Database) {
  const q = {
    kvGet: db.prepare('SELECT value FROM smarthome_kv WHERE key = ?'),
    kvSet: db.prepare(
      `INSERT INTO smarthome_kv (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ),
    kvDel: db.prepare('DELETE FROM smarthome_kv WHERE key = ?'),
    rooms: db.prepare('SELECT * FROM smarthome_rooms ORDER BY sort, name COLLATE NOCASE'),
    insertRoom: db.prepare('INSERT INTO smarthome_rooms (id, area_id, name, icon, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)'),
    things: db.prepare('SELECT * FROM smarthome_things ORDER BY name COLLATE NOCASE'),
    insertThing: db.prepare(
      `INSERT INTO smarthome_things (id, entity_id, kind, name, original_name, icon, room_id, included, member_id, created_at)
       VALUES (@id, @entity_id, @kind, @name, @original_name, @icon, @room_id, @included, @member_id, @created_at)`,
    ),
    appliances: db.prepare('SELECT * FROM smarthome_appliances ORDER BY created_at'),
    insertAppliance: db.prepare('INSERT INTO smarthome_appliances (id, config, state, created_at) VALUES (?, ?, ?, ?)'),
    updateApplianceConfig: db.prepare('UPDATE smarthome_appliances SET config = ? WHERE id = ?'),
    updateApplianceState: db.prepare('UPDATE smarthome_appliances SET state = ? WHERE id = ?'),
    deleteAppliance: db.prepare('DELETE FROM smarthome_appliances WHERE id = ?'),
    sample: db.prepare('INSERT OR REPLACE INTO smarthome_samples (series, ts, value) VALUES (?, ?, ?)'),
    samples: db.prepare('SELECT ts, value FROM smarthome_samples WHERE series = ? AND ts >= ? ORDER BY ts'),
    pruneSeries: db.prepare('DELETE FROM smarthome_samples WHERE series = ? AND ts < ?'),
    seriesList: db.prepare('SELECT DISTINCT series FROM smarthome_samples'),
    access: db.prepare('SELECT subject, thing_id FROM smarthome_access'),
    accessAdd: db.prepare('INSERT OR IGNORE INTO smarthome_access (subject, thing_id, created_at) VALUES (?, ?, ?)'),
    accessClear: db.prepare('DELETE FROM smarthome_access WHERE subject = ?'),
    shown: db.prepare('SELECT member_id FROM smarthome_presence_shown'),
    show: db.prepare('INSERT OR IGNORE INTO smarthome_presence_shown (member_id, created_at) VALUES (?, ?)'),
    unshow: db.prepare('DELETE FROM smarthome_presence_shown WHERE member_id = ?'),
  };

  // Things and rooms are read on every state change, so keep them in memory.
  let roomCache: Room[] | null = null;
  let thingCache: { list: Thing[]; byId: Map<ID, Thing>; byEntity: Map<string, Thing> } | null = null;
  let applianceCache: Appliance[] | null = null;
  let accessCache: Map<AccessSubject, Set<ID>> | null = null;
  const kvCache = new Map<string, unknown>();
  /** The family's member ids when the things were last read (a deleted member clears their match in the database). */
  let memberKey = '';

  function kv<T>(key: string, fallback: () => T): T {
    if (kvCache.has(key)) return kvCache.get(key) as T;
    const row = q.kvGet.get(key) as { value: string } | undefined;
    let value: T;
    try {
      value = row ? (JSON.parse(row.value) as T) : fallback();
    } catch {
      value = fallback();
    }
    kvCache.set(key, value);
    return value;
  }
  function setKv(key: string, value: unknown): void {
    q.kvSet.run(key, JSON.stringify(value), nowIso());
    kvCache.set(key, value);
  }

  function loadThings() {
    if (!thingCache) {
      const list = (q.things.all() as ThingRow[]).map(toThing);
      thingCache = { list, byId: new Map(list.map((t) => [t.id, t])), byEntity: new Map(list.map((t) => [t.entityId, t])) };
    }
    return thingCache;
  }

  return {
    /* ───── key/value ───── */
    kv,
    setKv,
    removeKv(key: string): void {
      q.kvDel.run(key);
      kvCache.delete(key);
    },
    token: (): string => kv<string>('token', () => ''),
    setToken(token: string): void {
      if (token) setKv('token', token);
      else {
        q.kvDel.run('token');
        kvCache.delete('token');
      }
    },
    /**
     * The address the saved token belongs to. Homewick only ever connects here — never to the
     * household settings' address field, which can be changed without re-entering the token.
     */
    address: (): string => kv<string>('address', () => ''),
    setAddress(address: string): void {
      if (address) setKv('address', address);
      else {
        q.kvDel.run('address');
        kvCache.delete('address');
      }
    },
    /** Call with the family's current member ids: re-reads things when someone has been removed or added. */
    membersAre(ids: ID[]): void {
      const key = [...ids].sort().join(',');
      if (key === memberKey) return;
      memberKey = key;
      thingCache = null;
    },
    energy: (): SmartEnergySetup => {
      const d = DEFAULT_ENERGY();
      const saved = kv<Partial<SmartEnergySetup>>('energy', () => ({}));
      return { ...d, ...saved, roles: { ...d.roles, ...saved.roles }, counting: { ...saved.counting } };
    },
    alerts: (): SmartAlertSettings => ({ ...DEFAULT_ALERTS(), ...kv<Partial<SmartAlertSettings>>('alerts', () => ({})) }),
    permissions: (): SmartPermissions => ({ ...DEFAULT_PERMISSIONS(), ...kv<Partial<SmartPermissions>>('permissions', () => ({})) }),
    history: (): SmartHistorySettings => {
      const saved = kv<Partial<SmartHistorySettings>>('history', () => ({}));
      const d = DEFAULT_HISTORY();
      return { hours: saved.hours ?? d.hours, longerDays: saved.longerDays ?? d.longerDays, longer: Array.isArray(saved.longer) ? saved.longer : d.longer };
    },
    heatingLimits: (): HeatingLimits => kv<HeatingLimits>('heatingLimits', () => ({})),

    /* ───── allow-lists (children and wall displays) ───── */
    /** Every allow-list, by subject. */
    allowLists(): Map<AccessSubject, Set<ID>> {
      if (!accessCache) {
        accessCache = new Map();
        for (const r of q.access.all() as { subject: AccessSubject; thing_id: string }[]) {
          const set = accessCache.get(r.subject) ?? new Set<ID>();
          set.add(r.thing_id);
          accessCache.set(r.subject, set);
        }
      }
      return accessCache;
    },
    allowList(subject: AccessSubject): Set<ID> {
      return this.allowLists().get(subject) ?? new Set();
    },
    setAllowList(subject: AccessSubject, thingIds: ID[]): void {
      db.transaction(() => {
        q.accessClear.run(subject);
        const at = nowIso();
        for (const id of new Set(thingIds)) q.accessAdd.run(subject, id, at);
      })();
      accessCache = null;
    },
    clearAllowList(subject: AccessSubject): void {
      q.accessClear.run(subject);
      accessCache = null;
    },

    /* ───── rooms ───── */
    rooms(): Room[] {
      return (roomCache ??= (q.rooms.all() as RoomRow[]).map(toRoom));
    },
    room(id: ID): Room | null {
      return this.rooms().find((r) => r.id === id) ?? null;
    },
    addRoom(areaId: string, name: string, icon: string, sort: number): Room {
      const id = newId();
      q.insertRoom.run(id, areaId, name, icon, sort, nowIso());
      roomCache = null;
      return this.room(id)!;
    },
    updateRoom(id: ID, patch: Partial<Pick<Room, 'name' | 'icon' | 'hidden' | 'renamed'>>): void {
      const cols: Record<string, string | number> = {};
      if (patch.name !== undefined) cols.name = patch.name;
      if (patch.icon !== undefined) cols.icon = patch.icon;
      if (patch.hidden !== undefined) cols.hidden = patch.hidden ? 1 : 0;
      if (patch.renamed !== undefined) cols.renamed = patch.renamed ? 1 : 0;
      const keys = Object.keys(cols);
      if (!keys.length) return;
      db.prepare(`UPDATE smarthome_rooms SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...cols, id });
      roomCache = null;
    },

    /* ───── things ───── */
    things: (): Thing[] => loadThings().list,
    thing: (id: ID): Thing | null => loadThings().byId.get(id) ?? null,
    thingByEntity: (entityId: string): Thing | null => loadThings().byEntity.get(entityId) ?? null,
    /** Does not read the table back: a first look at a large house adds thousands, one after another. */
    addThing(input: { entityId: string; kind: SmartThingKind; name: string; icon: string; roomId: ID | null; included: boolean; memberId?: ID | null }): void {
      const id = newId();
      q.insertThing.run({
        id,
        entity_id: input.entityId,
        kind: input.kind,
        name: input.name,
        original_name: input.name,
        icon: input.icon,
        room_id: input.roomId,
        included: input.included ? 1 : 0,
        member_id: input.memberId ?? null,
        created_at: nowIso(),
      });
      thingCache = null;
    },
    updateThing(id: ID, patch: Partial<Pick<Thing, 'name' | 'originalName' | 'icon' | 'roomId' | 'included' | 'renamed' | 'roomChosen' | 'memberId' | 'present' | 'lamp'>>): void {
      const cols: Record<string, string | number | null> = {};
      if (patch.name !== undefined) cols.name = patch.name;
      if (patch.originalName !== undefined) cols.original_name = patch.originalName;
      if (patch.icon !== undefined) cols.icon = patch.icon;
      if (patch.roomId !== undefined) cols.room_id = patch.roomId;
      if (patch.included !== undefined) cols.included = patch.included ? 1 : 0;
      if (patch.renamed !== undefined) cols.renamed = patch.renamed ? 1 : 0;
      if (patch.roomChosen !== undefined) cols.room_chosen = patch.roomChosen ? 1 : 0;
      if (patch.memberId !== undefined) cols.member_id = patch.memberId;
      if (patch.present !== undefined) cols.present = patch.present ? 1 : 0;
      if (patch.lamp !== undefined) cols.lamp = patch.lamp ? 1 : 0;
      const keys = Object.keys(cols);
      if (!keys.length) return;
      db.prepare(`UPDATE smarthome_things SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...cols, id });
      thingCache = null;
    },
    transaction<T>(fn: () => T): T {
      return db.transaction(fn)();
    },

    /* ───── appliances ───── */
    appliances(): Appliance[] {
      if (!applianceCache) {
        applianceCache = (q.appliances.all() as { id: string; config: string; state: string }[]).flatMap((r) => {
          try {
            // Configs saved by an older version lack the newer fields.
            const config = { runningStates: [], ...(JSON.parse(r.config) as Partial<Appliance['config']>) } as Appliance['config'];
            return [{ id: r.id, config, state: { ...initialCycle(), ...(JSON.parse(r.state) as Partial<CycleState>) } }];
          } catch {
            return [];
          }
        });
      }
      return applianceCache;
    },
    appliance(id: ID): Appliance | null {
      return this.appliances().find((a) => a.id === id) ?? null;
    },
    addAppliance(config: Appliance['config']): Appliance {
      const id = newId();
      q.insertAppliance.run(id, JSON.stringify(config), JSON.stringify(initialCycle()), nowIso());
      applianceCache = null;
      return this.appliance(id)!;
    },
    updateAppliance(id: ID, config: Appliance['config']): void {
      q.updateApplianceConfig.run(JSON.stringify(config), id);
      applianceCache = null;
    },
    /** Persist a cycle in progress (the in-memory object has already been changed). */
    saveApplianceState(a: Appliance): void {
      q.updateApplianceState.run(JSON.stringify(a.state), a.id);
    },
    /** Put a deleted appliance back with its own id (from Recently deleted). */
    restoreAppliance(id: ID, config: Appliance['config'], state: CycleState): void {
      q.insertAppliance.run(id, JSON.stringify(config), JSON.stringify(state), nowIso());
      applianceCache = null;
    },
    deleteAppliance(id: ID): void {
      q.deleteAppliance.run(id);
      applianceCache = null;
    },

    /* ───── samples ───── */
    addSample(series: string, ts: number, value: number): void {
      q.sample.run(series, ts, value);
    },
    samples(series: string, since: number): { ts: number; value: number }[] {
      return q.samples.all(series, since) as { ts: number; value: number }[];
    },
    /** Drop readings older than each series' own cut-off (`cutoffFor` returns the oldest time to keep). */
    pruneSamples(cutoffFor: (series: string) => number): void {
      for (const { series } of q.seriesList.all() as { series: string }[]) q.pruneSeries.run(series, cutoffFor(series));
    },

    /* ───── presence privacy: off until the person switches it on themselves ───── */
    presenceShown(): Set<ID> {
      return new Set((q.shown.all() as { member_id: string }[]).map((r) => r.member_id));
    },
    setPresenceShown(memberId: ID, shown: boolean): void {
      if (shown) q.show.run(memberId, nowIso());
      else q.unshow.run(memberId);
    },

    /* ───── who a Home Assistant person is ───── */
    /** A former grown-up (core's rule): their match stays theirs to undo, as a grown-up's is. */
    wasGrownUp: (memberId: ID): boolean => kv<ID[]>('formerGrownUps', () => []).includes(memberId),
    setWasGrownUp(memberId: ID, was: boolean): void {
      const others = kv<ID[]>('formerGrownUps', () => []).filter((id) => id !== memberId);
      setKv('formerGrownUps', was ? [...others, memberId] : others);
    },
    /** A match made since which the matched person has made no choice about presence: an admin may still correct it. */
    matchOpen: (memberId: ID): boolean => kv<ID[]>('openMatches', () => []).includes(memberId),
    setMatchOpen(memberId: ID, open: boolean): void {
      const others = kv<ID[]>('openMatches', () => []).filter((id) => id !== memberId);
      setKv('openMatches', open ? [...others, memberId] : others);
    },
    /** Everyone a Home Assistant person has been matched to before (kept through a fresh set-up). */
    holders: (entityId: string): ID[] => kv<Record<string, ID[]>>('holders', () => ({}))[entityId] ?? [],
    rememberHolder(entityId: string, memberId: ID): void {
      const all = kv<Record<string, ID[]>>('holders', () => ({}));
      setKv('holders', { ...all, [entityId]: [...new Set([...(all[entityId] ?? []), memberId])] });
    },
    /** They have said it is not theirs, or have left the family. */
    dropHolder(entityId: string, memberId: ID): void {
      const all = kv<Record<string, ID[]>>('holders', () => ({}));
      setKv('holders', { ...all, [entityId]: (all[entityId] ?? []).filter((id) => id !== memberId) });
    },
    /** Another grown-up has agreed that the person is `memberId`'s, not an earlier holder's. Ends when the match changes. */
    agreedFor: (entityId: string): ID | null => kv<Record<string, ID>>('agreedHolders', () => ({}))[entityId] ?? null,
    agree(entityId: string, memberId: ID): void {
      setKv('agreedHolders', { ...kv<Record<string, ID>>('agreedHolders', () => ({})), [entityId]: memberId });
    },
    /** A Home Assistant person has just been matched to `memberId` (or to nobody), at `at`. */
    noteMatch(entityId: string, memberId: ID | null, at: number): void {
      const made = { ...kv<Record<string, { memberId: ID; at: number }>>('matchedAt', () => ({})) };
      if (memberId) made[entityId] = { memberId, at };
      else delete made[entityId];
      setKv('matchedAt', made);
      const agreed = { ...kv<Record<string, ID>>('agreedHolders', () => ({})) };
      delete agreed[entityId];
      setKv('agreedHolders', agreed);
    },
    /** Whether the match with `memberId` was made at or after `since`. */
    matchedSince(entityId: string, memberId: ID, since: number): boolean {
      const made = kv<Record<string, { memberId: ID; at: number }>>('matchedAt', () => ({}))[entityId];
      return made?.memberId === memberId && made.at >= since;
    },
    /** The match remembered through a fresh set-up for this person, used once. */
    takeKeptMatch(entityId: string): ID | null {
      const kept = { ...kv<Record<string, ID>>('keptPeople', () => ({})) };
      const memberId = kept[entityId] ?? null;
      if (memberId) {
        delete kept[entityId];
        setKv('keptPeople', kept);
      }
      return memberId;
    },
    dropKeptMatches(memberId: ID): void {
      const kept = kv<Record<string, ID>>('keptPeople', () => ({}));
      if (Object.values(kept).includes(memberId)) setKv('keptPeople', Object.fromEntries(Object.entries(kept).filter(([, id]) => id !== memberId)));
    },

    /**
     * Someone has left the family: their Home Assistant person is no longer anyone's, their
     * "show whether I'm home" choice goes, and they are taken off every recipient list.
     */
    forgetMember(memberId: ID): void {
      db.transaction(() => {
        db.prepare('UPDATE smarthome_things SET member_id = NULL WHERE member_id = ?').run(memberId);
        q.unshow.run(memberId);
        this.setWasGrownUp(memberId, false);
        this.setMatchOpen(memberId, false);
        this.dropKeptMatches(memberId);
        for (const entityId of Object.keys(kv<Record<string, ID[]>>('holders', () => ({})))) this.dropHolder(entityId, memberId);
        q.accessClear.run(`member:${memberId}`);
        const alerts = kv<Partial<SmartAlertSettings>>('alerts', () => ({}));
        if (alerts.memberIds?.includes(memberId)) setKv('alerts', { ...alerts, memberIds: alerts.memberIds.filter((id) => id !== memberId) });
        for (const a of this.appliances()) {
          if (!a.config.notifyMemberIds.includes(memberId)) continue;
          q.updateApplianceConfig.run(JSON.stringify({ ...a.config, notifyMemberIds: a.config.notifyMemberIds.filter((id) => id !== memberId) }), a.id);
        }
      })();
      thingCache = null;
      applianceCache = null;
      accessCache = null;
      memberKey = '';
    },

    /**
     * Forget everything found and chosen (not the connection). Who each person is stays, as undoing a grown-up's
     * match is theirs to do; they each choose again whether to show they are home.
     */
    wipeSetup(): void {
      for (const t of this.things()) {
        if (t.kind !== 'person' || !t.memberId) continue;
        this.dropKeptMatches(t.memberId);
        setKv('keptPeople', { ...kv<Record<string, ID>>('keptPeople', () => ({})), [t.entityId]: t.memberId });
        q.unshow.run(t.memberId);
      }
      db.exec('DELETE FROM smarthome_access; DELETE FROM smarthome_things; DELETE FROM smarthome_rooms; DELETE FROM smarthome_appliances; DELETE FROM smarthome_samples;');
      for (const key of ['energy', 'alerts', 'permissions', 'proposed', 'setupDone', 'meters', 'boosts', 'bedtime', 'houseName', 'openSince', 'everyoneLeftAt', 'heatingLimits', 'history']) {
        q.kvDel.run(key);
        kvCache.delete(key);
      }
      roomCache = null;
      thingCache = null;
      applianceCache = null;
      accessCache = null;
    },
  };
}
