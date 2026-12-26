#!/usr/bin/env bash
# [INPUT]: release-macos.sh 核对 NSH 版本并选择 Cargo 和 LLVM。check-build-cache.py 统一图标与宿主依赖。读取 nsh.json、Rust 源码和可选的 --verify-symbol 参数。用 macos_sign.py 签名。
# [OUTPUT]: 等 Sip 完全退出（含退出时安装）再覆盖，复验应用和 sip-cli，再启动已安装的 Sip。核对两个目录中最新 runner 后签名。复验两个程序的摘要与麦克风权限，再启动已安装的 Sip。
# [POS]: 默认临时签名。SIP_LOCAL_SIGN_IDENTITY 可沿用已装应用的签名身份。公证与发布由 release.sh 负责。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

VERIFY_SYMBOLS=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --verify-symbol)
      if [[ $# -lt 2 || -z "${2:-}" ]]; then
        echo "❌ --verify-symbol 缺少符号名参数" >&2
        exit 1
      fi
      VERIFY_SYMBOLS+=("$2")
      shift 2
      ;;
    -h|--help)
      echo "用法: ./scripts/install-local.sh [--verify-symbol <symbol>]..."
      exit 0
      ;;
    *)
      echo "❌ 未知参数：$1" >&2
      exit 1
      ;;
  esac
done

