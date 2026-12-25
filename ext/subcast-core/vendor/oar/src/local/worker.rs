//! [INPUT]: Sip 为本轮问题提供按原文排序的 JPEG 附件。
//! [OUTPUT]: 将附件传给当前进程的协议客户端。
//! [POS]: Sip 对内嵌 OAR 的本机问答适配。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::*;
use std::{fs, io::Write, time::SystemTime};
use tempfile::NamedTempFile;

enum Transport {
    Acp(Client<Acp>),
    Codex(Client<Codex>),
    Claude {
        client: Client<Claude>,
        instructions: String,
        model: Option<String>,
        _file: NamedTempFile,
    },
}

pub(super) struct Worker {
    target: Target,
    transport: Transport,
    // Keep files alive through close(), also on eviction and cancellation.
    _workspace: TempDir,
    turns: u32,
}

#[derive(Clone, Copy)]
enum Dialect {
    Flag(&'static str),
    Antigravity {
        customizations: bool,
        telemetry: bool,
    },
}

type BinaryCache = HashMap<(Agent, PathBuf), (SystemTime, u64, Dialect)>;

#[derive(Default)]
pub(super) struct Compatibility(Mutex<BinaryCache>);

impl Compatibility {
    async fn connect(&self, agent: Agent, opts: Options) -> Result<Client<Acp>> {
        if !matches!(agent, Agent::Antigravity | Agent::Gemini | Agent::Qwen) {
            return Client::acp(opts, agent.acp_args().iter().copied()).await;
        }
        let key = (agent, opts.executable.clone());
        let stamp = fs::metadata(&opts.executable)
            .ok()
            .and_then(|m| Some((m.modified().ok()?, m.len())));
        let cached = self
            .0
            .lock()
            .get(&key)
            .copied()
            .filter(|(time, size, _)| stamp == Some((*time, *size)))
            .map(|(_, _, d)| d);
        let remember = |dialect| {
            if let Some((time, size)) = stamp {
                let mut cache = self.0.lock();
                if cache.len() >= 64 {
                    cache.clear();
                }
                cache.insert(key.clone(), (time, size, dialect));
            }
        };
        if agent == Agent::Antigravity {
            let dialect = if let Some(dialect) = cached {
                dialect
            } else {
                let help = discovery::query(
                    &opts.executable,
                    &opts.env,
                    &["acp", "--help"],
                    Duration::from_secs(15),
                )
                .await
                .unwrap_or_default();
                let dialect = Dialect::antigravity(&help)?;
                if !help.trim().is_empty() {
                    remember(dialect);
                }
                dialect
            };
            let args = dialect.agent_args(&opts)?;
            return Client::acp(opts, args).await;
        }

        // Only negotiate the launch switch on an explicit parser diagnostic.
        // Never retry initialization failures of other kinds or replay a turn.
        let mut flags = ["--acp", "--experimental-acp"];
        if matches!(cached, Some(Dialect::Flag("--experimental-acp"))) {
            flags.reverse();
        }
        for flag in flags {
            match Client::acp(opts.clone(), [flag]).await {
                Ok(client) => {
                    remember(Dialect::Flag(flag));
                    return Ok(client);
                }
                Err(Error::Rejected {
                    code: RejectionCode::RuntimeExited,
                    reason,
                }) if rejected_switch(&reason) => {}
                Err(err) => return Err(err),
            }
        }
        self.0.lock().remove(&key);
        Err(Error::unsupported(
            "acp",
            "neither ACP switch is supported by this CLI version",
        ))
    }
}

fn rejected_switch(message: &str) -> bool {
    message.lines().any(|line| {
        let line = line.to_ascii_lowercase();
        line.split_once("unknown argument")
            .is_some_and(|(_, rest)| {
                rest.split(|c: char| !c.is_ascii_alphanumeric() && c != '-')
                    .any(|s| {
                        matches!(
                            s.trim_start_matches('-'),
                            "acp" | "experimental-acp" | "experimentalacp"
                        )
                    })
            })
    })
}

impl Dialect {
    fn antigravity(help: &str) -> Result<Self> {
        let flags: HashSet<_> = help
            .split_whitespace()
            .map(|s| s.trim_end_matches(','))
            .collect();
        if !help.trim().is_empty()
            && !flags.contains("--agent")
            && !help.to_ascii_lowercase().contains("agent client protocol")
        {
            return Err(Error::unsupported(
                "acp",
                "this agy version has no ACP server",
            ));
        }
        Ok(Self::Antigravity {
            customizations: flags.contains("--include-default-customizations"),
            telemetry: flags.contains("--disable-telemetry")
                || flags.contains("--disable_telemetry"),
        })
    }

