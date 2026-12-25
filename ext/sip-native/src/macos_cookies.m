/**
 * [INPUT]: macOS WebKit (WKWebsiteDataStore / WKHTTPCookieStore / WKWebsiteDataRecord / WKUIDelegate), AppKit (NSWindow), and Foundation (NSHTTPCookie / NSJSONSerialization)
 * [OUTPUT]: Pinterest 窗口允许触控板前后导航。清理等待超时返回失败。C ABI helpers sip_read_wk_cookies_json, sip_clear_wk_cookies, sip_wk_fetch_page_json, sip_wk_fetch_page_with_script, sip_open_native_login_window, sip_close_native_login_window, sip_native_login_window_is_open, sip_native_login_last_error, sip_native_login_current_url, and sip_free_cstr for ext/sip-native
 * [POS]: Native macOS Objective-C bridge reading HttpOnly cookies, clearing storage, and hosting popup-capable OAuth WKWebView login windows (Google/Apple Sign-In) sharing WKWebsiteDataStore.defaultDataStore
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#import <WebKit/WebKit.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

static BOOL sip_domain_matches_list(NSString *domain, NSArray<NSString *> *targets) {
    if (!domain || domain.length == 0) return NO;
    NSString *d = [[domain lowercaseString] stringByTrimmingCharactersInSet:[NSCharacterSet characterSetWithCharactersInString:@"."]];
    for (NSString *raw in targets) {
        NSString *t = [[raw lowercaseString] stringByTrimmingCharactersInSet:[NSCharacterSet whitespaceAndNewlineCharacterSet]];
        if (t.length == 0) continue;
        if ([d isEqualToString:t] || [d hasSuffix:[@"." stringByAppendingString:t]]) {
            return YES;
        }
    }
    return NO;
}

char *sip_read_wk_cookies_json(void) {
    // Must not block main thread waiting on a main-queue async callback
    if ([NSThread isMainThread]) {
        return strdup("[]");
    }

    __block NSString *result = nil;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
            WKHTTPCookieStore *cookieStore = store.httpCookieStore;
            [cookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
                @autoreleasepool {
                    NSMutableArray *arr = [NSMutableArray arrayWithCapacity:cookies.count];
                    for (NSHTTPCookie *c in cookies) {
                        if (!c.name || !c.value || !c.domain) continue;
                        long long exp = c.expiresDate ? (long long)llround([c.expiresDate timeIntervalSince1970]) : 0;
                        if (exp < 0) exp = 0;
                        [arr addObject:@{
                            @"name": c.name,
                            @"value": c.value,
                            @"domain": c.domain,
                            @"path": c.path ?: @"/",
                            @"expires": @(exp),
                            @"httpOnly": @(c.isHTTPOnly),
                            @"secure": @(c.isSecure),
                        }];
                    }
                    NSError *err = nil;
                    NSData *data = [NSJSONSerialization dataWithJSONObject:arr options:0 error:&err];
                    if (data && !err) {
                        result = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
                    }
                    dispatch_semaphore_signal(sem);
                }
            }];
        }
    });

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    if (dispatch_semaphore_wait(sem, timeout) != 0) {
        return strdup("[]");
    }
    return result ? strdup([result UTF8String]) : strdup("[]");
}

int sip_clear_wk_cookies(const char *domains_csv) {
    if (!domains_csv || domains_csv[0] == '\0' || [NSThread isMainThread]) {
        return 0;
    }

    NSString *csv = [NSString stringWithUTF8String:domains_csv];
    NSArray<NSString *> *targets = [csv componentsSeparatedByString:@","];
    __block int cookieDeleted = 0;
    __block int storageDeleted = 0;
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebsiteDataStore *store = [WKWebsiteDataStore defaultDataStore];
            WKHTTPCookieStore *cookieStore = store.httpCookieStore;
            dispatch_group_t grp = dispatch_group_create();

            // 1. Clear matching HTTP cookies
            dispatch_group_enter(grp);
            [cookieStore getAllCookies:^(NSArray<NSHTTPCookie *> *cookies) {
                @autoreleasepool {
                    NSMutableArray<NSHTTPCookie *> *toDelete = [NSMutableArray array];
                    for (NSHTTPCookie *c in cookies) {
                        if (sip_domain_matches_list(c.domain, targets)) {
                            [toDelete addObject:c];
                        }
                    }
                    for (NSHTTPCookie *c in toDelete) {
                        dispatch_group_enter(grp);
                        [cookieStore deleteCookie:c completionHandler:^{
                            cookieDeleted += 1;
                            dispatch_group_leave(grp);
                        }];
                    }
                    dispatch_group_leave(grp);
                }
            }];

            // 2. Clear matching localStorage & sessionStorage (e.g. Jike JK_ACCESS_TOKEN)
            NSSet<NSString *> *storageTypes = [NSSet setWithObjects:
                WKWebsiteDataTypeLocalStorage,
                WKWebsiteDataTypeSessionStorage,
                nil];
            dispatch_group_enter(grp);
            [store fetchDataRecordsOfTypes:storageTypes completionHandler:^(NSArray<WKWebsiteDataRecord *> *records) {
                @autoreleasepool {
                    NSMutableArray<WKWebsiteDataRecord *> *matchingRecords = [NSMutableArray array];
                    for (WKWebsiteDataRecord *record in records) {
                        if (sip_domain_matches_list(record.displayName, targets)) {
                            [matchingRecords addObject:record];
                        }
                    }
                    if (matchingRecords.count == 0) {
                        dispatch_group_leave(grp);
                        return;
                    }
                    int count = (int)matchingRecords.count;
                    [store removeDataOfTypes:storageTypes forDataRecords:matchingRecords completionHandler:^{
                        storageDeleted += count;
                        dispatch_group_leave(grp);
                    }];
                }
            }];

            dispatch_group_notify(grp, dispatch_get_global_queue(QOS_CLASS_DEFAULT, 0), ^{
                dispatch_semaphore_signal(sem);
            });
        }
    });

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(3 * NSEC_PER_SEC));
    if (dispatch_semaphore_wait(sem, timeout) != 0) {
        return -1;
    }
    return cookieDeleted + storageDeleted;
}

void sip_free_cstr(char *ptr) {
    if (ptr) {
        free(ptr);
    }
}

@interface SipWkPageFetcher : NSObject <WKNavigationDelegate>
@property (nonatomic, strong) WKWebView *webView;
@property (nonatomic, copy) NSString *jsExpr;
@property (nonatomic, strong) dispatch_semaphore_t sem;
@property (nonatomic, assign) BOOL finished;
@property (nonatomic, assign) NSInteger pollCount;
@property (nonatomic, assign) char *resultCStr;
@property (nonatomic, copy) void (^onCleanup)(void);
@end

@implementation SipWkPageFetcher

- (void)finishWithJSON:(NSString *)jsonStr {
    if (self.finished) return;
    self.finished = YES;
    if (jsonStr && jsonStr.length > 0 && !self.resultCStr) {
        self.resultCStr = strdup([jsonStr UTF8String]);
    }
    self.webView.navigationDelegate = nil;
    [self.webView stopLoading];
    self.webView = nil;
    dispatch_semaphore_signal(self.sem);
    if (self.onCleanup) {
        self.onCleanup();
        self.onCleanup = nil;
    }
}

- (void)schedulePollAfterDelay:(NSTimeInterval)delay {
    if (self.finished) return;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(delay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        if (self.finished || !self.webView) return;
        [self.webView evaluateJavaScript:self.jsExpr completionHandler:^(id val, NSError *err) {
            if (self.finished) return;
            NSString *str = [val isKindOfClass:[NSString class]] ? (NSString *)val : nil;
            BOOL done = NO;
            if (str.length > 0) {
                NSData *data = [str dataUsingEncoding:NSUTF8StringEncoding];
                if (data) {
                    id parsed = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
                    if ([parsed isKindOfClass:[NSDictionary class]]) {
                        NSDictionary *dict = (NSDictionary *)parsed;
                        if ([dict[@"ready"] boolValue] || [dict[@"blocked"] boolValue]) {
                            done = YES;
                        }
                    }
                }
            }
            if (done) {
                [self finishWithJSON:str];
                return;
            }
            self.pollCount += 1;
            if (self.pollCount >= 14) {
                [self finishWithJSON:str ?: @""];
                return;
            }
            [self schedulePollAfterDelay:0.35];
        }];
    });
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (self.finished) return;
    [self schedulePollAfterDelay:0.4];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error && error.code == NSURLErrorCancelled) return;
    [self finishWithJSON:@""];
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (error && error.code == NSURLErrorCancelled) return;
    [self finishWithJSON:@""];
}

@end

char *sip_wk_fetch_page_with_script(
    const char *url_cstr,
    const char *bootstrap_js_cstr,
    const char *js_expr_cstr,
    int timeout_ms
) {
    if (!url_cstr || !js_expr_cstr || url_cstr[0] == '\0' || js_expr_cstr[0] == '\0' || [NSThread isMainThread]) {
        return strdup("");
    }
    NSString *urlStr = [NSString stringWithUTF8String:url_cstr];
    NSString *bootStr = (bootstrap_js_cstr && bootstrap_js_cstr[0] != '\0')
        ? [NSString stringWithUTF8String:bootstrap_js_cstr]
        : nil;
    NSString *jsStr = [NSString stringWithUTF8String:js_expr_cstr];
    NSURL *targetUrl = [NSURL URLWithString:urlStr];
    if (!targetUrl || !jsStr) {
        return strdup("");
    }

    int clamped = timeout_ms < 3000 ? 3000 : (timeout_ms > 20000 ? 20000 : timeout_ms);
    dispatch_semaphore_t sem = dispatch_semaphore_create(0);
    __block SipWkPageFetcher *strongFetcher = nil;

    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
            cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
            if (bootStr && bootStr.length > 0) {
                WKUserScript *script = [[WKUserScript alloc]
                    initWithSource:bootStr
                     injectionTime:WKUserScriptInjectionTimeAtDocumentEnd
                  forMainFrameOnly:YES];
                [cfg.userContentController addUserScript:script];
            }
            WKWebView *wv = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 1280, 900) configuration:cfg];
            wv.customUserAgent = @"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";

            SipWkPageFetcher *fetcher = [[SipWkPageFetcher alloc] init];
            fetcher.webView = wv;
            fetcher.jsExpr = jsStr;
            fetcher.sem = sem;
            __block SipWkPageFetcher *holderRef = fetcher;
            fetcher.onCleanup = ^{
                holderRef = nil;
            };
            strongFetcher = fetcher;
            wv.navigationDelegate = fetcher;

            NSMutableURLRequest *req = [NSMutableURLRequest requestWithURL:targetUrl];
            NSString *hostLower = targetUrl.host.lowercaseString ?: @"";
            if ([hostLower containsString:@"zhihu.com"]) {
                [req setValue:@"https://www.zhihu.com/" forHTTPHeaderField:@"Referer"];
            } else if ([hostLower containsString:@"xiaohongshu.com"]) {
                [req setValue:@"https://www.xiaohongshu.com/" forHTTPHeaderField:@"Referer"];
            } else if (hostLower.length > 0) {
                [req setValue:[NSString stringWithFormat:@"https://%@/", hostLower] forHTTPHeaderField:@"Referer"];
            }
            [wv loadRequest:req];
        }
    });

    dispatch_time_t deadline = dispatch_time(DISPATCH_TIME_NOW, (int64_t)clamped * NSEC_PER_MSEC);
    long timedOut = dispatch_semaphore_wait(sem, deadline);

    __block char *outCStr = NULL;
    dispatch_sync(dispatch_get_main_queue(), ^{
        if (strongFetcher) {
            if (timedOut != 0 && !strongFetcher.finished) {
                [strongFetcher finishWithJSON:@""];
            }
            outCStr = strongFetcher.resultCStr;
            strongFetcher.resultCStr = NULL;
            strongFetcher = nil;
        }
    });
    return outCStr ? outCStr : strdup("");
}

char *sip_wk_fetch_page_json(const char *url_cstr, const char *js_expr_cstr, int timeout_ms) {
    return sip_wk_fetch_page_with_script(url_cstr, NULL, js_expr_cstr, timeout_ms);
}

/* ── Native Popup-Capable OAuth Login Window (Google / Apple Sign-In) ────── */

