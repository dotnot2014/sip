/**
 * [INPUT]: nsh/test、Bilingual.tsx、文章分段和分批翻译函数。
 * [OUTPUT]: 验证剪藏相邻图片、长文、漏译重试、预取缓存与切换后迟到的请求。
 * [POS]: 纯函数与阅读窗口均使用合成段落，禁止联网翻译。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { TextView } from "nsh/base";
import { buildUnifiedBilingualDocument } from "../src/components/BilingualArticleBody";
import {
  extractTranslatableBlocks,
  isNonChineseText,
  isPredominantlyForeignArticle,
  stripMarkdownToPlain,
  translateArticleBatches,
} from "../src/utils/bilingual";

function paragraphs(count: number) {
  return Array.from({ length: count }, (_, i) => `An English paragraph number ${i + 1}.`);
}

test("long articles keep all eligible blocks and respect the native request limit", async () => {
  for (const size of [0, 1, 47, 48, 49, 68, 96, 97]) {
    const texts = paragraphs(size);
    const html = texts.map((text) => `<p>${text}</p>`).join("");
    const { translatableTexts } = extractTranslatableBlocks(html);
    expect(translatableTexts).toEqual(texts);
    const sizes: number[] = [];
    const output: Record<string, string> = {};
    const count = await translateArticleBatches(
      translatableTexts,
      async (batch) => {
        sizes.push(batch.length);
        return { translations: batch.map((text) => "译文 " + text) };
      },
      () => true,
      (map) => Object.assign(output, map),
    );
    expect(count).toBe(size);
    expect(sizes.length).toBe(Math.ceil(size / 48));
    expect(sizes.every((n) => n <= 48)).toBe(true);
    expect(texts.every((text) => output[text] === "译文 " + text)).toBe(true);
  }
});

test("a missing translation never shifts the next batch", async () => {
  const texts = paragraphs(49);
  const output: Record<string, string> = {};
  const count = await translateArticleBatches(
    texts,
    async (batch) => ({ translations: batch.map((text) => text === texts[47] ? null : "译文 " + text) }),
    () => true,
    (map) => Object.assign(output, map),
  );
  expect(count).toBe(48);
  expect(texts[47] in output).toBe(false);
  expect(output[texts[48]]).toBe("译文 " + texts[48]);
});

test("switching articles discards the in-flight result and stops later requests", async () => {
  let current = true;
  let calls = 0;
  const count = await translateArticleBatches(
    paragraphs(97),
    async (batch) => {
      calls++;
      current = false;
      return { translations: batch.map(() => "旧译文") };
    },
    () => current,
    () => { throw new Error("stale result"); },
  );
  expect(calls).toBe(1);
  expect(count).toBe(0);
});

test("阅读器只重试缺段，切文后复用全部批次的译文", async () => {
  using app = await open("./Bilingual.tsx", { locale: "zh-CN" });
  await app.waitFor("id:bilingual-error-retry-btn");
  await app.waitFor("text:有 1 段未获得译文，请重试");
  await app.waitFor("text:请求 long/48,long/48,long/1 完毕");
  await app.press("id:bilingual-error-retry-btn");
  await app.waitFor("text:Read chapter 48 about rivers.\n河流篇第 48 章");
  await app.waitFor("text:Read chapter 97 about rivers.\n河流篇第 97 章");
  expect(app.shows("id:bilingual-error-banner")).toBe(false);
  await app.press("id:short");
  await app.waitFor("text:请求 long/48,long/48,long/1,long/1,short/1 完毕");
  await app.press("id:long");
  await app.waitFor("text:Read chapter 97 about rivers.\n河流篇第 97 章");
  expect(app.shows("text:请求 long/48,long/48,long/1,long/1,short/1 完毕")).toBe(true);
  await app.press("id:bilingual-mode-orig");
  await app.press("id:bilingual-retranslate-btn");
  await app.waitFor("text:请求 long/48,long/48,long/1,long/1,short/1,long/48,long/48,long/1 完毕");
});

test("关闭双语时，迟到的首批译文不能触发下一批", async () => {
  using app = await open("./Bilingual.tsx", { locale: "zh-CN" });
  await app.waitFor("id:bilingual-error-retry-btn");
  await app.press("id:delayed");
  await app.waitFor("text:请求 long/48,long/48,long/1,delayed/48 完毕");
  await app.press("id:bilingual-mode-orig");
  await app.press("id:finish");
  await app.wait(30);
  expect(app.shows("id:bilingual-article-body")).toBe(false);
  expect(app.shows("text:请求 long/48,long/48,long/1,delayed/48 完毕")).toBe(true);
});

test("skips schemeless URLs and bare domains while keeping mixed prose translatable", () => {
  const bareUrls = [
    "alphaxiv.org/pdf/2612.birch-and-swinnerton-…",
    "github.com/openai/codex",
    "blog.qiaomu.ai",
    "www.example.com/docs",
  ];
  for (const url of bareUrls) {
    expect(isNonChineseText(url)).toBe(false);
    expect(extractTranslatableBlocks(`<p>${url}</p>`).translatableTexts).toEqual([]);
  }
  expect(
    extractTranslatableBlocks(
      `<p><a href="https://alphaxiv.org/pdf/2612">alphaxiv.org/pdf/2612.birch-and-swinnerton-…</a></p>`,
    ).translatableTexts,
  ).toEqual([]);

  const mixed = "Read the paper at alphaxiv.org/pdf/2612.birch-and-swinnerton-… today.";
  expect(isNonChineseText(mixed)).toBe(true);
  expect(extractTranslatableBlocks(`<p>${mixed}</p>`).translatableTexts).toEqual([mixed]);

  const tweetHtml =
    `<p>The rank conjecture of Birch and Swinnerton-Dyer for elliptic curves over Q:</p>` +
    `<p><a href="https://alphaxiv.org/pdf/2612">alphaxiv.org/pdf/2612.birch-and-swinnerton-…</a></p>`;
  expect(extractTranslatableBlocks(tweetHtml).translatableTexts).toEqual([
    "The rank conjecture of Birch and Swinnerton-Dyer for elliptic curves over Q:",
  ]);

  const chineseWithBareUrl = "这篇论文很有意思 alphaxiv.org/pdf/2612.birch-and-swinnerton-…";
  expect(isNonChineseText(chineseWithBareUrl)).toBe(false);
  expect(isPredominantlyForeignArticle(`<p>${chineseWithBareUrl}</p>`)).toBe(false);
});

test("已有部分译文时，剩余段落失败不误报全篇未能获取译文", async () => {
  using app = await open("./Bilingual.tsx", { locale: "zh-CN" });
  await app.waitFor("id:bilingual-error-retry-btn");
  await app.press("id:partial");
  await app.waitFor("text:有 1 段未获得译文，请重试");
  expect(app.shows("text:未能获取双语译文，请检查网络代理或 AI 模型配置")).toBe(false);
  await app.press("id:bilingual-error-retry-btn");
  await app.waitFor("text:有 1 段未获得译文，请重试");
  expect(app.shows("text:未能获取双语译文，请检查网络代理或 AI 模型配置")).toBe(false);
  await app.waitFor("text:请求 long/48,long/48,long/1,partial/1,partial/1 完毕");
});

test("clipped images can share a line with another image or a caption link", () => {
  const url = "https://example.org/" + "a".repeat(180) + "(large).png";
  const image = `![cover](${url})`;
  const caption = `${image}[Read the full article](${url})`;
  const md = [image, image + image, caption].join("\n\n");

  expect(isPredominantlyForeignArticle(md, "", "markdown")).toBe(true);
  const { blocks, translatableTexts } = extractTranslatableBlocks(md, "markdown");
  expect(blocks.map((block) => block.rawHtml)).toEqual([image, image + image, caption]);
  expect(translatableTexts).toEqual(["Read the full article"]);
  for (const prefix of ["![cover]", "[title]"]) {
    const incomplete = `${prefix}(${url}`;
    expect(stripMarkdownToPlain(incomplete)).toBe(incomplete);
  }
});

test("markdown clippings extract paragraphs and bullets cleanly while skipping images, code, and tables", () => {
  const md = [
    "![](assets/clip-demo/img-01.jpg)",
    "",
    "**Why it matters:** This release represents a major shift in frontier AI access.",
    "",
    "*   Some customers said they feared this is the end of open access.",
    "*   OpenAI says [GPT-6.3 Astra](https://example.com/gpt) remains broadly available.",
    "",
    "```ts",
    "const secret = 'do not translate code blocks';",
    "```",
    "",
    "| Model | Access |",
    "| --- | --- |",
    "| Voyager | Gated |",
  ].join("\n");

  expect(isPredominantlyForeignArticle(md, "SCOOP", "markdown")).toBe(true);
  expect(stripMarkdownToPlain("**Why it matters:** Read [docs](https://example.com).")).toBe(
    "Why it matters: Read docs.",
  );

  const { blocks, translatableTexts } = extractTranslatableBlocks(md, "markdown");
  expect(translatableTexts).toEqual([
    "Why it matters: This release represents a major shift in frontier AI access.",
    "Some customers said they feared this is the end of open access.",
    "OpenAI says GPT-6.3 Astra remains broadly available.",
  ]);
  expect(blocks.some((b) => b.kind === "code" && !b.translatable)).toBe(true);
  expect(blocks.some((b) => b.rawHtml.startsWith("![](assets/"))).toBe(true);

  const items = blocks.map((blk) => ({ blk, preparedDoc: TextView.parse(blk.rawHtml) }));
  const zhText = "一些客户表示担心这标志着开放访问的结束。";
  const mergedDoc = buildUnifiedBilingualDocument(items, {
    translations: {
      "Some customers said they feared this is the end of open access.": zhText,
    },
    mode: "bilingual",
    order: "zh-first",
    style: "subtle",
    mutedColor: "#666666",
    accentColor: "#cc5500",
    inkColor: "#111111",
  });
  const listBlock = mergedDoc.blocks.find((b) => b.type === "list");
  expect(listBlock?.type).toBe("list");
  if (listBlock?.type === "list") {
    const firstPara = listBlock.items[0]?.children[0];
    expect(firstPara?.type).toBe("paragraph");
    if (firstPara?.type === "paragraph") {
      expect(JSON.stringify(firstPara.content)).toContain(zhText);
      expect(JSON.stringify(firstPara.content)).toContain("#666666");
    }
  }
});