    fn agent_args(self, opts: &Options) -> Result<Vec<String>> {
        let name = &opts.client_name;
        if name.len() > 64
            || !name.starts_with(|c: char| c.is_ascii_alphanumeric())
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
        {
            return Err(Error::invalid(
                "Antigravity needs a simple alphanumeric agent name",
            ));
        }
        let folder = opts.cwd.join(".agents/agents").join(name);
        fs::create_dir_all(&folder)?;
        fs::write(
            folder.join("agent.md"),
            format!(
                r#"---
name: "{name}"
description: Text response agent
mainAgent: true
subagent: false
tools: []
inheritMcp: false
inheritCustomizations: false
excludeDefaultComponents: true
---
Respond in plain text without tools.
"#
            ),
        )?;
        let mut args: Vec<_> = Agent::Antigravity
            .acp_args()
            .iter()
            .map(|s| s.to_string())
            .collect();
        args.push(name.clone());
        if let Self::Antigravity {
            customizations,
            telemetry,
        } = self
        {
            if customizations {
                args.push("--include-default-customizations=false".into());
            }
            if telemetry {
                args.push("--disable-telemetry".into());
            }
        }
        Ok(args)
    }
}

/// Some Antigravity versions return a normal stop with a final warning
/// instead of an RPC error. Only an actual trailing status line qualifies.
pub fn antigravity_error(text: &str) -> Option<&str> {
    let last = text.trim_end().lines().next_back()?.trim_start();
    let status = last.strip_prefix('⚠')?.trim_start();
    [
        "RESOURCE_EXHAUSTED",
        "PERMISSION_DENIED",
        "Verification Required",
        "Agent execution terminated",
        "Individual quota reached",
        "Third-party quota reached",
        "There was a network issue",
        "Your AI credits balance",
        "This service has been disabled",
        "Our servers are experiencing high traffic",
    ]
    .iter()
    .any(|prefix| status.starts_with(prefix))
    .then_some(last)
}

pub(super) async fn cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Acquire) {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

impl Worker {
    pub(super) async fn start(
        target: &Target,
        settings: &PoolOptions,
        cache: &Compatibility,
        prompt: Prompt<'_>,
    ) -> Result<Self> {
        target.validate()?;
        let workspace = workspace()?;
        let mut opts = Options::new(&target.executable, workspace.path());
        opts.client_name.clone_from(&settings.client_name);
        opts.client_version.clone_from(&settings.client_version);
        opts.timeout = settings.timeout;
        opts.env.clone_from(&target.env);
        target.agent.configure(&mut opts.env);
        let transport = match target.agent {
            Agent::Claude => {
                let mut file = tempfile::Builder::new().suffix(".txt").tempfile()?;
                file.write_all(prompt.instructions.as_bytes())?;
                Transport::Claude {
                    client: Client::claude(opts, file.path(), prompt.model)?,
                    instructions: prompt.instructions.to_owned(),
                    model: prompt.model.map(str::to_owned),
                    _file: file,
                }
            }
            Agent::Codex => Transport::Codex(Client::codex(opts).await?),
            agent => {
                opts.idle_timeout = settings.acp_idle_timeout;
                Transport::Acp(cache.connect(agent, opts).await?)
            }
        };
        Ok(Self {
            target: target.clone(),
            transport,
            _workspace: workspace,
            turns: 0,
        })
    }

    pub(super) fn matches(&self, target: &Target, prompt: Prompt<'_>) -> bool {
        &self.target == target
            && match &self.transport {
                Transport::Claude {
                    instructions,
                    model,
                    ..
                } => instructions == prompt.instructions && model.as_deref() == prompt.model,
                _ => true,
            }
    }

    pub(super) fn reusable(&self, settings: &PoolOptions) -> bool {
        match &self.transport {
            Transport::Claude { client, .. } => {
                self.turns < settings.claude_turns && client.is_alive()
            }
            Transport::Acp(c) => c.is_alive(),
            Transport::Codex(c) => c.is_alive(),
        }
    }

    pub(super) fn prepare(&mut self) {
        if let Transport::Acp(client) = &mut self.transport {
            client.prepare();
        }
    }

    pub(super) async fn close(self) {
        let _ = match self.transport {
            Transport::Claude { client, _file, .. } => client.close().await,
            Transport::Codex(client) => client.close().await,
            Transport::Acp(client) => client.close().await,
        };
    }

    pub(super) async fn models(mut self) -> Result<Vec<Model>> {
        let result = match &mut self.transport {
            Transport::Codex(client) => client.models().await.map(|m| Model::from_codex(&m)),
            Transport::Acp(client) => client
                .session()
                .await
                .map(|session| Model::from_acp(session.metadata())),
            Transport::Claude { .. } => Ok(Vec::new()),
        };
        self.close().await;
        result
    }

    pub(super) async fn ask(
        &mut self,
        prompt: Prompt<'_>,
        flag: &AtomicBool,
        delta: impl FnMut(&str),
    ) -> Result<String> {
        self.turns = self.turns.saturating_add(1);
        match &mut self.transport {
            Transport::Codex(c) => c.prompt(prompt, cancelled(flag), delta).await,
            Transport::Claude { client, .. } => {
                client.prompt_with_images(prompt.text, prompt.images, cancelled(flag), delta).await
            }
            Transport::Acp(client) => {
                let open = async {
                    let session = client.session().await?;
                    session.configure(self.target.agent, prompt).await?;
                    Ok::<_, Error>(session)
                };
                let session = tokio::select! {
                    biased;
                    _ = cancelled(flag) => return Err(Error::Cancelled),
                    session = open => session?,
                };
                let combined;
                let input = if prompt.instructions.is_empty() {
                    prompt.text
                } else {
                    combined = format!("{}\n\n---\n\n{}", prompt.instructions, prompt.text);
                    &combined
                };
                let answer = session.prompt_with_images(input, prompt.images, cancelled(flag), delta).await?;
                if self.target.agent == Agent::Antigravity
                    && let Some(line) = antigravity_error(&answer)
                {
                    return Err(Error::protocol(client.diagnostic(line)));
                }
                Ok(answer)
            }
        }
    }
}
