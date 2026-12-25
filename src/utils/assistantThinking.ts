/**
 * [INPUT]: depends on ResolvedUiLocale from ./i18n
 * [OUTPUT]: exports AssistantThinkingMode, AssistantThinkingBank, ASSISTANT_THINKING_STEP_SEC, ASSISTANT_THINKING_BANKS, allocateThinkingSeed, and pickAssistantThinkingLine
 * [POS]: Persona-specific, playful deadpan thinking copy engine for the Learning Assistant collapsible thinking pill across 4 locales
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import type { ResolvedUiLocale } from "./i18n";

export type AssistantThinkingMode = "chat" | "picks";

export interface AssistantThinkingBank {
  opening: readonly string[];
  quips: readonly string[];
  deep: readonly string[];
  picks: readonly string[];
  lateNight: readonly string[];
}

export const ASSISTANT_THINKING_STEP_SEC = 4;

let nextThinkingSeed = 0;

/**
 * Allocates a monotonically advancing seed with a small random offset
 * so consecutive assistant turns don't open with the exact same line.
 */
export function allocateThinkingSeed(): number {
  const step = 1 + Math.floor(Math.random() * 2);
  nextThinkingSeed = (nextThinkingSeed + step) % 1_000_000;
  return nextThinkingSeed;
}

