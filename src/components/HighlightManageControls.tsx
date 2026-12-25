/**
 * [INPUT]: HighlightItem 与 appStore 改色/改想法/删除动作、selection 划线记忆色。依赖 textHighlights、highlightOverlap 与 SipButton。
 * [OUTPUT]: 共用轻量管理组件 HighlightColorDotPicker、HighlightDeleteConfirmStrip、HighlightDeleteAction 与电子书原地浮条 BookHighlightPopover。
 * [POS]: 统一电子书单击浮条、SelectionBar 与三处笔记栏/金句库的 5 色原地改色与有想法防误删交互，严禁使用阻塞模态框或原生 confirm。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, cleanup, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  deleteHighlightById,
  notify,
  updateHighlightColorById,
  updateHighlightNoteById,
} from "../store/appStore";
import { setHighlightColor, type HighlightColorId } from "../store/selection";
import type { HighlightItem } from "../types";
import { hasHighlightThought, isEditableHighlight } from "../utils/highlightOverlap";
import { t } from "../utils/i18n";
import {
  sipButtonTransition,
  sipEnterMotion,
  sipIconPressStyle,
  sipPressStyle,
} from "../utils/motion";
import {
  HIGHLIGHT_PALETTE,
  parseHighlightColor,
  stripHighlightColorTag,
} from "../utils/textHighlights";
import { Copy, Ico, PanelRightOpen, PenLine, Trash2 } from "./Icons";
import { SipButton } from "./SipButton";

const ink = "text-[#322F2B] dark:text-[#F1EDE7]";
const accent = "text-[#AC4708] dark:text-[#FFAA68]";
const muted = "text-[12px] leading-[19px] text-[#756F68] dark:text-[#B6B0A7]";
const hover = "rounded-lg hover:bg-black/[0.05] dark:hover:bg-white/[0.09]";

export function HighlightDeleteConfirmStrip(props: {
  busy: () => boolean;
  onConfirm: () => void;
  onCancel: () => void;
  testIDPrefix: string;
  compact?: boolean;
}) {
  return (
    <View
      testID={`${props.testIDPrefix}-delete-confirm`}
      class={
        props.compact
          ? "flex-row items-center gap-1.5 rounded-lg bg-[#FEF2F2] dark:bg-[#351A1C] border border-[#FECACA] dark:border-[#5C2629] px-2 py-1"
          : "flex-row items-center justify-between gap-2 rounded-lg bg-[#FEF2F2] dark:bg-[#351A1C] border border-[#FECACA] dark:border-[#5C2629] px-2.5 py-1.5"
      }
    >
      <Text class="text-[11.5px] leading-[17px] text-[#991B1B] dark:text-[#FCA5A5] flex-1 min-w-0">
        {t("highlight.deleteWithThoughtConfirm")}
      </Text>
      <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
        <SipButton
          label={t("highlights.cancel")}
          size="xs"
          variant="ghost"
          testID={`${props.testIDPrefix}-delete-cancel`}
          disabled={props.busy}
          onPress={props.onCancel}
        />
        <SipButton
          label={t("highlight.confirmDelete")}
          size="xs"
          variant="danger"
          testID={`${props.testIDPrefix}-delete-confirm-btn`}
          loading={props.busy}
          onPress={props.onConfirm}
        />
      </View>
    </View>
  );
}

export function HighlightColorDotPicker(props: {
  highlight: () => HighlightItem;
  size?: number;
  showLabel?: boolean;
  labelFontSize?: number;
  testIDPrefix?: string;
}) {
  const open = signal(false);
  const busy = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  const editable = () => isEditableHighlight(props.highlight());
  const pal = () => parseHighlightColor(props.highlight().color, props.highlight().note || "");
  const dotSize = () => props.size ?? 8;
  const prefix = () => props.testIDPrefix || `hl-color-${props.highlight().id}`;

  async function pick(colorId: HighlightColorId) {
    if (busy() || !editable()) return;
    if (pal().id === colorId) {
      open.set(false);
      return;
    }
    const id = props.highlight().id;
    busy.set(true);
    try {
      const ok = await updateHighlightColorById(id, colorId);
      if (ok) {
        setHighlightColor(colorId);
        if (alive) open.set(false);
      }
    } finally {
      if (alive) busy.set(false);
    }
  }

  return (
    <View class="flex-row items-center gap-1.5">
      <If
        when={editable()}
        else={
          <View class="flex-row items-center gap-1.5">
            <View
              class="rounded-full"
              style={{
                width: dotSize(),
                height: dotSize(),
                backgroundColor: pal().dot,
                flexShrink: 0,
              }}
            />
            <If when={Boolean(props.showLabel)}>
              <Text
                class="text-muted-foreground"
                style={props.labelFontSize ? { fontSize: props.labelFontSize } : undefined}
              >
                {pal().label}
              </Text>
            </If>
          </View>
        }
      >
        <View
          role="button"
          testID={`${prefix()}-trigger`}
          accessibilityLabel={t("highlight.changeColor")}
          accessibilityState={{ expanded: open(), disabled: busy() }}
          activeStyle={sipIconPressStyle(false)}
          style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.55 : 1, ...sipButtonTransition() }}
          class="flex-row items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-black/[0.05] dark:hover:bg-white/[0.09]"
          onPress={() => {
            if (!busy()) open.update((v) => !v);
          }}
        >
          <View
            class="rounded-full border border-black/15 dark:border-white/25"
            style={{
              width: dotSize(),
              height: dotSize(),
              backgroundColor: pal().dot,
              flexShrink: 0,
            }}
          />
          <If when={Boolean(props.showLabel)}>
            <Text
              class="text-muted-foreground"
              style={props.labelFontSize ? { fontSize: props.labelFontSize } : undefined}
            >
              {pal().label}
            </Text>
          </If>
        </View>
        <If when={open()}>
          <View
            testID={`${prefix()}-palette`}
            class="flex-row items-center gap-1 rounded-full bg-secondary/75 dark:bg-secondary/60 px-1.5 py-0.5 border border-border/70"
          >
            <Each of={HIGHLIGHT_PALETTE}>
              {(c) => {
                const selected = () => pal().id === c().id;
                return (
                  <View
                    role="button"
                    testID={`${prefix()}-${c().id}`}
                    accessibilityLabel={c().label}
                    accessibilityState={{ selected: selected(), disabled: busy() }}
                    activeStyle={sipPressStyle(false, 0.9)}
                    style={{
                      cursor: busy() ? "default" : "pointer",
                      opacity: busy() ? 0.55 : 1,
                      ...sipButtonTransition(),
                    }}
                    class={
                      "p-0.5 rounded-full border " +
                      (selected() ? "border-sip-dot" : "border-transparent hover:border-border")
                    }
                    onPress={() => void pick(c().id)}
                  >
                    <View
                      class="rounded-full border border-black/15 dark:border-white/20"
                      style={{ width: 12, height: 12, backgroundColor: c().dot }}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </If>
    </View>
  );
}

export function HighlightDeleteAction(props: {
  highlight: () => HighlightItem;
  iconSize?: number;
  buttonClass?: string;
  testIDPrefix?: string;
  onDeleted?: () => void;
}) {
  const confirming = signal(false);
  const busy = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  const editable = () => isEditableHighlight(props.highlight());
  const prefix = () => props.testIDPrefix || `hl-del-${props.highlight().id}`;

  async function executeDelete(withThought: boolean) {
    if (busy() || !editable()) return;
    const id = props.highlight().id;
    busy.set(true);
    try {
      const ok = await deleteHighlightById(
        id,
        withThought ? t("highlight.removedWithThought") : t("highlight.removed")
      );
      if (ok) {
        if (alive) confirming.set(false);
        props.onDeleted?.();
      }
    } finally {
      if (alive) busy.set(false);
    }
  }

  function handlePress() {
    if (busy() || !editable()) return;
    const hl = props.highlight();
    if (hasHighlightThought(hl)) {
      confirming.set(true);
      return;
    }
    void executeDelete(false);
  }

  return (
    <If when={editable()}>
      <If
        when={confirming()}
        else={
          <View
            role="button"
            testID={`${prefix()}-btn`}
            accessibilityLabel={t("highlight.remove")}
            accessibilityState={{ disabled: busy() }}
            activeStyle={sipIconPressStyle(false)}
            style={{
              cursor: busy() ? "default" : "pointer",
              opacity: busy() ? 0.55 : 1,
              ...sipButtonTransition(),
            }}
            class={
              props.buttonClass ??
              "p-1 rounded hover:bg-[#FEE2E2] dark:hover:bg-[#3B1818] active:opacity-75"
            }
            onPress={handlePress}
          >
            <Ico icon={Trash2} size={props.iconSize ?? 11.5} class="text-muted-foreground" />
          </View>
        }
      >
        <View
          testID={`${prefix()}-confirm`}
          class="flex-row items-center gap-1 rounded-lg bg-[#FEF2F2] dark:bg-[#351A1C] border border-[#FECACA] dark:border-[#5C2629] px-1.5 py-0.5"
        >
          <Text class="text-[11px] text-[#991B1B] dark:text-[#FCA5A5]">
            {t("highlight.deleteWithThoughtShort")}
          </Text>
          <View
            role="button"
            testID={`${prefix()}-confirm-btn`}
            accessibilityLabel={t("highlight.confirmDelete")}
            style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.55 : 1 }}
            class="rounded px-1.5 py-0.5 bg-[#DC2626] hover:opacity-90"
            onPress={() => void executeDelete(true)}
          >
            <Text class="text-[11px] font-medium text-white">{t("highlight.confirmDelete")}</Text>
          </View>
          <View
            role="button"
            testID={`${prefix()}-cancel`}
            accessibilityLabel={t("highlights.cancel")}
            style={{ cursor: busy() ? "default" : "pointer", opacity: busy() ? 0.55 : 1 }}
            class="rounded px-1.5 py-0.5 hover:bg-black/[0.06] dark:hover:bg-white/[0.08]"
            onPress={() => {
              if (!busy()) confirming.set(false);
            }}
          >
            <Text class="text-[11px] text-muted-foreground">{t("highlights.cancel")}</Text>
          </View>
        </View>
      </If>
    </If>
  );
}

type BookHighlightPanel = "note" | "confirmDelete" | null;

export function BookHighlightPopover(props: {
  highlight: () => HighlightItem;
  onClose: () => void;
  onViewInInspector: () => void;
}) {
  const panel = signal<BookHighlightPanel>(null);
  const draft = signal("");
  const draftHeight = signal(72);
  const busy = signal(false);
  let alive = true;
  cleanup(() => {
    alive = false;
  });

  // Reset inline panel when switching to a different highlight
  let lastId = props.highlight().id;
  effect(() => {
    const curId = props.highlight().id;
    if (curId !== lastId) {
      lastId = curId;
      panel.set(null);
      draft.set("");
      draftHeight.set(72);
    }
  });

  const editable = () => isEditableHighlight(props.highlight());
  const pal = () => parseHighlightColor(props.highlight().color, props.highlight().note || "");
  const cleanNote = () => stripHighlightColorTag(props.highlight().note || "");
  const hasThought = () => cleanNote().length > 0;
  const barMotion = sipEnterMotion({ scale: 0.97, y: 4, duration: 130 });

  async function handleColorPick(colorId: HighlightColorId) {
    if (busy() || !editable()) return;
    const hl = props.highlight();
    if (pal().id === colorId) {
      setHighlightColor(colorId);
      return;
    }
    busy.set(true);
    try {
      const ok = await updateHighlightColorById(hl.id, colorId);
      if (ok) {
        setHighlightColor(colorId);
      }
    } finally {
      if (alive) busy.set(false);
    }
  }

  async function executeDelete(withThought: boolean) {
    if (busy() || !editable()) return;
    const hl = props.highlight();
    busy.set(true);
    try {
      const ok = await deleteHighlightById(
        hl.id,
        withThought ? t("highlight.removedWithThought") : t("highlight.removed")
      );
      if (ok && alive) {
        props.onClose();
      }
    } finally {
      if (alive) busy.set(false);
    }
  }

  function handleDeleteClick() {
    if (busy() || !editable()) return;
    if (hasThought()) {
      panel.set(panel() === "confirmDelete" ? null : "confirmDelete");
      return;
    }
    void executeDelete(false);
  }

  function toggleNoteEditor() {
    if (busy() || !editable()) return;
    if (panel() === "note") {
      panel.set(null);
      return;
    }
    draft.set(cleanNote());
    draftHeight.set(72);
    panel.set("note");
  }

  async function handleSaveNote() {
    if (busy() || !editable()) return;
    const hl = props.highlight();
    busy.set(true);
    try {
      const ok = await updateHighlightNoteById(hl.id, draft());
      if (ok && alive) {
        panel.set(null);
      }
    } finally {
      if (alive) busy.set(false);
    }
  }

  function handleCopy() {
    const text = props.highlight().quoteOrig;
    void Clipboard.write({ text })
      .then(() => notify("已复制"))
      .catch(() => notify("复制失败", "error"));
    props.onClose();
  }

  return (
    <View
      testID="book-highlight-popover"
      class="bg-card border border-border rounded-xl p-1.5 shadow-lg"
      style={[barMotion.style, { maxWidth: 460, borderCurve: "continuous" }]}
    >
      <View class="flex-row items-center gap-0.5">
        <If
          when={editable()}
          else={
            <View class="flex-row items-center gap-1.5 px-2">
              <View
                class="rounded-full"
                style={{ width: 8, height: 8, backgroundColor: pal().dot }}
              />
              <Text class="text-[11.5px] font-medium text-muted-foreground">
                {t("highlights.kindWeRead")}
              </Text>
            </View>
          }
        >
          <View class="flex-row items-center gap-1 px-1">
            <Each of={HIGHLIGHT_PALETTE}>
              {(c) => {
                const selected = () => pal().id === c().id;
                return (
                  <View
                    role="button"
                    testID={`book-hl-color-${c().id}`}
                    accessibilityLabel={c().label}
                    accessibilityState={{ selected: selected(), disabled: busy() }}
                    activeStyle={busy() ? undefined : sipPressStyle(false, 0.9)}
                    style={{
                      cursor: busy() ? "default" : "pointer",
                      opacity: busy() ? 0.55 : 1,
                      ...sipButtonTransition(),
                    }}
                    class={
                      "p-0.5 rounded-full border-2 " +
                      (selected() ? "border-sip-dot" : "border-transparent hover:border-border")
                    }
                    onPress={() => void handleColorPick(c().id)}
                  >
                    <View
                      class="rounded-full border border-black/15 dark:border-white/20"
                      style={{ width: 14, height: 14, backgroundColor: c().dot }}
                    />
                  </View>
                );
              }}
            </Each>
          </View>
          <View class="w-px h-4 mx-1 bg-border" />
          <View
            role="button"
            testID="book-hl-delete"
            accessibilityLabel={t("highlight.remove")}
            accessibilityState={{ disabled: busy() }}
            activeStyle={busy() ? undefined : sipPressStyle(false, 0.96)}
            style={{
              cursor: busy() ? "default" : "pointer",
              minHeight: 30,
              opacity: busy() ? 0.55 : 1,
              ...sipButtonTransition(),
            }}
            class={
              "flex-row items-center gap-1 px-2 " +
              (busy() ? "rounded-lg" : hover) +
              (panel() === "confirmDelete" ? " bg-[#FEE2E2] dark:bg-[#3B1818]" : "")
            }
            onPress={handleDeleteClick}
          >
            <Ico icon={Trash2} size={14} class={panel() === "confirmDelete" ? "text-[#DC2626] dark:text-[#FCA5A5]" : ink} />
            <Text class={"text-[12px] font-medium " + (panel() === "confirmDelete" ? "text-[#DC2626] dark:text-[#FCA5A5]" : ink)}>
              {t("highlight.remove")}
            </Text>
          </View>
          <View
            role="button"
            testID="book-hl-note"
            accessibilityLabel={hasThought() ? t("highlight.thought") : t("highlight.addThought")}
            accessibilityState={{ expanded: panel() === "note", disabled: busy() }}
            activeStyle={busy() ? undefined : sipPressStyle(false, 0.96)}
            style={{
              cursor: busy() ? "default" : "pointer",
              minHeight: 30,
              opacity: busy() ? 0.55 : 1,
              ...sipButtonTransition(),
            }}
            class={
              "flex-row items-center gap-1 px-2 " +
              (busy() ? "rounded-lg" : hover) +
              (panel() === "note" ? " bg-sip-dot/12" : "")
            }
            onPress={toggleNoteEditor}
          >
            <Ico icon={PenLine} size={14} class={panel() === "note" ? accent : ink} />
            <Text class={"text-[12px] font-medium " + (panel() === "note" ? accent : ink)}>
              {hasThought() ? t("highlight.thought") : t("highlight.addThought")}
            </Text>
            <If when={hasThought()}>
              <View class="w-1.5 h-1.5 rounded-full bg-sip-dot" />
            </If>
          </View>
        </If>

        <View class="w-px h-4 mx-1 bg-border" />
        <View
          role="button"
          testID="book-hl-copy"
          accessibilityLabel={t("selection.copy")}
          activeStyle={sipPressStyle(false, 0.96)}
          style={{ cursor: "pointer", minHeight: 30, ...sipButtonTransition() }}
          class={"flex-row items-center gap-1 px-2 " + hover}
          onPress={handleCopy}
        >
          <Ico icon={Copy} size={14} class={ink} />
          <Text class={"text-[12px] font-medium " + ink}>{t("selection.copy")}</Text>
        </View>
        <View
          role="button"
          testID="book-hl-inspector"
          accessibilityLabel={t("highlight.viewInNotes")}
          activeStyle={sipIconPressStyle(false)}
          style={{ cursor: "pointer", minHeight: 30, ...sipButtonTransition() }}
          class={"items-center justify-center px-2 " + hover}
          onPress={props.onViewInInspector}
        >
          <Ico icon={PanelRightOpen} size={14} class={muted} />
        </View>
      </View>

      <If when={!editable() && hasThought()}>
        <View class="border-t border-border mt-1.5 pt-1.5 px-2 pb-1">
          <Text testID="book-hl-readonly-note" class="text-[12px] leading-[18px] text-foreground/85">
            {cleanNote()}
          </Text>
        </View>
      </If>

      <If when={editable() && panel() === "confirmDelete"}>
        <View class="border-t border-border mt-1.5 pt-1.5">
          <HighlightDeleteConfirmStrip
            busy={busy}
            testIDPrefix="book-hl"
            onConfirm={() => void executeDelete(true)}
            onCancel={() => {
              if (!busy()) panel.set(null);
            }}
          />
        </View>
      </If>

      <If when={editable() && panel() === "note"}>
        <View class="border-t border-border mt-1.5 pt-1.5 gap-2 px-1 pb-1" style={{ width: 328, maxWidth: "100%" }}>
          <Input
            testID="book-hl-draft"
            multiline
            autoFocus
            value={draft()}
            placeholder="写下想法，支持多行 Markdown…"
            onChange={(e) => draft.set(e.value)}
            onContentSizeChange={(e) =>
              draftHeight.set(Math.max(72, Math.min(180, Math.ceil(e.size.height) + 14)))
            }
            style={{ height: draftHeight(), lineHeight: 20 }}
            class={"w-full rounded-lg border border-border/75 bg-background px-2.5 py-2 text-[12.5px] " + ink}
          />
          <View class="flex-row items-center justify-between gap-2">
            <Text class="text-[10.5px] text-muted-foreground">支持 Markdown · 回车换行</Text>
            <View class="flex-row items-center gap-1.5">
              <SipButton
                label={t("highlights.cancel")}
                size="xs"
                variant="ghost"
                disabled={busy}
                onPress={() => panel.set(null)}
              />
              <SipButton
                label="保存"
                size="xs"
                variant="primary"
                testID="book-hl-save-note"
                loading={busy}
                onPress={() => void handleSaveNote()}
              />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
