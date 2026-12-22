/**
 * [INPUT]: i18n 按当前语言提供标题、按钮与版本标记。依赖 nsh primitives (Each, If, openUrl, ScrollView, Text, View), createMotion from "nsh/animation", postUpdateNotice/dismissPostUpdateNotice/toastMessage from ../store/appStore, Icons (CheckCircle2, ExternalLink, Ico, X), SipButton, and SipTooltip
 * [OUTPUT]: UpdateWhatsNewCard 显示本版说明和本地化操作。
 * [POS]: Mounted in SipShell above the main workspace; surfaces concise post-update highlights strictly once per version/build without interrupting reading
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { t } from "../utils/i18n";
import { createMotion, openUrl, Scroll, Text, View } from "nsh";
import {
  dismissPostUpdateNotice,
  postUpdateNotice,
  toastMessage,
} from "../store/appStore";
import { CheckCircle2, ExternalLink, Ico, X } from "./Icons";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function UpdateWhatsNewCard(props: { walking: () => boolean }) {
  return (
    <If when={postUpdateNotice()}>
      {(notice) => {
        const motion = createMotion({ enter: "fadeInUp", duration: 220 });
        const bottomOffset = () => {
          const base = props.walking() ? 98 : 20;
          return toastMessage() ? base + 54 : base;
        };
        const versionBadge = () => {
          const n = notice();
          if (n.kind === "pkg" && n.build) {
            return `v${n.version} · ${t("whatsNew.patch")} #${n.build}`;
          }
          return `v${n.version}`;
        };

        return (
          <View
            testID="sip-whats-new-card"
            class="absolute right-5 w-[364px] rounded-2xl border border-border bg-popover shadow-2xl overflow-hidden"
            style={[
              motion.style,
              {
                bottom: bottomOffset(),
                maxWidth: "42%",
              },
            ]}
          >
            {/* Header */}
            <View class="flex-row items-center justify-between gap-2.5 px-4 pt-3.5 pb-2.5 border-b border-border/60">
              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                <View class="w-6 h-6 rounded-lg bg-emerald-500/12 items-center justify-center shrink-0">
                  <Ico
                    icon={CheckCircle2}
                    size={14}
                    class="text-emerald-600 dark:text-emerald-400"
                  />
                </View>
                <View class="flex-row items-center gap-2 flex-1 min-w-0">
                  <Text class="text-[13px] font-semibold text-foreground shrink-0">
                    {t("whatsNew.heading")}
                  </Text>
                  <View class="rounded-full bg-muted px-2 py-0.5 shrink-0">
                    <Text class="text-[10.5px] font-mono text-sip-accent">
                      {versionBadge()}
                    </Text>
                  </View>
                </View>
              </View>
              <View
                testID="sip-whats-new-close"
                role="button"
                accessibilityLabel={t("whatsNew.dismiss")}
                tooltip={<SipTooltip label={() => t("whatsNew.escape")} placement="top" />}
                onPress={() => dismissPostUpdateNotice()}
                style={{ cursor: "pointer", flexShrink: 0 }}
                class="w-6 h-6 rounded-md items-center justify-center hover:bg-accent active:opacity-75"
              >
                <Ico icon={X} size={13} class="text-muted-foreground" />
              </View>
            </View>

            {/* Highlights List */}
            <Scroll
              class="px-4 py-3"
              style={{ maxHeight: 240 }}
            >
              <View class="gap-2.5">
                <Each of={notice().notes}>
                  {(line) => (
                    <View class="flex-row items-start gap-2.5">
                      <View
                        class="w-1.5 h-1.5 rounded-full bg-sip-dot shrink-0"
                        style={{ marginTop: 6.5 }}
                      />
                      <Text class="text-[12px] leading-[18.5px] text-foreground/90 flex-1">
                        {line}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>

            {/* Footer Actions */}
            <View class="flex-row items-center justify-between gap-2 px-4 py-2.5 border-t border-border/60 bg-muted/35">
              <View
                testID="sip-whats-new-release-link"
                role="button"
                style={{ cursor: "pointer" }}
                onPress={() => {
                  const url = notice().releaseUrl;
                  dismissPostUpdateNotice();
                  void openUrl(url);
                }}
                class="flex-row items-center gap-1 rounded-md px-2 py-1 hover:bg-accent active:opacity-75"
              >
                <Text class="text-[11.5px] font-medium text-muted-foreground">
                  {t("whatsNew.open")}
                </Text>
                <Ico icon={ExternalLink} size={11} class="text-muted-foreground" />
              </View>
              <SipButton
                testID="sip-whats-new-confirm"
                label={() => t("whatsNew.confirm")}
                size="sm"
                variant="primary"
                onPress={() => dismissPostUpdateNotice()}
              />
            </View>
          </View>
        );
      }}
    </If>
  );
}
