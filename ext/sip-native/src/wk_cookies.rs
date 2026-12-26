/**
 * [INPUT]: Windows 通过 windows_reader 读取动态页面。depends on src/macos_cookies.m C ABI on macOS, src/windows_cookies.rs (WebView2) on Windows, and serde/serde_json
 * [OUTPUT]: Pinterest 只判断本地会话标记。退出只清理 Pinterest 域。独立登录窗的操作由会话编号绑定。无原生登录窗时返回空地址。回收接口仅供 macOS 的 NSFileManager 桥使用。exports read_all_wk_cookies, clear_platform_wk_cookies, fetch_page_via_wkwebview, open/close/is_open/last_error/current_url native login window helpers, is_reddit_login_or_auth_url, supports_native_cookie_capture, format_chromium_proxy_arg, extract_wechat_token_from_url, extract_platform_cookie (X/Weibo/Jike/Zhihu/Xiaohongshu/Bilibili/Wechat/Reddit), cookie_header_for_host & TED session helpers (extract_ted_cookie_header, ted_cookie_fingerprint), Bilibili session helpers, and YouTube WebKit session bridge
 * [POS]: Native cross-platform WebView cookie bridge in ext/sip-native (WKWebView on macOS, WebView2 on Windows) powering one-click in-app X/Weibo/Jike/Zhihu/Xiaohongshu/Wechat/Reddit/YouTube/Bilibili/TED login without DevTools or Keychain prompts
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use serde::Deserialize;

fn default_cookie_path() -> String {
    "/".to_string()
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WkCookieItem {
    pub name: String,
    pub value: String,
    pub domain: String,
    #[serde(default = "default_cookie_path")]
    pub path: String,
    #[serde(default)]
    pub expires: i64,
    #[serde(default)]
    pub http_only: bool,
    #[serde(default)]
    pub secure: bool,
}

#[cfg(target_os = "macos")]
mod ffi {
    use std::ffi::{CStr, CString};
    use std::os::raw::{c_char, c_int};

    unsafe extern "C" {
        fn sip_read_wk_cookies_json() -> *mut c_char;
        fn sip_clear_wk_cookies(domains_csv: *const c_char) -> c_int;
        fn sip_wk_fetch_page_json(
            url_cstr: *const c_char,
            js_expr_cstr: *const c_char,
            timeout_ms: c_int,
        ) -> *mut c_char;
        fn sip_wk_fetch_page_with_script(
            url_cstr: *const c_char,
            bootstrap_js_cstr: *const c_char,
            js_expr_cstr: *const c_char,
            timeout_ms: c_int,
        ) -> *mut c_char;
        fn sip_open_native_login_window(url_cstr: *const c_char, title_cstr: *const c_char) -> c_int;
        fn sip_close_native_login_window();
        fn sip_native_login_window_is_open() -> c_int;
        fn sip_native_login_last_error() -> *mut c_char;
        fn sip_native_login_current_url() -> *mut c_char;
        fn sip_trash_file_at_path(path_cstr: *const c_char) -> c_int;
        fn sip_free_cstr(ptr: *mut c_char);
    }

    pub fn read_json() -> String {
        unsafe {
            let ptr = sip_read_wk_cookies_json();
            if ptr.is_null() {
                return "[]".to_string();
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            s
        }
    }

    pub fn clear_domains(csv: &str) -> i32 {
        let Ok(c) = CString::new(csv) else {
            return 0;
        };
        unsafe { sip_clear_wk_cookies(c.as_ptr()) as i32 }
    }

    pub fn fetch_page_json(url: &str, js_expr: &str, timeout_ms: i32) -> Option<String> {
        let c_url = CString::new(url).ok()?;
        let c_js = CString::new(js_expr).ok()?;
        unsafe {
            let ptr = sip_wk_fetch_page_json(c_url.as_ptr(), c_js.as_ptr(), timeout_ms as c_int);
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            if s.trim().is_empty() { None } else { Some(s) }
        }
    }

    pub fn fetch_page_with_script(
        url: &str,
        bootstrap_js: &str,
        js_expr: &str,
        timeout_ms: i32,
    ) -> Option<String> {
        let c_url = CString::new(url).ok()?;
        let c_boot = CString::new(bootstrap_js).ok()?;
        let c_js = CString::new(js_expr).ok()?;
        unsafe {
            let ptr = sip_wk_fetch_page_with_script(
                c_url.as_ptr(),
                c_boot.as_ptr(),
                c_js.as_ptr(),
                timeout_ms as c_int,
            );
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            if s.trim().is_empty() { None } else { Some(s) }
        }
    }

    pub fn open_native_login_window(url: &str, title: &str) -> bool {
        let Ok(c_url) = CString::new(url) else {
            return false;
        };
        let Ok(c_title) = CString::new(title) else {
            return false;
        };
        unsafe { sip_open_native_login_window(c_url.as_ptr(), c_title.as_ptr()) != 0 }
    }

    pub fn close_native_login_window() {
        unsafe {
            sip_close_native_login_window();
        }
    }

    pub fn is_native_login_window_open() -> bool {
        unsafe { sip_native_login_window_is_open() != 0 }
    }

    pub fn native_login_last_error() -> Option<String> {
        unsafe {
            let ptr = sip_native_login_last_error();
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
    }

    pub fn native_login_current_url() -> Option<String> {
        unsafe {
            let ptr = sip_native_login_current_url();
            if ptr.is_null() {
                return None;
            }
            let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
            sip_free_cstr(ptr);
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
    }

    pub fn trash_file_at_path(path: &std::path::Path) -> bool {
        let Some(s) = path.to_str() else {
            return false;
        };
        let Ok(c_path) = std::ffi::CString::new(s) else {
            return false;
        };
        unsafe { sip_trash_file_at_path(c_path.as_ptr()) != 0 }
    }
}

#[cfg(target_os = "windows")]
mod ffi {
    pub fn read_json() -> String {
        crate::windows_cookies::read_cookies_json()
    }
    pub fn clear_domains(csv: &str) -> i32 {
        crate::windows_cookies::clear_domains(csv)
    }
    pub fn fetch_page_json(url: &str, js_expr: &str, timeout_ms: i32) -> Option<String> {
        crate::windows_reader::fetch(url, "", js_expr, timeout_ms)
    }
    pub fn fetch_page_with_script(
        url: &str,
        bootstrap_js: &str,
        js_expr: &str,
        timeout_ms: i32,
    ) -> Option<String> {
        crate::windows_reader::fetch(url, bootstrap_js, js_expr, timeout_ms)
    }
    pub fn open_native_login_window(url: &str, title: &str) -> bool {
        crate::windows_cookies::open_native_login_window(url, title)
    }
    pub fn close_native_login_window() {
        crate::windows_cookies::close_native_login_window();
    }
    pub fn is_native_login_window_open() -> bool {
        crate::windows_cookies::is_native_login_window_open()
    }
    pub fn native_login_last_error() -> Option<String> {
        crate::windows_cookies::native_login_last_error()
    }
    pub fn native_login_current_url() -> Option<String> {
        crate::windows_cookies::native_login_current_url()
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod ffi {
    pub fn read_json() -> String {
        "[]".to_string()
    }
    pub fn clear_domains(_csv: &str) -> i32 {
        0
    }
    pub fn fetch_page_json(_url: &str, _js_expr: &str, _timeout_ms: i32) -> Option<String> {
        None
    }
    pub fn fetch_page_with_script(
        _url: &str,
        _bootstrap_js: &str,
        _js_expr: &str,
        _timeout_ms: i32,
    ) -> Option<String> {
        None
    }
    pub fn open_native_login_window(_url: &str, _title: &str) -> bool {
        false
    }
    pub fn close_native_login_window() {}
    pub fn is_native_login_window_open() -> bool {
        false
    }
    pub fn native_login_last_error() -> Option<String> {
        None
    }
    pub fn native_login_current_url() -> Option<String> {
        None
    }
}

pub fn supports_native_cookie_capture() -> bool {
    cfg!(any(target_os = "macos", target_os = "windows"))
}

pub fn native_login_last_error() -> Option<String> {
    ffi::native_login_last_error()
}

pub fn native_login_current_url() -> Option<String> {
    ffi::native_login_current_url()
}

#[cfg(target_os = "macos")]
pub fn trash_file_at_path(path: &std::path::Path) -> bool {
    ffi::trash_file_at_path(path)
}

/// Formats an active proxy URL into a safe Chromium `--proxy-server="..."` argument for WebView2.
/// Rewrites `socks5h://`/`socks4a://` to Chromium's `socks5://`/`socks4://` and rejects flag injection chars.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
pub fn format_chromium_proxy_arg(raw_proxy: &str) -> Option<String> {
    let trimmed = raw_proxy.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().any(|c| {
        c.is_whitespace() || c.is_control() || matches!(c, '"' | '\'' | ';')
    }) {
        return None;
    }
    let normalized = if trimmed.len() >= 10 && trimmed[..10].eq_ignore_ascii_case("socks5h://") {
        format!("socks5://{}", &trimmed[10..])
    } else if trimmed.len() >= 10 && trimmed[..10].eq_ignore_ascii_case("socks4a://") {
        format!("socks4://{}", &trimmed[10..])
    } else {
        trimmed.to_string()
    };
    Some(format!("--proxy-server=\"{normalized}\""))
}

/// Extracts the numeric `token` parameter from a logged-in `mp.weixin.qq.com` URL.
pub fn extract_wechat_token_from_url(url: &str) -> Option<String> {
    let query = url.split_once('?')?.1.split('#').next()?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" && v.len() >= 5 && v.len() <= 20 && v.bytes().all(|b| b.is_ascii_digit()) {
                return Some(v.to_string());
            }
        }
    }
    None
}

#[derive(Default)]
struct NativeLoginSession {
    last_id: u64,
    current: Option<u64>,
}

impl NativeLoginSession {
    fn open(&mut self) -> u64 {
        self.last_id += 1;
        self.current = Some(self.last_id);
        self.last_id
    }

    fn close(&mut self, expected: Option<u64>) -> bool {
        if expected.is_some() && self.current != expected {
            return false;
        }
        self.current = None;
        true
    }
}

static NATIVE_LOGIN: parking_lot::Mutex<NativeLoginSession> =
    parking_lot::const_mutex(NativeLoginSession { last_id: 0, current: None });

pub fn open_native_login_window(url: &str, title: &str) -> Option<u64> {
    let mut session = NATIVE_LOGIN.lock();
    session.close(None);
    ffi::open_native_login_window(url, title).then(|| session.open())
}

pub fn close_native_login_window(expected: Option<u64>) {
    let mut session = NATIVE_LOGIN.lock();
    if session.close(expected) {
        ffi::close_native_login_window();
    }
}

pub(crate) fn with_native_login_session<T>(expected: u64, action: impl FnOnce() -> T) -> Option<T> {
    let session = NATIVE_LOGIN.lock();
    if session.current != Some(expected) || !ffi::is_native_login_window_open() {
        return None;
    }
    Some(action())
}

pub fn is_native_login_window_open() -> bool {
    ffi::is_native_login_window_open()
}

pub fn fetch_page_via_wkwebview(
    url: &str,
    js_expr: &str,
    timeout_ms: i32,
) -> Option<serde_json::Value> {
    let raw = ffi::fetch_page_json(url, js_expr, timeout_ms)?;
    serde_json::from_str::<serde_json::Value>(&raw).ok()
}

pub fn fetch_page_via_wkwebview_with_script(
    url: &str,
    bootstrap_js: &str,
    js_expr: &str,
    timeout_ms: i32,
) -> Option<serde_json::Value> {
    let raw = ffi::fetch_page_with_script(url, bootstrap_js, js_expr, timeout_ms)?;
    serde_json::from_str::<serde_json::Value>(&raw).ok()
}

pub fn read_all_wk_cookies() -> Vec<WkCookieItem> {
    let raw = ffi::read_json();
    serde_json::from_str::<Vec<WkCookieItem>>(&raw).unwrap_or_default()
}

pub fn clear_platform_wk_cookies(platform: &str) -> i32 {
    match platform {
        "pinterest" => ffi::clear_domains("pinterest.com"),
        "x" => ffi::clear_domains("x.com,twitter.com"),
        "weibo" => ffi::clear_domains("weibo.cn,weibo.com,sina.com.cn"),
        "jike" => ffi::clear_domains("okjike.com,ruguoapp.com"),
        "zhihu" => ffi::clear_domains("zhihu.com,zhuanlan.zhihu.com"),
        "xiaohongshu" => ffi::clear_domains("xiaohongshu.com,www.xiaohongshu.com,edith.xiaohongshu.com"),
        "youtube" => ffi::clear_domains("youtube.com,google.com"),
        "bilibili" => ffi::clear_domains("bilibili.com,www.bilibili.com,api.bilibili.com,passport.bilibili.com,space.bilibili.com"),
        "wechat" => ffi::clear_domains("mp.weixin.qq.com"),
        "reddit" => ffi::clear_domains("reddit.com,www.reddit.com,old.reddit.com,oauth.reddit.com,accounts.reddit.com"),
        "ted" => ffi::clear_domains("ted.com,www.ted.com,auth.ted.com,id.ted.com"),
        _ => 0,
    }
}

fn norm_domain(domain: &str) -> String {
    domain.trim().trim_start_matches('.').to_ascii_lowercase()
}

fn domain_matches(domain: &str, target: &str) -> bool {
    let d = norm_domain(domain);
    d == target || d.ends_with(&format!(".{target}"))
}

fn cookie_is_active(c: &WkCookieItem, now: i64) -> bool {
    c.expires == 0 || c.expires > now
}

fn pick_cookie<'a>(
    cookies: &'a [WkCookieItem],
    name: &str,
    preferred_domains: &[&str],
) -> Option<&'a str> {
    let now = now_unix_secs();
    for target in preferred_domains {
        if let Some(found) = cookies.iter().find(|c| {
            c.name.eq_ignore_ascii_case(name)
                && !c.value.trim().is_empty()
                && cookie_is_active(c, now)
                && domain_matches(&c.domain, target)
        }) {
            return Some(found.value.trim());
        }
    }
    None
}

/// Extracts a ready-to-store cookie header for `"x"` or `"weibo"` from WebKit cookies.
/// Returns `None` until the real authenticated session cookie (`auth_token` for X, `SUB` for Weibo) exists.
pub fn extract_platform_cookie(platform: &str, cookies: &[WkCookieItem]) -> Option<String> {
    match platform {
        "x" => {
            let auth = pick_cookie(cookies, "auth_token", &["x.com", "twitter.com"])?;
            if auth.len() < 16 {
                return None;
            }
            let ct0 = pick_cookie(cookies, "ct0", &["x.com", "twitter.com"]);
            match ct0 {
                Some(c) if !c.is_empty() => Some(format!("auth_token={auth}; ct0={c}")),
                _ => Some(format!("auth_token={auth}")),
            }
        }
        "weibo" => {
            let sub = pick_cookie(cookies, "SUB", &["weibo.com", "weibo.cn"])?;
            if sub.len() < 10 {
                return None;
            }
            let has_strong_marker = ["SSOLoginState", "ALF", "SCF"]
                .iter()
                .any(|k| pick_cookie(cookies, k, &["weibo.com", "weibo.cn"]).is_some())
                || pick_cookie(cookies, "MLOGIN", &["weibo.com", "weibo.cn"]) == Some("1");
            let has_real_subp = pick_cookie(cookies, "SUBP", &["weibo.com", "weibo.cn"])
                .is_some_and(|subp| !subp.contains("M72-") && !sub.starts_with("_2AkM"));
            if !has_strong_marker && !has_real_subp {
                return None;
            }
            let mut parts = vec![format!("SUB={sub}")];
            for extra in ["SUBP", "SCF", "ALF", "SSOLoginState", "MLOGIN", "XSRF-TOKEN", "WBPSESS"] {
                if let Some(val) = pick_cookie(cookies, extra, &["weibo.com", "weibo.cn"]) {
                    parts.push(format!("{extra}={val}"));
                }
            }
            Some(parts.join("; "))
        }
        "jike" => {
            let tok = pick_cookie(cookies, "x-jike-access-token", &["okjike.com", "ruguoapp.com"])?;
            if tok.len() < 12 {
                return None;
            }
            let mut parts = vec![format!("x-jike-access-token={tok}")];
            for extra in ["x-jike-refresh-token", "jike_sess", "sensorsdata2015jssdkcross"] {
                if let Some(val) = pick_cookie(cookies, extra, &["okjike.com", "ruguoapp.com"]) {
                    parts.push(format!("{extra}={val}"));
                }
            }
            Some(parts.join("; "))
        }
        "zhihu" => {
            let zc0 = pick_cookie(cookies, "z_c0", &["zhihu.com", "www.zhihu.com", "zhuanlan.zhihu.com"])?;
            if zc0.len() < 12 {
                return None;
            }
            let mut parts = vec![format!("z_c0={zc0}")];
            for extra in ["d_c0", "_xsrf", "KLBRSID", "SESSIONID", "q_c1"] {
                if let Some(val) = pick_cookie(cookies, extra, &["zhihu.com", "www.zhihu.com"]) {
                    parts.push(format!("{extra}={val}"));
                }
            }
            Some(parts.join("; "))
        }
        "xiaohongshu" => {
            let web_sess = pick_cookie(cookies, "web_session", &["www.xiaohongshu.com", "xiaohongshu.com"])?;
            if web_sess.len() < 12 {
                return None;
            }
            let mut parts = vec![format!("web_session={web_sess}")];
            let mut seen = std::collections::HashSet::new();
            seen.insert("web_session".to_string());
            for c in cookies {
                if !domain_matches(&c.domain, "xiaohongshu.com") {
                    continue;
                }
                let name = c.name.trim();
                let val = c.value.trim();
                if name.is_empty() || val.is_empty() || !seen.insert(name.to_string()) {
                    continue;
                }
                parts.push(format!("{name}={val}"));
            }
            Some(parts.join("; "))
        }
        "bilibili" => {
            let sess = pick_cookie(cookies, "SESSDATA", &["bilibili.com", "www.bilibili.com", "api.bilibili.com"])?;
            if sess.len() < 12 {
                return None;
            }
            let mut parts = vec![format!("SESSDATA={sess}")];
            let mut seen = std::collections::HashSet::new();
            seen.insert("SESSDATA".to_string());
            for extra in [
                "bili_jct",
                "DedeUserID",
                "DedeUserID__ckMd5",
                "buvid3",
                "buvid4",
                "b_nut",
                "sid",
                "bili_ticket",
                "bili_ticket_expires",
            ] {
                if let Some(val) = pick_cookie(cookies, extra, &["bilibili.com", "www.bilibili.com"]) {
                    if seen.insert(extra.to_string()) {
                        parts.push(format!("{extra}={val}"));
                    }
                }
            }
            Some(parts.join("; "))
        }
        "wechat" => {
            let sid = pick_cookie(cookies, "slave_sid", &["mp.weixin.qq.com"])?;
            let user = pick_cookie(cookies, "slave_user", &["mp.weixin.qq.com"])?;
            if sid.len() < 12 || user.is_empty() {
                return None;
            }
            let mut parts = vec![format!("slave_sid={sid}"), format!("slave_user={user}")];
            let mut seen = std::collections::HashSet::new();
            seen.insert("slave_sid".to_string());
            seen.insert("slave_user".to_string());
            for c in cookies {
                if !domain_matches(&c.domain, "mp.weixin.qq.com") {
                    continue;
                }
                let name = c.name.trim();
                let val = c.value.trim();
                if name.is_empty() || val.is_empty() || !seen.insert(name.to_string()) {
                    continue;
                }
                parts.push(format!("{name}={val}"));
            }
            Some(parts.join("; "))
        }
        "reddit" => {
            let reddit_domains = ["reddit.com", "www.reddit.com", "old.reddit.com"];
            let now = now_unix_secs();
            let has_session = pick_cookie(cookies, "reddit_session", &reddit_domains)
                .is_some_and(reddit_session_is_authenticated);
            let has_authed_token_v2 = pick_cookie(cookies, "token_v2", &reddit_domains)
                .is_some_and(reddit_token_v2_is_authenticated);
            if !has_session && !has_authed_token_v2 {
                return None;
            }
            let mut parts = Vec::new();
            let mut seen = std::collections::HashSet::new();
            for priority in [
                "reddit_session",
                "token_v2",
                "session_tracker",
                "csv",
                "edgebucket",
                "loid",
                "over18",
            ] {
                if let Some(val) = pick_cookie(cookies, priority, &reddit_domains) {
                    if seen.insert(priority.to_ascii_lowercase()) {
                        parts.push(format!("{priority}={val}"));
                    }
                }
            }
            for c in cookies {
                if !domain_matches(&c.domain, "reddit.com") || !cookie_is_active(c, now) {
                    continue;
                }
                let name = c.name.trim();
                let val = c.value.trim();
                if name.is_empty()
                    || val.is_empty()
                    || !seen.insert(name.to_ascii_lowercase())
                {
                    continue;
                }
                parts.push(format!("{name}={val}"));
            }
            if parts.is_empty() {
                None
            } else {
                Some(parts.join("; "))
            }
        }
        _ => None,
    }
}

/// Validates that a `reddit_session` cookie matches the authenticated `<uid>,<ts>,<sig>` format
/// (with optional URL-encoded commas `%2C`).
fn reddit_session_is_authenticated(val: &str) -> bool {
    let trimmed = val.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized = trimmed.replace("%2C", ",").replace("%2c", ",");
    let mut parts = normalized.split(',');
    let Some(uid) = parts.next().map(str::trim) else {
        return false;
    };
    let Some(ts) = parts.next().map(str::trim) else {
        return false;
    };
    let Some(sig) = parts.next().map(str::trim) else {
        return false;
    };
    if uid.is_empty() || !uid.bytes().all(|b| b.is_ascii_digit()) || uid.bytes().all(|b| b == b'0')
    {
        return false;
    }
    !ts.is_empty() && sig.len() >= 8
}

/// Decodes a JWT `token_v2` payload and verifies it belongs to a signed-in Reddit account
/// (`sub`, `lid`, or `aid` starting with `"t2_"`), rejecting anonymous guest, logged-out, or expired tokens.
pub(crate) fn reddit_token_v2_is_authenticated(token: &str) -> bool {
    let mut segs = token.trim().split('.');
    let _header = segs.next();
    let Some(payload_b64) = segs.next() else {
        return false;
    };
    if segs.next().is_none() || payload_b64.len() < 8 {
        return false;
    }
    let Some(decoded) = decode_base64url_to_string(payload_b64) else {
        return false;
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&decoded) else {
        return false;
    };
    if json.get("logged_in").and_then(|v| v.as_bool()) == Some(false) {
        return false;
    }
    if json.get("sub").and_then(|v| v.as_str()).is_some_and(|s| {
        let low = s.to_ascii_lowercase();
        low == "lo" || low.starts_with("lo_")
    }) {
        return false;
    }
    if json
        .get("exp")
        .and_then(|v| v.as_i64())
        .is_some_and(|exp| exp > 0 && exp <= now_unix_secs())
    {
        return false;
    }
    let is_t2 = |key: &str| {
        json.get(key)
            .and_then(|v| v.as_str())
            .is_some_and(|s| s.starts_with("t2_") && s.len() > 3)
    };
    is_t2("sub") || is_t2("lid") || is_t2("aid")
}

/// Returns `true` when the login window is still on a Reddit login/challenge page or a third-party
/// OAuth / verification host (Google, Apple, Cloudflare, etc.) and auto-capture must wait.
pub fn is_reddit_login_or_auth_url(raw_url: &str) -> bool {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("about:blank") {
        return true;
    }
    let Ok(url) = reqwest::Url::parse(trimmed) else {
        return true;
    };
    let Some(host) = url.host_str().map(|h| h.trim_end_matches('.').to_ascii_lowercase()) else {
        return true;
    };
    if host != "reddit.com" && !host.ends_with(".reddit.com") {
        return true;
    }
    if host == "accounts.reddit.com" {
        return true;
    }
    let path = url.path().to_ascii_lowercase();
    [
        "/login",
        "/register",
        "/account/login",
        "/account/register",
        "/account/sso",
        "/challenge",
        "/verification",
        "/auth",
        "/sso",
        "/svc/shreddit/account",
    ]
    .iter()
    .any(|prefix| path.starts_with(prefix))
}

fn decode_base64url_to_string(input: &str) -> Option<String> {
    let mut vals = Vec::with_capacity(input.len());
    for b in input.bytes() {
        let v = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            b'=' => break,
            _ => return None,
        };
        vals.push(v);
    }
    let mut out = Vec::with_capacity((vals.len() * 3) / 4);
    let mut i = 0;
    while i + 1 < vals.len() {
        let a = vals[i];
        let b = vals[i + 1];
        out.push((a << 2) | (b >> 4));
        if i + 2 < vals.len() {
            let c = vals[i + 2];
            out.push((b << 4) | (c >> 2));
            if i + 3 < vals.len() {
                let d = vals[i + 3];
                out.push((c << 6) | d);
            }
        }
        i += 4;
    }
    String::from_utf8(out).ok()
}

fn is_youtube_or_google_domain(domain: &str) -> bool {
    domain_matches(domain, "youtube.com") || domain_matches(domain, "google.com")
}

fn now_unix_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

// -- Pinterest 本机会话标记与请求头提取。仅在登录态接口和搜索接口使用。 --
pub(crate) fn has_pinterest_session(cookies: &[WkCookieItem]) -> bool {
    let domains = &["pinterest.com"];
    pick_cookie(cookies, "_auth", domains) == Some("1")
        && pick_cookie(cookies, "_pinterest_sess", domains).is_some()
}

pub(crate) fn extract_pinterest_session_headers_from(
    cookies: &[WkCookieItem],
    now_secs: i64,
) -> Option<(String, String)> {
    let active_on = |name: &str| {
        cookies.iter().find_map(|c| {
            if c.name.eq_ignore_ascii_case(name)
                && !c.value.trim().is_empty()
                && cookie_is_active(c, now_secs)
                && domain_matches(&c.domain, "pinterest.com")
            {
                Some(c.value.trim())
            } else {
                None
            }
        })
    };
    if active_on("_auth") != Some("1") || active_on("_pinterest_sess").is_none() {
        return None;
    }
    let csrf = active_on("csrftoken")?.to_string();
    let cookie_header = cookie_header_for_host(cookies, "www.pinterest.com", "/", now_secs)?;
    Some((cookie_header, csrf))
}

pub(crate) fn extract_pinterest_session_headers() -> Option<(String, String)> {
    extract_pinterest_session_headers_from(&read_all_wk_cookies(), now_unix_secs())
}

/// Returns true iff Sip's shared WKWebView cookie store holds an active YouTube login session.
pub fn has_youtube_login_cookies(cookies: &[WkCookieItem]) -> bool {
    let now = now_unix_secs();
    let active = |c: &WkCookieItem| c.expires == 0 || c.expires > now;
    let has_login = cookies.iter().any(|c| {
        c.name == "LOGIN_INFO"
            && !c.value.trim().is_empty()
            && domain_matches(&c.domain, "youtube.com")
            && active(c)
    });
    let has_auth = cookies.iter().any(|c| {
        matches!(
            c.name.as_str(),
            "SAPISID" | "__Secure-3PAPISID" | "SID" | "__Secure-1PSID"
        ) && !c.value.trim().is_empty()
            && domain_matches(&c.domain, "youtube.com")
            && active(c)
    });
    has_login && has_auth
}

pub fn youtube_signed_in() -> bool {
    has_youtube_login_cookies(&read_all_wk_cookies())
}

/// Extracts a Cookie header string for `www.youtube.com` requests when signed in.
pub fn extract_youtube_cookie_header() -> Option<String> {
    let cookies = read_all_wk_cookies();
    if !has_youtube_login_cookies(&cookies) {
        return None;
    }
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let mut parts = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for c in &cookies {
        if !domain_matches(&c.domain, "youtube.com") {
            continue;
        }
        if c.expires != 0 && c.expires <= now_secs {
            continue;
        }
        let name = c.name.trim();
        let val = c.value.trim();
        if name.is_empty() || val.is_empty() || !seen.insert(name.to_string()) {
            continue;
        }
        parts.push(format!("{name}={val}"));
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("; "))
    }
}

pub fn extract_bilibili_cookie() -> Option<String> {
    extract_platform_cookie("bilibili", &read_all_wk_cookies())
}

pub fn bilibili_signed_in() -> bool {
    extract_bilibili_cookie().is_some()
}

/// Builds a strictly scoped HTTP `Cookie` header for `host` and `path`:
/// - excludes expired cookies (`expires > 0 && expires <= now`),
/// - enforces `__Host-` and host-only domain rules (so `auth.ted.com` cookies never leak to `www.ted.com`),
/// - prefers the most specific domain & longest path when duplicate cookie names exist.
pub fn cookie_header_for_host(
    cookies: &[WkCookieItem],
    host: &str,
    path: &str,
    now_secs: i64,
) -> Option<String> {
    let target_host = host.trim().to_ascii_lowercase();
    let target_path = if path.trim().is_empty() { "/" } else { path.trim() };
    let mut best: std::collections::BTreeMap<String, (usize, usize, String)> =
        std::collections::BTreeMap::new();

    for c in cookies {
        let name = c.name.trim();
        let val = c.value.trim();
        if name.is_empty() || val.is_empty() {
            continue;
        }
        if c.expires > 0 && c.expires <= now_secs {
            continue;
        }
        let raw_domain = c.domain.trim().to_ascii_lowercase();
        let clean_domain = raw_domain.trim_start_matches('.');
        if clean_domain.is_empty() {
            continue;
        }
        let host_only = name.starts_with("__Host-") || !raw_domain.starts_with('.');
        let domain_ok = if host_only {
            target_host == clean_domain
        } else {
            target_host == clean_domain || target_host.ends_with(&format!(".{clean_domain}"))
        };
        if !domain_ok {
            continue;
        }
        let c_path = if c.path.trim().is_empty() { "/" } else { c.path.trim() };
        let path_ok = c_path == "/"
            || target_path == c_path
            || (target_path.starts_with(c_path)
                && (c_path.ends_with('/')
                    || target_path.as_bytes().get(c_path.len()) == Some(&b'/')));
        if !path_ok {
            continue;
        }
        let dom_spec = clean_domain.len() + if host_only { 1000 } else { 0 };
        let path_spec = c_path.len();
        let replace = match best.get(name) {
            None => true,
            Some((prev_dom, prev_path, _)) => (dom_spec, path_spec) > (*prev_dom, *prev_path),
        };
        if replace {
            best.insert(name.to_string(), (dom_spec, path_spec, val.to_string()));
        }
    }

    if best.is_empty() {
        return None;
    }
    let parts: Vec<String> = best.into_iter().map(|(k, (_, _, v))| format!("{k}={v}")).collect();
    Some(parts.join("; "))
}

/// Extracts a host-scoped Cookie header for TED (`www.ted.com` by default) from WebKit cookies.
pub fn extract_ted_cookie_header(host: &str) -> Option<String> {
    let cookies = read_all_wk_cookies();
    cookie_header_for_host(&cookies, host, "/", now_unix_secs())
}

/// Returns a stable fingerprint of active `ted.com` cookies so status refresh can skip redundant network probes.
pub fn ted_cookie_fingerprint() -> String {
    let cookies = read_all_wk_cookies();
    let now = now_unix_secs();
    let mut items: Vec<String> = cookies
        .into_iter()
        .filter(|c| {
            domain_matches(&c.domain, "ted.com")
                && !c.name.trim().is_empty()
                && (c.expires == 0 || c.expires > now)
        })
        .map(|c| format!("{}:{}={}", norm_domain(&c.domain), c.name.trim(), c.value.trim()))
        .collect();
    items.sort();
    items.join("|")
}

/// Formats YouTube + Google WebKit cookies into a Netscape cookie jar for `yt-dlp --cookies`.
pub fn format_youtube_netscape_jar(cookies: &[WkCookieItem]) -> String {
    let mut out = String::from("# Netscape HTTP Cookie File\n");
    for c in cookies {
        if !is_youtube_or_google_domain(&c.domain) || c.name.trim().is_empty() {
            continue;
        }
        let raw_domain = c.domain.trim().trim_start_matches('.');
        let host_only = c.name.starts_with("__Host-")
            || raw_domain.starts_with("www.")
            || raw_domain.starts_with("accounts.")
            || raw_domain.starts_with("m.");
        let (out_domain, include_subdomains) = if host_only {
            (raw_domain.to_string(), false)
        } else {
            (format!(".{raw_domain}"), true)
        };
        let clean = |s: &str| s.replace(['\t', '\n', '\r'], "");
        let path = if c.path.trim().is_empty() { "/" } else { c.path.trim() };
        out.push_str(&format!(
            "{}{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            if c.http_only { "#HttpOnly_" } else { "" },
            out_domain,
            if include_subdomains { "TRUE" } else { "FALSE" },
            clean(path),
            if c.secure { "TRUE" } else { "FALSE" },
            c.expires.max(0),
            clean(&c.name),
            clean(&c.value),
        ));
    }
    out
}

/// Writes a private (`0600`) temporary Netscape cookie jar for one `yt-dlp` job, or `None` when not signed in.
/// Caller (`subcast-core`) deletes the file immediately after the job ends.
pub fn write_youtube_temp_cookie_file() -> Option<std::path::PathBuf> {
    let cookies = read_all_wk_cookies();
    if !has_youtube_login_cookies(&cookies) {
        return None;
    }
    let text = format_youtube_netscape_jar(&cookies);
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let path = std::env::temp_dir().join(format!(
        "sip-yt-{}-{}-{}.txt",
        std::process::id(),
        now_unix_secs(),
        seq
    ));
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::OpenOptionsExt;
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .ok()?;
        f.write_all(text.as_bytes()).ok()?;
    }
    #[cfg(not(unix))]
    {
        std::fs::write(&path, text).ok()?;
    }
    Some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk(name: &str, value: &str, domain: &str, http_only: bool) -> WkCookieItem {
        WkCookieItem {
            name: name.into(),
            value: value.into(),
            domain: domain.into(),
            path: "/".into(),
            expires: 0,
            http_only,
            secure: true,
        }
    }

    #[test]
    fn pinterest_session_requires_active_first_party_markers() {
        let mut cookies = vec![mk("_pinterest_sess", "sample", ".pinterest.com", true)];
        assert!(!has_pinterest_session(&cookies));
        cookies.push(mk("_auth", "1", "notpinterest.com", false));
        assert!(!has_pinterest_session(&cookies));
        cookies.push(mk("_auth", "0", ".pinterest.com", false));
        assert!(!has_pinterest_session(&cookies));
        cookies[2].value = "1".into();
        assert!(has_pinterest_session(&cookies));
        cookies[0].expires = 1;
        assert!(!has_pinterest_session(&cookies));
    }

    #[test]
    fn pinterest_session_headers_require_auth_sess_and_csrf() {
        let now = 1_800_000_000_i64;
        let mk_exp = |name: &str, value: &str, domain: &str, expires: i64| WkCookieItem {
            name: name.into(),
            value: value.into(),
            domain: domain.into(),
            path: "/".into(),
            expires,
            http_only: false,
            secure: true,
        };
        let mut cookies = vec![
            mk_exp("_pinterest_sess", "sess_ok", ".pinterest.com", now + 3600),
            mk_exp("_auth", "1", ".pinterest.com", now + 3600),
            mk_exp("other_site", "secret", ".example.org", now + 3600),
            mk_exp("expired", "old", ".pinterest.com", now - 10),
        ];
        // 缺少 csrftoken 时返回 None
        assert!(extract_pinterest_session_headers_from(&cookies, now).is_none());

        cookies.push(mk_exp("csrftoken", "csrf_123", ".pinterest.com", now + 3600));
        let (header, csrf) = extract_pinterest_session_headers_from(&cookies, now).unwrap();
        assert_eq!(csrf, "csrf_123");
        assert!(header.contains("_pinterest_sess=sess_ok"));
        assert!(header.contains("_auth=1"));
        assert!(header.contains("csrftoken=csrf_123"));
        assert!(!header.contains("other_site"));
        assert!(!header.contains("expired"));

        // _auth != 1 或已过期则返回 None
        cookies[1].value = "0".into();
        assert!(extract_pinterest_session_headers_from(&cookies, now).is_none());
        cookies[1].value = "1".into();
        cookies[0].expires = now - 1;
        assert!(extract_pinterest_session_headers_from(&cookies, now).is_none());
    }

    #[test]
    fn stale_native_login_close_cannot_cancel_new_session() {
        let mut session = NativeLoginSession::default();
        let cancelled = session.open();
        let active = session.open();
        assert!(!session.close(Some(cancelled)));
        assert_eq!(session.current, Some(active));
        assert!(session.close(Some(active)));
        assert_eq!(session.current, None);
    }

    #[test]
    fn extracts_x_httponly_auth_token_and_prefers_x_com_ct0() {
        let cookies = vec![
            mk("ct0", "old_twitter_ct0", ".twitter.com", false),
            mk("ct0", "fresh_x_ct0_999", ".x.com", false),
            mk("auth_token", "0123456789abcdef0123456789abcdef", ".x.com", true),
            mk("guest_id", "v1%3A123", ".x.com", false),
        ];
        let got = extract_platform_cookie("x", &cookies).unwrap();
        assert_eq!(got, "auth_token=0123456789abcdef0123456789abcdef; ct0=fresh_x_ct0_999");
    }

    #[test]
    fn ignores_x_guest_cookies_without_auth_token() {
        let cookies = vec![
            mk("ct0", "guest_csrf_token", ".x.com", false),
            mk("guest_id", "v1%3A123", ".x.com", false),
        ];
        assert_eq!(extract_platform_cookie("x", &cookies), None);
    }

    #[test]
    fn extracts_weibo_sub_and_prefers_weibo_com() {
        let cookies = vec![
            mk("SUB", "_2A25_weibo_cn_alt", ".weibo.cn", true),
            mk("SUB", "_2A25_weibo_com_fresh", ".weibo.com", true),
            mk("SUBP", "0033WrSXqPxfM725", ".weibo.com", false),
            mk("XSRF-TOKEN", "tok123", ".weibo.com", false),
            mk("WBPSESS", "sess_xyz", ".weibo.com", true),
        ];
        let got = extract_platform_cookie("weibo", &cookies).unwrap();
        assert_eq!(
            got,
            "SUB=_2A25_weibo_com_fresh; SUBP=0033WrSXqPxfM725; XSRF-TOKEN=tok123; WBPSESS=sess_xyz"
        );
    }

    #[test]
    fn ignores_weibo_guest_sub_and_visitor_subp() {
        let guest_only = vec![
            mk("SUB", "_2AkMWguestVisitorToken123456", ".weibo.com", true),
            mk("SUBP", "0033WrSXqPxfM72-Ws9jqgMF55529P9D9WW_guest", ".weibo.com", false),
            mk("XSRF-TOKEN", "guest_xsrf", ".weibo.com", false),
        ];
        assert_eq!(extract_platform_cookie("weibo", &guest_only), None);
    }

    #[test]
    fn extracts_zhihu_zc0_cookie() {
        let cookies = vec![
            mk("z_c0", "2|1:0|10:1797200000|4:z_c0|demo_token_val", ".zhihu.com", true),
            mk("d_c0", "ABC_dc0_val", ".zhihu.com", false),
        ];
        let header = extract_platform_cookie("zhihu", &cookies).unwrap();
        assert!(header.contains("z_c0=2|1:0|"));
        assert!(header.contains("d_c0=ABC_dc0_val"));
    }

    #[test]
    fn extracts_xiaohongshu_web_session_cookie() {
        let missing_session = vec![mk("a1", "abc1234567890", ".xiaohongshu.com", false)];
        assert_eq!(extract_platform_cookie("xiaohongshu", &missing_session), None);

        let valid = vec![
            mk("web_session", "040069b1a2c3d4e5f6070809", ".xiaohongshu.com", true),
            mk("a1", "190a1b2c3d4e5", ".xiaohongshu.com", false),
            mk("webId", "wid123", ".xiaohongshu.com", false),
        ];
        let header = extract_platform_cookie("xiaohongshu", &valid).unwrap();
        assert!(header.contains("web_session=040069b1a2c3d4e5f6070809"));
        assert!(header.contains("a1=190a1b2c3d4e5"));
        assert!(header.contains("webId=wid123"));
    }

    #[test]
    fn extracts_wechat_mp_cookie() {
        let incomplete = vec![mk("slave_user", "gh_abc123", "mp.weixin.qq.com", true)];
        assert_eq!(extract_platform_cookie("wechat", &incomplete), None);

        let valid = vec![
            mk("slave_sid", "AbCdEfGhIjKlMnOpQrStUvWx", "mp.weixin.qq.com", true),
            mk("slave_user", "gh_abc123", "mp.weixin.qq.com", true),
            mk("bizuin", "3008229483", "mp.weixin.qq.com", true),
        ];
        let header = extract_platform_cookie("wechat", &valid).unwrap();
        assert!(header.contains("slave_sid=AbCdEfGhIjKlMnOpQrStUvWx"));
        assert!(header.contains("slave_user=gh_abc123"));
        assert!(header.contains("bizuin=3008229483"));
    }

    #[test]
    fn detects_and_formats_youtube_netscape_cookies() {
        let guest = vec![mk("VISITOR_INFO1_LIVE", "abc", ".youtube.com", true)];
        assert!(!has_youtube_login_cookies(&guest));

        let authed = vec![
            mk("LOGIN_INFO", "AFmmF2swRQIhALtest", ".youtube.com", true),
            mk("SAPISID", "sapisid_test_val", ".youtube.com", false),
            mk("SID", "google_sid", ".google.com", false),
            mk("other", "ignore_me", ".example.com", false),
        ];
        assert!(has_youtube_login_cookies(&authed));
        let jar = format_youtube_netscape_jar(&authed);
        assert!(jar.starts_with("# Netscape HTTP Cookie File\n"));
        assert!(jar.contains("#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tLOGIN_INFO\tAFmmF2swRQIhALtest\n"));
        assert!(jar.contains(".youtube.com\tTRUE\t/\tTRUE\t0\tSAPISID\tsapisid_test_val\n"));
        assert!(jar.contains(".google.com\tTRUE\t/\tTRUE\t0\tSID\tgoogle_sid\n"));
        assert!(!jar.contains("example.com"));
    }

    #[test]
    fn extracts_reddit_authenticated_cookies_and_rejects_guest_tokens() {
        // Guest token_v2 payload: {"sub":"lo_guest123","exp":1999999999}
        let guest_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJsb19ndWVzdDEyMyIsImV4cCI6MTk5OTk5OTk5OX0.sig";
        let guest = vec![
            mk("token_v2", guest_jwt, ".reddit.com", true),
            mk("loid", "00000000001234", ".reddit.com", false),
        ];
        assert_eq!(extract_platform_cookie("reddit", &guest), None);

        // Authenticated token_v2 payload: {"sub":"t2_abc99","exp":1999999999}
        let authed_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0Ml9hYmM5OSIsImV4cCI6MTk5OTk5OTk5OX0.sig";
        let authed_by_jwt = vec![
            mk("token_v2", authed_jwt, ".reddit.com", true),
            mk("session_tracker", "sess_track_val", ".reddit.com", false),
        ];
        let header_jwt = extract_platform_cookie("reddit", &authed_by_jwt).unwrap();
        assert!(header_jwt.contains(&format!("token_v2={authed_jwt}")));
        assert!(header_jwt.contains("session_tracker=sess_track_val"));

        // Authenticated token_v2 payload (current Reddit web format): {"sub":"user","lid":"t2_cxah4oy9","aid":"t2_cxah4oy9"}
        let authed_lid_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIiwibGlkIjoidDJfY3hhaDRveTkiLCJhaWQiOiJ0Ml9jeGFoNG95OSJ9.sig";
        let authed_by_lid = vec![mk("token_v2", authed_lid_jwt, ".reddit.com", true)];
        let header_lid = extract_platform_cookie("reddit", &authed_by_lid).unwrap();
        assert!(header_lid.contains(&format!("token_v2={authed_lid_jwt}")));

        // Authenticated via reddit_session HttpOnly cookie
        let authed_by_session = vec![
            mk("reddit_session", "12345678,2026-12-18T00:00:00,abcdef0123456789", ".reddit.com", true),
            mk("csv", "2", ".reddit.com", false),
        ];
        let header_sess = extract_platform_cookie("reddit", &authed_by_session).unwrap();
        assert!(header_sess.contains("reddit_session=12345678"));
        assert!(header_sess.contains("csv=2"));

        // URL-encoded valid reddit_session cookie
        let encoded_session = vec![mk(
            "reddit_session",
            "12345678%2C2026-12-18T00%3A00%3A00%2Cabcdef0123456789",
            ".reddit.com",
            true,
        )];
        assert!(extract_platform_cookie("reddit", &encoded_session).is_some());

        // Reject malformed / placeholder reddit_session values
        for bad_sess in [
            "placeholder_session_value",
            "0,2026-12-18,abcdef012345",
            "0000,2026-12-18,abcdef012345",
            "deleted,2026-12-18,abcdef012345",
            "12345678,2026-12-18,short",
        ] {
            let cookies = vec![mk("reddit_session", bad_sess, ".reddit.com", true)];
            assert_eq!(extract_platform_cookie("reddit", &cookies), None, "should reject {bad_sess}");
        }

        // Reject expired reddit_session cookie
        let expired_sess = vec![WkCookieItem {
            name: "reddit_session".into(),
            value: "12345678,2026-12-18T00:00:00,abcdef0123456789".into(),
            domain: ".reddit.com".into(),
            path: "/".into(),
            expires: 1_700_000_000,
            http_only: true,
            secure: true,
        }];
        assert_eq!(extract_platform_cookie("reddit", &expired_sess), None);

        // Reject expired token_v2 payload: {"sub":"t2_abc99","exp":1700000000}
        let expired_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0Ml9hYmM5OSIsImV4cCI6MTcwMDAwMDAwMH0.sig";
        assert_eq!(
            extract_platform_cookie("reddit", &[mk("token_v2", expired_jwt, ".reddit.com", true)]),
            None
        );

        // Reject logged-out token_v2 even if stale lid exists: {"sub":"lo_123","lid":"t2_stale"}
        let stale_lo_jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJsb18xMjMiLCJsaWQiOiJ0Ml9zdGFsZSJ9.sig";
        assert_eq!(
            extract_platform_cookie("reddit", &[mk("token_v2", stale_lo_jwt, ".reddit.com", true)]),
            None
        );
    }

    #[test]
    fn detects_reddit_login_and_auth_urls() {
        for url in [
            "",
            "about:blank",
            "https://www.reddit.com/login/",
            "https://www.reddit.com/account/login",
            "https://accounts.reddit.com/login",
            "https://www.reddit.com/svc/shreddit/account/login",
            "https://accounts.google.com/o/oauth2/auth",
            "https://appleid.apple.com/auth/authorize",
            "https://challenges.cloudflare.com/cdn-cgi/challenge-platform",
        ] {
            assert!(is_reddit_login_or_auth_url(url), "expected auth URL: {url}");
        }
        for url in [
            "https://www.reddit.com/",
            "https://www.reddit.com/?feed=home",
            "https://www.reddit.com/r/LocalLLaMA/",
            "https://old.reddit.com/",
        ] {
            assert!(!is_reddit_login_or_auth_url(url), "expected non-auth URL: {url}");
        }
    }

    #[test]
    fn cookie_header_for_host_filters_expired_host_only_and_google() {
        let now = 1_800_000_000_i64;
        let cookies = vec![
            WkCookieItem {
                name: "_ted_session".into(),
                value: "sess_root".into(),
                domain: ".ted.com".into(),
                path: "/".into(),
                expires: now + 3600,
                http_only: true,
                secure: true,
            },
            WkCookieItem {
                name: "auth_only".into(),
                value: "secret_auth".into(),
                domain: "auth.ted.com".into(),
                path: "/".into(),
                expires: 0,
                http_only: true,
                secure: true,
            },
            WkCookieItem {
                name: "__Host-csrf".into(),
                value: "host_token".into(),
                domain: ".ted.com".into(),
                path: "/".into(),
                expires: 0,
                http_only: false,
                secure: true,
            },
            WkCookieItem {
                name: "expired_tok".into(),
                value: "old".into(),
                domain: ".ted.com".into(),
                path: "/".into(),
                expires: now - 10,
                http_only: false,
                secure: true,
            },
            WkCookieItem {
                name: "SID".into(),
                value: "google_sid".into(),
                domain: ".google.com".into(),
                path: "/".into(),
                expires: 0,
                http_only: false,
                secure: true,
            },
        ];
        let hdr = cookie_header_for_host(&cookies, "www.ted.com", "/", now).unwrap();
        assert!(hdr.contains("_ted_session=sess_root"));
        assert!(!hdr.contains("auth_only="));
        assert!(!hdr.contains("__Host-csrf="));
        assert!(!hdr.contains("expired_tok="));
        assert!(!hdr.contains("SID=google_sid"));
    }

    #[test]
    fn formats_chromium_proxy_arg_and_rejects_injection() {
        assert_eq!(format_chromium_proxy_arg(""), None);
        assert_eq!(format_chromium_proxy_arg("   "), None);
        assert_eq!(
            format_chromium_proxy_arg("http://127.0.0.1:7897"),
            Some("--proxy-server=\"http://127.0.0.1:7897\"".to_string())
        );
        assert_eq!(
            format_chromium_proxy_arg("socks5h://127.0.0.1:1080"),
            Some("--proxy-server=\"socks5://127.0.0.1:1080\"".to_string())
        );
        assert_eq!(
            format_chromium_proxy_arg("SOCKS4A://127.0.0.1:1081"),
            Some("--proxy-server=\"socks4://127.0.0.1:1081\"".to_string())
        );
        assert_eq!(format_chromium_proxy_arg("http://127.0.0.1:7897 --disable-gpu"), None);
        assert_eq!(format_chromium_proxy_arg("http://127.0.0.1:7897\";evil"), None);
    }

    #[test]
    fn extracts_wechat_token_from_url() {
        assert_eq!(
            extract_wechat_token_from_url("https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=123456789"),
            Some("123456789".to_string())
        );
        assert_eq!(
            extract_wechat_token_from_url("https://mp.weixin.qq.com/cgi-bin/home?token=987654#top"),
            Some("987654".to_string())
        );
        assert_eq!(extract_wechat_token_from_url("https://mp.weixin.qq.com/"), None);
        assert_eq!(extract_wechat_token_from_url("https://mp.weixin.qq.com/?token=123"), None);
        assert_eq!(extract_wechat_token_from_url("https://mp.weixin.qq.com/?token=abc12345"), None);
    }
}
