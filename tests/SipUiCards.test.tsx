/**
 * [INPUT]: depends on expect, open, test from "nsh/test" and ./SipUiCards.tsx fixture
 * [OUTPUT]: headless NSH UI tests verifying recall Socratic hints & grading, sequence checklist & timestamp seek callback, and compare wide table (>=460pt) vs narrow compact (<460pt) + offline Quiz Me toggle
 * [POS]: L2 native rendering verification suite for Sip's 5 Learning UI primitives
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("SipUiCard recall 支持单选核对与苏格拉底渐进提示", async () => {
  using app = await open("./SipUiCards.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 780,
    height: 800,
  });

  await app.waitFor("text:记忆巩固测验");
  await app.press("id:sip-ui-recall-hint");
  await app.waitFor("text:提示 1：想一想哪一种会触发提取困难");
  await app.press("id:sip-ui-recall-opt-1");
  await app.waitFor("text:主动提取与间隔效应叠加最显著。");
});

test("SipUiCard sequence 支持时间戳跳播与清单勾选", async () => {
  using app = await open("./SipUiCards.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 780,
    height: 800,
  });

  await app.waitFor("id:sip-ui-seq-check-0");
  await app.press("id:sip-ui-seq-check-0");
  await app.press("id:sip-ui-seq-badge-0");
  await app.waitFor("text:150");
});

test("SipUiCard compare 宽栏网格与窄栏叠卡自适应，支持离线考考我模式", async () => {
  using app = await open("./SipUiCards.tsx", {
    platform: "macos",
    locale: "zh-CN",
    width: 780,
    height: 800,
  });

  await app.waitFor("id:sip-ui-compare-table");
  expect(app.shows("text:构建长期认知")).toBe(true);
  await app.press("id:sip-ui-quiz-toggle-compare");
  await app.waitFor("text:点击揭晓");

  await app.setViewport(340, 800);
  await app.waitFor("id:sip-ui-compare-compact");
});
