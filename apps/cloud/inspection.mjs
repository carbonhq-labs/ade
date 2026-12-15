import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Refusal, requireThat } from "./plans.mjs";
import { captureChanges } from "./taskChanges.mjs";

const fileLimit = 128 * 1024;
const entryLimit = 200;
const inputLimit = 8192;
const scrollback = 64 * 1024;
const component = /^[a-zA-Z0-9_@+()\[\]][a-zA-Z0-9_@+()\[\]. -]{0,254}$/;
const sensitive = /(?:^|[._ -])(?:node_modules|credentials?|secrets?|passwords?|tokens?|id_rsa|id_ed25519|id_dsa|id_ecdsa|env|pem|key|p8|p12|pfx|jks|keystore)(?:[._ -]|$)/i;
const credential = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:ant-|proj-)?|AKIA|xox[baprs]-)[a-zA-Z0-9_-]{16,}|\b(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[a-zA-Z0-9_+./=-]{8,}/i;
const unsafe = "Choose a visible project file without credentials or links.";
const invalid = "Couldn’t inspect this machine.";
const expired = "This terminal ended. Open a new terminal.";

function allowed(name) {
  return typeof name === "string" && component.test(name) &&
    !/[. ]$/.test(name) && !sensitive.test(name) && !credential.test(name);
}

const files = String.raw`
import base64, json, os, re, stat, subprocess, sys
op, path = sys.argv[1:]
directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
def inspect():
    fd = os.open(os.path.expanduser("~/project"), directory)
    if op == "diff":
        os.fchdir(fd)
        os.open(".git", directory)
        head = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD"], stderr=subprocess.DEVNULL)
        return {"head": head.decode().strip()}
    parts = path.split("/") if path else []
    for name in parts[:-1] if op == "file" else parts:
        fd = os.open(name, directory, dir_fd=fd)
    if op == "file":
        fd = os.open(parts[-1], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=fd)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
            return {"error": "path"}
        with os.fdopen(fd, "rb") as source:
            data = source.read(${fileLimit + 1})
        if len(data) > ${fileLimit}:
            return {"error": "large"}
        if re.search(rb"""${credential.source}""", data, re.I):
            return {"error": "path"}
        return {"content": base64.b64encode(data).decode()}
    entries = []
    with os.scandir(fd) as listing:
        for item in listing:
            name = item.name
            if not re.fullmatch(r"${component.source}", name) or name.endswith((".", " ")):
                continue
            if re.search(r"${sensitive.source}", name, re.I) or re.search(r"""${credential.source}""", name, re.I):
                continue
            try:
                info = item.stat(follow_symlinks=False)
            except FileNotFoundError:
                continue
            folder = stat.S_ISDIR(info.st_mode)
            if not folder and not (stat.S_ISREG(info.st_mode) and info.st_nlink == 1):
                continue
            if len(entries) == ${entryLimit}:
                return {"entries": entries, "truncated": True}
            entries.append({"name": name, "directory": folder, "size": 0 if folder else info.st_size})
    return {"entries": entries, "truncated": False}
try:
    print(json.dumps(inspect()))
except (OSError, ValueError, subprocess.CalledProcessError):
    print(json.dumps({"error": "path"}))`;

async function guest(boat, vm, script, ...args) {
  const raw = await boat("exec", vm, "--timeout", "10", "--json", "--", "python3", "-I", "-c", script, ...args);
  try {
    const result = JSON.parse(JSON.parse(raw).stdout);
    if (result && typeof result === "object") return result;
  } catch {}
  throw new Refusal(502, invalid);
}

function bytes(value, limit) {
  requireThat(typeof value === "string" && value.length <= Math.ceil(limit / 3) * 4, invalid, 502);
  const buffer = Buffer.from(value, "base64");
  requireThat(buffer.length <= limit && buffer.toString("base64") === value, invalid, 502);
  return buffer;
}

async function project(boat, vm, { op, path = "" }) {
  requireThat(path === "" ? op !== "file" : typeof path === "string" && path.length <= 512 && path.split("/").every(allowed), unsafe);
  const result = await guest(boat, vm, files, op, path);
  requireThat(result.error !== "large", "Choose a text file up to 128 KiB.");
  requireThat(!result.error, op === "diff" ? "Open a project with a Git checkout first." : unsafe);
  if (op === "diff") {
    const { changes, diff } = await captureChanges(boat, vm, result.head);
    requireThat(changes.every(file => file.path.split("/").every(allowed)) && !credential.test(diff), unsafe);
    return { diff };
  }
  if (op === "file") {
    const buffer = bytes(result.content, fileLimit);
    const text = buffer.toString("utf8");
    requireThat(Buffer.from(text).equals(buffer) && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]|\r(?!\n)/.test(text),
      "Choose a UTF-8 text file.");
    requireThat(!credential.test(text), unsafe);
    return { text };
  }
  requireThat(Array.isArray(result.entries) && result.entries.length <= entryLimit && typeof result.truncated === "boolean", invalid, 502);
  const entries = result.entries.map(entry => {
    const { name, directory, size } = entry ?? {};
    requireThat(allowed(name) && typeof directory === "boolean" && Number.isSafeInteger(size) && size >= 0, invalid, 502);
    return { name, directory, size };
  });
  entries.sort((a, b) => b.directory - a.directory || a.name.localeCompare(b.name));
  return { entries, truncated: result.truncated };
}

