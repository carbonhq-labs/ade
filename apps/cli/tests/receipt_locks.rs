//! Exercises production receipt locking with isolated storage and no desktop runtime.
#![allow(dead_code)]

#[path = "support/receipts.rs"]
mod orchestration;

mod store {
    use std::{
        io::Write,
        path::{Path, PathBuf},
    };

    pub fn write_private_atomic(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
        let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
        file.write_all(bytes)?;
        file.as_file().sync_all()?;
        file.persist(path)?;
        Ok(())
    }

    pub async fn get_home_app_dir() -> anyhow::Result<PathBuf> {
        anyhow::bail!("receipt tests must provide an isolated home")
    }
}
