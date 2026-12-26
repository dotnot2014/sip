/**
 * [INPUT]: 图标卡片注册 icons。BookLookupSettings 注册书内查词。SettingsReadingPanel 提供文章、音视频标签和阅读进度锚点。 设置卡片挂载时提供 NSH ViewRef。SettingsView 提供目标与内容滚动区。
 * [OUTPUT]: 支持直达两组标签设置。 settingAnchor 注册卡片。settingsScroller 在切页后定位到目标或页首。
 * [POS]: 只保留当前面板的原生视图引用。卸载和下一次导航都会撤销旧定位。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, type ScrollRef, type ViewRef } from "nsh";

export type SettingAnchor =
  | "reading-progress" | "article-tabs"
  | "icons" | "language" | "ui-fonts" | "sidebar" | "density" | "media-tabs" | "bilingual" | "book-lookup" | "subtitles" | "selection" | "poster" | "prefetch"
  | "transfer" | "anki" | "mcp" | "doctor" | "youtube" | "bilibili" | "storage";

const cards = new Map<SettingAnchor, ViewRef>();

export function settingAnchor(id: SettingAnchor) {
  let current: ViewRef | null = null;
  cleanup(() => {
    if (current && cards.get(id) === current) cards.delete(id);
  });
  return (ref: ViewRef) => {
    current = ref;
    cards.set(id, ref);
  };
}

export function settingsScroller() {
  let scroll: ScrollRef | null = null;
  let frame: number | undefined;
  const cancel = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  cleanup(cancel);
  return {
    ref: (view: ScrollRef) => { scroll = view; },
    show: (id?: SettingAnchor) => {
      cancel();
      // 等新面板提交布局，再向最近的可滚动祖先请求定位。
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const target = id && cards.get(id);
        if (target) target.reveal({ vertical: "start", animated: false });
        else scroll?.scrollTo({ y: 0, animated: false });
      });
    },
  };
}

export interface SettingsFinder {
  focus: () => void;
  cancel: () => boolean;
}
