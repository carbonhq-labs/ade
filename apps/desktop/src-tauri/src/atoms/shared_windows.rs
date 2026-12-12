use super::super::windows_fs::{self, Directory as GuardedDirectory};
use anyhow::Result;
use std::{
    fs::{File, OpenOptions},
    io,
    os::windows::{fs::MetadataExt, io::AsRawHandle},
    path::Path,
};
use windows_sys::Win32::Storage::FileSystem::{
    FileBasicInfo, GetFileInformationByHandleEx, MoveFileExW, ReplaceFileW,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO, MOVEFILE_WRITE_THROUGH,
};

pub(super) type Directory = GuardedDirectory;
pub(super) enum Kind {
    Directory,
    File,
    Blocked,
}

pub(super) fn missing_directory(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
    )
}

pub(super) fn open(path: &Path) -> io::Result<Directory> {
    Directory::open(path, false)
}
pub(super) fn directory(parent: &Directory, name: &str, create: bool) -> io::Result<Directory> {
    let child = parent.child(name, create)?;
    if create {
        child.restrict()?;
    }
    Ok(child)
}

pub(super) fn file(parent: &Directory, name: &str) -> Result<Option<File>> {
    if std::fs::symlink_metadata(parent.file_path(name)?).is_ok_and(|meta| {
        meta.is_dir() && meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT == 0
    }) {
        return Ok(None);
    }
    state_file(parent, name)
}

pub(super) fn state_file(parent: &Directory, name: &str) -> Result<Option<File>> {
    match windows_fs::open_file(parent, name, OpenOptions::new().read(true)) {
        Ok(file) => Ok(Some(file)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(err.into()),
    }
}

pub(super) fn entries(dir: &Directory) -> io::Result<Vec<(String, Kind)>> {
    let mut entries = vec![];
    for entry in std::fs::read_dir(dir.path())? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "A shared filename is not Unicode.",
            ));
        };
        let kind = match std::fs::symlink_metadata(entry.path()) {
            Ok(meta)
                if !windows_fs::valid_name(name)
                    || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 =>
            {
                Kind::Blocked
            }
            Ok(meta) if meta.is_dir() => Kind::Directory,
            Ok(meta) if meta.is_file() => Kind::File,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            _ => Kind::Blocked,
        };
        entries.push((name.to_owned(), kind));
    }
    Ok(entries)
}

pub(super) fn stage(dir: &Directory, name: &str, create: bool) -> io::Result<File> {
    windows_fs::open_file(dir, name, OpenOptions::new().read(true).write(true).create_new(create))
}

pub(super) fn stamp(file: &File) -> io::Result<super::HistoryStamp> {
    let mut info = FILE_BASIC_INFO::default();
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle(),
            FileBasicInfo,
            (&mut info as *mut FILE_BASIC_INFO).cast(),
            std::mem::size_of::<FILE_BASIC_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok((
        file.metadata()?.len(),
        info.LastWriteTime,
        0,
        info.ChangeTime,
        0,
    ))
}

// Every changed file is flushed before its write-through move; Windows cannot fsync a directory.
pub(super) fn sync(_dir: &Directory) -> io::Result<()> {
    Ok(())
}
pub(super) fn remove_file(dir: &Directory, name: &str) -> io::Result<()> {
    std::fs::remove_file(dir.file_path(name)?)
}
pub(super) fn remove_dir(dir: &Directory, name: &str) -> io::Result<()> {
    std::fs::remove_dir(dir.file_path(name)?)
}

pub(super) fn rename(from: &Directory, source: &str, to: &Directory, name: &str) -> io::Result<()> {
    let source = windows_fs::wide_path(&from.file_path(source)?)?;
    let target = windows_fs::wide_path(&to.file_path(name)?)?;
    if unsafe { MoveFileExW(source.as_ptr(), target.as_ptr(), MOVEFILE_WRITE_THROUGH) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn install(
    from: &Directory,
    source: &str,
    to: &Directory,
    name: &str,
) -> io::Result<()> {
    rename(from, source, to, name)
}

/// ReplaceFile retains the displaced inode, including writes through an already open editor.
pub(super) fn replace(
    uploads: &Directory,
    staged: &str,
    dir: &Directory,
    name: &str,
    held: &str,
) -> io::Result<()> {
    let source = windows_fs::wide_path(&uploads.file_path(staged)?)?;
    let target = windows_fs::wide_path(&dir.file_path(name)?)?;
    let backup = windows_fs::wide_path(&uploads.file_path(held)?)?;
    if unsafe {
        ReplaceFileW(
            target.as_ptr(),
            source.as_ptr(),
            backup.as_ptr(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    ensure_plain_backup(uploads, held)?;
    Ok(())
}

fn ensure_plain_backup(uploads: &Directory, held: &str) -> io::Result<()> {
    let held = windows_fs::open_file(uploads, held, OpenOptions::new().read(true).write(true))?;
    held.sync_all()
}
