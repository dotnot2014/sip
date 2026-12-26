//! [INPUT]: 本轮 JPEG 附件透传给 OAR。调试版设置 SUBCAST_TEST_AGENT_DIR 时只认测试目录内的程序。其余读取用户路径、系统代理、语言和并发设置。
//! [OUTPUT]: installed 只查安装路径，detect 另查版本与登录状态。提供本机工具目录、登录状态、模型查询、流式问答、独立生图和退出清理。
//! [POS]: Claude 每轮使用独立进程，历史仅由调用方提供。桌面端与命令行共用此入口。OAR 负责进程池和协议。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md

use anyhow::{Result, anyhow};
use oar::local::{self, Agent, Login, Pool, PoolOptions, Prompt, QueueEvent, SearchPath, Target};
pub use oar::local::{ImageResponse, Model as AgentModel};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, atomic::AtomicBool},
    time::{Duration, Instant},
};

// Keep Sip's public enum, catalog order and concurrency policy independent of
// new OAR profiles. Identifiers, aliases, executable names and labels live in OAR.
macro_rules! sip_agents {
    ($($kind:ident),+ $(,)?) => {
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
        #[serde(into = "Agent")]
        pub enum Kind { $($kind),+ }

        impl Kind {
            pub const ALL: [Self; 23] = [$(Self::$kind),+];
        }

        impl From<Kind> for Agent {
            fn from(kind: Kind) -> Self {
                match kind { $(Kind::$kind => Self::$kind),+ }
            }
        }
    };
}

sip_agents! {
    Claude, Codex, Antigravity, Gemini, Qwen, Kimi, Opencode, Copilot, Cursor,
    Grok, Dsh, Codebuddy, Kilo, Mimo, Goose, Kiro, Auggie, Droid, Cline, Hermes,
    Devin, Omp, QoderCn,
}

impl Kind {
    pub fn parse(input: &str) -> Option<Self> {
        let key = input.trim().to_ascii_lowercase();
        let profile = Agent::parse(key.strip_prefix("cli-").unwrap_or(&key))?;
        Self::ALL.into_iter().find(|&kind| Agent::from(kind) == profile)
    }

    pub fn id(self) -> &'static str {
        Agent::from(self).id()
    }

    pub fn exe(self) -> &'static str {
        Agent::from(self).exe()
    }

    pub fn max_parallel(self) -> usize {
        max_parallel_limit()
    }
}

pub fn display(kind: Kind) -> &'static str {
    Agent::from(kind).name()
}

/// The settings page uses Sip's identifiers and localized descriptions.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalogItem {
    pub id: String,
    pub kind: Kind,
    pub name: &'static str,
    pub exe: &'static str,
    pub login_command: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub login_slash: Option<&'static str>,
    pub install_command: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub windows_install_command: Option<&'static str>,
    pub docs_url: &'static str,
    pub summary: &'static str,
}

pub fn catalog_meta(kind: Kind) -> AgentCatalogItem {
    let setup = Agent::from(kind).setup();
    let summary = match kind {
        Kind::Claude => "Anthropic 官方编程助手，支持 stream-json 长连接",
        Kind::Codex => "OpenAI Codex CLI，复用 ChatGPT 订阅额度",
        Kind::Antigravity => "Google Antigravity CLI（ACP 协议）",
        Kind::Gemini => "Google Gemini CLI（适合 API Key / 企业账号）",
        Kind::Qwen => "阿里通义 Qwen Code CLI",
        Kind::Kimi => "月之暗面 Kimi Code CLI",
        Kind::Opencode => "开源多模型编程助手 OpenCode（1.x / 2.x）",
        Kind::Copilot => "GitHub Copilot CLI，复用 GitHub 订阅",
        Kind::Cursor => "Cursor CLI（cursor-agent ACP 模式）",
        Kind::Grok => "xAI Grok CLI",
        Kind::Dsh => "DeepSeek Harness 官方 CLI（dsh --profile acp）",
        Kind::Codebuddy => "腾讯 CodeBuddy CLI",
        Kind::Kilo => "Kilocode CLI（OpenCode 生态）",
        Kind::Mimo => "小米 MiMo Code CLI",
        Kind::Goose => "Block 开源 Goose Agent CLI",
        Kind::Kiro => "Kiro CLI（v3 ACP 引擎）",
        Kind::Auggie => "Augment Auggie CLI",
        Kind::Droid => "Factory Droid CLI",
        Kind::Cline => "Cline CLI（本地 ACP 会话）",
        Kind::Hermes => "NousResearch Hermes Agent CLI",
        Kind::Devin => "Devin CLI（进程内 ACP 模式）",
        Kind::Omp => "Oh My Pi（OMP）编码代理 CLI",
        Kind::QoderCn => "Qoder CLI（含中国版 qoderclicn）",
    };
    AgentCatalogItem {
        id: format!("cli-{}", kind.id()),
        kind,
        name: display(kind),
        exe: kind.exe(),
        login_command: setup.login,
        login_slash: setup.slash,
        install_command: setup.install,
        windows_install_command: setup.windows,
        docs_url: setup.docs,
        summary,
    }
}

