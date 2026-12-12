//! Carbon things a Board message mentions: Pages, issues, Board tasks and threads,
//! canvases, MCP servers, skills, sessions and Atoms. A mention travels in the text as a
//! Markdown link, `[Title](carbon://<kind>/<id>)`, so every Board client still reads it
//! as words. The composer's picker searches here, and a woken Atom's prompt carries
//! each mention resolved again on the server, since a title can change after posting.
use serde::Serialize;
use std::{collections::HashSet, time::Duration};

pub(crate) const SCHEME: &str = "carbon://";
/// Kinds the picker offers, in the order it groups them.
pub(crate) const KINDS: &[&str] = &["page", "issue", "task", "thread", "canvas", "mcp", "skill", "session", "atom"];
/// Mentions resolved per message: a message naming more is cut, never refused.
const RESOLVE_MAX: usize = 20;
/// Picks the picker offers per kind.
const PER_KIND: usize = 6;
/// The longest the picker waits on Linear before answering without issues.
const ISSUE_WAIT: Duration = Duration::from_secs(3);

/// One Carbon thing, as the picker lists it and as an Atom's prompt names it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Reference {
    pub kind: String,
    pub id: String,
    pub title: String,
    /// Where it lives: a channel, a project, a server's source.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// How an agent reaches it: a URL, a file path or a `carbon` command.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// A mention as written in a message: its kind, its id, and the label it was posted with.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Mention {
    pub kind: String,
    pub id: String,
    pub label: String,
    /// An issue's URL, carried in the link since a mention must open without a network.
    pub url: Option<String>,
}

fn decode(s: &str) -> String {
    super::http::percent_decode(s)
}

/// Every `[label](carbon://kind/id)` in `text`, once each, in order. Unknown kinds are
/// skipped, so a link someone typed by hand cannot name something Carbon never offered.
pub(crate) fn parse(text: &str) -> Vec<Mention> {
    let mut out: Vec<Mention> = Vec::new();
    let mut rest = text;
    while let Some(at) = rest.find(&format!("]({SCHEME}")) {
        let (before, after) = rest.split_at(at);
        let href_start = 2 + SCHEME.len();
        let Some(close) = after[href_start..].find(')') else { break };
        let href = &after[href_start..href_start + close];
        rest = &after[href_start + close..];
        let label = label_before(before);
        let (path, query) = href.split_once('?').unwrap_or((href, ""));
        let Some((kind, id)) = path.split_once('/') else { continue };
        if !KINDS.contains(&kind) || id.is_empty() {
            continue;
        }
        let url = query
            .split('&')
            .find_map(|pair| pair.strip_prefix("url="))
            .map(decode)
            .filter(|u| u.starts_with("https://") || u.starts_with("http://"));
        let mention = Mention { kind: kind.to_owned(), id: decode(id), label: label.trim().to_owned(), url };
        if !out.iter().any(|m| m.kind == mention.kind && m.id == mention.id) {
            out.push(mention);
        }
    }
    out
}

/// The link text ending at the end of `before`: back to the `[` no backslash escapes,
/// with the composer's escapes taken off again.
fn label_before(before: &str) -> String {
    let bytes = before.as_bytes();
    let open = (0..bytes.len()).rev().find(|&i| bytes[i] == b'[' && (i == 0 || bytes[i - 1] != b'\\'));
    open.map(|i| before[i + 1..].replace("\\[", "[").replace("\\]", "]")).unwrap_or_default()
}

fn first_line(text: &str) -> String {
    let line = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or_default();
    let mut out: String = line.chars().take(80).collect();
    if line.chars().count() > 80 {
        out.push('…');
    }
    out
}

fn matches(query: &str, fields: &[&str]) -> bool {
    query.is_empty() || fields.iter().any(|f| f.to_lowercase().contains(query))
}

