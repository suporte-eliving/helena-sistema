#!/usr/bin/env python3
"""Organization-bound OpenSSH forced command; never evaluates a shell command."""

import argparse
import os
import posixpath
import re
import shlex
import sys
import uuid


ALLOWED_MODES = frozenset({
    "--estudio-diagnostics",
    "--estudio-openai-configure",
    "--estudio-edit",
    "--estudio-maton-elevenlabs-status",
    "--estudio-maton-elevenlabs-tts",
    "--estudio-social-accounts",
    "--estudio-social-connect-link",
    "--estudio-social-disconnect",
    "--estudio-social-tiktok-options",
    "--estudio-social-publish",
    "--estudio-social-post-status",
    "--estudio-maton-social-connect",
    "--estudio-maton-social-disconnect",
    "--estudio-maton-social-publish",
})
UUID_PATTERN = re.compile(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\Z")
BRIDGE_PATTERN = re.compile(r"/[a-zA-Z0-9._/-]+\Z")
FORBIDDEN_COMMAND = re.compile(r"[\x00-\x1f\x7f;&|`$<>(){}*?\[\]!~\\]")


def organization_id(value):
    if not isinstance(value, str) or not UUID_PATTERN.fullmatch(value):
        raise ValueError("Organização inválida.")
    return str(uuid.UUID(value))


def bridge_path(value):
    if (not isinstance(value, str) or not BRIDGE_PATTERN.fullmatch(value)
            or value.startswith("//") or posixpath.normpath(value) != value
            or value.endswith("/")):
        raise ValueError("O bridge deve ser um caminho absoluto canônico.")
    return value


def authorized_argv(command, bound_organization, bridge):
    """Accept exactly: bridge, one known mode, --organization-id, bound UUID."""
    bound = organization_id(bound_organization)
    executable = bridge_path(bridge)
    if (not isinstance(command, str) or not command or len(command) > 2048
            or FORBIDDEN_COMMAND.search(command)):
        raise ValueError("Comando SSH não autorizado.")
    try:
        argv = shlex.split(command, posix=True)
    except ValueError as error:
        raise ValueError("Comando SSH inválido.") from error
    if (len(argv) != 4 or argv[0] != executable
            or argv[1] not in ALLOWED_MODES or argv[2] != "--organization-id"
            or organization_id(argv[3]) != bound):
        raise ValueError("Comando SSH não autorizado para esta organização.")
    return [executable, argv[1], "--organization-id", bound]


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--organization-id", required=True)
    parser.add_argument("--bridge", required=True)
    args = parser.parse_args(argv)
    try:
        command = authorized_argv(
            os.environ.get("SSH_ORIGINAL_COMMAND", ""), args.organization_id, args.bridge,
        )
    except ValueError:
        print("Comando SSH recusado pelo vínculo do Estúdio.", file=sys.stderr)
        return 126
    try:
        # Inherit stdin/stdout/stderr: edit and MCP payloads remain JSON on stdin.
        # Do not run a shell, accept alternate executables or expose --config.
        os.execv(command[0], command)
    except OSError:
        print("Executor do Estúdio indisponível.", file=sys.stderr)
        return 126
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
