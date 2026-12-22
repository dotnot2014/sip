"""
[INPUT]: GitHub CLI、已登录的 Sip 仓库及只读 API 路径。
[OUTPUT]: 核对 AppImage 大小及校验文件内容。仓库地址、只读命令的有限重试、下载文件的大小和清单内容验真。
[POS]: 桌面构建与官网同步共用。构建、提交、上传不能进入重试循环。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import json
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "joeseesun/sip"
DESKTOP_ARCHIVES = {"win": "windows-x86_64.zip", "linux": "linux-x86_64.tar.gz"}


def appimage_names(version):
    image = f"Sip-{version}-linux-x86_64.AppImage"
    return image, image + ".sha256"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_github(request):
    # 只重试幂等读取。提交、推送和构建失败时保留原始错误。
    for delay in (1, 2, 4, None):
        try:
            return request()
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as exc:
            message = (exc.stderr or b"").decode(errors="replace").strip()
            transient = isinstance(exc, subprocess.TimeoutExpired) or re.search(
                r"\bEOF\b|timed out|timeout|connection (?:reset|refused)|temporary failure|SSL_ERROR_SYSCALL|"
                r"HTTP (?:408|429|50[0234])\b", message, re.I)
            if delay is None or not transient:
                if message:
                    print(message, file=sys.stderr)
                raise
            print(f"读取 GitHub 失败，{delay} 秒后重试。", file=sys.stderr, flush=True)
            time.sleep(delay)


def github(path):
    command = ("gh", "api", "repos/" + REPO + "/" + path)
    return json.loads(read_github(lambda: subprocess.check_output(
        command, cwd=ROOT, stderr=subprocess.PIPE, timeout=30)))


def verify_live(mode, channel, repo, desktop, folder=None, require_appimage=False):
    """线上验真与发布命令分离。网络波动只重试当前文件的读取。"""
    from concurrent.futures import ThreadPoolExecutor
    import urllib.error
    import urllib.request
    out = folder or ROOT / ".nsh/release-out"
    prefix = f"https://github.com/{repo}/releases/"
    current = prefix + ("download/beta/" if channel == "1" else "latest/download/")
    manifest = json.loads((out / "latest.json").read_bytes())
    checks = {current + name: None for name in ("latest.json", "latest.json.sig")}

    def add(item):
        if isinstance(item, dict) and item.get("url"):
            require(item["url"].startswith(prefix), "清单内的下载仓库不符")
            checks[item["url"]] = item.get("size")

    add(manifest.get("package"))
    for item in (manifest.get("platforms") or {}).values():
        add(item)
        for delta in item.get("deltas") or []:
            add(delta)
    for item in (manifest.get("notesUrls") or manifest.get("localizedNotes") or {}).values():
        add(item)
    release = prefix + f"download/v{manifest['version']}/"
    if mode == "app" and channel == "0":
        for arch in ("arm64", "x86_64"):
            checks[current + f"Sip-macos-{arch}.dmg"] = None
            checks[release + f"Sip-{manifest['version']}-macos-{arch}.dmg"] = None
    if desktop:
        for suffix in DESKTOP_ARCHIVES.values():
            for ext in ("", ".sha256"):
                checks[release + f"Sip-{manifest['version']}-{suffix}{ext}"] = None

    appimage, checksum = appimage_names(manifest["version"])
    if mode == "app" and channel == "0" and desktop:
        # 续传旧草稿时没有 AppImage。新发版明确要求两件都在。
        names = (appimage, checksum)
        if require_appimage or any((out / name).exists() for name in names):
            for name in names:
                require((out / name).is_file() and not (out / name).is_symlink(),
                        f"本机缺少 {name}")
                checks[release + name] = None

    def verify(url):
        name = url.rsplit("/", 1)[-1]
        path = out / name
        small = name in ("latest.json", "latest.json.sig", checksum)
        expected = checks[url]
        if path.is_file():
            size = path.stat().st_size
            require(expected in (None, size), f"{name} 本机文件大小与清单不符")
            expected = size
        require(expected, f"{name} 缺少预期大小")
        request = urllib.request.Request(url, method="GET" if small else "HEAD",
                                         headers={"User-Agent": "sip-release-verify/1.0"})
        for delay in (1, 2, 4, None):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    require(response.status == 200, f"{url} HTTP {response.status}")
                    if small:
                        require(response.read(expected + 1) == path.read_bytes(), f"{name} 线上内容不符")
                    else:
                        require(response.getheader("Content-Length") == str(expected), f"{name} 线上大小不符")
                print(f"    ✓ 200 OK ({expected} B) {url}")
                return
            except (TimeoutError, ConnectionError, urllib.error.URLError) as exc:
                if delay is None or (isinstance(exc, urllib.error.HTTPError) and exc.code not in
                                     (404, 408, 429, 500, 502, 503, 504)):
                    raise
                time.sleep(delay)

    with ThreadPoolExecutor(max_workers=8) as pool:
        list(pool.map(verify, checks))


if __name__ == "__main__":
    args = sys.argv[1:]
    require_appimage = args[-1:] == ["--require-appimage"]
    verify_live(*(args[:-1] if require_appimage else args), require_appimage=require_appimage)
