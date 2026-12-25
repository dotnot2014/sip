/**
 * [INPUT]: depends on signal from "nsh", sipApi from "../api/client", SipUiUserState from "../utils/sipUi"
 * [OUTPUT]: exports buildSipUiCardKey, hydrateSipUiStates, getSipUiCardState, updateSipUiCardState, commitSipUiPreviewState, and resetSipUiStateForTest
 * [POS]: Cross-surface reactive Signal mirror + 200ms debounced SQLite persistence for Sip Learning UI cards (assistant, article, book, media)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { signal, type Signal } from "nsh";
import { sipApi } from "../api/client";
import type { SipUiKind, SipUiUserState } from "../utils/sipUi";

export type SipUiSurface = "assistant" | "article" | "book" | "media";

export interface SipUiCardMeta {
  surface: SipUiSurface;
  scopeId: string;
  messageId: string;
  cardIndex: number;
  contentHash: string;
  kind: SipUiKind;
  /** When true (streaming / preview), state updates remain in-memory only until committed. */
  preview?: boolean;
}

const stateSignals = new Map<string, Signal<SipUiUserState>>();
const contentHashes = new Map<string, string>();
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const hydratedScopes = new Set<string>();

export function buildSipUiCardKey(
  surface: SipUiSurface,
  scopeId: string,
  messageId: string,
  cardIndex: number
): string {
  return `${surface}:${scopeId || "default"}:${messageId || "anon"}:${cardIndex}`;
}

function getOrCreateSignal(cardKey: string): Signal<SipUiUserState> {
  let sig = stateSignals.get(cardKey);
  if (!sig) {
    sig = signal<SipUiUserState>({});
    stateSignals.set(cardKey, sig);
  }
  return sig;
}

/** Reactive read of a card's persisted/local interaction state. Invalidates automatically if contentHash changes. */
export function getSipUiCardState(meta: SipUiCardMeta): SipUiUserState {
  const key = buildSipUiCardKey(meta.surface, meta.scopeId, meta.messageId, meta.cardIndex);
  const sig = getOrCreateSignal(key);
  const current = sig();
  const recordedHash = contentHashes.get(key);
  if (recordedHash && recordedHash !== meta.contentHash) {
    // Content changed (e.g. regenerated turn) -> preserve evolved revisions only when same base, otherwise reset
    return {};
  }
  return current;
}

function schedulePersist(meta: SipUiCardMeta, cardKey: string, nextState: SipUiUserState) {
  if (meta.preview) return;
  const existing = debounceTimers.get(cardKey);
  if (existing !== undefined) clearTimeout(existing);
  const timer = setTimeout(() => {
    debounceTimers.delete(cardKey);
    void sipApi
      .saveAiCardState({
        cardKey,
        surface: meta.surface,
        scopeId: meta.scopeId || "default",
        messageId: meta.messageId || "anon",
        contentHash: meta.contentHash,
        kind: meta.kind,
        stateJson: JSON.stringify(nextState),
      })
      .catch(() => {
        // Offline / test fallback: keep memory state intact without throwing
      });
  }, 200);
  debounceTimers.set(cardKey, timer);
}

/** Optimistically updates a card's interactive state in <1ms and debounces SQLite persistence. */
export function updateSipUiCardState(
  meta: SipUiCardMeta,
  updater: (prev: SipUiUserState) => SipUiUserState
): SipUiUserState {
  const key = buildSipUiCardKey(meta.surface, meta.scopeId, meta.messageId, meta.cardIndex);
  const sig = getOrCreateSignal(key);
  const prevHash = contentHashes.get(key);
  const base = prevHash && prevHash !== meta.contentHash ? {} : sig();
  const next: SipUiUserState = {
    ...updater(base),
    updatedAt: Date.now(),
  };
  contentHashes.set(key, meta.contentHash);
  sig.set(next);
  schedulePersist(meta, key, next);
  return next;
}

/** Hydrates all persisted card states for a conversation scope in a single RPC. */
export async function hydrateSipUiStates(
  surface: SipUiSurface,
  scopeId: string,
  force = false
): Promise<void> {
  const scopeKey = `${surface}:${scopeId || "default"}`;
  if (!force && hydratedScopes.has(scopeKey)) return;
  hydratedScopes.add(scopeKey);
  try {
    const res = await sipApi.getAiCardStates({
      surface,
      scopeId: scopeId || "default",
    });
    for (const row of res.items ?? []) {
      const sig = getOrCreateSignal(row.cardKey);
      let parsed: SipUiUserState = {};
      try {
        parsed = JSON.parse(row.stateJson || "{}") as SipUiUserState;
      } catch {
        continue;
      }
      contentHashes.set(row.cardKey, row.contentHash);
      sig.set(parsed);
    }
  } catch {
    hydratedScopes.delete(scopeKey);
  }
}

/** Commits any preview-only in-memory state once a streaming message seals with a stable ID. */
export function commitSipUiPreviewState(meta: SipUiCardMeta): void {
  const key = buildSipUiCardKey(meta.surface, meta.scopeId, meta.messageId, meta.cardIndex);
  const sig = stateSignals.get(key);
  if (!sig) return;
  const val = sig();
  if (!val || Object.keys(val).length === 0) return;
  schedulePersist({ ...meta, preview: false }, key, val);
}

/** Record an explicit card-to-learning-object binding (note/highlight/vocab). */
export function recordSipUiBinding(params: {
  meta: SipUiCardMeta;
  itemId: string;
  targetKind: "highlight" | "vocab" | "note";
  targetId: string;
  anchorJson?: string;
}): void {
  const cardKey = buildSipUiCardKey(
    params.meta.surface,
    params.meta.scopeId,
    params.meta.messageId,
    params.meta.cardIndex
  );
  void sipApi
    .addAiCardBinding({
      cardKey,
      itemId: params.itemId,
      targetKind: params.targetKind,
      targetId: params.targetId,
      anchorJson: params.anchorJson,
    })
    .catch(() => {});
}

export function resetSipUiStateForTest(): void {
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
  stateSignals.clear();
  contentHashes.clear();
  hydratedScopes.clear();
}
