/**
 * [INPUT]: 计数使用非零时长。SipMotion、ArtToggle、动效图标、内置主题和 NSH 测试窗口。
 * [OUTPUT]: 提供独立交互样本。开关样本支持换主题和切换明暗。
 * [POS]: 供 MotionPolish.test.tsx 读取控件颜色与交互状态。只改本窗口外观。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { ArtToggle } from "../src/components/ArtControls";
import { applySipAppearance, currentColorMode, currentThemeId, SIP_THEMES } from "../src/utils/tokens";
import { KubaiIcon } from "../src/components/KubaiIcon";
import { SipWorkingDot } from "../src/components/SipArt";
import { SipSegmentedControl } from "../src/components/SipChrome";
import {
  SipChevron,
  SipCopyButton,
  SipCountingNumber,
  SipSwitch,
} from "../src/components/SipMotion";
import type { KubaiIconName } from "../src/utils/kubaiIconsData";

const checked = signal(false);
const disabled = signal(false);
const tab = signal<"a" | "b" | "c">("a");
const open = signal(false);
const num = signal(42);
const copyCount = signal(0);
const iconHovered = signal(false);
const iconActive = signal(false);
const SAMPLE_ICONS: KubaiIconName[] = [
  "compass",
  "inbox",
  "folder",
  "shuffle",
  "book-open",
  "panel-left-close",
  "folder-check",
  "sun",
];

const contrast = signal(false);

function SwitchPreview() {
  const prefetch = signal(true);
  const timer = signal(false);
  return <View class="flex-1 p-5 gap-4 bg-background">
    <Text class="text-[16px] font-semibold text-foreground">阅读体验</Text>
    <View class="rounded-xl border border-border bg-card p-4 gap-3">
      <ArtToggle id="timer" label="显示电子书顶栏阅读计时器" value={timer} change={timer.set} />
      <ArtToggle id="prefetch" label="后台预加载" value={prefetch} change={prefetch.set} />
      <View class="flex-row items-center justify-between pt-3 border-t border-border">
        <Text class="text-[12px] text-foreground">伴读栏标签 · 卡片</Text>
        <SipSwitch testID="cards" checked={checked} onToggle={() => checked.update(value => !value)} />
      </View>
    </View>
    <View class="flex-row gap-3">
      {SIP_THEMES.map(theme =>
        <View testID={theme.id} onPress={() => applySipAppearance(theme.id, currentColorMode())}>
          <Text class={currentThemeId() === theme.id ? "text-foreground" : "text-muted-foreground"}>{theme.name}</Text>
        </View>
      )}
    </View>
    <View testID="mode" onPress={() => applySipAppearance(currentThemeId(), currentColorMode() === "dark" ? "light" : "dark")}>
      <Text class="text-foreground">{currentColorMode() === "dark" ? "深色" : "浅色"}</Text>
    </View>
  </View>;
}

function MotionExamples() {
  return (
    <View class="p-4 gap-3 bg-background">
      <View class="flex-row items-center gap-2">
        <SipSwitch
          testID="motion-switch"
          accessibilityLabel="测试开关"
          checked={checked}
          disabled={disabled}
          onToggle={() => checked.update((v) => !v)}
        />
        <Text testID="motion-switch-state">{checked() ? "switch:on" : "switch:off"}</Text>
        <View
          testID="motion-switch-lock"
          role="button"
          onPress={() => disabled.set(true)}
        >
          <Text>锁定</Text>
        </View>
        <View testID="show-switches" onPress={() => { applySipAppearance("pure-ink", "dark"); contrast.set(true); }}>
          <Text class="text-foreground">开关对比</Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        <SipSegmentedControl
          testID="motion-seg"
          options={[
            { id: "a", label: "全部", testID: "seg-a" },
            { id: "b", label: "文章", testID: "seg-b" },
            { id: "c", label: "播客", testID: "seg-c" },
          ]}
          value={tab}
          onChange={(next) => tab.set(next)}
        />
        <Text testID="motion-seg-state">{`seg:${tab()}`}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <SipCopyButton
          testID="motion-copy"
          label="复制"
          copiedLabel="已复制"
          resetMs={5000}
          onCopy={() => {
            copyCount.update((c) => c + 1);
            return true;
          }}
        />
        <Text testID="motion-copy-count">{`copies:${copyCount()}`}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <View
          testID="motion-chevron-btn"
          role="button"
          onPress={() => open.update((v) => !v)}
        >
          <SipChevron open={open} size={12} />
        </View>
        <Text testID="motion-chevron-state">{open() ? "chevron:open" : "chevron:closed"}</Text>
      </View>

      <View class="flex-row items-center gap-2">
        <SipCountingNumber value={num} format={(n) => `${n} 篇`} durationMs={96} />
        <View
          testID="motion-count-inc"
          role="button"
          onPress={() => num.set(108)}
        >
          <Text>更新计数</Text>
        </View>
      </View>

      <View class="flex-row items-center gap-2">
        {SAMPLE_ICONS.map((name) => (
          <KubaiIcon
            name={name}
            size={17}
            hovered={iconHovered}
            active={iconActive}
          />
        ))}
        <SipWorkingDot size={10} />
        <View
          testID="motion-kubai-hover"
          role="button"
          onPress={() => iconHovered.update((v) => !v)}
        >
          <Text>{iconHovered() ? "kubai:hovered" : "kubai:idle"}</Text>
        </View>
        <View
          testID="motion-kubai-active"
          role="button"
          onPress={() => iconActive.update((v) => !v)}
        >
          <Text>{iconActive() ? "kubai:active" : "kubai:inactive"}</Text>
        </View>
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main" title="MotionPolish">
    <If when={contrast()} else={<MotionExamples />}><SwitchPreview /></If>
  </Window>
));
