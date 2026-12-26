/**
 * [INPUT]: Pure TypeScript reconciliation rules shared by learning assistant and article companion chat stores.
 * [OUTPUT]: exports LedgerRow, ThreadLedgerState, ChatTurnLedgerEntry, sendKeyOf, createThreadLedger, markLiveWrite, addTombstone, markResetFence, reconcileThreadSnapshot, reconcileChatTurnsSnapshot
 * [POS]: Prevents stale snapshot clobbering, optimistic-to-persisted identity swaps, and post-clear resurrection (modeled on Alma ThreadStateLedger / VanishGuard)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

export interface LedgerRow {
  id: string;
  sendKey?: string;
  optimisticId?: string;
  createdAt?: number;
  unread?: boolean;
}

export interface ThreadLedgerState {
  liveWrites: Map<string, number>;
  tombstones: Map<string, number>;
  clearedAt: number;
  vanishCount: number;
}

export interface ReconcileOptions {
  activeLocalIds?: ReadonlySet<string>;
  replaceOptimisticId?: string;
  replacementUserId?: string;
  mergeOnly?: boolean;
  onVanish?: (lostIds: string[]) => void;
}

export interface ChatTurnLedgerEntry {
  lastLiveWriteAt: number;
  clearedAt: number;
  inFlight: boolean;
}

export function sendKeyOf(row: {
  id: string;
  sendKey?: string;
  optimisticId?: string;
}): string {
  return row.sendKey || row.optimisticId || row.id;
}

export function createThreadLedger(): ThreadLedgerState {
  return {
    liveWrites: new Map(),
    tombstones: new Map(),
    clearedAt: 0,
    vanishCount: 0,
  };
}

export function markLiveWrite(
  ledger: ThreadLedgerState,
  key: string,
  at = Date.now()
): void {
  if (!key) return;
  const prev = ledger.liveWrites.get(key) ?? 0;
  if (at >= prev) {
    ledger.liveWrites.set(key, at);
  }
}

export function addTombstone(
  ledger: ThreadLedgerState,
  key: string,
  at = Date.now()
): void {
  if (!key) return;
  const prev = ledger.tombstones.get(key) ?? 0;
  if (at >= prev) {
    ledger.tombstones.set(key, at);
  }
}

export function markResetFence(
  ledger: ThreadLedgerState,
  removedKeys: Iterable<string>,
  at = Date.now()
): void {
  if (at >= ledger.clearedAt) {
    ledger.clearedAt = at;
  }
  for (const key of removedKeys) {
    addTombstone(ledger, key, at);
  }
}

function isTombstoned(
  ledger: ThreadLedgerState,
  id: string,
  sendKey: string,
  requestedAt: number
): boolean {
  const tId = ledger.tombstones.get(id);
  if (tId !== undefined && tId >= requestedAt) return true;
  const tKey = ledger.tombstones.get(sendKey);
  if (tKey !== undefined && tKey >= requestedAt) return true;
  return false;
}

function isProtectedLiveWrite(
  ledger: ThreadLedgerState,
  id: string,
  sendKey: string,
  requestedAt: number
): boolean {
  const wId = ledger.liveWrites.get(id) ?? 0;
  const wKey = ledger.liveWrites.get(sendKey) ?? 0;
  return wId >= requestedAt || wKey >= requestedAt;
}

/**
 * Reconciles an incoming server snapshot against live client thread state.
 * - A snapshot may ONLY drop an existing message if it is explicitly being replaced
 *   (`replaceOptimisticId`), tombstoned, or both non-active and last written strictly
 *   before `requestedAt` (and not fenced by `clearedAt`).
 * - Incoming rows tombstoned at or after `requestedAt` are skipped to prevent resurrection.
 * - When `replaceOptimisticId` swaps for `replacementUserId`, the optimistic row's
 *   `sendKey` is carried onto the persisted replacement so UI identity never resets.
 */
