/**
 * [INPUT]: depends on expect, test from "nsh/test", readAloud store (pickRewriteCandidates, rewriteSpeechSentences)
 * [OUTPUT]: verifies random 大白话讲解 continuation picks only rewritten, unplayed articles (unread first) and speaks the rewrite with its title
 * [POS]: Regression suite for background article read-aloud auto-continue
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import { pickRewriteCandidates, rewriteSpeechSentences } from "../src/store/readAloud";
import type { RssArticle } from "../src/types";

function art(id: string, extra: Partial<RssArticle> = {}): RssArticle {
  return {
    id,
    sourceId: "s",
    sourceName: "Src",
    origin: "qiaomu",
    title: `T${id}`,
    summary: "",
    link: `https://example.com/${id}`,
    publishedTs: 0,
    isRead: false,
    isBookmarked: false,
    hasRewrite: true,
    hasTranslation: false,
    ...extra,
  } as RssArticle;
}

test("续播候选：只挑有大白话讲解、未播过、非当前篇，优先未读", () => {
  const list = [
    art("cur"),
    art("a"),
    art("b", { isRead: true }),
    art("c", { hasRewrite: false }),
    art("d"),
  ];
  const picked = pickRewriteCandidates(list, "cur", new Set(["d"]));
  expect(picked.map((a) => a.id)).toEqual(["a"]);

  const onlyRead = pickRewriteCandidates([art("cur"), art("b", { isRead: true })], "cur", new Set());
  expect(onlyRead.map((a) => a.id)).toEqual(["b"]);

  expect(pickRewriteCandidates([art("cur")], "cur", new Set()).length).toBe(0);
});

test("续播朗读改写正文并以改写标题开头", () => {
  const s = rewriteSpeechSentences(
    art("x", { rewriteTitle: "机器人特辑", rewriteBody: "一家公司拿完融资。\n\n它想解决的问题很具体。" }),
    "edge"
  );
  expect(s[0]).toBe("机器人特辑");
  expect(s.slice(1).join("")).toBe("一家公司拿完融资。它想解决的问题很具体。");
});