source "$ROOT_DIR/scripts/release-macos.sh"
sip_use_macos_rust
sip_check_nsh_version
python3 -B scripts/check-build-cache.py seed
echo "▶ 清理可能陈旧的本地 runner 缓存与旧产物..."
rm -f target/runner/nsh-app-*-macos-app
rm -f .nsh/rust-describe/.built/*macos-app*profile-runner*.json
rm -rf .nsh/out/Sip.app

echo "▶ 执行 Release 打包（nsh package --target macos）..."
nsh package --target macos

APP_BUNDLE="$ROOT_DIR/.nsh/out/Sip.app"
PACKAGED_BIN="$APP_BUNDLE/Contents/MacOS/Sip"
if [[ ! -x "$PACKAGED_BIN" ]]; then
  echo "❌ 缺少打包产物：$PACKAGED_BIN" >&2
  exit 1
fi

BUILT_RUNNER=""
shopt -s nullglob
# -- NSH 在两个目录间切换。旧目录存在不代表它提供了本次产物。 --
candidate_runners=(
  "$ROOT_DIR"/target/runner/nsh-app-*-macos-app
  "$ROOT_DIR"/.nsh/rust-describe/target/runner/nsh-app-*-macos-app
)
shopt -u nullglob
for runner in ${candidate_runners[@]+"${candidate_runners[@]}"}; do
  if [[ -z "$BUILT_RUNNER" || "$runner" -nt "$BUILT_RUNNER" ]]; then
    BUILT_RUNNER="$runner"
  fi
done

if [[ -z "$BUILT_RUNNER" || ! -f "$BUILT_RUNNER" ]]; then
  echo "❌ 未找到刚编译出的 macOS runner 二进制，无法校验新鲜度" >&2
  exit 1
fi

RUNNER_SHA="$(shasum -a 256 "$BUILT_RUNNER" | awk '{print $1}')"
PACKAGED_SHA="$(shasum -a 256 "$PACKAGED_BIN" | awk '{print $1}')"
if [[ "$RUNNER_SHA" != "$PACKAGED_SHA" ]]; then
  echo "❌ 二进制校验失败：打包产物与最新编译的 runner SHA-256 不一致！" >&2
  echo "   runner  : $RUNNER_SHA ($BUILT_RUNNER)" >&2
  echo "   packaged: $PACKAGED_SHA ($PACKAGED_BIN)" >&2
  exit 1
fi
echo "✓ 打包二进制 SHA-256 与最新 runner 一致：$PACKAGED_SHA"

if [[ ${#VERIFY_SYMBOLS[@]} -gt 0 ]]; then
  echo "▶ 校验新增原生符号是否已编入产物..."
  BIN_STRINGS="$(strings "$PACKAGED_BIN")"
  for sym in "${VERIFY_SYMBOLS[@]}"; do
    if ! grep -Fq -- "$sym" <<<"$BIN_STRINGS"; then
      echo "❌ 产物中未找到预期原生符号：$sym" >&2
      exit 1
    fi
    echo "   ✓ 命中：$sym"
  done
fi

echo "▶ 构建原生 sip-cli（Release）..."
CLI_TARGET_DIR="$ROOT_DIR/ext/sip-cli/target"
cargo build --release --manifest-path "$ROOT_DIR/ext/sip-cli/Cargo.toml" --target-dir "$CLI_TARGET_DIR"
CLI_BUILT="$CLI_TARGET_DIR/release/sip-cli"
if [[ ! -x "$CLI_BUILT" ]]; then
  echo "❌ 缺少 sip-cli 构建产物：$CLI_BUILT" >&2
  exit 1
fi
# -- 内嵌 CLI 后封存资源。签名会改变主程序的哈希。 --
PACKAGED_CLI="$APP_BUNDLE/Contents/MacOS/sip-cli"
cp -f "$CLI_BUILT" "$PACKAGED_CLI"
chmod +x "$PACKAGED_CLI"
python3 -B scripts/macos_sign.py sign "$APP_BUNDLE" --identity "${SIP_LOCAL_SIGN_IDENTITY:-}"
SIGNED_SHA="$(shasum -a 256 "$PACKAGED_BIN" | awk '{print $1}')"
CLI_SHA="$(shasum -a 256 "$PACKAGED_CLI" | awk '{print $1}')"

echo "▶ 本机签名已验证，退出 Sip 并覆盖安装到 /Applications/Sip.app..."
osascript -e 'quit app "Sip"' 2>/dev/null || true
# 等 Sip 完全退出：退出时可能正在执行官方 installOnQuit，等它结束后再覆盖，确保最终是本地构建。
for _ in $(seq 1 120); do
  pgrep -f "/Applications/Sip.app/Contents/MacOS/Sip" >/dev/null 2>&1 || break
  sleep 1
done
sleep 1
rm -rf /Applications/Sip.app
ditto "$APP_BUNDLE" /Applications/Sip.app
python3 -B scripts/macos_sign.py verify /Applications/Sip.app

INSTALLED_BIN="/Applications/Sip.app/Contents/MacOS/Sip"
INSTALLED_SHA="$(shasum -a 256 "$INSTALLED_BIN" | awk '{print $1}')"
if [[ "$INSTALLED_SHA" != "$SIGNED_SHA" ]]; then
  echo "❌ 安装校验失败：/Applications/Sip.app 二进制 SHA-256 与打包产物不一致！" >&2
  exit 1
fi
INSTALLED_CLI="/Applications/Sip.app/Contents/MacOS/sip-cli"
INSTALLED_CLI_SHA="$(shasum -a 256 "$INSTALLED_CLI" | awk '{print $1}')"
if [[ "$INSTALLED_CLI_SHA" != "$CLI_SHA" ]]; then
  echo "❌ 安装校验失败：/Applications/Sip.app/Contents/MacOS/sip-cli SHA-256 与构建产物不一致！" >&2
  exit 1
fi

mkdir -p "$HOME/.local/bin"
ln -sf "$INSTALLED_CLI" "$HOME/.local/bin/sip"

/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/Sip.app
open /Applications/Sip.app
echo "✓ 已安装并启动最新 /Applications/Sip.app（SHA-256: ${INSTALLED_SHA}）"
echo "✓ 已安装 sip CLI：$(readlink "$HOME/.local/bin/sip") -> $HOME/.local/bin/sip（SHA-256: ${INSTALLED_CLI_SHA}）"
