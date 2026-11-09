import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from hermes_media_preparation import compact_transcript, download_source, prepare_media
from hermes_editorial_evidence import record_editorial_tool, build_editorial_result, _features, preservation_from_scene


class Response:
    status_code = 200
    headers = {"content-length": "100"}
    def __enter__(self): return self
    def __exit__(self, *args): pass
    def iter_bytes(self, size): yield b"m" * 100


class Client:
    def stream(self, *args, **kwargs): return Response()


def transcript():
    return {"duration": 5, "language": "pt", "segments": [{"text": "Teste real", "words": [
        {"text": "Teste", "start": .1, "end": .5}, {"text": "real", "start": .6, "end": 1.0}]}]}


class PreparationTests(unittest.TestCase):
    def test_measured_words_and_silence_are_preserved_without_invention(self):
        self.assertEqual(compact_transcript(transcript())["segments"][0]["words"][1]["startSeconds"], .6)
        self.assertTrue(compact_transcript({"duration": 5, "segments": []})["noSpeech"])

    def test_missing_or_invalid_word_times_refuse_paid_planning(self):
        for words in ([], [{"text": "x", "start": -1, "end": 1}], [{"text": "x", "start": 0, "end": 9}]):
            with self.assertRaises(ValueError): compact_transcript({"duration": 5, "segments": [{"text": "x", "words": words}]})

    def test_preparation_is_offline_fixed_argv_and_reuses_hash_cache(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); runtime = root / "runtime"; runtime.touch(); calls = []
            def run(args, **kwargs):
                calls.append(args)
                self.assertNotIn("shell", kwargs)
                if "--dry-run" not in args: Path(args[args.index("-o")+1]).write_text(json.dumps(transcript()))
                return SimpleNamespace(returncode=0)
            sources = [{"url": "https://gcdn.picsart.com/source.mp4", "name": "source", "durationSeconds": 5}]
            first = prepare_media(root, sources, runtime=str(runtime), client=Client(), is_safe_url=lambda *a, **k: True, run=run)
            second = prepare_media(root, sources, runtime=str(runtime), client=Client(), is_safe_url=lambda *a, **k: True, run=run)
            self.assertEqual(len(calls), 2)
            self.assertIn("--offline", calls[1]); self.assertIn("--vad-filter", calls[1]); self.assertIn("--word-timestamps", calls[1])
            self.assertEqual(first["file"], second["file"])
            self.assertFalse(list((root/"media-preparation").glob("*.media")))

    def test_no_audio_does_not_invoke_asr(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder); runtime=root/"runtime"; runtime.touch()
            result=prepare_media(root,[{"url":"https://gcdn.picsart.com/silent.mp4","durationSeconds":5,"hasAudio":False}],
                runtime=str(runtime),client=Client(),is_safe_url=lambda *a,**k:True,run=lambda *a,**k:self.fail("ASR called"))
            self.assertTrue(result["clips"][0]["noSpeech"])

    def test_private_redirect_is_rejected_before_fetching_destination(self):
        class Redirect(Client):
            def stream(self,*args,**kwargs):
                response=Response(); response.status_code=302; response.headers={"location":"http://127.0.0.1/secret"}; return response
        with tempfile.TemporaryDirectory() as folder, self.assertRaisesRegex(ValueError,"remote_media"):
            download_source("https://gcdn.picsart.com/a",Path(folder)/"source",Redirect(),lambda url,**kw:url.startswith("https:"),float("inf"))


class EditorialEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.root=Path(self.temp.name)
        self.plan={"version":"2026-11-09.1","mode":"professional","beats":[{"id":"opening","startSeconds":0,"endSeconds":5,"features":["scene","effect"]}]}
        (self.root/"editorial-plan.json").write_text(json.dumps(self.plan))
        (self.root/"request.json").write_text(json.dumps({"sourceMetadata":[{"url":"https://cdn/source.mp4","durationSeconds":5,"width":720,"height":1280,"hasAudio":True}]}))
        self.scene={"composition":{"width":720,"height":1280,"duration":5},"layers":[
            {"id":"source","duration":5,"content":{"kind":"media","asset":{"uri":"https://cdn/source.mp4"},"fit":"contain","muted":False}},
            {"id":"opening--panel","duration":5,"animations":{"opacity":{"keyframes":[{"value":0},{"value":1}]}},"content":{"kind":"composition","layers":[{"id":"text","content":{"kind":"text","text":"Teste"}}]}}]}
    def tearDown(self): self.temp.cleanup()

    def test_actual_scene_and_matching_validation_not_receipt_claims(self):
        record_editorial_tool(self.root,"picsart_scene_validate",{"scene":self.scene},{"valid":True})
        record_editorial_tool(self.root,"picsart_scene_contact_sheet",{"scene":self.scene},{"url":"https://cdn/sheet.png"})
        record_editorial_tool(self.root,"picsart_scene_export",{"scene":self.scene},{"job":{"id":"job"}})
        (self.root/"receipt.json").write_text(json.dumps({"editorial":{"status":"complete"},"features":["icon"]}))
        result=build_editorial_result(self.root)
        self.assertTrue(result["verification"]["timeline"])
        self.assertTrue(result["preservation"]["originalAudio"])
        self.assertIn("scene",result["evidence"][0]["features"])
        self.assertNotIn("icon",result["evidence"][0]["features"])

    def test_changed_export_invalidates_previous_validation_and_plan_is_snapshot(self):
        record_editorial_tool(self.root,"picsart_scene_validate",{"scene":self.scene},{"valid":True})
        self.scene["layers"][1]["content"]["layers"][0]["content"]["text"]="Changed"
        record_editorial_tool(self.root,"picsart_scene_export",{"scene":self.scene},{"job":{"id":"job"}})
        (self.root/"editorial-plan.json").write_text("{}")
        result=build_editorial_result(self.root)
        self.assertFalse(result["verification"]["timeline"])
        self.assertEqual(result["plan"],self.plan)

    def test_static_keyframes_and_muted_source_are_not_motion_or_preservation(self):
        self.scene["layers"][0]["content"]["muted"]=True
        self.scene["layers"][1]["animations"]["opacity"]["keyframes"]=[{"value":1},{"value":1}]
        record_editorial_tool(self.root,"picsart_scene_export",{"scene":self.scene},{"job":{"id":"job"}})
        result=build_editorial_result(self.root)
        self.assertFalse(result["preservation"]["originalAudio"])
        self.assertNotIn("effect",result["evidence"][0]["features"])

    def test_no_instrumented_scene_is_partial_even_if_model_claims_complete(self):
        (self.root/"receipt.json").write_text(json.dumps({"editorial":{"status":"complete"},"scene":self.scene}))
        result=build_editorial_result(self.root)
        self.assertEqual(result["evidence"],[])
        self.assertIsNone(result["plan"])

    def test_real_exported_scene_nested_caption_and_logo(self):
        # Sanitized extraction from a completed 70-second Picsart render, not
        # generated by this verifier. Keyframes, nested contents and sizes intact.
        fixture=json.loads((Path(__file__).parent/"fixtures"/"picsart-rendered-scene-20261109.json").read_text(encoding="utf-8"))
        layer=fixture["layers"][1]
        words=[{"text":"Hoje","start":0,"end":.78}, {"text":"vamos","start":.78,"end":1.02},
               {"text":"preparar","start":1.02,"end":1.64}]
        features=_features(layer,words=words,parent_duration=70)
        self.assertTrue({"scene","effect","transition","caption","animated_caption"}.issubset(features))
        self.assertNotIn("icon",features) # Rounded rectangle is a panel, not an icon.
        self.assertNotIn("caption",_features(layer,parent_duration=70)) # No ASR, no caption proof.
        self.assertIn("brand",_features(fixture["layers"][2],"https://example.test/asset"))

    def test_current_vendor_scene_ref_svg_groups_track_and_content_effect_schema(self):
        # Schema checked through scene_capabilities, build 55.104.0, 2026-11-09:
        # SceneRefContent, ShapeGroupItem.contents, SvgAsset and TrackTransition.
        self.assertIn("scene",_features({"content":{"kind":"scene_ref","sceneRef":"scene://montage"}}))
        self.assertIn("icon",_features({"content":{"kind":"shape","items":[{"type":"group","contents":[
            {"type":"path","closed":False,"vertices":[{"point":[0,0]},{"point":[4,8]}]}]}]}}))
        self.assertIn("icon",_features({"content":{"kind":"media","assetId":"symbol"}},
                                      assets={"symbol":{"type":"svg","uri":"https://example.test/icon.svg"}}))
        self.assertIn("effect",_features({"content":{"kind":"empty"},"contentEffects":[{"id":"scale_wipe"}]}))
        self.assertIn("effect",_features({"content":{"kind":"empty"},"looks":[{"look":"ink"}]}))
        self.assertIn("transition",_features({"content":{"kind":"track","clips":[],
                                                           "transitions":[{"between":0,"id":"crossfade","duration":.3}]}}))

    def test_real_captions_schema_matches_asr_but_generic_titles_do_not(self):
        words=[{"text":"e","start":1,"end":1.1},{"text":"living","start":1.1,"end":1.5}]
        captions={"duration":5,"content":{"kind":"captions","transcript":{"segments":[
            {"start":1,"end":1.5,"text":"eLiving","words":[{"start":1,"end":1.5}]}]},
            "style":{"reveal":{"window":"active","fade":.1}}}}
        self.assertIn("animated_caption",_features(captions,words=words))
        captions["content"]["transcript"]["segments"][0]["text"]="Título inventado"
        self.assertNotIn("caption",_features(captions,words=words))
        self.assertNotIn("caption",_features({"duration":5,"content":{"kind":"text","text":"Título inventado"}},words=words))

    def test_vendor_speed_and_crop_cannot_claim_preserved_source(self):
        sources=json.loads((self.root/"request.json").read_text())["sourceMetadata"]
        self.scene["layers"][0]["content"]["speed"]=2
        self.assertFalse(preservation_from_scene(self.scene,sources)["fullDuration"])
        self.scene["layers"][0]["content"]["speed"]=1
        self.scene["layers"][0]["content"]["crop"]=[20,20,500,1000]
        self.assertFalse(preservation_from_scene(self.scene,sources)["originalFraming"])


if __name__ == "__main__": unittest.main()
