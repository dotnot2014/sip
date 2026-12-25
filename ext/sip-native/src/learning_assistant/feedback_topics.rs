//! [INPUT]: 阅读行为、文章原标题与可定位的原句。分词器提供中英文停用词。
//! [OUTPUT]: 为最近的多看或少推反馈索引原文共有短语。排除当前文章和来源静音。接着读只采用刚刚表态的那一句。
//! [POS]: 正文选句复用同一份本地反馈索引。预筛不代替可定位原句校验。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use crate::{
    reading_preferences::{effective_events, is_source_mute},
    recommend_terms::tokenize,
    rss_db::BehaviorEvent,
};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    sync::LazyLock,
};
use unicode_segmentation::UnicodeSegmentation;

const RECENT_LIMIT: u32 = u16::BITS;
const EXCERPT_CHARS: usize = 512;
const CJK_START: [char; 10] = ['的', '在', '与', '與', '和', '是', '了', '及', '或', '而'];
const CJK_END: [char; 10] = ['的', '和', '与', '與', '是', '了', '及', '或', '而', '着'];
const EN_GLUE: &[&str] = &[
    "am", "an", "as", "at", "be", "by", "do", "if", "in", "is", "it", "no", "of", "on", "or", "so",
    "to", "up", "us", "vs", "we",
];

#[derive(Default)]
pub(super) struct FeedbackTopics {
    liked: TopicIndex,
    avoided: TopicIndex,
}

impl FeedbackTopics {
    pub(super) fn from_events(
        events: &[BehaviorEvent],
        titles: &HashMap<String, (String, String)>,
    ) -> Self {
        Self::from_active(effective_events(events), titles)
    }

    pub(super) fn for_passage(
        events: &[BehaviorEvent],
        titles: &HashMap<String, (String, String)>,
        id: &str,
        quote: &str,
    ) -> Option<Self> {
        let active = effective_events(events);
        // 确认还是原来那句话。标题能被翻译或改写，故仅核对末尾独立的原句。
        if !active.iter().any(|e| {
            e.item_kind == "article"
                && e.item_id == id
                && e.event_type == "more_like"
                && e.meta_text
                    .trim()
                    .strip_suffix(quote)
                    .is_some_and(|prefix| {
                        prefix.is_empty() || prefix.ends_with(char::is_whitespace)
                    })
        }) {
            return None;
        }
        let mut result = Self::from_active(
            active
                .into_iter()
                .filter(|e| e.event_type == "not_interested"),
            titles,
        );
        result.liked.add(Some(id), quote);
        result.has(false).then_some(result)
    }

    fn from_active<'a>(
        active: impl IntoIterator<Item = &'a BehaviorEvent>,
        titles: &HashMap<String, (String, String)>,
    ) -> Self {
        let mut result = Self::default();
        for event in active {
            if event.item_kind != "article" || is_source_mute(event) {
                continue;
            }
            let index = match event.event_type.as_str() {
                "more_like" => &mut result.liked,
                "not_interested" => &mut result.avoided,
                _ => continue,
            };
            if index.entries == RECENT_LIMIT {
                continue;
            }
            let title = titles.get(&event.item_id).map(|(_, title)| title.as_str());
            if let Some(text) = feedback_excerpt(&event.meta_text, title) {
                index.add(Some(&event.item_id), text);
            }
        }
        result
    }

    pub(super) fn is_empty(&self) -> bool {
        !self.has(false) && !self.has(true)
    }

    pub(super) fn has(&self, avoid: bool) -> bool {
        !self.index(avoid).phrases.is_empty()
    }

    pub(super) fn matches<'a>(&self, id: &str, sentence: &'a str, avoid: bool) -> Option<&'a str> {
        self.index(avoid).matches(id, sentence)
    }

    pub(super) fn might_match(&self, body: &str, avoid: bool) -> bool {
        let index = self.index(avoid);
        !index.anchors.is_empty()
            && has_anchor(body, |text| {
                let mut words = text.unicode_word_indices().peekable();
                while let Some((start, first)) = words.next() {
                    let Some(&(end, last)) = words.peek() else {
                        break;
                    };
                    if index.anchors.contains(&text[start..end + last.len()]) {
                        return true;
                    }
                    let gap = &text[start + first.len()..end];
                    if !gap.is_empty() && gap != " " && gap.trim().is_empty() {
                        if index.anchors.contains(&format!("{first} {last}")) {
                            return true;
                        }
                    }
                }
                false
            })
    }

    fn index(&self, avoid: bool) -> &TopicIndex {
        if avoid { &self.avoided } else { &self.liked }
    }
}

