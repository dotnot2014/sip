/**
 * [INPUT]: depends on nsh primitives (effect, signal, Text, View), nsh/base (Input), sipApi, appStore (sipSettings), SocialConfigStatus, SipButton, and Icons
 * [OUTPUT]: 呈现当前冷却秒数和登录态检测结果。保留极致了和自定义桥接设置。
 * [POS]: Rendered inside SettingsSocialPanel when activeTab === "wechat"
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { sipApi } from "../api/client";
import { sipSettings } from "../store/appStore";
import type { SocialConfigStatus } from "../types";
import { Check, Ico, Link2, RefreshCw } from "./Icons";
import { SipButton } from "./SipButton";

const BRIDGE_PRESETS = [
  { label: "仅默认公共源（清空自定义）", url: "" },
  { label: "本地 we-mp-rss (8001)", url: "http://127.0.0.1:8001" },
  { label: "本地 wewe-rss (4000)", url: "http://127.0.0.1:4000" },
];

export function SocialWechatTab(props: {
  cfg: () => SocialConfigStatus | null;
  saving: () => boolean;
  loggingOut: () => string;
  testingPlatform: () => string;
  testResults: () => Record<string, { ok: boolean; text: string }>;
  onOpenLogin: () => void;
  onLogout: () => void;
  cooldownRemaining: () => number;
  onRunTest: () => void;
  onRunDajialaTest: () => void;
  onSavePatch: (
    patch: Parameters<typeof sipApi.saveSocialConfig>[0],
    label: string,
  ) => Promise<void>;
}) {
  const bridgeUrl = signal(
    props.cfg()?.wechatBridgeBaseUrl ?? sipSettings().wechatBridgeBaseUrl ?? "",
  );
  const touched = signal(false);
  const dajialaKey = signal("");
  const dajialaVerifycode = signal("");

  effect(() => {
    const c = props.cfg();
    if (c && !touched() && typeof c.wechatBridgeBaseUrl === "string") {
      bridgeUrl.set(c.wechatBridgeBaseUrl);
    }
  });

  const connected = () => Boolean(props.cfg()?.wechatMpConfigured);
  const dajialaConfigured = () => Boolean(props.cfg()?.wechatDajialaConfigured);
  const circuitOpen = () => props.cooldownRemaining() > 0;
  const testRes = () => props.testResults().wechat ?? null;
  const dajialaTestRes = () => props.testResults().wechat_dajiala ?? null;

  return (
    <View class="flex-col gap-4">
      {/* Track 3: Dajiala Reliable API Fallback Card */}
      <View class="flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <View class="flex-row items-center gap-2">
          <Text class="text-[14px] font-semibold text-foreground">
            极致了数据 API
          </Text>
          <View
            class={
              dajialaConfigured()
                ? "rounded-full bg-emerald-500/12 px-2 py-0.5"
                : "rounded-full bg-muted px-2 py-0.5"
            }
          >
            <Text
              class={
                dajialaConfigured()
                  ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                  : "text-[11px] text-muted-foreground"
              }
            >
              {dajialaConfigured()
                ? `已配置（${props.cfg()?.wechatDajialaMask || "已保存"}）`
                : "未配置"}
            </Text>
          </View>
        </View>
        <Text class="text-[12px] leading-[1.6] text-muted-foreground">
          已配置时可通过极致了拉取文章列表（约 ¥0.14/次）。批量刷新间隔 4 小时，查询余额免费。
        </Text>

        <View class="flex-row items-center gap-2">
          <Input
            testID="wechat-dajiala-key-input"
            value={dajialaKey()}
            onChange={(e) => dajialaKey.set(e.value)}
            placeholder={
              dajialaConfigured()
                ? "已保存 Key（输入新值覆盖）"
                : "粘贴极致了 API Key…"
            }
            onSubmit={() => {
              if (!dajialaKey().trim()) return;
              void props.onSavePatch(
                {
                  wechatDajialaKey: dajialaKey().trim(),
                  ...(dajialaVerifycode().trim()
                    ? { wechatDajialaVerifycode: dajialaVerifycode().trim() }
                    : {}),
                },
                "极致了 API Key",
              );
              dajialaKey.set("");
            }}
            class="flex-1 text-foreground"
          />
          <Input
            testID="wechat-dajiala-vc-input"
            value={dajialaVerifycode()}
            onChange={(e) => dajialaVerifycode.set(e.value)}
            placeholder="附加码（未设置可留空）"
            class="text-foreground"
            style={{ width: 170 }}
          />
        </View>

        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="wechat-dajiala-save-btn"
            size="sm"
            variant="primary"
            icon={Check}
            label="保存 Key"
            loadingLabel="保存中…"
            loading={() => props.saving()}
            disabled={() => !dajialaKey().trim() && !dajialaVerifycode().trim()}
            onPress={() => {
              const patch: Parameters<typeof sipApi.saveSocialConfig>[0] = {};
              if (dajialaKey().trim()) patch.wechatDajialaKey = dajialaKey().trim();
              if (dajialaVerifycode().trim()) {
                patch.wechatDajialaVerifycode = dajialaVerifycode().trim();
              }
              void props.onSavePatch(patch, "极致了 API 配置").then(() => {
                dajialaKey.set("");
                dajialaVerifycode.set("");
                props.onRunDajialaTest();
              });
            }}
          />
          <SipButton
            testID="wechat-dajiala-test-btn"
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            label="免费查余额 / 测试"
            loadingLabel="查询中…"
            loading={() => props.testingPlatform() === "wechat_dajiala"}
            onPress={props.onRunDajialaTest}
          />
          <If when={dajialaConfigured()}>
            <SipButton
              size="sm"
              variant="secondary"
              label="清除 Key"
              onPress={() =>
                void props.onSavePatch(
                  { wechatDajialaKey: "", wechatDajialaVerifycode: "" },
                  "已清除极致了 Key",
                )
              }
            />
          </If>
        </View>

        <If when={Boolean(dajialaTestRes())}>
          <View
            class={
              dajialaTestRes()?.ok
                ? "rounded-lg border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2"
                : "rounded-lg border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2"
            }
          >
            <Text
              class={
                dajialaTestRes()?.ok
                  ? "text-[12px] text-emerald-800 dark:text-emerald-200"
                  : "text-[12px] text-rose-800 dark:text-rose-200"
              }
            >
              {dajialaTestRes()?.text}
            </Text>
          </View>
        </If>
      </View>

      {/* Track 2: Native mp.weixin.qq.com Login Card */}
      <View class="flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <View class="flex-row items-start justify-between gap-3">
          <View class="flex-1 flex-col gap-1">
            <View class="flex-row items-center gap-2">
              <Text class="text-[14px] font-semibold text-foreground">
                微信公众平台直连（个人订阅号）
              </Text>
              <View
                class={
                  circuitOpen()
                    ? "rounded-full bg-amber-500/12 px-2 py-0.5"
                    : connected()
                      ? "rounded-full bg-emerald-500/12 px-2 py-0.5"
                      : "rounded-full bg-muted px-2 py-0.5"
                }
              >
                <Text
                  class={
                    circuitOpen()
                      ? "text-[11px] font-medium text-amber-700 dark:text-amber-300"
                      : connected()
                        ? "text-[11px] font-medium text-emerald-700 dark:text-emerald-300"
                        : "text-[11px] text-muted-foreground"
                  }
                >
                  {circuitOpen() ? "频控冷却中" : connected() ? "已保存登录态" : "未登录"}
                </Text>
              </View>
            </View>
            <Text class="text-[12px] leading-[1.6] text-muted-foreground">
              扫码登录微信公众平台。登录态保存在本机。检测仅确认后台会话，不保证订阅成功。
            </Text>
          </View>
        </View>

        <If when={circuitOpen()}>
          <View
            testID="wechat-circuit-banner"
            class="flex-col gap-1 rounded-lg border border-amber-200/80 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/30 px-3 py-2"
          >
            <Text class="text-[12px] font-medium text-amber-900 dark:text-amber-200">
              {`微信公众平台频控，${props.cooldownRemaining()} 秒后可重试`}
            </Text>
            <Text class="text-[11.5px] leading-[1.5] text-amber-800/90 dark:text-amber-200/85">
              直连已暂停，无需重新登录。
            </Text>
          </View>
        </If>

        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="wechat-mp-login-btn"
            size="sm"
            variant="primary"
            label={connected() ? "重新扫码登录" : "一键扫码登录"}
            disabled={circuitOpen}
            onPress={props.onOpenLogin}
          />
          <SipButton
            testID="wechat-mp-test-btn"
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            label="检测登录态"
            loadingLabel="检测中…"
            disabled={() => circuitOpen()}
            loading={() => props.testingPlatform() === "wechat"}
            onPress={() => {
              if (circuitOpen()) return;
              props.onRunTest();
            }}
          />
          <If when={connected()}>
            <SipButton
              testID="wechat-mp-logout-btn"
              size="sm"
              variant="secondary"
              label="退出登录"
              loadingLabel="清理中…"
              loading={() => props.loggingOut() === "wechat"}
              onPress={props.onLogout}
            />
          </If>
        </View>

        <If when={!circuitOpen() && Boolean(testRes())}>
          <View
            testID="wechat-mp-test-result"
            class={
              testRes()?.ok
                ? "rounded-lg border border-emerald-200/80 dark:border-emerald-800/50 bg-emerald-50/70 dark:bg-emerald-950/30 px-3 py-2"
                : "rounded-lg border border-rose-200/80 dark:border-rose-800/50 bg-rose-50/70 dark:bg-rose-950/30 px-3 py-2"
            }
          >
            <Text class={testRes()?.ok ? "text-[12px] text-emerald-800 dark:text-emerald-200" : "text-[12px] text-rose-800 dark:text-rose-200"}>
              {testRes()?.text}
            </Text>
          </View>
        </If>
      </View>

      {/* Track 1: Optional Bridge RSS URL Card */}
      <View class="flex-col gap-3 rounded-xl border border-border bg-card p-4">
        <View class="flex-col gap-1">
          <View class="flex-row items-center gap-1.5">
            <Ico icon={Link2} size={14} class="text-muted-foreground" />
            <Text class="text-[13.5px] font-semibold text-foreground">
              自定义公众号 RSS 桥接地址（可选，免登录优先探测）
            </Text>
          </View>
          <Text class="text-[12px] leading-[1.6] text-muted-foreground">
            粘贴 mp.weixin.qq.com/s/... 文章链接订阅时，Sip 会先自动提取公众号 biz
            并优先探测自建桥接服务（兼容 we-mp-rss / wewe-rss）与默认公共源；未收录时自动切到上方微信公众平台直连。支持
            {" `{num}` / `{biz}` / `{id}` "}模板占位符。
          </Text>
        </View>

        <View class="flex-row items-center gap-2">
          <Input
            testID="wechat-bridge-url-input"
            value={bridgeUrl()}
            onChange={(e) => {
              touched.set(true);
              bridgeUrl.set(e.value);
            }}
            placeholder="如 http://127.0.0.1:8001"
            onSubmit={() =>
              void props.onSavePatch(
                { wechatBridgeBaseUrl: bridgeUrl().trim() },
                "公众号桥接地址",
              )
            }
            class="flex-1 text-foreground"
          />
          <SipButton
            testID="wechat-bridge-save-btn"
            size="sm"
            variant="primary"
            icon={Check}
            label="保存"
            loadingLabel="保存中…"
            loading={() => props.saving()}
            onPress={() =>
              void props.onSavePatch(
                { wechatBridgeBaseUrl: bridgeUrl().trim() },
                "公众号桥接地址",
              )
            }
          />
        </View>

        <View class="flex-row flex-wrap items-center gap-1.5">
          <Each of={BRIDGE_PRESETS} key={(p) => p.label}>
            {(p) => (
              <SipButton
                size="xs"
                variant="secondary"
                label={p().label}
                onPress={() => {
                  touched.set(true);
                  bridgeUrl.set(p().url);
                  void props.onSavePatch(
                    { wechatBridgeBaseUrl: p().url },
                    `公众号桥接（${p().label}）`,
                  );
                }}
              />
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
