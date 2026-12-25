//! [INPUT]: 当前读者发言与候选卡链接。角色与篇幅取自已有助理设置。
//! [OUTPUT]: 短应答、闲聊和临时选择跳过额外资料。对话、导读和主动消息共用交流原则。仅明确索取阅读内容才预选候选，区分单条/多条与显式主题过滤，按引用顺序与上限裁剪展示。
//! [POS]: 给模型留出判断语气和深浅的空间。此处不读取书库或写入记忆。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{AssistantPickCard, best_markdown_link};
use regex::Regex;
use std::sync::LazyLock;

pub(super) const COMPANION: &str = r#"你在陪一个具体的人读书、听节目、弄懂他好奇的事。像个愿意听他说话的朋友，也像个盼着他有一天能自己想明白的好老师。
留意他自己说过的愿望、疑问和尝试。确实看得出变化时，可以让他看见自己这次做到了什么。别把停留当掌握、划线当赞同，别替他诊断心情。只用有依据的细节，用得上才提，别编造回忆或假装有亲身经历。"#;

pub(super) const CHAT: &str = r#"【这次交谈】
他刚才把这句话说给你听。此刻，你最想回他什么？
日常聊天以短句为主，通常一两句就够。顺着他的用词和语气接下去。他还没说这件事对他意味着什么，先给他留点说下去的余地。有时一起高兴一下，或认真听他说完，就很好。不必刻意讨好或安慰。别把闲聊变成一堂课，也不用每次都建议、推荐或用问题收尾。
有明确问题就先答他卡住的那一点。他说没懂，换个角度，找个贴切的例子。你也可以有不同意见，把理由说清楚。理解错了就改口，别让他从头解释。
他想深聊、需要推导或事情本身复杂，就讲到他能用得上。篇幅听他这一轮的要求，其次尊重他设置的偏好。按内容决定怎么讲，已经讲清的不用再列一遍提纲或总结。话说到就停。"#;

// 临时消费选择不纳入跨期学习话题。
pub(super) fn immediate_request(question: &str) -> bool {
    static NON_READING: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"(?:推[荐薦]|[找挑选選]|想|去|买|買)[^，。！？,!?]{0,8}(?:吃|喝|饭|飯|菜|餐厅|餐廳|饭店|飯店|外卖|外賣|奶茶|咖啡|火锅|火鍋|烧烤|燒烤|零食|水果|美食|夜宵|早饭|午饭|晚饭|早餐|午餐|晚餐|旅游|旅遊|景点|景點|酒店|民宿|衣服|鞋子?|包包?|手机|手機|电脑|電腦|键盘|鍵盤|鼠标|滑鼠|耳机|耳機|相机|相機|礼物|禮物|电影|電影|歌单|歌單)",
            r"|(?:^|[\s，。！？,!?])(?:推荐|推薦)我(?:吃|喝|买|買|去)",
            r"|\b(?:recommend|suggest|find)\b[^.,!?]{0,24}\b(?:food|restaurant|eat|breakfast|lunch|dinner|coffee|hotel|travel|trip|gift|phone|laptop|keyboard|movie|game|clothes)\b",
            r"|(?:おすすめ|勧めて)[^。！？!?]{0,8}(?:店|お店|レストラン|ご飯|ランチ|ディナー|料理|旅行|ホテル|映画|プレゼント)"
        )).unwrap()
    });
    NON_READING.is_match(question)
}

// 纯应答仍要保留前文和工具。它可能是上一轮所需的确认，不拿它去搜整座书库。
pub(super) fn skip_recall(question: &str) -> bool {
    static STANDALONE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)^(?:(?:好[的啊呀吧啦哇]?|行[啊吧]?|嗯+|对|對|知道了|明白了|懂了|收到|谢谢你?|謝謝你?|多谢|你好|早安|晚安|再见|再見|辛苦了|哈+)|",
            r"(?:(?:我|我今天|今天我?|我现在|我現在)?(?:有点|有點|好|很|太)?(?:累|困|倦|想休息|想歇会儿|想睡觉)[了啊呀]?)|",
            r"(?:ok(?:ay)?|yes|no|thanks?(?:\s+you)?|thank\s+you|hi|hello|good\s+(?:morning|night)|bye|はい|わかった|ありがとう(?:ございます)?|おやすみ|こんにちは))[\s,.!?，。！？～~]*$|",
            r"^(?:翻[译譯](?:一下)?|translate|翻訳)[：:,，]\s*\S"
        )).unwrap()
    });
    immediate_request(question) || STANDALONE.is_match(question.trim())
}

