/**
 * [INPUT]: noteMarkdown 归一化批注。articleImages 预处理正文。nsh/base 的 TextView 解析文档并提取复制文本。
 * [OUTPUT]: 验证换行与列表归一化，核对深层引用及分段到达的代码块保留的正文。
 * [POS]: Regression tests for display-time highlight note Markdown normalization
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { TextView } from "nsh/base";
import { test, expect } from "nsh/test";
import { prepareDocumentImages } from "../src/utils/articleImages";
import { normalizeNoteMarkdown } from "../src/utils/noteMarkdown";

test("normalizeNoteMarkdown normalizes CRLF and CR line endings to LF", () => {
  expect(normalizeNoteMarkdown("第一行\r\n第二行\r第三行\n第四行")).toBe(
    "第一行\n第二行\n第三行\n第四行"
  );
  expect(normalizeNoteMarkdown("")).toBe("");
});

test("normalizeNoteMarkdown converts leading Unicode bullets while preserving indentation", () => {
  const input = [
    "1. 用“流动”倒逼基建升级",
    "   • 创业启示：好的组织架构往往是被高频业务流逼出来的。",
    "   • 个人成长启示：先让输出和作品流动起来。",
    "2. 互通有无与专业分工",
    "• 顶级项目也适用",
  ].join("\n");

  expect(normalizeNoteMarkdown(input)).toBe(
    [
      "1. 用“流动”倒逼基建升级",
      "   - 创业启示：好的组织架构往往是被高频业务流逼出来的。",
      "   - 个人成长启示：先让输出和作品流动起来。",
      "2. 互通有无与专业分工",
      "- 顶级项目也适用",
    ].join("\n")
  );
});

test("normalizeNoteMarkdown skips bullet conversion inside fenced code blocks", () => {
  const input = [
    "• 外部要点",
    "```md",
    "• 代码块内保持原样",
    "```",
    "~~~text",
    "  • 波浪线代码块也保持原样",
    "~~~",
    "• 恢复转换",
  ].join("\n");

  expect(normalizeNoteMarkdown(input)).toBe(
    [
      "- 外部要点",
      "```md",
      "• 代码块内保持原样",
      "```",
      "~~~text",
      "  • 波浪线代码块也保持原样",
      "~~~",
      "- 恢复转换",
    ].join("\n")
  );
});

test("normalizeNoteMarkdown leaves standard Markdown and inline bullets untouched", () => {
  const input = [
    "## 核心摘记",
    "> 这是一段引用",
    "- 已有列表项 · 含 • 行内符号",
    "1. 有序列表 **加粗** 与 [链接](https://example.com)",
  ].join("\n");

  expect(normalizeNoteMarkdown(input)).toBe(input);
});

test("批注的深层引用和逐步补全的代码围栏保留正文", () => {
  const quote = "> ".repeat(96) + "引用内容";
  const prefix = [quote, "", "引用之后", "", "```text", "• 原样保留", ""].join("\n");
  for (const suffix of ["", "`", "``", "```", "```\n\n代码之后"]) {
    const doc = TextView.parse(normalizeNoteMarkdown(prefix + suffix));
    const copied = TextView.plainText(prepareDocumentImages(doc).doc);
    expect(copied).toContain("引用内容");
    expect(copied).toContain("引用之后");
    expect(copied).toContain("• 原样保留");
    if (suffix.includes("代码之后")) expect(copied).toContain("代码之后");
  }
});

test("普通引用不改动显示层级", () => {
  const parsed = TextView.parse("> 一层\n> > 二层");
  expect(prepareDocumentImages(parsed).doc).toBe(parsed);
});
