/**
 * [INPUT]: BookNoteMarkdown.tsx harness and Selection.tsx harness
 * [OUTPUT]: 验证多选入口和合并保存、多行批注、逐条保存期间换书隔离与部分失败重试
 * [POS]: Regression tests for multi-line highlight notes with newlines and Unicode bullets
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("BookReaderInspector 编辑批注支持多行 Markdown 与保留换行", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(520, 700);
  await app.waitFor("id:book-note-edit-hl-book-1");
  await app.press("id:book-note-edit-hl-book-1");
  await app.waitFor("id:book-note-editor-hl-book-1");

  const md = "1. 第一点\n\n• 创业启示：先让业务流动\n• 个人成长：持续交付";
  await app.clear("id:book-note-editor-hl-book-1");
  await app.type("id:book-note-editor-hl-book-1", md);
  await app.press("id:book-note-save-hl-book-1");

  await app.waitFor(`text:SAVED:${JSON.stringify(md)}`);
  await app.waitFor("text:创业启示：先让业务流动");
  await app.waitFor("text:个人成长：持续交付");
  expect(app.shows("id:book-note-editor-hl-book-1")).toBe(false);
});

test("SelectionBar 写想法支持多行输入并完整保留换行", async () => {
  using app = await open("./Selection.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:book");
  await app.press("id:sample-more");
  await app.press("id:sample-note");
  await app.waitFor("id:sample-draft");

  await app.type("id:sample-draft", "第一行思考\n\n- 第二行要点");
  await app.press("id:sample-save");
  await app.waitFor("text:amber|第一行思考\n\n- 第二行要点||1");
});

async function selectAllBookTurns(app: Awaited<ReturnType<typeof open>>) {
  await app.waitFor("id:ai-save-note-more");
  await app.press("id:ai-save-note-more");
  await app.press("text:整理整段对话为笔记");
  await app.waitFor("text:已选 2 条（1 问 · 1 答）");
}

test("电子书逐条保存期间换书，后续笔记仍链接原书位置", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:show-ai");
  await selectAllBookTurns(app);
  await app.press("id:ai-ms-each-save");
  await app.waitFor("text:已尝试 1 条写入");

  await app.press("id:switch-book");
  await selectAllBookTurns(app);
  await app.press("id:release-write");

  await app.waitFor("text:book-md-1|sip://book/book-md-1|12");
  expect(app.shows("text:已选 2 条（1 问 · 1 答）")).toBe(true);
});

test("电子书逐条保存只重试失败的笔记", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:show-ai");
  await app.press("id:fail-answer");
  await selectAllBookTurns(app);

  await app.press("id:ai-ms-each-save");
  await app.waitFor("text:已选 1 条（1 答）");
  await app.press("id:ai-ms-each-save");

  await app.waitFor("text:已尝试 3 条写入");
  await app.waitFor("id:ai-save-note-btn");
  expect(app.shows("id:ai-multiselect-bar")).toBe(false);
});

test("AI 提炼超限保留勾选且没有写入笔记", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:show-ai");
  await selectAllBookTurns(app);

  await app.press("id:ai-ms-refine-save");
  await app.waitFor("text:已提炼请求 1 次");
  await app.waitFor("text:AI 提炼成篇");
  expect(app.shows("text:已选 2 条（1 问 · 1 答）")).toBe(true);
  expect(app.shows("text:已尝试 0 条写入")).toBe(true);
});

test("从存笔记菜单进入多选并合并问答", async () => {
  using app = await open("./BookNoteMarkdown.tsx", { platform: "macos", locale: "zh-CN" });
  await app.press("id:show-ai");
  await app.waitFor("id:ai-save-note-more");
  await app.press("id:ai-save-note-more");
  await app.waitFor("text:多选存为笔记…");
  await app.press("text:多选存为笔记…");
  await app.waitFor("text:已选 1 条（1 答）");
  await app.press("text:全选");
  await app.waitFor("text:已选 2 条（1 问 · 1 答）");
  for (const action of ["merge", "refine", "each"]) {
    expect(app.shows("id:ai-ms-" + action + "-save")).toBe(true);
  }
  try {
    await app.screenshot(".nsh/book-multiselect.png");
  } catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
  }
  await app.press("id:ai-ms-merge-save");
  await app.waitFor("text:已尝试 1 条写入");
  await app.press("id:release-write");
  await app.waitFor("id:ai-save-note-btn");
  expect(app.shows("id:ai-multiselect-bar")).toBe(false);
}, 30000);
