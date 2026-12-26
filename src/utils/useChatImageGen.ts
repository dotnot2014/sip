/**
 * [INPUT]: visualBrief 指定本轮读图后的完整绘图方案。depends on nsh (computed, effect, signal), sipApi, appStore (unifiedSettings, notify), activity store (upsertClientActivity), imageArtifacts (ImageAspectRatio, InfographicStyleId, ImageStylePresetId, applyImageStyleToPrompt, extractImageRatioFromText, getImageStylePreset, hydrateImagePrefsFromSettings, resolveEffectiveImageStyle, serializeImageArtifactBlock, sharedImageRatio, sharedImageStyle, setSharedImageRatio, setSharedImageStyle), AiChatPrimitives (enrichImagePromptWithContext)
 * [OUTPUT]: exports ChatImageJobState, StartChatImageInput, imageJobsByTarget, activeBackgroundImageCount, useChatImageGen hook scoped by targetKey with non-blocking background execution, Activity Center sync, automatic NL ratio/style detection, default style resolution, and inline retry
 * [POS]: Shared per-target asynchronous background image-generation controller for Article, Media, and Book AI chat panels (parallels useChatVideoGen so drawing never blocks chat input or leaks across articles)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, signal } from "nsh";
import { sipApi } from "../api/client";
import { upsertClientActivity } from "../store/activity";
import { notify, unifiedSettings } from "../store/appStore";
import { classifyAiError } from "./aiErrorAction";
import { enrichImagePromptWithContext } from "../components/AiChatPrimitives";
import {
  applyImageStyleToPrompt,
  extractImageRatioFromText,
  getImageStylePreset,
  hydrateImagePrefsFromSettings,
  isInfographicLikePrompt,
  resolveEffectiveImageStyle,
  serializeImageArtifactBlock,
  setSharedImageRatio,
  setSharedImageStyle,
  sharedImageRatio,
  sharedImageStyle,
  type ImageAspectRatio,
  type InfographicStyleId,
  type ImageStylePresetId,
} from "./imageArtifacts";

export interface StartChatImageInput {
  /** Stable per-item scope key, e.g. "article:<id>", "media:<id>", "book:<id>". */
  targetKey?: string;
  prompt: string;
  /** User-facing raw prompt (without context/style wrapper) preserved for one-click ratio/style re-draws. */
  rawPrompt?: string;
  title?: string;
  body?: string;
  kindLabel?: string;
  aspectRatio?: ImageAspectRatio;
  style?: ImageStylePresetId;
  /** True when launched from the "画图解" button or style redraw actions. */
  isInfographic?: boolean;
  /** True when composer is explicitly in Draw mode. */
  isDrawMode?: boolean;
  /** Skip enrichImagePromptWithContext when prompt is already self-contained (e.g. from answer diagram). */
  skipContextEnrich?: boolean;
  visualBrief?: boolean;
  onOpen?: () => void;
  onSuccess: (markdown: string, modelLabel: string, targetKey: string) => void;
  onError: (errorMarkdown: string, targetKey: string) => void;
}

export interface ChatImageJobState {
  targetKey: string;
  requestId: string;
  title: string;
  prompt: string;
  aspectRatio: ImageAspectRatio;
  style: ImageStylePresetId;
  stageMessage: string;
  status: "running" | "error";
  error?: string;
  retryInput?: StartChatImageInput;
}

// Module-level registry so background image jobs survive view/article switches without blocking chat
export const imageJobsByTarget = signal<Record<string, ChatImageJobState>>({});
const cancelledImageRequests = new Set<string>();

export const activeBackgroundImageCount = computed(() =>
  Object.values(imageJobsByTarget()).filter((j) => j.status === "running").length
);

function setJobForTarget(targetKey: string, next: ChatImageJobState | null) {
  imageJobsByTarget.update((prev) => {
    const copy = { ...prev };
    if (next) copy[targetKey] = next;
    else delete copy[targetKey];
    return copy;
  });
}

function clipPromptPreview(raw: string, maxChars = 24): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + "…";
}

let settingsHydratedOnce = false;

