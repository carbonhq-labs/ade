//! What the composer's `+` button, its drop target, and its ⌘⌥O produce, and
//! how those reach the CLI.
//!
//! Two kinds travel two ways, and the split is the API's, not a preference.
//! An **image** the model can look at becomes a base64 `image` content block on
//! the same stdin line as the prompt. Anything else becomes an `@path` mention
//! appended to the prompt text — the CLI already parses those, reads the file
//! itself, and injects it before the model turn, so a 40MB CSV costs a path
//! rather than a context window. That means a non-image attachment needs no
//! wire surface at all: it is prompt text by the time it leaves here.
use crate::harness::Harness;
use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tokio::fs;
use ts_rs::TS;
use uuid::Uuid;

use crate::{
    events::{Annotation, AnnotationInput, AnnotationSource, AnnotationTarget, ImageRef},
    store::get_home_app_dir,
};

/// The four the Anthropic API accepts as an `image` block. An extension outside
/// this set is a file, whatever it depicts — an SVG or a HEIC screenshot is
/// handed over as a path instead of being sent as bytes the API would refuse.
const IMAGE_TYPES: &[(&str, &str)] = &[
    ("png", "image/png"),
    ("jpg", "image/jpeg"),
    ("jpeg", "image/jpeg"),
    ("gif", "image/gif"),
    ("webp", "image/webp"),
];

/// The API's per-image ceiling. Over it the send would be rejected outright, so
/// the file degrades to a mention here rather than failing the turn — the model
/// can still open it with a tool.
pub(crate) const MAX_IMAGE_BYTES: u64 = 5 * 1024 * 1024;

/// One thing the user attached, as the composer needs to draw it.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "events.ts")]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    /// Where it was picked from. This is the identity the composer dedupes on
    /// and the path the backend re-reads at send time — nothing but paths
    /// crosses back down, so a 4MB preview is never uploaded twice.
    pub path: String,
    pub name: String,
    /// Only meaningful for an image; `None` says nothing about the file beyond
    /// "not something we send as pixels".
    pub mime_type: Option<String>,
    pub size: u64,
    /// Whether this will travel as an image block. Decided by extension *and*
    /// size together, so the composer's thumbnail and the wire agree.
    pub is_image: bool,
    /// A `data:` URL for the composer's thumbnail, `None` for a file. Sent up
    /// once and held in frontend memory only — the persisted event points at a
    /// copy on disk instead, so the session log never carries image bytes.
    pub preview: Option<String>,
}

/// An image ready to go down the pipe, plus where it was archived so the
/// transcript can still show it after the original is moved or deleted.
pub struct PreparedImage {
    pub stored_path: String,
    pub mime_type: String,
    pub data: String,
}

/// The prompt as the CLI should see it, with everything attached folded in.
#[derive(Default)]
pub struct Prepared {
    /// The user's text with an `@path` mention appended per non-image
    /// attachment. This is what gets persisted as the user's own message, so
    /// the transcript shows the same mentions the model was given.
    pub text: String,
    pub images: Vec<PreparedImage>,
}

pub(crate) fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_str()?.to_ascii_lowercase();
    IMAGE_TYPES
        .iter()
        .find(|(e, _)| *e == ext)
        .map(|(_, mime)| *mime)
}

/// Reads one path into the shape the composer draws. Errors for a directory or
/// an unreadable path, which the command below drops rather than propagating —
/// dragging a folder in alongside two files should attach the two files.
async fn describe(path: &str) -> Result<Attachment> {
    let meta = fs::metadata(path).await.context("could not stat path")?;
    if meta.is_dir() {
        anyhow::bail!("{path} is a directory");
    }

    let size = meta.len();
    let buf = PathBuf::from(path);
    let name = buf
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string());

    let mime = image_mime(&buf);
    let is_image = mime.is_some() && size <= MAX_IMAGE_BYTES;

    // Read only for a thumbnail we will actually draw. The bytes are re-read at
    // send time; paying twice is cheaper than holding every attachment's data
    // in the frontend and shipping it back down.
    let preview = if is_image {
        let bytes = fs::read(path).await.context("could not read image")?;
        Some(format!(
            "data:{};base64,{}",
            mime.unwrap_or("image/png"),
            STANDARD.encode(&bytes)
        ))
    } else {
        None
    };

    Ok(Attachment {
        path: path.to_string(),
        name,
        mime_type: mime.map(str::to_string),
        size,
        is_image,
        preview,
    })
}

/// Describes every path that can be attached, silently skipping the rest — a
/// folder dragged in alongside two files leaves the two files.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn read_attachments(paths: Vec<String>) -> Vec<Attachment> {
    let mut out = Vec::with_capacity(paths.len());
    for path in paths {
        match describe(&path).await {
            Ok(a) => out.push(a),
            Err(e) => eprintln!("attachment skipped: {path}: {e}"),
        }
    }
    out
}

/// What the clipboard holds, as far as the composer's paste is concerned.
#[derive(Debug, PartialEq)]
#[cfg_attr(not(any(target_os = "macos", target_os = "linux", windows)), allow(dead_code))]
enum Pasted {
    Files(Vec<String>),
    Image(Vec<u8>),
    /// Text, or nothing at all — both are the webview's own paste to make.
    Text,
}

