# Linux Carbon Island

Carbon embeds the GTK 3 companion and starts it from its data directory.
It uses the loopback server and stores its preferences, socket, captures and logs
under the same Carbon home. Turning Island off stops the companion.
An update waits for the panel to close and its draft to clear before reloading.

On Debian or Ubuntu install `python3-gi`, `gir1.2-gtk-3.0`, `python3-gi-cairo`,
`python3-websocket` and `libnotify-bin`.

## Open and dictate

On X11 tap Control alone to open Island. Tap it again to start or stop dictation.
Settings also offers Alt, Super, double tap to open and a capture shortcut.
Super+Shift+2 captures by default.

On Wayland, allow the shortcut request in the desktop portal. If your desktop
doesn't offer a picker, bind the commands in **Settings → Carbon Island**.
For the default home they are

```sh
/usr/bin/python3 ~/.carbon/island-linux.py --toggle
/usr/bin/python3 ~/.carbon/island-linux.py --capture
```

Island follows the session selected in Carbon when opening over its window
with an empty draft. Enter sends, Ctrl+Enter adds a row and Shift+Enter inserts
a newline. Ctrl+S saves a text draft to the sidebar. Escape stops dictation
and hides the panel while keeping the draft.

Dictation requires Carbon open with a configured model and working microphone.
On X11 hold Shift and draw during dictation. The first stroke splits the audio.
After a short pause, Island inserts the annotated crop between the two stretches
of speech. A noncomposited display uses a still background while drawing.

On either desktop, use Capture to select an area and draw on a still.
X11 uses `gnome-screenshot` or `scrot`. Wayland uses `grim` with `slurp` or
the interactive screenshot portal. Undo removes the last stroke. Cancel
discards the private copy. Add capture inserts the annotated image.

## Validation

From `apps/island/linux`, run `xvfb-run -a /usr/bin/python3 -B -m unittest`.
These tests use GTK widgets, real PNG files and a simulated server.
