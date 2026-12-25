/**
 * [INPUT]: Cocoa 的最后一个窗口关闭事件。
 * [OUTPUT]: 退出 Safari 扩展引导窗口。
 * [POS]: 引导程序的生命周期独立于 Sip 和 Safari。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Cocoa

@main
class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}
