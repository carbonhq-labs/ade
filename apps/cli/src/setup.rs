//! `carbon server`: what makes a machine a Carbon server. `setup`, `service` and
//! `serve` are its spellings before, still answered. See apps/desktop/SETUP-PLAN.md.

use clap::{Args, Subcommand};

#[cfg(unix)]
#[path = "setup/unix.rs"]
mod platform;
#[cfg(windows)]
#[path = "setup/windows.rs"]
mod platform;

pub use platform::{installed_restart, serve, service, setup, tunnel};
pub(crate) use platform::app_runs_this_home;
#[cfg(unix)]
pub(crate) use platform::app_on_this_mac;
#[cfg(windows)]
pub(crate) use platform::supervise;

#[derive(Args)]
pub struct Install {
    /// Install these without asking, which is how a run with no terminal
    /// installs anything: git, gh, claude_code, codex, pi, fx, vibe and grok. Windows
    /// and Linux also offer ffmpeg. Windows skips fx. Linux offers browser libraries.
    #[arg(long, alias = "install", value_delimiter = ',', value_name = "TOOL")]
    tools: Vec<String>,
}

/// Caddy's split: `run` in this terminal, `start` in the background.
#[derive(Subcommand)]
pub enum ServerCommand {
    /// Install what this machine is missing to run Carbon, then start the
    /// server in the background.
    Install(Install),
    /// Run the server in the background. On a
    /// Mac, only where the Carbon app is not installed.
    Start,
    /// Run the server in this terminal. On a Mac, only where the Carbon app is
    /// not installed.
    Run(Run),
    /// Stop the server and remove it from the background.
    Stop,
    /// Show whether the server is running, and its tunnel address.
    Status,
    /// Keep a public address in front of the server, the same one across
    /// restarts, or take it down.
    Tunnel {
        #[arg(value_enum)]
        state: OnOff,
    },
    /// Show a QR code the Carbon iPhone app scans to add this server.
    Pair,
}

/// Dispatches both installed-app and standalone server commands.
pub fn server(command: ServerCommand) -> Result<(), String> {
    match command {
        ServerCommand::Install(args) => setup(args),
        ServerCommand::Start => service(ServiceCommand::Start),
        ServerCommand::Run(args) => serve(args),
        ServerCommand::Stop => service(ServiceCommand::Uninstall),
        ServerCommand::Status => service(ServiceCommand::Status),
        ServerCommand::Tunnel { state } => service(ServiceCommand::Tunnel { state }),
        ServerCommand::Pair => platform::pair(),
    }
}

#[derive(Subcommand)]
pub enum ServiceCommand {
    /// Run the server in the background.
    Start,
    /// Show whether the server is running, and its tunnel address.
    Status,
    /// Stop the server and remove it from the background.
    Uninstall,
    /// Keep a public address in front of the server, the same one across
    /// restarts, or take it down.
    Tunnel {
        #[arg(value_enum)]
        state: OnOff,
    },
}

#[derive(Clone, Copy, PartialEq, clap::ValueEnum)]
pub enum OnOff {
    On,
    Off,
}

#[derive(Args)]
pub struct Tunnel {
    /// The port carbon-serve listens on.
    #[arg(long, default_value_t = carbon_proto::SERVE_PORT)]
    port: u16,
}

#[derive(Args)]
pub struct Run {
    /// Passed to carbon-serve, such as --port.
    #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
    args: Vec<String>,
}
