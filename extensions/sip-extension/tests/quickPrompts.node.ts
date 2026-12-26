/**
 * [INPUT]: quickPrompts 纯逻辑工具与 companionBrainUI 伴读控制器（linkedom 模拟 DOM）。
 * [OUTPUT]: 验证提示词清洗、斜杠模糊检索与展开、离线合并、以及伴读 `/` 菜单的检索/Tab 填入/Enter 发送/内联新建保存。
 * [POS]: 快捷提示词与 Sip 互通能力的单元测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseHTML } from "linkedom";
import { mountCompanionBrainUI } from "../src/lib/companionBrainUI.ts";
import {
  DEFAULT_QUICK_PROMPTS,
  expandSlashQuickPrompt,
  filterSlashQuickPrompts,
  mergeOfflineQuickPrompts,
  parseSlashQuery,
  sanitizeQuickPrompts,
} from "../src/lib/quickPrompts.ts";
import type { PageContext, QuickPromptItem } from "../src/lib/types.ts";

function setupCompanion(
  t: TestContext,
  handler: (msg: Record<string, unknown>) => unknown,
) {
  const { document, window } = parseHTML("<html><head></head><body><div id='app'></div></body></html>");
  for (const [key, value] of [
    ["document", document],
    ["window", window],
    [
      "browser",
      {
        runtime: {
          sendMessage: async (msg: Record<string, unknown>) => {
            if (msg.type === "SIP_GET_SETTINGS") return {};
            if (msg.type === "SIP_AI_CATALOG") return { ok: false };
            if (msg.type === "SIP_AMBIENT_SEARCH") return { ok: true, connections: [], hits: [] };
            if (msg.type === "SIP_SAVE_SETTINGS") return { ok: true };
            if (msg.type === "SIP_AI_WARM") return { ok: true };
            return await handler(msg);
          },
        },
      },
    ],
  ] as const) {
    const prev = Object.getOwnPropertyDescriptor(globalThis, key);
    t.after(() => {
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    });
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const root = document.getElementById("app")! as unknown as HTMLElement;
  return { root, document, window };
}

const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

test("sanitizeQuickPrompts 清洗斜杠、忽略旧内置分类、去重并限制 60 条", () => {
  const many = Array.from({ length: 65 }, (_, i) => ({
    id: `p-${i}`,
    title: `标题 ${i}`,
    body: `正文 ${i}`,
    scope: "all",
  }));
  const cleaned = sanitizeQuickPrompts([
    {
      id: " custom-1 ",
      title: " 商业拆解 ",
      slash: " /Biz ",
      category: "understand",
      scope: "unknown",
      body: " 拆解商业模式 ",
    },
    {
      id: "custom-2",
      title: "播客笔记",
      category: "播客",
      scope: "media",
      prompt: "整理要点",
    },
    { id: "", title: "无ID", body: "应丢弃" },
    { id: "custom-1", title: "重复ID", body: "应忽略" },
    ...many,
  ]);
  assert.equal(cleaned.length, 60);
  assert.equal(cleaned[0].id, "custom-1");
  assert.equal(cleaned[0].title, "商业拆解");
  assert.equal(cleaned[0].slash, "biz");
  assert.equal(cleaned[0].category, undefined);
  assert.equal(cleaned[0].scope, "all");
  assert.equal(cleaned[0].body, "拆解商业模式");
  assert.equal(cleaned[1].category, "播客");
  assert.equal(cleaned[1].scope, "media");
  assert.equal(cleaned[1].body, "整理要点");
});

test("parseSlashQuery、filterSlashQuickPrompts 与 expandSlashQuickPrompt", () => {
  assert.equal(parseSlashQuery("/"), "");
  assert.equal(parseSlashQuery("/fey"), "fey");
  assert.equal(parseSlashQuery("/feynman 补充"), null);
  assert.equal(parseSlashQuery("普通问题"), null);

  const hits = filterSlashQuickPrompts(DEFAULT_QUICK_PROMPTS, "fey");
  assert.equal(hits[0]?.id, "builtin-feynman");

  const expanded = expandSlashQuickPrompt("/feynman 重点讲第3段", DEFAULT_QUICK_PROMPTS);
  assert.ok(expanded?.startsWith(DEFAULT_QUICK_PROMPTS[0].body));
  assert.ok(expanded?.includes("补充要求：重点讲第3段"));

  assert.equal(expandSlashQuickPrompt("/画图 信息图", DEFAULT_QUICK_PROMPTS), null);
});

test("mergeOfflineQuickPrompts 保留新增、覆盖同 ID 修改并保留未改动远端项", () => {
  const remote: QuickPromptItem[] = [
    { id: "a", title: "旧A", scope: "all", body: "旧正文A" },
    { id: "b", title: "远端B", scope: "all", body: "远端正文B" },
  ];
  const local: QuickPromptItem[] = [
    { id: "c", title: "离线新增C", scope: "article", body: "新C" },
    { id: "a", title: "离线改A", scope: "all", body: "新正文A" },
  ];
  const merged = mergeOfflineQuickPrompts(local, remote);
  assert.deepEqual(
    merged.map((x) => [x.id, x.title]),
    [
      ["c", "离线新增C"],
      ["a", "离线改A"],
      ["b", "远端B"],
    ],
  );
});

test("伴读 / 菜单支持实时筛选、Tab 填入、Enter 发送与内联新建保存", async (t) => {
  let remotePrompts: QuickPromptItem[] = [
    { id: "r1", title: "费曼大白话", slash: "feynman", scope: "all", body: "用大白话讲透。" },
    { id: "r2", title: "红队反方", slash: "redteam", scope: "all", body: "列出三个反方观点。" },
  ];
  const sentQuestions: string[] = [];
  const savedPayloads: QuickPromptItem[][] = [];

  const { root, window } = setupCompanion(t, (msg) => {
    if (msg.type === "SIP_QUICK_PROMPTS_GET") {
      return { ok: true, synced: true, prompts: remotePrompts };
    }
    if (msg.type === "SIP_QUICK_PROMPTS_SAVE") {
      remotePrompts = msg.prompts as QuickPromptItem[];
      savedPayloads.push(remotePrompts);
      return { ok: true, synced: true, prompts: remotePrompts };
    }
    if (msg.type === "SIP_AI_ASK") {
      sentQuestions.push(String(msg.question));
      return { ok: true, answer: "收到回答" };
    }
    assert.fail(`unexpected message: ${String(msg.type)}`);
  });

  const page: PageContext = {
    url: "https://reader.example.invalid/qp",
    title: "测试页",
    text: "测试正文内容。",
  };
  const ui = mountCompanionBrainUI({ root, getPageContext: async () => page });
  t.after(ui.dispose);
  await settle();

  // 1. 输入 /fey 打开并过滤菜单
  let ta = root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
  ta.value = "/fey";
  ta.dispatchEvent(new window.Event("input"));
  await settle();
  const rows = root.querySelectorAll(".cb-slash-row");
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent ?? "", /费曼大白话/);

  // 2. Tab 填入输入框，不直接发送
  ta = root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
  ta.dispatchEvent(
    Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
      key: "Tab",
      shiftKey: false,
      isComposing: false,
    }),
  );
  await settle();
  ta = root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
  assert.equal(ta.value, "用大白话讲透。");
  assert.equal(sentQuestions.length, 0);

  // 3. 再次输入 /red 并按 Enter 直接发送
  ta.value = "/red";
  ta.dispatchEvent(new window.Event("input"));
  await settle();
  ta = root.querySelector<HTMLTextAreaElement>("textarea[name='q']")!;
  ta.dispatchEvent(
    Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), {
      key: "Enter",
      shiftKey: false,
      isComposing: false,
    }),
  );
  await settle();
  assert.equal(sentQuestions[0], "列出三个反方观点。");

  // 4. 点 / 按钮打开菜单并内联新建提示词
  root.querySelector<HTMLButtonElement>("[data-act='open-slash']")!.click();
  await settle();
  root.querySelector<HTMLButtonElement>("[data-act='slash-toggle-create']")!.click();
  await settle();
  const titleInp = root.querySelector<HTMLInputElement>("#cbSlashNewTitle")!;
  const bodyInp = root.querySelector<HTMLTextAreaElement>("#cbSlashNewBody")!;
  const slashInp = root.querySelector<HTMLInputElement>("#cbSlashNewSlash")!;
  titleInp.value = "提炼商业模式";
  titleInp.dispatchEvent(new window.Event("input"));
  bodyInp.value = "分析它的收入来源和护城河。";
  bodyInp.dispatchEvent(new window.Event("input"));
  slashInp.value = "biz";
  slashInp.dispatchEvent(new window.Event("input"));
  root.querySelector<HTMLButtonElement>("[data-act='slash-save-new']")!.click();
  await settle();
  assert.equal(savedPayloads.length, 1);
  assert.equal(savedPayloads[0][0].title, "提炼商业模式");
  assert.equal(savedPayloads[0][0].slash, "biz");
  assert.match(root.querySelector(".cb-slash-menu")?.textContent ?? "", /提炼商业模式/);
});
