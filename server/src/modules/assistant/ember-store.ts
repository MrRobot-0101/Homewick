/**
 * Ember 2.0 persistence: household configuration, AI providers, member access, the usage ledger
 * (with budget reservations), safeguarding rules, memory, pending confirmations, activity and
 * the response cache. Conversations, messages, prefs and briefings stay in store.ts.
 */
import type Database from 'better-sqlite3';
import type {
  EmberPendingAction,
  EmberActivity,
  EmberConfig,
  EmberConsent,
  EmberDietaryConsent,
  EmberMemory,
  EmberMemoryScope,
  EmberModel,
  EmberPersonal,
  EmberProviderKind,
  EmberProviderLocation,
  EmberRule,
  EmberRuleKind,
  EmberRuleScope,
  EmberSafetySettings,
  EmberToolGroup,
  ID,
  IsoDate,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, nowIso } from '../../core/util.js';

export const emberMigrations: Migration[] = [
  {
    id: 'assistant-002-ember-v2',
    sql: `
      CREATE TABLE ember_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

      CREATE TABLE ember_providers (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        location TEXT NOT NULL CHECK (location IN ('local', 'cloud')),
        base_url TEXT NOT NULL,
        api_key TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        timeout_seconds INTEGER NOT NULL DEFAULT 60,
        requests_per_minute INTEGER NOT NULL DEFAULT 30,
        retries INTEGER NOT NULL DEFAULT 1,
        models TEXT NOT NULL DEFAULT '[]',
        health_status TEXT NOT NULL DEFAULT 'unknown',
        health_message TEXT NOT NULL DEFAULT '',
        health_checked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE ember_member_access (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        enabled INTEGER NOT NULL,
        daily_messages INTEGER,
        groups TEXT,
        local_only INTEGER NOT NULL DEFAULT 0,
        approved_by TEXT,
        approved_at TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE ember_member_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        prefs TEXT NOT NULL
      );

      -- One row per Ember request: built-in answers, AI calls (reserved, then settled), blocks and failures.
      CREATE TABLE ember_usage (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        local_date TEXT NOT NULL,
        month TEXT NOT NULL,
        member_id TEXT,
        kind TEXT NOT NULL,
        tier TEXT NOT NULL,
        provider_id TEXT,
        provider_label TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        local INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        reserved_cost REAL NOT NULL DEFAULT 0,
        estimated_cost REAL NOT NULL DEFAULT 0,
        reported_cost REAL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        usage_reported INTEGER NOT NULL DEFAULT 0,
        reason TEXT
      );
      CREATE INDEX ember_usage_day ON ember_usage (local_date);
      CREATE INDEX ember_usage_month ON ember_usage (month);
      CREATE INDEX ember_usage_member ON ember_usage (member_id, local_date);

      CREATE TABLE ember_rules (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('word', 'phrase')),
        scope TEXT NOT NULL CHECK (scope IN ('household', 'children')),
        text TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE ember_memory (
        id TEXT PRIMARY KEY,
        scope TEXT NOT NULL CHECK (scope IN ('personal', 'household')),
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        created_by TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX ember_memory_member ON ember_memory (scope, member_id);

      -- Actions waiting for the person to confirm them on a card. Only the confirm route can run them.
      CREATE TABLE ember_pending (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        conversation_id TEXT,
        tool TEXT NOT NULL,
        input TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
      );

      CREATE TABLE ember_activity (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        kind TEXT NOT NULL,
        member_id TEXT,
        summary TEXT NOT NULL
      );
      CREATE INDEX ember_activity_at ON ember_activity (at);

      CREATE TABLE ember_cache (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
    `,
  },
  {
    // An approval saved while a child was a grown-up here does not stand for the child: an admin approves again.
    id: 'assistant-008-child-approvals',
    sql: `
      UPDATE ember_member_access SET approved_by = NULL, approved_at = NULL
      WHERE member_id IN (SELECT id FROM members WHERE role = 'child')
        AND EXISTS (SELECT 1 FROM member_grown_up_times t WHERE t.member_id = ember_member_access.member_id AND approved_at >= t.since AND approved_at < t.until);
    `,
  },
];

