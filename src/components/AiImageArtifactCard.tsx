/**
 * [INPUT]: imageArtifacts 提供生图结果。mediaContextMenu 提供文件操作。
 * [OUTPUT]: 点击原图预览。工具栏可下载、复制、定位和重画。另提供进度和失败重试。
 * [POS]: 助理与三类伴读共用。缺少宿主回调时使用全局灯箱。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { t } from "../utils/i18n";
import { Image, signal, Text, View } from "nsh";
import { openImageLightbox, openAiProviderSettings } from "../store/appStore";
import { classifyAiError } from "../utils/aiErrorAction";
import { showImageContextMenu, copyImageToClipboard, downloadMediaAsset, isLocalImage, revealImage } from "../utils/mediaContextMenu";
import {
  getImageStylePreset,
  normalizeInfographicStyle,
  type AiImageArtifactData,
  type ImageAspectRatio,
  type InfographicStyleId,
} from "../utils/imageArtifacts";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Download,
  Clapperboard,
  Copy,
  FolderOpen,
  Ico,
  ImageIcon,
  Maximize2,
  Palette,
} from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipTooltip } from "./SipTooltip";

export interface AiImageArtifactCardProps {
  image: () => AiImageArtifactData;
  onImagePress?: (event: { image: { src: string } }) => void;
  onOpenRedrawDialog?: (image: AiImageArtifactData) => void;
  onTurnIntoVideo?: (image: AiImageArtifactData) => void;
}

function ratioToNumeric(ratio: ImageAspectRatio): number {
  if (ratio === "16:9") return 16 / 9;
  if (ratio === "9:16") return 9 / 16;
  if (ratio === "3:4") return 3 / 4;
  if (ratio === "4:3") return 4 / 3;
  return 1;
}

export function AiImageArtifactCard(props: AiImageArtifactCardProps) {
  const boxWidth = signal(340);
  const aspect = signal(ratioToNumeric(props.image().aspectRatio));
  const src = () => props.image().fileUrl;

  const imgHeight = () => {
    const w = Math.max(160, boxWidth());
    const a = aspect();
    if (!Number.isFinite(a) || a <= 0) return 260;
    return Math.max(150, Math.min(460, Math.round(w / a)));
  };

  const currentStyleId = (): InfographicStyleId | null => {
    const st = props.image().style;
    if (!st || st === "auto") return null;
    return normalizeInfographicStyle(st);
  };

  const styleLabel = () => {
    const id = currentStyleId();
    return id ? getImageStylePreset(id).label : "";
  };

  function openLightbox() {
    if (props.onImagePress) props.onImagePress({ image: { src: src() } });
    else openImageLightbox([src()], 0, { captions: [props.image().title] });
  }

  return (
    <View class="rounded-xl border border-border/80 bg-card overflow-hidden my-1">
      {/* Header bar */}
      <View class="flex-row items-center justify-between gap-2 px-3 py-2 border-b border-border/50 bg-secondary/25">
        <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
          <Ico icon={ImageIcon} size={13} class={SIP_ACCENT.icon} />
          <Text class="text-[12px] font-semibold text-foreground line-clamp-1">
            {props.image().title || "AI 生成图解"}
          </Text>
        </View>
        <View class="flex-row items-center gap-1 shrink-0">
          <View class="px-1.5 py-0.5 rounded bg-secondary/70">
            <Text class="text-[10px] font-medium text-foreground">
              {props.image().aspectRatio}
            </Text>
          </View>
          <If when={Boolean(styleLabel())}>
            <View class="px-1.5 py-0.5 rounded bg-secondary/70">
              <Text class="text-[10px] text-muted-foreground">{styleLabel()}</Text>
            </View>
          </If>
        </View>
      </View>

      {/* Clickable full-bleed preview */}
      <View
        onLayout={(e) => {
          if (e.bounds.size.width > 80) boxWidth.set(Math.floor(e.bounds.size.width));
        }}
        testID="image-card-preview" accessibilityLabel={t("imageAction.zoom")}
        onPress={openLightbox}
        onContextMenu={(e) => {
          const img = props.image();
          showImageContextMenu(
            {
              src: img.fileUrl,
              title: img.title || "AI 生成图解",
              onZoom: openLightbox,
            },
            e.pagePosition
          );
        }}
        role="button"
        style={{ cursor: "pointer" }}
        class="w-full bg-muted/35 items-center justify-center active:opacity-90"
      >
        <Image
          src={props.image().fileUrl}
          onLoad={(e) => {
            if (e.size.width > 0 && e.size.height > 0) {
              aspect.set(e.size.width / e.size.height);
            }
          }}
          style={{ width: boxWidth(), height: imgHeight(), pointerEvents: "none" }}
          class="object-contain"
        />
      </View>

      <View class="flex-row flex-wrap items-center justify-between gap-1 px-2 py-2 border-t border-border/50 bg-card">
        <View class="flex-row items-center gap-0.5">
          <View role="button" testID="image-card-zoom" accessibilityLabel={t("imageAction.zoom")}
            tooltip={<SipTooltip label={t("imageAction.zoom")} />} onPress={openLightbox}
            class="w-7 h-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75" style={{ cursor: "pointer" }}>
            <Ico icon={Maximize2} size={14} class="text-muted-foreground" />
          </View>
          <View role="button" testID="image-card-download" accessibilityLabel={t("imageAction.download")}
            tooltip={<SipTooltip label={t("imageAction.download")} />}
            onPress={() => void downloadMediaAsset({ url: src(), kind: "image", title: props.image().title })}
            class="w-7 h-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75" style={{ cursor: "pointer" }}>
            <Ico icon={Download} size={14} class="text-muted-foreground" />
          </View>
          <View role="button" testID="image-card-copy" accessibilityLabel={t("imageAction.copy")}
            tooltip={<SipTooltip label={t("imageAction.copy")} />} onPress={() => void copyImageToClipboard(src())}
            class="w-7 h-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75" style={{ cursor: "pointer" }}>
            <Ico icon={Copy} size={14} class="text-muted-foreground" />
          </View>
          <If when={isLocalImage(src())}>
            <View role="button" testID="image-card-reveal" accessibilityLabel={t("imageAction.reveal")}
              tooltip={<SipTooltip label={t("imageAction.reveal")} />} onPress={() => void revealImage(src())}
              class="w-7 h-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75" style={{ cursor: "pointer" }}>
              <Ico icon={FolderOpen} size={14} class="text-muted-foreground" />
            </View>
          </If>
        </View>
        <View class="flex-row flex-wrap items-center gap-1.5">
          <If when={Boolean(props.onOpenRedrawDialog)}>
            <View
              role="button"
              testID="image-card-redraw-btn"
              style={{ cursor: "pointer" }}
              onPress={() => props.onOpenRedrawDialog?.(props.image())}
              class="flex-row items-center gap-1 rounded-md border border-border/70 bg-secondary/40 hover:bg-secondary/80 px-2.5 py-1 active:opacity-75"
            >
              <SipTooltip label="打开配置弹窗，换风格或画幅重新生成" />
              <Ico icon={Palette} size={11.5} class="text-muted-foreground" />
              <Text class="text-[11px] font-medium text-foreground">换风格重画</Text>
            </View>
          </If>

          <If when={Boolean(props.onTurnIntoVideo)}>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onTurnIntoVideo?.(props.image())}
              class="flex-row items-center gap-1 rounded-md border border-primary/35 bg-primary/10 hover:bg-primary/15 px-2.5 py-1 active:opacity-75"
            >
              <SipTooltip label="延续当前构图比例，生成配套讲解视频" />
              <Ico icon={Clapperboard} size={11.5} class={SIP_ACCENT.icon} />
              <Text class="text-[11px] font-medium text-foreground">做视频</Text>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}

