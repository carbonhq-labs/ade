//! Carbon Board's writes. Each one checks against the folded state, then
//! appends its events in one write while holding the lock, so two writes never
//! decide on the same state. Tasks follow Vercel Board's rules (Apache-2.0, see
//! THIRD-PARTY-LICENSES.md): a claim carries an epoch and a secret, and only
//! that claim, while its lease runs, renews, releases, completes or fails it.
use super::access::{self, Grant, Principal, Token};
use super::blocks;
use super::engine::{checked_text, index_of, map_of, new_labels, now, valid_channel, Answer, BoardError, Caller, Engine, Message, State, ASK_LABEL, DECLINES, NOTE_MAX, TEXT_MAX};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;

pub const LEASE_DEFAULT: u64 = 900;
pub const LEASE_MIN: u64 = 30;
pub const LEASE_MAX: u64 = 3600;
const NEEDS_MAX: usize = 20;
const BATCH_MAX: usize = 100;

type Events = Vec<(String, Value, Option<String>)>;

fn ev(kind: &str, payload: Value) -> (String, Value, Option<String>) {
    (kind.to_owned(), payload, None)
}

#[cfg(test)]
mod attachment_tests {
    use super::*;

    #[test]
    fn a_changed_attachment_is_not_published_or_left_as_a_partial() {
        let board = crate::board::scratch::open();
        let result = board.engine.store_attachment(&board.user(), 20, Some("file.bin"), None, |file| std::io::Write::write_all(file, b"short"));
        assert!(result.is_err());
        assert_eq!(std::fs::read_dir(board.dir.join("attachments")).unwrap().count(), 0);
    }
}

fn note(value: &Value, what: &str, required: bool) -> Answer<Option<String>> {
    match value.as_str() {
        None if required => Err(BoardError::bad(format!("{what}: say why"))),
        None => Ok(None),
        Some(text) if text.trim().is_empty() => Err(BoardError::bad(format!("{what}: it is empty"))),
        Some(text) if super::engine::length(text) > NOTE_MAX => Err(BoardError::bad(format!("{what}: a task's {what} is at most 1,000 characters"))),
        Some(text) => Ok(Some(text.to_owned())),
    }
}

fn lease_of(value: &Value) -> Answer<u64> {
    match value.as_f64() {
        None => Ok(LEASE_DEFAULT),
        Some(s) if s >= LEASE_MIN as f64 && s <= LEASE_MAX as f64 => Ok(s as u64),
        Some(_) => Err(BoardError::bad(format!("lease: a lease is {LEASE_MIN} to {LEASE_MAX} seconds"))),
    }
}

