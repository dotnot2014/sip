//! [INPUT]: CPAL 读取默认输入设备。宿主提供前台状态与心跳。
//! [OUTPUT]: Capture 提供独占录音、实时峰值和 16 kHz 单声道样本。
//! [POS]: 跟读滚动保留最近 30 秒。语音输入保留开头，满 120 秒关麦。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use anyhow::{Result, anyhow, ensure};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicU32, Ordering::Relaxed},
    mpsc,
};
use std::time::{Duration, Instant};

const MAX_SECS: usize = 120;
const HEARTBEAT: Duration = Duration::from_secs(4);
static BUSY: AtomicBool = AtomicBool::new(false);

struct Lease;
impl Lease {
    fn acquire() -> Result<Self> {
        ensure!(!BUSY.swap(true, Relaxed), "VOICE_BUSY");
        Ok(Self)
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        BUSY.store(false, Relaxed);
    }
}

enum Mode {
    Shadow(Box<dyn Fn(f32) + Send>),
    Voice(fn() -> bool),
}

struct Audio {
    samples: Mutex<Vec<f32>>,
    peak: AtomicU32,
    full: AtomicBool,
    failed: AtomicBool,
    expired: AtomicBool,
    heartbeat: Mutex<Instant>,
}

impl Audio {
    fn new() -> Self {
        Self {
            samples: Mutex::default(),
            peak: AtomicU32::new(0),
            full: AtomicBool::new(false),
            failed: AtomicBool::new(false),
            expired: AtomicBool::new(false),
            heartbeat: Mutex::new(Instant::now()),
        }
    }

    fn push(&self, mono: impl Iterator<Item = f32>, limit: usize, rolling: bool) {
        let mut samples = self.samples.lock();
        let mut peak = 0f32;
        let left = if rolling {
            usize::MAX
        } else {
            limit.saturating_sub(samples.len())
        };
        for s in mono.take(left) {
            let sample = if s.is_finite() { s.clamp(-1., 1.) } else { 0. };
            peak = peak.max(sample.abs());
            samples.push(sample);
        }
        if rolling && samples.len() > limit {
            let cut = samples.len() - limit;
            samples.drain(..cut);
        } else if !rolling && samples.len() == limit {
            self.full.store(true, Relaxed);
        }
        self.peak.fetch_max(peak.to_bits(), Relaxed);
    }

    fn peak(&self) -> f32 {
        f32::from_bits(self.peak.swap(0, Relaxed))
    }

    fn check(&self) -> Result<()> {
        ensure!(!self.expired.load(Relaxed), "VOICE_EXPIRED");
        ensure!(!self.failed.load(Relaxed), "VOICE_DEVICE");
        Ok(())
    }

    fn active(&self, foreground: bool) -> bool {
        foreground && self.heartbeat.lock().elapsed() < HEARTBEAT
    }
}

fn stream(audio: &Arc<Audio>, rolling: bool) -> Result<(cpal::Stream, u32)> {
    let dev = cpal::default_host()
        .default_input_device()
        .ok_or_else(|| anyhow!("没有找到麦克风"))?;
    let cfg = dev.default_input_config()?;
    let rate = cfg.sample_rate().0;
    ensure!(rate > 0 && rate <= 384_000, "麦克风采样率不可用");
    let channels = cfg.channels().max(1) as usize;
    let limit = rate as usize * if rolling { 30 } else { MAX_SECS };
    // 打开设备时预留样本空间，避免在实时回调中扩容。
    audio
        .samples
        .lock()
        .try_reserve_exact(limit + rate as usize)?;
    let save = audio.clone();
    let status = audio.clone();
    let on_error = move |_| status.failed.store(true, Relaxed);
    macro_rules! input {
        ($sample:ty) => {
            dev.build_input_stream(
                &cfg.into(),
                move |data: &[$sample], _| {
                    let mono = data.chunks_exact(channels).map(|frame| {
                        frame
                            .iter()
                            .map(|&s| cpal::Sample::to_sample::<f32>(s))
                            .sum::<f32>()
                            / channels as f32
                    });
                    save.push(mono, limit, rolling);
                },
                on_error,
                None,
            )?
        };
    }
    let stream = match cfg.sample_format() {
        cpal::SampleFormat::F32 => input!(f32),
        cpal::SampleFormat::I16 => input!(i16),
        cpal::SampleFormat::I32 => input!(i32),
        cpal::SampleFormat::U16 => input!(u16),
        _ => return Err(anyhow!("不支持这个麦克风的格式")),
    };
    stream.play()?;
    Ok((stream, rate))
}

pub struct Capture {
    audio: Arc<Audio>,
    rate: u32,
    stop: mpsc::Sender<()>,
    thread: Option<std::thread::JoinHandle<()>>,
}

