use std::path::PathBuf;

use carbon_proto::{AutomationFields, AutomationRequest, Request, Response};
use clap::{Args, Subcommand};
use serde_json::Value;

use super::{parent_session_id, resolve_project, send, unexpected};

const SCHEDULE_HELP: &str = "`every 6h`, `every 30m from 00:10`, `daily 09:00`, `weekdays 09:00`, \
                             `weekly mon 09:00` or `once 2026-12-02 09:00`. Intervals run from 5m to 12h.";

#[derive(Subcommand)]
pub enum AutomationCommand {
    /// Schedule a prompt. Each run starts a fresh session in the project.
    New(NewAutomation),
    /// List automations with their schedule, next run and last result.
    Ls(AutomationLs),
    /// Change an automation. Only the flags given change.
    Edit(EditAutomation),
    /// Start a run now. The schedule is left alone.
    Run(AutomationRef),
    /// Stop scheduling runs until resumed.
    Pause(AutomationRef),
    /// Schedule runs again, from the next occurrence after now.
    Resume(AutomationRef),
    /// Delete an automation and its run history. Its sessions stay.
    Rm(AutomationRef),
}

#[derive(Args)]
pub struct NewAutomation {
    /// What each run is asked. Write it for an agent that has read nothing else.
    prompt: String,
    #[arg(long, help = format!("When it runs: {SCHEDULE_HELP}"))]
    schedule: String,
    /// Its name on the Automations page. Defaults to the prompt's first line.
    #[arg(long)]
    name: Option<String>,
    /// IANA timezone for the schedule, like Europe/Paris. Defaults to the server's.
    #[arg(long)]
    timezone: Option<String>,
    /// manual (ask every time), auto, plan or bypassPermissions. Defaults to manual.
    /// Nobody watches a scheduled run, so anything but manual runs unattended.
    /// Never broader than the calling session's.
    #[arg(long)]
    permission_mode: Option<String>,
    /// Repo each run works in. Defaults to the calling session's project, or
    /// the git repo of the current directory.
    #[arg(long)]
    project: Option<PathBuf>,
    /// claude_code, codex, fx, vibe or grok. Defaults to the calling session's.
    #[arg(long)]
    harness: Option<String>,
    /// A model alias the harness knows. Defaults to the calling session's.
    #[arg(long)]
    model: Option<String>,
}

#[derive(Args)]
pub struct EditAutomation {
    /// The automation: its id, an id prefix or its name.
    id: String,
    #[arg(long)]
    prompt: Option<String>,
    #[arg(long, help = format!("When it runs: {SCHEDULE_HELP}"))]
    schedule: Option<String>,
    #[arg(long)]
    name: Option<String>,
    /// IANA timezone for the schedule, like Europe/Paris.
    #[arg(long)]
    timezone: Option<String>,
    /// manual, auto, plan or bypassPermissions. Never broader than the calling session's.
    #[arg(long)]
    permission_mode: Option<String>,
    #[arg(long)]
    project: Option<PathBuf>,
    /// A new agent with no --model takes that agent's default model.
    #[arg(long)]
    harness: Option<String>,
    #[arg(long)]
    model: Option<String>,
}

#[derive(Args)]
pub struct AutomationLs {
    /// One JSON object, for reading with a program.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
pub struct AutomationRef {
    /// The automation: its id, an id prefix or its name.
    id: String,
    /// The automation as JSON after the change.
    #[arg(long)]
    json: bool,
}

pub fn run(command: AutomationCommand) -> Result<(), String> {
    match command {
        AutomationCommand::New(args) => {
            let fields = AutomationFields {
                name: args.name,
                prompt: Some(args.prompt),
                project_path: resolve_project(args.project),
                harness: args.harness,
                model: args.model,
                schedule: Some(args.schedule),
                timezone: args.timezone,
                permission_mode: args.permission_mode,
            };
            let row = ask(AutomationRequest::Create { fields, parent_session_id: parent_session_id() })?;
            println!("{}", str_of(&row, "id"));
            eprintln!("Scheduled \"{}\": {}. {}", str_of(&row, "name"), str_of(&row, "schedule"), next(&row));
            Ok(())
        }
        AutomationCommand::Edit(args) => {
            let fields = AutomationFields {
                name: args.name,
                prompt: args.prompt,
                project_path: args.project.map(|p| {
                    std::fs::canonicalize(&p).unwrap_or(p).to_string_lossy().into_owned()
                }),
                harness: args.harness,
                model: args.model,
                schedule: args.schedule,
                timezone: args.timezone,
                permission_mode: args.permission_mode,
            };
            let row = ask(AutomationRequest::Edit { id: args.id, fields })?;
            println!("{}", line(&row));
            Ok(())
        }
        AutomationCommand::Ls(args) => {
            let data = ask(AutomationRequest::List)?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&data).unwrap_or_default());
                return Ok(());
            }
            let rows = data["automations"].as_array().cloned().unwrap_or_default();
            if rows.is_empty() {
                eprintln!("No automations.");
            }
            for row in &rows {
                println!("{}", line(row));
            }
            Ok(())
        }
        AutomationCommand::Run(args) => verb(AutomationRequest::Run { id: args.id }, args.json, |row| {
            let session = str_of(&row["lastRun"], "sessionId");
            format!("Started \"{}\"{}", str_of(row, "name"), if session.is_empty() { String::new() } else { format!(" as session {session}") })
        }),
        AutomationCommand::Pause(args) => verb(AutomationRequest::Pause { id: args.id }, args.json, |row| {
            format!("Paused \"{}\".", str_of(row, "name"))
        }),
        AutomationCommand::Resume(args) => verb(AutomationRequest::Resume { id: args.id }, args.json, |row| {
            format!("Resumed \"{}\". {}", str_of(row, "name"), next(row))
        }),
        AutomationCommand::Rm(args) => verb(AutomationRequest::Remove { id: args.id }, args.json, |row| {
            format!("Removed \"{}\".", str_of(row, "name"))
        }),
    }
}

fn ask(request: AutomationRequest) -> Result<Value, String> {
    match send(Request::Automation(request))? {
        Response::Automation { data } => Ok(data),
        Response::Error { message } => Err(message),
        other => Err(unexpected(other)),
    }
}

fn verb(request: AutomationRequest, json: bool, say: impl Fn(&Value) -> String) -> Result<(), String> {
    let row = ask(request)?;
    match json {
        true => println!("{}", serde_json::to_string_pretty(&row).unwrap_or_default()),
        false => eprintln!("{}", say(&row)),
    }
    Ok(())
}

fn str_of<'a>(row: &'a Value, key: &str) -> &'a str {
    row[key].as_str().unwrap_or("")
}

fn next(row: &Value) -> String {
    match (row["enabled"].as_bool(), row["nextRun"].as_str()) {
        (Some(false), _) => "Paused.".into(),
        (_, Some(at)) => format!("Next run {at}."),
        _ => "No more runs.".into(),
    }
}

/// One automation per line: id, state, schedule, agent and stance, last result, name.
fn line(row: &Value) -> String {
    let last = &row["lastRun"];
    format!(
        "{}  {}  {} ({})  {} {}  {}  last: {}  {}",
        str_of(row, "id"),
        if row["enabled"].as_bool() == Some(false) { "paused " } else { "on     " },
        str_of(row, "schedule"),
        str_of(row, "timezone"),
        str_of(row, "harness"),
        str_of(row, "model"),
        str_of(row, "permissionMode"),
        if last.is_null() { "never" } else { str_of(last, "status") },
        str_of(row, "name"),
    )
}
