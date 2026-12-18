/** SQLite persistence for Ember: conversations, messages, prefs, briefings and job dedupe keys. */
import type Database from 'better-sqlite3';
import type {
  AssistantAction,
  AssistantPrefs,
  Briefing,
  BriefingKind,
  ChatMessage,
  Conversation,
  EmberMessageFlag,
  ID,
  IsoDate,
  SafeguardingConversation,
  SafeguardingMessage,
} from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { newId, nowIso } from '../../core/util.js';

export const assistantMigrations: Migration[] = [
  {
    id: 'assistant-001-init',
    sql: `
      CREATE TABLE assistant_conversations (
        id TEXT PRIMARY KEY,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        preview TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX assistant_conversations_member ON assistant_conversations (member_id, updated_at);

      CREATE TABLE assistant_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        conversation_id TEXT NOT NULL REFERENCES assistant_conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
        text TEXT NOT NULL,
        actions TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL
      );
      CREATE INDEX assistant_messages_conversation ON assistant_messages (conversation_id, seq);

      CREATE TABLE assistant_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        prefs TEXT NOT NULL
      );

      CREATE TABLE assistant_briefings (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        headline TEXT NOT NULL,
        generated_by TEXT NOT NULL,
        local_date TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX assistant_briefings_member ON assistant_briefings (member_id, seq);

      -- One row per thing a background job has already done (a scheduled briefing, a nudge).
      CREATE TABLE assistant_job_keys (
        key TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        member_id TEXT,
        local_date TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX assistant_job_keys_lookup ON assistant_job_keys (kind, member_id, local_date);
    `,
  },
  {
    // Safeguarding: a child's deleted chat is hidden from them but kept for admins until the
    // retention period, and messages Ember held back carry the reason with them.
    id: 'assistant-003-safeguarding',
    sql: `
      ALTER TABLE assistant_conversations ADD COLUMN hidden_at TEXT;
      ALTER TABLE assistant_messages ADD COLUMN flag TEXT;
    `,
  },
];

export const DEFAULT_PREFS: AssistantPrefs = {
  morningBriefing: true,
  morningTime: '07:15',
  eveningBriefing: false,
  eveningTime: '19:30',
  weeklyPreview: true,
  proactiveNudges: true,
};

interface ConversationRow {
  id: string;
  member_id: string;
  title: string;
  preview: string;
  updated_at: string;
}
interface MessageRow {
  id: string;
  conversation_id: string;
  role: 'user' | 'assistant';
  text: string;
  actions: string;
  created_at: string;
  flag?: string | null;
}
interface SafeguardingRow extends ConversationRow {
  hidden_at: string | null;
  flagged: number;
}
interface BriefingRow {
  id: string;
  kind: BriefingKind;
  member_id: string | null;
  text: string;
  headline: string;
  generated_by: 'rules' | 'ai';
  created_at: string;
  local_date: string;
}

const toConversation = (r: ConversationRow): Conversation => ({ id: r.id, title: r.title, preview: r.preview, updatedAt: r.updated_at });

function parseActions(raw: string): AssistantAction[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AssistantAction[]) : [];
  } catch {
    return [];
  }
}

const toMessage = (r: MessageRow): ChatMessage => ({
  id: r.id,
  conversationId: r.conversation_id,
  role: r.role,
  text: r.text,
  actions: parseActions(r.actions),
  createdAt: r.created_at,
});

const toSafeguarding = (r: SafeguardingRow): SafeguardingConversation & { memberId: ID } => ({
  ...toConversation(r),
  memberId: r.member_id,
  hiddenByChild: r.hidden_at !== null,
  flagged: r.flagged,
});

const toBriefing = (r: BriefingRow): Briefing => ({
  id: r.id,
  kind: r.kind,
  memberId: r.member_id,
  text: r.text,
  headline: r.headline,
  generatedBy: r.generated_by,
  createdAt: r.created_at,
});

export type JobKeyKind = 'briefing' | 'nudge';

export interface AssistantStore {
  listConversations(memberId: ID): Conversation[];
  /** The conversation, only if it belongs to `memberId`. */
  getConversation(id: ID, memberId: ID): Conversation | null;
  createConversation(memberId: ID, title: string, preview: string): Conversation;
  touchConversation(id: ID, preview: string): void;
  /** Delete one of `memberId`'s conversations; with `keep`, hide it from them instead (children: safeguarding). */
  deleteConversation(id: ID, memberId: ID, keep?: boolean): boolean;
  /** Mark why Ember held a message back. */
  flagMessage(messageId: ID, flag: EmberMessageFlag): void;
  /** Every conversation of these members, hidden ones included, newest first (admins: safeguarding). */
  safeguardingList(memberIds: ID[]): (SafeguardingConversation & { memberId: ID })[];
  /** One conversation, hidden or not, whoever it belongs to (admins: safeguarding). */
  safeguardingGet(id: ID): (SafeguardingConversation & { memberId: ID }) | null;
  /** Every message of a conversation with its flag. */
  flaggedMessages(conversationId: ID): SafeguardingMessage[];
  messages(conversationId: ID): ChatMessage[];
  /** The most recent `limit` messages, oldest first. */
  recentMessages(conversationId: ID, limit: number): ChatMessage[];
  addMessage(conversationId: ID, role: 'user' | 'assistant', text: string, actions?: AssistantAction[]): ChatMessage;

