/**
 * [INPUT]: SafariServices 的原生扩展请求。
 * [OUTPUT]: 结束未使用的原生消息通道。
 * [POS]: 网页翻译和剪藏均由后台脚本请求本机 Sip。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import SafariServices

class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        context.completeRequest(returningItems: [], completionHandler: nil)
    }
}
