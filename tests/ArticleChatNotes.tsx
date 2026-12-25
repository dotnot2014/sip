/**
 * [INPUT]: voiceFixture 按测试步骤返回迟到的听写结果。模拟听写。ArticleReader、两篇合成文章与可延迟的笔记写入。
 * [OUTPUT]: 记录读图及生图请求，隔离外部模型。暂停首篇追加。记录每次保存的目标文章和正文。
 * [POS]: aiChatNotes.test.ts 驱动真实阅读器切换文章。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { deliverVoiceReply } from "./voiceFixture";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { Storage, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { ArticleReader } from "../src/components/ArticleReader";
import { activeArticle, articleChat, articleVersion, inspectorVisible } from "../src/store/appStore";
import type { RssArticle } from "../src/types";

const first: RssArticle = {
  id: "article-A",
  title: "第一篇文章",
  image: "https://example.org/note.webp",
  origin: "personal",
  sourceId: "fixture",
  sourceName: "合成来源",
  contentHtml: "<p>第一篇文章正文</p>",
  link: "https://example.org/article-a",
  summary: "",
  publishedTs: 0,
  isRead: true,
  isBookmarked: false,
  hasRewrite: false,
  hasTranslation: false,
  docNote: "第一篇已有笔记",
};
const second: RssArticle = {
  ...first,
  id: "article-B",
  title: "第二篇文章",
  contentHtml: "<p>第二篇文章正文</p>",
  link: "https://example.org/article-b",
  docNote: "第二篇保留的笔记",
};

sipApi.askArticle = async (id, _q, _history, _provider, _model, _key, _article, derive) => {
  await Storage.setItem("vision.input", id + "|" + String(derive));
  return { answer: "图中有狐狸。", model: "test", imageNumbers: [1], imageBrief: "橘色小狐狸在浅绿色雪地里放风筝" };
};
sipApi.generateChatImage = async ({ prompt, visualBrief }) => {
  await Storage.setItem("vision.output", String(visualBrief) + "|" + prompt);
  return { ok: true, path: "/tmp/test.jpg", fileUrl: "file:///tmp/test.jpg", markdown: "", prompt, provider: "test", model: "test", aspectRatio: "1:1", elapsedMs: 1 };
};
sipApi.appendChatTurns = async ({ turns }) => {
  if (turns.some((turn) => turn.role === "user")) await Storage.setItem("vision.duplicate", "yes");
  return { ok: true };
};
const saves = signal<string[]>([]);
const appending = signal(false);
let release: (() => void) | undefined;
sipApi.updateArticleMeta = async ({ id, docNote }) => {
  if (id === first.id) {
    await new Promise<void>((resolve) => {
      release = resolve;
      appending.set(true);
    });
    appending.set(false);
  }
  saves.update((entries) => [...entries, `${id}|${docNote}`]);
  return { article: { ...(id === first.id ? first : second), docNote }, allLabels: [] };
};
sipApi.getArticleArchiveStatus = async () => ({ archived: false, bytes: 0 });
sipApi.getAmbientConnections = async () => ({ connections: [] });
articleVersion.set("original");
activeArticle.set(first);
articleChat.set([
  { role: "user", content: "如何追加笔记？" },
  { role: "assistant", content: "这是第一篇的补充内容。" },
]);
inspectorVisible.set(true);

mount(() => (
  <Window id="main" title="文章伴读保存" defaultSize={{ width: 1200, height: 800 }}>
    <View class="flex-1">
      <View class="flex-row gap-4">
        <View testID="switch-article" onPress={() => {
          activeArticle.set(second);
          articleChat.set([]);
        }}><Text>切换文章</Text></View>
        <View testID="release-append" onPress={() => release?.()}><Text>完成追加</Text></View>
        <View testID="voice-deliver" focusable={false} onPress={deliverVoiceReply}><Text>返回听写</Text></View>
        <Text testID="append-status">{appending() ? "追加中" : "写入就绪"}</Text>
        <Text testID="article-saved">{saves().some((entry) => entry.startsWith(first.id)) ? "首篇已写入" : ""}</Text>
        <Text testID="second-saved">{saves().find((entry) => entry.startsWith(second.id)) ?? ""}</Text>
      </View>
      <ArticleReader />
    </View>
  </Window>
));
