//! The wire shape between the Carbon app and the `carbon` CLI.
//!
//! Compiled into both sides so the two cannot drift. That is the whole reason
//! this is a crate rather than a struct in each: a drifted request shape is not
//! reported anywhere — the server fails to parse, answers an error, and the
//! command simply stops working. Same failure the harness's own control
//! protocol is typed against.
//!
//! Deliberately thin: serde, and the one function that decides where to
//! connect. No tokio and no tauri, so the CLI links none of either.

mod discovery;
pub use discovery::*;

#[cfg(windows)]
pub mod windows;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;

/// Bumped when an old side would answer a new request *wrongly and silently* —
/// the server refuses a version it doesn't know rather than guessing at it.
///
/// Not simply "a field changed meaning", which was the earlier rule and is too
/// narrow. What matters is whether the default an old side falls back to is
/// detectable. An added optional field usually needs no bump: an old app that
/// ignores `model` runs the session on its own default, which is a session the
/// caller can see and judge. `from` is the other kind — an old app ignores it,
/// starts the worktree from `origin/<default>`, and answers *identically to a
/// success*, so a session spawned to review unpushed work reviews none of it
/// and reports back that everything looks fine. Wrong work that looks like
/// right work is what earns a bump.
///
/// Refusing costs every command, not just the new one — but that cost falls
/// where it is cheapest. A CLI behind the app is told to run `carbon update` and
/// fixes itself in one step; an app behind the CLI cannot be fixed from here at
/// all, and that is exactly the direction a silent default does the most
/// damage in. See [`Envelope`] and the app's own `mismatch`, which names which
/// half is behind so the reader — usually an agent, reading it as tool output —
/// runs the cure that applies rather than the one that doesn't.
/// v7 added the draft requests, which an older app fails to parse — refused by
/// version instead, so the answer names which half to update. v8 added
/// `share`, for the same reason, and v9 the server requests. v10 added the
/// session verbs, listing shares across sessions, and `base` — a create or a
/// draft naming one goes out as v10, since an older app ignores the field and
/// starts the worktree at `origin/<default>` as if it had been honoured.
/// v11 added `set_remote_access`, which `carbon server tunnel` sends now that
/// the server runs the tunnel itself. v12 added `on_machine`: an older app
/// cannot parse it, and one that could ignore the machine would run the
/// request here, a create meant for a VPS starting on the Mac as if it had
/// gone where it was sent. v13 added `write_issue`: an older app cannot parse
/// it, and a failed parse answers "could not parse the request" where the
/// reader needs "update the Carbon app". v14 added managed Markdown Pages;
/// v15 added one-use secret requests. v16 added retry keys: ignoring one would
/// repeat work while reporting success, so only keyed requests require v16.
/// v17 was used for managed preview commands.
/// v18 adds durable delivery acceptance and delivery status/cancellation.
/// v19 adds opt-in delegated tasks and immutable completion results.
/// v20 adds discovery and creation receipts with effective configuration.
/// v21 adds explicit interruption recovery and deduplicated continuation.
/// v22 adds agent-created OPF decks in Spaces.
/// v23 adds Canvas library, document and desktop requests.
/// v24 adds transient Canvas frame previews.
/// v25 adds Canvas Vector layers and SVG import and export.
/// v26 adds Canvas authoring tools and a headless board viewport.
/// v27 adds Canvas React layers.
/// v28 adds explicit canvas image generation through the selected agent.
/// v30 adds `carbon automation`: scheduled prompts created and managed from the CLI.
/// v29 adds the Canvas design-agent verbs: screenshots and exports, HTML writes, duplicates, structure reads, code export, fonts, text runs, comment threads, page arrangement, Figma import, generated-image persistence and the design guide.
/// v31 adds Canvas code round trips: JSX and `--replace` on `layer html`, and `view selection`.
/// v32 adds `canvas rename`.
/// v33 adds `carbon video save`.
/// v34 adds `carbon board`: posts, replies, reads and tasks on the server's Carbon Board.
/// v35 adds files to `carbon board` posts, streamed first with `Stage`. A v34 server would
/// post the words alone and answer success, so only staging and a post carrying files
/// require v35.
/// v36 adds channel archive, restore and delete to `carbon board`, and lists channels.
/// v37 adds a machine's wake command: `set_server_wake`, and `wake` on `add_server`.
/// A v36 app would save the machine without it and answer success, so only an
/// add carrying one requires v37.
/// v38 adds `carbon task adopt`, which an older app cannot parse.
/// v39 adds `carbon session setup`: a worktree setup's state, a wait on it, and
/// a rerun.
/// v40 adds `carbon pr watch`, `unwatch` and `ls`, which an older app cannot parse.
/// v41 adds `carbon session read` and `carbon session wait`, which an older app cannot parse.
/// v42 adds `carbon session questions` and `carbon session answer`, which an older app cannot parse.
/// v43 adds `--permission-mode` on `carbon session new`, and a permission
/// ceiling carried with a forwarded create, draft start or automation. An
/// older app ignores both and runs the session at the inherited mode, which
/// answers like success.
pub const PROTOCOL_VERSION: u32 = 43;

/// The version a request needs once the server must hold it under the calling
/// session's permission ceiling. One name, so a renumber is one edit.
pub const PERMISSION_CEILING: u32 = 43;

pub mod canvas;

/// The oldest envelope the app still answers. Rises only when a shape is
/// *renamed*, never for an addition: v4 renamed `LinkIssues.identifiers` to
/// `issues`, so a v3 line parses on a newer app as "link nothing" — the silent
/// failure a bump exists to stop. Every bump since only added, so any v4+ line
/// means what it says; 6 is simply the oldest still in the wild.
pub const OLDEST_SPOKEN: u32 = 6;

/// Where the app listens, unless [`endpoint`] is overridden.
pub const SOCKET_NAME: &str = "carbon.sock";

/// Where a `pnpm tauri dev` build listens instead.
///
/// One name per build, because the socket is a single file: a dev app binding
/// the release app's path unlinks it and takes the channel over, so from then
/// on every `carbon` call reaches the dev app and the release app's own agents
/// write into a socket nothing is listening on. Restarting the release app
/// takes it back the same way. Two names let the two run side by side, which
/// is the ordinary state while developing this app.
pub const SOCKET_NAME_DEV: &str = "carbon-dev.sock";

/// A line longer than this is refused unread. The socket is `0600`, so this is
/// hygiene rather than a threat model — but a length-prefixed-by-newline
/// protocol with no cap is one malformed writer away from an allocation the
/// size of the sender's patience.
// A 5 MiB SVG can double in JSON quotes and escapes, plus the request envelope.
pub const MAX_LINE: u64 = 11 * 1024 * 1024;

/// One request, with the protocol version flattened alongside it so the server
/// can check the version before it decides what the rest of the line means.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Envelope {
    pub v: u32,
    #[serde(flatten)]
    pub request: Request,
}

impl Envelope {
    pub fn new(request: Request) -> Self {
        Self {
            v: request.version(),
            request,
        }
    }
}

impl Request {
    /// The oldest version that carries this request whole. The CLI stamps that
    /// rather than its own, so an older app answers everything it understands
    /// and refuses only what it cannot — and that refusal still names the app
    /// as the half to update. No wildcard arm: a new variant has to say which.
    pub fn version(&self) -> u32 {
        match self {
            Request::ReadSession(_) | Request::WaitSession(_) => 41,
            Request::CreateSession(create) if create.permission_mode.is_some() => PERMISSION_CEILING,
            Request::Automation(_) => 30,
            Request::Discover(_) => 20,
            Request::CreateSession(create) if create.configuration => 20,
            Request::Recovery(_) => 21,
            Request::Question(_) => 42,
            Request::WorktreeSetup(_) => 39,
            Request::Task(TaskRequest::Adopt { .. }) => 38,
            Request::Task(_) => 19,
            Request::CreateSession(create) if create.task.is_some() => 19,
            Request::SendMessage(send) if send.task.is_some() => 19,
            Request::DeliveryStatus(_) | Request::CancelDelivery(_) => 18,
            Request::SendMessage(send) if send.durable => 18,
            Request::LookupReceipt(lookup) => lookup.request.version().max(16),
            Request::CreateSession(create) if create.request_id.is_some() => 16,
            Request::SendMessage(send) if send.request_id.is_some() => 16,
            Request::CreateSession(create) if create.base.is_some() => 10,
            Request::CreateDraft(draft) if draft.base.is_some() => 10,
            Request::CreateSession(_)
            | Request::ListSessions(_)
            | Request::SendMessage(_)
            | Request::LinkIssues(_)
            | Request::Browser(_) => 6,
            Request::CreateDraft(_)
            | Request::ListDrafts(_)
            | Request::RemoveDraft(_)
            | Request::StartDraft(_) => 7,
            Request::Share(_) => 8,
            Request::AddServer(add) if add.wake.is_some() => 37,
            Request::SetServerWake(_) => 37,
            Request::AddServer(_)
            | Request::ListServers
            | Request::RemoveServer(_)
            | Request::RenameServer(_)
            | Request::SetServerOn(_) => 9,
            Request::RenameSession(_)
            | Request::StopSession(_)
            | Request::SettleSession(_)
            | Request::SetAside(_)
            | Request::ListShares(_) => 10,
            Request::SetRemoteAccess(_) => 11,
            Request::WriteIssue(_) => 13,
            Request::Canvas(canvas::CanvasRequest { command: canvas::CanvasCommand::Rename { .. }, .. }) => 32,
            Request::Canvas(canvas) if canvas.command.needs_code_round_trip() => 31,
            Request::Canvas(canvas) if canvas.command.needs_design_verbs() => 29,
            Request::Canvas(canvas::CanvasRequest { command: canvas::CanvasCommand::Generate { .. }, .. }) => 28,
            Request::Canvas(canvas) if canvas.command.needs_react() => 27,
            Request::Canvas(canvas) if canvas.viewport.is_some() || canvas.board_size.is_some() || canvas.board_font.is_some() || canvas.command.needs_inspector() => 26,
            Request::Canvas(canvas) if canvas.command.needs_vectors() => 25,
            Request::Canvas(canvas::CanvasRequest { command: canvas::CanvasCommand::Preview { .. }, .. }) => 24,
            Request::Canvas(_) => 23,
            Request::Pages(PageRequest::CreateDeck { .. }) => 22,
            Request::Pages(_) => 14,
            Request::Secret(_) => 15,
            Request::Video(_) => 33,
            Request::Board(board) if board.action.manages_channels() => 36,
            Request::Board(board) if board.action.carries_files() => 35,
            Request::Board(_) => 34,
            Request::Pr(_) => 40,
            // v12 is when the wrapper itself arrived. A newer request inside it
            // has to stamp its own version, or a v12 app parses the wrapper and
            // then says it could not parse the line instead of naming the update.
            Request::OnMachine(on) => on.request.version().max(12),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "cmd", rename_all = "snake_case")]
pub enum Request {
    Automation(AutomationRequest),
    Discover(DiscoveryRequest),
    Recovery(RecoveryRequest),
    Task(TaskRequest),
    ReadSession(ReadSession),
    WaitSession(WaitSession),
    Question(QuestionRequest),
    DeliveryStatus(DeliveryRef),
    CancelDelivery(DeliveryRef),
    LookupReceipt(ReceiptLookup),
    CreateSession(CreateSession),
    ListSessions(ListSessions),
    SendMessage(SendMessage),
    LinkIssues(LinkIssues),
    Browser(BrowserRequest),
    CreateDraft(CreateDraft),
    ListDrafts(ListSessions),
    RemoveDraft(DraftId),
    StartDraft(StartDraft),
    Share(ShareRequest),
    AddServer(AddServer),
    ListServers,
    RemoveServer(ServerRef),
    RenameServer(RenameServer),
    SetServerOn(SetServerOn),
    SetServerWake(SetServerWake),
    RenameSession(RenameSession),
    StopSession(SessionRef),
    SettleSession(SettleSession),
    WorktreeSetup(WorktreeSetupRequest),
    SetAside(SetAside),
    ListShares(ListSessions),
    SetRemoteAccess(SetRemoteAccess),
    WriteIssue(WriteIssue),
    Canvas(canvas::CanvasRequest),
    Pages(PageRequest),
    Secret(SecretRequest),
    Video(VideoRequest),
    Board(BoardRequest),
    Pr(PrRequest),
    OnMachine(OnMachine),
}

/// `carbon pr`: a session watching its own pull request, woken through its
/// inbox when the PR needs it. Answered on the server holding the session,
/// and only for a caller the kernel shows running under that session's agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PrRequest {
    /// `number` absent watches the open PR on the session's branch.
    Watch {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        number: Option<u64>,
    },
    /// `number` absent stops every watch the session holds.
    Unwatch {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        number: Option<u64>,
    },
    List { session_id: String },
}

