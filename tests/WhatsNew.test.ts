/**
 * [INPUT]: ReleaseNotice 窗口、nsh/test、i18n 界面语言和 whatsNew 版本决策。
 * [OUTPUT]: 验证连续版本的四语说明隔离、卡片操作和关闭、静默首装、更新去重、同版本增量与离线安装。
 * [POS]: Automated regression suite guarding Sip's bottom-right post-update What's New workflow
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, open, test } from "nsh/test";
import { applySipUiLanguage, currentUiLanguage } from "../src/utils/i18n";
import {
  buildCurrentVersionNotice,
  buildReleaseKey,
  evaluatePostUpdateNotice,
  parseReleaseNotes,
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
