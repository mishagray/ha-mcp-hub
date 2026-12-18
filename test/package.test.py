"""Static checks on the App packaging. Run: python3 test/package.test.py"""
import json
import re
import unittest
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
APP = ROOT / "mcp_hub"
SERVERS = APP / "servers"
FROM_RE = re.compile(r"^FROM ghcr\.io/ni-c/mcp-hub:(\d+\.\d+\.\d+)@sha256:[0-9a-f]{64}$", re.M)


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

    def test_dockerfile_pins_base_image_by_digest(self):
        self.assertRegex((APP / "Dockerfile").read_text(), FROM_RE)

    def test_dockerfile_installs_servers_from_lockfile(self):
        d = (APP / "Dockerfile").read_text()
        self.assertIn("npm ci", d)
        self.assertIn("--ignore-scripts", d)
        self.assertNotIn("npm install -g", d)

    def test_servers_pinned_exactly_and_locked(self):
        pkg = json.loads((SERVERS / "package.json").read_text())
        deps = pkg["dependencies"]
        self.assertEqual(set(deps), {"@ni-c/imap-mcp", "@ni-c/smtp-mcp", "@ni-c/caldav-mcp", "@ni-c/carddav-mcp",
                                     "@modelcontextprotocol/server", "zod"})
        for name, ver in deps.items():
            self.assertRegex(ver, r"^\d+\.\d+\.\d+$", name)
        lock = json.loads((SERVERS / "package-lock.json").read_text())
        self.assertEqual(lock["lockfileVersion"], 3)
        for name, ver in deps.items():
            self.assertEqual(lock["packages"]["node_modules/" + name]["version"], ver)

    def test_every_server_binary_is_linked(self):
        d = (APP / "Dockerfile").read_text()
        for b in ("imap-mcp", "smtp-mcp", "caldav-mcp", "carddav-mcp"):
            self.assertIn(f"node_modules/.bin/{b} /usr/local/bin/{b}", d)

    def test_sendblue_server_is_baked_in(self):
        d = (APP / "Dockerfile").read_text()
        self.assertIn("COPY servers/sendblue-mcp/ ./sendblue-mcp/", d)
        self.assertIn("/opt/mcp-servers/sendblue-mcp/server.mjs /usr/local/bin/sendblue-mcp", d)
        self.assertTrue((SERVERS / "sendblue-mcp" / "server.mjs").read_text().startswith("#!/usr/bin/env node"))

    def test_parcel_server_is_baked_in(self):
        d = (APP / "Dockerfile").read_text()
        self.assertIn("COPY servers/parcel-mcp/ ./parcel-mcp/", d)
        self.assertIn("/opt/mcp-servers/parcel-mcp/server.mjs /usr/local/bin/parcel-mcp", d)
        self.assertTrue((SERVERS / "parcel-mcp" / "server.mjs").read_text().startswith("#!/usr/bin/env node"))

    def test_ci_runs_the_parcel_server_test(self):
        self.assertIn("node --test test/parcel-server.test.mjs", (ROOT / ".github" / "workflows" / "ci.yml").read_text())

    def test_app_version_tracks_hub_version(self):
        hub = FROM_RE.search((APP / "Dockerfile").read_text()).group(1)
        self.assertRegex(str(self.config["version"]), r"^" + re.escape(hub) + r"-\d+$")

    def test_dependabot_watches_servers_and_base_image(self):
        cfg = yaml.safe_load((ROOT / ".github" / "dependabot.yml").read_text())
        got = {(u["package-ecosystem"], u["directory"]) for u in cfg["updates"]}
        self.assertLessEqual({("npm", "/mcp_hub/servers"), ("docker", "/mcp_hub")}, got)

    def test_repository_url(self):
        r = yaml.safe_load((ROOT / "repository.yaml").read_text())
        self.assertEqual(r["url"], "https://github.com/mishagray/ha-mcp-hub")


if __name__ == "__main__":
    unittest.main()
