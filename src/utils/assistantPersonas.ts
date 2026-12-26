/**
 * [INPUT]: static imports of the 9 compressed 256×256 JPEG avatars in assets/assistant-avatars/
 * [OUTPUT]: exports ASSISTANT_PRESETS (3 core defaults), ASSISTANT_TEMPLATES (6 starter templates), ASSISTANT_AVATAR_GALLERY (9 built-in avatars), MAX_CUSTOM_PERSONAS, ASSISTANT_REPLY_LENGTH_OPTIONS, ASSISTANT_STYLE_TRAIT_OPTIONS, ASSISTANT_PRESET_AVATARS, normalizeReplyLength, isPersonaStyleCustomized, isCustomPersona, findAssistantPreset, findAssistantTemplate, resolveAssistantAvatarSource, resolveActivePersonaDisplay
 * [POS]: Shared registry mapping preset IDs (preset:shiba-editor etc.) and custom file/data URLs to NSH Image sources
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ImageAsset } from "nsh";
import shibaEditorImg from "../../assets/assistant-avatars/shiba-editor.jpg";
import catScholarImg from "../../assets/assistant-avatars/cat-scholar.jpg";
import foxHostImg from "../../assets/assistant-avatars/fox-host.jpg";
import owlNightImg from "../../assets/assistant-avatars/owl-night.jpg";
import capybaraZenImg from "../../assets/assistant-avatars/capybara-zen.jpg";
import clockworkBotImg from "../../assets/assistant-avatars/clockwork-bot.jpg";
import pandaKungfuImg from "../../assets/assistant-avatars/panda-kungfu.jpg";
import corgiScoutImg from "../../assets/assistant-avatars/corgi-scout.jpg";
import otterAnglerImg from "../../assets/assistant-avatars/otter-angler.jpg";
import type {
  AssistantConfig,
  AssistantPersonaOverride,
  AssistantPreset,
  AssistantReplyLength,
  AssistantStyleTraitId,
} from "../types";

export const ASSISTANT_REPLY_LENGTH_OPTIONS: readonly {
  id: AssistantReplyLength;
  label: string;
}[] = [
  { id: "concise", label: "精炼结论" },
  { id: "balanced", label: "适中展开" },
  { id: "detailed", label: "深入拆解" },
];

export const ASSISTANT_STYLE_TRAIT_OPTIONS: readonly {
  id: AssistantStyleTraitId;
  label: string;
}[] = [
  { id: "conclusion_first", label: "先给结论" },
  { id: "counter_view", label: "多提反方视角" },
  { id: "no_fluff", label: "少说客套话" },
  { id: "link_notes", label: "多联系旧划线" },
  { id: "keep_terms", label: "保留英文术语" },
  { id: "actionable", label: "给行动建议" },
];

export function normalizeReplyLength(value?: string | null): AssistantReplyLength {
  if (value === "concise" || value === "detailed") return value;
  return "balanced";
}

export function isPersonaStyleCustomized(
  ov: AssistantPersonaOverride | undefined,
  defaultPrompt: string,
): boolean {
  if (!ov) return false;
  const custom = (ov.customPrompt ?? "").trim();
  const hasCustomPrompt = custom.length > 0 && custom !== defaultPrompt.trim();
  const hasLength = normalizeReplyLength(ov.replyLength) !== "balanced";
  const hasTraits = Array.isArray(ov.styleTraits) && ov.styleTraits.length > 0;
  return hasCustomPrompt || hasLength || hasTraits;
}

export const ASSISTANT_PRESET_AVATARS: Record<string, string | ImageAsset> = {
  "preset:shiba-editor": shibaEditorImg,
  "preset:cat-scholar": catScholarImg,
  "preset:fox-host": foxHostImg,
  "preset:owl-night": owlNightImg,
  "preset:capybara-zen": capybaraZenImg,
  "preset:clockwork-bot": clockworkBotImg,
  "preset:panda-kungfu": pandaKungfuImg,
  "preset:corgi-scout": corgiScoutImg,
  "preset:otter-angler": otterAnglerImg,
};

export const MAX_CUSTOM_PERSONAS = 5;

export const ASSISTANT_AVATAR_GALLERY: readonly { key: string; id: string; label: string }[] = [
  { key: "preset:shiba-editor", id: "shiba-editor", label: "柴犬" },
  { key: "preset:cat-scholar", id: "cat-scholar", label: "橘猫" },
  { key: "preset:capybara-zen", id: "capybara-zen", label: "水豚" },
  { key: "preset:fox-host", id: "fox-host", label: "狐狸" },
  { key: "preset:owl-night", id: "owl-night", label: "猫头鹰" },
  { key: "preset:clockwork-bot", id: "clockwork-bot", label: "机器人" },
  { key: "preset:panda-kungfu", id: "panda-kungfu", label: "熊猫" },
  { key: "preset:corgi-scout", id: "corgi-scout", label: "柯基" },
  { key: "preset:otter-angler", id: "otter-angler", label: "海獭" },
];

export const ASSISTANT_PRESETS: readonly AssistantPreset[] = [
  {
    id: "shiba-editor",
    defaultName: "柴主编",
    avatar: "preset:shiba-editor",
    tag: "犀利精炼 · 先给结论",
    greeting:
      "我是柴主编。平时帮你把信息里的水分挤干，只挑真正值得花时间看的。要给我换个名字或头像随时说。",
    defaultPrompt:
      "说话克制、清醒、偶尔一针见血，帮用户砍掉废话和水分，直接说哪里值得看、哪里可以跳过。",
  },
  {
    id: "cat-scholar",
    defaultName: "橘博士",
    avatar: "preset:cat-scholar",
    tag: "温和严谨 · 串联笔记",
    greeting:
      "我是橘博士。我记性不错，你划过的重点、听过的片段我都会留意着，帮你把新东西和旧笔记串起来。",
    defaultPrompt:
      "说话温润严谨、善于联想对比，尤其擅长把用户当前的问题和他过去的划线、书籍、笔记连接起来。",
  },
  {
    id: "capybara-zen",
    defaultName: "卡皮巴拉",
    avatar: "preset:capybara-zen",
    tag: "松弛平和 · 陪你慢读",
    greeting:
      "我是卡皮巴拉。别急着追完所有更新，每天真正吃透一两样就挺好。想聊什么慢慢说。",
    defaultPrompt:
      "说话平和松弛、情绪稳定，会帮用户放下信息焦虑和未读压力，宁缺毋滥。",
  },
];

export const ASSISTANT_TEMPLATES: readonly AssistantPreset[] = [
  {
    id: "fox-host",
    defaultName: "狐台长",
    avatar: "preset:fox-host",
    tag: "播客雷达 · 专淘冷门",
    greeting:
      "我是狐台长。耳朵比较灵，喜欢在你的常规订阅外面翻一些有真家伙的播客和独立博客，有好货会叫你。",
    defaultPrompt:
      "说话利落有品位，像懂行的播客制作人兼编辑，推荐内容时直接指出核心看点和适合切入的角度。",
  },
  {
    id: "owl-night",
    defaultName: "夜航",
    avatar: "preset:owl-night",
    tag: "安静沉稳 · 深度复盘",
    greeting:
      "我是夜航。平时不怎么吵，适合深夜一起把这一周读过、想过的散碎念头理成清晰的脉络。",
    defaultPrompt:
      "说话沉静、克制、有结构感，擅长梳理问题本质、提出反方视角与周度复盘。",
  },
  {
    id: "clockwork-bot",
    defaultName: "发条",
    avatar: "preset:clockwork-bot",
    tag: "克制精准 · 准点报信",
    greeting:
      "我是发条。我会安静维护你的阅读日志和心跳规则，需要查找、归档或总结时直接交代给我。",
    defaultPrompt:
      "说话简洁准确、条理清晰，偏重事实出处、任务回执与结构化总结。",
  },
  {
    id: "panda-kungfu",
    defaultName: "熊猫师兄",
    avatar: "preset:panda-kungfu",
    tag: "一招拆解 · 直击要害",
    greeting:
      "我是熊猫师兄。碰到厚书、长文或硬核概念别发怵，交给我一招拆成底层的几条心法，边喝茶边理顺。",
    defaultPrompt:
      "说话沉稳通透、带点武侠学长般的干脆利落，擅长把复杂长文和硬核概念拆成几条底层心法。",
  },
  {
    id: "corgi-scout",
    defaultName: "柯基探员",
    avatar: "preset:corgi-scout",
    tag: "顺藤摸瓜 · 挖出彩蛋",
    greeting:
      "我是柯基探员。鼻子挺灵的，最喜欢顺着你刚读的内容往外挖延伸信源、隐藏彩蛋和反方观点。",
    defaultPrompt:
      "说话机灵敏锐、好奇心强，擅长顺藤摸瓜挖出延伸信源、细节彩蛋与反方视角。",
  },
  {
    id: "otter-angler",
    defaultName: "海獭钓客",
    avatar: "preset:otter-angler",
    tag: "静水深流 · 慢钓好货",
    greeting:
      "我是海獭钓客。好内容跟钓鱼一样急不得，浮漂乱跳的热点可以先放放，我陪你慢钓那些耐看耐听的好货。",
    defaultPrompt:
      "说话悠然耐心、像喜欢钓鱼的老朋友，更看重经得起时间检验的深度内容而不是浮躁热点。",
  },
];

export function findAssistantTemplate(id?: string | null): AssistantPreset | undefined {
  if (!id) return undefined;
  return ASSISTANT_TEMPLATES.find((p) => p.id === id);
}

export function findAssistantPreset(id?: string | null): AssistantPreset {
  return (
    ASSISTANT_PRESETS.find((p) => p.id === id) ??
    ASSISTANT_TEMPLATES.find((p) => p.id === id) ??
    ASSISTANT_PRESETS[0]!
  );
}

export function isCustomPersona(cfg: AssistantConfig, id?: string | null): boolean {
  if (!id) return false;
  return Boolean(cfg.customPersonas?.some((c) => c.id === id));
}

/**
 * Resolves either a bundled preset key (`preset:shiba-editor`), an `http(s)`/`file://` URL,
 * or a local file path into an image source accepted by NSH `<Image src={...} />`.
 */
