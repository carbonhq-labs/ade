use std::path::{Path, PathBuf};

use serde::Deserialize;
use tauri_plugin_dialog::DialogExt;

#[derive(Debug, Deserialize)]
pub struct MarkdownFile {
    pub title: String,
    pub markdown: String,
}

/// Saves Pages as `.md` files where the reader picks: a save sheet for one, a
/// folder for several. The dialog runs here rather than in the webview so the
/// webview never names a path, which would make this a write-anywhere command.
/// `None` when the reader cancels.
#[tauri::command]
pub async fn save_markdown_files(
    app: tauri::AppHandle,
    files: Vec<MarkdownFile>,
) -> Result<Option<String>, String> {
    if files.is_empty() {
        return Ok(None);
    }
    tokio::task::spawn_blocking(move || {
        let dialog = app.dialog().file();
        if let [file] = files.as_slice() {
            let Some(picked) = dialog
                .set_file_name(format!("{}.md", file_name(&file.title)))
                .add_filter("Markdown", &["md"])
                .blocking_save_file()
            else {
                return Ok(None);
            };
            let path = picked.into_path().map_err(|e| e.to_string())?;
            std::fs::write(&path, &file.markdown).map_err(|e| e.to_string())?;
            return Ok(Some(path.display().to_string()));
        }
        let Some(picked) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let dir = picked.into_path().map_err(|e| e.to_string())?;
        for file in &files {
            let path = free_path(&dir, &file_name(&file.title));
            std::fs::write(&path, &file.markdown).map_err(|e| e.to_string())?;
        }
        Ok(Some(dir.display().to_string()))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The native save sheet chooses the destination for PowerPoint exports.
#[tauri::command]
pub async fn save_powerpoint_file(
    app: tauri::AppHandle,
    title: String,
    data: String,
) -> Result<(), String> {
    save_binary(app, title, data, "PowerPoint", "pptx").await
}

/// Let the reader choose where the canvas export is written.
#[tauri::command]
pub async fn save_svg_file(app: tauri::AppHandle, title: String, markup: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        if let Some(picked) = app.dialog().file()
            .set_file_name(format!("{}.svg", file_name(&title)))
            .add_filter("SVG", &["svg"])
            .blocking_save_file()
        {
            std::fs::write(picked.into_path().map_err(|e| e.to_string())?, markup).map_err(|e| e.to_string())?;
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?
}

/// Save a rendered Canvas selection to the destination chosen in the native sheet.
#[tauri::command]
pub async fn save_canvas_binary(app: tauri::AppHandle, title: String, format: String, data: String) -> Result<(), String> {
    let (label, extension) = match format.as_str() {
        "png" => ("PNG", "png"),
        "pdf" => ("PDF", "pdf"),
        _ => return Err("Choose PNG or PDF".into()),
    };
    save_binary(app, title, data, label, extension).await
}

/// Keep untrusted Cloud files on this device, at a destination chosen in the save sheet.
#[tauri::command]
pub async fn save_cloud_artifact(
    app: tauri::AppHandle,
    name: String,
    content: String,
) -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(move || {
        let bytes = artifact_bytes(&content)?;
        let Some(picked) = app
            .dialog()
            .file()
            .set_file_name(artifact_name(&name))
            .blocking_save_file()
        else {
            return Ok(None);
        };
        let path = picked.into_path().map_err(|e| e.to_string())?;
        write_artifact(&path, &bytes)?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

fn artifact_bytes(content: &str) -> Result<Vec<u8>, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    const MAX: usize = 8 * 1024 * 1024;
    if content.len() > MAX.div_ceil(3) * 4 {
        return Err("This file exceeds 8 MiB.".into());
    }
    let bytes = STANDARD.decode(content).map_err(|_| "Invalid file data.")?;
    if bytes.len() > MAX {
        return Err("This file exceeds 8 MiB.".into());
    }
    Ok(bytes)
}

fn artifact_name(name: &str) -> String {
    if name.is_empty()
        || name.len() > 255
        || file_name_with_limit(name, 160 + ".bin".len()) != name
        || name.chars().any(|c| {
            matches!(
                c,
                '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}'
                    | '\u{2060}'..='\u{206f}' | '\u{feff}'
            )
        })
    {
        return "Artifact.bin".into();
    }
    let ext = name
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .unwrap_or_default();
    match ext.to_ascii_lowercase().as_str() {
        "bin" | "txt" | "md" | "markdown" | "json" | "log" | "csv" | "tsv" | "pdf" | "png"
        | "jpg" | "jpeg" | "gif" | "webp" | "avif" | "mp3" | "wav" | "mp4" | "mov" | "webm"
        | "zip" => name.into(),
        _ if name.len() <= 251 && name.chars().count() <= 160 => format!("{name}.bin"),
        _ => "Artifact.bin".into(),
    }
}

fn write_artifact(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or("Invalid file name.")?;
    if artifact_name(name) != name {
        return Err("Choose a safe file name or keep the .bin extension.".into());
    }
    let folder = path.parent().ok_or("Invalid destination.")?;
    let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    file.persist_noclobber(path)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => {
                "That file already exists. Choose another name.".into()
            }
            _ => e.error.to_string(),
        })?;
    Ok(())
}

async fn save_binary(
    app: tauri::AppHandle, title: String, data: String, label: &'static str, extension: &'static str,
) -> Result<(), String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    tokio::task::spawn_blocking(move || {
        let Some(picked) = app.dialog().file()
            .set_file_name(format!("{}.{extension}", file_name(&title)))
            .add_filter(label, &[extension])
            .blocking_save_file()
        else {
            return Ok(());
        };
        let bytes = STANDARD.decode(data).map_err(|e| e.to_string())?;
        let path = picked.into_path().map_err(|e| e.to_string())?;
        std::fs::write(path, bytes).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// A title as a file name: path separators and control characters out, and
/// never empty or hidden.
fn file_name(title: &str) -> String {
    file_name_with_limit(title, 120)
}

fn file_name_with_limit(title: &str, limit: usize) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if matches!(c, '/' | '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*') || c.is_control() {
                '-'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned
        .trim()
        .trim_start_matches('.')
        .trim_end_matches([' ', '.']);
    let name: String = trimmed.chars().take(limit).collect();
    let name = name.trim_end_matches([' ', '.']);
    if name.is_empty() {
        return "Untitled".into();
    }
    let stem = name
        .split('.')
        .next()
        .unwrap_or(name)
        .trim_end()
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"].iter().any(|prefix| {
        stem.strip_prefix(prefix).is_some_and(|suffix| {
            matches!(
                suffix,
                "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
            )
        })
    });
    if reserved {
        format!("_{name}")
    } else {
        name.into()
    }
}

/// `<stem>.md`, numbered past anything already in the folder — two Pages can
/// share a title, and a folder pick must not overwrite what the reader had.
fn free_path(dir: &Path, stem: &str) -> PathBuf {
    let first = dir.join(format!("{stem}.md"));
    if !first.exists() {
        return first;
    }
    (2..)
        .map(|n| dir.join(format!("{stem} {n}.md")))
        .find(|path| !path.exists())
        .expect("an unbounded range finds a free name")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn titles_become_safe_file_names() {
        assert_eq!(file_name("Plan: v2/draft"), "Plan- v2-draft");
        assert_eq!(file_name("  ..hidden "), "hidden");
        assert_eq!(file_name(""), "Untitled");
        assert_eq!(file_name("CON.txt"), "_CON.txt");
        assert_eq!(file_name("lpt1"), "_lpt1");
        assert_eq!(file_name("LPT²"), "_LPT²");
        assert_eq!(file_name("Report<>\"|?*... "), "Report------");
    }

    #[test]
    fn a_taken_name_is_numbered_rather_than_overwritten() {
        let dir = std::env::temp_dir().join(format!("carbon-export-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("Notes.md"), "").unwrap();
        assert_eq!(free_path(&dir, "Notes"), dir.join("Notes 2.md"));
        assert_eq!(free_path(&dir, "Other"), dir.join("Other.md"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn cloud_files_have_safe_names_and_bounded_canonical_data() {
        assert_eq!(artifact_name("RésumÉ.PDF"), "RésumÉ.PDF");
        assert_eq!(artifact_name("launch.command"), "launch.command.bin");
        for name in [
            ".profile",
            "../data.txt",
            "nul.txt",
            "invoice\u{202e}fdp.exe",
        ] {
            assert_eq!(artifact_name(name), "Artifact.bin");
        }
        assert_eq!(artifact_bytes("AP8=").unwrap(), [0, 255]);
        assert!(artifact_bytes("QX==").is_err());
        assert!(artifact_bytes(&"AAAA".repeat((8 * 1024 * 1024_usize).div_ceil(3))).is_err());
    }

    #[test]
    fn a_cloud_download_cannot_replace_a_file_or_drop_the_safe_suffix() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("script.sh.bin");
        write_artifact(&path, b"first").unwrap();
        assert!(write_artifact(&path, b"second").is_err());
        assert_eq!(std::fs::read(path).unwrap(), b"first");
        assert!(write_artifact(&dir.path().join("script.sh"), b"third").is_err());
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
