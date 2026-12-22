/**
 * [INPUT]: depends on expect, open, test from "nsh/test" and AiAnswerReadAloudFixture
 * [OUTPUT]: verifies AI answer action bar read-aloud: code-only answers report nothing to read, prose answers take over the shared sipTts session
 * [POS]: Regression suite for the AI chat answer read-aloud button
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";

test("AI 回答操作栏朗读：纯图解回答提示无可读文字，正文回答接管共享朗读会话", async () => {
  using app = await open("./AiAnswerReadAloudFixture.tsx", { locale: "zh-CN" });
  await app.setViewport(900, 600);
  await app.waitFor("text:tts-owner:none");

  await app.press("id:ai-answer-read-aloud");
  await app.waitFor("text:toast:这条回答没有可朗读的文字");
  expect(app.shows("text:tts-owner:none")).toBe(true);

  await app.press("id:show-prose");
  await app.waitFor("text:answer:prose");
  await app.press("id:ai-answer-read-aloud");
  await app.waitFor("text:tts-owner:answer");
});
