/**
 * [INPUT]: depends on expect, test from "nsh/test", aiChatNotes helpers from ../src/utils/aiChatNotes, and slash menu helpers from ../src/utils/quickPrompts
 * [OUTPUT]: 断言截图问法触发读图与生图。切篇并输入新问题后才放行听写，验证旧回执失效。verifies AI companion note detection, thinking/prompt cleanup, timestamp extraction, single/merged/individual note formatting, Shift 连选、历史裁剪、迟到回执、部分失败重试与 /笔记 入口
 * [POS]: Automated regression suite for WeChat-style multi-select & instant save-to-note across Article, Book, and Media AI companions
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { wantsDerivedImage } from "../src/utils/imageArtifacts";
import { expect, open, test } from "nsh/test";
import {
  AI_NOTE_TAG,
  cleanAiTurnContent,
  createChatNoteSelectionState,
  deriveNoteTitle,
  extractFirstTimestampSec,
  formatIndividualNotePayloads,
  formatMergedChatNote,
  formatSingleTurnPayload,
  isAiCompanionNoteHighlight,
  type AiSelectableTurn,
} from "../src/utils/aiChatNotes";
import { DEFAULT_QUICK_PROMPTS, filterSlashMenuItems } from "../src/utils/quickPrompts";

test("isAiCompanionNoteHighlight detects AI companion highlights cleanly", () => {
  expect(isAiCompanionNoteHighlight({ timeLabel: AI_NOTE_TAG })).toBe(true);
  expect(isAiCompanionNoteHighlight({ timeLabel: "第 12 页 · AI 伴读 · 3 条合并" })).toBe(true);
  expect(isAiCompanionNoteHighlight({ timeLabel: "03:21" })).toBe(false);
  expect(isAiCompanionNoteHighlight({})).toBe(false);
});

test("cleanAiTurnContent strips thinking blocks and compresses built-in quick prompts", () => {
  expect(
    cleanAiTurnContent({
      role: "assistant",
      content: "<think>先思考一下</think>\n\n核心结论是减少切换成本。",
    })
  ).toBe("核心结论是减少切换成本。");

  const feynman = DEFAULT_QUICK_PROMPTS.find((p) => p.id === "builtin-feynman")!;
  expect(
    cleanAiTurnContent({
      role: "user",
      content: feynman.body,
    })
  ).toBe(feynman.title);
});

test("extractFirstTimestampSec parses mm:ss and h:mm:ss timestamps", () => {
  expect(extractFirstTimestampSec("作者在 [04:15] 提到关键转折")).toEqual({
    seconds: 255,
    label: "04:15",
  });
  expect(extractFirstTimestampSec("回顾 [1:02:05] 的结论")).toEqual({
    seconds: 3725,
    label: "1:02:05",
  });
  expect(extractFirstTimestampSec("没有时间戳")).toBeNull();
});

test("formatSingleTurnPayload handles pair and answer_only modes", () => {
  const user: AiSelectableTurn = {
    index: 0,
    role: "user",
    content: "为什么专注力越来越稀缺？",
    sourceQuote: "注意力的带宽远小于信息供给。",
  };
  const assistant: AiSelectableTurn = {
    index: 1,
    role: "assistant",
    content: "<think>整理一下</think>\n因为环境不断打断深度工作 [02:30]。",
  };

  const pair = formatSingleTurnPayload(assistant, user, "深度工作", "pair");
  expect(pair.quoteOrig).toBe("注意力的带宽远小于信息供给。");
  expect(pair.noteMarkdown).toContain("### 为什么专注力越来越稀缺？");
  expect(pair.noteMarkdown).toContain("因为环境不断打断深度工作 [02:30]。");
  expect(pair.timestamp).toEqual({ seconds: 150, label: "02:30" });

  const only = formatSingleTurnPayload(assistant, user, "深度工作", "answer_only");
  expect(only.noteMarkdown).toBe("因为环境不断打断深度工作 [02:30]。");
  expect(only.noteMarkdown).not.toContain("### 为什么");
});

test("formatMergedChatNote handles mixed Q+A, answers-only, and standalone questions", () => {
  const turns: AiSelectableTurn[] = [
    { index: 0, role: "user", content: "第一问" },
    { index: 1, role: "assistant", content: "第一答 [01:10]" },
    { index: 3, role: "assistant", content: "独立第二答" },
    { index: 4, role: "user", content: "独立第三问", sourceQuote: "书内原句" },
  ];

  const merged = formatMergedChatNote(turns, "测试标题");
  expect(merged.title).toBe("第一问");
  expect(merged.countLabel).toBe("AI 伴读 · 4 条合并");
  expect(merged.timestamp).toEqual({ seconds: 70, label: "01:10" });
  expect(merged.noteMarkdown).toContain("### 第一问\n\n第一答 [01:10]");
  expect(merged.noteMarkdown).toContain("---\n\n独立第二答\n\n---");
  expect(merged.noteMarkdown).toContain("### 独立第三问\n\n> 书内原句");

  const answersOnly = formatMergedChatNote(
    [
      { index: 1, role: "assistant", content: "# 第一段要点\n细节 A" },
      { index: 3, role: "assistant", content: "第二段要点" },
    ],
    "测试标题"
  );
  expect(answersOnly.title).toBe("第一段要点");
  expect(answersOnly.noteMarkdown).not.toContain("### ");
  expect(answersOnly.noteMarkdown).toContain("\n\n---\n\n");
});

test("formatIndividualNotePayloads and deriveNoteTitle return clean fallbacks", () => {
  const payloads = formatIndividualNotePayloads(
    [
      { index: 0, role: "user", content: "什么是复利？" },
      { index: 1, role: "assistant", content: "复利是指收益再投资产生的指数增长。" },
    ],
    "纳瓦尔宝典"
  );
  expect(payloads.length).toBe(2);
  expect(payloads[0]!.quoteOrig).toBe("什么是复利？");
  expect(payloads[1]!.noteMarkdown).toContain("指数增长");
  expect(deriveNoteTitle([], "纳瓦尔宝典")).toBe("《纳瓦尔宝典》AI 伴读笔记");
});

test("createChatNoteSelectionState handles toggle, shift range, selectAll, selectAnswersOnly, counts, and exit", () => {
  const turns: AiSelectableTurn[] = [
    { index: 0, role: "user", content: "Q1" },
    { index: 1, role: "assistant", content: "A1" },
    { index: 2, role: "user", content: "Q2" },
    { index: 3, role: "assistant", content: "A2" },
  ];

  const sel = createChatNoteSelectionState(() => "article:A", () => turns);
  sel.enter([1]);
  expect(sel.active()).toBe(true);
  expect(sel.selectedIndices()).toEqual([1]);

  sel.toggle(3, true, [0, 1, 2, 3]);
  expect(sel.selectedIndices()).toEqual([1, 2, 3]);
  expect(sel.counts(turns)).toEqual({ total: 3, user: 1, assistant: 2 });

  sel.selectAnswersOnly(turns);
  expect(sel.selectedIndices()).toEqual([1, 3]);

  sel.toggle(0, true, [0, 1, 2, 3]);
  expect(sel.selectedIndices()).toEqual([0, 1, 2, 3]);

  sel.exit();
  expect(sel.active()).toBe(false);
  expect(sel.selectedIndices()).toEqual([]);
});

test("filterSlashMenuItems exposes /笔记 and /note only when conversation has turns", () => {
  const emptyItems = filterSlashMenuItems("笔记", {
    scope: "all",
    hasTurns: false,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(emptyItems.some((i) => i.kind === "action")).toBe(false);

  const zhItems = filterSlashMenuItems("笔记", {
    scope: "all",
    hasTurns: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(zhItems[0]?.kind).toBe("action");
  expect(zhItems[0]?.slash).toBe("笔记");

  const enItems = filterSlashMenuItems("note", {
    scope: "all",
    hasTurns: true,
    itemsOverride: DEFAULT_QUICK_PROMPTS,
  });
  expect(enItems[0]?.kind).toBe("action");
});

test("旧消息被裁掉后，同一下标的新消息不会被提炼", async () => {
  const original: AiSelectableTurn = { index: 0, role: "user", content: "用户实际勾选" };
  const other: AiSelectableTurn = { index: 0, role: "user", content: "另一条未勾选内容" };
  let turns = [original];
  const sel = createChatNoteSelectionState(() => "article:A", () => turns);
  sel.enter([0]);

  turns = [other];
  const requests: AiSelectableTurn[] = [];
  await sel.save("refine", async (selected) => {
    requests.push(...selected);
    return selected;
  });

  expect(requests).toEqual([]);
  expect(sel.active()).toBe(false);
});

test("迟到回执属于原对话，既不改当前笔记标记也不退出当前多选", async () => {
  const first: AiSelectableTurn = { index: 0, role: "assistant", content: "书 A 的回答" };
  const second: AiSelectableTurn = { index: 0, role: "assistant", content: "书 B 的回答" };
  let scope = "book:A:chat-1";
  let turns = [first];
  const sel = createChatNoteSelectionState(() => scope, () => turns);
  let completeFirst!: () => void;
  let completeSecond!: () => void;

  sel.enter([0]);
  const oldSave = sel.save("refine", async (selected) => {
    await new Promise<void>((resolve) => { completeFirst = resolve; });
    expect(selected).toEqual([first]);
    return selected;
  });

  scope = "book:B:chat-2";
  turns = [second];
  sel.validate();
  sel.enter([0]);
  const newSave = sel.save("merge", async (selected) => {
    await new Promise<void>((resolve) => { completeSecond = resolve; });
    return selected;
  });

  completeFirst();
  await oldSave;
  expect(sel.active()).toBe(true);
  expect(sel.selectedIndices()).toEqual([0]);
  expect(sel.savingMode()).toBe("merge");
  expect(sel.wasSaved(second)).toBe(false);

  completeSecond();
  await newSave;
  expect(sel.wasSaved(second)).toBe(true);
  scope = "book:A:chat-1";
  expect(sel.wasSaved(first)).toBe(true);
  expect(sel.wasSaved(second)).toBe(false);
});

test("逐条保存部分失败后，重试只发送失败的消息", async () => {
  const turns: AiSelectableTurn[] = [
    { index: 0, role: "user", content: "问题" },
    { index: 1, role: "assistant", content: "回答" },
    { index: 2, role: "user", content: "追问" },
  ];
  const sel = createChatNoteSelectionState(() => "media:A", () => turns);
  const writes: number[][] = [];
  sel.enter([0, 1, 2]);
  await sel.save("each", async (selected) => {
    writes.push(selected.map((turn) => turn.index));
    return selected.filter((turn) => turn.index !== 1);
  });

  expect(sel.active()).toBe(true);
  expect(sel.selectedIndices()).toEqual([1]);
  expect(sel.wasSaved(turns[0]!)).toBe(true);
  expect(sel.wasSaved(turns[1]!)).toBe(false);

  await sel.save("each", async (selected) => {
    writes.push(selected.map((turn) => turn.index));
    return selected;
  });
  expect(writes).toEqual([[0, 1, 2], [1]]);
  expect(sel.active()).toBe(false);
  expect(sel.wasSaved(turns[1]!)).toBe(true);
});

test("非连续勾选不会把后面的回答写成前一个问题的答案", () => {
  const merged = formatMergedChatNote([
    { index: 0, role: "user", content: "第一问" },
    { index: 3, role: "assistant", content: "另一问的答复" },
  ], "来源");
  expect(merged.noteMarkdown).toBe("### 第一问\n\n---\n\n另一问的答复");
  expect(cleanAiTurnContent({ role: "assistant", content: "<think>未完成的分析" })).toBe("");
});

test("文章追加笔记期间切篇，迟到完成不改新文章的草稿", async () => {
  using app = await open("./ArticleChatNotes.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("id:ai-save-note-more");
  await app.press("id:ai-save-note-more");
  await app.press("text:追加到本篇笔记");
  await app.waitFor("text:追加中");

  await app.press("id:switch-article");
  await app.press("id:article-tab-notes");
  await app.press("text:编辑");
  await app.waitFor("id:doc-note-editor-input");
  await app.press("id:release-append");
  await app.waitFor("text:首篇已写入");

  await app.press("id:doc-note-done-btn");
  await app.waitFor("text:article-B|第二篇保留的笔记");
});

test("文章伴读听写 · 切篇后迟到的转写不能改写新问题", async () => {
  using app = await open("./ArticleChatNotes.tsx", {
    platform: "macos", locale: "zh-CN", storage: { "voice.mode": "late" },
  });
  await app.waitFor("id:ai-voice-mic");
  await app.press("id:ai-voice-mic");
  await app.waitFor("id:ai-voice-recording");
  await app.press("id:ai-voice-mic");
  await app.waitUntil(() => !!app.storage()["voice.finished"]);
  await app.press("id:switch-article");
  await app.waitFor("id:ai-composer-input");
  await app.type("id:ai-composer-input", "新文章的问题");
  await app.press("id:voice-deliver");
  await app.waitUntil(() => app.storage()["voice.delivered"] === app.storage()["voice.finished"]);
  expect(app.storage()["voice.cancelled"]).toBe(app.storage()["voice.finished"]);
  expect(app.value("id:ai-composer-input")).toBe("新文章的问题");
  expect(app.shows("id:ai-voice-review")).toBe(false);
});

test("帖子读图 · 从输入框先问图，再将本轮方案交给生图服务", async () => {
  using app = await open("./ArticleChatNotes.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("id:ai-composer-input");
  await app.type("id:ai-composer-input", "描述下图片内容，衍生做一个新图");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => !!app.storage()["vision.output"]);
  expect(app.storage()["vision.input"]).toBe("article-A|true");
  expect(app.storage()["vision.output"]).toBe("true|橘色小狐狸在浅绿色雪地里放风筝");
  expect(app.storage()["vision.duplicate"]).toBe(undefined);
});

test("帖子读图 · 仅提问、拒绝出图和索要提示词都不启动生图", () => {
  for (const q of ["描述下图片内容", "图2 是什么", "只分析画风，不要生成新图", "参考原图生成新图的提示词", "如何生成新图？", "找出图里的动物", "描述这张插画图片", "生成图表"]) {
    expect(wantsDerivedImage(q)).toBe(false);
  }
  for (const q of ["描述下图片内容，衍生做一个新图", "参考这张图再画一张", "生成一幅新的插画", "Describe the image and create a new illustration"]) {
    expect(wantsDerivedImage(q)).toBe(true);
  }
});
