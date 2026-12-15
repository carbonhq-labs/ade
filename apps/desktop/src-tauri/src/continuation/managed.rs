mod filters;

use super::*;
use anyhow::bail;
use git2::{Repository, RepositoryState, Tree};
use std::{
    fmt::Write,
    io::{ErrorKind, Read},
    path::Path,
};

const LIMIT: usize = 200 * 1024;
const LARGE: &str = "Keep task changes under 200 KB, including originals and the diff.";
const UNSAFE: &str = "Remove hidden files, credentials and unsafe paths before moving.";
const REGULAR: &str = "Only regular, non-executable text files can move.";
const CONFLICT: &str = "The destination must be clean and match the reviewed commit.";
static INSTALL: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Checkpoint {
    head: String,
    changes: Vec<Change>,
    history: Vec<AgentEvent>,
    title: String,
    harness: Harness,
    model: ModelId,
    effort: Option<Effort>,
    fast: bool,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    path: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    original: Option<String>,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    content: Option<String>,
}

fn credential(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    if lower.contains("private key-----")
        || lower.contains("bearer ")
        || lower.contains("authorization: basic ")
    {
        return true;
    }
    if lower.split("://").skip(1).any(|url| {
        url.split(['/', '?', '#', ' ', '\n', '\t'])
            .next()
            .is_some_and(|host| host.contains('@'))
    }) {
        return true;
    }
    let prefixes = "ghp_ gho_ ghu_ ghs_ ghr_ github_pat_ sk- akia xoxb- xoxa- xoxp- xoxr- xoxs-";
    for prefix in prefixes.split_ascii_whitespace() {
        if lower.match_indices(prefix).any(|(i, _)| {
            if i > 0 && lower.as_bytes()[i - 1].is_ascii_alphanumeric() {
                return false;
            }
            lower[i + prefix.len()..]
                .bytes()
                .take_while(|b| b.is_ascii_alphanumeric() || b"_-".contains(b))
                .take(16)
                .count()
                == 16
        }) {
            return true;
        }
    }
    lower.split(['\n', ',']).any(|s| {
        s.match_indices([':', '=']).any(|(i, _)| {
            let name = s[..i].trim_end_matches([' ', '\t', '"', '\'']);
            let value = s[i + 1..].trim_start_matches([' ', '\t', '"', '\'']);
            "password passwd secret token api_key apikey api-key access_key"
                .split_ascii_whitespace()
                .any(|key| name.ends_with(key))
                && value
                    .bytes()
                    .take_while(|b| b.is_ascii_alphanumeric() || b"_-/+.".contains(b))
                    .take(8)
                    .count()
                    == 8
        })
    })
}

fn safe_path(path: &str) -> bool {
    const SENSITIVE: &str = "credential credentials secret secrets password passwords env pem key p8 p12 pfx jks keystore apikey token";
    path.len() <= 512
        && !credential(path)
        && path.split('/').all(|part| {
            let name = part.to_ascii_lowercase();
            !part.is_empty()
                && part.len() <= 255
                && !part.starts_with(['.', '-', ' '])
                && !part.ends_with(['.', ' '])
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"_@+()[]. -".contains(&b))
                && !name
                    .split(['.', '-', '_'])
                    .any(|word| SENSITIVE.split_ascii_whitespace().any(|s| word == s))
                && !["node_modules", "id_rsa", "id_ed25519", "id_dsa", "id_ecdsa"]
                    .iter()
                    .any(|pattern| name.contains(pattern))
        })
}

fn decode(value: Option<&str>, remaining: &mut usize) -> Result<Option<String>> {
    let Some(value) = value else { return Ok(None) };
    ensure!(value.len() <= remaining.div_ceil(3) * 4, "{LARGE}");
    let bytes = STANDARD.decode(value).context("Invalid file encoding.")?;
    *remaining = remaining.checked_sub(bytes.len()).context(LARGE)?;
    let text = String::from_utf8(bytes).context(REGULAR)?;
    ensure!(
        !text.replace("\r\n", "\n").chars().any(|c| {
            (c.is_control() && !matches!(c, '\n' | '\t'))
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        }),
        "{REGULAR}"
    );
    ensure!(!credential(&text), "{UNSAFE}");
    Ok(Some(text))
}

