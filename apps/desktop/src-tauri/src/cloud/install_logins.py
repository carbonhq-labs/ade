import json
import os
import pathlib
import subprocess
import sys
import tempfile

os.umask(0o077)
home = pathlib.Path.home()
logins = json.load(sys.stdin)


def save(path, data):
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
        json.dump(data, f)
    os.replace(f.name, path)


if logins.get("github") and not (os.getenv("GH_TOKEN") or os.getenv("GITHUB_TOKEN")):
    gh = ["gh", "auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--with-token"]
    if subprocess.run(gh, input=logins["github"], text=True).returncode:
        sys.exit(41)
    subprocess.run(["gh", "auth", "setup-git", "--hostname", "github.com"], check=True)

if logins.get("codex"):
    save(home / ".codex/auth.json", logins["codex"])

if logins.get("claude"):
    path = home / ".claude/settings.json"
    settings = json.loads(path.read_text()) if path.exists() else {}
    settings.setdefault("env", {}).update(logins["claude"])
    save(path, settings)
