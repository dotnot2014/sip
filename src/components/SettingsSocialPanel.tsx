/**
 * [INPUT]: depends on nsh primitives (signal, Text, View), sipApi, appStore (notify, settingsSubTab, sipSettings, updateSipTypography), xBookmarks store (refreshXStatus), socialMeta (SHOW_XHS_UI_ENTRY), PlatformIcon, SipButton, SocialXTab, SocialPlatformTab, SocialMorePlatformsTab, SocialLoginDialog, JikeFollowsDialog, and Icons
 * [OUTPUT]: Pinterest 账号和公开订阅共用独立标签。公众号设置使用本机冷却状态同步检测按钮。exports SettingsSocialPanel social platform center ([X] [微博] [即刻] [知乎] [公众号] [Reddit] [YouTube] [B 站] [更多平台], with feature-flagged [小红书]) uniting login, inline per-platform subscriptions, X Bookmarks, and collapsed advanced options
 * [POS]: Mounted as Settings › 社交平台 inside SettingsView
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import {
  notify,
  settingsSubTab,
  sipSettings,
  updateSipTypography,
} from "../store/appStore";
import { refreshXStatus } from "../store/xBookmarks";
import type { SocialConfigStatus } from "../types";
import { SHOW_XHS_UI_ENTRY } from "../utils/socialMeta";
import { Globe, Ico, MessageCircle } from "./Icons";
import {
  JikeFollowsDialog,
  RedditFollowsDialog,
  WeiboFollowsDialog,
  ZhihuFollowsDialog,
} from "./JikeFollowsDialog";
import { PlatformIcon } from "./PlatformIcon";
import { SipButton } from "./SipButton";
import { SocialEveryInfraTab } from "./SocialEveryInfraTab";
import { SocialLoginDialog } from "./SocialLoginDialog";
import { PinterestSettings, pinterestSessionActive } from "./PinterestAccount";
import { SocialMorePlatformsTab } from "./SocialMorePlatformsTab";
import { SocialPlatformTab, type ManagedSocialPlatform } from "./SocialPlatformTab";
import { SocialVideoTab, YouTubeBrandIcon } from "./SocialVideoTab";
import { SocialWechatTab } from "./SocialWechatTab";
import { SocialXTab } from "./SocialXTab";
import { bilibiliAuth, refreshBilibiliAuthStatus } from "./BilibiliLoginDialog";
import { refreshTedAuthStatus, tedAuth } from "./TedLoginDialog";
import { refreshYouTubeAuthStatus, youtubeSignedIn } from "./YouTubeLoginDialog";

export type SocialTabId = "pinterest" | "x" | "weibo" | "jike" | "zhihu" | "wechat" | "reddit" | "youtube" | "bilibili" | "ted" | "xiaohongshu" | "everyinfra" | "more";
type LoginPlatformId = "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit";
type TestPlatformId =
  | "weibo"
  | "x"
  | "jike"
  | "zhihu"
  | "xiaohongshu"
  | "wechat"
  | "wechat_dajiala"
  | "everyinfra"
  | "bluesky"
  | "reddit"
  | "github"
  | "hn"
  | "v2ex";

const SOCIAL_TABS: { id: SocialTabId; label: string }[] = [
  { id: "x", label: "X" },
  { id: "weibo", label: "微博" },
  { id: "jike", label: "即刻" },
  { id: "zhihu", label: "知乎" },
  { id: "wechat", label: "公众号" },
  { id: "pinterest", label: "Pinterest" },
  { id: "reddit", label: "Reddit" },
  { id: "youtube", label: "YouTube" },
  { id: "bilibili", label: "B 站" },
  { id: "ted", label: "TED" },
  ...(SHOW_XHS_UI_ENTRY ? [{ id: "xiaohongshu" as const, label: "小红书" }] : []),
  { id: "everyinfra", label: "EveryInfra" },
  { id: "more", label: "更多平台" },
];

export function SettingsSocialPanel() {
  const cfg = signal<SocialConfigStatus | null>(null);
  const loginPlatform = signal<LoginPlatformId | null>(null);
  const jikeFollowsOpen = signal(false);
  const weiboFollowsOpen = signal(false);
  const zhihuFollowsOpen = signal(false);
  const redditFollowsOpen = signal(false);
  const saving = signal(false);
  const loggingOut = signal<"" | LoginPlatformId>("");
  const resettingCircuit = signal(false);
  const wechatCooldownUntil = signal<number | null>(null);
  const wechatClock = signal(Date.now());
  let wechatStatusVersion = 0;
  const testingPlatform = signal<"" | TestPlatformId>("");
  const testResults = signal<Record<string, { ok: boolean; text: string }>>({});

  async function loadConfig() {
    try {
      const data = await sipApi.getSocialConfig();
      cfg.set(data);
      if (wechatCooldownUntil() === null && data.wechatCircuitRemainingSecs !== undefined) {
        setWechatCooldown(data.wechatCircuitRemainingSecs);
      }
    } catch {
      // keep defaults
    }
  }
  void loadConfig();
  if (youtubeSignedIn() === null) void refreshYouTubeAuthStatus();
  if (bilibiliAuth() === null) void refreshBilibiliAuthStatus();
  if (tedAuth() === null) void refreshTedAuthStatus();

  const socialVisible = () => sipSettings().showSocial !== false;

  const activeTab = (): SocialTabId => {
    const raw = settingsSubTab();
    if (
      raw === "x" ||
      raw === "weibo" ||
      raw === "jike" ||
      raw === "zhihu" ||
      raw === "wechat" ||
      raw === "pinterest" ||
      raw === "reddit" ||
      raw === "youtube" ||
      raw === "bilibili" ||
      raw === "ted" ||
      (SHOW_XHS_UI_ENTRY && raw === "xiaohongshu") ||
      raw === "everyinfra" ||
      raw === "more"
    ) {
      return raw;
    }
    return "x";
  };

  const wechatRemaining = () => {
    const until = wechatCooldownUntil();
    if (until === null) return cfg()?.wechatCircuitRemainingSecs ?? 0;
    return Math.max(0, Math.ceil((until - wechatClock()) / 1000));
  };

  function setWechatCooldown(remainingSecs: number) {
    const now = Date.now();
    wechatClock.set(now);
    wechatCooldownUntil.set(now + remainingSecs * 1000);
  }

  effect(() => {
    if (activeTab() !== "wechat") return;
    let stopped = false;
    let reading = false;
    const poll = async () => {
      if (reading) return;
      reading = true;
      const version = wechatStatusVersion;
      try {
        const status = await sipApi.getWechatCircuitStatus();
        if (!stopped && version === wechatStatusVersion) setWechatCooldown(status.remainingSecs);
      } catch {
        // 本机状态暂不可读时，按上次确认的截止时间继续走秒。
      } finally {
        reading = false;
      }
    };
    void poll();
    const timer = setInterval(() => {
      wechatClock.set(Date.now());
      void poll();
    }, 1000);
    cleanup(() => {
      stopped = true;
      clearInterval(timer);
    });
  });

  function isPlatformConnected(id: SocialTabId): boolean {
    const c = cfg();
    if (!c) return false;
    switch (id) {
      case "x":
        return Boolean(c.xCookieConfigured || c.xOfficialApiConnected);
      case "weibo":
        return Boolean(c.weiboCookieConfigured);
      case "jike":
        return Boolean(c.jikeCookieConfigured);
      case "zhihu":
        return Boolean(c.zhihuCookieConfigured);
      case "wechat":
        return Boolean(c.wechatMpConfigured || c.wechatDajialaConfigured);
      case "pinterest":
        return pinterestSessionActive();
      case "reddit":
        return Boolean(c.redditCookieConfigured);
      case "youtube":
        return Boolean(youtubeSignedIn());
      case "bilibili":
        return Boolean(bilibiliAuth()?.signedIn);
      case "ted":
        return Boolean(tedAuth()?.signedIn);
      case "xiaohongshu":
        return Boolean(c.xhsCookieConfigured);
      case "everyinfra":
        return Boolean(c.everyinfraConfigured);
      default:
        return false;
    }
  }

  async function savePatch(
    patch: Parameters<typeof sipApi.saveSocialConfig>[0],
    label: string
  ) {
    if (saving()) return;
    saving.set(true);
    try {
      const next = await sipApi.saveSocialConfig(patch);
      cfg.set(next);
      if (patch.wechatBridgeBaseUrl !== undefined) {
        await updateSipTypography({ wechatBridgeBaseUrl: next.wechatBridgeBaseUrl ?? "" });
      }
      notify(`已保存${label}`);
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function handleLogout(platform: LoginPlatformId) {
    if (loggingOut()) return;
    loggingOut.set(platform);
    try {
      const res = await sipApi.logoutSocialCookie(platform);
      cfg.set(res.config);
      testResults.update((m) => {
        const next = { ...m };
        delete next[platform];
        return next;
      });
      const labelMap: Record<LoginPlatformId, string> = {
        x: "已退出 X 登录态",
        weibo: "已退出微博登录态",
        jike: "已退出即刻登录态",
        zhihu: "已退出知乎登录态",
        xiaohongshu: "已退出小红书登录态",
        wechat: "已退出微信公众平台登录态",
        reddit: "已退出 Reddit 登录态",
      };
      notify(labelMap[platform]);
    } catch (e) {
      notify(`退出失败：${String(e)}`, "error");
    } finally {
      loggingOut.set("");
    }
  }

  async function handleResetCircuit() {
    if (resettingCircuit()) return;
    resettingCircuit.set(true);
    try {
      const next = await sipApi.resetSocialCircuit();
      cfg.set(next);
      notify("已重置连接冷却");
    } catch (e) {
      notify(`重置失败：${String(e)}`, "error");
    } finally {
      resettingCircuit.set(false);
    }
  }

  async function runTest(platform: TestPlatformId) {
    if (testingPlatform() || (platform === "wechat" && wechatRemaining() > 0)) return;
    testingPlatform.set(platform);
    try {
      const res = await sipApi.testSocialConnection(platform);
      if (platform === "wechat" && res.circuitOpen) {
        wechatStatusVersion += 1;
        setWechatCooldown(res.circuitRemainingSecs ?? 1);
        testResults.update(({ wechat: _, ...other }) => other);
        return;
      }
      testResults.update((m) => ({
        ...m,
        [platform]: {
          ok: Boolean(res.ok),
          text: res.ok
            ? `✓ ${res.message} · ${res.ms}ms`
            : `✗ ${res.message}${res.ms ? ` · ${res.ms}ms` : ""}`,
        },
      }));
    } catch (e) {
      testResults.update((m) => ({
        ...m,
        [platform]: { ok: false, text: platform === "wechat" ? "无法检测微信公众平台登录态" : `✗ ${String(e)}` },
      }));
    } finally {
      testingPlatform.set("");
      if (platform === "x") {
        void loadConfig();
        if (youtubeSignedIn() === null) void refreshYouTubeAuthStatus();
        if (bilibiliAuth() === null) void refreshBilibiliAuthStatus();
        if (tedAuth() === null) void refreshTedAuthStatus();
      }
    }
  }

  return (
    <View class="gap-4">
      {/* Platform Segmented Tab Bar */}
      <View class="flex-row items-center flex-wrap self-start rounded-xl border border-border bg-muted p-1 gap-1">
        <Each of={SOCIAL_TABS}>
          {(tab) => {
            const active = () => activeTab() === tab().id;
            const connected = () => isPlatformConnected(tab().id);
            return (
              <View
                testID={`settings-tab-${tab().id}`}
                onPress={() => settingsSubTab.set(tab().id)}
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  active()
                    ? "flex-row items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 active:opacity-80"
                    : "flex-row items-center gap-1.5 rounded-lg border border-transparent px-3 py-1.5 hover:bg-accent active:opacity-80"
                }
              >
                  <If
                    when={tab().id === "more"}
                    else={
                      <If
                        when={tab().id === "wechat"}
                        else={
                          <If
                            when={tab().id === "youtube"}
                            else={<PlatformIcon platform={tab().id} size={14} variant="badge" />}
                          >
                            <YouTubeBrandIcon size={14} />
                          </If>
                        }
                      >
                        <Ico
                          icon={MessageCircle}
                          size={13}
                          class={active() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}
                        />
                      </If>
                    }
                  >
                  <Ico
                    icon={Globe}
                    size={13}
                    class={active() ? "text-foreground" : "text-muted-foreground"}
                  />
                </If>
                <Text
                  class={
                    active()
                      ? "text-[12.5px] font-medium text-foreground"
                      : "text-[12.5px] text-muted-foreground"
                  }
                >
                  {tab().label}
                </Text>
                <If when={connected()}>
                  <View
                    class="rounded-full bg-emerald-500"
                    style={{ width: 6, height: 6, flexShrink: 0 }}
                  />
                </If>
              </View>
            );
          }}
        </Each>
      </View>

      {/* Sidebar visibility hint */}
      <If when={!socialVisible()}>
        <View class="flex-row items-center justify-between gap-3 rounded-xl border border-amber-200/80 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/30 px-3.5 py-2.5">
          <Text class="flex-1 text-[12px] text-amber-900 dark:text-amber-200">
            当前侧栏已隐藏「动态」入口（可在「外观与界面 → 侧栏功能模块」开启）。
          </Text>
          <SipButton
            size="xs"
            variant="secondary"
            label="立即显示"
            onPress={() => {
              void updateSipTypography({ showSocial: true });
              notify("已在侧栏开启「动态」入口");
            }}
          />
        </View>
      </If>

      {/* Active Platform Tab Content */}
      <If when={activeTab() === "x"}>
        <SocialXTab
          cfg={() => cfg()}
          saving={() => saving()}
          loggingOut={() => loggingOut()}
          resettingCircuit={() => resettingCircuit()}
          testingPlatform={() => testingPlatform()}
          testResults={() => testResults()}
          onOpenLogin={() => loginPlatform.set("x")}
          onLogout={() => handleLogout("x")}
          onResetCircuit={handleResetCircuit}
          onRunTest={() => runTest("x")}
          onReloadConfig={() => void loadConfig()}
          onSavePatch={savePatch}
        />
      </If>

      <If
        when={
          activeTab() === "weibo" ||
          activeTab() === "jike" ||
          activeTab() === "zhihu" ||
          activeTab() === "xiaohongshu" ||
          activeTab() === "reddit"
        }
      >
        <SocialPlatformTab
          platform={activeTab() as ManagedSocialPlatform}
          cfg={() => cfg()}
          saving={() => saving()}
          loggingOut={() => loggingOut()}
          testingPlatform={() => testingPlatform()}
          testResults={() => testResults()}
          onOpenLogin={() => loginPlatform.set(activeTab() as LoginPlatformId)}
          onLogout={() => handleLogout(activeTab() as LoginPlatformId)}
          onRunTest={() => runTest(activeTab() as TestPlatformId)}
          onOpenImport={
            activeTab() === "weibo"
              ? () => weiboFollowsOpen.set(true)
              : activeTab() === "jike"
                ? () => jikeFollowsOpen.set(true)
                : activeTab() === "zhihu"
                  ? () => zhihuFollowsOpen.set(true)
                  : activeTab() === "reddit"
                    ? () => redditFollowsOpen.set(true)
                    : undefined
          }
          onSavePatch={savePatch}
        />
      </If>

      <If when={activeTab() === "wechat"}>
        <SocialWechatTab
          cfg={() => cfg()}
          saving={() => saving()}
          loggingOut={() => loggingOut()}
          cooldownRemaining={wechatRemaining}
          testingPlatform={() => testingPlatform()}
          testResults={() => testResults()}
          onOpenLogin={() => loginPlatform.set("wechat")}
          onLogout={() => handleLogout("wechat")}
          onRunTest={() => runTest("wechat")}
          onRunDajialaTest={() => runTest("wechat_dajiala")}
          onSavePatch={savePatch}
        />
      </If>

      <If when={activeTab() === "youtube" || activeTab() === "bilibili" || activeTab() === "ted"}>
        <SocialVideoTab platform={activeTab() as "youtube" | "bilibili" | "ted"} />
      </If>

      <If when={activeTab() === "everyinfra"}>
        <SocialEveryInfraTab
          cfg={() => cfg()}
          saving={() => saving()}
          testingPlatform={() => testingPlatform()}
          testResults={() => testResults()}
          onRunTest={() => void runTest("everyinfra")}
          onSavePatch={savePatch}
        />
      </If>

      <If when={activeTab() === "pinterest"}>
        <PinterestSettings />
      </If>
      <If when={activeTab() === "more"}>
        <SocialMorePlatformsTab
          cfg={() => cfg()}
          saving={() => saving()}
          testingPlatform={() => testingPlatform()}
          testResults={() => testResults()}
          onSavePatch={savePatch}
          onRunTest={(p) => runTest(p)}
        />
      </If>

      {/* Shared In-App Login & Follow Import Modals */}
      <SocialLoginDialog
        platform={loginPlatform}
        onClose={() => loginPlatform.set(null)}
        onSuccess={(nextCfg) => {
          const p = loginPlatform();
          cfg.set(nextCfg);
          if (p) {
            testResults.update((m) => {
              const next = { ...m };
              delete next[p];
              return next;
            });
          }
          if (p === "x") {
            void refreshXStatus(false);
          }
          if (p === "x" || p === "weibo" || p === "jike" || p === "zhihu" || p === "reddit") {
            void runTest(p);
          }
        }}
      />

      <JikeFollowsDialog
        open={jikeFollowsOpen}
        onClose={() => jikeFollowsOpen.set(false)}
      />
      <WeiboFollowsDialog
        open={weiboFollowsOpen}
        onClose={() => weiboFollowsOpen.set(false)}
      />
      <ZhihuFollowsDialog
        open={zhihuFollowsOpen}
        onClose={() => zhihuFollowsOpen.set(false)}
      />
      <RedditFollowsDialog
        open={redditFollowsOpen}
        onClose={() => redditFollowsOpen.set(false)}
      />
    </View>
  );
}
