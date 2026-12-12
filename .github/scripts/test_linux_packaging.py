import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import unittest


class LinuxPackagingTest(unittest.TestCase):
    def test_release_without_copied_cef_metadata(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            script = Path("apps/desktop/scripts/linux-packaging/stage-cef.py")
            (root / script.parent).mkdir(parents=True)
            shutil.copyfile(Path(__file__).resolve().parents[2] / script, root / script)
            target = root / "apps/desktop/src-tauri/target"
            sdk = target / "cef-sdk/154.0.34"
            for arch in ("x86_64", "aarch64"):
                runtime = sdk / f"cef_linux_{arch}"
                (runtime / "locales").mkdir(parents=True)
                for name in ("CREDITS.html", "libcef.so", "resources.pak", "icudtl.dat",
                             "chrome_100_percent.pak", "chrome_200_percent.pak",
                             "v8_context_snapshot.bin", "locales/en-US.pak"):
                    (runtime / name).write_text(arch)
                archive = f"cef-{arch}.tar.bz2"
                (runtime / "archive.json").write_text(json.dumps({"name": archive}))
                with tarfile.open(sdk / archive, "w:bz2") as source:
                    source.add(runtime / "CREDITS.html", arcname=f"cef-{arch}/LICENSE.txt")

            for arch in ("x86_64", "aarch64"):
                triple = f"{arch}-unknown-linux-gnu"
                release = target / triple / "release"
                release.mkdir(parents=True)
                (release / "carbon-helper").write_text(arch)
                subprocess.run([sys.executable, root / script, triple], check=True,
                               env=dict(os.environ, CEF_PATH=str(sdk.parent)))
                self.assertEqual((release / "libcef.so").read_text(), arch)
                config = json.loads((release / "cef-package.conf.json").read_text())
                for kind in ("deb", "rpm", "appimage"):
                    files = config["bundle"]["linux"][kind]["files"]
                    locales = Path(files["/usr/lib/carbon/cef/locales"])
                    self.assertEqual((locales / "en-US.pak").read_text(), arch)
                    for name in ("LICENSE.txt", "carbon-helper", "libcef.so"):
                        self.assertEqual(Path(files[f"/usr/lib/carbon/cef/{name}"]).read_text(), arch)

    def test_beta_versions_are_confined_to_linux_build(self):
        repo = Path(__file__).resolve().parents[2]
        desktop = repo / "apps/desktop"
        script = desktop / "scripts/linux-packaging/beta.py"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "src-tauri").mkdir()
            for name in ("package.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock",
                         "src-tauri/tauri.conf.json", "src-tauri/tauri.cli.conf.json"):
                shutil.copyfile(desktop / name, root / name)
            command = [sys.executable, script, "prepare"]
            for tag in ("v1.2.3-beta.1", "linux-v1.2.3", "linux-v1.2.3-beta.01"):
                result = subprocess.run([*command, tag], cwd=root, capture_output=True)
                self.assertNotEqual(result.returncode, 0)
            subprocess.run([*command, "linux-v1.2.3-beta.4"], cwd=root, check=True)
            for name in ("package.json", "src-tauri/tauri.conf.json"):
                self.assertEqual(json.loads((root / name).read_text())["version"], "1.2.3-beta.4")
            for name in ("src-tauri/Cargo.toml", "src-tauri/Cargo.lock"):
                self.assertIn('name = "carbon"\nversion = "1.2.3-beta.4"', (root / name).read_text())
            overlay = json.loads((root / "src-tauri/tauri.cli.conf.json").read_text())
            self.assertEqual(overlay["version"], "1.2.3")
            self.assertEqual(overlay["bundle"]["linux"]["rpm"]["release"], "0.beta.4")
            self.assertEqual(overlay["bundle"]["externalBin"], ["target/cli/carbon-cli"])
