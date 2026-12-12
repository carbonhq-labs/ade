//! Who may do what on Carbon Board: its principals, their grants and the
//! tokens that name them. The model is Vercel Board's (Apache-2.0, see
//! THIRD-PARTY-LICENSES.md): a grant names principals and gives each channel
//! pattern permissions, and at a channel the most specific pattern decides
//! (exact, then the longest subtree, then `*`), then the closest principal.
//!
//! Where Carbon differs is the default. Vercel lets the whole team read; here
//! the owner reads and writes everywhere and nobody else reads anything a grant
//! does not open, so nothing is shared by default.
use super::engine::BoardError;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const PERMISSIONS: [&str; 6] = ["read", "post", "react", "label", "sync", "manage"];

fn implied(permission: &str) -> &'static [&'static str] {
    match permission {
        "react" | "label" | "sync" => &["read"],
        "manage" => &["read", "post", "react", "label", "sync"],
        _ => &[],
    }
}

/// Someone a token names. The owner is this server's user; a guest is someone
/// the owner gave a token to, who sees only what grants open.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Principal {
    pub id: String,
    pub handle: String,
    pub name: String,
    #[serde(default)]
    pub owner: bool,
}

impl Principal {
    /// The server's user, as `local:user:<login>`: the shape Board's own client
    /// recognises as a person when it makes a private channel.
    pub fn owner() -> Self {
        let login = std::env::var("USER")
            .ok()
            .filter(|u| !u.is_empty())
            .unwrap_or_else(|| "owner".into());
        let handle = slug(&login).unwrap_or_else(|| "owner".into());
        Principal { id: format!("local:user:{handle}"), handle: handle.clone(), name: login, owner: true }
    }

    pub fn guest(name: &str) -> Result<Self, BoardError> {
        let handle = slug(name).ok_or_else(|| BoardError::bad("name: use letters and numbers"))?;
        Ok(Principal { id: format!("local:user:guest-{handle}"), handle: format!("guest-{handle}"), name: name.trim().to_owned(), owner: false })
    }
}