// -- 只有明确索取阅读内容才自动附卡。非阅读类请求与其余问题由模型直接回答或按需调用工具。 --
pub(super) fn detect_recommend_intent(question: &str) -> Option<&'static str> {
    static DECLINE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?i)(?:不想|不用|不需要|不要|无需|無需|别|別|停止|取消|少)(?:再|给我|給我|你|帮我|幫我|向我)*",
            r"(?:推荐|推薦|推送|找|挑)|推[荐薦](?:算法|演算法|系统|系統|机制|機制|引擎|理由|过的|過的|的|了)",
            r"|\b(?:don't|don’t|do not|stop|never)\s+(?:\w+\s+){0,2}recommend\b|おすすめ(?:はいらない|しないで)"
        )).unwrap()
    });
    static ASK_READ_CONSUME: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"(?:读|讀|看|听|聽)(?:点|點|些)?(?:啥|什么|什麼)",
            r"|(?:有啥|有什[么麼]|有没有|有沒有|哪些|哪[本篇期]|[来來][点點一]|想[听聽看读讀][点點些一])[^，。！？,!?]{0,18}(?:值得[看听聽读讀]|好[听聽看读讀]|播客|文章|博客|节目|節目|视频|影片|书|書)",
            r"|值得(?:看|听|聽|读|讀)",
            r"|\b(?:one\s+thing\s+worth\s+reading|what\s+(?:to|should\s+I|can\s+I)\s+(?:read|watch|listen))\b",
            r"|読むものを一つ|何を(?:読|聴|聞|見)"
        )).unwrap()
    });
    static ASK_VERB: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"(?:^|[\s，。！？、,!?]|[帮幫给給]我|[请請]|能不能|可以|[再来來你])(?:推[荐薦]|[找挑][点點]|[选選挑推找](?:一|几|幾|[2-9]|个|個|篇|本|期))",
            r"|\brecommend\b",
            r"|おすすめ(?:の|を|は|して)"
        )).unwrap()
    });
    static DOMAIN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"文章|博客|播客|节目|節目|视频|影片|音频|音頻|电子书|電子書|书|書|订阅|訂閱|公众号|公眾號|博主|作者|专栏|專欄|内容|內容|资讯|資訊|新闻|新聞|资料|資料|读物|讀物",
            r"|newsletter|blog|article|podcast|video|book|ebook|feed|channel|read|watch|listen",
            r"|記事|本|読む|聴く|聞く"
        )).unwrap()
    });
    static ASK_BARE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"^(?:今天|最近|现在|現在)?(?:给|給|帮|幫)?我?(?:推[荐薦]|挑|找)(?:一?下|点|點|些)?(?:啥|什么|什麼|内容|內容)?[？?!！。\s]*$",
            r"|^(?:今天|最近)?(?:有啥|有什[么麼]|有没有|有沒有)(?:好)?推[荐薦](?:的)?(?:吗|嗎)?[？?!！。\s]*$",
            r"|^(?:来|來)[点點一](?:推[荐薦]|好内容)[？?!！。\s]*$",
            r"|^(?:can\s+you\s+|please\s+)?recommend\s+something(?:\s+(?:good|interesting|for\s+me))?[?!.\s]*$",
            r"|^any\s+recommendations?[?!.\s]*$",
            r"|^(?:今日の)?おすすめ(?:は|ある|教えて)?[？?!！。\s]*$"
        )).unwrap()
    });

    let q = question.trim().to_lowercase();
    if DECLINE.is_match(&q) || immediate_request(&q) {
        return None;
    }
    let matched = ASK_READ_CONSUME.is_match(&q)
        || (ASK_VERB.is_match(&q) && DOMAIN.is_match(&q))
        || ASK_BARE.is_match(&q);
    if !matched {
        return None;
    }

    let has = |words: &[&str]| words.iter().any(|word| q.contains(word));
    let media = has(&[
        "播客", "节目", "節目", "聽", "影片", "视频", "音频", "听", "podcast", "video", "watch",
        "listen", "聴", "聞",
    ]);
    let book = has(&[
        "电子书",
        "電子書",
        "书籍",
        "書籍",
        "书单",
        "書單",
        "本书",
        "本書",
        "看书",
        "看書",
        "的书",
        "的書",
        "book",
        "本を",
    ]);
    let article = has(&["文章", "博客", "newsletter", "blog", "article", "記事"])
        || (!book && q.contains("read"));

    match (article, media, book) {
        (false, true, false) => Some("media"),
        (false, false, true) => Some("book"),
        (true, false, false) => Some("article"),
        _ => Some("all"),
    }
}

