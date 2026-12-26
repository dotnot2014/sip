/**
 * [INPUT]: Safari MV2 构建目录。使用 macOS 15.4 以上的 WKWebExtension。
 * [OUTPUT]: 验证 WebKit 能加载真实后台脚本并回复设置请求。
 * [POS]: 在临时副本中加入探针。使用独立的非持久上下文，不访问 Safari 用户资料。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>

static WKWebExtensionController *controller;
static WKWebExtensionContext *context;
static WKWebView *probe;
static NSURL *folder;

static void finish(BOOL passed, id detail) {
    if (folder) [[NSFileManager defaultManager] removeItemAtURL:folder error:nil];
    NSLog(@"%@ Safari 后台通信 %@", passed ? @"PASS" : @"FAIL", detail);
    exit(passed ? 0 : 1);
}

static void checkReply(void) {
    [probe evaluateJavaScript:@"document.title" completionHandler:^(id result, NSError *error) {
        if (error || context.errors.count) finish(NO, error ?: context.errors);
        if ([result isEqual:@"PASS"]) finish(YES, @"SIP_GET_SETTINGS");
        if ([result isEqual:@"FAIL"]) finish(NO, @"未收到设置对象");
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 100 * NSEC_PER_MSEC), dispatch_get_main_queue(), ^{
            checkReply();
        });
    }];
}

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
        [WKWebExtensionMatchPattern registerCustomURLScheme:@"safari-web-extension"];
        NSFileManager *files = NSFileManager.defaultManager;
        NSURL *source = [NSURL fileURLWithPath:@(argv[1]) isDirectory:YES];
        NSURL *temp = [files.temporaryDirectory URLByAppendingPathComponent:NSUUID.UUID.UUIDString isDirectory:YES];
        NSError *err = nil;
        if (![files copyItemAtURL:source toURL:temp error:&err]) finish(NO, err);
        folder = temp;
        // -- 保留后台和清单原字节。只在临时目录加一个请求页。 --
        NSString *html = @"<!doctype html><meta charset='utf-8'><script src='probe.js'></script>";
        NSString *js = @"browser.runtime.sendMessage({type:'SIP_GET_SETTINGS'}).then(r=>{"
            "document.title=r&&typeof r==='object'&&typeof r.translateEngine==='string'?'PASS':'FAIL';"
            "},()=>{document.title='FAIL'});";
        if (![html writeToURL:[temp URLByAppendingPathComponent:@"probe.html"] atomically:YES encoding:NSUTF8StringEncoding error:&err]
            || ![js writeToURL:[temp URLByAppendingPathComponent:@"probe.js"] atomically:YES encoding:NSUTF8StringEncoding error:&err]) {
            finish(NO, err);
        }
        controller = [[WKWebExtensionController alloc] initWithConfiguration:WKWebExtensionControllerConfiguration.nonPersistentConfiguration];
        [WKWebExtension extensionWithResourceBaseURL:temp completionHandler:^(WKWebExtension *extension, NSError *error) {
            if (!extension || extension.errors.count) finish(NO, error ?: extension.errors);
            context = [[WKWebExtensionContext alloc] initForExtension:extension];
            context.baseURL = [NSURL URLWithString:@"safari-web-extension://sip-test/"];
            NSMutableDictionary *grants = [NSMutableDictionary dictionary];
            for (NSString *permission in extension.requestedPermissions) grants[permission] = NSDate.distantFuture;
            context.grantedPermissions = grants;
            NSError *failure = nil;
            if (![controller loadExtensionContext:context error:&failure]) finish(NO, failure);
            [context loadBackgroundContentWithCompletionHandler:^(NSError *failure) {
                if (failure || context.errors.count) finish(NO, failure ?: context.errors);
                probe = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 376, 480) configuration:context.webViewConfiguration];
                [probe loadRequest:[NSURLRequest requestWithURL:[context.baseURL URLByAppendingPathComponent:@"probe.html"]]];
                checkReply();
            }];
        }];
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 10 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
            finish(NO, @"超时");
        });
        [NSApp run];
    }
    return 1;
}
