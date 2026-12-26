/**
 * [INPUT]: globalShortcuts 显示本机组合键。depends on Image/keymap/openUrl/signal/effect/Text/Video/View/WebView from "nsh", Dialog from "nsh/base", Icons (ChevronLeft, ChevronRight, ExternalLink, Globe, Ico, X), SocialVideoMeta from "../types", escapeDismissTick/lightboxNavTick/lightboxActionTick from "../store/appStore", copyImageToClipboard/downloadMediaAsset/showImageContextMenu/showVideoContextMenu from "../utils/mediaContextMenu", and MAC_SAFARI_UA/resolveSocialMediaUrl/unwrapSocialProxyUrl from "../utils/socialMeta"
 * [OUTPUT]: 放大后拖动图片。工具栏复制和下载当前页。多来源图库按当前页打开原帖。Pinterest 大图失败时回退到预览图。exports MediaLightbox component for full-screen image gallery zoom (←/→/H/L/Home/End + =/-/0 zoom + ⌘C copy + ⌘S download + O open external + native right-click copy/download menus + optional captions + click blank to close) and full-screen video playback with Safari WKWebView fallback
 * [POS]: Shared full-screen Dialog lightbox mounted globally in SipShell and for video playback in SocialVideoPlayer
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { t } from "../utils/i18n";
import { formatGlobalShortcutLabel } from "../utils/globalShortcuts";
import { effect, Image, keymap, PanResponder, windowSize, openUrl, signal, Text, Video, View, WebView } from "nsh";
import { Dialog } from "nsh/base";
import { escapeDismissTick, lightboxActionTick, lightboxNavTick } from "../store/appStore";
import type { SocialVideoMeta } from "../types";
import {
  copyImageToClipboard,
  downloadMediaAsset,
  showImageContextMenu,
  showVideoContextMenu,
} from "../utils/mediaContextMenu";
import { MAC_SAFARI_UA, pinterestThumbnail, resolveSocialMediaUrl, unwrapSocialProxyUrl } from "../utils/socialMeta";
import { Copy, Download, ChevronLeft, ChevronRight, ExternalLink, Globe, Ico, X } from "./Icons";
import { SipTooltip } from "./SipTooltip";

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3] as const;

export interface MediaLightboxProps {
  open: () => boolean;
  images?: () => string[];
  captions?: () => (string | null | undefined)[];
  index?: () => number;
  onIndexChange?: (nextIdx: number) => void;
  video?: () => SocialVideoMeta | null;
  originUrl?: () => string | null;
  preferOrigin?: () => boolean;
  title?: () => string | undefined;
  onClose: () => void;
}

export function MediaLightbox(props: MediaLightboxProps) {
  const videoFailed = signal(false);
  const webFallback = signal(false);
  const webError = signal(false);
  const zoom = signal(1);
  const narrow = () => windowSize().width < 580;
  const pan = signal({ x: 0, y: 0 });
  let origin = pan();
  let frame = { width: 0, height: 0 };
  const drag = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (_e, g) => zoom() > 1 && Math.hypot(g.dx, g.dy) > 3,
    onPanResponderGrant: () => { origin = pan(); },
    onPanResponderMove: (_e, g) => {
      const limit = (d: number, size: number) => {
        const edge = size * (zoom() - 1) / 2;
        return Math.min(edge, Math.max(-edge, d));
      };
      pan.set({ x: limit(origin.x + g.dx, frame.width), y: limit(origin.y + g.dy, frame.height) });
    },
  });

  const imageList = () => props.images?.() ?? [];
  const activeVideo = () => props.video?.() ?? null;
  const totalImages = () => imageList().length;
  const activeIdx = () => {
    const total = totalImages();
    if (total === 0) return 0;
    const raw = props.index?.() ?? 0;
    return Math.max(0, Math.min(total - 1, raw));
  };
  const failedImage = signal("");
  const activeImageSrc = () => {
    const src = imageList()[activeIdx()] ?? "";
    return failedImage() === src ? (pinterestThumbnail(src) ?? src) : src;
  };
  const activeCaption = () => (props.captions?.()[activeIdx()] ?? "").trim();

  function copyCurrent() {
    const src = activeImageSrc();
    if (src) void copyImageToClipboard(src, { referer: props.originUrl?.() ?? undefined });
  }
  function saveCurrent() {
    const src = activeImageSrc();
    if (src) void downloadMediaAsset({ url: src, kind: "image", title: activeCaption() || props.title?.(), originUrl: props.originUrl?.() ?? null });
  }
  function imageMenu(pos: { x: number; y: number }) {
    const src = activeImageSrc();
    if (!activeVideo() && src) showImageContextMenu({ src, title: activeCaption() || props.title?.(), originUrl: props.originUrl?.() ?? null }, pos);
  }

  effect(() => { void zoom(); pan.set({ x: 0, y: 0 }); });

  let lastNavN = lightboxNavTick().n;
  let lastActionN = lightboxActionTick().n;
  let lastEscTick = escapeDismissTick();

  function zoomIn() {
    const cur = zoom();
    const next = ZOOM_STEPS.find((s) => s > cur + 0.01);
    if (next !== undefined) zoom.set(next);
  }

  function zoomOut() {
    const cur = zoom();
    for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
      if (ZOOM_STEPS[i] < cur - 0.01) {
        zoom.set(ZOOM_STEPS[i]);
        return;
      }
    }
  }

  function zoomReset() {
    zoom.set(1);
  }

  effect(() => {
    const _v = activeVideo()?.url;
    const _o = props.open();
    videoFailed.set(false);
    webFallback.set(false);
    webError.set(false);
  });

  effect(() => {
    const _o = props.open();
    const _i = activeIdx();
    zoom.set(1);
    failedImage.set("");
  });

  effect(() => {
    const tick = lightboxNavTick();
    if (tick.n !== lastNavN) {
      lastNavN = tick.n;
      if (props.open() && !activeVideo() && totalImages() > 1) {
        stepImage(tick.dir);
      }
    }
  });

  effect(() => {
    const act = lightboxActionTick();
    if (act.n !== lastActionN) {
      lastActionN = act.n;
      if (!props.open()) return;
      if (act.kind === "openExternal") {
        const href = externalHref();
        if (href) void openUrl(href);
        return;
      }
      if (activeVideo()) return;
      if (act.kind === "zoomIn") zoomIn();
      else if (act.kind === "zoomOut") zoomOut();
      else if (act.kind === "zoomReset") zoomReset();
      else if (act.kind === "first" && totalImages() > 1) props.onIndexChange?.(0);
      else if (act.kind === "last" && totalImages() > 1) {
        props.onIndexChange?.(totalImages() - 1);
      }
    }
  });

  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEscTick) {
      lastEscTick = t;
      if (props.open()) {
        props.onClose();
      }
    }
  });

  // Dynamic ⌘C / ⌘S bindings strictly active while lightbox is open so text selection outside is untouched.
  effect(() => {
    if (!props.open()) return;
    return keymap.bind(
      {
        "mod+c": () => {
          if (activeVideo()) return;
          copyCurrent();
        },
        "mod+s": () => {
          const v = activeVideo();
          if (v) {
            void downloadMediaAsset({
              url: v.url,
              kind: "video",
              isGif: v.isGif,
              title: props.title?.(),
              originUrl: props.originUrl?.() ?? null,
            });
            return;
          }
          saveCurrent();
        },
      },
      { when: "always" }
    );
  });

  const externalHref = () => {
    const v = activeVideo();
    if (v) return props.originUrl?.() || unwrapSocialProxyUrl(v.url);
    const origin = props.originUrl?.();
    if (props.preferOrigin?.() && origin) return origin;
    const unwrapped = unwrapSocialProxyUrl(activeImageSrc());
    if (
      /^https?:\/\//i.test(unwrapped) &&
      !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(unwrapped)
    ) {
      return unwrapped;
    }
    return props.originUrl?.() || "";
  };

  function stepImage(delta: number) {
    const total = totalImages();
    if (total <= 1 || !props.onIndexChange) return;
    const next = (activeIdx() + delta + total) % total;
    props.onIndexChange(next);
  }

  const visiblePageIndices = () => {
    const total = totalImages();
    if (total <= 15) {
      return Array.from({ length: total }, (_, i) => i);
    }
    const cur = activeIdx();
    const set = new Set<number>([0, total - 1]);
    const start = Math.max(0, Math.min(total - 7, cur - 3));
    const end = Math.min(total - 1, start + 6);
    for (let i = start; i <= end; i++) set.add(i);
    return Array.from(set).sort((a, b) => a - b);
  };

  return (
    <If when={props.open()}>
      <Dialog
        open={true}
        testID="media-lightbox"
        closeOnBackdropPress={false}
        closeOnEscape={true}
        onOpenChange={(e) => {
          if (!e.open) props.onClose();
        }}
        animation="fade"
        backdropStyle={{ backgroundColor: "rgba(10, 10, 10, 0.90)" }}
        class="flex-1 relative"
      >
      {/* Full-screen click catcher behind interactive surfaces */}
      <View
        testID="media-lightbox-backdrop"
        onPress={props.onClose}
        onContextMenu={(e) => imageMenu(e.pagePosition)}
        focusable={false}
        class="absolute inset-0"
      />

      <View
        class="flex-1 flex-col justify-between p-5"
        style={{ pointerEvents: "box-none" }}
      >
        {/* Top Bar */}
        <View
          class="w-full flex-row items-center justify-between gap-4"
          style={{ pointerEvents: "box-none" }}
        >
          <If when={!narrow()}>
          <View
            class="flex-row items-center gap-2.5 rounded-full bg-white/12 px-3 py-1 border border-white/15"
            style={{ pointerEvents: "auto" }}
            onPress={() => {}}
            focusable={false}
          >
            <Text
              class="text-[12px] font-medium text-white"
              style={{ fontVariant: ["tabular-nums"] }}
            >
              {activeVideo()
                ? "视频全屏播放"
                : totalImages() > 1
                  ? `${t("imageAction.preview")} · ${activeIdx() + 1} / ${totalImages()}`
                  : t("imageAction.preview")}
            </Text>
          </View>
          </If>

          <View
            class="flex-row items-center gap-1.5"
            style={{ pointerEvents: "auto" }}
            onPress={() => {}}
            focusable={false}
          >
            <If when={!activeVideo()}>
              <View class="flex-row items-center rounded-full bg-white/12 border border-white/18 px-1 py-0.5">
                <View
                  testID="media-lightbox-zoom-out"
                  accessibilityLabel="缩小图片"
                  tooltip={<SipTooltip label="缩小" shortcut="-" placement="bottom" />}
                  onPress={zoomOut}
                  role="button"
                  style={{ cursor: zoom() <= ZOOM_STEPS[0] ? "default" : "pointer", opacity: zoom() <= ZOOM_STEPS[0] ? 0.45 : 1 }}
                  class={`w-6 h-6 rounded-full items-center justify-center ${
                    zoom() > ZOOM_STEPS[0] ? "hover:bg-white/20 active:opacity-75" : ""
                  }`}
                >
                  <Text class="text-[13px] font-medium text-white">−</Text>
                </View>
                <View
                  testID="media-lightbox-zoom-reset"
                  accessibilityLabel="重置缩放"
                  tooltip={<SipTooltip label="重置缩放" shortcut="0" placement="bottom" />}
                  onPress={zoomReset}
                  role="button"
                  style={{ cursor: "pointer", minWidth: 44 }}
                  class="px-1.5 h-6 rounded-full hover:bg-white/20 active:opacity-75 items-center justify-center"
                >
                  <Text class="text-[11px] font-mono text-white">
                    {`${Math.round(zoom() * 100)}%`}
                  </Text>
                </View>
                <View
                  testID="media-lightbox-zoom-in"
                  accessibilityLabel="放大图片"
                  tooltip={<SipTooltip label="放大" shortcut="+" placement="bottom" />}
                  onPress={zoomIn}
                  role="button"
                  style={{ cursor: zoom() >= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? "default" : "pointer", opacity: zoom() >= ZOOM_STEPS[ZOOM_STEPS.length - 1] ? 0.45 : 1 }}
                  class={`w-6 h-6 rounded-full items-center justify-center ${
                    zoom() < ZOOM_STEPS[ZOOM_STEPS.length - 1] ? "hover:bg-white/20 active:opacity-75" : ""
                  }`}
                >
                  <Text class="text-[13px] font-medium text-white">+</Text>
                </View>
              </View>
            </If>
            <If when={!activeVideo() && !!activeImageSrc()}>
              <View testID="media-lightbox-copy" role="button" accessibilityLabel={t("imageAction.copy")}
                tooltip={<SipTooltip label={t("imageAction.copy")} placement="bottom" />} onPress={copyCurrent}
                style={{ cursor: "pointer" }} class="w-8 h-8 rounded-full bg-white/14 hover:bg-white/24 items-center justify-center">
                <Ico icon={Copy} size={15} class="text-white" />
              </View>
              <View testID="media-lightbox-download" role="button" accessibilityLabel={t("imageAction.download")}
                tooltip={<SipTooltip label={t("imageAction.download")} placement="bottom" />} onPress={saveCurrent}
                style={{ cursor: "pointer" }} class="w-8 h-8 rounded-full bg-white/14 hover:bg-white/24 items-center justify-center">
                <Ico icon={Download} size={15} class="text-white" />
              </View>
            </If>
            <If when={Boolean(externalHref()) && !narrow()}>
              <View
                onPress={() => {
                  const target = externalHref();
                  if (target) void openUrl(target);
                }}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1.5 rounded-full bg-white/14 hover:bg-white/24 border border-white/20 active:opacity-75 px-3 py-1.5"
              >
                <Ico icon={ExternalLink} size={12.5} class="text-white" />
                <Text class="text-[12px] font-medium text-white">{props.preferOrigin?.() ? t("pinterest.original") : "在浏览器打开"}</Text>
              </View>
            </If>
            <View
              testID="media-lightbox-close"
              accessibilityLabel="关闭预览"
              tooltip={<SipTooltip label="关闭预览" shortcut="Esc" placement="bottom" />}
              onPress={props.onClose}
              role="button"
              style={{ cursor: "pointer" }}
              class="w-8 h-8 rounded-full bg-white/14 hover:bg-white/24 active:opacity-75 items-center justify-center border border-white/20"
            >
              <Ico icon={X} size={16} class="text-white" />
            </View>
          </View>
        </View>

        {/* Center Fullscreen Media Stage */}
        <View
          class="flex-1 w-full items-center justify-center py-2 min-h-0 overflow-hidden"
          style={{ pointerEvents: "box-none" }}
        >
          <If
            when={Boolean(activeVideo())}
            else={
              <View
                class="items-center justify-center relative"
                {...drag.panHandlers}
                onLayout={e => { frame = e.bounds.size; }}
                onContextMenu={e => imageMenu(e.pagePosition)}
                style={{ width: "100%", height: "100%", pointerEvents: zoom() > 1 ? "auto" : "box-none" }}
              >
                <If when={Boolean(activeImageSrc())}>
                  <Image
                    testID="media-lightbox-image"
                    src={activeImageSrc()}
                    onError={() => {
                      const src = activeImageSrc();
                      if (pinterestThumbnail(src)) failedImage.set(src);
                    }}
                    class="w-full h-full object-contain rounded-xl"
                    style={{
                      pointerEvents: "none",
                      transform: [{ translateX: pan().x }, { translateY: pan().y }, { scale: zoom() }],
                    }}
                  />
                </If>
                <If when={totalImages() > 1}>
                  <View
                    testID="media-lightbox-prev"
                    accessibilityLabel="上一张图片"
                    tooltip={<SipTooltip label="上一张" shortcut="←" placement="right" />}
                    onPress={() => stepImage(-1)}
                    role="button"
                    style={{ cursor: "pointer", position: "absolute", left: 8, pointerEvents: "auto" }}
                    class="w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 border border-white/20 items-center justify-center active:opacity-75"
                  >
                    <Ico icon={ChevronLeft} size={20} class="text-white" />
                  </View>
                  <View
                    testID="media-lightbox-next"
                    accessibilityLabel="下一张图片"
                    tooltip={<SipTooltip label="下一张" shortcut="→" placement="left" />}
                    onPress={() => stepImage(1)}
                    role="button"
                    style={{ cursor: "pointer", position: "absolute", right: 8, pointerEvents: "auto" }}
                    class="w-10 h-10 rounded-full bg-black/55 hover:bg-black/75 border border-white/20 items-center justify-center active:opacity-75"
                  >
                    <Ico icon={ChevronRight} size={20} class="text-white" />
                  </View>
                </If>
              </View>
            }
          >
            {(() => {
              const v = activeVideo()!;
              const vUrl = resolveSocialMediaUrl(v.url, "video");
              const pUrl = v.poster ? resolveSocialMediaUrl(v.poster, "image") : undefined;
              return (
                <View
                  onPress={() => {}}
                  onContextMenu={(e) =>
                    showVideoContextMenu(
                      {
                        url: v.url,
                        isGif: v.isGif,
                        title: props.title?.(),
                        originUrl: props.originUrl?.() ?? null,
                      },
                      e.pagePosition
                    )
                  }
                  focusable={false}
                  class="rounded-2xl overflow-hidden bg-black border border-white/15 shadow-2xl items-center justify-center relative"
                  style={{ width: "84%", height: "78%", pointerEvents: "auto" }}
                >
                  <If
                    when={!videoFailed()}
                    else={
                      <If
                        when={!webFallback()}
                        else={
                          <View class="relative w-full h-full bg-black">
                            <WebView
                              src={externalHref()}
                              userAgent={MAC_SAFARI_UA}
                              class="w-full h-full"
                              onError={() => {
                                webError.set(true);
                                webFallback.set(false);
                              }}
                            />
                            <View
                              class="flex-row items-center gap-1 rounded-full border border-white/20 px-2.5 py-1"
                              style={{
                                position: "absolute",
                                top: 10,
                                right: 10,
                                backgroundColor: "rgba(20, 19, 17, 0.78)",
                              }}
                            >
                              <Ico icon={Globe} size={11} class="text-[#FFA45C]" />
                              <Text class="text-[11px] font-medium text-white">网页播放</Text>
                            </View>
                          </View>
                        }
                      >
                        <View class="items-center justify-center gap-3 px-6">
                          <Text class="text-[13.5px] font-medium text-[#EFECE6]">
                            {webError() ? "网页视频加载受阻，可在外部浏览器观看" : "内嵌播放器暂无法解码该视频流"}
                          </Text>
                          <View class="flex-row items-center gap-2">
                            <If when={/^https?:\/\//i.test(externalHref())}>
                              <View
                                onPress={() => {
                                  webError.set(false);
                                  webFallback.set(true);
                                }}
                                role="button"
                                style={{ cursor: "pointer" }}
                                class="flex-row items-center gap-1.5 rounded-lg bg-sip-dot hover:opacity-90 active:opacity-75 px-3.5 py-2"
                              >
                                <Ico icon={Globe} size={13} class="text-white" />
                                <Text class="text-[12.5px] font-medium text-white">应用内网页播放</Text>
                              </View>
                            </If>
                            <View
                              onPress={() => {
                                const href = externalHref();
                                if (href) void openUrl(href);
                              }}
                              role="button"
                              style={{ cursor: "pointer" }}
                              class="flex-row items-center gap-1.5 rounded-lg bg-white/14 hover:bg-white/24 active:opacity-75 px-3.5 py-2"
                            >
                              <Ico icon={ExternalLink} size={13} class="text-white" />
                              <Text class="text-[12.5px] font-medium text-white">在浏览器观看</Text>
                            </View>
                          </View>
                        </View>
                      </If>
                    }
                  >
                    <Video
                      testID="media-lightbox-video"
                      src={vUrl}
                      poster={pUrl || undefined}
                      controls={true}
                      paused={false}
                      onContextMenu={(e) =>
                        showVideoContextMenu(
                          {
                            url: v.url,
                            isGif: v.isGif,
                            title: props.title?.(),
                            originUrl: props.originUrl?.() ?? null,
                          },
                          e.pagePosition
                        )
                      }
                      onError={() => {
                        videoFailed.set(true);
                        if (/^https?:\/\//i.test(externalHref()) && !webError()) {
                          webFallback.set(true);
                        }
                      }}
                      class="w-full h-full"
                    />
                  </If>
                </View>
              );
            })()}
          </If>
        </View>

        {/* Bottom Caption, Page Pills & Keyboard Hint */}
        <View class="w-full items-center gap-2" style={{ pointerEvents: "box-none" }}>
          <If when={!activeVideo() && Boolean(activeCaption())}>
            <View
              class="rounded-xl bg-black/55 border border-white/15 px-3.5 py-1.5"
              style={{ maxWidth: 680, pointerEvents: "auto" }}
              onPress={() => {}}
              focusable={false}
            >
              <Text class="line-clamp-2 text-center text-[12px] leading-[18px] text-white/85">
                {activeCaption()}
              </Text>
            </View>
          </If>
          <If when={!activeVideo() && totalImages() > 1}>
            <View
              onPress={() => {}}
              focusable={false}
              class="flex-row flex-wrap items-center justify-center gap-1.5"
              style={{ pointerEvents: "auto" }}
            >
              <Each of={visiblePageIndices()}>
                {(pageIdx) => (
                  <View
                    onPress={() => props.onIndexChange?.(pageIdx())}
                    role="button"
                    style={{ cursor: "pointer", minWidth: 28 }}
                    class={
                      activeIdx() === pageIdx()
                        ? "rounded-full bg-sip-dot px-2 py-0.5 items-center justify-center active:opacity-75"
                        : "rounded-full bg-white/14 hover:bg-white/24 px-2 py-0.5 items-center justify-center active:opacity-75"
                    }
                  >
                    <Text class="text-[11px] font-mono text-white">{pageIdx() + 1}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <Text class="text-[11px] text-white/55" style={{ pointerEvents: "none" }}>
            {activeVideo()
              ? `${formatGlobalShortcutLabel("mod+s")} 下载 · 点击空白处或 Esc 退出`
              : totalImages() > 1
                ? `← / → 或 H / L 切换 · + / - / 0 缩放 · ${formatGlobalShortcutLabel("mod+c")} 复制 · ${formatGlobalShortcutLabel("mod+s")} 下载 · 点击空白处或 Esc 退出`
                : `+ / - / 0 缩放 · ${formatGlobalShortcutLabel("mod+c")} 复制 · ${formatGlobalShortcutLabel("mod+s")} 下载 · 点击空白处或 Esc 退出`}
          </Text>
        </View>
      </View>
      </Dialog>
    </If>
  );
}