export const DEFAULT_CONFIG: EmberConfig = {
  /**
   * The household switch. Off until an admin has read Ember's privacy note and agreed (consent.ts). On: built-in
   * answers and rules-based briefings work without any AI set up.
   */
  enabled: false,
  currency: 'GBP',
  routing: { mode: 'auto', builtInFirst: true, economy: null, advanced: null, fallbacks: [] },
  limits: {
    monthlySpend: null,
    dailySpend: null,
    dailyMessages: 200,
    memberDailyMessages: 40,
    maxInputTokens: 24_000,
    maxOutputTokens: 1_500,
    maxConversationMessages: 20,
    backgroundDailyRequests: 20,
    maxToolRounds: 6,
    maxConcurrent: 3,
    warnAtPercent: 80,
  },
  access: { adultsByDefault: true },
  safeguarding: { providerModeration: false, moderationProviderId: null, requireModerationForChildren: false },
  tools: { money: false, smarthome: false, disabled: [] },
  privacy: { memory: true, retentionDays: 90, allowCloud: true, dietaryOptIn: true },
  briefings: { aiWritten: false },
};

export const DEFAULT_SAFETY: EmberSafetySettings = { childRestricted: [], householdRestricted: [] };

export const DEFAULT_PERSONAL: EmberPersonal = { displayName: 'Ember', length: 'normal', style: 'friendly', memory: true, localOnly: false };

export interface ProviderRow {
  id: ID;
  kind: EmberProviderKind;
  label: string;
  location: EmberProviderLocation;
  baseUrl: string;
  apiKey: string;
  enabled: boolean;
  timeoutSeconds: number;
  requestsPerMinute: number;
  retries: number;
  models: EmberModel[];
  healthStatus: 'ok' | 'warning' | 'error' | 'unknown';
  healthMessage: string;
  healthCheckedAt: string | null;
  createdAt: string;
}

export interface AccessRow {
  memberId: ID;
  enabled: boolean;
  dailyMessages: number | null;
  groups: EmberToolGroup[] | null;
  localOnly: boolean;
  approvedBy: ID | null;
  approvedAt: string | null;
}

/** 'chat' is the first model call of a message (what message allowances count); 'chat-round' each later tool round. */
export type UsageKind = 'chat' | 'chat-round' | 'briefing' | 'test';
export type UsageTier = 'builtin' | 'economy' | 'advanced' | 'fallback';
export type UsageStatus = 'reserved' | 'ok' | 'failed' | 'blocked' | 'builtin' | 'cached';

export interface UsageRow {
  id: ID;
  createdAt: string;
  localDate: IsoDate;
  month: string;
  memberId: ID | null;
  kind: UsageKind;
  tier: UsageTier;
  providerId: ID | null;
  providerLabel: string;
  model: string;
  local: boolean;
  status: UsageStatus;
  reservedCost: number;
  estimatedCost: number;
  reportedCost: number | null;
  inputTokens: number;
  outputTokens: number;
  usageReported: boolean;
  reason: string | null;
}

export interface PendingRow {
  id: ID;
  memberId: ID;
  conversationId: ID | null;
  tool: string;
  input: unknown;
  summary: string;
  createdAt: string;
  expiresAt: string;
  status: 'pending' | 'done' | 'cancelled' | 'expired';
}

