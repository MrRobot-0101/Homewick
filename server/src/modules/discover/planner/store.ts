/**
 * Planner tables. Everything personal stays in the household database: plans, votes, feedback, the taste profile,
 * proactive state and challenges. Removing a member removes their rows (ON DELETE CASCADE); plans they owned go
 * with them, and their votes and feedback on other people's plans are removed too.
 */
import type Database from 'better-sqlite3';
import type { ID, PlanFeedbackOutcome, PlanFeedbackReason, PlanFeedbackVerdict, PlanRequest, PlanStatus, PlannerSettings, TasteExplicit } from '@homewick/shared';
import type { Migration } from '../../../core/types.js';

export const plannerMigrations: Migration[] = [
  {
    id: 'planner-001-init',
    sql: `
      CREATE TABLE planner_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE planner_plans (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        status TEXT NOT NULL,
        title TEXT NOT NULL,
        plan_date TEXT NOT NULL,
        version INTEGER NOT NULL,
        request TEXT NOT NULL,
        body TEXT NOT NULL,
        shared_with TEXT NOT NULL DEFAULT '[]',
        private INTEGER NOT NULL DEFAULT 0,
        event_id TEXT,
        confirmed_version INTEGER,
        confirmed_option TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX planner_plans_owner ON planner_plans (owner_id, updated_at);
      CREATE INDEX planner_plans_date ON planner_plans (plan_date);
      CREATE TABLE planner_plan_history (
        plan_id TEXT NOT NULL REFERENCES planner_plans(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        request TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (plan_id, version)
      );
      CREATE TABLE planner_votes (
        plan_id TEXT NOT NULL REFERENCES planner_plans(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        option_id TEXT NOT NULL,
        vote TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (plan_id, member_id, option_id)
      );
      CREATE TABLE planner_confirmations (
        confirm_key TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL REFERENCES planner_plans(id) ON DELETE CASCADE,
        version INTEGER NOT NULL,
        option_id TEXT NOT NULL,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        event_id TEXT,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE planner_feedback (
        plan_id TEXT NOT NULL REFERENCES planner_plans(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        outcome TEXT NOT NULL,
        verdict TEXT,
        reasons TEXT NOT NULL DEFAULT '[]',
        memory TEXT NOT NULL DEFAULT '',
        album_id TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (plan_id, member_id)
      );
      CREATE TABLE planner_place_marks (
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        place_id TEXT NOT NULL,
        mark TEXT NOT NULL,
        categories TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        PRIMARY KEY (member_id, place_id)
      );
      CREATE TABLE planner_taste (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        explicit TEXT NOT NULL DEFAULT '{}',
        learning INTEGER NOT NULL DEFAULT 1,
        paused_until TEXT,
        reset_at TEXT,
        onboarded INTEGER NOT NULL DEFAULT 0,
        temporary TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE planner_taste_topics (
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        topic TEXT NOT NULL,
        pinned INTEGER NOT NULL DEFAULT 0,
        forgotten_at TEXT,
        strength TEXT,
        PRIMARY KEY (member_id, topic)
      );
      CREATE TABLE planner_signals (
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        topic TEXT NOT NULL,
        kind TEXT NOT NULL,
        day TEXT NOT NULL,
        PRIMARY KEY (member_id, topic, kind, day)
      );
      CREATE TABLE planner_proactive (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        dedupe_key TEXT NOT NULL,
        title TEXT NOT NULL,
        reason TEXT NOT NULL,
        request TEXT NOT NULL,
        created_at TEXT NOT NULL,
        dismissed_at TEXT,
        UNIQUE (member_id, dedupe_key)
      );
      CREATE TABLE planner_proactive_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        frequency TEXT NOT NULL DEFAULT 'weekly',
        quiet_start TEXT NOT NULL DEFAULT '21:00',
        quiet_end TEXT NOT NULL DEFAULT '08:00',
        muted TEXT NOT NULL DEFAULT '[]',
        notify INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE planner_challenges (
        id TEXT PRIMARY KEY,
        template TEXT NOT NULL,
        title TEXT NOT NULL,
        scope TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        target INTEGER NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT,
        dismissed INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE planner_challenge_entries (
        id TEXT PRIMARY KEY,
        challenge_id TEXT NOT NULL REFERENCES planner_challenges(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        source TEXT NOT NULL,
        plan_id TEXT,
        town TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (challenge_id, plan_id)
      );
      CREATE TABLE planner_places (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        cell TEXT NOT NULL,
        body TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX planner_places_cell ON planner_places (cell);
      CREATE TABLE planner_regional (
        cell TEXT PRIMARY KEY,
        etag TEXT,
        fetched_at TEXT,
        expires_at TEXT,
        stale_after TEXT,
        last_error TEXT,
        next_try_at TEXT
      );
    `,
  },
  {
    // What a mark was before "Not for us" replaced it, so that Undo puts it back.
    id: 'planner-002-mark-before-hidden',
    sql: 'ALTER TABLE planner_place_marks ADD COLUMN before_hidden TEXT;',
  },
  {
    // Held places are picked by position before they are read. The catalogue is asked again at the next check
    // (there may be more to have); what is held stays on screen until then.
    id: 'planner-003-place-positions',
    sql: `
      ALTER TABLE planner_places ADD COLUMN lat REAL;
      ALTER TABLE planner_places ADD COLUMN lon REAL;
      ALTER TABLE planner_places ADD COLUMN type TEXT;
      UPDATE planner_places SET lat = json_extract(body, '$.location.lat'), lon = json_extract(body, '$.location.lon'), type = json_extract(body, '$.type') WHERE json_valid(body);
      UPDATE planner_regional SET etag = NULL, next_try_at = '1970-01-01T00:00:00.000Z';
    `,
  },
];

