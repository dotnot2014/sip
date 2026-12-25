/**
 * [INPUT]: depends on expect/test from "nsh/test", coverDimensions/platformLabel from src/components/AssistantResourceCards, and globalAudio state/handoff helpers from src/store/globalAudio
 * [OUTPUT]: 验证窄窗短聊卡、字幕定位和无效时间。verifies aspect-ratio-locked cover dimensions (square/video/book), platform labels, global episode handoff consume-once semantics, and clean reset behavior
 * [POS]: Regression tests for Learning Assistant rich resource cards and GlobalMiniPlayer handoff store
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fits, shot, settled } from "./AssistantStudyChecks";
import { assistantAnswerText } from "../src/utils/assistantNextStep";
import { classifyAssistantLink } from "../src/utils/assistantLinks";
import type { AssistantResourceRef } from "../src/types";
import { expect, open, test } from "nsh/test";
import {
  sourcePlaybackLink,
  coverDimensions,
  platformLabel,
} from "../src/components/AssistantResourceCards";
import {
  consumeEpisodeHandoff,
  globalAudioBuffering,
  globalAudioDuration,
  globalAudioPlaying,
  globalAudioTime,
  globalEpisode,
  isGlobalEpisodeActive,
  setEpisodeHandoffForTest,
  stopGlobalEpisode,
} from "../src/store/globalAudio";

test("coverDimensions locks aspect ratios to prevent layout jitter", () => {
  expect(coverDimensions("square")).toEqual({ width: 48, height: 48, radius: 8 });
  expect(coverDimensions("video")).toEqual({ width: 84, height: 48, radius: 8 });
  expect(coverDimensions("book")).toEqual({ width: 36, height: 50, radius: 6 });
});

test("platformLabel maps supported podcast and video platforms cleanly", () => {
  expect(platformLabel("xiaoyuzhou")).toBe("小宇宙");
  expect(platformLabel("youtube")).toBe("YouTube");
  expect(platformLabel("bilibili")).toBe("B站");
  expect(platformLabel("ted")).toBe("TED");
  expect(platformLabel("apple")).toBe("Apple Podcasts");
  expect(platformLabel("spotify")).toBe("Spotify");
});

test("consumeEpisodeHandoff consumes matching episode once and preserves mismatches", () => {
  setEpisodeHandoffForTest({ episodeId: "ep-xyz-27", seconds: 142.5, autoPlay: true });
  expect(consumeEpisodeHandoff("other-ep")).toBeNull();
  expect(consumeEpisodeHandoff("ep-xyz-27")).toEqual({
    episodeId: "ep-xyz-27",
    seconds: 142.5,
    autoPlay: true,
  });
  expect(consumeEpisodeHandoff("ep-xyz-27")).toBeNull();
});

test("stopGlobalEpisode resets all global playback signals cleanly", () => {
  globalEpisode.set({
    id: "ep-1",
    showId: "show-1",
    title: "Test Episode",
    showTitle: "Test Show",
    audioUrl: "https://example.invalid/a.mp3",
    durationSec: 600,
  });
  globalAudioPlaying.set(true);
  globalAudioBuffering.set(true);
  globalAudioTime.set(123);
  globalAudioDuration.set(600);
  expect(isGlobalEpisodeActive()).toBe(true);

  stopGlobalEpisode({ silent: true });
  expect(isGlobalEpisodeActive()).toBe(false);
  expect(globalEpisode()).toBeNull();
  expect(globalAudioPlaying()).toBe(false);
  expect(globalAudioBuffering()).toBe(false);
  expect(globalAudioTime()).toBe(0);
  expect(globalAudioDuration()).toBe(0);
});

test("短聊仅允许定位到有字幕依据的在库单集，零秒起播也有效", () => {
  const ref: AssistantResourceRef = {
    key: "media:x", kind: "media", id: "单集/a?b", sipLink: "", title: "片段", subtitle: "",
    platform: "podcast", aspect: "square", progress: 0, durationSec: 130,
    isExternal: false, inLibrary: true, playableAudio: true, needsEnrich: false,
    sourceExcerpt: "原句", sourceStartSec: 0,
  };
  const message = { kind: "heartbeat_nudge", content: "理由", refs: [{ ...ref, url: "https://example.org/42" }] };
  expect(assistantAnswerText(message)).toContain("00:00 原句\nhttps://example.org/42");
  expect(assistantAnswerText(message, "", "speech")).toBe("理由\n\n片段");
  for (const seconds of [0, 38]) {
    const link = sourcePlaybackLink({ ...ref, sourceStartSec: seconds });
    const result = classifyAssistantLink(link);
    expect(result.type === "play_media" && result.id === ref.id && result.seconds === seconds).toBe(true);
  }
  for (const change of [{ inLibrary: false }, { sourceExcerpt: null }, { kind: "book" },
    { sourceStartSec: -1 }, { sourceStartSec: 130 }, { sourceStartSec: null }]) {
    expect(sourcePlaybackLink({ ...ref, ...change })).toBe("");
  }
});

test("窄窗主动消息展示单集和节目名称、播放时间与复制入口，原句可展开", async () => {
  using app = await open("./AssistantStudy.tsx", { platform: "macos", locale: "zh-CN", width: 490, height: 850,
    storage: { "assistant.scenario": "nudge" }, reducedMotion: true });
  await app.setViewport(490, 850);
  await settled(app, "assistant-source-expand-ep1");
  for (const name of ["ref-card-ep1", "source-copy-ep1", "source-play-ep1"]) fits(app, name, 490);
  const text = app.texts().join(" ");
  for (const label of ["从工具到服务", "技术访谈", "00:38", "复制原链接", "信息行业"]) expect(text).toContain(label);
  await shot(app, "nudge-source");
  await app.press("id:assistant-source-expand-ep1");
  await app.waitUntil(() => app.texts().join(" ").includes("收起"));
});
