/**
 * Lists' part in the household platform: activity lines, Recently deleted for whole lists, and search.
 * Lists are for the whole family (children and the wall display use them too), so nothing is hidden. Only a
 * grown-up can delete a whole list; anyone can take a thing off one. Whoever can see a deleted list or thing may
 * put it back.
 *
 * Shopping lists change all day long, so only list-level changes are logged for them; on to-do and other
 * lists, adding and ticking off things is logged too.
 */
import type { FastifyInstance } from 'fastify';
import type { ListType, SearchHit } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { whoDid } from '../../core/platform/names.js';
import { httpError, newId } from '../../core/util.js';

export const LIST_TRASH_TYPE = 'lists.list';
export const ITEM_TRASH_TYPE = 'lists.item';
/** Everything one "clear ticked" took off a list, kept as one entry. */
export const CLEARED_TRASH_TYPE = 'lists.done';

type Row = Record<string, unknown> & { id: string };
interface ListSnapshot {
  list: Row & { name: string; type: ListType };
  items: Row[];
  history: Row[];
}

const MEMBER_COLUMNS = ['done_by', 'assignee_id', 'created_by'];

export function listsPlatform(app: FastifyInstance) {
  const db = app.db;

  /** Columns a table really has, so a snapshot can only ever write those. */
  const columns = new Map<string, Set<string>>();
  const columnsOf = (table: string): Set<string> => {
    let set = columns.get(table);
    if (!set) {
      set = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      columns.set(table, set);
    }
    return set;
  };
  const insertRow = (table: string, row: Row): void => {
    const known = columnsOf(table);
    const cols = Object.keys(row).filter((c) => known.has(c));
    db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(cols.map((c) => [c, row[c]])));
  };

  app.services.trash?.handler(LIST_TRASH_TYPE, {
    module: 'lists',
    restore(snapshot) {
      const s = snapshot as ListSnapshot;
      if (!s?.list?.id) throw httpError(409, 'broken', 'This list can’t be put back');
      if (db.prepare('SELECT 1 FROM lists WHERE id = ?').get(s.list.id)) throw httpError(409, 'already_exists', `“${s.list.name}” is already back`);
      const members = new Set(app.listMembers().map((m) => m.id));
      const list: Row = { ...s.list };
      insertRow('lists', list);
      for (const item of s.items ?? []) {
        // Someone who has since left the family is no longer named on an item.
        const clean: Row = { ...item };
        for (const c of MEMBER_COLUMNS) if (typeof clean[c] === 'string' && !members.has(clean[c] as string)) clean[c] = null;
        insertRow('list_items', clean);
      }
      for (const h of s.history ?? []) {
        db.prepare(
          `INSERT INTO list_item_history (list_id, text_key, text, uses, last_used_at) VALUES (@list_id, @text_key, @text, @uses, @last_used_at)
           ON CONFLICT (list_id, text_key) DO NOTHING`,
        ).run(h);
      }
      app.bus.publish('lists');
      app.bus.publish('agenda');
    },
  });

  /* One thing taken off a list comes back where it was (its list must still be there). */
  app.services.trash?.handler(ITEM_TRASH_TYPE, {
    module: 'lists',
    restore(snapshot) {
      const s = snapshot as { item: Row & { text: string; list_id: string }; listName: string };
      if (!s?.item?.id) throw httpError(409, 'broken', 'This can’t be put back');
      if (!db.prepare('SELECT 1 FROM lists WHERE id = ?').get(s.item.list_id)) {
        throw httpError(409, 'list_gone', `The list “${s.listName}” has been deleted. Put the list back first.`);
      }
      if (db.prepare('SELECT 1 FROM list_items WHERE id = ?').get(s.item.id)) throw httpError(409, 'already_exists', `“${s.item.text}” is already back`);
      const members = new Set(app.listMembers().map((m) => m.id));
      const clean: Row = { ...s.item };
      for (const c of MEMBER_COLUMNS) if (typeof clean[c] === 'string' && !members.has(clean[c] as string)) clean[c] = null;
      insertRow('list_items', clean);
      app.bus.publish('lists');
      app.bus.publish('agenda');
    },
  });

  app.services.trash?.handler(CLEARED_TRASH_TYPE, {
    module: 'lists',
    restore(snapshot) {
      const s = snapshot as { items: (Row & { list_id: string })[]; listId: string; listName: string };
      if (!s?.listId || !Array.isArray(s.items)) throw httpError(409, 'broken', 'These can’t be put back');
      if (!db.prepare('SELECT 1 FROM lists WHERE id = ?').get(s.listId)) {
        throw httpError(409, 'list_gone', `The list “${s.listName}” has been deleted. Put the list back first.`);
      }
      const members = new Set(app.listMembers().map((m) => m.id));
      for (const item of s.items) {
        if (db.prepare('SELECT 1 FROM list_items WHERE id = ?').get(item.id)) continue;
        const clean: Row = { ...item };
        for (const c of MEMBER_COLUMNS) if (typeof clean[c] === 'string' && !members.has(clean[c] as string)) clean[c] = null;
        insertRow('list_items', clean);
      }
      app.bus.publish('lists');
    },
  });

  const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const findLists = db.prepare(`SELECT id, name, archived, created_at FROM lists WHERE name LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 20`);
  const findItems = db.prepare(
    `SELECT i.id, i.text, i.done, i.list_id, i.created_at, l.name AS list_name, l.archived
       FROM list_items i JOIN lists l ON l.id = i.list_id
      WHERE i.text LIKE ? ESCAPE '\\' ORDER BY i.done, i.created_at DESC LIMIT 40`,
  );
  app.services.search?.provider('lists', (q) => {
    const term = like(q);
    const hits: SearchHit[] = [];
    for (const l of findLists.all(term) as { id: string; name: string; archived: number; created_at: string }[]) {
      hits.push({ module: 'lists', type: 'list', id: l.id, title: l.name, subtitle: l.archived ? 'Archived list' : 'List', url: `/lists/${l.id}`, date: l.created_at.slice(0, 10) });
    }
    for (const i of findItems.all(term) as { id: string; text: string; done: number; list_id: string; list_name: string; archived: number; created_at: string }[]) {
      hits.push({
        module: 'lists',
        type: 'item',
        id: i.id,
        title: i.text,
        subtitle: `${i.done ? 'Done · ' : ''}On ${i.list_name}${i.archived ? ' (archived)' : ''}`,
        url: `/lists/${i.list_id}`,
        date: i.created_at.slice(0, 10),
      });
    }
    return hits;
  });

  const record = (actor: Actor, action: string, recordType: string, recordId: string, summary: string, url: string | null, changes?: { field: string; from: string | null; to: string | null }[]) =>
    app.services.activity?.record({ module: 'lists', action, recordType, recordId, summary, url, changes, actor });

  return {
    created(actor: Actor, list: { id: string; name: string }) {
      record(actor, 'created', LIST_TRASH_TYPE, list.id, `${whoDid(app, actor)} made a new list, “${list.name}”`, `/lists/${list.id}`);
    },
    updated(actor: Actor, before: { id: string; name: string; archived: number }, after: { name: string; archived: number }) {
      const who = whoDid(app, actor);
      if (before.archived !== after.archived) {
        record(actor, 'updated', LIST_TRASH_TYPE, before.id, after.archived ? `${who} archived “${after.name}”` : `${who} brought back “${after.name}” from the archive`, `/lists/${before.id}`);
      }
      if (before.name !== after.name) {
        record(actor, 'updated', LIST_TRASH_TYPE, before.id, `${who} renamed a list to “${after.name}”`, `/lists/${before.id}`, [{ field: 'Name', from: before.name, to: after.name }]);
      }
    },
    /** Call before the list's rows are deleted: takes the snapshot. */
    snapshot(listId: string): ListSnapshot {
      return {
        list: db.prepare('SELECT * FROM lists WHERE id = ?').get(listId) as ListSnapshot['list'],
        items: db.prepare('SELECT * FROM list_items WHERE list_id = ? ORDER BY sort_order, created_at, rowid').all(listId) as Row[],
        history: db.prepare('SELECT * FROM list_item_history WHERE list_id = ?').all(listId) as Row[],
      };
    },
    deleted(actor: Actor, snap: ListSnapshot) {
      const open = snap.items.filter((i) => !i.done).length;
      app.services.trash?.put({ recordType: LIST_TRASH_TYPE, recordId: snap.list.id, title: snap.list.name, snapshot: snap, actor, childrenMayRestore: true });
      record(actor, 'deleted', LIST_TRASH_TYPE, snap.list.id, `${whoDid(app, actor)} deleted the list “${snap.list.name}”${open ? ` (${open} thing${open === 1 ? '' : 's'} still on it)` : ''}`, null);
    },
    itemAdded(actor: Actor, list: { id: string; name: string; type: ListType }, item: { id: string; text: string }) {
      if (list.type === 'shopping') return;
      record(actor, 'created', 'lists.item', item.id, `${whoDid(app, actor)} added “${item.text}” to ${list.name}`, `/lists/${list.id}`);
    },
    itemDone(actor: Actor, list: { id: string; name: string; type: ListType }, item: { id: string; text: string }, done: boolean) {
      if (list.type === 'shopping') return;
      record(
        actor,
        done ? 'completed' : 'updated',
        'lists.item',
        item.id,
        done ? `${whoDid(app, actor)} ticked off “${item.text}” on ${list.name}` : `${whoDid(app, actor)} unticked “${item.text}” on ${list.name}`,
        `/lists/${list.id}`,
      );
    },
    /** Every list: a thing taken off goes to Recently deleted and the Activity log. Returns the trash id, for Undo. */
    itemDeleted(actor: Actor, list: { id: string; name: string }, item: Row & { text: string }): string | null {
      const trashId = app.services.trash?.put({ recordType: ITEM_TRASH_TYPE, recordId: item.id, title: `${item.text} (from ${list.name})`, snapshot: { item, listName: list.name }, actor, childrenMayRestore: true }) ?? null;
      record(actor, 'deleted', ITEM_TRASH_TYPE, item.id, `${whoDid(app, actor)} took “${item.text}” off ${list.name}`, `/lists/${list.id}`);
      return trashId;
    },
    /** Ticked things taken off in one go: they can be put back together. */
    cleared(actor: Actor, list: { id: string; name: string }, items: Row[]) {
      const removed = items.length;
      if (!removed) return;
      app.services.trash?.put({ recordType: CLEARED_TRASH_TYPE, recordId: newId(), title: `${removed} ticked thing${removed === 1 ? '' : 's'} (from ${list.name})`, snapshot: { items, listId: list.id, listName: list.name }, actor, childrenMayRestore: true });
      record(actor, 'updated', LIST_TRASH_TYPE, list.id, `${whoDid(app, actor)} cleared ${removed} done thing${removed === 1 ? '' : 's'} from ${list.name}`, `/lists/${list.id}`);
    },
  };
}
