use std::io::{BufRead, IsTerminal};
use std::path::PathBuf;

use clap::{Args, Subcommand};
use carbon_proto::{AddServer, RenameServer, Request, Response, ServerRef, ServerSummary, SetServerOn, SetServerWake};

use super::{send, unexpected};

#[derive(Subcommand)]
pub enum MachineCommand {
    /// Add a machine this one can reach. It connects before it is saved, and
    /// its name must be one no other machine has.
    #[command(after_help = "carbon machine add vps root@203.0.113.7
carbon machine add vps ssh -p 2222 root@203.0.113.7
carbon machine add vps my-ssh-alias
cat serve-token | carbon machine add vps ws://127.0.0.1:7317
carbon machine add --token-file token mac wss://….opentunnel.xyz
carbon machine add --wake \"boat resume bx_…\" --token-file token boat wss://….opentunnel.xyz")]
    Add(Add),
    /// List the machines this one reaches and whether each answers.
    Ls(ServerLs),
    /// Take a machine off the list, and its token with it. Its agents keep
    /// running there.
    Rm(Named),
    /// Rename a machine. An empty name puts back its host.
    Rename(Rename),
    /// Connect to a machine, or try again now on one that failed. Waits for
    /// the attempt and says how it went.
    Connect(Named),
    /// Stop connecting to a machine. It stays on the list with its token, and
    /// its agents keep running there.
    Disconnect(Named),
    /// Set the command that wakes a stopped machine, or show it. When a
    /// session starts on a machine that does not answer, this machine runs it
    /// with your login shell and waits up to 180 s for the machine's server.
    #[command(after_help = "carbon machine wake boat \"boat resume bx_1a2b3c4d\"
carbon machine wake boat
carbon machine wake boat --clear")]
    Wake(Wake),
}

#[derive(Args)]
pub struct Wake {
    /// The machine's name.
    name: String,
    /// Remove the command.
    #[arg(long, conflicts_with = "command")]
    clear: bool,
    /// One command line, run as `$SHELL -lc "<command>"`. It relies on the
    /// provider CLI's own login: put no secret in it.
    #[arg(trailing_var_arg = true, allow_hyphen_values = true)]
    command: Vec<String>,
}

#[derive(Args)]
pub struct Rename {
    /// The machine's name.
    name: String,
    new_name: String,
}

#[derive(Args)]
pub struct Add {
    /// For a ws:// address, a file holding the machine's token. Without it the
    /// token is read from stdin. There is no flag taking the token itself:
    /// one typed there lands in shell history and in `ps`.
    #[arg(long)]
    token_file: Option<PathBuf>,
    /// A command that wakes the machine when it is stopped, as
    /// `carbon machine wake` sets it.
    #[arg(long)]
    wake: Option<String>,
    /// What to call it, as `--machine` names it.
    name: String,
    /// The line you log in with (`user@host`, `ssh -p 2222 user@host`, an
    /// alias from ~/.ssh/config), or a ws:// or wss:// address — a Mac's is
    /// its Remote access address.
    #[arg(required = true, trailing_var_arg = true, allow_hyphen_values = true)]
    address: Vec<String>,
}

#[derive(Args)]
pub struct ServerLs {
    /// One JSON array, for reading with a program.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct Named {
    /// The machine's name.
    name: String,
}

