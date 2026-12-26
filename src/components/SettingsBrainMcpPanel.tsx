/**
 * [INPUT]: SettingsJump 接收设置卡片位置。sipApi 的本地 MCP 状态、实际握手和分块工具查询与 Sip Doctor 诊断接口，NSH 语言和剪贴板。
 * [OUTPUT]: SettingsBrainMcpSection 提供读写双令牌安装指引、可展开的 MCP 能力提问示例与 Sip Doctor 脱敏诊断卡片。分开显示自检和外部请求计数。
 * [POS]: 按工具 ID 匹配界面文案，并承载只读/读写令牌隔离与本地健康自检。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { settingAnchor } from "./SettingsJump";
import { Clipboard, computed, signal, Text, View } from "nsh";
import { sipApi } from "../api/client";
import { notify } from "../store/appStore";
import { resolvedUiLocale, t } from "../utils/i18n";
import type { DiagnosticsReport, McpStatusPayload, RearviewEntry, RearviewStats } from "../types";
import { Copy } from "./Icons";
import { SipButton } from "./SipButton";

const examples:Record<string,Record<string,[string,string]>>={
  zh:{
    sip_search_knowledge:["搜索阅读记录","帮我找出文章、书摘、播客和电子书里关于习惯养成的最新内容。"],
    sip_fetch_content:["一步抓任意内容","读取 Lex Fridman:latest 的导读、精读和逐字稿并总结重点。"],
    sip_research:["跨平台情报研究","跨本地库、Reddit、HN、YouTube 和 GitHub 调研 AI Agent 最新进展并给引用清单。"],
    sip_translate:["翻译单集或文章","把 Lex Fridman:latest 翻译成中英双语字幕。"],
    sip_generate_cards:["生成知识卡片","把这一期播客或文章提炼成 6 张 3:4 社交知识卡片。"],
    sip_run_pipeline:["一键内容流水线","一次抓取这篇文章并自动完成翻译、总结和导出 EPUB。"],
    sip_list_highlights:["整理划线","列出我最近的 10 条划线和整篇笔记，按主题归类。"],
    sip_get_document:["读任意内容","打开刚才找到的文章、播客单集或电子书，结合我的批注总结重点。"],
    sip_get_ambient_connections:["找相关笔记","我在写一篇关于专注力的文章，哪些旧笔记值得参考？"],
    sip_discover_web:["全网实时检索","帮我搜 Reddit 上最新关于 AI Agent 的讨论，再搜 YouTube 上的 Rust 教程。"],
    sip_get_hn:["看 Hacker News 热帖","拉取今天 Hacker News 首页热帖，并打开最火那条的讨论。"],
    sip_list_episodes:["查最新播客","列出 Lex Fridman 最新 5 期播客，标出哪些有 AI 导读和逐字稿。"],
    sip_get_episode:["精读播客单集","读取 Lex Fridman 最新一期播客的导读、精读和双语逐字稿并总结核心观点。"],
    sip_subscribe:["万能订阅","帮我订阅这个 YouTube 频道或 Reddit 板块到「AI 研究」分组。"],
    sip_unsubscribe:["退订清理","列出我最近没更新的订阅源，并退订我指定的那几个。"],
    sip_save_url:["抓取并剪藏网页","把这篇网页链接抓取到本地剪藏并保留图片，之后方便编成 EPUB。"],
    sip_export_epub:["编成 EPUB 电子书","把我指定的几篇文章、播客精读和网页链接打包成一本带封面的 EPUB 书并加入书架。"],
    sip_export_knowledge:["导出到 Obsidian / Kindle / Anki","把带划线的文章导出到 Obsidian，或把生词同步到 Anki。"],
    sip_list_books:["查书架与微信读书","列出我正在读的电子书和微信读书里最近同步的书。"],
    sip_list_vocab:["查看待复习生词","列出今天待复习的 20 个生词，带我快速过一遍。"],
    sip_get_daily_briefing:["读取今日早报","打开今天的 Sip 每日早报，帮我提炼最值得精读的 3 条。"],
    sip_get_learning_stats:["查看学习统计","汇总我这个月的阅读、听播客、看视频和划线数据。"],
    sip_add_highlight:["保存金句","把「每天留十分钟，回顾今天读过的内容」存到 Sip。"],
    sip_add_rss_subscription:["添加订阅源","帮我订阅 https://blog.qiaomu.ai/rss.xml 到「AI 与产品」分组。"],
    sip_add_vocab:["加入生词本","把单词 serendipity 和例句存入我的 Sip 生词本。"],
    sip_trigger_sync:["立即跨设备同步","帮我触发一次 Sip 的全量跨设备同步。"],
    sip_run_diagnostics:["运行健康自检","检查一下当前 Sip 的数据库、资源校验、同步和 MCP 是否正常。"],
  },
  en:{
    sip_search_knowledge:["Search your library","Find the latest articles, quotes, podcast notes and books on building habits."],
    sip_fetch_content:["One-shot fetch","Fetch Lex Fridman:latest guide, deep-read, and transcript in one call."],
    sip_research:["Cross-platform research","Research AI agents across local library, Reddit, HN, YouTube and GitHub with citations."],
    sip_translate:["Translate content","Translate Lex Fridman:latest into bilingual Chinese subtitles."],
    sip_generate_cards:["Generate knowledge cards","Distill this episode or article into 6 shareable 3:4 knowledge cards."],
    sip_run_pipeline:["Run content pipeline","Fetch this URL once, summarize it, and compile it into an EPUB ebook."],
    sip_list_highlights:["Organize highlights","Group my 10 most recent highlights and notes by topic."],
    sip_get_document:["Read anything","Open the article, podcast episode, or book I just found and summarize it."],
    sip_get_ambient_connections:["Connect notes","Which of my old notes could help me write about focus?"],
    sip_discover_web:["Search live platforms","Search Reddit for the latest AI agent discussions and YouTube for Rust tutorials."],
    sip_get_hn:["Read Hacker News","Fetch today's Hacker News frontpage and open the top discussion."],
    sip_list_episodes:["Latest podcast episodes","List the 5 latest Lex Fridman episodes with guide and transcript status."],
    sip_get_episode:["Deep-read an episode","Read the guide, deep-read, and bilingual transcript of the latest Lex Fridman episode."],
    sip_subscribe:["Universal subscribe","Subscribe to this YouTube channel or subreddit under the AI Research folder."],
    sip_unsubscribe:["Unsubscribe sources","List stale subscriptions and unsubscribe the ones I pick."],
    sip_save_url:["Clip a web page","Save and archive this URL with localized images into my Sip clippings."],
    sip_export_epub:["Compile EPUB digest","Bundle these articles, podcast guides, and URLs into one styled EPUB 3 ebook on my bookshelf."],
    sip_export_knowledge:["Export to Obsidian / Kindle / Anki","Export my highlighted articles to Obsidian or sync vocabulary to Anki."],
    sip_list_books:["Browse bookshelf","List the ebooks I am currently reading and recently synced WeRead books."],
    sip_list_vocab:["Review vocabulary","Show the 20 due vocabulary words from my FSRS notebook."],
    sip_get_daily_briefing:["Daily briefing","Open today's Sip Daily Briefing and highlight the top 3 reads."],
    sip_get_learning_stats:["Learning stats","Summarize my reading, listening, watching, and highlighting stats this month."],
    sip_add_highlight:["Save a quote","Save ‘Spend ten minutes reviewing what you read today’ to Sip."],
    sip_add_rss_subscription:["Subscribe to a feed","Subscribe to https://blog.qiaomu.ai/rss.xml in Sip."],
    sip_add_vocab:["Add vocabulary","Add the word serendipity with an example to my Sip vocabulary list."],
    sip_trigger_sync:["Trigger sync","Run a Sip multi-device sync now."],
    sip_run_diagnostics:["Run Sip Doctor","Check Sip database, asset manifest, sync, and MCP health."],
  },
};
function copyFor(name:string){
  const lang=resolvedUiLocale().split(/[-_]/)[0];
  return examples[lang]?.[name]||examples.zh[name];
}
const card="rounded-2xl border border-border bg-card p-5 gap-3";
const heading="text-[15px] font-semibold text-foreground";
const hint="text-[12px] leading-[19px] text-[#716C65] dark:text-[#BFB9B0]";
export function SettingsBrainMcpSection(){
  const info=signal<McpStatusPayload|null>(null);
  const expandedExamples=signal(false);
  const prompts=computed(()=>(info()?.tools || []).filter(tool=>!!copyFor(tool.name)));
  const previewCount=3;
  const advanced=signal(false), testing=signal(false), status=signal("");
  const diagnosing=signal(false), diagReport=signal<DiagnosticsReport|null>(null), diagError=signal("");
  const rearviewStats=signal<RearviewStats|null>(null);
  const rearviewRecent=signal<RearviewEntry[]>([]);
  const freezing=signal(false), freezeStatus=signal("");
  void sipApi.getMcpStatus().then(res=>info.set(res)).catch(()=>status.set("未能读取连接信息，请重新打开 Sip。"));
  void sipApi.getRearview(5).then(res=>{rearviewStats.set(res.stats);rearviewRecent.set(res.recent);}).catch(()=>{});
  async function copy(value:string){
    try {
      if(await Clipboard.write({text:value})==="failed")throw new Error();
      notify(t("common.copied"));
    }catch{notify(t("common.copyFailed"),"error");}
  }
  function instructions(){
    const path=info()?.configFile;
    if(!path)return;
    return copy(`请帮我在这台电脑上把 Sip 接入当前 Agent。先检查当前客户端是否支持连接本机的 Streamable HTTP MCP 和自定义 Authorization 请求头。不支持就说明原因，不要对外开放服务。读取本机配置文件「${path}」中的 url 和 authorization（如仅需只读权限，可改用 readOnlyAuthorization），确认地址只指向本机。按当前客户端的配置格式添加或更新名为 sip 的 MCP，Authorization 使用文件中的完整值。保留其他配置，不要在聊天或日志中展示密钥，不要提交到项目。完成后只列出工具名验证连接，不读取我的笔记。如需手动授权或重启，请告诉我。`);
  }
  async function test(){
    if(testing())return;
    testing.set(true);
    status.set("正在连接本机服务并读取工具列表…");
    try {
      const res=await sipApi.selfTestMcp();
      info.set(res.status);
      status.set(res.ok?`本机连接正常，已完成初始化并读取 ${res.toolsCount} 个工具。`:"未能读取工具列表，请重试。");
    }catch{status.set("本机 MCP 测试失败，请检查服务地址并重试。");}
    finally{testing.set(false);}
  }
  async function runDoctor(){
    diagnosing.set(true);
    diagError.set("");
    try {
      const res=await sipApi.runDiagnostics();
      diagReport.set(res);
      if(res.rearviewStats)rearviewStats.set(res.rearviewStats);
      if(res.rearviewRecent)rearviewRecent.set(res.rearviewRecent.slice(-5));
    }catch(e){
      diagError.set("诊断失败："+String(e));
    }finally{
      diagnosing.set(false);
    }
  }
  async function exportRearviewSnapshot(){
    if(freezing())return;
    freezing.set(true);
    freezeStatus.set("");
    try {
      const snap=await sipApi.freezeRearview(100);
      rearviewStats.set(snap.stats);
      await Clipboard.write({text:snap.snapshotText});
      freezeStatus.set(`已复制脱敏快照（${snap.count} 条）并保存至本机。`);
      notify("已导出并复制 Rearview 脱敏足迹快照");
    }catch(e){
      freezeStatus.set("导出失败："+String(e));
    }finally{
      freezing.set(false);
    }
  }
  return <View class="gap-4">
    <View testID="settings-target-mcp" ref={settingAnchor("mcp")} class={card}>
      <View class="flex-row items-center justify-between gap-3">
        <Text class={heading}>将 Sip 连接到 AI 助手</Text>
        <SipButton testID="mcp-instructions" label="复制给 Agent 安装" icon={Copy} variant="primary" onPress={instructions}
          disabled={()=>!info()?.running||!info()?.configFile}/>
      </View>
      <Text class={hint}>复制说明给本机 AI 助手（Claude Code / Codex / Antigravity）即可接入 Sip MCP，使用时保持应用打开。</Text>
      <View class="flex-row items-center gap-2">
        <SipButton testID="mcp-more" size="xs" variant="ghost" label={()=>advanced()?"收起高级设置":"高级设置"} onPress={()=>advanced.update(v=>!v)}/>
        <If when={advanced()}><SipButton label="测试 MCP" loading={testing} size="xs" onPress={test}/></If>
      </View>
      <If when={!!status()}><Text class={hint}>{status()}</Text></If>
      <If when={advanced()&&!!info()?.running}>
        <Text class={hint}>服务地址　{info()?.endpointUrl}</Text>
        <Text class={hint}>配置文件　{info()?.configFile}</Text>
        <Text class={hint}>含访问密钥，仅用于本机配置，请勿分享。</Text>
        <View class="flex-row flex-wrap items-center gap-2">
          <SipButton size="xs" label="复制 Claude Code 命令（读写）" onPress={()=>{
            const s=info()!;
            void copy(`claude mcp add --transport http sip "${s.endpointUrl}" --header "Authorization: Bearer ${s.token}"`);
          }}/>
          <If when={!!info()?.readOnlyToken}>
            <SipButton size="xs" variant="secondary" label="复制 Claude Code 命令（仅只读）" onPress={()=>{
              const s=info()!;
              void copy(`claude mcp add --transport http sip "${s.endpointUrl}" --header "Authorization: Bearer ${s.readOnlyToken}"`);
            }}/>
          </If>
          <SipButton size="xs" variant="secondary" label="复制 JSON 配置" onPress={()=>{
            const s=info()!;
            void copy(JSON.stringify({mcpServers:{sip:{url:s.endpointUrl,headers:{Authorization:"Bearer "+s.token}}}},null,2));
          }}/>
        </View>
      </If>
    </View>
    <View testID="settings-target-doctor" ref={settingAnchor("doctor")} class={card}>
      <View class="flex-row items-center justify-between gap-3">
        <View class="gap-0.5">
          <Text class={heading}>Sip Doctor 健康自检</Text>
          <Text class={hint}>检测数据库、内置资源、MCP、同步与网络状态（已脱敏）。</Text>
        </View>
        <View class="flex-row items-center gap-2">
          <SipButton testID="sip-doctor-run" size="xs" variant="secondary" label="运行自检" loading={diagnosing} onPress={runDoctor}/>
          <If when={!!diagReport()}>
            <SipButton testID="sip-doctor-copy" size="xs" variant="ghost" icon={Copy} label="复制报告" onPress={()=>copy(diagReport()!.markdown)}/>
          </If>
        </View>
      </View>
      <If when={!!diagError()}>
        <Text class="text-[12px] text-red-600 dark:text-red-400">{diagError()}</Text>
      </If>
      <If when={!!diagReport()}>
        <View class="gap-2 border-t border-border pt-3">
          <Each of={diagReport()?.checks||[]}>{chk=>
            <View class="flex-row items-start justify-between gap-3">
              <View class="flex-1 gap-0.5">
                <Text class="text-[12px] font-medium text-foreground">
                  {chk().label}{chk().code ? ` (${chk().code})` : ""}
                </Text>
                <Text class={hint}>{chk().summary}</Text>
                <If when={chk().id==="mcp" && chk().status==="ok" && !!chk().detail}>
                  <Text class={hint}>{chk().detail}</Text>
                </If>
              </View>
              <Text class={`text-[11px] font-medium px-2 py-0.5 rounded-full ${
                chk().status==="ok"
                  ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : chk().status==="warn"
                    ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "bg-red-500/10 text-red-700 dark:text-red-300"
              }`}>
                {chk().status==="ok" ? "正常" : chk().status==="warn" ? "提示" : "异常"}
              </Text>
            </View>
          }</Each>
        </View>
      </If>
      <View class="gap-2 border-t border-border pt-3">
        <View class="flex-row items-center justify-between gap-3">
          <View class="flex-1 gap-0.5">
            <Text class="text-[12px] font-medium text-foreground">本地足迹账本（Rearview）</Text>
            <Text class={hint}>
              {() => {
                const st = rearviewStats();
                if (!st) return "封闭词表与分钟级 UTC 时间戳，零隐私正文，零自动上传。";
                return `共 ${st.total} 条 · ✓ ${st.ok} · ! ${st.fail} · ? ${st.unknown}（零自动上传）`;
              }}
            </Text>
          </View>
          <SipButton testID="sip-rearview-freeze" size="xs" variant="secondary" label="导出脱敏快照" loading={freezing} onPress={exportRearviewSnapshot}/>
        </View>
        <If when={!!freezeStatus()}>
          <Text class={hint}>{freezeStatus()}</Text>
        </If>
        <If when={rearviewRecent().length > 0} else={<Text class={hint}>暂无足迹记录；运行自检、刷新订阅或调用 MCP 后自动记录匿名路点。</Text>}>
          <View selectable class="rounded-xl bg-muted/60 px-3 py-2 gap-1">
            <Each of={rearviewRecent()}>{entry =>
              <Text class="font-mono text-[11px] leading-[16px] text-foreground/85">
                {`${entry().ts}  ${entry().id}  ${entry().chain} ${entry().receipt}`}
              </Text>
            }</Each>
          </View>
        </If>
      </View>
    </View>
    <If when={prompts().length > 0}>
    <View class={card}>
      <View class="flex-row items-center justify-between gap-3">
        <Text class={heading}>{t("settings.tryPrompt")}</Text>
        <If when={prompts().length > previewCount}>
          <SipButton testID="mcp-examples-toggle" size="sm" variant="secondary"
            label={()=>expandedExamples() ? t("settings.fewerExamples") : t("settings.seeExamples",{ count: prompts().length })}
            onPress={()=>expandedExamples.update(v=>!v)} />
        </If>
      </View>
      <Each of={expandedExamples() ? prompts() : prompts().slice(0,previewCount)}>{tool=>
        <View class="flex-row items-center gap-3 border-t border-border pt-3">
          <View class="flex-1 gap-1">
            <View class="flex-row items-center gap-2">
              <Text class="text-[13px] font-medium text-[#33302B] dark:text-[#F0EDE7]">{copyFor(tool().name)[0]}</Text>
              <Text class="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                {tool().annotations?.readOnlyHint===false ? t("settings.readWrite") : t("settings.readOnly")}
              </Text>
            </View>
            <Text class={hint}>{copyFor(tool().name)[1]}</Text>
          </View>
          <SipButton size="xs" variant="ghost" label={()=>t("settings.copyExample")} icon={Copy} onPress={()=>copy(copyFor(tool().name)[1])}/>
        </View>
      }</Each>
    </View>
    </If>
  </View>;
}
