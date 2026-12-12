use carbon_proto::{PrRequest, Request, Response};
use clap::{Args, Subcommand};

#[derive(Subcommand)]
pub enum PrCommand {
    /// Watch this session's pull request and get a new turn when it needs you: a check
    /// failed, the required checks passed, a review or comment landed, it became
    /// conflicting, or no checks reported. Run it once after opening the PR, then end
    /// your turn. The watch stays on across wakes and ends on merge, close or settle.
    Watch(PrArgs),
    /// Stop watching. Without a number, stops every watch this session holds.
    Unwatch(PrArgs),
    /// List this session's watches.
    Ls(JsonArg),
}

#[derive(Args)]
pub struct PrArgs {
    /// The pull request's number. Defaults to the open one on this session's branch.
    number: Option<u64>,
    #[command(flatten)]
    json: JsonArg,
}

#[derive(Args)]
pub struct JsonArg {
    /// Answer as JSON rather than text.
    #[arg(long)]
    json: bool,
}

/// Always this session, on its own server: the watch wakes the agent that set it.
pub fn run(command: PrCommand) -> Result<(), String> {
    let session_id = super::parent_session_id().ok_or(
        "run this from inside a Carbon session: CARBON_SESSION_ID is not set, and a watch wakes the session that set it",
    )?;
    let (request, json) = match command {
        PrCommand::Watch(args) => (PrRequest::Watch { session_id, number: args.number }, args.json.json),
        PrCommand::Unwatch(args) => (PrRequest::Unwatch { session_id, number: args.number }, args.json.json),
        PrCommand::Ls(args) => (PrRequest::List { session_id }, args.json),
    };
    match super::send(Request::Pr(request))? {
        Response::Pr { data, .. } if json => {
            println!("{}", serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?);
            Ok(())
        }
        Response::Pr { text, .. } => {
            println!("{text}");
            Ok(())
        }
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}