const bool = (n: unknown) => Number(n) === 1;
function json<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** Deep-merge saved config over the defaults, so new settings get their default after an upgrade. */
export function mergeConfig(saved: Partial<EmberConfig> | null): EmberConfig {
  const s = saved ?? {};
  // `shareDietary`, the household-wide switch of early 0.9.1 builds, means nothing now (dietary-consent.ts).
  const { shareDietary: _legacy, ...privacy } = (s.privacy ?? {}) as Partial<EmberConfig['privacy']> & { shareDietary?: unknown };
  return {
    ...DEFAULT_CONFIG,
    ...s,
    routing: { ...DEFAULT_CONFIG.routing, ...(s.routing ?? {}) },
    limits: { ...DEFAULT_CONFIG.limits, ...(s.limits ?? {}) },
    access: { ...DEFAULT_CONFIG.access, ...(s.access ?? {}) },
    safeguarding: { ...DEFAULT_CONFIG.safeguarding, ...(s.safeguarding ?? {}) },
    tools: { ...DEFAULT_CONFIG.tools, ...(s.tools ?? {}) },
    privacy: { ...DEFAULT_CONFIG.privacy, ...privacy },
    briefings: { ...DEFAULT_CONFIG.briefings, ...(s.briefings ?? {}) },
  };
}

export type EmberStore = ReturnType<typeof createEmberStore>;

