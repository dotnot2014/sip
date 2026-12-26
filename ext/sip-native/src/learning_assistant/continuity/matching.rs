//! [INPUT]: 带日期和归属的记录、当前问题。recommend_terms 提供基础词表。
//! [OUTPUT]: 向跨会话检索提供去噪主题词。返回一个主题的前后依据。主动场景需要新动作、相隔一周和明确共词。
//! [POS]: 同一作品的两条笔记只比正文。撤回的话题先排除。模型判断两件事是否真有关联。相似度不写成成长结论。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Kind, SipState, Trace, passages};
use crate::recommend_terms::tokenize;
use chrono::NaiveDate;
use regex::Regex;
use std::{
    collections::{HashMap, HashSet},
    sync::LazyLock,
};
use unicode_normalization::UnicodeNormalization;

pub(super) type Terms = HashSet<String>;

// 问句、动作、相对日期和泛称不能独自支撑跨日联想。
pub(in super::super) fn terms(text: &str) -> Terms {
    static STOP: LazyLock<HashSet<&str>> = LazyLock::new(|| {
        concat!(
        "我想 我在 我是 我要 我去 我会 我會 我有 我把 我的 你的 有什 最近 近的 这个 這個 想要 跟我 给我 給我 请你 請你 ",
        "想知 昨天 明天 今晚 后天 明日 今日 一些 推荐 推薦 学习 學習 笔记 筆記 播客 书籍 書籍 读书 讀書 划线 劃線 ",
        "分享 节选 一下 时候 時候 这里 這裡 这样 這樣 一个 一個 每个 每個 很多 可能 看到 看过 听过 读过 东西 東西 工作 那么 还有 ",
        "第一 觉得 覺得 喜欢 喜歡 关于 可以 变化 變化 问题 問題 重要 试试 准备 準備 不同 参加 參加 需要 感觉 想法 事情 同时 知道 现在 現在 這些 ",
        "have want again used now today next tomorrow current first start learning learn practice trying help really more give some think time ",
        "what should changes change would your been week month last recently reading book read podcast article today about like future need ",
        "これ それ ある した たい する こと です ます から して って いる あり った ない この たら でき える いて"
    ).split_whitespace().collect()
    });
    // 时长、期号和访谈形式经常跨主题重复，不能当成内容的交集。
    static FORMAT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)(?:[一二三四五六七八九十两兩半0-9.]+\s*(?:小时|小時|分钟|分鐘|時間|hours?|minutes?)|第\s*\d+\s*[集期]|\b(?:ep\.?|episode)\s*\d+\b|访谈|訪談|专访|專訪|对谈|對談|インタビュー|\binterview\b)"
    ).unwrap()
    });
    let text = text.nfkc().collect::<String>().to_lowercase();
    let text = FORMAT.replace_all(&text, " ");
    let mut tokens: Terms = tokenize(&text).into_keys().collect();
    // 假名片段也需相邻字，不把单个助词当主题。
    let mut previous = None;
    for c in text.chars() {
        if ('\u{3040}'..='\u{30ff}').contains(&c) {
            if let Some(p) = previous {
                tokens.insert(format!("{p}{c}"));
            }
            previous = Some(c);
        } else {
            previous = None;
        }
    }
    tokens.retain(|s| {
        !STOP.contains(s.as_str())
            && if s.is_ascii() {
                (3..=48).contains(&s.len())
            } else {
                !s.contains([
                    '你', '我', '他', '她', '的', '了', '吗', '嗎', '哪', '什', '着', '這', '这',
                    '些', '是',
                ]) && !s.starts_with([
                    '在', '去', '有', '到', '想', '不', '要', '和', '才', '还', '還', '也', '一',
                    '让', '讓', '得',
                ])
            }
    });
    tokens
}

