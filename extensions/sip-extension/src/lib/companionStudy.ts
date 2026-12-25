/**
 * [INPUT]: 伴读会话提供网页地址和主动读取的临时选文。Sip 返回该页已存划线、伴读回答和指定练习回执。
 * [OUTPUT]: 分开保存每组引文的问答与草稿。只有主动提问才发送原句。出题只传划线编号。
 * [POS]: 侧栏和抽屉共用学习助理页。定位由原页面完成。各来源的异步回包只更新原卡。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { companionSourceKey, type CompanionSession } from "./companionSessions.ts";
import { escapeHtml as esc } from "./companionPresentation.ts";
import { sendBgMessage } from "./storage.ts";
import type { PageContext, WebHighlightItem, PageAskResponse } from "./types.ts";

export interface StudyPage {
  locate: (id: string, url: string) => Promise<boolean>;
  selection: (url: string) => Promise<string>;
}
const TEMP = "sip-study:temporary";
type Quote = Pick<WebHighlightItem, "id" | "quoteOrig" | "quoteZh" | "note">;
type Turn = { question: string; answer: string };
type Thread = { temporary: boolean; draft: string; turns: Turn[]; pending?: string; failed?: string; error?: string };
interface Study {
  quotes: Quote[];
  selectionError?: string;
  first?: string;
  second?: string;
  threads: Map<string, Thread>;
  loading?: boolean;
  loadError?: string;
  practice?: string;
  notice?: { id: string; text: string; error?: boolean };
  update?: () => void;
}

const pages = new WeakMap<CompanionSession, Study>();
const explain = "用通俗的话讲解这句原文，指出最容易误解的地方。";
const compare = "对读甲、乙两段原文。分别说明观点，指出相同点和差异。证据不足时请说明。";

export function pageQuotes(items: WebHighlightItem[], url: string): Quote[] {
  const ids = new Set<string>();
  const source = companionSourceKey(url);
  return items.filter(item => {
    if (typeof item?.id !== "string" || !item.id.trim() || item.id === TEMP || item.id.length > 256 || ids.has(item.id)
        || typeof item.externalId !== "string" || !item.externalId.startsWith("ext-hl:") || item.externalId === item.id
        || typeof item.sourceUrl !== "string" || companionSourceKey(item.sourceUrl) !== source
        || typeof item.quoteOrig !== "string" || !item.quoteOrig.trim()) return false;
    ids.add(item.id);
    return true;
  }).slice(0, 80).map(({id, quoteOrig, quoteZh, note}) => ({
    id, quoteOrig, quoteZh: typeof quoteZh === "string" ? quoteZh : "", note: typeof note === "string" ? note : "",
  }));
}

async function load(state: Study, url: string) {
  if (state.loading) return;
  state.loading = true;
  state.loadError = undefined;
  state.notice = undefined;
  state.update?.();
  try {
    const r = await sendBgMessage<{ok: boolean; highlights?: WebHighlightItem[]; error?: string}>({
      type: "SIP_HIGHLIGHTS_BY_URL", url,
    });
    if (!r?.ok || !Array.isArray(r.highlights)) throw new Error(r?.error || "未读到划线，请确认 Sip 已启动并配对。");
    const quotes = pageQuotes(r.highlights, url);
    const tmp = state.quotes.find(q => q.id === TEMP);
    if (tmp) quotes.unshift(tmp);
    if (!quotes.some(q => q.id === state.first)) state.first = quotes[0]?.id;
    if (state.first === state.second || !quotes.some(q => q.id === state.second)) state.second = undefined;
    state.quotes = quotes;
  } catch (e) {
    state.loadError = e instanceof Error ? e.message : "读取划线失败，请重新连接 Sip。";
  } finally {
    state.loading = false;
    state.update?.();
  }
}

async function ask(state: Study, thread: Thread, page: PageContext, quotes: Quote[], value: string) {
  const question = value.trim();
  if (!question || thread.pending || question.length > 1000) return;
  thread.pending = question;
  thread.error = thread.failed = undefined;
  if (thread.draft.trim() === question) thread.draft = "";
  state.update?.();
  try {
    // 桌面伴读最多读取 9000 字。对读时先限制每条长度，避免第二条被静默截断。
    const r = await sendBgMessage<PageAskResponse>({
      type: "SIP_AI_ASK", url: page.url, title: page.title,
      text: quotes.map((q,i) => (i ? "乙" : "甲") + "（原文）\n" + q.quoteOrig).join("\n\n"),
      question,
      history: thread.turns.slice(-3).flatMap(t => [
        {role: "user", content: t.question}, {role: "assistant", content: t.answer},
      ]),
    });
    if (!r?.ok || typeof r.answer !== "string" || !r.answer.trim()) throw new Error(r?.error || "没有收到回答，请检查 Sip 的 AI 设置。");
    thread.turns.push({question, answer: r.answer});
  } catch (e) {
    thread.failed = question;
    thread.error = e instanceof Error ? e.message : "暂时无法回答，请重试。";
  } finally {
    thread.pending = undefined;
    state.update?.();
  }
}

async function practice(state: Study, id: string) {
  if (id === TEMP || state.practice) return;
  state.practice = id;
  state.notice = undefined;
  state.update?.();
  try {
    const r = await sendBgMessage<{ok?: boolean; highlightId?: string; error?: string}>({
      type: "SIP_HIGHLIGHT_PRACTICE", id,
    });
    if (!r?.ok || r.highlightId !== id) throw new Error(r?.error || "未能打开指定练习，请刷新划线后重试。");
    state.notice = { id, text: "已发送到 Sip，去学习助理作答。" };
  } catch (e) {
    state.notice = { id, text: e instanceof Error ? e.message : "请检查 Sip 连接。", error: true };
  } finally {
    state.practice = undefined;
    state.update?.();
  }
}

function quoteCard(q: Quote, index: number, state: Study, actions?: StudyPage): string {
  const temp = q.id === TEMP;
  const caption = temp ? "临时选文" : index ? "对读原句" : "本页划线";
  const options = state.quotes.map((other, i) => {
    if (index && other.id === state.first) return "";
    const preview = Array.from(other.quoteOrig.trim().replace(/\s+/g," ")).slice(0, 38).join("");
    return `<option value="${i}" ${q === other ? "selected" : ""}>${i+1} · ${esc(preview)}</option>`;
  }).join("");
  return `<div class="cb-card cs-quote">
    <div class="cs-row"><strong>${caption}</strong>
      ${state.quotes.length > 1 ? `<label class="cs-picker">${state.quotes.indexOf(q)+1} / ${state.quotes.length} ▾
        <select aria-label="${caption}" data-select="${index}">${options}</select></label>` : ""}
      ${actions && !temp ? `<button class="cs-link" data-locate="${index}">定位原文</button>` : ""}
      ${index ? '<button class="cs-link" data-remove>移除对读</button>' : ""}</div>
    <blockquote>${esc(q.quoteOrig)}</blockquote>
    ${q.quoteZh || q.note ? `<details><summary>查看译文与批注</summary>
      ${q.quoteZh ? `<p>${esc(q.quoteZh)}</p>` : ""}${q.note ? `<p>批注 · ${esc(q.note)}</p>` : ""}</details>` : ""}
    <div class="cs-row">${temp ? '<button class="cs-link" data-clear>清除临时选文</button>' : `<button class="cb-btn-sec" data-practice="${index}" ${state.practice ? "disabled" : ""}>
      ${state.practice === q.id ? "发送中…" : "在 Sip 考考我"}</button>`}
      ${!index && !state.second && state.quotes.length > 1 ? '<button class="cs-link" data-pair>＋ 加一句对读</button>' : ""}</div>
    ${state.notice?.id === q.id ? `<div role="status" class="cb-foot-note ${state.notice.error ? "err" : ""}">${esc(state.notice.text)}</div>` : ""}
  </div>`;
}

export function mountStudy(root: HTMLElement, session: CompanionSession, page: PageContext, actions?: StudyPage) {
  const state: Study = pages.get(session) ?? {quotes: [], threads: new Map()};
  pages.set(session, state);
  function clearTemporary() {
    state.quotes = state.quotes.filter(q => q.id !== TEMP);
    for (const [key, thread] of state.threads) {
      if (thread.temporary) state.threads.delete(key);
    }
    if (state.first === TEMP) state.first = state.second || state.quotes[0]?.id;
    state.second = undefined;
    state.selectionError = undefined;
  }
  let currentKey = "";
  let reading = false;
  function bindHeader() {
    root.querySelector("[data-reload]")?.addEventListener("click", () => void load(state, page.url));
    const use = root.querySelector<HTMLButtonElement>("[data-selection]");
    if (!use || !actions) return;
    use.onmousedown = e => e.preventDefault();
    use.onclick = async e => {
      if (!e.isTrusted || reading) return;
      reading = true;
      const text = await actions.selection(page.url).catch(() => "");
      reading = false;
      if (!root.isConnected || state.update !== render || state.loading) return;
      if (typeof text !== "string" || !text.trim() || Array.from(text).length > 8970) {
        state.selectionError = "请先在网页正文中选一小段文字，再点「用网页选文」。";
      } else {
        // 原句可在一页出现多次。不能只凭文本把临时选区绑定到某条已保存的划线。
        const found = state.quotes.find(q => q.id === TEMP && q.quoteOrig === text);
        if (!found) {
          clearTemporary();
          state.quotes.unshift({id: TEMP, quoteOrig: text});
        }
        state.first = TEMP;
        state.second = undefined;
        state.selectionError = undefined;
        state.notice = undefined;
      }
      render();
    };
  }
  function render() {
    if (!root.isConnected) return;
    const open = Array.from(root.querySelectorAll<HTMLDetailsElement>("details")).map(el => el.open);
    const input = root.querySelector<HTMLInputElement>("[data-follow]");
    const oldThread = currentKey;
    const restore = input && input === (root.getRootNode() as Document | ShadowRoot).activeElement;
    const selection = restore ? [input.selectionStart, input.selectionEnd] : null;
    const first = state.quotes.find(q => q.id === state.first);
    const second = state.quotes.find(q => q.id === state.second);
    const heading = `<div class="cs-title">${esc(page.title || page.url)}</div><div class="cs-row">
      ${actions ? `<button class="cb-btn-sec" data-selection ${state.loading ? "disabled" : ""}>用网页选文</button>` : ""}
      <button class="cs-link" data-reload ${state.loading ? "disabled" : ""}>刷新划线</button></div>
      ${state.selectionError ? `<div role="status" class="cb-muted">${esc(state.selectionError)}</div>` : ""}`;
    if (state.loading || !first || (state.loadError && first.id !== TEMP)) {
      root.innerHTML = heading + `<div class="cb-card" role="status">${state.loading ? "正在读取本页划线…" :
        state.loadError ? esc(state.loadError) : "<strong>先选一句值得再读的话</strong>选中网页正文，点「用网页选文」就能提问。想让 Sip 出题，在选区卡按 H 保存，再刷新划线。"}
        </div>`;
      bindHeader();
      return;
    }
    const quotes = second ? [first, second] : [first];
    const key = JSON.stringify(quotes.map(q => [q.id, q.quoteOrig]));
    currentKey = key;
    const thread: Thread = state.threads.get(key) ?? {temporary: quotes.some(q => q.id === TEMP), turns: [], draft: ""};
    state.threads.set(key, thread);
    const sameThread = oldThread === key;
    const long = quotes.reduce((sum,q) => sum + Array.from(q.quoteOrig).length, 0) > 8970;
    const blocked = long || !!thread.pending;
    const prompt = second ? compare : explain;
    root.innerHTML = heading + quotes.map((q, i) => quoteCard(q, i, state, actions)).join("") +
      `<div class="cb-card cs-conversation">
        <div class="cs-row"><strong>问学习助理</strong>
        <button class="cb-btn-pri" data-explain ${blocked ? "disabled" : ""}>${second ? "对读两句" : "讲解原句"}</button></div>
        ${thread.turns.map(t => `<div class="cs-question">${esc(t.question)}</div><div class="cs-answer">${esc(t.answer)}</div>`).join("")}
        <div role="status">${thread.pending ? '<span class="cb-spinner"></span> 正在读原句…' : ""}
        ${thread.failed ? `<div class="cb-foot-note err">${esc(thread.failed)}<br>${esc(thread.error || "")}
          <button class="cb-chip" data-retry>重试</button></div>` : ""}</div>
        <form class="cb-ask-row"><input class="cb-input" data-follow maxlength="1000" aria-label="问原句" placeholder="${second ? "这两句有矛盾吗？" : "关于这句原文，继续问…"}">
          <button class="cb-btn-sec" ${blocked ? "disabled" : ""}>发送</button></form>
        <span class="cb-muted">${long ? "引文太长，请换一条较短的划线。" : "提问时会将所选原句、标题、网址和本组问答交给 Sip 配置的 AI。译文和批注仅供查看。"}</span>
      </div>`;
    bindHeader();
    root.querySelector("[data-clear]")?.addEventListener("click", () => { clearTemporary(); render(); });
    const change = (id?: string) => {
      state.notice = undefined;
      state.second = id;
      render();
    };
    root.querySelector("[data-pair]")?.addEventListener("click", () => change(state.quotes.find(q => q !== first)?.id));
    root.querySelector("[data-remove]")?.addEventListener("click", () => change());
    root.querySelectorAll<HTMLSelectElement>("[data-select]").forEach(select => {
      select.onchange = () => {
        const q = state.quotes[Number(select.value)];
        if (!q) return;
        if (select.dataset.select === "0") {
          state.first = q.id;
          change(q === second ? first.id : second?.id);
        } else change(q.id);
      };
    });
    root.querySelectorAll<HTMLButtonElement>("[data-practice]").forEach(btn => {
      btn.onclick = e => {
        if (e.isTrusted && root.isConnected) void practice(state, quotes[Number(btn.dataset.practice)].id);
      };
    });
    root.querySelectorAll<HTMLButtonElement>("[data-locate]").forEach(btn => {
      btn.onclick = async () => {
        const id = quotes[Number(btn.dataset.locate)].id;
        const located = await actions?.locate(id, page.url).catch(() => false);
        if (!root.isConnected || key !== currentKey) return;
        if (located) {
          if (state.notice?.id === id) { state.notice = undefined; render(); }
          return;
        }
        state.notice = {id, text: "没有定位到原句，请确认网页标注已开启、原文未变化。", error: true};
        state.update?.();
      };
    });
    if (sameThread) root.querySelectorAll<HTMLDetailsElement>("details").forEach((el,i) => { el.open = !!open[i]; });
    const follow = root.querySelector<HTMLInputElement>("[data-follow]")!;
    follow.value = thread.draft;
    follow.oninput = () => { thread.draft = follow.value; };
    if (selection && sameThread) {
      follow.focus({preventScroll:true});
      follow.setSelectionRange(selection[0], selection[1]);
    }
    const submit = (value: string) => {
      if (blocked || !root.isConnected || !value.trim()) return;
      void ask(state, thread, page, quotes, value).then(() => {
        if (root.isConnected && key === currentKey) root.querySelector("[data-follow]")?.scrollIntoView?.({block:"nearest"});
      });
    };
    root.querySelector("form")!.onsubmit = e => { e.preventDefault(); submit(follow.value); };
    root.querySelector("[data-explain]")?.addEventListener("click", () => submit(prompt));
    root.querySelector("[data-retry]")?.addEventListener("click", () => submit(thread.failed || ""));
  }
  state.update = render;
  if (state.loading) render();
  else void load(state, page.url);
  return () => { if (state.update === render) state.update = undefined; };
}
