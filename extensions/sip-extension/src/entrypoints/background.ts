/**
 * [INPUT]: 浏览器命令、右键菜单和扩展页消息。
 * [OUTPUT]: 仅扩展弹窗可请求下载模型。只接受来源标签或本扩展侧栏发起的指定练习。划线译文和批注分开更新。剪藏和伴读抽屉跟随来源标签。Chrome 侧栏在浏览器手势内打开。单独广播划词引擎补丁。
 * [POS]: 分派内容脚本和扩展弹窗请求，复用本机桥接。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  localVoice,
  addHighlight,
  addVocabWord,
  analyzeSentence,
  applyPairingCode,
  askPage,
  autoPair,
  clipPage,
  openClippedArticle,
  practiceHighlight,
  deleteHighlight,
  explainWebImage,
  exportBilingualEpub,
  fetchAmbientConnections,
  fetchHighlightsByUrl,
  fetchVocabIndex,
  fetchWordAtlas,
  fetchWordAtlasAudio,
  fetchWordMemoryTips,
  getBridgeStatus,
  importPdfUrl,
  lookupText,
  markWordKnown,
  rateVocabWord,
  scanDifficultWords,
  searchKnowledge,
  setVocabFamiliarity,
  summarizePage,
  transcribeMediaUrl,
  translateBatch,
  updateHighlightNote,
  updateHighlightTranslation,
} from "../lib/sipBridge.ts";
import type { ClipDocument, ClipResult } from "../lib/clipReceipt";
import { getBrowserRuntime, loadSettings, saveSettings } from "../lib/storage.ts";
import type { GlossaryEntry, TranslatePersona, VocabIndexResponse } from "../lib/types";

let vocabCache: { ts: number; data: VocabIndexResponse } | null = null;
const VOCAB_CACHE_TTL_MS = 30_000;

async function getVocabIndexCached(force = false): Promise<VocabIndexResponse> {
  const now = Date.now();
  if (!force && vocabCache && now - vocabCache.ts < VOCAB_CACHE_TTL_MS) {
    return vocabCache.data;
  }
  const data = await fetchVocabIndex(false);
  vocabCache = { ts: now, data };
  return data;
}

async function broadcastToTabs(message: Record<string, unknown>): Promise<void> {
  const api = getBrowserRuntime();
  if (!api?.tabs?.query || !api?.tabs?.sendMessage) return;
  try {
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      if (typeof tab.id === "number") {
        void api.tabs.sendMessage(tab.id, message).catch(() => {});
      }
    }
  } catch {
    // Ignore restricted tabs
  }
}

type SourceTab = { id?: number; url?: string; windowId?: number };

function validBrowserId(value?: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

async function sendToTab(message: Record<string, unknown>, source?: SourceTab): Promise<unknown> {
  const tabs = getBrowserRuntime()?.tabs;
  if (!tabs?.sendMessage) return null;
  try {
    const tabId = source?.id ?? (await tabs.query({
      active: true,
      ...(validBrowserId(source?.windowId) ? { windowId: source.windowId } : { currentWindow: true }),
    }))[0]?.id;
    return validBrowserId(tabId) ? await tabs.sendMessage(tabId, message) : null;
  } catch {
    // 来源标签已关闭或未载入扩展。保留原目标。
    return null;
  }
}

async function openCompanionBrain(
  source?: SourceTab,
): Promise<{ ok: boolean; mode: "sidepanel" | "drawer"; error?: string }> {
  const chromeSidePanel = (
    globalThis as {
      chrome?: {
        sidePanel?: {
          open?: (opts: { windowId: number } | { tabId: number }) => Promise<void>;
        };
      };
    }
  ).chrome?.sidePanel;

  const target = validBrowserId(source?.id) ? { tabId: source.id }
    : validBrowserId(source?.windowId) ? { windowId: source.windowId } : null;
  if (target && typeof chromeSidePanel?.open === "function") {
    try {
      // Chrome 需要在浏览器命令或点击回调内调用。查询标签会打断这次手势。
      await chromeSidePanel.open(target);
      return { ok: true, mode: "sidepanel" };
    } catch {
      // Fall back to in-page drawer
    }
  }
  const drawer = await sendToTab({ type: "TOGGLE_COMPANION_DRAWER" }, source) as { ok?: boolean } | null;
  return drawer?.ok ? { ok: true, mode: "drawer" }
    : { ok: false, mode: "drawer", error: "无法打开此页的 Sip 伴读，请刷新原网页后重试" };
}

// -- 菜单、网页与弹窗都传入来源标签。只有缺少标签参数的快捷键查询一次。 --
async function clipSourceTab(source?: SourceTab): Promise<ClipResult> {
  const tabs = getBrowserRuntime()?.tabs;
  try {
    const tab = source ?? (await tabs?.query({ active: true, currentWindow: true }))?.[0];
    if (tabs && typeof tab?.id === "number") {
      const result = await tabs.sendMessage(tab.id, {
        type: "CLIP_PAGE_WITH_RECEIPT",
        sourceUrl: tab.url,
      }) as ClipResult | null;
      if (result) return result;
    }
  } catch {
    // 标签页关闭、刷新或浏览器限制注入时，不切换到别的页面重试。
  }
  return { ok: false, error: "无法读取此页，请刷新原网页后重试" };
}

function registerMenusAndCommands(): void {
  const api = getBrowserRuntime();
  if (api?.contextMenus?.removeAll && api?.contextMenus?.create) {
    api.contextMenus.removeAll(() => {
      api.contextMenus?.create({
        id: "sip-lookup",
        title: "用 Sip 查词 / 语境翻译",
        contexts: ["selection"],
      });
      api.contextMenus?.create({
        id: "sip-vision-image",
        title: "用 Sip 译图 / 解读图表",
        contexts: ["image"],
      });
      api.contextMenus?.create({
        id: "sip-companion",
        title: "打开 Sip 伴读大脑",
        contexts: ["page"],
      });
      api.contextMenus?.create({
        id: "sip-clip-page",
        title: "剪藏当前网页到 Sip 精读",
        contexts: ["page"],
      });
    });
    api.contextMenus.onClicked.addListener((info, tab) => {
      if (typeof tab?.id !== "number") return;
      if (info.menuItemId === "sip-lookup") {
        void api.tabs?.sendMessage(tab.id, {
          type: "OPEN_SELECTION_LOOKUP",
          text: info.selectionText ?? "",
        });
      } else if (info.menuItemId === "sip-vision-image") {
        const srcUrl = (info as { srcUrl?: string }).srcUrl ?? "";
        if (srcUrl) {
          void api.tabs?.sendMessage(tab.id, { type: "TRANSLATE_IMAGE", imageUrl: srcUrl });
        }
      } else if (info.menuItemId === "sip-companion") {
        void openCompanionBrain(tab);
      } else if (info.menuItemId === "sip-clip-page") {
        void clipSourceTab(tab);
      }
    });
  }

  api?.commands?.onCommand.addListener((command, tab?: SourceTab) => {
    if (command === "toggle-bilingual") {
      void sendToTab({ type: "TOGGLE_BILINGUAL" });
    } else if (command === "toggle-vocab-highlights") {
      void sendToTab({ type: "TOGGLE_VOCAB_HIGHLIGHTS" });
    } else if (command === "clip-page") {
      void clipSourceTab(tab);
    } else if (command === "open-companion") {
      void openCompanionBrain(tab);
    } else if (command === "open-spotlight") {
      void sendToTab({ type: "TOGGLE_SPOTLIGHT" });
    }
  });
}

async function handleMessage(
  msg: Record<string, unknown>,
  sender?: { tab?: SourceTab; url?: string },
): Promise<unknown> {
  const type = String(msg?.type ?? "");
  switch (type) {
    case "SIP_LOCAL_VOICE": {
      const popup = new URL("popup.html", location.href);
      return await localVoice(String(msg.action), msg.data, sender?.url === popup.href);
    }
    case "SIP_STATUS":
      return await getBridgeStatus();
    case "SIP_AUTO_PAIR":
      return await autoPair(typeof msg.url === "string" ? msg.url : undefined);
    case "SIP_APPLY_PAIR_CODE":
      return await applyPairingCode(String(msg.code ?? ""));
    case "SIP_GET_SETTINGS":
      return await loadSettings();
    case "SIP_SAVE_SETTINGS": {
      const patch = (msg.patch ?? {}) as Record<string, unknown>;
      const next = await saveSettings(patch);
      const selectionEngineOnly = Object.keys(patch).length === 1 && "selectionTranslateEngine" in patch;
      void broadcastToTabs(selectionEngineOnly
        ? { type: "SIP_SETTINGS_UPDATED", selectionTranslateEngine: next.selectionTranslateEngine }
        : { type: "SIP_SETTINGS_UPDATED", settings: next });
      return { ok: true, settings: next };
    }
    case "SIP_TRANSLATE_BATCH":
      return await translateBatch({
        texts: Array.isArray(msg.texts) ? (msg.texts as string[]) : [],
        target: typeof msg.target === "string" ? msg.target : "zh-CN",
        engine: (msg.engine as "auto" | "ai" | "google" | "microsoft" | "bilibili") ?? "auto",
        persona: (msg.persona as TranslatePersona) ?? "standard",
        glossary: Array.isArray(msg.glossary) ? (msg.glossary as GlossaryEntry[]) : [],
        title: typeof msg.title === "string" ? msg.title : "",
        force: Boolean(msg.force),
      });
    case "SIP_LOOKUP":
      return await lookupText({
        text: String(msg.text ?? ""),
        sentence: typeof msg.sentence === "string" ? msg.sentence : undefined,
        passage: typeof msg.passage === "string" ? msg.passage : undefined,
        title: typeof msg.title === "string" ? msg.title : undefined,
        target: typeof msg.target === "string" ? msg.target : "zh-CN",
        engine: (msg.engine as "auto" | "ai" | "google" | "microsoft" | "bilibili") ?? "auto",
        offlineOnly: Boolean(msg.offlineOnly),
        translateOnly: Boolean(msg.translateOnly),
        phraseCandidates: Array.isArray(msg.phraseCandidates)
          ? (msg.phraseCandidates as string[])
          : undefined,
      });
    case "SIP_ATLAS_LOOKUP":
      return await fetchWordAtlas(String(msg.word ?? ""));
    case "SIP_ATLAS_AUDIO":
      return await fetchWordAtlasAudio(
        String(msg.id ?? ""),
        (msg.kind as "uk" | "us" | "ex" | "ex2") ?? "us",
      );
    case "SIP_WORD_TIPS":
      return await fetchWordMemoryTips(
        String(msg.word ?? ""),
        typeof msg.sentence === "string" ? msg.sentence : "",
        Boolean(msg.force),
      );
    case "SIP_ANALYZE":
      return await analyzeSentence({
        sentence: String(msg.sentence ?? ""),
        context: typeof msg.context === "string" ? msg.context : undefined,
        title: typeof msg.title === "string" ? msg.title : undefined,
        force: Boolean(msg.force),
      });
    case "SIP_SCAN_DIFFICULT":
      return await scanDifficultWords(
        String(msg.text ?? ""),
        String(msg.level ?? "off"),
      );
    case "SIP_VOCAB_INDEX":
      return await getVocabIndexCached(Boolean(msg.force));
    case "SIP_VOCAB_ADD": {
      const res = await addVocabWord(msg as Parameters<typeof addVocabWord>[0]);
      vocabCache = null;
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_FAMILIARITY": {
      const res = await setVocabFamiliarity(String(msg.id ?? ""), Number(msg.level ?? 1));
      vocabCache = null;
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_RATE": {
      const res = await rateVocabWord(String(msg.id ?? ""), Number(msg.grade ?? 3));
      vocabCache = null;
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_VOCAB_KNOWN": {
      const res = await markWordKnown(String(msg.word ?? ""));
      vocabCache = null;
      void broadcastToTabs({ type: "SIP_VOCAB_UPDATED" });
      return res;
    }
    case "SIP_HIGHLIGHT_ADD":
      return await addHighlight(msg as Parameters<typeof addHighlight>[0]);
    case "SIP_HIGHLIGHTS_BY_URL":
      return await fetchHighlightsByUrl(String(msg.url ?? ""));
    case "SIP_HIGHLIGHT_UPDATE":
      return await updateHighlightNote(String(msg.id ?? ""), String(msg.note ?? ""));
    case "SIP_HIGHLIGHT_TRANSLATION":
      if (typeof msg.id !== "string" || typeof msg.previousQuoteZh !== "string" || typeof msg.quoteZh !== "string") {
        return { ok: false, error: "请重新选中原句。" };
      }
      return await updateHighlightTranslation(msg.id, msg.previousQuoteZh, msg.quoteZh);
    case "SIP_HIGHLIGHT_PRACTICE":
      if ((!sender?.tab && (!sender?.url || sender.url !== new URL("sidepanel.html", location.href).href))
          || typeof msg.id !== "string" || !msg.id.trim() || msg.id.length > 256) {
        return { ok: false, error: "请重新打开这条划线。" };
      }
      return await practiceHighlight(msg.id);
    case "SIP_HIGHLIGHT_DELETE":
      return await deleteHighlight(String(msg.id ?? ""));
    case "SIP_MEDIA_TRANSCRIBE_URL":
      return await transcribeMediaUrl(
        String(msg.url ?? ""),
        msg.autoTranscribe !== false,
      );
    case "SIP_VISION_TRANSLATE":
      return await explainWebImage({
        imageUrl: typeof msg.imageUrl === "string" ? msg.imageUrl : undefined,
        imageDataUrl: typeof msg.imageDataUrl === "string" ? msg.imageDataUrl : undefined,
        pageTitle: typeof msg.pageTitle === "string" ? msg.pageTitle : undefined,
        prompt: typeof msg.prompt === "string" ? msg.prompt : undefined,
      });
    case "SIP_KNOWLEDGE_SEARCH":
      return await searchKnowledge(
        String(msg.query ?? ""),
        Array.isArray(msg.types) ? (msg.types as string[]) : undefined,
        typeof msg.limit === "number" ? msg.limit : 16,
      );
    case "SIP_EXPORT_EPUB":
      return await exportBilingualEpub({
        title: String(msg.title ?? ""),
        author: typeof msg.author === "string" ? msg.author : undefined,
        url: String(msg.url ?? ""),
        html: String(msg.html ?? ""),
        coverTheme: typeof msg.coverTheme === "string" ? msg.coverTheme : undefined,
        addToBookshelf: msg.addToBookshelf !== false,
      });
    case "SIP_AMBIENT_SEARCH":
      return await fetchAmbientConnections({
        title: String(msg.title ?? ""),
        url: typeof msg.url === "string" ? msg.url : undefined,
        text: String(msg.text ?? ""),
        limit: typeof msg.limit === "number" ? msg.limit : 8,
      });
    case "SIP_AI_SUMMARIZE":
      return await summarizePage({
        title: String(msg.title ?? ""),
        url: String(msg.url ?? ""),
        text: String(msg.text ?? ""),
        kind: typeof msg.kind === "string" ? msg.kind : "web",
        force: Boolean(msg.force),
      });
    case "SIP_AI_ASK":
      return await askPage({
        title: String(msg.title ?? ""),
        url: String(msg.url ?? ""),
        text: String(msg.text ?? ""),
        question: String(msg.question ?? ""),
        history: Array.isArray(msg.history)
          ? (msg.history as Array<{ role: "user" | "assistant"; content: string }>)
          : undefined,
      });
    case "SIP_IMPORT_PDF_URL":
      return await importPdfUrl(
        String(msg.url ?? ""),
        typeof msg.title === "string" ? msg.title : undefined,
      );
    case "SIP_OPEN_COMPANION":
      return await openCompanionBrain(sender?.tab ?? {
        id: typeof msg.tabId === "number" ? msg.tabId : undefined,
        windowId: typeof msg.windowId === "number" ? msg.windowId : undefined,
      });
    case "SIP_OPEN_SPOTLIGHT":
      await sendToTab({ type: "TOGGLE_SPOTLIGHT" });
      return { ok: true };
    case "SIP_CLIP_PAGE":
      return clipSourceTab(sender?.tab ?? {
        id: typeof msg.tabId === "number" ? msg.tabId : undefined,
        url: typeof msg.sourceUrl === "string" ? msg.sourceUrl : undefined,
      });
    case "SIP_CLIP_INGEST": {
      const page = msg.page as ClipDocument | undefined;
      if (!sender?.tab || !page?.url) return { ok: false, error: "未收到网页正文" };
      return clipPage(page);
    }
    case "SIP_CLIP_OPEN":
      if (!sender?.tab || typeof msg.articleId !== "string" || !msg.articleId.trim()) {
        return { ok: false, error: "缺少剪藏编号" };
      }
      return openClippedArticle(msg.articleId);
    default:
      return { ok: false, error: `Unknown message type: ${type}` };
  }
}

export default defineBackground(() => {
  registerMenusAndCommands();
  const api = getBrowserRuntime();
  const usesPromiseApi =
    typeof (globalThis as { browser?: { runtime?: unknown } }).browser?.runtime !== "undefined";
  api?.runtime?.onMessage.addListener((rawMsg, sender, sendResponse) => {
    const msg = (rawMsg ?? {}) as Record<string, unknown>;
    if (!msg?.type || !String(msg.type).startsWith("SIP_")) {
      return undefined;
    }
    const promise = handleMessage(msg, sender as { tab?: SourceTab }).catch((err) => ({
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }));
    if (usesPromiseApi) {
      return promise;
    }
    void promise.then((res) => sendResponse(res));
    return true;
  });
});