export const DEFAULT_SETTINGS: PlannerSettings = {
  learning: true,
  modelAssist: true,
  proactive: true,
  defaultMaxTravelMinutes: 45,
  defaultTransport: 'car',
  pencePerMile: 18,
  monthlyAllowanceMinor: null,
};

export const EMPTY_EXPLICIT: TasteExplicit = {
  interests: [], foodLikes: [], foodDislikes: [], usualSpendMinor: null, transport: null, maxTravelMinutes: null, crowds: null, energy: null,
  walkingKm: null, accessNeeds: [], pets: null, preferredCompany: [], memberships: [], routines: [], seasonal: [],
};

export interface PlanRow {
  id: ID;
  owner_id: ID;
  status: PlanStatus;
  title: string;
  plan_date: string;
  version: number;
  request: string;
  body: string;
  shared_with: string;
  private: number;
  event_id: string | null;
  confirmed_version: number | null;
  confirmed_option: string | null;
  created_at: string;
  updated_at: string;
}

export interface FeedbackRow {
  plan_id: ID;
  member_id: ID;
  outcome: PlanFeedbackOutcome;
  verdict: PlanFeedbackVerdict | null;
  reasons: string;
  memory: string;
  album_id: string | null;
  created_at: string;
}

export interface TasteRow {
  member_id: ID;
  explicit: string;
  learning: number;
  paused_until: string | null;
  reset_at: string | null;
  onboarded: number;
  temporary: string;
  updated_at: string;
}

