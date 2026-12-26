/**
 * [INPUT]: 已圈定的原文节点及网页公开的署名、首发时间和文章结构化数据。
 * [OUTPUT]: clipMetadata 仅返回当前文章可确认的题名、作者和发布时间（回退 document.title 时经站点适配器清洗）。
 * [POS]: 仅在剪藏时读取。跳过其他文章和评论，不改写原文或打印内容。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanSiteDocumentTitle } from "./siteAdapters/index.ts";
type RecordData = Record<string, unknown>;

function text(value: unknown, max = 300): string | undefined {
  if (typeof value !== "string") return;
  const clean = value.replace(/\s+/g, " ").trim();
  return clean && clean.length <= max ? clean : undefined;
}

function published(value: unknown): string | undefined {
  const date = text(value, 40);
  if (!date || !/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d)?)?$/i.test(date)) return;
  if (!Number.isFinite(Date.parse(date))) return;
  const day = date.slice(0, 10);
  if (new Date(day).toISOString().slice(0, 10) === day) return date;
}

function names(raw: unknown): string | undefined {
  const list = Array.isArray(raw) ? raw : [raw];
  const values = list.map(v => text(typeof v === "string" ? v : v?.name, 100))
    .filter((v): v is string => !!v && !/^https?:/i.test(v));
  return text([...new Set(values)].join(", "));
}

// -- 只读取文章对象。多个候选须能由当前网址唯一确定。 --
function schemaArticle(): RecordData | undefined {
  const found: RecordData[] = [];
  const pages: RecordData[] = [];
  let remaining = 512_000;
  for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
    const source = script.textContent || "";
    if ((remaining -= source.length) < 0) break;
    try {
      const data = JSON.parse(source);
      for (const entry of Array.isArray(data) ? data : [data]) {
        for (const item of Array.isArray(entry?.["@graph"]) ? entry["@graph"] : [entry]) {
          const type = item?.["@type"];
          if ([type].flat().some(t => /^(Article|TechArticle|NewsArticle|BlogPosting|ScholarlyArticle)$/i.test(t))) {
            found.push(item);
          } else if (type === "WebPage" && item.url && item.datePublished) {
            pages.push({url: item.url, datePublished: item.datePublished});
          }
        }
      }
    } catch { /* 无效数据不影响剪藏。 */ }
  }
  // 仅当没有文章对象时，读取与当前网址匹配的网页首发日期。
  if (!found.length) found.push(...pages);
  const matches = found.filter(item => {
    const page = item.mainEntityOfPage as RecordData | string | undefined;
    const url = text(item.url ?? (typeof page === "string" ? page : page?.["@id"]), 2048);
    if (!url) return found.length === 1;
    try { return new URL(url, location.href).href.split("#")[0] === location.href.split("#")[0]; }
    catch { return false; }
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function clipMetadata(root: HTMLElement) {
  const multiple = root.matches("article") && Array.from(document.querySelectorAll("article")).some(a =>
    !root.contains(a) && !a.closest("aside,nav,footer") && !!a.textContent?.trim());
  const article = multiple ? undefined : schemaArticle();
  const meta = (selector: string) => multiple ? undefined : text(document.head.querySelector(selector)?.getAttribute("content"));
  const local = (selector: string) => Array.from(root.querySelectorAll(selector)).filter(node =>
    !node.closest("aside,nav,footer,.comments,#comments,.comment,.related,.sip-ext-tr,.sip-ext-root,[hidden]") &&
    (node.closest("article") ?? root) === root);
  const byline = local([
    '[rel~="author"]', '[itemprop="author"]', ".byline .author", "header .author",
    ".wp-block-post-author-name", "[data-byline-author]", ".wd-author > div > span:first-child",
  ].join(","));
  // 姓名与日期用换行分开的署名栏，不把时间拼入作者名。
  const rows = local("p.author").filter(el => el.children.length === 1 && el.firstElementChild?.matches("br"));
  const signature = rows.length === 1 ? rows[0] : undefined;
  const stamp = text(signature?.lastChild?.textContent);
  const day = stamp && /^\d{1,2} [a-zA-Z]+ \d{4}$/.test(stamp) ? Date.parse(stamp + " UTC") : NaN;
  const author = names(byline.map(el => el.textContent)) ?? names(article?.author) ?? names(meta('meta[name="author"]'))
    ?? (Number.isFinite(day) ? names(signature?.firstChild?.textContent) : undefined);
  const date = local('time[itemprop="datePublished"],time[pubdate],time.published:not(.updated)');
  // 显式发布栏中只读首发标签。后面的修改时间不参与回填。
  const notices = local(".wd-pubdates,.pubdate,.publish-date,[itemprop='datePublished']");
  const label = notices.length === 1 ? text(notices[0]?.textContent) : undefined;
  const written = label?.match(/^Published\s*:\s*([a-zA-Z]+ \d{1,2}, \d{4})\b/i)?.[1];
  const markedDay = written ? Date.parse(written + " UTC") : NaN;
  const firstPublished = published(article?.datePublished) ?? published(meta('meta[property="article:published_time"]'))
    ?? (date.length === 1 ? published(date[0]?.getAttribute("datetime")) : undefined)
    ?? (Number.isFinite(markedDay) ? new Date(markedDay).toISOString().slice(0, 10) : undefined)
    ?? (Number.isFinite(day) ? new Date(day).toISOString().slice(0, 10) : undefined);
  const heading = local("h1");
  const headline = heading.length === 1 ? heading[0]?.cloneNode(true) as Element : undefined;
  headline?.querySelectorAll("button,.headerlink,.header-anchor,.sip-ext-tr,[aria-hidden=true],script,style").forEach(el => el.remove());
  const title = text(article?.headline) ?? text(headline?.textContent)
    ?? meta('meta[property="og:title"]') ?? cleanSiteDocumentTitle(location.href, document.title);
  return { title: title || location.hostname, author, published: firstPublished };
}
