//! Spaces → Videos: browser recordings, and any other MP4 on this server,
//! promoted into standalone video projects and edited in OpenMotion Studio.
//!
//! `videos/<id>/` holds `video.json`, an immutable `original.mp4`, the
//! OpenMotion workspace under `studio/` once the editor first opens it, and
//! `exports/`. A video never points back at its session's files: deleting the
//! session deletes the recording, never the copy.

use std::{
    io::Read,
    path::{Path, PathBuf},
};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use ts_rs::TS;

use crate::{events::now_rfc3339, sink::Sink, store};

#[path = "mp4.rs"]
pub mod mp4;
#[path = "studio.rs"]
pub mod studio;

pub const VIDEOS_CHANGED: &str = "videos_changed";
const MANIFEST: &str = "video.json";
pub(crate) const ORIGINAL: &str = "original.mp4";
/// Saves serialise on this, so two retries of one save cannot both stage.
static SAVE_LOCK: Mutex<()> = Mutex::const_new(());

/// What `video.json` records. The original's hash is what makes a video's id,
/// so saving the same recording again lands on the same video.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct SpaceVideo {
    pub id: String,
    pub title: String,
    pub created: String,
    #[ts(type = "number")]
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    #[ts(type = "number")]
    pub size: u64,
    pub sha256: String,
    /// The session it was recorded or made in, which may since have been
    /// deleted. Absent for a file imported from disk.
    pub source_session_id: Option<String>,
    pub source_title: String,
    /// The source's own file name, for the reader to recognise it by.
    pub recording: String,
    /// Absolute on the owning server; never a session's path.
    #[serde(default)]
    pub original: String,
    /// When the editor last saved the timeline, absent until it first has.
    #[serde(default, skip_deserializing)]
    pub edited: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "events.ts")]
pub struct SavedVideo {
    pub video: SpaceVideo,
    /// False where the recording was already saved, which is what a retry gets.
    pub created: bool,
}

pub(crate) async fn videos_dir() -> Result<PathBuf, String> {
    let dir = store::get_home_app_dir().await.map_err(|e| e.to_string())?.join("videos");
    tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
    Ok(dir)
}

/// The directory of a video, refusing anything that is not one of our ids.
pub(crate) async fn video_dir(id: &str) -> Result<PathBuf, String> {
    valid_id(id)?;
    Ok(videos_dir().await?.join(id))
}

pub(crate) fn valid_id(id: &str) -> Result<(), String> {
    match uuid::Uuid::parse_str(id) {
        Ok(parsed) if parsed.hyphenated().to_string() == id => Ok(()),
        _ => Err("not a video id".into()),
    }
}

/// A stable id from the original's content: OpenMotion wants a lowercase
/// hyphenated UUID for a project, and one derived from the bytes makes every
/// retry of a save, from anywhere, name the same video.
fn video_id(sha256: &str) -> String {
    let digest = Sha256::digest(format!("carbon-video\0{sha256}").as_bytes());
    let bytes: [u8; 16] = digest[..16].try_into().unwrap();
    uuid::Builder::from_custom_bytes(bytes).into_uuid().hyphenated().to_string()
}

fn hash_file(path: &Path) -> std::io::Result<(String, u64)> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut size = 0u64;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        hasher.update(&buf[..n]);
    }
    Ok((hasher.finalize().iter().map(|b| format!("{b:02x}")).collect(), size))
}

/// "checkout-flow.mp4" → "Checkout flow": the name `record stop` was given.
fn title_of(recording: &str) -> String {
    let stem = Path::new(recording).file_stem().and_then(|s| s.to_str()).unwrap_or("Recording");
    let spaced: String = stem.chars().map(|c| if c == '-' || c == '_' { ' ' } else { c }).collect();
    let trimmed = spaced.trim();
    let mut chars = trimmed.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => "Recording".into(),
    }
}