@interface SipNativeLoginController : NSObject <WKUIDelegate, WKNavigationDelegate, NSWindowDelegate>
@property (nonatomic, strong) NSWindow *mainWindow;
@property (nonatomic, strong) WKWebView *mainWebView;
@property (nonatomic, copy) NSString *initialUrlStr;
@property (nonatomic, assign) BOOL observingUrl;
@property (nonatomic, strong) NSMutableArray<NSWindow *> *popupWindows;
@end

static SipNativeLoginController *g_sipLoginController = nil;
static _Atomic int g_sipLoginWindowOpen = 0;
static NSString *g_sipLoginLastError = nil;
static NSString *g_sipLoginCurrentUrl = nil;

static NSObject *sip_login_error_lock(void) {
    static NSObject *lock = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        lock = [[NSObject alloc] init];
    });
    return lock;
}

static void sip_set_native_login_last_error(NSString *msg) {
    @synchronized (sip_login_error_lock()) {
        if (msg && msg.length > 0) {
            g_sipLoginLastError = [msg copy];
        } else {
            g_sipLoginLastError = nil;
        }
    }
}

static void sip_set_native_login_current_url(NSString *url) {
    @synchronized (sip_login_error_lock()) {
        if (url && url.length > 0) {
            g_sipLoginCurrentUrl = [url copy];
        } else {
            g_sipLoginCurrentUrl = nil;
        }
    }
}

