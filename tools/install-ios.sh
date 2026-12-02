#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

read_setting() {
  local value
  if ! value=$(git config --local --get "$1") || [[ -z "$value" ]]; then
    printf '缺少本机设置 %s，请按 ios/README.md 配置。\n' "$1" >&2
    return 1
  fi
  printf '%s\n' "$value"
}

device=$(read_setting along.iosDevice)
team=$(read_setting along.iosTeam)
bundle_id=$(read_setting along.iosBundleId)
build_dir="$PWD/ios/build/install"
app="$build_dir/Build/Products/Release-iphoneos/AlongHealth.app"
state_parser=tools/ios-install-state.mjs

# 安装有两条通道：
#   1) devicectl —— Apple 官方 CoreDevice 通道
#   2) pymobiledevice3 —— 直接走 usbmux 的 USB 通道
# 某些机器上 CoreDevice 会把已插线的 iPhone 判成 unavailable（error 4016 /
# deviceIsUnavailable），此时 devicectl 装不上但 usbmux 仍然可用，必须回退到第 2 条。
install_with_devicectl() {
  xcrun devicectl device install app --timeout 90 --device "$device" "$app"
}

read_installed_build_devicectl() (
  json=$(mktemp "${TMPDIR:-/tmp}/along-install-ios.XXXXXX") || return 1
  trap 'rm -f "$json"' EXIT
  xcrun devicectl device info apps --timeout 20 --device "$device" \
    --include-default-apps --include-app-clips --bundle-id "$bundle_id" \
    --json-output "$json" >/dev/null || return 1
  node "$state_parser" core "$bundle_id" < "$json"
)

install_with_pymobiledevice3() {
  uvx --quiet --from pymobiledevice3 pymobiledevice3 apps install \
    --udid "$device" --developer "$app"
}

read_installed_build_pymobiledevice3() {
  uvx --quiet --from pymobiledevice3 pymobiledevice3 apps list \
    --type Any --show-placeholders --udid "$device" |
    node "$state_parser" usbmux "$bundle_id"
}

check_before_install() {
  local channel=$1 installed comparison
  if ! installed=$("read_installed_build_$channel" 2>/dev/null); then
    printf '%s 无法确认设备上的 Along 安装状态。\n' "$channel" >&2
    return 1
  fi
  if [[ "$installed" == absent ]]; then
    return 0
  fi
  comparison=$(node "$state_parser" compare "$installed" "$app_build") || return 1
  if [[ "$comparison" == newer ]]; then
    printf '设备上已安装 Build %s，高于本次构建的 %s，拒绝降级安装。\n' \
      "$installed" "$app_build" >&2
    printf '请先提高 ios/AlongHealth/Info.plist 的 CFBundleVersion 再安装。\n' >&2
    exit 1
  fi
  [[ "$comparison" == older || "$comparison" == same ]]
}

npm run build

# 设备在线时用 platform=iOS,id=<device>，否则退回 generic/platform=iOS：
# 目标机不可用时前者会直接报 "Unable to find a destination"，而签名并不依赖它。
if xcodebuild -project ios/AlongHealth.xcodeproj -scheme AlongHealth \
  -configuration Release -destination "platform=iOS,id=$device" \
  -derivedDataPath "$build_dir" -allowProvisioningUpdates \
  "DEVELOPMENT_TEAM=$team" "PRODUCT_BUNDLE_IDENTIFIER=$bundle_id" build; then
  :
else
  printf '按设备目标构建失败，改用 generic/platform=iOS 重试。\n' >&2
  xcodebuild -project ios/AlongHealth.xcodeproj -scheme AlongHealth \
    -configuration Release -destination "generic/platform=iOS" \
    -derivedDataPath "$build_dir" -allowProvisioningUpdates \
    "DEVELOPMENT_TEAM=$team" "PRODUCT_BUNDLE_IDENTIFIER=$bundle_id" build
fi

if ! app_id=$(plutil -extract CFBundleIdentifier raw -expect string "$app/Info.plist") ||
   ! app_build=$(plutil -extract CFBundleVersion raw -expect string "$app/Info.plist") ||
   [[ "$app_id" != "$bundle_id" ]] ||
   ! node "$state_parser" validate "$app_build"; then
  printf '构建产物的 Bundle ID 或 Build 号无效。\n' >&2
  exit 1
fi

if check_before_install devicectl && install_with_devicectl; then
  channel=devicectl
else
  printf '改用 pymobiledevice3 的 usbmux 通道重新查询。\n' >&2
  if ! check_before_install pymobiledevice3; then
    printf '无法确认设备上的 Build，已停止安装。请确认数据线、解锁、设备信任和开发者模式。\n' >&2
    exit 1
  fi
  if ! install_with_pymobiledevice3; then
    printf 'usbmux 安装失败。请确认数据线、解锁、设备信任和开发者模式。\n' >&2
    exit 1
  fi
  channel=pymobiledevice3
fi

if ! installed_build=$("read_installed_build_$channel" 2>/dev/null) || [[ "$installed_build" == absent ]]; then
  printf '设备回读未能确认 Build %s。\n' "$app_build" >&2
  exit 1
fi
if ! comparison=$(node "$state_parser" compare "$installed_build" "$app_build") || [[ "$comparison" != same ]]; then
  printf '设备回读的 Build 号为 %s，预期为 %s。\n' "$installed_build" "$app_build" >&2
  exit 1
fi
printf 'Along Build %s 安装成功，设备回读确认。\n' "$app_build"