/// The canonical path of a session's recording, refusing any other file:
/// only `carbon browser record`'s directory for that session qualifies.
async fn recording_path(home: &Path, session_id: &str, path: &str) -> Result<PathBuf, String> {
    uuid::Uuid::parse_str(session_id).map_err(|_| "not a session id")?;
    let missing = || "That recording is no longer on the server. Its session may have been deleted.".to_string();
    let real = tokio::fs::canonicalize(path).await.map_err(|_| missing())?;
    let home = tokio::fs::canonicalize(home).await.map_err(|_| missing())?;
    for browser in ["browser", "browser-dev"] {
        let expected = home.join(browser).join("recordings").join(session_id);
        if real.parent() == Some(expected.as_path()) && real.extension().is_some_and(|e| e == "mp4") && real.is_file() {
            return Ok(real);
        }
    }
    Err("Only a browser recording from this session can be saved to Spaces.".into())
}

/// Copies a finished recording into a new video, or answers the one already
/// made from the same bytes. Staged in a sibling directory and renamed into
/// place, so a failed save leaves nothing the gallery would list.
pub async fn save_recording_video(sink: Sink, session_id: String, path: String) -> Result<SavedVideo, String> {
    let home = store::get_home_app_dir().await.map_err(|e| e.to_string())?;
    let source = recording_path(&home, &session_id, &path).await?;
    let source_title = store::get_session_index_item(&session_id)
        .await
        .ok()
        .flatten()
        .map(|item| item.title)
        .unwrap_or_default();
    let saved = save_file(&videos_dir().await?, &source, Some(session_id), source_title).await?;
    if saved.created {
        let _ = sink.emit(VIDEOS_CHANGED, ());
    }
    Ok(saved)
}

/// The canonical path of any MP4 on this server. A recording is confined to
/// its session's directory because that command names a session's file; this
/// one is the reader, or their agent, naming a file of their own.
async fn mp4_path(path: &str) -> Result<PathBuf, String> {
    let real = tokio::fs::canonicalize(path).await.map_err(|_| "That video is not on the server any more.".to_string())?;
    // Judged on the link's target, as the Files view judges a video.
    let mp4 = real.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("mp4"));
    if !mp4 || !real.is_file() {
        return Err("Only an MP4 file can be saved to Spaces.".into());
    }
    Ok(real)
}

/// Copies any finished MP4 into a new video: a render an agent made, a file
/// the reader picked. `session_id` is where it came from, for the card.
pub async fn save_space_video(sink: Sink, path: String, session_id: Option<String>) -> Result<SavedVideo, String> {
    let source = mp4_path(&path).await?;
    let session_id = session_id.filter(|id| uuid::Uuid::parse_str(id).is_ok());
    let source_title = match &session_id {
        Some(id) => store::get_session_index_item(id).await.ok().flatten().map(|item| item.title).unwrap_or_default(),
        None => String::new(),
    };
    let saved = save_file(&videos_dir().await?, &source, session_id, source_title).await?;
    if saved.created {
        let _ = sink.emit(VIDEOS_CHANGED, ());
    }
    Ok(saved)
}

