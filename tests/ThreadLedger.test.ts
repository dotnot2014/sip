/**
 * [INPUT]: depends on expect, test from "nsh/test" and src/utils/threadLedger.ts
 * [OUTPUT]: verifies stale-snapshot rejection, tombstone non-resurrection, optimistic SendKey continuity, VanishGuard self-healing, and ChatTurn snapshot reconciliation
 * [POS]: Regression guard against chat message vanishing and optimistic bubble identity swaps
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  addTombstone,
  createThreadLedger,
  markLiveWrite,
  markResetFence,
  reconcileChatTurnsSnapshot,
  reconcileThreadSnapshot,
  sendKeyOf,
  type LedgerRow,
} from "../src/utils/threadLedger";

test("stale snapshot after optimistic send keeps optimistic user and live reply", () => {
  const ledger = createThreadLedger();
  const base: LedgerRow[] = [{ id: "m1", createdAt: 100 }];
  const optimistic: LedgerRow = { id: "u-tmp-1", sendKey: "u-tmp-1", createdAt: 200 };
  const streamed: LedgerRow = { id: "a-live-1", createdAt: 210 };
  markLiveWrite(ledger, optimistic.id, 200);
  markLiveWrite(ledger, streamed.id, 210);

  const prev = [...base, optimistic, streamed];
  // Snapshot requested at t=150 before optimistic send & live write
  const out = reconcileThreadSnapshot(prev, base, 150, ledger, {
    activeLocalIds: new Set([optimistic.id]),
  });

  expect(out.map((m) => m.id)).toEqual(["m1", "u-tmp-1", "a-live-1"]);
  expect(ledger.vanishCount).toBe(0);
});

test("stale snapshot after clear/rewind does not resurrect tombstoned rows", () => {
  const ledger = createThreadLedger();
  const oldRows: LedgerRow[] = [
    { id: "m1", createdAt: 100 },
    { id: "m2", createdAt: 200 },
  ];
  markResetFence(ledger, ["m1", "m2"], 500);

  // Snapshot requested at t=400 (before clear) returns m1 & m2
  const out = reconcileThreadSnapshot([], oldRows, 400, ledger);
  expect(out).toEqual([]);

  // Tombstoned IDs cannot sneak back in even when another live row exists
  const fresh: LedgerRow = { id: "u-tmp-new", sendKey: "u-tmp-new", createdAt: 520 };
  markLiveWrite(ledger, fresh.id, 520);
  const outWithFresh = reconcileThreadSnapshot([fresh], oldRows, 400, ledger);
  expect(outWithFresh.map((m) => m.id)).toEqual(["u-tmp-new"]);
});

test("optimistic-to-persisted swap carries sendKey onto server row", () => {
  const ledger = createThreadLedger();
  const optimistic: LedgerRow = { id: "u-tmp-9", sendKey: "u-tmp-9", createdAt: 300 };
  markLiveWrite(ledger, optimistic.id, 300);

  const persistedUser: LedgerRow = { id: "u-srv-9", createdAt: 301 };
  const persistedReply: LedgerRow = { id: "a-srv-9", createdAt: 305 };
  markLiveWrite(ledger, persistedUser.id, 310);
  markLiveWrite(ledger, persistedReply.id, 310);

  const out = reconcileThreadSnapshot(
    [optimistic],
    [persistedUser, persistedReply],
    310,
    ledger,
    { replaceOptimisticId: "u-tmp-9", replacementUserId: "u-srv-9" }
  );

  expect(out.map((m) => m.id)).toEqual(["u-srv-9", "a-srv-9"]);
  expect(sendKeyOf(out[0]!)).toBe("u-tmp-9");
});

test("reconcileChatTurnsSnapshot protects in-flight and cleared article chats", () => {
  const prev = [
    { role: "user", content: "Explain this chapter" },
    { role: "assistant", content: "Partial..." },
  ];
  const stale = [{ role: "user", content: "Earlier" }];

  // In-flight protects live optimistic chat from delayed getArticle
  expect(
    reconcileChatTurnsSnapshot(prev, stale, 1000, {
      lastLiveWriteAt: 900,
      clearedAt: 0,
      inFlight: true,
    })
  ).toEqual(prev);

  // Older request after live write cannot overwrite
  expect(
    reconcileChatTurnsSnapshot(prev, stale, 800, {
      lastLiveWriteAt: 900,
      clearedAt: 0,
      inFlight: false,
    })
  ).toEqual(prev);

  // Strict superset extending prev is allowed even when in-flight
  const superset = [...prev, { role: "assistant", content: "Follow-up" }];
  expect(
    reconcileChatTurnsSnapshot(prev, superset, 800, {
      lastLiveWriteAt: 900,
      clearedAt: 0,
      inFlight: true,
    })
  ).toEqual(superset);

  // Cleared fence blocks stale pre-clear snapshot from resurrecting history
  expect(
    reconcileChatTurnsSnapshot([], stale, 400, {
      lastLiveWriteAt: 500,
      clearedAt: 500,
      inFlight: false,
    })
  ).toEqual([]);

  // Idle newer request accepts authoritative server snapshot
  expect(
    reconcileChatTurnsSnapshot(prev, stale, 1200, {
      lastLiveWriteAt: 900,
      clearedAt: 500,
      inFlight: false,
    })
  ).toEqual(stale);
});

test("VanishGuard preserves live-written row and tombstone allows explicit delete", () => {
  const ledger = createThreadLedger();
  const a: LedgerRow = { id: "live-a", createdAt: 100 };
  const b: LedgerRow = { id: "del-b", createdAt: 110 };
  markLiveWrite(ledger, a.id, 300);
  addTombstone(ledger, b.id, 300);

  const out = reconcileThreadSnapshot([a, b], [], 200, ledger);
  expect(out.map((m) => m.id)).toEqual(["live-a"]);
});

test("mergeOnly preserves pre-existing rows on delta responses while swapping optimistic row", () => {
  const ledger = createThreadLedger();
  const preexisting: LedgerRow = { id: "seen-0", createdAt: 50 };
  const optimistic: LedgerRow = { id: "u-tmp-10", sendKey: "u-tmp-10", createdAt: 100 };
  markLiveWrite(ledger, optimistic.id, 100);

  const deltaUser: LedgerRow = { id: "u-srv-10", createdAt: 101 };
  const deltaAssistant: LedgerRow = { id: "a-srv-10", createdAt: 105 };
  markLiveWrite(ledger, deltaUser.id, 110);
  markLiveWrite(ledger, deltaAssistant.id, 110);

  const out = reconcileThreadSnapshot(
    [preexisting, optimistic],
    [deltaUser, deltaAssistant],
    110,
    ledger,
    {
      replaceOptimisticId: "u-tmp-10",
      replacementUserId: "u-srv-10",
      mergeOnly: true,
    }
  );

  expect(out.map((m) => m.id)).toEqual(["seen-0", "u-srv-10", "a-srv-10"]);
  expect(sendKeyOf(out[1]!)).toBe("u-tmp-10");
});
