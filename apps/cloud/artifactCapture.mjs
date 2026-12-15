import { createHash } from "node:crypto";
import { Refusal, requireThat } from "./plans.mjs";
import { credential, maxFile as limit, sensitive } from "./artifactPolicy.mjs";

const page = 704 * 1024;
const component = /^[a-zA-Z0-9_@+()\[\]][a-zA-Z0-9_@+()\[\]. -]{0,254}$/;
const unsafe = "Choose a visible project file without credentials or links.";
const changed = "The project file changed. Capture it again.";
const failed = "Couldn’t capture this project file.";

const reader = String.raw`
import base64, hashlib, json, os, re, stat, sys

directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
home = os.open(os.path.expanduser("~"), directory)

def refuse(reason):
    print(json.dumps({"error": reason}))
    raise SystemExit()

def identity(s):
    return (s.st_dev, s.st_ino, s.st_nlink, s.st_size, s.st_mtime_ns, s.st_ctime_ns)

def read(path, limit, oversized="path"):
    parts = path.split("/")
    parent = home
    dirs = []
    for name in parts[:-1]:
        fd = os.open(name, directory, dir_fd=parent)
        dirs.append((parent, name, os.fstat(fd)))
        parent = fd
    fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, dir_fd=parent)
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            refuse("path")
        if info.st_size > limit:
            refuse(oversized)
        data = f.read(limit + 1)
        before = identity(info)
        if len(data) != info.st_size or before != identity(os.fstat(fd)):
            refuse("changed")
        if before != identity(os.stat(parts[-1], dir_fd=parent, follow_symlinks=False)):
            refuse("changed")
        for root, name, opened in dirs:
            if not os.path.samestat(opened, os.stat(name, dir_fd=root, follow_symlinks=False)):
                refuse("changed")
        return data, hashlib.sha256(str(before).encode()).hexdigest()

def capture():
    path, offset, expected = sys.argv[1:]
    offset = int(offset)
    tokens = [read(".carbon-gateway", 256)[0].strip()]
    try:
        tokens.append(read(".carbon/serve-token", 256)[0].strip())
    except FileNotFoundError:
        pass
    data, stamp = read("project/" + path, ${limit}, "large")
    for token in tokens:
        if not re.fullmatch(rb"[\w-]+", token) or token in data or token in path.encode():
            refuse("path")
    digest = hashlib.sha256(data).hexdigest()
    if offset:
        if expected != digest:
            refuse("changed")
    elif re.search(rb"""${credential.source}""", data, re.I):
        refuse("path")
    chunk = data[offset:offset + ${page}]
    print(json.dumps({"identity": stamp, "sha256": digest, "size": len(data),
                      "offset": offset, "content": base64.b64encode(chunk).decode()}))

try:
    capture()
except (OSError, ValueError):
    refuse("path")`;

async function readPage(boat, vm, path, offset, digest) {
  try {
    const raw = await boat("exec", vm, "--timeout", "10", "--json", "--",
      "/usr/bin/python3", "-I", "-S", "-c", reader, path, String(offset), digest);
    requireThat(typeof raw === "string" && Buffer.byteLength(raw) <= 1024 * 1024, failed, 502);
    const { stdout, stderr, exitCode } = JSON.parse(raw);
    requireThat((exitCode == null || exitCode === 0) && !stderr && typeof stdout === "string", failed, 502);
    return JSON.parse(stdout);
  } catch {
    throw new Refusal(502, failed);
  }
}

export async function captureArtifact(boat, vm, path) {
  requireThat(typeof path === "string" && path.length <= 512, unsafe);
  const names = path.split("/");
  requireThat(names.at(-1).length <= 160 && names.every(name =>
    component.test(name) && !/[. ]$/.test(name) && !sensitive.test(name) && !credential.test(name)), unsafe);
  const parts = [];
  let first;
  for (let offset = 0; !first || offset < first.size; offset += page) {
    const result = await readPage(boat, vm, path, offset, first?.sha256 ?? "-");
    requireThat(result?.error !== "path", unsafe);
    requireThat(result?.error !== "large", "Choose a file up to 8 MiB.");
    requireThat(result?.error !== "changed", changed, 409);
    const { identity, sha256, size, content } = result ?? {};
    requireThat(Number.isSafeInteger(size) && size >= 0 && size <= limit && result.offset === offset &&
      [identity, sha256].every(hash => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)) &&
      Object.keys(result).length === 5, failed, 502);
    first ??= result;
    requireThat(identity === first.identity && sha256 === first.sha256 && size === first.size, changed, 409);
    const length = Math.min(page, size - offset);
    requireThat(typeof content === "string" && content.length === Math.ceil(length / 3) * 4, failed, 502);
    const chunk = Buffer.from(content, "base64");
    requireThat(chunk.length === length && chunk.toString("base64") === content, failed, 502);
    parts.push(chunk);
  }
  const data = Buffer.concat(parts);
  requireThat(createHash("sha256").update(data).digest("hex") === first.sha256, failed, 502);
  requireThat(!credential.test(data.toString("latin1")), unsafe);
  return data;
}
