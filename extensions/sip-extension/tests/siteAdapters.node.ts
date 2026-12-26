/**
 * [INPUT]: X、微信公众号、知乎的合成网页 DOM Fixture。
 * [OUTPUT]: 验证 siteAdapters 精准提取 X 主帖+连续自回复、还原公众号语义排版、清理知乎直答注入链与赞同数，且均不改动原网页 DOM。
 * [POS]: 站点剪藏适配器离线单测（memory DOM via linkedom）。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { buildCleanBilingualHtml, extractReadingContext } from "../src/lib/bilingualExporter.ts";
import { cleanSiteDocumentTitle } from "../src/lib/siteAdapters/index.ts";
import { clipDocumentToMarkdown } from "../src/lib/standalone/markdownClip.ts";

function setPage(url: string, html: string) {
  const { window, document } = parseHTML(html);
  Object.assign(globalThis, {
    window,
    document,
    location: new URL(url),
    NodeFilter: { SHOW_TEXT: 4 },
  });
  return document;
}

test("X 帖子适配器提取主帖与同作者连续自回复，过滤他人评论/回复框/时长/头像并升级短链", () => {
  const url = "https://x.com/vista8/status/2136348115154481643";
  const doc = setPage(
    url,
    `<html><head><title>(1) X 上的 向阳乔木：“我问 Sip：...” / X</title></head><body><main>
      <article data-testid="tweet">
        <div data-testid="Tweet-User-Avatar"><img src="https://pbs.twimg.com/profile_images/1/avatar.jpg" alt="向阳乔木" /></div>
        <div data-testid="User-Name"><a href="/vista8"><span>向阳乔木</span></a><a href="/vista8"><span>@vista8</span></a></div>
        <div data-testid="tweetText">我问 Sip：“晚点Lastpost最新一期讲了啥？”<br/>录屏演示下新增加的学习 Agent 功能。</div>
        <div data-testid="videoComponent"><video src="blob:https://x.com/abc"></video><span>3:10</span></div>
        <a href="/vista8/status/2136348115154481643"><time datetime="2026-12-24T14:27:00.000Z">下午10:27</time></a>
        <a href="/vista8/status/2136348115154481643/analytics">5,927 查看</a>
        <div role="group"><button>回复</button></div>
      </article>
      <div>发布你的回复</div>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/vista8"><span>向阳乔木</span></a><a href="/vista8"><span>@vista8</span></a></div>
        <div data-testid="tweetText">下载地址 <a href="https://t.co/MRRHsOTxg5">sip.qiaomu.ai</a> 开源地址 <a href="https://t.co/io4l7b1VMZ">github.com/joeseesun/sip</a></div>
        <div data-testid="card.wrapper"><a href="https://t.co/MRRHsOTxg5"><div>Sip 细品</div><div>原生全模态学习工作台</div></a><img src="https://pbs.twimg.com/card_img/1/cover.jpg" width="600" height="314" /></div>
        <a href="/vista8/status/2136349676865794221"><time datetime="2026-12-24T14:33:00.000Z">23小时</time></a>
      </article>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/Pixelxzen"><span>紫苏子ACG</span></a><a href="/Pixelxzen"><span>@Pixelxzen</span></a></div>
        <div data-testid="tweetText">全是黑科技！</div>
        <a href="/Pixelxzen/status/2136474652096835994"><time datetime="2026-12-24T22:00:00.000Z">15小时</time></a>
      </article>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/maoge_ai"><span>猫哥AI</span></a><a href="/maoge_ai"><span>@maoge_ai</span></a></div>
        <div data-testid="tweetText">能一直往回翻吗</div>
        <a href="/maoge_ai/status/2136348408650813766"><time datetime="2026-12-24T14:35:00.000Z">23小时</time></a>
      </article>
      <article data-testid="tweet">
        <div data-testid="User-Name"><a href="/vista8"><span>向阳乔木</span></a><a href="/vista8"><span>@vista8</span></a></div>
        <div data-testid="tweetText">历史的也可以查看</div>
        <a href="/vista8/status/2136348824776196473"><time datetime="2026-12-24T14:40:00.000Z">23小时</time></a>
      </article>
    </main></body></html>`,
  );
  const before = doc.body.innerHTML;
  const saved = buildCleanBilingualHtml("original");

  assert.equal(saved.clipScope, "article");
  assert.equal(saved.siteName, "X");
  assert.equal(saved.author, "向阳乔木 (@vista8)");
  assert.equal(saved.published, "2026-12-24T14:27:00.000Z");
  assert.doesNotMatch(saved.title, /^\(1\)|\/ X$/);
  assert.equal(saved.xThreadReplies?.length, 1);
  assert.equal(saved.xThreadReplies?.[0]?.statusUrl, "https://x.com/vista8/status/2136349676865794221");
  assert.match(saved.html, /https:\/\/sip\.qiaomu\.ai/);
  assert.match(saved.html, /https:\/\/github\.com\/joeseesun\/sip/);
  assert.match(saved.html, /Sip 细品 原生全模态学习工作台/);
  assert.doesNotMatch(saved.html, /Pixelxzen|全是黑科技|猫哥AI|历史的也可以查看|发布你的回复|3:10|5,927|profile_images/);

  const md = clipDocumentToMarkdown({ ...saved, url });
  assert.doesNotMatch(md, /&#10;|Pixelxzen|发布你的回复|3:10/);

  const context = extractReadingContext();
  assert.match(context, /晚点Lastpost/);
  assert.doesNotMatch(context, /全是黑科技|猫哥AI/);

  assert.equal(cleanSiteDocumentTitle(url, "(3) X 上的 向阳乔木：“你好” / X"), "X 上的 向阳乔木：“你好”");
  assert.equal(doc.body.innerHTML, before);
});

test("公众号适配器还原小标题、引用卡片、无行号代码块、图注并清理噪声", () => {
  const url = "https://mp.weixin.qq.com/s/U_BTR92dWuUB_hvVuv_cuw";
  const doc = setPage(
    url,
    `<html><head><title>微信文章</title></head><body>
      <h1 id="activity-name">其实99%的人活在过去</h1>
      <span id="js_name">硅谷AI判断</span>
      <em id="publish_time">2026-12-19 10:30</em>
      <div id="js_content">
        <section style="font-size: 20px; font-weight: bold;"><strong>一、核心判断</strong></section>
        <p>正文&nbsp;第一段，带有零宽字符\u200b。</p>
        <section style="font-size: 17px; font-weight: 700;">1.1 子标题</section>
        <section style="border-left: 3px solid #d97706; padding-left: 12px;">这是一段非常重要的引用卡片内容，需要被还原为标准引用块格式。</section>
        <div class="code-snippet__fix">
          <ul class="code-snippet__line-index"><li>1</li><li>2</li></ul>
          <pre data-lang="ts"><code>const a = 1;</code><code>const b = 2;</code></pre>
        </div>
        <p><img data-src="https://mmbiz.qpic.cn/mmbiz_png/demo/640?wx_fmt=png" src="data:image/svg+xml;utf8,<svg/>" /></p>
        <p style="text-align: center; font-size: 13px;">图 1：AI 能力指数曲线</p>
        <section style="border-top: 1px solid #eee;"></section>
        <section>预览时标签不可点</section>
        <p>阅读原文</p>
      </div>
    </body></html>`,
  );
  const before = doc.body.innerHTML;
  const saved = buildCleanBilingualHtml("original");

  assert.equal(saved.clipScope, "article");
  assert.equal(saved.title, "其实99%的人活在过去");
  assert.equal(saved.author, "硅谷AI判断");
  assert.equal(saved.published, "2026-12-19");
  assert.equal(saved.siteName, "微信公众号");
  assert.match(saved.html, /<h2>一、核心判断<\/h2>/);
  assert.match(saved.html, /<h3>1\.1 子标题<\/h3>/);
  assert.match(saved.html, /<blockquote>这是一段非常重要的引用卡片内容/);
  assert.match(saved.html, /<pre><code class="language-ts">const a = 1;\nconst b = 2;<\/code><\/pre>/);
  assert.doesNotMatch(saved.html, /code-snippet__line-index|<li>1<\/li>/);
  assert.match(saved.html, /src="https:\/\/mmbiz\.qpic\.cn\/mmbiz_png\/demo\/640\?wx_fmt=png"/);
  assert.match(saved.html, /<em>图 1：AI 能力指数曲线<\/em>/);
  assert.match(saved.html, /<hr\s*\/?>/);
  assert.doesNotMatch(saved.html, /预览时标签不可点|阅读原文|\u00a0|\u200b/);
  assert.equal(doc.body.innerHTML, before);
});

test("知乎适配器解开知乎直答注入链、去除赞同数并保留公式和原图", () => {
  const url = "https://zhuanlan.zhihu.com/p/2113265804586260470";
  const doc = setPage(
    url,
    `<html><head><title>@土豆姐Lauren的那些神级提示词 - 知乎</title></head><body>
      <article class="Post-Main">
        <h1 class="Post-Title">@土豆姐Lauren的那些神级提示词</h1>
        <div class="AuthorInfo-name">[[老金带你玩AI]]</div>
        <div class="ContentItem-time">编辑于 2026-12-18 19:11</div>
        <div class="Post-RichTextContainer">
          <div class="Voters">2 人赞同了该文章</div>
          <p>最近 <a href="https://zhida.zhihu.com/search?content_id=289002334&q=土豆姐">土豆姐<svg><path/></svg></a> 发了提示词。</p>
          <p>公式：<img class="ztext-math" data-formula="E=mc^2" src="https://www.zhihu.com/equation?tex=E" /></p>
          <figure><img data-original="https://picx.zhimg.com/v2-demo_r.jpg" src="data:image/svg+xml;utf8,<svg/>" /></figure>
          <a class="LinkCard" href="https://example.com/guide"><div class="LinkCard-title">完整指南</div><div class="LinkCard-desc">描述文字</div></a>
          <div class="Reward">赞赏</div>
        </div>
      </article>
    </body></html>`,
  );
  const before = doc.body.innerHTML;
  const saved = buildCleanBilingualHtml("original");

  assert.equal(saved.clipScope, "article");
  assert.equal(saved.title, "@土豆姐Lauren的那些神级提示词");
  assert.equal(saved.author, "老金带你玩AI");
  assert.equal(saved.published, "2026-12-18");
  assert.equal(saved.siteName, "知乎");
  assert.match(saved.html, /最近 土豆姐 发了提示词/);
  assert.doesNotMatch(saved.html, /zhida\.zhihu\.com|2 人赞同了该文章|赞赏|<svg/);
  assert.match(saved.html, /<code>E=mc\^2<\/code>/);
  assert.match(saved.html, /src="https:\/\/picx\.zhimg\.com\/v2-demo_r\.jpg"/);
  assert.match(saved.html, /<a href="https:\/\/example\.com\/guide">完整指南<\/a>/);
  assert.equal(doc.body.innerHTML, before);
});
