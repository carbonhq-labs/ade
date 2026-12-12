#!/usr/bin/env node
// Credits one release in CHANGELOG.md: its `### Contributors` line from git,
// and every roadmap vote line under its items from the roadmap's vote store.
//
//   pnpm credits [version] [--dry-run]
//
// The version defaults to tauri.conf.json's. Its range runs from the tag just
// below it to `v<version>` if tagged, else to HEAD, so it runs before the
// release commit as well as after. Written into the file so GitHub's release
// notes, the site and the app all read the same frozen numbers.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DESKTOP = fileURLToPath(new URL("..", import.meta.url));
const CHANGELOG = new URL("../CHANGELOG.md", import.meta.url);
const WEB_ENV = new URL("../../web/.env.local", import.meta.url);
const ROADMAP_ITEMS = new URL("../../web/src/app/roadmap/items.ts", import.meta.url);
const ROADMAP = "https://carbonhq.sh/roadmap";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const version =
  args.find((a) => !a.startsWith("--")) ??
  JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8")).version;

const git = (...a) => execFileSync("git", a, { cwd: DESKTOP, encoding: "utf8" });
const warn = (message) => console.warn(`credits: ${message}`);
const fail = (message) => {
  console.error(`credits: ${message}`);
  process.exit(1);
};

/// Semver order, prerelease below its release — the app's compareVersions.
function compareVersions(a, b) {
  const [ac, ap] = a.split(/-(.*)/s);
  const [bc, bp] = b.split(/-(.*)/s);
  const an = ac.split(".").map(Number);
  const bn = bc.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (an[i] ?? 0) - (bn[i] ?? 0);
    if (d) return d;
  }
  if (!ap || !bp) return (ap ? -1 : 0) + (bp ? 1 : 0);
  return ap.localeCompare(bp, undefined, { numeric: true });
}

/// The release's lines, from its `## ` heading to the next one.
function releaseBlock(lines) {
  const start = lines.findIndex((l) => l === `## ${version}` || l.startsWith(`## ${version} ·`));
  if (start < 0) fail(`CHANGELOG.md has no '## ${version}' section; write it first.`);
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return { start, end };
}

// Contributors.

const BOT = /\[bot\]|noreply@anthropic\.com|^(claude|codex|copilot|cursor agent)$/i;
const NOREPLY = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i;

function range() {
  const tags = git("tag", "-l", "v*")
    .split("\n")
    .filter((t) => /^v\d+\.\d+\.\d+(-.+)?$/.test(t))
    .map((t) => t.slice(1));
  const base = tags
    .filter((t) => compareVersions(t, version) < 0)
    .sort(compareVersions)
    .at(-1);
  if (!base) fail(`no tag below v${version} to count from.`);
  return [`v${base}`, tags.includes(version) ? `v${version}` : "HEAD"];
}

/// Every author and co-author of the range, with commit counts. `%aN`/`%aE`
/// honour a .mailmap, the git-native way to join one person's addresses.
function authors(base, head) {
  const log = git(
    "log",
    "--no-merges",
    "--format=%aN%x1f%aE%x1f%(trailers:key=Co-authored-by,valueonly,separator=%x1d)%x1e",
    `${base}..${head}`,
  );
  const people = new Map();
  const add = (name, email) => {
    if (!email || BOT.test(name) || BOT.test(email)) return;
    const key = email.toLowerCase();
    const person = people.get(key) ?? { name, email: key, commits: 0 };
    person.commits += 1;
    people.set(key, person);
  };
  for (const record of log.split("\x1e")) {
    const [name, email, trailers] = record.replace(/^\n/, "").split("\x1f");
    if (!email) continue;
    add(name.trim(), email.trim());
    for (const trailer of (trailers ?? "").split("\x1d")) {
      const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(trailer);
      if (m) add(m[1], m[2]);
    }
  }
  return [...people.values()];
}

