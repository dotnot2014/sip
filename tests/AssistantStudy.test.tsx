/**
 * [INPUT]: 通过固定编号访问助理输入框。学习助理独立窗口与夹具状态。AssistantStudyChecks 提供可见性检查。
 * [OUTPUT]: 验证普通问题中断回填与模型配置入口、空书库无伪造内容且旧置顶卡/快捷入口均已移除、窄窗顶栏布局稳健、搜索对话循环定位，以及书籍建议失败后可重试。
 * [POS]: 学习助理纯净对话视图与书籍跳转回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

import { fits, visible } from "./AssistantStudyChecks";

test("学习中断时普通问题先放回输入框，配置错误能打开设置", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 470, height: 800,
    storage: { "assistant.interrupt": "setup" }, reducedMotion: true });
  const question = "帮我找到上周读的一篇文章";
  await app.waitFor("id:learning-assistant-view");
  await app.type("id:ai-composer-input", question);
  await app.press("id:ai-composer-send");
  await app.waitFor("text:编辑问题");
  expect(app.shows("text:配置模型")).toBe(true);
  expect(app.shows("text:重新回答")).toBe(false);
  await app.press("text:编辑问题");
  await app.waitFor("text:复制问题");
  expect(app.storage()["assistant.questionCount"]).toBe("1");
  await app.press("id:ai-composer-send");
  await app.waitUntil(() => app.storage()["assistant.questionCount"] === "2");
  expect(app.storage()["assistant.question"]).toBe(question);
});

test("空书库没有伪造内容且不显示旧版置顶卡与快捷栏", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 860, height: 740 });
  await app.waitFor("id:learning-assistant-view");
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  expect(app.shows("id:assistant-jump-study")).toBe(false);
  expect(app.shows("id:assistant-pick-now-btn")).toBe(false);
  expect(app.shows("id:assistant-quick-exercises")).toBe(false);
  expect(app.storage()["assistant.question"]).toBeUndefined();
});

test("助理窄窗顶栏布局稳健 · zh-CN", async () => {
  const width = 440;
  using app = await open("./AssistantStudy.tsx", { platform: "windows", locale: "zh-CN", width, height: 790, colorScheme: "dark", storage: { "assistant.scenario": "review" } });
  await app.setViewport(width, 790);
  await app.waitFor("id:learning-assistant-view");
  fits(app, "header-persona-btn", width);
  fits(app, "memory-btn", width);
  expect(app.shows("id:assistant-jump-study")).toBe(false);
  expect(app.shows("id:assistant-pick-now-btn")).toBe(false);
  expect(app.shows("id:assistant-next-step-card")).toBe(false);
  expect(app.shows("id:assistant-quick-exercises")).toBe(false);
});

test("搜索对话跳至首个真实命中，回车与上下按钮循环定位", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 720, height: 720,
    storage: { "assistant.scenario": "search" }, reducedMotion: true });
  await app.waitFor("id:ai-composer-tools");
  await app.press("id:ai-composer-tools");
  await app.press("text:搜索对话内容（⌘⇧F）");
  await app.waitFor("id:assistant-find-bar");
  const first = "assistant-turn-history-2";
  const second = "assistant-turn-history-12";
  const third = "assistant-turn-history-20";
  const check = async (label: string, id: string) => {
    await app.waitFor(`text:${label}`);
    await app.waitUntil(() => Boolean(visible(app, id)));
  };

  await app.type("id:assistant-find-bar", "月相样本");
  await check("1/3", first);
  await app.keyboard.press("enter");
  await check("2/3", second);
  await app.press("label:下一处");
  await check("3/3", third);
  await app.press("label:下一处");
  await check("1/3", first);
  await app.press("label:上一处");
  await check("3/3", third);
  await app.clear("id:assistant-find-bar");
  await app.type("id:assistant-find-bar", "没有这条记录");
  await app.waitFor("text:无匹配");
  expect(visible(app, third)).toBeTruthy();
});

test("助理书籍建议在下载或本地文件失败后可重试，成功时保留原书位置", async () => {
  const { sipApi } = await import("../src/api/client");
  const { activeChannel } = await import("../src/store/appStore");
  const {
    activeBookDetail, activeBookLoading, bookAppearance, bookQuickPrompts,
    DEFAULT_BOOK_APPEARANCE, openBookReader, parseBookDeepLink,
  } = await import("../src/store/bookStore");
  const originalGetBook = sipApi.getBookDetail;
  const originalFetch = globalThis.fetch;
  const previous = {
    channel: activeChannel(), detail: activeBookDetail(), loading: activeBookLoading(),
    appearance: bookAppearance(), prompts: bookQuickPrompts(),
  };
  const book = {
    id: "book-demo", filePath: "/fixture/missing.pdf", fileName: "missing.pdf", format: "pdf",
    fileSize: 123, fileHash: "synthetic", title: "示例书籍", author: "作者", language: "zh",
    status: "reading" as const, progressFraction: 0.2, lastCfi: "", lastPage: 3, totalPages: 30,
    currentChapter: "第一章", readingSeconds: 50, isStarter: false, linkedOnly: false,
    sourceTag: "fixture", addedAt: 1, lastReadAt: 2, highlightCount: 1,
  };
  const detail = {
    book, bookUrl: "http://127.0.0.1:9521/book/book-demo?token=fixture", engineUrl: "about:blank",
    coverUrl: "", bookmarks: [], chats: [], draft: "", prompts: [], appearance: DEFAULT_BOOK_APPEARANCE,
  };
  const origin = { mode: "assistant" as const, label: "学习助理" };
  const target = parseBookDeepLink("sip://book/book-demo?page=19")!;
  let navigations = 0;
  let probes = 0;
  const read = () => openBookReader(target.bookId, { ...target, keepReturnStack: true,
    beforeNavigate: () => { navigations++; return true; },
  });

  try {
    activeChannel.set(origin);
    activeBookDetail.set(detail);
    sipApi.getBookDetail = async () => { throw new Error("模拟 WebDAV 下载失败"); };
    globalThis.fetch = async (_url, request) => {
      expect(new Headers(request?.headers).get("range")).toBe("bytes=0-0");
      probes++;
      return new Response("Not Found", { status: 404 });
    };

    expect(await read()).toBe(false);
    expect(activeChannel()).toBe(origin);
    expect(activeBookLoading()).toBe(false);
    expect(probes).toBe(0);

    sipApi.getBookDetail = async () => detail;
    expect(await read()).toBe(false);
    expect(activeChannel()).toBe(origin);
    expect(activeBookLoading()).toBe(false);
    expect(probes).toBe(1);
    expect(navigations).toBe(0);

    let startProbe!: () => void;
    const started = new Promise<void>((resolve) => { startProbe = resolve; });
    let completeProbe!: (result: Response) => void;
    const pending = new Promise<Response>((resolve) => { completeProbe = resolve; });
    globalThis.fetch = async () => { startProbe(); return pending; };
    const retry = read();
    await started;
    expect(activeChannel()).toBe(origin);
    expect(navigations).toBe(0);
    completeProbe(new Response("x", { status: 206 }));
    expect(await retry).toBe(true);
    expect(navigations).toBe(1);
    expect(activeChannel().mode).toBe("book-reader");
    expect(activeBookDetail()?.book.lastPage).toBe(19);
  } finally {
    sipApi.getBookDetail = originalGetBook;
    globalThis.fetch = originalFetch;
    activeChannel.set(previous.channel);
    activeBookDetail.set(previous.detail);
    activeBookLoading.set(previous.loading);
    bookAppearance.set(previous.appearance);
    bookQuickPrompts.set(previous.prompts);
  }
});
