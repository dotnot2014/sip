/**
 * [INPUT]: appIcons 提供挑战进度。textHighlights 提供同一套五色。
 * [OUTPUT]: 六款图标可点选。未解锁时展示足迹、色盘、计时和拼片。
 * [POS]: 外观设置的图标卡片。复用图标奖励的选择和进度。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, signal, Text, View } from "nsh";
import { platform } from "os";
import type { AppIconId } from "../api/client";
import { activeIcon, iconFailed, iconIds, marks, pendingIcon, shelf, updateIcons } from "../store/appIcons";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { settingAnchor } from "./SettingsJump";
import { HIGHLIGHT_PALETTE } from "../utils/textHighlights";
import { Check, Ico, RefreshCw } from "./Icons";

const label = (id: AppIconId) => t(`iconShelf.${id}`);
const entry = (id: AppIconId) => shelf()?.items.find(item => item.id === id);
const unlocked = (id: AppIconId) => id === "orange" || id === "classic" || !!entry(id)?.unlocked;
const usage = () => platform() === "macos" ? t("iconShelf.dock") : t("iconShelf.local");
function progress(id: AppIconId) {
  const item = entry(id);
  if (!item) return "…";
  return `${item.value} / ${item.goal}`;
}

// 七枚拼片沿 S 的笔画依次点亮。完成一天点亮一枚。
const pieces = [
  [16,0,7],[0,0,15],[0,8,7],[0,16,23],[16,24,7],[8,32,15],[0,32,7],
];
const slots = [0,1,2];
const elapsed = (index:number) => shelf()?.tracks[index] ?? 0;
const clock = (sec:number) => Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2,"0");

function QuestMeter(props: { id: AppIconId }) {
  const count = () => entry(props.id)?.value ?? 0;
  return (
    <View class="flex-row items-center justify-center shrink-0">
      <If when={props.id === "porcelain"}>
        <View class="flex-row gap-1 items-center" testID="quest-palette">
          <Each of={HIGHLIGHT_PALETTE}>
            {(color) => {
              const found = () => !!shelf()?.colors.includes(color().id);
              return (
                <View class="rounded-full items-center justify-center border-2"
                  style={{width:19,height:19,borderColor:color().dot,backgroundColor:found()?color().dot:"transparent"}}>
                  <If when={found()}><Ico icon={Check} size={12} class="text-white" /></If>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
      <If when={props.id === "straw"}>
        <View class="flex-row gap-2" testID="quest-drinks">
          <Each of={slots}>
            {(index) => (
              <View class="gap-1 items-center">
                <Text class="text-[11px] text-muted-foreground">{clock(elapsed(index()))}</Text>
                <View class="bg-secondary rounded-full overflow-hidden" style={{width:38,height:5}}>
                  <View class="bg-sip-dot rounded-full" style={{width:38 * elapsed(index()) / 300,height:5}} />
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>
      <If when={props.id === "blocks"}>
        <View class="relative" style={{width:23,height:39}} testID="quest-puzzle">
          <Each of={pieces}>
            {(piece,index) => (
              <View class={index() < count() ? "absolute bg-sip-dot" : "absolute bg-muted-foreground/25"}
                style={{left:piece()[0],top:piece()[1],width:piece()[2],height:7,borderRadius:2}} />
            )}
          </Each>
        </View>
      </If>
      <If when={props.id === "apricot"}>
        <View class="flex-row gap-1" testID="quest-visits">
          <Each of={slots}>
            {(index) => (
              <View class={`items-center justify-center rounded-full h-6 w-6 ${index() < count() ? "bg-sip-dot" : "bg-secondary"}`}>
                <Text class={`text-[12px] font-semibold ${index() < count() ? "text-white" : "text-muted-foreground"}`}>{index()+1}</Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}

export function SettingsIconShelf() {
  const inspecting = signal<AppIconId | null>(null);
  const focus = () => inspecting() ?? activeIcon();
  const showQuest = () => !!inspecting() && !unlocked(focus()) && !pendingIcon() && !iconFailed();
  const hint = () => focus() === "blocks" && shelf()?.today ? t("iconShelf.stamped") : t("iconShelf.since");
  const status = (id: AppIconId) => id === activeIcon() ? t("iconShelf.using")
    : !unlocked(id) ? progress(id) : shelf()?.newly.includes(id) ? t("iconShelf.new") : t("iconShelf.use");
  const message = () => {
    if (iconFailed()) return t("iconShelf.error");
    if (pendingIcon()) return t("iconShelf.loading");
    const id = focus();
    if (id !== "orange" && id !== "classic" && !unlocked(id)) return t(`iconShelf.task_${id}`);
    const earned = shelf()?.newly;
    if (earned?.length) return t("iconShelf.earned", { names: earned.map(label).join(" · ") });
    return usage();
  };
  const pick = (id: AppIconId) => {
    if (pendingIcon()) return;
    if (!unlocked(id)) { inspecting.set(id); return; }
    inspecting.set(null);
    if (activeIcon() !== id) void updateIcons(id);
  };
  void updateIcons("collection");
  return (
    <View testID="settings-target-icons" ref={settingAnchor("icons")} class="rounded-2xl border border-border bg-card px-5 py-4 gap-3">
      <View class="flex-row items-center gap-2">
        <Text class="text-[14px] font-semibold text-foreground">{t("iconShelf.title")}</Text>
        <Text class="text-[12px] text-muted-foreground flex-1">{iconIds.filter(unlocked).length} / {iconIds.length}</Text>
        <View role="button" testID="icons-refresh" accessibilityLabel={t("iconShelf.refresh")}
          onPress={() => { if (!pendingIcon()) void updateIcons("collection"); }}
          class="flex-row items-center gap-1 rounded-lg hover:bg-accent px-2 py-1" style={{ cursor: "pointer" }}>
          <Ico icon={RefreshCw} size={12} class="text-muted-foreground" />
          <Text class="text-[12px] text-muted-foreground">{t("iconShelf.refresh")}</Text>
        </View>
      </View>
      <View class="flex-row gap-2">
        <Each of={iconIds}>
          {(item) => (
            <View testID={`app-icon-${item()}`} role="button"
              accessibilityLabel={`${label(item())} · ${status(item())}`}
              onPress={() => pick(item())} style={{ cursor: "pointer" }}
              class={`flex-1 min-w-0 items-center rounded-xl border px-1 py-2.5 gap-1 ${focus() === item() ? "border-ring bg-accent" : "border-transparent hover:bg-accent"}`}>
              <Image src={marks[item()]} style={{width: 48, height: 48, opacity: unlocked(item()) ? 1 : 0.5}} />
              <Text class="text-[12px] font-medium text-foreground line-clamp-1">{label(item())}</Text>
              <Text testID={`icon-status-${item()}`} class={`text-[11px] line-clamp-1 ${activeIcon() === item() || shelf()?.newly.includes(item()) ? SIP_ACCENT.text : "text-muted-foreground"}`}>{status(item())}</Text>
            </View>
          )}
        </Each>
      </View>
      <View class="flex-row items-center gap-4">
        <View class="flex-1 gap-1">
          <Text testID="icon-shelf-detail" class={showQuest() ? "text-[13px] font-medium text-foreground" : "text-[12px] text-muted-foreground"}>{message()}</Text>
          <If when={showQuest()}>
            <Text class="text-[12px] text-muted-foreground">{hint()}</Text>
          </If>
        </View>
        <If when={showQuest()}><QuestMeter id={focus()} /></If>
      </View>
    </View>
  );
}
