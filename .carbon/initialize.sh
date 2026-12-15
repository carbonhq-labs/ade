set -euo pipefail
export PATH="$HOME/.cargo/bin:/usr/local/cargo/bin:$PATH"
deps=(libclang-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libasound2-dev libsodium-dev libxdo-dev libssl-dev pkg-config cmake ninja-build clang)
if ! dpkg-query -W -f='${Status}\n' "${deps[@]}" >/dev/null 2>&1; then
  sudo apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "${deps[@]}"
fi
pnpm install --frozen-lockfile
cd apps/desktop/src-tauri
cargo check --locked
cargo check --locked --no-default-features --features serve --bin carbon-serve --tests
