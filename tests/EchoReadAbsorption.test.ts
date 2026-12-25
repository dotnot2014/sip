/**
 * [INPUT]: depends on expect, test from "nsh/test", ttsText, textHighlights, and SipTtsController
 * [OUTPUT]: verifies chapter-level language detection, polyphone & PDF artifact pronunciation normalization, highlight style encode/decode compatibility, and sleep timer state transitions
 * [POS]: Regression suite covering capabilities absorbed from EchoRead
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { expect, test } from "nsh/test";
import {
  detectDocumentIsEnglish,
  normalizeSpeechPronunciation,
} from "../src/utils/ttsText";
import {
  encodeHighlightColor,
  parseHighlightColor,
  parseHighlightStyle,
} from "../src/utils/textHighlights";
import { SipTtsController } from "../src/utils/ttsController";

test("detectDocumentIsEnglish handles mixed Chinese and English books", () => {
  expect(
    detectDocumentIsEnglish("这是一本讲 AI Agent 和 Vibe Coding 的中文书，里面穿插了 Prompt 概念。")
  ).toBe(false);
  expect(
    detectDocumentIsEnglish(
      "Slow down and savor every great idea. Modern software tools reward careful reading and deep reflection."
    )
  ).toBe(true);
});

test("normalizeSpeechPronunciation fixes Chinese polyphones with boundaries", () => {
  // Noun 「目的」 corrected; compounds preserved
  expect(normalizeSpeechPronunciation("我们的目的是学习。")).toBe("我们的目帝是学习。");
  expect(normalizeSpeechPronunciation("项目的进展很顺利。")).toBe("项目的进展很顺利。");
  expect(normalizeSpeechPronunciation("到达目的地。")).toBe("到达目的地。");

  // 「的确」 & 「似的」 guards
  expect(normalizeSpeechPronunciation("他的确很厉害。")).toBe("他敌确很厉害。");
  expect(normalizeSpeechPronunciation("他的确认真。")).toBe("他的确认真。");
  expect(normalizeSpeechPronunciation("飞快似的跑了。")).toBe("飞快是的跑了。");
  expect(normalizeSpeechPronunciation("类似的例子很多。")).toBe("类似的例子很多。");

  // Exact polyphone table
  expect(normalizeSpeechPronunciation("主角需要校对并尽量沉着。")).toBe(
    "主决需要叫对并紧量沉卓。"
  );

  // Fullwidth Latin, accented Latin, and PDF spaced-letter artifacts
  expect(normalizeSpeechPronunciation("ＡＢＣ 和 Sirén 还有 E n c h a n t e d。")).toBe(
    "ABC 和 Siren 还有 Enchanted。"
  );

  // English document skips Chinese polyphone rewrites while fixing spaced letters
  expect(
    normalizeSpeechPronunciation("E n c h a n t e d story about 目的", {
      isEnglishDocument: true,
    })
  ).toBe("Enchanted story about 目的");
});

test("highlight styles encode and decode backward compatibly", () => {
  expect(encodeHighlightColor("amber", "marker")).toBe("amber");
  expect(encodeHighlightColor("sky", "underline")).toBe("sky:underline");
  expect(encodeHighlightColor("rose", "wavy")).toBe("rose:wavy");

  expect(parseHighlightStyle("amber")).toBe("marker");
  expect(parseHighlightStyle("sky:underline")).toBe("underline");
  expect(parseHighlightStyle("rose:wavy")).toBe("wavy");
  expect(parseHighlightStyle("emerald:unknown")).toBe("marker");

  expect(parseHighlightColor("sky:underline").id).toBe("sky");
  expect(parseHighlightColor("rose:wavy").id).toBe("rose");
  expect(parseHighlightColor("amber", "").id).toBe("amber");
});

test("SipTtsController sleep timer manages countdown and endOfChapter state", () => {
  const tts = new SipTtsController();
  expect(tts.sleepMode()).toBe("off");
  tts.setSleepTimer(15);
  expect(tts.sleepMode()).toBe("minutes");
  expect(tts.sleepRemainingSec()).toBe(900);
  tts.setSleepTimer("endOfChapter");
  expect(tts.sleepMode()).toBe("endOfChapter");
  expect(tts.sleepRemainingSec()).toBeNull();
  tts.setSleepTimer("off");
  expect(tts.sleepMode()).toBe("off");
});
