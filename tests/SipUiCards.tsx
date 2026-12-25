/**
 * [INPUT]: mounts all 5 SipUiCard native primitives inside a single headless NSH Window with preview: true
 * [OUTPUT]: exposes deterministic testIDs and sip-ui-seek-out readout for SipUiCards.test.tsx
 * [POS]: Isolated UI fixture for Sip Learning UI component verification
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Scroll, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { SipUiCard } from "../src/components/SipUiCard";
import { resetSipUiStateForTest } from "../src/store/sipUiState";
import { parseSipUiBlock } from "../src/utils/sipUi";

resetSipUiStateForTest();

const recallCard = parseSipUiBlock(
  "recall",
  [
    "title: 记忆巩固测验",
    "mode: choice",
    "---",
    "q: 哪种复习策略长期保持更好？",
    "options: 集中连读三遍 | 间隔主动回忆",
    "answer: 1",
    "hint: 想一想哪一种会触发提取困难",
    "hint: 回忆比被动重读更能强化线索",
    "explain: 主动提取与间隔效应叠加最显著。",
  ].join("\n"),
  false,
  0
);

const sequenceCard = parseSipUiBlock(
  "sequence",
  [
    "title: 播客关键章节",
    "variant: time",
    "checkable: true",
    "---",
    "badge: 02:30",
    "head: 提出核心问题",
    "detail: 为什么大多数人记不住读过的书",
    "---",
    "badge: 10:00",
    "head: 给出实验数据",
    "detail: 对比被动重读与主动输出",
  ].join("\n"),
  false,
  0
);

const compareCard = parseSipUiBlock(
  "compare",
  [
    "title: 两种阅读模式",
    "columns: 浏览 | 细品",
    "---",
    "aspect: 目标",
    "cells: 快速筛信息 | 构建长期认知",
  ].join("\n"),
  false,
  0
);

const digestCard = parseSipUiBlock(
  "digest",
  [
    "title: 深度阅读论据",
    "---",
    "claim: 输出契约提高回忆率",
    "evidence: 7 天后回忆率 68% 对比 31%",
    "caveat: 适用于概念型非虚构文本",
    "---",
    "claim: 延迟间隔复习更稳固",
    "evidence: 对应播客实测复盘",
  ].join("\n"),
  false,
  0
);

const lexiconCard = parseSipUiBlock(
  "lexicon",
  [
    "title: 核心概念",
    "---",
    "term: Retrieval Practice",
    "pron: 认知心理学",
    "meaning: 主动提取记忆线索而非被动重读",
    "quote: Retrieval practice beats repeated reading.",
    "nuance: 不是简单默写，而是有反馈的自我检验",
  ].join("\n"),
  false,
  0
);

function App() {
  const seekedSec = signal(-1);
  return (
    <Window id="main" title="SipUiCards Fixture">
      <Scroll class="flex-1 bg-background">
        <View class="p-4 gap-3">
          <Text testID="sip-ui-seek-out" class="text-[12px] text-muted-foreground">
            {String(seekedSec())}
          </Text>
          <SipUiCard
            card={() => recallCard}
            cardIndex={0}
            scope={{
              surface: "assistant",
              scopeId: "main",
              messageId: "test-m1",
              preview: true,
            }}
          />
          <SipUiCard
            card={() => sequenceCard}
            cardIndex={0}
            scope={{
              surface: "media",
              scopeId: "ep-1",
              messageId: "test-m2",
              preview: true,
            }}
            onSeekSeconds={(sec) => seekedSec.set(sec)}
          />
          <SipUiCard
            card={() => compareCard}
            cardIndex={0}
            scope={{
              surface: "article",
              scopeId: "art-1",
              messageId: "test-m3",
              preview: true,
            }}
          />
          <SipUiCard
            card={() => digestCard}
            cardIndex={0}
            scope={{
              surface: "article",
              scopeId: "art-2",
              messageId: "test-m4",
              preview: true,
            }}
          />
          <SipUiCard
            card={() => lexiconCard}
            cardIndex={0}
            scope={{
              surface: "book",
              scopeId: "book-1",
              messageId: "test-m5",
              preview: true,
            }}
          />
        </View>
      </Scroll>
    </Window>
  );
}

mount(() => <App />);
