"""Static checks on the App packaging. Run: python3 test/package.test.py"""
import json
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "mcp_hub"
DIGEST = "sha256:99d5567db3ccc463611fa5c935c7188ffdb16477f801a0cc50e7803841e0c5c0"


class PackageTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = yaml.safe_load((APP / "config.yaml").read_text())
        cls.example_text = (APP / "mcp.json.example").read_text()
        cls.example = json.loads(cls.example_text)

    def test_manifest_basics(self):
        c = self.config
        self.assertEqual(c["slug"], "mcp_hub")
        self.assertIs(c["init"], False)
        self.assertTrue({"aarch64", "amd64"} <= set(c["arch"]))
        self.assertNotIn("image", c)
        self.assertIn("addon_config:rw", c["map"])
        self.assertEqual(c["ports"], {"80/tcp": None})

    def test_totp_secret_visible_in_ui(self):
        # Optional options without a default are hidden in the HA UI.
        self.assertEqual(self.config["options"].get("totp_secret"), "")

    def test_every_option_has_schema(self):
        self.assertLessEqual(set(self.config["options"]), set(self.config["schema"]))

    def test_example_servers(self):
        servers = self.example["mcpServers"]
        self.assertEqual(set(servers), {"imap-icloud", "imap-gmail"})
        for name, s in servers.items():
            with self.subTest(name):
                self.assertEqual(s["command"], "imap-mcp")
                self.assertEqual(s["env"]["IMAP_ALLOW_TOOLS"], "essential")
                self.assertEqual(s["denyTools"], ["delete_messages"])
                self.assertNotIn("IMAP_READ_ONLY", s["env"])

    def test_example_vars_have_default_env_entries(self):
        refs = set(re.findall(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", self.example_text))
        names = {e["name"] for e in self.config["options"]["env"]}
        self.assertTrue(refs)
        self.assertLessEqual(refs, names)

    def test_dockerfile_pins(self):
        d = (APP / "Dockerfile").read_text()
        self.assertIn(DIGEST, d)
        self.assertIn("@ni-c/imap-mcp@0.9.0", d)

    def test_repository_url(self):
        r = yaml.safe_load((ROOT / "repository.yaml").read_text())
        self.assertEqual(r["url"], "https://github.com/mishagray/ha-mcp-hub")


if __name__ == "__main__":
    unittest.main()
