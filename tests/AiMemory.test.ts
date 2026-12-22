/**
 * [INPUT]: aiMemoryPrompt 提供表单回读、生成和评分函数。
 * [OUTPUT]: 验证四语标题、层级继承、注释与模板分段。检查表单和评分读取同一份偏好。
 * [POS]: 隔离测试阅读记忆。不读取个人设置。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  buildLocalMemoryMarkdown,
  DEFAULT_AI_MEMORY_TEMPLATE,
  parseMemoryToGuidedDraft,
  scoreTextByMemory,
} from "../src/utils/aiMemoryPrompt";

test("parseMemoryToGuidedDraft extracts topics, avoid list, and matching style/language presets", () => {
  const parsed = parseMemoryToGuidedDraft(DEFAULT_AI_MEMORY_TEMPLATE);
  expect(parsed.topics).toContain("AI 产品与工程实践");
  expect(parsed.topics).toContain("独立开发");
  expect(parsed.avoidTopics).toContain("标题党情绪宣泄");
  expect(parsed.replyStyleIds).toContain("conclusion-first");
  expect(parsed.replyStyleIds).toContain("source-grounded");
  expect(parsed.languagePrefIds).toContain("keep-tech-terms");
  expect(parsed.languagePrefIds).toContain("idiomatic-zh");
});

test("buildLocalMemoryMarkdown emits recommender-compatible sections that score positive & negative topics", () => {
  const md = buildLocalMemoryMarkdown({
    topics: ["Rust 系统编程", "独立开发"],
    avoidTopics: ["标题党情绪宣泄"],
    replyStyleIds: ["conclusion-first", "socratic"],
    languagePrefIds: ["keep-tech-terms"],
    extraNote: "优先给真实工程案例",
  });

  expect(md).toContain("# 我的阅读与伴读记忆（MEMORY.md）");
  expect(md).toContain("## 关注领域");
  expect(md).toContain("## 不想看 / 降权方向");
  expect(md).toContain("## 伴读与回答风格");
  expect(md).toContain("## 翻译与生词偏好");
  expect(md).toContain("优先给真实工程案例");

  expect(scoreTextByMemory("用 Rust 做独立开发桌面客户端的架构实践", md)).toBeGreaterThan(0);
  expect(scoreTextByMemory("震惊！标题党情绪宣泄文章", md)).toBeLessThan(0);
});

test("buildLocalMemoryMarkdown returns empty string when nothing is selected", () => {
  const md = buildLocalMemoryMarkdown({
    topics: [],
    avoidTopics: [],
    replyStyleIds: [],
    languagePrefIds: [],
    extraNote: "   ",
  });
  expect(md).toBe("");
});

test("多级标题继承、同级回退和显式覆盖与表单回读一致", () => {
  const md = [
    "# 我的阅读与伴读记忆（MEMORY.md）", "## 自定方向", "星云",
    "# 不想看", "## 示例", "广告", "##### 补充", "彩票",
    "### 多看", "光学", "## 其他", "营销",
    "# 回答风格", "## 示例", "背景", "# 翻译", "### 示例", "术语",
    "# 独立笔记", "生物", "- 暂未限定细分领域，优先高质量深度内容",
  ].join("\n");
  const draft = parseMemoryToGuidedDraft(md);
  expect(draft.topics).toEqual(["星云", "光学", "生物"]);
  expect(draft.avoidTopics).toEqual(["广告", "彩票", "营销"]);
  for (const term of draft.topics) expect(scoreTextByMemory(term, md)).toBe(1);
  for (const term of draft.avoidTopics) expect(scoreTextByMemory(term, md)).toBe(-2);
  expect(scoreTextByMemory("阅读 示例 背景 术语 深度 内容", md)).toBe(0);
});

test("简繁英日都区分多看、少看、伴读风格和翻译，注释不参与评分", () => {
  for (const [more, less, style, translation] of [
    ["多看", "少看", "伴读与回答风格", "翻译与生词偏好"],
    ["關注領域", "不感興趣", "回覆風格", "翻譯與生詞偏好"],
    ["INTERESTS", "Not interested", "Answer tone", "Translation"],
    ["Show more", "Show less", "Writing style", "Vocabulary"],
    ["もっと見たい", "読みたくない", "回答形式", "翻訳"],
    ["興味のある話題", "興味なし", "スタイル", "語彙"],
  ]) {
    const md = [
      "# 我的閱讀與伴讀記憶（MEMORY.md）", "## 自選", "日食",
      "## " + more, "AI <!-- hidden --> ロボット", "星系 <!--", "# 不想看", "ignored", "--> 雪山",
      "## " + less, "### Examples", "betting",
      "## " + style, "### 例子", "rust", "## " + translation, "#### 例子", "python",
    ].join("\r\n");
    expect(scoreTextByMemory("日食 AI 星系 雪山", md)).toBe(4);
    expect(scoreTextByMemory("ロボット", md)).toBeGreaterThan(0);
    expect(scoreTextByMemory("betting", md)).toBe(-2);
    expect(scoreTextByMemory("hidden ignored rust python chair", md)).toBe(0);
  }
  expect(scoreTextByMemory("暗物质", "## 自选\n<!-- 跨行\n暗物质")).toBe(0);
  expect(scoreTextByMemory("摄影 地质 Rust", "# 艺术风格\n摄影\n# Stone\n地质\n# 编程语言\nRust")).toBe(3);
});
