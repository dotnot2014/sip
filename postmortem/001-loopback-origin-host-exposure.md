# PM-001: 本地回环 HTTP 服务缺少 Origin / Host / Sec-Fetch-Site 守卫

- **严重级别**：P0（安全）
- **借鉴来源**：Alma `postmortem/448`
- **涉及模块**：`ext/sip-native/src/mcp_http.rs`、`ext/sip-native/src/mcp_server.rs`、`ext/sip-native/src/book_server.rs`

## 现象与风险

Sip 的两个本地 HTTP 服务（`41937` MCP/剪藏/扩展桥接与动态端口 `BookAssetServer`）只绑定 `127.0.0.1`（及 `[::1]`）：

1. `book_server.rs` 在响应头中硬编码了 `Access-Control-Allow-Origin: *`，本机浏览器中打开的任何网页都可读取或探测本机资源端口。
2. `mcp_http.rs` 的 `allowed_cors_origin` 对非允许来源仍回退为 `"http://127.0.0.1"`，且未校验 `Host`（DNS Rebinding）、未阻止其他本地端口预览页跨端口访问、也未在路由层面阻止浏览器扩展来源调用 `/mcp`。
3. 缺少 `Sec-Fetch-Site: cross-site` 拦截，无 `Origin` 的跨站表单/图片探测请求仍可能触达服务。

## 修复

新增统一守卫模块 `ext/sip-native/src/origin_guard.rs` 与声明式用例表 `ext/sip-native/src/origin_guard_cases.json`：

- **Host 校验**：只允许 `127.0.0.1`、`localhost`、`::1`，若带端口且监听端口已知，必须严格一致。
- **Origin 校验**：仅精确反射同源 `http://127.0.0.1:{port}` / `localhost:{port}` / `[::1]:{port}`；扩展来源（`chrome-extension://`、`safari-web-extension://`、`moz-extension://`）仅允许访问 `McpBridge` 的 `/health`、`/api/ext/*`、`/api/clip/*`、`/api/x-bookmarks/*`，**严禁访问 `/mcp` 和 `BookAssets`**；`Origin: null` 与其他本地端口一律 `403`。
- **Sec-Fetch-Site 校验**：无 `Origin` 但 `Sec-Fetch-Site: cross-site` 的请求一律 `403`（仅放行 `BookAssets` 上的 `GET /yt-embed` `navigate`）。
- **默认无通配 CORS**：无 `Origin` 的 CLI、`curl`、原生 `<Image>`、`AVPlayer` 正常放行，但**绝不输出 `Access-Control-Allow-Origin: *`**。

## 教训

- 只监听 `127.0.0.1` 只能挡住外部主机，挡不住本机浏览器里的恶意网页。
- 所有新增本地 HTTP 端口必须接入 `origin_guard::check_loopback_request` 并补充用例到 `origin_guard_cases.json`。
