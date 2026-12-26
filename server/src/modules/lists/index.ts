import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { ID, List, ListItem, ListItemBase, ListType, ListWithItems } from '@homewick/shared';
import type { HomewickModule } from '../../core/types.js';
import { editConflict } from '../../core/conflicts.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { badRequest, forbidden, localDate, newId, notFound, nowIso, parse } from '../../core/util.js';
import { aisleFor } from './aisles.js';
import { createAddNotifier } from './notifier.js';
import { MAX_QUANTITY_LENGTH, mergeQuantity, parseQuantity } from './quantity.js';
import { textKey, tidy, words } from './text.js';
import { listsPlatform } from './platform.js';

/* ───────────────────────────── Storage ───────────────────────────── */

interface ListRow {
  id: string;
  name: string;
  type: ListType;
  icon: string;
  color: string;
  sort_order: number;
  archived: number;
  created_at: string;
  item_count: number;
  open_count: number;
}

interface ItemRow {
  id: string;
  list_id: string;
  text: string;
  /** Plural/case-insensitive identity of `text`, for merging duplicates. */
  text_key: string;
  quantity: string;
  section: string;
  /** 1 when `section` was worked out from the aisle map rather than chosen. */
  section_auto: number;
  notes: string;
  done: number;
  done_by: string | null;
  done_at: string | null;
  assignee_id: string | null;
  due_date: string | null;
  sort_order: number;
  created_by: string | null;
  created_at: string;
}

interface HistoryRow {
  text_key: string;
  text: string;
  uses: number;
  last_used_at: string;
}

const toList = (r: ListRow): List => ({
  id: r.id,
  name: r.name,
  type: r.type,
  icon: r.icon,
  color: r.color,
  sortOrder: r.sort_order,
  archived: Boolean(r.archived),
  itemCount: r.item_count,
  openCount: r.open_count,
  createdAt: r.created_at,
});

const toItem = (r: ItemRow): ListItem => ({
  id: r.id,
  listId: r.list_id,
  text: r.text,
  quantity: r.quantity,
  section: r.section,
  notes: r.notes,
  done: Boolean(r.done),
  doneBy: r.done_by,
  doneAt: r.done_at,
  assigneeId: r.assignee_id,
  dueDate: r.due_date,
  sortOrder: r.sort_order,
  createdBy: r.created_by,
  createdAt: r.created_at,
});

const onWall = (req: FastifyRequest): boolean => req.auth?.role === 'display';
/** Visitors may be near a wall display, which never shows an item's notes: it is never sent them. */
const forViewer = (req: FastifyRequest, item: ListItem): ListItem => (onWall(req) && item.notes ? { ...item, notes: '' } : item);

/* ───────────────────────────── Defaults ───────────────────────────── */

const TYPE_DEFAULTS: Record<ListType, { icon: string; color: string }> = {
  shopping: { icon: '🛒', color: '#3E8E5A' },
  todo: { icon: '✅', color: '#4A6FC4' },
  custom: { icon: '📝', color: '#C2912B' },
};
/** Custom lists cycle through these so several of them are easy to tell apart. */
const CUSTOM_COLORS = ['#C2912B', '#8A5CB8', '#2F7F86', '#C74B7A', '#D9603B', '#7A6A58'];

const MAX_SUGGESTIONS = 12;

/* Far more than a household uses; lists, their items and their history are read whole. */
const MAX_LISTS = 200;
const MAX_ITEMS_PER_LIST = 5000;
/** Remembered names per list, for suggestions: the least recently used go first. */
const MAX_HISTORY_PER_LIST = 1000;

/* "Kate gave you a job" is a push each time: this many to one person from one sender in a while, then none. */
const JOB_NOTICE_WINDOW_MS = 10 * 60_000;
const JOB_NOTICES_PER_MEMBER = 10;
/** A wall display does not say who is at it. */
const JOB_NOTICES_PER_WALL = 5;

/* ───────────────────────────── Validation ───────────────────────────── */