/// `carbon board` uses the calling Atom's profile. An ordinary session needs
/// to send posts and replies through an Atom. A terminal writes as `carbon`.
/// No credential crosses this wire; the server holds the board.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardRequest {
    #[serde(default)]
    pub session_id: Option<String>,
    pub action: BoardAction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum BoardAction {
    Post {
        channel: String,
        text: String,
        #[serde(default)]
        labels: Vec<String>,
        /// Files sent with `Stage` first, by stage token, one attachment each. Left out
        /// of the line when empty, so a plain post is the shape v34 reads.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
    },
    Reply {
        id: String,
        text: String,
        /// Files sent with `Stage` first, by stage token, one attachment each. Left out
        /// of the line when empty, so a plain post is the shape v34 reads.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
    },
    /// A channel's threads, or the whole thread holding a message ID.
    Read {
        target: String,
        #[serde(default)]
        limit: Option<u32>,
    },
    TaskCreate {
        channel: String,
        text: String,
        #[serde(default)]
        labels: Vec<String>,
        /// Files sent with `Stage` first, by stage token, one attachment each. Left out
        /// of the line when empty, so a plain post is the shape v34 reads.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<String>,
    },
    /// Holds for Board's fixed lease, five minutes.
    TaskClaim {
        id: String,
    },
    /// Holds for Board's fixed lease, five minutes. `id` is the claim
    /// `TaskClaim` answered, `<task>@<epoch>`; so are complete's and release's.
    TaskRenew {
        id: String,
    },
    TaskComplete {
        id: String,
        #[serde(default)]
        result: Option<String>,
    },
    TaskRelease { id: String },
    /// The caller's posting profile, if any, and its board.
    Whoami,
    /// One base64 chunk of a file for a later post, at most 256 KiB. The CLI reads the
    /// file itself, so the server never opens a caller's path. The first chunk has no
    /// `stage` and answers a new token, which later chunks and the post present.
    /// `complete` on the last chunk seals it.
    Stage {
        #[serde(default)]
        stage: Option<String>,
        name: String,
        offset: u64,
        data: String,
        complete: bool,
    },
    /// Drops stages by token when a post will not go ahead, such as when a later
    /// file is refused.
    Unstage { stages: Vec<String> },
    /// Which paths `--attach` may read: Carbon's data folders, and the caller's own
    /// evidence inside them. The CLI judges every path against it before opening one.
    Scope,
    /// The channels the caller reads, or with `archived` the ones in Archived alone.
    Channels {
        #[serde(default)]
        archived: bool,
    },
    /// Moves a channel into Archived for 30 days. Owner-only, never an Atom's own channel.
    ArchiveChannel { channel: String },
    RestoreChannel { channel: String },
    /// Removes an archived channel for good.
    DeleteChannel { channel: String },
}

impl BoardAction {
    /// Files a v34 server would drop while answering success.
    fn carries_files(&self) -> bool {
        match self {
            BoardAction::Post { attachments, .. } | BoardAction::Reply { attachments, .. } | BoardAction::TaskCreate { attachments, .. } => !attachments.is_empty(),
            BoardAction::Stage { .. } | BoardAction::Unstage { .. } | BoardAction::Scope => true,
            _ => false,
        }
    }

    /// Channel listing and lifecycle, which a v35 server answers `unknown variant`.
    fn manages_channels(&self) -> bool {
        matches!(self, BoardAction::Channels { .. } | BoardAction::ArchiveChannel { .. } | BoardAction::RestoreChannel { .. } | BoardAction::DeleteChannel { .. })
    }
}

/// `carbon video`. The path is absolute on the server that runs the request,
/// which copies the file: nothing of the video itself crosses this wire.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum VideoRequest {
    Save {
        path: String,
        #[serde(default)]
        session_id: Option<String>,
    },
}

/// `carbon automation`. An automation is named by its id, an id prefix or its
/// exact name, resolved on the server that holds it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum AutomationRequest {
    List,
    Create {
        fields: AutomationFields,
        #[serde(default)]
        parent_session_id: Option<String>,
    },
    /// Only the fields given change.
    Edit { id: String, fields: AutomationFields },
    Run { id: String },
    Pause { id: String },
    Resume { id: String },
    Remove { id: String },
}

/// What `new` and `edit` set. The schedule crosses as the text the caller
/// typed (`every 6h from 00:00`, `daily 09:00`), so the server owns its one
/// parser and an older CLI never has to learn a new schedule shape.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomationFields {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub prompt: Option<String>,
    #[serde(default)]
    pub project_path: Option<String>,
    #[serde(default)]
    pub harness: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub schedule: Option<String>,
    #[serde(default)]
    pub timezone: Option<String>,
    #[serde(default)]
    pub permission_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum RecoveryRequest {
    Dismiss { session_id: String, id: String },
    List { session_id: Option<String> },
    Resume { session_id: String, id: String },
    Retry { session_id: String, id: String },
}

/// A session's open `AskUserQuestion` cards, read and answered from the CLI.
/// Permission prompts never cross here: those stay with the user.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum QuestionRequest {
    List {
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_session_id: Option<String>,
    },
    /// A question left out of `answers` is skipped; none at all skips the card.
    Answer {
        session_id: String,
        request_id: String,
        answers: Vec<QuestionAnswer>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from_session_id: Option<String>,
    },
}

/// A list rather than a map keyed by position: the envelope is flattened, and
/// serde reads a flattened map's keys as strings, never as numbers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuestionAnswer {
    /// The question's 1-based position on its card.
    pub question: u32,
    /// An option's label, several labels joined by commas, or free text.
    pub answer: String,
}

/// Only names and destinations cross the agent wire; values arrive from the user's card.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum SecretRequest {
    Create { session_id: String, purpose: String, fields: Vec<SecretField>, target: SecretTarget },
    Status { session_id: String, id: String },
    Cancel { session_id: String, id: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretField {
    pub name: String,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum SecretTarget {
    FigmaCredential,
    Command { command: Vec<String> },
    File { path: String, command: Vec<String> },
    Browser { origin: String, fields: Vec<SecretSelector>, submit: String },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecretSelector {
    pub name: String,
    pub selector: String,
}

/// Managed Markdown operations carry revisions so agents cannot overwrite unseen edits.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PageRequest {
    List { query: Option<String>, project_path: Option<String>, #[serde(default)] trashed: bool },
    Read { id: String },
    Backlinks { id: String, owner: Option<String>, source_owner: Option<String> },
    Assets { id: String },
    WriteAsset { id: String, name: String, asset_id: String, offset: u64, data: String, complete: bool },
    LinearList { query: Option<String>, after: Option<String> },
    LinearRead { document_id: String },
    ImportLinear { document_id: String, #[serde(default)] project_paths: Vec<String> },
    SyncStatus { id: String },
    SyncLinear { id: String, revision: u64, resolution: Option<String>, expected_remote_updated_at: Option<String> },
    UnlinkLinear { id: String, revision: u64 },
    History { id: String },
    ReadVersion { id: String, version: u64 },
    RestoreVersion { id: String, revision: u64, version: u64 },
    CreateDeck { title: String, markdown: String, #[serde(default)] project_paths: Vec<String> },
    Create { title: String, markdown: String, #[serde(default)] project_paths: Vec<String> },
    Update { id: String, revision: u64, title: Option<String>, markdown: Option<String>, project_paths: Option<Vec<String>>, favorite: Option<bool> },
    Patch { id: String, revision: u64, old_text: String, new_text: String },
    Trash { id: String, revision: u64, trashed: bool },
}

/// Any other request, run on a machine the app connects to rather than here.
/// The app forwards it over its own connection to that server, so the CLI
/// never learns an address or a token.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OnMachine {
    /// As `carbon machine ls` names it, or `all` for a listing across every
    /// connected machine and this one.
    pub machine: String,
    pub request: Box<Request>,
}

/// Remote access on or off: the server's own listener behind a public
/// address that stays the same across restarts. Remembered, so the server
/// serves again whenever it starts.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetRemoteAccess {
    pub on: bool,
}

/// The reader's own name for a session, locked against generated titles the
/// way a rename in the sidebar is.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameSession {
    pub session_id: String,
    pub title: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRef {
    pub session_id: String,
}

/// A session's worktree setup from its repo's `carbon.json`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSetupRequest {
    pub session_id: String,
    pub action: SetupAction,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum SetupAction {
    #[default]
    Status,
    /// Answers once setup is no longer running, or at the timeout, which
    /// leaves it running.
    Wait { timeout_secs: u64 },
    /// Copy and setup again in the session's worktree.
    Rerun,
}

/// Settle or unsettle, the sidebar's own button. Settling is refused while a
/// turn runs; `delete_worktree` takes the tree too, whatever it holds — the
/// caller has asked first, since nothing on this side can.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SettleSession {
    pub session_id: String,
    pub settled: bool,
    #[serde(default)]
    pub delete_worktree: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAside {
    pub session_id: String,
    pub aside: bool,
}

/// An empty `new_name` puts back the default, its host.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameServer {
    pub name: String,
    pub new_name: String,
}

/// Off keeps the row and its token; the app stops connecting. On, for a
/// server already on, is Try again, and answers once the attempt settles.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetServerOn {
    pub name: String,
    pub on: bool,
}

/// A server for the app's list, the same record Settings → Servers writes.
///
/// `token` is what tells the two kinds apart: present, `address` is a URL and
/// the token admits it; absent, `address` is the line the reader logs in with
/// and the token is read over that login, so none crosses this socket.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddServer {
    pub name: String,
    pub address: String,
    #[serde(default)]
    pub token: Option<String>,
    /// See [`SetServerWake`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub wake: Option<String>,
}

/// The command that wakes a stopped machine, run on the machine holding the
/// list with the reader's login shell. `None` or blank clears it. It relies on
/// the provider CLI's own login, so it holds no secret.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetServerWake {
    #[serde(flatten)]
    pub server: ServerRef,
    #[serde(default)]
    pub wake: Option<String>,
}