  getPrefs(memberId: ID): AssistantPrefs;
  setPrefs(memberId: ID, prefs: AssistantPrefs): AssistantPrefs;

  addBriefing(input: Omit<Briefing, 'id' | 'createdAt'> & { localDate: IsoDate }): Briefing;
  latestBriefing(memberId: ID | null): (Briefing & { localDate: IsoDate }) | null;

  /** Atomically record that a job did something. False when the key was already taken. */
  releaseBriefing(key: string): void;
  claim(key: string, kind: JobKeyKind, memberId: ID | null, localDate: IsoDate): boolean;
  countClaims(kind: JobKeyKind, memberId: ID | null, localDate: IsoDate): number;
  /** Drop briefings and job keys from before `beforeDate`. */
  prune(beforeDate: IsoDate): void;
}

export function createStore(db: Database.Database): AssistantStore {
  const q = {
    listConversations: db.prepare(
      'SELECT id, member_id, title, preview, updated_at FROM assistant_conversations WHERE member_id = ? AND hidden_at IS NULL ORDER BY updated_at DESC, rowid DESC LIMIT 200',
    ),
    getConversation: db.prepare(
      'SELECT id, member_id, title, preview, updated_at FROM assistant_conversations WHERE id = ? AND member_id = ? AND hidden_at IS NULL',
    ),
    insertConversation: db.prepare(
      'INSERT INTO assistant_conversations (id, member_id, title, preview, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    touchConversation: db.prepare('UPDATE assistant_conversations SET preview = ?, updated_at = ? WHERE id = ?'),
    deleteConversation: db.prepare('DELETE FROM assistant_conversations WHERE id = ? AND member_id = ?'),
    hideConversation: db.prepare('UPDATE assistant_conversations SET hidden_at = ? WHERE id = ? AND member_id = ? AND hidden_at IS NULL'),
    flagMessage: db.prepare('UPDATE assistant_messages SET flag = ? WHERE id = ?'),
    safeguardingGet: db.prepare(
      `SELECT c.id, c.member_id, c.title, c.preview, c.updated_at, c.hidden_at,
        (SELECT COUNT(*) FROM assistant_messages m WHERE m.conversation_id = c.id AND m.flag IS NOT NULL) AS flagged
       FROM assistant_conversations c WHERE c.id = ?`,
    ),
    flaggedMessages: db.prepare(
      'SELECT id, conversation_id, role, text, actions, created_at, flag FROM assistant_messages WHERE conversation_id = ? ORDER BY seq',
    ),
    messages: db.prepare(
      'SELECT id, conversation_id, role, text, actions, created_at FROM assistant_messages WHERE conversation_id = ? ORDER BY seq',
    ),
    recentMessages: db.prepare(
      'SELECT id, conversation_id, role, text, actions, created_at FROM assistant_messages WHERE conversation_id = ? ORDER BY seq DESC LIMIT ?',
    ),
    insertMessage: db.prepare(
      'INSERT INTO assistant_messages (id, conversation_id, role, text, actions, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    getPrefs: db.prepare('SELECT prefs FROM assistant_prefs WHERE member_id = ?'),
    setPrefs: db.prepare(
      'INSERT INTO assistant_prefs (member_id, prefs) VALUES (?, ?) ON CONFLICT(member_id) DO UPDATE SET prefs = excluded.prefs',
    ),
    insertBriefing: db.prepare(
      'INSERT INTO assistant_briefings (id, kind, member_id, text, headline, generated_by, local_date, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ),
    latestForMember: db.prepare(
      'SELECT id, kind, member_id, text, headline, generated_by, created_at, local_date FROM assistant_briefings WHERE member_id = ? ORDER BY seq DESC LIMIT 1',
    ),
    latestHousehold: db.prepare(
      'SELECT id, kind, member_id, text, headline, generated_by, created_at, local_date FROM assistant_briefings WHERE member_id IS NULL ORDER BY seq DESC LIMIT 1',
    ),
    releaseBriefing: db.prepare("DELETE FROM assistant_job_keys WHERE key = ? AND kind = 'briefing'"),
    claim: db.prepare('INSERT OR IGNORE INTO assistant_job_keys (key, kind, member_id, local_date, created_at) VALUES (?, ?, ?, ?, ?)'),
    countClaims: db.prepare(
      'SELECT COUNT(*) AS n FROM assistant_job_keys WHERE kind = ? AND member_id IS ? AND local_date = ?',
    ),
    pruneBriefings: db.prepare('DELETE FROM assistant_briefings WHERE local_date < ?'),
    pruneKeys: db.prepare('DELETE FROM assistant_job_keys WHERE local_date < ?'),
  };

  return {
    listConversations: (memberId) => (q.listConversations.all(memberId) as ConversationRow[]).map(toConversation),
    getConversation(id, memberId) {
      const row = q.getConversation.get(id, memberId) as ConversationRow | undefined;
      return row ? toConversation(row) : null;
    },
    createConversation(memberId, title, preview) {
      const id = newId();
      const now = nowIso();
      q.insertConversation.run(id, memberId, title, preview, now, now);
      return { id, title, preview, updatedAt: now };
    },
    touchConversation(id, preview) {
      q.touchConversation.run(preview, nowIso(), id);
    },
    deleteConversation: (id, memberId, keep = false) =>
      (keep ? q.hideConversation.run(nowIso(), id, memberId) : q.deleteConversation.run(id, memberId)).changes > 0,
    flagMessage(messageId, flag) {
      q.flagMessage.run(flag, messageId);
    },
    safeguardingList(memberIds) {
      if (!memberIds.length) return [];
      const rows = db
        .prepare(
          `SELECT c.id, c.member_id, c.title, c.preview, c.updated_at, c.hidden_at,
            (SELECT COUNT(*) FROM assistant_messages m WHERE m.conversation_id = c.id AND m.flag IS NOT NULL) AS flagged
           FROM assistant_conversations c WHERE c.member_id IN (${memberIds.map(() => '?').join(', ')})
           ORDER BY c.updated_at DESC, c.rowid DESC LIMIT 500`,
        )
        .all(...memberIds) as SafeguardingRow[];
      return rows.map(toSafeguarding);
    },
    safeguardingGet(id) {
      const row = q.safeguardingGet.get(id) as SafeguardingRow | undefined;
      return row ? toSafeguarding(row) : null;
    },
    flaggedMessages: (conversationId) =>
      (q.flaggedMessages.all(conversationId) as MessageRow[]).map((r) => ({ ...toMessage(r), flag: (r.flag ?? null) as EmberMessageFlag | null })),
    messages: (conversationId) => (q.messages.all(conversationId) as MessageRow[]).map(toMessage),
    recentMessages: (conversationId, limit) => (q.recentMessages.all(conversationId, limit) as MessageRow[]).reverse().map(toMessage),
    addMessage(conversationId, role, text, actions = []) {
      const message: ChatMessage = { id: newId(), conversationId, role, text, actions, createdAt: nowIso() };
      q.insertMessage.run(message.id, conversationId, role, text, JSON.stringify(actions), message.createdAt);
      return message;
    },

    getPrefs(memberId) {
      const row = q.getPrefs.get(memberId) as { prefs: string } | undefined;
      if (!row) return { ...DEFAULT_PREFS };
      try {
        return { ...DEFAULT_PREFS, ...(JSON.parse(row.prefs) as Partial<AssistantPrefs>) };
      } catch {
        return { ...DEFAULT_PREFS };
      }
    },
    setPrefs(memberId, prefs) {
      q.setPrefs.run(memberId, JSON.stringify(prefs));
      return prefs;
    },

    addBriefing(input) {
      const briefing: Briefing = {
        id: newId(),
        kind: input.kind,
        memberId: input.memberId,
        text: input.text,
        headline: input.headline,
        generatedBy: input.generatedBy,
        createdAt: nowIso(),
      };
      q.insertBriefing.run(
        briefing.id,
        briefing.kind,
        briefing.memberId,
        briefing.text,
        briefing.headline,
        briefing.generatedBy,
        input.localDate,
        briefing.createdAt,
      );
      return briefing;
    },
    latestBriefing(memberId) {
      const row = (memberId === null ? q.latestHousehold.get() : q.latestForMember.get(memberId)) as BriefingRow | undefined;
      return row ? { ...toBriefing(row), localDate: row.local_date } : null;
    },

    releaseBriefing: (key) => { q.releaseBriefing.run(key); },
    claim: (key, kind, memberId, localDate) => q.claim.run(key, kind, memberId, localDate, nowIso()).changes > 0,
    countClaims: (kind, memberId, localDate) => (q.countClaims.get(kind, memberId, localDate) as { n: number }).n,
    prune(beforeDate) {
      q.pruneBriefings.run(beforeDate);
      q.pruneKeys.run(beforeDate);
    },
  };
}
