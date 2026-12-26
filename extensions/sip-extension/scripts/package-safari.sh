#!/usr/bin/env bash
# [INPUT]: 桌面 ICNS、浏览器图标、package.json 的版本和重构建序号、WXT 的 Safari MV2 产物与随库 Xcode 工程。macOS 15.4 起用 WKWebExtension 测试后台回执。公证模式读取签名环境变量。
# [OUTPUT]: 宿主和扩展使用同一版本与递增构建号。默认生成未签名测试包。显式公证后重新压缩已装订的应用。
# [POS]: 核对图标后封装 Safari 宿主和扩展。安装需要单独选择。
# [PROTOCOL]: Update this header on change, then check AGENTS.md
set -euo pipefail

cd "$(dirname "$0")/.."
MODE="${1:---build-only}"
if [[ $# -gt 1 ]]; then
  echo "一次只能指定一种模式" >&2
  exit 2
fi
case "$MODE" in
  --build-only) ;;
  --notarize|--install)
    : "${SIGN_IDENTITY:?请通过 SIGN_IDENTITY 指定 Developer ID Application 签名身份}"
    : "${NOTARY_PROFILE:?请通过 NOTARY_PROFILE 指定公证凭据名称}"
    ;;
  *) echo "用法：$0 [--build-only|--notarize|--install]" >&2; exit 2 ;;
esac

# -- 访达使用桌面图标的系统留白，引导窗口使用工具栏原图。 --
HOST="safari-app/Sip Extension/Sip Extension"
APP_ICONS="$HOST/Assets.xcassets/AppIcon.appiconset"
cmp public/icon/128.png "$HOST/Resources/Icon.png"
ICON_TMP="$(mktemp -d)"
trap 'rm -rf "$ICON_TMP"' EXIT
iconutil -c iconset ../../assets/app-icon.icns -o "$ICON_TMP/AppIcon.iconset"
for size in 16 32 128 256 512; do
  source_icon="$ICON_TMP/AppIcon.iconset/icon_${size}x${size}"
  cmp "$source_icon.png" "$APP_ICONS/mac-icon-${size}@1x.png"
  cmp "$source_icon@2x.png" "$APP_ICONS/mac-icon-${size}@2x.png"
done

npm run build:safari
VERSION="$(node -p "require('./package.json').version")"
# 宿主与 appex 必须同时递增，避免系统保留旧版脚本。
BUILD_NUMBER="$(node -p "require('./package.json').version.split('.').reduce((v,n)=>v*100+Number(n),0)")"
# 同一版本的公证修订递增尾段。下个补丁版本会自动提升首段。
REVISION="$(node -p "require('./package.json').safariBuildRevision ?? 0")"
[[ "$REVISION" =~ ^(0|[1-9][0-9]?)$ ]] || { echo 'Safari 构建修订号应为 0 到 99' >&2; exit 1; }
if [[ "$REVISION" != 0 ]]; then BUILD_NUMBER="$BUILD_NUMBER.$REVISION"; fi
BUILD_DIR="$PWD/safari-app/build"
PROJ="safari-app/Sip Extension/Sip Extension.xcodeproj"
BUILT_APP="$BUILD_DIR/Build/Products/Release/Sip Extension.app"
APPEX="$BUILT_APP/Contents/PlugIns/Sip Extension Extension.appex"
DISPLAY_NAME="Sip · 细品"

# -- 复用随库工程，防止转换器覆盖宿主。清理当前工程上次生成的散列资源。 --
xcodebuild -project "$PROJ" -scheme "Sip Extension" -configuration Release \
  -derivedDataPath "$BUILD_DIR" -destination 'generic/platform=macOS' \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO REGISTER_WITH_LAUNCH_SERVICES=NO \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" MARKETING_VERSION="$VERSION" MACOSX_DEPLOYMENT_TARGET=12.0 \
  clean build | tail -n 20

