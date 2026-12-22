/**
 * [INPUT]: windows (Win32 windowing/COM), webview2-com (WebView2 COM + CoreWebView2EnvironmentOptions + CookieManager), subcast_core::net::effective_proxy, wk_cookies::format_chromium_proxy_arg, serde_json
 * [OUTPUT]: 关闭登录窗时取消队列中的待打开请求。清理失败与清理为空分别返回。初始化失败时按入队顺序通知等待方。windows_reader 复用 Sip 登录目录和代理参数。read_cookies_json, clear_domains, open_native_login_window, close_native_login_window, is_native_login_window_open, native_login_last_error, and native_login_current_url
 * [POS]: Native Windows WebView2 bridge on a dedicated STA thread providing popup-capable Google/Apple OAuth login windows, automatic Sip proxy injection, and HttpOnly cookie capture/clearing matching macos_cookies.m
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

use once_cell::sync::{Lazy, OnceCell};
use serde_json::json;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::time::Duration;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    CreateCoreWebView2EnvironmentWithOptions, ICoreWebView2, ICoreWebView2Controller,
    ICoreWebView2CookieManager, ICoreWebView2EnvironmentOptions, ICoreWebView2_2,
    COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
    COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT,
    COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED,
    COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID,
    COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED,
    COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS,
    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET, COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
    COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE,
    COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
    COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
    COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED,
    COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE, COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
    COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED,
    COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED,
};
use webview2_com::{
    take_pwstr, CoreWebView2EnvironmentOptions,
    CreateCoreWebView2ControllerCompletedHandler, CreateCoreWebView2EnvironmentCompletedHandler,
    GetCookiesCompletedHandler, NavigationCompletedEventHandler, SourceChangedEventHandler,
};
use windows::core::{w, BOOL, Interface, PCWSTR, PWSTR};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{COLOR_WINDOW, HBRUSH};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, GetMessageW, GetSystemMetrics,
    LoadCursorW, PostMessageW, RegisterClassW, SetForegroundWindow, SetWindowPos, SetWindowTextW,
    ShowWindow, TranslateMessage, IDC_ARROW, MSG, SM_CXSCREEN, SM_CYSCREEN, SWP_NOZORDER,
    SWP_SHOWWINDOW, SW_HIDE, SW_RESTORE, WINDOW_EX_STYLE, WM_APP, WM_CLOSE, WM_SIZE, WNDCLASSW,
    WS_OVERLAPPEDWINDOW,
};

const WM_SIP_CMD: u32 = WM_APP + 1;
const DEFAULT_WIDTH: i32 = 680;
const DEFAULT_HEIGHT: i32 = 720;

static WINDOW_OPEN: AtomicBool = AtomicBool::new(false);
static LAST_ERROR: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));
static CURRENT_URL: Lazy<Mutex<Option<String>>> = Lazy::new(|| Mutex::new(None));
static WORKER: OnceCell<WinWorkerHandle> = OnceCell::new();

struct WinWorkerHandle {
    hwnd_raw: isize,
    tx: mpsc::Sender<WinCmd>,
}

enum WinCmd {
    OpenLogin {
        url: String,
        title: String,
        proxy_arg: Option<String>,
    },
    CloseLogin,
    ReadCookies {
        proxy_arg: Option<String>,
        reply: mpsc::Sender<String>,
    },
    ClearDomains {
        domains_csv: String,
        proxy_arg: Option<String>,
        reply: mpsc::Sender<i32>,
    },
}

enum PendingOp {
    OpenLogin { url: String, title: String },
    ReadCookies { reply: mpsc::Sender<String> },
    ClearDomains {
        domains_csv: String,
        reply: mpsc::Sender<i32>,
    },
}

struct WinState {
    hwnd: HWND,
    controller: Option<ICoreWebView2Controller>,
    webview: Option<ICoreWebView2>,
    cookie_manager: Option<ICoreWebView2CookieManager>,
    active_proxy_arg: Option<String>,
    initializing: bool,
    clearing: bool,
    initial_url: String,
    pending: VecDeque<PendingOp>,
}

thread_local! {
    static STATE: RefCell<Option<WinState>> = const { RefCell::new(None) };
}

fn set_last_error(msg: Option<String>) {
    if let Ok(mut guard) = LAST_ERROR.lock() {
        *guard = msg.and_then(|s| {
            let trimmed = s.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        });
    }
}

fn set_current_url(url: Option<String>) {
    if let Ok(mut guard) = CURRENT_URL.lock() {
        *guard = url.and_then(|s| {
            let trimmed = s.trim().to_string();
            if trimmed.is_empty() { None } else { Some(trimmed) }
        });
    }
}

pub(crate) fn user_data_dir() -> PathBuf {
    std::env::var_os("SIP_DATA_DIR")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::data_local_dir().map(|d| d.join("Sip")))
        .unwrap_or_else(std::env::temp_dir)
        .join("webview2-login")
}

fn to_wide_null(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn domain_matches_targets(domain: &str, targets: &[String]) -> bool {
    let d = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    if d.is_empty() {
        return false;
    }
    targets.iter().any(|t| {
        !t.is_empty() && (d == *t || d.ends_with(&format!(".{t}")))
    })
}

fn html_escape(raw: &str) -> String {
    raw.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn web_error_description(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> String {
    if status == COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED {
        "The connection was aborted.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET {
        "The connection was reset.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT {
        "The request timed out.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE
    {
        "Cannot connect to host.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED {
        "Host name could not be resolved.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED {
        "Network disconnected.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED {
        "Too many redirects or redirect failed.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE {
        "Invalid server response.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_COMMON_NAME_IS_INCORRECT
        || status == COREWEBVIEW2_WEB_ERROR_STATUS_CLIENT_CERTIFICATE_CONTAINS_ERRORS
    {
        "TLS certificate validation failed.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_VALID_PROXY_AUTHENTICATION_REQUIRED {
        "Proxy authentication required.".to_string()
    } else if status == COREWEBVIEW2_WEB_ERROR_STATUS_VALID_AUTHENTICATION_CREDENTIALS_REQUIRED {
        "Authentication credentials required.".to_string()
    } else {
        format!("WebView2 error code {}", status.0)
    }
}

fn build_error_page_html(desc: &str, retry_url: &str) -> String {
    let escaped_desc = html_escape(desc);
    let retry_json = serde_json::to_string(retry_url).unwrap_or_else(|_| "\"\"".to_string());
    format!(
        "<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
<style>\
body{{margin:0;padding:40px 28px;font-family:'Microsoft YaHei UI','Segoe UI',sans-serif;\
background:#F8F7F4;color:#181715;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}}\
@media(prefers-color-scheme:dark){{body{{background:#141311;color:#F3F1EC;}}.card{{background:#1E1D1A;border-color:#2E2C27;}}.muted{{color:#A8A298;}}.err{{background:#2C1717;border-color:#5C2828;color:#FCA5A5;}}button{{background:#F3F1EC;color:#181715;}}}}\
.card{{max-width:460px;width:100%;background:#FFFFFF;border:1px solid #E5E0D6;border-radius:16px;padding:28px;box-sizing:border-box;}}\
h1{{font-size:17px;margin:0 0 10px;font-weight:600;}}\
p{{font-size:13px;line-height:1.6;margin:0 0 14px;}}\
.muted{{color:#666157;}}\
.err{{font-size:12px;line-height:1.5;background:#FEF2F2;border:1px solid #FECACA;color:#991B1B;padding:10px 12px;border-radius:10px;margin:0 0 18px;word-break:break-word;}}\
button{{appearance:none;border:0;border-radius:10px;padding:9px 16px;font-size:13px;font-weight:600;background:#181715;color:#FFFFFF;cursor:pointer;}}\
button:active{{opacity:0.75;}}\
</style></head><body><div class=\"card\">\
<h1>登录页面加载受阻</h1>\
<p class=\"muted\">此登录窗口会自动复用 Sip 生效代理（若未配置则跟随系统代理 / TUN）。请确认代理已开启且可访问目标站点后重试。</p>\
<div class=\"err\">{escaped_desc}</div>\
<p class=\"muted\">也可以回到 Sip 弹窗，点击「改用浏览器凭证」直接粘贴浏览器登录态。</p>\
<button type=\"button\" onclick=\"var u={retry_json};if(u){{location.href=u;}}\">重新加载</button>\
</div></body></html>"
    )
}

fn ensure_worker() -> Option<&'static WinWorkerHandle> {
    WORKER
        .get_or_try_init(|| -> Result<WinWorkerHandle, ()> {
            let (tx, rx) = mpsc::channel::<WinCmd>();
            let (ready_tx, ready_rx) = mpsc::sync_channel::<Result<isize, ()>>(1);

            std::thread::Builder::new()
                .name("sip-win-webview2".to_string())
                .spawn(move || unsafe {
                    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);

                    let hmodule = match GetModuleHandleW(None) {
                        Ok(m) => m,
                        Err(_) => {
                            let _ = ready_tx.send(Err(()));
                            return;
                        }
                    };
                    let hinstance = HINSTANCE(hmodule.0);
                    let class_name = w!("SipNativeLoginWindowClass");
                    let wc = WNDCLASSW {
                        lpfnWndProc: Some(wnd_proc),
                        hInstance: hinstance,
                        hCursor: LoadCursorW(None, IDC_ARROW).unwrap_or_default(),
                        hbrBackground: HBRUSH((COLOR_WINDOW.0 + 1) as *mut _),
                        lpszClassName: class_name,
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    let screen_w = GetSystemMetrics(SM_CXSCREEN);
                    let screen_h = GetSystemMetrics(SM_CYSCREEN);
                    let x = ((screen_w - DEFAULT_WIDTH) / 2).max(0);
                    let y = ((screen_h - DEFAULT_HEIGHT) / 2).max(0);

                    let hwnd = match CreateWindowExW(
                        WINDOW_EX_STYLE::default(),
                        class_name,
                        w!("登录账号"),
                        WS_OVERLAPPEDWINDOW,
                        x,
                        y,
                        DEFAULT_WIDTH,
                        DEFAULT_HEIGHT,
                        None,
                        None,
                        Some(hinstance),
                        None,
                    ) {
                        Ok(h) => h,
                        Err(_) => {
                            let _ = ready_tx.send(Err(()));
                            return;
                        }
                    };

                    STATE.with(|cell| {
                        *cell.borrow_mut() = Some(WinState {
                            hwnd,
                            controller: None,
                            webview: None,
                            cookie_manager: None,
                            active_proxy_arg: None,
                            initializing: false,
                            clearing: false,
                            initial_url: String::new(),
                            pending: VecDeque::new(),
                        });
                    });

                    // Initialize thread-local receiver before signaling readiness so CMD_RX
                    // is guaranteed present before any WM_SIP_CMD message can arrive.
                    CMD_RX.with(|cell| {
                        *cell.borrow_mut() = Some(rx);
                    });

                    let _ = ready_tx.send(Ok(hwnd.0 as isize));

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                })
                .map_err(|_| ())?;

            let hwnd_raw = ready_rx.recv().map_err(|_| ())??;
            Ok(WinWorkerHandle { hwnd_raw, tx })
        })
        .ok()
}

thread_local! {
    static CMD_RX: RefCell<Option<mpsc::Receiver<WinCmd>>> = const { RefCell::new(None) };
}

fn send_cmd(cmd: WinCmd) -> bool {
    let Some(worker) = ensure_worker() else {
        return false;
    };
    if worker.tx.send(cmd).is_err() {
        return false;
    }
    unsafe {
        let _ = PostMessageW(
            Some(HWND(worker.hwnd_raw as *mut _)),
            WM_SIP_CMD,
            WPARAM(0),
            LPARAM(0),
        );
    }
    true
}

pub(crate) fn current_proxy_arg() -> Option<String> {
    let proxy = subcast_core::net::effective_proxy();
    crate::wk_cookies::format_chromium_proxy_arg(&proxy)
}

fn drain_commands() {
    let cmds: Vec<WinCmd> = CMD_RX.with(|cell| {
        let mut out = Vec::new();
        if let Some(rx) = cell.borrow().as_ref() {
            while let Ok(cmd) = rx.try_recv() {
                out.push(cmd);
            }
        }
        out
    });
    for cmd in cmds {
        handle_command(cmd);
    }
}

fn fail_pending_ops(err_msg: String) {
    let ops = STATE.with(|cell| {
        let mut opt = cell.borrow_mut();
        let Some(st) = opt.as_mut() else {
            return VecDeque::new();
        };
        st.initializing = false;
        st.clearing = false;
        std::mem::take(&mut st.pending)
    });
    set_last_error(Some(err_msg));
    for op in ops {
        match op {
            PendingOp::ReadCookies { reply } => {
                let _ = reply.send("[]".to_string());
            }
            PendingOp::ClearDomains { reply, .. } => {
                let _ = reply.send(-1);
            }
            PendingOp::OpenLogin { .. } => {
                WINDOW_OPEN.store(false, Ordering::SeqCst);
            }
        }
    }
}

fn flush_pending_ops() {
    loop {
        let next_op = STATE.with(|cell| {
            let mut opt = cell.borrow_mut();
            let Some(st) = opt.as_mut() else {
                return None;
            };
            if st.initializing || st.clearing || st.controller.is_none() {
                return None;
            }
            st.pending.pop_front()
        });
        let Some(op) = next_op else {
            break;
        };
        execute_op(op);
    }
}

fn resize_controller_to_client(hwnd: HWND, controller: &ICoreWebView2Controller) {
    unsafe {
        let mut rect = RECT::default();
        if GetClientRect(hwnd, &mut rect).is_ok() {
            let _ = controller.SetBounds(rect);
        }
    }
}

fn ensure_controller_for_op(proxy_arg: Option<String>, op: PendingOp) {
    let (hwnd, needs_init, old_controller, wait_in_queue) = STATE.with(|cell| {
        let mut opt = cell.borrow_mut();
        let Some(st) = opt.as_mut() else {
            return (HWND::default(), false, None, false);
        };
        st.pending.push_back(op);
        if st.controller.is_some()
            && st.active_proxy_arg == proxy_arg
            && !st.initializing
            && !st.clearing
        {
            return (st.hwnd, false, None, false);
        }
        if st.initializing || st.clearing {
            return (st.hwnd, false, None, true);
        }
        let old = st.controller.take();
        st.webview = None;
        st.cookie_manager = None;
        st.active_proxy_arg = proxy_arg.clone();
        st.initializing = true;
        (st.hwnd, true, old, false)
    });

    if let Some(old_ctrl) = old_controller {
        unsafe {
            let _ = old_ctrl.Close();
        }
    }

    if wait_in_queue {
        return;
    }
    if !needs_init {
        flush_pending_ops();
        return;
    }

    let dir = user_data_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        fail_pending_ops("无法创建 WebView2 登录目录".to_string());
        return;
    }
    let dir_w = to_wide_null(&dir.to_string_lossy());

    let opts = CoreWebView2EnvironmentOptions::default();
    if let Some(ref arg) = proxy_arg {
        unsafe {
            opts.set_additional_browser_arguments(arg.clone());
        }
    }
    let env_opts: ICoreWebView2EnvironmentOptions = opts.into();

    let hwnd_raw = hwnd.0 as isize;
    let env_handler = CreateCoreWebView2EnvironmentCompletedHandler::create(Box::new(
        move |err, env_opt| {
            if let Err(e) = err {
                fail_pending_ops(format!("初始化 WebView2 环境失败：{e}"));
                return Ok(());
            }
            let Some(env) = env_opt else {
                fail_pending_ops("未检测到 WebView2 Runtime".to_string());
                return Ok(());
            };
            let ctrl_handler = CreateCoreWebView2ControllerCompletedHandler::create(Box::new(
                move |ctrl_err, ctrl_opt| {
                    let hwnd = HWND(hwnd_raw as *mut _);
                    if let Err(e) = ctrl_err {
                        fail_pending_ops(format!("创建 WebView2 窗口失败：{e}"));
                        return Ok(());
                    }
                    let Some(controller) = ctrl_opt else {
                        fail_pending_ops("WebView2 控制器为空".to_string());
                        return Ok(());
                    };
                    let (webview, cookie_manager) = unsafe {
                        let Ok(wv) = controller.CoreWebView2() else {
                            fail_pending_ops("无法获取 WebView2 实例".to_string());
                            return Ok(());
                        };
                        let cm = wv
                            .cast::<ICoreWebView2_2>()
                            .ok()
                            .and_then(|v2| v2.CookieManager().ok());
                        let _ = controller.SetIsVisible(false);
                        resize_controller_to_client(hwnd, &controller);
                        (wv, cm)
                    };

                    // Attach SourceChanged + NavigationCompleted without blocking NewWindowRequested
                    // so Google / Apple OAuth popups open natively with window.opener intact.
                    unsafe {
                        let mut src_tok: i64 = 0;
                        let src_handler = SourceChangedEventHandler::create(Box::new(
                            |wv_opt, _args| {
                                if let Some(wv) = wv_opt {
                                    let mut pw = PWSTR::null();
                                    let ok = unsafe { wv.Source(&mut pw).is_ok() };
                                    if ok {
                                        let url = take_pwstr(pw);
                                        if url.starts_with("http://") || url.starts_with("https://") {
                                            set_current_url(Some(url));
                                        }
                                    }
                                }
                                Ok(())
                            },
                        ));
                        let _ = webview.add_SourceChanged(&src_handler, &mut src_tok);

                        let mut nav_tok: i64 = 0;
                        let nav_handler = NavigationCompletedEventHandler::create(Box::new(
                            |wv_opt, args_opt| {
                                let (Some(wv), Some(args)) = (wv_opt, args_opt) else {
                                    return Ok(());
                                };
                                let mut ok = BOOL::from(false);
                                if unsafe { args.IsSuccess(&mut ok) }.is_err() {
                                    return Ok(());
                                }
                                if ok.as_bool() {
                                    let mut pw = PWSTR::null();
                                    if unsafe { wv.Source(&mut pw) }.is_ok() {
                                        let url = take_pwstr(pw);
                                        if url.starts_with("http://") || url.starts_with("https://") {
                                            set_current_url(Some(url));
                                            set_last_error(None);
                                        }
                                    }
                                    return Ok(());
                                }
                                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS(0);
                                if unsafe { args.WebErrorStatus(&mut status) }.is_err() {
                                    return Ok(());
                                }
                                if status == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                                    return Ok(());
                                }
                                let desc = web_error_description(status);
                                set_last_error(Some(desc.clone()));
                                if WINDOW_OPEN.load(Ordering::SeqCst) {
                                    let retry_url = STATE.with(|cell| {
                                        cell.borrow()
                                            .as_ref()
                                            .map(|s| s.initial_url.clone())
                                            .unwrap_or_default()
                                    });
                                    let html = build_error_page_html(&desc, &retry_url);
                                    let html_w = to_wide_null(&html);
                                    unsafe {
                                        let _ = wv.NavigateToString(PCWSTR(html_w.as_ptr()));
                                    }
                                }
                                Ok(())
                            },
                        ));
                        let _ = webview.add_NavigationCompleted(&nav_handler, &mut nav_tok);
                    }

                    STATE.with(|cell| {
                        if let Some(st) = cell.borrow_mut().as_mut() {
                            st.controller = Some(controller);
                            st.webview = Some(webview);
                            st.cookie_manager = cookie_manager;
                            st.initializing = false;
                        }
                    });

                    flush_pending_ops();
                    Ok(())
                },
            ));
            let result = unsafe {
                env.CreateCoreWebView2Controller(HWND(hwnd_raw as *mut _), &ctrl_handler)
            };
            if let Err(e) = result {
                fail_pending_ops(format!("创建 WebView2 窗口失败：{e}"));
            }
            Ok(())
        },
    ));

    let res = unsafe {
        CreateCoreWebView2EnvironmentWithOptions(
            PCWSTR::null(),
            PCWSTR(dir_w.as_ptr()),
            &env_opts,
            &env_handler,
        )
    };
    if let Err(e) = res {
        fail_pending_ops(format!("启动 WebView2 失败（请确认已安装 Edge WebView2 Runtime）：{e}"));
    }
}

fn execute_op(op: PendingOp) {
    match op {
        PendingOp::OpenLogin { url, title } => {
            let (hwnd, controller_opt, webview_opt) = STATE.with(|cell| {
                let mut opt = cell.borrow_mut();
                let Some(st) = opt.as_mut() else {
                    return (HWND::default(), None, None);
                };
                st.initial_url = url.clone();
                (st.hwnd, st.controller.clone(), st.webview.clone())
            });
            set_last_error(None);
            set_current_url(Some(url.clone()));
            let title_w = to_wide_null(&title);
            let url_w = to_wide_null(&url);
            unsafe {
                let _ = SetWindowTextW(hwnd, PCWSTR(title_w.as_ptr()));
                if let Some(ref ctrl) = controller_opt {
                    resize_controller_to_client(hwnd, ctrl);
                    let _ = ctrl.SetIsVisible(true);
                }
                if let Some(ref wv) = webview_opt {
                    let _ = wv.Navigate(PCWSTR(url_w.as_ptr()));
                }
                let screen_w = GetSystemMetrics(SM_CXSCREEN);
                let screen_h = GetSystemMetrics(SM_CYSCREEN);
                let x = ((screen_w - DEFAULT_WIDTH) / 2).max(0);
                let y = ((screen_h - DEFAULT_HEIGHT) / 2).max(0);
                let _ = SetWindowPos(
                    hwnd,
                    None,
                    x,
                    y,
                    DEFAULT_WIDTH,
                    DEFAULT_HEIGHT,
                    SWP_NOZORDER | SWP_SHOWWINDOW,
                );
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
            WINDOW_OPEN.store(true, Ordering::SeqCst);
        }
        PendingOp::ReadCookies { reply } => {
            let cm_opt = STATE.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|st| st.cookie_manager.clone())
            });
            let Some(cm) = cm_opt else {
                let _ = reply.send("[]".to_string());
                return;
            };
            let reply_cell = std::sync::Arc::new(Mutex::new(Some(reply)));
            let handler = GetCookiesCompletedHandler::create(Box::new(move |err, list_opt| {
                let json_str = if err.is_ok() {
                    if let Some(list) = list_opt {
                        let mut count: u32 = 0;
                        let mut arr = Vec::new();
                        unsafe {
                            if list.Count(&mut count).is_ok() {
                                for i in 0..count {
                                    let Ok(cookie) = list.GetValueAtIndex(i) else {
                                        continue;
                                    };
                                    let mut name_pw = PWSTR::null();
                                    let mut val_pw = PWSTR::null();
                                    let mut domain_pw = PWSTR::null();
                                    let mut path_pw = PWSTR::null();
                                    if cookie.Name(&mut name_pw).is_err()
                                        || cookie.Value(&mut val_pw).is_err()
                                        || cookie.Domain(&mut domain_pw).is_err()
                                    {
                                        continue;
                                    }
                                    let name = take_pwstr(name_pw);
                                    let value = take_pwstr(val_pw);
                                    let domain = take_pwstr(domain_pw);
                                    let path = if cookie.Path(&mut path_pw).is_ok() {
                                        let p = take_pwstr(path_pw);
                                        if p.is_empty() { "/".to_string() } else { p }
                                    } else {
                                        "/".to_string()
                                    };
                                    let mut is_session = BOOL::from(false);
                                    let _ = cookie.IsSession(&mut is_session);
                                    let mut expires_f: f64 = 0.0;
                                    let _ = cookie.Expires(&mut expires_f);
                                    let expires = if is_session.as_bool() || expires_f <= 0.0 || !expires_f.is_finite() {
                                        0i64
                                    } else {
                                        expires_f.round() as i64
                                    };
                                    let mut http_only = BOOL::from(false);
                                    let _ = cookie.IsHttpOnly(&mut http_only);
                                    let mut secure = BOOL::from(false);
                                    let _ = cookie.IsSecure(&mut secure);
                                    arr.push(json!({
                                        "name": name,
                                        "value": value,
                                        "domain": domain,
                                        "path": path,
                                        "expires": expires,
                                        "httpOnly": http_only.as_bool(),
                                        "secure": secure.as_bool(),
                                    }));
                                }
                            }
                        }
                        serde_json::to_string(&arr).unwrap_or_else(|_| "[]".to_string())
                    } else {
                        "[]".to_string()
                    }
                } else {
                    "[]".to_string()
                };
                if let Ok(mut guard) = reply_cell.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(json_str);
                    }
                }
                Ok(())
            }));
            let res = unsafe { cm.GetCookies(w!(""), &handler) };
            if res.is_err() {
                // Reply fallback if GetCookies failed synchronously; reply_cell is already moved
                // into handler so it will be dropped without blocking past caller timeout.
            }
        }
        PendingOp::ClearDomains { domains_csv, reply } => {
            let cm_opt = STATE.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|st| st.cookie_manager.clone())
            });
            let Some(cm) = cm_opt else {
                let _ = reply.send(-1);
                return;
            };
            let targets: Vec<String> = domains_csv
                .split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            let reply_cell = std::sync::Arc::new(Mutex::new(Some(reply)));
            let reply_cell_err = std::sync::Arc::clone(&reply_cell);
            STATE.with(|cell| {
                if let Some(st) = cell.borrow_mut().as_mut() {
                    st.clearing = true;
                }
            });
            let handler = GetCookiesCompletedHandler::create(Box::new(move |err, list_opt| {
                let mut deleted = -1i32;
                let cm_del_opt = STATE.with(|cell| {
                    cell.borrow()
                        .as_ref()
                        .and_then(|st| st.cookie_manager.clone())
                });
                if err.is_ok() {
                    if let (Some(list), Some(cm_del)) = (list_opt, cm_del_opt) {
                        let mut count: u32 = 0;
                        unsafe {
                            if list.Count(&mut count).is_ok() {
                                deleted = 0;
                                for i in 0..count {
                                    let Ok(cookie) = list.GetValueAtIndex(i) else {
                                        continue;
                                    };
                                    let mut domain_pw = PWSTR::null();
                                    if cookie.Domain(&mut domain_pw).is_err() {
                                        continue;
                                    }
                                    let domain = take_pwstr(domain_pw);
                                    if domain_matches_targets(&domain, &targets) {
                                        if cm_del.DeleteCookie(&cookie).is_err() {
                                            deleted = -1;
                                            break;
                                        }
                                        deleted += 1;
                                    }
                                }
                            }
                        }
                    }
                }
                if let Ok(mut guard) = reply_cell.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(deleted);
                    }
                }
                STATE.with(|cell| {
                    if let Some(st) = cell.borrow_mut().as_mut() {
                        st.clearing = false;
                    }
                });
                flush_pending_ops();
                Ok(())
            }));
            if unsafe { cm.GetCookies(w!(""), &handler) }.is_err() {
                STATE.with(|cell| {
                    if let Some(st) = cell.borrow_mut().as_mut() {
                        st.clearing = false;
                    }
                });
                if let Ok(mut guard) = reply_cell_err.lock() {
                    if let Some(tx) = guard.take() {
                        let _ = tx.send(-1);
                    }
                }
            }
        }
    }
}

fn hide_login_window() {
    let (hwnd, controller_opt, webview_opt) = STATE.with(|cell| {
        let mut opt = cell.borrow_mut();
        let Some(st) = opt.as_mut() else {
            return (HWND::default(), None, None);
        };
        st.pending.retain(|op| !matches!(op, PendingOp::OpenLogin { .. }));
        (st.hwnd, st.controller.clone(), st.webview.clone())
    });
    WINDOW_OPEN.store(false, Ordering::SeqCst);
    set_last_error(None);
    set_current_url(None);
    if !hwnd.0.is_null() {
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }
    if let Some(wv) = webview_opt {
        unsafe {
            let _ = wv.Navigate(w!("about:blank"));
        }
    }
    if let Some(ctrl) = controller_opt {
        unsafe {
            let _ = ctrl.SetIsVisible(false);
        }
    }
}

fn handle_command(cmd: WinCmd) {
    match cmd {
        WinCmd::OpenLogin {
            url,
            title,
            proxy_arg,
        } => {
            ensure_controller_for_op(proxy_arg, PendingOp::OpenLogin { url, title });
        }
        WinCmd::CloseLogin => {
            hide_login_window();
        }
        WinCmd::ReadCookies { proxy_arg, reply } => {
            let has_ctrl = STATE.with(|cell| {
                cell.borrow().as_ref().is_some_and(|st| {
                    st.controller.is_some() && !st.initializing && !st.clearing
                })
            });
            if has_ctrl {
                execute_op(PendingOp::ReadCookies { reply });
            } else {
                ensure_controller_for_op(proxy_arg, PendingOp::ReadCookies { reply });
            }
        }
        WinCmd::ClearDomains {
            domains_csv,
            proxy_arg,
            reply,
        } => {
            let has_ctrl = STATE.with(|cell| {
                cell.borrow().as_ref().is_some_and(|st| {
                    st.controller.is_some() && !st.initializing && !st.clearing
                })
            });
            if has_ctrl {
                execute_op(PendingOp::ClearDomains { domains_csv, reply });
            } else {
                ensure_controller_for_op(proxy_arg, PendingOp::ClearDomains { domains_csv, reply });
            }
        }
    }
}

unsafe extern "system" fn wnd_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    match msg {
        WM_SIP_CMD => {
            drain_commands();
            LRESULT(0)
        }
        WM_SIZE => {
            let ctrl_opt = STATE.with(|cell| {
                cell.borrow()
                    .as_ref()
                    .and_then(|st| st.controller.clone())
            });
            if let Some(ctrl) = ctrl_opt {
                resize_controller_to_client(hwnd, &ctrl);
            }
            LRESULT(0)
        }
        WM_CLOSE => {
            hide_login_window();
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) },
    }
}

pub fn read_cookies_json() -> String {
    if WORKER.get().is_none() && !user_data_dir().exists() {
        return "[]".to_string();
    }
    let (reply_tx, reply_rx) = mpsc::channel::<String>();
    if !send_cmd(WinCmd::ReadCookies {
        proxy_arg: current_proxy_arg(),
        reply: reply_tx,
    }) {
        return "[]".to_string();
    }
    reply_rx
        .recv_timeout(Duration::from_secs(6))
        .unwrap_or_else(|_| "[]".to_string())
}

pub fn clear_domains(domains_csv: &str) -> i32 {
    if domains_csv.trim().is_empty() {
        return 0;
    }
    if WORKER.get().is_none() && !user_data_dir().exists() {
        return 0;
    }
    let (reply_tx, reply_rx) = mpsc::channel::<i32>();
    if !send_cmd(WinCmd::ClearDomains {
        domains_csv: domains_csv.to_string(),
        proxy_arg: current_proxy_arg(),
        reply: reply_tx,
    }) {
        return -1;
    }
    reply_rx
        .recv_timeout(Duration::from_secs(12))
        .unwrap_or(-1)
}

pub fn open_native_login_window(url: &str, title: &str) -> bool {
    set_last_error(None);
    set_current_url(Some(url.to_string()));
    WINDOW_OPEN.store(true, Ordering::SeqCst);
    let ok = send_cmd(WinCmd::OpenLogin {
        url: url.to_string(),
        title: title.to_string(),
        proxy_arg: current_proxy_arg(),
    });
    if !ok {
        WINDOW_OPEN.store(false, Ordering::SeqCst);
    }
    ok
}

pub fn close_native_login_window() {
    WINDOW_OPEN.store(false, Ordering::SeqCst);
    set_last_error(None);
    set_current_url(None);
    if WORKER.get().is_some() {
        let _ = send_cmd(WinCmd::CloseLogin);
    }
}

pub fn is_native_login_window_open() -> bool {
    WINDOW_OPEN.load(Ordering::SeqCst)
}

pub fn native_login_last_error() -> Option<String> {
    LAST_ERROR.lock().ok().and_then(|g| g.clone())
}

pub fn native_login_current_url() -> Option<String> {
    CURRENT_URL.lock().ok().and_then(|g| g.clone())
}
