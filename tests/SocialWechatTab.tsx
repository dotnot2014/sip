/**
 * [INPUT]: SettingsSocialPanel、合成配置与本机 RPC 模拟。
 * [OUTPUT]: 模拟检测成功、登录过期及随时间自然结束的频控。
 * [POS]: SocialWechatTab.test.tsx 驱动真实 Sip 设置面板。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SettingsSocialPanel } from "../src/components/SettingsSocialPanel";
import { SipButton } from "../src/components/SipButton";
import { settingsSubTab } from "../src/store/appStore";
import type { SocialConfigStatus } from "../src/types";

const config: SocialConfigStatus = {
  showSocial: true,
  weiboCookieConfigured: false,
  weiboCookieMask: "",
  twitterApiConfigured: false,
  twitterApiMask: "",
  xCookieConfigured: false,
  xCookieMask: "",
  wechatMpConfigured: true,
  wechatDajialaConfigured: true,
  wechatDajialaMask: "DJL••••0001",
  wechatBridgeBaseUrl: "http://127.0.0.1:8001",
};

let expiresAt = 0;
let statusUnavailableUntil = 0;
let outcome: "valid" | "expired" | "limited" = "valid";
const checks = signal(0);
const remainingSecs = () => Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));

sipApi.getSocialConfig = async () => config;
sipApi.getWechatCircuitStatus = async () => {
  if (Date.now() < statusUnavailableUntil) throw new Error("模拟本机状态暂不可读");
  return { remainingSecs: remainingSecs() };
};
sipApi.youtubeAuthStatus = async () => ({ signedIn: false });
sipApi.bilibiliAuthStatus = async () => ({ signedIn: false });
sipApi.tedAuthStatus = async () => ({ signedIn: false });
sipApi.testSocialConnection = async (platform) => {
  if (platform !== "wechat") throw new Error("只允许合成公众号调用");
  checks.update((count) => count + 1);
  if (outcome === "limited") {
    outcome = "valid";
    expiresAt = Date.now() + 2500;
    statusUnavailableUntil = expiresAt + 1500;
    return {
      ok: false, ms: 0, message: "微信公众平台触发频控（ret=200013）",
      circuitOpen: true, circuitRemainingSecs: remainingSecs(),
    };
  }
  return {
    ok: outcome === "valid",
    ms: 85,
    message: outcome === "valid"
      ? "登录态有效。检测仅确认后台会话，不保证订阅成功。"
      : "微信公众平台登录已过期，请重新扫码",
  };
};

settingsSubTab.set("wechat");
mount(() => (
  <Window id="main" title="公众号设置回归" defaultSize={{ width: 920, height: 830 }}>
    <View class="flex-1 bg-background p-4 gap-3">
      <View class="flex-row items-center gap-2">
        <SipButton testID="fixture-expired" size="xs" label="下次检测过期" onPress={() => { outcome = "expired"; }} />
        <SipButton testID="fixture-limited" size="xs" label="下次检测频控" onPress={() => { outcome = "limited"; }} />
        <SipButton testID="fixture-background" size="xs" label="后台触发频控" onPress={() => { expiresAt = Date.now() + 3500; }} />
        <Text>{`CHECKS:${checks()}`}</Text>
      </View>
      <Scroll class="flex-1" contentClass="pb-6">
        <SettingsSocialPanel />
      </Scroll>
    </View>
  </Window>
));