pub fn catalog() -> Vec<AgentCatalogItem> {
    Kind::ALL.into_iter().map(catalog_meta).collect()
}

static POOL: LazyLock<Pool> = LazyLock::new(|| {
    Pool::new(PoolOptions {
        client_name: "subcast".into(),
        client_version: env!("CARGO_PKG_VERSION").into(),
        max_parallel: 4,
        // 相同指令和模型可来自不同会话。历史已随本轮请求发送。
        claude_turns: 1,
        ..PoolOptions::default()
    })
});

pub fn max_parallel_limit() -> usize {
    POOL.max_parallel()
}

pub fn set_max_parallel(n: usize) {
    POOL.set_max_parallel(n.clamp(1, 6));
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PoolStatus {
    pub kind: Kind,
    pub active: usize,
    pub queued: usize,
    pub idle: usize,
    pub max_parallel: usize,
}

pub fn pool_status() -> Vec<PoolStatus> {
    let paths = search_path();
    Kind::ALL
        .into_iter()
        .filter_map(|kind| {
            let local::Status { active, queued, idle, max_parallel } = POOL.status(kind.into());
            if active + queued + idle == 0 && locate(&paths, kind).is_none() {
                return None;
            }
            Some(PoolStatus {
                kind,
                active,
                queued,
                idle,
                max_parallel,
            })
        })
        .collect()
}

pub async fn reset_pool(target: Option<Kind>) -> Vec<PoolStatus> {
    POOL.reset(target.map(Agent::from)).await;
    pool_status()
}

pub async fn shutdown_pool(budget: Duration) -> bool {
    POOL.shutdown(budget).await
}

static WARM_AT: LazyLock<parking_lot::RwLock<HashMap<Kind, Instant>>> =
    LazyLock::new(Default::default);
const WARM_TTL: Duration = Duration::from_secs(20);
static PATH_CACHE: LazyLock<parking_lot::RwLock<Option<(Instant, HashMap<Kind, Option<(PathBuf, bool)>>)>>> =
    LazyLock::new(Default::default);
const PATH_CACHE_TTL: Duration = Duration::from_secs(30);

pub async fn warm(kind: Kind, path: &Path) {
    let _ = POOL.warm(&target(kind, path)).await;
}

/// Debounced background pre-warm using the cached binary path (safe to call on panel open / focus / typing).
pub async fn warm_kind(kind: Kind) {
    let now = Instant::now();
    {
        let map = WARM_AT.read();
        if map
            .get(&kind)
            .is_some_and(|last| now.duration_since(*last) < WARM_TTL)
        {
            return;
        }
    }
    let Some(path) = path_of(kind) else {
        return;
    };
    WARM_AT.write().insert(kind, now);
    let _ = POOL.warm(&target(kind, &path)).await;
}

static PATH_OVERRIDES: LazyLock<parking_lot::RwLock<HashMap<Kind, PathBuf>>> =
    LazyLock::new(Default::default);

pub fn set_path_overrides(map: HashMap<Kind, PathBuf>) {
    *PATH_OVERRIDES.write() = map;
    *PATH_CACHE.write() = None;
}

pub fn path_overrides() -> HashMap<Kind, PathBuf> {
    PATH_OVERRIDES.read().clone()
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Found {
    pub kind: Kind,
    pub path: String,
    pub version: String,
    /// ready | needsLogin | unknown
    pub login: &'static str,
    pub custom_path: bool,
    pub login_command: &'static str,
    pub install_command: &'static str,
    pub docs_url: &'static str,
}

fn search_path() -> SearchPath {
    SearchPath::new(&oar::Environment::new())
}

pub fn child_path() -> std::ffi::OsString {
    search_path().child_path()
}

fn locate(paths: &SearchPath, kind: Kind) -> Option<(PathBuf, bool)> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("SUBCAST_TEST_AGENT_DIR") {
        let path = PathBuf::from(dir).join(kind.exe());
        return (path.is_absolute() && path.is_file() && !path.is_symlink()).then_some((path, false));
    }
    if let Some(path) = PATH_OVERRIDES.read().get(&kind).cloned()
        && let Ok(path) = std::path::absolute(path)
        && path.is_file()
    {
        return Some((path, true));
    }
    paths.find(kind.into()).map(|path| (path, false))
}

pub fn path_of(kind: Kind) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if std::env::var_os("SUBCAST_TEST_AGENT_DIR").is_some() {
        return locate(&search_path(), kind).map(|(path, _)| path);
    }
    let now = Instant::now();
    {
        let guard = PATH_CACHE.read();
        if let Some((at, map)) = guard.as_ref()
            && now.duration_since(*at) < PATH_CACHE_TTL
            && let Some(cached) = map.get(&kind)
        {
            return cached.as_ref().map(|(p, _)| p.clone());
        }
    }
    let found = locate(&search_path(), kind);
    let mut guard = PATH_CACHE.write();
    let fresh = guard
        .as_ref()
        .is_some_and(|(at, _)| now.duration_since(*at) < PATH_CACHE_TTL);
    if !fresh {
        *guard = Some((now, HashMap::new()));
    }
    if let Some((_, map)) = guard.as_mut() {
        map.insert(kind, found.clone());
    }
    found.map(|(path, _)| path)
}

