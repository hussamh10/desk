#!/bin/sh
# Builds app/"Agent Desk.app" from the Swift sources. Run it again after any change in Sources/ (or run `agentdesk rebuild`).
#   app/build.sh            release build, then assemble and sign the app
#   app/build.sh debug      debug build (faster to compile, slower to run)
# The folder that holds bin/agentdesk is written into Info.plist as DeskRoot. install.sh runs this script from the installed
# copy (~/AgentDesk), so DeskRoot points there. Move the folder, and build again.
set -e
# Names and ids of this app (the server, the page build, bin/agentdesk, and Config.swift keep copies).
APP_NAME="Agent Desk"
BUNDLE_ID="local.agent-desk-share"
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
CONF="${1:-release}"
cd "$HERE"
swift build -c "$CONF"
BIN="$(swift build -c "$CONF" --show-bin-path)/Desk"
APP="$HERE/$APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Desk"
# The icon: icon/icon-1024.png (square art on a transparent canvas, made by icon/make-master.py from icon/source.png) -> Desk.icns at every standard size.
ICONSET="$(mktemp -d)/Desk.iconset"
mkdir -p "$ICONSET"
for s in 16 32 128 256 512; do
  sips -z $s $s "$HERE/icon/icon-1024.png" --out "$ICONSET/icon_${s}x${s}.png" >/dev/null
  sips -z $((s*2)) $((s*2)) "$HERE/icon/icon-1024.png" --out "$ICONSET/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$ICONSET" -o "$APP/Contents/Resources/Desk.icns"
# NSMicrophoneUsageDescription: the Claude processes in the desk's tmux belong to Desk.app for macOS privacy checks (TCC).
# Without this key macOS refuses the microphone request without a dialog, and voice dictation records silence.
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$APP_NAME</string>
  <key>CFBundleDisplayName</key><string>$APP_NAME</string>
  <key>CFBundleIdentifier</key><string>$BUNDLE_ID</string>
  <key>CFBundleExecutable</key><string>Desk</string>
  <key>CFBundleIconFile</key><string>Desk</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSSupportsAutomaticTermination</key><false/>
  <key>NSSupportsSuddenTermination</key><false/>
  <key>NSMicrophoneUsageDescription</key><string>Claude Code sessions in the desk use the microphone for voice dictation.</string>
  <key>DeskRoot</key><string>$ROOT</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsLocalNetworking</key><true/>
    <key>NSExceptionDomains</key>
    <dict>
      <key>127.0.0.1</key>
      <dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
      <key>localhost</key>
      <dict><key>NSExceptionAllowsInsecureHTTPLoads</key><true/></dict>
    </dict>
  </dict>
</dict>
</plist>
PLIST
plutil -lint "$APP/Contents/Info.plist" >/dev/null
# Sign ad hoc by default. macOS then asks for the microphone again after each rebuild, because an ad-hoc signature
# changes with every binary. DESK_SIGN=<identity> signs with a certificate of your own instead.
SIGN="${DESK_SIGN:--}"
if ! codesign --force --sign "$SIGN" "$APP"; then
  echo "note: signing with '$SIGN' failed; signing ad hoc instead (the microphone grant will reset)"
  codesign --force --sign - "$APP" >/dev/null 2>&1 || echo "note: ad-hoc signing failed; the app may still run"
fi
echo "built $APP (root $ROOT)"
