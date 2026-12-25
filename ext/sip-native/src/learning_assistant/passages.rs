//! [INPUT]: 文章原文、关注主题与有效反馈。unicode-segmentation 提供句界。Markdown 与阅读器共用 markdown-rs 的 GFM 语法。
//! [OUTPUT]: 对全文唯一且边界完整的原句，各取一段紧邻的前文和后文。不跨列表、分隔线或标题。与选读共用正文大小上限。核对关注词所在原句。续读和对读用同一规则排除重复原句，保留数值差异。用可见正文区分转载和同名文章。观点对照与它们共用选句。反馈共用原句长度上限。按字面核对偏好和原句共有的短语。中文优先选句首主题。排除推广语和重复句。
//! [POS]: 只读已入库的正文。不同格式在段落层合流。没有可靠原句时保留文章入口。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{feedback_topics::shared_topic, profile::Focus};
use crate::{
    recommend_terms::{cosine_sim, tokenize},
    rss_db::RssArticle,
};
use markdown::mdast::Node;
use unicode_segmentation::UnicodeSegmentation;

pub(super) const MAX_QUOTE_CHARS: usize = 170;
pub(super) const MAX_ARTICLE_BYTES: usize = 800_000;

// 仅用于跨文去重。原文定位仍用整句，不能把 -5% 与 5%、1.2 与 12 混为一谈。
pub(super) fn quote_key(text: &str) -> String {
    let mut key = String::new();
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch.is_alphanumeric() {
            key.extend(ch.to_lowercase());
        } else if matches!(
            ch,
            '.' | '．' | ',' | '，' | '−' | '-' | '－' | '+' | '＋' | '<' | '>' | '≤' | '≥'
        ) && chars.peek().is_some_and(|c| c.is_numeric())
            || matches!(ch, '%' | '％' | '‰') && key.ends_with(char::is_numeric)
        {
            key.push(ch);
        }
    }
    key
}

// 只过滤明确引导跳转或订阅的句首。正文讨论订阅时保留原句。
fn invitation(quote: &str) -> bool {
    let lower = quote.to_ascii_lowercase();
    [
        "subscribe to our ",
        "sign up for our ",
        "keep reading for ",
        "click here to ",
        "点击阅读原文",
        "點擊閱讀原文",
        "扫码关注",
        "掃碼關注",
        "続きを読むには",
    ]
    .iter()
    .any(|prefix| lower.starts_with(prefix))
}

pub(super) fn liked_topic<'a>(
    quote: &'a str,
    id: &str,
    events: &[crate::rss_db::BehaviorEvent],
) -> Option<&'a str> {
    let liked = crate::reading_preferences::effective_events(events)
        .into_iter()
        .filter(|event| {
            event.event_type == "more_like" && event.item_kind == "article" && event.item_id != id
        })
        .map(|event| event.meta_text.as_str());
    shared_topic(quote, liked)
}

#[derive(Default)]
struct Paragraphs {
    // 开篇试读只给前 120 段打分。带主题定位时查完整正文。始终核对是否重句。
    text: String,
    ranges: Vec<std::ops::Range<usize>>,
    // 列表或图注也可能出现同一句。按原句定位时核对所有可见块。
    all_blocks: Option<String>,
}

impl Paragraphs {
    fn add(&mut self, raw: &str, eligible: bool) {
        let start = self.text.len();
        for part in raw.split_whitespace() {
            if self.text.len() > start {
                self.text.push(' ');
            }
            self.text.push_str(part);
        }
        let end = self.text.len();
        if eligible && end > start {
            self.ranges.push(start..end);
        }
        self.text.push('\n');
    }