// Apps launched from the Dock may have neither a shell PATH nor a proxy.
// Refresh on each operation so a settings change also changes the pool key.
fn environment(paths: &SearchPath) -> oar::Environment {
    let mut env = oar::Environment::new();
    env.insert(
        "PATH".into(),
        Some(paths.child_path().to_string_lossy().into_owned()),
    );
    let proxy = crate::net::effective_proxy();
    if !proxy.is_empty() {
        env.insert("HTTP_PROXY".into(), Some(proxy.clone()));
        env.insert("HTTPS_PROXY".into(), Some(proxy));
    }
    env
}

fn target(kind: Kind, path: &Path) -> Target {
    let mut target = Target::new(kind.into(), path);
    target.env = command_env();
    target
}

pub(crate) fn command_env() -> oar::Environment {
    environment(&search_path())
}

pub(crate) async fn version_output(path: &Path, secs: u64) -> String {
    POOL.version(path, &command_env(), Duration::from_secs(secs))
        .await
        .unwrap_or_default()
}

/// Run a user-requested MCP configuration command in the user's home.
pub async fn run_cli(path: &Path, args: &[&str], secs: u64) -> Result<(bool, String)> {
    let mut env = command_env();
    if path.file_stem().is_some_and(|n| n.eq_ignore_ascii_case("agy")) {
        env.insert("AGY_CLI_DISABLE_AUTO_UPDATE".into(), Some("1".into()));
    }
    let result = local::run_command(
        path,
        &env,
        dirs::home_dir().as_deref(),
        args.iter().copied(),
        Duration::from_secs(secs),
        None,
    )
    .await?;
    if result.timed_out {
        return Err(anyhow!("{} 没有响应", path.display()));
    }
    Ok((result.success, result.output))
}

fn login_label(login: Login) -> &'static str {
    match login {
        Login::Ready => "ready",
        Login::NeedsLogin => "needsLogin",
        Login::Unknown => "unknown",
    }
}

// 启动阶段只枚举安装位置，避免版本和登录探测启动可执行文件或登录窗口。
fn installed_in(paths: &SearchPath) -> Vec<Found> {
    Kind::ALL.into_iter().filter_map(|kind| {
        let (path, custom_path) = locate(paths, kind)?;
        let meta = catalog_meta(kind);
        Some(Found {
            kind,
            path: path.to_string_lossy().into_owned(),
            version: String::new(),
            login: "unknown",
            custom_path,
            login_command: meta.login_command,
            install_command: meta.install_command,
            docs_url: meta.docs_url,
        })
    }).collect()
}