/// A server by its name, or by its id where two share a name.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerRef {
    pub name: String,
}

/// What the CLI is told about a server. No token, ever.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerSummary {
    pub id: String,
    pub name: String,
    /// `ssh user@host` or the URL.
    pub address: String,
    /// `connected`, `connecting`, `disconnected`, `waking` or `off`.
    pub status: String,
    /// Why the last connect failed.
    #[serde(default)]
    pub error: Option<String>,
    /// The command that wakes it when stopped.
    #[serde(default)]
    pub wake: Option<String>,
}

/// A public link to one of a session's dev servers, made where the server
/// runs. Only a port the session's own Browser tab lists can be shared.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareRequest {
    pub session_id: String,
    pub action: ShareAction,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "verb", rename_all = "snake_case")]
pub enum ShareAction {
    Start { port: u16 },
    Stop { port: u16 },
    List,
}

/// One live link.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedPort {
    pub port: u16,
    pub url: String,
    /// Whose dev server it is, for a listing across sessions. Empty from an
    /// app older than v10, which only ever listed one session's.
    #[serde(default)]
    pub session_id: String,
}

/// A task saved for later, the same thing ⌘S makes in the composer: a prompt
/// and the picks it will start with, and no session behind it yet.
///
/// The picks resolve exactly as [`CreateSession`]'s do — the caller's flag,
/// else the calling session's, else the app's default — so a draft an agent
/// leaves behind starts the way `carbon new` would have.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateDraft {
    pub prompt: String,
    #[serde(default)]
    pub project_path: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default)]
    pub harness: Option<String>,
    #[serde(default)]
    pub parent_session_id: Option<String>,
    #[serde(default)]
    pub fast: Option<bool>,
    /// Where the worktree will start, as [`CreateSession::base`] reads it,
    /// resolved when the draft starts rather than now.
    #[serde(default)]
    pub base: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftId {
    pub id: String,
}

/// Starts a draft as a session, which takes it off the draft list.
///
/// The worktree is the draft's own pick. One made by `carbon draft new` always
/// has it on; one saved in the app has whatever the reader set, so running in
/// the main checkout only ever happens because a person asked for it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartDraft {
    pub id: String,
    /// The session making the call, which the new session nests under — the
    /// same lineage `carbon new` records, and the same depth cap.
    #[serde(default)]
    pub parent_session_id: Option<String>,
}

/// What the CLI is told about a draft.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftSummary {
    pub id: String,
    pub prompt: String,
    pub project_path: String,
    pub harness: String,
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    /// Off only where a person saved it that way in the app.
    pub use_worktree: bool,
    pub created: String,
}

/// One step in a session's own browser — the tabs the app draws for it.
///
/// Every action lands on that session's active tab, so an agent can reach no
/// other session's pages by construction: there is no target id to guess, the
/// session is the address. The verbs follow agent-browser's, so an agent that
/// knows one knows the other.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserRequest {
    pub session_id: String,
    pub action: BrowserAction,
}

/// How an element is named. `Target` is what the line carries — `@e12` from
/// the last snapshot, or a CSS selector; the rest are `find`'s locators,
/// matched the way a person reads the page rather than the way it is built.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "by", rename_all = "snake_case")]
pub enum Locator {
    Target {
        target: String,
    },
    Role {
        role: String,
        #[serde(default)]
        name: Option<String>,
        #[serde(default)]
        exact: bool,
    },
    Text {
        text: String,
        #[serde(default)]
        exact: bool,
    },
    Label {
        label: String,
        #[serde(default)]
        exact: bool,
    },
    Placeholder {
        placeholder: String,
        #[serde(default)]
        exact: bool,
    },
    Alt {
        alt: String,
        #[serde(default)]
        exact: bool,
    },
    Title {
        title: String,
        #[serde(default)]
        exact: bool,
    },
    TestId {
        id: String,
    },
    /// One of a selector's matches; `-1` is the last.
    Nth {
        selector: String,
        index: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "what", rename_all = "snake_case")]
pub enum Get {
    Text,
    Html,
    Value,
    Attr {
        name: String,
    },
    Title,
    Url,
    Count,
    /// The bounding box, in viewport pixels.
    Box,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Is {
    Visible,
    Enabled,
    Checked,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case")]
pub enum BrowserAction {
    Open {
        url: String,
    },
    Back,
    Forward,
    Reload,
    /// Close the active tab.
    Close,
    Tabs,
    TabNew {
        #[serde(default)]
        url: Option<String>,
    },
    TabSwitch {
        id: i32,
    },
    TabClose {
        #[serde(default)]
        id: Option<i32>,
    },
    /// Interactive elements and headings, each with a ref for the actions.
    Snapshot {
        #[serde(default)]
        interactive: bool,
        #[serde(default)]
        compact: bool,
        #[serde(default)]
        selector: Option<String>,
    },
    Click {
        at: Locator,
    },
    DblClick {
        at: Locator,
    },
    Focus {
        at: Locator,
    },
    Hover {
        at: Locator,
    },
    /// Keystrokes into an element, after whatever it holds.
    Type {
        at: Locator,
        text: String,
    },
    /// Replace what an element holds.
    Fill {
        at: Locator,
        text: String,
    },
    /// A key name (`Enter`, `Tab`, `Escape`, `ArrowDown`, `a`), with
    /// `Meta+`/`Ctrl+`/`Shift+`/`Alt+` prefixes.
    Press {
        key: String,
    },
    Check {
        at: Locator,
    },
    Uncheck {
        at: Locator,
    },
    /// Pick an option by value or label.
    Select {
        at: Locator,
        value: String,
    },
    /// `up`, `down`, `left`, `right` by `amount` pixels.
    Scroll {
        direction: String,
        amount: f64,
    },
    ScrollIntoView {
        at: Locator,
    },
    Get {
        #[serde(flatten)]
        what: Get,
        #[serde(default)]
        at: Option<Locator>,
    },
    Is {
        what: Is,
        at: Locator,
    },
    /// Whichever is set: a selector to appear, milliseconds, a URL fragment,
    /// visible text, or `load` for the page to finish loading.
    Wait {
        #[serde(default)]
        selector: Option<String>,
        #[serde(default)]
        ms: Option<u64>,
        #[serde(default)]
        url: Option<String>,
        #[serde(default)]
        text: Option<String>,
        #[serde(default)]
        load: Option<String>,
    },
    /// PNG to `path`, which must sit under the session's checkout, or a file
    /// under `~/.carbon/browser/shots`; `full` is the whole document rather
    /// than the viewport.
    Screenshot {
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        full: bool,
    },
    /// Evaluate JavaScript in the page and answer its JSON value.
    Eval {
        js: String,
    },
    /// What the page logged since last asked.
    Console,
    /// Errors alone, since last asked.
    Errors,
    SetViewport {
        width: u32,
        height: u32,
    },
    /// A device preset by name, as the pane's device bar lists them.
    SetDevice {
        name: String,
    },
    /// Page zoom in percent, 100 being the page's own size. The same zoom
    /// the pane's ⌘= sets, so the reader sees it and captures carry it.
    Zoom {
        percent: u32,
    },
    /// Start recording the active tab, at the size `screenshot` uses.
    RecordStart,
    /// Stop recording and answer the MP4's path, named after `name` where
    /// one is given.
    RecordStop {
        #[serde(default)]
        name: Option<String>,
    },
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSession {
    /// Require a receipt containing the configuration Carbon selected.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub configuration: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<TaskOptions>,
    // New defaulted fields must omit their default on serialization, or a
    // compatible update changes fingerprints of requests already on disk.
    /// Stable across retries of this exact payload; absent keeps legacy behavior.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub prompt: String,
    /// The repo the session runs in — the main worktree, which the CLI fills
    /// from `git worktree list` when `--project` is absent, so a call from a
    /// terminal lands in the repo it was made from and a call from inside a
    /// linked worktree still names the repo rather than that tree. `None` falls
    /// back to the parent session's project, and with neither the server
    /// refuses.
    #[serde(default)]
    pub project_path: Option<String>,
    /// `None` inherits the parent session's model, or the app's default with no
    /// parent. A bare alias (`opus`), matching what the composer stores.
    #[serde(default)]
    pub model: Option<String>,
    /// `low`..`max`. `None` inherits the parent's, and failing that the model's
    /// own default — which the app resolves, since a model with no effort
    /// levels must be sent none at all.
    #[serde(default)]
    pub effort: Option<String>,
    /// `claude_code`, `codex`, `pi`, `fx`, `vibe` or `grok`. `None` inherits the
    /// parent's, and defaults to Claude Code with no parent.
    #[serde(default)]
    pub harness: Option<String>,
    /// The session whose agent is making this call, from `CARBON_SESSION_ID`.
    /// Absent for a call from the user's own terminal, which is ordinary.
    #[serde(default)]
    pub parent_session_id: Option<String>,
    /// Where the new session's worktree starts from: a session id, a branch, or
    /// any git ref. `None` is the ordinary case and means `origin/<default>`,
    /// which is what the harness would have picked on its own.
    ///
    /// A session id is resolved to the branch that session's work lands on, and
    /// that resolution is the app's — the CLI has no index to read and no
    /// business learning how a session's branch is named.
    ///
    /// `from` is its name before v10, still read from an older CLI.
    #[serde(default, alias = "from")]
    pub base: Option<String>,
    /// The session's title, set and locked at creation, so none is generated.
    /// An older app ignores it and generates one, which the caller can see.
    #[serde(default)]
    pub title: Option<String>,
    /// Issue identifiers (`DRA-53`) the new session's work is against.
    ///
    /// Resolved by the app, not here: the CLI holds no key and has no business
    /// learning what a tracker is. Each one becomes a link on the session and a
    /// line in the prompt — identifier and title, nothing more. Reading the
    /// description is the tracker's MCP server; a comment or a status change
    /// is [`WriteIssue`], and the key stays in the app.
    #[serde(default)]
    pub issues: Vec<String>,
    /// Whether the session runs at its harness's faster, dearer tier.
    ///
    /// `None` inherits the parent's, and only within one harness — the same
    /// boundary `model` and `effort` stop at, for a nearer reason: a `true`
    /// carried from a Claude parent onto a Codex child turns on a paid tier on
    /// a different vendor's account, which is not what inheriting "run this one
    /// like me" can be taken to mean.
    ///
    /// **This is what earns the v6 bump.** An old app ignores the field and
    /// runs the session at ordinary speed — which answers *identically to a
    /// success*, since nothing in the transcript says which tier served it. An
    /// agent told to fan a deadline out fast would read every session back as
    /// fine and none of them would have been.
    #[serde(default)]
    pub fast: Option<bool>,
    /// Keep the session out of the sidebar; it shows in its parent's crew
    /// alone. Needs a parent, since without one no crew can draw it.
    ///
    /// No protocol bump: an old app ignores it and lists the session, which
    /// the reader can see, and [`SessionSummary::hidden`] comes back `false`
    /// so the CLI can say so.
    #[serde(default)]
    pub hidden: bool,
    /// `plan`, `manual`, `dontAsk`, `auto` or `bypassPermissions`. `None`
    /// inherits the parent's. Refused when broader than the calling session's,
    /// so it can only narrow. Needs [`PERMISSION_CEILING`]: an older app would
    /// run the inherited mode, broader than asked, and answer success.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permission_mode: Option<String>,
}

/// Tagging a session that already exists — or untagging it.
///
/// One request with a flag rather than two, because the halves differ by a
/// single word and every field is otherwise the same.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkIssues {
    pub session_id: String,
    pub issues: Vec<IssueInput>,
    /// Remove these links instead of adding them. Only `identifier` is read.
    #[serde(default)]
    pub unlink: bool,
}

/// A comment, a status change, or both, on one Linear issue.
///
/// One request for the two verbs: the CLI sends exactly one of the fields,
/// and the server allows both. An absent field means do not do that, which
/// is a different instruction from an empty string — an empty one is refused.
/// The key is not a field. It stays in the app that already holds it.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteIssue {
    pub identifier: String,
    /// Posted as written. Absent means post nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
    /// A status name, resolved against the issue's own team. Absent means
    /// leave the status where it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
}

/// One issue to tag a session with, as the caller already knows it.
///
/// **The app writes this down and asks the tracker nothing.** A link is a local
/// record — this session is about that work — and making it depend on a
/// reachable tracker meant a link could fail for reasons that have nothing to
/// do with what it records. The caller is an agent that has just read the issue
/// through the tracker's own MCP server, so it has the title and the URL in
/// hand; asking a second system for what the caller already holds is a round
/// trip that can only introduce a way to fail.
///
/// `title` and `url` are optional because a bare identifier is still a usable
/// link: the tag reads `#DRA-53` with no title after it, and stays plain text
/// rather than becoming a link to nowhere.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueInput {
    /// As a person writes it; case is the app's to normalize.
    pub identifier: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub url: Option<String>,
}

