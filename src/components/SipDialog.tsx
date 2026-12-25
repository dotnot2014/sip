/**
 * [INPUT]: Dialog.autoFocus 控制首个按钮是否取得焦点。tokens 提供主题色。nsh 提供弹窗栈信号与过渡。nsh (Text, View) 与 nsh/base (Dialog)、Icons (Ico, X)
 * [OUTPUT]: 导出 SipToastLayer 和 activeDialogToastSlot。最上层弹窗承接提示与撤销。SipDialog、SipDialogCloseButton、SipDialogFooter、SipDialogSize、openSipDialogCount 与 dismissTopSipDialog
 * [POS]: 全局统一弹窗容器。收敛遮罩点击关闭、Esc 退出、顶部图标关闭和底栏左辅右主动作层级。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { colorScheme, createMotion, effect, reduceMotion, signal, Text, View, type ViewStyle } from "nsh";
import { Dialog } from "nsh/base";
import type { JSX } from "nsh/jsx-runtime";
import { SIP_EASE_BEZIER, SIP_EASE_SNAPPY, sipButtonTransition, sipIconPressStyle } from "../utils/motion";
import { activeThemePalette } from "../utils/tokens";
import { Ico, X } from "./Icons";

export function SipToastLayer(props: {
  toast: () => {
    text: string;
    tone: "info" | "error";
    dialogEpoch: number;
    action?: { label: string; onPress: () => void };
  } | null;
  bottomOffset?: number;
  dimmed?: () => boolean;
  onDismiss: () => void;
  onPause: () => void;
  onResume: () => void;
  testID?: string;
}) {
  return (
    <If when={props.toast()}>
      {(toast) => {
        const motion = createMotion({ enter: "fadeInUp", duration: 220 });
        const isError = () => toast().tone === "error";
        const pal = () => activeThemePalette(colorScheme());
        const fgColor = () => (isError() ? "#FFFFFF" : pal().btnFg);
        const isDimmed = () => Boolean(props.dimmed?.());
        const actionBg = () =>
          isError()
            ? "rgba(255, 255, 255, 0.16)"
            : colorScheme() === "dark"
              ? "rgba(0, 0, 0, 0.12)"
              : "rgba(255, 255, 255, 0.16)";
        return (
          <View
            testID={props.testID ?? "sip-toast"}
            onMouseEnter={() => {
              if (toast().action && !isDimmed()) props.onPause();
            }}
            onMouseLeave={() => {
              if (toast().action && !isDimmed()) props.onResume();
            }}
            class="absolute right-5 rounded-xl px-4 py-2.5 border flex-row items-center gap-2 shadow-xl"
            style={[
              motion.style,
              {
                bottom: props.bottomOffset ?? 20,
                maxWidth: "70%",
                borderCurve: "continuous",
                opacity: isDimmed() ? 0.42 : 1,
                pointerEvents: isDimmed()
                  ? "none"
                  : toast().action
                    ? "auto"
                    : "none",
                backgroundColor: isError() ? "#991B1B" : pal().btnBg,
                borderColor: isError()
                  ? "rgba(248, 113, 113, 0.35)"
                  : pal().border,
                transitionProperty: reduceMotion() ? "none" : "opacity",
                transitionDuration: 150,
                transitionTimingFunction: SIP_EASE_SNAPPY,
              },
            ]}
          >
            <Text
              class="text-[12px] font-medium shrink leading-[18px]"
              style={{ color: fgColor() }}
            >
              {toast().text}
            </Text>
            <If when={Boolean(toast().action)}>
              <View
                testID="sip-toast-action"
                onPress={() => {
                  const act = toast().action;
                  props.onDismiss();
                  act?.onPress();
                }}
                role="button"
                style={{ cursor: "pointer", backgroundColor: actionBg() }}
                class="ml-1 rounded-md px-2.5 py-1 hover:opacity-85 active:opacity-70"
              >
                <Text
                  class="text-[11.5px] font-semibold"
                  style={{ color: fgColor() }}
                >
                  {toast().action?.label}
                </Text>
              </View>
            </If>
          </View>
        );
      }}
    </If>
  );
}

interface ActiveDialogEntry {
  canEscape: () => boolean;
  close: () => void;
}
const activeSipDialogs: ActiveDialogEntry[] = [];
let dialogEpochCounter = 0;
export const openSipDialogCount = signal(0);
export const sipDialogEpoch = signal(0);
export const activeDialogToastSlot = signal<(() => JSX.Element) | null>(null);
const topDialogEntry = signal<ActiveDialogEntry | null>(null);

export function dismissTopSipDialog(): boolean {
  const top = activeSipDialogs[activeSipDialogs.length - 1];
  if (!top) return false;
  if (top.canEscape()) top.close();
  return true;
}

export type SipDialogSize = "sm" | "md" | "lg" | "xl";

const SIZE_WIDTH: Record<SipDialogSize, number> = {
  sm: 420,
  md: 488,
  lg: 560,
  xl: 670,
};

const BACKDROP_TONE = {
  light: "rgba(0,0,0,0.24)",
  default: "rgba(0,0,0,0.32)",
  dark: "rgba(0,0,0,0.46)",
} as const;

export interface SipDialogCloseButtonProps {
  onPress: () => void;
  disabled?: () => boolean;
  testID?: string;
  accessibilityLabel?: string;
}

export function SipDialogCloseButton(props: SipDialogCloseButtonProps) {
  const isDisabled = () => Boolean(props.disabled?.());
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.accessibilityLabel ?? "关闭"}
      onPress={() => {
        if (isDisabled()) return;
        props.onPress();
      }}
      class={`w-7 h-7 rounded-lg items-center justify-center ${
        isDisabled()
          ? "opacity-40"
          : "hover:bg-accent"
      }`}
      activeStyle={sipIconPressStyle(isDisabled())}
      style={{
        flexShrink: 0,
        cursor: isDisabled() ? "not-allowed" : "pointer",
        ...sipButtonTransition(),
      }}
    >
      <Ico
        icon={X}
        size={15}
        strokeWidth={1.85}
        class="text-muted-foreground"
      />
    </View>
  );
}

export interface SipDialogFooterProps {
  left?: JSX.Element;
  right?: JSX.Element;
  class?: string;
}

export function SipDialogFooter(props: SipDialogFooterProps) {
  return (
    <View
      class={`px-5 py-3.5 flex-row flex-wrap items-center gap-2 border-t border-border bg-sidebar ${props.class ?? ""}`}
    >
      <If when={Boolean(props.left)}>
        <View class="flex-row flex-wrap items-center gap-1.5">{props.left}</View>
      </If>
      <View class="flex-1" />
      <If when={Boolean(props.right)}>
        <View class="flex-row flex-wrap items-center gap-2">{props.right}</View>
      </If>
    </View>
  );
}

export interface SipDialogProps {
  open?: boolean | (() => boolean);
  autoFocus?: boolean;
  onClose: () => void;
  title?: string | (() => string);
  subtitle?: string | (() => string);
  titleIcon?: string;
  titleLeading?: JSX.Element;
  headerExtra?: JSX.Element;
  headerDivider?: boolean;
  showClose?: boolean;
  dismissOnBackdrop?: boolean | (() => boolean);
  dismissOnEscape?: boolean | (() => boolean);
  closeDisabled?: () => boolean;
  size?: SipDialogSize;
  width?: number;
  height?: number;
  maxWidth?: ViewStyle["maxWidth"];
  maxHeight?: ViewStyle["maxHeight"];
  backdropTone?: keyof typeof BACKDROP_TONE;
  bodyClass?: string;
  raw?: boolean;
  footerLeft?: JSX.Element;
  footerRight?: JSX.Element;
  testID?: string;
  closeTestID?: string;
  backdropTestID?: string;
  closeLabel?: string;
  role?: "dialog" | "alertdialog";
  children?: JSX.Element;
}

function resolveBool(val: boolean | (() => boolean) | undefined, fallback: boolean): boolean {
  if (val === undefined) return fallback;
  return typeof val === "function" ? val() : val;
}

export function SipDialog(props: SipDialogProps) {
  const isOpen = () => resolveBool(props.open, true);
  const isLocked = () => Boolean(props.closeDisabled?.());
  const canBackdropClose = () => !isLocked() && resolveBool(props.dismissOnBackdrop, true);
  const canEscapeClose = () => !isLocked() && resolveBool(props.dismissOnEscape, true);

  const myEntry: ActiveDialogEntry = {
    canEscape: canEscapeClose,
    close: () => props.onClose(),
  };
  const isTopDialog = () => topDialogEntry() === myEntry;

  effect(() => {
    if (!isOpen()) return;
    activeSipDialogs.push(myEntry);
    openSipDialogCount.set(activeSipDialogs.length);
    topDialogEntry.set(myEntry);
    dialogEpochCounter += 1;
    sipDialogEpoch.set(dialogEpochCounter);
    return () => {
      const idx = activeSipDialogs.lastIndexOf(myEntry);
      if (idx >= 0) activeSipDialogs.splice(idx, 1);
      openSipDialogCount.set(activeSipDialogs.length);
      topDialogEntry.set(activeSipDialogs[activeSipDialogs.length - 1] ?? null);
    };
  });

  const cardMotion = createMotion({
    initial: reduceMotion()
      ? { opacity: 1, translateY: 0, scale: 1 }
      : { opacity: 0, translateY: 8, scale: 0.968 },
  });
  let wasOpen = false;
  effect(() => {
    const open = isOpen();
    if (open && !wasOpen) {
      if (reduceMotion()) {
        cardMotion.reset();
      } else {
        cardMotion.opacity.set(0);
        cardMotion.translateY.set(8);
        cardMotion.scale.set(0.968);
        void cardMotion.play({
          keyframes: {
            opacity: [0, 1],
            translateY: [8, 0],
            scale: [0.968, 1],
          },
          duration: 185,
          easing: SIP_EASE_BEZIER,
        });
      }
    }
    wasOpen = open;
  });

  const resolvedTitle = () =>
    typeof props.title === "function" ? props.title() : (props.title ?? "");
  const resolvedSubtitle = () =>
    typeof props.subtitle === "function" ? props.subtitle() : (props.subtitle ?? "");
  const hasHeader = () =>
    !props.raw &&
    Boolean(props.title !== undefined || props.titleLeading || props.headerExtra);
  const hasFooter = () => !props.raw && Boolean(props.footerLeft || props.footerRight);
  const cardWidth = () => props.width ?? SIZE_WIDTH[props.size ?? "md"];
  const backdropId = () =>
    props.backdropTestID ?? (props.testID ? `${props.testID}-backdrop` : undefined);
  const closeLabel = () => props.closeLabel ?? "关闭";

  return (
    <Dialog
      open={isOpen()}
      autoFocus={props.autoFocus ?? true}
      role={props.role ?? "dialog"}
      accessibilityLabel={resolvedTitle() || closeLabel()}
      closeOnBackdropPress={false}
      closeOnEscape={false}
      onOpenChange={(e) => {
        if (!e.open && canEscapeClose()) props.onClose();
      }}
      animation="fade"
      backdropStyle={{ backgroundColor: BACKDROP_TONE[props.backdropTone ?? "default"] }}
      class="flex-1 items-center justify-center p-4"
    >
      <View
        testID={backdropId()}
        role="button"
        focusable={false}
        accessibilityLabel={closeLabel()}
        class="absolute inset-0"
        onPress={() => {
          if (canBackdropClose()) props.onClose();
        }}
      />
      <View
        testID={props.testID}
        focusable={false}
        onPress={() => {}}
        style={[
          cardMotion.style,
          {
            width: cardWidth(),
            maxWidth: props.maxWidth ?? "92%",
            maxHeight: props.maxHeight ?? "90%",
            borderCurve: "continuous",
            ...(props.height ? { height: props.height } : {}),
          },
        ]}
        class="bg-popover text-foreground border border-border rounded-2xl shadow-2xl overflow-hidden"
      >
        <If when={hasHeader()}>
          <View
            class={`px-5 py-3.5 flex-row items-center gap-2.5 ${
              props.headerDivider !== false
                ? "border-b border-border"
                : ""
            }`}
          >
            <If when={Boolean(props.titleLeading)}>{props.titleLeading}</If>
            <If when={!props.titleLeading && Boolean(props.titleIcon)}>
              <Ico
                icon={props.titleIcon!}
                size={15}
                class="text-muted-foreground"
              />
            </If>
            <View class="flex-1 min-w-0">
              <If when={Boolean(resolvedTitle())}>
                <Text class="text-[15px] font-semibold leading-[20px] line-clamp-1 text-foreground">
                  {resolvedTitle()}
                </Text>
              </If>
              <If when={Boolean(resolvedSubtitle())}>
                <Text class="text-[11.5px] leading-[16px] line-clamp-1 text-muted-foreground mt-0.5">
                  {resolvedSubtitle()}
                </Text>
              </If>
            </View>
            <If when={Boolean(props.headerExtra)}>
              <View class="flex-row items-center gap-1.5">{props.headerExtra}</View>
            </If>
            <If when={props.showClose !== false}>
              <If when={Boolean(props.headerExtra)}>
                <View class="w-px h-3.5 bg-border" />
              </If>
              <SipDialogCloseButton
                testID={props.closeTestID}
                accessibilityLabel={closeLabel()}
                disabled={isLocked}
                onPress={props.onClose}
              />
            </If>
          </View>
        </If>

        <If
          when={Boolean(props.raw)}
          else={
            <View
              class={
                props.bodyClass ??
                (props.height ? "flex-1 min-h-0 px-5 py-4 gap-3.5" : "px-5 py-4 gap-3.5")
              }
            >
              {props.children}
            </View>
          }
        >
          {props.children}
        </If>

        <If when={hasFooter()}>
          <SipDialogFooter left={props.footerLeft} right={props.footerRight} />
        </If>
      </View>
      <If when={Boolean(activeDialogToastSlot()) && isTopDialog()}>
        {() => activeDialogToastSlot()?.()}
      </If>
    </Dialog>
  );
}
