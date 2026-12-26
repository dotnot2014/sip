/**
 * [INPUT]: PDF page shells and normalized [0..1] viewport coordinates from sip-book-engine.js
 * [OUTPUT]: exports buildSmoothSvgPath, pointToSegmentDist, strokeHitByEraser, sanitizeMarkupState, and PdfMarkupController (freehand SVG ink, inline text boxes, eraser, undo/redo, debounced persistence)
 * [POS]: Zero-modifier PDF markup engine inside book-engine/src/ (coordinates stay locked across zoom levels)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

const VALID_COLORS = ["#1D1D1D", "#D94B4B", "#2878C8", "#27845B"];
const MAX_STROKES = 2000;
const MAX_TEXT_BOXES = 500;
const MAX_POINTS_PER_STROKE = 2000;
const MAX_HISTORY = 100;

function round4(n) {
  return Math.round(Number(n) * 10000) / 10000;
}

function round1(n) {
  return Number.isFinite(n) ? Math.round(n * 10) / 10 : 0;
}

/**
 * Convert normalized [nx, ny] points into a smooth quadratic-Bezier SVG path string.
 */
export function buildSmoothSvgPath(points, width = 100, height = 100) {
  if (!Array.isArray(points) || !points.length) return "";
  const sx = Math.max(1, Number(width) || 100);
  const sy = Math.max(1, Number(height) || 100);
  const pts = points.map((p) => [p[0] * sx, p[1] * sy]);
  if (pts.length === 1) {
    return `M${round1(pts[0][0])} ${round1(pts[0][1])}l.01 0`;
  }
  let d = `M${round1(pts[0][0])} ${round1(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const midX = (pts[i][0] + pts[i + 1][0]) / 2;
    const midY = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${round1(pts[i][0])} ${round1(pts[i][1])} ${round1(midX)} ${round1(midY)}`;
  }
  const end = pts[pts.length - 1];
  return `${d}L${round1(end[0])} ${round1(end[1])}`;
}

export function pointToSegmentDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  const t = lenSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Fast normalized-coordinate hit test against an ink stroke polyline.
 */
export function strokeHitByEraser(strokePoints, a, b, radiusNorm = 0.02) {
  if (!Array.isArray(strokePoints) || !strokePoints.length) return false;
  const r = Math.max(0.002, Number(radiusNorm) || 0.02);
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of strokePoints) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (
    Math.max(a.x, b.x) + r < minX ||
    Math.min(a.x, b.x) - r > maxX ||
    Math.max(a.y, b.y) + r < minY ||
    Math.min(a.y, b.y) - r > maxY
  ) {
    return false;
  }
  for (let i = 0; i < strokePoints.length; i++) {
    const [px, py] = strokePoints[i];
    if (pointToSegmentDist(px, py, a.x, a.y, b.x, b.y) <= r) return true;
    if (i > 0) {
      const [qx, qy] = strokePoints[i - 1];
      if (pointToSegmentDist(a.x, a.y, qx, qy, px, py) <= r) return true;
      if (pointToSegmentDist(b.x, b.y, qx, qy, px, py) <= r) return true;
    }
  }
  return false;
}

