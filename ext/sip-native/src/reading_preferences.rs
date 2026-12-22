/**
 * [INPUT]: rss_db::BehaviorEvent 提供本机操作、毫秒时间与行号。设置页提供阅读记忆 Markdown。
 * [OUTPUT]: 归并同一内容的最新选择。区分主题和来源。按层级分离关注、降权与写作偏好。统一发布时间单位。
 * [POS]: 订阅流、跨媒体推荐和今日细品在各自评分前共用偏好语义。此层不读库、不发请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::rss_db::BehaviorEvent;
use std::collections::{HashMap, HashSet};

pub(crate) const SOURCE_MUTE_MS: i64 = 72 * 3_600_000;

pub(crate) fn normalize_ts_ms(ts: i64) -> i64 {
    if (1..10_000_000_000).contains(&ts) {
        ts * 1000
    } else {
        ts
    }
}

pub(crate) fn is_source_mute(ev: &BehaviorEvent) -> bool {
    ev.event_type == "not_interested" && ev.value >= 2.0
}

/// 同一毫秒按 SQLite 行号决定先后。显式操作只取最后一次。
/// 暂时降低来源权重独立于内容喜好。切走窗口也会记一次 skip，不能据此推断反感。
pub(crate) fn effective_events(events: &[BehaviorEvent]) -> Vec<&BehaviorEvent> {
    let mut ordered: Vec<_> = events.iter().filter(|e| !e.item_id.is_empty()).collect();
    ordered.sort_unstable_by_key(|e| std::cmp::Reverse((e.created_at, e.id)));
    let mut choices = HashMap::new();
    let mut sources = HashSet::new();
    let mut implicit = HashSet::new();
    ordered.retain(|ev| {
        let key = (ev.item_kind.as_str(), ev.item_id.as_str());
        match ev.event_type.as_str() {
            "skip" => false,
            "not_interested" if is_source_mute(ev) => {
                !ev.source_id.is_empty() && sources.insert(ev.source_id.as_str())
            }
            "not_interested" | "more_like" => {
                if let std::collections::hash_map::Entry::Vacant(entry) = choices.entry(key) {
                    entry.insert(ev.event_type == "not_interested");
                    true
                } else {
                    false
                }
            }
            // 反复打开同一篇、来回切换或重复上报不能单独占满兴趣画像。
            _ => implicit.insert((key, ev.event_type.as_str(), ev.created_at / 86_400_000)),
        }
    });
    ordered.retain(|ev| {
        ev.event_type == "not_interested"
            || choices.get(&(ev.item_kind.as_str(), ev.item_id.as_str())) != Some(&true)
    });
    ordered
}

#[derive(Clone, Copy, PartialEq)]
enum Section {
    Interest,
    Avoid,
    Style,
}

fn section(heading: &str, inherited: Section) -> Section {
    let text = heading.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|word| text.contains(word));
    let exact = text.trim_matches('#').trim();
    let style_word = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| matches!(word, "tone" | "style"));
    if has(&[
        "不想看",
        "不关注",
        "不關注",
        "show less",
        "see less",
        "read less",
        "less of",
        "興味がない",
        "読みたくない",
        "減らしたい",
        "少なく表示",
        "不感兴趣",
        "不感興趣",
        "少看",
        "降权",
        "降權",
        "排除",
        "屏蔽",
        "避开",
        "避開",
        "avoid",
        "exclude",
        "mute",
        "not interested",
        "見たくない",
        "興味なし",
    ]) {
        Section::Avoid
    } else if style_word
        || matches!(exact, "风格" | "風格")
        || has(&[
            "回答风格",
            "写作风格",
            "寫作風格",
            "回复风格",
            "回覆風格",
            "语言偏好",
            "語言偏好",
            "术语偏好",
            "術語偏好",
            "スタイル",
            "語彙",
            "口調",
            "回答風格",
            "伴读",
            "伴讀",
            "翻译",
            "翻譯",
            "生词",
            "生詞",
            "口吻",
            "translat",
            "vocab",
            "翻訳",
            "回答形式",
        ])
    {
        Section::Style
    } else if has(&[
        "关注领域",
        "關注領域",
        "多看",
        "interest",
        "興味のある",
        "感兴趣",
        "感興趣",
        "兴趣领域",
        "興趣領域",
        "show more",
        "see more",
        "read more",
        "more of",
        "興味がある",
        "もっと見たい",
        "もっと読みたい",
    ]) {
        Section::Interest
    } else {
        inherited
    }
}

/// 标题、注释、写作及翻译偏好不参与选文。子目录继承所属段落，直到同级标题。
pub(crate) fn memory_sections(markdown: &str) -> (String, String) {
    let (mut pos, mut neg) = (String::new(), String::new());
    let mut headings = [Section::Interest; 7];
    let mut depth = 0;
    let mut in_comment = false;
    for raw in markdown.lines() {
        // 一行可包含多段注释。跨行注释中的标题不改变当前层级。
        let mut visible = String::new();
        let mut tail = raw;
        loop {
            if in_comment {
                let Some((_, rest)) = tail.split_once("-->") else {
                    break;
                };
                tail = rest;
                in_comment = false;
            } else if let Some((prefix, rest)) = tail.split_once("<!--") {
                visible.push_str(prefix);
                tail = rest;
                in_comment = true;
            } else {
                visible.push_str(tail);
                break;
            }
        }
        let line = visible.trim();
        let level = line.bytes().take_while(|&c| c == b'#').count();
        if (1..=6).contains(&level) {
            let parent = if level == 1 {
                Section::Interest
            } else {
                headings[depth.min(level - 1)]
            };
            if level > depth + 1 {
                headings[depth + 1..level].fill(parent);
            }
            depth = level;
            headings[depth] = if level == 1
                && (line.contains("阅读与伴读记忆") || line.contains("閱讀與伴讀記憶"))
            {
                Section::Interest
            } else {
                section(line, parent)
            };
            continue;
        }
        if line.is_empty() || line == "- 暂未限定细分领域，优先高质量深度内容" {
            continue;
        }
        let buf = match headings[depth] {
            Section::Interest => &mut pos,
            Section::Avoid => &mut neg,
            Section::Style => continue,
        };
        buf.push_str(line);
        buf.push('\n');
    }
    (pos, neg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(id: i64, kind: &str, value: f64) -> BehaviorEvent {
        BehaviorEvent {
            id,
            created_at: 1000,
            event_type: kind.into(),
            value,
            item_kind: "article".into(),
            item_id: "story".into(),
            source_id: "publisher".into(),
            meta_text: "电池".into(),
        }
    }

    #[test]
    fn nested_topics_inherit_avoidance_but_not_the_document_title() {
        let (pos, neg) = memory_sections(
            "# 我的阅读与伴读记忆（MEMORY.md）\n海洋地理\n# 不想看\n## 示例\n推广营销\n# 翻译\n## 示例\n保留英文",
        );
        assert_eq!(pos.trim(), "海洋地理");
        assert_eq!(neg.trim(), "推广营销");
    }

    #[test]
    fn local_preferences_separate_multilingual_sections_and_inline_comments() {
        let (pos, neg) = memory_sections(
            "# 読みたくない\n投資勧誘\n## Example\n転売\n# 興趣領域\n## 编程语言\nRust\n### Lifestyle\n陶艺<!-- 示例 -->茶道\n咖啡<!--\n## 回答风格\n不输出\n-->书法\n## Vocabulary\nEnglish\n# See less\nPromotion\n## Show more\nOcean",
        );
        assert_eq!(pos.trim(), "Rust\n陶艺茶道\n咖啡\n书法\nOcean");
        assert_eq!(neg.trim(), "投資勧誘\n転売\nPromotion");
    }

    #[test]
    fn latest_explicit_preference_wins_even_in_same_millisecond() {
        let mut events = vec![
            event(1, "more_like", 1.),
            event(4, "open", 1.),
            event(3, "not_interested", 1.),
            event(2, "more_like", 1.),
        ];
        assert_eq!(
            effective_events(&events)
                .iter()
                .map(|e| e.id)
                .collect::<Vec<_>>(),
            [3]
        );
        events.push(event(5, "more_like", 1.));
        events.push(event(6, "open", 1.));
        assert_eq!(
            effective_events(&events)
                .iter()
                .map(|e| e.id)
                .collect::<Vec<_>>(),
            [6, 5]
        );
    }

    #[test]
    fn item_kinds_and_explicit_source_choice_are_independent() {
        let mut book = event(4, "more_like", 1.);
        book.item_kind = "book".into();
        let events = [
            event(1, "not_interested", 1.),
            event(2, "not_interested", 2.),
            event(3, "skip", 2.),
            book,
        ];
        let effective = effective_events(&events);
        assert_eq!(
            effective.iter().map(|e| e.id).collect::<Vec<_>>(),
            [4, 2, 1]
        );
        assert!(is_source_mute(effective[1]));
        assert!(!is_source_mute(effective[2]));
    }

    #[test]
    fn keep_nested_topics_out_of_translation_and_avoid_sections() {
        let md = "# 我的阅读与伴读记忆\n## 关注领域\n- 光学\n## 降權方向\n### 具体例子\n- 加密货币\n## Answer style\n### Examples\nRust\n## Interests\n- 音乐\n<!--\n数学\n-->";
        assert_eq!(
            memory_sections(md),
            ("- 光学\n- 音乐\n".into(), "- 加密货币\n".into())
        );
    }

    #[test]
    fn seconds_and_milliseconds_use_one_clock() {
        assert_eq!(
            normalize_ts_ms(1_800_000_000),
            normalize_ts_ms(1_800_000_000_000)
        );
        assert_eq!(normalize_ts_ms(0), 0);
    }
}
