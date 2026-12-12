use carbon_proto::{
    ReadSession, Request, Response, WaitSession, READ_DEFAULT_CHARS, READ_DEFAULT_ITEMS,
    READ_MAX_CHARS, READ_MAX_ITEMS, WAIT_DEFAULT_SECS, WAIT_MAX_SECS,
};
use clap::Args;

#[derive(Args)]
pub struct ReadArgs {
    /// The session, as printed by `carbon session ls`.
    session_id: String,
    /// Tool calls, tool results and turn ends as well as messages.
    #[arg(long)]
    activity: bool,
    /// Only items after this position: the last page's `nextPosition`, or a wait's `position`.
    #[arg(long, value_name = "POSITION")]
    after: Option<u64>,
    /// Items per page.
    #[arg(long, default_value_t = READ_DEFAULT_ITEMS, value_parser = clap::value_parser!(u32).range(1..=READ_MAX_ITEMS as i64))]
    limit: u32,
    /// Characters kept per item; a longer one comes back cut, with `truncated` set.
    #[arg(long, default_value_t = READ_DEFAULT_CHARS, value_parser = clap::value_parser!(u32).range(1..=READ_MAX_CHARS as i64))]
    max_chars: u32,
}

#[derive(Args)]
pub struct WaitArgs {
    /// The session, as printed by `carbon session ls`.
    session_id: String,
    /// Seconds to wait. Timing out leaves the turn running.
    #[arg(long, default_value_t = WAIT_DEFAULT_SECS, value_parser = clap::value_parser!(u64).range(0..=WAIT_MAX_SECS))]
    timeout: u64,
}

/// A page of another session's transcript, as JSON.
pub fn read(args: ReadArgs) -> Result<(), String> {
    let request = Request::ReadSession(ReadSession {
        session_id: args.session_id,
        activity: args.activity,
        after: args.after,
        limit: Some(args.limit),
        max_chars: Some(args.max_chars),
    });
    match super::send(request)? {
        Response::Transcript { page } => print(serde_json::to_value(page)),
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

/// Blocks until the session's turn ends, a card blocks it, or the timeout.
pub fn wait(args: WaitArgs) -> Result<(), String> {
    let request = Request::WaitSession(WaitSession { session_id: args.session_id, timeout_secs: args.timeout });
    match super::send(request)? {
        Response::Waited { wait } => print(serde_json::to_value(wait)),
        Response::Error { message } => Err(message),
        other => Err(super::unexpected(other)),
    }
}

fn print(value: serde_json::Result<serde_json::Value>) -> Result<(), String> {
    let value = value.map_err(|error| error.to_string())?;
    println!("{}", serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?);
    Ok(())
}
