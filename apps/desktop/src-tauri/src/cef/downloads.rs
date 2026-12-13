use cef::*;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};
use tauri::{Emitter, Manager};
use tauri_plugin_opener::OpenerExt;
use tempfile::TempDir;
use uuid::Uuid;

type Key = (i32, u32);

#[derive(Default)]
struct Downloads {
    items: HashMap<Key, Download>,
    closing: HashMap<i32, Box<dyn FnOnce()>>,
}

thread_local! {
    static DOWNLOADS: RefCell<Downloads> = RefCell::default();
}

struct Download {
    entry: Entry,
    file: Destination,
    progress: Option<i32>,
    callback: Option<DownloadItemCallback>,
    stop: Option<Stop>,
}

#[derive(Clone, Copy)]
enum Stop {
    Cancel,
    TabClosed,
}

impl Stop {
    fn update(self) -> Update {
        match self {
            Self::Cancel => Update::Canceled,
            Self::TabClosed => Update::Failed {
                error: "The browser tab closed before the download finished.".into(),
            },
        }
    }
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(tag = "state", rename_all = "camelCase")]
enum Update {
    Receiving {
        progress: Option<i32>,
    },
    Saved {
        path: PathBuf,
        size: u64,
        available: bool,
    },
    Failed {
        error: String,
    },
    Canceled,
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    session_id: String,
    id: Uuid,
    name: String,
    url: String,
    at: i64,
    #[serde(flatten)]
    update: Update,
}

#[derive(Default)]
struct History {
    active: HashMap<Uuid, Entry>,
    finished: Option<Vec<Entry>>,
}

static HISTORY: LazyLock<Mutex<History>> = LazyLock::new(|| Mutex::new(History::default()));

impl History {
    fn finished(&mut self, path: &Path) -> io::Result<&mut Vec<Entry>> {
        if self.finished.is_none() {
            self.finished = Some(match fs::read(path) {
                Ok(bytes) => serde_json::from_slice(&bytes)?,
                Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
                Err(error) => return Err(error),
            });
        }
        Ok(self.finished.as_mut().unwrap())
    }

    fn finish(&mut self, path: &Path, entry: Entry) -> io::Result<()> {
        self.active.remove(&entry.id);
        let finished = self.finished(path)?;
        finished.insert(0, entry);
        write_history(path, finished)
    }

    fn remove(&mut self, path: &Path, id: Uuid) -> io::Result<()> {
        let finished = self.finished(path)?;
        if let Some(index) = finished.iter().position(|entry| entry.id == id) {
            let entry = finished.remove(index);
            if let Err(error) = write_history(path, finished) {
                finished.insert(index, entry);
                return Err(error);
            }
        }
        Ok(())
    }
}

fn history_path() -> PathBuf {
    super::browser_dir().join("carbon-downloads.json")
}

fn write_history(path: &Path, entries: &[Entry]) -> io::Result<()> {
    let parent = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
    fs::create_dir_all(parent)?;
    crate::store::write_private_atomic(path, &serde_json::to_vec(entries)?)
}

impl Entry {
    fn publish(&self, update: Update) {
        let entry = Self {
            update,
            ..self.clone()
        };
        {
            let mut history = HISTORY.lock().unwrap();
            if matches!(entry.update, Update::Receiving { .. }) {
                history.active.insert(entry.id, entry.clone());
            } else if let Err(error) = history.finish(&history_path(), entry.clone()) {
                eprintln!("cef: could not save browser download history: {error}");
            }
        }
        if let Some(app) = super::APP.get() {
            let _ = app.emit("browser_download", entry);
        }
    }
}