export function reconcileThreadSnapshot<T extends LedgerRow>(
  prev: readonly T[],
  snapshot: readonly T[],
  requestedAt: number,
  ledger: ThreadLedgerState,
  opts?: ReconcileOptions
): T[] {
  const replaceId = opts?.replaceOptimisticId;
  const replacementId = opts?.replacementUserId;
  const activeIds = opts?.activeLocalIds;

  const prevById = new Map<string, T>();
  const prevOrder = new Map<string, number>();
  prev.forEach((row, idx) => {
    prevById.set(row.id, row);
    prevOrder.set(row.id, idx);
  });

  const replacingRow = replaceId ? prevById.get(replaceId) : undefined;
  const carriedSendKey = replacingRow ? sendKeyOf(replacingRow) : undefined;

  const snapshotIds = new Set(snapshot.map((r) => r.id));
  const merged = new Map<string, T>();
  const staleAgainstFence = requestedAt < ledger.clearedAt;

  // 1. Apply incoming snapshot rows (skipping tombstoned rows)
  for (const incoming of snapshot) {
    const incomingKey =
      replacementId && incoming.id === replacementId && carriedSendKey
        ? carriedSendKey
        : sendKeyOf(incoming);
    if (isTombstoned(ledger, incoming.id, incomingKey, requestedAt)) {
      continue;
    }
    const existing = prevById.get(incoming.id);
    const nextRow: T =
      incoming.id === replacementId && carriedSendKey
        ? { ...incoming, sendKey: carriedSendKey }
        : existing?.sendKey && !incoming.sendKey
          ? { ...incoming, sendKey: existing.sendKey }
          : existing?.unread && incoming.unread === false
            ? { ...existing, ...incoming }
            : incoming;
    // Preserve explicit local unread=false when server snapshot is older/equal
    if (existing && existing.unread === false && incoming.unread === true) {
      merged.set(incoming.id, { ...nextRow, unread: false });
    } else {
      merged.set(incoming.id, nextRow);
    }
  }

  // 2. Enforce merge-only retention for existing rows without proof of deletion
  for (const existing of prev) {
    if (existing.id === replaceId) {
      // Explicit optimistic swap: if replacement row wasn't present, retain optimistic row safely
      if (replacementId && merged.has(replacementId)) {
        continue;
      }
      if (!replacementId && snapshotIds.size > 0) {
        continue;
      }
    }
    if (merged.has(existing.id)) continue;

    const key = sendKeyOf(existing);
    if (isTombstoned(ledger, existing.id, key, requestedAt)) {
      continue;
    }

    const canDrop =
      !opts?.mergeOnly &&
      !staleAgainstFence &&
      !activeIds?.has(existing.id) &&
      !isProtectedLiveWrite(ledger, existing.id, key, requestedAt);

    if (!canDrop) {
      merged.set(existing.id, existing);
    }
  }

  // 3. VanishGuard: verify no non-tombstoned live-written row vanished unexpectedly
  const vanished: string[] = [];
  for (const existing of prev) {
    if (existing.id === replaceId && replacementId && merged.has(replacementId)) {
      continue;
    }
    if (existing.id === replaceId && !replacementId && snapshotIds.size > 0) {
      continue;
    }
    const key = sendKeyOf(existing);
    if (isTombstoned(ledger, existing.id, key, requestedAt)) continue;
    if (
      (activeIds?.has(existing.id) || isProtectedLiveWrite(ledger, existing.id, key, requestedAt)) &&
      !merged.has(existing.id)
    ) {
      merged.set(existing.id, existing);
      vanished.push(existing.id);
    }
  }
  if (vanished.length > 0) {
    ledger.vanishCount += vanished.length;
    opts?.onVanish?.(vanished);
  }

  // 4. Deduplicate by sendKey when an optimistic row was swapped
  const out = [...merged.values()];
  out.sort((a, b) => {
    const ta = a.createdAt ?? 0;
    const tb = b.createdAt ?? 0;
    if (ta !== tb) return ta - tb;
    const ia = prevOrder.get(a.id) ?? Number.MAX_SAFE_INTEGER;
    const ib = prevOrder.get(b.id) ?? Number.MAX_SAFE_INTEGER;
    return ia - ib;
  });
  return out;
}

function isPrefixMatch<T extends { role: string; content: string }>(
  prefix: readonly T[],
  full: readonly T[]
): boolean {
  if (full.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i]!.role !== full[i]!.role || prefix[i]!.content !== full[i]!.content) {
      return false;
    }
  }
  return true;
}

/**
 * Reconciles ID-less `ChatTurn[]` snapshots (e.g. article companion chat) against
 * live optimistic or in-flight turns so delayed `getArticle` / prefetch calls never
 * clobber newer turns or resurrect cleared history.
 */
export function reconcileChatTurnsSnapshot<T extends { role: string; content: string }>(
  prev: readonly T[],
  snapshot: readonly T[],
  requestedAt: number,
  entry: ChatTurnLedgerEntry
): T[] {
  if (requestedAt < entry.clearedAt) {
    return [...prev];
  }

  const stale = entry.inFlight || requestedAt < entry.lastLiveWriteAt;

  if (!stale) {
    return [...snapshot];
  }
  if (prev.length === 0) {
    return [...snapshot];
  }
  if (snapshot.length > prev.length && isPrefixMatch(prev, snapshot)) {
    return [...snapshot];
  }
  return [...prev];
}
