/**
 * [INPUT]: Node 测试框架和扩展业务模块。
 * [OUTPUT]: 校验悬浮球默认值、配对、翻译、字幕、划词与页面保护。
 * [POS]: 独立执行浏览器扩展单测。文件名避开桌面 NSH 的用例发现规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  isPrivateOrSensitiveUrl,
  normalizeBridgeUrl,
  parsePairingCode,
} from "../src/lib/sipBridge.ts";
import {
  extractCleanSourceText,
  fastTextHash,
  hasRecycledSourceChanged,
  isCodeOrFormElement,
  isLikelyTargetLang,
  prioritizeViewportBlocks,
  shouldTranslateText,
} from "../src/lib/bilingualPage.ts";
import { computePopoverPosition } from "../src/lib/selectionPopover.ts";
import { buildVocabLookupMap, extractPhraseCandidates, scanTextForVocabHits } from "../src/lib/vocabHighlighter.ts";
import { mergeFragmentedCues, pickClozeWords } from "../src/lib/captionMerger.ts";
import { findQuoteRangeInText } from "../src/lib/webHighlighter.ts";
import { makeCacheKey } from "../src/lib/translationCache.ts";
import {
  parseBilibiliCaptions,
  parseJson3Captions,
  parseTimedTextPayload,
  parseVttOrTtmlCaptions,
  parseXmlCaptions,
} from "../src/lib/youtubeSubtitles.ts";
import { detectInputTargetLang, TripleSpaceDetector } from "../src/lib/inputTranslator.ts";
import { matchesDomain, normalizeHost, toggleDomainInList } from "../src/lib/domainRules.ts";
import { computeReadabilityStats, detectPdfOrArxivUrl } from "../src/lib/readability.ts";
import { parseGoogleGtxResponse } from "../src/lib/standaloneTranslate.ts";
import { loadSettings } from "../src/lib/storage.ts";
import type { VocabIndexItem } from "../src/lib/types.ts";

test("parsePairingCode validates loopback sip://connect URLs strictly", () => {
  const ok = parsePairingCode(
    "sip://connect?url=http%3A%2F%2F127.0.0.1%3A41937&token=sip_rw_abc123",
  );
  assert.deepEqual(ok, { url: "http://127.0.0.1:41937", token: "sip_rw_abc123" });

  assert.equal(
    parsePairingCode("sip://connect?url=https%3A%2F%2Fevil.example.com&token=abc"),
    null,
  );
  assert.equal(parsePairingCode("http://127.0.0.1:41937"), null);
  assert.equal(normalizeBridgeUrl("127.0.0.1:41937/"), "http://127.0.0.1:41937");
});

test("bilingual language detection filters target-language and tiny text", () => {
  assert.equal(isLikelyTargetLang("这是一段中文说明文本", "zh-CN"), true);
  assert.equal(isLikelyTargetLang("This is a clear English paragraph for reading.", "zh-CN"), false);
  assert.equal(shouldTranslateText("Short", "zh-CN"), false);
  assert.equal(shouldTranslateText("这是一段足够长的中文内容，不需要翻译。", "zh-CN"), false);
  assert.equal(
    shouldTranslateText("Language learning works best in real context.", "zh-CN"),
    true,
  );
});

test("vocab highlighter matches base lemmas and inflected forms while skipping mastered words", () => {
  const items: VocabIndexItem[] = [
    {
      id: "w:1",
      word: "run",
      forms: ["running", "ran"],
      ipa: "rʌn",
      meaning: "跑",
      tag: "中考",
      mastery: 1,
      familiarity: 1,
      mastered: false,
      due: true,
      contextsCount: 2,
      sentence: "I run daily.",
    },
    {
      id: "w:2",
      word: "serendipity",
      forms: [],
      ipa: "",
      meaning: "意外发现",
      tag: "GRE",
      mastery: 5,
      familiarity: 5,
      mastered: true,
      due: false,
      contextsCount: 1,
      sentence: "Pure serendipity.",
    },
  ];
  const map = buildVocabLookupMap(items);
  const hits = scanTextForVocabHits("She was running fast, then ran past serendipity.", map);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].surface, "running");
  assert.equal(hits[0].item.word, "run");
  assert.equal(hits[1].surface, "ran");
  assert.equal(hits[1].item.word, "run");
});

test("parseJson3Captions parses YouTube timedtext cues cleanly", () => {
  const cues = parseJson3Captions({
    events: [
      { tStartMs: 1200, dDurationMs: 2800, segs: [{ utf8: "Hello " }, { utf8: "world!" }] },
      { tStartMs: 4000, dDurationMs: 500, segs: [{ utf8: "   " }] },
    ],
  });
  assert.equal(cues.length, 1);
  assert.equal(cues[0].start, 1.2);
  assert.equal(cues[0].end, 4.0);
  assert.equal(cues[0].text, "Hello world!");
});

test("parseXmlCaptions handles both <text> and timedtext v3 <p> XML formats", () => {
  const v1 = `<transcript><text start="0.5" dur="2.1">Hi &amp; welcome!</text></transcript>`;
  const cues1 = parseXmlCaptions(v1);
  assert.equal(cues1.length, 1);
  assert.equal(cues1[0].text, "Hi & welcome!");
  assert.equal(cues1[0].start, 0.5);

  const v3 = `<timedtext><body><p t="2000" d="3000"><s>Learning</s> <s>in context</s></p></body></timedtext>`;
  const cues3 = parseTimedTextPayload(v3);
  assert.equal(cues3.length, 1);
  assert.equal(cues3[0].start, 2.0);
  assert.equal(cues3[0].text, "Learning in context");
});

test("TripleSpaceDetector triggers only on 3 rapid spaces and detects target lang", () => {
  const det = new TripleSpaceDetector(700);
  assert.equal(det.recordKey(" ", 100), false);
  assert.equal(det.recordKey(" ", 300), false);
  assert.equal(det.recordKey(" ", 500), true);

  // Slow spaces do not trigger
  assert.equal(det.recordKey(" ", 1000), false);
  assert.equal(det.recordKey(" ", 1900), false);
  assert.equal(det.recordKey(" ", 2100), false);

  // Non-space resets sequence
  assert.equal(det.recordKey("a", 2150), false);
  assert.equal(det.recordKey(" ", 2200), false);
  assert.equal(det.recordKey(" ", 2300), false);
  assert.equal(det.recordKey(" ", 2400), true);

  assert.equal(detectInputTargetLang("今天天气真不错"), "en");
  assert.equal(detectInputTargetLang("What a wonderful day"), "zh-CN");
});

test("悬浮球仅在用户明确开启后显示，升级保留原位置和站点选择", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let stored: Record<string, unknown> = {};
  const local = { get: async () => stored };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { storage: { local } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  assert.equal((await loadSettings()).showFloatingPill, false);
  const old = { floatingPillEnabled: true, floatingPillTop: 64, hiddenPillDomains: ["example.org"] };
  stored = { sip_ext_settings_v1: old };
  const upgraded = await loadSettings();
  assert.equal(upgraded.showFloatingPill, false);
  assert.equal(upgraded.floatingPillTop, 64);
  assert.deepEqual(upgraded.hiddenPillDomains, ["example.org"]);
  for (const value of [false, "true", null, 1, true]) {
    stored = { sip_ext_settings_v1: { ...old, showFloatingPill: value } };
    assert.equal((await loadSettings()).showFloatingPill, value === true);
  }
});

test("划词操作条默认关闭，并规范未知取值", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let stored: Record<string, unknown> = {};
  const local = { get: async () => stored };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { storage: { local } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  assert.equal((await loadSettings()).selectionActionMode, "off");
  for (const [raw, expected] of [
    ["toolbar", "toolbar"],
    ["instant", "instant"],
    ["off", "off"],
    ["invalid", "off"],
    [true, "off"],
    [null, "off"],
  ] as const) {
    stored = { sip_ext_settings_v1: { selectionActionMode: raw } };
    assert.equal((await loadSettings()).selectionActionMode, expected);
  }
});

test("aiScenarios 与 tripleKeyMap 默认值避开乔木剪藏并安全规范化", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "chrome");
  let stored: Record<string, unknown> = {};
  const local = { get: async () => stored };
  Object.defineProperty(globalThis, "chrome", { configurable: true, value: { storage: { local } } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "chrome", original);
    else Reflect.deleteProperty(globalThis, "chrome");
  });
  const defaults = await loadSettings();
  assert.deepEqual(defaults.tripleKeyMap, { bilingual: "t", companion: "b", clip: "s", vocab: "h" });
  assert.deepEqual(defaults.aiScenarios, {});
  assert.equal(defaults.asrDefault, "local:auto");

  stored = {
    sip_ext_settings_v1: {
      aiScenarios: {
        ask: { providerId: "  deepseek  ", model: " deepseek-flash " },
        invalidScenario: { providerId: "evil" },
        translate: { providerId: "__free__" },
      },
      asrDefault: "cloud:asr_123",
    },
  };
  const loaded = await loadSettings();
  assert.deepEqual(loaded.aiScenarios, {
    ask: { providerId: "deepseek", model: "deepseek-flash" },
    translate: { providerId: "__free__" },
  });
  assert.equal(loaded.asrDefault, "cloud:asr_123");
});

test("domainRules normalizes, matches subdomains, and toggles cleanly", () => {
  assert.equal(normalizeHost("WWW.Wikipedia.org"), "wikipedia.org");
  assert.equal(matchesDomain("en.wikipedia.org", ["wikipedia.org"]), true);
  assert.equal(matchesDomain("evilwikipedia.org", ["wikipedia.org"]), false);
  assert.deepEqual(toggleDomainInList("www.x.com", []), ["x.com"]);
  assert.deepEqual(toggleDomainInList("x.com", ["x.com"]), []);
});

test("multi-language isLikelyTargetLang keeps Japanese & Korean translatable into zh-CN", () => {
  assert.equal(isLikelyTargetLang("こんにちは、これは日本語のテストです。", "zh-CN"), false);
  assert.equal(isLikelyTargetLang("안녕하세요, 한국어 테스트 문장입니다.", "zh-CN"), false);
  assert.equal(isLikelyTargetLang("Bonjour le monde, ceci est un test.", "zh-CN"), false);
  assert.equal(isLikelyTargetLang("这是纯简体中文说明内容。", "zh-CN"), true);
});

test("parseBilibiliCaptions and parseVttOrTtmlCaptions handle Bilibili JSON, WebVTT, and Netflix TTML", () => {
  const bili = parseBilibiliCaptions(
    JSON.stringify({
      body: [
        { from: 1.5, to: 4.2, content: "Welcome to this tutorial." },
        { from: 4.5, to: 6.0, content: "   " },
      ],
    }),
  );
  assert.equal(bili.length, 1);
  assert.equal(bili[0].start, 1.5);
  assert.equal(bili[0].text, "Welcome to this tutorial.");

  const vtt = `WEBVTT\n\n00:01.000 --> 00:03.500\nHello <i>world</i>!\n\n00:04.000 --> 00:06.000\nSecond cue.`;
  const vttCues = parseVttOrTtmlCaptions(vtt);
  assert.equal(vttCues.length, 2);
  assert.equal(vttCues[0].text, "Hello world!");
  assert.equal(vttCues[1].start, 4);

  const ttml = `<tt><body><div><p begin="00:00:02.500" end="00:00:05.000">Watch<br/>closely.</p></div></body></tt>`;
  const ttmlCues = parseVttOrTtmlCaptions(ttml);
  assert.equal(ttmlCues.length, 1);
  assert.equal(ttmlCues[0].start, 2.5);
  assert.equal(ttmlCues[0].text, "Watch closely.");
});

test("computeReadabilityStats and detectPdfOrArxivUrl work accurately", () => {
  const stats = computeReadabilityStats(
    "Serendipity and ephemeral heuristics shape every engineering breakthrough.",
    [
      {
        surface: "Serendipity",
        lemma: "serendipity",
        kind: "difficult",
        ipa: "",
        meaning: "意外发现",
        tagLabel: "GRE",
        rank: 15000,
      },
      {
        surface: "ephemeral",
        lemma: "ephemeral",
        kind: "difficult",
        ipa: "",
        meaning: "短暂的",
        tagLabel: "GRE",
        rank: 14000,
      },
    ],
    1,
  );
  assert.equal(stats.difficultCount, 2);
  assert.equal(stats.vocabHitCount, 1);
  assert.ok(stats.comprehensionPct > 50 && stats.comprehensionPct < 100);

  const abs = detectPdfOrArxivUrl("https://arxiv.org/abs/2401.12345");
  assert.equal(abs?.isArxiv, true);
  assert.equal(abs?.pdfUrl, "https://arxiv.org/pdf/2401.12345.pdf");

  const direct = detectPdfOrArxivUrl("https://example.com/papers/attention.pdf");
  assert.equal(direct?.isPdf, true);
  assert.equal(direct?.isArxiv, false);
  assert.equal(detectPdfOrArxivUrl("https://example.com/blog/post"), null);
});

test("parseGoogleGtxResponse extracts translation, dictionary entries, and IPA", () => {
  const raw = [
    [
      ["意外的", "serendipity", null, null, 1],
      ["发现", "", null, null, 1],
      [null, null, null, "ˌserənˈdipədē"],
    ],
    [
      ["noun", ["意外发现", "机缘巧合"]],
    ],
  ];
  const parsed = parseGoogleGtxResponse(raw);
  assert.equal(parsed.translation, "意外的发现");
  assert.equal(parsed.ipa, "ˌserənˈdipədē");
  assert.equal(parsed.dictMeaning, "noun. 意外发现，机缘巧合");
});

test("mergeFragmentedCues merges ASR fragments and pickClozeWords prioritizes vocab words", () => {
  const cues = [
    { start: 0, end: 1.8, text: "When builders read" },
    { start: 2.0, end: 4.0, text: "authentic context daily." },
    { start: 4.5, end: 6.5, text: "Serendipity follows naturally." },
  ];
  const merged = mergeFragmentedCues(cues);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].text, "When builders read authentic context daily.");
  assert.equal(merged[0].start, 0);
  assert.equal(merged[0].end, 4.0);

  const cloze1 = pickClozeWords("Serendipity turns ephemeral ideas into habits.", new Set(["ephemeral"]));
  assert.deepEqual(cloze1, ["ephemeral"]);
  const cloze2 = pickClozeWords("Pure serendipity transforms learning.");
  assert.deepEqual(cloze2, ["serendipity"]);
});

test("extractPhraseCandidates, findQuoteRangeInText, and makeCacheKey behave accurately", () => {
  const phrases = extractPhraseCandidates("Let us break down this complex system.", "break");
  assert.ok(phrases.includes("break down"));
  assert.ok(phrases.includes("break down this"));

  const hay = "First foo bar baz. Second foo bar qux.";
  const hit = findQuoteRangeInText(hay, "foo bar", "Second ");
  assert.deepEqual(hit, { start: 26, end: 33 });

  const flex = findQuoteRangeInText("Hello   world\nfrom Sip", "Hello world from");
  assert.ok(flex !== null && flex.start === 0);

  const k1 = makeCacheKey({ engine: "auto", persona: "tech", glossarySig: "Agent=Agent", target: "zh-CN", text: "Hello" });
  const k2 = makeCacheKey({ engine: "auto", persona: "qiaomu", glossarySig: "Agent=Agent", target: "zh-CN", text: "Hello" });
  assert.notEqual(k1, k2);
});

test("computePopoverPosition keeps popover unclipped and flips above near bottom edge", () => {
  const viewport = { width: 800, height: 600 };
  const card = { width: 320, height: 220 };

  // Fits cleanly below
  const below = computePopoverPosition(
    { left: 100, top: 80, right: 180, bottom: 104, width: 80, height: 24 },
    card,
    viewport,
  );
  assert.equal(below.placement, "below");
  assert.equal(below.left, 100);
  assert.equal(below.top, 114);

  // Near bottom-right corner: flips above and clamps inside right margin
  const flip = computePopoverPosition(
    { left: 740, top: 520, right: 790, bottom: 544, width: 50, height: 24 },
    card,
    viewport,
  );
  assert.equal(flip.placement, "above");
  assert.equal(flip.left, 470);
  assert.equal(flip.top, 290);

  // Negative left edge clamps to margin
  const leftClamp = computePopoverPosition(
    { left: -40, top: 5, right: 20, bottom: 25, width: 60, height: 20 },
    card,
    viewport,
  );
  assert.equal(leftClamp.left, 10);
  assert.ok(leftClamp.top >= 10);

  // Tiny viewport clamps safely within bounds
  const tiny = computePopoverPosition(
    { left: 50, top: 50, right: 120, bottom: 70, width: 70, height: 20 },
    { width: 360, height: 300 },
    { width: 300, height: 240 },
  );
  assert.equal(tiny.left, 10);
  assert.equal(tiny.top, 10);
});

test("prioritizeViewportBlocks orders visible blocks first then offscreen by distance", () => {
  const blocks = [
    { id: "far-top", top: -1800, bottom: -1700 },
    { id: "vis-b", top: 400, bottom: 480 },
    { id: "near-bottom", top: 900, bottom: 980 },
    { id: "vis-a", top: 60, bottom: 140 },
    { id: "near-top", top: -150, bottom: -50 },
    { id: "far-bottom", top: 2600, bottom: 2700 },
  ];
  const ordered = prioritizeViewportBlocks(blocks, 800, (b) => b);
  assert.deepEqual(
    ordered.map((b) => b.id),
    ["vis-a", "vis-b", "near-top", "near-bottom", "far-top", "far-bottom"],
  );
});

test("fastTextHash and hasRecycledSourceChanged detect SPA node recycling", () => {
  const h1 = fastTextHash("Hello   world\nfrom Sip");
  const h2 = fastTextHash("Hello world from Sip");
  assert.equal(h1, h2);
  assert.equal(hasRecycledSourceChanged(h1, "Hello   world\tfrom Sip"), false);
  assert.equal(hasRecycledSourceChanged(h1, "Recycled different paragraph"), true);
  assert.equal(hasRecycledSourceChanged(undefined, "Anything"), false);
});

test("isCodeOrFormElement and extractCleanSourceText protect code/forms and strip translations", () => {
  const makeMockEl = (opts: {
    tag: string;
    attrs?: Record<string, string>;
    matchesSelector?: boolean;
    hasProtectedChild?: boolean;
    text?: string;
    cleanText?: string;
  }) => {
    const el = {
      tagName: opts.tag,
      textContent: opts.text ?? "",
      getAttribute: (name: string) => opts.attrs?.[name] ?? null,
      matches: () => Boolean(opts.matchesSelector),
      querySelector: () => (opts.hasProtectedChild ? {} : null),
      cloneNode: () => ({
        textContent: opts.cleanText ?? opts.text ?? "",
        querySelectorAll: () => [],
      }),
    };
    return el as unknown as Element;
  };

  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "PRE" })), true);
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "CODE" })), true);
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "INPUT" })), true);
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "TEXTAREA" })), true);
  assert.equal(
    isCodeOrFormElement(makeMockEl({ tag: "DIV", attrs: { contenteditable: "true" } })),
    true,
  );
  assert.equal(
    isCodeOrFormElement(makeMockEl({ tag: "P", attrs: { translate: "no" } })),
    true,
  );
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "DIV", matchesSelector: true })), true);
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "P", hasProtectedChild: true })), true);
  assert.equal(isCodeOrFormElement(makeMockEl({ tag: "P" })), false);

  let removedCount = 0;
  const richClone = {
    textContent: "Original English text.",
    querySelectorAll: () => [{ remove: () => { removedCount += 1; } }, { remove: () => { removedCount += 1; } }],
  };
  const richEl = {
    cloneNode: () => richClone,
  } as unknown as Element;
  assert.equal(extractCleanSourceText(richEl), "Original English text.");
  assert.equal(removedCount, 2);
});

test("isPrivateOrSensitiveUrl blocks local, private, file, and webmail hosts", () => {
  assert.equal(isPrivateOrSensitiveUrl(""), true);
  assert.equal(isPrivateOrSensitiveUrl("file:///Users/joe/secret.html"), true);
  assert.equal(isPrivateOrSensitiveUrl("http://localhost:3000/app"), true);
  assert.equal(isPrivateOrSensitiveUrl("http://127.0.0.1:41937/api"), true);
  assert.equal(isPrivateOrSensitiveUrl("http://192.168.1.20/admin"), true);
  assert.equal(isPrivateOrSensitiveUrl("http://10.0.0.5/internal"), true);
  assert.equal(isPrivateOrSensitiveUrl("http://172.16.0.9/status"), true);
  assert.equal(isPrivateOrSensitiveUrl("https://mail.google.com/mail/u/0/"), true);
  assert.equal(isPrivateOrSensitiveUrl("https://team.feishu.cn/docx/abc"), true);
  assert.equal(isPrivateOrSensitiveUrl("https://example.com/articles/deep-work"), false);
  assert.equal(isPrivateOrSensitiveUrl("https://en.wikipedia.org/wiki/Serendipity"), false);
});
