import { requireThat } from "./plans.mjs";

const credential = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?|AKIA|xox[baprs]-)[a-zA-Z0-9_-]{16,}|\b(?:api[_-]?key|password|(?:access[_-]?)?token|(?:client[_-]?)?secret)["']?\s*[:=]\s*["']?[a-zA-Z0-9_+./=-]{8,}|\bBearer\s+[a-zA-Z0-9_.-]{16,}/i;

const git = String.raw`
import os, re, subprocess, sys
from pathlib import Path

source = Path.home() / "review-source"
env = dict(PATH="/usr/bin:/bin", GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null",
           GIT_ATTR_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0", GIT_ALLOW_PROTOCOL="http")
def git(*args, data=None, **extra):
    return subprocess.check_output(["git", "--literal-pathspecs", "-c", "core.hooksPath=/dev/null",
        "-c", "core.symlinks=false", "-c", "submodule.recurse=false", *args], cwd=source,
        env={**env, **extra}, input=data, stderr=subprocess.DEVNULL)
`;

const fetchRefs = git + String.raw`
import http.client, time
file, pr, branch = sys.argv[1:]
key = Path(file).read_text().strip()
os.unlink(file)
source.mkdir(mode=0o700)
git("init", "-q", "--template=")
git("check-ref-format", "refs/heads/" + branch)
header = "Bearer " + key
for i in range(40):
    conn = http.client.HTTPConnection("127.0.0.1:7412", timeout=1)
    try:
        conn.request("GET", "/health", headers={"Authorization":header})
        if conn.getresponse().status == 200:
            break
    except OSError:
        pass
    finally:
        conn.close()
    time.sleep(.25)
else:
    sys.exit(1)
git("--config-env=http.extraHeader=HEADER", "-c", "http.followRedirects=false",
    "fetch", "-q", "--no-recurse-submodules", "--no-tags", "http://127.0.0.1:7412/repo.git",
    "refs/pull/" + pr + "/head:refs/review/head", "refs/heads/" + branch + ":refs/review/base",
    HEADER="Authorization: " + header)
print(git("rev-parse", "refs/review/head", "refs/review/base").decode().strip())
`;

const pageSize = 384 * 1024;
const maxPages = 16;
const pager = String.raw`
import base64, json, sys
from pathlib import Path
pages = Path.home() / "review-source/.git/review-pages"
def page(data):
    size = ${pageSize}
    if len(data) > size * ${maxPages}:
        sys.exit(1)
    if len(data) > size:
        pages.write_bytes(data)
    print(len(data), base64.b64encode(data[:size]).decode())
`;

const inventory = git + pager + String.raw`
head, base = sys.argv[1:]
ancestor = git("merge-base", base, head).decode().strip()
(source / ".git/info").mkdir(exist_ok=True)
(source / ".git/info/attributes").write_text("* !filter !diff !ident !text !eol !working-tree-encoding\n")
git("checkout", "-q", "--detach", "--no-recurse-submodules", head)
assert git("rev-parse", "HEAD").decode().strip() == head
raw = git("diff", "--no-ext-diff", "--no-textconv", "--raw", "--no-abbrev", "-M", "-z", ancestor, head, "--")
items = iter(raw.split(b"\0")[:-1])
files = []
for item in items:
    old, new, before, after, status = item[1:].decode().split()
    path = next(items).decode(errors="replace")
    previous = None
    if status.startswith("R"):
        previous, path = path, next(items).decode(errors="replace")
    files.append([path, previous, status[0], old, new, before, after])
(source / ".git/review-files").write_text(json.dumps(files))
page(json.dumps([ancestor, [f[:3] for f in files]], ensure_ascii=False).encode())
`;

const patches = git + pager + String.raw`
ancestor, head, base, indexes, excluded = sys.argv[1:]
manifest = source / ".git/review-files"
files = json.loads(manifest.read_text())
manifest.unlink()
selected = [files[i] for i in json.loads(indexes)]
prefixes = tuple(json.loads(excluded))
secret = re.compile(rb"""${credential.source}""", re.I)
binary = re.compile(rb"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
blobs = {oid for f in selected for mode, oid in zip(f[3:5], f[5:]) if mode.startswith("100")}
sizes = {}
if blobs:
    for row in git("cat-file", "--batch-check", data=("\n".join(blobs)+"\n").encode()).splitlines():
        oid, kind, size = row.decode().split()
        sizes[oid] = int(size)
remaining = 230 * 1024
def patch(path, previous, status, old, new, before, after):
    global remaining
    if any(mode not in ("000000", "100644", "100755") for mode in (old, new)):
        return {"reason":"Not a regular file"}
    if max(sizes.get(before, 0), sizes.get(after, 0)) > 1024 * 1024:
        return {"reason":"File too large"}
    if remaining < len(path.encode()) + 32:
        return {"reason":"Patch budget exceeded"}
    data = git("diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", "-U12",
               ancestor, head, "--", *([previous, path] if previous else [path]))
    if data.count(b"\ndiff --git "):
        return {"reason":"Ambiguous file change"}
    if binary.search(data) or b"\nBinary files " in data:
        return {"reason":"Binary file"}
    if b"\n@@ " not in data:
        return {"reason":"No changed lines"}
    if len(data) > remaining:
        return {"reason":"Patch budget exceeded" if len(data) <= 230*1024 else "Patch too large"}
    if secret.search(data):
        return {"reason":"Possible secret"}
    try:
        text = data.decode()
    except UnicodeDecodeError:
        return {"reason":"Binary file"}
    remaining -= len(data)
    return {"patch":text}

wanted = {"AGENTS.md"}
for path, *_ in selected:
    for parent in Path(path).parents:
        wanted.add(str(parent / "AGENTS.md"))
candidates = {}
for entry in git("ls-tree", "-r", "-z", base).split(b"\0")[:-1]:
    info, name = entry.split(b"\t", 1)
    name = name.decode(errors="replace")
    if name in wanted and not name.startswith(prefixes) and info.startswith(b"100"):
        candidates[name] = info.split()[2]
rules = []
budget = 32 * 1024
for name in sorted(candidates, key=lambda s: s.count("/")):
    oid = candidates[name]
    if int(git("cat-file", "-s", oid)) > 1024 * 1024:
        continue
    data = git("cat-file", "blob", oid)
    if binary.search(data) or secret.search(data) or secret.search(name.encode()):
        continue
    block = (name + ":\n").encode() + data
    limit = 16 * 1024 if name == "AGENTS.md" and len(candidates) > 1 else budget
    rules.append(block[:limit].decode(errors="ignore"))
    budget -= min(len(block), limit) + 2
    if budget <= 0:
        break
page(json.dumps(["\n\n".join(rules), [patch(*f) for f in selected]]).encode())
`;

const sensitive = /(?:^|[\/._ -])(?:credentials?|secrets?|passwords?|tokens?|id_rsa|id_ed25519|id_dsa|id_ecdsa|env|pem|key|p8|p12|pfx|jks|keystore|npmrc|pypirc|netrc|ssh|aws)(?:[\/._ -]|$)/i;
const statusCode = { added: "A", modified: "M", removed: "D", renamed: "R" };
const shaPattern = /^[a-f0-9]{40}$/;
const failure = "Couldn’t read the pull request checkout.";

export async function reviewCheckout(boat, vm, spec, { file, finishClone }) {
  async function python(script, ...args) {
    const raw = await boat("exec", vm, "--timeout", "120", "--json", "--", "python3", "-I", "-c", script, ...args);
    const result = JSON.parse(raw);
    requireThat(result.stdout && !result.exitCode, failure, 502);
    return result.stdout.trim();
  }
  async function read(script, ...args) {
    const [length, first] = (await python(script, ...args)).split(" ");
    const size = Number(length);
    requireThat(Number.isSafeInteger(size) && size > 0 && size <= pageSize * maxPages, failure, 502);
    const parts = [Buffer.from(first, "base64")];
    for (let offset = pageSize; offset < size; offset += pageSize) {
      const next = await python(pager + `
with pages.open("rb") as f:
    f.seek(int(sys.argv[1]))
    print(base64.b64encode(f.read(${pageSize})).decode())
    if f.tell() == pages.stat().st_size:
        pages.unlink()
`, String(offset));
      parts.push(Buffer.from(next, "base64"));
    }
    const data = Buffer.concat(parts);
    requireThat(data.length === size, failure, 502);
    return JSON.parse(data.toString());
  }
  const { pr, sha, baseRef, baseSha, paths } = spec;
  try {
    requireThat(Number.isSafeInteger(pr) && pr > 0 && shaPattern.test(sha) && shaPattern.test(baseSha) &&
      typeof baseRef === "string" && baseRef && !baseRef.includes("\0") && spec.files.length <= 3000, failure);
    const refs = await python(fetchRefs, file, String(pr), baseRef);
    requireThat(refs === `${sha}\n${baseSha}`, "Pull request head or base changed.", 409);
  } finally { await finishClone(); }

  const [mergeBase, changes] = await read(inventory, sha, baseSha);
  requireThat(shaPattern.test(mergeBase), failure, 502);
  const byPath = new Map(changes.map(([path], index) => [path, index]));
  const indexes = [];
  const selected = [];
  const files = spec.files.map(({ filename: path, previous_filename, status }) => {
    const i = byPath.get(path);
    if (i === undefined) return { path, reason: "Missing from checkout diff" };
    byPath.delete(path);
    const [, previous, code] = changes[i];
    if (code !== statusCode[status] || previous !== (previous_filename ?? null)) {
      return { path, reason: "Change differs from GitHub" };
    }
    for (const name of [path, previous].filter(Boolean)) {
      if (paths.some(prefix => name.startsWith(prefix))) return { path, reason: "Excluded path" };
      if (sensitive.test(name) || credential.test(name)) return { path, reason: "Sensitive path" };
      if (/[\x00-\x1f\x7f\ufffd]/.test(name)) return { path, reason: "Unsupported path" };
    }
    const entry = { path };
    indexes.push(i);
    selected.push(entry);
    return entry;
  });
  for (const path of byPath.keys()) files.push({ path, reason: "Unexpected checkout change" });
  const [rules, results] = await read(patches, mergeBase, sha, baseSha, JSON.stringify(indexes), JSON.stringify(paths));
  requireThat(results.length === selected.length, failure, 502);
  results.forEach((result, i) => Object.assign(selected[i], result));
  return { sha, baseSha, mergeBase, rules, files };
}
