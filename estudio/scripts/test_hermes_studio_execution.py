import importlib.util
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch

SPEC = importlib.util.spec_from_file_location("studio_bridge", Path(__file__).with_name("hermes-estudio-bridge.py"))
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


class StudioExecutionTests(unittest.TestCase):
    def test_one_picsart_catalog_without_unrelated_integrations(self):
        servers = {name: {"url": bridge.PICSART_URL} for name in ["picsart-2", "picsart-gen-ai", "picsart-3"]}
        servers["hostinger"] = {"command": "hostinger"}
        self.assertEqual(bridge.edit_toolsets({"mcp_servers": servers}), ["file", "skills", "picsart-gen-ai"])
        self.assertEqual(len(servers), 4)

    def test_disabled_wrong_endpoint_and_invalid_names_are_not_selected(self):
        servers = {"picsart-gen-ai": {"url": bridge.PICSART_URL, "enabled": False},
                   "wrong": {"url": "https://example.com/mcp"},
                   "picsart,terminal": {"url": bridge.PICSART_URL}}
        with self.assertRaisesRegex(ValueError, "picsart_edit_tools_unavailable"):
            bridge.edit_toolsets({"mcp_servers": servers})

    def test_live_context_budget_preserves_accounts_and_original_backup(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            profile = {"model": {"provider": "openai-codex", "default": "example-model"}, "mcp_servers": {"picsart-gen-ai": {"url": bridge.PICSART_URL}}, "other": {"preserve": True}}
            original = json.dumps(profile)
            (home / "config.yaml").write_text(original)
            discovery = {"authenticated": True, "modelAvailable": True, "contextWindow": 272000}
            with patch.object(bridge, "openai_diagnostic", return_value=discovery), patch.dict(sys.modules, {"yaml": SimpleNamespace(safe_dump=lambda value, **_: json.dumps(value))}):
                bridge.prepare_edit_context(home, profile)
            saved = json.loads((home / "config.yaml").read_text())
            self.assertEqual(saved["model"]["context_length"], 272000)
            self.assertEqual(saved["other"], {"preserve": True})
            self.assertEqual(saved["mcp_servers"], profile["mcp_servers"])
            backups = list(home.glob("config.before-studio-context-*.yaml"))
            self.assertEqual(len(backups), 1)
            self.assertEqual(backups[0].read_text(), original)

    def test_unverified_context_fails_before_rewriting_or_inference(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            (home / "config.yaml").write_text("preserve")
            for discovery in [{}, {"authenticated": True, "modelAvailable": False, "contextWindow": 272000}, {"authenticated": True, "modelAvailable": True, "contextWindow": -1}]:
                with patch.object(bridge, "openai_diagnostic", return_value=discovery), self.assertRaisesRegex(ValueError, "model_context_unavailable"):
                    bridge.prepare_edit_context(home, {"model": {"provider": "openai-codex"}})
            self.assertEqual((home / "config.yaml").read_text(), "preserve")

    def test_guard_only_counts_empty_compressions_in_this_execution(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            with closing(sqlite3.connect(home / "state.db")) as database, database:
                database.execute("CREATE TABLE sessions(source,started_at,end_reason,tool_call_count,message_count,api_call_count DEFAULT 1)")
                database.executemany("INSERT INTO sessions(source,started_at,end_reason,tool_call_count,message_count) VALUES(?,?,?,?,?)", [("cli", 5, "compression", 0, 0), ("cli", 12, "compression", 1, 2), ("gateway", 13, "compression", 0, 0), ("cli", 14, "compression", 0, 0)])
                database.execute("INSERT INTO sessions VALUES('cli',13,'compression',0,0,9)")
                database.execute("INSERT INTO sessions VALUES('cli',13,'compression',0,0,6)")
            self.assertFalse(bridge.empty_compression_loop(home, 10))
            with closing(sqlite3.connect(home / "state.db")) as database, database:
                database.execute("INSERT INTO sessions VALUES('cli',15,'compression',0,0,1)")
            self.assertTrue(bridge.empty_compression_loop(home, 10))

    def test_guard_interrupts_wait_instead_of_repeating_paid_calls(self):
        process = Mock(args=["hermes"])
        process.communicate.side_effect = subprocess.TimeoutExpired("hermes", 5)
        with patch.object(bridge, "empty_compression_loop", return_value=True), self.assertRaisesRegex(RuntimeError, "hermes_context_loop"):
            bridge.communicate_edit(process, Path("/bound/home"))
        self.assertEqual(process.communicate.call_count, 1)

    def test_guard_detects_costly_compressions_in_the_same_cli_lineage(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            with closing(sqlite3.connect(home / "state.db")) as database, database:
                database.execute("CREATE TABLE sessions(id PRIMARY KEY,parent_session_id,source,started_at,end_reason,tool_call_count,message_count,api_call_count)")
                database.executemany("INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?)", [
                    ("run-1", None, "cli", 11, "compression", 0, 0, 8),
                    ("run-2", None, "cli", 12, "compression", 0, 0, 8),
                    ("continued", "run-1", "cli", 13, "compression", 1, 3, 8),
                ])
            self.assertFalse(bridge.empty_compression_loop(home, 10))
            with closing(sqlite3.connect(home / "state.db")) as database, database:
                database.execute("UPDATE sessions SET tool_call_count=0,message_count=0 WHERE id='continued'")
            self.assertTrue(bridge.empty_compression_loop(home, 10))
            self.assertFalse(bridge.empty_compression_loop(home, 14))

    def test_remote_edit_stops_when_the_ssh_parent_disappears(self):
        process = Mock(args=["hermes"])
        process.communicate.side_effect = subprocess.TimeoutExpired("hermes", 5)
        with patch.object(bridge.os, "getppid", side_effect=[451, 1]), patch.object(bridge, "empty_compression_loop", return_value=False):
            with self.assertRaisesRegex(InterruptedError, "hermes_cancelled"):
                bridge.communicate_edit(process, Path("/bound/home"), ssh_parent_pid=451)
        self.assertEqual(process.communicate.call_count, 1)

    def test_completed_export_is_returned_without_polling_again(self):
        process = Mock()
        process.communicate.return_value = ("EXPORT_URL:https://example.com/export.mp4", None)
        self.assertEqual(bridge.communicate_edit(process, Path("/bound/home")), process.communicate.return_value)
        self.assertEqual(process.communicate.call_count, 1)


if __name__ == "__main__":
    unittest.main()
