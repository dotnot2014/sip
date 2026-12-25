/**
 * [INPUT]: 每个测试窗口用 Storage 选择模拟引擎。测试按钮决定迟到回执的返回时机。
 * [OUTPUT]: 拦截五个录音接口。deliverVoiceReply 放行本次录音或转写。取消后仍可验收旧回执。
 * [POS]: AssistantStudy 的听写夹具。禁止请求真实麦克风或云服务。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { Storage } from "nsh";
import { sipApi } from "../src/api/client";

// -- 人工放行模拟回执。慢速原生窗口也能在回执前完成编辑、取消或切篇。 --
let pendingReply: (() => void) | undefined;
async function waitForDelivery(token: string) {
  await new Promise<void>(resolve => { pendingReply = resolve; });
  await Storage.setItem("voice.delivered", token);
}

export function deliverVoiceReply() {
  const deliver = pendingReply;
  if (!deliver) throw new Error("没有待返回的听写结果");
  pendingReply = undefined;
  deliver();
}

let count = 0;
sipApi.voiceStatus = async () => {
  const mode = await Storage.getItem("voice.mode");
  if (mode === "none") return { kind: "none" };
  if (mode === "cloud") return { kind: "cloud", id: "test-asr", name: "Test ASR" };
  return { kind: "local", id: "local-fixture" };
};
sipApi.voiceStart = async (token, kind) => {
  await Storage.setItem("voice.source", kind);
  await Storage.setItem("voice.token", token);
  const mode = await Storage.getItem("voice.mode");
  if (mode === "denied") throw new Error("VOICE_PERMISSION");
  if (mode === "late-open") await waitForDelivery(token);
  return { ok: true };
};
sipApi.voiceLevel = async () => ({
  level: [0.06, 0.55, 0.27, 0.12, 0.04, 0.13, 0.79][count++ % 7]!,
  complete: await Storage.getItem("voice.mode") === "limit",
});
sipApi.voiceFinish = async token => {
  await Storage.setItem("voice.finished", token);
  const mode = await Storage.getItem("voice.mode");
  if (mode === "late") await waitForDelivery(token);
  if (mode === "failed") throw new Error("VOICE_TRANSCRIPTION");
  return { text: mode === "empty" ? "" : (await Storage.getItem("voice.words")) ?? "主动复述" };
};
sipApi.voiceCancel = async token => {
  await Storage.setItem("voice.cancelled", token);
  return { ok: true };
};
