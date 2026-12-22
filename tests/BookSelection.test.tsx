/**
 * [INPUT]: BookSelection 的真实阅读器与模拟书页画布消息。
 * [OUTPUT]: 验证页脚目录、搜索切换、跨书重置和跳回命令。验证本地默认、持久化、快捷键、引擎去重、过期结果和保存保护。
 * [POS]: 在隔离数据目录验证书内选文。不访问外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const preferenceKey = "reading.bookSelectionPopover";
const launch = (storage: Record<string, string> = {}) =>
  open("./BookSelection.tsx", { platform: "macos", locale: "zh-CN", storage, width: 1080, height: 720 });
type ReaderTest = Awaited<ReturnType<typeof launch>>;

async function canvasMessage(app: ReaderTest, type: string, message: object) {
  await app.nativeEvent("id:book-reader-canvas", "message", { data: JSON.stringify({ type, ...message }) });
}

async function select(app: ReaderTest, text: string, trigger = "dblclick", cfi = "epubcfi(/6/4)") {
  await canvasMessage(app, "selection", {
    text, trigger, cfi, sentence: "书中语境：" + text, page: 2, rect: { x: 500, y: 280, width: 80, height: 20 },
  });
}

test("书内浮卡默认离线，保存显式标签与引擎并在 PDF 和生词入口恢复", async () => {
  let storage: Record<string, string> = {};
  {
    using app = await launch();
    await select(app, "missing");
    await app.waitFor("text:missing/offline/");
    await app.waitFor("text:离线词典未查到释义。可切换到「翻译」或打开深度词卡。");
    expect(app.storage()[preferenceKey]).toBe(undefined);
    await app.press("id:book-popover-translate");
    await app.waitFor("text:译文 auto missing");
    await app.press("id:book-popover-engine-ai");
    await app.waitFor("text:译文 ai missing");
    await app.press("id:book-popover-engine-ai");
    await app.waitFor("text:missing/offline/|missing/auto/ja|missing/ai/ja");
    await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"translate","engine":"ai"}');
    await app.press("id:book-popover-close");
    await select(app, "forest");
    await app.waitFor("text:译文 ai forest");
    storage = app.storage();
  }

  using app = await launch(storage);
  await app.press("id:fixture-pdf");
  await select(app, "river", "dblclick", "pdf-page:2");
  await app.waitFor("text:译文 ai river");
  await app.press("id:book-popover-close");
  await app.press("id:fixture-epub");
  await canvasMessage(app, "vocabClick", {
    word: "bank", sentence: "By the river bank.", page: 2, cfi: "epubcfi(/6/4)",
    rect: { x: 500, y: 280, width: 80, height: 20 },
  });
  await app.waitFor("text:译文 ai bank");
  await app.waitFor("text:river/ai/ja|bank/ai/ja");
  await app.press("id:book-popover-engine-auto");
  await app.waitFor("text:译文 auto bank");
  await app.press("id:book-popover-lookup");
  await app.waitFor("text:词典释义 bank");
  await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"lookup","engine":"auto"}');
});

test("书内选区快捷键只指定本次动作，迟到或失败的结果不能替换当前译文或收藏", async () => {
  using app = await launch({ [preferenceKey]: '{"mode":"translate","engine":"ai"}' });
  await select(app, "slow");
  await app.waitFor("text:slow/ai/ja");
  await canvasMessage(app, "selectionShortcut", { key: "d" });
  await app.waitFor("text:词典释义 slow");
  expect(app.storage()[preferenceKey]).toBe('{"mode":"translate","engine":"ai"}');
  await app.press("id:book-popover-close");
  await select(app, "failure", "drag");
  await canvasMessage(app, "selectionShortcut", { key: "t" });
  await app.waitFor("text:暂无译文，请重试或切换引擎。");
  await app.press("id:book-popover-save-word");
  await app.nativeEvent("id:book-reader-canvas", "release", {});
  expect(app.shows("text:译文 ai slow")).toBe(false);
  expect(app.shows("text:保存结果：无")).toBe(true);
  expect(app.storage()[preferenceKey]).toBe('{"mode":"translate","engine":"ai"}');
});

test("隐藏进度和右栏时，页脚仍直达分层目录，搜索后能再次跳章并返回原位", async () => {
  using app = await launch({ "sip.reading.progress": "hidden" });
  await canvasMessage(app, "ready", {});
  const chapter = { label: "第二章 群山", href: "part2.xhtml#summit", subitems: [] };
  await canvasMessage(app, "bookLoaded", {
    bookId: "epub", toc: [{ label: "第一卷", href: "", subitems: [chapter] }],
  });
  const cfi = "epubcfi(/6/4)";
  await canvasMessage(app, "relocate", { cfi, chapterTitle: "第一章 河流", page: 3, fraction: 0.25 });
  expect(app.shows("id:book-reading-progress")).toBe(false);
  expect(app.shows("id:splitter-book-inspector")).toBe(false);
  await app.press("id:book-open-toc");
  await app.waitFor("text:第二章 群山");
  await app.press("id:book-open-search");
  expect(app.shows("text:第二章 群山")).toBe(false);
  await app.press("id:book-open-toc");
  await app.press("text:第二章 群山");
  await app.waitUntil(() => !!app.storage()["fixture.jump"]);
  expect(JSON.parse(app.storage()["fixture.jump"])).toEqual({ type: "navigate", action: "gotoHref", target: chapter.href });
  await canvasMessage(app, "relocate", { cfi: "epubcfi(/6/6)", chapterTitle: chapter.label, page: 21 });
  await app.press("id:book-return-to-origin");
  await app.waitUntil(() => app.storage()["fixture.jump"].includes("gotoCfi"));
  expect(JSON.parse(app.storage()["fixture.jump"]).target).toBe(cfi);
  expect(app.shows("id:book-reading-progress")).toBe(false);
});

test("切书后目录清空，忽略旧回执，窄窗能从 PDF 目录跳页和返回", async () => {
  using app = await launch();
  await canvasMessage(app, "ready", {});
  const oldBook = { bookId: "epub", toc: [{ label: "旧书章节", href: "old.xhtml", subitems: [] }] };
  await canvasMessage(app, "bookLoaded", oldBook);
  await app.press("id:book-open-toc");
  await app.waitFor("text:旧书章节");
  await app.press("id:fixture-pdf");
  await canvasMessage(app, "bookLoaded", oldBook);
  expect(app.shows("id:book-open-toc")).toBe(false);
  expect(app.shows("text:旧书章节")).toBe(false);
  await app.waitFor("text:本书暂无目录结构");
  await canvasMessage(app, "bookLoaded", {
    bookId: "pdf", isPdf: true, pageCount: 12, toc: [{ label: "第 8 页", href: "pdf-page:8", subitems: [] }],
  });
  await app.setViewport(690, 630);
  await app.wait(180);
  expect(app.storage()["fixture.pdfLayout"]).toBe("original");
  await app.waitFor("text:第 8 页");
  await app.press("text:第 8 页");
  await app.waitUntil(() => !!app.storage()["fixture.jump"]);
  expect(JSON.parse(app.storage()["fixture.jump"]).target).toBe("pdf-page:8");
  const previous = app.layout("id:book-previous-page")!;
  const contents = app.layout("id:book-open-toc")!;
  const back = app.layout("id:book-return-to-origin")!;
  const next = app.layout("id:book-next-page")!;
  expect(previous.x + previous.width <= contents.x && contents.x + contents.width <= back.x).toBe(true);
  expect(back.x + back.width <= next.x && next.x + next.width <= app.layout("id:splitter-book-inspector")!.x).toBe(true);
  const toggle = app.layout("id:book-toggle-inspector")!;
  expect(toggle.x + toggle.width <= app.layout("id:splitter-book-inspector")!.x).toBe(true);
  expect(toggle.y + toggle.height <= app.layout("id:book-reader-canvas")!.y).toBe(true);
  await app.press("id:book-return-to-origin");
  await app.waitUntil(() => app.storage()["fixture.jump"].includes("gotoPage"));
  expect(JSON.parse(app.storage()["fixture.jump"]).target).toBe(1);
});

test("目录入口和 PDF 自动页码跟随四种语言，原书自带的章节名保持原文", async () => {
  for (const [locale, label, page] of [
    ["zh-CN", "目录", "第 2 页"], ["zh-TW", "目錄", "第 2 頁"],
    ["ja", "目次", "2 ページ"], ["en", "Contents", "Page 2"],
  ] as const) {
    using app = await open("./BookSelection.tsx", { platform: "macos", locale, width: 980, height: 640 });
    await app.press("id:fixture-pdf");
    await canvasMessage(app, "ready", {});
    await canvasMessage(app, "bookLoaded", {
      bookId: "pdf", isPdf: true, pageCount: 2, toc: [
        { label: "第一章 河流", href: "pdf-page:1", subitems: [] },
        { label: "第 2 页", href: "pdf-page:2", subitems: [] },
      ],
    });
    expect(app.shows("text:" + label)).toBe(true);
    await app.press("id:book-open-toc");
    expect(app.shows("text:第一章 河流")).toBe(true);
    expect(app.shows("text:" + page)).toBe(true);
  }
});

test("翻页提示淡出后仍可打开目录，无目录的书只保留翻页", async () => {
  using app = await launch({ "sip.reading.progress": "scroll" });
  await canvasMessage(app, "ready", {});
  await canvasMessage(app, "bookLoaded", { bookId: "epub", toc: [] });
  expect(app.shows("id:book-open-toc")).toBe(false);
  expect(app.shows("id:book-next-page")).toBe(true);
  await canvasMessage(app, "bookLoaded", {
    bookId: "epub", toc: [{ label: "测试章节", href: "chapter.xhtml", subitems: [] }],
  });
  await canvasMessage(app, "relocate", { page: 2, fraction: 0.1, reason: "next" });
  expect(app.shows("id:book-reading-progress")).toBe(true);
  await app.wait(1800);
  expect(app.shows("id:book-reading-progress")).toBe(false);
  await app.press("id:book-open-toc");
  await app.waitFor("text:测试章节");
});
