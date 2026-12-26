/**
 * [INPUT]: saved 只发布确认写入。NSH 按系统偏好在原生线程执行关键帧。
 * [OUTPUT]: SavedBookmark 在写入成功时落下书签。NavAccent 在切换栏目时点亮选中底色。
 * [POS]: 只绘制短暂反馈。按钮保留原热区、焦点、文字和操作状态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createMotion, effect, reduceMotion, View } from "nsh";
import { savedFeedback, type SavedKind } from "../store/saved";
import { SIP_ACCENT } from "../utils/tokens";
import { Bookmark, Ico } from "./Icons";
import { SipSpinner } from "./SipArt";

export function SavedBookmark(p: {
  kind: SavedKind;
  item: () => string;
  active: () => boolean;
  busy?: () => boolean;
}) {
  const bookmark = createMotion();
  const ring = createMotion({ initial: { opacity: 0 } });
  let previous = savedFeedback();
  let current = p.item();

  effect(() => {
    const id = p.item();
    const event = savedFeedback();
    const reduced = reduceMotion();
    const fresh = previous !== event && id === current;
    previous = event;
    current = id;
    if (reduced || !fresh || event?.kind !== p.kind || event.id !== id) {
      bookmark.reset();
      ring.stop();
      ring.opacity.set(0);
      return;
    }
    // 向上提起后落位。落位瞬间只在按钮内扩散一圈。
    if (event.added) {
      void bookmark.play({
        duration: 360, easing: "easeInOut",
        keyframes: [
          { offset: 0, translateY: 0, scale: 1, rotate: 0 },
          { offset: 0.29, translateY: -3, scale: 1.14, rotate: -9 },
          { offset: 0.55, translateY: 1, scale: 0.94, rotate: 2 },
          { offset: 0.78, translateY: -0.5, scale: 1.05, rotate: 0 },
          { offset: 1, translateY: 0, scale: 1, rotate: 0 },
        ],
      });
      void ring.play({
        duration: 460, easing: "easeOut",
        keyframes: [
          { offset: 0, opacity: 0, scale: 0.55 },
          { offset: 0.36, opacity: 0, scale: 0.55 },
          { offset: 0.49, opacity: 0.48, scale: 0.76 },
          { offset: 1, opacity: 0, scale: 1.12 },
        ],
      });
    } else {
      ring.stop();
      ring.opacity.set(0);
      void bookmark.play({
        duration: 175, easing: "easeOut",
        keyframes: { scale: [1, 0.87, 1], translateY: [0, -1.5, 0], rotate: [0, 0, 0] },
      });
    }
  });
  return (
    <View class="items-center justify-center" style={{ width: 15, height: 15, pointerEvents: "none" }}>
      <View style={[ring.style, {
        position: "absolute", left: -3.5, top: -3.5, width: 22, height: 22,
        borderRadius: 11, borderWidth: 1, borderColor: SIP_ACCENT.mark, pointerEvents: "none",
      }]}/>
      <If when={p.busy?.()} else={
        <View style={bookmark.style}>
          <Ico icon={Bookmark} size={15} class={p.active() ? SIP_ACCENT.text : "text-muted-foreground"}/>
        </View>
      }>
        <SipSpinner size={14} color={SIP_ACCENT.mark} trackColor="rgba(128,128,128,0.22)" />
      </If>
    </View>
  );
}

export function NavAccent(p: { active: () => boolean; compact?: boolean }) {
  // 仅在切换时挂载。首次打开、侧栏重建和鼠标悬停都不重播。
  let initial = p.active();
  return <If when={p.active()}>
    {() => {
      const skip = initial;
      initial = false;
      if (skip || reduceMotion()) return null;
      const sweep = createMotion({
        initial: { opacity: 0 },
        enter: {
          duration: 290, easing: "easeOut",
          keyframes: [
            { offset: 0, opacity: 0, scaleX: 0.42, translateX: p.compact ? -6 : -18 },
            { offset: 0.36, opacity: 0.13, scaleX: 0.89, translateX: -2 },
            { offset: 1, opacity: 0, scaleX: 1, translateX: 0 },
          ],
        },
      });
      return <View style={[sweep.style, {
        position: "absolute", top: 1, bottom: 1, left: 1, right: 1, pointerEvents: "none",
        borderRadius: p.compact ? 10 : 7, backgroundColor: SIP_ACCENT.mark,
      }]}/>;
    }}
  </If>;
}
