/**
 * [INPUT]: 真实电子书工作区、合成 EPUB 和 PDF 书籍、受控查词和翻译请求。
 * [OUTPUT]: 记录画布跳转和 PDF 重排命令。记录每次请求的选文、引擎和目标语言。按测试步骤完成或拒绝慢请求。
 * [POS]: 隔离用户书库、生词和划线。测试从画布事件进入工作区。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import "../src/store/firstTouch";
import "../src/store/briefingVideo";
import { mount, nativeComponent, signal, Storage, Text, View, type WebViewProps, type WebViewRef } from "nsh";
import { Window } from "nsh/desktop";
import { sipApi } from "../src/api/client";
import { BookReaderWorkspace } from "../src/components/BookReaderWorkspace";
import { highlights, inspectorVisible } from "../src/store/appStore";
import { activeBookDetail, bookAppearance, books, DEFAULT_BOOK_APPEARANCE } from "../src/store/bookStore";
import { highlightColor } from "../src/store/selection";
import type { BookItem, BookLookupResponse, HighlightItem, VocabBookResponse } from "../src/types";

inspectorVisible.set(false);
const appearance = { ...DEFAULT_BOOK_APPEARANCE, translateTo: "ja", translateEngine: "ai" as const };
bookAppearance.set(appearance);
function selectBook(format: "epub" | "pdf") {
  const item = { id: format, title: "测试书籍 " + format, format, highlightCount: 0 } as BookItem;
  books.set([item]);
  activeBookDetail.set({
    book: item,
    engineUrl: "about:blank", bookUrl: "", coverUrl: "", bookmarks: [], chats: [], draft: "", prompts: [], appearance,
  });
}
selectBook("epub");

const calls = signal<string[]>([]);
const saves = signal<string[]>([]);
const deferred = new Map<string, () => void>();
const CanvasEvents = nativeComponent<{}, { message: { data: string }; release: {} }>(
  "sip.test.book-canvas", { props: [], events: ["message", "release"] },
);
function TestCanvas(props: WebViewProps) {
  if (typeof props.ref === "function") {
    props.ref({
      postMessage(raw: string) {
        const message = JSON.parse(raw);
        if (message.type === "navigate") void Storage.setItem("fixture.jump", raw);
        if (message.type === "setPdfViewMode") void Storage.setItem("fixture.pdfLayout", message.mode);
      },
    } as WebViewRef);
  }
  return <CanvasEvents
    testID="book-reader-canvas" class="flex-1"
    onMessage={event => {
      try {
        const parsed = JSON.parse(event.data);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            props.onMessage?.({ ...event, data: JSON.stringify(item) });
          }
          return;
        }
      } catch {
        // fall through to single message
      }
      props.onMessage?.(event);
    }}
    onRelease={() => deferred.get("slow")?.()}
  />;
}
sipApi.bookLookup = async params => {
  const id = params.offlineOnly ? "offline" : params.engine;
  calls.update(items => [...items, [params.text, id, params.target].join("/")]);
  const result: BookLookupResponse = {
    mode: params.offlineOnly ? "lookup" : "translate",
    engine: id ?? "",
    engineLabel: id ?? "",
    target: params.target ?? "zh-CN",
    meaning: params.offlineOnly && params.text !== "missing" ? "词典释义 " + params.text : "",
    translation: params.offlineOnly ? "" : "译文 " + id + " " + params.text,
  };
  if (params.text === "failure" && !params.offlineOnly) throw new Error("模拟译文错误");
  if (params.text === "slow" && params.engine === "ai") {
    await new Promise<void>(resolve => deferred.set(params.text, resolve));
  }
  return result;
};
sipApi.addVocabWord = async payload => {
  saves.update(items => [...items, payload.meaning]);
  return { words: [payload] } as unknown as VocabBookResponse;
};
let nextHlSeq = 0;
const hlOps = signal<string[]>([]);
const failNextBookRecolor = signal(false);
const failNextBookDelete = signal(false);
sipApi.addHighlight = async payload => {
  nextHlSeq += 1;
  saves.update(items => [...items, payload.quoteZh ?? ""]);
  hlOps.update(ops => [...ops, `add:${payload.color ?? "amber"}`]);
  return { highlight: { id: `sample-${nextHlSeq}`, createdAt: 0, timeLabel: "", quoteZh: "", note: "", ...payload } };
};
sipApi.updateHighlightColor = async (id, color) => {
  hlOps.update(ops => [...ops, `color:${id}:${color}`]);
  if (failNextBookRecolor()) {
    failNextBookRecolor.set(false);
    throw new Error("simulated book recolor error");
  }
  return { ok: true, color };
};
sipApi.updateHighlightNote = async (id, note) => {
  hlOps.update(ops => [...ops, `note:${id}:${note}`]);
  return { ok: true };
};
sipApi.deleteHighlight = async id => {
  hlOps.update(ops => [...ops, `del:${id}`]);
  if (failNextBookDelete()) {
    failNextBookDelete.set(false);
    throw new Error("simulated book delete error");
  }
  return { ok: true };
};
sipApi.saveBookProgress = async () => ({ ok: true });

function seedBookHighlights(items: HighlightItem[]) {
  highlights.set(items);
  books.update(list => list.map(b => ({ ...b, highlightCount: items.filter(i => i.sourceId === b.id && i.sourceKind === "book").length })));
}

mount(() => <Window id="main" title="书内选文测试" defaultSize={{ width: 1080, height: 720 }}>
  <View class="flex-1">
    <View class="flex-row flex-wrap gap-3">
      <View testID="fixture-epub" onPress={() => selectBook("epub")}><Text>EPUB</Text></View>
      <View testID="fixture-pdf" onPress={() => selectBook("pdf")}><Text>PDF</Text></View>
      <View testID="fixture-fail-recolor" onPress={() => failNextBookRecolor.set(true)}><Text>书改色失败</Text></View>
      <View testID="fixture-fail-delete" onPress={() => failNextBookDelete.set(true)}><Text>书删除失败</Text></View>
      <View testID="fixture-seed-hl" onPress={() => seedBookHighlights([
        {
          id: "hl-plain", sourceKind: "book", sourceId: "epub", sourceTitle: "测试书籍 epub",
          sourceAuthor: "作者", sourceUrl: "sip://book/epub?cfi=epubcfi(%2F6%2F4)&page=2",
          quoteOrig: "A plain highlight", quoteZh: "", note: "", timeLabel: "第 2 页", createdAt: 100, color: "amber",
        },
        {
          id: "hl-thought", sourceKind: "book", sourceId: "epub", sourceTitle: "测试书籍 epub",
          sourceAuthor: "作者", sourceUrl: "sip://book/epub?cfi=epubcfi(%2F6%2F6)&page=2",
          quoteOrig: "A thought highlight", quoteZh: "", note: "很有启发", timeLabel: "第 2 页", createdAt: 101, color: "sky",
        },
        {
          id: "hl-weread", sourceKind: "weread", sourceId: "epub", sourceTitle: "测试书籍 epub",
          sourceAuthor: "作者", sourceUrl: "sip://book/epub?cfi=epubcfi(%2F6%2F8)&page=2",
          quoteOrig: "WeRead readonly quote", quoteZh: "", note: "微信读书笔记", timeLabel: "第 2 页", createdAt: 102, color: "rose",
        },
      ])}><Text>种书内划线</Text></View>
      <Text>{calls().join("|")}</Text>
      <Text>{"保存结果：" + (saves().join("|") || "无")}</Text>
      <Text>{`hlState:count=${highlights().length}|bookCount=${books()[0]?.highlightCount ?? 0}|memColor=${highlightColor()}|ops=${hlOps().join(",")}`}</Text>
    </View>
    <BookReaderWorkspace canvasComponent={TestCanvas}/>
  </View>
</Window>);
