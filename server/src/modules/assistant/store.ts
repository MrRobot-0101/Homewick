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
  {
    // Messages Ember held back, and its fixed replies to them, are never part of what an AI is sent. For chats already
    // kept, the reply to a held message is the one straight after it.
    id: 'assistant-004-unsent',
    sql: `
      ALTER TABLE assistant_messages ADD COLUMN unsent INTEGER NOT NULL DEFAULT 0;
      UPDATE assistant_messages SET unsent = 1 WHERE role = 'user' AND flag IN ('blocked', 'support', 'moderation');
      UPDATE assistant_messages SET unsent = 1 WHERE role = 'assistant' AND (
        SELECT p.unsent FROM assistant_messages p
         WHERE p.conversation_id = assistant_messages.conversation_id AND p.seq < assistant_messages.seq
         ORDER BY p.seq DESC LIMIT 1
      ) = 1;
    `,
  },
  {
    // Whether a message may go to a cloud provider without another look: the moderation service passed it, or it has
    // been sent to one already. Kept chats start unmarked, so with moderation on they are checked before they go.
    id: 'assistant-005-cleared',
    sql: `ALTER TABLE assistant_messages ADD COLUMN cleared INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Answers Homewick put together from the household's own records (built-in answers, what a confirmed action did):
    // when they go back to an AI they are data, not Ember's own words.
    id: 'assistant-006-composed',
    sql: `ALTER TABLE assistant_messages ADD COLUMN composed INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // Replies written with no household text in front of their author. Kept chats start unmarked, so their replies
    // count as holding some.
    id: 'assistant-007-bare',
    sql: `ALTER TABLE assistant_messages ADD COLUMN bare INTEGER NOT NULL DEFAULT 0;`,
  },
  {
    // What a reply was written from, so it is left out once Ember may no longer be told that. Null when not noted.
    id: 'assistant-009-drew',
    sql: `ALTER TABLE assistant_messages ADD COLUMN drew TEXT;`,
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
  cleared?: number;
  composed?: number;
  bare?: number;
  unsent?: number;
  drew?: string | null;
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

/** A message as it is read back to be sent to an AI. */
/** What a reply was written from: the tools whose records it could hold, and whose allergies and diets. */
export interface Drew {
  tools: string[];
  diet: ID[];
}

export interface HistoryMessage extends ChatMessage {
  /** Null: not noted (a built-in answer, or a reply with nothing stored about it). */
  drew: Drew | null;
  /** It may go to a cloud provider without being checked again. */
  cleared: boolean;
  /** Put together by Homewick from household records, not written by a model. */
  composed: boolean;
  /** A reply that holds no household text. */
  bare: boolean;
  /** Answered without the moderation check, and not yet passed by it. */
  waiting: boolean;
}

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
  /** Keep a message out of what an AI is sent (or let it back in). The person and safeguarding still see it. */
  setUnsent(messageId: ID, unsent: boolean): void;
  /** The message was answered without the moderation check: it is sent only once that has passed it. */
  setWaiting(messageId: ID): void;
  /** The reply was written with no household text in front of its author. */
  setBare(messageId: ID): void;
  setDrew(messageId: ID, drew: Drew): void;
  /** The message has passed moderation, or has been sent to a cloud provider. */
  setCleared(messageId: ID): void;
  /**
   * These members' conversations, hidden ones included, newest first (admins: safeguarding): for each, the newest
   * ones and every one with a marked message.
   */
  safeguardingList(memberIds: ID[]): (SafeguardingConversation & { memberId: ID })[];
  /** One conversation, hidden or not, whoever it belongs to (admins: safeguarding). */
  safeguardingGet(id: ID): (SafeguardingConversation & { memberId: ID }) | null;
  /** Every message of a conversation with its flag. */
  flaggedMessages(conversationId: ID): SafeguardingMessage[];
  messages(conversationId: ID): ChatMessage[];
  /** The most recent `limit` messages an AI may be sent, or may be once checked (`waiting`), oldest first. */
  recentMessages(conversationId: ID, limit: number): HistoryMessage[];
  addMessage(conversationId: ID, role: 'user' | 'assistant', text: string, actions?: AssistantAction[], composed?: boolean): ChatMessage;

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

/** How many of each child's newest conversations the safeguarding list holds. Marked ones are listed however old. */
const LISTED_PER_CHILD = 500;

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
    setUnsent: db.prepare('UPDATE assistant_messages SET unsent = ? WHERE id = ?'),
    setCleared: db.prepare('UPDATE assistant_messages SET cleared = 1 WHERE id = ?'),
    setWaiting: db.prepare('UPDATE assistant_messages SET unsent = 2 WHERE id = ?'),
    setBare: db.prepare('UPDATE assistant_messages SET bare = 1 WHERE id = ?'),
    setDrew: db.prepare('UPDATE assistant_messages SET drew = ? WHERE id = ?'),
    safeguardingList: db.prepare(
      `SELECT c.id, c.member_id, c.title, c.preview, c.updated_at, c.hidden_at,
        (SELECT COUNT(*) FROM assistant_messages m WHERE m.conversation_id = c.id AND m.flag IS NOT NULL) AS flagged
       FROM assistant_conversations c
       WHERE c.member_id = ?
         AND (flagged > 0 OR c.id IN (SELECT id FROM assistant_conversations WHERE member_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?))
       ORDER BY c.updated_at DESC, c.rowid DESC`,
    ),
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
      // unsent: 0 sent to an AI, 1 never, 2 once the moderation service has passed it.
      'SELECT id, conversation_id, role, text, actions, created_at, cleared, composed, bare, unsent, drew FROM assistant_messages WHERE conversation_id = ? AND unsent IN (0, 2) ORDER BY seq DESC LIMIT ?',
    ),
    insertMessage: db.prepare(
      'INSERT INTO assistant_messages (id, conversation_id, role, text, actions, created_at, composed) VALUES (?, ?, ?, ?, ?, ?, ?)',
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
    setUnsent(messageId, unsent) {
      q.setUnsent.run(unsent ? 1 : 0, messageId);
    },
    setCleared(messageId) {
      q.setCleared.run(messageId);
    },
    setWaiting(messageId) {
      q.setWaiting.run(messageId);
    },
    setBare(messageId) {
      q.setBare.run(messageId);
    },
    setDrew(messageId, drew) {
      q.setDrew.run(JSON.stringify(drew), messageId);
    },
    safeguardingList(memberIds) {
      if (!memberIds.length) return [];
      // Each child has their own share of the list.
      const rows = memberIds.flatMap((memberId) => q.safeguardingList.all(memberId, memberId, LISTED_PER_CHILD) as SafeguardingRow[]);
      return rows.map(toSafeguarding);
    },
    safeguardingGet(id) {
      const row = q.safeguardingGet.get(id) as SafeguardingRow | undefined;
      return row ? toSafeguarding(row) : null;
    },
    flaggedMessages: (conversationId) =>
      (q.flaggedMessages.all(conversationId) as MessageRow[]).map((r) => ({ ...toMessage(r), flag: (r.flag ?? null) as EmberMessageFlag | null })),
    messages: (conversationId) => (q.messages.all(conversationId) as MessageRow[]).map(toMessage),
    recentMessages: (conversationId, limit) =>
      (q.recentMessages.all(conversationId, limit) as MessageRow[]).reverse().map((r) => ({ ...toMessage(r), cleared: r.cleared === 1, composed: r.composed === 1, bare: r.bare === 1, waiting: r.unsent === 2, drew: r.drew ? (JSON.parse(r.drew) as Drew) : null })),
    addMessage(conversationId, role, text, actions = [], composed = false) {
      const message: ChatMessage = { id: newId(), conversationId, role, text, actions, createdAt: nowIso() };
      q.insertMessage.run(message.id, conversationId, role, text, JSON.stringify(actions), message.createdAt, composed ? 1 : 0);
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
