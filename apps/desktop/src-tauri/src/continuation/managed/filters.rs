use super::{Change, Engine, STANDARD};
use anyhow::{ensure, Result};
use git2::{AttrValue, Config, ErrorCode, Repository};
use std::path::Path;

fn setting(config: &Config, key: &str, default: &str) -> Result<String> {
    match config.get_string(key) {
        Ok(value) => Ok(value.to_ascii_lowercase()),
        Err(e) if e.code() == ErrorCode::NotFound => Ok(default.to_owned()),
        Err(e) => Err(e.into()),
    }
}

/// The review compares raw working bytes with Git blobs, so both sides must agree without filters.
pub(super) fn check(repo: &Repository, changes: &[Change]) -> Result<()> {
    use AttrValue::{False, String as Value, Unspecified};

    let config = repo.config()?;
    let auto = setting(&config, "core.autocrlf", "false")?;
    let input = auto == "input";
    let autocrlf = !input && Config::parse_bool(auto.as_str())?;
    let eol = setting(&config, "core.eol", "native")?;
    let crlf = autocrlf || (!input && (eol == "crlf" || (eol == "native" && cfg!(windows))));
    for change in changes {
        let path = Path::new(&change.path);
        let attr = |name| {
            repo.get_attr_bytes(path, name, Default::default())
                .map(AttrValue::from_bytes)
        };
        for name in ["filter", "working-tree-encoding", "ident"] {
            ensure!(
                matches!(attr(name)?, Unspecified | False),
                "Move files without Git checkout filters. Check {name} in .gitattributes."
            );
        }
        let text = match attr("text")? {
            Unspecified => attr("crlf")?,
            text => text,
        };
        if text == False {
            continue;
        }
        let endings = attr("eol")?;
        let normalized =
            text != Unspecified || matches!(endings, Value("lf" | "crlf")) || input || autocrlf;
        if !normalized {
            continue;
        }
        let checkout_crlf = match endings {
            Value("lf") => false,
            Value("crlf") => true,
            _ => text != Value("input") && crlf,
        };
        for bytes in [&change.original, &change.content].into_iter().flatten() {
            ensure!(
                !checkout_crlf && !STANDARD.decode(bytes)?.contains(&b'\r'),
                "Move from and to LF checkouts. Check core.autocrlf, core.eol and .gitattributes, or commit and push these changes first."
            );
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn a_normalized_blob_cannot_be_restored_as_a_crlf_checkout() -> Result<()> {
        let root = std::env::temp_dir().join(format!("carbon-eol-{}", uuid::Uuid::new_v4()));
        let repo = Repository::init(&root)?;
        repo.config()?.set_str("core.autocrlf", "true")?;
        fs::write(root.join("tracked"), "before\r\n")?;
        let mut index = repo.index()?;
        index.add_path(Path::new("tracked"))?;
        let entry = index.get_path(Path::new("tracked"), 0).unwrap();
        let blob = repo.find_blob(entry.id)?;
        assert_eq!(blob.content(), b"before\n");
        let incoming = Change {
            path: "tracked".into(),
            original: Some(STANDARD.encode(blob.content())),
            content: Some(STANDARD.encode("after\n")),
        };
        let error = check(&repo, &[incoming]).unwrap_err();
        assert!(error.to_string().contains("core.autocrlf"));
        assert_eq!(fs::read(root.join("tracked"))?, b"before\r\n");
        drop(blob);
        drop(index);
        drop(repo);
        fs::remove_dir_all(root)?;
        Ok(())
    }

    #[test]
    fn checks_checkout_and_incoming_bytes_even_for_new_paths() -> Result<()> {
        let root = std::env::temp_dir().join(format!("carbon-eol-{}", uuid::Uuid::new_v4()));
        let repo = Repository::init(&root)?;
        fs::write(
            root.join(".gitattributes"),
            "*.txt text=auto\n*.bat text eol=crlf\n*.sh text eol=lf\n*.raw -text\n*.dat filter=custom\n*.id ident\n*.enc working-tree-encoding=UTF-16\n",
        )?;
        let mut config = repo.config()?;
        config.set_str("core.autocrlf", "false")?;
        config.set_str("core.eol", "lf")?;
        let preflight = |path: &str, data: &str| {
            check(
                &repo,
                &[Change {
                    path: path.to_owned(),
                    original: None,
                    content: Some(STANDARD.encode(data)),
                }],
            )
        };
        preflight("new/plain", "a\r\n")?;
        preflight("new/file.txt", "a\n")?;
        for path in ["a.bat", "a.dat", "a.id", "a.enc"] {
            assert!(preflight(path, "a\n").is_err(), "{path}");
        }
        assert!(preflight("new/file.txt", "a\r\n").is_err());
        config.set_str("core.eol", "crlf")?;
        assert!(preflight("new/file.txt", "a\n").is_err());
        config.set_str("core.autocrlf", "true")?;
        assert!(preflight("new/plain", "a\n").is_err());
        preflight("new/script.sh", "a\n")?;
        preflight("new/file.raw", "a\r\n")?;
        config.set_str("core.autocrlf", "input")?;
        preflight("new/plain", "a\n")?;
        assert!(preflight("new/plain", "a\r\n").is_err());
        drop(config);
        drop(repo);
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
