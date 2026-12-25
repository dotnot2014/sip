/**
 * [INPUT]: desktopFiles 提供本机路径或文件操作文案。SIP_ACCENT 提供品牌橙。depends on nsh primitives (AudioPlayer, cleanup, effect, signal, Text, View), Input from "nsh/base", sipApi, appStore::notify, Icons, SipButton, SIP_BACKDROP
 * [OUTPUT]: 从本地选择音频文件并关联当前书籍。exports BookReadAlongBar supporting both native EPUB3 Media Overlays (SMIL word/sentence highlight) and local audiobook attachment with SRT/VTT/LRC cue preview & proportional page sync
 * [POS]: Modular Read-Along audio-text synchronization bar mounted inside BookReaderWorkspace
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { toFileUrl } from "../utils/desktopFiles";
import { sipButtonTransition, sipIconPressStyle, sipPressStyle } from "../utils/motion";
import { SIP_ACCENT } from "../utils/tokens";
import { AudioPlayer, cleanup, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import type { BookAudioState } from "../types";
import { SIP_BACKDROP } from "../utils/tokens";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  Headphones,
  Ico,
  Link2,
  Music,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Trash2,
  X,
} from "./Icons";
import { SipButton } from "./SipButton";

const RATES = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

function formatAudioClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export interface BookReadAlongBarProps {
  bookId: () => string;
  bookTitle: () => string;
  open: () => boolean;
  onClose: () => void;
  smilAvailable: () => boolean;
  smilPlaying: () => boolean;
  smilRate: () => number;
  smilError: () => string | null;
  onSmilCommand: (cmd: { type: string; rate?: number }) => void;
  audioState: () => BookAudioState | null;
  onAudioStateChange: (next: BookAudioState) => void;
  currentFraction: () => number;
  onSyncBookToFraction: (fraction: number) => void;
}

export function BookReadAlongBar(props: BookReadAlongBarProps) {
  let player: AudioPlayer | null = null;
  let loadedSrc = "";
  let lastSyncedBookFrac = -1;

  const playing = signal(false);
  const position = signal(0);
  const duration = signal(0);
  const rate = signal(1.0);
  const followPages = signal(true);
  const attachInput = signal("");
  const attaching = signal(false);
  const audioError = signal<string | null>(null);

  function disposePlayer() {
    if (player) {
      try {
        player.pause();
        player.dispose();
      } catch {
        // Ignore teardown error
      }
      player = null;
    }
    loadedSrc = "";
    playing.set(false);
  }

  cleanup(() => {
    disposePlayer();
  });

  // Dispose player when book switches or audio changes
  effect(() => {
    const st = props.audioState();
    const src = st?.attached && st.audioPath ? toFileUrl(st.audioPath) : "";
    if (src !== loadedSrc) {
      disposePlayer();
      position.set(0);
      duration.set(0);
      audioError.set(null);
      lastSyncedBookFrac = -1;
    }
  });

  function ensurePlayer(): AudioPlayer | null {
    const st = props.audioState();
    if (!st?.attached || !st.audioPath) return null;
    const src = toFileUrl(st.audioPath);
    if (player && loadedSrc === src) return player;
    disposePlayer();
    const p = new AudioPlayer(src, { rate: rate() });
    player = p;
    loadedSrc = src;
    p.on("load", (info) => {
      if (Number.isFinite(info.duration) && info.duration > 0) {
        duration.set(info.duration);
      }
    });
    p.on("progress", (prog) => {
      const cur = prog.currentTime || 0;
      position.set(cur);
      if (Number.isFinite(prog.duration) && prog.duration > 0) {
        duration.set(prog.duration);
        if (followPages() && playing()) {
          const frac = Math.max(0, Math.min(0.995, cur / prog.duration));
          if (Math.abs(frac - lastSyncedBookFrac) >= 0.015) {
            lastSyncedBookFrac = frac;
            props.onSyncBookToFraction(frac);
          }
        }
      }
    });
    p.on("end", () => {
      playing.set(false);
    });
    p.on("error", (err) => {
      playing.set(false);
      audioError.set(`音频播放失败：${err.code}`);
    });
    return p;
  }

  async function toggleLocalAudio() {
    audioError.set(null);
    const p = ensurePlayer();
    if (!p) return;
    if (playing()) {
      p.pause();
      playing.set(false);
    } else {
      try {
        await p.play();
        playing.set(true);
      } catch (e) {
        audioError.set(`无法播放：${String(e)}`);
      }
    }
  }

  function seekDelta(deltaSec: number) {
    const p = ensurePlayer();
    if (!p) return;
    const dur = duration();
    const next = Math.max(0, dur > 0 ? Math.min(dur - 0.5, position() + deltaSec) : position() + deltaSec);
    p.seek(next);
    position.set(next);
  }

  function syncAudioToReadingPosition() {
    const p = ensurePlayer();
    const dur = duration();
    if (!p || dur <= 0) {
      notify("请先点击播放以加载音频总时长");
      return;
    }
    const target = Math.max(0, Math.min(dur - 1, props.currentFraction() * dur));
    p.seek(target);
    position.set(target);
    lastSyncedBookFrac = props.currentFraction();
    notify(`已同步音频至当前阅读位置（${formatAudioClock(target)}）`);
  }

  function cycleRate() {
    const cur = props.smilAvailable() ? props.smilRate() : rate();
    const idx = RATES.findIndex((r) => Math.abs(r - cur) < 0.05);
    const next = RATES[(idx + 1) % RATES.length];
    if (props.smilAvailable()) {
      props.onSmilCommand({ type: "mediaOverlaySetRate", rate: next });
    } else {
      rate.set(next);
      if (player) {
        try {
          player.rate = next;
        } catch {}
      }
    }
  }

  const activeCueText = () => {
    const cues = props.audioState()?.cues ?? [];
    if (!cues.length) return "";
    const pos = position();
    const hit = cues.find((c) => pos >= c.startSec && pos <= c.endSec);
    return hit?.text ?? "";
  };

  async function handleAttachAudio() {
    const bid = props.bookId();
    const p = attachInput().trim();
    if (!bid || !p) return;
    attaching.set(true);
    audioError.set(null);
    try {
      const next = await sipApi.attachBookAudio(bid, p);
      props.onAudioStateChange(next);
      attachInput.set("");
      notify(
        `已关联有声书：${next.fileName}${next.cueFile ? `（已自动加载时间轴 ${next.cueFile}）` : ""}`
      );
    } catch (e) {
      audioError.set(String(e));
    } finally {
      attaching.set(false);
    }
  }

  async function handlePickAudioFile() {
    if (attaching()) return;
    audioError.set(null);
    try {
      const res = await sipApi.pickLocalMediaFiles(false);
      const picked = res.paths?.[0]?.trim();
      if (!picked) return;
      attachInput.set(picked);
      await handleAttachAudio();
    } catch (e) {
      audioError.set(String(e));
    }
  }

  async function handleDetachAudio() {
    const bid = props.bookId();
    if (!bid) return;
    disposePlayer();
    const next = await sipApi.detachBookAudio(bid);
    props.onAudioStateChange(next);
    notify("已解除有声书关联");
  }

  return (
    <If when={props.open()}>
      <View
        macos={SIP_BACKDROP.hud}
        class="px-4 py-2 border-b border-border bg-sidebar/95 gap-2"
      >
        {/* Mode A: Native EPUB3 SMIL Media Overlays */}
        <If when={props.smilAvailable()}>
          <View class="flex-row items-center justify-between gap-3">
            <View class="flex-row items-center gap-2">
              <View class="rounded-lg bg-[#E96F1A]/12 px-2.5 h-8 flex-row items-center gap-1.5">
                <Ico icon={Headphones} size={13} class={SIP_ACCENT.icon} />
                <Text class="text-[12px] font-semibold text-sip-accent">EPUB3 视听同步 · SMIL</Text>
              </View>

              <View
                onPress={() => props.onSmilCommand({ type: "mediaOverlayPrev" })}
                role="button"
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="h-8 w-8 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent"
              >
                <Ico icon={ChevronLeft} size={14} class="text-foreground" />
              </View>

              <View
                onPress={() =>
                  props.onSmilCommand({
                    type: props.smilPlaying() ? "mediaOverlayPause" : "mediaOverlayStart",
                    rate: props.smilRate(),
                  })
                }
                role="button"
                activeStyle={sipPressStyle(false, 0.96)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="h-8 px-3 rounded-lg bg-primary hover:opacity-90 flex-row items-center gap-1.5"
              >
                <Ico
                  icon={props.smilPlaying() ? Pause : Play}
                  size={13}
                  class="text-primary-foreground"
                />
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {props.smilPlaying() ? "暂停" : "开始跟读"}
                </Text>
              </View>

              <View
                onPress={() => props.onSmilCommand({ type: "mediaOverlayNext" })}
                role="button"
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="h-8 w-8 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent"
              >
                <Ico icon={ChevronRight} size={14} class="text-foreground" />
              </View>

              <View
                onPress={cycleRate}
                role="button"
                activeStyle={sipPressStyle(false, 0.95)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="h-8 px-2.5 rounded-lg border border-border bg-card hover:bg-accent items-center justify-center"
              >
                <Text class="text-[12px] font-medium text-foreground">
                  {props.smilRate().toFixed(2).replace(/\.00$/, "")}x
                </Text>
              </View>
            </View>

            <View class="flex-row items-center gap-2 flex-1 justify-end min-w-0">
              <If when={Boolean(props.smilError())}>
                <Text class="text-[11.5px] text-[#B91C1C] line-clamp-1">{props.smilError()}</Text>
              </If>
              <If when={!props.smilError()}>
                <Text class="text-[11.5px] text-muted-foreground line-clamp-1">
                  原声逐词高亮跟随 · 自动翻页
                </Text>
              </If>
              <View
                onPress={() => {
                  props.onSmilCommand({ type: "mediaOverlayStop" });
                  props.onClose();
                }}
                role="button"
                activeStyle={sipIconPressStyle(false)}
                style={{ cursor: "pointer", ...sipButtonTransition() }}
                class="h-8 w-8 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
              >
                <Ico icon={X} size={14} class="text-muted-foreground" />
              </View>
            </View>
          </View>
        </If>

        {/* Mode B: Local Audiobook Attachment (Read-Along Link) */}
        <If when={!props.smilAvailable()}>
          <If
            when={Boolean(props.audioState()?.attached)}
            else={
              <View class="flex-row items-center gap-2">
                <Ico icon={Music} size={14} class={SIP_ACCENT.icon} />
                <Text class="text-[12px] font-medium text-foreground">
                  关联本地有声书
                </Text>
                <View class="flex-1">
                  <Input
                    value={attachInput()}
                    onChange={(e) => {
                      const v = e.value;
                      attachInput.set(v);
                    }}
                    onSubmit={() => void handleAttachAudio()}
                    placeholder="选择或粘贴本地音频路径（自动对齐同目录字幕）"
                    class="h-8 rounded-lg border border-border bg-card px-2.5 text-[12px] text-foreground"
                  />
                </View>
                <SipButton
                  label="选择音频…"
                  icon={FolderOpen}
                  size="sm"
                  variant="secondary"
                  disabled={() => attaching()}
                  onPress={() => void handlePickAudioFile()}
                />
                <SipButton
                  label="关联播放"
                  loading={() => attaching()}
                  icon={Link2}
                  size="sm"
                  variant="primary"
                  onPress={() => void handleAttachAudio()}
                />
                <View
                  onPress={props.onClose}
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-8 w-8 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Ico icon={X} size={14} class="text-muted-foreground" />
                </View>
              </View>
            }
          >
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-row items-center gap-1.5">
                <View
                  onPress={() => seekDelta(-15)}
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-8 w-8 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent"
                >
                  <Ico icon={SkipBack} size={13} class="text-foreground" />
                </View>

                <View
                  onPress={() => void toggleLocalAudio()}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-8 px-3 rounded-lg bg-primary hover:opacity-90 flex-row items-center gap-1.5"
                >
                  <Ico
                    icon={playing() ? Pause : Play}
                    size={13}
                    class="text-primary-foreground"
                  />
                  <Text class="text-[12px] font-medium text-primary-foreground">
                    {playing() ? "暂停" : "有声伴读"}
                  </Text>
                </View>

                <View
                  onPress={() => seekDelta(15)}
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-8 w-8 rounded-lg border border-border bg-card items-center justify-center hover:bg-accent"
                >
                  <Ico icon={SkipForward} size={13} class="text-foreground" />
                </View>

                <View
                  onPress={cycleRate}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.95)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-8 px-2 rounded-lg border border-border bg-card hover:bg-accent items-center justify-center"
                >
                  <Text class="text-[11.5px] font-medium text-foreground">
                    {rate().toFixed(2).replace(/\.00$/, "")}x
                  </Text>
                </View>

                <Text class="text-[11.5px] font-medium text-[#6E6A63] dark:text-muted-foreground pl-1">
                  {formatAudioClock(position())} / {formatAudioClock(duration())}
                </Text>
              </View>

              <View class="flex-1 min-w-0 flex-row items-center justify-end gap-2">
                <Text class="text-[11.5px] text-muted-foreground line-clamp-1 flex-1 min-w-0">
                  {activeCueText() || props.audioState()?.fileName || ""}
                </Text>

                <View
                  onPress={() => followPages.update((v) => !v)}
                  role="button"
                  activeStyle={sipPressStyle(false, 0.96)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="flex-row items-center gap-1 rounded-md px-2 h-7 border border-border bg-card hover:bg-accent"
                >
                  <If when={followPages()}>
                    <Ico icon={Check} size={11} class={SIP_ACCENT.icon} />
                  </If>
                  <Text class="text-[11px] text-muted-foreground">自动翻页</Text>
                </View>

                <SipButton
                  label="对齐当前页"
                  size="xs"
                  variant="secondary"
                  onPress={syncAudioToReadingPosition}
                />

                <View
                  onPress={() => void handleDetachAudio()}
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-7 w-7 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Ico icon={Trash2} size={13} class="text-muted-foreground" />
                </View>

                <View
                  onPress={() => {
                    if (player) player.pause();
                    playing.set(false);
                    props.onClose();
                  }}
                  role="button"
                  activeStyle={sipIconPressStyle(false)}
                  style={{ cursor: "pointer", ...sipButtonTransition() }}
                  class="h-7 w-7 rounded-lg items-center justify-center hover:bg-black/5 dark:hover:bg-white/10"
                >
                  <Ico icon={X} size={14} class="text-muted-foreground" />
                </View>
              </View>
            </View>
          </If>

          <If when={Boolean(audioError())}>
            <Text class="text-[11.5px] text-[#B91C1C]">{audioError()}</Text>
          </If>
        </If>
      </View>
    </If>
  );
}
