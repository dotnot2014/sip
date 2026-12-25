/**
 * [INPUT]: SafariServices 提供启用状态。NSWorkspace 查找已安装的 Sip。
 * [OUTPUT]: 向引导页回传可用动作。用户点击后打开扩展设置、桌面端或下载页。
 * [POS]: Safari 宿主只做首次连接引导。网页由扩展与 Sip 通信。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Cocoa
import SafariServices
import WebKit

class ViewController: NSViewController, WKNavigationDelegate, WKScriptMessageHandler {
    @IBOutlet var webView: WKWebView!
    private let extensionID = "ai.qiaomu.sip.browser.Extension"
    private let appID = "ai.qiaomu.sip"
    private var loaded = false
    private var refreshID = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        webView.navigationDelegate = self
        webView.configuration.userContentController.add(self, name: "controller")
        NotificationCenter.default.addObserver(self, selector: #selector(refresh), name: NSApplication.didBecomeActiveNotification, object: nil)
        if let url = Bundle.main.url(forResource: "Main", withExtension: "html"),
           let resources = Bundle.main.resourceURL {
            webView.loadFileURL(url, allowingReadAccessTo: resources)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        refresh()
    }

    @objc private func refresh() {
        guard loaded else { return }
        refreshID += 1
        let current = refreshID
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: extensionID) { [weak self] state, _ in
            DispatchQueue.main.async {
                guard let self = self, self.refreshID == current else { return }
                let enabled = state.map { $0.isEnabled ? "true" : "false" } ?? "null"
                let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: self.appID) != nil
                self.webView.evaluateJavaScript("show(\(enabled), \(installed))")
            }
        }
    }

    private func failed() {
        DispatchQueue.main.async { [weak self] in self?.webView.evaluateJavaScript("showFailure()") }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, let command = message.body as? String else { return }
        switch command {
        case "settings":
            SFSafariApplication.showPreferencesForExtension(withIdentifier: extensionID) { [weak self] error in
                if error != nil { self?.failed() }
            }
        case "desktop":
            if let app = NSWorkspace.shared.urlForApplication(withBundleIdentifier: appID) {
                NSWorkspace.shared.openApplication(at: app, configuration: .init()) { [weak self] _, error in
                    if error != nil { self?.failed() }
                }
            } else if let url = URL(string: "https://sip.qiaomu.ai/download/") {
                if !NSWorkspace.shared.open(url) { failed() }
            }
        default: break
        }
    }
}
