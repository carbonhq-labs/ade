use anyhow::{ensure, Result};
use rustix::{
    fs::{self, AtFlags, Dir, FileType, Mode, OFlags, RenameFlags},
    io::Errno,
};
use std::{
    fs::File,
    io,
    os::{fd::OwnedFd, unix::fs::MetadataExt},
    path::Path,
};

pub(super) type Directory = OwnedFd;
const DIRECTORY: OFlags = OFlags::RDONLY
    .union(OFlags::DIRECTORY)
    .union(OFlags::NOFOLLOW)
    .union(OFlags::CLOEXEC);
const READ: OFlags = OFlags::RDONLY
    .union(OFlags::NOFOLLOW)
    .union(OFlags::NONBLOCK)
    .union(OFlags::CLOEXEC);
const PRIVATE: Mode = Mode::RUSR.union(Mode::WUSR);

pub(super) enum Kind {
    Directory,
    File,
    Blocked,
}

pub(super) fn missing_directory(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    ) || error.raw_os_error() == Some(Errno::LOOP.raw_os_error())
}

pub(super) fn open(path: &Path) -> io::Result<Directory> {
    Ok(fs::open(path, DIRECTORY, Mode::empty())?)
}

pub(super) fn directory(parent: &Directory, name: &str, create: bool) -> io::Result<Directory> {
    if create {
        match fs::mkdirat(parent, name, PRIVATE | Mode::XUSR) {
            Ok(()) => fs::fsync(parent)?,
            Err(Errno::EXIST) => {}
            Err(err) => return Err(err.into()),
        }
    }
    Ok(fs::openat(parent, name, DIRECTORY, Mode::empty())?)
}

pub(super) fn file(parent: &Directory, name: &str) -> Result<Option<File>> {
    open_file(parent, name, true)
}

pub(super) fn state_file(parent: &Directory, name: &str) -> Result<Option<File>> {
    open_file(parent, name, false)
}

fn open_file(parent: &Directory, name: &str, allow_directory: bool) -> Result<Option<File>> {
    let file = match fs::openat(parent, name, READ, Mode::empty()) {
        Ok(fd) => File::from(fd),
        Err(Errno::NOENT) => return Ok(None),
        Err(err) => return Err(err.into()),
    };
    let metadata = file.metadata()?;
    if allow_directory && metadata.is_dir() {
        return Ok(None);
    }
    ensure!(
        metadata.is_file(),
        "Shared paths must point to regular files."
    );
    Ok(Some(file))
}

pub(super) fn entries(dir: &Directory) -> io::Result<Vec<(String, Kind)>> {
    let mut entries = vec![];
    for entry in Dir::read_from(dir)? {
        let entry = entry?;
        let Ok(name) = entry.file_name().to_str() else {
            continue;
        };
        if matches!(name, "." | "..") {
            continue;
        }
        let kind = match fs::statat(dir, name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => match FileType::from_raw_mode(stat.st_mode) {
                FileType::Directory => Kind::Directory,
                FileType::RegularFile => Kind::File,
                _ => Kind::Blocked,
            },
            Err(Errno::NOENT) => continue,
            Err(_) => Kind::Blocked,
        };
        entries.push((name.to_owned(), kind));
    }
    Ok(entries)
}

pub(super) fn stage(dir: &Directory, name: &str, create: bool) -> io::Result<File> {
    let flags = OFlags::RDWR | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    let flags = if create {
        flags | OFlags::CREATE | OFlags::EXCL
    } else {
        flags
    };
    Ok(File::from(fs::openat(dir, name, flags, PRIVATE)?))
}

pub(super) fn stamp(file: &File) -> io::Result<super::HistoryStamp> {
    let meta = file.metadata()?;
    Ok((
        meta.len(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.ctime(),
        meta.ctime_nsec(),
    ))
}

pub(super) fn sync(dir: &Directory) -> io::Result<()> {
    Ok(fs::fsync(dir)?)
}
pub(super) fn remove_file(dir: &Directory, name: &str) -> io::Result<()> {
    Ok(fs::unlinkat(dir, name, AtFlags::empty())?)
}
pub(super) fn remove_dir(dir: &Directory, name: &str) -> io::Result<()> {
    Ok(fs::unlinkat(dir, name, AtFlags::REMOVEDIR)?)
}

pub(super) fn rename(from: &Directory, source: &str, to: &Directory, name: &str) -> io::Result<()> {
    Ok(fs::renameat_with(
        from,
        source,
        to,
        name,
        RenameFlags::NOREPLACE,
    )?)
}

pub(super) fn install(
    from: &Directory,
    source: &str,
    to: &Directory,
    name: &str,
) -> io::Result<()> {
    fs::linkat(from, source, to, name, AtFlags::empty())?;
    let _ = fs::unlinkat(from, source, AtFlags::empty());
    Ok(())
}

/// Keeps the displaced entry recoverable even when the sender cancels its upload.
pub(super) fn replace(
    uploads: &Directory,
    staged: &str,
    dir: &Directory,
    name: &str,
    held: &str,
) -> io::Result<()> {
    fs::renameat_with(uploads, staged, uploads, held, RenameFlags::NOREPLACE)?;
    if let Err(error) = fs::renameat_with(uploads, held, dir, name, RenameFlags::EXCHANGE) {
        let _ = fs::unlinkat(uploads, held, AtFlags::empty());
        return Err(error.into());
    }
    Ok(())
}