static NSString *sip_html_escape(NSString *raw) {
    if (!raw || raw.length == 0) return @"";
    NSMutableString *out = [raw mutableCopy];
    [out replaceOccurrencesOfString:@"&" withString:@"&amp;" options:0 range:NSMakeRange(0, out.length)];
    [out replaceOccurrencesOfString:@"<" withString:@"&lt;" options:0 range:NSMakeRange(0, out.length)];
    [out replaceOccurrencesOfString:@">" withString:@"&gt;" options:0 range:NSMakeRange(0, out.length)];
    [out replaceOccurrencesOfString:@"\"" withString:@"&quot;" options:0 range:NSMakeRange(0, out.length)];
    [out replaceOccurrencesOfString:@"'" withString:@"&#39;" options:0 range:NSMakeRange(0, out.length)];
    return out;
}

static NSString *sip_js_string_literal(NSString *raw) {
    if (!raw) return @"\"\"";
    NSData *data = [NSJSONSerialization dataWithJSONObject:@[raw] options:0 error:nil];
    if (!data) return @"\"\"";
    NSString *arr = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
    if (arr.length >= 2) {
        return [arr substringWithRange:NSMakeRange(1, arr.length - 2)];
    }
    return @"\"\"";
}

@implementation SipNativeLoginController

