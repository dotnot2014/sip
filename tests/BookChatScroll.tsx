/**
 * [INPUT]: voiceFixture 模拟听写。按窗口语言加载词典。BookReaderInspector 展示合成电子书。sipApi 提供可分段追加的首答。
 * [OUTPUT]: 提供模拟生成与保存按钮。通过原有轮询向伴读栏传递增量正文。
 * [POS]: 供 BookChatScroll.test.tsx 验证滚动位置。无需模型或本机书库。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "./voiceFixture";
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { locale, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { BookReaderInspector } from "../src/components/BookReaderInspector";
import type { BookChatSession, BookItem } from "../src/types";

import { applySipUiLanguage } from "../src/utils/i18n";

applySipUiLanguage(locale());

const SAMPLE_BOOK: BookItem = {
  id: "scroll-book",
  filePath: "/tmp/sample.epub",
  fileName: "sample.epub",
  format: "epub",
  fileSize: 1024,
  fileHash: "scroll-hash",
  title: "读书练习",
  author: "测试作者",
  language: "zh",
  coverPath: null,
  status: "reading",
  progressFraction: 0.1,
  lastCfi: "",
  lastPage: 1,
  totalPages: 180,
  currentChapter: "自序",
  readingSeconds: 60,
  isStarter: false,
  linkedOnly: false,
  sourceTag: "local",
  addedAt: 0,
  lastReadAt: 0,
  highlightCount: 0,
  tags: "",
};

const chats = signal<BookChatSession[]>([]);
function section(index: number) {
  return Array.from({ length: 16 }, (_, i) =>
    `第${index}节第${i + 1}点。每一条观察都需要核对依据和适用范围。`
  ).join("\n\n");
}

let part = 1;
let answer = section(part);
let finish: (() => void) | undefined;
sipApi.listHighlights = async () => ({ highlights: [] });
sipApi.saveBookDraft = async () => ({ ok: true });
sipApi.readAiStream = async (_key, offset = 0) => ({
  delta: answer.slice(offset), offset: answer.length,
});
sipApi.askBook = async (payload) => {
  await new Promise<void>((resolve) => { finish = resolve; });
  const session: BookChatSession = {
    id: payload.sessionId || "generated-on-save",
    bookId: payload.bookId,
    title: "本章提炼",
    updatedAt: 2,
    turns: [
      { role: "user", content: payload.question, createdAt: 1 },
      { role: "assistant", content: answer, createdAt: 2 },
    ],
  };
  return { answer, model: "fixture", suggestedTitle: session.title, session, sessions: [session] };
};

mount(() => (
  <Window id="main" title="电子书伴读首答" defaultSize={{ width: 520, height: 700 }}>
    <View class="flex-1 bg-background p-3 gap-2">
      <View class="flex-row gap-3">
        <View testID="extend-summary" onPress={() => { answer += "\n\n" + section(++part); }}>
          <Text>追加正文</Text>
        </View>
        <View testID="finish-summary" onPress={() => finish?.()}><Text>完成回答</Text></View>
      </View>
      <View class="flex-1 flex-row min-h-0">
        <BookReaderInspector
          book={() => SAMPLE_BOOK}
          tab={() => "ai"}
          onTabChange={() => {}}
          width={() => 420}
          toc={() => []}
          bookmarks={() => []}
          chats={chats}
          initialDraft={() => "请提炼本章要点"}
          currentCfi={() => ""}
          currentPage={() => 12}
          currentFraction={() => 0}
          currentChapter={() => "自序"}
          aiContext={() => null}
          onDetachAiContext={() => {}}
          searchHits={() => []}
          searchBusy={() => false}
          onRunSearch={() => {}}
          onJumpTo={() => {}}
          onBookmarksChanged={() => {}}
          onChatsChanged={(sessions) => chats.set(sessions)}
          onRequestVideoChapter={async () => ""}
          onRequestChapterText={async () => ""}
        />
      </View>
    </View>
  </Window>
));
