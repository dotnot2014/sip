/**
 * [INPUT]: AssistantStudyChecks 保存图鉴与奖励截图。用旧版自动检查偏好验证新版本只接受手动操作。depends on expect, open, test from "nsh/test"
 * [OUTPUT]: 区分前台补查与手动刷新。在 macOS 和 Windows 验证原生窗口并截图。核对四种挑战进度、前后台切换、新图标提示队列、稍后、选用与重试。校验窄窗设置搜索和双击查词的键盘路径与落点。验证侧栏就地编辑。verifies collapsible searchable AgentModelSelector, searchable ScenarioPicker, and left-rail instant Settings Search navigation
 * [POS]: Regression suite for redesigned Sip Settings architecture & large model catalog UX
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { shot } from "./AssistantStudyChecks";
import { expect, open, test } from "nsh/test";
import { detectImageIntent } from "../src/components/AiChatPrimitives";
import { resolveProviderEfforts } from "../src/components/BrandIcon";
import {
  DEFAULT_QUICK_PROMPTS,
  expandSlashQuickPrompt,
  filterQuickPrompts,
  listQuickPromptCategories,
} from "../src/utils/quickPrompts";

test("resolveProviderEfforts 确保 Codex CLI 即使未拉取远端模型或使用自定义模型也始终可设推理强度", () => {
  const fallback = resolveProviderEfforts({}, [], "cli-codex", "");
  expect(fallback).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  const customMdl = resolveProviderEfforts({}, [], "cli-codex", "gpt-5.6-codex");
  expect(customMdl).toEqual(["minimal", "low", "medium", "high", "xhigh"]);
  const claudeNone = resolveProviderEfforts({}, [], "cli-claude", "sonnet");
  expect(claudeNone).toEqual([]);
});

test("quickPrompts 默认不强制分类，支持用户自定义分类筛选与 /slash 展开，且不干扰 /画图", () => {
  expect(DEFAULT_QUICK_PROMPTS.length).toBeGreaterThanOrEqual(8);
  expect(listQuickPromptCategories(DEFAULT_QUICK_PROMPTS)).toEqual([]);
  const custom = [
    { id: "c1", title: "拆商业模式", category: "商业", scope: "all" as const, body: "分析商业模式" },
    { id: "c2", title: "润色标题", category: "写作", scope: "all" as const, body: "优化标题" },
  ];
  expect(listQuickPromptCategories(custom)).toEqual(["商业", "写作"]);
  expect(filterQuickPrompts(custom, { category: "写作" }).map((x) => x.id)).toEqual(["c2"]);
  expect(expandSlashQuickPrompt("/feynman")).toContain("费曼学习法");
  expect(expandSlashQuickPrompt("/redteam 重点看商业模式")).toContain("补充要求：重点看商业模式");
  expect(expandSlashQuickPrompt("/画图 一只小狗")).toBeNull();
});

test("detectImageIntent 精准识别自然语言生图、图文并茂配图，并排除文本总结与原理提问", () => {
  expect(detectImageIntent("生成一个小狗")).toEqual({ mode: "direct", prompt: "生成一个小狗" });
  expect(detectImageIntent("调用图片模型生成一个小狗")).toEqual({
    mode: "direct",
    prompt: "调用图片模型生成一个小狗",
  });
  expect(detectImageIntent("/画图 一只柴犬在草地奔跑")).toEqual({
    mode: "direct",
    prompt: "一只柴犬在草地奔跑",
  });
  expect(detectImageIntent("帮我画一张极简信息图")).toEqual({
    mode: "direct",
    prompt: "帮我画一张极简信息图",
  });
  expect(detectImageIntent("生成漂亮信息图")).toEqual({
    mode: "direct",
    prompt: "生成漂亮信息图",
  });
  expect(detectImageIntent("生成 SVG 信息图")).toEqual({ mode: "none" });
  expect(detectImageIntent("解释一下量子纠缠原理并配一张图")).toEqual({
    mode: "with_answer",
    promptHint: "解释一下量子纠缠原理并配一张图",
  });
  expect(detectImageIntent("生成一个总结")).toEqual({ mode: "none" });
  expect(detectImageIntent("为什么 AI 对话不能生成图片")).toEqual({ mode: "none" });
  expect(detectImageIntent("如何用 Codex 生图？")).toEqual({ mode: "none" });
});

test("大量模型默认折叠并支持关键词搜索选型、场景路由搜索与全局设置搜索跳转", async () => {
  using app = await open("./SettingsRedesign.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-ai");

  // 1. Magpie 风格本机 Agent 胶囊：Claude Code 无推理档时不显示 effort 胶囊
  await app.waitFor("text:Claude Code");
  await app.waitFor("id:agent-models-toggle-cli-claude");
  expect(app.shows("id:agent-effort-chip-cli-claude-trigger")).toBe(false);

  // 1b. 带原生推理档的 Agent（Codex CLI）按需显露 Magpie 同行 effort 下拉胶囊（low / medium / high / xhigh）
  await app.waitFor("text:Codex CLI");
  await app.waitFor("id:agent-effort-chip-cli-codex-trigger");
  await app.press("id:agent-effort-chip-cli-codex-trigger");
  await app.waitFor("id:agent-effort-chip-cli-codex-xhigh");
  await app.press("id:agent-effort-chip-cli-codex-xhigh");
  await app.waitFor("text:已设 Codex CLI 推理档：xhigh");

  // 2. 大体量 Agent（OpenCode 30 个模型）默认折叠在 Magpie 胶囊中，绝不平铺刷屏
  await app.waitFor("text:OpenCode");
  await app.waitFor("id:agent-models-toggle-cli-opencode");
  expect(app.shows("text:(30)")).toBe(true);
  expect(app.shows("text:glm-5.1-high")).toBe(false);

  // 3. 展开 OpenCode Magpie 双栏模型弹层并搜索 "glm 5.1"，选中 glm-5.1-high 后自动收起并更新当前胶囊
  await app.press("id:agent-models-toggle-cli-opencode");
  await app.waitFor("id:agent-model-search-cli-opencode");
  await app.type("id:agent-model-search-cli-opencode", "glm 5.1");
  await app.waitFor("text:glm-5.1-high");
  expect(app.shows("text:deepseek-v4-pro-0813-max")).toBe(false);
  expect(app.shows("text:claude-sonnet-4-5")).toBe(false);
  await app.press("text:glm-5.1-high");
  await app.waitFor("text:glm-5.1-high");
  expect(app.shows("id:agent-model-search-cli-opencode")).toBe(false);

  // 重新打开并点选 Default 恢复 Agent 自带默认
  await app.press("id:agent-models-toggle-cli-opencode");
  await app.waitFor("text:使用 OpenCode 自带默认模型");
  await app.press("text:使用 OpenCode 自带默认模型");
  await app.waitFor("text:(30)");

  // 4. 按场景分配模型：将全局默认切到 OpenCode 后，打开模型选择器应带搜索框并可过滤，且下拉弹层不能高度塌陷
  await app.press("id:settings-tab-scenarios");
  await app.waitFor("id:scenario-provider-default");
  await app.press("id:scenario-provider-default");
  await app.waitFor("text:OpenCode");
  const provPopupBox = app.layout("id:popup-content");
  expect(provPopupBox?.height ?? 0).toBeGreaterThan(120);
  await app.press("text:OpenCode");
  await app.waitFor("id:scenario-model-default");
  await app.press("id:scenario-model-default");
  await app.waitFor("id:scenario-model-search-default");
  const modelPopupBox = app.layout("id:popup-content");
  expect(modelPopupBox?.height ?? 0).toBeGreaterThan(160);
  await app.type("id:scenario-model-search-default", "glm-5.1-high");
  await app.waitFor("text:1/31");
  await app.waitFor("id:scenario-model-opt-default-0");
  await app.press("id:scenario-model-opt-default-0");
  await app.waitFor("text:已更新「全局默认」模型配置");

  // 4b. 验证新增「知识卡片生成」与「双语对照与划词翻译」场景路由可独立分配本机 CLI Agent，且原生推理档渐进显露
  await app.waitFor("id:scenario-provider-cards");
  await app.waitFor("id:scenario-provider-bilingual");
  await app.press("id:scenario-provider-bilingual");
  await app.waitFor("id:scenario-provider-search-bilingual");
  await app.waitFor("id:scenario-provider-opt-bilingual-0");
  const bilingualProvPopupBox = app.layout("id:popup-content");
  const bilingualProvOptBox = app.layout("id:scenario-provider-opt-bilingual-0");
  expect(bilingualProvPopupBox?.height ?? 0).toBeGreaterThan(200);
  expect(bilingualProvPopupBox?.height ?? 0).toBeLessThanOrEqual(325);
  expect(bilingualProvOptBox?.height ?? 0).toBeGreaterThan(20);
  await app.press("id:popup-dismiss");

  await app.press("id:scenario-provider-cards");
  await app.waitFor("id:scenario-provider-opt-cards-0");
  const cardsProvPopupBox = app.layout("id:popup-content");
  const cardsProvOptBox = app.layout("id:scenario-provider-opt-cards-0");
  expect(cardsProvPopupBox?.height ?? 0).toBeGreaterThan(200);
  expect(cardsProvPopupBox?.height ?? 0).toBeLessThanOrEqual(325);
  expect(cardsProvOptBox?.height ?? 0).toBeGreaterThan(20);
  await app.waitFor("text:Claude Code");
  await app.press("text:Claude Code");
  await app.waitFor("text:已更新「知识卡片生成」模型配置");
  expect(app.shows("id:scenario-effort-cards")).toBe(false);

  await app.press("id:scenario-provider-cards");
  await app.waitFor("text:Codex CLI");
  await app.press("text:Codex CLI");
  await app.waitFor("id:scenario-effort-cards");
  await app.press("id:scenario-effort-cards");
  await app.waitFor("id:scenario-effort-opt-cards-4");
  await app.press("id:scenario-effort-opt-cards-4");
  await app.waitFor("text:已更新「知识卡片生成」模型配置");

  // 5. 左栏设置搜索：搜 Anki -> 外部连接；搜 海报 -> 阅读与输出(选文与导出)；搜 微信读书 -> 书库与同步(微信读书)；搜 朗读 -> 语音与朗读(TTS)
  await app.type("id:settings-search-input", "Anki");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:同步生词到 Anki");

  await app.type("id:settings-search-input", "海报");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:金句海报");
  await app.waitFor("text:知识卡片");

  await app.type("id:settings-search-input", "微信读书");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("id:weread-options");

  await app.type("id:settings-search-input", "朗读");
  await app.waitFor("id:settings-search-hit-0");
  await app.press("id:settings-search-hit-0");
  await app.waitFor("text:朗读引擎");
});

test("设置查找可用方向键选择，Esc 先清空再退出设置", async () => {
  using app = await open("./SettingsRedesign.tsx", { platform: "macos", locale: "zh-CN", width: 1320, height: 840 });
  await app.keyboard.press("mod+,");
  const search = "id:settings-search-input";
  await app.waitFor(search);
  await app.keyboard.press("mod+f");
  await app.keyboard.press("a");
  expect(app.value(search)).toBe("a");
  await app.waitFor("id:settings-search-hit-1");
  await app.keyboard.press("down");
  expect(app.accessibility("id:settings-search-hit-1")?.selected).toBe(true);
  await app.keyboard.press("up");
  expect(app.accessibility("id:settings-search-hit-0")?.selected).toBe(true);
  await app.keyboard.press("escape");
  expect(app.value(search)).toBe("");
  await app.keyboard.press("escape");
  expect(app.shows(search)).toBe(false);
});

test("设置搜索直达可见卡片，切换分类回到页首，窄窗临时展开导航", async () => {
  using app = await open("./SettingsRedesign.tsx", { platform: "macos", locale: "zh-CN", width: 1320, height: 840 });
  await app.setViewport(980, 640);
  await app.keyboard.press("mod+,");
  const search = "id:settings-search-input";
  await app.waitFor(search);
  expect(app.shows("id:sidebar-expanded")).toBe(false);
  await app.press("id:settings-navigation");
  await app.waitFor("id:navigation-drawer");
  await app.keyboard.press("escape");
  expect(app.shows("id:settings-content")).toBe(true);
  for (const [query, target] of [["Anki","anki"], ["MCP","mcp"], ["字幕","subtitles"], ["海报","poster"],
    ["选文工具栏","selection"], ["双击查词","book-lookup"], ["预热","prefetch"], ["缓存","storage"], ["缩略图","density"]]) {
    await app.type(search, query);
    await app.submit(search);
    const id = "id:settings-target-" + target;
    await app.waitFor(id);
    await app.wait(100);
    const frame = app.layout(id)!;
    const content = app.layout("id:settings-content")!;
    if (!frame || frame.y < content.y - 2 || frame.y >= content.y + content.height - 52) {
      throw new Error(query + " did not reveal " + target + " at " + JSON.stringify(frame));
    }
    if (target === "book-lookup") {
      await app.waitFor("id:book-lookup-default-ai");
      expect(app.layout("id:book-lookup-default-ai")!.clipped).toBe(false);
      try { await app.screenshot(".nsh/settings-lookup-narrow.png"); }
      catch (error) {
        if (!String(error).includes("a screenshot needs a real platform")) throw error;
      }
    }
  }
  await app.press("id:settings-nav-appearance");
  await app.waitFor("id:ui-font-custom-toggle");
  expect(app.shows("id:ui-font-zh-more")).toBe(false);
  await app.press("id:ui-font-custom-toggle");
  await app.waitFor("id:ui-font-zh-more");
  await app.press("id:settings-nav-reading");
  await app.wait(120);
  const preview = app.layout("id:settings-typography-preview");
  expect(preview!.y).toBeLessThan(590);
  await app.setViewport(1380,860);
  await app.waitFor("id:sidebar-expanded");
});

test("设置 · 编辑侧栏时保持原位，完成和 Esc 都能返回设置", async () => {
  using app = await open("./SettingsRedesign.tsx", { platform: "macos", locale: "zh-CN", width: 1320, height: 840 });
  await app.keyboard.press("mod+,");
  const search = "id:settings-search-input";
  await app.waitFor(search);
  await app.type(search, "侧栏");
  await app.submit(search);
  const edit = "id:settings-edit-sidebar-btn";
  const done = "id:sidebar-edit-done-btn";
  await app.waitFor(edit);
  for (const width of [980, 1320]) {
    await app.setViewport(width, 756);
    await app.wait(80);
    for (const cancel of [false, true]) {
      await app.press(edit);
      await app.waitFor(done);
      expect(app.shows("id:navigation-drawer")).toBe(width === 980);
      if (cancel) await app.keyboard.press("escape");
      else await app.press(done);
      await app.wait(50);
      expect(app.shows("id:navigation-drawer")).toBe(false);
      expect(app.shows(done)).toBe(false);
      expect(app.shows(edit)).toBe(true);
    }
  }
});

test("Windows 启动与进入设置都不检查 CLI 更新，用户操作只在原位反馈", async () => {
  using app = await open("./SettingsRedesign.tsx", {
    locale: "zh-CN", platform: "windows", width: 1380, height: 860, clock: {},
    storage: { "sip.agentCliUpdates.prefs.v1": JSON.stringify({ enabled: true }) },
  });
  await app.wait(5000);
  await app.keyboard.press("mod+,");
  await app.waitFor("id:agent-manual-check");
  await app.waitFor("text:Claude Code");
  await app.wait(3000);
  expect(app.storage()["fixture.scan"]).toBe("background");
  expect(app.storage()["fixture.checked"]).toBe(undefined);
  expect(app.shows("text:自动检查更新")).toBe(false);
  await app.press("id:agent-manual-check");
  await app.waitFor("id:agent-update-claude");
  expect(app.storage()["fixture.checked"]).toBe("1");
  expect(app.storage()["fixture.executed"]).toBe(undefined);
  expect(app.shows("id:cli-update-toast")).toBe(false);
  await app.press("id:agent-update-claude");
  await app.waitFor("text:已更新");
  expect(app.storage()["fixture.executed"]).toBe("claude");
  expect(app.shows("id:cli-update-toast")).toBe(false);
  await app.press("id:agent-manual-check");
  await app.waitFor("text:未发现可用更新");
  expect(app.storage()["fixture.checked"]).toBe("2");
});

for (const platform of ["macos", "windows"] as const) {
  test(platform + " 图标图鉴 · 锁定项只展示进度，刷新后可切换，重新进入保留选择", async () => {
    using app = await open("./SettingsRedesign.tsx", { platform, locale:"zh-CN", width:1180, height:800 });
    await app.keyboard.press("mod+,");
    await app.waitFor("id:settings-search-input");
    await app.type("id:settings-search-input", "图标");
    await app.submit("id:settings-search-input");
    await app.waitFor("id:app-icon-orange");
    await app.waitFor("text:2 / 3");
    await app.press("id:app-icon-apricot");
    await app.waitFor("text:串门找猫 · 从 3 个不同来源各收藏一篇文章。");
    await app.waitFor("id:quest-visits");
    await app.press("id:app-icon-porcelain");
    await app.waitFor("id:quest-palette");
    await app.press("id:app-icon-blocks");
    await app.waitFor("id:quest-puzzle");
    await app.waitFor("text:今天的拼块已到手，隔几天再来也行。");
    await app.press("id:app-icon-straw");
    await app.waitFor("id:quest-drinks");
    await app.waitFor("text:2:09");
    await app.waitFor("text:三拼特调 · 选 3 集不同的播客或视频，每集听看满 5 分钟。");
    await app.press("id:app-icon-classic");
    await app.waitFor("label:经典 S · 使用中");
    await shot(app, "icon-shelf-" + platform);
    await app.press("id:icons-refresh");
    await app.waitFor("text:新解锁了 杏黄猫");
    await app.waitFor("text:新图标解锁 · 杏黄猫");
    await shot(app, "icon-reward-" + platform);
    await app.press("id:icon-reward-use");
    await app.waitFor("label:杏黄猫 · 使用中");
    expect(app.shows("id:icon-reward")).toBe(false);
    await app.press("id:icons-refresh");
    await app.waitFor("text:新图标解锁 · 骨瓷猫");
    await app.press("id:icon-reward-later");
    await app.waitFor("text:新图标解锁 · 鲜橙吸管");
    expect(app.shows("label:杏黄猫 · 使用中")).toBe(true);
    await app.press("id:icon-reward-use");
    await app.waitFor("text:没能换上，再试一次吧。");
    await app.press("id:icon-reward-use");
    await app.waitFor("label:鲜橙吸管 · 使用中");
    expect(app.shows("id:icon-reward")).toBe(false);
    await app.press("id:settings-nav-reading");
    await app.press("id:settings-nav-appearance");
    await app.waitFor("label:鲜橙吸管 · 使用中");
    expect(app.shows("id:icon-reward")).toBe(false);
    await app.press("id:app-icon-orange");
    await app.waitFor("label:鲜橘猫 · 使用中");
  });
}

test("图标图鉴 · 回到前台补查，切到后台保留提示，稍后不改图标", async () => {
  using app = await open("./SettingsRedesign.tsx", { platform:"macos", locale:"zh-CN", width:1180, height:800, storage: { "fixture.iconLifecycle": "1" } });
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-search-input");
  await app.type("id:settings-search-input", "图标");
  await app.submit("id:settings-search-input");
  await app.waitFor("label:杏黄猫 · 2 / 3");
  await app.setLifecycle("background");
  expect(app.shows("id:icon-reward")).toBe(false);
  await app.setLifecycle("active");
  await app.waitFor("text:新图标解锁 · 杏黄猫");
  await app.setLifecycle("background");
  expect(app.shows("id:icon-reward")).toBe(false);
  await app.setLifecycle("active");
  await app.waitFor("text:新图标解锁 · 杏黄猫");
  await app.press("id:icon-reward-later");
  expect(app.shows("label:鲜橘猫 · 使用中")).toBe(true);
  // 第三次检查又有两项奖励。上一项保留为可选，不重复展示。
  await app.waitFor("text:新图标解锁 · 骨瓷猫");
  await app.waitFor("label:杏黄猫 · 选用");
  expect(app.shows("text:新图标解锁 · 杏黄猫")).toBe(false);
});
