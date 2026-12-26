/**
 * [INPUT]: standalone/localStore.ts and standalone/dict.ts.
 * [OUTPUT]: Verifies offline CRUD, idempotent highlight dedup, optimistic translation lock, tombstones, sync state transitions, and offline dict lemmatization.
 * [POS]: Unit test suite for standalone storage, sync queue, and offline dictionary.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { getOfflineDictStats, importOfflineDictEntries, lemmatizeWord, lookupOfflineDict } from "../src/lib/standalone/dict.ts";
import {
  canonicalizeUrl,
  collectPendingSyncOps,
  getPendingSyncCount,
  localAddHighlight,
  localAddVocab,
  localDeleteHighlight,
  localEnqueueClip,
  localHighlightsByUrl,
  localSetVocabFamiliarity,
  localUpdateHighlightNote,
  localUpdateHighlightTranslation,
  localVocabIndex,
  markSyncOpsApplied,
  resetLocalStoreForTests,
} from "../src/lib/standalone/localStore.ts";

test("canonicalizeUrl strips fragments and tracking params", () => {
  assert.equal(
    canonicalizeUrl("https://Example.COM/post/?utm_source=x&id=7#section"),
    "https://example.com/post?id=7",
  );
});

test("offline highlights support idempotent dedup, optimistic translation edit, note update, and tombstones", async () => {
  await resetLocalStoreForTests();
  const url = "https://example.com/article";

  const first = await localAddHighlight({
    quoteOrig: "Good tools stay out of the way.",
    quoteZh: "好工具不会挡路。",
    note: "Initial note",
    sourceUrl: url,
    sourceTitle: "Craft",
  });
  assert.equal(first.deduplicated, false);

  // 重复保存同一原文应幂等去重并保留已有译文与批注
  const dup = await localAddHighlight({
    quoteOrig: "Good tools  stay out of the way.",
    quoteZh: "不应覆盖",
    note: "不应覆盖批注",
    sourceUrl: url + "/#top",
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.highlight.quoteZh, "好工具不会挡路。");
  assert.equal(dup.highlight.note, "Initial note");

  // 乐观锁冲突检测
  const conflict = await localUpdateHighlightTranslation(first.highlight.id, "错误的旧译文", "新译文");
  assert.equal(conflict.ok, false);
  assert.equal(conflict.errorCode, "translation_changed");

  const updatedTr = await localUpdateHighlightTranslation(first.highlight.id, "好工具不会挡路。", "好工具总在需要时退场。");
  assert.equal(updatedTr.ok, true);
  assert.equal(updatedTr.highlight?.quoteZh, "好工具总在需要时退场。");

  assert.equal((await localUpdateHighlightNote(first.highlight.id, "Updated note")).ok, true);

  // 删除写入墓碑，待同步队列仍保留该记录以便同步到 Sip
  await localDeleteHighlight(first.highlight.id);
  const visible = await localHighlightsByUrl(url);
  assert.equal(visible.highlights.length, 0);
  const pending = await collectPendingSyncOps();
  assert.equal(pending.highlights.length, 1);
  assert.ok(pending.highlights[0]!.deletedAt);
});

test("vocab, clip queue, and markSyncOpsApplied transition pending counts to zero", async () => {
  await resetLocalStoreForTests();
  await localAddVocab({ word: "Idempotent", meaning: "幂等的", sentence: "Idempotent sync.", familiarity: 2 });
  const idx = await localVocabIndex(false);
  assert.equal(idx.items.length, 1);
  assert.equal(idx.items[0]!.word, "idempotent");
  await localSetVocabFamiliarity(idx.items[0]!.id, 5);
  assert.equal((await localVocabIndex(false)).items.length, 0);
  assert.equal((await localVocabIndex(true)).stats.masteredCount, 1);

  const clip = await localEnqueueClip({ url: "https://example.com/c", title: "C" }, "# C\nbody");
  assert.equal((await getPendingSyncCount()).total, 2);

  const ops = await collectPendingSyncOps();
  await markSyncOpsApplied({
    vocabIdMap: { [ops.vocab[0]!.id]: "idempotent" },
    clipIdMap: { [clip.id]: "art:123" },
  });
  assert.equal((await getPendingSyncCount()).total, 0);
});

test("offline dictionary resolves inflected forms and supports pure-data extension import", () => {
  assert.ok(lemmatizeWord("running").includes("run"));
  assert.ok(lookupOfflineDict("constraints")?.lemma === "constraint");
  assert.ok(lookupOfflineDict("retaining")?.lemma === "retain");
  const before = getOfflineDictStats().totalCount;
  assert.equal(importOfflineDictEntries({ sipware: { meaning: "n. 细品工具" } }), 1);
  assert.equal(getOfflineDictStats().totalCount, before + 1);
  assert.equal(lookupOfflineDict("sipware")?.meaning, "n. 细品工具");
});
