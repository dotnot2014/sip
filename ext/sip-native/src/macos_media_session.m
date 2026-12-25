/**
 * [INPUT]: macOS AppKit / Foundation ProcessInfo activity tokens and MediaPlayer MPNowPlayingInfoCenter.
 * [OUTPUT]: C ABI sip_macos_set_tts_now_playing(state, title_utf8, subtitle_utf8, current_idx, total_count, rate)
 *           for background read-aloud sleep protection and macOS Control Center / Now Playing metadata.
 * [POS]: Native macOS media session bridge compiled via ext/sip-native/build.rs and invoked by book_tools.rs.
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
#import <Foundation/Foundation.h>
#import <MediaPlayer/MediaPlayer.h>

static id<NSObject> gSipTtsActivity = nil;

static void sip_end_tts_activity(void) {
    if (gSipTtsActivity != nil) {
        [[NSProcessInfo processInfo] endActivity:gSipTtsActivity];
        gSipTtsActivity = nil;
    }
}

void sip_macos_set_tts_now_playing(
    int state,
    const char *title_utf8,
    const char *subtitle_utf8,
    int current_idx,
    int total_count,
    double rate
) {
    NSString *title = title_utf8 ? [NSString stringWithUTF8String:title_utf8] : @"";
    NSString *subtitle = subtitle_utf8 ? [NSString stringWithUTF8String:subtitle_utf8] : @"";
    dispatch_async(dispatch_get_main_queue(), ^{
        MPNowPlayingInfoCenter *center = [MPNowPlayingInfoCenter defaultCenter];
        if (state == 0) {
            sip_end_tts_activity();
            center.nowPlayingInfo = nil;
            center.playbackState = MPNowPlayingPlaybackStateStopped;
            return;
        }
        if (state == 1) {
            if (gSipTtsActivity == nil) {
                gSipTtsActivity = [[NSProcessInfo processInfo]
                    beginActivityWithOptions:(NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical)
                                      reason:@"Sip read-aloud playback"];
            }
        } else {
            sip_end_tts_activity();
        }
        NSMutableDictionary *info = [NSMutableDictionary dictionary];
        info[MPMediaItemPropertyTitle] = title.length > 0 ? title : @"Sip · 细品";
        if (subtitle.length > 0) {
            info[MPMediaItemPropertyArtist] = subtitle;
        }
        info[MPNowPlayingInfoPropertyPlaybackRate] = (state == 1) ? @(rate > 0.0 ? rate : 1.0) : @(0.0);
        if (total_count > 0) {
            info[MPMediaItemPropertyPlaybackDuration] = @(total_count);
            info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = @(current_idx >= 0 ? current_idx : 0);
        }
        center.nowPlayingInfo = info;
        center.playbackState = (state == 1) ? MPNowPlayingPlaybackStatePlaying : MPNowPlayingPlaybackStatePaused;
    });
}
