/**
 * [INPUT]: DiscoverView 提供关键词。WebView 加载 Pinterest。format 识别公开源链接。
 * [OUTPUT]: PinterestSearch 提供图片、作者、画板三种搜索和图库预览入口。
 * [POS]: 搜索结果留在站内网页。用户选中公开源后交给 PinterestGallery 预览。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { openUrl, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { isPinterestFeed } from "../utils/format";
import { t } from "../utils/i18n";
import { isBenignWebViewError } from "../utils/socialMeta";
import { SipButton } from "./SipButton";

const kinds = ["pins", "users", "boards"] as const;
type Kind = typeof kinds[number];
type SearchProps = { query: () => string; gallery: () => void; preview: (url: string) => void };

export function pinterestSearchUrl(query: string, kind: Kind = "pins") {
  const term = query.trim().replace(/^@/, "");
  return "https://www.pinterest.com/search/" + kind + "/?q=" + encodeURIComponent(term);
}

export function pinterestPreviewUrl(url: string) {
  const path = url.split(/[?#]/)[0].replace(/\/_created\/?$/, "/");
  return path.startsWith("https://") && isPinterestFeed(path) ? path : "";
}

export function PinterestSearch(props: SearchProps) {
  const kind = signal<Kind>("pins");
  return (
    <View testID="pinterest-search" class="flex-1">
      <If when={props.query()} else={
        <Text class="px-6 py-4 text-[13px] text-muted-foreground">{t("pinterest.loading")}</Text>
      }>
        {q => <SearchPage query={q} gallery={props.gallery} preview={props.preview}
          initial={q().startsWith("@") ? "users" : kind()} select={next => kind.set(next)} />}
      </If>
    </View>
  );
}

function SearchPage(props: SearchProps & { initial: Kind; select: (kind: Kind) => void }) {
  const kind = signal(props.initial);
  const url = () => pinterestSearchUrl(props.query(), kind());
  const failed = signal(false);
  const back = signal(false);
  const feed = signal("");
  let view: WebViewRef | undefined;
  function select(next: Kind) {
    if (next === kind()) return;
    feed.set("");
    kind.set(next);
    props.select(next);
  }
  return (
    <View class="flex-1">
      <View class="flex-row flex-wrap items-center gap-2 px-6 py-2">
        <SipButton testID="pinterest-return" size="sm" variant="secondary"
          label={() => t("pinterest.gallery")} onPress={props.gallery} />
        <If when={back()}>
          <SipButton size="sm" variant="ghost" label={() => t("command.back")} onPress={() => view?.goBack()} />
        </If>
        <Each of={[...kinds]}>
          {item => <SipButton testID={"pinterest-kind-" + item()} size="sm"
            label={() => t(`pinterest.${item()}` as const)}
            variant={() => kind() === item() ? "primary" : "ghost"}
            onPress={() => select(item())} />}
        </Each>
        <Text class="flex-1 min-w-0 text-[13px] font-medium text-foreground line-clamp-1">
          {"Pinterest · " + props.query()}
        </Text>
        <If when={feed()}>
          <SipButton testID="pinterest-preview-feed" size="sm" variant="primary"
            label={() => t("pinterest.openFeed")} onPress={() => props.preview(feed())} />
        </If>
        <SipButton size="sm" variant="ghost" label={() => t("pinterest.browser")} onPress={() => void openUrl(url())} />
      </View>
      <If when={failed()}>
        <View class="flex-row items-center px-6 py-3 gap-2">
          <Text class="flex-1 text-[13px] text-muted-foreground">{t("pinterest.loadFailed")}</Text>
          <SipButton size="sm" variant="secondary" label={() => t("gallery.retry")} onPress={() => view?.reload()} />
        </View>
      </If>
      <WebView testID="pinterest-results" ref={ref => { view = ref; }} src={url()} class="flex-1 w-full"
        desktop={{ allowsBackForwardNavigationGestures: true }}
        onNavigationStateChange={e => { back.set(e.canGoBack); feed.set(pinterestPreviewUrl(e.url)); }}
        onLoadStart={() => { failed.set(false); feed.set(""); }}
        onLoad={e => feed.set(pinterestPreviewUrl(e.url))}
        onError={e => { if (!isBenignWebViewError(e.message, e.code)) failed.set(true); }} />
    </View>
  );
}
