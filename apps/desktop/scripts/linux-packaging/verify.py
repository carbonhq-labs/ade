"""Exercise the packaged desktop and only promote release-signed builds."""
import argparse
import base64
import filecmp
from functools import partial
import hashlib
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading

root = Path(__file__).resolve().parents[4]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("target")
mode = parser.add_mutually_exclusive_group()
mode.add_argument("--debug", action="store_true")
mode.add_argument("--test-public-key", type=Path)
args = parser.parse_args()
target = args.target
arch, machine = {"x86_64-unknown-linux-gnu": ("x86_64", 62),
                 "aarch64-unknown-linux-gnu": ("aarch64", 183)}[target]
debug = args.debug
release = root / "apps/desktop/src-tauri/target" / ("debug" if debug else Path(target) / "release")
config = json.loads((root / "apps/desktop/src-tauri/tauri.conf.json").read_text())
sidecar = root / "apps/desktop/src-tauri/target/cli" / f"carbon-cli-{target}"


def run(*args, **kwargs):
    return subprocess.run(args, check=True, **kwargs)


def machine_code(path):
    return subprocess.check_output(["objcopy", "-O", "binary", "--only-section=.text", path, "/dev/stdout"])


def test_update(temp, package, public_key):
    dest = temp / "Installed.AppImage"
    dest.write_bytes(b"previous")
    dest.chmod(0o755)
    (temp / "key.pub").write_text(public_key)
    files = temp / "updates"
    files.mkdir()
    (files / package.name).symlink_to(package)
    handler = partial(SimpleHTTPRequestHandler, directory=files)
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
        origin = f"http://127.0.0.1:{server.server_port}"
        manifest = {"version": config["version"], "platforms": {f"linux-{arch}-appimage": {
            "url": f"{origin}/{package.name}",
            "signature": Path(str(package) + ".sig").read_text().strip()}}}
        (files / "stable.json").write_text(json.dumps(manifest))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        env = dict(os.environ, HOME=str(temp), XDG_CONFIG_HOME=str(temp / "config"),
                   XDG_CACHE_HOME=str(temp / "cache"), XDG_DATA_HOME=str(temp / "data"))
        try:
            run("xvfb-run", "-a", "dbus-run-session", "--", release / "examples/linux-update",
                f"{origin}/stable.json", cwd=temp, env=env, timeout=180)
        finally:
            server.shutdown()
    assert os.access(dest, os.X_OK) and filecmp.cmp(dest, package, shallow=False)
    print("Updater rejected invalid bytes and installed the signed AppImage.")


def inspect(directory, kind):
    cli = list(directory.rglob("carbon-cli"))
    assert len(cli) == 1, f"expected one bundled CLI: {cli}"
    if kind == "appimage":
        # linuxdeploy changes ELF search paths when it adds bundled libraries.
        assert machine_code(cli[0]) == machine_code(sidecar) != b"", "AppImage CLI code differs"
    else:
        assert cli[0].read_bytes() == sidecar.read_bytes(), "bundled CLI differs from built CLI"
    desktop = [p for p in directory.rglob("carbon-desktop") if p.is_file() and not p.is_symlink()]
    assert len(desktop) == 1, f"expected one desktop executable: {desktop}"
    # Tauri embeds all format names, then patches one extra marker for the updater.
    marker = b"__TAURI_BUNDLE_TYPE_VAR_" + {"appimage": b"APP", "rpm": b"RPM", "deb": b"DEB"}[kind]
    original = (release / "carbon").read_bytes().count(marker)
    assert desktop[0].read_bytes().count(marker) == original + 1, f"wrong updater format in {kind}"
    for binary in (cli[0], desktop[0]):
        with binary.open("rb") as source:
            data = source.read(20)
        assert data[:4] == b"\x7fELF" and int.from_bytes(data[18:20], "little") == machine, binary
    cef = desktop[0].parent.parent / "lib/carbon/cef"
    assert (cef / "libcef.so").is_file() and (cef / "CREDITS.html").is_file()
    assert (cef / "carbon-helper").is_file() and (cef / "icudtl.dat").is_file()
    assert (cef / "locales").is_dir()
    assert any((cef / name).is_file() for name in ("LICENSE", "LICENSE.txt")), "CEF license missing"
    run(str(cli[0]), "--version")
    run("/usr/bin/python3", str(Path(__file__).with_name("test-server.py")), str(desktop[0]))