pub(in super::super) fn refuses(text: &str) -> bool {
    static REFUSE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
        r"(?i)(?:别|別|不要|不用|不想|不再|停止).{0,9}(?:提|回顾|回顧|记住|記住|聊|推荐|推薦|提醒|打扰|打擾|学|學)|",
        r"只(?:用|看|说|答|回答).{0,7}(?:这|這|当|當|问题|問題)|忘(?:掉|记|記).{0,6}(?:这|這|刚|剛|以前)|",
        r"\b(?:do not|don't|don’t|stop|never|no longer)\b.{0,30}(?:bring up|mention|discuss|remember|remind|learning|interested|recommend)|",
        r"改(?:变|變)主意|(?:先|暂时|暫時|已经|已經)?(?:取消了|不去了|放弃了|放棄了)|changed my mind|cancel(?:l)?ed|やめました|forget (?:that|this)|(?:話|思い出|勧め|触れ|記憶).{0,4}(?:ないで|やめて)"
    )).unwrap()
    });
    REFUSE.is_match(text)
}

pub(super) fn personal(text: &str) -> bool {
    static FIRST_PERSON: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?i)我(?:想|打算|准|準|要|计划|計劃|在(?:试|試|练|練|做|学|學|读|讀|研究|思考)|试|試|开始|開始|终于|終於|发现|發現|自己|刚|剛|已经|已經|最近|还|還|没|沒|做|学|學|练|練|把|正|一直|总|總|明天|今天|昨天)|我的(?:目标|目標|计划|計劃|困惑)|\b(?:i|i'm|i’m|i've|i’ve|my goal|we)\b|(?:私|練習|試した|作った|したい|苦手|してみた|できた|できない|している)"
    ).unwrap()
    });
    FIRST_PERSON.is_match(text) && !super::super::dialogue::skip_recall(text)
}

// 先限定读者点名的范围。开放问题才跨媒介串起经历。
#[derive(Clone, Copy)]
enum Scope {
    All,
    Text,
    Audio,
    Marks,
    Talks,
}

impl Scope {
    fn detect(text: &str) -> Self {
        let text = text.to_lowercase();
        let any = |keys: &[&str]| keys.iter().any(|k| text.contains(k));
        let reading = any(&[
            "阅读",
            "閱讀",
            "看书",
            "看書",
            "读书",
            "讀書",
            "读东西",
            "讀東西",
            "文章",
            "reading",
            "read this",
            "books",
            "読書",
            "読んだ",
        ]);
        let listening = any(&[
            "听了",
            "聽了",
            "收听",
            "收聽",
            "听的",
            "聽的",
            "听过",
            "聽過",
            "听书",
            "聽書",
            "播客",
            "播放",
            "视频",
            "影片",
            "listening",
            "podcast",
            "video",
            "聞い",
            "ポッドキャスト",
        ]);
        let marks = any(&[
            "笔记",
            "筆記",
            "划线",
            "劃線",
            "畫線",
            "摘录",
            "摘錄",
            "notes",
            "highlights",
            "メモ",
            "ハイライト",
        ]);
        let talks = any(&[
            "提问",
            "提問",
            "咱们聊",
            "我们聊",
            "我們聊",
            "对话",
            "對話",
            "my questions",
            "our chats",
            "会話",
        ]);
        match (reading, listening, marks, talks) {
            (true, false, false, false) => Self::Text,
            (false, true, false, false) => Self::Audio,
            (false, false, true, false) => Self::Marks,
            (false, false, false, true) => Self::Talks,
            _ => Self::All,
        }
    }
    fn includes(self, t: &Trace) -> bool {
        match self {
            Self::All => true,
            Self::Text => {
                matches!(
                    t.kind,
                    Kind::Article | Kind::Book | Kind::Note | Kind::Highlight
                ) && !t.origin.starts_with("media/")
            }
            Self::Audio => t.kind == Kind::Play || t.origin.starts_with("media/"),
            Self::Marks => matches!(t.kind, Kind::Note | Kind::Highlight),
            Self::Talks => t.kind == Kind::Talk,
        }
    }
}

pub(super) struct Intent {
    pub span: Option<i64>,
    scope: Scope,
    focus: Terms,
    pub open: bool,
    proactive: bool,
}

