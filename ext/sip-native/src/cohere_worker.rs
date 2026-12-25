/**
 * [INPUT]: transcribe.cpp 0.6.0 的 C 接口、Q8_0 权重和待识别音频（macOS arm64 / Windows x64）。
 * [OUTPUT]: 以原生词时间切分字幕。Windows 下通过 SetDllDirectoryW 注册运行时目录并按 UTF-8 传路径（支持 TRANSCRIBE_BACKENDS=cpu 回退）。对高 token 密度语种（中日韩越阿）自适应收紧切片窗口（16–22s），对超长/截断/重复分段（17/18/19）按静音谷递归二分恢复，过短片段（21）自动跳过。按 SubCast 子进程协议输出语言、进度和带时间的句子。
 * [POS]: 分段前检查暂停标记。一次任务共用一个模型会话。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use anyhow::{Result, bail, ensure};
use libloading::Library;
use serde::Deserialize;
use serde_json::json;
use std::{
    ffi::{CStr, CString, c_char, c_void},
    path::Path,
    ptr,
};
use subcast_core::{asr, transcript, vad};

const SAMPLE_RATE: usize = 16_000;
const MIN_SPLIT_SAMPLES: usize = 4 * SAMPLE_RATE;
const MAX_SPLIT_DEPTH: u8 = 4;

const STATUS_OK: i32 = 0;
const STATUS_OUT_OF_MEMORY: i32 = 7;
const STATUS_BACKEND_ERROR: i32 = 8;
const STATUS_UNSUPPORTED_LANGUAGE: i32 = 10;
const STATUS_AUDIO_TOO_LONG: i32 = 17;
const STATUS_OUTPUT_TRUNCATED: i32 = 18;
const STATUS_OUTPUT_REPETITION: i32 = 19;
const STATUS_AUDIO_TOO_SHORT: i32 = 21;

#[derive(Debug, Clone, PartialEq, Eq)]
enum DecodeOutcome {
    Ok {
        text: String,
        language: String,
    },
    NeedsSplit {
        rc: i32,
        partial_text: String,
        language: String,
    },
    TooShort,
}

// transcribe.h v0.6.0。初始化前逐一核对 C 结构大小。
#[repr(C)]
#[derive(Default)]
struct Load {
    size: u64,
    backend: i32,
    device: *mut c_void,
    no_mmap: bool,
    metadata_only: bool,
}
#[repr(C)]
#[derive(Default)]
struct Session {
    size: u64,
    threads: i32,
    kv_type: i32,
    context: i32,
}
#[repr(C)]
#[derive(Default)]
struct Run {
    size: u64,
    task: i32,
    timestamps: i32,
    pnc: i32,
    itn: i32,
    diarize: i32,
    language: *const c_char,
    target: *const c_char,
    special: bool,
    family: *const c_void,
    drafts: i32,
    vocab: *const *const c_char,
    n_vocab: i32,
    prompt: *const c_char,
    prefix: *const c_char,
    style: i32,
}
#[repr(C)]
#[derive(Default)]
struct Word {
    size: u64,
    start_ms: i64,
    end_ms: i64,
    segment: i32,
    first_token: i32,
    n_tokens: i32,
    text: *const c_char,
}
type Handle = *mut c_void;
type Free = unsafe extern "C" fn(Handle);
type Read = unsafe extern "C" fn(*const c_void) -> *const c_char;
type Infer = unsafe extern "C" fn(Handle, *const f32, i32, *const Run) -> i32;
type Open = unsafe extern "C" fn(*const c_char, *const Load, *const Session, *mut Handle) -> i32;
#[derive(Deserialize, Default)]
struct CohereContext {
    #[serde(default)]
    prompt: String,
    #[serde(default)]
    hotwords: Vec<String>,
}

struct Decoder {
    handle: Handle,
    free: Free,
    infer: Infer,
    text: Read,
    language: Read,
    init: unsafe extern "C" fn(*mut Run),
    status_string: Option<unsafe extern "C" fn(i32) -> *const c_char>,
    use_context: bool,
    _library: Library,
}
impl Drop for Decoder {
    fn drop(&mut self) {
        // 会话独占指针。动态库在释放后才卸载。
        unsafe { (self.free)(self.handle) };
    }
}

#[cfg(windows)]
fn prepare_windows_dll_search(root: &Path, dll_path: &Path) -> Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{Win32::System::LibraryLoader::SetDllDirectoryW, core::PCWSTR};
    asr::place_runtime(dll_path);
    let wide: Vec<u16> = root
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    // Plain Library::new resolves sibling DLLs (ggml*.dll) and backend plugins via SetDllDirectoryW.
    unsafe { SetDllDirectoryW(PCWSTR(wide.as_ptr())) }?;
    Ok(())
}

impl Decoder {
    fn open(model: &Path) -> Result<Self> {
        let data_dir = crate::state::sip_data_dir()?;
        let root = crate::cohere::strip_verbatim_prefix(&crate::cohere::runtime_dir(&data_dir));
        let model = crate::cohere::strip_verbatim_prefix(model);
        let dylib_path = root.join(crate::cohere::runtime_library_name());
        ensure!(
            dylib_path.is_file(),
            "缺少 Cohere 引擎组件，请在设置中重新下载或联网转写以自动补全"
        );
        #[cfg(windows)]
        prepare_windows_dll_search(&root, &dylib_path)?;
        // transcribe-path.h expects UTF-8 paths on Windows (converts via std::filesystem::u8path).
        let path = CString::new(root.to_string_lossy().as_bytes())?;
        let weights = CString::new(model.to_string_lossy().as_bytes())?;
        // 所有符号都来自按需校验缓存的签名版本。参数在调用期间存活。成功后才接管会话。
        unsafe {
            let lib = Library::new(&dylib_path)?;
            let size =
                lib.get::<unsafe extern "C" fn(i32) -> usize>(b"transcribe_abi_struct_size")?;
            ensure!(
                size(0) == size_of::<Load>()
                    && size(1) == size_of::<Session>()
                    && size(2) == size_of::<Run>()
                    && size(7) == size_of::<Word>(),
                "Cohere 引擎版本不匹配"
            );
            let backends =
                lib.get::<unsafe extern "C" fn(*const c_char) -> i32>(b"transcribe_init_backends")?;
            ensure!(backends(path.as_ptr()) == 0, "无法启动 Cohere 引擎");
            let mut load = Load::default();
            let mut session = Session::default();
            lib.get::<unsafe extern "C" fn(*mut Load)>(b"transcribe_model_load_params_init")?(
                &mut load,
            );
            lib.get::<unsafe extern "C" fn(*mut Session)>(b"transcribe_session_params_init")?(
                &mut session,
            );
            if std::env::var("TRANSCRIBE_BACKENDS")
                .is_ok_and(|v| v.trim().eq_ignore_ascii_case("cpu"))
            {
                load.backend = 1;
            }
            session.threads =
                std::thread::available_parallelism().map_or(4, |n| n.get().clamp(2, 6) as i32);
            let free = *lib.get::<Free>(b"transcribe_session_free")?;
            let init = *lib.get(b"transcribe_run_params_init")?;
            let infer = *lib.get::<Infer>(b"transcribe_run")?;
            let text = *lib.get::<Read>(b"transcribe_full_text")?;
            let language = *lib.get::<Read>(b"transcribe_detected_language")?;
            let status_string = lib
                .get::<unsafe extern "C" fn(i32) -> *const c_char>(b"transcribe_status_string")
                .ok()
                .map(|f| *f);
            let open = lib.get::<Open>(b"transcribe_open")?;
            let mut handle = ptr::null_mut();
            let mut rc = open(weights.as_ptr(), &load, &session, &mut handle);
            if rc == STATUS_BACKEND_ERROR {
                load.backend = 1;
                rc = open(weights.as_ptr(), &load, &session, &mut handle);
            }
            ensure!(rc == STATUS_OK && !handle.is_null(), "无法打开 Cohere 模型（{rc}）");
            Ok(Self {
                handle,
                free,
                init,
                infer,
                text,
                language,
                status_string,
                use_context: true,
                _library: lib,
            })
        }
    }
    fn words(&self, offset: f64, end: f64) -> Result<Vec<subcast_core::model::WordTiming>> {
        use subcast_core::model::WordTiming;
        let mut out = Vec::new();
        // C 层保留词串所有权。在下一段解码前复制并换算为全片秒数。
        unsafe {
            let count = self
                ._library
                .get::<unsafe extern "C" fn(*const c_void) -> i32>(b"transcribe_n_words")?;
            let init = self
                ._library
                .get::<unsafe extern "C" fn(*mut Word)>(b"transcribe_word_init")?;
            let get = self
                ._library
                .get::<unsafe extern "C" fn(*const c_void, i32, *mut Word) -> i32>(
                    b"transcribe_get_word",
                )?;
            for i in 0..count(self.handle) {
                let mut row = Word::default();
                init(&mut row);
                ensure!(get(self.handle, i, &mut row) == 0, "无法读取单词时间");
                if row.text.is_null() || row.start_ms < 0 || row.end_ms < row.start_ms {
                    continue;
                }
                let w = CStr::from_ptr(row.text).to_string_lossy().trim().to_owned();
                if !w.is_empty() {
                    out.push(WordTiming::new(
                        (offset + row.start_ms as f64 / 1000.).min(end),
                        (offset + row.end_ms as f64 / 1000.).min(end),
                        w,
                    ));
                }
            }
        }
        Ok(out)
    }

    fn format_error(&self, rc: i32) -> String {
        match rc {
            STATUS_OUT_OF_MEMORY => format!("Cohere 内存不足（{rc}）"),
            STATUS_BACKEND_ERROR => {
                if cfg!(target_os = "macos") {
                    format!("Cohere Metal 加速后端错误（{rc}）")
                } else {
                    format!("Cohere 加速后端错误（{rc}）")
                }
            }
            STATUS_UNSUPPORTED_LANGUAGE => format!("Cohere 不支持所选语言（{rc}）"),
            _ => {
                let detail = self.status_string.and_then(|f| unsafe {
                    let ptr = f(rc);
                    if ptr.is_null() {
                        None
                    } else {
                        let s = CStr::from_ptr(ptr).to_string_lossy().trim().to_owned();
                        (!s.is_empty()).then_some(s)
                    }
                });
                match detail {
                    Some(msg) => format!("Cohere 识别失败：{msg}（{rc}）"),
                    None => format!("Cohere 识别失败（{rc}）"),
                }
            }
        }
    }

    fn decode(
        &mut self,
        pcm: &[f32],
        lang: Option<&CStr>,
        prompt: Option<&CStr>,
        vocab_ptrs: &[*const c_char],
    ) -> Result<DecodeOutcome> {
        let mut params = Run::default();
        // 只传入单声道 16 kHz 样本。下一次调用前复制会话持有的文本。
        // prompt/vocab 关联的 CString 必须在整个 infer 调用期间存活。
        unsafe {
            (self.init)(&mut params);
            params.task = 0;
            params.timestamps = 3;
            params.style = 2;
            params.language = lang.map_or(ptr::null(), CStr::as_ptr);
            let using_ctx =
                self.use_context && (prompt.is_some() || !vocab_ptrs.is_empty());
            if using_ctx {
                params.prompt = prompt.map_or(ptr::null(), CStr::as_ptr);
                if !vocab_ptrs.is_empty() {
                    params.vocab = vocab_ptrs.as_ptr();
                    params.n_vocab = vocab_ptrs.len() as i32;
                }
            }
            let mut rc = (self.infer)(self.handle, pcm.as_ptr(), pcm.len().try_into()?, &params);
            let is_recoverable_chunk_code = matches!(
                rc,
                STATUS_AUDIO_TOO_LONG
                    | STATUS_OUTPUT_TRUNCATED
                    | STATUS_OUTPUT_REPETITION
                    | STATUS_AUDIO_TOO_SHORT
            );
            if rc != STATUS_OK && !is_recoverable_chunk_code && using_ctx {
                eprintln!("[cohere] infer failed with context (rc={rc}), retrying without context");
                self.use_context = false;
                let mut plain = Run::default();
                (self.init)(&mut plain);
                plain.task = 0;
                plain.timestamps = 3;
                plain.style = 2;
                plain.language = lang.map_or(ptr::null(), CStr::as_ptr);
                rc = (self.infer)(self.handle, pcm.as_ptr(), pcm.len().try_into()?, &plain);
            }
            let read = |f: Read| {
                let s = f(self.handle);
                if s.is_null() {
                    String::new()
                } else {
                    CStr::from_ptr(s).to_string_lossy().trim().to_owned()
                }
            };
            match rc {
                STATUS_OK => Ok(DecodeOutcome::Ok {
                    text: read(self.text),
                    language: read(self.language),
                }),
                STATUS_AUDIO_TOO_SHORT => Ok(DecodeOutcome::TooShort),
                STATUS_AUDIO_TOO_LONG | STATUS_OUTPUT_TRUNCATED | STATUS_OUTPUT_REPETITION => {
                    Ok(DecodeOutcome::NeedsSplit {
                        rc,
                        partial_text: read(self.text),
                        language: read(self.language),
                    })
                }
                _ => bail!("{}", self.format_error(rc)),
            }
        }
    }
}

trait ChunkBackend {
    fn decode_slice(&mut self, pcm: &[f32]) -> Result<DecodeOutcome>;
    fn read_words(&self, start: f64, end: f64) -> Result<Vec<subcast_core::model::WordTiming>>;
}

struct DecoderBackend<'a> {
    decoder: &'a mut Decoder,
    hint: Option<&'a CStr>,
    prompt: Option<&'a CStr>,
    vocab_ptrs: &'a [*const c_char],
}

impl ChunkBackend for DecoderBackend<'_> {
    fn decode_slice(&mut self, pcm: &[f32]) -> Result<DecodeOutcome> {
        self.decoder
            .decode(pcm, self.hint, self.prompt, self.vocab_ptrs)
    }

    fn read_words(&self, start: f64, end: f64) -> Result<Vec<subcast_core::model::WordTiming>> {
        self.decoder.words(start, end)
    }
}

fn find_split_index(pcm: &[f32]) -> usize {
    vad::find_silence_midpoint(pcm, SAMPLE_RATE as u32)
}

fn is_dense_token_lang(code: &str) -> bool {
    matches!(code, "zh" | "ja" | "ko" | "vi" | "ar")
}

fn chunk_window_for_lang(dense: bool) -> (f64, f64) {
    if dense { (16.0, 22.0) } else { (24.0, 30.0) }
}

fn is_dense_cjk_text(text: &str) -> bool {
    let mut total = 0usize;
    let mut dense = 0usize;
    for c in text.chars() {
        if c.is_whitespace() || c.is_ascii_punctuation() {
            continue;
        }
        total += 1;
        if matches!(
            c,
            '\u{3040}'..='\u{30ff}'
                | '\u{4e00}'..='\u{9fff}'
                | '\u{ac00}'..='\u{d7af}'
                | '\u{0600}'..='\u{06ff}'
        ) {
            dense += 1;
        }
    }
    total >= 6 && dense * 10 >= total * 3
}

fn salvage_truncated_leaf(rc: i32, text: &str) -> Option<String> {
    if rc != STATUS_OUTPUT_TRUNCATED {
        return None;
    }
    let had_replacement = text.contains('\u{FFFD}');
    let clean = text.split('\u{FFFD}').next().unwrap_or("").trim();
    if clean.is_empty() {
        return None;
    }
    let char_count = clean.chars().count();
    if had_replacement && char_count < 2 {
        return None;
    }
    if char_count > 120 {
        return None;
    }
    Some(clean.to_owned())
}

#[allow(clippy::too_many_arguments)]
fn decode_chunk_resilient(
    backend: &mut impl ChunkBackend,
    pcm: &[f32],
    start: f64,
    end: f64,
    depth: u8,
    marker: &str,
    on_language: &mut impl FnMut(&str),
    on_segment: &mut impl FnMut(subcast_core::model::Segment),
) -> Result<()> {
    if pcm.is_empty() {
        return Ok(());
    }
    wait_if_paused(marker);
    match backend.decode_slice(pcm)? {
        DecodeOutcome::TooShort => Ok(()),
        DecodeOutcome::Ok { text, language } => {
            if !text.is_empty() {
                if !language.is_empty() {
                    on_language(&language);
                }
                let words = backend.read_words(start, end)?;
                let segments = subcast_core::wordalign::sentences_from_words(&text, &words)
                    .unwrap_or_else(|| {
                        if let (Some(first), Some(last)) = (words.first(), words.last()) {
                            vec![subcast_core::model::Segment {
                                start: first.s,
                                end: last.e,
                                text,
                                words: Some(words),
                                speaker: None,
                            }]
                        } else {
                            transcript::split_timed(&text, start, end)
                        }
                    });
                for seg in segments {
                    on_segment(seg);
                }
            }
            Ok(())
        }
        DecodeOutcome::NeedsSplit {
            rc,
            partial_text,
            language,
        } => {
            if depth < MAX_SPLIT_DEPTH && pcm.len() >= MIN_SPLIT_SAMPLES {
                let split = find_split_index(pcm);
                let mid_sec = start + (end - start) * (split as f64 / pcm.len() as f64);
                eprintln!(
                    "[cohere] bisecting chunk [{start:.2}s..{end:.2}s] after rc={rc} (depth={depth}, split={mid_sec:.2}s)"
                );
                decode_chunk_resilient(
                    backend,
                    &pcm[..split],
                    start,
                    mid_sec,
                    depth + 1,
                    marker,
                    on_language,
                    on_segment,
                )?;
                decode_chunk_resilient(
                    backend,
                    &pcm[split..],
                    mid_sec,
                    end,
                    depth + 1,
                    marker,
                    on_language,
                    on_segment,
                )?;
            } else if let Some(clean) = salvage_truncated_leaf(rc, &partial_text) {
                eprintln!(
                    "[cohere] salvaging truncated leaf [{start:.2}s..{end:.2}s] after rc={rc} (depth={depth})"
                );
                if !language.is_empty() {
                    on_language(&language);
                }
                for seg in transcript::split_timed(&clean, start, end) {
                    on_segment(seg);
                }
            } else {
                eprintln!(
                    "[cohere] skipping unreadable leaf [{start:.2}s..{end:.2}s] after rc={rc} (depth={depth})"
                );
            }
            Ok(())
        }
    }
}

fn load_context() -> CohereContext {
    let Ok(path) = std::env::var("SIP_COHERE_CTX_FILE") else {
        return CohereContext::default();
    };
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return CohereContext::default();
    }
    std::fs::read_to_string(trimmed)
        .ok()
        .and_then(|s| serde_json::from_str::<CohereContext>(&s).ok())
        .unwrap_or_default()
}

fn run(audio: &str, model: &str, lang: &str, marker: &str) -> Result<()> {
    let code = lang.split(['-', '_']).next().unwrap_or("").to_lowercase();
    let mut dense = is_dense_token_lang(&code);
    let hint = match code.as_str() {
        "" | "auto" => None,
        "en" | "de" | "fr" | "it" | "es" | "pt" | "el" | "nl" | "pl" | "zh" | "ja" | "ko"
        | "vi" | "ar" => Some(CString::new(code)?),
        _ => bail!("Cohere 不支持所选语言，请切换到 Whisper 或 Qwen3"),
    };
    let ctx = load_context();
    let prompt_c = {
        let p = ctx.prompt.trim();
        (!p.is_empty()).then(|| CString::new(p.replace('\0', "")).ok()).flatten()
    };
    let vocab_cs: Vec<CString> = ctx
        .hotwords
        .into_iter()
        .map(|w| w.trim().replace('\0', ""))
        .filter(|w| !w.is_empty())
        .take(60)
        .filter_map(|w| CString::new(w).ok())
        .collect();
    let vocab_ptrs: Vec<*const c_char> = vocab_cs.iter().map(|s| s.as_ptr()).collect();

    let audio_path = Path::new(audio);
    let samples = if asr::is_wav_16k_mono_pcm(audio_path) {
        asr::read_wav_16k(audio_path)?
    } else {
        asr::decode_16k_mono(audio_path)?
    };
    let mut decoder = Decoder::open(Path::new(model))?;
    let mut backend = DecoderBackend {
        decoder: &mut decoder,
        hint: hint.as_deref(),
        prompt: prompt_c.as_deref(),
        vocab_ptrs: &vocab_ptrs,
    };
    let mut detected = false;
    let (target, max) = chunk_window_for_lang(dense);
    let mut pending = vad::split_audio_chunks(&samples, SAMPLE_RATE as u32, target, max);
    let mut idx = 0usize;
    while idx < pending.len() {
        let (start, end, i, j) = pending[idx];
        idx += 1;
        let mut chunk_lang_dense = false;
        let mut chunk_text_dense = false;
        decode_chunk_resilient(
            &mut backend,
            &samples[i..j],
            start,
            end,
            0,
            marker,
            &mut |language| {
                if is_dense_token_lang(language) {
                    chunk_lang_dense = true;
                }
                if !detected {
                    println!("{}", json!({"type":"language","language":language}));
                    detected = true;
                }
            },
            &mut |seg| {
                if !dense && is_dense_cjk_text(&seg.text) {
                    chunk_text_dense = true;
                }
                println!(
                    "{}",
                    json!({"type":"final_segment","text":seg.text,"start":seg.start,"end":seg.end,"words":seg.words})
                );
            },
        )?;
        println!(
            "{}",
            json!({"type":"progress","p":j as f64/samples.len() as f64})
        );
        if !dense && (chunk_lang_dense || chunk_text_dense) && j < samples.len() {
            dense = true;
            let base_sec = j as f64 / SAMPLE_RATE as f64;
            eprintln!(
                "[cohere] detected dense-token language at {base_sec:.2}s, tightening remaining chunks to 16-22s"
            );
            let (dt, dm) = chunk_window_for_lang(true);
            pending = vad::split_audio_chunks(&samples[j..], SAMPLE_RATE as u32, dt, dm)
                .into_iter()
                .map(|(s, e, si, ei)| (base_sec + s, base_sec + e, j + si, j + ei))
                .collect();
            idx = 0;
        }
    }
    wait_if_paused(marker);
    Ok(())
}
fn wait_if_paused(marker: &str) {
    if marker.is_empty() {
        return;
    }
    let path = Path::new(marker);
    while path.is_file() {
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}
pub fn main(audio: &str, model: &str, lang: &str, marker: &str) -> i32 {
    if let Err(e) = run(audio, model, lang, marker) {
        println!("{}", json!({"type":"error","message":e.to_string()}));
        return 1;
    }
    0
}

#[cfg(all(test, target_os = "windows", target_arch = "x86_64"))]
pub(crate) fn probe_runtime_abi(root: &Path) -> Result<i32> {
    let root = crate::cohere::strip_verbatim_prefix(root);
    let dll_path = root.join(crate::cohere::runtime_library_name());
    ensure!(dll_path.is_file(), "missing {}", dll_path.display());
    prepare_windows_dll_search(&root, &dll_path)?;
    let path_c = CString::new(root.to_string_lossy().as_bytes())?;
    unsafe {
        let lib = Library::new(&dll_path)?;
        let size = lib.get::<unsafe extern "C" fn(i32) -> usize>(b"transcribe_abi_struct_size")?;
        ensure!(
            size(0) == size_of::<Load>()
                && size(1) == size_of::<Session>()
                && size(2) == size_of::<Run>()
                && size(7) == size_of::<Word>(),
            "Cohere ABI struct size mismatch"
        );
        let init_backends =
            lib.get::<unsafe extern "C" fn(*const c_char) -> i32>(b"transcribe_init_backends")?;
        let rc = init_backends(path_c.as_ptr());
        ensure!(rc == STATUS_OK, "transcribe_init_backends failed ({rc})");
        let device_count = lib.get::<unsafe extern "C" fn() -> i32>(b"transcribe_device_count")?;
        Ok(device_count())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use subcast_core::model::{Segment, WordTiming};

    struct FakeBackend {
        handler: Box<dyn FnMut(&[f32]) -> Result<DecodeOutcome>>,
        words: Vec<WordTiming>,
    }

    impl ChunkBackend for FakeBackend {
        fn decode_slice(&mut self, pcm: &[f32]) -> Result<DecodeOutcome> {
            (self.handler)(pcm)
        }

        fn read_words(&self, start: f64, end: f64) -> Result<Vec<WordTiming>> {
            if !self.words.is_empty() {
                return Ok(self.words.clone());
            }
            Ok(vec![WordTiming::new(start, end, "ok".into())])
        }
    }

    #[test]
    fn find_split_index_prefers_silence_valley_and_centers_flat_audio() {
        let total = 30 * SAMPLE_RATE;
        let mut pcm = vec![0.4f32; total];
        // Put a 1.5s silence valley around 12s (40% of 30s).
        let sil_start = 11 * SAMPLE_RATE + SAMPLE_RATE / 4;
        let sil_end = 12 * SAMPLE_RATE + SAMPLE_RATE * 3 / 4;
        for s in &mut pcm[sil_start..sil_end] {
            *s = 0.0;
        }
        let split = find_split_index(&pcm);
        assert!(
            split >= sil_start && split <= sil_end,
            "expected split inside silence valley [{sil_start}..{sil_end}], got {split}"
        );

        let flat = vec![0.0f32; total];
        let flat_split = find_split_index(&flat);
        let mid = total / 2;
        assert!(
            flat_split.abs_diff(mid) <= SAMPLE_RATE / 2,
            "expected flat split near {mid}, got {flat_split}"
        );
    }

    #[test]
    fn bisects_on_truncation_and_repetition_preserving_order_and_timestamps() -> Result<()> {
        let pcm = vec![0.0f32; 30 * SAMPLE_RATE];
        let mut call_idx = 0usize;
        let mut backend = FakeBackend {
            handler: Box::new(move |slice| {
                if slice.len() > 20 * SAMPLE_RATE {
                    Ok(DecodeOutcome::NeedsSplit {
                        rc: STATUS_OUTPUT_TRUNCATED,
                        partial_text: "bad\u{FFFD}\u{FFFD}".into(),
                        language: "zh".into(),
                    })
                } else if slice.len() > 10 * SAMPLE_RATE {
                    Ok(DecodeOutcome::NeedsSplit {
                        rc: STATUS_OUTPUT_REPETITION,
                        partial_text: "dup dup dup".into(),
                        language: "zh".into(),
                    })
                } else {
                    call_idx += 1;
                    Ok(DecodeOutcome::Ok {
                        text: format!("part{call_idx}"),
                        language: "zh".into(),
                    })
                }
            }),
            words: vec![],
        };

        let mut langs = Vec::new();
        let mut segs: Vec<Segment> = Vec::new();
        decode_chunk_resilient(
            &mut backend,
            &pcm,
            100.0,
            130.0,
            0,
            "",
            &mut |lang| {
                if langs.is_empty() {
                    langs.push(lang.to_owned());
                }
            },
            &mut |seg| segs.push(seg),
        )?;

        assert_eq!(langs, vec!["zh"]);
        assert_eq!(segs.len(), 4);
        assert_eq!(
            segs.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(),
            vec!["part1", "part2", "part3", "part4"]
        );
        assert!((segs[0].start - 100.0).abs() < 1e-6);
        assert!((segs[3].end - 130.0).abs() < 1e-6);
        for w in segs.windows(2) {
            assert!(w[0].end <= w[1].start + 1e-6);
        }
        Ok(())
    }

    #[test]
    fn skips_too_short_and_corrupted_leaf_without_failing() -> Result<()> {
        let short_pcm = vec![0.0f32; 2 * SAMPLE_RATE];

        // rc=21 TooShort produces 0 segments and Ok.
        let mut b_short = FakeBackend {
            handler: Box::new(|_| Ok(DecodeOutcome::TooShort)),
            words: vec![],
        };
        let mut segs = Vec::new();
        decode_chunk_resilient(&mut b_short, &short_pcm, 0.0, 2.0, 0, "", &mut |_| {}, &mut |s| segs.push(s))?;
        assert!(segs.is_empty());

        // Leaf with rc=18 and valid short prefix before U+FFFD is salvaged.
        let mut b_salvage = FakeBackend {
            handler: Box::new(|_| {
                Ok(DecodeOutcome::NeedsSplit {
                    rc: STATUS_OUTPUT_TRUNCATED,
                    partial_text: "刮刮\u{FFFD}\u{FFFD}\u{FFFD}".into(),
                    language: "zh".into(),
                })
            }),
            words: vec![],
        };
        let mut salvaged = Vec::new();
        decode_chunk_resilient(&mut b_salvage, &short_pcm, 10.0, 12.0, 0, "", &mut |_| {}, &mut |s| salvaged.push(s))?;
        assert_eq!(salvaged.len(), 1);
        assert_eq!(salvaged[0].text, "刮刮");

        // Pure replacement chars, >120-char loop, 1-char prefix before replacement, and rc=19 are dropped.
        assert_eq!(salvage_truncated_leaf(STATUS_OUTPUT_TRUNCATED, "\u{FFFD}\u{FFFD}"), None);
        assert_eq!(salvage_truncated_leaf(STATUS_OUTPUT_TRUNCATED, "啊\u{FFFD}\u{FFFD}"), None);
        assert_eq!(salvage_truncated_leaf(STATUS_OUTPUT_TRUNCATED, &"啊".repeat(121)), None);
        assert_eq!(salvage_truncated_leaf(STATUS_OUTPUT_REPETITION, "刮刮刮刮"), None);
        assert_eq!(salvage_truncated_leaf(STATUS_AUDIO_TOO_LONG, "valid text"), None);
        assert_eq!(
            salvage_truncated_leaf(STATUS_OUTPUT_TRUNCATED, "正常一句"),
            Some("正常一句".to_owned())
        );

        let mut b_rep = FakeBackend {
            handler: Box::new(|_| {
                Ok(DecodeOutcome::NeedsSplit {
                    rc: STATUS_OUTPUT_REPETITION,
                    partial_text: "重复重复重复".into(),
                    language: "zh".into(),
                })
            }),
            words: vec![],
        };
        let mut rep_segs = Vec::new();
        decode_chunk_resilient(&mut b_rep, &short_pcm, 20.0, 22.0, 0, "", &mut |_| {}, &mut |s| rep_segs.push(s))?;
        assert!(rep_segs.is_empty());
        Ok(())
    }

    #[test]
    fn fatal_error_still_propagates() {
        let pcm = vec![0.0f32; 10 * SAMPLE_RATE];
        let mut backend = FakeBackend {
            handler: Box::new(|_| bail!("Cohere 内存不足（7）")),
            words: vec![],
        };
        let err = decode_chunk_resilient(&mut backend, &pcm, 0.0, 10.0, 0, "", &mut |_| {}, &mut |_| {})
            .expect_err("fatal error must propagate");
        assert!(err.to_string().contains("内存不足"));
    }

    #[test]
    fn dense_token_lang_and_chunk_window_detection() {
        assert!(is_dense_token_lang("zh"));
        assert!(is_dense_token_lang("ja"));
        assert!(is_dense_token_lang("ko"));
        assert!(is_dense_token_lang("vi"));
        assert!(is_dense_token_lang("ar"));
        assert!(!is_dense_token_lang("en"));
        assert!(!is_dense_token_lang("auto"));

        assert_eq!(chunk_window_for_lang(true), (16.0, 22.0));
        assert_eq!(chunk_window_for_lang(false), (24.0, 30.0));

        assert!(is_dense_cjk_text("我们今天聊聊黄仁勋"));
        assert!(is_dense_cjk_text("AI Agent 开发实战"));
        assert!(!is_dense_cjk_text("Hello world, this is English."));
        assert!(!is_dense_cjk_text("你好"));
    }
}