#[derive(Default)]
struct TopicIndex {
    entries: u32,
    // 每一位代表一条反馈。同一短语从别篇出现时仍可匹配当前文章。
    phrases: HashMap<String, u16>,
    articles: HashMap<String, u16>,
    anchors: HashSet<String>,
}

impl TopicIndex {
    fn add(&mut self, id: Option<&str>, text: &str) {
        if self.entries == RECENT_LIMIT {
            return;
        }
        let end = text
            .char_indices()
            .nth(EXCERPT_CHARS)
            .map_or(text.len(), |(i, _)| i);
        let normalized = lower_ascii(&text[..end]);
        let words: Vec<_> = normalized.unicode_word_indices().collect();
        let terms = tokenize(&normalized);
        let bit = 1_u16 << self.entries;
        self.entries += 1;
        let mut added = false;
        for size in 2..=8 {
            for group in words.windows(size) {
                let phrase = &normalized[span(group)];
                if phrase.len() > 80 || !meaningful(group, phrase, &normalized, &terms) {
                    continue;
                }
                *self.phrases.entry(phrase.to_owned()).or_default() |= bit;
                // 用连续两个词或汉字预筛。单个常用字会让整库都进入正文解析。
                let anchor = &normalized[span(&group[..2])];
                if !self.anchors.contains(anchor) {
                    self.anchors.insert(anchor.to_owned());
                }
                added = true;
            }
        }
        if added {
            if let Some(id) = id {
                *self.articles.entry(id.to_owned()).or_default() |= bit;
            }
        }
    }

    fn matches<'a>(&self, id: &str, sentence: &'a str) -> Option<&'a str> {
        if self.phrases.is_empty() {
            return None;
        }
        let excluded = self.articles.get(id).copied().unwrap_or_default();
        let normalized = lower_ascii(sentence);
        let words: Vec<_> = normalized.unicode_word_indices().collect();
        let mut fallback = None;
        for size in (2..=8).rev() {
            for group in words.windows(size) {
                let range = span(group);
                let phrase = &normalized[range.clone()];
                if !self
                    .phrases
                    .get(phrase)
                    .is_some_and(|bits| *bits & !excluded != 0)
                {
                    continue;
                }
                let original = &sentence[range];
                // 英文取最长词组。汉语优先采用句首主题，避免较长的状语抢先。
                if phrase.is_ascii() || group[0].0 == words[0].0 {
                    return Some(original);
                }
                fallback.get_or_insert(original);
            }
        }
        fallback
    }
}

fn span(group: &[(usize, &str)]) -> std::ops::Range<usize> {
    let (last, word) = group[group.len() - 1];
    group[0].0..last + word.len()
}

fn meaningful(
    group: &[(usize, &str)],
    phrase: &str,
    text: &str,
    terms: &HashMap<String, f64>,
) -> bool {
    // 引述语说明观点的出处，本身不说明文章在谈什么。
    const LEADS: &[&str] = &[
        "researchers found that",
        "the study found that",
        "research shows that",
        "according to the",
        "the results show that",
        "in this article",
        "研究结果显示",
        "研究结果表明",
        "研究人员发现",
        "有研究表明",
        "研究發現",
        "研究顯示",
        "研究人員發現",
        "研究結果顯示",
        "研究結果表明",
    ];
    if LEADS.iter().any(|lead| lead.contains(phrase)) {
        return false;
    }
    if phrase.is_ascii() {
        let content_word = |word: &str| terms.contains_key(word) && !EN_GLUE.contains(&word);
        return group.len() <= 4
            && phrase.len() <= 40
            && phrase
                .bytes()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, b' ' | b'-'))
            && content_word(group[0].1)
            && content_word(group[group.len() - 1].1)
            && group
                .windows(2)
                .any(|pair| content_word(pair[0].1) && content_word(pair[1].1));
    }

    if !(4..=8).contains(&phrase.chars().count())
        || !phrase
            .chars()
            .all(|ch| ('\u{4e00}'..='\u{9fff}').contains(&ch))
        || phrase.starts_with(CJK_START)
        || phrase.ends_with(CJK_END)
    {
        return false;
    }

    // 至少有三个不同的有效双字词。直接复用整段分词结果，避免给每个短语重跑分词。
    let mut grams = [""; 3];
    let mut count = 0;
    for pair in group.windows(2) {
        let gram = &text[span(pair)];
        if terms.contains_key(gram) && !grams[..count].contains(&gram) {
            grams[count] = gram;
            count += 1;
            if count == grams.len() {
                return true;
            }
        }
    }
    false
}