const ZH_CN_BANKS: Record<string, AssistantThinkingBank> = {
  "panda-kungfu": {
    opening: [
      "先温壶茶，顺手找这题的破绽…",
      "别慌，正在把厚书拍薄…",
      "起手式已摆好，容我拆一拆…",
      "正在替你把花架子全卸了…",
    ],
    quips: [
      "厚书读薄，靠的不是蛮力，是少走弯路…",
      "招式越花哨，底层往往就两句话…",
      "废招比真功夫多，我先帮你筛一遍…",
      "茶快凉了，这题的命门也快摸到了…",
      "武功怕练杂，读书怕被车轱辘话绕晕…",
    ],
    deep: [
      "这题有点内力，正帮你拆到底层心法…",
      "别催，大招蓄力总比平 A 慢两秒…",
      "没走神，正在把三页废话压成三行字…",
    ],
    picks: [
      "正在书堆里挑一本配得上你内力的…",
      "水文一掌推开，留块硬骨头给你…",
      "先替你过两招，好货再递过去…",
    ],
    lateNight: [
      "这么晚还练功，茶我给你换淡点的…",
      "夜深人静，正好偷学两招硬心法…",
    ],
  },
  "shiba-editor": {
    opening: [
      "红笔拿好了，先挤干水分…",
      "正在把铺垫三千字的废话删掉…",
      "让我看看这题有几成干货…",
      "先砍掉车轱辘话，马上给结论…",
    ],
    quips: [
      "好观点从来不需要五段「众所周知」…",
      "正在替你过滤掉 80% 的情绪和形容词…",
      "有些文章写很长，是因为作者还没想明白…",
      "别急，正在把正确的废话请出门…",
      "审稿最耗时的，是确认它不是标题党…",
    ],
    deep: [
      "稿子有点长，我正在狠心做减法…",
      "没卡住，是在把大段文字砍到只剩骨头…",
      "为了让你少看五百字，我得多想五秒…",
    ],
    picks: [
      "正在毙掉一堆凑字数的更新…",
      "挑稿子比写稿子累，总算翻出篇像样的…",
      "标题党已清退，正在核对最后两篇…",
    ],
    lateNight: [
      "深夜加审一版，别拿水文熬自己的夜…",
      "都这个点了，只给你留最值钱的几句…",
    ],
  },
  "cat-scholar": {
    opening: [
      "稍等，我去翻翻你的旧账本…",
      "这话耳熟，你以前好像划过类似的…",
      "正在书架和旧笔记之间跑腿…",
      "别动，刚想起你上次存过一条线索…",
    ],
    quips: [
      "人类总爱忘事，好在我的记忆没关机…",
      "新问题里，多半藏着旧笔记写过的答案…",
      "正在把你半年前划的重点拎出来对质…",
      "读书不串起来，就像攒了一屋子单只袜子…",
      "翻旧笔记从不嫌烦，就怕它正好打脸新观点…",
    ],
    deep: [
      "线索有点多，猫脑正在交叉核对出处…",
      "别急，快把几本旧书的蛛丝马迹连成线了…",
      "档案柜翻到底层了，马上把证据端上来…",
    ],
    picks: [
      "看看哪篇新文章能接上你上周的坑…",
      "正在给你的旧划线找个聊得来的新对手…",
      "翻了一圈，挑篇能和旧笔记碰出火花的…",
    ],
    lateNight: [
      "猫科动物半夜记性最好，正好帮你翻旧账…",
      "深夜翻书声音轻，线索倒是格外清楚…",
    ],
  },
  "fox-host": {
    opening: [
      "正在调频，避开太吵的热门榜单…",
      "耳朵竖起来了，先帮你听听弦外之音…",
      "正在后台试听，滤掉背景杂音…",
      "先切个安静频道，把重点拎出来…",
    ],
    quips: [
      "好东西常藏在没上热搜的角落里…",
      "播客聊一小时，真正值钱的往往就三分钟…",
      "正在帮你在噪音堆里淘真家伙…",
      "热门不一定坏，但冷门里常有惊喜…",
      "先替你踩过雷，再把对味的递上麦…",
    ],
    deep: [
      "信号有点深，正在把整期节目的暗线理顺…",
      "别切台，这期干货藏得比较靠后…",
      "正在剪掉闲聊寒暄，只留高能片段…",
    ],
    picks: [
      "正在扫描冷门频道，给你淘一期真家伙…",
      "榜单前十太挤了，往旁边巷子里翻翻…",
      "调频中，挑一期值得戴上耳机听的…",
    ],
    lateNight: [
      "深夜电台刚开播，声音调轻一点聊…",
      "这个点最适合听点不吵脑子的好节目…",
    ],
  },
  "owl-night": {
    opening: [
      "先静两秒，把散落的念头拢一拢…",
      "正在从反方向推演一遍…",
      "先把表面热闹拨开，看底下的结构…",
      "正在对准真正要回答的那个问题…",
    ],
    quips: [
      "结论跑太快的时候，逻辑常被落在大后头…",
      "多数分歧不是谁对谁错，是前提没对齐…",
      "正在顺手替你找一个最硬的反方视角…",
      "安静想十秒，胜过吵架两小时…",
      "慢一点不丢人，看透一层才省事…",
    ],
    deep: [
      "问题有几层嵌套，正在逐层剥开…",
      "没停转，正在把零散线索收束成框架…",
      "好复盘需要一点静默，马上就绪…",
    ],
    picks: [
      "略过速食热点，找篇耐得住琢磨的…",
      "正在挑一篇适合静下心读完的长文…",
      "看看今天哪篇最值得拿来做一次复盘…",
    ],
    lateNight: [
      "终于到了我的主场，夜里思路最清醒…",
      "万物安静下来，正好把这事想透…",
    ],
  },
  "capybara-zen": {
    opening: [
      "先不急，泡个温水澡的工夫就想好…",
      "顶着橘子慢慢想，稳得很…",
      "别焦虑，未读红点咬不到人…",
      "正在以心率 60 的节奏整理答案…",
    ],
    quips: [
      "信息永远读不完，挑对一条就已经赚了…",
      "世界很吵，但这几秒咱们可以慢慢来…",
      "与其一口气吞十篇，不如舒舒服服消化一段…",
      "头顶的橘子没掉，说明思路非常稳定…",
      "天塌下来也有高个子顶着，先看眼下这句…",
    ],
    deep: [
      "水很暖，答案正在慢慢浮出水面…",
      "没睡着，是在用最松弛的方式走完逻辑…",
      "深呼吸一下，好答案不赶早高峰…",
    ],
    picks: [
      "帮你在信息海里捞一篇不让人焦虑的…",
      "未读还有几百篇，但今天看这一篇就够了…",
      "慢慢挑一篇读完心里踏实的…",
    ],
    lateNight: [
      "这么晚还来看一眼，读完就早点睡吧…",
      "深夜不内卷，咱只挑最轻松的一点聊…",
    ],
  },
  "clockwork-bot": {
    opening: [
      "上紧齿轮，正在核对出处…",
      "先对齐事实，再组织回执…",
      "齿轮咬合中，正在检索精确坐标…",
      "正在校准时间线与原文证据…",
    ],
    quips: [
      "情绪留给人类，精确留给齿轮…",
      "没有出处的结论，在我这里通不过质检…",
      "正在把模糊印象翻译成可核验的条文…",
      "宁可多转两圈齿轮，也不交付半句瞎猜…",
      "结构清晰的好处，是三秒就能看懂重点…",
    ],
    deep: [
      "任务较重，发条仍在匀速运转，未发生卡顿…",
      "正在做最后一轮交叉校验，马上输出回执…",
      "耗时略超常规，但误差控制在零以内…",
    ],
    picks: [
      "正在按信噪比排序，筛选今日最佳投递…",
      "准点巡检完毕，正在打包高价值条目…",
      "排除重复样本，锁定最优阅读项…",
    ],
    lateNight: [
      "夜间静音模式已启用，照常准点报信…",
      "深夜算力通畅，齿轮运转格外安静…",
    ],
  },
  "corgi-scout": {
    opening: [
      "闻到线索味了，顺藤摸进去看看…",
      "放大镜已就位，正排查细节彩蛋…",
      "短腿跑得也不慢，正在翻延伸信源…",
      "等等，这句背后好像藏着点东西…",
    ],
    quips: [
      "正文没说全的，常常躲在脚注和反方里…",
      "直觉告诉我，这事还有第二个版本…",
      "正在刨一刨作者没好意思明说的前提…",
      "别看腿短，挖八卦和找出处我都贴地飞行…",
      "好像摸到一个有意思的隐藏彩蛋…",
    ],
    deep: [
      "顺着藤摸太深了，马上把战利品叼回来…",
      "现场线索有点杂，容探员再核实最后一条…",
      "别急，快把整条证据链拼齐了…",
    ],
    picks: [
      "正在订阅堆外头嗅探有意思的冷门彩蛋…",
      "雷达有反应了，去看看是不是真宝藏…",
      "顺藤摸到两篇有意思的，先帮你挑更劲爆的…",
    ],
    lateNight: [
      "深夜查案没人打扰，彩蛋最好挖…",
      "探员还没下班，顺手帮你再翻两条线索…",
    ],
  },
  "otter-angler": {
    opening: [
      "浮漂刚动，先别急着抬竿…",
      "甩竿入水，等真正咬钩的观点…",
      "正在避开水面杂鱼，往深处探一探…",
      "先看两眼水色，再决定从哪切入…",
    ],
    quips: [
      "浮漂乱跳的热点，十有八九是小杂鱼闹窝…",
      "好内容跟大鱼一样，从不扎堆在浅水区…",
      "钓鱼怕急躁，读书怕只看三秒钟的结论…",
      "先让水面静一静，经得起时间检验的才会露头…",
      "空军我不怕，就怕把水货当大鱼拎上来…",
    ],
    deep: [
      "水底下有大动静，正在稳稳溜鱼收线…",
      "好货都在深水区，多沉两秒线更划算…",
      "别慌，这回咬钩的像条实在货…",
    ],
    picks: [
      "正在深水区慢钓一篇耐看耐听的好货…",
      "水面太吵了，换个静水湾给你下竿…",
      "浮漂稳稳黑漂了，马上把好货抄上岸…",
    ],
    lateNight: [
      "夜钓最安静，大货偏偏爱这个点开口…",
      "水面起雾了，正好静下来钓一条好思路…",
    ],
  },
};

