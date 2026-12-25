/**
 * [INPUT]: 所有中文订阅和命令面板用例指定 zh-CN。SubscriptionManagement.tsx 提供离线全模态订阅宿主。
 * [OUTPUT]: 控制搜索定时器，区分立即提交与停顿后的重试。验证离线推荐手动重试。验证订阅包自适应换列。验证列表查找与退出。验证全局搜索同词去重和频道、内容搜索的失败提示。验证搜索换词、失败重试和批量写入部分失败后的撤销范围。验证目录与已订阅源分离、探索发现书店式浏览/预览/Readwise榜单/返回、Cmd+K 回车直接搜索、X 书签显隐开关、设置页全类型订阅筛选/退订/恢复，以及侧栏直达订阅整理台（平台/状态筛选、反选、批量静默/标已读/确认退订与一键撤销）。
 * [POS]: 订阅管理工作流自动化 UI 回归。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";

test("目录与侧栏订阅分离，探索发现和设置页支持统一管理与恢复", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("text:乔木精选");

  // 1. 侧栏展开「乔木精选」默认只含核心订阅，目录中的「36氪」不在侧栏出现
  await app.press("text:乔木精选");
  await app.waitFor("text:微信公众号");
  expect(app.shows("text:36氪")).toBe(false);
  await app.press("text:探索发现");
  await app.waitFor("text:乔木精选 · 栏目");
  // 验证 Readwise X 高被引榜卡片展示与预览
  await app.waitFor("text:X 高被引创作者（Readwise 热藏榜）");
  await app.waitFor("text:Sahil Bloom");

  // 验证点击「乔木精选推荐栏目」卡片保留在探索发现内部并可返回「精选推荐」
  await app.press("id:discover-qiaomu-col-微信公众号");
  await app.waitFor("id:discover-back-overview-btn");
  await app.waitFor("id:discover-qiaomu-sub-wechat-36kr");
  // 点击精选源卡片打开 PreviewDrawer，不直接跳走
  await app.press("text:36氪");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("id:preview-back-btn");
  await app.press("id:preview-back-btn");
  await app.waitFor("id:discover-qiaomu-sub-wechat-36kr");
  await app.press("id:discover-qiaomu-sub-wechat-36kr");
  await app.waitFor("text:已订阅「36氪」");
  await app.press("id:discover-back-overview-btn");
  await app.waitFor("text:乔木精选 · 栏目");

  // 2. 验证 Cmd+K 形态 2：输入关键词进入宽屏发现式搜索画布，回车原地搜不误跳，点击卡片打开文章
  await app.press("id:sidebar-cmd-btn");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", "信息源");
  await app.waitFor("id:cmd-hit-article-art-1");
  await app.keyboard.press("enter");
  expect(app.shows("id:command-input")).toBe(true);
  await app.press("id:cmd-hit-article-art-1");
  await app.waitFor("text:AI 信息源怎么只留高信噪比");

  // 3. 验证设置页「在收藏中显示 X 书签标签页」开关能立即控制收藏内 Tab 显隐
  await app.press("id:sidebar-saved-btn");
  await app.waitFor("id:saved-tab-x-bookmarks");
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-appearance");
  await app.press("id:settings-tab-layout");
  await app.waitFor("id:toggle-show-x-bookmarks");
  await app.press("id:toggle-show-x-bookmarks");
  await app.wait(150);
  await app.press("id:sidebar-saved-btn");
  await app.wait(150);
  expect(app.shows("id:saved-tab-x-bookmarks")).toBe(false);
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-appearance");
  await app.press("id:settings-tab-layout");
  await app.waitFor("id:toggle-show-x-bookmarks");
  await app.press("id:toggle-show-x-bookmarks");
  await app.wait(150);
  await app.press("id:sidebar-saved-btn");
  await app.waitFor("id:saved-tab-x-bookmarks");

  // 4. 打开设置 → 订阅与分组，验证全类型筛选与退订/恢复闭环
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-feeds");
  await app.waitFor("id:sub-filter-qiaomu");
  await app.press("id:sub-filter-qiaomu");
  await app.waitFor("text:36氪");

  // 确认「取消订阅 → 保留目录未订阅」与「恢复订阅」完整工作
  await app.press("id:sub-check-qiaomu:wechat-36kr");
  await app.waitFor("id:sub-batch-unsubscribe");
  await app.press("id:sub-batch-unsubscribe");
  await app.waitFor("text:已取消订阅 1 个精选源");

  await app.press("id:sub-filter-unsubscribed");
  await app.waitFor("id:sub-restore-wechat-36kr");
  await app.press("id:sub-restore-wechat-36kr");
  await app.waitFor("text:已订阅「36氪」");

  // 验证个人 RSS 与音视频节目也在统一清单内
  await app.press("id:sub-filter-rss");
  await app.waitFor("text:Simon Willison");
  await app.press("id:sub-filter-show");
  await app.waitFor("text:Next Token");
  await app.press("id:sub-filter-all");
  await app.waitFor("text:Simon Willison");
  await app.waitFor("text:Next Token");

  // 5. 验证 形态 2 宽屏 Cmd+K：浮层内 PreviewDrawer 预览与返回不丢结果、原地订阅不关窗、> 纯命令模式、智能链接直达
  await app.press("id:sidebar-cmd-btn");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", "karpathy");
  await app.waitFor("text:Andrej Karpathy");
  await app.waitFor("id:cmd-discover-preview-soc-x-karpathy");
  await app.press("id:cmd-discover-preview-soc-x-karpathy");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("text:返回搜索结果");
  await app.press("id:preview-back-btn");
  await app.waitFor("id:command-input");
  await app.waitFor("text:Andrej Karpathy");

  await app.waitFor("id:cmd-discover-sub-soc-x-karpathy");
  await app.press("id:cmd-discover-sub-soc-x-karpathy");
  await app.waitFor("text:已订阅");
  expect(app.shows("id:command-input")).toBe(true);

  await app.press("id:command-clear-btn");
  await app.type("id:command-input", ">主题");
  await app.waitFor("text:命令面板");
  await app.waitFor("id:act-theme-frost-amber");
  expect(app.shows("id:cmd-search-discover")).toBe(false);

  await app.press("id:command-clear-btn");
  await app.type("id:command-input", "https://x.com/karpathy/status/123");
  await app.waitFor("id:cmd-link-single");
  await app.waitFor("id:cmd-link-preview");
  await app.waitFor("id:cmd-link-subscribe");
  await app.keyboard.press("escape");
});

test("侧栏一键打开订阅整理台：平台与状态筛选、反选、批量静默、标已读、确认退订与一键撤销", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-more-btn");

  // 1. 通过侧栏「···」菜单打开订阅整理台并切到动态筛选
  await app.press("id:sidebar-more-btn");
  await app.wait(120);
  await app.chooseMenuItem("管理订阅与分组…");
  await app.waitFor("id:feed-groups-dialog");
  await app.waitFor("id:subscription-search");
  await app.waitFor("text:Dickie Bush");
  await app.waitFor("text:AndyXu");
  await app.waitFor("text:FridaS");

  // 2. 切到动态维度，验证平台筛选（X）与状态筛选（异常/沉寂）
  await app.press("text:动态 (3)");
  await app.waitFor("id:sub-platform-x");
  await app.press("id:sub-platform-x");
  await app.waitFor("id:feed-groups-dialog >> text:Dickie Bush");
  expect(app.shows("id:feed-groups-dialog >> text:FridaS")).toBe(false);

  await app.press("id:sub-platform-all");
  await app.waitFor("id:sub-health-unhealthy");
  await app.press("id:sub-health-unhealthy");
  await app.waitFor("id:feed-groups-dialog >> text:FridaS");
  expect(app.shows("id:feed-groups-dialog >> text:Dickie Bush")).toBe(false);

  await app.press("id:sub-health-all");
  await app.waitFor("text:Dickie Bush");

  // 3. 勾选一项后点「反选」，应选中其余动态源并出现批量操作坞
  await app.press("id:sub-check-social:soc-x-quiet");
  await app.waitFor("id:sub-invert-select");
  await app.press("id:sub-invert-select");
  await app.waitFor("id:sub-batch-mute");

  // 4. 批量静默与批量标为已读（就近反馈 + 未读数真实清零）
  expect(app.shows("id:sub-health-noisy")).toBe(true);
  await app.press("id:sub-batch-mute");
  await app.waitFor("text:已静默");
  await app.press("id:sub-batch-mark-read");
  await app.waitFor("id:sub-inline-feedback");
  expect(app.shows("id:sub-health-noisy")).toBe(false);

  // 5. 批量取消订阅需在坞内二次确认，确认后支持一键撤销恢复
  await app.press("id:sub-batch-unsubscribe");
  await app.waitFor("id:sub-batch-confirm-unsubscribe");
  await app.press("id:sub-batch-confirm-unsubscribe");
  await app.waitFor("id:sub-undo-banner");
  expect(app.shows("text:Dickie Bush")).toBe(false);

  await app.press("id:sub-undo-btn");
  await app.waitFor("text:Dickie Bush");
  await app.waitFor("text:FridaS");
  expect(app.shows("id:sub-undo-banner")).toBe(false);

  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:feed-groups-dialog")).toBe(false);
});

test("Cmd+K 搜人名优先展示账号、范围胶囊切换、二级平台筛选与 6→10→20→搜索更多 渐进展开", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-cmd-btn");

  await app.press("id:sidebar-cmd-btn");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", "雷军");

  // 1. 顶部范围胶囊与「社交博主与账号」在全部视图默认先展示 6 个，可原地展开到 10 个
  await app.waitFor("id:cmd-scope-all");
  await app.waitFor("id:cmd-scope-social");
  await app.waitFor("text:社交博主与账号（24）");
  await app.waitFor("text:雷军");
  await app.waitFor("text:认证");
  await app.waitFor("id:cmd-section-expand-social");
  expect(app.shows("text:雷军科技观察 6")).toBe(false);

  await app.press("id:cmd-section-expand-social");
  await app.waitFor("text:雷军科技观察 6");
  await app.waitFor("id:cmd-section-more-scope-social");

  // 2. 切入「博主账号」单分类视图：默认展示 10 个，点击展开到 20 个，并验证「搜索更多结果」深搜追加
  await app.press("id:cmd-scope-social");
  await app.waitFor("id:cmd-social-pf-all");
  await app.waitFor("id:cmd-social-pf-weibo");
  await app.waitFor("id:cmd-social-pf-x");
  await app.waitFor("id:cmd-scope-expand-more");
  expect(app.shows("text:雷军语录精选 1")).toBe(false);

  await app.press("id:cmd-scope-expand-more");
  await app.waitFor("text:雷军语录精选 1");
  await app.waitFor("id:cmd-scope-search-more");

  await app.press("id:cmd-scope-search-more");
  await app.waitFor("id:cmd-social-pf-jike");
  await app.press("id:cmd-social-pf-jike");
  await app.waitFor("text:雷军深度动态追踪");

  await app.keyboard.press("escape");
});

test("Cmd+K 宽屏搜索支持 ↑/↓/Enter 全键盘直达，且打开深层金句自动置顶高亮定位", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-cmd-btn");

  await app.press("id:sidebar-cmd-btn");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", "稀缺货币");
  await app.waitFor("id:cmd-hit-article-art-1");
  await app.waitFor("id:cmd-hit-highlight-hl-deep-50");

  // Press Down twice (0 -> art-1, 1 -> hl-deep-50) and Enter to open without mouse!
  await app.keyboard.press("down");
  await app.keyboard.press("down");
  await app.keyboard.press("enter");

  // Highlight #50 (normally hidden past PAGE_SIZE=40) MUST open in HighlightsView pinned at the top with focus badge!
  await app.waitFor("id:highlights-view");
  await app.waitFor("id:highlight-focused-badge-hl-deep-50");
  expect(app.shows("text:注意力是你唯一真正拥有的稀缺货币。")).toBe(true);
});

test("改变搜索范围撤销旧退订确认，旧选项不会随清空搜索重新勾上", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1080, 680);
  await app.waitFor("id:sidebar-more-btn");
  await app.press("id:sidebar-more-btn");
  await app.chooseMenuItem("管理订阅与分组…");
  await app.waitFor("id:sub-filter-social");
  await app.press("id:sub-filter-social");
  await app.press("id:sub-select-all");
  await app.press("id:sub-batch-unsubscribe");
  await app.waitFor("id:sub-batch-confirm-unsubscribe");
  await app.type("id:subscription-search", "Andy");
  expect(app.shows("id:sub-batch-confirm-unsubscribe")).toBe(false);
  await app.clear("id:subscription-search");
  expect(app.shows("id:sub-batch-unsubscribe")).toBe(false);
  await app.type("id:subscription-search", "absent");
  await app.press("id:sub-reset-filters");
  await app.waitFor("id:sub-check-social:soc-jike-err");
  expect(app.value("id:subscription-search")).toBe("");
});

test("批量移组部分失败仅保留失败项，重试时不重复已完成的操作", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-more-btn");
  await app.press("id:sidebar-more-btn");
  await app.chooseMenuItem("管理订阅与分组…");
  await app.waitFor("id:sub-select-all");
  await app.press("id:sub-select-all");
  await app.press("id:sub-batch-move");
  await app.chooseMenuItem("+ 新建分组并移入…");
  await app.type("id:sub-batch-new-folder-input", "模拟移组失败");
  await app.press("id:sub-batch-new-folder-confirm");
  await app.waitFor("id:sub-inline-error");
  expect(app.shows("text:已选 4 项")).toBe(true);
  expect(app.shows("id:sub-inline-feedback")).toBe(false);
  await app.press("id:sub-batch-move");
  await app.chooseMenuItem("移至「AI 前沿」");
  await app.waitFor("id:sub-inline-feedback");
  expect(app.shows("id:sub-batch-move")).toBe(false);
});

// -- 先提交，再让 220 毫秒的自动搜索定时器运行。后台调度不应把回车变成第二次请求。 --
async function submitBeforeDebounce(app: Awaited<ReturnType<typeof open>>, input: string, text: string) {
  const clock = app.clock!;
  clock.pause();
  try {
    await app.type(input, text);
    await app.submit(input);
  } finally {
    clock.resume();
  }
}

test("发现换词立即移除旧卡片，晚到响应不回填，搜索失败能原词重试", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN", clock: {} });
  await app.setViewport(1080, 680);
  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  const field = "id:discover-search-input";
  await app.waitFor(field);
  await app.type(field, "blog:latent");
  await app.submit(field);
  await app.waitFor("text:Latent Space Notes");
  await app.type(field, "new");
  expect(app.shows("text:Latent Space Notes")).toBe(false);
  await app.press("id:discover-search-clear");
  await app.type(field, "slow");
  await app.submit(field);
  await app.clear(field);
  await submitBeforeDebounce(app, field, "timeout");
  await app.waitFor("id:discover-search-retry");
  await app.wait(450);
  expect(app.shows("text:Latent Space Notes")).toBe(false);
  await app.press("id:discover-search-retry");
  await app.waitFor("text:Latent Space Notes");
  expect(app.shows("id:discover-search-retry")).toBe(false);
  await app.press("id:discover-search-clear");
  await app.press("id:discover-tab-blogs");
  await app.type("id:discover-blogs-filter-input", "latent");
  await app.waitFor("text:Latent Space Notes");
  await app.type("id:discover-blogs-filter-input", "new");
  expect(app.shows("text:Latent Space Notes")).toBe(false);
});

test("混合退订只恢复成功项，失败订阅保持勾选，音视频提前说明无法撤销", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-more-btn");
  await app.press("id:sidebar-more-btn");
  await app.chooseMenuItem("管理订阅与分组…");
  const rss = "id:sub-check-rss:rss-simon";
  const featured = "id:sub-check-qiaomu:importai";
  await app.waitFor(rss);
  await app.press(rss);
  await app.press(featured);
  await app.press("id:sub-batch-unsubscribe");
  await app.press("id:sub-batch-confirm-unsubscribe");
  await app.waitFor("text:1 项完成，1 项失败");
  expect(app.shows(featured)).toBe(false);
  expect(app.shows(rss)).toBe(true);
  expect(app.shows("text:已选 1 项")).toBe(true);
  await app.press("id:sub-undo-btn");
  await app.waitFor(featured);
  expect(app.shows("id:sub-undo-btn")).toBe(false);
  await app.press("id:sub-batch-unsubscribe");
  await app.press("id:sub-batch-confirm-unsubscribe");
  await app.waitFor("id:sub-undo-btn");
  expect(app.shows(rss)).toBe(false);
  await app.press("id:sub-undo-btn");
  await app.waitFor(rss);
  await app.press("id:sub-check-show:show-1");
  await app.press("id:sub-batch-unsubscribe");
  await app.waitFor("text:音视频退订会移除未转写的单集，无法撤销。");
  await app.press("id:sub-batch-cancel-unsubscribe");
  expect(app.shows("id:sub-check-show:show-1")).toBe(true);
});

test("文章列表可直接查找、清空并退出，关闭后不保留空白查询", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.waitFor("id:article-stream-list");
  await app.keyboard.press("mod+f");
  const field = "id:stream-search-input";
  await app.waitFor(field);
  await app.type(field, "AI");
  await app.submit(field);
  await app.press("id:stream-search-clear");
  expect(app.value(field)).toBe("");
  await app.type(field, "  ");
  await app.keyboard.press("escape");
  expect(app.shows(field)).toBe(false);
  await app.press("id:stream-search-toggle");
  await app.waitFor(field);
  expect(app.value(field)).toBe("");
});

test("全局搜索在新词等待期丢弃旧响应，回车不重复提交", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1180, 820);
  await app.waitFor("id:sidebar-cmd-btn");
  await app.press("id:sidebar-cmd-btn");
  const input = "id:command-input";
  await app.waitFor(input);
  await app.type(input, "slow");
  await app.submit(input);
  await app.wait(290);
  await app.type(input, "x");
  await app.wait(140);
  expect(app.value(input)).toBe("slowx");
  expect(app.shows("text:Latent Space Notes")).toBe(false);
  await app.press("id:command-clear-btn");
  await app.type(input, "slow");
  await app.submit(input);
  await app.submit(input);
  await app.waitFor("text:Latent Space Notes");
  expect(app.shows("text:重复请求")).toBe(false);
});

test("发现频道自动搜索断网后，按回车重试相同的查询", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN", clock: {} });
  await app.setViewport(1080, 680);
  await app.waitFor("id:sidebar-discover-btn");
  await app.press("id:sidebar-discover-btn");
  const input = "id:discover-search-input";
  await app.waitFor(input);
  await app.type(input, "yt:offline");
  await app.wait(300);
  await app.waitFor("id:discover-search-retry");
  expect(app.value(input)).toBe("offline");
  await app.submit(input);
  await app.waitFor("id:discover-media-empty");
  expect(app.shows("id:discover-search-retry")).toBe(false);
});

test("发现频道和内容搜索区分网络失败与零条结果，保留查询供重试", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN", clock: {} });
  await app.setViewport(1080, 680);
  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  const input = "id:discover-search-input";
  await app.waitFor(input);
  await submitBeforeDebounce(app, input, "yt:offline");
  await app.wait(300);
  await app.waitFor("id:discover-search-retry");
  expect(app.value(input)).toBe("offline");
  expect(app.shows("id:discover-media-empty")).toBe(false);
  await app.press("id:discover-search-retry");
  await app.waitFor("id:discover-media-empty");
  expect(app.shows("id:discover-search-retry")).toBe(false);
  await app.clear(input);
  await app.type(input, "content-error");
  await app.submit(input);
  await app.press("id:discover-mode-content");
  await app.waitFor("id:discover-search-retry");
  expect(app.shows("id:discover-content-empty")).toBe(false);
});

test("发现页断网只请求一次推荐，重试后跨栏目保留结果", async () => {
  using app = await open("./SubscriptionManagement.tsx", {
    platform: "macos", locale: "zh-CN", clock: {}, storage: { "test.tedUnavailable": "1" },
  });
  await app.waitFor("id:sidebar-discover-btn");
  await app.press("id:sidebar-discover-btn");
  await app.waitFor("id:discover-tab-blogs");
  await app.wait(650);
  expect(app.shows("id:discover-ted-card-river-2")).toBe(false);
  await app.waitFor("id:discover-ted-retry");
  await app.press("id:discover-ted-retry");
  await app.waitFor("id:discover-ted-card-river-2");
  expect(app.shows("id:discover-ted-retry")).toBe(false);
  await app.press("id:discover-tab-blogs");
  await app.press("id:discover-tab-overview");
  await app.wait(400);
  expect(app.shows("id:discover-ted-card-river-2")).toBe(true);
  expect(app.shows("id:discover-ted-card-river-3")).toBe(false);
});

test("窄窗订阅包单列展示，放宽窗口后回到双列", async () => {
  using app = await open("./SubscriptionManagement.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(980, 640);
  await app.waitFor("id:sidebar-discover-btn");
  await app.press("id:sidebar-discover-btn");
  const first = "id:discover-pack-ai-frontier";
  const next = "id:discover-pack-open-source-radar";
  await app.waitFor(next);
  await app.wait(220);
  expect(app.layout(next)!.y).toBeGreaterThan(app.layout(first)!.y);
  expect(app.layout(next)!.x).toBe(app.layout(first)!.x);
  await app.setViewport(1380, 860);
  await app.wait(220);
  expect(app.layout(next)!.y).toBe(app.layout(first)!.y);
  expect(app.layout(next)!.x).toBeGreaterThan(app.layout(first)!.x);
});

test("命令直达博主目录时不预取精选演讲", async () => {
  using app = await open("./SubscriptionManagement.tsx", {
    platform: "macos", locale: "zh-CN", clock: {}, storage: { "test.tedUnavailable": "1" },
  });
  await app.waitFor("id:sidebar-cmd-btn");
  await app.press("id:sidebar-cmd-btn");
  await app.type("id:command-input", ">发现社交博主");
  await app.waitFor("id:nav-social-discover");
  await app.press("id:nav-social-discover");
  await app.waitFor("id:discover-back-overview-btn");
  await app.wait(350);
  await app.keyboard.press("mod+k");
  await app.waitFor("id:command-input");
  await app.type("id:command-input", "推荐调用数");
  await app.waitFor("text:演讲推荐 0 次");
});
