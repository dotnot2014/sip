/**
 * [INPUT]: 桌面端语音清单与扩展偏好。
 * [OUTPUT]: 按需展示安装状态。下载必须由用户在扩展页确认。
 * [POS]: 工具栏的本机语音分组。播放与任务由来源页接管。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { voice, preferred, type Catalog } from "./voiceClient.ts";
import { loadSettings, sendBgMessage } from "./storage.ts";
import type { ExtSettings } from "./types.ts";

export const voiceGroup = `
  <details name="preferences" id="voice">
    <summary>本机语音<span>生成字幕 · 朗读 · 听写</span></summary>
    <div class="voice-box">
      <div class="voice-actions">
        <button data-voice-action="media">视频转字幕</button>
        <button data-voice-action="read">朗读正文</button>
        <button data-voice-action="selection">朗读选文</button>
        <button data-voice-action="both">双语朗读</button>
      </div>
      <a href="popup.html?files" target="_blank" rel="noopener">打开本地音视频文件</a>
      <div id="voice-options"></div>
      <div class="row-desc" role="status" id="voice-note"></div>
    </div>
  </details>`;

export function bindVoiceSettings(group: HTMLDetailsElement, send: (action: string) => Promise<boolean>) {
  const note = group.querySelector<HTMLElement>("#voice-note")!;
  const options = group.querySelector<HTMLElement>("#voice-options")!;
  let poll = 0;
  let generation = 0;
  const problem = (e: unknown) => {
    note.textContent = e instanceof Error ? e.message : "请检查 Sip 连接";
  };
  group.querySelectorAll<HTMLButtonElement>("[data-voice-action]").forEach((btn) => {
    btn.onclick = async () => {
      if (await send(btn.dataset.voiceAction!)) window.close();
      else note.textContent = "请刷新原网页，确认已在此网站启用 Sip";
    };
  });
  async function save(patch: Partial<ExtSettings>) {
    const response = await sendBgMessage<{ ok: boolean; error?: string }>({ type: "SIP_SAVE_SETTINGS", patch });
    if (!response.ok) throw new Error(response.error || "设置未保存");
    await refresh();
  }
  function select(title: string, key: keyof ExtSettings, current: string, values: string[][]) {
    const label = document.createElement("label");
    const input = document.createElement("select");
    label.textContent = title;
    input.setAttribute("aria-label", title);
    for (const [value, name] of values) input.add(new Option(name, value, false, value === current));
    input.disabled = !values.length;
    input.onchange = () =>
      void save({ [key]: key === "voiceRate" ? Number(input.value) : input.value }).catch(problem);
    label.append(input);
    options.append(label);
  }
  function modelPicker(data: Catalog, kind: "asr" | "tts", saved?: string) {
    const list =
      kind === "asr"
        ? data.asr
        : data.tts.models.map((m) => ({
            id: m.id,
            installed: m.installed,
            name: m.id === "melo" ? "MeloTTS" : "Kokoro",
            size: Math.ceil(m.bytes / 1048576),
          }));
    const chosen = preferred(list, saved);
    const choices = list.map((m) => [m.id, m.name + (m.installed ? " · 已安装" : " · " + m.size + " MB")]);
    const item = list.find((m) => m.id === chosen);
    if (!item) choices.unshift([chosen, "请重新选择"]);
    select(kind === "asr" ? "识别" : "朗读", kind === "asr" ? "voiceAsr" : "voiceTts", chosen, choices);
    if (item && !item.installed) {
      const task = data.downloads.find((t) => t.id === (kind === "asr" ? "model:" : "local-tts:") + item.id);
      const btn = document.createElement("button");
      btn.disabled = data.downloads.some((t) => !t.done);
      btn.textContent =
        task && !task.done
          ? "安装中 " + Math.round(task.progress * 100) + "%"
          : "下载 " + item.name + " · " + item.size + " MB";
      btn.onclick = async () => {
        if (!confirm("在本机 Sip 安装 " + item.name + "？模型约 " + item.size + " MB，首次还需下载运行组件。"))
          return;
        btn.disabled = true;
        try {
          await voice("install", { model: item.id });
          await refresh();
        } catch (e) {
          btn.disabled = false;
          problem(e);
        }
      };
      options.append(btn);
      if (task?.error) note.textContent = "安装失败，请检查网络后重试。";
    }
    return chosen;
  }
  async function refresh() {
    const request = ++generation;
    clearTimeout(poll);
    if (!group.isConnected || !group.open) return;
    const settings = await loadSettings();
    if (request !== generation || !group.open) return;
    options.replaceChildren();
    select("伴读听写", "voiceInput", settings.voiceInput ?? "local", [
      ["local", "本机 Sip"],
      ["browser", "浏览器服务（可能联网）"],
    ]);
    note.textContent = "正在检查本机模型…";
    const data = await voice<Catalog>("models");
    if (request !== generation || !group.open) return;
    note.textContent = "模型与桌面端共用。视频链接由 Sip 获取，语音在本机识别。";
    modelPicker(data, "asr", settings.voiceAsr);
    if (data.tts.supported) {
      if (modelPicker(data, "tts", settings.voiceTts) === "kokoro") {
        select(
          "音色",
          "voiceSpeaker",
          settings.voiceSpeaker || "zf_001",
          ["zf_001", "zf_002", "zf_003", "zf_004", "zm_009", "zm_010", "zm_011", "zm_012"].map((id) => [
            id,
            (id.startsWith("zf") ? "女声 " : "男声 ") + id.slice(-3),
          ]),
        );
      }
      select(
        "语速",
        "voiceRate",
        String(settings.voiceRate ?? 1),
        [0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => [String(r), r + " ×"]),
      );
    } else note.textContent = "当前系统不支持本机朗读";
    if (data.downloads.some((t) => !t.done))
      poll = window.setTimeout(() => void refresh().catch(problem), 1500);
  }
  group.ontoggle = () => void refresh().catch(problem);
}