/// The board's tasks and thread roots the owner reads, newest first.
fn board_items(query: &str) -> Vec<Reference> {
    let Some(engine) = super::engine() else { return vec![] };
    let state = engine.lock();
    let (mut tasks, mut threads) = (Vec::new(), Vec::new());
    let mut newest: Vec<_> = state.messages.values().collect();
    newest.sort_by_key(|m| std::cmp::Reverse(m.id));
    for m in newest {
        if m.deleted || m.re.is_some() || state.archived(&m.channel) {
            continue;
        }
        let title = first_line(&m.text);
        if !matches(query, &[&title, &m.channel, &m.id.to_string()]) {
            continue;
        }
        let item = Reference {
            kind: if m.task.is_some() { "task" } else { "thread" }.into(),
            id: m.id.to_string(),
            title: if title.is_empty() { format!("#{}", m.id) } else { title },
            detail: Some(m.channel.clone()),
            link: Some(format!("carbon board read {}", m.id)),
        };
        let list = if m.task.is_some() { &mut tasks } else { &mut threads };
        if list.len() < PER_KIND {
            list.push(item);
        }
        if tasks.len() >= PER_KIND && threads.len() >= PER_KIND {
            break;
        }
    }
    tasks.into_iter().chain(threads).collect()
}

async fn pages(query: &str) -> Vec<Reference> {
    let Ok(pages) = crate::pages::list_pages((!query.is_empty()).then(|| query.to_owned()), None, None).await else { return vec![] };
    pages.into_iter().take(PER_KIND).map(|p| page(&p.id, &p.title)).collect()
}

fn page(id: &str, title: &str) -> Reference {
    Reference { kind: "page".into(), id: id.into(), title: title.into(), detail: None, link: Some(format!("carbon pages read {id} --markdown")) }
}

async fn issues(query: &str) -> Vec<Reference> {
    if query.is_empty() || crate::issues::read_key().await.is_none() {
        return vec![];
    }
    let ask = crate::issues::IssueQuery {
        text: Some(query.to_owned()),
        scope: crate::issues::IssueScope::All,
        ..Default::default()
    };
    let Ok(Ok(found)) = tokio::time::timeout(ISSUE_WAIT, crate::issues::list_issues(ask, PER_KIND)).await else { return vec![] };
    found
        .into_iter()
        .map(|i| Reference { kind: "issue".into(), id: i.identifier, title: i.title, detail: i.team, link: Some(i.url) })
        .collect()
}

async fn canvases(query: &str) -> Vec<Reference> {
    let Ok(projects) = crate::projects::list_projects().await else { return vec![] };
    let mut out = Vec::new();
    for project in projects {
        let Ok(library) = crate::canvas_library::list(project.path.clone()).await else { continue };
        for (folder, name) in library.live() {
            if out.len() >= PER_KIND {
                return out;
            }
            if !matches(query, &[&name, &folder, &project.name]) {
                continue;
            }
            let path = std::path::Path::new(&project.path).join("canvases").join(&folder).join(format!("{name}.canvas.json"));
            let path = path.to_string_lossy().into_owned();
            out.push(Reference { kind: "canvas".into(), id: path.clone(), title: name, detail: Some(project.name.clone()), link: Some(path) });
        }
    }
    out
}

async fn mcp_servers(query: &str) -> Vec<Reference> {
    let Ok(sources) = crate::mcp_servers::list_mcp_servers().await else { return vec![] };
    sources
        .into_iter()
        .flat_map(|source| {
            let label = source.label.clone().unwrap_or_else(|| source.path.clone());
            let id = source.id;
            source.servers.into_iter().map(move |server| (format!("{id}\n{}", server.name), server.name, label.clone()))
        })
        .filter(|(_, name, from)| matches(query, &[name, from]))
        .take(PER_KIND)
        // Keyed like Settings' row, source and name, since two files can each hold a `github`.
        .map(|(id, name, from)| Reference { kind: "mcp".into(), id, title: name, detail: Some(from), link: None })
        .collect()
}

