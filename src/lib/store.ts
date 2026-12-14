// Tiny IndexedDB wrapper. Database "ply" v1: games (by uuid, index "end"), analyses (by uuid), practice (by id).

export type StoreName = "games" | "analyses" | "practice";

const BLOCKED = "This browser is blocking storage, so Rewind can't save your games. Leave private browsing or allow site data, then reload.";
let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise<IDBDatabase>((resolve, reject) => {
    const fail = () => reject(new Error(BLOCKED));
    try {
      // "ply" is the app's old name; keep it, or every user loses their saved games and reviews.
      const req = indexedDB.open("ply", 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        d.createObjectStore("games", { keyPath: "uuid" }).createIndex("end", "end");
        d.createObjectStore("analyses", { keyPath: "uuid" });
        d.createObjectStore("practice", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = fail;
    } catch {
      fail(); // indexedDB missing, or access throws (some private modes, sandboxed frames)
    }
  }).catch((e) => { db = null; throw e; });
  return db;
}

function read<T>(r: IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Writes resolve only once the transaction commits; quota errors arrive as an abort. */
async function write(store: StoreName, job: (s: IDBObjectStore) => void): Promise<void> {
  const tx = (await open()).transaction(store, "readwrite");
  job(tx.objectStore(store));
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Couldn't save. Storage may be full."));
  });
}

export async function get<T>(store: StoreName, key: string): Promise<T | undefined> {
  return read<T | undefined>((await open()).transaction(store).objectStore(store).get(key));
}

export async function all<T>(store: StoreName): Promise<T[]> {
  return read<T[]>((await open()).transaction(store).objectStore(store).getAll());
}

export function put<T>(store: StoreName, value: T): Promise<void> {
  return putMany(store, [value]);
}

export function putMany<T>(store: StoreName, values: T[]): Promise<void> {
  return write(store, (s) => { for (const v of values) s.put(v); });
}

export function del(store: StoreName, key: string): Promise<void> {
  return write(store, (s) => s.delete(key));
}