/// Paths for what a paste should pin to the tray: copied files as they are, or
/// a clipboard image written out as a PNG. Empty means the paste is text.
///
/// Read off `NSPasteboard` rather than the webview's `DataTransfer`, which
/// hands a copied file over as bytes with no path, and a non-image file has to
/// travel as an `@path` mention naming the real one.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn paste_attachments() -> Vec<String> {
    #[cfg(target_os = "linux")]
    let pasted = read_linux_clipboard().await;
    #[cfg(not(target_os = "linux"))]
    let pasted = tokio::task::spawn_blocking(read_pasteboard)
        .await
        .unwrap_or(Pasted::Text);

    match pasted {
        Pasted::Files(paths) => paths,
        Pasted::Image(png) => match write_pasted_image(&png).await {
            Ok(path) => vec![path],
            Err(e) => {
                eprintln!("pasted image not saved: {e:#}");
                Vec::new()
            }
        },
        Pasted::Text => Vec::new(),
    }
}

/// Files first, then text, then an image. Text outranks an image because a
/// spreadsheet or a Pages selection puts both on the clipboard, and pasting
/// cells as a picture of them is not what anybody meant.
#[cfg(target_os = "macos")]
fn read_pasteboard() -> Pasted {
    objc2::rc::autoreleasepool(|_| read_from(&objc2_app_kit::NSPasteboard::generalPasteboard()))
}

/// [`read_pasteboard`] over any pasteboard, so a test can hand it a private one
/// rather than the reader's clipboard.
#[cfg(target_os = "macos")]
fn read_from(pb: &objc2_app_kit::NSPasteboard) -> Pasted {
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSPasteboardTypeFileURL, NSPasteboardTypePNG,
        NSPasteboardTypeString, NSPasteboardTypeTIFF,
    };
    use objc2_foundation::{NSDictionary, NSURL};

    // SAFETY: AppKit's own constants, initialised before any code runs.
    let (file_url, png, tiff, string) = unsafe {
        (
            NSPasteboardTypeFileURL,
            NSPasteboardTypePNG,
            NSPasteboardTypeTIFF,
            NSPasteboardTypeString,
        )
    };

    // `filePathURL` because Finder can copy a file *reference* URL
    // (`file:///.file/id=…`), whose `path` is not the file's.
    let files: Vec<String> = pb
        .pasteboardItems()
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    let text = item.stringForType(file_url)?;
                    let url = NSURL::URLWithString(&text)?;
                    Some(url.filePathURL()?.path()?.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    if !files.is_empty() {
        return Pasted::Files(files);
    }
    if pb.stringForType(string).is_some() {
        return Pasted::Text;
    }
    if let Some(data) = pb.dataForType(png) {
        return Pasted::Image(data.to_vec());
    }
    // Preview and most native apps copy TIFF alone, which the API refuses.
    let converted = pb.dataForType(tiff).and_then(|data| {
        let rep = NSBitmapImageRep::imageRepWithData(&data)?;
        // SAFETY: an empty dictionary satisfies any key and value type.
        unsafe {
            rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
        }
    });
    converted.map_or(Pasted::Text, |data| Pasted::Image(data.to_vec()))
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn read_pasteboard() -> Pasted {
    Pasted::Text
}

/// Windows synthesizes CF_BITMAP for DIB clipboard formats, including Snipping Tool captures.
#[cfg(target_os = "windows")]
fn read_pasteboard() -> Pasted {
    use windows_sys::Win32::{
        Graphics::Gdi::*, System::DataExchange::*, System::Memory::*, UI::Shell::DragQueryFileW,
    };

    struct Clipboard;
    impl Drop for Clipboard {
        fn drop(&mut self) {
            unsafe {
                CloseClipboard();
            }
        }
    }
    unsafe {
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if !opened {
            return Pasted::Text;
        }
        let _clipboard = Clipboard;
        let drop = GetClipboardData(15); // CF_HDROP
        if !drop.is_null() {
            let count = DragQueryFileW(drop, u32::MAX, std::ptr::null_mut(), 0);
            let mut files = Vec::new();
            for i in 0..count {
                let size = DragQueryFileW(drop, i, std::ptr::null_mut(), 0);
                let mut path = vec![0u16; size as usize + 1];
                let copied = DragQueryFileW(drop, i, path.as_mut_ptr(), path.len() as u32);
                if copied != 0 {
                    files.push(String::from_utf16_lossy(&path[..copied as usize]));
                }
            }
            if !files.is_empty() {
                return Pasted::Files(files);
            }
        }
        if IsClipboardFormatAvailable(13) != 0 || IsClipboardFormatAvailable(1) != 0 {
            return Pasted::Text;
        }
        let format = RegisterClipboardFormatW(windows_sys::core::w!("PNG"));
        if format != 0 {
            let data = GetClipboardData(format);
            if !data.is_null() {
                let size = GlobalSize(data);
                if size > 0 && size <= MAX_UPLOAD_BYTES as usize {
                    let ptr = GlobalLock(data);
                    if !ptr.is_null() {
                        let bytes = std::slice::from_raw_parts(ptr.cast::<u8>(), size).to_vec();
                        GlobalUnlock(data);
                        if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                            return Pasted::Image(bytes);
                        }
                    }
                }
            }
        }
        let bitmap = GetClipboardData(2); // CF_BITMAP is borrowed from the clipboard.
        if bitmap.is_null() {
            return Pasted::Text;
        }
        let mut object = BITMAP::default();
        if GetObjectW(
            bitmap,
            std::mem::size_of::<BITMAP>() as i32,
            (&mut object as *mut BITMAP).cast(),
        ) == 0
        {
            return Pasted::Text;
        }
        let width = object.bmWidth;
        let height = object.bmHeight.unsigned_abs();
        let Some(size) = (width as usize)
            .checked_mul(height as usize)
            .and_then(|n| n.checked_mul(4))
        else {
            return Pasted::Text;
        };
        if width <= 0 || height == 0 || size > MAX_UPLOAD_BYTES as usize {
            return Pasted::Text;
        }
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -(height as i32);
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let dc = GetDC(std::ptr::null_mut());
        if dc.is_null() {
            return Pasted::Text;
        }
        let mut pixels = vec![0u8; size];
        let rows = GetDIBits(
            dc,
            bitmap,
            0,
            height,
            pixels.as_mut_ptr().cast(),
            &mut info,
            DIB_RGB_COLORS,
        );
        ReleaseDC(std::ptr::null_mut(), dc);
        if rows != height as i32 {
            return Pasted::Text;
        }
        for pixel in pixels.chunks_exact_mut(4) {
            pixel.swap(0, 2);
            pixel[3] = 255; // BI_RGB's fourth byte is padding, not alpha.
        }
        use image::ImageEncoder;
        let mut png = Vec::new();
        match image::codecs::png::PngEncoder::new(&mut png).write_image(
            &pixels,
            width as u32,
            height,
            image::ExtendedColorType::Rgba8,
        ) {
            Ok(()) => Pasted::Image(png),
            Err(_) => Pasted::Text,
        }
    }
}

