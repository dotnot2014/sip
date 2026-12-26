/**
 * [INPUT]: depends on pdf-layout.js (extractPdfPageBlocks, annotateCrossPageContinuations, serializeTableCsv), pdf-math.js (protectInlineMath, restoreInlineMath, renderRichMathFragment, renderFormulaBlockHtml), and sip-book-engine.js host callbacks
 * [OUTPUT]: exports PdfFourViewController managing Original / Split / Reflow / Translation views, cross-page continuation merging, reference skipping, KaTeX formula protection/rendering, table CSV export, figure/formula lightbox, and inline-editable document glossary with instant replacement
 * [POS]: 4-view bilingual PDF reading companion inside book-engine/src/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import {
  annotateCrossPageContinuations,
  extractPdfPageBlocks,
  serializeTableCsv,
} from "./pdf-layout.js";
import {
  protectInlineMath,
  renderFormulaBlockHtml,
  renderRichMathFragment,
  restoreInlineMath,
} from "./pdf-math.js";

function escapeRegex(s) {
  return String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export class PdfFourViewController {
  constructor(engine, postToHost) {
    this.engine = engine;
    this.postToHost = postToHost;
    this.viewMode = "original"; // "original" | "split" | "reflow" | "translation"
    this.pageBlocks = new Map(); // pageNum -> Block[]
    this.translations = new Map(); // blockId -> string
    this.formulas = new Map(); // blockId -> string (LaTeX)
    this.mathTokens = new Map(); // blockId -> string[]
    this.pendingIds = new Set();
    this.glossary = []; // [{ id, en, zh }]
    this.glossaryOpen = false;
    this.glossaryNotice = "";
    this.glossaryNoticeTimer = null;
    this.editingGlossaryId = null;
    this.paneEl = null;
    this.scrollSettleTimer = null;
    this.lastAlignedPage = 0;
  }

  reset() {
    this.viewMode = "original";
    this.pageBlocks.clear();
    this.translations.clear();
    this.formulas.clear();
    this.mathTokens.clear();
    this.pendingIds.clear();
    this.glossary = [];
    this.glossaryOpen = false;
    this.glossaryNotice = "";
    this.editingGlossaryId = null;
    clearTimeout(this.scrollSettleTimer);
    clearTimeout(this.glossaryNoticeTimer);
    this.paneEl?.remove();
    this.paneEl = null;
    const host = document.getElementById("sip-pdf-host");
    if (host) {
      host.classList.remove("sip-pdf-mode-split", "sip-pdf-mode-hidden");
    }
  }

  setGlossary(entries) {
    this.glossary = (Array.isArray(entries) ? entries : [])
      .filter((e) => e && String(e.en || "").trim() && String(e.zh || "").trim())
      .map((e, idx) => ({
        id: String(e.id || `g-${Date.now()}-${idx}`),
        en: String(e.en).trim(),
        zh: String(e.zh).trim(),
      }));
    if (this.viewMode !== "original") this.renderPane();
  }

  replaceTermInTranslations(oldZh, newZh) {
    const from = String(oldZh || "").trim();
    const to = String(newZh || "").trim();
    if (!from || !to || from === to) return 0;
    const re = new RegExp(escapeRegex(from), "g");
    let replaced = 0;
    for (const [id, text] of this.translations.entries()) {
      if (text.includes(from)) {
        const next = text.replace(re, () => {
          replaced++;
          return to;
        });
        this.translations.set(id, next);
      }
    }
    return replaced;
  }

  persistGlossary(notice = "") {
    this.postToHost("pdfGlossarySave", {
      entries: this.glossary.map(({ id, en, zh }) => ({ id, en, zh })),
    });
    if (notice) {
      this.glossaryNotice = notice;
      clearTimeout(this.glossaryNoticeTimer);
      this.glossaryNoticeTimer = setTimeout(() => {
        this.glossaryNotice = "";
        if (this.viewMode !== "original") this.renderPane();
      }, 2800);
    }
    if (this.viewMode !== "original") this.renderPane();
  }

  async setViewMode(mode) {
    const valid = ["original", "split", "reflow", "translation"];
    const next = valid.includes(mode) ? mode : "original";
    if (this.viewMode === next && (next === "original" || this.paneEl)) return;
    this.viewMode = next;

    const pdfHost = document.getElementById("sip-pdf-host");
    const root = document.querySelector(".sip-book-root");
    if (!pdfHost || !root) return;

    pdfHost.classList.toggle("sip-pdf-mode-split", next === "split");
    pdfHost.classList.toggle("sip-pdf-mode-hidden", next === "reflow" || next === "translation");

    if (next === "original") {
      this.paneEl?.remove();
      this.paneEl = null;
      this.clearHoverOverlay();
      return;
    }

    if (!this.paneEl) {
      this.paneEl = document.createElement("div");
      this.paneEl.className = "sip-pdf-bilingual-pane";
      root.appendChild(this.paneEl);
    }
    this.paneEl.classList.toggle("sip-pdf-pane-split", next === "split");
    this.paneEl.classList.toggle("sip-pdf-pane-full", next === "reflow" || next === "translation");

    await this.ensurePagesParsedAround(this.engine.pdfPage);
    this.renderPane();
    this.alignToPage(this.engine.pdfPage, false);
  }

  /** Settle-aligned scroll sync: keep translation pane calm while scrolling original, align once 180ms after scroll settles. */
  onOriginalPageChanged(pageNum) {
    if (this.viewMode === "original") return;
    clearTimeout(this.scrollSettleTimer);
    this.scrollSettleTimer = setTimeout(async () => {
      await this.ensurePagesParsedAround(pageNum);
      this.renderPane();
      this.alignToPage(pageNum, true);
    }, 180);
  }

  async ensurePagesParsedAround(centerPage) {
    if (!this.engine.pdfDoc) return;
    const start = Math.max(1, centerPage - 1);
    const end = Math.min(this.engine.pdfTotalPages, centerPage + 2);
    let parsedAny = false;
    for (let p = start; p <= end; p++) {
      if (this.pageBlocks.has(p)) continue;
      try {
        const page = await this.engine.pdfDoc.getPage(p);
        const textContent = await this.engine.getCachedPdfTextContent(page, p);
        const blocks = extractPdfPageBlocks(page, p, textContent);
        this.pageBlocks.set(p, blocks);
        this.engine.pdfXrefIndex?.indexPage(p, blocks, this.engine.pdfTextCache.get(p) || "");
        parsedAny = true;
      } catch {
        this.pageBlocks.set(p, []);
      }
    }
    if (parsedAny) {
      annotateCrossPageContinuations(this.pageBlocks);
    }
  }

  getDisplayBlocksForPage(pageNum) {
    const list = this.pageBlocks.get(pageNum) || [];
    return list.filter((b) => b.kind !== "header" && b.kind !== "footer" && b.text.length >= 2);
  }

  getTranslatableBlocksForPage(pageNum) {
    return this.getDisplayBlocksForPage(pageNum).filter(
      (b) =>
        b.kind !== "reference" &&
        b.kind !== "formula" &&
        !b.skipTranslate
    );
  }

  prepareBlockPayload(block) {
    const sourceText = block.mergedText || block.text;
    const { masked, tokens } = protectInlineMath(sourceText);
    if (tokens.length) {
      this.mathTokens.set(block.id, tokens);
    } else {
      this.mathTokens.delete(block.id);
    }
    return { id: block.id, text: masked, kind: block.kind };
  }

  requestTranslatePage(pageNum, force = false) {
    const blocks = this.getTranslatableBlocksForPage(pageNum).filter(
      (b) => force || (!this.translations.has(b.id) && !this.pendingIds.has(b.id))
    );
    if (!blocks.length) return;
    for (const b of blocks) this.pendingIds.add(b.id);
    this.renderPane();
    this.postToHost("pdfTranslateBlocks", {
      page: pageNum,
      force,
      glossary: this.glossary.map(({ en, zh }) => ({ en, zh })),
      blocks: blocks.map((b) => this.prepareBlockPayload(b)),
    });
  }

  requestTranslateSingle(block) {
    if (!block || this.pendingIds.has(block.id)) return;
    this.pendingIds.add(block.id);
    this.renderPane();
    this.postToHost("pdfTranslateBlocks", {
      page: block.page,
      force: true,
      glossary: this.glossary.map(({ en, zh }) => ({ en, zh })),
      blocks: [this.prepareBlockPayload(block)],
    });
  }

  applyTranslations(items) {
    if (!Array.isArray(items)) return;
    for (const item of items) {
      if (!item?.id) continue;
      this.pendingIds.delete(item.id);
      if (typeof item.translation === "string" && item.translation.trim()) {
        const tokens = this.mathTokens.get(item.id) || [];
        const restored = restoreInlineMath(item.translation.trim(), tokens);
        this.translations.set(item.id, restored);
      }
      if (typeof item.formulaLatex === "string" && item.formulaLatex.trim()) {
        this.formulas.set(item.id, item.formulaLatex.trim());
      }
    }
    if (this.viewMode !== "original") this.renderPane();
  }

  clearHoverOverlay() {
    document.querySelectorAll(".sip-pdf-block-hover-box").forEach((el) => el.remove());
  }

  highlightOriginalBlock(block) {
    this.clearHoverOverlay();
    if (this.viewMode !== "split" || !block?.rect) return;
    const shell = document.querySelector(`.sip-pdf-page-shell[data-pdf-page="${block.page}"]`);
    if (!shell) return;
    const box = document.createElement("div");
    box.className = "sip-pdf-block-hover-box";
    box.style.left = `${block.rect.x * 100}%`;
    box.style.top = `${block.rect.y * 100}%`;
    box.style.width = `${block.rect.width * 100}%`;
    box.style.height = `${block.rect.height * 100}%`;
    shell.appendChild(box);
  }

  alignToPage(pageNum, smooth = true) {
    if (!this.paneEl) return;
    const target = this.paneEl.querySelector(`[data-bilingual-page="${pageNum}"]`);
    if (target) {
      this.lastAlignedPage = pageNum;
      target.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    }
  }

  buildGlossaryPanel() {
    const panel = document.createElement("div");
    panel.className = "sip-pdf-glossary-panel";

    const head = document.createElement("div");
    head.className = "sip-pdf-glossary-head";
    const title = document.createElement("span");
    title.textContent = "文档术语表（翻译自动遵循 · 点击中文行内改译并替换全文）";
    head.appendChild(title);
    if (this.glossaryNotice) {
      const badge = document.createElement("span");
      badge.className = "sip-pdf-glossary-notice";
      badge.textContent = this.glossaryNotice;
      head.appendChild(badge);
    }
    panel.appendChild(head);

    const addRow = document.createElement("div");
    addRow.className = "sip-pdf-glossary-add";
    const enInput = document.createElement("input");
    enInput.type = "text";
    enInput.placeholder = "英文术语（如 Attention）";
    enInput.className = "sip-pdf-glossary-input";
    const zhInput = document.createElement("input");
    zhInput.type = "text";
    zhInput.placeholder = "中文译法（如 注意力机制）";
    zhInput.className = "sip-pdf-glossary-input";
    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "sip-pdf-bi-btn";
    addBtn.textContent = "添加";
    const doAdd = () => {
      const en = enInput.value.trim();
      const zh = zhInput.value.trim();
      if (!en || !zh) return;
      const existIdx = this.glossary.findIndex(
        (g) => g.en.toLowerCase() === en.toLowerCase()
      );
      let notice = "✓ 已添加术语";
      if (existIdx >= 0) {
        const oldZh = this.glossary[existIdx].zh;
        this.glossary[existIdx] = { ...this.glossary[existIdx], en, zh };
        const count = this.replaceTermInTranslations(oldZh, zh);
        notice = count > 0 ? `✓ 已更新并替换 ${count} 处` : "✓ 已更新术语";
      } else {
        this.glossary.unshift({ id: `g-${Date.now()}`, en, zh });
      }
      this.persistGlossary(notice);
    };
    addBtn.addEventListener("click", doAdd);
    zhInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        doAdd();
      }
    });
    addRow.appendChild(enInput);
    addRow.appendChild(zhInput);
    addRow.appendChild(addBtn);
    panel.appendChild(addRow);

    const list = document.createElement("div");
    list.className = "sip-pdf-glossary-list";
    if (!this.glossary.length) {
      const empty = document.createElement("div");
      empty.className = "sip-pdf-glossary-empty";
      empty.textContent = "暂无术语，添加后整篇 PDF 双语翻译将保持译名一致。";
      list.appendChild(empty);
    } else {
      for (const item of this.glossary) {
        const row = document.createElement("div");
        row.className = "sip-pdf-glossary-row";

        const enSpan = document.createElement("span");
        enSpan.className = "sip-pdf-glossary-en";
        enSpan.textContent = item.en;
        row.appendChild(enSpan);

        const arrow = document.createElement("span");
        arrow.className = "sip-pdf-glossary-arrow";
        arrow.textContent = "→";
        row.appendChild(arrow);

        if (this.editingGlossaryId === item.id) {
          const editInput = document.createElement("input");
          editInput.type = "text";
          editInput.value = item.zh;
          editInput.className = "sip-pdf-glossary-inline-input";
          const commit = () => {
            const nextZh = editInput.value.trim();
            this.editingGlossaryId = null;
            if (!nextZh || nextZh === item.zh) {
              this.renderPane();
              return;
            }
            const oldZh = item.zh;
            item.zh = nextZh;
            const count = this.replaceTermInTranslations(oldZh, nextZh);
            this.persistGlossary(count > 0 ? `✓ 已替换 ${count} 处` : "✓ 已保存");
          };
          editInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              this.editingGlossaryId = null;
              this.renderPane();
            }
          });
          editInput.addEventListener("blur", commit);
          row.appendChild(editInput);
          setTimeout(() => editInput.focus(), 0);
        } else {
          const zhBtn = document.createElement("button");
          zhBtn.type = "button";
          zhBtn.className = "sip-pdf-glossary-zh";
          zhBtn.textContent = item.zh;
          zhBtn.addEventListener("click", () => {
            this.editingGlossaryId = item.id;
            this.renderPane();
          });
          row.appendChild(zhBtn);
        }

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "sip-pdf-glossary-del";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", () => {
          this.glossary = this.glossary.filter((g) => g.id !== item.id);
          this.persistGlossary("✓ 已移除");
        });
        row.appendChild(delBtn);

        list.appendChild(row);
      }
    }
    panel.appendChild(list);
    return panel;
  }

  renderPane() {
    if (!this.paneEl || this.viewMode === "original") return;
    const prevScroll = this.paneEl.scrollTop;
    const frag = document.createDocumentFragment();

    const curPage = this.engine.pdfPage || 1;
    const parsedPages = Array.from(this.pageBlocks.keys()).sort((a, b) => a - b);

    // Sticky top action bar inside bilingual pane
    const bar = document.createElement("div");
    bar.className = "sip-pdf-bi-toolbar";
    const info = document.createElement("span");
    info.className = "sip-pdf-bi-info";
    const modeName =
      this.viewMode === "split"
        ? "双栏对照"
        : this.viewMode === "reflow"
          ? "双语重排"
          : "纯译文";
    info.textContent = `${modeName} · 第 ${curPage} / ${this.engine.pdfTotalPages} 页`;

    const barRight = document.createElement("div");
    barRight.className = "sip-pdf-bi-toolbar-actions";

    const glossaryBtn = document.createElement("button");
    glossaryBtn.type = "button";
    glossaryBtn.className = this.glossaryOpen
      ? "sip-pdf-bi-btn sip-pdf-bi-btn-active"
      : "sip-pdf-bi-btn";
    glossaryBtn.textContent = this.glossary.length
      ? `术语表 (${this.glossary.length})`
      : "术语表";
    glossaryBtn.addEventListener("click", () => {
      this.glossaryOpen = !this.glossaryOpen;
      this.renderPane();
    });
    barRight.appendChild(glossaryBtn);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sip-pdf-bi-btn";
    const curBlocks = this.getTranslatableBlocksForPage(curPage);
    const hasPending = curBlocks.some((b) => this.pendingIds.has(b.id));
    btn.textContent = hasPending ? "翻译中…" : `翻译第 ${curPage} 页`;
    btn.disabled = hasPending;
    btn.addEventListener("click", () => this.requestTranslatePage(curPage, false));
    barRight.appendChild(btn);

    bar.appendChild(info);
    bar.appendChild(barRight);
    frag.appendChild(bar);

    if (this.glossaryOpen) {
      frag.appendChild(this.buildGlossaryPanel());
    }

    const body = document.createElement("div");
    body.className = "sip-pdf-bi-body";

    for (const p of parsedPages) {
      const displayBlocks = this.getDisplayBlocksForPage(p);
      const transBlocks = this.getTranslatableBlocksForPage(p);
      const sec = document.createElement("section");
      sec.className = "sip-pdf-bi-page";
      sec.setAttribute("data-bilingual-page", String(p));

      const pageHead = document.createElement("div");
      pageHead.className = "sip-pdf-bi-page-head";
      const pageLabel = document.createElement("span");
      const refCount = displayBlocks.filter((b) => b.kind === "reference").length;
      pageLabel.textContent =
        refCount > 0 ? `第 ${p} 页 · 含 ${refCount} 条免译参考文献` : `第 ${p} 页`;
      const pageBtn = document.createElement("button");
      pageBtn.type = "button";
      pageBtn.className = "sip-pdf-bi-link-btn";
      const pageBusy = transBlocks.some((b) => this.pendingIds.has(b.id));
      const translatedCount = transBlocks.filter((b) => this.translations.has(b.id)).length;
      pageBtn.textContent = !transBlocks.length
        ? "本页无需翻译"
        : pageBusy
          ? "翻译中…"
          : translatedCount > 0 && translatedCount >= transBlocks.length
            ? `已译 ${translatedCount} 段 · 重译`
            : `翻译本页（${transBlocks.length} 段）`;
      pageBtn.disabled = pageBusy || !transBlocks.length;
      pageBtn.addEventListener("click", () =>
        this.requestTranslatePage(p, translatedCount >= transBlocks.length)
      );
      pageHead.appendChild(pageLabel);
      pageHead.appendChild(pageBtn);
      sec.appendChild(pageHead);

      if (!displayBlocks.length) {
        const empty = document.createElement("div");
        empty.className = "sip-pdf-bi-empty";
        empty.textContent = "本页无提取正文（可能为纯图/扫描页）";
        sec.appendChild(empty);
      }

      for (const block of displayBlocks) {
        const card = document.createElement("div");
        card.className = `sip-pdf-bi-block sip-pdf-bi-kind-${block.kind}`;
        card.setAttribute("data-block-id", block.id);
        card.addEventListener("mouseenter", () => this.highlightOriginalBlock(block));
        card.addEventListener("mouseleave", () => this.clearHoverOverlay());

        const zh = this.translations.get(block.id);
        const busy = this.pendingIds.has(block.id);

        if (block.continuedFrom) {
          const tag = document.createElement("div");
          tag.className = "sip-pdf-bi-tag";
          tag.textContent = "↳ 已合并至上页末段统一翻译";
          card.appendChild(tag);
        } else if (block.continuedTo) {
          const tag = document.createElement("div");
          tag.className = "sip-pdf-bi-tag";
          tag.textContent = "↵ 已合并下页续段";
          card.appendChild(tag);
        }

        if (block.kind === "reference") {
          const refTag = document.createElement("span");
          refTag.className = "sip-pdf-bi-ref-tag";
          refTag.textContent = "参考文献 · 免译省额度";
          card.appendChild(refTag);
          const origRef = document.createElement("div");
          origRef.className = "sip-pdf-bi-ref-text";
          origRef.textContent = block.text;
          card.appendChild(origRef);
          if (zh) {
            const zhRef = document.createElement("div");
            zhRef.className = "sip-pdf-bi-zh";
            zhRef.appendChild(renderRichMathFragment(zh));
            card.appendChild(zhRef);
          }
        } else if (block.kind === "formula") {
          const fWrap = document.createElement("div");
          fWrap.innerHTML = renderFormulaBlockHtml(this.formulas.get(block.id) || block.text);
          card.appendChild(fWrap);
          if (zh) {
            const zhEl = document.createElement("div");
            zhEl.className = "sip-pdf-bi-zh";
            zhEl.appendChild(renderRichMathFragment(zh));
            card.appendChild(zhEl);
          }
        } else {
          if (this.viewMode === "reflow") {
            const origEl = document.createElement("div");
            origEl.className = "sip-pdf-bi-orig";
            origEl.appendChild(renderRichMathFragment(block.mergedText || block.text));
            card.appendChild(origEl);
          }

          if (block.kind === "table" && Array.isArray(block.tableRows) && block.tableRows.length >= 2) {
            const tblWrap = document.createElement("div");
            tblWrap.className = "sip-pdf-bi-table-wrap";
            const tbl = document.createElement("table");
            tbl.className = "sip-pdf-bi-table";
            block.tableRows.slice(0, 18).forEach((rowCells, rIdx) => {
              const tr = document.createElement("tr");
              rowCells.forEach((cell) => {
                const td = document.createElement(rIdx === 0 ? "th" : "td");
                td.textContent = cell;
                tr.appendChild(td);
              });
              tbl.appendChild(tr);
            });
            tblWrap.appendChild(tbl);
            card.appendChild(tblWrap);
          }

          const zhEl = document.createElement("div");
          zhEl.className = zh ? "sip-pdf-bi-zh" : "sip-pdf-bi-zh sip-pdf-bi-pending";
          if (zh) {
            zhEl.appendChild(renderRichMathFragment(zh));
          } else if (busy) {
            zhEl.textContent = "正在翻译此段…";
          } else if (block.continuedFrom) {
            zhEl.textContent = block.text;
          } else if (this.viewMode === "reflow") {
            zhEl.textContent = "点击右侧「翻译」获取中文对照";
          } else {
            zhEl.appendChild(renderRichMathFragment(block.mergedText || block.text));
          }
          card.appendChild(zhEl);
        }

        const actions = document.createElement("div");
        actions.className = "sip-pdf-bi-actions";

        if (block.kind === "formula" || block.kind === "caption" || block.kind === "table") {
          const lbBtn = document.createElement("button");
          lbBtn.type = "button";
          lbBtn.className = "sip-pdf-bi-mini-btn";
          lbBtn.textContent = "灯箱";
          lbBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.engine.openPdfPageLightbox?.(block.page, block.rect);
          });
          actions.appendChild(lbBtn);
        }

        if (block.kind === "formula") {
          const askBtn = document.createElement("button");
          askBtn.type = "button";
          askBtn.className = "sip-pdf-bi-mini-btn";
          askBtn.textContent = "问 AI 推导";
          askBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.postToHost("pdfFormulaAsk", {
              page: block.page,
              text: this.formulas.get(block.id) || block.text,
              rect: block.rect,
            });
          });
          actions.appendChild(askBtn);
        }

        if (block.kind === "table" && Array.isArray(block.tableRows) && block.tableRows.length >= 2) {
          const csvBtn = document.createElement("button");
          csvBtn.type = "button";
          csvBtn.className = "sip-pdf-bi-mini-btn";
          csvBtn.textContent = "导出 CSV";
          csvBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            const csv = serializeTableCsv(block.tableRows);
            this.postToHost("savePdfTableCsv", {
              page: block.page,
              filename: `sip-table-p${block.page}-${block.id}.csv`,
              csv,
            });
          });
          actions.appendChild(csvBtn);
        }

        if (block.kind !== "formula" && !block.continuedFrom) {
          const reBtn = document.createElement("button");
          reBtn.type = "button";
          reBtn.className = "sip-pdf-bi-mini-btn";
          reBtn.textContent = busy ? "翻译中…" : zh ? "重译" : "翻译";
          reBtn.disabled = busy;
          reBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            this.requestTranslateSingle(block);
          });
          actions.appendChild(reBtn);
        }

        if (actions.childNodes.length) {
          card.appendChild(actions);
        }

        sec.appendChild(card);
      }

      body.appendChild(sec);
    }

    frag.appendChild(body);
    this.paneEl.replaceChildren(frag);
    this.paneEl.scrollTop = prevScroll;
  }
}
