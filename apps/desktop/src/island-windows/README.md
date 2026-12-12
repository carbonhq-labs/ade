# Windows Island

Island runs in three native WebView2 windows in the desktop process. Choose Hide to tray
when closing the main window to keep Island active. Reopen Carbon from the
notification area or Start menu. Quit closes Island and leaves sessions
running. Quit completely also stops the server.

The panel uses the app's authenticated connections to local and remote servers.
It reuses the permission, question and secret handoff components. Dictation
uses the local recorder through `transcription::answer_host`, keeping its
ownership separate from the main window. Only remote hosts can offer fx.

The Win32 message thread owns the modifier and mouse hooks and the capture
hotkey. The default capture chord is Ctrl Shift 2. Preferences retain the
Carbon key-code format, so the existing Settings picker can read them.
Ctrl/Alt/Windows tapped alone opens Island; another tap dictates. Chords,
mouse clicks, scrolling and long holds do not become modifier taps.

The capture overlay works in virtual-desktop physical pixels, including
negative display origins. It supports region selection, freehand ink,
rectangles and undo. While dictating, a transparent overlay lets ordinary
input through. Shift arms its pen; a pause attaches the marked region.
Stopping dictation flushes pending ink. PNG files go into the existing
attachment inbox and use the normal remote upload path.

## Verification

The isolated Win32 layer cross-checks for `x86_64-pc-windows-msvc` with
`windows-sys` 0.61.2. The shortcut state machine has standalone Rust tests.
Frontend tests cover reconnect identity, event ordering, session creation,
approval submission, dictation and preservation after a failed send.

The whole Windows desktop build and runtime remain unverified on this Mac.
Before qualification, run the installed application on Windows 11 x64 with
WSL disabled and check:

- Open over another app, tap to dictate, cancel, retry and change microphones.
  Denied microphone access must give an actionable error.
- Use ordinary Ctrl shortcuts, Ctrl clicks and Ctrl scrolling without opening
  Island. Remap capture, force a hotkey conflict and test single/double tap.
- Capture and annotate across displays with negative origins and mixed DPI.
  Hold Shift to draw during dictation. Stopping must attach pending ink.
- Answer local and remote approvals, questions and secret handoffs. Disconnect
  during an approval and reconnect. Only current cards should return.
- Send to a running session using Enter and queue with Ctrl Enter. Save a draft,
  attach/paste/drop files, load earlier transcript pages and open in Carbon.
- Choose Hide to tray and repeat the workflow. Completion and permission
  alerts should preserve keyboard focus and obey the Sounds preference.

GDI cannot capture the secure UAC desktop or protected video content. Those
are Windows restrictions. Capture failures are surfaced to the reader.
