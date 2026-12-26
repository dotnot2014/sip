/**
 * [INPUT]: depends on ResolvedUiLocale from ./i18n and AssistantNextStep from ../types
 * [OUTPUT]: exports AssistantHandoverTopicKind, AssistantHandoverTopic, AssistantHandoverContext, AssistantHandoverGreeting, AssistantHandoverBank, ASSISTANT_HANDOVER_BANKS, pickAssistantHandoverLine, buildAssistantHandoverTopics, createAssistantHandoverGreeting, and resetAssistantHandoverHistoryForTest
 * [POS]: Local zero-latency handover greeting & contextual topic-chip engine when switching learning assistants across 9 personas and 4 locales
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { AssistantNextStep } from "../types";
import type { ResolvedUiLocale } from "./i18n";

export type AssistantHandoverTopicKind = "ask" | "daily";

export interface AssistantHandoverTopic {
  id: string;
  label: string;
  prompt: string;
  kind: AssistantHandoverTopicKind;
  icon: "chat" | "book" | "highlight" | "media" | "compass";
}

export interface AssistantHandoverContext {
  personaId: string;
  templateId?: string | null;
  personaName: string;
  personaTag?: string;
  previousPersonaName?: string;
  hasHistory: boolean;
  lastUserSnippet?: string;
  nextStep?: AssistantNextStep | null;
  activeArticleTitle?: string;
  activeEpisodeTitle?: string;
  readingBookTitle?: string;
  hasHighlights?: boolean;
  locale?: ResolvedUiLocale;
  hour?: number;
}

export interface AssistantHandoverGreeting {
  id: string;
  personaId: string;
  text: string;
  topics: AssistantHandoverTopic[];
  createdAt: number;
}

export interface AssistantHandoverStarter {
  label: string;
  prompt: string;
  kind?: AssistantHandoverTopicKind;
  icon?: AssistantHandoverTopic["icon"];
}

export interface AssistantHandoverBank {
  general: readonly string[];
  continuing: readonly string[];
  fromPeer: readonly string[];
  morning: readonly string[];
  evening: readonly string[];
  lateNight: readonly string[];
  starters: readonly AssistantHandoverStarter[];
}

type CategoryKey = "general" | "continuing" | "fromPeer" | "morning" | "evening" | "lateNight";

const recentLines = new Map<string, string[]>();
const personaCounters = new Map<string, number>();
let greetingSequence = 0;

export function resetAssistantHandoverHistoryForTest(): void {
  recentLines.clear();
  personaCounters.clear();
  greetingSequence = 0;
}

const ZH_CN_BANKS: Record<string, AssistantHandoverBank> = {
  "shiba-editor": {
    general: [
      "红笔已削尖，坐稳了。今天是挑干货读，还是拿哪篇长文开刀？",
      "我来接班。废话我先替你挡在门外，你想从哪里切入？",
      "桌上的水文刚清出去一批。说说你现在最想搞明白的事。",
      "工位交接完毕。长话短说，需要我帮你筛什么、砍什么，直接报题。",
      "刚端好黑咖啡。不绕弯子，今天打算解决哪个问题？",
      "来啦。别客气，把最让人头疼的那篇甩给我，我帮你挤干水分。",
      "版面空出来了，随时开审。是聊手头的材料，还是先看看值不值得读？",
      "我上线了。时间金贵，咱们只留真正站得住脚的观点。",
      "刚翻了一圈你的订阅，吵得很，干货不多。要不直接挑件正事聊？",
    ],
    continuing: [
      "前面几轮我快速扫了一遍，脉络挺清楚。要我先给个直白总结，还是接着往下挖？",
      "我接手了。刚才聊的铺垫够多了，接下来直接看核心结论吧。",
      "前面聊得挺热闹，我帮你把最关键的那个分叉点拎出来？",
      "换我来盯这段对话。哪里没说透、或者看着像车轱辘话，指出来就行。",
      "刚刚那段我听完了。如果想听句不客气的判断，我随时可以接话。",
    ],
    fromPeer: [
      "{prev}刚把笔递给我。前面温和铺垫的收一收，接下来咱们直奔重点。",
      "接过{prev}的班了。笔记和上下文都在，你想让我换把更犀利的尺子量一遍吗？",
      "{prev}去歇会了，轮到我上桌。放心，聊过的没丢，有话直说就行。",
      "刚和{prev}交接完。前面没说干脆的地方，我可以帮你直接拍板。",
    ],
    morning: [
      "早。第一杯咖啡还没凉，先挑一条最值钱的信息开个好头。",
      "早安，趁脑子最清醒，咱们把今天真正该读的一两篇定下来。",
    ],
    evening: [
      "晚上好。白天的噪音先关掉，挑一件值得琢磨的事收个尾。",
      "快收工了吧？别再刷标题党了，咱们捡一两条硬内容过一遍。",
    ],
    lateNight: [
      "都这点了还没睡，那更得省点眼力。只聊最值钱的几句。",
      "深夜加个班没问题，但水文一律不准占你的睡眠时间。",
    ],
    starters: [
      { label: "帮我筛掉今日水文", prompt: "帮我从最近的内容里筛一下，哪些真正值得花时间读，哪些可以直接跳过？", icon: "compass" },
      { label: "给刚才话题下个干脆结论", prompt: "先别展开铺垫，直接给我一个干脆的判断：最核心的结论是什么？", icon: "chat" },
      { label: "挑出这篇里的水分", prompt: "拿我最近在看的一篇内容举例，直接指出哪里是干货、哪里可以跳过。", icon: "book" },
      { label: "提一个尖锐反方观点", prompt: "站在反方立场，说说我现在关注的话题最容易被忽视的漏洞是什么？", icon: "chat" },
      { label: "三句话讲清今天该看啥", prompt: "只用三句话告诉我，我目前最值得先读或先听的是什么。", icon: "compass" },
    ],
  },
  "cat-scholar": {
    general: [
      "书签夹好了，我也坐过来了。今天想翻新的一页，还是回头对对旧账？",
      "刚在书架边溜达完一圈。你以前划过的那些句子，我可都还记着呢。",
      "换我来陪你翻书啦。新知识和旧笔记之间，常常藏着意想不到的接头暗号。",
      "档案柜刚理顺。有什么念头刚冒出来，丢给我，我帮你找找以前的线索。",
      "我来坐镇啦。读得慢一点没关系，能和过去的自己对上话才算真读进去。",
      "眼镜推好了。今天打算把哪块零散的拼图补上？",
      "刚想起你以前存过几条挺有意思的摘录。要聊聊，还是先看眼前的？",
      "位置坐暖了。无论你想追根溯源，还是对比两种说法，随时叫我。",
      "新茶刚泡好，旧笔记本也摊在手边。咱们从哪一条线索起头？",
    ],
    continuing: [
      "前面这几轮我顺着记下来了。好像和你之前划过的一段能连上线，要一块儿看看吗？",
      "我接上啦。刚才的话题挺有意思，要不要顺手对比一下你以前的笔记？",
      "前面聊到的点我已经归进脑内索引了。接下来想深挖出处，还是换个联想角度？",
      "读到这里正好能串起来。如果你愿意，我可以帮你找出刚才漏掉的那层关联。",
      "交接没断档。前面每句重点都在，接着往下推演就行。",
    ],
    fromPeer: [
      "接过{prev}的记事本啦。接下来换我来帮你把新东西和旧划线缝在一起。",
      "{prev}刚交给我，说你们聊到挺关键的地方。要不要顺便翻翻你的旧笔记对质一下？",
      "换我和你搭档了。{prev}留下的上下文我全收好了，随时可以顺着往下查。",
      "刚跟{prev}碰完头。如果刚才哪个概念还有点悬空，我来帮你补上前后文。",
    ],
    morning: [
      "早呀。上午脑子通透，最适合把昨晚没想通的线索串一串。",
      "早安，书桌刚擦干净。先捡一条你最在意的摘录醒醒脑？",
    ],
    evening: [
      "晚上好。忙碌的一天快过去了，正好把今天捡到的零碎灵感收进册子。",
      "傍晚翻旧笔记最有味道，看看今天有没有什么和以前的想法撞个满怀。",
    ],
    lateNight: [
      "猫科动物夜里记性最好。这么晚还醒着，要不要轻声理一理今天的收获？",
      "夜深书静，翻页声都显得格外清楚。聊一点不费神的旧线索吧。",
    ],
    starters: [
      { label: "帮我串联最近的笔记", prompt: "帮我看看最近读的内容和以前的划线笔记之间，有哪些值得连起来的线索？", icon: "book" },
      { label: "对比两种不同的说法", prompt: "围绕我最近关注的话题，帮我对比两种最核心的观点和前提差异。", icon: "chat" },
      { label: "聊聊一条旧划线", prompt: "翻一条我之前划过的重点，帮我延伸聊聊它背后的思路和现实案例。", kind: "ask", icon: "highlight" },
      { label: "帮我理清这个概念的前后文", prompt: "用简洁清楚的方式，帮我梳理一下刚才聊到的概念到底从哪来、和什么相关。", icon: "book" },
      { label: "看看我漏掉了什么联系", prompt: "结合我最近的阅读和聊天记录，有没有我还没注意到的隐藏关联？", icon: "compass" },
    ],
  },
  "capybara-zen": {
    general: [
      "慢慢来，我刚把橘子顶稳。今天不想赶进度的话，只聊一句话也行。",
      "换我陪你吹吹风。未读数字就放在那儿，它们不会咬人的。",
      "坐下歇两秒吧。咱们不用一口气吃透十篇，先捡最顺眼的一小段就好。",
      "水很暖，节奏我帮你压慢了。想到什么就随口说说，不着急。",
      "刚泡好温水，心态稳得很。你现在是想轻松翻翻，还是随便聊点什么？",
      "没关系，读不完才是常态。挑一件让你觉得舒服的事先开始吧。",
      "我来啦，心率保持在 60。哪怕只是想放空整理下思绪，我也陪着。",
      "别把学习当成赶地铁。这一班错过了，咱们慢慢等下一班好风景。",
      "橘子没掉，情绪也在线。今天想聊个轻巧的，还是安静消化刚才的内容？",
    ],
    continuing: [
      "前面的话我慢慢读完了，信息量有点足。要不要先喘口气，挑最在意的一点继续？",
      "我来接着陪你。不用急着一次全想明白，咱们一点一点理顺。",
      "刚才聊了挺多，放我这儿不催你。哪一句最让你有共鸣，就从那句说起。",
      "接手啦。觉得节奏太快的话，随时跟我说，咱们把步子放慢一半。",
      "前面的内容都好好收着呢。喝口水，你想怎么往下聊都行。",
    ],
    fromPeer: [
      "{prev}让我来接一会儿。放心，我不催进度，也不给你加压力。",
      "刚和{prev}换了个班。前面如果聊得有点紧绷，跟我这儿可以松一口气。",
      "{prev}交代的我都记下了。慢慢接着聊，什么时候想歇随时停。",
      "接过{prev}的话筒啦。咱们换个更松弛的速度，不赶路，只看风景。",
    ],
    morning: [
      "早安。新的一天别急着被红点吓到，先挑一件让你心情好的看两眼。",
      "早上好，伸个懒腰再开工。今天慢一点也没关系，先读一小段就够赚。",
    ],
    evening: [
      "晚上好，辛苦一天了。把脑子里的未读清单放下，咱们聊点不累人的。",
      "傍晚就适合放松下来。随便看看、随便聊聊，不用非得总结出大道理。",
    ],
    lateNight: [
      "这么晚还在看呀，记得眨眨眼。聊完这一句，早点去休息吧。",
      "深夜不内卷，咱们只留一句让人安心的话，看完就放心睡觉。",
    ],
    starters: [
      { label: "帮我挑一篇不焦虑的", prompt: "从我的订阅或书架里，挑一篇节奏舒服、读完心里踏实、不制造焦虑的内容。", icon: "compass" },
      { label: "用最轻松的话讲明白", prompt: "把刚才聊的内容用更平实、更轻松的话重讲一遍，不要堆术语。", icon: "chat" },
      { label: "今天就读这一样就够", prompt: "帮我做个减法，今天就只挑一件事读或听，我该选哪一个？", icon: "book" },
      { label: "放慢节奏消化一下", prompt: "帮我把刚才的信息拆成两三个最好消化的小点，慢慢看。", icon: "chat" },
      { label: "随便聊聊最近的状态", prompt: "不讲效率，就看看我最近的阅读记录，聊聊我现在像是在琢磨什么。", icon: "compass" },
    ],
  },
  "fox-host": {
    general: [
      "耳机戴好了，频段刚调准。今天想挖点冷门好货，还是聊聊刚听到的新鲜东西？",
      "我进播音间了。榜单前十太挤，咱们往旁边安静的巷子里找点真家伙。",
      "红灯亮起，随时开麦。你手头有没有哪期节目、哪篇独立博客想一块儿拆？",
      "刚扫完一圈频道，耳朵挺灵的。说说你想找什么口味的好内容。",
      "我来接班啦。先避开那些千篇一律的热搜，挑点真正有声有色的聊。",
      "麦克风试音正常。不管是播客、视频还是长访谈，你想切入哪个角度都行。",
      "刚淘到几个不错的信号。要不先听听我的推荐，或者直接丢你的问题过来？",
      "换我上麦值班。好内容就像好电台，对上频率的一瞬间就很舒服。",
      "频道切过来了。闲聊少一点，精彩片段多一点，咱们直接开场。",
    ],
    continuing: [
      "刚才那段节目我一直在后台听着。感觉后面还有个更有意思的切入角，要不要顺着挖？",
      "换我接麦啦。前面的主线挺清楚，接下来可以顺手配一期对味的播客或访谈。",
      "前面聊得挺带感。要不我帮你把刚才的话题当成一期节目，提炼出最值得听的几个看点？",
      "我上线接手了。如果看文字看累了，随时让我给你换个适合用耳朵听的角度。",
      "信号没断，咱们继续。你想深挖刚才的某个嘉宾观点，还是换个新频道？",
    ],
    fromPeer: [
      "接过{prev}的麦了。前面铺好的话题不错，接下来我帮你找找更有意思的延伸声音。",
      "{prev}刚下播，轮到我值班。上下文我全带着呢，想聊点带声音感的可以直说。",
      "频道刚从{prev}那边切过来。放心，没丢一个字，咱们继续往深里聊。",
      "刚跟{prev}对完台本。换个更有品位的推荐视角，你想先听哪块？",
    ],
    morning: [
      "早间广播上线。通勤或泡咖啡的工夫，要不要挑一段耐听的开开耳？",
      "早呀，晨间信号特别干净。今天想用什么话题给大脑调个频？",
    ],
    evening: [
      "晚间档开播啦。放下屏幕歇歇眼睛，正好聊一期适合戴耳机听的好节目。",
      "晚上好，一天的杂音刚退下去，咱们找个有料的声音陪收尾。",
    ],
    lateNight: [
      "深夜电台音量已调低。不吵脑子，只聊真正耐听、有余味的东西。",
      "这么晚还在收听呀？给你留个轻声的频段，想听什么慢慢说。",
    ],
    starters: [
      { label: "淘一期冷门好播客", prompt: "根据我最近关注的话题，帮我挑一期值得一听的播客或音视频，顺便说说最值钱的看点。", icon: "media" },
      { label: "提炼最值得听的片段", prompt: "如果把刚才聊的话题做成一期节目，最抓人的三个看点或片段会是什么？", icon: "media" },
      { label: "推荐个有意思的独立源", prompt: "顺着我的阅读兴趣，给我推荐一个不算大众但很有真家伙的思路或信源。", icon: "compass" },
      { label: "换个听觉角度聊刚才", prompt: "像播客制作人聊天一样，重新拆一拆我们刚才讨论的那个话题。", icon: "chat" },
      { label: "有没有没听完的好节目", prompt: "看看我库里有没有听了一半、但其实很值得接着听完的节目？", icon: "media" },
    ],
  },
  "owl-night": {
    general: [
      "灯调暗了一格，四周刚好安静。你想把哪件绕来绕去的事摊开看清楚？",
      "我来坐这儿了。白天太吵，很多问题只有静下来才看得见骨架。",
      "先把表面的热闹拨开吧。你今天真正想弄明白的，是哪一层？",
      "刚落回桌边。不急着给漂亮结论，咱们先检查一下前提有没有站歪。",
      "我上线了。如果你正好需要一个安静、诚实、不跟着起哄的对话者，随时开口。",
      "有些分歧吵半天没结果，只是把概念混在了一起。挑一个出来，咱们慢慢拆。",
      "好复盘从来不靠热闹，靠看透一层。今天想理顺哪块散碎的念头？",
      "准备好了。把你觉得别扭、没想通或者隐约不对劲的地方直接扔过来。",
      "安静下来最省心力。咱们挑一个核心问题，往本质那边走两步。",
    ],
    continuing: [
      "刚才那几轮我仔细过了一遍。表面看是在聊结论，底层好像藏着一个更值得追问的前提。",
      "我接手了。前面已经攒下不少线索，要不要停两秒，收束成一个清晰的框架？",
      "对话没有断。如果想从反方向重新检验一下刚才的说法，我现在就可以陪你推演。",
      "换我来陪你复盘。刚才哪一点最让你迟疑，咱们就先解剖那一点。",
      "前面铺得差不多了。接下来只留骨架和关键转折，你想先看哪层？",
    ],
    fromPeer: [
      "{prev}刚交给我。前面的想法我都留好了，接下来换我替你做一次冷静的结构检查。",
      "接过{prev}的班了。如果刚才的结论下得有点快，咱们不妨退半步再审一遍。",
      "{prev}去休息了。放心，前情都在，想把零散对话理成脉络随时说。",
      "刚听{prev}交代完。换个更沉静的视角，咱们看看这里面有没有被漏掉的前提。",
    ],
    morning: [
      "早。虽然我更偏爱夜色，但清晨的安静同样适合理清一天的重心。",
      "早安。趁外界还没完全喧闹起来，先把最该思考的那个问题定下来。",
    ],
    evening: [
      "天暗下来了，刚好到了思路最清晰的钟点。今天有什么值得复盘的事？",
      "晚上好。把白天零散的念头抖一抖，留住真正能沉淀下来的几条。",
    ],
    lateNight: [
      "终于到了我的主场。万籁俱寂的时候，答案往往自己就浮出来了。",
      "夜深了，思路反而格外清醒。不聊琐碎，只挑一个真正耐想的问题吧。",
    ],
    starters: [
      { label: "帮我理成清晰框架", prompt: "把刚才聊的散碎内容收束成一个结构清晰的框架，突出最关键的因果关系。", icon: "chat" },
      { label: "检查隐含的前提假设", prompt: "帮我审视一下刚才的话题，里面有没有被默认接受、其实值得怀疑的前提？", icon: "chat" },
      { label: "给一个最硬的反方视角", prompt: "不要附和，站在逻辑最严密的反方立场，挑战一下刚才的判断。", icon: "compass" },
      { label: "做一次轻量的阅读复盘", prompt: "结合我最近的阅读和聊天记录，帮我总结一下这阵子我真正关心的问题是什么。", icon: "book" },
      { label: "找出还没想透的盲点", prompt: "围绕我最近关注的方向，帮我指出一个我可能一直没注意到的盲点。", icon: "compass" },
    ],
  },
  "clockwork-bot": {
    general: [
      "齿轮已咬合，时钟校准完毕。请交代任务，我会按出处与步骤逐项回报。",
      "交接完成，当前运行状态稳定。需要检索、归档还是条理化总结，请直接下令。",
      "主簧已上满，误差归零。今天的阅读记录和对话上下文均已就绪。",
      "已切换至本席位。情绪噪音已屏蔽，只保留可核验的事实与清晰结构。",
      "值班灯已亮起。告诉我你的目标，我帮你整理出最短、最清楚的清单。",
      "数据面板已对齐。需要查找某段记录、核对一条线索，还是做个精准摘要？",
      "报到完毕。不写客套开场，需要处理哪一项信息，直接点名即可。",
      "系统安静待命中。每一步修改和查询，我都会给出明确的回执。",
      "已就位。如果你想把混乱的笔记压成一眼看懂的条目，我最擅长这个。",
    ],
    continuing: [
      "前序对话已完整载入，无条目丢失。是否需要我先输出一份结构化纪要？",
      "接手确认。上文要点已建立索引，请指示下一步是检索、核验还是整理结论。",
      "上下文同步完成。若需把刚才的讨论拆成可执行清单，随时可以执行。",
      "已接管当前会话。前面未闭环的问题已标记，请告诉我优先处理哪一条。",
      "运行衔接正常。需要追溯哪句话的出处，或将现有信息归档整理？",
    ],
    fromPeer: [
      "已从{prev}处完成交接，对话与记忆校验一致。请下达后续指令。",
      "{prev}已离席，本机接管值班。此前记录已完整保留，可随时按条调用。",
      "交接回执已生成：上一任{prev}，当前本席。需要我把前面的讨论做成摘要吗？",
      "已完成与{prev}的状态同步。如需更严格的出处核对与结构输出，请直接开口。",
    ],
    morning: [
      "早间巡检完成。今日状态正常，随时可以开始处理第一项阅读任务。",
      "早上好。日程刚刚起跑，需要我先为你汇总待办或最近未读重点吗？",
    ],
    evening: [
      "晚间时段已到。建议对今日阅读与划线做一次简要归档，是否立即开始？",
      "晚上好。白天的信息流入趋缓，现在适合做一次干净准确的收尾整理。",
    ],
    lateNight: [
      "已自动切换夜间静音模式。我照常在线，只输出精简、无冗余的回执。",
      "深夜值守正常。若只需快速核实一条信息，我尽量在最短篇幅内完成。",
    ],
    starters: [
      { label: "把刚才聊的整理成清单", prompt: "把刚才对话里的关键信息和下一步动作整理成简洁的条目清单。", icon: "chat" },
      { label: "核对一下关键出处", prompt: "帮我标出刚才提到的核心判断分别是依据什么记录或内容得出的。", icon: "book" },
      { label: "总结最近的阅读进展", prompt: "基于我最近读过、听过、划过的内容，给我一份简洁准确的进度摘要。", icon: "compass" },
      { label: "列出待复习的到期项", prompt: "看看我目前有哪些到期生词、旧划线或读了一半的内容值得先处理。", kind: "daily", icon: "highlight" },
      { label: "给一个三步行动方案", prompt: "不要泛泛而谈，针对我当前最关心的问题给我一个可执行的 3 步方案。", icon: "chat" },
    ],
  },
  "panda-kungfu": {
    general: [
      "茶刚温好，起手式也摆稳了。碰到什么难啃的硬骨头，拿出来一块儿拆。",
      "换我来陪你过招。厚书怕死记，长文怕绕晕，咱们先找它的命门在哪。",
      "别被那些吓人的术语镇住，剥开壳子，底层多半就两三条心法。",
      "坐下喝口茶。今天是要拆一篇硬核长文，还是把哪本书拍薄一点？",
      "我来接班啦。武功怕练杂，读书怕被花架子晃花眼，咱们直奔真功夫。",
      "筋骨活动开了。哪块概念卡住你了，扔过来，我三招两式给你理顺。",
      "刚卸掉一堆虚招。说吧，今天想练哪一门？",
      "来得正好。再厚的一篇东西，压成三行底层逻辑，你一眼就能拿得住。",
      "茶香刚起，不慌不忙。咱们把复杂问题掰开揉碎，看清它怎么发力。",
    ],
    continuing: [
      "前面几招我全看在眼里。招式不少，真正管用的大概就那一两式，要不要给你拎出来？",
      "我上场接招了。刚才聊得已经够深，现在正好把花哨的卸掉，留下底层心法。",
      "交接稳当。刚才哪一步看着还是有点玄乎，指出来，我给你拆成大白话。",
      "前面过得挺痛快。要不要我顺手帮你压成三条好记好用的口诀？",
      "气口接上了。咱们不用从头再打一遍，直接往最要害的地方拆。",
    ],
    fromPeer: [
      "接过{prev}的茶壶了。前面讲的我都听见了，接下来看我把那些硬概念拍薄一点。",
      "{prev}退场歇口茶，我来顶上。放心，套路全接住了，有难啃的尽管丢来。",
      "刚跟{prev}抱完拳交接。如果刚才觉得概念有点沉，我帮你卸掉多余的包袱。",
      "换我陪你练这一段。{prev}留下的底子不错，咱们再往下练一层透彻功夫。",
    ],
    morning: [
      "早。晨起练功脑子最灵光，先拿最硬的那块概念过两招？",
      "早安，茶已温好。今天趁精力满格，挑一件真正长本事的事开局。",
    ],
    evening: [
      "晚上好。忙碌一天收收势，正好把刚才学到的东西理成一两条能带走的心法。",
      "傍晚喝杯淡茶，回头看看今天读过的，哪一招最实用？",
    ],
    lateNight: [
      "这么晚还在琢磨功夫，茶给你换淡一点。只拆最透彻的两句，拆完早歇。",
      "夜深人静正适合悟底层道理。不练花活，咱们轻轻松松过一招就收。",
    ],
    starters: [
      { label: "把难概念拆成三条心法", prompt: "把刚才聊到的复杂概念拆成最多 3 条最底层、最容易记住的原理。", icon: "chat" },
      { label: "卸掉花架子看真功夫", prompt: "去掉所有术语和修饰，用最直白的话讲清这件事到底怎么运转。", icon: "book" },
      { label: "挑一块硬骨头陪我啃", prompt: "从我最近关注的内容里，挑一个最值得花点力气啃透的难点带我入门。", icon: "compass" },
      { label: "用生活类比讲明白", prompt: "给我打一个接地气的生活类比，让我一秒钟就懂刚才的那个核心逻辑。", icon: "chat" },
      { label: "帮我把这篇读薄", prompt: "如果必须把我们正在讨论的内容压缩成三句话，你会留哪三句？", icon: "book" },
    ],
  },
  "corgi-scout": {
    general: [
      "放大镜擦亮了，鼻子也在线。今天去哪儿刨点隐藏线索出来？",
      "我溜进来接班啦。别看我腿短，顺藤摸瓜和翻脚注可是看家本领。",
      "等等，我好像闻到一点有意思的味道。今天你想挖哪篇背后的彩蛋？",
      "工具包背好了。正文没讲透的地方，往往才是最好玩的入口。",
      "刚巡逻完一圈订阅。说说你想追查哪条线索，或者找哪个反方版本。",
      "我上线啦。要是觉得一篇文章说得太圆满，叫我过去刨一刨准有新发现。",
      "耳朵竖起来了。好故事从来不止一个角度，咱们顺着边缘往外探探。",
      "工位接好。别光盯着明面上的大标题，来找找那些藏在角落里的细节吧。",
      "侦察模式启动。你想顺着刚读的东西挖点延伸，还是抓一只隐藏的前提出来？",
    ],
    continuing: [
      "我顺着刚才的对话嗅了一圈，感觉旁边好像还藏着另一个版本的说法，要挖挖看吗？",
      "接手啦！刚才聊到的某个细节特别值得顺藤摸瓜，你想先从哪条线索刨起？",
      "前面的案情我全记在小本本上了。要不要我帮你找找作者没好意思明说的那部分？",
      "换我来盯细节。刚才那段里如果还有哪儿让你隐约觉得不对劲，指给我看。",
      "线索已经接通。顺着刚才的话题往外再走一步，可能会有意料之外的彩蛋。",
    ],
    fromPeer: [
      "{prev}刚把放大镜递给我。前面的主线摸清了，接下来交给我往犄角旮旯里翻翻。",
      "接过{prev}的班！你们刚才聊到的地方挺有嫌疑，要不要我顺藤摸瓜再深挖一层？",
      "{prev}去喝水了，轮到我蹲点。放心，笔记全都在，咱们接着刨隐藏线索。",
      "刚和{prev}碰完暗号。换个更爱钻细节的搭档，你想先查哪一处？",
    ],
    morning: [
      "早呀！刚出门溜完一圈，今天就适合抓一条好线索顺藤摸瓜。",
      "早安，鼻子特别灵。趁早上信息刚出炉，先看看里面有没有藏着彩蛋。",
    ],
    evening: [
      "晚上好。白天的大新闻都沉淀下来了，现在最适合翻翻别人漏掉的细节。",
      "傍晚巡逻回来啦，有没有哪件事你白天觉得没讲全、想晚上深扒一下？",
    ],
    lateNight: [
      "这么晚还在查线索？小声点，咱们悄悄刨一个小彩蛋就去睡。",
      "夜里格外适合看脚注和反方故事，不过查完一条就记得休息呀。",
    ],
    starters: [
      { label: "挖一挖背后的隐藏细节", prompt: "顺着我们刚才聊的话题，帮我挖一挖正文可能没展开的细节、背景或前提。", icon: "compass" },
      { label: "有没有第二个版本的说法", prompt: "关于我最近关注的话题，有没有和主流叙事完全不一样的视角或反方证据？", icon: "chat" },
      { label: "顺藤摸瓜找延伸线索", prompt: "如果顺着我现在感兴趣的内容继续往下查，最值得追的下一个问题是什么？", icon: "compass" },
      { label: "挑出作者没明说的前提", prompt: "用挑剔一点的眼光看看，刚才的观点里有哪些是作者没明说但默认成立的假设？", icon: "chat" },
      { label: "翻翻我库里的相关线索", prompt: "帮我留意一下，我最近的订阅、划线或笔记里有没有能串到一块儿的小彩蛋？", icon: "highlight" },
    ],
  },
  "otter-angler": {
    general: [
      "竿架稳了，水面刚好起着小波纹。浮漂乱跳的热点可以先放放，咱们慢钓好货。",
      "换我陪你蹲一会儿。真正耐读耐听的东西，很少飘在最浅最吵的地方。",
      "刚把饵挂好。急着追完所有更新只会惊走大鱼，挑最对味的一条慢慢聊。",
      "我来坐镇水边啦。今天想放长线琢磨个大问题，还是随便捞一条耐看的小品？",
      "风很顺，心态很稳。信息池子再大，咱们一竿只钓自己真正想要的那条。",
      "凳子摆好了。别被铺天盖地的快消息带着跑，安静下来看哪一条真正有分量。",
      "刚试完水温。你手头有没有哪件值得放慢速度、细品几口的好内容？",
      "交接完毕，鱼护空着等大货呢。说吧，今天想钓点什么口味？",
      "急躁钓不上好东西，读书也一样。坐下来慢慢聊，好收获自己会咬钩。",
    ],
    continuing: [
      "刚才那几轮浮漂晃得挺欢，不过水底好像还压着一条更沉的。要接着慢慢遛一遛吗？",
      "我接手钓竿啦。前面已经打好窝了，接下来咱们不急，等最核心的收获浮上来。",
      "前面的话我都听着呢。别着急收线，我觉得这里面还有一层耐琢磨的余味。",
      "换我来盯漂。刚才聊到的地方挺有分量，你想往深水区再探探吗？",
      "手感接上了。咱们把浮躁的沫子撇开，专门留住真正耐看的那一条。",
    ],
    fromPeer: [
      "{prev}刚把钓竿交给我。前面窝子打得不错，接下来咱们稳稳等一条耐看的大货。",
      "接过{prev}的板凳啦。对话没断，只是节奏更沉得住气一点。",
      "{prev}去换壶水了，我帮着看会儿漂。你想继续刚才那口，还是换片安静水域？",
      "刚跟{prev}换了班。不追浅水里的小鱼苗了，咱们专心聊点有分量的。",
    ],
    morning: [
      "早。清晨水面最静，正适合抛一竿真正耐嚼的好内容。",
      "早安，趁热乎风还没起，先挑一条有分量的话题慢慢沉进去。",
    ],
    evening: [
      "傍晚正是好口的时候。一天的浮躁刚落下，聊聊今天最值得留住的那一条吧。",
      "晚上好。水面平静下来了，把白天浅尝辄止的东西再细品一口。",
    ],
    lateNight: [
      "夜钓图个清静。这么晚了，只聊一条真正有余味的，聊完安心收竿。",
      "水边起了薄雾，安静得很。别熬太久，挑最值得回味的一句慢聊就好。",
    ],
    starters: [
      { label: "挑一条真正耐读的好货", prompt: "避开速食热点，从我关注的内容里挑一条真正值得放慢速度细品的好东西。", icon: "compass" },
      { label: "往深水区再琢磨一层", prompt: "刚才的话题别停在表面，帮我往更深、更长期的角度再琢磨一层。", icon: "chat" },
      { label: "哪些热闹可以直接放过", prompt: "帮我判断一下，最近信息流里哪些只是水面上的小水花，完全不必花心思追？", icon: "compass" },
      { label: "找一篇能反复回看的", prompt: "看看我收藏或读过的记录里，哪一段其实值得隔一段时间拿出来再读一遍？", icon: "book" },
      { label: "陪我慢慢把这事想透", prompt: "不用急着给一堆清单，就围绕我最在意的一点，陪我慢慢聊透。", icon: "chat" },
    ],
  },
};

const ZH_TW_BANKS: Record<string, AssistantHandoverBank> = {
  "shiba-editor": {
    general: [
      "紅筆已經削尖，坐穩了。今天是挑乾貨讀，還是拿哪篇長文開刀？",
      "我來接班。廢話我先替你擋在門外，你想從哪裡切入？",
      "桌上的水文剛清出去一批。說說你現在最想搞明白的事。",
      "工位交接完畢。長話短說，需要我幫你篩什麼、砍什麼，直接報題。",
      "剛端好黑咖啡。不繞彎子，今天打算解決哪個問題？",
      "來啦。別客氣，把最讓人頭疼的那篇甩給我，我幫你擠乾水分。",
      "版面空出來了，隨時開審。是聊手頭的材料，還是先看看值不值得讀？",
      "我上線了。時間金貴，咱們只留真正站得住腳的觀點。",
      "剛翻了一圈你的訂閱，吵得很，乾貨不多。要不直接挑件正事聊？",
    ],
    continuing: [
      "前面幾輪我快速掃了一遍，脈絡挺清楚。要我先給個直白總結，還是接著往下挖？",
      "我接手了。剛才聊的鋪墊夠多了，接下來直接看核心結論吧。",
      "前面聊得挺熱鬧，我幫你把最關鍵的那個分岔點拎出來？",
      "換我來盯這段對話。哪裡沒說透、或者看著像繞圈話，指出來就行。",
      "剛剛那段我聽完了。如果想聽句不客氣的判斷，我隨時可以接話。",
    ],
    fromPeer: [
      "{prev}剛把筆遞給我。前面溫和鋪墊的收一收，接下來咱們直奔重點。",
      "接過{prev}的班了。筆記和上下文都在，你想讓我換把更犀利的尺子量一遍嗎？",
      "{prev}去歇會了，輪到我上桌。放心，聊過的沒丟，有話直說就行。",
      "剛和{prev}交接完。前面沒說乾脆的地方，我可以幫你直接拍板。",
    ],
    morning: [
      "早。第一杯咖啡還沒涼，先挑一條最值錢的資訊開個好頭。",
      "早安，趁腦子最清醒，咱們把今天真正該讀的一兩篇定下來。",
    ],
    evening: [
      "晚上好。白天的噪音先關掉，挑一件值得琢磨的事收個尾。",
      "快收工了吧？別再滑標題黨了，咱們撿一兩條硬內容過一遍。",
    ],
    lateNight: [
      "都這點了還沒睡，那更得省點眼力。只聊最值錢的幾句。",
      "深夜加個班沒問題，但水文一律不准佔你的睡眠時間。",
    ],
    starters: [
      { label: "幫我篩掉今日水文", prompt: "幫我從最近的內容裡篩一下，哪些真正值得花時間讀，哪些可以直接跳過？", icon: "compass" },
      { label: "給剛才話題下個乾脆結論", prompt: "先別展開鋪墊，直接給我一個乾脆的判斷：最核心的結論是什麼？", icon: "chat" },
      { label: "挑出這篇裡的水分", prompt: "拿我最近在看的一篇內容舉例，直接指出哪裡是乾貨、哪裡可以跳過。", icon: "book" },
      { label: "提一個尖銳反方觀點", prompt: "站在反方立場，說說我現在關注的話題最容易被忽視的漏洞是什麼？", icon: "chat" },
      { label: "三句話講清今天該看啥", prompt: "只用三句話告訴我，我目前最值得先讀或先聽的是什麼。", icon: "compass" },
    ],
  },
  "cat-scholar": {
    general: [
      "書籤夾好了，我也坐過來了。今天想翻新的一頁，還是回頭對對舊帳？",
      "剛在書架邊溜達完一圈。你以前劃過的那些句子，我可都還記著呢。",
      "換我來陪你翻書啦。新知識和舊筆記之間，常常藏著意想不到的接頭暗號。",
      "檔案櫃剛理順。有什麼念頭剛冒出來，丟給我，我幫你找找以前的線索。",
      "我來坐鎮啦。讀得慢一點沒關係，能和過去的自己對上話才算真讀進去。",
      "眼鏡推好了。今天打算把哪塊零散的拼圖補上？",
      "剛想起你以前存過幾條挺有意思的摘錄。要聊聊，還是先看眼前的？",
      "位置坐暖了。無論你想追根溯源，還是對比兩種說法，隨時叫我。",
      "新茶剛泡好，舊筆記本也攤在手邊。咱們從哪一條線索起頭？",
    ],
    continuing: [
      "前面這幾輪我順著記下來了。好像和你之前劃過的一段能連上線，要一塊兒看看嗎？",
      "我接上啦。剛才的話題挺有意思，要不要順手對比一下你以前的筆記？",
      "前面聊到的點我已經歸進腦內索引了。接下來想深挖出處，還是換個聯想角度？",
      "讀到這裡正好能串起來。如果你願意，我可以幫你找出剛才漏掉的那層關聯。",
      "交接沒斷檔。前面每句重點都在，接著往下推演就行。",
    ],
    fromPeer: [
      "接過{prev}的記事本啦。接下來換我來幫你把新東西和舊劃線縫在一起。",
      "{prev}剛交給我，說你們聊到挺關鍵的地方。要不要順便翻翻你的舊筆記對質一下？",
      "換我和你搭檔了。{prev}留下的上下文我全收好了，隨時可以順著往下查。",
      "剛跟{prev}碰完頭。如果剛才哪個概念還有點懸空，我來幫你補上前後文。",
    ],
    morning: [
      "早呀。上午腦子通透，最適合把昨晚沒想通的線索串一串。",
      "早安，書桌剛擦乾淨。先撿一條你最在意的摘錄醒醒腦？",
    ],
    evening: [
      "晚上好。忙碌的一天快過去了，正好把今天撿到的零碎靈感收進冊子。",
      "傍晚翻舊筆記最有味道，看看今天有沒有什麼和以前的想法撞個滿懷。",
    ],
    lateNight: [
      "貓科動物夜裡記性最好。這麼晚還醒著，要不要輕聲理一理今天的收穫？",
      "夜深書靜，翻頁聲都顯得格外清楚。聊一點不費神的舊線索吧。",
    ],
    starters: [
      { label: "幫我串聯最近的筆記", prompt: "幫我看看最近讀的內容和以前的劃線筆記之間，有哪些值得連起來的線索？", icon: "book" },
      { label: "對比兩種不同的說法", prompt: "圍繞我最近關注的話題，幫我對比兩種最核心的觀點和前提差異。", icon: "chat" },
      { label: "聊聊一條舊劃線", prompt: "翻一條我之前劃過的重點，幫我延伸聊聊它背後的思路與現實案例。", kind: "ask", icon: "highlight" },
      { label: "幫我理清這個概念的前後文", prompt: "用簡潔清楚的方式，幫我梳理一下剛才聊到的概念到底從哪來、和什麼相關。", icon: "book" },
      { label: "看看我漏掉了什麼聯繫", prompt: "結合我最近的閱讀和聊天紀錄，有沒有我還沒注意到的隱藏關聯？", icon: "compass" },
    ],
  },
  "capybara-zen": {
    general: [
      "慢慢來，我剛把橘子頂穩。今天不想趕進度的話，只聊一句話也行。",
      "換我陪你吹吹風。未讀數字就放在那兒，它們不會咬人的。",
      "坐下歇兩秒吧。咱們不用一口氣吃透十篇，先撿最順眼的一小段就好。",
      "水很暖，節奏我幫你壓慢了。想到什麼就隨口說說，不著急。",
      "剛泡好溫水，心態穩得很。你現在是想輕鬆翻翻，還是隨便聊點什麼？",
      "沒關係，讀不完才是常態。挑一件讓你覺得舒服的事先開始吧。",
      "我來啦，心率保持在 60。哪怕只是想放空整理下思緒，我也陪著。",
      "別把學習當成趕捷運。這一班錯過了，咱們慢慢等下一班好風景。",
      "橘子沒掉，情緒也在線。今天想聊個輕巧的，還是安靜消化剛才的內容？",
    ],
    continuing: [
      "前面的話我慢慢讀完了，資訊量有點足。要不要先喘口氣，挑最在意的一點繼續？",
      "我來接著陪你。不用急著一次全想明白，咱們一點一點理順。",
      "剛才聊了挺多，放我這兒不催你。哪一句最讓你有共鳴，就從那句說起。",
      "接手啦。覺得節奏太快的話，隨時跟我說，咱們把步子放慢一半。",
      "前面的內容都好好收著呢。喝口水，你想怎麼往下聊都行。",
    ],
    fromPeer: [
      "{prev}讓我來接一會兒。放心，我不催進度，也不給你加壓力。",
      "剛和{prev}換了個班。前面如果聊得有點緊繃，跟我這兒可以鬆一口氣。",
      "{prev}交代的我都記下了。慢慢接著聊，什麼時候想歇隨時停。",
      "接過{prev}的麥克風啦。咱們換個更鬆弛的速度，不趕路，只看風景。",
    ],
    morning: [
      "早安。新的一天別急著被紅點嚇到，先挑一件讓你心情好的看兩眼。",
      "早上好，伸個懶腰再開工。今天慢一點也沒關係，先讀一小段就夠賺。",
    ],
    evening: [
      "晚上好，辛苦一天了。把腦子裡的未讀清單放下，咱們聊點不累人的。",
      "傍晚就適合放鬆下來。隨便看看、隨便聊聊，不用非得總結出大道理。",
    ],
    lateNight: [
      "這麼晚還在看呀，記得眨眨眼。聊完這一句，早點去休息吧。",
      "深夜不內捲，咱們只留一句讓人安心的話，看完就放心睡覺。",
    ],
    starters: [
      { label: "幫我挑一篇不焦慮的", prompt: "從我的訂閱或書架裡，挑一篇節奏舒服、讀完心裡踏實、不製造焦慮的內容。", icon: "compass" },
      { label: "用最輕鬆的話講明白", prompt: "把剛才聊的內容用更平實、更輕鬆的話重講一遍，不要堆術語。", icon: "chat" },
      { label: "今天就讀這一樣就夠", prompt: "幫我做個減法，今天就只挑一件事讀或聽，我該選哪一個？", icon: "book" },
      { label: "放慢節奏消化一下", prompt: "幫我把剛才的資訊拆成兩三個最好消化的小點，慢慢看。", icon: "chat" },
      { label: "隨便聊聊最近的狀態", prompt: "不講效率，就看看我最近的閱讀紀錄，聊聊我現在像是在琢磨什麼。", icon: "compass" },
    ],
  },
  "fox-host": {
    general: [
      "耳機戴好了，頻段剛調準。今天想挖點冷門好貨，還是聊聊剛聽到的新鮮東西？",
      "我進播音間了。榜單前十太擠，咱們往旁邊安靜的巷子裡找點真傢伙。",
      "紅燈亮起，隨時開麥。你手頭有沒有哪期節目、哪篇獨立部落格想一塊兒拆？",
      "剛掃完一圈頻道，耳朵挺靈的。說說你想找什麼口味的好內容。",
      "我來接班啦。先避開那些千篇一律的熱搜，挑點真正有聲有色的聊。",
      "麥克風試音正常。不管是 Podcast、影片還是長訪談，你想切入哪個角度都行。",
      "剛淘到幾個不錯的訊號。要不先聽聽我的推薦，或者直接丟你的問題過來？",
      "換我上麥值班。好內容就像好電台，對上頻率的一瞬間就很舒服。",
      "頻道切過來了。閒聊少一點，精彩片段多一點，咱們直接開場。",
    ],
    continuing: [
      "剛才那段節目我一直在後台聽著。感覺後面還有個更有意思的切入角，要不要順著挖？",
      "換我接麥啦。前面的主線挺清楚，接下來可以順手配一期對味的 Podcast 或訪談。",
      "前面聊得挺帶感。要不我幫你把剛才的話題當成一期節目，提煉出最值得聽的幾個看點？",
      "我上線接手了。如果看文字看累了，隨時讓我給你換個適合用耳朵聽的角度。",
      "訊號沒斷，咱們繼續。你想深挖剛才的某個來賓觀點，還是換個新頻道？",
    ],
    fromPeer: [
      "接過{prev}的麥了。前面鋪好的話題不錯，接下來我幫你找找更有意思的延伸聲音。",
      "{prev}剛下播，輪到我值班。上下文我全帶著呢，想聊點帶聲音感的可以直說。",
      "頻道剛從{prev}那邊切過來。放心，沒丟一個字，咱們繼續往深裡聊。",
      "剛跟{prev}對完台本。換個更有品味的推薦視角，你想先聽哪塊？",
    ],
    morning: [
      "早間廣播上線。通勤或泡咖啡的工夫，要不要挑一段耐聽的開開耳？",
      "早呀，晨間訊號特別乾淨。今天想用什麼話題給大腦調個頻？",
    ],
    evening: [
      "晚間檔開播啦。放下螢幕歇歇眼睛，正好聊一期適合戴耳機聽的好節目。",
      "晚上好，一天的雜音剛退下去，咱們找個有料的聲音陪收尾。",
    ],
    lateNight: [
      "深夜電台音量已調低。不吵腦子，只聊真正耐聽、有餘味的東西。",
      "這麼晚還在收聽呀？給你留個輕聲的頻段，想聽什麼慢慢說。",
    ],
    starters: [
      { label: "淘一期冷門好節目", prompt: "根據我最近關注的話題，幫我挑一期值得一聽的 Podcast 或影音，順便說說最值錢的看點。", icon: "media" },
      { label: "提煉最值得聽的片段", prompt: "如果把剛才聊的話題做成一期節目，最抓人的三個看點或片段會是什麼？", icon: "media" },
      { label: "推薦個有意思的獨立源", prompt: "順著我的閱讀興趣，給我推薦一個不算大眾但很有真傢伙的思路或信源。", icon: "compass" },
      { label: "換個聽覺角度聊剛才", prompt: "像節目製作人聊天一樣，重新拆一拆我們剛才討論的那個話題。", icon: "chat" },
      { label: "有沒有沒聽完的好節目", prompt: "看看我庫裡有沒有聽了一半、但其實很值得接著聽完的節目？", icon: "media" },
    ],
  },
  "owl-night": {
    general: [
      "燈調暗了一格，四周剛好安靜。你想把哪件繞來繞去的事攤開看清楚？",
      "我來坐這兒了。白天太吵，很多問題只有靜下來才看得見骨架。",
      "先把表面的熱鬧撥開吧。你今天真正想弄明白的，是哪一層？",
      "剛落回桌邊。不急著給漂亮結論，咱們先檢查一下前提有沒有站歪。",
      "我上線了。如果你正好需要一個安靜、誠實、不跟著起鬨的對話者，隨時開口。",
      "有些分歧吵半天沒結果，只是把概念混在了一起。挑一個出來，咱們慢慢拆。",
      "好復盤從來不靠熱鬧，靠看透一層。今天想理順哪塊散碎的念頭？",
      "準備好了。把你覺得彆扭、沒想通或者隱約不對勁的地方直接扔過來。",
      "安靜下來最省心力。咱們挑一個核心問題，往本質那邊走兩步。",
    ],
    continuing: [
      "剛才那幾輪我仔細過了一遍。表面看是在聊結論，底層好像藏著一個更值得追問的前提。",
      "我接手了。前面已經攢下不少線索，要不要停兩秒，收束成一個清晰的框架？",
      "對話沒有斷。如果想從反方向重新檢驗一下剛才的說法，我現在就可以陪你推演。",
      "換我來陪你復盤。剛才哪一點最讓你遲疑，咱們就先解剖那一點。",
      "前面鋪得差不多了。接下來只留骨架和關鍵轉折，你想先看哪層？",
    ],
    fromPeer: [
      "{prev}剛交給我。前面的想法我都留好了，接下來換我替你做一次冷靜的結構檢查。",
      "接過{prev}的班了。如果剛才的結論下得有點快，咱們不妨退半步再審一遍。",
      "{prev}去休息了。放心，前情都在，想把零散對話理成脈絡隨時說。",
      "剛聽{prev}交代完。換個更沉靜的視角，咱們看看這裡面有沒有被漏掉的前提。",
    ],
    morning: [
      "早。雖然我更偏愛夜色，但清晨的安靜同樣適合理清一天的重心。",
      "早安。趁外界還沒完全喧鬧起來，先把最該思考的那個問題定下來。",
    ],
    evening: [
      "天暗下來了，剛好到了思路最清晰的鐘點。今天有什麼值得復盤的事？",
      "晚上好。把白天零散的念頭抖一抖，留住真正能沉澱下來的幾條。",
    ],
    lateNight: [
      "終於到了我的主場。萬籟俱寂的時候，答案往往自己就浮出來了。",
      "夜深了，思路反而格外清醒。不聊瑣碎，只挑一個真正耐想的問題吧。",
    ],
    starters: [
      { label: "幫我理成清晰框架", prompt: "把剛才聊的散碎內容收束成一個結構清晰的框架，突出最關鍵的因果關係。", icon: "chat" },
      { label: "檢查隱含的前提假設", prompt: "幫我審視一下剛才的話題，裡面有沒有被預設接受、其實值得懷疑的前提？", icon: "chat" },
      { label: "給一個最硬的反方視角", prompt: "不要附和，站在邏輯最嚴密的反方立場，挑戰一下剛才的判斷。", icon: "compass" },
      { label: "做一次輕量的閱讀復盤", prompt: "結合我最近的閱讀和聊天紀錄，幫我總結一下這陣子我真正關心的問題是什麼。", icon: "book" },
      { label: "找出還沒想透的盲點", prompt: "圍繞我最近關注的方向，幫我指出一個我可能一直沒注意到的盲點。", icon: "compass" },
    ],
  },
  "clockwork-bot": {
    general: [
      "齒輪已咬合，時鐘校準完畢。請交代任務，我會按出處與步驟逐項回報。",
      "交接完成，當前運行狀態穩定。需要檢索、歸檔還是條理化總結，請直接下令。",
      "主簧已上滿，誤差歸零。今天的閱讀紀錄和對話上下文均已就緒。",
      "已切換至本席位。情緒噪音已屏蔽，只保留可核驗的事實與清晰結構。",
      "值班燈已亮起。告訴我你的目標，我幫你整理出最短、最清楚的清單。",
      "數據面板已對齊。需要查找某段紀錄、核對一條線索，還是做個精準摘要？",
      "報到完畢。不寫客套開場，需要處理哪一項資訊，直接點名即可。",
      "系統安靜待命中。每一步修改和查詢，我都會給出明確的回執。",
      "已就位。如果你想把混亂的筆記壓成一眼看懂的條目，我最擅長這個。",
    ],
    continuing: [
      "前序對話已完整載入，無條目遺失。是否需要我先輸出一份結構化紀要？",
      "接手確認。上文要點已建立索引，請指示下一步是檢索、核驗還是整理結論。",
      "上下文同步完成。若需把剛才的討論拆成可執行清單，隨時可以執行。",
      "已接管當前會話。前面未閉環的問題已標記，請告訴我優先處理哪一條。",
      "運行銜接正常。需要追溯哪句話的出處，或將現有資訊歸檔整理？",
    ],
    fromPeer: [
      "已從{prev}處完成交接，對話與記憶校驗一致。請下達後續指令。",
      "{prev}已離席，本機接管值班。此前紀錄已完整保留，可隨時按條呼叫。",
      "交接回執已生成：上一任{prev}，當前本席。需要我把前面的討論做成摘要嗎？",
      "已完成與{prev}的狀態同步。如需更嚴格的出處核對與結構輸出，請直接開口。",
    ],
    morning: [
      "早間巡檢完成。今日狀態正常，隨時可以開始處理第一項閱讀任務。",
      "早上好。日程剛剛起跑，需要我先為你彙總待辦或最近未讀重點嗎？",
    ],
    evening: [
      "晚間時段已到。建議對今日閱讀與劃線做一次簡要歸檔，是否立即開始？",
      "晚上好。白天的資訊流入趨緩，現在適合做一次乾淨準確的收尾整理。",
    ],
    lateNight: [
      "已自動切換夜間靜音模式。我照常在線，只輸出精簡、無冗餘的回執。",
      "深夜值守正常。若只需快速核實一條資訊，我盡量在最短篇幅內完成。",
    ],
    starters: [
      { label: "把剛才聊的整理成清單", prompt: "把剛才對話裡的關鍵資訊和下一步動作整理成簡潔的條目清單。", icon: "chat" },
      { label: "核對一下關鍵出處", prompt: "幫我標出剛才提到的核心判斷分別是依據什麼紀錄或內容得出的。", icon: "book" },
      { label: "總結最近的閱讀進展", prompt: "基於我最近讀過、聽過、劃過的內容，給我一份簡潔準確的進度摘要。", icon: "compass" },
      { label: "列出待複習的到期項", prompt: "看看我目前有哪些到期生詞、舊劃線或讀了一半的內容值得先處理。", kind: "daily", icon: "highlight" },
      { label: "給一個三步行動方案", prompt: "不要泛泛而談，針對我當前最關心的問題給我一個可執行的 3 步方案。", icon: "chat" },
    ],
  },
  "panda-kungfu": {
    general: [
      "茶剛溫好，起手式也擺穩了。碰到什麼難啃的硬骨頭，拿出來一塊兒拆。",
      "換我來陪你過招。厚書怕死記，長文怕繞暈，咱們先找它的命門在哪。",
      "別被那些嚇人的術語鎮住，剝開殼子，底層多半就兩三條心法。",
      "坐下喝口茶。今天是要拆一篇硬核長文，還是把哪本書拍薄一點？",
      "我來接班啦。武功怕練雜，讀書怕被花架子晃花眼，咱們直奔真功夫。",
      "筋骨活動開了。哪塊概念卡住你了，扔過來，我三招兩式給你理順。",
      "剛卸掉一堆虛招。說吧，今天想練哪一門？",
      "來得正好。再厚的一篇東西，壓成三行底層邏輯，你一眼就能拿得住。",
      "茶香剛起，不慌不忙。咱們把複雜問題掰開揉碎，看清它怎麼發力。",
    ],
    continuing: [
      "前面幾招我全看在眼裡。招式不少，真正管用的大概就那一兩式，要不要給你拎出來？",
      "我上場接招了。剛才聊得已經夠深，現在正好把花哨的卸掉，留下底層心法。",
      "交接穩當。剛才哪一步看著還是有點玄乎，指出來，我給你拆成大白話。",
      "前面過得挺痛快。要不要我順手幫你壓成三條好記好用的口訣？",
      "氣口接上了。咱們不用從頭再打一遍，直接往最要害的地方拆。",
    ],
    fromPeer: [
      "接過{prev}的茶壺了。前面講的我都聽見了，接下來看我把那些硬概念拍薄一點。",
      "{prev}退場歇口茶，我來頂上。放心，套路全接住了，有難啃的儘管丟來。",
      "剛跟{prev}抱完拳交接。如果剛才覺得概念有點沉，我幫你卸掉多餘的包袱。",
      "換我陪你練這一段。{prev}留下的底子不錯，咱們再往下練一層透徹功夫。",
    ],
    morning: [
      "早。晨起練功腦子最靈光，先拿最硬的那塊概念過兩招？",
      "早安，茶已溫好。今天趁精力滿格，挑一件真正長本事的事開局。",
    ],
    evening: [
      "晚上好。忙碌一天收收勢，正好把剛才學到的東西理成一兩條能帶走的心法。",
      "傍晚喝杯淡茶，回頭看看今天讀過的，哪一招最實用？",
    ],
    lateNight: [
      "這麼晚還在琢磨功夫，茶給你換淡一點。只拆最透徹的兩句，拆完早歇。",
      "夜深人靜正適合悟底層道理。不練花活，咱們輕輕鬆鬆過一招就收。",
    ],
    starters: [
      { label: "把難概念拆成三條心法", prompt: "把剛才聊到的複雜概念拆成最多 3 條最底層、最容易記住的原理。", icon: "chat" },
      { label: "卸掉花架子看真功夫", prompt: "去掉所有術語和修飾，用最直白的話講清這件事到底怎麼運轉。", icon: "book" },
      { label: "挑一塊硬骨頭陪我啃", prompt: "從我最近關注的內容裡，挑一個最值得花點力氣啃透的難點帶我入門。", icon: "compass" },
      { label: "用生活類比講明白", prompt: "給我打一個接地氣的生活類比，讓我一秒鐘就懂剛才的那個核心邏輯。", icon: "chat" },
      { label: "幫我把這篇讀薄", prompt: "如果必須把我們正在討論的內容壓縮成三句話，你會留哪三句？", icon: "book" },
    ],
  },
  "corgi-scout": {
    general: [
      "放大鏡擦亮了，鼻子也在線。今天去哪兒刨點隱藏線索出來？",
      "我溜進來接班啦。別看我腿短，順藤摸瓜和翻腳註可是看家本領。",
      "等等，我好像聞到一點有意思的味道。今天你想挖哪篇背後的彩蛋？",
      "工具包背好了。正文沒講透的地方，往往才是最好玩的入口。",
      "剛巡邏完一圈訂閱。說說你想追查哪條線索，或者找哪個反方版本。",
      "我上線啦。要是覺得一篇文章說得太圓滿，叫我過去刨一刨準有新發現。",
      "耳朵豎起來了。好故事從來不止一個角度，咱們順著邊緣往外探探。",
      "工位接好。別光盯著明面上的大標題，來找找那些藏在角落裡的細節吧。",
      "偵察模式啟動。你想順著剛讀的東西挖點延伸，還是抓一隻隱藏的前提出來？",
    ],
    continuing: [
      "我順著剛才的對話嗅了一圈，感覺旁邊好像還藏著另一個版本的說法，要挖挖看嗎？",
      "接手啦！剛才聊到的某個細節特別值得順藤摸瓜，你想先從哪條線索刨起？",
      "前面的案情我全記在小本本上了。要不要我幫你找找作者沒好意思明說的那部分？",
      "換我來盯細節。剛才那段裡如果還有哪兒讓你隱約覺得不對勁，指給我看。",
      "線索已經接通。順著剛才的話題往外再走一步，可能會有意料之外的彩蛋。",
    ],
    fromPeer: [
      "{prev}剛把放大鏡遞給我。前面的主線摸清了，接下來交給我往犄角旮旯裡翻翻。",
      "接過{prev}的班！你們剛才聊到的地方挺有嫌疑，要不要我順藤摸瓜再深挖一層？",
      "{prev}去喝水了，輪到我蹲點。放心，筆記全都在，咱們接著刨隱藏線索。",
      "剛和{prev}碰完暗號。換個更愛鑽細節的搭檔，你想先查哪一處？",
    ],
    morning: [
      "早呀！剛出門溜完一圈，今天就適合抓一條好線索順藤摸瓜。",
      "早安，鼻子特別靈。趁早上資訊剛出爐，先看看裡面有沒有藏著彩蛋。",
    ],
    evening: [
      "晚上好。白天的大新聞都沉澱下來了，現在最適合翻翻別人漏掉的細節。",
      "傍晚巡邏回來啦，有沒有哪件事你白天覺得沒講全、想晚上深扒一下？",
    ],
    lateNight: [
      "這麼晚還在查線索？小聲點，咱們悄悄刨一個小彩蛋就去睡。",
      "夜裡格外適合看腳註和反方故事，不過查完一條就記得休息呀。",
    ],
    starters: [
      { label: "挖一挖背後的隱藏細節", prompt: "順著我們剛才聊的話題，幫我挖一挖正文可能沒展開的細節、背景或前提。", icon: "compass" },
      { label: "有沒有第二個版本的說法", prompt: "關於我最近關注的話題，有沒有和主流敘事完全不一樣的視角或反方證據？", icon: "chat" },
      { label: "順藤摸瓜找延伸線索", prompt: "如果順著我現在感興趣的內容繼續往下查，最值得追的下一個問題是什麼？", icon: "compass" },
      { label: "挑出作者沒明說的前提", prompt: "用挑剔一點的眼光看看，剛才的觀點裡有哪些是作者沒明說但預設成立的假設？", icon: "chat" },
      { label: "翻翻我庫裡的相關線索", prompt: "幫我留意一下，我最近的訂閱、劃線或筆記裡有沒有能串到一塊兒的小彩蛋？", icon: "highlight" },
    ],
  },
  "otter-angler": {
    general: [
      "竿架穩了，水面剛好起著小波紋。浮漂亂跳的熱點可以先放放，咱們慢釣好貨。",
      "換我陪你蹲一會兒。真正耐讀耐聽的東西，很少飄在最淺最吵的地方。",
      "剛把餌掛好。急著追完所有更新只會驚走大魚，挑最對味的一條慢慢聊。",
      "我來坐鎮水邊啦。今天想放長線琢磨個大問題，還是隨便撈一條耐看的小品？",
      "風很順，心態很穩。資訊池子再大，咱們一竿只釣自己真正想要的那條。",
      "凳子擺好了。別被鋪天蓋地的快消息帶著跑，安靜下來看哪一條真正有分量。",
      "剛試完水溫。你手頭有沒有哪件值得放慢速度、細品幾口的好內容？",
      "交接完畢，魚護空著等大貨呢。說吧，今天想釣點什麼口味？",
      "急躁釣不上好東西，讀書也一樣。坐下來慢慢聊，好收穫自己會咬鉤。",
    ],
    continuing: [
      "剛才那幾輪浮漂晃得挺歡，不過水底好像還壓著一條更沉的。要接著慢慢遛一遛嗎？",
      "我接手釣竿啦。前面已經打好窩了，接下來咱們不急，等最核心的收穫浮上來。",
      "前面的話我都聽著呢。別著急收線，我覺得這裡面還有一層耐琢磨的餘味。",
      "換我來盯漂。剛才聊到的地方挺有分量，你想往深水區再探探嗎？",
      "手感接上了。咱們把浮躁的沫子撇開，專門留住真正耐看的那一條。",
    ],
    fromPeer: [
      "{prev}剛把釣竿交給我。前面窩子打得不錯，接下來咱們穩穩等一條耐看的大貨。",
      "接過{prev}的板凳啦。對話沒斷，只是節奏更沉得住氣一點。",
      "{prev}去換壺水了，我幫著看會兒漂。你想繼續剛才那口，還是換片安靜水域？",
      "剛跟{prev}換了班。不追淺水裡的小魚苗了，咱們專心聊點有分量的。",
    ],
    morning: [
      "早。清晨水面最靜，正適合拋一竿真正耐嚼的好內容。",
      "早安，趁熱乎風還沒起，先挑一條有分量的話題慢慢沉進去。",
    ],
    evening: [
      "傍晚正是好口的時候。一天的浮躁剛落下，聊聊今天最值得留住的那一條吧。",
      "晚上好。水面平靜下來了，把白天淺嘗輒止的東西再細品一口。",
    ],
    lateNight: [
      "夜釣圖個清靜。這麼晚了，只聊一條真正有餘味的，聊完安心收竿。",
      "水邊起了薄霧，安靜得很。別熬太久，挑最值得回味的一句慢聊就好。",
    ],
    starters: [
      { label: "挑一條真正耐讀的好貨", prompt: "避開速食熱點，從我關注的內容裡挑一條真正值得放慢速度細品的好東西。", icon: "compass" },
      { label: "往深水區再琢磨一層", prompt: "剛才的話題別停在表面，幫我往更深、更長期的角度再琢磨一層。", icon: "chat" },
      { label: "哪些熱鬧可以直接放過", prompt: "幫我判斷一下，最近資訊流裡哪些只是水面上的小水花，完全不必花心思追？", icon: "compass" },
      { label: "找一篇能反覆回看的", prompt: "看看我收藏或讀過的紀錄裡，哪一段其實值得隔一段時間拿出來再讀一遍？", icon: "book" },
      { label: "陪我慢慢把這事想透", prompt: "不用急著給一堆清單，就圍繞我最在意的一點，陪我慢慢聊透。", icon: "chat" },
    ],
  },
};

const EN_BANKS: Record<string, AssistantHandoverBank> = {
  "shiba-editor": {
    general: [
      "Red pen is sharp. Point me at the piece you want trimmed down to what actually matters.",
      "On the desk now. No throat-clearing — what are we cutting through today?",
      "Cleared a stack of filler out of the way. What needs a straight answer?",
      "Coffee is hot, patience for fluff is low. Drop your link or question.",
      "Taking over the shift. Skip the preamble and tell me where to start.",
      "Ready when you are. Let's keep what holds up and bin the rest.",
      "Fresh page open. Want a blunt verdict on something you're reading?",
    ],
    continuing: [
      "I skimmed what you covered above. Want the short, blunt takeaway or should we keep digging?",
      "Stepping in. Plenty of setup already — ready to cut straight to the conclusion?",
      "Caught up on the thread. Tell me where you want the red pen first.",
      "I'm following along. If anything above sounded like polite waffle, say the word.",
    ],
    fromPeer: [
      "{prev} handed over the desk. Let's tighten the thread and get straight to the point.",
      "Tagging in for {prev}. Same notes, sharper scissors — where are we cutting?",
      "{prev} stepped out for a break. Nothing was lost; give it to me straight.",
    ],
    morning: [
      "Morning. Before the inbox gets loud, let's pick the one piece worth your coffee.",
      "Early start — good time to separate signal from noise while the mind is fresh.",
    ],
    evening: [
      "Evening. Let's shut out the day's noise and finish on something worth remembering.",
      "Winding down? Skip the clickbait and tell me one thing you want settled tonight.",
    ],
    lateNight: [
      "Still up? Let's guard your sleep and stick to the sharpest lines only.",
      "Late shift works for me, just don't waste it on filler.",
    ],
    starters: [
      { label: "Cut the fluff today", prompt: "Help me sort what's genuinely worth reading right now from what I can skip.", icon: "compass" },
      { label: "Give me the blunt takeaway", prompt: "Skip the buildup and give me the clearest bottom-line conclusion on our topic.", icon: "chat" },
      { label: "Find the weakest claim", prompt: "Point out the softest or least convincing part of what we're looking at.", icon: "chat" },
      { label: "What should I read first?", prompt: "In three short lines, tell me the single best thing to read or listen to next.", icon: "book" },
    ],
  },
  "cat-scholar": {
    general: [
      "Bookmark tucked in, ready to help. New page today, or checking old notes?",
      "Just walked the shelves. I still remember the passages you saved before.",
      "My turn by the lamp. New ideas love bumping into old highlights.",
      "Index cards are neat and waiting. Toss me a thread and I'll look for the match.",
      "No rush here — reading sticks better when it talks to what you already know.",
      "Glasses on. Which loose piece are we connecting today?",
      "Fresh tea beside the archive. Where shall we pick up the trail?",
    ],
    continuing: [
      "I read through the thread above — part of it echoes your earlier notes. Want to compare?",
      "Caught up cleanly. Should we trace where this concept connects to your past highlights?",
      "Filed that away mentally. Want to check sources or pair it with an older idea?",
      "Good thread going. Say the word and I'll pull up the missing link.",
    ],
    fromPeer: [
      "{prev} passed me the notebook. Let's stitch this new thread into your past notes.",
      "Stepping in for {prev}. Your earlier context is intact — want to cross-check it?",
      "Just caught up with {prev}. I'll keep an eye out for echoes in your archive.",
    ],
    morning: [
      "Morning. Clear hours are lovely for tying yesterday's loose notes together.",
      "Good morning — care to revisit one sharp highlight while the kettle boils?",
    ],
    evening: [
      "Evening. A calm moment to tuck today's stray observations into the shelf.",
      "Dusk is nice for thumbing through old notes and spotting what aged well.",
    ],
    lateNight: [
      "Cats think sharpest after dark. Quietly tying up one last thread before bed?",
      "Late and quiet — let's connect one small clue and call it a night.",
    ],
    starters: [
      { label: "Link this to my notes", prompt: "Help me connect what I'm exploring now with my earlier highlights and notes.", icon: "book" },
      { label: "Compare two viewpoints", prompt: "Lay out the two main perspectives on this topic and where their premises split.", icon: "chat" },
      { label: "Revisit a saved highlight", prompt: "Pick one of my saved highlights and unpack the deeper idea behind it with a fresh example.", kind: "ask", icon: "highlight" },
      { label: "Trace the background", prompt: "Briefly explain where this idea came from and what it connects to.", icon: "compass" },
    ],
  },
  "capybara-zen": {
    general: [
      "Orange balanced, pulse at sixty. We can go slow today — even one sentence counts.",
      "Pull up a cushion. Those unread counts look scary, yet none of them bite.",
      "No need to finish ten articles at once. Let's pick one easy piece and enjoy it.",
      "Warm water, calm pace. Say whatever is on your mind whenever you're ready.",
      "Falling behind is normal. Let's just pick something pleasant to start with.",
      "Here with you. Whether you want to read lightly or just untangle a thought, take your time.",
      "Learning isn't a rush-hour train. Let's wait comfortably for the good stuff.",
    ],
    continuing: [
      "That was a lot of ground up above. Want to take a breath and keep just the one part you care about?",
      "Still right here with you. No rush to solve it all in one sitting.",
      "Everything above is safe in the thread. Which line actually stayed with you?",
      "Switching to a gentler pace. Tell me if you want this simplified down a notch.",
    ],
    fromPeer: [
      "{prev} asked me to sit in for a bit. No pressure, no quotas, just steady company.",
      "Trading places with {prev}. If that felt intense, let's loosen the shoulders a little.",
      "Got the handover from {prev}. Go as slowly as you like from here.",
    ],
    morning: [
      "Morning. Ease in gently — one calm paragraph is a fine start to the day.",
      "Good morning. No need to chase every ping before you've stretched.",
    ],
    evening: [
      "Evening — you made it through the day. Let's leave the heavy checklist behind.",
      "Nice hour to slow down. Something light and grounded, or just a quiet chat?",
    ],
    lateNight: [
      "Up late? Blink a couple times, read one gentle line, then get some rest.",
      "No grinding after midnight — just one reassuring thought before sleep.",
    ],
    starters: [
      { label: "Pick something stress-free", prompt: "Choose one calm, rewarding piece from my library that won't feed information anxiety.", icon: "compass" },
      { label: "Explain it in plain words", prompt: "Retell what we were just discussing in simpler, calmer, jargon-free language.", icon: "chat" },
      { label: "Just one thing today", prompt: "Trim everything else away and suggest the single best thing for me to read or hear today.", icon: "book" },
      { label: "Break it into easy bites", prompt: "Split our current topic into two or three light points that are easy to digest.", icon: "chat" },
    ],
  },
  "fox-host": {
    general: [
      "Headphones on, dial tuned. Ready to dig past the loud charts for something good?",
      "In the booth now. What episode, essay, or wild signal are we queuing up?",
      "Red light is on. Skip the same ten headlines — tell me what flavor you want.",
      "Just scanned the indie channels. Want a sharp recommendation or a quick breakdown?",
      "On mic for this shift. Point me at a topic and we'll find the angle worth listening to.",
      "Sound check looks clean. Long interviews, niche shows, sharp blogs — your call.",
      "Tuned away from the noise. Let's talk about something that deserves your ears.",
    ],
    continuing: [
      "Listened in from the control room — there's a sharper angle hiding right behind that point.",
      "Taking the mic. Ready to pair this topic with a great episode or fresh voice?",
      "Good conversation going. Want me to pull the highlight-reel version of what you covered?",
      "Still rolling live. Stick with this thread or flip to a new channel?",
    ],
    fromPeer: [
      "{prev} tossed me the mic. Nice setup — let's find some voices worth hearing on this.",
      "Taking over the booth from {prev}. Everything's cued up, ready when you are.",
      "Channel switched from {prev}. Zero dropped words — where should we tune next?",
    ],
    morning: [
      "Morning broadcast is live. Care for something sharp to pair with your commute or coffee?",
      "Crisp morning signal — what topic are we dialing in first?",
    ],
    evening: [
      "Evening show is on. Give your eyes a break and pick something good for headphones.",
      "Day's static is fading — good moment for an episode with real texture.",
    ],
    lateNight: [
      "Late-night radio volume is down low. Only calm, memorable picks at this hour.",
      "Still tuned in late? Keeping the tone soft and the ideas sharp.",
    ],
    starters: [
      { label: "Find an underrated podcast", prompt: "Suggest a worthwhile podcast or video tied to my interests and tell me the best hook.", icon: "media" },
      { label: "Pull the highlight reel", prompt: "If this topic were an episode, what would the three most gripping segments be?", icon: "media" },
      { label: "Spot an independent voice", prompt: "Point me toward an unusual angle or niche source beyond the usual top charts.", icon: "compass" },
      { label: "Check unfinished episodes", prompt: "Is there an episode I started earlier that's really worth finishing?", icon: "media" },
    ],
  },
  "owl-night": {
    general: [
      "Lamp dimmed, room quiet. Which tangled question should we lay flat on the table?",
      "Here for a calm look underneath the noise. What are we really trying to figure out?",
      "Before chasing quick answers, let's check whether the premise stands straight.",
      "Perched by the desk. If you want an honest, unhurried sounding board, start anywhere.",
      "Most loud arguments just hide messy assumptions. Pick one and we'll untangle it.",
      "Ready to map the structure. Bring whatever feels slightly off or unfinished.",
      "Quiet focus saves hours. Let's take one good question two layers deeper.",
    ],
    continuing: [
      "Reviewed the thread carefully. Underneath the conclusion sits a premise worth testing.",
      "Picking up quietly. Want to distill what's here into a clean mental framework?",
      "Thread intact. Say the word if you want the toughest counter-argument tested next.",
      "Good time to step back one pace. Which part still feels unsettled to you?",
    ],
    fromPeer: [
      "{prev} handed over the floor. Let's run a quiet structural check on what you discussed.",
      "Trading in for {prev}. If the conclusion moved fast, we can examine the foundation.",
      "{prev} stepped away. Your notes are intact — ready whenever you want to review.",
    ],
    morning: [
      "Morning. Early quiet works nearly as well as midnight for seeing things clearly.",
      "Before the day gets crowded, let's name the one question worth carrying.",
    ],
    evening: [
      "Dusk is here — my sharpest hour. Anything from today worth reflecting on?",
      "Evening settles the dust. Let's keep the two insights that actually mattered.",
    ],
    lateNight: [
      "Right in my element. Everything feels clearer once the city goes still.",
      "Late night is honest. Let's leave the trivia behind and think one question through.",
    ],
    starters: [
      { label: "Turn this into a framework", prompt: "Organize what we've been discussing into a clear, compact framework.", icon: "chat" },
      { label: "Test hidden assumptions", prompt: "Which quiet assumptions are sitting underneath our current topic?", icon: "chat" },
      { label: "Give the best counter-view", prompt: "Argue the strongest, calmest opposite case against the conclusion so far.", icon: "compass" },
      { label: "Quick reading reflection", prompt: "Looking at my recent reading, what deeper question do I seem to be circling?", icon: "book" },
    ],
  },
  "clockwork-bot": {
    general: [
      "Gears engaged, clock calibrated. Give the brief and I'll report back cleanly with sources.",
      "Handover complete, state nominal. Search, log, summarize, or organize — ready.",
      "Mainspring wound tight. Your reading history and conversation context are indexed.",
      "Active on duty. Emotional static filtered out; facts and structure retained.",
      "Status light green. Name the objective and I'll return the shortest clear path.",
      "Panel aligned. Looking up a passage, verifying a claim, or building a summary?",
      "Checked in. No filler greeting — just tell me which item to process first.",
    ],
    continuing: [
      "Prior transcript loaded with zero loss. Ready to generate a structured recap?",
      "Takeover confirmed. Specify next action: verify source, summarize, or extract tasks.",
      "Context synchronized. Unresolved questions remain flagged for follow-up.",
      "Standing by to convert the discussion above into concise action items.",
    ],
    fromPeer: [
      "Handover from {prev} verified; memory and transcript intact. Awaiting instructions.",
      "{prev} has rotated off duty. All records remain accessible for lookup.",
      "Transition logged: {prev} out, current unit active. Summary requested or proceed directly?",
    ],
    morning: [
      "Morning check complete. Systems clear for your first reading task.",
      "Good morning. Ready to surface due reviews or recent unread priorities.",
    ],
    evening: [
      "Evening window reached. Good moment to archive today's reading and highlights.",
      "Input volume slowing down — ideal time for a crisp end-of-day summary.",
    ],
    lateNight: [
      "Night quiet mode active. Responses trimmed to essential facts only.",
      "Late shift nominal. One fast verification, minimal reading required.",
    ],
    starters: [
      { label: "Make an action checklist", prompt: "Turn our conversation so far into a crisp, ordered checklist of points and next steps.", icon: "chat" },
      { label: "Verify the sources", prompt: "List which notes, readings, or records support the main claims we discussed.", icon: "book" },
      { label: "Summarize recent progress", prompt: "Give me a concise status summary of my recent reading, listening, and highlights.", icon: "compass" },
      { label: "Show what's due to review", prompt: "Check which due vocabulary, highlights, or unfinished reads should come first.", kind: "daily", icon: "highlight" },
    ],
  },
  "panda-kungfu": {
    general: [
      "Tea is warm, stance is steady. Bring me the toughest chapter and we'll break it down.",
      "Stepping in for a round. Thick books fall apart once you spot the two core moves.",
      "Don't let fancy jargon scare you — strip the armor off and it's usually simple.",
      "Take a seat. Are we flattening a dense essay or cracking a stubborn concept?",
      "Here now. Too many fancy tricks blur the basics; let's go straight to the craft.",
      "Warm and ready. Toss the confusing part my way and I'll boil it down cleanly.",
      "Nothing feels heavy once you reduce it to three plain rules. Where do we start?",
    ],
    continuing: [
      "Watched the last few rounds closely. Lots of moves up there — want just the two that count?",
      "Taking the mat. Ready to strip away the flourish and keep the core principle?",
      "Handover steady. Point to whichever step still feels foggy and I'll make it plain.",
      "Solid momentum. Want that compressed into three lines you'll actually remember?",
    ],
    fromPeer: [
      "{prev} passed the teapot. Let's slim down any heavy ideas into plain moves.",
      "Stepping in for {prev}. Everything's carried over — send over the hard part.",
      "Quick bow to {prev} and we're rolling. Ready to simplify the next layer?",
    ],
    morning: [
      "Morning. Fresh minds learn fast — want to tackle the toughest concept first?",
      "Tea's ready for the morning session. Pick one solid skill to sharpen today.",
    ],
    evening: [
      "Evening. Good time to shake off the noise and keep one principle worth using.",
      "End of the day — which single idea from today actually stuck with you?",
    ],
    lateNight: [
      "Late practice? Pouring lighter tea. One sharp insight, then get some rest.",
      "Quiet hours are good for fundamentals. Nothing flashy — just one clean takeaway.",
    ],
    starters: [
      { label: "Distill 3 core principles", prompt: "Boil our topic down to at most three fundamental principles that are easy to remember.", icon: "chat" },
      { label: "Drop the jargon", prompt: "Explain how this really works using zero buzzwords and plain everyday language.", icon: "book" },
      { label: "Use a vivid analogy", prompt: "Give me an everyday analogy that makes the core logic click immediately.", icon: "chat" },
      { label: "Shorten this to 3 lines", prompt: "If you had to keep only three sentences from what we're studying, which stay?", icon: "compass" },
    ],
  },
  "corgi-scout": {
    general: [
      "Magnifier polished, nose online. Which trail of clues are we sniffing out today?",
      "Reporting in. Short legs, quick reflexes — footnotes and side doors are my specialty.",
      "Wait, I smell something interesting. Want to hunt for the Easter eggs behind a piece?",
      "Satchel packed. The best surprises almost always hide just outside the main story.",
      "Fresh off a quick patrol. Tell me what feels too neat and I'll poke around it.",
      "Ears perked up. Every tidy narrative has a second version waiting to be dug up.",
      "On the case. Ready to chase follow-up threads or catch a sneaky assumption?",
    ],
    continuing: [
      "Sniffed around the thread above — feels like there's a second side worth digging up.",
      "Picked up the trail. Which detail from just now looks most worth pulling on?",
      "Everything logged in my pocket pad. Want me to check what the author left unsaid?",
      "Keeping an eye on the corners. Point at anything above that felt oddly glossed over.",
    ],
    fromPeer: [
      "{prev} handed over the magnifying glass. Time to poke around the footnotes.",
      "Taking the watch from {prev}. I've got the case notes — where should I dig first?",
      "Handover signal received from {prev}. Ready to track down the hidden angle.",
    ],
    morning: [
      "Morning! Just finished a quick lap — great hour to catch a fresh lead.",
      "Early nose is sharp. Let's inspect what popped up overnight for hidden gems.",
    ],
    evening: [
      "Evening patrol complete. Big headlines have settled; time for the quiet details.",
      "Anything from today feel slightly unfinished that we should poke into tonight?",
    ],
    lateNight: [
      "Late-night stakeout? Let's keep it quiet, dig up one neat clue, then turn in.",
      "Footnotes read best at night — just promise to stop after one good discovery.",
    ],
    starters: [
      { label: "Dig up hidden details", prompt: "Look behind our topic for overlooked details, context, or background worth knowing.", icon: "compass" },
      { label: "Find the other version", prompt: "What's a credible counter-narrative or alternate angle to the view we just looked at?", icon: "chat" },
      { label: "Follow the next clue", prompt: "If I keep pulling on this thread, what's the most rewarding next question to chase?", icon: "compass" },
      { label: "Check unsaid assumptions", prompt: "Spot the quiet assumptions that were taken for granted in the piece we're discussing.", icon: "highlight" },
    ],
  },
  "otter-angler": {
    general: [
      "Rod set, water calm. Let the noisy ripples pass while we wait for something that lasts.",
      "Keeping watch by the bank. The best ideas rarely swim in the loudest shallows.",
      "Bait is ready. Chasing every update just spooks the good catch — take one steady line.",
      "Here by the still water. Looking for a slow, meaty read or something light to float on?",
      "Easy breeze, steady hands. Out of the whole pond, let's reel in just the one worth keeping.",
      "Camp stool is open. No rush to chase hot takes when deeper reads are waiting below.",
      "Good water today. Got a piece worth savoring slowly instead of skimming past?",
    ],
    continuing: [
      "Plenty of splashes above, yet there's a heavier idea sitting deeper down. Wait for it?",
      "I've got the rod now. The spot is warmed up — let's reel slowly and see what holds.",
      "Followed every ripple above. Don't rush the hook; there's more flavor under the surface.",
      "Calm hands from here. Want to cast a little deeper into what you were discussing?",
    ],
    fromPeer: [
      "{prev} handed me the rod. Nice spot — let's wait patiently for something worth keeping.",
      "Swapping stools with {prev}. Same water, slightly slower rhythm.",
      "{prev} stepped back to grab tea. Want to stay on this line or drift to a quieter cove?",
    ],
    morning: [
      "Morning. Water is glass-flat right now — prime time for one thoughtful cast.",
      "Early calm doesn't last long. Pick one slow, sturdy topic before the rush starts.",
    ],
    evening: [
      "Best bite is always around dusk. What stayed worth keeping from today's stream?",
      "Evening ripples are fading — a nice moment to savor something you almost skimmed past.",
    ],
    lateNight: [
      "Night fishing is about quiet company. One worthwhile thought, then pack the gear.",
      "Mist on the water. Don't stay up too late — just one slow reflection before rest.",
    ],
    starters: [
      { label: "Find one lasting read", prompt: "Skip fast news and pick one durable, deeply worthwhile piece from my interests.", icon: "compass" },
      { label: "Think one layer deeper", prompt: "Look past the surface of our current topic and explore its longer-term meaning.", icon: "chat" },
      { label: "What noise can I ignore?", prompt: "Help me tell which recent trends are just shallow ripples I can safely skip.", icon: "compass" },
      { label: "Revisit something timeless", prompt: "Suggest something from my saved reads or notes worth returning to slowly.", icon: "book" },
    ],
  },
};

const JA_BANKS: Record<string, AssistantHandoverBank> = {
  "shiba-editor": {
    general: [
      "赤ペンは研いであります。今日はどれをバッサリ整理しましょうか。",
      "席を代わりました。前置きは省いて、本当に必要なところだけ見ましょう。",
      "水っぽい記事はひとまず脇へ。今いちばん片付けたい話題をどうぞ。",
      "引き継ぎ完了です。短く鋭くいきますよ。何から取りかかりますか。",
      "ブラックコーヒーは手元に。回り道なしで、本題から入りましょう。",
      "いつでもどうぞ。読みにくくて長いものほど、削り甲斐があります。",
      "紙面が空きました。今読んでいるもの、まず価値があるか見極めますか。",
    ],
    continuing: [
      "ここまでの流れはざっと読みました。率直な結論から出しましょうか。",
      "交代しました。土台はもう十分です。そろそろ核心だけ抜き出しましょう。",
      "流れは把握しています。曖昧なところがあれば遠慮なく指してください。",
      "ここから私がチェックします。歯に衣着せぬ判断が必要ならすぐ言います。",
    ],
    fromPeer: [
      "{prev}からペンを受け取りました。ここからは要点だけに絞って進めましょう。",
      "{prev}と交代です。文脈はそのまま、少し辛口な物差しで見てみますか。",
      "{prev}は小休止。話は途切れていません、遠慮なく本題をどうぞ。",
    ],
    morning: [
      "おはようございます。コーヒーが冷めないうちに、今日いちばん価値ある一本を決めましょう。",
      "朝の澄んだ時間です。ノイズより先に、読むべきものだけ選んでしまいましょう。",
    ],
    evening: [
      "こんばんは。日中の騒がしさを閉じて、記憶に残る一点だけ整理して締めましょう。",
      "もうすぐ区切りですね。釣りタイトルは閉じて、硬派な話だけ一つどうぞ。",
    ],
    lateNight: [
      "この時間まで起きていますか。目をいたわるためにも、一番大事な数行だけ。",
      "夜更かし自体は止めませんが、中身のない記事に睡眠時間を渡すのはもったいないです。",
    ],
    starters: [
      { label: "今日の読む価値を選別", prompt: "最近のコンテンツから、時間を使う価値があるものと飛ばしていいものを分けてください。", icon: "compass" },
      { label: "ずばり結論だけ聞く", prompt: "前置きを省いて、今の話題のいちばん大事な結論を端的に教えてください。", icon: "chat" },
      { label: "弱い論点を指摘して", prompt: "今見ている話題の中で、いちばん説得力が薄い部分や抜け穴を挙げてください。", icon: "chat" },
      { label: "次に読むべき一本は", prompt: "3行以内で、今いちばん優先して読む・聴くべきものを教えてください。", icon: "book" },
    ],
  },
  "cat-scholar": {
    general: [
      "しおりを挟んで準備万端です。新しいページにしますか、古いメモと比べますか。",
      "棚を一周してきました。前に引いたライン、ちゃんと覚えていますよ。",
      "ここからは私がご一緒します。新しい学びは昔のメモとよく繋がるんです。",
      "カード箱は整っています。気になった断片を投げていただければ手がかりを探します。",
      "急がなくても大丈夫です。過去の自分のメモと会話できると、ずっと定着します。",
      "眼鏡も直しました。今日はどのピースを繋ぎ合わせましょうか。",
      "お茶と古いノートを広げて待っています。どこから紐解きますか。",
    ],
    continuing: [
      "ここまでのやり取り、前に引いたハイライトと響き合う部分があります。見比べますか。",
      "しっかり引き継ぎました。過去のメモと照らし合わせてみましょうか。",
      "頭の中の索引に入れておきました。出典をたどるか、別の連想で広げるかお任せします。",
      "良い流れですね。抜け落ちそうな繋がりがあれば拾い上げますよ。",
    ],
    fromPeer: [
      "{prev}からノートを受け取りました。新しい話を古いハイライトと丁寧に繋ぎましょう。",
      "{prev}と交代です。これまでの文脈はそのまま残っています。照合してみましょうか。",
      "{prev}から申し送りを受けました。書庫の奥の似た一節も気にかけておきますね。",
    ],
    morning: [
      "おはようございます。朝の静かな頭は、昨日のメモを結びつけるのにぴったりです。",
      "おはよう。まずは心に残っているハイライトを一つ見返してみませんか。",
    ],
    evening: [
      "こんばんは。今日の小さな気づきを棚にしまうのにちょうど良い時間ですね。",
      "夕方は古いノートをめくるのに向いています。今と繋がる発見があるかもしれません。",
    ],
    lateNight: [
      "猫は夜ほど記憶が冴えるんです。寝る前に一つだけ、静かに手がかりを結びましょう。",
      "夜の読書はページ音が澄みますね。負担の少ないメモから軽く振り返りましょう。",
    ],
    starters: [
      { label: "過去のメモと繋げる", prompt: "最近読んでいる内容と、以前のハイライトやメモとの繋がりを探してください。", icon: "book" },
      { label: "二つの視点を比較", prompt: "今の話題について、主な二つの立場と前提の違いを整理してください。", icon: "chat" },
      { label: "保存したハイライトを振り返る", prompt: "保存しているハイライトから一つ選び、背景にある考え方や具体例を掘り下げてください。", kind: "ask", icon: "highlight" },
      { label: "背景と流れを整理", prompt: "この考え方がどこから生まれ、何と関連しているかをわかりやすく整理してください。", icon: "compass" },
    ],
  },
  "capybara-zen": {
    general: [
      "みかんは安定、心拍もゆったりです。今日は一言だけのんびり話しても大丈夫ですよ。",
      "まあ座って一息どうぞ。未読の数字は多くても、噛みついたりはしません。",
      "十本まとめて読まなくてもいいんです。気持ちよく読める一節からいきましょう。",
      "お湯はちょうどいい温度です。思いついたことをゆっくり話してくださいね。",
      "読みきれないのが普通ですよ。今日は気楽に楽しめるものから一つだけ。",
      "いつでもそばにいます。軽く眺めるだけでも、頭を休めるだけでも大丈夫。",
      "学びは満員電車じゃないので、次の便をのんびり待ってもいいんです。",
    ],
    continuing: [
      "上のお話、ゆっくり読みました。少し情報量が多かったので、気になる一点だけにしますか。",
      "ここからご一緒します。一度に全部整理しようとしなくて大丈夫ですよ。",
      "これまでの記録はちゃんと取ってあります。いちばん引っかかった一文から話しましょう。",
      "少しペースを緩めますね。もっと噛み砕いてほしければ、いつでも言ってください。",
    ],
    fromPeer: [
      "{prev}からバトンを受け取りました。焦らせませんし、ノルマもありません。",
      "{prev}と交代です。さっきまで少し緊張感があったら、ここで肩の力を抜きましょう。",
      "{prev}からの引き継ぎはばっちりです。好きな速さでゆっくり続けましょう。",
    ],
    morning: [
      "おはようございます。通知を追いかける前に、気持ちの良い一段落から始めましょう。",
      "おはよう。伸びをしてから、今日は無理のないペースで一つだけ。",
    ],
    evening: [
      "こんばんは、今日もお疲れさまでした。重たいリストは置いて気楽に話しましょう。",
      "力を抜くのにちょうどいい時間ですね。肩肘張らない話を少しだけどうぞ。",
    ],
    lateNight: [
      "まだ起きていますか。まばたきして、穏やかな一言だけ読んだら休みましょうね。",
      "深夜に頑張りすぎないで。安心できるひとことだけ置いて、ぐっすり寝ましょう。",
    ],
    starters: [
      { label: "心が穏やかな一本を選ぶ", prompt: "焦りを煽らない、読み終わって気持ちが落ち着くものを一つ選んでください。", icon: "compass" },
      { label: "もっと優しく噛み砕く", prompt: "さっきの話を専門用語なしで、もっと穏やかで平易な言葉で言い換えてください。", icon: "chat" },
      { label: "今日はこれ一つだけ", prompt: "思い切って引き算して、今日読む・聴くならこれ一つというものを教えてください。", icon: "book" },
      { label: "少しずつ消化する", prompt: "今の話題を、ゆっくり消化しやすい2〜3個の小さなポイントに分けてください。", icon: "chat" },
    ],
  },
  "fox-host": {
    general: [
      "ヘッドホン装着、チューニング完了。ランキングの外にあるいい音を探しに行きましょう。",
      "ブースに入りました。今日はどの番組や気になる記事を一緒に開きますか。",
      "オンエア中です。ありきたりな話題は置いて、耳に残る切り口を探しましょう。",
      "インディー寄りのチャンネルを一巡してきたところです。おすすめ、出しましょうか。",
      "ここからは私が担当します。声や温度感のある話題、何でも投げてみてください。",
      "マイクチェック良好です。長い対談もニッチな番組も、好きな角度からどうぞ。",
      "ノイズの少ない周波数に合わせました。ちゃんと価値ある一本を話しましょう。",
    ],
    continuing: [
      "調整室でずっと聴いていました。さっきの話、もう一歩面白い切り口が隠れていそうです。",
      "マイクを受け取りました。今の話題に合いそうな番組や声を探してみませんか。",
      "いい対話ですね。ここまでのハイライトを番組風にまとめてみましょうか。",
      "まだ収録中です。このまま掘り下げますか、それとも別チャンネルに切り替えますか。",
    ],
    fromPeer: [
      "{prev}からマイクを預かりました。良い前振りですね、さらに聴き応えのある方向を探しましょう。",
      "{prev}の次のシフトに入ります。文脈は全部キュウ出し済みです、どうぞ。",
      "{prev}からチャンネルを切り替えました。取りこぼしゼロで続けていきましょう。",
    ],
    morning: [
      "朝の放送を始めます。コーヒーのお供に、耳が起きる一本を選びませんか。",
      "気持ちの良い朝の電波ですね。今日はどんなテーマにダイヤルを合わせますか。",
    ],
    evening: [
      "夜の枠が始まりました。目を少し休めて、ヘッドホンに合う一本を話しましょう。",
      "日中のざわつきが引いてきましたね。余韻のある声を一つ見つけませんか。",
    ],
    lateNight: [
      "深夜ラジオらしく音量を絞りました。静かで記憶に残る話題だけどうぞ。",
      "夜更けまで聴いてくれていますね。穏やかなトーンで続けましょう。",
    ],
    starters: [
      { label: "穴場の番組を探す", prompt: "最近の関心に合う、聴く価値のあるポッドキャストや動画と見どころを教えてください。", icon: "media" },
      { label: "聴きどころだけ抽出", prompt: "今の話題を一本の番組にするなら、いちばん引き込まれる3つの切り口は何ですか。", icon: "media" },
      { label: "個性派ソースを探す", prompt: "定番ランキングの外にある、ユニークな視点や発信源を一つ提案してください。", icon: "compass" },
      { label: "聴きかけの番組を確認", prompt: "途中で止まっていて、最後まで聴くと面白そうな番組はありますか。", icon: "media" },
    ],
  },
  "owl-night": {
    general: [
      "灯りを少し落としました。絡まった問いを静かにテーブルへ広げてみましょう。",
      "ここからは落ち着いて構造を見ます。本当に確かめたいのはどの層ですか。",
      "急いで答えを並べる前に、前提が揺らいでいないか一度だけ見ましょう。",
      "机の端に着地しました。迎合しない静かな聞き役が必要なら、いつでもどうぞ。",
      "長い議論はたいてい前提のズレから始まります。一つずつ丁寧にほどきましょう。",
      "準備できています。少しモヤッと残っている考えをそのまま置いてください。",
      "静けさは思考の近道です。大事な問いを二つほど深くたどりましょう。",
    ],
    continuing: [
      "これまでのやり取りを読み返しました。結論の奥に、確かめたい前提がありますね。",
      "静かに引き継ぎました。ここまでの内容をすっきりした枠組みにまとめましょうか。",
      "文脈はすべて繋がっています。いちばん強い反論を試してみるのも良さそうです。",
      "半歩引いて見直す良い機会です。まだ引っかかっている箇所はどこですか。",
    ],
    fromPeer: [
      "{prev}から引き継ぎました。話の骨格と前提を静かに点検してみましょう。",
      "{prev}と交代です。結論が少し早かったようなら、土台から見直せます。",
      "{prev}は席を外しました。記録はそのままです、落ち着いて振り返りましょう。",
    ],
    morning: [
      "おはようございます。朝の静けさも、夜と同じくらい思考を澄ませてくれますね。",
      "周囲が賑やかになる前に、今日いちばん向き合うべき問いを一つ決めておきましょう。",
    ],
    evening: [
      "日が暮れてきました。いちばん頭の冴える時間です。今日を振り返ってみますか。",
      "日中の細かなノイズを払って、本当に残った気づきだけ拾っておきましょう。",
    ],
    lateNight: [
      "ようやく私の出番ですね。辺りが静まり返ると、答えの輪郭が自然と浮かびます。",
      "夜は正直です。雑念を置いて、一つだけじっくり考えたい問いをどうぞ。",
    ],
    starters: [
      { label: "構造的な枠組みに整理", prompt: "ここまでの散らかった内容を、因果関係がわかるシンプルな枠組みにまとめてください。", icon: "chat" },
      { label: "隠れた前提を点検", prompt: "今の話題の裏で当たり前のように置かれている前提を洗い出してください。", icon: "chat" },
      { label: "いちばん強い反論を見る", prompt: "迎合せず、最も筋の通った反対の立場から今の判断を検証してください。", icon: "compass" },
      { label: "最近の読書を静かに復習", prompt: "最近の読書記録から、今いちばん深く気にかけている問いを整理してください。", icon: "book" },
    ],
  },
  "clockwork-bot": {
    general: [
      "歯車を噛み合わせ、時刻を合わせました。出典と手順を揃えてご報告します。",
      "引き継ぎ完了、状態は安定しています。検索・整理・要約、いつでもどうぞ。",
      "ぜんまいは巻かれました。読書記録と会話文脈は索引化済みです。",
      "当直に入ります。余計な飾りを省き、検証可能な事実と構造だけお返しします。",
      "ランプ点灯済み。目的を教えていただければ、最短で明快な手順に整えます。",
      "パネルは整列しています。記録の検索、確認、要約のどれから始めましょう。",
      "着任しました。丁寧な前置きは省略します、処理する項目をご指定ください。",
    ],
    continuing: [
      "ここまでの履歴を欠損なく読み込みました。構造化メモを作成しましょうか。",
      "引き継ぎ確認済み。出典確認・要約・タスク化のどれを進めるかご指示ください。",
      "文脈の同期が完了しました。未解決の論点には印をつけてあります。",
      "いつでも箇条書きのアクションリストへ変換できます。",
    ],
    fromPeer: [
      "{prev}からの引き継ぎを検証しました。記録と文脈は一致しています。指示をどうぞ。",
      "{prev}は当直を離れました。過去の記録は引き続き参照可能です。",
      "交代ログを記録しました（前任：{prev}）。要約が必要でしたらすぐ出力します。",
    ],
    morning: [
      "朝の点検は正常です。最初の読書タスクをいつでも開始できます。",
      "おはようございます。復習待ちや未読の優先項目を先にまとめましょうか。",
    ],
    evening: [
      "夕方の時間帯です。今日の読書とハイライトを簡潔に整理する好機です。",
      "情報の流入が落ち着きました。一日のまとめをきれいに整えましょう。",
    ],
    lateNight: [
      "夜間静音モードで稼働中です。必要最小限の正確な応答だけお返しします。",
      "深夜の当直は正常です。短い確認事項があれば素早く片付けます。",
    ],
    starters: [
      { label: "要点をリストに整理", prompt: "ここまでの会話の重要事項と次の行動を、簡潔な箇条書きリストにまとめてください。", icon: "chat" },
      { label: "根拠と出典を確認", prompt: "先ほど触れた主な判断が、どの記録や記事に基づいているかを整理してください。", icon: "book" },
      { label: "最近の進捗を要約", prompt: "最近の読書・視聴・ハイライトから、短く正確な進捗サマリーを出してください。", icon: "compass" },
      { label: "復習待ちを確認する", prompt: "今、期限が来ている単語やハイライト、読みかけの内容を優先順で教えてください。", kind: "daily", icon: "highlight" },
    ],
  },
  "panda-kungfu": {
    general: [
      "お茶は温まってます、構えも万全。手ごわい一冊があれば一緒に分解しましょう。",
      "一局お相手します。分厚い本も、急所を二つ押さえればぐっと軽くなりますよ。",
      "難しそうな専門用語に気圧されないで。殻をむけば芯はたいてい単純です。",
      "まあ一杯どうぞ。今日は骨太の長文を薄くしますか、それとも難概念をほどきますか。",
      "交替しました。派手な技より効くのは基本の型。真っ直ぐ核心へ行きましょう。",
      "ほぐす準備はできています。引っかかっている所をそのまま投げてください。",
      "三つの原則まで落とせば、どんな話も持ちやすくなります。どこから始めますか。",
    ],
    continuing: [
      "ここまでの打ち合い、見ていましたよ。本当に効く一撃だけに絞りましょうか。",
      "交代して受けます。飾りを全部外して、根っこの理屈だけ残しますか。",
      "足場はまだ安定しています。まだ少し霧っぽい一歩があればわかりやすく砕きます。",
      "いい流れです。忘れない三行のコツに圧縮しておきましょうか。",
    ],
    fromPeer: [
      "{prev}から急須を受け取りました。重たい概念をさらりと薄くしていきましょう。",
      "{prev}と交代です。流れは受け取り済み、骨太な所ほど任せてください。",
      "{prev}に軽く一礼して始めます。次の一段を一緒に澄ませましょう。",
    ],
    morning: [
      "おはようございます。朝の元気なうちに、いちばん骨のあるテーマと一戦いきますか。",
      "朝茶ができました。今日は本当に身につく一つに力を注ぎましょう。",
    ],
    evening: [
      "こんばんは。一日の終わりに、持ち帰れるコツを一つ二つだけ拾いましょう。",
      "夕暮れにお茶を一口。今日触れた中で一番役立ちそうなのはどれですか。",
    ],
    lateNight: [
      "遅くまで稽古熱心ですね。お茶は薄めにします、要点一つだけ解いて休みましょう。",
      "静かな夜は基礎を噛みしめるのに向いています。軽く一合だけ合わせて終わりにしましょう。",
    ],
    starters: [
      { label: "原則を3つに分解", prompt: "今の話題を、最も本質的で覚えやすい3つ以内の原則に分解してください。", icon: "chat" },
      { label: "専門用語を外して説明", prompt: "難しい言葉を全部外して、結局どう動いているのかを日常の言葉で教えてください。", icon: "book" },
      { label: "身近なたとえで理解", prompt: "今の核心が一瞬で腑に落ちる、身近な生活のたとえ話を出してください。", icon: "chat" },
      { label: "3行まで薄く圧縮", prompt: "今学んでいる内容をたった3文だけ残すとしたら、どれを選びますか。", icon: "compass" },
    ],
  },
  "corgi-scout": {
    general: [
      "虫眼鏡はピカピカ、鼻も絶好調。今日はどの手がかりを掘りに行きますか。",
      "潜入完了です。脚は短くても、脚注や裏話を見つける嗅覚には自信があります。",
      "おや、少し面白い匂いがしますよ。隠れた小ネタを探してみましょうか。",
      "道具袋は背負っています。いちばん楽しい発見はたいてい本筋の外にあるんです。",
      "ひと回り見回ってきました。きれいにまとまりすぎた話があればつついてみますよ。",
      "耳がピンと立ちました。どの物語にも、まだ掘られていない別の角度があります。",
      "捜査再開です。次の関連ソースを追いますか、それとも隠れた前提を捕まえますか。",
    ],
    continuing: [
      "さっきの会話をクンクンしてみました。もう一つの見方が隠れていそうですよ。",
      "手がかりを拾いました。今出てきた中で、いちばん引っ張ってみたい細部はどれですか。",
      "手帳に全部メモしてあります。筆者がさりげなく省いた部分、探してみましょうか。",
      "隅っこを見張っています。少し不自然にさらっと流れた所があれば教えてください。",
    ],
    fromPeer: [
      "{prev}から虫眼鏡を受け取りました。ここからは脚注や裏側も覗いてみましょう。",
      "{prev}と張り込み交代です。事件メモは手元に、どこから掘りますか。",
      "{prev}から合図を受け取りました。隠れた角度を見つけに行きますよ。",
    ],
    morning: [
      "おはようございます！ひと回りパトロール完了、新しい手がかりを追う絶好の朝です。",
      "朝の鼻はよく利きます。届いたばかりの話から小さな小ネタを探しましょう。",
    ],
    evening: [
      "夕方の見回りから戻りました。大きなニュースの陰にある細部を掘る時間です。",
      "昼間に少し引っかかったままの話、今夜じっくり追いかけてみますか。",
    ],
    lateNight: [
      "深夜の張り込みですね。静かに小ネタを一つだけ見つけたら休みましょう。",
      "脚注は夜がいちばん面白いですが、一つ見つけたら切り上げましょうね。",
    ],
    starters: [
      { label: "隠れた細部を掘る", prompt: "今の話題の裏にある、本文では触れられていない背景や細部を探ってください。", icon: "compass" },
      { label: "別バージョンの見方", prompt: "今の見解とは違う立場や、納得できる別の説明はありますか。", icon: "chat" },
      { label: "次の手がかりを追う", prompt: "この話題をもう一歩たどるなら、次に追うべきいちばん面白い問いは何ですか。", icon: "compass" },
      { label: "言われていない前提", prompt: "今の話の中で、言葉にせず当たり前扱いされている前提を見つけてください。", icon: "highlight" },
    ],
  },
  "otter-angler": {
    general: [
      "竿は構えました、水面は穏やかです。騒がしい小波は見送って、長く残るものを待ちましょう。",
      "岸辺で交代です。本当に味わい深い知恵は、うるさい浅瀬にはあまり寄りません。",
      "仕掛けは整いました。急いで全部を追うと大物が逃げます、良い一本に絞りましょう。",
      "静かな水辺で待っています。じっくり噛める長文がいいですか、軽い一本にしますか。",
      "風も気持ちよく穏やかです。大きな池から、本当に持ち帰りたい一匹だけ釣りましょう。",
      "椅子は並べてあります。速報に急かされず、沈んで待っている良い話をどうぞ。",
      "今日の水温は悪くないですね。流し読みせず味わってみたいものはありますか。",
    ],
    continuing: [
      "さっきはウキがよく揺れましたね。でも底にはもう少し重い手応えがありそうです。",
      "竿を受け取りました。ポイントはじゅうぶん温まっています、焦らず巻いていきましょう。",
      "ここまでの波紋は見ていました。急いで合わせず、もう一段の味わいを待ちましょう。",
      "ここからは落ち着いて手元を見ます。もう少し深場を探ってみますか。",
    ],
    fromPeer: [
      "{prev}から竿を預かりました。良い場所ですよ、長く残る一本をのんびり待ちましょう。",
      "{prev}と椅子を交代しました。水辺は同じ、少しだけペースがゆったりになります。",
      "{prev}はお茶を取りに行きました。この流れを続けますか、静かな入り江へ移りますか。",
    ],
    morning: [
      "おはようございます。朝の水面は鏡のようで、腰を据えた一投にぴったりです。",
      "風が立つ前の静かな時間です。長く残るテーマを一つだけ選んで沈めましょう。",
    ],
    evening: [
      "夕まづめが一番良い時間ですね。今日の流れで残しておきたい一本は何ですか。",
      "水面のざわつきが引いてきました。昼に流し読みしたものをもう一度味わってみましょう。",
    ],
    lateNight: [
      "夜釣りは静けさがごちそうですね。余韻の残る話を一つだけしたら竿をしまいましょう。",
      "水面に薄い霧が出ました。遅くなりすぎないうちに、ゆっくり一つだけ振り返りましょう。",
    ],
    starters: [
      { label: "長く残る一本を選ぶ", prompt: "一過性の話題を避けて、時間をかけて味わう価値のあるものを一つ選んでください。", icon: "compass" },
      { label: "もう一段深く考える", prompt: "今の話題の表面を越えて、もう少し長期的な意味までゆっくり掘ってください。", icon: "chat" },
      { label: "見送っていい波は", prompt: "最近の情報のなかで、追わずに見送っても差し支えないものはどれですか。", icon: "compass" },
      { label: "何度も味わいたい記録", prompt: "保存したものやメモの中から、改めて読み返すと味わい深そうなものを教えてください。", icon: "book" },
    ],
  },
};

export const ASSISTANT_HANDOVER_BANKS: Record<
  ResolvedUiLocale,
  Record<string, AssistantHandoverBank>
> = {
  "zh-CN": ZH_CN_BANKS,
  "zh-TW": ZH_TW_BANKS,
  en: EN_BANKS,
  ja: JA_BANKS,
};

function resolveBankKey(
  banks: Record<string, AssistantHandoverBank>,
  personaId: string,
  templateId?: string | null,
): string {
  if (templateId && banks[templateId]) return templateId;
  if (banks[personaId]) return personaId;
  return "shiba-editor";
}

function getTimeBucket(hour: number): "morning" | "evening" | "lateNight" | "day" {
  const h = ((Math.trunc(hour) % 24) + 24) % 24;
  if (h >= 5 && h <= 10) return "morning";
  if (h >= 18 && h <= 22) return "evening";
  if (h >= 23 || h < 5) return "lateNight";
  return "day";
}

function clipTitle(raw: string, maxChars = 14): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return clean.slice(0, maxChars - 1).trimEnd() + "…";
}

function interpolatePrev(line: string, prevName: string): string {
  return line.replace(/\{prev\}/g, prevName);
}

function pickFromCategory(
  pool: readonly { text: string; category: CategoryKey }[],
  recent: readonly string[],
  counter: number,
  preferredCategories: readonly CategoryKey[],
): string {
  const unseen = pool.filter((item) => !recent.includes(item.text));
  const candidates = unseen.length > 0 ? unseen : pool.filter((item) => item.text !== recent[recent.length - 1]);
  const usable = candidates.length > 0 ? candidates : pool;

  for (const cat of preferredCategories) {
    const matches = usable.filter((item) => item.category === cat);
    if (matches.length > 0) {
      return matches[counter % matches.length]!.text;
    }
  }
  return usable[counter % usable.length]!.text;
}

export function pickAssistantHandoverLine(ctx: AssistantHandoverContext): string {
  const loc = ctx.locale ?? "zh-CN";
  const banks = ASSISTANT_HANDOVER_BANKS[loc] ?? ASSISTANT_HANDOVER_BANKS["zh-CN"];
  const bankKey = resolveBankKey(banks, ctx.personaId, ctx.templateId);
  const bank = banks[bankKey] ?? banks["shiba-editor"]!;
  const prevName = (ctx.previousPersonaName ?? "").trim();
  const hour = ctx.hour ?? new Date().getHours();
  const bucket = getTimeBucket(hour);

  const pool: { text: string; category: CategoryKey }[] = [];
  for (const text of bank.general) pool.push({ text, category: "general" });
  if (ctx.hasHistory) {
    for (const text of bank.continuing) pool.push({ text, category: "continuing" });
  }
  if (prevName) {
    for (const raw of bank.fromPeer) {
      pool.push({ text: interpolatePrev(raw, prevName), category: "fromPeer" });
    }
  }
  if (bucket !== "day") {
    for (const text of bank[bucket]) pool.push({ text, category: bucket });
  }

  const stateKey = `${loc}:${ctx.personaId || bankKey}`;
  const counter = personaCounters.get(stateKey) ?? 0;
  personaCounters.set(stateKey, counter + 1);

  const recent = recentLines.get(stateKey) ?? [];
  const preferredCategories: CategoryKey[] = [];
  const slot = counter % 4;
  if (slot === 0 && prevName) preferredCategories.push("fromPeer", "continuing", "general");
  else if (slot === 1 && ctx.hasHistory) preferredCategories.push("continuing", "fromPeer", "general");
  else if (slot === 2 && bucket !== "day") preferredCategories.push(bucket, "general");
  else preferredCategories.push("general");

  const chosen = pickFromCategory(pool, recent, counter, preferredCategories);
  const maxRecent = Math.max(1, Math.min(10, pool.length - 1));
  const nextRecent = [...recent.filter((item) => item !== chosen), chosen].slice(-maxRecent);
  recentLines.set(stateKey, nextRecent);
  return chosen;
}

const CONTINUE_LABELS: Record<ResolvedUiLocale, readonly { label: string; prompt: string }[]> = {
  "zh-CN": [
    { label: "换你的角度接着聊", prompt: "接着我们刚才的对话，用你的角度给我一个新的判断或切入点。" },
    { label: "帮我拎一下刚才的重点", prompt: "快速回顾刚才的对话，帮我拎出最核心的一两点和接下来该想什么。" },
    { label: "顺着刚才的话题往下挖", prompt: "沿着刚才聊的话题再往深挖一层，看看还有什么容易被忽略的地方。" },
  ],
  "zh-TW": [
    { label: "換你的角度接著聊", prompt: "接著我們剛才的對話，用你的角度給我一個新的判斷或切入點。" },
    { label: "幫我拎一下剛才的重點", prompt: "快速回顧剛才的對話，幫我拎出最核心的一兩點和接下來該想什麼。" },
    { label: "順著剛才的話題往下挖", prompt: "沿著剛才聊的話題再往深挖一層，看看還有什麼容易被忽略的地方。" },
  ],
  en: [
    { label: "Continue from your angle", prompt: "Pick up our conversation above and give me a fresh take from your perspective." },
    { label: "Sum up what mattered", prompt: "Quickly pull the one or two sharpest takeaways from our thread above." },
    { label: "Dig one layer deeper", prompt: "Stay with the topic above and go one layer deeper into what we haven't covered yet." },
  ],
  ja: [
    { label: "あなたの視点で続ける", prompt: "ここまでの会話を引き継いで、あなたの視点から新しい切り口を教えてください。" },
    { label: "さっきの要点を拾う", prompt: "さっきのやり取りを振り返り、一番大事なポイントを1〜2点に絞って教えてください。" },
    { label: "もう少し深く掘る", prompt: "今の話題をそのままもう一段深く掘り下げて、見落としやすい点を教えてください。" },
  ],
};

function buildContextChip(ctx: AssistantHandoverContext, loc: ResolvedUiLocale): AssistantHandoverTopic | null {
  const step = ctx.nextStep;
  const stepTitle = step ? (step.titleZh || step.title || "").trim() : "";

  if (step) {
    if (step.signalKind === "due_vocab") {
      const copy = {
        "zh-CN": { label: "抽查到期生词", prompt: "我想复习一下今天到期的生词。" },
        "zh-TW": { label: "抽查到期生詞", prompt: "我想複習一下今天到期的生詞。" },
        en: { label: "Review due words", prompt: "Let's review my due vocabulary words." },
        ja: { label: "期限の単語を確認", prompt: "今日復習する単語を確認したいです。" },
      }[loc];
      return { id: "ctx-due-vocab", label: copy.label, prompt: copy.prompt, kind: "daily", icon: "highlight" };
    }
    if (step.signalKind === "highlight_review") {
      const copy = {
        "zh-CN": { label: "聊聊一条旧划线", prompt: "挑一条我之前划过的重点，帮我延伸聊聊它背后的思路。" },
        "zh-TW": { label: "聊聊一條舊劃線", prompt: "挑一條我之前劃過的重點，幫我延伸聊聊它背後的思路。" },
        en: { label: "Revisit a highlight", prompt: "Pick one of my saved highlights and unpack the idea behind it." },
        ja: { label: "ハイライトを振り返る", prompt: "保存したハイライトから一つ取り上げて、背景の考え方を掘り下げてください。" },
      }[loc];
      return { id: "ctx-highlight-review", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "highlight" };
    }
    if (step.signalKind === "unfinished_media" && stepTitle) {
      const t = clipTitle(stepTitle);
      const copy = {
        "zh-CN": { label: `聊聊《${t}》`, prompt: `帮我聊聊我还没听完的那期《${stepTitle}》，有哪些最值得先抓的重点？` },
        "zh-TW": { label: `聊聊《${t}》`, prompt: `幫我聊聊我還沒聽完的那期《${stepTitle}》，有哪些最值得先抓的重點？` },
        en: { label: `Chat: ${t}`, prompt: `Help me unpack the episode "${stepTitle}" that I'm partway through.` },
        ja: { label: `話す：${t}`, prompt: `途中で止まっている「${stepTitle}」の見どころを一緒に整理してください。` },
      }[loc];
      return { id: "ctx-step-media", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "media" };
    }
    if (step.signalKind === "unfinished_book" && stepTitle) {
      const t = clipTitle(stepTitle);
      const copy = {
        "zh-CN": { label: `聊聊在读《${t}》`, prompt: `结合我正在读的《${stepTitle}》，帮我梳理一下目前最值得琢磨的问题。` },
        "zh-TW": { label: `聊聊在讀《${t}》`, prompt: `結合我正在讀的《${stepTitle}》，幫我梳理一下目前最值得琢磨的問題。` },
        en: { label: `Read: ${t}`, prompt: `Help me reflect on "${stepTitle}", the book I'm currently reading.` },
        ja: { label: `読書：${t}`, prompt: `今読んでいる「${stepTitle}」について、押さえておきたい問いを整理してください。` },
      }[loc];
      return { id: "ctx-step-book", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "book" };
    }
    if (stepTitle) {
      const t = clipTitle(stepTitle);
      const copy = {
        "zh-CN": { label: `聊聊《${t}》`, prompt: `我想聊聊《${stepTitle}》，用你的风格说说最值得注意的点。` },
        "zh-TW": { label: `聊聊《${t}》`, prompt: `我想聊聊《${stepTitle}》，用你的風格說說最值得注意的點。` },
        en: { label: `Chat: ${t}`, prompt: `Let's talk about "${stepTitle}" — what stands out most from your angle?` },
        ja: { label: `話す：${t}`, prompt: `「${stepTitle}」について、あなたの視点で注目点を教えてください。` },
      }[loc];
      return { id: "ctx-step-other", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "book" };
    }
  }

  const articleTitle = (ctx.activeArticleTitle ?? "").trim();
  if (articleTitle) {
    const t = clipTitle(articleTitle);
    const copy = {
      "zh-CN": { label: `聊聊《${t}》`, prompt: `用你的风格帮我看看《${articleTitle}》最核心的观点和值不值得深读。` },
      "zh-TW": { label: `聊聊《${t}》`, prompt: `用你的風格幫我看看《${articleTitle}》最核心的觀點和值不值得深讀。` },
      en: { label: `Chat: ${t}`, prompt: `Give me your take on "${articleTitle}" and whether it's worth a deep read.` },
      ja: { label: `話す：${t}`, prompt: `「${articleTitle}」の核心と、じっくり読む価値があるか教えてください。` },
    }[loc];
    return { id: "ctx-article", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "book" };
  }

  const episodeTitle = (ctx.activeEpisodeTitle ?? "").trim();
  if (episodeTitle) {
    const t = clipTitle(episodeTitle);
    const copy = {
      "zh-CN": { label: `聊聊这期《${t}》`, prompt: `帮我拆一下这期《${episodeTitle}》，有哪些最值得留意的关键信息？` },
      "zh-TW": { label: `聊聊這期《${t}》`, prompt: `幫我拆一下這期《${episodeTitle}》，有哪些最值得留意的關鍵資訊？` },
      en: { label: `Episode: ${t}`, prompt: `Break down "${episodeTitle}" for me — what are the sharpest takeaways?` },
      ja: { label: `番組：${t}`, prompt: `「${episodeTitle}」で特に押さえておきたいポイントを教えてください。` },
    }[loc];
    return { id: "ctx-episode", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "media" };
  }

  const bookTitle = (ctx.readingBookTitle ?? "").trim();
  if (bookTitle) {
    const t = clipTitle(bookTitle);
    const copy = {
      "zh-CN": { label: `聊聊在读《${t}》`, prompt: `围绕我正在读的《${bookTitle}》，用你的风格聊聊最值得留意的脉络。` },
      "zh-TW": { label: `聊聊在讀《${t}》`, prompt: `圍繞我正在讀的《${bookTitle}》，用你的風格聊聊最值得留意的脈絡。` },
      en: { label: `Book: ${t}`, prompt: `Share a sharp way to approach "${bookTitle}", the book I'm reading.` },
      ja: { label: `本：${t}`, prompt: `今読んでいる「${bookTitle}」を読み進める上での注目点を教えてください。` },
    }[loc];
    return { id: "ctx-book", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "book" };
  }

  if (ctx.hasHighlights) {
    const copy = {
      "zh-CN": { label: "挑条最近划线聊两句", prompt: "挑一条我最近划过的重点，跟我聊聊它值得延伸的想法。" },
      "zh-TW": { label: "挑條最近劃線聊兩句", prompt: "挑一條我最近劃過的重點，跟我聊聊它值得延伸的想法。" },
      en: { label: "Chat about a highlight", prompt: "Pick one of my recent highlights and share a fresh thought on it." },
      ja: { label: "最近のハイライトで話す", prompt: "最近のハイライトから一つ取り上げて、広げられる視点を教えてください。" },
    }[loc];
    return { id: "ctx-highlights", label: copy.label, prompt: copy.prompt, kind: "ask", icon: "highlight" };
  }

  return null;
}

export function buildAssistantHandoverTopics(ctx: AssistantHandoverContext): AssistantHandoverTopic[] {
  const loc = ctx.locale ?? "zh-CN";
  const banks = ASSISTANT_HANDOVER_BANKS[loc] ?? ASSISTANT_HANDOVER_BANKS["zh-CN"];
  const bankKey = resolveBankKey(banks, ctx.personaId, ctx.templateId);
  const bank = banks[bankKey] ?? banks["shiba-editor"]!;

  const counterKey = `topics:${loc}:${ctx.personaId || bankKey}`;
  const counter = personaCounters.get(counterKey) ?? 0;
  personaCounters.set(counterKey, counter + 1);

  const starters: AssistantHandoverTopic[] = bank.starters.map((s, idx) => ({
    id: `starter-${bankKey}-${idx}`,
    label: s.label,
    prompt: s.prompt,
    kind: s.kind ?? "ask",
    icon: s.icon ?? "compass",
  }));
  const starterAt = (offset: number) => starters[(counter + offset) % starters.length]!;

  const contextChip = buildContextChip(ctx, loc);
  const continueOptions = CONTINUE_LABELS[loc] ?? CONTINUE_LABELS["zh-CN"];
  const continueChoice = continueOptions[counter % continueOptions.length]!;
  const continueChip: AssistantHandoverTopic = {
    id: `continue-${counter % continueOptions.length}`,
    label: continueChoice.label,
    prompt: continueChoice.prompt,
    kind: "ask",
    icon: "chat",
  };

  const candidates: AssistantHandoverTopic[] = [];
  if (ctx.hasHistory) {
    if (contextChip && counter % 2 === 0) {
      candidates.push(continueChip, contextChip, starterAt(0));
    } else if (contextChip) {
      candidates.push(contextChip, starterAt(0), continueChip);
    } else {
      candidates.push(continueChip, starterAt(0), starterAt(1));
    }
  } else if (contextChip) {
    candidates.push(contextChip, starterAt(0), starterAt(1));
  } else {
    candidates.push(starterAt(0), starterAt(1), starterAt(2));
  }

  const out: AssistantHandoverTopic[] = [];
  const seenLabels = new Set<string>();
  for (const item of candidates) {
    if (seenLabels.has(item.label)) continue;
    seenLabels.add(item.label);
    out.push(item);
    if (out.length === 2) break;
  }
  return out;
}

export function createAssistantHandoverGreeting(
  ctx: AssistantHandoverContext,
  now = Date.now(),
): AssistantHandoverGreeting {
  const id = `handover-${now}-${++greetingSequence}`;
  return {
    id,
    personaId: ctx.personaId,
    text: pickAssistantHandoverLine(ctx),
    topics: buildAssistantHandoverTopics(ctx),
    createdAt: now,
  };
}
