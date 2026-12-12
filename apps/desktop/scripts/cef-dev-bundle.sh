#!/bin/sh
# Assembles the macOS layout CEF needs beside the *debug* binary, so
# `pnpm tauri dev` can host Chromium without a real .app: a fake bundle at
# target/debug/cef/Carbon.app with the five helper apps CEF resolves by name.
# Both dev and release load the codec-enabled framework from chromium.rs.
set -e

ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT="$ROOT/src-tauri/target/debug/cef/Carbon.app"
FW="$OUT/Contents/Frameworks"

mkdir -p "$OUT/Contents/MacOS"
"$ROOT/scripts/cef-helpers.sh" "$FW"

echo "cef dev bundle at $OUT"