pub(super) fn list() -> Result<Vec<Entry>, String> {
    let mut entries = {
        let mut history = HISTORY.lock().unwrap();
        let mut entries: Vec<_> = history.active.values().cloned().collect();
        entries.extend(
            history
                .finished(&history_path())
                .map_err(|error| error.to_string())?
                .iter()
                .cloned(),
        );
        entries
    };
    for entry in &mut entries {
        if let Update::Saved {
            path, available, ..
        } = &mut entry.update
        {
            *available = path.is_file();
        }
    }
    entries.sort_unstable_by(|a, b| b.id.cmp(&a.id));
    Ok(entries)
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Action {
    Folder,
    Open { id: Uuid },
    Reveal { id: Uuid },
    Remove { id: Uuid },
}

pub(super) fn action(app: &tauri::AppHandle, action: Action) -> Result<(), String> {
    let open = matches!(action, Action::Open { .. } | Action::Folder);
    let path = match action {
        Action::Folder => app
            .path()
            .download_dir()
            .map_err(|error| error.to_string())?,
        Action::Open { id } | Action::Reveal { id } => {
            let mut history = HISTORY.lock().unwrap();
            history
                .finished(&history_path())
                .map_err(|error| error.to_string())?
                .iter()
                .find_map(|entry| match &entry.update {
                    Update::Saved { path, .. } if entry.id == id && path.is_file() => {
                        Some(path.clone())
                    }
                    _ => None,
                })
                .ok_or("File moved or deleted")?
        }
        Action::Remove { id } => {
            return HISTORY
                .lock()
                .unwrap()
                .remove(&history_path(), id)
                .map_err(|error| error.to_string());
        }
    };
    if open {
        app.opener().open_path(path.to_string_lossy(), None::<&str>)
    } else {
        app.opener().reveal_item_in_dir(path)
    }
    .map_err(|error| error.to_string())
}

impl Download {
    fn request_stop(&mut self, reason: Stop) -> Option<DownloadItemCallback> {
        self.stop.get_or_insert(reason);
        self.callback.take()
    }
}

wrap_download_handler! {
    pub(super) struct CarbonDownload {
        session: String,
        tab: i32,
    }

    impl DownloadHandler {
        fn can_download(
            &self,
            _browser: Option<&mut Browser>,
            _url: Option<&CefString>,
            _request_method: Option<&CefString>,
        ) -> i32 {
            1
        }

        fn on_before_download(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            suggested_name: Option<&CefString>,
            callback: Option<&mut BeforeDownloadCallback>,
        ) -> i32 {
            let (Some(item), Some(callback)) = (item, callback) else { return 1 };
            let key = (self.tab, item.id());
            if DOWNLOADS.with_borrow(|downloads| downloads.closing.contains_key(&self.tab)) {
                return 1;
            }
            // Chromium can restart the same download after a dropped connection.
            let retry = DOWNLOADS.with_borrow(|downloads| {
                downloads.items.get(&key).map(|download| {
                    download.file.staged.to_str()
                        .filter(|_| download.stop.is_none())
                        .map(CefString::from)
                })
            });
            if let Some(path) = retry {
                if let Some(path) = path {
                    callback.cont(Some(&path), 0);
                }
                return 1;
            }

            let suggested = suggested_name.map(CefString::to_string).unwrap_or_default();
            let name = Path::new(&suggested)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("download");
            #[cfg(windows)]
            let safe_name = safe_windows_name(name);
            #[cfg(windows)]
            let name = safe_name.as_str();
            let entry = Entry {
                session_id: self.session.clone(),
                id: Uuid::now_v7(),
                name: name.to_owned(),
                url: CefString::from(&item.original_url()).to_string(),
                at: chrono::Utc::now().timestamp_millis(),
                update: Update::Receiving { progress: None },
            };
            let Some(app) = super::APP.get() else { return 1 };
            let file = app.path().download_dir()
                .map_err(io::Error::other)
                .and_then(|folder| Destination::prepare(folder.join(name)));
            let file = match file {
                Ok(file) => file,
                Err(error) => {
                    let error = format!("Couldn’t write to your Downloads folder. {error}");
                    entry.publish(Update::Failed { error });
                    return 1;
                }
            };
            let Some(path) = file.staged.to_str().map(CefString::from) else {
                entry.publish(Update::Failed { error: "The Downloads folder path contains an unsupported file name.".into() });
                return 1;
            };
            let download = Download {
                entry,
                file,
                progress: None,
                callback: None,
                stop: None,
            };
            download.entry.publish(Update::Receiving { progress: None });
            DOWNLOADS.with_borrow_mut(|downloads| downloads.items.insert(key, download));
            callback.cont(Some(&path), 0);
            1
        }

        fn on_download_updated(
            &self,
            _browser: Option<&mut Browser>,
            item: Option<&mut DownloadItem>,
            callback: Option<&mut DownloadItemCallback>,
        ) {
            let Some(item) = item.filter(|item| item.is_valid() != 0) else { return };
            let key = (self.tab, item.id());
            if item.is_complete() != 0 || item.is_interrupted() != 0 || item.is_canceled() != 0 {
                finish(key, item);
                return;
            }

            let progress = match item.percent_complete() {
                value @ 0..=100 => Some(value),
                _ => None,
            };
            let pending_cancel = DOWNLOADS.with_borrow_mut(|downloads| {
                let download = downloads.items.get_mut(&key)?;
                if download.callback.is_none() {
                    download.callback = callback.cloned();
                }
                if download.stop.is_some() {
                    return download.callback.take();
                }
                if download.progress != progress {
                    download.progress = progress;
                    download.entry.publish(Update::Receiving { progress });
                }
                None
            });
            if let Some(callback) = pending_cancel {
                callback.cancel();
            }
        }
    }
}

fn finish(key: Key, item: &DownloadItem) {
    let Some(mut download) = DOWNLOADS.with_borrow_mut(|downloads| downloads.items.remove(&key))
    else {
        return;
    };
    if let Some(reason) = download.stop {
        download.entry.publish(reason.update());
    } else if item.is_canceled() != 0 {
        download.entry.publish(Update::Canceled);
    } else if item.is_complete() != 0 {
        let full_path = CefString::from(&item.full_path()).to_string();
        match download.file.commit(Path::new(&full_path)) {
            Ok(path) => {
                if let Some(name) = path.file_name().and_then(|name| name.to_str()) {
                    download.entry.name = name.to_owned();
                }
                let size = fs::metadata(&path)
                    .map(|metadata| metadata.len())
                    .unwrap_or_else(|_| item.received_bytes().max(0) as u64);
                download.entry.publish(Update::Saved {
                    path,
                    size,
                    available: true,
                });
            }
            Err(error) => {
                let error = format!("Couldn’t save the file. {error}");
                download.entry.publish(Update::Failed { error });
            }
        }
    } else {
        download.entry.publish(Update::Failed {
            error: "The download was interrupted. Try downloading the file again.".into(),
        });
    }
    drop(download);
    let tab = key.0;
    if DOWNLOADS.with_borrow(|downloads| downloads.closing.contains_key(&tab)) {
        let _ = super::on_main(move || close_if_ready(tab));
    }
}

struct Destination {
    path: PathBuf,
    staged: PathBuf,
    _directory: TempDir,
}

impl Destination {
    fn prepare(path: PathBuf) -> io::Result<Self> {
        let folder = path.parent().ok_or(io::ErrorKind::InvalidInput)?;
        let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
        fs::create_dir_all(folder)?;
        // CEF writes directly to its target path. A sibling staging directory
        // lets us publish the complete file with a same-volume rename.
        let directory = tempfile::Builder::new()
            .prefix(".carbon-download-")
            .tempdir_in(folder)?;
        let staged = directory.path().join(name);
        Ok(Self {
            path,
            staged,
            _directory: directory,
        })
    }

    fn commit(&self, cef_path: &Path) -> io::Result<PathBuf> {
        if cef_path != self.staged {
            return Err(io::Error::other(
                "Chromium returned an unexpected download path.",
            ));
        }
        let mut path = self.path.clone();
        let mut stem = self
            .path
            .file_stem()
            .and_then(|name| name.to_str())
            .ok_or(io::ErrorKind::InvalidInput)?;
        let mut extension = self
            .path
            .extension()
            .and_then(|extension| extension.to_str());
        let mut copy = 0_u64;
        loop {
            let error = match rename_exclusive(&self.staged, &path) {
                Ok(()) => return Ok(path),
                Err(error) => error,
            };
            match error.kind() {
                io::ErrorKind::AlreadyExists => copy += 1,
                _ if copy > 0 && name_too_long(&error, &path) => {
                    if let Some((end, _)) = stem.char_indices().next_back() {
                        stem = &stem[..end];
                    } else if let Some(ext) = extension {
                        extension = ext.char_indices().next_back().map(|(end, _)| &ext[..end]);
                    } else {
                        return Err(error);
                    }
                }
                _ => return Err(error),
            }
            let name = match extension {
                Some(ext) => format!("{stem} ({copy}).{ext}"),
                None => format!("{stem} ({copy})"),
            };
            path.set_file_name(name);
        }
    }
}

#[cfg(unix)]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE).map_err(io::Error::from)
}