function normalizeHexColor(value) {
  const s = String(value || "").trim().toUpperCase();
  if (/^#[0-9A-F]{6}$/.test(s)) return s;
  return VALID_COLORS[1];
}

export function sanitizeMarkupState(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const rawStrokes = Array.isArray(src.strokes) ? src.strokes : [];
  const rawBoxes = Array.isArray(src.textBoxes) ? src.textBoxes : [];

  const strokes = [];
  for (const st of rawStrokes) {
    if (strokes.length >= MAX_STROKES) break;
    if (!st || typeof st !== "object") continue;
    const page = Math.max(1, Math.floor(Number(st.page) || 0));
    const pts = Array.isArray(st.points)
      ? st.points
          .filter(
            (p) =>
              Array.isArray(p) &&
              p.length === 2 &&
              Number.isFinite(Number(p[0])) &&
              Number.isFinite(Number(p[1]))
          )
          .slice(0, MAX_POINTS_PER_STROKE)
          .map((p) => [
            round4(Math.max(0, Math.min(1, Number(p[0])))),
            round4(Math.max(0, Math.min(1, Number(p[1])))),
          ])
      : [];
    if (!pts.length) continue;
    const width = Math.max(1, Math.min(12, Number(st.width) || 3));
    strokes.push({
      id: String(st.id || `ink-${Date.now()}-${strokes.length}`),
      page,
      color: normalizeHexColor(st.color),
      width,
      points: pts,
    });
  }

  const textBoxes = [];
  for (const tb of rawBoxes) {
    if (textBoxes.length >= MAX_TEXT_BOXES) break;
    if (!tb || typeof tb !== "object") continue;
    const text = String(tb.text || "").trim().slice(0, 4000);
    if (!text) continue;
    const page = Math.max(1, Math.floor(Number(tb.page) || 0));
    const fontSize = Math.max(10, Math.min(28, Math.round(Number(tb.fontSize) || 14)));
    textBoxes.push({
      id: String(tb.id || `tb-${Date.now()}-${textBoxes.length}`),
      page,
      x: round4(Math.max(0, Math.min(0.95, Number(tb.x) || 0))),
      y: round4(Math.max(0, Math.min(0.95, Number(tb.y) || 0))),
      color: normalizeHexColor(tb.color),
      fontSize,
      text,
    });
  }

  return { strokes, textBoxes };
}

function cloneSnapshot(strokes, textBoxes) {
  return {
    strokes: strokes.map((s) => ({ ...s, points: s.points.map((p) => [p[0], p[1]]) })),
    textBoxes: textBoxes.map((t) => ({ ...t })),
  };
}

export class PdfMarkupController {
  constructor(engine, postToHost) {
    this.engine = engine;
    this.postToHost = postToHost;
    this.toolMode = "select"; // "select" | "region" | "ink" | "text" | "erase"
    this.color = VALID_COLORS[1];
    this.strokeWidth = 3;
    this.fontSize = 14;
    this.hidden = false;
    this.strokes = [];
    this.textBoxes = [];
    this.undoStack = [];
    this.redoStack = [];
    this.activeDraw = null;
    this.activeErase = null;
    this.editingTextId = null;
    this.saveTimer = null;
  }

  reset() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    this.toolMode = "select";
    this.hidden = false;
    this.strokes = [];
    this.textBoxes = [];
    this.undoStack = [];
    this.redoStack = [];
    this.activeDraw = null;
    this.activeErase = null;
    this.editingTextId = null;
    this.syncHostClasses();
  }

  loadState(raw) {
    const clean = sanitizeMarkupState(raw);
    this.strokes = clean.strokes;
    this.textBoxes = clean.textBoxes;
    this.undoStack = [];
    this.redoStack = [];
    this.editingTextId = null;
    this.renderAllVisiblePages();
    this.emitMeta();
  }

  setConfig(patch = {}) {
    const validModes = ["select", "region", "ink", "text", "erase"];
    if (patch.toolMode && validModes.includes(patch.toolMode)) {
      this.toolMode = patch.toolMode;
    }
    if (patch.color) this.color = normalizeHexColor(patch.color);
    if (patch.strokeWidth != null) {
      this.strokeWidth = Math.max(1, Math.min(12, Number(patch.strokeWidth) || 3));
    }
    if (patch.fontSize != null) {
      this.fontSize = Math.max(10, Math.min(28, Math.round(Number(patch.fontSize) || 14)));
    }
    if (typeof patch.hidden === "boolean") {
      this.hidden = patch.hidden;
    }
    this.syncHostClasses();
    this.renderAllVisiblePages();
  }

  syncHostClasses() {
    const host = document.getElementById("sip-pdf-host");
    if (!host) return;
    host.classList.remove(
      "sip-pdf-tool-region",
      "sip-pdf-tool-ink",
      "sip-pdf-tool-text",
      "sip-pdf-tool-erase"
    );
    if (this.toolMode !== "select") {
      host.classList.add(`sip-pdf-tool-${this.toolMode}`);
    }
  }

  pushHistory(prevSnapshot) {
    this.undoStack.push(prevSnapshot);
    if (this.undoStack.length > MAX_HISTORY) this.undoStack.shift();
    this.redoStack = [];
    this.emitMeta();
  }

  undo() {
    if (!this.undoStack.length) return false;
    const current = cloneSnapshot(this.strokes, this.textBoxes);
    const prev = this.undoStack.pop();
    this.redoStack.push(current);
    this.strokes = prev.strokes;
    this.textBoxes = prev.textBoxes;
    this.editingTextId = null;
    this.renderAllVisiblePages();
    this.scheduleSave();
    this.emitMeta();
    return true;
  }

  redo() {
    if (!this.redoStack.length) return false;
    const current = cloneSnapshot(this.strokes, this.textBoxes);
    const next = this.redoStack.pop();
    this.undoStack.push(current);
    this.strokes = next.strokes;
    this.textBoxes = next.textBoxes;
    this.editingTextId = null;
    this.renderAllVisiblePages();
    this.scheduleSave();
    this.emitMeta();
    return true;
  }

  emitMeta() {
    this.postToHost("pdfMarkupMeta", {
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      strokeCount: this.strokes.length,
      textBoxCount: this.textBoxes.length,
    });
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.postToHost("pdfMarkupSave", {
        strokes: this.strokes,
        textBoxes: this.textBoxes,
      });
    }, 250);
  }

  renderAllVisiblePages() {
    document.querySelectorAll(".sip-pdf-page-shell").forEach((shell) => {
      const p = Number(shell.getAttribute("data-pdf-page"));
      if (p) this.renderPage(shell, p);
    });
  }

  ensureLayer(shell, pageNum) {
    let layer = shell.querySelector(".sip-pdf-markup-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "sip-pdf-markup-layer";
      layer.setAttribute("data-markup-page", String(pageNum));
      shell.appendChild(layer);
    }
    return layer;
  }

  attachToPageShell(shell, pageNum) {
    const layer = this.ensureLayer(shell, pageNum);
    if (layer.dataset.bound === "1") return;
    layer.dataset.bound = "1";

    const getNorm = (ev) => {
      const r = shell.getBoundingClientRect();
      return {
        x: Math.max(0, Math.min(1, (ev.clientX - r.left) / Math.max(1, r.width))),
        y: Math.max(0, Math.min(1, (ev.clientY - r.top) / Math.max(1, r.height))),
        w: Math.max(1, r.width),
        h: Math.max(1, r.height),
      };
    };

    layer.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      if (this.toolMode === "ink") {
        ev.preventDefault();
        ev.stopPropagation();
        const pt = getNorm(ev);
        const before = cloneSnapshot(this.strokes, this.textBoxes);
        const stroke = {
          id: `ink-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          page: pageNum,
          color: this.color,
          width: this.strokeWidth,
          points: [[round4(pt.x), round4(pt.y)]],
        };
        this.activeDraw = { shell, pageNum, stroke, before, w: pt.w, h: pt.h };
        try {
          layer.setPointerCapture(ev.pointerId);
        } catch {}
        this.drawLivePreview();
        return;
      }

      if (this.toolMode === "erase") {
        ev.preventDefault();
        ev.stopPropagation();
        const pt = getNorm(ev);
        this.activeErase = {
          shell,
          pageNum,
          prev: { x: pt.x, y: pt.y },
          before: cloneSnapshot(this.strokes, this.textBoxes),
          changed: false,
          radius: Math.max(0.014, 14 / pt.w),
        };
        try {
          layer.setPointerCapture(ev.pointerId);
        } catch {}
        this.eraseBetween(this.activeErase.prev, { x: pt.x, y: pt.y });
        return;
      }

      if (this.toolMode === "text") {
        if (ev.target && ev.target.closest?.(".sip-pdf-textbox")) return;
        ev.preventDefault();
        ev.stopPropagation();
        const pt = getNorm(ev);
        const before = cloneSnapshot(this.strokes, this.textBoxes);
        const id = `tb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.textBoxes.push({
          id,
          page: pageNum,
          x: round4(Math.max(0.01, Math.min(0.75, pt.x))),
          y: round4(Math.max(0.01, Math.min(0.9, pt.y))),
          color: this.color,
          fontSize: this.fontSize,
          text: "",
        });
        this.pushHistory(before);
        this.editingTextId = id;
        this.renderPage(shell, pageNum);
      }
    });

    layer.addEventListener("pointermove", (ev) => {
      if (this.activeDraw && this.activeDraw.pageNum === pageNum) {
        const pt = getNorm(ev);
        const pts = this.activeDraw.stroke.points;
        const last = pts[pts.length - 1];
        if (Math.hypot((pt.x - last[0]) * pt.w, (pt.y - last[1]) * pt.h) >= 1.5) {
          if (pts.length < MAX_POINTS_PER_STROKE) {
            pts.push([round4(pt.x), round4(pt.y)]);
          }
          this.drawLivePreview();
        }
        return;
      }
      if (this.activeErase && this.activeErase.pageNum === pageNum) {
        const pt = getNorm(ev);
        const next = { x: pt.x, y: pt.y };
        this.eraseBetween(this.activeErase.prev, next);
        this.activeErase.prev = next;
      }
    });

    const finishPointer = () => {
      if (this.activeDraw && this.activeDraw.pageNum === pageNum) {
        const { stroke, before } = this.activeDraw;
        this.activeDraw = null;
        if (stroke.points.length) {
          this.pushHistory(before);
          this.strokes.push(stroke);
          this.scheduleSave();
          this.emitMeta();
        }
        this.renderPage(shell, pageNum);
      }
      if (this.activeErase && this.activeErase.pageNum === pageNum) {
        const { changed, before } = this.activeErase;
        this.activeErase = null;
        if (changed) {
          this.pushHistory(before);
          this.scheduleSave();
          this.emitMeta();
        }
      }
    };

    layer.addEventListener("pointerup", finishPointer);
    layer.addEventListener("pointercancel", finishPointer);
  }

  eraseBetween(a, b) {
    if (!this.activeErase) return;
    const { pageNum, radius, shell } = this.activeErase;
    const beforeLen = this.strokes.length;
    this.strokes = this.strokes.filter((st) => {
      if (st.page !== pageNum) return true;
      return !strokeHitByEraser(st.points, a, b, radius);
    });
    if (this.strokes.length !== beforeLen) {
      this.activeErase.changed = true;
      this.renderPage(shell, pageNum);
    }
  }

  drawLivePreview() {
    if (!this.activeDraw) return;
    const { shell, pageNum, stroke, w, h } = this.activeDraw;
    const layer = this.ensureLayer(shell, pageNum);
    let svg = layer.querySelector("svg.sip-pdf-ink-svg");
    if (!svg) {
      svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "sip-pdf-ink-svg");
      layer.prepend(svg);
    }
    svg.setAttribute("viewBox", `0 0 ${Math.round(w)} ${Math.round(h)}`);
    let preview = svg.querySelector("path[data-live='1']");
    if (!preview) {
      preview = document.createElementNS("http://www.w3.org/2000/svg", "path");
      preview.setAttribute("data-live", "1");
      preview.setAttribute("fill", "none");
      preview.setAttribute("stroke-linecap", "round");
      preview.setAttribute("stroke-linejoin", "round");
      svg.appendChild(preview);
    }
    preview.setAttribute("stroke", stroke.color);
    preview.setAttribute("stroke-width", String(stroke.width));
    preview.setAttribute("d", buildSmoothSvgPath(stroke.points, w, h));
  }

  renderPage(shell, pageNum) {
    const layer = this.ensureLayer(shell, pageNum);
    if (this.editingTextId && this.textBoxes.some((t) => t.id === this.editingTextId && t.page === pageNum)) {
      // Keep active textarea mounted to avoid dropping focus/IME composition
      const hasInput = layer.querySelector(`textarea[data-tb-input="${this.editingTextId}"]`);
      if (hasInput) return;
    }

    const r = shell.getBoundingClientRect();
    const w = Math.max(1, r.width || parseFloat(shell.style.width) || 612);
    const h = Math.max(1, r.height || parseFloat(shell.style.height) || 792);

    layer.replaceChildren();
    if (this.hidden) return;

    // 1. Vector Ink Strokes SVG
    const pageStrokes = this.strokes.filter((s) => s.page === pageNum);
    if (pageStrokes.length > 0) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("class", "sip-pdf-ink-svg");
      svg.setAttribute("viewBox", `0 0 ${Math.round(w)} ${Math.round(h)}`);
      for (const st of pageStrokes) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", buildSmoothSvgPath(st.points, w, h));
        path.setAttribute("fill", "none");
        path.setAttribute("stroke", st.color);
        path.setAttribute("stroke-width", String(st.width));
        path.setAttribute("stroke-linecap", "round");
        path.setAttribute("stroke-linejoin", "round");
        svg.appendChild(path);
      }
      layer.appendChild(svg);
    }

    // 2. Typed Text Boxes
    const pageBoxes = this.textBoxes.filter((t) => t.page === pageNum);
    for (const tb of pageBoxes) {
      const box = document.createElement("div");
      box.className = "sip-pdf-textbox";
      box.setAttribute("data-tb-id", tb.id);
      box.style.left = `${tb.x * 100}%`;
      box.style.top = `${tb.y * 100}%`;
      box.style.color = tb.color;
      box.style.fontSize = `${tb.fontSize}px`;

      if (this.editingTextId === tb.id) {
        box.classList.add("sip-pdf-textbox-editing");
        const ta = document.createElement("textarea");
        ta.className = "sip-pdf-textbox-input";
        ta.setAttribute("data-tb-input", tb.id);
        ta.value = tb.text;
        ta.placeholder = "输入批注文字（失焦或 ⌘+Enter 保存）";
        ta.style.color = tb.color;
        ta.style.fontSize = `${tb.fontSize}px`;
        const commit = () => {
          const val = ta.value.trim();
          this.editingTextId = null;
          if (!val) {
            this.textBoxes = this.textBoxes.filter((item) => item.id !== tb.id);
          } else {
            tb.text = val;
          }
          this.scheduleSave();
          this.emitMeta();
          this.renderPage(shell, pageNum);
        };
        ta.addEventListener("blur", commit);
        ta.addEventListener("keydown", (e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            ta.blur();
          } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            ta.blur();
          }
        });
        box.appendChild(ta);
        layer.appendChild(box);
        setTimeout(() => {
          ta.focus();
          ta.selectionStart = ta.selectionEnd = ta.value.length;
        }, 0);
        continue;
      }

      const content = document.createElement("div");
      content.className = "sip-pdf-textbox-text";
      content.textContent = tb.text;
      box.appendChild(content);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "sip-pdf-textbox-del";
      delBtn.textContent = "×";
      delBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const before = cloneSnapshot(this.strokes, this.textBoxes);
        this.textBoxes = this.textBoxes.filter((item) => item.id !== tb.id);
        this.pushHistory(before);
        this.scheduleSave();
        this.renderPage(shell, pageNum);
      });
      box.appendChild(delBtn);

      box.addEventListener("click", (e) => {
        if (this.toolMode === "erase") {
          e.stopPropagation();
          const before = cloneSnapshot(this.strokes, this.textBoxes);
          this.textBoxes = this.textBoxes.filter((item) => item.id !== tb.id);
          this.pushHistory(before);
          this.scheduleSave();
          this.renderPage(shell, pageNum);
          return;
        }
        if (this.toolMode === "text") {
          e.stopPropagation();
          this.editingTextId = tb.id;
          this.renderPage(shell, pageNum);
        }
      });

      box.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        this.editingTextId = tb.id;
        this.renderPage(shell, pageNum);
      });

      // Drag to reposition
      box.addEventListener("pointerdown", (e) => {
        if (e.button !== 0 || e.target === delBtn || this.toolMode === "erase" || this.toolMode === "ink") return;
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = tb.x;
        const origY = tb.y;
        const shellRect = shell.getBoundingClientRect();
        let moved = false;
        const before = cloneSnapshot(this.strokes, this.textBoxes);
        const onMove = (me) => {
          const dx = me.clientX - startX;
          const dy = me.clientY - startY;
          if (Math.hypot(dx, dy) > 3) moved = true;
          if (!moved) return;
          tb.x = round4(Math.max(0.01, Math.min(0.92, origX + dx / Math.max(1, shellRect.width))));
          tb.y = round4(Math.max(0.01, Math.min(0.94, origY + dy / Math.max(1, shellRect.height))));
          box.style.left = `${tb.x * 100}%`;
          box.style.top = `${tb.y * 100}%`;
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (moved) {
            this.pushHistory(before);
            this.scheduleSave();
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      });

      layer.appendChild(box);
    }
  }
}
