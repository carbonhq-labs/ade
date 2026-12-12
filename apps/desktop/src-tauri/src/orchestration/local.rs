//! One local connection per request; the JSON framing is independent of the OS.

use std::{io, path::Path};

#[cfg(unix)]
pub(super) type Stream = tokio::net::UnixStream;
#[cfg(windows)]
pub(super) type Stream = tokio::net::windows::named_pipe::NamedPipeServer;

pub(super) struct Listener {
    #[cfg(unix)]
    inner: tokio::net::UnixListener,
    #[cfg(windows)]
    next: Stream,
    #[cfg(windows)]
    path: std::path::PathBuf,
}

impl Listener {
    /// Establishes the access boundary before the first client can connect.
    pub(super) async fn bind(path: &Path) -> io::Result<Self> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let dir = path.parent().ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "the socket has no parent directory",
                )
            })?;
            let mode = tokio::fs::metadata(dir).await?.permissions().mode() & 0o777;
            if mode & 0o077 != 0 {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    format!(
                        "{} is mode {mode:04o}; run `chmod 700 {}` and restart",
                        dir.display(),
                        dir.display()
                    ),
                ));
            }
            let _ = tokio::fs::remove_file(path).await;
            let inner = tokio::net::UnixListener::bind(path)?;
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
            Ok(Self { inner })
        }
        #[cfg(windows)]
        {
            Ok(Self {
                next: create_pipe(path, true)?,
                path: path.to_owned(),
            })
        }
    }

    /// Keeps a listening Windows instance alive while a connected instance is handled.
    pub(super) async fn accept(&mut self) -> io::Result<Stream> {
        #[cfg(unix)]
        {
            self.inner.accept().await.map(|(stream, _)| stream)
        }
        #[cfg(windows)]
        {
            if let Err(error) = self.next.connect().await {
                self.next = create_pipe(&self.path, false)?;
                return Err(error);
            }
            let next = create_pipe(&self.path, false)?;
            Ok(std::mem::replace(&mut self.next, next))
        }
    }
}

#[cfg(windows)]
fn create_pipe(path: &Path, first: bool) -> io::Result<Stream> {
    let security = carbon_proto::windows::PipeSecurity::current_user()?;
    let mut attributes = security.attributes();
    // CreateNamedPipe copies the descriptor; nothing borrowed survives this call.
    unsafe {
        tokio::net::windows::named_pipe::ServerOptions::new()
            .first_pipe_instance(first)
            .reject_remote_clients(true)
            .create_with_security_attributes_raw(path, std::ptr::from_mut(&mut attributes).cast())
    }
}
