/**
 * [INPUT]: origin_guard_cases.json 提供跨服务复用的拦截与放行断言用例。
 * [OUTPUT]: exports ServerKind, GuardInput, GuardDecision, is_extension_allowed_path, check_loopback_request
 * [POS]: Loopback HTTP Origin + Host + Sec-Fetch-Site guard shared by mcp_http.rs and book_server.rs (blocks DNS rebinding, cross-port CORS, and web-page probes against 127.0.0.1)
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ServerKind {
    McpBridge,
    BookAssets,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GuardInput<'a> {
    pub server: ServerKind,
    pub listen_port: u16,
    pub method: &'a str,
    pub path: &'a str,
    pub host: &'a str,
    pub origin: &'a str,
    pub sec_fetch_site: &'a str,
    pub sec_fetch_mode: &'a str,
    pub sec_fetch_dest: &'a str,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GuardDecision {
    pub allowed: bool,
    pub cors_allow_origin: Option<String>,
    pub reason: &'static str,
}

impl GuardDecision {
    fn allow(cors_allow_origin: Option<String>, reason: &'static str) -> Self {
        Self {
            allowed: true,
            cors_allow_origin,
            reason,
        }
    }

    fn deny(reason: &'static str) -> Self {
        Self {
            allowed: false,
            cors_allow_origin: None,
            reason,
        }
    }
}

pub fn is_extension_origin(origin: &str) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    lower.starts_with("chrome-extension://")
        || lower.starts_with("safari-web-extension://")
        || lower.starts_with("moz-extension://")
}

pub fn is_extension_allowed_path(path: &str) -> bool {
    path == "/health"
        || path.starts_with("/api/ext/")
        || path.starts_with("/api/clip/")
        || path.starts_with("/api/x-bookmarks/")
}

fn parse_host_header(raw: &str) -> Option<(String, Option<u16>)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(rest) = trimmed.strip_prefix('[') {
        let (addr, after) = rest.split_once(']')?;
        let port = if after.is_empty() {
            None
        } else if let Some(p_str) = after.strip_prefix(':') {
            if p_str.is_empty() {
                return None;
            }
            Some(p_str.parse::<u16>().ok()?)
        } else {
            return None;
        };
        return Some((addr.to_ascii_lowercase(), port));
    }
    if let Some((h, p_str)) = trimmed.rsplit_once(':') {
        if h.contains(':') {
            // Bare IPv6 literal without brackets (e.g. "::1")
            return Some((trimmed.to_ascii_lowercase(), None));
        }
        if p_str.is_empty() {
            return None;
        }
        let port = p_str.parse::<u16>().ok()?;
        Some((h.to_ascii_lowercase(), Some(port)))
    } else {
        Some((trimmed.to_ascii_lowercase(), None))
    }
}

fn is_loopback_hostname(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1")
}

fn is_same_loopback_origin(origin: &str, listen_port: u16) -> bool {
    let lower = origin.trim().to_ascii_lowercase();
    let Some(rest) = lower.strip_prefix("http://") else {
        return false;
    };
    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return false;
    }
    let Some((host, port)) = parse_host_header(rest) else {
        return false;
    };
    if !is_loopback_hostname(&host) {
        return false;
    }
    if listen_port > 0 {
        port == Some(listen_port)
    } else {
        port.is_none()
    }
}

/// Validates incoming loopback HTTP requests against DNS rebinding, cross-port local CORS,
/// arbitrary browser origins, and cross-site Sec-Fetch-Site probes.
pub fn check_loopback_request(input: GuardInput<'_>) -> GuardDecision {
    // 1. Host header check (anti-DNS-rebinding)
    let raw_host = input.host.trim();
    if !raw_host.is_empty() {
        let Some((hostname, port)) = parse_host_header(raw_host) else {
            return GuardDecision::deny("invalid_host");
        };
        if !is_loopback_hostname(&hostname) {
            return GuardDecision::deny("invalid_host");
        }
        if input.listen_port > 0
            && let Some(p) = port
            && p != input.listen_port
        {
            return GuardDecision::deny("host_port_mismatch");
        }
    }

    // 2. Origin header check (anti-cross-site & anti-other-local-port)
    let origin = input.origin.trim();
    if !origin.is_empty() {
        if is_same_loopback_origin(origin, input.listen_port) {
            return GuardDecision::allow(Some(origin.to_string()), "same_origin");
        }
        if is_extension_origin(origin) {
            if input.server == ServerKind::McpBridge && is_extension_allowed_path(input.path) {
                return GuardDecision::allow(Some(origin.to_string()), "extension_allowed");
            }
            return GuardDecision::deny("extension_route_forbidden");
        }
        return GuardDecision::deny("origin_forbidden");
    }

    // 3. Sec-Fetch-Site check (no-Origin cross-site form/img/script probes)
    if input.sec_fetch_site.trim().eq_ignore_ascii_case("cross-site") {
        let allow_yt_embed_nav = input.server == ServerKind::BookAssets
            && input.method.eq_ignore_ascii_case("GET")
            && input.path == "/yt-embed"
            && input.sec_fetch_mode.trim().eq_ignore_ascii_case("navigate");
        if !allow_yt_embed_nav {
            return GuardDecision::deny("cross_site_fetch");
        }
    }

    // 4. Default allow for non-browser callers (CLI, curl, native <Image>, AVPlayer, reqwest)
    GuardDecision::allow(None, "no_origin_loopback")
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GuardCase {
        name: String,
        server: String,
        listen_port: u16,
        #[serde(default = "default_method")]
        method: String,
        path: String,
        #[serde(default)]
        host: String,
        #[serde(default)]
        origin: String,
        #[serde(default)]
        sec_fetch_site: String,
        #[serde(default)]
        sec_fetch_mode: String,
        #[serde(default)]
        sec_fetch_dest: String,
        expect_allowed: bool,
        #[serde(default)]
        expect_cors: Option<String>,
        expect_reason: String,
    }

    fn default_method() -> String {
        "GET".to_string()
    }

    #[test]
    fn shared_origin_guard_cases_all_pass() {
        let raw = include_str!("origin_guard_cases.json");
        let cases: Vec<GuardCase> = serde_json::from_str(raw).expect("valid origin_guard_cases.json");
        assert!(cases.len() >= 16, "expected at least 16 declarative cases");
        for c in cases {
            let server = match c.server.as_str() {
                "mcp_bridge" => ServerKind::McpBridge,
                "book_assets" => ServerKind::BookAssets,
                other => panic!("unknown server kind in case '{}': {other}", c.name),
            };
            let decision = check_loopback_request(GuardInput {
                server,
                listen_port: c.listen_port,
                method: &c.method,
                path: &c.path,
                host: &c.host,
                origin: &c.origin,
                sec_fetch_site: &c.sec_fetch_site,
                sec_fetch_mode: &c.sec_fetch_mode,
                sec_fetch_dest: &c.sec_fetch_dest,
            });
            assert_eq!(
                decision.allowed, c.expect_allowed,
                "case '{}' allowed mismatch (reason={})",
                c.name, decision.reason
            );
            assert_eq!(
                decision.cors_allow_origin, c.expect_cors,
                "case '{}' cors mismatch",
                c.name
            );
            assert_eq!(
                decision.reason, c.expect_reason,
                "case '{}' reason mismatch",
                c.name
            );
        }
    }
}
