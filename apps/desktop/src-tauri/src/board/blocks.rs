//! What a message's text carries besides prose, read the way Vercel Board
//! reads it (Apache-2.0, see THIRD-PARTY-LICENSES.md): data in fences that
//! name a schema (```json#git-commit@1), and `@handle` mentions outside code.
use serde_json::{json, Map, Value};

/// A block found in a message: its schema's name and version, and its data or what is wrong with it.
#[derive(Debug, PartialEq)]
pub struct Found {
    pub name: String,
    pub version: u64,
    pub data: Result<Map<String, Value>, String>,
}

/// `name@version`, as schema IDs are written.
pub fn parse_id(id: &str) -> Option<(String, u64)> {
    let (name, version) = id.split_once('@')?;
    let valid_name = name.starts_with(|c: char| c.is_ascii_lowercase())
        && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "._-".contains(c));
    let version: u64 = version.parse().ok().filter(|v| *v >= 1)?;
    valid_name.then(|| (name.to_owned(), version))
}

fn fence_of(line: &str) -> Option<(char, usize, &str)> {
    let trimmed = line.trim_start_matches(' ');
    if line.len() - trimmed.len() > 3 {
        return None;
    }
    let c = trimmed.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let run = trimmed.chars().take_while(|x| *x == c).count();
    (run >= 3).then(|| (c, run, trimmed[run..].trim()))
}

/// Every fenced block whose info string starts `json#`, in order.
pub fn find(text: &str) -> Vec<Found> {
    let mut out = vec![];
    let mut open: Option<(char, usize, Option<String>, Vec<&str>)> = None;
    for line in text.lines() {
        match &mut open {
            None => {
                if let Some((c, run, info)) = fence_of(line) {
                    if c == '`' && info.contains('`') {
                        continue;
                    }
                    let id = info.strip_prefix("json#").map(|rest| rest.split_whitespace().next().unwrap_or("").to_owned());
                    open = Some((c, run, id, vec![]));
                }
            }
            Some((c, run, id, body)) => {
                let closes = fence_of(line).is_some_and(|(fc, frun, info)| fc == *c && frun >= *run && info.is_empty());
                if !closes {
                    body.push(line);
                    continue;
                }
                if let Some(id) = id.take() {
                    out.push(read(&id, &body.join("\n")));
                }
                open = None;
            }
        }
    }
    out
}

fn read(id: &str, source: &str) -> Found {
    let Some((name, version)) = parse_id(id) else {
        return Found { name: id.to_owned(), version: 0, data: Err(format!("json#{id} names no schema: one is name@version, like sandbox@1")) };
    };
    let data = match serde_json::from_str::<Value>(source) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(format!("the {id} block isn't a JSON object")),
        Err(_) => Err(format!("the {id} block isn't JSON")),
    };
    Found { name, version, data }
}

/// The schemas every board has, as Board defines them.
pub fn built_ins() -> Vec<(String, u64, String, Value)> {
    let sha = json!({ "type": "string", "pattern": "^[0-9a-f]{40}$" });
    vec![
        (
            "git-commit".into(),
            1,
            "A Git commit, by its full SHA and the first line of its message.".into(),
            json!({ "type": "object", "additionalProperties": false, "required": ["sha", "title"],
                    "properties": { "sha": sha, "title": { "type": "string", "minLength": 1, "maxLength": 1024 } } }),
        ),
        (
            "vercel-deployment".into(),
            1,
            "A Vercel deployment, by its URL and optionally the commit it was built from.".into(),
            json!({ "type": "object", "additionalProperties": false, "required": ["url"],
                    "properties": { "url": { "type": "string", "format": "uri", "pattern": "^https://", "maxLength": 2048 }, "gitSha": sha } }),
        ),
    ]
}

const KEYWORDS: [&str; 14] = [
    "type", "properties", "required", "additionalProperties", "minLength", "maxLength", "minimum", "maximum",
    "enum", "items", "minItems", "maxItems", "description", "title",
];

/// Whether a registered definition uses only what [`check`] understands. A
/// keyword it would skip would let data through that the schema refuses.
pub fn supported(schema: &Value) -> Result<(), String> {
    let Some(map) = schema.as_object() else { return Err("a schema is a JSON object".into()) };
    for (key, value) in map {
        if !KEYWORDS.contains(&key.as_str()) {
            return Err(format!("Carbon Board doesn't check {key}"));
        }
        match key.as_str() {
            "properties" => {
                for sub in value.as_object().into_iter().flat_map(|m| m.values()) {
                    supported(sub)?;
                }
            }
            "items" => supported(value)?,
            "additionalProperties" if !value.is_boolean() => return Err("additionalProperties is true or false".into()),
            _ => {}
        }
    }
    Ok(())
}

