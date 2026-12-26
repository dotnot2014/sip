/**
 * [INPUT]: sipApi 读取本机图鉴与写入回执。六张 PNG 对应原生端固定编号。
 * [OUTPUT]: 提供应用标志、解锁进度、启动恢复、选择操作和新图标提示队列。
 * [POS]: 设置图鉴和各窗口标志共享同一选择。串行化启动与切换。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import { onIconActivity, sipApi, type IconShelf, type AppIconId } from "../api/client";
import orange from "../../assets/sip-logo.png";
import classic from "../../assets/app-icons/classic.png";
import apricot from "../../assets/app-icons/apricot.png";
import porcelain from "../../assets/app-icons/porcelain.png";
import straw from "../../assets/app-icons/straw.png";
import blocks from "../../assets/app-icons/blocks.png";

export const marks = { orange, classic, apricot, porcelain, straw, blocks };
export const iconIds = Object.keys(marks) as AppIconId[];
export const activeIcon = signal<AppIconId>("orange");
export const activeMark = () => marks[activeIcon()];
export const shelf = signal<IconShelf | null>(null);
export const pendingIcon = signal(false);
export const iconFailed = signal(false);

export type RewardId = Exclude<AppIconId, "orange" | "classic">;
function isReward(id: AppIconId): id is RewardId {
  return id !== "orange" && id !== "classic" && iconIds.includes(id);
}
export const iconRewards = signal<RewardId[]>([]);
export function dismissIconReward(id: AppIconId) {
  iconRewards.update(ids => ids.filter(key => key !== id));
}

// 短时间内多次落库只查一次。新图标只取原生端本次刚点亮的集合。
let timer: ReturnType<typeof setTimeout> | undefined;
export function scheduleIconCheck() {
  if (timer !== undefined || shelf()?.items.every(item => item.unlocked)) return;
  timer = setTimeout(() => {
    timer = undefined;
    void updateIcons("collection", true);
  }, 350);
}

export function listenForIconRewards() {
  const stop = onIconActivity(scheduleIconCheck);
  return () => {
    stop();
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
}

let writes = Promise.resolve();
let manual = 0;
export function updateIcons(action: "restore" | "collection" | AppIconId, quiet = false) {
  if (!quiet) {
    manual++;
    pendingIcon.set(true);
    iconFailed.set(false);
  }
  const task = writes.then(async () => {
    const result = await sipApi.appIcons(action);
    if (!iconIds.includes(result.selected)) throw new Error("Unknown app icon");
    activeIcon.set(result.selected);
    if (action === "restore") {
      scheduleIconCheck();
      return;
    }
    shelf.set(result);
    // 用户手动选中的款式从队列移除，其他同时获得的款式依次展示。
    if (result.newly.length || iconRewards().some(id => id === result.selected)) {
      iconRewards.update(ids => [...new Set([...ids, ...result.newly])]
        .filter((id): id is RewardId => id !== result.selected && isReward(id)));
    }
  });
  writes = task.catch(() => {
    if (!quiet && manual === 1) iconFailed.set(true);
  }).finally(() => {
    if (!quiet && --manual === 0) pendingIcon.set(false);
  });
  return writes;
}
