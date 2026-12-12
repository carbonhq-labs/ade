const BARE = new Set(["claude", "codex", "pi", "fx", "grok", "vibe-acp", "vibe", "gh"]);

/// A `Command::new` of an agent CLI, or of `gh`, by its bare name.
export type BareSpawn = { line: number; name: string };

/// `Command::new("claude")` and the same for the other agent CLIs and `gh`.
///
/// A bundled app inherits launchd's PATH, which does not contain them, so the
/// spawn has to go through `binpath`. `git` is on that PATH and is not checked.
/// Comments, string literals and byte strings are not spawns.
export function bareAgentSpawns(source: string): BareSpawn[] {
  const found: BareSpawn[] = [];
  let i = 0;
  while (i < source.length) {
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (source.startsWith("Command", i) && boundaryBefore(source, i)) {
      const name = spawnedName(source, i + "Command".length);
      if (name !== null && BARE.has(name)) {
        found.push({ line: source.slice(0, i).split("\n").length, name });
      }
      i += "Command".length;
      continue;
    }
    i++;
  }
  return found;
}

/// The string literal passed to `Command::new`, read from just after
/// `Command`. Rust allows whitespace and comments between every token.
function spawnedName(source: string, i: number): string | null {
  i = skipTrivia(source, i);
  if (!source.startsWith("::", i)) return null;
  i = skipTrivia(source, i + 2);
  if (!source.startsWith("new", i)) return null;
  i = skipTrivia(source, i + 3);
  if (source[i] !== "(") return null;
  i = skipTrivia(source, i + 1);
  // A byte or C string is not an `OsStr`, so only plain and raw strings spawn.
  const literal = stringLiteral(source, i);
  return literal && literal.prefix === "" ? literal.value : null;
}

function skipTrivia(source: string, i: number): number {
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i++;
      continue;
    }
    const end = commentEnd(source, i);
    if (end === -1) return i;
    i = end;
  }
  return i;
}

function boundaryBefore(source: string, i: number): boolean {
  if (i === 0) return true;
  return !/[A-Za-z0-9_]/.test(source[i - 1]);
}

/// Comments and literals are not code. Returns `i` when `i` is code.
function skipNonCode(source: string, i: number): number {
  const comment = commentEnd(source, i);
  if (comment !== -1) return comment;
  const literal = stringLiteral(source, i);
  if (literal) return literal.end;
  if (source[i] === "b" && source[i + 1] === "'" && boundaryBefore(source, i)) {
    const byteChar = charOrLifetimeEnd(source, i + 1);
    if (byteChar !== -1) return byteChar;
  }
  if (boundaryBefore(source, i)) {
    const charLit = charOrLifetimeEnd(source, i);
    if (charLit !== -1) return charLit;
  }
  return i;
}

/// End of a line or block comment starting at `i`, or -1. Block comments nest.
function commentEnd(source: string, i: number): number {
  if (source[i] !== "/") return -1;
  if (source[i + 1] === "/") {
    while (i < source.length && source[i] !== "\n") i++;
    return i;
  }
  if (source[i + 1] !== "*") return -1;
  let depth = 1;
  i += 2;
  while (i < source.length && depth > 0) {
    if (source[i] === "/" && source[i + 1] === "*") {
      depth++;
      i += 2;
      continue;
    }
    if (source[i] === "*" && source[i + 1] === "/") {
      depth--;
      i += 2;
      continue;
    }
    i++;
  }
  return i;
}

type StringLiteral = { end: number; prefix: string; value: string | null };

/// A string literal starting at `i` — `"…"`, `r"…"`, `r#"…"#` with any number
/// of hashes, and each of those behind a `b` or `c` prefix — or null. `value`
/// is the decoded text, or null for a literal that never closes or holds an
/// escape Rust rejects. Ordinary strings span lines, as Rust's do.
function stringLiteral(source: string, i: number): StringLiteral | null {
  let j = i;
  let prefix = "";
  if (source[j] === "b" || source[j] === "c") prefix = source[j++];
  const raw = source[j] === "r";
  if ((prefix || raw) && !boundaryBefore(source, i)) return null;
  if (raw) {
    j++;
    let hashes = 0;
    while (source[j] === "#") {
      hashes++;
      j++;
    }
    if (source[j] !== '"') return null;
    const start = j + 1;
    const close = '"' + "#".repeat(hashes);
    const stop = source.indexOf(close, start);
    if (stop === -1) return { end: source.length, prefix, value: null };
    return { end: stop + close.length, prefix, value: source.slice(start, stop) };
  }
  if (source[j] !== '"') return null;
  j++;
  let value: string | null = "";
  while (j < source.length) {
    const c = source[j];
    if (c === '"') return { end: j + 1, prefix, value };
    if (c !== "\\") {
      if (value !== null) value += c;
      j++;
      continue;
    }
    const escape = readEscape(source, j);
    if (escape.text === null) value = null;
    else if (value !== null) value += escape.text;
    j = escape.end;
  }
  return { end: source.length, prefix, value: null };
}

const SIMPLE_ESCAPES: Record<string, string> = {
  n: "\n",
  r: "\r",
  t: "\t",
  "\\": "\\",
  "0": "\0",
  "'": "'",
  '"': '"',
};

/// The escape at the backslash `i` in an ordinary string. `text` is null for
/// one Rust rejects, so `"\q"` can never be read as a name.
function readEscape(source: string, i: number): { end: number; text: string | null } {
  const kind = source[i + 1];
  if (kind === undefined) return { end: source.length, text: null };
  if (kind in SIMPLE_ESCAPES) return { end: i + 2, text: SIMPLE_ESCAPES[kind] };
  if (kind === "\n" || (kind === "\r" && source[i + 2] === "\n")) {
    let j = i + (kind === "\r" ? 3 : 2);
    while (j < source.length && /[ \t\n\r]/.test(source[j])) j++;
    return { end: j, text: "" };
  }
  if (kind === "x") {
    const hex = source.slice(i + 2, i + 4);
    const ok = /^[0-7][0-9A-Fa-f]$/.test(hex);
    return { end: i + 2 + hex.length, text: ok ? String.fromCharCode(parseInt(hex, 16)) : null };
  }
  if (kind === "u" && source[i + 2] === "{") {
    const close = source.indexOf("}", i + 3);
    if (close === -1) return { end: i + 3, text: null };
    const digits = source.slice(i + 3, close).replaceAll("_", "");
    const code = /^[0-9A-Fa-f]{1,6}$/.test(digits) ? parseInt(digits, 16) : -1;
    const valid = code >= 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return { end: close + 1, text: valid ? String.fromCodePoint(code) : null };
  }
  return { end: i + 2, text: null };
}

/// End of a `'x'`, `'"'`, `'\n'` or `'lifetime` starting at `i`, or -1.
/// A character's quote must not open a string and hide the rest of the line.
function charOrLifetimeEnd(source: string, i: number): number {
  if (source[i] !== "'") return -1;
  const next = source[i + 1];
  if (next === undefined) return -1;
  if (/[A-Za-z_]/.test(next)) {
    let j = i + 2;
    while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j++;
    return j;
  }
  if (next === "\\") {
    let j = i + 2;
    if (source[j] === "x") j = i + 5;
    else if (source[j] === "u" && source[j + 1] === "{") {
      j += 2;
      while (j < source.length && source[j] !== "}") j++;
      j++;
    } else j++;
    return source[j] === "'" ? j + 1 : -1;
  }
  return source[i + 2] === "'" ? i + 3 : -1;
}
