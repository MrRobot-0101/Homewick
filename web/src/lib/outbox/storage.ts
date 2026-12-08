/**
 * Where the outbox keeps changes between visits: IndexedDB (database `hearth-outbox`, store `entries`),
 * so a change made offline survives a reload, the app being closed and the phone restarting.
 * When IndexedDB cannot be opened (some private-browsing modes), it falls back to memory: changes
 * still wait for the connection, but only while the app stays open.
 */
import type { OutboxEntry } from './model';

const DB_NAME = 'hearth-outbox';
const STORE = 'entries';

let opening: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, OutboxEntry>();

function open(): Promise<IDBDatabase | null> {
  if (!opening) {
    opening = new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return opening;
}

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(
    (db) =>
      new Promise<T | undefined>((resolve, reject) => {
        if (!db) return resolve(undefined);
        let result: T | undefined;
        try {
          const tx = db.transaction(STORE, mode);
          const req = work(tx.objectStore(STORE));
          if (req) req.onsuccess = () => (result = req.result);
          tx.oncomplete = () => resolve(result);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        } catch (err) {
          reject(err);
        }
      }),
  );
}

export async function loadEntries(): Promise<OutboxEntry[]> {
  const db = await open();
  if (!db) return [...memory.values()];
  try {
    return ((await run<OutboxEntry[]>('readonly', (s) => s.getAll() as IDBRequest<OutboxEntry[]>)) ?? []).filter((e) => e && typeof e.id === 'string');
  } catch {
    return [...memory.values()];
  }
}

export async function saveEntry(entry: OutboxEntry): Promise<void> {
  memory.set(entry.id, entry);
  try {
    await run('readwrite', (s) => s.put(entry));
  } catch {
    /* kept in memory */
  }
}

export async function saveEntries(entries: OutboxEntry[]): Promise<void> {
  for (const e of entries) memory.set(e.id, e);
  try {
    await run('readwrite', (s) => {
      for (const e of entries) s.put(e);
    });
  } catch {
    /* kept in memory */
  }
}

export async function removeEntries(ids: string[]): Promise<void> {
  for (const id of ids) memory.delete(id);
  if (!ids.length) return;
  try {
    await run('readwrite', (s) => {
      for (const id of ids) s.delete(id);
    });
  } catch {
    /* gone from memory at least */
  }
}
