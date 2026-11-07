"""Normalize the 24s prepared MP4 for Studio delivery without reencoding video.

Input must already be downloaded by the authorized delivery flow. Never fetches
URLs, overwrites an existing output, publishes, or marks visual/audio QA complete.
"""
import argparse
import json
from pathlib import Path
import subprocess
import tempfile


def run(args):
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def inspect(path, ffprobe):
    return json.loads(run([ffprobe, "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)]))


def video_hashes(path, ffprobe):
    return run([ffprobe, "-v", "error", "-select_streams", "v:0", "-show_packets", "-show_entries", "packet=data_hash", "-show_data_hash", "sha256", "-of", "csv=p=0", str(path)]).splitlines()


def normalize(source, output, *, ffmpeg="ffmpeg", ffprobe="ffprobe"):
    source, output = Path(source), Path(output)
    if output.exists() or source.resolve() == output.resolve():
        raise ValueError("Escolha um arquivo de saída novo; o original será preservado.")
    probe = inspect(source, ffprobe)
    video = next(stream for stream in probe["streams"] if stream["codec_type"] == "video")
    if (video["width"], video["height"], int(video.get("nb_frames", 0)), video.get("r_frame_rate")) != (1080, 1920, 720, "30/1"):
        raise ValueError("Este normalizador exige a receita 1080 × 1920, 720 quadros e 30 FPS.")
    has_audio = any(stream["codec_type"] == "audio" for stream in probe["streams"])
    base = [ffmpeg, "-y", "-v", "error"]
    with tempfile.TemporaryDirectory(prefix="studio-prepared-") as temporary:
        temporary = Path(temporary)
        result = temporary / "result.mp4"
        if has_audio:
            encoded, trimmed = temporary / "encoded.mp4", temporary / "trimmed.mp4"
            # AAC encoder flush needs a separate packet-copy trim. Combining the
            # audio frame limit with video muxing drops the final video frame.
            run(base + ["-i", str(source), "-vn", "-c:a", "aac", "-b:a", "96k", "-ar", "48000", "-ac", "2", "-frames:a", "1125", "-use_editlist", "0", str(encoded)])
            run(base + ["-i", str(encoded), "-c:a", "copy", "-frames:a", "1125", "-use_editlist", "0", str(trimmed)])
            args = ["-i", str(source), "-i", str(trimmed), "-map", "0:v:0", "-map", "1:a:0"]
        else:
            args = ["-i", str(source), "-map", "0:v:0"]
        run(base + args + ["-c", "copy", "-use_editlist", "0", "-avoid_negative_ts", "disabled", "-movflags", "+faststart+negative_cts_offsets", str(result)])
        final = inspect(result, ffprobe)
        hashes = video_hashes(source, ffprobe)
        if len(hashes) != 720 or hashes != video_hashes(result, ffprobe):
            raise ValueError("Os quadros de vídeo foram alterados; arquivo não entregue.")
        if abs(float(final["format"]["duration"]) - 24) > .001:
            raise ValueError("A duração final não é de 24 segundos.")
        audio = next((s for s in final["streams"] if s["codec_type"] == "audio"), None)
        if audio and int(audio.get("bit_rate", 0)) > 128000:
            raise ValueError("Áudio excedeu o limite de entrega do Estúdio.")
        decode = ["-map", "0:v:0", "-c:v", "rawvideo"]
        if has_audio:
            decode += ["-map", "0:a:0", "-c:a", "pcm_s16le"]
        run(base + ["-xerror", "-i", str(result)] + decode + ["-f", "null", "-"])
        output.parent.mkdir(parents=True, exist_ok=True)
        # Exclusive creation prevents races and preserves any preexisting output.
        with output.open("xb") as target, result.open("rb") as origin:
            import shutil
            shutil.copyfileobj(origin, target)
    return {"duration": 24, "videoFrames": 720, "videoPacketsUnchanged": True, "audioBitrate": int(audio["bit_rate"]) if audio else None, "visualReview": "pending", "audioReview": "not_listened"}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--ffmpeg", default="ffmpeg")
    parser.add_argument("--ffprobe", default="ffprobe")
    args = parser.parse_args()
    print(json.dumps(normalize(args.source, args.output, ffmpeg=args.ffmpeg, ffprobe=args.ffprobe)))
