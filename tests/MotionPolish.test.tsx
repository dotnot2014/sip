/**
 * [INPUT]: MotionPolish 挂载独立开关与整行开关。SIP_THEMES 提供明暗两套颜色。
 * [OUTPUT]: 核对五套主题的轨道和滑块颜色、控件交互、双彩图标与减少动态效果。
 * [POS]: Windows 原生测试保留深色开关截图。无界面测试直接读取解析后的控件颜色。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { resolveKubaiTones } from "../src/components/KubaiIcon";
import { SIP_THEMES } from "../src/utils/tokens";
import {
  SIP_EASE_SNAPPY,
  SIP_SPRING_PILL,
  sipButtonTransition,
  sipColorTransition,
  sipIconPressStyle,
  sipPressStyle,
  sipSpringTransition,
} from "../src/utils/motion";

test("motion helpers emit native spring/bezier styles and gracefully disable under reduceMotion or disabled", () => {
  const btn = sipButtonTransition(false);
  expect(btn.borderCurve).toBe("continuous");
  expect(btn.transitionProperty).toContain("transform");
  expect(btn.transitionTimingFunction).toBe(SIP_EASE_SNAPPY);

  const btnReduced = sipButtonTransition(true);
  expect(btnReduced.transitionProperty).toBe("none");
  expect(btnReduced.transitionDuration).toBe(0);

  const color = sipColorTransition(140, false);
  expect(color.transitionDuration).toBe(140);
  expect(color.transitionProperty).not.toContain("transform");

  const spring = sipSpringTransition("transform, width", SIP_SPRING_PILL, false);
  expect(spring.transitionTimingFunction).toBe(SIP_SPRING_PILL);
  expect(sipSpringTransition("transform", SIP_SPRING_PILL, true).transitionProperty).toBe("none");

  expect(sipPressStyle(true, 0.97, false)).toBeUndefined();
  expect(sipPressStyle(false, 0.97, true)).toEqual({ opacity: 0.78 });
  expect(sipPressStyle(false, 0.97, false)).toEqual({ opacity: 0.88, scale: 0.97 });
  expect(sipIconPressStyle(false, false)).toEqual({ opacity: 0.72 });
});

test("SipSwitch, SipSegmentedControl, SipCopyButton, SipChevron, and SipCountingNumber interact cleanly", async () => {
  using app = await open("./MotionPolish.tsx", { locale: "zh-CN" });

  await app.waitFor("text:switch:off");
  await app.press("id:motion-switch");
  await app.waitFor("text:switch:on");
  await app.press("id:motion-switch-lock");
  expect(app.enabled("id:motion-switch")).toBe(false);
  expect(app.shows("text:switch:on")).toBe(true);

  await app.waitFor("text:seg:a");
  await app.press("id:seg-b");
  await app.waitFor("text:seg:b");

  await app.waitFor("text:复制");
  await app.press("id:motion-copy");
  await app.waitFor("text:已复制");
  await app.waitFor("text:copies:1");

  await app.waitFor("text:chevron:closed");
  await app.press("id:motion-chevron-btn");
  await app.waitFor("text:chevron:open");

  await app.waitFor("text:42 篇");
  await app.press("id:motion-count-inc");
  await app.waitFor("text:108 篇");

  await app.waitFor("text:kubai:idle");
  await app.press("id:motion-kubai-hover");
  await app.waitFor("text:kubai:hovered");
  await app.press("id:motion-kubai-active");
  await app.waitFor("text:kubai:active");
  await app.press("id:motion-kubai-hover");
  await app.waitFor("text:kubai:idle");
});

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, "");
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function srgbLuma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

function rgbDist(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

test("resolveKubaiTones preserves clear duotone separation across all 5 themes in light and dark modes", () => {
  for (const theme of SIP_THEMES) {
    for (const scheme of ["light", "dark"] as const) {
      const isDark = scheme === "dark";
      const tones = resolveKubaiTones(theme[scheme], isDark);
      expect(rgbDist(tones.idlePrimary, tones.idleSecondary)).toBeGreaterThan(45);
      expect(rgbDist(tones.hoverPrimary, tones.hoverSecondary)).toBeGreaterThan(60);
      expect(rgbDist(tones.activePrimary, tones.activeSecondary)).toBeGreaterThan(65);
    }
  }

  const pureInkLight = resolveKubaiTones(
    SIP_THEMES.find((t) => t.id === "pure-ink")!.light,
    false
  );
  // Secondary layer stays light silver on hover instead of collapsing into dark charcoal.
  expect(srgbLuma(pureInkLight.hoverSecondary)).toBeGreaterThan(0.65);
  expect(srgbLuma(pureInkLight.hoverPrimary)).toBeLessThan(0.35);
});

test("Windows switch contrast · 纯墨深色下整行和独立开关均能切换", async () => {
  using app = await open("./MotionPolish.tsx", { platform: "windows", locale: "zh-CN", width: 500, height: 350 });
  await app.press("id:show-switches");
  await app.waitFor("text:深色");
  await app.press("id:cards");
  expect(app.accessibility("id:cards")?.checked).toBe("true");
  await app.wait(400);
  try {
    await app.screenshot(".nsh/switch-contrast.png");
  } catch (error) {
    if (!String(error).includes("a screenshot needs a real platform")) throw error;
  }
  await app.press("id:prefetch");
  expect(app.accessibility("id:prefetch")?.checked).toBe("false");
  await app.press("id:timer");
  expect(app.accessibility("id:timer")?.checked).toBe("true");
}, 30000);

test("五套主题分别校验开启和关闭的滑块与轨道颜色", async () => {
  using app = await open("./MotionPolish.tsx", { platform: "windows", locale: "zh-CN", width: 500, height: 350 });
  await app.press("id:show-switches");
  const color = (id: string) => app.viewStyle("id:" + id)?.backgroundColor?.toUpperCase();
  for (const mode of ["dark", "light"] as const) {
    if (mode === "light") await app.press("id:mode");
    for (const theme of SIP_THEMES) {
      await app.press("id:" + theme.id);
      const palette = theme[mode];
      const thumb = mode === "dark" ? palette.btnFg + "FF" : "#FFFFFFFF";
      expect(color("cards")).toBe(palette.border + "FF");
      expect(color("cards-thumb")).toBe("#FFFFFFFF");
      expect(color("timer-thumb")).toBe("#FFFFFFFF");
      expect(color("prefetch-thumb")).toBe(thumb);
      await app.press("id:cards");
      expect(color("cards")).toBe(palette.accentDot + "FF");
      expect(color("cards-thumb")).toBe(thumb);
      await app.press("id:cards");
    }
  }
});
