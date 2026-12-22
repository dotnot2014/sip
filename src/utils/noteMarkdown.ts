/**
 * [INPUT]: Raw highlight or annotation note string persisted in SQLite.
 * [OUTPUT]: exports normalizeNoteMarkdown for display-time Markdown cleanup without mutating stored text.
 * [POS]: Shared helper consumed by MarkdownNoteView across book, article, shelf, and highlights views.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

/**
 * Display-time normalization for user/AI-authored highlight notes:
 * - Normalizes CRLF/CR line endings to LF.
 * - Converts leading Unicode bullet lines (`• `) outside fenced code blocks
 *   into standard Markdown list items (`- `) so nested/pasted bullets get proper hanging indents.
 * Never mutates the stored note string.
 */
export function normalizeNoteMarkdown(raw: string): string {
  if (!raw) return "";
  const lines = raw.replace(/\r\n?/g, "\n").split("\n");
  let fenceChar: "`" | "~" | null = null;
  let fenceLen = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^[ \t]*(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      const ch = marker[0] as "`" | "~";
      if (!fenceChar) {
        fenceChar = ch;
        fenceLen = marker.length;
      } else if (ch === fenceChar && marker.length >= fenceLen && /^[ \t]*$/.test(line.slice(fenceMatch[0].length))) {
        fenceChar = null;
        fenceLen = 0;
      }
      continue;
    }
    if (!fenceChar) {
      lines[i] = line.replace(/^([ \t]*)•[ \t]+(.*)$/, "$1- $2");
    }
  }

  return lines.join("\n");
}
