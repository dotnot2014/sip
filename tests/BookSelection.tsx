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
import { inspectorVisible } from "../src/store/appStore";
import { activeBookDetail, bookAppearance, DEFAULT_BOOK_APPEARANCE } from "../src/store/bookStore";
import type { BookItem, BookLookupResponse, VocabBookResponse } from "../src/types";

inspectorVisible.set(false);
const appearance = { ...DEFAULT_BOOK_APPEARANCE, translateTo: "ja", translateEngine: "ai" as const };
bookAppearance.set(appearance);
function selectBook(format: "epub" | "pdf") {
  activeBookDetail.set({
    book: { id: format, title: "测试书籍 " + format, format } as BookItem,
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
    onMessage={event => props.onMessage?.(event)}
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
sipApi.addHighlight = async payload => {
  saves.update(items => [...items, payload.quoteZh ?? ""]);
  return { highlight: { id: "sample", createdAt: 0, timeLabel: "", quoteZh: "", note: "", ...payload } };
};
sipApi.saveBookProgress = async () => ({ ok: true });

mount(() => <Window id="main" title="书内选文测试" defaultSize={{ width: 1080, height: 720 }}>
  <View class="flex-1">
    <View class="flex-row gap-4">
      <View testID="fixture-epub" onPress={() => selectBook("epub")}><Text>EPUB</Text></View>
      <View testID="fixture-pdf" onPress={() => selectBook("pdf")}><Text>PDF</Text></View>
      <Text>{calls().join("|")}</Text>
      <Text>{"保存结果：" + (saves().join("|") || "无")}</Text>
    </View>
    <BookReaderWorkspace canvasComponent={TestCanvas}/>
  </View>
</Window>);
