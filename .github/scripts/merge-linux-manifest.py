"""Merge only a complete, same-version Linux candidate into a release manifest."""
import json
from pathlib import Path
import sys
from urllib.parse import quote


def merge(manifest, candidates, repository):
    platforms = {}
    expected = {f"linux-{arch}-{kind}": extension
                for arch in ("x86_64", "aarch64")
                for kind, extension in (("appimage", ".AppImage"), ("deb", ".deb"), ("rpm", ".rpm"))}
    for candidate in candidates:
        if candidate["version"] != manifest["version"]:
            raise ValueError("Linux candidate version differs from release")
        for key, entry in candidate["platforms"].items():
            if key not in expected or key in platforms:
                raise ValueError("unexpected or duplicate Linux platform")
            prefix = f"https://github.com/{repository}/releases/download/v{manifest['version']}/"
            if not entry["url"].startswith(prefix):
                raise ValueError("Linux URL must name this release on GitHub")
            name = entry["url"][len(prefix):]
            if "/" in name or not name.endswith(expected[key]) or not entry["signature"].strip():
                raise ValueError("expected a signed Linux package")
            _, arch, kind = key.split("-")
            alias = {"aarch64": "arm64", "x86_64": "amd64"}[arch]
            suffixes = (arch, alias) if kind == "appimage" else (alias if kind == "deb" else arch,)
            if not any(name.endswith(suffix + expected[key]) for suffix in suffixes):
                raise ValueError(f"{name} does not match {key}")
            platforms[key] = {**entry, "url": prefix + quote(name)}
    if set(platforms) != set(expected):
        raise ValueError("all three formats on both Linux architectures are required")
    manifest["platforms"].update(platforms)
    return manifest


if __name__ == "__main__":
    path, directory, repository = sys.argv[1:]
    path = Path(path)
    result = merge(json.loads(path.read_text()),
                   [json.loads(p.read_text()) for p in Path(directory).rglob("linux-*.json")], repository)
    path.write_text(json.dumps(result, indent=2) + "\n")