async fn skills(query: &str) -> Vec<Reference> {
    let Ok(listing) = crate::skills::list_skills(Some(false)).await else { return vec![] };
    let mut seen = HashSet::new();
    listing
        .roots
        .into_iter()
        .flat_map(|root| root.skills)
        .filter(|s| matches(query, &[&s.name, &s.description]) && seen.insert(s.path.clone()))
        .take(PER_KIND)
        .map(|s| skill(&s.path, &s.name, Some(s.description)))
        .collect()
}

fn skill(path: &str, name: &str, description: Option<String>) -> Reference {
    let file = std::path::Path::new(path);
    let link = if file.is_dir() { file.join("SKILL.md") } else { file.to_owned() };
    Reference {
        kind: "skill".into(),
        id: path.into(),
        title: name.into(),
        detail: description.filter(|d| !d.is_empty()).map(|d| first_line(&d)),
        link: Some(link.to_string_lossy().into_owned()),
    }
}

async fn sessions(query: &str) -> Vec<Reference> {
    let Ok(index) = crate::store::read_index().await else { return vec![] };
    index
        .into_iter()
        .rev()
        .filter(|s| matches(query, &[&s.title, &s.session_id, &s.project_path]))
        .take(PER_KIND)
        .map(|s| session(&s.session_id, &s.title, &s.cwd))
        .collect()
}

fn session(id: &str, title: &str, cwd: &str) -> Reference {
    Reference { kind: "session".into(), id: id.into(), title: title.into(), detail: Some(cwd.into()), link: Some(format!("carbon session ls --json, session id {id}")) }
}

async fn atoms(query: &str) -> Vec<Reference> {
    crate::atoms::board::roster()
        .await
        .into_iter()
        .filter(|a| matches(query, &[&a.name, &a.profile]))
        .take(PER_KIND)
        .map(atom)
        .collect()
}

fn atom(a: crate::atoms::board::BoardAtom) -> Reference {
    Reference {
        kind: "atom".into(),
        link: a.channel.as_ref().map(|c| format!("Board channel {c}")),
        detail: Some(format!("@{}", a.profile)),
        id: a.id,
        title: a.name,
    }
}

/// What the picker offers for `query`, every kind searched at once. A kind that fails,
/// like Linear offline, offers nothing rather than failing the rest.
pub(crate) async fn search(query: &str) -> Vec<Reference> {
    let query = query.trim().to_lowercase();
    let q = query.as_str();
    let (pages, issues, canvases, mcp, skills, sessions, atoms) =
        tokio::join!(pages(q), issues(q), canvases(q), mcp_servers(q), skills(q), sessions(q), atoms(q));
    let board = board_items(q);
    [pages, issues, board, canvases, mcp, skills, sessions, atoms].into_iter().flatten().collect()
}

/// Whom a message's mentions are resolved for, so its prompt carries nothing its writer
/// couldn't read. A mention resolved for nobody keeps the label and id it was posted with.
pub(crate) struct Readers<'a> {
    /// The board the message came from: its tasks and threads are looked up there alone.
    pub board: Option<&'a dyn super::backend::Board>,
    /// Who must all be able to read a task or thread before its title and channel are
    /// shown: the writer and the recipient.
    pub principals: Vec<String>,
    /// Whether Carbon's own items (Pages, sessions, skills…) are looked up: only for the
    /// user writing as themselves, since nobody else holds any authority over them.
    pub local: bool,
}

