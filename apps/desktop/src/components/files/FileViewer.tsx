import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fileSrc, invoke, splitPath } from "@/lib/transport";
import { DEFAULT_VIRTUAL_FILE_METRICS, getFiletypeFromFileName } from "@pierre/diffs";
import { File, Virtualizer, useVirtualizer } from "@pierre/diffs/react";

import Note from "@/components/changes/Note";
import { SaveToSpaces } from "@/components/chat/VideoPlayer";
import { useCodeThemeWithMode } from "@/hooks/useCodeTheme";
import { useHighlighter } from "@/hooks/useHighlighter";
import type { OpenFile } from "@/hooks/useOpenFiles";
import type { FileBody } from "@/types/events";
import { diffSide } from "@/lib/diff";
import { basename } from "@/lib/format";
import { diffMetrics, useFontSizes } from "@/lib/fontSize";

/// The line a chat link named, painted where the row sits.
///
/// `unsafeCSS` lands in the library's own `unsafe` layer, last in its layer
/// order, so this wins with no `!important` — the same escape hatch `DiffPane`
/// takes for the split view's gutter. The colour is the app's own accent rather
/// than a `--diffs-*` token, since the library has none for "the line somebody
/// was sent to".
const TARGET_CSS = `[data-target] { background: color-mix(in oklab, var(--primary) 18%, transparent); }`;

/// What `onPostRender` hands back once `File` runs under a `Virtualizer`: a
/// `VirtualizedFile`, which can say where a line sits without drawing it. Both
/// optional, since the callback is typed against the plain `File`.
type VirtualizedInstance = {
  getLinePosition?: (line: number) => { top: number; height: number } | undefined;
  getEditorViewport?: () => HTMLElement | Document | undefined;
};

/// The active file, read and highlighted.
///
/// Read-only throughout: the one control here that writes anything is the
/// button handing the path to the reader's own editor, and that writes nothing
/// either.
export default function FileViewer({
  file,
  sessionId,
}: {
  /// Null where nothing is open, which is the view's own empty state.
  file: OpenFile | null;
  /// The session these files belong to, named on a video saved to Spaces.
  sessionId?: string;
}) {
  const { pair, resolvedMode } = useCodeThemeWithMode();
  const path = file?.path ?? "";
  const name = basename(path);
  const ready = useHighlighter(getFiletypeFromFileName(name), pair);

  // Which reveal this pane has already scrolled for. Held in a ref rather than
  // state, since scrolling is not something to re-render over — and keyed on
  // the counter rather than the line, or clicking the same link twice would
  // leave the reader wherever they had scrolled to.
  const scrolled = useRef<string | null>(null);
  const line = file?.line;
  const revealKey = file ? `${file.path}\n${file.reveal}` : null;
  // What is on screen now, for a wait started under an earlier reveal. The
  // pane is reused across tab switches, so a frame armed for one file would
  // otherwise scroll the next one to the first file's line.
  const current = useRef(revealKey);
  current.current = revealKey;

  const text = file?.state.status === "ready" && file.state.body.kind === "text"
    ? file.state.body.text
    : null;
  const lineCount = useMemo(() => (text === null ? 0 : text.split("\n").length), [text]);

  // `onPostRender` hands back the *host* element, whose rows live in its shadow
  // root, so the query has to cross that boundary explicitly — the same reading
  // `CodeView`'s gutter rewrite takes. Under the virtualizer it fires on every
  // window the viewer draws, which is what re-marks the row as it scrolls in.
  const mark = useCallback(
    (host: HTMLElement, instance: unknown) => {
      const root: ParentNode = host.shadowRoot ?? host;
      for (const stale of root.querySelectorAll("[data-target]")) {
        stale.removeAttribute("data-target");
      }
      if (!line || !revealKey) return;

      // Zero-based on the wire, one-based to the reader. A line past the end of
      // the file matches nothing and marks nothing, which is the right answer
      // for a reference that has gone stale.
      const rows = root.querySelectorAll(`[data-line-index="${line - 1}"]`);
      for (const row of rows) row.setAttribute("data-target", "");

      if (scrolled.current === revealKey || line > lineCount) return;
      if (rows[0]) {
        scrolled.current = revealKey;
        rows[0].scrollIntoView({ block: "center" });
        return;
      }

      // Virtualized, so a row outside the first window is not in the DOM to
      // scroll to. The instance knows where it would sit; scrolling the pane
      // there draws the window that holds it, and the next post-render marks it.
      // Not this frame: this runs inside the virtualizer's own render pass,
      // before it has given the pane its virtual height, and a scroll issued
      // against a pane still 818px tall is clamped to nothing — measured. So
      // wait for the pane to be tall enough to hold the line, a frame or two,
      // and give up quietly if it never is.
      const virtualized = instance as VirtualizedInstance;
      const at = virtualized.getLinePosition?.(line);
      const pane = virtualized.getEditorViewport?.();
      if (!at || !(pane instanceof HTMLElement)) return;
      scrolled.current = revealKey;
      let frames = 0;
      const scrollWhenSized = () => {
        if (current.current !== revealKey) {
          // Cancelled, not done: switching back must scroll after all.
          if (scrolled.current === revealKey) scrolled.current = null;
          return;
        }
        if (pane.scrollHeight < at.top + at.height) {
          if (++frames < 60) requestAnimationFrame(scrollWhenSized);
          return;
        }
        pane.scrollTo({ top: at.top - (pane.clientHeight - at.height) / 2 });
      };
      requestAnimationFrame(scrollWhenSized);
    },
    [line, revealKey, lineCount],
  );

  const options = useMemo(
    () => ({
      theme: pair,
      themeType: resolvedMode,
      // The header row above already names the file.
      disableFileHeader: true,
      // Scroll rather than wrap: this is a pane with the window's whole width,
      // where a wrapped long line costs the gutter's meaning.
      overflow: "scroll" as const,
      unsafeCSS: TARGET_CSS,
      onPostRender: mark,
    }),
    [pair, resolvedMode, mark],
  );

  // Keyed on content like a diff side, so the pool caches the result and a
  // tab the reader comes back to does not tokenize again.
  const contents = useMemo(() => (text === null ? null : diffSide(path, text)), [path, text]);

  if (!file) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center px-6 text-ui text-muted-foreground">
        Pick a file to read it.
      </div>
    );
  }

  // No header row: the tab strip above already names the file and carries the
  // full path on its own `title`, so a second line here would say it twice —
  // the reading the Docs panel's chip strip takes. No padding either: the
  // pane's own border is the frame, and an inset would only make the code
  // narrower than the window it was given.
  //
  // The `Virtualizer` is the scroll container, and its presence is what turns
  // `File` into a `VirtualizedFile` (`useFileInstance` reads the context): only
  // the rows in and around the viewport exist in the DOM. Without it an
  // 8000-line lockfile is 8000 rows laid out for a pane showing forty, on open
  // and again on every tab switch. `overflow: "scroll"` above is the library's
  // uniform-row path, so nothing is measured per line and `SizedFile` hands it
  // the `--diffs-line-height` its rows are drawn at.
  return (
    <Virtualizer className="min-h-0 flex-1 overflow-auto text-code">
      <Body file={file} sessionId={sessionId} contents={contents} options={options} ready={ready} />
    </Virtualizer>
  );
}