pub fn run(command: MachineCommand) -> Result<(), String> {
    match command {
        MachineCommand::Add(args) => {
            let address = args.address.join(" ");
            // Only a URL takes a token; an SSH machine's is read over the login.
            let is_url = ["ws://", "wss://", "http://", "https://"].iter().any(|s| address.starts_with(s));
            let token = match (is_url, args.token_file) {
                (false, Some(_)) => return Err("--token-file is for a ws:// address; an SSH machine's token is read over the login".into()),
                (false, None) => None,
                (true, Some(path)) => {
                    Some(std::fs::read_to_string(&path).map_err(|e| format!("could not read {}: {e}", path.display()))?)
                }
                (true, None) => Some(read_token()?),
            };
            // A login can take most of a minute; say why nothing is happening.
            eprintln!("Connecting to {address}…");
            let wake = args.wake.filter(|w| !w.trim().is_empty());
            let request = Request::AddServer(AddServer { name: args.name, address, token, wake });
            match send(request)? {
                Response::Server { server } => {
                    eprintln!("Added {} ({}).", server.name, server.address);
                    if let Some(wake) = &server.wake {
                        eprintln!("It wakes with: {wake}");
                    }
                    Ok(())
                }
                Response::Error { message } => Err(message),
                other => Err(unexpected(other)),
            }
        }
        MachineCommand::Ls(args) => match send(Request::ListServers)? {
            Response::Servers { servers } => {
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&servers).unwrap_or_default());
                } else if servers.is_empty() {
                    eprintln!("No machines.");
                } else {
                    for server in &servers {
                        println!("{}", line(server));
                    }
                }
                Ok(())
            }
            Response::Error { message } => Err(message),
            other => Err(unexpected(other)),
        },
        MachineCommand::Rm(args) => {
            let server = acted_on(Request::RemoveServer(ServerRef { name: args.name }))?;
            eprintln!("Removed {}.", server.name);
            Ok(())
        }
        MachineCommand::Rename(args) => {
            let request = Request::RenameServer(RenameServer { name: args.name, new_name: args.new_name });
            eprintln!("Renamed it {}.", acted_on(request)?.name);
            Ok(())
        }
        MachineCommand::Connect(args) => {
            let server = acted_on(Request::SetServerOn(SetServerOn { name: args.name, on: true }))?;
            match server.status.as_str() {
                "connected" => Ok(eprintln!("{} is connected.", server.name)),
                _ => Err(format!("{} did not connect: {}", server.name, server.error.as_deref().unwrap_or(&server.status))),
            }
        }
        MachineCommand::Disconnect(args) => {
            let server = acted_on(Request::SetServerOn(SetServerOn { name: args.name, on: false }))?;
            eprintln!("{} is disconnected. `carbon machine connect {}` connects it again.", server.name, server.name);
            Ok(())
        }
        MachineCommand::Wake(args) => {
            let command = args.command.join(" ");
            if !args.clear && command.trim().is_empty() {
                return show_wake(&args.name);
            }
            let wake = (!args.clear).then_some(command);
            let server = acted_on(Request::SetServerWake(SetServerWake { server: ServerRef { name: args.name }, wake }))?;
            match &server.wake {
                Some(wake) => eprintln!("{} wakes with: {wake}", server.name),
                None => eprintln!("{} has no wake command.", server.name),
            }
            Ok(())
        }
    }
}

/// `carbon machine wake <name>` with nothing to set: the command on stdout,
/// so a script can read it.
fn show_wake(name: &str) -> Result<(), String> {
    let servers = match send(Request::ListServers)? {
        Response::Servers { servers } => servers,
        Response::Error { message } => return Err(message),
        other => return Err(unexpected(other)),
    };
    let server = servers
        .iter()
        .find(|s| s.id == name)
        .or_else(|| servers.iter().find(|s| s.name == name))
        .ok_or_else(|| format!("no machine named {name} — `carbon machine ls` lists them"))?;
    match &server.wake {
        Some(wake) => println!("{wake}"),
        None => eprintln!("{} has no wake command. `carbon machine wake {} \"<command>\"` sets one.", server.name, server.name),
    }
    Ok(())
}

fn acted_on(request: Request) -> Result<ServerSummary, String> {
    match send(request)? {
        Response::Server { server } => Ok(server),
        Response::Error { message } => Err(message),
        other => Err(unexpected(other)),
    }
}

/// One line of stdin. A terminal is asked, so the wait doesn't read as a hang.
fn read_token() -> Result<String, String> {
    let stdin = std::io::stdin();
    if stdin.is_terminal() {
        eprint!("Paste the server's token (from ~/.carbon/serve-token on it), then press Enter: ");
    }
    let mut token = String::new();
    stdin.lock().read_line(&mut token).map_err(|e| format!("could not read the token: {e}"))?;
    Ok(token)
}

