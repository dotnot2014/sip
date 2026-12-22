/**
 * [INPUT]: 界面语言、平台和两栏手动输入值。
 * [OUTPUT]: 提供浏览器入口、表单说明和本地格式校验。
 * [POS]: SocialLoginDialog 在保存前调用。此处不读网络、日志或存储。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { t } from "./i18n";

export type LoginPlatform = "x" | "weibo" | "jike" | "zhihu" | "xiaohongshu" | "wechat" | "reddit";

export const BROWSER_URL: Record<LoginPlatform, string> = {
  x: "https://x.com/i/flow/login",
  weibo: "https://weibo.com/",
  jike: "https://web.okjike.com",
  zhihu: "https://www.zhihu.com/signin",
  xiaohongshu: "https://www.xiaohongshu.com/explore",
  wechat: "https://mp.weixin.qq.com/",
  reddit: "https://www.reddit.com/login/",
};

interface ManualSpec {
  label: string;
  guide: string;
  placeholder: string;
  extraPlaceholder?: string;
  extraRequired?: boolean;
  successMsg: string;
}

export const MANUAL_SPEC: Record<LoginPlatform, ManualSpec> = {
  x: {
    label: "X",
    guide: "在浏览器登录 X（支持 Google / Apple 与浏览器代理），按 F12 → Application → Cookies → x.com 复制 auth_token（建议同时填入 ct0），或直接粘贴整段 Cookie。",
    placeholder: "auth_token 或完整 Cookie（含 auth_token=...）",
    extraPlaceholder: "ct0（可选）",
    successMsg: "已保存 X 登录凭证，实时时间线与书签已就绪",
  },
  weibo: {
    label: "微博",
    guide: "在浏览器登录 weibo.com 后，按 F12 → Network 任意请求的 Request Headers 复制完整 Cookie（需包含 SUB=...）。",
    placeholder: "粘贴微博 Cookie（含 SUB=...）",
    successMsg: "已保存微博登录凭证，实时直连已就绪",
  },
  jike: {
    label: "即刻",
    guide: "在浏览器登录 web.okjike.com 后，按 F12 → Application → Local Storage 复制 JK_ACCESS_TOKEN。",
    placeholder: "粘贴即刻 x-jike-access-token 或完整凭证",
    successMsg: "已保存即刻登录凭证，动态直连已就绪",
  },
  zhihu: {
    label: "知乎",
    guide: "在浏览器登录 zhihu.com 后，按 F12 → Application → Cookies 复制 z_c0 或整段 Cookie。",
    placeholder: "粘贴知乎 Cookie（含 z_c0=...）",
    successMsg: "已保存知乎登录凭证，答主与专栏直连已就绪",
  },
  xiaohongshu: {
    label: "小红书",
    guide: "在浏览器登录 xiaohongshu.com 后，按 F12 → Application → Cookies 复制包含 web_session=... 的完整 Cookie。",
    placeholder: "粘贴小红书 Cookie（含 web_session=...）",
    successMsg: "已保存小红书登录凭证，笔记直连已就绪",
  },
  wechat: {
    label: "微信公众平台",
    get guide() { return t("manualSignIn.guide"); },
    get placeholder() { return t("manualSignIn.placeholder"); },
    extraPlaceholder: "地址栏 token（必填）",
    extraRequired: true,
    successMsg: "已保存微信公众平台登录信息",
  },
  reddit: {
    label: "Reddit",
    guide: "在浏览器登录 reddit.com（支持 Google / Apple 与浏览器代理），按 F12 → Application → Cookies 复制包含 reddit_session 或 token_v2 的 Cookie。",
    placeholder: "粘贴 Reddit Cookie（含 reddit_session=...）",
    successMsg: "已保存 Reddit 登录凭证，社区与用户动态直连已就绪",
  },
};

// -- 隐私边界：只接受当前站点的单行输入，拒绝浏览器凭证导出文件。 --
function looksLikeExport(raw: string): boolean {
  const text = raw.trim();
  return text.startsWith("[") || text.startsWith("{")
    || /[\r\n\t]|^#(?:\s*(?:Netscape|HTTP Cookie)|HttpOnly_)/i.test(text)
    || /(?:^|\s)(?:TRUE|FALSE)\s+\S+\s+(?:TRUE|FALSE)\s+\d+\s+/i.test(text);
}

export function manualEntryError(platform: LoginPlatform, value: string, extra: string): string | null {
  if (looksLikeExport(value) || looksLikeExport(extra)) return t("manualSignIn.exportBlocked");
  if (platform !== "wechat") return null;
  const pairs = value.trim().replace(/;$/, "").split(";");
  if (pairs.some(pair => !/^[^\s;=:]+=/.test(pair.trim()))) return t("manualSignIn.invalidPairs");
  return /^\d+$/.test(extra.trim()) ? null : t("manualSignIn.numberRequired");
}