export function plannerStore(db: Database.Database) {
  const json = <T>(s: string | null | undefined, fallback: T): T => {
    if (!s) return fallback;
    try {
      return JSON.parse(s) as T;
    } catch {
      return fallback;
    }
  };
  const q = {
    setting: db.prepare('SELECT value FROM planner_settings WHERE key = ?'),
    putSetting: db.prepare('INSERT INTO planner_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
    plan: db.prepare('SELECT * FROM planner_plans WHERE id = ?'),
    // The limit counts only this person's plans and those shared with them, so other people's never crowd them out.
    plansFor: db.prepare(`SELECT * FROM planner_plans WHERE owner_id = @member OR EXISTS (SELECT 1 FROM json_each(planner_plans.shared_with) WHERE value = @member)
      ORDER BY updated_at DESC LIMIT 200`),
    insertPlan: db.prepare(`INSERT INTO planner_plans (id, owner_id, status, title, plan_date, version, request, body, shared_with, private, event_id, confirmed_version, confirmed_option, created_at, updated_at)
      VALUES (@id, @owner_id, @status, @title, @plan_date, @version, @request, @body, @shared_with, @private, @event_id, @confirmed_version, @confirmed_option, @created_at, @updated_at)`),
    updatePlan: db.prepare(`UPDATE planner_plans SET status = @status, title = @title, plan_date = @plan_date, version = @version, request = @request, body = @body,
      shared_with = @shared_with, private = @private, event_id = @event_id, confirmed_version = @confirmed_version, confirmed_option = @confirmed_option, updated_at = @updated_at
      WHERE id = @id AND version = @expected`),
    deletePlan: db.prepare('DELETE FROM planner_plans WHERE id = ?'),
    history: db.prepare('INSERT OR REPLACE INTO planner_plan_history (plan_id, version, request, body, created_at) VALUES (?, ?, ?, ?, ?)'),
    /** The newest older version whose request or content differs from the one given. */
    atVersion: db.prepare('SELECT request, body FROM planner_plan_history WHERE plan_id = ? AND version = ?'),
    lastChange: db.prepare('SELECT * FROM planner_plan_history WHERE plan_id = ? AND version < ? AND (request <> ? OR body <> ?) ORDER BY version DESC LIMIT 1'),
    trimHistory: db.prepare('DELETE FROM planner_plan_history WHERE plan_id = ? AND version <= ?'),
    votes: db.prepare('SELECT member_id, option_id, vote FROM planner_votes WHERE plan_id = ?'),
    vote: db.prepare(`INSERT INTO planner_votes (plan_id, member_id, option_id, vote, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(plan_id, member_id, option_id) DO UPDATE SET vote = excluded.vote, updated_at = excluded.updated_at`),
    dropVotesFor: db.prepare('DELETE FROM planner_votes WHERE plan_id = ? AND member_id NOT IN (SELECT value FROM json_each(?))'),
    confirmation: db.prepare('SELECT * FROM planner_confirmations WHERE confirm_key = ?'),
    putConfirmation: db.prepare('INSERT OR IGNORE INTO planner_confirmations (confirm_key, plan_id, version, option_id, member_id, event_id, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    setConfirmation: db.prepare('UPDATE planner_confirmations SET event_id = ?, state = ? WHERE confirm_key = ?'),
    feedback: db.prepare('SELECT * FROM planner_feedback WHERE plan_id = ? AND member_id = ?'),
    feedbackFor: db.prepare('SELECT * FROM planner_feedback WHERE member_id = ? ORDER BY created_at DESC'),
    allFeedback: db.prepare('SELECT * FROM planner_feedback WHERE plan_id = ?'),
    putFeedback: db.prepare(`INSERT INTO planner_feedback (plan_id, member_id, outcome, verdict, reasons, memory, album_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plan_id, member_id) DO UPDATE SET outcome = excluded.outcome, verdict = excluded.verdict, reasons = excluded.reasons, memory = excluded.memory, album_id = excluded.album_id, created_at = excluded.created_at`),
    marks: db.prepare('SELECT place_id, mark, categories FROM planner_place_marks WHERE member_id = ?'),
    putMark: db.prepare(`INSERT INTO planner_place_marks (member_id, place_id, mark, categories, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(member_id, place_id) DO UPDATE SET mark = excluded.mark, categories = excluded.categories, created_at = excluded.created_at, before_hidden = NULL`),
    hideMark: db.prepare(`INSERT INTO planner_place_marks (member_id, place_id, mark, categories, created_at) VALUES (?, ?, 'never', ?, ?)
      ON CONFLICT(member_id, place_id) DO UPDATE SET before_hidden = CASE WHEN mark = 'never' THEN before_hidden ELSE mark END, mark = 'never', categories = excluded.categories`),
    unhideMark: db.prepare("UPDATE planner_place_marks SET mark = before_hidden, before_hidden = NULL WHERE member_id = ? AND place_id = ? AND mark = 'never' AND before_hidden IS NOT NULL"),
    dropHidden: db.prepare("DELETE FROM planner_place_marks WHERE member_id = ? AND place_id = ? AND mark = 'never'"),
    dropBeforeHidden: db.prepare('UPDATE planner_place_marks SET before_hidden = NULL WHERE member_id = ?'),
    dropMark: db.prepare('DELETE FROM planner_place_marks WHERE member_id = ? AND place_id = ?'),
    taste: db.prepare('SELECT * FROM planner_taste WHERE member_id = ?'),
    putTaste: db.prepare(`INSERT INTO planner_taste (member_id, explicit, learning, paused_until, reset_at, onboarded, temporary, updated_at)
      VALUES (@member_id, @explicit, @learning, @paused_until, @reset_at, @onboarded, @temporary, @updated_at)
      ON CONFLICT(member_id) DO UPDATE SET explicit = excluded.explicit, learning = excluded.learning, paused_until = excluded.paused_until,
        reset_at = excluded.reset_at, onboarded = excluded.onboarded, temporary = excluded.temporary, updated_at = excluded.updated_at`),
    topics: db.prepare('SELECT topic, pinned, forgotten_at, strength FROM planner_taste_topics WHERE member_id = ?'),
    putTopic: db.prepare(`INSERT INTO planner_taste_topics (member_id, topic, pinned, forgotten_at, strength) VALUES (@member_id, @topic, @pinned, @forgotten_at, @strength)
      ON CONFLICT(member_id, topic) DO UPDATE SET pinned = excluded.pinned, forgotten_at = excluded.forgotten_at, strength = excluded.strength`),
    clearTopics: db.prepare('UPDATE planner_taste_topics SET strength = NULL, pinned = 0 WHERE member_id = ? AND forgotten_at IS NULL'),
    signals: db.prepare('SELECT topic, kind, day FROM planner_signals WHERE member_id = ? AND day >= ?'),
    signal: db.prepare('INSERT OR IGNORE INTO planner_signals (member_id, topic, kind, day) VALUES (?, ?, ?, ?)'),
    clearSignals: db.prepare('DELETE FROM planner_signals WHERE member_id = ?'),
    clearTopicSignals: db.prepare('DELETE FROM planner_signals WHERE member_id = ? AND topic = ?'),
    pruneSignals: db.prepare('DELETE FROM planner_signals WHERE day < ?'),
  };

  return {
    q,
    json,
    settings(): PlannerSettings {
      const row = q.setting.get('settings') as { value: string } | undefined;
      return { ...DEFAULT_SETTINGS, ...json<Partial<PlannerSettings>>(row?.value, {}) };
    },
    saveSettings(s: PlannerSettings) {
      q.putSetting.run('settings', JSON.stringify(s));
    },
    mix(): { familiar: number; related: number; new: number } {
      const row = q.setting.get('mix') as { value: string } | undefined;
      return { familiar: 0, related: 0, new: 0, ...json(row?.value, {}) };
    },
    bumpMix(kind: 'familiar' | 'related' | 'new') {
      const m = this.mix();
      m[kind] += 1;
      // A rolling window: halve everything past 100 so the mix follows recent recommendations.
      if (m.familiar + m.related + m.new > 100) for (const k of ['familiar', 'related', 'new'] as const) m[k] = Math.floor(m[k] / 2);
      q.putSetting.run('mix', JSON.stringify(m));
    },
    plan(id: ID): PlanRow | undefined {
      return q.plan.get(id) as PlanRow | undefined;
    },
    plansFor(memberId: ID): PlanRow[] {
      return q.plansFor.all({ member: memberId }) as PlanRow[];
    },
    request(row: PlanRow): PlanRequest {
      return JSON.parse(row.request) as PlanRequest;
    },
    feedbackRows(memberId: ID): FeedbackRow[] {
      return q.feedbackFor.all(memberId) as FeedbackRow[];
    },
    tasteRow(memberId: ID): TasteRow | undefined {
      return q.taste.get(memberId) as TasteRow | undefined;
    },
    reasons(row: FeedbackRow): PlanFeedbackReason[] {
      return json<PlanFeedbackReason[]>(row.reasons, []);
    },
  };
}

export type PlannerStore = ReturnType<typeof plannerStore>;
