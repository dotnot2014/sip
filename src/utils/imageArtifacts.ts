/**
 * [INPUT]: signal and Storage from "nsh"
 * [OUTPUT]: wantsDerivedImage 识别参考原图的创作指令。exports ImageAspectRatio, InfographicStyleId, ImageStylePresetId, DEFAULT_INFOGRAPHIC_STYLE, IMAGE_ASPECT_RATIOS, INFOGRAPHIC_STYLE_PRESETS, IMAGE_STYLE_PRESETS, InfographicStylePresetSpec, AiImageArtifactData, normalizeInfographicStyle, normalizeImageStylePreset, isInfographicLikePrompt, resolveEffectiveImageStyle, serializeImageArtifactBlock, parseImageArtifactBlock, extractImageRatioFromText, extractImageStyleFromText, applyImageStyleToPrompt, sharedImageRatio, sharedImageStyle, setSharedImageRatio, setSharedImageStyle, hydrateImagePrefsFromSettings
 * [POS]: Shared frontend contract for conversational AI image & infographic generation (5 aspect ratios, 8 publication-grade infographic styles with anti-clutter constraints, live NL ratio/style parsing, sip-image artifact serialization, and cross-reader default preference persistence)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, Storage } from "nsh";

export type ImageAspectRatio = "1:1" | "3:4" | "4:3" | "16:9" | "9:16";

export type InfographicStyleId =
  | "swiss_editorial"
  | "apple_bento"
  | "nyt_data"
  | "isometric_tech"
  | "dark_keynote"
  | "blueprint"
  | "risograph"
  | "clean_sketchnote";

export type ImageStylePresetId = "auto" | InfographicStyleId;

export const DEFAULT_INFOGRAPHIC_STYLE: InfographicStyleId = "swiss_editorial";

export interface ImageAspectRatioSpec {
  id: ImageAspectRatio;
  label: string;
  shortLabel: string;
  hint: string;
  /** Miniature aspect-frame dimensions (px) for instant visual shape recognition */
  boxW: number;
  boxH: number;
}

export const IMAGE_ASPECT_RATIOS: readonly ImageAspectRatioSpec[] = [
  { id: "1:1", label: "1:1 方图", shortLabel: "1:1", hint: "头像 / 朋友圈 / 概念卡", boxW: 11, boxH: 11 },
  { id: "3:4", label: "3:4 小红书", shortLabel: "3:4", hint: "小红书 / 竖版图解", boxW: 9, boxH: 12 },
  { id: "4:3", label: "4:3 幻灯片", shortLabel: "4:3", hint: "PPT / 课件配图", boxW: 12, boxH: 9 },
  { id: "16:9", label: "16:9 横屏", shortLabel: "16:9", hint: "公众号封面 / B站 / 宽屏", boxW: 14, boxH: 8 },
  { id: "9:16", label: "9:16 竖屏", shortLabel: "9:16", hint: "抖音 / 视频号 / 手机壁纸", boxW: 8, boxH: 14 },
] as const;

export interface InfographicStylePresetSpec {
  id: InfographicStyleId;
  label: string;
  shortDesc: string;
  reference: string;
  desc: string;
  /** [background, primary ink, single accent] for instant visual palette swatches */
  swatches: readonly [string, string, string];
  directive: string;
}

export const ANTI_CLUTTER_NEGATIVE =
  "严禁：粗黑手绘圆角框堆叠 01/02/03 流水账、文字背后涂抹脏橙色荧光笔刷底纹、廉价黑线稿卡通小人 clipart、彩虹杂色和大段文字墙。";