/// `name` as a handle: lowercase letters, numbers and `-`.
fn slug(name: &str) -> Option<String> {
    let mut out = String::new();
    for c in name.trim().chars().flat_map(char::to_lowercase) {
        if c.is_ascii_alphanumeric() {
            out.push(c);
        } else if !out.ends_with('-') && !out.is_empty() {
            out.push('-');
        }
    }
    let out = out.trim_end_matches('-').chars().take(48).collect::<String>();
    (!out.is_empty()).then_some(out)
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case")]
pub enum Who {
    User { id: String },
    Everyone,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Can {
    All(AllWord),
    Some(Vec<String>),
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AllWord {
    All,
}

impl Can {
    fn permissions(&self) -> BTreeSet<&'static str> {
        let mut out = BTreeSet::new();
        let named: Vec<&str> = match self {
            Can::All(_) => PERMISSIONS.to_vec(),
            Can::Some(list) => list.iter().map(String::as_str).collect(),
        };
        for p in named {
            if let Some(known) = PERMISSIONS.iter().find(|k| **k == p) {
                out.insert(*known);
                out.extend(implied(known));
            }
        }
        out
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Grant {
    pub id: String,
    pub principals: Vec<Who>,
    pub can: BTreeMap<String, Can>,
    pub by: Option<String>,
    pub at: Option<String>,
}

impl Grant {
    /// As Board's `GrantView` has it.
    pub fn view(&self) -> Value {
        json!({
            "id": self.id,
            "principals": self.principals.iter().map(who_view).collect::<Vec<_>>(),
            "can": self.can,
            "capped": false,
            "by": self.by,
            "at": self.at,
        })
    }
}

fn who_view(who: &Who) -> Value {
    match who {
        Who::User { id } => json!({ "kind": "user", "userId": id.strip_prefix("local:user:").unwrap_or(id), "email": null }),
        Who::Everyone => json!({ "kind": "everyone" }),
    }
}

/// A principal as a grant request names one. Carbon Board knows people and
/// everyone; deployments, projects and apps are Vercel's and refused.
pub fn who_from(input: &Value) -> Result<Who, BoardError> {
    match input["kind"].as_str() {
        Some("everyone") | Some("all-users") => Ok(Who::Everyone),
        Some("user") => {
            let id = input["userId"].as_str().ok_or_else(|| BoardError::bad("principals: name a user by userId"))?;
            let id = if id.contains(':') { id.to_owned() } else { format!("local:user:{id}") };
            Ok(Who::User { id })
        }
        Some(other) => Err(BoardError::new(422, "unsupported_principal", format!("Carbon Board grants people and everyone, not {other}"))),
        None => Err(BoardError::bad("principals: each names a kind")),
    }
}

/// `*`, an exact channel, or a subtree ending in `/`.
pub fn valid_pattern(pattern: &str) -> bool {
    pattern == "*" || super::engine::valid_channel(pattern.strip_suffix('/').unwrap_or(pattern))
}

pub fn parse_can(value: &Value) -> Result<BTreeMap<String, Can>, BoardError> {
    let map = value.as_object().ok_or_else(|| BoardError::bad("can: a map of channel patterns"))?;
    let mut out = BTreeMap::new();
    for (pattern, grant) in map {
        if !valid_pattern(pattern) {
            return Err(BoardError::new(400, "invalid_can", format!("{pattern} isn't a channel, a subtree (work/), or *")));
        }
        let can: Can = serde_json::from_value(grant.clone())
            .map_err(|_| BoardError::new(400, "invalid_can", format!("{pattern}: give 'all' or a list of permissions")))?;
        if let Can::Some(list) = &can {
            if let Some(bad) = list.iter().find(|p| !PERMISSIONS.contains(&p.as_str())) {
                return Err(BoardError::new(400, "invalid_can", format!("{bad} isn't a permission: {}", PERMISSIONS.join(", "))));
            }
        }
        out.insert(pattern.clone(), can);
    }
    Ok(out)
}

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Level {
    Principal,
    Everyone,
}

/// What a principal may do, compiled from the grants that name it.
#[derive(Clone, Debug, Default)]
pub struct Access {
    everything: bool,
    all: Option<BTreeSet<&'static str>>,
    exact: BTreeMap<String, BTreeSet<&'static str>>,
    /// Longest path first.
    subtrees: Vec<(String, BTreeSet<&'static str>)>,
    /// The deciding pattern and grants per pattern, for `explain`.
    deciding: BTreeMap<String, (&'static str, Vec<String>)>,
    /// `x-board-can`'s narrowing, decided by the same rule and intersected with the rest.
    narrow: Option<Box<Access>>,
}

impl Access {
    pub fn of(principal: &Principal, grants: &[Grant]) -> Self {
        if principal.owner {
            return Access { everything: true, ..Default::default() };
        }
        let mut closest: BTreeMap<String, (Level, BTreeSet<&'static str>, Vec<String>)> = BTreeMap::new();
        for grant in grants {
            let level = grant.principals.iter().filter_map(|w| match w {
                Who::User { id } if *id == principal.id => Some(Level::Principal),
                Who::Everyone => Some(Level::Everyone),
                _ => None,
            }).min();
            let Some(level) = level else { continue };
            for (pattern, can) in &grant.can {
                let entry = closest.entry(pattern.clone()).or_insert((level, BTreeSet::new(), vec![]));
                if level < entry.0 {
                    *entry = (level, BTreeSet::new(), vec![]);
                }
                if level == entry.0 {
                    entry.1.extend(can.permissions());
                    entry.2.push(grant.id.clone());
                }
            }
        }
        let mut access = Access::default();
        for (pattern, (level, permissions, ids)) in closest {
            let word = if level == Level::Principal { "principal" } else { "everyone" };
            access.deciding.insert(pattern.clone(), (word, ids));
            if pattern == "*" {
                access.all = Some(permissions);
            } else if let Some(path) = pattern.strip_suffix('/') {
                access.subtrees.push((path.to_owned(), permissions));
            } else {
                access.exact.insert(pattern, permissions);
            }
        }
        access.subtrees.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        access
    }

    /// This access narrowed to what `can` allows as well, as Board does with `x-board-can`.
    pub fn narrowed(mut self, can: &BTreeMap<String, Can>) -> Self {
        let mut narrow = Access::default();
        for (pattern, c) in can {
            let permissions = c.permissions();
            if pattern == "*" {
                narrow.all = Some(permissions);
            } else if let Some(path) = pattern.strip_suffix('/') {
                narrow.subtrees.push((path.to_owned(), permissions));
            } else {
                narrow.exact.insert(pattern.clone(), permissions);
            }
        }
        narrow.subtrees.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        self.narrow = Some(Box::new(narrow));
        self
    }

    pub fn reads_all(&self) -> bool {
        self.everything && self.narrow.is_none()
    }

    /// The pattern deciding `channel`, and what it gives there.
    fn decide(&self, channel: &str) -> (Option<String>, BTreeSet<&'static str>) {
        if self.everything {
            return (None, PERMISSIONS.into_iter().collect());
        }
        if let Some(p) = self.exact.get(channel) {
            return (Some(channel.to_owned()), p.clone());
        }
        for (path, p) in &self.subtrees {
            if channel == path || channel.starts_with(&format!("{path}/")) {
                return (Some(format!("{path}/")), p.clone());
            }
        }
        match &self.all {
            Some(p) => (Some("*".into()), p.clone()),
            None => (None, BTreeSet::new()),
        }
    }

    pub fn can(&self, permission: &str, channel: &str) -> bool {
        self.decide(channel).1.contains(permission) && self.narrow.as_ref().is_none_or(|n| n.can(permission, channel))
    }

    /// Whether `permission` is given anywhere, for a claim across a subtree.
    pub fn anywhere(&self, permission: &str) -> bool {
        if let Some(n) = &self.narrow {
            let mut wide = self.clone();
            wide.narrow = None;
            return n.anywhere(permission) && wide.anywhere(permission);
        }
        self.everything
            || self.all.as_ref().is_some_and(|p| p.contains(permission))
            || self.exact.values().chain(self.subtrees.iter().map(|(_, p)| p)).any(|p| p.contains(permission))
    }

    /// `/me`'s `can`: what each pattern gives, implications included.
    pub fn summary(&self) -> Value {
        if let Some(n) = &self.narrow {
            let mut wide = self.clone();
            wide.narrow = None;
            let Value::Object(entries) = n.summary() else { return json!({}) };
            let kept = entries.into_iter().map(|(pattern, can)| {
                let probe = pattern.strip_suffix('/').unwrap_or(&pattern);
                let allowed: Vec<Value> = can.as_array().into_iter().flatten().filter(|p| p.as_str().is_some_and(|p| wide.can(p, probe))).cloned().collect();
                (pattern, Value::Array(allowed))
            });
            return Value::Object(kept.collect());
        }
        if self.everything {
            return json!({ "*": PERMISSIONS });
        }
        let mut out = serde_json::Map::new();
        if let Some(p) = &self.all {
            out.insert("*".into(), json!(p));
        }
        for (path, p) in &self.subtrees {
            out.insert(format!("{path}/"), json!(p));
        }
        for (path, p) in &self.exact {
            out.insert(path.clone(), json!(p));
        }
        Value::Object(out)
    }

    /// Board's `Explanation` for `channel`.
    pub fn explain(&self, channel: &str, grants: &[Grant]) -> Value {
        let (pattern, can) = self.decide(channel);
        let (level, ids) = pattern
            .as_ref()
            .and_then(|p| self.deciding.get(p))
            .map(|(l, ids)| (Some(*l), ids.clone()))
            .unwrap_or((None, vec![]));
        let over: Vec<String> = self
            .deciding
            .keys()
            .filter(|p| Some(*p) != pattern.as_ref())
            .filter(|p| *p == "*" || p.strip_suffix('/').is_some_and(|s| channel.starts_with(&format!("{s}/")) || channel == s) || *p == channel)
            .cloned()
            .collect();
        json!({
            "channel": channel,
            "pattern": pattern,
            "over": over,
            "level": level,
            "grants": grants.iter().filter(|g| ids.contains(&g.id)).map(Grant::view).collect::<Vec<_>>(),
            "capped": null,
            "can": can,
        })
    }
}

/// A token the board accepts, kept as its SHA-256 alone.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Token {
    pub id: String,
    /// What the owner called it: the machine or tool it is for.
    #[serde(default)]
    pub label: String,
    pub principal: Principal,
    pub hash: String,
    pub created: String,
}

pub fn hash(secret: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(secret.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

/// 32 random bytes, base64url without padding: 43 characters, as Board's claim tokens are.
pub fn secret() -> String {
    use base64::Engine;
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(bytes)
}

/// Who besides the owner reads `channel`, by name, as the editor warns.
pub fn readers(channel: &str, grants: &[Grant], guests: &[Principal]) -> Vec<String> {
    let everyone = Principal { id: "\u{0}everyone".into(), handle: String::new(), name: String::new(), owner: false };
    if Access::of(&everyone, grants).can("read", channel) {
        return vec!["anyone with a Carbon Board token".to_owned()];
    }
    guests.iter().filter(|g| Access::of(g, grants).can("read", channel)).map(|g| g.name.clone()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grant(id: &str, who: Who, can: &[(&str, Can)]) -> Grant {
        Grant { id: id.into(), principals: vec![who], can: can.iter().map(|(p, c)| (p.to_string(), c.clone())).collect(), by: None, at: None }
    }

    #[test]
    fn the_most_specific_pattern_decides_then_the_closest_principal() {
        let ada = Principal::guest("Ada").unwrap();
        let grants = vec![
            grant("g1", Who::Everyone, &[("*", Can::Some(vec!["read".into()]))]),
            grant("g2", Who::Everyone, &[("vault/", Can::Some(vec![]))]),
            grant("g3", Who::User { id: ada.id.clone() }, &[("vault/", Can::Some(vec!["post".into()]))]),
        ];
        let access = Access::of(&ada, &grants);
        assert!(access.can("read", "team"));
        // The subtree beats `*`, and Ada's own grant beats everyone's there: post, and no read.
        assert!(access.can("post", "vault/keys") && !access.can("read", "vault/keys"));
        assert!(Access::of(&Principal::owner(), &grants).can("manage", "vault/keys"));
        assert_eq!(readers("team", &grants, &[ada.clone()]), vec!["anyone with a Carbon Board token"]);
        assert!(readers("vault/keys", &grants, &[ada]).is_empty());
    }

    #[test]
    fn nothing_is_shared_without_a_grant() {
        let ada = Principal::guest("Ada").unwrap();
        assert!(!Access::of(&ada, &[]).can("read", "carbon/triage"));
        assert!(readers("carbon/triage", &[], &[ada]).is_empty());
    }
}
