/**
 * [INPUT]: SipDialog 提供统一弹窗壳与进行态关闭保护。depends on nsh primitives, Input from "nsh/base", sipApi, appStore, bookStore, Icons, SipButton
 * [OUTPUT]: exports CalibreImportModal (native Rust rusqlite Calibre metadata.db importer) and KindleSendModal (KOReader & Native Kindle Wi-Fi wireless delivery with USB pairing and offline AZW3 conversion)
 * [POS]: Desktop power-tool modals mounted globally inside SipShell
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { effect, Picker, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { loadHighlights, notify } from "../store/appStore";
import {
  books,
  calibreModalOpen,
  kindleModalBookId,
  openBookReader,
  reloadBooks,
} from "../store/bookStore";
import type { CalibreBookItem, KindleConfig, KindleSmtpConfig, KindleSyncResult } from "../types";
import {
  BookOpen,
  Check,
  Download,
  FolderOpen,
  Ico,
  RefreshCw,
  Search,
  Upload,
  Wifi,
} from "./Icons";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

export function CalibreImportModal() {
  const libPath = signal("");
  const query = signal("");
  const searching = signal(false);
  const results = signal<CalibreBookItem[]>([]);
  const importingId = signal<number | null>(null);
  const importedMap = signal<Record<number, string>>({});
  const errorMsg = signal<string | null>(null);

  effect(() => {
    if (calibreModalOpen()) {
      errorMsg.set(null);
      void sipApi.calibreDetect(libPath() || undefined).then((res) => {
        if (res.found && res.path) {
          libPath.set(res.path);
          void runSearch(res.path, "");
        }
      });
    }
  });

  async function runSearch(pathOverride?: string, qOverride?: string) {
    const p = (pathOverride ?? libPath()).trim();
    if (!p) {
      errorMsg.set("请输入或确认本机 Calibre 书库目录（包含 metadata.db）");
      return;
    }
    searching.set(true);
    errorMsg.set(null);
    try {
      const res = await sipApi.calibreSearch(p, qOverride ?? query(), false, 50);
      results.set(res.books);
    } catch (e) {
      errorMsg.set(String(e));
    } finally {
      searching.set(false);
    }
  }

  async function importItem(item: CalibreBookItem, fmt: string) {
    if (importingId() !== null) return;
    importingId.set(item.id);
    try {
      const res = await sipApi.calibreImport({
        libraryPath: libPath().trim(),
        relPath: item.relPath,
        format: fmt,
        stem: item.stems[fmt],
        title: item.title,
        authors: item.authors,
      });
      importedMap.update((m) => ({ ...m, [item.id]: res.book.id }));
      await reloadBooks();
      notify(`已从 Calibre 导入《${res.book.title}》`);
    } catch (e) {
      notify(`导入失败：${String(e)}`, "error");
    } finally {
      importingId.set(null);
    }
  }

  return (
    <If when={calibreModalOpen()}>
      <SipDialog
        width={680}
        height={560}
        maxWidth="92%"
        title="从本机 Calibre 书库按需导入"
        bodyClass="p-0 flex-1 flex-col overflow-hidden"
        closeDisabled={() => importingId() !== null}
        onClose={() => calibreModalOpen.set(false)}
      >
          <View class="p-4 border-b border-border gap-2.5 bg-muted">
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Input
                  value={libPath()}
                  onChange={(e) => { const v = e.value; libPath.set(v) }}
                  placeholder="包含 metadata.db 的 Calibre 书库路径"
                  class="h-8 rounded-lg border border-border bg-card px-3 text-[12px] text-foreground"
                />
              </View>
              <SipButton
                label="重新扫描"
                icon={RefreshCw}
                variant="secondary"
                loading={() => searching()}
                onPress={() => void runSearch()}
              />
            </View>
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Input
                  value={query()}
                  onChange={(e) => { const v = e.value; query.set(v) }}
                  onSubmit={() => void runSearch()}
                  placeholder="搜书名、作者或标签…"
                  class="h-8 rounded-lg border border-border bg-card px-3 text-[12.5px] text-foreground"
                />
              </View>
              <SipButton
                label="检索"
                loading={() => searching()}
                icon={Search}
                variant="primary"
                onPress={() => void runSearch()}
              />
            </View>
            <If when={Boolean(errorMsg())}>
              <Text class="text-[12px] text-[#B91C1C] dark:text-[#F87171]">{errorMsg()}</Text>
            </If>
          </View>

          <Scroll class="flex-1" contentStyle={{ padding: 14, gap: 8 }}>
            <If when={results().length === 0 && !searching()}>
              <Text class="p-6 text-center text-[12.5px] text-muted-foreground">
                未找到匹配的 Calibre 书目。请确认路径包含 metadata.db，仅选中的图书会被拷贝入 Sip 书架。
              </Text>
            </If>
            <Each of={results()}>
              {(item) => {
                const importedId = () => importedMap()[item().id];
                const fmt = () => item().preferredFormat || item().formats[0] || "epub";
                return (
                  <View class="rounded-xl border border-border bg-card p-3 flex-row items-center justify-between gap-3">
                    <View class="flex-1 min-w-0 gap-0.5">
                      <Text class="line-clamp-1 text-[13px] font-semibold text-foreground">
                        {item().title}
                      </Text>
                      <Text class="line-clamp-1 text-[11.5px] text-muted-foreground">
                        {item().authors || "未知作者"} · 可用格式：{item().formats.map((f) => f.toUpperCase()).join(" / ")}
                      </Text>
                    </View>
                    <If
                      when={Boolean(importedId())}
                      else={
                        <SipButton
                          label={`导入 ${fmt().toUpperCase()}`}
                          loadingLabel="导入中…"
                          loading={() => importingId() === item().id}
                          icon={Download}
                          variant="primary"
                          onPress={() => void importItem(item(), fmt())}
                        />
                      }
                    >
                      <SipButton
                        label="打开阅读"
                        icon={BookOpen}
                        variant="secondary"
                        onPress={() => {
                          calibreModalOpen.set(false);
                          void openBookReader(importedId()!);
                        }}
                      />
                    </If>
                  </View>
                );
              }}
            </Each>
          </Scroll>
      </SipDialog>
    </If>
  );
}

export function KindleSendModal() {
  const kindleTab = signal<"smtp" | "wifi">("smtp");
  const cfg = signal<KindleConfig>({
    mode: "koreader",
    host: "",
    port: 2222,
    user: "root",
    paired: false,
    remoteDir: "/mnt/us/documents",
  });
  const smtpCfg = signal<KindleSmtpConfig>({
    preset: "qq",
    to: "",
    from: "",
    smtpHost: "smtp.qq.com",
    smtpPort: 465,
    smtpSecurity: "auto",
    checkContent: true,
  });
  const smtpPassword = signal("");
  const smtpHasPassword = signal(false);
  const smtpTesting = signal(false);
  const smtpSending = signal(false);
  const smtpWarnings = signal<string[]>([]);
  const smtpMsg = signal<string | null>(null);
  const smtpTone = signal<"ok" | "err">("ok");

  const SMTP_PRESETS: Record<string, { label: string; host: string; port: number; security: "auto" | "tls" | "starttls" }> = {
    qq: { label: "QQ 邮箱", host: "smtp.qq.com", port: 465, security: "tls" },
    "163": { label: "163 邮箱", host: "smtp.163.com", port: 465, security: "tls" },
    "126": { label: "126 邮箱", host: "smtp.126.com", port: 465, security: "tls" },
    gmail: { label: "Gmail", host: "smtp.gmail.com", port: 587, security: "starttls" },
    outlook: { label: "Outlook", host: "smtp-mail.outlook.com", port: 587, security: "starttls" },
    icloud: { label: "iCloud", host: "smtp.mail.me.com", port: 587, security: "starttls" },
    custom: { label: "自定义", host: "", port: 465, security: "auto" },
  };
  const showSmtpAdvanced = signal(false);

  function detectSmtpPresetByEmail(email: string): string | null {
    const low = email.trim().toLowerCase();
    if (low.endsWith("@qq.com") || low.endsWith("@foxmail.com")) return "qq";
    if (low.endsWith("@163.com")) return "163";
    if (low.endsWith("@126.com")) return "126";
    if (low.endsWith("@gmail.com") || low.endsWith("@googlemail.com")) return "gmail";
    if (low.endsWith("@outlook.com") || low.endsWith("@hotmail.com") || low.endsWith("@live.com")) return "outlook";
    if (low.endsWith("@icloud.com") || low.endsWith("@me.com")) return "icloud";
    return null;
  }

  function applySmtpPreset(key: string) {
    const p = SMTP_PRESETS[key];
    if (!p) return;
    if (key === "custom") showSmtpAdvanced.set(true);
    smtpCfg.update((c) => ({
      ...c,
      preset: key,
      smtpHost: key === "custom" ? c.smtpHost : p.host,
      smtpPort: key === "custom" ? c.smtpPort : p.port,
      smtpSecurity: key === "custom" ? c.smtpSecurity : p.security,
    }));
  }

  const usbDevices = signal<{ path: string; name: string; version: string; hasKoreader: boolean }[]>([]);
  const scanningUsb = signal(false);
  const pairing = signal(false);
  const testing = signal(false);
  const sending = signal(false);
  const pullingSsh = signal(false);
  const pullingUsb = signal(false);
  const pushingProgress = signal(false);
  const pushLocalHigher = signal(true);
  const clippingsPath = signal("");
  const importingClippings = signal(false);
  const lastSync = signal<KindleSyncResult | null>(null);
  const statusMsg = signal<string | null>(null);
  const statusTone = signal<"ok" | "err">("ok");

  const targetBook = () => {
    const id = kindleModalBookId();
    if (!id || id === "__sync__") return null;
    return books().find((b) => b.id === id) ?? null;
  };

  effect(() => {
    if (kindleModalBookId()) {
      statusMsg.set(null);
      lastSync.set(null);
      smtpMsg.set(null);
      smtpWarnings.set([]);
      smtpPassword.set("");
      void sipApi.kindleConfig().then((c) => cfg.set(c));
      void sipApi.kindleSmtpConfig().then((res) => {
        smtpCfg.set(res.config);
        smtpHasPassword.set(res.hasPassword);
      }).catch(() => {});
    }
  });

  async function saveAndTestSmtp() {
    if (smtpTesting()) return;
    smtpTesting.set(true);
    smtpMsg.set(null);
    try {
      const saved = await sipApi.kindleSmtpSave({
        ...smtpCfg(),
        ...(smtpPassword().trim() ? { password: smtpPassword().trim() } : {}),
      });
      smtpCfg.set(saved.config);
      smtpHasPassword.set(saved.hasPassword);
      smtpPassword.set("");
      const res = await sipApi.kindleSmtpTest(saved.config);
      smtpTone.set("ok");
      smtpMsg.set(`✓ ${res.message}`);
    } catch (e) {
      smtpTone.set("err");
      smtpMsg.set(String(e));
    } finally {
      smtpTesting.set(false);
    }
  }

  async function sendViaSmtp(skipCheck = false) {
    const bid = kindleModalBookId();
    if (!bid || bid === "__sync__" || smtpSending()) return;
    smtpSending.set(true);
    smtpMsg.set(null);
    if (!skipCheck) smtpWarnings.set([]);
    try {
      const saved = await sipApi.kindleSmtpSave({
        ...smtpCfg(),
        ...(smtpPassword().trim() ? { password: smtpPassword().trim() } : {}),
      });
      smtpCfg.set(saved.config);
      smtpHasPassword.set(saved.hasPassword);
      smtpPassword.set("");
      const res = await sipApi.kindleSmtpSend(bid, skipCheck);
      if (res.blockedByCheck && res.warnings?.length) {
        smtpWarnings.set(res.warnings);
        smtpTone.set("err");
        smtpMsg.set("发前检查发现以下问题，已暂停发送。确认无误后可点击「忽略警告仍发送」。");
        return;
      }
      smtpWarnings.set([]);
      smtpTone.set("ok");
      smtpMsg.set(`✓ 已发送至 ${res.to}（${res.fileName} · ${res.latencyMs ?? 0} ms）`);
      notify(`已通过邮箱推送至 Kindle：${res.fileName}`);
    } catch (e) {
      smtpTone.set("err");
      smtpMsg.set(String(e));
    } finally {
      smtpSending.set(false);
    }
  }

  async function runPullSync(source: "ssh" | "usb" | "clippingsPath") {
    if (source === "ssh") pullingSsh.set(true);
    else if (source === "usb") pullingUsb.set(true);
    else importingClippings.set(true);
    statusMsg.set(null);
    lastSync.set(null);
    try {
      await sipApi.kindleSaveConfig(cfg());
      const res = await sipApi.kindleSyncPull({
        source,
        pushLocalHigher: pushLocalHigher(),
        clippingsPath: source === "clippingsPath" ? clippingsPath().trim() : undefined,
      });
      lastSync.set(res);
      await reloadBooks();
      await loadHighlights();
      statusTone.set("ok");
      statusMsg.set(
        `✓ 同步完成：扫描 ${res.filesScanned} 个记录 · 更新 ${res.progressUpdated} 本进度${
          res.progressPushed > 0 ? ` · 回写 ${res.progressPushed} 本进度` : ""
        } · 新增 ${res.highlightsAdded} 条划线（跳过 ${res.highlightsSkipped} 条重复）`
      );
      notify(`Kindle 同步完成：新增 ${res.highlightsAdded} 条划线`);
    } catch (e) {
      statusTone.set("err");
      statusMsg.set(String(e));
    } finally {
      pullingSsh.set(false);
      pullingUsb.set(false);
      importingClippings.set(false);
    }
  }

  async function scanUsb() {
    scanningUsb.set(true);
    try {
      const res = await sipApi.kindleFindUsb(cfg().mode);
      usbDevices.set(res.devices);
      if (!res.devices.length) {
        statusTone.set("err");
        statusMsg.set("未检测到 Kindle 磁盘。请连接 USB 数据线并开启文件传输模式。");
      }
    } finally {
      scanningUsb.set(false);
    }
  }

  const kindleBusy = () =>
    smtpTesting() || smtpSending() || scanningUsb() || pairing() || testing() || sending() || pullingSsh() || pullingUsb() || pushingProgress() || importingClippings();

  return (
    <If when={Boolean(kindleModalBookId())}>
      <SipDialog
        width={600}
        height={640}
        maxWidth="92%"
        title="Kindle 推送与同步"
        bodyClass="p-0 flex-1 flex-col overflow-hidden"
        closeDisabled={kindleBusy}
        onClose={() => kindleModalBookId.set(null)}
        footerRight={
          <View class="flex-row items-center gap-2">
            <SipButton label="关闭" variant="secondary" disabled={kindleBusy} onPress={() => kindleModalBookId.set(null)} />
            <If when={Boolean(targetBook()) && kindleTab() === "smtp"}>
              <SipButton
                label="发送到 Kindle 邮箱"
                loadingLabel="检查并发送中…"
                loading={() => smtpSending()}
                disabled={() => kindleBusy() && !smtpSending()}
                icon={Upload}
                variant="primary"
                onPress={() => void sendViaSmtp(false)}
              />
            </If>
            <If when={Boolean(targetBook()) && kindleTab() === "wifi"}>
              <SipButton
                label="发送本书到 Kindle"
                loadingLabel="转换并发送中…"
                loading={() => sending()}
                disabled={() => kindleBusy() && !sending()}
                icon={Wifi}
                variant="primary"
                onPress={async () => {
                  const bid = kindleModalBookId();
                  if (!bid || bid === "__sync__") return;
                  sending.set(true);
                  statusMsg.set(null);
                  try {
                    await sipApi.kindleSaveConfig(cfg());
                    const res = await sipApi.kindleSend(bid);
                    statusTone.set("ok");
                    statusMsg.set(
                      `✓ 已送达 Kindle（${res.fileName}${res.converted ? " · 已转为 AZW3" : ""}）`
                    );
                    notify(`已发送到 Kindle：${res.fileName}`);
                  } catch (e) {
                    statusTone.set("err");
                    statusMsg.set(String(e));
                  } finally {
                    sending.set(false);
                  }
                }}
              />
            </If>
          </View>
        }
      >
          {/* Top 2-tab Switcher */}
          <View class="flex-row gap-2 px-5 pt-3.5 pb-2.5 border-b border-border bg-background">
            {(
              [
                ["smtp", "邮箱推送（Send to Kindle）"],
                ["wifi", "Wi-Fi / USB 无线同步"],
              ] as const
            ).map(([t, label]) => (
              <View
                role="button"
                onPress={() => kindleTab.set(t)}
                style={{ cursor: "pointer" }}
                class={
                  kindleTab() === t
                    ? "rounded-lg bg-sip-dot/12 px-3 py-1.5"
                    : "rounded-lg px-3 py-1.5 hover:bg-accent active:opacity-75"
                }
              >
                <Text
                  class={
                    kindleTab() === t
                      ? "text-[12.5px] font-semibold text-sip-accent"
                      : "text-[12.5px] font-medium text-muted-foreground"
                  }
                >
                  {label}
                </Text>
              </View>
            ))}
          </View>

          <If when={kindleTab() === "smtp"}>
            <Scroll class="flex-1" contentStyle={{ padding: 18, gap: 14 }}>
              <If when={Boolean(targetBook())}>
                <View class="rounded-xl bg-muted border border-border px-3.5 py-2.5">
                  <Text class="text-[13px] font-semibold text-foreground">
                    《{targetBook()?.title}》
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground">
                    格式：{targetBook()?.format.toUpperCase()} · 通过 TLS/STARTTLS 加密直连发件邮箱推送至 Kindle
                  </Text>
                </View>
              </If>

              <View class="gap-2">
                <Text class="text-[12px] font-semibold text-foreground">邮箱服务商预设</Text>
                <View class="flex-row flex-wrap gap-1.5">
                  {Object.entries(SMTP_PRESETS).map(([key, meta]) => (
                    <View
                      role="button"
                      onPress={() => applySmtpPreset(key)}
                      style={{ cursor: "pointer" }}
                      class={
                        smtpCfg().preset === key
                          ? "rounded-lg border border-sip-dot/40 bg-sip-dot/10 px-2.5 py-1.5"
                          : "rounded-lg border border-border bg-card px-2.5 py-1.5 hover:bg-accent active:opacity-75"
                      }
                    >
                      <Text
                        class={
                          smtpCfg().preset === key
                            ? "text-[12px] font-medium text-sip-accent"
                            : "text-[12px] text-foreground"
                        }
                      >
                        {meta.label}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              <View class="gap-2.5">
                <View class="gap-1">
                  <Text class="text-[12px] font-medium text-foreground">Kindle 接收邮箱</Text>
                  <Input
                    value={smtpCfg().to}
                    onChange={(e) => smtpCfg.update((c) => ({ ...c, to: e.value }))}
                    placeholder="例如 yourname@kindle.com"
                    class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                  />
                </View>
                <View class="gap-1">
                  <Text class="text-[12px] font-medium text-foreground">发件邮箱（自动匹配服务器，需加入 Amazon 已认可发件人）</Text>
                  <Input
                    value={smtpCfg().from}
                    onChange={(e) => {
                      const nextFrom = e.value;
                      const detected = detectSmtpPresetByEmail(nextFrom);
                      if (detected && SMTP_PRESETS[detected]) {
                        const p = SMTP_PRESETS[detected];
                        smtpCfg.update((c) => ({
                          ...c,
                          from: nextFrom,
                          preset: detected,
                          smtpHost: p.host,
                          smtpPort: p.port,
                          smtpSecurity: p.security,
                        }));
                      } else {
                        smtpCfg.update((c) => ({ ...c, from: nextFrom }));
                      }
                    }}
                    placeholder="例如 you@qq.com（支持自动识别 QQ / 163 / 126 / Gmail / Outlook / iCloud）"
                    class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                  />
                </View>
                <View
                  role="button"
                  onPress={() => showSmtpAdvanced.update((v) => !v)}
                  style={{ cursor: "pointer" }}
                  class="flex-row items-center justify-between rounded-lg px-1 py-0.5 hover:bg-accent active:opacity-75"
                >
                  <Text class="text-[11.5px] text-muted-foreground">
                    {showSmtpAdvanced() || smtpCfg().preset === "custom"
                      ? "收起高级服务器设置"
                      : `已自动匹配：${smtpCfg().smtpHost || "未设置"}:${smtpCfg().smtpPort}（点击修改）`}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    {showSmtpAdvanced() || smtpCfg().preset === "custom" ? "▲" : "▼"}
                  </Text>
                </View>
                <If when={showSmtpAdvanced() || smtpCfg().preset === "custom"}>
                  <View class="flex-row gap-2">
                    <View class="flex-1 gap-1">
                      <Text class="text-[12px] font-medium text-foreground">SMTP 服务器</Text>
                      <Input
                        value={smtpCfg().smtpHost}
                        onChange={(e) => smtpCfg.update((c) => ({ ...c, smtpHost: e.value, preset: "custom" }))}
                        placeholder="smtp.qq.com"
                        class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                      />
                    </View>
                    <View class="gap-1" style={{ width: 90 }}>
                      <Text class="text-[12px] font-medium text-foreground">端口</Text>
                      <Input
                        value={String(smtpCfg().smtpPort)}
                        onChange={(e) => smtpCfg.update((c) => ({ ...c, smtpPort: Number(e.value) || 465 }))}
                        class="h-9 rounded-lg border border-border bg-sidebar px-2.5 text-[12.5px] text-foreground"
                      />
                    </View>
                  </View>
                </If>
                <View class="flex-row items-end gap-2">
                  <View class="flex-1 gap-1">
                    <Text class="text-[12px] font-medium text-foreground">SMTP 授权码 / 应用专用密码</Text>
                    <Input
                      value={smtpPassword()}
                      masked
                      onChange={(e) => smtpPassword.set(e.value)}
                      placeholder={smtpHasPassword() ? "已安全保存，留空则沿用现有授权码" : "填写邮箱 SMTP 授权码"}
                      class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                    />
                  </View>
                  <SipButton
                    label="保存并测试"
                    loadingLabel="测试中…"
                    loading={smtpTesting}
                    variant="secondary"
                    onPress={() => void saveAndTestSmtp()}
                  />
                </View>
              </View>

              <View
                role="button"
                onPress={() => smtpCfg.update((c) => ({ ...c, checkContent: !c.checkContent }))}
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-2 rounded-xl border border-border bg-muted px-3 py-2.5"
              >
                <View
                  class={
                    smtpCfg().checkContent
                      ? "w-4 h-4 rounded bg-sip-dot items-center justify-center"
                      : "w-4 h-4 rounded border border-border bg-card"
                  }
                >
                  <If when={smtpCfg().checkContent}>
                    <Ico icon={Check} size={11} class="text-white" />
                  </If>
                </View>
                <View class="flex-1">
                  <Text class="text-[12px] font-medium text-foreground">发前检查 EPUB 章节与编码</Text>
                  <Text class="text-[11px] text-muted-foreground">提前拦截缺失章节（防 Amazon E999 退信）和无效 UTF-8 乱码</Text>
                </View>
              </View>

              <If when={smtpWarnings().length > 0}>
                <View class="rounded-xl bg-[#FEF2F2] dark:bg-[#2E1A1A] p-3 gap-1.5">
                  <Each of={smtpWarnings()}>
                    {(w) => (
                      <Text class="text-[11.5px] text-[#B91C1C] dark:text-[#F87171]">• {w()}</Text>
                    )}
                  </Each>
                  <View class="flex-row justify-end pt-1">
                    <SipButton
                      label="忽略警告仍发送"
                      size="xs"
                      variant="secondary"
                      loading={smtpSending}
                      onPress={() => void sendViaSmtp(true)}
                    />
                  </View>
                </View>
              </If>

              <If when={Boolean(smtpMsg())}>
                <Text class={smtpTone() === "ok" ? "text-[12px] text-[#15803D] dark:text-[#6BCB8B]" : "text-[12px] text-[#B91C1C] dark:text-[#F87171]"}>
                  {smtpMsg()}
                </Text>
              </If>
            </Scroll>
          </If>

          <If when={kindleTab() === "wifi"}>
          <Scroll class="flex-1" contentStyle={{ padding: 18, gap: 14 }}>

          <If when={Boolean(targetBook())}>
            <View class="rounded-xl bg-muted border border-border px-3.5 py-2.5">
              <Text class="text-[13px] font-semibold text-foreground">
                《{targetBook()?.title}》
              </Text>
              <Text class="text-[11.5px] text-muted-foreground">
                格式：{targetBook()?.format.toUpperCase()}（Kindle 原生模式自动免 Calibre 转为 AZW3）
              </Text>
            </View>
          </If>

          {/* Dual Mode Selector: KOReader vs Kindle Native */}
          <View class="flex-row gap-2">
            {(
              [
                ["koreader", "KOReader（默认端口 2222）"],
                ["native", "Kindle 原生（自动转 AZW3 · 端口 22）"],
              ] as const
            ).map(([m, lbl]) => (
              <View
                onPress={() =>
                  cfg.update((c) => ({ ...c, mode: m, port: m === "native" ? 22 : 2222 }))
                }
                role="button"
                style={{ cursor: "pointer" }}
                class={
                  cfg().mode === m
                    ? "flex-1 rounded-xl border border-sip-dot/30 bg-sip-dot/[0.08] p-2.5"
                    : "flex-1 rounded-xl border-2 border-border p-2.5 hover:bg-accent active:opacity-75"
                }
              >
                <Text class="text-[12px] font-medium text-foreground">{lbl}</Text>
              </View>
            ))}
          </View>

          {/* Step 1: USB Pairing */}
          <View class="rounded-xl border border-border p-3.5 gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12px] font-semibold text-foreground">
                1. USB 首次配对（写入 ECDSA 公钥）
              </Text>
              <SipButton label="扫描 USB Kindle" loading={() => scanningUsb()} variant="secondary" onPress={() => void scanUsb()} />
            </View>
            <Each of={usbDevices()}>
              {(dev) => (
                <View class="flex-row items-center justify-between rounded-lg bg-muted px-3 py-2">
                  <Text class="text-[12px] text-foreground">
                    {dev().name} · {dev().version}
                  </Text>
                  <SipButton
                    label="配对"
                    loading={() => pairing()}
                    variant="primary"
                    onPress={async () => {
                      pairing.set(true);
                      try {
                        const res = await sipApi.kindlePairUsb(dev().path, cfg().mode);
                        cfg.set(res.config);
                        statusTone.set("ok");
                        statusMsg.set("USB 配对成功！请安全弹出 Kindle 并开启 Wi-Fi SSH");
                      } catch (e) {
                        statusTone.set("err");
                        statusMsg.set(String(e));
                      } finally {
                        pairing.set(false);
                      }
                    }}
                  />
                </View>
              )}
            </Each>
          </View>

          {/* Step 2: Wi-Fi IP & Test */}
          <View class="gap-2">
            <Text class="text-[12px] font-semibold text-foreground">
              2. 局域网 IP 与端口
            </Text>
            <View class="flex-row items-center gap-2">
              <View class="flex-1">
                <Input
                  value={cfg().host}
                  onChange={(e) => { const v = e.value; cfg.update((c) => ({ ...c, host: v })) }}
                  placeholder="Kindle IP（如 192.168.1.88）"
                  class="h-9 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                />
              </View>
              <View style={{ width: 84 }}>
                <Input
                  value={String(cfg().port)}
                  onChange={(e) => { const v = e.value; cfg.update((c) => ({ ...c, port: Number(v) || 2222 })) }}
                  class="h-9 rounded-lg border border-border bg-sidebar px-2.5 text-[12.5px] text-foreground"
                />
              </View>
              <SipButton
                label="测试连接"
                loading={() => testing()}
                variant="secondary"
                onPress={async () => {
                  testing.set(true);
                  statusMsg.set(null);
                  try {
                    const res = await sipApi.kindleTest(cfg().host, cfg().port, cfg().mode);
                    cfg.set(res.config);
                    statusTone.set("ok");
                    statusMsg.set("✓ Wi-Fi SSH 连接成功，随时可以传书");
                  } catch (e) {
                    statusTone.set("err");
                    statusMsg.set(String(e));
                  } finally {
                    testing.set(false);
                  }
                }}
              />
            </View>
            {/* Proximity Inline Status Right Next to Connection & Sync Controls */}
            <If when={Boolean(statusMsg())}>
              <Text class={statusTone() === "ok" ? "text-[12px] text-[#15803D] dark:text-[#6BCB8B]" : "text-[12px] text-[#B91C1C] dark:text-[#F87171]"}>
                {statusMsg()}
              </Text>
            </If>
          </View>

          {/* Step 3: Bidirectional Progress & Highlights Sync */}
          <View class="rounded-xl border border-border bg-muted p-3.5 gap-2.5">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12px] font-semibold text-foreground">
                3. 双向进度与批注回流（无需安装插件）
              </Text>
              <View
                onPress={() => pushLocalHigher.update((v) => !v)}
                role="button"
                style={{ cursor: "pointer" }}
                class="flex-row items-center gap-1.5"
              >
                <View
                  class={
                    pushLocalHigher()
                      ? "w-3.5 h-3.5 rounded bg-sip-dot items-center justify-center"
                      : "w-3.5 h-3.5 rounded border border-border"
                  }
                >
                  <If when={pushLocalHigher()}>
                    <Ico icon={Check} size={10} class="text-white" />
                  </If>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  本地更靠前时自动回写 KOReader
                </Text>
              </View>
            </View>

            <View class="flex-row flex-wrap gap-2">
              <SipButton
                label="从设备无线拉取进度与笔记"
                loadingLabel="SSH 同步中…"
                loading={() => pullingSsh()}
                icon={Download}
                size="sm"
                variant="primary"
                onPress={() => void runPullSync("ssh")}
              />
              <SipButton
                label="从 USB 盘导入 Clippings / .sdr"
                loadingLabel="扫描 USB…"
                loading={() => pullingUsb()}
                icon={FolderOpen}
                size="sm"
                variant="secondary"
                onPress={() => void runPullSync("usb")}
              />
              <If when={Boolean(targetBook()) && cfg().mode === "koreader"}>
                <SipButton
                  label="推回本书进度到 KOReader"
                  loadingLabel="回写中…"
                  loading={() => pushingProgress()}
                  icon={Upload}
                  size="sm"
                  variant="secondary"
                  onPress={async () => {
                    const bk = targetBook();
                    if (!bk) return;
                    pushingProgress.set(true);
                    statusMsg.set(null);
                    try {
                      await sipApi.kindleSaveConfig(cfg());
                      const res = await sipApi.kindleSyncPush(bk.id);
                      statusTone.set("ok");
                      statusMsg.set(
                        `✓ 已将《${res.bookTitle}》进度（${Math.round(res.progress * 100)}%）回写至 KOReader`
                      );
                      notify("已回写阅读进度到 KOReader");
                    } catch (e) {
                      statusTone.set("err");
                      statusMsg.set(String(e));
                    } finally {
                      pushingProgress.set(false);
                    }
                  }}
                />
              </If>
            </View>

            {/* Picker-First Kindle Clippings.txt / Notebook HTML Import */}
            <View class="flex-row items-center gap-2 pt-0.5 flex-wrap">
              <SipButton
                label="选择 Clippings / 笔记 HTML…"
                loading={() => importingClippings()}
                icon={FolderOpen}
                size="xs"
                variant="secondary"
                onPress={async () => {
                  const picked = await Picker.pickFiles({
                    multiple: false,
                    maxSize: 20 * 1024 * 1024,
                    filters: [{ name: "Kindle 剪贴与笔记", extensions: ["txt", "html", "htm"] }],
                  }).catch(() => []);
                  const first = picked[0];
                  if (!first || first.status !== "read" || !first.file) return;
                  importingClippings.set(true);
                  statusMsg.set(null);
                  try {
                    const buf = await first.file.arrayBuffer();
                    const bytes = new Uint8Array(buf);
                    let bin = "";
                    for (let i = 0; i < bytes.length; i += 0x8000) {
                      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
                    }
                    const res = await sipApi.runLibraryImport({
                      fileName: first.file.name || "My Clippings.txt",
                      base64: btoa(bin),
                    });
                    await loadHighlights();
                    statusTone.set("ok");
                    const matchedArts = res.matchedArticles?.length
                      ? ` · 匹配文章 ${res.matchedArticles.length} 篇`
                      : "";
                    const matchedBks = res.matchedBooks?.length
                      ? ` · 匹配书籍 ${res.matchedBooks.length} 本`
                      : "";
                    statusMsg.set(
                      `✓ 已导入 ${res.highlightsAdded} 条划线（跳过重复 ${res.highlightsSkipped}）${matchedBks}${matchedArts}`
                    );
                    notify(`已导入 ${res.highlightsAdded} 条 Kindle 划线`);
                  } catch (e) {
                    statusTone.set("err");
                    statusMsg.set(String(e));
                  } finally {
                    importingClippings.set(false);
                  }
                }}
              />
              <View class="flex-1 min-w-[160px]">
                <Input
                  value={clippingsPath()}
                  onChange={(e) => {
                    const v = e.value;
                    clippingsPath.set(v);
                  }}
                  placeholder="或粘贴 My Clippings.txt / HTML 路径…"
                  class="h-8 rounded-lg border border-border bg-card px-2.5 text-[11.5px] text-foreground"
                />
              </View>
              <SipButton
                label="按路径导入"
                loading={() => importingClippings()}
                size="xs"
                variant="ghost"
                disabled={() => !clippingsPath().trim()}
                onPress={() => void runPullSync("clippingsPath")}
              />
            </View>
          </View>

          <If when={Boolean(lastSync()) && (lastSync()!.matchedBooks.length > 0)}>
            <Text class="text-[11.5px] text-muted-foreground">
              已匹配书架书籍：{lastSync()!.matchedBooks.slice(0, 6).join("、")}
            </Text>
          </If>
          </Scroll>
          </If>
      </SipDialog>
    </If>
  );
}