export const INFOGRAPHIC_STYLE_PRESETS: readonly InfographicStylePresetSpec[] = [
  {
    id: "swiss_editorial",
    label: "杂志编辑",
    shortDesc: "Monocle 纸感",
    reference: "Monocle / The Economist / Swiss Grid",
    desc: "暖米纸感底、极细网格分割线与赤陶红点缀，留白克制耐看",
    swatches: ["#F6F4EF", "#18181B", "#C84B31"],
    directive: `视觉风格：Swiss Grid 现代编辑杂志风信息图（对标 Monocle / The Economist）。暖米纸感底色 #F6F4EF，1px 极细网格分割线 #D8D3C8，墨黑大标题 #18181B 搭配出版衬线/无衬线强层级，单一赤陶红 #C84B31 点缀核心结论与数字，保持 ≥35% 呼吸留白。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "apple_bento",
    label: "便当网格",
    shortDesc: "Apple 模块化",
    reference: "Apple / Linear Bento Grid",
    desc: "浅冷灰底搭配纯白无描边卡片、超大 KPI 数字与克莱因蓝",
    swatches: ["#F5F6F8", "#111827", "#0066FF"],
    directive: `视觉风格：现代 Bento Grid 便当盒信息图（对标 Apple / Linear）。极浅冷灰底 #F5F6F8，纯白无描边微阴影圆角模块 #FFFFFF，不对称错落网格排版，超大号 KPI 数字作为视觉锚点，单一克莱因蓝 #0066FF 强调焦点，像素级对齐与充分留白。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "nyt_data",
    label: "数据新闻",
    shortDesc: "NYT 图表感",
    reference: "NYT Graphics / FiveThirtyEight",
    desc: "报纸白底、直接标注的迷你柱状/对比条，钢蓝朱红语义对比",
    swatches: ["#FAFAF9", "#111827", "#2563EB"],
    directive: `视觉风格：数据新闻出版信息图（对标 NYT Graphics / FiveThirtyEight）。洁净报纸白底 #FAFAF9，深炭文字 #111827，数据直接标注在迷你柱状图/比例条/对照条上（无冗余图例），使用钢蓝 #2563EB 与朱红 #DC2626 做克制的双色语义对比，极细坐标基线与充足留白。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "isometric_tech",
    label: "等距架构",
    shortDesc: "Stripe 矢量",
    reference: "Stripe / Wired / Kurzgesagt",
    desc: "灰蓝底 30° 精密轴测矢量模块与清晰数据流连线",
    swatches: ["#F4F7FA", "#0F172A", "#0284C7"],
    directive: `视觉风格：精密等距轴测科技信息图（对标 Stripe / Wired）。洁净灰蓝底 #F4F7FA，30° 精密轴测等距矢量模块、清晰的数据流向连线与分层立体架构，深海军蓝 #0F172A 标题搭配青蓝 #0284C7 节点高亮，干净平整、无杂乱贴图。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "dark_keynote",
    label: "深色发布",
    shortDesc: "Keynote 暗黑",
    reference: "Apple Keynote Dark Mode",
    desc: "曜石深炭底、暗色玻璃卡片、纯白锐利大字与琥珀金焦点",
    swatches: ["#0B0F17", "#F8FAFC", "#F59E0B"],
    directive: `视觉风格：Apple Keynote 暗黑高对比发布会信息图。曜石深炭底 #0B0F17，1px 微亮边暗色玻璃卡片 #151B26，纯白锐利大字标题 #F8FAFC 与清晰数字层次，柔和琥珀金 #F59E0B 作为唯一焦点光晕与高亮色，高级克制且极具视觉张力。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "blueprint",
    label: "工程蓝图",
    shortDesc: "建筑技术图纸",
    reference: "Architectural & Industrial Blueprint",
    desc: "深普鲁士蓝细密坐标网格、白色精密线稿与琥珀黄标注",
    swatches: ["#0E2A47", "#F8FAFC", "#F59E0B"],
    directive: `视觉风格：精密工程蓝图技术信息图。深普鲁士蓝底 #0E2A47 配极细淡白工程坐标网格，精准利落的纯白矢量技术线稿、剖面示意图与尺寸引线标注，关键参数与核心节点用琥珀黄 #F59E0B 标出，理性严谨、工业美学质感。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "risograph",
    label: "孔版画报",
    shortDesc: "Riso 套印艺术",
    reference: "Indie Risograph Print Zine",
    desc: "再生米纸网点肌理、群青与珊瑚红限量双色叠印",
    swatches: ["#F7F2E8", "#1D4ED8", "#E11D48"],
    directive: `视觉风格：独立设计杂志 Risograph 孔版套印信息图。再生米纸底色 #F7F2E8，细腻印刷油墨颗粒与网点肌理，限量群青 #1D4ED8、珊瑚红 #E11D48 与少量暖黄半透明叠印几何图形，强烈平面设计张力与复古现代气质，文字边缘锐利清晰。${ANTI_CLUTTER_NEGATIVE}`,
  },
  {
    id: "clean_sketchnote",
    label: "清雅笔记",
    shortDesc: "针管笔轻手账",
    reference: "Architect Fineliner / MUJI Clean Note",
    desc: "象牙纸极细针管笔线条与鼠尾草绿轻水彩，整洁雅致",
    swatches: ["#FDFBF7", "#27272A", "#4D7C6F"],
    directive: `视觉风格：清雅建筑师针管笔视觉笔记（对标无印良品/精品手账）。洁净象牙纸底 #FDFBF7，0.5mm 极细深灰针管笔克制线条与整齐留白分区，淡鼠尾草绿 #4D7C6F 轻薄水彩局部点缀，排版优雅清爽、中文端正易读，绝不使用粗黑马克笔涂鸦。${ANTI_CLUTTER_NEGATIVE}`,
  },
] as const;

