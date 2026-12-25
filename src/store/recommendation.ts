/**
 * [INPUT]: sipApi 写入推荐事件。调用方传内容种类、来源编号和卡片展示的原句。
 * [OUTPUT]: savePreference 按内容和来源防重。原句优先于整篇摘要。recordRecommendationOpen 仅供成功打开后调用。
 * [POS]: 信息流、更多推荐与速览共用写入规则。视图自行判断回执所属批次。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal } from "nsh";
import { sipApi } from "../api/client";
import type { RecommendedItem } from "../types";

export type Preference = "more_like" | "not_interested";
export type Recommendation = Pick<RecommendedItem, "id" | "kind" | "title"> & {
  sourceId?: string;
  summary?: string | null;
  startQuote?: string | null;
};

const pending = signal(new Set<string>());
export const recommendationKey = (item: Pick<Recommendation, "kind" | "id">) => item.kind + ":" + item.id;
export const savingPreference = (item: Pick<Recommendation, "kind" | "id">) => pending().has(recommendationKey(item));

function behavior(item: Recommendation) {
  const quote = item.kind === "article" && item.startQuote?.trim();
  const excerpt = quote || item.summary?.trim().slice(0, 160);
  return {
    itemId: item.id,
    itemKind: item.kind,
    sourceId: item.sourceId?.trim() || "",
    metaText: [item.title, excerpt].filter(Boolean).join(" "),
  };
}

export function recordRecommendationOpen(item: Recommendation) {
  void sipApi.recordBehaviorEvent({ ...behavior(item), eventType:"open", value:1 }).catch(() => {});
}

export async function savePreference(item: Recommendation, action: Preference | "mute_source") {
  const payload = behavior(item);
  const mute = action === "mute_source";
  if (mute && !payload.sourceId) return "failed";
  const keys = [recommendationKey(item)];
  if (mute) keys.push("source:" + payload.sourceId);
  if (keys.some(key => pending().has(key))) return "busy";
  pending.update(current => new Set([...current, ...keys]));
  try {
    const result = await sipApi.recordBehaviorEvent({
      ...payload, eventType: mute ? "not_interested" : action, value: mute ? 2 : 1,
      metaText: mute ? "" : payload.metaText,
    });
    return result.ok ? "saved" : "failed";
  } catch {
    return "failed";
  } finally {
    pending.update(current => {
      const remaining = new Set(current);
      for (const key of keys) remaining.delete(key);
      return remaining;
    });
  }
}
