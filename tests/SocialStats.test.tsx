/**
 * [INPUT]: SocialStats.tsx 提供离线隔离窗口与合成数据。
 * [OUTPUT]: 核对自动读画板、按筛选勾选与单项重试。覆盖 Pinterest 范围搜图、图库直达、订阅与账号状态。核对链接原图按栏宽显示，加载时也能进入灯箱。保留非图片链接与小图尺寸。验证图片失败后只重试单张图。验证动态订阅与开关、人物搜索、公众号/RSS 预览单篇直读与返回、跨模态学习统计工作台与热力图当日回放。
 * [POS]: 针对动态订阅、单期预览与学习统计三大特性的端到端无头回归测试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { pinterestPreviewUrl, pinterestSearchUrl } from "../src/components/PinterestSearch";
import { TextView } from "nsh/base";
import { prepareDocumentImages } from "../src/utils/articleImages";
import { classifyClipboardUrl } from "../src/utils/format";
import {
  dedupeSocialSummary,
  extractArticleMediaFlags,
  extractArticleThumbnail,
  extractSocialThumbnail,
  formatDisplaySocialHandle,
  formatLoginLoadError,
  inferSocialAuthPlatform,
  isBenignWebViewError,
  parseSocialMeta,
  prepareSocialArticleView,
  SHOW_XHS_UI_ENTRY,
  stripHtmlImages,
} from "../src/utils/socialMeta";

test("动态三栏精读、长引用折叠、卡片流切换、人物搜索订阅与设置开关", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  // 1. 通过侧栏「全部订阅」进入跨形态聚合流，切到「动态」形态后支持平台筛选与开关「仅原创」
  await app.waitFor("id:sidebar-all-subs");
  await app.press("id:sidebar-all-subs");
  await app.waitFor("id:stream-modality-social");
  await app.press("id:stream-modality-social");
  await app.waitFor("id:article-social-masthead");
  await app.waitFor("id:social-add-btn");
  await app.waitFor("id:stream-filter-btn");
  await app.press("id:stream-filter-btn");
  await app.waitFor("id:social-original-only-btn");
  await app.press("id:social-original-only-btn");
  await app.press("id:social-original-only-btn");
  await app.keyboard.press("escape");
  await app.waitFor("text:熟悉加意外等于惊喜，把短想法沉淀进自己的知识库。");
  await app.waitFor("text:朗读");
  await app.waitFor("text:Aa");
  await app.waitFor("id:social-quote-card");
  await app.waitFor("id:social-quote-toggle");
  await app.press("id:social-quote-toggle");
  await app.waitFor("text:收起引用");
  await app.press("id:social-quote-toggle");
  await app.waitFor("text:引用译文");
  await app.wait(250);

  // 1a. 点击动态配图打开全屏图片灯箱：支持 ← / → / H / L / = / - / 0 / Home / End 快捷键与点击空白遮罩关闭
  await app.waitFor("id:social-image-item >> nth=0");
  await app.press("id:social-image-item >> nth=0");
  await app.waitFor("id:media-lightbox-image");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.waitFor("text:100%");
  await app.keyboard.press("right");
  await app.waitFor("text:图片预览 · 2 / 2");
  await app.keyboard.press("left");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.keyboard.press("l");
  await app.waitFor("text:图片预览 · 2 / 2");
  await app.keyboard.press("h");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.keyboard.press("=");
  await app.waitFor("text:125%");
  await app.keyboard.press("-");
  await app.waitFor("text:100%");
  await app.keyboard.press("=");
  await app.waitFor("text:125%");
  await app.keyboard.press("0");
  await app.waitFor("text:100%");
  await app.keyboard.press("end");
  await app.waitFor("text:图片预览 · 2 / 2");
  await app.keyboard.press("home");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.press("id:media-lightbox-backdrop");
  await app.wait(200);
  expect(app.shows("id:media-lightbox-image")).toBe(false);
  await app.press("id:social-image-item >> nth=0");
  await app.waitFor("id:media-lightbox-image");
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:media-lightbox-image")).toBe(false);

  // 1b. 英文 X 动态自动逐行双语对照、Aa 双语样式（遮罩点击显现）、T 快捷键、行内视频/全屏、外链抓全文阅读与重译按钮
  await app.press("text:OpenAI just released a new reasoning model with native tool execution.");
  await app.waitFor("id:article-bilingual-bar");
  await app.waitFor("id:bilingual-article-body");
  await app.waitFor("text:OpenAI just released a new reasoning model with native tool execution.\nOpenAI 刚刚发布了支持原生工具调用的新推理模型。");
  await app.waitFor("id:social-video-play-btn");
  await app.waitFor("id:social-video-expand-btn");
  await app.wait(150);
  await app.press("id:social-video-expand-btn");
  await app.waitFor("id:media-lightbox-video");
  await app.press("id:media-lightbox-close");
  await app.wait(200);
  expect(app.shows("id:media-lightbox-video")).toBe(false);
  await app.waitFor("id:social-link-reader-btn");
  await app.press("id:bilingual-mode-orig");
  await app.waitFor("id:bilingual-mode-bilingual");
  await app.press("id:bilingual-mode-bilingual");
  await app.waitFor("text:OpenAI just released a new reasoning model with native tool execution.\nOpenAI 刚刚发布了支持原生工具调用的新推理模型。");
  await app.press("text:Aa");
  await app.waitFor("id:aa-bilingual-style-blur");
  await app.press("id:aa-bilingual-style-blur");
  await app.keyboard.press("escape");
  await app.waitFor("id:bilingual-blur-reveal >> nth=0");
  await app.press("id:bilingual-blur-reveal >> nth=0");
  await app.waitFor("text:OpenAI 刚刚发布了支持原生工具调用的新推理模型。");
  await app.press("text:Aa");
  await app.waitFor("id:aa-bilingual-style-subtle");
  await app.press("id:aa-bilingual-style-subtle");
  await app.keyboard.press("escape");
  await app.press("id:bilingual-retranslate-btn");
  await app.waitFor("text:OpenAI just released a new reasoning model with native tool execution.\nOpenAI 刚刚发布了支持原生工具调用的新推理模型。");
  await app.press("id:social-link-reader-btn");
  await app.waitFor("text:这是在线抓取的外链正文全文字段。");

  // 2. 支持一键切到「卡片速览」并查看引用配图灯箱，切回后进入发现页按即刻/人名搜博主
  await app.press("id:social-view-cards-btn");
  await app.waitFor("id:social-stream-view");
  await app.waitFor("id:social-quote-image-item >> nth=0");
  await app.press("id:social-quote-image-item >> nth=0");
  await app.waitFor("id:media-lightbox-image");
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:media-lightbox-image")).toBe(false);
  await app.press("id:social-add-btn");
  await app.waitFor("id:discover-social-tab");
  await app.waitFor("text:雷军");
  await app.press("text:即刻 >> nth=0");
  await app.waitFor("text:瓦恁");
  await app.press("text:全部平台");
  await app.waitFor("id:discover-scope-bar");
  await app.type("id:discover-search-input", "雷军");
  await app.keyboard.press("enter");
  await app.waitFor("text:uid:1749127163");

  // 3. 在设置 → 外观与界面关闭「动态」开关，侧栏动态入口同步隐藏，再开启后恢复
  await app.keyboard.press("mod+,");
  await app.waitFor("id:settings-nav-appearance");
  await app.press("id:settings-nav-appearance");
  await app.press("id:settings-tab-layout");
  await app.waitFor("id:toggle-show-social");
  await app.press("id:toggle-show-social");
  await app.wait(250);
  expect(app.shows("id:sidebar-hn-entry")).toBe(false);
  await app.press("id:toggle-show-social");
  await app.waitFor("id:sidebar-hn-entry");
});

test("公众号与 RSS 预览列表支持点击进入单篇正文阅读，并可返回发现预览", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  await app.waitFor("id:discover-tab-wechat");
  await app.press("id:discover-tab-wechat");
  await app.waitFor("text:向阳乔木推荐看");
  await app.press("text:向阳乔木推荐看");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("id:preview-rss-item-prev-1");

  // 点击单篇预览直接进入正文阅读，点击正文内联图片（含 <a> 包裹的图片）直达全屏灯箱并支持翻页，随后返回发现预览
  await app.press("id:preview-rss-item-prev-1");
  await app.waitFor("id:article-preview-banner");
  await app.waitFor("text:实测跨模态阅读工作流：从播客到书房沉淀");
  await app.waitFor("label:正文架构图");
  await app.press("label:正文架构图");
  await app.waitFor("id:media-lightbox-image");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.waitFor("text:正文架构图");
  await app.keyboard.press("right");
  await app.waitFor("text:图片预览 · 2 / 2");
  await app.waitFor("text:数据对比图");
  await app.keyboard.press("escape");
  await app.wait(200);
  expect(app.shows("id:media-lightbox-image")).toBe(false);
  await app.press("text:← 返回探索发现");
  await app.waitFor("id:discover-preview-panel");
});

test("跨模态学习统计工作台整合全媒介指标、生物钟、成长双标签与点击热力图回放", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("id:sidebar-knowledge-btn");
  await app.press("id:sidebar-knowledge-btn");
  await app.waitFor("id:knowledge-tab-stats");
  await app.press("id:knowledge-tab-stats");
  await app.waitFor("id:stats-view");
  await app.waitFor("text:知识食谱 · 多模态配比");
  await app.waitFor("text:你把时间给了谁");
  await app.waitFor("text:Lex Fridman Podcast");
  await app.waitFor("text:思考，快与慢");
  await app.waitFor("text:你的学习生物钟");
  await app.waitFor("text:夜航者");
  await app.waitFor("text:一年的学习足迹");
  await app.waitFor("text:AI 跨模态学习画像");

  // 切换词汇记忆力标签与时间区间
  await app.press("text:词汇记忆力");
  await app.waitFor("text:近 30 天记住率");
  await app.waitFor("text:91%");
  await app.press("id:stats-range-year");
  await app.waitFor("text:近一年");
});

test("X 免登录预览支持一键登录入口与跳转设置，设置页精简展示小号优先、API 获取链接与熔断重置", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  // 1. 预览 X 账号时显示免登录热门快照提示条、一键登录小号按钮与 API/设置入口
  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  await app.waitFor("id:discover-tab-social");
  await app.press("id:discover-tab-social");
  await app.waitFor("id:discover-view >> text:向阳乔木");
  await app.press("id:discover-view >> text:向阳乔木");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("id:preview-social-notice");
  await app.waitFor("text:免登录热门快照");
  await app.waitFor("id:preview-social-login-btn");

  // 2. 点击「API / 设置」直达设置 → 社交平台 [X] Tab，校验纯净连接状态（不暴露原始 Cookie）、熔断重置与二级折叠（官方 API + 兼容方式）
  await app.press("id:preview-social-config-btn");
  await app.waitFor("id:social-x-cookie-box");
  await app.waitFor("text:已连接");
  expect(app.shows("text:abcd••••9876")).toBe(false);
  await app.waitFor("text:已订阅的 X 博主");
  await app.waitFor("id:social-x-circuit-banner");
  await app.press("id:social-x-circuit-reset");
  await app.wait(250);
  expect(app.shows("id:social-x-circuit-banner")).toBe(false);
  await app.press("id:social-advanced-toggle");
  await app.waitFor("text:官方 X API（OAuth 2.0 · 推荐进阶）");
  await app.press("id:social-x-compat-toggle");
  await app.waitFor("id:social-twitterapi-link");

  // 4. 单博主直接在一级平铺列出，点击后展示矢量平台角标 + 紧凑模式下依然显示缩略图与媒体微标
  await app.waitFor("text:向阳乔木 >> nth=0");
  await app.press("text:向阳乔木 >> nth=0");
  await app.waitFor("id:stream-single-author-badge");
  await app.waitFor("id:stream-entry-thumb");
  await app.press("id:stream-options");
  await app.waitFor("text:紧凑");
  await app.press("text:紧凑");
  await app.wait(150);
  expect(app.shows("id:stream-entry-thumb")).toBe(true);
});

test("inferSocialAuthPlatform 准确识别即刻/微博/X 鉴权与读取失败信号", () => {
  expect(inferSocialAuthPlatform("无法读取该即刻主页（m.okjike.com 返回 HTTP 404）")).toBe("jike");
  expect(inferSocialAuthPlatform("微博暂未返回用户数据（可能需要填写微博 Cookie）")).toBe("weibo");
  expect(inferSocialAuthPlatform("未能从 X 拉取书签（可能登录态已过期）")).toBe("x");
  expect(inferSocialAuthPlatform("无法读取该知乎主页（需要知乎登录态）")).toBe("zhihu");
  expect(inferSocialAuthPlatform("404 Not Found", "https://web.okjike.com/u/123")).toBe("jike");
  expect(
    inferSocialAuthPlatform(
      "需要扫码登录小红书才能读取该笔记（小红书限制未登录访问）",
      "https://www.xiaohongshu.com/explore/6b1fa1a5000000000d0396d5"
    )
  ).toBe("xiaohongshu");
  expect(SHOW_XHS_UI_ENTRY).toBe(false);
  expect(
    inferSocialAuthPlatform(
      "该 X 账号 @orangebook_ 不存在或已改名（账号本身不可用）",
      "https://x.com/orangebook_"
    )
  ).toBeNull();
  expect(
    inferSocialAuthPlatform(
      "该 X 账号 @justinsaas 暂无公开推文（可能已改名或停更，账号本身不可用）",
      "https://x.com/justinsaas"
    )
  ).toBeNull();
  expect(
    inferSocialAuthPlatform(
      "该 X 账号 @private_user 已设为私密保护，无法读取公开推文（账号本身不可用）",
      "https://x.com/private_user"
    )
  ).toBeNull();
  expect(
    inferSocialAuthPlatform(
      "X Cookie 安全熔断中（剩余约 12 分钟）：HTTP 429",
      "https://x.com/example"
    )
  ).toBeNull();
  expect(inferSocialAuthPlatform("RSS 解析超时", "https://example.com/feed.xml")).toBeNull();
});

test("classifyClipboardUrl 准确区分单篇直读与博主/社区/仓库主页", () => {
  expect(classifyClipboardUrl("https://www.zhihu.com/question/12345/answer/67890")?.kind).toBe("single_post");
  expect(classifyClipboardUrl("https://www.xiaohongshu.com/explore/674ab1234")?.kind).toBe("single_post");
  expect(
    classifyClipboardUrl(
      "分享小红书笔记 https://www.xiaohongshu.com/explore/6b1fa1a5000000000d0396d5？xsec_token=ABC&xsec_source=pc_feed"
    )?.url
  ).toBe("https://www.xiaohongshu.com/explore/6b1fa1a5000000000d0396d5?xsec_token=ABC&xsec_source=pc_feed");
  expect(classifyClipboardUrl("https://www.reddit.com/r/LocalLLaMA/comments/abc/title")?.kind).toBe("single_post");
  expect(classifyClipboardUrl("https://www.reddit.com/r/LocalLLaMA")?.kind).toBe("social_profile");
  expect(classifyClipboardUrl("https://github.com/anthropics/claude-code")?.kind).toBe("social_profile");
  const jikeTopic = classifyClipboardUrl("https://web.okjike.com/topic/5be41ae2a666f100171b2429");
  expect(jikeTopic?.kind).toBe("social_profile");
  expect(jikeTopic?.platform).toBe("jike");
  expect(jikeTopic?.label).toBe("即刻圈子");
  expect(classifyClipboardUrl("not a url")).toBeNull();
});

test("extractArticleThumbnail 与 extractArticleMediaFlags 支持 HTML 首图兜底、引用视频与多媒体微标统计", () => {
  const base = {
    id: "art-1",
    sourceId: "feed-1",
    sourceName: "歸藏",
    origin: "social" as const,
    title: "测试动态",
    summary: "测试正文",
    link: "https://x.com/op7418/status/1",
    image: null,
    audioUrl: null,
    videoUrl: null,
    published: "2026-12-14T10:00:00Z",
    publishedTs: 1797242400000,
    contentHtml: '<p>正文</p><img src="https://example.com/pic1.jpg" /><img src="https://example.com/pixel.svg" />',
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    socialMetaJson: null,
  };

  // 1. HTML 正文首图兜底（即使 art.image 和 meta.images 均为空）
  const htmlThumb = extractArticleThumbnail(base, null);
  expect(htmlThumb?.url).toBe("https://example.com/pic1.jpg");
  expect(htmlThumb?.kind).toBe("image");

  // 2. 多图社交动态：显示 +extraCount 与 imageCount
  const multiMeta = parseSocialMeta(
    JSON.stringify({
      platform: "x",
      author: "歸藏",
      images: ["https://pbs.twimg.com/a.jpg", "https://pbs.twimg.com/b.jpg", "https://pbs.twimg.com/c.jpg"],
      links: [{ domain: "github.com", url: "https://github.com/a/b" }],
    })
  );
  const multiThumb = extractSocialThumbnail(base, multiMeta);
  expect(multiThumb?.extraCount).toBe(2);
  const multiFlags = extractArticleMediaFlags(base, multiMeta);
  expect(multiFlags.imageCount).toBe(3);
  expect(multiFlags.hasLink).toBe(true);
  expect(multiFlags.hasVideo).toBe(false);

  // 3. 引用贴内含视频封面时仍提炼 quoted 缩略图与视频时长微标
  const quotedVideoMeta = parseSocialMeta(
    JSON.stringify({
      platform: "x",
      author: "歸藏",
      quoted: {
        author: "OpenAI",
        text: "Video demo",
        images: [],
        video: {
          url: "https://video.twimg.com/clip.mp4",
          poster: "https://pbs.twimg.com/poster.jpg",
          durationMs: 42000,
        },
      },
    })
  );
  const qThumb = extractArticleThumbnail(base, quotedVideoMeta);
  expect(qThumb?.kind).toBe("quoted");
  expect(qThumb?.url).toBe("https://pbs.twimg.com/poster.jpg");
  const qFlags = extractArticleMediaFlags(base, quotedVideoMeta);
  expect(qFlags.hasVideo).toBe(true);
  expect(qFlags.videoDurationMs).toBe(42000);
  expect(qFlags.hasQuoted).toBe(true);
});

test("X 书签剔除「X 配图」<img> 文本占位，并由结构化 socialMeta 与 AdaptiveMediaGrid 展示配图", () => {
  const xArt = {
    id: "x:2001",
    sourceId: "x_account:vista8",
    sourceName: "X 书签",
    origin: "x_bookmark" as const,
    title: "大一统阅读器 Sip 开发进度 80%",
    summary: "1. RSS 2. 播客",
    link: "https://x.com/vista8/status/2001",
    image: "https://pbs.twimg.com/media/one.jpg",
    audioUrl: null,
    videoUrl: null,
    published: null,
    publishedTs: 1797242400000,
    contentHtml:
      '<div class="x-bookmark-body">\n<p><strong>X 作者</strong></p>\n<p>大一统阅读器 Sip 开发进度 80%</p>\n<p><img src="https://pbs.twimg.com/media/one.jpg" alt="X 配图" /></p>\n<p><img src="https://pbs.twimg.com/media/two.jpg" alt="X 配图" /></p>\n</div>',
    isRead: false,
    isBookmarked: false,
    hasRewrite: false,
    hasTranslation: false,
    socialMetaJson: JSON.stringify({
      platform: "x",
      author: "X 书签",
      handle: "",
      avatar: null,
      images: [
        "https://pbs.twimg.com/media/one.jpg",
        "https://pbs.twimg.com/media/two.jpg",
      ],
    }),
  };

  expect(stripHtmlImages(xArt.contentHtml!).includes("X 配图")).toBe(false);
  const meta = parseSocialMeta(xArt.socialMetaJson);
  expect(meta?.images.length).toBe(2);
  const prepared = prepareSocialArticleView(xArt, meta, xArt.title);
  expect(prepared.bodyForTextView.includes("X 配图")).toBe(false);
  expect(prepared.bodyForTextView.includes("<strong>X 作者</strong>")).toBe(false);
  expect(prepared.bodyForTextView.includes("大一统阅读器 Sip 开发进度 80%")).toBe(true);
});

test("发现页即刻 Tab 展示登录引导，登录后可打开关注列表弹窗批量导入即友与圈子", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  await app.waitFor("id:discover-tab-social");
  await app.press("id:discover-tab-social");

  // 1. 未登录即刻时，切换到「即刻」平台呈现登录引导横幅
  await app.waitFor("text:即刻 >> nth=0");
  await app.press("text:即刻 >> nth=0");
  await app.waitFor("id:discover-jike-login-banner");
  await app.waitFor("id:discover-jike-login-btn");

  // 2. 点击登录按钮弹出 SocialLoginDialog，触发登录捕获后刷新为已登录导入横幅
  await app.press("id:discover-jike-login-btn");
  await app.waitFor("id:social-login-dialog");
  await app.press("id:social-login-capture-btn");
  await app.waitFor("id:discover-jike-connected-bar");
  await app.waitFor("id:discover-jike-import-btn");

  // 3. 打开即刻关注与圈子导入弹窗，切换 Tab、勾选条目并批量导入
  await app.press("id:discover-jike-import-btn");
  await app.waitFor("id:jike-follows-dialog");
  await app.waitFor("text:歸藏");
  await app.press("id:jike-follow-row-jike:user:guizang-uuid");
  await app.press("id:jike-follows-tab-topics");
  await app.waitFor("text:AI 探索者");
  await app.press("id:jike-follow-row-jike:topic:topic-ai-1");
  await app.waitFor("text:导入所选 (2)");
  await app.press("id:jike-follows-import-submit");
  await app.waitFor("text:已导入 2 个即刻订阅");
});

test("formatDisplaySocialHandle 与 dedupeSocialSummary 自动隐藏内部 UID 并去重短博摘要", () => {
  expect(formatDisplaySocialHandle("uid:1288345514", "李诞")).toBe("");
  expect(formatDisplaySocialHandle("UID:998877", "微博博主")).toBe("");
  expect(formatDisplaySocialHandle("1749127163", "雷军")).toBe("");
  expect(formatDisplaySocialHandle("82D23B32-CF36-4120-A123-456789ABCDEF", "瓦恁")).toBe("");
  expect(formatDisplaySocialHandle("@vista8", "向阳乔木")).toBe("@vista8");
  expect(formatDisplaySocialHandle("simonw.bsky.social", "Simon Willison")).toBe("simonw.bsky.social");
  expect(formatDisplaySocialHandle("李诞", "李诞")).toBe("");
  expect(formatDisplaySocialHandle("@李诞", "李诞")).toBe("");

  expect(
    dedupeSocialSummary(
      "#喜人奇妙夜3开播# 这群小少年的出租屋有点说法，我是真想去参观参观 #...",
      "#喜人奇妙夜3开播# 这群小少年的出租屋有点说法，我是真想去参观参观 #喜人奇妙夜#",
    ),
  ).toBe("");
  expect(
    dedupeSocialSummary(
      "#微博声浪计划#",
      "#微博声浪计划#\n这期播客的嘉宾是大暄哥，一名争议解决律师。",
    ),
  ).toBe("这期播客的嘉宾是大暄哥，一名争议解决律师。");
  expect(
    dedupeSocialSummary(
      "AI Coding 的真正壁垒",
      "模型能力趋同之后，产品体验与工作流打磨才是决定性优势。",
    ),
  ).toBe("模型能力趋同之后，产品体验与工作流打磨才是决定性优势。");
});

test("prepareDocumentImages 归一化相对与防盗链图片、解包独立图片链接并跳过跟踪像素与徽标", () => {
  const html = [
    '<p><a href="https://example.com/posts/hero-full.png"><img src="/assets/hero.png" alt="正文架构图" /></a></p>',
    '<p><img src="//cdn.example.com/chart.webp" alt="image" /></p>',
    '<p><img src="https://example.com/pixel.gif" width="1" height="1" alt="tracker" /></p>',
    '<p><a href="https://github.com/org/repo"><img src="https://img.shields.io/badge/build-passing-green.svg" alt="build" /></a></p>',
    '<p>查看 <a href="https://example.com/docs">文档<img src="https://example.com/inline-icon.png" width="16" height="16" alt="icon" /></a></p>',
  ].join("");

  const parsed = TextView.parseHtml(html);
  const prepared = prepareDocumentImages(parsed, { baseUrl: "https://example.com/articles/1" });

  expect(prepared.images.length).toBe(2);
  expect(prepared.images[0].src).toBe("https://example.com/posts/hero-full.png");
  expect(prepared.images[0].caption).toBe("正文架构图");
  expect(prepared.images[1].src).toBe("https://cdn.example.com/chart.webp");
  // Generic alt="image" is filtered out
  expect(prepared.images[1].caption).toBeNull();

  // First paragraph's link-wrapped standalone image is unwrapped directly into an image node
  const p0 = prepared.doc.blocks[0];
  expect(p0.type).toBe("paragraph");
  if (p0.type === "paragraph") {
    expect(p0.content[0].type).toBe("image");
  }

  // GitHub badge link remains a link (not unwrapped)
  const p3 = prepared.doc.blocks[3];
  expect(p3.type).toBe("paragraph");
  if (p3.type === "paragraph") {
    expect(p3.content[0].type).toBe("link");
  }
});

test("RSS 和剪藏提升链接缩略图，保留普通链接、装饰图和有意缩小的图", () => {
  const baseUrl = "https://fixture.invalid/read/article";
  const full = "https://fixture.invalid/read/figure.png?size=1200";
  const thumbnail = "https://fixture.invalid/read/thumb.png";
  for (const doc of [
    TextView.parseHtml('<p><a href="figure.png?size=1200"><img src="thumb.png" width="120" height="80" alt="Map" /></a></p>'),
    TextView.parse('[![Map](thumb.png)](figure.png?size=1200)'),
  ]) {
    const prepared = prepareDocumentImages(doc, { baseUrl });
    const block = prepared.doc.blocks[0];
    expect(block).toMatchObject({ type: "paragraph", content: [{ type: "image", src: full, alt: "Map" }] });
    if (block.type === "paragraph" && block.content[0].type === "image") {
      expect(block.content[0].width).toBe("100%");
      expect(block.content[0].height).toBeUndefined();
    }
    expect(prepared.images).toEqual([{ src: full, caption: "Map", thumbnailSources: [thumbnail] }]);
  }

  const ordinary = TextView.parseHtml([
    '<p><a href="/another-article"><img src="/diagram.png" width="160" height="120" alt="Diagram" /></a></p>',
    '<p><a href="/redirect?target=/figure.png"><img src="/redirect-preview.png" alt="Preview" /></a></p>',
    '<p><a href="/figure.png"><img src="/icon.png" width="16" height="16" alt="Icon" /></a></p>',
    '<p><a href="/ads/tracking.png"><img src="/preview.png" alt="Preview" /></a></p>',
    '<p><img src="/small.png" width="160" height="120" alt="Sketch" /></p>',
    '<p><a href="/small.png"><img src="/small.png" width="160" height="120" alt="Sketch" /></a></p>',
    '<p><a href="/figure.png">Read the report</a></p>',
  ].join(""));
  const prepared = prepareDocumentImages(ordinary, { baseUrl });
  for (const index of [0, 1, 2, 3, 6]) {
    expect(prepared.doc.blocks[index]).toMatchObject({ type: "paragraph", content: [{ type: "link" }] });
  }
  for (const index of [4, 5]) {
    expect(prepared.doc.blocks[index]).toMatchObject({
      type: "paragraph", content: [{ type: "image", width: 160, height: 120 }],
    });
  }
  expect(prepared.images.map((image) => image.src)).not.toContain("https://fixture.invalid/ads/tracking.png");
  expect(prepared.images.map((image) => image.src)).not.toContain("https://fixture.invalid/icon.png");
});

test("prepareDocumentImages 拆分图文混排段落并移除固定宽高，避免文章配图超宽裁切或缩成行内小图", () => {
  const html = [
    '<p><strong>OpenMono：一个清新的编程字体</strong><br><a href="https://openmono.com/">https://openmono.com/</a><br>这个字体应该有不少程序员喜欢。<br><img src="https://cdn.example.com/openmono.png" width="800" /></p>',
    '<p><img src="https://cdn.example.com/wide.jpg" width="1456" height="900" /></p>',
    '<p><img src="https://cdn.example.com/a.jpg" width="800" /><img src="https://cdn.example.com/b.jpg" width="800" /></p>',
    '<p><span style="color:#4a4a45;">微信正文<br><img src="https://cdn.example.com/wx.png" width="1080" height="720" /></span></p>',
  ].join("");

  const parsed = TextView.parseHtml(html);
  const prepared = prepareDocumentImages(parsed, { baseUrl: "https://example.com/" });

  // 1) Mixed text + <br> + <img width="800"> splits into text paragraph + standalone responsive image paragraph
  expect(prepared.doc.blocks.length).toBe(7);

  const b0 = prepared.doc.blocks[0];
  expect(b0.type).toBe("paragraph");
  if (b0.type === "paragraph") {
    // Trailing <br> before the extracted image is trimmed
    expect(b0.content[b0.content.length - 1].type).not.toBe("break");
    expect(b0.content.some((n) => n.type === "image")).toBe(false);
  }

  const b1 = prepared.doc.blocks[1];
  expect(b1.type).toBe("paragraph");
  if (b1.type === "paragraph") {
    expect(b1.content.length).toBe(1);
    expect(b1.content[0].type).toBe("image");
    if (b1.content[0].type === "image") {
      expect(b1.content[0].src).toBe("https://cdn.example.com/openmono.png");
      expect(b1.content[0].width).toBeUndefined();
      expect(b1.content[0].height).toBeUndefined();
    }
  }

  // 2) Standalone image with explicit width/height strips both so TextView scales naturally to content box width
  const b2 = prepared.doc.blocks[2];
  expect(b2.type).toBe("paragraph");
  if (b2.type === "paragraph" && b2.content[0].type === "image") {
    expect(b2.content[0].width).toBeUndefined();
    expect(b2.content[0].height).toBeUndefined();
  }

  // 3) Two images in one paragraph split into two standalone image paragraphs
  expect(prepared.doc.blocks[3].type).toBe("paragraph");
  expect(prepared.doc.blocks[4].type).toBe("paragraph");

  // 4) Span-wrapped text + image splits into text paragraph + standalone image paragraph
  const b5 = prepared.doc.blocks[5];
  const b6 = prepared.doc.blocks[6];
  expect(b5.type).toBe("paragraph");
  expect(b6.type).toBe("paragraph");
  if (b6.type === "paragraph" && b6.content[0].type === "image") {
    expect(b6.content[0].src).toBe("https://cdn.example.com/wx.png");
    expect(b6.content[0].width).toBeUndefined();
    expect(b6.content[0].height).toBeUndefined();
  }

  // All 5 content images collected in reading order for MediaLightbox
  expect(prepared.images.map((i) => i.src)).toEqual([
    "https://cdn.example.com/openmono.png",
    "https://cdn.example.com/wide.jpg",
    "https://cdn.example.com/a.jpg",
    "https://cdn.example.com/b.jpg",
    "https://cdn.example.com/wx.png",
  ]);
});

test("isBenignWebViewError 与 formatLoginLoadError 过滤重定向取消并说明系统代理要求", () => {
  expect(isBenignWebViewError("NSURLErrorDomain error -999", "-999")).toBe(true);
  expect(isBenignWebViewError("Frame load interrupted")).toBe(true);
  expect(isBenignWebViewError("The operation was cancelled.")).toBe(true);
  expect(isBenignWebViewError("ERR_ABORTED")).toBe(true);
  expect(isBenignWebViewError("The connection was aborted.")).toBe(false);
  expect(isBenignWebViewError("The request timed out.")).toBe(false);

  const abortedMsg = formatLoginLoadError("The connection was aborted.", "X");
  expect(abortedMsg).toContain("X");
  expect(abortedMsg).toContain("系统代理");
  expect(abortedMsg).toContain("TUN");
  expect(abortedMsg).toContain("改用浏览器凭证");

  const timeoutMsg = formatLoginLoadError("The request timed out.", "YouTube");
  expect(timeoutMsg).toContain("YouTube");
  expect(timeoutMsg).toContain("超时");
});

test("X 登录弹窗支持独立窗口提示并可切换至浏览器凭证模式保存", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);

  await app.waitFor("text:探索发现");
  await app.press("text:探索发现");
  await app.waitFor("id:discover-tab-social");
  await app.press("id:discover-tab-social");
  await app.waitFor("id:discover-view >> text:向阳乔木");
  await app.press("id:discover-view >> text:向阳乔木");
  await app.waitFor("id:discover-preview-panel");
  await app.waitFor("id:preview-social-login-btn");
  await app.press("id:preview-social-login-btn");
  await app.waitFor("id:social-login-dialog");
  await app.waitFor("text:已在独立窗口打开 X 登录页");
  await app.waitFor("id:social-login-native-manual-btn");

  await app.press("id:social-login-native-manual-btn");
  await app.waitFor("id:social-login-manual-view");
  await app.type("id:social-login-manual-cookie", "auth_token=manual_test_token_123456");
  await app.press("id:social-login-manual-save");
  await app.waitFor("text:已保存 X 登录凭证，实时时间线与书签已就绪");
});

test("单张图片失败后提供重试，保留相邻图片和当前阅读位置", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN", clock: {} });
  await app.setViewport(980, 640);
  await app.failImages("https://cdn.bsky.app/*/bafkreidemo@jpeg");
  await app.waitFor("id:sidebar-all-subs");
  await app.press("id:sidebar-all-subs");
  await app.waitFor("id:stream-modality-social");
  await app.press("id:stream-modality-social");
  await app.waitFor("id:gallery-unavailable-0");
  expect(app.shows("id:gallery-unavailable-1")).toBe(false);
  const first = "id:social-image-item >> nth=0";
  const other = "id:social-image-item >> nth=1";
  const position = app.layout(other);
  await app.press(first);
  await app.waitFor("id:gallery-unavailable-0");
  expect(app.layout(other)?.y).toBe(position?.y);
  expect(app.shows("id:media-lightbox-image")).toBe(false);
  await app.press(other);
  await app.waitFor("text:图片预览 · 2 / 2");
});