/// How long a pasted image or an uploaded file outlives its arrival. The send
/// archives its own copy of an image, so this only has to cover a draft left
/// unsent — and, for an uploaded file, the turn that reads it.
const PASTE_RETAIN: std::time::Duration = std::time::Duration::from_secs(7 * 24 * 60 * 60);

/// Writes a pasted image where it can sit until the send copies it into the
/// session's own directory. A directory per paste, so the tray names every one
/// "Pasted image.png" and still dedupes nothing that was pasted twice.
///
/// Older pastes are swept here, on write, like the dictation recordings: a
/// send, a removed tile and a deleted session all leave the source behind.
async fn write_pasted_image(png: &[u8]) -> Result<String> {
    let root = std::env::temp_dir().join("carbon-paste");
    sweep_stale(&root).await;

    let dir = root.join(Uuid::new_v4().to_string());
    fs::create_dir_all(&dir)
        .await
        .context("could not create paste directory")?;
    let path = dir.join("Pasted image.png");
    fs::write(&path, png)
        .await
        .context("could not write pasted image")?;
    Ok(path.to_string_lossy().into_owned())
}

/// `~/.carbon/attachments/<session-id>`.
async fn attachments_path(session_id: &str) -> Result<PathBuf> {
    Ok(get_home_app_dir()
        .await?
        .join("attachments")
        .join(session_id))
}

/// [`attachments_path`], created if needed.
async fn attachments_dir(session_id: &str) -> Result<PathBuf> {
    let path = attachments_path(session_id).await?;
    fs::create_dir_all(&path).await?;
    Ok(path)
}

/// Removes every entry of `root` older than [`PASTE_RETAIN`].
async fn sweep_stale(root: &Path) {
    let Ok(mut entries) = fs::read_dir(root).await else {
        return;
    };
    while let Ok(Some(entry)) = entries.next_entry().await {
        let stale = entry
            .metadata()
            .await
            .and_then(|m| m.modified())
            .map(|t| t.elapsed().unwrap_or_default() > PASTE_RETAIN)
            .unwrap_or(false);
        if stale {
            let _ = fs::remove_dir_all(entry.path()).await;
        }
    }
}

/// The most a remote server takes per attachment. An upload rides the
/// reader's own uplink — 2.7MB/s measured over SSH to a VPS — so this is about
/// forty seconds of waiting.
pub const MAX_UPLOAD_BYTES: u64 = 100 * 1024 * 1024;

/// Where a file uploaded from another machine lands:
/// `attachments/uploads/<uuid>/<name>`, so it keeps its name. Uploaded at
/// attach time, before any session may exist, so it belongs to none — swept
/// like a pasted image instead, once a send has long since read it. The name
/// comes off the wire, so only its last component is kept.
pub async fn upload_path(name: &str) -> Result<PathBuf> {
    let name = Path::new(name).file_name().context("not a file name")?;
    let root = uploads_dir().await?;
    sweep_stale(&root).await;
    let dir = root.join(Uuid::now_v7().to_string());
    fs::create_dir_all(&dir).await?;
    Ok(dir.join(name))
}

/// Files a `carbon browser` step's picture of the agent's tab with the
/// session, where the asset protocol and a remote `/file` read both reach it.
pub(crate) async fn write_frame(session_id: &str, jpeg: &[u8]) -> Result<String> {
    anyhow::ensure!(
        jpeg.starts_with(b"\xff\xd8") && jpeg.len() as u64 <= MAX_IMAGE_BYTES,
        "not a browser frame"
    );
    let path = attachments_dir(session_id)
        .await?
        .join(format!("browser-{}.jpg", Uuid::now_v7()));
    fs::write(&path, jpeg).await?;
    Ok(path.to_string_lossy().into_owned())
}

/// Stages a canvas capture on the session's server so the normal image send can archive it.
pub(crate) async fn canvas_snapshot(png: String) -> Result<Attachment> {
    anyhow::ensure!(
        png.len() as u64 <= MAX_IMAGE_BYTES.div_ceil(3) * 4,
        "Canvas snapshot is too large"
    );
    let bytes = STANDARD.decode(png)?;
    anyhow::ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() as u64 <= MAX_IMAGE_BYTES,
        "Invalid canvas snapshot"
    );
    let path = upload_path("Canvas comment.png").await?;
    fs::write(&path, bytes).await?;
    describe(&path.to_string_lossy()).await
}

/// `attachments/uploads`, the root every [`upload_path`] sits under.
pub async fn uploads_dir() -> Result<PathBuf> {
    Ok(get_home_app_dir()
        .await?
        .join("attachments")
        .join("uploads"))
}

