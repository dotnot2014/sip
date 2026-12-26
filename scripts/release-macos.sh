#!/usr/bin/env bash
# [INPUT]: sip-native 的精确版本与本机 NSH CLI。rustup 所选的工具链。release.sh 的签名应用、架构、归档路径和 Apple 公证配置。
# [OUTPUT]: 本次构建使用原生 Cargo 和同版 LLVM。应用和镜像逐步验收。失败时停止该架构，保留首个错误。仅缓存和移交通过公证的产物。
# [POS]: 本机安装和发布共用工具链选择。仅 release.sh 调用公证。每个子任务只写所属架构的文件。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
# -- 打包前核对 CLI、宿主与原生库使用同一补丁版本。 --
sip_check_nsh_version() {
  local cli core
  cli="$(nsh --version | awk 'NR == 1 {print $2}')" || return 1
  core="$(sed -nE 's/^nsh-core[[:space:]]*=[[:space:]]*"=([0-9]+\.[0-9]+\.[0-9]+)".*/\1/p' ext/sip-native/Cargo.toml)" || return 1
  if [[ -z "$core" || "$cli" != "$core" ]]; then
    echo "请核对 NSH 版本。当前 CLI 为 ${cli:-未知}，sip-native 要求 ${core:-未精确指定}。" >&2
    return 1
  fi
}

