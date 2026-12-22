#!/usr/bin/env python3
"""
[INPUT]: 同次 NSH 打包生成的 Linux AppImage、tar.gz 与候选版本。
[OUTPUT]: 验证无 FUSE 启动的实际程序、应用清单、TSX 包及两项本机握手。等应用和解压进程依次退出。
[POS]: build-linux.yml 在上传独立 AppImage 产物前调用。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import hashlib
import json
import os
import signal
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
from contextlib import suppress
from pathlib import Path
from urllib.parse import urlsplit

APP_ID = "ai.qiaomu.sip"
PROGRAM = "Sip"
MANIFEST = Path("nsh/app.json")
BUNDLE = Path("nsh/bundle.nshc")


def digest(stream):
    result = hashlib.sha256()
    for chunk in iter(lambda: stream.read(1024 * 1024), b""):
        result.update(chunk)
    return result.hexdigest()


def expected_payload(archive, version):
    with tarfile.open(archive, "r:gz") as package:
        payload = {}
        for relative in (Path(PROGRAM), MANIFEST, BUNDLE):
            entry = package.getmember(f"{PROGRAM}/{relative.as_posix()}")
            if not entry.isfile() or entry.size == 0:
                raise ValueError(f"tar.gz 缺少实际文件：{relative}")
            if relative == Path(PROGRAM) and not entry.mode & 0o111:
                raise ValueError("tar.gz 内的 Sip 不可执行")
            with package.extractfile(entry) as stream:
                payload[relative] = digest(stream)
        with package.extractfile(f"{PROGRAM}/{MANIFEST}") as stream:
            meta = json.load(stream)
    if meta.get("id") != APP_ID or meta.get("version") != version:
        raise ValueError("tar.gz 的应用标识或版本不符")
    return payload


def running_program(launcher_pid):
    queue = [launcher_pid]
    while queue:
        pid = queue.pop()
        process = Path(f"/proc/{pid}")
        executable = process / "exe"
        try:
            path = Path(os.readlink(executable))
            if path.name == PROGRAM and path.parent.parts[-3:] == ("usr", "lib", APP_ID):
                return pid, executable, path.parent
            queue.extend(int(child) for child in (process / f"task/{pid}/children").read_text().split())
        except FileNotFoundError:
            continue
    return None


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def verify_handshakes(info):
    url = urlsplit(info["url"])
    if (url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port
            or url.path != "/mcp" or url.username or url.password or url.query or url.fragment):
        raise ValueError("运行中的 MCP 地址不是本机回环地址")

    client = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    for api in ("clip", "x-bookmarks"):
        request = urllib.request.Request(
            f"http://127.0.0.1:{url.port}/api/{api}/handshake",
            headers={"Authorization": info["authorization"]},
        )
        with client.open(request, timeout=10) as response:
            if not json.load(response).get("ok"):
                raise ValueError(f"{api} 握手失败")
        print(f"{api} OK")


def verify(image, archive, version):
    expected = expected_payload(archive, version)
    with tempfile.TemporaryDirectory(prefix="sip-appimage-") as temp:
        probe = Path(temp)
        sip_data = probe / "sip-data"
        env = {
            **os.environ,
            "GSK_RENDERER": "cairo",
            "TMPDIR": str(probe),
            "SIP_DATA_DIR": str(sip_data),
            "SUBCAST_DATA_DIR": str(probe / "subcast-data"),
            "SIP_USE_KEYCHAIN": "false",
            "XDG_DATA_HOME": str(probe / "xdg-data"),
            "XDG_CACHE_HOME": str(probe / "xdg-cache"),
            "XDG_CONFIG_HOME": str(probe / "xdg-config"),
        }
        config = sip_data / "mcp-server.json"
        app = subprocess.Popen(
            [image.resolve(), "--appimage-extract-and-run"],
            cwd=probe, env=env, start_new_session=True,
        )
        runner = None
        try:
            deadline = time.monotonic() + 90
            while app.poll() is None and time.monotonic() < deadline:
                runner = running_program(app.pid)
                if runner:
                    with suppress(FileNotFoundError, json.JSONDecodeError):
                        info = json.loads(config.read_bytes())
                        break
                time.sleep(0.25)
            else:
                raise RuntimeError(f"AppImage 未完成启动（退出状态 {app.poll()}）")

            _, executable, app_dir = runner
            for relative, sha256 in expected.items():
                actual = executable if relative == Path(PROGRAM) else app_dir / relative
                with actual.open("rb") as stream:
                    if digest(stream) != sha256:
                        raise ValueError(f"AppImage 实际运行的文件与 tar.gz 不符：{relative}")
            print(f"运行中的 Sip {version} 程序、应用清单和 TSX 包均与 tar.gz 一致")
            verify_handshakes(info)
            time.sleep(3)
            if app.poll() is not None or not executable.exists():
                raise RuntimeError("AppImage 在握手后退出")
        finally:
            # 先让 Sip 退出。AppImage 启动器等它写完后再清理提取目录。
            # 一起终止会让 Python 在 Sip 退出刷盘时删除同一个目录。
            if app.poll() is None:
                with suppress(ProcessLookupError):
                    if runner and os.getpgid(runner[0]) == app.pid:
                        os.kill(runner[0], signal.SIGTERM)
                    else:
                        os.killpg(app.pid, signal.SIGTERM)
            try:
                app.wait(timeout=10)
            except subprocess.TimeoutExpired:
                with suppress(ProcessLookupError):
                    os.killpg(app.pid, signal.SIGKILL)
                app.wait(timeout=5)
            # 失败路径下启动器可先退出，不能让孙进程在临时目录继续写入。
            with suppress(ProcessLookupError):
                os.killpg(app.pid, signal.SIGKILL)


if __name__ == "__main__":
    image, archive, version = sys.argv[1:]
    verify(Path(image), Path(archive), version)
