/**
 * [INPUT]: 网页主机名和站点设置列表。
 * [OUTPUT]: 规范主机名，匹配自身及子域，增删站点规则。
 * [POS]: 内容脚本和工具栏弹窗共用站点规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function normalizeHost(host: string): string {
  return (host || "").trim().toLowerCase().replace(/^www\./, "");
}

export function matchesDomain(host: string, list: string[]): boolean {
  const clean = normalizeHost(host);
  if (!clean || !Array.isArray(list)) return false;
  return list.some((entry) => {
    const rule = normalizeHost(entry);
    if (!rule) return false;
    return clean === rule || clean.endsWith(`.${rule}`);
  });
}

export function toggleDomainInList(host: string, list: string[]): string[] {
  const clean = normalizeHost(host);
  if (!clean) return [...list];
  const exists = list.some((entry) => normalizeHost(entry) === clean);
  if (exists) {
    return list.filter((entry) => normalizeHost(entry) !== clean);
  }
  return [...list, clean];
}
