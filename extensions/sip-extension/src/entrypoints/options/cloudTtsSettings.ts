/**
 * [INPUT]: cloudTts 的预设与试听接口，cloudTtsStore 的独立配置，设置页默认语速。
 * [OUTPUT]: 选择朗读服务，试听未保存的音色，按服务保存、启用或删除配置。
 * [POS]: 设置页独立对话框。主界面刷新不丢失输入，密钥不进入通用偏好或导出文件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { escapeHtml as esc } from "../../lib/companionPresentation.ts";
import { clipUrl } from "../../lib/voiceClient.ts";
import { customEndpoint, presets, synthesize, validateProfile, type CloudProfile } from "../../lib/cloudTts.ts";
import { readTtsState, type TtsState } from "../../lib/cloudTtsStore.ts";

let state: TtsState = { active: "", revision: "", profiles: {} };
let unavailable = false;
export async function loadTtsSettings() {
  try {
    state = await readTtsState();
    unavailable = false;
  } catch { unavailable = true; }
}

export function cloudEnabled() {
  return Boolean(state.active);
}

function option(value: string, label: string, selected: boolean) {
  return `<option value="${esc(value)}" ${selected ? "selected" : ""}>${esc(label)}</option>`;
}

export function serviceRow() {
  const active = state.profiles[state.active];
  const preset = active && presets[active.id];
  const voice = active && (preset.labels?.[preset.voices.indexOf(active.voice)] || active.voice);
  const desc = unavailable ? "无法读取配置，请重新打开设置页。" : active
    ? [active.model, voice, "文字将发送至 " + new URL(active.url || preset.url).hostname].filter(Boolean).join(" · ")
    : "本机使用 Sip 桌面端。云端朗读无需连接桌面端。";
  return `<div class="item tts-service">
    <div class="item-info"><span class="item-label">朗读服务</span><span class="item-desc">${esc(desc)}</span></div>
    <div class="item-ctrl">
      <select class="select" aria-label="朗读服务" id="ttsService" ${unavailable ? "disabled" : ""}>
        ${option("", "本机 Sip", !active)}
        ${Object.keys(state.profiles).map(id => option(id, id === "custom" ? "云端 · 自定义" : "云端 · " + presets[id].name, id === state.active)).join("")}
        ${option("add", "添加云端服务…", false)}
      </select>
      <button class="btn" id="ttsConfigure" type="button" ${unavailable ? "disabled" : ""}>${active ? "编辑与试听" : "配置云端"}</button>
    </div>
  </div>`;
}

type Report = (message: string, error?: boolean) => void;
export function bindCloudTts(app: HTMLElement, rate: number, render: () => void, report: Report) {
  const picker = app.querySelector<HTMLSelectElement>("#ttsService");
  if (!picker) return;
  const save = async (update: (data: TtsState) => void) => {
    state = await readTtsState(update);
    render();
    report("朗读设置已保存");
  };
  app.querySelector<HTMLButtonElement>("#ttsConfigure")!.onclick = () => edit(state.active, rate, save);
  picker.onchange = async () => {
    const id = picker.value;
    picker.value = state.active;
    if (id === "add") {
      edit(Object.keys(presets).find(k => !state.profiles[k]) || state.active, rate, save);
      return;
    }
    try { await save(data => { data.active = id; }); }
    catch { report("保存朗读设置失败", true); }
  };
}

function edit(initial: string, rate: number, save: (update: (data: TtsState) => void) => Promise<void>) {
  const dialog = document.createElement("dialog");
  dialog.className = "opt-modal tts-dialog";
  dialog.setAttribute("aria-labelledby", "ttsTitle");
  dialog.innerHTML = `
    <div class="opt-modal-head">
      <span class="opt-modal-title" id="ttsTitle">云端朗读</span>
      <button class="btn" id="ttsClose">关闭</button>
    </div>
    <div class="opt-modal-body">
      <div class="opt-field"><label for="ttsProvider">服务商</label>
        <select class="select" id="ttsProvider">${Object.entries(presets).map(([id, p]) =>
          option(id, p.name + (state.profiles[id] ? " · 已配置" : ""), initial === id)).join("")}</select>
      </div>
      <div id="ttsFields"></div>
      <div class="item-desc">试听会发送示例句。启用后，朗读正文、双语或选文时会将文字分段发给所选服务，可能产生费用。密钥仅保存在此浏览器。</div>
      <div class="opt-status" id="ttsFeedback" role="status"></div>
    </div>
    <div class="opt-modal-foot">
      <button class="btn btn-danger" id="ttsDelete">删除配置</button>
      <span class="spacer"></span>
      <button class="btn" id="ttsPreview">试听</button>
      <button class="btn btn-pri" id="ttsSave">保存并使用</button>
    </div>`;
  document.body.append(dialog);
  const el = <T extends HTMLElement = HTMLButtonElement>(id: string) => dialog.querySelector<T>("#" + id)!;
  const provider = el<HTMLSelectElement>("ttsProvider");
  const preview = el("ttsPreview");
  const remove = el("ttsDelete");
  const feedback = (message: string, error = false) => {
    el("ttsFeedback").className = "opt-status" + (error ? " err" : "");
    el("ttsFeedback").textContent = message;
  };
  let cancel: AbortController | undefined;
  let audio: HTMLAudioElement | undefined;
  let confirming = false;
  function stop() {
    cancel?.abort();
    cancel = undefined;
    if (audio) {
      audio.pause();
      URL.revokeObjectURL(audio.src);
      audio = undefined;
    }
    preview.textContent = "试听";
  }
  function reset() {
    stop();
    confirming = false;
    remove.textContent = "删除配置";
    feedback("");
  }
  function fields() {
    reset();
    const id = provider.value;
    const preset = presets[id];
    const saved = state.profiles[id];
    const choice = (name: string, title: string, items: string[], current: string, labels?: string[]) =>
      `<div class="opt-field"><label for="${name}">${title}</label>
        <select class="select" id="${name}">${items.map((v, i) => option(v, labels?.[i] || v, current === v)).join("")}
          ${option("", "自定义…", !items.includes(current))}</select>
        <input class="input" id="${name}Other" aria-label="自定义${title}" placeholder="输入${title}" maxlength="160"
          value="${items.includes(current) ? "" : esc(current)}" ${items.includes(current) ? "hidden" : ""}>
      </div>`;
    el("ttsFields").innerHTML = `
      ${id === "custom" ? `<div class="opt-field"><label for="ttsUrl">接口地址</label>
        <input class="input" id="ttsUrl" value="${esc(saved?.url || "")}" placeholder="https://example.com/v1">
        <span class="opt-hint">使用 OpenAI /audio/speech 接口。更换地址后请重新填写密钥。</span></div>` : ""}
      <div class="opt-field"><label for="ttsKey">API Key${id === "custom" ? "（可选）" : ""}</label>
        <input id="ttsKey" class="input" type="password" autocomplete="new-password" placeholder="${saved?.key ? "已保存，留空保留原密钥" : "填写此服务的 API Key"}">
      </div>
      ${preset.models.length ? choice("ttsModel", id === "doubao" ? "资源 ID" : "朗读模型", preset.models, saved?.model || preset.models[0]) : ""}
      ${choice("ttsVoice", "朗读音色", preset.voices, saved?.voice || preset.voices[0], preset.labels)}`;
    remove.hidden = !saved;
    for (const select of el("ttsFields").querySelectorAll("select")) {
      select.onchange = () => {
        const input = el<HTMLInputElement>(select.id + "Other");
        input.hidden = Boolean(select.value);
        if (!input.hidden) input.focus();
      };
    }
    if (id === "custom") el("ttsUrl").oninput = () => {
      el<HTMLInputElement>("ttsKey").value = "";
      el<HTMLInputElement>("ttsKey").placeholder = "新接口如需密钥，请重新填写";
    };
  }
  function draft(): CloudProfile {
    const id = provider.value;
    const saved = state.profiles[id];
    const value = (name: string) => el<HTMLInputElement>(name)?.value.trim() || "";
    const url = value("ttsUrl");
    const same = saved && (id !== "custom" || customEndpoint(url) === customEndpoint(saved.url));
    const key = value("ttsKey") || (same ? saved.key : "");
    return validateProfile({ id, key, url, model: value("ttsModel") || value("ttsModelOther"),
      voice: value("ttsVoice") || value("ttsVoiceOther") });
  }
  preview.onclick = async () => {
    if (cancel) return reset();
    reset();
    const controller = cancel = new AbortController();
    preview.textContent = "停止";
    feedback("正在合成示例…");
    try {
      const profile = draft();
      const sample = profile.id === "elevenlabs" || /^en[_-]/i.test(profile.voice)
        ? "Welcome to Sip. Let's read together." : "你好，欢迎使用细品。让我们一起读一段好文章。";
      const clip = await synthesize(profile, sample, controller.signal);
      if (controller.signal.aborted) return;
      audio = new Audio(clipUrl(clip));
      audio.playbackRate = rate;
      audio.onended = () => {
        if (controller.signal.aborted) return;
        stop();
        feedback("试听完成");
      };
      feedback("正在试听 · " + rate + " ×");
      await audio.play();
    } catch (error) {
      if (controller.signal.aborted) return;
      stop();
      feedback(error instanceof Error ? error.message : "试听失败", true);
    }
  };
  async function commit(deleting: boolean) {
    stop();
    const id = provider.value;
    const saveButton = el("ttsSave");
    saveButton.disabled = remove.disabled = provider.disabled = true;
    try {
      const profile = deleting ? undefined : draft();
      await save(data => {
        if (profile) {
          data.profiles[id] = profile;
          data.active = id;
        } else {
          delete data.profiles[id];
          if (data.active === id) data.active = "";
        }
      });
      dialog.close();
    } catch (error) {
      feedback(error instanceof Error ? error.message : "保存失败", true);
    } finally {
      saveButton.disabled = remove.disabled = provider.disabled = false;
    }
  }
  remove.onclick = () => {
    if (confirming) return void commit(true);
    reset();
    confirming = true;
    remove.textContent = "确认删除";
  };
  el("ttsSave").onclick = () => void commit(false);
  el("ttsClose").onclick = () => dialog.close();
  const close = () => dialog.close();
  dialog.onclose = () => {
    stop();
    window.removeEventListener("hashchange", close);
    dialog.remove();
  };
  window.addEventListener("hashchange", close);
  provider.onchange = fields;
  dialog.oninput = reset;
  fields();
  dialog.showModal();
}