- (instancetype)init {
    self = [super init];
    if (self) {
        _popupWindows = [NSMutableArray array];
    }
    return self;
}

- (void)closeAllPopups {
    NSArray<NSWindow *> *popups = [self.popupWindows copy];
    [self.popupWindows removeAllObjects];
    for (NSWindow *win in popups) {
        win.delegate = nil;
        if ([win.contentView isKindOfClass:[WKWebView class]]) {
            WKWebView *wv = (WKWebView *)win.contentView;
            wv.UIDelegate = nil;
            [wv stopLoading];
        }
        [win orderOut:nil];
        [win close];
    }
}

- (void)detachMainWebView {
    if (self.mainWebView) {
        if (self.observingUrl) {
            @try {
                [self.mainWebView removeObserver:self forKeyPath:@"URL"];
            } @catch (NSException *__unused ex) {
            }
            self.observingUrl = NO;
        }
        self.mainWebView.UIDelegate = nil;
        self.mainWebView.navigationDelegate = nil;
        [self.mainWebView stopLoading];
        self.mainWebView = nil;
    }
}

- (void)closeAll {
    [self closeAllPopups];
    if (self.mainWindow) {
        NSWindow *win = self.mainWindow;
        self.mainWindow = nil;
        win.delegate = nil;
        [self detachMainWebView];
        [win orderOut:nil];
        [win close];
    } else {
        [self detachMainWebView];
    }
    if (g_sipLoginController == self) {
        g_sipLoginController = nil;
        atomic_store(&g_sipLoginWindowOpen, 0);
        sip_set_native_login_last_error(nil);
        sip_set_native_login_current_url(nil);
    }
}

