/**
 * [INPUT]: SidebarOrder.tsx 提供隔离侧栏测试窗口。sidebarOrder.ts 提供纯排序与拖拽命中计算函数。
 * [OUTPUT]: 验证侧栏分组默认折叠、按形态分为文章/播客/视频、四维排序切换、本地多文件夹添加，以及拖拽排序/跨组移入/移出分组纯函数。只核对 OPML 菜单项，不触发文件操作。验证侧栏分组默认折叠、四维排序切换、本地多文件夹添加，以及拖拽排序/跨组移入/移出分组纯函数。
 * [POS]: 侧栏「订阅」层级重构、排序与多本地 Obsidian 文件夹回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import {
  branchBucketKey,
  computeReorderedKeys,
  folderBucketKey,
  resolveSidebarDrop,
  SIDEBAR_MODALITY_GROUPS,
  sidebarModalityOf,
  sortSidebarFolders,
  sortSidebarItems,
  type MeasuredDropTarget,
} from "../src/utils/sidebarOrder";

test("sidebarOrder 纯排序与拖拽命中计算正确处理同组重排、跨模态混排、跨组移入与非法拦截", () => {
  const items = [
    { subKey: "rss:1", title: "Beta", unread: 2, updatedAt: 100 },
    { subKey: "qiaomu:2", title: "Alpha", unread: 9, updatedAt: 50 },
    { subKey: "show:3", title: "Gamma", unread: 5, updatedAt: 300 },
  ];

  expect(sortSidebarItems(items, "manual", ["show:3", "rss:1"]).map((i) => i.subKey)).toEqual([
    "show:3",
    "rss:1",
    "qiaomu:2",
  ]);
  expect(sortSidebarItems(items, "unread").map((i) => i.subKey)).toEqual([
    "qiaomu:2",
    "show:3",
    "rss:1",
  ]);
  expect(sortSidebarItems(items, "name").map((i) => i.subKey)).toEqual([
    "qiaomu:2",
    "rss:1",
    "show:3",
  ]);
  expect(sortSidebarItems(items, "recent").map((i) => i.subKey)).toEqual([
    "show:3",
    "rss:1",
    "qiaomu:2",
  ]);

  const stats = new Map([
    ["A", { unread: 1, latestTs: 50 }],
    ["B", { unread: 10, latestTs: 200 }],
  ]);
  expect(sortSidebarFolders(["A", "B"], stats, "unread")).toEqual(["B", "A"]);
  expect(sortSidebarFolders(["A", "B"], stats, "manual")).toEqual(["A", "B"]);

  expect(computeReorderedKeys(["a", "b", "c"], "c", "a", "before")).toEqual(["c", "a", "b"]);
  expect(computeReorderedKeys(["a", "b", "c"], "a", "b", "after")).toEqual(["b", "a", "c"]);

  const targets: MeasuredDropTarget[] = [
    { id: "f1", targetKind: "folder", folderName: "AI", bucket: folderBucketKey("AI"), top: 100, bottom: 128 },
    { id: "s1", targetKind: "sub", folderName: "AI", bucket: folderBucketKey("AI"), subKey: "rss:1", subKind: "rss", top: 130, bottom: 156 },
    { id: "f2", targetKind: "folder", folderName: "设计", bucket: folderBucketKey("设计"), top: 160, bottom: 188 },
    { id: "br-rss", targetKind: "branch", subKind: "rss", bucket: branchBucketKey("rss"), top: 220, bottom: 248 },
    { id: "br-show", targetKind: "branch", subKind: "show", bucket: branchBucketKey("show"), top: 260, bottom: 288 },
    { id: "sh1", targetKind: "sub", folderName: "", bucket: branchBucketKey("show"), subKey: "show:9", subKind: "show", top: 290, bottom: 316 },
  ];

  // Folder reorder
  expect(
    resolveSidebarDrop({ dragKind: "folder", folderName: "设计", label: "设计" }, 108, targets)
  ).toEqual({ action: "reorder-folder", targetFolder: "AI", position: "before" });

  // Drag podcast show into AI folder header (cross-modal!)
  expect(
    resolveSidebarDrop(
      {
        dragKind: "sub",
        subKey: "show:9",
        subKind: "show",
        id: "9",
        title: "播客",
        sourceBucket: branchBucketKey("show"),
        currentGroup: "",
        label: "播客",
      },
      114,
      targets
    )
  ).toEqual({ action: "move-into-folder", folderName: "AI" });

  // Drag podcast show directly after rss:1 inside AI folder
  expect(
    resolveSidebarDrop(
      {
        dragKind: "sub",
        subKey: "show:9",
        subKind: "show",
        id: "9",
        title: "播客",
        sourceBucket: branchBucketKey("show"),
        currentGroup: "",
        label: "播客",
      },
      150,
      targets
    )
  ).toEqual({
    action: "insert-sub",
    bucket: folderBucketKey("AI"),
    folderName: "AI",
    targetSubKey: "rss:1",
    position: "after",
  });

  // Reject dropping an RSS feed into the Podcast branch
  expect(
    resolveSidebarDrop(
      {
        dragKind: "sub",
        subKey: "rss:1",
        subKind: "rss",
        id: "1",
        title: "RSS",
        sourceBucket: folderBucketKey("AI"),
        currentGroup: "AI",
        label: "RSS",
      },
      295,
      targets
    )
  ).toBeNull();

  // Allow ungrouping an RSS feed by dropping onto "我的 RSS" branch header
  expect(
    resolveSidebarDrop(
      {
        dragKind: "sub",
        subKey: "rss:1",
        subKind: "rss",
        id: "1",
        title: "RSS",
        sourceBucket: folderBucketKey("AI"),
        currentGroup: "AI",
        label: "RSS",
      },
      235,
      targets
    )
  ).toEqual({ action: "ungroup-sub", bucket: branchBucketKey("rss") });
});

test("侧栏统一分组与平铺视图、四维排序切换生效且支持通过更多菜单添加多个本地目录", async () => {
  using app = await open("./SidebarOrder.tsx", { platform: "macos" });
  await app.setViewport(1180, 820);

  await app.waitFor("id:sidebar-all-subs");
  await app.waitFor("id:sidebar-pinned-feed-u");
  await app.waitFor("id:sidebar-folder-0");
  await app.waitFor("id:sidebar-folder-1");
  await app.waitFor("id:sidebar-more-btn");
  expect(app.shows("text:来源")).toBe(false);
  expect(app.shows("text:初始化失败")).toBe(false);

  // 1. 自定义分组默认折叠，避免侧栏杂乱占地方
  expect(app.shows("text:阮一峰的网络日志")).toBe(false);
  expect(app.shows("text:张鑫旭博客")).toBe(false);

  // 2. 点击折叠箭头展开第一个分组，验证默认手动顺序
  await app.press("id:sidebar-folder-toggle-0");
  await app.waitFor("text:阮一峰的网络日志");
  await app.waitFor("text:BestBlogs 精选");
  expect(app.texts().indexOf("阮一峰的网络日志") < app.texts().indexOf("BestBlogs 精选")).toBe(true);

  // 3. 通过侧栏「···」菜单子菜单切换为「未读数优先」，验证组内和分组顺位均重排
  await app.press("id:sidebar-more-btn");
  await app.wait(120);
  expect(app.menu()?.map((item) => item.label)).toContain("导出 OPML…");
  await app.chooseMenuItem("排序方式 > 未读数优先");
  await app.waitFor("text:未读");
  expect(app.texts().indexOf("BestBlogs 精选") < app.texts().indexOf("阮一峰的网络日志")).toBe(true);

  // 切回手动排序
  await app.press("id:sidebar-more-btn");
  await app.wait(120);
  await app.chooseMenuItem("排序方式 > 手动排序（支持拖拽）");
  await app.wait(150);
  expect(app.texts().indexOf("阮一峰的网络日志") < app.texts().indexOf("BestBlogs 精选")).toBe(true);

  // 4. 通过「+」菜单连续添加两个本地 Obsidian 目录，并汇总到「剪藏与导入 › 文章」筛选条
  await app.press("id:sidebar-add-btn");
  await app.wait(120);
  await app.chooseMenuItem("添加本地 / Obsidian 文件夹…");
  await app.waitFor("id:folder-suggestion-0");
  await app.press("id:folder-suggestion-0");
  await app.waitFor("id:folder-confirm");
  await app.press("id:folder-confirm");
  await app.waitFor("id:clips-hub-tabs");
  await app.waitFor("id:clips-tab-articles");

  await app.press("id:sidebar-add-btn");
  await app.wait(120);
  await app.chooseMenuItem("添加本地 / Obsidian 文件夹…");
  await app.waitFor("id:folder-suggestion-0");
  await app.press("id:folder-suggestion-0");
  await app.waitFor("id:folder-confirm");
  await app.press("id:folder-confirm");
  await app.waitFor("id:clips-folder-filters");
  await app.waitFor("text:ReadingNotes");
  expect(app.shows("text:Clip")).toBe(true);

  // 5. 通过「+」菜单轻量新建分组弹窗创建新分组
  await app.press("id:sidebar-add-btn");
  await app.wait(120);
  expect(app.menu()?.map((item) => item.label)).toContain("导入 OPML / 订阅列表…");
  await app.chooseMenuItem("新建分组…");
  await app.waitFor("id:subscription-action-input");
  await app.type("id:subscription-action-input", "深度研究");
  await app.press("id:subscription-action-confirm");
  await app.waitFor("text:深度研究");
});

test("书房聚合为三项，支持收藏/知识本内部分页切换，设置关闭全部子项时自动隐藏", async () => {
  using app = await open("./SidebarOrder.tsx", { platform: "macos" });
  await app.setViewport(1380, 960);

  await app.waitFor("id:sidebar-saved-btn");
  await app.waitFor("id:sidebar-knowledge-btn");

  // 1. 「收藏」内部可在 站内收藏 与 X 书签 间切换
  await app.press("id:sidebar-saved-btn");
  await app.waitFor("id:saved-tab-bookmarks");
  await app.waitFor("id:saved-tab-x-bookmarks");
  await app.press("id:saved-tab-x-bookmarks");
  await app.wait(120);
  await app.press("id:saved-tab-bookmarks");
  await app.wait(120);

  // 2. 「知识本」内部可在 金句 / 生词本 / 学习统计 间切换
  await app.press("id:sidebar-knowledge-btn");
  await app.waitFor("id:knowledge-hub");
  await app.waitFor("id:knowledge-tab-highlights");
  await app.waitFor("id:knowledge-tab-vocab");
  await app.waitFor("id:knowledge-tab-stats");
  await app.press("id:knowledge-tab-vocab");
  await app.waitFor("id:vocab-view");
  await app.waitFor("id:vocab-lookup-toggle");
  await app.press("id:knowledge-tab-stats");
  await app.waitFor("id:stats-view");
  await app.press("id:knowledge-tab-highlights");
  await app.waitFor("id:highlights-view");
  await app.waitFor("id:highlights-export-btn");

  // 3. 在设置关闭全部三个「知识本」子标签页后，侧栏隐藏「知识本」；重新开启任一项恢复显示
  await app.keyboard.press("mod+,");
  await app.press("id:settings-nav-appearance");
  await app.press("id:settings-tab-layout");
  await app.waitFor("id:toggle-show-highlights");
  await app.press("id:toggle-show-highlights");
  await app.wait(80);
  await app.press("id:toggle-show-vocab");
  await app.wait(80);
  await app.press("id:toggle-show-stats");
  await app.waitUntil(() => !app.shows("id:sidebar-knowledge-btn"), { timeout: 3000 });
  expect(app.shows("id:sidebar-knowledge-btn")).toBe(false);

  await app.press("id:toggle-show-highlights");
  await app.waitFor("id:sidebar-knowledge-btn");
});

test("频道与分组右键菜单保持极简层级，二级子菜单包含分组与更多操作", async () => {
  using app = await open("./SidebarOrder.tsx", { platform: "macos" });
  await app.setViewport(1180, 820);

  await app.waitFor("id:sidebar-pinned-feed-u");
  await app.waitFor("id:sidebar-folder-0");

  // 1. 右键单个订阅频道：顶层严格收敛为 7 项
  await app.rightClick("id:sidebar-pinned-feed-u");
  await app.wait(120);
  const chMenu = app.menu();
  expect(chMenu).not.toBeNull();
  const chLabels = (chMenu ?? []).map((e) => e.label);
  const chTopLevel = [...new Set(chLabels.map((l) => l.split(" > ")[0]))];
  expect(chTopLevel).toEqual([
    "立即刷新",
    "全部标为已读",
    "取消置顶",
    "移至分组",
    "更多",
    "从侧栏隐藏",
    "取消订阅",
  ]);
  expect(chTopLevel).not.toContain("上移");
  expect(chTopLevel).not.toContain("下移");
  expect(chTopLevel).not.toContain("批量管理订阅…");
  expect(chTopLevel).not.toContain("移至「AI 与技术」");

  expect(chLabels).toContain("移至分组 > AI 与技术");
  expect(chLabels).toContain("移至分组 > 新建分组并移入…");
  expect(chLabels).toContain("更多 > 批量整理订阅…");
  expect(chLabels).toContain("更多 > 重命名…");
  expect(chLabels).toContain("更多 > 在浏览器打开主页");
  expect(chLabels).toContain("更多 > 复制源链接");

  // 2. 通过二级子菜单移至分组后，展开分组可见该频道
  await app.chooseMenuItem("移至分组 > AI 与技术");
  await app.wait(150);
  await app.press("id:sidebar-folder-toggle-0");
  await app.waitFor("text:少数派");

  // 3. 右键分组：包含 2 级分组创建与批量整理直达入口
  await app.rightClick("id:sidebar-folder-0");
  await app.wait(120);
  const folderMenu = app.menu();
  expect(folderMenu).not.toBeNull();
  const folderTopLevel = [...new Set((folderMenu ?? []).map((e) => e.label.split(" > ")[0]))];
  expect(folderTopLevel).toEqual([
    "全部标为已读",
    "折叠分组",
    "新建子分组…",
    "移入父分组",
    "批量整理此分组…",
    "重命名…",
    "从侧栏隐藏",
    "删除分组（保留订阅）",
  ]);
  expect((folderMenu ?? []).map((e) => e.label)).toContain("移入父分组 > 独立博客");
  expect(folderTopLevel).not.toContain("上移分组");
  expect(folderTopLevel).not.toContain("下移分组");
  expect(folderTopLevel).not.toContain("管理分组…");
  await app.closeMenu();
});

test("按形态分组把订阅分成文章、播客、视频与动态", () => {
  const show = (kind: string) => ({ kind: "show" as const, rawShow: { kind } as any });
  expect(SIDEBAR_MODALITY_GROUPS.map((g) => g.label)).toEqual(["文章", "播客", "视频", "动态"]);
  expect(sidebarModalityOf({ kind: "rss" })).toBe("article");
  expect(sidebarModalityOf({ kind: "qiaomu" })).toBe("article");
  expect(sidebarModalityOf(show("xiaoyuzhou"))).toBe("podcast");
  expect(sidebarModalityOf(show("podcast"))).toBe("podcast");
  expect(sidebarModalityOf(show("qiaomu"))).toBe("podcast");
  expect(sidebarModalityOf(show("youtube"))).toBe("video");
  expect(sidebarModalityOf(show("bilibili"))).toBe("video");
  expect(sidebarModalityOf(show("TED"))).toBe("video");
  expect(sidebarModalityOf({ kind: "social" })).toBe("social");
});

test("resolveSidebarDrop 支持 2 级分组拖拽嵌套并严格拦截 3 级嵌套", () => {
  const targets: MeasuredDropTarget[] = [
    { id: "f-ai", targetKind: "folder", folderName: "AI", bucket: folderBucketKey("AI"), top: 100, bottom: 130 },
    { id: "f-design", targetKind: "folder", folderName: "设计", bucket: folderBucketKey("设计"), top: 140, bottom: 170 },
    { id: "f-pod", targetKind: "folder", folderName: "播客", parentFolder: "AI", bucket: folderBucketKey("播客"), top: 180, bottom: 210 },
  ];

  // Drop top-level folder on middle zone [0.32..0.68] of another top-level folder -> nest-folder
  expect(
    resolveSidebarDrop({ dragKind: "folder", folderName: "设计", label: "设计" }, 115, targets)
  ).toEqual({ action: "nest-folder", parentFolder: "AI" });

  // Drop on top zone -> reorder before
  expect(
    resolveSidebarDrop({ dragKind: "folder", folderName: "设计", label: "设计" }, 104, targets)
  ).toEqual({ action: "reorder-folder", targetFolder: "AI", position: "before" });

  // Drop on bottom zone -> reorder after
  expect(
    resolveSidebarDrop({ dragKind: "folder", folderName: "设计", label: "设计" }, 126, targets)
  ).toEqual({ action: "reorder-folder", targetFolder: "AI", position: "after" });

  // Reject nesting a folder that already has children
  expect(
    resolveSidebarDrop(
      { dragKind: "folder", folderName: "AI", hasChildren: true, label: "AI" },
      155,
      targets
    )
  ).toEqual({ action: "reorder-folder", targetFolder: "设计", position: "after" });

  // Reject nesting a top-level folder inside an existing child folder
  expect(
    resolveSidebarDrop({ dragKind: "folder", folderName: "设计", label: "设计" }, 195, targets)
  ).toEqual({ action: "reorder-folder", targetFolder: "播客", position: "after" });

  // Parent folder ignores child targets completely so it can only reorder among top-level folders
  expect(
    resolveSidebarDrop(
      { dragKind: "folder", folderName: "AI", hasChildren: true, label: "AI" },
      195,
      targets
    )
  ).toEqual({ action: "reorder-folder", targetFolder: "设计", position: "after" });
});