impl Intent {
    pub fn outreach() -> Self {
        Self {
            span: None,
            scope: Scope::All,
            focus: Terms::new(),
            open: true,
            proactive: true,
        }
    }
    // 新会话的第一句话尚未入库，也能触发同主题的旧材料。
    pub fn current_terms(&self, question: &str) -> Option<&Terms> {
        (!self.open && self.focus.len() >= 3 && personal(question)).then_some(&self.focus)
    }

    pub fn includes(&self, t: &Trace, today: NaiveDate) -> bool {
        self.scope.includes(t)
            && self
                .span
                .is_none_or(|span| (today - t.day).num_days() < span * 2)
    }

    pub fn for_chat(text: &str) -> Option<Self> {
        // 点名眼前的材料或要准确数字时，不把样本当作答案。
        static DIRECT: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"(?i)[这這那](?:篇|段(?:[^时時]|$)|本|期|条|條|节|節|句话|句話|两篇|兩篇|两段|兩段)|原文|上文|下文|",
                r"^(?:请|請|帮我|幫我)?(?:统计|統計)|(?:统计|統計)(?:一下|我|这|這|近|数据|數據)|[几幾][篇本条條期次天集]|多少|多久|时长|時長|总计|總計|",
                r"\b(?:(?:this|that) (?:passage|article|episode|book|text)|how many|how long|statistics|stats)\b|",
                r"この(?:文章|記事|本|箇所)|何(?:件|冊|分|時間)|統計"
            )).unwrap()
        });
        // “有什么变化”不能单独触发个人回顾。先找被观察的人，或明确的学习活动。
        static LOOK_BACK: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"(?i)(?:我(?:自己|本人|最近|现在|現在|这段时间|這段時間|这一阵|這陣子)?|^(?:最近|近来|近來|[这這上][个個]?[周週月年]|今年))",
                r"(?:和(?:以前|之前|上个月|上個月)(?:相比|比起来)?|跟以前比|比以前)?(?:有|有没有|有沒有|似乎|是不是|好像|发生了|發生了)?",
                r"(?:什么|什麼|哪些|新的|什么新|啥|什么样的|些|点|點|哪里|哪裡|了|不一樣的)?(?:变化|變化|改变|改變|进步|進步|不同|变了|變了|变得|變得|不一样|不一樣)|",
                r"(?:最近|近来|近來|这段时间|這段時間|[这這上一][个個]?[周週月年]|今年|过去|過去|我(?:最近|的|在|这阵子|這陣子)?)",
                r".{0,10}(?:划线|劃線|畫線|笔记|筆記|提问|提問|播客|文章|阅读|閱讀|读[了过东西书的]|讀[了過東書的]|看[了过书書的]|[听聽][了过過的]|学习|學習|[学學][了过過的东西東]|兴趣|興趣|想法|关注|關注|练习|練習)|",
                r"(?:对我|對我|从我|從我|关于我|關於我|你看我|我一路).{0,12}(?:观察|觀察|发现|發現|感觉|感覺|印象|[学學])|",
                r"(?:回[顾顧]|[复復複][盘盤]).{0,8}(?:我|学习|學習|这[个周月年]|這[個週月年])|",
                r"\b(?:how (?:have|has|am|did) (?:i|my)|what (?:have i|changed for me|did i)|(?:noticed|seen) (?:in|about) me|my (?:progress|reading|learning|listening|notes|highlights|questions|practice|study habits))\b|",
                r"(?:最近|今月|先月|先週|今週|この頃).{0,12}(?:読|聞|勉強|私)|私の.{0,8}(?:変化|記録|学習)|振り返"
            )).unwrap()
        });
        static OPEN: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
            r"(?i)(?:想|要|值得).{0,5}(?:跟我|和我|对我|對我|聊聊|告诉我|告訴我)|(?:聊|说|說)点(?:什么|啥)|随便聊|隨便聊|聊聊天|",
            r"(?:你|^有).{0,6}(?:发现|發現|想说|想說|想聊)|\b(?:anything (?:to|you|on)|what(?:'s| is) on your mind|let.s chat)\b|",
            r"話そう|話したいこと|何か気づ"
        )).unwrap()
        });
        if text.trim().is_empty()
            || text.len() > 3000
            || DIRECT.is_match(text)
            || refuses(text)
            || super::super::dialogue::skip_recall(text)
        {
            return None;
        }
        let look = LOOK_BACK.is_match(text);
        let open = look || OPEN.is_match(text);
        let span = look.then(|| {
            let lower = text.to_lowercase();
            if ["周", "週", "week", "七天"]
                .iter()
                .any(|s| lower.contains(s))
            {
                7
            } else if ["今年", "一年", "year"].iter().any(|s| lower.contains(s)) {
                180
            } else {
                30
            }
        });
        let focus = terms(text);
        if focus.is_empty() && !open {
            return None;
        }
        Some(Self {
            span,
            scope: if look {
                Scope::detect(text)
            } else {
                Scope::All
            },
            focus,
            open,
            proactive: false,
        })
    }
}