pub fn installed() -> Vec<Found> {
    installed_in(&search_path())
}

pub async fn detect() -> Vec<Found> {
    let paths = search_path();
    let env = environment(&paths);
    let jobs = installed_in(&paths).into_iter().map(|mut found| {
        let mut target = Target::new(found.kind.into(), Path::new(&found.path));
        target.env.clone_from(&env);
        async move {
            if let Ok(info) = POOL.inspect(&target).await {
                found.version = info.version;
                found.login = login_label(info.login);
            }
            found
        }
    });
    futures_util::future::join_all(jobs).await
}

pub async fn probe(kind: Kind, path: &Path) -> Result<&'static str> {
    POOL.probe(&target(kind, path))
        .await
        .map(login_label)
        .map_err(|e| agent_error(kind, path, e))
}

pub async fn models(kind: Kind, path: &Path) -> Result<Vec<AgentModel>> {
    POOL.models(&target(kind, path))
        .await
        .map_err(|e| agent_error(kind, path, e))
}

/// The image worker can write to Sip's output folder. OAR keeps it separate
/// from read-only text workers and includes it in cancellation and shutdown.
pub async fn codex_image(
    path: &Path,
    output: &Path,
    text: &str,
    model: Option<&str>,
) -> Result<ImageResponse> {
    let request = local::ImageRequest {
        cwd: output,
        text,
        model,
        service_name: Some("sip_imagegen"),
        timeout: Duration::from_secs(210),
    };
    POOL.codex_image(&target(Kind::Codex, path), request)
        .await
        .map_err(|e| match e {
            oar::Error::Timeout(_) => anyhow!("Codex 生图超时（210 秒）"),
            _ => agent_error(Kind::Codex, path, e),
        })
}

pub struct Request<'a> {
    pub system: &'a str,
    pub user: &'a str,
    pub model: Option<&'a str>,
    /// Native reasoning effort / thought level (e.g. "low", "medium", "high", "xhigh"). None = agent default.
    pub effort: Option<&'a str>,
    /// The answer must be JSON (translation). The prompt asks for it; agents have no JSON mode, so it is only
    /// used to remind them once more.
    pub json: bool,
    /// Interactive low-latency hint: when `effort` is unspecified, prefer `"low"` across local CLI/ACP agents.
    pub quick: bool,
}

/// One answer from a local agent, streamed through `on_delta`. Uses a warm process when one is free.
pub async fn complete(
    kind: Kind,
    path: &Path,
    req: Request<'_>,
    cancel: Arc<AtomicBool>,
    on_delta: impl Fn(&str) + Send,
) -> Result<String> {
    complete_with_status(kind, path, req, cancel, on_delta, |_| {}).await
}

/// Keep Sip's JSON reminder, short-answer default and localized queue status.
pub async fn complete_with_status(
    kind: Kind,
    path: &Path,
    req: Request<'_>,
    cancel: Arc<AtomicBool>,
    on_delta: impl Fn(&str) + Send,
    on_status: impl Fn(&str) + Send,
) -> Result<String> {
    complete_with_images(kind, &[], path, req, cancel, on_delta, on_status).await
}

pub(crate) async fn complete_with_images(
    kind: Kind,
    images: &[String],
    path: &Path,
    req: Request<'_>,
    cancel: Arc<AtomicBool>,
    on_delta: impl Fn(&str) + Send,
    on_status: impl Fn(&str) + Send,
) -> Result<String> {
    let reminded;
    let text = if req.json {
        reminded = format!(
            "{}\n\n(Answer with the JSON only, no Markdown fences, no other text.)",
            req.user
        );
        &reminded
    } else {
        req.user
    };
    let effort = req
        .effort
        .map(str::trim)
        .filter(|e| !matches!(*e, "" | "auto" | "default"))
        .or_else(|| (kind == Kind::Codex || req.quick).then_some("low"));
    let prompt = Prompt {
        text,
        images,
        instructions: req.system,
        model: req.model,
        effort,
    };
    let mut queued = false;
    let report = |event| match event {
        QueueEvent::Queued {
            position,
            active,
            limit,
        } => {
            queued = true;
            on_status(&format!("排队中（前方第 {position} 位，并发 {active}/{limit}）…"));
        }
        QueueEvent::Started => {
            queued = false;
            on_status("");
        }
    };
    let result = POOL
        .complete(&target(kind, path), prompt, cancel, report, on_delta)
        .await;
    match result {
        Ok(text) if text.trim().is_empty() => Err(anyhow!(
            "{} 没有给出回答（可能只输出了思考过程，或被中途打断），请重试或换一个模型",
            display(kind)
        )),
        Ok(text) => Ok(text),
        Err(oar::Error::Cancelled) if queued => Err(anyhow!("AI 连接已重置或请求已取消")),
        Err(e) => Err(agent_error(kind, path, e)),
    }
}

