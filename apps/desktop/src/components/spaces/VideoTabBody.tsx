import { pathBasename } from "@/lib/paths";
import { LOCAL_MACHINE_LOWER, SHOW_IN_FILES } from "@/lib/platform";
import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, Download, FolderOpen, Loader2, RotateCw, Trash2 } from "lucide-react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import VideoPlayer from "@/components/chat/VideoPlayer";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { fileSrc, listen, LOCAL, qualify } from "@/lib/transport";
import type { TabVideo } from "@/lib/spaceTabs";
import {
  agentConfig,
  deleteVideo,
  editorStatus,
  exportStatus,
  exportVideo,
  formatDuration,
  listExports,
  readVideo,
  setUpEditor,
  studioUrl,
  type LocatedVideo,
} from "@/lib/videos";
import type { VideoEditorStatus, VideoExport } from "@/types/events";

const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/// One video's tab: OpenMotion Studio over the saved timeline, which opens on
/// the original as a single clip the first time. The Studio is a frame on its
/// own origin, served by the server that owns the video; Carbon draws only the
/// row above it.
export default function VideoTabBody({ video: target, onTitle, onClosed }: {
  video: TabVideo;
  onTitle: (title: string) => void;
  onClosed: () => void;
}) {
  const [video, setVideo] = useState<LocatedVideo | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [status, setStatus] = useState<VideoEditorStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [frame, setFrame] = useState(0);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [agentNote, setAgentNote] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deletePending, setDeletePending] = useState(false);
  const onTitleRef = useRef(onTitle);
  onTitleRef.current = onTitle;

  useEffect(() => {
    let active = true;
    let loaded = false;
    let sequence = 0;
    const read = () => {
      const request = ++sequence;
      readVideo(target).then((video) => {
        if (!active || request !== sequence) return;
        loaded = true;
        setReadError(null);
        setVideo(video);
        onTitleRef.current(video.title);
      }, (reason) => {
        if (active && request === sequence) setReadError(String(reason));
      });
    };
    read();
    const reconnect = listen("live_state", ({ server }) => {
      if (active && !loaded && server === target.server) read();
    });
    return () => {
      active = false;
      void reconnect.then((off) => off());
    };
  }, [target]);

  const statusRequest = useRef(0);
  const refreshStatus = useCallback(() => {
    const request = ++statusRequest.current;
    editorStatus(target.server).then((next) => {
      if (request !== statusRequest.current) return;
      setStatus(next);
      setStatusError(null);
    }, (reason) => {
      if (request === statusRequest.current) setStatusError(String(reason));
    });
  }, [target.server]);
  useEffect(() => {
    let active = true;
    const setup = listen<VideoEditorStatus>("video_editor_setup", ({ payload, server }) => {
      if (!active || server !== target.server) return;
      statusRequest.current++;
      setStatus(payload);
      setStatusError(null);
    });
    const reconnect = listen("live_state", ({ server }) => {
      if (active && server === target.server) refreshStatus();
    });
    void Promise.all([setup, reconnect]).then(() => { if (active) refreshStatus(); });
    return () => {
      active = false;
      statusRequest.current++;
      void setup.then((off) => off());
      void reconnect.then((off) => off());
    };
  }, [refreshStatus, target.server]);

  if (readError) {
    return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" /><h3>This video is not available</h3><p>{readError}</p>
      <Button variant="outline" size="sm" onClick={onClosed}>Back to Videos</Button></div>;
  }
  if (!video) return <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>;

  const ready = status?.state === "ready";
  return <div className="spaces-document">
    <div className="spaces-document-tools">
      <div className="spaces-document-crumb"><Clapperboard /><span>{video.title}</span></div>
      <span className="ml-2 text-xs tabular-nums text-muted-foreground">{formatDuration(video.durationMs)} · {video.width}×{video.height}</span>
      <div className="spaces-document-meta">
        {agentNote && <span role="status" className="text-xs text-muted-foreground">{agentNote}</span>}
        {ready && <Button variant="ghost" size="sm" onClick={async () => {
          try {
            const text = agentConfig(target).then((config) => new Blob([JSON.stringify(config, null, 2)], { type: "text/plain" }));
            await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
            setAgentNote("Copied");
          } catch (reason) { setAgentNote(String(reason)); }
        }}>Copy MCP config</Button>}
        {ready && <Button variant="ghost" size="sm" onClick={() => setFrame((n) => n + 1)} aria-label="Reload the editor"><RotateCw />Reload</Button>}
        <Button variant="ghost" size="sm" onClick={() => setExportsOpen((open) => !open)} aria-pressed={exportsOpen}><Download />Exports</Button>
        <Button variant="ghost" size="icon-sm" onClick={() => { setDeleteError(""); setDeleting(true); }} aria-label="Delete video"><Trash2 /></Button>
      </div>
    </div>
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {!inApp ? <Notice title="Editing runs in the Carbon app" body="Open this video in the desktop app to edit it." />
          : statusError ? <Notice title="Could not reach the video editor" body={statusError}>
              <Button size="sm" onClick={() => { setStatusError(null); refreshStatus(); }}>Try again</Button></Notice>
          : !status ? <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /></div>
          : ready ? <iframe
              key={frame}
              title={`Edit ${video.title}`}
              src={studioUrl(target)}
              // Its own origin keeps it from Carbon's page and every Tauri
              // command; the sandbox also keeps it from navigating the app
              // or opening windows.
              sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads"
              allow="fullscreen"
              className="min-h-0 flex-1 border-0 bg-background"
            />
          : <Setup status={status} server={target.server} onStarted={refreshStatus} />}
      </div>
      {exportsOpen && <Exports video={video} />}
    </div>
    <AlertDialog open={deleting} onOpenChange={setDeleting}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this video?</AlertDialogTitle>
          <AlertDialogDescription>
            Deletes <span className="font-medium text-foreground">{video.title}</span>, its edits and its exports from Spaces. The chat it came from is not changed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {deleteError && <p role="alert" className="text-sm text-destructive">{deleteError}</p>}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it</AlertDialogCancel>
          <AlertDialogAction destructive disabled={deletePending} onClick={(event) => {
            event.preventDefault();
            setDeleteError("");
            setDeletePending(true);
            void deleteVideo(target).then(onClosed, (reason) => {
              setDeleteError(String(reason));
              setDeletePending(false);
            });
          }}>Delete video</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>;
}

