use crate::{machines, store, Fail};
use anyhow::{bail, ensure, Context, Result};
use base64::{prelude::BASE64_STANDARD, Engine};
#[cfg(unix)]
#[path = "shared_unix.rs"]
mod disk;
#[cfg(windows)]
#[path = "shared_windows.rs"]
mod disk;
use disk::{directory, file, Directory, Kind};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::File,
    io::{Read, Seek, SeekFrom, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::Duration,
};
use uuid::Uuid;

const CHUNK: usize = 1 << 20;
const INTERVAL: Duration = Duration::from_secs(15);
const COMMAND: &str = "atom_shared_sync";
static MUTATION: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
pub(crate) struct Version {
    hash: [u8; 32],
    size: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Change {
    version: Option<Version>,
    // Deletions keep their history so a replica that never saw the edit can retire a stale copy.
    clock: BTreeMap<Uuid, u64>,
}

impl Change {
    fn includes(&self, other: &Self) -> bool {
        other
            .clock
            .iter()
            .all(|(replica, revision)| self.clock.get(replica).unwrap_or(&0) >= revision)
    }

    fn joined(&self, other: &Self, version: Option<Version>) -> Self {
        let mut clock = self.clock.clone();
        for (&replica, &revision) in &other.clock {
            let local = clock.entry(replica).or_default();
            *local = (*local).max(revision);
        }
        Self { version, clock }
    }
}

type Changes = BTreeMap<String, Change>;
type HistoryStamp = (u64, i64, i64, i64, i64);
type HistoryCache = BTreeMap<String, HistoryStamp>;

#[derive(Serialize, Deserialize)]
pub(crate) struct Manifest {
    replica: Uuid,
    changes: Changes,
    blocked: BTreeSet<String>,
}

#[derive(Default)]
struct Scan {
    files: BTreeMap<String, Version>,
    blocked: BTreeSet<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub(crate) enum Request {
    Manifest,
    Read {
        path: String,
        offset: u64,
    },
    Stage {
        id: Uuid,
        offset: u64,
        data: String,
    },
    Apply {
        path: String,
        expected: Option<Change>,
        next: Change,
        upload: Option<Uuid>,
        preserve: bool,
    },
    Cancel {
        id: Uuid,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    Manifest(Manifest),
    Chunk(String),
    Done,
}

#[derive(Clone)]
struct Replica {
    home: PathBuf,
    id: Uuid,
}

fn relative(path: &str) -> Result<(Vec<&str>, &str)> {
    let parts: Vec<_> = path.split('/').collect();
    ensure!(
        parts.iter().all(|part| {
            let mut components = Path::new(part).components();
            matches!(components.next(), Some(Component::Normal(_))) && components.next().is_none()
        }),
        "Invalid shared file path."
    );
    let (name, parents) = parts.split_last().context("Missing shared file name.")?;
    Ok((parents.to_vec(), name))
}

fn parent(root: Directory, parts: &[&str], create: bool) -> Result<Option<Directory>> {
    let mut current = root;
    for part in parts {
        match directory(&current, part, create) {
            Ok(dir) => current = dir,
            Err(err) if !create && matches!(err.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) => return Ok(None),
            Err(err) => return Err(err.into()),
        }
    }
    Ok(Some(current))
}

fn remove_empty_tree(parent: &Directory, name: &str) -> Result<()> {
    let dir = match directory(parent, name, false) {
        Ok(dir) => dir,
        Err(err) if disk::missing_directory(&err) => return Ok(()),
        Err(err) => return Err(err.into()),
    };
    for (child, _) in disk::entries(&dir)? {
        remove_empty_tree(&dir, &child)?;
    }
    drop(dir);
    disk::remove_dir(parent, name)?;
    Ok(())
}

fn version(mut file: &File) -> Result<Version> {
    let before = disk::stamp(file)?;
    let mut hash = Sha256::new();
    let mut bytes = [0; 65536];
    let mut size = 0;
    loop {
        let n = file.read(&mut bytes)?;
        if n == 0 {
            break;
        }
        hash.update(&bytes[..n]);
        size += n as u64;
    }
    let digest: [u8; 32] = hash.finalize().into();
    #[cfg(windows)]
    {
        // An open Windows writer can change bytes before its timestamps are published.
        file.seek(SeekFrom::Start(0))?;
        let mut verification = Sha256::new();
        let mut verified_size = 0;
        loop {
            let n = file.read(&mut bytes)?;
            if n == 0 { break; }
            verification.update(&bytes[..n]);
            verified_size += n as u64;
        }
        let verified: [u8; 32] = verification.finalize().into();
        ensure!(verified_size == size && verified == digest, "Shared file changed while reading.");
    }
    let after = disk::stamp(file)?;
    ensure!(
        size == after.0 && before == after,
        "Shared file changed while reading."
    );
    Ok(Version {
        hash: digest,
        size,
    })
}

fn blocked(paths: &BTreeSet<String>, path: &str) -> bool {
    Path::new(path)
        .ancestors()
        .filter_map(Path::to_str)
        .any(|name| paths.contains(name))
}

fn scan(dir: &Directory, prefix: &str, result: &mut Scan) -> Result<()> {
    for (name, kind) in disk::entries(dir)? {
        if name == ".DS_Store" {
            continue;
        }
        let path = format!("{prefix}{name}");
        let scanned = match kind {
            Kind::Directory => directory(dir, &name, false)
                .map_err(anyhow::Error::from)
                .and_then(|child| scan(&child, &format!("{path}/"), result)),
            Kind::File => file(dir, &name).and_then(|file| {
                if let Some(file) = file {
                    result.files.insert(path.clone(), version(&file)?);
                }
                Ok(())
            }),
            Kind::Blocked => {
                result.blocked.insert(path.clone());
                Ok(())
            }
        };
        // A path we couldn't inspect gives no evidence that a file was deleted.
        if scanned.is_err() {
            result.blocked.insert(path);
        }
    }
    Ok(())
}

impl Replica {
    fn open(home: &Path) -> Result<Self> {
        #[cfg(unix)]
        let home = home.canonicalize()?;
        #[cfg(windows)]
        let home = std::path::absolute(home)?;
        let home_fd = disk::open(&home).context("Open the sync home")?;
        let atoms = directory(&home_fd, "atoms", true).context("Open the Atoms directory")?;
        directory(&atoms, "shared", true).context("Open shared files")?;
        let state = directory(&home_fd, "atoms-shared-state", true).context("Open the sync state directory")?;
        let identity = home.join("atoms-shared-state/replica");
        let id = match disk::state_file(&state, "replica").context("Read the replica identifier")? {
            Some(mut file) => {
                let mut text = String::new();
                file.read_to_string(&mut text)?;
                Uuid::parse_str(&text)?
            }
            None => {
                let id = Uuid::new_v4();
                store::write_private_atomic(&identity, id.to_string().as_bytes()).context("Save the replica identifier")?;
                id
            }
        };
        let replica = Self { home, id };
        replica.uploads().context("Open shared uploads")?;
        Ok(replica)
    }

    fn home_dir(&self) -> Result<Directory> {
        Ok(disk::open(&self.home)?)
    }

    fn root(&self) -> Result<Directory> {
        let atoms = directory(&self.home_dir()?, "atoms", false)?;
        Ok(directory(&atoms, "shared", true).context("Open shared files")?)
    }

    fn uploads(&self) -> Result<Directory> {
        let state = directory(&self.home_dir()?, "atoms-shared-state", false)?;
        Ok(directory(&state, "uploads", true)?)
    }

    fn history(&self) -> Result<Directory> {
        let state = directory(&self.home_dir()?, "atoms-shared-state", false)?;
        Ok(directory(&state, "history", true)?)
    }

    fn manifest(&self) -> Result<Manifest> {
        let _guard = MUTATION.lock().unwrap();
        let mut observed = Scan::default();
        scan(&self.root()?, "", &mut observed).context("Scan shared files")?;
        let mut changes = self.changes()?;
        let paths: BTreeSet<_> = observed
            .files
            .keys()
            .chain(changes.keys())
            .cloned()
            .collect();
        let mut dirty = false;
        for path in paths {
            if blocked(&observed.blocked, &path) {
                continue;
            }
            let version = observed.files.remove(&path);
            let change = changes.entry(path).or_default();
            if version != change.version {
                change.version = version;
                *change.clock.entry(self.id).or_default() += 1;
                dirty = true;
            }
        }
        if dirty {
            self.save_changes(&changes).context("Save shared revisions")?;
        }
        Ok(Manifest {
            replica: self.id,
            changes,
            blocked: observed.blocked,
        })
    }

    fn changes_path(&self) -> PathBuf {
        self.home.join("atoms-shared-state/changes.json")
    }

    fn changes(&self) -> Result<Changes> {
        let state = directory(&self.home_dir()?, "atoms-shared-state", false)?;
        match disk::state_file(&state, "changes.json")? {
            Some(mut file) => {
                let mut bytes = vec![];
                file.read_to_end(&mut bytes)?;
                Ok(serde_json::from_slice(&bytes)?)
            }
            None => Ok(Changes::new()),
        }
    }

    fn save_changes(&self, changes: &Changes) -> Result<()> {
        let _state = directory(&self.home_dir()?, "atoms-shared-state", false)?;
        Ok(store::write_private_atomic(
            &self.changes_path(),
            &serde_json::to_vec(changes)?,
        )?)
    }

    fn read(&self, path: &str, offset: u64) -> Result<String> {
        let (parts, name) = relative(path)?;
        let dir = parent(self.root()?, &parts, false)?.context("Shared folder moved.")?;
        let mut file = file(&dir, name)?.context("Shared file moved.")?;
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = Vec::new();
        file.take(CHUNK as u64).read_to_end(&mut bytes)?;
        Ok(BASE64_STANDARD.encode(bytes))
    }

    fn stage(&self, id: Uuid, offset: u64, data: &str) -> Result<()> {
        ensure!(
            data.len() <= CHUNK.div_ceil(3) * 4,
            "Shared file chunk is too large."
        );
        let bytes = BASE64_STANDARD.decode(data)?;
        ensure!(bytes.len() <= CHUNK, "Shared file chunk is too large.");
        let _guard = MUTATION.lock().unwrap();
        let dir = self.uploads()?;
        let name = id.to_string();
        let mut file = disk::stage(&dir, &name, offset == 0)?;
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.len() == offset,
            "Shared upload position changed."
        );
        file.seek(SeekFrom::Start(offset))?;
        file.write_all(&bytes)?;
        Ok(())
    }

    fn apply(
        &self,
        path: &str,
        expected: Option<Change>,
        next: Change,
        upload: Option<Uuid>,
        preserve: bool,
    ) -> Result<()> {
        let (parts, name) = relative(path)?;
        let _guard = MUTATION.lock().unwrap();
        let mut changes = self.changes()?;
        ensure!(
            changes.get(path) == expected.as_ref(),
            "Shared file revision changed during sync."
        );
        let previous = expected.as_ref().and_then(|change| change.version.as_ref());
        let target = next.version.as_ref();
        ensure!(
            upload.is_some() == (target.is_some() && previous != target),
            "Shared upload does not match the requested change."
        );
        let uploads = self.uploads()?;
        let staged = upload.map(|id| id.to_string());
        if let Some(staged) = &staged {
            // Windows requires write access to flush the same handle we verified.
            let file = disk::stage(&uploads, staged, false).context("Open the staged upload")?;
            ensure!(file.metadata()?.is_file(), "Shared uploads must be regular files.");
            ensure!(
                Some(&version(&file)?) == target,
                "Shared upload changed in transit."
            );
            file.sync_all().context("Flush the staged upload")?;
        }
        let root = self.root()?;
        let dir = parent(root.try_clone()?, &parts, staged.is_some())?;
        if let Some(dir) = dir {
            let current = file(&dir, name)?.as_ref().map(version).transpose()?;
            ensure!(
                current.as_ref() == previous,
                "Shared file changed during sync."
            );
            if previous != target {
                self.replace(
                    &root,
                    &dir,
                    name,
                    &uploads,
                    previous,
                    staged.as_deref(),
                    preserve,
                )?;
            }
        } else {
            ensure!(previous.is_none(), "Shared folder moved.");
        }
        changes.insert(path.into(), next);
        self.save_changes(&changes)
    }

    fn keep_displaced(
        &self,
        root: &Directory,
        uploads: &Directory,
        held: &str,
        name: &str,
    ) -> Result<()> {
        let copy = format!(
            "{}-{}",
            Uuid::new_v4(),
            name.chars().take(40).collect::<String>()
        );
        let (dir, path) = match directory(root, "Conflicts", true) {
            Ok(dir) => (dir, copy),
            Err(_) => (root.try_clone()?, format!("Conflict-{copy}")),
        };
        disk::rename(uploads, held, &dir, &path)?;
        disk::sync(&dir)?;
        Ok(())
    }

    fn replace(
        &self,
        root: &Directory,
        dir: &Directory,
        name: &str,
        uploads: &Directory,
        previous: Option<&Version>,
        staged: Option<&str>,
        preserve: bool,
    ) -> Result<()> {
        match (previous, staged) {
            (None, Some(staged)) => {
                remove_empty_tree(dir, name)?;
                disk::install(uploads, staged, dir, name)?;
            }
            (Some(previous), _) => {
                self.displace(root, dir, name, uploads, previous, staged, preserve)?;
            }
            _ => return Ok(()),
        }
        disk::sync(dir)?;
        Ok(())
    }

    fn displace(
        &self,
        root: &Directory,
        dir: &Directory,
        name: &str,
        uploads: &Directory,
        expected: &Version,
        staged: Option<&str>,
        preserve: bool,
    ) -> Result<()> {
        let held = format!(
            "held-{}--{}",
            Uuid::new_v4(),
            name.chars().take(40).collect::<String>()
        );
        if let Some(staged) = staged {
            disk::replace(uploads, staged, dir, name, &held)?;
        } else {
            disk::rename(dir, name, uploads, &held)?;
        }
        let unchanged = file(uploads, &held)
            .ok()
            .flatten()
            .as_ref()
            .and_then(|file| version(file).ok())
            .as_ref()
            == Some(expected);
        if preserve || !unchanged {
            self.keep_displaced(root, uploads, &held, name)?;
        } else {
            // An editor can still save through a handle it opened before the rename.
            let history = self.history()?;
            let archived = format!(
                "{}--{}--{}",
                Uuid::new_v4(),
                hash_text(expected),
                name.chars().take(32).collect::<String>(),
            );
            disk::rename(uploads, &held, &history, &archived)?;
            disk::sync(&history)?;
        }
        Ok(())
    }

    fn cancel(&self, id: Uuid) -> Result<()> {
        let _guard = MUTATION.lock().unwrap();
        match disk::remove_file(&self.uploads()?, &id.to_string()) {
            Ok(()) => Ok(()),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(err) => Err(err.into()),
        }
    }

    fn clean_uploads(&self) -> Result<()> {
        let _guard = MUTATION.lock().unwrap();
        let dir = self.uploads()?;
        for (name, _) in disk::entries(&dir)? {
            let name = name.as_str();
            if let Some((_, original)) = name
                .strip_prefix("held-")
                .and_then(|name| name.split_once("--"))
            {
                self.keep_displaced(&self.root()?, &dir, name, original)?;
                continue;
            }
            if Uuid::parse_str(name).is_err() {
                continue;
            }
            if file(&dir, name)?.is_some_and(|file| {
                file.metadata()
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|modified| modified.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(3600))
            }) {
                disk::remove_file(&dir, name)?;
            }
        }
        Ok(())
    }

