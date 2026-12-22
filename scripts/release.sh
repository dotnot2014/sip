#!/usr/bin/env bash
# [INPUT]: NSH、gh、desktop_release.py、release_transfer.py、notarized_cache.py、manifest-cache.mjs、本机签名与 Apple 公证凭证。
# [OUTPUT]: 清单可附英文、繁体中文和日文说明。全平台正式发布包含已验证的 AppImage。SIP_RELEASE_APP_VERSION 指定 MCP 和 CLI 包版本。builds signed NSH OTA hot-update packages (.nshpkg) or full notarized macOS releases (.tar.gz + zstd binary diff patches + notarized DMG installer), writes signed latest.json + latest.json.sig, and publishes to GitHub Releases (joeseesun/sip)
# [POS]: 并行构建三端。预备只保存通过验证的包。正式发布复核产物后同步官网和 README。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail
# 先解析整份脚本，再执行长时间构建。防止 Bash 在等待中途读到被更新的后半段。
{

export PATH="$HOME/.local/bin:$PATH"
export RUSTUP_TOOLCHAIN="${RUSTUP_TOOLCHAIN:-1.99.1}"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

KEY_DIR="${SIP_KEY_DIR:-$HOME/.config/sip-release-keys}"
REPO="${SIP_GH_REPO:-joeseesun/sip}"
ARCHIVE_DIR="$KEY_DIR/archives"
OUT_DIR="$ROOT_DIR/.nsh/release-out"

MODE="${1:-}"
DRY_RUN="0"
PREPARE="0"
RESUME_DRAFT=""
DESKTOP_OPTION=()
DESKTOP_PID=""
MAC_WORKERS=()
START_TIME=$SECONDS
BETA_CHANNEL="0"
FORCE_OTA="0"
DESKTOP_SOURCE=""
TARGET_ARGS=()
NOTES_EN="${SIP_NOTES_EN:-}"
NOTES_ZHTW="${SIP_NOTES_ZH_TW:-}"
NOTES_JA="${SIP_NOTES_JA:-}"
POSITIONAL=()

shift || true
while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run)
      DRY_RUN="1"
      shift
      ;;
    --prepare)
      PREPARE="1"
      shift
      ;;
    --resume-draft)
      RESUME_DRAFT="${2:?缺少草稿编号}"
      shift 2
      ;;
    --beta)
      BETA_CHANNEL="1"
      shift
      ;;
    --force-ota)
      FORCE_OTA="1"
      shift
      ;;
    --notes-en)
      NOTES_EN="${2:-}"
      shift 2
      ;;
    --notes-ja)
      NOTES_JA="${2:?缺少日文更新说明}"
      shift 2
      ;;
    --notes-zh-tw)
      NOTES_ZHTW="${2:-}"
      shift 2
      ;;
    --*) echo "未知参数 $1，已停止发布。" >&2; exit 1 ;;
    *)
      POSITIONAL+=("$1")
      shift
      ;;
  esac
done

usage() {
  cat <<'EOF'
Sip · 细品 双轨增量发布脚本 (GitHub Releases: joeseesun/sip)

用法:
  1. 仅更新 TSX / 界面 / 交互（秒级几百 KB 增量热更新，无需重新打包原生 App）:
     ./scripts/release.sh ota "优化侧栏样式与修复 AI Markdown 渲染" [--notes-en "Polish sidebar & Markdown"] [--beta] [--dry-run]

  2. 更新 Rust 原生代码或 NSH Runtime（自动对比上版本生成 zstd 差分补丁 + 全量包 + OTA 包）:
     ./scripts/release.sh app 0.4.1 "新增本地推荐引擎与原生毛玻璃升级" [--notes-en "New local recommender"] [--beta] [--dry-run]

可选项:
  --beta               发布至抢先体验（Beta）频道（tag: beta，不影响稳定版 latest）
  --notes-en <text>    附加英文更新说明（或传入文件路径），供英文界面用户自动匹配显示
  --notes-ja <text>    附加日文更新说明（或传入文件路径）
  --notes-zh-tw <text> 附加繁体中文更新说明（或传入文件路径）
  --force-ota          强制跳过 OTA 原生改动护栏检查（仅在确认改动不影响已发布原生壳时使用）
  --dry-run            本地演练打包与生成清单，不修改 nsh.json 也不上传 GitHub
  --resume-draft <id>  复验未公开的原草稿，只补传缺失文件，核验通过后正式公开
  --prepare            为远端 main 的干净提交构建三端候选包并公证，不改版本、不创建标签或 Release

SIP_WAIT_FOR_DESKTOP=1  正式完整发布时并行构建三端。SIP_PARALLEL_DESKTOP=0 保留先发 Mac 的流程。
SIP_NATIVE_PROFILE=nsh 使用 NSH 原生默认编译参数。SIP_REUSE_NOTARIZED=0 强制重新公证。
SIP_GITHUB_COPIES=0 关闭全平台发布时的云端草稿补齐（SIP_WAIT_FOR_DESKTOP=1 时默认开启）。
SIP_UPLOAD_CONCURRENCY=4 调整本机并发上传数（CI 默认 6）。

密钥目录: ~/.config/sip-release-keys/ (root.secret / release.secret / release.cert / update.secret)
EOF
}

if [[ "$MODE" != "ota" && "$MODE" != "app" ]]; then
  usage
  exit 1
fi

elapsed() {
  echo "==> [累计 $((SECONDS - START_TIME)) 秒] $1"
}

if [[ "$PREPARE" == 1 ]]; then
  if [[ "$MODE" != app || "$BETA_CHANNEL" != 0 || "$DRY_RUN" != 0 || "$REPO" != joeseesun/sip ||
        "${SIP_SKIP_NOTARIZE:-0}" != 0 || "${SIP_PARALLEL_DESKTOP:-1}" != 1 ]]; then
    echo "--prepare 仅用于全平台正式版候选包，不能与演练、Beta 或跳过公证混用。" >&2
    exit 1
  fi
  DRY_RUN=1
  SIP_WAIT_FOR_DESKTOP=1
  DESKTOP_OPTION=(--prepare)
fi

