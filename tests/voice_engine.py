"""Packaging and updating of the AI voices, without a network. tests/voice_model.py
tries out the model itself."""
from pathlib import Path
import hashlib, io, json, re, sys, unittest, wave
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile
root=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(root/'scripts/ci'))
import release, voice

class VoiceTests(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory();self.addCleanup(tmp.cleanup);self.tmp=Path(tmp.name)
    def item(self,name,data,key='path'):
        return {key:name,'size':len(data),'sha256':hashlib.sha256(data).hexdigest()}
    def test_update_from_upstream(self):
        files={'a.onnx':bytes(range(256))*9000,'c.json':b'config'}
        up,asked={},[]
        def offer(tag):
            whole=b''.join(files.values());cut=[whole[i:i+1_000_000] for i in range(0,len(whole),1_000_000)]
            up.update({f'{tag}/p{i}':d for i,d in enumerate(cut)})
            up[f'{tag}/manifest.json']=json.dumps({'files':[self.item(n,d) for n,d in files.items()],'chunks':[self.item(f'p{i}',d,'name') for i,d in enumerate(cut)]}).encode()
        def urlopen(url,timeout):
            name=url.split('/releases/download/')[-1];asked.append(name)
            if name not in up:raise OSError('404')
            return io.BytesIO(up[name])
        wheel={**self.item('ort.whl',b'wheel','name'),'url':'https://example.org/releases/download/ort.whl'};up['ort.whl']=b'wheel'
        light={**self.item('light.onnx',b'light'),'url':'https://example.org/releases/download/light.onnx'};up['light.onnx']=b'light'
        (self.tmp/'model.json').write_text(json.dumps({'upstream':'https://example.org','tag':'models-v0','files':[],'extra':[light],'runtime':wheel,'ported':{}}))
        store=self.tmp/'model'
        with patch.object(voice,'VOICE',self.tmp),patch.object(voice,'STORE',store),patch.object(voice,'PIECE',1_000_000),patch.object(voice.urllib.request,'urlopen',urlopen),\
             patch.object(voice,'newest',lambda u:tag),patch.object(voice,'ported',lambda u,k:[]),patch.object(voice.time,'sleep'):
            tag='models-v1';offer(tag)
            self.assertEqual(voice.update(),(True,tag,[]))
            self.assertEqual(sorted(p.name for p in store.iterdir()),['a.onnx.01','a.onnx.02','a.onnx.03','c.json','light.onnx','ort.whl'])
            voice.models(self.tmp/'out');self.assertEqual((self.tmp/'out/a.onnx').read_bytes(),files['a.onnx'])
            asked.clear();self.assertEqual(voice.update(),(False,tag,[]));self.assertEqual(asked,['models-v1/manifest.json'],'nothing is downloaded twice')
            # A new model: pieces of files that did not change stay as they are.
            before=(store/'a.onnx.01').stat().st_mtime_ns
            files['c.json']=b'config two';files['d.onnx']=b'new';tag='models-v2';offer(tag)
            self.assertEqual(voice.update()[:2],(True,tag));self.assertEqual((store/'a.onnx.01').stat().st_mtime_ns,before)
            self.assertEqual((voice.listing()['tag'],(store/'d.onnx').read_bytes()),(tag,b'new'))
            # Damaged on the way: the old model stays.
            files['c.json']=b'config 3';tag='models-v3';offer(tag);up['models-v3/p0']=b'evil'
            with self.assertRaises(SystemExit):voice.update()
            self.assertEqual((voice.listing()['tag'],(store/'c.json').read_bytes()),('models-v2',b'config two'))
            # Withdrawn upstream, in whole or in part: the model here goes on.
            before={p.name:p.read_bytes() for p in store.iterdir()}
            def kept():
                self.assertEqual(voice.update(),(False,'models-v2',[]))
                self.assertEqual({p.name:p.read_bytes() for p in store.iterdir()},before)
            tag='models-v1';kept()
            tag='models-v4';whole=dict(files);files.clear();files['c.json']=b'only this';offer(tag);kept();files.update(whole)
            tag='models-v5';up['models-v5/manifest.json']=b'<html>';kept()
            with patch.object(voice,'newest',side_effect=LookupError('none')):kept()
            with patch.object(voice,'newest',side_effect=voice.subprocess.CalledProcessError(128,'git')):kept()
            # The other project is deleted.
            up.clear();self.assertEqual(voice.update(),(False,'models-v2',[]))
            (store/'a.onnx.02').unlink()
            with self.assertRaises(SystemExit):voice.update()
    def test_a_manifest_cannot_name_other_places(self):
        for bad in ('../x','/etc/x','a/b','a\\b','.x',''):
            m=json.dumps({'files':[self.item(bad,b'x')],'chunks':[self.item('p',b'x','name')]}).encode()
            with patch.object(voice.urllib.request,'urlopen',lambda *a,**k:io.BytesIO(m)),self.assertRaises(SystemExit):voice.offered('https://example.org','models-v1')
    def test_newest_by_number(self):
        class R:stdout='x\trefs/tags/models-v9\ny\trefs/tags/models-v10\nz\trefs/tags/models-v10^{}\n'
        with patch.object(voice.subprocess,'run',lambda *a,**k:R):self.assertEqual(voice.newest('https://example.org'),'models-v10')
    def test_only_the_listed_file_is_accepted(self):
        with patch.object(voice.urllib.request,'urlopen',lambda *a,**k:io.BytesIO(b'evil')),patch.object(voice.time,'sleep'):
            with self.assertRaises(SystemExit):voice.fetch('https://example.org/x',self.item('x',b'good','name'),self.tmp/'x')
            self.assertFalse((self.tmp/'x').exists())
    def test_model_in_this_repository(self):
        m=voice.listing()
        self.assertTrue(all(len(f['sha256'])==64 for f in [*m['files'],m['runtime']]))
        # NSIS and GitHub both end at 2 GB, a single file in a repository at 100 MB.
        self.assertLess(sum(f['size'] for f in m['files']),1.8e9)
        self.assertLess(voice.PIECE,50<<20)
        if voice.STORE.is_dir():
            self.assertTrue(all(voice.stored(f) for f in voice.files_of(m)) and voice.good(voice.STORE/m['runtime']['name'],m['runtime']))
            print('model in the repository checked')
    def test_every_voice_of_the_menu_has_a_recording(self):
        menu=re.search(r'const aiVoices=\[(.*?)\];',(root/'ui/voice-ai.js').read_text(encoding='utf-8'),re.S)[1]
        files={f.stem:f for f in (voice.VOICE/'voices').glob('*.wav')}
        self.assertEqual(set(re.findall(r"(\w+):'",menu)),set(files))
        for f in files.values():
            with wave.open(str(f)) as w:
                self.assertEqual((w.getnchannels(),w.getsampwidth(),w.getframerate()),(1,2,22050),f.name)
                self.assertGreaterEqual(w.getnframes(),66150,f.name)
    def test_package(self):
        dist=self.tmp/'dist'
        sizes={'models/'+f['path']:f['size'] for f in voice.files_of(voice.listing())}
        for base in (dist,self.tmp/'app/voice-ai'):
            for name in voice.installed():
                f=base/name;f.parent.mkdir(parents=True,exist_ok=True)
                with f.open('wb') as out:out.truncate(sizes.get(name,1))
        with patch.object(voice,'DIST',dist):voice.bundle()
        res=json.loads((dist/'bundle.json').read_text())['bundle']['resources']
        self.assertEqual(res['voice/dist/models/vocoder.onnx'],'voice-ai/models/vocoder.onnx')
        self.assertEqual(len(res),len(voice.installed()))
        voice.check(self.tmp/'app')
        # The program looks for exactly these.
        native=(root/'src-tauri/src/voice_ai.rs').read_text(encoding='utf-8')
        for name in ('onnxruntime.dll','models/config.json','"voice-ai"','"voices"'):self.assertIn(name,native)
        (self.tmp/'app/wavepilot.exe').write_bytes(b'x')
        out=self.tmp/'out';out.mkdir()
        for f in (self.tmp/'app/voice-ai/models').iterdir():f.write_bytes(b'x')
        with patch.object(release,'OUT',out),patch.object(release,'version',lambda:{'display':'1'}):release.portable(self.tmp/'app','Windows-x64')
        with ZipFile(next(out.glob('*.zip'))) as z:self.assertIn('voice-ai/models/vocoder.onnx',z.namelist())
        with self.assertRaisesRegex(ValueError,'damaged'):voice.check(self.tmp/'app')
    def test_the_licence_is_kept(self):
        self.assertIn('GNU GENERAL PUBLIC LICENSE',(voice.VOICE/'LICENSE').read_text())
        for f in (voice.VOICE/'src').glob('*.rs'):self.assertTrue(f.read_text(encoding='utf-8').startswith('// SPDX-License-Identifier: GPL-3.0-only'),f.name)
if __name__=='__main__':unittest.main()
