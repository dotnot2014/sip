/**
 * [INPUT]: depends on state::SipState, mcp_handlers, diagnostics::SipErrorCode, serde_json
 * [OUTPUT]: exports CapabilityAccess, CapabilitySpec, all_capabilities, mcp_tools_schema, capabilities_catalog_json, execute_capability
 * [POS]: Single capability registry shared by sip-mcp (45 tools: 22 Read + 23 Write), router diagnostics/catalog, and frontend self-test with full MCP annotations and outputSchema
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::diagnostics::SipErrorCode;
use crate::mcp_handlers;
use crate::state::SipState;
use anyhow::{anyhow, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum CapabilityAccess {
    Read,
    Write,
}

impl CapabilityAccess {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Read => "read",
            Self::Write => "write",
        }
    }
}

pub struct CapabilitySpec {
    pub name: &'static str,
    pub title: &'static str,
    pub route: &'static str,
    pub access: CapabilityAccess,
    pub destructive_hint: bool,
    pub idempotent_hint: bool,
    pub open_world_hint: bool,
    pub description: &'static str,
    pub input_schema: fn() -> Value,
    pub output_schema: fn() -> Value,
}

fn schema_generic_object_output() -> Value {
    json!({
        "type": "object",
        "additionalProperties": true
    })
}

fn schema_empty() -> Value {
    json!({ "type": "object", "properties": {} })
}

// ── Read Tool Schemas (20) ──────────────────────────────────────────────────

fn schema_search_knowledge() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "Search query in Chinese or English" },
            "source_types": { "type": "array", "items": { "type": "string" }, "description": "Optional filter: highlight, article, rss, obsidian, weread, media, episode, book" },
            "sort": { "type": "string", "enum": ["relevance", "recent"], "default": "relevance", "description": "Sort by relevance (RRF) or recency (publishedAt DESC)" },
            "limit": { "type": "integer", "default": 12 }
        },
        "required": ["query"]
    })
}

fn schema_list_highlights() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "description": "all | article | obsidian | weread | media | book | doc_note" },
            "query": { "type": "string", "description": "Optional keyword or Omnivore Query DSL" },
            "source_id": { "type": "string", "description": "Optional article, episode, or book ID filter" },
            "format": { "type": "string", "enum": ["json", "markdown"], "default": "json" },
            "limit": { "type": "integer", "default": 20 }
        }
    })
}

fn schema_list_highlights_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "highlights": { "type": "array", "items": { "type": "object" } },
            "markdown": { "type": "string" },
            "count": { "type": "integer" }
        },
        "required": ["highlights", "count"]
    })
}

fn schema_get_document() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "description": "Any Sip ID: article, Obsidian note, podcast/video episode, or local ebook ID" },
            "offset": { "type": "integer", "default": 0, "description": "Character offset for paginating long documents" },
            "max_chars": { "type": "integer", "default": 40000, "description": "Maximum characters returned in contentChunk (1000..=80000)" },
            "prefer": { "type": "string", "enum": ["auto", "original", "translation", "rewrite"], "default": "auto", "description": "Preferred version for articles" },
            "section": { "type": "string", "enum": ["auto", "guide", "deep_article", "transcript", "notes"], "default": "auto", "description": "Preferred section for episodes" },
            "hydrate": { "type": "boolean", "default": true, "description": "Fetch missing curated Qiaomu/social fulltext, guide, or shared/official captions (zero LLM spend)" }
        },
        "required": ["id"]
    })
}

fn schema_get_document_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string" },
            "document": { "type": ["object", "null"] },
            "highlights": { "type": "array", "items": { "type": "object" } },
            "contentChunk": { "type": "string" },
            "offset": { "type": "integer" },
            "nextOffset": { "type": ["integer", "null"] },
            "totalChars": { "type": "integer" },
            "hasMore": { "type": "boolean" }
        },
        "required": ["kind", "document", "highlights", "contentChunk", "offset", "totalChars", "hasMore"]
    })
}

fn schema_ambient_connections() -> Value {
    json!({
        "type": "object",
        "properties": {
            "text": { "type": "string", "description": "Topic, draft excerpt, or question" },
            "article_id": { "type": "string", "description": "Optional Sip article ID" },
            "limit": { "type": "integer", "default": 8 }
        }
    })
}

fn schema_discover_web() -> Value {
    json!({
        "type": "object",
        "properties": {
            "platform": {
                "type": "string",
                "description": "Target platform or comma-separated list: all | radar | reddit | youtube | bilibili | podcast | ted | hn | x | weibo | jike | zhihu | xiaohongshu | bluesky | github | wechat | blogs | wechat_catalog | packs | books (plus EveryInfra-backed: web | news | scholar | telegram | threads | substack | medium)"
            },
            "platforms": {
                "type": "array",
                "items": { "type": "string" },
                "description": "Optional array of platforms for parallel fan-out search (e.g. ['local', 'reddit', 'hn', 'youtube', 'github'])"
            },
            "target": {
                "type": "string",
                "enum": ["auto", "content", "creators"],
                "default": "auto",
                "description": "Search posts/videos/articles, creators/channels, or both in parallel"
            },
            "query": { "type": "string", "description": "Search keyword or topic (may be empty for curated/trending)" },
            "sort": {
                "type": "string",
                "enum": ["relevance", "latest", "top", "hot"],
                "default": "relevance",
                "description": "Sort order for Reddit, Hacker News, and local searches"
            },
            "subreddit": {
                "type": "string",
                "description": "Optional subreddit filter for Reddit (e.g. 'LocalLLaMA' or 'rust')"
            },
            "book_source": { "type": "string", "enum": ["hackerbooks", "gutenberg", "qiaomu", "calibre"], "default": "hackerbooks" },
            "limit": { "type": "integer", "default": 12 }
        }
    })
}

fn schema_fetch_content() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": { "type": "string", "description": "Universal target: 'Show:latest', 'Show:#506', ep:/art:/book: ID, Reddit/HN/YouTube/Bilibili/Social/Web URL, local file path, or fuzzy query" },
            "no_enrich": { "type": "boolean", "default": false },
            "include_zh": { "type": "boolean", "default": true },
            "excerpt_mode": { "type": "string", "enum": ["paginate", "smart"], "default": "paginate" },
            "offset": { "type": "integer", "default": 0 },
            "max_chars": { "type": "integer", "default": 40000 }
        },
        "required": ["target"]
    })
}

fn schema_research() -> Value {
    json!({
        "type": "object",
        "properties": {
            "topic": { "type": "string", "description": "Research topic to investigate across Sip library and live platforms" },
            "sources": { "type": "array", "items": { "type": "string" }, "description": "Default: ['local','reddit','hn','youtube','github']. Supports 'radar', 'bilibili', 'bluesky', 'podcast', 'blogs', 'wechat', plus EveryInfra-backed 'web', 'news', 'scholar', 'xiaohongshu', 'telegram', 'threads', 'substack', 'medium'." },
            "sort": { "type": "string", "enum": ["latest", "relevance", "top", "hot"], "default": "latest" },
            "subreddit": { "type": "string" },
            "limit_per_source": { "type": "integer", "default": 4 },
            "enrich_threads": { "type": "boolean", "default": true },
            "synthesize": { "type": "boolean", "default": false, "description": "If false (default), returns [S1]..[Sn] evidence pack immediately with 0 extra LLM latency" }
        },
        "required": ["topic"]
    })
}

fn schema_preview_source() -> Value {
    json!({
        "type": "object",
        "properties": {
            "input": { "type": "string", "description": "RSS/Atom URL, YouTube/Bilibili/Podcast URL, or social profile/post URL or @handle" },
            "kind": { "type": "string", "enum": ["auto", "rss", "media", "social"], "default": "auto" },
            "title": { "type": "string" }
        },
        "required": ["input"]
    })
}

fn schema_get_hn() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["stories", "discussion"], "default": "stories" },
            "topic": { "type": "string", "default": "frontpage", "description": "frontpage | best | newest | ask | show" },
            "hn_id": { "type": "string", "description": "Required when action='discussion'" },
            "force_refresh": { "type": "boolean", "default": false },
            "limit": { "type": "integer", "default": 20 }
        }
    })
}

fn schema_list_subscriptions() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "enum": ["all", "qiaomu", "rss", "social", "media", "obsidian"], "default": "all" },
            "query": { "type": "string", "description": "Optional filter keyword" }
        }
    })
}

fn schema_list_articles() -> Value {
    json!({
        "type": "object",
        "properties": {
            "origin": { "type": "string", "description": "Optional origin: qiaomu | personal | social | obsidian | hn" },
            "source_id": { "type": "string" },
            "divider": { "type": "string" },
            "group_name": { "type": "string" },
            "only_unread": { "type": "boolean", "default": false },
            "only_bookmarked": { "type": "boolean", "default": false },
            "query": { "type": "string", "description": "Optional keyword or Omnivore Query DSL" },
            "sort": { "type": "string", "enum": ["latest", "recommended"], "default": "latest" },
            "limit": { "type": "integer", "default": 20 },
            "offset": { "type": "integer", "default": 0 }
        }
    })
}

fn schema_list_shows() -> Value {
    json!({
        "type": "object",
        "properties": {
            "query": { "type": "string", "description": "Optional show title/author filter" },
            "kind": { "type": "string", "enum": ["all", "podcast", "youtube", "bilibili", "xiaoyuzhou", "ted"], "default": "all" }
        }
    })
}

fn schema_list_episodes() -> Value {
    json!({
        "type": "object",
        "properties": {
            "show_id": { "type": "string" },
            "show_query": { "type": "string", "description": "Fuzzy show name/author match, e.g. 'Lex Fridman'" },
            "collection": { "type": "string", "enum": ["link", "local"] },
            "platform": { "type": "string" },
            "only_unwatched": { "type": "boolean", "default": false },
            "only_with_transcript": { "type": "boolean", "default": false },
            "limit": { "type": "integer", "default": 20 },
            "offset": { "type": "integer", "default": 0 }
        }
    })
}

fn schema_get_episode() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string", "description": "Episode ID from sip_list_episodes or sip_search_knowledge" },
            "hydrate": { "type": "boolean", "default": true, "description": "Fetch missing curated Qiaomu deep-read, guide, or shared/official captions (zero LLM spend)" },
            "include_transcript": { "type": "boolean", "default": true },
            "include_zh": { "type": "boolean", "default": true },
            "offset": { "type": "integer", "default": 0 },
            "max_chars": { "type": "integer", "default": 40000 }
        },
        "required": ["id"]
    })
}

fn schema_list_books() -> Value {
    json!({
        "type": "object",
        "properties": {
            "status": { "type": "string", "enum": ["all", "unread", "reading", "finished"], "default": "all" },
            "format": { "type": "string", "description": "Optional format filter: epub | pdf | txt | azw3 | mobi" },
            "query": { "type": "string" },
            "include_weread": { "type": "boolean", "default": true },
            "limit": { "type": "integer", "default": 50 }
        }
    })
}

fn schema_get_book() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string" },
            "offset": { "type": "integer", "default": 0 },
            "max_chars": { "type": "integer", "default": 40000 }
        },
        "required": ["id"]
    })
}

fn schema_list_vocab() -> Value {
    json!({
        "type": "object",
        "properties": {
            "filter": { "type": "string", "enum": ["all", "due", "mastered"], "default": "all" },
            "query": { "type": "string" },
            "limit": { "type": "integer", "default": 50 }
        }
    })
}

fn schema_lookup_word() -> Value {
    json!({
        "type": "object",
        "properties": {
            "word": { "type": "string" },
            "context": { "type": "string" }
        },
        "required": ["word"]
    })
}

fn schema_get_daily_briefing() -> Value {
    json!({
        "type": "object",
        "properties": {
            "date": { "type": "string", "description": "Optional YYYY-MM-DD" },
            "force": { "type": "boolean", "default": false },
            "use_ai": { "type": "boolean", "default": false }
        }
    })
}

fn schema_get_recommendations() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "description": "Optional filter: article | episode | book" },
            "limit": { "type": "integer", "default": 18 }
        }
    })
}

fn schema_get_learning_stats() -> Value {
    json!({
        "type": "object",
        "properties": {
            "range": { "type": "string", "enum": ["week", "month", "year", "all"], "default": "month" }
        }
    })
}

// ── Write Tool Schemas (20) ─────────────────────────────────────────────────

fn schema_add_highlight() -> Value {
    json!({
        "type": "object",
        "properties": {
            "quote": { "type": "string", "description": "Highlight or insight text" },
            "quote_zh": { "type": "string" },
            "note": { "type": "string", "description": "Optional personal commentary" },
            "source_kind": { "type": "string", "default": "article", "description": "article | media | book | obsidian | web_clip | weread" },
            "source_id": { "type": "string" },
            "source_title": { "type": "string", "description": "Source title" },
            "source_author": { "type": "string" },
            "source_url": { "type": "string", "description": "Optional URL" },
            "time_label": { "type": "string" },
            "timestamp_sec": { "type": "number" },
            "color": { "type": "string", "default": "amber" },
            "tags": { "type": "array", "items": { "type": "string" } }
        },
        "required": ["quote"]
    })
}

fn schema_manage_highlight() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": {
                "type": "string",
                "enum": ["update_note", "update_color", "delete"],
                "default": "update_note",
                "description": "Action to perform: update_note, update_color, or delete"
            },
            "id": { "type": "string", "description": "Highlight ID" },
            "note": { "type": "string", "description": "Updated commentary text (used with update_note)" },
            "color": {
                "type": "string",
                "enum": ["amber", "rose", "violet", "sky", "emerald"],
                "description": "Highlight color (used with update_color): amber, rose, violet, sky, or emerald"
            }
        },
        "required": ["action", "id"]
    })
}

fn schema_subscribe() -> Value {
    json!({
        "type": "object",
        "properties": {
            "input": { "type": "string", "description": "RSS URL, YouTube/Bilibili/Podcast URL, social URL/@handle/r/sub, WeChat account name, Qiaomu source ID, Starter Pack ID (with kind='pack'), or local Obsidian folder path" },
            "inputs": { "type": "array", "items": { "type": "string" }, "description": "Optional batch list of targets to subscribe in one call" },
            "kind": { "type": "string", "enum": ["auto", "rss", "social", "media", "wechat", "qiaomu", "obsidian", "pack"], "default": "auto" },
            "title": { "type": "string" },
            "group": { "type": "string" },
            "biz": { "type": "string" },
            "ghid": { "type": "string" },
            "avatar": { "type": "string" },
            "recursive": { "type": "boolean", "default": true },
            "writeback_mode": { "type": "string", "default": "readonly" }
        }
    })
}

fn schema_unsubscribe() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string" },
            "ids": { "type": "array", "items": { "type": "string" } },
            "kind": { "type": "string", "enum": ["auto", "rss", "social", "qiaomu", "media", "episode", "obsidian"], "default": "auto" }
        }
    })
}

fn schema_manage_subscription() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["update", "create_folder", "rename_folder", "delete_folder"], "default": "update" },
            "id": { "type": "string" },
            "kind": { "type": "string", "enum": ["rss", "social", "qiaomu", "media", "obsidian"], "default": "rss" },
            "title": { "type": "string" },
            "group": { "type": "string" },
            "subscribed": { "type": "boolean" },
            "folder": { "type": "string" },
            "new_name": { "type": "string" },
            "delete_feeds": { "type": "boolean", "default": false }
        },
        "required": ["action"]
    })
}

fn schema_add_rss_subscription() -> Value {
    json!({
        "type": "object",
        "properties": {
            "url": { "type": "string", "description": "RSS/Atom feed URL or website URL" },
            "title": { "type": "string", "description": "Optional custom feed title" },
            "group": { "type": "string", "description": "Optional folder/group name" }
        },
        "required": ["url"]
    })
}

fn schema_refresh_feeds() -> Value {
    json!({
        "type": "object",
        "properties": {
            "scope": { "type": "string", "enum": ["qiaomu", "personal", "social", "media", "obsidian", "weread", "x_bookmarks", "all"], "default": "personal" },
            "source_id": { "type": "string" },
            "show_id": { "type": "string" },
            "divider": { "type": "string" },
            "max_books": { "type": "integer", "default": 20 },
            "max_pages": { "type": "integer", "default": 2 }
        }
    })
}

fn schema_update_article() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string" },
            "article_ids": { "type": "array", "items": { "type": "string" } },
            "mark_all_read": { "type": "boolean", "default": false },
            "origin": { "type": "string" },
            "source_id": { "type": "string" },
            "is_read": { "type": "boolean" },
            "is_bookmarked": { "type": "boolean" },
            "labels": { "type": "array", "items": { "type": "string" } },
            "doc_note": { "type": "string" },
            "triage_status": { "type": "string" },
            "fetch_fulltext": { "type": "boolean", "default": false },
            "archive_offline": { "type": "boolean", "default": false }
        }
    })
}

fn schema_save_url() -> Value {
    json!({
        "type": "object",
        "properties": {
            "url": { "type": "string", "description": "Single web page URL (http/https) to extract and archive into Sip" },
            "urls": { "type": "array", "items": { "type": "string" }, "description": "Optional batch list of web URLs to clip" },
            "tags": { "type": "array", "items": { "type": "string" }, "description": "Optional tags to attach" },
            "note": { "type": "string", "description": "Optional personal note automatically saved as a highlight" },
            "archive": { "type": "boolean", "default": false, "description": "Also archive offline single-file HTML snapshot" }
        }
    })
}

fn schema_save_url_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "ok": { "type": "boolean" },
            "articleId": { "type": ["string", "null"] },
            "title": { "type": "string" },
            "url": { "type": "string" },
            "engine": { "type": "string" },
            "filePath": { "type": "string" },
            "imageCount": { "type": "integer" },
            "chars": { "type": "integer" },
            "savedCount": { "type": "integer" },
            "results": { "type": "array", "items": { "type": "object" } },
            "errors": { "type": "array", "items": { "type": "object" } }
        },
        "required": ["ok"]
    })
}

fn schema_clip_social() -> Value {
    json!({
        "type": "object",
        "properties": {
            "url": { "type": "string", "description": "Single post URL from HN, X, Weibo, Zhihu, Xiaohongshu, Reddit, Jike, or Bluesky" }
        },
        "required": ["url"]
    })
}

fn schema_update_episode() -> Value {
    json!({
        "type": "object",
        "properties": {
            "id": { "type": "string" },
            "is_favorite": { "type": "boolean" },
            "watched": { "type": "string", "enum": ["done", "unseen", ""] },
            "progress_sec": { "type": "number" },
            "duration_sec": { "type": "number" },
            "completed": { "type": "boolean" },
            "title": { "type": "string" }
        },
        "required": ["id"]
    })
}

fn schema_episode_ai_action() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["guide", "deep_article", "fetch_transcript", "transcribe", "youtube_summary"] },
            "id": { "type": "string", "description": "Episode ID (required for guide/deep_article/fetch_transcript/transcribe)" },
            "url": { "type": "string", "description": "YouTube URL (required for youtube_summary)" },
            "regenerate": { "type": "boolean", "default": false },
            "engine": { "type": "string" },
            "model": { "type": "string" },
            "language": { "type": "string", "default": "auto" },
            "skip_shared": { "type": "boolean", "default": false }
        },
        "required": ["action"]
    })
}

fn schema_download_book() -> Value {
    json!({
        "type": "object",
        "properties": {
            "source": { "type": "string", "enum": ["gutenberg", "qiaomu", "calibre", "local"], "default": "gutenberg" },
            "id": { "type": "string" },
            "title": { "type": "string" },
            "author": { "type": "string" },
            "path": { "type": "string" },
            "link_only": { "type": "boolean", "default": false }
        },
        "required": ["source"]
    })
}

fn schema_export_epub() -> Value {
    json!({
        "type": "object",
        "properties": {
            "items": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "id": { "type": "string" },
                        "kind": { "type": "string", "enum": ["article", "episode"] }
                    },
                    "required": ["id"]
                },
                "description": "Mixed articles and/or episodes to compile into one EPUB 3 ebook"
            },
            "article_ids": { "type": "array", "items": { "type": "string" } },
            "urls": { "type": "array", "items": { "type": "string" }, "description": "Web URLs to auto-clip first and include in the EPUB" },
            "title": { "type": "string" },
            "author": { "type": "string" },
            "cover_theme": { "type": "string", "enum": ["paper", "ink", "terracotta", "indigo"], "default": "paper" },
            "content_mode": { "type": "string", "enum": ["bilingual", "original", "zh"], "default": "bilingual" },
            "bilingual_order": { "type": "string", "enum": ["orig-first", "zh-first"] },
            "fetch_fulltext": { "type": "boolean", "default": true },
            "include_highlights": { "type": "boolean", "default": true },
            "include_transcript": { "type": "boolean", "default": false },
            "add_to_bookshelf": { "type": "boolean", "default": true },
            "send_to_kindle": { "type": "boolean", "default": false },
            "output_dir": { "type": "string" }
        }
    })
}

fn schema_export_knowledge() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": {
                "type": "string",
                "enum": ["obsidian", "kindle_book", "anki", "opml_export", "opml_import", "highlights_markdown", "vocab_csv"]
            },
            "target_dir": { "type": "string" },
            "query_dsl": { "type": "string", "default": "has:highlights" },
            "mode": { "type": "string", "enum": ["full", "highlights"], "default": "full" },
            "book_id": { "type": "string" },
            "opml_xml": { "type": "string" },
            "url": { "type": "string" },
            "deck": { "type": "string" },
            "word": { "type": "string" },
            "meaning": { "type": "string" },
            "context": { "type": "string" },
            "test_only": { "type": "boolean", "default": false }
        },
        "required": ["target"]
    })
}

fn schema_add_vocab() -> Value {
    json!({
        "type": "object",
        "properties": {
            "word": { "type": "string", "description": "English word or phrase to save" },
            "meaning": { "type": "string", "description": "Optional Chinese/English definition" },
            "context": { "type": "string", "description": "Optional example sentence or source context" },
            "source_title": { "type": "string", "description": "Optional source title" }
        },
        "required": ["word"]
    })
}

fn schema_rate_vocab() -> Value {
    json!({
        "type": "object",
        "properties": {
            "action": { "type": "string", "enum": ["rate", "delete"], "default": "rate" },
            "id": { "type": "string" },
            "grade": { "type": "integer", "minimum": 1, "maximum": 4, "default": 3 }
        },
        "required": ["id"]
    })
}

fn schema_ask_content() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "enum": ["library", "article", "episode", "book", "portrait", "memory"] },
            "id": { "type": "string" },
            "question": { "type": "string" },
            "limit": { "type": "integer", "default": 10 },
            "reset": { "type": "boolean", "default": false },
            "book_context": { "type": "string" },
            "range": { "type": "string", "enum": ["week", "month", "year", "all"], "default": "month" }
        },
        "required": ["kind"]
    })
}

fn schema_translate() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": { "type": "string", "description": "Episode ID, 'Show:latest', article ID, URL, or local file" },
            "target_lang": { "type": "string", "default": "zh-CN" },
            "force": { "type": "boolean", "default": false }
        },
        "required": ["target"]
    })
}

fn schema_generate_cards() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": { "type": "string" },
            "count": { "type": "integer", "default": 6 },
            "ratio": { "type": "string", "enum": ["3:4", "4:5", "16:9"], "default": "3:4" }
        },
        "required": ["target"]
    })
}

fn schema_run_pipeline() -> Value {
    json!({
        "type": "object",
        "properties": {
            "target": { "type": "string" },
            "stages": { "type": "array", "items": { "type": "string" }, "description": "Any of: fetch, translate, summarize, cards, epub, obsidian, kindle" },
            "style": { "type": "string", "enum": ["concise", "deep", "bullets", "timeline"], "default": "concise" },
            "title": { "type": "string" },
            "output_dir": { "type": "string" },
            "add_to_bookshelf": { "type": "boolean", "default": true }
        },
        "required": ["target"]
    })
}

fn schema_trigger_sync() -> Value {
    json!({
        "type": "object",
        "properties": {
            "force_scan": { "type": "boolean", "default": false, "description": "Force full scan instead of ETag fast-path" }
        }
    })
}

fn schema_send_feedback() -> Value {
    json!({
        "type": "object",
        "properties": {
            "kind": { "type": "string", "enum": ["missing_capability", "confusing", "unexpected_behavior", "other"], "description": "Category of MCP feedback" },
            "summary": { "type": "string", "description": "Short summary (<= 200 chars)" },
            "details": { "type": "string", "description": "Optional details (<= 4000 chars)" },
            "tool": { "type": "string", "description": "Optional tool name related to this feedback" }
        },
        "required": ["kind", "summary"]
    })
}

fn schema_send_feedback_output() -> Value {
    json!({
        "type": "object",
        "properties": {
            "ok": { "type": "boolean" },
            "recordedAt": { "type": "string" }
        },
        "required": ["ok", "recordedAt"]
    })
}

static CAPABILITIES: &[CapabilitySpec] = &[
    // ── 20 Read Capabilities ────────────────────────────────────────────────
    CapabilitySpec {
        name: "sip_search_knowledge",
        title: "Search Sip Knowledge",
        route: "/knowledge/search",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Hybrid cross-modal search across all Sip knowledge: highlights (RSS, WeRead, Obsidian, Podcasts, Books), articles, Obsidian notes, episodes (including transcripts, guides, deep-reads), and ebooks. Supports sort='recent' and returns publishedAt.",
        input_schema: schema_search_knowledge,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_highlights",
        title: "List Highlights",
        route: "/knowledge/highlights",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List saved highlights and article doc notes across RSS articles, Obsidian notes, WeRead books, Podcasts/Videos, and local EPUB/PDF books. Supports source_id filter and Markdown export.",
        input_schema: schema_list_highlights,
        output_schema: schema_list_highlights_output,
    },
    CapabilitySpec {
        name: "sip_get_document",
        title: "Read Any Document",
        route: "/rss/article",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Universal paginated reader for ANY Sip ID: RSS/social/clipped article, Obsidian note, podcast/video episode (guide, deep-read, show notes, bilingual transcript), or local ebook (metadata, bookmarks, highlights, reading note).",
        input_schema: schema_get_document,
        output_schema: schema_get_document_output,
    },
    CapabilitySpec {
        name: "sip_get_ambient_connections",
        title: "Find Ambient Connections",
        route: "/knowledge/ambient",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Find semantically related past highlights, articles, and episodes across all modalities for a given topic, draft excerpt, or article ID.",
        input_schema: schema_ambient_connections,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_discover_web",
        title: "Search Live Platforms",
        route: "/social/search-content",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Live cross-platform discovery across Reddit, YouTube, Bilibili, Podcasts, TED, Hacker News, X, Weibo, Jike, Zhihu, Xiaohongshu, Bluesky, GitHub, WeChat Official Accounts, and Online Books (HackerBooks/Gutenberg/Qiaomu/Calibre).",
        input_schema: schema_discover_web,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_preview_source",
        title: "Preview Source",
        route: "/rss/preview",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Preview an RSS/Atom feed, YouTube/Bilibili/Podcast channel/episode, or social account/post URL before subscribing or clipping.",
        input_schema: schema_preview_source,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_hn",
        title: "Read Hacker News",
        route: "/hn/stories",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Fetch Hacker News topic stories (frontpage, best, newest, ask, show) or a specific HN story's full discussion thread.",
        input_schema: schema_get_hn,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_subscriptions",
        title: "List Subscriptions",
        route: "/bootstrap",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List all subscribed Qiaomu featured feeds, personal RSS/social feeds, podcast/video shows, local Obsidian folders, folders, and labels.",
        input_schema: schema_list_subscriptions,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_articles",
        title: "List Articles",
        route: "/rss/articles",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Query Sip articles with filters (origin, source_id, divider, group_name, only_unread, only_bookmarked, query/DSL), sorting (latest or recommended), and pagination.",
        input_schema: schema_list_articles,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_shows",
        title: "List Podcast & Video Shows",
        route: "/media/shows",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List subscribed podcast, YouTube, Bilibili, Xiaoyuzhou, and TED shows with optional keyword and kind filters.",
        input_schema: schema_list_shows,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_episodes",
        title: "List Media Episodes",
        route: "/media/episodes",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List podcast/video episodes newest-first. Supports show_query (fuzzy show name like 'Lex Fridman'), show_id, platform, unwatched/transcript filters, and guide/deep-read flags.",
        input_schema: schema_list_episodes,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_episode",
        title: "Read Podcast or Video Episode",
        route: "/media/episode",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Fetch full episode metadata, show notes, highlights, AI guide, Qiaomu deep-read, and paginated timestamped bilingual transcript. Auto-hydrates curated/shared content when missing.",
        input_schema: schema_get_episode,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_books",
        title: "List Bookshelf",
        route: "/books/list",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List local EPUB/PDF/TXT ebooks with reading progress and highlight counts, plus optionally synced WeRead books.",
        input_schema: schema_list_books,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_book",
        title: "Read Book Notes",
        route: "/books/detail",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Fetch local ebook metadata, bookmarks, highlights, AI chat history, draft, and paginated exported reading-note Markdown.",
        input_schema: schema_get_book,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_list_vocab",
        title: "List Vocabulary Notebook",
        route: "/vocab/book",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "List words in Sip's FSRS vocabulary notebook with filters (all, due, mastered) and review statistics.",
        input_schema: schema_list_vocab,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_lookup_word",
        title: "Lookup Dictionary Word",
        route: "/vocab/lookup",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Look up an English word or phrase using Sip's bundled offline SQLite dictionary (with optional context).",
        input_schema: schema_lookup_word,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_daily_briefing",
        title: "Get Daily Briefing",
        route: "/recommend/daily-briefing",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Retrieve Sip's curated cross-modal Daily Briefing for today or a specified YYYY-MM-DD date.",
        input_schema: schema_get_daily_briefing,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_recommendations",
        title: "Get For-You Recommendations",
        route: "/recommend/feed",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Get local privacy-first personalized recommendations across articles, episodes, and books.",
        input_schema: schema_get_recommendations,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_get_learning_stats",
        title: "Get Learning Stats",
        route: "/stats/overview",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Fetch cross-modal reading, listening, watching, highlighting, and vocabulary learning statistics.",
        input_schema: schema_get_learning_stats,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_run_diagnostics",
        title: "Run Sip Doctor",
        route: "/diagnostics/run",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Run Sip Doctor local health checks (database, bundled asset integrity manifest, MCP server, sync, AI readiness, and proxy) with all secrets redacted.",
        input_schema: schema_empty,
        output_schema: schema_generic_object_output,
    },
    // ── 20 Write Capabilities ───────────────────────────────────────────────
    CapabilitySpec {
        name: "sip_add_highlight",
        title: "Save Highlight",
        route: "/knowledge/highlight/add",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Save a new quote, insight, or timestamped media note directly into Sip's unified knowledge studio.",
        input_schema: schema_add_highlight,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_manage_highlight",
        title: "Manage Highlight",
        route: "/knowledge/highlight/note",
        access: CapabilityAccess::Write,
        destructive_hint: true,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Update a highlight/doc-note commentary, change a highlight color (amber/rose/violet/sky/emerald), or delete a highlight by ID.",
        input_schema: schema_manage_highlight,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_subscribe",
        title: "Universal Subscribe",
        route: "/rss/personal/subscribe",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Subscribe to any source: RSS/Atom feed, YouTube/Bilibili/Podcast/TED show, Reddit/X/Weibo/Zhihu/Xiaohongshu/Jike/Bluesky/GitHub account, WeChat Official Account, Qiaomu featured source, or local Obsidian folder.",
        input_schema: schema_subscribe,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_unsubscribe",
        title: "Unsubscribe Source",
        route: "/rss/personal/delete",
        access: CapabilityAccess::Write,
        destructive_hint: true,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Unsubscribe one or multiple RSS/social feeds, Qiaomu sources, podcast/video shows, standalone episodes, or Obsidian folders (annotated articles are preserved).",
        input_schema: schema_unsubscribe,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_manage_subscription",
        title: "Manage Subscriptions & Folders",
        route: "/rss/folders/create",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Rename or move subscriptions into folders, or create/rename/delete folders across all Sip modalities.",
        input_schema: schema_manage_subscription,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_add_rss_subscription",
        title: "Subscribe RSS Feed",
        route: "/rss/personal/subscribe",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Subscribe to a new RSS/Atom feed URL into Sip's personal subscriptions (backward-compatible alias of sip_subscribe).",
        input_schema: schema_add_rss_subscription,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_refresh_feeds",
        title: "Refresh Feeds & Sync Sources",
        route: "/rss/personal/refresh",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Refresh Qiaomu featured feeds, personal RSS, social feeds, podcast/video shows, local Obsidian folders, WeRead, X bookmarks, or all sources at once.",
        input_schema: schema_refresh_feeds,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_update_article",
        title: "Update Article State & Archive",
        route: "/article/meta",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Mark articles read/unread (single, batch, or mark-all), bookmark, edit labels/doc_note/triage_status, fetch readable fulltext, or archive offline.",
        input_schema: schema_update_article,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_save_url",
        title: "Save Web Page",
        route: "/clip/url-to-folder",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Fetch, extract, localize images, and archive an external web URL into Sip's clipping folder and library. Returns articleId for follow-up reading or EPUB compilation.",
        input_schema: schema_save_url,
        output_schema: schema_save_url_output,
    },
    CapabilitySpec {
        name: "sip_clip_social",
        title: "Clip Social Post",
        route: "/social/clip-url",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Clip a single post or discussion thread from Hacker News, X, Weibo, Zhihu, Xiaohongshu, Reddit, Jike, or Bluesky into Sip.",
        input_schema: schema_clip_social,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_update_episode",
        title: "Update Media Episode",
        route: "/media/progress",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: false,
        description: "Favorite/unfavorite, mark watched/unseen, update playback progress, or rename a podcast/video episode.",
        input_schema: schema_update_episode,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_episode_ai_action",
        title: "Run Episode Transcript / AI Pipeline",
        route: "/media/guide",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: true,
        description: "Fetch official/shared transcript, start ASR transcription, generate AI guide or Qiaomu-style deep-read article, or summarize a YouTube URL.",
        input_schema: schema_episode_ai_action,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_download_book",
        title: "Download or Import Book",
        route: "/books/import-path",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Download a book from Project Gutenberg or Qiaomu Ebook Library, import from Calibre, or import a local EPUB/PDF/TXT file into Sip Bookshelf.",
        input_schema: schema_download_book,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_export_epub",
        title: "Compile Articles & Episodes to EPUB 3",
        route: "/export/articles-epub",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: true,
        description: "Compile any mix of Sip articles, podcast/video episodes, and live web URLs (auto-clipped first!) into a styled EPUB 3 ebook with LXGW WenKai cover, optional highlights/transcripts, Bookshelf import, and optional Kindle push.",
        input_schema: schema_export_epub,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_export_knowledge",
        title: "Export to Obsidian / Kindle / Anki / OPML",
        route: "/obsidian/export",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Export or sync Sip knowledge to Obsidian vault Markdown, Kindle (by book_id), AnkiConnect, OPML export/import, highlights Markdown, or vocab CSV.",
        input_schema: schema_export_knowledge,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_add_vocab",
        title: "Add Vocabulary Word",
        route: "/vocab/add",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Add an English word or phrase with optional meaning and context into Sip's FSRS vocabulary notebook.",
        input_schema: schema_add_vocab,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_rate_vocab",
        title: "Review or Delete Vocabulary Word",
        route: "/vocab/rate",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Submit an FSRS review grade (1..4) for a vocabulary card or remove a word from the notebook.",
        input_schema: schema_rate_vocab,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_ask_content",
        title: "Grounded AI Q&A / Portrait / Memory",
        route: "/rss/article/ask",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: true,
        description: "Ask Sip's configured AI/local agent grounded questions about an article, podcast/video episode, or ebook, or generate a learning portrait / AI memory.",
        input_schema: schema_ask_content,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_trigger_sync",
        title: "Trigger Cloud Sync",
        route: "/books/webdav/sync",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Trigger an immediate multi-device sync across configured WebDAV or cloud folder scopes.",
        input_schema: schema_trigger_sync,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_send_feedback",
        title: "Record MCP Feedback",
        route: "/mcp/feedback",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: false,
        description: "Record structured feedback about this MCP server (missing capabilities, confusing schemas, or unexpected behavior) locally in Sip.",
        input_schema: schema_send_feedback,
        output_schema: schema_send_feedback_output,
    },
    // ── 5 CLI-Converged Omnichannel Superpowers (2 Read + 3 Write) ──────────
    CapabilitySpec {
        name: "sip_fetch_content",
        title: "Universal One-Shot Content Fetcher",
        route: "/media/episode",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Resolve ANY target in one call ('Show:latest', 'Show:#506', ep:/art:/book: ID, Reddit thread + top comments, HN discussion, YouTube/Bilibili/Social/Web URL, local file, or fuzzy search) and return enriched content with optional smart_excerpt sampling.",
        input_schema: schema_fetch_content,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_research",
        title: "Cross-Platform Intelligence Research",
        route: "/social/search-content",
        access: CapabilityAccess::Read,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Two-phase parallel research across Sip library, Reddit, HN, YouTube, GitHub, Bluesky, Podcasts, and Blogs: fans out concurrently, enriches top Reddit/HN threads with comments, and returns a [S1]..[Sn] evidence pack (optional synthesize=true).",
        input_schema: schema_research,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_translate",
        title: "Translate Episode or Document",
        route: "/media/translate",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: true,
        open_world_hint: true,
        description: "Translate podcast/video episode subtitles into bilingual lines or translate any article/URL/file into the target language while preserving structure.",
        input_schema: schema_translate,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_generate_cards",
        title: "Generate Knowledge Cards",
        route: "/media/xhs-generate",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: true,
        description: "Distill any episode, article, book, or URL into a structured deck of 3–12 visual social knowledge cards (3:4, 4:5, or 16:9).",
        input_schema: schema_generate_cards,
        output_schema: schema_generic_object_output,
    },
    CapabilitySpec {
        name: "sip_run_pipeline",
        title: "Run Multi-Stage Content Pipeline",
        route: "/mcp/pipeline",
        access: CapabilityAccess::Write,
        destructive_hint: false,
        idempotent_hint: false,
        open_world_hint: true,
        description: "Fetch once and run a composed pipeline across fetch, translate, summarize, cards, epub, obsidian, and kindle stages in a single call.",
        input_schema: schema_run_pipeline,
        output_schema: schema_generic_object_output,
    },
];

pub fn all_capabilities() -> &'static [CapabilitySpec] {
    CAPABILITIES
}

pub fn find_capability(name: &str) -> Option<&'static CapabilitySpec> {
    CAPABILITIES.iter().find(|c| c.name == name)
}

pub fn mcp_tools_schema(include_write: bool) -> Value {
    let items: Vec<Value> = CAPABILITIES
        .iter()
        .filter(|c| include_write || c.access == CapabilityAccess::Read)
        .map(|c| {
            json!({
                "name": c.name,
                "title": c.title,
                "description": c.description,
                "inputSchema": (c.input_schema)(),
                "outputSchema": (c.output_schema)(),
                "annotations": {
                    "title": c.title,
                    "readOnlyHint": c.access == CapabilityAccess::Read,
                    "destructiveHint": c.destructive_hint,
                    "idempotentHint": c.idempotent_hint,
                    "openWorldHint": c.open_world_hint,
                }
            })
        })
        .collect();
    Value::Array(items)
}

pub fn capabilities_catalog_json() -> Value {
    let items: Vec<Value> = CAPABILITIES
        .iter()
        .map(|c| {
            json!({
                "name": c.name,
                "title": c.title,
                "route": c.route,
                "access": c.access.as_str(),
                "description": c.description,
            })
        })
        .collect();
    json!({
        "count": items.len(),
        "capabilities": items,
    })
}

pub fn execute_capability(
    state: &Arc<SipState>,
    name: &str,
    args: &Value,
    allow_write: bool,
) -> Result<Value> {
    let Some(spec) = find_capability(name) else {
        return Err(anyhow!(
            "[{}] Unknown capability '{name}'. Call tools/list to inspect available Sip MCP tools.",
            SipErrorCode::InvalidParams.as_str()
        ));
    };
    if spec.access == CapabilityAccess::Write && !allow_write {
        return Err(anyhow!(
            "[{}] Capability '{name}' requires a write-enabled MCP token (sip_rw_*). Reconnect using the read/write Authorization token from Sip Settings -> Integrations -> MCP.",
            SipErrorCode::McpWriteForbidden.as_str()
        ));
    }

    match name {
        // Read (20)
        "sip_search_knowledge" => mcp_handlers::handle_search_knowledge(state, args),
        "sip_list_highlights" => mcp_handlers::handle_list_highlights(state, args),
        "sip_get_document" => mcp_handlers::handle_get_document(state, args),
        "sip_get_ambient_connections" => mcp_handlers::handle_get_ambient_connections(state, args),
        "sip_discover_web" => mcp_handlers::handle_discover_web(state, args),
        "sip_preview_source" => mcp_handlers::handle_preview_source(state, args),
        "sip_get_hn" => mcp_handlers::handle_get_hn(state, args),
        "sip_list_subscriptions" => mcp_handlers::handle_list_subscriptions(state, args),
        "sip_list_articles" => mcp_handlers::handle_list_articles(state, args),
        "sip_list_shows" => mcp_handlers::handle_list_shows(state, args),
        "sip_list_episodes" => mcp_handlers::handle_list_episodes(state, args),
        "sip_get_episode" => mcp_handlers::handle_get_episode(state, args),
        "sip_list_books" => mcp_handlers::handle_list_books(state, args),
        "sip_get_book" => mcp_handlers::handle_get_book(state, args),
        "sip_list_vocab" => mcp_handlers::handle_list_vocab(state, args),
        "sip_lookup_word" => mcp_handlers::handle_lookup_word(state, args),
        "sip_get_daily_briefing" => mcp_handlers::handle_get_daily_briefing(state, args),
        "sip_get_recommendations" => mcp_handlers::handle_get_recommendations(state, args),
        "sip_get_learning_stats" => mcp_handlers::handle_get_learning_stats(state, args),
        "sip_run_diagnostics" => mcp_handlers::handle_run_diagnostics(state, args),
        "sip_fetch_content" => crate::mcp_omni::handle_fetch_content(state, args),
        "sip_research" => crate::mcp_omni::handle_research(state, args),
        // Write (23)
        "sip_translate" => crate::mcp_omni::handle_translate(state, args),
        "sip_generate_cards" => crate::mcp_omni::handle_generate_cards(state, args),
        "sip_run_pipeline" => crate::mcp_omni::handle_run_pipeline(state, args),
        "sip_add_highlight" => mcp_handlers::handle_add_highlight(state, args),
        "sip_manage_highlight" => mcp_handlers::handle_manage_highlight(state, args),
        "sip_subscribe" => mcp_handlers::handle_subscribe(state, args),
        "sip_unsubscribe" => mcp_handlers::handle_unsubscribe(state, args),
        "sip_manage_subscription" => mcp_handlers::handle_manage_subscription(state, args),
        "sip_add_rss_subscription" => mcp_handlers::handle_add_rss_subscription(state, args),
        "sip_refresh_feeds" => mcp_handlers::handle_refresh_feeds(state, args),
        "sip_update_article" => mcp_handlers::handle_update_article(state, args),
        "sip_save_url" => mcp_handlers::handle_save_url(state, args),
        "sip_clip_social" => mcp_handlers::handle_clip_social(state, args),
        "sip_update_episode" => mcp_handlers::handle_update_episode(state, args),
        "sip_episode_ai_action" => mcp_handlers::handle_episode_ai_action(state, args),
        "sip_download_book" => mcp_handlers::handle_download_book(state, args),
        "sip_export_epub" => mcp_handlers::handle_export_epub(state, args),
        "sip_export_knowledge" => mcp_handlers::handle_export_knowledge(state, args),
        "sip_add_vocab" => mcp_handlers::handle_add_vocab(state, args),
        "sip_rate_vocab" => mcp_handlers::handle_rate_vocab(state, args),
        "sip_ask_content" => mcp_handlers::handle_ask_content(state, args),
        "sip_trigger_sync" => mcp_handlers::handle_trigger_sync(state, args),
        "sip_send_feedback" => mcp_handlers::handle_send_feedback(state, args),
        _ => Err(anyhow!(
            "[{}] Unimplemented capability: {name}",
            SipErrorCode::InternalError.as_str()
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_only_schema_excludes_write_capabilities_and_emits_annotations() {
        let all = mcp_tools_schema(true);
        let ro = mcp_tools_schema(false);
        let all_arr = all.as_array().unwrap();
        let ro_arr = ro.as_array().unwrap();
        assert_eq!(all_arr.len(), 45);
        assert_eq!(ro_arr.len(), 22);
        for t in all_arr {
            assert!(t["title"].is_string());
            assert!(t["outputSchema"].is_object());
            let ann = &t["annotations"];
            assert!(ann["title"].is_string());
            assert!(ann["readOnlyHint"].is_boolean());
            assert!(ann["destructiveHint"].is_boolean());
            assert!(ann["idempotentHint"].is_boolean());
            assert!(ann["openWorldHint"].is_boolean());
        }
        assert!(ro_arr.iter().all(|t| t["annotations"]["readOnlyHint"] == true));
        for forbidden in [
            "sip_add_highlight",
            "sip_save_url",
            "sip_subscribe",
            "sip_unsubscribe",
            "sip_export_epub",
            "sip_export_knowledge",
            "sip_send_feedback",
        ] {
            assert!(!ro_arr.iter().any(|t| t["name"] == forbidden), "ro leaked {forbidden}");
        }
    }

    #[test]
    fn slice_chars_paginates_multibyte_text_cleanly() {
        let text = "甲乙丙丁戊己庚辛壬癸";
        let (c1, total, next1, more1) = mcp_handlers::slice_chars(text, 0, 4);
        assert_eq!(c1, "甲乙丙丁");
        assert_eq!(total, 10);
        assert_eq!(next1, Some(4));
        assert!(more1);
        let (c2, _, next2, more2) = mcp_handlers::slice_chars(text, 8, 4);
        assert_eq!(c2, "壬癸");
        assert_eq!(next2, None);
        assert!(!more2);
    }
}
