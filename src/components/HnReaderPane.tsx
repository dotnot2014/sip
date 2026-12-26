/**
 * [INPUT]: 评论原文字色以卡片底色为准。depends on nsh primitives (openUrl, signal, computed, effect, View, Text, Each, If), TextView/TextViewProps from "nsh/base", sipApi from ../api/client, appStore (notify, openPosterForQuote, patchArticleContentHtml, saveHighlight, sipSettings), articleImages (prepareDocumentImages, openDocumentImageLightbox), socialMeta (looksLikeBinaryGarbage), hnSummaryStream (parsePartialHnSummaryStream), BilingualArticleBody, SipButton, SipArt, Icons, and formatRelativeTime
 * [OUTPUT]: exports HnReaderPane dual-core Hacker News reader (`原文正文` with community radar banner + `讨论速读` V2 magazine flow with streaming preview, stance bar, fact-check alert, inline `@author` proof expansion, resources & dynamic follow-up chips + `评论区 (N)` with OP/replyTo badges)
 * [POS]: Specialized reading stage mounted inside ArticleReader when active article's socialMeta.platform === "hn"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, openUrl, signal, Text, View } from "nsh";
import { TextView, type TextViewProps } from "nsh/base";
import { sipApi } from "../api/client";
import {
  notify,
  openPosterForQuote,
  patchArticleContentHtml,
  saveHighlight,
  sipSettings,
} from "../store/appStore";
import type {
  BilingualDisplayMode,
  HighlightItem,
  HnComment,
  HnDiscussionBundle,
  RssArticle,
  SocialPostMeta,
  YoutubeVideoSummary,
} from "../types";
import { formatRelativeTime } from "../utils/format";
import { openDocumentImageLightbox, prepareDocumentImages } from "../utils/articleImages";
import { auxiliaryModelHealth } from "../utils/auxiliaryModelHealth";
import { resolveEnglishFontFamily, resolveEnglishFontSize } from "../utils/fonts";
import {
  parsePartialHnSummaryStream,
  type PartialHnSummaryPreview,
} from "../utils/hnSummaryStream";
import { looksLikeBinaryGarbage } from "../utils/socialMeta";
import { activeThemePalette, SIP_ACCENT } from "../utils/tokens";
import { BilingualArticleBody } from "./BilingualArticleBody";
import {
  AlertCircle,
  BookOpen,
  Check,
  ExternalLink,
  Feather,
  FileText,
  Highlighter,
  Ico,
  ImageIcon,
  Languages,
  Link2,
  MessageCircle,
  MessageSquare,
  Play,
  RefreshCw,
  Subtitles,
} from "./Icons";
import { SipArticleSkeleton, SipSpinner, SipWorkingDot } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export type HnReaderTab = "original" | "summary" | "comments";

export interface HnReaderPaneProps {
  article: () => RssArticle;
  meta: () => SocialPostMeta;
  displayTitle: () => string;
  rawOriginalHtml: () => string;
  isForeignBody: () => boolean;
  bilingualMode: () => BilingualDisplayMode;
  bilingualMap: () => Record<string, string>;
  bilingualBusy: () => boolean;
  activeFontFamily: () => string;
  articleHighlights: () => HighlightItem[];
  highlightedDoc: () => ReturnType<typeof TextView.parseHtml> | null;
  editorialTextStyles: () => TextViewProps["styles"];
  articleContextMenu: () => TextViewProps["contextMenu"];
  onSelectionChange: TextViewProps["onSelectionChange"];
  onContextMenuSelect: TextViewProps["onContextMenuSelect"];
  onImagePress?: TextViewProps["onImagePress"];
  onOpenInMedia?: (url: string) => void | Promise<void>;
  mediaBridgeBusy?: () => boolean;
  onAskFollowUp?: (question: string) => void;
}

function isYoutubeLink(url?: string): boolean {
  if (!url) return false;
  return /^https?:\/\/(?:(?:www|m|music)\.)?(?:youtube\.com\/(?:watch|shorts|live|embed)|youtu\.be\/)/i.test(
    url.trim()
  );
}

function extractHnId(art: RssArticle, meta: SocialPostMeta): string {
  if (meta.hn?.hnId) return meta.hn.hnId;
  const idx = art.id.lastIndexOf(":hn:");
  if (idx >= 0) return art.id.slice(idx + 4);
  const m = (meta.hn?.commentsUrl || art.link || "").match(/id=(\d+)/);
  return m?.[1] || "";
}

export function HnReaderPane(props: HnReaderPaneProps) {
  const activeTab = signal<HnReaderTab>("original");
  const fulltextBusy = signal(false);
  const fulltextError = signal<string | null>(null);
  const discussionBusy = signal(false);
  const discussionError = signal<string | null>(null);
  const discussion = signal<HnDiscussionBundle | null>(null);
  const summaryGenerating = signal(false);
  const streamPreview = signal<PartialHnSummaryPreview | null>(null);
  const expandedProof = signal<{ key: string; author: string } | null>(null);
  const ytSummary = signal<YoutubeVideoSummary | null>(null);
  const ytSummaryBusy = signal(false);
  const ytSummaryError = signal<string | null>(null);
  const commentsTranslating = signal(false);
  const commentFilter = signal<"all" | "best">("all");
  const commentLang = signal<BilingualDisplayMode>(
    (sipSettings().bilingualDefaultMode as BilingualDisplayMode) || "bilingual"
  );
  const focusedAuthor = signal<string | null>(null);

  let fulltextReqId = 0;
  let discussionReqId = 0;
  let ytSummaryReqId = 0;
  let lastArtId = "";
  let autoTranslatedKey = "";

  async function loadCachedYtSummary(art: RssArticle) {
    if (!isYoutubeLink(art.link)) return;
    const req = ++ytSummaryReqId;
    try {
      const res = await sipApi.summarizeYoutubeUrl(art.link, {
        articleId: art.id,
        cacheOnly: true,
      });
      if (req !== ytSummaryReqId) return;
      if (res?.summary) {
        ytSummary.set(res.summary);
      }
    } catch {
      // silent cache miss
    }
  }

  async function handleGenerateYtSummary(force = false) {
    const art = props.article();
    if (!isYoutubeLink(art.link) || ytSummaryBusy()) return;
    const req = ++ytSummaryReqId;
    ytSummaryBusy.set(true);
    ytSummaryError.set(null);
    try {
      const res = await sipApi.summarizeYoutubeUrl(art.link, {
        articleId: art.id,
        force,
      });
      if (req !== ytSummaryReqId) return;
      if (res?.summary) {
        auxiliaryModelHealth.reportSuccess("hnSummary");
        ytSummary.set(res.summary);
        notify("已生成 YouTube 视频字幕总结");
      } else {
        ytSummaryError.set("未能生成视频字幕总结，请稍后重试。");
      }
    } catch (e) {
      if (req !== ytSummaryReqId) return;
      auxiliaryModelHealth.reportFailure("hnSummary", e);
      ytSummaryError.set(String(e));
      notify(`总结视频字幕失败：${String(e)}`, "error");
    } finally {
      if (req === ytSummaryReqId) ytSummaryBusy.set(false);
    }
  }

  async function fetchFulltextForArticle(art: RssArticle) {
    if (!art.link || !art.link.startsWith("http")) return;
    const req = ++fulltextReqId;
    fulltextBusy.set(true);
    fulltextError.set(null);
    try {
      const res = await sipApi.fetchArticleFulltext(art.link, art.id);
      if (req !== fulltextReqId) return;
      const html = (res?.contentHtml || "").trim();
      if (html.length > 0) {
        patchArticleContentHtml(art.id, html);
      } else {
        fulltextError.set("未能提取该链接正文，可直接在浏览器打开原文或查看 HN 讨论速读。");
      }
    } catch (e) {
      if (req !== fulltextReqId) return;
      fulltextError.set(`抓取原文失败：${String(e)}`);
    } finally {
      if (req === fulltextReqId) fulltextBusy.set(false);
    }
  }

  async function loadDiscussion(hnId: string, forceRefresh = false) {
    if (!hnId) return;
    const req = ++discussionReqId;
    discussionBusy.set(true);
    discussionError.set(null);
    try {
      const bundle = await sipApi.fetchHnDiscussion(hnId, forceRefresh);
      if (req !== discussionReqId) return;
      discussion.set(bundle);
    } catch (e) {
      if (req !== discussionReqId) return;
      discussionError.set(String(e));
    } finally {
      if (req === discussionReqId) discussionBusy.set(false);
    }
  }

  effect(() => {
    const art = props.article();
    const meta = props.meta();
    if (!art || art.id === lastArtId) return;
    lastArtId = art.id;
    autoTranslatedKey = "";
    activeTab.set("original");
    fulltextError.set(null);
    discussion.set(null);
    discussionError.set(null);
    ytSummary.set(null);
    ytSummaryError.set(null);
    ytSummaryBusy.set(false);
    commentFilter.set("all");
    focusedAuthor.set(null);
    expandedProof.set(null);
    streamPreview.set(null);
    commentLang.set((sipSettings().bilingualDefaultMode as BilingualDisplayMode) || "bilingual");

    const hnId = extractHnId(art, meta);
    const isSelf = Boolean(meta.hn?.isSelfPost);
    if (isYoutubeLink(art.link)) {
      void loadCachedYtSummary(art);
    }
    const curHtml = art.contentHtml?.trim() || "";
    const hasUsableBody =
      !looksLikeBinaryGarbage(curHtml) && (curHtml.length >= 180 || /<img\b/i.test(curHtml));
    if (!isSelf && !hasUsableBody) {
      void fetchFulltextForArticle(art);
    } else {
      fulltextBusy.set(false);
    }
    if (hnId) {
      void loadDiscussion(hnId, false);
    }
  });

  const isYoutube = computed(() => isYoutubeLink(props.article().link));

  const hnId = computed(() => extractHnId(props.article(), props.meta()));
  const commentsUrl = computed(
    () =>
      props.meta().hn?.commentsUrl ||
      (hnId() ? `https://news.ycombinator.com/item?id=${hnId()}` : props.article().link)
  );
  const domain = computed(
    () => props.meta().hn?.domain || props.meta().linkCard?.domain || ""
  );
  const summaryArticle = computed(() => discussion()?.article ?? null);
  const summaryReady = computed(() => {
    const a = summaryArticle();
    return Boolean(
      a &&
        (a.status === "generated" || a.status === "cached") &&
        (a.bodyMd?.trim() || a.verdict?.trim() || a.lead?.trim() || a.highlights?.length || a.topics?.length)
    );
  });
  const isV3Summary = computed(() => Boolean(summaryArticle()?.bodyMd?.trim()));
  const isV2Summary = computed(() => {
    const a = summaryArticle();
    return Boolean(a && ((a.schemaVersion ?? 0) >= 2 || (a.topics?.length ?? 0) > 0));
  });
  const hasOpComment = computed(() =>
    Boolean(discussion()?.comments.some((c) => c.isOp))
  );
  const heatUpMeta = computed(() => {
    const a = summaryArticle();
    if (!a) return null;
    const base = a.sourceCommentCount || 0;
    const liveTotal = Math.max(totalComments(), discussion()?.story.comments ?? 0);
    if (base > 0 && liveTotal >= base * 2 && liveTotal - base >= 20) {
      return { base, liveTotal };
    }
    return null;
  });
  const totalComments = computed(
    () => discussion()?.comments.length ?? props.meta().hn?.commentsCount ?? props.meta().replies ?? 0
  );
  const bestList = computed(() => discussion()?.bestComments ?? []);
  const bestIdSet = computed(() => new Set(bestList().map((b) => b.id)));
  const commentLimit = signal(50);
  const savingCommentId = signal<string | null>(null);
  const savedCommentIds = signal<Record<string, boolean>>({});
  effect(() => {
    void props.article().id;
    void commentFilter();
    commentLimit.set(50);
  });
  const visibleComments = computed<HnComment[]>(() => {
    const d = discussion();
    if (!d) return [];
    const list = commentFilter() === "best" && d.bestComments.length > 0 ? d.bestComments : d.comments;
    const focus = focusedAuthor();
    if (!focus) return list;
    const match = list.filter((c) => c.author.toLowerCase() === focus.toLowerCase());
    const rest = list.filter((c) => c.author.toLowerCase() !== focus.toLowerCase());
    return [...match, ...rest];
  });
  const pagedComments = computed<HnComment[]>(() => visibleComments().slice(0, commentLimit()));
  const remainingComments = computed(() => Math.max(0, visibleComments().length - commentLimit()));
  const hasUntranslatedComments = computed(() => {
    const d = discussion();
    if (!d || d.comments.length === 0) return false;
    return d.comments.some((c) => !d.translations[c.id]?.textZh?.trim());
  });

  async function handleGenerateSummary(force = false) {
    const id = hnId();
    if (!id || summaryGenerating()) return;
    const streamKey = `hn-sum-${id}-${Date.now()}`;
    summaryGenerating.set(true);
    streamPreview.set(null);
    expandedProof.set(null);

    let stopped = false;
    let accumulated = "";
    let offset = 0;
    const pollStream = async () => {
      while (!stopped) {
        await new Promise((r) => setTimeout(r, accumulated.length === 0 ? 25 : 45));
        if (stopped) break;
        try {
          const res = await sipApi.readAiStream(streamKey, offset);
          if (stopped) break;
          if (res?.reset) {
            accumulated = res.text ?? res.delta ?? "";
            offset = res.offset ?? accumulated.length;
          } else if (res?.delta) {
            accumulated += res.delta;
            offset = res.offset ?? accumulated.length;
          } else if (res?.text) {
            accumulated = res.text;
            offset = res.offset ?? accumulated.length;
          }
          if (accumulated.length > 0) {
            const parsed = parsePartialHnSummaryStream(accumulated);
            if (
              parsed.mood ||
              parsed.verdict ||
              parsed.factCheck ||
              parsed.bodyMd ||
              parsed.highlights.length > 0 ||
              parsed.topicHeadings.length > 0
            ) {
              streamPreview.set(parsed);
            }
          }
        } catch {
          // silent poll miss
        }
      }
    };
    void pollStream();

    try {
      const bundle = await sipApi.generateHnDiscussion(
        id,
        force,
        props.article().id,
        streamKey
      );
      auxiliaryModelHealth.reportSuccess("hnSummary");
      if (hnId() === id) {
        discussion.set(bundle);
      }
      notify("已生成中文讨论速读");
    } catch (e) {
      auxiliaryModelHealth.reportFailure("hnSummary", e);
      notify(String(e), "error");
    } finally {
      stopped = true;
      summaryGenerating.set(false);
      streamPreview.set(null);
    }
  }

  async function handleTranslateComments(force = false, silent = false) {
    const id = hnId();
    if (!id || commentsTranslating()) return;
    commentsTranslating.set(true);
    try {
      const bundle = await sipApi.translateHnComments(id, force);
      auxiliaryModelHealth.reportSuccess("hnSummary");
      if (hnId() === id) {
        discussion.set(bundle);
      }
      if (!silent) {
        notify("已完成评论中文翻译");
      }
    } catch (e) {
      auxiliaryModelHealth.reportFailure("hnSummary", e);
      if (!silent) {
        notify(`翻译失败：${String(e)}`, "error");
      }
    } finally {
      commentsTranslating.set(false);
    }
  }

  // Auto-translate HN comments whenever the user opens 评论区 in 双语 or 中文 mode!
  effect(() => {
    if (activeTab() !== "comments") return;
    if (commentLang() === "orig") return;
    const d = discussion();
    const id = hnId();
    if (!d || !id || d.comments.length === 0 || !hasUntranslatedComments() || commentsTranslating()) {
      return;
    }
    const attemptKey = `${id}:${d.comments.length}`;
    if (autoTranslatedKey === attemptKey) return;
    autoTranslatedKey = attemptKey;
    void handleTranslateComments(false, true);
  });

  function jumpToAuthorComment(author: string) {
    focusedAuthor.set(author);
    commentFilter.set("all");
    activeTab.set("comments");
  }

  function findCommentByAuthor(author: string): HnComment | null {
    const d = discussion();
    if (!d || !author) return null;
    const target = author.trim().replace(/^@/, "").toLowerCase();
    const matches = d.comments.filter((c) => c.author.toLowerCase() === target);
    if (matches.length === 0) return null;
    matches.sort((a, b) => (b.textPlain?.length ?? 0) - (a.textPlain?.length ?? 0));
    return matches[0];
  }

  function toggleProof(key: string, author: string) {
    const cur = expandedProof();
    if (cur && cur.key === key && cur.author.toLowerCase() === author.toLowerCase()) {
      expandedProof.set(null);
    } else {
      expandedProof.set({ key, author });
    }
  }

  function stanceToneColor(tone: string): string {
    switch (tone) {
      case "skeptical":
        return "#D97706";
      case "support":
        return "#10B981";
      case "insight":
        return "#3B82F6";
      default:
        return "#94A3B8";
    }
  }

  const zhEditorialStyles = computed<TextViewProps["styles"]>(() => {
    const base = props.editorialTextStyles() ?? {};
    const fs = sipSettings().fontSize;
    const lh = Math.round(fs * Math.max(1.7, sipSettings().lineHeight));
    const ff = props.activeFontFamily();
    return {
      ...base,
      root: {
        ...(base.root ?? {}),
        fontFamily: ff,
        fontSize: fs,
        lineHeight: lh,
        letterSpacing: 0.2,
      },
      paragraph: {
        ...(base.paragraph ?? {}),
        marginBottom: Math.round(fs * 0.9),
      },
      heading: {
        ...(base.heading ?? {}),
        fontFamily: ff,
        marginTop: Math.round(fs * 1.35),
        marginBottom: Math.round(fs * 0.5),
      },
      heading2: {
        ...(base.heading2 ?? {}),
        fontFamily: ff,
        fontSize: Math.round(fs * 1.15),
        lineHeight: Math.round(fs * 1.55),
      },
      heading3: {
        ...(base.heading3 ?? {}),
        fontFamily: ff,
        fontSize: Math.round(fs * 1.05),
        lineHeight: Math.round(fs * 1.45),
      },
    };
  });

  function renderEditorialMarkdown(md: string) {
    return (
      <TextView
        document={TextView.parse(md || "")}
        selectable
        links="open"
        contextMenu={props.articleContextMenu()}
        onSelectionChange={props.onSelectionChange}
        onContextMenuSelect={props.onContextMenuSelect}
        styles={zhEditorialStyles()}
        class="text-foreground"
      />
    );
  }

  function renderAuthorPills(proofKey: string, authors: string[]) {
    if (!authors || authors.length === 0) return null;
    return (
      <View class="flex-row items-center flex-wrap gap-1.5">
        <Each of={authors}>
          {(author) => {
            const isActive = () => {
              const cur = expandedProof();
              return Boolean(
                cur &&
                  cur.key === proofKey &&
                  cur.author.toLowerCase() === author().toLowerCase()
              );
            };
            const isOp = () => Boolean(findCommentByAuthor(author())?.isOp);
            return (
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => toggleProof(proofKey, author())}
                class={
                  isActive()
                    ? "rounded-full border border-[#D97706]/50 bg-[#FFF3EB] dark:bg-[#2F2117] px-2 py-0.5 flex-row items-center gap-1 active:opacity-75"
                    : "rounded-full border border-border bg-secondary hover:bg-accent px-2 py-0.5 flex-row items-center gap-1 active:opacity-75"
                }
              >
                <Text
                  class={
                    isActive()
                      ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                      : "text-[11px] text-muted-foreground"
                  }
                >
                  {`@${author()}`}
                </Text>
                <If when={isOp()}>
                  <Text class="text-[9.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                    作者
                  </Text>
                </If>
              </View>
            );
          }}
        </Each>
      </View>
    );
  }

  function renderExpandedProofCard(proofKey: string) {
    return (
      <If when={expandedProof()?.key === proofKey}>
        {(() => {
          const cur = expandedProof()!;
          const c = findCommentByAuthor(cur.author);
          if (!c) {
            return (
              <View class="rounded-xl bg-muted/60 p-3 flex-row items-center justify-between gap-2">
                <Text class="text-[12px] text-muted-foreground">
                  {`未在当前抽样评论中找到 @${cur.author} 的原评论`}
                </Text>
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => expandedProof.set(null)}
                  class="px-2 py-0.5 rounded hover:bg-accent"
                >
                  <Text class="text-[11px] text-muted-foreground">收起</Text>
                </View>
              </View>
            );
          }
          const zh = discussion()?.translations[c.id]?.textZh?.trim() || "";
          const snippetOrig =
            c.textPlain.length > 360 ? `${c.textPlain.slice(0, 360)}…` : c.textPlain;
          const snippetZh = zh.length > 280 ? `${zh.slice(0, 280)}…` : zh;
          return (
            <View class="rounded-xl border border-border/80 bg-[#FAF7F2] dark:bg-[#1C1A16] p-3.5 gap-2">
              <View class="flex-row items-center justify-between gap-2 flex-wrap">
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-[12px] font-semibold text-foreground">{`@${c.author}`}</Text>
                  <If when={Boolean(c.isOp)}>
                    <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
                      <Text class="text-[9.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                        作者
                      </Text>
                    </View>
                  </If>
                  <If when={Boolean(c.replyTo)}>
                    <Text class="text-[10.5px] text-muted-foreground">
                      {`回复 @${c.replyTo}`}
                    </Text>
                  </If>
                </View>
                <View class="flex-row items-center gap-2">
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={async () => {
                      await saveHighlight(
                        {
                          sourceKind: "article",
                          sourceId: props.article().id,
                          sourceTitle: props.displayTitle(),
                          sourceAuthor: `HN @${c.author}`,
                          sourceUrl: c.url || commentsUrl(),
                          quoteOrig: c.textPlain,
                          quoteZh: zh,
                          note: "",
                          color: "amber",
                          positionOrder: 0,
                        },
                        "已收藏该评论为金句"
                      );
                    }}
                    class="px-1.5 py-0.5 rounded hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] text-muted-foreground">收藏金句</Text>
                  </View>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => jumpToAuthorComment(c.author)}
                    class="px-1.5 py-0.5 rounded hover:bg-accent active:opacity-75"
                  >
                    <Text class={`text-[11px] font-medium ${SIP_ACCENT.text}`}>
                      在评论区定位 →
                    </Text>
                  </View>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => expandedProof.set(null)}
                    class="px-1.5 py-0.5 rounded hover:bg-accent active:opacity-75"
                  >
                    <Text class="text-[11px] text-muted-foreground">收起</Text>
                  </View>
                </View>
              </View>
              <If when={Boolean(snippetZh)}>
                <Text
                  class="text-foreground"
                  style={{
                    fontFamily: props.activeFontFamily(),
                    fontSize: Math.max(14, sipSettings().fontSize - 1),
                    lineHeight: Math.round(Math.max(14, sipSettings().fontSize - 1) * 1.65),
                  }}
                >
                  {snippetZh}
                </Text>
              </If>
              <Text
                class="text-muted-foreground"
                style={{
                  fontFamily: resolveEnglishFontFamily(
                    sipSettings().englishFontFamily,
                    sipSettings().fontFamily
                  ),
                  fontSize: Math.max(12.5, sipSettings().fontSize - 2.5),
                  lineHeight: Math.round(Math.max(12.5, sipSettings().fontSize - 2.5) * 1.55),
                }}
              >
                {snippetOrig}
              </Text>
            </View>
          );
        })()}
      </If>
    );
  }

  function hasValidBody() {
    const html = props.article().contentHtml?.trim() || "";
    if (!html || looksLikeBinaryGarbage(html)) return false;
    return html.length >= 40 || /<img\b/i.test(html);
  }

  return (
    <View testID="hn-reader-pane" class="gap-4">
      {/* Segmented 3-Tab Switcher + Compact Refresh Button (Default: 原文正文) */}
      <View class="flex-row items-center gap-2">
        <View class="flex-1 flex-row items-center gap-1.5 rounded-xl bg-muted p-1">
          <View
            testID="hn-tab-original"
            role="button"
            style={{ cursor: "pointer", flex: 1 }}
            onPress={() => activeTab.set("original")}
            class={
              activeTab() === "original"
                ? "flex-row items-center justify-center gap-1.5 rounded-lg bg-card border border-border px-3 py-1.5"
                : "flex-row items-center justify-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:opacity-75"
          }
        >
          <Ico
            icon={FileText}
            size={13}
            class={activeTab() === "original" ? SIP_ACCENT.icon : "text-muted-foreground"}
          />
          <Text
            class={
              activeTab() === "original"
                ? "text-[12.5px] font-semibold text-foreground"
                : "text-[12.5px] text-muted-foreground"
            }
          >
            原文正文
          </Text>
        </View>

        <View
          testID="hn-tab-summary"
          role="button"
          style={{ cursor: "pointer", flex: 1 }}
          onPress={() => activeTab.set("summary")}
          class={
            activeTab() === "summary"
              ? "flex-row items-center justify-center gap-1.5 rounded-lg bg-card border border-border px-3 py-1.5"
              : "flex-row items-center justify-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:opacity-75"
          }
        >
          <Ico
            icon={BookOpen}
            size={13}
            class={activeTab() === "summary" ? SIP_ACCENT.icon : "text-muted-foreground"}
          />
          <Text
            class={
              activeTab() === "summary"
                ? "text-[12.5px] font-semibold text-foreground"
                : "text-[12.5px] text-muted-foreground"
            }
          >
            讨论速读
          </Text>
          <If when={summaryReady() || props.meta().hn?.articleReady}>
            <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
              <Text class="text-[9.5px] font-medium text-[#C85A17] dark:text-[#FFA266]">
                已就绪
              </Text>
            </View>
          </If>
        </View>

        <View
          testID="hn-tab-comments"
          role="button"
          style={{ cursor: "pointer", flex: 1 }}
          onPress={() => activeTab.set("comments")}
          class={
            activeTab() === "comments"
              ? "flex-row items-center justify-center gap-1.5 rounded-lg bg-card border border-border px-3 py-1.5"
              : "flex-row items-center justify-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.05] active:opacity-75"
          }
          >
            <Ico
              icon={MessageSquare}
              size={13}
              class={activeTab() === "comments" ? SIP_ACCENT.icon : "text-muted-foreground"}
            />
            <Text
              class={
                activeTab() === "comments"
                  ? "text-[12.5px] font-semibold text-foreground"
                  : "text-[12.5px] text-muted-foreground"
              }
            >
              {`评论区 (${totalComments()})`}
            </Text>
          </View>
        </View>

        <View
          testID="hn-refresh-discussion-btn"
          role="button"
          tooltip={<SipTooltip label="刷新讨论与评论" placement="top" />}
          style={{
            cursor: discussionBusy() ? "default" : "pointer",
            width: 32,
            height: 32,
            flexShrink: 0,
          }}
          onPress={() => {
            if (!discussionBusy()) void loadDiscussion(hnId(), true);
          }}
          class="items-center justify-center rounded-xl border border-border bg-card hover:bg-accent active:opacity-75"
        >
          <If
            when={discussionBusy()}
            else={<Ico icon={RefreshCw} size={13} class="text-muted-foreground" />}
          >
            <SipSpinner size={13} color={SIP_ACCENT.mark} />
          </If>
        </View>
      </View>

      {/* TAB 1: 原文正文 (Default) */}
      <If when={activeTab() === "original"}>
        <View class="gap-4">
          <If when={isYoutube()}>
            <If
              when={Boolean(ytSummary())}
              else={
                <View
                  testID="hn-youtube-summary-cta"
                  class="rounded-2xl border border-border bg-card p-4 gap-3"
                >
                  <View class="flex-row items-start gap-2.5">
                    <View class="rounded-lg bg-[#FFF3EB] dark:bg-[#2F2117] p-1.5" style={{ flexShrink: 0 }}>
                      <Ico icon={Subtitles} size={14} class={SIP_ACCENT.icon} />
                    </View>
                    <View class="flex-1 min-w-0 gap-1">
                      <Text class="text-[13.5px] font-semibold text-foreground">
                        已识别 YouTube 视频链接
                      </Text>
                      <Text class="text-[12.5px] leading-[20px] text-muted-foreground">
                        可直接基于视频字幕生成结构化中文总结，下方保留完整字幕支持双语对照与 AI 问答。
                      </Text>
                    </View>
                  </View>
                  <If when={Boolean(ytSummaryError())}>
                    <Text class="text-[12px] leading-[18px] text-red-600 dark:text-red-400">
                      {ytSummaryError()!}
                    </Text>
                  </If>
                  <View class="flex-row items-center flex-wrap gap-2">
                    <SipButton
                      testID="hn-yt-summarize-btn"
                      size="sm"
                      variant="primary"
                      icon={Feather}
                      label="AI 总结视频字幕"
                      loadingLabel="总结字幕中…"
                      loading={() => ytSummaryBusy()}
                      onPress={() => void handleGenerateYtSummary(false)}
                    />
                    <If when={Boolean(props.onOpenInMedia)}>
                      <SipButton
                        testID="hn-yt-open-media-btn"
                        size="sm"
                        variant="secondary"
                        icon={Play}
                        label="在视频页观看"
                        loadingLabel="解析中…"
                        loading={() => Boolean(props.mediaBridgeBusy?.())}
                        onPress={() => void props.onOpenInMedia?.(props.article().link)}
                      />
                    </If>
                    <SipButton
                      size="sm"
                      variant="ghost"
                      icon={ExternalLink}
                      label="打开 YouTube"
                      onPress={() => void openUrl(props.article().link)}
                    />
                  </View>
                </View>
              }
            >
              {(() => {
                const s = ytSummary()!;
                return (
                  <View
                    testID="hn-youtube-summary-card"
                    class="rounded-2xl border border-[#E8E2D6] dark:border-[#2C2923] bg-[#FAF7F2] dark:bg-[#1A1815] p-5 gap-3.5"
                  >
                    <View class="flex-row items-center justify-between gap-2 flex-wrap">
                      <View class="flex-row items-center gap-2">
                        <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-2 py-0.5 flex-row items-center gap-1">
                          <Ico icon={Subtitles} size={11} class={SIP_ACCENT.icon} />
                          <Text class="text-[10.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                            {s.hasCaptions ? "YouTube 字幕总结" : "YouTube 简介速读"}
                          </Text>
                        </View>
                        <If when={Boolean(s.model)}>
                          <Text class="text-[11px] text-muted-foreground">{s.model}</Text>
                        </If>
                      </View>
                      <View class="flex-row items-center gap-1.5 flex-wrap">
                        <SipButton
                          size="xs"
                          variant="secondary"
                          icon={Feather}
                          label="重新总结"
                          loadingLabel="总结中…"
                          loading={() => ytSummaryBusy()}
                          onPress={() => void handleGenerateYtSummary(true)}
                        />
                        <If when={Boolean(props.onOpenInMedia)}>
                          <SipButton
                            size="xs"
                            variant="secondary"
                            icon={Play}
                            label="在视频页观看"
                            loadingLabel="解析中…"
                            loading={() => Boolean(props.mediaBridgeBusy?.())}
                            onPress={() => void props.onOpenInMedia?.(props.article().link)}
                          />
                        </If>
                        <SipButton
                          size="xs"
                          variant="ghost"
                          icon={ExternalLink}
                          label="打开 YouTube"
                          onPress={() => void openUrl(props.article().link)}
                        />
                      </View>
                    </View>

                    <If when={Boolean(ytSummaryError())}>
                      <Text class="text-[12px] leading-[18px] text-red-600 dark:text-red-400">
                        {ytSummaryError()!}
                      </Text>
                    </If>

                    <If when={Boolean(s.lead)}>
                      <View class="gap-1">
                        <Text class={`text-[11px] font-semibold tracking-wide ${SIP_ACCENT.text}`}>
                          核心主旨
                        </Text>
                        <Text
                          class="text-[14.5px] leading-[24px] text-foreground"
                          style={{ fontFamily: props.activeFontFamily() }}
                        >
                          {s.lead}
                        </Text>
                      </View>
                    </If>

                    <If when={(s.highlights?.length ?? 0) > 0}>
                      <View class="rounded-xl border border-border bg-card p-3.5 gap-2">
                        <Text class="text-[12px] font-semibold text-foreground">关键要点</Text>
                        <View class="gap-1.5">
                          <Each of={s.highlights}>
                            {(item) => (
                              <View class="flex-row items-start gap-2">
                                <Text class={`text-[12.5px] font-bold ${SIP_ACCENT.text}`}>•</Text>
                                <Text class="flex-1 text-[13px] leading-[21px] text-foreground">
                                  {item()}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </View>
                    </If>

                    <If when={(s.sections?.length ?? 0) > 0}>
                      <View class="gap-2">
                        <Text class="text-[12px] font-semibold text-foreground">内容拆解</Text>
                        <View class="gap-2.5">
                          <Each of={s.sections}>
                            {(sec) => (
                              <View class="rounded-xl border border-border bg-card p-3.5 gap-1">
                                <Text class="text-[13px] font-semibold text-foreground">
                                  {sec().heading}
                                </Text>
                                <Text class="text-[12.5px] leading-[21px] text-foreground/90">
                                  {sec().body}
                                </Text>
                              </View>
                            )}
                          </Each>
                        </View>
                      </View>
                    </If>

                    <If when={(s.takeaways?.length ?? 0) > 0}>
                      <View class="rounded-xl border border-border bg-card p-3.5 gap-1.5">
                        <Text class="text-[12px] font-semibold text-foreground">启发与结论</Text>
                        <Each of={s.takeaways}>
                          {(tk) => (
                            <View class="flex-row items-start gap-2">
                              <Text class="text-[12px] text-emerald-600 dark:text-emerald-400">✓</Text>
                              <Text class="flex-1 text-[12.5px] leading-[20px] text-foreground">
                                {tk()}
                              </Text>
                            </View>
                          )}
                        </Each>
                      </View>
                    </If>
                  </View>
                );
              })()}
            </If>
          </If>

          <If when={summaryReady()}>
            <View
              role="button"
              style={{ cursor: "pointer" }}
              onPress={() => activeTab.set("summary")}
              class="rounded-xl border border-border bg-[#FAF7F2] dark:bg-[#1B1915] px-3.5 py-2.5 flex-row items-center justify-between gap-3 hover:bg-[#F4EFE6] dark:hover:bg-[#23201B] active:opacity-80"
            >
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <If when={Boolean(summaryArticle()?.factCheck)}>
                  <View
                    class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5"
                    style={{ flexShrink: 0 }}
                  >
                    <Text class="text-[10px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                      社区纠偏
                    </Text>
                  </View>
                </If>
                <If when={!summaryArticle()?.factCheck && Boolean(summaryArticle()?.mood)}>
                  <View
                    class="rounded bg-secondary px-1.5 py-0.5"
                    style={{ flexShrink: 0 }}
                  >
                    <Text class="text-[10px] font-medium text-foreground">
                      {summaryArticle()!.mood!}
                    </Text>
                  </View>
                </If>
                <Text class="line-clamp-1 text-[12px] text-foreground flex-1 min-w-0">
                  {summaryArticle()?.factCheck ||
                    summaryArticle()?.verdict ||
                    summaryArticle()?.lead ||
                    "查看社区核心观点与分歧"}
                </Text>
              </View>
              <Text class={`text-[11.5px] font-medium ${SIP_ACCENT.text}`} style={{ flexShrink: 0 }}>
                查看速读 →
              </Text>
            </View>
          </If>

          <If
            when={fulltextBusy() && !hasValidBody()}
            else={
              <If
                when={hasValidBody()}
                else={
                  <View class="rounded-2xl border border-border bg-card p-5 gap-3">
                    <Text class="text-[14px] font-semibold text-foreground">
                      {fulltextError() ? "正文自动提取受限" : "等待抓取原文正文"}
                    </Text>
                    <Text class="text-[12.5px] leading-[20px] text-muted-foreground">
                      {fulltextError() ||
                        props.article().summary ||
                        "该目标站点可能启用了反爬验证或为 PDF/交互式页面，可直接打开浏览器阅读或先看 HN 社区讨论速读。"}
                    </Text>
                    <View class="flex-row items-center flex-wrap gap-2 pt-1">
                      <SipButton
                        size="sm"
                        variant="primary"
                        icon={ExternalLink}
                        label="在浏览器打开原文"
                        onPress={() => void openUrl(props.article().link)}
                      />
                      <SipButton
                        size="sm"
                        variant="secondary"
                        icon={RefreshCw}
                        label="重试抓取"
                        loadingLabel="抓取中…"
                        loading={() => fulltextBusy()}
                        onPress={() => void fetchFulltextForArticle(props.article())}
                      />
                      <If when={isYoutube() && Boolean(props.onOpenInMedia)}>
                        <SipButton
                          size="sm"
                          variant="secondary"
                          icon={Play}
                          label="在视频页观看并转写"
                          loadingLabel="解析中…"
                          loading={() => Boolean(props.mediaBridgeBusy?.())}
                          onPress={() => void props.onOpenInMedia?.(props.article().link)}
                        />
                      </If>
                      <SipButton
                        size="sm"
                        variant="accent"
                        icon={BookOpen}
                        label="先看讨论速读"
                        onPress={() => activeTab.set("summary")}
                      />
                    </View>
                  </View>
                }
              >
                <If
                  when={props.isForeignBody() && props.bilingualMode() !== "orig"}
                  else={
                    <TextView
                      document={props.highlightedDoc()}
                      selectable
                      links="open"
                      contextMenu={props.articleContextMenu()}
                      onSelectionChange={props.onSelectionChange}
                      onContextMenuSelect={props.onContextMenuSelect}
                      onImagePress={props.onImagePress}
                      styles={props.editorialTextStyles()}
                      class="text-foreground"
                    />
                  }
                >
                  <BilingualArticleBody
                    rawHtml={props.rawOriginalHtml}
                    baseUrl={() => props.article().link}
                    translations={props.bilingualMap}
                    mode={props.bilingualMode}
                    order={() => sipSettings().bilingualOrder ?? "orig-first"}
                    style={() => sipSettings().bilingualStyle ?? "subtle"}
                    busy={props.bilingualBusy}
                    fontFamily={props.activeFontFamily}
                    fontSize={() => sipSettings().fontSize}
                    lineHeight={() => sipSettings().lineHeight}
                    highlights={props.articleHighlights}
                    textStyles={props.editorialTextStyles}
                    contextMenu={props.articleContextMenu}
                    onSelectionChange={props.onSelectionChange}
                    onContextMenuSelect={props.onContextMenuSelect}
                  />
                </If>
              </If>
            }
          >
            <View class="gap-2">
              <View class="flex-row items-center gap-2">
                <SipSpinner size={13} color={SIP_ACCENT.mark} />
                <Text class="text-[12px] text-muted-foreground">
                  {isYoutube() ? "正在获取 YouTube 视频字幕…" : "正在抓取并解析原文正文…"}
                </Text>
              </View>
              <SipArticleSkeleton />
            </View>
          </If>
        </View>
      </If>

      {/* TAB 2: 讨论速读 (V2 Magazine Editorial Flow) */}
      <If when={activeTab() === "summary"}>
        <View class="gap-5">
          <If
            when={summaryGenerating()}
            else={
              <If
                when={discussionBusy() && !discussion()}
                else={
                  <If
                    when={summaryReady()}
                    else={
                      <View class="rounded-2xl border border-border bg-card p-6 gap-3.5">
                        <Text class="text-[15px] font-semibold text-foreground">
                          暂无云端讨论速读
                        </Text>
                        <Text class="text-[13px] leading-[21px] text-muted-foreground">
                          {discussionError()
                            ? `拉取讨论失败：${discussionError()}`
                            : isYoutube()
                              ? totalComments() > 0
                                ? `已获取 ${totalComments()} 条评论，并检测到 YouTube 视频，用 Sip AI 可结合视频字幕与 HN 讨论生成结构化中文速读。`
                                : "当前帖子暂无可用评论，但检测到 YouTube 视频，用 Sip AI 可直接基于视频字幕生成结构化中文速读。"
                              : totalComments() > 0
                                ? `已抽样 ${totalComments()} 条核心评论（保留回复链与作者回应），用 Sip AI 生成 5 秒定调 + 观点交锋精读。`
                                : "该帖子暂时还没有可用评论，可以打开评论区刷新或前往 HN 原讨论。"}
                        </Text>
                        <View class="flex-row items-center flex-wrap gap-2 pt-1">
                          <If when={totalComments() > 0 || isYoutube()}>
                            <SipButton
                              size="sm"
                              variant="primary"
                              icon={Feather}
                              label={
                                isYoutube()
                                  ? totalComments() > 0
                                    ? "用 Sip AI 总结视频与讨论"
                                    : "用 Sip AI 总结视频内容"
                                  : "用 Sip AI 生成中文讨论速读"
                              }
                              loadingLabel="AI 整理中…"
                              loading={() => summaryGenerating()}
                              onPress={() => void handleGenerateSummary(false)}
                            />
                          </If>
                          <SipButton
                            size="sm"
                            variant="secondary"
                            icon={MessageSquare}
                            label={`直接看评论区 (${totalComments()})`}
                            onPress={() => activeTab.set("comments")}
                          />
                        </View>
                      </View>
                    }
                  >
                    {(() => {
                      const a = summaryArticle()!;
                      const verdictText = a.verdict?.trim() || a.lead?.trim() || "";
                      const verdictFs = Math.max(16, sipSettings().fontSize + 0.5);
                      if (isV3Summary()) {
                        const authors = a.mentionedAuthors || [];
                        return (
                          <View class="gap-5">
                            {/* Single Calm Verdict Card */}
                            <View class="rounded-2xl border border-[#E8E2D6] dark:border-[#2C2923] bg-[#FAF7F2] dark:bg-[#1A1815] p-5 gap-3">
                              <View class="flex-row items-center gap-2 flex-wrap">
                                <If when={Boolean(a.mood)}>
                                  <View class="rounded-md bg-[#FFF3EB] dark:bg-[#2F2117] px-2 py-0.5">
                                    <Text class="text-[11px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                      {a.mood!}
                                    </Text>
                                  </View>
                                </If>
                                <Text class="text-[11.5px] text-muted-foreground">
                                  {`基于 ${a.sourceCommentCount || totalComments()} 条评论`}
                                </Text>
                                <If when={hasOpComment()}>
                                  <View class="rounded-md bg-card border border-border px-1.5 py-0.5">
                                    <Text class="text-[10.5px] font-medium text-foreground">
                                      含原帖作者回应
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <If when={Boolean(verdictText)}>
                                <TextView
                                  document={TextView.parse(verdictText)}
                                  selectable
                                  links="open"
                                  contextMenu={props.articleContextMenu()}
                                  onSelectionChange={props.onSelectionChange}
                                  onContextMenuSelect={props.onContextMenuSelect}
                                  styles={{
                                    ...zhEditorialStyles(),
                                    root: {
                                      fontFamily: props.activeFontFamily(),
                                      fontSize: verdictFs,
                                      lineHeight: Math.round(verdictFs * 1.65),
                                      letterSpacing: 0.2,
                                    },
                                  }}
                                  class="text-foreground"
                                />
                              </If>
                            </View>

                            {/* Optional Fact-Check Alert */}
                            <If when={Boolean(a.factCheck?.trim())}>
                              <View class="rounded-2xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] p-4 gap-1.5">
                                <View class="flex-row items-center gap-1.5">
                                  <Ico
                                    icon={AlertCircle}
                                    size={13}
                                    class="text-[#C85A17] dark:text-[#FFA266]"
                                  />
                                  <Text class="text-[11.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                    评论区纠偏
                                  </Text>
                                </View>
                                {renderEditorialMarkdown(a.factCheck!)}
                              </View>
                            </If>

                            {/* Unified Flowing Chinese Prose */}
                            <View class="px-1">
                              {renderEditorialMarkdown(a.bodyMd!)}
                            </View>

                            {/* Compact Inline Author Proof Row */}
                            <If when={authors.length > 0}>
                              <View class="border-t border-border/60 pt-4 gap-2.5 px-1">
                                <Text class="text-[11.5px] text-muted-foreground">
                                  文中提及评论（点击就地查看原话）
                                </Text>
                                {renderAuthorPills("v3-proof", authors)}
                                {renderExpandedProofCard("v3-proof")}
                              </View>
                            </If>

                            {/* Dynamic Follow-up Questions (only when model judged useful) */}
                            <If when={Boolean(props.onAskFollowUp) && (a.followUps?.length ?? 0) > 0}>
                              <View class="border-t border-border/60 pt-4 gap-2.5 px-1">
                                <Text class="text-[11.5px] text-muted-foreground">继续深挖</Text>
                                <View class="flex-row items-center flex-wrap gap-2">
                                  <Each of={a.followUps!}>
                                    {(q) => (
                                      <View
                                        role="button"
                                        style={{ cursor: "pointer" }}
                                        onPress={() => props.onAskFollowUp?.(q())}
                                        class="rounded-full border border-border bg-card hover:bg-accent active:opacity-75 px-3 py-1.5 flex-row items-center gap-1.5"
                                      >
                                        <Ico icon={MessageCircle} size={12} class={SIP_ACCENT.icon} />
                                        <Text class="text-[12px] text-foreground">{q()}</Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </View>
                            </If>

                            {/* Discussion Heat-Up Reminder */}
                            <If when={Boolean(heatUpMeta())}>
                              <View class="rounded-xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] px-3.5 py-2.5 flex-row items-center justify-between gap-3 flex-wrap">
                                <Text class="text-[12px] text-foreground">
                                  {`评论已从 ${heatUpMeta()!.base} 条增至 ${heatUpMeta()!.liveTotal} 条，讨论可能已转向`}
                                </Text>
                                <SipButton
                                  size="xs"
                                  variant="accent"
                                  icon={RefreshCw}
                                  label="更新速读"
                                  loadingLabel="更新中…"
                                  loading={() => summaryGenerating()}
                                  onPress={() => void handleGenerateSummary(true)}
                                />
                              </View>
                            </If>

                            {/* Footer */}
                            <View class="border-t border-border/60 pt-4 flex-row items-center justify-between flex-wrap gap-3 px-1">
                              <Text class="text-[11px] text-muted-foreground">
                                {`基于 ${a.sourceCommentCount || totalComments()} 条评论 · ${a.model || "AI"}`}
                              </Text>
                              <View class="flex-row items-center gap-2">
                                <If when={Boolean(verdictText)}>
                                  <SipButton
                                    size="xs"
                                    variant="ghost"
                                    icon={ImageIcon}
                                    label="生成金句海报"
                                    onPress={() =>
                                      openPosterForQuote({
                                        quoteOrig: verdictText,
                                        quoteZh: "",
                                        showTitle: `Hacker News · ${domain() || "讨论速读"}`,
                                        episodeTitle: props.displayTitle(),
                                        timeLabel: a.mood || "",
                                        shareUrl: commentsUrl(),
                                      })
                                    }
                                  />
                                </If>
                                <SipButton
                                  size="xs"
                                  variant="secondary"
                                  icon={Feather}
                                  label="重新总结"
                                  loadingLabel="总结中…"
                                  loading={() => summaryGenerating()}
                                  onPress={() => void handleGenerateSummary(true)}
                                />
                              </View>
                            </View>
                          </View>
                        );
                      }
                      return (
                        <View class="gap-6">
                          {/* Legacy V1 / V2 Top Verdict Card */}
                          <View class="rounded-2xl border border-[#E8E2D6] dark:border-[#2C2923] bg-[#FAF7F2] dark:bg-[#1A1815] p-5 gap-3.5">
                            <View class="flex-row items-center justify-between gap-2 flex-wrap">
                              <View class="flex-row items-center gap-2 flex-wrap">
                                <If when={Boolean(a.mood)}>
                                  <View class="rounded-md bg-[#FFF3EB] dark:bg-[#2F2117] px-2 py-0.5">
                                    <Text class="text-[11px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                      {a.mood!}
                                    </Text>
                                  </View>
                                </If>
                                <Text class="text-[11.5px] text-muted-foreground">
                                  {`基于 ${a.sourceCommentCount || totalComments()} 条抽样评论`}
                                </Text>
                                <If when={hasOpComment()}>
                                  <View class="rounded-md bg-card border border-border px-1.5 py-0.5">
                                    <Text class="text-[10.5px] font-medium text-foreground">
                                      含原帖作者回应
                                    </Text>
                                  </View>
                                </If>
                              </View>
                              <SipButton
                                size="xs"
                                variant="secondary"
                                icon={Feather}
                                label="用新版风格重写"
                                loadingLabel="重写中…"
                                loading={() => summaryGenerating()}
                                onPress={() => void handleGenerateSummary(true)}
                              />
                            </View>

                            <If when={Boolean(verdictText)}>
                              {renderEditorialMarkdown(verdictText)}
                            </If>

                            {/* Stance Distribution Bar */}
                            <If when={(a.stances?.length ?? 0) >= 2}>
                              <View class="gap-2 pt-1">
                                <View
                                  class="flex-row w-full overflow-hidden rounded-full gap-0.5"
                                  style={{ height: 6 }}
                                >
                                  <Each of={a.stances!}>
                                    {(st) => (
                                      <View
                                        style={{
                                          flex: Math.max(1, st().pct),
                                          backgroundColor: stanceToneColor(st().tone),
                                          height: 6,
                                        }}
                                      />
                                    )}
                                  </Each>
                                </View>
                                <View class="flex-row items-center flex-wrap gap-x-3.5 gap-y-1">
                                  <Each of={a.stances!}>
                                    {(st) => (
                                      <View class="flex-row items-center gap-1.5">
                                        <View
                                          class="rounded-full"
                                          style={{
                                            width: 7,
                                            height: 7,
                                            backgroundColor: stanceToneColor(st().tone),
                                          }}
                                        />
                                        <Text class="text-[11px] text-muted-foreground">
                                          {`${st().label} ${st().pct}%`}
                                        </Text>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              </View>
                            </If>
                          </View>

                          {/* Fact-Check / Debunk Alert (only when substantively triggered) */}
                          <If when={Boolean(a.factCheck?.trim())}>
                            <View class="rounded-2xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] p-4 gap-1.5">
                              <View class="flex-row items-center gap-1.5">
                                <Ico
                                  icon={AlertCircle}
                                  size={13}
                                  class="text-[#C85A17] dark:text-[#FFA266]"
                                />
                                <Text class="text-[11.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                  评论区纠偏
                                </Text>
                              </View>
                              {renderEditorialMarkdown(a.factCheck!)}
                            </View>
                          </If>

                          {/* Highlights (borderless editorial list) */}
                          <If when={(a.highlights?.length ?? 0) > 0}>
                            <View class="gap-2.5 px-1">
                              <Text class="text-[12px] font-semibold tracking-wide text-muted-foreground">
                                核心增量
                              </Text>
                              <View class="gap-2">
                                <Each of={a.highlights}>
                                  {(item) => (
                                    <View class="flex-row items-start gap-2.5">
                                      <Text
                                        class={`text-[14px] font-bold ${SIP_ACCENT.text}`}
                                        style={{ marginTop: 2 }}
                                      >
                                        •
                                      </Text>
                                      <View class="flex-1 min-w-0">
                                        {renderEditorialMarkdown(item())}
                                      </View>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </View>
                          </If>

                          {/* V2 Topics (hairline-separated magazine flow) */}
                          <If when={isV2Summary() && (a.topics?.length ?? 0) > 0}>
                            <View class="gap-6">
                              <Each of={a.topics!}>
                                {(topic, idx) => {
                                  const tKey = `topic-${idx()}`;
                                  return (
                                    <View class="border-t border-border/60 pt-5 gap-3 px-1">
                                      <View class="flex-row items-baseline justify-between flex-wrap gap-2">
                                        <Text
                                          class="font-semibold text-foreground flex-1 min-w-0"
                                          style={{
                                            fontFamily: props.activeFontFamily(),
                                            fontSize: Math.max(16, sipSettings().fontSize + 1),
                                            lineHeight: Math.round(
                                              Math.max(16, sipSettings().fontSize + 1) * 1.45
                                            ),
                                          }}
                                        >
                                          {topic().heading}
                                        </Text>
                                        {renderAuthorPills(tKey, topic().authors || [])}
                                      </View>

                                      <If when={Boolean(topic().summary)}>
                                        {renderEditorialMarkdown(topic().summary)}
                                      </If>

                                      {renderExpandedProofCard(tKey)}

                                      {/* Debate sides */}
                                      <If when={(topic().sides?.length ?? 0) > 0}>
                                        <View class="gap-2.5 pt-0.5">
                                          <Each of={topic().sides!}>
                                            {(side, sIdx) => {
                                              const sKey = `${tKey}-side-${sIdx()}`;
                                              return (
                                                <View class="rounded-xl bg-muted/60 p-3.5 gap-2">
                                                  <View class="flex-row items-center justify-between flex-wrap gap-2">
                                                    <View class="rounded bg-card border border-border px-2 py-0.5">
                                                      <Text class="text-[11px] font-semibold text-foreground">
                                                        {side().stance}
                                                      </Text>
                                                    </View>
                                                    {renderAuthorPills(sKey, side().authors || [])}
                                                  </View>
                                                  {renderEditorialMarkdown(side().summary)}
                                                  {renderExpandedProofCard(sKey)}
                                                </View>
                                              );
                                            }}
                                          </Each>
                                        </View>
                                      </If>

                                      {/* OP response note */}
                                      <If when={Boolean(topic().opNote?.trim())}>
                                        <View class="rounded-xl bg-[#FAF7F2] dark:bg-[#1E1A15] border border-[#EAE2D6] dark:border-[#302A21] p-3.5 gap-1.5">
                                          <View class="flex-row items-center gap-1.5">
                                            <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
                                              <Text class="text-[10px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                                原帖作者补充
                                              </Text>
                                            </View>
                                          </View>
                                          {renderEditorialMarkdown(topic().opNote!)}
                                        </View>
                                      </If>
                                    </View>
                                  );
                                }}
                              </Each>
                            </View>
                          </If>

                          {/* Legacy V1 sections fallback in magazine flow */}
                          <If when={!isV2Summary() && (a.sections?.length ?? 0) > 0}>
                            <View class="gap-5">
                              <Each of={a.sections}>
                                {(sec) => (
                                  <View class="border-t border-border/60 pt-4 gap-1.5 px-1">
                                    <Text
                                      class="font-semibold text-foreground"
                                      style={{
                                        fontFamily: props.activeFontFamily(),
                                        fontSize: Math.max(15.5, sipSettings().fontSize + 0.5),
                                      }}
                                    >
                                      {sec().heading}
                                    </Text>
                                    {renderEditorialMarkdown(sec().body)}
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>

                          {/* Legacy disagreements fallback */}
                          <If when={!isV2Summary() && (a.disagreements?.length ?? 0) > 0}>
                            <View class="rounded-2xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] p-4 gap-2">
                              <Text class="text-[12px] font-semibold text-foreground">
                                主要分歧与争议
                              </Text>
                              <Each of={a.disagreements}>
                                {(d) => (
                                  <View class="flex-row items-start gap-2">
                                    <Text class="text-[12px] text-[#C85A17] dark:text-[#FFA266]">◆</Text>
                                    <View class="flex-1 min-w-0">
                                      {renderEditorialMarkdown(d())}
                                    </View>
                                  </View>
                                )}
                              </Each>
                            </View>
                          </If>

                          {/* Sharp comment quotes with inline proof expansion */}
                          <If when={(a.commentQuotes?.length ?? 0) > 0}>
                            <View class="border-t border-border/60 pt-5 gap-3 px-1">
                              <Text class="text-[12px] font-semibold tracking-wide text-muted-foreground">
                                精选原话
                              </Text>
                              <View class="gap-2.5">
                                <Each of={a.commentQuotes}>
                                  {(q, qIdx) => {
                                    const qKey = `quote-${qIdx()}`;
                                    return (
                                      <View class="gap-2">
                                        <View class="rounded-xl bg-muted/50 p-3.5 gap-1.5">
                                          <View class="flex-row items-center justify-between flex-wrap gap-2">
                                            <Text class="text-[12.5px] font-semibold text-foreground">
                                              {q().point}
                                            </Text>
                                            {renderAuthorPills(qKey, [q().author])}
                                          </View>
                                          <TextView
                                            document={TextView.parse(`“${q().quote}”`)}
                                            selectable
                                            links="open"
                                            contextMenu={props.articleContextMenu()}
                                            onSelectionChange={props.onSelectionChange}
                                            onContextMenuSelect={props.onContextMenuSelect}
                                            styles={{
                                              root: {
                                                fontFamily: props.activeFontFamily(),
                                                fontSize: 13,
                                                lineHeight: 21,
                                              },
                                            }}
                                            class="text-muted-foreground"
                                          />
                                        </View>
                                        {renderExpandedProofCard(qKey)}
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>
                            </View>
                          </If>

                          {/* Mentioned Resources (only when non-empty) */}
                          <If when={(a.resources?.length ?? 0) > 0}>
                            <View class="border-t border-border/60 pt-5 gap-2.5 px-1">
                              <View class="flex-row items-center gap-1.5">
                                <Ico icon={Link2} size={12.5} class="text-muted-foreground" />
                                <Text class="text-[12px] font-semibold tracking-wide text-muted-foreground">
                                  评论区延伸资源
                                </Text>
                              </View>
                              <View class="gap-2">
                                <Each of={a.resources!}>
                                  {(res, rIdx) => {
                                    const rKey = `res-${rIdx()}`;
                                    return (
                                      <View class="gap-1.5">
                                        <View class="rounded-xl bg-muted/45 px-3.5 py-2.5 flex-row items-center justify-between gap-3 flex-wrap">
                                          <View class="flex-1 min-w-0 gap-0.5">
                                            <If
                                              when={Boolean(res().url)}
                                              else={
                                                <Text class="text-[13px] font-semibold text-foreground">
                                                  {res().name}
                                                </Text>
                                              }
                                            >
                                              <View
                                                role="button"
                                                style={{ cursor: "pointer" }}
                                                onPress={() => void openUrl(res().url!)}
                                                class="flex-row items-center gap-1 self-start hover:opacity-80 active:opacity-65"
                                              >
                                                <Text class={`text-[13px] font-semibold ${SIP_ACCENT.text}`}>
                                                  {res().name}
                                                </Text>
                                                <Ico icon={ExternalLink} size={11} class={SIP_ACCENT.icon} />
                                              </View>
                                            </If>
                                            <If when={Boolean(res().why)}>
                                              <Text class="text-[12px] leading-[18px] text-muted-foreground">
                                                {res().why}
                                              </Text>
                                            </If>
                                          </View>
                                          <If when={Boolean(res().author)}>
                                            {renderAuthorPills(rKey, [res().author!])}
                                          </If>
                                        </View>
                                        {renderExpandedProofCard(rKey)}
                                      </View>
                                    );
                                  }}
                                </Each>
                              </View>
                            </View>
                          </If>

                          {/* Dynamic Follow-up Questions */}
                          <If when={Boolean(props.onAskFollowUp) && (a.followUps?.length ?? 0) > 0}>
                            <View class="border-t border-border/60 pt-5 gap-2.5 px-1">
                              <Text class="text-[12px] font-semibold tracking-wide text-muted-foreground">
                                继续深挖
                              </Text>
                              <View class="flex-row items-center flex-wrap gap-2">
                                <Each of={a.followUps!}>
                                  {(q) => (
                                    <View
                                      role="button"
                                      style={{ cursor: "pointer" }}
                                      onPress={() => props.onAskFollowUp?.(q())}
                                      class="rounded-full border border-border bg-card hover:bg-accent active:opacity-75 px-3 py-1.5 flex-row items-center gap-1.5"
                                    >
                                      <Ico icon={MessageCircle} size={12} class={SIP_ACCENT.icon} />
                                      <Text class="text-[12px] text-foreground">{q()}</Text>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </View>
                          </If>

                          {/* Discussion Heat-Up Reminder */}
                          <If when={Boolean(heatUpMeta())}>
                            <View class="rounded-xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] px-3.5 py-2.5 flex-row items-center justify-between gap-3 flex-wrap">
                              <Text class="text-[12px] text-foreground">
                                {`评论已从 ${heatUpMeta()!.base} 条增至 ${heatUpMeta()!.liveTotal} 条，讨论可能已转向`}
                              </Text>
                              <SipButton
                                size="xs"
                                variant="accent"
                                icon={RefreshCw}
                                label="更新速读"
                                loadingLabel="更新中…"
                                loading={() => summaryGenerating()}
                                onPress={() => void handleGenerateSummary(true)}
                              />
                            </View>
                          </If>

                          {/* Footer Actions */}
                          <View class="border-t border-border/60 pt-4 flex-row items-center justify-between flex-wrap gap-3 px-1">
                            <Text class="text-[11px] text-muted-foreground">
                              {`基于 ${a.sourceCommentCount || totalComments()} 条抽样评论 · ${a.model || "AI"}`}
                            </Text>
                            <View class="flex-row items-center gap-2">
                              <If when={Boolean(verdictText)}>
                                <SipButton
                                  size="xs"
                                  variant="ghost"
                                  icon={ImageIcon}
                                  label="生成金句海报"
                                  onPress={() =>
                                    openPosterForQuote({
                                      quoteOrig: verdictText,
                                      quoteZh: "",
                                      showTitle: `Hacker News · ${domain() || "讨论速读"}`,
                                      episodeTitle: props.displayTitle(),
                                      timeLabel: a.mood || "",
                                      shareUrl: commentsUrl(),
                                    })
                                  }
                                />
                              </If>
                              <SipButton
                                size="xs"
                                variant="secondary"
                                icon={Feather}
                                label="重新总结"
                                loadingLabel="总结中…"
                                loading={() => summaryGenerating()}
                                onPress={() => void handleGenerateSummary(true)}
                              />
                            </View>
                          </View>
                        </View>
                      );
                    })()}
                  </If>
                }
              >
                <SipArticleSkeleton />
              </If>
            }
          >
            {/* Progressive Streaming State */}
            <View class="gap-4">
              <View class="flex-row items-center gap-2 px-1">
                <SipSpinner size={13} color={SIP_ACCENT.mark} />
                <Text class="text-[12.5px] text-muted-foreground">
                  {streamPreview()?.bodyMd
                    ? "正在流畅撰写中文精读…"
                    : "正在提炼核心定调与社区风向…"}
                </Text>
              </View>
              <If
                when={Boolean(
                  streamPreview()?.mood ||
                    streamPreview()?.verdict ||
                    streamPreview()?.bodyMd ||
                    streamPreview()?.highlights.length ||
                    streamPreview()?.topicHeadings.length
                )}
                else={<SipArticleSkeleton />}
              >
                <View class="gap-4">
                  <If when={Boolean(streamPreview()?.mood || streamPreview()?.verdict)}>
                    <View class="rounded-2xl border border-[#E8E2D6] dark:border-[#2C2923] bg-[#FAF7F2] dark:bg-[#1A1815] p-5 gap-2.5">
                      <If when={Boolean(streamPreview()?.mood)}>
                        <View class="self-start rounded-md bg-[#FFF3EB] dark:bg-[#2F2117] px-2 py-0.5">
                          <Text class="text-[11px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                            {streamPreview()!.mood!}
                          </Text>
                        </View>
                      </If>
                      <If when={Boolean(streamPreview()?.verdict)}>
                        <TextView
                          document={TextView.parse(streamPreview()!.verdict!)}
                          styles={{
                            ...zhEditorialStyles(),
                            root: {
                              fontFamily: props.activeFontFamily(),
                              fontSize: Math.max(16, sipSettings().fontSize + 0.5),
                              lineHeight: Math.round(Math.max(16, sipSettings().fontSize + 0.5) * 1.65),
                              letterSpacing: 0.2,
                            },
                          }}
                          class="text-foreground"
                        />
                      </If>
                    </View>
                  </If>
                  <If when={Boolean(streamPreview()?.factCheck)}>
                    <View class="rounded-2xl border border-[#EFE2D2] dark:border-[#34291E] bg-[#FDF8F2] dark:bg-[#1E1914] p-4 gap-1.5">
                      <Text class="text-[11.5px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                        评论区纠偏
                      </Text>
                      {renderEditorialMarkdown(streamPreview()!.factCheck!)}
                    </View>
                  </If>
                  <If when={Boolean(streamPreview()?.bodyMd)}>
                    <View class="px-1">
                      {renderEditorialMarkdown(streamPreview()!.bodyMd!)}
                    </View>
                  </If>
                </View>
              </If>
            </View>
          </If>
        </View>
      </If>

      {/* TAB 3: 评论区 (N) */}
      <If when={activeTab() === "comments"}>
        <View class="gap-4">
          <View class="flex-row items-center justify-between flex-wrap gap-2">
            <View class="flex-row items-center gap-1.5">
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => commentFilter.set("all")}
                class={
                  commentFilter() === "all"
                    ? "rounded-lg bg-card border border-border px-2.5 py-1"
                    : "rounded-lg border border-transparent px-2.5 py-1 hover:bg-accent"
                }
              >
                <Text class={commentFilter() === "all" ? "text-[11.5px] font-medium text-foreground" : "text-[11.5px] text-muted-foreground"}>
                  {`全部评论 (${discussion()?.comments.length ?? 0})`}
                </Text>
              </View>
              <If when={bestList().length > 0}>
                <View
                  role="button"
                  style={{ cursor: "pointer" }}
                  onPress={() => commentFilter.set("best")}
                  class={
                    commentFilter() === "best"
                      ? "rounded-lg bg-card border border-border px-2.5 py-1"
                      : "rounded-lg border border-transparent px-2.5 py-1 hover:bg-accent"
                  }
                >
                  <Text class={commentFilter() === "best" ? "text-[11.5px] font-medium text-foreground" : "text-[11.5px] text-muted-foreground"}>
                    {`最佳评论 (${bestList().length})`}
                  </Text>
                </View>
              </If>
            </View>

            <View class="flex-row items-center gap-1.5">
              <Each of={[{ id: "bilingual", label: "双语" }, { id: "zh", label: "中文" }, { id: "orig", label: "原文" }] as const}>
                {(m) => {
                  const active = () => commentLang() === m().id;
                  const workingHere = () => commentsTranslating() && active() && m().id !== "orig";
                  return (
                    <View
                      role="button"
                      style={{ cursor: "pointer" }}
                      onPress={() => commentLang.set(m().id)}
                      class={
                        active()
                          ? workingHere()
                            ? "flex-row items-center gap-1 rounded-md bg-card border border-sip-dot/28 px-2 py-0.5"
                            : "flex-row items-center gap-1 rounded-md bg-card border border-border px-2 py-0.5"
                          : "flex-row items-center gap-1 rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
                      }
                    >
                      <If when={workingHere()}>
                        <SipWorkingDot size={9} />
                      </If>
                      <Text class={active() ? "text-[11px] font-medium text-foreground" : "text-[11px] text-muted-foreground"}>
                        {m().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
              <If
                when={commentsTranslating()}
                else={
                  <SipButton
                    size="xs"
                    variant={hasUntranslatedComments() ? "accent" : "ghost"}
                    icon={hasUntranslatedComments() ? Languages : RefreshCw}
                    label={hasUntranslatedComments() ? "翻译评论" : "重译"}
                    onPress={() => void handleTranslateComments(!hasUntranslatedComments(), false)}
                  />
                }
              >
                <View class="flex-row items-center gap-1.5 px-2 py-0.5">
                  <SipSpinner size={11} color={SIP_ACCENT.mark} />
                  <Text class="text-[11px] text-muted-foreground">正在翻译评论…</Text>
                </View>
              </If>
            </View>
          </View>

          <If when={Boolean(focusedAuthor())}>
            <View class="flex-row items-center justify-between rounded-xl border border-border bg-muted px-3 py-1.5">
              <Text class="text-[11.5px] text-foreground">
                {`已优先置顶 @${focusedAuthor()} 的评论`}
              </Text>
              <View
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => focusedAuthor.set(null)}
                class="px-1.5 py-0.5 rounded hover:bg-card"
              >
                <Text class="text-[11px] text-muted-foreground">恢复排序</Text>
              </View>
            </View>
          </If>

          <If
            when={discussionBusy() && !discussion()}
            else={
              <If
                when={visibleComments().length > 0}
                else={
                  <View class="rounded-2xl border border-border bg-card p-5 gap-3">
                    <Text class="text-[13.5px] font-medium text-foreground">
                      暂无缓存评论
                    </Text>
                    <Text class="text-[12.5px] text-muted-foreground">
                      {discussionError() || "这条帖子暂时还没有收到评论，或者仍在等待 HN 同步。"}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <SipButton
                        size="sm"
                        variant="secondary"
                        icon={RefreshCw}
                        label="刷新评论"
                        loadingLabel="刷新中…"
                        loading={() => discussionBusy()}
                        onPress={() => void loadDiscussion(hnId(), true)}
                      />
                      <SipButton
                        size="sm"
                        variant="secondary"
                        icon={ExternalLink}
                        label="前往 HN 查看"
                        onPress={() => void openUrl(commentsUrl())}
                      />
                    </View>
                  </View>
                }
              >
                <View class="gap-3">
                  <Each of={pagedComments()}>
                    {(c) => {
                      const isBest = () => bestIdSet().has(c().id);
                      const isFocused = () =>
                        Boolean(focusedAuthor()) &&
                        c().author.toLowerCase() === focusedAuthor()!.toLowerCase();
                      const zh = () => discussion()?.translations[c().id]?.textZh?.trim() || "";
                      const showZh = () => Boolean(zh()) && commentLang() !== "orig";
                      const showOrig = () => commentLang() !== "zh" || !zh();
                      const publishedMs = () => {
                        const raw = c().publishedAt;
                        const p = raw ? Date.parse(raw) : NaN;
                        return Number.isFinite(p) ? p : 0;
                      };
                      const commentDoc = computed(() => TextView.parseHtml(c().textHtml || `<p>${c().textPlain}</p>`));
                      const origPrepared = computed(() => {
                        const colors = activeThemePalette();
                        return prepareDocumentImages(commentDoc(), {
                          baseUrl: c().url || commentsUrl(),
                          colors: { paper: colors.card, ink: colors.ink },
                        });
                      });
                      return (
                        <View
                          class={
                            isFocused()
                              ? "rounded-2xl border border-sip-dot/25 bg-accent/65 p-4 gap-2.5"
                              : "rounded-2xl border border-border bg-card p-4 gap-2.5"
                          }
                        >
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-2 flex-1 min-w-0 flex-wrap">
                              <Text class="text-[12.5px] font-semibold text-foreground">
                                {c().author}
                              </Text>
                              <If when={Boolean(c().isOp)}>
                                <View class="rounded bg-[#FFF3EB] dark:bg-[#2F2117] px-1.5 py-0.5">
                                  <Text class="text-[10px] font-semibold text-[#C85A17] dark:text-[#FFA266]">
                                    作者
                                  </Text>
                                </View>
                              </If>
                              <If when={Boolean(c().replyTo)}>
                                <Text class="text-[10.5px] text-muted-foreground">
                                  {`回复 @${c().replyTo}`}
                                </Text>
                              </If>
                              <If when={isBest()}>
                                <View class="rounded bg-sip-dot/12 px-1.5 py-0.5">
                                  <Text class={`text-[10px] font-medium ${SIP_ACCENT.text}`}>
                                    精选观点
                                  </Text>
                                </View>
                              </If>
                              <If when={publishedMs() > 0}>
                                <Text class="text-[11px] text-muted-foreground">
                                  {formatRelativeTime(publishedMs())}
                                </Text>
                              </If>
                            </View>
                            <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                              <View
                                role="button"
                                style={{ cursor: savingCommentId() === c().id ? "default" : "pointer" }}
                                onPress={async () => {
                                  if (savingCommentId() === c().id) return;
                                  savingCommentId.set(c().id);
                                  try {
                                    const saved = await saveHighlight(
                                      {
                                        sourceKind: "article",
                                        sourceId: props.article().id,
                                        sourceTitle: props.displayTitle(),
                                        sourceAuthor: `HN @${c().author}`,
                                        sourceUrl: c().url || commentsUrl(),
                                        quoteOrig: c().textPlain,
                                        quoteZh: zh(),
                                        note: "",
                                        color: "amber",
                                        positionOrder: 0,
                                      },
                                      "已收藏该评论为金句"
                                    );
                                    if (saved) {
                                      savedCommentIds.update((m) => ({ ...m, [c().id]: true }));
                                    }
                                  } finally {
                                    if (savingCommentId() === c().id) savingCommentId.set(null);
                                  }
                                }}
                                class="rounded-md px-2 py-0.5 flex-row items-center gap-1 hover:bg-accent active:opacity-75"
                              >
                                <If
                                  when={savingCommentId() === c().id}
                                  else={
                                    <Ico
                                      icon={savedCommentIds()[c().id] ? Check : Highlighter}
                                      size={11}
                                      class={savedCommentIds()[c().id] ? SIP_ACCENT.icon : "text-muted-foreground"}
                                    />
                                  }
                                >
                                  <SipSpinner size={10} color={SIP_ACCENT.mark} />
                                </If>
                                <Text
                                  class={
                                    savedCommentIds()[c().id]
                                      ? `text-[11px] font-medium ${SIP_ACCENT.text}`
                                      : "text-[11px] text-muted-foreground"
                                  }
                                >
                                  {savingCommentId() === c().id
                                    ? "收藏中…"
                                    : savedCommentIds()[c().id]
                                      ? "已收金句"
                                      : "收金句"}
                                </Text>
                              </View>
                              <View
                                role="button"
                                style={{ cursor: "pointer" }}
                                onPress={() =>
                                  openPosterForQuote({
                                    quoteOrig: c().textPlain,
                                    quoteZh: zh(),
                                    showTitle: `Hacker News · @${c().author}`,
                                    episodeTitle: props.displayTitle(),
                                    timeLabel: domain(),
                                    shareUrl: c().url || commentsUrl(),
                                  })
                                }
                                class="rounded-md px-2 py-0.5 flex-row items-center gap-1 hover:bg-accent active:opacity-75"
                              >
                                <Ico icon={ImageIcon} size={11} class="text-muted-foreground" />
                                <Text class="text-[11px] text-muted-foreground">做海报</Text>
                              </View>
                            </View>
                          </View>

                          <If when={showZh()}>
                            <TextView
                              document={TextView.parse(zh())}
                              selectable
                              links="open"
                              contextMenu={props.articleContextMenu()}
                              onSelectionChange={props.onSelectionChange}
                              onContextMenuSelect={props.onContextMenuSelect}
                              styles={{
                                root: {
                                  fontFamily: props.activeFontFamily(),
                                  fontSize: sipSettings().fontSize,
                                  lineHeight: Math.round(
                                    sipSettings().fontSize * Math.max(1.65, sipSettings().lineHeight)
                                  ),
                                  letterSpacing: 0.2,
                                },
                              }}
                              class="text-foreground"
                            />
                          </If>

                          <If when={showOrig()}>
                            <View class={showZh() ? "pt-1.5 border-t border-border/60" : ""}>
                              <TextView
                                document={origPrepared().doc}
                                selectable
                                links="open"
                                contextMenu={props.articleContextMenu()}
                                onSelectionChange={props.onSelectionChange}
                                onContextMenuSelect={props.onContextMenuSelect}
                                onImagePress={({ image }) =>
                                  openDocumentImageLightbox(
                                    origPrepared().images,
                                    image.src,
                                    c().url || commentsUrl()
                                  )
                                }
                                styles={{
                                  root: {
                                    fontFamily: resolveEnglishFontFamily(
                                      sipSettings().englishFontFamily,
                                      sipSettings().fontFamily
                                    ),
                                    fontSize: showZh()
                                      ? Math.max(
                                          13,
                                          Math.min(
                                            sipSettings().fontSize - 1.5,
                                            resolveEnglishFontSize(
                                              sipSettings().fontSize - 2,
                                              sipSettings().englishFontSizeOffset,
                                              12,
                                              30
                                            )
                                          )
                                        )
                                      : resolveEnglishFontSize(
                                          sipSettings().fontSize,
                                          sipSettings().englishFontSizeOffset,
                                          12,
                                          32
                                        ),
                                    lineHeight: Math.round(
                                      (showZh()
                                        ? Math.max(
                                            13,
                                            Math.min(
                                              sipSettings().fontSize - 1.5,
                                              resolveEnglishFontSize(
                                                sipSettings().fontSize - 2,
                                                sipSettings().englishFontSizeOffset,
                                                12,
                                                30
                                              )
                                            )
                                          )
                                        : resolveEnglishFontSize(
                                            sipSettings().fontSize,
                                            sipSettings().englishFontSizeOffset,
                                            12,
                                            32
                                          )) * 1.58
                                    ),
                                  },
                                }}
                                class={showZh() ? "text-muted-foreground" : "text-foreground"}
                              />
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                  <If when={remainingComments() > 0}>
                    <View class="pt-1 items-center">
                      <SipButton
                        size="sm"
                        variant="secondary"
                        label={() => `显示更多评论（剩余 ${remainingComments()} 条）`}
                        onPress={() => commentLimit.update((n) => n + 50)}
                      />
                    </View>
                  </If>
                </View>
              </If>
            }
          >
            <SipArticleSkeleton />
          </If>

          <View class="pt-2 items-center">
            <SipButton
              size="sm"
              variant="secondary"
              icon={ExternalLink}
              label="在 Hacker News 查看完整讨论"
              onPress={() => void openUrl(commentsUrl())}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
