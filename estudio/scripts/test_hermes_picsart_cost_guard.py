import copy
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch, AsyncMock

HERE = Path(__file__).parent
SPEC = importlib.util.spec_from_file_location("studio_cost_guard", HERE / "hermes_picsart_cost_guard.py")
guard_module = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(guard_module)
BRIDGE_SPEC = importlib.util.spec_from_file_location("cost_test_bridge", HERE / "hermes-estudio-bridge.py")
bridge = importlib.util.module_from_spec(BRIDGE_SPEC)
BRIDGE_SPEC.loader.exec_module(bridge)


class FakeRegistry:
    def __init__(self):
        self.entries = {}

    def deregister(self, name):
        self.entries.pop(name, None)


class RuntimeFixture:
    def __init__(self):
        self.registry = FakeRegistry()
        self.calls = []
        self.tools = [SimpleNamespace(name=name, description="Reviewed fixture contract", inputSchema={"type": "object"}) for name in guard_module.CONTRACTS]
        self.tools.append(SimpleNamespace(name="picsart_generate", description="Spends credits", inputSchema={"type": "object"}))
        self.contracts = {tool.name: guard_module.contract_hash(tool) for tool in self.tools if tool.name != "picsart_generate"}
        self.profile = {"picsart-gen-ai": {"url": guard_module.PICSART_URL, "sampling": {"enabled": True}, "auth": "fixture-only"}, "another-account": {"url": guard_module.PICSART_URL}}
        self.original_profile = copy.deepcopy(self.profile)
        self.mcp = SimpleNamespace(_load_mcp_config=lambda: self.profile)

        def handler(server, tool, timeout):
            def call(args, **kwargs):
                self.calls.append((server, tool, args))
                if tool == "picsart_scene_export":
                    return json.dumps({"structuredContent": {"job": {"kind": "media", "workflow": "scene-render", "id": "existing-export"}}})
                return json.dumps({"result": {"ok": True}})
            return call

        def register(name, server, config):
            names = []
            for tool in server._tools:
                if tool.name in config.get("tools", {}).get("include", []):
                    prefixed = name + "_" + tool.name
                    self.registry.entries[prefixed] = self.mcp._make_tool_handler(name, tool.name, 35)
                    names.append(prefixed)
            return names

        def connect(servers):
            names = []
            for name, config in servers.items():
                self.server = SimpleNamespace(_tools=self.tools, _config=config)
                names += self.mcp._register_server_tools(name, self.server, config)
            return names

        self.mcp._make_tool_handler = handler
        self.mcp._register_server_tools = register
        self.mcp.register_mcp_servers = connect
        self.mcp.discover_mcp_tools = lambda: self.mcp.register_mcp_servers(self.mcp._load_mcp_config())

    def start(self):
        self.guard = guard_module.ZeroExtraCreditGuard("picsart-gen-ai", contracts=self.contracts)
        self.guard.install(self.mcp, self.registry)
        self.mcp.discover_mcp_tools()
        self.guard.assert_ready()
        return self.guard


