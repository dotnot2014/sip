/**
 * [INPUT]: imageArtifacts 提供 8 套出版级信息图风格与 5 档画幅。SipDialog 承载滚动设置和固定底部操作区。
 * [OUTPUT]: exports ImageGenSetupDialog 与 ImageGenSetupDialogProps，供文章、音视频与电子书伴读栏复用，统一选风格、选比例、补充画面要求与设为默认。
 * [POS]: 对称于 VideoGenSetupDialog 的信息图配置弹窗，彻底替代成图卡片底部与回答动作条上的密集小字按钮。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  getImageAspectRatioSpec,
  getImageStylePreset,
  IMAGE_ASPECT_RATIOS,
  INFOGRAPHIC_STYLE_PRESETS,
  type ImageAspectRatio,
  type InfographicStyleId,
} from "../utils/imageArtifacts";
import { SIP_ACCENT } from "../utils/tokens";
import { Check, Ico, ImageIcon } from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";
import { SipTooltip } from "./SipTooltip";

export interface ImageGenSetupDialogProps {
  open: () => boolean;
  onClose: () => void;
  mode?: () => "create" | "redraw";
  contentTitle: () => string;
  contentKindLabel: () => string;
  initialStyle: () => InfographicStyleId;
  initialRatio: () => ImageAspectRatio;
  busy?: () => boolean;
  onGenerate: (payload: {
    style: InfographicStyleId;
    ratio: ImageAspectRatio;
    extraInstruction: string;
    saveAsDefault: boolean;
  }) => void;
}

const SHORT_RATIO_NAMES: Record<ImageAspectRatio, string> = {
  "1:1": "方图",
  "3:4": "小红书",
  "4:3": "幻灯片",
  "16:9": "横屏",
  "9:16": "竖屏",
};

const STYLE_ROWS: ReadonlyArray<readonly [(typeof INFOGRAPHIC_STYLE_PRESETS)[number], (typeof INFOGRAPHIC_STYLE_PRESETS)[number]]> = [
  [INFOGRAPHIC_STYLE_PRESETS[0]!, INFOGRAPHIC_STYLE_PRESETS[1]!],
  [INFOGRAPHIC_STYLE_PRESETS[2]!, INFOGRAPHIC_STYLE_PRESETS[3]!],
  [INFOGRAPHIC_STYLE_PRESETS[4]!, INFOGRAPHIC_STYLE_PRESETS[5]!],
  [INFOGRAPHIC_STYLE_PRESETS[6]!, INFOGRAPHIC_STYLE_PRESETS[7]!],
];

export function ImageGenSetupDialog(props: ImageGenSetupDialogProps) {
  const selectedStyle = signal<InfographicStyleId>(props.initialStyle());
  const selectedRatio = signal<ImageAspectRatio>(props.initialRatio());
  const extraInstruction = signal("");
  const saveAsDefault = signal(true);
  const submitting = signal(false);

  let wasOpen = false;
  effect(() => {
    const isOpen = props.open();
    if (!isOpen) {
      wasOpen = false;
      submitting.set(false);
      return;
    }
    if (wasOpen) return;
    wasOpen = true;
    selectedStyle.set(props.initialStyle());
    selectedRatio.set(props.initialRatio());
    extraInstruction.set("");
    saveAsDefault.set(true);
    submitting.set(false);
  });

  const activeStyleSpec = () => getImageStylePreset(selectedStyle());
  const activeRatioSpec = () => getImageAspectRatioSpec(selectedRatio());
  const isRedraw = () => props.mode?.() === "redraw";

  function handleSubmit() {
    if (props.busy?.() || submitting()) return;
    submitting.set(true);
    try {
      props.onGenerate({
        style: selectedStyle(),
        ratio: selectedRatio(),
        extraInstruction: extraInstruction().trim(),
        saveAsDefault: saveAsDefault(),
      });
    } finally {
      submitting.set(false);
    }
  }

  function renderStyleCard(st: (typeof INFOGRAPHIC_STYLE_PRESETS)[number]) {
    const active = () => selectedStyle() === st.id;
    return (
      <View
        role="button"
        testID={`image-setup-style-${st.id}`}
        onPress={() => selectedStyle.set(st.id)}
        style={{ cursor: "pointer" }}
        class={
          active()
            ? "flex-1 min-w-0 flex-row items-center justify-between gap-2 rounded-xl border border-primary bg-primary/5 px-3 py-2.5 active:opacity-75"
            : "flex-1 min-w-0 flex-row items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2.5 hover:bg-secondary/50 active:opacity-75"
        }
      >
        <View class="flex-1 min-w-0 gap-1">
          <View class="flex-row items-center gap-2 min-w-0">
            <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 3.5,
                  backgroundColor: st.swatches[0],
                  borderWidth: 0.5,
                  borderColor: "rgba(128,128,128,0.35)",
                }}
              />
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 3.5,
                  backgroundColor: st.swatches[1],
                }}
              />
              <View
                style={{
                  width: 7,
                  height: 7,
                  borderRadius: 3.5,
                  backgroundColor: st.swatches[2],
                }}
              />
            </View>
            <Text class="text-[12px] font-semibold text-foreground line-clamp-1">
              {st.label}
            </Text>
          </View>
          <Text class="text-[10.5px] text-muted-foreground line-clamp-1">
            {st.shortDesc}
          </Text>
        </View>
        <View
          class="items-center justify-center"
          style={{ width: 14, height: 14, flexShrink: 0, opacity: active() ? 1 : 0 }}
        >
          <Ico icon={Check} size={13} class={SIP_ACCENT.icon} />
        </View>
      </View>
    );
  }

  return (
    <SipDialog
      open={props.open}
      onClose={props.onClose}
      width={560}
      maxHeight="88%"
      bodyClass="shrink min-h-0 px-5 py-4 gap-3.5"
      testID="image-gen-setup-dialog"
      title={() => (isRedraw() ? "换风格重画信息图" : "生成信息图")}
      subtitle={() => {
        const t = props.contentTitle().trim() || "当前内容";
        return `${props.contentKindLabel()} · ${t}`;
      }}
      titleLeading={
        <View class="w-8 h-8 rounded-lg bg-secondary items-center justify-center">
          <Ico icon={ImageIcon} size={15} class={SIP_ACCENT.icon} />
        </View>
      }
      footerLeft={
        <Text class="text-[11px] text-muted-foreground">
          {`${activeStyleSpec().label} · ${activeRatioSpec().label}`}
        </Text>
      }
      footerRight={
        <View class="flex-row items-center gap-2">
          <SipButton
            size="sm"
            variant="secondary"
            label="取消"
            onPress={props.onClose}
          />
          <SipButton
            size="sm"
            variant="primary"
            testID="image-setup-submit"
            icon={ImageIcon}
            label={() => (isRedraw() ? "重新生成" : "开始生成")}
            loading={() => Boolean(submitting() || props.busy?.())}
            loadingLabel="提交中…"
            onPress={handleSubmit}
          />
        </View>
      }
    >
      <Scroll style={{ maxHeight: 500, flexShrink: 1, minHeight: 0 }}>
        <View class="gap-4 pr-0.5">
          {/* 1. 视觉风格（2 列 × 4 行） */}
          <View class="gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[12px] font-semibold text-foreground">视觉风格</Text>
              <Text class="text-[11px] text-muted-foreground">{activeStyleSpec().reference}</Text>
            </View>
            <View class="gap-2">
              {STYLE_ROWS.map(([left, right]) => (
                <View class="flex-row gap-2.5">
                  {renderStyleCard(left)}
                  {renderStyleCard(right)}
                </View>
              ))}
            </View>
            <View class="rounded-xl bg-secondary/35 px-3 py-2">
              <Text class="text-[11px] leading-[16px] text-muted-foreground">
                {`${activeStyleSpec().reference}：${activeStyleSpec().desc}`}
              </Text>
            </View>
          </View>

          {/* 2. 输出画幅（5 档舒展横向卡片） */}
          <View class="gap-2">
            <Text class="text-[12px] font-semibold text-foreground">输出画幅</Text>
            <View class="flex-row gap-2">
              <Each of={[...IMAGE_ASPECT_RATIOS]}>
                {(spec) => {
                  const active = () => selectedRatio() === spec().id;
                  return (
                    <View
                      role="button"
                      testID={`image-setup-ratio-${spec().id}`}
                      tooltip={<SipTooltip label={() => spec().hint} />}
                      onPress={() => selectedRatio.set(spec().id)}
                      style={{ cursor: "pointer" }}
                      class={
                        active()
                          ? "flex-1 min-w-0 items-center justify-center gap-1 rounded-xl border border-primary bg-primary/5 py-2.5 px-1 active:opacity-75"
                          : "flex-1 min-w-0 items-center justify-center gap-1 rounded-xl border border-border bg-card py-2.5 px-1 hover:bg-secondary/50 active:opacity-75"
                      }
                    >
                      <View class="items-center justify-center" style={{ height: 18 }}>
                        <View
                          class={
                            active()
                              ? "rounded-[2px] border border-primary"
                              : "rounded-[2px] border border-muted-foreground/80"
                          }
                          style={{
                            width: Math.round(spec().boxW * 1.1),
                            height: Math.round(spec().boxH * 1.1),
                          }}
                        />
                      </View>
                      <Text class="text-[11.5px] font-semibold text-foreground">
                        {spec().shortLabel}
                      </Text>
                      <Text class="text-[10px] text-muted-foreground line-clamp-1">
                        {SHORT_RATIO_NAMES[spec().id]}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* 3. 补充画面要求（可选） */}
          <View class="gap-1.5">
            <Text class="text-[12px] font-semibold text-foreground">补充要求（可选）</Text>
            <View class="rounded-xl border border-border bg-background px-3 py-2">
              <Input
                multiline
                testID="image-setup-extra-input"
                value={extraInstruction()}
                onChange={(e) => extraInstruction.set(e.value)}
                placeholder="可选：补充想强调的数据、对比关系或版面重点…"
                style={{ height: 44, fontSize: 12, lineHeight: 18 }}
                class="text-foreground"
              />
            </View>
          </View>

          {/* 4. 设为默认 */}
          <View
            role="button"
            testID="image-setup-save-default"
            onPress={() => saveAsDefault.update((v) => !v)}
            style={{ cursor: "pointer" }}
            class="flex-row items-center gap-2 py-0.5 rounded-lg hover:bg-secondary/40 active:opacity-75"
          >
            <View
              class={
                saveAsDefault()
                  ? "w-4 h-4 items-center justify-center rounded border border-primary bg-primary"
                  : "w-4 h-4 rounded border border-border bg-background"
              }
            >
              <If when={saveAsDefault()}>
                <Ico icon={Check} size={11} class="text-primary-foreground" />
              </If>
            </View>
            <Text class="flex-1 text-[11.5px] text-foreground">
              将此风格与画幅设为默认（下次直接点画图图标一键套用）
            </Text>
          </View>
        </View>
      </Scroll>
    </SipDialog>
  );
}
