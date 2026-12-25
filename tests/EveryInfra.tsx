/**
 * [INPUT]: SettingsSocialPanel、合成配置与本机 RPC 模拟。
 * [OUTPUT]: 模拟 EveryInfra Key 保存、免费查余额检测与状态更新。
 * [POS]: EveryInfra.test.tsx 驱动真实 SettingsSocialPanel 的 EveryInfra 标签页。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SettingsSocialPanel } from "../src/components/SettingsSocialPanel";
import { settingsSubTab } from "../src/store/appStore";
import type { SocialConfigStatus } from "../src/types";

let config: SocialConfigStatus = {
  showSocial: true,
  weiboCookieConfigured: false,
  weiboCookieMask: "",
  twitterApiConfigured: false,
  twitterApiMask: "",
  xCookieConfigured: false,
  xCookieMask: "",
  everyinfraConfigured: false,
  everyinfraMask: "",
};

const savedKeySeen = signal("");
const testCalls = signal(0);

sipApi.getSocialConfig = async () => config;
sipApi.saveSocialConfig = async (patch) => {
  if (typeof patch.everyinfraApiKey === "string") {
    savedKeySeen.set(patch.everyinfraApiKey);
    const has = patch.everyinfraApiKey.trim().length > 0;
    config = {
      ...config,
      everyinfraConfigured: has,
      everyinfraMask: has ? "ei_t••••7890" : "",
    };
  }
  return config;
};
sipApi.youtubeAuthStatus = async () => ({ signedIn: false });
sipApi.bilibiliAuthStatus = async () => ({ signedIn: false });
sipApi.tedAuthStatus = async () => ({ signedIn: false });
sipApi.testSocialConnection = async (platform) => {
  if (platform !== "everyinfra") {
    return { ok: false, ms: 1, message: "unexpected platform" };
  }
  testCalls.update((n) => n + 1);
  return {
    ok: true,
    ms: 42,
    balanceUsd: 12.5,
    rateLimitRpm: 180,
    message: "EveryInfra 已连通 · 余额 $12.50 · 限速 180 次/分",
  };
};

settingsSubTab.set("x");
mount(() => (
  <Window id="main" title="EveryInfra 设置回归" defaultSize={{ width: 980, height: 830 }}>
    <View class="flex-1 bg-background p-4 gap-3">
      <Text testID="ei-saved-key">{`SAVED:${savedKeySeen()}`}</Text>
      <Text testID="ei-test-calls">{`TESTS:${testCalls()}`}</Text>
      <Scroll class="flex-1" contentClass="pb-6">
        <SettingsSocialPanel />
      </Scroll>
    </View>
  </Window>
));