for component in "$BUILT_APP" "$APPEX"; do
  plist="$component/Contents/Info.plist"
  test -f "$plist"
  plutil -replace CFBundleDisplayName -string "$DISPLAY_NAME" "$plist"
  plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' "$plist"
  test "$(plutil -extract CFBundleShortVersionString raw "$plist")" = "$VERSION"
  test "$(plutil -extract CFBundleVersion raw "$plist")" = "$BUILD_NUMBER"
done

# -- 验证实际内嵌的脚本和分块，排除只更新网页产物的情况。 --
cmp public/icon/128.png "$BUILT_APP/Contents/Resources/Icon.png"
test -s "$BUILT_APP/Contents/Resources/AppIcon.icns"
RESOURCES="$APPEX/Contents/Resources"
node scripts/check-manifest.mjs safari "$RESOURCES"
while IFS= read -r -d '' file; do
  cmp "$file" "$RESOURCES/${file#.output/safari-mv2/}"
done < <(find .output/safari-mv2 -type f ! -name .DS_Store -print0)

# -- 原生后台使用系统解码器。普通网页加载成功不能证明扩展后台已启动。 --
supports_wk_extension() {
  local major minor rest
  IFS=. read -r major minor rest <<< "$1"
  (( major > 15 || (major == 15 && minor >= 4) ))
}
if supports_wk_extension "$(sw_vers -productVersion)" && supports_wk_extension "$(xcrun --sdk macosx --show-sdk-version)"; then
  xcrun clang -fobjc-arc -mmacosx-version-min=15.4 -framework Cocoa -framework WebKit \
    tests/safari_background_macos.m -o "$ICON_TMP/safari-background"
  "$ICON_TMP/safari-background" "$RESOURCES"
else
  echo "系统或 SDK 低于 macOS 15.4，跳过 WKWebExtension 通信验证"
fi

if [[ "$MODE" = --build-only ]]; then
  echo "已生成未签名测试包：$BUILT_APP"
  exit 0
fi

codesign --force --options runtime --timestamp --entitlements scripts/sip-ext-appex.entitlements \
  --sign "$SIGN_IDENTITY" "$APPEX"
codesign --force --options runtime --timestamp --entitlements scripts/sip-ext-app.entitlements \
  --sign "$SIGN_IDENTITY" "$BUILT_APP"
codesign --verify --deep --strict "$BUILT_APP"

SUBMISSION="$BUILD_DIR/SipExtension-notary.zip"
FINAL="$BUILD_DIR/SipExtension.zip"
ditto -c -k --keepParent "$BUILT_APP" "$SUBMISSION"
xcrun notarytool submit "$SUBMISSION" --keychain-profile "$NOTARY_PROFILE" \
  --wait --output-format json > "$BUILD_DIR/notary.json"
test "$(plutil -extract status raw "$BUILD_DIR/notary.json")" = Accepted
xcrun stapler staple "$BUILT_APP"
xcrun stapler validate "$BUILT_APP"
spctl -a -t exec -vv "$BUILT_APP"
ditto -c -k --keepParent "$BUILT_APP" "$FINAL"
echo "已生成公证包：$FINAL"

if [[ "$MODE" = --install ]]; then
  APP_DEST="/Applications/Sip Extension.app"
  STAGING="$(mktemp -d "/Applications/.sip-extension.XXXXXX")"
  BACKUP="$BUILD_DIR/Sip Extension-$(date +%s).app"
  ditto "$BUILT_APP" "$STAGING/Sip Extension.app"
  codesign --verify --deep --strict "$STAGING/Sip Extension.app"
  if [[ -e "$APP_DEST" ]]; then
    test "$(plutil -extract CFBundleIdentifier raw "$APP_DEST/Contents/Info.plist")" = ai.qiaomu.sip.browser
    mv "$APP_DEST" "$BACKUP"
  fi
  if ! mv "$STAGING/Sip Extension.app" "$APP_DEST"; then
    if [[ -d "$BACKUP" ]]; then mv "$BACKUP" "$APP_DEST"; fi
    exit 1
  fi
  rmdir "$STAGING"
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP_DEST"
  echo "已安装：$APP_DEST"
fi