    fn recover_history(&self, known: HistoryCache) -> Result<HistoryCache> {
        let _guard = MUTATION.lock().unwrap();
        let history = self.history()?;
        let root = self.root()?;
        let mut current = HistoryCache::new();
        for (name, _) in disk::entries(&history)? {
            let name = name.as_str();
            let Some((hash, original)) = name
                .split_once("--")
                .and_then(|(_, tail)| tail.split_once("--"))
            else {
                continue;
            };
            let Ok(Some(file)) = file(&history, name) else {
                continue;
            };
            let stamp = disk::stamp(&file)?;
            // Windows can defer write timestamps until the last writer closes its handle.
            if cfg!(windows) || known.get(name) != Some(&stamp) {
                let Ok(observed) = version(&file) else {
                    continue;
                };
                if hash_text(&observed) != hash {
                    self.keep_displaced(&root, &history, name, original)?;
                    continue;
                }
            }
            current.insert(name.to_owned(), stamp);
        }
        Ok(current)
    }

    async fn request(&self, request: Request) -> Result<Reply> {
        let replica = self.clone();
        tokio::task::spawn_blocking(move || match request {
            Request::Manifest => Ok(Reply::Manifest(replica.manifest()?)),
            Request::Read { path, offset } => Ok(Reply::Chunk(replica.read(&path, offset)?)),
            Request::Stage { id, offset, data } => {
                replica.stage(id, offset, &data)?;
                Ok(Reply::Done)
            }
            Request::Apply {
                path,
                expected,
                next,
                upload,
                preserve,
            } => {
                replica.apply(&path, expected, next, upload, preserve)?;
                Ok(Reply::Done)
            }
            Request::Cancel { id } => {
                replica.cancel(id)?;
                Ok(Reply::Done)
            }
        })
        .await?
    }
}

fn hash_text(version: &Version) -> String {
    version
        .hash
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

enum Endpoint {
    Local(Replica),
    Remote(machines::Connection),
}

impl Endpoint {
    async fn request(&mut self, request: Request) -> Result<Reply> {
        match self {
            Self::Local(replica) => replica.request(request).await,
            Self::Remote(peer) => {
                let args = serde_json::json!({ "request": request });
                let answer = peer.call(COMMAND, args).await.map_err(anyhow::Error::msg)?;
                Ok(serde_json::from_value(answer)?)
            }
        }
    }

    async fn manifest(&mut self) -> Result<Manifest> {
        match self.request(Request::Manifest).await? {
            Reply::Manifest(files) => Ok(files),
            _ => bail!("Expected a shared file manifest."),
        }
    }

    async fn apply(
        &mut self,
        path: &str,
        expected: Option<&Change>,
        next: &Change,
        upload: Option<Uuid>,
        preserve: bool,
    ) -> Result<()> {
        ensure!(
            matches!(
                self.request(Request::Apply {
                    path: path.into(),
                    expected: expected.cloned(),
                    next: next.clone(),
                    upload,
                    preserve,
                })
                .await?,
                Reply::Done
            ),
            "Expected a shared file receipt."
        );
        Ok(())
    }
}

async fn transfer(
    from: &mut Endpoint,
    to: &mut Endpoint,
    path: &str,
    desired: &Change,
    expected: Option<&Change>,
    preserve: bool,
) -> Result<()> {
    let Some(version) = desired
        .version
        .as_ref()
        .filter(|version| Some(*version) != contents(expected))
    else {
        if expected != Some(desired) {
            to.apply(
                path,
                expected,
                desired,
                None,
                preserve && contents(expected).is_some(),
            )
            .await?;
        }
        return Ok(());
    };
    let id = Uuid::new_v4();
    let transfer = async {
        let mut offset = 0;
        loop {
            let Reply::Chunk(data) = from
                .request(Request::Read {
                    path: path.into(),
                    offset,
                })
                .await?
            else {
                bail!("Expected a shared file chunk.");
            };
            let length = (version.size - offset).min(CHUNK as u64);
            ensure!(
                data.len() as u64 == length.div_ceil(3) * 4,
                "Shared file size changed during sync."
            );
            ensure!(
                matches!(
                    to.request(Request::Stage { id, offset, data }).await?,
                    Reply::Done
                ),
                "Expected a shared upload receipt."
            );
            offset += length;
            if offset == version.size {
                break;
            }
        }
        to.apply(path, expected, desired, Some(id), preserve).await
    }
    .await;
    if transfer.is_err() {
        let _ = to.request(Request::Cancel { id }).await;
    }
    transfer
}

fn contents(change: Option<&Change>) -> Option<&Version> {
    change.and_then(|change| change.version.as_ref())
}

struct Resolution {
    next: Change,
    preserve: bool,
}

fn resolve(here: Option<&Change>, there: Option<&Change>) -> Option<Resolution> {
    if here == there {
        return None;
    }
    let (a, b) = match (here, there) {
        (Some(a), Some(b)) => (a, b),
        (Some(change), None) | (None, Some(change)) => {
            return Some(Resolution {
                next: change.clone(),
                preserve: false,
            });
        }
        (None, None) => unreachable!(),
    };
    let (version, preserve) = match (a.includes(b), b.includes(a)) {
        (true, false) => (a.version.clone(), false),
        (false, true) => (b.version.clone(), false),
        _ => match (&a.version, &b.version) {
            (Some(a), Some(b)) => (Some(a.min(b).clone()), a != b),
            (a, b) => (a.clone().or_else(|| b.clone()), false),
        },
    };
    Some(Resolution {
        next: a.joined(b, version),
        preserve,
    })
}

fn descendants<'a, T>(
    items: &'a BTreeMap<String, T>,
    path: &str,
) -> impl Iterator<Item = (&'a String, &'a T)> {
    let prefix = format!("{path}/");
    items
        .range(prefix.clone()..)
        .take_while(move |(name, _)| name.starts_with(&prefix))
}

fn resolutions(here: &Manifest, there: &Manifest) -> BTreeMap<String, Resolution> {
    let paths: BTreeSet<_> = here.changes.keys().chain(there.changes.keys()).collect();
    let mut plans: BTreeMap<_, _> = paths
        .into_iter()
        .filter(|name| !blocked(&here.blocked, name) && !blocked(&there.blocked, name))
        .filter_map(|name| {
            resolve(here.changes.get(name), there.changes.get(name))
                .map(|plan| (name.clone(), plan))
        })
        .collect();
    let mut directory_conflicts = BTreeMap::new();
    for (name, plan) in &plans {
        if plan.next.version.is_none() {
            continue;
        }
        let directory = if contents(here.changes.get(name)).is_some() {
            there
        } else {
            here
        };
        if descendants(&directory.changes, name).any(|(path, original)| {
            original.version.is_some()
                && plans
                    .get(path)
                    .is_none_or(|plan| plan.next.version.is_some())
        }) {
            directory_conflicts.insert(name.clone(), directory);
        }
    }
    // A changed directory keeps its unchanged children as well as the new work.
    for (name, directory) in directory_conflicts {
        let root = plans.get_mut(&name).unwrap();
        root.next.version = None;
        *root.next.clock.entry(here.replica).or_default() += 1;
        root.preserve = true;
        for (path, revision) in descendants(&directory.changes, &name) {
            if let Some(plan) = plans.get_mut(path) {
                if plan.next.version != revision.version {
                    plan.next.version = revision.version.clone();
                    *plan.next.clock.entry(here.replica).or_default() += 1;
                }
            }
        }
    }
    plans
}

async fn reconcile_manifests(
    local: &mut Endpoint,
    peer: &mut Endpoint,
    here: &Manifest,
    there: &Manifest,
) -> Result<()> {
    let plans = resolutions(here, there);
    let mut paths: Vec<_> = plans.iter().collect();
    // Delete old paths before putting files in their place.
    paths.sort_by_key(|(_, plan)| plan.next.version.is_some());
    let mut failed = BTreeSet::new();
    let mut error = None;
    for (name, plan) in paths {
        if blocked(&failed, name) {
            continue;
        }
        let a = here.changes.get(name);
        let b = there.changes.get(name);
        let changed = async {
            if plan.next.version.as_ref() == contents(a) {
                transfer(local, peer, name, &plan.next, b, plan.preserve).await?;
                if a != Some(&plan.next) {
                    local.apply(name, a, &plan.next, None, false).await?;
                }
            } else {
                transfer(peer, local, name, &plan.next, a, plan.preserve).await?;
                if b != Some(&plan.next) {
                    peer.apply(name, b, &plan.next, None, false).await?;
                }
            }
            Ok::<_, anyhow::Error>(())
        }
        .await;
        if let Err(err) = changed {
            failed.insert(name.clone());
            error.get_or_insert(err.context(format!("Sync {name}")));
        }
    }
    error.map_or(Ok(()), Err)
}

async fn sync_peer(replica: &Replica, machine: &machines::Saved) -> Result<()> {
    let connection = tokio::time::timeout(machines::SWEEP, machines::Connection::open(machine))
        .await
        .context("Connection timed out.")?
        .map_err(anyhow::Error::msg)?;
    let mut local = Endpoint::Local(replica.clone());
    let mut peer = Endpoint::Remote(connection);
    let there = peer.manifest().await?;
    if there.replica == replica.id {
        return Ok(());
    }
    let here = local.manifest().await?;
    reconcile_manifests(&mut local, &mut peer, &here, &there).await
}

pub(super) struct Shared {
    replica: Replica,
}

impl Shared {
    pub(super) fn open(home: &Path) -> Result<Self> {
        Ok(Self {
            replica: Replica::open(home)?,
        })
    }