fn agent_error(kind: Kind, path: &Path, error: oar::Error) -> anyhow::Error {
    match error {
        oar::Error::Cancelled => anyhow!("已取消"),
        oar::Error::Timeout(ref what) if what == "text activity" => anyhow!("本机 AI 超过 4 分钟没有新响应"),
        oar::Error::Timeout(_) => anyhow!("本机 AI 超过 10 分钟没有答完"),
        oar::Error::ModelConfirmation(e) if kind == Kind::Antigravity => anyhow!(
            "Antigravity CLI 现在不提供所选的模型「{}」，请在设置里重新选一个模型",
            e.requested
        ),
        oar::Error::UnsupportedOption { ref option, .. } if option == "acp" => match kind {
            Kind::Gemini | Kind::Qwen => too_old(kind, path),
            Kind::Antigravity => anyhow!(
                "Antigravity CLI 版本太旧，不支持 SubCast 的调用方式：在终端运行 agy update 升级后，回到 SubCast 点「重新检测」"
            ),
            _ => error.into(),
        },
        _ => friendly(kind, error.into()),
    }
}

/// Keep process exit attribution available to CLI callers even if a vendor
/// diagnostic happens to contain a word like "disconnected".
pub fn runtime_exit_reason(error: &anyhow::Error) -> Option<&str> {
    match error.downcast_ref::<oar::Error>() {
        Some(oar::Error::Rejected {
            code: oar::RejectionCode::RuntimeExited,
            reason,
        }) => Some(reason.as_str()),
        _ => None,
    }
}

fn friendly(kind: Kind, e: anyhow::Error) -> anyhow::Error {
    let m = e.to_string();
    if kind == Kind::Antigravity
        && let Some(message) = agy_friendly(&m)
    {
        return e.context(message);
    }
    let name = display(kind);
    let l = m.to_lowercase();
    if l.contains("no longer supported") || l.contains("migrate to") {
        e.context(format!("Google 已不再让个人账号使用 {name}。个人 Google 账号请改用 Antigravity CLI（agy）；{name} 只适用于 API Key 或企业版账号"))
    } else if l.contains("model is unavailable")
        || l.contains("model not found")
        || l.contains("unknown model")
    {
        e.context(format!("{name} 的默认模型不可用，请在 SubCast 里为它选一个模型"))
    } else if l.contains("not logged in")
        || l.contains("login")
        || l.contains("unauthor")
        || l.contains("auth_required")
        || l.contains("authentication")
    {
        e.context(format!(
            "{name} 需要登录：在终端运行 {} 完成登录后，回到 SubCast 点「重新检测」",
            kind.exe()
        ))
    } else if l.contains("rate limit")
        || l.contains("usage limit")
        || l.contains("quota")
        || l.contains("429")
        || l.contains("limit reached")
    {
        e.context(format!(
            "{name} 的订阅额度暂时用完了（请求太频繁或额度不足）：{}",
            m.chars().take(160).collect::<String>()
        ))
    } else if let Some(reason) = runtime_exit_reason(&e) {
        let message = format!("本机 AI 意外退出：{reason}");
        e.context(message)
    } else {
        e
    }
}

