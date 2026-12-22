/**
 * [INPUT]: 真实社交登录弹窗与受控清理、打开、读取回执。
 * [OUTPUT]: 记录模拟请求顺序与会话编号。保存接口仅模拟失败。
 * [POS]: 隔离登录窗口与外部服务。测试不启动 WebView、不保存凭据。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, nativeComponent, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { SocialLoginDialog } from "../src/components/SocialLoginDialog";

type Platform = "reddit" | "x";
const platform = signal<Platform | null>(null);
const log = signal<string[]>([]);
const record = (line: string) => log.update(items => [...items, line]);
const pending = new Map<string, () => void>();

async function pause(action: string) {
  if (await Storage.getItem("hold." + action)) {
    await new Promise<void>(resolve => pending.set(action, resolve));
  }
}

sipApi.clearSocialWebview = async name => {
  record("清理 " + name);
  await pause("清理 " + name);
  return { ok: (await Storage.getItem("清理失败")) !== name, clearedCookies: 0 };
};
let next = 0;
sipApi.openNativeSocialLogin = async url => {
  const name = url.includes("reddit.com") ? "reddit" : "x";
  const id = ++next;
  record("打开 " + name + " " + id);
  await pause("打开 " + name);
  return { ok: true, nativeSession: id };
};
sipApi.closeNativeSocialLogin = async session => {
  record("关闭 " + session);
  return { ok: true };
};
sipApi.captureSocialCookie = async (name, _token, manual, session) => {
  if (manual) record("读取 " + name + " " + session);
  if (manual) await pause("读取 " + name);
  return {
    captured: Boolean(manual),
    config: { redditCookieConfigured: name === "reddit", xCookieConfigured: name === "x" } as
      Awaited<ReturnType<typeof sipApi.captureSocialCookie>>["config"],
  };
};
sipApi.saveSocialConfig = async () => {
  record("请求保存");
  throw new Error("synthetic-sensitive-detail");
};
const InputEvents = nativeComponent<{}, { select: { platform: Platform }; release: { name: string } }>(
  "sip.test.login-events", { props: [], events: ["select", "release"] },
);

mount(() => <Window id="main" title="登录生命周期测试" defaultSize={{ width: 960, height: 720 }}>
  <View class="flex-1 items-center justify-start gap-3">
    <InputEvents
      testID="login-events"
      style={{ width: 4, height: 4 }}
      onSelect={event => platform.set(event.platform)}
      onRelease={event => pending.get(event.name)?.()}
    />
    <Text>{log().join("|")}</Text>
    <SocialLoginDialog
      platform={platform}
      onClose={() => platform.set(null)}
      onSuccess={config => record(config.redditCookieConfigured ? "成功 reddit" : "成功 x")}
    />
  </View>
</Window>);
