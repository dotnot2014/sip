/**
 * [INPUT]: recommendation 写入速览偏好。sipApi 提供简报、换篇与进度写入。ForYouView 决定本次会话寿命。
 * [OUTPUT]: 反馈状态保留到换期或重新编排。精编失败时独立补译。换篇后补译新文章。createBriefingSession 按期次隔离异步响应，保存列表位置和读取状态。
 * [POS]: 简报面板和原位阅读器共用。切换期次后，旧请求不能覆盖新一期。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, signal } from "nsh";
import { savePreference, type Preference } from "./recommendation";
import { sipApi } from "../api/client";
import type { ForYouReadingTarget } from "./navigation";
import type { BriefingDeepItem, BriefingQuickItem, DailyBriefingPayload } from "../types";
import { t } from "../utils/i18n";
import { notify, prepareToday } from "./appStore";

type Item = BriefingDeepItem | BriefingQuickItem;
const idsOf = (item: Item) => "articleIds" in item && item.articleIds.length ? item.articleIds : [item.id];
export type BriefingSession = ReturnType<typeof createBriefingSession>;

export function createBriefingSession() {
  const issue = signal<DailyBriefingPayload | null>(null);
  const loading = signal(false);
  const upgrading = signal(false);
  const translating = signal(false);
  const error = signal("");
  const replacing = signal<string | null>(null);
  const pending = signal(new Set<string>());
  const preferences = signal(new Map<string, Preference>());
  const briefMode = signal<"scan" | "detail">("detail");
  const unreadOnly = signal(false);
  const readingOrder = signal<ForYouReadingTarget[]>([]);
  const expandedIds = signal<Record<string, boolean>>({});
  let seq = 0;
  let edited = false;
  let recheckSelection = false;
  let offset = 0;
  let dismissed: string[] = [];
  let requestedDate: string | undefined;
  let closed = false;
  cleanup(() => { ++seq; closed = true; });

  const groups = computed(() => {
    const groups: { group: string; items: { item: BriefingQuickItem; index:number }[] }[] = [];
    const map = new Map<string, Array<{ item: BriefingQuickItem; index: number }>>();
    const filterUnread = unreadOnly();
    for (const item of issue()?.briefs ?? []) {
      if (filterUnread && item.isRead) continue;
      const key = item.group || "今日动态";
      if (!map.has(key)) {
        const arr: Array<{ item: BriefingQuickItem; index: number }> = [];
        map.set(key, arr);
        groups.push({ group: key, items: arr });
      }
      map.get(key)!.push({ item, index: 0 });
    }
    // 目录和下一篇遵守同一分组顺序。
    let seq = 0;
    for (const g of groups) {
      for (const entry of g.items) {
        seq += 1;
        entry.index = seq;
      }
    }
    return groups;
  });

  async function prefer(item: BriefingQuickItem, action: Preference) {
    if (!issue()?.briefs.some(b => b.id === item.id) || preferences().get(item.id) === action) return;
    keepIssue();
    const request = seq;
    // sources 是展示名。速览未携带来源编号，交给后端按文章查找。
    const result = await savePreference({
      id:item.id, kind:"article", title:item.headline, summary:item.summary,
    }, action);
    if (closed || request !== seq) return;
    if (result === "failed") notify(t("briefing.savedMuteError"), "error");
    if (result !== "saved") return;
    preferences.update(previous => new Map(previous).set(item.id, action));
    notify(action === "more_like" ? "已记住你的偏好，将推荐更多类似内容" : "已记录偏好，以后会减少这类推荐");
  }

  function order(target: ForYouReadingTarget) : ForYouReadingTarget[] {
    const cur = issue();
    if (!cur) return [];
    if (target.kind === "deep") {
      return cur.deepReads.map((d) => ({
        kind: "deep" as const,
        id: d.id,
        title: d.title,
        badge: d.tag || d.slotNote || "必精读",
      }));
    }
    if (target.kind === "hot") {
      return (cur.hotNews ?? []).map((h) => ({
        kind: "hot" as const,
        id: h.id,
        title: h.headline,
        badge: "24 小时热点",
      }));
    }
    const visible = groups().flatMap(group=>group.items.map(entry=>entry.item));
    const briefs = visible.some(b=>b.id===target.id) ? visible : cur.briefs;
    return briefs.map((b) => ({
      kind: "brief" as const,
      id: b.id,
      title: b.headline,
      badge: b.group || "速览展开",
    }));
  }

  function isArchive() {
    const current = issue();
    const dates = current?.availableDates;
    return Boolean(current && dates?.length && current.date < dates[dates.length-1]);
  }
  function keepIssue() {
    // 用户已开始阅读。后台精编留到下一次进入。
    edited = true;
  }
  function rememberPosition(y: number) {
    offset = Math.max(0, y);
    if (offset > 16) keepIssue();
  }
  // 滚动、标记已读或换篇之后，只接纳同一篇卡片的中文。保留当前顺序、原题与进度。
  function acceptTranslation(next: DailyBriefingPayload) {
    const cur = issue();
    if (!cur || cur.date !== next.date) return;
    const fill = (old: string, zh?: string) =>
      zh && /[一-鿿]/.test(zh) && !/[一-鿿]/.test(old) ? zh : old;
    const deepReads = cur.deepReads.map(d => {
      const match = next.deepReads.find(n => n.id === d.id);
      if (!match) return d;
      const title = fill(d.title, match.title);
      return {...d, title, titleOrig:d.titleOrig || (title !== d.title ? match.titleOrig || d.title : undefined),
        hook:fill(d.hook, match.hook), why:fill(d.why, match.why)};
    });
    const briefs = cur.briefs.map(b => {
      const match = next.briefs.find(n => n.id === b.id && n.articleIds.join("\n") === b.articleIds.join("\n"));
      if (!match) return b;
      const headline = fill(b.headline, match.headline);
      return {...b, headline, headlineOrig:b.headlineOrig || (headline !== b.headline ? match.headlineOrig || b.headline : undefined),
        summary:fill(b.summary, match.summary)};
    });
    const hotNews = cur.hotNews?.map(h => {
      const match = next.hotNews?.find(n => n.id === h.id);
      if (!match) return h;
      const headline = fill(h.headline, match.headline);
      return {...h,headline,headlineOrig:h.headlineOrig || (headline !== h.headline ? match.headlineOrig || h.headline : undefined)};
    });
    const fields = [...deepReads.flatMap(d=>[d.title,d.hook,d.why]), ...briefs.flatMap(b=>[b.headline,b.summary]),
      ...(hotNews ?? []).map(h=>h.headline)];
    const missingTranslations = fields.filter(s=>s && !/[一-鿿]/.test(s) && /\p{L}/u.test(s)).length;
    issue.set({...cur,deepReads,briefs,hotNews,aiError:next.aiError,missingTranslations});
  }

  async function translateMissing() {
    const date = issue()?.date;
    if (!date || translating() || !issue()?.missingTranslations) return;
    const request = seq;
    translating.set(true);
    try {
      const next = await sipApi.getDailyBriefing({ date, useAi:false });
      if (request === seq) acceptTranslation(next);
    } catch {
      // 保留原文与补译入口，不打断阅读。
    } finally {
      if (request === seq) {
        translating.set(false);
        // 旧请求不包含刚换入的文章。换篇只追加一批，失败不循环重试。
        if (recheckSelection) {
          recheckSelection = false;
          void translateMissing();
        }
      }
    }
  }
  async function load(force = false, targetDate?: string | null) {
    if (force && loading()) return;
    const request = ++seq;
    if (targetDate !== undefined) requestedDate = targetDate || undefined;
    const date = requestedDate;
    upgrading.set(false);
    translating.set(false);
    recheckSelection = false;
    error.set("");
    loading.set(true);
    try {
      const result = await sipApi.getDailyBriefing({ force, useAi:force, date, deferTranslation: !force });
      if (request !== seq) return;
      if (result.date !== issue()?.date || force) {
        offset = 0;
        dismissed = [];
        preferences.set(new Map());
        expandedIds.set({});
        unreadOnly.set(false);
      }
      edited = false;
      issue.set(result);
      const empty = !result.deepReads.length && !result.briefs.length;
      const background = !force && !isArchive() && !result.generatedByAi;
      loading.set(empty && background);
      if (force) {
        notify(result.generatedByAi ? "已用 AI 重新编排今日细品" : "已为你重新编排今日细品");
      } else if (background) {
        upgrading.set(true);
        try {
          const next = await prepareToday();
          if (request !== seq || next.date !== result.date) return;
          if (!edited && (empty || next.generatedByAi) && (next.deepReads.length || next.briefs.length)) {
            issue.set(next);
          } else {
            acceptTranslation(next);
          }
        } catch {
          if (request !== seq) return;
          if (empty) error.set(t("briefing.edError"));
          else void translateMissing();
        } finally {
          if (request === seq) {
            loading.set(false);
            upgrading.set(false);
          }
        }
      } else if (!force && result.missingTranslations) {
        void translateMissing();
      }
    } catch (e) {
      if (request !== seq) return;
      loading.set(false);
      if (issue()?.deepReads.length || issue()?.briefs.length) {
        requestedDate = isArchive() ? issue()?.date : undefined;
        notify(`加载简报失败：${String(e)}`, "error");
      } else {
        error.set(String(e));
      }
    }
  }
  function patchRead(changes: Map<string,boolean>) {
    const current = issue();
    if (!current) return;
    const update = <T extends Item>(item:T):T => changes.has(item.id) ? {...item,isRead:changes.get(item.id)!} : item;
    issue.set({...current, deepReads:current.deepReads.map(update), briefs:current.briefs.map(update)});
  }
  function writing(id:string) { return pending().has(id); }
  async function mark(items:Item[], next:boolean, message?:string) {
    const date = issue()?.date;
    if (!date || !items.length || items.some(item=>writing(item.id))) return;
    keepIssue();
    const before = new Map(items.map(it=>[it.id,it.isRead]));
    const ids = [...new Set(items.flatMap(idsOf))];
    pending.update(set => new Set([...set,...before.keys()]));
    patchRead(new Map(items.map(it=>[it.id,next])));
    try {
      const saved = await sipApi.markBriefingItemsRead(ids, next);
      if (!saved.ok || saved.count !== ids.length) throw new Error("partial");
      if (message && !closed && issue()?.date === date) notify(message);
    } catch {
      if (closed) return;
      if (issue()?.date === date) patchRead(before);
      notify(t("briefing.savedError"),"error");
    } finally {
      pending.update(set=>new Set([...set].filter(id=>!before.has(id))));
    }
  }
  async function replace(item:BriefingDeepItem) {
    const current = issue();
    if (!current || replacing() || isArchive() || loading() || writing(item.id)) return;
    keepIssue();
    const request = seq;
    const excluded = [...dismissed,item.id];
    replacing.set(item.id);
    try {
      const updated = await sipApi.replaceBriefingDeepItem(item.id, excluded, current.date);
      if (request !== seq || current.date !== issue()?.date || current.date !== updated.date) return;
      const index = current.deepReads.findIndex(d=>d.id===item.id);
      const replacement = updated.deepReads[index];
      if (!replacement || replacement.id === item.id) throw new Error("暂无其他文章");
      dismissed = excluded;
      const latest = issue()!;
      issue.set({...latest,headline:updated.headline,missingTranslations:updated.missingTranslations,
        deepReads:latest.deepReads.map(d=>d.id===item.id ? replacement : d)});
      if (updated.missingTranslations) {
        if (translating()) recheckSelection = true;
        else void translateMissing();
      }
      notify("已换一篇，以后会减少这类推荐");
    } catch (e) {
      if (request === seq) notify(`换篇失败：${String(e)}`, "error");
    } finally {
      replacing.set(null);
    }
  }
  return {
    preferences, prefer, groups, order, readingOrder, issue, loading, upgrading, translating, translateMissing, error, replacing, isArchive, load, keepIssue, mark, writing, replace,
    rememberPosition, position:()=>offset, briefMode, unreadOnly, expandedIds,
  };
}
