/**
 * [INPUT]: depends on computed, signal from "nsh", sipApi from ../api/client, notify/notifyFileSaved from ./appStore, DailyBriefingPayload from ../types, resolveActiveTtsProfile from ../utils/ttsCatalog, and sipTts from ../utils/ttsController
 * [OUTPUT]: exports BRIEFING_TTS_OWNER, BriefingAudioSegment, activeBriefingPayload, briefingAudioSegments, isBriefingAudioActive, isBriefingAudioPlaying, currentBriefingSegment, briefingAudioExporting, briefingAudioExportStage, briefingAudioExportProgress, briefingAudioExportDone, buildNaturalBriefingScript, startBriefingAudio, toggleBriefingAudio, togglePauseBriefingAudio, prevBriefingSegment, nextBriefingSegment, stopBriefingAudio, exportBriefingAudio, cancelBriefingAudioExport
 * [POS]: Global persistent Daily Briefing audio session enabling natural podcast-style narration, cross-page continuous playback, live card highlighting, and one-click jump to the spoken article
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal } from "nsh";
import { sipApi } from "../api/client";
import type { DailyBriefingPayload } from "../types";
import { resolveActiveTtsProfile } from "../utils/ttsCatalog";
import { sipTts, type TtsItem } from "../utils/ttsController";
import { notify, notifyFileSaved } from "./appStore";
import { stopGlobalEpisode } from "./globalAudio";

export const BRIEFING_TTS_OWNER = "daily-briefing-audio";

export interface BriefingAudioSegment extends TtsItem {
  section: "intro" | "deep" | "brief" | "outro";
  label: string;
  tag?: string;
  image?: string | null;
  articleId?: string;
  sourceName?: string;
  isExternal?: boolean;
}

export const activeBriefingPayload = signal<DailyBriefingPayload | null>(null);
export const briefingAudioSegments = signal<BriefingAudioSegment[]>([]);

export const isBriefingAudioActive = computed(() => {
  if (sipTts.ownerId() !== BRIEFING_TTS_OWNER) return false;
  const st = sipTts.state();
  return st === "playing" || st === "paused" || st === "loading";
});

export const isBriefingAudioPlaying = computed(() => {
  if (sipTts.ownerId() !== BRIEFING_TTS_OWNER) return false;
  const st = sipTts.state();
  return st === "playing" || st === "loading";
});

export const currentBriefingSegment = computed<BriefingAudioSegment | null>(() => {
  if (!isBriefingAudioActive()) return null;
  const segs = briefingAudioSegments();
  if (segs.length === 0) return null;
  const idx = Math.max(0, Math.min(sipTts.index(), segs.length - 1));
  return segs[idx] ?? null;
});

function timeGreeting(): string {
  const h = new Date().getHours();
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

function cleanSpoken(raw?: string | null): string {
  return (raw ?? "")
    .replace(/\s+/g, " ")
    .replace(/[•·|]+/g, "，")
    .trim();
}

const DEEP_TRANSITIONS = [
  "先来看今天最值得花时间细品的一篇",
  "接着看第二篇颇有启发的长文",
  "第三篇焦点",
  "还有一篇值得留意的深度观察",
];

/**
 * Turns the 3+10 Daily Briefing into a natural, podcast-style spoken script
 * with smooth editorial transitions instead of robotic numbered list recitals.
 */
