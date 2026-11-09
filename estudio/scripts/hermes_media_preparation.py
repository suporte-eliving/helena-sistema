"""Deterministic, tenant-local media preparation before Hermes model planning.

This is invoked by the existing organization-bound bridge, never a model tool.
No shell, remote ASR, paid fallback, optional model download or alternate renderer.
"""
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import time
from urllib.parse import urljoin

MAX_MEDIA_BYTES = 250 * 1024 * 1024
MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024
MAX_BATCH_SECONDS = 1800


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def compact_transcript(document):
    """Preserve measured per-word times; do not repair names by guessing."""
    duration = document.get("duration")
    if not _number(duration) or not 0 < duration <= MAX_BATCH_SECONDS:
        raise ValueError("media_preparation_invalid_transcript")
    segments = document.get("segments")
    if not isinstance(segments, list):
        raise ValueError("media_preparation_invalid_transcript")
    compact = []
    for segment in segments:
        if not isinstance(segment, dict):
            raise ValueError("media_preparation_invalid_transcript")
        text = str(segment.get("text", "")).strip()
        if not text:
            continue
        words = []
        for word in segment.get("words") or []:
            start, end = word.get("start"), word.get("end")
            value = str(word.get("text", "")).strip()
            if not value or not _number(start) or not _number(end) or not 0 <= start <= end <= duration + .25:
                raise ValueError("media_preparation_invalid_transcript")
            words.append({"text": value, "startSeconds": round(start, 3), "endSeconds": round(end, 3)})
        if not words:
            raise ValueError("media_preparation_missing_word_times")
        compact.append({"text": text, "words": words})
    return {"durationSeconds": duration, "language": document.get("language", "unknown"),
            "noSpeech": not bool(compact), "segments": compact,
            "warnings": [str(value)[:500] for value in document.get("warnings", [])[:20]],
            "method": "faster_whisper/small/cpu/offline/vad", "paidApiCalls": 0}


def download_source(url, target, client, is_safe_url, deadline):
    """Check every redirect, enforce a byte/deadline bound, never log signed URLs."""
    for _ in range(6):
        if not is_safe_url(url, resolve_dns=True):
            raise ValueError("remote_media_unavailable")
        with client.stream("GET", url, follow_redirects=False) as response:
            if response.status_code in (301, 302, 303, 307, 308):
                location = response.headers.get("location")
                if not location:
                    raise ValueError("remote_media_unavailable")
                url = urljoin(url, location)
                continue
            if response.status_code != 200:
                raise ValueError("remote_media_unavailable")
            declared = int(response.headers.get("content-length", "0") or "0")
            if declared > MAX_MEDIA_BYTES:
                raise ValueError("media_preparation_size_limit")
            digest, total = hashlib.sha256(), 0
            with target.open("xb") as output:
                for chunk in response.iter_bytes(1024 * 1024):
                    total += len(chunk)
                    if total > MAX_MEDIA_BYTES or time.monotonic() > deadline:
                        raise ValueError("media_preparation_budget_exceeded")
                    output.write(chunk)
                    digest.update(chunk)
            target.chmod(0o600)
            if total < 64:
                raise ValueError("remote_media_unavailable")
            return digest.hexdigest()
    raise ValueError("remote_media_unavailable")


def prepare_media(directory, sources, *, is_safe_url, runtime=None, client=None, run=subprocess.run):
    """Prepare all source clips before paid inference, with an isolated task cache."""
    if not isinstance(sources, list) or not 1 <= len(sources) <= 30:
        raise ValueError("media_preparation_invalid_sources")
    if sum(item.get("durationSeconds", 0) for item in sources if _number(item.get("durationSeconds"))) > MAX_BATCH_SECONDS:
        raise ValueError("media_preparation_budget_exceeded")
    runtime = runtime or shutil.which("studio-media") or "/opt/hermes-estudio/bin/studio-media"
    if not Path(runtime).is_file():
        raise ValueError("media_preparation_runtime_unavailable")
    root = Path(directory).resolve(strict=True) / "media-preparation"
    root.mkdir(mode=0o700, exist_ok=True)
    if root.is_symlink():
        raise ValueError("media_preparation_invalid_sources")
    own_client = client is None
    if own_client:
        import httpx
        client = httpx.Client(timeout=30, follow_redirects=False)
    deadline = time.monotonic() + 120
    results, offset = [], 0.0
    try:
        for index, source in enumerate(sources):
            duration = source.get("durationSeconds")
            if not _number(duration) or not 0 < duration <= MAX_BATCH_SECONDS:
                raise ValueError("media_preparation_invalid_sources")
            item = {"sourceIndex": index + 1, "name": str(source.get("name", ""))[:200],
                    "timelineOffsetSeconds": round(offset, 6), "durationSeconds": duration}
            offset += duration
            if source.get("hasAudio") is False:
                results.append({**item, "noAudio": True, "noSpeech": True, "segments": []})
                continue
            source_file = root / f"source-{index + 1}.media"
            # A prior interrupted preparation is not a verified cache hit.
            source_file.unlink(missing_ok=True)
            try:
                digest = download_source(source.get("url"), source_file, client, is_safe_url, deadline)
                transcript_file = root / f"{digest}.transcript.json"
                if transcript_file.is_symlink():
                    raise ValueError("media_preparation_invalid_transcript")
                if not transcript_file.exists():
                    timeout = min(60, max(1, int(deadline - time.monotonic())))
                    args = [runtime, "transcribe", "transcribe", str(source_file), "--engine", "faster_whisper",
                            "--model", "small", "--word-timestamps", "--vad-filter", "--offline",
                            "--timeout", str(timeout), "--max-audio-seconds", str(MAX_BATCH_SECONDS),
                            "--workspace", str(root / "cache"), "--allowed-input", str(root),
                            "--allowed-output", str(root), "--asset-id", digest, "-o", str(transcript_file), "--json"]
                    preflight = run([*args, "--dry-run"], capture_output=True, text=True,
                                    timeout=15, env=None, check=False)
                    if preflight.returncode != 0:
                        raise ValueError("media_preparation_transcription_failed")
                    result = run(args, capture_output=True, text=True, timeout=timeout + 5,
                                 env=None, check=False)
                    if result.returncode != 0:
                        raise ValueError("media_preparation_transcription_failed")
                if not transcript_file.is_file() or transcript_file.stat().st_size > MAX_TRANSCRIPT_BYTES:
                    raise ValueError("media_preparation_invalid_transcript")
                document = json.loads(transcript_file.read_text(encoding="utf-8"))
                transcript_file.chmod(0o600)
                results.append({**item, "sourceSha256": digest, **compact_transcript(document)})
            finally:
                source_file.unlink(missing_ok=True)
    finally:
        if own_client:
            client.close()
    result = {"schemaVersion": 1, "clips": results, "paidApiCalls": 0,
              "timingBasis": "Word times are local to each source; add timelineOffsetSeconds only when concatenating complete clips. Recompute offsets after trims.",
              "accuracy": "ASR is a measured draft, not human-verified. Check names/brand against supplied identity; preserve times when correcting spelling."}
    output = root / "transcripts.json"
    output.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    output.chmod(0o600)
    return {"file": str(output), "clips": [{key: clip[key] for key in ("sourceIndex", "name", "durationSeconds", "noSpeech")}
                                            for clip in results], "paidApiCalls": 0}
