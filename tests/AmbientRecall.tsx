/**
 * [INPUT]: AmbientRecallEndSection and ReaderReturnButton from ../src/components/AmbientRecallCards
 * [OUTPUT]: Isolated test harness rendering Ambient Recall cards and return button with call counters
 * [POS]: Fixture opened by tests/NotesUx.test.tsx to verify full-card click, dismiss isolation, and return button
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, signal, Text, View } from "nsh";
import {
  AmbientRecallEndSection,
  ReaderReturnButton,
} from "../src/components/AmbientRecallCards";
import type { AmbientConnection } from "../src/types";

const SAMPLE_ITEMS: AmbientConnection[] = [
  {
    highlightId: "",
    sourceKind: "obsidian",
    sourceId: "obsdoc:demo-clip-1",
    sourceTitle: "Renoise Cutting Room x 创作者 Campaign Brief",
    sourceAuthor: "本地剪藏",
    sourceUrl: "https://example.com/clip-1",
    quoteOrig: "同一平台从对话扩写到长视频直出，进一步降低分段拼接门槛。",
    quoteZh: "",
    note: "",
    timeLabel: "",
    score: 12.3,
    matchedTerms: ["renoise"],
    createdAt: Date.now() - 3600_000,
    memoryTier: "memory",
    memoryKind: "clip",
    connectionReason: "同一平台从对话扩写到长视频直出",
    relationType: "演进",
    targetKey: "art:obsdoc:demo-clip-1",
  },
];

function Harness() {
  const items = signal<AmbientConnection[]>(SAMPLE_ITEMS);
  const openingKey = signal<string | null>(null);
  const opened = signal<string[]>([]);
  const dismissed = signal<string[]>([]);
  const returned = signal(0);

  return (
    <View class="flex-1 bg-background p-4 gap-3">
      <View class="flex-row items-center gap-2">
        <ReaderReturnButton
          title={() => "How Y Combinator Reinvented Itself for AI · Jared Friedman | Forward Deployed"}
          depth={() => 2}
          onPress={() => returned.update((n) => n + 1)}
        />
      </View>
      <AmbientRecallEndSection
        connections={items}
        openingKey={openingKey}
        onOpenSource={(conn) => {
          opened.update((list) => [...list, conn.sourceId]);
          openingKey.set(conn.targetKey || conn.sourceId);
        }}
        onCompareWithAi={() => {}}
        onDismiss={(conn) => {
          dismissed.update((list) => [...list, conn.targetKey || conn.sourceId]);
          items.update((list) => list.filter((it) => it.targetKey !== conn.targetKey));
        }}
        onCopied={() => {}}
      />
      <Text>{`OPENED:${JSON.stringify(opened())}`}</Text>
      <Text>{`DISMISSED:${JSON.stringify(dismissed())}`}</Text>
      <Text>{`RETURNED:${returned()}`}</Text>
    </View>
  );
}

mount(() => <Harness />);