fn lower_ascii(text: &str) -> Cow<'_, str> {
    if text.bytes().any(|ch| ch.is_ascii_uppercase()) {
        Cow::Owned(text.to_ascii_lowercase())
    } else {
        Cow::Borrowed(text)
    }
}

pub(super) fn has_anchor(body: &str, matches: impl Fn(&str) -> bool) -> bool {
    let text = lower_ascii(body);
    if matches(&text) || text.contains("&#") {
        return true;
    }
    if !text.contains(['<', '*', '_', '~', '`']) {
        return false;
    }
    // 只有实际移除行内标记后才重查。段落标签原样保留。
    static INLINE: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(
            r"(?is)</?(?:a|b|em|i|mark|s|small|span|strong|sub|sup|u)(?:\s[^>]*)?>|[*_~`]+",
        )
        .expect("行内标记表达式")
    });
    let unmarked = INLINE.replace_all(&text, "");
    unmarked != text && matches(&unmarked)
}

fn feedback_excerpt<'a>(meta: &'a str, title: Option<&str>) -> Option<&'a str> {
    let meta = meta.trim();
    if let Some(title) = title.map(str::trim).filter(|s| !s.is_empty()) {
        let prefix = meta.get(..title.len());
        let excerpt = meta.get(title.len()..);
        if prefix.is_some_and(|prefix| prefix.eq_ignore_ascii_case(title))
            && let Some(excerpt) = excerpt
            && (excerpt.is_empty() || excerpt.starts_with(char::is_whitespace))
        {
            let excerpt = excerpt.trim();
            return (!excerpt.is_empty()).then_some(excerpt);
        }
    }
    // 兼容没有标题前缀的旧原句，但不把无法核对的短标题直接当成正文证据。
    let sentence = meta.trim_end_matches(['」', '』', '”', '’', '"']);
    (sentence.chars().take(18).count() == 18
        && sentence.ends_with(['。', '！', '？', '.', '!', '?']))
    .then_some(meta)
}

