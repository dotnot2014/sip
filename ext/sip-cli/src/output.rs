/**
 * [INPUT]: subcast_core::ctx::{ProgressEvent, ProgressSink}, serde::Serialize, regex
 * [OUTPUT]: Output Mode (`Human`/`Json`/`Jsonl`/`Quiet`), Out helper, streaming CliProgressSink, HTML→text & formatting utilities
 * [POS]: Terminal output & stderr progress formatting layer for ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use regex::Regex;
use serde::Serialize;
use serde_json::json;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use subcast_core::ctx::{ProgressEvent, ProgressSink};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Human,
    Json,
    Jsonl,
    Quiet,
}

#[derive(Clone, Copy, Debug)]
pub struct Out {
    pub mode: Mode,
}

impl Out {
    pub fn is_structured(&self) -> bool {
        matches!(self.mode, Mode::Json | Mode::Jsonl)
    }

    pub fn print_json<T: Serialize>(&self, value: &T) {
        if let Ok(s) = serde_json::to_string_pretty(value) {
            println!("{s}");
        }
    }

    pub fn emit_jsonl<T: Serialize>(&self, value: &T) {
        if let Ok(s) = serde_json::to_string(value) {
            println!("{s}");
        }
    }

    pub fn ok<T: Serialize>(&self, value: &T, human_fn: impl FnOnce()) {
        match self.mode {
            Mode::Json => self.print_json(value),
            Mode::Jsonl => self.emit_jsonl(&json!({ "type": "result", "data": value })),
            Mode::Quiet => {}
            Mode::Human => human_fn(),
        }
    }

    pub fn info(&self, msg: &str) {
        if matches!(self.mode, Mode::Human) {
            eprintln!("{msg}");
        }
    }

    pub fn print_error(&self, code: i32, kind: &str, message: &str) {
        match self.mode {
            Mode::Json => {
                if let Ok(s) = serde_json::to_string_pretty(&json!({
                    "error": { "code": code, "kind": kind, "message": message }
                })) {
                    eprintln!("{s}");
                }
            }
            Mode::Jsonl => {
                if let Ok(s) = serde_json::to_string(&json!({
                    "type": "error", "code": code, "kind": kind, "message": message
                })) {
                    eprintln!("{s}");
                }
            }
            Mode::Quiet | Mode::Human => {
                eprintln!("error: {message}");
            }
        }
    }
}

pub struct CliProgressSink {
    pub mode: Mode,
    pub stream_llm: bool,
    pub streamed_any: AtomicBool,
}

impl CliProgressSink {
    pub fn new(mode: Mode, stream_llm: bool) -> Self {
        Self {
            mode,
            stream_llm,
            streamed_any: AtomicBool::new(false),
        }
    }

    pub fn did_stream_llm(&self) -> bool {
        self.streamed_any.load(Ordering::SeqCst)
    }
}

impl ProgressSink for CliProgressSink {
    fn emit(&self, ev: ProgressEvent) {
        match ev {
            ProgressEvent::LlmDelta { delta, .. } => {
                if self.stream_llm && matches!(self.mode, Mode::Human) && !delta.is_empty() {
                    self.streamed_any.store(true, Ordering::SeqCst);
                    let mut out = std::io::stdout().lock();
                    let _ = out.write_all(delta.as_bytes());
                    let _ = out.flush();
                } else if matches!(self.mode, Mode::Jsonl) && self.stream_llm && !delta.is_empty() {
                    self.streamed_any.store(true, Ordering::SeqCst);
                    if let Ok(line) = serde_json::to_string(&json!({ "type": "delta", "delta": delta })) {
                        eprintln!("{line}");
                    }
                }
            }
            ProgressEvent::ShadowLevel { .. } => {}
            other => match self.mode {
                Mode::Quiet | Mode::Json => {}
                Mode::Jsonl => {
                    if let Ok(line) = serde_json::to_string(&other) {
                        eprintln!("{line}");
                    }
                }
                Mode::Human => {
                    let text = match other {
                        ProgressEvent::Info {
                            stage,
                            message,
                            progress,
                        } => {
                            if let Some(p) = progress {
                                format!("[{stage}] {:.0}% {message}", (p * 100.0).clamp(0.0, 100.0))
                            } else {
                                format!("[{stage}] {message}")
                            }
                        }
                        ProgressEvent::Asr {
                            stage,
                            progress,
                            message,
                            ..
                        } => {
                            let m = message.unwrap_or_default();
                            format!(
                                "[asr:{stage}] {:.0}% {m}",
                                (progress * 100.0).clamp(0.0, 100.0)
                            )
                        }
                        ProgressEvent::ModelDownload {
                            id,
                            received,
                            total,
                        } => {
                            if let Some(t) = total.filter(|&t| t > 0) {
                                format!(
                                    "[model:{id}] {:.0}%",
                                    (received as f64 / t as f64 * 100.0).clamp(0.0, 100.0)
                                )
                            } else {
                                format!("[model:{id}] {received} bytes")
                            }
                        }
                        ProgressEvent::LocalTtsDownload {
                            id,
                            received,
                            total,
                        } => {
                            if let Some(t) = total.filter(|&t| t > 0) {
                                format!(
                                    "[local-tts:{id}] {:.0}%",
                                    (received as f64 / t as f64 * 100.0).clamp(0.0, 100.0)
                                )
                            } else {
                                format!("[local-tts:{id}] {received} bytes")
                            }
                        }
                        ProgressEvent::Download { progress, .. } => {
                            if let Some(p) = progress {
                                format!("[download] {:.0}%", (p * 100.0).clamp(0.0, 100.0))
                            } else {
                                "[download] working…".into()
                            }
                        }
                        ProgressEvent::Align { progress, .. } => {
                            if let Some(p) = progress {
                                format!("[align] {:.0}%", (p * 100.0).clamp(0.0, 100.0))
                            } else {
                                "[align] working…".into()
                            }
                        }
                        ProgressEvent::VideoClip {
                            stage,
                            progress,
                            message,
                            ..
                        } => {
                            format!(
                                "[clip:{stage}] {:.0}% {message}",
                                (progress * 100.0).clamp(0.0, 100.0)
                            )
                        }
                        ProgressEvent::YtStream {
                            stage, progress, ..
                        } => {
                            format!("[yt:{stage}] {:.0}%", (progress * 100.0).clamp(0.0, 100.0))
                        }
                        ProgressEvent::SharedUpload { action } => format!("[shared] {action}"),
                        ProgressEvent::LlmDelta { .. }
                        | ProgressEvent::LlmThinkingDelta { .. }
                        | ProgressEvent::ShadowLevel { .. } => {
                            return;
                        }
                    };
                    eprintln!("{text}");
                }
            },
        }
    }
}

pub fn write_output_or_stdout(path: Option<&Path>, text: &str) -> std::io::Result<()> {
    match path {
        Some(p) if p.as_os_str() != "-" => {
            if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(p, text)
        }
        _ => {
            print!("{text}");
            if !text.ends_with('\n') {
                println!();
            }
            Ok(())
        }
    }
}

pub fn format_duration(secs: f64) -> String {
    let s = secs.max(0.0).round() as u64;
    let h = s / 3600;
    let m = (s % 3600) / 60;
    let sec = s % 60;
    if h > 0 {
        format!("{h}:{m:02}:{sec:02}")
    } else {
        format!("{m}:{sec:02}")
    }
}

pub fn format_timestamp_ms(ms: i64) -> String {
    if ms <= 0 {
        return String::new();
    }
    let secs = if ms > 10_000_000_000 { ms / 1000 } else { ms };
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

pub fn truncate(s: &str, max_chars: usize) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= max_chars {
        s.to_string()
    } else if max_chars > 1 {
        let mut out: String = chars[..max_chars - 1].iter().collect();
        out.push('…');
        out
    } else {
        chars[..max_chars].iter().collect()
    }
}

pub fn html_to_clean_text(html: &str) -> String {
    static RE_SCRIPT: OnceLock<Regex> = OnceLock::new();
    static RE_STYLE: OnceLock<Regex> = OnceLock::new();
    static RE_BLOCK: OnceLock<Regex> = OnceLock::new();
    static RE_LI: OnceLock<Regex> = OnceLock::new();
    static RE_TAG: OnceLock<Regex> = OnceLock::new();
    static RE_NL: OnceLock<Regex> = OnceLock::new();
    static RE_SP: OnceLock<Regex> = OnceLock::new();

    if !html.contains('<') && !html.contains('&') {
        return html.trim().to_string();
    }
    let re_script = RE_SCRIPT
        .get_or_init(|| Regex::new(r"(?is)<script[^>]*>.*?</script>").unwrap());
    let re_style = RE_STYLE
        .get_or_init(|| Regex::new(r"(?is)<style[^>]*>.*?</style>").unwrap());
    let re_block = RE_BLOCK
        .get_or_init(|| Regex::new(r"(?i)</?(?:p|div|br|h[1-6]|blockquote|tr|section|article|header|footer)[^>]*>").unwrap());
    let re_li = RE_LI.get_or_init(|| Regex::new(r"(?i)<li[^>]*>").unwrap());
    let re_tag = RE_TAG.get_or_init(|| Regex::new(r"(?s)<[^>]+>").unwrap());
    let re_nl = RE_NL.get_or_init(|| Regex::new(r"\n{3,}").unwrap());
    let re_sp = RE_SP.get_or_init(|| Regex::new(r"[ \t\r]+").unwrap());

    let s = re_script.replace_all(html, "");
    let s = re_style.replace_all(&s, "");
    let s = re_li.replace_all(&s, "\n- ");
    let s = re_block.replace_all(&s, "\n");
    let s = re_tag.replace_all(&s, "");
    let decoded = decode_html_entities(&s);
    let collapsed_sp = re_sp.replace_all(&decoded, " ");
    let lines: Vec<&str> = collapsed_sp
        .lines()
        .map(str::trim)
        .collect();
    re_nl.replace_all(&lines.join("\n"), "\n\n").trim().to_string()
}

fn decode_html_entities(s: &str) -> String {
    s.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
        .replace("&ldquo;", "“")
        .replace("&rdquo;", "”")
        .replace("&lsquo;", "‘")
        .replace("&rsquo;", "’")
}
