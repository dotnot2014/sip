/**
 * [INPUT]: readingProgressMode 决定位置。阅读器提供正文尺寸、偏移和滚动方法。
 * [OUTPUT]: 返回原段时从左侧短暂标出视口锚点。连续滚动共用一个隐藏计时器。createReadingPosition 按正文比例记录回顶前的位置。ReadingProgress 展示可返回的页脚或右侧数字。
 * [POS]: 文章、精读与导读共用。电子书与设置预览复用显示计时和文本淡出。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, createMotion, effect, linkedSignal, reduceMotion, signal, Text, untracked, View } from "nsh";
import { readingProgressMode } from "../store/readingProgress";
import { t } from "../utils/i18n";
import { ChevronDown, Ico } from "./Icons";
import { SipTooltip } from "./SipTooltip";

const holdMs = 1500;
const fadeMs = 160;
const footerHeight = 28;

export function createReadingPulse() {
  const moving = linkedSignal(() => readingProgressMode() === "footer");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hideAt = 0;
  function hideWhenIdle() {
    const left = hideAt - Date.now();
    if (left <= 0) {
      timer = undefined;
      moving.set(false);
    } else {
      timer = setTimeout(hideWhenIdle, Math.min(left, holdMs));
    }
  }
  function reset() {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    moving.set(false);
  }
  function show() {
    if (untracked(readingProgressMode) !== "scroll") return;
    hideAt = Date.now() + holdMs;
    if (!untracked(moving)) moving.set(true);
    if (timer !== undefined) return;
    timer = setTimeout(hideWhenIdle, holdMs);
  }
  cleanup(() => { if (timer !== undefined) clearTimeout(timer); });
  const visible = () => readingProgressMode() === "footer" ||
    (readingProgressMode() === "scroll" && moving());
  return { visible, show, reset };
}

export function ReadingProgressText(p: { visible: boolean; label: string; color?: string; testID?: string }) {
  const mounted = signal(p.visible);
  effect(() => {
    if (p.visible || reduceMotion() || readingProgressMode() !== "scroll") {
      mounted.set(p.visible);
      return;
    }
    if (!untracked(mounted)) return;
    const timer = setTimeout(() => mounted.set(false), fadeMs);
    cleanup(() => clearTimeout(timer));
  });
  return <If when={mounted()}>
    <Text testID={p.testID} class="text-[12px] tabular-nums line-clamp-1 text-muted-foreground"
      style={{ color:p.color, opacity:p.visible ? 1 : 0, transitionProperty:reduceMotion() ? "none" : "opacity",
        transitionDuration:p.visible ? 0 : fadeMs }}>{p.label}</Text>
  </If>;
}

export function createReadingPosition(scrollTo: (y: number) => void) {
  const pulse = createReadingPulse();
  const locator = createMotion({ initial: { opacity: 0 } });
  const percent = signal(0);
  const atTop = signal(true);
  const canReturn = signal(false);
  const height = signal(0);
  const content = signal(0);
  const overflow = () => height() > 0 && content() > height() + 1;
  let previous = 0, wasEnd = false, y = 0, limit = 0;
  const anchor = () => Math.min(100, height() / 4);

  // 始终比较原始栏高。页脚占用的高度不计入短文判断。
  function measure(points: number) {
    content.set(points);
  }
  function record(offset: number, max: number, scrolling = true) {
    limit = Math.max(0, max);
    const next = Math.min(limit, Math.max(0, offset));
    if (scrolling && next !== y && limit > 0) pulse.show();
    y = next;
    atTop.set(y < 1);
    if (scrolling && y >= 1) canReturn.set(false);
    const pct = !limit || y < 1 ? 0 : y >= limit - 1 ? 100 : Math.min(99, Math.max(1, Math.round(y / limit * 100)));
    percent.set(pct);
  }
  function jump() {
    if (!limit) return;
    if (canReturn()) {
      canReturn.set(false);
      const target = previous * content() - anchor();
      scrollTo(wasEnd ? limit : Math.max(0, Math.min(limit, target)));
      if (!reduceMotion()) {
        void locator.play({
          duration: 760, easing: "easeOut",
          keyframes: [
            { offset: 0, opacity: 0, scaleY: 0.18, translateY: -8 },
            { offset: 0.2, opacity: 0.88, scaleY: 1.1, translateY: 0 },
            { offset: 0.54, opacity: 0.72, scaleY: 1, translateY: 0 },
            { offset: 1, opacity: 0, scaleY: 0.55, translateY: 0 },
          ],
        });
      }
    } else if (y >= 1) {
      clearLocator();
      // 回顶后仍能调整栏宽和字号。使用与正文重排相同的视口锚点。
      previous = (y + anchor()) / Math.max(1, content());
      wasEnd = y >= limit - 1;
      canReturn.set(true);
      scrollTo(0);
    }
  }
  function clearLocator() {
    locator.stop();
    locator.opacity.set(0);
  }
  function reset() {
    clearLocator();
    previous = 0;
    wasEnd = false;
    content.set(0);
    canReturn.set(false);
    pulse.reset();
    record(0, 0, false);
  }
  return { height, measure, record, reset, jump, anchor, locator, percent, atTop, canReturn, overflow, visible:pulse.visible };
}

export function ReadingProgress(p: {
  state: ReturnType<typeof createReadingPosition>;
  id: string;
  surface: string;
  enabled: boolean;
}) {
  const s = p.state;
  const edge = () => readingProgressMode() === "scroll";
  const visible = () => s.visible() || s.canReturn();
  const interactive = () => visible() && (!s.atTop() || s.canReturn());
  const hint = () => s.canReturn() ? t("readingProgress.restore") : t("reader.top");
  const label = () => s.canReturn() ? t("readingProgress.back") : s.percent()+"%";
  return <If when={p.enabled && s.overflow() && readingProgressMode() !== "hidden"}>
    <>
    <View class="bg-sip-dot" style={[s.locator.style, {
      position: "absolute", pointerEvents: "none", left: 5, top: Math.max(0, s.anchor() - 13),
      width: 3, height: 26, borderRadius: 2,
    }]}/>
    <View class={edge() ? "absolute items-center justify-center" : "items-center justify-center "+p.surface}
      style={edge() ? {
        pointerEvents:interactive() ? "box-none" : "none", height:footerHeight, width:40, right:7,
        top:Math.round(Math.max(0,s.height()-footerHeight)*s.percent()/100),
      } : {height:footerHeight, flexShrink:0, pointerEvents:interactive() ? "box-none" : "none"}}>
      <View testID={interactive() ? p.id+(s.canReturn() ? "-return" : "-top") : undefined}
        role={interactive() ? "button" : undefined} onPress={s.jump}
        accessibilityLabel={interactive() ? (s.canReturn() ? hint() : t("reader.progressTitle",{n:s.percent()})) : undefined}
        tooltip={<SipTooltip label={hint} placement="top" />}
        class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
        style={{cursor:"pointer",minWidth:edge()?38:56,height:24}}>
        <If when={edge() && s.canReturn() && visible()} else={
          <ReadingProgressText visible={visible()} label={label()} testID={p.id+"-label"}/>
        }><Ico icon={ChevronDown} size={14} class="text-muted-foreground"/></If>
      </View>
    </View>
    </>
  </If>;
}
