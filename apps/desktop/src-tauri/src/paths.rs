//! Path spellings a server reports to its clients, and a project's git remote.
//! Both exist so the sidebar can tell that two machines hold the same project.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Mutex,
    time::SystemTime,
};

use serde::{Deserialize, Deserializer};

/// Drops the `\\?\` prefix Windows' `canonicalize` adds, and turns `\\?\UNC\`
/// back into `\\`. Other verbatim forms (`\\?\Volume{…}`) have no plain
/// spelling and are kept. Pure string work, so it runs and tests on any OS.
pub fn plain_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    match path.strip_prefix(r"\\?\") {
        Some(rest) if is_drive(rest) => rest.to_string(),
        _ => path.to_string(),
    }
}

fn is_drive(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

/// `deserialize_with` for a stored path, so a record written before
/// [`plain_path`] reads back without the prefix.
pub fn plain<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    Ok(plain_path(&String::deserialize(d)?))
}

/// [`plain`] for a list of paths.
pub fn plain_all<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<String>, D::Error> {
    Ok(Vec::<String>::deserialize(d)?.iter().map(|p| plain_path(p)).collect())
}

/// A git remote URL as `host/owner/repo`: no scheme, user or port, host
/// lowercased, no trailing `.git` or `/`, path case kept. `None` for a local
/// path, a `file://` URL or anything unparseable, since those name no shared
/// repository.
pub fn normalize_remote(url: &str) -> Option<String> {
    let url = url.trim();
    if url.is_empty() || url.chars().any(char::is_whitespace) {
        return None;
    }
    let (authority, path) = match url.split_once("://") {
        Some((scheme, rest)) => {
            let scheme = scheme.to_ascii_lowercase();
            if !matches!(scheme.as_str(), "ssh" | "git+ssh" | "ssh+git" | "git" | "http" | "https") {
                return None;
            }
            rest.split_once('/').unwrap_or((rest, ""))
        }
        // scp-style `[user@]host:path`. A colon after a slash is a local path,
        // and a one-letter host is a Windows drive, which git treats as local too.
        None => {
            let (authority, path) = url.split_once(':')?;
            if authority.contains('/') || authority.contains('\\') {
                return None;
            }
            (authority, path)
        }
    };
    let host = authority.rsplit_once('@').map_or(authority, |(_, host)| host);
    let host = match host.strip_prefix('[') {
        Some(v6) => v6.split_once(']')?.0,
        None => host.split_once(':').map_or(host, |(host, _)| host),
    };
    let valid = |c: char| c.is_ascii_alphanumeric() || matches!(c, '-' | '.' | '_' | ':');
    // A dotless host is an `insteadOf` or ssh-config alias (`gh:owner/repo`),
    // which names a different machine's setup, not a host.
    let real = host.contains('.') || host.contains(':') || host.eq_ignore_ascii_case("localhost");
    if host.len() < 2 || !real || !host.chars().all(valid) {
        return None;
    }

    let path = path.trim_matches('/');
    let path = path.strip_suffix(".git").unwrap_or(path).trim_end_matches('/');
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    if segments.is_empty() || segments.iter().any(|s| matches!(*s, "." | "..") || s.contains('\\')) {
        return None;
    }
    Some(format!("{}/{}", host.to_ascii_lowercase(), segments.join("/")))
}

/// The first `url` of `[remote "origin"]` in a git config file's text. Older
/// `[remote.origin]` spelling counts too; includes and `insteadOf` don't.
fn origin_url(config: &str) -> Option<String> {
    let mut in_origin = false;
    for line in config.lines() {
        let line = line.trim();
        if let Some(header) = line.strip_prefix('[') {
            let header = header.split(']').next().unwrap_or("").trim();
            in_origin = match header.split_once(char::is_whitespace) {
                Some((section, sub)) => {
                    section.eq_ignore_ascii_case("remote") && sub.trim() == "\"origin\""
                }
                None => header.eq_ignore_ascii_case("remote.origin"),
            };
            continue;
        }
        if !in_origin {
            continue;
        }
        let Some((key, value)) = line.split_once('=') else { continue };
        if key.trim().eq_ignore_ascii_case("url") {
            let value = value.trim();
            let value = match value.strip_prefix('"') {
                Some(quoted) => quoted.split('"').next().unwrap_or(""),
                None => value.split(['#', ';']).next().unwrap_or("").trim(),
            };
            return Some(value.to_string());
        }
    }
    None
}

