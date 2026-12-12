use super::{Install, OnOff, Run, ServiceCommand, Tunnel};
use crate::windows::{powershell, quote};
use std::{
    fs::{File, OpenOptions},
    io::{IsTerminal, Write},
    os::windows::process::CommandExt,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;

fn home() -> Result<PathBuf, String> {
    let path = std::env::var_os("CARBON_HOME")
        .filter(|p| !p.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::home_dir().map(|p| p.join(".carbon")))
        .ok_or("could not resolve your home directory")?;
    std::path::absolute(path).map_err(|e| e.to_string())
}

fn app_binary() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    app_beside_cli(&exe)
}

fn app_beside_cli(exe: &Path) -> Option<PathBuf> {
    let bin = exe.parent()?;
    (bin.file_name()?.eq_ignore_ascii_case("bin"))
        .then(|| bin.parent().map(|p| p.join("CarbonDesktop.exe")))
        .flatten()
        .filter(|p| p.is_file())
}

/// An installed GUI owns its CLI binary, including when a caller selects another home.
pub(crate) fn app_runs_this_home() -> bool {
    app_binary().is_some()
}

fn app_default_home() -> bool {
    app_runs_this_home() && std::env::var_os("CARBON_HOME").is_none_or(|p| p.is_empty())
}

fn server_binary() -> Result<PathBuf, String> {
    std::env::current_exe()
        .map_err(|e| e.to_string())?
        .parent()
        .map(|p| p.join("carbon-serve.exe"))
        .filter(|p| p.is_file())
        .ok_or_else(|| {
            "carbon-serve.exe is missing. Reinstall Carbon with its native Windows installer."
                .into()
        })
}

fn lock(home: &Path, name: &str) -> Result<Option<File>, String> {
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(home.join(name))
        .map_err(|e| e.to_string())?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(e)) => Err(e.to_string()),
    }
}

fn running(home: &Path) -> Result<bool, String> {
    if !home.is_dir() {
        return Ok(false);
    }
    Ok(lock(home, "serve.lock")?.is_none())
}

fn supervising(home: &Path) -> Result<bool, String> {
    Ok(home.is_dir() && lock(home, "cli-supervisor.lock")?.is_none())
}

/// Runs the server with the current console, so native Ctrl+C reaches it too.
pub fn serve(args: Run) -> Result<(), String> {
    let mut command = Command::new(server_binary()?);
    let status = command
        .args(args.args)
        .status()
        .map_err(|e| format!("could not run the server: {e}"))?;
    std::process::exit(status.code().unwrap_or(1));
}

fn startup_name(home: &Path) -> Result<String, String> {
    carbon_proto::windows::pipe_path(home, "cli-server")
        .map(|p| {
            format!(
                "CarbonServer-{}",
                p.to_string_lossy().rsplit('-').next().unwrap()
            )
        })
        .map_err(|e| e.to_string())
}

/// Windows command lines need doubled trailing backslashes before a closing quote.
fn argument(value: &str) -> String {
    let mut text = String::from("\"");
    let mut slashes = 0;
    for c in value.chars() {
        if c == '\\' {
            slashes += 1;
            continue;
        }
        text.extend(std::iter::repeat_n(
            '\\',
            if c == '"' { slashes * 2 + 1 } else { slashes },
        ));
        text.push(c);
        slashes = 0;
    }
    text.extend(std::iter::repeat_n('\\', slashes * 2));
    text.push('"');
    text
}

fn register(home: &Path, install: bool) -> Result<(), String> {
    let name = startup_name(home)?;
    let script = if install {
        "$ErrorActionPreference='Stop'; $p='HKCU:/Software/Microsoft/Windows/CurrentVersion/Run'; \
         if (!(Test-Path -LiteralPath $p)) { New-Item -Path $p -Force | Out-Null }; \
         New-ItemProperty -Path $p -Name $env:CARBON_STARTUP_NAME -Value $env:CARBON_STARTUP_COMMAND -PropertyType String -Force | Out-Null"
    } else {
        "$ErrorActionPreference='Stop'; $p='HKCU:/Software/Microsoft/Windows/CurrentVersion/Run'; \
         if (Get-ItemProperty -Path $p -Name $env:CARBON_STARTUP_NAME -ErrorAction SilentlyContinue) { Remove-ItemProperty -Path $p -Name $env:CARBON_STARTUP_NAME }"
    };
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let line = format!(
        "{} __serve-background --home {}",
        argument(&exe.to_string_lossy()),
        argument(&home.to_string_lossy())
    );
    ps_status(
        powershell(script)
            .env("CARBON_STARTUP_NAME", name)
            .env("CARBON_STARTUP_COMMAND", line),
    )
}