    fn collect_markdown(&mut self, body: &str) -> Option<()> {
        let mut options = markdown::ParseOptions::gfm();
        options.gfm_strikethrough_single_tilde = false;
        options.constructs.frontmatter = true;
        options.constructs.math_flow = true;
        options.constructs.math_text = true;
        let root = markdown::to_mdast(body, &options).ok()?;
        let mut stack = vec![Some(&root)];
        while let Some(entry) = stack.pop() {
            let Some(node) = entry else {
                self.text.push('\n');
                continue;
            };
            match node {
                Node::Paragraph(_) => {
                    let mut text = String::new();
                    let mut prose = true;
                    let mut inline = vec![node];
                    while let Some(part) = inline.pop() {
                        match part {
                            Node::Text(s) => text.push_str(&s.value),
                            Node::Break(_) => text.push(' '),
                            Node::Paragraph(_)
                            | Node::Link(_)
                            | Node::LinkReference(_)
                            | Node::Emphasis(_)
                            | Node::Strong(_) => {
                                if let Some(children) = part.children() {
                                    inline.extend(children.iter().rev());
                                }
                            }
                            // 代码、公式、删除线和图像在文本视图里有不同的偏移。
                            _ => {
                                prose = false;
                                text.push_str(&part.to_string());
                            }
                        }
                    }
                    self.add(&text, prose);
                }
                Node::Root(_) | Node::Blockquote(_) | Node::List(_) | Node::ListItem(_) => {
                    if !matches!(node, Node::Root(_)) {
                        self.text.push('\n');
                        stack.push(None);
                    }
                    if let Some(children) = node.children() {
                        stack.extend(children.iter().rev().map(Some));
                    }
                }
                Node::Code(_) | Node::Heading(_) | Node::Table(_) => {
                    self.add(&node.to_string(), false)
                }
                _ => self.text.push('\n'),
            }
        }
        Some(())
    }

    fn collect_html(&mut self, html: &str, verify: bool) -> Option<()> {
        let doc = dom_query::Document::from(html);
        if verify {
            self.all_blocks = Some(doc.text().split_whitespace().collect::<Vec<_>>().join(" "));
        }
        let mut previous = None;
        for block in doc.select("p, h1, h2, h3, h4, h5, h6, pre").iter() {
            if verify {
                // 只跨过同一父元素下的空白或注释。列表、分隔线和未收录的正文也会断开邻接。
                let node = block.nodes().first()?;
                let mut prev = node.prev_sibling();
                while let Some(sibling) = prev.as_ref() {
                    if !sibling.is_comment()
                        && !(sibling.is_text() && sibling.text().trim().is_empty())
                    {
                        break;
                    }
                    prev = sibling.prev_sibling();
                }
                if prev.map(|p| p.id) != previous {
                    self.text.push('\n');
                }
                previous = Some(node.id);
            }
            let prose = block.is("p")
                && block
                    .select("script, style, code, math, svg, img, del, br")
                    .is_empty();
            self.add(&block.text(), prose);
        }
        Some(())
    }

    fn repeated(&self, quote: &str) -> bool {
        self.text.find(quote) != self.text.rfind(quote)
            || self
                .all_blocks
                .as_ref()
                .is_some_and(|all| all.find(quote) != all.rfind(quote))
    }

    fn choose(&self, title: &str, topics: &str) -> Option<String> {
        self.best_sentence(title, topics, false, |_| false)
    }