pub(super) fn shared_topic<'a, 'b>(
    quote: &'a str,
    liked: impl Iterator<Item = &'b str>,
) -> Option<&'a str> {
    let mut index = TopicIndex::default();
    for text in liked
        .filter(|text| !text.is_empty())
        .take(RECENT_LIMIT as usize)
    {
        index.add(None, text);
    }
    index.matches("", quote)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: i64, article: &str, event_type: &str, value: f64, meta: &str) -> BehaviorEvent {
        BehaviorEvent {
            id,
            item_id: article.into(),
            item_kind: "article".into(),
            source_id: "journal".into(),
            event_type: event_type.into(),
            value,
            meta_text: meta.into(),
            created_at: id,
        }
    }

    #[test]
    fn feedback_prefers_the_latest_explicit_action_and_removes_the_title() {
        let mut podcast = event(
            6,
            "podcast",
            "more_like",
            1.0,
            "Rare orchids grow on rocky ledges.",
        );
        podcast.item_kind = "media".into();
        let events = [
            event(
                1,
                "wetland",
                "more_like",
                1.0,
                "Forest weather Coastal wetlands reduce flood risk.",
            ),
            event(
                4,
                "wetland",
                "not_interested",
                1.0,
                "FOREST WEATHER Coastal wetlands reduce flood risk.",
            ),
            event(
                5,
                "wetland",
                "not_interested",
                2.0,
                "Forest weather Invisible dragons hide nearby.",
            ),
            event(3, "title-only", "more_like", 1.0, "Rare orchids"),
            podcast,
        ];
        let titles = HashMap::from([
            (
                "wetland".into(),
                ("journal".into(), "Forest weather".into()),
            ),
            (
                "title-only".into(),
                ("journal".into(), "Rare orchids".into()),
            ),
        ]);
        let topics = FeedbackTopics::from_events(&events, &titles);
        assert!(!topics.is_empty());
        assert!(!topics.has(false));
        assert!(topics.has(true));
        assert_eq!(
            topics.matches(
                "elsewhere",
                "These COASTAL wetlands can store floodwater.",
                true
            ),
            Some("COASTAL wetlands")
        );
        assert_eq!(
            topics.matches("wetland", "Coastal wetlands store floodwater.", true),
            None
        );
        assert_eq!(
            topics.matches("elsewhere", "Coastal wetlands store floodwater.", false),
            None
        );
        assert!(!topics.might_match("Forest weather", true));
        assert!(!topics.might_match("Invisible dragons", true));
        assert!(!topics.might_match("Rare orchids", false));
    }

    #[test]
    fn feedback_phrases_keep_original_words_and_never_bridge_distinct_fragments() {
        let titles = HashMap::from([
            ("wetland".into(), ("journal".into(), "阶段报告".into())),
            ("bread".into(), ("journal".into(), "厨房札记".into())),
        ]);
        let events = [
            event(
                1,
                "wetland",
                "more_like",
                1.0,
                "阶段报告 候鸟迁徙时，需要沿海湿地提供食物。",
            ),
            event(
                2,
                "bread",
                "more_like",
                1.0,
                "厨房札记 野生酵母会利用面粉里的糖分。 A loaf uses wild yeast.",
            ),
        ];
        let topics = FeedbackTopics::from_events(&events, &titles);
        for (sentence, phrase) in [
            ("沿海湿地的消失会改变候鸟迁徙。", "沿海湿地"),
            ("野生酵母发酵的速度取决于温度。", "野生酵母"),
            ("The dough captures wild yeast.", "wild yeast"),
        ] {
            assert!(topics.might_match(sentence, false));
            assert_eq!(topics.matches("new", sentence, false), Some(phrase));
        }
        assert!(topics.might_match("<p>沿海<strong>湿地</strong>。</p>", false));
        assert!(topics.might_match("The dough uses Wild\n  Yeast.", false));
        assert!(topics.might_match("<p>wi<strong>ld</strong> ye<em>ast</em>.</p>", false));
        assert!(!topics.might_match(
            "<p>Mountain <strong>trails</strong> are covered in snow.</p>",
            false
        ));
        assert!(!topics.might_match("Mountain trails are covered in snow.", false));
        assert_eq!(topics.matches("new", "沿海区域缺少湿地。", false), None);
        assert_eq!(
            shared_topic(
                "A wild and yeast mixture.",
                ["A wild and yeast mix."].into_iter()
            ),
            None
        );
        assert_eq!(
            shared_topic("Rain forests", ["Rain", "forests"].into_iter()),
            None
        );
        assert_eq!(
            shared_topic(
                "Rain forests",
                ["Strain forests", "Rain forestry"].into_iter()
            ),
            None
        );
    }

    #[test]
    fn a_reporting_verb_is_not_a_reading_topic() {
        for (liked, other) in [
            (
                "Researchers found that coastal wetlands protect the shoreline.",
                "Researchers found that ice melts at different rates.",
            ),
            (
                "研究结果显示，沿海湿地可以延缓侵蚀。",
                "研究结果显示，面包香气与发酵时间有关。",
            ),
            (
                "研究人員發現，長途旅行使人疲憊。",
                "研究人員發現，麵包香氣與發酵時間有關。",
            ),
        ] {
            assert_eq!(shared_topic(other, [liked].into_iter()), None);
        }
    }

    #[test]
    fn a_phrase_can_still_match_when_a_second_article_supplies_it() {
        let events = [
            event(
                1,
                "first",
                "more_like",
                1.0,
                "Wild yeast adds depth to the dough.",
            ),
            event(
                2,
                "second",
                "more_like",
                1.0,
                "Mix the wild yeast into the dough.",
            ),
        ];
        let topics = FeedbackTopics::from_events(&events, &HashMap::new());
        assert_eq!(
            topics.matches("first", "Wild yeast takes longer to rise.", false),
            Some("Wild yeast")
        );
        assert_eq!(
            topics.matches("second", "野生酵母发酵需要时间。", false),
            None
        );
    }

    #[test]
    fn body_probe_reuses_the_normalized_text_without_rescanning_plain_paragraphs() {
        let calls = std::cell::Cell::new(0);
        assert!(!has_anchor("<p>SUMMER TRAILS</p>", |text| {
            calls.set(calls.get() + 1);
            assert_eq!(text, "<p>summer trails</p>");
            text.contains("winter")
        }));
        assert_eq!(calls.get(), 1);
        assert!(has_anchor(
            "<p>WIN<strong>TER</strong> TRAILS</p>",
            |text| { text.contains("winter trails") }
        ));
    }
}