/// A prompt sent into a session that already exists.
///
/// Both directions on purpose: a spawned session reporting a summary back to
/// its parent and a parent handing a child extra context are the same
/// operation, so there is one command rather than a reply channel and a
/// separate send.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SendMessage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<TaskOptions>,
    /// A durable inbox is required; older receivers must refuse before ignoring it.
    #[serde(default, skip_serializing_if = "is_false")]
    pub durable: bool,
    // New defaulted fields must omit their default to preserve retry fingerprints.
    /// Stable across retries of this exact payload; absent keeps legacy behavior.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub session_id: String,
    pub prompt: String,
    /// Who is sending, for the line the receiving agent actually reads. Absent
    /// from a terminal call, where the message is the user's own.
    #[serde(default)]
    pub from_session_id: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListSessions {
    /// Every project rather than just the one this call resolves to.
    #[serde(default)]
    pub all: bool,
    #[serde(default)]
    pub project_path: Option<String>,
    #[serde(default)]
    pub parent_session_id: Option<String>,
}

/// A separate command fails closed on receivers that cannot answer a read-only probe.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceiptLookup {
    pub request: Box<Request>,
}

/// The durable identity retained even when a process dies before recording the outcome.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationReceipt {
    pub request_id: String,
    pub operation_id: String,
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_name: Option<String>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryRef {
    pub session_id: String,
    pub message_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeliveryState {
    Accepted,
    Submitting,
    Submitted,
    Failed,
    Uncertain,
    Canceled,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliverySummary {
    pub message_id: String,
    pub request_id: String,
    pub session_id: String,
    pub from_session_id: Option<String>,
    pub state: DeliveryState,
    pub accepted_at: String,
    pub detail: Option<String>,
}

/// Tracking and reporting are opt-in; awaiting also holds the caller's active task open.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskOptions {
    #[serde(default)]
    pub awaited: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum TaskRequest {
    Status { task_id: String },
    Result { task_id: String },
    Wait { task_id: String, timeout_secs: u64 },
    Cancel { task_id: String },
    /// Binds a task another machine runs to the calling session, so this
    /// server collects its result: for a delegation made before it bound them
    /// itself. Answered here, never forwarded.
    Adopt {
        task_id: String,
        machine: String,
        session_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<String>,
    },
}

impl TaskRequest {
    pub fn id(&self) -> &str {
        match self {
            Self::Status { task_id } | Self::Result { task_id }
            | Self::Wait { task_id, .. } | Self::Cancel { task_id }
            | Self::Adopt { task_id, .. } => task_id,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TaskState { Queued, Running, Waiting, Blocked, Succeeded, Failed, Canceled, Interrupted }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskResult {
    pub outcome: TaskState,
    pub text: String,
    pub source_session_id: String,
    pub cwd: Option<String>,
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub tree: Option<String>,
    pub references: Vec<String>,
    pub event_id: Option<String>,
    pub completed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskSummary {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configuration: Option<EffectiveConfiguration>,
    pub task_id: String,
    pub operation_id: String,
    pub parent_session_id: String,
    pub child_session_id: String,
    pub parent_task_id: Option<String>,
    pub awaited_task_ids: Vec<String>,
    pub state: TaskState,
    pub result: Option<TaskResult>,
    pub questions: Vec<serde_json::Value>,
    pub completion_delivery: Option<DeliverySummary>,
    pub delivery_error: Option<String>,
    /// Set while the result waits for the parent's server to pull it, because
    /// this server cannot reach that one. Not an error: it clears on delivery.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completion_pending: Option<String>,
    pub completion_acknowledged: bool,
    /// The delegating request's id, which an adoption must name to bind it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
}

/// `carbon session read`: one page of a session's transcript, read off its log.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadSession {
    pub session_id: String,
    /// Tool calls, tool results and turn ends as well as messages.
    #[serde(default)]
    pub activity: bool,
    /// Only items after this position: a page's `nextPosition`, or a wait's `position`.
    #[serde(default)]
    pub after: Option<u64>,
    /// Items per page; the server clamps it to [`READ_MAX_ITEMS`].
    #[serde(default)]
    pub limit: Option<u32>,
    /// Characters kept per item; the server clamps it to [`READ_MAX_CHARS`].
    #[serde(default)]
    pub max_chars: Option<u32>,
}

pub const READ_DEFAULT_ITEMS: u32 = 20;
pub const READ_MAX_ITEMS: u32 = 100;
pub const READ_DEFAULT_CHARS: u32 = 4_000;
pub const READ_MAX_CHARS: u32 = 50_000;

/// `carbon session wait`: until the session's turn ends, a card blocks it, or the timeout.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitSession {
    pub session_id: String,
    pub timeout_secs: u64,
}

pub const WAIT_DEFAULT_SECS: u64 = 60;
pub const WAIT_MAX_SECS: u64 = 600;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptPage {
    pub session_id: String,
    pub title: String,
    pub status: String,
    pub items: Vec<TranscriptItem>,
    /// Pass back as `after` for the next page. Present even on the last page,
    /// so a later read returns only what was logged since.
    pub next_position: u64,
    pub has_more: bool,
}

/// One message or, with `activity`, one tool call, tool result or turn end.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptItem {
    /// The event's line in the session's log, counted from 1. Never reused.
    pub position: u64,
    /// `user`, `assistant`, `tool_call`, `tool_result`, `turn_end` or `error`.
    pub kind: String,
    pub ts: String,
    pub text: String,
    pub truncated: bool,
    /// The session that relayed a `user` message, when one did.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool: Option<String>,
    /// Joins a `tool_result` to its `tool_call`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub is_error: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionWaited {
    pub session_id: String,
    /// `idle`, `in_progress` or `completed`, as `carbon session ls` reports it.
    pub status: String,
    /// The turn was still running when the timeout came. It keeps running.
    pub timed_out: bool,
    /// Cards waiting on a person; the turn cannot end until one is answered.
    pub questions: Vec<serde_json::Value>,
    /// How the newest turn ended: `success`, `error` or `interrupted`. `None`
    /// before the first turn ends.
    pub last_turn: Option<String>,
    /// The log's length now, for `carbon session read --after`.
    pub position: u64,
}

/// Tagged rather than an `ok` boolean beside a bag of optional payloads: the
/// three answers carry disjoint fields, and a struct that can hold all of them
/// at once can also hold none of them.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Response {
    Discovery { data: DiscoveryData },
    /// `{ state, logPath, tail }`, `state` being `none` for a session with no
    /// setup, or `running`, `done` or `failed`.
    WorktreeSetup { data: serde_json::Value },
    Recovery { value: serde_json::Value },
    /// `{ "questions": [...] }` for `list`; the card answered for `answer`.
    Questions { data: serde_json::Value },
    /// One automation for a verb that names one, `{ "automations": [...] }` for `list`.
    Automation { data: serde_json::Value },
    Task { task: TaskSummary },
    Transcript { page: TranscriptPage },
    Waited { wait: SessionWaited },
    Delivery {
        delivery: DeliverySummary,
    },
    /// Only an explicit miss permits a forwarding server to prepare a new operation.
    ReceiptMissing,
    /// Only keyed callers receive this wrapper; the stored inner response never changes.
    Recorded {
        receipt: OperationReceipt,
        response: Box<Response>,
    },
    /// The operation may have reached a harness and must not be resubmitted automatically.
    Uncertain {
        receipt: OperationReceipt,
        message: String,
    },
    Created {
        session: SessionSummary,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        configuration: Option<EffectiveConfiguration>,
        /// What `from` resolved to, echoed back because the caller asked with a
        /// string and the answer is a branch: `--from <session-id>` names a
        /// session, and only the app can say which branch that session's work
        /// is on. `None` for an ordinary create, which starts where the harness
        /// would have started it anyway.
        ///
        /// Not a compatibility signal. It was one before [`PROTOCOL_VERSION`]
        /// was bumped for `from` — its absence stood in for "this app is too
        /// old to honour the flag" — and the bump is what made that job
        /// unreachable: such an app now refuses the envelope before it ever
        /// reads the request.
        #[serde(default)]
        base_ref: Option<String>,
    },
    Listed {
        sessions: Vec<SessionSummary>,
    },
    /// A draft written, or one taken off the list — the answer to
    /// `CreateDraft` and `RemoveDraft` alike.
    Draft {
        draft: DraftSummary,
    },
    Drafts {
        drafts: Vec<DraftSummary>,
    },
    Canvas { data: serde_json::Value },
    Pages {
        data: serde_json::Value,
    },
    Secret {
        data: serde_json::Value,
    },
    /// A saved video and whether this save made it, as the app's own
    /// `SavedVideo` spells them.
    Video {
        data: serde_json::Value,
    },
    /// What Carbon Board answered, as Board's own JSON documents spell it.
    Board {
        data: serde_json::Value,
    },
    /// `{ "watches": [...] }` for every `carbon pr` verb, plus `text` for the
    /// agent to read.
    Pr {
        text: String,
        data: serde_json::Value,
    },
    /// Every issue the session carries *after* the change, so the caller sees
    /// the result rather than a diff it has to apply to what it believed.
    Linked {
        issues: Vec<IssueLink>,
    },
    /// `queued` when the target had a turn in flight, so the prompt is held
    /// until it reaches a boundary rather than being dropped or interrupting.
    Sent {
        queued: bool,
    },
    /// What a browser action answers: `output` as text for the agent to
    /// read, `data` the same answer for `--json`.
    Browser {
        output: String,
        data: serde_json::Value,
    },
    /// The session's live links after the change, whichever verb asked.
    Shared {
        shares: Vec<SharedPort>,
    },
    /// The session a verb acted on, as it stands after.
    Session {
        session: SessionSummary,
    },
    /// The server a verb acted on, as it stands after — or as it stood, for
    /// one taken off the list.
    Server {
        server: ServerSummary,
    },
    Servers {
        servers: Vec<ServerSummary>,
    },
    /// Remote access as it stands after the switch. The address arrives in
    /// [`TUNNEL_URL_FILE`] once the relay has it, which a first start can
    /// take a minute over.
    RemoteAccess {
        on: bool,
    },
    /// A Linear issue after a comment or a status change.
    ///
    /// `state` is the workflow status. This enum's tag is already `status`,
    /// so the field cannot take that name — serde would refuse the line.
    Issue {
        identifier: String,
        title: String,
        url: String,
        state: String,
        commented: bool,
    },
    Error {
        message: String,
    },
}

impl Response {
    pub fn error(message: impl Into<String>) -> Self {
        Self::Error {
            message: message.into(),
        }
    }
}

/// What the CLI is told about a session. A deliberate subset of the app's own
/// `SessionIndexItem`: that type carries ts-rs derives and the app's model and
/// permission enums, none of which the CLI has any use for, and every field
/// named here is one the server has to keep answering.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub session_id: String,
    pub title: String,
    /// Where the agent runs — the worktree for a worktree session, so this is
    /// the directory a reader would `cd` into.
    pub cwd: String,
    pub project_path: String,
    pub branch: Option<String>,
    pub worktree_name: Option<String>,
    /// `idle`, `in_progress` or `completed`, as the app's own index spells them.
    pub status: String,
    pub modified: String,
    /// Which session created this one, so a caller can answer "who spawned
    /// that" without reading the app's own index. Absent for a session started
    /// from the composer or from a terminal, and for one since detached.
    #[serde(default)]
    pub parent_session_id: Option<String>,
    /// Out of the sidebar, in its parent's crew alone. Absent from an app that
    /// predates the flag, which reads as `false` — the truth there.
    #[serde(default)]
    pub hidden: bool,
    /// The machine the session runs on, where that is not the one answering.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
}

/// One issue a session is tagged with, as the CLI prints it.
///
/// A deliberate subset of the app's own `IssueRef`, for [`SessionSummary`]'s
/// reason: that type carries ts-rs derives and a tracker enum, neither of which
/// this side has any use for.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssueLink {
    pub identifier: String,
    pub title: String,
    pub url: String,
}