impl Capture {
    pub(crate) fn shadow(on_level: impl Fn(f32) + Send + 'static) -> Result<Self> {
        Self::open(Mode::Shadow(Box::new(on_level)))
    }

    pub fn voice(foreground: fn() -> bool) -> Result<Self> {
        Self::open(Mode::Voice(foreground))
    }

    fn open(mode: Mode) -> Result<Self> {
        let lease = Lease::acquire()?;
        let audio = Arc::new(Audio::new());
        let shared = audio.clone();
        let (stop, rx) = mpsc::channel();
        let (ready, rate) = mpsc::channel();
        // CPAL 的流只在创建它的线程销毁。打开失败或断连也会归还独占权。
        let thread = std::thread::spawn(move || {
            let _lease = lease;
            let (mic, rate) = match stream(&shared, matches!(mode, Mode::Shadow(_))) {
                Ok(pair) => pair,
                Err(error) => {
                    let _ = ready.send(Err(error));
                    return;
                }
            };
            let started = Instant::now();
            *shared.heartbeat.lock() = started;
            if ready.send(Ok(rate)).is_err() {
                return;
            }
            let mut mic = Some(mic);
            while let Err(mpsc::RecvTimeoutError::Timeout) =
                rx.recv_timeout(Duration::from_millis(80))
            {
                if shared.failed.load(Relaxed) {
                    break;
                }
                match &mode {
                    Mode::Shadow(on_level) => on_level(shared.peak()),
                    Mode::Voice(foreground) => {
                        if !shared.active(foreground()) {
                            shared.expired.store(true, Relaxed);
                            drop(mic.take());
                            shared.samples.lock().clear();
                            break;
                        }
                        if started.elapsed().as_secs() >= MAX_SECS as u64
                            || shared.full.load(Relaxed)
                        {
                            drop(mic.take());
                            shared.full.store(true, Relaxed);
                        }
                    }
                }
            }
        });
        let rate = rate.recv().map_err(|_| anyhow!("麦克风打不开"))??;
        Ok(Self {
            audio,
            rate,
            stop,
            thread: Some(thread),
        })
    }

    pub(crate) fn clear(&self) {
        self.audio.samples.lock().clear();
    }

    pub(crate) fn snapshot(&self) -> Vec<f32> {
        let raw = self.audio.samples.lock().clone();
        crate::asr::resample(&raw, self.rate, 16000)
    }

    pub fn level(&self) -> Result<(f32, bool)> {
        self.audio.check()?;
        ensure!(self.audio.active(true), "VOICE_EXPIRED");
        *self.audio.heartbeat.lock() = Instant::now();
        Ok((self.audio.peak(), self.audio.full.load(Relaxed)))
    }

    pub fn expired(&self) -> bool {
        self.audio.check().is_err()
    }

    fn stop(&mut self) {
        if let Some(thread) = self.thread.take() {
            let _ = self.stop.send(());
            if thread.join().is_err() {
                self.audio.failed.store(true, Relaxed);
            }
        }
    }

    pub fn finish(mut self) -> Result<Vec<f32>> {
        self.stop();
        self.audio.check()?;
        ensure!(self.audio.active(true), "VOICE_EXPIRED");
        Ok(crate::asr::resample(
            &self.audio.samples.lock(),
            self.rate,
            16000,
        ))
    }
}

impl Drop for Capture {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_keeps_first_samples_shadow_keeps_last_and_peak_is_consumed_once() {
        let audio = Audio::new();
        let values = [0.1, -0.5, 0.3, 0.7];
        audio.push(values.into_iter(), 3, false);
        audio.push([0.8].into_iter(), 3, false);
        assert!(audio.full.load(Relaxed));
        assert_eq!(*audio.samples.lock(), values[..3]);
        assert_eq!(audio.peak(), 0.5);
        assert_eq!(audio.peak(), 0.);
        let shadow = Audio::new();
        shadow.push(values.into_iter(), 3, true);
        assert_eq!(*shadow.samples.lock(), values[1..]);
        assert!(!shadow.full.load(Relaxed));
    }

    #[test]
    fn voice_only_one_microphone_owner_at_a_time() {
        let lease = Lease::acquire().unwrap();
        assert!(Lease::acquire().is_err());
        drop(lease);
        assert!(Lease::acquire().is_ok());
    }

    #[test]
    fn voice_requires_foreground_and_a_live_heartbeat() {
        let audio = Audio::new();
        assert!(audio.active(true));
        assert!(!audio.active(false));
        *audio.heartbeat.lock() -= HEARTBEAT;
        assert!(!audio.active(true));
    }
}
