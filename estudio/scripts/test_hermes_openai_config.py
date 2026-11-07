import importlib.util,json,sys,tempfile,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch,MagicMock
spec=importlib.util.spec_from_file_location('bridge',Path(__file__).with_name('hermes-estudio-bridge.py'))
b=importlib.util.module_from_spec(spec);spec.loader.exec_module(b)

class ConfigureTests(unittest.TestCase):
    def configure(self,status,models):
        folder=tempfile.TemporaryDirectory();self.addCleanup(folder.cleanup);home=Path(folder.name)
        profile={'model':{'provider':'openai-codex','default':'old'},'fallback_model':{'provider':'openai-codex'},'mcp_servers':{'picsart':{'enabled':True}}}
        (home/'config.yaml').write_text(json.dumps(profile));(home/'.env').write_text('OTHER=preserve\n')
        client=MagicMock();client.__enter__.return_value.get.return_value=SimpleNamespace(status_code=status,json=lambda:{'data':[{'id':m} for m in models]})
        payload={'mode':'api','model':'gpt-6-astra','apiKey':'sk-'+('test'*12)}
        with patch.object(b,'_read_stdin_json',return_value=payload),patch.dict(sys.modules,{'httpx':SimpleNamespace(Client=lambda **kw:client),'yaml':SimpleNamespace(safe_dump=lambda data,stream,**kw:stream.write(json.dumps(data)))}):
            if status!=200 or not models:
                with self.assertRaises(ValueError):b.configure_openai('org',home,profile)
                self.assertEqual(json.loads((home/'config.yaml').read_text()),profile)
                self.assertEqual((home/'.env').read_text(),'OTHER=preserve\n')
            else:
                result=b.configure_openai('org',home,profile);saved=json.loads((home/'config.yaml').read_text())
                self.assertEqual(saved['model']['provider'],'custom');self.assertEqual(saved['model']['base_url'],'https://api.openai.com/v1')
                self.assertFalse(saved['fallback_model']);self.assertEqual(saved['fallback_models'],[])
                self.assertEqual(saved['mcp_servers'],profile['mcp_servers']);self.assertNotIn(payload['apiKey'],json.dumps(result));self.assertNotIn(payload['apiKey'],json.dumps(saved))
                self.assertIn('OTHER=preserve',(home/'.env').read_text())
    def test_bad_key_preserves_config(self):self.configure(401,[])
    def test_missing_model_preserves_config(self):self.configure(200,[])
    def test_paid_api_is_explicit_and_preserves_mcp(self):self.configure(200,['gpt-6-astra'])

if __name__=='__main__':unittest.main()