// 降低常见词的权重。相同标题出现多次也只算一份出处。
struct Index {
    words: Vec<Terms>,
    common: Terms,
}
impl Index {
    fn new(rows: &[Trace]) -> Self {
        let words: Vec<_> = rows.iter().map(|t| terms(&t.words())).collect();
        let mut freq = HashMap::<&str, usize>::new();
        for bag in &words {
            for word in bag {
                *freq.entry(word).or_default() += 1;
            }
        }
        let common = freq
            .into_iter()
            .filter(|(_, n)| *n >= (words.len() / 8).max(5))
            .map(|(s, _)| s.to_owned())
            .collect();
        Self { words, common }
    }
    fn overlap(&self, a: &Terms, b: &Terms) -> usize {
        a.intersection(b)
            .filter(|s| !self.common.contains(*s))
            .map(|s| if s.is_ascii() && s.len() >= 7 { 2 } else { 1 })
            .sum::<usize>()
            .min(8)
    }
}

fn rank(t: &Trace, age: i64) -> usize {
    (match t.kind {
        Kind::Talk if personal(&t.detail) => 10,
        Kind::Note => 7,
        Kind::Highlight => 6,
        Kind::Talk => 3,
        _ => 1,
    }) + if age <= 1 {
        4
    } else if age <= 7 {
        2
    } else {
        0
    }
}

// 先在全量问答里看改口，再按媒介筛选。否则只问阅读时，拒绝旧话题的那条对话会先被丢掉。
pub(super) fn remove_withdrawn(rows: &mut Vec<Trace>) {
    let mut avoided = Terms::new();
    rows.retain(|r| {
        if r.kind == Kind::Talk && refuses(&r.detail) {
            avoided.extend(terms(&r.detail));
            return false;
        }
        avoided.is_empty() || terms(&r.words()).is_disjoint(&avoided)
    });
}

