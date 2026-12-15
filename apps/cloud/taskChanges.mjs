import * as util from "node:util";
import { Refusal, requireThat } from "./plans.mjs";

const limit = 200 * 1024;
const files = 100;
const tooLarge = "Keep task changes under 200 KB, including original files and the diff.";
const unsafe = "Remove hidden files, credentials and unsafe paths from the task changes.";
const regular = "Only regular text files are supported. Remove symlinks, executables and mode changes.";
const part = /^[a-zA-Z0-9_@+()\[\]][a-zA-Z0-9_@+()\[\]. -]{0,254}$/;
const sensitive = /(?:^|[._-])(?:node_modules|credentials?|secrets?|passwords?|id_rsa|id_ed25519|id_dsa|id_ecdsa|env|pem|key|p8|p12|pfx|jks|keystore)(?:[._-]|$)/i;
const credential = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?|AKIA|xox[baprs]-)[a-zA-Z0-9_-]{16,}/;

function patch(path, before, after) {
  let header = `diff --git a/${path} b/${path}\n`;
  if (before === null) header += "new file mode 100644\n";
  if (after === null) header += "deleted file mode 100644\n";
  if (!before && !after) return header;
  header += `--- ${before === null ? "/dev/null" : "a/" + path}\n+++ ${after === null ? "/dev/null" : "b/" + path}\n`;
  const lines = text => text?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = lines(before);
  const b = lines(after);
  let start = 0;
  let end = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (end < Math.min(a.length, b.length) - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  start = Math.max(0, start - 3);
  end = Math.max(0, end - 3);
  const oldLines = a.slice(start, a.length - end);
  const newLines = b.slice(start, b.length - end);
  const range = n => `${n ? start + 1 : start},${n}`;
  header += `@@ -${range(oldLines.length)} +${range(newLines.length)} @@\n`;
  const line = text => text.endsWith("\n") ? text : text + "\n\\ No newline at end of file\n";
  // Myers' trace can grow quadratically. A large replacement still gets a complete patch.
  if (oldLines.length + newLines.length > 1024 || !util.diff) {
    return header + oldLines.map(text => "-" + line(text)).join("") + newLines.map(text => "+" + line(text)).join("");
  }
  return header + util.diff(oldLines, newLines).map(([op, text]) =>
    (op === 1 ? "-" : op === -1 ? "+" : " ") + line(text)).join("");
}

export function validateChanges(result) {
  requireThat(Array.isArray(result?.changes) && result.changes.length <= files, `Expected up to ${files} changed files.`);
  const paths = new Set();
  let remaining = limit;
  function decode(value) {
    if (value === null) return null;
    requireThat(typeof value === "string", "Missing file content.");
    requireThat(value.length <= Math.ceil(remaining / 3) * 4, tooLarge);
    const bytes = Buffer.from(value, "base64");
    requireThat(bytes.toString("base64") === value, "Invalid file encoding.");
    remaining -= bytes.length;
    requireThat(remaining >= 0, tooLarge);
    const text = bytes.toString("utf8");
    requireThat(Buffer.from(text).equals(bytes) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/.test(text), regular);
    requireThat(!credential.test(text), "Remove credentials from the task changes.");
    return text;
  }
  const changes = result.changes.map(file => {
    const path = file?.path;
    requireThat(typeof path === "string" && path.length <= 512 &&
      path.split("/").every(p => part.test(p) && !/[. ]$/.test(p) && !sensitive.test(p)), unsafe);
    const key = path.toLowerCase();
    requireThat(!paths.has(key) && ![...paths].some(p => p.startsWith(key + "/") || key.startsWith(p + "/")), "Conflicting file paths.");
    paths.add(key);
    const { content, original } = file;
    requireThat(content !== original && Object.keys(file).length === 3, "Invalid file change.");
    return { path, content, original };
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

  let diff = "";
  for (const { path, content, original } of changes) {
    const change = patch(path, decode(original), decode(content));
    remaining -= Buffer.byteLength(change);
    requireThat(remaining >= 0, tooLarge);
    diff += change;
  }
  return { diff, changes };
}

const errors = {
  path: unsafe, mode: regular, size: tooLarge, count: `Review up to ${files} changed files at a time.`,
  git: "Couldn’t read the task’s Git checkout. Check the base commit and try again.",
};

// The index and its new blobs live only for this read. The user's staging area stays intact.
const snapshot = String.raw`
import base64, json, os, re, subprocess, sys, tempfile
def fail(code):
    print(json.dumps({"error": code}))
    sys.exit()
def git(*args):
    return subprocess.check_output(["git", "-c", "core.fileMode=true", "-c", "core.symlinks=true", *args],
        stderr=subprocess.DEVNULL)
remaining = ${limit}
def blob(sha):
    global remaining
    if sha == "0" * 40:
        return None
    remaining -= int(git("cat-file", "-s", sha))
    if remaining < 0:
        fail("size")
    data = git("cat-file", "blob", sha)
    if re.search(rb"${credential.source}", data):
        fail("path")
    return base64.b64encode(data).decode()
try:
    os.fchdir(os.open(os.path.expanduser("~/project"), os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW))
    with tempfile.TemporaryDirectory() as tmp:
        os.environ["GIT_NO_REPLACE_OBJECTS"] = "1"
        os.environ["GIT_ALTERNATE_OBJECT_DIRECTORIES"] = git("rev-parse", "--path-format=absolute", "--git-path", "objects").decode().strip()
        os.environ["GIT_OBJECT_DIRECTORY"] = tmp
        os.environ["GIT_INDEX_FILE"] = tmp + "/index"
        git("read-tree", "HEAD")
        git("add", "-A", "--", ".")
        raw = git("diff-index", "--cached", "--no-renames", "--no-abbrev", "-z", sys.argv[1], "--")
        records = raw.split(b"\0")[:-1]
        if len(records) > ${2 * files}:
            fail("count")
        changes = []
        for i in range(0, len(records), 2):
            old, new, before, after, status = records[i].decode()[1:].split()
            if old not in ("000000", "100644") or new not in ("000000", "100644") or status not in ("A", "M", "D"):
                fail("mode")
            path = records[i+1].decode("utf-8", "replace")
            if len(path) > 512 or any(not re.fullmatch(r"${part.source}", p) or p.endswith((".", " ")) or
                re.search(r"${sensitive.source}", p, re.I) for p in path.split("/")):
                fail("path")
            changes.append({"path": path, "original": blob(before), "content": blob(after)})
        print(json.dumps({"changes": changes}))
except (OSError, ValueError, subprocess.CalledProcessError):
    fail("git")`;

export async function captureChanges(exec, vm, baseSha) {
  requireThat(typeof baseSha === "string" && /^[a-f0-9]{40}$/.test(baseSha), "Missing task base commit.");
  const raw = await exec("exec", vm, "--timeout", "60", "--json", "--", "python3", "-c", snapshot, baseSha);
  let result;
  try { result = JSON.parse(JSON.parse(raw).stdout); }
  catch { throw new Refusal(502, errors.git); }
  if (result?.error) throw new Refusal(400, typeof result.error === "string" && Object.hasOwn(errors, result.error) ? errors[result.error] : errors.git);
  return validateChanges(result);
}
