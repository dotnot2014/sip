/**
 * [INPUT]: depends on nsh primitives (Each, If, Text, View, computed), appStore (activeEpisodeDetail, companionPrefs, sipSettings, updateCompanionPrefs, updateSipTypography, resetTypographyScope), subtitleColors, playback currentTime, Icons, SipButton, SipTooltip
 * [OUTPUT]: exports SubtitleStyleEditor shared by MediaWorkspace in-player popover and SettingsReadingPanel
 * [POS]: Single source of truth for bilingual video subtitle colors, live preview stage, viewing scenes, backing look, order, mode, and overlay-only size (12–32px)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, Text, View } from "nsh";
import {
  activeEpisodeDetail,
  companionPrefs,
  sipSettings,
  updateCompanionPrefs,
  updateSipTypography,
  resetTypographyScope,
} from "../store/appStore";
import { playhead } from "../store/study";
import {
  isDarkHex,
  matchSubScenePreset,
  normalizeSubColor,
  SUB_COLOR_SWATCHES,
  SUB_SCENE_PRESETS,
  type SubScenePreset,
} from "../utils/subtitleColors";
import { wrapCjkLines } from "../utils/subtitlePieces";
import { resolveFontFamily } from "../utils/fonts";
import { ArrowUpDown, Check, Ico, Layers, RotateCcw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

function sampleSubtitle(): { orig: string; zh: string } {
  const det = activeEpisodeDetail();
  const segs = det?.transcript?.segments;
  if (!det || !segs || segs.length === 0) {
    return {
      orig: "Keep learning faster than the world changes.",
      zh: "学习的速度要比世界变化更快。",
    };
  }
  const t = playhead();
  let idx = segs.findIndex((s) => s.start <= t && s.end >= t);
  if (idx < 0) idx = segs.findIndex((s) => s.start >= t);
  if (idx < 0) idx = 0;
  const seg = segs[idx];
  const zh = det.zh?.[idx]?.trim() || "双语字幕样式实时预览。";
  return {
    orig: seg?.text?.trim() || "Keep learning faster than the world changes.",
    zh,
  };
}

export function SubtitleStyleEditor(props: { compact?: boolean }) {
  const s = sipSettings;
  const cp = companionPrefs;

  const zhColor = computed(() => normalizeSubColor(cp().subtitleZhColor) ?? "#ffffff");
  const origColor = computed(() =>
    normalizeSubColor(cp().subtitleOrigColor) ??
    (s().subtitleOrder === "zh-first" ? "#cbd5e1" : "#ffffff")
  );
  const look = computed<"box" | "outline">(() => cp().subtitleLook ?? "box");
  const order = computed<"zh-first" | "orig-first">(() => s().subtitleOrder ?? "zh-first");
  const mode = computed<"bilingual" | "zh" | "en">(() => s().subtitleMode ?? "bilingual");
  const fontSize = computed(() => s().subtitleFontSize || 15);
  const activeScene = computed(() =>
    matchSubScenePreset({
      zh: cp().subtitleZhColor || undefined,
      orig: cp().subtitleOrigColor || undefined,
      order: order(),
      look: look(),
    })
  );

  const preview = computed(() => sampleSubtitle());
  const previewFont = computed(() => resolveFontFamily(cp().subtitleFont || s().fontFamily));
  const wrappedZh = computed(() => wrapCjkLines(preview().zh, props.compact ? 15 : 18).lines);

  const applyScene = (scene: SubScenePreset) => {
    void updateSipTypography({ subtitleOrder: scene.order });
    void updateCompanionPrefs({
      subtitleZhColor: scene.zh ?? "",
      subtitleOrigColor: scene.orig ?? "",
      subtitleLook: scene.look,
    });
  };

  const renderZhPreview = () => {
    const sz = Math.min(22, Math.max(12, fontSize() - (props.compact ? 1 : 0)));
    return (
      <If when={mode() !== "en"}>
        <View class="items-center">
          <Each of={wrappedZh()}>
            {(line) => (
              <Text
                class="font-medium text-center"
                style={{
                  color: zhColor(),
                  fontFamily: previewFont(),
                  fontSize: sz,
                  lineHeight: Math.round(sz * 1.4),
                  textShadow:
                    look() === "outline"
                      ? "0 1px 3px rgba(0,0,0,0.92), 0 0 6px rgba(0,0,0,0.75)"
                      : undefined,
                }}
              >
                {line()}
              </Text>
            )}
          </Each>
        </View>
      </If>
    );
  };

  const renderOrigPreview = () => {
    const sz = Math.min(
      22,
      Math.max(11, fontSize() - (order() === "zh-first" ? 2 : 0) - (props.compact ? 1 : 0))
    );
    return (
      <If when={mode() !== "zh"}>
        <Text
          class="text-center"
          style={{
            color: origColor(),
            fontSize: sz,
            lineHeight: Math.round(sz * 1.38),
            textShadow:
              look() === "outline"
                ? "0 1px 3px rgba(0,0,0,0.92), 0 0 6px rgba(0,0,0,0.75)"
                : undefined,
          }}
        >
          {preview().orig}
        </Text>
      </If>
    );
  };

  return (
    <View testID="subtitle-style-editor" class="gap-3">
      {/* Live In-Player Stage */}
      <View
        class="rounded-xl overflow-hidden border border-white/10 px-4 py-4 items-center justify-end"
        style={{
          backgroundColor: "#141311",
          minHeight: props.compact ? 86 : 102,
        }}
      >
        <View
          class={look() === "box" ? "rounded-xl px-3.5 py-2 items-center gap-0.5" : "px-2 py-1 items-center gap-0.5"}
          style={{
            backgroundColor: look() === "box" ? "rgba(12, 11, 10, 0.80)" : "transparent",
            maxWidth: "100%",
          }}
        >
          <If when={order() === "zh-first"} else={renderOrigPreview()}>
            {renderZhPreview()}
          </If>
          <If when={order() === "zh-first"} else={renderZhPreview()}>
            {renderOrigPreview()}
          </If>
        </View>
      </View>

      {/* Viewing Scene Presets */}
      <View class="gap-1.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-[11.5px] font-medium text-muted-foreground">观影场景</Text>
          <SipButton
            size="xs"
            variant="ghost"
            label="恢复默认"
            icon={RotateCcw}
            onPress={() => void resetTypographyScope("subtitle")}
          />
        </View>
        <View class="flex-row gap-1.5">
          <Each of={[...SUB_SCENE_PRESETS]}>
            {(sc) => {
              const active = () => activeScene() === sc().id;
              return (
                <View
                  testID={`sub-scene-${sc().id}`}
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => applyScene(sc())}
                  class={
                    active()
                      ? "flex-1 rounded-xl border border-sip-dot/25 bg-sip-dot/[0.08] px-2.5 py-2 items-center gap-1 active:opacity-75"
                      : "flex-1 rounded-xl border border-border bg-card hover:bg-muted px-2.5 py-2 items-center gap-1 active:opacity-75"
                  }
                >
                  <View class="flex-row items-center gap-1">
                    <View
                      class="w-2.5 h-2.5 rounded-full border border-black/15"
                      style={{ backgroundColor: sc().previewZh }}
                    />
                    <View
                      class="w-2.5 h-2.5 rounded-full border border-black/15"
                      style={{ backgroundColor: sc().previewOrig }}
                    />
                  </View>
                  <Text
                    class={
                      active()
                        ? "text-[11.5px] font-semibold text-sip-accent"
                        : "text-[11.5px] font-medium text-foreground"
                    }
                  >
                    {sc().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* Per-line Color Swatches */}
      <View class="gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] text-muted-foreground">中文颜色</Text>
          <View class="flex-row items-center gap-1.5">
            <Each of={[...SUB_COLOR_SWATCHES]}>
              {(sw) => {
                const picked = () => zhColor() === sw().hex;
                return (
                  <View
                    testID={`sub-zh-color-${sw().id}`}
                    role="button"
                    tooltip={<SipTooltip label={sw().label} placement="top" />}
                    style={{
                      width: 22,
                      height: 22,
                      backgroundColor: sw().hex,
                      cursor: "pointer",
                    }}
                    onPress={() => void updateCompanionPrefs({ subtitleZhColor: sw().hex })}
                    class={
                      picked()
                        ? "rounded-full border-2 border-sip-dot items-center justify-center active:opacity-75"
                        : "rounded-full border border-black/20 dark:border-white/25 items-center justify-center active:opacity-75"
                    }
                  >
                    <If when={picked()}>
                      <Ico
                        icon={Check}
                        size={12}
                        class={isDarkHex(sw().hex) ? "text-white" : "text-black"}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] text-muted-foreground">原文颜色</Text>
          <View class="flex-row items-center gap-1.5">
            <Each of={[...SUB_COLOR_SWATCHES]}>
              {(sw) => {
                const picked = () => origColor() === sw().hex;
                return (
                  <View
                    testID={`sub-orig-color-${sw().id}`}
                    role="button"
                    tooltip={<SipTooltip label={sw().label} placement="top" />}
                    style={{
                      width: 22,
                      height: 22,
                      backgroundColor: sw().hex,
                      cursor: "pointer",
                    }}
                    onPress={() => void updateCompanionPrefs({ subtitleOrigColor: sw().hex })}
                    class={
                      picked()
                        ? "rounded-full border-2 border-sip-dot items-center justify-center active:opacity-75"
                        : "rounded-full border border-black/20 dark:border-white/25 items-center justify-center active:opacity-75"
                    }
                  >
                    <If when={picked()}>
                      <Ico
                        icon={Check}
                        size={12}
                        class={isDarkHex(sw().hex) ? "text-white" : "text-black"}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </View>

      {/* Backing Look, Order, Mode & Font Size */}
      <View class="gap-2 pt-2 border-t border-border">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5">
            <Ico icon={Layers} size={12} class="text-muted-foreground" />
            <Text class="text-[12px] text-muted-foreground">字幕底衬</Text>
          </View>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Each
              of={[
                { id: "box" as const, label: "黑底胶囊" },
                { id: "outline" as const, label: "描边无底" },
              ]}
            >
              {(opt) => {
                const active = () => look() === opt().id;
                return (
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => void updateCompanionPrefs({ subtitleLook: opt().id })}
                    class={
                      active()
                        ? "rounded-md bg-card border border-border px-2.5 py-1 active:opacity-75"
                        : "rounded-md border border-transparent px-2.5 py-1 hover:opacity-85 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        active()
                          ? "text-[11px] font-medium text-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      {opt().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>

        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-1.5">
            <Ico icon={ArrowUpDown} size={12} class="text-muted-foreground" />
            <Text class="text-[12px] text-muted-foreground">语序与语言</Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
              <Each
                of={[
                  { id: "bilingual" as const, label: "双语" },
                  { id: "zh" as const, label: "中文" },
                  { id: "en" as const, label: "原文" },
                ]}
              >
                {(opt) => {
                  const active = () => mode() === opt().id;
                  return (
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => void updateSipTypography({ subtitleMode: opt().id })}
                      class={
                        active()
                          ? "rounded-md bg-card border border-border px-2 py-0.5 active:opacity-75"
                          : "rounded-md border border-transparent px-2 py-0.5 hover:opacity-85 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11px] font-medium text-foreground"
                            : "text-[11px] text-muted-foreground"
                        }
                      >
                        {opt().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
            <SipButton
              size="xs"
              variant="secondary"
              label={() => (order() === "zh-first" ? "中→原" : "原→中")}
              onPress={() =>
                void updateSipTypography({
                  subtitleOrder: order() === "zh-first" ? "orig-first" : "zh-first",
                })
              }
            />
          </View>
        </View>

        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-[12px] text-muted-foreground">画面字幕字号</Text>
          <View class="flex-row items-center gap-1.5">
            <SipButton
              testID="sub-size-dec"
              label="−"
              size="xs"
              onPress={() =>
                void updateSipTypography({ subtitleFontSize: Math.max(12, fontSize() - 1) })
              }
            />
            <Text
              testID="sub-size-value"
              class="text-[11.5px] font-medium text-foreground w-10 text-center tabular-nums"
            >
              {fontSize()}px
            </Text>
            <SipButton
              testID="sub-size-inc"
              label="+"
              size="xs"
              onPress={() =>
                void updateSipTypography({ subtitleFontSize: Math.min(32, fontSize() + 1) })
              }
            />
          </View>
        </View>
      </View>
    </View>
  );
}
