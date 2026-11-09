"""Retain facts from actual Picsart calls, not model completion claims."""
import hashlib
import json
import os
from pathlib import Path
import unicodedata

MAX_BYTES = 4 * 1024 * 1024


def _load(file):
    file = Path(file)
    if file.is_symlink() or not file.is_file() or file.stat().st_size > MAX_BYTES:
        return {}
    try:
        result = json.loads(file.read_text(encoding="utf-8"))
        return result if isinstance(result, dict) else {}
    except (ValueError, OSError):
        return {}


def _write(file, value):
    raw = json.dumps(value, ensure_ascii=False)
    if len(raw.encode()) > MAX_BYTES:
        raise ValueError("editorial_evidence_too_large")
    flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC | getattr(os, "O_NOFOLLOW", 0)
    with os.fdopen(os.open(file, flags, 0o600), "w", encoding="utf-8") as stream:
        stream.write(raw)


def _result(value, depth=0):
    if depth > 5:
        return {}
    if isinstance(value, str):
        try:
            return _result(json.loads(value), depth + 1)
        except ValueError:
            return {}
    if not isinstance(value, dict):
        return {}
    if value.get("error") or value.get("isError"):
        return {"error": True}
    if isinstance(value.get("structuredContent"), dict):
        return _result(value["structuredContent"], depth + 1)
    content = value.get("content")
    if isinstance(content, list):
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text":
                parsed = _result(item.get("text", ""), depth + 1)
                if parsed:
                    return parsed
        if any(isinstance(item, dict) and item.get("type") == "image" for item in content):
            return {"images": True}
    return value