if [[ "$MODE" == app ]]; then
  case "${SIP_NATIVE_PROFILE:-parallel}" in
    parallel)
      export CARGO_PROFILE_RUNNER_LTO=off CARGO_PROFILE_RUNNER_CODEGEN_UNITS=16
      # 使用所选工具链的 Cargo，避免 PATH 中其他同名程序改写 NSH 的 target 路径。
      if command -v rustup >/dev/null && TOOLCHAIN_CARGO="$(rustup which cargo 2>/dev/null)"; then
        export PATH="${TOOLCHAIN_CARGO%/*}:$PATH"
      fi
      ;;
    nsh) ;;
    *) echo "SIP_NATIVE_PROFILE 仅支持 parallel 或 nsh。" >&2; exit 1 ;;
  esac
fi

for f in "$KEY_DIR/release.secret" "$KEY_DIR/release.cert" "$KEY_DIR/update.secret"; do
  if [[ ! -f "$f" ]]; then
    echo "❌ 缺少签名文件：$f" >&2
    exit 1
  fi
done
# 校验本机 nsh 与 ext/sip-native/Cargo.toml 中 nsh-core 的主次版本一致，防止本机与 CI 漂移
NSH_CLI_VER="$(nsh --version 2>/dev/null | awk '{print $2}' || true)"
NSH_CORE_VER="$(sed -nE 's/^nsh-core[[:space:]]*=[[:space:]]*"([^"]+)".*/\1/p' ext/sip-native/Cargo.toml | head -n 1)"
NSH_CLI_MM="$(echo "$NSH_CLI_VER" | awk -F. '{print $1"."$2}')"
NSH_CORE_MM="$(echo "$NSH_CORE_VER" | awk -F. '{print $1"."$2}')"
if [[ -z "$NSH_CLI_VER" || -z "$NSH_CORE_VER" ]]; then
  echo "⚠️ 无法解析 nsh($NSH_CLI_VER) 或 nsh-core($NSH_CORE_VER) 版本，跳过版本一致性检查。" >&2
elif [[ "$NSH_CLI_MM" != "$NSH_CORE_MM" ]]; then
  echo "❌ NSH 版本不一致：本机 nsh=$NSH_CLI_VER，ext/sip-native/Cargo.toml nsh-core=$NSH_CORE_VER" >&2
  echo "   请先执行 nsh upgrade，同步更新 ext/sip-native/Cargo.toml 中的 nsh-core，清理 .nsh/**/Cargo.lock 后运行 nsh update。" >&2
  exit 1
fi

read_json_field() {
  python3 -c "import json; d=json.load(open('nsh.json')); print(d.get('$1',''))"
}

CUR_VER="$(read_json_field version)"
CUR_BUILD="$(read_json_field build)"

if [[ "$MODE" == "ota" ]]; then
  NOTES="${POSITIONAL[0]:-增量热更新}"
  NEW_VER="$CUR_VER"
  NEW_BUILD="$((CUR_BUILD + 1))"
  if [[ "$BETA_CHANNEL" == "1" ]]; then
    TAG="beta"
  else
    TAG="v${NEW_VER}-ota.${NEW_BUILD}"
  fi
else
  NEW_VER="${POSITIONAL[0]:-}"
  NOTES="${POSITIONAL[1]:-新版本发布}"
  if [[ -z "$NEW_VER" ]]; then
    echo "❌ app 模式必须提供新版本号，例如：./scripts/release.sh app 0.4.1 \"更新说明\"" >&2
    exit 1
  fi
  NEW_BUILD="$((CUR_BUILD + 1))"
  if [[ "$BETA_CHANNEL" == "1" ]]; then
    TAG="beta"
  else
    TAG="v${NEW_VER}"
  fi
fi

if [[ "$MODE" == "ota" && "$FORCE_OTA" != "1" ]]; then
  # Guardrail: prevent accidental OTA release when native Rust, book-engine, icons, or nsh.json config changed since last app tag.
  LAST_APP_TAG="$(git tag --list 'v*' --sort=-v:refname | grep -Ev '(-ota\.|-beta)' | head -n 1 || true)"
  if [[ -n "$LAST_APP_TAG" ]]; then
    NATIVE_DIFF="$(git diff --name-only "$LAST_APP_TAG"..HEAD -- ext/ book-engine/ assets/app-icon.png assets/AppIcon.icon 2>/dev/null || true)"
    NSH_JSON_NON_VER_CHANGED="$(python3 - "$LAST_APP_TAG" <<'PY'
import json, subprocess, sys
tag = sys.argv[1]
try:
    old_raw = subprocess.check_output(["git", "show", f"{tag}:nsh.json"], text=True, stderr=subprocess.DEVNULL)
    old = json.loads(old_raw)
    with open("nsh.json", "r", encoding="utf-8") as f:
        cur = json.load(f)
    for d in (old, cur):
        d.pop("version", None)
        d.pop("build", None)
    print("1" if old != cur else "0")
except Exception:
    print("0")
PY
)"
    if [[ -n "$NATIVE_DIFF" || "$NSH_JSON_NON_VER_CHANGED" == "1" ]]; then
      echo "❌ OTA 护栏拦截：自上次完整发版 ($LAST_APP_TAG) 以来检测到原生层或 nsh.json 配置变更：" >&2
      if [[ -n "$NATIVE_DIFF" ]]; then
        printf '%s\n' "$NATIVE_DIFF" | sed 's/^/   - /' >&2
      fi
      if [[ "$NSH_JSON_NON_VER_CHANGED" == "1" ]]; then
        echo "   - nsh.json（非 version/build 字段已变更，如 updater/channels/window/dependencies）" >&2
      fi
      echo "   请改用完整应用发版：./scripts/release.sh app <新版本号> \"更新说明\"" >&2
      echo "   （如确认上述改动完全不影响已安装原生壳，可显式加 --force-ota 跳过此检查）" >&2
      exit 1
    fi
  fi
fi
# 同一版本的中断续跑保留构建号。
if [[ "$MODE" == "app" && "$CUR_VER" == "$NEW_VER" && -n "$CUR_BUILD" ]]; then
  NEW_BUILD="$CUR_BUILD"
fi

build_release() {
if [[ "$MODE" == app && ( "$DRY_RUN" == 0 || "$PREPARE" == 1 ) && "$BETA_CHANNEL" == 0 &&
      "$REPO" == joeseesun/sip && "${SIP_WAIT_FOR_DESKTOP:-0}" == 1 &&
      "${SIP_PARALLEL_DESKTOP:-1}" == 1 ]]; then
  DESKTOP_SOURCE="$(git rev-parse HEAD)"
  REMOTE_TAG="$(git ls-remote --tags origin "refs/tags/$TAG")"
  if [[ -n "$REMOTE_TAG" ]] || git rev-parse --verify --quiet "refs/tags/$TAG" >/dev/null; then
    echo "版本标签 $TAG 已存在。请核对现有发行版，不要重复打包。" >&2
    exit 1
  fi
  if [[ "$PREPARE" == 0 && "$(git branch --show-current)" != main ]] || ! git diff --quiet --cached; then
    echo "请在 main 上完成暂存区提交，再开始全平台发布。" >&2
    exit 1
  fi
  if [[ "$PREPARE" == 1 && -n "$(git status --porcelain -- nsh.json)" ]]; then
    echo "预备候选包要求 nsh.json 与 main 一致。" >&2
    exit 1
  fi
  python3 -B scripts/desktop_release.py prepare "$DESKTOP_SOURCE" "$NEW_VER+$NEW_BUILD"
fi

mkdir -p "$ARCHIVE_DIR"
rm -rf "$OUT_DIR"
mkdir -p "$OUT_DIR"
echo "==> 准备发布 [$MODE]：version=$NEW_VER build=$NEW_BUILD tag=$TAG beta=$BETA_CHANNEL (dry_run=$DRY_RUN)"

MANIFEST_ENTRY="$ROOT_DIR"
MANIFEST_TMP="$(mktemp -d "$ROOT_DIR/.nsh/manifest.XXXXXXXX")"
cleanup_release() {
  local pid
  if [[ -n "$DESKTOP_PID" ]]; then
    kill "$DESKTOP_PID" 2>/dev/null || true
    wait "$DESKTOP_PID" 2>/dev/null || true
  fi
  for pid in ${MAC_WORKERS[@]+"${MAC_WORKERS[@]}"}; do
    wait "$pid" 2>/dev/null || true
  done
  rm -rf "$MANIFEST_TMP"
  if [[ "$MANIFEST_ENTRY" != "$ROOT_DIR" && -n "$MANIFEST_ENTRY" ]]; then
    rm -f "$MANIFEST_ENTRY/nsh.json" "$MANIFEST_ENTRY/App.tsx"
    rmdir "$MANIFEST_ENTRY"
  fi
}
trap cleanup_release EXIT
if [[ "$DRY_RUN" == "1" ]]; then
  MANIFEST_ENTRY="$(mktemp -d)"
  cp "$ROOT_DIR/App.tsx" "$MANIFEST_ENTRY/App.tsx"
fi
# 与 Windows、Linux 共用版本写入逻辑。演练只写临时目录。
export SIP_RELEASE_APP_VERSION="$NEW_VER"
python3 -B scripts/desktop_release.py stamp "$NEW_VER" "$NEW_BUILD" "$MANIFEST_ENTRY/nsh.json"

write_notes_arg() {
  local val="$1"
  local dest="$2"
  if [[ -f "$val" ]]; then
    cp "$val" "$dest"
  else
    printf "%s\n" "$val" > "$dest"
  fi
}

NOTES_FILE="$OUT_DIR/CHANGES.md"
write_notes_arg "$NOTES" "$NOTES_FILE"
if grep -Fq '<!-- sip:desktop-bundled -->' "$NOTES_FILE"; then
  echo "更新说明不能包含脚本保留的桌面包标记。" >&2
  exit 1
fi

NOTES_EN_FILE=""
if [[ -n "$NOTES_EN" ]]; then
  NOTES_EN_FILE="$OUT_DIR/CHANGES.en.md"
  write_notes_arg "$NOTES_EN" "$NOTES_EN_FILE"
fi

NOTES_ZHTW_FILE=""
if [[ -n "$NOTES_ZHTW" ]]; then
  NOTES_ZHTW_FILE="$OUT_DIR/CHANGES.zh-TW.md"
  write_notes_arg "$NOTES_ZHTW" "$NOTES_ZHTW_FILE"
fi

NOTES_JA_FILE=""
if [[ -n "$NOTES_JA" ]]; then
  NOTES_JA_FILE="$OUT_DIR/CHANGES.ja.md"
  write_notes_arg "$NOTES_JA" "$NOTES_JA_FILE"
fi

SIGN_ID="${SIP_SIGN_IDENTITY:-}"
if [[ -z "$SIGN_ID" ]]; then
  SIGN_ID="$(security find-identity -v -p codesigning 2>/dev/null | sed -n 's/.*"\(Developer ID Application: [^"]*\)".*/\1/p' | head -n 1 || true)"
fi
NOTARY_PROFILE="${NOTARY_PROFILE:-notary}"
SIP_SKIP_NOTARIZE="${SIP_SKIP_NOTARIZE:-0}"

notarize() {
  # Capture output first to avoid SIGPIPE exit 141 under pipefail when grep exits early.
  local out sub_id
  out=$(xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" --wait 2>&1) || true
  printf '%s\n' "$out" >&2
  if ! grep -q "status: Accepted" <<<"$out"; then
    sub_id=$(printf '%s\n' "$out" | awk '/id:/ {print $2; exit}')
    if [[ -n "$sub_id" ]]; then
      xcrun notarytool log "$sub_id" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    fi
    return 1
  fi
}

BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
PKG_FILE="$OUT_DIR/ai.qiaomu.sip-${NEW_BUILD}.nshpkg"

if [[ "$MODE" == app ]]; then
  SIP_MACOS_ARCHES="${SIP_MACOS_ARCHES:-arm64 x86_64}"
  PKG_SIGN_ARGS=()
  DO_NOTARIZE="0"
  if [[ -n "$SIGN_ID" ]]; then
    echo "    ↳ 使用签名身份：$SIGN_ID"
    PKG_SIGN_ARGS+=(--sign "$SIGN_ID")
  elif [[ "$SIP_SKIP_NOTARIZE" != "1" ]]; then
    echo "❌ 公开发版未检测到 Developer ID Application 证书（可用 SIP_SKIP_NOTARIZE=1 显式跳过调试）" >&2
    exit 1
  else
    echo "    ↳ 未检测到 Developer ID 证书，使用 Ad-hoc 签名"
  fi
  if [[ "$SIP_SKIP_NOTARIZE" != "1" ]]; then
    if ! xcrun notarytool history --keychain-profile "$NOTARY_PROFILE" >/dev/null 2>&1; then
      echo "❌ Apple 公证 profile '$NOTARY_PROFILE' 不可用，拒绝发版" >&2
      exit 1
    fi
    DO_NOTARIZE="1"
  fi

  if [[ ( "$DRY_RUN" == 0 || "$PREPARE" == 1 ) && "$REPO" == "joeseesun/sip" ]]; then
    if [[ "$DO_NOTARIZE" != 1 || " $SIP_MACOS_ARCHES " != *" arm64 "* || " $SIP_MACOS_ARCHES " != *" x86_64 "* ]]; then
      echo "官网正式安装包需要双架构和 Apple 公证。单架构调试请使用 --dry-run。" >&2
      exit 1
    fi
  fi
  if [[ -n "$DESKTOP_SOURCE" ]]; then
    python3 -B scripts/desktop_release.py start "$DESKTOP_SOURCE" "$NEW_VER+$NEW_BUILD" ${DESKTOP_OPTION[@]+"${DESKTOP_OPTION[@]}"}
    python3 -B scripts/desktop_release.py collect "$DESKTOP_SOURCE" "$NEW_VER+$NEW_BUILD" ${DESKTOP_OPTION[@]+"${DESKTOP_OPTION[@]}"} &
    DESKTOP_PID=$!
    elapsed "已启动两端验包，与 Mac 构建并行"
  fi
fi

echo "==> 1/3 构建并签名 TSX 增量热更新包 (.nshpkg，剥离 source map 以缩小体积)..."
nsh publish \
  --key "$KEY_DIR/release.secret" \
  --cert "$KEY_DIR/release.cert" \
  --app-version "$NEW_VER" \
  --build "$NEW_BUILD" \
  --source-map file \
  -o "$PKG_FILE"

MANIFEST_ARGS=(
  --entry "$MANIFEST_ENTRY"
  --package "$PKG_FILE"
  --key "$KEY_DIR/update.secret"
  --notes "$NOTES_FILE"
  --base-url "$BASE_URL"
  -o "$MANIFEST_TMP"
)
if [[ -n "$NOTES_EN_FILE" ]]; then
  MANIFEST_ARGS+=(--notes "en=$NOTES_EN_FILE")
fi
if [[ -n "$NOTES_ZHTW_FILE" ]]; then
  MANIFEST_ARGS+=(--notes "zh-TW=$NOTES_ZHTW_FILE")
fi
if [[ -n "$NOTES_JA_FILE" ]]; then
  MANIFEST_ARGS+=(--notes "ja=$NOTES_JA_FILE")
fi
# NSH 共用构建目录。签名后，各架构只读写各自的应用和归档。
finish_macos_arch() {
  local arch="$1" TAR_FILE="$2"
  local ARCH_OUT="$ROOT_DIR/.nsh/out-$arch"
  local APP_BUNDLE="$ARCH_OUT/Sip.app"
  local APP_ZIP DMG_STAGE STAGE_KB DMG_MB
  local DMG_VER_FILE="$OUT_DIR/Sip-${NEW_VER}-macos-${arch}.dmg"
  local DMG_LATEST_FILE="$OUT_DIR/Sip-macos-${arch}.dmg"
  local -a cache_args=("$arch" "$APP_BUNDLE" "$TAR_FILE" "$DMG_VER_FILE")
  if [[ "$DO_NOTARIZE" == 1 && "${SIP_REUSE_NOTARIZED:-1}" == 1 ]] &&
     python3 -B scripts/notarized_cache.py restore "${cache_args[@]}"; then
    cp "$DMG_VER_FILE" "$DMG_LATEST_FILE"
    elapsed "[$arch] 复验应用、镜像和公证票据通过，复用已公证产物"
    return
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    echo "    ↳ [arch=$arch] 提交 Apple 公证 Sip.app 并装订 (profile=$NOTARY_PROFILE)..."
    APP_ZIP="$(mktemp -d)/Sip-${arch}.zip"
    ditto -c -k --keepParent "$APP_BUNDLE" "$APP_ZIP"
    if ! notarize "$APP_ZIP"; then
      rm -f "$APP_ZIP"
      rmdir "$(dirname "$APP_ZIP")"
      return 1
    fi
    rm -rf "$(dirname "$APP_ZIP")"
    xcrun stapler staple "$APP_BUNDLE"
    xcrun stapler validate "$APP_BUNDLE"
    spctl -a -t exec -vv "$APP_BUNDLE" 2>&1
  fi

  local TAR_PID=""
  make_tar_archive() {
    if command -v pigz >/dev/null 2>&1; then
      COPYFILE_DISABLE=1 tar -I pigz -cf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app
    else
      COPYFILE_DISABLE=1 tar -czf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app
    fi
    mv "$TAR_FILE.part" "$TAR_FILE"
    elapsed "[$arch] 应用归档就绪"
  }
  wait_tar_archive() {
    if [[ -n "$TAR_PID" ]]; then
      local rc=0
      wait "$TAR_PID" || rc=$?
      TAR_PID=""
      return "$rc"
    fi
  }
  rm -f "$TAR_FILE.part"
  make_tar_archive &
  TAR_PID=$!

  DMG_STAGE="$OUT_DIR/dmg-stage-${arch}"
  rm -rf "$DMG_STAGE"
  mkdir -p "$DMG_STAGE"
  if ! (
    set -euo pipefail
    cp -R "$APP_BUNDLE" "$DMG_STAGE/Sip.app"
    ln -s /Applications "$DMG_STAGE/Applications"
    # APFS 自动估算在大应用上会低估镜像容量。为文件系统和签名预留空间。
    STAGE_KB="$(du -sk "$DMG_STAGE" | awk '{print $1}')"
    DMG_MB="$((STAGE_KB / 1024 + 128))"
    hdiutil create -size "${DMG_MB}m" -fs HFS+ -volname "Sip" -srcfolder "$DMG_STAGE" -ov -format ULFO "$DMG_VER_FILE" >/dev/null
    rm -rf "$DMG_STAGE"
    if [[ -n "$SIGN_ID" ]]; then
      codesign --force --sign "$SIGN_ID" --timestamp "$DMG_VER_FILE"
    fi
    if [[ "$DO_NOTARIZE" == "1" ]]; then
      echo "    ↳ [arch=$arch] 提交 Apple 公证 DMG 并装订..."
      notarize "$DMG_VER_FILE"
      xcrun stapler staple "$DMG_VER_FILE"
      xcrun stapler validate "$DMG_VER_FILE"
      spctl -a -t open --context context:primary-signature -v "$DMG_VER_FILE" 2>&1
    fi
  ); then
    rm -rf "$DMG_STAGE"
    wait_tar_archive || true
    rm -f "$TAR_FILE.part"
    return 1
  fi
  if ! wait_tar_archive; then
    rm -f "$TAR_FILE.part"
    return 1
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    python3 -B scripts/notarized_cache.py save "${cache_args[@]}"
  fi
  cp "$DMG_VER_FILE" "$DMG_LATEST_FILE"
  elapsed "[$arch] 制镜与验证完成"
}

finish_macos_packages() {
  local i failed=0
  # 所有任务通过后才移交清单。
  for i in "${!MAC_WORKERS[@]}"; do
    if ! wait "${MAC_WORKERS[$i]}"; then
      echo "❌ [arch=${MAC_ARCHES[$i]}] 公证或打包失败" >&2
      failed=1
    fi
  done
  MAC_WORKERS=()
  if [[ "$failed" == 0 && " $SIP_MACOS_ARCHES " == *" arm64 "* ]]; then
    rm -rf "$ROOT_DIR/.nsh/out/Sip.app"
    mkdir -p "$ROOT_DIR/.nsh/out"
    cp -R "$ROOT_DIR/.nsh/out-arm64/Sip.app" "$ROOT_DIR/.nsh/out/Sip.app"
  fi
  return "$failed"
}

ARCHIVES=()
if [[ "$MODE" == "app" ]]; then
  echo "==> 2/3 打包 macOS 双架构原生应用与 DMG 安装镜像..."
  MAC_ARCHES=()
  for arch in $SIP_MACOS_ARCHES; do
    if [[ " ${MAC_ARCHES[*]-} " == *" $arch "* ]]; then
      echo "重复的 macOS 架构 $arch" >&2
      exit 1
    fi
    case "$arch" in
      arm64)
        tar_arch="aarch64"
        ;;
      x86_64)
        tar_arch="x86_64"
        ;;
      *)
        echo "❌ 不支持的 macOS 架构：$arch（仅支持 arm64 / x86_64）" >&2
        exit 1
        ;;
    esac

    echo "    ↳ [arch=$arch] 编译并打包 Sip.app..."
    ARCH_OUT="$ROOT_DIR/.nsh/out-${arch}"
    rm -rf "$ARCH_OUT"
    mkdir -p "$ARCH_OUT"

    # Guard against stale runner binaries shadowing between ./target and .nsh/rust-describe/target
    case "$arch" in
      arm64)
        DESCRIBE_RUNNER_DIR="$ROOT_DIR/.nsh/rust-describe/target/runner"
        STALE_RUNNER_DIR="$ROOT_DIR/target/runner"
        ;;
      x86_64)
        DESCRIBE_RUNNER_DIR="$ROOT_DIR/.nsh/rust-describe/target/x86_64-apple-darwin/runner"
        STALE_RUNNER_DIR="$ROOT_DIR/target/x86_64-apple-darwin/runner"
        ;;
    esac
    if [[ -d "$DESCRIBE_RUNNER_DIR" && -d "$STALE_RUNNER_DIR" ]]; then
      shopt -s nullglob
      stale_bins=( "$STALE_RUNNER_DIR"/nsh-app-*-macos-app )
      describe_bins=( "$DESCRIBE_RUNNER_DIR"/nsh-app-*-macos-app )
      shopt -u nullglob
      if [[ ${#stale_bins[@]} -gt 0 && ${#describe_bins[@]} -gt 0 ]]; then
        echo "    ↳ [arch=$arch] 清理双目录陈旧 runner 二进制（保留 deps/ 加速重链）..."
        rm -f "${stale_bins[@]}" "${describe_bins[@]}"
        rm -f "$ROOT_DIR"/.nsh/rust-describe/.built/*macos-app*profile-runner*.json
      fi
    fi

    nsh package --target macos --arch "$arch" -o "$ARCH_OUT" "${PKG_SIGN_ARGS[@]}" --app-version "$NEW_VER" --build "$NEW_BUILD"

    APP_BUNDLE="$ARCH_OUT/Sip.app"
    if [[ ! -x "$APP_BUNDLE/Contents/MacOS/Sip" ]]; then
      echo "❌ [arch=$arch] 缺少可执行文件：$APP_BUNDLE/Contents/MacOS/Sip" >&2
      exit 1
    fi

    # Verify packaged binary corresponds to the newest runner across both target dirs
    shopt -s nullglob
    candidate_runners=( "$STALE_RUNNER_DIR"/nsh-app-*-macos-app "$DESCRIBE_RUNNER_DIR"/nsh-app-*-macos-app )
    shopt -u nullglob
    NEWEST_RUNNER=""
    if [[ ${#candidate_runners[@]} -gt 0 ]]; then
      NEWEST_RUNNER="$(ls -t "${candidate_runners[@]}" | head -n 1)"
    fi
    if [[ -z "$NEWEST_RUNNER" ]]; then
      echo "❌ [arch=$arch] 未找到编译后的 macOS runner 二进制！" >&2
      exit 1
    fi
    if [[ ${#PKG_SIGN_ARGS[@]} -eq 0 ]]; then
      EXPECTED_SHA="$(shasum -a 256 "$NEWEST_RUNNER" | awk '{print $1}')"
      ACTUAL_SHA="$(shasum -a 256 "$APP_BUNDLE/Contents/MacOS/Sip" | awk '{print $1}')"
      if [[ "$EXPECTED_SHA" != "$ACTUAL_SHA" ]]; then
        echo "❌ [arch=$arch] 打包产物与最新 runner SHA-256 不一致！" >&2
        echo "   expected: $EXPECTED_SHA ($NEWEST_RUNNER)" >&2
        echo "   actual  : $ACTUAL_SHA ($APP_BUNDLE/Contents/MacOS/Sip)" >&2
        exit 1
      fi
      echo "    ↳ [arch=$arch] 二进制新鲜度校验通过（SHA-256 一致）"
    else
      echo "    ↳ [arch=$arch] 已确认最新 runner 已打包（签名前 runner: $(basename "$NEWEST_RUNNER")）"
    fi

    case "$arch" in
      arm64) RUST_TARGET="aarch64-apple-darwin" ;;
      x86_64) RUST_TARGET="x86_64-apple-darwin" ;;
    esac
    CLI_TARGET_DIR="$ROOT_DIR/ext/sip-cli/target"
    echo "    ↳ [arch=$arch] 构建并签名内嵌 sip-cli ($RUST_TARGET)..."
    cargo build --release --manifest-path "$ROOT_DIR/ext/sip-cli/Cargo.toml" --target "$RUST_TARGET" --target-dir "$CLI_TARGET_DIR"
    CLI_BUILT="$CLI_TARGET_DIR/$RUST_TARGET/release/sip-cli"
    if [[ ! -x "$CLI_BUILT" ]]; then
      echo "❌ [arch=$arch] 缺少 sip-cli 构建产物：$CLI_BUILT" >&2
      exit 1
    fi
    cp -f "$CLI_BUILT" "$APP_BUNDLE/Contents/MacOS/sip-cli"
    chmod +x "$APP_BUNDLE/Contents/MacOS/sip-cli"
    strip "$APP_BUNDLE/Contents/MacOS/sip-cli"
    if [[ -n "$SIGN_ID" ]]; then
      codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP_BUNDLE/Contents/MacOS/sip-cli"
    else
      codesign --force --sign - "$APP_BUNDLE/Contents/MacOS/sip-cli"
    fi

    echo "    ↳ [arch=$arch] 剥离本地调试符号 (strip -x) 并重新签名..."
    strip -x "$APP_BUNDLE/Contents/MacOS/Sip"
    if [[ -n "$SIGN_ID" ]]; then
      codesign --force --options runtime --timestamp --sign "$SIGN_ID" "$APP_BUNDLE"
    else
      codesign --force --sign - "$APP_BUNDLE"
    fi
    codesign --verify --deep --strict "$APP_BUNDLE"
    ARCH_INFO="$(file "$APP_BUNDLE/Contents/MacOS/Sip")"
    echo "    ↳ [arch=$arch] 二进制架构：$ARCH_INFO"
    if ! grep -q "$arch" <<<"$ARCH_INFO"; then
      echo "❌ [arch=$arch] 产物架构不匹配：$ARCH_INFO" >&2
      exit 1
    fi

    MAC_ARCHES+=("$arch")
    ARCHIVES+=("$OUT_DIR/Sip-${NEW_VER}-macos-${tar_arch}.tar.gz")
    elapsed "[$arch] 打包和签名完成"
    # 下一架构仍串行操作 NSH。已签名的架构此时即可单独公证。
    finish_macos_arch "$arch" "$OUT_DIR/Sip-${NEW_VER}-macos-${tar_arch}.tar.gz" &
    MAC_WORKERS+=("$!")
  done
  # 每个归档在应用验收后原子落盘。此时可计算差分，无须等待镜像公证。
  for i in "${!MAC_WORKERS[@]}"; do
    while [[ ! -s "${ARCHIVES[$i]}" ]]; do
      if ! kill -0 "${MAC_WORKERS[$i]}" 2>/dev/null; then
        [[ ! -s "${ARCHIVES[$i]}" ]] || break
        echo "[${MAC_ARCHES[$i]}] 应用归档失败" >&2
        exit 1
      fi
      sleep 0.5
    done
  done
  elapsed "应用归档已就绪，与镜像公证和桌面验包并行生成差分"
  # Attach previous archive(s) so NSH auto-generates tiny zstd binary diff patches!
  for prev in "$ARCHIVE_DIR"/Sip-*-macos-*.tar.gz "$ARCHIVE_DIR"/Sip-*-macos-*.zip; do
    if [[ -f "$prev" && "$(basename "$prev")" != "Sip-${NEW_VER}-macos-"* ]]; then
      echo "    ↳ 发现上一版本归档，自动生成 zstd 差分补丁：$(basename "$prev")"
      MANIFEST_ARGS+=(--previous "$prev")
    fi
  done
else
  echo "==> 2/3 跳过原生壳打包（纯 TSX OTA 增量热更新，保留当前版本原生壳清单以防旧壳失联）"
  for cached in "$ARCHIVE_DIR"/Sip-"${NEW_VER}"-macos-*.tar.gz; do
    if [[ -f "$cached" ]]; then
      cp "$cached" "$OUT_DIR/"
      ARCHIVES+=("$OUT_DIR/$(basename "$cached")")
      echo "    ↳ 复用当前版本原生归档：$(basename "$cached")"
    fi
  done
  if [[ ${#ARCHIVES[@]} -gt 0 ]]; then
    for prev in "$ARCHIVE_DIR/prev"/Sip-*-macos-*.tar.gz "$ARCHIVE_DIR/prev"/Sip-*-macos-*.zip; do
      if [[ -f "$prev" && "$(basename "$prev")" != "Sip-${NEW_VER}-macos-"* ]]; then
        echo "    ↳ 复用上一版本差分基准：$(basename "$prev")"
        MANIFEST_ARGS+=(--previous "$prev")
      fi
    done
  fi
fi

echo "==> 3/3 生成签名更新清单 (latest.json + latest.json.sig)..."
MANIFEST_CACHE=0
if [[ "$MODE" == app && "$BETA_CHANNEL" == 0 && "${DO_NOTARIZE:-0}" == 1 &&
      "${SIP_REUSE_NOTARIZED:-1}" == 1 && ${#ARCHIVES[@]} == 2 ]] && command -v node >/dev/null; then
  MANIFEST_CACHE=1
fi
manifest_cache() {
  node scripts/manifest-cache.mjs "$1" "$MANIFEST_ENTRY/nsh.json" "$OUT_DIR" "$ARCHIVE_DIR" "$BASE_URL" "$MANIFEST_TMP"
}
RESTORED=0
if [[ "$MANIFEST_CACHE" == 1 ]] && manifest_cache restore; then
  RESTORED=1
  elapsed "更新包、说明、归档与差分基准一致，已复验并复用签名清单"
else
  nsh update-manifest ${ARCHIVES[@]+"${ARCHIVES[@]}"} "${MANIFEST_ARGS[@]}"
fi
elapsed "签名清单已生成"
if [[ "$MODE" == app ]]; then
  finish_macos_packages
  if [[ -n "$DESKTOP_PID" ]]; then
    if ! wait "$DESKTOP_PID"; then
      DESKTOP_PID=""
      echo "桌面构建或验包失败，未发布。修复后可复用其他已验证产物。" >&2
      exit 1
    fi
    DESKTOP_PID=""
    elapsed "三端候选包已验证"
  fi
fi
# 仅当所有平台验收成功时才允许发布目录出现清单。
test -s "$MANIFEST_TMP/latest.json" && test -s "$MANIFEST_TMP/latest.json.sig" || exit 1
mv "$MANIFEST_TMP"/* "$OUT_DIR/"
if [[ "$MANIFEST_CACHE" == 1 && "$RESTORED" == 0 ]]; then
  manifest_cache save || echo "本次未保存差分缓存，下次将由 NSH 重新生成。" >&2
fi

RELEASE_BODY_FILE="$OUT_DIR/RELEASE_NOTES.md"
cp "$NOTES_FILE" "$RELEASE_BODY_FILE"
{
  printf "\n### SHA-256\n\n\`\`\`text\n"
  for asset in "$OUT_DIR"/Sip-*-macos-*.dmg "$OUT_DIR"/Sip-*-macos-*.tar.gz "$OUT_DIR"/Sip-*-macos-*.patch "$OUT_DIR"/*.nshpkg "$OUT_DIR"/Sip-*-windows-*.zip "$OUT_DIR"/Sip-*-linux-*.tar.gz "$OUT_DIR"/Sip-*-linux-*.AppImage; do
    if [[ -f "$asset" ]]; then
      shasum -a 256 "$asset" | awk -v name="$(basename "$asset")" '{print $1 "  " name}'
    fi
  done
  printf "\`\`\`\n"
} >> "$RELEASE_BODY_FILE"
if [[ -n "$DESKTOP_SOURCE" ]]; then
  printf '\n<!-- sip:desktop-bundled -->\n' >> "$RELEASE_BODY_FILE"
fi

echo "==> 发布产物列表："
ls -lh "$OUT_DIR"

if [[ "$PREPARE" == 1 ]]; then
  python3 -B scripts/desktop_release.py confirm "$DESKTOP_SOURCE" "$NEW_VER+$NEW_BUILD" --prepare
  elapsed "候选包准备完毕。未写入版本、创建标签或上传 Release。"
  exit 0
fi
if [[ "$DRY_RUN" == "1" ]]; then
  echo "✅ Dry-run 完成，未上传 GitHub Release，未修改 nsh.json。"
  exit 0
fi

if [[ -z "$DESKTOP_SOURCE" ]] && ! gh repo view "$REPO" >/dev/null 2>&1; then
  echo "==> 仓库 $REPO 尚不存在，自动创建公开仓库用于承载 Releases 更新源..."
  gh repo create "$REPO" --public --description "Sip · 细品 — Native AI Information Learning Client (Releases & OTA Updates)"
fi

UPLOAD_ASSETS=()
UPLOAD_MANIFESTS=()
for f in "$OUT_DIR"/*; do
  base="$(basename "$f")"
  [[ "$base" == CHANGES*.md || "$base" == "RELEASE_NOTES.md" || "$base" == *.nshpkg.map ]] && continue
  if [[ "$base" == "latest.json" || "$base" == "latest.json.sig" ]]; then
    UPLOAD_MANIFESTS+=("$f")
  else
    UPLOAD_ASSETS+=("$f")
  fi
done

if [[ -n "$DESKTOP_SOURCE" ]]; then
  python3 -B scripts/desktop_release.py confirm "$DESKTOP_SOURCE" "$NEW_VER+$NEW_BUILD"
fi
if [[ "$BETA_CHANNEL" == "0" && -n "$(git status --porcelain nsh.json 2>/dev/null || true)" ]]; then
  echo "==> 提交 nsh.json 版本号更新到 Git 并推送..."
  git commit --only -m "chore(release): bump version to ${NEW_VER} (build ${NEW_BUILD})" -- nsh.json
  if [[ -z "$DESKTOP_SOURCE" ]]; then
    git push
  fi
fi
if [[ -n "$DESKTOP_SOURCE" ]]; then
  RELEASE_COMMIT="$(git rev-parse HEAD)"
  if [[ "$RELEASE_COMMIT" != "$DESKTOP_SOURCE" ]]; then
    [[ "$(git rev-parse "$RELEASE_COMMIT^")" == "$DESKTOP_SOURCE" ]]
    [[ "$(git diff --name-only "$DESKTOP_SOURCE" "$RELEASE_COMMIT")" == nsh.json ]]
    git push origin "$RELEASE_COMMIT:refs/heads/main"
  fi
  TARGET_ARGS=(--target "$RELEASE_COMMIT")
fi

if [[ "$BETA_CHANNEL" == "1" ]]; then
  echo "==> 上传到 GitHub Prerelease (Beta 频道): $REPO ($TAG -> v${NEW_VER} #${NEW_BUILD})..."
  if gh release view "$TAG" --repo "$REPO" >/dev/null 2>&1; then
    gh release edit "$TAG" \
      --repo "$REPO" \
      --prerelease \
      --title "Sip · 细品 Beta (v${NEW_VER} #${NEW_BUILD})" \
      --notes-file "$RELEASE_BODY_FILE"
  else
    gh release create "$TAG" --prerelease \
      --repo "$REPO" \
      --title "Sip · 细品 Beta (v${NEW_VER} #${NEW_BUILD})" \
      --notes-file "$RELEASE_BODY_FILE"
  fi
  if [[ ${#UPLOAD_ASSETS[@]} -gt 0 ]]; then
    python3 -B scripts/release_transfer.py upload-files "$TAG" "$REPO" --clobber "${UPLOAD_ASSETS[@]}"
  fi
elif [[ -n "$DESKTOP_SOURCE" && "${SIP_GITHUB_COPIES:-1}" == 1 ]]; then
  elapsed "上传唯一文件，云端补齐草稿，核验全部摘要后公开"
  python3 -B scripts/release_transfer.py publish "$TAG" "$NEW_BUILD" "$DESKTOP_SOURCE" \
    "$RELEASE_COMMIT" "$RELEASE_BODY_FILE" "${UPLOAD_ASSETS[@]}" "${UPLOAD_MANIFESTS[@]}"
  UPLOAD_MANIFESTS=()
else
  echo "==> 上传到 GitHub Release 草稿（并发上传）: $REPO ($TAG)..."
  elapsed "开始创建草稿并并发上传正式产物"
  gh release create "$TAG" --draft ${TARGET_ARGS[@]+"${TARGET_ARGS[@]}"} \
    --repo "$REPO" \
    --title "Sip · 细品 ${TAG}" \
    --notes-file "$RELEASE_BODY_FILE"
  if [[ ${#UPLOAD_ASSETS[@]} -gt 0 ]]; then
    python3 -B scripts/release_transfer.py upload-files "$TAG" "$REPO" "${UPLOAD_ASSETS[@]}"
  fi
  if [[ ${#UPLOAD_MANIFESTS[@]} -gt 0 ]]; then
    echo "==> 上传签名更新清单 (latest.json / latest.json.sig)..."
    python3 -B scripts/release_transfer.py upload-files "$TAG" "$REPO" --clobber "${UPLOAD_MANIFESTS[@]}"
    UPLOAD_MANIFESTS=()
  fi
  gh release edit "$TAG" --draft=false --latest --repo "$REPO"
fi
if [[ ${#UPLOAD_MANIFESTS[@]} -gt 0 ]]; then
  echo "==> 上传签名更新清单 (latest.json / latest.json.sig)..."
  python3 -B scripts/release_transfer.py upload-files "$TAG" "$REPO" --clobber "${UPLOAD_MANIFESTS[@]}"
fi

}

if [[ -n "$RESUME_DRAFT" ]]; then
  if [[ "$MODE" != app || "$BETA_CHANNEL" != 0 || "$DRY_RUN" != 0 || "$REPO" != joeseesun/sip ||
        -n "$NOTES_EN" || -n "$NOTES_ZHTW" || -n "$NOTES_JA" || "$NEW_VER" != "$CUR_VER" || -n "$(git status --porcelain)" || ${#POSITIONAL[@]} != 1 ]]; then
    echo "续传仅接受干净 main、原正式版版本号和草稿编号。不能改说明或演练。" >&2
    exit 1
  fi
  export SIP_WAIT_FOR_DESKTOP=1
  DESKTOP_SOURCE="$(git rev-parse HEAD)"
  ARCHIVES=("$OUT_DIR"/Sip-"$NEW_VER"-macos-*.tar.gz)
  [[ ${#ARCHIVES[@]} == 2 ]] || { echo "缺少双架构归档，停止续传" >&2; exit 1; }
  python3 -B scripts/release_transfer.py resume "$RESUME_DRAFT" "$TAG" "$NEW_BUILD" "$OUT_DIR"
else
  build_release
fi

echo "==> 执行发版后线上端到端验真 (HTTP 200 + content-length 逐字节校验)..."
elapsed "产物和签名清单已上传"
ONLINE_OPTIONS=()
if [[ -n "$DESKTOP_SOURCE" && -z "$RESUME_DRAFT" ]]; then
  ONLINE_OPTIONS=(--require-appimage)
fi
python3 -B scripts/release_api.py "$MODE" "$BETA_CHANNEL" "$REPO" "$DESKTOP_SOURCE" \
  ${ONLINE_OPTIONS[@]+"${ONLINE_OPTIONS[@]}"}
# 通过线上验真后才轮换旧版归档。上传失败时可继续使用原来差分基准。
if [[ "$MODE" == "app" && ${#ARCHIVES[@]} -gt 0 ]]; then
  PREV_DIR="$ARCHIVE_DIR/prev"
  mkdir -p "$PREV_DIR"
  HAS_OLDER="0"
  for existing in "$ARCHIVE_DIR"/Sip-*-macos-*.tar.gz "$ARCHIVE_DIR"/Sip-*-macos-*.zip; do
    if [[ -f "$existing" && "$(basename "$existing")" != "Sip-${NEW_VER}-macos-"* ]]; then
      HAS_OLDER="1"
      break
    fi
  done
  if [[ "$HAS_OLDER" == "1" ]]; then
    rm -f "$PREV_DIR"/Sip-*-macos-*.tar.gz "$PREV_DIR"/Sip-*-macos-*.zip
    for existing in "$ARCHIVE_DIR"/Sip-*-macos-*.tar.gz "$ARCHIVE_DIR"/Sip-*-macos-*.zip; do
      if [[ -f "$existing" && "$(basename "$existing")" != "Sip-${NEW_VER}-macos-"* ]]; then
        mv "$existing" "$PREV_DIR/"
      fi
    done
  fi
  rm -f "$ARCHIVE_DIR"/Sip-*-macos-*.tar.gz "$ARCHIVE_DIR"/Sip-*-macos-*.zip
  for a in "${ARCHIVES[@]}"; do
    cp "$a" "$ARCHIVE_DIR/"
  done
fi

if [[ "$BETA_CHANNEL" == "0" && "$REPO" == "joeseesun/sip" ]]; then
  elapsed "线上验包通过，开始同步官网和 README"
  python3 scripts/sync-release.py "$TAG" || {
    echo "Release 已上传。请修复同步错误后单独运行 python3 scripts/sync-release.py $TAG" >&2
    exit 1
  }
fi
elapsed "发版完成"

if [[ "$BETA_CHANNEL" == "1" ]]; then
  echo "🎉 Beta 频道发布完成！开启「抢先体验频道（Beta）」的客户端将自动拉取 v${NEW_VER} (#${NEW_BUILD})。"
else
  echo "🎉 发布完成！客户端将在下次启动或点击「检查更新」时自动拉取 ${TAG}。"
fi
exit 0
}
