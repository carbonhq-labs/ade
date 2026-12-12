import copy
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location("merge", Path(__file__).with_name("merge-linux-manifest.py"))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class LinuxManifestTest(unittest.TestCase):
    def setUp(self):
        self.manifest = {"version": "1.2.3-beta.1", "platforms": {"darwin-aarch64": {"url": "mac"}}}
        self.candidates = []
        prefix = "https://github.com/owner/repo/releases/download/v1.2.3-beta.1"
        for arch, alias in (("x86_64", "amd64"), ("aarch64", "arm64")):
            for kind, suffix in (("appimage", f"{arch}.AppImage"), ("deb", f"{alias}.deb"), ("rpm", f"{arch}.rpm")):
                entry = {"signature": "signed", "url": f"{prefix}/Carbon {suffix}"}
                self.candidates.append({"version": self.manifest["version"],
                                        "platforms": {f"linux-{arch}-{kind}": entry}})

    def test_merge_preserves_mac_and_encodes_asset(self):
        result = module.merge(self.manifest, self.candidates, "owner/repo")
        self.assertEqual(result["platforms"]["darwin-aarch64"], {"url": "mac"})
        self.assertIn("Carbon%20x86_64.AppImage", result["platforms"]["linux-x86_64-appimage"]["url"])

    def test_reject_package_for_another_architecture(self):
        item = self.candidates[0]["platforms"]["linux-x86_64-appimage"]
        item["url"] = item["url"].replace("x86_64", "aarch64")
        with self.assertRaises(ValueError):
            module.merge(self.manifest, self.candidates, "owner/repo")

    def test_reject_incomplete_duplicate_stale_unsigned_and_foreign(self):
        cases = [self.candidates[:1], self.candidates + self.candidates[:1]]
        for field, value in (("version", "1.2.2"), ("signature", ""), ("url", "https://evil.test/a.AppImage")):
            candidate = copy.deepcopy(self.candidates)
            if field == "version":
                candidate[0][field] = value
            else:
                candidate[0]["platforms"]["linux-x86_64-appimage"][field] = value
            cases.append(candidate)
        for candidate in cases:
            with self.subTest(candidate=candidate), self.assertRaises(ValueError):
                module.merge(copy.deepcopy(self.manifest), candidate, "owner/repo")
