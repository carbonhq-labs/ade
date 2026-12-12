#![allow(dead_code)]

use std::{
    io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

#[path = "../../../desktop/src-tauri/src/orchestration/local.rs"]
mod local;

pub struct Listener {
    runtime: Arc<tokio::runtime::Runtime>,
    inner: Mutex<local::Listener>,
    path: PathBuf,
    _dir: tempfile::TempDir,
}

impl Listener {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let path = carbon_proto::endpoint_in(dir.path(), "cli-test.sock").unwrap();
        let runtime = Arc::new(
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap(),
        );
        let inner = runtime.block_on(local::Listener::bind(&path)).unwrap();
        Self {
            runtime,
            inner: Mutex::new(inner),
            path,
            _dir: dir,
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
    pub fn set_nonblocking(&self, _: bool) -> io::Result<()> {
        Ok(())
    }

    pub fn duplicate_bind(&self) -> io::Result<()> {
        self.runtime
            .block_on(local::Listener::bind(&self.path))
            .map(|_| ())
    }

    pub fn accept(&self) -> io::Result<(Stream, ())> {
        let mut listener = self.inner.lock().unwrap();
        let inner = self
            .runtime
            .block_on(async {
                tokio::time::timeout(Duration::from_secs(30), listener.accept()).await
            })
            .map_err(|e| io::Error::new(io::ErrorKind::TimedOut, e))??;
        Ok((
            Stream {
                runtime: self.runtime.clone(),
                inner: Mutex::new(inner),
                wrote: false,
            },
            (),
        ))
    }
}

pub struct Stream {
    runtime: Arc<tokio::runtime::Runtime>,
    inner: Mutex<local::Stream>,
    wrote: bool,
}

impl Stream {
    pub fn set_read_timeout(&self, _: Option<Duration>) -> io::Result<()> {
        Ok(())
    }

    #[cfg(windows)]
    pub fn client_process(&self) -> io::Result<carbon_proto::windows::Process> {
        carbon_proto::windows::client_process(&*self.inner.lock().unwrap())
    }

    fn read_into(&self, bytes: &mut [u8]) -> io::Result<usize> {
        let mut inner = self.inner.lock().unwrap();
        self.runtime
            .block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(5),
                    tokio::io::AsyncReadExt::read(&mut *inner, bytes),
                )
                .await
            })
            .map_err(|e| io::Error::new(io::ErrorKind::TimedOut, e))?
    }
}

impl io::Read for &Stream {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        self.read_into(bytes)
    }
}

impl io::Write for Stream {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.runtime.block_on(tokio::io::AsyncWriteExt::write(
            self.inner.get_mut().unwrap(),
            bytes,
        ))?;
        self.wrote |= written > 0;
        Ok(written)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.runtime.block_on(tokio::io::AsyncWriteExt::flush(
            self.inner.get_mut().unwrap(),
        ))
    }
}

#[cfg(windows)]
impl Drop for Stream {
    fn drop(&mut self) {
        if self.wrote {
            // Mio drains queued pipe writes only while its runtime is alive.
            let mut end = [0u8; 1];
            let inner = self.inner.get_mut().unwrap();
            let _ = self.runtime.block_on(async {
                tokio::time::timeout(
                    Duration::from_secs(5),
                    tokio::io::AsyncReadExt::read(inner, &mut end),
                )
                .await
            });
        }
    }
}