#[cfg(target_os = "windows")]
fn rename_exclusive(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{MoveFileExW, MOVEFILE_WRITE_THROUGH};
    let from = from.canonicalize()?;
    let to = to.parent().ok_or(io::ErrorKind::InvalidInput)?.canonicalize()?
        .join(to.file_name().ok_or(io::ErrorKind::InvalidInput)?);
    let from: Vec<u16> = from.as_os_str().encode_wide().chain(Some(0)).collect();
    let to: Vec<u16> = to.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), MOVEFILE_WRITE_THROUGH) } != 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn name_too_long(error: &io::Error, _path: &Path) -> bool {
    #[cfg(unix)]
    { error.raw_os_error() == Some(libc::ENAMETOOLONG) }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::Foundation::{ERROR_FILENAME_EXCED_RANGE, ERROR_INVALID_NAME};

        // MoveFileExW can report INVALID_NAME for a component over NTFS's UTF-16 limit.
        match error.raw_os_error().map(|code| code as u32) {
            Some(ERROR_FILENAME_EXCED_RANGE) => true,
            Some(ERROR_INVALID_NAME) => _path.file_name().is_some_and(|name| name.encode_wide().count() > 255),
            _ => false,
        }
    }
}

/// A server's suggested filename cannot name a DOS device or an alternate data stream.
#[cfg(windows)]
fn safe_windows_name(name: &str) -> String {
    let name: String = name.chars().map(|c| {
        if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') { '_' } else { c }
    }).collect();
    let name = name.trim_end_matches(['.', ' ']);
    if name.is_empty() { return "download".into(); }
    let stem = name.split('.').next().unwrap_or(name).trim_end().to_ascii_uppercase();
    let numbered = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT"))
        .is_some_and(|s| matches!(s, "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"));
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") || numbered {
        format!("_{name}")
    } else { name.into() }
}

