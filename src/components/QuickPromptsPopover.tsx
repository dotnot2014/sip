/**
 * [INPUT]: Popup/popupAnchor for root-level popover, quickPrompts utils (readQuickPrompts, listQuickPromptCategories, filterQuickPrompts, upsertQuickPrompt), SipTooltip, SIP_ACCENT, nsh primitives, Input from "nsh/base", appStore (escapeDismissTick, notify, openSettingsPage, settingsSubTab), Icons
 * [OUTPUT]: exports QuickPromptsPopover — airy lightning-bolt trigger button & upward popover with user-defined categories only, optically centered tabs, live search, click-to-send / fill-to-input, inline quick-create, and link to Settings › Quick Prompts CRUD
 * [POS]: Mounted inside AiChatComposer (AiChatPrimitives) next to the `+` button so Article, Media, and Book AI Q&A share one unified Quick Prompts launcher
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  escapeDismissTick,
  notify,
  openSettingsPage,
  settingsSubTab,
} from "../store/appStore";
import {
  filterQuickPrompts,
  listQuickPromptCategories,
  readQuickPrompts,
  refreshQuickPromptsFromBackend,
  upsertQuickPrompt,
  type QuickPromptItem,
  type QuickPromptScope,
} from "../utils/quickPrompts";
import { SIP_ACCENT } from "../utils/tokens";
import {
  Ico,
  PenLine,
  Plus,
  Search,
  Settings,
  X,
  Zap,
} from "./Icons";
import { Popup, popupAnchor } from "./Popup";
import { SipButton } from "./SipButton";
import { SipTooltip } from "./SipTooltip";

export function QuickPromptsPopover(props: {
  scope?: QuickPromptScope;
  disabled?: () => boolean;
  onRunPrompt: (promptBody: string) => void;
  onFillPrompt?: (promptBody: string) => void;
}) {
  const anchor = popupAnchor();
  const open = signal(false);
  const query = signal("");
  const activeCat = signal<string>("all");

  // Inline quick-create form
  const creating = signal(false);
  const newTitle = signal("");
  const newSlash = signal("");
  const newCategory = signal("");
  const newBody = signal("");
  const savingNew = signal(false);

  let lastEsc = escapeDismissTick();
  effect(() => {
    const t = escapeDismissTick();
    if (t !== lastEsc) {
      lastEsc = t;
      close();
    }
  });

  function close() {
    open.set(false);
    creating.set(false);
    query.set("");
  }

  const allPrompts = computed(() => readQuickPrompts());
  const userCategories = computed(() => listQuickPromptCategories(allPrompts()));
  const visiblePrompts = computed(() =>
    filterQuickPrompts(allPrompts(), {
      scope: props.scope ?? "all",
      category: activeCat(),
      query: query(),
    })
  );

  function runItem(item: QuickPromptItem) {
    close();
    props.onRunPrompt(item.body);
  }

  function fillItem(item: QuickPromptItem) {
    close();
    if (props.onFillPrompt) {
      props.onFillPrompt(item.body);
    } else {
      props.onRunPrompt(item.body);
    }
  }

  async function handleQuickCreate() {
    const title = newTitle().trim();
    const body = newBody().trim();
    if (!title || !body || savingNew()) {
      notify("请填写快捷指令名称和提示词内容", "error");
      return;
    }
    savingNew.set(true);
    try {
      await upsertQuickPrompt({
        title,
        slash: newSlash().trim() || undefined,
        category: newCategory().trim() || undefined,
        scope: props.scope ?? "all",
        body,
      });
      newTitle.set("");
      newSlash.set("");
      newCategory.set("");
      newBody.set("");
      creating.set(false);
      notify(`已新增快捷指令「${title}」`);
    } catch (e) {
      notify(`保存快捷指令失败：${String(e)}`, "error");
    } finally {
      savingNew.set(false);
    }
  }

  return (
    <View class="relative" style={{ flexShrink: 0 }}>
      <View
        ref={anchor.ref}
        testID="chat-quick-prompts-btn"
        role="button"
        tooltip={<SipTooltip label="快捷指令" placement="top" />}
        style={{ cursor: props.disabled?.() ? "not-allowed" : "pointer", width: 26, height: 26 }}
        onPress={() => {
          if (props.disabled?.()) return;
          const willOpen = !open();
          open.set(willOpen);
          if (willOpen) void refreshQuickPromptsFromBackend();
        }}
        class={
          open()
            ? "items-center justify-center rounded-lg bg-amber-500/15"
            : "items-center justify-center rounded-lg hover:bg-accent active:opacity-75"
        }
      >
        <Ico
          icon={Zap}
          size={14}
          class={open() ? SIP_ACCENT.icon : "text-muted-foreground"}
        />
      </View>

      <If when={open()}>
        <Popup anchor={anchor} close={close} above>
          <View
            class="rounded-2xl border border-border bg-card overflow-hidden flex-col"
            style={{ width: 376, maxHeight: 440 }}
          >
            {/* Clean Airy Header */}
            <View class="px-3.5 py-2.5 border-b border-border bg-sidebar/60 flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-1.5">
                <Ico icon={Zap} size={13} class={SIP_ACCENT.icon} />
                <Text class="text-[12.5px] font-semibold text-foreground">快捷指令</Text>
              </View>
              <View
                testID="chat-quick-prompts-add-toggle"
                onPress={() => creating.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer", height: 24 }}
                class="flex-row items-center justify-center gap-1 rounded-lg border border-border bg-card hover:bg-accent px-2.5 active:opacity-75"
              >
                <Ico icon={creating() ? X : Plus} size={11} class="text-foreground" />
                <Text class="text-[11px] leading-[14px] font-medium text-foreground">
                  {creating() ? "返回" : "新建"}
                </Text>
              </View>
            </View>

            <If
              when={!creating()}
              else={
                <View class="p-3.5 gap-3">
                  <View class="flex-row gap-2">
                    <View class="flex-1 gap-1">
                      <Text class="text-[11px] font-medium text-muted-foreground">指令名称</Text>
                      <View class="rounded-lg border border-border bg-sidebar px-2.5 py-1.5">
                        <Input
                          value={newTitle()}
                          placeholder="如：提炼商业模式"
                          onChange={(e) => newTitle.set(e.value)}
                          class="text-[12px] text-foreground"
                        />
                      </View>
                    </View>
                    <View style={{ width: 118 }} class="gap-1">
                      <Text class="text-[11px] font-medium text-muted-foreground">
                        分类（可选）
                      </Text>
                      <View class="rounded-lg border border-border bg-sidebar px-2.5 py-1.5">
                        <Input
                          value={newCategory()}
                          placeholder="自定义分类"
                          onChange={(e) => newCategory.set(e.value)}
                          class="text-[12px] text-foreground"
                        />
                      </View>
                    </View>
                  </View>

                  <View class="gap-1">
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      斜杠短词（可选，如 /biz）
                    </Text>
                    <View class="rounded-lg border border-border bg-sidebar px-2.5 py-1.5">
                      <Input
                        value={newSlash()}
                        placeholder="留空则不设短词"
                        onChange={(e) => newSlash.set(e.value)}
                        class="text-[12px] font-mono text-foreground"
                      />
                    </View>
                  </View>

                  <View class="gap-1">
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      完整提示词（以 /画图 开头可直出生图）
                    </Text>
                    <View class="rounded-lg border border-border bg-sidebar px-2.5 py-2">
                      <Input
                        value={newBody()}
                        placeholder="写下发给 AI 的完整指令…"
                        onChange={(e) => newBody.set(e.value)}
                        multiline
                        class="min-h-[68px] text-[12px] text-foreground"
                      />
                    </View>
                  </View>

                  <View class="flex-row items-center justify-end gap-2 pt-0.5">
                    <SipButton
                      label="取消"
                      size="xs"
                      variant="secondary"
                      onPress={() => creating.set(false)}
                    />
                    <SipButton
                      label="保存指令"
                      loadingLabel="保存中…"
                      loading={savingNew}
                      size="xs"
                      variant="primary"
                      onPress={() => void handleQuickCreate()}
                    />
                  </View>
                </View>
              }
            >
              {/* Borderless Integrated Search Row (shown when > 6 prompts) */}
              <If when={allPrompts().length > 6}>
                <View class="flex-row items-center gap-2 px-3.5 py-2 border-b border-border/80 bg-card">
                  <Ico icon={Search} size={13} class="text-muted-foreground" />
                  <View class="flex-1 min-w-0">
                    <Input
                      value={query()}
                      placeholder="搜索快捷指令…"
                      onChange={(e) => query.set(e.value)}
                      class="text-[12px] text-foreground"
                    />
                  </View>
                  <If when={query().length > 0}>
                    <View
                      onPress={() => query.set("")}
                      role="button"
                      style={{ cursor: "pointer" }}
                      class="rounded p-0.5 hover:bg-muted"
                    >
                      <Ico icon={X} size={11} class="text-muted-foreground" />
                    </View>
                  </If>
                </View>
              </If>

              {/* Dynamic User-Defined Category Tabs (only shown when user has created categories) */}
              <If when={userCategories().length > 0}>
                <View class="px-3.5 py-2 border-b border-border/80 flex-row flex-wrap items-center gap-1.5">
                  <View
                    onPress={() => activeCat.set("all")}
                    role="button"
                    style={{ cursor: "pointer", height: 24 }}
                    class={
                      activeCat() === "all"
                        ? "flex-row items-center justify-center rounded-md bg-primary px-2.5 active:opacity-75"
                        : "flex-row items-center justify-center rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 active:opacity-75"
                    }
                  >
                    <Text
                      class={
                        activeCat() === "all"
                          ? "text-[11px] leading-[14px] font-medium text-primary-foreground"
                          : "text-[11px] leading-[14px] text-muted-foreground"
                      }
                    >
                      全部 ({allPrompts().length})
                    </Text>
                  </View>
                  <Each of={userCategories()}>
                    {(cat) => {
                      const active = () => activeCat() === cat();
                      return (
                        <View
                          onPress={() => activeCat.set(cat())}
                          role="button"
                          style={{ cursor: "pointer", height: 24 }}
                          class={
                            active()
                              ? "flex-row items-center justify-center rounded-md bg-primary px-2.5 active:opacity-75"
                              : "flex-row items-center justify-center rounded-md border border-border bg-sidebar hover:bg-accent px-2.5 active:opacity-75"
                          }
                        >
                          <Text
                            class={
                              active()
                                ? "text-[11px] leading-[14px] font-medium text-primary-foreground"
                                : "text-[11px] leading-[14px] text-muted-foreground"
                            }
                          >
                            {cat()}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>

              {/* Airy Prompt List */}
              <Scroll style={{ maxHeight: 280 }} contentClass="p-2 gap-1">
                <If
                  when={visiblePrompts().length > 0}
                  else={
                    <View class="py-8 px-4 items-center gap-1.5">
                      <Text class="text-[12px] text-muted-foreground">没有匹配的快捷指令</Text>
                      <Text class="text-[11px] text-muted-foreground/80">
                        可点击右上角「新建」添加你的专属指令
                      </Text>
                    </View>
                  }
                >
                  <Each of={visiblePrompts()}>
                    {(item) => (
                      <View class="flex-row items-center justify-between gap-2 rounded-xl hover:bg-accent px-3 py-2.5">
                        <View
                          onPress={() => runItem(item())}
                          role="button"
                          style={{ cursor: "pointer" }}
                          class="flex-1 min-w-0 gap-1 active:opacity-75"
                        >
                          <View class="flex-row items-center gap-1.5">
                            <Text class="line-clamp-1 text-[12.5px] font-medium text-foreground">
                              {item().title}
                            </Text>
                            <If when={Boolean(item().slash)}>
                              <View
                                class="flex-row items-center justify-center rounded bg-muted px-1.5"
                                style={{ height: 17, flexShrink: 0 }}
                              >
                                <Text class="text-[10px] leading-[12px] font-mono text-muted-foreground">
                                  /{item().slash}
                                </Text>
                              </View>
                            </If>
                          </View>
                          <Text class="line-clamp-1 text-[11px] text-muted-foreground/85">
                            {item().body}
                          </Text>
                        </View>

                        <If when={Boolean(props.onFillPrompt)}>
                          <View
                            onPress={() => fillItem(item())}
                            role="button"
                            tooltip={<SipTooltip label="填入输入框后再编辑" placement="top" />}
                            style={{ cursor: "pointer", width: 24, height: 24, flexShrink: 0 }}
                            class="items-center justify-center rounded-lg hover:bg-black/[0.06] dark:hover:bg-white/[0.08] active:opacity-75"
                          >
                            <Ico icon={PenLine} size={12} class="text-muted-foreground" />
                          </View>
                        </If>
                      </View>
                    )}
                  </Each>
                </If>
              </Scroll>

              {/* Footer: Jump to Settings › Quick Prompts CRUD */}
              <View class="px-3.5 py-2.5 border-t border-border bg-sidebar/60 flex-row items-center justify-between">
                <View
                  testID="chat-quick-prompts-manage"
                  onPress={() => {
                    close();
                    settingsSubTab.set("prompts");
                    openSettingsPage("ai");
                  }}
                  role="button"
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center gap-1.5 rounded-md px-1 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Ico icon={Settings} size={12} class="text-muted-foreground" />
                  <Text class="text-[11.5px] font-medium text-muted-foreground">
                    管理与编辑全部快捷指令…
                  </Text>
                </View>
              </View>
            </If>
          </View>
        </Popup>
      </If>
    </View>
  );
}