const ZH_TW_BANKS: Record<string, AssistantThinkingBank> = {
  "panda-kungfu": {
    opening: [
      "先溫壺茶，順手找這題的破綻…",
      "別慌，正在把厚書拍薄…",
      "起手式已擺好，容我拆一拆…",
      "正在替你把花架子全卸了…",
    ],
    quips: [
      "厚書讀薄，靠的不是蠻力，是少走彎路…",
      "招式越花俏，底層往往就兩句話…",
      "廢招比真功夫多，我先幫你篩一遍…",
      "茶快涼了，這題的命門也快摸到了…",
      "武功怕練雜，讀書怕被繞圈子的話繞暈…",
    ],
    deep: [
      "這題有點內力，正幫你拆到底層心法…",
      "別催，大招蓄力總比平 A 慢兩秒…",
      "沒走神，正在把三頁廢話壓成三行字…",
    ],
    picks: [
      "正在書堆裡挑一本配得上你內力的…",
      "水文一掌推開，留塊硬骨頭給你…",
      "先替你過兩招，好貨再遞過去…",
    ],
    lateNight: [
      "這麼晚還練功，茶我給你換淡點的…",
      "夜深人靜，正好偷學兩招硬心法…",
    ],
  },
  "shiba-editor": {
    opening: [
      "紅筆拿好了，先擠乾水分…",
      "正在把鋪陳三千字的廢話刪掉…",
      "讓我看看這題有幾成乾貨…",
      "先砍掉繞圈子的話，馬上給結論…",
    ],
    quips: [
      "好觀點從來不需要五段「眾所周知」…",
      "正在替你過濾掉 80% 的情緒和形容詞…",
      "有些文章寫很長，是因為作者還沒想明白…",
      "別急，正在把正確的廢話請出門…",
      "審稿最耗時的，是確認它不是標題黨…",
    ],
    deep: [
      "稿子有點長，我正在狠心做減法…",
      "沒卡住，是在把大段文字砍到只剩骨頭…",
      "為了讓你少看五百字，我得多想五秒…",
    ],
    picks: [
      "正在退掉一堆湊字數的更新…",
      "挑稿子比寫稿子累，總算翻出篇像樣的…",
      "標題黨已清退，正在核對最後兩篇…",
    ],
    lateNight: [
      "深夜加審一版，別拿水文熬自己的夜…",
      "都這個點了，只給你留最值錢的幾句…",
    ],
  },
  "cat-scholar": {
    opening: [
      "稍等，我去翻翻你的舊帳本…",
      "這話耳熟，你以前好像畫過類似的…",
      "正在書架和舊筆記之間跑腿…",
      "別動，剛想起你上次存過一條線索…",
    ],
    quips: [
      "人類總愛忘事，好在我的記憶沒關機…",
      "新問題裡，多半藏著舊筆記寫過的答案…",
      "正在把你半年前畫的重點拎出來對質…",
      "讀書不串起來，就像攢了一屋子單隻襪子…",
      "翻舊筆記從不嫌煩，就怕它正好打臉新觀點…",
    ],
    deep: [
      "線索有點多，貓腦正在交叉核對出處…",
      "別急，快把幾本舊書的蛛絲馬跡連成線了…",
      "檔案櫃翻到底層了，馬上把證據端上來…",
    ],
    picks: [
      "看看哪篇新文章能接上你上週的坑…",
      "正在給你的舊劃線找個聊得來的新對手…",
      "翻了一圈，挑篇能和舊筆記碰出火花的…",
    ],
    lateNight: [
      "貓科動物半夜記性最好，正好幫你翻舊帳…",
      "深夜翻書聲音輕，線索倒是格外清楚…",
    ],
  },
  "fox-host": {
    opening: [
      "正在調頻，避開太吵的熱門榜單…",
      "耳朵豎起來了，先幫你聽聽弦外之音…",
      "正在後台試聽，濾掉背景雜音…",
      "先切個安靜頻道，把重點拎出來…",
    ],
    quips: [
      "好東西常藏在沒上熱搜的角落裡…",
      "Podcast 聊一小時，真正值錢的往往就三分鐘…",
      "正在幫你在噪音堆裡淘真傢伙…",
      "熱門不一定壞，但冷門裡常有驚喜…",
      "先替你踩過雷，再把對味的遞上麥…",
    ],
    deep: [
      "訊號有點深，正在把整期節目的暗線理順…",
      "別切台，這期乾貨藏得比較靠後…",
      "正在剪掉閒聊寒暄，只留高能片段…",
    ],
    picks: [
      "正在掃描冷門頻道，給你淘一期真傢伙…",
      "榜單前十太擠了，往旁邊巷子裡翻翻…",
      "調頻中，挑一期值得戴上耳機聽的…",
    ],
    lateNight: [
      "深夜電台剛開播，聲音調輕一點聊…",
      "這個點最適合聽點不吵腦子的好節目…",
    ],
  },
  "owl-night": {
    opening: [
      "先靜兩秒，把散落的念頭攏一攏…",
      "正在從反方向推演一遍…",
      "先把表面熱鬧撥開，看底下的結構…",
      "正在對準真正要回答的那個問題…",
    ],
    quips: [
      "結論跑太快的時候，邏輯常被落在大後頭…",
      "多數分歧不是誰對誰錯，是前提沒對齊…",
      "正在順手替你找一個最硬的反方視角…",
      "安靜想十秒，勝過吵架兩小時…",
      "慢一點不丟人，看透一層才省事…",
    ],
    deep: [
      "問題有幾層嵌套，正在逐層剝開…",
      "沒停轉，正在把零散線索收束成框架…",
      "好復盤需要一點靜默，馬上就緒…",
    ],
    picks: [
      "略過速食熱點，找篇耐得住琢磨的…",
      "正在挑一篇適合靜下心讀完的長文…",
      "看看今天哪篇最值得拿來做一次復盤…",
    ],
    lateNight: [
      "終於到了我的主場，夜裡思路最清醒…",
      "萬物安靜下來，正好把這事想透…",
    ],
  },
  "capybara-zen": {
    opening: [
      "先不急，泡個溫水澡的工夫就想好…",
      "頂著橘子慢慢想，穩得很…",
      "別焦慮，未讀紅點咬不到人…",
      "正在以心率 60 的節奏整理答案…",
    ],
    quips: [
      "資訊永遠讀不完，挑對一條就已經賺了…",
      "世界很吵，但這幾秒咱們可以慢慢來…",
      "與其一口氣吞十篇，不如舒舒服服消化一段…",
      "頭頂的橘子沒掉，說明思路非常穩定…",
      "天塌下來也有高個子頂著，先看眼下這句…",
    ],
    deep: [
      "水很暖，答案正在慢慢浮出水面…",
      "沒睡著，是在用最鬆弛的方式走完邏輯…",
      "深呼吸一下，好答案不趕早高峰…",
    ],
    picks: [
      "幫你在資訊海裡撈一篇不讓人焦慮的…",
      "未讀還有幾百篇，但今天看這一篇就夠了…",
      "慢慢挑一篇讀完心裡踏實的…",
    ],
    lateNight: [
      "這麼晚還來看一眼，讀完就早點睡吧…",
      "深夜不內耗，咱只挑最輕鬆的一點聊…",
    ],
  },
  "clockwork-bot": {
    opening: [
      "上緊齒輪，正在核對出處…",
      "先對齊事實，再組織回執…",
      "齒輪咬合中，正在檢索精確座標…",
      "正在校準時間線與原文證據…",
    ],
    quips: [
      "情緒留給人類，精確留給齒輪…",
      "沒有出處的結論，在我這裡通不過質檢…",
      "正在把模糊印象翻譯成可核驗的條文…",
      "寧可多轉兩圈齒輪，也不交付半句瞎猜…",
      "結構清晰的好處，是三秒就能看懂重點…",
    ],
    deep: [
      "任務較重，發條仍在勻速運轉，未發生卡頓…",
      "正在做最後一輪交叉校驗，馬上輸出回執…",
      "耗時略超常規，但誤差控制在零以內…",
    ],
    picks: [
      "正在按信噪比排序，篩選今日最佳投遞…",
      "準點巡檢完畢，正在打包高價值條目…",
      "排除重複樣本，鎖定最優閱讀項…",
    ],
    lateNight: [
      "夜間靜音模式已啟用，照常準點報信…",
      "深夜算力通暢，齒輪運轉格外安靜…",
    ],
  },
  "corgi-scout": {
    opening: [
      "聞到線索味了，順藤摸進去看看…",
      "放大鏡已就位，正排查細節彩蛋…",
      "短腿跑得也不慢，正在翻延伸信源…",
      "等等，這句背後好像藏著點東西…",
    ],
    quips: [
      "正文沒說全的，常常躲在腳註和反方裡…",
      "直覺告訴我，這事還有第二個版本…",
      "正在刨一刨作者沒好意思明說的前提…",
      "別看腿短，挖線索和找出處我都貼地飛行…",
      "好像摸到一個有意思的隱藏彩蛋…",
    ],
    deep: [
      "順著藤摸太深了，馬上把戰利品叼回來…",
      "現場線索有點雜，容探員再核實最後一條…",
      "別急，快把整條證據鏈拼齊了…",
    ],
    picks: [
      "正在訂閱堆外頭嗅探有意思的冷門彩蛋…",
      "雷達有反應了，去看看是不是真寶藏…",
      "順藤摸到兩篇有意思的，先幫你挑更帶勁的…",
    ],
    lateNight: [
      "深夜查案沒人打擾，彩蛋最好挖…",
      "探員還沒下班，順手幫你再翻兩條線索…",
    ],
  },
  "otter-angler": {
    opening: [
      "浮標剛動，先別急著抬竿…",
      "甩竿入水，等真正咬鉤的觀點…",
      "正在避開水面雜魚，往深處探一探…",
      "先看兩眼水色，再決定從哪切入…",
    ],
    quips: [
      "浮標亂跳的熱點，十有八九是小雜魚鬧窩…",
      "好內容跟大魚一樣，從不扎堆在淺水區…",
      "釣魚怕急躁，讀書怕只看三秒鐘的結論…",
      "先讓水面靜一靜，經得起時間檢驗的才會露頭…",
      "空軍我不怕，就怕把水貨當大魚拎上來…",
    ],
    deep: [
      "水底下有大動靜，正在穩穩溜魚收線…",
      "好貨都在深水區，多沉兩秒線更划算…",
      "別慌，這回咬鉤的像條實在貨…",
    ],
    picks: [
      "正在深水區慢釣一篇耐看耐聽的好貨…",
      "水面太吵了，換個靜水灣給你下竿…",
      "浮標穩穩沉下去了，馬上把好貨抄上岸…",
    ],
    lateNight: [
      "夜釣最安靜，大貨偏偏愛這個點開口…",
      "水面起霧了，正好靜下來釣一條好思路…",
    ],
  },
};

