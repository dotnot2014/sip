/**
 * [INPUT]: 已安装的 vite 8.x 与可选 --port 参数。
 * [OUTPUT]: 启动 Sip 扩展 UI HMR 工作台（默认 http://127.0.0.1:5179/workbench/index.html）。
 * [POS]: 零构建、~50ms 热更新的样式与交互调试入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXT_ROOT = resolve(__dirname, "..");

let port = 5179;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  if (argv[i] === "--port" && argv[i + 1]) {
    port = Number(argv[++i]);
  }
}

const server = await createServer({
  configFile: false,
  root: EXT_ROOT,
  publicDir: resolve(EXT_ROOT, "public"),
  server: {
    host: "127.0.0.1",
    port,
    strictPort: false,
  },
});

await server.listen();
const address = server.httpServer?.address();
const actualPort = typeof address === "object" && address ? address.port : port;
console.log(`[workbench] HMR ready → http://127.0.0.1:${actualPort}/workbench/index.html`);
console.log(`[workbench] direct pages → /workbench/popup.html · /workbench/options.html`);

const shutdown = async () => {
  await server.close();
  process.exit(0);
};
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
