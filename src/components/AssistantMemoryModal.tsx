/**
 * [INPUT]: 助理偏好、提醒配置、学习日志与本地 Markdown。复用阅读记忆分段和弹窗控件。
 * [OUTPUT]: 按来源打开对应页。保存时附记忆原文校验版本。单独设置过往学习记录的使用范围。保留本机输入框预测开关。提供兴趣录入、安静时段和提醒节奏。高级区域保留原 Markdown，保存时仅提交用户改动。
 * [POS]: 学习助理的偏好与提醒入口。隔离每次开启的草稿，保护迟到的数据和并行写入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  assistantConfig, assistantHeartbeatBusy, assistantMemoryFiles, assistantMemoryModalOpen, assistantMemoryTarget,
  assistantProfileRefreshing, loadAssistantMemoryFiles, refreshAssistantProfile,
  triggerAssistantHeartbeat, updateAssistantConfig, assistantPredictionsEnabled, saveAssistantPredictions,
} from "../store/assistant";
import type { AssistantMemoryFiles } from "../types";
import { parseMemoryToGuidedDraft } from "../utils/aiMemoryPrompt";
import { t } from "../utils/i18n";
import { AssistantMemoryEntries } from "./AssistantMemoryEntries";
import { SipButton } from "./SipButton";
import { SipDialog, SipDialogFooter } from "./SipDialog";
import { SipSwitch } from "./SipMotion";

const tabs = [
  ["memory", "assistantPreferences.tabMemory"], ["heartbeat", "assistantPreferences.tabReminders"],
  ["user", "assistantPreferences.tabProfile"], ["logs", "assistantPreferences.tabLogs"],
] as const;
type Tab = typeof tabs[number][0];
type Topic = "more" | "less";
type DocumentKey = "userProfileMarkdown" | "memoryMarkdown" | "heartbeatMarkdown";
type Setting = "quietHoursStart" | "quietHoursEnd" | "dailyProactiveCap";
const documentKeys: readonly DocumentKey[] = ["userProfileMarkdown", "memoryMarkdown", "heartbeatMarkdown"];
const numberFields = [
  ["quietHoursStart", "assistantPreferences.quietStart", "assistant-quiet-start", 0, 23],
  ["quietHoursEnd", "assistantPreferences.quietEnd", "assistant-quiet-end", 0, 23],
  ["dailyProactiveCap", "assistantPreferences.dailyCap", "assistant-daily-cap", 1, 6],
] as const;
const markdownClass = "w-full min-w-0 rounded-xl border border-border bg-background p-3 text-[12.5px] leading-[20px] text-foreground";
const fieldClass = "h-8 rounded-md border border-border bg-background px-2 text-[12px] text-foreground";
const titleClass = "text-[13px] font-medium text-foreground";
const detailClass = "text-[12px] leading-[18px] text-muted-foreground";
const profileMarker = "<!--SIP_DOSSIER_START-->";
const profileNotes = (text: string) => text.split(profileMarker)[0].trimEnd();

function preferenceNumber(text: string, min: number, max: number): number | undefined {
  const trimmed = text.trim();
  if (!/^\d{1,2}$/.test(trimmed)) return undefined;
  const value = Number(trimmed);
  return value >= min && value <= max ? value : undefined;
}

function addPreference(markdown: string, kind: Topic, topic: string): string {
  if (!topic) return markdown;
  const heading = kind === "more" ? "## 关注领域" : "## 不想看 / 降权方向";
  const nl = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.split(/\r?\n/);
  const bullet = `- ${topic}`;
  const row = lines.findIndex((line) => line.trim() === heading);
  if (row >= 0) {
    const end = lines.findIndex((line, idx) => idx > row && /^#{1,2}\s/.test(line));
    if (lines.slice(row + 1, end < 0 ? undefined : end).some((line) => line.trim() === bullet)) return markdown;
    lines.splice(row + 1, 0, bullet);
    return lines.join(nl);
  }
  const separator = !markdown ? "" : markdown.endsWith(nl) ? nl : `${nl}${nl}`;
  return `${markdown}${separator}${heading}${nl}${bullet}${nl}`;
}

export function AssistantMemoryModal() {
  const tab = signal<Tab>("memory");
  const advanced = signal<Tab | null>(null);
  const files = signal<AssistantMemoryFiles | null>(null);
  const topics = signal({ more: "", less: "" });
  const additions = signal<{ more: string[]; less: string[] }>({ more: [], less: [] });
  const drafts = signal<Partial<Record<DocumentKey, string>>>({});
  const numbers = signal<Partial<Record<Setting, string>>>({});
  const predictionDraft = signal<boolean | undefined>(undefined);
  const predictionOn = () => predictionDraft() ?? assistantPredictionsEnabled();
  const openedVersion = signal<string | undefined>(undefined);
  const crossDraft = signal<boolean | undefined>(undefined);
  const crossEnabled = () => historyEnabled() && (crossDraft() ?? assistantConfig().crossSessionEnabled ?? true);
  const historyDraft = signal<boolean | undefined>(undefined);
  const historyEnabled = () => historyDraft() ?? assistantConfig().learningHistoryEnabled ?? true;
  const enabledDraft = signal<boolean | undefined>(undefined);
  const saving = signal(false);
  const reading = signal(false);
  const invalid = signal(false);
  const conflict = signal(false);
  let session = 0;

  function openSession(when: number) {
    const target = assistantMemoryTarget();
    assistantMemoryTarget.set(null);
    openedVersion.set(target?.version);
    tab.set(target?.kind === "profile" ? "user" : target?.kind === "rules" ? "heartbeat" : "memory");
    crossDraft.set(undefined);
    advanced.set(target?.kind === "rules" ? "heartbeat" : null);
    files.set(null);
    topics.set({ more: "", less: "" });
    additions.set({ more: [], less: [] });
    drafts.set({});
    numbers.set({});
    historyDraft.set(undefined);
    enabledDraft.set(undefined);
    predictionDraft.set(undefined);
    invalid.set(false);
    conflict.set(false);
    void readFiles(when);
  }

  async function readFiles(when: number) {
    reading.set(true);
    const result = await loadAssistantMemoryFiles();
    if (when !== session || !assistantMemoryModalOpen()) return;
    reading.set(false);
    if (result) files.set(result);
  }

  effect(() => {
    if (!assistantMemoryModalOpen()) return;
    const when = ++session;
    void Promise.resolve().then(() => {
      if (when === session && assistantMemoryModalOpen()) openSession(when);
    });
    return () => { ++session; };
  });

  const heartbeatEnabled = () => enabledDraft() ?? assistantConfig().heartbeatEnabled;
  const number = (key: Setting) => numbers()[key] ?? String(assistantConfig()[key]);
  const doc = (key: DocumentKey) => drafts()[key] ?? files()?.[key] ?? "";
  const changeDoc = (key: DocumentKey, value: string) => drafts.update((old) => ({ ...old, [key]: value }));
  const cleanTopic = (value: string) => value.replace(/\s+/g, " ").trim();
  function mergedTopics(source: string, includePending = false) {
    for (const kind of ["more", "less"] as const) {
      for (const topic of additions()[kind]) source = addPreference(source, kind, topic);
      if (includePending) source = addPreference(source, kind, cleanTopic(topics()[kind]));
    }
    return source;
  }
  const topicList = () => parseMemoryToGuidedDraft(mergedTopics(doc("memoryMarkdown")));
  const notesDirty = () => profileNotes(doc("userProfileMarkdown")) !== profileNotes(files()?.userProfileMarkdown ?? "");

  function close() {
    if (!saving()) assistantMemoryModalOpen.set(false);
  }

  async function save() {
    if (saving()) return;
    const patch: Parameters<typeof updateAssistantConfig>[0] = {};
    if (crossDraft() !== undefined) patch.crossSessionEnabled = crossDraft();
    if (historyDraft() !== undefined) patch.learningHistoryEnabled = historyEnabled();
    if (enabledDraft() !== undefined) patch.heartbeatEnabled = heartbeatEnabled();
    for (const [key, , , min, max] of numberFields) {
      const text = numbers()[key];
      if (text === undefined) continue;
      const value = preferenceNumber(text, min, max);
      if (value === undefined) {
        tab.set("heartbeat");
        invalid.set(true);
        return;
      }
      patch[key] = value;
    }
    const base = files();
    const changed = documentKeys.filter((key) => {
      if (!base || drafts()[key] === undefined) return false;
      return key === "userProfileMarkdown" ? notesDirty() : drafts()[key] !== base[key];
    });
    const hasTopics = Boolean(additions().more.length || additions().less.length || cleanTopic(topics().more) || cleanTopic(topics().less));
    if (hasTopics && !base) {
      tab.set("memory");
      return;
    }
    const when = session;
    saving.set(true);
    conflict.set(false);
    try {
      if (changed.length > 0 || hasTopics) {
        const latest = await loadAssistantMemoryFiles();
        if (!latest || !base || when !== session) return;
        const check = (key: DocumentKey, text: string) => key === "userProfileMarkdown" ? profileNotes(text) : text;
        if (changed.some((key) => check(key, latest[key]) !== check(key, base[key]))) {
          conflict.set(true);
          return;
        }
        for (const key of changed) patch[key] = doc(key);
        if (hasTopics) patch.memoryMarkdown = mergedTopics(patch.memoryMarkdown ?? latest.memoryMarkdown, true);
        if (patch.memoryMarkdown !== undefined) patch.expectedMemoryMarkdown = latest.memoryMarkdown;
      }
      const ok = Object.keys(patch).length === 0 || await updateAssistantConfig(patch);
      if (!ok || when !== session) return;
      if (predictionDraft() !== undefined && !await saveAssistantPredictions(predictionOn())) return;
      if (when === session) assistantMemoryModalOpen.set(false);
    } finally {
      saving.set(false);
    }
  }

  async function refreshProfile(withAi: boolean) {
    const when = session;
    const profile = await refreshAssistantProfile(withAi);
    if (profile === null || when !== session || !assistantMemoryModalOpen()) return;
    files.update((old) => old && { ...old, userProfileMarkdown: profile });
    drafts.update((old) => ({ ...old, userProfileMarkdown: undefined }));
  }

  function editTopic(kind: Topic, value: string) {
    topics.update((previous) => ({ ...previous, [kind]: value }));
  }

  function commitTopic(kind: Topic) {
    if (!files() || saving()) return;
    const topic = cleanTopic(topics()[kind]);
    if (topic) additions.update((old) => ({ ...old, [kind]: [...old[kind], topic] }));
    editTopic(kind, "");
  }

  function editor(key: DocumentKey, id: string) {
    const value = () => key === "userProfileMarkdown" ? drafts()[key] ?? profileNotes(files()?.[key] ?? "")
      : key === "memoryMarkdown" ? mergedTopics(doc(key)) : doc(key);
    return <Input testID={id} multiline value={value()}
      readonly={saving() || assistantProfileRefreshing()}
      onChange={(e) => {
        if (key === "memoryMarkdown") additions.set({ more: [], less: [] });
        changeDoc(key, e.value);
      }} style={{ minHeight: 160 }} class={markdownClass} />;
  }

  function disclosure(id: Tab, key: DocumentKey, inputId: string, hint: string) {
    return <View class="gap-2 items-start w-full min-w-0 pt-2 border-t border-border">
      <SipButton testID={`assistant-advanced-${id}`} label={advanced() === id ? t("assistantPreferences.hideAdvanced") : t("assistantPreferences.showAdvanced")}
        size="sm" variant="ghost" onPress={() => advanced.set(advanced() === id ? null : id)} />
      <If when={advanced() === id && !!files()}>
        <Text class={detailClass}>{hint}</Text>
        {editor(key, inputId)}
      </If>
    </View>;
  }

  function topicField(kind: Topic) {
    const more = kind === "more";
    const label = () => more ? t("assistantPreferences.more") : t("assistantPreferences.less");
    const example = () => more ? t("assistantPreferences.moreExample") : t("assistantPreferences.lessExample");
    const current = () => (more ? topicList().topics : topicList().avoidTopics).slice(0, 4);
    return <View class="w-full min-w-0 gap-1.5">
      <Text class={titleClass}>{label()}</Text>
      <If when={current().length > 0}>
        <Text class={detailClass}>{t("assistantPreferences.recorded", { topics: current().join(" · ") })}</Text>
      </If>
      <View class="flex-row flex-wrap items-center gap-2 w-full min-w-0">
        <Input testID={`assistant-topic-${kind}`} class={`${fieldClass} flex-1 min-w-[140px]`}
          accessibilityLabel={label()} placeholder={t("assistantPreferences.example", { topic: example() })}
          value={topics()[kind]} readonly={!files() || saving()} maxLength={160}
          onChange={(e) => editTopic(kind, e.value)} onSubmit={() => commitTopic(kind)} />
        <SipButton testID={`assistant-topic-add-${kind}`} label={t("assistantPreferences.addTopic")} size="sm" variant="secondary"
          disabled={() => !files() || saving() || !cleanTopic(topics()[kind])} onPress={() => commitTopic(kind)} />
      </View>
    </View>;
  }

  return (
    <SipDialog open={() => assistantMemoryModalOpen()} onClose={close} closeDisabled={() => saving()}
      testID="assistant-preferences-dialog" title={() => t("assistantPreferences.title")} size="lg" height={580} maxHeight="92%" bodyClass="flex-1 min-h-0">
      <View class="px-4 pt-2 flex-row flex-wrap items-center gap-1 pb-2 border-b border-border">
        {tabs.map(([id, label]) => (
          <View testID={`assistant-mem-tab-${id}`} role="button" accessibilityState={{ selected: tab() === id }}
            onPress={() => tab.set(id)} style={{ cursor: "pointer" }}
            class={`rounded-lg border px-2.5 py-1.5 ${tab() === id ? "bg-secondary border-border" : "border-transparent hover:bg-accent"}`}>
            <Text class={`text-[12px] ${tab() === id ? "font-medium text-foreground" : "text-muted-foreground"}`}>{t(label)}</Text>
          </View>
        ))}
      </View>

      <Scroll smoothWheel class="flex-1 min-h-0" contentClass="px-4 py-4 gap-4 w-full min-w-0">
        <If when={!files() && tab() !== "heartbeat" && tab() !== "logs"}>
          <View class="gap-2 items-start">
            <Text class={detailClass}>{reading() ? t("assistantPreferences.loading") : t("assistantPreferences.loadFailed")}</Text>
            <If when={!reading()}><SipButton label={t("assistantPreferences.retry")} size="sm" variant="secondary" onPress={() => void readFiles(session)} /></If>
          </View>
        </If>

        <If when={tab() === "memory"}>
          <View class="flex-row items-center gap-3 w-full min-w-0">
            <View class="flex-1 min-w-0 gap-1">
              <Text class={titleClass}>{t("assistantPreferences.predictionToggle")}</Text>
              <Text class={detailClass}>{t("assistantPreferences.predictionDescription")}</Text>
            </View>
            <SipSwitch testID="assistant-prediction-toggle" checked={predictionOn}
              accessibilityLabel={t("assistantPreferences.predictionToggle")} disabled={() => saving()}
              onToggle={() => predictionDraft.set(!predictionOn())} />
          </View>
          <View class="flex-row items-center gap-3 w-full min-w-0">
            <View class="flex-1 min-w-0 gap-1">
              <Text class={titleClass}>{t("assistantPreferences.historyToggle")}</Text>
              <Text class={detailClass}>{t("assistantPreferences.historyDescription")}</Text>
            </View>
            <SipSwitch testID="assistant-history-toggle" checked={historyEnabled}
              accessibilityLabel={t("assistantPreferences.historyToggle")} disabled={() => saving()}
              onToggle={() => historyDraft.set(!historyEnabled())} />
          </View>
          <View class="flex-row items-center gap-3 w-full min-w-0">
            <View class="flex-1 min-w-0 gap-1">
              <Text class={titleClass}>{t("recall.cross")}</Text>
              <Text class={detailClass}>{t("recall.crossHint")}</Text>
            </View>
            <SipSwitch testID="assistant-cross-toggle" checked={crossEnabled}
              accessibilityLabel={t("recall.cross")} disabled={() => saving() || !historyEnabled()}
              onToggle={() => crossDraft.set(!crossEnabled())} />
          </View>
        </If>
        <If when={tab() === "memory" && !!files()}>
          <If when={!!openedVersion() && openedVersion() !== files()?.memoryVersion}>
            <Text class={detailClass}>{t("recall.changed")}</Text>
          </If>
          <If when={advanced() !== "memory"}>
            <AssistantMemoryEntries markdown={() => doc("memoryMarkdown")} readonly={saving}
              update={value => changeDoc("memoryMarkdown", value)} />
          </If>
          <Text class={detailClass}>{t("assistantPreferences.memoryDescription")}</Text>
          {topicField("more")}
          {topicField("less")}
          {disclosure("memory", "memoryMarkdown", "assistant-memory-md-input", t("assistantPreferences.memoryAdvanced"))}
        </If>

        <If when={tab() === "heartbeat"}>
          <View class="flex-row items-center gap-3 w-full min-w-0">
            <View class="flex-1 min-w-0 gap-1">
              <Text class={titleClass}>{t("assistantPreferences.reminderToggle")}</Text>
              <Text class={detailClass}>{t("assistantPreferences.reminderDescription")}</Text>
            </View>
            <SipSwitch testID="assistant-heartbeat-toggle" checked={heartbeatEnabled}
              accessibilityLabel={t("assistantPreferences.reminderToggle")} disabled={() => saving()} onToggle={() => enabledDraft.set(!heartbeatEnabled())} />
          </View>
          <View class="rounded-xl border border-border p-3 gap-2 w-full min-w-0">
            <Text class={titleClass}>{t("assistantPreferences.quietHours")}</Text>
            <Text class={detailClass}>{t("assistantPreferences.quietDescription")}</Text>
            <View class="flex-row flex-wrap gap-x-4 gap-y-2 items-end w-full min-w-0">
              {numberFields.map(([key, label, id]) => <View class="gap-1 items-start">
                <Text class={detailClass}>{t(label)}</Text>
                <Input testID={id} accessibilityLabel={t(label)} value={number(key)} readonly={saving()} selectTextOnFocus keyboardType="number-pad"
                  onChange={(e) => numbers.update((old) => ({ ...old, [key]: e.value }))}
                  class={`${fieldClass} text-center`} style={{ width: 72 }} />
              </View>)}
            </View>
            <If when={invalid()}><Text testID="assistant-reminder-invalid" class={detailClass}>{t("assistantPreferences.invalidHours")}</Text></If>
          </View>
          <Text class={detailClass}>{t("assistantPreferences.reminderModel")}</Text>
          <View class="items-start">
            <SipButton label={t("assistant.pickNow")} size="sm" variant="secondary"
              loading={() => assistantHeartbeatBusy()} onPress={() => void triggerAssistantHeartbeat({ force: true, kind: "daily_pick" })} />
          </View>
          {disclosure("heartbeat", "heartbeatMarkdown", "assistant-heartbeat-md-input", t("assistantPreferences.heartbeatAdvanced"))}
        </If>

        <If when={tab() === "user" && !!files()}>
          <Text class={detailClass}>{t("assistantPreferences.profileDescription")}</Text>
          <View class="flex-row flex-wrap gap-2">
            <SipButton label={t("assistantPreferences.refreshProfile")} size="sm" variant="secondary"
              loading={() => assistantProfileRefreshing()} disabled={() => saving() || notesDirty()} onPress={() => void refreshProfile(false)} />
          </View>
          {disclosure("user", "userProfileMarkdown", "assistant-user-md-input", t("assistantPreferences.profileAdvanced"))}
          <If when={advanced() === "user"}>
            <If when={(files()?.userProfileMarkdown.split(profileMarker)[1] ?? "").trim()}>
              <View class="gap-1 rounded-xl border border-border p-3 w-full min-w-0">
                <Text class={titleClass}>{t("assistantPreferences.profileSnapshot")}</Text>
                <Text class={detailClass}>{files()?.userProfileMarkdown.split(profileMarker)[1]?.split("<!--SIP_DOSSIER_END-->")[0].trim()}</Text>
              </View>
            </If>
            <Text class={detailClass}>{t("assistantPreferences.profileAiDescription")}</Text>
            <View class="items-start">
              <SipButton testID="assistant-generate-profile-btn" label={t("assistantPreferences.generateProfile")} size="sm" variant="secondary"
                loading={() => assistantProfileRefreshing()} disabled={() => saving() || notesDirty()} onPress={() => void refreshProfile(true)} />
            </View>
          </If>
        </If>

        <If when={tab() === "logs"}>
          <Text class={detailClass}>{t("assistantPreferences.logsDescription")}</Text>
          <View class="items-start">
            <SipButton label={t("assistantPreferences.summarize")} size="sm" variant="secondary"
              loading={() => assistantHeartbeatBusy()} onPress={() => {
                void triggerAssistantHeartbeat({ force: true, kind: "summary" }).then((done) => {
                  if (done) void loadAssistantMemoryFiles();
                });
              }} />
          </View>
          <If when={!(assistantMemoryFiles()?.dailyLogs.length)}>
            <Text class={detailClass}>{reading() ? t("assistantPreferences.loading") : t("assistantPreferences.noLogs")}</Text>
          </If>
          {(assistantMemoryFiles()?.dailyLogs ?? []).map((log) => (
            <View class="rounded-xl border border-border p-3 gap-1.5 w-full min-w-0">
              <Text class={titleClass}>{log.date}</Text><Text class={detailClass}>{log.content.trim()}</Text>
            </View>
          ))}
        </If>
      </Scroll>

      <If when={conflict()}>
        <Text testID="assistant-preferences-conflict" class={`px-4 pb-2 ${detailClass}`}>{t("assistantPreferences.conflict")}</Text>
      </If>
      <SipDialogFooter right={<>
        <SipButton testID="assistant-preferences-cancel" label={t("assistantPreferences.cancel")} size="sm" variant="ghost" onPress={close} />
        <SipButton testID="assistant-memory-save-btn" label={t("assistantPreferences.save")} size="sm" variant="primary"
          loading={() => saving()} disabled={() => assistantProfileRefreshing()} onPress={() => void save()} />
      </>} />
    </SipDialog>
  );
}