/// Keeps Chromium's callbacks alive while an unseen tab has a pending download.
pub(super) fn active(tab: i32) -> bool {
    DOWNLOADS.with_borrow(|downloads| downloads.items.keys().any(|key| key.0 == tab))
}

/// Cancels an active download that belongs to the requesting browser session.
pub(super) fn cancel(session_id: String, id: Uuid) -> Result<(), String> {
    super::on_main(move || {
        let callback = DOWNLOADS.with_borrow_mut(|downloads| {
            let download = downloads.items.values_mut().find(|download| {
                download.entry.id == id && download.entry.session_id == session_id
            })?;
            download.request_stop(Stop::Cancel)
        });
        if let Some(callback) = callback {
            callback.cancel();
        }
    })
}

/// Keep the native view attached until Chromium has acknowledged cancellation.
pub(super) fn close_after_downloads(tab: i32, close: impl FnOnce() + 'static) {
    let (previous, callbacks) = DOWNLOADS.with_borrow_mut(|downloads| {
        let previous = downloads.closing.insert(tab, Box::new(close));
        let callbacks = downloads
            .items
            .iter_mut()
            .filter(|(key, _)| key.0 == tab)
            .filter_map(|(_, download)| download.request_stop(Stop::TabClosed))
            .collect::<Vec<_>>();
        (previous, callbacks)
    });
    drop(previous);
    for callback in callbacks {
        callback.cancel();
    }
    close_if_ready(tab);
}

fn close_if_ready(tab: i32) {
    if !active(tab) {
        let close = DOWNLOADS.with_borrow_mut(|downloads| downloads.closing.remove(&tab));
        if let Some(close) = close {
            close();
        }
    }
}

/// Handles a browser destroyed without waiting for its native view to close.
pub(super) fn close_tab(tab: i32) {
    let (close, closing) = DOWNLOADS.with_borrow_mut(|downloads| {
        let close = downloads.closing.remove(&tab);
        let closing = downloads
            .items
            .extract_if(|key, _| key.0 == tab)
            .collect::<Vec<_>>();
        (close, closing)
    });
    drop(close);
    for (_, mut download) in closing {
        if let Some(callback) = download.request_stop(Stop::TabClosed) {
            callback.cancel();
        }
        download
            .entry
            .publish(download.stop.unwrap_or(Stop::TabClosed).update());
    }
}

/// Removes in-progress files before Carbon exits without running destructors.
pub(super) fn shutdown() {
    for (_, download) in DOWNLOADS.with_borrow_mut(std::mem::take).items {
        download.entry.publish(
            download
                .stop
                .map(Stop::update)
                .unwrap_or_else(|| Update::Failed {
                    error: "Carbon closed before the download finished.".into(),
                }),
        );
    }
}

#[cfg(test)]
mod tests {
    #[cfg(windows)]
    #[test]
    fn suggested_names_cannot_open_devices_or_alternate_streams() {
        assert_eq!(safe_windows_name("NUL.txt"), "_NUL.txt");
        assert_eq!(safe_windows_name("com1"), "_com1");
        assert_eq!(safe_windows_name("COM¹.txt"), "_COM¹.txt");
        assert_eq!(safe_windows_name("report.txt:secret"), "report.txt_secret");
        assert_eq!(safe_windows_name("résumé.txt. "), "résumé.txt");
        assert_eq!(safe_windows_name(".."), "download");
    }

