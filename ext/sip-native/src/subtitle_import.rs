/**
 * [INPUT]: 用户选择的字幕文件文本（SRT、WebVTT、LRC、Podcasting 2.0 JSON）。依赖 subcast_core::transcript 的解析与清理。
 * [OUTPUT]: parse_subtitle 把文本转成按时间排序的字幕段并判断语言；import 用它替换单集字幕。
 * [POS]: 字幕面板「导入字幕」的后端。写入走 ops::save_transcript_direct，旧字幕由 transcript_history 留作上一版，派生的翻译与总结随新字幕失效。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{Result, anyhow, ensure};
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;
use subcast_core::{model::Segment, ops, transcript};

/// 单个字幕文件的上限：长访谈的 SRT 通常不过几百 KB。
pub const MAX_BYTES: usize = 8 * 1024 * 1024;

/// 解析字幕文件文本，返回字幕段与语言代码（zh / en / ja / ko / auto）。
pub fn parse_subtitle(raw: &str) -> Result<(Vec<Segment>, String)> {
    let body = raw.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = body.trim();
    ensure!(!trimmed.is_empty(), "字幕文件是空的");
    let mut segments = if trimmed.starts_with('{') {
        transcript::parse_podcast_json(trimmed)
    } else if trimmed.contains("-->") {
        transcript::parse_cues(&normalize_cue_blocks(trimmed))
    } else {
        parse_lrc(trimmed)
    };
    ensure!(
        !segments.is_empty(),
        "没有读到带时间轴的字幕。支持 SRT、VTT、LRC 和 Podcasting 2.0 JSON"
    );
    segments.sort_by(|a, b| a.start.partial_cmp(&b.start).unwrap_or(std::cmp::Ordering::Equal));
    let segments = transcript::clean(segments);
    ensure!(!segments.is_empty(), "字幕里没有可显示的文字");
    let language = detect_language(&segments);
    Ok((segments, language))
}

/// 有的 SRT 在字幕块之间多空几行或空格行，统一成单个空行，便于按块切分。
fn normalize_cue_blocks(body: &str) -> String {
    static BLANKS: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\n[ \t]*\n(?:[ \t]*\n)*").unwrap());
    BLANKS.replace_all(body, "\n\n").into_owned()
}

/// LRC：`[mm:ss.xx]歌词`，一行可带多个时间标签；每句持续到下一句开始。
fn parse_lrc(body: &str) -> Vec<Segment> {
    static STAMP: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]").unwrap());
    let mut lines: Vec<(f64, String)> = Vec::new();
    for line in body.lines() {
        let stamps: Vec<f64> = STAMP
            .captures_iter(line)
            .filter_map(|c| {
                let m: f64 = c.get(1)?.as_str().parse().ok()?;
                let s: f64 = c.get(2)?.as_str().replace(':', ".").parse().ok()?;
                Some(m * 60.0 + s)
            })
            .collect();
        if stamps.is_empty() {
            continue;
        }
        let text = STAMP.replace_all(line, "").trim().to_string();
        if text.is_empty() {
            continue;
        }
        for t in stamps {
            lines.push((t, text.clone()));
        }
    }
    lines.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let mut out = Vec::with_capacity(lines.len());
    for (i, (start, text)) in lines.iter().enumerate() {
        let next = lines.get(i + 1).map(|n| n.0).unwrap_or(start + 5.0);
        let end = if next > *start { next.min(start + 30.0) } else { start + 2.0 };
        out.push(Segment { start: *start, end, text: text.clone(), words: None, speaker: None });
    }
    out
}

fn detect_language(segments: &[Segment]) -> String {
    let sample: String = segments.iter().take(30).map(|s| s.text.as_str()).collect::<Vec<_>>().join(" ");
    let (mut cjk, mut ja, mut ko, mut latin) = (0usize, 0usize, 0usize, 0usize);
    for c in sample.chars() {
        if ('\u{3040}'..='\u{30ff}').contains(&c) {
            ja += 1;
        } else if ('\u{ac00}'..='\u{d7af}').contains(&c) {
            ko += 1;
        } else if ('\u{4e00}'..='\u{9fff}').contains(&c) {
            cjk += 1;
        } else if c.is_ascii_alphabetic() {
            latin += 1;
        }
    }
    let lang = if ja >= 4 {
        "ja"
    } else if ko >= 4 {
        "ko"
    } else if cjk >= 6 && cjk * 3 >= latin {
        "zh"
    } else if latin >= 20 {
        "en"
    } else if cjk > 0 {
        "zh"
    } else {
        "auto"
    };
    lang.to_string()
}

/// `/media/transcription/import`：{ id, text, filename? } → 新的单集详情。
pub fn import(state: &SipState, payload: &Value) -> Result<Value> {
    let raw_id = payload["id"].as_str().ok_or_else(|| anyhow!("请先打开节目"))?;
    let text = payload["text"].as_str().ok_or_else(|| anyhow!("缺少字幕内容"))?;
    ensure!(text.len() <= MAX_BYTES, "字幕文件太大（超过 8 MB）");
    let id = crate::media::resolve_episode_id(state, raw_id)?;
    let (segments, language) = parse_subtitle(text)?;
    let _guard = crate::transcription::Job::start(&id)?;
    if state.list_tasks().iter().any(|t| t.id == format!("translate:{id}") && !t.done) {
        return Err(anyhow!("请等字幕翻译完成后再导入"));
    }
    ops::save_transcript_direct(&state.subcast, &id, "import", &language, segments)?;
    if let Some(name) = payload["filename"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        let meta = serde_json::json!({ "source": "import", "file": name }).to_string();
        subcast_core::db::set_blob(&state.subcast.db.lock(), &id, "asr-meta", &meta)?;
    }
    crate::media::get_episode_detail(state, &id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_srt_with_bom_crlf_and_extra_blank_lines() {
        let srt = "\u{feff}1\r\n00:00:01,000 --> 00:00:03,500\r\n刘一命宫飞权\r\n\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,000\r\n落在大运财帛宫\r\n第二行\r\n";
        let (segs, lang) = parse_subtitle(srt).unwrap();
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[0].start, 1.0);
        assert_eq!(segs[0].end, 3.5);
        assert_eq!(segs[1].text, "落在大运财帛宫 第二行");
        assert_eq!(lang, "zh");
    }

    #[test]
    fn parses_webvtt() {
        let vtt = "WEBVTT\n\n00:01.000 --> 00:02.000\nHello there, this is a test of the subtitle importer.\n\n00:02.500 --> 00:04.000\nSecond line with enough latin letters.\n";
        let (segs, lang) = parse_subtitle(vtt).unwrap();
        assert_eq!(segs.len(), 2);
        assert_eq!(segs[1].start, 2.5);
        assert_eq!(lang, "en");
    }

    #[test]
    fn parses_lrc_sorted_with_next_line_as_end() {
        let lrc = "[ti:标题]\n[00:05.50]第二句\n[00:01.00]第一句\n[01:00.00]第三句\n";
        let (segs, _) = parse_subtitle(lrc).unwrap();
        assert_eq!(segs.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(), ["第一句", "第二句", "第三句"]);
        assert_eq!(segs[0].end, 5.5);
        assert_eq!(segs[1].end, 35.5);
        assert_eq!(segs[2].start, 60.0);
    }

    #[test]
    fn rejects_text_without_timestamps() {
        let err = parse_subtitle("只是一段纯文本\n没有时间轴").unwrap_err().to_string();
        assert!(err.contains("时间轴"), "{err}");
        assert!(parse_subtitle("   ").is_err());
    }
}