export function createEmberStore(db: Database.Database) {
  const getSetting = db.prepare('SELECT value FROM ember_settings WHERE key = ?');
  const putSetting = db.prepare('INSERT INTO ember_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');

  const toProvider = (r: Record<string, unknown>): ProviderRow => ({
    id: r.id as string,
    kind: r.kind as EmberProviderKind,
    label: r.label as string,
    location: r.location as EmberProviderLocation,
    baseUrl: r.base_url as string,
    apiKey: r.api_key as string,
    enabled: bool(r.enabled),
    timeoutSeconds: Number(r.timeout_seconds),
    requestsPerMinute: Number(r.requests_per_minute),
    retries: Number(r.retries),
    models: json<EmberModel[]>(r.models, []),
    healthStatus: r.health_status as ProviderRow['healthStatus'],
    healthMessage: r.health_message as string,
    healthCheckedAt: (r.health_checked_at as string | null) ?? null,
    createdAt: r.created_at as string,
  });

  const toUsage = (r: Record<string, unknown>): UsageRow => ({
    id: r.id as string,
    createdAt: r.created_at as string,
    localDate: r.local_date as string,
    month: r.month as string,
    memberId: (r.member_id as string | null) ?? null,
    kind: r.kind as UsageKind,
    tier: r.tier as UsageTier,
    providerId: (r.provider_id as string | null) ?? null,
    providerLabel: r.provider_label as string,
    model: r.model as string,
    local: bool(r.local),
    status: r.status as UsageStatus,
    reservedCost: Number(r.reserved_cost),
    estimatedCost: Number(r.estimated_cost),
    reportedCost: r.reported_cost === null || r.reported_cost === undefined ? null : Number(r.reported_cost),
    inputTokens: Number(r.input_tokens),
    outputTokens: Number(r.output_tokens),
    usageReported: bool(r.usage_reported),
    reason: (r.reason as string | null) ?? null,
  });

  const store = {
    db,

    /* ── settings ── */
    getJson<T>(key: string): T | null {
      const row = getSetting.get(key) as { value: string } | undefined;
      return row ? json<T | null>(row.value, null) : null;
    },
    putJson(key: string, value: unknown): void {
      putSetting.run(key, JSON.stringify(value));
    },
    config(): EmberConfig {
      return mergeConfig(store.getJson<Partial<EmberConfig>>('config'));
    },
    hasConfig(): boolean {
      return store.getJson('config') !== null;
    },
    saveConfig(config: EmberConfig): EmberConfig {
      store.putJson('config', config);
      return config;
    },
    safety(): EmberSafetySettings {
      return { ...DEFAULT_SAFETY, ...(store.getJson<Partial<EmberSafetySettings>>('safety') ?? {}) };
    },
    saveSafety(s: EmberSafetySettings): void {
      store.putJson('safety', s);
    },
    /** The record that an admin agreed to Ember's privacy note (consent.ts), or null. */
    consent(): EmberConsent | null {
      return store.getJson<EmberConsent>('consent');
    },
    saveConsent(c: EmberConsent | null): void {
      store.putJson('consent', c);
    },
    /** Each person's own yes to sharing their allergies and diets, by member id: the latest record, withdrawn or not (dietary-consent.ts). */
    dietaryConsents(): Record<ID, EmberDietaryConsent> {
      return store.getJson<Record<ID, EmberDietaryConsent>>('dietaryConsents') ?? {};
    },
    saveDietaryConsent(c: EmberDietaryConsent): void {
      store.putJson('dietaryConsents', { ...store.getJson<Record<ID, EmberDietaryConsent>>('dietaryConsents'), [c.memberId]: c });
    },

    /* ── providers ── */
    providers(): ProviderRow[] {
      return (db.prepare('SELECT * FROM ember_providers ORDER BY created_at, rowid').all() as Record<string, unknown>[]).map(toProvider);
    },
    provider(id: ID): ProviderRow | null {
      const r = db.prepare('SELECT * FROM ember_providers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
      return r ? toProvider(r) : null;
    },
    insertProvider(p: Omit<ProviderRow, 'id' | 'createdAt' | 'healthStatus' | 'healthMessage' | 'healthCheckedAt'>): ProviderRow {
      const id = newId();
      const now = nowIso();
      db.prepare(
        `INSERT INTO ember_providers (id, kind, label, location, base_url, api_key, enabled, timeout_seconds, requests_per_minute, retries, models, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, p.kind, p.label, p.location, p.baseUrl, p.apiKey, p.enabled ? 1 : 0, p.timeoutSeconds, p.requestsPerMinute, p.retries, JSON.stringify(p.models), now, now);
      return store.provider(id)!;
    },
    updateProvider(id: ID, p: Partial<Omit<ProviderRow, 'id' | 'createdAt'>>): ProviderRow | null {
      const cur = store.provider(id);
      if (!cur) return null;
      const n = { ...cur, ...p };
      db.prepare(
        `UPDATE ember_providers SET label = ?, location = ?, base_url = ?, api_key = ?, enabled = ?, timeout_seconds = ?, requests_per_minute = ?, retries = ?, models = ?,
         health_status = ?, health_message = ?, health_checked_at = ?, updated_at = ? WHERE id = ?`,
      ).run(n.label, n.location, n.baseUrl, n.apiKey, n.enabled ? 1 : 0, n.timeoutSeconds, n.requestsPerMinute, n.retries, JSON.stringify(n.models), n.healthStatus, n.healthMessage, n.healthCheckedAt, nowIso(), id);
      return store.provider(id);
    },
    setHealth(id: ID, status: ProviderRow['healthStatus'], message: string): void {
      db.prepare('UPDATE ember_providers SET health_status = ?, health_message = ?, health_checked_at = ? WHERE id = ?').run(status, message, nowIso(), id);
    },
    deleteProvider(id: ID): boolean {
      return db.prepare('DELETE FROM ember_providers WHERE id = ?').run(id).changes > 0;
    },

    /* ── member access and personal settings ── */
    access(memberId: ID): AccessRow | null {
      const r = db.prepare('SELECT * FROM ember_member_access WHERE member_id = ?').get(memberId) as Record<string, unknown> | undefined;
      if (!r) return null;
      return {
        memberId,
        enabled: bool(r.enabled),
        dailyMessages: r.daily_messages === null ? null : Number(r.daily_messages),
        groups: r.groups === null ? null : json<EmberToolGroup[]>(r.groups, []),
        localOnly: bool(r.local_only),
        approvedBy: (r.approved_by as string | null) ?? null,
        approvedAt: (r.approved_at as string | null) ?? null,
      };
    },
    setAccess(row: AccessRow): void {
      db.prepare(
        `INSERT INTO ember_member_access (member_id, enabled, daily_messages, groups, local_only, approved_by, approved_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(member_id) DO UPDATE SET enabled = excluded.enabled, daily_messages = excluded.daily_messages, groups = excluded.groups,
           local_only = excluded.local_only, approved_by = excluded.approved_by, approved_at = excluded.approved_at, updated_at = excluded.updated_at`,
      ).run(row.memberId, row.enabled ? 1 : 0, row.dailyMessages, row.groups === null ? null : JSON.stringify(row.groups), row.localOnly ? 1 : 0, row.approvedBy, row.approvedAt, nowIso());
    },
    personal(memberId: ID): EmberPersonal {
      const r = db.prepare('SELECT prefs FROM ember_member_prefs WHERE member_id = ?').get(memberId) as { prefs: string } | undefined;
      return { ...DEFAULT_PERSONAL, ...json<Partial<EmberPersonal>>(r?.prefs, {}) };
    },
    setPersonal(memberId: ID, prefs: EmberPersonal): EmberPersonal {
      db.prepare('INSERT INTO ember_member_prefs (member_id, prefs) VALUES (?, ?) ON CONFLICT(member_id) DO UPDATE SET prefs = excluded.prefs').run(memberId, JSON.stringify(prefs));
      return prefs;
    },

    /* ── usage ledger ── */
    insertUsage(row: Omit<UsageRow, 'id' | 'createdAt'>): UsageRow {
      const id = newId();
      db.prepare(
        `INSERT INTO ember_usage (id, created_at, local_date, month, member_id, kind, tier, provider_id, provider_label, model, local, status, reserved_cost, estimated_cost, reported_cost, input_tokens, output_tokens, usage_reported, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        nowIso(),
        row.localDate,
        row.month,
        row.memberId,
        row.kind,
        row.tier,
        row.providerId,
        row.providerLabel,
        row.model,
        row.local ? 1 : 0,
        row.status,
        row.reservedCost,
        row.estimatedCost,
        row.reportedCost,
        row.inputTokens,
        row.outputTokens,
        row.usageReported ? 1 : 0,
        row.reason,
      );
      return { ...row, id, createdAt: nowIso() };
    },
    settleUsage(id: ID, s: { status: UsageStatus; estimatedCost: number; reportedCost: number | null; inputTokens: number; outputTokens: number; usageReported: boolean; reason?: string | null }): void {
      db.prepare(
        `UPDATE ember_usage SET status = ?, reserved_cost = 0, estimated_cost = ?, reported_cost = ?, input_tokens = ?, output_tokens = ?, usage_reported = ?, reason = COALESCE(?, reason) WHERE id = ?`,
      ).run(s.status, s.estimatedCost, s.reportedCost, s.inputTokens, s.outputTokens, s.usageReported ? 1 : 0, s.reason ?? null, id);
    },
    /** Money committed for a day or a month: settled costs (reported when known, else estimated) plus open reservations. */
    committed(scope: { localDate?: IsoDate; month?: string }): number {
      const where = scope.localDate ? 'local_date = ?' : 'month = ?';
      const r = db
        .prepare(`SELECT COALESCE(SUM(CASE WHEN status = 'reserved' THEN reserved_cost ELSE COALESCE(reported_cost, estimated_cost) END), 0) AS c FROM ember_usage WHERE ${where}`)
        .get(scope.localDate ?? scope.month) as { c: number };
      return r.c;
    },
    countAi(scope: { localDate: IsoDate; memberId?: ID; kind?: UsageKind }): number {
      const clauses = ["local_date = ?", "status IN ('reserved', 'ok', 'failed')"];
      const args: unknown[] = [scope.localDate];
      if (scope.memberId) {
        clauses.push('member_id = ?');
        args.push(scope.memberId);
      }
      if (scope.kind) {
        clauses.push('kind = ?');
        args.push(scope.kind);
      }
      return (db.prepare(`SELECT COUNT(*) AS n FROM ember_usage WHERE ${clauses.join(' AND ')}`).get(...args) as { n: number }).n;
    },
    usageSince(fromDate: IsoDate): UsageRow[] {
      return (db.prepare('SELECT * FROM ember_usage WHERE local_date >= ? ORDER BY created_at').all(fromDate) as Record<string, unknown>[]).map(toUsage);
    },
    /** Reservations left open by a crash are released (counted as their estimate, marked failed). */
    releaseStaleReservations(beforeIso: string): number {
      return db.prepare("UPDATE ember_usage SET status = 'failed', estimated_cost = reserved_cost, reserved_cost = 0, reason = 'interrupted' WHERE status = 'reserved' AND created_at < ?").run(beforeIso).changes;
    },
    transaction<T>(fn: () => T): T {
      return db.transaction(fn).immediate();
    },

    /* ── rules ── */
    rules(): EmberRule[] {
      return (db.prepare('SELECT id, kind, scope, text, created_at FROM ember_rules ORDER BY created_at, rowid').all() as Record<string, string>[]).map((r) => ({
        id: r.id,
        kind: r.kind as EmberRuleKind,
        scope: r.scope as EmberRuleScope,
        text: r.text,
        createdAt: r.created_at,
      }));
    },
    addRule(kind: EmberRuleKind, scope: EmberRuleScope, text: string, by: ID | null): EmberRule {
      const rule = { id: newId(), kind, scope, text, createdAt: nowIso() };
      db.prepare('INSERT INTO ember_rules (id, kind, scope, text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(rule.id, kind, scope, text, by, rule.createdAt);
      return rule;
    },
    deleteRule(id: ID): boolean {
      return db.prepare('DELETE FROM ember_rules WHERE id = ?').run(id).changes > 0;
    },

    /* ── memory ── */
    memories(filter: { memberId: ID; includeHousehold: boolean }): EmberMemory[] {
      const rows = db
        .prepare(
          `SELECT * FROM ember_memory WHERE (scope = 'personal' AND member_id = ?) ${filter.includeHousehold ? "OR scope = 'household'" : ''} ORDER BY scope, created_at`,
        )
        .all(filter.memberId) as Record<string, string | null>[];
      return rows.map((r) => ({
        id: r.id as string,
        scope: r.scope as EmberMemoryScope,
        memberId: r.member_id,
        text: r.text as string,
        createdBy: r.created_by,
        createdAt: r.created_at as string,
        updatedAt: r.updated_at as string,
      }));
    },
    memory(id: ID): EmberMemory | null {
      const r = db.prepare('SELECT * FROM ember_memory WHERE id = ?').get(id) as Record<string, string | null> | undefined;
      return r
        ? { id: r.id as string, scope: r.scope as EmberMemoryScope, memberId: r.member_id, text: r.text as string, createdBy: r.created_by, createdAt: r.created_at as string, updatedAt: r.updated_at as string }
        : null;
    },
    addMemory(scope: EmberMemoryScope, memberId: ID | null, text: string, by: ID | null): EmberMemory {
      const now = nowIso();
      const id = newId();
      db.prepare('INSERT INTO ember_memory (id, scope, member_id, text, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, scope, memberId, text, by, now, now);
      return store.memory(id)!;
    },
    updateMemory(id: ID, text: string): void {
      db.prepare('UPDATE ember_memory SET text = ?, updated_at = ? WHERE id = ?').run(text, nowIso(), id);
    },
    deleteMemory(id: ID): boolean {
      return db.prepare('DELETE FROM ember_memory WHERE id = ?').run(id).changes > 0;
    },
    clearPersonalMemory(memberId: ID): number {
      return db.prepare("DELETE FROM ember_memory WHERE scope = 'personal' AND member_id = ?").run(memberId).changes;
    },

    /* ── pending confirmations ── */
    addPending(p: Omit<PendingRow, 'id' | 'createdAt' | 'status'>): PendingRow {
      const row: PendingRow = { ...p, id: newId(), createdAt: nowIso(), status: 'pending' };
      db.prepare('INSERT INTO ember_pending (id, member_id, conversation_id, tool, input, summary, created_at, expires_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        row.id,
        row.memberId,
        row.conversationId,
        row.tool,
        JSON.stringify(row.input),
        row.summary,
        row.createdAt,
        row.expiresAt,
        row.status,
      );
      return row;
    },
    pending(id: ID, memberId: ID): PendingRow | null {
      const r = db.prepare('SELECT * FROM ember_pending WHERE id = ? AND member_id = ?').get(id, memberId) as Record<string, string> | undefined;
      if (!r) return null;
      return {
        id: r.id,
        memberId: r.member_id,
        conversationId: r.conversation_id ?? null,
        tool: r.tool,
        input: json(r.input, {}),
        summary: r.summary,
        createdAt: r.created_at,
        expiresAt: r.expires_at,
        status: r.status as PendingRow['status'],
      };
    },
    openPending(memberId: ID, nowIsoStr: string): EmberPendingAction[] {
      return (
        db.prepare("SELECT id, summary, tool, expires_at FROM ember_pending WHERE member_id = ? AND status = 'pending' AND expires_at > ? ORDER BY created_at").all(memberId, nowIsoStr) as Record<string, string>[]
      ).map((r) => ({ id: r.id, summary: r.summary, tool: r.tool, expiresAt: r.expires_at }));
    },
    /** Atomically move a pending action on; false when it was not pending any more (used twice, cancelled). */
    finishPending(id: ID, memberId: ID, status: 'done' | 'cancelled' | 'expired'): boolean {
      return db.prepare("UPDATE ember_pending SET status = ? WHERE id = ? AND member_id = ? AND status = 'pending'").run(status, id, memberId).changes > 0;
    },

    /* ── activity ── */
    log(kind: EmberActivity['kind'], memberId: ID | null, summary: string): void {
      db.prepare('INSERT INTO ember_activity (id, at, kind, member_id, summary) VALUES (?, ?, ?, ?, ?)').run(newId(), nowIso(), kind, memberId, summary.slice(0, 200));
    },
    activity(limit = 200): EmberActivity[] {
      return (db.prepare('SELECT id, at, kind, member_id, summary FROM ember_activity ORDER BY at DESC, rowid DESC LIMIT ?').all(limit) as Record<string, string | null>[]).map((r) => ({
        id: r.id as string,
        at: r.at as string,
        kind: r.kind as EmberActivity['kind'],
        memberId: r.member_id,
        summary: r.summary as string,
      }));
    },

    /* ── cache ── */
    cacheGet(key: string, nowIsoStr: string): string | null {
      const r = db.prepare('SELECT value, expires_at FROM ember_cache WHERE key = ?').get(key) as { value: string; expires_at: string } | undefined;
      if (!r || r.expires_at <= nowIsoStr) return null;
      return r.value;
    },
    cachePut(key: string, value: string, expiresAt: string): void {
      db.prepare('INSERT INTO ember_cache (key, value, expires_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at').run(key, value, expiresAt);
    },
    cacheClear(): void {
      db.prepare('DELETE FROM ember_cache').run();
    },

    /* ── housekeeping ── */
    prune(input: { conversationsBefore: string | null; usageBefore: IsoDate; activityBefore: string; nowIso: string }): void {
      if (input.conversationsBefore) db.prepare('DELETE FROM assistant_conversations WHERE updated_at < ?').run(input.conversationsBefore);
      db.prepare('DELETE FROM ember_usage WHERE local_date < ?').run(input.usageBefore);
      db.prepare('DELETE FROM ember_activity WHERE at < ?').run(input.activityBefore);
      db.prepare('DELETE FROM ember_cache WHERE expires_at <= ?').run(input.nowIso);
      db.prepare("DELETE FROM ember_pending WHERE expires_at <= ? OR status != 'pending'").run(input.nowIso);
    },
  };
  return store;
}
