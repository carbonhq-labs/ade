import { Check, Clapperboard, Loader2, Maximize, Pause, Play } from "lucide-react";
import { useRef, useState } from "react";

import type { ServerId } from "@/lib/transport";
import { cn } from "@/lib/utils";
import { openVideo, saveRecording, saveVideo, type VideoTarget } from "@/lib/videos";

/// A video that can be kept in Spaces: its path on the server that holds it,
/// and the session it came from. `recording` is a `carbon browser record`
/// video, saved through the older command a server from before CBN-344 knows.
export type VideoSave = { path: string; server: ServerId; sessionId?: string; recording?: boolean };

/// A recording, played inline. Its own controls rather than the native ones:
/// WebKit's washes the whole frame grey on hover, from a shadow root nothing
/// here can style, and a video being checked for what changed on screen is
/// the last thing to draw over. Controls carry their own backing instead.
export default function VideoPlayer({ src, className, save, onFail }: {
  src: string;
  className?: string;
  save?: VideoSave;
  /// Told when the video will not load, for a caller that can do something
  /// about it.
  onFail?: () => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  // A path the agent named that holds no video draws nothing, rather than a
  // player stuck at 0:00 that never plays. Keyed on `src` so a new one is tried.
  const [failed, setFailed] = useState<string | null>(null);

  const toggle = () => {
    const v = video.current;
    if (v) void (v.paused ? v.play() : v.pause());
  };
  // The element API where the webview allows it, WebKit's video-only one
  // where it refuses.
  const fullscreen = () => {
    const v = video.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    v?.requestFullscreen().catch(() => v.webkitEnterFullscreen?.());
  };

  if (failed === src) return save ? <SaveToSpaces key={src} {...save} /> : null;

  const player = (
    // A span, since it sits inside the paragraph that names the path.
    // `isolate`, or WebKit composites the video on a layer the radius does
    // not clip.
    <span className="group/video relative isolate mt-1.5 block w-fit max-w-full overflow-hidden rounded-xl border border-border">
      <video
        ref={video}
        // `#t` paints the first frame as a thumbnail; `metadata` alone paints
        // nothing, and `auto` downloads every recording in the transcript.
        src={`${src}#t=0.001`}
        preload="metadata"
        playsInline
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
        onError={() => {
          setFailed(src);
          onFail?.();
        }}
        className={cn("block max-h-96 max-w-full cursor-pointer", className)}
      />
      {!playing && (
        <button
          type="button"
          aria-label="Play"
          onClick={toggle}
          className="absolute top-1/2 left-1/2 flex size-12 -translate-1/2 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur-sm"
        >
          <Play className="size-5 translate-x-px fill-current" />
        </button>
      )}
      <span
        className={cn(
          "absolute inset-x-2 bottom-2 flex items-center gap-2 rounded-lg bg-black/55 px-2 py-1 text-white backdrop-blur-sm transition-opacity",
          playing ? "opacity-0 group-hover/video:opacity-100" : "opacity-100",
        )}
      >
        <button type="button" aria-label={playing ? "Pause" : "Play"} onClick={toggle}>
          {playing ? <Pause className="size-4 fill-current" /> : <Play className="size-4 fill-current" />}
        </button>
        <input
          type="range"
          aria-label="Seek"
          min={0}
          max={duration || 0}
          step={0.01}
          value={time}
          onChange={(e) => {
            if (video.current) video.current.currentTime = Number(e.target.value);
          }}
          className="h-1 min-w-0 flex-1 cursor-pointer accent-white"
        />
        <span className="text-xs tabular-nums">
          {clock(time)} / {clock(duration)}
        </span>
        <button type="button" aria-label="Full screen" onClick={fullscreen}>
          <Maximize className="size-4" />
        </button>
      </span>
    </span>
  );
  if (!save) return player;
  return (
    <>
      {player}
      <SaveToSpaces key={src} {...save} />
    </>
  );
}

type Saving =
  | { state: "idle" }
  | { state: "saving" }
  | { state: "saved"; target: VideoTarget; title: string; existed: boolean }
  | { state: "failed"; error: string };

/// Keeps a video as one of its own in Spaces → Videos, on the server that
/// holds the file. Retrying is safe: the same bytes answer the video they
/// already made, so a lost reply never makes a second one.
export function SaveToSpaces({ sessionId, path, server, recording, className }: VideoSave & { className?: string }) {
  const [saving, setSaving] = useState<Saving>({ state: "idle" });
  const save = () => {
    setSaving({ state: "saving" });
    const saved = recording && sessionId ? saveRecording(sessionId, path, server) : saveVideo(path, server, sessionId);
    saved.then(
      (saved) => setSaving({ state: "saved", target: { id: saved.video.id, server }, title: saved.video.title, existed: !saved.created }),
      (reason) => setSaving({ state: "failed", error: String(reason) }),
    );
  };
  const link = "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none";
  return (
    <span className={cn("mt-1 flex flex-wrap items-center gap-1", className)} aria-live="polite">
      {saving.state === "saved" ? (
        <>
          <span className="inline-flex items-center gap-1 px-1.5 text-xs text-muted-foreground">
            <Check className="size-3.5" />
            {saving.existed ? "Already in Spaces" : "Saved to Spaces"}
          </span>
          <button type="button" className={cn(link, "text-foreground")} onClick={() => openVideo(saving.target, saving.title)}>
            Open in Spaces
          </button>
        </>
      ) : (
        <button type="button" className={link} disabled={saving.state === "saving"} onClick={save}>
          {saving.state === "saving" ? <Loader2 className="size-3.5 animate-spin" /> : <Clapperboard className="size-3.5" />}
          {saving.state === "saving" ? "Saving to Spaces…" : saving.state === "failed" ? "Try again" : "Save to Spaces"}
        </button>
      )}
      {saving.state === "failed" && <span role="alert" className="text-xs text-destructive">{saving.error}</span>}
    </span>
  );
}

function clock(seconds: number): string {
  const s = Number.isFinite(seconds) ? Math.floor(seconds) : 0;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
