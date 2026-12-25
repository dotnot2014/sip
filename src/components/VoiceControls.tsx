/**
 * [INPUT]: voiceInput 提供录音阶段、实时音量和待插入文字。i18n 和主题提供界面文案与配色。
 * [OUTPUT]: VoiceButton 保持原位接收点按和长按。VoiceStatus 显示进度和恢复操作。
 * [POS]: 伴读输入框与练习题共用同一组控件。录音时不增加悬浮层。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { reduceMotion, signal, Text, View } from "nsh";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Ico, Check, Mic, RotateCcw, Settings, X } from "./Icons";
import { SipTooltip } from "./SipTooltip";
import { SipSpinner } from "./SipArt";
import { VOICE_LIMIT, type createVoiceInput } from "./voiceInput";

type Voice = ReturnType<typeof createVoiceInput>;
type Controls = { voice: Voice; id: string };

function elapsed(seconds: number) {
  if (seconds >= VOICE_LIMIT - 10) return t("dictation.left", { n: Math.max(0, VOICE_LIMIT - seconds) });
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function message(v: Voice) {
  switch (v.phase()) {
    case "opening": return t("dictation.opening");
    case "approve": return t("dictation.approve", { service: v.service() });
    case "transcribing": return t("dictation.transcribing");
    case "review": return v.pending();
    case "error": return t(`dictation.${v.issue()}` as const);
    default: return "";
  }
}

function needsSettings(v: Voice) {
  return v.phase() === "error" && (v.issue() === "setup" || v.issue() === "permission");
}

export function VoiceStatus(props: Controls) {
  const v = props.voice;
  const wide = signal(false);
  const quiet = () => !v.hasSound() && v.seconds() >= 5;
  const bars = Array.from({ length: 14 }, (_, i) => i);
  const height = (index: number) => {
    const values = v.peaks();
    const level = reduceMotion() ? values.at(-1) : values[values.length - bars.length + index];
    return 3 + Math.round(17 * (level ?? 0));
  };
  return (
    <View testID={props.id + "-" + v.phase()} class="flex-1 min-w-0 flex-row gap-2 items-center"
      onLayout={e => wide.set(e.bounds.size.width >= 390)}>
      <If when={v.phase() === "recording"} else={
        <View class="flex-1 min-w-0">
          <If when={v.phase() === "review"}>
            <Text class="text-[11px] font-medium text-sip-accent">{t("dictation.review")}</Text>
          </If>
          <Text class="text-[12px] leading-[17px] text-foreground line-clamp-3"
            tooltip={<SipTooltip label={() => message(v)} />}>{message(v)}</Text>
        </View>
      }>
        <View class="h-6 flex-row gap-0.5 items-center" style={{ flexShrink: 0 }}>
          <Each of={bars}>{i => <View class="w-0.5 rounded-full bg-sip-dot" style={{ height: height(i()) }} />}</Each>
        </View>
        <Text class={v.seconds() >= VOICE_LIMIT - 10 ? "text-[12px] font-medium text-sip-accent" : "text-[12px] font-medium text-foreground"}>
          {elapsed(v.seconds())}
        </Text>
        <Text class="flex-1 min-w-0 line-clamp-2 text-[12px] text-muted-foreground">
          {quiet() ? t("dictation.silent") : v.service() || t("dictation.listening")}
        </Text>
        <If when={wide() && !quiet()}>
          <Text class="text-[11px] text-muted-foreground">{t("dictation.keys")}</Text>
        </If>
      </If>
    </View>
  );
}

export function VoiceButton(props: Controls) {
  const v = props.voice;
  const waiting = () => v.phase() === "opening" || v.phase() === "transcribing";
  const label = () => {
    switch (v.phase()) {
      case "idle": return t("dictation.start");
      case "approve": return t("dictation.allow");
      case "review": return t("dictation.insert");
      case "error": return needsSettings(v) ? t("dictation.settings") : t("dictation.retry");
      case "recording": return t("dictation.finish");
      default: return message(v);
    }
  };
  const glyph = () => {
    if (!v.active()) return Mic;
    if (needsSettings(v)) return Settings;
    if (v.phase() === "error") return RotateCcw;
    return Check;
  };
  return (
    <View testID={props.id + "-mic"} role="button" focusable={false}
      accessibilityLabel={label()}
      tooltip={<SipTooltip label={() => v.active() ? label() : t("dictation.hint")}
        shortcut={() => v.phase() === "recording" ? "Enter" : !v.active() ? "Mod+Shift+M" : undefined} />}
      onPressDown={v.pressDown} onLongPress={v.longPress} onPressUp={v.pressUp} onPress={v.press}
      style={{ cursor: waiting() ? "default" : "pointer", flexShrink: 0 }}
      class={v.active() && !waiting()
        ? "h-7 w-7 rounded-full bg-primary items-center justify-center hover:opacity-90 active:opacity-75"
        : "h-7 w-7 rounded-full items-center justify-center hover:bg-accent active:opacity-75"}>
      <If when={waiting()} else={
        <Ico icon={glyph()} size={v.active() ? 14 : 16}
          class={v.active() ? "text-primary-foreground" : "text-muted-foreground"} />
      }>
        <SipSpinner size={15} color={SIP_ACCENT.mark} trackColor="rgba(130,130,130,0.18)" />
      </If>
    </View>
  );
}

export function CancelVoice(props: Controls) {
  return (
    <View testID={props.id + "-cancel"} role="button" focusable={false}
      accessibilityLabel={t("dictation.cancel")} onPress={props.voice.cancel}
      tooltip={<SipTooltip label={() => t("dictation.cancel")} shortcut="Esc" />}
      style={{ cursor: "pointer", flexShrink: 0 }}
      class="h-7 w-7 rounded-full items-center justify-center hover:bg-accent active:opacity-75">
      <Ico icon={X} size={15} class="text-muted-foreground" />
    </View>
  );
}