    use super::*;

    #[test]
    fn finished_downloads_are_shared_after_restart_and_removal_leaves_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let history_path = dir.path().join("browser/carbon-downloads.json");
        let file_path = dir.path().join("report.txt");
        fs::write(&file_path, "downloaded").unwrap();
        let mut history = History::default();
        let first = Entry {
            session_id: "first-task".into(),
            id: Uuid::now_v7(),
            name: "report.txt".into(),
            url: "https://example.test/report.txt".into(),
            at: 1,
            update: Update::Saved {
                path: file_path.clone(),
                size: 10,
                available: true,
            },
        };
        let second = Entry {
            session_id: "another-task".into(),
            id: Uuid::now_v7(),
            update: Update::Canceled,
            ..first.clone()
        };
        history.finish(&history_path, first.clone()).unwrap();
        history.finish(&history_path, second.clone()).unwrap();

        let mut restarted = History::default();
        let recorded = restarted.finished(&history_path).unwrap();
        assert_eq!(
            recorded.iter().map(|entry| entry.id).collect::<Vec<_>>(),
            [second.id, first.id]
        );
        assert_eq!(recorded[1].url, first.url);
        restarted.remove(&history_path, first.id).unwrap();
        assert_eq!(History::default().finished(&history_path).unwrap().len(), 1);
        assert_eq!(fs::read_to_string(file_path).unwrap(), "downloaded");
    }

    #[test]
    fn only_a_completed_transfer_creates_a_file_in_downloads() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Downloads/report.txt");

        let incomplete = Destination::prepare(path.clone()).unwrap();
        fs::write(&incomplete.staged, "incomplete").unwrap();
        let staged = incomplete.staged.clone();
        drop(incomplete);
        assert!(!staged.exists());
        assert!(!path.exists());

        let complete = Destination::prepare(path.clone()).unwrap();
        fs::write(&complete.staged, "complete").unwrap();
        let saved = complete.commit(&complete.staged).unwrap();
        assert_eq!(saved, path);
        assert_eq!(fs::read_to_string(path).unwrap(), "complete");
    }

    #[test]
    fn concurrent_downloads_of_the_same_name_preserve_existing_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("résumé.txt");
        let first = Destination::prepare(path.clone()).unwrap();
        let second = Destination::prepare(path.clone()).unwrap();
        fs::write(&first.staged, "first").unwrap();
        fs::write(&second.staged, "second").unwrap();
        fs::write(&path, "original").unwrap();

        let first_path = first.commit(&first.staged).unwrap();
        let second_path = second.commit(&second.staged).unwrap();
        assert_eq!(first_path, dir.path().join("résumé (1).txt"));
        assert_eq!(second_path, dir.path().join("résumé (2).txt"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "original");
        assert_eq!(fs::read_to_string(first_path).unwrap(), "first");
        assert_eq!(fs::read_to_string(second_path).unwrap(), "second");
    }
    #[cfg(windows)]
    #[test]
    fn invalid_names_only_trigger_shortening_above_the_utf16_limit() {
        let error = io::Error::from_raw_os_error(windows_sys::Win32::Foundation::ERROR_INVALID_NAME as i32);
        assert!(!name_too_long(&error, Path::new("bad?.txt")));
        let stem = "🦀".repeat(127);
        assert!(!name_too_long(&error, Path::new(&format!("{stem}a"))));
        assert!(name_too_long(&error, Path::new(&format!("{stem}ab"))));
    }

    #[test]
    fn adding_a_suffix_to_a_max_length_name_keeps_the_extension() {
        let dir = tempfile::tempdir().unwrap();
        let stem = "a".repeat(251);
        let path = dir.path().join(format!("{stem}.txt"));
        fs::write(&path, "original").unwrap();

        let download = Destination::prepare(path.clone()).unwrap();
        fs::write(&download.staged, "duplicate").unwrap();
        let saved = download.commit(&download.staged).unwrap();

        assert_eq!(saved, dir.path().join(format!("{} (1).txt", &stem[..247])));
        assert_eq!(fs::read_to_string(path).unwrap(), "original");
        assert_eq!(fs::read_to_string(saved).unwrap(), "duplicate");
    }
}
