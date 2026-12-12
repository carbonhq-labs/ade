#!/usr/bin/env bash
set -euo pipefail

# linuxdeploy also collects libcef from the desktop's RUNPATH. Compressing
# both copies corrupted a SquashFS fragment in the x86_64 AppImage.
cd "$1"
appdir=Carbon.AppDir
lib=$appdir/usr/lib
if ! test -L "$lib/libcef.so"; then
  cmp "$lib/libcef.so" "$lib/carbon/cef/libcef.so"
  ln -sfn carbon/cef/libcef.so "$lib/libcef.so"
fi

# Chromium looks for ICU beside libcef. The default launcher points
# system Python at a nonexistent bundled standard library.
patchelf --set-rpath '$ORIGIN/../lib/carbon/cef:$ORIGIN/../lib' "$appdir/usr/bin/carbon-desktop"
cat > "$appdir/AppRun" <<'LAUNCH'
#!/usr/bin/env bash
set -e
this_dir="$(dirname "$(realpath "$0")")"
source "$this_dir/apprun-hooks/linuxdeploy-plugin-gtk.sh"
cd "$this_dir/usr"
exec "$this_dir/usr/bin/carbon-desktop" "$@"
LAUNCH
chmod 755 "$appdir/AppRun"

images=(*.AppImage)
test "${#images[@]}" -eq 1
image=${images[0]}
test -f "$image"
plugin="${XDG_CACHE_HOME:-$HOME/.cache}/tauri/linuxdeploy-plugin-appimage.AppImage"
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
(cd "$tmp" && "$plugin" --appimage-extract >/dev/null)
ARCH=$(uname -m) "$tmp/squashfs-root/usr/bin/appimagetool" --no-appstream \
  --mksquashfs-opt=-no-fragments --mksquashfs-opt=-Xcompression-level --mksquashfs-opt=8 \
  "$appdir" "$tmp/$image"
mv "$tmp/$image" "$image"