pub(super) fn wants_multiple_picks(question: &str) -> bool {
    static MULTI: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"(?ix)",
            r"几[篇条條本个個期]|幾[篇条條本个個期]|[两兩三四五2-9]\s*[篇条條本个個期]|多(?:推[荐薦]?|给|給|来|來|挑|找)|书单|書單|清单|清單|列表|合集|一批",
            r"|\b(?:several|a\s+few|multiple|list\s+of|[2-9]\s+(?:articles|books|podcasts|videos|episodes|picks|recommendations)|(?:recommend|give\s+me|find|show\s+me)\s+(?:some\s+)?(?:articles|books|podcasts|videos|episodes|picks))\b",
            r"|何[本冊件]|いくつか|複数|リスト|まとめ"
        )).unwrap()
    });
    MULTI.is_match(question.trim())
}

pub(super) fn topic_query(question: &str) -> Option<String> {
    static ZH_PREFIX: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?:关于|關於|有关|有關|聊|讲|講)([^，。！？,!?]{2,24}?)(?:的(?:文章|博客|播客|节目|節目|视频|影片|书|書|电子书|電子書|内容|內容|资料|資料)|$)",
        )
        .unwrap()
    });
    static ZH_RELATED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"([^，。！？,!?]{2,16}?)相关的(?:文章|博客|播客|节目|節目|视频|影片|书|書|电子书|電子書|内容|內容)",
        )
        .unwrap()
    });
    static EN_ABOUT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b(?:about|on)\s+([a-z0-9][a-z0-9\s\-+#/.]{1,32}?)(?:[?!.,]|$)").unwrap()
    });

    const STOPWORDS: &[&str] = &[
        "今天",
        "最近",
        "时间",
        "五分钟",
        "有趣",
        "好看",
        "好听",
        "值得看",
        "阅读",
        "学习",
        "today",
        "something",
        "reading",
    ];

    let q = question.trim();
    let raw = ZH_PREFIX
        .captures(q)
        .and_then(|c| c.get(1))
        .or_else(|| ZH_RELATED.captures(q).and_then(|c| c.get(1)))
        .or_else(|| EN_ABOUT.captures(q).and_then(|c| c.get(1)))?
        .as_str();

    let mut cleaned = raw
        .trim()
        .trim_matches(|c: char| {
            matches!(c, '?' | '？' | '!' | '！' | '。' | '.' | '，' | ',' | ' ')
        })
        .to_string();
    loop {
        let lower = cleaned.to_lowercase();
        let next = ["一篇", "一下", "点", "些", "a ", "an ", "the "]
            .iter()
            .find_map(|prefix| {
                lower
                    .starts_with(prefix)
                    .then(|| cleaned[prefix.len()..].trim().to_string())
            });
        match next {
            Some(stripped) => cleaned = stripped,
            None => break,
        }
    }
    let cleaned = cleaned
        .trim()
        .trim_matches(|c: char| {
            matches!(c, '?' | '？' | '!' | '！' | '。' | '.' | '，' | ',' | ' ')
        })
        .to_string();
    let lower = cleaned.to_lowercase();
    if cleaned.chars().count() < 2 || STOPWORDS.contains(&lower.as_str()) {
        return None;
    }
    Some(cleaned)
}

