"""Process-local zero-extra-credit policy for the existing Hermes MCP client.

This is not another MCP server, account or Studio. It never edits the profile.
Contracts were reviewed against Picsart build 55.104.0 on 2026-11-09. Export,
validate, contact_sheet and editor are explicitly free in the vendor's shipped
picsart-video-rules skill; the other scene tools below say free in tools/list.
Tool/schema changes fail closed until reviewed. Model planning is independent.
"""
import argparse
import copy
import hashlib
import importlib
import json
import os
from pathlib import Path
import re
import sys
import uuid
from datetime import datetime, timezone

PICSART_URL = "https://api.picsart.com/gen-ai/mcp"
POLICY_VERSION = "picsart-extra-zero-20261109-v1"
CONTRACTS = {
    "picsart_scene_capabilities": "a504c8f497cc30a08ee6e87aedce28f61e376ea296116487aa374a437ada2520",
    "picsart_scene_validate": "0e7ea6a2b9bb3e705573c6e7c9ec051e60e241dad9da82274b773b1c3aed1a2a",
    "picsart_scene_export": "04b2af577b1becea180606833cce81c3cbdfcb40dcd2ceea5d4b8f3b2d382b0e",
    "picsart_scene_editor": "7f2766101aca25a48901191da332d4e31cb2b704a10d8ed2d794c2d1c78a21ee",
    "picsart_scene_contact_sheet": "3a1004b3a425b6c96d5d36ba0bd386d5a9e1e4f980b9a6334d82c9eb5e07b8b8",
    "picsart_scene_lint_layout": "f6f54ba802af05079c864847405692df3f9a5ca18e0054f55d73e4d88c8c04a3",
    "picsart_scene_query_layout": "35b86035c47d3cf2ce7bf564a8b46b109d8a83f5f866701868fe2173fd957a87",
    "picsart_scene_tune": "c2386443e170ef2f65edbd9e17877eafb79621b2b774132c62178d5880c78ff1",
    # This is only the result lookup of an export admitted below, not a claim
    # that every independent job/status operation has a zero-price contract.
    "picsart_job_status": "a3b88de41b985d0b4dfa4403dc1ce5bc1f76d60631fa51589a047126815ae17c",
}
REQUIRED = frozenset({"picsart_scene_capabilities", "picsart_scene_validate", "picsart_scene_contact_sheet", "picsart_scene_export", "picsart_job_status"})


def contract_hash(tool):
    value = {"description": getattr(tool, "description", None) or "", "inputSchema": getattr(tool, "inputSchema", {})}
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()


