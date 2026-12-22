/**
 * [INPUT]: normalizeNoteMarkdown from ../src/utils/noteMarkdown
 * [OUTPUT]: Unit tests for line-ending normalization, Unicode bullet conversion, fenced code block protection, and standard Markdown preservation
 * [POS]: Regression tests for display-time highlight note Markdown normalization
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { test, expect } from "nsh/test";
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