export function ImageGenProgressBar(props: {
  message: () => string;
  aspectRatio: () => ImageAspectRatio;
}) {
  return (
    <View class="rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5 gap-1.5 my-1">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-2 min-w-0 flex-1">
          <SipSpinner size={12} color={SIP_ACCENT.mark} />
          <Text class="flex-1 min-w-0 text-[12px] font-medium text-foreground line-clamp-1">
            {props.message() || "正在后台生图…"}
          </Text>
        </View>
        <View class="px-1.5 py-0.5 rounded bg-secondary/70" style={{ flexShrink: 0 }}>
          <Text class="text-[10px] font-medium text-foreground">{props.aspectRatio()}</Text>
        </View>
      </View>
      <Text class="text-[10.5px] text-muted-foreground">
        后台生图中，可继续提问或切换其他内容，完成后自动回写本对话
      </Text>
    </View>
  );
}

export function ImageGenErrorCard(props: {
  message: () => string;
  onRetry: () => void;
  onDismiss: () => void;
  onOpenSettings?: (providerId?: string, subTab?: "engines" | "scenarios") => void;
}) {
  const guidance = () => classifyAiError(props.message());
  const openSettings = () => {
    const g = guidance();
    if (!g) return;
    if (props.onOpenSettings) props.onOpenSettings(g.providerId, g.subTab);
    else openAiProviderSettings(g.providerId, g.subTab);
  };
  return (
    <View class="rounded-xl border border-red-300/60 dark:border-red-900/60 bg-red-50/70 dark:bg-red-950/35 px-3 py-2.5 gap-2 my-1">
      <If
        when={Boolean(guidance())}
        else={
          <View class="flex-row items-center justify-between gap-2">
            <Text class="flex-1 min-w-0 text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
              {props.message()}
            </Text>
            <View class="flex-row items-center gap-1.5" style={{ flexShrink: 0 }}>
              <View
                testID="image-gen-error-retry"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => props.onRetry()}
                class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
              >
                <Text class="text-[11px] font-medium text-primary-foreground">重试</Text>
              </View>
              <View
                testID="image-gen-error-dismiss"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => props.onDismiss()}
                class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
              >
                <Text class="text-[11px] text-foreground">关闭</Text>
              </View>
            </View>
          </View>
        }
      >
        <View class="gap-2">
          <Text class="text-[11.5px] leading-[17px] text-red-700 dark:text-red-300">
            {props.message()}
          </Text>
          <View class="flex-row items-center justify-end gap-1.5">
            <View
              testID="image-gen-error-primary"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={openSettings}
              class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:opacity-75"
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {guidance()?.label ?? "去配置模型"}
              </Text>
            </View>
            <View
              testID="image-gen-error-retry"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onRetry()}
              class="px-2 py-1 rounded-md bg-secondary/80 hover:bg-secondary active:opacity-75"
            >
              <Text class="text-[11px] text-foreground">重试</Text>
            </View>
            <View
              testID="image-gen-error-dismiss"
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => props.onDismiss()}
              class="px-2 py-1 rounded-md hover:bg-secondary/70 active:opacity-75"
            >
              <Text class="text-[11px] text-muted-foreground">关闭</Text>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
