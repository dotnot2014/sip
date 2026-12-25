/**
 * [INPUT]: Boa 执行规则。transport 校验地址。net 为书源限速并解码响应。
 * [OUTPUT]: eval_js 在独立上下文执行脚本。每轮限制脚本长度、循环、递归和请求次数。
 * [POS]: 规则只通过 java.ajax 请求公网内容。原生登录凭据不向脚本公开。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
use super::{db, transport};
use crate::book_source::net::{self, ExecutionIntent};
use crate::book_source::rule_engine::EvalContext;
use crate::book_source::schema::parse_url_option;
use crate::state::SipState;
use anyhow::{Result, anyhow};
use base64::Engine as _;
use boa_engine::object::ObjectInitializer;
use boa_engine::property::Attribute;
use boa_engine::{Context, JsArgs, JsResult, JsValue, NativeFunction, Source, js_string};
use once_cell::sync::Lazy;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::sync::Semaphore;

const MAX_HTTP_PER_SCRIPT: usize = 8;
const MAX_LOOP_ITERATIONS: u64 = 200_000;
const MAX_RECURSION_DEPTH: usize = 128;

static JS_VM_SEMAPHORE: Lazy<Semaphore> = Lazy::new(|| Semaphore::new(8));

pub trait LegadoJsSandbox: Send + Sync {
    fn execute(
        &self,
        env: &JsExecEnv,
        code: &str,
        result_str: &str,
        src_str: &str,
        ctx: &EvalContext,
    ) -> Result<String>;
}

#[derive(Clone)]
pub struct JsExecEnv {
    pub rt_handle: tokio::runtime::Handle,
    pub state_ref: Option<Arc<parking_lot::Mutex<crate::book_db::BookDb>>>,
    pub source_origin: String,
    pub source_url: String,
    pub concurrent_rate: String,
    pub header_json: Option<String>,
    pub intent: ExecutionIntent,
}

impl JsExecEnv {
    pub fn from_state(
        state: &SipState,
        source_url: &str,
        source_origin: &str,
        concurrent_rate: &str,
        header_json: Option<String>,
        intent: ExecutionIntent,
    ) -> Self {
        Self {
            rt_handle: state.rt.handle().clone(),
            state_ref: Some(Arc::clone(&state.book_db)),
            source_origin: source_origin.to_string(),
            source_url: source_url.to_string(),
            concurrent_rate: concurrent_rate.to_string(),
            header_json,
            intent,
        }
    }

    pub fn offline() -> Option<Self> {
        None
    }
}

/// Executes an async future synchronously on `handle`, hopping onto a fresh OS thread
/// if the caller is currently inside a Tokio runtime so `block_on` can never panic.
pub(crate) fn run_blocking_on_handle<F, T>(handle: &tokio::runtime::Handle, fut: F) -> Option<T>
where
    F: std::future::Future<Output = T> + Send + 'static,
    T: Send + 'static,
{
    if tokio::runtime::Handle::try_current().is_ok() {
        let h = handle.clone();
        std::thread::spawn(move || h.block_on(fut)).join().ok()
    } else {
        Some(handle.block_on(fut))
    }
}

/// 每个实际执行入口都获取配额。阻塞线程不能等待另一个解释器释放。
pub fn eval_js(env: &JsExecEnv, code: &str, result_str: &str, src_str: &str, ctx: &EvalContext) -> Result<String> {
    let trimmed = code.trim();
    if trimmed.is_empty() {
        return Ok(result_str.to_string());
    }
    anyhow::ensure!(code.len() <= 256 * 1024, "单条书源脚本过大");
    let _permit = JS_VM_SEMAPHORE.try_acquire().map_err(|_| anyhow!("书源脚本繁忙"))?;
    BoaSandbox.execute(env, trimmed, result_str, src_str, ctx)
}

struct BoaSandbox;

const RHINO_SHIM: &str = r#"
if (!String.prototype.matches) {
  String.prototype.matches = function(re) {
    try { return new RegExp('^(?:' + re + ')$').test(String(this)); } catch (e) { return false; }
  };
}
if (!String.prototype.contains) {
  String.prototype.contains = function(s) { return String(this).indexOf(String(s)) !== -1; };
}
var cache = {
  _m: {},
  get: function(k) { return this._m[k] !== undefined ? this._m[k] : null; },
  put: function(k, v) { this._m[k] = v; },
  delete: function(k) { delete this._m[k]; }
};
"#;

fn pseudo_android_id(source_origin: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(b"sip-legado-pseudo-id:");
    h.update(source_origin.as_bytes());
    let hex = hex::encode(h.finalize());
    hex[..16].to_string()
}

impl LegadoJsSandbox for BoaSandbox {
    fn execute(
        &self,
        env: &JsExecEnv,
        code: &str,
        result_str: &str,
        src_str: &str,
        ctx: &EvalContext,
    ) -> Result<String> {
        let mut js = Context::default();
        js.runtime_limits_mut().set_loop_iteration_limit(MAX_LOOP_ITERATIONS);
        js.runtime_limits_mut().set_recursion_limit(MAX_RECURSION_DEPTH);

        let _ = js.eval(Source::from_bytes(RHINO_SHIM));

        // Inject core globals
        let _ = js.register_global_property(js_string!("result"), js_string!(result_str), Attribute::all());
        let _ = js.register_global_property(js_string!("src"), js_string!(src_str), Attribute::all());
        let _ = js.register_global_property(
            js_string!("baseUrl"),
            js_string!(ctx.base_url.as_str()),
            Attribute::all(),
        );
        let _ = js.register_global_property(js_string!("key"), js_string!(ctx.key.as_str()), Attribute::all());
        let _ = js.register_global_property(js_string!("page"), JsValue::from(ctx.page as f64), Attribute::all());

        // `book` object
        let book_obj = ObjectInitializer::new(&mut js)
            .property(js_string!("name"), js_string!(ctx.book_name.as_str()), Attribute::all())
            .property(
                js_string!("author"),
                js_string!(ctx.book_author.as_str()),
                Attribute::all(),
            )
            .property(
                js_string!("bookUrl"),
                js_string!(ctx.book_url.as_str()),
                Attribute::all(),
            )
            .property(
                js_string!("origin"),
                js_string!(ctx.book_origin.as_str()),
                Attribute::all(),
            )
            .property(
                js_string!("durChapterTitle"),
                js_string!(ctx.dur_chapter_title.as_str()),
                Attribute::all(),
            )
            .property(js_string!("type"), JsValue::from(0), Attribute::all())
            .build();
        let _ = js.register_global_property(js_string!("book"), book_obj, Attribute::all());

        // `source` object
        let db_for_var_get = env.state_ref.clone();
        let surl_get = env.source_url.clone();
        let db_for_var_set = env.state_ref.clone();
        let surl_set = env.source_url.clone();
        let source_obj = ObjectInitializer::new(&mut js)
            .property(
                js_string!("bookSourceUrl"),
                js_string!(env.source_url.as_str()),
                Attribute::all(),
            )
            .function(
                NativeFunction::from_copy_closure(move |_, _, _| Ok(JsValue::from(js_string!("")))),
                js_string!("getKey"),
                0,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::null())),
                js_string!("getLoginInfoMap"),
                0,
            )
            .function(
                unsafe {
                    NativeFunction::from_closure(move |_, _, _| {
                        let v = db_for_var_get
                            .as_ref()
                            .map(|d| db::get_source_variable(&d.lock(), &surl_get))
                            .unwrap_or_default();
                        Ok(JsValue::from(js_string!(v)))
                    })
                },
                js_string!("getVariable"),
                0,
            )
            .function(
                unsafe {
                    NativeFunction::from_closure(move |_, args, c| {
                        let val = args.get_or_undefined(0).to_string(c)?.to_std_string_escaped();
                        if let Some(ref d) = db_for_var_set {
                            let _ = db::set_source_variable(&d.lock(), &surl_set, &val);
                        }
                        Ok(JsValue::undefined())
                    })
                },
                js_string!("setVariable"),
                1,
            )
            .build();
        let _ = js.register_global_property(js_string!("source"), source_obj, Attribute::all());

        // 保留兼容接口。登录凭据由原生请求层按同源与路径发送。
        let cookie_obj = ObjectInitializer::new(&mut js)
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::from(js_string!("")))),
                js_string!("getCookie"),
                2,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::undefined())),
                js_string!("setCookie"),
                2,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::undefined())),
                js_string!("removeCookie"),
                1,
            )
            .build();
        let _ = js.register_global_property(js_string!("cookie"), cookie_obj, Attribute::all());

        // `java` bridge with strict HTTP request budget
        let budget = Arc::new(AtomicUsize::new(MAX_HTTP_PER_SCRIPT));
        let budget_ajax = Arc::clone(&budget);
        let env_ajax = env.clone();
        let pid = pseudo_android_id(&env.source_origin);
        let pid_clone = pid.clone();

        let java_obj = ObjectInitializer::new(&mut js)
            .property(js_string!("androidId"), js_string!(pid.as_str()), Attribute::READONLY)
            .function(
                unsafe {
                    NativeFunction::from_closure(move |_, args, c| {
                        let raw_url = args.get_or_undefined(0).to_string(c)?.to_std_string_escaped();
                        let prev = budget_ajax.load(Ordering::SeqCst);
                        if prev == 0 {
                            return Ok(JsValue::from(js_string!("")));
                        }
                        budget_ajax.fetch_sub(1, Ordering::SeqCst);
                        let (url, opt) = parse_url_option(&raw_url);
                        let Ok(target) = net::validate_safe_url(&url) else {
                            return Ok(JsValue::from(js_string!("")));
                        };
                        let intent = env_ajax.intent;
                        let orig = env_ajax.source_origin.clone();
                        let rate = env_ajax.concurrent_rate.clone();
                        let hdr = env_ajax.header_json.clone();
                        let body = run_blocking_on_handle(&env_ajax.rt_handle, async move {
                            net::wait_source_rate_limit(&orig, &rate, intent).await.ok()?;
                            let client = transport::client_for(&target).await.ok()?;
                            let mut headers = reqwest::header::HeaderMap::new();
                            if let Some(hj) = hdr {
                                for (k, v) in crate::book_source::schema::parse_headers_json(&hj) {
                                    if let (Ok(name), Ok(value)) = (
                                        reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                                        reqwest::header::HeaderValue::from_str(&v),
                                    ) {
                                        headers.insert(name, value);
                                    }
                                }
                            }
                            let headers = transport::source_headers(&headers, &orig, &target);
                            let req = if opt.method.eq_ignore_ascii_case("POST") {
                                client.post(target).body(opt.body.unwrap_or_default())
                            } else {
                                client.get(target)
                            };
                            let resp = req.headers(headers).send().await.ok()?;
                            if !resp.status().is_success() {
                                return None;
                            }
                            let ct = resp
                                .headers()
                                .get(reqwest::header::CONTENT_TYPE)
                                .and_then(|v| v.to_str().ok())
                                .map(String::from);
                            let bytes = transport::read_limited(resp, 4 * 1024 * 1024).await.ok()?;
                            Some(net::decode_response_bytes(
                                &bytes,
                                opt.charset.as_deref(),
                                ct.as_deref(),
                            ))
                        })
                        .flatten();
                        Ok(JsValue::from(js_string!(body.unwrap_or_default())))
                    })
                },
                js_string!("ajax"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(js_base64_decode),
                js_string!("base64Decode"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(js_base64_encode),
                js_string!("base64Encode"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(js_hex_decode),
                js_string!("hexDecodeToString"),
                1,
            )
            .function(NativeFunction::from_fn_ptr(js_encode_uri), js_string!("encodeURI"), 2)
            .function(NativeFunction::from_fn_ptr(js_time_format), js_string!("timeFormat"), 1)
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::from(js_string!("")))),
                js_string!("getCookie"),
                2,
            )
            .function(
                unsafe {
                    NativeFunction::from_closure(move |_, _, _| Ok(JsValue::from(js_string!(pid_clone.as_str()))))
                },
                js_string!("getAndroidId"),
                0,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::undefined())),
                js_string!("toast"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::undefined())),
                js_string!("longToast"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::undefined())),
                js_string!("log"),
                1,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::from(js_string!("__SIP_VERIFY_NEEDED__")))),
                js_string!("startBrowserAwait"),
                2,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, args, c| {
                    let s = args.get_or_undefined(0).to_string(c)?.to_std_string_escaped();
                    Ok(JsValue::from(js_string!(s)))
                }),
                js_string!("put"),
                2,
            )
            .function(
                NativeFunction::from_fn_ptr(|_, _, _| Ok(JsValue::from(js_string!("")))),
                js_string!("get"),
                1,
            )
            .build();
        let _ = js.register_global_property(js_string!("java"), java_obj, Attribute::all());

        let val = js
            .eval(Source::from_bytes(code.as_bytes()))
            .map_err(|e| anyhow!("JS 执行错误：{e}"))?;
        if val.is_null() || val.is_undefined() {
            return Ok(String::new());
        }
        Ok(val
            .to_string(&mut js)
            .map(|s| s.to_std_string_escaped())
            .unwrap_or_default())
    }
}

fn js_base64_decode(_: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let s = args.get_or_undefined(0).to_string(ctx)?.to_std_string_escaped();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(s.trim())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    Ok(JsValue::from(js_string!(decoded)))
}

fn js_base64_encode(_: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let s = args.get_or_undefined(0).to_string(ctx)?.to_std_string_escaped();
    let enc = base64::engine::general_purpose::STANDARD.encode(s.as_bytes());
    Ok(JsValue::from(js_string!(enc)))
}

fn js_hex_decode(_: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let s = args.get_or_undefined(0).to_string(ctx)?.to_std_string_escaped();
    let dec = hex::decode(s.trim())
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .unwrap_or_default();
    Ok(JsValue::from(js_string!(dec)))
}

fn js_encode_uri(_: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let s = args.get_or_undefined(0).to_string(ctx)?.to_std_string_escaped();
    let enc = if args.len() > 1 && !args[1].is_undefined() {
        Some(args[1].to_string(ctx)?.to_std_string_escaped())
    } else {
        None
    };
    let out = net::encode_query_with_charset(&s, enc.as_deref());
    Ok(JsValue::from(js_string!(out)))
}

fn js_time_format(_: &JsValue, args: &[JsValue], ctx: &mut Context) -> JsResult<JsValue> {
    let ms = args.get_or_undefined(0).to_number(ctx).unwrap_or(0.0) as i64;
    let dt = chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.format("%Y/%m/%d %H:%M").to_string())
        .unwrap_or_default();
    Ok(JsValue::from(js_string!(dt)))
}
