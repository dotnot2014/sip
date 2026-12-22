/**
 * [INPUT]: BookReaderInspector from ../src/components/BookReaderInspector, sipApi, appStore.highlights, and bookStore.bookNotes
 * [OUTPUT]: 以合成批注和对话挂载 BookReaderInspector。暂停逐条保存的首条写入并记录保存位置
 * [POS]: Fixture opened by tests/BookNoteMarkdown.test.tsx to verify multi-line Markdown editing and rendering
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { highlights } from "../src/store/appStore";
import { BookReaderInspector } from "../src/components/BookReaderInspector";
import type { BookChatSession, BookItem, HighlightItem } from "../src/types";

const SAMPLE_BOOK: BookItem = {
  id: "book-md-1",
  filePath: "/tmp/sample.epub",
  fileName: "sample.epub",
  format: "epub",
  fileSize: 1024,
  fileHash: "hash-md-1",
  title: "中国历代政治得失",
  author: "钱穆",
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
  highlightCount: 1,
  tags: "",
};

const BOOK_B: BookItem = {
  ...SAMPLE_BOOK,
  id: "book-md-2",
  title: "第二本书",
};

const book = signal(SAMPLE_BOOK);
const tab = signal<"ai" | "notes">("notes");
const chats = (): BookChatSession[] => [{
  id: "同一会话编号",
  title: "测试会话",
  bookId: book().id,
  updatedAt: 1,
  turns: [
    {
      role: "user",
      content: `${book().title}的问题`,
      createdAt: 1,
      sourceCfi: "epubcfi(/6/4)",
      sourcePage: 5,
    },
    { role: "assistant", content: `${book().title}的回答`, createdAt: 2 },
  ],
}];

const INITIAL_HIGHLIGHT: HighlightItem = {
  id: "hl-book-1",
  sourceKind: "book",
  sourceId: "book-md-1",
  sourceTitle: "中国历代政治得失",
  sourceAuthor: "钱穆",
  sourceUrl: "sip://book/book-md-1?cfi=epubcfi(/6/4)&page=12",
  quoteOrig: "各地区既互通有无，以后就可以分工合作。",
  quoteZh: "",
  note: "原始批注",
  color: "amber",
  timeLabel: "自序",
  tags: [],
  createdAt: 1,
  timestampSec: null,
  positionOrder: 1,
  anchorJson: undefined,
};

const lastSavedNote = signal<string>("");

const chatWrites = signal<string[]>([]);
const refineRequests = signal(0);
let releaseFirstWrite: (() => void) | undefined;
let failAnswer = false;
let pauseFirstWrite = true;

sipApi.addHighlight = async (payload) => {
  const page = new URLSearchParams(payload.sourceUrl.split("?")[1]).get("page");
  chatWrites.update((prev) => [...prev, `${payload.sourceId}|${payload.sourceUrl.split("?")[0]}|${page}`]);
  if (chatWrites().length === 1 && pauseFirstWrite) {
    await new Promise<void>((resolve) => { releaseFirstWrite = resolve; });
  }
  if (failAnswer && payload.note?.endsWith("的回答")) {
    failAnswer = false;
    throw new Error("模拟单条写入失败");
  }
  return {
    highlight: {
      ...INITIAL_HIGHLIGHT,
      ...payload,
      id: `ai-note-${chatWrites().length}`,
    },
  };
};

sipApi.refineChatNote = async () => {
  refineRequests.update((count) => count + 1);
  throw new Error("所选消息超过 AI 提炼输入上限，请减少勾选的消息数量后重试");
};

sipApi.updateHighlightNote = async (_id: string, note: string) => {
  lastSavedNote.set(note);
  return { ok: true };
};
sipApi.listHighlights = async () => ({ highlights: highlights() });

highlights.set([INITIAL_HIGHLIGHT]);

mount(() => (
  <Window id="main" title="本书笔记多行测试" defaultSize={{ width: 520, height: 700 }}>
    <View class="flex-1 bg-background p-3 gap-2">
      <View class="flex-row gap-3">
        <View testID="show-ai" onPress={() => tab.set("ai")}><Text>显示伴读</Text></View>
        <View testID="switch-book" onPress={() => book.set(BOOK_B)}><Text>换书</Text></View>
        <View testID="release-write" onPress={() => releaseFirstWrite?.()}><Text>允许写入</Text></View>
        <View testID="fail-answer" onPress={() => { pauseFirstWrite = false; failAnswer = true; }}>
          <Text>模拟逐条失败</Text>
        </View>
      </View>
      <View class="flex-1 flex-row min-h-0">
        <BookReaderInspector
          book={book}
          tab={tab}
          onTabChange={() => {}}
          width={() => 420}
          toc={() => []}
          bookmarks={() => []}
          chats={chats}
          initialDraft={() => ""}
          currentCfi={() => ""}
          currentPage={() => book().id === SAMPLE_BOOK.id ? 12 : 43}
          currentFraction={() => 0}
          currentChapter={() => "自序"}
          aiContext={() => null}
          onDetachAiContext={() => {}}
          searchHits={() => []}
          searchBusy={() => false}
          onRunSearch={() => {}}
          onJumpTo={() => {}}
          onBookmarksChanged={() => {}}
          onChatsChanged={() => {}}
          onRequestVideoChapter={async () => ""}
          onRequestChapterText={async () => ""}
        />
      </View>
      <Text>{`已提炼请求 ${refineRequests()} 次`}</Text>
      <Text testID="ai-write-count">{`已尝试 ${chatWrites().length} 条写入`}</Text>
      <Text testID="ai-write-2">{chatWrites()[1] ?? ""}</Text>
      <Text testID="saved-note-json">{`SAVED:${JSON.stringify(lastSavedNote())}`}</Text>
    </View>
  </Window>
));