/// Build the patch here: the peer never supplies Git instructions or file modes.
fn patch(changes: &[Change]) -> Result<String> {
    ensure!(changes.len() <= 100, "Move up to 100 files at a time.");
    let mut paths: Vec<String> = Vec::new();
    let mut diff = String::new();
    let mut remaining = LIMIT;
    for file in changes {
        let path = &file.path;
        ensure!(safe_path(path), "{UNSAFE}");
        let key = format!("{}/", path.to_ascii_lowercase());
        ensure!(
            !paths
                .iter()
                .any(|p| p.starts_with(&key) || key.starts_with(p)),
            "Conflicting paths."
        );
        paths.push(key);
        ensure!(file.original != file.content, "Missing file change.");
        let before = decode(file.original.as_deref(), &mut remaining)?;
        let after = decode(file.content.as_deref(), &mut remaining)?;
        if let (Some(old), Some(new)) = (&before, &after) {
            let path = Some(Path::new(path));
            let mut edit =
                git2::Patch::from_buffers(old.as_bytes(), path, new.as_bytes(), path, None)?;
            diff.push_str(std::str::from_utf8(&edit.to_buf()?)?);
            ensure!(diff.len() <= remaining, "{LARGE}");
            continue;
        }
        writeln!(diff, "diff --git \"a/{path}\" \"b/{path}\"")?;
        let (mode, prefix, text) = match (before, after) {
            (Some(old), None) => ("deleted", '-', old),
            (None, Some(new)) => ("new", '+', new),
            _ => unreachable!(),
        };
        writeln!(diff, "{mode} file mode 100644")?;
        if !text.is_empty() {
            let n = text.lines().count();
            if prefix == '+' {
                writeln!(diff, "--- /dev/null\n+++ \"b/{path}\"\n@@ -0,0 +1,{n} @@")?;
            } else {
                writeln!(diff, "--- \"a/{path}\"\n+++ /dev/null\n@@ -1,{n} +0,0 @@")?;
            }
            for line in text.split_inclusive('\n') {
                diff.push(prefix);
                diff.push_str(line);
                if !line.ends_with('\n') {
                    diff.push_str("\n\\ No newline at end of file\n");
                }
            }
        }
        ensure!(diff.len() <= remaining, "{LARGE}");
    }
    Ok(diff)
}

impl Checkpoint {
    fn validate(&mut self) -> Result<String> {
        ensure!(self.head.len() == 40 && oid(&self.head), "Invalid commit.");
        ensure!(
            self.harness.names_a_cli()
                && self
                    .harness
                    .controls()
                    .modes
                    .contains(&ApprovalPolicy::Manual)
                && !matches!(self.harness, Harness::Acp(_))
                && !self.model.as_str().starts_with('-')
                && !self.model.as_str().chars().any(char::is_control)
                && self.model.as_str().len() <= 256
                && self.title.len() <= 4096,
            "Invalid session settings."
        );
        ensure!(!self.history.is_empty(), "There are no messages to move.");
        for event in &mut self.history {
            let (_, text) = message(event).context("Invalid conversation.")?;
            ensure!(!credential(text), "{UNSAFE}");
            event.turn_id = None;
            match &mut event.payload {
                Payload::UserMessage {
                    images,
                    issues,
                    mcp_servers,
                    baseline,
                    cwd,
                    from,
                    annotations,
                    ..
                } => {
                    images.clear();
                    issues.clear();
                    mcp_servers.clear();
                    *baseline = None;
                    *cwd = None;
                    *from = None;
                    annotations.clear();
                }
                Payload::AssistantText {
                    block, started_at, ..
                } => {
                    *block = None;
                    *started_at = None;
                }
                _ => unreachable!(),
            }
        }
        let log = serde_json::to_string(&self.history)?;
        ensure!(log.len() <= MAX_HISTORY, "The conversation exceeds 2 MB.");
        ensure!(
            !credential(&log) && !credential(&self.title) && !credential(self.model.as_str()),
            "{UNSAFE}"
        );
        self.changes.sort_by(|a, b| a.path.cmp(&b.path));
        patch(&self.changes)
    }
}

