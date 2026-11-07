"""Reusable, deterministic Studio scenes. No inference, eval or account secrets.

Private brand profiles and jobs live outside the repository. The generic scene
is versioned with the product. A prepared scene is a draft awaiting visual QA.
"""
import argparse
import copy
import hashlib
import ipaddress
import json
import math
import os
from pathlib import Path
import re
from urllib.parse import urlparse

RECIPE = "caixinha-resposta-24s-v1"
PACK = Path(__file__).resolve().parent.parent / "packs" / RECIPE


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8-sig"))


def write_json(path, value):
    path = Path(path)
    temporary = path.with_name(path.name + f".{os.getpid()}.tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def public_url(value):
    parsed = urlparse(value if isinstance(value, str) else "")
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or not host or parsed.username or parsed.password or host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
        raise ValueError("Use uma URL HTTPS pública de material já importado.")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if address is not None and not address.is_global:
        raise ValueError("Endereço privado não permitido.")
    return value


def number(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("Número finito esperado.")
    return value


def compile_scene(job, brand, *, organization_id, pack=PACK):
    if job.get("schemaVersion") != 1 or job.get("recipeId") != RECIPE:
        raise ValueError("Versão ou receita não suportada.")
    if job.get("organizationId") != organization_id or brand.get("organizationId") != organization_id:
        raise ValueError("O pacote e a marca precisam pertencer à organização vinculada.")
    if job.get("maxCredits", 0) != 0:
        raise ValueError("Este pacote usa somente composição determinística sem créditos generativos.")
    sources = job.get("sources", [])
    cards = job.get("cards", [])
    if len(sources) != 4 or len(cards) != 4:
        raise ValueError("A receita exige quatro vídeos e quatro textos.")
    for text in cards:
        if not isinstance(text, str) or not text.strip() or len(text) > 100 or len(text.split()) > 6:
            raise ValueError("Cada cartão deve ter de uma a seis palavras e até 100 caracteres.")
    frames = job.get("frames", [270, 150, 150, 150])
    if len(frames) != 4 or any(type(n) is not int or n <= 0 for n in frames) or sum(frames) != 720:
        raise ValueError("Os quatro trechos precisam somar 720 quadros a 30 FPS.")
    scene = read_json(Path(pack) / "scene.template.json")
    scene["assets"] = [
        {"id": "nunito900", "type": "font", "uri": public_url(brand["fonts"]["nunito900"])},
        {"id": "montserrat800", "type": "font", "uri": public_url(brand["fonts"]["montserrat800"])},
        {"id": "logo_oficial_png", "type": "image", "uri": public_url(brand["logo"]["uri"]), "width": 512, "height": 512},
    ]
    if not brand["logo"].get("picsartDriveUid") or not re.fullmatch(r"[a-f0-9]{64}", brand["logo"].get("sha256", "")):
        raise ValueError("Logo oficial importada e sua proveniência são obrigatórias.")
    if (brand["logo"].get("width"), brand["logo"].get("height")) != (512, 512):
        raise ValueError("Esta versão da composição exige o PNG aprovado de 512 × 512.")
    track = next(layer for layer in scene["layers"] if layer["id"] == "montage")
    starts = []
    total = 0
    for index, (source, count, clip) in enumerate(zip(sources, frames, track["content"]["clips"])):
        duration = count / 30
        trim_in = number(source.get("trimIn", 0))
        if trim_in < 0 or number(source["duration"]) + 1e-7 < trim_in + duration:
            raise ValueError(f"Vídeo {index + 1} não contém o trecho útil solicitado; não será esticado.")
        if number(source["width"]) <= 0 or number(source["height"]) <= 0:
            raise ValueError("Dimensões reais do vídeo são necessárias.")
        if type(source.get("muted", False)) is not bool:
            raise ValueError("Mutar áudio exige um valor booleano explícito.")
        starts.append(total)
        total += duration
        clip.update(id=f"source_{index + 1}", duration=duration)
        clip["content"] = {"kind": "media", "asset": {"type": "video", "uri": public_url(source["uri"]), "width": source["width"], "height": source["height"], "duration": source["duration"]}, "fit": "cover", "trim": {"in": trim_in, "out": trim_in + duration}, "muted": source.get("muted", False)}
    for index in range(4):
        layer = next(layer for layer in scene["layers"] if layer["id"] == f"card{index + 1}")
        layer["content"]["layers"][2]["content"]["text"] = cards[index]
    closing = next(layer for layer in scene["layers"] if layer["id"] == "official-end-card")
    for layer in closing["content"]["layers"]:
        if layer["id"] == "cta":
            layer["content"]["text"] = cards[3]
        elif layer["id"] == "slogan":
            layer["content"]["text"] = brand["slogan"]
        elif layer["id"] == "pillar":
            pillar = job.get("pillar", "MOVIMENTO")
            if not isinstance(pillar, str) or len(pillar) > 40:
                raise ValueError("Pilar inválido.")
            layer["content"]["text"] = pillar
    music = job.get("music")
    if music:
        if music.get("approved") is not True or number(music["duration"]) < 24:
            raise ValueError("A trilha precisa de autorização explícita e pelo menos 24 segundos.")
        layer = copy.deepcopy(read_json(Path(pack) / "audio.template.json"))
        layer["content"]["asset"] = {"type": "audio", "uri": public_url(music["uri"]), "duration": music["duration"]}
        # The bed has a stable envelope. Speech windows below duck it explicitly.
        scene["layers"].insert(1, layer)
    speech = job.get("speech")
    windows = []
    if speech:
        index = speech.get("sourceIndex")
        if type(index) is not int or not 0 <= index < 4 or sources[index].get("muted", False):
            raise ValueError("Fonte de fala inválida ou silenciada.")
        trim = sources[index].get("trimIn", 0)
        duration = frames[index] / 30
        segments = copy.deepcopy(speech.get("segments", []))
        for segment in segments:
            start, end = number(segment["start"]), number(segment["end"])
            if start < trim or end <= start or end > trim + duration:
                raise ValueError("O corte interromperia uma frase transcrita.")
            segment["start"], segment["end"] = start - trim, end - trim
            windows.append((starts[index] + start - trim, starts[index] + end - trim))
            for word in segment.get("words", []):
                a, b = number(word["start"]), number(word["end"])
                if a < start or b > end or b <= a:
                    raise ValueError("Tempos de palavra incompatíveis com a transcrição.")
                word["start"], word["end"] = a - trim, b - trim
        if segments:
            captions = read_json(Path(pack) / "captions.template.json")
            captions.update(start=starts[index], duration=duration)
            captions["content"]["transcript"] = {"segments": segments}
            scene["layers"].append(captions)
    if music:
        layer = next(layer for layer in scene["layers"] if layer["id"] == "music")
        points = {0: 0, 0.5: 12, 23.3: 12, 24: 0}
        merged = []
        for start, end in sorted(windows):
            if merged and start <= merged[-1][1] + .35:
                merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
            else:
                merged.append((start, end))
        for start, end in merged:
            for time, volume in [(start - .2, 12), (start, 5), (end, 5), (end + .2, 12)]:
                if not .5 < time < 23.3:
                    continue
                points[time] = volume
        layer["animations"] = {"volume": {"keyframes": [{"time": time, "value": volume} for time, volume in sorted(points.items())]}}
    return scene


def prepare_package(job, brand, output, *, organization_id, pack=PACK):
    scene = compile_scene(job, brand, organization_id=organization_id, pack=pack)
    raw = json.dumps(scene, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    fingerprint = hashlib.sha256(raw).hexdigest()
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    manifest_file = output / "manifest.json"
    if manifest_file.exists() and read_json(manifest_file)["fingerprint"] != fingerprint:
        raise ValueError("O trabalho mudou: use outra pasta de versão para preservar a exportação anterior.")
    manifest = {"schemaVersion": 1, "recipeId": RECIPE, "organizationId": organization_id, "fingerprint": fingerprint, "durationSeconds": 24, "frames": 720, "fps": 30, "logoAssetId": "logo_oficial_png", "logoPicsartDriveUid": brand["logo"]["picsartDriveUid"], "maxCredits": 0, "modelInferenceRequired": False, "reviewRequired": True, "reviewSampleSeconds": [2, 7, 13, 17, 19, 21, 23], "publishAuthorized": False}
    write_json(output / "scene.json", scene)
    write_json(manifest_file, manifest)
    brief = "Pacote preparado: caixinha-resposta-24s-v1.\nUse scene.json sem reconstruir a marca ou consultar o catálogo inteiro.\nValide a cena; exporte uma única vez no Picsart; consulte o mesmo job até concluir.\nReutilize receipt.json quando já houver job. Não repita exportação incerta.\nConferir logo, rostos, mãos, textos e áudio; revisão parcial não equivale a aprovação integral.\nZero geração paga. Não publicar, enviar mensagens ou alterar memórias.\nPara mudar mídia, copy, tempos ou composição, prepare uma nova versão do pacote.\n"
    (output / "hermes-command.txt").write_text(brief, encoding="utf-8")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--job", required=True, type=Path)
    parser.add_argument("--brand", required=True, type=Path)
    parser.add_argument("--organization-id", required=True)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--pack", type=Path, default=PACK)
    args = parser.parse_args()
    print(json.dumps(prepare_package(read_json(args.job), read_json(args.brand), args.output, organization_id=args.organization_id, pack=args.pack), ensure_ascii=False))


if __name__ == "__main__":
    main()
