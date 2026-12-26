// [INPUT]: app_icons.rs 提供内置 PNG 字节或空缓冲。
// [OUTPUT]: sip_set_dock_icon 在主线程恢复或切换运行图标。
// [POS]: 只改本进程的 Dock 图标。应用包保持签名状态。
// [PROTOCOL]: Update this header on change, then check AGENTS.md
#import <AppKit/AppKit.h>

void sip_set_dock_icon(const unsigned char *bytes, size_t length) {
    @autoreleasepool {
        NSData *png = length ? [NSData dataWithBytes:bytes length:length] : nil;
        dispatch_async(dispatch_get_main_queue(), ^{
            if (!png) {
                NSApp.applicationIconImage = nil;
                return;
            }
            NSImage *mark = [[NSImage alloc] initWithData:png];
            if (!mark.isValid) return;
            // 与应用包的 824 / 1024 可见宽度一致。
            NSImage *tile = [NSImage imageWithSize:NSMakeSize(1024,1024) flipped:NO
                drawingHandler:^BOOL(NSRect bounds) {
                    [mark drawInRect:NSInsetRect(bounds,100,100)];
                    return YES;
                }];
            NSApp.applicationIconImage = tile;
        });
    }
}
