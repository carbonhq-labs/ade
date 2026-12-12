use std::path::PathBuf;

use clap::{Args, Subcommand};
use carbon_proto::{Request, Response, VideoRequest};

use super::{parent_session_id, send, unexpected};

#[derive(Subcommand)]
pub enum VideoCommand {
    /// Save an MP4 to Spaces → Videos, where the user can edit it.
    Save(SaveVideo),
}

#[derive(Args)]
pub struct SaveVideo {
    /// The finished MP4. Carbon keeps its own copy.
    path: PathBuf,
    /// The saved video as JSON, for reading with a program.
    #[arg(long)]
    json: bool,
}

pub fn run(command: VideoCommand) -> Result<(), String> {
    match command {
        VideoCommand::Save(args) => {
            // The server has its own working directory, so a relative path
            // has to be resolved here.
            let path = std::fs::canonicalize(&args.path)
                .map_err(|e| format!("{}: {e}", args.path.display()))?;
            let request = Request::Video(VideoRequest::Save {
                path: path.to_string_lossy().into_owned(),
                session_id: parent_session_id(),
            });
            match send(request)? {
                Response::Video { data } => {
                    if args.json {
                        println!("{data}");
                        return Ok(());
                    }
                    println!("{}", data["video"]["id"].as_str().unwrap_or_default());
                    let title = data["video"]["title"].as_str().unwrap_or("the video");
                    if data["created"].as_bool() == Some(false) {
                        eprintln!("\"{title}\" is already in Spaces → Videos.");
                    } else {
                        eprintln!("Saved \"{title}\" to Spaces → Videos.");
                    }
                    Ok(())
                }
                Response::Error { message } => Err(message),
                other => Err(unexpected(other)),
            }
        }
    }
}
