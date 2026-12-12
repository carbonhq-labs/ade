#!/usr/bin/env bash
set -euo pipefail

version=$(node -p "require('./src-tauri/tauri.conf.json').version")
dir="src-tauri/target/$1/release/bundle"
for package in "$dir"/appimage/*.AppImage "$dir"/deb/*.deb "$dir"/rpm/*.rpm; do
  pnpm tauri signer sign --app-version "$version" "$package" >/dev/null
done