export function useChatImageGen(getTargetKey?: () => string) {
  const resolveTargetKey = () => {
    const raw = getTargetKey?.().trim();
    return raw || "global";
  };

  effect(() => {
    const sub = unifiedSettings()?.subcast as Record<string, unknown> | undefined;
    if (!sub || settingsHydratedOnce) return;
    settingsHydratedOnce = true;
    hydrateImagePrefsFromSettings(sub);
  });

  const currentJob = computed<ChatImageJobState | null>(
    () => imageJobsByTarget()[resolveTargetKey()] ?? null
  );
  const busy = computed(() => currentJob()?.status === "running");
  const stageMessage = computed(() => currentJob()?.stageMessage ?? "");
  const failedJob = computed(() => {
    const j = currentJob();
    return j?.status === "error" ? j : null;
  });

  function dismissError(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = imageJobsByTarget()[key];
    if (cur?.status === "error") {
      setJobForTarget(key, null);
    }
  }

  async function cancel(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = imageJobsByTarget()[key];
    if (!cur || cur.status !== "running") return;
    cancelledImageRequests.add(cur.requestId);
    setJobForTarget(key, null);
    upsertClientActivity({
      id: cur.requestId,
      kind: "ai",
      title: `AI 生图 · ${cur.title || "当前内容"}`,
      message: "已停止生图",
      status: "done",
      progress: 0,
      targetKey: key,
      openLabel: "查看原对话",
      onOpen: cur.retryInput?.onOpen,
    });
    notify("已停止生图");
    try {
      await sipApi.cancelAiJob({ requestId: cur.requestId });
    } catch {
      // best-effort cancel
    }
  }

  async function start(input: StartChatImageInput) {
    const key = input.targetKey?.trim() || resolveTargetKey();
    if (imageJobsByTarget()[key]?.status === "running") {
      notify("当前内容正在后台生图中，无需重复发起");
      return;
    }

    const basePrompt = input.prompt.trim();
    if (!basePrompt) return;

    const rawPrompt = (input.rawPrompt ?? basePrompt).trim();
    const detectedRatio = extractImageRatioFromText(rawPrompt).ratio;
    const effectiveRatio: ImageAspectRatio =
      input.aspectRatio ?? detectedRatio ?? sharedImageRatio();

    const effectiveStyle: ImageStylePresetId = resolveEffectiveImageStyle({
      explicitStyle: input.style,
      rawPrompt,
      defaultStyle: sharedImageStyle(),
      isInfographic: input.isInfographic,
      isDrawMode: input.isDrawMode,
    });
    const directPrompt =
      effectiveStyle === "auto" &&
      !input.visualBrief &&
      !input.isInfographic &&
      !isInfographicLikePrompt(rawPrompt) &&
      Boolean(input.skipContextEnrich || input.isDrawMode || !input.body);
    const promptPreview = clipPromptPreview(rawPrompt, 24);
    const styleBadge =
      effectiveStyle !== "auto" ? `「${getImageStylePreset(effectiveStyle).label}」` : "";
    const mediaNoun = input.visualBrief
      ? "新图"
      : effectiveStyle !== "auto"
        ? "信息图"
        : directPrompt
          ? "图片"
          : "图解";
    const runningMessage = directPrompt
      ? `正在后台按你的提示词生成 ${effectiveRatio} 图片：「${promptPreview}」`
      : `正在后台绘制${styleBadge}${effectiveRatio} ${mediaNoun}…`;
    const activityRunningMessage = directPrompt
      ? `正在按提示词生成 ${effectiveRatio} 图片：「${promptPreview}」`
      : `正在生成${styleBadge}${effectiveRatio} ${mediaNoun}…`;

    const displayTitle = input.title?.trim() || "当前内容";
    const requestId = `image:${key}:${Date.now().toString(36)}`;
    const activityId = requestId;

    setJobForTarget(key, {
      targetKey: key,
      requestId,
      title: displayTitle,
      prompt: rawPrompt,
      aspectRatio: effectiveRatio,
      style: effectiveStyle,
      stageMessage: runningMessage,
      status: "running",
      retryInput: { ...input, aspectRatio: effectiveRatio, style: effectiveStyle },
    });

    upsertClientActivity({
      id: activityId,
      kind: "ai",
      title: `AI 生图 · ${displayTitle}`,
      message: activityRunningMessage,
      status: "running",
      progress: 0.35,
      targetKey: key,
      openLabel: "查看原对话",
      onOpen: input.onOpen,
      onCancel: () => void cancel(key),
    });

    try {
      const styledPrompt = applyImageStyleToPrompt(basePrompt, effectiveStyle);
      const finalPrompt = input.visualBrief || input.skipContextEnrich
        ? styledPrompt
        : enrichImagePromptWithContext(styledPrompt, {
            title: input.title,
            body: input.body,
            kindLabel: input.kindLabel,
          });

      const res = await sipApi.generateChatImage({
        prompt: finalPrompt,
        visualBrief: input.visualBrief,
        directPrompt: directPrompt || undefined,
        requestId,
        aspectRatio: effectiveRatio,
        style: effectiveStyle !== "auto" ? effectiveStyle : undefined,
      });

      if (cancelledImageRequests.has(requestId)) {
        cancelledImageRequests.delete(requestId);
        return;
      }

      const artifactMarkdown = serializeImageArtifactBlock({
        id: `img-${Date.now().toString(36)}`,
        title: input.title?.trim() || undefined,
        prompt: basePrompt,
        rawPrompt,
        revisedPrompt: res.revisedPrompt ?? undefined,
        fileUrl: res.fileUrl,
        path: res.path,
        aspectRatio: effectiveRatio,
        style: effectiveStyle,
        provider: res.provider,
        model: res.model,
        elapsedMs: res.elapsedMs,
      });

      const modelLabel = `${res.provider} · ${res.model} (${(res.elapsedMs / 1000).toFixed(1)}s)`;

      setJobForTarget(key, null);
      const imagePath = res.path;
      upsertClientActivity({
        id: activityId,
        kind: "ai",
        title: `AI 生图 · ${displayTitle}`,
        message: `${styleBadge}${effectiveRatio} ${mediaNoun}已生成`,
        status: "done",
        progress: 1,
        targetKey: key,
        artifactPath: imagePath || undefined,
        previewUrl: res.fileUrl || undefined,
        aspectRatio: effectiveRatio,
        fileExists: true,
        openLabel: "查看原对话",
        revealLabel: "打开文件夹",
        onOpen: input.onOpen,
        onReveal: imagePath
          ? () => {
              void sipApi.revealChatVideo(imagePath).catch((err) => {
                notify(`打开文件夹失败：${String(err)}`, "error");
              });
            }
          : undefined,
      });
      input.onSuccess(artifactMarkdown, modelLabel, key);
      notify(`${styleBadge}${effectiveRatio} ${mediaNoun}已生成，可在卡片下方一键换风格或比例`);
    } catch (e) {
      if (cancelledImageRequests.has(requestId)) {
        cancelledImageRequests.delete(requestId);
        return;
      }
      const msg = String(e).replace(/^Error:\s*/, "");
      setJobForTarget(key, {
        targetKey: key,
        requestId,
        title: displayTitle,
        prompt: rawPrompt,
        aspectRatio: effectiveRatio,
        style: effectiveStyle,
        stageMessage: `生图失败：${msg}`,
        status: "error",
        error: msg,
        retryInput: { ...input, aspectRatio: effectiveRatio, style: effectiveStyle },
      });
      upsertClientActivity({
        id: activityId,
        kind: "ai",
        title: `AI 生图 · ${displayTitle}`,
        message: `生图失败：${msg}`,
        status: "error",
        progress: 0,
        targetKey: key,
        openLabel: "查看原对话",
        onOpen: input.onOpen,
        onRetry: () => void start({ ...input, aspectRatio: effectiveRatio, style: effectiveStyle }),
      });
      input.onError(
        classifyAiError(msg)?.kind === "relogin"
          ? `生图失败：${msg}\n\n请点击下方按钮前往「设置 → AI 模型」重新登录后再试。`
          : `生图失败：${msg}\n\n你可以在「设置 → AI 模型 → 按场景分配 → 对话生图与视觉图解」中切换或配置生图模型。`,
        key
      );
      notify(`生图失败：${msg}`, "error");
    }
  }

  function retry(explicitKey?: string) {
    const key = explicitKey || resolveTargetKey();
    const cur = imageJobsByTarget()[key];
    if (cur?.retryInput) {
      void start(cur.retryInput);
    }
  }

  return {
    ratio: sharedImageRatio,
    setRatio: setSharedImageRatio,
    style: sharedImageStyle as () => InfographicStyleId,
    setStyle: setSharedImageStyle,
    currentJob,
    busy,
    stageMessage,
    failedJob,
    start,
    cancel,
    dismissError,
    retry,
  };
}
