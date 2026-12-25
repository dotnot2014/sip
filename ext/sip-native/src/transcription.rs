/**
 * [INPUT]: SubCast 的单集任务和取消标志。Cohere 子进程在分段边界检查暂停文件。
 * [OUTPUT]: 按单集阻止重复启动。按轮次查询浏览器转写。提供停止、暂停、继续与任务进度。
 * [POS]: 连接 media 的转写任务、Cohere 和 /tasks。暂停文件随任务释放。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::{SipState, TaskStatus};
use anyhow::{Context, Result, ensure};
use parking_lot::Mutex;
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock},
    time::{Duration, Instant},
};
use subcast_core::ctx::CoreCtx;
use tokio::sync::Notify;

static JOBS: LazyLock<Mutex<HashMap<String, Control>>> = LazyLock::new(Default::default);
#[derive(Default)]
struct Control {
    stop: Arc<Notify>,
    stopping: bool,
    clock: Option<Instant>,
    paused: Option<Instant>,
    file: Option<std::path::PathBuf>,
    saving: bool,
}
// -- 一期节目只保留最新一轮。后台标签休眠时，完成回执比通用任务多保留一小时。 --
struct BrowserRun {
    ticket: String,
    since: Instant,
    terminal: Option<TaskStatus>,
}
static BROWSER: LazyLock<Mutex<HashMap<String, BrowserRun>>> = LazyLock::new(Default::default);
pub fn browser_task(state: &SipState, id: &str, ticket: &str, stop: bool) -> Result<TaskStatus> {
    let mut jobs = JOBS.lock();
    let runs = BROWSER.lock();
    let run = runs
        .get(id)
        .filter(|r| {
            r.ticket == ticket
                && (r.terminal.is_none() || r.since.elapsed() < Duration::from_secs(3600))
        })
        .context("任务已过期，请重新生成")?;
    if let Some(task) = &run.terminal {
        return Ok(task.clone());
    }
    if stop {
        let c = jobs.get_mut(id).context("任务已结束")?;
        stop_control(c)?;
    }
    let task = state
        .tasks
        .lock()
        .get(&format!("transcribe:{id}"))
        .cloned()
        .context("任务已结束")?;
    Ok(task)
}

pub struct Job(String, Arc<Notify>);
impl Job {
    pub fn start(id: &str) -> Result<Self> {
        let mut jobs = JOBS.lock();
        ensure!(!jobs.contains_key(id), "这期节目正在识别");
        BROWSER.lock().remove(id);
        let ctl = Control::default();
        let job = Self(id.into(), ctl.stop.clone());
        jobs.insert(id.into(), ctl);
        Ok(job)
    }
    pub fn watch(&self, ticket: String) {
        let mut runs = BROWSER.lock();
        runs.retain(|_, r| r.terminal.is_none() || r.since.elapsed() < Duration::from_secs(3600));
        runs.insert(
            self.0.clone(),
            BrowserRun {
                ticket,
                since: Instant::now(),
                terminal: None,
            },
        );
    }
    pub fn finish_browser(&self, state: &SipState) {
        if let Some(run) = BROWSER.lock().get_mut(&self.0) {
            run.since = Instant::now();
            run.terminal = state
                .tasks
                .lock()
                .get(&format!("transcribe:{}", self.0))
                .cloned();
        }
    }
    pub async fn run<T>(&self, ctx: &CoreCtx, f: impl Future<Output = Result<T>>) -> Result<T> {
        tokio::pin!(f);
        tokio::select! {
            biased;
            _=self.1.notified()=>{
                // 共享字幕查询尚未注册任务，可直接放弃。工作进程由 SubCast 终止并回收。
                if ctx.jobs.lock().contains_key(&self.0) {
                    ctx.cancel(&self.0);
                    f.await
                }else{anyhow::bail!("已停止识别")}
            }
            result=&mut f=>result,
        }
    }
    pub fn stopped(&self) -> bool {
        JOBS.lock().get(&self.0).is_some_and(|c| c.stopping)
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        JOBS.lock().remove(&self.0);
    }
}
pub fn running(id: &str) -> bool {
    JOBS.lock().contains_key(id)
}

pub fn attach(id: &str, marker: &std::path::Path) {
    if let Some(c) = JOBS.lock().get_mut(id) {
        c.file = Some(marker.into());
        c.clock = Some(Instant::now());
    }
}
pub fn before_save(id: &str) -> Result<()> {
    if let Some(c) = JOBS.lock().get_mut(id) {
        ensure!(!c.stopping, "已停止识别");
        c.saving = true;
    }
    Ok(())
}
fn stop_control(c: &mut Control) -> Result<()> {
    ensure!(!c.saving, "字幕正在保存");
    if !c.stopping {
        c.stopping = true;
        c.stop.notify_one();
    }
    Ok(())
}
pub fn command(id: &str, action: &str) -> Result<()> {
    let mut jobs = JOBS.lock();
    let c = jobs.get_mut(id).context("识别任务已结束")?;
    ensure!(!c.saving, "字幕正在保存");
    if c.stopping {
        return Ok(());
    }
    if action == "stop" {
        return stop_control(c);
    }
    let file = c.file.as_ref().context("当前阶段不支持暂停")?;
    match action {
        "pause" if c.paused.is_none() => {
            std::fs::write(file, [])?;
            c.paused = Some(Instant::now());
        }
        "resume" if c.paused.is_some() => {
            std::fs::remove_file(file)?;
            if let (Some(start), Some(t)) = (&mut c.clock, c.paused.take()) {
                *start += t.elapsed();
            }
        }
        "pause" | "resume" => {}
        _ => anyhow::bail!("无法识别操作"),
    }
    Ok(())
}
pub fn tasks(state: &SipState) -> Vec<TaskStatus> {
    let mut list = state.list_tasks();
    let jobs = JOBS.lock();
    for task in &mut list {
        if task.done {
            continue;
        }
        let Some(c) = task
            .id
            .strip_prefix("transcribe:")
            .and_then(|id| jobs.get(id))
        else {
            continue;
        };
        if c.stopping {
            task.stage = "stopping".into();
            task.message = "正在停止…".into();
        } else if c.saving {
            task.stage = "saving".into();
            task.message = "正在保存字幕…".into();
        } else if c.paused.is_some() {
            task.stage = "paused".into();
            task.message = "已暂停".into();
        } else if let Some(start) = c.clock {
            task.stage = "cohere".into();
            let elapsed = start.elapsed();
            let p = ((task.progress - 0.08) / 0.88).clamp(0.0, 1.0);
            if elapsed > Duration::from_secs(5) && p > 0.005 && p < 0.999 {
                let left = (elapsed.as_secs_f64() * (1. - p) / p).ceil() as u64;
                task.message = if left >= 60 {
                    format!("Cohere · 约剩 {} 分钟", left.div_ceil(60))
                } else {
                    format!("Cohere · 约剩 {left} 秒")
                };
            }
        }
    }
    list
}

#[cfg(test)]
#[test]
fn control_is_scoped_and_stop_wins_before_save() -> Result<()> {
    let id = "control-test";
    let dir = tempfile::tempdir()?;
    let file = dir.path().join("hold");
    let job = Job::start(id)?;
    assert!(Job::start(id).is_err());
    assert!(command(id, "pause").is_err());
    attach(id, &file);
    command(id, "pause")?;
    assert!(file.exists());
    command(id, "resume")?;
    assert!(!file.exists());
    command(id, "pause")?;
    command(id, "stop")?;
    assert!(job.stopped() && before_save(id).is_err());
    drop(job);
    assert!(command(id, "resume").is_err());
    Ok(())
}
