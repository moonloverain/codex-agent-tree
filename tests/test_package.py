"""Check the published layout from an unrelated working directory."""
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


class TestDistribution(unittest.TestCase):
    def test_portable_mcp_entry(self):
        catalog = json.loads((ROOT / ".agents/plugins/marketplace.json").read_text("utf8"))
        plugin, = catalog["plugins"]
        install = (ROOT / plugin["source"]["path"]).resolve()
        self.assertEqual(install, ROOT / "plugins/agent-tree")
        manifest = json.loads((install / ".codex-plugin/plugin.json").read_text("utf8"))
        self.assertEqual(manifest["name"], plugin["name"])
        self.assertEqual(catalog["name"], "codex-agent-tree")
        config = json.loads((install / manifest["mcpServers"]).read_text("utf8"))
        server = config["mcpServers"]["agent_tree"]
        self.assertEqual(server["cwd"], ".")
        self.assertEqual(server["command"], "python")
        self.assertEqual(set(server["env_vars"]), {"CODEX_HOME", "CODEX_SQLITE_HOME", "CODEX_APP_RUNTIME_CLI_PATH"})
        self.assertNotIn("env", server)
        requests = [
            ("initialize", {}),
            ("tools/list", {}),
            ("resources/read", {"uri": "ui://agent-tree/sidebar-v9.html"}),
        ]
        data = "".join(json.dumps(dict(jsonrpc="2.0", id=i, method=m, params=p)) + "\n"
                       for i, (m, p) in enumerate(requests, 1))
        with tempfile.TemporaryDirectory(suffix="-codex") as temp:
            import os
            env = dict(os.environ, CODEX_HOME=temp, CODEX_SQLITE_HOME=temp)
            result = subprocess.run([sys.executable, *server["args"]], cwd=install / server["cwd"],
                                    input=data, capture_output=True, timeout=15, check=True,
                                    encoding="utf8", env=env)
        out = {item["id"]: item["result"] for item in map(json.loads, result.stdout.splitlines())}
        self.assertEqual(out[1]["serverInfo"]["version"], manifest["version"])
        self.assertIn("open_agent_tree_panel", {tool["name"] for tool in out[2]["tools"]})
        self.assertIn("panel-template", out[3]["contents"][0]["text"])