    fn best_sentence(
        &self,
        title: &str,
        topics: &str,
        require_topic: bool,
        liked: impl Fn(&str) -> bool,
    ) -> Option<String> {
        let title_terms = tokenize(title);
        let mut best = None;
        let mut best_score = -1.0;
        for (index, range) in self.ranges.iter().enumerate() {
            if !require_topic && index >= 120 {
                break;
            }
            let paragraph = &self.text[range.clone()];
            let text = if require_topic {
                paragraph
            } else {
                let limit = paragraph
                    .char_indices()
                    .nth(1500)
                    .map_or(paragraph.len(), |(n, _)| n);
                &paragraph[..limit]
            };
            let mut start = 0;
            for (offset, fragment) in text.split_sentence_bound_indices() {
                let end = offset + fragment.len();
                let quote = text[start..end].trim();
                // 英文称谓后的大写姓氏不另起一句。
                if matches!(
                    quote.split_whitespace().next_back(),
                    Some("Dr." | "Prof." | "Mr." | "Ms." | "Mrs." | "Sr." | "Jr.")
                ) {
                    continue;
                }
                start = end;
                let inner =
                    quote.trim_end_matches(['”', '’', '"', '\'', '」', '』', '）', ')', '»']);
                if !(18..=MAX_QUOTE_CHARS)
                    .contains(&quote.chars().take(MAX_QUOTE_CHARS + 1).count())
                    || !inner.ends_with(['。', '！', '？', '.', '?', '!'])
                    || quote == title
                    || quote.contains("://")
                    || invitation(quote)
                {
                    continue;
                }
                let matched = !topics.is_empty()
                    && super::profile::matching_topic(topics, "", None, quote).is_some();
                if require_topic && !matched && !liked(quote) {
                    continue;
                }
                let terms = tokenize(quote);
                let similarity = cosine_sim(&title_terms, &terms);
                // 目录标签常与标题高度相似。按新词占比给相似度加权，兼顾简短的结论。
                let added = terms
                    .keys()
                    .filter(|key| !title_terms.contains_key(*key))
                    .count();
                let context = added as f64 / terms.len().max(1) as f64;
                // 内容接近时从靠前的解释读起，少把文末的延伸阅读当作结论。
                let lead = 0.1 / (1.0 + index as f64 / 10.0);
                let score = (similarity + 0.25) * context + lead + if matched { 1.0 } else { 0.0 };
                if score <= best_score || self.repeated(quote) {
                    continue;
                }
                best = Some(quote.to_string());
                best_score = score;
            }
        }
        best
    }
}

fn parse_article(article: &RssArticle, verify: bool) -> Option<Paragraphs> {
    let body = article.content_html.as_deref()?;
    if body.is_empty() || body.len() > MAX_ARTICLE_BYTES {
        return None;
    }
    let mut paragraphs = Paragraphs::default();
    if article.origin == "obsidian" {
        paragraphs.collect_markdown(body)?;
    } else {
        paragraphs.collect_html(body, verify)?;
    }
    Some(paragraphs)
}

pub(super) fn starting_quote(article: &RssArticle, topics: &str) -> Option<String> {
    parse_article(article, false)?.choose(&article.title, topics)
}

// 只有正文里的完整句子可以给推荐加分。没有邻句的独立短文也能定位。
pub(super) fn topical_quote(article: &RssArticle, focus: Focus<'_>, avoid: bool) -> Option<String> {
    unseen_quote(article, focus, avoid, &[])
}

pub(super) fn unseen_quote(
    article: &RssArticle,
    focus: Focus<'_>,
    avoid: bool,
    previous: &[&str],
) -> Option<String> {
    let body = article.content_html.as_deref()?;
    if body.len() > MAX_ARTICLE_BYTES || !focus.might_match(body, avoid) {
        return None;
    }
    let paragraphs = parse_article(article, true)?;
    if previous.iter().any(|q| paragraphs.text.contains(q)) {
        return None;
    }
    paragraphs.best_sentence(&article.title, focus.topics(avoid), true, |quote| {
        focus
            .feedback
            .is_some_and(|f| f.matches(&article.id, quote, avoid).is_some())
    })
}

// 每侧只取紧邻的一句。保留划线所在句的余文，不把太长的句子截成半个论据。
fn neighbor(fragment: &str, before: bool) -> String {
    let mut pieces = fragment
        .split_sentence_bounds()
        .map(str::trim)
        .filter(|s| s.chars().any(char::is_alphanumeric));
    let nearest = if before { pieces.last() } else { pieces.next() };
    nearest
        .filter(|s| s.chars().nth(260).is_none() && !s.contains("://") && !invitation(s))
        .unwrap_or_default()
        .to_owned()
}

