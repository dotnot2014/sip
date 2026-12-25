/**
 * [INPUT]: BookReaderWorkspace 提供页脚排版。ReaderScale 模拟书架与侧栏的多文件拖入。ReaderScale 的书架窗口和空画布。Shelf.tsx 的本地样本、原生书架和 NSH 无界面测试引擎。
 * [OUTPUT]: 核对同步窗口可见高度。核对新书标记和续读卡片数量。验证书源开关与在线书籍预检。分书源验证大书架滚动挂载范围。换视图与换列时保留同一本书。验证固定页码去重、窄栏章名收起和已存阅读位置。隐藏文字时保留翻页和返回。验证查找、切换书源、首行与读书返回。验证无评分书检索、找书换词、空清单和失败重试。验证详情中的个人与全书划线数。覆盖单书暂停、隐藏和恢复。检查浮层拦截与关闭、书目复用、发现返回、导入方向、虚拟滚动和书摘交互，避免访问真实账户。
 * [POS]: nsh test 自动执行的书架回归用例。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect, type LayoutTreeNode } from "nsh/test";
import { DEFAULT_BOOK_APPEARANCE, getLegadoBookBlockReason, SUPPORTED_BOOK_EXTENSIONS } from "../src/store/bookStore";
import { isNewBook, notesWidth, resumeCardCount, shelfLayout } from "../src/components/shelfLayout";
import { bookPositionLabel } from "../src/components/BookReaderWorkspace";
import {
  enableNetBookSourcesWithPasscode,
  isNetBookSourcesEnabled,
  lockLabs,
  setLabEnabled,
  unlockLabs,
} from "../src/utils/labs";
import type { BookDetailPayload, BookItem } from "../src/types";

test("书架文件选择器允许导入转换为 HTML 的文档", () => {
  for (const ext of ["docx", "odt", "rtf"]) expect(SUPPORTED_BOOK_EXTENSIONS.has(ext)).toBe(true);
  expect(SUPPORTED_BOOK_EXTENSIONS.has("json")).toBe(false);
});

test("PDF 只显示一次原书页码，流式书先保留百分比再显示章名", () => {
  const flow = { chapter: "第二章 雨后的第一班列车", fraction: 0.428, total: 350 };
  expect(bookPositionLabel(flow, 380)).toBe("第二章 雨后的第一班列车 · 42.8%");
  expect(bookPositionLabel(flow, 152)).toBe("第二章 雨后… · 42.8%");
  expect(bookPositionLabel(flow, 94)).toBe("42.8%");
  expect(bookPositionLabel({ ...flow, page: 12, chapter: "第 12 页" }, 380)).toBe("12 / 350");
  expect(bookPositionLabel({ ...flow, page: 1, total: 0 }, 380)).toBe("");
});

test("书架按宽度排版，小窗口保留可操作的书格", () => {
  for (let w = 340; w <= 2000; w += 10) {
    const { columns, cover } = shelfLayout(w);
    expect(columns * (cover + 8) <= w - 32).toBe(true);
  }
  expect(shelfLayout(1150, 6).columns).toBe(6);
  expect(shelfLayout(750).columns).toBe(4);
  expect(notesWidth(750, 600)).toBe(410);
  expect(notesWidth(1100, 280)).toBe(320);
});

test("续读卡片数量与新书徽章判定符合预期", () => {
  expect(resumeCardCount(540)).toBe(1);
  expect(resumeCardCount(579)).toBe(1);
  expect(resumeCardCount(580)).toBe(2);
  expect(resumeCardCount(859)).toBe(2);
  expect(resumeCardCount(860)).toBe(3);
  expect(resumeCardCount(1280)).toBe(3);

  const now = 1_760_000_000_000;
  const fresh = {
    isStarter: false,
    status: "unread",
    progressFraction: 0,
    readingSeconds: 0,
    addedAt: now - 3_600_000,
  };
  expect(isNewBook(fresh, now)).toBe(true);
  expect(isNewBook({ ...fresh, addedAt: Math.floor((now - 3_600_000) / 1000) }, now)).toBe(true);
  expect(isNewBook({ ...fresh, addedAt: now - 8 * 86_400_000 }, now)).toBe(false);
  expect(isNewBook({ ...fresh, isStarter: true }, now)).toBe(false);
  expect(isNewBook({ ...fresh, status: "reading" }, now)).toBe(false);
  expect(isNewBook({ ...fresh, status: "finished" }, now)).toBe(false);
  expect(isNewBook({ ...fresh, progressFraction: 0.05 }, now)).toBe(false);
  expect(isNewBook({ ...fresh, readingSeconds: 12 }, now)).toBe(false);
  expect(isNewBook({ ...fresh, addedAt: 0 }, now)).toBe(false);
  expect(isNewBook({ bookId: "wr1" }, now)).toBe(false);
  // Newly added Legado unread books keep the badge even if lastReadAt is set
  expect(
    isNewBook({ ...fresh, format: "legado", lastReadAt: now } as BookItem, now),
  ).toBe(true);
});

test("续读卡片自适应显示最多三本，新书徽章在网格与列表一致展示", async () => {
  using app = await open("./Shelf.tsx", {
    platform: "macos",
    locale: "zh-CN",
    storage: { "shelf.test.showcase": "1" },
  });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-resume-card-local0");
  await app.waitFor("id:shelf-resume-card-local1");
  await app.waitFor("id:shelf-resume-card-local2");
  expect(app.shows("id:shelf-resume-card-local3")).toBe(false);
  await app.waitFor("id:shelf-resume-view-all");
  expect(app.shows("text:全部在读 (4)")).toBe(true);

  await app.setViewport(760, 800);
  await app.waitUntil(() => !app.shows("id:shelf-resume-card-local2"));
  expect(app.shows("id:shelf-resume-card-local0")).toBe(true);
  expect(app.shows("id:shelf-resume-card-local1")).toBe(true);

  await app.setViewport(540, 800);
  await app.waitUntil(() => !app.shows("id:shelf-resume-card-local1"));
  expect(app.shows("id:shelf-resume-card-local0")).toBe(true);

  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-resume-card-local2");
  await app.waitFor("id:shelf-new-badge-local4");
  expect(app.shows("id:shelf-new-badge-local5")).toBe(false);
  expect(app.shows("id:shelf-new-badge-local6")).toBe(false);

  await app.press("id:shelf-list-toggle");
  await app.waitFor("id:shelf-list-new-local4");
  expect(app.shows("id:shelf-list-new-local5")).toBe(false);
  expect(app.shows("id:shelf-list-new-local6")).toBe(false);

  await app.press("id:shelf-resume-notes-local0");
  await app.waitFor("id:shelf-notes");
  expect(app.shows("id:shelf-resume-section")).toBe(false);

  await app.press("id:shelf-close");
  await app.waitFor("id:shelf-resume-view-all");
  await app.press("id:shelf-resume-view-all");
  await app.waitUntil(() => app.accessibility("id:shelf-status-reading")?.selected === true);
});

async function expectWindowedTitles(app: Awaited<ReturnType<typeof open>>) {
  await app.press("id:reads");
  const count = Number(
    app.texts().find((t) => t.startsWith("读取 "))?.split(" ").pop(),
  );
  expect(count > 0 && count < 150).toBe(true);
}

// 用一次鼠标滚轮跨多屏。原生测试宿主沿用滚动手势。
async function scrollShelf(app: Awaited<ReturnType<typeof open>>, distance: number) {
  try {
    await app.wheel("id:shelf-grid", { y: distance });
  } catch (error) {
    if ((error as { code?: string })?.code !== "ERR_NSH_TEST_UNSUPPORTED") throw error;
    await app.scroll("id:shelf-grid", distance);
  }
}

test("大书架虚拟滚动 · 两千本地书切换列表和云端只读视口附近的书名", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-open-local0");
  await expectWindowedTitles(app);
  await scrollShelf(app, 2600);
  await app.waitUntil(() => !app.shows("id:shelf-open-local0"));
  await app.press("id:shelf-list-toggle");
  await app.waitFor("id:local-list");
  await expectWindowedTitles(app);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-open-weread:wr0");
  await expectWindowedTitles(app);
});

test("大书架虚拟滚动 · 九百多本云端书滚动前后只读视口附近的书名", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-open-local0");
  await expectWindowedTitles(app);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-open-weread:wr0");
  await expectWindowedTitles(app);
  await scrollShelf(app, 2900);
  await app.waitUntil(() => !app.shows("id:shelf-open-weread:wr0"));
  await expectWindowedTitles(app);
});

test("分栏、原文、书籍详情、热门条数、按章切换、海报和排版", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-notes-local0");
  await app.press("id:shelf-notes-local0");
  await app.waitFor("id:quote-copy-0");
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("原句 local0");
  const size = () => app.layout("id:shelf-notes")!.width;
  const before = size();
  await app.drag("id:shelf-splitter", { x: -80, y: 0 });
  expect(size() > before).toBe(true);
  const after = size();
  await app.press("id:shelf-aa");
  await app.press("text:A+");
  await app.press("text:朱雀仿宋");
  await app.keyboard.press("escape");
  expect(app.shows("id:popup-content")).toBe(false);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-open-weread:wr0");
  await app.press("id:shelf-open-weread:wr0");
  await app.waitFor("text:测试简介");
  expect(app.shows("id:details-read")).toBe(true);
  expect(app.shows("text:我的划线 9")).toBe(true);
  await app.waitFor("text:热门划线 976");
  await app.press("id:details-popular");
  await app.waitFor("id:quote-copy-0");
  expect(size()).toBe(after);
  expect(app.shows("text:热门划线 976")).toBe(true);
  expect(app.shows("text:18,324 人划线")).toBe(true);
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("金句 wr0 0 0");
  await app.press("id:shelf-chapters");
  await app.waitFor("id:shelf-chapter-139");
  await app.press("id:shelf-chapter-139");
  expect(app.shows("text:热门划线 976")).toBe(true);
  await app.waitFor("id:quote-poster-0");
  await app.press("id:quote-poster-0");
  expect(app.shows("text:金句 wr0 139 0 / 云端书 0")).toBe(true);
  await app.press("id:shelf-aa");
  expect(app.shows("text:17px")).toBe(true);
  await app.press("id:popup-dismiss");
  await app.press("id:shelf-title-weread:wr1");
  await app.waitFor("text:金句 wr1 0 0");
  await app.press("id:quote-copy-0");
  expect(app.clipboard()).toBe("金句 wr1 0 0");
  await app.press("id:shelf-mine");
  await app.waitFor("text:原句 weread:wr1");
  await app.press("text:复制含出处");
  expect(app.clipboard()).toBe("原句 weread:wr1\n——《云端书 1》 · 作者");
});

test("书架内发现支持原路返回，保留列表、选书和分章", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-list-toggle");
  expect(app.texts().includes("书架")).toBe(false);
  await app.press("id:shelf-list-toggle");
  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-import-folder");
  await app.press("id:popup-dismiss");
  await app.press("id:shelf-discover");
  await app.waitFor("id:shelf-discovery-back");
  await app.waitFor("text:静态书目 1");
  expect(app.shows("text:✓ 想读")).toBe(false);
  expect(app.shows("id:bookshelf-import-more-btn")).toBe(false);
  await app.press("id:shelf-discovery-back");
  await app.waitFor("id:local-list");
  expect(app.shows("id:shelf-import-folder")).toBe(false);
  await app.press("id:bookshelf-tab-weread");
  await app.waitFor("id:shelf-notes-weread:wr1");
  expect(app.shows("text:同步书架与笔记")).toBe(true);
  expect(app.shows("text:导入书籍")).toBe(true);
  await app.press("id:shelf-notes-weread:wr1");
  await app.press("id:shelf-popular");
  await app.press("id:shelf-chapters");
  await app.waitFor("id:shelf-chapter-139");
  await app.press("id:shelf-chapter-139");
  expect(app.shows("text:热门划线 976")).toBe(true);
  await app.waitFor("text:金句 wr1 139 0");
  await app.press("id:shelf-discover");
  await app.waitFor("id:shelf-discovery-back");
  await app.waitFor("text:静态书目 1");
  await app.waitFor("text:✓ 想读");
  await app.press("id:shelf-discovery-back");
  await app.waitFor("text:金句 wr1 139 0");
  expect(app.shows("id:shelf-discovery")).toBe(false);
});

test("微信读书在书架内暂停、隐藏和恢复，不丢失当前书摘", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150,800);
  await app.press("id:bookshelf-tab-weread");
  await app.press("id:shelf-title-weread:wr1");
  await app.waitFor("id:shelf-notes");
  await app.press("id:wr-settings");
  await app.waitFor("id:wr-pause-wr0");
  await app.waitFor("id:shelf-sync-body");
  const body = app.layout("id:shelf-sync-body")!;
  const pause = app.layout("id:wr-pause-wr0")!;
  expect(body.height > 0).toBe(true);
  expect(pause.y >= body.y && pause.y + pause.height <= body.y + body.height).toBe(true);
  await app.press("id:wr-pause-wr0");
  await app.waitFor("text:恢复同步");
  await app.press("id:wr-hide-wr0");
  await app.press("id:wr-close");
  await app.waitFor("id:shelf-notes");
  expect(app.shows("id:shelf-open-weread:wr0")).toBe(false);
  await app.press("id:wr-settings");
  await app.press("id:wr-filter-hidden");
  await app.press("id:wr-hide-wr0");
  await app.press("id:wr-close");
  await app.waitFor("id:shelf-open-weread:wr0");
});

test("WebDAV 未配置时不打扰顶栏，配置同步后顶栏仍保持精简并保留菜单入口", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-open-local0");
  expect(app.shows("id:bookshelf-webdav-sync-btn")).toBe(false);
  expect(app.shows("id:shelf-cloud-badge-local1")).toBe(true);

  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-webdav-menu");
  await app.press("id:shelf-webdav-menu");
  await app.waitFor("id:webdav-settings");

  // 默认优先展示免密码的本机云盘（如 iCloud 云盘），一键开启同步
  await app.waitFor("id:webdav-detected-icloud");
  await app.press("id:webdav-mode-webdav");
  await app.press("id:webdav-preset-nutstore");
  // 坚果云默认隐藏固定网盘地址，并提供一键直达安全页与剪贴板填密按钮
  await app.waitFor("id:webdav-nutstore-open");
  await app.waitFor("id:webdav-paste-pass");
  expect(app.shows("id:webdav-url-input")).toBe(false);

  await app.type("id:webdav-user-input", "reader@example.com");
  await app.type("id:webdav-pass-input", "app-token-123");
  await app.press("id:webdav-test-btn");
  await app.waitFor("text:✓ 连接正常 · 42ms · 发现 3 本已有电子书");

  await app.press("id:webdav-save-btn");
  await app.waitFor("text:✓ 同步完成：已是最新");
  // 保存后自动收起表单，仅保留简洁状态卡片与「修改配置」
  await app.waitFor("id:webdav-edit-toggle");
  expect(app.shows("id:webdav-user-input")).toBe(false);
  await app.press("id:webdav-modal-close");
  expect(app.shows("id:bookshelf-webdav-sync-btn")).toBe(false);

  // 浏览云端目录挑书：进入子文件夹并批量加入书架
  await app.press("id:bookshelf-import-more-btn");
  await app.waitFor("id:shelf-webdav-browse");
  await app.press("id:shelf-webdav-browse");
  await app.waitFor("id:webdav-browser-modal");
  await app.waitFor("id:webdav-browse-item-历史");
  await app.press("text:历史");
  await app.waitFor("id:webdav-browse-item-资治通鉴.epub");
  await app.press("id:webdav-browser-select-all");
  await app.waitFor("id:webdav-browser-batch-add");
  await app.press("id:webdav-browser-batch-add");
  await app.waitFor("text:打开阅读");
  await app.press("id:webdav-browser-close");
});

test("发现好书默认隐藏乔木书库与盗版链接，换词后只接受当前请求", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1080, 680);
  await app.waitFor("id:shelf-discover");
  await app.press("id:shelf-discover");
  await app.waitFor("text:静态书目 1");
  expect(app.shows("text:乔木书库")).toBe(false);
  expect(app.shows("text:网络书源")).toBe(false);
  expect(app.shows("id:discover-tab-net")).toBe(false);
  expect(app.shows("id:discover-manage-sources-btn")).toBe(false);
  expect(app.shows("text:Anna's Archive")).toBe(false);
  expect(app.shows("text:Z-Library")).toBe(false);

  await app.press("text:我的清单 (0)");
  await app.waitFor("id:book-search-empty");
  await app.press("id:book-search-reset");
  await app.waitFor("text:静态书目 1");

  const field = "id:discover-book-query";
  expect(app.shows("text:未评分新书")).toBe(false);
  await app.type(field, "new author");
  await app.waitFor("text:未评分新书");
  await app.clear(field);
  await app.waitFor("text:静态书目 1");

  // 公版书库不展示盗版站点链接，并保障换词竞态安全
  await app.press("id:discover-tab-gutenberg");
  await app.waitFor("text:免费公版电子书 · Project Gutenberg");
  expect(app.shows("text:Anna's Archive")).toBe(false);
  expect(app.shows("text:Z-Library")).toBe(false);

  await app.type(field, "slow");
  await app.submit(field);
  await app.clear(field);
  await app.type(field, "new");
  await app.submit(field);
  await app.waitFor("text:书目 new");
  await app.wait(1850);
  expect(app.shows("text:书目 slow")).toBe(false);
  expect(app.shows("text:书目 new")).toBe(true);
  await app.clear(field);
  expect(app.shows("text:书目 new")).toBe(false);
  await app.type(field, "none");
  await app.submit(field);
  await app.waitFor("id:book-search-empty");
  await app.clear(field);
  await app.type(field, "offline");
  await app.submit(field);
  await app.waitFor("id:book-search-retry");
  await app.clear(field);
  expect(app.shows("id:book-search-retry")).toBe(false);
});

test("实验功能开启乔木书库后显示入口并保障换词竞态安全", async () => {
  using app = await open("./Shelf.tsx", {
    platform: "macos",
    locale: "zh-CN",
    storage: {
      "sip.labs.v1": JSON.stringify({ unlocked: true, flags: { qiaomuEbook: true } }),
    },
  });
  await app.setViewport(1080, 680);
  await app.waitFor("id:shelf-discover");
  await app.press("id:shelf-discover");
  await app.waitFor("id:discover-tab-qiaomu");
  await app.press("id:discover-tab-qiaomu");
  await app.waitFor("text:乔木书库已连接");

  const field = "id:discover-book-query";
  await app.type(field, "slow");
  await app.submit(field);
  await app.clear(field);
  await app.type(field, "new");
  await app.submit(field);
  await app.waitFor("text:书目 new");
  await app.wait(1850);
  expect(app.shows("text:书目 slow")).toBe(false);
  expect(app.shows("text:书目 new")).toBe(true);
  await app.clear(field);
  expect(app.shows("text:书目 new")).toBe(false);
  await app.type(field, "none");
  await app.submit(field);
  await app.waitFor("id:book-search-empty");
  await app.clear(field);
  await app.type(field, "offline");
  await app.submit(field);
  await app.waitFor("id:book-search-retry");
  await app.clear(field);
  expect(app.shows("id:book-search-retry")).toBe(false);
});

test("实验功能开启自定义网络书源后显示入口", async () => {
  using app = await open("./Shelf.tsx", {
    platform: "macos",
    locale: "zh-CN",
    storage: {
      "sip.labs.v1": JSON.stringify({ unlocked: true, flags: { netBookSources: true } }),
    },
  });
  await app.setViewport(1080, 680);
  await app.waitFor("id:shelf-discover");
  await app.press("id:shelf-discover");
  await app.waitFor("id:discover-manage-sources-btn");
  await app.waitFor("id:discover-tab-net");
  await app.press("id:discover-tab-net");
  await app.waitFor("id:net-sources-onboarding");
  expect(app.shows("text:通过自定义网络书源搜书与浏览")).toBe(true);
});

test("双书架独立查找，键盘选择后可清空并切换视图", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(980, 640);
  await app.waitFor("id:shelf-open-local0");
  await app.press("id:bookshelf-search-btn");
  const input = "id:shelf-search-input";
  await app.type(input, "本地藏书 1530 epub");
  await app.waitFor("id:shelf-open-local1530");
  expect(app.shows("id:shelf-open-local0")).toBe(false);
  await app.keyboard.press("down");
  expect(app.accessibility("id:shelf-open-local1530")?.selected).toBe(true);
  await app.press("id:bookshelf-tab-weread");
  expect(app.value(input)).toBe("");
  await app.type(input, "文学 918");
  await app.waitFor("id:shelf-open-weread:wr918");
  await app.press("id:bookshelf-tab-local");
  expect(app.value(input)).toBe("本地藏书 1530 epub");
  await app.press("id:shelf-list-toggle");
  await app.waitFor("id:local-row-local1530");
  await app.press("id:shelf-search-clear");
  expect(app.value(input)).toBe("");
  await app.keyboard.press("x");
  expect(app.value(input)).toBe("x");
  await app.waitFor("id:shelf-reset");
  await app.press("id:shelf-reset");
  await app.waitFor("id:local-row-local0");
});

// NSH 按复用顺序返回子节点。首本以屏幕坐标为准。
function firstVisibleBook(nodes: readonly LayoutTreeNode[]): string | undefined {
  let first: LayoutTreeNode | undefined;
  const stack = [...nodes];
  while (stack.length) {
    const node = stack.pop()!;
    if (node.hidden) continue;
    if (!node.clipped && node.frame.y > 0 && node.testID?.startsWith("shelf-open-local")) {
      if (!first || node.frame.y < first.frame.y ||
        (node.frame.y === first.frame.y && node.frame.x < first.frame.x)) first = node;
    }
    stack.push(...node.children);
  }
  return first?.testID?.slice("shelf-open-".length);
}

function visibleShelfBook(app: Awaited<ReturnType<typeof open>>) {
  try {
    return firstVisibleBook(app.layoutTree());
  } catch (error) {
    if ((error as { code?: string })?.code !== "ERR_NSH_TEST_UNSUPPORTED") throw error;
    for (const text of app.texts()) {
      const number = text.match(/^本地藏书 (\d+)$/)?.[1];
      if (!number) continue;
      const id = "local" + number;
      const pos = app.layout("id:shelf-open-" + id);
      if (pos && !pos.hidden && !pos.clipped && pos.y > 0) return id;
    }
  }
}

test("网格切换为列表并返回时仍能看到原先的书", async () => {
  using app = await open("./Shelf.tsx", { platform: "macos", locale: "zh-CN" });
  await app.setViewport(1150, 800);
  await app.waitFor("id:shelf-open-local0");
  expect(app.shows("text:本地书架 (2000)")).toBe(true);
  await scrollShelf(app, 2780);
  await app.waitUntil(() => !app.shows("id:shelf-open-local0"));
  let anchor: string | undefined;
  await app.waitUntil(() => {
    anchor = visibleShelfBook(app);
    return Boolean(anchor && anchor !== "local0");
  });

  function showsBook(testId: string, viewportId: string) {
    const book = app.layout(testId);
    const viewport = app.layout(viewportId);
    return Boolean(book && viewport && !book.hidden &&
      book.y + book.height > viewport.y && book.y < viewport.y + viewport.height);
  }

  await app.press("id:shelf-list-toggle");
  await app.waitUntil(() => showsBook(`id:local-row-${anchor}`, "id:local-list"));
  await app.press("id:shelf-list-toggle");
  const grid = "id:shelf-grid";
  const gridBook = `id:shelf-open-${anchor}`;
  await app.waitUntil(() => showsBook(gridBook, grid));
  expect(app.shows("id:shelf-open-local0")).toBe(false);

  const wide = app.layout(grid)!.width;
  await app.setViewport(840, 800);
  await app.waitUntil(() => (app.layout(grid)?.width ?? wide) < wide && showsBook(gridBook, grid));
  await app.setViewport(1150, 800);
  await app.waitUntil(() => (app.layout(grid)?.width ?? 0) === wide && showsBook(gridBook, grid));
});

test("书架查找、搜索进入阅读器、原路返回和分层退出", async () => {
  using app = await open("./ReaderScale.tsx", {
    platform: "macos", locale: "zh-CN", storage: { "audit.books": "1", "audit.size": "12" },
  });
  await app.setViewport(1100, 740);
  await app.waitFor("id:sidebar-bookshelf-btn");
  await app.press("id:sidebar-bookshelf-btn");
  await app.waitFor("id:shelf-status-reading");
  await app.press("id:shelf-status-reading");
  await app.keyboard.press("mod+f");
  const input = "id:shelf-search-input";
  await app.waitFor(input);
  await app.type(input, "林波 217");
  await app.waitFor("id:shelf-open-b217");
  await app.submit(input);
  await app.waitFor("id:book-return-shelf");
  await app.waitFor("id:book-reading-progress");
  expect(app.shows("text:23.0%")).toBe(true);
  await app.press("id:book-return-shelf");
  await app.waitFor("id:shelf-open-b217");
  expect(app.value(input)).toBe("林波 217");
  expect(app.accessibility("id:shelf-status-reading")?.selected).toBe(true);
  await app.keyboard.press("escape");
  expect(app.value(input)).toBe("");
  await app.keyboard.press("q");
  expect(app.value(input)).toBe("q");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
  expect(app.shows(input)).toBe(false);
  expect(app.accessibility("id:shelf-status-reading")?.selected).toBe(true);
});

for (const mode of ["hidden", "scroll"]) {
  test(`电子书 ${mode} 模式打开时隐藏进度，保留翻页和返回书架`, async () => {
    using app = await open("./ReaderScale.tsx", {
      platform: "macos", locale: "zh-CN", width: 1100, height: 740,
      storage: { "audit.books": "1", "audit.size": "12", "sip.reading.progress": mode },
    });
    await app.waitFor("id:sidebar-bookshelf-btn");
    await app.press("id:sidebar-bookshelf-btn");
    await app.waitFor("id:shelf-open-b1");
    await app.press("id:shelf-open-b1");
    await app.waitFor("id:book-return-shelf");
    await app.waitFor("text:城市札记 1");
    expect(app.shows("id:book-reading-progress")).toBe(false);
    expect(app.shows("text:23.0%")).toBe(false);
    expect(app.shows("id:book-previous-page")).toBe(true);
    expect(app.shows("id:book-next-page")).toBe(true);
    await app.press("id:book-return-shelf");
    await app.waitFor("id:shelf-open-b1");
  });
}

test("Windows 书架透传文件地址，部分失败仍定位首本，侧栏单本直接读", async () => {
  using app = await open("./ReaderScale.tsx", {
    platform: "windows", locale: "zh-CN", width: 1240, height: 840,
    storage: { "audit.books": "1", "audit.size": "12" },
  });
  const sidebar = "id:sidebar-bookshelf-drop";
  await app.waitFor(sidebar);
  await app.press("id:sidebar-bookshelf-btn");
  await app.waitFor("id:shelf-status-reading");
  await app.press("id:shelf-status-reading");
  await app.keyboard.press("mod+f");
  await app.waitFor("id:shelf-search-input");
  await app.type("id:shelf-search-input", "林波 217");
  await app.waitFor("id:shelf-open-b217");
  const paths = ["file:///D:/%E8%AF%BB%E4%B9%A6/%23%20%2520.PDF", "file:///D:/video.mp4"];
  await app.dropFiles("id:bookshelf-view", paths);
  await app.waitFor("id:shelf-open-drop1");
  expect(app.storage()["audit.drop.paths"]).toBe(JSON.stringify(paths));
  expect(app.texts().some((s) => s.includes("跳过 1 个"))).toBe(true);
  expect(app.accessibility("id:shelf-status-reading")?.selected).toBe(false);
  const more = ["file:///D:/1.tmp", "file:///D:/2.epub"];
  await app.dropFiles(sidebar, more);
  await app.waitFor("id:shelf-open-drop3");
  await app.waitFor("id:shelf-open-drop4");
  const solo = "file:///D:/3%20+%23.pdf";
  await app.dropFiles(sidebar, [solo]);
  await app.waitFor("id:book-return-shelf");
  expect(app.storage()["audit.drop.paths"]).toBe(JSON.stringify([...paths, ...more, solo]));
});

test("自定义网络书源受 Labs 与口令控制，关闭实验功能后隐藏入口", () => {
  setLabEnabled("netBookSources", false);
  lockLabs();
  expect(isNetBookSourcesEnabled()).toBe(false);

  unlockLabs();
  expect(enableNetBookSourcesWithPasscode("wrong-code")).toBe(false);
  expect(isNetBookSourcesEnabled()).toBe(false);

  setLabEnabled("netBookSources", true);
  expect(isNetBookSourcesEnabled()).toBe(true);

  lockLabs();
  expect(isNetBookSourcesEnabled()).toBe(false);

  setLabEnabled("netBookSources", false);
});

test("Legado 在线书籍预检拦截缺失引擎、缺元数据与空目录", () => {
  const baseBook = (overrides: Partial<BookItem> = {}): BookItem => ({
    id: "net:bd809853cd8971b9",
    filePath: "",
    fileName: "极品赘婿.legado",
    format: "legado",
    fileSize: 0,
    fileHash: "",
    title: "极品赘婿",
    author: "作者",
    language: "zh-CN",
    coverPath: null,
    status: "unread",
    progressFraction: 0,
    lastCfi: "",
    lastPage: 1,
    totalPages: 2017,
    currentChapter: "第1章",
    readingSeconds: 0,
    isStarter: false,
    starterId: null,
    linkedOnly: false,
    sourceTag: "book_source",
    addedAt: 1,
    lastReadAt: 1,
    highlightCount: 0,
    ...overrides,
  });
  const baseDetail = (book: BookItem, bookUrl: string): BookDetailPayload => ({
    book,
    bookUrl,
    engineUrl: "http://127.0.0.1:12345/engine/index.html?token=tok",
    coverUrl: "http://127.0.0.1:12345/cover/test",
    bookmarks: [],
    chats: [],
    draft: "",
    prompts: [],
    appearance: DEFAULT_BOOK_APPEARANCE,
  });
  const validMeta = {
    activeSourceUrl: "http://m.suixkan.com",
    sourceName: "阅友小说",
    bookUrl: "http://m.suixkan.com/b/206140.html",
    tocUrl: "http://m.suixkan.com/b/206140.html",
    latestChapterTitle: "第2017章 结局",
    totalChapters: 2017,
    cachedChapters: 2,
    unreadNewChapters: 0,
    currentChapterIdx: 0,
    avgLatencyMs: 204,
    purifyEnabled: true,
    lastCheckedAt: 1,
    altSourceCount: 0,
  };

  expect(
    getLegadoBookBlockReason(
      baseDetail(
        baseBook({ id: "book:epub", format: "epub", fileName: "demo.epub" }),
        "http://127.0.0.1:12345/book/book%3Aepub?token=tok"
      )
    )
  ).toBe(null);

  const noEngine = getLegadoBookBlockReason(
    baseDetail(
      baseBook({ serialMeta: validMeta }),
      "http://127.0.0.1:12345/book/net%3Abd809853cd8971b9?token=tok"
    )
  );
  expect(Boolean(noEngine && noEngine.includes("未内置网络书源引擎"))).toBe(true);

  const noMeta = getLegadoBookBlockReason(
    baseDetail(
      baseBook({ serialMeta: undefined }),
      "http://127.0.0.1:12345/legado-manifest/net%3Abd809853cd8971b9?token=tok"
    )
  );
  expect(Boolean(noMeta && noMeta.includes("缺少书源目录信息"))).toBe(true);

  const emptyToc = getLegadoBookBlockReason(
    baseDetail(
      baseBook({ serialMeta: { ...validMeta, totalChapters: 0 } }),
      "http://127.0.0.1:12345/legado-manifest/net%3Abd809853cd8971b9?token=tok"
    )
  );
  expect(Boolean(emptyToc && emptyToc.includes("尚未解析到有效章节目录"))).toBe(true);

  expect(
    getLegadoBookBlockReason(
      baseDetail(
        baseBook({ serialMeta: validMeta }),
        "http://127.0.0.1:12345/legado-manifest/net%3Abd809853cd8971b9?token=tok"
      )
    )
  ).toBe(null);
});