pub(crate) async fn save_file(
    videos: &Path,
    source: &Path,
    session_id: Option<String>,
    source_title: String,
) -> Result<SavedVideo, String> {
    let _held = SAVE_LOCK.lock().await;
    let source = source.to_path_buf();
    let (sha256, size) = tokio::task::spawn_blocking({
        let source = source.clone();
        move || hash_file(&source)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| format!("Could not read the video: {e}"))?;
    let id = video_id(&sha256);
    let target = videos.join(&id);
    if let Some(video) = read_manifest(&target).await {
        return Ok(SavedVideo { video, created: false });
    }
    if target.try_exists().map_err(|e| e.to_string())? {
        return Err("The existing video project needs repair before this video can be saved again.".into());
    }

    let staging = videos.join(format!(".staging-{}", uuid::Uuid::new_v4()));
    let result = stage(&staging, &source, &id, &sha256, size, session_id, source_title).await;
    let video = match result {
        Ok(video) => video,
        Err(e) => {
            make_writable(&staging).await;
            let _ = tokio::fs::remove_dir_all(&staging).await;
            return Err(e);
        }
    };
    if let Err(e) = tokio::fs::rename(&staging, &target).await {
        make_writable(&staging).await;
        let _ = tokio::fs::remove_dir_all(&staging).await;
        // Another process saving the same bytes got there first.
        if let Some(video) = read_manifest(&target).await {
            return Ok(SavedVideo { video, created: false });
        }
        return Err(format!("Could not save the video: {e}"));
    }
    let video = SpaceVideo { original: target.join(ORIGINAL).to_string_lossy().into_owned(), ..video };
    Ok(SavedVideo { video, created: true })
}

async fn stage(
    staging: &Path,
    source: &Path,
    id: &str,
    sha256: &str,
    size: u64,
    session_id: Option<String>,
    source_title: String,
) -> Result<SpaceVideo, String> {
    tokio::fs::create_dir_all(staging).await.map_err(|e| e.to_string())?;
    let original = staging.join(ORIGINAL);
    // `std::fs::copy` clones on APFS, so a long recording costs no space.
    tokio::fs::copy(source, &original).await.map_err(|e| format!("Could not copy the video: {e}"))?;
    let (copied, _) = tokio::task::spawn_blocking({
        let original = original.clone();
        move || hash_file(&original)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    if copied != sha256 {
        return Err("The video changed while it was being saved. Try again once it is finished.".into());
    }
    let probe = tokio::task::spawn_blocking({
        let original = original.clone();
        move || mp4::probe(&original)
    }).await.map_err(|e| e.to_string())?.ok_or("That file is not a playable MP4.")?;
    let recording = source.file_name().and_then(|n| n.to_str()).unwrap_or("recording.mp4").to_string();
    let video = SpaceVideo {
        id: id.to_string(),
        title: title_of(&recording),
        created: now_rfc3339(),
        duration_ms: probe.duration_ms,
        width: probe.width,
        height: probe.height,
        size,
        sha256: sha256.to_string(),
        source_session_id: session_id,
        source_title,
        recording,
        original: String::new(),
        edited: None,
    };
    let json = serde_json::to_vec_pretty(&video).map_err(|e| e.to_string())?;
    tokio::fs::write(staging.join(MANIFEST), json).await.map_err(|e| e.to_string())?;
    // The original is the one thing an edit must never reach.
    set_read_only(&original).await.map_err(|e| e.to_string())?;
    Ok(video)
}

async fn set_read_only(path: &Path) -> std::io::Result<()> {
    let mut permissions = tokio::fs::metadata(path).await?.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(0o444);
    }
    #[cfg(windows)]
    permissions.set_readonly(true);
    tokio::fs::set_permissions(path, permissions).await
}

async fn read_manifest(dir: &Path) -> Option<SpaceVideo> {
    let raw = tokio::fs::read(dir.join(MANIFEST)).await.ok()?;
    let mut video: SpaceVideo = serde_json::from_slice(&raw).ok()?;
    if dir.file_name().and_then(|n| n.to_str()) != Some(video.id.as_str()) {
        return None;
    }
    let original = dir.join(ORIGINAL);
    if !tokio::fs::try_exists(&original).await.unwrap_or(false) {
        return None;
    }
    video.original = original.to_string_lossy().into_owned();
    video.edited = studio::edited_at(dir, &video.id).await;
    Some(video)
}

/// Every saved video, newest first. Staging directories and anything without
/// a readable manifest are skipped, so a failed save never draws a card.
pub async fn list_space_videos() -> Result<Vec<SpaceVideo>, String> {
    list_in(&videos_dir().await?).await
}

pub(crate) async fn list_in(videos: &Path) -> Result<Vec<SpaceVideo>, String> {
    let mut entries = tokio::fs::read_dir(videos).await.map_err(|e| e.to_string())?;
    let mut found = Vec::new();
    while let Some(entry) = entries.next_entry().await.map_err(|e| e.to_string())? {
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if valid_id(name).is_err() {
            continue;
        }
        if let Some(video) = read_manifest(&entry.path()).await {
            found.push(video);
        }
    }
    found.sort_by(|a, b| b.created.cmp(&a.created));
    Ok(found)
}

/// Whether `/file` may hand out `real` from under `videos`: a video's
/// original, or one of its finished exports. Never its OpenMotion workspace,
/// which holds the daemon's token.
pub fn servable(videos: &Path, real: &Path) -> bool {
    let Ok(rest) = real.strip_prefix(videos) else { return false };
    let parts: Vec<_> = rest.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    match parts.as_slice() {
        [id, file] => valid_id(id).is_ok() && file == ORIGINAL,
        [id, exports, job, file] => {
            valid_id(id).is_ok()
                && exports == "exports"
                && uuid::Uuid::parse_str(job).is_ok()
                && file.ends_with(".mp4")
                && !file.starts_with('.')
        }
        _ => false,
    }
}

/// Resolves the current edit and original from the owning server’s manifest.
pub async fn read_space_video(id: String) -> Result<SpaceVideo, String> {
    read_manifest(&video_dir(&id).await?).await.ok_or_else(|| "That video is gone.".into())
}

/// Removes a video, its edits and its exports. The editor is stopped first so
/// nothing writes into a directory being deleted.
pub async fn delete_space_video(sink: Sink, id: String) -> Result<(), String> {
    let dir = video_dir(&id).await?;
    let doomed = dir.with_file_name(format!(".deleting-{}", uuid::Uuid::new_v4()));
    studio::stop_editor(&id, Some(&doomed)).await?;
    if !tokio::fs::try_exists(&doomed).await.map_err(|e| e.to_string())? {
        return Ok(());
    }
    make_writable(&doomed).await;
    tokio::fs::remove_dir_all(&doomed).await.map_err(|e| e.to_string())?;
    let _ = sink.emit(VIDEOS_CHANGED, ());
    Ok(())
}

async fn make_writable(dir: &Path) {
    let original = dir.join(ORIGINAL);
    let _ = make_writable_file(&original).await;
}

/// A copied original keeps its read-only attribute on Windows too.
async fn make_writable_file(path: &Path) -> std::io::Result<()> {
    let mut permissions = tokio::fs::metadata(path).await?.permissions();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        permissions.set_mode(0o644);
    }
    #[cfg(windows)]
    permissions.set_readonly(false);
    tokio::fs::set_permissions(path, permissions).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("carbon-videos-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[tokio::test]
    async fn saving_again_answers_the_same_video() {
        let root = scratch();
        let videos = root.join("videos");
        std::fs::create_dir_all(&videos).unwrap();
        let recording = root.join("checkout-flow.mp4");
        std::fs::write(&recording, mp4::tests::tiny_mp4(4_000, 1280, 720)).unwrap();

        let first = save_file(&videos, &recording, Some("s".into()), "Session".into()).await.unwrap();
        assert!(first.created);
        assert_eq!(first.video.title, "Checkout flow");
        assert_eq!((first.video.duration_ms, first.video.width, first.video.height), (4_000, 1280, 720));
        let again = save_file(&videos, &recording, Some("s".into()), "Session".into()).await.unwrap();
        assert!(!again.created);
        assert_eq!(again.video.id, first.video.id);
        assert_eq!(list_in(&videos).await.unwrap().len(), 1);

        // The source going away leaves the saved copy whole.
        std::fs::remove_file(&recording).unwrap();
        let listed = list_in(&videos).await.unwrap();
        assert_eq!(listed[0].id, first.video.id);
        assert_eq!(std::fs::read(&listed[0].original).unwrap(), mp4::tests::tiny_mp4(4_000, 1280, 720));
        assert!(std::fs::metadata(&listed[0].original).unwrap().permissions().readonly());
        make_writable(&videos.join(&first.video.id)).await;
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_failed_save_leaves_no_card() {
        let root = scratch();
        let videos = root.join("videos");
        std::fs::create_dir_all(&videos).unwrap();
        let bogus = root.join("broken.mp4");
        std::fs::write(&bogus, b"not an mp4 at all").unwrap();

        let error = save_file(&videos, &bogus, None, String::new()).await.unwrap_err();
        assert!(error.contains("not a playable MP4"), "{error}");
        assert!(list_in(&videos).await.unwrap().is_empty());
        assert_eq!(std::fs::read_dir(&videos).unwrap().count(), 0, "staging was not cleaned up");
        std::fs::remove_dir_all(root).ok();
    }

    #[tokio::test]
    async fn only_a_sessions_own_recordings_qualify() {
        let home = scratch();
        let session = uuid::Uuid::new_v4().to_string();
        let dir = home.join("browser/recordings").join(&session);
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("flow.mp4");
        std::fs::write(&ok, b"x").unwrap();
        std::fs::write(home.join("secret.mp4"), b"x").unwrap();

        assert!(recording_path(&home, &session, ok.to_str().unwrap()).await.is_ok());
        let elsewhere = home.join("secret.mp4");
        assert!(recording_path(&home, &session, elsewhere.to_str().unwrap()).await.is_err());
        let sneaky = dir.join("../../../../secret.mp4");
        assert!(recording_path(&home, &session, sneaky.to_str().unwrap()).await.is_err());
        let other = uuid::Uuid::new_v4().to_string();
        assert!(recording_path(&home, &other, ok.to_str().unwrap()).await.is_err());
        std::fs::remove_dir_all(home).ok();
    }

    #[tokio::test]
    async fn any_mp4_qualifies_and_nothing_else() {
        let dir = scratch();
        let render = dir.join("Launch.MP4");
        std::fs::write(&render, b"x").unwrap();
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.join("notes.txt"), dir.join("sneaky.mp4")).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(dir.join("notes.txt"), dir.join("sneaky.mp4")).is_err() {
            std::fs::remove_dir_all(dir).unwrap();
            return;
        }

        assert_eq!(mp4_path(render.to_str().unwrap()).await.unwrap(), std::fs::canonicalize(&render).unwrap());
        assert!(mp4_path(dir.join("notes.txt").to_str().unwrap()).await.is_err());
        // A video name on a link is not a video: the target decides.
        assert!(mp4_path(dir.join("sneaky.mp4").to_str().unwrap()).await.is_err());
        assert!(mp4_path(dir.to_str().unwrap()).await.is_err());
        assert!(mp4_path(dir.join("gone.mp4").to_str().unwrap()).await.is_err());
        std::fs::remove_dir_all(dir).ok();
    }

    #[test]
    fn file_route_reaches_originals_and_exports_alone() {
        let videos = Path::new("/home/u/.carbon/videos");
        let id = video_id("x");
        let job = uuid::Uuid::new_v4();
        assert!(servable(videos, &videos.join(&id).join(ORIGINAL)));
        assert!(servable(videos, &videos.join(&id).join(format!("exports/{job}/Flow.mp4"))));
        assert!(!servable(videos, &videos.join(&id).join("studio/.editor-runtime/runtime.json")));
        assert!(!servable(videos, &videos.join(&id).join("video.json")));
        assert!(!servable(videos, &videos.join(&id).join(format!("exports/{job}/.Flow.mp4.partial"))));
        assert!(!servable(videos, Path::new("/home/u/.carbon/attachments/x.png")));
    }

    #[test]
    fn ids_are_stable_uuids() {
        let id = video_id("abc");
        assert_eq!(id, video_id("abc"));
        assert_ne!(id, video_id("abd"));
        assert!(valid_id(&id).is_ok());
        assert!(valid_id("../etc").is_err());
        assert!(valid_id(&id.to_uppercase()).is_err());
    }
}