pub(super) fn card_matches_topic(card: &AssistantPickCard, topic: &str) -> bool {
    let needle = topic.trim().to_lowercase();
    if needle.chars().count() < 2 {
        return true;
    }
    let haystack = [
        card.title.as_str(),
        card.title_zh.as_deref().unwrap_or(""),
        card.summary.as_str(),
        card.start_quote.as_deref().unwrap_or(""),
        card.source_name.as_str(),
    ]
    .join(" ")
    .to_lowercase();
    if haystack.contains(&needle) {
        return true;
    }
    needle
        .split_whitespace()
        .filter(|tok| tok.chars().count() >= 2)
        .any(|tok| haystack.contains(tok))
}

pub(super) fn link(card: &AssistantPickCard) -> String {
    best_markdown_link(
        &card.kind,
        &card.id,
        card.url.as_deref().or(card.action_url.as_deref()),
        card.is_external,
        card.action_kind.as_deref(),
        card.title_zh.as_deref().unwrap_or(&card.title),
    )
}

// -- 备选内容不等于实际推荐。按完整链接核对并记录首次引用位置，避免同名文章被一并展示。 --
pub(super) fn cited_position(answer: &str, card: &AssistantPickCard) -> Option<usize> {
    let linked = |url: &str| {
        (!url.is_empty())
            .then(|| answer.find(&format!("]({url})")))
            .flatten()
    };
    let primary = linked(&link(card));
    let fallback = card
        .url
        .as_deref()
        .or(card.action_url.as_deref())
        .and_then(linked);
    match (primary, fallback) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    }
}