/// What agy's own error words mean for the listener, in their words (agy's are Google's status lines). Matched as
/// agy 1.5.x writes them; the wordings are the ones magpie's agy-cli bridge (magpie-community/plugins) has seen.
fn agy_friendly(m: &str) -> Option<String> {
    let l = m.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| l.contains(w));
    Some(if has(&["flag provided but not defined", "unknown command", "unknown flag", "unknown argument"]) {
        "Antigravity CLI 版本太旧，不支持 SubCast 的调用方式：在终端运行 agy update 升级后，回到 SubCast 点「重新检测」".to_string()
    } else if has(&["individual quota reached", "third-party quota reached"]) {
        // "⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s."
        let third = l.contains("third-party");
        match agy_reset_in(m) {
            Some(t) if third => format!("Antigravity CLI 的 Claude / GPT 额度用完了，{t} 后恢复；Gemini 模型的额度是分开算的，可以先在 SubCast 里换成 Gemini 模型"),
            Some(t) => format!("Antigravity CLI 所用 Google 账号的额度用完了，{t} 后恢复；也可以先在 SubCast 里换一个模型"),
            None if third => String::from("Antigravity CLI 的 Claude / GPT 额度用完了；Gemini 模型的额度是分开算的，可以先在 SubCast 里换成 Gemini 模型"),
            None => String::from("Antigravity CLI 所用 Google 账号的额度用完了，稍后再试，或先在 SubCast 里换一个模型"),
        }
    } else if has(&["credits balance is too low"]) {
        "Antigravity CLI 的 AI 点数余额不足，等额度恢复或在 Google 账号里补充后再试".to_string()
    } else if has(&["violation of terms of service", "service has been disabled"]) {
        "Google 停用了这个账号的 Antigravity 服务（判定违反服务条款），需要先向 Google 申诉".to_string()
    } else if has(&["verification required", "validation_required"]) {
        "Google 要求先验证这个账号：在终端运行 agy，按提示完成验证后再试".to_string()
    } else if has(&["high traffic", "no capacity available", "code 503"]) {
        "Google 的服务器正忙，所选模型暂时没有空余算力：过一分钟再试，或在 SubCast 里换一个模型".to_string()
    } else if has(&["network issue connecting"]) {
        "Antigravity CLI 连不上 Google 的服务器：检查网络或代理后重试".to_string()
    } else if has(&["resource_exhausted", "resource has been exhausted", "resource exhausted", "code 429"]) {
        // agy answers some prompts with a bare 429 that has nothing to do with quota.
        "Antigravity CLI 暂时拒绝了这次请求（Google 返回 429，不一定是额度用完）：稍后再试，或在 SubCast 里换一个模型".to_string()
    } else if has(&["agent execution terminated"]) {
        "Antigravity CLI 回答到一半出错停止了，请重试".to_string()
    } else { return None })
}

/// "… Resets in 1h18m40s." → "1h18m40s".
fn agy_reset_in(m: &str) -> Option<String> {
    let i = m.to_ascii_lowercase().find("resets in ")?;
    let t: String = m[i + "resets in ".len()..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    (!t.is_empty()).then_some(t)
}

fn upgrade_command(kind: Kind) -> &'static str {
    if kind == Kind::Qwen { "npm i -g @qwen-code/qwen-code" } else { "npm i -g @google/gemini-cli" }
}

/// Said instead of the raw yargs error when neither flag is known.
fn too_old(kind: Kind, path: &Path) -> anyhow::Error {
    let (name, at, cmd) = (display(kind), path.display(), upgrade_command(kind));
    anyhow!("{name} 版本太旧，不支持 SubCast 需要的 ACP 模式（{at}）。请在终端运行 {cmd} 升级，再回到 SubCast 点「重新检测」")
}

#[cfg(test)]
mod live {
    use super::*;
    use std::time::Instant;
    /// AGENTS=claude,codex,gemini… : asks each a tiny question twice (cold, then warm) and prints the times.
    /// MODEL=… asks on that model; ASK=… asks that instead.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn ask_each_agent() {
        let want = std::env::var("AGENTS").unwrap_or_default();
        for f in detect().await {
            println!("found {:?} {} login={} at {}", f.kind, f.version, f.login, f.path);
            if !want.split(',').any(|w| w == f.kind.id()) { continue; }
            for round in ["cold", "warm"] {
                if round == "warm" { tokio::time::sleep(Duration::from_secs(5)).await; } // as between two questions
                let t0 = Instant::now();
                let (model, ask) = (std::env::var("MODEL").ok(), std::env::var("ASK").ok());
                let user = ask.as_deref().unwrap_or(r#"Reply exactly {"ok":true}"#);
                let r = complete(f.kind, Path::new(&f.path), Request { system: if ask.is_some() { "" } else { "Answer with JSON only." }, user, model: model.as_deref(), effort: None, json: ask.is_none(), quick: false }, Arc::new(AtomicBool::new(false)), |_| {}).await;
                println!("  {round}: {:.1}s -> {:?}", t0.elapsed().as_secs_f64(), r.map(|s| s.chars().take(80).collect::<String>()));
            }
        }
    }
}