# -- 在 Bash 内恢复所选工具链。系统启动脚本时会移除外层 DYLD 变量。 --
sip_use_macos_rust() {
  local cargo_path lib_dir
  cargo_path="$(rustup which cargo 2>/dev/null)" || return 0
  [[ "$cargo_path" == /*/bin/cargo ]] || return 0
  export PATH="${cargo_path%/*}:$PATH"
  lib_dir="${cargo_path%/bin/cargo}/lib"
  if [[ -f "$lib_dir/libLLVM.dylib" ]]; then
    export DYLD_FALLBACK_LIBRARY_PATH="$lib_dir:${DYLD_FALLBACK_LIBRARY_PATH:-/usr/local/lib:/usr/lib}"
  fi
}

notarize() {
  # 等待公证结束，再检查输出。避免 grep 提前退出打断凭据读取。
  local out sub_id rc=0
  out=$(xcrun notarytool submit "$1" --keychain-profile "$NOTARY_PROFILE" --wait 2>&1) || rc=$?
  printf '%s\n' "$out" >&2
  if (( rc != 0 )) || ! grep -Eq 'status:[[:space:]]+Accepted[[:space:]]*$' <<<"$out"; then
    echo "❌ Apple 公证未通过（$1），已停止装订。" >&2
    if grep -Eiq 'keychain|user interaction is not allowed' <<<"$out"; then
      echo "请解锁 Mac 和登录钥匙串，确认公证配置可用，并保持解锁至公证完成。本机 CI 请执行 sip-ci retry。" >&2
      return 1
    fi
    sub_id=$(awk '/^[[:space:]]*id:/ {print $2; exit}' <<<"$out")
    if [[ -n "$sub_id" ]]; then
      xcrun notarytool log "$sub_id" --keychain-profile "$NOTARY_PROFILE" >&2 || true
    fi
    return 1
  fi
}

# NSH 共用构建目录。签名后，各架构只读写各自的应用和归档。
finish_macos_arch() {
  local arch="$1" TAR_FILE="$2"
  local ARCH_OUT="$ROOT_DIR/.nsh/out-$arch"
  local APP_BUNDLE="$ARCH_OUT/Sip.app"
  local ZIP_DIR APP_ZIP DMG_STAGE STAGE_KB DMG_MB
  local DMG_VER_FILE="$OUT_DIR/Sip-${NEW_VER}-macos-${arch}.dmg"
  local DMG_LATEST_FILE="$OUT_DIR/Sip-macos-${arch}.dmg"
  local -a cache_args=("$arch" "$APP_BUNDLE" "$TAR_FILE" "$DMG_VER_FILE")
  if [[ "$DO_NOTARIZE" == 1 && "${SIP_REUSE_NOTARIZED:-1}" == 1 ]] &&
     python3 -B scripts/notarized_cache.py restore "${cache_args[@]}"; then
    cp "$DMG_VER_FILE" "$DMG_LATEST_FILE" || return 1
    elapsed "[$arch] 复验应用、镜像和公证票据通过，复用已公证产物"
    return
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    echo "    ↳ [arch=$arch] 提交 Apple 公证 Sip.app 并装订 (profile=$NOTARY_PROFILE)..."
    ZIP_DIR="$(mktemp -d)" || return 1
    APP_ZIP="$ZIP_DIR/Sip-$arch.zip"
    if ! ditto -c -k --keepParent "$APP_BUNDLE" "$APP_ZIP" || ! notarize "$APP_ZIP"; then
      rm -rf "$ZIP_DIR"
      return 1
    fi
    rm -rf "$ZIP_DIR" || return 1
    xcrun stapler staple "$APP_BUNDLE" || return 1
    xcrun stapler validate "$APP_BUNDLE" || return 1
    spctl -a -t exec -vv "$APP_BUNDLE" 2>&1 || return 1
  fi

  local TAR_PID=""
  make_tar_archive() {
    if command -v pigz >/dev/null 2>&1; then
      COPYFILE_DISABLE=1 tar -I pigz -cf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app || return 1
    else
      COPYFILE_DISABLE=1 tar -czf "$TAR_FILE.part" -C "$ARCH_OUT" Sip.app || return 1
    fi
    mv "$TAR_FILE.part" "$TAR_FILE" || return 1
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
  rm -f "$TAR_FILE.part" || return 1
  make_tar_archive &
  TAR_PID=$!

  DMG_STAGE="$OUT_DIR/dmg-stage-${arch}"
  # 条件中的子 shell 会忽略 errexit。每一步显式退出，避免后续命令掩盖首次失败。
  if ! (
    set -uo pipefail
    rm -rf "$DMG_STAGE" || exit 1
    mkdir -p "$DMG_STAGE" || exit 1
    cp -R "$APP_BUNDLE" "$DMG_STAGE/Sip.app" || exit 1
    ln -s /Applications "$DMG_STAGE/Applications" || exit 1
    # APFS 自动估算在大应用上会低估镜像容量。为文件系统和签名预留空间。
    STAGE_KB="$(du -sk "$DMG_STAGE" | awk '{print $1}')" || exit 1
    DMG_MB="$((STAGE_KB / 1024 + 128))"
    hdiutil create -size "${DMG_MB}m" -fs HFS+ -volname "Sip" -srcfolder "$DMG_STAGE" -ov -format ULFO "$DMG_VER_FILE" >/dev/null || exit 1
    rm -rf "$DMG_STAGE" || exit 1
    if [[ -n "$SIGN_ID" ]]; then
      codesign --force --sign "$SIGN_ID" --timestamp "$DMG_VER_FILE" || exit 1
    fi
    if [[ "$DO_NOTARIZE" == "1" ]]; then
      echo "    ↳ [arch=$arch] 提交 Apple 公证 DMG 并装订..."
      notarize "$DMG_VER_FILE" || exit 1
      xcrun stapler staple "$DMG_VER_FILE" || exit 1
      xcrun stapler validate "$DMG_VER_FILE" || exit 1
      spctl -a -t open --context context:primary-signature -v "$DMG_VER_FILE" 2>&1 || exit 1
    fi
  ); then
    rm -rf "$DMG_STAGE"
    wait_tar_archive || true
    rm -f "$TAR_FILE.part" "$DMG_VER_FILE"
    return 1
  fi
  if ! wait_tar_archive; then
    rm -f "$TAR_FILE.part" "$DMG_VER_FILE"
    return 1
  fi
  if [[ "$DO_NOTARIZE" == "1" ]]; then
    python3 -B scripts/notarized_cache.py save "${cache_args[@]}" || return 1
  fi
  cp "$DMG_VER_FILE" "$DMG_LATEST_FILE" || return 1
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
