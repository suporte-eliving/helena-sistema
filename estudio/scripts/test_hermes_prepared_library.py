import asyncio
import copy
import tempfile
import unittest
from pathlib import Path

from hermes_prepared_library import compile_scene, prepare_package, read_json
from hermes_prepared_execute import execute_package, execution_lock


class PreparedLibraryTests(unittest.TestCase):
    def setUp(self):
        self.brand = {"organizationId": "org-a", "slogan": "Onde sua evolução ganha direção.", "fonts": {"nunito900": "https://example.com/n.ttf", "montserrat800": "https://example.com/m.ttf"}, "logo": {"uri": "https://example.com/logo.png", "picsartDriveUid": "logo-1", "sha256": "a" * 64}}
        self.job = {"schemaVersion": 1, "recipeId": "caixinha-resposta-24s-v1", "organizationId": "org-a", "sources": [{"uri": f"https://example.com/{n}.mp4", "width": 720, "height": 1280, "duration": 10, "muted": False} for n in range(4)], "cards": ["Só cinco minutos?", "Comece agora", "Encaixe no dia", "Conheça o eLiving"]}
        self.brand["logo"].update(width=512, height=512)

    def compile(self):
        return compile_scene(self.job, self.brand, organization_id="org-a")

    def test_tenant_mismatch_refused(self):
        self.brand["organizationId"] = "org-b"
        with self.assertRaises(ValueError):
            self.compile()

    def test_short_source_is_not_stretched(self):
        self.job["sources"][0]["duration"] = 8
        with self.assertRaises(ValueError):
            self.compile()

    def test_private_media_and_paid_generation_refused(self):
        for url in ["http://example.com/v.mp4", "https://127.0.0.1/v.mp4", "https://host.internal/v.mp4"]:
            self.job["sources"][0]["uri"] = url
            with self.assertRaises(ValueError):
                self.compile()
        self.job["maxCredits"] = 1
        with self.assertRaises(ValueError):
            self.compile()

    def test_original_speech_cannot_be_cut(self):
        self.job["speech"] = {"sourceIndex": 1, "segments": [{"start": 4, "end": 6, "text": "Frase inteira"}]}
        with self.assertRaises(ValueError):
            self.compile()

    def test_music_requires_approval(self):
        self.job["music"] = {"uri": "https://example.com/a.mp3", "duration": 30, "approved": False}
        with self.assertRaises(ValueError):
            self.compile()

    def test_unicode_preserved_and_changed_job_requires_new_version(self):
        with tempfile.TemporaryDirectory() as directory:
            prepare_package(self.job, self.brand, directory, organization_id="org-a")
            self.assertIn("Conheça", (Path(directory) / "scene.json").read_text(encoding="utf-8"))
            self.job["cards"][0] = "Outra pergunta"
            with self.assertRaises(ValueError):
                prepare_package(self.job, self.brand, directory, organization_id="org-a")

    def test_completed_render_reuses_receipt(self):
        calls = []
        async def call(name, params):
            calls.append(name)
            return {"picsart_scene_validate": {"valid": True}, "picsart_scene_export": {"job": {"id": "j1"}}, "picsart_job_status": {"status": "COMPLETED", "result": {"downloadUrls": ["https://example.com/out.mp4"]}}}[name]
        with tempfile.TemporaryDirectory() as directory:
            prepare_package(self.job, self.brand, directory, organization_id="org-a")
            first = asyncio.run(execute_package(directory, call))
            again = asyncio.run(execute_package(directory, call))
            self.assertEqual(first, again)
            self.assertEqual(calls, ["picsart_scene_validate", "picsart_scene_export", "picsart_job_status"])

    def test_uncertain_export_never_resubmitted(self):
        calls = []
        async def call(name, params):
            calls.append(name)
            if name == "picsart_scene_validate":
                return {"valid": True}
            raise TimeoutError("response lost")
        with tempfile.TemporaryDirectory() as directory:
            prepare_package(self.job, self.brand, directory, organization_id="org-a")
            with self.assertRaises(TimeoutError):
                asyncio.run(execute_package(directory, call))
            with self.assertRaises(RuntimeError):
                asyncio.run(execute_package(directory, call))
            self.assertEqual(calls.count("picsart_scene_export"), 1)

    def test_validation_warning_stops_export(self):
        async def call(name, params):
            self.assertEqual(name, "picsart_scene_validate")
            return {"valid": True, "diagnostics": [{"severity": "warning"}]}
        with tempfile.TemporaryDirectory() as directory:
            prepare_package(self.job, self.brand, directory, organization_id="org-a")
            with self.assertRaises(ValueError):
                asyncio.run(execute_package(directory, call))

    def test_concurrent_execution_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            with execution_lock(directory):
                with self.assertRaises(OSError):
                    with execution_lock(directory):
                        self.fail("A segunda execução entrou no mesmo trabalho")

    def test_tampered_scene_never_reaches_mcp(self):
        async def call(name, params):
            self.fail("Cena alterada não pode chegar ao MCP")
        with tempfile.TemporaryDirectory() as directory:
            prepare_package(self.job, self.brand, directory, organization_id="org-a")
            scene_file = Path(directory) / "scene.json"
            scene_file.write_text(scene_file.read_text(encoding="utf-8").replace("Conheça", "Adulterado"), encoding="utf-8")
            with self.assertRaises(ValueError):
                asyncio.run(execute_package(directory, call))


if __name__ == "__main__":
    unittest.main()
