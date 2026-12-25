/**
 * [INPUT]: voiceFixture 模拟听写。纯音频单集、播放器设置与双语字幕。音频命令只在无头测试中启用。
 * [OUTPUT]: 记录四类媒体 PDF 导出的字体。挂载实际的 MediaWorkspace，允许切换布局、延迟译文和模拟较老的偏好。
 * [POS]: AudioPlayer.test.tsx 的离线窗口。不访问真实播客或保存用户偏好。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "./voiceFixture";
import { mount, Storage } from "nsh";
import { setLocale } from "nsh/i18n";
import { Window } from "nsh/desktop";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { MediaWorkspace } from "../src/components/MediaWorkspace";
import { activeChannel, activeEpisodeDetail, selectedEpisodeId, sipSettings, unifiedSettings } from "../src/store/appStore";
import { sipApi } from "../src/api/client";
import type { EpisodeDetail, UnifiedSettings } from "../src/types";

setLocale("zh-CN");
activeChannel.set({ mode: "media", label: "音频" });
sipApi.setEpisodeProgress = async () => ({ ok: true });
sipApi.saveSettings = async patch => ({ ...unifiedSettings()!, ...patch });
sipApi.exportPdf = async (title, html, fonts) => {
  if (!html.includes("/*sip-pdf-fonts*/")) throw Error("缺少字体样式位置");
  await Storage.setItem("audio.pdf", [title,fonts.fontFamily,fonts.englishFontFamily].join("/"));
  return { path:"/tmp/in-memory.pdf" };
};
sipApi.listHighlights = async () => ({ highlights: [] });
const orig = [
  "Some of the best questions come from listening.",
  "What do we notice when we put our phones away and really listen to the person across from us?",
  "We start to hear the details.",
  "A pause can tell us a lot.",
];
const zh = ["好的问题，往往源于倾听。", "放下手机，认真听对面的人说话，我们会注意到什么？", "我们开始听见那些细节。", "一个停顿，能传达很多意思。"];
const times = [27, 33, 40, 45, 50];
async function seed() {
  const scenario = await Storage.getItem("audio.case");
  const episode = {
    id:"podcast", showId:"notes", guid:"podcast", title:"第 97 期：一场好对话，从倾听开始",
    showTitle:"声音笔记", progress:37, duration:3664, hasTranscript: scenario !== "empty", deep:true,
    notes:"听见提问背后的故事。记录一段谈话里微小的停顿，与那些一开始没有留意的细节。".repeat(scenario === "large" ? 12 : 1),
    audioUrl:scenario === "play" ? "asset:/audio-test.mp3" : undefined,
  };
  unifiedSettings.set({
    sip: {...sipSettings(), autoFetchSubtitles:false, autoTranslateSubtitles:false, autoTranslateTitles:false,
      mediaLayout: scenario === "below" ? "below" : "side", videoSubtitleOverlay:false,
      subtitleOrder: scenario === "first" ? "orig-first" : "zh-first",
      subtitleMode: scenario === "stream" ? "zh" : "bilingual",
      subtitleFontSize: scenario === "large" ? 24 : 15,
      englishFontFamily: "Georgia",
    }, subcast: { sipSubtitleFont: "PingFang SC", sipReadFont: "Noto Serif SC", sipChatFont: "Noto Sans SC" }, providers:[],
  } as unknown as UnifiedSettings);
  const data: EpisodeDetail = {
    episode, isFavorite:false, chat:[{role:"user",content:"如何倾听？"},{role:"assistant",content:"先听完对方的话。"}], study: {revision:"r1",offset: scenario === "play" ? 1 : 0},
    transcript: episode.hasTranscript ? {
      episodeId:episode.id, source:"native", language:"en",
      segments:orig.map((text,i)=>({text,start:times[i],end:times[i+1]})),
    } : null,
    zh:scenario === "stream" ? [] : zh,
    deepArticle:"# 一场好对话\n\n从一个小问题开始。", guide:"对话与倾听。",
  };
  selectedEpisodeId.set(episode.id);
  activeEpisodeDetail.set(data);
  if (scenario === "stream") setTimeout(() => activeEpisodeDetail.set({ ...data, zh }), 850);
}
void seed();
mount(() => <Window id="main" title="Sip" defaultSize={{width:1420,height:790}} titleBar={{style:"default"}}>
  <MediaWorkspace />
</Window>);
