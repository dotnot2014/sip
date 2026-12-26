/**
 * [INPUT]: 网页键盘事件与用户三连击偏好（默认关闭）。
 * [OUTPUT]: 识别单手三连击快捷操作（默认 ttt 译选区/双语、bbb 伴读、sss 剪藏、hhh 生词高亮，避开乔木剪藏 a/e/q/i），支持单键校验与自定义，严格排除输入框、IME 组合态与排除站点。
 * [POS]: 吸收自乔木剪藏 triple-key.ts。仅在用户显式启用后运行，不往 manifest.commands 塞第 5 个默认快捷键。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export const TRIPLE_KEY_WINDOW_MS = 600;

export type TripleCommand = "bilingual" | "companion" | "clip" | "vocab";
export type TripleKeyMap = Record<TripleCommand, string>;

export const TRIPLE_COMMANDS: TripleCommand[] = ["bilingual", "companion", "clip", "vocab"];
export const DEFAULT_TRIPLE_KEY_MAP: TripleKeyMap = {
  bilingual: "t",
  companion: "b",
  clip: "s",
  vocab: "h",
};

export function validateTripleKeyMap(
  raw: Record<TripleCommand, string>,
): { ok: true; map: TripleKeyMap } | { ok: false; error: string } {
  const map: TripleKeyMap = { bilingual: "", companion: "", clip: "", vocab: "" };
  const used = new Map<string, TripleCommand>();
  for (const cmd of TRIPLE_COMMANDS) {
    const val = String(raw[cmd] ?? "").trim().toLowerCase();
    if (!val) {
      map[cmd] = "";
      continue;
    }
    if (!/^[a-z0-9]$/.test(val)) {
      return { ok: false, error: "每个动作只能填写一个英文字母或数字，留空表示关闭。" };
    }
    if (used.has(val)) {
      return { ok: false, error: `按键「${val}」已被其他动作占用，请换一个字符或留空。` };
    }
    used.set(val, cmd);
    map[cmd] = val;
  }
  return { ok: true, map };
}

export function normalizeTripleKeyMap(
  raw?: Partial<Record<TripleCommand, unknown>> | null,
): TripleKeyMap {
  const result: TripleKeyMap = { bilingual: "", companion: "", clip: "", vocab: "" };
  const used = new Set<string>();
  for (const cmd of TRIPLE_COMMANDS) {
    const val =
      raw && cmd in raw ? String(raw[cmd] ?? "").trim().toLowerCase() : DEFAULT_TRIPLE_KEY_MAP[cmd];
    if (/^[a-z0-9]$/.test(val) && !used.has(val)) {
      result[cmd] = val;
      used.add(val);
    }
  }
  return result;
}

export function commandForTripleKey(map: TripleKeyMap, key: string): TripleCommand | undefined {
  const k = (key || "").toLowerCase();
  return TRIPLE_COMMANDS.find((cmd) => map[cmd] && map[cmd] === k);
}

export function isEditableKeyTarget(event: {
  target?: EventTarget | null;
  composedPath?: () => EventTarget[];
}): boolean {
  const target = ((event.composedPath?.()[0] ?? event.target) as HTMLElement | null) ?? null;
  if (!target || !target.tagName) return false;
  if (target.isContentEditable) return true;
  if (["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName.toUpperCase())) return true;
  if (target.getAttribute?.("role") === "textbox") return true;
  if (target.closest?.("dialog[open], [contenteditable='true'], [contenteditable='']")) return true;
  return false;
}

export function createTripleKeyMatcher(
  getMap: () => TripleKeyMap,
  isEnabled: () => boolean,
  onCommand: (cmd: TripleCommand) => void,
  nowFn: () => number = Date.now,
) {
  let lastKey = "";
  let count = 0;
  let lastAt = 0;

  return (event: {
    key: string;
    repeat?: boolean;
    isComposing?: boolean;
    metaKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    target?: EventTarget | null;
    composedPath?: () => EventTarget[];
  }): TripleCommand | undefined => {
    const key = (event.key || "").toLowerCase();
    const map = getMap();
    const cmd = commandForTripleKey(map, key);
    if (
      !isEnabled() ||
      !cmd ||
      event.repeat ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      isEditableKeyTarget(event)
    ) {
      lastKey = "";
      count = 0;
      return undefined;
    }
    const now = nowFn();
    count = key === lastKey && now - lastAt <= TRIPLE_KEY_WINDOW_MS ? count + 1 : 1;
    lastKey = key;
    lastAt = now;
    if (count === 3) {
      count = 0;
      lastKey = "";
      onCommand(cmd);
      return cmd;
    }
    return undefined;
  };
}

export function attachTripleKeyListener(
  getMap: () => TripleKeyMap,
  isEnabled: () => boolean,
  onCommand: (cmd: TripleCommand) => void,
): () => void {
  const matcher = createTripleKeyMatcher(getMap, isEnabled, onCommand);
  const handler = (ev: KeyboardEvent) => {
    matcher(ev);
  };
  document.addEventListener("keydown", handler, true);
  return () => document.removeEventListener("keydown", handler, true);
}