/// Where to reach the app: `CARBON_ENDPOINT` if set, else the socket under the
/// app's own directory.
///
/// The env var is what lets this survive the app moving to a server — a cloud
/// build hands the child an HTTPS URL instead, and nothing above this function
/// knows the difference.
pub fn endpoint() -> Option<String> {
    if let Ok(value) = std::env::var("CARBON_ENDPOINT") {
        if !value.is_empty() {
            return Some(value);
        }
    }

    if let Some(home) = std::env::var_os("CARBON_HOME").filter(|h| !h.is_empty()) {
        return endpoint_in(std::path::Path::new(&home), SOCKET_NAME)
            .map(|p| p.to_string_lossy().into_owned());
    }

    Some(socket_path(false)?.to_string_lossy().into_owned())
}

/// The socket one build of the app listens on, `~/.carbon/carbon.sock` by default.
/// Resolved through `std::env::home_dir`, the same call the app's own
/// `get_home_app_dir` makes when it creates the directory this sits in.
///
/// The CLI never asks for the dev one: `carbon` typed in a terminal means the app
/// the reader installed, and a dev app hands its own children `CARBON_ENDPOINT`
/// rather than leaving them to guess which build spawned them.
pub fn socket_path(dev: bool) -> Option<PathBuf> {
    let name = if dev { SOCKET_NAME_DEV } else { SOCKET_NAME };
    endpoint_in(&std::env::home_dir()?.join(".carbon"), name)
}

/// The local IPC endpoint for one data directory, shared by the app and installed CLI.
pub fn endpoint_in(home: &std::path::Path, name: &str) -> Option<PathBuf> {
    #[cfg(unix)]
    { Some(home.join(name)) }
    #[cfg(windows)]
    { windows::pipe_path(home, name).ok() }
}

/// One request or response as it goes on the wire. Newline-delimited JSON, the
/// same framing the harness pipe uses, so no second convention enters either
/// codebase.
pub fn encode_line<T: Serialize>(value: &T) -> serde_json::Result<String> {
    let mut line = serde_json::to_string(value)?;
    line.push('\n');
    Ok(line)
}

/// An agent CLI as `carbon setup` installs it. Not wire, but this is the one
/// crate both sides compile, and the app's `Harness::install_command` and
/// `login_command` are pinned to it by a test there.
pub struct Agent {
    /// `Harness::wire_name`, and what `carbon setup --install` takes.
    pub id: &'static str,
    pub name: &'static str,
    pub bin: &'static str,
    pub unix_install: &'static str,
    pub windows_installer: Option<&'static str>,
    pub login: &'static str,
}

