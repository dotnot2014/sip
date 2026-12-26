/**
 * [INPUT]: ReleaseNotice 窗口、nsh/test、四语词典、i18n 和 whatsNew 版本决策。
 * [OUTPUT]: 核对四语说明条数、词典顺序、版本范围和卡片操作。覆盖静默首装、更新去重、同版增量与离线安装。
 * [POS]: 验证关于页和更新卡片各自的说明范围。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import ja from "../locales/ja.json";
import zhCN from "../locales/zh-CN.json";
import zhTW from "../locales/zh-TW.json";
import { applySipUiLanguage, currentUiLanguage } from "../src/utils/i18n";
import {
  buildCurrentVersionNotice,
  buildReleaseKey,
  changelogThrough,
  evaluatePostUpdateNotice,
  parseReleaseNotes,
  resolveCurrentRuntimeVersion,
} from "../src/utils/whatsNew";

test("first install records baseline silently without showing What's New card", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: null,
    pending: null,
  });
  expect(decision.action).toBe("init-silent");
  expect(decision.nextSeenKey).toBe("0.3.8#18");
  expect(decision.payload).toBe(undefined);
});

test("same version and build does not re-trigger notification", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: "0.3.8#18",
    pending: null,
  });
  expect(decision.action).toBe("none");
  expect(decision.payload).toBe(undefined);
});

test("OTA upgrade prefers cached GitHub release notes and cleans Markdown syntax", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.9", build: 19, kind: "app", releaseKey: "0.3.9#19" },
    lastSeenKey: "0.3.8#18",
    pending: {
      version: "v0.3.9",
      kind: "app",
      url: "https://github.com/joeseesun/sip/releases/tag/v0.3.9",
      savedAt: Date.now(),
      notes: [
        "## What's New",
        "- **新增** 右下角更新完成说明卡片",
        "- 优化 `WebDAV` 增量同步速度",
        "3. 修复 [B站字幕](https://example.com) 时间轴偏移",
        "Full Changelog: https://github.com/joeseesun/sip/compare/v0.3.8...v0.3.9",
      ].join("\n"),
    },
  });
  expect(decision.action).toBe("show-card");
  expect(decision.clearPending).toBe(true);
  expect(decision.payload?.source).toBe("ota");
  expect(decision.payload?.notes.length).toBe(3);
  expect(decision.payload?.notes[0]).toBe("新增 右下角更新完成说明卡片");
  expect(decision.payload?.notes[1]).toBe("优化 WebDAV 增量同步速度");
  expect(decision.payload?.notes[2]).toBe("修复 B站字幕 时间轴偏移");
});

test("DMG manual overwrite upgrade falls back to bundled changelog highlights", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 18, kind: "app", releaseKey: "0.3.8#18" },
    lastSeenKey: "0.3.7#17",
    pending: null,
  });
  expect(decision.action).toBe("show-card");
  expect(decision.payload?.source).toBe("bundled");
  expect((decision.payload?.notes.length ?? 0) >= 3).toBe(true);
  expect(decision.payload?.releaseUrl).toBe(
    "https://github.com/joeseesun/sip/releases/tag/v0.3.8",
  );
});

test("TSX hot-package build bump triggers What's New even within same version", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.8", build: 19, kind: "pkg", releaseKey: "0.3.8#19" },
    lastSeenKey: "0.3.8#18",
    pending: {
      version: "0.3.8",
      build: 19,
      kind: "pkg",
      notes: "- 修复播客字幕快捷键冲突\n- 优化浅色主题卡片阴影",
      savedAt: Date.now(),
    },
  });
  expect(decision.action).toBe("show-card");
  expect(decision.payload?.kind).toBe("pkg");
  expect(decision.payload?.build).toBe(19);
  expect(decision.payload?.notes.length).toBe(2);
});

test("unknown hotfix version with no notes degrades gracefully to toast", () => {
  const decision = evaluatePostUpdateNotice({
    current: { version: "0.3.99", build: 99, kind: "app", releaseKey: "0.3.99#99" },
    lastSeenKey: "0.3.8#18",
    pending: null,
  });
  expect(decision.action).toBe("show-toast");
  expect(decision.payload).toBe(undefined);
});

test("parseReleaseNotes caps items and buildReleaseKey normalizes leading v", () => {
  expect(buildReleaseKey("v0.3.8", 18)).toBe("0.3.8#18");
  expect(buildReleaseKey("0.3.8", null)).toBe("0.3.8");
  const parsed = parseReleaseNotes(
    "- 条目1\n- 条目2\n- 条目3\n- 条目4\n- 条目5\n- 条目6",
    5,
  );
  expect(parsed.length).toBe(5);
  const manual = buildCurrentVersionNotice({
    version: "0.3.8",
    build: 18,
    kind: "app",
    releaseKey: "0.3.8#18",
  });
  expect(manual.source).toBe("manual");
  expect(manual.notes.length > 0).toBe(true);
});

test("0.5.0 离线安装和手动查看共用当前语言的本版说明", () => {
  const previous = currentUiLanguage();
  const current = { version: "0.5.0", build: 31, kind: "app" as const, releaseKey: "0.5.0#31" };
  try {
    for (const [lang, heading] of [
      ["zh-CN", "多看这类内容"], ["en", "More like this"],
      ["zh-TW", "多看這類內容"], ["ja", "こういう投稿を増やす"],
    ] as const) {
      applySipUiLanguage(lang);
      const update = evaluatePostUpdateNotice({ current, lastSeenKey: "0.4.9#30", pending: null });
      expect(update.payload?.source).toBe("bundled");
      const notice = buildCurrentVersionNotice(current);
      expect(notice.notes.length).toBe(5);
      expect(notice.notes[0]).toContain(heading);
      expect(notice.notes[1]).toContain("Windows");
      expect(notice.notes[4]).toContain("AppImage");
      expect(notice.notes.join("\n")).toBe(update.payload?.notes.join("\n"));
      expect(notice.releaseUrl).toBe("https://github.com/joeseesun/sip/releases/tag/v0.5.0");
    }
  } finally {
    applySipUiLanguage(previous);
  }
});

test("0.5.1 的四语离线说明只列出本次的速览、推荐和题注改动", () => {
  const previous = currentUiLanguage();
  const current = { version: "0.5.1", build: 32, kind: "app" as const, releaseKey: "0.5.1#32" };
  try {
    for (const [lang, brief, feed, labels] of [
      ["zh-CN", "今日细品", "连载", "字幕"], ["en", "Today’s Sip", "installments", "subtitles"],
      ["zh-TW", "今日細品", "連載", "字幕"], ["ja", "今日のSip", "おすすめ", "字幕"],
    ] as const) {
      applySipUiLanguage(lang);
      const update = evaluatePostUpdateNotice({ current, lastSeenKey: "0.5.0#31", pending: null });
      const notice = buildCurrentVersionNotice(current);
      expect(update.payload?.source).toBe("bundled");
      expect(notice.notes.length).toBe(3);
      expect(notice.notes[0]).toContain(brief);
      expect(notice.notes[1]).toContain(feed);
      expect(notice.notes[2]).toContain(labels);
      expect(notice.notes.join("\n")).toBe(update.payload?.notes.join("\n"));
      expect(notice.releaseUrl).toBe("https://github.com/joeseesun/sip/releases/tag/v0.5.1");
    }
  } finally {
    applySipUiLanguage(previous);
  }
});

test("无法读取运行包和外壳版本时，回退到已发布版本", () => {
  const unavailable = (): never => { throw new Error("无原生运行时"); };
  const current = resolveCurrentRuntimeVersion(unavailable, unavailable);
  expect(current.releaseKey).toBe("0.5.1#32");
  expect(changelogThrough(current.version)[0].ver).toBe("v0.5.1");
  expect(buildCurrentVersionNotice(current).version).toBe("0.5.1");
});

test("关于页保留历史版本，隐藏比运行包更新的正式版", () => {
  const visible = changelogThrough("v0.5.1").map((entry) => entry.ver);
  expect(visible[0]).toBe("v0.5.1");
  expect(visible.includes("v0.5.0")).toBe(true);
  expect(visible.includes("v0.5.2")).toBe(false);
  expect(changelogThrough("0.5.2-beta.1")[0].ver).toBe("v0.5.1");
  expect(changelogThrough("0.5.2")[0].ver).toBe("v0.5.2");
});

test("0.5.2 的四语更新卡片、手动查看和关于页按词典顺序展示五项改动", () => {
  const previous = currentUiLanguage();
  const current = { version: "0.5.2", kind: "app" as const, releaseKey: "0.5.2" };
  const entry = changelogThrough(current.version)[0];
  try {
    for (const [lang, dict] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW], ["ja", ja]] as const) {
      applySipUiLanguage(lang);
      const release = dict.release052;
      expect(Object.keys(release).sort()).toEqual(["reading", "study", "switch", "unread", "video"]);
      const notes = [release.study, release.reading, release.unread, release.switch, release.video];
      const update = evaluatePostUpdateNotice({ current, lastSeenKey: "0.5.1#32", pending: null });
      const notice = buildCurrentVersionNotice(current);
      expect(update.payload?.source).toBe("bundled");
      expect(update.payload?.notes).toEqual(notes);
      expect(notice.notes).toEqual(notes);
      expect(entry.notes).toEqual(notes);
      expect(notice.releaseUrl).toBe("https://github.com/joeseesun/sip/releases/tag/v0.5.2");
    }
  } finally {
    applySipUiLanguage(previous);
  }
});

test("0.5.4 的公开说明、离线卡片和关于页共用五条四语文案", () => {
  const previous = currentUiLanguage();
  const current = { version: "0.5.4", build: 35, kind: "app" as const, releaseKey: "0.5.4#35" };
  const entry = changelogThrough(current.version)[0];
  expect(entry.ver).toBe("v0.5.4");
  expect(changelogThrough("0.5.3")[0].ver).toBe("v0.5.3");
  try {
    for (const [lang, dict] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW], ["ja", ja]] as const) {
      applySipUiLanguage(lang);
      const notes = Object.values(dict.release054);
      expect(notes.length).toBe(5);
      expect(parseReleaseNotes(notes.map((line) => "- " + line).join("\n"))).toEqual(notes);
      const update = evaluatePostUpdateNotice({ current, lastSeenKey: "0.5.3#34", pending: null });
      expect(update.payload?.notes).toEqual(notes);
      expect(buildCurrentVersionNotice(current).notes).toEqual(notes);
      expect(entry.notes).toEqual(notes);
    }
  } finally {
    applySipUiLanguage(previous);
  }
});

test("0.5.5 的公开说明、离线卡片和关于页共用五条四语文案", () => {
  const previous = currentUiLanguage();
  const current = { version: "0.5.5", build: 36, kind: "app" as const, releaseKey: "0.5.5#36" };
  const entry = changelogThrough(current.version)[0];
  expect(entry.ver).toBe("v0.5.5");
  expect(changelogThrough("0.5.4")[0].ver).toBe("v0.5.4");
  try {
    for (const [lang, dict] of [["zh-CN", zhCN], ["en", en], ["zh-TW", zhTW], ["ja", ja]] as const) {
      applySipUiLanguage(lang);
      const notes = Object.values(dict.release055);
      expect(notes.length).toBe(5);
      expect(parseReleaseNotes(notes.map((line) => "- " + line).join("\n"))).toEqual(notes);
      const update = evaluatePostUpdateNotice({ current, lastSeenKey: "0.5.4#35", pending: null });
      expect(update.payload?.notes).toEqual(notes);
      expect(buildCurrentVersionNotice(current).notes).toEqual(notes);
      expect(entry.notes).toEqual(notes);
    }
  } finally {
    applySipUiLanguage(previous);
  }
});

test("没有内置说明时，手动查看不借用其他版本的功能", () => {
  const note = buildCurrentVersionNotice({
    version: "0.3.99", build: 99, kind: "app", releaseKey: "0.3.99#99",
  });
  expect(note.notes.length).toBe(1);
  expect(note.releaseUrl).toBe("https://github.com/joeseesun/sip/releases/tag/v0.3.99");
});

for (const [locale, title] of [
  ["zh-CN", "Sip 已更新"], ["en", "Sip updated"],
  ["zh-TW", "Sip 已更新"], ["ja", "Sip を更新しました"],
] as const) {
  test("最小桌面窗口内可查看并关闭本版说明 · " + locale, async () => {
    using app = await open("./ReleaseNotice.tsx", { locale, width: 1080, height: 680, platform: "windows" });
    await app.waitFor("id:sip-whats-new-card");
    expect(app.texts()).toContain(title);
    const card = app.layout("id:sip-whats-new-card")!;
    expect(card.x >= 0 && card.y >= 0 && card.x + card.width <= 1080 && card.y + card.height <= 680).toBe(true);
    for (const id of ["close", "release-link", "confirm"]) {
      const item = app.layout("id:sip-whats-new-" + id)!;
      expect(item.x >= card.x && item.x + item.width <= card.x + card.width).toBe(true);
      expect(item.y >= card.y && item.y + item.height <= card.y + card.height).toBe(true);
    }
    await app.press("id:sip-whats-new-confirm");
    expect(app.shows("id:sip-whats-new-card")).toBe(false);
  });
}