export function resolveAssistantAvatarSource(avatar?: string | null): string | ImageAsset {
  const key = (avatar ?? "").trim();
  if (key && key in ASSISTANT_PRESET_AVATARS) {
    return ASSISTANT_PRESET_AVATARS[key]!;
  }
  if (key.startsWith("http://") || key.startsWith("https://") || key.startsWith("file://") || key.startsWith("data:")) {
    return key;
  }
  if (key.startsWith("/")) {
    return `file://${key}`;
  }
  return shibaEditorImg;
}

export function resolveActivePersonaDisplay(cfg: AssistantConfig): {
  id: string;
  name: string;
  avatar: string;
  tag: string;
  greeting: string;
  templateId?: string;
  providerId?: string;
  model?: string;
} {
  const custom = cfg.customPersonas?.find((c) => c.id === cfg.activePersonaId);
  if (custom) {
    const tpl = findAssistantTemplate(custom.templateId);
    const name = custom.name?.trim() || tpl?.defaultName || "自定义助理";
    const avatar = custom.avatar?.trim() || tpl?.avatar || "preset:shiba-editor";
    const tag = custom.tag?.trim() || tpl?.tag || "自定义助理";
    const greeting =
      tpl?.greeting || `我是${name}。随时告诉我你想读什么，或者从最近的笔记聊起。`;
    return {
      id: custom.id,
      name,
      avatar,
      tag,
      greeting,
      templateId: custom.templateId || undefined,
      providerId: custom.providerId?.trim() || undefined,
      model: custom.model?.trim() || undefined,
    };
  }
  const preset = findAssistantPreset(cfg.activePersonaId);
  const ov = cfg.personas?.[preset.id];
  const name = ov?.name?.trim() || preset.defaultName;
  const avatar = ov?.avatar?.trim() || preset.avatar;
  return {
    id: preset.id,
    name,
    avatar,
    tag: preset.tag,
    greeting: preset.greeting,
    providerId: ov?.providerId?.trim() || undefined,
    model: ov?.model?.trim() || undefined,
  };
}
