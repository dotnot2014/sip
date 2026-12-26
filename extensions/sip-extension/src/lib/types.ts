/**
 * [INPUT]: 页面、后台和 Sip 桌面桥接的消息约定。
 * [OUTPUT]: 约定字幕时间标记与播放器样式。声明伴读字体、字号、行高和段距。声明本机语音偏好、默认隐藏的悬浮球、默认关闭的划词操作条、独立划词引擎和桥接响应。网页划线带回外部编号，区分可改译的原文。
 * [POS]: 为扩展入口和业务模块提供共享类型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const TRANSLATE_ENGINES = ["auto", "ai", "google", "microsoft", "bilibili"] as const;
export type TranslateEngine = (typeof TRANSLATE_ENGINES)[number];

export function normalizeSelectionTranslateEngine(value: unknown): TranslateEngine | null {
  return TRANSLATE_ENGINES.find((engine) => engine === value) ?? null;
}

export function normalizeSelectionEngines(value: unknown): TranslateEngine[] | null {
  if (!Array.isArray(value)) return null;
  const seen = new Set<TranslateEngine>();
  for (const item of value) {
    const engine = normalizeSelectionTranslateEngine(item);
    if (engine) seen.add(engine);
  }
  return seen.size > 0 ? Array.from(seen) : null;
}
export const SELECTION_ACTION_MODES = ["off", "toolbar", "instant"] as const;
export type SelectionActionMode = (typeof SELECTION_ACTION_MODES)[number];

export function normalizeSelectionActionMode(value: unknown): SelectionActionMode {
  return SELECTION_ACTION_MODES.find((mode) => mode === value) ?? "off";
}

export type SelectionToolbarAction = "highlight" | "translate" | "ask" | "search-sip" | "search-web" | "copy";

export const DEFAULT_SELECTION_TOOLBAR_ITEMS: SelectionToolbarAction[] = ["highlight", "translate", "ask"];

export const SELECTION_TOOLBAR_CATALOG: ReadonlyArray<{
  id: SelectionToolbarAction;
  label: string;
  desc: string;
}> = [
  { id: "highlight", label: "划线", desc: "一键高亮并可选写想法存入 Sip 笔记" },
  { id: "translate", label: "翻译", desc: "弹出语境查词与多引擎翻译卡" },
  { id: "ask", label: "AI 问答", desc: "带入所选内容打开侧边栏伴读" },
  { id: "search-sip", label: "搜 Sip", desc: "用所选文字检索本地 Sip 知识库" },
  { id: "search-web", label: "搜谷歌", desc: "新标签页用 Google 搜索所选文字" },
  { id: "copy", label: "复制", desc: "一键复制所选文字" },
];

const SELECTION_TOOLBAR_IDS = new Set<SelectionToolbarAction>(SELECTION_TOOLBAR_CATALOG.map((item) => item.id));

export function normalizeSelectionToolbarItems(value: unknown): SelectionToolbarAction[] {
  if (!Array.isArray(value)) return [...DEFAULT_SELECTION_TOOLBAR_ITEMS];
  const seen = new Set<SelectionToolbarAction>();
  for (const raw of value) {
    if (typeof raw === "string" && SELECTION_TOOLBAR_IDS.has(raw as SelectionToolbarAction)) {
      seen.add(raw as SelectionToolbarAction);
    }
  }
  return seen.size > 0 ? Array.from(seen) : [...DEFAULT_SELECTION_TOOLBAR_ITEMS];
}

export const VOCAB_HIGHLIGHT_STYLES = ["underline", "tint", "wavy"] as const;
export type VocabHighlightStyle = (typeof VOCAB_HIGHLIGHT_STYLES)[number];

export function normalizeVocabHighlightStyle(value: unknown): VocabHighlightStyle {
  return VOCAB_HIGHLIGHT_STYLES.find((s) => s === value) ?? "underline";
}

export const POPOVER_FONT_SIZES = ["md", "lg", "xl"] as const;
export type PopoverFontSize = (typeof POPOVER_FONT_SIZES)[number];

export function normalizePopoverFontSize(value: unknown): PopoverFontSize {
  return POPOVER_FONT_SIZES.find((size) => size === value) ?? "md";
}

export type ShortcutActionId =
  | "toggle-bilingual"
  | "ask-selection"
  | "open-companion"
  | "clip-page"
  | "selection-translate"
  | "open-spotlight";

export const AI_SCENARIO_IDS = ["default", "ask", "summarize", "translate", "analyze", "vision"] as const;
export type AiScenarioId = (typeof AI_SCENARIO_IDS)[number];

export interface AiScenarioRoute {
  providerId?: string;
  model?: string;
  effort?: string;
}
export type TranslatePersona = "standard" | "tech" | "academic" | "qiaomu";
export type BilingualStyle = "subtle" | "tint" | "underline" | "blur";
export type BilingualDisplayMode = "bilingual" | "translation-only";
export type HoverModifier = "alt" | "none" | "off";
export type EnglishLevel = "off" | "gaokao" | "cet4" | "cet6" | "kaoyan" | "toefl_ielts" | "gre";
export type DifficultMode = "inline" | "highlight";
export type VideoPlatform = "youtube" | "bilibili" | "netflix";

export interface GlossaryEntry {
  source: string;
  target: string;
}

export interface ScannedWordItem {
  surface: string;
  lemma: string;
  kind: "vocab" | "difficult";
  ipa: string;
  meaning: string;
  tagLabel: string;
  rank: number;
}

export interface ExtSettings {
  voiceAsr?: string;
  voiceTts?: string;
  voiceSpeaker?: string;
  voiceRate?: number;
  voiceInput?: "local" | "browser";
  enabled: boolean;
  bridgeUrl: string;
  token: string;
  translateEngine: TranslateEngine;
  selectionTranslateEngine: TranslateEngine | null;
  selectionEngines: TranslateEngine[] | null;
  selectionActionMode: SelectionActionMode;
  selectionToolbarItems?: SelectionToolbarAction[];
  vocabHighlightStyle?: VocabHighlightStyle;
  popoverFontSize?: PopoverFontSize;
  translatePersona: TranslatePersona;
  glossary: GlossaryEntry[];
  targetLang: "zh-CN" | "en";
  bilingualStyle: BilingualStyle;
  bilingualDisplayMode: BilingualDisplayMode;
  shiftHoverParagraph: boolean;
  showFloatingPill: boolean;
  floatingPillTop: number;
  hiddenPillDomains: string[];
  offlineFallbackEnabled: boolean;
  vocabHighlightEnabled: boolean;
  webHighlightsEnabled: boolean;
  imageTranslateHover: boolean;
  smartMergeCaptions: boolean;
  englishLevel: EnglishLevel;
  flashcardAutoSpeak?: boolean;
  difficultMode: DifficultMode;
  inputTranslateEnabled: boolean;
  hoverModifier: HoverModifier;
  youtubeDualSubEnabled: boolean;
  youtubeBlurZh: boolean;
  youtubeFontScale: number;
  youtubeStyle?: {
    mode: "dual" | "original" | "translation";
    font: "sans" | "serif" | "kai";
    reverse: boolean;
    source: number;
    target: number;
    color: "white" | "gold" | "mint";
    background: number;
    x: number;
    y: number;
  };
  autoBilingualDomains: string[];
  disabledDomains: string[];
  companionModelKey?: string;
  companionEffort?: string;
  companionPersonaId?: string;
  companionFont?: "sans" | "wenkai" | "serif";
  companionFontSize?: number;
  companionLineHeight?: number;
  companionParaSpacing?: number;
  companionGlobalPrompt?: string;
  companionGlobalPromptOn?: boolean;
  standaloneOnlineTranslateConsent?: boolean;
  cloudAsrUseContext?: boolean;
  aiScenarios?: Partial<Record<AiScenarioId, AiScenarioRoute>>;
  asrDefault?: string;
  tripleKeyEnabled?: boolean;
  tripleKeyMap?: Partial<Record<"bilingual" | "companion" | "clip" | "vocab", string>>;
  tripleKeyDisabledDomains?: string[];
  customShortcuts?: Partial<Record<ShortcutActionId, string>>;
}

export const DEFAULT_EXT_SETTINGS: ExtSettings = {
  enabled: true,
  bridgeUrl: "http://127.0.0.1:41937",
  token: "",
  translateEngine: "auto",
  selectionTranslateEngine: null,
  selectionEngines: null,
  selectionActionMode: "off",
  selectionToolbarItems: [...DEFAULT_SELECTION_TOOLBAR_ITEMS],
  vocabHighlightStyle: "underline",
  popoverFontSize: "md",
  translatePersona: "standard",
  glossary: [],
  targetLang: "zh-CN",
  bilingualStyle: "subtle",
  bilingualDisplayMode: "bilingual",
  shiftHoverParagraph: true,
  showFloatingPill: false,
  floatingPillTop: 42,
  hiddenPillDomains: [],
  offlineFallbackEnabled: false,
  vocabHighlightEnabled: true,
  webHighlightsEnabled: true,
  imageTranslateHover: true,
  smartMergeCaptions: true,
  englishLevel: "off",
  flashcardAutoSpeak: true,
  difficultMode: "inline",
  inputTranslateEnabled: true,
  hoverModifier: "alt",
  youtubeDualSubEnabled: true,
  youtubeBlurZh: false,
  youtubeFontScale: 1,
  autoBilingualDomains: [],
  disabledDomains: [],
  standaloneOnlineTranslateConsent: false,
  cloudAsrUseContext: true,
  aiScenarios: {},
  asrDefault: "local:auto",
  tripleKeyEnabled: false,
  tripleKeyMap: { bilingual: "t", companion: "b", clip: "s", vocab: "h" },
  tripleKeyDisabledDomains: [],
  customShortcuts: {},
};

export interface VocabStats {
  total: number;
  dueCount: number;
  masteredCount: number;
  todayReviewed: number;
}

export interface VocabIndexItem {
  id: string;
  word: string;
  forms: string[];
  ipa: string;
  meaning: string;
  tag: string;
  mastery: number;
  familiarity: number;
  mastered: boolean;
  due: boolean;
  contextsCount: number;
  sentence: string;
  sourceUrl?: string | null;
}

export interface VocabIndexResponse {
  ok: boolean;
  version: string;
  items: VocabIndexItem[];
  knownCount: number;
  stats: VocabStats;
}

export interface LookupDictHit {
  lemma: string;
  ipa: string;
  meaning: string;
  tagLabel: string;
  rank: number;
}

export interface WordContextItem {
  sentence: string;
  sentenceZh?: string | null;
  sourceKind?: string;
  episodeTitle?: string;
  showTitle?: string | null;
  sourceUrl?: string | null;
  start?: number;
  added?: number;
  thumbnail?: string | null;
}

export interface LookupVocabMatch {
  id: string;
  word: string;
  mastery: number;
  familiarity: number;
  due?: boolean;
  reps?: number;
  scheduledDays?: number;
  contextsCount: number;
  meaning: string;
  forms: string[];
  contexts?: WordContextItem[];
}

export interface LookupPhraseHit {
  text: string;
  lemma: string;
  ipa?: string;
  meaning: string;
  tagLabel?: string;
}

export interface SelectionAskPayload {
  text: string;
  url?: string;
  translation?: string;
  engineLabel?: string;
  question?: string;
}

export interface LookupResponse {
  ok: boolean;
  errorCode?: "translation_unavailable" | "dictionary_miss" | "consent_required";
  offline?: boolean;
  fallback?: boolean;
  mode?: "lookup" | "translate";
  engine?: string;
  engineLabel?: string;
  term?: string;
  lemma?: string;
  phonetic?: string;
  meaning?: string;
  translation?: string;
  original?: string;
  note?: string;
  example?: string;
  exampleTranslation?: string;
  dict?: LookupDictHit;
  vocab?: LookupVocabMatch;
  phrase?: LookupPhraseHit;
  error?: string;
}

export interface SentenceAnalysisChunk {
  text: string;
  role: string;
  clause?: string;
  isTrunk?: boolean;
  note?: string;
}

export interface SentenceAnalysisObstacle {
  span: string;
  kind: string;
  explanation: string;
  restore?: string;
}

export interface SentenceAnalysisData {
  sentence: string;
  translation: string;
  trunk: string;
  trunkZh: string;
  chunks: SentenceAnalysisChunk[];
  obstacles: SentenceAnalysisObstacle[];
  summary: string;
  engineLabel?: string;
}

export interface SentenceAnalysisResponse {
  ok: boolean;
  analysis?: SentenceAnalysisData;
  error?: string;
}

export interface BridgeStatus {
  connected: boolean;
  bridgeUrl: string;
  app?: string;
  version?: string;
  protocolVersion?: number;
  capabilities?: string[];
  runtimeMode?: "sip" | "oauth" | "api" | "local-llm" | "browser-only";
  runtimeLabel?: string;
  pendingSyncCount?: number;
  vocabStats?: VocabStats;
  error?: string;
}

export interface CaptionCue {
  marks?: {index:number; at:number}[];
  start: number;
  end: number;
  text: string;
  zh?: string;
}

export interface WordAtlasData {
  ok: boolean;
  found: boolean;
  id?: string;
  word?: string;
  zh?: string;
  uk?: string;
  us?: string;
  cefr?: string;
  topic?: string;
  topicZh?: string;
  imageDataUrl?: string;
  hasUk?: boolean;
  hasUs?: boolean;
  hasEx?: boolean;
  hasEx2?: boolean;
  senses?: Array<{ pos?: string; en?: string; zh?: string }>;
  examples?: Array<{ en?: string; zh?: string }>;
  collocations?: string[];
  family?: string[];
  tip?: string;
  error?: string;
}

export interface WordMemoryTipItem {
  kind: string;
  content: string;
}

export interface WordMemoryTipsResponse {
  ok: boolean;
  word?: string;
  cefr?: string;
  contextMeaning?: string;
  tips?: WordMemoryTipItem[];
  engineLabel?: string;
  cached?: boolean;
  error?: string;
}

export interface AmbientConnectionItem {
  highlightId: string;
  sourceKind: string;
  sourceId: string;
  sourceTitle: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  quoteOrig?: string;
  quoteZh?: string;
  note?: string;
  connectionReason?: string;
  relationType?: string;
  matchedTerms?: string[];
}

export interface BrainSearchHitItem {
  kind: string;
  id: string;
  title: string;
  subtitle?: string;
  snippet?: string;
  url?: string;
  sourceKind?: string;
  matchedTerms?: string[];
}

export interface AmbientResponse {
  ok: boolean;
  connections: AmbientConnectionItem[];
  hits: BrainSearchHitItem[];
  error?: string;
}

export interface PageSummaryResponse {
  ok: boolean;
  oneLiner?: string;
  takeaways?: string[];
  keyTerms?: Array<{ term: string; note: string }>;
  readingMinutes?: number;
  engineLabel?: string;
  cached?: boolean;
  error?: string;
}

export interface PageAskResponse {
  ok: boolean;
  answer?: string;
  engineLabel?: string;
  providerId?: string;
  model?: string;
  isCli?: boolean;
  ttftMs?: number;
  cached?: boolean;
  durationMs?: number;
  error?: string;
}

export interface AiCatalogAgent {
  id: string;
  name: string;
  version?: string;
  models: string[];
  effort?: string;
  efforts: string[];
}

export interface AiCatalogProvider {
  id: string;
  name: string;
  group: string;
  protocol: string;
  model: string;
  models: string[];
  effort?: string;
  modelEfforts?: Record<string, string[]>;
  needsKey: boolean;
  hasKey: boolean;
}

export interface AiCatalogPersona {
  id: string;
  name: string;
  avatar?: string;
  tag: string;
  prompt?: string;
  isCustom?: boolean;
}

export interface AiCatalogResponse {
  ok: boolean;
  defaultProvider: string;
  defaultModel: string;
  chatProvider: string;
  chatModel: string;
  totalSupportedClis: number;
  localAgents: AiCatalogAgent[];
  providers: AiCatalogProvider[];
  activePersonaId?: string;
  personas?: AiCatalogPersona[];
  error?: string;
}

export interface VocabSpeakResponse {
  ok: boolean;
  source?: "atlas" | "system-tts";
  accent?: "us" | "uk";
  mime?: string;
  dataUrl?: string;
  error?: string;
}

export interface CapturedHighlightPayload {
  id?: string;
  quoteOrig: string;
  quoteZh?: string;
  note?: string;
  color?: string;
  sourceUrl?: string;
  sourceTitle?: string;
}

export interface ReadabilityReport {
  uniqueWordCount: number;
  difficultCount: number;
  vocabHitCount: number;
  comprehensionPct: number;
}

export interface PdfDetectResult {
  isPdf: boolean;
  isArxiv: boolean;
  pdfUrl: string;
  suggestedTitle?: string;
}

export interface PageContext {
  url: string;
  title: string;
  text: string;
  isVideo?: boolean;
  videoPlatform?: VideoPlatform | null;
  transcript?: string;
}

export interface WebHighlightItem {
  id: string;
  externalId?: string;
  sourceKind?: string;
  sourceTitle?: string;
  sourceAuthor?: string;
  sourceUrl?: string;
  quoteOrig: string;
  quoteZh?: string;
  note?: string;
  color: string;
  tags?: string[];
  anchorJson?: string;
  createdAt?: number;
}

export interface VisionExplainResponse {
  ok: boolean;
  summary?: string;
  translatedText?: string;
  keyPoints?: string[];
  engineLabel?: string;
  error?: string;
}

export interface SpotlightSearchResponse {
  ok: boolean;
  hits: BrainSearchHitItem[];
  total?: number;
  error?: string;
}

export interface EpubExportResponse {
  ok: boolean;
  path?: string;
  fileName?: string;
  title?: string;
  bookId?: string | null;
  error?: string;
}

export interface MediaTranscribeResponse {
  ok: boolean;
  episodeId?: string;
  title?: string;
  transcribing?: boolean;
  error?: string;
}

export type QuickPromptScope = "all" | "article" | "media" | "book";

export interface QuickPromptItem {
  id: string;
  title: string;
  slash?: string;
  category?: string;
  scope: QuickPromptScope;
  body: string;
  builtin?: boolean;
}

export interface QuickPromptsResponse {
  ok: boolean;
  prompts: QuickPromptItem[];
  synced?: boolean;
  offline?: boolean;
  unsupported?: boolean;
  error?: string;
}
