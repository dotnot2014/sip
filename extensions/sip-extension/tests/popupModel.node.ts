/**
 * [INPUT]: 页面语言采样文本、docLang 与弹窗场景状态输入。
 * [OUTPUT]: 验证中/外文判定边界与五类场景优先级。
 * [POS]: 方案 1 弹窗场景模型纯函数单测。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { classifyPageLanguage, resolvePopupScene } from "../src/lib/popupModel.ts";

test("classifyPageLanguage 准确区分纯英文、纯中文、含术语中文与极短文本回退", () => {
  assert.equal(
    classifyPageLanguage("A clear record makes the change easier to follow during daily browser reading.", "en"),
    "non-zh",
  );
  assert.equal(
    classifyPageLanguage("这是一个关于浏览器扩展极简信息架构和阅读体验设计的中文长篇文章段落。", "zh-CN"),
    "zh",
  );
  assert.equal(
    classifyPageLanguage(
      "我们在重构 Chrome MV3 与 TypeScript 扩展弹窗时，把高频操作和站点开关精简成了 Apple 原生菜单风格。",
      "en",
    ),
    "zh",
  );
  assert.equal(classifyPageLanguage("首页", "zh-Hans"), "zh");
  assert.equal(classifyPageLanguage("Home", "en-US"), "non-zh");
  assert.equal(classifyPageLanguage("", ""), "non-zh");
});

test("resolvePopupScene 严格遵守 disabled > pdf > video > zh-article > foreign-article 优先级", () => {
  assert.equal(
    resolvePopupScene({ isDisabled: true, hasPdf: true, connected: true, isVideo: true, pageLang: "zh" }),
    "disabled",
  );
  assert.equal(
    resolvePopupScene({ isDisabled: false, hasPdf: true, connected: true, isVideo: true, pageLang: "zh" }),
    "pdf",
  );
  assert.equal(
    resolvePopupScene({ isDisabled: false, hasPdf: true, connected: false, isVideo: true, pageLang: "zh" }),
    "video",
  );
  assert.equal(
    resolvePopupScene({ isDisabled: false, hasPdf: false, connected: true, isVideo: true, pageLang: "zh" }),
    "video",
  );
  assert.equal(
    resolvePopupScene({ isDisabled: false, hasPdf: false, connected: true, isVideo: false, pageLang: "zh" }),
    "zh-article",
  );
  assert.equal(
    resolvePopupScene({ isDisabled: false, hasPdf: false, connected: true, isVideo: false, pageLang: "non-zh" }),
    "foreign-article",
  );
});
