/**
 * [INPUT]: YouTube 页面 DOM 文档。
 * [OUTPUT]: 读取 YouTube 自渲染的转写面板字幕，并安全展开/恢复说明区，作为 timedtext 失败时的多重兜底。
 * [POS]: 吸收自乔木剪藏 youtube-dom-transcript.ts，兼容旧版 searchable-transcript 与新版 PAmodern_transcript_view。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { CaptionCue } from "./types.ts";

const PANEL_SELECTOR =
  'ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-searchable-transcript"], ytd-engagement-panel-section-list-renderer[target-id="PAmodern_transcript_view"]';
const SEGMENT_SELECTOR = "ytd-transcript-segment-renderer, transcript-segment-view-model";
const EXPANDED = "ENGAGEMENT_PANEL_VISIBILITY_EXPANDED";
const SECTION_SELECTOR = "ytd-video-description-transcript-section-renderer";
const OPENER_WORDS =
  /transcript|转写|轉寫|转文字|轉文字|文字起こし|스크립트|transcripci|transkript|транскрип/i;
const CLOSE_WORDS = /关闭|關閉|close|hide|隠す|닫기|收起/i;
const TRANSCRIPT_WORDS =
  /transcript|转写|轉寫|文字起こし|스크립트|transcripción|transcription|транскрип/i;
export const AUTO_PANEL_ATTRIBUTE = "data-sip-auto-transcript";

export function parseClockToSeconds(raw: string): number | null {
  const clean = (raw || "").trim();
  const m = clean.match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = m[1] ? Number(m[1]) : 0;
  const min = Number(m[2]);
  const sec = Number(m[3]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || !Number.isFinite(sec)) return null;
  return h * 3600 + min * 60 + sec;
}

export function findTranscriptPanel(doc: Document): Element | null {
  const holder = doc.querySelector(SEGMENT_SELECTOR)?.closest("ytd-engagement-panel-section-list-renderer");
  if (holder) return holder;
  const panels = Array.from(doc.querySelectorAll(PANEL_SELECTOR));
  return panels.find((p) => p.getAttribute("visibility") === EXPANDED) ?? panels[0] ?? null;
}

export function isTranscriptPanelOpen(doc: Document): boolean {
  return (
    Array.from(doc.querySelectorAll(PANEL_SELECTOR)).some((p) => p.getAttribute("visibility") === EXPANDED) ||
    Boolean(doc.querySelector(SEGMENT_SELECTOR))
  );
}

export function readDomTranscriptCues(doc: Document): CaptionCue[] {
  const rows = Array.from(doc.querySelectorAll(SEGMENT_SELECTOR));
  const rawCues: Array<{ start: number; text: string }> = [];
  for (const row of rows) {
    const timeEl = row.querySelector(
      ".segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp, [class*='timestamp' i]",
    );
    const textEl = row.querySelector(
      ".segment-text, yt-formatted-string.segment-text, .ytwTranscriptSegmentViewModelHost span[role='text'], [class*='segment-text' i]",
    );
    const start = parseClockToSeconds(timeEl?.textContent ?? "");
    let text = (textEl?.textContent ?? "").replace(/\s+/g, " ").trim();
    if (!text && timeEl?.textContent) {
      text = (row.textContent ?? "").replace(timeEl.textContent, "").replace(/\s+/g, " ").trim();
    }
    if (start !== null && text) {
      rawCues.push({ start, text });
    }
  }
  return rawCues.map((c, idx) => {
    const next = rawCues[idx + 1]?.start;
    const end = next !== undefined && next > c.start ? Math.min(next, c.start + 12) : c.start + 3;
    return { start: c.start, end, text: c.text };
  });
}

let expandAttempts = 0;
let lastExpandAt = 0;
let expandedByUs = false;

export function resetDomTranscriptState(): void {
  expandAttempts = 0;
  lastExpandAt = 0;
  expandedByUs = false;
}

function getDescriptionExpander(doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(
    "ytd-watch-metadata ytd-text-inline-expander, #description ytd-text-inline-expander, ytd-text-inline-expander",
  );
}

export function restoreDescriptionSafely(doc: Document): void {
  if (!expandedByUs) return;
  expandedByUs = false;
  setTimeout(() => {
    const box = getDescriptionExpander(doc);
    if (box?.hasAttribute("is-expanded")) {
      box.querySelector<HTMLElement>("#collapse")?.click();
    }
  }, 500);
}

export function openTranscriptPanelSafely(doc: Document): boolean {
  if (isTranscriptPanelOpen(doc)) return false;
  const usable = (btn: HTMLButtonElement) =>
    !CLOSE_WORDS.test(btn.getAttribute("aria-label") || "") &&
    !btn.closest('ytd-engagement-panel-section-list-renderer:not([visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"])') &&
    !btn.closest(".sip-ext-root");

  const opener =
    Array.from(doc.querySelectorAll<HTMLButtonElement>(`${SECTION_SELECTOR} button`)).find(usable) ??
    Array.from(doc.querySelectorAll<HTMLButtonElement>("button")).find(
      (btn) => OPENER_WORDS.test(btn.getAttribute("aria-label") || "") && usable(btn),
    );

  if (!opener) {
    const now = Date.now();
    const box = getDescriptionExpander(doc);
    if (box && !box.hasAttribute("is-expanded") && expandAttempts < 6 && now - lastExpandAt >= 2500) {
      const more = box.querySelector<HTMLElement>("#expand");
      if (more) {
        expandAttempts++;
        lastExpandAt = now;
        expandedByUs = true;
        more.click();
      }
    }
    return false;
  }

  opener.click();
  restoreDescriptionSafely(doc);
  return true;
}

export function selectTranscriptChipIfNeeded(doc: Document): boolean {
  const scope = findTranscriptPanel(doc);
  const chips = Array.from(scope?.querySelectorAll<HTMLElement>("chip-view-model button") ?? []);
  const chip =
    chips.find((b) => TRANSCRIPT_WORDS.test((b.textContent || "") + (b.getAttribute("aria-label") || ""))) ??
    (chips.length > 1 ? chips[chips.length - 1] : undefined);
  if (!chip) return false;
  if (
    chip.querySelector('[class*="ChipShapeActive"]') ||
    chip.parentElement?.querySelector('[class*="ChipShapeActive"]')
  ) {
    return false;
  }
  chip.click();
  return true;
}

export function markAutoOpenedPanel(doc: Document, hide: boolean): void {
  const panel = findTranscriptPanel(doc);
  if (!panel) return;
  if (hide) panel.setAttribute(AUTO_PANEL_ATTRIBUTE, "1");
  else panel.removeAttribute(AUTO_PANEL_ATTRIBUTE);
}

export function releaseAutoPanel(doc: Document): void {
  const panel = doc.querySelector(`[${AUTO_PANEL_ATTRIBUTE}]`);
  if (panel && panel.getAttribute("visibility") !== EXPANDED) {
    panel.removeAttribute(AUTO_PANEL_ATTRIBUTE);
  }
}