with tempfile.TemporaryDirectory() as temporary:
    temp = Path(temporary)
    packages = {}
    for kind, pattern in (("appimage", "*.AppImage"), ("deb", "*.deb"), ("rpm", "*.rpm")):
        files = list((release / "bundle" / kind).glob(pattern))
        assert len(files) == 1, f"expected one {kind}, got {files}"
        packages[kind] = files[0]
        destination = temp / kind
        destination.mkdir()
        if kind == "appimage":
            run(str(files[0]), "--appimage-extract", cwd=destination, stdout=subprocess.DEVNULL)
        elif kind == "deb":
            run("dpkg-deb", "-x", str(files[0]), str(destination))
        else:
            run("rpm", "-K", files[0])
            run("bsdtar", "-xf", files[0], "-C", destination)
        inspect(destination, kind)
        root_dir = destination / "squashfs-root" if kind == "appimage" else destination
        launcher = root_dir / ("AppRun" if kind == "appimage" else "usr/bin/carbon-desktop")
        # A CI display has no user to unlock a keyring or approve portal prompts.
        bus = temp / "test-bus.conf"
        config_text = Path("/usr/share/dbus-1/session.conf").read_text()
        bus.write_text(config_text.replace("<standard_session_servicedirs />", ""))
        run("xvfb-run", "-a", "dbus-run-session", f"--config-file={bus}", "--", "/usr/bin/python3",
            str(Path(__file__).with_name("test-desktop.py")),
            str(launcher), str(root_dir / "usr/bin/carbon-cli"),
            timeout=150)
        if kind == "deb" and (not debug or shutil.which("sway")):
            run("bash", str(Path(__file__).with_name("test-wayland.sh")),
                str(launcher), str(root_dir / "usr/bin/carbon-cli"), timeout=160)
        shutil.rmtree(destination)
    if debug:
        print("Debug packages passed smoke tests. Skipping signing and promotion.")
        sys.exit(0)
    public = temp / "public.key"
    key = args.test_public_key.read_text().strip() if args.test_public_key else config["plugins"]["updater"]["pubkey"]
    public.write_bytes(base64.b64decode(key, validate=True))
    for kind, package in packages.items():
        signature = Path(str(package) + ".sig")
        decoded = temp / f"signature-{kind}"
        decoded.write_bytes(base64.b64decode(signature.read_text().strip(), validate=True))
        run("minisign", "-Vm", str(package), "-p", str(public), "-x", str(decoded))
    test_update(temp, packages["appimage"], key)
    if args.test_public_key:
        print("Test signatures verified. Skipping promotion.")
        sys.exit(0)
    output = release / "linux-artifacts"
    output.mkdir(exist_ok=True)
    tag = os.environ.get("LINUX_BETA_TAG", f"v{config['version']}")
    platforms = {}
    for kind, package in packages.items():
        signature = Path(str(package) + ".sig")
        for file in (package, signature):
            shutil.copy2(file, output / file.name)
        platforms[f"linux-{arch}-{kind}"] = {
            "signature": signature.read_text().strip(), "url":
            f"https://github.com/{os.environ.get('GITHUB_REPOSITORY', 'carbonhq-labs/ade')}/releases/download/{tag}/{package.name}"}
    manifest = {"version": config["version"], "platforms": platforms}
    (output / f"linux-{arch}.json").write_text(json.dumps(manifest, indent=2) + "\n")
    with (output / "SHA256SUMS").open("w") as checksums:
        for path in sorted(output.iterdir()):
            if path.name == "SHA256SUMS":
                continue
            digest = hashlib.sha256()
            with path.open("rb") as source:
                for block in iter(lambda: source.read(1024 * 1024), b""):
                    digest.update(block)
            checksums.write(f"{digest.hexdigest()}  {path.name}\n")