test("Pinterest 公开画板与账号窗口各自独立", async () => {
  expect(classifyClipboardUrl("https://www.pinterest.com/joe/摄影/")?.platform).toBe("pinterest");
  expect(classifyClipboardUrl("https://pinterest.com/pin/123/")).toBeNull();
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);
  await app.press("text:探索发现");
  await app.press("id:discover-tab-social");
  await app.press("id:discover-platform-pinterest");
  await app.waitFor("text:500px · 2");
  await app.press("id:pinterest-image-0");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.keyboard.press("right");
  await app.waitFor("text:打开 Pinterest 原帖");
  await app.waitFor("text:图片预览 · 2 / 2");
  await app.press("id:media-lightbox-close");
  await app.press("id:pinterest-food");
  await app.waitFor("id:pinterest-retry");
  expect(app.shows("id:pinterest-image-0")).toBe(false);
  await app.press("id:pinterest-craft");
  await app.waitFor("text:这个来源还没有可显示的公开图片。");
  await app.press("id:pinterest-photo");
  await app.press("id:pinterest-follow");
  await app.waitFor("id:pinterest-follow >> text:已订阅");
  await app.type("id:discover-search-input", "https://www.pinterest.com/example/board/");
  await app.press("id:discover-link-preview-btn");
  await app.waitFor("text:Studio · 2");
  await app.press("id:discover-social-settings");
  await app.waitFor("id:settings-tab-pinterest");
  await app.press("id:pinterest-login");
  await app.press("id:pinterest-check");
  await app.waitFor("id:pinterest-session");
  await app.press("id:pinterest-open-gallery");
  await app.waitFor("text:精选图库");
  await app.waitFor("id:discover-scope-bar >> text:Pinterest");
  await app.waitFor("text:我的 Pinterest");
  await app.waitFor("id:pinterest-image-0");
  await app.press("id:discover-social-settings");
  await app.waitFor("id:pinterest-logout");
  await app.press("id:pinterest-logout");
  await app.waitFor("text:登录 Pinterest");
  expect(app.shows("id:pinterest-session")).toBe(false);
});

