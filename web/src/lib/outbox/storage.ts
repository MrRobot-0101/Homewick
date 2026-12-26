/**
 * Where the outbox keeps changes between visits: IndexedDB (database `homewick-outbox`, store `entries`),
 * so a change made offline survives a reload, the app being closed and the phone restarting.
 * When IndexedDB cannot be opened (some private-browsing modes), it falls back to memory: changes
 * still wait for the connection, but only while the app stays open.
 */
import type { OutboxEntry } from './model';

const DB_NAME = 'homewick-outbox';
/** The database's name before 0.8.7: changes still waiting there are moved across once, then it is deleted. */
const LEGACY_DB_NAME = 'hearth-outbox';
const STORE = 'entries';

let opening: Promise<IDBDatabase | null> | null = null;
const memory = new Map<string, OutboxEntry>();
/** Changes IndexedDB would not take (full, for one): they are kept in memory only. */
const unsaved = new Set<string>();

function open(): Promise<IDBDatabase | null> {
  if (!opening) {
    opening = new Promise((resolve) => {
      try {
        if (typeof indexedDB === 'undefined') return resolve(null);
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'id' });
        };
        req.onsuccess = () => {
          const db = req.result;
          carryOver(db).then(
            () => resolve(db),
            () => resolve(db),
          );
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }
  return opening;
}

/** Move any changes still waiting in the outbox from before 0.8.7 into this one, then delete the old database. */
function carryOver(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    let legacy: IDBOpenDBRequest;
    try {
      legacy = indexedDB.open(LEGACY_DB_NAME);
    } catch {
      return resolve();
    }
    const finish = (old: IDBDatabase | null) => {
      old?.close();
      try {
        indexedDB.deleteDatabase(LEGACY_DB_NAME);
      } catch {
        /* nothing to delete */
      }
      resolve();
    };
    legacy.onerror = () => resolve();
    legacy.onblocked = () => resolve();
    legacy.onsuccess = () => {
      const old = legacy.result;
      if (!old.objectStoreNames.contains(STORE)) return finish(old);
      try {
        const read = old.transaction(STORE, 'readonly').objectStore(STORE).getAll() as IDBRequest<OutboxEntry[]>;
        read.onerror = () => {
          old.close();
          resolve(); // keep the old database for the next try
        };
        read.onsuccess = () => {
          const entries = (read.result ?? []).filter((e) => e && typeof e.id === 'string');
          if (!entries.length) return finish(old);
          const tx = db.transaction(STORE, 'readwrite');
          for (const e of entries) tx.objectStore(STORE).put(e);
          tx.oncomplete = () => finish(old);
          tx.onerror = tx.onabort = () => {
            old.close();
            resolve(); // keep the old database for the next try
          };
        };
      } catch {
        old.close();
        resolve();
      }
    };
  });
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
    unsaved.add(entry.id);
  }
}

export async function saveEntries(entries: OutboxEntry[]): Promise<void> {
  for (const e of entries) memory.set(e.id, e);
  try {
    await run('readwrite', (s) => {
      for (const e of entries) s.put(e);
    });
  } catch {
    for (const e of entries) unsaved.add(e.id);
  }
}

/** Whether a change is still kept: false once it has been removed, by this tab or another. */
export async function isKept(id: string): Promise<boolean> {
  const db = await open();
  if (!db || unsaved.has(id)) return memory.has(id);
  try {
    return (await run('readonly', (s) => s.getKey(id))) !== undefined;
  } catch {
    return true;
  }
}

/**
 * Write new states of changes that are still kept. One that has been removed meanwhile (sign-out, here or in
 * another tab) stays removed: the check and the write are one transaction.
 */
export async function updateEntries(entries: OutboxEntry[]): Promise<void> {
  for (const e of entries) if (memory.has(e.id)) memory.set(e.id, e);
  try {
    await run('readwrite', (s) => {
      for (const e of entries) {
        const kept = s.getKey(e.id);
        kept.onsuccess = () => {
          if (kept.result !== undefined) s.put(e);
        };
      }
    });
  } catch {
    /* kept in memory */
  }
}

export async function removeEntries(ids: string[]): Promise<void> {
  for (const id of ids) {
    memory.delete(id);
    unsaved.delete(id);
  }
  if (!ids.length) return;
  try {
    await run('readwrite', (s) => {
      for (const id of ids) s.delete(id);
    });
  } catch {
    /* gone from memory at least */
  }
}