#[cfg(test)]
mod model_list_tests {
    use serde_json::json;
    use super::*;
    #[test]
    fn reads_codex_and_acp_listings() {
        let codex = json!({
            "data": [
                {
                    "id": "a",
                    "model": "gpt-x",
                    "displayName": "GPT X",
                    "defaultReasoningEffort": "medium",
                    "supportedReasoningEfforts": [
                        { "reasoningEffort": "low", "description": "Fast" },
                        { "reasoningEffort": "medium" },
                        { "reasoningEffort": "high" }
                    ]
                },
                { "model": "old", "hidden": true }
            ]
        });
        assert_eq!(
            AgentModel::from_codex(codex["data"].as_array().unwrap()),
            vec![AgentModel {
                id: "gpt-x".into(),
                name: "GPT X".into(),
                efforts: vec!["low".into(), "medium".into(), "high".into()],
                default_effort: Some("medium".into()),
            }]
        );
        let acp = json!({ "sessionId": "s", "models": { "currentModelId": "k3", "availableModels": [{ "modelId": "k3", "name": "Kimi K3" }] } });
        assert_eq!(AgentModel::from_acp(&acp)[0].id, "k3");
        assert!(AgentModel::from_acp(&acp)[0].efforts.is_empty());
        let cfg = json!({
            "configOptions": [
                {
                    "id": "model",
                    "options": [
                        { "group": "x", "options": [{ "value": "m1", "name": "M1" }] },
                        { "value": "m2" },
                        { "value": "gpt-oss-120b-medium", "name": "GPT-OSS 120B (Medium)" }
                    ]
                },
                {
                    "id": "thought_level",
                    "currentValue": "high",
                    "options": [{ "value": "low" }, { "value": "medium" }, { "value": "high" }]
                }
            ]
        });
        let parsed = AgentModel::from_acp(&cfg);
        // Deduplicated base models only (no m1-low / m1-high Cartesian explosion).
        assert_eq!(parsed.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["m1", "m2", "gpt-oss-120b-medium"]);
        assert_eq!(parsed[0].efforts, vec!["low", "medium", "high"]);
        assert_eq!(parsed[0].default_effort.as_deref(), Some("high"));
        assert!(parsed[2].efforts.is_empty());
    }
}

#[cfg(test)]
mod agy_tests {
    use super::*;
    use local::antigravity_error as agy_error_line;

    #[test]
    fn localized_exit_messages_preserve_the_cli_error_kind() {
        for (kind, reason, hint) in [
            (Kind::Codex, "login required", "登录"),
            (Kind::Gemini, "quota reached", "额度"),
            (Kind::Antigravity, "İ⚠ Individual quota reached. Resets in 1h.", "1h"),
        ] {
            let error = oar::Error::Rejected {
                code: oar::RejectionCode::RuntimeExited,
                reason: reason.to_owned(),
            };
            let localized = friendly(kind, error.into());
            assert!(localized.to_string().contains(hint));
            assert_eq!(runtime_exit_reason(&localized), Some(reason));
        }
    }

    #[test]
    fn errors_agy_writes_as_the_reply() {
        let quota = "Here is part of it.\n\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 1h18m40s.\n";
        let line = agy_error_line(quota).unwrap();
        let f = friendly(Kind::Antigravity, anyhow!("{line}")).to_string();
        assert!(f.contains("1h18m40s") && f.contains("额度用完"), "{f}");
        let third = friendly(Kind::Antigravity, anyhow!("⚠ Third-party quota reached. Please switch to Gemini models. Resets in 3h22m19s.")).to_string();
        assert!(third.contains("Claude / GPT") && third.contains("3h22m19s"), "{third}");
        let r429 = agy_error_line("\n⚠ RESOURCE_EXHAUSTED (code 429): Resource has been exhausted (e.g. check quota).\n").unwrap();
        assert!(friendly(Kind::Antigravity, anyhow!("{r429}")).to_string().contains("429"));
        let busy = "⚠ Our servers are experiencing high traffic right now, please try again in a minute. (UNAVAILABLE (code 503): No capacity available for model gemini-3.8-flash-high on the server)";
        assert!(friendly(Kind::Antigravity, anyhow!("{}", agy_error_line(busy).unwrap())).to_string().contains("服务器正忙"));
        let banned = "⚠ This service has been disabled in this account for violation of Terms of Service. Please submit an appeal to continue using this product.";
        assert!(friendly(Kind::Antigravity, anyhow!("{}", agy_error_line(banned).unwrap())).to_string().contains("申诉"));
        // An answer that merely mentions a warning is an answer.
        assert_eq!(agy_error_line("{\"ok\":true}"), None);
        assert_eq!(agy_error_line("⚠ Note: this word has two meanings."), None);
        assert_eq!(agy_error_line("⚠ RESOURCE_EXHAUSTED came up earlier.\nBut here is the answer."), None);
    }