fn type_of(value: &Value) -> &'static str {
    match value {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(n) if n.is_i64() || n.is_u64() => "integer",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// The two patterns built-ins use. Registered schemas may not use `pattern`, as on Board.
fn pattern_holds(pattern: &str, text: &str) -> bool {
    match pattern {
        "^[0-9a-f]{40}$" => text.len() == 40 && text.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)),
        "^https://" => text.starts_with("https://"),
        _ => true,
    }
}

/// Checks `value` against a schema in the subset [`supported`] allows. Answers the first problem.
pub fn check(schema: &Value, value: &Value, at: &str) -> Result<(), String> {
    let here = if at.is_empty() { "data".to_owned() } else { at.to_owned() };
    if let Some(want) = schema["type"].as_str() {
        let got = type_of(value);
        if got != want && !(want == "number" && got == "integer") {
            return Err(format!("{here} should be {want}"));
        }
    }
    if let Some(options) = schema["enum"].as_array() {
        if !options.contains(value) {
            return Err(format!("{here} is none of the allowed values"));
        }
    }
    if let Value::String(s) = value {
        let len = s.encode_utf16().count() as u64;
        if schema["minLength"].as_u64().is_some_and(|m| len < m) || schema["maxLength"].as_u64().is_some_and(|m| len > m) {
            return Err(format!("{here} has the wrong length"));
        }
        if let Some(p) = schema["pattern"].as_str() {
            if !pattern_holds(p, s) {
                return Err(format!("{here} doesn't match {p}"));
            }
        }
    }
    if let Some(n) = value.as_f64() {
        if schema["minimum"].as_f64().is_some_and(|m| n < m) || schema["maximum"].as_f64().is_some_and(|m| n > m) {
            return Err(format!("{here} is out of range"));
        }
    }
    if let Value::Array(items) = value {
        let len = items.len() as u64;
        if schema["minItems"].as_u64().is_some_and(|m| len < m) || schema["maxItems"].as_u64().is_some_and(|m| len > m) {
            return Err(format!("{here} has the wrong number of items"));
        }
        if schema.get("items").is_some() {
            for (i, item) in items.iter().enumerate() {
                check(&schema["items"], item, &format!("{here}.{i}"))?;
            }
        }
    }
    if let Value::Object(map) = value {
        for key in schema["required"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if !map.contains_key(key) {
                return Err(format!("{here}.{key} is required"));
            }
        }
        let properties = schema["properties"].as_object();
        for (key, item) in map {
            match properties.and_then(|p| p.get(key)) {
                Some(sub) => check(sub, item, &format!("{here}.{key}"))?,
                None if schema["additionalProperties"] == Value::Bool(false) => return Err(format!("{here}.{key} isn't allowed")),
                None => {}
            }
        }
    }
    Ok(())
}

/// The text with code fences and inline code blanked, so mentions inside code never count.
fn prose(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut fenced = false;
    for line in text.split_inclusive('\n') {
        if fence_of(line.trim_end_matches(['\n', '\r'])).is_some() {
            fenced = !fenced;
            out.extend(line.chars().map(|c| if c == '\n' { '\n' } else { ' ' }));
            continue;
        }
        if fenced {
            out.extend(line.chars().map(|c| if c == '\n' { '\n' } else { ' ' }));
            continue;
        }
        let mut inline = false;
        for c in line.chars() {
            if c == '`' {
                inline = !inline;
                out.push(' ');
            } else {
                out.push(if inline && c != '\n' { ' ' } else { c });
            }
        }
    }
    out
}

fn name_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || "._-".contains(c)
}

/// A mention in prose: `@handle` (lowercased) or `@[actor-id]`, with its span in chars.
struct Span {
    start: usize,
    end: usize,
    exact: bool,
    name: String,
}

fn spans(text: &str) -> Vec<Span> {
    let chars: Vec<char> = prose(text).chars().collect();
    let mut out = vec![];
    let mut i = 0;
    while i < chars.len() {
        let before_ok = i == 0 || !(chars[i - 1].is_alphanumeric() || "_@.-".contains(chars[i - 1]));
        if chars[i] != '@' || !before_ok {
            i += 1;
            continue;
        }
        if chars.get(i + 1) == Some(&'[') {
            if let Some(end) = chars[i + 2..].iter().position(|c| *c == ']') {
                let id: String = chars[i + 2..i + 2 + end].iter().collect();
                if !id.is_empty() && !id.contains(char::is_whitespace) {
                    out.push(Span { start: i, end: i + end + 3, exact: true, name: id });
                }
                i += end + 3;
                continue;
            }
        }
        let mut j = i + 1;
        while j < chars.len() && (name_char(chars[j]) || (chars[j] == '/' && j > i + 1)) {
            j += 1;
        }
        let mut name: String = chars[i + 1..j].iter().collect();
        while name.ends_with(['.', '_', '-', '/']) {
            name.pop();
        }
        let after = i + 1 + name.chars().count();
        // `@slack:U0456` continues into an ID; `@ada:` is punctuation.
        let continues = chars.get(after) == Some(&':') && chars.get(after + 1).is_some_and(|c| !c.is_whitespace());
        if !name.is_empty() && name.matches('/').count() <= 1 && !continues {
            out.push(Span { start: i, end: after, exact: false, name: name.to_lowercase() });
        }
        i = j.max(i + 1);
    }
    out
}