const daemon = String.raw`
import base64, fcntl, json, os, pty, secrets, select, signal, socket, stat, struct, termios, time
mask = os.umask(0o077)
os.chdir(os.path.expanduser("~"))
lock = os.open(".carbon-pty.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
try:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    raise SystemExit()
path = ".carbon-pty.sock"
if os.path.lexists(path) and stat.S_ISSOCK(os.lstat(path).st_mode):
    os.unlink(path)
listener = socket.socket(socket.AF_UNIX)
listener.bind(path)
os.umask(mask)
listener.listen(8)
fd = pid = session = None
history = bytearray()
pending = bytearray()
end = 0
deadline = time.time() + 15

def resize(tty, request):
    size = struct.pack("HHHH", request["rows"], request["cols"], 0, 0)
    fcntl.ioctl(tty, termios.TIOCSWINSZ, size)

def start(request):
    global pid, fd, session, end
    pid, fd = pty.fork()
    if not pid:
        try:
            resize(0, request)
            if os.path.isdir("project") and not os.path.islink("project"):
                os.chdir("project")
            os.environ.update(TERM="xterm-256color", HISTFILE="/dev/null")
            os.execl("/bin/bash", "bash", "--noprofile", "--norc", "-i")
        finally:
            os._exit(1)
    os.set_blocking(fd, False)
    session = secrets.token_hex(16)
    end = 0
    history.clear()
    pending.clear()

def stop():
    global fd
    if fd is None:
        return
    try:
        group = os.tcgetpgrp(fd)
        if group > 0:
            os.killpg(group, signal.SIGKILL)
    except OSError:
        pass
    os.close(fd)
    fd = None
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.waitpid(pid, 0)

def handle(request):
    global deadline, session
    op = request["op"]
    if op == "open":
        if fd is None:
            start(request)
        else:
            resize(fd, request)
    elif not session or request["terminal"] != session or (fd is None and op not in ("read", "close")):
        return {"error": "expired"}
    deadline = time.time() + 900
    if op in ("open", "read"):
        offset = request.get("offset", 0)
        if offset > end:
            return {"error": "offset"}
        output = base64.b64encode(history[max(0, len(history) + offset - end):]).decode()
        return {"id": session, "offset": end, "output": output, "truncated": offset < end - len(history), "closed": fd is None}
    if op == "close":
        stop()
        session = None
        history.clear()
        pending.clear()
        deadline = time.time() + 5
    elif op == "input":
        data = base64.b64decode(request["input"], validate=True)
        if len(data) > ${inputLimit} or len(pending) + len(data) > 32768:
            return {"error": "busy"}
        pending.extend(data)
    elif op == "resize":
        resize(fd, request)
    return {"ok": True}

try:
    while time.time() < deadline:
        readable, writable, _ = select.select([listener] if fd is None else [listener, fd],
            [fd] if fd is not None and pending else [], [], 1)
        if time.time() >= deadline:
            break
        try:
            if fd in readable:
                chunk = os.read(fd, 16384)
                if not chunk:
                    stop()
                history.extend(chunk)
                end += len(chunk)
                del history[:-${scrollback}]
            if fd in writable:
                del pending[:os.write(fd, pending)]
        except BlockingIOError:
            pass
        except OSError:
            stop()
        if listener in readable:
            conn, _ = listener.accept()
            with conn:
                conn.settimeout(1)
                try:
                    line = conn.makefile("rb").readline(16384)
                    conn.sendall(json.dumps(handle(json.loads(line))).encode())
                except (OSError, ValueError, TypeError, KeyError, struct.error):
                    pass
finally:
    stop()
    os.unlink(path)`;