- (void)showLoadErrorPage:(NSError *)error forWebView:(WKWebView *)webView {
    if (!error || webView != self.mainWebView) return;
    if (error.code == NSURLErrorCancelled) return;
    if ([error.domain isEqualToString:@"WebKitErrorDomain"] && error.code == 102) return;

    NSString *desc = error.localizedDescription ?: @"网络连接已中断";
    sip_set_native_login_last_error(desc);

    NSString *escapedDesc = sip_html_escape(desc);
    NSString *retryJsUrl = sip_js_string_literal(self.initialUrlStr ?: @"");
    NSString *html = [NSString stringWithFormat:
        @"<!doctype html><html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
         "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">"
         "<style>"
         "body{margin:0;padding:40px 28px;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif;"
         "background:#F8F7F4;color:#181715;display:flex;align-items:center;justify-content:center;min-height:100vh;box-sizing:border-box;}"
         "@media(prefers-color-scheme:dark){body{background:#141311;color:#F3F1EC;}.card{background:#1E1D1A;border-color:#2E2C27;}.muted{color:#A8A298;}.err{background:#2C1717;border-color:#5C2828;color:#FCA5A5;}button{background:#F3F1EC;color:#181715;}}"
         ".card{max-width:460px;width:100%%;background:#FFFFFF;border:1px solid #E5E0D6;border-radius:16px;padding:28px;box-sizing:border-box;}"
         "h1{font-size:17px;margin:0 0 10px;font-weight:600;}"
         "p{font-size:13px;line-height:1.6;margin:0 0 14px;}"
         ".muted{color:#666157;}"
         ".err{font-size:12px;line-height:1.5;background:#FEF2F2;border:1px solid #FECACA;color:#991B1B;padding:10px 12px;border-radius:10px;margin:0 0 18px;word-break:break-word;}"
         "button{appearance:none;border:0;border-radius:10px;padding:9px 16px;font-size:13px;font-weight:600;background:#181715;color:#FFFFFF;cursor:pointer;}"
         "button:active{opacity:0.75;}"
         "</style></head><body><div class=\"card\">"
         "<h1>登录页面加载受阻</h1>"
         "<p class=\"muted\">此登录窗口仅跟随系统代理或 TUN 模式（不读取 Sip 独立代理或浏览器扩展）。请确认系统代理已开启并允许访问目标站点后再重试。</p>"
         "<div class=\"err\">%@</div>"
         "<p class=\"muted\">也可以回到 Sip 弹窗，点击「改用浏览器凭证」直接粘贴已在浏览器登录的凭证。</p>"
         "<button type=\"button\" onclick=\"var u=%@;if(u){location.href=u;}\">重新加载</button>"
         "</div></body></html>",
        escapedDesc,
        retryJsUrl
    ];
    [webView loadHTMLString:html baseURL:nil];
}

- (void)observeValueForKeyPath:(NSString *)keyPath
                      ofObject:(id)object
                        change:(NSDictionary<NSKeyValueChangeKey,id> *)change
                       context:(void *)context {
    if (object == self.mainWebView && [keyPath isEqualToString:@"URL"]) {
        NSString *urlStr = self.mainWebView.URL.absoluteString ?: @"";
        if ([urlStr hasPrefix:@"http://"] || [urlStr hasPrefix:@"https://"]) {
            sip_set_native_login_current_url(urlStr);
        }
        return;
    }
    [super observeValueForKeyPath:keyPath ofObject:object change:change context:context];
}