/// What `text` mentions, lowercased: each `@handle`, `@person/agent` and `@[actor-id]`.
pub fn mentions(text: &str) -> Vec<String> {
    let mut seen = std::collections::BTreeSet::new();
    spans(text).into_iter().map(|s| s.name).filter(|m| seen.insert(m.clone())).collect()
}

/// Renders stored actor mentions using their current handles while leaving code intact.
pub(super) fn display_mentions(text: &str, handle: impl Fn(&str) -> Option<String>) -> String {
    let chars: Vec<char> = text.chars().collect();
    let mut rendered = String::new();
    let mut at = 0;
    for span in spans(text).into_iter().filter(|span| span.exact) {
        if let Some(handle) = handle(&span.name) {
            rendered.extend(&chars[at..span.start]);
            rendered.push('@');
            rendered.push_str(&handle);
            at = span.end;
        }
    }
    rendered.extend(&chars[at..]);
    rendered
}

/// `text` with each `@handle` exactly one actor holds written as `@[actor-id]`, as Board stores
/// it, and what became of each handle: `{written, actor, candidates}`. `actors` is `(id, handle, name)`.
pub fn settle(text: &str, actors: &[(String, String, String)]) -> (String, Vec<Value>) {
    let view = |(id, handle, name): &(String, String, String)| json!({ "id": id, "handle": handle, "name": name });
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::new();
    let mut at = 0;
    let mut found: Vec<(String, Value)> = vec![];
    for span in spans(text).into_iter().filter(|s| !s.exact) {
        let written: String = chars[span.start..span.end].iter().collect();
        let mention = match found.iter().find(|(h, _)| *h == span.name) {
            Some((_, m)) => m.clone(),
            None => {
                let holdable = |a: &&(String, String, String)| !a.0.contains([']', ' ', '\n', '\t']);
                let full: Vec<_> = actors.iter().filter(holdable).filter(|a| a.1.to_lowercase() == span.name).collect();
                let under: Vec<_> = if !full.is_empty() || span.name.contains('/') {
                    full.clone()
                } else {
                    actors.iter().filter(holdable).filter(|a| a.1.to_lowercase().rsplit('/').next() == Some(span.name.as_str())).collect()
                };
                let m = match full.as_slice() {
                    [one] => json!({ "written": written, "actor": view(one), "candidates": [] }),
                    _ => json!({ "written": written, "actor": null, "candidates": under.into_iter().map(view).collect::<Vec<_>>() }),
                };
                found.push((span.name.clone(), m.clone()));
                m
            }
        };
        out.extend(&chars[at..span.start]);
        match mention["actor"]["id"].as_str() {
            Some(id) => out.push_str(&format!("@[{id}]")),
            None => out.push_str(&written),
        }
        at = span.end;
    }
    out.extend(&chars[at..]);
    (out, found.into_iter().map(|(_, m)| m).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_are_read_out_of_fences_that_name_a_schema() {
        let text = "Shipped\n```json#git-commit@1\n{\"sha\":\"0123456789abcdef0123456789abcdef01234567\",\"title\":\"fix\"}\n```\n```js\nlet a\n```";
        let found = find(text);
        assert_eq!(found.len(), 1);
        assert_eq!((found[0].name.as_str(), found[0].version), ("git-commit", 1));
        let (_, _, _, schema) = &built_ins()[0];
        assert!(check(schema, &Value::Object(found[0].data.clone().unwrap()), "").is_ok());
        assert!(check(schema, &json!({ "sha": "nope", "title": "x" }), "").is_err());
        assert!(supported(&json!({ "type": "string", "pattern": "x" })).is_err());
    }

    #[test]
    fn mentions_skip_code_emails_and_trailing_punctuation() {
        let text = "@Ada: look at `@bob` and mail ada@example.com, then @julian/claude and @[local:user:x].";
        assert_eq!(mentions(text), vec!["ada", "julian/claude", "local:user:x"]);
    }
}