    pub(super) async fn run(&self) {
        let mut errors = BTreeMap::new();
        let mut history_cache = HistoryCache::new();
        loop {
            let replica = self.replica.clone();
            history_cache = tokio::task::spawn_blocking(move || {
                let _ = replica.clean_uploads();
                replica.recover_history(history_cache)
            })
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_default();
            let mut next = BTreeMap::new();
            for machine in machines::load()
                .await
                .into_iter()
                .filter(|machine| !machine.off)
            {
                if let Err(err) = sync_peer(&self.replica, &machine).await {
                    let err = format!("{err:#}");
                    if errors.get(&machine.id) != Some(&err) {
                        eprintln!("[atoms shared] {}: {err}", machine.name);
                    }
                    next.insert(machine.id, err);
                }
            }
            errors = next;
            tokio::time::sleep(INTERVAL).await;
        }
    }
}

/// Handles the shared-folder protocol over the authenticated server connection.
pub(crate) async fn request(request: Request) -> Result<Reply, Fail> {
    let shared = super::service()?
        .shared
        .as_ref()
        .context("The shared folder could not start.")?;
    Ok(shared.replica.request(request).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Scratch(PathBuf);

    impl Scratch {
        fn new() -> Result<Self> {
            let path = std::env::temp_dir().join(format!("carbon-atom-share-{}", Uuid::new_v4()));
            fs::create_dir(&path)?;
            Ok(Self(path))
        }

        fn replica(&self, name: &str) -> Result<(Replica, PathBuf)> {
            let path = self.0.join(name);
            fs::create_dir(&path)?;
            Ok((Replica::open(&path)?, path.join("atoms/shared")))
        }
    }

    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    async fn sync(local: &Replica, peer: &Replica) -> Result<()> {
        reconcile_manifests(
            &mut Endpoint::Local(local.clone()),
            &mut Endpoint::Local(peer.clone()),
            &local.manifest()?,
            &peer.manifest()?,
        )
        .await
    }

    fn conflicts(folder: &Path) -> Result<Vec<PathBuf>> {
        Ok(fs::read_dir(folder.join("Conflicts"))?
            .map(|entry| entry.map(|entry| entry.path()))
            .collect::<std::io::Result<_>>()?)
    }

    #[test]
    fn unreadable_state_never_becomes_an_empty_change_history() -> Result<()> {
        let scratch = Scratch::new()?;
        let (replica, folder) = scratch.replica("state")?;
        fs::write(folder.join("plan.md"), "Preserve the revision")?;
        replica.manifest()?;
        let path = replica.changes_path();
        fs::remove_file(&path)?;
        fs::create_dir(&path)?;
        assert!(replica.manifest().is_err());
        assert_eq!(fs::read_to_string(folder.join("plan.md"))?, "Preserve the revision");
        Ok(())
    }

    #[tokio::test]
    async fn a_file_conflicting_with_a_changed_directory_preserves_both() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        fs::create_dir_all(here.join("draft/notes"))?;
        fs::write(here.join("draft/notes/old.md"), "Keep this")?;
        sync(&local, &peer).await?;

        fs::remove_dir_all(here.join("draft"))?;
        fs::write(here.join("draft"), "Plan file")?;
        fs::write(there.join("draft/notes/new.md"), "New progress")?;
        sync(&local, &peer).await?;
        sync(&local, &peer).await?;

        for folder in [here, there] {
            assert_eq!(
                fs::read_to_string(folder.join("draft/notes/old.md"))?,
                "Keep this"
            );
            assert_eq!(
                fs::read_to_string(folder.join("draft/notes/new.md"))?,
                "New progress"
            );
            let copies = conflicts(&folder)?;
            assert_eq!(copies.len(), 1);
            assert_eq!(fs::read_to_string(&copies[0])?, "Plan file");
        }
        Ok(())
    }

    #[tokio::test]
    async fn a_file_can_replace_an_unchanged_nested_directory() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        fs::create_dir_all(here.join("draft/notes"))?;
        fs::write(here.join("draft/notes/old.md"), "Old plan")?;
        sync(&local, &peer).await?;

        fs::remove_dir_all(here.join("draft"))?;
        fs::write(here.join("draft"), "New plan")?;
        sync(&local, &peer).await?;
        assert_eq!(fs::read_to_string(there.join("draft"))?, "New plan");
        assert!(!there.join("Conflicts").exists());
        Ok(())
    }