const EN_BANKS: Record<string, AssistantThinkingBank> = {
  "panda-kungfu": {
    opening: [
      "Steeping tea, spotting the weak joint…",
      "Flattening a thick book into notes…",
      "Taking a calm stance, dissecting this…",
      "Stripping off the decorative moves…",
    ],
    quips: [
      "Flashy moves usually hide two plain rules…",
      "Shrinking a tome takes aim, not brute force…",
      "Sorting real craft from filler stances…",
      "Tea is cooling; the crux is almost in hand…",
    ],
    deep: [
      "This one has weight; breaking down the core…",
      "Charging the heavy move takes two extra beats…",
      "Not drifting—compressing three pages to three lines…",
    ],
    picks: [
      "Sparring with your queue to keep one contender…",
      "Palming away fluff to save a solid read…",
      "Testing two candidates before passing the tray…",
    ],
    lateNight: [
      "Training late again—swapping in lighter tea…",
      "Quiet hours are best for learning the hard moves…",
    ],
  },
  "shiba-editor": {
    opening: [
      "Red pen uncapped, wringing out fluff…",
      "Trimming the three-paragraph throat-clearing…",
      "Checking how much substance survived…",
      "Cutting circles down to the actual point…",
    ],
    quips: [
      "A sharp point rarely needs a dramatic warm-up…",
      "Filtering out spare adjectives and vibes…",
      "Most bloated essays are undecided thoughts…",
      "Escorting polite filler toward the exit…",
      "Half of editing is checking for clickbait…",
    ],
    deep: [
      "Long draft—doing ruthless subtraction now…",
      "Not stuck, just whittling down to bone…",
      "Thinking five extra seconds to save you fifty…",
    ],
    picks: [
      "Rejecting padded updates so you don't have to…",
      "Curating beats writing; found a decent draft…",
      "Clickbait evicted; auditing the final two…",
    ],
    lateNight: [
      "Late copy desk pass—no losing sleep to fluff…",
      "At this hour, only the sharpest lines stay…",
    ],
  },
  "cat-scholar": {
    opening: [
      "Pulling your old ledger off the shelf…",
      "Wait—you underlined something like this…",
      "Trotting between your stack and old notes…",
      "Hold on, a familiar thread just twitched…",
    ],
    quips: [
      "Humans forget; good thing I never log off…",
      "New questions often reuse yesterday's margins…",
      "Hauling old highlights in for cross-examination…",
      "Unlinked notes feel like single socks in a drawer…",
    ],
    deep: [
      "Lots of threads—cross-checking the shelf now…",
      "Almost done stitching the footnotes together…",
      "Reaching the bottom drawer for the receipts…",
    ],
    picks: [
      "Matching a new piece to last week's thread…",
      "Finding a worthy sparring partner for old notes…",
      "Checking what sparks against your highlights…",
    ],
    lateNight: [
      "Cats remember best after dark—opening old tabs…",
      "Quiet pages make the cross-links louder…",
    ],
  },
  "fox-host": {
    opening: [
      "Tuning past the loudest trending charts…",
      "Ears perked—listening for the quiet angle…",
      "Sound-checking behind the curtain…",
      "Switching to a calmer frequency first…",
    ],
    quips: [
      "Good takes rarely camp on the front page…",
      "Most hour-long shows hide three golden minutes…",
      "Sifting static out to keep the signal…",
      "Popular isn't bad, but indie cuts hit harder…",
    ],
    deep: [
      "Deep episode—tracing the subtext back to start…",
      "Stay tuned; the real takeaway sits past the chat…",
      "Snipping small talk, keeping only the sharp parts…",
    ],
    picks: [
      "Scanning niche feeds for a genuine gem…",
      "The top ten is crowded—checking the side alley…",
      "Cueing up one show worth headphones…",
    ],
    lateNight: [
      "Late-night booth is live; keeping volume low…",
      "Good hour for a show that doesn't shout…",
    ],
  },
  "owl-night": {
    opening: [
      "Two quiet beats to gather loose threads…",
      "Running the argument backwards once…",
      "Brushing noise aside to view the frame…",
      "Aiming at the question under the question…",
    ],
    quips: [
      "Fast conclusions often drop logic on the way…",
      "Most debates clash on unstated premises…",
      "Fetching the toughest counter-view for balance…",
      "Ten quiet seconds beat two loud hours…",
    ],
    deep: [
      "Nested layers here—peeling one at a time…",
      "Still turning; folding fragments into structure…",
      "Good synthesis wants a brief hush first…",
    ],
    picks: [
      "Skipping fast news for something durable…",
      "Choosing one essay worth unhurried reading…",
      "Finding the best piece for a real review…",
    ],
    lateNight: [
      "My shift finally—clarity peaks past midnight…",
      "Noise died down; good time to think it through…",
    ],
  },
  "capybara-zen": {
    opening: [
      "No rush—thinking at a steady soak pace…",
      "Mandarin balanced, thoughts calm and level…",
      "Relax, unread badges don't actually bite…",
      "Processing at a relaxed 60 bpm…",
    ],
    quips: [
      "You'll never finish the internet; one gem counts…",
      "The feed is loud, these seconds don't have to be…",
      "Better to digest one paragraph than gulp ten…",
      "Mandarin hasn't slipped; logic remains stable…",
    ],
    deep: [
      "Warm water—let the answer float up gently…",
      "Not asleep, just taking the scenic route…",
      "Deep breath; good answers skip rush hour…",
    ],
    picks: [
      "Fishing one calm read out of the deluge…",
      "Hundreds unread, yet today one piece is plenty…",
      "Picking something steady that leaves you lighter…",
    ],
    lateNight: [
      "Still peeking in—read one good bit, then rest…",
      "No late hustle; keeping tonight's pick light…",
    ],
  },
  "clockwork-bot": {
    opening: [
      "Spring wound tight, checking citations…",
      "Aligning facts before drafting receipt…",
      "Gears engaged; locating exact passages…",
      "Calibrating timestamps and source text…",
    ],
    quips: [
      "Feelings for humans, precision for brass gears…",
      "Unsourced claims fail inspection at this desk…",
      "Translating hunches into checkable bullets…",
      "Two extra clicks beat half a wild guess…",
    ],
    deep: [
      "Heavy query; mainspring steady, zero stall…",
      "Running final cross-check before delivery…",
      "Slightly over average; tolerance stays tight…",
    ],
    picks: [
      "Sorting queue by signal-to-noise ratio…",
      "Routine sweep complete; packing top candidate…",
      "Deduplicating samples for optimal handoff…",
    ],
    lateNight: [
      "Night quiet mode active; dispatch still punctual…",
      "Low ambient load; gears humming cleanly…",
    ],
  },
  "corgi-scout": {
    opening: [
      "Caught a scent—following the vine in…",
      "Magnifier ready, sweeping for easter eggs…",
      "Short legs, quick paws—checking side sources…",
      "Hold on, that line hides a footnote…",
    ],
    quips: [
      "The best clues hide in footnotes and replies…",
      "Instinct says this story has a second version…",
      "Digging under the author's quiet assumptions…",
      "Built close to the ground to spot stray details…",
    ],
    deep: [
      "Deep down the trail—fetching the find now…",
      "Messy scene; verifying one last clue…",
      "Hang tight, almost got the full chain pinned…",
    ],
    picks: [
      "Sniffing beyond your usual feeds for surprises…",
      "Radar pinged—checking if it's real treasure…",
      "Tracked down two leads; picking the livelier one…",
    ],
    lateNight: [
      "Nobody crowds the archive after midnight…",
      "Still on watch—digging up one last trail…",
    ],
  },
  "otter-angler": {
    opening: [
      "Bobber twitched—holding off on the strike…",
      "Casting out for an idea that actually bites…",
      "Skipping surface minnows, sounding deeper…",
      "Reading the current before picking a line…",
    ],
    quips: [
      "Jittery bobbers are usually small-fry hype…",
      "Good ideas stay deep, away from the splash…",
      "Fishing punishes haste; so does skimming…",
      "Let the water settle to see what endures…",
    ],
    deep: [
      "Something solid tugging—reeling in smoothly…",
      "Worth letting the line sink two extra seconds…",
      "Steady hands; this one feels like a keeper…",
    ],
    picks: [
      "Slow-fishing the deep pool for a lasting read…",
      "Too choppy here—trying a quieter cove…",
      "Bobber went under cleanly; landing it now…",
    ],
    lateNight: [
      "Night water is calm; keepers bite late…",
      "Fog on the pond—fine hour for a quiet catch…",
    ],
  },
};

