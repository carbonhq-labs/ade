#!/usr/bin/env bash
set -euo pipefail
case "${1:-}" in
  x86_64-unknown-linux-gnu|aarch64-unknown-linux-gnu) target=$1 ;;
  *) echo 'expected a native Linux GNU target' >&2; exit 1 ;;
esac
root=$(cd "$(dirname "$0")/../../../.." && pwd)
cd "$root/apps/cli"
test "$(rustc -vV | sed -n 's/^host: //p')" = "$target"
cargo build --locked --release --target "$target"
install -Dm755 "target/$target/release/carbon" "$root/apps/desktop/src-tauri/target/cli/carbon-cli-$target"
