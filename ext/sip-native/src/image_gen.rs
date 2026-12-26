/**
 * [INPUT]: visualBrief 标识已通过原图生成的绘图方案。SipState 提供设置和目录。reqwest 调用云端接口。subcast-core 与 OAR 运行独立 Codex 生图进程。
 * [OUTPUT]: 提供对话生图、取消、模型查询和画幅映射。desktop_files 将成图路径转换为 file URL。
 * [POS]: 连接问答界面与各绘图引擎。生图与只读问答使用独立进程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::{anyhow, Context, Result};
use base64::Engine;
use once_cell::sync::Lazy;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use subcast_core::{agents, llm, settings};
use tokio::sync::Notify;

struct ImageCancelToken {
    cancelled: AtomicBool,
    notify: Notify,
}

impl ImageCancelToken {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            cancelled: AtomicBool::new(false),
            notify: Notify::new(),
        })
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.notify.notify_waiters();
    }

    fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    async fn cancelled(&self) {
        let notified = self.notify.notified();
        if self.is_cancelled() {
            return;
        }
        notified.await;
    }
}

static IMAGE_CANCEL_TOKENS: Lazy<StdMutex<HashMap<String, Arc<ImageCancelToken>>>> =
    Lazy::new(|| StdMutex::new(HashMap::new()));

struct ImageCancelGuard(Option<String>);

impl Drop for ImageCancelGuard {
    fn drop(&mut self) {
        if let Some(id) = self.0.take() {
            if let Ok(mut map) = IMAGE_CANCEL_TOKENS.lock() {
                map.remove(&id);
            }
        }
    }
}

pub fn cancel_image_job(request_id: &str) -> bool {
    let rid = request_id.trim();
    if rid.is_empty() {
        return false;
    }
    if let Ok(map) = IMAGE_CANCEL_TOKENS.lock() {
        if let Some(token) = map.get(rid) {
            token.cancel();
            return true;
        }
    }
    false
}

pub fn map_aspect_ratio_to_size(ratio: &str, provider_id: &str) -> &'static str {
    let is_ark_or_jimeng = matches!(provider_id, "doubao" | "image-custom");
    match ratio.trim() {
        "16:9" => {
            if is_ark_or_jimeng {
                "2560x1440"
            } else {
                "1536x1024"
            }
        }
        "9:16" => {
            if is_ark_or_jimeng {
                "1440x2560"
            } else {
                "1024x1536"
            }
        }
        "3:4" => {
            if is_ark_or_jimeng {
                "1728x2304"
            } else {
                "1024x1536"
            }
        }
        "4:3" => {
            if is_ark_or_jimeng {
                "2304x1728"
            } else {
                "1536x1024"
            }
        }
        _ => {
            if is_ark_or_jimeng {
                "2048x2048"
            } else {
                "1024x1024"
            }
        }
    }
}

fn generated_images_dir(state: &SipState) -> Result<PathBuf> {
    let dir = state.data_dir.join("generated-images");
    std::fs::create_dir_all(&dir).context("无法创建生图缓存目录")?;
    Ok(dir)
}

fn save_image_bytes(dir: &Path, bytes: &[u8], ext: &str) -> Result<PathBuf> {
    let clean_ext = match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => "jpg",
        "webp" => "webp",
        "gif" => "gif",
        _ => "png",
    };
    let ts = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let rand_suffix = format!("{:08x}", rand_u32());
    let path = dir.join(format!("sip-img-{ts}-{rand_suffix}.{clean_ext}"));
    std::fs::write(&path, bytes).context("写入生成图片失败")?;
    Ok(path)
}

fn rand_u32() -> u32 {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(42);
    nanos ^ (std::process::id().wrapping_mul(2654435761))
}

fn ext_from_mime(mime: &str) -> &'static str {
    let l = mime.to_ascii_lowercase();
    if l.contains("jpeg") || l.contains("jpg") {
        "jpg"
    } else if l.contains("webp") {
        "webp"
    } else if l.contains("gif") {
        "gif"
    } else {
        "png"
    }
}

fn is_image_model_entry(item: &Value) -> bool {
    if item["type"].as_str() == Some("image") {
        return true;
    }
    for path in [
        item.pointer("/capabilities/output_modalities"),
        item.pointer("/modalities/output_modalities"),
    ] {
        if let Some(arr) = path.and_then(Value::as_array) {
            if arr.iter().any(|v| v.as_str() == Some("image")) {
                return true;
            }
        }
    }
    let id = item["id"]
        .as_str()
        .or_else(|| item["name"].as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if id.is_empty() || id.contains("video") || id.contains("embedding") || id.contains("audio") {
        return false;
    }
    const IMAGE_HINTS: &[&str] = &[
        "seedream",
        "jimeng",
        "gpt-image",
        "dall-e",
        "imagen",
        "-image",
        "nano-banana",
        "flux",
        "kolors",
        "wanx",
        "qwen-image",
        "ideogram",
        "recraft",
    ];
    IMAGE_HINTS.iter().any(|h| id.contains(h))
}

pub async fn fetch_image_models(
    state: &SipState,
    provider_id: &str,
    base_url_override: Option<&str>,
    api_key_override: Option<&str>,
) -> Result<Value> {
    if provider_id == "cli-codex" {
        return Ok(json!({
            "providerId": "cli-codex",
            "models": [
                { "id": "codex-builtin", "name": "Codex 内置生图（ChatGPT 套餐）" }
            ]
        }));
    }

    let subcast = settings::load_effective(&state.subcast).unwrap_or_else(|_| settings::defaults_json());
    let base_url = base_url_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            if provider_id == "image-custom" {
                subcast["imageCustomBaseUrl"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
            } else {
                subcast["providers"][provider_id]["baseUrl"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .or_else(|| {
                        settings::PROVIDER_PRESETS
                            .iter()
                            .find(|p| p.id == provider_id)
                            .map(|p| p.base_url.to_string())
                            .filter(|s| !s.is_empty())
                    })
            }
        })
        .ok_or_else(|| anyhow!("请先填写生图接口地址 (Base URL)"))?;

    let key = api_key_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| resolve_image_api_key(provider_id));

    let is_gemini = provider_id == "google-gemini"
        || base_url.to_ascii_lowercase().contains("generativelanguage.googleapis.com");

    let url = if is_gemini {
        "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000".to_string()
    } else {
        let trimmed = base_url.trim_end_matches('/');
        if trimmed.ends_with("/models") {
            trimmed.to_string()
        } else {
            format!("{trimmed}/models")
        }
    };

    let mut req = state
        .http()
        .get(&url)
        .header("Accept", "application/json")
        .timeout(Duration::from_secs(20));
    if let Some(k) = key.as_deref().filter(|s| !s.is_empty()) {
        if is_gemini {
            req = req.header("x-goog-api-key", k);
        } else {
            req = req.bearer_auth(k);
        }
    }
    let resp = req
        .send()
        .await
        .with_context(|| format!("无法连接生图模型列表接口：{url}"))?;
    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let body = resp.text().await.unwrap_or_default();
        return Err(anyhow!(
            "拉取生图模型列表失败（HTTP {code}）：{}",
            body.trim().chars().take(160).collect::<String>()
        ));
    }
    let val: Value = resp.json().await.context("生图模型列表返回非 JSON")?;
    let items = val["data"]
        .as_array()
        .or_else(|| val["models"].as_array())
        .or_else(|| val.as_array())
        .cloned()
        .unwrap_or_default();

    let mut models = Vec::new();
    for item in &items {
        if !is_image_model_entry(item) {
            continue;
        }
        let raw_id = item["id"]
            .as_str()
            .or_else(|| item["name"].as_str())
            .unwrap_or("")
            .trim();
        let norm_id = if is_gemini {
            raw_id.strip_prefix("models/").unwrap_or(raw_id)
        } else {
            raw_id
        };
        if norm_id.is_empty() {
            continue;
        }
        let display = item["display_name"]
            .as_str()
            .or_else(|| item["displayName"].as_str())
            .or_else(|| item["name"].as_str())
            .map(|s| if is_gemini { s.strip_prefix("models/").unwrap_or(s) } else { s })
            .filter(|s| !s.is_empty())
            .unwrap_or(norm_id);
        models.push(json!({ "id": norm_id, "name": display }));
    }

    Ok(json!({
        "providerId": provider_id,
        "models": models,
        "count": models.len(),
    }))
}

fn resolve_image_api_key(provider_id: &str) -> Option<String> {
    if provider_id == "image-custom" {
        return llm::get_key("image.custom");
    }
    llm::get_key(&format!("image.{provider_id}")).or_else(|| llm::get_key(provider_id))
}

fn resolve_effective_image_provider(subcast: &Value, requested: Option<&str>) -> String {
    if let Some(p) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        return p.to_string();
    }
    if let Some(p) = subcast["imageProvider"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return p.to_string();
    }
    // Smart auto-detection order for zero-config delight.
    if subcast["imageCustomBaseUrl"]
        .as_str()
        .is_some_and(|s| !s.trim().is_empty())
        && llm::get_key("image.custom").is_some()
    {
        return "image-custom".into();
    }
    if resolve_image_api_key("doubao").is_some() {
        return "doubao".into();
    }
    if resolve_image_api_key("google-gemini").is_some() {
        return "google-gemini".into();
    }
    if resolve_image_api_key("openai").is_some() {
        return "openai".into();
    }
    "cli-codex".into()
}

fn default_image_model_for(provider_id: &str) -> &'static str {
    match provider_id {
        "doubao" => "doubao-seedream-5-0-flash-260915",
        "image-custom" => "jimeng-5.0",
        "google-gemini" => "gemini-2.5-flash-image",
        "openai" => "gpt-image-1",
        "siliconflow" => "Kwai-Kolors/Kolors",
        "cli-codex" => "codex-builtin",
        _ => "gpt-image-1",
    }
}

async fn generate_openai_compat(
    state: &SipState,
    provider_id: &str,
    base_url: &str,
    api_key: Option<&str>,
    model: &str,
    prompt: &str,
    aspect_ratio: &str,
    out_dir: &Path,
) -> Result<(PathBuf, Option<String>)> {
    let url = format!("{}/images/generations", base_url.trim_end_matches('/'));
    let size = map_aspect_ratio_to_size(aspect_ratio, provider_id);
    let mut body = json!({
        "model": model,
        "prompt": prompt,
        "size": size,
        "n": 1,
    });
    if provider_id == "doubao" {
        body["response_format"] = json!("b64_json");
        body["watermark"] = json!(false);
    } else if provider_id == "openai" && !model.starts_with("gpt-image") {
        body["response_format"] = json!("b64_json");
    }

    let mut req = state
        .http()
        .post(&url)
        .timeout(Duration::from_secs(180))
        .json(&body);
    if let Some(k) = api_key.filter(|s| !s.trim().is_empty()) {
        req = req.bearer_auth(k.trim());
    }
    let resp = req
        .send()
        .await
        .with_context(|| format!("连接生图接口失败：{url}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let preview: String = text.trim().chars().take(240).collect();
        return Err(anyhow!(
            "生图请求失败（HTTP {}）：{}",
            status.as_u16(),
            preview
        ));
    }
    let v: Value = serde_json::from_str(&text).context("生图接口返回非 JSON")?;
    let first = v["data"]
        .as_array()
        .and_then(|a| a.first())
        .ok_or_else(|| anyhow!("生图接口未返回图片数据"))?;
    let revised = first["revised_prompt"].as_str().map(String::from);

    if let Some(b64) = first["b64_json"].as_str().filter(|s| !s.is_empty()) {
        let clean = b64
            .split_once(";base64,")
            .map(|(_, rest)| rest)
            .unwrap_or(b64);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(clean)
            .context("解码生成图片 base64 失败")?;
        let path = save_image_bytes(out_dir, &bytes, "png")?;
        return Ok((path, revised));
    }

    if let Some(img_url) = first["url"].as_str().filter(|s| !s.is_empty()) {
        let img_resp = state
            .http()
            .get(img_url)
            .timeout(Duration::from_secs(90))
            .send()
            .await
            .context("下载生成图片失败")?;
        if !img_resp.status().is_success() {
            return Err(anyhow!("下载生成图片失败（HTTP {}）", img_resp.status().as_u16()));
        }
        let ext = img_resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|h| h.to_str().ok())
            .map(ext_from_mime)
            .unwrap_or("png");
        let bytes = img_resp.bytes().await.context("读取图片字节流失败")?;
        let path = save_image_bytes(out_dir, &bytes, ext)?;
        return Ok((path, revised));
    }

    Err(anyhow!("生图响应中既没有 b64_json 也没有 url"))
}

async fn generate_gemini_native(
    state: &SipState,
    api_key: &str,
    model: &str,
    prompt: &str,
    aspect_ratio: &str,
    out_dir: &Path,
) -> Result<(PathBuf, Option<String>)> {
    let clean_model = model.trim().strip_prefix("models/").unwrap_or(model.trim());
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent"
    );
    let ratio_hint = if aspect_ratio.trim().is_empty() {
        String::new()
    } else {
        format!("\n\nPreferred aspect ratio: {aspect_ratio}")
    };
    let body = json!({
        "contents": [{
            "role": "user",
            "parts": [{ "text": format!("{prompt}{ratio_hint}") }]
        }],
        "generationConfig": {
            "responseModalities": ["TEXT", "IMAGE"]
        }
    });
    let resp = state
        .http()
        .post(&url)
        .header("x-goog-api-key", api_key.trim())
        .timeout(Duration::from_secs(180))
        .json(&body)
        .send()
        .await
        .context("连接 Gemini 生图接口失败")?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        let preview: String = text.trim().chars().take(240).collect();
        return Err(anyhow!(
            "Gemini 生图失败（HTTP {}）：{}",
            status.as_u16(),
            preview
        ));
    }
    let v: Value = serde_json::from_str(&text).context("Gemini 生图返回非 JSON")?;
    let parts = v
        .pointer("/candidates/0/content/parts")
        .and_then(Value::as_array)
        .ok_or_else(|| anyhow!("Gemini 未返回生成内容"))?;
    let mut caption = None;
    for part in parts {
        if let Some(t) = part["text"].as_str().filter(|s| !s.trim().is_empty()) {
            caption = Some(t.trim().to_string());
        }
        let inline = part.get("inlineData").or_else(|| part.get("inline_data"));
        if let Some(data_obj) = inline {
            if let Some(b64) = data_obj["data"].as_str().filter(|s| !s.is_empty()) {
                let mime = data_obj["mimeType"]
                    .as_str()
                    .or_else(|| data_obj["mime_type"].as_str())
                    .unwrap_or("image/png");
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(b64)
                    .context("解码 Gemini 图片失败")?;
                let path = save_image_bytes(out_dir, &bytes, ext_from_mime(mime))?;
                return Ok((path, caption));
            }
        }
    }
    Err(anyhow!(
        "Gemini 未返回图片（请确认所选模型支持图像输出，如 gemini-2.5-flash-image）"
    ))
}

fn find_codex_binary() -> Option<PathBuf> {
    // Respect Sip's dedicated image override and bundled macOS CLI before
    // falling back to the configured text-agent path and normal discovery.
    std::env::var_os("QIAOMU_CODEX_BIN")
        .and_then(|p| std::path::absolute(p).ok())
        .filter(|p| p.is_file())
        .or_else(|| {
            [
                "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
                "/Applications/ChatGPT.app/Contents/Resources/codex",
            ]
            .into_iter()
            .map(PathBuf::from)
            .find(|p| p.is_absolute() && p.is_file())
        })
        .or_else(|| agents::path_of(agents::Kind::Codex))
}

async fn generate_codex_builtin(
    prompt: &str,
    aspect_ratio: &str,
    model: Option<&str>,
    out_dir: &Path,
) -> Result<(PathBuf, Option<String>)> {
    let bin = find_codex_binary()
        .ok_or_else(|| anyhow!("未找到本机 Codex CLI，请先安装并登录 codex，或在设置中切换其他生图模型"))?;
    let full_prompt = format!(
        "Please generate one high-quality image directly using your built-in image generation tool. Aspect ratio: {aspect_ratio}. Do not run shell commands or write code. Prompt:\n{prompt}"
    );
    let model = model
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != "codex-builtin");
    let image = agents::codex_image(&bin, out_dir, &full_prompt, model).await?;
    save_codex_image(out_dir, image)
}

fn save_codex_image(out_dir: &Path, image: agents::ImageResponse) -> Result<(PathBuf, Option<String>)> {
    let note = image.message.trim();
    let revised = if note.is_empty() {
        image.revised_prompt
    } else {
        Some(note.to_owned())
    };
    if let Some(bytes) = image
        .base64
        .and_then(|data| base64::engine::general_purpose::STANDARD.decode(data).ok())
        && !bytes.is_empty()
    {
        return Ok((save_image_bytes(out_dir, &bytes, "png")?, revised));
    }
    if let Some(path) = image.saved_path.filter(|p| p.is_absolute() && p.is_file()) {
        return Ok((path, revised));
    }
    Err(anyhow!(
        "{}",
        if note.is_empty() {
            "Codex 未返回生成图片（请确认当前 ChatGPT/Codex 账号支持内置生图）"
        } else {
            note
        }
    ))
}

const ANTI_CLUTTER_RULE: &str = "严禁使用粗黑手绘圆角框堆叠 01/02/03 流水账、严禁在文字背后涂抹脏橙色荧光笔刷底纹、严禁廉价黑线稿卡通小人 clipart、严禁彩虹杂色与大段文字墙。";

pub(crate) fn style_director_spec(style_id: Option<&str>) -> (&'static str, &'static str) {
    match style_id.map(str::trim).unwrap_or("") {
        "swiss_editorial" | "infographic" | "editorial" => (
            "Swiss Grid 现代编辑杂志风（Monocle / The Economist）",
            "底色使用暖米纸感 #F6F4EF，网格采用 1px 极细分割线 #D8D3C8，标题为高对比度墨黑 #18181B（出版衬线/无衬线强层级），全图仅用单一赤陶红 #C84B31 作为核心结论与数字强调色，严控 ≥35% 呼吸留白。",
        ),
        "apple_bento" | "minimal" => (
            "Apple / Linear Bento Grid 便当盒风",
            "底色使用极浅冷灰 #F5F6F8，内容拆入纯白无描边微阴影圆角模块 #FFFFFF，采用不对称错落 Bento 网格，以超大号 KPI 数字作为视觉锚点，单一克莱因蓝 #0066FF 点缀重点，像素级对齐。",
        ),
        "nyt_data" => (
            "NYT Graphics / FiveThirtyEight 数据新闻风",
            "底色使用洁净报纸白 #FAFAF9，文字深炭黑 #111827，数据直接标注在迷你柱状图/比例条/对照条上（禁止冗余图例），使用钢蓝 #2563EB 与朱红 #DC2626 做克制双色语义对比，配极细坐标基线与充足留白。",
        ),
        "isometric_tech" => (
            "Stripe / Wired 精密等距轴测科技风",
            "底色使用洁净灰蓝 #F4F7FA，使用 30° 精密轴测等距矢量模块与清晰数据流向连线呈现分层结构，深海军蓝 #0F172A 标题搭配青蓝 #0284C7 节点高亮，画面整洁精密、无杂乱装饰。",
        ),
        "dark_keynote" => (
            "Apple Keynote 深色高对比发布会风",
            "底色使用曜石深炭 #0B0F17，模块为 1px 微亮边暗色玻璃卡片 #151B26，纯白锐利大字标题 #F8FAFC 与高对比数字层次，仅用柔和琥珀金 #F59E0B 做焦点光晕与重点标注。",
        ),
        "blueprint" => (
            "建筑/工业精密工程蓝图风",
            "底色使用深普鲁士蓝 #0E2A47 配极细淡白工程坐标网格，图形采用精准纯白矢量技术线稿、剖面示意图与尺寸引线标注，关键参数与核心节点用琥珀黄 #F59E0B 标出。",
        ),
        "risograph" => (
            "独立设计杂志 Risograph 孔版套印风",
            "底色使用再生米纸 #F7F2E8，带有细腻印刷油墨颗粒与网点肌理，仅用限量群青 #1D4ED8、珊瑚红 #E11D48 与少量暖黄半透明叠印几何构图，文字边缘锐利清晰。",
        ),
        "clean_sketchnote" | "whiteboard" => (
            "清雅建筑师针管笔视觉笔记（MUJI Clean Note）",
            "底色使用洁净象牙纸 #FDFBF7，使用 0.5mm 极细深灰针管笔克制线条与整齐留白分区，以淡鼠尾草绿 #4D7C6F 轻薄水彩局部点缀，中文端正雅致，绝不用粗黑马克笔涂鸦。",
        ),
        _ => (
            "高审美视觉隐喻与编辑排版风",
            "根据内容选择最合适的克制色彩体系（浅纸感底或深炭灰底）与单一强调色，构图干净、≥30% 留白。",
        ),
    }
}

fn is_explicit_infographic_style(style_id: Option<&str>) -> bool {
    matches!(
        style_id.map(str::trim),
        Some(
            "swiss_editorial"
                | "apple_bento"
                | "nyt_data"
                | "isometric_tech"
                | "dark_keynote"
                | "blueprint"
                | "risograph"
                | "clean_sketchnote"
                | "infographic"
                | "editorial"
                | "minimal"
                | "whiteboard"
        )
    )
}

fn should_enhance_image_prompt(raw: &str, style_id: Option<&str>) -> bool {
    if is_explicit_infographic_style(style_id) {
        return true;
    }
    let trimmed = raw.trim();
    if trimmed.chars().count() >= 90 {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    for kw in [
        "信息图", "图解", "概念图", "架构图", "流程图", "示意图", "思维导图",
        "海报", "封面", "配图", "文章", "核心内容", "核心观点", "总结",
        "infographic", "diagram", "poster", "cover",
    ] {
        if lower.contains(kw) {
            return true;
        }
    }
    false
}

/// Lightweight Visual Metaphor & Infographic Prompt Director (inspired by Seedream / GPT-Image
/// open-source prompt enhancers). Compresses raw article excerpts or abstract requests into a
/// clean, engine-tailored visual brief with double-quoted Chinese copy and strict character caps.
/// Falls back transparently to `raw_prompt` on any timeout or error.
async fn enhance_image_prompt(
    state: &SipState,
    raw_prompt: &str,
    provider_id: &str,
    aspect_ratio: &str,
    style_id: Option<&str>,
) -> String {
    if !should_enhance_image_prompt(raw_prompt, style_id) {
        return raw_prompt.to_string();
    }
    let Ok(resolved) = subcast_core::settings::resolve_chat_provider(&state.subcast, None, None)
        .or_else(|_| subcast_core::settings::resolve_guide_provider(&state.subcast, None, None))
    else {
        return raw_prompt.to_string();
    };
    let mut fast_provider = resolved.provider.clone();
    if fast_provider.effort.is_some() {
        fast_provider.effort = Some("low".to_string());
    }

    let engine_hint = match provider_id {
        "doubao" | "image-custom" => {
            "目标引擎为 Seedream / 即梦：请用流畅紧凑的自然中文描述（160~280字），核心构图与色板放最前，严禁堆砌英文标签；所有要绘制在画面中的中文标题与短标签必须用英文双引号 \"...\" 精确包住。"
        }
        "cli-codex" | "openai" => {
            "目标引擎为 GPT-Image / Codex 内置生图：请明确精确色值、网格分区、留白边界、字号层级对比与图解元素，所有画面文字用双引号 \"...\" 精确给出，强调出版级中文排版的清晰锐利。"
        }
        "google-gemini" => {
            "目标引擎为 Google Gemini 原生多模态生图：请强调整洁的前景/主体/背景层次、精确色值与网格结构、克制图表隐喻与高对比度双引号中文标题。"
        }
        _ => {
            "请输出清晰、具象、高审美的信息图/配图描述，画面内中文文字用双引号 \"...\" 精确包住。"
        }
    };

    let (style_name, style_visuals) = style_director_spec(style_id);
    let system = if is_explicit_infographic_style(style_id) {
        format!(
            r#"你是世界级的信息可视化与平面设计总监（精通瑞士网格、NYT 数据新闻、Apple Bento、Monocle 编辑杂志与中文排版）。
你的任务是把用户的需求（及可能附带的文章/播客/书籍正文摘录）浓缩成**一段可直接发给生图模型的高品质最终信息图提示词**。

【指定风格（必须严格遵守，不可跑偏）】：
- 风格定位：{style_name}
- 视觉规范：{style_visuals}
- 负面禁令：{ANTI_CLUTTER_RULE}

【内容与排版铁律】：
1. {engine_hint}
2. **信息架构提炼（拒绝文字墙）**：
   - **主标题**：1 句结论型标题，**6~14 个汉字**，用 `"..."` 包住；
   - **数字锚点**：从原文提取 1~3 个真实关键数字/比例（严禁编造数字），放大展示；
   - **核心模块**：仅保留 **3~4 个模块化区块**，每块含 1 个短标题（≤8 字）+ 1 句精炼短句（≤16 字），优先配迷你对比条/比例条/流程箭头/极简几何图标而非卡通小人；
   - **收束洞见**：底部 1 句点睛结论（≤18 字），用 `"..."` 包住；
   - 绝对不要把大段散文、长句子或网址塞进画面！
3. **构图与留白**：明确画幅比例 {aspect_ratio}，按指定风格的网格骨架排版，强制 **≥30%~35% 呼吸留白**，保持严格对齐与出版级克制美感。
4. **只输出最终给生图模型的纯文本提示词本身**，不要输出标题、解释、Markdown 围栏或多余客套。"#
        )
    } else {
        format!(
            r#"你是顶级的视觉隐喻架构师与信息图生图提示词导演（精通编辑杂志风、瑞士网格与中文视觉排版）。
你的任务是把用户的需求（及可能附带的文章/播客/书籍正文摘录）浓缩成**一段可直接发给生图模型的高品质最终提示词**。

【核心规则】：
1. {engine_hint}
2. **视觉隐喻优先**：把抽象观点转化为 1 个具象、令人眼前一亮的物理/空间隐喻（如精密玻璃齿轮、悬浮杂志卡片、等距微缩实验室、光束分流棱镜），绝不画枯燥的纯文字 PPT。
3. **风格参考**：{style_visuals}
4. **严格控字防乱码**：画面内如需文字，主标题严格控制在 **6~12 个汉字**，最多 **3~4 个短标签**（每个 4~8 字），均用 `"..."` 包住；绝不塞入长句子。
5. **构图与留白**：明确画幅比例 {aspect_ratio}，强制 **≥30% 呼吸留白**。
6. **负面禁令**：{ANTI_CLUTTER_RULE}
7. **只输出最终给生图模型的纯文本提示词本身**，不要输出标题、解释、Markdown 围栏或多余客套。"#
        )
    };

    let clipped: String = raw_prompt.chars().take(2400).collect();
    let msgs = [llm::Message {
        role: "user".to_string(),
        content: format!("请将以下生图需求与素材提炼为最终生图提示词：\n\n{clipped}"),
    }];
    let req_id = format!("img-prompt-dir:{}", rand_u32());
    let sink = state.stream_sink(None);
    let res = tokio::time::timeout(
        Duration::from_secs(22),
        subcast_core::ops::llm_chat(
            &state.subcast,
            &req_id,
            &fast_provider,
            &system,
            &msgs,
            Some(700),
            Some(false),
            Some(false),
            &sink,
        ),
    )
    .await;

    match res {
        Ok(Ok(enhanced)) => {
            let clean = enhanced.trim().trim_matches('`').trim();
            if clean.chars().count() >= 24 {
                clean.to_string()
            } else {
                raw_prompt.to_string()
            }
        }
        _ => raw_prompt.to_string(),
    }
}

pub async fn generate_chat_image(state: &SipState, payload: &Value) -> Result<Value> {
    let raw_prompt = payload["prompt"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("请提供画图提示词"))?;
    let subcast = settings::load_effective(&state.subcast).unwrap_or_else(|_| settings::defaults_json());
    let provider_id = resolve_effective_image_provider(&subcast, payload["providerId"].as_str());
    let model = payload["model"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            subcast["imageModel"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| default_image_model_for(&provider_id))
        .to_string();
    let aspect_ratio = payload["aspectRatio"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            subcast["imageSize"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("1:1")
        .to_string();

    let out_dir = generated_images_dir(state)?;
    let started = Instant::now();
    let request_id = payload["requestId"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from);
    let cancel_token = request_id.as_ref().map(|rid| {
        let token = ImageCancelToken::new();
        if let Ok(mut map) = IMAGE_CANCEL_TOKENS.lock() {
            map.insert(rid.clone(), Arc::clone(&token));
        }
        token
    });
    let _cancel_guard = ImageCancelGuard(request_id);

    let style_id = payload["style"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let run_generation = async {
        let effective_prompt = if payload["visualBrief"].as_bool() == Some(true)
            || payload["directPrompt"].as_bool() == Some(true)
        {
            raw_prompt.to_owned()
        } else {
            enhance_image_prompt(state, raw_prompt, &provider_id, &aspect_ratio, style_id).await
        };

        let (path, revised) = if provider_id == "cli-codex" {
            generate_codex_builtin(&effective_prompt, &aspect_ratio, Some(&model), &out_dir).await?
        } else if provider_id == "google-gemini" {
            let key = resolve_image_api_key("google-gemini")
                .ok_or_else(|| anyhow!("请先在「设置 → AI 模型」中配置 Google Gemini API Key"))?;
            generate_gemini_native(state, &key, &model, &effective_prompt, &aspect_ratio, &out_dir).await?
        } else {
            let base_url = if provider_id == "image-custom" {
                payload["baseUrl"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .or_else(|| {
                        subcast["imageCustomBaseUrl"]
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(String::from)
                    })
                    .ok_or_else(|| anyhow!("请先在「设置 → AI 场景 → 对话生图」填写自定义生图 API 地址"))?
            } else {
                subcast["providers"][&provider_id]["baseUrl"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(String::from)
                    .or_else(|| {
                        settings::PROVIDER_PRESETS
                            .iter()
                            .find(|p| p.id == provider_id)
                            .map(|p| p.base_url.to_string())
                            .filter(|s| !s.is_empty())
                    })
                    .ok_or_else(|| anyhow!("未找到生图服务商 {provider_id} 的接口地址"))?
            };
            let key = resolve_image_api_key(&provider_id);
            if key.is_none() && provider_id != "image-custom" {
                return Err(anyhow!(
                    "请先在「设置 → AI 模型」为 {provider_id} 配置 API Key"
                ));
            }
            generate_openai_compat(
                state,
                &provider_id,
                &base_url,
                key.as_deref(),
                &model,
                &effective_prompt,
                &aspect_ratio,
                &out_dir,
            )
            .await?
        };
        Ok::<(PathBuf, Option<String>), anyhow::Error>((path, revised))
    };

    let (path, revised) = tokio::select! {
        res = run_generation => res?,
        _ = async {
            if let Some(ref token) = cancel_token {
                token.cancelled().await;
            } else {
                std::future::pending::<()>().await;
            }
        } => {
            return Err(anyhow!("已停止生图"));
        }
    };

    let elapsed_ms = started.elapsed().as_millis() as u64;
    let path_str = path.to_string_lossy().to_string();
    let file_url = crate::desktop_files::file_url(&path)
        .replace('(', "%28").replace(')', "%29");
    let alt = raw_prompt
        .chars()
        .take(36)
        .collect::<String>()
        .replace(['[', ']', '\n', '\r'], " ");
    let markdown = format!("![{alt}]({file_url})");

    Ok(json!({
        "ok": true,
        "path": path_str,
        "fileUrl": file_url,
        "markdown": markdown,
        "prompt": raw_prompt,
        "revisedPrompt": revised,
        "provider": provider_id,
        "model": model,
        "aspectRatio": aspect_ratio,
        "elapsedMs": elapsed_ms,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codex_saves_inline_data_or_uses_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let image = agents::ImageResponse {
            base64: Some("b2Fy".into()),
            revised_prompt: Some("generated prompt".into()),
            ..Default::default()
        };
        let (path, revised) = save_codex_image(dir.path(), image).unwrap();
        assert_eq!(path.parent(), Some(dir.path()));
        assert_eq!(std::fs::read(&path).unwrap(), b"oar");
        assert_eq!(revised.as_deref(), Some("generated prompt"));

        let fallback = agents::ImageResponse {
            base64: Some("invalid!".into()),
            saved_path: Some(path.clone()),
            message: " 说明 ".into(),
            ..Default::default()
        };
        assert_eq!(
            save_codex_image(dir.path(), fallback).unwrap(),
            (path, Some("说明".into()))
        );
    }

    #[test]
    fn codex_missing_image_preserves_the_agent_explanation() {
        let dir = tempfile::tempdir().unwrap();
        let mut image = agents::ImageResponse {
            saved_path: Some(dir.path().join("missing.png")),
            ..Default::default()
        };
        let err = save_codex_image(dir.path(), Default::default()).unwrap_err();
        assert!(err.to_string().contains("账号支持内置生图"));
        image.message = " 不支持该模型 ".into();
        assert_eq!(
            save_codex_image(dir.path(), image).unwrap_err().to_string(),
            "不支持该模型"
        );
    }

    #[test]
    fn maps_aspect_ratios_for_ark_and_openai() {
        assert_eq!(map_aspect_ratio_to_size("1:1", "doubao"), "2048x2048");
        assert_eq!(map_aspect_ratio_to_size("16:9", "image-custom"), "2560x1440");
        assert_eq!(map_aspect_ratio_to_size("16:9", "openai"), "1536x1024");
        assert_eq!(map_aspect_ratio_to_size("3:4", "openai"), "1024x1536");
    }

    #[test]
    fn filters_image_models_accurately() {
        assert!(is_image_model_entry(&json!({
            "id": "jimeng-5.0",
            "type": "image",
            "capabilities": { "output_modalities": ["image"] }
        })));
        assert!(!is_image_model_entry(&json!({
            "id": "jimeng-video-seedance-2.0",
            "type": "video",
            "capabilities": { "output_modalities": ["video"] }
        })));
        assert!(is_image_model_entry(&json!({
            "id": "doubao-seedream-5-0-flash-260915",
            "modalities": { "output_modalities": ["image"] }
        })));
        assert!(!is_image_model_entry(&json!({
            "id": "deepseek-v4-1-flash",
            "modalities": { "output_modalities": ["text"] }
        })));
    }

    #[test]
    fn cancels_registered_image_job_token() {
        let rid = "test-image-cancel-token";
        let token = ImageCancelToken::new();
        {
            let mut map = IMAGE_CANCEL_TOKENS.lock().unwrap();
            map.insert(rid.to_string(), Arc::clone(&token));
        }
        let _guard = ImageCancelGuard(Some(rid.to_string()));
        assert!(!token.is_cancelled());
        assert!(cancel_image_job(rid));
        assert!(token.is_cancelled());
        assert!(!cancel_image_job("nonexistent-image-job"));
    }

    #[test]
    fn defines_distinct_publication_grade_infographic_styles() {
        let ids = [
            "swiss_editorial",
            "apple_bento",
            "nyt_data",
            "isometric_tech",
            "dark_keynote",
            "blueprint",
            "risograph",
            "clean_sketchnote",
        ];
        let mut visuals = std::collections::HashSet::new();
        for id in ids {
            let (name, spec) = style_director_spec(Some(id));
            assert!(!name.is_empty());
            assert!(!spec.is_empty());
            assert!(visuals.insert(spec), "duplicate style spec for {id}");
            assert!(should_enhance_image_prompt("画一张图", Some(id)));
        }
        assert!(ANTI_CLUTTER_RULE.contains("粗黑手绘圆角框"));
        assert!(ANTI_CLUTTER_RULE.contains("荧光笔"));
        assert!(!should_enhance_image_prompt("一只橘猫", None));
        assert!(!should_enhance_image_prompt("一只橘猫", Some("auto")));
    }
}
