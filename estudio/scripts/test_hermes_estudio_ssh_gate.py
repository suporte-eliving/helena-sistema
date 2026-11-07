import importlib.util
import io
import os
from pathlib import Path
import re
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("hermes-estudio-ssh-gate.py")
SPEC = importlib.util.spec_from_file_location("ssh_gate", SCRIPT)
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)
ORG = "685b4119-eb44-4f2c-b901-41845cd845cf"
OTHER = "00000000-0000-4000-8000-000000009999"
BRIDGE = "/opt/hermes-estudio/bridge"


class SshGateTests(unittest.TestCase):
    def command(self, mode="--estudio-diagnostics", org=ORG):
        return f"{BRIDGE} {mode} --organization-id {org}"

    def test_accepts_all_real_bridge_modes_and_no_invented_mode(self):
        source = SCRIPT.with_name("hermes-estudio-bridge.py").read_text(encoding="utf-8")
        real_modes = set(re.findall(r'mode\.add_argument\("(--estudio-[a-z-]+)"', source))
        self.assertEqual(gate.ALLOWED_MODES, real_modes)
        for mode in real_modes:
            with self.subTest(mode=mode):
                self.assertEqual(gate.authorized_argv(self.command(mode), ORG, BRIDGE),
                                 [BRIDGE, mode, "--organization-id", ORG])

    def test_rejects_wrong_org_shells_arguments_and_subsystems(self):
        bad = ["", "sftp", "scp -t /tmp/upload", "bash", "sh -c 'id'",
               self.command(org=OTHER), self.command(org="not-a-uuid"),
               self.command() + " --config /tmp/other.json",
               self.command() + " --estudio-edit", self.command() + " extra",
               self.command().replace(BRIDGE, "/usr/bin/python3"),
               self.command().replace("--estudio-diagnostics", "--version"),
               self.command().replace("--organization-id", "--organization-id="),
               self.command().replace(ORG, "{" + ORG + "}"),
               "MODE=x " + self.command(), self.command() + "\n",
               self.command() + "\x00", '"' + self.command()]
        for suffix in ["; id", " && id", " | cat", " > /tmp/file", " $(id)", " `id`", " # comment"]:
            bad.append(self.command() + suffix)
        for value in bad:
            with self.subTest(command=value):
                with self.assertRaises(ValueError):
                    gate.authorized_argv(value, ORG, BRIDGE)

    def test_rejects_invalid_operator_binding(self):
        for bridge in ["bridge", "//opt/hermes/bridge", "/opt/../bin/sh", "/opt/bridge/", "/opt/bridge;id"]:
            with self.subTest(bridge=bridge), self.assertRaises(ValueError):
                gate.authorized_argv(self.command(), ORG, bridge)

    def test_executes_exactly_bound_bridge_and_preserves_stdin(self):
        stdin = io.StringIO('{"briefing":"original JSON"}\n')
        with patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": self.command("--estudio-edit")}):
            with patch.object(gate.os, "execv") as execute, patch.object(gate.sys, "stdin", stdin):
                self.assertEqual(gate.main(["--organization-id", ORG, "--bridge", BRIDGE]), 0)
                execute.assert_called_once_with(BRIDGE, [BRIDGE, "--estudio-edit", "--organization-id", ORG])
                self.assertEqual(stdin.tell(), 0)

    def test_refusal_never_executes_fallback(self):
        with patch.dict(os.environ, {"SSH_ORIGINAL_COMMAND": self.command(org=OTHER)}):
            with patch.object(gate.os, "execv") as execute, patch.object(gate.sys, "stderr", io.StringIO()):
                self.assertEqual(gate.main(["--organization-id", ORG, "--bridge", BRIDGE]), 126)
                execute.assert_not_called()


if __name__ == "__main__":
    unittest.main()
