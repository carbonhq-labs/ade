#!/usr/bin/env python3
"""Clear Rust build output and dev server homes that no Carbon worktree is using.

Removes Cargo `target/` dirs in every worktree of the given repos, and
`~/.carbon-worktrees/<name>` homes whose worktree no longer exists. Leaves alone
anything touched within --age hours, and any worktree or home a build tool, dev
server or Carbon server is running in. Prints one line per candidate and a total.

    clean-build-output.py --dry-run
    clean-build-output.py --repo ~/carbon/carbonhq --age 24
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

# Matched against the executable's basename. `claude` is left out on purpose:
# the agent running this script sits in the main checkout, and counting it
# would mean the main checkout's target is never cleared.
BUILD_TOOLS = {
    "cargo", "rustc", "rust-analyzer", "rust-analyzer-proc-macro-srv", "clippy-driver",
    "node", "vite", "esbuild", "pnpm", "tauri", "carbon", "carbon-serve", "sccache",
}
SKIP_DIRS = {"node_modules", ".git", ".claude", "target"}


def run(*args: str) -> str:
    return subprocess.run(args, capture_output=True, text=True).stdout


def worktrees(repo: Path) -> list[Path]:
    out = run("git", "-C", str(repo), "worktree", "list", "--porcelain")
    paths = [Path(line[len("worktree "):]) for line in out.splitlines() if line.startswith("worktree ")]
    if not paths:
        sys.exit(f"{repo} is not a git repository")
    return paths


def running_paths() -> list[Path]:
    """Every working directory and absolute argument of a running build tool."""
    paths: list[Path] = []
    command = ""
    for line in run("lsof", "+c", "0", "-nP", "-d", "cwd", "-F", "cn").splitlines():
        if line.startswith("c"):
            command = os.path.basename(line[1:])
        elif line.startswith("n") and command in BUILD_TOOLS:
            paths.append(Path(line[1:]))
    for line in run("ps", "-axww", "-o", "comm=,args=").splitlines():
        parts = line.split()
        if parts and os.path.basename(parts[0]) in BUILD_TOOLS:
            paths += [Path(arg) for arg in parts[1:] if arg.startswith("/")]
    return paths


def owner(path: Path, roots: list[Path]) -> Path | None:
    """The innermost root holding this path, since worktrees nest inside the main checkout."""
    best = None
    for root in roots:
        if path == root or root in path.parents:
            if best is None or len(root.parts) > len(best.parts):
                best = root
    return best


def touched_since(root: Path, cutoff: float, skip: set[str]) -> bool:
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in skip]
        for name in filenames + dirnames:
            try:
                if os.lstat(os.path.join(dirpath, name)).st_mtime > cutoff:
                    return True
            except OSError:
                pass
    return False


def target_recent(target: Path, cutoff: float) -> bool:
    # Cargo touches profile, fingerprint and deps dirs on every build, so two
    # levels down answers without walking millions of files.
    for path in [target, *target.glob("*"), *target.glob("*/*")]:
        try:
            if path.is_dir() and path.stat().st_mtime > cutoff:
                return True
        except OSError:
            pass
    return False


def targets(worktree: Path) -> list[Path]:
    found = []
    for dirpath, dirnames, _ in os.walk(worktree):
        target = Path(dirpath, "target")
        # A symlinked target belongs to whatever it points at, not this worktree.
        if "target" in dirnames and not target.is_symlink() and (target / "CACHEDIR.TAG").is_file():
            found.append(target)
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS]
        if len(Path(dirpath).relative_to(worktree).parts) >= 4:
            dirnames[:] = []
    return found


def size_kb(path: Path) -> int:
    out = run("du", "-sk", str(path)).split()
    return int(out[0]) if out else 0


def human(kb: int) -> str:
    size = float(kb)
    for unit in ("K", "M", "G"):
        if size < 1024:
            return f"{size:.0f}{unit}" if unit == "K" else f"{size:.1f}{unit}"
        size /= 1024
    return f"{size:.1f}T"


def remove(path: Path) -> None:
    # Renamed first so a build starting mid-delete gets a fresh dir, not half of one.
    doomed = path.with_name(f".{path.name}.removing-{os.getpid()}")
    path.rename(doomed)
    shutil.rmtree(doomed)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--repo", action="append", type=Path, help="repo whose worktrees to clean (repeatable)")
    parser.add_argument("--age", type=float, default=24, help="hours a dir must sit untouched (default 24)")
    parser.add_argument("--dry-run", action="store_true", help="report what would go, remove nothing")
    args = parser.parse_args()

    repos = args.repo or [Path(run("git", "-C", str(Path(__file__).parent), "rev-parse", "--show-toplevel").strip())]
    trees = sorted({wt.resolve() for repo in repos for wt in worktrees(repo.expanduser())})
    cutoff = time.time() - args.age * 3600
    busy_paths = running_paths()
    busy = {owner(p, trees) for p in busy_paths} - {None}
    verb = "would remove" if args.dry_run else "removed"
    freed = 0

    def take(path: Path) -> None:
        nonlocal freed
        kb = size_kb(path)
        if not args.dry_run:
            try:
                remove(path)
            except OSError as error:
                print(f"{'failed':<13} {human(kb):>7}  {path}: {error}")
                return
        freed += kb
        print(f"{verb:<13} {human(kb):>7}  {path}")

    for tree in trees:
        found = targets(tree)
        if not found:
            continue
        if tree in busy:
            print(f"{'skipped':<13} {'busy':>7}  {tree}")
            continue
        if touched_since(tree, cutoff, SKIP_DIRS):
            print(f"{'skipped':<13} {'recent':>7}  {tree}")
            continue
        for target in found:
            if target_recent(target, cutoff):
                print(f"{'skipped':<13} {'built':>7}  {target}")
            else:
                take(target)

    homes_root = Path.home() / ".carbon-worktrees"
    live = {t.name for t in trees if t.parent.name == "worktrees" and t.parent.parent.name == ".claude"}
    if homes_root.is_dir():
        for home in sorted(homes_root.iterdir()):
            if home.is_symlink() or not home.is_dir() or home.name in live or home.name.startswith("."):
                continue
            if any(p == home or home in p.parents for p in busy_paths) or run("lsof", "-t", str(home / "serve.lock")).strip():
                print(f"{'skipped':<13} {'running':>7}  {home}")
            elif touched_since(home, cutoff, set()):
                print(f"{'skipped':<13} {'recent':>7}  {home}")
            else:
                take(home)

    print(f"{'total':<13} {human(freed):>7}  {'would be freed' if args.dry_run else 'freed'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