test("Pinterest 原生搜图、搜作者直接关注与搜画板可从菜单、图库和前缀进入", async () => {
  expect(pinterestSearchUrl("@500px", "users")).toBe("https://www.pinterest.com/search/users/?q=500px");
  expect(pinterestSearchUrl("a+b", "boards")).toBe("https://www.pinterest.com/search/boards/?q=a%2Bb");
  expect(pinterestPreviewUrl("https://www.pinterest.com/joe/摄影/?ref=x")).toBe("https://www.pinterest.com/joe/摄影/");
  expect(pinterestPreviewUrl("https://www.pinterest.com/joe/_created/")).toBe("https://www.pinterest.com/joe/");
  expect(pinterestPreviewUrl("https://www.pinterest.com/joe/_saved/")).toBe("");
  expect(pinterestPreviewUrl("https://www.pinterest.com/search/users/?q=joe")).toBe("");
  expect(pinterestPreviewUrl("https://www.pinterest.com.example.org/joe/")).toBe("");
  expect(pinterestSearchUrl("  雪 山&湖#1  ")).toBe("https://www.pinterest.com/search/pins/?q=%E9%9B%AA%20%E5%B1%B1%26%E6%B9%96%231");
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1080, 680);
  await app.press("text:探索发现");
  await app.press("id:discover-tab-pinterest");
  await app.waitFor("text:精选图库");
  await app.waitFor("id:discover-scope-bar >> text:Pinterest");
  await app.press("id:discover-tab-overview");
  await app.waitFor("id:discover-scope-bar >> text:全部");
  await app.press("id:discover-scope-bar");
  await app.press("id:discover-scope-pinterest");
  await app.waitFor("id:pinterest-gallery");
  await app.press("id:pinterest-art");
  await app.waitFor("text:Studio · 2");
  await app.type("id:discover-search-input", "雪山");
  await app.press("id:discover-submit");
  await app.waitFor("id:pinterest-results");
  await app.waitFor("text:Pinterest · 雪山 · 2");
  expect(app.shows("id:discover-search-results")).toBe(false);
  // 原生图片瀑布流点击打开大图灯箱 + 分页加载更多
  await app.waitFor("id:pinterest-pin-0");
  await app.press("id:pinterest-pin-0");
  await app.waitFor("text:图片预览 · 1 / 2");
  await app.press("id:media-lightbox-close");
  await app.press("id:pinterest-load-more");
  await app.waitFor("text:雪山 续页图片");
  // 原生作者卡片支持直接关注与预览
  await app.press("id:pinterest-kind-users");
  await app.waitFor("id:pinterest-user-0");
  await app.waitFor("text:500px 精选摄影");
  await app.press("id:pinterest-user-follow-0");
  await app.waitFor("id:pinterest-user-follow-0 >> text:已订阅");
  // 原生画板卡片支持直接订阅
  await app.press("id:pinterest-kind-boards");
  await app.waitFor("id:pinterest-board-result-0");
  await app.waitFor("text:雪山 建筑灵感");
  await app.press("id:pinterest-board-follow-0");
  await app.waitFor("id:pinterest-board-follow-0 >> text:已订阅");
  // 返回图库 + @用户名自动切作者tab
  await app.press("id:pinterest-return");
  await app.waitFor("text:Studio · 2");
  await app.type("id:discover-search-input", "@500px");
  await app.waitFor("text:Pinterest · @500px · 1");
  await app.waitFor("id:pinterest-user-0");
  expect(app.shows("id:discover-link-preview-btn")).toBe(false);
  await app.press("id:discover-search-clear");
  await app.press("id:discover-tab-social");
  await app.press("id:discover-platform-pinterest");
  await app.waitFor("id:discover-scope-bar >> text:Pinterest");
  await app.type("id:discover-search-input", "海边");
  await app.waitFor("text:Pinterest · 海边 · 2");
  await app.press("id:discover-scope-bar");
  await app.press("id:discover-scope-all");
  await app.waitFor("id:discover-search-results");
  expect(app.shows("id:pinterest-results")).toBe(false);
  await app.press("id:discover-search-clear");
  await app.type("id:discover-search-input", "pin: 湖泊");
  await app.waitFor("text:Pinterest · 湖泊 · 2");
  await app.press("id:discover-search-clear");
  await app.waitFor("id:pinterest-gallery");
});

