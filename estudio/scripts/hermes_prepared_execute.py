"""Run a prepared Studio pack through the existing bound Hermes MCP adapter.

The standard path never starts AIAgent/ChatGPT. Export receipts are persistent:
an uncertain submission stops; an accepted job is polled rather than recreated.
"""
import argparse
import asyncio
import hashlib
import importlib.util
import json
from pathlib import Path
import sys
import os
from contextlib import contextmanager

from hermes_prepared_library import PACK, prepare_package, read_json, write_json


@contextmanager
def execution_lock(output):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    with (output / "execution.lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            if handle.tell() == 0:
                handle.write(b"0")
                handle.flush()
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


async def execute_package(output, call, *, preview_at=None):
    output = Path(output)
    manifest = read_json(output / "manifest.json")
    scene = read_json(output / "scene.json")
    fingerprint = hashlib.sha256(json.dumps(scene, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    if fingerprint != manifest["fingerprint"]:
        raise ValueError("A cena mudou depois da preparação; crie uma nova versão.")
    if preview_at is not None and not 0 <= preview_at < 24:
        raise ValueError("A amostra precisa estar entre 0 e 24 segundos.")
    receipt_path = output / ("receipt.json" if preview_at is None else f"preview-{preview_at:g}.json")
    if receipt_path.exists():
        receipt = read_json(receipt_path)
        if receipt["fingerprint"] != fingerprint:
            raise ValueError("Recibo pertence a outra versão.")
        if receipt["status"] == "COMPLETED":
            return receipt
        if not receipt.get("job"):
            raise RuntimeError("Exportação anterior incerta: confirme o estado no Picsart antes de repetir.")
        if receipt["status"] in ["FAILED", "CANCELED"]:
            raise RuntimeError("A exportação falhou. Corrija o pacote em uma nova versão antes de repetir.")
    else:
        validation = await call("picsart_scene_validate", {"scene": scene})
        if not validation.get("valid") or any(d.get("severity") in ["error", "warning"] for d in validation.get("diagnostics", [])):
            write_json(output / "validation.json", validation)
            raise ValueError("A cena tem erros ou avisos a revisar antes de exportar.")
        receipt = {"fingerprint": fingerprint, "status": "SUBMITTING", "organizationId": manifest["organizationId"], "mediaType": "mp4" if preview_at is None else "png", "modelInferenceCalls": 0, "visualReview": "pending", "audioReview": "not_listened"}
        # Persist intent BEFORE the external call so a lost response never causes
        # an automatic duplicate render on the next invocation.
        write_json(receipt_path, receipt)
        args = {"scene": scene, "fps": 30, "mediaType": receipt["mediaType"], "fileName": "studio-prepared-" + fingerprint[:12], "async": True}
        if preview_at is None:
            args["duration"] = 24
        else:
            args["startTime"] = preview_at
        accepted = await call("picsart_scene_export", args)
        if not isinstance(accepted.get("job"), dict):
            raise RuntimeError("Picsart não devolveu um job verificável; não repetir automaticamente.")
        receipt.update(status=accepted.get("status", "ACCEPTED"), job=accepted["job"])
        write_json(receipt_path, receipt)
    for _ in range(30):
        status = await call("picsart_job_status", {"job": receipt["job"], "waitSeconds": 20})
        receipt["status"] = status.get("status", "IN_PROGRESS")
        if receipt["status"] == "COMPLETED":
            result = status.get("result", status)
            urls = result.get("downloadUrls") or result.get("urls") or [a.get("downloadUrl", a.get("url")) for a in status.get("assets", [])]
            if not urls or not urls[0]:
                raise RuntimeError("Job concluído sem arquivo verificável.")
            receipt["exportUrl"] = urls[0]
            receipt["result"] = result
        write_json(receipt_path, receipt)
        if receipt["status"] == "COMPLETED":
            return receipt
        if receipt["status"] in ["FAILED", "CANCELED"]:
            raise RuntimeError("A exportação terminou com falha; consulte o recibo preservado.")
    raise TimeoutError("Job continua pendente. Execute novamente para consultar o MESMO job.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job", required=True, type=Path)
    parser.add_argument("--brand", required=True, type=Path)
    parser.add_argument("--organization-id", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--pack", type=Path, default=PACK)
    parser.add_argument("--bridge", type=Path, default=Path("/opt/hermes-estudio/hermes-estudio-bridge.py"))
    parser.add_argument("--runtime-config", type=Path, default=Path("/opt/hermes-estudio/runtime.json"))
    parser.add_argument("--preview-at", type=float)
    args = parser.parse_args()
    brand = read_json(args.brand)
    job = read_json(args.job)
    prepare_package(job, brand, args.output, organization_id=args.organization_id, pack=args.pack)
    spec = importlib.util.spec_from_file_location("studio_bound_bridge", args.bridge)
    bridge = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(bridge)
    home, command, profile = bridge.configuration(args.organization_id, args.runtime_config)
    # Use the same remote-media gate as normal Studio edits. No URL from a
    # job can turn this server into a private-network HTTP client.
    for source in job["sources"]:
        bridge.verify_https_video(source["uri"], kind="video", resolve_dns=True)
    if job.get("music"):
        bridge.verify_https_video(job["music"]["uri"], kind="audio", resolve_dns=True)
    import httpx
    if not bridge._is_safe_https_media_url(brand["logo"]["uri"], resolve_dns=True):
        raise ValueError("URL da logo recusada.")
    with httpx.Client(timeout=15, follow_redirects=False) as client:
        response = client.get(brand["logo"]["uri"], headers={"Accept-Encoding": "identity"})
        response.raise_for_status()
        if len(response.content) > 10 * 1024 * 1024 or hashlib.sha256(response.content).hexdigest() != brand["logo"]["sha256"]:
            raise ValueError("A logo não corresponde ao arquivo oficial aprovado.")

    async def call(name, params):
        data, error = await bridge._call_picsart_mcp_tool(home, profile, name, params, timeout_seconds=45)
        if error:
            raise RuntimeError(f"Picsart recusou {name}: consulte o diagnóstico do pacote.")
        return data

    with execution_lock(args.output):
        receipt = asyncio.run(execute_package(args.output, call, preview_at=args.preview_at))
    print(json.dumps({"status": receipt["status"], "jobId": receipt["job"]["id"], "modelInferenceCalls": 0, "visualReview": receipt["visualReview"], "mediaType": receipt["mediaType"]}))
    print("EXPORT_URL:" + receipt["exportUrl"])


if __name__ == "__main__":
    main()