export const IMAGE_STYLE_PRESETS = INFOGRAPHIC_STYLE_PRESETS;

export interface AiImageArtifactData {
  id: string;
  title?: string;
  prompt: string;
  rawPrompt?: string;
  revisedPrompt?: string;
  fileUrl: string;
  path?: string;
  aspectRatio: ImageAspectRatio;
  style?: ImageStylePresetId;
  provider?: string;
  model?: string;
  elapsedMs?: number;
}

export function normalizeImageAspectRatio(raw?: string | null): ImageAspectRatio {
  const s = (raw ?? "").trim();
  if (s === "3:4" || s === "4:3" || s === "16:9" || s === "9:16" || s === "1:1") {
    return s;
  }
  return "1:1";
}

export function normalizeInfographicStyle(raw?: string | null): InfographicStyleId {
  const s = (raw ?? "").trim();
  switch (s) {
    case "swiss_editorial":
    case "apple_bento":
    case "nyt_data":
    case "isometric_tech":
    case "dark_keynote":
    case "blueprint":
    case "risograph":
    case "clean_sketchnote":
      return s;
    // Legacy style migration
    case "infographic":
    case "editorial":
      return "swiss_editorial";
    case "minimal":
      return "apple_bento";
    case "whiteboard":
      return "clean_sketchnote";
    default:
      return DEFAULT_INFOGRAPHIC_STYLE;
  }
}

export function normalizeImageStylePreset(raw?: string | null): ImageStylePresetId {
  const s = (raw ?? "").trim();
  if (s === "auto") return "auto";
  return normalizeInfographicStyle(s);
}

export function getImageAspectRatioSpec(ratio: ImageAspectRatio): ImageAspectRatioSpec {
  return IMAGE_ASPECT_RATIOS.find((r) => r.id === ratio) ?? IMAGE_ASPECT_RATIOS[0]!;
}

export function getImageStylePreset(style: ImageStylePresetId): InfographicStylePresetSpec {
  const normalized = normalizeInfographicStyle(style);
  return (
    INFOGRAPHIC_STYLE_PRESETS.find((s) => s.id === normalized) ??
    INFOGRAPHIC_STYLE_PRESETS[0]!
  );
}

/**
 * Extract an explicit or platform-implied aspect ratio from natural language text.
 * Returns null if the user didn't mention any size/platform hint (so the remembered ratio applies).
 */
export function extractImageRatioFromText(raw: string): {
  ratio: ImageAspectRatio | null;
  matchedLabel?: string;
} {
  const text = raw.trim();
  if (!text) return { ratio: null };

  // 1. Explicit numeric ratio (e.g. 16:9, 16：9, 3/4, --ar 9:16, 16比9)
  const explicit = text.match(/(?:--ar\s*)?(16|9|4|3|1)\s*[:：/比]\s*(9|16|3|4|1)(?!\d)/i);
  if (explicit) {
    const pair = `${explicit[1]}:${explicit[2]}`;
    if (pair === "16:9" || pair === "9:16" || pair === "3:4" || pair === "4:3" || pair === "1:1") {
      return { ratio: pair, matchedLabel: pair };
    }
  }

  // 2. Platform & orientation semantics (ordered from most specific to general)
  if (/(?:小红书|竖卡|图文流)/i.test(text)) {
    return { ratio: "3:4", matchedLabel: "小红书 3:4" };
  }
  if (/(?:抖音|视频号|快手|reels|shorts|手机壁纸|手机竖屏|竖屏|9比16)/i.test(text)) {
    return { ratio: "9:16", matchedLabel: "竖屏 9:16" };
  }
  if (/(?:公众号封面|文章封面|头图|横屏|宽屏|横图|横版|b站|bilibili|youtube|电脑壁纸|桌面壁纸|landscape)/i.test(text)) {
    return { ratio: "16:9", matchedLabel: "横屏 16:9" };
  }
  if (/(?:幻灯片|课件|ppt配图|ppt图|4比3)/i.test(text)) {
    return { ratio: "4:3", matchedLabel: "幻灯片 4:3" };
  }
  if (/(?:方图|正方形|头像|square|1比1)/i.test(text)) {
    return { ratio: "1:1", matchedLabel: "方图 1:1" };
  }
  if (/(?:竖图|竖版|portrait)/i.test(text)) {
    return { ratio: "3:4", matchedLabel: "竖图 3:4" };
  }

  return { ratio: null };
}