fn checkout_root(cwd: &str) -> Result<Repository> {
    let repo = Repository::open(cwd)?;
    let root = Path::new(cwd);
    ensure!(
        root.is_absolute()
            && !store::is_link(&root.symlink_metadata()?)
            && repo.workdir().context(CONFLICT)?.canonicalize()? == root.canonicalize()?,
        "{CONFLICT}"
    );
    let index = repo.index()?;
    ensure!(
        repo.state() == RepositoryState::Clean
            && !index.has_conflicts()
            && ![
                "BISECT_LOG",
                "sequencer",
                "index.lock",
                "rebase-apply",
                "rebase-merge"
            ]
            .iter()
            .any(|name| repo.path().join(name).exists()),
        "Finish the current Git operation before moving."
    );
    ensure!(
        !index.iter().any(|e| {
            e.flags & git2::IndexEntryFlag::VALID.bits() != 0
                || e.flags_extended & git2::IndexEntryExtendedFlag::SKIP_WORKTREE.bits() != 0
        }),
        "Use a full checkout without hidden index changes."
    );
    Ok(repo)
}

/// A missing parent is fine for additions; an existing symlink is never a directory.
fn regular_path(root: &Path, path: &str) -> Result<Option<std::fs::File>> {
    let mut file = root.to_owned();
    let mut parts = path.split('/').peekable();
    while let Some(part) = parts.next() {
        file.push(part);
        let meta = match file.symlink_metadata() {
            Ok(meta) => meta,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        ensure!(!store::is_link(&meta), "{REGULAR}");
        if parts.peek().is_some() {
            ensure!(meta.is_dir(), "{REGULAR}");
        } else {
            ensure!(meta.is_file(), "{REGULAR}");
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                ensure!(meta.mode() & 0o111 == 0 && meta.nlink() == 1, "{REGULAR}");
            }
            return Ok(Some(store::open_regular_nofollow(&file)?));
        }
    }
    bail!("{UNSAFE}")
}

fn read_change(
    repo: &Repository,
    tree: &Tree<'_>,
    path: &str,
    remaining: &mut usize,
) -> Result<Change> {
    ensure!(
        safe_path(path) && !repo.status_should_ignore(Path::new(path))?,
        "{UNSAFE}"
    );
    let root = repo.workdir().context(CONFLICT)?;
    let original = match tree.get_path(Path::new(path)) {
        Ok(entry) => {
            ensure!(entry.filemode() == 0o100644, "{REGULAR}");
            let (size, _) = repo.odb()?.read_header(entry.id())?;
            *remaining = remaining.checked_sub(size).context(LARGE)?;
            Some(STANDARD.encode(repo.find_blob(entry.id())?.content()))
        }
        Err(e) if e.code() == git2::ErrorCode::NotFound => None,
        Err(e) => return Err(e.into()),
    };
    let content = if let Some(file) = regular_path(root, path)? {
        let mut bytes = Vec::new();
        file.take(*remaining as u64 + 1).read_to_end(&mut bytes)?;
        *remaining = remaining.checked_sub(bytes.len()).context(LARGE)?;
        Some(STANDARD.encode(bytes))
    } else {
        None
    };
    Ok(Change {
        path: path.to_owned(),
        original,
        content,
    })
}

async fn status(cwd: &str) -> Result<Vec<String>> {
    let mut child = git::command()
        .args([
            "--no-optional-locks",
            "-c",
            "core.fileMode=true",
            "-c",
            "core.symlinks=true",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ])
        .current_dir(cwd)
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let mut data = String::new();
    child
        .stdout
        .take()
        .unwrap()
        .take(65536)
        .read_to_string(&mut data)
        .await
        .context(UNSAFE)?;
    ensure!(
        data.len() < 65536 && data.split_terminator('\0').count() <= 100,
        "Move up to 100 files at a time."
    );
    ensure!(child.wait().await?.success(), "Couldn’t read Git status.");
    data.split_terminator('\0')
        .map(|record| {
            let path = record.get(3..).context(UNSAFE)?;
            ensure!(safe_path(path), "{UNSAFE}");
            Ok(path.to_owned())
        })
        .collect()
}

async fn snapshot(cwd: &str) -> Result<(String, Vec<Change>)> {
    let mut paths = status(cwd).await?;
    paths.sort();
    let cwd = cwd.to_owned();
    tokio::task::spawn_blocking(move || {
        let repo = checkout_root(&cwd)?;
        let commit = repo.head()?.peel_to_commit()?;
        let tree = commit.tree()?;
        let mut remaining = LIMIT;
        let changes = paths
            .iter()
            .map(|path| read_change(&repo, &tree, path, &mut remaining))
            .collect::<Result<Vec<_>>>()?;
        filters::check(&repo, &changes)?;
        Ok((commit.id().to_string(), changes))
    })
    .await?
}

