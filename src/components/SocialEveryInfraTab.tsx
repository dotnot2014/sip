/**
 * [INPUT]: depends on nsh primitives (openUrl, signal, Text, View), nsh/base (Input), appStore (openDiscoverWithScope, selectChannel), sipApi, SocialConfigStatus, SipButton, SocialPlatformSubsCard, i18n, and Icons
 * [OUTPUT]: exports SocialEveryInfraTab managing EveryInfra API Key configuration, zero-cost balance/rate-limit verification, plainspoken usage guide with quick-try buttons when configured, and Telegram/Threads/Medium/Google News/Xiaohongshu quick subscriptions
 * [POS]: [ EveryInfra ] tab mounted inside SettingsSocialPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { openUrl, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { sipApi } from "../api/client";
import { openDiscoverWithScope, selectChannel } from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import { t } from "../utils/i18n";
import { Check, ExternalLink, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

const EVERYINFRA_CONSOLE_URL = "https://everyinfra.com/app";
const EVERYINFRA_SUB_PLATFORMS = ["telegram", "threads", "medium", "google_news", "xiaohongshu"];

export function SocialEveryInfraTab(props: {
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onRunTest: () => void;
  onSavePatch: (
    patch: Parameters<typeof sipApi.saveSocialConfig>[0],
    label: string,
  ) => Promise<void>;
}) {
  const apiKeyDraft = signal("");
  const configured = () => Boolean(props.cfg()?.everyinfraConfigured);
  const testRes = () => props.testResults().everyinfra ?? null;

  async function saveKeyAndTest() {
    const clean = apiKeyDraft().trim();
    if (!clean) return;
    await props.onSavePatch({ everyinfraApiKey: clean }, "EveryInfra API Key");
    apiKeyDraft.set("");
    props.onRunTest();
  }

  return (
    <View testID="social-tab-everyinfra" class="flex-col gap-4">
      {/* 1. API Key & Zero-Cost Account Verification Card */}
      <View class="flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <View class="flex-row items-center justify-between gap-2 flex-wrap">
          <View class="flex-row items-center gap-2">
            <Text class="text-[14px] font-semibold text-foreground">
              EveryInfra 数据与检索 API
            </Text>
            <View
              testID="everyinfra-status-badge"
              class={
                configured()
                  ? "rounded-full bg-emerald-500/12 px-2 py-0.5"
                  : "rounded-full bg-muted px-2 py-0.5"
              }
            >
              <Text
                class={
                  configured()
                    ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                    : "text-[11px] text-muted-foreground"
                }
              >
                {configured()
                  ? `已配置（${props.cfg()?.everyinfraMask || "已保存"}）`
                  : "未配置"}
              </Text>
            </View>
          </View>
          <SipButton
            size="xs"
            variant="secondary"
            icon={ExternalLink}
            label="控制台 / 充值"
            onPress={() => openUrl(EVERYINFRA_CONSOLE_URL)}
          />
        </View>

        <Text class="text-[12px] leading-[1.6] text-muted-foreground">
          一个 Key 扩充全网/新闻/学术检索、多平台实时帖子搜索与新订阅源。按量计费（查余额与连通性免费），本机自动缓存 10 分钟；全局「全部」搜索不会自动扣费。
        </Text>

        <View class="flex-row items-center gap-2">
          <Input
            testID="everyinfra-key-input"
            value={apiKeyDraft()}
            onChange={(e) => apiKeyDraft.set(e.value)}
            placeholder={
              configured()
                ? "已保存 API Key（输入新值覆盖）"
                : "粘贴 EveryInfra API Key（ei_...）"
            }
            onSubmit={() => void saveKeyAndTest()}
            class="flex-1"
          />
        </View>

        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="everyinfra-save-btn"
            size="sm"
            variant="primary"
            icon={Check}
            label="保存 Key"
            loadingLabel="保存中…"
            loading={() => props.saving()}
            disabled={() => !apiKeyDraft().trim()}
            onPress={() => void saveKeyAndTest()}
          />
          <SipButton
            testID="everyinfra-test-btn"
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            label="免费查余额 / 测试"
            loadingLabel="查询中…"
            loading={() => props.testingPlatform() === "everyinfra"}
            onPress={props.onRunTest}
          />
          <If when={configured()}>
            <SipButton
              testID="everyinfra-clear-btn"
              size="sm"
              variant="secondary"
              label="清除 Key"
              onPress={() =>
                void props.onSavePatch(
                  { everyinfraApiKey: "" },
                  "已清除 EveryInfra API Key",
                )
              }
            />
          </If>
        </View>

        <If when={Boolean(testRes())}>
          <View
            testID="everyinfra-test-result"
            class={
              testRes()?.ok
                ? "rounded-lg border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2"
                : "rounded-lg border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2"
            }
          >
            <Text
              class={
                testRes()?.ok
                  ? "text-[12px] text-emerald-800 dark:text-emerald-200"
                  : "text-[12px] text-rose-800 dark:text-rose-200"
              }
            >
              {testRes()?.text}
            </Text>
          </View>
        </If>
      </View>

      {/* 2. Capabilities Overview Card */}
      <View class="flex-col gap-2.5 rounded-xl border border-border bg-card p-4">
        <Text class="text-[13.5px] font-semibold text-foreground">怎么用（不用记前缀）</Text>
        <View class="flex-col gap-2">
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">在探索发现直接搜</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              配置后，探索发现搜索框下方会出现快捷入口（全网 / 新闻 / 学术 / 小红书 / Telegram / Threads / Substack / Medium），点一下直接搜，不用记前缀。
            </Text>
          </View>
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">在学习助手直接问</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              直接说「帮我找下小红书上的 xxx」「全网查一下 xxx 最新消息」「搜关于 xxx 的论文」，助手会自动调用检索并返回可点击精读的链接。
            </Text>
          </View>
          <View class="rounded-lg bg-muted/60 px-3 py-2.5 gap-0.5">
            <Text class="text-[12.5px] font-medium text-foreground">新增订阅与免登录兜底</Text>
            <Text class="text-[12px] leading-[1.55] text-muted-foreground">
              支持订阅 Telegram 频道（t.me/...）、Threads、Medium、Google News 主题（gnews:关键词）与小红书博主主页；X / Reddit / 微博 / 知乎 / 公众号 / 小红书在未登录或限流时自动兜底。
            </Text>
          </View>
        </View>
        <If
          when={configured()}
          else={
            <Text class="text-[11.5px] leading-[1.55] text-muted-foreground pt-0.5">
              不配置也完全不影响日常使用：本地阅读、RSS、播客、YouTube、B 站、HN、Reddit 与 GitHub 均可免 Key 直接使用。
            </Text>
          }
        >
          <View testID="everyinfra-quick-try" class="flex-row flex-wrap items-center gap-2 pt-1">
            <Text class="text-[12px] font-medium text-muted-foreground">立即试试：</Text>
            <SipButton
              size="xs"
              variant="secondary"
              label="去搜全网"
              onPress={() => openDiscoverWithScope("web")}
            />
            <SipButton
              size="xs"
              variant="secondary"
              label="搜新闻"
              onPress={() => openDiscoverWithScope("news")}
            />
            <SipButton
              size="xs"
              variant="secondary"
              label="搜学术"
              onPress={() => openDiscoverWithScope("scholar")}
            />
            <SipButton
              size="xs"
              variant="secondary"
              label="搜小红书"
              onPress={() => openDiscoverWithScope("xiaohongshu")}
            />
            <SipButton
              size="xs"
              variant="secondary"
              label="去学习助手问一问"
              onPress={() => void selectChannel({ mode: "assistant", label: t("nav.assistant") })}
            />
          </View>
        </If>
      </View>

      {/* 3. Quick Subscribe Card */}
      <SocialPlatformSubsCard
        platforms={EVERYINFRA_SUB_PLATFORMS}
        showPlatformBadge={true}
        title="已订阅的 EveryInfra 扩展来源"
        addPlaceholder="粘贴 t.me/频道、threads.net/@账号、medium.com/@作者、小红书主页或 gnews:关键词"
        emptyTitle="还没有订阅 Telegram / Threads / Medium / Google News / 小红书来源"
        emptyHint="配置 API Key 后，粘贴链接或输入 gnews:AI 即可订阅。"
      />
    </View>
  );
}