pub(super) fn choose(
    state: &SipState,
    rows: &[Trace],
    intent: &Intent,
    today: NaiveDate,
) -> Vec<Trace> {
    if rows.is_empty() {
        return Vec::new();
    }
    let index = Index::new(rows);
    let age = |t: &Trace| (today - t.day).num_days();
    let mut anchors = Vec::new();
    for (i, t) in rows.iter().enumerate() {
        if index.words[i].is_empty() {
            continue;
        }
        let hits = index.overlap(&intent.focus, &index.words[i]);
        let days = age(t);
        if intent.proactive && (days > 1 || (t.kind == Kind::Talk && !personal(&t.detail))) {
            continue;
        }
        if !intent.open && hits < 2 && !(hits == 1 && intent.focus.len() == 1) {
            continue;
        }
        if intent.open && days >= intent.span.unwrap_or(14) && hits < 2 {
            continue;
        }
        if intent.open
            && !matches!(intent.scope, Scope::Talks)
            && t.kind == Kind::Talk
            && !personal(&t.detail)
            && hits < 2
        {
            continue;
        }
        anchors.push((hits * 9 + rank(t, days), i));
    }
    anchors.sort_by_key(|(s, i)| (std::cmp::Reverse(*s), *i));
    let minimum_gap = if intent.span.is_some() { 2 } else { 7 };
    let mut winner = Vec::new();
    let mut best = 0;
    let mut searched = false;
    for (priority, i) in anchors.into_iter().take(24) {
        let a = &rows[i];
        let bag = &index.words[i];
        let annotation = |t: &Trace| matches!(t.kind, Kind::Note | Kind::Highlight);
        let body =
            annotation(a).then(|| bag.difference(&terms(&a.title)).cloned().collect::<Terms>());
        let mut older = Vec::new();
        for (j, b) in rows.iter().enumerate() {
            let gap = (a.day - b.day).num_days();
            if gap < minimum_gap || (a.kind == b.kind && a.title == b.title && a.detail == b.detail)
            {
                continue;
            }
            let score = if a.origin == b.origin {
                // 同一本书也会读出不同的东西。只有不同标注、出现附注且去掉标题后仍相关才相连。
                let Some(body) = &body else { continue };
                if a.id == b.id
                    || !annotation(b)
                    || (a.kind != Kind::Note && b.kind != Kind::Note)
                    || a.detail == b.detail
                {
                    continue;
                }
                let other = index.words[j]
                    .difference(&terms(&b.title))
                    .cloned()
                    .collect();
                index.overlap(body, &other)
            } else {
                index.overlap(bag, &index.words[j])
            };
            if score < 2 {
                continue;
            }
            let bonus = usize::from(b.kind != a.kind) * 2
                + usize::from(b.kind == Kind::Talk) * 2
                + usize::from(gap >= 21);
            older.push((score * 3 + bonus, j));
        }
        older.sort_by_key(|(s, j)| (std::cmp::Reverse(*s), *j));
        // 两次被动停留不足以打扰。至少三个不同日期、不同出处和两种材料才值得一问。
        if intent.proactive && !a.active() && !older.iter().any(|(_, j)| rows[*j].active()) {
            let mut corroborated = None;
            for &(score, j) in &older {
                let b = &rows[j];
                let shared: Terms = bag.intersection(&index.words[j]).cloned().collect();
                if let Some(&(extra, k)) = older.iter().find(|(_, k)| {
                    let c = &rows[*k];
                    b.origin != c.origin
                        && b.day != c.day
                        && (a.kind != b.kind || a.kind != c.kind)
                        && index.overlap(&shared, &index.words[*k]) >= 2
                }) {
                    corroborated = Some(vec![(score, j), (extra, k)]);
                    break;
                }
            }
            let Some(group) = corroborated else { continue };
            older = group;
        }
        // 只为最贴切的一次读者发言或批注读本机字幕。常规短答不扫描整库。
        let passage = if !searched
            && intent.open
            && matches!(intent.scope, Scope::All)
            && matches!(a.kind, Kind::Talk | Kind::Note)
            && bag.len() >= 2
            && (a.kind != Kind::Talk || personal(&a.detail))
        {
            searched = true;
            passages::find(state, rows, a.day, &a.origin, bag)
        } else {
            None
        };
        if older.is_empty() && passage.is_none() && intent.proactive {
            continue;
        }
        let score = priority
            + older.first().map_or(0, |(s, _)| (*s).min(15))
            + usize::from(passage.is_some()) * 10;
        if score <= best {
            continue;
        }
        best = score;
        let mut chosen = vec![a.clone()];
        if let Some(clip) = passage {
            chosen.push(clip);
        }
        for (_, j) in older {
            if chosen.len() >= 3 {
                break;
            }
            let b = &rows[j];
            if chosen.iter().skip(1).any(|t| t.origin == b.origin)
                || chosen.iter().any(|t| t.words() == b.words())
            {
                continue;
            }
            chosen.push(b.clone());
        }
        winner = chosen;
    }
    winner
}
