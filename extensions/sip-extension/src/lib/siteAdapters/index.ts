/**
 * [INPUT]: 当前网页 URL 与 Document。
 * [OUTPUT]: 注册并调度各站点剪藏适配器（X / 微信公众号 / 知乎），返回正文根节点、清洗后 HTML、元数据与 X 连续自回复列表。
 * [POS]: 通用剪藏前的站点适配器注册表，不改动原网页 DOM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { wechatAdapter } from "./wechat.ts";
import { xAdapter } from "./x.ts";
import { zhihuAdapter } from "./zhihu.ts";

export interface XThreadReply {
  statusUrl?: string;
  html: string;
}

export interface SiteClipResult {
  title: string;
  author: string;
  published?: string;
  siteName?: string;
  html: string;
  videoUrl?: string;
  cover?: string;
  xThreadReplies?: XThreadReply[];
}

export interface SiteClipAdapter {
  id: string;
  match(url: string): boolean;
  readingRoot?(doc: Document, url: string): HTMLElement | null;
  extractClip(doc: Document, url: string): SiteClipResult | null;
  cleanTitle?(rawTitle: string): string;
}

const ADAPTERS: SiteClipAdapter[] = [xAdapter, wechatAdapter, zhihuAdapter];

function matchAdapter(url: string): SiteClipAdapter | undefined {
  return ADAPTERS.find((adapter) => adapter.match(url));
}

export function findSiteReadingRoot(doc: Document, url: string): HTMLElement | null {
  const adapter = matchAdapter(url);
  return adapter?.readingRoot?.(doc, url) ?? null;
}

export function extractSiteClip(doc: Document, url: string): SiteClipResult | null {
  const adapter = matchAdapter(url);
  return adapter?.extractClip(doc, url) ?? null;
}

export function cleanSiteDocumentTitle(url: string, rawTitle: string): string {
  const adapter = matchAdapter(url);
  return adapter?.cleanTitle ? adapter.cleanTitle(rawTitle) : rawTitle;
}