function Notice({ title, body, children }: { title: string; body: string; children?: React.ReactNode }) {
  return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" /><h3>{title}</h3><p className="whitespace-pre-wrap">{body}</p>{children}</div>;
}

/// The one-time install on the owning server. It downloads, so the reader
/// starts it; nothing installs on its own.
function Setup({ status, server, onStarted }: { status: VideoEditorStatus; server: string; onStarted: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const start = () => {
    setError(null);
    setUpEditor(server).then(onStarted, (reason) => setError(String(reason)));
  };
  const where = server === LOCAL ? LOCAL_MACHINE_LOWER : "the server that owns this video";
  if (status.state === "installing") {
    return <div role="status" className="spaces-empty"><Loader2 className="size-5 animate-spin" /><h3>Setting up the video editor</h3>
      <p>{status.stage ?? "Working"}… This happens once on {where}.</p></div>;
  }
  return <div className="spaces-empty"><Clapperboard className="size-8 text-muted-foreground/60" />
    <h3>{status.state === "failed" ? "Setup did not finish" : "Set up the video editor"}</h3>
    {status.state === "failed"
      ? <p className="max-w-lg whitespace-pre-wrap text-left font-mono text-[11px]">{status.error}</p>
      : <p>Videos open in OpenMotion Studio {status.version}, which runs on {where}. Setup downloads it, its dependencies, and the FFmpeg and Chrome it renders with, about 1 GB. Your recordings stay on {where}.</p>}
    {error && <p className="text-destructive">{error}</p>}
    <Button size="sm" onClick={start}>{status.state === "failed" ? "Try again" : "Set up"}</Button>
  </div>;
}

/// Renders the saved timeline with OpenMotion's renderer into a new file
/// beside the video, and lists what was rendered before.
function Exports({ video }: { video: LocatedVideo }) {
  const target = { id: video.id, server: video.server };
  const [history, setHistory] = useState<VideoExport[]>([]);
  const [starting, setStarting] = useState(false);
  const [running, setRunning] = useState<VideoExport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    listExports(target).then((jobs) => {
      setHistory(jobs.filter((job) => job.state === "completed" || job.state === "failed"));
      const active = jobs.find((job) => !["completed", "failed", "cancelled"].includes(job.state));
      if (active) setRunning(active);
    }, (reason) => setError(String(reason)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [video.id, video.server]);
  useEffect(load, [load]);

  useEffect(() => {
    if (!running || running.state === "completed" || running.state === "failed" || running.state === "cancelled") return;
    const timer = window.setTimeout(() => {
      exportStatus(target, running.jobId).then((next) => {
        setRunning(next);
        if (next.state === "completed" || next.state === "failed") load();
      }, (reason) => { setError(String(reason)); setRunning(null); });
    }, 1500);
    return () => window.clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, load]);

  const busy = running !== null && !["completed", "failed", "cancelled"].includes(running.state);
  const start = () => {
    setError(null);
    setStarting(true);
    exportVideo(target).then(setRunning, (reason) => setError(String(reason))).finally(() => setStarting(false));
  };
  return <aside className="flex w-80 shrink-0 flex-col gap-3 overflow-auto border-l border-hairline p-4">
    <Button size="sm" disabled={starting || busy} onClick={start}>
      {busy ? <Loader2 className="animate-spin" /> : <Download />}{busy ? `Exporting… ${running?.stage ?? ""}` : "Export MP4"}
    </Button>
    <p className="text-xs text-muted-foreground">Renders the saved timeline to a new MP4. The original recording is never changed.</p>
    {error && <p role="alert" className="text-xs whitespace-pre-wrap text-destructive">{error}</p>}
    {history.map((item) => item.state === "failed" ? <p key={item.jobId} className="text-xs text-muted-foreground">
      Export failed · {item.error ?? "The renderer could not finish this export."}
    </p> : item.path && <div key={item.jobId} className="min-w-0">
      <VideoPlayer src={fileSrc(qualify(item.path, video.server), true)} />
      <div className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        <span className="truncate">{pathBasename(item.path)}</span>
        {video.server === LOCAL && inApp && <Button variant="ghost" size="icon-xs" className="ml-auto" aria-label={SHOW_IN_FILES} onClick={() => void revealItemInDir(item.path!)}><FolderOpen /></Button>}
      </div>
    </div>)}
  </aside>;
}
