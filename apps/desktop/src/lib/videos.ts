/// Spaces → Videos: recordings saved from chat into standalone video projects
/// on the server that recorded them, and the OpenMotion Studio that edits them.
import { IS_WINDOWS } from "@/lib/platform";
import { invoke, type ServerId } from "@/lib/transport";
import type { SavedVideo, SpaceVideo, VideoEditorStatus, VideoExport } from "@/types/events";

export type VideoTarget = { id: string; server: ServerId };
export type LocatedVideo = SpaceVideo & { server: ServerId };

export const videoKey = (target: VideoTarget) => `${target.server}\n${target.id}`;

type VideoOpener = (target: VideoTarget, title: string) => void;
let opener: VideoOpener | null = null;
/// App's way into Spaces: the transcript asks, App brings Spaces up on it.
export function setVideoOpener(next: VideoOpener | null) { opener = next; }
export function openVideo(target: VideoTarget, title: string) { opener?.(target, title); }

/// Saves a recording on the server that holds it. Safe to repeat: the same
/// recording answers the video it already made.
export async function saveRecording(sessionId: string, path: string, server: ServerId): Promise<SavedVideo & { server: ServerId }> {
  const saved = await invoke<SavedVideo>("save_recording_video", { sessionId, path }, server);
  return { ...saved, server };
}

/// Saves any MP4 on `server` — a render an agent made, a file the reader
/// picked. `sessionId` is where it came from, for the card. Safe to repeat.
export async function saveVideo(path: string, server: ServerId, sessionId?: string): Promise<SavedVideo & { server: ServerId }> {
  try {
    const saved = await invoke<SavedVideo>("save_space_video", { path, sessionId: sessionId ?? null }, server);
    return { ...saved, server };
  } catch (reason) {
    // A server from before CBN-344 saves recordings alone. A string, as every
    // refusal from `invoke` is, since callers draw `String(reason)`.
    if (String(reason).includes("unknown command")) throw "Update that server to save this video.";
    throw reason;
  }
}

export async function listVideos(server: ServerId): Promise<LocatedVideo[]> {
  const videos = await invoke<SpaceVideo[]>("list_space_videos", {}, server);
  return videos.map((video) => ({ ...video, server }));
}

export async function readVideo(target: VideoTarget): Promise<LocatedVideo> {
  return { ...(await invoke<SpaceVideo>("read_space_video", { id: target.id }, target.server)), server: target.server };
}

export const deleteVideo = (target: VideoTarget) => invoke<void>("delete_space_video", { id: target.id }, target.server);
export const editorStatus = (server: ServerId) => invoke<VideoEditorStatus>("video_editor_status", {}, server);
export const setUpEditor = (server: ServerId) => invoke<VideoEditorStatus>("setup_video_editor", {}, server);
export const exportVideo = (target: VideoTarget) => invoke<VideoExport>("export_space_video", { id: target.id }, target.server);
export const agentConfig = (target: VideoTarget) => invoke<object>("video_agent_config", { id: target.id }, target.server);
export const exportStatus = (target: VideoTarget, jobId: string) =>
  invoke<VideoExport>("video_export_status", { id: target.id, jobId }, target.server);
export const listExports = (target: VideoTarget) => invoke<VideoExport[]>("list_video_exports", { id: target.id }, target.server);

/// The Studio for one video, on the `carbonstudio://` scheme the app answers
/// from the owning server. Each server and video is an origin of its own.
/// `embed=1&hostChrome=1` is OpenMotion's own host mode: inside a frame it
/// drops its product chrome and shows the editor alone.
export function studioUrl(target: VideoTarget): string {
  const host = `${target.server}--${target.id}`;
  const origin = IS_WINDOWS ? `http://carbonstudio.${host}.localhost` : `carbonstudio://${host}`;
  return `${origin}/?embed=1&hostChrome=1#project/${target.id}`;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
