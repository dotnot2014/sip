/**
 * [INPUT]: 划词引擎状态、异步配置回执和模拟 browser.storage.local。
 * [OUTPUT]: 验证对比来源、临时切换、显式保存、并发设置、失败重试和恢复网页引擎。
 * [POS]: 测试实际偏好状态与浏览器设置读写。无需启动 Sip 或浏览器。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";

import { comparisonEngine, SelectionEngineChoice } from "../src/lib/selectionEngineChoice.ts";
import { currentTranslation } from "../src/lib/selectionPopoverModel.ts";
import { loadSettings, saveSettings } from "../src/lib/storage.ts";
import { DEFAULT_EXT_SETTINGS, normalizeSelectionEngines, type ExtSettings } from "../src/lib/types.ts";

test("对比避开当前请求及实际来源，同服务的备用接口也视为同一译者", () => {
  assert.equal(comparisonEngine("auto"), "google");
  assert.equal(comparisonEngine("ai", "google2"), "microsoft");
  assert.equal(comparisonEngine("google", "google"), "microsoft");
  assert.equal(comparisonEngine("google", "Microsoft"), "bilibili");
  assert.equal(comparisonEngine("google", "edge"), "bilibili");
  assert.equal(comparisonEngine("microsoft", "google"), "bilibili");
  assert.equal(comparisonEngine("bilibili", "microsoft"), "google");
});

test("复制和划线取同一版有效译文，重新查询时禁用上次的结果", () => {
  const primary = { ok: true, translation: " 本次选用 " };
  const compareResult = { ok: true, translation: " 对比译文 " };
  assert.equal(currentTranslation(primary, { loading: false, compareResult }), "本次选用");
  assert.equal(currentTranslation(primary, { loading: true, compareResult }), "");
  assert.equal(currentTranslation({ ok: false }, { loading: false, compareResult }), "对比译文");
  assert.equal(currentTranslation(null, { loading: false, compareResult: { ok: false, error: "失败" } }), "");
});

test("划词默认只保存点击时选择的引擎，后续打开和跟随网页读取现行偏好", async () => {
  let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS, translateEngine: "microsoft" };
  const writes: Array<ExtSettings["selectionTranslateEngine"]> = [];
  let finish = () => {};
  const choice = new SelectionEngineChoice(() => settings, async (engine) => {
    writes.push(engine);
    await new Promise<void>((resolve) => { finish = resolve; });
    settings = { ...settings, selectionTranslateEngine: engine };
  });

  choice.begin();
  assert.equal(choice.current, "microsoft");
  choice.select("google");
  choice.begin();
  assert.equal(choice.current, "microsoft");

  choice.select("google");
  const pinned = choice.setDefault("google");
  choice.select("ai");
  finish();
  assert.equal(await pinned, false);
  assert.deepEqual(writes, ["google"]);
  assert.equal(choice.current, "ai");
  assert.equal(choice.defaultEngine, "google");
  assert.equal(settings.translateEngine, "microsoft");

  choice.begin();
  assert.equal(choice.current, "google");
  const follow = choice.setDefault(null);
  settings = { ...settings, translateEngine: "bilibili" };
  finish();
  assert.equal(await follow, true);
  assert.equal(choice.current, "bilibili");
  assert.equal(choice.defaultEngine, null);
  assert.deepEqual(writes, ["google", null]);
});

test("保存失败保持原偏好，迟到回执不改已经换页的本次引擎", async () => {
  let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS, selectionTranslateEngine: "google" };
  let finish = () => {};
  let fail = true;
  const choice = new SelectionEngineChoice(() => settings, async (engine) => {
    if (fail) throw new Error("本地存储失败");
    await new Promise<void>((resolve) => { finish = resolve; });
    settings = { ...settings, selectionTranslateEngine: engine };
  });

  choice.begin();
  assert.equal(await choice.setDefault(null), false);
  assert.equal(choice.defaultEngine, "google");
  assert.match(choice.message, /保存失败/);
  assert.equal(choice.saving, false);

  fail = false;
  const follow = choice.setDefault(null);
  choice.begin();
  choice.select("ai");
  finish();
  assert.equal(await follow, false);
  assert.equal(choice.current, "ai");
  assert.equal(choice.defaultEngine, null);
  choice.begin();
  assert.equal(choice.current, "auto");
});

test("旧设置与无效值跟随网页，并发保存互不覆盖，失败后可重试", async (t) => {
  const key = "sip_ext_settings_v1";
  const store: Record<string, unknown> = { [key]: { translateEngine: "microsoft" } };
  let fail = false;
  const chrome = {
    storage: {
      local: {
        async get() { return structuredClone(store); },
        async set(items: Record<string, unknown>) {
          await new Promise((resolve) => setTimeout(resolve, 5));
          if (fail) throw new Error("存储写入失败");
          Object.assign(store, structuredClone(items));
        },
      },
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: chrome });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });

  assert.equal((await loadSettings()).selectionTranslateEngine, null);
  store[key] = { translateEngine: "microsoft", selectionTranslateEngine: "unknown" };
  assert.equal((await loadSettings()).selectionTranslateEngine, null);
  await Promise.all([
    saveSettings({ selectionTranslateEngine: "google" }),
    saveSettings({ translateEngine: "bilibili", inputTranslateEnabled: false }),
  ]);
  const saved = await loadSettings();
  assert.equal(saved.selectionTranslateEngine, "google");
  assert.equal(saved.translateEngine, "bilibili");
  assert.equal(saved.inputTranslateEnabled, false);

  fail = true;
  await assert.rejects(saveSettings({ selectionTranslateEngine: null }), /存储写入失败/);
  assert.equal((await loadSettings()).selectionTranslateEngine, "google");
  fail = false;
  assert.equal((await saveSettings({ selectionTranslateEngine: null })).selectionTranslateEngine, null);
  assert.equal((await loadSettings()).translateEngine, "bilibili");
});

test("Bob 式多引擎勾选支持并行添加、最少保留一项与持久化规范化", async () => {
  assert.deepEqual(normalizeSelectionEngines(["google", "microsoft", "google", "bad"]), ["google", "microsoft"]);
  assert.equal(normalizeSelectionEngines([]), null);
  assert.equal(normalizeSelectionEngines("google"), null);

  let settings: ExtSettings = { ...DEFAULT_EXT_SETTINGS, translateEngine: "microsoft", selectionEngines: null };
  const persisted: Array<ExtSettings["selectionEngines"]> = [];
  const choice = new SelectionEngineChoice(
    () => settings,
    async (engine) => {
      settings = { ...settings, selectionTranslateEngine: engine };
    },
    async (engines) => {
      persisted.push(engines);
      settings = { ...settings, selectionEngines: engines };
    },
  );
  choice.begin();
  assert.deepEqual(choice.activeEngines, ["microsoft"]);
  // 只剩一项时禁止取消勾选
  assert.equal(choice.toggleEngine("microsoft").changed, false);
  // 添加第二个引擎
  const addRes = choice.toggleEngine("google");
  assert.equal(addRes.changed, true);
  assert.equal(addRes.added, true);
  assert.deepEqual(choice.activeEngines, ["microsoft", "google"]);
  assert.deepEqual(persisted.at(-1), ["microsoft", "google"]);

  // 新打开选区时自动恢复两项勾选
  choice.begin();
  assert.deepEqual(choice.activeEngines, ["microsoft", "google"]);

  // 选用第二项后移除第一项
  assert.equal(choice.setPrimary("google"), true);
  assert.equal(choice.current, "google");
  const rmRes = choice.toggleEngine("microsoft");
  assert.equal(rmRes.changed, true);
  assert.deepEqual(choice.activeEngines, ["google"]);
  assert.equal(choice.current, "google");

  // 恢复到只剩默认项时存储为 null（跟随默认）
  choice.toggleEngine("microsoft");
  choice.toggleEngine("google");
  assert.deepEqual(choice.activeEngines, ["microsoft"]);
  assert.equal(persisted.at(-1), null);
});
