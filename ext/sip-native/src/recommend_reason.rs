//! [INPUT]: 候选的阅读状态、主题分数、来源和读者的收藏与反馈。
//! [OUTPUT]: 分开保存推荐原因和原始书名。中文说明供旧客户端和模型使用。
//! [POS]: 排序完成后，只解释本次推荐。保留发现目录自带的试读说明。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Candidate, RecommendedItem, cosine_sim};
use crate::reading_profile::{ReadingProfile, TopicMatch};

impl RecommendedItem {
    fn explain(&mut self, code: &str, tag: &str, detail: impl Into<String>) {
        self.reason_code = Some(code.into());
        self.reason_tag = tag.into();
        self.reason_detail = detail.into();
    }
}

impl Candidate {
    pub(super) fn explain(
        &mut self,
        profile: &ReadingProfile,
        topic: &TopicMatch<'_>,
        matches_recent: bool,
        fresh: bool,
    ) {
        let item = &mut self.item;
        if topic.liked {
            item.explain(
                "liked",
                "你想多看的主题",
                "与你选过「多看这类」的内容主题相近",
            );
        } else if let Some(title) = topic.saved_title {
            let title = title.chars().take(52).collect::<String>();
            item.explain(
                "related_saved",
                "延伸阅读",
                format!("与你收藏的《{title}》主题相近"),
            );
            item.reason_subject = Some(title);
        } else if topic.memory >= 0.14 {
            item.explain("interest", "关注领域", "与阅读记忆中列出的关注领域相符");
        } else if item.is_external {
            return;
        } else if item.kind == "book" && item.progress > 0.01 {
            item.explain(
                "resume_book",
                "继续阅读",
                format!("上次读到 {:.0}%，可从原处继续", item.progress * 100.),
            );
        } else if item.kind == "book" {
            item.explain("shelf", "来自书架", "从书架中尚未读完的书里选出");
        } else if let Some((title, _)) = profile
            .reading_book_titles
            .iter()
            .find(|(_, terms)| cosine_sim(&self.tokens, terms) >= 0.16)
        {
            item.explain(
                "related_book",
                "在读延伸",
                format!("与你在读的《{title}》主题相近"),
            );
            item.reason_subject = Some(title.clone());
        } else if profile.source_has_hl.contains(&item.source_id) {
            item.explain(
                "highlighted",
                "曾有划线",
                format!("你曾在「{}」的文章中划线", item.source_name),
            );
        } else if matches_recent {
            item.explain("recent_topic", "话题相近", "与近期阅读记录中的主题相近");
        } else if self.has_transcript {
            item.explain("transcript", "已有字幕", "播放时可对照字幕阅读");
        } else if item.has_rewrite {
            item.explain("guide", "附有精读", "可打开精读查看要点");
        } else if item.kind == "media" {
            let (code, tag) = if item.progress > 0. {
                ("resume_media", "继续播放")
            } else {
                ("unplayed", "尚未播放")
            };
            item.explain(code, tag, item.source_name.clone());
        } else {
            let (code, tag) = if fresh {
                ("fresh", "最近更新")
            } else {
                ("unread", "未读文章")
            };
            item.explain(code, tag, format!("来自「{}」的未读文章", item.source_name));
        }
    }
}
