#!/usr/bin/env bash
set -euo pipefail

tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT
if [[ -z "${CARBON_TEST_CANARY:-}" ]]; then
  export CARBON_TEST_CANARY="$tmp/canary.gguf"
  curl -fsSL --retry 3 https://huggingface.co/handy-computer/canary-180m-flash-gguf/resolve/b147f9dc52b59f0998e410540a84727bd86457fd/canary-180m-flash-Q8_0.gguf -o "$CARBON_TEST_CANARY"
fi
echo "e13c7f5d0952b056a027cfffec13e3a3a134d1608babed24f983568f141e297c  $CARBON_TEST_CANARY" | sha256sum -c
dpkg-deb -x "$1"/*.deb "$tmp/root"
if ! pactl info >/dev/null 2>&1; then
  pulseaudio --start --exit-idle-time=-1
fi
export CARBON_TEST_SINK="carbon_test_$$"
PULSE_SERVER="$(LC_ALL=C pactl info | sed -n 's/^Server String: //p')"
export PULSE_SERVER
module=$(pactl load-module module-null-sink sink_name="$CARBON_TEST_SINK")
trap 'pactl unload-module "$module"; rm -r "$tmp"' EXIT
sed 's|<standard_session_servicedirs />||' /usr/share/dbus-1/session.conf > "$tmp/bus.conf"
xvfb-run -a dbus-run-session --config-file="$tmp/bus.conf" -- /usr/bin/python3 -B \
  "$(dirname "$0")/test-desktop.py" "$tmp/root/usr/bin/carbon-desktop" "$tmp/root/usr/bin/carbon-cli"
