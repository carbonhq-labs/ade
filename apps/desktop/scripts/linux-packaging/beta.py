"""Stamp a disposable Linux build checkout and keep native betas below stable."""
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

action, tag, *args = sys.argv[1:]
match = re.fullmatch(r"linux-v((?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2})-beta\.([1-9][0-9]*)", tag)
if not match:
    sys.exit("expected linux-vX.Y.Z-beta.N")
base, number = match.groups()
version = tag.removeprefix("linux-v")
rpm_release = f"0.beta.{number}"
deb_version = f"{base}~beta.{number}"

if action == "prepare":
    tauri = Path("src-tauri/tauri.conf.json")
    previous = json.loads(tauri.read_text())["version"]
    for path in (tauri, Path("package.json"), Path("src-tauri/Cargo.toml"), Path("src-tauri/Cargo.lock")):
        text = path.read_text()
        field = '"version": "{}"' if path.suffix == ".json" else 'name = "carbon"\nversion = "{}"'
        if text.count(field.format(previous)) != 1:
            sys.exit(f"expected version {previous} in {path}")
        path.write_text(text.replace(field.format(previous), field.format(version)))

    # Only the bundler reads this overlay. RPM needs the prerelease in Release.
    overlay = Path("src-tauri/tauri.cli.conf.json")
    config = json.loads(overlay.read_text())
    config["version"] = base
    config["bundle"]["linux"] = {"rpm": {"release": rpm_release}}
    overlay.write_text(json.dumps(config, indent=2) + "\n")
elif action == "package":
    bundle = Path(args[0])
    rpm, = (bundle / "rpm").glob("*.rpm")
    actual = subprocess.check_output(["rpm", "-qp", "--qf", "%{VERSION}-%{RELEASE}", rpm], text=True)
    if actual != f"{base}-{rpm_release}":
        sys.exit(f"unexpected RPM version {actual}")
    deb, = (bundle / "deb").glob("*.deb")
    image, = (bundle / "appimage").glob("*.AppImage")
    # Debian sorts a hyphenated beta after the final version. A tilde sorts before it.
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["dpkg-deb", "-R", deb, tmp], check=True)
        control = Path(tmp) / "DEBIAN/control"
        control.write_text(control.read_text().replace(f"Version: {base}\n", f"Version: {deb_version}\n"))
        subprocess.run(["dpkg-deb", "--root-owner-group", "-Zgzip", "-z6", "--build", tmp, deb], check=True)
    if subprocess.check_output(["dpkg-deb", "-f", deb, "Version"], text=True).strip() != deb_version:
        sys.exit("unexpected Debian version")
    for package in (deb, image):
        package.rename(package.with_name(package.name.replace(f"_{base}_", f"_{version}_")))
else:
    sys.exit("expected prepare or package")