- (void)webView:(WKWebView *)webView didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (webView != self.mainWebView) return;
    NSString *urlStr = webView.URL.absoluteString ?: @"";
    if ([urlStr hasPrefix:@"http://"] || [urlStr hasPrefix:@"https://"]) {
        sip_set_native_login_current_url(urlStr);
        sip_set_native_login_last_error(nil);
    }
}

- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
    if (webView != self.mainWebView) return;
    NSString *urlStr = webView.URL.absoluteString ?: @"";
    if ([urlStr hasPrefix:@"http://"] || [urlStr hasPrefix:@"https://"]) {
        sip_set_native_login_current_url(urlStr);
    }
}

- (void)webView:(WKWebView *)webView didFinishNavigation:(WKNavigation *)navigation {
    if (webView != self.mainWebView) return;
    NSString *urlStr = webView.URL.absoluteString ?: @"";
    if ([urlStr hasPrefix:@"http://"] || [urlStr hasPrefix:@"https://"]) {
        sip_set_native_login_current_url(urlStr);
        sip_set_native_login_last_error(nil);
    }
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self showLoadErrorPage:error forWebView:webView];
}

- (void)webView:(WKWebView *)webView didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    [self showLoadErrorPage:error forWebView:webView];
}

- (WKWebView *)webView:(WKWebView *)webView
createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
           forNavigationAction:(WKNavigationAction *)navigationAction
                windowFeatures:(WKWindowFeatures *)windowFeatures {
    CGFloat w = windowFeatures.width ? [windowFeatures.width doubleValue] : 520.0;
    CGFloat h = windowFeatures.height ? [windowFeatures.height doubleValue] : 660.0;
    if (w < 420.0 || w > 960.0) w = 520.0;
    if (h < 500.0 || h > 900.0) h = 660.0;

    configuration.preferences.javaScriptCanOpenWindowsAutomatically = YES;
    WKWebView *popupWebView = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, w, h) configuration:configuration];
    popupWebView.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    popupWebView.customUserAgent = webView.customUserAgent;
    popupWebView.UIDelegate = self;

    NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable;
    NSWindow *popupWin = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, w, h)
                                                     styleMask:style
                                                       backing:NSBackingStoreBuffered
                                                         defer:NO];
    popupWin.title = @"第三方账号授权登录";
    popupWin.releasedWhenClosed = NO;
    popupWin.delegate = self;
    popupWin.contentView = popupWebView;
    [popupWin center];
    [self.popupWindows addObject:popupWin];
    [popupWin makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];

    return popupWebView;
}

- (void)webViewDidClose:(WKWebView *)webView {
    NSWindow *found = nil;
    for (NSWindow *win in self.popupWindows) {
        if (win.contentView == webView) {
            found = win;
            break;
        }
    }
    if (found) {
        [self.popupWindows removeObject:found];
        found.delegate = nil;
        webView.UIDelegate = nil;
        [found orderOut:nil];
        [found close];
        if (self.mainWindow) {
            [self.mainWindow makeKeyAndOrderFront:nil];
        }
        return;
    }
    if (webView == self.mainWebView) {
        [self closeAll];
    }
}

- (void)windowWillClose:(NSNotification *)notification {
    NSWindow *closing = notification.object;
    if (closing == self.mainWindow) {
        self.mainWindow = nil;
        [self closeAllPopups];
        [self detachMainWebView];
        if (g_sipLoginController == self) {
            g_sipLoginController = nil;
            atomic_store(&g_sipLoginWindowOpen, 0);
            sip_set_native_login_current_url(nil);
        }
    } else if ([self.popupWindows containsObject:closing]) {
        [self.popupWindows removeObject:closing];
        closing.delegate = nil;
        if ([closing.contentView isKindOfClass:[WKWebView class]]) {
            WKWebView *wv = (WKWebView *)closing.contentView;
            wv.UIDelegate = nil;
            [wv stopLoading];
        }
        if (self.mainWindow) {
            [self.mainWindow makeKeyAndOrderFront:nil];
        }
    }
}

@end

