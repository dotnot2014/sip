/**
 * [INPUT]: AudioPlayer 离线窗口、字幕时间索引和中英句对。
 * [OUTPUT]: 核对问答听写。精读、卡片和导读并存时核对四个入口的导出字体。验证换位与专注往返不重开音频。覆盖跳句、校准、断句、开关、窄窗和译文流入。
 * [POS]: 与视频播放器交互测试互补，单独验证音频播放器下方的随听字幕。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { open, test, expect } from "nsh/test";
import { audioCues, captionLines } from "../src/utils/audioCues";
import { subtitleAt } from "../src/store/playback";

const launch = (scenario = "", width = 1400, height = 780) => open("./AudioPlayer.tsx", {
  platform:"macos", locale:"zh-CN", storage:{ "audio.case": scenario }, width, height, clock:{},
});
const now = "id:audio-current";
const next = "id:audio-next";
const toggle = "id:audio-subtitle-toggle";
const zh = "放下手机，认真听对面的人说话，我们会注意到什么？";
const en = "What do we notice when we put our phones away and really listen to the person across from us?";

test("音频 · 左栏显示当前句和下一句，收起右栏仍可重听并可单独关闭字幕",async()=>{
  using app = await launch();
  await app.waitFor(now);
  await app.waitFor(next);
  expect(app.accessibility(now)?.label).toContain(zh+" "+en);
  expect(app.accessibility(next)?.label).toContain("00:40 我们开始听见那些细节。");
  expect(app.shows("id:subtitle-line-1")).toBe(true);
  expect(app.accessibility(toggle)?.selected).toBe(true);
  await app.press("label:收起伴读栏");
  expect(app.shows("id:media-companion")).toBe(false);
  await app.press(next);
  expect(app.accessibility(now)?.label).toContain("00:40");
  await app.press(toggle);
  expect(app.shows(now)).toBe(false);
  expect(app.accessibility(toggle)?.selected).toBe(false);
  await app.press(toggle);
  await app.waitFor(now);
  expect(app.accessibility(now)?.label).toContain("00:40");
});

test("音频 · 重听、跳句和右栏时间戳共用实际播放器与校准时间",async()=>{
  using app = await launch("play");
  await app.waitFor(now);
  expect(app.accessibility(now)?.label).toContain("00:34");
  await app.press(now);
  await app.press(next);
  await app.wait(40);
  expect(app.audio().filter(a=>a.command==="open").length).toBe(1);
  const seeks=()=>app.audio().filter(a=>a.command==="seek").map(a=>a.position);
  expect(seeks().includes(34)).toBe(true);
  expect(seeks().at(-1)).toBe(41);
  expect(app.accessibility(now)?.label).toContain("00:41");
  await app.press("id:subtitle-line-1");
  expect(seeks().at(-1)).toBe(34);
  expect(app.accessibility(now)?.label).toContain(zh);
});

test("音频 · 伴读换位和专注往返保留双语当前句，同一播放器继续跳句", async () => {
  using app = await launch("play");
  await app.waitFor(now);
  await app.press(now);
  await app.press("id:media-swap");
  await app.wait(230);
  expect(app.layout(now)!.x).toBeGreaterThan(app.layout("id:media-companion")!.x);
  expect(app.accessibility(now)?.label).toContain(zh + " " + en);
  await app.press("id:media-focus");
  await app.waitFor("id:media-focus-bar");
  await app.press("id:media-focus");
  await app.waitFor(now);
  await app.wait(230);
  expect(app.layout(now)?.clipped).toBe(false);
  expect(app.accessibility(now)?.label).toContain("00:34");
  await app.press(next);
  await app.wait(40);
  expect(app.audio().filter(a => a.command === "open").length).toBe(1);
  expect(app.audio().filter(a => a.command === "seek").at(-1)?.position).toBe(41);
  expect(app.accessibility(now)?.label).toContain("00:41");
});

test("音频 · 译文到达前读原文，中文模式原位替换且不重复",async()=>{
  using app=await launch("stream");
  await app.waitFor(now);
  expect(app.accessibility(now)?.label).toContain(en);
  await app.wait(1000);
  expect(app.accessibility(now)?.label).toContain(zh);
  expect(app.shows("id:audio-current-secondary")).toBe(false);
});

test("音频 · 窄窗和大字号可读，展开简介不挡控件，开关与排版菜单同步",async()=>{
  using app=await launch("large",746,590);
  await app.waitFor(now);
  await app.wait(60);
  expect(app.accessibility(now)?.label).toContain(zh+" "+en);
  for (const id of [now,toggle,"id:media-rate","id:media-play-toggle","id:media-episode-notes"]) {
    expect(app.layout(id)?.clipped).toBe(false);
  }
  await app.press("id:media-episode-notes");
  await app.wait(120);
  expect(app.layout(now)?.clipped).toBe(false);
  expect(app.shows(next)).toBe(false);
  expect(app.layout("id:audio-current-secondary")?.clipped).toBe(false);
  await app.press("label:伴读排版设置");
  await app.waitFor("id:settings-player-subtitles");
  await app.waitFor("id:settings-player-subtitles-next");
  await app.press("id:settings-player-subtitles-next");
  expect(app.accessibility("id:settings-player-subtitles-next")?.selected).toBe(false);
  await app.press("id:settings-player-subtitles");
  expect(app.accessibility("id:settings-player-subtitles")?.selected).toBe(false);
});

test("音频 · 可在排版菜单单独关闭下一句预读，仅保留当前句", async () => {
  using app = await launch();
  await app.waitFor(now);
  await app.waitFor(next);
  await app.press("label:伴读排版设置");
  await app.waitFor("id:settings-player-subtitles-next");
  expect(app.accessibility("id:settings-player-subtitles-next")?.selected).toBe(true);
  await app.press("id:settings-player-subtitles-next");
  await app.wait(60);
  expect(app.accessibility("id:settings-player-subtitles-next")?.selected).toBe(false);
  expect(app.shows(now)).toBe(true);
  expect(app.shows(next)).toBe(false);
  await app.press("id:settings-player-subtitles-next");
  await app.waitFor(next);
  expect(app.shows(next)).toBe(true);
});

test("音频 · 原文优先、上播下字幕和无转写节目互不重复",async()=>{
  using a=await launch("first");
  await a.waitFor(now);
  expect(a.accessibility(now)?.label).toContain(en+" "+zh);
  using b=await launch("below");
  await b.waitFor("id:subtitle-line-1");
  expect(b.shows(now)).toBe(false);
  expect(b.shows(toggle)).toBe(false);
  using c=await launch("empty");
  await c.waitFor("id:media-play-toggle");
  expect(c.shows("id:audio-subtitles")).toBe(false);
  expect(c.shows(toggle)).toBe(false);
});

test("音频 · 句界不滞后，单词校准一次，双语句对同时推进",()=>{
  const lines=[{start:1,end:2},{start:2,end:3},{start:3.2,end:4}];
  const find=subtitleAt(lines);
  expect([find(2),find(3.1),find(3.2),find(4.4)]).toEqual([1,1,2,-1]);
  const cues=audioCues({start:11,end:20,text:"Wait. Listen.",words:[
    {s:9,e:10,w:"Wait."},{s:14,e:17,w:"Listen."},
  ]},"等等。听。",{revision:"offset",offset:2},false);
  expect(cues.map(c=>c.start)).toEqual([11,16]);
  const plain=audioCues({start:11,end:20,text:"Wait. Listen."},undefined,undefined,true);
  expect(plain.map(c=>c.orig)).toEqual(["Wait.","Listen."]);
  expect(audioCues({start:33,end:40,text:en},zh,undefined,true)).toEqual([{orig:en,zh,start:33}]);
  expect(captionLines(cues[1],"bilingual",true)).toEqual(["听。","Listen."]);
  expect(captionLines(cues[0],"en",true)).toEqual(["Wait."]);
  expect(captionLines(audioCues({start:0,end:2,text:"你好。"},"你好",undefined,false)[0],"bilingual",true)).toEqual(["你好。"]);
});

test("媒体 PDF · 精读、导读、问答、字幕按各自偏好传递字体",async()=>{
  using app=await launch("pdf");
  await app.waitFor(now);
  const check = async (content:string, fonts:string)=>{
    await app.waitUntil(()=>Boolean(app.storage()["audio.pdf"]?.includes(content)));
    expect(app.storage()["audio.pdf"]).toContain("/"+fonts);
  };
  await app.press("label:精读");
  await app.waitFor("text:PDF");
  await app.press("text:PDF");
  await check("精读","Noto Serif SC/");
  await app.press("id:media-tab-menu");
  await app.press("id:media-option-guide");
  await app.press("id:popup-dismiss");
  for (const id of ["deep","cards","guide"]) expect(app.shows("id:media-tab-"+id)).toBe(true);
  await app.press("id:media-tab-guide");
  await app.waitFor("text:PDF");
  await app.press("text:PDF");
  await check("导读","Noto Serif SC/");
  await app.press("label:问答");
  await app.waitFor("id:ai-voice-mic");
  await app.press("id:ai-voice-mic");
  await app.waitFor("id:ai-voice-recording");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.value("id:ai-composer-input") === "主动复述");
  await app.waitFor("id:ai-composer-tools");
  await app.press("id:ai-composer-tools");
  await app.press("text:导出对话为 PDF");
  await check("问答","Noto Sans SC/");
  await app.press("label:字幕");
  await app.waitFor("id:sub-chapters");
  await app.press("id:sub-chapters");
  await app.press("id:study-导出");
  await app.press("id:study-format-pdf");
  await app.press("id:study-export");
  await check("字幕","PingFang SC/Georgia");
});