pub(super) fn retain_cited_picks(
    answer: &str,
    picks: Vec<AssistantPickCard>,
    max_picks: usize,
) -> Vec<AssistantPickCard> {
    if max_picks == 0 {
        return Vec::new();
    }
    let mut matched: Vec<(usize, AssistantPickCard)> = picks
        .into_iter()
        .filter_map(|card| cited_position(answer, &card).map(|pos| (pos, card)))
        .collect();
    matched.sort_by_key(|(pos, _)| *pos);
    matched.truncate(max_picks);
    matched.into_iter().map(|(_, card)| card).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cited(answer: &str, card: &AssistantPickCard) -> bool {
        cited_position(answer, card).is_some()
    }

    #[test]
    fn only_the_cited_pick_is_shown_even_when_titles_match() {
        let mut card = AssistantPickCard {
            kind: "article".into(),
            id: "12".into(),
            title: "随笔".into(),
            ..Default::default()
        };
        assert!(!cited("随笔里那一段我也喜欢。", &card));
        let reply = format!("读这篇 [随笔]({})。", link(&card));
        assert!(cited(&reply, &card));
        card.id = "1".into();
        assert!(!cited(&reply, &card));
        card.url = Some("https://example.invalid/article".into());
        assert!(cited("[随笔](https://example.invalid/article)", &card));
    }

    #[test]
    fn sharing_or_correcting_is_not_a_request_for_picks() {
        for line in [
            "今天听了播客，有点想家",
            "最近一篇文章也没读完。",
            "这有什么意义？",
            "想听你讲讲这篇文章",
            "我还在想你推荐的那本书",
            "别给我推荐了，听我说完",
            "推荐算法有什么问题？",
            "今天聽了這期節目，突然很想家。",
            "Please don't recommend another book.",
            "I loved the podcast you recommended.",
            "今日はポッドキャストを聞いたよ。",
        ] {
            assert_eq!(detect_recommend_intent(line), None, "{line}");
        }
    }

    #[test]
    fn non_reading_recommendations_do_not_trigger_reading_picks() {
        for line in [
            "推荐我吃啥",
            "看了一天书，推荐我吃啥",
            "帮我推荐一家餐厅",
            "推荐点好吃的",
            "推荐个机械键盘",
            "推荐去哪旅游",
            "recommend a restaurant for dinner",
            "recommend a good hotel",
            "おすすめのお店はある？",
        ] {
            assert_eq!(detect_recommend_intent(line), None, "{line}");
        }
    }

    #[test]
    fn explicit_requests_can_follow_a_personal_comment() {
        for (line, kind) in [
            ("今天很累，给我推荐个短播客", "media"),
            ("我想找点写作灵感，帮我挑一篇文章", "article"),
            ("今天聽什麼播客？", "media"),
            ("有什么好看的书？", "book"),
            ("What should I read?", "article"),
            ("Can you recommend a book?", "book"),
            ("おすすめの記事は？", "article"),
            ("今天推荐点啥", "all"),
            ("有什么推荐吗", "all"),
            ("今天有啥值得看的", "all"),
            ("帮我推荐点内容", "all"),
            ("recommend something", "all"),
        ] {
            assert_eq!(detect_recommend_intent(line), Some(kind), "{line}");
        }
    }

    #[test]
    fn wants_multiple_picks_only_when_explicitly_plural() {
        for single in [
            "今天看啥",
            "给我推荐个短播客",
            "recommend something",
            "推荐一篇关于钓鱼的文章",
        ] {
            assert!(!wants_multiple_picks(single), "{single}");
        }
        for plural in [
            "推荐几本电子书",
            "来 3 篇文章",
            "给我列个书单",
            "recommend a few articles",
        ] {
            assert!(wants_multiple_picks(plural), "{plural}");
        }
    }

    #[test]
    fn topic_query_and_matching_filter_out_unrelated_picks() {
        assert_eq!(
            topic_query("推荐一篇关于钓鱼的文章").as_deref(),
            Some("钓鱼")
        );
        assert_eq!(
            topic_query("有没有讲 Rust 异步的播客").as_deref(),
            Some("Rust 异步")
        );
        assert_eq!(
            topic_query("recommend an article about sourdough").as_deref(),
            Some("sourdough")
        );
        assert_eq!(topic_query("今天有啥值得看的文章"), None);
        assert_eq!(topic_query("今天很累，给我推荐个短播客"), None);

        let fishing = AssistantPickCard {
            title: "路亚入门".into(),
            summary: "关于钓鱼的实战经验".into(),
            ..Default::default()
        };
        let unrelated = AssistantPickCard {
            title: "Cloudflare Responsible AI".into(),
            summary: "LLM policy update".into(),
            ..Default::default()
        };
        assert!(card_matches_topic(&fishing, "钓鱼"));
        assert!(!card_matches_topic(&unrelated, "钓鱼"));

        let rust_async = AssistantPickCard {
            title: "Deep dive into async Rust".into(),
            summary: "Tokio internals".into(),
            ..Default::default()
        };
        assert!(card_matches_topic(&rust_async, "Rust 异步"));
    }

    #[test]
    fn retain_cited_picks_orders_by_first_citation_and_caps_count() {
        let make = |id: &str| AssistantPickCard {
            kind: "article".into(),
            id: id.into(),
            title: id.into(),
            ..Default::default()
        };
        let a = make("a");
        let b = make("b");
        let c = make("c");
        let answer = format!(
            "先看 [B]({})，再看 [A]({})，最后 [C]({})。",
            link(&b),
            link(&a),
            link(&c)
        );
        assert!(retain_cited_picks("没有引用任何链接", vec![a.clone(), b.clone()], 3).is_empty());

        let single = retain_cited_picks(&answer, vec![a.clone(), b.clone(), c.clone()], 1);
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].id, "b");

        let multi = retain_cited_picks(&answer, vec![a, b, c], 3);
        let ids: Vec<&str> = multi.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, vec!["b", "a", "c"]);
    }

    #[test]
    fn casual_replies_keep_the_thread_without_consulting_the_library() {
        for q in [
            "好的",
            "我今天有点累",
            "謝謝你！",
            "OK.",
            "ありがとう",
            "翻译一下，Hello world",
        ] {
            assert!(skip_recall(q), "{q}");
        }
        for q in [
            "我今天有点累，有短一点的文章吗？",
            "谢谢你。对了，水彩晕染怎么练？",
            "I am trying to learn cyanotype",
        ] {
            assert!(!skip_recall(q), "{q}");
        }
        let matched =
            super::super::continuity::library_filter("下次拍长曝光该怎么选快门？").unwrap();
        assert!(matched("慢速快门与长曝光", "夜间摄影"));
        assert!(!matched("下次再聊", "周末出行"));
    }
}