const isRealDate = (s: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const sortOrderSchema = z.number().finite().min(-1e9).max(1e9);

const listSchema = z.object({
  name: z.string().trim().min(1, 'Give the list a name').max(60),
  type: z.enum(['todo', 'shopping', 'custom']).optional(),
  icon: z.string().trim().min(1).max(16).optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a hex value like #3E8E5A')
    .optional(),
  sortOrder: sortOrderSchema.optional(),
  archived: z.boolean().optional(),
});

const itemSchema = z.object({
  text: z.string().trim().min(1, 'Say what to add').max(200),
  // Clients occasionally send a bare number for "2".
  quantity: z.preprocess((v) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : v), z.string().trim().max(MAX_QUANTITY_LENGTH)).optional(),
  section: z.string().trim().max(60).optional(),
  notes: z.string().trim().max(2000).optional(),
  done: z.boolean().optional(),
  assigneeId: z.string().min(1).nullable().optional(),
  dueDate: z.string().refine(isRealDate, 'Due date must be a real date like 2026-12-24').nullable().optional(),
  sortOrder: sortOrderSchema.optional(),
});

/**
 * What the item looked like when the person made an edit (sent by the offline outbox). When given, a field
 * someone else has changed since is not overwritten: the whole edit answers 409 `edit_conflict` instead.
 */
const baseSchema = z
  .object({
    text: z.string().max(200),
    quantity: z.string().max(MAX_QUANTITY_LENGTH),
    section: z.string().max(60),
    notes: z.string().max(2000),
    assigneeId: z.string().nullable(),
    dueDate: z.string().nullable(),
  })
  .partial();
const patchSchema = itemSchema.partial().extend({ base: baseSchema.optional() });
/** Fields an edit can clash on. Ticking and order are commutative: the latest simply applies. */
const CONFLICT_FIELDS = ['text', 'quantity', 'section', 'notes', 'assigneeId', 'dueDate'] as const satisfies readonly (keyof ListItemBase)[];

const reorderSchema = z.object({ itemIds: z.array(z.string().min(1)).max(5000) });

const flag = (value: unknown): boolean => ['1', 'true', 'yes'].includes(String(value ?? '').toLowerCase());

/* ───────────────────────────── Module ───────────────────────────── */