fn until(lease: u64) -> String {
    (chrono::Utc::now() + chrono::Duration::seconds(lease as i64)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn require(state: &State, caller: &Caller, permission: &str, channel: &str) -> Answer<()> {
    if permission != "read" && state.archived(channel) {
        return Err(super::engine::archived_error(channel));
    }
    if state.caller_access(caller).can(permission, channel) {
        Ok(())
    } else {
        Err(BoardError::forbidden(format!("you can't {permission} in {channel}")))
    }
}

/// `text` with its handles settled to actor ids, unless that would push it past the limit.
fn settled(state: &State, owner: &Principal, caller: &Caller, text: &str) -> (String, Vec<Value>) {
    if !text.contains('@') {
        return (text.to_owned(), vec![]);
    }
    let me = caller.actor();
    let mut actors: Vec<(String, String, String)> = state.actors.values().filter(|a| a.id != me.id).map(|a| (a.id.clone(), a.handle.clone(), a.name.clone())).collect();
    actors.push((me.id, me.handle, me.name));
    // The user is on their own board before they first post, so `@<login>` from an
    // Atom on a fresh board still reaches them.
    if !actors.iter().any(|a| a.0 == owner.id) {
        actors.push((owner.id.clone(), owner.handle.clone(), owner.name.clone()));
    }
    let (out, mentions) = super::blocks::settle(text, &actors);
    if utf16_len(&out) > TEXT_MAX && utf16_len(text) <= TEXT_MAX {
        return (text.to_owned(), mentions);
    }
    (out, mentions)
}

/// The rules of an ask card's thread, checked in the write that would append it
/// (#367). A card is posted only by the owner into a channel nobody else reads,
/// and its label is never added to a reply. A secret card's thread takes one
/// reply only, the owner's own decline: the value goes to Carbon's card, so
/// anything else typed there could be it, and is refused before it is written.
fn asked(state: &State, caller: &Caller, channel: &str, re: Option<u64>, labels: &BTreeMap<String, String>, text: &str, attachments: usize) -> Answer<()> {
    if labels.contains_key(ASK_LABEL) {
        if re.is_some() {
            return Err(BoardError::new(400, "reserved_label", format!("{ASK_LABEL} is for a card's root")));
        }
        if !caller.principal.owner {
            return Err(BoardError::forbidden("only the board's owner posts an ask card"));
        }
        if !state.readers(channel).is_empty() {
            return Err(BoardError::new(403, "channel_not_private", format!("{channel} isn't private, so it can't carry an ask card")));
        }
    }
    let Some(root) = re.and_then(|r| state.messages.get(&r)) else { return Ok(()) };
    if root.labels.get(ASK_LABEL).map(String::as_str) != Some("secret") {
        return Ok(());
    }
    let decline = DECLINES.contains(&text.trim().trim_matches(|c: char| matches!(c, '*' | '`' | '_' | '"' | '.' | '!')).to_lowercase().as_str());
    if caller.principal.owner && caller.profile.is_none() && decline && attachments == 0 {
        return Ok(());
    }
    Err(BoardError::new(403, "secret_card", "A secret card takes no replies. Provide it on the card in Carbon, or reply deny to refuse."))
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// What a message's blocks say, checked against their schemas, or the first problem.
fn checked_blocks(engine: &Engine, state: &State, text: &str) -> Answer<()> {
    for block in blocks::find(text) {
        let data = block.data.map_err(|p| BoardError::new(400, "invalid_block", p))?;
        let schema = engine
            .schema_definition(state, &block.name, block.version)
            .ok_or_else(|| BoardError::new(400, "unknown_schema", format!("{}@{} isn't a schema on this board", block.name, block.version)))?;
        blocks::check(&schema, &Value::Object(data), "").map_err(|p| BoardError::new(400, "invalid_block", format!("{}@{}: {p}", block.name, block.version)))?;
    }
    Ok(())
}

impl Engine {
    /// The attachments a post names, each one the caller may use: one it uploaded, or one
    /// on a message it reads. Otherwise a file posted in a private channel could be posted
    /// again where someone else reads it, by anyone who learned its id.
    fn attachments(&self, state: &State, caller: &Caller, ids: &Value) -> Answer<Vec<Value>> {
        let ids = ids.as_array().cloned().unwrap_or_default();
        if ids.len() > super::engine::ATTACHMENTS_PER_MESSAGE {
            return Err(BoardError::bad(format!("attachments: at most {}", super::engine::ATTACHMENTS_PER_MESSAGE)));
        }
        let access = state.caller_access(caller);
        ids.iter()
            .map(|id| {
                let id = id.as_str().unwrap_or_default();
                let missing = || BoardError::not_found("attachment_not_found", format!("no attachment {id}"));
                let mut meta = self.attachment_meta(id).ok_or_else(missing)?;
                let uploaded = meta["by"].as_str() == Some(caller.principal.id.as_str());
                let holds = |m: &&super::engine::Message| m.attachments.iter().any(|a| a["id"] == id);
                // The download's rule, or a file in an ask thread could be re-posted where its reader sees it.
                let readable = uploaded
                    || state.messages.values().filter(holds).any(|m| state.sees(caller, m))
                    || (access.reads_all() && !state.messages.values().filter(holds).any(|m| state.owner_only(m)));
                if !readable {
                    return Err(missing());
                }
                // Who uploaded it is the board's own business, never the message's.
                if let Some(meta) = meta.as_object_mut() {
                    meta.remove("by");
                }
                Ok(meta)
            })
            .collect()
    }

    /// The `message.posted` a new thread or reply appends, checked, its handles
    /// settled into mentions, and what became of each handle.
    fn posting(&self, state: &State, caller: &Caller, body: &Value) -> Answer<(String, Value, Vec<Value>)> {
        let text = body["text"].as_str().unwrap_or_default();
        let attachments = self.attachments(state, caller, &body["attachments"])?;
        checked_text(text, attachments.len())?;
        let labels = new_labels(&body["labels"])?;
        let (channel, re, reply_to, thread) = match (body["channel"].as_str(), body["re"].as_str()) {
            (Some(channel), None) => {
                if !valid_channel(channel) {
                    return Err(BoardError::bad("channel: invalid channel path"));
                }
                if body.get("after").is_some_and(|a| !a.is_null()) {
                    return Err(BoardError::new(400, "invalid_after", "`after` is for replies"));
                }
                (channel.to_owned(), None, None, None)
            }
            (None, Some(re)) => {
                let named = self.readable(state, caller, re)?;
                let root = state.messages.get(&named.root()).unwrap_or(named);
                if let Some(after) = body["after"].as_str() {
                    let after = index_of(after).filter(|a| state.messages.get(a).is_some_and(|m| m.root() == root.id));
                    let after = after.ok_or_else(|| BoardError::new(400, "invalid_after", format!("after names no message in #{}'s thread", root.id)))?;
                    if let Some(newer) = state.replies_of(root.id).into_iter().find(|m| m.id > after) {
                        return Err(BoardError::conflict("newer_message", format!("#{} came after #{after}", newer.id)));
                    }
                }
                let reply_to = (named.id != root.id).then_some(named.id);
                (root.channel.clone(), Some(root.id), reply_to, Some(root.thread.clone()))
            }
            _ => return Err(BoardError::bad("a post needs `channel`; a reply needs `re`")),
        };
        require(state, caller, "post", &channel)?;
        if re.and_then(|id| state.messages.get(&id)).is_some_and(|root| root.settled) {
            return Err(BoardError::conflict("thread_settled", "Unsettle this thread before replying."));
        }
        if !labels.is_empty() {
            require(state, caller, "label", &channel)?;
        }
        asked(state, caller, &channel, re, &labels, text, attachments.len())?;
        checked_blocks(self, state, text)?;
        let (text, mentions) = settled(state, &self.owner, caller, text);
        let payload = json!({
            "channel": channel,
            "text": text,
            "re": re,
            "replyTo": reply_to,
            // A root's thread key is its own index, filled in once it has one.
            "thread": thread,
            "labels": labels,
            "noSync": body["noSync"].as_bool().unwrap_or(false),
            "by": caller.author(),
            "origin": null,
            "from": null,
            "attachments": attachments,
        });
        Ok((channel, payload, mentions))
    }

    /// A new thread or a reply. A client ID makes a retry answer the post that landed.
    pub fn post(&self, caller: &Caller, body: &Value) -> Answer {
        let mut state = self.lock();
        let key = body["id"].as_str().map(|id| format!("{}\n{id}", caller.actor_id()));
        if let Some(index) = key.as_ref().and_then(|k| state.keys.get(k)) {
            return Ok(json!({ "message": state.view(&state.messages[index]) }));
        }
        let (_, mut payload, mentions) = self.posting(&state, caller, body)?;
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let index = state.head() + events.len() as u64 + 1;
        if payload["thread"].is_null() {
            payload["thread"] = json!(index.to_string());
        }
        events.push(("message.posted".into(), payload, key));
        self.append(&mut state, events)?;
        Ok(json!({ "message": state.view(&state.messages[&index]), "mentions": mentions }))
    }

    /// One write keeps a reply and its copy in the channel in step.
    pub(super) fn reply_with_copy(&self, caller: &Caller, id: &str, text: &str, attachments: &[String]) -> Answer<u64> {
        let mut state = self.lock();
        let (channel, reply, _) = self.posting(&state, caller, &json!({ "re": id, "text": text, "attachments": attachments }))?;
        let (_, mut copy, _) = self.posting(&state, caller, &json!({ "channel": channel, "text": text, "attachments": attachments }))?;
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let reply_id = state.head() + events.len() as u64 + 1;
        copy["thread"] = json!((reply_id + 1).to_string());
        events.push(ev("message.posted", reply));
        events.push(ev("message.posted", copy));
        self.append(&mut state, events)?;
        Ok(reply_id)
    }

    /// Only the Board owner and the root's author can close or reopen the conversation.
    pub fn set_thread_settled(&self, caller: &Caller, id: &str, settled: bool) -> Answer {
        let mut state = self.lock();
        let message = self.readable(&state, caller, id)?;
        let root = state.messages.get(&message.root()).unwrap_or(message);
        let owner = caller.principal.owner && caller.profile.is_none();
        let author = root.principal() == caller.principal.id
            && (caller.profile.is_none() || root.actor() == caller.actor_id());
        if !owner && !author {
            return Err(BoardError::forbidden("Only the Board owner or thread author can settle or unsettle this thread."));
        }
        require(&state, caller, "post", &root.channel)?;
        if state.owner_only(root) {
            return Err(BoardError::conflict("ask_thread", "An Atom request closes when it is answered or the turn ends."));
        }
        if root.settled != settled {
            let kind = if settled { "thread.settled" } else { "thread.unsettled" };
            let payload = json!({ "id": root.id, "thread": root.thread, "by": caller.author() });
            let mut events: Events = self.seen(&state, caller).into_iter().collect();
            events.push(ev(kind, payload));
            self.append(&mut state, events)?;
        }
        Ok(json!({ "settled": settled }))
    }

    /// The caller's own message, at the revision it read: a profile owns what it wrote, its
    /// principal without a profile owns all of them, as Board's `wroteAs` does. A stale revision
    /// is a conflict even on a deleted message, since that it changed is what the caller needs.
    fn own<'s>(&self, state: &'s State, caller: &Caller, id: &str, revision: &Value, verb: &str) -> Answer<&'s Message> {
        let m = self.readable(state, caller, id)?;
        let wrote = m.principal() == caller.principal.id && (caller.profile.is_none() || m.actor() == caller.actor_id());
        if !wrote {
            return Err(BoardError::forbidden(format!("only the author can {verb} a message")));
        }
        Self::at_revision(m, revision)?;
        if m.deleted {
            return Err(BoardError::new(400, "message_deleted", "message was deleted"));
        }
        require(state, caller, "post", &m.channel)?;
        Ok(m)
    }

    fn at_revision(m: &Message, revision: &Value) -> Answer<()> {
        match revision.as_u64() {
            Some(r) if r != m.revision => Err(BoardError::conflict("revision_conflict", format!("#{} changed since revision {r}", m.id))),
            _ => Ok(()),
        }
    }

    pub fn edit(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.own(&state, caller, id, &body["revision"], "edit")?;
        let text = body["text"].as_str().unwrap_or_default();
        if m.re.is_some() {
            asked(&state, caller, &m.channel, m.re, &BTreeMap::new(), text, m.attachments.len())?;
        }
        checked_text(text, m.attachments.len())?;
        checked_blocks(self, &state, text)?;
        let (text, mentions) = settled(&state, &self.owner, caller, text);
        let payload = json!({ "id": m.id, "thread": m.thread, "text": text, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("message.edited", payload));
        // The task says what its owner read: an edit by anyone else holds it until they read it again.
        if m.task.as_ref().is_some_and(|t| !Self::owned_by(t, caller) && matches!(t.state.as_str(), "waiting" | "ready" | "claimed")) {
            let reason = "its text was edited by someone who does not own the task";
            events.push(ev("task.blocked", json!({ "id": m.id, "thread": m.thread, "kind": "edited", "reason": reason, "by": caller.author() })));
        }
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true, "mentions": mentions }))
    }

    pub fn delete(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.own(&state, caller, id, &body["revision"], "delete")?;
        let payload = json!({ "id": m.id, "thread": m.thread, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        // Deleting a task's root cancels the task first, while the root still wears its labels.
        if m.task.as_ref().is_some_and(|t| t.state != "completed" && t.state != "canceled") {
            events.push(ev("task.canceled", json!({ "id": m.id, "thread": m.thread, "reason": "deleted", "by": caller.author() })));
        }
        events.push(ev("message.deleted", payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    pub fn react(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.readable(&state, caller, id)?;
        require(&state, caller, "react", &m.channel)?;
        let emoji = body["emoji"].as_str().unwrap_or_default().trim_matches(':').to_lowercase();
        if emoji.is_empty() || emoji.len() > 64 || !emoji.chars().all(|c| c.is_ascii_alphanumeric() || "_+-".contains(c)) {
            return Err(BoardError::bad("emoji: invalid emoji name"));
        }
        let kind = if body["remove"].as_bool() == Some(true) { "reaction.removed" } else { "reaction.added" };
        let payload = json!({ "id": m.id, "thread": m.thread, "emoji": emoji, "by": caller.author(), "from": null });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev(kind, payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    pub fn label(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.readable(&state, caller, id)?;
        require(&state, caller, "label", &m.channel)?;
        if m.deleted {
            return Err(BoardError::new(400, "message_deleted", "message was deleted"));
        }
        let set = new_labels(&body["set"])?;
        let unset: Vec<String> = body["unset"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned).collect();
        if set.contains_key(ASK_LABEL) || unset.iter().any(|k| k == ASK_LABEL) {
            return Err(BoardError::new(400, "reserved_label", format!("{ASK_LABEL} is set when a card is posted, and never after")));
        }
        if state.owner_only(m) && state.messages.get(&m.root()).is_some_and(|r| r.labels.get(ASK_LABEL).is_some_and(|k| k == "secret")) {
            return Err(BoardError::new(403, "secret_card", "A secret card's thread takes no labels."));
        }
        if let Some(bad) = unset.iter().find(|k| k.starts_with("board.")) {
            return Err(BoardError::new(400, "reserved_label", format!("{bad}: labels under board. are the board's own")));
        }
        for (key, want) in map_of(&body["if"]) {
            let now = m.labels.get(key);
            if now.map(String::as_str) != want.as_str() {
                return Err(BoardError::conflict("label_conflict", format!("{key} isn't what the write expected")));
            }
        }
        let payload = json!({ "id": m.id, "thread": m.thread, "set": set, "unset": unset, "by": caller.author() });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("labels.changed", payload));
        self.append(&mut state, events)?;
        Ok(json!({ "ok": true }))
    }

    fn task_root<'s>(&self, state: &'s State, caller: &Caller, id: &str) -> Answer<&'s Message> {
        let m = self.readable(state, caller, id)?;
        if m.task.is_none() {
            return Err(BoardError::not_found("not_a_task", format!("#{} isn't a task", m.id)));
        }
        // Every caller of this writes, and an archived channel takes no writes.
        if state.archived(&m.channel) {
            return Err(super::engine::archived_error(&m.channel));
        }
        Ok(m)
    }

    fn owns(state: &State, caller: &Caller, m: &Message) -> Answer<()> {
        let task = m.task.as_ref().unwrap();
        let access = state.caller_access(caller);
        if access.can("manage", &m.channel) || (Self::owned_by(task, caller) && (access.can("post", &m.channel) || access.can("label", &m.channel))) {
            return Ok(());
        }
        Err(BoardError::new(403, "task_not_owned", format!("#{} is someone else's task: its owner as itself, the profile that made it, or manage in {}, changes it", m.id, m.channel)))
    }

    /// Board's `ownedBy`: the profile that made a task, or its owner as no profile.
    fn owned_by(task: &super::engine::Task, caller: &Caller) -> bool {
        task.owner == caller.principal.id && (caller.profile.is_none() || task.by == caller.actor_id())
    }

    /// `for`: one of the owner's own actors, or nobody.
    fn assignee(caller: &Caller, value: &Value) -> Answer<Option<String>> {
        let Some(f) = value.as_str() else { return Ok(None) };
        if f != caller.principal.id && !f.starts_with(&format!("{}+", caller.principal.id)) {
            return Err(BoardError::bad(format!("for: a task is assigned to one of its owner's actors, {}+<profile>", caller.principal.id)));
        }
        Ok(Some(f.to_owned()))
    }

    /// Refuses a write by a claim that is over: released, settled, held, taken over, or past its lease.
    fn fenced(m: &Message, body: &Value) -> Answer<u64> {
        let task = m.task.as_ref().unwrap();
        let epoch = body["epoch"].as_u64().unwrap_or(0);
        let token = body["token"].as_str().unwrap_or_default();
        let live = task.state == "claimed"
            && task.epoch == epoch
            && task.claim.as_ref().is_some_and(|c| c.until.as_str() > now().as_str() && crate::serve::same_token(&access::hash(token), &c.token));
        if !live {
            return Err(BoardError::conflict("claim_lost", format!("this claim on #{} is over: claim it again", m.id)));
        }
        Ok(epoch)
    }

    fn claimable(m: &Message, caller: &Caller) -> Answer<()> {
        let task = m.task.as_ref().unwrap();
        let id = m.id;
        match task.state.as_str() {
            "waiting" => Err(BoardError::conflict("task_waiting", format!("#{id} waits for {}", task.needs.iter().map(|n| format!("#{n}")).collect::<Vec<_>>().join(", ")))),
            "blocked" => Err(BoardError::conflict("task_blocked", format!("#{id} is held for a person: {}", task.blocked.as_ref().map(|b| b.1.as_str()).unwrap_or("")))),
            _ if task.finished() => Err(BoardError::conflict("task_finished", format!("#{id} is {}", task.state))),
            _ if task.for_.as_ref().is_some_and(|f| *f != caller.actor_id() || task.owner != caller.principal.id) => {
                Err(BoardError::conflict("task_assigned", format!("#{id} is assigned to {}", task.for_.as_ref().unwrap())))
            }
            "claimed" if !task.lapsed() => Err(BoardError::conflict("task_claimed", format!("#{id} is claimed until {}", task.claim.as_ref().unwrap().until))),
            _ => Ok(()),
        }
    }

    /// A claim's events: an expiry first where the last lease ran out, then the claim.
    fn claiming(m: &Message, caller: &Caller, lease: u64, token: &str) -> (Events, Value) {
        let task = m.task.as_ref().unwrap();
        let epoch = task.epoch + 1;
        let until = until(lease);
        let mut events = vec![];
        if task.state == "claimed" {
            events.push(ev("task.expired", json!({ "id": m.id, "thread": m.thread, "epoch": task.epoch })));
        }
        events.push(ev("task.claimed", json!({ "id": m.id, "thread": m.thread, "epoch": epoch, "until": until, "token": access::hash(token), "by": caller.author() })));
        (events, json!({ "epoch": epoch, "token": token, "until": until }))
    }

    fn token_of(body: &Value) -> Answer<String> {
        match body["token"].as_str() {
            None => Ok(access::secret()),
            Some(t) if t.len() == 43 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') => Ok(t.to_owned()),
            Some(_) => Err(BoardError::bad("token: a claim token is 32 bytes in base64url: 43 characters")),
        }
    }

    /// The tasks `refs` name, and whether all have completed.
    fn needs_of(&self, state: &State, caller: &Caller, refs: &Value, own: Option<u64>) -> Answer<(Vec<u64>, bool)> {
        let refs: Vec<&str> = refs.as_array().into_iter().flatten().filter_map(Value::as_str).collect();
        if refs.len() > NEEDS_MAX {
            return Err(BoardError::bad("needs: a task waits for at most 20 tasks"));
        }
        let mut ids = vec![];
        let mut done = true;
        for r in refs {
            let invalid = |why: &str| BoardError::new(400, "invalid_needs", format!("{r} {why}"));
            let id = index_of(r).ok_or_else(|| invalid("isn't a task"))?;
            if Some(id) == own {
                return Err(invalid("is the task itself: it can't wait for itself"));
            }
            let need = self.readable(state, caller, r).map_err(|_| invalid("isn't a task"))?;
            let task = need.task.as_ref().ok_or_else(|| invalid("isn't a task"))?;
            if task.state == "canceled" {
                return Err(invalid("was canceled: it can never complete"));
            }
            done &= task.state == "completed";
            if own.is_some_and(|own| Self::waits_for(state, id, own)) {
                return Err(invalid("waits for this task already: the two would wait for each other"));
            }
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
        Ok((ids, done))
    }

    /// Whether `task` waits for `target`, straight or through what it needs.
    fn waits_for(state: &State, task: u64, target: u64) -> bool {
        let mut seen = std::collections::HashSet::new();
        let mut next = vec![task];
        while let Some(id) = next.pop() {
            if id == target {
                return true;
            }
            if seen.insert(id) {
                next.extend(state.messages.get(&id).and_then(|m| m.task.as_ref()).map(|t| t.needs.clone()).unwrap_or_default());
            }
        }
        false
    }

    /// `POST /tasks`: a new thread as a task, or the thread `re` roots made one.
    pub fn create_task(&self, caller: &Caller, body: &Value) -> Answer {
        let mut state = self.lock();
        let key = body["id"].as_str().map(|id| format!("{}\n{id}", caller.actor_id()));
        if let Some(index) = key.as_ref().and_then(|k| state.keys.get(k)) {
            let landed = &state.messages[index];
            if landed.task.is_none() {
                return Err(BoardError::conflict("duplicate_id", format!("#{} landed with that id, and it isn't a task", landed.id)));
            }
            return Ok(json!({ "task": state.view(landed) }));
        }
        let lease = if body["claim"].as_bool() == Some(true) { Some(lease_of(&body["lease"])?) } else { None };
        let token = Self::token_of(body)?;
        let for_ = Self::assignee(caller, &body["for"])?;
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let mut mentions = vec![];
        let (root, thread, channel) = if let Some(re) = body["re"].as_str() {
            let m = self.readable(&state, caller, re)?;
            if m.re.is_some() {
                return Err(BoardError::bad(format!("#{} is a reply: a task is a thread, so name its root", m.id)));
            }
            if m.deleted {
                return Err(BoardError::new(400, "message_deleted", "message was deleted"));
            }
            if m.task.is_some() {
                return Err(BoardError::conflict("already_a_task", format!("#{} is a task already", m.id)));
            }
            require(&state, caller, "label", &m.channel)?;
            (m.id, m.thread.clone(), m.channel.clone())
        } else {
            let (channel, mut payload, settled) = self.posting(&state, caller, body)?;
            mentions = settled;
            let index = state.head() + events.len() as u64 + 1;
            payload["thread"] = json!(index.to_string());
            events.push(("message.posted".into(), payload, key));
            (index, index.to_string(), channel)
        };
        require(&state, caller, "label", &channel)?;
        let (needs, done) = self.needs_of(&state, caller, &body["needs"], Some(root))?;
        if lease.is_some() && !needs.is_empty() && !done {
            return Err(BoardError::conflict("task_waiting", "the task would wait for its needs: nothing was made"));
        }
        events.push(ev("task.created", json!({ "id": root, "thread": thread, "needs": needs, "for": for_, "by": caller.author() })));
        if !needs.is_empty() && done {
            events.push(ev("task.ready", json!({ "id": root, "thread": thread })));
        }
        let mut claim = None;
        if let Some(lease) = lease {
            let until = until(lease);
            events.push(ev("task.claimed", json!({ "id": root, "thread": thread, "epoch": 1, "until": until, "token": access::hash(&token), "by": caller.author() })));
            claim = Some(json!({ "epoch": 1, "token": token, "until": until }));
        }
        self.append(&mut state, events)?;
        let mut out = json!({ "task": state.view(&state.messages[&root]) });
        if !mentions.is_empty() {
            out["mentions"] = json!(mentions);
        }
        if let Some(c) = claim {
            out["claim"] = c;
        }
        Ok(out)
    }

    /// `POST /tasks/batch`: new threads in one channel, each a task, in one write: all or none.
    /// `key` names a task for the batch's `needs`, and `id` makes a retry answer the same tasks.
    pub fn create_tasks(&self, caller: &Caller, body: &Value) -> Answer {
        let mut state = self.lock();
        let channel = body["channel"].as_str().unwrap_or_default();
        let plan = body["tasks"].as_array().cloned().unwrap_or_default();
        if plan.is_empty() {
            return Err(BoardError::bad("tasks: one at least"));
        }
        if plan.len() > BATCH_MAX {
            return Err(BoardError::new(400, "batch_too_large", format!("a batch makes at most {BATCH_MAX} tasks")));
        }
        let asked = body["request"].as_str().map(str::to_owned).unwrap_or_else(|| access::hash(&body["tasks"].to_string()));
        let batch = body["id"].as_str().map(|id| format!("{}\n{id}", caller.actor_id()));
        if let Some((there, roots)) = batch.as_ref().and_then(|b| state.batches.get(b)) {
            if *there != asked {
                return Err(BoardError::conflict("duplicate_id", "another batch was made under that id"));
            }
            return Ok(json!({ "tasks": roots.iter().map(|r| state.view(&state.messages[r])).collect::<Vec<_>>() }));
        }
        let invalid = |m: String| BoardError::new(400, "invalid_needs", m);
        let mut keys = std::collections::HashMap::new();
        for (at, task) in plan.iter().enumerate() {
            if let Some(k) = task["key"].as_str() {
                if keys.insert(k.to_owned(), at).is_some() {
                    return Err(invalid(format!("key {k} names two tasks of the batch")));
                }
            }
        }
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let base = state.head() + events.len() as u64 + 1;
        let root = |at: usize| base + at as u64;
        let mut inner: Vec<Vec<usize>> = vec![];
        let mut needs: Vec<(Vec<u64>, bool)> = vec![];
        for (at, task) in plan.iter().enumerate() {
            let (mut ours, mut theirs) = (vec![], vec![]);
            for need in task["needs"].as_array().into_iter().flatten() {
                match need["key"].as_str() {
                    Some(k) => {
                        let other = *keys.get(k).ok_or_else(|| invalid(format!("{k} names no task of the batch")))?;
                        if other == at {
                            return Err(invalid(format!("{k} is the task itself: it can't wait for itself")));
                        }
                        ours.push(other);
                    }
                    None => theirs.push(need.clone()),
                }
            }
            let (mut ids, done) = self.needs_of(&state, caller, &Value::Array(theirs), None)?;
            ids.extend(ours.iter().map(|o| root(*o)).filter(|id| !ids.contains(id)).collect::<Vec<_>>());
            if ids.len() > NEEDS_MAX {
                return Err(BoardError::bad("needs: a task waits for at most 20 tasks"));
            }
            needs.push((ids, done && ours.is_empty()));
            inner.push(ours);
        }
        if let Some(at) = (0..plan.len()).find(|at| Self::loops(&inner, *at)) {
            return Err(invalid(format!("task {at} of the batch waits for itself through the others")));
        }
        for (at, task) in plan.iter().enumerate() {
            let mut one = task.clone();
            one["channel"] = json!(channel);
            if let Some(o) = one.as_object_mut() {
                o.remove("re");
                o.remove("after");
            }
            let (_, mut payload, _) = self.posting(&state, caller, &one)?;
            payload["thread"] = json!(root(at).to_string());
            if let Some(b) = &batch {
                payload["batch"] = json!({ "key": b, "request": asked });
            }
            events.push(("message.posted".into(), payload, None));
        }
        require(&state, caller, "label", channel)?;
        for (at, task) in plan.iter().enumerate() {
            let for_ = Self::assignee(caller, &task["for"])?;
            events.push(ev("task.created", json!({ "id": root(at), "thread": root(at).to_string(), "needs": needs[at].0, "for": for_, "by": caller.author() })));
        }
        for (at, (ids, done)) in needs.iter().enumerate() {
            if !ids.is_empty() && *done {
                events.push(ev("task.ready", json!({ "id": root(at), "thread": root(at).to_string() })));
            }
        }
        self.append(&mut state, events)?;
        Ok(json!({ "tasks": (0..plan.len()).map(|at| state.view(&state.messages[&root(at)])).collect::<Vec<_>>() }))
    }

    /// Whether batch task `start` waits for itself through the batch's keys.
    fn loops(inner: &[Vec<usize>], start: usize) -> bool {
        let mut seen = vec![false; inner.len()];
        let mut next = inner[start].clone();
        while let Some(at) = next.pop() {
            if at == start {
                return true;
            }
            if !std::mem::replace(&mut seen[at], true) {
                next.extend(&inner[at]);
            }
        }
        false
    }

    /// `GET /tasks/batch/:id`: the caller's own batch, its tasks as they are now.
    pub fn created_tasks(&self, caller: &Caller, id: &str, request: Option<&str>) -> Answer {
        let state = self.lock();
        let (asked, roots) = state
            .batches
            .get(&format!("{}\n{id}", caller.actor_id()))
            .ok_or_else(|| BoardError::not_found("batch_not_found", format!("no batch of yours has id {id}")))?;
        if request.is_some_and(|r| r != asked) {
            return Err(BoardError::conflict("duplicate_id", "another batch was made under that id"));
        }
        Ok(json!({ "tasks": roots.iter().map(|r| state.view(&state.messages[r])).collect::<Vec<_>>() }))
    }

    pub fn claim(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        require(&state, caller, "label", &m.channel)?;
        Self::claimable(m, caller)?;
        let (mut events, claim) = Self::claiming(m, caller, lease_of(&body["lease"])?, &Self::token_of(body)?);
        let root = m.id;
        events.splice(0..0, self.seen(&state, caller));
        self.append(&mut state, events)?;
        Ok(json!({ "task": state.view(&state.messages[&root]), "claim": claim }))
    }

    /// The oldest ready task in a channel or subtree carrying `label`, claimed: one assigned
    /// to the caller first, then the oldest unassigned one of an owner it takes tasks from.
    /// Waits up to `wait` seconds for one, answering `{ task: null }` when none comes.
    pub async fn claim_ready(&self, caller: &Caller, body: &Value) -> Answer {
        let pattern = body["channel"].as_str().unwrap_or_default().to_owned();
        let (path, subtree) = match pattern.strip_suffix('/') {
            Some(p) => (p.to_owned(), true),
            None => (pattern.clone(), false),
        };
        if !valid_channel(&path) {
            return Err(BoardError::bad("channel: name a channel, or a channel and its subtree (work/)"));
        }
        if !self.lock().caller_access(caller).can("label", &path) {
            return Err(BoardError::forbidden(format!("you can't label in {path}, so you can't claim its tasks")));
        }
        let lease = lease_of(&body["lease"])?;
        let token = Self::token_of(body)?;
        let wait = body["wait"].as_f64().unwrap_or(0.0).clamp(0.0, 300.0);
        let deadline = tokio::time::Instant::now() + Duration::from_secs_f64(wait);
        let labels: Vec<(String, String)> = map_of(&body["label"]).iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_owned())).collect();
        let mut owners = vec![caller.principal.id.clone()];
        owners.extend(body["from"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned));
        loop {
            let seen_at = {
                let mut state = self.lock();
                let access = state.caller_access(caller);
                let within = |c: &str| if subtree { c == path || c.starts_with(&format!("{path}/")) } else { c == path };
                let mut roots: Vec<&Message> = state
                    .messages
                    .values()
                    .filter(|m| m.task.is_some() && !m.deleted && within(&m.channel) && access.can("label", &m.channel) && !state.archived(&m.channel))
                    .filter(|m| {
                        let t = m.task.as_ref().unwrap();
                        (t.state == "ready" || t.lapsed()) && labels.iter().all(|(k, v)| m.labels.get(k) == Some(v))
                    })
                    .collect();
                roots.sort_by_key(|m| m.id);
                let mine = roots.iter().find(|m| m.task.as_ref().unwrap().for_.as_deref() == Some(&caller.actor_id()) && m.task.as_ref().unwrap().owner == caller.principal.id);
                let pool = roots.iter().find(|m| {
                    let t = m.task.as_ref().unwrap();
                    t.for_.is_none() && owners.contains(&t.owner)
                });
                if let Some(m) = mine.or(pool).copied() {
                    let (mut events, claim) = Self::claiming(m, caller, lease, &token);
                    let root = m.id;
                    events.splice(0..0, self.seen(&state, caller));
                    self.append(&mut state, events)?;
                    return Ok(json!({ "task": state.view(&state.messages[&root]), "claim": claim }));
                }
                state.head()
            };
            if !self.moved_past(seen_at, deadline).await {
                return Ok(json!({ "task": null }));
            }
        }
    }

    /// A write by the claim that holds a task: renew, release, complete or fail.
    pub fn by_claim(&self, caller: &Caller, id: &str, verb: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        let epoch = Self::fenced(m, body)?;
        let about = json!({ "id": m.id, "thread": m.thread, "epoch": epoch, "by": caller.author() });
        let with = |extra: Value| {
            let mut p = about.clone();
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            p
        };
        let root = m.id;
        let mut until_out = None;
        let mut events: Events = match verb {
            "renew" => {
                let until = until(lease_of(&body["lease"])?);
                until_out = Some(until.clone());
                vec![ev("task.renewed", with(json!({ "until": until })))]
            }
            "release" => vec![ev("task.released", about.clone())],
            "complete" => vec![ev("task.completed", with(json!({ "result": note(&body["result"], "result", false)? })))],
            "fail" => vec![ev("task.failed", with(json!({ "reason": note(&body["reason"], "reason", true)? })))],
            _ => return Err(BoardError::not_found("not_found", format!("no route: {verb}"))),
        };
        if verb == "complete" {
            events.extend(self.readied(&state, root));
        }
        events.splice(0..0, self.seen(&state, caller));
        self.append(&mut state, events)?;
        let mut out = json!({ "task": state.view(&state.messages[&root]) });
        if let Some(u) = until_out {
            out["until"] = json!(u);
        }
        Ok(out)
    }

    /// The owner can take a claim back without being given its worker's token.
    pub(super) fn release_as_owner(&self, id: &str) -> Answer<()> {
        let caller = Caller::new(self.owner.clone(), None);
        let mut state = self.lock();
        let message = self.task_root(&state, &caller, id)?;
        let task = message.task.as_ref().unwrap();
        if task.claim.is_some() {
            let mut events: Events = self.seen(&state, &caller).into_iter().collect();
            events.push(ev("task.released", json!({
                "id": message.id, "thread": message.thread, "epoch": task.epoch, "by": caller.author()
            })));
            self.append(&mut state, events)?;
        }
        Ok(())
    }

    /// Ends a claim and publishes what its run made, in one write under one lock: the
    /// claim is checked, then the reply, if any, and the task's `outcome` (complete,
    /// release or block) land together, so nothing is posted for a claim that is over.
    /// Carbon's own, with no route on the wire. The settlement's client ID `id`, on its
    /// outcome and its reply, makes a retry answer what landed.
    pub fn settle_claim(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let key = body["id"].as_str().map(|k| format!("{}\n{k}", caller.actor_id()));
        let m = self.task_root(&state, caller, id)?;
        let root = m.id;
        let landed = key.as_ref().and_then(|k| state.keys.get(k)).copied();
        if key.as_ref().is_some_and(|k| state.settlements.contains_key(k)) {
            let mut out = json!({ "task": state.view(&state.messages[&root]) });
            if let Some(index) = landed {
                out["message"] = state.view(&state.messages[&index]);
            }
            return Ok(out);
        }
        let epoch = Self::fenced(m, body)?;
        let about = json!({ "id": m.id, "thread": m.thread, "by": caller.author() });
        let with = |extra: Value| {
            let mut p = about.clone();
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            p
        };
        // The outcome carries the settlement's ID, which is what a retry is answered by. A
        // reply already landed under it, from a log before settlements, is not posted again.
        let (kind, payload) = match body["outcome"].as_str() {
            Some("complete") => ("task.completed", with(json!({ "epoch": epoch, "result": note(&body["result"], "result", false)? }))),
            Some("release") => ("task.released", with(json!({ "epoch": epoch }))),
            Some("block") => ("task.blocked", with(json!({ "kind": null, "reason": note(&body["reason"], "reason", true)? }))),
            _ => return Err(BoardError::bad("outcome: complete, release or block")),
        };
        let mut outcome: Events = vec![(kind.into(), payload, key.clone())];
        if kind == "task.completed" {
            outcome.extend(self.readied(&state, root));
        }
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        let mut reply_at = landed;
        if let (None, Some(text)) = (landed, body["reply"]["text"].as_str()) {
            let (_, payload, _) = self.posting(&state, caller, &json!({ "re": root.to_string(), "text": text }))?;
            reply_at = Some(state.head() + events.len() as u64 + 1);
            events.push(("message.posted".into(), payload, key));
        }
        events.extend(outcome);
        self.append(&mut state, events)?;
        let mut out = json!({ "task": state.view(&state.messages[&root]) });
        if let Some(index) = reply_at {
            out["message"] = state.view(&state.messages[&index]);
        }
        Ok(out)
    }

    /// Lifts the hold on `id` whose reason is `reason`, as the task's owner, under the
    /// same lock that reads it. Answers whether it did: a task held for another reason,
    /// or not held, is left as it is.
    pub fn unblock_held(&self, caller: &Caller, id: &str, reason: &str) -> Answer<bool> {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        Self::owns(&state, caller, m)?;
        let task = m.task.as_ref().unwrap();
        if task.state != "blocked" || task.blocked.as_ref().map(|b| b.1.as_str()) != Some(reason) {
            return Ok(false);
        }
        let about = json!({ "id": m.id, "thread": m.thread, "by": caller.author() });
        let mut events: Events = self.seen(&state, caller).into_iter().collect();
        events.push(ev("task.unblocked", about));
        self.append(&mut state, events)?;
        Ok(true)
    }

    /// `task.ready` for each waiting task whose needs all complete once `done` does.
    fn readied(&self, state: &State, done: u64) -> Events {
        state
            .messages
            .values()
            .filter_map(|m| m.task.as_ref().map(|t| (m, t)))
            // An archived channel is frozen; Restore readies what came due meanwhile.
            .filter(|(m, t)| t.state == "waiting" && t.needs.contains(&done) && !state.archived(&m.channel))
            .filter(|(_, t)| t.needs.iter().all(|n| *n == done || state.messages.get(n).and_then(|m| m.task.as_ref()).is_some_and(|t| t.state == "completed")))
            .map(|(m, _)| ev("task.ready", json!({ "id": m.id, "thread": m.thread })))
            .collect()
    }

    /// What a task's owner does, or `manage` in its channel: block, unblock, reopen, assign, needs, cancel.
    pub fn by_owner(&self, caller: &Caller, id: &str, verb: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        let m = self.task_root(&state, caller, id)?;
        let task = m.task.clone().unwrap();
        let about = json!({ "id": m.id, "thread": m.thread, "by": caller.author() });
        let with = |extra: Value| {
            let mut p = about.clone();
            p.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            p
        };
        let finished = || BoardError::conflict("task_finished", format!("#{} is {}", m.id, task.state));
        let event = match verb {
            "block" => {
                if body.get("epoch").is_some() {
                    Self::fenced(m, body)?;
                } else {
                    Self::owns(&state, caller, m)?;
                    if task.state == "claimed" && !task.lapsed() {
                        return Err(BoardError::conflict("task_claimed", format!("#{} is claimed: only its claim holds it", m.id)));
                    }
                }
                if task.state == "blocked" {
                    return Err(BoardError::conflict("task_blocked", format!("#{} is held already", m.id)));
                }
                if task.finished() {
                    return Err(finished());
                }
                let kind = body["kind"].as_str();
                if kind == Some("edited") {
                    return Err(BoardError::bad("kind: `edited` is the board's own"));
                }
                Some(ev("task.blocked", with(json!({ "kind": kind, "reason": note(&body["reason"], "reason", true)? }))))
            }
            "unblock" => {
                Self::owns(&state, caller, m)?;
                (task.state == "blocked").then(|| ev("task.unblocked", about.clone()))
            }
            "reopen" => {
                Self::owns(&state, caller, m)?;
                (task.state == "failed").then(|| ev("task.reopened", about.clone()))
            }
            "assign" => {
                Self::owns(&state, caller, m)?;
                if task.finished() {
                    return Err(finished());
                }
                let to = Self::assignee(caller, &body["for"])?;
                Some(ev("task.assigned", with(json!({ "for": to }))))
            }
            "needs" => {
                Self::owns(&state, caller, m)?;
                if task.finished() {
                    return Err(finished());
                }
                if task.state == "claimed" && !task.lapsed() {
                    return Err(BoardError::conflict("task_claimed", format!("#{} is claimed: what it needs changes once no one holds it", m.id)));
                }
                let (needs, _) = self.needs_of(&state, caller, &body["needs"], Some(m.id))?;
                (needs != task.needs).then(|| ev("task.needs_changed", with(json!({ "needs": needs }))))
            }
            "cancel" => {
                Self::owns(&state, caller, m)?;
                if task.state == "completed" || task.state == "canceled" {
                    return Err(finished());
                }
                Some(ev("task.canceled", with(json!({ "reason": note(&body["reason"], "reason", true)? }))))
            }
            _ => return Err(BoardError::not_found("not_found", format!("no route: {verb}"))),
        };
        let root = m.id;
        if let Some(event) = event {
            let mut events: Events = self.seen(&state, caller).into_iter().collect();
            events.push(event);
            self.append(&mut state, events)?;
            // A task left waiting on needs that have all completed is ready in the same breath.
            let now = &state.messages[&root];
            let complete = |n: &u64| state.messages.get(n).and_then(|m| m.task.as_ref()).is_some_and(|t| t.state == "completed");
            if now.task.as_ref().is_some_and(|t| t.state == "waiting" && t.needs.iter().all(complete)) {
                let ready = ev("task.ready", json!({ "id": root, "thread": now.thread }));
                self.append(&mut state, vec![ready])?;
            }
        }
        Ok(json!({ "task": state.view(&state.messages[&root]) }))
    }

    /// `GET /tasks`: tasks oldest first, each as its thread's summary. Open ones unless `state` says otherwise.
    pub fn tasks(&self, caller: &Caller, query: &Value, labels: &[String]) -> Answer {
        let state = self.lock();
        let latest = matches!(query["latest"].as_str(), Some("true" | "1"));
        if latest && query.get("after").is_some() {
            return Err(BoardError::bad("latest reads the last active tasks: it takes no after"));
        }
        let wanted: Vec<&str> = match query["state"].as_str() {
            None | Some("open") => vec!["waiting", "ready", "claimed", "blocked"],
            Some("all") => vec!["waiting", "ready", "claimed", "blocked", "completed", "failed", "canceled"],
            Some(one) => vec![one],
        };
        let filters = super::engine::Filters { channel: query["channel"].as_str().map(str::to_owned), label: labels.to_vec(), ..Default::default() };
        let matcher = super::engine::Matcher::new(&filters, caller, &self.owner, &state);
        let after = query["after"].as_str().and_then(index_of).unwrap_or(0);
        let limit = query["limit"].as_str().and_then(|l| l.parse().ok()).unwrap_or(100usize).min(500);
        let needs = query["needs"].as_str().and_then(index_of);
        let mut roots: Vec<&Message> = state
            .messages
            .values()
            .filter(|m| m.id > after && state.sees(caller, m))
            .filter(|m| m.task.as_ref().is_some_and(|t| wanted.contains(&t.state.as_str())))
            .filter(|m| matcher.matches(m, &state))
            .filter(|m| {
                let t = m.task.as_ref().unwrap();
                query["owner"].as_str().is_none_or(|o| t.owner == o)
                    && query["for"].as_str().is_none_or(|f| t.for_.as_deref() == Some(f))
                    && query["by"].as_str().is_none_or(|b| t.by == b)
                    && needs.is_none_or(|n| t.needs.contains(&n))
            })
            .collect();
        if latest {
            // The last `limit` active, still oldest activity first.
            roots.sort_by_key(|m| (state.activity(m.id), m.id));
            roots.drain(..roots.len().saturating_sub(limit));
        } else {
            roots.sort_by_key(|m| m.id);
            roots.truncate(limit);
        }
        let cursor = roots.last().map(|m| m.id).unwrap_or(after);
        Ok(json!({ "tasks": roots.iter().map(|m| state.summary(m)).collect::<Vec<_>>(), "cursor": cursor.to_string() }))
    }

    fn manage_all(state: &State, caller: &Caller) -> Answer<()> {
        if state.caller_access(caller).can("manage", "*") {
            Ok(())
        } else {
            Err(BoardError::forbidden("only the board's owner lists and changes grants"))
        }
    }

    pub fn grants(&self, caller: &Caller) -> Answer {
        let state = self.lock();
        Self::manage_all(&state, caller)?;
        Ok(json!({ "grants": state.config.grants.iter().map(Grant::view).collect::<Vec<_>>() }))
    }

    fn grant_of(state: &mut State, caller: &Caller, spec: &Value) -> Answer<Grant> {
        let principals = spec["principals"].as_array().filter(|p| !p.is_empty()).ok_or_else(|| BoardError::bad("principals: name at least one"))?;
        let principals = principals.iter().map(access::who_from).collect::<Answer<Vec<_>>>()?;
        let can = access::parse_can(&spec["can"])?;
        state.config.next_grant += 1;
        Ok(Grant { id: format!("g{}", state.config.next_grant), principals, can, by: Some(caller.actor_id()), at: Some(now()) })
    }

    pub fn create_grants(&self, caller: &Caller, specs: &[Value]) -> Answer<Vec<Value>> {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let before = state.config.clone();
        let mut made = vec![];
        for spec in specs {
            match Self::grant_of(&mut state, caller, spec) {
                Ok(g) => made.push(g),
                Err(e) => {
                    state.config = before;
                    return Err(e);
                }
            }
        }
        state.config.grants.extend(made.iter().cloned());
        if let Err(e) = self.save_config(&state) {
            state.config = before;
            return Err(e);
        }
        Ok(made.iter().map(Grant::view).collect())
    }

    pub fn update_grant(&self, caller: &Caller, id: &str, body: &Value) -> Answer {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let before = state.config.clone();
        let grant = state.config.grants.iter_mut().find(|g| g.id == id).ok_or_else(|| BoardError::not_found("grant_not_found", format!("no grant {id}")))?;
        for who in body["add"].as_array().into_iter().flatten() {
            let who = access::who_from(who)?;
            if !grant.principals.contains(&who) {
                grant.principals.push(who);
            }
        }
        for who in body["remove"].as_array().into_iter().flatten() {
            let who = access::who_from(who)?;
            grant.principals.retain(|p| *p != who);
        }
        if !body["can"].is_null() {
            grant.can = access::parse_can(&body["can"])?;
        }
        grant.by = Some(caller.actor_id());
        grant.at = Some(now());
        let view = grant.view();
        if let Err(e) = self.save_config(&state) {
            state.config = before;
            return Err(e);
        }
        Ok(json!({ "grant": view }))
    }

    pub fn revoke_grant(&self, caller: &Caller, id: &str) -> Answer {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let had = state.config.grants.len();
        state.config.grants.retain(|g| g.id != id);
        let revoked = state.config.grants.len() != had;
        if revoked {
            self.save_config(&state)?;
            }
        Ok(json!({ "revoked": revoked }))
    }

    pub fn explain(&self, caller: &Caller, channel: &str, user: Option<&str>) -> Answer {
        let state = self.lock();
        let who = match user {
            None => caller.principal.clone(),
            Some(u) => {
                Self::manage_all(&state, caller)?;
                let id = if u.contains(':') { u.to_owned() } else { format!("local:user:{u}") };
                if id == self.owner.id {
                    self.owner.clone()
                } else {
                    Principal { id, handle: u.to_owned(), name: u.to_owned(), owner: false }
                }
            }
        };
        Ok(state.access(&who).explain(channel, &state.config.grants))
    }

    pub(super) fn schema_definition(&self, state: &State, name: &str, version: u64) -> Option<Value> {
        blocks::built_ins()
            .into_iter()
            .find(|(n, v, _, _)| n == name && *v == version)
            .map(|(_, _, _, s)| s)
            .or_else(|| state.config.schemas.iter().find(|s| s["name"] == name && s["version"] == version).map(|s| s["schema"].clone()))
    }

    pub fn schemas(&self) -> Value {
        let state = self.lock();
        let mut out: Vec<Value> = blocks::built_ins()
            .into_iter()
            .map(|(name, version, description, schema)| {
                json!({ "id": format!("{name}@{version}"), "name": name, "version": version, "description": description, "schema": schema, "builtIn": true, "by": null, "at": null })
            })
            .collect();
        out.extend(state.config.schemas.iter().cloned());
        json!({ "schemas": out })
    }

    pub fn schema(&self, id: &str) -> Answer {
        let (name, version) = blocks::parse_id(id).ok_or_else(|| BoardError::new(400, "invalid_schema_id", format!("{id} isn't name@version")))?;
        let all = self.schemas();
        all["schemas"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["name"] == name.as_str() && s["version"] == version)
            .map(|s| json!({ "schema": s }))
            .ok_or_else(|| BoardError::not_found("schema_not_found", format!("no schema {id}")))
    }

    pub fn create_schema(&self, caller: &Caller, body: &Value) -> Answer<(Value, bool)> {
        let mut state = self.lock();
        Self::manage_all(&state, caller)?;
        let name = body["name"].as_str().unwrap_or_default();
        let version = body["version"].as_u64().filter(|v| *v >= 1).ok_or_else(|| BoardError::bad("version: a whole number from 1"))?;
        blocks::parse_id(&format!("{name}@{version}")).ok_or_else(|| BoardError::bad("name: lowercase letters, numbers, and ._-, starting with a letter"))?;
        if blocks::built_ins().iter().any(|(n, ..)| n == name) {
            return Err(BoardError::conflict("reserved_schema", format!("{name} is a built-in schema")));
        }
        let schema = body["schema"].clone();
        if schema["type"] != "object" {
            return Err(BoardError::new(400, "invalid_schema", "a schema describes an object: its type is object"));
        }
        blocks::supported(&schema).map_err(|p| BoardError::new(400, "invalid_schema", p))?;
        if let Some(there) = state.config.schemas.iter().find(|s| s["name"] == name && s["version"] == version) {
            if there["schema"] != schema || there["description"] != body["description"] {
                return Err(BoardError::conflict("schema_immutable", format!("{name}@{version} is registered with another definition")));
            }
            return Ok((there.clone(), false));
        }
        let view = json!({
            "id": format!("{name}@{version}"), "name": name, "version": version, "description": body["description"],
            "schema": schema, "builtIn": false, "by": caller.actor_id(), "at": now(),
        });
        state.config.schemas.push(view.clone());
        self.save_config(&state)?;
        Ok((view, true))
    }

    pub fn upload(&self, caller: &Caller, data: &[u8], name: Option<&str>, kind: Option<&str>) -> Answer {
        self.store_attachment(caller, data.len() as u64, name, kind, |file| std::io::Write::write_all(file, data))
    }

    /// Attaches a file from this machine's disk, copied rather than read in, so a 100 MB
    /// video never sits in memory. The app's composer attaches this way.
    pub fn upload_file(&self, caller: &Caller, source: &std::path::Path, name: Option<&str>, kind: Option<&str>) -> Answer {
        let mut options = std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::share_mode(&mut options, windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
        let mut source_file = options.open(source).map_err(|e| BoardError::bad(format!("{}: {e}", source.display())))?;
        let meta = source_file.metadata().map_err(BoardError::io)?;
        if !meta.is_file() {
            return Err(BoardError::bad(format!("{} is not a file", source.display())));
        }
        self.store_attachment(caller, meta.len(), name, kind, |file| {
            let copied = std::io::copy(&mut std::io::Read::take(&mut source_file, super::engine::ATTACHMENT_MAX + 1), file)?;
            let after = source_file.metadata()?;
            if copied != meta.len() || meta.len() != after.len() || meta.modified()? != after.modified()? {
                return Err(std::io::Error::other("The attachment changed while copying."));
            }
            Ok(())
        })
    }

    fn store_attachment(&self, caller: &Caller, size: u64, name: Option<&str>, kind: Option<&str>, write: impl FnOnce(&mut std::fs::File) -> std::io::Result<()>) -> Answer {
        let state = self.lock();
        let access = state.caller_access(caller);
        drop(state);
        if !access.anywhere("post") {
            return Err(BoardError::forbidden("you can't post anywhere, so you can't attach a file"));
        }
        if name.is_some_and(|n| n.starts_with('.')) {
            return Err(BoardError::new(400, "invalid_attachment", "name: a file's name can't start with a dot, or it would download hidden"));
        }
        if size > super::engine::ATTACHMENT_MAX {
            return Err(BoardError::new(413, "too_large", "an attachment is at most 100 MB"));
        }
        let id = access::secret()[..22].to_owned();
        let meta = json!({ "id": id, "name": name.filter(|n| !n.is_empty()).unwrap_or("file").chars().take(255).collect::<String>(), "type": kind.unwrap_or("application/octet-stream"), "size": size });
        let dir = self.dir.join("attachments");
        let unavailable = |e: std::io::Error| BoardError::new(503, "unavailable", e.to_string());
        // Written under a temp name, so a copy cut short is never served as the file.
        let partial = dir.join(format!("{id}.partial"));
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
        let mut file = super::engine::open_file(&partial, &mut options).map_err(unavailable)?;
        let written = write(&mut file).and_then(|()| {
            if file.metadata()?.len() != size {
                return Err(std::io::Error::other("The attachment size changed while copying."));
            }
            file.sync_all()
        });
        drop(file);
        written.map_err(|e| {
            let _ = std::fs::remove_file(&partial);
            unavailable(e)
        })?;
        super::engine::replace_file(&partial, &dir.join(&id)).map_err(unavailable)?;
        let mut stored = meta.clone();
        stored["by"] = json!(caller.principal.id);
        crate::store::write_private_atomic(&dir.join(format!("{id}.json")), stored.to_string().as_bytes()).map_err(unavailable)?;
        self.changed([]);
        Ok(json!({ "attachment": meta }))
    }

    /// Deletes an upload no message carries, when `caller`'s principal made it. A post that
    /// failed after its files went up leaves nothing behind this way.
    pub fn discard_upload(&self, caller: &Caller, id: &str) -> Answer<()> {
        let missing = || BoardError::not_found("attachment_not_found", format!("no attachment {id}"));
        let meta = self.attachment_meta(id).ok_or_else(missing)?;
        if meta["by"].as_str() != Some(caller.principal.id.as_str()) {
            return Err(missing());
        }
        let state = self.lock();
        if state.messages.values().any(|m| m.attachments.iter().any(|a| a["id"] == id)) {
            return Err(BoardError::conflict("attachment_posted", format!("{id} is on a message")));
        }
        let dir = self.dir.join("attachments");
        for path in [dir.join(id), dir.join(format!("{id}.json")), super::ui::preview_path(&dir.join(id))] {
            let _ = std::fs::remove_file(path);
        }
        Ok(())
    }

    /// Where an attachment's bytes live, for a preview or a copy on this machine.
    pub fn attachment_path(&self, id: &str) -> Option<std::path::PathBuf> {
        self.attachment_meta(id)?;
        Some(self.dir.join("attachments").join(id))
    }

    pub(super) fn attachment_meta(&self, id: &str) -> Option<Value> {
        if id.len() != 22 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return None;
        }
        let mut file = super::engine::open_file(&self.dir.join("attachments").join(format!("{id}.json")), std::fs::OpenOptions::new().read(true)).ok()?;
        let mut bytes = vec![];
        std::io::Read::read_to_end(&mut std::io::Read::take(&mut file, 64 * 1024), &mut bytes).ok()?;
        serde_json::from_slice(&bytes).ok()
    }

    /// Where an attachment's bytes are, for a caller who reads a message carrying it, or
    /// the owner. Anyone else is told it does not exist.
    pub fn attachment_file(&self, caller: &Caller, id: &str) -> Answer<std::path::PathBuf> {
        let missing = || BoardError::not_found("attachment_not_found", format!("no attachment {id}"));
        self.attachment_meta(id).ok_or_else(missing)?;
        let state = self.lock();
        let access = state.caller_access(caller);
        let holds = |m: &&super::engine::Message| m.attachments.iter().any(|a| a["id"] == id);
        let readable = state.messages.values().filter(holds).any(|m| state.sees(caller, m))
            || (access.reads_all() && !state.messages.values().filter(holds).any(|m| state.owner_only(m)));
        drop(state);
        if !readable {
            return Err(missing());
        }
        Ok(self.dir.join("attachments").join(id))
    }

    /// An attachment's bytes, for a caller who reads a message carrying it, or the owner.
    pub fn attachment(&self, caller: &Caller, id: &str) -> Answer<(Value, Vec<u8>)> {
        let missing = || BoardError::not_found("attachment_not_found", format!("no attachment {id}"));
        let path = self.attachment_file(caller, id)?;
        let mut meta = self.attachment_meta(id).ok_or_else(missing)?;
        let mut file = super::engine::open_file(&path, std::fs::OpenOptions::new().read(true)).map_err(|_| missing())?;
        let mut bytes = vec![];
        std::io::Read::read_to_end(&mut std::io::Read::take(&mut file, super::engine::ATTACHMENT_MAX + 1), &mut bytes).map_err(|_| missing())?;
        if bytes.len() as u64 > super::engine::ATTACHMENT_MAX { return Err(missing()); }
        if let Some(meta) = meta.as_object_mut() {
            meta.remove("by");
        }
        Ok((meta, bytes))
    }

    /// The principal a bearer token names, if the board issued it.
    pub fn principal_for(&self, secret: &str) -> Option<Principal> {
        let hash = access::hash(secret);
        let state = self.lock();
        state.config.tokens.iter().find(|t| crate::serve::same_token(&t.hash, &hash)).map(|t| t.principal.clone())
    }

    /// A new token for `principal`, answered once: the board keeps only its hash.
    pub fn issue(&self, principal: Principal, label: &str) -> Answer<(Token, String)> {
        let secret = format!("cb_{}", access::secret());
        let token = Token { id: format!("t{}", uuid::Uuid::now_v7().simple()), label: label.to_owned(), principal, hash: access::hash(&secret), created: now() };
        let mut state = self.lock();
        state.config.tokens.push(token.clone());
        self.save_config(&state)?;
        Ok((token, secret))
    }

    pub fn tokens(&self) -> Vec<Token> {
        self.lock().config.tokens.clone()
    }

    pub fn revoke_token(&self, id: &str) -> Answer<bool> {
        let mut state = self.lock();
        let had = state.config.tokens.len();
        state.config.tokens.retain(|t| t.id != id);
        let gone = had != state.config.tokens.len();
        if gone {
            self.save_config(&state)?;
        }
        Ok(gone)
    }
}
