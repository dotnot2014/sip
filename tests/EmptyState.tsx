/**
 * [INPUT]: mount, Scroll, View from nsh; Window from nsh/desktop; SipEmptyState, SipButton, Icons.
 * [OUTPUT]: Renders compact and default SipEmptyState inside narrow 320px/250px Scroll columns to verify wrapping and non-clipping.
 * [POS]: Test fixture for EmptyState.test.tsx.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { mount, Scroll, View } from "nsh";
import { Window } from "nsh/desktop";
import { SipButton } from "../src/components/SipButton";
import { SipEmptyState } from "../src/components/SipEmptyState";
import { FileAudio, Folder, Link2 } from "../src/components/Icons";

mount(() => (
  <Window id="main" title="EmptyState">
    <View class="flex-row gap-4 p-4 bg-background w-full h-full">
      <View
        testID="host-320"
        class="h-full overflow-hidden border border-border"
        style={{ width: 320 }}
      >
        <Scroll smoothWheel class="flex-1" contentClass="py-1.5 pb-10">
          <SipEmptyState
            compact
            kind="inbox"
            title="还没有剪藏与导入"
            hint="快捷键剪藏网页，或从下方导入"
          >
            <SipButton
              testID="b320-link"
              label="粘贴链接"
              size="sm"
              variant="primary"
              icon={Link2}
              onPress={() => {}}
            />
            <SipButton
              testID="b320-media"
              label="本地音视频"
              size="sm"
              variant="secondary"
              icon={FileAudio}
              onPress={() => {}}
            />
            <SipButton
              testID="b320-folder"
              label="本地文件夹"
              size="sm"
              variant="secondary"
              icon={Folder}
              onPress={() => {}}
            />
          </SipEmptyState>
        </Scroll>
      </View>

      <View
        testID="host-250"
        class="h-full overflow-hidden border border-border"
        style={{ width: 250 }}
      >
        <Scroll smoothWheel class="flex-1" contentClass="py-1.5 pb-10">
          <SipEmptyState
            compact
            kind="inbox"
            title="还没有剪藏与导入"
            hint="快捷键剪藏网页，或从下方导入"
          >
            <SipButton
              testID="b250-link"
              label="粘贴链接"
              size="sm"
              variant="primary"
              icon={Link2}
              onPress={() => {}}
            />
            <SipButton
              testID="b250-media"
              label="本地音视频"
              size="sm"
              variant="secondary"
              icon={FileAudio}
              onPress={() => {}}
            />
            <SipButton
              testID="b250-folder"
              label="本地文件夹"
              size="sm"
              variant="secondary"
              icon={Folder}
              onPress={() => {}}
            />
          </SipEmptyState>
        </Scroll>
      </View>

      <View
        testID="host-shelf-280"
        class="h-full overflow-hidden border border-border"
        style={{ width: 280 }}
      >
        <Scroll smoothWheel class="flex-1" contentClass="py-1.5 pb-10">
          <SipEmptyState
            kind="books"
            title="书架为空"
            hint="拖入或导入 EPUB、PDF、MOBI、Markdown"
          >
            <SipButton
              testID="bs-import"
              label="导入书籍"
              size="sm"
              variant="primary"
              onPress={() => {}}
            />
            <SipButton
              testID="bs-restore"
              label="恢复示例"
              size="sm"
              variant="secondary"
              onPress={() => {}}
            />
            <SipButton
              testID="bs-discover"
              label="发现好书"
              size="sm"
              variant="secondary"
              onPress={() => {}}
            />
          </SipEmptyState>
        </Scroll>
      </View>
    </View>
  </Window>
));
