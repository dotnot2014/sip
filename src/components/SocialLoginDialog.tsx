/**
 * [INPUT]: manualSignIn 提供手动输入约束。i18n 提供提示。依赖 nsh primitives (cleanup, effect, openUrl, signal, Text, View, WebView, WebViewRef), nsh/base (Input), SipDialog, SipButton, SipSpinner, sipApi, appStore (notify), socialMeta (MAC_SAFARI_UA, isMacPlatform, isWindowsPlatform, isBenignWebViewError, formatLoginLoadError), Icons
 * [OUTPUT]: 本地拒绝导出文件。隐藏两栏输入和保存异常中的凭证。弹窗关闭或切换后丢弃上次登录回执。清理完成才能打开原生窗。exports SocialLoginDialog cross-platform login modal (macOS popup-capable WKWebView OAuth for X/Reddit + Windows popup-capable WebView2 login window with automatic Sip proxy injection & HttpOnly cookie capture for X/Weibo/Zhihu/Xiaohongshu/WeChat/Reddit + guided browser credential paste fallback)
 * [POS]: Shared one-click social login modal invoked by SettingsSocialPanel, PreviewDrawer, and SipShell
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, effect, openUrl, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import {
  formatLoginLoadError,
  isBenignWebViewError,
  isMacPlatform,
  isWindowsPlatform,
  MAC_SAFARI_UA,
} from "../utils/socialMeta";
import { ExternalLink, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";
import { SipSpinner } from "./SipArt";
import { SipDialog } from "./SipDialog";
import { t } from "../utils/i18n";
import { BROWSER_URL, MANUAL_SPEC, manualEntryError, type LoginPlatform } from "../utils/manualSignIn";

const LOGIN_URL: Record<LoginPlatform, string> = {
  x: "https://x.com/i/flow/login",
  weibo:
    "https://passport.weibo.com/sso/signin?entry=miniblog&source=miniblog&url=https%3A%2F%2Fweibo.com%2F",
  jike: "https://web.okjike.com",
  zhihu: "https://www.zhihu.com/signin",
  xiaohongshu: "https://www.xiaohongshu.com/explore",
  wechat: "https://mp.weixin.qq.com/",
  reddit: "https://www.reddit.com/login/",
};

function buildManualPatch(
  p: LoginPlatform,
  rawCookie: string,
  rawExtra: string
): Parameters<typeof sipApi.saveSocialConfig>[0] {
  const cookie = rawCookie.trim();
  const extra = rawExtra.trim();
  if (p === "x") {
    if (cookie.includes("=")) {
      if (extra && !cookie.toLowerCase().includes("ct0=")) {
        return { xCookie: `${cookie.replace(/;+\s*$/, "")}; ct0=${extra}` };
      }
      return { xCookie: cookie };
    }
    return { xCookie: extra ? `auth_token=${cookie}; ct0=${extra}` : cookie };
  }
  if (p === "weibo") return { weiboCookie: cookie };
  if (p === "jike") {
    return {
      jikeCookie: cookie.includes("=") ? cookie : `x-jike-access-token=${cookie}`,
    };
  }
  if (p === "zhihu") {
    return {
      zhihuCookie: cookie.includes("=") ? cookie : `z_c0=${cookie}`,
    };
  }
  if (p === "xiaohongshu") return { xhsCookie: cookie };
  if (p === "reddit") return { redditCookie: cookie };
  return { wechatMpCookie: cookie, wechatMpToken: extra };
}

function usesPopupNativeWindow(p: LoginPlatform, isMac: boolean, isWindows: boolean): boolean {
  if (isMac) return p === "x" || p === "reddit";
  if (isWindows) return p !== "jike";
  return false;
}

function defaultToManualMode(p: LoginPlatform, isMac: boolean, isWindows: boolean): boolean {
  return !isMac && !isWindows && p !== "jike";
}

function nativeWindowTitle(p: LoginPlatform): string {
  switch (p) {
    case "x":
      return "登录 X 账号（建议使用只读小号，支持 Google / Apple 登录）";
    case "reddit":
      return "登录 Reddit 账号（支持 Google / Apple 登录）";
    case "weibo":
      return "登录微博账号";
    case "zhihu":
      return "登录知乎账号";
    case "xiaohongshu":
      return "登录小红书账号";
    case "wechat":
      return "登录微信公众平台（个人订阅号）";
    default:
      return "登录账号";
  }
}

// 独立登录窗在应用内共用。先完成上次关闭或清理，再开始下一次打开。
let nativeLoginQueue = Promise.resolve();

export function SocialLoginDialog(props: {
  platform: () => LoginPlatform | null;
  reason?: () => string | null;
  onClose: () => void;
  onSuccess: (config: SocialConfigStatus) => void;
}) {
  const isMac = isMacPlatform();
  const isWindows = isWindowsPlatform();
  const webViewUserAgent = isMac ? MAC_SAFARI_UA : undefined;

  const checking = signal(false);
  const webviewReady = signal(false);
  const nativeWindowActive = signal(false);
  const nativeWindowClosed = signal(false);
  const manualMode = signal(false);
  const manualCookie = signal("");
  const manualExtra = signal("");
  const manualSaving = signal(false);
  const manualError = signal<string | null>(null);
  const statusText = signal("等待登录完成，成功后将自动读取并关闭");
  const loadError = signal<string | null>(null);
  let webViewRef: WebViewRef | null = null;
  let capturedOnce = false;
  let attempt = 0;
  let nativeSession: number | undefined;
  let nativeOpened = false;

  const isCurrent = (p: LoginPlatform, expected: number) =>
    attempt === expected && props.platform() === p;

  function retireWindow() {
    attempt += 1;
    checking.set(false);
    manualSaving.set(false);
    webviewReady.set(false);
    nativeWindowActive.set(false);
    if (nativeOpened) {
      const session = nativeSession;
      nativeOpened = false;
      nativeSession = undefined;
      nativeLoginQueue = nativeLoginQueue.then(async () => {
        await sipApi.closeNativeSocialLogin(session);
      }).catch(() => {});
    }
  }

  function launchWindowMode(p: LoginPlatform, clear: boolean) {
    retireWindow();
    const expected = attempt;
    loadError.set(null);
    nativeWindowClosed.set(false);
    nativeLoginQueue = nativeLoginQueue.then(async () => {
      if (!isCurrent(p, expected) || manualMode()) return;
      if (clear) {
        const cleaned = await sipApi.clearSocialWebview(p);
        if (!isCurrent(p, expected) || manualMode()) return;
        if (!cleaned.ok) {
          loadError.set("未能清理上次登录状态，请重新打开登录窗口后重试。");
          return;
        }
      }
      if (usesPopupNativeWindow(p, isMac, isWindows)) {
        const res = await sipApi.openNativeSocialLogin(LOGIN_URL[p], nativeWindowTitle(p)).catch(() => null);
        if (!isCurrent(p, expected) || manualMode()) {
          if (res?.ok) await sipApi.closeNativeSocialLogin(res.nativeSession);
          return;
        }
        if (res?.ok) {
          nativeOpened = true;
          nativeSession = res.nativeSession;
          nativeWindowActive.set(true);
          statusText.set("已在独立窗口打开登录页，完成登录后将自动捕获并关闭");
        } else if (isWindows || p === "reddit") {
          manualMode.set(true);
          manualError.set(isWindows
            ? "未检测到可用的 Edge WebView2 运行时，已切换为浏览器凭证模式。"
            : "独立登录窗口不可用，已切换为浏览器凭证模式。");
          return;
        }
      }
      webviewReady.set(true);
    }).catch(() => {
      if (isCurrent(p, expected)) {
        loadError.set("无法打开登录窗口，请重试。");
      }
    });
  }

  function closeDialogAndNative() {
    retireWindow();
    props.onClose();
  }

  function switchToManualMode() {
    retireWindow();
    nativeWindowClosed.set(false);
    loadError.set(null);
    manualError.set(null);
    manualMode.set(true);
  }

  function switchToWindowMode(p: LoginPlatform) {
    manualMode.set(false);
    manualError.set(null);
    launchWindowMode(p, true);
  }

  async function saveManualCredential() {
    const p = props.platform();
    if (!p || manualSaving()) return;
    const expected = attempt;
    const spec = MANUAL_SPEC[p];
    const cookieVal = manualCookie().trim();
    const extraVal = manualExtra().trim();
    if (!cookieVal) {
      manualError.set("请先粘贴登录凭证");
      return;
    }
    const reason = manualEntryError(p, cookieVal, extraVal);
    if (reason) {
      manualError.set(reason);
      return;
    }
    manualSaving.set(true);
    manualError.set(null);
    try {
      const patch = buildManualPatch(p, cookieVal, extraVal);
      const config = await sipApi.saveSocialConfig(patch);
      if (!isCurrent(p, expected)) return;
      capturedOnce = true;
      manualCookie.set("");
      manualExtra.set("");
      props.onSuccess(config);
      closeDialogAndNative();
      notify(spec.successMsg);
      return;
    } catch {
      if (isCurrent(p, expected)) manualError.set(t("manualSignIn.saveFailed"));
    } finally {
      if (isCurrent(p, expected)) manualSaving.set(false);
    }
  }

  async function tryCapture(manual: boolean) {
    const p = props.platform();
    if (!p || manualMode() || !webviewReady() || capturedOnce || checking()) return;
    if (nativeWindowClosed()) return;
    const expected = attempt;
    const session = nativeSession;
    checking.set(true);
    if (manual && isCurrent(p, expected)) {
      statusText.set("正在读取登录凭证…");
    }
    try {
      if (p === "jike" && webViewRef) {
        try {
          const raw = await webViewRef.evaluate(
            `(() => {
              try {
                return {
                  accessToken: (localStorage.getItem("JK_ACCESS_TOKEN") || "").trim(),
                  refreshToken: (localStorage.getItem("JK_REFRESH_TOKEN") || "").trim(),
                  deviceId: (localStorage.getItem("JK_DEVICE_ID") || "").trim(),
                };
              } catch {
                return { accessToken: "", refreshToken: "", deviceId: "" };
              }
            })()`,
            { timeout: 2500 }
          );
          const val = raw?.value;
          if (val && typeof val === "object" && !Array.isArray(val)) {
            const rec = val as Record<string, unknown>;
            const accessToken = typeof rec.accessToken === "string" ? rec.accessToken.trim() : "";
            const refreshToken = typeof rec.refreshToken === "string" ? rec.refreshToken.trim() : "";
            const deviceId = typeof rec.deviceId === "string" ? rec.deviceId.trim() : "";
            if (accessToken.length >= 12) {
              const parts = [`x-jike-access-token=${accessToken}`];
              if (refreshToken) parts.push(`x-jike-refresh-token=${refreshToken}`);
              if (deviceId) parts.push(`x-jike-device-id=${deviceId}`);
              if (!isCurrent(p, expected)) return;
              const config = await sipApi.saveSocialConfig({ jikeCookie: parts.join("; ") });
              if (!isCurrent(p, expected)) return;
              capturedOnce = true;
              props.onSuccess(config);
              closeDialogAndNative();
              notify("已登录即刻，动态直连已就绪");
              return;
            }
          }
        } catch {
          // Page may be navigating or evaluate unavailable; fall back to cookie store check.
        }
      }
      if (p === "xiaohongshu" && webViewRef) {
        try {
          const authCheck = await webViewRef.evaluate(
            `(() => {
              try {
                const unwrap = (v) => (v && typeof v === "object" ? (v._value ?? v.value ?? v._rawValue ?? v) : v);
                const st = window.__INITIAL_STATE__ || {};
                const u = st.user || {};
                const info = unwrap(u.userInfo) || {};
                const hasUid = typeof info.userId === "string" && info.userId.trim().length > 0 && !info.guest;
                const hasSidebarProfile = Boolean(document.querySelector('.user.side-bar-component a[href*="/user/profile/"]'));
                const hasLoginWall = Boolean(document.querySelector('.login-container, .login-modal'));
                return { loggedIn: unwrap(u.loggedIn) === true || (hasUid && !hasLoginWall) || (hasSidebarProfile && !hasLoginWall) };
              } catch {
                return { loggedIn: false };
              }
            })()`,
            { timeout: 2500 }
          );
          const v = authCheck?.value;
          const loggedIn =
            Boolean(v && typeof v === "object" && !Array.isArray(v) && (v as Record<string, unknown>).loggedIn);
          if (!loggedIn) {
            if (manual && isCurrent(p, expected)) {
              statusText.set("当前仍为小红书访客态，请先使用小红书 App 扫码完成登录");
            }
            return;
          }
        } catch {
          if (manual && isCurrent(p, expected)) {
            statusText.set("正在等待小红书页面加载完成，请稍后重试");
          }
          return;
        }
      }
      if (p === "weibo" && !manual && webViewRef) {
        try {
          const loc = await webViewRef.evaluate(
            `(() => ({ host: location.hostname || "", path: location.pathname || "" }))()`,
            { timeout: 2000 }
          );
          const v = loc?.value;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            const rec = v as Record<string, unknown>;
            const host = typeof rec.host === "string" ? rec.host.toLowerCase() : "";
            const path = typeof rec.path === "string" ? rec.path.toLowerCase() : "";
            if (
              host.includes("passport.weibo.com") ||
              host.includes("login.sina.com.cn") ||
              path.startsWith("/newlogin") ||
              path.startsWith("/login") ||
              path.startsWith("/visitor")
            ) {
              return;
            }
          }
        } catch {
          // Navigating between passport and weibo.com; wait for next poll.
          return;
        }
      }
      if (p === "reddit" && !manual && webViewRef && !nativeWindowActive()) {
        try {
          const loc = await webViewRef.evaluate(
            `(() => ({ host: location.hostname || "", path: location.pathname || "" }))()`,
            { timeout: 2000 }
          );
          const v = loc?.value;
          if (v && typeof v === "object" && !Array.isArray(v)) {
            const rec = v as Record<string, unknown>;
            const path = typeof rec.path === "string" ? rec.path.toLowerCase() : "";
            if (path.startsWith("/login") || path.startsWith("/register") || path.startsWith("/account/login")) {
              return;
            }
          }
        } catch {
          return;
        }
      }
      let extraToken: string | undefined;
      if (p === "wechat" && webViewRef && !nativeWindowActive()) {
        try {
          const loc = await webViewRef.evaluate(
            `(() => ({ href: location.href || "" }))()`,
            { timeout: 2500 },
          );
          const v = loc?.value;
          const href =
            v && typeof v === "object" && !Array.isArray(v) && typeof (v as Record<string, unknown>).href === "string"
              ? String((v as Record<string, unknown>).href)
              : "";
          const m = href.match(/[?&]token=(\d{5,20})/);
          if (!m) {
            if (manual && isCurrent(p, expected)) {
              statusText.set("尚未进入微信公众平台后台，请先用微信扫码确认登录");
            }
            return;
          }
          extraToken = m[1];
        } catch {
          if (manual && isCurrent(p, expected)) {
            statusText.set("正在等待微信公众平台跳转完成，请稍后重试");
          }
          return;
        }
      }
      if (!isCurrent(p, expected)) return;
      const res = await sipApi.captureSocialCookie(p, extraToken, manual, session);
      if (!isCurrent(p, expected)) return;
      if (res.captured) {
        capturedOnce = true;
        props.onSuccess(res.config);
        closeDialogAndNative();
        notify(
          p === "x"
            ? "已登录 X 小号，实时时间线已就绪"
            : p === "jike"
              ? "已登录即刻，动态直连已就绪"
              : p === "zhihu"
                ? "已登录知乎，答主与专栏直连已就绪"
                : p === "xiaohongshu"
                  ? "已登录小红书，笔记直连已就绪"
                  : p === "wechat"
                    ? "已登录微信公众平台，全网公众号直连已就绪"
                    : p === "reddit"
                      ? "已登录 Reddit，社区与用户动态直连已就绪"
                      : "已登录微博，实时直连已就绪"
        );
        return;
      }
      if (nativeWindowActive()) {
        if (res.nativeError) {
          loadError.set(res.nativeError);
        }
        if (res.nativeWindowOpen === false) {
          nativeWindowClosed.set(true);
          statusText.set("登录窗口已关闭，可重新唤起窗口或改用浏览器凭证。");
          return;
        }
      }
      if (manual && isCurrent(p, expected)) {
        statusText.set(
          p === "reddit"
            ? "尚未检测到 Reddit 登录完成，请先在登录窗口完成登录并进入 Reddit 首页后再点此读取"
            : "尚未检测到登录状态，请先在上方完成登录后重试"
        );
      }
    } catch (e) {
      if (manual && isCurrent(p, expected)) {
        statusText.set(`读取失败：${String(e)}`);
      }
    } finally {
      if (isCurrent(p, expected)) checking.set(false);
    }
  }

  effect(() => {
    const p = props.platform();
    capturedOnce = false;
    loadError.set(null);
    webviewReady.set(false);
    nativeWindowActive.set(false);
    nativeWindowClosed.set(false);
    manualCookie.set("");
    manualExtra.set("");
    manualError.set(null);
    manualSaving.set(false);
    const openManual = p ? defaultToManualMode(p, isMac, isWindows) : false;
    manualMode.set(openManual);
    statusText.set(
      p === "x"
        ? "登录完成后自动读取并关闭。"
        : "等待登录完成，成功后将自动读取并关闭"
    );
    if (!p) return;
    if (!openManual) launchWindowMode(p, true);
    const timer = setInterval(() => {
      void tryCapture(false);
    }, 1800);
    cleanup(() => {
      clearInterval(timer);
      retireWindow();
    });
  });

  return (
    <If when={props.platform()}>
      {(plat) => (
        <SipDialog
          open={true}
          testID="social-login-dialog"
          width={640}
          height={manualMode() ? undefined : 660}
          onClose={closeDialogAndNative}
          title={() =>
            plat() === "x"
              ? "登录 X（建议使用只读小号）"
              : plat() === "jike"
                ? "登录即刻账号"
                : plat() === "zhihu"
                  ? "登录知乎账号"
                  : plat() === "xiaohongshu"
                    ? "登录小红书账号"
                    : plat() === "wechat"
                      ? "登录微信公众平台（个人订阅号）"
                      : plat() === "reddit"
                        ? "登录 Reddit 账号"
                        : "登录微博"
          }
          subtitle={() => {
            const custom = props.reason?.();
            if (custom) return custom;
            if (manualMode()) {
              return !isMac && !isWindows
                ? `在系统浏览器完成 ${MANUAL_SPEC[plat()].label} 登录（支持 Google / Apple 与浏览器代理），复制凭证粘贴到此即可。`
                : "当内置登录窗受代理影响时，可直接粘贴已登录浏览器的凭证；凭证仅存本机。";
            }
            return plat() === "x"
              ? "凭证仅保存在本机，与浏览器主号隔离；登录成功后自动关闭。"
              : plat() === "jike"
                ? "使用即刻 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                : plat() === "zhihu"
                  ? "使用知乎 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                  : plat() === "xiaohongshu"
                    ? "使用小红书 App 扫码登录，凭证仅保存在本机，成功后自动读取关闭。"
                    : plat() === "wechat"
                      ? "使用微信扫码登录你的免费个人订阅号，凭证仅保存在本机，成功后自动读取关闭。"
                      : plat() === "reddit"
                        ? "支持账号密码或 Google/Apple 登录 Reddit，凭证仅保存在本机，成功后自动读取关闭。"
                        : "支持微博 App 扫码或密码登录，凭证仅保存在本机。";
          }}
          bodyClass={
            manualMode()
              ? "flex-col bg-card"
              : "flex-1 flex-col overflow-hidden bg-white dark:bg-[#141311]"
          }
          footerLeft={
            <If
              when={manualMode()}
              else={
                <View class="flex-row items-center gap-2">
                  <SipButton
                    size="xs"
                    variant="secondary"
                    icon={RefreshCw}
                    label={nativeWindowActive() ? "重新打开窗口" : "刷新"}
                    onPress={() => {
                      loadError.set(null);
                      nativeWindowClosed.set(false);
                      if (nativeWindowActive() || !webviewReady()) {
                        launchWindowMode(plat(), !webviewReady());
                      } else {
                        webViewRef?.reload();
                      }
                    }}
                  />
                  <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                    {statusText()}
                  </Text>
                </View>
              }
            >
              <If
                when={isMac || isWindows || plat() === "jike"}
                else={
                  <Text class="text-[11.5px] text-muted-foreground">
                    凭证仅保存在本机，可随时在设置中退出。
                  </Text>
                }
              >
                <SipButton
                  size="xs"
                  variant="ghost"
                  label="返回窗口登录"
                  onPress={() => switchToWindowMode(plat())}
                />
              </If>
            </If>
          }
          footerRight={
            <If
              when={manualMode()}
              else={
                <>
                  <SipButton
                    size="sm"
                    variant="secondary"
                    label="取消"
                    onPress={closeDialogAndNative}
                  />
                  <SipButton
                    testID="social-login-capture-btn"
                    size="sm"
                    variant="primary"
                    label="我已登录，立即读取"
                    loadingLabel="读取中…"
                    loading={checking}
                    onPress={() => void tryCapture(true)}
                  />
                </>
              }
            >
              <>
                <SipButton
                  size="sm"
                  variant="secondary"
                  label="取消"
                  onPress={closeDialogAndNative}
                />
                <SipButton
                  testID="social-login-manual-save"
                  size="sm"
                  variant="primary"
                  label="保存并连接"
                  loadingLabel="保存中…"
                  loading={manualSaving}
                  disabled={() =>
                    !manualCookie().trim() ||
                    (Boolean(MANUAL_SPEC[plat()].extraRequired) && !manualExtra().trim())
                  }
                  onPress={() => void saveManualCredential()}
                />
              </>
            </If>
          }
        >
          <If
            when={manualMode()}
            else={
              <>
                <If when={Boolean(loadError())}>
                  <View class="px-4 py-2.5 bg-rose-50 dark:bg-rose-950/30 border-b border-rose-200/70 dark:border-rose-800/50 flex-row items-center justify-between gap-3">
                    <Text class="flex-1 text-[12px] leading-[17px] text-rose-700 dark:text-rose-300">
                      {formatLoginLoadError(loadError(), MANUAL_SPEC[plat()].label)}
                    </Text>
                    <SipButton
                      testID="social-login-switch-manual-btn"
                      size="xs"
                      variant="secondary"
                      label="改用浏览器凭证"
                      onPress={switchToManualMode}
                    />
                  </View>
                </If>
                <View class="flex-1 w-full bg-white dark:bg-[#141311]">
                  <If
                    when={webviewReady() && !nativeWindowActive()}
                    else={
                      nativeWindowActive() ? (
                        <View class="flex-1 items-center justify-center px-10 gap-4">
                          <If when={!nativeWindowClosed()}>
                            <SipSpinner size={22} />
                          </If>
                          <Text class="text-[15px] font-semibold text-foreground text-center">
                            {nativeWindowClosed()
                              ? `${MANUAL_SPEC[plat()].label} 独立登录窗口已关闭`
                              : `已在独立窗口打开 ${MANUAL_SPEC[plat()].label} 登录页`}
                          </Text>
                          <Text class="text-[12.5px] text-muted-foreground text-center leading-relaxed">
                            {plat() === "x"
                              ? `独立窗口完整支持 Google / Apple 弹窗授权与账号密码登录（建议使用只读小号）${isWindows ? "，并自动复用 Sip 当前生效代理" : ""}。完成登录后，Sip 会自动读取本机登录态并关闭窗口。`
                              : plat() === "reddit"
                                ? `独立窗口完整支持 Google / Apple 弹窗授权与账号密码登录${isWindows ? "，并自动复用 Sip 当前生效代理" : ""}。完成登录后，Sip 会自动读取本机登录态并关闭窗口。`
                                : "请在弹出的独立登录窗口中完成扫码或账号密码登录。完成后 Sip 会自动读取本机登录态并关闭窗口。"}
                          </Text>
                          <View class="flex-row flex-wrap items-center justify-center gap-2.5 pt-1">
                            <SipButton
                              size="sm"
                              variant="secondary"
                              label="重新唤起登录窗口"
                              onPress={() => launchWindowMode(plat(), false)}
                            />
                            <SipButton
                              testID="social-login-native-manual-btn"
                              size="sm"
                              variant="secondary"
                              label="改用浏览器凭证"
                              onPress={switchToManualMode}
                            />
                            <SipButton
                              size="sm"
                              variant="primary"
                              label="我已登录，立即读取"
                              loadingLabel="读取中…"
                              loading={checking}
                              onPress={() => void tryCapture(true)}
                            />
                          </View>
                        </View>
                      ) : (
                        <View class="flex-1 items-center justify-center gap-2">
                          <SipSpinner size={20} />
                          <Text class="text-[12px] text-muted-foreground">正在准备干净的登录环境…</Text>
                        </View>
                      )
                    }
                  >
                    <WebView
                      ref={(el) => {
                        webViewRef = el;
                      }}
                      src={LOGIN_URL[plat()]}
                      userAgent={webViewUserAgent}
                      class="flex-1 w-full h-full"
                      onLoadStart={() => {
                        loadError.set(null);
                      }}
                      onLoad={() => {
                        loadError.set(null);
                        void tryCapture(false);
                      }}
                      onNavigationStateChange={() => {
                        void tryCapture(false);
                      }}
                      onError={(e) => {
                        if (isBenignWebViewError(e.message, e.code)) return;
                        loadError.set(e.message || "网络错误");
                      }}
                    />
                  </If>
                </View>
              </>
            }
          >
            <View testID="social-login-manual-view" class="px-5 py-5 gap-4">
              <View class="rounded-xl border border-border bg-secondary/70 p-4 gap-2">
                <Text class="text-[13px] font-semibold text-foreground">
                  {!isMac && !isWindows
                    ? `通过浏览器登录 ${MANUAL_SPEC[plat()].label}（推荐）`
                    : `粘贴浏览器中的 ${MANUAL_SPEC[plat()].label} 登录凭证`}
                </Text>
                <Text class="text-[12px] leading-[18px] text-muted-foreground">
                  {!isMac && !isWindows
                    ? "当前平台需在浏览器中登录。凭证仅保存在本机，过期后需重新登录。"
                    : "若独立登录窗受网络/代理限制或未安装 WebView2 运行时，可以直接复用你已在浏览器中登录的凭证。所有凭证仅保存在本机。"}
                </Text>
              </View>

              <View class="gap-2">
                <Text class="text-[12px] font-medium text-foreground">
                  第一步：在系统浏览器登录账号
                </Text>
                <View class="flex-row items-center gap-2">
                  <SipButton
                    testID="social-login-open-browser-btn"
                    size="sm"
                    variant="secondary"
                    icon={ExternalLink}
                    label={`在浏览器打开 ${MANUAL_SPEC[plat()].label}`}
                    onPress={() => void openUrl(BROWSER_URL[plat()])}
                  />
                </View>
              </View>

              <View class="gap-2">
                <Text class="text-[12px] font-medium text-foreground">
                  第二步：粘贴登录凭证
                </Text>
                <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
                  {MANUAL_SPEC[plat()].guide}
                </Text>
                <View class="flex-row items-center gap-2 pt-0.5">
                  <Input
                    testID="social-login-manual-cookie"
                    class="flex-1 h-9 px-3 rounded-lg border border-border bg-background text-[12px] text-foreground"
                    masked
                    value={manualCookie()}
                    placeholder={MANUAL_SPEC[plat()].placeholder}
                    onChange={(e) => {
                      manualCookie.set(e.value);
                      if (manualError()) manualError.set(null);
                    }}
                    onSubmit={() => void saveManualCredential()}
                  />
                  <If when={Boolean(MANUAL_SPEC[plat()].extraPlaceholder)}>
                    <Input
                      testID="social-login-manual-extra"
                      class="w-36 h-9 px-3 rounded-lg border border-border bg-background text-[12px] text-foreground"
                      masked
                      value={manualExtra()}
                      placeholder={MANUAL_SPEC[plat()].extraPlaceholder}
                      onChange={(e) => {
                        manualExtra.set(e.value);
                        if (manualError()) manualError.set(null);
                      }}
                      onSubmit={() => void saveManualCredential()}
                    />
                  </If>
                </View>
                <If when={Boolean(manualError())}>
                  <Text class="text-[11.5px] text-rose-600 dark:text-rose-400">
                    {manualError()}
                  </Text>
                </If>
              </View>
            </View>
          </If>
        </SipDialog>
      )}
    </If>
  );
}
