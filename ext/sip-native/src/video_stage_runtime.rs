/**
 * [INPUT]: video_prompt 提供素材绑定和取景要求。video_captions 提供双语时间窗。video_stage_particles 和 video_stage_materials 提供点群、透镜和印版。video_stage_trace 核对同轴曲线。video_stage_fade 保护渐隐。video_stage_matte 保护离屏纹理。预检给出本稿的标注、投影与标牌规则。
 * [OUTPUT]: 注入跨镜轨迹、点群、透镜、印版、配音时钟、完整取景、曲线对读、画布文字校正、字幕、纹理裁切、渐变淡出和单帧恢复。illustrate 记录补画镜号。
 * [POS]: video_storyboard.js 补画指定镜头。未选中的镜头仍调用原作者时间轴。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::video_prompt::{VideoAssetMeta, VideoDirectorPlan};
pub struct PaletteTokens {
    pub id: &'static str,
    pub label: &'static str,
    pub bg: &'static str,
    pub surface: &'static str,
    pub fg: &'static str,
    pub muted: &'static str,
    pub accent: &'static str,
    pub accent2: &'static str,
    pub border: &'static str,
}

pub const MASTER_PALETTES: &[PaletteTokens] = &[
    PaletteTokens {
        id: "warm-editorial",
        label: "暖纸编辑部（Vox / 深度人文）",
        bg: "#F5F0E6",
        surface: "#EAE2D3",
        fg: "#1B1815",
        muted: "#5F574D",
        accent: "#D94E2A",
        accent2: "#E8A631",
        border: "rgba(27,24,21,0.16)",
    },
    PaletteTokens {
        id: "deep-indigo",
        label: "深海星图（Kurzgesagt / 硬核科普）",
        bg: "#0B1026",
        surface: "#151E3F",
        fg: "#F4F6FB",
        muted: "#A4B2D1",
        accent: "#FF6B4A",
        accent2: "#38BDF8",
        border: "rgba(244,246,251,0.16)",
    },
    PaletteTokens {
        id: "swiss-kinetic",
        label: "瑞士冷峻画报（观点交锋 / 评测）",
        bg: "#ECEAE4",
        surface: "#DFDCD4",
        fg: "#141413",
        muted: "#55534D",
        accent: "#E03A2B",
        accent2: "#1D4ED8",
        border: "rgba(20,20,19,0.20)",
    },
    PaletteTokens {
        id: "noir-cinema",
        label: "暗室胶片（人物传记 / 历史故事）",
        bg: "#111216",
        surface: "#1C1F26",
        fg: "#F3EFE8",
        muted: "#A7A299",
        accent: "#E98B3A",
        accent2: "#E2C18B",
        border: "rgba(243,239,232,0.14)",
    },
    PaletteTokens {
        id: "ink-jade",
        label: "东方青绿画卷（文化 / 哲学 / 随笔）",
        bg: "#F2EFE7",
        surface: "#E4DFD2",
        fg: "#1B2A26",
        muted: "#4F625C",
        accent: "#2A7B6F",
        accent2: "#C84B31",
        border: "rgba(27,42,38,0.16)",
    },
    PaletteTokens {
        id: "precision-tech",
        label: "极客终端（工程架构 / 数据研报）",
        bg: "#0C1117",
        surface: "#161E29",
        fg: "#E6EDF3",
        muted: "#8B9BB0",
        accent: "#F0883E",
        accent2: "#3FB950",
        border: "rgba(230,237,243,0.15)",
    },
];

pub fn resolve_palette_tokens(plan: &VideoDirectorPlan) -> &'static PaletteTokens {
    let id = plan.palette_preset.trim().to_ascii_lowercase();
    if let Some(found) = MASTER_PALETTES.iter().find(|p| p.id == id) {
        return found;
    }
    let mood = plan.color_mood.to_ascii_lowercase();
    if mood.contains("暖纸") || mood.contains("vox") || mood.contains("paper") {
        return &MASTER_PALETTES[0];
    }
    if mood.contains("靛") || mood.contains("星") || mood.contains("kurzgesagt") {
        return &MASTER_PALETTES[1];
    }
    if mood.contains("瑞士") || mood.contains("swiss") || mood.contains("画报") {
        return &MASTER_PALETTES[2];
    }
    if mood.contains("青绿") || mood.contains("宣纸") || mood.contains("jade") {
        return &MASTER_PALETTES[4];
    }
    if mood.contains("极客") || mood.contains("终端") || mood.contains("tech") {
        return &MASTER_PALETTES[5];
    }
    &MASTER_PALETTES[3] // noir-cinema safe default
}

/// 编排、复检、字幕共用同一条底部安全线。
pub(crate) fn bottom_safe_px(w: u32, h: u32, visible: bool, bilingual: bool) -> u32 {
    let fraction = match (visible, h > w, bilingual) {
        (false, _, _) => 0.,
        (true, true, true) => 0.21,
        (true, true, false) => 0.16,
        (true, false, true) => 0.19,
        (true, false, false) => 0.14,
    };
    (h as f64 * fraction) as u32
}

/// 在作者脚本运行前安装舞台工具，画面就绪后挂载字幕和取景保护。
pub fn wrap_stage_html_with_runtime(
    raw_html: &str,
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    width: u32,
    height: u32,
    total_duration: f64,
    show_subtitles: bool,
    bilingual: bool,
    has_wenkai_font: bool,
    has_audio: bool,
    label_inks: &[serde_json::Value],
) -> String {
    let is_portrait = height > width;
    let pal = resolve_palette_tokens(plan);
    let font_face = if has_wenkai_font {
        "@font-face { font-family: 'LXGW WenKai'; src: url('./fonts/wenkai.ttf') format('truetype'); font-weight: 100 900; font-display: block; }"
    } else {
        ""
    };
    let sub_bottom = (height as f64 * if is_portrait { 0.064 } else { 0.035 }) as u32;
    let max_height =
        bottom_safe_px(width, height, show_subtitles, bilingual).saturating_sub(sub_bottom + 2);
    let primary_px = if is_portrait {
        ((width as f64) * 0.050).round().clamp(26.0, 54.0) as u32
    } else {
        ((height as f64) * 0.044).round().clamp(24.0, 44.0) as u32
    };
    let secondary_px = ((primary_px as f64) * 0.64).round().clamp(16.0, 28.0) as u32;
    let cues_json = crate::video_captions::stage_cues(plan, has_audio, bilingual);

    let full_images: std::collections::BTreeMap<_, _> = plan
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, s)| s.keep_whole() && !s.image_refs.is_empty())
        .filter_map(|(i, s)| {
            let paths: Vec<_> = assets
                .iter()
                .filter(|a| a.local_image() && s.image_refs.contains(&a.id))
                .map(|a| &a.rel_path)
                .collect();
            (!paths.is_empty()).then_some((i, paths))
        })
        .collect();
    let script_data = |v: serde_json::Value| v.to_string().replace('<', r"\u003c");
    let full_images = script_data(serde_json::json!(full_images));
    let label_inks = script_data(serde_json::json!(label_inks));
    let head_inject = format!(
        r#"<style id="sip-video-runtime-style">
{font_face}
:root {{
  --sip-bg: {bg};
  --sip-surface: {surface};
  --sip-fg: {fg};
  --sip-muted: {muted};
  --sip-accent: {accent};
  --sip-accent2: {accent2};
  --sip-border: {border};
}}
html, body {{
  width: {width}px !important;
  height: {height}px !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
  -webkit-font-smoothing: antialiased;
}}
img[data-sip-frame] {{
  object-fit: contain !important;
  object-position: center !important;
  box-sizing: border-box !important;
  padding: var(--sip-frame-y, 0px) var(--sip-frame-x, 0px) !important;
}}
#sip-progress-track {{
  position: fixed;
  top: 0; left: 0; width: 100%; height: 4px;
  background: rgba(255,255,255,0.12);
  z-index: 99990; pointer-events: none;
}}
#sip-progress-bar {{
  height: 100%; width: 0%;
  background: linear-gradient(90deg, var(--sip-accent), var(--sip-accent2));
}}
#sip-sub-hud {{
  position: fixed;
  left: 5%; right: 5%; bottom: {sub_bottom}px;
  z-index: 99995;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 6px; text-align: center; pointer-events: none; opacity: 0;
}}
#sip-sub-pill {{
  box-sizing: border-box; max-width: 96%; width: max-content;
  overflow-wrap: anywhere; text-wrap: balance; transform-origin: center bottom;
  padding: 0.8vmin 1.8vmin;
  border-radius: 1.1vmin;
  background: rgba(14, 15, 20, 0.78);
  border: 1px solid rgba(255, 255, 255, 0.16);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.32);
}}
#sip-sub-primary {{
  font-family: 'LXGW WenKai', 'PingFang SC', 'Hiragino Sans GB', sans-serif;
  font-size: {primary_px}px; line-height: 1.36; font-weight: 700;
  color: #FAF9F6; letter-spacing: 0.02em;
}}
.sip-sw {{ display: inline; transition: none; }}
.sip-unit {{ white-space: nowrap; }}
.sip-sw-past {{ color: rgba(250, 249, 246, 0.96); }}
.sip-sw-now {{ color: #FFDA89; }}
.sip-sw-next {{ color: rgba(250, 249, 246, 0.82); }}
#sip-sub-secondary {{
  margin-top: 4px;
  font-family: 'SF Pro Display', 'Inter', 'PingFang SC', sans-serif;
  font-size: {secondary_px}px; line-height: 1.3; font-weight: 500;
  color: rgba(236, 238, 245, 0.84);
}}
#sip-grain-layer {{
  position: fixed; inset: 0; z-index: 99980; pointer-events: none;
  opacity: 0.036; mix-blend-mode: overlay;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.82' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E");
}}
.sip-paper-quote {{
  position: relative; padding: 28px 34px; border-radius: 22px;
  background: linear-gradient(155deg, #FBF8F1 0%, #F2EBDD 100%);
  color: #1D1B18; border: 2px solid rgba(29, 27, 24, 0.14);
  box-shadow: 0 28px 64px rgba(0, 0, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.8);
  transform-origin: center center;
}}
.sip-paper-label {{
  font-family: 'SF Pro Display', 'PingFang SC', sans-serif;
  font-size: 16px; font-weight: 700; letter-spacing: 0.12em;
  text-transform: uppercase; color: rgba(29, 27, 24, 0.55); margin-bottom: 12px;
}}
.sip-paper-body {{
  font-family: 'LXGW WenKai', 'Noto Serif SC', 'PingFang SC', serif;
  font-size: 32px; line-height: 1.54; font-weight: 600; color: #1A1815;
}}
.sip-paper-hl {{
  padding: 2px 6px; border-radius: 6px;
  background-image: linear-gradient(95deg, rgba(248, 196, 68, 0.78), rgba(245, 165, 71, 0.68));
  background-repeat: no-repeat; background-size: 0% 100%;
  box-decoration-break: clone; -webkit-box-decoration-break: clone;
}}
.sip-barchart {{ display: flex; flex-direction: column; gap: 18px; width: 100%; }}
.sip-bar-row {{ display: flex; flex-direction: column; gap: 8px; }}
.sip-bar-head {{ display: flex; justify-content: space-between; align-items: baseline; font-size: 24px; font-weight: 700; color: var(--sip-fg); }}
.sip-bar-val {{ font-family: 'SF Pro Display', monospace; color: var(--sip-accent); }}
.sip-bar-track {{ width: 100%; height: 22px; border-radius: 999px; background: var(--sip-surface); border: 2px solid var(--sip-border); overflow: hidden; }}
.sip-bar-fill {{ height: 100%; width: 0%; border-radius: 999px; background: var(--sip-accent); }}
.sip-split {{ display: grid; grid-template-columns: 1fr 1fr; gap: 20px; width: 100%; position: relative; }}
.sip-split-col {{ padding: 26px; border-radius: 22px; background: var(--sip-surface); border: 2px solid var(--sip-border); }}
.sip-split-col.is-right {{ border-color: var(--sip-accent); }}
.sip-split-tag {{ font-size: 18px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--sip-muted); margin-bottom: 10px; }}
.sip-split-col.is-right .sip-split-tag {{ color: var(--sip-accent); }}
.sip-split-title {{ font-size: 32px; font-weight: 800; line-height: 1.25; color: var(--sip-fg); margin-bottom: 10px; }}
.sip-split-body {{ font-size: 24px; line-height: 1.48; color: var(--sip-muted); }}
.sip-flow {{ display: flex; flex-direction: column; gap: 14px; width: 100%; }}
.sip-flow-node {{ display: flex; align-items: center; gap: 18px; padding: 20px 24px; border-radius: 20px; background: var(--sip-surface); border: 2px solid var(--sip-border); }}
.sip-flow-idx {{ width: 44px; height: 44px; border-radius: 999px; display: flex; align-items: center; justify-content: center; font-size: 22px; font-weight: 800; background: var(--sip-accent); color: #FAF9F6; flex-shrink: 0; }}
.sip-flow-text {{ font-size: 26px; font-weight: 700; line-height: 1.35; color: var(--sip-fg); }}
.sip-flow-line {{ width: 3px; height: 22px; margin-left: 44px; background: var(--sip-accent); transform-origin: top center; }}
</style>
<script type="application/json" id="sip-video-cues">{cues_json}</script>
<script id="sip-stage-primitives">
(function() {{
  if (window.SipStage) return;
  {matte}
  function clamp01(v) {{
    const n = Number(v);
    if (!Number.isFinite(n)) return 0;
    return n < 0 ? 0 : (n > 1 ? 1 : n);
  }}
  function progress(t, start, dur) {{
    const d = Math.max(0.001, Number(dur) || 0.5);
    return clamp01(((Number(t) || 0) - (Number(start) || 0)) / d);
  }}
  function easeOutExpo(p) {{
    const x = clamp01(p);
    return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
  }}
  function easeOutBack(p, overshoot) {{
    const x = clamp01(p);
    const c1 = typeof overshoot === 'number' ? overshoot : 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
  }}
  function spring(p, stiffness, damping) {{
    const x = clamp01(p);
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const k = Number(stiffness) || 180;
    const d = Number(damping) || 18;
    const omega = Math.sqrt(k);
    const zeta = d / (2 * omega);
    const t = x * 1.15;
    if (zeta < 1) {{
      const wd = omega * Math.sqrt(1 - zeta * zeta);
      return 1 - Math.exp(-zeta * omega * t) * (Math.cos(wd * t) + (zeta * omega / wd) * Math.sin(wd * t));
    }}
    return 1 - Math.exp(-omega * t) * (1 + omega * t);
  }}
  function stagger(t, start, index, gap, dur) {{
    const g = typeof gap === 'number' ? gap : 0.1;
    const d = typeof dur === 'number' ? dur : 0.55;
    return progress(t, (Number(start) || 0) + (Number(index) || 0) * g, d);
  }}
  function counter(el, from, to, p, fmt) {{
    if (!el) return;
    const e = easeOutExpo(p);
    const val = (Number(from) || 0) + ((Number(to) || 0) - (Number(from) || 0)) * e;
    el.textContent = typeof fmt === 'function' ? fmt(val) : String(Math.round(val));
  }}
  function drawPath(el, p) {{
    if (!el || typeof el.getTotalLength !== 'function') return;
    let len = Number(el.dataset.sipPathLen);
    if (!Number.isFinite(len) || len <= 0) {{
      try {{ len = el.getTotalLength(); }} catch (_) {{ len = 0; }}
      if (len > 0) {{
        el.dataset.sipPathLen = String(len);
        el.style.strokeDasharray = String(len);
      }}
    }}
    if (len > 0) {{
      el.style.strokeDashoffset = String((len * (1 - clamp01(p))).toFixed(2));
    }}
  }}
  function highlight(el, p) {{
    if (!el) return;
    el.style.backgroundRepeat = 'no-repeat';
    el.style.backgroundSize = (easeOutExpo(p) * 100).toFixed(1) + '% 100%';
  }}
  function camera(el, t, start, dur, opts) {{
    if (!el) return;
    const o = opts || {{}};
    const p = easeOutExpo(progress(t, start, dur));
    const s = (typeof o.scaleFrom === 'number' ? o.scaleFrom : 1) + ((typeof o.scaleTo === 'number' ? o.scaleTo : 1.05) - (typeof o.scaleFrom === 'number' ? o.scaleFrom : 1)) * p;
    const x = (typeof o.xFrom === 'number' ? o.xFrom : 0) + ((typeof o.xTo === 'number' ? o.xTo : 0) - (typeof o.xFrom === 'number' ? o.xFrom : 0)) * p;
    const y = (typeof o.yFrom === 'number' ? o.yFrom : 0) + ((typeof o.yTo === 'number' ? o.yTo : 0) - (typeof o.yFrom === 'number' ? o.yFrom : 0)) * p;
    el.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + s.toFixed(4) + ')';
  }}
  function worldCamera(el, t, keyframes) {{
    if (!el || !Array.isArray(keyframes) || keyframes.length === 0) return;
    const time = Number(t) || 0;
    let a = keyframes[0], b = keyframes[keyframes.length - 1];
    if (time <= (Number(a.t) || 0)) {{ b = a; }}
    else if (time >= (Number(b.t) || 0)) {{ a = b; }}
    else {{
      for (let i = 0; i < keyframes.length - 1; i++) {{
        const k0 = keyframes[i], k1 = keyframes[i + 1];
        if (time >= (Number(k0.t) || 0) && time <= (Number(k1.t) || 0)) {{ a = k0; b = k1; break; }}
      }}
    }}
    const dt = Math.max(0.0001, (Number(b.t) || 0) - (Number(a.t) || 0));
    const u = a === b ? 0 : clamp01((time - (Number(a.t) || 0)) / dt);
    const e = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
    const x = (Number(a.x) || 0) + ((Number(b.x) || 0) - (Number(a.x) || 0)) * e;
    const y = (Number(a.y) || 0) + ((Number(b.y) || 0) - (Number(a.y) || 0)) * e;
    const s = (typeof a.scale === 'number' ? a.scale : 1) + ((typeof b.scale === 'number' ? b.scale : 1) - (typeof a.scale === 'number' ? a.scale : 1)) * e;
    const rot = (Number(a.rot) || 0) + ((Number(b.rot) || 0) - (Number(a.rot) || 0)) * e;
    el.style.transformOrigin = '50% 50%';
    el.style.transform = 'translate3d(' + (-x).toFixed(2) + 'px,' + (-y).toFixed(2) + 'px,0) scale(' + s.toFixed(4) + ') rotate(' + rot.toFixed(3) + 'deg)';
  }}
  function beatPulse(t, atSec, dur) {{
    const d = Math.max(0.08, Number(dur) || 0.42);
    const u = ((Number(t) || 0) - (Number(atSec) || 0)) / d;
    if (u <= 0 || u >= 1) return 0;
    return Math.sin(Math.PI * Math.pow(u, 0.72));
  }}
  function stepTime(t, fps) {{
    const f = Math.max(1, Number(fps) || 12);
    return Math.floor((Number(t) || 0) * f) / f;
  }}
  function rand(seed) {{
    let s = (Math.floor(Number(seed) || 1) | 0) + 0x6D2B79F5;
    s = Math.imul(s ^ (s >>> 15), s | 1);
    s ^= s + Math.imul(s ^ (s >>> 7), s | 61);
    return ((s ^ (s >>> 14)) >>> 0) / 4294967296;
  }}
  function noise1D(x, seed) {{
    const xi = Math.floor(Number(x) || 0);
    const xf = (Number(x) || 0) - xi;
    const u = xf * xf * (3 - 2 * xf);
    const a = rand(xi * 374761393 + (Number(seed) || 17));
    const b = rand((xi + 1) * 374761393 + (Number(seed) || 17));
    return a + (b - a) * u;
  }}
  function handheld(t, amp, speed) {{
    const time = Number(t) || 0;
    const a = typeof amp === 'number' ? amp : 2.6;
    const sp = typeof speed === 'number' ? speed : 0.85;
    return {{
      x: (Math.sin(time * sp * 1.3) * 0.6 + Math.cos(time * sp * 2.1 + 1.4) * 0.4) * a,
      y: (Math.cos(time * sp * 1.1 + 0.7) * 0.65 + Math.sin(time * sp * 1.9) * 0.35) * a,
      rot: Math.sin(time * sp * 0.7 + 0.3) * (a * 0.08)
    }};
  }}
  function parallax(el, t, start, dur, depth) {{
    if (!el) return;
    const d = typeof depth === 'number' ? depth : 1.0;
    const p = progress(t, start, dur);
    el.style.transform = 'translate3d(' + ((p - 0.5) * -28 * d).toFixed(2) + 'px,' + (Math.sin((Number(t) || 0) * 0.9 + d) * 4 * d).toFixed(2) + 'px,0)';
  }}
  function wipeMask(el, p, dir) {{
    if (!el) return;
    const x = easeOutExpo(p) * 100;
    const d = String(dir || 'left');
    if (d === 'circle') el.style.clipPath = 'circle(' + (x * 0.85).toFixed(1) + '% at 50% 50%)';
    else if (d === 'right') el.style.clipPath = 'inset(0 0 0 ' + (100 - x).toFixed(1) + '%)';
    else if (d === 'up') el.style.clipPath = 'inset(' + (100 - x).toFixed(1) + '% 0 0 0)';
    else if (d === 'down') el.style.clipPath = 'inset(0 0 ' + (100 - x).toFixed(1) + '% 0)';
    else el.style.clipPath = 'inset(0 ' + (100 - x).toFixed(1) + '% 0 0)';
  }}
  function zoomThrough(outEl, inEl, p) {{
    const x = easeOutExpo(p);
    if (outEl) {{
      outEl.style.opacity = String(Math.max(0, 1 - x * 1.25).toFixed(3));
      outEl.style.transform = 'scale(' + (1 + x * 0.22).toFixed(4) + ')';
    }}
    if (inEl) {{
      inEl.style.opacity = String(Math.min(1, x * 1.15).toFixed(3));
      inEl.style.transform = 'scale(' + (0.86 + x * 0.14).toFixed(4) + ')';
    }}
  }}
  function mountPaperQuote(el, opts, p) {{
    if (!el) return;
    const o = opts || {{}};
    const excerpt = String(o.excerpt || '').trim();
    if (!excerpt) {{ el.style.display = 'none'; return; }}
    el.style.display = 'block';
    const hl = String(o.highlight || '').trim();
    const label = String(o.sourceLabel || 'EXCERPT · 原文真迹');
    const key = excerpt + '|' + hl + '|' + label;
    if (el.dataset.sipQuoteKey !== key) {{
      el.dataset.sipQuoteKey = key;
      el.classList.add('sip-paper-quote');
      el.textContent = '';
      const lb = document.createElement('div');
      lb.className = 'sip-paper-label';
      lb.textContent = label;
      const body = document.createElement('div');
      body.className = 'sip-paper-body';
      if (hl && excerpt.indexOf(hl) !== -1) {{
        const idx = excerpt.indexOf(hl);
        if (idx > 0) body.appendChild(document.createTextNode(excerpt.slice(0, idx)));
        const mark = document.createElement('span');
        mark.className = 'sip-paper-hl';
        mark.textContent = hl;
        body.appendChild(mark);
        if (idx + hl.length < excerpt.length) body.appendChild(document.createTextNode(excerpt.slice(idx + hl.length)));
      }} else {{
        body.textContent = excerpt;
      }}
      el.appendChild(lb);
      el.appendChild(body);
    }}
    const enter = easeOutExpo(clamp01(p * 2.4));
    const hlProg = clamp01((p - 0.18) / 0.45);
    el.style.opacity = String(enter.toFixed(3));
    el.style.transform = 'perspective(900px) rotateX(' + (((1 - enter) * 5.5 - 1.2)).toFixed(2) + 'deg) rotateZ(-0.6deg) scale(' + (0.94 + enter * 0.06 + clamp01(p) * 0.03).toFixed(4) + ')';
    const markEl = el.querySelector('.sip-paper-hl');
    if (markEl) highlight(markEl, hlProg);
  }}
  function mountBarChart(el, items, p) {{
    if (!el || !Array.isArray(items) || items.length === 0) return;
    const key = JSON.stringify(items);
    let maxVal = 1;
    for (let i = 0; i < items.length; i++) maxVal = Math.max(maxVal, Number(items[i].value) || 0);
    if (el.dataset.sipChartKey !== key) {{
      el.dataset.sipChartKey = key;
      el.classList.add('sip-barchart');
      el.textContent = '';
      items.forEach(function(it, idx) {{
        const row = document.createElement('div');
        row.className = 'sip-bar-row';
        const head = document.createElement('div');
        head.className = 'sip-bar-head';
        const lb = document.createElement('span');
        lb.textContent = String(it.label || '');
        const val = document.createElement('span');
        val.className = 'sip-bar-val';
        val.dataset.idx = String(idx);
        head.appendChild(lb);
        head.appendChild(val);
        const track = document.createElement('div');
        track.className = 'sip-bar-track';
        const fill = document.createElement('div');
        fill.className = 'sip-bar-fill';
        fill.dataset.idx = String(idx);
        if (it.highlight) fill.style.background = 'linear-gradient(90deg, var(--sip-accent), var(--sip-accent2))';
        else fill.style.background = 'var(--sip-muted)';
        track.appendChild(fill);
        row.appendChild(head);
        row.appendChild(track);
        el.appendChild(row);
      }});
    }}
    const fills = el.querySelectorAll('.sip-bar-fill');
    const vals = el.querySelectorAll('.sip-bar-val');
    items.forEach(function(it, idx) {{
      const ip = easeOutExpo(clamp01((p - idx * 0.1) / 0.52));
      const v = Number(it.value) || 0;
      const pct = Math.max(2, (v / maxVal) * 100 * ip);
      if (fills[idx]) fills[idx].style.width = pct.toFixed(1) + '%';
      if (vals[idx]) {{
        const suffix = String(it.suffix || '');
        vals[idx].textContent = String(Math.round(v * ip)) + suffix;
      }}
    }});
  }}
  function mountSplitCompare(el, opts, p) {{
    if (!el || !opts) return;
    const key = JSON.stringify(opts);
    if (el.dataset.sipSplitKey !== key) {{
      el.dataset.sipSplitKey = key;
      el.classList.add('sip-split');
      el.textContent = '';
      ['left', 'right'].forEach(function(side) {{
        const col = document.createElement('div');
        col.className = 'sip-split-col ' + (side === 'right' ? 'is-right' : 'is-left');
        const tag = document.createElement('div');
        tag.className = 'sip-split-tag';
        tag.textContent = String(opts[side + 'Tag'] || (side === 'left' ? '常见误区' : '真相'));
        const t = document.createElement('div');
        t.className = 'sip-split-title';
        t.textContent = String(opts[side + 'Title'] || '');
        const b = document.createElement('div');
        b.className = 'sip-split-body';
        b.textContent = String(opts[side + 'Body'] || '');
        col.appendChild(tag); col.appendChild(t); col.appendChild(b);
        el.appendChild(col);
      }});
    }}
    const lCol = el.querySelector('.is-left');
    const rCol = el.querySelector('.is-right');
    const lp = easeOutExpo(clamp01(p * 2.5));
    const rp = easeOutBack(clamp01((p - 0.16) * 2.2), 1.2);
    if (lCol) {{ lCol.style.opacity = String(lp.toFixed(3)); lCol.style.transform = 'translateX(' + ((1 - lp) * -36).toFixed(1) + 'px)'; }}
    if (rCol) {{ rCol.style.opacity = String(clamp01((p - 0.14) * 3.0).toFixed(3)); rCol.style.transform = 'translateX(' + ((1 - rp) * 36).toFixed(1) + 'px) scale(' + (0.96 + rp * 0.04).toFixed(4) + ')'; }}
  }}
  function mountFlowNodes(el, steps, p) {{
    if (!el || !Array.isArray(steps) || steps.length === 0) return;
    const key = JSON.stringify(steps);
    if (el.dataset.sipFlowKey !== key) {{
      el.dataset.sipFlowKey = key;
      el.classList.add('sip-flow');
      el.textContent = '';
      steps.forEach(function(st, idx) {{
        const node = document.createElement('div');
        node.className = 'sip-flow-node';
        const badge = document.createElement('div');
        badge.className = 'sip-flow-idx';
        badge.textContent = String(idx + 1);
        const txt = document.createElement('div');
        txt.className = 'sip-flow-text';
        txt.textContent = String(st || '');
        node.appendChild(badge); node.appendChild(txt);
        el.appendChild(node);
        if (idx < steps.length - 1) {{
          const line = document.createElement('div');
          line.className = 'sip-flow-line';
          el.appendChild(line);
        }}
      }});
    }}
    const nodes = el.querySelectorAll('.sip-flow-node');
    const lines = el.querySelectorAll('.sip-flow-line');
    for (let i = 0; i < nodes.length; i++) {{
      const np = easeOutExpo(clamp01((p - i * 0.14) / 0.42));
      nodes[i].style.opacity = String(np.toFixed(3));
      nodes[i].style.transform = 'translateY(' + ((1 - np) * 22).toFixed(1) + 'px)';
      if (lines[i]) {{
        const lp = easeOutExpo(clamp01((p - (i * 0.14 + 0.1)) / 0.25));
        lines[i].style.transform = 'scaleY(' + lp.toFixed(3) + ')';
      }}
    }}
  }}
  function autoFit(root) {{
    const scope = root || document.body;
    if (!scope || !scope.querySelectorAll) return;
    const nodes = scope.querySelectorAll('h1, h2, h3, .headline, .title, [data-autofit]');
    for (let i = 0; i < nodes.length; i++) {{
      const el = nodes[i];
      if (!el || el.id === 'sip-sub-primary' || el.id === 'sip-sub-secondary') continue;
      if (el.offsetParent === null) continue;
      const cw = el.clientWidth, ch = el.clientHeight;
      if (cw < 20 || ch < 12) continue;
      let baseFs = Number(el.dataset.sipBaseFs);
      if (!Number.isFinite(baseFs) || baseFs <= 0) {{
        baseFs = parseFloat(window.getComputedStyle(el).fontSize) || 24;
        el.dataset.sipBaseFs = String(baseFs);
      }}
      if (el.scrollWidth <= cw + 2 && el.scrollHeight <= ch + 2) continue;
      let ratio = 0.94;
      for (let step = 0; step < 5; step++) {{
        el.style.fontSize = (baseFs * ratio).toFixed(1) + 'px';
        if (el.scrollWidth <= cw + 2 && el.scrollHeight <= ch + 2) break;
        ratio = Math.max(0.72, ratio - 0.06);
      }}
    }}
  }}
  window.SipStage = {{
    ...({clock})(JSON.parse(document.getElementById('sip-video-cues').textContent)),
    palette: {{ id: '{pid}', bg: '{bg}', surface: '{surface}', fg: '{fg}', muted: '{muted}', accent: '{accent}', accent2: '{accent2}' }},
    clamp01: clamp01, progress: progress, easeOutExpo: easeOutExpo, easeOutBack: easeOutBack,
    spring: spring, stagger: stagger, counter: counter, drawPath: drawPath,
    highlight: highlight, camera: camera, worldCamera: worldCamera, beatPulse: beatPulse,
    ...{materials}, particles: {particles}, stepTime: stepTime, rand: rand,
    noise1D: noise1D, handheld: handheld, parallax: parallax, wipeMask: wipeMask,
    zoomThrough: zoomThrough, mountPaperQuote: mountPaperQuote,
    mountBarChart: mountBarChart, mountSplitCompare: mountSplitCompare,
    mountFlowNodes: mountFlowNodes, autoFit: autoFit
  }};
}})();
</script>"#,
        matte = if raw_html.contains("createPattern") {
            include_str!("video_stage_matte.js")
        } else {
            ""
        },
        clock = include_str!("video_stage_clock.js"),
        particles = include_str!("video_stage_particles.js"),
        materials = include_str!("video_stage_materials.js"),
        pid = pal.id,
        bg = pal.bg,
        surface = pal.surface,
        fg = pal.fg,
        muted = pal.muted,
        accent = pal.accent,
        accent2 = pal.accent2,
        border = pal.border,
    );
    let body_inject = format!(
        r#"<div id="sip-grain-layer"></div>
<div id="sip-progress-track"><div id="sip-progress-bar"></div></div>
<div id="sip-sub-hud"><div id="sip-sub-pill"><div id="sip-sub-primary"></div><div id="sip-sub-secondary"></div></div></div>
<script id="sip-video-runtime-script">
(function() {{
  document.getElementById('sip-stage-primitives')?.__sipFinishMatte?.();
  const CUES = JSON.parse(document.getElementById('sip-video-cues').textContent);
  const TOTAL = {total_duration:.4}, SHOW_SUBS = {show_subtitles}, maxHeight = {max_height};
  const fitImages = ({image_script})({full_images});
  const rules = {label_inks}, trace = ({trace_script})(CUES, rules);
  const fitText = ({text_script}), guardFade = ({fade_script});
  const userSeek = typeof window.__sipVideoSeek === 'function' ? ({seek_script})(guardFade(trace.wrap(fitText(window.__sipVideoSeek, CUES, rules))), CUES) : null;
  window.__sipStageMissingSeek = !userSeek;
  {caption_script}
  let lastAutoFitScene = -1;
  if (fitImages) window.__sipRefitImages = () => fitImages(lastAutoFitScene);
  window.__sipVideoSeek = function(t, fps) {{
    let adjusted = false;
    try {{ if (userSeek) adjusted = userSeek(t, fps); }} catch (e) {{ window.__sipLastSeekError = String(e?.message || e) || '无法绘制'; }}
    updateHud(t);
    if (window.SipStage && typeof window.SipStage.autoFit === 'function') {{
      const clamped = Math.max(0, Math.min(TOTAL, Number(t) || 0));
      let sceneIdx = 0;
      if (Array.isArray(CUES)) {{
        for (let i = 0; i < CUES.length; i++) {{
          if (clamped >= CUES[i].startSec && clamped < CUES[i].endSec) {{ sceneIdx = i; break; }}
        }}
      }}
      if (fitImages) fitImages(sceneIdx);
      if (sceneIdx !== lastAutoFitScene) {{
        lastAutoFitScene = sceneIdx;
        try {{ window.SipStage.autoFit(); }} catch (_) {{}}
      }}
    }}
    return adjusted;
  }};
  window.__sipVideoSeek.inspectTraces = trace.inspect;
  window.__sipVideoSeek(0);
}})();
</script>"#,
        image_script = include_str!("video_stage_media.js"),
        text_script = include_str!("video_stage_text.js"),
        fade_script = include_str!("video_stage_fade.js"),
        trace_script = include_str!("video_stage_trace.js"),
        seek_script = include_str!("video_stage_seek.js"),
        caption_script = include_str!("video_caption_hud.js"),
    );
    let mut out = raw_html.to_string();
    let lower = out.to_ascii_lowercase();
    let head = lower.find("</head>").unwrap_or(0);
    let before_script = lower[..head].find("<script").unwrap_or(head);
    out.insert_str(before_script, &head_inject);
    if let Some(pos) = out.to_ascii_lowercase().rfind("</body>") {
        out.insert_str(pos, &body_inject);
    } else {
        out.push_str(&body_inject);
    }
    out
}

/// 仅在整片没有可用舞台时绘制所有镜头。
pub fn build_fallback_stage_html(
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    width: u32,
    height: u32,
) -> String {
    illustrate(
        "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>",
        plan,
        assets,
        width,
        height,
        None,
    )
}

/// 局部补画在原稿与运行时字幕之间。其余镜头仍调用原稿的时间轴。
pub(crate) fn illustrate(
    raw: &str,
    plan: &VideoDirectorPlan,
    assets: &[VideoAssetMeta],
    width: u32,
    height: u32,
    selected: Option<&[usize]>,
) -> String {
    let pal = if plan.palette_preset.is_empty() && plan.color_mood.contains("米白纸") {
        &MASTER_PALETTES[0]
    } else {
        resolve_palette_tokens(plan)
    };
    let files: std::collections::BTreeMap<_, _> = assets
        .iter()
        .filter(|a| {
            a.local_image()
                && plan.scenes.iter().enumerate().any(|(i, s)| {
                    selected.is_none_or(|indices| indices.contains(&i))
                        && s.image_refs.contains(&a.id)
                })
        })
        .map(|a| (&a.id, &a.rel_path))
        .collect();
    let data = serde_json::json!({
        "width":width,"height":height,"selected":selected,"scenes":plan.scenes,"files":files,
        "title":plan.title,
        "palette":{"bg":pal.bg,"fg":pal.fg,"accent":pal.accent,"accent2":pal.accent2,"muted":pal.muted}
    }).to_string().replace('<',r"\u003c");
    let drawing = include_str!("video_storyboard.js");
    let shots = serde_json::json!(selected);
    let overlay = format!(
        r#"<canvas id="sip-illustration" width="{width}" height="{height}" style="position:fixed;inset:0;display:none;z-index:99970;pointer-events:none;width:{width}px;height:{height}px"></canvas>
<script id="sip-local-illustration" data-shots="{shots}">({drawing})({data});</script>"#
    );
    let mut out = raw.to_owned();
    let pos = out
        .to_ascii_lowercase()
        .rfind("</body>")
        .unwrap_or(out.len());
    out.insert_str(pos, &overlay);
    out
}

#[cfg(test)]
#[path = "video_stage_runtime_tests.rs"]
mod tests;