async fn settled(cwd: &str) -> Result<Vec<crate::session::TaskActivity>> {
    let mut guards = Vec::new();
    for item in store::cached_index()
        .await?
        .iter()
        .filter(|item| item.cwd == cwd)
    {
        let guard = manager()
            .task_activity(&item.session_id)
            .await
            .filter(|s| !s.busy)
            .context("Wait for the turn and queued prompts to finish.")?;
        guards.push(guard);
    }
    Ok(guards)
}

/// Keep the session idle while checking that the working files stayed put.
pub(crate) async fn capture(id: &str) -> Result<Checkpoint> {
    let item = store::get_session_index_item(id)
        .await?
        .context("Conversation unavailable.")?;
    let _guards = settled(&item.cwd).await?;
    let (head, changes) = snapshot(&item.cwd).await?;
    let mut checkpoint = Checkpoint {
        head,
        changes,
        history: dialogue(store::list_session_events(id).await?),
        title: item.title,
        harness: item.harness,
        model: item.model,
        effort: item.effort,
        fast: item.fast,
    };
    checkpoint.validate()?;
    let (head, changes) = snapshot(&item.cwd).await?;
    ensure!(
        head == checkpoint.head && changes == checkpoint.changes,
        "Work changed during capture. Try again."
    );
    Ok(checkpoint)
}