/// Where a checkout's shared config lives: `.git/config`, or, for a worktree or
/// submodule whose `.git` is a `gitdir:` file, the common dir's config.
fn config_file(folder: &Path) -> Option<PathBuf> {
    let dot_git = folder.join(".git");
    let meta = std::fs::metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git.join("config"));
    }
    let text = std::fs::read_to_string(&dot_git).ok()?;
    let gitdir = folder.join(text.trim().strip_prefix("gitdir:")?.trim());
    let common = match std::fs::read_to_string(gitdir.join("commondir")) {
        Ok(rel) => gitdir.join(rel.trim()),
        Err(_) => gitdir,
    };
    Some(common.join("config"))
}

type Seen = (SystemTime, u64);
static REMOTES: Mutex<Option<HashMap<PathBuf, (Seen, Option<String>)>>> = Mutex::new(None);

/// The folder's normalized `origin`, read from its git config with no git
/// process and no network. Cached on the config's mtime, since the project
/// list is read on every sidebar refresh.
pub fn project_remote(folder: &str) -> Option<String> {
    let config = config_file(Path::new(folder))?;
    // Length too: FAT and some SMB shares keep mtime to the second or two.
    let meta = std::fs::metadata(&config).ok()?;
    let mtime = (meta.modified().ok()?, meta.len());
    let mut cache = REMOTES.lock().unwrap_or_else(|e| e.into_inner());
    let cache = cache.get_or_insert_with(HashMap::new);
    if let Some((seen, remote)) = cache.get(&config) {
        if *seen == mtime {
            return remote.clone();
        }
    }
    let remote = std::fs::read_to_string(&config)
        .ok()
        .and_then(|text| origin_url(&text))
        .and_then(|url| normalize_remote(&url));
    cache.insert(config, (mtime, remote.clone()));
    remote
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verbatim_prefixes_come_off() {
        assert_eq!(plain_path(r"\\?\C:\Users\Mengde\carbon\ade"), r"C:\Users\Mengde\carbon\ade");
        assert_eq!(plain_path(r"\\?\UNC\server\share\ade"), r"\\server\share\ade");
        assert_eq!(plain_path(r"C:\Users\ade"), r"C:\Users\ade");
        assert_eq!(plain_path(r"\\server\share"), r"\\server\share");
        assert_eq!(plain_path("/Users/matthieu/carbon/ade"), "/Users/matthieu/carbon/ade");
        // No plain spelling exists for a volume GUID path.
        assert_eq!(plain_path(r"\\?\Volume{1234}\x"), r"\\?\Volume{1234}\x");
    }

    #[test]
    fn every_spelling_of_one_repo_agrees() {
        for url in [
            "git@github.com:carbonhq-labs/ade.git",
            "https://github.com/carbonhq-labs/ade",
            "ssh://git@github.com/carbonhq-labs/ade.git",
            "https://user@GitHub.com/carbonhq-labs/ade/",
            "https://user:token@github.com/carbonhq-labs/ade.git",
            "ssh://git@github.com:22/carbonhq-labs/ade.git",
            "git://github.com/carbonhq-labs/ade.git",
            "git+ssh://git@github.com/carbonhq-labs/ade",
            "github.com:carbonhq-labs/ade.git/",
            "  https://github.com/carbonhq-labs/ade.git\n",
        ] {
            assert_eq!(normalize_remote(url).as_deref(), Some("github.com/carbonhq-labs/ade"), "{url}");
        }
    }

    #[test]
    fn localhost_and_ip_hosts_still_count() {
        assert_eq!(normalize_remote("ssh://git@localhost/o/r.git").as_deref(), Some("localhost/o/r"));
        assert_eq!(normalize_remote("git@10.0.0.2:o/r.git").as_deref(), Some("10.0.0.2/o/r"));
        assert_eq!(normalize_remote("ssh://git@[::1]:22/o/r").as_deref(), Some("::1/o/r"));
    }

    #[test]
    fn path_case_is_kept_and_subgroups_survive() {
        assert_eq!(
            normalize_remote("git@GitLab.Example.com:Group/Sub/Repo.git").as_deref(),
            Some("gitlab.example.com/Group/Sub/Repo")
        );
        assert_eq!(
            normalize_remote("https://gitlab.com/group/sub/deeper/repo").as_deref(),
            Some("gitlab.com/group/sub/deeper/repo")
        );
    }

    #[test]
    fn local_paths_and_garbage_name_no_remote() {
        for url in [
            "/srv/git/ade.git",
            "../ade",
            "./ade.git",
            "file:///srv/git/ade.git",
            r"C:\repos\ade.git",
            "C:/repos/ade.git",
            r"\\server\share\ade.git",
            "",
            "not a url",
            "https://",
            "https://github.com",
            "https://github.com/.git",
            "git@:owner/repo",
            "ftp://github.com/o/r",
            "https://gith ub.com/o/r",
            "gh:carbonhq-labs/ade",
            "myalias:owner/repo",
        ] {
            assert_eq!(normalize_remote(url), None, "{url}");
        }
    }

    #[test]
    fn origin_is_read_from_its_own_section() {
        let config = r#"
[core]
	repositoryformatversion = 0
[remote "upstream"]
	url = git@github.com:someone/else.git
[Remote "origin"]
	URL = "git@github.com:carbonhq-labs/ade.git" ; quoted
	fetch = +refs/heads/*:refs/remotes/origin/*
[branch "main"]
	remote = origin
"#;
        assert_eq!(origin_url(config).as_deref(), Some("git@github.com:carbonhq-labs/ade.git"));
        assert_eq!(origin_url("[remote.origin]\nurl = https://h.io/a/b # c\n").as_deref(), Some("https://h.io/a/b"));
        assert_eq!(origin_url("[remote \"upstream\"]\nurl = https://h.io/a/b\n"), None);
    }

    #[test]
    fn a_checkout_and_its_worktree_read_the_same_remote() {
        let dir = std::env::temp_dir().join(format!("carbon-remote-{}", uuid::Uuid::now_v7()));
        let repo = dir.join("repo");
        std::fs::create_dir_all(repo.join(".git/worktrees/wt")).unwrap();
        std::fs::write(
            repo.join(".git/config"),
            "[remote \"origin\"]\n\turl = git@github.com:carbonhq-labs/ade.git\n",
        )
        .unwrap();
        std::fs::write(repo.join(".git/worktrees/wt/commondir"), "../..\n").unwrap();
        let tree = dir.join("tree");
        std::fs::create_dir_all(&tree).unwrap();
        std::fs::write(tree.join(".git"), format!("gitdir: {}\n", repo.join(".git/worktrees/wt").display()))
            .unwrap();

        let want = Some("github.com/carbonhq-labs/ade".to_string());
        assert_eq!(project_remote(repo.to_str().unwrap()), want);
        assert_eq!(project_remote(tree.to_str().unwrap()), want);
        assert_eq!(project_remote(dir.to_str().unwrap()), None);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_submodule_reads_its_own_config_through_a_relative_gitdir() {
        let dir = std::env::temp_dir().join(format!("carbon-remote-{}", uuid::Uuid::now_v7()));
        let modules = dir.join(".git/modules/sub");
        std::fs::create_dir_all(&modules).unwrap();
        std::fs::write(modules.join("config"), "[remote \"origin\"]\n\turl = https://gitlab.com/g/sub.git\n").unwrap();
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/.git"), "gitdir: ../.git/modules/sub\n").unwrap();

        assert_eq!(project_remote(dir.join("sub").to_str().unwrap()).as_deref(), Some("gitlab.com/g/sub"));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_remote_added_after_the_first_read_shows_up() {
        let dir = std::env::temp_dir().join(format!("carbon-remote-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(dir.join(".git")).unwrap();
        let config = dir.join(".git/config");
        std::fs::write(&config, "[core]\n\tbare = false\n").unwrap();
        let folder = dir.to_str().unwrap();
        assert_eq!(project_remote(folder), None);

        std::fs::write(&config, "[core]\n\tbare = false\n[remote \"origin\"]\n\turl = git@github.com:o/r.git\n").unwrap();
        assert_eq!(project_remote(folder).as_deref(), Some("github.com/o/r"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