def _hash(scene):
    return hashlib.sha256(json.dumps(scene, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def record_editorial_tool(directory, tool, args, result):
    if tool not in {"picsart_scene_export", "picsart_scene_validate", "picsart_scene_contact_sheet"}:
        return
    if not isinstance(args, dict) or not isinstance(args.get("scene"), dict):
        return
    value = _result(result)
    if not value or value.get("error"):
        return
    scene = args["scene"]
    identity = _hash(scene)
    file = Path(directory) / "editorial-execution.json"
    state = _load(file)
    if tool == "picsart_scene_validate":
        state["validation"] = {"sceneHash": identity, "valid": value.get("valid") is True,
                               "hasErrors": any(d.get("severity") == "error" for d in value.get("diagnostics", []) if isinstance(d, dict))}
    elif tool == "picsart_scene_contact_sheet":
        # A successful tool response proves frames were requested/returned, not
        # human approval. Final review remains explicitly pending in the Studio.
        state["contactSheet"] = {"sceneHash": identity, "available": True}
    else:
        state["export"] = {"sceneHash": identity, "scene": scene}
        # Snapshot plan BEFORE export; editing the plan later cannot retrofit proof.
        state["plan"] = _load(Path(directory) / "editorial-plan.json")
    _write(file, state)


def _asset(content, assets):
    direct = content.get("asset")
    if isinstance(direct, dict):
        return direct
    key = content.get("assetId")
    if isinstance(assets, dict):
        return assets.get(key, {}) if isinstance(key, str) else {}
    return next((item for item in assets if isinstance(item, dict) and item.get("id") == key), {}) if key else {}


def _changes(value):
    """Current Picsart DynamicTrack: measured keyframes, not invented animation names."""
    frames = value.get("keyframes", []) if isinstance(value, dict) else []
    return len({json.dumps(frame.get("value"), sort_keys=True) for frame in frames if isinstance(frame, dict)}) > 1


def _animated_tree(value):
    if isinstance(value, dict):
        return _changes(value) or any(_animated_tree(child) for child in value.values())
    return isinstance(value, list) and any(_animated_tree(child) for child in value)


def _normalized(value):
    # Ignore spelling accents, punctuation and spaces (e.g. measured "e living"
    # corrected to the supplied identity "eLiving"), never invent word times.
    return "".join(c for c in unicodedata.normalize("NFKD", str(value)).casefold() if c.isalnum())


def _spoken_text(text, start, end, words):
    normalized = _normalized(text)
    nearby = "".join(_normalized(word.get("text", "")) for word in words
                     if word.get("end", 0) >= start-.65 and word.get("start", 0) <= end+.65)
    return bool(normalized and normalized in nearby)


def _caption_words(directory):
    transcript = _load(Path(directory) / "media-preparation" / "transcripts.json")
    words = []
    for clip in transcript.get("clips", []):
        offset = clip.get("timelineOffsetSeconds", 0)
        for segment in clip.get("segments", []):
            for word in segment.get("words", []):
                words.append({"text": word.get("text", ""), "start": offset + word["startSeconds"],
                              "end": offset + word["endSeconds"]})
    return words


def _shape_paths(items):
    # ShapeGroupItem uses contents, not layers/items; a plain rectangle behind a
    # title does not prove an icon. Path geometry and SVG assets do.
    return any(isinstance(item, dict) and (item.get("type") == "path" or
               (item.get("type") == "group" and _shape_paths(item.get("contents", [])))) for item in items)


def _features(layer, official_logo="", *, assets=None, words=(), parent_start=0, parent_duration=0):
    features = set()
    content = layer.get("content") or {}
    if not isinstance(content, dict):
        return features
    kind = content.get("kind")
    start = parent_start + layer.get("start", 0)
    duration = layer.get("duration", parent_duration)
    asset = _asset(content, assets or {})
    if kind == "text" and 0 < duration <= 8 and _spoken_text(content.get("text", ""), start, start+duration, words):
        features.add("caption")
    if kind == "media" and official_logo and asset.get("uri") == official_logo:
        features.add("brand")
    if ((kind == "composition" and content.get("layers")) or
        (kind == "scene_ref" and (content.get("sceneRef") or asset.get("type") == "scene"))):
        features.add("scene")
    if (kind == "media" and asset.get("type") == "svg") or (kind == "shape" and _shape_paths(content.get("items", []))):
        features.add("icon")
    if layer.get("effects") or layer.get("contentEffects") or layer.get("looks"):
        features.add("effect")
    animations = layer.get("animations") or {}
    animated = _animated_tree(animations) or (kind == "shape" and _animated_tree(content.get("items", [])))
    if animated:
        features.add("effect")
        if isinstance(animations, dict) and _changes(animations.get("opacity")):
            features.add("transition")
    if kind == "captions":
        segments = (content.get("transcript") or {}).get("segments", [])
        time_offset = start + content.get("timeOffset", 0)
        # A title mislabeled as a caption is not proof of transcript use. Match
        # the actual locally prepared words on the authored source clock.
        matched = [segment for segment in segments if isinstance(segment, dict) and
                   segment.get("end", 0) > segment.get("start", 0) and
                   _spoken_text(segment.get("text", ""), time_offset + segment.get("start", 0),
                                time_offset + segment.get("end", 0), words)]
        if matched and len(matched) == len(segments):
            features.add("caption")
            style = content.get("style") or {}
            if (style.get("animation") or style.get("exit") or style.get("motion") or
                isinstance(style.get("reveal"), dict) or _animated_tree(style.get("decorations", []))):
                features.add("animated_caption")
    if kind == "track":
        if any(isinstance(t, dict) and t.get("id") and t.get("duration", 0) > 0 for t in content.get("transitions", [])):
            features.add("transition")
        clip_start = start
        for clip in content.get("clips", []):
            if isinstance(clip, dict):
                features.update(_features(clip, official_logo, assets=assets, words=words,
                                          parent_start=clip_start, parent_duration=duration))
                clip_start += clip.get("duration", 0)
    for child in content.get("layers") or []:
        if isinstance(child, dict):
            features.update(_features(child, official_logo, assets=assets, words=words,
                                      parent_start=start, parent_duration=duration))
    if animated and "caption" in features:
        features.add("animated_caption")
    return features


def preservation_from_scene(scene, sources):
    """Conservative source-layer proof. Complex unsupported layouts stay unverified."""
    composition = scene.get("composition") or {}
    width, height = composition.get("width", 0), composition.get("height", 0)
    total = sum(source.get("durationSeconds", 0) for source in sources)
    coverage, framing, audio = bool(sources), bool(sources and width and height), bool(sources)
    offset = 0
    for source in sources:
        duration = source.get("durationSeconds", 0)
        matched = [layer for layer in scene.get("layers", []) if isinstance(layer, dict) and
                   _asset(layer.get("content") or {}, scene.get("assets", {})).get("uri") == source.get("url")]
        intact = []
        for layer in matched:
            content = layer.get("content") or {}
            trim = content.get("trim") or {}
            layer_start, layer_duration = layer.get("start", 0), layer.get("duration", composition.get("duration", 0))
            if (abs(layer_start-offset) < .1 and layer_duration >= duration-.1 and
                trim.get("in", 0) == 0 and trim.get("out", duration) >= duration-.1 and content.get("speed", 1) == 1):
                intact.append(layer)
        coverage = coverage and bool(intact)
        if not intact:
            framing = audio = False
        for layer in intact:
            content = layer.get("content") or {}
            sw, sh = source.get("width", 0), source.get("height", 0)
            same_ratio = bool(sw and sh and width and height and abs(sw/sh-width/height) < .005)
            transform = layer.get("transform") or {}
            scale = transform.get("scale", [1, 1])
            framing = framing and (content.get("fit", "contain") == "contain" or (content.get("fit") == "cover" and same_ratio))
            framing = framing and scale in ([1, 1], 1) and transform.get("rotation", 0) == 0 and not layer.get("animations") and not content.get("crop")
            if source.get("hasAudio") is not False:
                audio = audio and content.get("muted") is not True and content.get("volume", 100) > 0 and content.get("speed", 1) == 1
        offset += duration
    coverage = coverage and abs(composition.get("duration", 0)-total) < .1
    return {"fullDuration": bool(coverage), "originalFraming": bool(framing), "originalAudio": bool(audio and coverage)}


def _build_editorial_result(directory):
    state = _load(Path(directory) / "editorial-execution.json")
    export = state.get("export") or {}
    scene = export.get("scene") or {}
    plan = state.get("plan") or {}
    request = _load(Path(directory) / "request.json")
    words = _caption_words(directory)
    evidence = []
    for beat in plan.get("beats") or []:
        if not isinstance(beat, dict) or not isinstance(beat.get("id"), str):
            continue
        prefix = beat["id"] + "--"
        layers = [layer for layer in scene.get("layers", []) if isinstance(layer, dict) and
                  (layer.get("id") == beat["id"] or str(layer.get("id", "")).startswith(prefix))]
        layers = [layer for layer in layers if layer.get("start", 0) >= beat.get("startSeconds", 0)-.1 and
                  layer.get("start", 0)+layer.get("duration", scene.get("composition", {}).get("duration", 0)) <= beat.get("endSeconds", 0)+.1]
        features = set().union(*[_features(layer, request.get("officialLogoUrl", ""), assets=scene.get("assets", {}),
                                          words=words, parent_duration=scene.get("composition", {}).get("duration", 0))
                                for layer in layers]) if layers else set()
        evidence.append({"beatId": beat["id"], "elementIds": [layer["id"] for layer in layers],
                         "features": sorted(features), "verified": bool(layers)})
    identity = export.get("sceneHash")
    validation, sheet = state.get("validation") or {}, state.get("contactSheet") or {}
    receipt = _load(Path(directory) / "receipt.json")
    editorial = receipt.get("editorial") or {}
    return {"schemaVersion": 1, "plan": plan or None, "evidence": evidence,
            "verification": {"timeline": bool(identity and validation.get("sceneHash") == identity and validation.get("valid") and not validation.get("hasErrors")),
                             "visual": bool(identity and sheet.get("sceneHash") == identity and sheet.get("available"))},
            "agentReportedPartial": editorial.get("status") != "complete",
            "preservation": preservation_from_scene(scene, request.get("sourceMetadata", [])),
            "missing": [str(item)[:300] for item in editorial.get("missing", [])[:20]]}


def build_editorial_result(directory):
    try:
        return _build_editorial_result(directory)
    except (ValueError, TypeError, KeyError, AttributeError, OSError):
        return {"schemaVersion": 1, "plan": None, "evidence": [], "verification": {},
                "agentReportedPartial": True, "missing": ["Comprovação editorial inválida ou indisponível."]}
