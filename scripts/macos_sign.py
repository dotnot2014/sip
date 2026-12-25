#!/usr/bin/env python3
"""
[INPUT]: NSH 生成的 Sip.app、内嵌的 sip-cli 和可选的 Developer ID。
[OUTPUT]: 写入四语麦克风用途说明。只为主程序签入音频输入权限。
[POS]: 本机安装和双架构发版共用签名顺序。公证缓存复用同一校验。
[PROTOCOL]: Update this header on change, then check AGENTS.md
"""
import argparse
from pathlib import Path
import plistlib
import subprocess
import tempfile

from release_api import require

USAGE = "NSMicrophoneUsageDescription"
AUDIO_INPUT = "com.apple.security.device.audio-input"
DESCRIPTIONS = {
    "zh-CN": "Sip 使用麦克风将你说的话转成助理对话草稿，也用于录制跟读练习。",
    "zh-TW": "Sip 使用麥克風將你說的話轉成助理對話草稿，也用於錄製跟讀練習。",
    "en": "Sip uses the microphone to turn your speech into a draft message for the assistant and record pronunciation practice.",
    "ja": "Sip は、アシスタントへのメッセージを音声で下書きしたり、音読練習を録音したりするためにマイクを使用します。",
}


def usage_files(app):
    contents = app / "Contents"
    yield contents / "Info.plist", DESCRIPTIONS["en"]
    for locale, value in DESCRIPTIONS.items():
        yield contents / "Resources" / f"{locale}.lproj" / "InfoPlist.strings", value


def entitlements(target):
    data = subprocess.check_output(["codesign", "-d", "--xml", "--entitlements", "-", target],
                                   stderr=subprocess.PIPE)
    return plistlib.loads(data) if data else {}


def verify_app(app):
    subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
    for path, expected in usage_files(app):
        require(plistlib.loads(path.read_bytes()).get(USAGE) == expected, f"麦克风用途说明不符：{path}")
    require(entitlements(app).get(AUDIO_INPUT) is True, "Sip.app 缺少麦克风权限")
    require(AUDIO_INPUT not in entitlements(app / "Contents/MacOS/sip-cli"), "sip-cli 不应申请麦克风权限")


def sign_app(app, identity):
    # 先写用途说明。保留 NSH 的其他字段和本地化资源。
    for path, value in usage_files(app):
        path.parent.mkdir(parents=True, exist_ok=True)
        fields = {}
        if path.is_file():
            fields = plistlib.loads(subprocess.check_output(["plutil", "-convert", "xml1", "-o", "-", path]))
        fields[USAGE] = value
        path.write_bytes(plistlib.dumps(fields))

    # 从内到外签名。仅发布证书启用 Hardened Runtime 和时间戳。
    command = ["codesign", "--force", "--sign", identity or "-"]
    if identity:
        command.extend(["--options", "runtime", "--timestamp"])
    subprocess.run([*command, app / "Contents/MacOS/sip-cli"], check=True)
    with tempfile.TemporaryDirectory() as tmp:
        permissions = Path(tmp) / "Sip.entitlements"
        permissions.write_bytes(plistlib.dumps({AUDIO_INPUT: True}))
        subprocess.run([*command, "--entitlements", permissions, app], check=True)
    verify_app(app)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("sign", "verify"))
    parser.add_argument("app", type=Path)
    parser.add_argument("--identity", default="")
    args = parser.parse_args()
    if args.action == "sign":
        sign_app(args.app, args.identity)
    else:
        verify_app(args.app)
