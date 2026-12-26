/**
 * [INPUT]: Node 测试宿主加载 PDF 布局、公式、引用与批注模块。
 * [OUTPUT]: 验证公式往返、段落拼接、表格导出、引用跳转与笔迹擦除。
 * [POS]: 用合成页隔离阅读引擎和桌面窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import {
  normalizePdfFormulaToTex,
  protectInlineMath,
  restoreInlineMath,
  renderFormulaBlockHtml,
} from "../book-engine/src/pdf-math.js";
import {
  extractTextCrossRefs,
  PdfXrefIndex,
} from "../book-engine/src/pdf-xrefs.js";
import {
  buildSmoothSvgPath,
  strokeHitByEraser,
  sanitizeMarkupState,
} from "../book-engine/src/pdf-markup.js";

// Stub browser-only pdfjs-dist Util so pure layout logic runs directly under Node
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "pdfjs-dist/legacy/build/pdf.mjs") {
      return {
        shortCircuit: true,
        url: "data:text/javascript,export const Util = { transform: (a, b) => b };",
      };
    }
    return nextResolve(specifier, context);
  },
});

const {
  isReferenceHeading,
  serializeTableCsv,
  annotateCrossPageContinuations,
} = await import("../book-engine/src/pdf-layout.js");

test("pdf-math: protect/restore inline math round-trip", () => {
  const src = "We compute $E = mc^2$ and $$\\sum_{i=1}^{n} x_i$$ for each batch.";
  const { masked, tokens } = protectInlineMath(src);
  assert.equal(tokens.length, 2);
  assert.ok(!masked.includes("mc^2"));
  assert.ok(masked.includes("[[MATH_0]]"));
  assert.ok(masked.includes("[[MATH_1]]"));
  const translated = "我们对每批数据计算 [[MATH_0]] 和 [[ MATH_1 ]] 。";
  const restored = restoreInlineMath(translated, tokens);
  assert.ok(restored.includes("$E = mc^2$"));
  assert.ok(restored.includes("$$\\sum_{i=1}^{n} x_i$$"));
});

test("pdf-math: normalize Unicode formula glyphs and render KaTeX MathML safely", () => {
  const tex = normalizePdfFormulaToTex("∑ α ≤ β → ∞");
  assert.ok(tex.includes("\\sum"));
  assert.ok(tex.includes("\\alpha"));
  assert.ok(tex.includes("\\leq"));
  assert.ok(tex.includes("\\to"));
  assert.ok(tex.includes("\\infty"));

  const html = renderFormulaBlockHtml("E = mc^2");
  assert.ok(html.includes("sip-pdf-formula-wrap"));
  assert.ok(html.includes("<math"));

  // Malformed TeX should never throw
  const bad = renderFormulaBlockHtml("\\frac{unclosed");
  assert.ok(bad.includes("sip-pdf-formula-wrap"));
});

test("pdf-layout: reference heading detection & cross-page continuation merge", () => {
  assert.equal(isReferenceHeading("References"), true);
  assert.equal(isReferenceHeading("7. REFERENCES"), true);
  assert.equal(isReferenceHeading("参考文献"), true);
  assert.equal(isReferenceHeading("Introduction"), false);

  const pageMap = new Map([
    [
      1,
      [
        {
          id: "p1-b1",
          page: 1,
          kind: "paragraph",
          text: "Self-attention dramatically improves paral-",
        },
      ],
    ],
    [
      2,
      [
        {
          id: "p2-b1",
          page: 2,
          kind: "paragraph",
          text: "lelization across modern accelerators.",
        },
        {
          id: "p2-b2",
          page: 2,
          kind: "title",
          text: "References",
        },
        {
          id: "p2-b3",
          page: 2,
          kind: "paragraph",
          text: "[1] Vaswani et al. Attention Is All You Need.",
        },
      ],
    ],
    [
      3,
      [
        {
          id: "p3-b1",
          page: 3,
          kind: "paragraph",
          text: "[2] Devlin et al. BERT.",
        },
      ],
    ],
  ]);

  annotateCrossPageContinuations(pageMap);

  const p1b1 = pageMap.get(1)[0];
  const p2b1 = pageMap.get(2)[0];
  assert.equal(p1b1.continuedTo, "p2-b1");
  assert.equal(p1b1.mergedText, "Self-attention dramatically improves parallelization across modern accelerators.");
  assert.equal(p2b1.continuedFrom, "p1-b1");
  assert.equal(p2b1.skipTranslate, true);

  assert.equal(pageMap.get(2)[1].skipTranslate, true);
  assert.equal(pageMap.get(2)[2].kind, "reference");
  assert.equal(pageMap.get(2)[2].skipTranslate, true);
  assert.equal(pageMap.get(3)[0].kind, "reference");
  assert.equal(pageMap.get(3)[0].skipTranslate, true);
});

test("pdf-layout: serializeTableCsv neutralizes spreadsheet formula injection", () => {
  const csv = serializeTableCsv([
    ["Model", "Formula", "Note"],
    ["A", "=SUM(A1:A2)", "ok, fine"],
    ["B", "+cmd|' /C calc'!A0", 'say "hi"'],
    ["C", "-1", "@evil"],
  ]);
  const lines = csv.split("\n");
  assert.equal(lines[0], "Model,Formula,Note");
  assert.equal(lines[1], 'A,\'=SUM(A1:A2),"ok, fine"');
  assert.equal(lines[2], 'B,\'+cmd|\' /C calc\'!A0,"say ""hi"""');
  assert.equal(lines[3], "C,'-1,'@evil");
});

test("pdf-xrefs: extracts cross-refs and resolves forward + reverse jumps", () => {
  const refs = extractTextCrossRefs("As shown in Fig. 3, Table 2, and Eq. (4) [12, 14-15].");
  assert.deepEqual(
    refs.map((r) => [r.kind, r.id]),
    [
      ["figure", "3"],
      ["table", "2"],
      ["equation", "4"],
      ["citation", "12"],
    ]
  );
  assert.deepEqual(refs[3].ids, ["12", "14", "15"]);

  const idx = new PdfXrefIndex();
  idx.indexPage(2, [
    { kind: "paragraph", text: "See Fig. 1 and [5] for details.", rect: null },
  ]);
  idx.indexPage(4, [
    { kind: "caption", text: "Fig. 1 Overview of the architecture.", rect: { x: 0.1, y: 0.2, width: 0.8, height: 0.1 } },
  ]);
  idx.indexPage(9, [
    { kind: "reference", text: "[5] Vaswani et al., NeurIPS 2017.", rect: null },
  ]);

  assert.equal(idx.resolveTarget({ kind: "figure", id: "1" })?.pageNum, 4);
  assert.equal(idx.resolveTarget({ kind: "citation", id: "5" })?.pageNum, 9);
  assert.deepEqual(idx.resolveBackrefs("5"), [2]);
});

test("pdf-markup: smooth SVG path, eraser hit test, and state sanitizer", () => {
  const path = buildSmoothSvgPath(
    [
      [0.1, 0.2],
      [0.3, 0.4],
      [0.5, 0.2],
    ],
    100,
    100
  );
  assert.ok(path.startsWith("M10 20Q30 40"));
  assert.ok(path.endsWith("L50 20"));

  const strokePts = [
    [0.1, 0.5],
    [0.5, 0.5],
  ];
  assert.equal(strokeHitByEraser(strokePts, { x: 0.3, y: 0.51 }, { x: 0.3, y: 0.49 }, 0.03), true);
  assert.equal(strokeHitByEraser(strokePts, { x: 0.3, y: 0.8 }, { x: 0.4, y: 0.8 }, 0.02), false);

  const clean = sanitizeMarkupState({
    strokes: [
      { id: "ok", page: 2, color: "#2878c8", width: 20, points: [[0.2, 1.5], [-0.1, 0.4]] },
      { id: "empty", page: 2, points: [] },
    ],
    textBoxes: [
      { id: "tb", page: 2, x: 0.3, y: 0.4, color: "invalid", fontSize: 50, text: "  笔记  " },
      { id: "blank", page: 2, text: "   " },
    ],
  });
  assert.equal(clean.strokes.length, 1);
  assert.equal(clean.strokes[0].width, 12);
  assert.deepEqual(clean.strokes[0].points, [
    [0.2, 1],
    [0, 0.4],
  ]);
  assert.equal(clean.textBoxes.length, 1);
  assert.equal(clean.textBoxes[0].fontSize, 28);
  assert.equal(clean.textBoxes[0].text, "笔记");
});
