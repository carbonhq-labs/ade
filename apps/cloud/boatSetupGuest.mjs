export const copyFiles = `from pathlib import Path
import base64,json,sys
source = Path(sys.argv[1])
root = (Path.home() / "project").resolve()
for f in json.loads(source.read_text()):
    target = (root / f["path"]).resolve()
    target.relative_to(root)
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("xb") as out:
        out.write(base64.b64decode(f["content"], validate=True))
source.unlink()`;

export const inspectSnapshot = String.raw`import json, os, shutil, subprocess, sys
from pathlib import Path

home = Path.home()
bake = sys.argv[1] == "bake"
expected = json.loads(sys.argv[2])
marker = home / ".carbon-snapshot"
def check(ok):
    if not ok:
        raise SystemExit(1)
def scrub(path):
    if bake:
        if path.is_symlink() or path.is_file():
            path.unlink()
        elif path.is_dir():
            shutil.rmtree(path)
    check(not os.path.lexists(path))

for name in (".carbon .carbon-env .carbon-startup .carbon-setup .carbon-copy .carbon-gateway "
             ".env .env.local .gitconfig .git-credentials .netrc .npmrc .pypirc .ssh .aws .azure .docker "
             ".bash_history .zsh_history .python_history .node_repl_history .lesshst "
             ".claude .claude.json .codex .grok .fx .vibe .pi .kube").split():
    scrub(home / name)
for name in (".config/gh", ".config/gcloud", ".config/git", ".local/share/fish/fish_history",
             ".cargo/credentials", ".cargo/credentials.toml", ".config/pip/pip.conf"):
    path = home / name
    check(path.parent.resolve() == path.parent)
    scrub(path)
scrub(Path("/tmp/.carbon-env"))
if bake:
    check(not os.path.lexists(marker))
else:
    check(marker.is_file() and not marker.is_symlink())
    stored = json.loads(marker.read_text())
    for actual, repo in zip(stored["repositories"], expected["repositories"]):
        if repo["name"] and repo["head"] is None:
            repo["head"] = actual["head"]
    check(stored == expected)

for repo in expected["repositories"]:
    root = home / repo["path"]
    check(root.is_dir() and root.resolve() == root)
    for directory, folders, files in os.walk(root):
        if root == Path(directory) and repo["name"]:
            folders[:] = [name for name in folders if name not in (".git", ".carbon")]
        for name in files + folders:
            check(name not in (".env", ".env.local", ".git-credentials", ".netrc", ".aws", ".ssh", ".carbon",
                               ".carbon-env", ".carbon-gateway", ".bash_history", ".zsh_history", "id_rsa", "id_ed25519"))
    if not repo["name"]:
        check(not (root / ".git").exists())
        continue
    meta = root / ".git"
    check(meta.is_dir() and not meta.is_symlink())
    check(not any(p.is_symlink() for p in meta.rglob("*")))
    for name in ("logs", "FETCH_HEAD", "ORIG_HEAD", "hooks"):
        scrub(meta / name)
    def git(*args):
        return subprocess.check_output(["git", "-c", "core.hooksPath=/dev/null", *args],
            cwd=root, env=dict(os.environ, GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL="/dev/null")).decode().strip()
    for key in git("config", "--local", "--no-includes", "--name-only", "--list").splitlines():
        check(key in ("core.repositoryformatversion","core.filemode","core.bare","core.logallrefupdates",
                      "remote.origin.url","remote.origin.fetch") or
              (key.startswith("branch.") and key.endswith((".remote",".merge"))))
    check(git("config", "--local", "--get-all", "remote.origin.url") == "https://github.com/" + repo["name"] + ".git")
    check(git("rev-parse","HEAD") == repo["head"])
    check(not repo["branch"] or git("symbolic-ref", "--short", "HEAD") == repo["branch"])
    check(not git("status", "--porcelain", "--untracked-files=normal"))
    config = root / ".carbon"
    if os.path.lexists(config):
        check(config.is_dir() and not config.is_symlink())
        tracked = set(git("ls-files", "-z", "--", ".carbon").split("\0"))
        for path in config.rglob("*"):
            check(not path.is_symlink())
            check(not any(term in path.name.lower() for term in ("token", "history", "credential", "secret", "session")))
            check(path.is_dir() or (path.is_file() and str(path.relative_to(root)) in tracked))
    if os.path.lexists(root / ".npmrc"):
        check(git("ls-files", "--", ".npmrc"))
if bake:
    with marker.open("x") as out:
        json.dump(expected, out)`;

export const runStep = String.raw`import json, os, signal, socket, subprocess, sys, time
from pathlib import Path

script, directory, seconds, port, boot = sys.argv[1:]
port = int(port)
os.chdir(Path.home() / directory)
if boot:
    os.environ.update(json.loads(Path("/tmp/.carbon-env").read_text()))
    os.environ["CARBON_BOOT"] = boot
def ready():
    try:
        socket.create_connection(("127.0.0.1",port), 0.2).close()
        return True
    except OSError:
        return False
if port and ready():
    raise SystemExit(1)
limit = time.monotonic() + int(seconds)
with open(script) as source:
    os.unlink(script)
    child = subprocess.Popen(["bash","-eo","pipefail","/dev/fd/"+str(source.fileno())],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        pass_fds=(source.fileno(),), start_new_session=True)
def stop(*_):
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    raise SystemExit(1)
signal.signal(signal.SIGTERM, stop)
if not port:
    try:
        raise SystemExit(child.wait(timeout=int(seconds)))
    except subprocess.TimeoutExpired:
        stop()
while time.monotonic() < limit:
    if child.poll() not in (None, 0):
        stop()
    if ready():
        Path(script + ".ready").touch(mode=0o600, exist_ok=False)
        raise SystemExit(child.wait())
    time.sleep(0.15)
stop()`;

export const resetBoot = String.raw`import errno, os, signal, socket, sys, time
from pathlib import Path

key = b"CARBON_BOOT=" + sys.argv[1].encode()
def processes():
    for p in Path("/proc").glob("[0-9]*"):
        try:
            env = p / "environ"
            if env.stat().st_uid == os.getuid() and key in env.read_bytes().split(b"\0"):
                yield int(p.name)
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass
for sig in (signal.SIGTERM,signal.SIGKILL):
    for pid in processes():
        try:
            os.kill(pid, sig)
        except ProcessLookupError:
            pass
    for i in range(20):
        if not list(processes()):
            break
        time.sleep(0.1)
if list(processes()):
    raise SystemExit(1)
for port in sys.argv[2:]:
    with socket.socket() as s:
        s.settimeout(1)
        if s.connect_ex(("127.0.0.1",int(port))) != errno.ECONNREFUSED:
            raise SystemExit(1)
for p in (Path.home()/".carbon-env", Path.home()/".carbon-startup", Path("/tmp/.carbon-env")):
    p.unlink(missing_ok=True)`;

export const launchAgent = `import json, os, sys
from pathlib import Path
os.chdir(Path.home() / "project")
os.environ.update(json.loads(Path("/tmp/.carbon-env").read_text()))
os.environ["CARBON_BOOT"] = sys.argv[1]
os.execl("/bin/sh", "sh", "-ec", sys.argv[2])`;
