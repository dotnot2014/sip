/**
 * [INPUT]: SettingsRedesign 窄窗搜索和持久化。BookSelection 的真实阅读器与模拟书页画布消息。
 * [OUTPUT]: 验证设置与浮卡的双向记忆。用手动时钟核对翻页提示淡出前后的目录入口。验证搜索切换、跨书重置和跳回命令。验证本地默认、持久化、快捷键、引擎去重、过期结果和保存保护。
 * [POS]: 在隔离数据目录验证书内选文。不访问外部服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

const preferenceKey = "reading.bookSelectionPopover";
const launch = (storage: Record<string, string> = {}, platform: "macos" | "windows" = "macos") =>
  open("./BookSelection.tsx", { platform, locale: "zh-CN", storage, width: 1080, height: 720 });
type ReaderTest = Awaited<ReturnType<typeof launch>>;

async function canvasMessage(app: ReaderTest, type: string, message: object) {
  await app.nativeEvent("id:book-reader-canvas", "message", { data: JSON.stringify({ type, ...message }) });
}

async function select(app: ReaderTest, text: string, trigger = "dblclick", cfi = "epubcfi(/6/4)") {
  await canvasMessage(app, "selection", {
    text, trigger, cfi, sentence: "书中语境：" + text, page: 2, rect: { x: 500, y: 280, width: 80, height: 20 },
  });
}

test("Windows 设置直达电子书双击偏好，下一次查词沿用，浮卡切换也能写回", async () => {
  const settings = async (storage: Record<string, string>) => {
    const app = await open("./SettingsRedesign.tsx", { platform: "windows", locale: "zh-CN", storage, width: 980, height: 640 });
    await app.setViewport(980, 640);
    await app.keyboard.press("mod+,");
    const search = "id:settings-search-input";
    await app.waitFor(search);
    await app.type(search, "双击查词");
    await app.submit(search);
    await app.waitFor("id:book-lookup-default-ai");
    await app.waitUntil(() => !app.layout("id:book-lookup-default-ai")?.clipped);
    return app;
  };
  let saved: Record<string, string>;
  {
    using app = await settings({});
    expect(app.accessibility("id:book-lookup-default-offline")?.selected).toBe(true);
    await app.press("id:book-lookup-default-fast");
    await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"translate","engine":"auto"}');
    await app.press("id:book-lookup-default-ai");
    await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"translate","engine":"ai"}');
    saved = app.storage();
  }
  {
    using app = await launch(saved, "windows");
    await select(app, "river");
    await app.waitFor("text:译文 ai river");
    await app.press("id:book-popover-lookup");
    await app.waitUntil(() => app.storage()[preferenceKey] === '{"mode":"lookup","engine":"ai"}');
    saved = app.storage();
  }
  using app = await settings(saved);
  expect(app.accessibility("id:book-lookup-default-offline")?.selected).toBe(true);
});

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
  using app = await open("./BookSelection.tsx", {
    platform: "macos", locale: "zh-CN", width: 1080, height: 720,
    storage: { "sip.reading.progress": "scroll" }, clock: {},
  });
  await canvasMessage(app, "ready", {});
  await canvasMessage(app, "bookLoaded", { bookId: "epub", toc: [] });
  expect(app.shows("id:book-open-toc")).toBe(false);
  expect(app.shows("id:book-next-page")).toBe(true);
  await canvasMessage(app, "bookLoaded", {
    bookId: "epub", toc: [{ label: "测试章节", href: "chapter.xhtml", subitems: [] }],
  });
  await canvasMessage(app, "relocate", { page: 2, fraction: 0.1, reason: "next" });
  expect(app.shows("id:book-reading-progress")).toBe(true);
  expect(app.shows("id:book-open-toc")).toBe(true);
  // 分两段推进，分别核对 1.5 秒停留期和 160 毫秒淡出后的状态。
  const clock = app.clock!;
  await clock.runFor(1400);
  expect(app.shows("id:book-reading-progress")).toBe(true);
  await clock.runFor(400);
  expect(app.shows("id:book-reading-progress")).toBe(false);
  await app.press("id:book-open-toc");
  await app.waitFor("text:测试章节");
});

test("电子书单击已有划线弹原地浮条：5 色改色、无/有想法删除确认、weread 只读、改色失败不改记忆色与 120ms focusMode tapZone 防抖", async () => {
  using app = await launch();
  await app.press("id:fixture-seed-hl");
  await app.waitFor("text:hlState:count=3|bookCount=2|memColor=amber|ops=");

  // 1. 开启专注模式并隐藏 HUD，验证 highlightClick 后 120ms 内 tapZone 不切换 HUD，超过 120ms 才切换 HUD
  await app.press("id:book-more-options");
  await app.waitFor("text:专注阅读模式（点中央唤出 HUD）");
  await app.press("text:专注阅读模式（点中央唤出 HUD）");
  expect(app.shows("text:电子书架")).toBe(false);

  // 同一点击内先发 highlightClick 再冒泡 tapZone（< 120ms）：HUD 必须保持隐藏
  await app.nativeEvent("id:book-reader-canvas", "message", {
    data: JSON.stringify([
      {
        type: "highlightClick",
        id: "hl-plain",
        rect: { x: 420, y: 260, width: 120, height: 22 },
      },
      { type: "tapZone", zone: "center" },
    ]),
  });
  expect(app.shows("text:电子书架")).toBe(false);
  await app.waitFor("id:book-highlight-popover");

  // 超过 120ms (160ms) 后再次 tapZone：HUD 恢复显示
  await app.wait(160);
  await canvasMessage(app, "tapZone", { zone: "center" });
  expect(app.shows("text:电子书架")).toBe(true);

  // 2. 改色失败不污染记忆色（先点外部 fixture 按钮再重开浮条）
  await app.press("id:fixture-fail-recolor");
  await canvasMessage(app, "highlightClick", {
    id: "hl-plain",
    rect: { x: 420, y: 260, width: 120, height: 22 },
  });
  await app.waitFor("id:book-hl-color-rose");
  await app.press("id:book-hl-color-rose");
  await app.waitFor("text:hlState:count=3|bookCount=2|memColor=amber|ops=color:hl-plain:rose");

  // 3. 改色成功为 violet 并更新记忆色，随后一键直接删除
  await app.press("id:book-hl-color-violet");
  await app.waitFor("text:hlState:count=3|bookCount=2|memColor=violet|ops=color:hl-plain:rose,color:hl-plain:violet");
  expect(app.shows("id:book-highlight-popover")).toBe(true);

  await app.press("id:book-hl-delete");
  await app.waitFor("text:hlState:count=2|bookCount=1|memColor=violet|ops=color:hl-plain:rose,color:hl-plain:violet,del:hl-plain");
  expect(app.shows("id:book-highlight-popover")).toBe(false);

  // 4. 单击带想法划线 -> 删除触发原地二次确认，确认后才删除并更新 bookCount
  await canvasMessage(app, "highlightClick", {
    id: "hl-thought",
    rect: { x: 420, y: 260, width: 120, height: 22 },
  });
  await app.waitFor("id:book-highlight-popover");
  await app.press("id:book-hl-delete");
  await app.waitFor("id:book-hl-delete-confirm");
  await app.press("id:book-hl-delete-confirm-btn");
  await app.waitFor("text:hlState:count=1|bookCount=0|memColor=violet|ops=color:hl-plain:rose,color:hl-plain:violet,del:hl-plain,del:hl-thought");
  expect(app.shows("id:book-highlight-popover")).toBe(false);

  // 5. 单击 weread 只读划线 -> 隐藏改色与删除，保留只读想法预览、复制与笔记栏入口
  await canvasMessage(app, "highlightClick", {
    id: "hl-weread",
    rect: { x: 420, y: 260, width: 120, height: 22 },
  });
  await app.waitFor("id:book-highlight-popover");
  expect(app.shows("id:book-hl-color-amber")).toBe(false);
  expect(app.shows("id:book-hl-delete")).toBe(false);
  expect(app.shows("id:book-hl-readonly-note")).toBe(true);
  expect(app.shows("id:book-hl-copy")).toBe(true);
  expect(app.shows("id:book-hl-inspector")).toBe(true);
});

test("电子书撤销栈：手动删 B 后 Cmd+Z 直接撤销 A、RPC 失败保留重试、切书不串栈", async () => {
  using app = await launch();
  // 依次新增 A (sample-1) 和 B (sample-2)
  await select(app, "river A", "drag", "epubcfi(/6/10!/4/2/1:0,/1:7)");
  await app.waitFor("id:book-color");
  await app.press("id:book-color");
  await app.waitFor("text:hlState:count=1|bookCount=1|memColor=amber|ops=add:amber");

  await select(app, "river B", "drag", "epubcfi(/6/10!/4/4/1:0,/1:7)");
  await app.waitFor("id:book-color");
  await app.press("id:book-color");
  await app.waitFor("text:hlState:count=2|bookCount=2|memColor=amber|ops=add:amber,add:amber");

  // 原地单击手动删除 B (sample-2)
  await canvasMessage(app, "highlightClick", {
    id: "sample-2",
    rect: { x: 420, y: 260, width: 120, height: 22 },
  });
  await app.waitFor("id:book-hl-delete");
  await app.press("id:book-hl-delete");
  await app.waitFor("text:hlState:count=1|bookCount=1|memColor=amber|ops=add:amber,add:amber,del:sample-2");

  // 撤销失败时保留栈顶 A，不误删栈；随后重试成功撤销 A（而不是重复删 B）
  await app.press("id:fixture-fail-delete");
  await canvasMessage(app, "undoHighlight", {});
  await app.waitFor("text:hlState:count=1|bookCount=1|memColor=amber|ops=add:amber,add:amber,del:sample-2,del:sample-1");

  await canvasMessage(app, "undoHighlight", {});
  await app.waitFor("text:hlState:count=0|bookCount=0|memColor=amber|ops=add:amber,add:amber,del:sample-2,del:sample-1,del:sample-1");

  // 新增 C (sample-3) 后切到 PDF 书，在 PDF 书里按 undoHighlight 绝不能误删上一本书的 sample-3
  await select(app, "river C", "drag", "epubcfi(/6/10!/4/6/1:0,/1:7)");
  await app.waitFor("id:book-color");
  await app.press("id:book-color");
  await app.waitFor("text:hlState:count=1|bookCount=1|memColor=amber|ops=add:amber,add:amber,del:sample-2,del:sample-1,del:sample-1,add:amber");

  await app.press("id:fixture-pdf");
  await canvasMessage(app, "bookLoaded", { bookId: "pdf", isPdf: true, pageCount: 2, toc: [] });
  await canvasMessage(app, "undoHighlight", {});
  await app.wait(60);
  // sample-3 仍在 highlights 中且未发出新的 del:sample-3
  expect(app.shows("text:hlState:count=1|bookCount=0|memColor=amber|ops=add:amber,add:amber,del:sample-2,del:sample-1,del:sample-1,add:amber")).toBe(true);
});