/// Drops a session's archived images. Called when the session itself is
/// deleted; a missing directory is the ordinary case, not an error.
pub async fn delete_session_attachments(session_id: &str) -> Result<()> {
    let path = attachments_path(session_id).await?;

    match fs::remove_dir_all(&path).await {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e).context("failed to delete session attachments"),
    }
}

/// Writes the pictures a tool handed back to disk, swapping each `data:` URL
/// for the path it landed at.
///
/// Same bargain the composer's own images make and for the same reason: the
/// session log is append-only and read whole on open, so bytes on the event are
/// paid again on every visit. The original is no substitute — a screenshot the
/// agent took lives in `/tmp` and is gone by the next boot — so this copies
/// rather than pointing at it.
///
/// Best-effort per image: one that cannot be decoded or written keeps its
/// `data:` URL, which still draws in the live transcript and costs the log entry
/// rather than the picture.
pub async fn archive_result_images(session_id: &str, images: &mut [ImageRef]) {
    if images.is_empty() {
        return;
    }

    for image in images.iter_mut() {
        // A picture named by path rather than carried as bytes — Codex's
        // `imageView` hands over the file it looked at. Copied for the same
        // reason the decoded ones are, plus one this side cannot ignore: the
        // asset protocol is scoped to `~/.carbon/attachments`, so a row pointing
        // anywhere else does not merely go stale, it refuses to load at all.
        if image.url.is_none() {
            if let Some(src) = image.path.clone() {
                archive_image_file(session_id, &src, image).await;
            }
            continue;
        }

        let Some(url) = image.url.as_deref() else {
            continue;
        };
        let Some((mime, data)) = parse_data_url(url) else {
            continue;
        };
        let Ok(bytes) = STANDARD.decode(data) else {
            continue;
        };

        // Anything the API accepts is in this table; an unknown mime keeps the
        // bytes but not a claim about what they are.
        let ext = IMAGE_TYPES
            .iter()
            .find(|(_, m)| *m == mime)
            .map(|(e, _)| *e)
            .unwrap_or("png");

        let stored = match attachments_dir(session_id).await {
            Ok(dir) => dir.join(format!("{}.{ext}", Uuid::now_v7())),
            Err(e) => {
                eprintln!("tool image not archived: {e}");
                continue;
            }
        };

        match fs::write(&stored, &bytes).await {
            Ok(()) => {
                image.path = Some(stored.to_string_lossy().into_owned());
                image.url = None;
            }
            Err(e) => eprintln!("tool image not archived: {e}"),
        }
    }
}

/// Copies a picture a tool named by path into the session's own directory.
///
/// Two things make this necessary rather than tidy. The file is the agent's to
/// delete — an `imageView` of a screenshot under `/tmp` outlives nothing — and
/// the asset protocol is scoped to `~/.carbon/attachments`, so the transcript
/// cannot load a row pointing anywhere else even while the file is still there.
///
/// A path already inside that directory is left alone: replay runs this again
/// over its own output, and copying each time would grow a file per open.
/// Best-effort like its caller, and the failure is the honest one — the row
/// keeps the original path, which draws nothing but says where the picture was.
async fn archive_image_file(session_id: &str, src: &str, image: &mut ImageRef) {
    let Ok(dir) = attachments_dir(session_id).await else {
        return;
    };
    if std::path::Path::new(src).starts_with(&dir) {
        return;
    }

    let ext = std::path::Path::new(src)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png");
    let stored = dir.join(format!("{}.{ext}", Uuid::now_v7()));

    match fs::copy(src, &stored).await {
        Ok(_) => image.path = Some(stored.to_string_lossy().into_owned()),
        Err(e) => eprintln!("tool image not archived: {e}"),
    }
}

/// Splits `data:<mime>;base64,<payload>`. Anything else is not ours to decode.
fn parse_data_url(url: &str) -> Option<(&str, &str)> {
    let rest = url.strip_prefix("data:")?;
    let (mime, payload) = rest.split_once(",")?;
    Some((mime.strip_suffix(";base64")?, payload))
}

/// Folds the attached paths into the prompt: images encoded and archived, files
/// appended as mentions.
///
/// An image is **copied** into the app's own directory before its path is
/// recorded. The transcript renders that copy, so a screenshot attached from
/// `~/Downloads` and deleted an hour later still draws — the alternative,
/// persisting the base64 on the event, would put megabytes into an append-only
/// log that is read whole every time the session is opened.
///
/// A file is *not* copied: its mention has to resolve for the model, and the
/// point of the path is that it names the real file in the real tree.
/// `harness` decides how a non-image attachment is named, and the difference is
/// whether the CLI has a parser for it. Claude Code expands `@/abs/path` into
/// the file's contents before the model turn, with no tool call on the wire —
/// which is what makes a 40MB CSV cost a path rather than a context window.
/// Neither other harness has such a parser, so the same string arrives as
/// literal punctuation the model has to guess the meaning of. Named in prose
/// there instead, which any model can read and act on with its own tools.
pub async fn prepare(
    session_id: &str,
    prompt: &str,
    paths: &[String],
    harness: Harness,
) -> Result<Prepared> {
    if paths.is_empty() {
        return Ok(Prepared {
            text: prompt.to_string(),
            images: Vec::new(),
        });
    }

    let mut images = Vec::new();
    let mut mentions = Vec::new();

    for path in paths {
        let Ok(attachment) = describe(path).await else {
            continue;
        };

        if !attachment.is_image {
            mentions.push(if harness.caps().expands_at_mentions {
                format!("@{path}")
            } else {
                format!("Attached file: {path}")
            });
            continue;
        }

        images.push(store_image(session_id, path, attachment.mime_type).await?);
    }

    // One newline, not two. This text is what the transcript renders, and it
    // renders `whitespace-pre-wrap` — a blank line here draws as a gap under the
    // message with no margin or padding anywhere that explains it.
    // One line each where they are prose and one run where they are mentions:
    // `@a @b` reads as a list, `Attached file: /a Attached file: /b` does not.
    let joined = if harness.caps().expands_at_mentions {
        mentions.join(" ")
    } else {
        mentions.join("\n")
    };

    let text = match (prompt.trim().is_empty(), mentions.is_empty()) {
        (_, true) => prompt.to_string(),
        (true, false) => joined,
        (false, false) => format!("{prompt}\n{joined}"),
    };

    Ok(Prepared { text, images })
}

