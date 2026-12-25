/**
 * [INPUT]: 合成网页、原文定位、清理与剪藏导出。
 * [OUTPUT]: 验证公式去重、整页代码、正文范围、发布时间、署名和重复选文、路径大小写、保留链接、译文与原文隔离。
 * [POS]: 浏览器真实交互回归的快速补充。只用内存 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { buildCleanBilingualHtml, extractReadingContext } from "../src/lib/bilingualExporter.ts";
import { findQuoteRangeInText, extractSentenceAround } from "../src/lib/selectionAnchor.ts";
import { makeHighlightExternalId } from "../src/lib/selectionPopover.ts";

function fixture() {
  const { window, document } = parseHTML(
    '<html><head><title>Reading Notes</title><meta name="author" content="Ada"/></head><body>' +
    '<aside><article>Recent news</article></aside><main>' +
    '<article>Preview</article><article><header><h1>The claim</h1></header>' +
    '<p data-sip-translated="yes" data-sip-ready="1"><span class="sip-ext-orig">An <a href="../source">original</a> sentence.</span>' +
    '<span class="sip-ext-tr">一个译文。</span></p>' +
    '<p>The evidence.<span class="sip-ext-tr" data-sip-error="1"><button>重试本段</button></span></p>' +
    '<img data-src="/figure.jpg" alt="A chart"><div class="sip-ext-root">悬浮提示</div>' +
    '<nav>Comments</nav><button hidden>Sign in</button></article></main></body></html>',
  );
  Object.assign(globalThis, { window, document, location: new URL("https://reading.example.org/docs/item"), NodeFilter: { SHOW_TEXT: 4 } });
  return document;
}

test("第二处相同引文保留原文的精确范围，空格和正则标点不破坏定位", () => {
  const quote = "change (A+B)?";
  const raw = "First change (A+B)? No. Then change \n  (A+B)? Yes.";
  const hit = findQuoteRangeInText(raw, quote, "Then ", " Yes.")!;
  assert.equal(hit.start, raw.lastIndexOf("change"));
  assert.equal(raw.slice(hit.start, hit.end), "change \n  (A+B)?");
  assert.equal(extractSentenceAround(raw, hit.start, hit.end), "Then change (A+B)? Yes.");
  assert.equal(findQuoteRangeInText(raw, "     "), null);
  assert.equal(findQuoteRangeInText(raw, "moved"), null);
});

test("划线编号忽略网页锚点，同时区分不同段落、大小写路径和字幕时间", () => {
  const url = "https://example.org/Topic";
  const id = makeHighlightExternalId(url, "in  context", "the ", " today");
  assert.equal(id, makeHighlightExternalId(url + "#two", "in context", "the ", " today"));
  assert.notEqual(id, makeHighlightExternalId(url.toLowerCase(), "in context", "the ", " today"));
  assert.notEqual(id, makeHighlightExternalId(url, "in context", "a ", " today"));
  assert.notEqual(makeHighlightExternalId(url, "same", "", "", 0), makeHighlightExternalId(url, "same", "", "", 13));
});

test("仅译文模式也只剪藏原文，保留链接与延迟图片，不改动阅读现场", () => {
  const doc = fixture();
  const before = doc.body.innerHTML;
  const saved = buildCleanBilingualHtml("original");
  assert.equal(saved.author, "");
  assert.equal(saved.title, "The claim");
  assert.match(saved.html, /https:\/\/reading.example.org\/source/);
  assert.match(saved.html, /src="https:\/\/reading.example.org\/figure.jpg"/);
  assert.doesNotMatch(saved.html, /译文|重试|悬浮|sip-ext|data-sip|Comments|Recent news|Preview/);
  const bilingual = buildCleanBilingualHtml();
  assert.match(bilingual.html, /一个译文/);
  assert.doesNotMatch(bilingual.html, /重试|悬浮/);
  assert.equal(doc.body.innerHTML, before);
});

test("伴读只取当前文章原文，保留行内链接文字和上下文，独立限制长度", () => {
  fixture();
  const context = extractReadingContext();
  assert.match(context, /An original sentence\./);
  assert.match(context, /The evidence\./);
  assert.doesNotMatch(context, /译文|重试|悬浮|Comments|Recent news|Sign in/);
  assert.ok(extractReadingContext(9).length <= 9);
});

test("剪藏只读首发时间、当前文章署名，不把域名或更新日期当元数据", () => {
  const d = fixture();
  d.body.innerHTML = '<article><h1>本篇</h1><p>短句。</p></article>';
  d.head.innerHTML = '<meta property="article:modified_time" content="2026-12-20"><script type="application/ld+json">{bad}</script>';
  const first = buildCleanBilingualHtml("original");
  assert.equal(first.title, "本篇");
  assert.equal(first.clipScope, "article");
  assert.equal(first.author, "");
  assert.equal(first.published, undefined);
  d.head.innerHTML += '<script type="application/ld+json">{"@graph":[{"@type":"Article","url":"https://other.test","author":"其他人"},{"@type":"BlogPosting","url":"/docs/item","author":[{"name":"甲"},{"name":"乙"}],"datePublished":"2026-02-28T12:00:01+08:00"}]}</script>';
  const result = buildCleanBilingualHtml("original");
  assert.equal(result.author, "甲, 乙");
  assert.equal(result.published, "2026-02-28T12:00:01+08:00");
  d.body.innerHTML = "<div>没有范围</div>";
  assert.equal(buildCleanBilingualHtml("original").clipScope, undefined);
});

test("选中短文时忽略其他文章的署名，保留原文代码及段落", (t) => {
  const d = fixture();
  d.body.innerHTML = '<article><h1>第一篇</h1><a rel="author">本篇作者</a><pre>a\n    b</pre></article><article>第二篇正文更长，不能覆盖选中短文。<a rel="author">别人</a></article>';
  t.after(() => { Reflect.deleteProperty(window, "getSelection"); });
  Object.assign(window, { getSelection: () => ({anchorNode: d.querySelector("pre")}) });
  const result = buildCleanBilingualHtml("original");
  assert.equal(result.author, "本篇作者");
  assert.equal(result.title, "第一篇");
  assert.match(result.html, /a\n    b/);
  assert.doesNotMatch(result.html, /第二篇/);
});

test("主标题在推荐卡外时保留正文，代码编辑器按行保存，空卡不遮蔽首发时间", () => {
  const d = fixture();
  d.head.innerHTML = '<meta property="article:published_time" content="2026-03-02">';
  d.body.innerHTML = '<main><h1>文章标题</h1><p>' + "正文".repeat(55) +
    '</p><pre><code><div class="cm-line">x</div><div class="cm-line">    y</div></code></pre>' +
    '<article>推荐阅读</article></main>';
  const saved = buildCleanBilingualHtml("original");
  assert.match(saved.html, /正文/);
  assert.match(saved.html, /x\n    y/);
  assert.doesNotMatch(saved.html, /推荐阅读/);
  d.body.innerHTML = "<article>短文</article><article></article>";
  assert.equal(buildCleanBilingualHtml("original").published, "2026-03-02");
});

test("保留正文旁注，剔除页头分类。只用首发标签与同网址结构化日期", () => {
  const doc = fixture();
  doc.body.innerHTML = '<article><h1>Intro</h1><div class="breadcrumb">Home</div>' +
    '<p class="pubdate">Published: May 6, 2022, Last updated: May 7, 2023</p>' +
    '<aside class="note">Important detail</aside><p>Text</p></article>';
  const result = buildCleanBilingualHtml("original");
  assert.doesNotMatch(result.html, /Home/);
  assert.match(result.html, /Important detail/);
  assert.equal(result.published, "2022-05-06");
  doc.querySelector(".pubdate")!.textContent = "Last updated: May 7, 2023";
  const script = doc.createElement("script");
  script.type = "application/ld+json";
  doc.head.appendChild(script);
  script.textContent = JSON.stringify({"@type": "WebPage", url:"/other", datePublished:"2025-02-01"});
  assert.equal(buildCleanBilingualHtml("original").published, undefined);
  script.textContent = JSON.stringify({"@type": "WebPage", url:location.href, datePublished:"2025-02-01"});
  assert.equal(buildCleanBilingualHtml("original").published, "2025-02-01");
});

test("没有正文容器时保留裸代码、链接和媒体，不改变原页面或重复包装", () => {
  const doc = fixture();
  doc.body.innerHTML = '<pre>if x:\n    print(x)</pre><pre><code>echo</code></pre>' +
    '<pre><a href="/manual">manual</a></pre><pre><img src="/plot.png"></pre>';
  const result = buildCleanBilingualHtml("original");
  assert.equal(result.clipScope, undefined);
  assert.match(result.html, /<pre><code>if x:\n    print\(x\)<\/code><\/pre>/);
  assert.doesNotMatch(result.html, /<code><code>/);
  assert.match(result.html, /<pre><a href=/);
  assert.match(result.html, /<pre><img src=/);
  assert.equal(doc.querySelectorAll("pre > code").length, 1);
});

test("MathML 与 TeX 并存时只剪藏一份安全的公式文本，保留页面原有显示树", () => {
  const doc = fixture();
  doc.body.innerHTML = '<article><p>公式 <math><semantics><msup><mi>x</mi><mn>2</mn></msup>' +
    '<annotation encoding="application/x-tex">x^2 &lt; y</annotation></semantics></math></p>' +
    '<p><math><mi>z</mi><annotation encoding="text/plain">duplicate</annotation></math></p></article>';
  const result = buildCleanBilingualHtml("original");
  assert.match(result.html, /<code>x\^2 &lt; y<\/code>/);
  assert.doesNotMatch(result.html, /msup|annotation|duplicate/);
  assert.match(result.html, /<mi>z<\/mi>/);
  assert.equal(doc.querySelectorAll("annotation").length, 2);
});
