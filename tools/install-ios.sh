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

# 安装有两条通道：
#   1) devicectl —— Apple 官方 CoreDevice 通道
#   2) pymobiledevice3 —— 直接走 usbmux 的 USB 通道
# 某些机器上 CoreDevice 会把已插线的 iPhone 判成 unavailable（error 4016 /
# deviceIsUnavailable），此时 devicectl 装不上但 usbmux 仍然可用，必须回退到第 2 条。
install_with_devicectl() {
  xcrun devicectl device install app --timeout 90 --device "$device" "$app"
}

read_installed_build_devicectl() {
  xcrun devicectl device info apps --timeout 20 --device "$device" \
    --bundle-id "$bundle_id" --json-output - |
    node -p 'JSON.parse(require("node:fs").readFileSync(0, "utf8")).result.apps[0]?.bundleVersion ?? ""'
}

install_with_pymobiledevice3() {
  uvx --quiet --from pymobiledevice3 pymobiledevice3 apps install \
    --udid "$device" --developer "$app"
}

read_installed_build_pymobiledevice3() {
  local out
  out=$(uvx --quiet --from pymobiledevice3 pymobiledevice3 apps list \
    --type User --udid "$device" 2>/dev/null) || return 1
  printf '%s' "$out" | node -e '
let raw = "";
process.stdin.on("data", (chunk) => (raw += chunk)).on("end", () => {
  const start = raw.indexOf("{");
  if (start < 0) return;
  try {
    const apps = JSON.parse(raw.slice(start));
    const wanted = process.argv[1].toLowerCase();
    const hit = Object.entries(apps).find(([key]) => key.toLowerCase() === wanted);
    if (hit) process.stdout.write(String(hit[1].CFBundleVersion ?? ""));
  } catch {}
});' "$bundle_id"
}

read_installed_build() {
  local build=""
  build=$(read_installed_build_devicectl 2>/dev/null || true)
  if [[ -z "$build" ]]; then
    build=$(read_installed_build_pymobiledevice3 2>/dev/null || true)
  fi
  printf '%s' "$build"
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

app_id=$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$app/Info.plist")
app_build=$(/usr/libexec/PlistBuddy -c 'Print CFBundleVersion' "$app/Info.plist")
if [[ "$app_id" != "$bundle_id" || -z "$app_build" ]]; then
  printf '构建产物的 Bundle ID 或 Build 号无效。\n' >&2
  exit 1
fi

# 降级保护：设备上已有更高 Build 时直接拒绝，避免把新版本装回旧版本。
installed_build=$(read_installed_build)
if [[ "$installed_build" =~ ^[0-9]+$ && "$app_build" =~ ^[0-9]+$ && "$installed_build" -gt "$app_build" ]]; then
  printf '设备上已安装 Build %s，高于本次构建的 %s，拒绝降级安装。\n' \
    "$installed_build" "$app_build" >&2
  printf '请先提高 ios/AlongHealth/Info.plist 的 CFBundleVersion 再安装。\n' >&2
  exit 1
fi

installed_build=""
if install_with_devicectl; then
  installed_build=$(read_installed_build_devicectl 2>/dev/null || true)
else
  printf 'devicectl 安装失败，改用 pymobiledevice3 的 usbmux 通道重试。\n' >&2
  if ! install_with_pymobiledevice3; then
    printf '两条安装通道都失败。请确认：数据线已插好、手机已解锁并信任此电脑、开发者模式已开启。\n' >&2
    exit 1
  fi
  installed_build=$(read_installed_build_pymobiledevice3 2>/dev/null || true)
fi

if [[ "$installed_build" != "$app_build" ]]; then
  printf '设备回读的 Build 号为 %s，预期为 %s。\n' "${installed_build:-未找到}" "$app_build" >&2
  exit 1
fi
printf 'Along Build %s 安装成功，设备回读确认。\n' "$app_build"
