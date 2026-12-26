#!/bin/bash
# Builds Podium.app on this Mac and installs it in /Applications.
# Usage:  cd podium && bash build-mac.sh
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed."
  echo "Download the LTS installer from https://nodejs.org, install it, then run this script again."
  exit 1
fi

echo "==> Cleaning old dependencies (Windows copies won't run on macOS)"
rm -rf node_modules dist

echo "==> Installing dependencies (Electron + ffmpeg for $(uname -m))"
npm install --no-audit --no-fund

echo "==> Building Podium.app"
npx electron-builder --mac dir

APP="$(ls -d dist/mac*/Podium.app | head -1)"
echo "==> Signing locally (ad-hoc, so macOS will run it)"
codesign --force --deep --sign - "$APP"

echo "==> Installing to /Applications"
rm -rf /Applications/Podium.app
cp -R "$APP" /Applications/
xattr -cr /Applications/Podium.app || true

echo ""
echo "Done. Podium is in your Applications folder."
echo "First recording: macOS will ask for microphone access. Click OK."
open /Applications/Podium.app
