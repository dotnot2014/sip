/**
 * [INPUT]: sipApi, bookStore (bookPlugins, opdsCatalogs, openBookReader, openPluginManager, reloadBooks), notify, ExternalBookCandidate, SipButton, SipSpinner, Icons
 * [OUTPUT]: exports ExternalBookResultsSection — unified search results renderer for enabled external book plugins (sip-book-plugin/v1) and OPDS 1.2 catalogs with auth-required login prompts and one-click download & import
 * [POS]: Consumed by DiscoverBooksPanel during unified/scoped book search
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Image, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  bookPlugins,
  openBookReader,
  openPluginManager,
  opdsCatalogs,
  reloadBooks,
} from "../store/bookStore";
import type { ExternalBookCandidate } from "../types";
import { BookOpen, Download, Ico, Terminal } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";

export interface ExternalSearchBucket {
  key: string; // "plugin:<id>" | "opds:<id>"
  id: string;
  kind: "plugin" | "opds";
  name: string;
  phase: "idle" | "pending" | "done" | "failed";
  results: ExternalBookCandidate[];
  authRequired?: boolean;
  error?: string;
}

export function ExternalBookResultsSection(props: {
  buckets: () => ExternalSearchBucket[];
  onRetryBucket: (bucket: ExternalSearchBucket) => void;
}) {
  const downloadingKey = signal<string | null>(null);
  const importedMap = signal<Record<string, string>>({});

  async function downloadItem(bucket: ExternalSearchBucket, item: ExternalBookCandidate) {
    const key = `${bucket.key}:${item.id}`;
    if (downloadingKey()) return;
    downloadingKey.set(key);
    try {
      const res =
        bucket.kind === "plugin"
          ? await sipApi.downloadBookPlugin(bucket.id, item.id)
          : await sipApi.downloadOpdsBook({
              id: bucket.id,
              downloadUrl: item.downloadUrl,
              title: item.title,
              format: item.format,
            });
      importedMap.update((m) => ({ ...m, [key]: res.book.id }));
      await reloadBooks();
      notify(`✓ 已下载并加入书架：《${res.book.title}》`);
    } catch (e) {
      notify(`下载失败：${String(e)}`, "error");
    } finally {
      downloadingKey.set(null);
    }
  }

  return (
    <View class="gap-4">
      <Each of={props.buckets()}>
        {(bucket) => (
          <View class="gap-2.5">
            <View class="flex-row items-center justify-between gap-2">
              <Text class="text-[13px] font-semibold text-foreground">
                {bucket().name} · {bucket().kind === "plugin" ? "外部插件" : "OPDS"}
              </Text>
              <If when={bucket().phase === "done" && bucket().results.length > 0}>
                <Text class="text-[11.5px] text-muted-foreground">
                  {bucket().results.length} 条结果
                </Text>
              </If>
            </View>

            <If when={bucket().phase === "pending"}>
              <View class="rounded-2xl border border-border bg-card py-7 flex-row items-center justify-center gap-2">
                <SipSpinner size={15} />
                <Text class="text-[12.5px] text-muted-foreground">
                  正在检索「{bucket().name}」…
                </Text>
              </View>
            </If>

            <If when={bucket().phase !== "pending" && Boolean(bucket().authRequired)}>
              <View class="rounded-2xl border border-border bg-muted p-4 flex-row items-center justify-between gap-3 flex-wrap">
                <View class="flex-1 min-w-[200px] gap-0.5">
                  <Text class="text-[12.5px] font-medium text-foreground">
                    「{bucket().name}」需要登录后才能检索
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground">
                    {bucket().error || "请先在系统终端完成账号认证，再重新搜索。"}
                  </Text>
                </View>
                <View class="flex-row items-center gap-2">
                  <SipButton
                    label="终端登录"
                    icon={Terminal}
                    size="xs"
                    variant="primary"
                    onPress={async () => {
                      try {
                        await sipApi.openBookPluginLoginTerminal(bucket().id);
                        notify("已打开终端，请按提示完成登录");
                      } catch (e) {
                        notify(String(e), "error");
                      }
                    }}
                  />
                  <SipButton
                    label="管理插件"
                    size="xs"
                    variant="secondary"
                    onPress={() => openPluginManager()}
                  />
                </View>
              </View>
            </If>

            <If
              when={
                bucket().phase === "failed" && !bucket().authRequired
              }
            >
              <View class="rounded-2xl border border-border bg-card p-4 flex-row items-center justify-between gap-3">
                <Text class="text-[12px] text-[#B91C1C] dark:text-[#F87171] flex-1">
                  {bucket().error || "检索失败，请检查插件或网络状态"}
                </Text>
                <SipButton
                  label="重试"
                  size="xs"
                  variant="secondary"
                  onPress={() => props.onRetryBucket(bucket())}
                />
              </View>
            </If>

            <If
              when={
                bucket().phase === "done" &&
                !bucket().authRequired &&
                bucket().results.length === 0
              }
            >
              <View class="rounded-2xl border border-border bg-card py-6 px-4 items-center">
                <Text class="text-[12.5px] text-muted-foreground">
                  在「{bucket().name}」中未找到匹配书目
                </Text>
              </View>
            </If>

            <If when={bucket().results.length > 0}>
              <View class="rounded-2xl border border-border overflow-hidden bg-card">
                <Each of={bucket().results}>
                  {(item) => {
                    const key = () => `${bucket().key}:${item().id}`;
                    const importedId = () => importedMap()[key()];
                    const busy = () => downloadingKey() === key();
                    return (
                      <View class="flex-row items-center gap-3.5 px-4 py-3 border-b border-border hover:bg-accent">
                        <View
                          class="rounded overflow-hidden bg-muted items-center justify-center"
                          style={{ width: 42, height: 60, flexShrink: 0 }}
                        >
                          <If
                            when={Boolean(item().coverUrl)}
                            else={<Ico icon={BookOpen} size={16} class="text-muted-foreground" />}
                          >
                            <Image src={item().coverUrl} style={{ width: 42, height: 60 }} class="object-cover" />
                          </If>
                        </View>
                        <View class="flex-1 min-w-0 gap-0.5">
                          <Text class="line-clamp-1 text-[13.5px] font-semibold text-foreground">
                            {item().title}
                          </Text>
                          <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                            {[
                              item().authors.join(", "),
                              item().year,
                              item().format ? item().format.toUpperCase() : "",
                              item().size,
                              item().publisher,
                            ]
                              .filter(Boolean)
                              .join(" · ") || bucket().name}
                          </Text>
                        </View>
                        <View style={{ flexShrink: 0 }}>
                          <If
                            when={Boolean(importedId())}
                            else={
                              <SipButton
                                label="下载并阅读"
                                loadingLabel="下载入架中…"
                                loading={busy}
                                disabled={() => Boolean(downloadingKey()) && !busy()}
                                icon={Download}
                                size="sm"
                                variant="primary"
                                onPress={() => void downloadItem(bucket(), item())}
                              />
                            }
                          >
                            <SipButton
                              label="打开阅读"
                              icon={BookOpen}
                              size="sm"
                              variant="secondary"
                              onPress={() => void openBookReader(importedId()!)}
                            />
                          </If>
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        )}
      </Each>
    </View>
  );
}

export function enabledExternalSourcesCount(): number {
  return (
    bookPlugins().filter((p) => p.enabled).length +
    opdsCatalogs().filter((c) => c.enabled).length
  );
}
