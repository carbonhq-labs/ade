#!/usr/bin/env bash
set -euo pipefail

test -x "$1" && test -x "$2" || exit 2
tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
export XDG_RUNTIME_DIR="$tmp" XDG_SESSION_TYPE=wayland
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK
export TEST_DESKTOP="$(realpath "$1")" TEST_CLI="$(realpath "$2")"
export TEST_SCRIPT="$(realpath "$(dirname "$0")/test-desktop.py")"

sed 's|<standard_session_servicedirs />||' /usr/share/dbus-1/session.conf > "$tmp/bus.conf"
cat > "$tmp/run" <<'RUN'
#!/usr/bin/env bash
set -eu
trap 'echo $? > "$XDG_RUNTIME_DIR/status"; swaymsg exit >/dev/null 2>&1 || true' EXIT
test -n "$WAYLAND_DISPLAY"
test -n "$DISPLAY"
/usr/bin/python3 -B "$TEST_SCRIPT" "$TEST_DESKTOP" "$TEST_CLI"
RUN
cat > "$tmp/config" <<'CONF'
xwayland force
output * resolution 1280x900
exec /bin/bash "$XDG_RUNTIME_DIR/run"
CONF

timeout 150 dbus-run-session --config-file="$tmp/bus.conf" -- sway -c "$tmp/config"
test "$(cat "$tmp/status")" = 0
