/**
 * [INPUT]: videoTranscriptPanel、companionPresentation 与 linkedom。
 * [OUTPUT]: 校验字幕复制三种格式、视频字幕向 AI 快捷提示、字幕弹层 AI 伴读入口、格式菜单复制与单句问 AI 交互。
 * [POS]: 毫秒级 Node 单测，无需启动 Chromium。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import { getReadingPrompts } from "../src/lib/companionPresentation.ts";
import { formatTranscriptCopy, VideoTranscriptPanel } from "../src/lib/videoTranscriptPanel.ts";
import type { CaptionCue } from "../src/lib/types.ts";

const SAMPLE_CUES: CaptionCue[] = [
  { start: 65, end: 70, text: "First idea matters most.", zh: "第一个想法最重要。" },
  { start: 125, end: 131, text: "Keep iterating fast.", zh: "持续快速迭代。" },
];

function setupDom() {
  const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevNav = (globalThis as { navigator?: unknown }).navigator;
  const copied: string[] = [];

  (globalThis as { document?: unknown }).document = document;
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: {
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    },
  });

  const restore = () => {
    (globalThis as { document?: unknown }).document = prevDoc;
    if (prevNav === undefined) {
      delete (globalThis as { navigator?: unknown }).navigator;
    } else {
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: prevNav });
    }
  };
  return { window, document, copied, restore };
}

test("formatTranscriptCopy 支持双语+时间戳、纯文本和仅原文三种格式", () => {
  assert.equal(
    formatTranscriptCopy(SAMPLE_CUES, "bilingual"),
    "[01:05] First idea matters most.\n第一个想法最重要。\n\n[02:05] Keep iterating fast.\n持续快速迭代。",
  );
  assert.equal(
    formatTranscriptCopy(SAMPLE_CUES, "plain"),
    "First idea matters most.\n第一个想法最重要。\n\nKeep iterating fast.\n持续快速迭代。",
  );
  assert.equal(
    formatTranscriptCopy(SAMPLE_CUES, "original"),
    "First idea matters most.\nKeep iterating fast.",
  );
});

test("getReadingPrompts 在视频有字幕时返回字幕向快捷提示，非视频页保持原样", () => {
  const videoEn = getReadingPrompts({
    textLength: 500,
    hasAmbient: false,
    isEnglish: true,
    isVideo: true,
    hasTranscript: true,
  });
  assert.equal(videoEn[0].title, "按时间点总结");
  assert.equal(videoEn[3].title, "拆解地道表达");

  const videoZh = getReadingPrompts({
    textLength: 500,
    hasAmbient: false,
    isEnglish: false,
    isVideo: true,
    hasTranscript: true,
  });
  assert.equal(videoZh[0].title, "按时间点总结");
  assert.equal(videoZh[3].title, "提炼金句清单");

  const videoMem = getReadingPrompts({
    textLength: 500,
    hasAmbient: true,
    isEnglish: true,
    isVideo: true,
    hasTranscript: true,
  });
  assert.equal(videoMem[3].title, "对照 Sip 记忆");

  const article = getReadingPrompts({
    textLength: 500,
    hasAmbient: false,
    isEnglish: false,
    isVideo: false,
    hasTranscript: false,
  });
  assert.equal(article[0].title, "总结核心");
});

test("VideoTranscriptPanel 提供 AI 伴读、格式切换复制与单句问 AI 交互", async () => {
  const { document, copied, restore } = setupDom();
  try {
    let companionOpened = 0;
    let askedCue: CaptionCue | null = null;
    let closedCount = 0;

    const panel = new VideoTranscriptPanel({
      onSeek: () => {},
      onWordClick: () => {},
      onOpenCompanion: () => {
        companionOpened += 1;
      },
      onAskCue: (cue) => {
        askedCue = cue;
      },
      onClose: () => {
        closedCount += 1;
      },
    });

    // 空字幕时复制按钮与下拉菜单均禁用
    panel.open();
    const getShadow = () =>
      (document.getElementById("sip-ext-transcript-panel-host") as HTMLElement & { shadowRoot: ShadowRoot }).shadowRoot;
    const emptyCopy = getShadow().querySelector<HTMLButtonElement>("[data-act='copy']")!;
    const emptyCaret = getShadow().querySelector<HTMLButtonElement>("[data-act='copy-menu']")!;
    assert.ok(emptyCopy.hasAttribute("disabled"));
    assert.ok(emptyCaret.hasAttribute("disabled"));
    assert.ok(getShadow().querySelector("[data-act='open-companion']"));

    // 注入字幕后，展开格式菜单并切换「纯文本（无时间戳）」立即复制
    panel.setData(SAMPLE_CUES, new Map());
    const caret = getShadow().querySelector<HTMLButtonElement>("[data-act='copy-menu']")!;
    assert.equal(caret.hasAttribute("disabled"), false);
    caret.click();
    const plainOpt = getShadow().querySelector<HTMLButtonElement>("[data-copy-fmt='plain']")!;
    plainOpt.click();
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(copied.length, 1);
    assert.ok(!copied[0].includes("[01:05]"));
    assert.ok(copied[0].includes("First idea matters most."));
    assert.match(getShadow().querySelector("[data-act='copy']")?.textContent ?? "", /已复制/);

    // 单句「围绕此句问 AI」先关闭面板并传递对应 cue
    const askBtn = getShadow().querySelector<HTMLButtonElement>(".cue-ask")!;
    askBtn.click();
    assert.equal(panel.isOpen(), false);
    assert.deepEqual(askedCue, SAMPLE_CUES[0]);

    // 重新打开后点击顶部「AI 伴读」先关闭面板再触发回调
    panel.open();
    const aiBtn = getShadow().querySelector<HTMLButtonElement>("[data-act='open-companion']")!;
    aiBtn.click();
    assert.equal(panel.isOpen(), false);
    assert.equal(companionOpened, 1);
    assert.equal(closedCount, 2);
  } finally {
    restore();
  }
});