/// Copies one image into the session's attachments and reads it for the wire.
async fn store_image(
    session_id: &str,
    path: &str,
    mime_type: Option<String>,
) -> Result<PreparedImage> {
    let bytes = fs::read(path).await.context("could not read image")?;
    let ext = Path::new(path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("png")
        .to_ascii_lowercase();
    let stored = attachments_dir(session_id)
        .await?
        .join(format!("{}.{ext}", Uuid::now_v7()));
    fs::write(&stored, &bytes).await?;

    Ok(PreparedImage {
        stored_path: stored.to_string_lossy().into_owned(),
        mime_type: mime_type.unwrap_or_else(|| "image/png".to_string()),
        data: STANDARD.encode(&bytes),
    })
}

/// Stores each annotation's crop after the `taken` images already prepared,
/// and answers the annotations pointing at where theirs landed. A crop that
/// cannot be read costs its picture, never the prompt. A source path inside
/// the repository `cwd` belongs to is made relative to its checkout.
pub async fn prepare_annotations(
    session_id: &str,
    annotations: &[AnnotationInput],
    taken: usize,
    cwd: Option<&Path>,
) -> (Vec<Annotation>, Vec<PreparedImage>) {
    let mut images = Vec::new();
    let mut out = Vec::new();
    for a in annotations {
        let mut source = a.source.clone();
        if let (Some(source), Some(cwd)) = (source.as_mut(), cwd) {
            if let Some(relative) = repo_relative(&source.file, cwd).await {
                source.file = relative;
            }
        }
        let mut image = None;
        if let Some(path) = a.image_path.as_deref() {
            let mime = image_mime(Path::new(path)).map(str::to_string);
            match store_image(session_id, path, mime).await {
                Ok(prepared) => {
                    image = Some((taken + images.len()) as u32);
                    images.push(prepared);
                }
                Err(e) => eprintln!("[annotation crop err] {e:#}"),
            }
        }
        out.push(Annotation {
            note: a.note.clone(),
            url: a.url.clone(),
            title: a.title.clone(),
            target: a.target.clone(),
            rect: a.rect,
            source,
            image,
        });
    }
    (out, images)
}

/// `file` from the root of the session's repository, or `None` to leave it
/// as the page gave it. Decided on the path's text alone, never by looking at
/// where it points, since the page chose it.
///
/// An absolute path counts when it lies in one of the repository's checkouts:
/// the dev server may run from the main checkout while the agent works in a
/// worktree, and the path would send it to edit the other copy. Any other
/// path is from the dev server's root, and counts when exactly one file in
/// the repository ends with it, since a monorepo app's root is not the
/// repository's.
async fn repo_relative(file: &str, cwd: &Path) -> Option<String> {
    let path = Path::new(file.strip_prefix("file://").unwrap_or(file));
    let plain = |p: &Path| p.components().all(|c| matches!(c, std::path::Component::Normal(_)));
    let cwd = cwd.to_string_lossy();
    let suffix = match path.strip_prefix("/") {
        Ok(rest) => {
            let roots = crate::git::checkout_roots(&cwd).await;
            let inside = roots.iter().filter_map(|root| path.strip_prefix(root).ok()).min_by_key(|rest| rest.as_os_str().len());
            if let Some(inside) = inside {
                return plain(inside).then(|| inside.to_string_lossy().into_owned());
            }
            rest
        }
        Err(_) => path,
    };
    if suffix.as_os_str().is_empty() || !plain(suffix) {
        return None;
    }
    let found = crate::git::tracked_ending_with(&cwd, &suffix.to_string_lossy()).await;
    match found.as_slice() {
        [only] => Some(only.clone()),
        _ => None,
    }
}

/// `src/Hero.tsx:42:7, in <Hero> ← <Landing>`, as the note and the pill say it.
fn source_line(source: &AnnotationSource) -> String {
    let mut out = source.file.clone();
    if let Some(line) = source.line {
        out.push_str(&format!(":{line}"));
        if let Some(column) = source.column {
            out.push_str(&format!(":{column}"));
        }
    }
    if !source.components.is_empty() {
        let chain: Vec<String> = source.components.iter().map(|c| format!("<{c}>")).collect();
        out.push_str(&format!(", in {}", chain.join(" ← ")));
    }
    out
}

/// What the agent is told about the annotations, appended to the prompt the
/// child gets and never to the logged text, which the pill draws instead.
/// Images are numbered among all of the message's, counting from one.
pub fn annotations_note(annotations: &[Annotation]) -> String {
    if annotations.is_empty() {
        return String::new();
    }
    let mut lines = vec![format!(
        "Annotations ({}). Each selection includes its source and bounds. Crops are attached as numbered images.",
        annotations.len()
    )];
    for (i, a) in annotations.iter().enumerate() {
        let r = a.rect;
        let size = format!(
            "{}×{} at ({}, {})",
            r.width.round(),
            r.height.round(),
            r.x.round(),
            r.y.round()
        );
        let what = match &a.target {
            AnnotationTarget::Element {
                selector,
                tag,
                text,
            } => {
                let text = if text.is_empty() {
                    String::new()
                } else {
                    format!(" \"{text}\"")
                };
                format!("element `{selector}` (<{tag}>{text}), {size}")
            }
            AnnotationTarget::Region => format!("region {size}"),
            AnnotationTarget::Page => format!("the visible page, {size}"),
        };
        let image = a
            .image
            .map(|n| format!(", image {}", n + 1))
            .unwrap_or_default();
        lines.push(format!("{}. {what} on {}{image}", i + 1, a.url));
        if let Some(source) = &a.source {
            lines.push(format!("   Source: {}", source_line(source)));
        }
        let note = a.note.trim();
        if !note.is_empty() {
            lines.push(format!("   Note: {}", note.replace('\n', "\n   ")));
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Files outrank text, text outranks an image, and TIFF comes back as PNG.
    /// On a private pasteboard, so running it leaves the clipboard alone.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_paste_takes_files_then_text_then_an_image() {
        use objc2_app_kit::{
            NSBitmapImageRep, NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypeString,
            NSPasteboardTypeTIFF,
        };
        use objc2_foundation::{NSData, NSString};

        const PNG_1PX: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        let png = NSData::with_bytes(&STANDARD.decode(PNG_1PX).unwrap());
        let tiff = NSBitmapImageRep::imageRepWithData(&png)
            .and_then(|rep| rep.TIFFRepresentation())
            .expect("tiff");

        let pb = NSPasteboard::pasteboardWithUniqueName();
        pb.clearContents();
        unsafe {
            pb.setData_forType(Some(&tiff), NSPasteboardTypeTIFF);
        }
        match read_from(&pb) {
            Pasted::Image(bytes) => assert!(bytes.starts_with(b"\x89PNG")),
            other => panic!("expected an image, got {other:?}"),
        }

        unsafe {
            pb.setString_forType(&NSString::from_str("a1\tb1"), NSPasteboardTypeString);
        }
        assert_eq!(read_from(&pb), Pasted::Text);

        unsafe {
            pb.setString_forType(
                &NSString::from_str("file:///tmp/a%20b.txt"),
                NSPasteboardTypeFileURL,
            );
        }
        assert_eq!(read_from(&pb), Pasted::Files(vec!["/tmp/a b.txt".into()]));
    }

    /// A file is named the way the CLI reading it can act on.
    ///
    /// Claude Code's own parser expands `@/abs/path` into the file's contents
    /// before the model turn, with no tool call on the wire — which is what
    /// makes a 40MB CSV cost a path rather than a context window. Neither other
    /// harness has such a parser, so the same string reaches the model as
    /// literal punctuation it has to guess the meaning of, and prose it can act
    /// on with its own tools is the honest substitute.
    ///
    /// Run against a temp file rather than a fixture: the branch is about the
    /// *text*, and a path that does not exist is skipped before it reaches it.
    #[tokio::test]
    async fn a_file_is_named_the_way_its_harness_can_read_it() {
        let dir = std::env::temp_dir().join(format!("carbon-att-{}", Uuid::now_v7()));
        fs::create_dir_all(&dir).await.expect("temp dir");
        let file = dir.join("rows.csv");
        fs::write(&file, b"a,b\n1,2\n").await.expect("temp file");
        let path = file.to_string_lossy().into_owned();

        let claude = prepare("s", "look at this", &[path.clone()], Harness::ClaudeCode)
            .await
            .expect("prepared");
        assert_eq!(claude.text, format!("look at this\n@{path}"));

        for harness in [Harness::Pi, Harness::Codex] {
            let other = prepare("s", "look at this", &[path.clone()], harness)
                .await
                .expect("prepared");

            assert_eq!(
                other.text,
                format!("look at this\nAttached file: {path}"),
                "{harness:?} expands no mention, so punctuation says nothing"
            );
        }

        let _ = fs::remove_dir_all(&dir).await;
    }

    /// The mapper writes these and this reads them back, so the two halves of
    /// one round trip are pinned together. A `url` source — an API shape the CLI
    /// has never sent — must not be mistaken for one of ours and decoded.
    #[test]
    fn reads_back_the_data_urls_the_mapper_writes() {
        assert_eq!(
            parse_data_url("data:image/png;base64,iVBOR"),
            Some(("image/png", "iVBOR"))
        );
        assert_eq!(parse_data_url("data:image/png,iVBOR"), None);
        assert_eq!(parse_data_url("https://example.com/a.png"), None);
        assert_eq!(parse_data_url("data:image/png;base64"), None);
    }

    /// Each annotation names what it points at, where, its image among the
    /// message's, and its note; one without a crop names no image.
    #[test]
    fn annotations_note_names_target_image_and_note() {
        let rect = crate::events::AnnotationRect {
            x: 10.4,
            y: 20.0,
            width: 300.0,
            height: 40.6,
        };
        let note = annotations_note(&[
            Annotation {
                note: "Make it bigger\nand bolder".into(),
                url: "https://carbonhq.sh/".into(),
                title: "Carbon".into(),
                target: AnnotationTarget::Element {
                    selector: "main > h1".into(),
                    tag: "h1".into(),
                    text: "Orchestrate agents".into(),
                },
                rect,
                source: Some(AnnotationSource {
                    file: "src/Hero.tsx".into(),
                    line: Some(42),
                    column: Some(7),
                    components: vec!["Hero".into(), "Landing".into()],
                }),
                image: Some(1),
            },
            Annotation {
                note: "".into(),
                url: "https://carbonhq.sh/docs".into(),
                title: String::new(),
                target: AnnotationTarget::Region,
                rect,
                source: None,
                image: None,
            },
        ]);
        assert_eq!(
            note,
            "Annotations (2). Each selection includes its source and bounds. Crops are attached as numbered images.\n\
             1. element `main > h1` (<h1> \"Orchestrate agents\"), 300×41 at (10, 20) on https://carbonhq.sh/, image 2\n\
             \u{20}  Source: src/Hero.tsx:42:7, in <Hero> ← <Landing>\n\
             \u{20}  Note: Make it bigger\n   and bolder\n\
             2. region 300×41 at (10, 20) on https://carbonhq.sh/docs"
        );
        assert_eq!(annotations_note(&[]), "");
    }

    /// A send from before annotations carries none, and one from now carries
    /// the crop's path on the way in and an image index on the way out.
    #[test]
    fn annotation_wire_shapes() {
        let input: AnnotationInput = serde_json::from_str(
            r#"{"note":"n","url":"u","target":{"kind":"element","selector":"a","tag":"a","text":"t"},"rect":{"x":1,"y":2,"width":3,"height":4},"imagePath":"/tmp/c.png"}"#,
        )
        .unwrap();
        assert_eq!(input.image_path.as_deref(), Some("/tmp/c.png"));
        let page: AnnotationTarget = serde_json::from_str(r#"{"kind":"page"}"#).unwrap();
        assert_eq!(page, AnnotationTarget::Page);
    }

    /// A repository with a worktree, its files committed: `apps/web/src/Hero.tsx`,
    /// a bracketed route, and `Same.tsx` twice.
    fn repo_with_worktree() -> (PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!("carbon-source-{}", Uuid::now_v7()));
        let main = root.join("proj");
        for file in ["apps/web/src/Hero.tsx", "apps/web/app/[slug]/page.tsx", "a/src/Same.tsx", "b/src/Same.tsx"] {
            std::fs::create_dir_all(main.join(file).parent().unwrap()).unwrap();
            std::fs::write(main.join(file), "").unwrap();
        }
        let git = |at: &Path, args: &[&str]| {
            let out = std::process::Command::new("git").args(args).current_dir(at).output().unwrap();
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        };
        git(&main, &["init", "-q"]);
        git(&main, &["add", "-A"]);
        git(&main, &["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "x"]);
        let tree = root.join("tree");
        git(&main, &["worktree", "add", "-q", tree.to_str().unwrap()]);
        (main, tree)
    }

    /// A path into the main checkout reaches a worktree session relative, and
    /// the reverse; a path in no checkout of it is read as server-relative;
    /// one that climbs out is left alone.
    #[tokio::test]
    async fn absolute_source_paths_are_relative_to_the_sessions_repository() {
        let (main, tree) = repo_with_worktree();
        let hero = main.join("apps/web/src/Hero.tsx");
        assert_eq!(repo_relative(hero.to_str().unwrap(), &tree).await.as_deref(), Some("apps/web/src/Hero.tsx"));
        let real = std::fs::canonicalize(&hero).unwrap();
        assert_eq!(repo_relative(&format!("file://{}", real.display()), &tree).await.as_deref(), Some("apps/web/src/Hero.tsx"));
        let ours = tree.join("apps/web/src/Hero.tsx");
        assert_eq!(repo_relative(ours.to_str().unwrap(), &main).await.as_deref(), Some("apps/web/src/Hero.tsx"));
        assert_eq!(repo_relative("/src/Hero.tsx", &tree).await.as_deref(), Some("apps/web/src/Hero.tsx"));
        assert_eq!(repo_relative("/elsewhere/repo/x.ts", &tree).await, None);
        let climbing = format!("{}/apps/../../x.ts", main.display());
        assert_eq!(repo_relative(&climbing, &tree).await, None);
        std::fs::remove_dir_all(main.parent().unwrap()).unwrap();
    }

    /// A path from a dev server's root is placed by the one file it ends
    /// with, an untracked one included, and left alone where none or several do.
    #[tokio::test]
    async fn server_relative_source_paths_find_their_file() {
        let (main, tree) = repo_with_worktree();
        assert_eq!(repo_relative("src/Hero.tsx", &main).await.as_deref(), Some("apps/web/src/Hero.tsx"));
        assert_eq!(repo_relative("app/[slug]/page.tsx", &tree).await.as_deref(), Some("apps/web/app/[slug]/page.tsx"));
        assert_eq!(repo_relative("src/Same.tsx", &main).await, None);
        assert_eq!(repo_relative("src/Missing.tsx", &main).await, None);
        assert_eq!(repo_relative("../src/Hero.tsx", &main).await, None);
        std::fs::write(main.join("apps/web/src/New.tsx"), "").unwrap();
        assert_eq!(repo_relative("src/New.tsx", &main).await.as_deref(), Some("apps/web/src/New.tsx"));
        std::fs::remove_dir_all(main.parent().unwrap()).unwrap();
    }
}

/// Writes into the real `~/.carbon/attachments`, so it's `#[ignore]`d:
/// `cargo test -- --ignored archives_an_image_result` when changing the archive
/// path or the `data:` URL the mapper mints.
#[cfg(test)]
mod archive_tests {
    use super::*;

    #[tokio::test]
    #[ignore]
    async fn archives_an_image_result() {
        // A 1x1 GIF, so the extension picked from the mime is visible in the
        // filename rather than defaulting to the same `png` either path gives.
        const GIF: &str = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
        let session = format!("test-{}", Uuid::now_v7());

        let mut images = vec![ImageRef {
            path: None,
            url: Some(format!("data:image/gif;base64,{GIF}")),
            mime_type: Some("image/gif".to_string()),
        }];
        archive_result_images(&session, &mut images).await;

        let stored = images[0].path.as_deref().expect("not archived");
        assert!(
            stored.ends_with(".gif"),
            "{stored} took the wrong extension"
        );
        assert!(images[0].url.is_none(), "the bytes outlived the archive");
        assert_eq!(
            fs::read(stored).await.unwrap(),
            STANDARD.decode(GIF).unwrap()
        );

        delete_session_attachments(&session).await.unwrap();
    }

    /// Codex names a picture by path instead of carrying its bytes, and the
    /// asset protocol is scoped to `~/.carbon/attachments` — so a row left
    /// pointing at the original does not go stale later, it fails to load now.
    #[tokio::test]
    #[ignore]
    async fn archives_an_image_named_by_path() {
        let session = format!("test-{}", Uuid::now_v7());
        let src = std::env::temp_dir().join(format!("{}.png", Uuid::now_v7()));
        fs::write(&src, b"not really a png").await.unwrap();

        let mut images = vec![ImageRef {
            path: Some(src.to_string_lossy().into_owned()),
            url: None,
            mime_type: None,
        }];
        archive_result_images(&session, &mut images).await;

        let stored = images[0].path.as_deref().expect("not archived");
        assert_ne!(stored, src.to_string_lossy(), "the row kept the original");
        assert!(stored.ends_with(".png"), "{stored} lost its extension");
        assert_eq!(fs::read(stored).await.unwrap(), b"not really a png");

        // Replay runs this again over its own output. Copying each time would
        // grow one file per open.
        let once = stored.to_string();
        archive_result_images(&session, &mut images).await;
        assert_eq!(images[0].path.as_deref(), Some(once.as_str()));

        fs::remove_file(&src).await.ok();
        delete_session_attachments(&session).await.unwrap();
    }
}

/// Clipboard owners can stall; a paste must still let the composer accept text.
#[cfg(target_os = "linux")]
async fn clipboard_output(wayland: bool, target: &str) -> Option<Vec<u8>> {
    let mut command = tokio::process::Command::new(if wayland { "wl-paste" } else { "xclip" });
    if wayland {
        command.args(["--no-newline", "--type", target]);
    } else {
        command.args(["-selection", "clipboard", "-out", "-target", target]);
    }
    let output = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        command.kill_on_drop(true).output(),
    )
    .await
    .ok()?
    .ok()?;
    output.status.success().then_some(output.stdout)
}

#[cfg(target_os = "linux")]
async fn read_linux_clipboard() -> Pasted {
    let wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
    let mut list = tokio::process::Command::new(if wayland { "wl-paste" } else { "xclip" });
    if wayland {
        list.arg("--list-types");
    } else {
        list.args(["-selection", "clipboard", "-out", "-target", "TARGETS"]);
    }
    let Ok(Ok(output)) = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        list.kill_on_drop(true).output(),
    )
    .await
    else {
        return Pasted::Text;
    };
    if !output.status.success() {
        return Pasted::Text;
    }
    let types = String::from_utf8_lossy(&output.stdout);
    let has = |target: &str| types.lines().any(|line| line.trim() == target);
    for target in ["x-special/gnome-copied-files", "text/uri-list"] {
        if has(target) {
            if let Some(bytes) = clipboard_output(wayland, target).await {
                let paths = clipboard_file_paths(&String::from_utf8_lossy(&bytes));
                if !paths.is_empty() {
                    return Pasted::Files(paths);
                }
            }
        }
    }
    if types
        .lines()
        .any(|t| t.starts_with("text/plain") || matches!(t, "UTF8_STRING" | "STRING" | "TEXT"))
    {
        return Pasted::Text;
    }
    if has("image/png") {
        if let Some(bytes) = clipboard_output(wayland, "image/png").await {
            if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                return Pasted::Image(bytes);
            }
        }
    }
    Pasted::Text
}

/// URI lists may name remote hosts; only local files can be handed to the agent.
#[cfg(target_os = "linux")]
fn clipboard_file_paths(list: &str) -> Vec<String> {
    list.lines()
        .filter_map(|line| {
            let uri = line.trim().strip_prefix("file://")?;
            let path = if uri.starts_with('/') {
                uri
            } else {
                uri.strip_prefix("localhost")
                    .filter(|p| p.starts_with('/'))?
            };
            let mut bytes = Vec::new();
            let mut rest = path.as_bytes();
            while let Some((&byte, tail)) = rest.split_first() {
                if byte == b'%' {
                    let hex = std::str::from_utf8(rest.get(1..3)?).ok()?;
                    bytes.push(u8::from_str_radix(hex, 16).ok()?);
                    rest = &rest[3..];
                } else {
                    bytes.push(byte);
                    rest = tail;
                }
            }
            let path = String::from_utf8(bytes).ok()?;
            (Path::new(&path).is_absolute() && !path.contains('\0')).then_some(path)
        })
        .collect()
}

#[cfg(all(test, target_os = "linux"))]
mod linux_clipboard_tests {
    use super::*;

    #[test]
    fn accepts_local_file_uris_and_decodes_without_treating_plus_as_space() {
        assert_eq!(clipboard_file_paths("copy\nfile:///tmp/a%20b+c\r\nfile://localhost/tmp/d\nfile://remote/tmp/e\nfile:///bad%00path\nfile:///bad%zz"), vec!["/tmp/a b+c", "/tmp/d"]);
    }
}
