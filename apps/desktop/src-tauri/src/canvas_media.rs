use anyhow::{ensure, Context, Result};
#[cfg(unix)]
use rustix::fs::{mkdirat, open, openat, unlinkat, AtFlags, Mode, OFlags};
#[cfg(unix)]
use std::os::fd::OwnedFd;
use std::{fs::File, io::Write, path::Path};

const MAX_BYTES: usize = 16 << 20;

pub(crate) struct PendingMedia {
    pub path: String,
    #[cfg(unix)]
    directory: OwnedFd,
    #[cfg(unix)]
    name: String,
    #[cfg(windows)]
    file: File,
    #[cfg(windows)]
    _directories: Vec<File>,
    retained: bool,
}

impl PendingMedia {
    /// Keep the file only once its canvas edit has committed.
    pub(crate) fn retain(mut self) -> String {
        self.retained = true;
        self.path.clone()
    }
}

impl Drop for PendingMedia {
    fn drop(&mut self) {
        if !self.retained {
            #[cfg(unix)]
            let _ = unlinkat(&self.directory, self.name.as_str(), AtFlags::empty());
            #[cfg(windows)]
            let _ = crate::store::windows_files::delete_open(&self.file);
        }
    }
}

/// Hold real directories open so project media cannot escape through a link.
pub(crate) fn write_png(root: &Path, bytes: &[u8]) -> Result<PendingMedia> {
    ensure!(bytes.len() <= MAX_BYTES, "Generated image exceeds 16 MiB");
    ensure!(
        bytes.starts_with(b"\x89PNG\r\n\x1a\n"),
        "Generator did not return PNG bytes"
    );
    let mut reader =
        png::Decoder::new_with_limits(std::io::Cursor::new(bytes), png::Limits { bytes: 64 << 20 })
            .read_info()
            .context("Generated PNG is invalid")?;
    let info = reader.info();
    ensure!(
        info.width > 0
            && info.height > 0
            && info.width <= 8192
            && info.height <= 8192
            && u64::from(info.width) * u64::from(info.height) <= 16_777_216,
        "Generated PNG exceeds dimension limits"
    );
    ensure!(
        info.animation_control.is_none(),
        "Generated PNG must be a still image"
    );
    let size = reader
        .output_buffer_size()
        .context("Generated PNG exceeds decode limits")?;
    ensure!(size <= 64 << 20, "Generated PNG exceeds decode limits");
    reader
        .next_frame(&mut vec![0; size])
        .context("Generated PNG is invalid")?;
    reader.finish().context("Generated PNG is incomplete")?;
    write_validated(root, bytes)
}

/// Descriptor-relative creation keeps a directory rename from changing the write target.
#[cfg(unix)]
fn write_validated(root: &Path, bytes: &[u8]) -> Result<PendingMedia> {
    let flags = OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC;
    let root = open(root, flags, Mode::empty()).context("Open the attached project directory")?;
    let mut current = root;
    for component in [".carbon", "canvas-media"] {
        match mkdirat(&current, component, Mode::RUSR | Mode::WUSR | Mode::XUSR) {
            Ok(()) | Err(rustix::io::Errno::EXIST) => {}
            Err(error) => return Err(error.into()),
        }
        current = openat(&current, component, flags, Mode::empty()).context(
            "Canvas media directory must be a real directory inside the attached project",
        )?;
    }
    let name = format!("{}.png", uuid::Uuid::new_v4());
    let fd = openat(
        &current,
        name.as_str(),
        OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::RUSR | Mode::WUSR,
    )?;
    let mut file = File::from(fd);
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = unlinkat(&current, name.as_str(), AtFlags::empty());
        return Err(error.into());
    }
    Ok(PendingMedia {
        path: format!(".carbon/canvas-media/{name}"),
        directory: current,
        name,
        retained: false,
    })
}

/// Pinned directories and a rollback handle keep path races from changing the write target.
#[cfg(windows)]
fn write_validated(root: &Path, bytes: &[u8]) -> Result<PendingMedia> {
    use crate::store::windows_files::{create_media, delete_open, pin_directory};
    let mut directories = vec![pin_directory(root).context("Open the attached project directory")?];
    let mut path = root.to_path_buf();
    for component in [".carbon", "canvas-media"] {
        path.push(component);
        match std::fs::create_dir(&path) {
            Ok(()) => (),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(error) => return Err(error.into()),
        }
        directories.push(pin_directory(&path).context(
            "Canvas media directory must be a real directory inside the attached project",
        )?);
    }
    let name = format!("{}.png", uuid::Uuid::new_v4());
    let mut file = create_media(&path.join(&name))?;
    if let Err(error) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        let _ = delete_open(&file);
        return Err(error.into());
    }
    Ok(PendingMedia {
        path: format!(".carbon/canvas-media/{name}"),
        file,
        _directories: directories,
        retained: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn link_directory(target: &Path, link: impl AsRef<Path>) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(target, link)
        }
        #[cfg(windows)]
        {
            crate::store::windows_files::junction(link.as_ref(), target)
        }
    }

    fn unlink_directory(link: impl AsRef<Path>) -> std::io::Result<()> {
        #[cfg(unix)]
        {
            fs::remove_file(link)
        }
        #[cfg(windows)]
        {
            fs::remove_dir(link)
        }
    }

    #[test]
    fn rejects_truncated_and_oversized_png_before_creating_media() -> Result<()> {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root)?;
        let mut bytes = Vec::new();
        {
            let encoder = png::Encoder::new(&mut bytes, 8193, 1);
            let mut writer = encoder.write_header()?;
            writer.write_image_data(&vec![0; 8193])?;
        }
        assert!(write_png(&root, &bytes)
            .err()
            .unwrap()
            .to_string()
            .contains("dimension limits"));
        assert!(write_png(&root, &bytes[..8]).is_err());
        assert_eq!(fs::read_dir(&root)?.count(), 0);
        fs::remove_dir(root)?;
        Ok(())
    }

    #[test]
    fn writes_project_bytes_and_rejects_symlinked_directories() -> Result<()> {
        let home = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let root = home.join("project");
        let outside = home.join("outside");
        fs::create_dir_all(&root)?;
        fs::create_dir(&outside)?;
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, 1, 1);
            encoder.set_color(png::ColorType::Rgba);
            let mut writer = encoder.write_header()?;
            writer.write_image_data(&[0, 0, 0, 255])?;
        }
        let bytes = bytes.as_slice();
        let media = write_png(&root, bytes)?;
        assert_eq!(fs::read(root.join(&media.path))?, bytes);
        media.retain();
        let pending = write_png(&root, bytes)?;
        let path = root.join(&pending.path);
        drop(pending);
        assert!(!path.exists());
        fs::remove_dir_all(root.join(".carbon"))?;
        link_directory(&outside, root.join(".carbon"))?;
        assert!(write_png(&root, bytes).is_err());
        assert_eq!(fs::read_dir(&outside)?.count(), 0);
        unlink_directory(root.join(".carbon"))?;
        fs::create_dir(root.join(".carbon"))?;
        link_directory(&outside, root.join(".carbon/canvas-media"))?;
        assert!(write_png(&root, bytes).is_err());
        assert_eq!(fs::read_dir(&outside)?.count(), 0);
        assert!(write_png(&root, b"not an image").is_err());
        assert!(write_png(&root, b"\x89PNG\r\n\x1a\n").is_err());
        fs::remove_dir_all(home)?;
        Ok(())
    }
}
