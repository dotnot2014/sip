/**
 * [INPUT]: 网页划线、生词与离线剪藏文档（来自内容脚本/伴读/弹窗）。
 * [OUTPUT]: 基于 IndexedDB（Node 自动回退内存）的离线存储，带 UUID、canonicalUrl、字段级时间戳、删除墓碑与同步队列。
 * [POS]: 镜像 Sip 核心实体模型，支持未来连上 Sip 桌面端后幂等无损合并（syncPush / syncPull）。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ClipDocument } from "../clipReceipt.ts";
import type { VocabIndexItem, VocabIndexResponse, WebHighlightItem } from "../types.ts";

export type SyncState = "pending" | "synced";

export interface LocalHighlightRecord {
  id: string;
  externalId: string;
  serverId?: string;
  canonicalUrl: string;
  sourceUrl: string;
  sourceTitle: string;
  sourceAuthor?: string;
  quoteOrig: string;
  quoteZh: string;
  note: string;
  color: string;
  anchorJson?: string;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
  quoteZhUpdatedAt: number;
  noteUpdatedAt: number;
  deletedAt?: number;
  syncState: SyncState;
}

export interface LocalVocabRecord {
  id: string;
  serverId?: string;
  word: string;
  forms: string[];
  ipa: string;
  meaning: string;
  tag: string;
  familiarity: number;
  mastery: number;
  sentence: string;
  sentenceZh?: string;
  sourceUrl?: string;
  sourceTitle?: string;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  syncState: SyncState;
}

export interface LocalClipRecord {
  id: string;
  url: string;
  title: string;
  markdown: string;
  html?: string;
  author?: string;
  siteName?: string;
  excerpt?: string;
  published?: string;
  createdAt: number;
  syncedArticleId?: string;
  syncState: SyncState;
}

export interface PendingSyncOps {
  highlights: LocalHighlightRecord[];
  vocab: LocalVocabRecord[];
  clips: LocalClipRecord[];
}

export interface SyncCountSummary {
  highlights: number;
  vocab: number;
  clips: number;
  total: number;
}

const DB_NAME = "sip-ext-standalone-v1";
const DB_VERSION = 1;
const STORE_HL = "highlights";
const STORE_VOCAB = "vocab";
const STORE_CLIPS = "clipQueue";

function makeUuid(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function canonicalizeUrl(rawUrl: string): string {
  try {
    const u = new URL((rawUrl || "").trim());
    u.hash = "";
    // 移除常见追踪参数，提高同页匹配率
    for (const p of [...u.searchParams.keys()]) {
      if (/^(utm_|spm|fbclid|gclid|ref_src)/i.test(p)) u.searchParams.delete(p);
    }
    const cleanPath = u.pathname.replace(/\/+$/, "") || "/";
    return `${u.origin}${cleanPath}${u.search}`.toLowerCase();
  } catch {
    return (rawUrl || "").trim().toLowerCase().replace(/#.*$/, "");
  }
}

function normalizeQuote(text: string): string {
  return (text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

// ---- 双模式持久化后端：浏览器 IndexedDB，Node 测试回退内存 Map ----
interface StoreBackend {
  getAll: <T>(store: string) => Promise<T[]>;
  put: <T extends { id: string }>(store: string, value: T) => Promise<void>;
  clearAll: () => Promise<void>;
}

const memoryStores: Record<string, Map<string, unknown>> = {
  [STORE_HL]: new Map(),
  [STORE_VOCAB]: new Map(),
  [STORE_CLIPS]: new Map(),
};

const memoryBackend: StoreBackend = {
  async getAll<T>(store: string): Promise<T[]> {
    return [...(memoryStores[store]?.values() ?? [])] as T[];
  },
  async put<T extends { id: string }>(store: string, value: T): Promise<void> {
    if (!memoryStores[store]) memoryStores[store] = new Map();
    memoryStores[store]!.set(value.id, structuredClone(value));
  },
  async clearAll(): Promise<void> {
    for (const map of Object.values(memoryStores)) map.clear();
  },
};

let idbPromise: Promise<IDBDatabase> | null = null;

function openIdb(): Promise<IDBDatabase> {
  if (idbPromise) return idbPromise;
  idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_HL)) db.createObjectStore(STORE_HL, { keyPath: "id" });
      if (!db.objectStoreNames.contains(STORE_VOCAB)) db.createObjectStore(STORE_VOCAB, { keyPath: "id" });
      if (!db.objectStoreNames.contains(STORE_CLIPS)) db.createObjectStore(STORE_CLIPS, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      idbPromise = null;
      reject(req.error ?? new Error("IndexedDB 打开失败"));
    };
  });
  return idbPromise;
}

const idbBackend: StoreBackend = {
  async getAll<T>(store: string): Promise<T[]> {
    const db = await openIdb();
    return await new Promise<T[]>((resolve, reject) => {
      const tx = db.transaction(store, "readonly");
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve((req.result ?? []) as T[]);
      req.onerror = () => reject(req.error ?? new Error("IndexedDB 读取失败"));
    });
  },
  async put<T extends { id: string }>(store: string, value: T): Promise<void> {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, "readwrite");
      const req = tx.objectStore(store).put(value);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error ?? new Error("IndexedDB 写入失败"));
    });
  },
  async clearAll(): Promise<void> {
    const db = await openIdb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_HL, STORE_VOCAB, STORE_CLIPS], "readwrite");
      tx.objectStore(STORE_HL).clear();
      tx.objectStore(STORE_VOCAB).clear();
      tx.objectStore(STORE_CLIPS).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 清理失败"));
    });
  },
};

function backend(): StoreBackend {
  return typeof indexedDB !== "undefined" ? idbBackend : memoryBackend;
}

function toHighlightItem(r: LocalHighlightRecord): WebHighlightItem {
  return {
    id: r.serverId || r.id,
    externalId: r.externalId,
    sourceKind: "web",
    sourceTitle: r.sourceTitle,
    sourceAuthor: r.sourceAuthor,
    sourceUrl: r.sourceUrl,
    quoteOrig: r.quoteOrig,
    quoteZh: r.quoteZh || undefined,
    note: r.note || undefined,
    color: r.color,
    tags: r.tags,
    anchorJson: r.anchorJson,
    createdAt: r.createdAt,
  };
}

export async function localHighlightsByUrl(url: string): Promise<{ ok: boolean; highlights: WebHighlightItem[] }> {
  const canon = canonicalizeUrl(url);
  const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);
  const hits = all
    .filter((r) => !r.deletedAt && r.canonicalUrl === canon)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map(toHighlightItem);
  return { ok: true, highlights: hits };
}

export async function localAddHighlight(payload: {
  quoteOrig: string;
  quoteZh?: string;
  note?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  color?: string;
  tags?: string[];
  anchorJson?: string;
  externalId?: string;
}): Promise<{ ok: boolean; deduplicated: boolean; highlight: WebHighlightItem }> {
  const quoteOrig = (payload.quoteOrig || "").trim();
  const sourceUrl = (payload.sourceUrl || "").trim();
  const canon = canonicalizeUrl(sourceUrl);
  const normQuote = normalizeQuote(quoteOrig);
  const now = Date.now();
  const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);

  // 幂等去重：同一页 + 相同原文（或相同 externalId），保留已有译文与批注
  const existing = all.find(
    (r) =>
      !r.deletedAt &&
      ((payload.externalId && r.externalId === payload.externalId) ||
        (r.canonicalUrl === canon && normalizeQuote(r.quoteOrig) === normQuote)),
  );
  if (existing) {
    let changed = false;
    if (!existing.quoteZh && payload.quoteZh?.trim()) {
      existing.quoteZh = payload.quoteZh.trim();
      existing.quoteZhUpdatedAt = now;
      changed = true;
    }
    if (!existing.note && payload.note?.trim()) {
      existing.note = payload.note.trim();
      existing.noteUpdatedAt = now;
      changed = true;
    }
    if (changed) {
      existing.updatedAt = now;
      existing.syncState = "pending";
      await backend().put(STORE_HL, existing);
    }
    return { ok: true, deduplicated: true, highlight: toHighlightItem(existing) };
  }

  const id = makeUuid("hl");
  const record: LocalHighlightRecord = {
    id,
    externalId: payload.externalId || id,
    canonicalUrl: canon,
    sourceUrl,
    sourceTitle: (payload.sourceTitle || sourceUrl).trim(),
    sourceAuthor: payload.sourceAuthor?.trim(),
    quoteOrig,
    quoteZh: (payload.quoteZh || "").trim(),
    note: (payload.note || "").trim(),
    color: payload.color || "amber",
    anchorJson: payload.anchorJson,
    tags: payload.tags,
    createdAt: now,
    updatedAt: now,
    quoteZhUpdatedAt: payload.quoteZh?.trim() ? now : 0,
    noteUpdatedAt: payload.note?.trim() ? now : 0,
    syncState: "pending",
  };
  await backend().put(STORE_HL, record);
  return { ok: true, deduplicated: false, highlight: toHighlightItem(record) };
}

export async function localUpdateHighlightNote(id: string, note: string): Promise<{ ok: boolean }> {
  const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);
  const rec = all.find((r) => !r.deletedAt && (r.id === id || r.serverId === id || r.externalId === id));
  if (!rec) return { ok: false };
  const now = Date.now();
  rec.note = note.trim();
  rec.noteUpdatedAt = now;
  rec.updatedAt = now;
  rec.syncState = "pending";
  await backend().put(STORE_HL, rec);
  return { ok: true };
}

export async function localUpdateHighlightTranslation(
  id: string,
  previousQuoteZh: string,
  quoteZh: string,
): Promise<{ ok: boolean; errorCode?: string; highlight?: WebHighlightItem }> {
  const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);
  const rec = all.find((r) => !r.deletedAt && (r.id === id || r.serverId === id || r.externalId === id));
  if (!rec) return { ok: false, errorCode: "highlight_missing" };
  if (previousQuoteZh !== rec.quoteZh) {
    return { ok: false, errorCode: "translation_changed" };
  }
  const now = Date.now();
  rec.quoteZh = quoteZh.trim();
  rec.quoteZhUpdatedAt = now;
  rec.updatedAt = now;
  rec.syncState = "pending";
  await backend().put(STORE_HL, rec);
  return { ok: true, highlight: toHighlightItem(rec) };
}

export async function localDeleteHighlight(id: string): Promise<{ ok: boolean }> {
  const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);
  const rec = all.find((r) => r.id === id || r.serverId === id || r.externalId === id);
  if (!rec) return { ok: false };
  const now = Date.now();
  rec.deletedAt = now;
  rec.updatedAt = now;
  rec.syncState = "pending";
  await backend().put(STORE_HL, rec);
  return { ok: true };
}

function toVocabItem(r: LocalVocabRecord): VocabIndexItem {
  const mastered = r.familiarity >= 4 || r.mastery >= 4;
  return {
    id: r.serverId || r.id,
    word: r.word,
    forms: r.forms.length ? r.forms : [r.word],
    ipa: r.ipa,
    meaning: r.meaning,
    tag: r.tag,
    mastery: r.mastery,
    familiarity: r.familiarity,
    mastered,
    due: !mastered,
    contextsCount: r.sentence ? 1 : 0,
    sentence: r.sentence,
    sourceUrl: r.sourceUrl ?? null,
  };
}

export async function localVocabIndex(includeMastered = false): Promise<VocabIndexResponse> {
  const all = (await backend().getAll<LocalVocabRecord>(STORE_VOCAB)).filter((r) => !r.deletedAt);
  const items = all
    .map(toVocabItem)
    .filter((item) => includeMastered || !item.mastered);
  const masteredCount = all.filter((r) => r.familiarity >= 4 || r.mastery >= 4).length;
  return {
    ok: true,
    version: "standalone-local",
    items,
    knownCount: masteredCount,
    stats: {
      total: all.length,
      dueCount: all.length - masteredCount,
      masteredCount,
      todayReviewed: 0,
    },
  };
}

export async function localAddVocab(payload: {
  word: string;
  surface?: string;
  ipa?: string;
  meaning?: string;
  tag?: string;
  sentence?: string;
  sentenceZh?: string;
  sourceUrl?: string;
  episodeTitle?: string;
  familiarity?: number;
}): Promise<{ ok: boolean; book: { stats: VocabIndexResponse["stats"] } }> {
  const word = (payload.word || "").trim().toLowerCase();
  const now = Date.now();
  const all = await backend().getAll<LocalVocabRecord>(STORE_VOCAB);
  const existing = all.find((r) => !r.deletedAt && r.word.toLowerCase() === word);
  if (existing) {
    const forms = new Set([...existing.forms, ...(payload.surface ? [payload.surface.toLowerCase()] : [])]);
    existing.forms = [...forms];
    if (payload.meaning?.trim() && !existing.meaning) existing.meaning = payload.meaning.trim();
    if (payload.ipa?.trim() && !existing.ipa) existing.ipa = payload.ipa.trim();
    if (payload.sentence?.trim() && !existing.sentence) existing.sentence = payload.sentence.trim();
    if (typeof payload.familiarity === "number") existing.familiarity = payload.familiarity;
    existing.updatedAt = now;
    existing.syncState = "pending";
    await backend().put(STORE_VOCAB, existing);
  } else {
    const rec: LocalVocabRecord = {
      id: makeUuid("vb"),
      word,
      forms: payload.surface ? [...new Set([word, payload.surface.toLowerCase()])] : [word],
      ipa: (payload.ipa || "").trim(),
      meaning: (payload.meaning || "").trim(),
      tag: (payload.tag || "").trim(),
      familiarity: typeof payload.familiarity === "number" ? payload.familiarity : 1,
      mastery: typeof payload.familiarity === "number" ? payload.familiarity : 1,
      sentence: (payload.sentence || "").trim(),
      sentenceZh: payload.sentenceZh?.trim(),
      sourceUrl: payload.sourceUrl?.trim(),
      sourceTitle: payload.episodeTitle?.trim(),
      createdAt: now,
      updatedAt: now,
      syncState: "pending",
    };
    await backend().put(STORE_VOCAB, rec);
  }
  const idx = await localVocabIndex(true);
  return { ok: true, book: { stats: idx.stats } };
}

export async function localSetVocabFamiliarity(
  id: string,
  level: number,
): Promise<{ ok: boolean; book: { stats: VocabIndexResponse["stats"] } }> {
  const all = await backend().getAll<LocalVocabRecord>(STORE_VOCAB);
  const rec = all.find((r) => !r.deletedAt && (r.id === id || r.serverId === id));
  if (rec) {
    rec.familiarity = level;
    rec.mastery = Math.max(rec.mastery, level);
    rec.updatedAt = Date.now();
    rec.syncState = "pending";
    await backend().put(STORE_VOCAB, rec);
  }
  const idx = await localVocabIndex(true);
  return { ok: Boolean(rec), book: { stats: idx.stats } };
}

export async function localMarkWordKnown(word: string): Promise<{ ok: boolean; lemma: string }> {
  const lemma = word.trim().toLowerCase();
  const all = await backend().getAll<LocalVocabRecord>(STORE_VOCAB);
  const rec = all.find((r) => !r.deletedAt && r.word.toLowerCase() === lemma);
  if (rec) {
    rec.familiarity = 5;
    rec.mastery = 5;
    rec.updatedAt = Date.now();
    rec.syncState = "pending";
    await backend().put(STORE_VOCAB, rec);
  } else {
    await localAddVocab({ word: lemma, familiarity: 5, meaning: "" });
  }
  return { ok: true, lemma };
}

export async function localEnqueueClip(doc: ClipDocument, markdown: string): Promise<LocalClipRecord> {
  const all = await backend().getAll<LocalClipRecord>(STORE_CLIPS);
  const canon = canonicalizeUrl(doc.url);
  const existing = all.find((r) => canonicalizeUrl(r.url) === canon && r.syncState === "pending");
  const now = Date.now();
  const rec: LocalClipRecord = existing
    ? {
        ...existing,
        title: doc.title || existing.title,
        markdown,
        html: doc.html,
        author: doc.author,
        siteName: doc.siteName,
        excerpt: doc.excerpt,
        published: doc.published,
        createdAt: now,
      }
    : {
        id: makeUuid("clip"),
        url: doc.url,
        title: doc.title || doc.url,
        markdown,
        html: doc.html,
        author: doc.author,
        siteName: doc.siteName,
        excerpt: doc.excerpt,
        published: doc.published,
        createdAt: now,
        syncState: "pending",
      };
  await backend().put(STORE_CLIPS, rec);
  return rec;
}

export async function collectPendingSyncOps(): Promise<PendingSyncOps> {
  const [hls, vbs, clips] = await Promise.all([
    backend().getAll<LocalHighlightRecord>(STORE_HL),
    backend().getAll<LocalVocabRecord>(STORE_VOCAB),
    backend().getAll<LocalClipRecord>(STORE_CLIPS),
  ]);
  return {
    highlights: hls.filter((r) => r.syncState === "pending"),
    vocab: vbs.filter((r) => r.syncState === "pending"),
    clips: clips.filter((r) => r.syncState === "pending"),
  };
}

export async function getPendingSyncCount(): Promise<SyncCountSummary> {
  const ops = await collectPendingSyncOps();
  return {
    highlights: ops.highlights.length,
    vocab: ops.vocab.length,
    clips: ops.clips.length,
    total: ops.highlights.length + ops.vocab.length + ops.clips.length,
  };
}

/** 同步成功后回填服务端编号并标记 synced。 */
export async function markSyncOpsApplied(result: {
  highlightIdMap?: Record<string, string>;
  vocabIdMap?: Record<string, string>;
  clipIdMap?: Record<string, string>;
}): Promise<void> {
  if (result.highlightIdMap) {
    const all = await backend().getAll<LocalHighlightRecord>(STORE_HL);
    for (const r of all) {
      if (r.id in result.highlightIdMap) {
        r.serverId = result.highlightIdMap[r.id] || r.serverId;
        r.syncState = "synced";
        await backend().put(STORE_HL, r);
      }
    }
  }
  if (result.vocabIdMap) {
    const all = await backend().getAll<LocalVocabRecord>(STORE_VOCAB);
    for (const r of all) {
      if (r.id in result.vocabIdMap) {
        r.serverId = result.vocabIdMap[r.id] || r.serverId;
        r.syncState = "synced";
        await backend().put(STORE_VOCAB, r);
      }
    }
  }
  if (result.clipIdMap) {
    const all = await backend().getAll<LocalClipRecord>(STORE_CLIPS);
    for (const r of all) {
      if (r.id in result.clipIdMap) {
        r.syncedArticleId = result.clipIdMap[r.id] || r.syncedArticleId;
        r.syncState = "synced";
        await backend().put(STORE_CLIPS, r);
      }
    }
  }
}

/** 仅供自动化测试清理内存态使用。 */
export async function resetLocalStoreForTests(): Promise<void> {
  await backend().clearAll();
}
