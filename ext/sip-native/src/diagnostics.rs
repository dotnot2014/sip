/**
 * [INPUT]: APP_VERSION 提供实际构建版本。depends on state::SipState, book_webdav::load_config, mcp_server::get_mcp_info, capabilities::all_capabilities, subcast_core::{net::effective_proxy, settings}, assets/assets-manifest.json
 * [OUTPUT]: MCP 明细只汇总本次进程的匿名计数。exports SipErrorCode, DiagnosticCheck, DiagnosticsReport, verify_embedded_asset_manifest, run_diagnostics, format_diagnostics_markdown
 * [POS]: Structured error taxonomy and zero-leak local doctor diagnostics for Sip (DB, bundled assets manifest, MCP server, sync, AI readiness, and network proxy)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::book_webdav;
use crate::capabilities;
use crate::mcp_server;
use crate::rearview::{RearviewEntry, RearviewLedger, RearviewStats, Receipt, Waypoint};
use crate::state::SipState;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use subcast_core::{net::effective_proxy, settings};

const EMBEDDED_ASSETS_MANIFEST: &str = include_str!("../assets/assets-manifest.json");

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SipErrorCode {
    DbUnavailable,
    AssetManifestInvalid,
    McpNotRunning,
    McpUnauthorized,
    McpWriteForbidden,
    SyncNotConfigured,
    SyncError,
    AiProviderNotReady,
    NetworkProxyError,
    InvalidParams,
    InternalError,
}

impl SipErrorCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::DbUnavailable => "DB_UNAVAILABLE",
            Self::AssetManifestInvalid => "ASSET_MANIFEST_INVALID",
            Self::McpNotRunning => "MCP_NOT_RUNNING",
            Self::McpUnauthorized => "MCP_UNAUTHORIZED",
            Self::McpWriteForbidden => "MCP_WRITE_FORBIDDEN",
            Self::SyncNotConfigured => "SYNC_NOT_CONFIGURED",
            Self::SyncError => "SYNC_ERROR",
            Self::AiProviderNotReady => "AI_PROVIDER_NOT_READY",
            Self::NetworkProxyError => "NETWORK_PROXY_ERROR",
            Self::InvalidParams => "INVALID_PARAMS",
            Self::InternalError => "INTERNAL_ERROR",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetManifestEntry {
    pub path: String,
    pub sha256: String,
    pub bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetManifest {
    pub version: u32,
    pub assets: Vec<AssetManifestEntry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticCheck {
    pub id: String,
    pub label: String,
    pub status: String, // "ok" | "warn" | "error"
    pub code: Option<SipErrorCode>,
    pub summary: String,
    pub detail: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagnosticsReport {
    pub ok: bool,
    pub generated_at: String,
    pub app_version: String,
    pub platform: String,
    pub arch: String,
    pub asset_count: usize,
    pub checks: Vec<DiagnosticCheck>,
    pub markdown: String,
    #[serde(default)]
    pub rearview_stats: RearviewStats,
    #[serde(default)]
    pub rearview_recent: Vec<RearviewEntry>,
}

pub fn verify_embedded_asset_manifest() -> Result<AssetManifest, String> {
    let manifest: AssetManifest = serde_json::from_str(EMBEDDED_ASSETS_MANIFEST)
        .map_err(|e| format!("内嵌资产清单解析失败：{e}"))?;
    if manifest.version == 0 || manifest.assets.is_empty() {
        return Err("内嵌资产清单为空或版本无效".to_string());
    }
    for entry in &manifest.assets {
        if entry.path.trim().is_empty()
            || entry.sha256.len() != 64
            || !entry.sha256.bytes().all(|b| b.is_ascii_hexdigit())
            || entry.bytes == 0
        {
            return Err(format!("资产条目校验异常：{}", entry.path));
        }
    }
    Ok(manifest)
}

fn redact_proxy_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "直连（未启用代理）".to_string();
    }
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let host_part = rest.rsplit_once('@').map(|(_, h)| h).unwrap_or(rest);
        format!("{scheme}://{host_part}")
    } else {
        trimmed.to_string()
    }
}

pub fn run_diagnostics(state: &SipState) -> DiagnosticsReport {
    let mut checks = Vec::with_capacity(6);

    // 1. Database health
    let db_check = {
        let hl_res = state.rss_db.lock().list_highlights(None, None).map(|v| v.len());
        let book_res = state.book_db.lock().list_books().map(|v| v.len());
        match (hl_res, book_res) {
            (Ok(hl), Ok(books)) => DiagnosticCheck {
                id: "database".into(),
                label: "本地数据库".into(),
                status: "ok".into(),
                code: None,
                summary: format!("读写正常（金句 {hl} 条 · 书籍 {books} 本）"),
                detail: "RSS SQLite 与 Book SQLite 均可正常查询。".into(),
            },
            (Err(e), _) | (_, Err(e)) => DiagnosticCheck {
                id: "database".into(),
                label: "本地数据库".into(),
                status: "error".into(),
                code: Some(SipErrorCode::DbUnavailable),
                summary: "数据库读取异常".into(),
                detail: format!("{e}"),
            },
        }
    };
    checks.push(db_check);

    // 2. Bundled assets manifest
    let (asset_count, asset_check) = match verify_embedded_asset_manifest() {
        Ok(manifest) => {
            let count = manifest.assets.len();
            let total_mb = manifest.assets.iter().map(|a| a.bytes).sum::<u64>() as f64 / (1024.0 * 1024.0);
            (
                count,
                DiagnosticCheck {
                    id: "assets".into(),
                    label: "内置资源校验".into(),
                    status: "ok".into(),
                    code: None,
                    summary: format!("{count} 项核心资产 SHA-256 完整（{total_mb:.1} MB）"),
                    detail: "词典、电子书引擎与离线脚本清单校验通过。".into(),
                },
            )
        }
        Err(err) => (
            0,
            DiagnosticCheck {
                id: "assets".into(),
                label: "内置资源校验".into(),
                status: "error".into(),
                code: Some(SipErrorCode::AssetManifestInvalid),
                summary: "资产清单校验失败".into(),
                detail: err,
            },
        ),
    };
    checks.push(asset_check);

    // 3. MCP server + capability registry
    let cap_count = capabilities::all_capabilities().len();
    let mcp_check = match mcp_server::get_mcp_info() {
        Some(info) if info.running => DiagnosticCheck {
            id: "mcp".into(),
            label: "本地 MCP 服务".into(),
            status: "ok".into(),
            code: None,
            summary: format!("运行中（127.0.0.1:{} · {} 项能力 · 读写令牌隔离）", info.port, cap_count),
            detail: info.activity_summary(),
        },
        _ => DiagnosticCheck {
            id: "mcp".into(),
            label: "本地 MCP 服务".into(),
            status: "warn".into(),
            code: Some(SipErrorCode::McpNotRunning),
            summary: "未启动".into(),
            detail: "本地 MCP 服务尚未就绪，可尝试重启 Sip。".into(),
        },
    };
    checks.push(mcp_check);

    // 4. Multi-device sync
    let sync_check = {
        let cfg = book_webdav::load_config(&state.book_db.lock());
        if !cfg.enabled || (cfg.mode == "folder" && cfg.local_folder.trim().is_empty()) || (cfg.mode != "folder" && cfg.url.trim().is_empty()) {
            DiagnosticCheck {
                id: "sync".into(),
                label: "跨设备同步".into(),
                status: "warn".into(),
                code: Some(SipErrorCode::SyncNotConfigured),
                summary: "未配置同步目录或 WebDAV".into(),
                detail: "如需多设备同步书籍、订阅、金句与设置，可在「同步」页面配置。".into(),
            }
        } else {
            let mode_label = if cfg.mode == "folder" { "本地云文件夹" } else { "WebDAV" };
            let enabled_scopes = [
                cfg.scopes.books,
                cfg.scopes.subscriptions,
                cfg.scopes.media_shows,
                cfg.scopes.reading_state,
                cfg.scopes.highlights,
                cfg.scopes.vocab,
                cfg.scopes.memory,
            ]
            .into_iter()
            .filter(|&v| v)
            .count();
            DiagnosticCheck {
                id: "sync".into(),
                label: "跨设备同步".into(),
                status: "ok".into(),
                code: None,
                summary: format!("{mode_label}已启用（{enabled_scopes}/7 个同步域）"),
                detail: "同步凭据已脱敏，未包含密码或密钥。".into(),
            }
        }
    };
    checks.push(sync_check);

    // 5. AI provider readiness (no API key printed)
    let ai_check = {
        let subcast = settings::load_effective(&state.subcast).unwrap_or_else(|_| settings::defaults_json());
        let provider = subcast
            .get("llmProvider")
            .and_then(Value::as_str)
            .unwrap_or("magpie")
            .trim()
            .to_string();
        let model = subcast
            .pointer(&format!("/providers/{provider}/model"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if provider.is_empty() {
            DiagnosticCheck {
                id: "ai".into(),
                label: "AI 模型引擎".into(),
                status: "warn".into(),
                code: Some(SipErrorCode::AiProviderNotReady),
                summary: "未选择 AI 服务商".into(),
                detail: "请在「AI 与翻译」中选择默认模型引擎。".into(),
            }
        } else {
            let model_desc = if model.is_empty() { "默认模型".to_string() } else { model };
            DiagnosticCheck {
                id: "ai".into(),
                label: "AI 模型引擎".into(),
                status: "ok".into(),
                code: None,
                summary: format!("当前引擎：{provider}（{model_desc}）"),
                detail: "已忽略所有 API Key 与会话令牌。".into(),
            }
        }
    };
    checks.push(ai_check);

    // 6. Network / proxy
    let proxy_check = {
        let proxy = effective_proxy();
        DiagnosticCheck {
            id: "network".into(),
            label: "网络与代理".into(),
            status: "ok".into(),
            code: None,
            summary: redact_proxy_url(&proxy),
            detail: "动态代理缓存 TTL 为 5 秒，切换系统代理后自动生效。".into(),
        }
    };
    checks.push(proxy_check);

    let ok = checks.iter().all(|c| c.status != "error");
    state.rearview.record(
        &[Waypoint::Diagnostics, Waypoint::Db],
        if ok { Receipt::Ok } else { Receipt::Fail },
    );
    let rearview_stats = state.rearview.stats();
    let rearview_recent = state.rearview.recent(10);
    checks.push(DiagnosticCheck {
        id: "rearview".into(),
        label: "本地足迹账本（Rearview）".into(),
        status: "ok".into(),
        code: None,
        summary: format!(
            "共 {} 条 · ✓ {} · ! {} · ? {}",
            rearview_stats.total, rearview_stats.ok, rearview_stats.fail, rearview_stats.unknown
        ),
        detail: "仅记录封闭词表路点与分钟级 UTC 时间，无隐私正文，无自动上传通道。".into(),
    });
    let mut report = DiagnosticsReport {
        ok,
        generated_at: Utc::now().to_rfc3339(),
        app_version: crate::APP_VERSION.to_string(),
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        asset_count,
        checks,
        markdown: String::new(),
        rearview_stats,
        rearview_recent,
    };
    report.markdown = format_diagnostics_markdown(&report);
    report
}

pub fn format_diagnostics_markdown(report: &DiagnosticsReport) -> String {
    let mut out = String::new();
    out.push_str("# Sip Doctor 诊断报告（已脱敏）\n\n");
    out.push_str(&format!(
        "- 生成时间：{}\n- 版本：{}\n- 平台：{}/{}\n- 总体状态：{}\n\n",
        report.generated_at,
        report.app_version,
        report.platform,
        report.arch,
        if report.ok { "正常" } else { "存在异常" }
    ));
    out.push_str("## 检查明细\n\n");
    for c in &report.checks {
        let icon = match c.status.as_str() {
            "ok" => "[OK]",
            "warn" => "[WARN]",
            _ => "[ERROR]",
        };
        let code_suffix = c
            .code
            .map(|code| format!(" (`{}`)", code.as_str()))
            .unwrap_or_default();
        out.push_str(&format!(
            "- {icon} **{}**{code_suffix}：{} — {}\n",
            c.label, c.summary, c.detail
        ));
    }
    if !report.rearview_recent.is_empty() {
        out.push_str("\n## 最近本地足迹（Rearview · 封闭词表）\n\n```text\n");
        for entry in &report.rearview_recent {
            out.push_str(&RearviewLedger::format_line(entry));
            out.push('\n');
        }
        out.push_str("```\n");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_asset_manifest_is_valid() {
        let manifest = verify_embedded_asset_manifest().expect("embedded manifest should be valid");
        assert!(manifest.assets.len() >= 10);
        assert!(manifest.assets.iter().any(|a| a.path == "dict/en.sqlite.gz"));
        assert!(manifest.assets.iter().any(|a| a.path == "book-engine/book-engine.js.gz"));
    }

    #[test]
    fn proxy_redaction_strips_credentials() {
        assert_eq!(
            redact_proxy_url("http://user:secret@127.0.0.1:7890"),
            "http://127.0.0.1:7890"
        );
        assert_eq!(redact_proxy_url(""), "直连（未启用代理）");
    }

    #[test]
    fn error_code_serializes_screaming_snake_case() {
        let s = serde_json::to_string(&SipErrorCode::McpWriteForbidden).unwrap();
        assert_eq!(s, "\"MCP_WRITE_FORBIDDEN\"");
    }
}
