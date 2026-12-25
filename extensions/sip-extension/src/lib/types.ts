/**
 * [INPUT]: 页面、后台和 Sip 桌面桥接的消息约定。
 * [OUTPUT]: 声明本机语音偏好、默认隐藏的悬浮球、独立划词引擎和桥接响应。网页划线带回外部编号，区分可改译的原文。
 * [POS]: 为扩展入口和业务模块提供共享类型。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
const TRANSLATE_ENGINES = ["auto", "ai", "google", "microsoft", "bilibili"] as const;
export type TranslateEngine = (typeof TRANSLATE_ENGINES)[number];

export function normalizeSelectionTranslateEngine(value: unknown): TranslateEngine | null {
  return TRANSLATE_ENGINES.find((engine) => engine === value) ?? null;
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
  difficultMode: DifficultMode;
  inputTranslateEnabled: boolean;
  hoverModifier: HoverModifier;
  youtubeDualSubEnabled: boolean;
  youtubeBlurZh: boolean;
  youtubeFontScale: number;
  autoBilingualDomains: string[];
  disabledDomains: string[];
}

export const DEFAULT_EXT_SETTINGS: ExtSettings = {
  enabled: true,
  bridgeUrl: "http://127.0.0.1:41937",
  token: "",
  translateEngine: "auto",
  selectionTranslateEngine: null,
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
  difficultMode: "inline",
  inputTranslateEnabled: true,
  hoverModifier: "alt",
  youtubeDualSubEnabled: true,
  youtubeBlurZh: false,
  youtubeFontScale: 1,
  autoBilingualDomains: [],
  disabledDomains: [],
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

export interface LookupResponse {
  ok: boolean;
  errorCode?: "translation_unavailable" | "dictionary_miss";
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
  vocabStats?: VocabStats;
  error?: string;
}

export interface CaptionCue {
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
  error?: string;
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