const INFOGRAPHIC_LIKE_RE =
  /(?:信息图|图解|流程图|架构图|示意图|知识卡|概念图|总结|核心观点|核心逻辑|要点|对比|时间线|这篇文章|这期节目|这一章|infographic|diagram|chart)/i;

export function isInfographicLikePrompt(raw: string): boolean {
  const text = raw.trim();
  if (!text) return false;
  return INFOGRAPHIC_LIKE_RE.test(text);
}

/**
 * Extract an EXPLICIT visual style preset ONLY when the user names a specific style.
 * Generic words like "信息图" or "图解" intentionally return null so the user's chosen default style wins.
 */
export function extractImageStyleFromText(raw: string): InfographicStyleId | null {
  const text = raw.trim();
  if (!text) return null;
  if (/(?:便当|bento|linear|模块卡片|苹果风)/i.test(text)) return "apple_bento";
  if (/(?:数据新闻|nyt|纽约时报|经济学人|economist|fivethirtyeight|数据图表)/i.test(text)) return "nyt_data";
  if (/(?:等距|轴测|isometric|立体架构)/i.test(text)) return "isometric_tech";
  if (/(?:深色|暗黑|黑底|keynote|发布会)/i.test(text)) return "dark_keynote";
  if (/(?:蓝图|blueprint|工程图|建筑图纸|技术图纸)/i.test(text)) return "blueprint";
  if (/(?:孔版|risograph|riso|套印|版画)/i.test(text)) return "risograph";
  if (/(?:手绘|白板|手账|针管笔|sketchnote|速写|清雅笔记)/i.test(text)) return "clean_sketchnote";
  if (/(?:瑞士|swiss|杂志|编辑|monocle|editorial)/i.test(text)) return "swiss_editorial";
  return null;
}