async fn apply(cwd: &str, diff: &str, reverse: bool) -> Result<()> {
    if diff.is_empty() {
        return Ok(());
    }
    let mut git = git::command();
    git.args([
        "-c",
        "apply.ignoreWhitespace=no",
        "apply",
        "--whitespace=nowarn",
    ]);
    if reverse {
        git.arg("--reverse");
    }
    let mut child = git
        .current_dir(cwd)
        .stdin(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()?;
    child
        .stdin
        .take()
        .unwrap()
        .write_all(diff.as_bytes())
        .await?;
    ensure!(child.wait().await?.success(), "{CONFLICT}");
    Ok(())
}

async fn install(cwd: &str, checkpoint: &Checkpoint, diff: &str) -> Result<()> {
    ensure!(status(cwd).await?.is_empty(), "{CONFLICT}");
    {
        let repo = checkout_root(cwd)?;
        let commit = repo.head()?.peel_to_commit()?;
        ensure!(commit.id().to_string() == checkpoint.head, "{CONFLICT}");
        let tree = commit.tree()?;
        let mut remaining = LIMIT * 2;
        filters::check(&repo, &checkpoint.changes)?;
        for change in &checkpoint.changes {
            let current = read_change(&repo, &tree, &change.path, &mut remaining)?;
            ensure!(
                current.original == change.original && current.content == change.original,
                "{CONFLICT}"
            );
        }
    }
    apply(cwd, diff, false).await
}

async fn receipt(operation: &str) -> Result<std::path::PathBuf> {
    let uuid = Uuid::parse_str(operation)?;
    ensure!(
        uuid.get_version_num() == 4 && uuid.to_string() == operation,
        "Invalid handoff."
    );
    Ok(store::get_sessions_dir()
        .await?
        .join(format!(".handoff-{operation}")))
}

/// The worker reserves the session id before sending the request, so a lost reply needs no second apply.
pub(crate) async fn install_cloud(
    project: &str,
    checkpoint: Checkpoint,
    operation: String,
    sink: Sink,
) -> Result<String> {
    let _install = INSTALL
        .try_lock()
        .context("Another restore is in progress.")?;
    let path = receipt(&operation).await?;
    ensure!(
        store::get_session_index_item(&operation).await?.is_none()
            && !fs::try_exists(store::get_session_path(&operation).await?).await?,
        "Session already exists."
    );
    let mut marker = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .await?;
    marker.write_all(b"installing").await?;
    marker.sync_all().await?;
    let result = restore_as(project, checkpoint, true, sink, operation.clone()).await;
    if result.is_ok() {
        drop(marker);
        let _ = fs::remove_file(path).await;
    } else {
        marker.set_len(0).await?;
        use tokio::io::AsyncSeekExt;
        marker.rewind().await?;
        marker.write_all(b"refused").await?;
    }
    result.map(|_| operation)
}

/// Fence a late install before reporting that a request never reached this guest.
pub(crate) async fn outcome(operation: String) -> Result<bool> {
    let _install = INSTALL.try_lock().context("A handoff is still running.")?;
    let path = receipt(&operation).await?;
    if store::get_session_index_item(&operation).await?.is_some() {
        return Ok(true);
    }
    if fs::try_exists(&path).await? {
        ensure!(
            fs::read(path).await? == b"refused",
            "Check the interrupted checkout before continuing."
        );
    } else {
        let mut marker = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .await?;
        marker.write_all(b"refused").await?;
    }
    Ok(false)
}

pub(crate) async fn restore(
    project: &str,
    checkpoint: Checkpoint,
    in_place: bool,
    sink: Sink,
) -> Result<SessionSnapshot> {
    let _install = if in_place {
        Some(
            INSTALL
                .try_lock()
                .context("Another restore is in progress.")?,
        )
    } else {
        None
    };
    restore_as(
        project,
        checkpoint,
        in_place,
        sink,
        Uuid::new_v4().to_string(),
    )
    .await
}

async fn restore_as(
    project: &str,
    mut checkpoint: Checkpoint,
    in_place: bool,
    sink: Sink,
    id: String,
) -> Result<SessionSnapshot> {
    let diff = checkpoint.validate()?;
    let log = prepare_log(&id, &mut checkpoint.history)?;
    let root = Path::new(project);
    if in_place {
        ensure!(
            !cfg!(feature = "desktop")
                && root == std::env::home_dir().context(CONFLICT)?.join("project"),
            "{CONFLICT}"
        );
    }
    ensure!(target(project).await? == checkpoint.head, "{CONFLICT}");
    checkout_root(project)?;
    let name = format!("move-{}", &id[..12]);
    let _guards;
    let cwd = if in_place {
        _guards = settled(project).await?;
        project.to_owned()
    } else {
        for dir in [root.join(".claude"), git::worktrees_dir(root)] {
            match fs::symlink_metadata(&dir).await {
                Ok(meta) => ensure!(meta.is_dir() && !store::is_link(&meta), "{UNSAFE}"),
                Err(e) if e.kind() == ErrorKind::NotFound => break,
                Err(e) => return Err(e.into()),
            }
        }
        git::create_worktree(project, &name, &checkpoint.head).await?
    };
    let mut installed = false;
    let result = async {
        install(&cwd, &checkpoint, &diff).await?;
        installed = true;
        let (head, changes) = snapshot(&cwd).await?;
        ensure!(
            head == checkpoint.head && changes == checkpoint.changes,
            "The restored files didn’t match the review."
        );
        let branch = git::head_branch(&cwd).await;
        let mut item = SessionIndexItem::new(
            &id,
            checkpoint.harness,
            &cwd,
            project,
            (!in_place).then_some(name.as_str()),
            branch.as_deref(),
            &checkpoint.title,
            checkpoint.model,
            checkpoint.effort,
            ApprovalPolicy::Manual,
            checkpoint.fast,
            None,
        );
        item.title = checkpoint.title;
        publish(item, checkpoint.history, log, sink).await
    }
    .await;
    if result.is_err() {
        if !in_place {
            let _ = git::remove_worktree(project, &cwd, Some(&git::worktree_branch(&name))).await;
        } else if installed {
            apply(&cwd, &diff, true)
                .await
                .context("Couldn’t undo the failed transfer.")?;
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn change(path: &str, bytes: &[u8]) -> Change {
        Change {
            path: path.to_owned(),
            original: None,
            content: Some(STANDARD.encode(bytes)),
        }
    }

    fn fixture(text: &str) -> Checkpoint {
        serde_json::from_value(json!({
            "head": "a".repeat(40), "changes": [], "title": "Test", "harness": "codex",
            "model": "gpt-6.1-sol", "effort": null, "fast": false,
            "history": [{
                "id": "event", "sessionId": "old", "harness": "codex", "seq": 5,
                "ts": "2026-12-15T00:00:00Z",
                "payload": { "type": "user_message", "text": text, "cwd": "/private/path",
                    "images": [{"path":"/private/image"}], "mcpServers":["private"] }
            }]
        }))
        .unwrap()
    }

    #[test]
    fn rejects_unsafe_changes_and_credentials_on_both_sides_of_a_move() {
        for path in [
            "../outside",
            "/tmp/x",
            "a//b",
            "file\n",
            "a/.git/config",
            ".env",
            "id_rsa.pub",
            "credentials.json",
            "config.key",
            "token.txt",
            "secrets/test",
            "a\\b",
            "node_modules/lib",
        ] {
            assert!(patch(&[change(path, b"text")]).is_err(), "{path}");
        }
        for text in [
            "\0",
            "hidden\u{202e}",
            "a\rb",
            "-----BEGIN PRIVATE KEY-----",
            "sk-0123456789abcdefgh",
            "API_KEY=abcd1234",
            "https://user:pass@example.invalid/private",
        ] {
            assert!(patch(&[change("file", text.as_bytes())]).is_err());
        }
        assert!(patch(&[change("file", &[0xff])]).is_err());
        assert!(patch(&[change("file", &vec![b'x'; LIMIT])]).is_err());
        assert!(patch(&[change("dir", b"x"), change("DIR/file", b"y")]).is_err());
        assert!(serde_json::from_value::<Change>(json!({"path":"p","content":"YQ=="})).is_err());
        let mut unsafe_message = fixture("token: abcdefghijklmnopqrstuvwxyz");
        assert!(unsafe_message.validate().is_err());
        let mut clean = fixture("continue");
        clean.validate().unwrap();
        assert!(!serde_json::to_string(&clean).unwrap().contains("private"));
    }

    #[cfg(all(unix, not(feature = "desktop")))]
    #[tokio::test]
    async fn moves_only_reviewed_files_and_dialogue() -> Result<()> {
        use std::os::unix::fs::symlink;
        let Some(home) = std::env::var_os("CARBON_MANAGED_TEST_HOME") else {
            let home = std::env::temp_dir().join(format!("carbon-managed-{}", Uuid::new_v4()));
            fs::create_dir(&home).await?;
            let status = std::process::Command::new(std::env::current_exe()?)
                .args([
                    "--exact",
                    "continuation::managed::tests::moves_only_reviewed_files_and_dialogue",
                ])
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap())
                .env("HOME", &home)
                .env("CARBON_HOME", home.join("carbon"))
                .env("CARBON_MANAGED_TEST_HOME", &home)
                .status()?;
            fs::remove_dir_all(home).await?;
            assert!(status.success());
            return Ok(());
        };
        let home = Path::new(&home).canonicalize()?;
        let local = home.join("local");
        let cloud = home.join("project");
        let src = local.to_str().unwrap();
        let dst = cloud.to_str().unwrap();
        let repo = Repository::init(src)?;
        fs::write(local.join(".gitignore"), "ignored\n.claude\n").await?;
        fs::write(local.join("edit"), "before").await?;
        fs::write(local.join("remove"), "obsolete\n").await?;
        symlink(&home, local.join("escape"))?;
        run(src, &["add", "."]).await?;
        let who = git2::Signature::now("Carbon test", "test@example.invalid")?;
        let tree = repo.find_tree(repo.index()?.write_tree()?)?;
        repo.commit(Some("HEAD"), &who, &who, "fixture", &tree, &[])?;
        run(src, &["clone", ".", dst]).await?;
        crate::projects::add_project(src).await?;
        crate::projects::add_project(dst).await?;
        let sink = Sink::new(|_, _| {});
        let mut initial = fixture("continue");
        initial.head = target(src).await?;
        assert!(restore(src, initial, true, sink.clone()).await.is_err());
        let mut initial = fixture("continue");
        initial.head = target(dst).await?;
        let source = restore(dst, initial, true, sink.clone()).await?;
        let id = &source.index_item.session_id;
        let guard = manager().task_activity(id).await.unwrap();
        assert!(capture(id).await.is_err());
        drop(guard);
        for (path, data) in [
            (".env.local", "hidden"),
            ("binary", "\0"),
            ("keys", "password=abcdefghij"),
        ] {
            fs::write(cloud.join(path), data).await?;
            assert!(capture(id).await.is_err());
            fs::remove_file(cloud.join(path)).await?;
        }
        symlink(&home, cloud.join("link"))?;
        assert!(capture(id).await.is_err());
        fs::remove_file(cloud.join("link")).await?;
        run(dst, &["update-index", "--assume-unchanged", "edit"]).await?;
        assert!(capture(id).await.is_err());
        run(dst, &["update-index", "--no-assume-unchanged", "edit"]).await?;
        fs::write(cloud.join("edit"), "staged").await?;
        run(dst, &["add", "edit"]).await?;
        fs::write(cloud.join("edit"), "after").await?;
        fs::remove_file(cloud.join("remove")).await?;
        fs::write(cloud.join("ignored"), "keep").await?;
        fs::create_dir(cloud.join("new")).await?;
        fs::write(cloud.join("new/with space"), "added\r\n").await?;
        fs::write(cloud.join("empty"), "").await?;
        let index = fs::read(cloud.join(".git/index")).await?;
        let checkpoint = capture(id).await?;
        assert_eq!(checkpoint.changes.len(), 4);
        assert_eq!(index, fs::read(cloud.join(".git/index")).await?);
        let wire = serde_json::to_value(&checkpoint)?;
        fs::write(local.join("edit"), "leave alone").await?;
        symlink(&home, local.join(".claude"))?;
        assert!(restore(
            src,
            serde_json::from_value(wire.clone())?,
            false,
            sink.clone()
        )
        .await
        .is_err());
        fs::remove_file(local.join(".claude")).await?;
        assert!(!home.join("worktrees").exists());
        let moved = restore(src, checkpoint, false, sink.clone()).await?;
        let cwd = Path::new(&moved.index_item.cwd);
        assert!(cwd.starts_with(git::worktrees_dir(&local)));
        assert_eq!(fs::read(cwd.join("edit")).await?, b"after");
        assert_eq!(fs::read(cwd.join("new/with space")).await?, b"added\r\n");
        assert_eq!(fs::read(cwd.join("empty")).await?, b"");
        assert!(!cwd.join("remove").exists());
        assert_eq!(fs::read(local.join("edit")).await?, b"leave alone");
        assert_eq!(moved.index_item.permission_mode, ApprovalPolicy::Manual);
        assert!(moved.index_item.handoff_pending);
        assert!(with_history(&moved.index_item.session_id, "next")
            .await?
            .contains("continue"));
        assert!(restore(
            dst,
            serde_json::from_value(wire.clone())?,
            true,
            sink.clone()
        )
        .await
        .is_err());
        assert_eq!(fs::read(cloud.join("edit")).await?, b"after");
        run(dst, &["restore", "--staged", "--worktree", "."]).await?;
        fs::remove_dir_all(cloud.join("new")).await?;
        fs::remove_file(cloud.join("empty")).await?;
        for path in ["ignored", "escape/outside", "escape"] {
            let mut bad: Checkpoint = serde_json::from_value(wire.clone())?;
            bad.changes.push(change(path, b"no"));
            assert!(restore(dst, bad, true, sink.clone()).await.is_err());
            assert_eq!(fs::read(cloud.join("edit")).await?, b"before");
        }
        assert!(!home.join("outside").exists());
        assert_eq!(fs::read(cloud.join("ignored")).await?, b"keep");
        let mut bad: Checkpoint = serde_json::from_value(wire.clone())?;
        bad.head = "a".repeat(40);
        assert!(restore(dst, bad, true, sink.clone()).await.is_err());
        let mut stale: Checkpoint = serde_json::from_value(wire.clone())?;
        stale
            .changes
            .iter_mut()
            .find(|c| c.path == "edit")
            .unwrap()
            .original = Some(STANDARD.encode("stale"));
        assert!(restore(dst, stale, true, sink.clone()).await.is_err());
        fs::write(cloud.join(".git/MERGE_HEAD"), target(dst).await?).await?;
        assert!(capture(id).await.is_err());
        fs::remove_file(cloud.join(".git/MERGE_HEAD")).await?;
        let restored = restore(dst, serde_json::from_value(wire)?, true, sink).await?;
        assert!(restored.index_item.worktree_name.is_none());
        assert_eq!(fs::read(cloud.join("edit")).await?, b"after");
        assert_eq!(fs::read(cloud.join("ignored")).await?, b"keep");
        Ok(())
    }
}