    #[tokio::test]
    async fn a_deletion_survives_reverse_sync_and_a_stale_relay() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        let (relay, relay_folder) = scratch.replica("relay")?;
        fs::write(here.join("plan.md"), "Original")?;
        sync(&local, &peer).await?;
        sync(&peer, &relay).await?;

        fs::remove_file(here.join("plan.md"))?;
        sync(&peer, &local).await?;
        sync(&relay, &local).await?;
        for folder in [&here, &there, &relay_folder] {
            assert!(!folder.join("plan.md").exists());
        }
        fs::write(relay_folder.join("plan.md"), "Original")?;
        sync(&local, &relay).await?;
        sync(&peer, &local).await?;
        for folder in [&here, &there, &relay_folder] {
            assert_eq!(fs::read_to_string(folder.join("plan.md"))?, "Original");
        }
        Ok(())
    }

    #[tokio::test]
    async fn restoring_a_previous_conflict_keeps_both_concurrent_versions() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        fs::write(here.join("plan.md"), "Initial")?;
        sync(&local, &peer).await?;
        fs::write(here.join("plan.md"), "Left edit")?;
        fs::write(there.join("plan.md"), "Right edit")?;
        sync(&local, &peer).await?;
        sync(&local, &peer).await?;

        let old_copy = conflicts(&there)?.pop().context("missing conflict copy")?;
        let restored = fs::read(&old_copy)?;
        let winner = fs::read(here.join("plan.md"))?;
        let next = (0..100)
            .map(|id| format!("new edit {id}"))
            .find(|text| {
                Sha256::digest(text.as_bytes()) < Sha256::digest(&restored)
                    && text.as_bytes() != winner
            })
            .context("fixture needs a winning edit")?;
        fs::write(here.join("plan.md"), &next)?;
        fs::rename(old_copy, there.join("plan.md"))?;
        sync(&local, &peer).await?;
        sync(&local, &peer).await?;
        for folder in [&here, &there] {
            assert_eq!(fs::read_to_string(folder.join("plan.md"))?, next);
            let copies = conflicts(folder)?;
            assert_eq!(copies.len(), 1);
            assert_eq!(fs::read(&copies[0])?, restored);
        }
        Ok(())
    }

    #[test]
    fn a_save_after_the_version_check_survives_replacement_and_deletion() -> Result<()> {
        let scratch = Scratch::new()?;
        let (replica, folder) = scratch.replica("editor")?;
        let path = folder.join("plan.md");
        let root = replica.root()?;
        let uploads = replica.uploads()?;
        for staged in [Some(Uuid::new_v4()), None] {
            fs::write(&path, "Known bytes")?;
            let expected = version(&File::open(&path)?)?;
            let pending = folder.join("local-save");
            fs::write(&pending, "Local save")?;
            fs::rename(pending, &path)?;
            if let Some(id) = staged {
                replica.stage(id, 0, &BASE64_STANDARD.encode("Synced edit"))?;
            }
            replica.displace(
                &root,
                &root,
                "plan.md",
                &uploads,
                &expected,
                staged.map(|id| id.to_string()).as_deref(),
                false,
            )?;
            if staged.is_some() {
                assert_eq!(fs::read_to_string(&path)?, "Synced edit");
            } else {
                assert!(!path.exists());
            }
        }
        let copies = conflicts(&folder)?;
        assert_eq!(copies.len(), 2);
        for copy in copies {
            assert_eq!(fs::read_to_string(copy)?, "Local save");
        }
        Ok(())
    }

    #[tokio::test]
    async fn a_save_through_an_open_handle_is_recovered_after_sync() -> Result<()> {
        let scratch = Scratch::new()?;
        let (local, here) = scratch.replica("here")?;
        let (peer, there) = scratch.replica("there")?;
        let mut history = HistoryCache::new();
        for (name, replacement) in [("replace.md", Some("Synced edit")), ("delete.md", None)] {
            let origin = here.join(name);
            let target = there.join(name);
            fs::write(&origin, "Original")?;
            sync(&local, &peer).await?;
            let mut editor = fs::OpenOptions::new().append(true).open(&target)?;
            if let Some(replacement) = replacement {
                fs::write(&origin, replacement)?;
            } else {
                fs::remove_file(&origin)?;
            }
            sync(&local, &peer).await?;
            history = peer.recover_history(history)?;
            assert!(!there.join("Conflicts").exists());
            editor.write_all(b" and a late save")?;
            editor.sync_all()?;
            history = peer.recover_history(history)?;
            let recovered = conflicts(&there)?.pop().context("missing late save")?;
            assert_eq!(fs::read_to_string(&recovered)?, "Original and a late save");
            if let Some(replacement) = replacement {
                assert_eq!(fs::read_to_string(&target)?, replacement);
            } else {
                assert!(!target.exists());
            }
            fs::remove_file(recovered)?;
            fs::remove_dir(there.join("Conflicts"))?;
        }
        Ok(())
    }
}
