/**
 * [INPUT]: depends on nsh primitives (Clipboard, cleanup, openUrl, signal, Text, View), sipApi.getMcpStatus, notify, t from ../utils/i18n, Icons, SipButton, and SIP_ACCENT
 * [OUTPUT]: exports QIAOMU_CLIPPER_STORE_URL and SettingsClipperCard presenting the Qiaomu Clipper Chrome extension recommendation with Chrome Web Store install and fallback pairing code copy
 * [POS]: Top card in Settings › 外部连接 enabling discovery, install, and pairing between Sip and Qiaomu Clipper; SettingsObsidianPanel reuses QIAOMU_CLIPPER_STORE_URL
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Clipboard, cleanup, openUrl, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { t } from "../utils/i18n";
import { SIP_ACCENT } from "../utils/tokens";
import { Bookmark, BookOpen, Check, Copy, ExternalLink, FileText, Highlighter, Ico } from "./Icons";
import { SipButton } from "./SipButton";

export const QIAOMU_CLIPPER_STORE_URL =
  "https://chromewebstore.google.com/detail/jniolfihillilkoajpnonlbkhfkiicoo";

const VALUE_ITEMS = [
  {
    icon: FileText,
    title: () => t("browserExtension.paywallTitle"),
    desc: () => t("browserExtension.paywallDesc"),
  },
  {
    icon: Highlighter,
    title: () => t("browserExtension.highlightTitle"),
    desc: () => t("browserExtension.highlightDesc"),
  },
  {
    icon: Bookmark,
    title: () => t("browserExtension.bookmarkTitle"),
    desc: () => t("browserExtension.bookmarkDesc"),
  },
] as const;

export function SettingsClipperCard() {
  const copying = signal(false);
  const copied = signal(false);
  let reset: ReturnType<typeof setTimeout> | undefined;
  cleanup(() => clearTimeout(reset));

  async function copyFallbackCode() {
    if (copying()) return;
    copying.set(true);
    try {
      const st = await sipApi.getMcpStatus();
      if (!st.running || !st.port || !st.token) {
        notify(t("browserExtension.unavailable"), "error");
        return;
      }
      const bridgeUrl = `http://127.0.0.1:${st.port}`;
      const code = `sip://connect?url=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(st.token)}`;
      await Clipboard.write({ text: code });
      copied.set(true);
      notify(t("browserExtension.copiedNotice"));
      clearTimeout(reset);
      reset = setTimeout(() => copied.set(false), 2200);
    } catch {
      notify(t("common.copyFailed"), "error");
    } finally {
      copying.set(false);
    }
  }

  return (
    <View
      testID="settings-clipper-card"
      class="rounded-2xl border border-border bg-card p-5 gap-4"
    >
      <View class="flex-row flex-wrap items-start justify-between gap-3">
        <View class="flex-1 min-w-[240px] gap-1">
          <View class="flex-row flex-wrap items-center gap-2">
            <Ico icon={BookOpen} size={15} class={SIP_ACCENT.icon} />
            <Text class="text-[15px] font-semibold text-foreground">
              {t("browserExtension.title")}
            </Text>
            <View class="rounded-full border border-border bg-sidebar px-2.5 py-0.5">
              <Text class="text-[11px] font-medium text-muted-foreground">
                {t("browserExtension.badge")}
              </Text>
            </View>
          </View>
          <Text class="text-[12.5px] leading-relaxed text-muted-foreground">
            {t("browserExtension.connect")}
          </Text>
        </View>
      </View>

      <View class="rounded-xl border border-border bg-sidebar p-3.5 gap-2.5">
        {VALUE_ITEMS.map((item) => (
          <View class="flex-row items-start gap-2.5">
            <View class="pt-0.5" style={{ flexShrink: 0 }}>
              <Ico icon={item.icon} size={13} class={SIP_ACCENT.icon} />
            </View>
            <View class="flex-1 min-w-0 gap-0.5">
              <Text class="text-[12.5px] font-medium text-foreground">{item.title()}</Text>
              <Text class="text-[11.5px] leading-relaxed text-muted-foreground">{item.desc()}</Text>
            </View>
          </View>
        ))}
      </View>

      <View class="flex-row flex-wrap items-center justify-between gap-3">
        <Text class="text-[11.5px] text-muted-foreground">
          {t("browserExtension.manual")}
        </Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton
            testID="clipper-card-copy-code"
            label={() => (copied() ? t("browserExtension.copied") : t("browserExtension.copy"))}
            loadingLabel={t("browserExtension.copying")}
            loading={copying}
            size="sm"
            variant={() => (copied() ? "success" : "secondary")}
            icon={copied() ? Check : Copy}
            onPress={() => void copyFallbackCode()}
          />
          <SipButton
            testID="clipper-open-store"
            label={() => t("browserExtension.store")}
            size="sm"
            variant="accent"
            icon={ExternalLink}
            onPress={() => void openUrl(QIAOMU_CLIPPER_STORE_URL)}
          />
        </View>
      </View>
    </View>
  );
}
