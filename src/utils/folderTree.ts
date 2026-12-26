/**
 * [INPUT]: Pure string arrays and Record<string, string> child->parent maps (strictly 2 levels max).
 * [OUTPUT]: indexFolders 单次按原顺序建立父子索引。exports FlatFolderEntry, getFolderParent, getChildFolders, getTopLevelFolders, hasChildFolders, getFolderScopeNames, formatFolderPathLabel, flattenFoldersHierarchical, parseSlashFolderInput.
 * [POS]: Zero-dependency pure helper module for 2-level subscription folder hierarchy shared by appStore, sidebar, dialogs, and tests.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface FlatFolderEntry {
  name: string;
  parent: string;
  depth: 0 | 1;
}

/** Returns the valid top-level parent of a folder, or "" if top-level or invalid (prevents >2 levels / self-loops). */
export function getFolderParent(name: string, parents: Record<string, string>): string {
  const clean = name.trim();
  if (!clean) return "";
  const p = typeof parents[clean] === "string" ? parents[clean]!.trim() : "";
  if (!p || p === clean) return "";
  // Enforce 2-level cap: if parent itself has a parent, ignore link
  const grandParent = typeof parents[p] === "string" ? parents[p]!.trim() : "";
  if (grandParent && grandParent !== p) return "";
  return p;
}

// 子分组可先于父分组出现。只按完整名单判断父分组是否存在。
export function indexFolders(folders: string[], parents: Record<string, string>) {
  const known = new Set(folders);
  const tops: string[] = [];
  const children = new Map<string, string[]>();
  for (const name of folders) {
    const parent = getFolderParent(name, parents);
    if (!parent || !known.has(parent)) {
      tops.push(name);
      continue;
    }
    const group = children.get(parent);
    if (group) group.push(name);
    else children.set(parent, [name]);
  }
  return { tops, children };
}

/** Returns direct child folder names for a given top-level parent, preserving `folders` order. */
export function getChildFolders(
  parent: string,
  folders: string[],
  parents: Record<string, string>
): string[] {
  const p = parent.trim();
  if (!p) return [];
  if (!folders.includes(p)) return [];
  return folders.filter((f) => f !== p && getFolderParent(f, parents) === p);
}

/** Returns top-level folders (folders without an existing valid parent), preserving `folders` order. */
export function getTopLevelFolders(
  folders: string[],
  parents: Record<string, string>
): string[] {
  const validSet = new Set(folders);
  return folders.filter((f) => {
    const p = getFolderParent(f, parents);
    return !p || !validSet.has(p);
  });
}

export function hasChildFolders(
  name: string,
  folders: string[],
  parents: Record<string, string>
): boolean {
  return getChildFolders(name, folders, parents).length > 0;
}

/** Returns `[name, ...children]` for parent-level aggregation across articles, episodes, unread counts, and mark-all-read. */
export function getFolderScopeNames(
  name: string,
  folders: string[],
  parents: Record<string, string>
): string[] {
  const clean = name.trim();
  if (!clean) return [];
  const children = getChildFolders(clean, folders, parents);
  return [clean, ...children];
}

/** Formats a folder label as `父 / 子` when nested, or `name` otherwise. */
export function formatFolderPathLabel(
  name: string,
  parents: Record<string, string>
): string {
  const clean = name.trim();
  if (!clean) return "";
  const p = getFolderParent(clean, parents);
  return p ? `${p} / ${clean}` : clean;
}

/** Flattens folders into depth-0 parents followed immediately by their depth-1 children, preserving sibling order. */
export function flattenFoldersHierarchical(
  folders: string[],
  parents: Record<string, string>
): FlatFolderEntry[] {
  const { tops, children } = indexFolders(folders, parents);
  const out: FlatFolderEntry[] = [];
  const visited = new Set<string>();
  for (const top of tops) {
    if (visited.has(top)) continue;
    visited.add(top);
    out.push({ name: top, parent: "", depth: 0 });
    for (const child of children.get(top) ?? []) {
      if (visited.has(child)) continue;
      visited.add(child);
      out.push({ name: child, parent: top, depth: 1 });
    }
  }
  // Safety net: ensure no folder is ever dropped even if input map is malformed
  for (const f of folders) {
    if (!visited.has(f)) {
      visited.add(f);
      out.push({ name: f, parent: "", depth: 0 });
    }
  }
  return out;
}

/**
 * Parses `父分组/子分组` slash syntax on explicit new-folder input.
 * Preserves legacy folders that already contain `/` in their stored name.
 */
export function parseSlashFolderInput(
  raw: string,
  existingFolders: string[]
): { name: string; parent?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { name: "" };
  if (existingFolders.includes(trimmed)) return { name: trimmed };
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx <= 0 || slashIdx >= trimmed.length - 1) {
    return { name: trimmed };
  }
  const left = trimmed.slice(0, slashIdx).trim();
  const right = trimmed.slice(slashIdx + 1).trim();
  if (!left || !right || left === right) {
    return { name: trimmed };
  }
  return { name: right, parent: left };
}
