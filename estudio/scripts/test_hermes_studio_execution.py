import importlib.util
from contextlib import closing
import json
import io
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, Mock, patch

SPEC = importlib.util.spec_from_file_location("studio_bridge", Path(__file__).with_name("hermes-estudio-bridge.py"))
bridge = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(bridge)


class StudioExecutionTests(unittest.TestCase):
    def test_scene_direction_covers_native_choices_and_combined_functions(self):
        text = bridge.scene_direction_for_hermes()
        self.assertIn("native-scenes-v1", text)
        self.assertIn("kinetic-promo-story", text)
        self.assertIn("primaryRole", text)
        self.assertIn("secondaryRoles", text)
        self.assertIn("models-used.json", text)
        policy = json.loads((Path(__file__).parent.parent / "packs" / "scene-direction.json").read_text(encoding="utf-8"))
        catalog = json.loads((Path(__file__).parent.parent / "packs" / "catalog.compact.json").read_text(encoding="utf-8"))
        ids = {item["id"] for item in catalog["templates"]}
        self.assertTrue(all(candidate in ids for choices in policy["roles"].values() for candidate in choices))

    def test_scene_policy_is_not_skipped_by_a_version_tag(self):
        self.assertIn("DIREÇÃO OBRIGATÓRIA", bridge.scene_direction_addendum("native-scenes-v1"))
        current = bridge.scene_direction_for_hermes()
        self.assertNotIn("DIREÇÃO OBRIGATÓRIA", bridge.scene_direction_addendum(current))
        self.assertIn("catalog.compact.json", bridge.scene_direction_addendum(current))

    def test_replayed_job_receipt_preserves_completed_export_checkpoint(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            job = {"kind": "media", "workflow": "scene-render", "id": "job-1"}
            bridge._write_edit_json(directory, "checkpoint.json", {"job": job, "phase": "export", "exportUrl": "https://gcdn.picsart.com/final.mp4"})
            bridge._write_edit_json(directory, "receipt.json", {"operation": "picsart_scene_export", "job": job})
            checkpoint = bridge.capture_edit_checkpoint(directory, "task")
            self.assertEqual(checkpoint["phase"], "export")
            self.assertEqual(checkpoint["exportUrl"], "https://gcdn.picsart.com/final.mp4")

    def test_checkpoint_survives_timeout_and_preserves_opaque_job(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            job = {"kind": "media", "workflow": "scene-render", "id": "job-1", "ctx": {"opaque": "do-not-rebuild"}}
            bridge._write_edit_json(directory, "receipt.json", {"operation": "picsart_scene_export", "scene": {"layers": []}, "job": job})
            process = Mock(args=["hermes"])
            process.communicate.side_effect = subprocess.TimeoutExpired("hermes", 5)
            with patch.object(bridge, "empty_compression_loop", return_value=True), self.assertRaisesRegex(RuntimeError, "hermes_context_loop"):
                bridge.communicate_edit(process, directory, on_checkpoint=lambda: bridge.capture_edit_checkpoint(directory, "task"))
            self.assertEqual(bridge._read_edit_json(directory / "checkpoint.json")["job"], job)

    def test_recovery_polls_same_account_and_job_without_inference_or_export(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            job = {"kind": "media", "workflow": "scene-render", "id": "job-1", "ctx": {"signature": "opaque"}}
            bridge._write_edit_json(directory, "checkpoint.json", {"job": job, "phase": "job"})
            bridge._write_edit_json(directory, "request.json", {"mcpServer": "picsart-2", "inputUrls": ["https://gcdn.picsart.com/source.mp4"]})
            profile = {"mcp_servers": {name: {"url": bridge.PICSART_URL} for name in ("picsart-gen-ai", "picsart-2")}}
            call = AsyncMock(return_value=({"status": "COMPLETED", "result": {"urls": ["https://gcdn.picsart.com/final.mp4"]}}, False))
            with patch.object(bridge, "_call_picsart_mcp_tool", call), patch.object(bridge.subprocess, "Popen") as spawn:
                url = bridge.resume_edit_export(directory, profile, directory, "task")
                self.assertEqual(url, "https://gcdn.picsart.com/final.mp4")
                self.assertEqual(call.call_args.args[2:], ("picsart_job_status", {"job": job, "waitSeconds": 20}))
                self.assertEqual(set(call.call_args.args[1]["mcp_servers"]), {"picsart-2"})
                spawn.assert_not_called()
                call.reset_mock()
                self.assertEqual(bridge.resume_edit_export(directory, profile, directory, "task"), url)
                # A signed URL may expire: repeated recovery refreshes only the same job.
                self.assertEqual(call.call_count, 1)
                self.assertEqual(call.call_args.args[2], "picsart_job_status")

    def test_recovery_cannot_call_generation_or_use_source_as_final(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            source = "https://gcdn.picsart.com/source.mp4"
            bridge._write_edit_json(directory, "request.json", {"inputUrls": [source]})
            with patch.object(bridge, "_call_picsart_mcp_tool") as call:
                bridge._write_edit_json(directory, "checkpoint.json", {"job": {"kind": "generation", "workflow": "create", "id": "other"}})
                with self.assertRaisesRegex(RuntimeError, "hermes_recovery_unavailable"):
                    bridge.resume_edit_export(directory, {}, directory, "task")
                bridge._write_edit_json(directory, "checkpoint.json", {"exportUrl": source})
                with self.assertRaisesRegex(ValueError, "hermes_recovery_invalid"):
                    bridge.resume_edit_export(directory, {}, directory, "task")
                call.assert_not_called()

    def test_pending_job_is_checkpointed_without_resubmission(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            job = {"kind": "media", "workflow": "scene-render", "id": "job-1"}
            bridge._write_edit_json(directory, "checkpoint.json", {"job": job})
            bridge._write_edit_json(directory, "request.json", {"mcpServer": "picsart-gen-ai"})
            call = AsyncMock(return_value=({"status": "IN_PROGRESS"}, False))
            with patch.object(bridge, "_call_picsart_mcp_tool", call), self.assertRaisesRegex(RuntimeError, "hermes_recovery_pending"):
                bridge.resume_edit_export(directory, {"mcp_servers": {"picsart-gen-ai": {"url": bridge.PICSART_URL}}}, directory, "task")
            self.assertEqual(bridge._read_edit_json(directory / "checkpoint.json")["job"], job)
            self.assertEqual(call.call_count, 1)

    def test_recovery_only_never_validates_inputs_or_starts_model(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            org = "00000000-0000-4000-8000-000000000001"
            task = "00000000-0000-4000-8000-000000000002"
            directory = bridge._edit_directory(home, org, task)
            bridge._write_edit_json(directory, "request.json", {"organizationId": org, "taskId": task})
            (home / "config.yaml").write_text("{}")
            payload = {"schemaVersion": 1, "organizationId": org, "taskId": task, "recoveryOnly": True}
            with patch.object(bridge.sys, "stdin", SimpleNamespace(buffer=io.BytesIO(json.dumps(payload).encode()))), patch.dict(sys.modules, {"yaml": SimpleNamespace(safe_load=json.loads)}), patch.object(bridge, "resume_edit_export", return_value="https://gcdn.picsart.com/final.mp4") as resume, patch.object(bridge, "verify_https_video") as verify, patch.object(bridge, "prepare_edit_context") as prepare, patch.object(bridge.subprocess, "Popen") as spawn:
                bridge.edit(org, home, Path("hermes"))
                resume.assert_called_once()
                verify.assert_not_called()
                prepare.assert_not_called()
                spawn.assert_not_called()

    def test_diagnostics_redact_secrets_and_preserve_cause(self):
        sanitized = bridge._sanitize_error_text('401 Authorization: Bearer abc-secret api_key=sk-proj-secret https://gcdn.picsart.com/a?token=hidden')
        self.assertIn("401", sanitized)
        for secret in ("abc-secret", "sk-proj-secret", "hidden"):
            self.assertNotIn(secret, sanitized)

    def test_recovery_task_and_organization_paths_are_isolated(self):
        with tempfile.TemporaryDirectory() as folder:
            home = Path(folder)
            org = "00000000-0000-4000-8000-000000000001"
            task = "00000000-0000-4000-8000-000000000002"
            other = "00000000-0000-4000-8000-000000000003"
            self.assertNotEqual(bridge._edit_directory(home, org, task), bridge._edit_directory(home, other, task))
            with self.assertRaisesRegex(ValueError, "hermes_recovery_invalid"):
                bridge._edit_directory(home, org, "../escape")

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
