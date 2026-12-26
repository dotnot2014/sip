/**
 * [INPUT]: bookStore (books, weReadSendBookId, weReadUploadAccount, reloadWeReadUploadAccount), sipApi, SipDialog, SipButton, Icons, nsh primitives
 * [OUTPUT]: exports WeReadSendModal — native WeRead web QR login (with OTP support and auto-resume after session expiry) plus streaming 3-stage Tencent COS book upload modal
 * [POS]: Modal dialog launched from Bookshelf context menu or WeReadSettings
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { cleanup, computed, effect, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import {
  books,
  reloadWeReadUploadAccount,
  weReadSendBookId,
  weReadUploadAccount,
} from "../store/bookStore";
import type { WeReadUploadTask } from "../types";
import { Check, Ico, RefreshCw, Upload, X } from "./Icons";
import { SipSpinner } from "./SipArt";
import { SipButton } from "./SipButton";
import { SipDialog } from "./SipDialog";

const SUPPORTED_EXTS = new Set(["epub", "pdf", "mobi", "azw3", "txt"]);

function formatBytes(n: number): string {
  if (!n) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function WeReadSendModal() {
  const qrLoading = signal(false);
  const qrSessionId = signal("");
  const qrDataUrl = signal("");
  const qrStatus = signal<"idle" | "waiting" | "need_otp" | "otp_mismatch" | "expired" | "declined" | "error">("idle");
  const otpInput = signal("");
  const otpSubmitting = signal(false);
  const task = signal<WeReadUploadTask | null>(null);
  const startingUpload = signal(false);
  const statusMsg = signal<string | null>(null);
  const statusTone = signal<"ok" | "err">("ok");
  const resumeUploadAfterLogin = signal(false);
  const loginOnlyMode = computed(() => weReadSendBookId() === "__login__");

  let qrPollTimer: ReturnType<typeof setTimeout> | null = null;
  let uploadPollTimer: ReturnType<typeof setInterval> | null = null;
  let closedToken = 0;

  function clearTimers() {
    if (qrPollTimer) {
      clearTimeout(qrPollTimer);
      qrPollTimer = null;
    }
    if (uploadPollTimer) {
      clearInterval(uploadPollTimer);
      uploadPollTimer = null;
    }
  }

  cleanup(clearTimers);

  const targetBook = computed(() => {
    const id = weReadSendBookId();
    if (!id || id === "__login__") return null;
    return books().find((b) => b.id === id) ?? null;
  });

  const isUploading = computed(() => {
    const st = task()?.stage;
    return startingUpload() || st === "prepare" || st === "upload" || st === "process";
  });

  const formatSupported = computed(() => {
    const b = targetBook();
    if (!b) return true;
    return SUPPORTED_EXTS.has((b.format || "").toLowerCase());
  });

  async function startQr(autoResume = false) {
    clearTimers();
    const token = ++closedToken;
    qrLoading.set(true);
    qrStatus.set("idle");
    qrDataUrl.set("");
    otpInput.set("");
    resumeUploadAfterLogin.set(autoResume);
    try {
      const res = await sipApi.wereadUploadQrStart();
      if (token !== closedToken || !weReadSendBookId()) return;
      qrSessionId.set(res.sessionId);
      qrDataUrl.set(res.qrDataUrl);
      qrStatus.set("waiting");
      scheduleQrPoll(res.sessionId, "", token);
    } catch (e) {
      if (token !== closedToken) return;
      qrStatus.set("error");
      statusTone.set("err");
      statusMsg.set(String(e));
    } finally {
      if (token === closedToken) qrLoading.set(false);
    }
  }

  function scheduleQrPoll(sessionId: string, otp: string, token: number) {
    if (qrPollTimer) clearTimeout(qrPollTimer);
    qrPollTimer = setTimeout(() => void runQrPoll(sessionId, otp, token), 800);
  }

  async function runQrPoll(sessionId: string, otp: string, token: number) {
    if (token !== closedToken || !weReadSendBookId() || qrSessionId() !== sessionId) return;
    try {
      const res = await sipApi.wereadUploadQrPoll(sessionId, otp);
      if (token !== closedToken || !weReadSendBookId()) return;
      if (res.status === "ok" && res.account) {
        weReadUploadAccount.set(res.account);
        qrDataUrl.set("");
        qrSessionId.set("");
        qrStatus.set("idle");
        statusTone.set("ok");
        statusMsg.set(`✓ 已登录微信读书网页传书（${res.account.name || res.account.vid}）`);
        if (loginOnlyMode()) {
          notify("✓ 微信读书网页传书已登录");
          return;
        }
        if (resumeUploadAfterLogin() && targetBook()) {
          resumeUploadAfterLogin.set(false);
          void beginUpload();
        }
        return;
      }
      if (res.status === "need_otp") {
        qrStatus.set("need_otp");
        return;
      }
      if (res.status === "otp_mismatch") {
        qrStatus.set("otp_mismatch");
        return;
      }
      if (res.status === "expired") {
        qrStatus.set("expired");
        return;
      }
      if (res.status === "declined") {
        qrStatus.set("declined");
        return;
      }
      scheduleQrPoll(sessionId, "", token);
    } catch (e) {
      if (token !== closedToken) return;
      statusTone.set("err");
      statusMsg.set(String(e));
      scheduleQrPoll(sessionId, "", token);
    }
  }

  async function submitOtp() {
    const code = otpInput().trim();
    const sid = qrSessionId();
    if (!code || !sid || otpSubmitting()) return;
    otpSubmitting.set(true);
    try {
      await runQrPoll(sid, code, closedToken);
    } finally {
      otpSubmitting.set(false);
    }
  }

  async function beginUpload() {
    const bk = targetBook();
    if (!bk || isUploading()) return;
    startingUpload.set(true);
    statusMsg.set(null);
    task.set(null);
    try {
      const started = await sipApi.wereadUploadSend(bk.id);
      task.set({
        taskId: started.taskId,
        bookId: bk.id,
        fileName: started.fileName,
        stage: "prepare",
        sent: 0,
        total: started.totalBytes,
        attempt: 0,
        attempts: 90,
        alreadyExisted: false,
        cancelled: false,
      });
      if (uploadPollTimer) clearInterval(uploadPollTimer);
      uploadPollTimer = setInterval(() => void pollUpload(started.taskId), 450);
    } catch (e) {
      const msg = String(e);
      statusTone.set("err");
      statusMsg.set(msg);
      if (msg.includes("扫码登录")) {
        void startQr(true);
      }
    } finally {
      startingUpload.set(false);
    }
  }

  async function pollUpload(taskId: string) {
    try {
      const res = await sipApi.wereadUploadProgress(taskId);
      if (!res.found || !res.task) return;
      const t = res.task;
      task.set(t);
      if (t.stage === "done") {
        clearTimers();
        statusTone.set("ok");
        statusMsg.set(
          t.alreadyExisted
            ? `✓ 微信读书书架已存在《${t.fileName}》`
            : `✓ 已传书到手机微信读书：《${t.fileName}》`
        );
        notify("✓ 已发送到微信读书");
      } else if (t.stage === "session_expired") {
        clearTimers();
        weReadUploadAccount.set({ loggedIn: false, vid: "", name: "" });
        statusTone.set("err");
        statusMsg.set("网页登录态已过期，请重新扫码，完成后将自动继续上传本书。");
        void startQr(true);
      } else if (t.stage === "error" || t.stage === "verification_required" || t.stage === "cancelled") {
        clearTimers();
        statusTone.set("err");
        statusMsg.set(t.error || (t.stage === "cancelled" ? "已取消上传" : "上传失败"));
      }
    } catch {
      // transient poll error
    }
  }

  async function cancelUpload() {
    const t = task();
    if (!t) return;
    await sipApi.wereadUploadCancel(t.taskId).catch(() => {});
  }

  effect(() => {
    const id = weReadSendBookId();
    clearTimers();
    closedToken++;
    if (!id) return;
    task.set(null);
    statusMsg.set(null);
    qrDataUrl.set("");
    qrStatus.set("idle");
    void reloadWeReadUploadAccount(true).then(() => {
      if (!weReadSendBookId()) return;
      if (!weReadUploadAccount()?.loggedIn) {
        void startQr(id !== "__login__");
      }
    });
  });

  function closeModal() {
    if (isUploading()) return;
    clearTimers();
    closedToken++;
    weReadSendBookId.set(null);
  }

  const percent = computed(() => {
    const t = task();
    if (!t || !t.total) return 0;
    if (t.stage === "done" || t.stage === "process") return 100;
    return Math.min(99, Math.round((t.sent / t.total) * 100));
  });

  return (
    <If when={Boolean(weReadSendBookId())}>
      <SipDialog
        width={480}
        maxWidth="92%"
        title={loginOnlyMode() ? "登录微信读书网页传书" : "发送到微信读书"}
        bodyClass="p-5 gap-4"
        closeDisabled={isUploading}
        onClose={closeModal}
        footerRight={
          <View class="flex-row items-center gap-2">
            <If when={isUploading()}>
              <SipButton label="取消上传" icon={X} variant="secondary" onPress={() => void cancelUpload()} />
            </If>
            <SipButton label="关闭" variant="secondary" disabled={isUploading} onPress={closeModal} />
            <If when={!loginOnlyMode() && Boolean(weReadUploadAccount()?.loggedIn) && formatSupported()}>
              <SipButton
                label={() => (task()?.stage === "done" ? "重新传书" : "开始上传")}
                loadingLabel="上传中…"
                loading={isUploading}
                icon={Upload}
                variant="primary"
                onPress={() => void beginUpload()}
              />
            </If>
          </View>
        }
      >
        <If when={Boolean(targetBook())}>
          <View class="rounded-xl bg-muted border border-border px-3.5 py-2.5 gap-0.5">
            <Text class="text-[13px] font-semibold text-foreground line-clamp-1">
              《{targetBook()?.title}》
            </Text>
            <Text class="text-[11.5px] text-muted-foreground">
              格式：{(targetBook()?.format || "").toUpperCase()} · {formatBytes(targetBook()?.fileSize || 0)}
            </Text>
          </View>
        </If>

        <Text class="text-[11.5px] leading-[17px] text-muted-foreground">
          通过个人微信扫码使用微信读书网页版传书（支持 EPUB / PDF / MOBI / AZW3 / TXT，TXT 上限 20 MB，其余上限 300 MB）。与官方划线同步相互独立，不会影响已有笔记。
        </Text>

        <If when={!formatSupported()}>
          <View class="rounded-xl bg-[#FEF2F2] dark:bg-[#2E1A1A] px-3.5 py-2.5">
            <Text class="text-[12px] text-[#B91C1C] dark:text-[#F87171]">
              当前格式暂不支持微信读书网页传书，仅支持 EPUB、PDF、MOBI、AZW3、TXT。
            </Text>
          </View>
        </If>

        <If when={Boolean(weReadUploadAccount()?.loggedIn)}>
          <View class="flex-row items-center justify-between rounded-xl border border-border bg-card px-3.5 py-2.5">
            <View class="flex-row items-center gap-2 min-w-0 flex-1">
              <Ico icon={Check} size={14} class="text-[#15803D] dark:text-[#6BCB8B]" />
              <Text class="text-[12.5px] text-foreground line-clamp-1">
                已登录：{weReadUploadAccount()?.name || weReadUploadAccount()?.vid}
              </Text>
            </View>
            <SipButton
              label="退出"
              size="xs"
              variant="ghost"
              disabled={isUploading}
              onPress={async () => {
                await sipApi.wereadUploadLogout();
                weReadUploadAccount.set({ loggedIn: false, vid: "", name: "" });
                void startQr(!loginOnlyMode());
              }}
            />
          </View>
        </If>

        <If when={!weReadUploadAccount()?.loggedIn}>
          <View class="items-center gap-3 rounded-xl border border-border bg-card p-4">
            <If when={qrLoading()}>
              <View class="items-center justify-center gap-2" style={{ width: 196, height: 196 }}>
                <SipSpinner size={20} />
                <Text class="text-[12px] text-muted-foreground">正在获取登录二维码…</Text>
              </View>
            </If>
            <If when={!qrLoading() && Boolean(qrDataUrl())}>
              <View class="rounded-lg bg-white p-2 border border-border">
                <Image src={qrDataUrl()} style={{ width: 180, height: 180 }} class="object-contain" />
              </View>
            </If>
            <If when={qrStatus() === "waiting"}>
              <Text class="text-[12px] text-muted-foreground">
                请使用微信扫一扫确认登录{resumeUploadAfterLogin() ? "（登录后自动继续传书）" : ""}
              </Text>
            </If>
            <If when={qrStatus() === "need_otp" || qrStatus() === "otp_mismatch"}>
              <View class="w-full gap-2">
                <Text class="text-[12px] text-foreground text-center">
                  {qrStatus() === "otp_mismatch" ? "验证码不正确，请重新输入" : "请在下方输入微信读书显示的验证码"}
                </Text>
                <View class="flex-row items-center gap-2">
                  <View class="flex-1">
                    <Input
                      value={otpInput()}
                      onChange={(e) => otpInput.set(e.value)}
                      onSubmit={() => void submitOtp()}
                      placeholder="输入验证码"
                      class="h-8 rounded-lg border border-border bg-sidebar px-3 text-[12.5px] text-foreground"
                    />
                  </View>
                  <SipButton
                    label="验证"
                    size="sm"
                    variant="primary"
                    loading={otpSubmitting}
                    onPress={() => void submitOtp()}
                  />
                </View>
              </View>
            </If>
            <If when={qrStatus() === "expired" || qrStatus() === "declined" || qrStatus() === "error"}>
              <SipButton
                label={qrStatus() === "declined" ? "已取消，点击刷新二维码" : "刷新二维码"}
                icon={RefreshCw}
                size="sm"
                variant="secondary"
                onPress={() => void startQr(!loginOnlyMode())}
              />
            </If>
          </View>
        </If>

        <If when={Boolean(task())}>
          <View class="rounded-xl bg-muted border border-border p-3 gap-2">
            <View class="flex-row items-center justify-between">
              <Text class="text-[12px] font-medium text-foreground">
                {(() => {
                  const st = task()?.stage;
                  if (st === "prepare") return "正在获取上传凭据…";
                  if (st === "upload") return `正在上传 ${percent()}%（${formatBytes(task()?.sent || 0)} / ${formatBytes(task()?.total || 0)}）`;
                  if (st === "process") return `微信读书正在解析入库（${task()?.attempt || 1}/${task()?.attempts || 90}）…`;
                  if (st === "done") return "已完成传书";
                  if (st === "cancelled") return "已取消";
                  return "上传中断";
                })()}
              </Text>
              <Text class="text-[11.5px] text-muted-foreground">{percent()}%</Text>
            </View>
            <View class="h-1.5 rounded-full bg-border overflow-hidden">
              <View
                class="h-full rounded-full bg-sip-dot"
                style={{ width: `${percent()}%` }}
              />
            </View>
          </View>
        </If>

        <If when={Boolean(statusMsg())}>
          <Text
            class={
              statusTone() === "ok"
                ? "text-[12px] text-[#15803D] dark:text-[#6BCB8B]"
                : "text-[12px] text-[#B91C1C] dark:text-[#F87171]"
            }
          >
            {statusMsg()}
          </Text>
        </If>
      </SipDialog>
    </If>
  );
}
