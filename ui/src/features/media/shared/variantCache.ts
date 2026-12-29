/**
 * Bounded least-recently-used cache of verified remote variants. It holds third-party photographs a
 * participant merely browsed, so it is capped and evictable. It is separate from the host's own source
 * photographs (the local MediaStorage), which eviction never touches.
 */
export type CachedVariant = { bytes: Uint8Array; mimeType: string; sha256: string };

export interface VariantCache {
  get(key: string): Promise<CachedVariant | null>;
  put(key: string, value: CachedVariant): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  totalBytes(): Promise<number>;
  keys(): Promise<string[]>;
}

type Entry = CachedVariant & { lastAccess: number; size: number };

export class MemoryVariantCache implements VariantCache {
  private readonly map = new Map<string, Entry>();
  private tick = 0;
  constructor(private readonly maxBytes: number) {}
  async get(key: string) {
    const e = this.map.get(key);
    if (!e) return null;
    e.lastAccess = ++this.tick;
    return { bytes: e.bytes, mimeType: e.mimeType, sha256: e.sha256 };
  }
  async put(key: string, v: CachedVariant) {
    this.map.set(key, { ...v, lastAccess: ++this.tick, size: v.bytes.byteLength });
    this.evict(key);
  }
  private evict(keep: string) {
    let total = [...this.map.values()].reduce((n, e) => n + e.size, 0);
    const order = [...this.map.entries()].sort((a, b) => a[1].lastAccess - b[1].lastAccess);
    for (const [k, e] of order) {
      if (total <= this.maxBytes) break;
      if (k === keep) continue;
      this.map.delete(k);
      total -= e.size;
    }
  }
  async delete(key: string) {
    this.map.delete(key);
  }
  async clear() {
    this.map.clear();
  }
  async totalBytes() {
    return [...this.map.values()].reduce((n, e) => n + e.size, 0);
  }
  async keys() {
    return [...this.map.keys()];
  }
  /** Test hook: simulate a corrupted cache entry. */
  corrupt(key: string) {
    const e = this.map.get(key);
    if (e) e.bytes = new Uint8Array(e.bytes.byteLength).fill(0);
  }
}

const DB = 'holohomes-media-cache';
const STORE = 'variants';

type Row = { key: string; blob: Blob; mimeType: string; sha256: string; lastAccess: number; size: number };

export class IndexedDbVariantCache implements VariantCache {
  constructor(private readonly maxBytes: number, private readonly dbName = DB) {}

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'key' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  private async all(db: IDBDatabase): Promise<Row[]> {
    return new Promise((resolve, reject) => {
      const r = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
      r.onsuccess = () => resolve(r.result as Row[]);
      r.onerror = () => reject(r.error);
    });
  }
  private tx(db: IDBDatabase, fn: (s: IDBObjectStore) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      fn(t.objectStore(STORE));
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  }
  async get(key: string) {
    const db = await this.open();
    try {
      const row = await new Promise<Row | undefined>((resolve, reject) => {
        const r = db.transaction(STORE, 'readonly').objectStore(STORE).get(key);
        r.onsuccess = () => resolve(r.result as Row | undefined);
        r.onerror = () => reject(r.error);
      });
      if (!row) return null;
      await this.tx(db, (s) => s.put({ ...row, lastAccess: Date.now() }));
      return { bytes: new Uint8Array(await row.blob.arrayBuffer()), mimeType: row.mimeType, sha256: row.sha256 };
    } finally {
      db.close();
    }
  }
  async put(key: string, v: CachedVariant) {
    const db = await this.open();
    try {
      const copy = new Uint8Array(v.bytes.byteLength);
      copy.set(v.bytes);
      await this.tx(db, (s) =>
        s.put({ key, blob: new Blob([copy.buffer], { type: v.mimeType }), mimeType: v.mimeType, sha256: v.sha256, lastAccess: Date.now(), size: v.bytes.byteLength } satisfies Row),
      );
      const rows = (await this.all(db)).sort((a, b) => a.lastAccess - b.lastAccess);
      let total = rows.reduce((n, r) => n + r.size, 0);
      const drop: string[] = [];
      for (const r of rows) {
        if (total <= this.maxBytes) break;
        if (r.key === key) continue;
        drop.push(r.key);
        total -= r.size;
      }
      if (drop.length) await this.tx(db, (s) => drop.forEach((k) => s.delete(k)));
    } finally {
      db.close();
    }
  }
  async delete(key: string) {
    const db = await this.open();
    try {
      await this.tx(db, (s) => s.delete(key));
    } finally {
      db.close();
    }
  }
  async clear() {
    const db = await this.open();
    try {
      await this.tx(db, (s) => s.clear());
    } finally {
      db.close();
    }
  }
  async totalBytes() {
    const db = await this.open();
    try {
      return (await this.all(db)).reduce((n, r) => n + r.size, 0);
    } finally {
      db.close();
    }
  }
  async keys() {
    const db = await this.open();
    try {
      return (await this.all(db)).map((r) => r.key);
    } finally {
      db.close();
    }
  }
}
