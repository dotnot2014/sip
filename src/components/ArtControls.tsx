/**
 * [INPUT]: SipButton 显示选项。SipSwitch 提供滑块。调用方传入主题、字体、比例与品牌偏好。
 * [OUTPUT]: ArtToggle 整行响应开关操作并公开选中状态。提供共用模板表、CARD_COUNT_MIN/MAX/PRESETS、normalizeCardTargetCount、isPresetCardCount、ArtFonts 与 ArtRatio。
 * [POS]: 多页卡片和海报共用选项。调用方决定何时重新渲染或保存偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Text, View } from "nsh";
import { SipButton } from "./SipButton";
import { SipSwitch } from "./SipMotion";
export interface JokaThemeInfo {
  id: string;
  name: string;
  tag: string;
  bg: string;
  accent: string;
  dark: boolean;
}

export const DEFAULT_THEMES: JokaThemeInfo[] = [
  { id: "ink", name: "远山墨韵", tag: "宋式青绿", bg: "#F5F3EB", accent: "#2D6A4F", dark: false },
  { id: "museum", name: "美术馆标牌", tag: "典藏鎏金", bg: "#ECE9E1", accent: "#A67C37", dark: false },
  { id: "obsidian", name: "黑金日珥", tag: "暗夜流光", bg: "#0E0F14", accent: "#F59E0B", dark: true },
  { id: "peach", name: "晨曦桃霞", tag: "柔光渐层", bg: "#F9D5C5", accent: "#C94A29", dark: false },
  { id: "celadon", name: "青瓷微风", tag: "雾蓝光晕", bg: "#E2F3EC", accent: "#0F766E", dark: false },
  { id: "swiss", name: "建筑蓝图", tag: "包豪斯格", bg: "#F6F5F0", accent: "#1D4ED8", dark: false },
  { id: "risograph", name: "孔版双色", tag: "红蓝印刷", bg: "#F7F4EC", accent: "#EA580C", dark: false },
  { id: "magazine", name: "大刊封面", tag: "宣纸朱砂", bg: "#F7F4EC", accent: "#C93326", dark: false },
];

const CARD_FONTS = [
  { id: "auto", label: "随模板" },
  { id: "wenkai", label: "霞鹜文楷" },
  { id: "serif", label: "思源宋体" },
  { id: "sans", label: "思源黑体" },
  { id: "smiley", label: "得意黑" },
] as const;

export const CARD_COUNT_MIN = 3;
export const CARD_COUNT_MAX = 20;
export const CARD_COUNT_PRESETS = [
  { id: "auto", label: "不限", value: null as number | null },
  { id: "4", label: "4 张", value: 4 },
  { id: "6", label: "6 张", value: 6 },
  { id: "9", label: "9 张", value: 9 },
  { id: "12", label: "12 张", value: 12 },
] as const;

export function normalizeCardTargetCount(v?: number | null): number | null {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) return null;
  return Math.min(CARD_COUNT_MAX, Math.max(CARD_COUNT_MIN, Math.round(v)));
}

export function isPresetCardCount(v: number | null): boolean {
  return v === null || v === 4 || v === 6 || v === 9 || v === 12;
}

type Choice = { value: () => string; change: (value:string) => void };
export function ArtFonts(p:Choice) {
  return <View class="flex-row flex-wrap items-center gap-1">
    <Each of={CARD_FONTS}>{(f) =>
      <SipButton testID={"art-font-"+f().id} size="xs" label={f().label}
        variant={() => p.value() === f().id ? "accent" : "ghost"} onPress={() => p.change(f().id)} />
    }</Each>
  </View>;
}

export function ArtRatio(p:Choice) {
  return <View class="flex-row gap-1">
    <Each of={["3:4","4:5","1:1"]}>{(r) =>
      <SipButton size="sm" label={r()} testID={"art-ratio-"+r()}
        variant={() => p.value() === r() ? "accent" : "ghost"} onPress={() => p.change(r())} />
    }</Each>
  </View>;
}

export function ArtToggle(p:{value:()=>boolean; change:(value:boolean)=>void; label:string; id:string}) {
  return <View role="switch" testID={p.id} accessibilityLabel={p.label} accessibilityState={{checked:p.value()}}
    onPress={() => p.change(!p.value())} style={{cursor:"pointer"}}
    class="flex-row items-center justify-between gap-3 py-1 hover:opacity-90 active:opacity-75">
    <Text class="text-[12px] font-medium text-foreground">{p.label}</Text>
    <SipSwitch testID={p.id} checked={p.value} size="sm" interactive={false} />
  </View>;
}
