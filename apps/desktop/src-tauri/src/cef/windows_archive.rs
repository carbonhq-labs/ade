//! Flatten only the runtime from the verified CEF SDK archive; never install SDK libraries or links.

use anyhow::{bail, Context, Result};
use std::fs::File;
use std::path::{Component, Path};

/// Installs Release binaries and Resources at one root, as Windows CEF expects.
pub fn unpack(archive: &Path, destination: &Path, root: &str) -> Result<()> {
    let input = bzip2::read::BzDecoder::new(File::open(archive)?);
    for entry in tar::Archive::new(input).entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let mut components = path.components();
        if components.next() != Some(Component::Normal(root.as_ref())) {
            continue;
        }
        if !matches!(components.next(), Some(Component::Normal(name)) if name == "Release" || name == "Resources") {
            continue;
        }
        let relative = components.as_path();
        if relative.as_os_str().is_empty() {
            continue;
        }
        if relative.components().any(|c| !matches!(c, Component::Normal(_))) {
            bail!("CEF archive contains an invalid runtime path");
        }
        let kind = entry.header().entry_type();
        if kind.is_dir() {
            continue;
        }
        if !kind.is_file() {
            bail!("CEF archive contains a runtime link");
        }
        let extension = relative.extension().and_then(|e| e.to_str()).unwrap_or_default();
        if !matches!(extension, "dll" | "bin" | "dat" | "pak" | "json") {
            continue;
        }
        let target = destination.join(relative);
        std::fs::create_dir_all(target.parent().context("runtime file has no parent")?)?;
        entry.unpack(&target)?;
    }
    for required in [
        "libcef.dll",
        "chrome_elf.dll",
        "icudtl.dat",
        "resources.pak",
        "v8_context_snapshot.bin",
        "locales/en-US.pak",
    ] {
        if !destination.join(required).is_file() {
            bail!("CEF archive is missing {required}");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn installs_the_runtime_without_sdk_libraries() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("cef.tar.bz2");
        let encoder = bzip2::write::BzEncoder::new(File::create(&source).unwrap(), bzip2::Compression::fast());
        let mut archive = tar::Builder::new(encoder);
        for name in [
            "Release/libcef.dll",
            "Release/chrome_elf.dll",
            "Release/v8_context_snapshot.bin",
            "Resources/icudtl.dat",
            "Resources/resources.pak",
            "Resources/locales/en-US.pak",
            "Release/libcef.lib",
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_size(4);
            header.set_mode(0o644);
            header.set_cksum();
            archive
                .append_data(&mut header, format!("cef/{name}"), b"data".as_slice())
                .unwrap();
        }
        archive.into_inner().unwrap().finish().unwrap().flush().unwrap();
        let out = dir.path().join("runtime");
        unpack(&source, &out, "cef").unwrap();
        assert_eq!(std::fs::read(out.join("locales/en-US.pak")).unwrap(), b"data");
        assert!(!out.join("libcef.lib").exists());
        assert!(!out.join("Release").exists());
    }
    #[test]
    fn refuses_links_in_the_runtime() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("cef.tar.bz2");
        let encoder = bzip2::write::BzEncoder::new(File::create(&source).unwrap(), bzip2::Compression::fast());
        let mut archive = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(tar::EntryType::Symlink);
        header.set_size(0);
        header.set_mode(0o644);
        archive
            .append_link(&mut header, "cef/Release/libcef.dll", "../../outside.dll")
            .unwrap();
        archive.into_inner().unwrap().finish().unwrap().flush().unwrap();
        let out = dir.path().join("runtime");
        let error = unpack(&source, &out, "cef").unwrap_err();
        assert!(error.to_string().contains("runtime link"));
        assert!(!out.join("libcef.dll").exists());
    }
}
