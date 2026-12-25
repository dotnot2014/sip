/**
 * [INPUT]: sip_native::APP_VERSION 提供命令行版本。clap::Parser, sip_native::state::{set_headless_cli_mode, SipState}, subcast_core::{agents, asr}, cmd::Commands
 * [OUTPUT]: `sip-cli` executable handling --asr-worker (Cohere Nano on macOS arm64 / Windows x64 + Whisper fallback), instant completions, headless SipState boot, Ctrl+C cancel, warm agent cleanup and semantic exit codes
 * [POS]: Binary crate root of ext/sip-cli
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
mod cmd;
mod content;
mod exit;
mod output;
mod resolver;

use clap::{CommandFactory, Parser};
use cmd::Commands;
use exit::{CliError, CANCELLED};
use output::{Mode, Out};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[derive(Parser)]
#[command(
    name = "sip",
    bin_name = "sip",
    version = sip_native::APP_VERSION,
    about = "Sip (细品) CLI — lightning-fast retrieval, acquisition, and grounded AI processing across podcasts, video, RSS, social, web, books & highlights",
    long_about = None
)]
pub struct Cli {
    /// Output machine-readable JSON on stdout
    #[arg(long, global = true, conflicts_with = "jsonl")]
    pub json: bool,

    /// Stream progress events on stderr and result on stdout as JSON Lines
    #[arg(long, global = true, conflicts_with = "json")]
    pub jsonl: bool,

    /// Suppress non-essential stdout/stderr output
    #[arg(short, long, global = true)]
    pub quiet: bool,

    /// Never prompt for confirmation
    #[arg(long, global = true)]
    pub no_input: bool,

    /// Override Sip data directory (defaults to ~/Library/Application Support/ai.qiaomu.sip)
    #[arg(long, env = "SIP_DATA_DIR", global = true)]
    pub data_dir: Option<PathBuf>,

    /// Override HTTP/SOCKS proxy URL (or empty string for direct)
    #[arg(long, env = "SIP_PROXY", global = true)]
    pub proxy: Option<String>,

    /// Enable OS Keychain reads for API keys
    #[arg(long, env = "SIP_USE_KEYCHAIN", global = true)]
    pub use_keychain: bool,

    #[command(subcommand)]
    pub command: Commands,
}

fn main() {
    // Handle isolated ASR worker child invocation before Clap or SipState startup
    let mut raw_args = std::env::args_os().skip(1);
    if raw_args.next().as_deref() == Some(std::ffi::OsStr::new("--asr-worker")) {
        let params: Vec<String> = raw_args.map(|v| v.to_string_lossy().into_owned()).collect();
        #[cfg(any(
            all(target_os = "macos", target_arch = "aarch64"),
            all(target_os = "windows", target_arch = "x86_64")
        ))]
        if let [audio, model, lang, marker] = params.as_slice() {
            if std::path::Path::new(model).file_name()
                == Some(std::ffi::OsStr::new(sip_native::cohere::FILE))
            {
                std::process::exit(sip_native::cohere_worker::main(audio, model, lang, marker));
            }
        }
        std::process::exit(subcast_core::asr::worker_main(&params));
    }

    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(err) => {
            let code = if err.use_stderr() { exit::USAGE } else { exit::OK };
            let _ = err.print();
            std::process::exit(code);
        }
    };

    // Instant completion & skill generation without touching DBs
    match &cli.command {
        Commands::Completions { shell } => {
            let mut cmd = Cli::command();
            clap_complete::generate(*shell, &mut cmd, "sip", &mut std::io::stdout());
            return;
        }
        Commands::Skill { format } => {
            cmd::ops::print_skill_doc(format);
            return;
        }
        _ => {}
    }

    let mode = if cli.quiet {
        Mode::Quiet
    } else if cli.jsonl {
        Mode::Jsonl
    } else if cli.json {
        Mode::Json
    } else {
        Mode::Human
    };
    let out = Out { mode };

    if let Some(ref dir) = cli.data_dir {
        // SAFETY: Called once on main thread before SipState/Tokio initialization.
        unsafe {
            std::env::set_var("SIP_DATA_DIR", dir);
        }
    }
    if let Some(ref proxy) = cli.proxy {
        let _ = subcast_core::net::set_proxy(proxy);
    }
    if cli.use_keychain {
        // SAFETY: Called once on main thread before SipState/Tokio initialization.
        unsafe {
            std::env::set_var("SIP_USE_KEYCHAIN", "1");
        }
    }

    // Never bind MCP port 41937, loopback book server, or Obsidian watcher in CLI mode
    sip_native::state::set_headless_cli_mode(true);

    let state = match sip_native::state::SipState::global() {
        Ok(s) => s,
        Err(err) => {
            let ce = CliError::from_anyhow(err);
            out.print_error(ce.code, ce.kind, &ce.message);
            std::process::exit(ce.code);
        }
    };

    let rt = &state.rt;
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let flag = Arc::clone(&cancelled);
        let sc = Arc::clone(&state.subcast);
        rt.spawn(async move {
            if tokio::signal::ctrl_c().await.is_ok() {
                flag.store(true, Ordering::SeqCst);
                sc.cancel_all();
            }
        });
    }

    let res = rt.block_on(cmd::dispatch(cli.command, &state, out));
    // process::exit skips destructors. Close the process-wide agent pool on
    // success, errors and cancellation while the runtime can still reap children.
    rt.block_on(subcast_core::agents::shutdown_pool(
        std::time::Duration::from_secs(2),
    ));
    if cancelled.load(Ordering::SeqCst) {
        let ce = CliError::cancelled();
        out.print_error(ce.code, ce.kind, &ce.message);
        std::process::exit(CANCELLED);
    }
    match res {
        Ok(()) => std::process::exit(exit::OK),
        Err(err) => {
            out.print_error(err.code, err.kind, &err.message);
            std::process::exit(err.code);
        }
    }
}
