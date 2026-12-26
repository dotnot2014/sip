/**
 * [INPUT]: depends on katex (offline MathML output, zero extra font files)
 * [OUTPUT]: exports normalizePdfFormulaToTex, protectInlineMath, restoreInlineMath, renderRichMathFragment, renderFormulaBlockHtml
 * [POS]: Offline KaTeX math protection and MathML rendering module inside book-engine/src/
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import katex from "katex";

const UNICODE_TO_TEX = [
  ["∑", "\\sum "],
  ["∏", "\\prod "],
  ["∫", "\\int "],
  ["∂", "\\partial "],
  ["∇", "\\nabla "],
  ["≈", "\\approx "],
  ["≠", "\\neq "],
  ["≤", "\\leq "],
  ["≥", "\\geq "],
  ["±", "\\pm "],
  ["×", "\\times "],
  ["÷", "\\div "],
  ["·", "\\cdot "],
  ["∞", "\\infty "],
  ["√", "\\sqrt{}"],
  ["∈", "\\in "],
  ["∉", "\\notin "],
  ["⊂", "\\subset "],
  ["⊃", "\\supset "],
  ["∪", "\\cup "],
  ["∩", "\\cap "],
  ["→", "\\to "],
  ["←", "\\leftarrow "],
  ["⇒", "\\Rightarrow "],
  ["⇔", "\\Leftrightarrow "],
  ["∀", "\\forall "],
  ["∃", "\\exists "],
  ["α", "\\alpha "],
  ["β", "\\beta "],
  ["γ", "\\gamma "],
  ["δ", "\\delta "],
  ["ε", "\\varepsilon "],
  ["ζ", "\\zeta "],
  ["η", "\\eta "],
  ["θ", "\\theta "],
  ["λ", "\\lambda "],
  ["μ", "\\mu "],
  ["ν", "\\nu "],
  ["ξ", "\\xi "],
  ["π", "\\pi "],
  ["ρ", "\\rho "],
  ["σ", "\\sigma "],
  ["τ", "\\tau "],
  ["υ", "\\upsilon "],
  ["φ", "\\phi "],
  ["χ", "\\chi "],
  ["ψ", "\\psi "],
  ["ω", "\\omega "],
  ["Δ", "\\Delta "],
  ["Σ", "\\Sigma "],
  ["Π", "\\Pi "],
  ["Ω", "\\Omega "],
  ["Θ", "\\Theta "],
  ["Φ", "\\Phi "],
  ["Ψ", "\\Psi "],
  ["Λ", "\\Lambda "],
  ["−", "-"],
];

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderKatexMathml(tex, displayMode = false) {
  try {
    return katex.renderToString(tex, {
      output: "mathml",
      displayMode,
      throwOnError: false,
      strict: false,
      trust: false,
    });
  } catch {
    return `<span class="sip-pdf-math-fallback">${escapeHtml(tex)}</span>`;
  }
}

/**
 * Convert raw PDF-extracted Unicode formula glyphs into TeX when input does not already contain LaTeX commands.
 */
export function normalizePdfFormulaToTex(raw) {
  let out = String(raw || "").trim();
  if (!out) return "";
  // Strip wrapping display delimiters if caller supplied them
  if (out.startsWith("$$") && out.endsWith("$$") && out.length > 4) {
    out = out.slice(2, -2).trim();
  } else if (out.startsWith("\\[") && out.endsWith("\\]") && out.length > 4) {
    out = out.slice(2, -2).trim();
  }
  const alreadyLatex = /\\[a-zA-Z]{2,}/.test(out);
  if (!alreadyLatex) {
    for (const [uni, tex] of UNICODE_TO_TEX) {
      if (out.includes(uni)) out = out.split(uni).join(tex);
    }
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

const MATH_SEGMENT_RE =
  /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|(?<![\\$])\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d))/g;

/**
 * Replace inline/display math tokens with stable placeholders so translation engines preserve formulas intact.
 */
export function protectInlineMath(text) {
  const input = String(text || "");
  const tokens = [];
  const masked = input.replace(MATH_SEGMENT_RE, (match) => {
    const idx = tokens.length;
    tokens.push(match);
    return `[[MATH_${idx}]]`;
  });
  return { masked, tokens };
}

/**
 * Restore placeholders created by protectInlineMath(). Tolerates minor spacing/bracket shifts from LLMs.
 */
export function restoreInlineMath(text, tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return String(text || "");
  return String(text || "").replace(/\[\[\s*MATH_(\d+)\s*\]\]/gi, (m, idxStr) => {
    const idx = Number(idxStr);
    return Number.isInteger(idx) && idx >= 0 && idx < tokens.length ? tokens[idx] : m;
  });
}

function unwrapMathToken(token) {
  if (token.startsWith("$$") && token.endsWith("$$")) {
    return { tex: token.slice(2, -2).trim(), display: true };
  }
  if (token.startsWith("\\[") && token.endsWith("\\]")) {
    return { tex: token.slice(2, -2).trim(), display: true };
  }
  if (token.startsWith("\\(") && token.endsWith("\\)")) {
    return { tex: token.slice(2, -2).trim(), display: false };
  }
  if (token.startsWith("$") && token.endsWith("$")) {
    return { tex: token.slice(1, -1).trim(), display: false };
  }
  return { tex: token, display: false };
}

/**
 * Build a safe DocumentFragment rendering inline/display math via KaTeX MathML while keeping plain text XSS-safe.
 */
export function renderRichMathFragment(text) {
  const frag = document.createDocumentFragment();
  const input = String(text || "");
  if (!input) return frag;

  let lastIndex = 0;
  MATH_SEGMENT_RE.lastIndex = 0;
  let match;
  while ((match = MATH_SEGMENT_RE.exec(input)) !== null) {
    if (match.index > lastIndex) {
      frag.appendChild(document.createTextNode(input.slice(lastIndex, match.index)));
    }
    const { tex, display } = unwrapMathToken(match[0]);
    const span = document.createElement(display ? "div" : "span");
    span.className = display ? "sip-pdf-formula-wrap" : "sip-pdf-inline-math";
    span.innerHTML = renderKatexMathml(normalizePdfFormulaToTex(tex), display);
    frag.appendChild(span);
    lastIndex = match.index + match[0].length;
  }
  if (lastIndex < input.length) {
    frag.appendChild(document.createTextNode(input.slice(lastIndex)));
  }
  return frag;
}

/**
 * Render a standalone display formula block as safe HTML wrapped in `.sip-pdf-formula-wrap`.
 */
export function renderFormulaBlockHtml(rawOrTex) {
  const tex = normalizePdfFormulaToTex(rawOrTex);
  if (!tex) return "";
  const rendered = renderKatexMathml(tex, true);
  return `<div class="sip-pdf-formula-wrap" data-raw-tex="${escapeHtml(tex)}">${rendered}</div>`;
}