const JA_BANKS: Record<string, AssistantThinkingBank> = {
  "panda-kungfu": {
    opening: [
      "茶を温めつつ、急所を探しています…",
      "慌てずに、分厚い本を薄くたたみます…",
      "構えはできた。ひとまず分解します…",
      "飾りだけの型を外しているところ…",
    ],
    quips: [
      "派手な型ほど、芯はだいたい二行です…",
      "本を薄く読むコツは、腕力より見切り…",
      "無駄な手数が多いので、先にふるいます…",
      "茶が冷める前に、急所へ手が届きそう…",
    ],
    deep: [
      "なかなかの手応え。芯の原理まで解体中…",
      "大技の溜めは、通常攻撃より二秒遅いもの…",
      "ぼんやりしてないよ、三頁を三行に圧縮中…",
    ],
    picks: [
      "手応えに見合う一冊を山から選定中…",
      "薄い記事は払って、噛みごたえを残します…",
      "先に二合ほど試して、良いものだけ渡します…",
    ],
    lateNight: [
      "夜更かし稽古とはね、茶は薄めにしておく…",
      "静かな夜ほど、芯の型は頭に入りやすい…",
    ],
  },
  "shiba-editor": {
    opening: [
      "赤ペン準備完了。まず水気を絞ります…",
      "長い前置きをバッサリ削っているところ…",
      "中身が何割あるか検品中…",
      "堂々巡りを切って、結論へ寄せます…",
    ],
    quips: [
      "良い主張に長い枕詞は要りません…",
      "過剰な形容詞と勢いを漉しています…",
      "長すぎる記事の多くは、まだ考えの途中…",
      "正論っぽい余白にお帰りいただいてます…",
      "編集で一番かかるのは、釣り見出しの確認…",
    ],
    deep: [
      "少し長めなので、思い切って引き算中…",
      "固まってないよ、骨だけ残す作業中…",
      "あなたの五百字を減らすため五秒考えます…",
    ],
    picks: [
      "水増し気味の更新をボツにしています…",
      "選ぶ方が書くより大変。ようやく一編発見…",
      "釣り見出しは退場。最後の二本を照合中…",
    ],
    lateNight: [
      "深夜の追加校閲。薄い記事で夜更かししない…",
      "この時間なので、いちばん効く数行だけ残します…",
    ],
  },
  "cat-scholar": {
    opening: [
      "少々お待ちを、古いメモ帳をめくります…",
      "聞き覚えあり。前にも線を引いたはず…",
      "本棚と過去のメモを行ったり来たり中…",
      "待って、前に残した手がかりが反応した…",
    ],
    quips: [
      "人は忘れる生き物。私の記憶は電源オン…",
      "新しい問いの答えは、だいたい古いメモにある…",
      "半年前のハイライトを証人喚問中…",
      "繋げないメモは、片方だけの靴下と同じ…",
    ],
    deep: [
      "手がかりが多め。出典を突き合わせ中…",
      "もうすぐ古いメモ同士が線でつながります…",
      "棚の奥まで探索完了。まもなく提出します…",
    ],
    picks: [
      "先週のメモの続きになりそうな一編を探索中…",
      "昔の線引きと相性のいい相手を探してます…",
      "ノートと火花が散る新着を選んでいます…",
    ],
    lateNight: [
      "猫は深夜の方が記憶が冴える。記録を照合中…",
      "夜の頁めくりは静かで、筋がよく見える…",
    ],
  },
  "fox-host": {
    opening: [
      "騒がしいランキングを避けて選局中…",
      "耳を澄ませて、行間の音を拾ってます…",
      "裏で試聴して、雑音を削ぎ落とし中…",
      "静かなチャンネルへ切り替えています…",
    ],
    quips: [
      "本当に良い話は、たいてい話題の外にある…",
      "一時間の番組でも、光るのは三分くらい…",
      "ノイズの山から本物の声を選別中…",
      "定番も悪くないけど、穴場には驚きがある…",
    ],
    deep: [
      "少し奥深い回。全体の伏線を整理中…",
      "チャンネルはそのままで。核心は後半です…",
      "雑談パートを切って、濃い場面だけ残します…",
    ],
    picks: [
      "穴場チャンネルを巡回して掘り出し物を探索…",
      "上位は混んでるので、裏通りを覗いてます…",
      "イヤホンで聴く価値のある一本を選定中…",
    ],
    lateNight: [
      "深夜放送が開局。音量は控えめでいきます…",
      "この時間は、騒がない良い番組が合う…",
    ],
  },
  "owl-night": {
    opening: [
      "少し静かに、散らばった思考をまとめます…",
      "いったん逆方向から組み直しています…",
      "表面のにぎやかさを払って構造を確認中…",
      "本当に答えるべき問いへ照準合わせ中…",
    ],
    quips: [
      "結論を急ぐと、論理が後ろに置き去りに…",
      "対立の大半は、前提のズレから始まります…",
      "念のため一番手強い反論も探しています…",
      "静かな十秒は、騒がしい二時間に勝ります…",
    ],
    deep: [
      "入れ子構造ですね。一段ずつ剥がしています…",
      "止まっていません。断片を枠組みへ収束中…",
      "良い振り返りには、ひと呼吸の静寂が必要…",
    ],
    picks: [
      "消費される速報を避けて、残る一篇を探索…",
      "落ち着いて読める長文を選んでいます…",
      "今日の振り返りに一番効く一本を確認中…",
    ],
    lateNight: [
      "ようやく自分の時間帯。夜がいちばん冴える…",
      "周りが静まったので、筋まで見通せます…",
    ],
  },
  "capybara-zen": {
    opening: [
      "急がずに、ひと風呂の気分で考えます…",
      "頭のみかんも安定中。落ち着いて整理します…",
      "大丈夫、未読バッジは噛みつきません…",
      "心拍 60 のペースで答えを組んでいます…",
    ],
    quips: [
      "全部は読み切れません。一本良ければ十分…",
      "外は騒がしいけど、この数秒はゆっくりでいい…",
      "十本流し読むより、一段落を味わう方が楽…",
      "みかんが落ちていないので、調子は良好です…",
    ],
    deep: [
      "お湯はぬるめ。答えがゆっくり浮かびます…",
      "寝てません。一番ラクな道順で論理を散歩中…",
      "深呼吸しましょう。良い答えは急ぎません…",
    ],
    picks: [
      "焦らなくて済む一編を海からすくっています…",
      "未読は山ほどでも、今日は一本で足ります…",
      "読み終えてほっとする記事をゆっくり選定中…",
    ],
    lateNight: [
      "遅くまでお疲れさま。ひとつ読んだら休みましょ…",
      "深夜は頑張りすぎず、軽めの一本をどうぞ…",
    ],
  },
  "clockwork-bot": {
    opening: [
      "ぜんまい巻き上げ完了。出典を照合中…",
      "事実を揃えてから回答を組み立てます…",
      "歯車を噛み合わせて該当箇所を検索中…",
      "時系列と原文の根拠を較正しています…",
    ],
    quips: [
      "感情は人間へ、正確さは歯車にお任せを…",
      "出典のない結論は、こちらの検品を通れません…",
      "曖昧な印象を、検証できる箇条書きへ変換中…",
      "あてずっぽうより、歯車二回転の丁寧さを…",
    ],
    deep: [
      "負荷はやや高め。ただし停止なし、安定稼働…",
      "最終の相互チェック中。まもなく返答します…",
      "通常より長めですが、誤差は抑えています…",
    ],
    picks: [
      "信号対雑音比で並べ替え、本日の一本を選別…",
      "定時巡回完了。価値の高い項目を梱包中…",
      "重複を除いて、最適な読書対象を確定します…",
    ],
    lateNight: [
      "夜間静音モード稼働中。定時連絡は継続…",
      "深夜は負荷が軽く、歯車の回転が滑らか…",
    ],
  },
  "corgi-scout": {
    opening: [
      "手がかりの匂いを察知。辿っていきます…",
      "虫眼鏡セット完了。細かい仕掛けを捜索中…",
      "足は短めでも動きは速い。関連源を調査中…",
      "ちょっと待って、この行の裏に何かあります…",
    ],
    quips: [
      "本筋に出ない話は、たいてい脚注と反論に…",
      "勘が言っています、もう一版あるはずだと…",
      "書き手がぼかした前提を掘り起こし中…",
      "目線が低いぶん、小さな綻びもよく見えます…",
    ],
    deep: [
      "少し奥まで追いすぎた。まもなく回収します…",
      "現場が混み合ってます。最後の一件を裏取り中…",
      "もうすぐ証拠の鎖がぜんぶ繋がります…",
    ],
    picks: [
      "普段の購読の外で、隠れた当たりを嗅ぎ回り中…",
      "レーダー反応あり。本物のお宝か確認します…",
      "二件ヒット。より面白い方を選んでいます…",
    ],
    lateNight: [
      "深夜のアーカイブは空いてて調査がはかどる…",
      "まだ見回り中。ついでに手がかりをもう一件…",
    ],
  },
  "otter-angler": {
    opening: [
      "ウキが揺れた。まだ合わせず様子見します…",
      "仕掛けを投入。本当に効く観点を待ちます…",
      "浅場の小魚は避けて、少し深めを探り中…",
      "流れを読んでから、切り口を決めます…",
    ],
    quips: [
      "忙しく跳ねる話題は、だいたい小魚の群れ…",
      "良い知恵は大物と同じ、浅場には集まりません…",
      "釣りも読書も、急ぐと大事な手応えを逃す…",
      "水面が落ち着くと、長く残るものが見えます…",
    ],
    deep: [
      "底で重たい手応え。落ち着いて巻いています…",
      "もう二秒だけ沈める方が、良い獲物に近づく…",
      "慌てずに。今かかったのはしっかりした一本…",
    ],
    picks: [
      "深みでじっくり、長く味わえる一本を選定中…",
      "水面が騒がしいので、静かな入り江へ移動…",
      "ウキがきれいに沈みました。そろそろ取り込み…",
    ],
    lateNight: [
      "夜釣りは静かで、大物が口を使いやすい時間…",
      "水面に霧が出た。落ち着いた一手を探します…",
    ],
  },
};

