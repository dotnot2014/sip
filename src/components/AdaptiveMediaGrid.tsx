/**
 * [INPUT]: socialMeta 解析图片地址。mediaContextMenu 生成图片菜单。gallery 提供本地化文案。
 * [OUTPUT]: Pinterest 大图失败后先试公开源缩略图。AdaptiveMediaGrid 按图片比例排列单图、长图和多图。加载失败的图片可单独重试。
 * [POS]: 文章、动态和引用共用。图片尺寸跨页面复用，失败状态仅在当前图片内保存。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, signal, Text, View } from "nsh";
import { t } from "../utils/i18n";
import { Ico, RefreshCw } from "./Icons";
import { showImageContextMenu } from "../utils/mediaContextMenu";
import { pinterestThumbnail, resolveSocialMediaUrl } from "../utils/socialMeta";

const imageRatioCache = new Map<string, number>();
const MAX_IMAGE_RATIO_CACHE = 2000;

export interface AdaptiveMediaGridProps {
  images: string[];
  onOpen: (index: number) => void;
  title?: string;
  originUrl?: string | null;
  maxCount?: number;
  maxSingleHeight?: number;
  compact?: boolean;
  testID?: string;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function ratioDiffers(a: number, b: number): boolean {
  return Math.abs(a - b) / Math.max(a, b) > 0.18;
}

export function AdaptiveMediaGrid(props: AdaptiveMediaGridProps) {
  const tick = signal(0);
  const containerW = signal(props.compact ? 420 : 620);
  const imgs = () => props.images.slice(0, props.maxCount ?? 9);

  function getRatio(url: string, fallback = 16 / 10): number {
    void tick();
    return imageRatioCache.get(url) ?? fallback;
  }

  function recordLoad(url: string, e: { size: { width: number; height: number } }) {
    const w = e.size?.width ?? 0;
    const h = e.size?.height ?? 0;
    if (w > 0 && h > 0) {
      const r = w / h;
      const prev = imageRatioCache.get(url);
      if (prev === undefined || Math.abs(prev - r) > 0.01) {
        if (imageRatioCache.size >= MAX_IMAGE_RATIO_CACHE && !imageRatioCache.has(url)) {
          const oldest = imageRatioCache.keys().next().value;
          if (oldest !== undefined) imageRatioCache.delete(oldest);
        }
        imageRatioCache.set(url, r);
        tick.update((n) => n + 1);
      }
    }
  }

  function Tile(p: {
    url: string; idx: number; height: number; targetRatio: number; rounded?: string;
    single?: boolean; width?: number; long?: boolean;
  }) {
    const failed = signal<string | null>(null);
    const fallback = signal("");
    const source = () => {
      const src = resolveSocialMediaUrl(p.url, "image");
      return fallback() === src ? (pinterestThumbnail(src) ?? src) : src;
    };
    const retry = () => failed() === source();
    const fit = () => {
      if (p.long) return "cover";
      if (p.single || ratioDiffers(getRatio(p.url, p.targetRatio), p.targetRatio)) return "contain";
      return "cover";
    };
    return (
      <View
        testID={props.testID}
        accessibilityLabel={retry() ? `${t("gallery.unavailable")} · ${t("gallery.retry")}` : t("gallery.open", { n: p.idx + 1 })}
        onPress={() => {
          if (retry()) { fallback.set(""); failed.set(null); }
          else props.onOpen(p.idx);
        }}
        onContextMenu={(e) =>
          showImageContextMenu(
            { src: source(), title: props.title, originUrl: props.originUrl, onZoom: () => props.onOpen(p.idx) },
            e.pagePosition
          )
        }
        role="button"
        style={{
          cursor: retry() ? "pointer" : "zoom-in", height: p.height,
          width: p.single ? p.width ?? "100%" : undefined,
          maxWidth: p.long ? (props.compact ? 280 : 440) : undefined,
        }}
        class={`${p.single ? "" : "flex-1 min-w-0"} ${p.rounded ?? (props.compact ? "rounded-xl" : "rounded-2xl")} relative overflow-hidden border border-border bg-muted/50`}
      >
        <If when={retry()} else={
          <Image
            src={source()}
            onLoad={(e) => recordLoad(p.url, e)}
            onError={() => {
              const src = source();
              if (pinterestThumbnail(src)) fallback.set(src);
              else failed.set(src);
            }}
            style={{ width: "100%", height: "100%", objectFit: fit(), objectPosition: p.long ? "top" : undefined }}
          />
        }>
          <View testID={`gallery-unavailable-${p.idx}`} class="flex-1 items-center justify-center gap-1.5 px-1">
            <Text class="text-center text-[11px] text-muted-foreground line-clamp-2">{t("gallery.unavailable")}</Text>
            <View class="flex-row items-center gap-1">
              <Ico icon={RefreshCw} size={12} class="text-foreground" />
              <Text class="text-[12px] font-medium text-foreground">{t("gallery.retry")}</Text>
            </View>
          </View>
        </If>
        <If when={p.long && !retry()}>
          <View style={{ pointerEvents: "none" }} class="absolute right-2.5 bottom-2.5 rounded-full bg-black/65 px-2.5 py-1">
            <Text class="text-[11px] font-medium text-white">{t("gallery.openFull")}</Text>
          </View>
        </If>
      </View>
    );
  }

  return (
    <If when={imgs().length > 0}>
      <View
        class="w-full"
        onLayout={(e) => {
          const w = Math.round(e.bounds.size.width);
          if (w > 40 && Math.abs(w - containerW()) > 2) {
            containerW.set(w);
          }
        }}
      >
        {(() => {
          const list = imgs();
          const maxSingleH = props.maxSingleHeight ?? (props.compact ? 240 : 500);
          const radius = props.compact ? "rounded-xl" : "rounded-2xl";

          // 单图按原比例展开。长图保留顶端预览，点击进入完整灯箱。
          if (list.length === 1) {
            const url = list[0];
            const ratio = () => getRatio(url, 16 / 10);
            const isLong = () => ratio() < 0.45;
            const width = () => !isLong() && ratio() < 1
              ? Math.min(containerW(), Math.max(180, Math.round(maxSingleH * ratio())))
              : containerW();
            return (
              <Tile url={url} idx={0} single long={isLong()} width={width()} targetRatio={ratio()} rounded={radius}
                height={isLong() ? maxSingleH : clamp(Math.round(width() / clamp(ratio(), 0.45, 2.5)), 140, maxSingleH)} />
            );
          }

          if (list.length === 2) {
            const avgRatio = () => clamp((getRatio(list[0], 16 / 10) + getRatio(list[1], 16 / 10)) / 2, 0.72, 1.95);
            const tileW = () => Math.max(80, (containerW() - 10) / 2);
            const tileH = () => clamp(Math.round(tileW() / avgRatio()), props.compact ? 110 : 150, props.compact ? 240 : 340);
            return (
              <View class="flex-row gap-2.5">
                <Tile url={list[0]} idx={0} height={tileH()} targetRatio={avgRatio()} rounded={radius} />
                <Tile url={list[1]} idx={1} height={tileH()} targetRatio={avgRatio()} rounded={radius} />
              </View>
            );
          }

          // 3 Images: Hero top + 2-up bottom
          if (list.length === 3) {
            const topRatio = () => clamp(getRatio(list[0], 16 / 9), 1.15, 2.0);
            const topH = () => clamp(Math.round(containerW() / topRatio()), props.compact ? 140 : 200, props.compact ? 260 : 380);
            const botRatio = () => clamp((getRatio(list[1], 1.2) + getRatio(list[2], 1.2)) / 2, 0.85, 1.8);
            const botW = () => Math.max(80, (containerW() - 10) / 2);
            const botH = () => clamp(Math.round(botW() / botRatio()), props.compact ? 110 : 140, props.compact ? 220 : 300);
            return (
              <View class="flex-col gap-2.5">
                <View class="flex-row">
                  <Tile url={list[0]} idx={0} height={topH()} targetRatio={topRatio()} rounded={radius} />
                </View>
                <View class="flex-row gap-2.5">
                  <Tile url={list[1]} idx={1} height={botH()} targetRatio={botRatio()} rounded={radius} />
                  <Tile url={list[2]} idx={2} height={botH()} targetRatio={botRatio()} rounded={radius} />
                </View>
              </View>
            );
          }

          // 4 Images: Balanced 2x2 grid adapting to average ratio
          if (list.length === 4) {
            const avg = () =>
              clamp(
                list.reduce((sum, u) => sum + getRatio(u, 4 / 3), 0) / 4,
                0.85,
                1.65
              );
            const tileW = () => Math.max(80, (containerW() - 8) / 2);
            const tileH = () => clamp(Math.round(tileW() / avg()), props.compact ? 110 : 140, props.compact ? 220 : 280);
            return (
              <View class="flex-col gap-2">
                <View class="flex-row gap-2">
                  <Tile url={list[0]} idx={0} height={tileH()} targetRatio={avg()} rounded={radius} />
                  <Tile url={list[1]} idx={1} height={tileH()} targetRatio={avg()} rounded={radius} />
                </View>
                <View class="flex-row gap-2">
                  <Tile url={list[2]} idx={2} height={tileH()} targetRatio={avg()} rounded={radius} />
                  <Tile url={list[3]} idx={3} height={tileH()} targetRatio={avg()} rounded={radius} />
                </View>
              </View>
            );
          }

          // 5-9 Images: Crisp 3-column grid
          const avg = () =>
            clamp(
              list.reduce((sum, u) => sum + getRatio(u, 1), 0) / list.length,
              0.85,
              1.35
            );
          const tileW = () => Math.max(64, (containerW() - 16) / 3);
          const tileH = () => clamp(Math.round(tileW() / avg()), props.compact ? 96 : 120, props.compact ? 180 : 230);
          const rows: { url: string; idx: number }[][] = [];
          for (let i = 0; i < list.length; i += 3) {
            rows.push(list.slice(i, i + 3).map((url, offset) => ({ url, idx: i + offset })));
          }
          return (
            <View class="flex-col gap-2">
              <Each of={rows}>
                {(row) => (
                  <View class="flex-row gap-2">
                    <Each of={row()}>
                      {(item) => (
                        <Tile
                          url={item().url}
                          idx={item().idx}
                          height={tileH()}
                          targetRatio={avg()}
                          rounded="rounded-xl"
                        />
                      )}
                    </Each>
                    <If when={row().length < 3}>
                      <Each of={Array.from({ length: 3 - row().length }, (_, i) => i)}>
                        {() => <View class="flex-1" />}
                      </Each>
                    </If>
                  </View>
                )}
              </Each>
            </View>
          );
        })()}
      </View>
    </If>
  );
}
