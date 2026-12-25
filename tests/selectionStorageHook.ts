/**
 * [INPUT]: Storage from "nsh"（在 src/store/selection.ts 加载前执行）。
 * [OUTPUT]: 提供划线记忆色读回挂起/释放与单次写入失败注入，供 Selection.test.tsx 验证持久化竞态与同色重试。
 * [POS]: 仅被 tests/Selection.tsx 首位导入，不影响生产代码。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Storage } from "nsh";

const HIGHLIGHT_COLOR_KEY = "reading.selection.highlightColor";
const rawGet = Storage.getItem.bind(Storage);
const rawSet = Storage.setItem.bind(Storage);

let pendingReadResolve: (() => void) | null = null;
let failNextHighlightWrite = false;

export function releaseHighlightRead() {
  pendingReadResolve?.();
  pendingReadResolve = null;
}

export function armFailNextHighlightWrite() {
  failNextHighlightWrite = true;
}

Storage.getItem = async (key: string) => {
  if (key === HIGHLIGHT_COLOR_KEY) {
    const delayed = await rawGet("fixture.delayHighlightRead");
    const val = await rawGet(key);
    if (delayed === "1") {
      await new Promise<void>((resolve) => {
        pendingReadResolve = resolve;
      });
    }
    return val;
  }
  return rawGet(key);
};

Storage.setItem = async (key: string, value: string) => {
  if (key === HIGHLIGHT_COLOR_KEY && failNextHighlightWrite) {
    failNextHighlightWrite = false;
    throw new Error("simulated highlight color write error");
  }
  return rawSet(key, value);
};
