"""
[INPUT]: 环境变量 SIP_EXT_EVIDENCE_MODE / SIP_EXT_FAST_EVIDE / Playwright Page 与 Locator。
[OUTPUT]: 提供 failure-only 按需截屏补丁、快速模式判断和动态代理 Chromium 复用池（PooledBrowser）。
[POS]: 浏览器 E2E 测试加速共用底座，保持各测试脚本独立 CLI 100% 兼容。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from urllib.parse import urlsplit

from playwright.sync_api import Locator, Page


_PATCHED = False


def is_fast_mode() -> bool:
    return os.environ.get("SIP_EXT_FAST_EVIDE") == "1" or os.environ.get("SIP_EXT_FAST_E2E") == "1"


def evidence_enabled() -> bool:
    return os.environ.get("SIP_EXT_EVIDENCE_MODE", "full") != "failure-only"


def _is_failure_shot(kwargs: dict, args: tuple) -> bool:
    path = kwargs.get("path") if "path" in kwargs else (args[0] if args else None)
    if path is None:
        return False
    return "failure" in Path(str(path)).name.lower()


def install_fast_screenshot_patch() -> None:
    """When SIP_EXT_EVIDENCE_MODE=failure-only, skip routine PNG captures while preserving failure.png."""
    global _PATCHED
    if _PATCHED or evidence_enabled():
        return
    _PATCHED = True
    orig_page_shot = Page.screenshot
    orig_locator_shot = Locator.screenshot

    def patched_page_shot(self, *args, **kwargs):
        if _is_failure_shot(kwargs, args):
            return orig_page_shot(self, *args, **kwargs)
        return b""

    def patched_locator_shot(self, *args, **kwargs):
        if _is_failure_shot(kwargs, args):
            return orig_locator_shot(self, *args, **kwargs)
        return b""

    Page.screenshot = patched_page_shot
    Locator.screenshot = patched_locator_shot


class DynamicProxy:
    """Forwards proxy requests to whichever local fixture server the active test registers."""

    def __init__(self) -> None:
        self.target_port: int | None = None
        proxy = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *_args):
                pass

            def do_CONNECT(self):
                self.send_response(403)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def _forward(self):
                port = proxy.target_port
                if not port:
                    self.send_response(502)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                parsed = urlsplit(self.path)
                path = parsed.path + (f"?{parsed.query}" if parsed.query else "")
                if not parsed.scheme:
                    path = self.path
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length else b""
                headers = {
                    k: v
                    for k, v in self.headers.items()
                    if k.lower() not in {"proxy-connection", "connection", "transfer-encoding"}
                }
                headers["Connection"] = "close"
                conn = HTTPConnection("127.0.0.1", port, timeout=15)
                try:
                    conn.request(self.command, path, body=body or None, headers=headers)
                    resp = conn.getresponse()
                    data = resp.read()
                    self.send_response(resp.status, resp.reason)
                    for k, v in resp.getheaders():
                        if k.lower() in {"transfer-encoding", "connection", "content-length"}:
                            continue
                        self.send_header(k, v)
                    self.send_header("Content-Length", str(len(data)))
                    self.send_header("Connection", "close")
                    self.end_headers()
                    if data:
                        self.wfile.write(data)
                finally:
                    conn.close()

            do_GET = _forward
            do_POST = _forward
            do_OPTIONS = _forward
            do_PUT = _forward
            do_DELETE = _forward

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self._server.server_port}"
        self._thread = Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()

    def set_target(self, target_origin: str) -> None:
        self.target_port = urlsplit(target_origin).port

    def close(self) -> None:
        self._server.shutdown()
        self._thread.join(timeout=2)


class PooledBrowser:
    """Reuses a single Chromium persistent context across multiple extension tests on one worker."""

    def __init__(self, pw, extension: Path, locale: str = "en-US") -> None:
        self.extension = extension.resolve()
        self.proxy = DynamicProxy()
        self._profile = TemporaryDirectory(prefix="sip-e2e-pool-")
        self.context = pw.chromium.launch_persistent_context(
            self._profile.name,
            channel="chromium",
            headless=True,
            locale=locale,
            viewport={"width": 1240, "height": 840},
            ignore_default_args=["--disable-extensions"],
            args=[
                f"--disable-extensions-except={self.extension}",
                f"--load-extension={self.extension}",
                f"--proxy-server={self.proxy.origin}",
                "--proxy-bypass-list=<-loopback>",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-quic",
                "--disable-sync",
                "--no-first-run",
                "--enable-caret-browsing",
                "--use-fake-device-for-media-stream",
            ],
        )
        self.context.set_default_timeout(7000)
        self.worker = (
            self.context.service_workers[0]
            if self.context.service_workers
            else self.context.wait_for_event("serviceworker")
        )

    def reset_for_test(self, viewport: dict | None = None) -> Page:
        for extra in list(self.context.pages[1:]):
            try:
                extra.close()
            except Exception:
                pass
        page = self.context.pages[0] if self.context.pages else self.context.new_page()
        page.unroute_all(behavior="ignoreErrors")
        page.goto("about:blank")
        page.emulate_media(color_scheme="light", reduced_motion="no-preference")
        if viewport:
            page.set_viewport_size(viewport)
        self.worker.evaluate(
            "async () => { await chrome.storage.local.clear(); if (chrome.storage.session) await chrome.storage.session.clear(); }"
        )
        return page

    def close(self) -> None:
        try:
            self.context.close()
        finally:
            self.proxy.close()
            self._profile.cleanup()