function Body({
  file,
  sessionId,
  contents,
  options,
  ready,
}: {
  file: OpenFile;
  sessionId?: string;
  contents: { name: string; contents: string } | null;
  options: Parameters<typeof File>[0]["options"];
  ready: boolean;
}) {
  if (file.state.status === "loading") return <Note text="Loading…" />;
  if (file.state.status === "error") return <Note text={file.state.message} error />;

  if (file.state.body.kind === "image") {
    return (
      // A checkerboard behind it, since a transparent PNG on a dark page is an
      // image of nothing. Natural size capped to the pane rather than stretched
      // to it — a 16px icon blown up to the window is a lie about the file.
      <div
        className="flex min-h-full items-center justify-center p-6"
        style={{
          backgroundImage:
            "repeating-conic-gradient(var(--muted) 0% 25%, transparent 0% 50%)",
          backgroundSize: "16px 16px",
        }}
      >
        <img
          src={file.state.body.dataUrl}
          alt={file.path}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    );
  }

  if (file.state.body.kind === "video") {
    return <Video body={file.state.body} sessionId={sessionId} />;
  }

  // Plain text while the grammar loads, not an empty box: a grammar fetch runs
  // from ~10ms to several hundred, and a blank pane that long reads as a stall.
  if (!ready || !contents) {
    return <pre className="px-2.5 py-2 font-mono whitespace-pre">{contents?.contents ?? ""}</pre>;
  }

  // Never zero-height. The virtualizer anchors scroll on each file's edge and
  // reads a host whose bottom sits at or above the viewport top as scrolled
  // past — which a host not yet rendered, at 0px, is. It then keeps that bottom
  // edge in place as the host grows to its virtual height, so an 8000-line file
  // opened at the top landed at the end. Measured; one pixel is the whole cure.
  return <SizedFile contents={contents} options={options} />;
}