export function buildNaturalBriefingScript(cur: DailyBriefingPayload): BriefingAudioSegment[] {
  const segments: BriefingAudioSegment[] = [];
  const headline = cleanSpoken(cur.headline);
  const subhead = cleanSpoken(cur.subhead);
  const fallbackCover =
    cur.deepReads.find((d) => d.image)?.image ??
    cur.briefs.find((b) => b.image)?.image ??
    null;

  segments.push({
    id: `intro-${cur.date}`,
    section: "intro",
    tag: "开场",
    image: fallbackCover,
    label: `第 ${cur.issueNumber} 期 · ${headline || "今日细品"}`,
    text: `${timeGreeting()}，欢迎收听今日细品第 ${cur.issueNumber} 期，今天是 ${cur.date} ${cur.weekday}。${
      headline ? `今天的焦点是：${headline}。` : ""
    }${subhead ? `${subhead}。` : ""}接下来用几分钟，带你听完今天的重点。`,
  });

  cur.deepReads.forEach((d, idx) => {
    const lead = DEEP_TRANSITIONS[idx] ?? `接下来看来自 ${cleanSpoken(d.sourceName)} 的文章`;
    const source = cleanSpoken(d.sourceName);
    const title = cleanSpoken(d.title);
    const hook = cleanSpoken(d.hook);
    const why = cleanSpoken(d.why);
    const whyPart = why && why !== hook ? `值得读的原因在于：${why}。` : "";
    segments.push({
      id: `deep-${d.id}`,
      section: "deep",
      tag: d.tag || "深度精读",
      image: d.image ?? null,
      articleId: d.id,
      sourceName: d.sourceName,
      isExternal: d.isExternal,
      label: title || d.title,
      text: `${lead}，来自 ${source}，标题是《${title}》。${hook}。${whyPart}`,
    });
  });

  if (cur.briefs.length > 0) {
    let lastGroup = "";
    cur.briefs.forEach((b, idx) => {
      const group = cleanSpoken(b.group);
      const head = cleanSpoken(b.headline);
      const summary = cleanSpoken(b.summary);
      let prefix = "";
      if (idx === 0) {
        prefix = group
          ? `下面快速扫一遍今天的行业速览。先看${group}方向：`
          : "下面快速扫一遍今天的行业速览。";
      } else if (group && group !== lastGroup) {
        prefix = `转到${group}方面，`;
      } else if (idx % 2 === 1) {
        prefix = "另外，";
      } else {
        prefix = "再看一条，";
      }
      lastGroup = group;
      segments.push({
        id: `brief-${b.id}`,
        section: "brief",
        tag: b.group || "速览",
        image: b.image ?? null,
        articleId: b.articleIds?.[0] || b.id,
        sourceName: b.sources?.[0],
        isExternal: b.isExternal,
        label: head || b.headline,
        text: `${prefix}${head}。${summary}`,
      });
    });
  }

  segments.push({
    id: `outro-${cur.date}`,
    section: "outro",
    tag: "结语",
    image: fallbackCover,
    label: "本期播报结束",
    text: "以上就是今天今日细品的全部内容。听到感兴趣的话题，随时点一下就能跳进原文继续深读，祝你今天顺心。",
  });

  return segments;
}

export function startBriefingAudio(cur: DailyBriefingPayload, startAtArticleId?: string) {
  stopGlobalEpisode();
  const segments = buildNaturalBriefingScript(cur);
  activeBriefingPayload.set(cur);
  briefingAudioSegments.set(segments);
  let startIndex = 0;
  if (startAtArticleId) {
    const found = segments.findIndex((s) => s.articleId === startAtArticleId);
    if (found >= 0) startIndex = found;
  }
  sipTts.start({
    ownerId: BRIEFING_TTS_OWNER,
    items: segments,
    index: startIndex,
  });
}

export function toggleBriefingAudio(cur: DailyBriefingPayload | null) {
  if (!cur) return;
  if (sipTts.ownerId() === BRIEFING_TTS_OWNER) {
    const st = sipTts.state();
    if (st === "playing" || st === "loading") {
      sipTts.pause();
      return;
    }
    if (st === "paused") {
      sipTts.toggle();
      return;
    }
  }
  startBriefingAudio(cur);
}

export function togglePauseBriefingAudio() {
  if (sipTts.ownerId() !== BRIEFING_TTS_OWNER) return;
  sipTts.toggle();
}

export function prevBriefingSegment() {
  if (sipTts.ownerId() !== BRIEFING_TTS_OWNER) return;
  const idx = sipTts.index();
  if (idx > 0) sipTts.seek(idx - 1);
}

export function nextBriefingSegment() {
  if (sipTts.ownerId() !== BRIEFING_TTS_OWNER) return;
  const segs = briefingAudioSegments();
  const idx = sipTts.index();
  if (idx + 1 < segs.length) sipTts.seek(idx + 1);
}

export function stopBriefingAudio() {
  sipTts.stop(BRIEFING_TTS_OWNER);
}

