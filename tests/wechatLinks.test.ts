/**
 * [INPUT]: depends on expect/test from "nsh/test", TextView from "nsh/base", prepareDocumentImages from ../src/utils/articleImages, sanitizeArticleHtmlForPrint from ../src/utils/exportPdfHtml, and helpers from ../src/utils/wechatLinks
 * [OUTPUT]: verifies wechat2rss /link-proxy/ unwrapping, TextView AST link rewriting, referential equality for ordinary links, print HTML rewriting, and summary tail stripping
 * [POS]: Regression suite preventing desktop "跳转微信打开" links from routing through Safari to mobile-only weixin:// URLs
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { TextView, type TextViewBlock, type TextViewInline } from "nsh/base";
import { prepareDocumentImages } from "../src/utils/articleImages";
import { sanitizeArticleHtmlForPrint } from "../src/utils/exportPdfHtml";
import {
  WECHAT_OPEN_IN_BROWSER_LABEL,
  isWechatMobileOpenText,
  stripWechatOpenTail,
  unwrapWechatLinkProxyUrl,
} from "../src/utils/wechatLinks";

const REAL_TARGET =
  "https://mp.weixin.qq.com/s?__biz=MzkxMzc1NzM1Mw==&mid=2247485355&idx=1&sn=6ca65f4c820cc56962301ba70f3363b5";
const REAL_PROXY =
  "https://wechat2rss.bestblogs.dev/link-proxy/?k=ab4239dd&r=1&u=https%3A%2F%2Fmp.weixin.qq.com%2Fs%3F__biz%3DMzkxMzc1NzM1Mw%3D%3D%26mid%3D2247485355%26idx%3D1%26sn%3D6ca65f4c820cc56962301ba70f3363b5";

function findFirstLink(
  blocks: TextViewBlock[]
): Extract<TextViewInline, { type: "link" }> | null {
  for (const b of blocks) {
    if (b.type === "paragraph" || b.type === "heading") {
      for (const node of b.content) {
        if (node.type === "link") return node;
      }
    }
  }
  return null;
}

test("unwrapWechatLinkProxyUrl unwraps valid wechat2rss link-proxy URLs", () => {
  expect(unwrapWechatLinkProxyUrl(REAL_PROXY)).toBe(REAL_TARGET);
  expect(unwrapWechatLinkProxyUrl(REAL_PROXY.replace(/&/g, "&amp;"))).toBe(REAL_TARGET);

  const noTrailingSlash = REAL_PROXY.replace("/link-proxy/?", "/link-proxy?");
  expect(unwrapWechatLinkProxyUrl(noTrailingSlash)).toBe(REAL_TARGET);

  const doubleEncoded =
    "https://rss.example.com/link-proxy?u=" + encodeURIComponent(encodeURIComponent(REAL_TARGET));
  expect(unwrapWechatLinkProxyUrl(doubleEncoded)).toBe(REAL_TARGET);

  const selfHosted =
    "https://my-wechat2rss.example.org/link-proxy/?k=1234&u=" + encodeURIComponent(REAL_TARGET);
  expect(unwrapWechatLinkProxyUrl(selfHosted)).toBe(REAL_TARGET);
});

test("unwrapWechatLinkProxyUrl rejects non-WeChat targets, regular links, and non-proxy paths", () => {
  expect(
    unwrapWechatLinkProxyUrl("https://wechat2rss.bestblogs.dev/link-proxy/?u=https%3A%2F%2Fexample.com%2Fa")
  ).toBe(null);
  expect(
    unwrapWechatLinkProxyUrl("https://wechat2rss.bestblogs.dev/link-proxy/?u=javascript%3Aalert(1)")
  ).toBe(null);
  expect(
    unwrapWechatLinkProxyUrl("https://wechat2rss.bestblogs.dev/other/?u=" + encodeURIComponent(REAL_TARGET))
  ).toBe(null);
  expect(unwrapWechatLinkProxyUrl(REAL_TARGET)).toBe(null);
  expect(unwrapWechatLinkProxyUrl("https://example.com/post")).toBe(null);
});

test("unwrapWechatLinkProxyUrl resolves weixin:// scheme only when baseUrl is a WeChat article", () => {
  expect(unwrapWechatLinkProxyUrl("weixin://dl/business/?ticket=t123", REAL_TARGET)).toBe(
    REAL_TARGET
  );
  expect(
    unwrapWechatLinkProxyUrl("weixin://dl/business/?ticket=t123", "https://example.com/post")
  ).toBe(null);
  expect(unwrapWechatLinkProxyUrl("weixin://dl/business/?ticket=t123")).toBe(null);
});

test("prepareDocumentImages rewrites link-proxy anchors and preserves ordinary link identity", () => {
  const html = `<p><a href="${REAL_PROXY.replace(/&/g, "&amp;")}">跳转微信打开</a></p>`;
  const doc = TextView.parseHtml(html);
  const prepared = prepareDocumentImages(doc);
  const link = findFirstLink(prepared.doc.blocks);
  expect(link).not.toBe(null);
  expect(link!.url).toBe(REAL_TARGET);
  expect(link!.content).toEqual([{ type: "text", text: WECHAT_OPEN_IN_BROWSER_LABEL }]);

  const customLabelHtml = `<p><a href="${REAL_PROXY.replace(/&/g, "&amp;")}">查看原文说明</a></p>`;
  const customPrepared = prepareDocumentImages(TextView.parseHtml(customLabelHtml));
  const customLink = findFirstLink(customPrepared.doc.blocks);
  expect(customLink).not.toBe(null);
  expect(customLink!.url).toBe(REAL_TARGET);
  expect(customLink!.content).toEqual([{ type: "text", text: "查看原文说明" }]);

  const plainDoc = TextView.parseHtml('<p><a href="https://example.org">普通链接</a></p>');
  expect(prepareDocumentImages(plainDoc).doc).toBe(plainDoc);
});

test("sanitizeArticleHtmlForPrint rewrites link-proxy href and mobile-only label", () => {
  const html = `<p><a href="${REAL_PROXY.replace(/&/g, "&amp;")}">跳转微信打开</a></p>`;
  const out = sanitizeArticleHtmlForPrint(html, REAL_TARGET);
  expect(out.includes("link-proxy")).toBe(false);
  expect(out.includes(REAL_TARGET.replace(/&/g, "&amp;"))).toBe(true);
  expect(out.includes(WECHAT_OPEN_IN_BROWSER_LABEL)).toBe(true);
  expect(isWechatMobileOpenText("跳转微信打开")).toBe(true);
  expect(isWechatMobileOpenText("阅读原文")).toBe(false);
});

test("stripWechatOpenTail trims only trailing 跳转微信打开", () => {
  expect(stripWechatOpenTail("正文摘要 跳转微信打开")).toBe("正文摘要");
  expect(stripWechatOpenTail("正文摘要\n跳转微信打开  ")).toBe("正文摘要");
  expect(stripWechatOpenTail("普通摘要")).toBe("普通摘要");
  expect(stripWechatOpenTail("")).toBe("");
});
