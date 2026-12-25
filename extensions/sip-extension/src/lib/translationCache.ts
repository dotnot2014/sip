/**
 * [INPUT]: 原文、目标语言、引擎、翻译偏好和 IndexedDB。
 * [OUTPUT]: 构造缓存键，读取和保存未过期的翻译。
 * [POS]: 整页翻译共用内存与持久化缓存。请求由翻译控制器发起。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const DB_NAME = "sip-ext-cache-v1";
const STORE_NAME = "translations";
const TTL_MS = 14 * 24 * 3600 * 1000;
const MAX_MEM_ENTRIES = 1500;

interface CacheRecord {
  key: string;
  value: string;
  ts: number;
}

const memCache = new Map<string, CacheRecord>();
let dbPromise: Promise<IDBDatabase | null> | null = null;

function hashStr(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, "0")}${(h1 >>> 0).toString(16).padStart(8, "0")}`;
}

export function makeCacheKey(parts: {
  engine: string;
  persona: string;
  glossarySig: string;
  target: string;
  text: string;
}): string {
  return `tr:${parts.engine}:${parts.persona}:${parts.target}:${hashStr(`${parts.glossarySig}|${parts.text}`)}`;
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: "key" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

export async function getCachedTranslations(keys: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (keys.length === 0) return out;
  const now = Date.now();
  const missing: string[] = [];

  for (const key of keys) {
    const hit = memCache.get(key);
    if (hit && now - hit.ts < TTL_MS) {
      out.set(key, hit.value);
    } else {
      missing.push(key);
    }
  }
  if (missing.length === 0) return out;

  const db = await openDb();
  if (!db) return out;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      let remaining = missing.length;
      for (const key of missing) {
        const req = store.get(key);
        req.onsuccess = () => {
          const rec = req.result as CacheRecord | undefined;
          if (rec && typeof rec.value === "string" && now - (rec.ts ?? 0) < TTL_MS) {
            out.set(key, rec.value);
            memCache.set(key, rec);
          }
          if (--remaining === 0) resolve();
        };
        req.onerror = () => {
          if (--remaining === 0) resolve();
        };
      }
    } catch {
      resolve();
    }
  });

  return out;
}

export async function putCachedTranslations(
  entries: Array<{ key: string; value: string }>,
): Promise<void> {
  if (entries.length === 0) return;
  const now = Date.now();
  for (const e of entries) {
    if (!e.value.trim()) continue;
    memCache.set(e.key, { key: e.key, value: e.value, ts: now });
  }
  if (memCache.size > MAX_MEM_ENTRIES) {
    const drop = memCache.size - MAX_MEM_ENTRIES;
    let i = 0;
    for (const k of memCache.keys()) {
      memCache.delete(k);
      if (++i >= drop) break;
    }
  }

  const db = await openDb();
  if (!db) return;

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      for (const e of entries) {
        if (!e.value.trim()) continue;
        store.put({ key: e.key, value: e.value, ts: now } satisfies CacheRecord);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