/// A mention as it stands now, as far as `readers` may see it. Anything gone, unknown or
/// out of their reach keeps its posted label and id, so the prompt still says what the
/// writer meant.
async fn resolve_one(readers: &Readers<'_>, m: &Mention) -> Reference {
    let fallback = || Reference { kind: m.kind.clone(), id: m.id.clone(), title: m.label.clone(), detail: None, link: m.url.clone() };
    if matches!(m.kind.as_str(), "task" | "thread") {
        let Some(board) = readers.board else { return fallback() };
        return match board.mentioned(&m.id, &readers.principals).await {
            Some((text, channel)) => Reference {
                kind: m.kind.clone(),
                id: m.id.clone(),
                title: first_line(&text),
                detail: Some(channel),
                link: Some(format!("carbon board read {}", m.id)),
            },
            None => fallback(),
        };
    }
    if !readers.local {
        return fallback();
    }
    match m.kind.as_str() {
        "page" => match crate::pages::read_page(m.id.clone()).await {
            Ok(p) => page(&p.id, &p.title),
            Err(_) => fallback(),
        },
        "canvas" => Reference { link: Some(m.id.clone()), ..fallback() },
        "skill" => skill(&m.id, &m.label, None),
        "session" => match crate::store::get_session_index_item(&m.id).await {
            Ok(Some(s)) => session(&s.session_id, &s.title, &s.cwd),
            _ => fallback(),
        },
        "atom" => crate::atoms::board::roster().await.into_iter().find(|a| a.id == m.id).map(atom).unwrap_or_else(fallback),
        _ => fallback(),
    }
}

/// Every mention in `text`, resolved for `readers`, up to [`RESOLVE_MAX`].
pub(crate) async fn resolve(readers: &Readers<'_>, text: &str) -> Vec<Reference> {
    let mut out = Vec::new();
    for m in parse(text).iter().take(RESOLVE_MAX) {
        out.push(resolve_one(readers, m).await);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_are_read_back_out_of_markdown_once_each() {
        let text = "See [Q3 roadmap](carbon://page/01JPAGE) and [CBN-12 Fix login](carbon://issue/CBN-12?url=https%3A%2F%2Flinear.app%2Fx%2Fissue%2FCBN-12), \
            [Roadmap again](carbon://page/01JPAGE), [Board](carbon://canvas/%2FUsers%2Fa%2Fp%2Fcanvases%2FBoard.canvas.json), \
            [evil](carbon://shell/rm), [plain](https://example.com) and [js](carbon://issue/X-1?url=javascript%3Aalert(1)).";
        let found = parse(text);
        let ids: Vec<(&str, &str)> = found.iter().map(|m| (m.kind.as_str(), m.id.as_str())).collect();
        assert_eq!(ids, [("page", "01JPAGE"), ("issue", "CBN-12"), ("canvas", "/Users/a/p/canvases/Board.canvas.json"), ("issue", "X-1")]);
        assert_eq!(found[0].label, "Q3 roadmap");
        assert_eq!(found[1].url.as_deref(), Some("https://linear.app/x/issue/CBN-12"));
        assert_eq!(found[3].url, None, "only a web link opens an issue");
        assert_eq!(parse(r"[Plan \[draft\] v2](carbon://page/p)")[0].label, "Plan [draft] v2");
    }

    #[test]
    fn every_link_the_guides_show_reads_back_as_its_kind_and_id() {
        let guides = [("SKILL.md", include_str!("../../../../cli/skill/SKILL.md")), ("ATOM.md", include_str!("../atoms/ATOM.md"))];
        let wanted = [
            ("session", "01a25d0f-2165-75e7-8bd4-4e371f18d308"),
            ("page", "01JPAGE7Z3K"),
            ("canvas", "/Users/me/app/canvases/Board.canvas.json"),
            ("issue", "CBN-12"),
            ("task", "43"),
            ("thread", "42"),
            ("atom", "01a24c03"),
            ("mcp", "carbon:\ngithub"),
            ("skill", "/Users/me/.claude/skills/carbon"),
        ];
        for (name, guide) in guides {
            let found: Vec<(String, String)> = parse(guide).into_iter().map(|m| (m.kind, m.id)).collect();
            for (kind, id) in wanted {
                assert!(found.iter().any(|(k, i)| k == kind && i == id), "{name}'s {kind} example reads back as {found:?}");
            }
        }
        assert_eq!(KINDS.len(), wanted.len(), "every kind has an example");
    }
}
