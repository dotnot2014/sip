/**
 * [INPUT]: 挂载真实的 GlobalMiniPlayer 并提供离线播客详情与音频控制按钮。
 * [OUTPUT]: 支持测试时间戳原地起播、同集二次跳转不重开、速度切换、关闭销毁以及与早报/朗读互斥。
 * [POS]: GlobalMiniPlayer.test.tsx 的离线测试窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Text, View } from "nsh";
import { setLocale } from "nsh/i18n";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { sipSettings, unifiedSettings } from "../src/store/appStore";
import { startBriefingAudio } from "../src/store/briefingAudio";
import { playEpisodeInMiniPlayer } from "../src/store/globalAudio";
import { GlobalMiniPlayer } from "../src/components/GlobalMiniPlayer";
import type { DailyBriefingPayload, EpisodeDetail, UnifiedSettings } from "../src/types";

setLocale("zh-CN");
sipApi.setEpisodeProgress = async () => ({ ok: true });
sipApi.recordLearningHeartbeat = async () => ({ ok: true });
sipApi.saveSettings = async (patch) => ({ ...unifiedSettings()!, ...patch });

unifiedSettings.set({
  sip: { ...sipSettings(), autoFetchSubtitles: false, autoTranslateSubtitles: false },
  subcast: {},
  providers: [],
} as unknown as UnifiedSettings);

const mockEpisode: EpisodeDetail = {
  episode: {
    id: "ep-mini-1",
    showId: "show-1",
    guid: "ep-mini-1",
    title: "哦",
    showTitle: "无人知晓",
    progress: 0,
    duration: 4500,
    hasTranscript: false,
    deep: false,
    audioUrl: "asset:/audio-test.mp3",
  },
  show: {
    id: "show-1",
    kind: "podcast",
    title: "无人知晓",
    feedUrl: "https://example.com/feed.xml",
    updatedAt: 0,
    unplayed: 1,
    newCount: 1,
  },
  chat: [],
  isFavorite: false,
};

sipApi.getEpisodeDetail = async (id) => {
  if (id !== mockEpisode.episode.id) throw new Error("not found");
  return mockEpisode;
};

const mockBriefing: DailyBriefingPayload = {
  date: "2026-12-23",
  weekday: "星期三",
  issueNumber: 1,
  headline: "早报测试",
  subhead: "测试互斥",
  scannedCount: 0,
  generatedByAi: false,
  profileSummary: "",
  deepReads: [],
  briefs: [],
};

mount(() => (
  <Window id="main" title="Sip Mini Test" defaultSize={{ width: 960, height: 640 }}>
    <View class="flex-1 p-4 gap-3 bg-background">
      <View
        testID="trigger-play-708"
        role="button"
        onPress={() => void playEpisodeInMiniPlayer("ep-mini-1", { startSec: 18 })}
        class="px-3 py-2 rounded bg-secondary"
      >
        <Text>播放 00:18</Text>
      </View>
      <View
        testID="trigger-play-1024"
        role="button"
        onPress={() => void playEpisodeInMiniPlayer("ep-mini-1", { startSec: 41 })}
        class="px-3 py-2 rounded bg-secondary"
      >
        <Text>跳转 00:41</Text>
      </View>
      <View
        testID="trigger-briefing"
        role="button"
        onPress={() => startBriefingAudio(mockBriefing)}
        class="px-3 py-2 rounded bg-secondary"
      >
        <Text>播早报</Text>
      </View>
      <GlobalMiniPlayer walking={() => false} />
    </View>
  </Window>
));