def job_key(job):
    if not isinstance(job, dict) or job.get("kind") != "media" or not isinstance(job.get("workflow"), str) or not isinstance(job.get("id"), str):
        return None
    if not job["id"] or not job["workflow"]:
        return None
    return hashlib.sha256(json.dumps(job, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


class ZeroExtraCreditGuard:
    def __init__(self, server_name, audit_file=None, contracts=None):
        if not re.fullmatch(r"[A-Za-z0-9_-]+", server_name or ""):
            raise ValueError("picsart_cost_guard_invalid_server")
        self.server_name = server_name
        self.contracts = dict(CONTRACTS if contracts is None else contracts)
        if not self.contracts:
            raise ValueError("picsart_cost_guard_empty_allowlist")
        self.allowed = frozenset()
        self.jobs = set()
        self.audit_file = Path(audit_file) if audit_file else None
        self.registry_names = set()

    def audit(self, tool, decision, reason):
        if not self.audit_file:
            return
        row = {"policy": POLICY_VERSION, "tool": tool, "decision": decision, "reason": reason,
               "at": datetime.now(timezone.utc).isoformat()}
        flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
        fd = os.open(self.audit_file, flags, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as output:
            output.write(json.dumps(row, ensure_ascii=False) + "\n")

    def restricted_config(self, config, names=None):
        if not isinstance(config, dict) or config.get("url", "").rstrip("/") != PICSART_URL or config.get("disabled") or config.get("enabled") is False:
            raise ValueError("picsart_cost_guard_invalid_server")
        include = sorted(self.contracts if names is None else names)
        if not include:
            # Hermes interprets include=[] as "all", so it must never reach it.
            raise ValueError("picsart_cost_guard_empty_allowlist")
        result = copy.deepcopy(config)
        result["tools"] = {"include": include, "resources": False, "prompts": False}
        result["sampling"] = {**result.get("sampling", {}), "enabled": False}
        return result

    def assert_ready(self):
        if not REQUIRED.issubset(self.allowed):
            raise ValueError("picsart_cost_guard_contract_changed")

    def remember_export_jobs(self, payload, depth=0):
        if depth > 5:
            return
        if isinstance(payload, str):
            try:
                payload = json.loads(payload)
            except (ValueError, TypeError):
                return
        if not isinstance(payload, dict) or payload.get("error") or payload.get("isError"):
            return
        key = job_key(payload.get("job"))
        if key:
            self.jobs.add(key)
            if self.audit_file:
                proof = self.audit_file.with_name("cost-export-jobs.json")
                if proof.is_symlink():
                    raise ValueError("picsart_cost_guard_failed")
                temporary = proof.with_name(proof.name + "." + uuid.uuid4().hex + ".tmp")
                fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w", encoding="utf-8") as output:
                    json.dump({"policy": POLICY_VERSION, "exports": sorted(self.jobs)}, output)
                    output.flush()
                    os.fsync(output.fileno())
                os.replace(temporary, proof)
        for name in ("result", "structuredContent"):
            self.remember_export_jobs(payload.get(name), depth + 1)

    def install(self, mcp, registry):
        """Patch objects only in this child process, before any discovery/model."""
        for name in ("_load_mcp_config", "register_mcp_servers", "_register_server_tools", "_make_tool_handler"):
            if not callable(getattr(mcp, name, None)):
                raise ValueError("picsart_cost_guard_unsupported_runtime")
        if not callable(getattr(registry, "deregister", None)):
            raise ValueError("picsart_cost_guard_unsupported_runtime")
        if getattr(mcp, "_servers", {}):
            raise ValueError("picsart_cost_guard_unsupported_runtime")
        original_load, original_connect = mcp._load_mcp_config, mcp.register_mcp_servers
        original_register, original_handler = mcp._register_server_tools, mcp._make_tool_handler

        def restrict_servers(servers):
            config = servers.get(self.server_name) if isinstance(servers, dict) else None
            return {self.server_name: self.restricted_config(config)}

        def load():
            return restrict_servers(original_load())

        def connect(servers):
            return original_connect(restrict_servers(servers))

        def register(name, server, config):
            if name != self.server_name:
                raise ValueError("picsart_cost_guard_invalid_server")
            verified = frozenset(tool.name for tool in server._tools
                                 if tool.name in self.contracts and contract_hash(tool) == self.contracts[tool.name])
            self.allowed = verified
            # Remove old handlers before re-registering; live references still
            # consult self.allowed, so a catalog refresh cannot bypass the gate.
            for registered in self.registry_names:
                registry.deregister(registered)
            self.registry_names.clear()
            self.assert_ready()
            restricted = self.restricted_config(config, verified)
            server._config = restricted
            names = original_register(name, server, restricted)
            self.registry_names.update(names)
            return names

        def make_handler(server_name, tool_name, timeout):
            original = original_handler(server_name, tool_name, timeout)

            def guarded(args, **kwargs):
                reason = None
                if server_name != self.server_name or tool_name not in self.allowed:
                    reason = "Ferramenta paga, desconhecida ou contrato alterado: bloqueada pelo orçamento extra Picsart de 0 créditos."
                elif tool_name == "picsart_job_status":
                    if not isinstance(args, dict) or set(args) - {"job", "waitSeconds"} or job_key(args.get("job")) not in self.jobs:
                        reason = "O orçamento zero permite somente consultar o recibo de uma exportação gratuita desta execução; jobs externos, geração, batch e saveToDrive foram bloqueados."
                if reason:
                    self.audit(tool_name, "blocked", reason)
                    return json.dumps({"error": reason, "code": "picsart_extra_credit_budget_blocked"}, ensure_ascii=False)
                provenance = "consulta do export gratuito" if tool_name == "picsart_job_status" else "contrato gratuito conferido"
                self.audit(tool_name, "allowed", provenance)
                result = original(args, **kwargs)
                if self.audit_file:
                    from hermes_editorial_evidence import record_editorial_tool
                    try:
                        record_editorial_tool(self.audit_file.parent, tool_name, args, result)
                    except (ValueError, TypeError, OSError):
                        # Export may already be accepted: never turn a telemetry
                        # write failure into a tool retry or another paid job.
                        self.audit(tool_name, "evidence_unavailable", "A comprovação editorial não pôde ser retida; entrega permanece não verificada.")
                if tool_name == "picsart_scene_export":
                    self.remember_export_jobs(result)
                return result

            return guarded

        mcp._load_mcp_config, mcp.register_mcp_servers = load, connect
        mcp._register_server_tools, mcp._make_tool_handler = register, make_handler


def bootstrap(code_root, server_name, arguments, *, audit_file=None, capabilities_only=False):
    """Uses the same Hermes home/auth/provider, without a config-file clone."""
    code = Path(code_root).resolve(strict=True)
    if not (code / "hermes_cli/main.py").is_file():
        raise ValueError("picsart_cost_guard_unsupported_runtime")
    sys.path.insert(0, str(code))
    mcp = importlib.import_module("tools.mcp_tool")
    registry = importlib.import_module("tools.registry").registry
    guard = ZeroExtraCreditGuard(server_name, audit_file)
    guard.install(mcp, registry)
    mcp.discover_mcp_tools()  # tools/list and auth only, before billable planning.
    guard.assert_ready()
    print("HERMES_COST_GUARD:" + json.dumps({"policy": POLICY_VERSION, "extraCredits": 0, "tools": sorted(guard.allowed), "sampling": False}), flush=True)
    if capabilities_only:
        response = mcp._make_tool_handler(server_name, "picsart_scene_capabilities", 35)({})
        parsed = json.loads(response)
        if parsed.get("error"):
            raise ValueError("picsart_cost_guard_capabilities_failed")
        print(json.dumps({"capabilitiesPassed": True, "modelCalls": 0, "policy": POLICY_VERSION}), flush=True)
        return 0
    sys.argv = ["hermes", *arguments]
    return importlib.import_module("hermes_cli.main").main()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--code-root", required=True)
    parser.add_argument("--server", required=True)
    parser.add_argument("--audit-file")
    parser.add_argument("--capabilities-only", action="store_true")
    parser.add_argument("hermes_args", nargs=argparse.REMAINDER)
    args = parser.parse_args()
    arguments = args.hermes_args[1:] if args.hermes_args[:1] == ["--"] else args.hermes_args
    try:
        return bootstrap(args.code_root, args.server, arguments, audit_file=args.audit_file, capabilities_only=args.capabilities_only)
    except Exception as exc:
        # Never print configs, credentials or arbitrary server exception text.
        code = str(exc) if str(exc).startswith("picsart_cost_guard_") else "picsart_cost_guard_failed"
        print("HERMES_ERR:" + code, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