test("Pinterest 登录自动读关注与画板，双栏跨页勾选并保留失败选择", async () => {
  using app = await open("./SocialStats.tsx", { locale: "zh-CN" });
  await app.setViewport(1380, 860);
  await app.press("text:探索发现");
  await app.press("id:discover-tab-pinterest");
  expect(app.shows("id:pinterest-import-boards")).toBe(false);
  await app.press("id:pinterest-login");
  await app.waitFor("text:导入关注与画板 (4)", { timeout: 6000 });
  await app.press("id:pinterest-import-boards");
  // 有关注作者时默认进入关注 tab，勾选后切到画板 tab 保持跨栏勾选
  await app.waitFor("id:pinterest-following-0");
  await app.waitFor("text:设计工作室 Studio");
  expect(app.accessibility("id:pinterest-sync")?.disabled).toBe(true);
  await app.press("id:pinterest-following-0");
  await app.waitFor("text:同步所选 (1)");
  await app.press("id:pinterest-import-tab-boards");
  await app.waitFor("text:现代设计");
  await app.press("id:pinterest-board-0");
  await app.waitFor("text:同步所选 (2)");
  await app.press("id:pinterest-dismiss");
  await app.press("id:pinterest-import-boards");
  await app.waitFor("text:同步所选 (0)");
  await app.press("id:pinterest-import-tab-boards");
  await app.type("id:pinterest-filter", "山间");
  await app.press("id:pinterest-select-visible");
  await app.waitFor("text:同步所选 (2)");
  await app.press("id:pinterest-sync");
  await app.waitFor("text:已同步 1 项 · 1 个未成功，已保留勾选");
  await app.waitFor("text:同步所选 (1)");
  expect(app.accessibility("id:pinterest-board-0")?.disabled).toBe(true);
  expect(app.accessibility("id:pinterest-board-2")?.disabled).toBe(false);
  await app.press("id:pinterest-sync");
  await app.waitFor("text:已同步 1 项");
  expect(app.accessibility("id:pinterest-sync")?.disabled).toBe(true);
  await app.press("id:pinterest-refresh-boards");
  await app.waitFor("text:未能读取关注与画板。请在「我的 Pinterest」确认登录，再点刷新。");
  await app.press("id:pinterest-refresh-boards");
  await app.waitFor("id:pinterest-import-tab-boards");
  await app.press("id:pinterest-import-tab-boards");
  await app.waitFor("text:现代设计");
  await app.press("id:pinterest-select-visible");
  await app.waitFor("text:同步所选 (1)");
  await app.press("id:pinterest-dismiss");
  await app.waitFor("text:山间木屋");
  await app.waitFor("text:山间森林");
  expect(app.shows("text:现代设计")).toBe(false);
  await app.press("id:discover-social-settings");
  await app.waitFor("id:pinterest-import-boards");
  expect(app.shows("text:还没有订阅 Pinterest")).toBe(false);
  await app.press("id:pinterest-logout");
  await app.waitFor("text:登录 Pinterest");
  expect(app.shows("id:pinterest-import-boards")).toBe(false);
});
