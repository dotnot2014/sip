/**
 * [INPUT]: PinterestBoards 接收本机会话变化。openDiscoverWithScope 直达图库。sipApi 打开原生登录窗并查询会话。SocialPlatformSubsCard 维护公开订阅。
 * [OUTPUT]: refreshPinterestSession 更新搜索菜单。PinterestAccount 打开登录或个人首页。PinterestSettings 登录后自动读取画板，按选择订阅。
 * [POS]: 发现页和设置页共用会话。个人推荐留在 Pinterest 窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, openUrl, signal, Text, View } from "nsh";
import { openDiscoverWithScope, sipSettings } from "../store/appStore";
import { sipApi } from "../api/client";
import { t } from "../utils/i18n";
import { createPinterestBoards } from "./PinterestBoards";
import { SipButton } from "./SipButton";
import { SocialPlatformSubsCard } from "./SocialPlatformSubsCard";

const HOME = "https://www.pinterest.com/";
export const pinterestSessionActive = signal(false);
let windowSession: number | undefined;
let revision = 0;

export async function refreshPinterestSession() {
  const ticket = ++revision;
  try {
    const status = await sipApi.pinterestSession();
    if (ticket === revision) pinterestSessionActive.set(status.hasSession);
  } catch {
    // -- 状态未知时仍允许打开图库，账号页提供手动检查。 --
  }
}

export function PinterestAccount(props: { settings?: boolean }) {
  const boards = createPinterestBoards();
  const busy = signal(false);
  let browsing = false;
  const supported = signal(true);
  const problem = signal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  let disposed = false;

  function stop() {
    ++epoch;
    if (timer !== undefined) clearTimeout(timer);
  }
  cleanup(() => { disposed = true; stop(); });

  // -- 只轮询本次打开的窗口。关闭窗口后保留网页会话。 --
  async function check(refresh = false) {
    const request = ++epoch;
    const session = windowSession;
    try {
      const status = await sipApi.pinterestSession(session);
      if (request !== epoch || disposed || session !== windowSession) return;
      supported.set(status.supported);
      ++revision;
      pinterestSessionActive.set(status.hasSession);
      boards.session(status.hasSession, refresh || (browsing && !status.windowOpen));
      if (!status.windowOpen) browsing = false;
      problem.set(status.loadFailed ? t("pinterest.loadFailed") : "");
      if (status.windowOpen && session !== undefined) {
        timer = setTimeout(check, status.hasSession ? 5000 : 2000);
      } else {
        windowSession = undefined;
      }
    } catch {
      if (request === epoch && !disposed) problem.set(t("pinterest.checkFailed"));
    }
  }

  async function launch(url: string) {
    if (busy()) return;
    if (!supported()) return void openUrl(url);
    stop();
    busy.set(true);
    problem.set("");
    try {
      const result = await sipApi.openNativeSocialLogin(url, "Pinterest");
      if (!result.ok || result.nativeSession == null) throw new Error();
      browsing = url === HOME;
      windowSession = result.nativeSession;
      if (!disposed) timer = setTimeout(check, 1600);
    } catch {
      if (!disposed) problem.set(t("pinterest.loadFailed"));
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  async function logout() {
    if (busy()) return;
    stop();
    busy.set(true);
    try {
      if (windowSession !== undefined) await sipApi.closeNativeSocialLogin(windowSession);
      windowSession = undefined;
      const cleared = await sipApi.clearSocialWebview("pinterest");
      if (!cleared.ok) throw new Error();
      ++revision;
      boards.session(false);
      pinterestSessionActive.set(false);
      if (!disposed) await check();
    } catch {
      if (!disposed) problem.set(t("pinterest.logoutFailed"));
    } finally {
      if (!disposed) busy.set(false);
    }
  }

  void check();
  return (
    <View class="gap-2">
      <View class="flex-row items-center gap-2 flex-wrap">
        <If when={props.settings && sipSettings().showSocial !== false}>
          <SipButton testID="pinterest-open-gallery" size="sm" variant="secondary"
            label={() => t("pinterest.gallery")} onPress={() => openDiscoverWithScope("pinterest", "")} />
        </If>
        <SipButton testID="pinterest-login" size="sm" variant="primary" loading={busy}
          label={() => !supported() ? t("pinterest.browser") : pinterestSessionActive() ? t("pinterest.home") : t("pinterest.login")}
          onPress={() => void launch(pinterestSessionActive() ? HOME : HOME + "login/")} />
        <If when={supported() && pinterestSessionActive()}>
          <boards.Trigger />
          <Text testID="pinterest-session" class="text-[12px] text-muted-foreground">{t("pinterest.session")}</Text>
          <If when={props.settings}>
            <SipButton testID="pinterest-logout" size="xs" variant="ghost" disabled={busy}
              label={() => t("pinterest.logout")} onPress={() => void logout()} />
          </If>
        </If>
        <If when={supported() && (props.settings || Boolean(problem()))}>
          <SipButton testID="pinterest-check" size="xs" variant="ghost" disabled={busy}
            label={() => t("pinterest.check")} onPress={() => { stop(); void check(true); }} />
        </If>
        <If when={Boolean(problem())}>
          <SipButton size="xs" variant="ghost" label={() => t("pinterest.browser")} onPress={() => void openUrl(HOME)} />
        </If>
      </View>
      <boards.Dialog />
      <If when={Boolean(problem())}>
        <Text class="text-[12px] text-muted-foreground">{problem()}</Text>
      </If>
    </View>
  );
}

export function PinterestSettings() {
  return (
    <View class="gap-4">
      <View class="rounded-2xl border border-border bg-card p-5 gap-3">
        <Text class="text-[15px] font-semibold text-foreground">Pinterest</Text>
        <Text class="text-[12px] text-muted-foreground">{t("pinterest.account")}</Text>
        <PinterestAccount settings />
      </View>
      <SocialPlatformSubsCard platforms={["pinterest"]} title={t("pinterest.following")}
        addPlaceholder="https://www.pinterest.com/contemporist/architecture/"
        emptyTitle={t("pinterest.noFeeds")} emptyHint={t("pinterest.subscribeHint")} />
    </View>
  );
}
