/**
 * [INPUT]: folderTree pure helpers and subscriptionManagerModel computeScopedBeforeHealth.
 * [OUTPUT]: Verifies 2-level folder flattening, scope aggregation, legacy slash preservation, cycle/depth guards, and parent-folder filtering in SubscriptionManager.
 * [POS]: Unit test suite for Plan B lightweight 2-level folder hierarchy.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  flattenFoldersHierarchical,
  formatFolderPathLabel,
  getChildFolders,
  getFolderParent,
  getFolderScopeNames,
  getTopLevelFolders,
  hasChildFolders,
  parseSlashFolderInput,
} from "../src/utils/folderTree";
import {
  computeScopedBeforeHealth,
  type UnifiedSubRow,
} from "../src/components/subscriptionManagerModel";

test("folderTree handles 2-level hierarchy, depth guards, and legacy slash names", () => {
  const folders = ["AI", "设计", "播客", "论文", "产品/增长"];
  const parents: Record<string, string> = {
    播客: "AI",
    论文: "AI",
    // Invalid 3rd level and self-loop must be safely ignored
    设计: "播客",
    AI: "AI",
  };

  expect(getFolderParent("播客", parents)).toBe("AI");
  expect(getFolderParent("AI", parents)).toBe("");
  expect(getFolderParent("设计", parents)).toBe("");

  expect(getTopLevelFolders(folders, parents)).toEqual(["AI", "设计", "产品/增长"]);
  expect(getChildFolders("AI", folders, parents)).toEqual(["播客", "论文"]);
  expect(hasChildFolders("AI", folders, parents)).toBe(true);
  expect(hasChildFolders("设计", folders, parents)).toBe(false);
  expect(getFolderScopeNames("AI", folders, parents)).toEqual(["AI", "播客", "论文"]);
  expect(formatFolderPathLabel("播客", parents)).toBe("AI / 播客");
  expect(formatFolderPathLabel("AI", parents)).toBe("AI");

  expect(flattenFoldersHierarchical(folders, parents)).toEqual([
    { name: "AI", parent: "", depth: 0 },
    { name: "播客", parent: "AI", depth: 1 },
    { name: "论文", parent: "AI", depth: 1 },
    { name: "设计", parent: "", depth: 0 },
    { name: "产品/增长", parent: "", depth: 0 },
  ]);

  // Slash input parsing preserves existing legacy folders with `/`
  expect(parseSlashFolderInput("产品/增长", folders)).toEqual({ name: "产品/增长" });
  expect(parseSlashFolderInput("AI/新闻", folders)).toEqual({ name: "新闻", parent: "AI" });
  expect(parseSlashFolderInput("AI / ", folders)).toEqual({ name: "AI /" });
  expect(parseSlashFolderInput("AI/AI", folders)).toEqual({ name: "AI/AI" });
});

test("computeScopedBeforeHealth includes child-folder rows when filtering by parent folder", () => {
  const row = (id: string, group: string): UnifiedSubRow => ({
    key: `rss:${id}`,
    kind: "rss",
    id,
    title: id,
    group,
    subscribed: true,
    url: `https://example.com/${id}`,
    platform: "",
    handle: "",
    unreadCount: 0,
    articleCount: 0,
    createdAt: 0,
    latestPublishedTs: 0,
    lastError: "",
    isMuted: false,
    isRecent: false,
    isNoisy: false,
    isUnhealthy: false,
    subtitleMeta: "",
  });

  const rows = [row("a", "AI"), row("b", "播客"), row("c", "设计")];
  const parents = { 播客: "AI" };

  expect(
    computeScopedBeforeHealth(rows, [], "all", "", "AI", parents).map((r) => r.id)
  ).toEqual(["a", "b"]);
  expect(
    computeScopedBeforeHealth(rows, [], "all", "", "播客", parents).map((r) => r.id)
  ).toEqual(["b"]);
  expect(
    computeScopedBeforeHealth(rows, [], "all", "", "设计", parents).map((r) => r.id)
  ).toEqual(["c"]);
});