// 只有用户要求实际出图时才启动第二步。只分析、索要提示词和否定句不生图。
export function wantsDerivedImage(raw: string): boolean {
  const q = raw.trim();
  if (/不要|不用|无需|无须|别画|不必|先别|不生成|不画|不做|只需|只要文字|仅描述|提示词|怎么|如何|能否|是否|为什么|怎麼|無需|提示詞|prompt|how (to|can)|do not|don't|without|説明だけ|生成しない/i.test(q)) return false;
  const command = /(?:衍生|生成|做|绘制|创作|繪製|創作|[画畫](?=一|张|幅|个|張|個|新|类似))\s*(?:一?[张幅个張個]|一份)?\s*(?:类似的?|相似的?|新的?|同风格的?|不同的?|全新的?)?\s*(?:插画|插圖|插畫|插图|图片|圖像|圖|图像|图|画作|海报|封面|作品)(?!解|表|示|谱|文|片的|的教程)/;
  const redraw = /(?:重画|重绘|重畫|重繪|再画一张|另画一幅|再畫一張|仿画一张|生成一张类似|画一个类似|二次创作一张|仿照.{0,12}画一|参考.{0,12}画一)/;
  const localized = /(?:draw|make|create|generate|paint) (?:a |an )?(?:new |similar |another |different )*(?:image|illustration|picture|version|variation)|(?:画像|イラスト).{0,8}(?:描いて|作って|生成して)/i;
  return command.test(q) || redraw.test(q) || localized.test(q);
}

/**
 * Resolve final style for a generation request:
 * 1) Explicit override (e.g. redraw with a chosen style chip)
 * 2) Explicit style keyword in the prompt text (e.g. "用蓝图风画...")
 * 3) Infographic button / draw mode / infographic-like prompt -> user's selected default style
 * 4) Casual non-infographic image request (e.g. "画一只柴犬") -> "auto"
 */
export function resolveEffectiveImageStyle(opts: {
  explicitStyle?: ImageStylePresetId;
  rawPrompt: string;
  defaultStyle: InfographicStyleId;
  isInfographic?: boolean;
  isDrawMode?: boolean;
}): ImageStylePresetId {
  if (opts.explicitStyle) {
    return normalizeImageStylePreset(opts.explicitStyle);
  }
  const detected = extractImageStyleFromText(opts.rawPrompt);
  if (detected) return detected;
  if (opts.isInfographic || opts.isDrawMode || isInfographicLikePrompt(opts.rawPrompt)) {
    return normalizeInfographicStyle(opts.defaultStyle);
  }
  return "auto";
}

/** Append the selected visual style directive to a prompt without duplicating if already present. */
export function applyImageStyleToPrompt(prompt: string, style: ImageStylePresetId): string {
  const base = prompt.trim();
  if (!base || style === "auto") return base;
  const spec = getImageStylePreset(style);
  if (!spec.directive) return base;
  if (base.includes(spec.directive)) return base;
  return `${base}\n\n${spec.directive}`;
}

export function serializeImageArtifactBlock(data: AiImageArtifactData): string {
  const json = JSON.stringify(data);
  const caption = data.revisedPrompt?.trim() ? `\n\n${data.revisedPrompt.trim()}` : "";
  return `\`\`\`sip-image\n${json}\n\`\`\`${caption}`;
}

export function parseImageArtifactBlock(rawCode: string): AiImageArtifactData | null {
  try {
    const parsed = JSON.parse(rawCode.trim()) as Partial<AiImageArtifactData>;
    if (!parsed || typeof parsed !== "object" || !parsed.fileUrl) return null;
    const style: ImageStylePresetId | undefined =
      typeof parsed.style === "string" && parsed.style.trim()
        ? normalizeImageStylePreset(parsed.style)
        : undefined;
    return {
      id: String(parsed.id || `img-${Date.now()}`),
      title: typeof parsed.title === "string" ? parsed.title : undefined,
      prompt: String(parsed.prompt || ""),
      rawPrompt: typeof parsed.rawPrompt === "string" ? parsed.rawPrompt : undefined,
      revisedPrompt: typeof parsed.revisedPrompt === "string" ? parsed.revisedPrompt : undefined,
      fileUrl: String(parsed.fileUrl),
      path: typeof parsed.path === "string" ? parsed.path : undefined,
      aspectRatio: normalizeImageAspectRatio(parsed.aspectRatio),
      style,
      provider: typeof parsed.provider === "string" ? parsed.provider : undefined,
      model: typeof parsed.model === "string" ? parsed.model : undefined,
      elapsedMs: typeof parsed.elapsedMs === "number" ? parsed.elapsedMs : undefined,
    };
  } catch {
    return null;
  }
}

// ── Shared Cross-Reader Preference Persistence ───────────────────────────────
const IMAGE_PREFS_STORAGE_KEY = "sip.chat.imagePrefs.v1";

interface StoredImagePrefs {
  aspectRatio: ImageAspectRatio;
  style: InfographicStyleId;
}

export const sharedImageRatio = signal<ImageAspectRatio>("3:4");
export const sharedImageStyle = signal<InfographicStyleId>(DEFAULT_INFOGRAPHIC_STYLE);

let userHasStoredRatioOverride = false;
let userHasStoredStyleOverride = false;

void Storage.getItem(IMAGE_PREFS_STORAGE_KEY)
  .then((raw) => {
    if (!raw) return;
    const parsed = JSON.parse(raw) as Partial<{ aspectRatio: string; style: string }>;
    if (parsed.aspectRatio) {
      sharedImageRatio.set(normalizeImageAspectRatio(parsed.aspectRatio));
      userHasStoredRatioOverride = true;
    }
    if (parsed.style && parsed.style.trim() && parsed.style.trim() !== "auto") {
      sharedImageStyle.set(normalizeInfographicStyle(parsed.style));
      userHasStoredStyleOverride = true;
    }
  })
  .catch(() => {});

function persistImagePrefs() {
  const payload: StoredImagePrefs = {
    aspectRatio: sharedImageRatio(),
    style: sharedImageStyle(),
  };
  void Storage.setItem(IMAGE_PREFS_STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
}

export function setSharedImageRatio(ratio: ImageAspectRatio) {
  userHasStoredRatioOverride = true;
  sharedImageRatio.set(normalizeImageAspectRatio(ratio));
  persistImagePrefs();
}

export function setSharedImageStyle(style: InfographicStyleId) {
  userHasStoredStyleOverride = true;
  sharedImageStyle.set(normalizeInfographicStyle(style));
  persistImagePrefs();
}

/** Hydrate initial ratio/style from Settings › ImageGen defaults if user hasn't overridden them in chat. */
export function hydrateImagePrefsFromSettings(subcast?: Record<string, unknown> | null) {
  const rawSize = typeof subcast?.imageSize === "string" ? subcast.imageSize.trim() : "";
  if (rawSize && !userHasStoredRatioOverride) {
    sharedImageRatio.set(normalizeImageAspectRatio(rawSize));
  }
  const rawStyle = typeof subcast?.imageStyle === "string" ? subcast.imageStyle.trim() : "";
  if (rawStyle && rawStyle !== "auto" && !userHasStoredStyleOverride) {
    sharedImageStyle.set(normalizeInfographicStyle(rawStyle));
  }
}