/// The virtualizer places rows by a stated height rather than measuring them,
/// so it has to be told the row the code size setting draws. Keyed on it so a
/// change rebuilds the layout instead of leaving rows at the old pitch.
function SizedFile({
  contents,
  options,
}: {
  contents: { name: string; contents: string };
  options: Parameters<typeof File>[0]["options"];
}) {
  const { lineHeight } = diffMetrics(useFontSizes().code);
  const metrics = useMemo(() => ({ ...DEFAULT_VIRTUAL_FILE_METRICS, lineHeight }), [lineHeight]);
  useKeepTopLine(lineHeight);
  return (
    <File key={lineHeight} file={contents} options={options} metrics={metrics} style={{ minHeight: 1 }} />
  );
}

/// Keeps the line at the top of the pane there across a code size change.
///
/// The remount `SizedFile` keys on leaves the pane one pixel tall for a frame,
/// and the browser clamps its scroll to 0 then, before any effect could read
/// it. So the line is read off every scroll instead, and put back once the new
/// host is tall enough to scroll to it — the wait the reveal in `mark` takes.
function useKeepTopLine(lineHeight: number) {
  const virtualizer = useVirtualizer();
  // Fractional, so a row half scrolled past stays half scrolled past. Rows sit
  // below the file's top padding, which the size setting does not move.
  const topLine = useRef(0);
  const pitch = useRef(lineHeight);

  // Layout, not passive: the old listener has to be gone before the clamp's
  // scroll event can land, or it records line 0 as the place to go back to.
  useLayoutEffect(() => {
    const pad = DEFAULT_VIRTUAL_FILE_METRICS.spacing;
    let restoring = pitch.current !== lineHeight;
    pitch.current = lineHeight;

    // Captured on the document rather than bound to the pane, since the pane's
    // ref lands after this effect on a mount that opens the view.
    const onScroll = (event: Event) => {
      const pane = virtualizer?.getRoot();
      if (restoring || event.target !== pane || !(pane instanceof HTMLElement)) return;
      topLine.current = (pane.scrollTop - pad) / lineHeight;
    };
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });

    let frame = 0;
    const pane = virtualizer?.getRoot();
    if (restoring && pane instanceof HTMLElement) {
      const target = pad + topLine.current * lineHeight;
      let frames = 0;
      const restore = () => {
        if (pane.scrollHeight - pane.clientHeight < target && ++frames < 60) {
          frame = requestAnimationFrame(restore);
          return;
        }
        restoring = false;
        pane.scrollTop = target;
      };
      frame = requestAnimationFrame(restore);
    }

    return () => {
      document.removeEventListener("scroll", onScroll, { capture: true });
      cancelAnimationFrame(frame);
    };
  }, [virtualizer, lineHeight]);
}

/// A video, streamed through the asset protocol `read_file` just allowed it on.
///
/// A failure belongs to the read it happened under, so a re-read — the file
/// changing, the turn ending — tries the player again rather than keeping the
/// note up over a file that may be fine now.
function Video({ body, sessionId }: { body: { path: string }; sessionId?: string }) {
  const [failed, setFailed] = useState<{ for: object; message: string; there: boolean } | null>(null);
  const { server, path } = splitPath(body.path);
  // The editor takes MP4 alone, so a MOV or WebM plays and is not offered.
  // Above the video, since a tall one would push it out of the pane.
  const save = /\.mp4$/i.test(path) && (
    <div className="flex shrink-0 items-center border-b border-border bg-background px-3 py-1.5">
      <SaveToSpaces key={body.path} className="mt-0" path={path} server={server} sessionId={sessionId} />
    </div>
  );
  if (failed?.for === body) {
    // A file this player cannot decode is still one the editor may take.
    return (
      <>
        {failed.there && save}
        <Note text={failed.message} error />
      </>
    );
  }

  // The media error cannot tell a missing file from a codec it lacks, so ask
  // the file again: a refusal there is the real reason, and a file that still
  // reads is one this player cannot decode.
  const onError = () => {
    invoke<FileBody>("read_file", { path: body.path }).then(
      () => setFailed({ for: body, message: "This video's format can't be played here.", there: true }),
      (e) => setFailed({ for: body, message: String(e), there: false }),
    );
  };

  return (
    <div className="flex min-h-full flex-col bg-black">
      {save}
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <video src={fileSrc(body.path)} controls className="max-h-full max-w-full" onError={onError} />
      </div>
    </div>
  );
}
