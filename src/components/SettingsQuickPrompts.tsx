/**
 * [INPUT]: quickPrompts utils (readQuickPrompts, listQuickPromptCategories, filterQuickPrompts, upsertQuickPrompt, deleteQuickPrompt, moveQuickPrompt, resetQuickPrompts, QUICK_PROMPT_SCOPES), nsh primitives, Input from "nsh/base", appStore.notify, SIP_ACCENT, Icons, SipButton
 * [OUTPUT]: exports SettingsQuickPrompts — full CRUD management panel with user-defined freeform categories, optically centered tabs, search, create, edit, reorder, inline delete confirmation, and reset defaults
 * [POS]: Mounted as the "快捷指令" sub-tab inside SettingsAiPanel
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { notify } from "../store/appStore";
import {
  deleteQuickPrompt,
  filterQuickPrompts,
  listQuickPromptCategories,
  moveQuickPrompt,
  QUICK_PROMPT_SCOPES,
  readQuickPrompts,
  refreshQuickPromptsFromBackend,
  resetQuickPrompts,
  upsertQuickPrompt,
  type QuickPromptItem,
  type QuickPromptScope,
} from "../utils/quickPrompts";
import { SIP_ACCENT } from "../utils/tokens";
import {
  ChevronDown,
  ChevronUp,
  Ico,
  PenLine,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  X,
  Zap,
} from "./Icons";
import { SipButton } from "./SipButton";

const SCOPE_LABEL: Record<QuickPromptScope, string> = {
  all: "全场景",
  article: "仅文章",
  media: "仅音视频",
  book: "仅电子书",
};

export function SettingsQuickPrompts() {
  const query = signal("");
  const activeCat = signal<string>("all");

  // Create / Edit drawer state
  const editorOpen = signal(false);
  const editingId = signal<string | null>(null);
  const draftTitle = signal("");
  const draftSlash = signal("");
  const draftCategory = signal("");
  const draftScope = signal<QuickPromptScope>("all");
  const draftBody = signal("");
  const draftBuiltin = signal(false);
  const saving = signal(false);
  const resetting = signal(false);
  const confirmDeleteId = signal<string | null>(null);

  void refreshQuickPromptsFromBackend();

  const allItems = computed(() => readQuickPrompts());
  const userCategories = computed(() => listQuickPromptCategories(allItems()));
  const visibleItems = computed(() =>
    filterQuickPrompts(allItems(), {
      category: activeCat(),
      query: query(),
    })
  );

  function openCreate() {
    editingId.set(null);
    draftTitle.set("");
    draftSlash.set("");
    draftCategory.set("");
    draftScope.set("all");
    draftBody.set("");
    draftBuiltin.set(false);
    editorOpen.set(true);
  }

  function openEdit(item: QuickPromptItem) {
    editingId.set(item.id);
    draftTitle.set(item.title);
    draftSlash.set(item.slash ?? "");
    draftCategory.set(item.category ?? "");
    draftScope.set(item.scope);
    draftBody.set(item.body);
    draftBuiltin.set(Boolean(item.builtin));
    editorOpen.set(true);
  }

  function closeEditor() {
    editorOpen.set(false);
    editingId.set(null);
  }

  async function handleSave() {
    const title = draftTitle().trim();
    const body = draftBody().trim();
    if (!title || !body) {
      notify("请填写指令名称和完整提示词正文", "error");
      return;
    }
    if (saving()) return;
    saving.set(true);
    try {
      await upsertQuickPrompt({
        id: editingId() ?? undefined,
        title,
        slash: draftSlash().trim() || undefined,
        category: draftCategory().trim() || undefined,
        scope: draftScope(),
        body,
        builtin: draftBuiltin(),
      });
      notify(editingId() ? `已更新快捷指令「${title}」` : `已新增快捷指令「${title}」`);
      closeEditor();
    } catch (e) {
      notify(`保存失败：${String(e)}`, "error");
    } finally {
      saving.set(false);
    }
  }

  async function handleDelete(item: QuickPromptItem) {
    try {
      await deleteQuickPrompt(item.id);
      confirmDeleteId.set(null);
      if (editingId() === item.id) closeEditor();
      notify(`已删除快捷指令「${item.title}」`);
    } catch (e) {
      notify(`删除失败：${String(e)}`, "error");
    }
  }

  async function handleMove(id: string, delta: -1 | 1) {
    try {
      await moveQuickPrompt(id, delta);
    } catch (e) {
      notify(`调整顺序失败：${String(e)}`, "error");
    }
  }

  async function handleReset() {
    if (resetting()) return;
    resetting.set(true);
    try {
      await resetQuickPrompts();
      confirmDeleteId.set(null);
      activeCat.set("all");
      closeEditor();
      notify("已恢复精选默认快捷指令");
    } catch (e) {
      notify(`恢复默认失败：${String(e)}`, "error");
    } finally {
      resetting.set(false);
    }
  }

  return (
    <View class="gap-4">
      <View class="rounded-2xl border border-border bg-card p-5 gap-4">
        {/* Header */}
        <View class="flex-row flex-wrap items-center justify-between gap-3">
          <View class="flex-1 min-w-0 gap-0.5">
            <View class="flex-row items-center gap-2">
              <Ico icon={Zap} size={14} class={SIP_ACCENT.icon} />
              <Text class="text-[14px] font-semibold text-foreground">
                对话快捷指令（{allItems().length}）
              </Text>
            </View>
            <Text class="text-[11.5px] text-muted-foreground">
              点输入框 ⚡ 闪电图标或输入 /短词 一键调用；分类完全由你自定义，不填即不分组
            </Text>
          </View>
          <View class="flex-row items-center gap-2" style={{ flexShrink: 0 }}>
            <SipButton
              label="恢复默认"
              loadingLabel="恢复中…"
              loading={resetting}
              icon={RotateCcw}
              size="xs"
              variant="secondary"
              onPress={() => void handleReset()}
            />
            <SipButton
              testID="settings-quick-prompts-add"
              label="新增指令"
              icon={Plus}
              size="xs"
              variant="primary"
              onPress={openCreate}
            />
          </View>
        </View>

        {/* Create / Edit Form Card */}
        <If when={editorOpen()}>
          <View class="rounded-xl border border-border bg-sidebar p-4 gap-3">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12.5px] font-semibold text-foreground">
                {editingId() ? "编辑快捷指令" : "新建快捷指令"}
              </Text>
              <View
                onPress={closeEditor}
                role="button"
                style={{ cursor: "pointer" }}
                class="rounded p-1 hover:bg-muted active:opacity-75"
              >
                <Ico icon={X} size={13} class="text-muted-foreground" />
              </View>
            </View>

            <View class="flex-row gap-3">
              <View class="flex-1 gap-1">
                <Text class="text-[11px] font-medium text-muted-foreground">指令名称</Text>
                <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                  <Input
                    testID="quick-prompt-title-input"
                    value={draftTitle()}
                    placeholder="如：费曼大白话讲透"
                    onChange={(e) => draftTitle.set(e.value)}
                    class="text-[12px] text-foreground"
                  />
                </View>
              </View>
              <View style={{ width: 150 }} class="gap-1">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  自定义分类（可选）
                </Text>
                <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                  <Input
                    testID="quick-prompt-category-input"
                    value={draftCategory()}
                    placeholder="如：播客 / 写作"
                    onChange={(e) => draftCategory.set(e.value)}
                    class="text-[12px] text-foreground"
                  />
                </View>
              </View>
              <View style={{ width: 140 }} class="gap-1">
                <Text class="text-[11px] font-medium text-muted-foreground">
                  斜杠短词（可选）
                </Text>
                <View class="rounded-lg border border-border bg-card px-3 py-1.5">
                  <Input
                    testID="quick-prompt-slash-input"
                    value={draftSlash()}
                    placeholder="如 feynman"
                    onChange={(e) => draftSlash.set(e.value)}
                    class="text-[12px] font-mono text-foreground"
                  />
                </View>
              </View>
            </View>

            <If when={userCategories().length > 0}>
              <View class="flex-row flex-wrap items-center gap-1.5">
                <Text class="text-[11px] text-muted-foreground">已有分类：</Text>
                <Each of={userCategories()}>
                  {(c) => (
                    <View
                      onPress={() => draftCategory.set(c())}
                      role="button"
                      style={{ cursor: "pointer", height: 22 }}
                      class="flex-row items-center justify-center rounded-md border border-border bg-card hover:bg-accent px-2 active:opacity-75"
                    >
                      <Text class="text-[11px] leading-[14px] text-muted-foreground">{c()}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <View class="flex-row flex-wrap items-center gap-1.5">
              <Text class="text-[11px] font-medium text-muted-foreground">适用范围：</Text>
              <Each of={[...QUICK_PROMPT_SCOPES]}>
                {(sc) => {
                  const active = () => draftScope() === sc().id;
                  return (
                    <View
                      onPress={() => draftScope.set(sc().id)}
                      role="button"
                      style={{ cursor: "pointer", height: 24 }}
                      class={
                        active()
                          ? "flex-row items-center justify-center rounded-md bg-primary px-2.5 active:opacity-75"
                          : "flex-row items-center justify-center rounded-md border border-border bg-card hover:bg-accent px-2.5 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11px] leading-[14px] font-medium text-primary-foreground"
                            : "text-[11px] leading-[14px] text-muted-foreground"
                        }
                      >
                        {sc().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>

            <View class="gap-1">
              <Text class="text-[11px] font-medium text-muted-foreground">
                完整提示词（以 /画图 开头将直接触发默认生图引擎）
              </Text>
              <View class="rounded-lg border border-border bg-card px-3 py-2">
                <Input
                  testID="quick-prompt-body-input"
                  value={draftBody()}
                  placeholder="请输入完整、高质量的提示词指令…"
                  onChange={(e) => draftBody.set(e.value)}
                  multiline
                  class="min-h-[84px] text-[12px] text-foreground"
                />
              </View>
            </View>

            <View class="flex-row items-center justify-end gap-2">
              <SipButton label="取消" size="sm" variant="secondary" onPress={closeEditor} />
              <SipButton
                testID="quick-prompt-save-btn"
                label="保存指令"
                loadingLabel="保存中…"
                loading={saving}
                size="sm"
                variant="primary"
                onPress={() => void handleSave()}
              />
            </View>
          </View>
        </If>

        {/* Search + Dynamic User Category Tabs */}
        <View class="flex-row flex-wrap items-center justify-between gap-2.5">
          <If when={userCategories().length > 0}>
            <View class="flex-row flex-wrap items-center gap-1.5">
              <View
                onPress={() => activeCat.set("all")}
                role="button"
                style={{ cursor: "pointer", height: 26 }}
                class={
                  activeCat() === "all"
                    ? "flex-row items-center justify-center rounded-lg bg-primary px-2.5 active:opacity-75"
                    : "flex-row items-center justify-center rounded-lg border border-border bg-sidebar hover:bg-accent px-2.5 active:opacity-75"
                }
              >
                <Text
                  class={
                    activeCat() === "all"
                      ? "text-[11.5px] leading-[14px] font-medium text-primary-foreground"
                      : "text-[11.5px] leading-[14px] text-muted-foreground"
                  }
                >
                  全部
                </Text>
              </View>
              <Each of={userCategories()}>
                {(cat) => {
                  const active = () => activeCat() === cat();
                  return (
                    <View
                      onPress={() => activeCat.set(cat())}
                      role="button"
                      style={{ cursor: "pointer", height: 26 }}
                      class={
                        active()
                          ? "flex-row items-center justify-center rounded-lg bg-primary px-2.5 active:opacity-75"
                          : "flex-row items-center justify-center rounded-lg border border-border bg-sidebar hover:bg-accent px-2.5 active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          active()
                            ? "text-[11.5px] leading-[14px] font-medium text-primary-foreground"
                            : "text-[11.5px] leading-[14px] text-muted-foreground"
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

          <View
            class="flex-row items-center gap-1.5 rounded-lg border border-border bg-sidebar px-2.5 py-1"
            style={{ width: 220 }}
          >
            <Ico icon={Search} size={12} class="text-muted-foreground" />
            <View class="flex-1 min-w-0">
              <Input
                value={query()}
                placeholder="搜索指令…"
                onChange={(e) => query.set(e.value)}
                class="text-[11.5px] text-foreground"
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
        </View>

        {/* Prompt Cards List */}
        <If
          when={visibleItems().length > 0}
          else={
            <View class="rounded-xl border border-dashed border-border bg-sidebar px-4 py-8 items-center gap-1.5">
              <Text class="text-[12.5px] font-medium text-foreground">
                暂无匹配的快捷指令
              </Text>
              <Text class="text-[11.5px] text-muted-foreground">
                点击右上角「新增指令」创建你的专属 Prompt，或点击「恢复默认」还原精选指令
              </Text>
            </View>
          }
        >
          <View class="rounded-xl border border-border bg-sidebar overflow-hidden">
            <Each of={visibleItems()}>
              {(item, idx) => {
                const isConfirming = () => confirmDeleteId() === item().id;
                return (
                  <View
                    class={
                      idx() > 0
                        ? "border-t border-border px-4 py-3.5 flex-row items-start justify-between gap-3"
                        : "px-4 py-3.5 flex-row items-start justify-between gap-3"
                    }
                  >
                    <View class="flex-1 min-w-0 gap-1.5">
                      <View class="flex-row flex-wrap items-center gap-1.5">
                        <Text class="text-[13px] font-semibold text-foreground">
                          {item().title}
                        </Text>
                        <If when={Boolean(item().slash)}>
                          <View
                            class="flex-row items-center justify-center rounded bg-card border border-border px-1.5"
                            style={{ height: 18 }}
                          >
                            <Text class="text-[10px] leading-[12px] font-mono text-muted-foreground">
                              /{item().slash}
                            </Text>
                          </View>
                        </If>
                        <If when={Boolean(item().category)}>
                          <View
                            class="flex-row items-center justify-center rounded-full bg-muted px-2"
                            style={{ height: 18 }}
                          >
                            <Text class="text-[10px] leading-[12px] text-muted-foreground">
                              {item().category}
                            </Text>
                          </View>
                        </If>
                        <If when={item().scope !== "all"}>
                          <View
                            class="flex-row items-center justify-center rounded-full bg-amber-500/12 px-2"
                            style={{ height: 18 }}
                          >
                            <Text class="text-[10px] leading-[12px] text-amber-700 dark:text-amber-300">
                              {SCOPE_LABEL[item().scope]}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <Text class="line-clamp-2 text-[11.5px] leading-[18px] text-muted-foreground">
                        {item().body}
                      </Text>
                    </View>

                    <View class="flex-row items-center gap-1" style={{ flexShrink: 0 }}>
                      <If when={!query().trim() && activeCat() === "all"}>
                        <View
                          onPress={() => void handleMove(item().id, -1)}
                          role="button"
                          style={{ cursor: "pointer", width: 24, height: 24 }}
                          class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={ChevronUp} size={12} class="text-muted-foreground" />
                        </View>
                        <View
                          onPress={() => void handleMove(item().id, 1)}
                          role="button"
                          style={{ cursor: "pointer", width: 24, height: 24 }}
                          class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                        >
                          <Ico icon={ChevronDown} size={12} class="text-muted-foreground" />
                        </View>
                      </If>

                      <View
                        onPress={() => openEdit(item())}
                        role="button"
                        style={{ cursor: "pointer", width: 24, height: 24 }}
                        class="items-center justify-center rounded-md hover:bg-accent active:opacity-75"
                      >
                        <Ico icon={PenLine} size={12} class="text-muted-foreground" />
                      </View>

                      <If
                        when={isConfirming()}
                        else={
                          <View
                            onPress={() => confirmDeleteId.set(item().id)}
                            role="button"
                            style={{ cursor: "pointer", width: 24, height: 24 }}
                            class="items-center justify-center rounded-md hover:bg-red-500/10 active:opacity-75"
                          >
                            <Ico icon={Trash2} size={12} class="text-muted-foreground" />
                          </View>
                        }
                      >
                        <View class="flex-row items-center gap-1">
                          <SipButton
                            label="确认删除"
                            size="xs"
                            variant="danger"
                            onPress={() => void handleDelete(item())}
                          />
                          <SipButton
                            label="取消"
                            size="xs"
                            variant="ghost"
                            onPress={() => confirmDeleteId.set(null)}
                          />
                        </View>
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}
