/**
 * [INPUT]: AVFoundation 读取麦克风授权。AppKit 通知桌面前后台切换。
 * [OUTPUT]: sip_authorize_microphone 标记首次请求并等待授权。sip_microphone_foreground 只读前台状态。
 * [POS]: 桌面语音输入由阻塞线程发起。音频线程不直接调用 AppKit。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <AppKit/AppKit.h>
#import <AVFoundation/AVFoundation.h>
#include <stdatomic.h>

static atomic_bool foreground = false;

static void update_foreground(void) {
    atomic_store(&foreground, NSApp.isActive && !NSApp.isHidden && NSApp.keyWindow != nil);
}

bool sip_microphone_foreground(void) {
    return atomic_load(&foreground);
}

bool sip_authorize_microphone(bool *prompted) {
    @autoreleasepool {
        if ([NSThread isMainThread]) return false;
        NSString *usage = [NSBundle.mainBundle objectForInfoDictionaryKey:@"NSMicrophoneUsageDescription"];
        if (!usage.length) return false;
        AVAuthorizationStatus status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        if (status == AVAuthorizationStatusNotDetermined) {
            *prompted = true;
            dispatch_semaphore_t done = dispatch_semaphore_create(0);
            [AVCaptureDevice requestAccessForMediaType:AVMediaTypeAudio completionHandler:^(BOOL granted) {
                dispatch_semaphore_signal(done);
            }];
            if (dispatch_semaphore_wait(done, dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC))) return false;
            status = [AVCaptureDevice authorizationStatusForMediaType:AVMediaTypeAudio];
        }
        if (status != AVAuthorizationStatusAuthorized) return false;

        // 只安装一组通知。授权面板退出时，主窗口在下一次主队列调度恢复焦点。
        dispatch_sync(dispatch_get_main_queue(), ^{
            static dispatch_once_t once;
            dispatch_once(&once, ^{
                for (NSString *name in @[NSApplicationDidBecomeActiveNotification, NSApplicationDidResignActiveNotification,
                                         NSApplicationDidHideNotification, NSApplicationDidUnhideNotification,
                                         NSWindowDidBecomeKeyNotification, NSWindowDidResignKeyNotification]) {
                    [NSNotificationCenter.defaultCenter addObserverForName:name object:nil queue:NSOperationQueue.mainQueue
                                                                usingBlock:^(NSNotification *notification) {
                        update_foreground();
                    }];
                }
            });
            update_foreground();
        });
        return true;
    }
}