/// Windows OpenSSH lets long-running services opt out of its per-connection job.
fn launch_supervisor(command: &mut Command, flags: u32) -> Result<(), String> {
    let ssh = std::env::var_os("SSH_CONNECTION").is_some_and(|s| !s.is_empty());
    let flags = if ssh {
        flags | CREATE_BREAKAWAY_FROM_JOB
    } else {
        flags
    };
    command
        .creation_flags(flags)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|error| {
            if ssh && error.kind() == std::io::ErrorKind::PermissionDenied {
                format!("Windows denied background startup over SSH ({error}). Run carbon server start locally, then reconnect.")
            } else {
                format!("Could not start the Carbon supervisor: {error}")
            }
        })
}

fn start() -> Result<(), String> {
    let home = home()?;
    if app_default_home() {
        if !running(&home)? {
            launch_supervisor(
                Command::new(app_binary().unwrap()).arg("--background"),
                CREATE_NO_WINDOW,
            )?;
        }
    } else {
        server_binary()?;
        carbon_proto::windows::create_private_dir(&home).map_err(|e| e.to_string())?;
        match std::fs::remove_file(home.join("cli-server-stopped")) {
            Ok(()) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        register(&home, true)?;
        if !running(&home)? {
            launch_supervisor(
                Command::new(std::env::current_exe().map_err(|e| e.to_string())?)
                    .arg("__serve-background")
                    .arg("--home")
                    .arg(&home),
                DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
            )?;
        }
    }
    let deadline = Instant::now() + Duration::from_secs(10);
    while !running(&home)? {
        if Instant::now() >= deadline {
            return Err(format!(
                "the server did not start. See {}",
                home.join("server.log").display()
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// One per-user restart loop per home; successful shutdown leaves it stopped.
pub(crate) fn supervise(home: PathBuf) -> Result<(), String> {
    std::env::set_var("CARBON_HOME", &home);
    carbon_proto::windows::create_private_dir(&home).map_err(|e| e.to_string())?;
    let Some(_guard) = lock(&home, "cli-supervisor.lock")? else {
        return Ok(());
    };
    let mut failures = 0;
    loop {
        if home
            .join("cli-server-stopped")
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            return Ok(());
        }
        if running(&home)? {
            return Ok(());
        }
        let started = Instant::now();
        let log = OpenOptions::new()
            .create(true)
            .append(true)
            .open(home.join("server.log"))
            .map_err(|e| e.to_string())?;
        let status = Command::new(server_binary()?)
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(log.try_clone().map_err(|e| e.to_string())?)
            .stderr(log)
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            return Ok(());
        }
        if status.code() == Some(75) || started.elapsed() > Duration::from_secs(60) {
            failures = 0;
        } else {
            failures += 1;
        }
        if failures >= 5 {
            return Err("the server repeatedly failed to start; see server.log".into());
        }
        for _ in 0..(1 << failures) * 10 {
            if home
                .join("cli-server-stopped")
                .try_exists()
                .map_err(|e| e.to_string())?
            {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

fn stop() -> Result<(), String> {
    let home = home()?;
    if app_default_home() {
        let status = Command::new(app_binary().unwrap())
            .arg("--stop-server")
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|e| e.to_string())?;
        return status
            .success()
            .then_some(())
            .ok_or_else(|| format!("the server did not stop ({status})"));
    }
    register(&home, false)?;
    if !home.is_dir() {
        return Ok(());
    }
    std::fs::write(home.join("cli-server-stopped"), []).map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(12);
    while !running(&home)? && supervising(&home)? {
        if Instant::now() >= deadline {
            return Err("the server supervisor did not stop".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    if !running(&home)? {
        return Ok(());
    }
    let endpoint = carbon_proto::endpoint_in(&home, carbon_proto::SOCKET_NAME)
        .ok_or("could not locate the local Carbon pipe")?;
    let mut pipe =
        carbon_proto::windows::connect(&endpoint.to_string_lossy()).map_err(|e| e.to_string())?;
    pipe.write_all(carbon_proto::windows::STOP_SERVER.as_bytes())
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(12);
    while running(&home)? || supervising(&home)? {
        if Instant::now() >= deadline {
            return Err("the server did not stop; its process was left running".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

/// Uses the app's supervisor where installed, or the standalone CLI's login entry.
pub fn service(command: ServiceCommand) -> Result<(), String> {
    match command {
        ServiceCommand::Start => {
            start()?;
            println!("The server is running in the background.");
        }
        ServiceCommand::Uninstall => {
            stop()?;
            println!("Stopped the background server.");
        }
        ServiceCommand::Status => {
            if !running(&home()?)? {
                return Err("the server is not running".into());
            }
            println!(
                "The server is running. Log: {}",
                home()?.join("server.log").display()
            );
            if let Some(url) = tunnel_address()? {
                connect_text(&url)?;
            }
        }
        ServiceCommand::Tunnel { state } => remote_access(state == OnOff::On)?,
    }
    Ok(())
}

/// The legacy tunnel spelling follows the same native transport.
pub fn tunnel(_: Tunnel) -> Result<(), String> {
    remote_access(true)
}

fn remote_access(on: bool) -> Result<(), String> {
    if on {
        start()?;
    }
    let endpoint = std::env::var("CARBON_ENDPOINT")
        .ok()
        .filter(|v| !v.is_empty())
        .or_else(|| {
            carbon_proto::endpoint_in(&home().ok()?, carbon_proto::SOCKET_NAME)
                .map(|p| p.to_string_lossy().into_owned())
        })
        .ok_or("could not resolve the local pipe")?;
    match crate::send_to(
        &endpoint,
        carbon_proto::Request::SetRemoteAccess(carbon_proto::SetRemoteAccess { on }),
    )? {
        carbon_proto::Response::RemoteAccess { .. } => {}
        carbon_proto::Response::Error { message } => return Err(message),
        other => return Err(format!("unexpected answer from the server: {other:?}")),
    }
    if !on {
        println!("The tunnel is down.");
        return Ok(());
    }
    let deadline = Instant::now() + Duration::from_secs(120);
    loop {
        if let Some(url) = tunnel_address()? {
            return connect_text(&url);
        }
        if Instant::now() >= deadline {
            return Err(
                "the server has no public address after 2 minutes; see carbon server status".into(),
            );
        }
        std::thread::sleep(Duration::from_millis(500));
    }
}

fn token() -> Result<String, String> {
    std::fs::read_to_string(home()?.join("serve-token"))
        .map(|s| s.trim().to_owned())
        .map_err(|e| format!("could not read the server token: {e}"))
}

fn tunnel_address() -> Result<Option<String>, String> {
    Ok(
        std::fs::read_to_string(home()?.join(carbon_proto::TUNNEL_URL_FILE))
            .ok()
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty()),
    )
}

fn connect_text(url: &str) -> Result<(), String> {
    let url = url.replacen("https://", "wss://", 1);
    println!("Tunnel up: {url}");
    if std::io::stdout().is_terminal() {
        println!("\nIn Carbon, Add server, Use an address and token:\n\n{url} {}\n\nAnyone holding that line can use this server.", token()?);
    }
    Ok(())
}

pub(super) fn pair() -> Result<(), String> {
    use qrcode::render::unicode::Dense1x2;
    let url =
        tunnel_address()?.ok_or("the server has no public address; run carbon server tunnel on")?;
    let link = carbon_proto::pair_link(&url, &token()?, &carbon_proto::machine_name());
    let code = qrcode::QrCode::new(link).map_err(|e| e.to_string())?;
    println!(
        "{}\n\nScan this with Carbon on your iPhone. Anyone holding it can use this server.",
        code.render::<Dense1x2>()
            .dark_color(Dense1x2::Light)
            .light_color(Dense1x2::Dark)
            .build()
    );
    Ok(())
}

/// The explicit restart command warns that restarting also ends active agents.
pub fn installed_restart() -> Option<String> {
    running(&home().ok()?)
        .ok()?
        .then(|| "carbon server stop; carbon server start".into())
}

fn find(bin: &str) -> Option<PathBuf> {
    let mut dirs: Vec<_> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    if let Some(home) = std::env::home_dir() {
        dirs.extend(
            [
                ".local/bin",
                ".grok/bin",
                ".pi/agent/bin",
                ".bun/bin",
                ".npm-global/bin",
            ]
            .map(|p| home.join(p)),
        );
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(appdata).join("npm"));
    }
    for variable in ["ProgramFiles", "LOCALAPPDATA"] {
        if let Some(root) = std::env::var_os(variable) {
            let root = PathBuf::from(root);
            dirs.extend(
                [
                    "Git/cmd",
                    "GitHub CLI",
                    "nodejs",
                    "Microsoft/WinGet/Links",
                    "Programs/Git/cmd",
                ]
                .map(|p| root.join(p)),
            );
        }
    }
    dirs.into_iter()
        .flat_map(|dir| [".exe", ".com", ".cmd", ".bat"].map(|ext| dir.join(format!("{bin}{ext}"))))
        .find(|p| p.is_file())
}

fn ps_status(command: &mut Command) -> Result<(), String> {
    let status = command.status().map_err(|e| e.to_string())?;
    status
        .success()
        .then_some(())
        .ok_or_else(|| format!("PowerShell failed ({status})"))
}

fn native_agents() -> impl Iterator<Item = carbon_proto::Agent> {
    carbon_proto::AGENTS
        .into_iter()
        .filter(|a| a.windows_installer.is_some())
}

fn install(id: &str) -> Result<(), String> {
    if id == "vibe" {
        if find("uv").is_none() {
            install_tool(id)?;
        }
        let uv = find("uv").ok_or("Could not find uv after installation")?;
        let status = Command::new(uv)
            .args(["tool", "install", "--python", "3.14", "mistral-vibe"])
            .status()
            .map_err(|e| e.to_string())?;
        return status.success().then_some(()).ok_or_else(|| format!("uv failed ({status})"));
    }
    install_tool(id)
}

fn install_tool(id: &str) -> Result<(), String> {
    let url = native_agents()
        .find(|a| a.id == id)
        .and_then(|a| a.windows_installer);
    let script = if let Some(url) = url {
        format!("$ErrorActionPreference='Stop'; $LASTEXITCODE=0; $p=Join-Path ([IO.Path]::GetTempPath()) ([Guid]::NewGuid().ToString()+'.ps1'); \
            try {{ Invoke-WebRequest -UseBasicParsing -Uri {} -OutFile $p; & $p; if (!$?) {{ exit 1 }}; exit $LASTEXITCODE }} \
            finally {{ Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }}", quote(url))
    } else {
        let package = match id {
            "git" => "Git.Git",
            "gh" => "GitHub.cli",
            "ffmpeg" => "Gyan.FFmpeg",
            _ => return Err(format!("unknown tool {id}")),
        };
        let winget = find("winget").ok_or("install Microsoft's App Installer to get winget")?;
        format!("$ErrorActionPreference='Stop'; & {} install --exact --id {} --accept-source-agreements --accept-package-agreements --disable-interactivity; exit $LASTEXITCODE", quote(&winget.to_string_lossy()), quote(package))
    };
    ps_status(&mut powershell(&script))
}

/// Installs native tools from PowerShell, with explicit choices on a real console.
pub fn setup(args: Install) -> Result<(), String> {
    let mut tools = vec![("git", "git"), ("gh", "gh"), ("ffmpeg", "ffmpeg")];
    tools.extend(native_agents().map(|a| (a.id, a.bin)));
    let names: Vec<_> = tools.iter().map(|(id, _)| *id).collect();
    for id in &args.tools {
        if id == "fx" {
            return Err("Local fx is not supported on Windows yet".into());
        }
        if !tools.iter().any(|(known, _)| id == known) {
            return Err(format!("unknown tool {id}"));
        }
    }
    let missing: Vec<_> = tools
        .into_iter()
        .filter(|(_, bin)| find(bin).is_none())
        .collect();
    let picked = if !args.tools.is_empty() {
        args.tools
    } else if !missing.is_empty() && std::io::stdin().is_terminal() {
        println!(
            "Missing: {}",
            missing
                .iter()
                .map(|(id, _)| *id)
                .collect::<Vec<_>>()
                .join(", ")
        );
        print!("Install which tools? Enter comma-separated names, or leave empty for git: ");
        std::io::stdout().flush().map_err(|e| e.to_string())?;
        let mut line = String::new();
        std::io::stdin()
            .read_line(&mut line)
            .map_err(|e| e.to_string())?;
        if line.trim().is_empty() {
            vec!["git".into()]
        } else {
            line.trim()
                .split(',')
                .map(|s| s.trim().to_owned())
                .collect()
        }
    } else {
        if !missing.is_empty() {
            println!(
                "Not installed: {}. Select tools with --tools.",
                missing
                    .iter()
                    .map(|(id, _)| *id)
                    .collect::<Vec<_>>()
                    .join(", ")
            );
        }
        Vec::new()
    };
    let mut failures = Vec::new();
    for id in picked {
        if !names.contains(&id.as_str()) {
            return Err(format!("unknown tool {id}"));
        }
        if !missing.iter().any(|(missing, _)| *missing == id) {
            continue;
        }
        println!("Installing {id}...");
        if let Err(error) = install(&id) {
            failures.push(format!("{id}: {error}"));
        }
    }
    for agent in native_agents() {
        if find(agent.bin).is_some() {
            println!("Sign in if needed: {}", agent.login);
        }
    }
    if find("gh").is_some() {
        println!("Sign in if needed: gh auth login");
    }
    start()?;
    println!("The server is running. Use carbon server tunnel on to connect another machine.");
    if !failures.is_empty() {
        return Err(failures.join("\n"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_setup_offers_only_native_installers() {
        let agents: Vec<_> = native_agents().collect();
        assert_eq!(agents.len(), 5);
        assert!(agents.iter().any(|a| a.id == "vibe" && a.install_command().ends_with("mistral-vibe")));
        for (id, host) in [
            ("claude_code", "claude.ai"),
            ("codex", "chatgpt.com/codex"),
            ("pi", "pi.dev"),
            ("grok", "x.ai/cli"),
        ] {
            let agent = agents.iter().find(|agent| agent.id == id).unwrap();
            let url = format!("https://{host}/install.ps1");
            assert_eq!(agent.windows_installer, Some(url.as_str()));
            assert_eq!(agent.install_command(), format!("irm {url} | iex"));
        }
        assert!(setup(Install {
            tools: vec!["fx".into()]
        })
        .unwrap_err()
        .contains("Local fx"));
    }

    #[test]
    fn installed_cli_finds_the_desktop_executable_above_bin() {
        let directory = tempfile::tempdir().unwrap();
        let install = directory.path().join("Carbon App é");
        let bin = install.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        let desktop = install.join("CarbonDesktop.exe");
        std::fs::write(&desktop, []).unwrap();
        assert_eq!(
            app_beside_cli(&bin.join("carbon.exe")),
            Some(desktop.clone())
        );
        assert_eq!(app_beside_cli(&install.join("carbon.exe")), None);
        std::fs::remove_file(desktop).unwrap();
        std::fs::write(install.join("carbon.exe"), []).unwrap();
        assert_eq!(app_beside_cli(&bin.join("carbon.exe")), None);
    }

    #[test]
    fn startup_paths_preserve_spaces_quotes_and_trailing_backslashes() {
        assert_eq!(
            argument(r"C:\Carbon App\carbon.exe"),
            r#""C:\Carbon App\carbon.exe""#
        );
        assert_eq!(argument(r"C:\Carbon App\"), r#""C:\Carbon App\\""#);
        assert_eq!(argument("a\"b"), "\"a\\\"b\"");
        assert_eq!(quote("a'b"), "'a''b'");
    }
}