const client = String.raw`
import base64, json, os, socket, sys, time
os.chdir(os.path.expanduser("~"))
request = json.loads(sys.argv[1])
if request["op"] == "input":
    fd = os.open(sys.argv[2], os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as source:
        os.unlink(sys.argv[2])
        request["input"] = base64.b64encode(source.read(${inputLimit + 1})).decode()
deadline = time.monotonic() + (3 if sys.argv[-1] == "starting" else 0)
while True:
    try:
        with socket.socket(socket.AF_UNIX) as conn:
            conn.settimeout(3)
            conn.connect(".carbon-pty.sock")
            conn.sendall(json.dumps(request).encode() + b"\n")
            print(conn.makefile("rb").read(100000).decode() or json.dumps({"error": "expired"}))
            break
    except (FileNotFoundError, ConnectionError):
        if time.monotonic() >= deadline:
            print(json.dumps({"error": "expired"}))
            break
        time.sleep(0.05)`;

async function send(boat, vm, request, input) {
  const dir = await mkdtemp(join(tmpdir(), "carbon-terminal-"));
  const local = join(dir, "input");
  const name = ".carbon-input-" + randomUUID();
  const remote = "/home/user/" + name;
  try {
    await writeFile(local, input, { mode: 0o600 });
    await boat("files", "put", vm, local, remote);
    return await guest(boat, vm, client, request, name);
  } catch (error) {
    await boat("exec", vm, "--", "rm", "-f", remote).catch(() => {});
    throw error;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function inspect(boat, vm, data) {
  const { op, terminal, input } = data ?? {};
  if (["list", "file", "diff"].includes(op)) return project(boat, vm, data);
  requireThat(["open", "read", "input", "resize", "close"].includes(op), "Invalid inspection request.");
  const request = { op };
  if (op !== "open") {
    requireThat(typeof terminal === "string" && /^[a-f0-9]{32}$/.test(terminal), "Invalid terminal.");
    request.terminal = terminal;
  }
  if (op === "resize" || op === "open") {
    const { cols = op === "open" ? 80 : 0, rows = op === "open" ? 24 : 0 } = data;
    requireThat(Number.isInteger(cols) && cols >= 1 && cols <= 500 && Number.isInteger(rows) && rows >= 1 && rows <= 300,
      "Invalid terminal dimensions.");
    Object.assign(request, { cols, rows });
  }
  if (op === "read") {
    const { offset = 0 } = data;
    requireThat(Number.isSafeInteger(offset) && offset >= 0, "Invalid terminal offset.");
    request.offset = offset;
  }
  if (op === "input") {
    requireThat(typeof input === "string" && input && Buffer.byteLength(input) <= inputLimit, "Enter up to 8 KiB of terminal input.");
  }
  const args = JSON.stringify(request);
  let result = op === "input" ? await send(boat, vm, args, input) : await guest(boat, vm, client, args);
  if (op === "open" && result.error === "expired") {
    await boat("exec", vm, "--detach", "--", "python3", "-I", "-c", daemon);
    result = await guest(boat, vm, client, args, "starting");
  }
  requireThat(result.error !== "expired", expired, 409);
  requireThat(result.error !== "offset", "Invalid terminal offset.");
  requireThat(result.error !== "busy", "Wait for the terminal to accept more input.", 429);
  if (op === "open" || op === "read") {
    const { id, offset, output, truncated, closed } = result;
    const count = bytes(output, scrollback).length;
    requireThat(typeof id === "string" && /^[a-f0-9]{32}$/.test(id) && (op === "open" || id === terminal) &&
      Number.isSafeInteger(offset) && offset >= count && typeof closed === "boolean" &&
      truncated === (offset - count > (request.offset ?? 0)) && offset - count >= (request.offset ?? 0), invalid, 502);
    return { id, output, offset, truncated, closed };
  }
  requireThat(result.ok === true, invalid, 502);
  return { ok: true };
}