class CostGuardTests(unittest.TestCase):
    def test_missing_and_positive_budget_are_separate_from_explicit_zero(self):
        self.assertIsNone(bridge.picsart_extra_budget({}))
        self.assertEqual(bridge.picsart_extra_budget({"picsartExtraCreditBudget": 0}), 0)
        self.assertEqual(bridge.picsart_extra_budget({"picsartExtraCreditBudget": 8}), 8)
        for value in (None, True, False, "0", -1, float("nan"), float("inf")):
            with self.assertRaisesRegex(ValueError, "picsart_extra_budget_invalid"):
                bridge.picsart_extra_budget({"picsartExtraCreditBudget": value})

    def test_discovery_keeps_account_and_auth_unchanged_but_disables_sampling(self):
        runtime = RuntimeFixture()
        runtime.start()
        self.assertEqual(runtime.profile, runtime.original_profile)
        self.assertEqual(set(runtime.mcp._load_mcp_config()), {"picsart-gen-ai"})
        self.assertFalse(runtime.server._config["sampling"]["enabled"])
        self.assertEqual(runtime.server._config["auth"], "fixture-only")
        self.assertFalse(runtime.server._config["tools"]["resources"])
        self.assertTrue(runtime.server._config["tools"]["include"])
        self.assertNotIn("picsart-gen-ai_picsart_generate", runtime.registry.entries)

    def test_paid_unknown_and_wrong_server_are_blocked_before_underlying_call(self):
        runtime = RuntimeFixture(); runtime.start()
        for server, tool in [("picsart-gen-ai", "picsart_generate"), ("picsart-gen-ai", "picsart_media_transcribe"), ("other", "picsart_scene_export")]:
            response = runtime.mcp._make_tool_handler(server, tool, 35)({})
            self.assertEqual(json.loads(response)["code"], "picsart_extra_credit_budget_blocked")
        self.assertEqual(runtime.calls, [])

    def test_refresh_and_old_handler_cannot_bypass_changed_contract(self):
        runtime = RuntimeFixture(); guard = runtime.start()
        old = runtime.registry.entries["picsart-gen-ai_picsart_scene_export"]
        next(tool for tool in runtime.tools if tool.name == "picsart_scene_export").description = "Now charges credits"
        runtime.tools.append(SimpleNamespace(name="picsart_new_paid", description="unknown", inputSchema={}))
        with self.assertRaisesRegex(ValueError, "contract_changed"):
            runtime.mcp._register_server_tools("picsart-gen-ai", runtime.server, runtime.profile["picsart-gen-ai"])
        self.assertNotIn("picsart_scene_export", guard.allowed)
        self.assertEqual(json.loads(old({}))["code"], "picsart_extra_credit_budget_blocked")
        self.assertEqual(runtime.registry.entries, {})
        self.assertEqual(runtime.calls, [])

    def test_empty_include_never_reaches_hermes_allow_all_semantics(self):
        with self.assertRaisesRegex(ValueError, "empty_allowlist"):
            guard_module.ZeroExtraCreditGuard("picsart", contracts={})
        runtime = RuntimeFixture(); guard = runtime.start()
        with self.assertRaisesRegex(ValueError, "empty_allowlist"):
            guard.restricted_config(runtime.profile["picsart-gen-ai"], [])

    def test_status_only_polls_exact_job_returned_by_free_export(self):
        runtime = RuntimeFixture(); runtime.start()
        call = lambda tool, args: runtime.mcp._make_tool_handler("picsart-gen-ai", tool, 35)(args)
        job = {"kind": "media", "workflow": "scene-render", "id": "existing-export"}
        self.assertIn("error", json.loads(call("picsart_job_status", {"job": job})))
        call("picsart_scene_export", {"scene": {"layers": []}})
        self.assertNotIn("error", json.loads(call("picsart_job_status", {"job": job, "waitSeconds": 1})))
        for args in ({"job": job, "saveToDrive": True}, {"job": job, "batch": []}, {"job": {**job, "id": "external"}}, {"job": {**job, "kind": "generation"}}, {"job": job, "model": "paid"}):
            self.assertIn("error", json.loads(call("picsart_job_status", args)))
        self.assertEqual([item[1] for item in runtime.calls], ["picsart_scene_export", "picsart_job_status"])

    def test_cost_audit_contains_no_arguments_tokens_or_urls(self):
        runtime = RuntimeFixture()
        with tempfile.TemporaryDirectory() as folder:
            audit = Path(folder) / "events.jsonl"
            guard = guard_module.ZeroExtraCreditGuard("picsart-gen-ai", audit, runtime.contracts)
            guard.install(runtime.mcp, runtime.registry); runtime.mcp.discover_mcp_tools()
            runtime.mcp._make_tool_handler("picsart-gen-ai", "picsart_generate", 35)({"secret": "sk-private", "url": "https://private.invalid/?token=secret"})
            logged = audit.read_text()
            self.assertIn('"decision": "blocked"', logged)
            self.assertNotIn("sk-private", logged)
            self.assertNotIn("https:", logged)

    def test_export_provenance_is_persisted_and_required_by_zero_budget_recovery(self):
        runtime = RuntimeFixture()
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            guard = guard_module.ZeroExtraCreditGuard("picsart-gen-ai", directory / "events.jsonl", runtime.contracts)
            guard.install(runtime.mcp, runtime.registry); runtime.mcp.discover_mcp_tools()
            runtime.mcp._make_tool_handler("picsart-gen-ai", "picsart_scene_export", 35)({"scene": {}})
            job = {"kind": "media", "workflow": "scene-render", "id": "existing-export"}
            proof = json.loads((directory / "cost-export-jobs.json").read_text())
            self.assertEqual(proof["exports"], [guard_module.job_key(job)])
            bridge._write_edit_json(directory, "request.json", {"picsartExtraCreditBudget": 0, "mcpServer": "picsart-gen-ai"})
            bridge._write_edit_json(directory, "checkpoint.json", {"job": job})
            caller = AsyncMock(return_value=({"status": "COMPLETED", "result": {"url": "https://gcdn.picsart.com/final.mp4"}}, False))
            with patch.object(bridge, "_call_picsart_mcp_tool", caller):
                self.assertEqual(bridge.resume_edit_export(directory, {"mcp_servers": runtime.profile}, directory, "task"), "https://gcdn.picsart.com/final.mp4")
                bridge._write_edit_json(directory, "checkpoint.json", {"job": {**job, "id": "external"}})
                with self.assertRaisesRegex(ValueError, "budget_blocked"):
                    bridge.resume_edit_export(directory, {"mcp_servers": runtime.profile}, directory, "task")
            self.assertEqual(caller.call_count, 1)

    def test_only_known_forwarding_wrapper_is_compatible(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "hermes_cli").mkdir(); (root / "hermes_cli/main.py").write_text("")
            (root / "venv/bin").mkdir(parents=True)
            entry = root / "venv/bin/hermes"
            entry.write_text("#!/venv/bin/python\nfrom hermes_cli.main import main\nmain()\n")
            wrapper = root / "hermes"
            wrapper.write_text(f'#!/usr/bin/env bash\nunset PYTHONPATH PYTHONHOME\nexec "{entry}" "$@"\n')
            with patch.object(bridge.sys, "path", [str(root), *sys.path]):
                args = bridge.guarded_edit_command(wrapper, ["file", "skills", "picsart-gen-ai"], "test", root)
                self.assertIn("hermes_picsart_cost_guard.py", args[1])
                wrapper.write_text(f'#!/usr/bin/env bash\nexport HERMES_HOME=other\nexec "{entry}" "$@"\n')
                with self.assertRaisesRegex(ValueError, "unsupported_runtime"):
                    bridge.guarded_edit_command(wrapper, ["picsart-gen-ai"], "test", root)

    def test_real_subprocess_bootstrap_is_installed_before_cli_and_preserves_home(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "hermes_cli").mkdir(); (root / "hermes_cli/__init__.py").write_text("")
            (root / "tools").mkdir(); (root / "tools/__init__.py").write_text("")
            fixture_path = HERE / "test_hermes_picsart_cost_guard.py"
            (root / "tools/registry.py").write_text("registry = None\n")
            (root / "tools/mcp_tool.py").write_text("")
            (root / "hermes_cli/main.py").write_text("def main():\n import os,json\n from tools.mcp_tool import _load_mcp_config\n cfg=_load_mcp_config()\n assert cfg['picsart-gen-ai']['sampling']['enabled'] is False\n assert os.environ['HERMES_HOME']=='unchanged-home'\n print(json.dumps({'cliReached':True,'sampling':False}))\n return 0\n")
            script = "\n".join([
                "import importlib.util,sys,types",
                f"spec=importlib.util.spec_from_file_location('fixture', {str(fixture_path)!r})",
                "fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)",
                "runtime=fixture.RuntimeFixture()",
                "fixture.guard_module.CONTRACTS=runtime.contracts",
                "sys.modules['tools.mcp_tool']=runtime.mcp",
                "sys.modules['tools.registry']=types.SimpleNamespace(registry=runtime.registry)",
                f"raise SystemExit(fixture.guard_module.bootstrap({str(root)!r},'picsart-gen-ai',['--oneshot','fixture']))",
            ])
            result = subprocess.run([sys.executable, "-c", script], env={**os.environ, "HERMES_HOME": "unchanged-home"}, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertIn("HERMES_COST_GUARD:", result.stdout)
            self.assertIn('"cliReached": true', result.stdout)


if __name__ == "__main__":
    unittest.main()
