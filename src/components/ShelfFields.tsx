/**
 * [INPUT]: shelfSession 分开记录两种书源的查询。书架面板提供当前命中与打开动作。
 * [OUTPUT]: ShelfTabs 切换书源。createShelfFinder 暴露查找、取消、方向键与回车。ShelfSearch 呈现搜索框。
 * [POS]: 书架顶栏与小窗第二行复用同一控制器。输入法选词优先于书籍导航。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { computed, effect, keymap, signal, Text, View, type InputRef } from "nsh";
import { Input } from "nsh/base";
import { books, weReadBooks } from "../store/bookStore";
import { t } from "../utils/i18n";
import { Ico, Search, X } from "./Icons";
import { isMacPlatform, SipTooltip } from "./SipTooltip";
import { shelfResults, shelves, shelfSource, updateQuery, type ShelfSource } from "./shelfSession";

export function ShelfTabs(props: { cloud: () => boolean; source: () => ShelfSource; compact: () => boolean }) {
  return (
    <If when={props.cloud()} else={
      <Text class="text-[15px] font-semibold text-foreground">{t("bookshelf.localShelf")} ({books().length})</Text>
    }>
      <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-0.5">
        {(["local", "weread"] as const).map(source => {
          const selected = () => props.source() === source;
          const label = () => t(source === "local" ? "bookshelf.localShelf" : "bookshelf.weread");
          const count = () => source === "local" ? books().length : weReadBooks().length;
          return (
            <View testID={`bookshelf-tab-${source}`} role="button"
              onPress={() => shelfSource.set(source)}
              accessibilityLabel={`${label()} ${count()}`} accessibilityState={{ selected: selected() }}
              style={{ cursor: "pointer", height: 29 }}
              class={`justify-center rounded-md px-2.5 ${selected() ? "bg-background shadow-xs" : "hover:bg-background/50 active:opacity-75"}`}>
              <Text class={`text-[12.5px] ${selected() ? "font-semibold text-foreground" : "font-medium text-muted-foreground"}`}>
                {props.compact() ? label() : `${label()} (${count()})`}
              </Text>
            </View>
          );
        })}
      </View>
    </If>
  );
}

const shortcut = isMacPlatform() ? "⌘F" : "Ctrl F";

export function createShelfFinder(source: () => ShelfSource) {
  const open = signal(Boolean(shelves[source()].query()));
  const focused = signal(false);
  const page = () => shelves[source()];
  const query = computed(() => page().query());
  const visible = () => open() || !!query();
  const count = () => shelfResults()?.length() ?? 0;
  let field: InputRef | null = null;
  let composing = false;
  function focus() {
    open.set(true);
    field?.focus();
    if (query()) field?.setSelection(0, query().length);
  }
  function cancel() {
    if (composing) return true;
    if (query()) {
      open.set(true);
      updateQuery(page(), "");
      field?.focus();
    } else if (open()) {
      open.set(false);
      field?.blur();
    } else if (page().notes()) page().notes.set("");
    else return false;
    return true;
  }
  function move(by: number) {
    const n = count();
    if (!n || composing || !query().trim()) return;
    const current = page().cursor();
    page().cursor.set(current < 0 ? (by < 0 ? n - 1 : 0) : (current + by + n) % n);
  }
  effect(() => {
    if (!focused()) return;
    return keymap.bind({ up: () => move(-1), down: () => move(1) }, { when: "always", repeat: true });
  });
  return {
    focus, cancel, visible, query, count, focused, source,
    change: (text: string) => { open.set(true); updateQuery(page(), text); },
    attach: (ref: InputRef | null) => { field = ref; if (!ref) { composing = false; focused.set(false); } },
    compose: (value: boolean) => { composing = value; },
    submit: () => {
      if (composing || !query().trim() || !count()) return;
      const index = Math.max(0, page().cursor());
      if (count() > 1 && page().cursor() < 0) page().cursor.set(0);
      else shelfResults()?.open(index);
    },
  };
}

type Finder = ReturnType<typeof createShelfFinder>;

export function ShelfSearchButton(p: { finder: Finder }) {
  return (
    <View testID="bookshelf-search-btn" onPress={p.finder.focus}
      role="button" accessibilityLabel={t("bookshelf.search")} accessibilityState={{ selected: p.finder.visible() }}
      tooltip={<SipTooltip label={() => t("bookshelf.search")} shortcut={shortcut} />}
      style={{ cursor: "pointer" }}
      class="w-8 h-8 items-center justify-center rounded-lg hover:bg-accent active:opacity-75">
      <Ico icon={Search} size={16} class={p.finder.visible() ? "text-sip-accent" : "text-muted-foreground"} />
    </View>
  );
}

export function ShelfSearch(p: { finder: Finder }) {
  const f = p.finder;
  return (
    <View class={`h-8 flex-row items-center gap-2 rounded-lg border pl-2.5 pr-1 ${f.focused() ? "border-sip-dot/35 bg-card" : "border-border bg-muted/50"}`}>
      <Ico icon={Search} size={14} class="text-muted-foreground" />
      <Input testID="shelf-search-input" ref={f.attach} value={f.query()} autoFocus
        accessibilityLabel={t("bookshelf.search")}
        placeholder={t(f.source() === "local" ? "bookshelf.localHint" : "bookshelf.cloudHint")}
        onChange={e => f.change(e.value)}
        onFocus={() => { f.focused.set(true); }}
        onBlur={() => { f.focused.set(false); f.compose(false); }}
        onCompositionChange={e => f.compose(e.composing)}
        onSubmit={f.submit}
        class="flex-1 min-w-0 text-[13px] text-foreground" />
      <If when={!!f.query().trim()}>
        <Text testID="shelf-search-count" class="text-[11.5px] text-muted-foreground">{t("bookshelf.matches", { n: f.count() })}</Text>
      </If>
      <View testID="shelf-search-clear" onPress={f.cancel} role="button"
        accessibilityLabel={t(f.query() ? "common.clearSearch" : "bookshelf.closeFind")}
        tooltip={<SipTooltip label={() => t(f.query() ? "common.clearSearch" : "bookshelf.closeFind")} shortcut="Esc" />}
        style={{ cursor: "pointer" }} class="w-7 h-7 items-center justify-center rounded-md hover:bg-accent active:opacity-75">
        <Ico icon={X} size={14} class="text-muted-foreground" />
      </View>
    </View>
  );
}
