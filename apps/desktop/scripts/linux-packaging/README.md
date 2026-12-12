# Linux desktop packages

Pull requests and manual runs of Validate Linux desktop packages use fresh
test keys on native x86_64 and ARM64 Ubuntu runners. Only the gated release
workflow uses production signing secrets and uploads candidates.
Use the workflow’s TRANSCRIBE_CMAKE_ARGS when building locally. The bundled
decoder avoids the different CBLAS libraries on Fedora and Ubuntu and runs
without CPU instructions specific to the build host.
The CLI overlay adds carbon-cli next to carbon-desktop. The build downloads
the CEF SDK into CEF_PATH. stage-cef.py reads the matching license from the
archive and stages Chromium, the helper, resources and notices for all formats.

CI extracts each package, checks the executables and licenses, runs the CLI,
starts and stops an isolated desktop server and verifies updater signatures.
Each package also opens under Xvfb, starts Island and uses the bundled
CLI to navigate a local page and click a button in Chromium. The smoke test
checks the sandbox status of Chromium child processes. CI also runs the
Debian package under Sway with Xwayland. The debug check runs that test
when Sway is installed.
Clean Ubuntu and Fedora containers install their respective native packages
and start the server. A virtual microphone exercises local dictation. The
updater example runs against a loopback manifest and an isolated placeholder
AppImage. It rejects invalid data before installing the signed package.
Package manager signatures are separate.

Keep `LINUX_DESKTOP_RELEASE_ENABLED` unset until both architectures pass installed
launch, CLI discovery, server coexistence, and signed update tests on supported
X11/Wayland systems. Record that evidence before enabling it. An enabled tag
release waits for both Linux jobs and merges only matching-version candidates.
Missing, duplicate, or mismatched architectures fail before promotion. Linux
assets stay on GitHub; the existing R2 mirror only mirrors macOS assets.
Stable/beta promotion retains the existing no-downgrade rules and never carries
an older Linux URL into a newer manifest. Before enabling releases, ensure the
repository supports `ubuntu-22.04-arm` and the AppImage tooling for that runner.

To test unsigned local builds from apps/desktop, stage the debug CEF files
with `python3 scripts/linux-packaging/stage-cef.py debug`, bundle all three
formats, run `bash scripts/linux-packaging/repack-appimage.sh src-tauri/target/debug/bundle/appimage`,
then run `python3 scripts/linux-packaging/verify.py "$(rustc -vV | sed -n 's/^host: //p')" --debug`.
The debug check exits before creating release artifacts.

Run lightweight checks without building

    bash -n apps/desktop/scripts/linux-packaging/build-cli.sh
    python3 -m unittest discover -s .github/scripts -p 'test_*.py'

## Optional dictation test

The desktop smoke test can play synthetic speech through a temporary null sink.
It uses a local copy of the Canary 180M Flash model. It needs PulseAudio or
PipeWire’s PulseAudio interface, the ALSA PulseAudio plugin, `paplay` and
`espeak-ng`. Run from `apps/desktop` in a graphical test session with paths
to the model, desktop and bundled CLI.

```bash
(
  set -eu
  export CARBON_TEST_CANARY="$model"
  export CARBON_TEST_SINK="carbon_test_$$"
  export PULSE_SERVER="$(LC_ALL=C pactl info | sed -n 's/^Server String: //p')"
  module=$(pactl load-module module-null-sink sink_name="$CARBON_TEST_SINK")
  trap 'pactl unload-module "$module"' EXIT
  /usr/bin/python3 -B scripts/linux-packaging/test-desktop.py "$desktop" "$cli"
)
```

The desktop uses an isolated home. The test checks the recorder, decoder and
host connection by looking for the word “test” in the transcript.