impl Agent {
    /// The command to show on the machine that runs this agent.
    pub fn install_command(&self) -> String {
        if cfg!(windows) {
            self.windows_installer
                .map(|url| {
                    if self.id == "vibe" {
                        format!(r#"if (!(Get-Command uv.exe -ErrorAction SilentlyContinue)) {{ irm {url} | iex; $env:PATH = "$env:USERPROFILE\.local\bin;$env:PATH" }}; uv.exe tool install --python 3.14 mistral-vibe"#)
                    } else {
                        format!("irm {url} | iex")
                    }
                })
                .unwrap_or_default()
        } else {
            self.unix_install.to_owned()
        }
    }
}

pub const AGENTS: [Agent; 6] = [
    Agent {
        id: "claude_code",
        name: "Claude Code",
        bin: "claude",
        unix_install: "curl -fsSL https://claude.ai/install.sh | bash",
        windows_installer: Some("https://claude.ai/install.ps1"),
        login: "claude auth login",
    },
    Agent {
        id: "codex",
        name: "Codex",
        bin: "codex",
        unix_install: "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        windows_installer: Some("https://chatgpt.com/codex/install.ps1"),
        login: "codex login",
    },
    Agent {
        id: "pi",
        name: "pi",
        bin: "pi",
        unix_install: "curl -fsSL https://pi.dev/install.sh | sh",
        windows_installer: Some("https://pi.dev/install.ps1"),
        login: "pi",
    },
    Agent {
        id: "fx",
        name: "fx",
        bin: "fx",
        unix_install: "curl -fsSL https://fx.sh/setup.sh | bash",
        windows_installer: None,
        login: "fx login",
    },
    Agent {
        id: "vibe",
        name: "Mistral Vibe",
        bin: "vibe-acp",
        unix_install: "curl -fsSL https://mistral.ai/vibe/install.sh | bash",
        windows_installer: Some("https://astral.sh/uv/install.ps1"),
        login: "vibe-acp --setup",
    },
    Agent {
        id: "grok",
        name: "Grok Build",
        bin: "grok",
        unix_install: "curl -fsSL https://x.ai/cli/install.sh | bash",
        windows_installer: Some("https://x.ai/cli/install.ps1"),
        login: "grok login",
    },
];

/// The port `carbon-serve` listens on unless told otherwise.
pub const SERVE_PORT: u16 = 7317;

/// The file in the Carbon directory holding the server's Remote access
/// address while it is on: what an SSH login reads, and the one origin the
/// server lets through besides its own.
pub const TUNNEL_URL_FILE: &str = "tunnel-url";

/// What a pairing QR encodes, for the phone to add this server by: the
/// address, the token and a name, as `carbon://connect?…`. The iOS app
/// registers the scheme, so the system Camera opens it too.
pub fn pair_link(url: &str, token: &str, name: &str) -> String {
    let url = url.replacen("https://", "wss://", 1);
    format!(
        "carbon://connect?url={}&token={}&name={}",
        encode(&url),
        encode(token),
        encode(name)
    )
}

/// The name a pairing link offers the phone: a Mac's own name from Sharing,
/// else the host name. Spawns, so keep it off an async runtime's threads.
pub fn machine_name() -> String {
    let (cmd, args): (&str, &[&str]) = if cfg!(target_os = "macos") {
        ("scutil", &["--get", "ComputerName"])
    } else {
        ("hostname", &[])
    };
    std::process::Command::new(cmd)
        .args(args)
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Carbon server".into())
}

/// Percent-encodes everything but RFC 3986's unreserved set.
fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// How each package manager installs git, the first one found winning. The
/// app shows the same line to copy where `carbon setup` would print it, so the
/// two are one table.
pub const GIT_INSTALLS: [(&str, &str); 6] = [
    ("apt-get", "apt-get update && apt-get install -y git"),
    ("dnf", "dnf install -y git"),
    ("yum", "yum install -y git"),
    ("apk", "apk add git"),
    ("pacman", "pacman -S --noconfirm git"),
    ("zypper", "zypper install -y git"),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pair_link_encodes_every_part() {
        assert_eq!(
            pair_link("https://a.example.com", "ab12", "Yogesh's Mac"),
            "carbon://connect?url=wss%3A%2F%2Fa.example.com&token=ab12&name=Yogesh%27s%20Mac"
        );
    }

    /// Deliberately a v1 line, and that is half the point: an envelope from a
    /// version we no longer speak still has to *parse*, or the app answers
    /// "could not parse the request" where it should be answering "run
    /// `carbon update`". The version check is a layer above this, not a way in.
    #[test]
    fn absent_optionals_parse_as_none() {
        let envelope: Envelope =
            serde_json::from_str(r#"{"v":1,"cmd":"create_session","prompt":"hi"}"#).unwrap();
        assert_ne!(envelope.v, PROTOCOL_VERSION, "this line is the old shape");

        let Request::CreateSession(create) = envelope.request else {
            panic!("wrong variant");
        };
        assert_eq!(create.project_path, None);
        assert_eq!(create.parent_session_id, None);
        assert_eq!(create.model, None);
        assert_eq!(create.effort, None);
        assert_eq!(create.harness, None);
        assert_eq!(create.base, None);
        assert_eq!(create.title, None);
    }

    /// A v9 CLI still names the base `from`, and an app that read it as
    /// nothing would start that session at `origin/<default>` unremarked.
    #[test]
    fn from_still_reads_as_base() {
        let envelope: Envelope =
            serde_json::from_str(r#"{"v":6,"cmd":"create_session","prompt":"hi","from":"main"}"#)
                .unwrap();
        let Request::CreateSession(create) = envelope.request else {
            panic!("wrong variant")
        };
        assert_eq!(create.base.as_deref(), Some("main"));
    }

    /// Everything an app 0.26.0 (v6) could parse goes out as v6, so a stable
    /// app answers it; drafts go out as v7 and are refused there by version.
    /// And the constant is the newest any request needs — a bump that raises
    /// it and stamps nothing with it would ship a version nobody sends.
    #[test]
    fn each_request_stamps_the_oldest_version_that_carries_it() {
        let browser = BrowserRequest {
            session_id: "s".into(),
            action: BrowserAction::Back,
        };
        let old = [
            Request::CreateSession(Default::default()),
            Request::ListSessions(Default::default()),
            Request::SendMessage(Default::default()),
            Request::LinkIssues(Default::default()),
            Request::Browser(browser),
        ];
        let drafts = [
            Request::CreateDraft(Default::default()),
            Request::ListDrafts(Default::default()),
            Request::RemoveDraft(Default::default()),
            Request::StartDraft(Default::default()),
        ];

        for request in &old {
            assert_eq!(Envelope::new(request.clone()).v, 6, "{request:?}");
        }
        assert_eq!(Envelope::new(Request::Automation(AutomationRequest::List)).v, 30);
        for request in &drafts {
            assert_eq!(Envelope::new(request.clone()).v, 7, "{request:?}");
        }
        let share = Request::Share(ShareRequest {
            session_id: "s".into(),
            action: ShareAction::List,
        });
        assert_eq!(Envelope::new(share.clone()).v, 8);
        let servers = [
            Request::AddServer(Default::default()),
            Request::ListServers,
            Request::RemoveServer(Default::default()),
            Request::RenameServer(Default::default()),
            Request::SetServerOn(Default::default()),
        ];
        for request in &servers {
            assert_eq!(Envelope::new(request.clone()).v, 9, "{request:?}");
        }
        let based = [
            Request::CreateSession(CreateSession {
                base: Some("main".into()),
                ..Default::default()
            }),
            Request::CreateDraft(CreateDraft {
                base: Some("main".into()),
                ..Default::default()
            }),
        ];
        let sessions = [
            Request::RenameSession(Default::default()),
            Request::StopSession(Default::default()),
            Request::SettleSession(Default::default()),
            Request::SetAside(Default::default()),
            Request::ListShares(Default::default()),
        ];
        for request in based.iter().chain(&sessions) {
            assert_eq!(Envelope::new(request.clone()).v, 10, "{request:?}");
        }
        let remote = Request::SetRemoteAccess(Default::default());
        assert_eq!(Envelope::new(remote.clone()).v, 11);
        let elsewhere = Request::OnMachine(OnMachine {
            machine: "vps".into(),
            request: Box::new(Request::ListSessions(Default::default())),
        });
        assert_eq!(Envelope::new(elsewhere.clone()).v, 12);
        let write = Request::WriteIssue(WriteIssue {
            identifier: "FOR-140".into(),
            comment: Some("Merged".into()),
            ..Default::default()
        });
        assert_eq!(Envelope::new(write.clone()).v, 13);
        // A listing wrapped for another machine is still v12. A write wrapped
        // the same way has to say 13, or the far app parses the wrapper and
        // then reports that the line could not be parsed.
        let written_there = Request::OnMachine(OnMachine {
            machine: "vps".into(),
            request: Box::new(write.clone()),
        });
        assert_eq!(Envelope::new(written_there).v, 13);
        let pages = Request::Pages(PageRequest::Read { id: "page".into() });
        assert_eq!(Envelope::new(pages.clone()).v, 14);
        let patch = Envelope::new(Request::Pages(PageRequest::Patch {
            id: "page".into(), revision: 42, old_text: "old\ntext".into(), new_text: "new\ntext".into(),
        }));
        let decoded: Envelope = serde_json::from_str(&encode_line(&patch).unwrap()).unwrap();
        assert!(matches!(decoded.request, Request::Pages(PageRequest::Patch { revision: 42, old_text, .. }) if old_text == "old\ntext"));
        let page_elsewhere = Request::OnMachine(OnMachine {
            machine: "vps".into(), request: Box::new(pages.clone()),
        });
        assert_eq!(Envelope::new(page_elsewhere).v, 14);
        let secret = Request::Secret(SecretRequest::Status {
            session_id: "s".into(), id: "secret".into(),
        });
        assert_eq!(Envelope::new(secret.clone()).v, 15);
        let secret_elsewhere = Request::OnMachine(OnMachine {
            machine: "vps".into(), request: Box::new(secret.clone()),
        });
        let encoded = encode_line(&Envelope::new(secret_elsewhere)).unwrap();
        let decoded: Envelope = serde_json::from_str(&encoded).unwrap();
        assert_eq!(decoded.v, 15);
        assert!(matches!(decoded.request, Request::OnMachine(on)
            if matches!(*on.request, Request::Secret(SecretRequest::Status { .. }))));
        let keyed = [
            Request::CreateSession(CreateSession { request_id: Some("create-1".into()), ..Default::default() }),
            Request::SendMessage(SendMessage { request_id: Some("send-1".into()), ..Default::default() }),
        ];
        for request in &keyed {
            assert_eq!(request.version(), 16);
            let forwarded = Request::OnMachine(OnMachine { machine: "vps".into(), request: Box::new(request.clone()) });
            assert_eq!(forwarded.version(), 16);
            let wire = encode_line(&Envelope::new(forwarded)).unwrap();
            let decoded: Envelope = serde_json::from_str(&wire).unwrap();
            assert_eq!(decoded.v, 16);
            assert!(wire.contains("requestId"));
            let probe = Envelope::new(Request::LookupReceipt(ReceiptLookup { request: Box::new(request.clone()) }));
            assert_eq!(probe.v, 16);
            let wire = encode_line(&probe).unwrap();
            let decoded: Envelope = serde_json::from_str(&wire).unwrap();
            assert!(matches!(decoded.request, Request::LookupReceipt(ReceiptLookup { request }) if matches!(*request, Request::CreateSession(_) | Request::SendMessage(_))));
            assert!(wire.contains("lookup_receipt"));
        }
        let canvas = canvas::CanvasRequest { session_id: None, viewport: None, board_size: None, board_font: None, project: ".".into(), folder: String::new(), canvas: None, revision: None, command: canvas::CanvasCommand::Read };
        assert_eq!(Request::Canvas(canvas.clone()).version(), 23);
        let fonts = |used| Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Fonts { families: if used { vec![] } else { vec!["serif".into()] }, used },
            ..canvas.clone()
        });
        let lookup = fonts(false);
        assert_eq!(lookup.version(), 29);
        assert_eq!(fonts(true).version(), 29);
        let styles = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Styles { ids: vec!["layer".into()] }, ..canvas.clone()
        });
        assert_eq!(styles.version(), 29);
        let figma = [canvas::CanvasCommand::ConnectFigma, canvas::CanvasCommand::ImportFigma {
            page: "page".into(), url: "https://www.figma.com/design/file?node-id=1-2".into(),
        }].map(|command| Request::Canvas(canvas::CanvasRequest { command, ..canvas.clone() }));
        for request in &figma {
            assert_eq!(request.version(), 29);
        }
        let preview = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Preview { session: Some("agent".into()), action: canvas::PreviewAction::Save },
            ..canvas.clone()
        });
        assert_eq!(preview.version(), 24);
        let svg = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::ExportSvg(canvas::ExportSvg { id: "layer".into(), out: None }),
            ..canvas.clone()
        });
        assert_eq!(svg.version(), 25);
        let measure = Request::Canvas(canvas::CanvasRequest { command: canvas::CanvasCommand::Layer(canvas::LayerAction::Measure { id: "layer".into() }), ..canvas.clone() });
        assert_eq!(measure.version(), 26);
        let react = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Preview {
                session: None,
                action: canvas::PreviewAction::Layer(canvas::LayerAction::Code { id: "layer".into(), code: Some("x".into()), file: None, stdin: None }),
            },
            ..canvas.clone()
        });
        assert_eq!(react.version(), 27);
        let generate = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Generate { prompt: "forest".into(), accept_plan_usage: true, layer: None, fill: None },
            ..canvas.clone()
        });
        assert_eq!(generate.version(), 28);
        let duplicate = canvas::LayerAction::Duplicate {
            id: "row".into(), count: 1, parent: None, x: None, y: None, offset: None,
        };
        let saved_duplicate = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Layer(duplicate.clone()), ..canvas.clone()
        });
        assert_eq!(saved_duplicate.version(), 29);
        let preview_duplicate = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Preview { session: None, action: canvas::PreviewAction::Layer(duplicate) },
            ..canvas.clone()
        });
        assert_eq!(preview_duplicate.version(), 29);
        let info = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Layer(canvas::LayerAction::Info { id: "layer".into() }),
            ..canvas.clone()
        });
        assert_eq!(info.version(), 29);
        for (parent, version) in [(None, 23), (Some("parent".into()), 29)] {
            let list = Request::Canvas(canvas::CanvasRequest {
                command: canvas::CanvasCommand::Layer(canvas::LayerAction::List { parent, page: None }),
                ..canvas.clone()
            });
            assert_eq!(list.version(), version);
        }
        let page_list = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Page(canvas::PageAction::List),
            ..canvas.clone()
        });
        assert_eq!(page_list.version(), 23);
        let page_icon = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Page(canvas::PageAction::Icon { id: "page".into(), icon: "flag".into() }),
            ..canvas.clone()
        });
        assert_eq!(page_icon.version(), 29);
        let style = |property: &str, value: &str| canvas::LayerAction::Style {
            id: "layer".into(), property: property.into(), value: Some(value.into()), pairs: vec![],
        };
        let version = |command| Request::Canvas(canvas::CanvasRequest { command, ..canvas.clone() });
        let html_of = |markup: &str, replace: Option<&str>| version(canvas::CanvasCommand::Layer(canvas::LayerAction::Html {
            page: Some("page".into()), parent: None, replace: replace.map(str::to_owned), markup: Some(markup.into()), file: None, stdin: None,
        }));
        let html = html_of("<div/>", None);
        assert_eq!(html.version(), 29);
        assert_eq!(html_of("<div style={{width: 1}} />", None).version(), 31);
        let replace = html_of("<div/>", Some("layer"));
        assert_eq!(replace.version(), 31);
        assert_eq!(version(canvas::CanvasCommand::View(canvas::ViewAction::Selection)).version(), 31);
        let rename = version(canvas::CanvasCommand::Rename { name: "Home".into() });
        assert_eq!(rename.version(), 32);
        assert_eq!(version(canvas::CanvasCommand::Layer(style("width", "100px"))).version(), 23);
        assert_eq!(version(canvas::CanvasCommand::Preview { session: None,
            action: canvas::PreviewAction::Layer(style("width=100px", "height=80px")) }).version(), 29);
        let comment_list = |page: Option<&str>, status: Option<&str>| Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Comment(canvas::CommentAction::List {
                page: page.map(str::to_owned),
                status: status.map(str::to_owned),
            }),
            ..canvas.clone()
        });
        let threads = comment_list(None, None);
        assert_eq!(threads.version(), 29);
        assert_eq!(comment_list(Some("page"), Some("resolved")).version(), 29);
        assert_eq!(comment_list(Some("page"), None).version(), 23);
        let screenshot = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Screenshot { id: "frame".into(), scale: 2, out: None },
            ..canvas.clone()
        });
        assert_eq!(screenshot.version(), 29);
        for command in [
            canvas::CanvasCommand::Preview {
                session: None,
                action: canvas::PreviewAction::Screenshot { id: "frame".into(), scale: 1, out: None },
            },
            canvas::CanvasCommand::Export {
                layers: vec![], page: Some("page".into()), format: "pdf".into(), scale: 1.0, out: String::new(),
            },
        ] {
            assert_eq!(Request::Canvas(canvas::CanvasRequest { command, ..canvas.clone() }).version(), 29);
        }
        let persist = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::StoreGenerated { page: "page-1".into(), file: None, image: Some("bytes".into()), layer: None, fill: None },
            ..canvas.clone()
        });
        assert_eq!(persist.version(), 29);
        let vector = Request::Canvas(canvas::CanvasRequest {
            command: canvas::CanvasCommand::Preview {
                session: None,
                action: canvas::PreviewAction::Layer(canvas::LayerAction::Path { id: "layer".into(), d: "M0 0".into() }),
            },
            ..canvas
        });
        assert_eq!(vector.version(), 25);
        let newest = old
            .iter()
            .chain(&drafts)
            .chain([&share])
            .chain(&servers)
            .chain(&sessions)
            .chain([&remote, &elsewhere, &write, &pages, &secret])
            .chain([&Request::Pages(PageRequest::CreateDeck { title: "Deck".into(), markdown: "{}".into(), project_paths: vec![] })])
            .chain(&keyed)
            .chain([&Request::Task(TaskRequest::Status { task_id: "task".into() })])
            .chain([&Request::Recovery(RecoveryRequest::List { session_id: None })])
            .chain([&Request::SendMessage(SendMessage { durable: true, request_id: Some("durable".into()), ..Default::default() })])
            .chain([&preview, &svg, &vector, &measure, &react, &generate, &saved_duplicate, &info, &page_icon, &html, &lookup, &styles, &threads, &screenshot, &persist])
            .chain([&Request::Discover(DiscoveryRequest::Harnesses)])
            .chain([&Request::Automation(AutomationRequest::List)])
            .chain([&replace, &rename])
            .chain([&Request::Video(VideoRequest::Save { path: "/tmp/a.mp4".into(), session_id: None })])
            .chain([&Request::Board(BoardRequest { session_id: None, action: BoardAction::Whoami })])
            .chain([&Request::Board(BoardRequest {
                session_id: None,
                action: BoardAction::Reply { id: "1".into(), text: "Done".into(), attachments: vec!["0195aaaa-stage".into()] },
            })])
            .chain([&Request::Board(BoardRequest { session_id: None, action: BoardAction::ArchiveChannel { channel: "old".into() } })])
            .chain([&Request::SetServerWake(Default::default())])
            .chain([&Request::Task(TaskRequest::Adopt {
                task_id: "task".into(),
                machine: "boat".into(),
                session_id: "parent".into(),
                request_id: None,
            })])
            .chain([&Request::WorktreeSetup(Default::default())])
            .chain([&Request::Pr(PrRequest::List { session_id: "s".into() })])
            .chain([&Request::ReadSession(ReadSession::default()), &Request::WaitSession(WaitSession::default())])
            .chain([&Request::Question(QuestionRequest::List { session_id: "child".into(), from_session_id: None })])
            .chain([&Request::CreateSession(CreateSession { permission_mode: Some("plan".into()), ..Default::default() })])
            .map(Request::version)
            .max();
        assert_eq!(newest, Some(PROTOCOL_VERSION));
        assert!(OLDEST_SPOKEN <= PROTOCOL_VERSION);
    }

    #[test]
    fn an_answer_goes_out_as_v42_keyed_by_position() {
        let answer = Request::Question(QuestionRequest::Answer {
            session_id: "child".into(),
            request_id: "ask".into(),
            answers: vec![QuestionAnswer { question: 1, answer: "Tabs".into() }],
            from_session_id: Some("parent".into()),
        });
        let line: serde_json::Value = serde_json::from_str(&encode_line(&Envelope::new(answer)).unwrap()).unwrap();
        assert_eq!(line["v"], 42);
        assert_eq!(line["cmd"], "question");
        assert_eq!(line["action"], "answer");
        assert_eq!(line["answers"][0], serde_json::json!({"question": 1, "answer": "Tabs"}));
        assert_eq!(line["fromSessionId"], "parent");
        let back: Envelope = serde_json::from_value(line).unwrap();
        assert!(matches!(back.request, Request::Question(QuestionRequest::Answer { answers, .. }) if answers[0].answer == "Tabs"));
    }

    #[test]
    fn a_task_adoption_goes_out_as_v38_with_its_session_and_request() {
        let adopt = Request::Task(TaskRequest::Adopt {
            task_id: "t1".into(),
            machine: "boat".into(),
            session_id: "parent".into(),
            request_id: Some("r1".into()),
        });
        let line: serde_json::Value = serde_json::from_str(&encode_line(&Envelope::new(adopt)).unwrap()).unwrap();
        assert_eq!(
            line,
            serde_json::json!({"v": 38, "cmd": "task", "action": "adopt", "taskId": "t1",
                "machine": "boat", "sessionId": "parent", "requestId": "r1"})
        );
        assert_eq!(Request::Task(TaskRequest::Status { task_id: "t1".into() }).version(), 19);
    }

    #[test]
    fn a_board_post_needs_v35_only_when_it_carries_files() {
        let plain = Request::Board(BoardRequest {
            session_id: None,
            action: BoardAction::Post { channel: "c".into(), text: "t".into(), labels: vec![], attachments: vec![] },
        });
        assert_eq!(plain.version(), 34);
        let line = serde_json::to_value(&plain).unwrap();
        assert_eq!(line["action"], serde_json::json!({ "kind": "post", "channel": "c", "text": "t", "labels": [] }), "a v34 server reads it as before");
        let rich = BoardAction::TaskCreate {
            channel: "c".into(),
            text: "t".into(),
            labels: vec![],
            attachments: vec!["0195aaaa-stage".into()],
        };
        let rich = Request::Board(BoardRequest { session_id: None, action: rich });
        assert_eq!(rich.version(), 35);
        let line = serde_json::to_string(&rich).unwrap();
        assert!(line.contains(r#""attachments":["0195aaaa-stage"]"#), "{line}");
        let back: Request = serde_json::from_str(&line).unwrap();
        assert!(matches!(back, Request::Board(BoardRequest { action: BoardAction::TaskCreate { attachments, .. }, .. }) if attachments == ["0195aaaa-stage"]));
        let chunk = BoardAction::Stage { stage: None, name: "shot.png".into(), offset: 0, data: "iVBO".into(), complete: true };
        assert_eq!(Request::Board(BoardRequest { session_id: None, action: chunk }).version(), 35);
        assert_eq!(Request::Board(BoardRequest { session_id: None, action: BoardAction::Scope }).version(), 35);
    }

    /// An old app would save the machine and drop the command, answering
    /// success; only an add carrying one says 37.
    #[test]
    fn a_wake_command_needs_v37() {
        assert_eq!(Request::AddServer(Default::default()).version(), 9);
        let add = Request::AddServer(AddServer { name: "boat".into(), address: "wss://b".into(), wake: Some("boat resume bx".into()), ..Default::default() });
        assert_eq!(add.version(), 37);
        let clear = Request::SetServerWake(SetServerWake { server: ServerRef { name: "boat".into() }, wake: None });
        assert_eq!(clear.version(), 37);
        let forwarded = Request::OnMachine(OnMachine { machine: "vps".into(), request: Box::new(clear.clone()) });
        assert_eq!(forwarded.version(), 37);

        // Flat, like `remove_server`: the name beside the command.
        let line = serde_json::to_value(&clear).unwrap();
        assert_eq!(line, serde_json::json!({ "cmd": "set_server_wake", "name": "boat", "wake": null }));
        let set: Request = serde_json::from_str(r#"{"cmd":"set_server_wake","name":"boat","wake":"boat resume bx"}"#).unwrap();
        assert!(matches!(set, Request::SetServerWake(SetServerWake { server, wake: Some(w) }) if server.name == "boat" && w == "boat resume bx"));
        let bare: Request = serde_json::from_str(r#"{"cmd":"set_server_wake","name":"boat"}"#).unwrap();
        assert!(matches!(bare, Request::SetServerWake(SetServerWake { wake: None, .. })));

        // A v36 add carries no key at all, and a summary from an older app parses.
        assert!(!serde_json::to_string(&Request::AddServer(Default::default())).unwrap().contains("wake"));
        let old: ServerSummary = serde_json::from_str(r#"{"id":"a","name":"b","address":"c","status":"connected"}"#).unwrap();
        assert_eq!(old.wake, None);
    }

    #[test]
    fn channel_lifecycle_needs_v36() {
        for action in [
            BoardAction::Channels { archived: true },
            BoardAction::ArchiveChannel { channel: "old".into() },
            BoardAction::RestoreChannel { channel: "old".into() },
            BoardAction::DeleteChannel { channel: "old".into() },
        ] {
            let request = Request::Board(BoardRequest { session_id: None, action });
            assert_eq!(request.version(), 36);
            let line = serde_json::to_string(&request).unwrap();
            assert!(matches!(serde_json::from_str::<Request>(&line).unwrap(), Request::Board(_)), "{line}");
        }
        let line = serde_json::to_value(Request::Board(BoardRequest { session_id: None, action: BoardAction::DeleteChannel { channel: "old".into() } })).unwrap();
        assert_eq!(line["action"], serde_json::json!({ "kind": "delete_channel", "channel": "old" }));
    }

    #[test]
    fn canvas_html_requires_v31_for_jsx_and_large_markup_on_both_routes() {
        use canvas::{CanvasCommand, CanvasRequest, LayerAction, PreviewAction};

        let at_limit = format!("<p>{}</p>", "x".repeat((512 << 10) - 7));
        let over_limit = format!("<p>{}</p>", "é".repeat(256 << 10));
        for (markup, version) in [
            ("<p> {\"Inbox\"}</p>", 31),
            ("<p>\n\t{\"Inbox\"}</p>", 31),
            ("<p id={\"title\"}>Inbox</p>", 31),
            ("export default function App() { return <p>Inbox</p>; }", 31),
            ("<p>Inbox</p>", 29),
            (&at_limit, 29),
            (&over_limit, 31),
        ] {
            let action = LayerAction::Html {
                page: Some("page".into()), parent: None, markup: Some(markup.into()),
                replace: None, file: None, stdin: None,
            };
            for command in [
                CanvasCommand::Layer(action.clone()),
                CanvasCommand::Preview { session: None, action: PreviewAction::Layer(action) },
            ] {
                let request = Request::Canvas(CanvasRequest {
                    session_id: None, project: ".".into(), folder: String::new(), canvas: Some("demo".into()),
                    revision: None, viewport: None, board_size: None, board_font: None, command,
                });
                assert_eq!(Envelope::new(request).v, version);
            }
        }
    }

    #[test]
    fn styled_text_requires_its_protocol_on_every_route() {
        use canvas::{CanvasCommand, CanvasRequest, LayerAction, PreviewAction};
        let id = String::from("layer");
        let text = |runs| LayerAction::Text { id: id.clone(), text: "Hello".into(), runs };
        for (action, floor, preview_floor) in [
            (text(None), 23, 24),
            (LayerAction::StyledText { id: id.clone(), text: "Hello".into(), runs: "[]".into() }, 29, 29),
            (text(Some("[]".into())), 29, 29),
            (LayerAction::TextRange { id: id.clone(), start: 0, end: 5, style: "{}".into() }, 29, 29),
            (LayerAction::Info { id: id.clone() }, 29, 29),
        ] {
            for (command, version) in [
                (CanvasCommand::Layer(action.clone()), floor),
                (CanvasCommand::Preview { session: None, action: PreviewAction::Layer(action) }, preview_floor),
            ] {
                let local = Request::Canvas(CanvasRequest {
                    session_id: None, project: ".".into(), folder: String::new(), canvas: Some("demo".into()),
                    revision: None, viewport: None, board_size: None, board_font: None, command,
                });
                let remote = Request::OnMachine(OnMachine { machine: "vps".into(), request: Box::new(local.clone()) });
                assert_eq!(Envelope::new(local).v, version);
                assert_eq!(Envelope::new(remote).v, version);
            }
        }
    }

    /// A unit variant inside a flattened, internally tagged enum: the one shape
    /// no other request exercises.
    #[test]
    fn list_servers_round_trips() {
        let line = encode_line(&Envelope::new(Request::ListServers)).unwrap();
        assert_eq!(line.trim(), r#"{"v":9,"cmd":"list_servers"}"#);
        let back: Envelope = serde_json::from_str(&line).unwrap();
        assert!(matches!(back.request, Request::ListServers));
    }

    /// Absent `status` is "leave it", so the field has to be missing rather
    /// than present as null — a null would be a different instruction.
    #[test]
    fn an_issue_write_omits_an_absent_status() {
        let line = encode_line(&Envelope::new(Request::WriteIssue(WriteIssue {
            identifier: "FOR-140".into(),
            comment: Some("Merged".into()),
            status: None,
        })))
        .unwrap();
        assert_eq!(
            line.trim(),
            r#"{"v":13,"cmd":"write_issue","identifier":"FOR-140","comment":"Merged"}"#
        );
        let back: Envelope = serde_json::from_str(&line).unwrap();
        let Request::WriteIssue(write) = back.request else {
            panic!("wrong variant")
        };
        assert_eq!(write.comment.as_deref(), Some("Merged"));
        assert!(write.status.is_none());
    }

    /// The wrapped request nests whole, its own tag and all.
    #[test]
    fn a_request_on_another_machine_round_trips() {
        let send = Request::SendMessage(SendMessage {
            task: None,
            durable: false,
            session_id: "s".into(),
            prompt: "hi".into(),
            from_session_id: None,
            request_id: None,
        });
        let line = encode_line(&Envelope::new(Request::OnMachine(OnMachine {
            machine: "vps".into(),
            request: Box::new(send),
        })))
        .unwrap();
        let back: Envelope = serde_json::from_str(&line).unwrap();
        let Request::OnMachine(on) = back.request else {
            panic!("wrong variant")
        };
        assert_eq!(on.machine, "vps");
        assert!(matches!(*on.request, Request::SendMessage(ref s) if s.prompt == "hi"));
    }

    #[test]
    fn durable_delivery_requests_require_v18_through_machine_forwarding() {
        let reference = DeliveryRef { session_id: "recipient".into(), message_id: "delivery".into() };
        let requests = [
            Request::SendMessage(SendMessage { durable: true, request_id: Some("key".into()), ..Default::default() }),
            Request::DeliveryStatus(reference.clone()),
            Request::CancelDelivery(reference),
        ];
        for request in requests {
            assert_eq!(request.version(), 18);
            let forwarded = Request::OnMachine(OnMachine { machine: "remote".into(), request: Box::new(request) });
            let line = encode_line(&Envelope::new(forwarded)).unwrap();
            let decoded: Envelope = serde_json::from_str(&line).unwrap();
            assert_eq!(decoded.v, 18);
            assert_eq!(encode_line(&decoded).unwrap(), line);
        }
        let legacy = serde_json::to_value(SendMessage::default()).unwrap();
        assert!(legacy.get("durable").is_none());
    }

    #[test]
    fn task_tracking_requires_v19_without_changing_legacy_fingerprints() {
        assert!(serde_json::to_value(CreateSession::default()).unwrap().get("task").is_none());
        assert!(serde_json::to_value(SendMessage::default()).unwrap().get("task").is_none());
        let requests = [
            Request::CreateSession(CreateSession { task: Some(TaskOptions::default()), ..Default::default() }),
            Request::SendMessage(SendMessage { task: Some(TaskOptions { awaited: true }), ..Default::default() }),
            Request::Task(TaskRequest::Wait { task_id: "task".into(), timeout_secs: 1 }),
        ];
        for request in requests {
            assert_eq!(request.version(), 19);
            let wire = encode_line(&Envelope::new(Request::OnMachine(OnMachine { machine: "vps".into(), request: Box::new(request) }))).unwrap();
            let decoded: Envelope = serde_json::from_str(&wire).unwrap();
            assert_eq!(decoded.v, 19);
            assert_eq!(wire, encode_line(&decoded).unwrap());
        }
    }

    #[test]
    fn endpoint_prefers_the_environment() {
        // Serialized against the other env-reading test by running in one
        // process; `set_var` is process-wide.
        let saved_endpoint = std::env::var_os("CARBON_ENDPOINT");
        let saved_home = std::env::var_os("CARBON_HOME");
        std::env::set_var("CARBON_ENDPOINT", "/tmp/custom.sock");
        assert_eq!(endpoint().as_deref(), Some("/tmp/custom.sock"));

        // Empty reads as unset rather than as an address, so an exported-but-
        // blank var falls back instead of failing to connect to "".
        std::env::set_var("CARBON_ENDPOINT", "");
        let home = std::env::temp_dir();
        std::env::set_var("CARBON_HOME", &home);
        assert_eq!(endpoint(), endpoint_in(&home, SOCKET_NAME).map(|p| p.to_string_lossy().into_owned()));

        std::env::remove_var("CARBON_HOME");
        assert_eq!(endpoint(), socket_path(false).map(|p| p.to_string_lossy().into_owned()));

        std::env::remove_var("CARBON_ENDPOINT");
        if let Some(value) = saved_endpoint { std::env::set_var("CARBON_ENDPOINT", value); }
        if let Some(value) = saved_home { std::env::set_var("CARBON_HOME", value); }
    }

    #[test]
    fn a_named_permission_mode_needs_an_app_that_holds_it_to_the_ceiling() {
        let named = CreateSession { permission_mode: Some("plan".into()), ..Default::default() };
        assert_eq!(Request::CreateSession(named).version(), PERMISSION_CEILING);
        assert_eq!(Request::CreateSession(CreateSession::default()).version(), 6);
        // Absent from the line when unset, so a saved retry fingerprint still matches.
        let plain = serde_json::to_value(CreateSession::default()).unwrap();
        assert!(plain.get("permissionMode").is_none());
    }
}
