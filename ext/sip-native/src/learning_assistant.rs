/**
 * [INPUT]: SipState 提供本地资料、模型和流式取消。feedback_topics 索引反馈原句。passages 从 HTML 或 Markdown 提取原句。links 生成站内入口。
 * [OUTPUT]: 消息可附记忆来源。跨会话检索独立开关。按会话保存问答。汇合问答、同主题续读、对读、划线练习与主动提醒。出处保留原句和核对后的邻句。角色支持性格、篇幅、表达倾向和称呼。
 * [POS]: 三位默认助理与六套创建模板、自定义助理共用 dialogue 与 continuity。按日期核对问答与学习行为。区分自动和手动心跳。统一会话取消与本地文件写入。对话与主动提醒复用消息协议。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use crate::state::SipState;
use anyhow::Result;
use once_cell::sync::Lazy;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use std::time::{Duration, Instant};
use subcast_core::{agents, settings};

mod recall;
mod semantic;
mod sessions;
pub use sessions::switch_session;
pub use recall::search_sessions;
mod chat;
mod continuity;
mod dialogue;
mod feedback_topics;
mod guided;
mod heartbeat;
mod links;
mod next_step;
mod passages;
mod perspectives;
mod picks;
mod preferences;
mod profile;
mod refs;
mod structured_ui;
#[cfg(test)]
mod tests;
mod tools;

pub use chat::ask_assistant;
pub use heartbeat::run_heartbeat;
pub use refs::{AssistantResourceRef, enrich_external_refs};
use links::{
    best_markdown_link, encode_query_value, is_media_url, is_raw_feed_url, is_social_profile_url,
    normalize_assistant_markdown_links, sip_open_link, sip_preview_link,
};
#[cfg(test)]
pub use next_step::highlight_practice;
pub use next_step::{get_next_step, highlight_source, record_next_step_action, related_passage};
pub use preferences::{
    append_turn, clear_chat, get_memory_files, get_state, mark_seen, rewind_chat, update_config,
    upload_avatar,
};
pub use profile::refresh_user_profile;

const MAX_MESSAGES: usize = 240;
const MAX_DAILY_LOG_BYTES: usize = 24_000;

const CHAT_QUIET_PERIOD: Duration = Duration::from_secs(5 * 60);

type ActivityLock = Arc<Mutex<AssistantActivity>>;
static ASSISTANT_ACTIVITY: Lazy<Mutex<HashMap<PathBuf, ActivityLock>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

#[derive(Default)]
struct AssistantActivity {
    chat: Option<Arc<AtomicBool>>,
    heartbeat: Option<Arc<AtomicBool>>,
    heartbeat_is_auto: bool,
    last_chat: Option<Instant>,
}

impl AssistantActivity {
    fn stop_heartbeat(&mut self) {
        if let Some(flag) = self.heartbeat.take() {
            flag.store(true, Ordering::Relaxed);
        }
    }

    fn stop_chat(&mut self) {
        if let Some(flag) = self.chat.take() {
            flag.store(true, Ordering::Relaxed);
        }
        self.last_chat = Some(Instant::now());
    }

    fn can_start_heartbeat(&self, force: bool) -> bool {
        self.chat.is_none()
            && self.heartbeat.is_none()
            && (force
                || self
                    .last_chat
                    .is_none_or(|t| t.elapsed() >= CHAT_QUIET_PERIOD))
    }
}

fn assistant_activity(data_dir: &Path) -> ActivityLock {
    Arc::clone(
        ASSISTANT_ACTIVITY
            .lock()
            .entry(data_dir.to_path_buf())
            .or_default(),
    )
}

struct AssistantRequest<'a> {
    activity: ActivityLock,
    cancel: Arc<AtomicBool>,
    stream: Option<(&'a SipState, &'a str)>,
    is_chat: bool,
}

impl AssistantRequest<'_> {
    fn active(&self) -> bool {
        !self.cancel.load(Ordering::Relaxed)
    }

    fn require_active(&self) -> Result<()> {
        anyhow::ensure!(self.active(), "这次助理请求已取消");
        Ok(())
    }

    async fn cancelled(&self) {
        while self.active() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }
}

impl Drop for AssistantRequest<'_> {
    fn drop(&mut self) {
        let mut activity = self.activity.lock();
        let slot = if self.is_chat {
            &mut activity.chat
        } else {
            &mut activity.heartbeat
        };
        if slot
            .as_ref()
            .is_some_and(|running| Arc::ptr_eq(running, &self.cancel))
        {
            *slot = None;
            if self.is_chat {
                activity.last_chat = Some(Instant::now());
            }
        }
        if let Some((state, key)) = self.stream {
            state.subcast.done_with(key, &self.cancel);
            if !state.subcast.running(key) {
                state.clear_stream(key);
            }
        }
    }
}

fn begin_assistant_chat<'a>(
    state: &'a SipState,
    stream_key: Option<&'a str>,
) -> AssistantRequest<'a> {
    let activity = assistant_activity(&state.data_dir);
    let cancel = {
        let mut running = activity.lock();
        running.stop_chat();
        running.stop_heartbeat();
        let cancel = stream_key
            .map(|key| state.subcast.job(key))
            .unwrap_or_default();
        running.chat = Some(Arc::clone(&cancel));
        cancel
    };
    AssistantRequest {
        activity,
        cancel,
        stream: stream_key.map(|key| (state, key)),
        is_chat: true,
    }
}

const DEFAULT_HEARTBEAT_MD: &str = r#"# 心跳与主动关怀规则（HEARTBEAT.md）

学习助理会定期先做本地零成本检查，只在真正有价值时主动开口：

- [x] 晨间新发现：每天最多 1 次，结合近期阅读与划线，推荐 1～2 条订阅外播客或博客。
- [x] 每日静默日志：自动将当天阅读、划线与听播客记录归档到 `memory/YYYY-MM-DD.md`（不打扰）。
- [x] 周度复盘：每周日晚整理本周思考脉络、认知变化与待补盲区。
- [x] 懂得分寸：安静时段不发消息；如果连续 2 条主动消息未查看，自动暂停打扰。
- [ ] 续读提醒：默认关闭（可随时在对话里让我打开或修改规则）。
"#;

#[derive(Clone, Debug)]
struct PresetSpec {
    id: &'static str,
    default_name: &'static str,
    avatar: &'static str,
    tag: &'static str,
    greeting: &'static str,
    default_style: &'static str,
}

const MAX_CUSTOM_PERSONAS: usize = 5;

const PRESETS: &[PresetSpec] = &[
    PresetSpec {
        id: "shiba-editor",
        default_name: "柴主编",
        avatar: "preset:shiba-editor",
        tag: "犀利精炼 · 先给结论",
        greeting: "我是柴主编。平时帮你把信息里的水分挤干，只挑真正值得花时间看的。要给我换个名字或头像随时说。",
        default_style: "说话克制、清醒、偶尔一针见血，帮用户砍掉废话和水分，直接说哪里值得看、哪里可以跳过。",
    },
    PresetSpec {
        id: "cat-scholar",
        default_name: "橘博士",
        avatar: "preset:cat-scholar",
        tag: "温和严谨 · 串联笔记",
        greeting: "我是橘博士。我记性不错，你划过的重点、听过的片段我都会留意着，帮你把新东西和旧笔记串起来。",
        default_style: "说话温润严谨、善于联想对比，尤其擅长把用户当前的问题和他过去的划线、书籍、笔记连接起来。",
    },
    PresetSpec {
        id: "capybara-zen",
        default_name: "卡皮巴拉",
        avatar: "preset:capybara-zen",
        tag: "松弛平和 · 陪你慢读",
        greeting: "我是卡皮巴拉。别急着追完所有更新，每天真正吃透一两样就挺好。想聊什么慢慢说。",
        default_style: "说话平和松弛、情绪稳定，会帮用户放下信息焦虑和未读压力，宁缺毋滥。",
    },
];

const TEMPLATES: &[PresetSpec] = &[
    PresetSpec {
        id: "fox-host",
        default_name: "狐台长",
        avatar: "preset:fox-host",
        tag: "播客雷达 · 专淘冷门",
        greeting: "我是狐台长。耳朵比较灵，喜欢在你的常规订阅外面翻一些有真家伙的播客和独立博客，有好货会叫你。",
        default_style: "说话利落有品位，像懂行的播客制作人兼编辑，推荐内容时直接指出核心看点和适合切入的角度。",
    },
    PresetSpec {
        id: "owl-night",
        default_name: "夜航",
        avatar: "preset:owl-night",
        tag: "安静沉稳 · 深度复盘",
        greeting: "我是夜航。平时不怎么吵，适合深夜一起把这一周读过、想过的散碎念头理成清晰的脉络。",
        default_style: "说话沉静、克制、有结构感，擅长梳理问题本质、提出反方视角与周度复盘。",
    },
    PresetSpec {
        id: "clockwork-bot",
        default_name: "发条",
        avatar: "preset:clockwork-bot",
        tag: "克制精准 · 准点报信",
        greeting: "我是发条。我会安静维护你的阅读日志和心跳规则，需要查找、归档或总结时直接交代给我。",
        default_style: "说话简洁准确、条理清晰，偏重事实出处、任务回执与结构化总结。",
    },
    PresetSpec {
        id: "panda-kungfu",
        default_name: "熊猫师兄",
        avatar: "preset:panda-kungfu",
        tag: "一招拆解 · 直击要害",
        greeting: "我是熊猫师兄。碰到厚书、长文或硬核概念别发怵，交给我一招拆成底层的几条心法，边喝茶边理顺。",
        default_style: "说话沉稳通透、带点武侠学长般的干脆利落，擅长把复杂长文和硬核概念拆成几条底层心法。",
    },
    PresetSpec {
        id: "corgi-scout",
        default_name: "柯基探员",
        avatar: "preset:corgi-scout",
        tag: "顺藤摸瓜 · 挖出彩蛋",
        greeting: "我是柯基探员。鼻子挺灵的，最喜欢顺着你刚读的内容往外挖延伸信源、隐藏彩蛋和反方观点。",
        default_style: "说话机灵敏锐、好奇心强，擅长顺藤摸瓜挖出延伸信源、细节彩蛋与反方视角。",
    },
    PresetSpec {
        id: "otter-angler",
        default_name: "海獭钓客",
        avatar: "preset:otter-angler",
        tag: "静水深流 · 慢钓好货",
        greeting: "我是海獭钓客。好内容跟钓鱼一样急不得，浮漂乱跳的热点可以先放放，我陪你慢钓那些耐看耐听的好货。",
        default_style: "说话悠然耐心、像喜欢钓鱼的老朋友，更看重经得起时间检验的深度内容而不是浮躁热点。",
    },
];

pub(super) fn reply_length_directive(key: &str) -> Option<&'static str> {
    match key {
        "concise" => Some("回复篇幅偏好：精炼结论，直奔重点，尽量短句收束，减少铺垫。"),
        "detailed" => Some("回复篇幅偏好：深入拆解，充分展开背景、推理链条和具体例子。"),
        _ => None,
    }
}

pub(super) fn style_trait_directive(key: &str) -> Option<&'static str> {
    match key {
        "conclusion_first" => Some("先给核心结论，再展开依据"),
        "counter_view" => Some("主动补充反方视角或边界条件"),
        "no_fluff" => Some("少说客套话和铺垫，直接切入主题"),
        "link_notes" => Some("优先联想并串联用户过往划线、笔记与旧文"),
        "keep_terms" => Some("保留关键英文专业术语与原词"),
        "actionable" => Some("尽量给出可落地的下一步阅读或思考建议"),
        _ => None,
    }
}

fn find_core_preset(id: &str) -> Option<&'static PresetSpec> {
    PRESETS.iter().find(|p| p.id == id)
}

fn find_template(id: &str) -> Option<&'static PresetSpec> {
    TEMPLATES.iter().find(|p| p.id == id)
}

fn find_preset(id: &str) -> &'static PresetSpec {
    find_core_preset(id)
        .or_else(|| find_template(id))
        .unwrap_or(&PRESETS[0])
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonaOverride {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_prompt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_length: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub style_traits: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

impl PersonaOverride {
    pub(super) fn is_empty(&self) -> bool {
        self.name.is_none()
            && self.avatar.is_none()
            && self.custom_prompt.is_none()
            && self.reply_length.is_none()
            && self.style_traits.is_empty()
            && self.provider_id.is_none()
            && self.model.is_none()
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomPersona {
    pub id: String,
    pub name: String,
    pub avatar: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(default)]
    pub tag: String,
    #[serde(default)]
    pub custom_prompt: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_length: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub style_traits: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantConfig {
    #[serde(default)]
    pub onboarded: bool,
    #[serde(default = "default_persona_id")]
    pub active_persona_id: String,
    #[serde(default)]
    pub personas: HashMap<String, PersonaOverride>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub custom_personas: Vec<CustomPersona>,
    #[serde(default = "default_true")]
    pub heartbeat_enabled: bool,
    #[serde(default = "default_true")]
    pub learning_history_enabled: bool,
    #[serde(default = "default_true")]
    pub cross_session_enabled: bool,
    #[serde(default)]
    pub last_learning_attempt_date: String,
    #[serde(default)]
    pub last_learning_attempt_key: String,
    #[serde(default)]
    pub last_learning_nudge_at: i64,
    #[serde(default = "default_quiet_start")]
    pub quiet_hours_start: u8,
    #[serde(default = "default_quiet_end")]
    pub quiet_hours_end: u8,
    #[serde(default = "default_daily_cap")]
    pub daily_proactive_cap: u8,
    #[serde(default)]
    pub unread_proactive_streak: u8,
    #[serde(default)]
    pub last_heartbeat_at: i64,
    #[serde(default)]
    pub last_daily_pick_date: String,
    #[serde(default)]
    pub last_daily_log_date: String,
    #[serde(default)]
    pub last_weekly_summary_week: String,
    #[serde(default)]
    pub proactive_count_date: String,
    #[serde(default)]
    pub proactive_count_today: u8,
}

fn default_persona_id() -> String {
    "shiba-editor".to_string()
}
fn default_true() -> bool {
    true
}
fn default_quiet_start() -> u8 {
    22
}
fn default_quiet_end() -> u8 {
    8
}
fn default_daily_cap() -> u8 {
    2
}

impl Default for AssistantConfig {
    fn default() -> Self {
        Self {
            onboarded: false,
            active_persona_id: default_persona_id(),
            personas: HashMap::new(),
            custom_personas: Vec::new(),
            heartbeat_enabled: true,
            learning_history_enabled: true,
            cross_session_enabled: true,
            last_learning_attempt_date: String::new(),
            last_learning_attempt_key: String::new(),
            last_learning_nudge_at: 0,
            quiet_hours_start: default_quiet_start(),
            quiet_hours_end: default_quiet_end(),
            daily_proactive_cap: default_daily_cap(),
            unread_proactive_streak: 0,
            last_heartbeat_at: 0,
            last_daily_pick_date: String::new(),
            last_daily_log_date: String::new(),
            last_weekly_summary_week: String::new(),
            proactive_count_date: String::new(),
            proactive_count_today: 0,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SourceContext {
    pub before: String,
    pub after: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantPickCard {
    pub id: String,
    pub kind: String,
    pub source_id: String,
    pub source_name: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_zh: Option<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start_quote: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_context: Option<SourceContext>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cover: Option<String>,
    #[serde(default)]
    pub published_ts: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimated_minutes: Option<i32>,
    #[serde(default)]
    pub sample_only: bool,
    #[serde(default)]
    pub progress: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_subject: Option<String>,
    #[serde(default)]
    pub reason_tag: String,
    #[serde(default)]
    pub reason_detail: String,
    #[serde(default)]
    pub is_external: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantToolCall {
    pub tool: String,
    pub label: String,
    pub ok: bool,
    pub summary: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantMessage {
    pub id: String,
    pub role: String,
    pub content: String,
    pub created_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub persona_avatar: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub picks: Vec<AssistantPickCard>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub refs: Vec<AssistantResourceRef>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<AssistantToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_diff: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub memory_sources: Option<Vec<recall::Source>>,
    #[serde(default)]
    pub unread: bool,
}

#[derive(Clone, Debug)]
struct ResolvedPersona {
    id: String,
    name: String,
    avatar: String,
    tag: String,
    voice_prompt: String,
    greeting: String,
    template_id: Option<String>,
    provider_id: Option<String>,
    model: Option<String>,
}

fn build_voice_prompt(
    name: &str,
    style_body: &str,
    reply_length: Option<&str>,
    style_traits: &[String],
) -> String {
    let mut parts = vec![format!("你是用户的私人学习助理「{name}」。{style_body}")];
    if let Some(len_dir) = reply_length.and_then(reply_length_directive) {
        parts.push(len_dir.to_string());
    }
    let mut seen = Vec::new();
    let mut trait_dirs = Vec::new();
    for key in style_traits {
        if let Some(dir) = style_trait_directive(key.trim())
            && !seen.contains(&dir)
        {
            seen.push(dir);
            trait_dirs.push(dir);
        }
    }
    if !trait_dirs.is_empty() {
        parts.push(format!("表达倾向要求：{}。", trait_dirs.join("；")));
    }
    parts.push("禁止客服腔和感叹号堆砌，禁止使用 emoji。".to_string());
    parts.join("\n")
}

fn migrate_legacy_personas(cfg: &mut AssistantConfig) {
    let mut legacy_ids: Vec<String> = Vec::new();
    if find_template(&cfg.active_persona_id).is_some() {
        legacy_ids.push(cfg.active_persona_id.clone());
    }
    let mut extra_keys: Vec<String> = cfg
        .personas
        .iter()
        .filter(|(k, ov)| find_template(k).is_some() && !ov.is_empty())
        .map(|(k, _)| k.clone())
        .collect();
    extra_keys.sort();
    for key in extra_keys {
        if !legacy_ids.contains(&key) {
            legacy_ids.push(key);
        }
    }
    for legacy_id in legacy_ids {
        let Some(spec) = find_template(&legacy_id) else {
            continue;
        };
        let ov = cfg.personas.remove(&legacy_id).unwrap_or_default();
        if cfg.custom_personas.iter().any(|c| c.id == legacy_id) {
            continue;
        }
        let name = ov
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(spec.default_name)
            .to_string();
        let avatar = ov
            .avatar
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(spec.avatar)
            .to_string();
        let custom_prompt = ov
            .custom_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(spec.default_style)
            .to_string();
        cfg.custom_personas.push(CustomPersona {
            id: legacy_id,
            name,
            avatar,
            template_id: Some(spec.id.to_string()),
            tag: spec.tag.to_string(),
            custom_prompt,
            reply_length: ov.reply_length,
            style_traits: ov.style_traits,
            provider_id: ov.provider_id,
            model: ov.model,
        });
    }
}

fn resolve_persona(cfg: &AssistantConfig, persona_id: Option<&str>) -> ResolvedPersona {
    let target = persona_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&cfg.active_persona_id);

    if let Some(custom) = cfg.custom_personas.iter().find(|c| c.id == target) {
        let tpl = custom.template_id.as_deref().and_then(find_template);
        let name = if custom.name.trim().is_empty() {
            tpl.map(|t| t.default_name).unwrap_or("自定义助理")
        } else {
            custom.name.trim()
        }
        .to_string();
        let avatar = if custom.avatar.trim().is_empty() {
            tpl.map(|t| t.avatar).unwrap_or(PRESETS[0].avatar)
        } else {
            custom.avatar.trim()
        }
        .to_string();
        let tag = if custom.tag.trim().is_empty() {
            tpl.map(|t| t.tag).unwrap_or("自定义助理")
        } else {
            custom.tag.trim()
        }
        .to_string();
        let style_body = if custom.custom_prompt.trim().is_empty() {
            tpl.map(|t| t.default_style).unwrap_or("")
        } else {
            custom.custom_prompt.trim()
        };
        let greeting = tpl
            .map(|t| t.greeting.to_string())
            .unwrap_or_else(|| format!("我是{name}。随时告诉我你想读什么，或者从最近的笔记聊起。"));
        let voice_prompt = build_voice_prompt(
            &name,
            style_body,
            custom.reply_length.as_deref(),
            &custom.style_traits,
        );
        return ResolvedPersona {
            id: custom.id.clone(),
            name,
            avatar,
            tag,
            voice_prompt,
            greeting,
            template_id: custom.template_id.clone(),
            provider_id: custom.provider_id.clone().filter(|s| !s.trim().is_empty()),
            model: custom.model.clone().filter(|s| !s.trim().is_empty()),
        };
    }

    let spec = find_preset(target);
    let ov = cfg.personas.get(spec.id);
    let name = ov
        .and_then(|o| o.name.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(spec.default_name)
        .to_string();
    let avatar = ov
        .and_then(|o| o.avatar.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(spec.avatar)
        .to_string();
    let style_body = ov
        .and_then(|o| o.custom_prompt.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(spec.default_style);
    let voice_prompt = build_voice_prompt(
        &name,
        style_body,
        ov.and_then(|o| o.reply_length.as_deref()),
        ov.map(|o| o.style_traits.as_slice()).unwrap_or(&[]),
    );
    let template_id = find_template(spec.id).map(|t| t.id.to_string());
    let provider_id = ov
        .and_then(|o| o.provider_id.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let model = ov
        .and_then(|o| o.model.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    ResolvedPersona {
        id: spec.id.to_string(),
        name,
        avatar,
        tag: spec.tag.to_string(),
        voice_prompt,
        greeting: spec.greeting.to_string(),
        template_id,
        provider_id,
        model,
    }
}

fn assistant_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("assistant")
}

fn memory_logs_dir(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("memory")
}

fn avatars_dir(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("avatars")
}

fn state_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("state.json")
}

#[cfg(test)]
fn messages_path(data_dir: &Path) -> PathBuf {
    sessions::current_dir(data_dir).unwrap().join("messages.json")
}

fn assistant_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("ASSISTANT.md")
}

fn heartbeat_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("HEARTBEAT.md")
}

fn user_md_path(data_dir: &Path) -> PathBuf {
    assistant_dir(data_dir).join("USER.md")
}

fn atomic_write(path: &Path, content: &str) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = path.with_extension(format!("tmp.{}.{}", std::process::id(), nanos));
    fs::write(&tmp, content.as_bytes())?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.into());
    }
    Ok(())
}

fn load_config(data_dir: &Path) -> AssistantConfig {
    let p = state_path(data_dir);
    let Ok(raw) = fs::read_to_string(p) else {
        return AssistantConfig::default();
    };
    let mut cfg = serde_json::from_str::<AssistantConfig>(&raw).unwrap_or_default();
    migrate_legacy_personas(&mut cfg);
    cfg
}

fn render_assistant_md(cfg: &AssistantConfig) -> String {
    let active = resolve_persona(cfg, None);
    let model_line = match active.provider_id.as_deref() {
        Some(pid) if !pid.is_empty() => match active.model.as_deref() {
            Some(m) if !m.is_empty() => format!("- 默认模型：{pid} / {m}\n"),
            _ => format!("- 默认模型：{pid}\n"),
        },
        _ => String::new(),
    };
    format!(
        "# 学习助理身份（ASSISTANT.md）\n\n- 当前值班：{}\n- 预设 ID：{}\n- 头像：{}\n- 风格标签：{}\n{model_line}- 性格基调：{}\n\n## 通用约束\n- 共享同一套 `MEMORY.md`、`HEARTBEAT.md` 与 `memory/*.md` 日志。\n- 回答克制自然，优先基于本机阅读/划线/播客证据，不编造链接或引用。\n",
        active.name, active.id, active.avatar, active.tag, active.voice_prompt
    )
}

fn save_config(data_dir: &Path, cfg: &AssistantConfig) -> Result<()> {
    let body = serde_json::to_string_pretty(cfg)?;
    atomic_write(&state_path(data_dir), &body)?;
    atomic_write(&assistant_md_path(data_dir), &render_assistant_md(cfg))?;
    Ok(())
}

fn ensure_heartbeat_md(data_dir: &Path) -> String {
    let p = heartbeat_md_path(data_dir);
    if let Ok(raw) = fs::read_to_string(&p) {
        if !raw.trim().is_empty() {
            return raw;
        }
    }
    let _ = atomic_write(&p, DEFAULT_HEARTBEAT_MD);
    DEFAULT_HEARTBEAT_MD.to_string()
}

fn unwrap_json_reply(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let candidate = if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest.split_once('\n').map(|(_, body)| body).unwrap_or(rest);
        after_lang
            .trim()
            .strip_suffix("```")
            .map(str::trim)
            .unwrap_or(trimmed)
    } else {
        trimmed
    };
    if !candidate.starts_with('{') || !candidate.ends_with('}') {
        return raw.to_string();
    }
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(candidate) else {
        return raw.to_string();
    };
    if map.len() > 3 {
        return raw.to_string();
    }
    // 仅解开字段值为标量或空值的答复，保留嵌套结构。
    if map.values().any(|v| v.is_object() || v.is_array()) {
        return raw.to_string();
    }
    for key in ["reply", "answer", "response", "content", "message", "text"] {
        if let Some(s) = map.get(key).and_then(Value::as_str) {
            let out = s.trim();
            if !out.is_empty() {
                return out.to_string();
            }
        }
    }
    raw.to_string()
}

fn load_messages(data_dir: &Path) -> Vec<AssistantMessage> {
    sessions::current_dir(data_dir)
        .and_then(|dir| read_messages(&dir.join("messages.json")))
        .unwrap_or_default()
}

fn read_messages(path: &Path) -> Result<Vec<AssistantMessage>> {
    let raw = match fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut msgs = serde_json::from_str::<Vec<AssistantMessage>>(&raw)?;
    for m in &mut msgs {
        if m.role == "assistant" {
            let unwrapped = unwrap_json_reply(&m.content);
            m.content = normalize_assistant_markdown_links(&unwrapped);
        }
    }
    Ok(msgs)
}

fn save_messages(data_dir: &Path, messages: &[AssistantMessage]) -> Result<()> {
    let start = messages.len().saturating_sub(MAX_MESSAGES);
    if messages.is_empty() {
        continuity::erase(data_dir)?;
    } else if start > 0 && load_config(data_dir).learning_history_enabled {
        // 历史摘录写入失败不能丢掉今天的完整回答。
        let _ = continuity::roll_off(data_dir, messages, start);
    }
    let trimmed = &messages[start..];
    let body = serde_json::to_string_pretty(trimmed)?;
    atomic_write(&sessions::current_dir(data_dir)?.join("messages.json"), &body)
}

fn unread_count(messages: &[AssistantMessage]) -> usize {
    messages
        .iter()
        .filter(|m| m.unread && m.role == "assistant")
        .count()
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

fn display_model_name(resolved: &settings::ResolvedProvider) -> String {
    if resolved.provider.protocol == "cli" {
        let label = agents::Kind::parse(resolved.provider.id.trim_start_matches("cli-"))
            .map(agents::display)
            .unwrap_or(&resolved.provider.id);
        if resolved.provider.model.is_empty() {
            label.to_string()
        } else {
            format!("{label} · {}", resolved.provider.model)
        }
    } else {
        resolved.provider.model.clone()
    }
}

pub(crate) fn list_ext_personas(data_dir: &Path) -> (String, Vec<Value>) {
    let cfg = load_config(data_dir);
    let mut out = Vec::with_capacity(PRESETS.len() + cfg.custom_personas.len());
    for spec in PRESETS {
        let p = resolve_persona(&cfg, Some(spec.id));
        out.push(serde_json::json!({
            "id": p.id,
            "name": p.name,
            "avatar": p.avatar,
            "tag": p.tag,
            "prompt": p.voice_prompt,
            "isCustom": false,
        }));
    }
    for custom in &cfg.custom_personas {
        let p = resolve_persona(&cfg, Some(&custom.id));
        out.push(serde_json::json!({
            "id": p.id,
            "name": p.name,
            "avatar": p.avatar,
            "tag": p.tag,
            "prompt": p.voice_prompt,
            "isCustom": true,
        }));
    }
    (cfg.active_persona_id, out)
}
