/**
 * [INPUT]: TextView.plainText 的 UTF-16 文本和已保存的划线。
 * [OUTPUT]: 返回能交给原生 revealRange 的真实段落范围。
 * [POS]: 浏览器选区和助理回看复用阅读器的多级划线匹配。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { anchorHighlight, contentVersionDigest, normalizeText, type AnchorableHighlight } from "./highlightAnchor";

export function passageRange(raw: string, item: AnchorableHighlight) {
  const normal = normalizeText(raw);
  if (!normal || !item.quoteOrig.trim()) return null;
  const hit = anchorHighlight(normal, contentVersionDigest(normal), item);
  if (hit.orphaned) return null;
  if (normal === raw) return { start: hit.start, end: hit.end };
  // Markdown 会引入双换行、缩进和制表符。按词段换算，不为每个字符分配数组。
  const words = /\S+/g;
  let normalizedStart = 0;
  let start = -1;
  for (let m = words.exec(raw); m; m = words.exec(raw)) {
    const normalizedEnd = normalizedStart + m[0].length;
    if (start < 0 && hit.start < normalizedEnd) start = m.index + Math.max(0, hit.start - normalizedStart);
    if (hit.end <= normalizedEnd && start >= 0) {
      const end = m.index + hit.end - normalizedStart;
      return end > start ? { start, end } : null;
    }
    normalizedStart = normalizedEnd + 1;
  }
  return null;
}
