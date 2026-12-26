/**
 * [INPUT]: SubscriptionManagement 的离线账户、播客与频道检索。
 * [OUTPUT]: 核对三种搜索入口、结果上限和同址首项。覆盖长清单末项、切换焦点、范围和回车提示。校验按需加载书目。校验仅本地模式的请求边界。验证导出失败提示。验证四种语言的命令、卡片和链接。验证手动刷新、面板高度、分类、平台、空状态、增量结果、失败重试、键盘目标与视口滚动。
 * [POS]: Cmd+K 的跨来源回归。用测试时钟控制各来源的返回顺序。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { indexSubscriptions, matchQiaomuSources } from "../src/utils/discoverSearch";
import { expect, open, test } from "nsh/test";

const input = "id:command-input";
const podcast = "id:cmd-card-media-feeds.megaphone.fm/latentspace";
async function openSearch(storage: Record<string, string> = {}) {
  const app = await open("./SubscriptionManagement.tsx", { storage, platform: "macos", locale: "zh-CN", clock: {} });
  await app.setViewport(980, 640);
  await app.waitFor("id:sidebar-cmd-btn");
  await app.press("id:sidebar-cmd-btn");
  await app.waitFor(input);
  return app;
}

const local = "id:command-local-only";
const clear = "id:command-clear-btn";
const submit = "id:command-submit-btn";

test("仅本地记住选择，输入、回车和粘贴网址均不发起站外检索", async () => {
  using app = await openSearch();
  await app.press(local);
  expect(app.accessibility(local)?.checked).toBe("true");
  await app.type(input, "稀缺货币");
  await app.waitFor("id:cmd-hit-highlight-hl-deep-50");
  await app.wait(160);
  expect(app.layout("id:command-surface")!.height).toBeLessThan(306);
  expect(app.layout("id:cmd-hit-highlight-hl-deep-50")?.clipped).toBe(false);
  await app.keyboard.press("enter");
  await app.wait(600);
  expect(app.shows("id:cmd-scope-media")).toBe(false);
  expect(app.shows("id:cmd-search-discover")).toBe(false);
  await app.keyboard.press("escape");
  await app.keyboard.press("mod+k");
  await app.waitFor(local);
  expect(app.accessibility(local)?.checked).toBe("true");
  await app.type(input, "https://example.org/private");
  await app.waitFor("id:cmd-empty");
  expect(app.shows("id:cmd-link-preview")).toBe(false);
  await app.press(submit);
  await app.wait(400);
  await app.press(clear);
  await app.type(input, "检索调用数");
  await app.waitFor("text:在线检索 0 次");
  await app.waitFor("text:书目读取 0 次");
});

test("恢复已保存的本地偏好，取消勾选后等用户明确提交当前词", async () => {
  using app = await openSearch({ "sip.command.localOnly": "1" });
  expect(app.accessibility(local)?.checked).toBe("true");
  await app.type(input, "稀缺货币");
  await app.wait(400);
  await app.press(local);
  await app.wait(400);
  expect(app.shows("text:联网搜索")).toBe(true);
  expect(app.shows("id:cmd-scope-media")).toBe(false);
  await app.press(submit);
  await app.waitFor("id:cmd-scope-media");
  await app.wait(600);
  await app.press(clear);
  await app.type(input, "检索调用数");
  await app.waitFor("text:在线检索 5 次");
  await app.waitFor("text:书目读取 2 次");
});

test("启用仅本地后丢弃已在途的线上结果和重试入口", async () => {
  using app = await openSearch();
  await app.type(input, "latent-slow");
  await app.waitFor(podcast);
  await app.press(local);
  await app.waitFor("id:cmd-empty");
  await app.wait(1800);
  expect(app.shows("text:远端访谈频道")).toBe(false);
  expect(app.shows(podcast)).toBe(false);
  expect(app.shows("id:cmd-source-error")).toBe(false);
  expect(app.value(input)).toBe("latent-slow");
});

test("首个下方向键选中第一条命令，向上回绕至末项", async () => {
  using app = await openSearch();
  await app.keyboard.press("down");
  expect(app.accessibility("id:nav-inbox")?.selected).toBe(true);
  await app.keyboard.press("up");
  expect(app.accessibility("id:act-manage-subscriptions")?.selected).toBe(true);
});

test("快来源不等慢来源，迟到的视频结果不改变已选播客", async () => {
  using app = await openSearch();
  await app.type(input, "latent-slow");
  await app.wait(400);
  expect(app.shows("text:Latent Space Podcast")).toBe(true);
  expect(app.shows("text:远端访谈频道")).toBe(false);
  await app.keyboard.press("down");
  expect(app.accessibility(podcast)?.selected).toBe(true);
  await app.wait(1500);
  await app.waitFor("text:远端访谈频道");
  expect(app.accessibility(podcast)?.selected).toBe(true);
  await app.keyboard.press("up");
  expect(app.accessibility("id:cmd-card-media-example.org/channel")?.selected).toBe(true);
});

test("只重试失败的频道，保留成功结果和输入", async () => {
  using app = await openSearch();
  await app.type(input, "latent-retry");
  await app.waitFor("id:cmd-retry-sources");
  expect(app.shows("text:Latent Space Podcast")).toBe(true);
  await app.press("id:cmd-retry-sources");
  await app.waitFor("text:远端访谈频道");
  expect(app.value(input)).toBe("latent-retry");
  expect(app.shows("id:cmd-source-error")).toBe(false);
  expect(app.shows("text:重复拉取了成功来源")).toBe(false);
  expect(app.count("text:Latent Space Podcast")).toBe(1);
});

test("键盘跳到结果末行时整个选中卡片可见，回绕后重新显示第一行", async () => {
  using app = await openSearch();
  await app.type(input, "雷军");
  await app.waitFor("id:cmd-scope-social");
  await app.press("id:cmd-scope-social");
  await app.waitFor("id:cmd-scope-expand-more");
  await app.press("id:cmd-scope-expand-more");
  const last = "id:cmd-card-soc-x-x-extra-8";
  const first = "id:cmd-card-soc-weibo-wb-1749127163";
  expect(app.layout(last)?.clipped).toBe(true);
  await app.keyboard.press("up");
  await app.wait(60);
  expect(app.accessibility(last)?.selected).toBe(true);
  expect(app.layout(last)?.clipped).toBe(false);
  await app.keyboard.press("down");
  await app.wait(60);
  expect(app.accessibility(first)?.selected).toBe(true);
  expect(app.layout(first)?.clipped).toBe(false);
});

test("缩小关键词范围后保留分类，空结果可返回其他来源", async () => {
  using app = await openSearch();
  await app.type(input, "latent");
  await app.waitFor("text:Latent Space Notes");
  await app.press("id:cmd-scope-rss");
  await app.type(input, "-slow");
  await app.wait(400);
  expect(app.accessibility("id:cmd-scope-rss")?.selected).toBe(true);
  expect(app.shows("text:Latent Space Notes")).toBe(false);
  expect(app.shows("id:cmd-empty-all")).toBe(true);
  expect(app.shows(podcast)).toBe(false);
  await app.press("id:cmd-empty-all");
  await app.waitFor(podcast);
  expect(app.value(input)).toBe("latent-slow");
  expect(app.accessibility("id:cmd-scope-all")?.selected).toBe(true);
});

test("切换平台和分类把视口移到首行，新词不会丢失平台选择", async () => {
  using app = await openSearch();
  await app.type(input, "雷军");
  await app.waitFor("text:社交博主与账号（24）");
  await app.press("id:cmd-scope-social");
  await app.press("id:cmd-scope-expand-more");
  await app.keyboard.press("up");
  await app.wait(60);
  expect(app.layout("id:cmd-card-soc-x-x-extra-8")?.clipped).toBe(false);
  await app.press("id:cmd-social-pf-weibo");
  await app.wait(60);
  expect(app.layout("id:cmd-card-soc-weibo-wb-1749127163")?.clipped).toBe(false);
  await app.type(input, "karpathy");
  await app.waitFor("id:cmd-empty-platform");
  expect(app.accessibility("id:cmd-social-pf-weibo")?.selected).toBe(true);
  await app.press("id:cmd-empty-platform");
  await app.waitFor("text:Andrej Karpathy");
  expect(app.accessibility("id:cmd-social-pf-all")?.selected).toBe(true);
});

test("检索失败时保留筛选与重试入口，不把断网显示成空结果", async () => {
  using app = await openSearch();
  await app.type(input, "timeout");
  await app.waitFor("id:cmd-retry-sources");
  await app.press("id:cmd-scope-rss");
  expect(app.shows("id:cmd-empty")).toBe(false);
  await app.press("id:cmd-retry-sources");
  await app.waitFor("text:Latent Space Notes");
  expect(app.accessibility("id:cmd-scope-rss")?.selected).toBe(true);
});

test("命令面板与单条结果贴合内容，长列表在窄窗内滚动", async () => {
  using app = await openSearch();
  const height = () => app.layout("id:command-surface")!.height;
  await app.wait(120);
  expect(height() < 390).toBe(true);
  expect(app.layout("id:act-manage-subscriptions")?.clipped).toBe(false);
  await app.type(input, "信息源");
  await app.waitFor("id:cmd-hit-article-art-1");
  await app.wait(320);
  const short = height();
  expect(short < 435).toBe(true);
  expect(app.layout("id:cmd-search-discover")?.clipped).toBe(false);
  await app.press("id:command-clear-btn");
  await app.type(input, "雷军");
  await app.waitFor("text:社交博主与账号（24）");
  await app.press("id:cmd-scope-social");
  await app.press("id:cmd-scope-expand-more");
  await app.wait(120);
  expect(height() > short && height() <= 552).toBe(true);
  expect(app.layout("id:command-surface")?.clipped).toBe(false);
});

test("同词手动刷新保留卡片，连续点击不会重复发送", async () => {
  using app = await openSearch();
  await app.type(input, "fresh");
  await app.waitFor("text:Latent Space Notes");
  await app.wait(100);
  await app.press("id:command-submit-btn");
  await app.press("id:command-submit-btn");
  expect(app.shows("text:Latent Space Notes")).toBe(true);
  await app.waitFor("text:更新后的独立博客 2");
  expect(app.shows("text:更新后的独立博客 3")).toBe(false);
  expect(app.value(input)).toBe("fresh");
});

test("导出笔记失败时给出反馈，不宣称已经复制", async () => {
  using app = await openSearch();
  await app.type(input, ">复制全部笔记");
  await app.waitFor("id:act-export-hl");
  await app.press("id:act-export-hl");
  await app.waitFor("text:复制失败，请重试");
});

for (const [locale, name, local, retry] of [
  ["zh-CN", "简体中文", "站内已有", "重试"], ["zh-TW", "繁體中文", "我的資料庫", "重試"],
  ["en", "English", "Library", "Retry"], ["ja", "日本語", "ライブラリ", "再試行"],
]) {
  test("窄窗中命令、搜索分类、重试与链接操作跟随界面语言 · " + locale, async () => {
    using app = await openSearch();
    const [books, organize, preview, subscribe, read] = ({
      "zh-CN": ["电子书架", "管理与清理订阅", "预览", "订阅", "精读 →"],
      "zh-TW": ["電子書架", "管理與清理訂閱", "預覽", "訂閱", "精讀 →"],
      "en": ["Bookshelf", "Manage subscriptions", "Preview", "Subscribe", "Read →"],
      "ja": ["本棚", "購読を管理", "プレビュー", "購読", "読む →"],
    } as Record<string, string[]>)[locale]!;
    await app.type(input, ">" + name);
    await app.waitFor("id:lang-" + locale);
    await app.press("id:lang-" + locale);
    await app.keyboard.press("mod+k");
    await app.waitFor(input);
    expect(app.accessibility("id:nav-bookshelf")?.label).toBe(books);
    expect(app.accessibility("id:act-manage-subscriptions")?.label).toBe(organize);
    await app.type(input, "timeout");
    await app.waitFor("id:cmd-retry-sources");
    await app.wait(120);
    expect(app.accessibility("id:cmd-scope-local")?.label?.startsWith(local)).toBe(true);
    expect(app.shows("text:" + retry)).toBe(true);
    for (const id of ["command-local-only", "cmd-scope-rss", "cmd-scope-books", "cmd-source-error", "cmd-retry-sources", "command-submit-btn"]) {
      expect(app.layout("id:" + id)?.clipped).toBe(false);
    }
    await app.press("id:cmd-retry-sources");
    await app.waitFor("text:Latent Space Notes");
    await app.waitFor("id:cmd-discover-preview-rss-blog-latent");
    expect(app.shows("text:" + preview)).toBe(true);
    expect(app.shows("text:" + subscribe)).toBe(true);
    await app.press(clear);
    await app.type(input, "https://x.com/karpathy/status/123");
    await app.waitFor("id:cmd-link-single");
    expect(app.shows("text:" + read)).toBe(true);
    expect(app.layout("id:cmd-link-single")?.clipped).toBe(false);
  });
}

test("首字输入、命令和清空保持焦点与搜索位置，回车提示跟随选择", async () => {
  using app = await openSearch();
  const x = app.layout(input)!.x;
  const returnAction = "id:cmd-return-action";
  await app.keyboard.press("enter");
  expect(app.value(input)).toBe(">");
  expect(app.layout(input)!.x).toBe(x);
  await app.keyboard.press("a");
  expect(app.value(input)).toBe(">a");
  await app.press(clear);
  await app.keyboard.press("b");
  expect(app.value(input)).toBe("b");
  await app.clear(input);
  await app.type(input, "信息源");
  await app.waitFor("id:cmd-hit-article-art-1");
  await app.wait(350);
  expect(app.layout(input)!.x).toBe(x);
  expect(app.layout("id:cmd-hit-article-art-1")!.width > app.layout("id:command-surface")!.width * 0.8).toBe(true);
  expect(app.shows(returnAction)).toBe(true);
  expect(app.shows("text:重新搜索")).toBe(true);
  await app.keyboard.press("down");
  expect(app.accessibility("id:cmd-hit-article-art-1")?.selected).toBe(true);
  expect(app.shows("text:打开")).toBe(true);
  await app.keyboard.press("enter");
  await app.waitFor("text:AI 信息源怎么只留高信噪比");
  expect(app.shows(input)).toBe(false);
});

test("中英文命令前缀都能检索到完整节目和精选目录末项", async () => {
  using app = await openSearch({ "test.longCatalog": "1" });
  await app.type(input, "＞城市深读 180");
  await app.waitFor("id:show-test-show-180");
  expect(app.shows("id:cmd-search-discover")).toBe(false);
  await app.press(clear);
  await app.press("id:cmd-browse-commands");
  await app.type(input, "湖畔 180");
  await app.waitFor("id:qm-test-feed-180");
  expect(app.shows("id:cmd-search-discover")).toBe(false);
});

test("命令列表回绕时完整露出远端行，空结果可回到全部操作", async () => {
  using app = await openSearch({ "test.longCatalog": "1" });
  await app.type(input, ">城市深读");
  const first = "id:show-test-show-1";
  const last = "id:show-test-show-180";
  await app.waitFor(first);
  await app.wait(150);
  await app.keyboard.press("up");
  await app.waitFor(last);
  expect(app.accessibility(last)?.selected).toBe(true);
  expect(app.layout(last)?.clipped).toBe(false);
  await app.keyboard.press("down");
  await app.waitFor(first);
  expect(app.accessibility(first)?.selected).toBe(true);
  expect(app.layout(first)?.clipped).toBe(false);
  await app.type(input, "未收录");
  await app.waitFor("id:cmd-reset-commands");
  await app.press("id:cmd-reset-commands");
  await app.waitFor("id:nav-inbox");
  expect(app.value(input)).toBe(">");
});

test("输入法组字不会改变命令选择，预览返回后能继续输入", async () => {
  using app = await openSearch();
  await app.compose(input, "ni");
  await app.keyboard.press("down");
  expect(app.accessibility("id:nav-inbox")?.selected).toBe(false);
  await app.compose(input, "");
  await app.type(input, "karpathy");
  await app.waitFor("id:cmd-discover-preview-soc-x-karpathy");
  await app.press("id:cmd-discover-preview-soc-x-karpathy");
  await app.waitFor("id:discover-preview-panel");
  await app.keyboard.press("escape");
  await app.waitFor(input);
  await app.keyboard.press("x");
  expect(app.value(input)).toBe("karpathyx");
});

test("按原顺序查找订阅，搜索入口保留各自的匹配字段", () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({
    id: String(i), enabled: true, name: "Sip", originalName: "原名", divider: "博客",
    description: "描述", category: "科技", url: "https://example.org/" + i,
  }));
  const found = matchQiaomuSources(rows, "sip", "command", 24);
  expect(found.length).toBe(24);
  expect(found[23]).toBe(rows[23]);
  expect(matchQiaomuSources(rows, "原名", "discover", 12).length).toBe(0);
  expect(matchQiaomuSources(rows, "描述", "command", 24).length).toBe(0);
  expect(matchQiaomuSources(rows, "描述", "browse").length).toBe(2000);
  const urls = indexSubscriptions([...rows, { ...rows[1]!, url: "HTTP://EXAMPLE.ORG/0/" }], r => r.url);
  expect(urls.size).toBe(2000);
  expect(urls.get("example.org/0")).toBe(rows[0]);
});