/// The GitHub login behind an address: read off a noreply address, else asked
/// of GitHub, which matches a commit's author email to the account that
/// verified it. One request per address.
function login(email) {
  const noreply = NOREPLY.exec(email);
  if (noreply) return noreply[1];
  try {
    const found = execFileSync(
      "gh",
      ["api", `repos/{owner}/{repo}/commits?author=${encodeURIComponent(email)}&per_page=1`, "--jq", '.[0].author.login // ""'],
      { cwd: DESKTOP, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return found || null;
  } catch {
    return null;
  }
}

/// Logins by git name, from every noreply address in the whole history.
function loginsByName() {
  const byName = new Map();
  for (const line of git("log", "--all", "--format=%aN%x1f%aE").split("\n")) {
    const [name, email] = line.split("\x1f");
    const noreply = NOREPLY.exec(email ?? "");
    if (noreply && !BOT.test(name)) byName.set(name.toLowerCase(), noreply[1]);
  }
  return byName;
}

/// One entry per person, most commits first. An address GitHub cannot place
/// borrows the login of another address under the same git name, anywhere in
/// history, so a laptop's hostname address still credits its owner's account.
function credited(people) {
  for (const person of people) person.login = login(person.email);
  const byName = loginsByName();
  for (const person of people) if (person.login) byName.set(person.name.toLowerCase(), person.login);
  const totals = new Map();
  for (const person of people) {
    const handle = person.login ?? byName.get(person.name.toLowerCase());
    if (handle?.endsWith("[bot]")) continue;
    if (!handle) warn(`no GitHub account for ${person.name} <${person.email}>; credited by name.`);
    const id = handle ? `@${handle}` : person.name;
    totals.set(id, (totals.get(id) ?? 0) + person.commits);
  }
  return [...totals].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

/// Keeps every name already on the line, hand-added ones included, in their
/// order, and appends whoever git adds. Running twice changes nothing.
function creditLines(lines, names) {
  const { start, end } = releaseBlock(lines);
  const heading = lines.findIndex((l, i) => i > start && i < end && l.trim() === "### Contributors");
  if (heading < 0) {
    let last = end;
    while (last > start + 1 && lines[last - 1].trim() === "") last--;
    const tail = end < lines.length ? [""] : [];
    lines.splice(last, end - last, "", "### Contributors", "", names.join(", "), ...tail);
    return names;
  }
  let stop = lines.findIndex((l, i) => i > heading && i < end && /^#{2,3} /.test(l));
  if (stop < 0) stop = end;
  const body = lines.slice(heading + 1, stop).filter((l) => l.trim());
  const existing = body
    .flatMap((l) => l.replace(/^\s*-\s+/, "").split(","))
    .map((n) => n.trim())
    .filter(Boolean);
  const seen = new Set(existing.map((n) => n.toLowerCase()));
  const merged = [...existing, ...names.filter((n) => !seen.has(n.toLowerCase()))];
  const tail = stop < lines.length ? [""] : [];
  lines.splice(heading + 1, stop - heading - 1, "", merged.join(", "), ...tail);
  return merged;
}

// Votes.

const VOTE_LINE = /^(\s*)\[[^\]]*\]\((?:https:\/\/carbonhq\.sh)?\/roadmap#([\w-]+)\)\s*$/;

/// The roadmap's vote store, under the names Vercel or Upstash give it. Read
/// from the site's `.env.local` (`vercel env pull`) when the shell has none.
function store() {
  if (existsSync(WEB_ENV)) process.loadEnvFile(WEB_ENV);
  const url = (process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL)?.trim();
  const token = (process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN)?.trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : undefined;
}

/// Each card's voter count, the same `roadmap:votes:<id>` set the site writes.
async function voteCounts(ids) {
  const redis = store();
  if (!redis) return null;
  const response = await fetch(`${redis.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${redis.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(ids.map((id) => ["SCARD", `roadmap:votes:${id}`])),
  });
  if (!response.ok) fail(`the vote store answered ${response.status}.`);
  const replies = await response.json();
  return new Map(ids.map((id, i) => [id, Number(replies[i]?.result) || 0]));
}

/// Card ids the roadmap knows, so a typo fails here rather than shipping a
/// link to nothing with a zero beside it.
async function roadmapIds() {
  try {
    const { THEMES } = await import(ROADMAP_ITEMS.href);
    return new Set(THEMES.flatMap((theme) => theme.items.map((item) => item.art)));
  } catch {
    return null;
  }
}

async function countVotes(lines) {
  const { start, end } = releaseBlock(lines);
  const found = [];
  for (let i = start; i < end; i++) {
    const m = VOTE_LINE.exec(lines[i]);
    if (m) found.push({ line: i, indent: m[1], id: m[2] });
  }
  if (found.length === 0) return [];
  const known = await roadmapIds();
  for (const { id } of found)
    if (known && !known.has(id)) fail(`no roadmap card '${id}'. Ids are each item's \`art\` in roadmap/items.ts.`);
  const counts = await voteCounts([...new Set(found.map((f) => f.id))]);
  if (!counts) {
    warn("no vote store configured (KV_REST_API_URL / KV_REST_API_TOKEN); vote lines left as they are.");
    return [];
  }
  return found.map(({ line, indent, id }) => {
    const n = counts.get(id);
    lines[line] = `${indent}[${n} ${n === 1 ? "voter" : "voters"}](${ROADMAP}#${id})`;
    return `${id}: ${n}`;
  });
}

const before = readFileSync(CHANGELOG, "utf8");
const lines = before.split("\n");
const [base, head] = range();
const names = creditLines(lines, credited(authors(base, head)));
const votes = await countVotes(lines);
const after = lines.join("\n");

console.log(`credits ${version} (${base}..${head})`);
console.log(`  contributors: ${names.join(", ") || "none"}`);
if (votes.length) console.log(`  votes: ${votes.join(", ")}`);
if (dryRun) {
  console.log(after === before ? "  no change" : "  dry run; CHANGELOG.md left as it was");
} else if (after !== before) {
  writeFileSync(CHANGELOG, after);
  console.log("  written to CHANGELOG.md");
} else {
  console.log("  no change");
}
