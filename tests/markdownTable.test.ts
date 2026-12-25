/**
 * [INPUT]: depends on expect, test from "nsh/test" and markdownTable helpers from ../src/utils/markdownTable
 * [OUTPUT]: verifies GFM table splitting, fenced code immunity, escaped/backtick pipes, cell normalization, label stripping, and incomplete streaming table handling
 * [POS]: Unit test suite for Sip's defensive zero-horizontal-scroll chat table parser
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  normalizeTableCellMarkdown,
  splitMarkdownTables,
  stripInlineMarkdownForLabel,
} from "../src/utils/markdownTable";

test("splitMarkdownTables 解析标准两列与多列表格并保留前后正文", () => {
  const md = [
    "先看核心对比：",
    "",
    "| 核心观点 | 关键事实或数据 |",
    "| :--- | ---: |",
    "| **1. 转向精准可控性** | 视频生成从 3-5 秒无声片段升级到更长镜头 |",
    "| 2. 3D 预演更稳 | 30 秒广告仅耗 90 积分 |",
    "",
    "一句话总结：可视化验证更可靠。",
  ].join("\n");

  const segs = splitMarkdownTables(md);
  expect(segs.length).toBe(3);
  expect(segs[0].kind).toBe("text");
  expect(segs[2].kind).toBe("text");
  expect(segs[1].kind).toBe("table");
  if (segs[1].kind === "table") {
    expect(segs[1].table.headers).toEqual(["核心观点", "关键事实或数据"]);
    expect(segs[1].table.alignments).toEqual(["left", "right"]);
    expect(segs[1].table.rows.length).toBe(2);
    expect(segs[1].table.rows[0][0]).toBe("**1. 转向精准可控性**");
    expect(segs[1].table.rows[1][1]).toBe("30 秒广告仅耗 90 积分");
  }
});

test("splitMarkdownTables 忽略代码围栏内的管道符表格", () => {
  const md = [
    "```markdown",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
    "```",
  ].join("\n");

  const segs = splitMarkdownTables(md);
  expect(segs.length).toBe(1);
  expect(segs[0].kind).toBe("text");
});

test("splitMarkdownTables 正确处理转义竖线与行内代码竖线", () => {
  const md = [
    "| 写法 | 示例 |",
    "| --- | --- |",
    "| 转义竖线 | a \\| b |",
    "| 代码竖线 | `x|y` |",
  ].join("\n");

  const segs = splitMarkdownTables(md);
  expect(segs.length).toBe(1);
  expect(segs[0].kind).toBe("table");
  if (segs[0].kind === "table") {
    expect(segs[0].table.rows[0]).toEqual(["转义竖线", "a \\| b"]);
    expect(segs[0].table.rows[1]).toEqual(["代码竖线", "`x|y`"]);
  }
  expect(normalizeTableCellMarkdown("第一行<br/>第二行 · a \\| b")).toBe(
    "第一行\n第二行 · a | b"
  );
  expect(stripInlineMarkdownForLabel("**核心观点** (`key`)")).toBe(
    "核心观点 (key)"
  );
});

test("splitMarkdownTables 对仅有表头而无数据行的流式片段保持纯文本", () => {
  const md = [
    "| 核心观点 | 依据 |",
    "| --- | --- |",
  ].join("\n");

  const segs = splitMarkdownTables(md);
  expect(segs.length).toBe(1);
  expect(segs[0].kind).toBe("text");
});

test("splitMarkdownTables 不会误判无多横线的 -|- 文本为表格", () => {
  const md = [
    "左 | 右",
    "- | -",
    "一 | 二",
  ].join("\n");

  const segs = splitMarkdownTables(md);
  expect(segs.length).toBe(1);
  expect(segs[0].kind).toBe("text");
});