pub(super) fn context(article: &RssArticle, quote: &str) -> Option<super::SourceContext> {
    let needle = quote.split_whitespace().collect::<Vec<_>>().join(" ");
    if needle
        .chars()
        .filter(|c| c.is_alphanumeric())
        .take(6)
        .count()
        < 6
    {
        return None;
    }
    let paragraphs = parse_article(article, true)?;
    if paragraphs.repeated(&needle) {
        return None;
    }
    let Paragraphs { text, ranges, .. } = paragraphs;
    let start = text.find(&needle)?;
    let end = start + needle.len();
    let index = ranges.partition_point(|r| r.end <= start);
    let current = ranges.get(index)?;
    if start < current.start || end > current.end {
        return None;
    }
    // 旧划线中的 60% 在 160% 中也能命中，原句首尾必须仍是完整词界。
    let paragraph = &text[current.clone()];
    let boundaries = paragraph
        .split_word_bound_indices()
        .map(|(i, _)| current.start + i);
    if !boundaries.clone().any(|i| i == start)
        || (end != current.end && !boundaries.into_iter().any(|i| i == end))
    {
        return None;
    }
    if needle.starts_with(char::is_numeric)
        && text[current.start..start].ends_with(['.', '．', '-', '−', '－', '+', '＋'])
    {
        return None;
    }
    // 每段只追加一个换行。跨标题、代码块或其他非正文时停下。
    let left = index
        .checked_sub(1)
        .and_then(|i| ranges.get(i))
        .filter(|r| r.end + 1 == current.start)
        .map_or(current.start, |r| r.start);
    let right = ranges
        .get(index + 1)
        .filter(|r| current.end + 1 == r.start)
        .map_or(current.end, |r| r.end);
    let before = neighbor(&text[left..start], true);
    let after = neighbor(&text[end..right], false);
    (!before.is_empty() || !after.is_empty()).then_some(super::SourceContext { before, after })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_sentence_ignores_presentation_but_preserves_quantities() {
        assert_eq!(
            quote_key("Coastal wetlands."),
            quote_key("COASTAL wetlands！")
        );
        for other in ["变化为 5%", "变化为 +5%", "变化为 -5"] {
            assert_ne!(quote_key("变化为 -5%"), quote_key(other));
        }
        assert_ne!(quote_key("达到 1.2 倍"), quote_key("达到 12 倍"));
    }

    #[test]
    fn focus_requires_a_unique_sentence_in_readable_text() {
        let find = |origin: &str, body: &str| {
            topical_quote(
                &RssArticle {
                    origin: origin.into(),
                    content_html: Some(body.to_owned()),
                    ..Default::default()
                },
                ("- rain garden", "").into(),
                false,
            )
        };
        let target = "One small rain garden can keep the path dry.";
        for (origin, body) in [
            (
                "obsidian",
                "One small **rain** [garden](https://example.org) can keep the path dry.",
            ),
            (
                "personal",
                "<p>One small <em>rain</em> garden can keep the path dry.</p>",
            ),
        ] {
            assert_eq!(find(origin, body).as_deref(), Some(target));
        }
        let deep = format!(
            "{}{}{}",
            "The next week, the class came back.\n\n".repeat(205),
            "They wrote a report. ".repeat(120),
            target
        );
        assert_eq!(find("obsidian", &deep).as_deref(), Some(target));
        let copy = format!("<p>{target}</p><ul><li>{target}</li></ul>");
        assert!(find("personal", &copy).is_none());
        assert!(
            find(
                "obsidian",
                "    One small rain garden can keep the path dry."
            )
            .is_none()
        );
        assert!(
            find(
                "personal",
                "<p>Close the <a title='rain garden'>door to the studio</a> before leaving.</p>"
            )
            .is_none()
        );
        assert!(find("obsidian", "Two new rain gardeners arrived this morning.").is_none());
    }

    #[test]
    fn neighbors_respect_prose_boundaries_and_ambiguous_matches() {
        let quote = "60% of respondents agreed.";
        for (origin, body) in [
            (
                "personal",
                "<p>Results. We asked 200.</p><p><b>60%</b> of respondents agreed.</p><p>Only 100 replied. End.</p>",
            ),
            (
                "obsidian",
                "Results. We asked 200.\n\n**60%** of respondents agreed.\n\nOnly 100 replied. End.",
            ),
        ] {
            let mut article = RssArticle {
                origin: origin.into(),
                content_html: Some(body.into()),
                ..Default::default()
            };
            let context = context(&article, quote).unwrap();
            assert_eq!(context.before, "We asked 200.");
            assert_eq!(context.after, "Only 100 replied.");
            article.content_html = Some(format!("{body}\n\n{body}"));
            assert!(super::context(&article, quote).is_none());
        }
        let mut article = RssArticle {
            origin: "obsidian".into(),
            ..Default::default()
        };
        article.content_html = Some(format!(
            "跳过这一段。\n\n## 调查\n\n{quote}\n\n~~~\ncode\n~~~\n\n另一个话题。"
        ));
        assert!(context(&article, quote).is_none());
        article.content_html = Some(format!(
            "{}原有三组。{}后来减少到两组。",
            "开头段落。\n\n".repeat(140),
            "测试只持续三周。"
        ));
        let c = context(&article, "测试只持续三周。").unwrap();
        assert_eq!(c.before, "原有三组。");
        assert_eq!(c.after, "后来减少到两组。");
        article.content_html = Some(format!("{}\n\n{quote}", "长".repeat(261)));
        assert!(context(&article, quote).is_none());
        article.content_html = Some(format!("{}{}", "长".repeat(MAX_ARTICLE_BYTES / 3), quote));
        assert!(context(&article, quote).is_none());
    }

    #[test]
    fn context_rejects_changed_numbers_words_and_skipped_blocks() {
        let quote = "60% of respondents agreed.";
        let html = |body: &str, needle: &str| {
            context(
                &RssArticle {
                    origin: "personal".into(),
                    content_html: Some(body.to_owned()),
                    ..Default::default()
                },
                needle,
            )
        };
        for separator in [
            "<hr>",
            "<ul><li>Later, 80 students.</li></ul>",
            "Later, 80 students.",
            "<div>New study</div>",
        ] {
            let body = format!(
                "<p>First, 400 retirees.</p>{separator}<p>{quote}</p>{separator}<p>Another study.</p>"
            );
            assert!(html(&body, quote).is_none(), "{separator}");
        }
        for prefix in ["1", "0.", "−", "+", "−1", "."] {
            assert!(
                html(
                    &format!("<p>First survey.</p><p>{prefix}{quote}</p>"),
                    quote
                )
                .is_none()
            );
        }
        assert!(html("<p>Read the notebook again.</p>", "Read the note").is_none());
        assert!(
            html(
                "<p>Retesting changed our results.</p>",
                "testing changed our results."
            )
            .is_none()
        );
        assert!(
            html(
                &format!("<p>First survey.</p><p>{quote}</p><ul><li>{quote}</li></ul>"),
                quote
            )
            .is_none()
        );
        let safe = html(
            &format!("<p>Earlier.</p>  <!--note-->\n<p>{quote}</p>"),
            quote,
        )
        .unwrap();
        assert_eq!(safe.before, "Earlier.");
        for separator in [
            "---",
            "- 另一项调查",
            "> 另一项调查",
            "![另一项调查](book.png)",
        ] {
            let md = RssArticle {
                origin: "obsidian".into(),
                content_html: Some(format!(
                    "First survey.\n\n{separator}\n\n{quote}\n\n{separator}\n\nLast survey."
                )),
                ..Default::default()
            };
            assert!(context(&md, quote).is_none(), "{separator}");
        }
    }

    fn select(body: &str, markdown: bool, topic: &str) -> Option<String> {
        let article = RssArticle {
            origin: if markdown { "obsidian" } else { "personal" }.to_string(),
            content_html: Some(body.to_string()),
            title: "湿地笔记".to_string(),
            ..Default::default()
        };
        starting_quote(&article, topic)
    }

    #[test]
    fn shared_topic_uses_exact_words_and_never_joins_separate_feedback() {
        let topic = |quote| {
            shared_topic(
                quote,
                [
                    "Coastal wetlands are expanding.",
                    "Wild yeast improves the flavor.",
                    "保护河流湿地的措施还需要检验。",
                ]
                .into_iter(),
            )
        };
        assert_eq!(
            topic("These coastal wetlands are home to migrating birds."),
            Some("coastal wetlands")
        );
        assert_eq!(topic("Dough can capture wild yeast."), Some("wild yeast"));
        assert_eq!(topic("河流湿地能调节水位。"), Some("河流湿地"));
        assert_eq!(topic("A mild yeast infection."), None);
        assert_eq!(topic("The coastal area includes small wetlands."), None);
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
    fn prioritize_the_leading_subject_over_a_longer_chinese_modifier() {
        assert_eq!(
            shared_topic(
                "沿海湿地的消失会影响候鸟迁徙时的停留时间。",
                ["候鸟迁徙时，需要沿海湿地提供食物与过夜的栖息地。"].into_iter()
            ),
            Some("沿海湿地")
        );
        assert_eq!(
            shared_topic(
                "野生酵母发酵的速度取决于面团温度和面粉中的糖分。",
                ["制作酸面团时，野生酵母会利用面粉中的糖分让面团膨胀。"].into_iter()
            ),
            Some("野生酵母")
        );
    }

    #[test]
    fn prefer_a_concrete_claim_over_a_label_or_invitation() {
        for (title, topic, label, invite, claim) in [
            (
                "River Monitoring API",
                "- River Monitoring",
                "The main interface for the River Monitoring API.",
                "Subscribe to our River Monitoring API newsletter for the latest updates and sample projects.",
                "The River Monitoring API cannot distinguish a broken sensor from a river that has stopped flowing.",
            ),
            (
                "长江湿地的生态监测与保护",
                "- 长江湿地",
                "长江湿地的生态监测与保护，系列文章目录。",
                "点击阅读原文，了解长江湿地保护研究的新进展。",
                "过去五年，长江湿地的水鸟数量增加了三成，但越冬的种类几乎没有变化。",
            ),
        ] {
            for markdown in [true, false] {
                let mut p = Paragraphs::default();
                if markdown {
                    p.collect_markdown(&format!("**{label}**\n\n{invite}\n\n{claim}"))
                        .unwrap();
                } else {
                    p.collect_html(
                        &format!("<p>{invite}</p><p>{label}</p><p>{claim}</p>"),
                        false,
                    )
                    .unwrap();
                }
                assert_eq!(p.choose(title, topic).as_deref(), Some(claim));
                assert_eq!(p.choose(title, "").as_deref(), Some(claim));
            }
        }
    }

    #[test]
    fn prefer_the_explanation_to_a_trailing_reference_without_burying_late_topics() {
        let first =
            "A river gauge cannot determine whether the sensor is blocked by a fallen tree.";
        let reference = "Another example is available in the river gauge installation manual.";
        let topic = "Flood alarms help park staff decide when to close a crossing.";
        let mut p = Paragraphs::default();
        p.add(first, true);
        for _ in 0..65 {
            p.add("We returned to the river on foot.", true);
        }
        p.add(reference, true);
        p.add(topic, true);
        assert_eq!(p.choose("River gauge", "").as_deref(), Some(first));
        assert_eq!(
            p.choose("River gauge", "- Flood alarms").as_deref(),
            Some(topic)
        );
    }

    #[test]
    fn skip_empty_promotions_but_keep_reading_about_subscriptions() {
        let p = "Subscribe to our free bulletin for daily field notes.";
        assert_eq!(select(p, true, "- field notes"), None);
        let quote = "Researchers subscribe to field notes to compare findings across sites.";
        assert_eq!(select(quote, true, "").as_deref(), Some(quote));
    }

    #[test]
    fn markdown_skips_non_prose_and_returns_displayed_link_text() {
        let expected = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let body = "# 河流生态需要观察和讨论，标题不能当作正文选句。\n\n```js\n河流生态写在代码片段里，不应该用这句话给读者出题。\n```\n\n第一组在上游观察了八周。他们把调查方法写成了图解。\n\n> **河流生态**的变化，能从[沿岸水鸟](https://example.org/birds)的种类与数量中看出来。";
        assert_eq!(select(body, true, "- 河流生态").as_deref(), Some(expected));
        let repeated = format!("{body}\n\n{expected}");
        assert_ne!(
            select(&repeated, true, "- 河流生态").as_deref(),
            Some(expected)
        );
        assert!(
            select(
                "```\n只写在代码段中的话不能被选为新的试读原文。\n```",
                true,
                ""
            )
            .is_none()
        );
    }

    #[test]
    fn html_and_markdown_keep_inline_emphasis_in_context() {
        let sentence = "Retrieval practice beats repeated reading.";
        let html = "<p>We recorded three groups in May. <em>Retrieval practice</em> beats repeated reading.</p>";
        let md = "We recorded three groups in May. **Retrieval practice** beats repeated reading.";
        for (body, markdown) in [(html, false), (md, true)] {
            assert_eq!(
                select(body, markdown, "- retrieval practice").as_deref(),
                Some(sentence)
            );
        }
        let inline = "<p>记录<em>河流生态</em>的变化，能帮我们核对沿岸水鸟的数量与种类。</p>";
        assert_eq!(
            select(inline, false, "- 河流生态").as_deref(),
            Some("记录河流生态的变化，能帮我们核对沿岸水鸟的数量与种类。")
        );
        assert_eq!(select("<p>图 2</p>", false, ""), None);
    }

    #[test]
    fn quote_keeps_closing_marks_and_does_not_break_at_titles_or_decimals() {
        for sentence in [
            "The discussion with Dr. Cole lasted for three weeks.",
            "We compared the U.S. data with observations abroad.",
            "The share of returning readers reached 32.7% last year.",
            "他说：“这次测量记录了过去三十年里最高的水位。”",
            "「A precise observation makes a better reading note.」",
        ] {
            assert_eq!(select(sentence, true, "").as_deref(), Some(sentence));
            let html = format!("<p>{sentence}</p>");
            assert_eq!(select(&html, false, "").as_deref(), Some(sentence));
        }
    }

    #[test]
    fn repeated_passages_after_the_scoring_limit_are_not_jump_targets() {
        let repeat = "沿着小径走到底，能看见浅滩上还有许多水鸟。";
        let text = format!("{repeat}\n\n{}{repeat}", "一段。\n\n".repeat(125));
        assert_eq!(select(&text, true, ""), None);
        assert_eq!(
            select(&format!("<p>{repeat}</p><p>{repeat}</p>"), false, ""),
            None
        );
    }

    #[test]
    fn html_prefers_a_unique_sentence_about_the_readers_interest() {
        let target = "河流生态的变化，能从沿岸水鸟的种类与数量中看出来。";
        let repeat = "沿着小径走到底，能看见浅滩上还有许多水鸟。";
        let html = format!(
            "<p>{repeat}</p><p>{repeat}</p><p>清晨的雾气散开后，对岸的芦苇露出了轮廓。{target}</p>"
        );
        assert_eq!(select(&html, false, "- 河流生态").as_deref(), Some(target));
    }
}
