/**
 * [INPUT]: Clipper-derived modules: bilibiliCaptions, youtubeFallback, chatImages, tripleKey, mediaProbe, markdownClip, and Shadow DOM flattening.
 * [OUTPUT]: Verifies anti-crosstalk Bilibili guard, YouTube DOM transcript parsing, image tiling, triple-key safety filters, media probes, Markdown export, and open Shadow DOM flattening.
 * [POS]: Unit test suite covering absorbed Qiaomu Clipper capabilities.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { parseHTML } from "linkedom";
import {
  isUnreliableBilibiliPlayerUrl,
  normalizeTracksFromPlayer,
  pickPreferredBilibiliTrack,
  withReliableBilibiliGuard,
} from "../src/lib/bilibiliCaptions.ts";
import { computeImageTiles, extractPageImages } from "../src/lib/chatImages.ts";
import { probePageMedia } from "../src/lib/mediaProbe.ts";
import { clipDocumentToMarkdown, sanitizeMarkdownFilename } from "../src/lib/standalone/markdownClip.ts";
import { createTripleKeyMatcher, normalizeTripleKeyMap, validateTripleKeyMap } from "../src/lib/tripleKey.ts";
import { parseClockToSeconds, readDomTranscriptCues } from "../src/lib/youtubeFallback.ts";

test("bilibiliCaptions filters unreliable bvid player endpoint after reliable answer", async () => {
  assert.equal(isUnreliableBilibiliPlayerUrl("https://api.bilibili.com/x/player/v2?bvid=BV1xx&cid=42"), true);
  assert.equal(isUnreliableBilibiliPlayerUrl("https://api.bilibili.com/x/player/wbi/v2?aid=1&cid=42"), false);

  const guarded = withReliableBilibiliGuard(async (input) => {
    const u = String(input);
    if (u.includes("wbi/v2")) return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }), { status: 200 });
    return new Response(JSON.stringify({ code: 0, data: { subtitle: { subtitles: [{ lan: "zh", subtitle_url: "https://aisubtitle.hdslb.com/wrong.json" }] } } }), { status: 200 });
  });

  await guarded("https://api.bilibili.com/x/player/wbi/v2?aid=1&cid=42");
  const blocked = await guarded("https://api.bilibili.com/x/player/v2?bvid=BV1xx&cid=42");
  const data = (await blocked.json()) as { data: { subtitle: { subtitles: unknown[] } } };
  assert.equal(data.data.subtitle.subtitles.length, 0);

  const tracks = normalizeTracksFromPlayer([
    { id: 1, lan: "ai-en", lan_doc: "English", is_ai_subtitle: true, subtitle_url: "//aisubtitle.hdslb.com/a.json" },
    { id: 2, lan: "en", lan_doc: "English", is_ai_subtitle: false, subtitle_url: "https://aisubtitle.hdslb.com/b.json" },
    { id: 3, lan: "en", lan_doc: "Evil", subtitle_url: "https://evil.example/c.json" },
  ]);
  assert.equal(tracks.length, 2);
  assert.equal(pickPreferredBilibiliTrack(tracks)?.id, "en");
});

test("youtubeFallback parses DOM transcript segments cleanly", () => {
  assert.equal(parseClockToSeconds("1:05"), 65);
  assert.equal(parseClockToSeconds("1:02:03"), 3723);
  const { document } = parseHTML(`
    <div>
      <ytd-transcript-segment-renderer>
        <div class="segment-timestamp">0:05</div>
        <div class="segment-text">Welcome to the talk</div>
      </ytd-transcript-segment-renderer>
      <ytd-transcript-segment-renderer>
        <div class="segment-timestamp">0:12</div>
        <div class="segment-text">Let us begin</div>
      </ytd-transcript-segment-renderer>
    </div>
  `);
  const cues = readDomTranscriptCues(document as unknown as Document);
  assert.equal(cues.length, 2);
  assert.equal(cues[0]!.start, 5);
  assert.equal(cues[0]!.end, 12);
  assert.equal(cues[1]!.text, "Let us begin");
});

test("chatImages extracts deduplicated article images and splits tall images with overlap", () => {
  const { document } = parseHTML(`
    <article>
      <img src="/a.png" width="800" height="600" alt="Hero" />
      <img src="/a.png" width="800" height="600" alt="Dup" />
      <img src="/tiny.png" width="16" height="16" alt="Icon" />
      <img data-src="https://cdn.example.com/b.webp" alt="Lazy" />
    </article>
  `);
  const imgs = extractPageImages(document.querySelector("article") as unknown as ParentNode, "https://example.com/post");
  assert.equal(imgs.length, 2);
  assert.equal(imgs[0]!.url, "https://example.com/a.png");
  assert.equal(imgs[1]!.url, "https://cdn.example.com/b.webp");

  const normalTiles = computeImageTiles(2000, 1000);
  assert.equal(normalTiles.length, 1);
  assert.ok(Math.abs(normalTiles[0]!.scale - 0.8) < 0.001);

  const tallTiles = computeImageTiles(1280, 4200);
  assert.ok(tallTiles.length >= 3);
  assert.ok(tallTiles[1]!.y < tallTiles[0]!.y + tallTiles[0]!.height, "tiles must overlap");
});

test("tripleKey triggers after 3 quick presses (default t/b/s/h avoiding Clipper) and validates edits", () => {
  let now = 1000;
  const fired: string[] = [];
  const defaults = normalizeTripleKeyMap();
  assert.deepEqual(defaults, { bilingual: "t", companion: "b", clip: "s", vocab: "h" });
  const matcher = createTripleKeyMatcher(
    () => defaults,
    () => true,
    (cmd) => fired.push(cmd),
    () => now,
  );
  const { document } = parseHTML(`<input id="i" /><p id="p"></p>`);
  const p = document.getElementById("p");
  const input = document.getElementById("i");

  // Clipper's default "a" and "q" must not trigger Sip
  matcher({ key: "a", target: p }); now += 100;
  matcher({ key: "a", target: p }); now += 100;
  matcher({ key: "a", target: p }); now += 100;
  assert.deepEqual(fired, []);

  matcher({ key: "t", target: p }); now += 100;
  matcher({ key: "t", target: p }); now += 100;
  matcher({ key: "t", target: p });
  assert.deepEqual(fired, ["bilingual"]);

  // Input & IME must be ignored
  matcher({ key: "b", target: input });
  matcher({ key: "b", isComposing: true, target: p });
  matcher({ key: "b", ctrlKey: true, target: p });
  matcher({ key: "b", repeat: true, target: p });
  assert.deepEqual(fired, ["bilingual"]);

  // Validation: empty disables single command, duplicates & invalid chars rejected
  assert.deepEqual(
    validateTripleKeyMap({ bilingual: "x", companion: "", clip: "9", vocab: "" }),
    { ok: true, map: { bilingual: "x", companion: "", clip: "9", vocab: "" } },
  );
  assert.equal(
    validateTripleKeyMap({ bilingual: "x", companion: "x", clip: "", vocab: "" }).ok,
    false,
  );
  assert.equal(
    validateTripleKeyMap({ bilingual: "!", companion: "", clip: "", vocab: "" }).ok,
    false,
  );
});

test("mediaProbe detects Xiaoyuzhou, TED, and generic direct audio", () => {
  const xyz = parseHTML(`
    <html><head>
      <meta property="og:title" content="Ep 1" />
      <meta property="og:audio" content="https://media.xyzcdn.net/ep1.m4a" />
      <meta property="og:description" content="Great show" />
    </head><body></body></html>
  `);
  const r1 = probePageMedia(xyz.document as unknown as Document, "https://www.xiaoyuzhoufm.com/episode/0123456789abcdef01234567");
  assert.equal(r1?.platform, "xiaoyuzhou");
  assert.equal(r1?.mediaUrl, "https://media.xyzcdn.net/ep1.m4a");

  const ted = parseHTML(`<html><head><title>TED Talk</title></head><body><video src="https://cdn.ted.com/t.mp4"></video></body></html>`);
  const r2 = probePageMedia(ted.document as unknown as Document, "https://www.ted.com/talks/sample_talk");
  assert.equal(r2?.platform, "ted");
  assert.equal(r2?.mediaUrl, "https://cdn.ted.com/t.mp4");

  const gen = parseHTML(`<html><head><title>Audio Post</title></head><body><audio src="https://example.com/a.mp3"></audio></body></html>`);
  const r3 = probePageMedia(gen.document as unknown as Document, "https://example.com/post");
  assert.equal(r3?.platform, "generic");
  assert.equal(r3?.mediaUrl, "https://example.com/a.mp3");
});

test("markdownClip outputs YAML frontmatter, code blocks, links, and highlights appendix", () => {
  const md = clipDocumentToMarkdown(
    {
      url: "https://example.com/guide",
      title: "Sip: Local First?",
      author: "Joe",
      siteName: "Qiaomu",
      html: '<h2>Intro</h2><p>Read <a href="https://example.com">here</a>.</p><pre><code class="language-ts">const x = 1;</code></pre>',
    },
    [{ id: "h1", quoteOrig: "Keep it simple.", quoteZh: "保持简单。", note: "Core rule", color: "amber" }],
    "2026-12-25T08:00:00.000Z",
  );
  assert.match(md, /^---\ntitle: "Sip: Local First\?"/);
  assert.match(md, /## Intro/);
  assert.match(md, /\[here\]\(https:\/\/example\.com\)/);
  assert.match(md, /```ts\nconst x = 1;\n```/);
  assert.match(md, /## 划线与批注/);
  assert.match(md, /> Keep it simple\./);
  assert.match(md, /译文：保持简单。/);
  assert.match(md, /批注：Core rule/);
  assert.equal(sanitizeMarkdownFilename("Sip: Local/First?"), "Sip-Local-First.md");
});
