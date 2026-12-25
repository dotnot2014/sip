/**
 * [INPUT]: depends on nsh primitives (signal, Text, View), nsh/base (Input), sipApi, appStore (notify, sipSettings, updateSipTypography), SocialConfigStatus, PlatformIcon, SipButton, SocialPlatformSubsCard, and Icons
 * [OUTPUT]: exports SocialMorePlatformsTab covering zero-config open platforms (Bluesky/GitHub/HN), inline subscription management across open platforms, and collapsed Hacker News dual-track drawer
 * [POS]: [ 更多平台 ] tab mounted inside SettingsSocialPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify, sipSettings, updateSipTypography } from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import { ChevronDown, ChevronRight, Ico } from "./Icons";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

const OPEN_PLATFORMS = [
  { id: "bluesky", label: "Bluesky" },
  { id: "github", label: "GitHub" },
  { id: "hn", label: "Hacker News" },
] as const;

const MORE_SUB_PLATFORMS = [
  "bluesky",
  "github",
  "hn",
  "substack",
  "mastodon",
  "v2ex",
  "threads",
  "telegram",
  "medium",
  "google_news",
  "bilibili",
];

const field =
  "flex-1 h-8 px-2.5 rounded-lg border border-border bg-card text-[12px] text-foreground";

export function SocialMorePlatformsTab(props: {
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onSavePatch: (patch: Parameters<typeof sipApi.saveSocialConfig>[0], label: string) => Promise<void>;
  onRunTest: (platform: "bluesky" | "hn") => Promise<void>;
}) {
  const advancedOpen = signal(false);
  const hnOriginInput = signal(sipSettings().hnOrigin || "https://hn.qiaomu.ai");
  const hnModeInput = signal<"hybrid" | "local">(sipSettings().hnSourceMode || "hybrid");
  const hnSaving = signal(false);
  const hnSaved = signal(false);

  effect(() => {
    const s = sipSettings();
    if (s.hnOrigin && hnOriginInput() === "https://hn.qiaomu.ai") {
      hnOriginInput.set(s.hnOrigin);
    }
    if (s.hnSourceMode) {
      hnModeInput.set(s.hnSourceMode);
    }
  });

  return (
    <View testID="social-tab-more" class="gap-4">
      {/* 1. Zero-Config Open Platforms Card */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-2">
              <Text class="text-[14px] font-semibold text-foreground">免登录开放平台</Text>
              <View class="rounded-full bg-sky-50 dark:bg-sky-950/40 px-2 py-0.5">
                <Text class="text-[10.5px] font-medium text-sky-700 dark:text-sky-300">
                  即粘贴即用
                </Text>
              </View>
            </View>
            <Text class="text-[12px] text-muted-foreground">
              以下平台无需登录或配置账号，直接粘贴主页或频道链接即可订阅与双语阅读。
            </Text>
          </View>
          <SipButton
            size="sm"
            variant="secondary"
            label="测 Bluesky"
            loadingLabel="测试中…"
            loading={() => props.testingPlatform() === "bluesky"}
            onPress={() => void props.onRunTest("bluesky")}
          />
        </View>

        <View class="flex-row flex-wrap gap-2">
          {OPEN_PLATFORMS.map((p) => (
            <View class="flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar px-2.5 py-1.5">
              <PlatformIcon platform={p.id} size={14} variant="badge" />
              <Text class="text-[12px] font-medium text-foreground">{p.label}</Text>
            </View>
          ))}
        </View>

        <If when={Boolean(props.testResults().bluesky)}>
          <Text
            class={
              props.testResults().bluesky?.ok
                ? "text-[11.5px] text-emerald-700 dark:text-emerald-400"
                : "text-[11.5px] text-rose-600 dark:text-rose-400"
            }
          >
            {props.testResults().bluesky?.text}
          </Text>
        </If>
      </View>

      {/* 2. Open & Extension Subscriptions */}
      <SocialPlatformSubsCard
        platforms={MORE_SUB_PLATFORMS}
        showPlatformBadge={true}
        title="已订阅的开放与扩展平台"
        addPlaceholder="粘贴 Bluesky / GitHub / Hacker News 链接"
        emptyTitle="还没有订阅开放平台内容"
        emptyHint="支持 Bluesky、GitHub、Hacker News，粘贴链接即可订阅。"
      />

      {/* 3. Collapsed Hacker News Dual-Track Drawer */}
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <View
          onPress={() => advancedOpen.update((v) => !v)}
          role="button"
          style={{ cursor: "pointer" }}
          class="flex-row items-center justify-between gap-2 active:opacity-75"
        >
          <View class="flex-row items-center gap-2">
            <Ico
              icon={advancedOpen() ? ChevronDown : ChevronRight}
              size={13}
              class="text-muted-foreground"
            />
            <Text class="text-[13px] font-medium text-foreground">
              高级选项（Hacker News 加速模式）
            </Text>
          </View>
          <Text class="text-[11px] text-muted-foreground">
            {advancedOpen() ? "收起" : "展开"}
          </Text>
        </View>

        <If when={advancedOpen()}>
          <View class="gap-3.5 pt-2 border-t border-border">
            {/* Hacker News Dual-Track Engine */}
            <View class="gap-2 rounded-xl border border-border bg-sidebar p-3.5">
              <View class="flex-row items-center justify-between gap-2 flex-wrap">
                <Text class="text-[12px] font-medium text-foreground">
                  Hacker News 拉取模式
                </Text>
                <View class="flex-row items-center gap-1">
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      hnModeInput.set("hybrid");
                      hnSaved.set(false);
                    }}
                    class={
                      hnModeInput() === "hybrid"
                        ? "rounded-md bg-card border border-border px-2 py-0.5"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
                    }
                  >
                    <Text
                      class={
                        hnModeInput() === "hybrid"
                          ? "text-[11px] font-medium text-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      云端加速 + 本机兜底（推荐）
                    </Text>
                  </View>
                  <View
                    role="button"
                    style={{ cursor: "pointer" }}
                    onPress={() => {
                      hnModeInput.set("local");
                      hnSaved.set(false);
                    }}
                    class={
                      hnModeInput() === "local"
                        ? "rounded-md bg-card border border-border px-2 py-0.5"
                        : "rounded-md border border-transparent px-2 py-0.5 hover:bg-accent"
                    }
                  >
                    <Text
                      class={
                        hnModeInput() === "local"
                          ? "text-[11px] font-medium text-foreground"
                          : "text-[11px] text-muted-foreground"
                      }
                    >
                      仅本机直连
                    </Text>
                  </View>
                </View>
              </View>
              <View class="flex-row items-center gap-2">
                <Input
                  class={field}
                  value={hnOriginInput()}
                  placeholder="https://hn.qiaomu.ai"
                  onChange={(e) => {
                    hnOriginInput.set(e.value);
                    hnSaved.set(false);
                  }}
                />
                <SipButton
                  size="xs"
                  label="保存"
                  loadingLabel="保存中…"
                  loading={hnSaving}
                  done={hnSaved}
                  doneLabel="✓ 已保存"
                  onPress={async () => {
                    if (hnSaving()) return;
                    hnSaving.set(true);
                    try {
                      await updateSipTypography({
                        hnOrigin: hnOriginInput().trim() || "https://hn.qiaomu.ai",
                        hnSourceMode: hnModeInput(),
                      });
                      hnSaved.set(true);
                      notify("已保存 Hacker News 引擎配置");
                    } finally {
                      hnSaving.set(false);
                    }
                  }}
                />
                <SipButton
                  size="xs"
                  variant="secondary"
                  label="测试 HN"
                  loadingLabel="测试中…"
                  loading={() => props.testingPlatform() === "hn"}
                  onPress={() => void props.onRunTest("hn")}
                />
              </View>
              <If when={Boolean(props.testResults().hn)}>
                <Text
                  class={
                    props.testResults().hn?.ok
                      ? "text-[11.5px] text-emerald-700 dark:text-emerald-400"
                      : "text-[11.5px] text-rose-600 dark:text-rose-400"
                  }
                >
                  {props.testResults().hn?.text}
                </Text>
              </If>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