int sip_open_native_login_window(const char *url_cstr, const char *title_cstr) {
    if (!url_cstr || url_cstr[0] == '\0') {
        return 0;
    }
    NSString *urlStr = [NSString stringWithUTF8String:url_cstr];
    NSString *titleStr = (title_cstr && title_cstr[0] != '\0')
        ? [NSString stringWithUTF8String:title_cstr]
        : @"登录账号";
    NSURL *targetUrl = [NSURL URLWithString:urlStr];
    if (!targetUrl) {
        return 0;
    }

    sip_set_native_login_last_error(nil);
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            if (g_sipLoginController) {
                [g_sipLoginController closeAll];
            }
            SipNativeLoginController *ctrl = [[SipNativeLoginController alloc] init];
            ctrl.initialUrlStr = urlStr;
            g_sipLoginController = ctrl;

            WKWebViewConfiguration *cfg = [[WKWebViewConfiguration alloc] init];
            cfg.websiteDataStore = [WKWebsiteDataStore defaultDataStore];
            cfg.preferences.javaScriptCanOpenWindowsAutomatically = YES;

            // -- 登录后继续浏览画板。其余平台保留原窗口尺寸。 --
            BOOL pinterest = [targetUrl.host.lowercaseString isEqualToString:@"www.pinterest.com"];
            NSRect frame = NSMakeRect(0, 0, pinterest ? 1080 : 640, 680);
            WKWebView *wv = [[WKWebView alloc] initWithFrame:frame configuration:cfg];
            wv.allowsBackForwardNavigationGestures = pinterest;
            wv.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
            wv.customUserAgent = @"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15";
            wv.UIDelegate = ctrl;
            wv.navigationDelegate = ctrl;
            [wv addObserver:ctrl forKeyPath:@"URL" options:NSKeyValueObservingOptionNew context:NULL];
            ctrl.observingUrl = YES;

            NSWindowStyleMask style = NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable;
            NSWindow *win = [[NSWindow alloc] initWithContentRect:frame
                                                        styleMask:style
                                                          backing:NSBackingStoreBuffered
                                                            defer:NO];
            win.title = titleStr;
            win.releasedWhenClosed = NO;
            win.delegate = ctrl;
            win.contentView = wv;
            [win center];

            ctrl.mainWindow = win;
            ctrl.mainWebView = wv;
            sip_set_native_login_current_url(urlStr);
            atomic_store(&g_sipLoginWindowOpen, 1);

            [wv loadRequest:[NSURLRequest requestWithURL:targetUrl]];
            [win makeKeyAndOrderFront:nil];
            [NSApp activateIgnoringOtherApps:YES];
        }
    });
    return 1;
}

int sip_native_login_window_is_open(void) {
    return atomic_load(&g_sipLoginWindowOpen);
}

char *sip_native_login_last_error(void) {
    @synchronized (sip_login_error_lock()) {
        if (g_sipLoginLastError && g_sipLoginLastError.length > 0) {
            return strdup([g_sipLoginLastError UTF8String]);
        }
    }
    return strdup("");
}

char *sip_native_login_current_url(void) {
    @synchronized (sip_login_error_lock()) {
        if (g_sipLoginCurrentUrl && g_sipLoginCurrentUrl.length > 0) {
            return strdup([g_sipLoginCurrentUrl UTF8String]);
        }
    }
    return strdup("");
}

void sip_close_native_login_window(void) {
    atomic_store(&g_sipLoginWindowOpen, 0);
    sip_set_native_login_last_error(nil);
    sip_set_native_login_current_url(nil);
    dispatch_async(dispatch_get_main_queue(), ^{
        @autoreleasepool {
            if (g_sipLoginController) {
                [g_sipLoginController closeAll];
            }
        }
    });
}

int sip_trash_file_at_path(const char *path_cstr) {
    if (!path_cstr || !path_cstr[0]) return 0;
    @autoreleasepool {
        NSString *path = [NSString stringWithUTF8String:path_cstr];
        if (!path || path.length == 0) return 0;
        NSURL *url = [NSURL fileURLWithPath:path];
        NSError *err = nil;
        BOOL ok = [[NSFileManager defaultManager] trashItemAtURL:url resultingItemURL:nil error:&err];
        return ok ? 1 : 0;
    }
}