fn line(server: &ServerSummary) -> String {
    let mut line = format!("{}  {}  {}", server.name, server.address, server.status);
    if let Some(error) = server.error.as_deref().filter(|_| server.status != "connected") {
        line.push_str(&format!("  — {error}"));
    }
    if let Some(wake) = &server.wake {
        line.push_str(&format!("  wake: {wake}"));
    }
    line
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Cli, Command};
    use clap::Parser;

    fn machine(args: &[&str]) -> MachineCommand {
        let argv = ["carbon", "machine"].iter().chain(args);
        match Cli::try_parse_from(argv).map(|cli| cli.command) {
            Ok(Command::Machine(command)) => command,
            Ok(_) => panic!("not a machine command"),
            Err(e) => panic!("{e}"),
        }
    }

    /// The SSH line takes every word after the name, `-p` included, so a
    /// pasted login parses unquoted; `--token-file` has to come first.
    #[test]
    fn add_takes_the_line_whole() {
        let MachineCommand::Add(add) = machine(&["add", "vps", "ssh", "-p", "2222", "root@box"]) else { panic!() };
        assert_eq!((add.name.as_str(), add.address.join(" ")), ("vps", "ssh -p 2222 root@box".into()));
        assert!(add.token_file.is_none());

        let MachineCommand::Add(add) = machine(&["add", "--token-file", "t", "vps", "ws://box:7317"]) else { panic!() };
        assert_eq!(add.token_file, Some(PathBuf::from("t")));
        assert_eq!(add.address, ["ws://box:7317"]);

        assert!(Cli::try_parse_from(["carbon", "machine", "add", "vps"]).is_err(), "no address");
    }

    #[test]
    fn rename_connect_and_disconnect_parse() {
        let MachineCommand::Rename(rename) = machine(&["rename", "vps", ""]) else { panic!() };
        assert_eq!((rename.name.as_str(), rename.new_name.as_str()), ("vps", ""));
        assert!(matches!(machine(&["connect", "vps"]), MachineCommand::Connect(Named { name }) if name == "vps"));
        assert!(matches!(machine(&["disconnect", "vps"]), MachineCommand::Disconnect(_)));
    }

    #[test]
    fn wake_sets_shows_and_clears() {
        let MachineCommand::Wake(wake) = machine(&["wake", "boat", "boat resume bx_1"]) else { panic!() };
        assert_eq!((wake.name.as_str(), wake.command.join(" "), wake.clear), ("boat", "boat resume bx_1".into(), false));
        // Unquoted, flags and all, like `add`'s SSH line.
        let MachineCommand::Wake(wake) = machine(&["wake", "boat", "aws", "ec2", "start-instances", "--instance-ids", "i-1"]) else { panic!() };
        assert_eq!(wake.command.join(" "), "aws ec2 start-instances --instance-ids i-1");
        let MachineCommand::Wake(wake) = machine(&["wake", "boat", "--clear"]) else { panic!() };
        assert!(wake.clear && wake.command.is_empty());
        let MachineCommand::Wake(wake) = machine(&["wake", "boat"]) else { panic!() };
        assert!(!wake.clear && wake.command.is_empty(), "shows it");
        assert!(Cli::try_parse_from(["carbon", "machine", "wake", "boat", "--clear", "x"]).is_err(), "clear takes no command");

        let MachineCommand::Add(add) = machine(&["add", "--wake", "boat resume bx_1", "boat", "wss://b.example"]) else { panic!() };
        assert_eq!((add.wake.as_deref(), add.name.as_str()), (Some("boat resume bx_1"), "boat"));
    }

    #[test]
    fn ls_shows_the_wake_command_and_waking() {
        let server = ServerSummary {
            id: "a1".into(),
            name: "boat".into(),
            address: "wss://b.example".into(),
            status: "waking".into(),
            error: None,
            wake: Some("boat resume bx_1".into()),
        };
        assert_eq!(line(&server), "boat  wss://b.example  waking  wake: boat resume bx_1");
    }
}
