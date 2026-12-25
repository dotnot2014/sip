/**
 * [INPUT]: 读取侧栏或网页抽屉提供的当前网页，接收 Sip 后台回包。
 * [OUTPUT]: 挂载按本页划线学习的面板。渲染导读、问答、听写与笔记回执。换来源时撤销听写。
 * [POS]: 两种伴读界面共用。会话状态按网页保存，DOM 只显示当前来源。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  createCompanionContext,
  createCompanionSessions,
  pageReadingText,
  type CompanionSession,
  type CompanionSessions,
} from "./companionSessions.ts";
import { mountStudy, type StudyPage } from "./companionStudy.ts";
import { createCompanionVoice, voiceControls, voiceNotice } from "./companionVoice.ts";
import { escapeHtml, findSentenceForWord, kindBadge, speakWord } from "./companionPresentation.ts";
export { COMPANION_STYLES } from "./companionPresentation.ts";
import { computeReadabilityStats } from "./readability.ts";
import { getBrowserRuntime, sendBgMessage } from "./storage.ts";
import type {
  AmbientResponse,
  EnglishLevel,
  ExtSettings,
  GlossaryEntry,
  PageContext,
  ReadabilityReport,
  ScannedWordItem,
  VocabIndexResponse,
} from "./types.ts";

export interface CompanionBrainOptions {
  root: HTMLElement;
  getPageContext: () => Promise<PageContext | null>;
  sessions?: CompanionSessions;
  studyPage?: StudyPage;
  onClose?: () => void;
  onVocabChanged?: () => void;
}

type CompanionTab = "study" | "guide" | "ambient" | "vocab";

export function mountCompanionBrainUI(opts: CompanionBrainOptions): {
  refreshContext: () => Promise<void>;
  dispose: () => void;
} {
  const sessions = opts.sessions ?? createCompanionSessions();
  const context = createCompanionContext();
  const voice = createCompanionVoice(opts.root);
  let unmountStudy: (() => void) | undefined;
  let activeTab: CompanionTab = "guide";
  let activePage: PageContext | null = null;
  let activeSession: CompanionSession | null = null;
  let renderedSession: CompanionSession | null = null;
  let renderedTab: CompanionTab | null = null;
  let pageLoading = true;
  let pageRevision = 0;
  let scanningRevision = 0;
  let disposed = false;
  let ambient: AmbientResponse | null = null;
  let ambientLoading = false;
  let ambientError = "";
  let vocabLevel: EnglishLevel = "cet6";
  let scannedWords: ScannedWordItem[] = [];
  let vocabPageCount = 0;
  let readability: ReadabilityReport | null = null;
  let scanLoading = false;
  let scanError = "";
  let statusMsg = "";
  let statusErr = false;
  let batchBusy = false;
  let glossary: GlossaryEntry[] = [];
  let flashcardOpen = false;
  let flashIdx = 0;
  let flashFlipped = false;

  const setStatus = (msg: string, err = false) => {
    statusMsg = msg;
    statusErr = err;
    render();
  };

  function sessionChanged(session: CompanionSession): void {
    if (!disposed && !pageLoading && activeSession === session) render();
  }

  async function loadPageContext(): Promise<void> {
    if (disposed) return;
    pageLoading = true;
    pageRevision += 1;
    statusMsg = "";
    render();
    await context.refresh(async () => await Promise.all([
      opts.getPageContext().catch(() => null),
      sendBgMessage<ExtSettings>({ type: "SIP_GET_SETTINGS" }).catch(() => null),
    ]), ([page, settings]) => {
      const session = page ? sessions.forPage(page.url) : null;
      if (session !== activeSession) {
        ambient = null;
        ambientError = "";
        scannedWords = [];
        readability = null;
        scanError = "";
        flashcardOpen = false;
        statusMsg = "";
      }
      if (settings?.englishLevel && settings.englishLevel !== "off") {
        vocabLevel = settings.englishLevel;
      }
      if (Array.isArray(settings?.glossary)) glossary = settings.glossary;
      activePage = page;
      activeSession = session;
      pageLoading = false;
      ambientLoading = false;
      scanLoading = false;
      batchBusy = false;
      render();
      if (activeTab === "ambient" && page) void runAmbient();
      if (activeTab === "vocab" && page) void runVocabScan();
    });
  }

  async function runAmbient(): Promise<void> {
    const page = activePage;
    if (!page || pageLoading || ambientLoading) return;
    const revision = pageRevision;
    ambientLoading = true;
    ambientError = "";
    render();
    try {
      const content = pageReadingText(page);
      const res = await sendBgMessage<AmbientResponse>({
        type: "SIP_AMBIENT_SEARCH",
        title: page.title,
        url: page.url,
        text: content.slice(0, 2000),
        limit: 8,
      });
      if (revision !== pageRevision) return;
      if (res?.ok) {
        ambient = res;
      } else {
        ambientError = res?.error || "联想检索失败，请确认 Sip 已启动";
      }
    } catch (e) {
      if (revision === pageRevision) {
        ambientError = e instanceof Error ? e.message : "联想检索失败";
      }
    } finally {
      if (revision === pageRevision) {
        ambientLoading = false;
        render();
      }
    }
  }

  async function runVocabScan(): Promise<void> {
    const page = activePage;
    if (!page || pageLoading) return;
    const revision = pageRevision;
    const request = ++scanningRevision;
    const isCurrent = () => revision === pageRevision && request === scanningRevision;
    scanLoading = true;
    scanError = "";
    render();
    try {
      const content = pageReadingText(page);
      const [scanRes, idxRes] = await Promise.all([
        sendBgMessage<{ ok?: boolean; words?: ScannedWordItem[]; error?: string }>({
          type: "SIP_SCAN_DIFFICULT",
          text: content.slice(0, 12000),
          level: vocabLevel,
        }),
        sendBgMessage<VocabIndexResponse>({ type: "SIP_VOCAB_INDEX", force: false }).catch(
          () => null,
        ),
      ]);
      if (!isCurrent()) return;
      if (!scanRes?.ok) {
        scanError = scanRes?.error || "生词体检失败，请确认 Sip 已启动";
      } else {
        scannedWords = Array.isArray(scanRes.words) ? scanRes.words : [];
        const low = content.toLowerCase();
        vocabPageCount = (idxRes?.items ?? []).filter((it) =>
          new RegExp(`\\b${it.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(low),
        ).length;
        readability = computeReadabilityStats(content, scannedWords, vocabPageCount);
      }
    } catch (e) {
      if (isCurrent()) scanError = e instanceof Error ? e.message : "生词体检失败";
    } finally {
      if (isCurrent()) {
        scanLoading = false;
        render();
      }
    }
  }

  function render(): void {
    if (disposed) return;
    const pageCtx = pageLoading ? null : activePage;
    const session = pageLoading ? null : activeSession;
    const revision = pageRevision;
    const summary = session?.summary;
    const questions = session?.questions ?? [];
    const askLoading = questions.some((item) => item.pending);
    const canAsk = Boolean(pageCtx && pageReadingText(pageCtx).trim());
    const sameView = session === renderedSession && activeTab === renderedTab;
    if (!sameView) voice.reset();
    const rootTree = opts.root.getRootNode() as Document | ShadowRoot;
    const previousInput = sameView ? opts.root.querySelector<HTMLInputElement>("input[name='q']") : null;
    const keepFocus = previousInput && rootTree.activeElement === previousInput;
    const caret = keepFocus ? [previousInput.selectionStart, previousInput.selectionEnd] as const : null;
    const previousBody = sameView ? opts.root.querySelector<HTMLElement>(".cb-body") : null;
    const scrollTop = previousBody?.scrollTop ?? 0;
    const renderedStatus = (msg: string, error = false) => {
      if (revision === pageRevision) setStatus(msg, error);
    };
    renderedSession = session;
    renderedTab = activeTab;
    const levels: Array<[EnglishLevel, string]> = [
      ["cet4", "四级"],
      ["cet6", "六级"],
      ["kaoyan", "考研"],
      ["toefl_ielts", "托福"],
      ["gre", "GRE"],
    ];
    const difficultList = scannedWords.filter((w) => w.kind === "difficult");
    const flashPool = scannedWords.slice(0, 25);

    unmountStudy?.();
    opts.root.innerHTML = `
      <div class="cb-shell">
        <div class="cb-head">
          <div class="cb-brand">
            <span class="cb-dot"></span>
            <span>Sip 伴读大脑</span>
          </div>
          <div style="display:flex;align-items:center;gap:4px;">
            <button type="button" class="cb-icon-btn" data-act="refresh" aria-label="刷新当前页">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/></svg>
            </button>
            ${
              opts.onClose
                ? `<button type="button" class="cb-icon-btn" data-act="close" aria-label="关闭">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
                  </button>`
                : ""
            }
          </div>
        </div>
        <div class="cb-tabs">
          <button type="button" class="cb-tab ${activeTab === "guide" ? "active" : ""}" data-tab="guide">导读问答</button>
          <button type="button" class="cb-tab ${activeTab === "study" ? "active" : ""}" data-tab="study">学习助理</button>
          <button type="button" class="cb-tab ${activeTab === "ambient" ? "active" : ""}" data-tab="ambient">知识联想</button>
          <button type="button" class="cb-tab ${activeTab === "vocab" ? "active" : ""}" data-tab="vocab">生词体检</button>
        </div>
        <div class="cb-body">
          ${
            !pageCtx
              ? `<div class="cb-card"><span class="cb-muted">${pageLoading ? "正在读取当前页面…" : "暂未读取到当前网页正文，请刷新网页或点击右上角重试。"}</span></div>`
              : activeTab === "study" ? '<div class="cb-study"></div>'
              : activeTab === "guide"
                ? `
                  <div class="cb-card">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                      <span class="cb-badge">${pageCtx.isVideo ? escapeHtml(pageCtx.videoPlatform || "视频") + " 字幕" : "当前网页"}</span>
                      ${summary?.readingMinutes ? `<span class="cb-muted">约 ${summary.readingMinutes} 分钟</span>` : ""}
                    </div>
                    <div class="cb-page-title">${escapeHtml(pageCtx.title || pageCtx.url)}</div>
                    <button type="button" class="cb-btn-pri" data-act="summarize" ${!canAsk || session?.summaryPending || session?.summarySaveState === "saving" ? "disabled" : ""}>
                      ${session?.summaryPending ? `<span class="cb-spinner"></span>正在提炼导读…` : summary?.ok ? "重新生成导读" : "生成本页导读"}
                    </button>
                    ${session?.summaryError ? `<div class="cb-muted" style="color:#c2410c;">${escapeHtml(session.summaryError)}</div>` : ""}
                  </div>
                  ${
                    summary?.ok
                      ? `<div class="cb-card">
                          <span class="cb-badge">核心结论</span>
                          <div style="font-weight:600;font-size:13px;">${escapeHtml(summary.oneLiner || "")}</div>
                          ${
                            summary.takeaways?.length
                              ? `<ul class="cb-list">${summary.takeaways.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
                              : ""
                          }
                          ${
                            summary.keyTerms?.length
                              ? `<div style="display:flex;flex-direction:column;gap:4px;margin-top:4px;">
                                  <span class="cb-muted" style="font-weight:600;">关键概念</span>
                                  ${summary.keyTerms
                                    .map(
                                      (kt) =>
                                        `<div style="font-size:12px;"><b>${escapeHtml(kt.term)}</b>：${escapeHtml(kt.note)}</div>`,
                                    )
                                    .join("")}
                                </div>`
                              : ""
                          }
                          <div style="display:flex;justify-content:flex-end;margin-top:4px;">
                            <button type="button" class="cb-btn-sec" data-act="save-summary"
                              ${session?.summaryPending || session?.summarySaveState !== "idle" ? "disabled" : ""}>
                              ${session?.summarySaveState === "saving" ? "保存中…" : session?.summarySaveState === "saved" ? "已存笔记" : "存导读到 Sip"}
                            </button>
                          </div>
                          ${session?.summarySaveError ? `<div class="cb-foot-note err">${escapeHtml(session.summarySaveError)}</div>` : ""}
                        </div>`
                      : ""
                  }
                  <div class="cb-card">
                    <span class="cb-muted" style="font-weight:600;">基于原文提问</span>
                    <div class="cb-chips">
                      <button type="button" class="cb-chip" data-q="用最通俗的语言总结这篇文章的论点和证据" ${!canAsk || askLoading ? "disabled" : ""}>总结核心论点</button>
                      <button type="button" class="cb-chip" data-q="这篇文章有哪些反直觉的观点或局限性？" ${!canAsk || askLoading ? "disabled" : ""}>反直觉与局限</button>
                      <button type="button" class="cb-chip" data-q="我可以立刻照着做的行动建议有哪些？" ${!canAsk || askLoading ? "disabled" : ""}>可执行建议</button>
                    </div>
                    ${questions.length ? `<div class="cb-chat">${questions.map((item, i) => `
                      <div class="cb-chat-user">${escapeHtml(item.question)}</div>
                      ${item.answer ? `<div class="cb-chat-ai">
                        <div>${escapeHtml(item.answer)}</div>
                        <div style="display:flex;gap:5px;justify-content:flex-end;">
                          <button type="button" class="cb-chip" data-copy-turn="${i}">复制</button>
                          <button type="button" class="cb-chip" data-save-turn="${i}" ${item.saveState !== "idle" ? "disabled" : ""}>
                            ${item.saveState === "saving" ? "保存中…" : item.saveState === "saved" ? "已存笔记" : "存为笔记"}
                          </button>
                        </div>
                        ${item.saveError ? `<div class="cb-foot-note err">${escapeHtml(item.saveError)}</div>` : ""}
                      </div>` : ""}
                      ${item.pending ? `<div class="cb-muted"><span class="cb-spinner"></span> 正在阅读原文并作答…</div>` : ""}
                      ${item.error ? `<div class="cb-muted" style="color:#c2410c;">${escapeHtml(item.error)}
                        <button type="button" class="cb-chip" data-retry-turn="${i}" ${!canAsk || askLoading ? "disabled" : ""}>重试</button>
                      </div>` : ""}
                    `).join("")}</div>` : ""}
                    <form class="cb-ask-row" data-form="ask">
                      <input class="cb-input" name="q" placeholder="问一个关于当前页面的问题…" />
                      ${canAsk ? voiceControls : ""}
                      <button type="submit" class="cb-btn-pri" ${!canAsk || askLoading ? "disabled" : ""}>提问</button>
                    </form>
                    ${canAsk ? voiceNotice : ""}
                    ${!canAsk ? `<div class="cb-muted">尚未取得正文，刷新后可提问。</div>` : ""}
                  </div>
                  <div class="cb-card">
                    <span class="cb-muted" style="font-weight:600;">导出与术语表</span>
                    <div class="cb-chips">
                      <button type="button" class="cb-chip" data-act="export-epub">导出双语 EPUB</button>
                      <button type="button" class="cb-chip" data-act="export-pdf">打印双语 PDF</button>
                      <button type="button" class="cb-chip" data-act="export-hl-md">复制本页批注</button>
                    </div>
                    <form class="cb-ask-row" data-form="glossary" style="margin-top:2px;">
                      <input class="cb-input" name="src" placeholder="原文术语 (如 Agent)" />
                      <input class="cb-input" name="dst" placeholder="固定译法" />
                      <button type="submit" class="cb-btn-sec">添加</button>
                    </form>
                    ${
                      glossary.length > 0
                        ? `<div class="cb-chips">${glossary
                            .map(
                              (g, gi) =>
                                `<button type="button" class="cb-chip" data-del-glossary="${gi}">${escapeHtml(g.source)} → ${escapeHtml(g.target)} ×</button>`,
                            )
                            .join("")}</div>`
                        : ""
                    }
                  </div>
                `
                : activeTab === "ambient"
                  ? `
                    <div class="cb-card">
                      <div style="display:flex;align-items:center;justify-content:space-between;">
                        <span style="font-weight:700;font-size:12.5px;">你的 Sip 知识库关联</span>
                        <button type="button" class="cb-chip" data-act="reload-ambient">重新检索</button>
                      </div>
                      <span class="cb-muted">实时匹配本机已读文章、电子书、播客字幕与划线笔记。</span>
                    </div>
                    ${
                      ambientLoading
                        ? `<div class="cb-card" style="flex-direction:row;align-items:center;gap:8px;"><span class="cb-spinner"></span><span class="cb-muted">正在检索本地知识库…</span></div>`
                        : ambientError
                          ? `<div class="cb-card"><span class="cb-muted" style="color:#c2410c;">${escapeHtml(ambientError)}</span></div>`
                          : ambient && ambient.connections.length === 0 && ambient.hits.length === 0
                            ? `<div class="cb-card"><span class="cb-muted">暂未找到强相关的本机资料。多剪藏或阅读几篇内容后会自动浮现联想。</span></div>`
                            : `
                              ${(ambient?.connections ?? [])
                                .map(
                                  (c) => `<div class="cb-card">
                                    <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                      <span class="cb-badge">${escapeHtml(kindBadge(c.sourceKind))}</span>
                                      ${c.relationType ? `<span class="cb-badge neutral">${escapeHtml(c.relationType)}</span>` : ""}
                                    </div>
                                    <div class="cb-page-title">${escapeHtml(c.sourceTitle || "未命名记录")}</div>
                                    ${c.connectionReason ? `<div class="cb-muted">${escapeHtml(c.connectionReason)}</div>` : ""}
                                    ${c.quoteOrig ? `<div style="font-size:12px;opacity:0.88;">${escapeHtml(c.quoteOrig.slice(0, 160))}</div>` : ""}
                                    ${
                                      c.sourceUrl && /^https?:\/\//i.test(c.sourceUrl)
                                        ? `<a href="${escapeHtml(c.sourceUrl)}" target="_blank" rel="noopener noreferrer" style="font-size:11px;color:#b54e0b;text-decoration:none;font-weight:600;">打开原文</a>`
                                        : ""
                                    }
                                  </div>`,
                                )
                                .join("")}
                              ${(ambient?.hits ?? [])
                                .map(
                                  (h) => `<div class="cb-card">
                                    <span class="cb-badge neutral">${escapeHtml(kindBadge(h.kind))}</span>
                                    <div class="cb-page-title">${escapeHtml(h.title || "未命名条目")}</div>
                                    ${h.snippet ? `<div class="cb-muted">${escapeHtml(h.snippet.slice(0, 150))}</div>` : ""}
                                  </div>`,
                                )
                                .join("")}
                            `
                    }
                  `
                  : flashcardOpen && flashPool.length > 0
                    ? (() => {
                        const card = flashPool[flashIdx % flashPool.length];
                        const ex = findSentenceForWord(
                          pageCtx.isVideo && pageCtx.transcript ? pageCtx.transcript : pageCtx.text,
                          card.surface || card.lemma,
                        );
                        return `
                          <div class="cb-card">
                            <div style="display:flex;align-items:center;justify-content:space-between;">
                              <span style="font-weight:700;font-size:12.5px;">本页闪卡速刷 (${(flashIdx % flashPool.length) + 1}/${flashPool.length})</span>
                              <button type="button" class="cb-chip" data-act="fc-exit">返回列表</button>
                            </div>
                            <div class="cb-progress"><div class="cb-progress-bar" style="width:${Math.round((((flashIdx % flashPool.length) + 1) / flashPool.length) * 100)}%"></div></div>
                          </div>
                          <div class="cb-flashcard" data-act="fc-flip">
                            <div class="cb-fc-word">${escapeHtml(card.lemma || card.surface)}</div>
                            ${card.ipa ? `<div class="cb-muted">/${escapeHtml(card.ipa)}/</div>` : ""}
                            <button type="button" class="cb-chip" data-fc-speak="${escapeHtml(card.lemma || card.surface)}">朗读发音</button>
                            ${
                              flashFlipped
                                ? `<div style="font-size:13.5px;font-weight:600;color:#b54e0b;margin-top:4px;">${escapeHtml(card.meaning || "暂无释义")}</div>
                                   <div class="cb-muted" style="font-size:11.5px;">${escapeHtml(ex)}</div>`
                                : `<div class="cb-muted" style="margin-top:6px;">点击卡片翻面查看释义与本页原句</div>`
                            }
                          </div>
                          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
                            <button type="button" class="cb-btn-sec" data-act="fc-known">已认识</button>
                            <button type="button" class="cb-btn-pri" data-act="fc-save">入生词本</button>
                            <button type="button" class="cb-btn-sec" data-act="fc-next">下一词</button>
                          </div>
                        `;
                      })()
                    : `
                      <div class="cb-card">
                        <div style="display:flex;align-items:center;justify-content:space-between;">
                          <span style="font-weight:700;font-size:12.5px;">本页可读性体检</span>
                          <button type="button" class="cb-chip" data-act="rescan">重扫</button>
                        </div>
                        <div class="cb-chips">
                          ${levels
                            .map(
                              ([lv, lbl]) =>
                                `<button type="button" class="cb-chip ${vocabLevel === lv ? "active" : ""}" data-lv="${lv}">${lbl}</button>`,
                            )
                            .join("")}
                        </div>
                        ${
                          readability
                            ? `<div class="cb-stats-grid" style="margin-top:2px;">
                                <div class="cb-stat"><div class="cb-stat-val">${readability.comprehensionPct}%</div><div class="cb-stat-lbl">预计理解率</div></div>
                                <div class="cb-stat"><div class="cb-stat-val">${readability.vocabHitCount}</div><div class="cb-stat-lbl">已收生词</div></div>
                                <div class="cb-stat"><div class="cb-stat-val">${readability.difficultCount}</div><div class="cb-stat-lbl">超纲难词</div></div>
                              </div>`
                            : ""
                        }
                        <div style="display:flex;gap:6px;margin-top:2px;">
                          <button type="button" class="cb-btn-pri" style="flex:1;" data-act="batch-save" ${batchBusy || difficultList.length === 0 ? "disabled" : ""}>
                            ${batchBusy ? "收集中…" : `批量收藏难词 (${Math.min(20, difficultList.length)})`}
                          </button>
                          <button type="button" class="cb-btn-sec" data-act="fc-start" ${flashPool.length === 0 ? "disabled" : ""}>闪卡速刷</button>
                        </div>
                      </div>
                      ${
                        scanLoading
                          ? `<div class="cb-card" style="flex-direction:row;align-items:center;gap:8px;"><span class="cb-spinner"></span><span class="cb-muted">正在分析本页词汇难度…</span></div>`
                          : scanError
                            ? `<div class="cb-card"><span class="cb-muted" style="color:#c2410c;">${escapeHtml(scanError)}</span></div>`
                            : scannedWords.length === 0
                              ? `<div class="cb-card"><span class="cb-muted">当前级别下没有检测到超纲词，阅读毫无压力。</span></div>`
                              : `<div class="cb-card" style="padding:4px 11px;">
                                  ${scannedWords
                                    .slice(0, 35)
                                    .map(
                                      (w, idx) => `<div class="cb-word-row">
                                        <div style="min-width:0;flex:1;">
                                          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                                            <b style="font-size:13px;">${escapeHtml(w.lemma || w.surface)}</b>
                                            ${w.tagLabel ? `<span class="cb-badge neutral">${escapeHtml(w.tagLabel)}</span>` : ""}
                                          </div>
                                          <div class="cb-muted">${escapeHtml(w.meaning || "")}</div>
                                        </div>
                                        <div style="display:flex;gap:4px;flex-shrink:0;">
                                          <button type="button" class="cb-chip" data-save-idx="${idx}">收藏</button>
                                          <button type="button" class="cb-chip" data-known-idx="${idx}">认识</button>
                                        </div>
                                      </div>`,
                                    )
                                    .join("")}
                                </div>`
                      }
                    `
          }
          ${statusMsg ? `<div class="cb-foot-note ${statusErr ? "err" : ""}">${escapeHtml(statusMsg)}</div>` : ""}
        </div>
      </div>
    `;

    opts.root.querySelector("[data-act='close']")?.addEventListener("click", () => opts.onClose?.());
    opts.root.querySelector("[data-act='refresh']")?.addEventListener("click", () => void loadPageContext());
    opts.root.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.tab as CompanionTab;
        statusMsg = "";
        render();
        if (activeTab === "ambient" && !ambient && pageCtx) void runAmbient();
        if (activeTab === "vocab" && !readability && pageCtx) void runVocabScan();
      });
    });

    const study = opts.root.querySelector<HTMLElement>(".cb-study");
    if (study && pageCtx && session) unmountStudy = mountStudy(study, session, pageCtx, opts.studyPage);
    const nextBody = opts.root.querySelector<HTMLElement>(".cb-body");
    if (nextBody) nextBody.scrollTop = scrollTop;
    const askInput = opts.root.querySelector<HTMLInputElement>("input[name='q']");
    if (askInput && session) {
      askInput.value = session.draft;
      if (canAsk) voice.attach(askInput, session);
      askInput.addEventListener("input", () => { session.draft = askInput.value; });
      if (keepFocus && caret) {
        askInput.focus({ preventScroll: true });
        if (caret[0] !== null && caret[1] !== null) askInput.setSelectionRange(caret[0], caret[1]);
      }
    }
    opts.root.querySelector("[data-act='summarize']")?.addEventListener("click", () => {
      if (pageCtx && session) void sessions.summarize(pageCtx, sessionChanged);
    });
    opts.root.querySelector("[data-act='save-summary']")?.addEventListener("click", () => {
      if (session) void sessions.saveSummary(session, sessionChanged);
    });
    opts.root.querySelectorAll<HTMLButtonElement>("[data-q]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (pageCtx && !voice.blocksSend()) void sessions.ask(pageCtx, btn.dataset.q || "", sessionChanged);
      });
    });
    opts.root.querySelector<HTMLFormElement>("[data-form='ask']")?.addEventListener("submit", (event) => {
      event.preventDefault();
      if (pageCtx && askInput && !voice.blocksSend()) void sessions.ask(pageCtx, askInput.value, sessionChanged);
    });
    opts.root.querySelectorAll<HTMLButtonElement>("[data-retry-turn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = questions[Number(btn.dataset.retryTurn)];
        if (pageCtx && item && !voice.blocksSend()) void sessions.ask(pageCtx, item.question, sessionChanged, item);
      });
    });
    const sendTabAction = async (msg: Record<string, unknown>) => {
      const api = getBrowserRuntime();
      if (api?.tabs?.query && api?.tabs?.sendMessage) {
        const tabs = await api.tabs.query({ active: true, currentWindow: true });
        if (typeof tabs[0]?.id === "number") {
          return (await api.tabs.sendMessage(tabs[0].id, msg).catch(() => null)) as Record<
            string,
            unknown
          > | null;
        }
      }
      return null;
    };
    opts.root.querySelector("[data-act='export-epub']")?.addEventListener("click", async () => {
      renderedStatus("正在导出双语 EPUB 到 Sip 书架…");
      const res = await sendTabAction({ type: "EXPORT_EPUB" });
      renderedStatus(res?.ok ? "已导出双语 EPUB 并加入 Sip 书架" : "导出失败", !res?.ok);
    });
    opts.root.querySelector("[data-act='export-pdf']")?.addEventListener("click", async () => {
      await sendTabAction({ type: "OPEN_PRINT_PDF" });
      renderedStatus("已打开双语打印视图");
    });
    opts.root.querySelector("[data-act='export-hl-md']")?.addEventListener("click", async () => {
      const res = await sendTabAction({ type: "EXPORT_HIGHLIGHTS_MD" });
      const md = typeof res?.markdown === "string" ? res.markdown : "";
      if (md) {
        await navigator.clipboard.writeText(md).catch(() => {});
        renderedStatus("已复制本页批注 Markdown");
      } else {
        renderedStatus("本页暂无批注", true);
      }
    });
    opts.root.querySelector<HTMLFormElement>("[data-form='glossary']")?.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      const form = ev.currentTarget as HTMLFormElement;
      const src = form.querySelector<HTMLInputElement>("input[name='src']")?.value.trim() ?? "";
      const dst = form.querySelector<HTMLInputElement>("input[name='dst']")?.value.trim() ?? "";
      if (!src || !dst) return;
      glossary = [...glossary.filter((g) => g.source.toLowerCase() !== src.toLowerCase()), { source: src, target: dst }];
      await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { glossary } });
      renderedStatus(`已添加术语：${src} → ${dst}`);
    });
    opts.root.querySelectorAll<HTMLButtonElement>("[data-del-glossary]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.delGlossary);
        glossary = glossary.filter((_, i) => i !== idx);
        await sendBgMessage({ type: "SIP_SAVE_SETTINGS", patch: { glossary } });
        renderedStatus("已移除术语");
      });
    });
    opts.root.querySelectorAll<HTMLButtonElement>("[data-copy-turn]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const item = questions[Number(btn.dataset.copyTurn)];
        if (!item?.answer) return;
        try {
          await navigator.clipboard.writeText(item.answer);
          renderedStatus("已复制回答");
        } catch {
          renderedStatus("复制失败，请重试", true);
        }
      });
    });
    opts.root.querySelectorAll<HTMLButtonElement>("[data-save-turn]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const item = questions[Number(btn.dataset.saveTurn)];
        if (item) void sessions.saveAnswer(item, sessionChanged);
      });
    });

    opts.root.querySelector("[data-act='reload-ambient']")?.addEventListener("click", () => void runAmbient());
    opts.root.querySelector("[data-act='rescan']")?.addEventListener("click", () => void runVocabScan());
    opts.root.querySelectorAll<HTMLButtonElement>("[data-lv]").forEach((btn) => {
      btn.addEventListener("click", () => {
        vocabLevel = btn.dataset.lv as EnglishLevel;
        void runVocabScan();
      });
    });

    opts.root.querySelectorAll<HTMLButtonElement>("[data-save-idx]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.saveIdx);
        const w = scannedWords[idx];
        if (!w || !pageCtx) return;
        const sentence = findSentenceForWord(
          pageCtx.isVideo && pageCtx.transcript ? pageCtx.transcript : pageCtx.text,
          w.surface || w.lemma,
        );
        const res = await sendBgMessage<{ ok?: boolean }>({
          type: "SIP_VOCAB_ADD",
          word: w.lemma || w.surface,
          surface: w.surface,
          ipa: w.ipa,
          meaning: w.meaning,
          tag: w.tagLabel,
          sentence,
          sourceKind: pageCtx.isVideo ? pageCtx.videoPlatform || "youtube" : "web",
          episodeTitle: pageCtx.title,
          sourceUrl: pageCtx.url,
        }).catch(() => ({ ok: false }));
        if (res?.ok) {
          scannedWords.splice(idx, 1);
          opts.onVocabChanged?.();
          renderedStatus(`已收藏 ${w.lemma || w.surface}`);
        } else {
          renderedStatus("收藏失败", true);
        }
      });
    });

    opts.root.querySelectorAll<HTMLButtonElement>("[data-known-idx]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const idx = Number(btn.dataset.knownIdx);
        const w = scannedWords[idx];
        if (!w) return;
        const res = await sendBgMessage<{ ok?: boolean }>({
          type: "SIP_VOCAB_KNOWN",
          word: w.lemma || w.surface,
        }).catch(() => ({ ok: false }));
        if (res?.ok) {
          scannedWords.splice(idx, 1);
          opts.onVocabChanged?.();
          renderedStatus(`已标认识 ${w.lemma || w.surface}`);
        }
      });
    });

    opts.root.querySelector("[data-act='batch-save']")?.addEventListener("click", async () => {
      if (!pageCtx || difficultList.length === 0) return;
      batchBusy = true;
      render();
      const targets = difficultList.slice(0, 20);
      let added = 0;
      const srcText = pageCtx.isVideo && pageCtx.transcript ? pageCtx.transcript : pageCtx.text;
      for (const w of targets) {
        const sentence = findSentenceForWord(srcText, w.surface || w.lemma);
        const res = await sendBgMessage<{ ok?: boolean }>({
          type: "SIP_VOCAB_ADD",
          word: w.lemma || w.surface,
          surface: w.surface,
          ipa: w.ipa,
          meaning: w.meaning,
          tag: w.tagLabel,
          sentence,
          sourceKind: pageCtx.isVideo ? pageCtx.videoPlatform || "youtube" : "web",
          episodeTitle: pageCtx.title,
          sourceUrl: pageCtx.url,
        }).catch(() => ({ ok: false }));
        if (res?.ok) added += 1;
      }
      if (revision !== pageRevision) return;
      batchBusy = false;
      opts.onVocabChanged?.();
      renderedStatus(`已批量收藏 ${added} 个生词到 Sip`);
      void runVocabScan();
    });

    opts.root.querySelector("[data-act='fc-start']")?.addEventListener("click", () => {
      flashcardOpen = true;
      flashIdx = 0;
      flashFlipped = false;
      render();
    });
    opts.root.querySelector("[data-act='fc-exit']")?.addEventListener("click", () => {
      flashcardOpen = false;
      render();
    });
    opts.root.querySelector("[data-act='fc-flip']")?.addEventListener("click", (ev) => {
      if ((ev.target as HTMLElement).closest?.("[data-fc-speak]")) return;
      flashFlipped = !flashFlipped;
      render();
    });
    opts.root.querySelector("[data-fc-speak]")?.addEventListener("click", (ev) => {
      ev.stopPropagation();
      speakWord((ev.currentTarget as HTMLElement).dataset.fcSpeak || "");
    });
    opts.root.querySelector("[data-act='fc-next']")?.addEventListener("click", () => {
      flashIdx += 1;
      flashFlipped = false;
      render();
    });
    opts.root.querySelector("[data-act='fc-known']")?.addEventListener("click", async () => {
      const card = flashPool[flashIdx % flashPool.length];
      if (!card) return;
      const result = await sendBgMessage<{ ok?: boolean }>({
        type: "SIP_VOCAB_KNOWN", word: card.lemma || card.surface,
      }).catch(() => null);
      if (revision !== pageRevision) return;
      if (!result?.ok) {
        renderedStatus("标记失败，请重试", true);
        return;
      }
      opts.onVocabChanged?.();
      flashIdx += 1;
      flashFlipped = false;
      renderedStatus(`已标认识 ${card.lemma || card.surface}`);
    });
    opts.root.querySelector("[data-act='fc-save']")?.addEventListener("click", async () => {
      const card = flashPool[flashIdx % flashPool.length];
      if (!card || !pageCtx) return;
      const sentence = findSentenceForWord(
        pageCtx.isVideo && pageCtx.transcript ? pageCtx.transcript : pageCtx.text,
        card.surface || card.lemma,
      );
      const result = await sendBgMessage<{ ok?: boolean }>({
        type: "SIP_VOCAB_ADD",
        word: card.lemma || card.surface,
        surface: card.surface,
        ipa: card.ipa,
        meaning: card.meaning,
        tag: card.tagLabel,
        sentence,
        sourceKind: pageCtx.isVideo ? pageCtx.videoPlatform || "youtube" : "web",
        episodeTitle: pageCtx.title,
        sourceUrl: pageCtx.url,
      }).catch(() => null);
      if (revision !== pageRevision) return;
      if (!result?.ok) {
        renderedStatus("收藏失败，请重试", true);
        return;
      }
      opts.onVocabChanged?.();
      flashIdx += 1;
      flashFlipped = false;
      renderedStatus(`已收入生词本 ${card.lemma || card.surface}`);
    });
  }

  void loadPageContext();
  return {
    refreshContext: loadPageContext,
    dispose() {
      unmountStudy?.();
      voice.reset();
      disposed = true;
      pageRevision += 1;
      context.invalidate();
    },
  };
}