const mod: HomewickModule = {
  name: 'lists',
  migrations: [
    {
      id: 'lists-001-init',
      sql: `
        CREATE TABLE lists (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'custom',
          icon TEXT NOT NULL,
          color TEXT NOT NULL,
          sort_order REAL NOT NULL DEFAULT 0,
          archived INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE TABLE list_items (
          id TEXT PRIMARY KEY,
          list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
          text TEXT NOT NULL,
          text_key TEXT NOT NULL,
          quantity TEXT NOT NULL DEFAULT '',
          section TEXT NOT NULL DEFAULT '',
          section_auto INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          done INTEGER NOT NULL DEFAULT 0,
          done_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          done_at TEXT,
          assignee_id TEXT REFERENCES members(id) ON DELETE SET NULL,
          due_date TEXT,
          sort_order REAL NOT NULL DEFAULT 0,
          created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX list_items_by_list ON list_items (list_id, sort_order);
        CREATE INDEX list_items_by_key ON list_items (list_id, text_key);
        -- What has ever been put on a list, so things that were bought and cleared can be suggested again.
        CREATE TABLE list_item_history (
          list_id TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
          text_key TEXT NOT NULL,
          text TEXT NOT NULL,
          uses INTEGER NOT NULL DEFAULT 1,
          last_used_at TEXT NOT NULL,
          PRIMARY KEY (list_id, text_key)
        );
      `,
    },
    {
      // Runs once ever, so a family that deletes these does not get them back.
      id: 'lists-002-seed',
      sql: `
        INSERT INTO lists (id, name, type, icon, color, sort_order, archived, created_at) VALUES
          (lower(hex(randomblob(7))), 'Shopping', 'shopping', '🛒', '#3E8E5A', 0, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
          (lower(hex(randomblob(7))), 'To-do', 'todo', '✅', '#4A6FC4', 1, 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
      `,
    },
    {
      // Item counts per list, and to-dos given to someone with a due date, without reading every ticked item ever.
      id: 'lists-003-indexes',
      sql: `
        CREATE INDEX IF NOT EXISTS list_items_open ON list_items (list_id, done);
        CREATE INDEX IF NOT EXISTS list_items_assigned_due ON list_items (due_date) WHERE done = 0 AND assignee_id IS NOT NULL;
      `,
    },
  ],

  register(app) {
    const db = app.db;
    const LIST_SELECT = `
      SELECT l.*,
        (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id) AS item_count,
        (SELECT COUNT(*) FROM list_items i WHERE i.list_id = l.id AND i.done = 0) AS open_count
      FROM lists l`;
    const q = {
      lists: db.prepare(`${LIST_SELECT} ORDER BY l.sort_order, l.created_at, l.rowid`),
      list: db.prepare(`${LIST_SELECT} WHERE l.id = ?`),
      insertList: db.prepare(
        'INSERT INTO lists (id, name, type, icon, color, sort_order, archived, created_at) VALUES (@id, @name, @type, @icon, @color, @sort_order, @archived, @created_at)',
      ),
      updateList: db.prepare(
        'UPDATE lists SET name = @name, type = @type, icon = @icon, color = @color, sort_order = @sort_order, archived = @archived WHERE id = @id',
      ),
      deleteList: db.prepare('DELETE FROM lists WHERE id = ?'),
      listStats: db.prepare(`SELECT COUNT(*) AS n, MAX(sort_order) AS max, SUM(type = 'custom') AS custom FROM lists`),

      items: db.prepare('SELECT * FROM list_items WHERE list_id = ? ORDER BY sort_order, created_at, rowid'),
      item: db.prepare('SELECT * FROM list_items WHERE id = ? AND list_id = ?'),
      openTwin: db.prepare('SELECT * FROM list_items WHERE list_id = ? AND text_key = ? AND done = 0 ORDER BY sort_order, created_at, rowid LIMIT 1'),
      lastOpen: db.prepare('SELECT MAX(sort_order) AS max FROM list_items WHERE list_id = ? AND done = 0'),
      insertItem: db.prepare(
        `INSERT INTO list_items (id, list_id, text, text_key, quantity, section, section_auto, notes, done, done_by, done_at, assignee_id, due_date, sort_order, created_by, created_at)
         VALUES (@id, @list_id, @text, @text_key, @quantity, @section, @section_auto, @notes, @done, @done_by, @done_at, @assignee_id, @due_date, @sort_order, @created_by, @created_at)`,
      ),
      updateItem: db.prepare(
        `UPDATE list_items SET text = @text, text_key = @text_key, quantity = @quantity, section = @section, section_auto = @section_auto, notes = @notes,
           done = @done, done_by = @done_by, done_at = @done_at, assignee_id = @assignee_id, due_date = @due_date, sort_order = @sort_order
         WHERE id = @id`,
      ),
      deleteItem: db.prepare('DELETE FROM list_items WHERE id = ?'),
      doneItems: db.prepare('SELECT * FROM list_items WHERE list_id = ? AND done = 1 ORDER BY sort_order, created_at, rowid'),
      clearDone: db.prepare('DELETE FROM list_items WHERE list_id = ? AND done = 1'),
      setItemOrder: db.prepare('UPDATE list_items SET sort_order = ? WHERE id = ?'),

      remember: db.prepare(
        `INSERT INTO list_item_history (list_id, text_key, text, uses, last_used_at) VALUES (?, ?, ?, 1, ?)
         ON CONFLICT (list_id, text_key) DO UPDATE SET uses = uses + 1, text = excluded.text, last_used_at = excluded.last_used_at`,
      ),
      history: db.prepare(`SELECT text_key, text, uses, last_used_at FROM list_item_history WHERE list_id = ? ORDER BY last_used_at DESC LIMIT ${MAX_HISTORY_PER_LIST}`),
      forgetOldest: db.prepare(
        `DELETE FROM list_item_history WHERE rowid IN
           (SELECT rowid FROM list_item_history WHERE list_id = ? ORDER BY last_used_at DESC, rowid DESC LIMIT -1 OFFSET ${MAX_HISTORY_PER_LIST})`,
      ),
      itemCount: db.prepare('SELECT COUNT(*) AS n FROM list_items WHERE list_id = ?'),
      hasDatedJobs: db.prepare('SELECT 1 FROM list_items WHERE list_id = ? AND done = 0 AND assignee_id IS NOT NULL AND due_date IS NOT NULL LIMIT 1'),
      memberExists: db.prepare('SELECT 1 FROM members WHERE id = ?'),
    };

    /* ─────────────── Helpers ─────────────── */

    const listRow = (id: string): ListRow => {
      const row = q.list.get(id) as ListRow | undefined;
      if (!row) throw notFound('No such list');
      return row;
    };
    const itemRow = (listId: string, itemId: string): ItemRow => {
      const row = q.item.get(itemId, listId) as ItemRow | undefined;
      if (!row) throw notFound('No such item on this list');
      return row;
    };
    const itemsOf = (listId: string): ListItem[] => (q.items.all(listId) as ItemRow[]).map(toItem);
    const withItems = (row: ListRow): ListWithItems => ({ ...toList(row), items: itemsOf(row.id) });

    const checkAssignee = (id: ID | null | undefined): void => {
      if (id && !q.memberExists.get(id)) throw badRequest('assigneeId: no such family member');
    };

    const changed = () => app.bus.publish('lists');
    const remember = (listId: string, key: string, text: string, now: string): void => {
      q.remember.run(listId, key, text, now);
      q.forgetOldest.run(listId);
    };
    /** A job with someone's name and a date on it shows on Today's "Coming up": refresh that too. */
    const agendaTouched = (...rows: (ItemRow | undefined)[]) => {
      if (rows.some((r) => r?.assignee_id && r.due_date)) app.bus.publish('agenda');
    };
    const platform = listsPlatform(app);

    const notifier = createAddNotifier(app);
    app.addHook('onClose', async () => notifier.cancel());

    /** Tell the rest of the family (batched) that a signed-in member put something on a list. */
    const announce = (memberId: ID | null, item: ItemRow): void => {
      if (memberId && !item.done) notifier.added(item.list_id, memberId, { id: item.id, text: item.text });
    };

    /** When each sender's recent job notices to each person went. */
    const jobNotices = new Map<string, number[]>();
    const mayTell = (actorId: ID | null, to: ID): boolean => {
      const now = Date.now();
      const key = `${actorId ?? 'wall'}:${to}`;
      const recent = (jobNotices.get(key) ?? []).filter((at) => now - at < JOB_NOTICE_WINDOW_MS);
      const allowed = recent.length < (actorId ? JOB_NOTICES_PER_MEMBER : JOB_NOTICES_PER_WALL);
      if (allowed) recent.push(now);
      jobNotices.set(key, recent);
      return allowed;
    };

    /** "Kate gave you a job": tell the person a to-do was just given to (never the person who gave it). */
    const tellAssignee = (actorId: ID | null, list: ListRow, item: ItemRow): void => {
      const to = item.assignee_id;
      if (!to || to === actorId || item.done || list.type === 'shopping') return;
      try {
        const notify = app.services.notify;
        if (!notify || !mayTell(actorId, to)) return;
        const who = actorId ? app.listMembers().find((m) => m.id === actorId)?.name : undefined;
        const due = item.due_date ? ` · due ${dueWords(item.due_date)}` : '';
        const sent = notify.send({
          kind: 'list',
          title: `${who ?? 'Someone'} gave you a job: ${item.text}`,
          body: `On ${list.name}${due}`,
          url: `/lists/${list.id}`,
          memberIds: [to],
          // Ticked off by anyone, deleted or handed to someone else: it goes (see the "list-item" handler below).
          about: { type: 'list-item', id: item.id },
        });
        Promise.resolve(sent).catch((err) => app.log.warn({ err }, 'list job notification failed'));
      } catch (err) {
        app.log.warn({ err }, 'list job notification failed');
      }
    };
    const dueWords = (date: string): string => {
      const today = localDate(app.settings.get().timezone);
      const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
      if (days === 0) return 'today';
      if (days === 1) return 'tomorrow';
      return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));
    };

    /* To-dos given to someone with a due date: on Today ("Coming up") and a reminder on the day, for them. */
    // At most 200 each, so one person's backlog never crowds out anybody else's jobs.
    const jobsDue = db.prepare(
      `SELECT id, text, due_date, assignee_id, list_id, list_name FROM (
         SELECT i.id, i.text, i.due_date, i.assignee_id, l.id AS list_id, l.name AS list_name,
                ROW_NUMBER() OVER (PARTITION BY i.assignee_id ORDER BY i.due_date) AS theirs
           FROM list_items i JOIN lists l ON l.id = i.list_id
          WHERE i.done = 0 AND i.assignee_id IS NOT NULL AND i.due_date IS NOT NULL AND i.due_date <= ? AND l.archived = 0 AND l.type != 'shopping'
       ) WHERE theirs <= 200 ORDER BY due_date`,
    );
    app.registry?.agenda('lists', (from, to) => {
      const today = localDate(app.settings.get().timezone);
      const names = new Map(app.listMembers().map((m) => [m.id, m.name]));
      return (jobsDue.all(to) as { id: string; text: string; due_date: string; assignee_id: string; list_id: string; list_name: string }[])
        .filter((r) => names.has(r.assignee_id))
        .map((r) => {
          const late = r.due_date < today;
          return {
            id: `job-${r.id}`,
            module: 'lists',
            date: r.due_date,
            // Still to do after its day: it stays on Today until it is ticked off.
            endDate: late ? (today > from ? today : from) : null,
            time: null,
            title: r.text,
            detail: `${names.get(r.assignee_id)}’s job${late ? ' · overdue' : ''} · ${r.list_name}`,
            icon: '✅',
            url: `/lists/${r.list_id}`,
            memberIds: [r.assignee_id],
            adultOnly: false,
            hiddenFrom: [],
            remindDaysBefore: [0],
            notifyKind: 'list' as const,
          };
        });
    });

    /* "Kate gave you a job" and the day's reminder for it: a button, and gone once the job is done or handed on. */
    const jobOf = db.prepare('SELECT i.list_id, i.done, i.done_by, i.assignee_id, l.archived FROM list_items i JOIN lists l ON l.id = i.list_id WHERE i.id = ?');
    handleSubject(app, 'list-item', {
      topics: ['lists'],
      state(about, memberId) {
        const job = jobOf.get(about.id) as { list_id: string; done: number; done_by: string | null; assignee_id: string | null; archived: number } | undefined;
        if (!job) return { open: false, how: 'gone' };
        if (job.done) return { open: false, how: 'done', by: job.done_by };
        // Given to someone else (or to nobody) since: it is no longer this person's job.
        if (job.assignee_id !== memberId || job.archived) return { open: false, how: 'gone' };
        return { open: true, actions: ['done'] };
      },
      act(req, about) {
        const job = jobOf.get(about.id) as { list_id: string } | undefined;
        if (!job) throw notFound('No such item');
        // The same code as ticking it in the app; no `base`, so there is nothing for an edit to clash with.
        return patchItem(req, job.list_id, about.id, { done: true });
      },
    });
    // The reminder on the day of a dated job is an agenda reminder (it ends by itself); this adds the button.
    app.registry?.agendaActions('lists', {
      route: () => '/api/lists/x/items/x',
      actions: (item, memberId) => (item.id.startsWith('job-') && item.memberIds.includes(memberId) ? ['done'] : []),
      act(req, item, action) {
        if (action !== 'done' || !item.id.startsWith('job-')) throw badRequest('That cannot be done from a notification');
        const itemId = item.id.slice('job-'.length);
        const job = jobOf.get(itemId) as { list_id: string } | undefined;
        if (!job) throw notFound('No such item');
        return patchItem(req, job.list_id, itemId, { done: true });
      },
    });

    /* ─────────────── Lists ─────────────── */

    app.get<{ Querystring: { includeArchived?: string } }>('/api/lists', async (req): Promise<List[]> => {
      const includeArchived = flag(req.query.includeArchived);
      return (q.lists.all() as ListRow[]).filter((r) => includeArchived || !r.archived).map(toList);
    });

    app.post('/api/lists', async (req): Promise<List> => {
      const body = parse(listSchema, req.body);
      const type: ListType = body.type ?? 'custom';
      const stats = q.listStats.get() as { n: number; max: number | null; custom: number | null };
      if (stats.n >= MAX_LISTS) throw badRequest(`You can have up to ${MAX_LISTS} lists. Delete one you no longer use first.`);
      const id = newId();
      q.insertList.run({
        id,
        name: body.name,
        type,
        icon: body.icon ?? TYPE_DEFAULTS[type].icon,
        color: body.color ?? (type === 'custom' ? CUSTOM_COLORS[(stats.custom ?? 0) % CUSTOM_COLORS.length] : TYPE_DEFAULTS[type].color),
        sort_order: body.sortOrder ?? (stats.max === null ? 0 : stats.max + 1),
        archived: body.archived ? 1 : 0,
        created_at: nowIso(),
      });
      changed();
      platform.created(req, { id, name: body.name });
      return toList(listRow(id));
    });

    app.get<{ Params: { id: string } }>('/api/lists/:id', async (req): Promise<ListWithItems> => {
      const list = withItems(listRow(req.params.id));
      return { ...list, items: list.items.map((i) => forViewer(req, i)) };
    });

    app.patch<{ Params: { id: string } }>('/api/lists/:id', async (req): Promise<List> => {
      const row = listRow(req.params.id);
      const body = parse(listSchema.partial(), req.body);
      q.updateList.run({
        id: row.id,
        name: body.name ?? row.name,
        type: body.type ?? row.type,
        icon: body.icon ?? row.icon,
        color: body.color ?? row.color,
        sort_order: body.sortOrder ?? row.sort_order,
        archived: body.archived === undefined ? row.archived : body.archived ? 1 : 0,
      });
      changed();
      const after = listRow(row.id);
      // Today's "Coming up" leaves out archived and shopping lists, and names the list.
      if ((after.archived !== row.archived || after.type !== row.type || after.name !== row.name) && q.hasDatedJobs.get(row.id)) app.bus.publish('agenda');
      platform.updated(req, row, after);
      return toList(after);
    });

    // A whole list is the family's: only a grown-up can delete one (it goes to Recently deleted).
    app.delete<{ Params: { id: string } }>('/api/lists/:id', { config: { adult: true } }, async (req) => {
      const row = listRow(req.params.id);
      const snapshot = platform.snapshot(row.id);
      const dated = q.hasDatedJobs.get(row.id);
      q.deleteList.run(row.id); // items and history go with it (ON DELETE CASCADE)
      changed();
      if (dated) app.bus.publish('agenda');
      platform.deleted(req, snapshot);
      return { ok: true };
    });

    /* ─────────────── Items ─────────────── */

    app.post<{ Params: { id: string } }>('/api/lists/:id/items', { config: { displayWritable: true } }, async (req): Promise<ListItem & { added?: boolean }> => {
      const list = listRow(req.params.id);
      const body = parse(itemSchema, req.body);
      checkAssignee(body.assigneeId);
      const shopping = list.type === 'shopping';
      const memberId = req.auth?.memberId ?? null;
      const now = nowIso();

      let text = tidy(body.text);
      let quantity = body.quantity ?? '';
      if (shopping && !quantity) {
        const parsed = parseQuantity(text);
        if (parsed) ({ text, quantity } = parsed);
      }
      const key = textKey(text);
      const done = body.done ?? false;

      const saved = db.transaction((): ItemRow => {
        remember(list.id, key, text, now);

        // Already on the shopping list and not yet bought: top it up instead of listing it twice.
        const twin = shopping && !done ? (q.openTwin.get(list.id, key) as ItemRow | undefined) : undefined;
        if (twin) {
          const notes =
            body.notes && !twin.notes.toLowerCase().includes(body.notes.toLowerCase())
              ? [twin.notes, body.notes].filter(Boolean).join('; ').slice(0, 2000)
              : twin.notes;
          q.updateItem.run({
            ...twin,
            quantity: mergeQuantity(twin.quantity, quantity),
            section: body.section ? body.section : twin.section,
            section_auto: body.section ? 0 : twin.section_auto,
            notes,
            assignee_id: twin.assignee_id ?? body.assigneeId ?? null,
            due_date: twin.due_date ?? body.dueDate ?? null,
          });
          return itemRow(list.id, twin.id);
        }

        if ((q.itemCount.get(list.id) as { n: number }).n >= MAX_ITEMS_PER_LIST) throw badRequest('This list is full. Clear the ticked items to make room.');
        const explicitSection = body.section ?? '';
        const last = (q.lastOpen.get(list.id) as { max: number | null }).max;
        const row: ItemRow = {
          id: newId(),
          list_id: list.id,
          text,
          text_key: key,
          quantity,
          section: explicitSection || (shopping ? aisleFor(text) : ''),
          section_auto: !explicitSection && shopping ? 1 : 0,
          notes: body.notes ?? '',
          done: done ? 1 : 0,
          done_by: done ? memberId : null,
          done_at: done ? now : null,
          assignee_id: body.assigneeId ?? null,
          due_date: body.dueDate ?? null,
          sort_order: body.sortOrder ?? (last === null ? 0 : last + 1),
          created_by: memberId,
          created_at: now,
        };
        q.insertItem.run(row);
        return row;
      })();

      changed();
      announce(memberId, saved);
      if (saved.created_at === now && !saved.done) platform.itemAdded(req, list, saved);
      if (saved.created_at === now && body.assigneeId) tellAssignee(memberId, list, saved);
      agendaTouched(saved);
      // `added` tells a new item from one already on the list that this topped up (the app takes back only a new one).
      return { ...forViewer(req, toItem(saved)), ...(saved.created_at === now ? { added: true } : {}) };
    });

    /**
     * Change an item, as the person making `req`. The app's PATCH route and the "done" button on a notification both come through
     * here, so ticking from either follows the same rules: edit conflicts, who is recorded as having done it, the activity log.
     */
    const patchItem = (req: FastifyRequest, listId: ID, itemId: ID, input: unknown): ListItem => {
      const list = listRow(listId);
      const row = itemRow(list.id, itemId);
      const body = parse(patchSchema, input);
      // A wall display is not sent an item's notes, and ones already there are kept. A blank is what it was sent. The answer
      // is the same whatever the notes say.
      if (onWall(req) && row.notes && body.notes !== undefined) {
        if (body.notes) throw forbidden('This item already has notes. Change them on a phone or computer.');
        delete body.notes;
      }
      const clash = editConflict<ListItemBase>({
        recordType: 'list.item',
        recordId: row.id,
        current: toItem(row),
        change: body,
        base: body.base,
        fields: CONFLICT_FIELDS,
        message: `“${row.text}” was changed by someone else before your change arrived, so theirs was kept`,
        hidden: onWall(req) ? ['notes'] : [],
      });
      if (clash) throw clash;
      if (body.assigneeId !== undefined) checkAssignee(body.assigneeId);
      const shopping = list.type === 'shopping';

      let text = row.text;
      let quantity = body.quantity ?? row.quantity;
      if (body.text !== undefined) {
        text = tidy(body.text);
        // "3 milk" typed into the name of a shopping item still means three of them.
        if (shopping && !body.quantity) {
          const parsed = parseQuantity(text);
          if (parsed) ({ text, quantity } = parsed);
        }
      }
      const key = textKey(text);
      const renamed = key !== row.text_key;

      let section = row.section;
      let sectionAuto = row.section_auto;
      if (body.section !== undefined) {
        // On a shopping list a blank section means "work the aisle out for me".
        const auto = shopping && body.section === '';
        section = auto ? aisleFor(text) : body.section;
        sectionAuto = auto ? 1 : 0;
      } else if (shopping && sectionAuto && renamed) {
        section = aisleFor(text);
      }

      let doneBy = row.done_by;
      let doneAt = row.done_at;
      const done = body.done ?? Boolean(row.done);
      if (done !== Boolean(row.done)) {
        doneBy = done ? (req.auth?.memberId ?? null) : null;
        doneAt = done ? nowIso() : null;
      }

      db.transaction(() => {
        q.updateItem.run({
          id: row.id,
          text,
          text_key: key,
          quantity,
          section,
          section_auto: sectionAuto,
          notes: body.notes ?? row.notes,
          done: done ? 1 : 0,
          done_by: doneBy,
          done_at: doneAt,
          assignee_id: body.assigneeId === undefined ? row.assignee_id : body.assigneeId,
          due_date: body.dueDate === undefined ? row.due_date : body.dueDate,
          sort_order: body.sortOrder ?? row.sort_order,
        });
        if (renamed) remember(list.id, key, text, nowIso());
      })();
      changed();
      if (done !== Boolean(row.done)) platform.itemDone(req, list, { id: row.id, text }, done);
      const after = itemRow(list.id, row.id);
      if (after.assignee_id && after.assignee_id !== row.assignee_id) tellAssignee(req.auth?.memberId ?? null, list, after);
      agendaTouched(row, after);
      return forViewer(req, toItem(after));
    };

    app.patch<{ Params: { id: string; itemId: string } }>(
      '/api/lists/:id/items/:itemId',
      { config: { displayWritable: true } },
      async (req): Promise<ListItem> => patchItem(req, req.params.id, req.params.itemId, req.body),
    );

    app.delete<{ Params: { id: string; itemId: string } }>('/api/lists/:id/items/:itemId', { config: { displayWritable: true } }, async (req) => {
      const list = listRow(req.params.id);
      const row = itemRow(list.id, req.params.itemId);
      q.deleteItem.run(row.id);
      changed();
      const trashId = platform.itemDeleted(req, list, { ...row });
      agendaTouched(row);
      return { ok: true, trashId };
    });

    app.post<{ Params: { id: string } }>('/api/lists/:id/clear-done', async (req): Promise<{ removed: number }> => {
      const list = listRow(req.params.id);
      const removed = db.transaction(() => {
        const items = q.doneItems.all(list.id) as ItemRow[];
        q.clearDone.run(list.id);
        platform.cleared(req, { id: list.id, name: list.name }, items.map((i) => ({ ...i })));
        return items.length;
      })();
      if (removed) changed();
      return { removed };
    });

    app.post<{ Params: { id: string } }>('/api/lists/:id/reorder', async (req): Promise<ListWithItems> => {
      const list = listRow(req.params.id);
      const { itemIds } = parse(reorderSchema, req.body);
      if (new Set(itemIds).size !== itemIds.length) throw badRequest('itemIds: each item can only appear once');

      const current = (q.items.all(list.id) as ItemRow[]).map((r) => r.id);
      const position = new Map(current.map((id, i) => [id, i]));
      const slots: number[] = [];
      for (const id of itemIds) {
        const at = position.get(id);
        if (at === undefined) throw badRequest(`itemIds: ${id} is not on this list`);
        slots.push(at);
      }
      // The named items swap places among the positions they already occupy; anything not
      // named stays put. Naming every item therefore sets the whole order.
      slots.sort((a, b) => a - b);
      const order = [...current];
      itemIds.forEach((id, i) => {
        order[slots[i]] = id;
      });
      db.transaction(() => {
        order.forEach((id, i) => q.setItemOrder.run(i, id));
      })();
      changed();
      return withItems(listRow(list.id));
    });

    app.get<{ Params: { id: string }; Querystring: { q?: string } }>('/api/lists/:id/suggestions', async (req): Promise<string[]> => {
      const list = listRow(req.params.id);
      const typed = words(String(req.query.q ?? '')).join(' ');
      const typedKey = textKey(typed);

      /** 3 = starts with what was typed, 2 = a word in it does, 1 = contains it, 0 = no match. */
      const rank = (h: HistoryRow): number => {
        if (!typed) return 1;
        const plain = words(h.text).join(' ');
        if (plain.startsWith(typed) || h.text_key.startsWith(typedKey)) return 3;
        if (plain.includes(` ${typed}`) || h.text_key.includes(` ${typedKey}`)) return 2;
        return plain.includes(typed) || h.text_key.includes(typedKey) ? 1 : 0;
      };

      return (q.history.all(list.id) as HistoryRow[])
        .map((h) => ({ h, rank: rank(h) }))
        .filter((x) => x.rank > 0)
        .sort(
          (a, b) =>
            b.h.uses - a.h.uses ||
            b.rank - a.rank ||
            b.h.last_used_at.localeCompare(a.h.last_used_at) ||
            a.h.text.localeCompare(b.h.text),
        )
        .slice(0, MAX_SUGGESTIONS)
        .map((x) => x.h.text);
    });

    /* ─────────────── Cross-module service ─────────────── */

    app.services.lists = {
      all: () => (q.lists.all() as ListRow[]).filter((r) => !r.archived).map(withItems),
    };
  },
};

export default mod;