export const briefingAudioExporting = signal(false);
export const briefingAudioExportStage = signal("");
export const briefingAudioExportProgress = signal(0);
export const briefingAudioExportDone = signal(false);

let exportRunId = 0;
let exportDoneTimer: ReturnType<typeof setTimeout> | null = null;

function formatExportDuration(sec: number): string {
  const totalSec = Math.max(1, Math.round(sec));
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  if (mins <= 0) return `${rem}秒`;
  return rem > 0 ? `${mins}分${rem}秒` : `${mins}分钟`;
}

export function cancelBriefingAudioExport() {
  if (!briefingAudioExporting()) return;
  exportRunId += 1;
  briefingAudioExporting.set(false);
  briefingAudioExportStage.set("");
  briefingAudioExportProgress.set(0);
  notify("已取消下载早报音频");
}

export async function exportBriefingAudio(payload?: DailyBriefingPayload | null) {
  if (briefingAudioExporting()) {
    cancelBriefingAudioExport();
    return;
  }

  const target = payload ?? activeBriefingPayload();
  if (!target) {
    notify("暂无可导出的早报内容", "error");
    return;
  }

  const activeSegs = briefingAudioSegments();
  const segments =
    target === activeBriefingPayload() && activeSegs.length > 0
      ? activeSegs
      : buildNaturalBriefingScript(target);

  if (segments.length === 0) {
    notify("暂无可导出的早报音频段落", "error");
    return;
  }

  if (exportDoneTimer) {
    clearTimeout(exportDoneTimer);
    exportDoneTimer = null;
  }
  briefingAudioExportDone.set(false);

  const runId = ++exportRunId;
  const profile = isBriefingAudioActive() ? sipTts.profile() : resolveActiveTtsProfile();
  const isLocalEngine =
    profile.engine === "local" || profile.engine === "macos" || profile.engine === "system";
  const concurrency = isLocalEngine ? 1 : 2;
  const total = segments.length;
  const resolvedPaths: string[] = new Array(total);

  briefingAudioExporting.set(true);
  briefingAudioExportProgress.set(0);
  briefingAudioExportStage.set(`合成语音 0/${total}`);

  try {
    let nextIdx = 0;
    let doneCount = 0;

    const worker = async () => {
      while (true) {
        if (runId !== exportRunId) return;
        const i = nextIdx++;
        if (i >= total) return;
        const seg = segments[i];
        const filePath = await sipTts.ensureSegmentFile(profile, seg.text);
        if (runId !== exportRunId) return;
        resolvedPaths[i] = filePath;
        doneCount += 1;
        briefingAudioExportProgress.set(doneCount / (total + 1));
        briefingAudioExportStage.set(`合成语音 ${doneCount}/${total}`);
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker());
    await Promise.all(workers);
    if (runId !== exportRunId) return;

    briefingAudioExportStage.set("响度均衡与合成…");
    briefingAudioExportProgress.set(total / (total + 1));

    const res = await sipApi.exportBriefingAudio({
      title: `今日细品 第 ${target.issueNumber} 期 · ${target.date}`,
      date: target.date,
      artist: "Sip · 细品",
      album: "今日早报",
      segments: segments.map((s, idx) => ({
        path: resolvedPaths[idx],
        label: s.label,
        section: s.section,
      })),
    });
    if (runId !== exportRunId) return;

    briefingAudioExportProgress.set(1);
    briefingAudioExportDone.set(true);
    exportDoneTimer = setTimeout(() => {
      exportDoneTimer = null;
      briefingAudioExportDone.set(false);
    }, 2600);

    const durLabel = formatExportDuration(res.durationSec);
    notifyFileSaved(
      `完整早报已保存至「下载」· ${res.fileName}（${durLabel} · ${res.chaptersCount} 章）`,
      res.path
    );
  } catch (e) {
    if (runId !== exportRunId) return;
    notify(`导出早报音频失败：${String(e instanceof Error ? e.message : e)}`, "error");
  } finally {
    if (runId === exportRunId) {
      briefingAudioExporting.set(false);
      briefingAudioExportStage.set("");
      briefingAudioExportProgress.set(0);
    }
  }
}
