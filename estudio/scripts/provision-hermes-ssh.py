#!/usr/bin/env python3
"""Bind an existing Hermes profile to Studio's persistent volume, as root.

Creates a dedicated forced-command SSH key; private material never leaves the
server. Does not start Hermes, create jobs, change model/accounts or call AI.
"""
import argparse
import datetime
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess
import uuid


def atomic_write(file, content, uid=0):
    temporary = file.with_name(file.name + ".studio-tmp")
    temporary.write_text(content, encoding="utf-8")
    os.chmod(temporary, 0o600)
    os.chown(temporary, uid, uid)
    temporary.replace(file)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", type=Path, required=True)
    parser.add_argument("--organization-id", required=True)
    parser.add_argument("--bridge", type=Path, required=True)
    parser.add_argument("--ssh-host", required=True)
    parser.add_argument("--host-key", type=Path, required=True)
    parser.add_argument("--runtime-uid", type=int, default=1000)
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("Run as the server administrator.")
    organization = str(uuid.UUID(args.organization_id))
    if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.:-]{0,252}", args.ssh_host):
        parser.error("Invalid SSH host.")
    root = args.data_root.resolve(strict=True)
    bridge = args.bridge.resolve(strict=True)
    runtime = json.loads((bridge.parent / "runtime.json").read_text())
    if organization not in runtime.get("organizations", {}):
        parser.error("Organization is not bound in Hermes runtime.json.")
    gate = bridge.parent / "hermes-estudio-ssh-gate.py"
    gate_source = Path(__file__).with_name("hermes-estudio-ssh-gate.py")
    if gate_source.resolve() != gate.resolve():
        shutil.copyfile(gate_source, gate)
    os.chmod(gate, 0o700)
    ssh_dir = root / "home" / ".ssh"
    ssh_dir.mkdir(parents=True, exist_ok=True)
    os.chmod(ssh_dir, 0o700)
    os.chown(ssh_dir, args.runtime_uid, args.runtime_uid)
    key = ssh_dir / ("hermes_" + organization)
    if not key.exists():
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-C", "studio-" + organization, "-f", str(key)], check=True)
    os.chmod(key, 0o600)
    os.chown(key, args.runtime_uid, args.runtime_uid)
    public_key = key.with_suffix(".pub").read_text().strip()
    if not public_key.startswith("ssh-ed25519 "):
        parser.error("Unexpected key type.")
    host_key = args.host_key.read_text().strip().split()
    if len(host_key) < 2 or not host_key[0].startswith("ssh-"):
        parser.error("Invalid server public host key.")
    known_hosts = ssh_dir / "hermes_known_hosts"
    atomic_write(known_hosts, f"{args.ssh_host} {host_key[0]} {host_key[1]}\n", args.runtime_uid)
    authorized = Path("/root/.ssh/authorized_keys")
    previous = authorized.read_text() if authorized.exists() else ""
    marker = "studio-" + organization
    command = shlex.join(["/usr/bin/python3", str(gate), "--organization-id", organization, "--bridge", str(bridge)])
    # restrict disables PTY, forwarding, agent forwarding and user rc execution.
    line = "restrict,command=" + json.dumps(command) + " " + public_key
    lines = [item for item in previous.splitlines() if not item.endswith(" " + marker)]
    content = "\n".join([*lines, line]) + "\n"
    stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    if content != previous and authorized.exists():
        backup = authorized.with_name(authorized.name + ".studio-" + stamp)
        shutil.copyfile(authorized, backup)
        os.chmod(backup, 0o600)
    atomic_write(authorized, content)
    binding_file = root / "workspaces" / "runtime-bindings.json"
    binding_file.parent.mkdir(parents=True, exist_ok=True)
    bindings = json.loads(binding_file.read_text()) if binding_file.exists() else {}
    if not isinstance(bindings, dict):
        parser.error("Invalid existing runtime bindings; preserve and repair them first.")
    bindings[organization] = {
        "command": "/usr/bin/ssh", "transport": "ssh-cli",
        "args": ["-T", "-i", "/data/home/.ssh/" + key.name,
                 "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
                 "-o", "ConnectTimeout=8", "-o", "StrictHostKeyChecking=yes",
                 "-o", "UserKnownHostsFile=/data/home/.ssh/hermes_known_hosts",
                 "root@" + args.ssh_host, str(bridge)]}
    if binding_file.exists():
        shutil.copyfile(binding_file, binding_file.with_name("runtime-bindings." + stamp + ".bak"))
    atomic_write(binding_file, json.dumps(bindings, indent=2) + "\n", args.runtime_uid)
    print(json.dumps({"boundOrganization": organization, "transport": "ssh-cli", "forcedCommand": True, "startedHermes": False}))


if __name__ == "__main__":
    main()
