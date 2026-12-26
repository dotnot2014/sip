/**
 * [INPUT]: 网页正文、浏览器选区、键鼠事件和本地偏好。
 * [OUTPUT]: YouTube 视频按单集剪藏。剪藏传递正文范围与首发信息。核对来源后定位指定划线。划词操作条默认关闭，支持开启操作条或即刻译，并响应 Alt+T / Alt+Q / Alt+Enter 选区快捷键与伴读引用。按用户设置和本页临时选择挂载悬浮球。
 * [POS]: 页面入口。停用的网站不向伴读窗交付正文。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { buildCleanBilingualHtml, exportToSipEpub, extractReadingContext, openCleanPrintPdf } from "../lib/bilingualExporter";
import {
  BilingualPageController,
  findTranslatableBlockFromTarget,
  isCodeOrFormElement,
} from "../lib/bilingualPage";
import { installClipReceipt, youtubeWatchUrl } from "../lib/clipReceipt";
import { companionSourceKey } from "../lib/companionSessions";
import { CompanionDrawer } from "../lib/companionDrawer";
import { DifficultAnnotator } from "../lib/difficultAnnotator";
import { matchesDomain, normalizeHost, toggleDomainInList } from "../lib/domainRules";
import { FloatingPill } from "../lib/floatingPill";
import { ImageOverlay } from "../lib/imageOverlay";
import { InputTranslator } from "../lib/inputTranslator";
import { KnowledgeSpotlight } from "../lib/knowledgeSpotlight";
import { probePageMedia } from "../lib/mediaProbe";
import { PdfBanner } from "../lib/pdfBanner";
import { classifyPageLanguage } from "../lib/popupModel";
import { detectPdfOrArxivUrl } from "../lib/readability";
import { matchesShortcut, resolveEffectiveShortcuts } from "../lib/shortcuts";
import { attachTripleKeyListener, normalizeTripleKeyMap } from "../lib/tripleKey";
import { SelectionEngineChoice } from "../lib/selectionEngineChoice";
import { SelectionPopover, type PopoverOpenOptions } from "../lib/selectionPopover";
import { getBrowserRuntime, loadSettings, sendBgMessage } from "../lib/storage";
import {
  normalizeSelectionEngines,
  normalizeSelectionToolbarItems,
  normalizeSelectionTranslateEngine,
  normalizeVocabHighlightStyle,
} from "../lib/types";
import type {
  BilingualDisplayMode,
  DifficultMode,
  EnglishLevel,
  ExtSettings,
  PageContext,
  SelectionAskPayload,
  VocabIndexResponse,
} from "../lib/types";
import { readSelectionAnchor, readTranslatedSelection } from "../lib/selectionAnchor";
import { VocabHighlighter, wordAtPoint } from "../lib/vocabHighlighter";
import { WebHighlighter } from "../lib/webHighlighter";
import {readLocal} from "../lib/voicePanel";
import { YouTubeSubtitlesController } from "../lib/youtubeSubtitles";

function samplePageLanguage(): "zh" | "non-zh" {
  const parts: string[] = [];
  if (document.title) parts.push(document.title);
  const nodes = document.querySelectorAll("article p, main p, h1, h2, p");
  for (let i = 0; i < nodes.length && parts.length < 13; i += 1) {
    const t = (nodes[i]?.textContent || "").trim();
    if (t) parts.push(t);
  }
  const sample = parts.join(" ").slice(0, 600) || (document.body?.innerText || "").slice(0, 600);
  return classifyPageLanguage(sample, document.documentElement?.lang);
}

function extractPageHtmlForClip() {
  const video = youtubeWatchUrl(location.href);
  if (video) return {kind:"media" as const, url:location.href, title:document.title};
  const clean = buildCleanBilingualHtml("original");
  const siteName =
    document.querySelector('meta[property="og:site_name"]')?.getAttribute("content") ??
    location.hostname;
  const excerpt =
    document.querySelector('meta[name="description"]')?.getAttribute("content") ??
    document.querySelector('meta[property="og:description"]')?.getAttribute("content") ??
    "";
  return {
    ...clean,
    author: clean.author || undefined,
    siteName: clean.siteName || siteName,
    excerpt,
  };
}

export default defineContentScript({
  matches: ["http://*/*", "https://*/*"],
  runAt: "document_idle",
  async main() {
    let settings: ExtSettings = await loadSettings();
    const host = normalizeHost(location.hostname);
    const isDisabledOnHost = () =>
      !settings.enabled || matchesDomain(host, settings.disabledDomains);
    const isAutoOnHost = () =>
      !isDisabledOnHost() && matchesDomain(host, settings.autoBilingualDomains);

    const requestClip = installClipReceipt(extractPageHtmlForClip);
    const bilingual = new BilingualPageController();
    const highlighter = new VocabHighlighter();
    const webHighlights = new WebHighlighter();
    const imageOverlay = new ImageOverlay();
    const spotlight = new KnowledgeSpotlight();
    const inputTranslator = new InputTranslator();
    const popover = new SelectionPopover(new SelectionEngineChoice(
      () => settings,
      async (engine) => {
        const result = await sendBgMessage<{ ok: boolean; settings?: ExtSettings }>({
          type: "SIP_SAVE_SETTINGS", patch: { selectionTranslateEngine: engine },
        });
        if (!result?.ok || result.settings?.selectionTranslateEngine !== engine) {
          throw new Error("划词默认未保存");
        }
        settings = { ...settings, selectionTranslateEngine: engine };
      },
      async (engines) => {
        const result = await sendBgMessage<{ ok: boolean; settings?: ExtSettings }>({
          type: "SIP_SAVE_SETTINGS", patch: { selectionEngines: engines },
        });
        if (!result?.ok) throw new Error("划词多引擎偏好未保存");
        settings = { ...settings, selectionEngines: result.settings?.selectionEngines ?? engines };
      },
    ));
    const pdfBanner = new PdfBanner();

    attachTripleKeyListener(
      () => normalizeTripleKeyMap(settings.tripleKeyMap),
      () =>
        Boolean(settings.tripleKeyEnabled) &&
        !isDisabledOnHost() &&
        !matchesDomain(host, settings.tripleKeyDisabledDomains ?? []),
      (cmd) => {
        if (cmd === "bilingual") {
          if (!toggleFromSelection()) {
            bilingual.toggle();
            floatingPill.refresh();
          }
        } else if (cmd === "companion") {
          if (drawer.isOpen()) drawer.close();
          else void sendBgMessage({ type: "SIP_OPEN_COMPANION", toggle: true }).catch(() => {});
        } else if (cmd === "clip") {
          void requestClip(location.href);
        } else if (cmd === "vocab") {
          const next = !settings.vocabHighlightEnabled;
          settings = { ...settings, vocabHighlightEnabled: next };
          highlighter.setEnabled(next);
          if (next) void refreshVocab(false);
        }
      },
    );

    const extractPageContext = async (): Promise<PageContext> => {
      const text = extractReadingContext();
      const platform = ytSubs.getPlatform();
      const transcript = platform ? await ytSubs.ensureTranscriptText() : "";
      return {
        url: location.href,
        title: document.title || location.href,
        text,
        isVideo: Boolean(platform),
        videoPlatform: platform,
        transcript: transcript || undefined,
      };
    };

    const locateQuote = (id: string, url: string) =>
      !isDisabledOnHost() && settings.webHighlightsEnabled &&
      companionSourceKey(url) === companionSourceKey(location.href) && webHighlights.jumpToHighlight(id);

    const studySelection = (url: string) => {
      if (isDisabledOnHost() || companionSourceKey(url) !== companionSourceKey(location.href)) return "";
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount !== 1) return "";
      const range = sel.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const el = node instanceof Element ? node : node.parentElement;
      if (!el || isCodeOrFormElement(el) || el.closest(".sip-ext-root,input,textarea,select,[contenteditable]")) return "";
      const text = range.toString().trim();
      return text.length <= 18000 ? text : "";
    };

    const drawer = new CompanionDrawer(extractPageContext, () => {
      void refreshVocab(true);
    }, {
      locate: async (id, url) => locateQuote(id, url),
      selection: async url => studySelection(url),
    }, (id, url) => {
      if (!url || companionSourceKey(url) === companionSourceKey(location.href)) {
        webHighlights.removeLocalItem(id);
        floatingPill.refresh();
      }
    });

    const difficult = new DifficultAnnotator((hit) => {
      if (isDisabledOnHost()) return;
      void popover.open({
        text: hit.word,
        sentence: hit.sentence,
        rect: hit.rect,
        sourceKind: ytSubs.getPlatform() ?? "web",
        sourceUrl: location.href,
        sourceTitle: document.title,
        targetLang: settings.targetLang,
        toolbarItems: normalizeSelectionToolbarItems(settings.selectionToolbarItems),
        onAskSelection: sendAskSelection,
        onSearchSip: (query: string) => {
          spotlight.open(query);
        },
        onVocabChanged: () => {
          difficult.removeLemma(hit.word);
          void refreshVocab(true);
        },
      });
    });

    const ytSubs = new YouTubeSubtitlesController(
      (hit) => {
        if (isDisabledOnHost()) return;
        void popover.open({
          text: hit.word,
          sentence: hit.sentence,
          rect: hit.rect,
          sourceKind: hit.platform,
          sourceUrl: hit.sourceUrl,
          sourceTitle: hit.videoTitle,
          timestampSec: hit.timestampSec,
          thumbnail: hit.thumbnail,
          targetLang: settings.targetLang,
          onAskSelection: sendAskSelection,
          onVocabChanged: () => void refreshVocab(true),
        });
      },
      () => {
        void requestClip();
      },
      () => {
        void sendBgMessage({ type: "SIP_OPEN_COMPANION" }).catch(() => {});
      },
      (payload) => {
        sendAskSelection({
          text: payload.quote,
          translation: payload.translation,
          url: payload.sourceUrl,
        });
      },
    );

    let pillHiddenUntilReload = false;
    const floatingPill = new FloatingPill({
      getState: () => ({
        active: bilingual.isActive(),
        displayMode: bilingual.getDisplayMode(),
        highlights: webHighlights.getItems(),
      }),
      onSetMode: (mode) => {
        if (mode === "off") {
          bilingual.disable();
        } else {
          settings = { ...settings, bilingualDisplayMode: mode };
          bilingual.enable(mode);
          void sendBgMessage({
            type: "SIP_SAVE_SETTINGS",
            patch: { bilingualDisplayMode: mode },
          });
        }
        floatingPill.refresh();
      },
      onOpenCompanion: () => {
        void sendBgMessage({ type: "SIP_OPEN_COMPANION" });
      },
      onOpenSpotlight: () => {
        spotlight.toggle();
      },
      onJumpHighlight: (id) => {
        webHighlights.jumpToHighlight(id);
      },
      onExportEpub: () => exportToSipEpub(),
      onExportPdf: () => openCleanPrintPdf(),
      onClipPage: requestClip,
      onHide: async (scope) => {
        if (scope === "page") {
          pillHiddenUntilReload = true;
          syncFloatingPill();
          return;
        }
        const patch = scope === "all"
          ? { showFloatingPill: false }
          : { hiddenPillDomains: toggleDomainInList(host, settings.hiddenPillDomains) };
        const result = await sendBgMessage<{ ok: boolean }>({ type: "SIP_SAVE_SETTINGS", patch });
        if (!result?.ok) throw new Error("未保存悬浮球设置");
      },
      onTopChange: (pct) => {
        settings = { ...settings, floatingPillTop: pct };
        void sendBgMessage({
          type: "SIP_SAVE_SETTINGS",
          patch: { floatingPillTop: pct },
        });
      },
    });

    function syncFloatingPill(): void {
      const showPill =
        !isDisabledOnHost() &&
        settings.showFloatingPill &&
        !pillHiddenUntilReload &&
        !matchesDomain(host, settings.hiddenPillDomains) &&
        !ytSubs.isSupportedVideoPage();
      if (showPill) {
        floatingPill.mount(settings.floatingPillTop);
      } else {
        floatingPill.unmount();
      }
    }

    function applySettings(next: ExtSettings): void {
      if (!next.showFloatingPill) pillHiddenUntilReload = false;
      settings = next;
      const active = !isDisabledOnHost();
      bilingual.setOptions({
        style: next.bilingualStyle,
        displayMode: next.bilingualDisplayMode,
        engine: next.translateEngine,
        persona: next.translatePersona,
        glossary: next.glossary,
        targetLang: next.targetLang,
      });
      if (!active && bilingual.isActive()) {
        bilingual.disable();
      }
      highlighter.setStyle(normalizeVocabHighlightStyle(next.vocabHighlightStyle));
      highlighter.setEnabled(active && next.vocabHighlightEnabled);
      webHighlights.setEnabled(active && next.webHighlightsEnabled);
      imageOverlay.setEnabled(active && next.imageTranslateHover);
      difficult.setConfig(active ? next.englishLevel : "off", next.difficultMode);
      inputTranslator.setOptions({
        enabled: active && next.inputTranslateEnabled,
        engine: next.translateEngine,
      });
      ytSubs.setOptions({
        active,
        enabled: active && next.youtubeDualSubEnabled,
        style: next.youtubeStyle,
        blurZh: next.youtubeBlurZh,
        fontScale: next.youtubeFontScale,
        engine: next.translateEngine,
        smartMergeCaptions: next.smartMergeCaptions,
      });
      syncFloatingPill();
    }

    async function refreshVocab(force = false): Promise<void> {
      if (isDisabledOnHost()) return;
      try {
        const res = await sendBgMessage<VocabIndexResponse>({
          type: "SIP_VOCAB_INDEX",
          force,
        });
        if (res?.ok && Array.isArray(res.items)) {
          highlighter.setItems(res.items);
          ytSubs.setVocabMap(highlighter.getLookupMap());
        }
      } catch {
        // Sip may not be running yet; silently stay idle
      }
    }

    applySettings(settings);
    if (!isDisabledOnHost()) {
      if (settings.vocabHighlightEnabled) {
        void refreshVocab(false);
      }
      if (settings.webHighlightsEnabled) {
        void webHighlights.syncFromSip(location.href).then(() => floatingPill.refresh());
      }
      if (isAutoOnHost()) {
        bilingual.enable(settings.bilingualDisplayMode);
        floatingPill.refresh();
      }
      pdfBanner.maybeMount();
    }

    // SPA navigation guard: clear stale state & re-sync highlights cleanly
    let lastHref = location.href;
    const handleRouteChange = () => {
      if (location.href === lastHref) return;
      lastHref = location.href;
      requestClip.reset();
      ytSubs.refreshPage();
      popover.hide();
      bilingual.resetForNavigation(isAutoOnHost());
      webHighlights.clear();
      if (!isDisabledOnHost() && settings.webHighlightsEnabled) {
        void webHighlights.syncFromSip(location.href).then(() => floatingPill.refresh());
      }
      syncFloatingPill();
      pdfBanner.maybeMount();
    };
    window.addEventListener("popstate", handleRouteChange);
    window.addEventListener("hashchange", handleRouteChange);
    window.setInterval(handleRouteChange, 650);

    // Selection handling respects selectionActionMode:
    // - "off" (default): zero popup and zero lookup on mouse selection; use Alt+T / Alt+Q / Alt+Enter / context menu.
    // - "toolbar": show [AI 问答 | 翻译] capsule without firing lookup until clicked.
    // - "instant": immediately open contextual lookup card on selection.
    let selTimer: number | null = null;
    const sendAskSelection = (payload: string | SelectionAskPayload) => {
      const normalized = typeof payload === "string"
        ? { text: payload, url: location.href }
        : payload;
      const text = normalized.text.trim();
      if (!text) return;
      void sendBgMessage({
        type: "SIP_ASK_SELECTION",
        text,
        url: normalized.url || location.href,
        ...(normalized.translation?.trim() ? { translation: normalized.translation.trim() } : {}),
        ...(normalized.engineLabel?.trim() ? { engineLabel: normalized.engineLabel.trim() } : {}),
        ...(normalized.question?.trim() ? { question: normalized.question.trim() } : {}),
      }).catch(() => {});
    };

    function buildSelectionOptions(): PopoverOpenOptions | null {
      if (isDisabledOnHost()) return null;
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
      const range = sel.getRangeAt(0);
      const ancestorEl =
        range.commonAncestorContainer instanceof Element
          ? range.commonAncestorContainer
          : range.commonAncestorContainer.parentElement;
      if (ancestorEl && isCodeOrFormElement(ancestorEl)) return null;
      if (ancestorEl?.closest?.(".sip-ext-root")) return null;

      const translatedSelection = readTranslatedSelection(range);
      const anchor = translatedSelection ? null : readSelectionAnchor(range);
      if (!translatedSelection && (!anchor || anchor.text.length < 2)) return null;
      const text = translatedSelection?.selected ?? anchor?.text ?? "";
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return null;

      return {
        text,
        sentence: anchor?.sentence,
        prefix: anchor?.prefix,
        suffix: anchor?.suffix,
        translatedSelection: translatedSelection ?? undefined,
        rect,
        sourceKind: (ytSubs.getPlatform() ?? "web") as "web" | "youtube" | "bilibili" | "netflix",
        sourceUrl: location.href,
        sourceTitle: document.title,
        targetLang: settings.targetLang,
        toolbarItems: normalizeSelectionToolbarItems(settings.selectionToolbarItems),
        onAskSelection: sendAskSelection,
        onSearchSip: (query: string) => {
          spotlight.open(query);
        },
        onVocabChanged: () => {
          void refreshVocab(true);
          if (settings.englishLevel !== "off") {
            difficult.removeLemma(text);
          }
        },
        onHighlightAdded: (hl: import("../lib/types").WebHighlightItem) => {
          webHighlights.addLocalItem(hl);
          floatingPill.refresh();
          const captured = {
            id: hl.id,
            quoteOrig: hl.quoteOrig,
            quoteZh: hl.quoteZh,
            note: hl.note,
            color: hl.color,
            sourceUrl: hl.sourceUrl || location.href,
            sourceTitle: hl.sourceTitle || document.title,
          };
          drawer.captureHighlight(captured);
          void sendBgMessage({
            type: "SIP_COMPANION_CAPTURE_HIGHLIGHT",
            url: location.href,
            highlight: captured,
          }).catch(() => {});
        },
        onHighlightRemoved: (id: string) => {
          webHighlights.removeLocalItem(id);
          drawer.removeHighlight(id);
          floatingPill.refresh();
        },
        onJumpToHighlight: (id: string) => {
          webHighlights.jumpToHighlight(id);
        },
      };
    }

    function openFromSelection(): boolean {
      const opts = buildSelectionOptions();
      if (!opts) return false;
      void popover.open(opts);
      return true;
    }

    function toggleFromSelection(): boolean {
      const selText = window.getSelection()?.toString().trim() ?? "";
      if (popover.isOpen() && (!selText || selText === popover.currentText())) {
        popover.hide();
        return true;
      }
      return openFromSelection();
    }

    function openSelectionToolbar(): boolean {
      const opts = buildSelectionOptions();
      if (!opts) return false;
      popover.showTriggerPill(opts);
      return true;
    }

    function triggerSelectionByMode(): void {
      if (settings.selectionActionMode === "toolbar") {
        openSelectionToolbar();
      } else if (settings.selectionActionMode === "instant") {
        openFromSelection();
      }
    }

    // 显式快捷键操作当前页与已有选区（全部支持可逆切换）：
    // - 支持用户在设置页自定义并即时生效（默认 ⌥⇧T / ⌥⇧Q / ⌥⇧B / ⌥⇧S / ⌥Enter / ⌘⇧K）
    // - 保留 Alt+T / Alt+Q 单修饰选区快捷键兼容
    window.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.repeat || ev.defaultPrevented) return;
      const target = ev.composedPath()[0];
      const inEditable = target instanceof HTMLElement &&
        (target.isContentEditable || Boolean(target.closest("input, textarea, select, [role='textbox']")));
      if (inEditable) return;
      const inSipUi = target instanceof HTMLElement && Boolean(target.closest(".sip-ext-root"));
      const eff = resolveEffectiveShortcuts(settings.customShortcuts);
      let handled = false;
      if (!isDisabledOnHost() && matchesShortcut(ev, eff["open-companion"])) {
        if (drawer.isOpen()) {
          drawer.close();
        } else {
          void sendBgMessage({ type: "SIP_OPEN_COMPANION", toggle: true }).catch(() => {});
        }
        handled = true;
      } else if (!isDisabledOnHost() && matchesShortcut(ev, eff["toggle-bilingual"])) {
        if (!toggleFromSelection() && !inSipUi) {
          bilingual.toggle();
          floatingPill.refresh();
        }
        handled = true;
      } else if (matchesShortcut(ev, eff["selection-translate"])) {
        if (!toggleFromSelection()) return;
        handled = true;
      } else if (inSipUi) {
        return;
      } else if (target instanceof HTMLElement && target.closest("a[href], button")) {
        return;
      } else if (!isDisabledOnHost() && matchesShortcut(ev, eff["clip-page"])) {
        void requestClip(location.href);
        handled = true;
      } else if (!isDisabledOnHost() && matchesShortcut(ev, eff["ask-selection"])) {
        const selectedText = studySelection(location.href);
        if (!selectedText) {
          if (drawer.isOpen()) {
            drawer.close();
            handled = true;
          } else {
            return;
          }
        } else {
          popover.hide();
          void sendBgMessage({
            type: "SIP_ASK_SELECTION",
            text: selectedText,
            url: location.href,
          }).catch(() => {});
          handled = true;
        }
      } else if (ev.altKey && !ev.shiftKey && !ev.ctrlKey && !ev.metaKey) {
        if (ev.code === "KeyT") {
          if (!toggleFromSelection()) return;
          handled = true;
        } else if (ev.code === "KeyQ") {
          if (isDisabledOnHost()) return;
          const selectedText = studySelection(location.href);
          if (!selectedText) return;
          popover.hide();
          void sendBgMessage({
            type: "SIP_ASK_SELECTION",
            text: selectedText,
            url: location.href,
          }).catch(() => {});
          handled = true;
        }
      }
      if (!handled) return;
      if (selTimer !== null) {
        window.clearTimeout(selTimer);
        selTimer = null;
      }
      ev.preventDefault();
      ev.stopPropagation();
    }, true);

    document.addEventListener("dblclick", (ev) => {
      if (isDisabledOnHost() || settings.selectionActionMode === "off") return;
      const target = ev.target as HTMLElement | null;
      if (
        target?.closest?.(".sip-ext-root, .sip-ext-gloss, input, textarea, select, pre, code, [contenteditable='true']")
      ) {
        return;
      }
      if (selTimer !== null) {
        window.clearTimeout(selTimer);
        selTimer = null;
      }
      window.setTimeout(() => triggerSelectionByMode(), 20);
    });

    document.addEventListener("mouseup", (ev) => {
      if (isDisabledOnHost() || ev.button !== 0 || settings.selectionActionMode === "off") return;
      const target = ev.target as HTMLElement | null;
      if (
        target?.closest?.(".sip-ext-root, .sip-ext-gloss, input, textarea, select, pre, code, [contenteditable='true']")
      ) {
        return;
      }
      if (selTimer !== null) window.clearTimeout(selTimer);
      // Pure link click without dragging text should never trigger popover
      const isInteractive = Boolean(target?.closest?.("a, button, [role='link'], [role='button']"));
      selTimer = window.setTimeout(() => {
        selTimer = null;
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed) return;
        if (isInteractive && sel.toString().trim().length < 2) return;
        triggerSelectionByMode();
      }, 90);
    });

    // Shift 翻译鼠标所在段落。Option/Alt 悬停查词。
    let hoverWordTimer: number | null = null;
    let lastHoverWord = "";
    let lastPointer: { x: number; y: number } | null = null;
    let shiftHoverTimer: number | null = null;
    let shiftPressTimer: number | null = null;
    let shiftForReading = false;
    let lastShiftBlock: HTMLElement | null = null;
    const translatingShiftBlocks = new WeakSet<HTMLElement>();

    function cancelShiftTimers(): void {
      if (shiftHoverTimer !== null) window.clearTimeout(shiftHoverTimer);
      if (shiftPressTimer !== null) window.clearTimeout(shiftPressTimer);
      shiftHoverTimer = null;
      shiftPressTimer = null;
    }

    function translateHoveredParagraph(): void {
      if (!lastPointer || !document.hasFocus() || isDisabledOnHost() || !settings.shiftHoverParagraph) return;
      const focused = document.activeElement;
      if (focused && focused !== document.body && focused !== document.documentElement) return;
      if (window.getSelection()?.isCollapsed === false) return;
      const target = document.elementFromPoint(lastPointer.x, lastPointer.y);
      if (!target || target.closest(".sip-ext-root")) return;
      const block = findTranslatableBlockFromTarget(target, settings.targetLang);
      if (!block || block === lastShiftBlock || translatingShiftBlocks.has(block)) return;
      lastShiftBlock = block;
      translatingShiftBlocks.add(block);
      void bilingual.translateSingleElement(block).finally(() => translatingShiftBlocks.delete(block));
    }

    document.addEventListener("mousemove", (ev) => {
      lastPointer = { x: ev.clientX, y: ev.clientY };
      if (isDisabledOnHost()) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".sip-ext-root")) return;

      if (shiftForReading && ev.shiftKey && !ev.buttons) {
        if (shiftHoverTimer !== null) window.clearTimeout(shiftHoverTimer);
        shiftHoverTimer = window.setTimeout(() => {
          shiftHoverTimer = null;
          translateHoveredParagraph();
        }, 240);
        return;
      }

      if (settings.hoverModifier === "off") return;
      if (settings.hoverModifier === "alt" && !ev.altKey) return;
      if (hoverWordTimer !== null) window.clearTimeout(hoverWordTimer);
      hoverWordTimer = window.setTimeout(() => {
        hoverWordTimer = null;
        const hit = wordAtPoint(ev.clientX, ev.clientY);
        if (!hit) { lastHoverWord = ""; return; }
        const hoverKey = JSON.stringify([hit.word, hit.prefix, hit.suffix, hit.rect.left, hit.rect.top]);
        if (lastHoverWord === hoverKey) return;
        lastHoverWord = hoverKey;
        void popover.open({
          prefix: hit.prefix,
          suffix: hit.suffix,
          onAskSelection: sendAskSelection,
          onHighlightAdded: (hl) => {
            webHighlights.addLocalItem(hl);
            floatingPill.refresh();
            const captured = {
              id: hl.id,
              quoteOrig: hl.quoteOrig,
              quoteZh: hl.quoteZh,
              note: hl.note,
              color: hl.color,
              sourceUrl: hl.sourceUrl || location.href,
              sourceTitle: hl.sourceTitle || document.title,
            };
            drawer.captureHighlight(captured);
            void sendBgMessage({
              type: "SIP_COMPANION_CAPTURE_HIGHLIGHT",
              url: location.href,
              highlight: captured,
            }).catch(() => {});
          },
          onJumpToHighlight: (id) => { webHighlights.jumpToHighlight(id); },
          text: hit.word,
          sentence: hit.sentence,
          rect: hit.rect,
          sourceKind: ytSubs.getPlatform() ?? "web",
          sourceUrl: location.href,
          sourceTitle: document.title,
          targetLang: settings.targetLang,
          onVocabChanged: () => void refreshVocab(true),
        });
      }, 220);
    });

    document.addEventListener("keydown", (ev) => {
      if (ev.key !== "Shift") {
        shiftForReading = false;
        cancelShiftTimers();
        return;
      }
      if (ev.repeat || ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.isComposing) return;
      if (!settings.shiftHoverParagraph || isDisabledOnHost()) return;
      shiftForReading = true;
      // 短暂等待组合键的下一个按键。单独轻按会在松开时立即翻译。
      shiftPressTimer = window.setTimeout(() => {
        shiftPressTimer = null;
        translateHoveredParagraph();
      }, 75);
    });

    document.addEventListener("keyup", (ev) => {
      if (ev.key !== "Shift") return;
      if (shiftPressTimer !== null) translateHoveredParagraph();
      shiftForReading = false;
      cancelShiftTimers();
      lastShiftBlock = null;
    });

    const resetReadingPointer = () => {
      lastPointer = null;
      shiftForReading = false;
      cancelShiftTimers();
      lastShiftBlock = null;
    };
    document.documentElement.addEventListener("mouseleave", resetReadingPointer);
    window.addEventListener("blur", resetReadingPointer);

    // Global Sip Knowledge Spotlight (default Cmd/Ctrl+Shift+K, customizable in Options)
    document.addEventListener("keydown", (ev) => {
      if (ev.isComposing || ev.repeat) return;
      const eff = resolveEffectiveShortcuts(settings.customShortcuts);
      if (matchesShortcut(ev, eff["open-spotlight"])) {
        ev.preventDefault();
        spotlight.toggle();
      }
    });

    // Click on persistent web highlight, CSS.highlights vocab word, or difficult word
    document.addEventListener("click", (ev) => {
      if (isDisabledOnHost()) return;
      const target = ev.target as HTMLElement | null;
      if (target?.closest?.(".sip-ext-root, .sip-ext-gloss, a, button, input, textarea, select")) {
        return;
      }
      if ((window.getSelection()?.toString().trim() ?? "").length > 0) return;

      if (settings.webHighlightsEnabled && webHighlights.handleClick(ev.clientX, ev.clientY)) {
        return;
      }

      if (settings.vocabHighlightEnabled) {
        const vocabHit = highlighter.findVocabAtPoint(ev.clientX, ev.clientY);
        if (vocabHit) {
          void popover.open({
            text: vocabHit.surface,
            sentence: vocabHit.sentence,
            rect: vocabHit.rect,
            sourceKind: ytSubs.getPlatform() ?? "web",
            sourceUrl: location.href,
            sourceTitle: document.title,
            targetLang: settings.targetLang,
            onAskSelection: sendAskSelection,
            onVocabChanged: () => void refreshVocab(true),
          });
          return;
        }
      }
      if (settings.englishLevel !== "off" && settings.difficultMode === "highlight") {
        const diffHit = difficult.findDifficultAtPoint(ev.clientX, ev.clientY);
        if (diffHit) {
          void popover.open({
            text: diffHit.surface,
            sentence: diffHit.sentence,
            rect: diffHit.rect,
            sourceKind: ytSubs.getPlatform() ?? "web",
            sourceUrl: location.href,
            sourceTitle: document.title,
            targetLang: settings.targetLang,
            onAskSelection: sendAskSelection,
            onVocabChanged: () => {
              difficult.removeLemma(diffHit.item.lemma);
              void refreshVocab(true);
            },
          });
        }
      }
    });

    // Safari Promise API + Chrome callback API safe listener
    const api = getBrowserRuntime();
    const usesPromiseApi =
      typeof (globalThis as { browser?: { runtime?: unknown } }).browser?.runtime !== "undefined";
    const reply = (sendResponse: (r: unknown) => void, payload: unknown) => {
      if (usesPromiseApi) return Promise.resolve(payload);
      sendResponse(payload);
      return undefined;
    };

    api?.runtime?.onMessage.addListener((rawMsg, _sender, sendResponse) => {
      const msg = (rawMsg ?? {}) as Record<string, unknown>;
      switch (msg.type) {
        case "LOCAL_VOICE": {
          const ok=!isDisabledOnHost() && msg.url===location.href;
          if (ok) {
            if (msg.action==="media") ytSubs.transcribe();
            else readLocal(String(msg.action));
          }
          return reply(sendResponse,{ok});
        }
        case "GET_TAB_STATE":
          return reply(sendResponse, {
            ok: true,
            host,
            bilingualActive: bilingual.isActive(),
            displayMode: bilingual.getDisplayMode(),
            vocabHighlightEnabled: settings.vocabHighlightEnabled,
            vocabHitCount: ytSubs.getPlatform() ? ytSubs.getVocabHitCount() : highlighter.getLastHitCount(),
            difficultHitCount: difficult.getLastHitCount(),
            isYouTube: ytSubs.isYouTubeWatch(),
            videoPlatform: ytSubs.getPlatform(),
            pdfInfo: detectPdfOrArxivUrl(location.href, document.contentType),
            isAutoDomain: matchesDomain(host, settings.autoBilingualDomains),
            isDisabledDomain: matchesDomain(host, settings.disabledDomains),
            pageLang: samplePageLanguage(),
            highlightCount: webHighlights.getItems().length,
          });
        case "TOGGLE_BILINGUAL": {
          if (msg.preferSelection === true && !isDisabledOnHost() && toggleFromSelection()) {
            return reply(sendResponse, { ok: true, active: bilingual.isActive(), selectionOpened: true });
          }
          const active = bilingual.toggle();
          floatingPill.refresh();
          return reply(sendResponse, { ok: true, active });
        }
        case "SET_DISPLAY_MODE": {
          const mode = msg.mode as BilingualDisplayMode | "off";
          if (mode === "off") {
            bilingual.disable();
            floatingPill.refresh();
            return reply(sendResponse, { ok: true, active: false, mode: "off" });
          }
          settings = { ...settings, bilingualDisplayMode: mode };
          bilingual.setOptions({ displayMode: mode });
          if (!bilingual.isActive()) bilingual.enable(mode);
          floatingPill.refresh();
          return reply(sendResponse, { ok: true, active: bilingual.isActive(), mode });
        }
        case "SET_BILINGUAL_STYLE": {
          const style = msg.style as ExtSettings["bilingualStyle"];
          bilingual.setOptions({ style });
          return reply(sendResponse, { ok: true });
        }
        case "TOGGLE_VOCAB_HIGHLIGHTS": {
          const nextEnabled = !settings.vocabHighlightEnabled;
          settings = { ...settings, vocabHighlightEnabled: nextEnabled };
          highlighter.setEnabled(!isDisabledOnHost() && nextEnabled);
          if (!isDisabledOnHost() && nextEnabled) void refreshVocab(false);
          return reply(sendResponse, {
            ok: true,
            enabled: nextEnabled,
            count: highlighter.getLastHitCount(),
          });
        }
        case "REFRESH_VOCAB_HIGHLIGHTS": {
          const promise = refreshVocab(true).then(() => ({
            ok: true,
            count: highlighter.getLastHitCount(),
          }));
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "SET_DIFFICULT_CONFIG": {
          const level = msg.level as EnglishLevel;
          const mode = msg.mode as DifficultMode;
          settings = { ...settings, englishLevel: level, difficultMode: mode };
          difficult.setConfig(isDisabledOnHost() ? "off" : level, mode);
          const promise = difficult.refresh().then((count) => ({ ok: true, count }));
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "OPEN_SELECTION_LOOKUP": {
          const sel = window.getSelection();
          const text = String(msg.text ?? sel?.toString() ?? "").trim();
          if (sel && !sel.isCollapsed && sel.rangeCount && sel.toString().trim() === text) {
            if (selTimer !== null) window.clearTimeout(selTimer);
            openFromSelection();
          } else if (text) {
            const rect =
              sel && sel.rangeCount > 0
                ? sel.getRangeAt(0).getBoundingClientRect()
                : new DOMRect(window.innerWidth / 2 - 100, 120, 200, 24);
            void popover.open({
              text,
              sentence: text,
              rect,
              sourceKind: ytSubs.getPlatform() ?? "web",
              sourceUrl: location.href,
              sourceTitle: document.title,
              targetLang: settings.targetLang,
              onAskSelection: sendAskSelection,
              onVocabChanged: () => void refreshVocab(true),
            });
          }
          return reply(sendResponse, { ok: true });
        }
        case "TOGGLE_COMPANION_DRAWER": {
          if (isDisabledOnHost()) return reply(sendResponse, { ok: false, open: false });
          if (msg.tab === "ai" || msg.tab === "notes" || msg.tab === "vocab") {
            drawer.openTab(msg.tab);
            return reply(sendResponse, { ok: true, open: true });
          }
          if (!isDisabledOnHost()) {
            const selText = studySelection(location.href);
            if (selText) {
              popover.hide();
              drawer.openWithQuote(selText, location.href);
              return reply(sendResponse, { ok: true, open: true, quoted: true });
            }
          }
          const open = drawer.toggle();
          return reply(sendResponse, { ok: true, open });
        }
        case "READ_SELECTION_FOR_ASK": {
          if (isDisabledOnHost()) return reply(sendResponse, { ok: true, text: "", url: location.href });
          const text = studySelection(location.href);
          if (text) popover.hide();
          return reply(sendResponse, { ok: true, text, url: location.href });
        }
        case "OPEN_COMPANION_ASK_SELECTION": {
          if (isDisabledOnHost()) return reply(sendResponse, { ok: false, open: false });
          const text = String(msg.text ?? "").trim() || studySelection(location.href);
          const handoff = {
            ...(typeof msg.translation === "string" && msg.translation.trim() ? { translation: msg.translation.trim() } : {}),
            ...(typeof msg.engineLabel === "string" && msg.engineLabel.trim() ? { engineLabel: msg.engineLabel.trim() } : {}),
            ...(typeof msg.question === "string" && msg.question.trim() ? { question: msg.question.trim() } : {}),
          };
          popover.hide();
          drawer.openWithQuote(text, location.href, Object.keys(handoff).length ? handoff : undefined);
          return reply(sendResponse, { ok: true, open: true, quoted: Boolean(text) });
        }
        case "TOGGLE_SPOTLIGHT": {
          spotlight.toggle();
          return reply(sendResponse, { ok: true });
        }
        case "TRANSLATE_IMAGE": {
          const imageUrl = String(msg.imageUrl ?? "");
          if (imageUrl) void imageOverlay.translateImageUrl(imageUrl);
          return reply(sendResponse, { ok: true });
        }
        case "OPEN_PRINT_PDF": {
          openCleanPrintPdf();
          return reply(sendResponse, { ok: true });
        }
        case "EXPORT_EPUB": {
          const promise = exportToSipEpub();
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "READ_STUDY_SELECTION":
          return reply(sendResponse, {text: typeof msg.url === "string" ? studySelection(msg.url) : ""});
        case "LOCATE_STUDY_QUOTE":
          return reply(sendResponse, {ok: typeof msg.id === "string" && msg.id.length <= 256 &&
            typeof msg.url === "string" && locateQuote(msg.id, msg.url)});
        case "REMOVE_PAGE_HIGHLIGHT":
          if (typeof msg.id === "string" && msg.id &&
              (!msg.url || typeof msg.url === "string" && companionSourceKey(msg.url) === companionSourceKey(location.href))) {
            webHighlights.removeLocalItem(msg.id);
            floatingPill.refresh();
          }
          return reply(sendResponse, { ok: true });
        case "EXPORT_HIGHLIGHTS_MD":
          return reply(sendResponse, { ok: true, markdown: webHighlights.exportPageHighlightsMarkdown() });
        case "EXTRACT_PAGE_CONTEXT": {
          if (isDisabledOnHost()) return reply(sendResponse, null);
          const promise = extractPageContext();
          if (usesPromiseApi) return promise;
          void promise.then((res) => sendResponse(res));
          return true;
        }
        case "EXTRACT_PAGE_FOR_CLIP":
          return reply(sendResponse, extractPageHtmlForClip());
        case "PROBE_PAGE_MEDIA":
          return reply(sendResponse, { ok: true, media: probePageMedia(document, location.href) });
        case "SIP_VOCAB_UPDATED":
          void refreshVocab(true);
          return undefined;
        case "SIP_SETTINGS_UPDATED":
          if (msg.settings) {
            applySettings(msg.settings as ExtSettings);
          } else if ("selectionTranslateEngine" in msg || "selectionEngines" in msg) {
            settings = {
              ...settings,
              ...("selectionTranslateEngine" in msg
                ? { selectionTranslateEngine: normalizeSelectionTranslateEngine(msg.selectionTranslateEngine) }
                : {}),
              ...("selectionEngines" in msg
                ? { selectionEngines: normalizeSelectionEngines(msg.selectionEngines) }
                : {}),
            };
            popover.refreshEnginePreference();
          }
          return undefined;
        default:
          return undefined;
      }
    });
  },
});
