use anyhow::{bail, Context, Result};
use std::os::windows::process::CommandExt;
use windows_registry::{Type, CURRENT_USER};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

fn path_with_cli(current: &str, bin: &str, install: bool) -> Option<String> {
    let matches = |s: &str| {
        s.trim_matches('"')
            .trim_end_matches('\\')
            .eq_ignore_ascii_case(bin)
    };
    if current.split(';').any(matches) == install {
        return None;
    }
    if install {
        let sep = if current.is_empty() || current.ends_with(';') {
            ""
        } else {
            ";"
        };
        Some(format!("{current}{sep}{bin}"))
    } else {
        Some(
            current
                .split(';')
                .filter(|s| !matches(s))
                .collect::<Vec<_>>()
                .join(";"),
        )
    }
}

/// NSIS runs this only after installing the CLI or before removing it.
pub fn configure(install: bool) -> Result<()> {
    let exe = std::env::current_exe()?;
    let bin = exe.with_file_name("bin");
    let cli = bin.join("carbon.exe");
    let bin = bin.to_str().context("Unsupported Carbon install path")?;
    if bin.contains(';') || (install && !cli.is_file()) {
        bail!("Invalid Carbon CLI location");
    }

    let env = CURRENT_USER.create("Environment")?;
    let kind = match env.get_type("Path") {
        Ok(kind) => Some(kind),
        Err(e) if e.code().0 as u32 == 0x80070002 => None,
        Err(e) => return Err(e.into()),
    };
    let current = if kind.is_some() {
        env.get_string("Path")?
    } else {
        String::new()
    };
    if let Some(updated) = path_with_cli(&current, bin, install) {
        if kind == Some(Type::String) {
            env.set_string("Path", updated)?;
        } else {
            env.set_expand_string("Path", updated)?;
        }
    }
    if install {
        let result = std::process::Command::new(cli)
            .args(["skill", "install"])
            .creation_flags(CREATE_NO_WINDOW)
            .status()?;
        if !result.success() {
            bail!("Carbon skill install failed ({result})");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn path_change_is_repeatable_and_keeps_raw_environment_references() {
        let bin = r"C:\Carbon App\bin";
        let initial = r"%USERPROFILE%\bin;D:\Other";
        let next = path_with_cli(initial, bin, true).unwrap();
        assert_eq!(path_with_cli(&next, r"c:\carbon app\bin", true), None);
        assert_eq!(path_with_cli(&next, bin, false).unwrap(), initial);
        assert_eq!(path_with_cli(initial, bin, false), None);
    }
}