    #[test]
    fn start_failures_of_an_old_agy_say_to_update() {
        let f = friendly(Kind::Antigravity, anyhow!("本机 AI 意外退出：flag provided but not defined: -disable-telemetry")).to_string();
        assert!(f.contains("agy update"), "{f}");
        // Other agents keep their own wording.
        let g = friendly(Kind::Kimi, anyhow!("flag provided but not defined: -x")).to_string();
        assert!(!g.contains("agy"));
    }
}

#[cfg(test)]
mod acp_flag_tests {
    use super::*;

    #[test]
    fn too_old_names_the_install_and_the_upgrade() {
        let m = too_old(Kind::Gemini, Path::new("/opt/homebrew/bin/gemini")).to_string();
        assert!(m.starts_with("Gemini CLI 版本太旧"), "{m}");
        assert!(m.contains("/opt/homebrew/bin/gemini") && m.contains("npm i -g @google/gemini-cli"), "{m}");
        assert!(!m.contains("Unknown argument"));
        assert!(too_old(Kind::Qwen, Path::new("qwen")).to_string().contains("@qwen-code/qwen-code"));
    }

    /// GEMINI_PATH=/path/to/gemini : starts it the way SubCast does and prints the outcome.
    #[tokio::test(flavor = "multi_thread")]
    #[ignore]
    async fn start_given_gemini() {
        let path = PathBuf::from(std::env::var("GEMINI_PATH").expect("GEMINI_PATH"));
        let r = probe(Kind::Gemini, &path).await;
        println!("probe: {r:?}");
    }
}

#[cfg(test)]
mod catalog_tests {
    use super::*;

    #[test]
    fn every_settings_id_and_binary_resolves_to_the_original_kind() {
        assert_eq!(catalog().len(), 23);
        for (kind, item) in Kind::ALL.into_iter().zip(catalog()) {
            assert_eq!(item.kind, kind);
            assert_eq!(Kind::parse(&item.id), Some(kind));
            assert_eq!(Kind::parse(item.exe), Some(kind));
            assert_eq!(serde_json::to_value(kind).unwrap(), kind.id());
            assert_eq!(item.id, format!("cli-{}", kind.id()));
            assert_eq!(item.name, display(kind));
        }
        for (alias, kind) in [
            ("CLI-QWEN-CODE", Kind::Qwen),
            ("opencode2", Kind::Opencode),
            ("mimo-code", Kind::Mimo),
            (" aug ", Kind::Auggie),
            ("qoder", Kind::QoderCn),
            ("cli-qodercli", Kind::QoderCn),
            ("qoderclicn", Kind::QoderCn),
            ("cli-agy", Kind::Antigravity),
            ("cursor-agent", Kind::Cursor),
            ("kiro-cli", Kind::Kiro),
        ] {
            assert_eq!(Kind::parse(alias), Some(kind));
        }
        assert_eq!(Kind::QoderCn.id(), "qoder-cn");
        assert_eq!(Kind::parse("cli-other"), None);
    }

    #[test]
    fn host_status_and_hints_keep_their_frontend_shape() {
        let status = PoolStatus {
            kind: Kind::QoderCn,
            active: 2,
            queued: 1,
            idle: 0,
            max_parallel: 3,
        };
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "kind":"qoder-cn", "active":2, "queued":1, "idle":0, "maxParallel":3
            })
        );
        assert_eq!(login_label(Login::Ready), "ready");
        assert_eq!(login_label(Login::NeedsLogin), "needsLogin");
        assert_eq!(login_label(Login::Unknown), "unknown");
    }
}