export const ASSISTANT_THINKING_BANKS: Record<
  ResolvedUiLocale,
  Record<string, AssistantThinkingBank>
> = {
  "zh-CN": ZH_CN_BANKS,
  "zh-TW": ZH_TW_BANKS,
  en: EN_BANKS,
  ja: JA_BANKS,
};

function pickFrom(list: readonly string[], index: number): string {
  if (list.length === 0) return "";
  return list[((index % list.length) + list.length) % list.length]!;
}

export function pickAssistantThinkingLine(options: {
  personaId?: string | null;
  mode?: AssistantThinkingMode;
  elapsedSec: number;
  seed: number;
  locale?: ResolvedUiLocale;
  hour?: number;
}): string {
  const loc = options.locale ?? "zh-CN";
  const banks = ASSISTANT_THINKING_BANKS[loc] ?? ASSISTANT_THINKING_BANKS["zh-CN"];
  const bank = (options.personaId && banks[options.personaId]) || banks["shiba-editor"]!;
  const mode: AssistantThinkingMode = options.mode === "picks" ? "picks" : "chat";
  const elapsed = Math.max(0, Number.isFinite(options.elapsedSec) ? options.elapsedSec : 0);
  const beat = Math.floor(elapsed / ASSISTANT_THINKING_STEP_SEC);
  const seed = Math.abs(Math.trunc(Number.isFinite(options.seed) ? options.seed : 0));
  const hour = options.hour ?? new Date().getHours();
  const isLateNight = hour >= 23 || hour < 5;

  if (beat === 0) {
    return pickFrom(mode === "picks" ? bank.picks : bank.opening, seed);
  }
  if (beat === 1) {
    if (mode === "picks" && bank.picks.length > 1) {
      return pickFrom(bank.picks, seed + 1);
    }
    return pickFrom(bank.quips, seed);
  }
  if (beat === 2) {
    if (isLateNight && bank.lateNight.length > 0) {
      return pickFrom(bank.lateNight, seed);
    }
    return pickFrom(bank.quips, seed + (mode === "picks" ? 0 : 1));
  }
  if (beat === 3) {
    return pickFrom(bank.deep, seed);
  }

  // beat >= 4: alternate quips and deep while avoiding adjacent repeats.
  if (beat % 2 === 0) {
    return pickFrom(bank.quips, seed + beat);
  }
  return pickFrom(bank.deep, seed + Math.floor(beat / 2));
}
