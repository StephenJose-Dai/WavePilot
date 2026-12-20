"""Offline branch creation, fast-forward and collision checks."""
import json, os, runpy
from pathlib import Path
from unittest.mock import patch
from tempfile import TemporaryDirectory
script=Path(__file__).resolve().parents[1]/'scripts/ci/publish-feed.py'
repo='example/WavePilot'
branch='refs/heads/wavepilot-updates'
def test(mode):
    calls=[]
    def mock(argv,**kwargs):
        assert argv[:2]==['gh','api']
        path=argv[2].removeprefix(f'repos/{repo}/')
        body=json.loads(kwargs['input']) if kwargs['input'] else {}
        calls.append(path)
        if path.startswith('git/matching-refs/'):
            return json.dumps([] if mode=='create' else [{'ref':branch,'object':{'sha':'old'}}])
        if path=='git/trees/old':return json.dumps({'tree':[{'path':'README' if mode=='collision' else 'latest.json'}]})
        if path=='git/trees':
            assert len(body['tree'])==1 and body['tree'][0]['path']=='latest.json'
            return '{"sha":"tree"}'
        if path=='git/commits':
            assert body['tree']=='tree' and body['parents']==([] if mode=='create' else ['old'])
            return '{"sha":"next"}'
        if mode=='create':assert path=='git/refs' and body=={'sha':'next','ref':branch}
        else:assert path=='git/'+branch and body=={'sha':'next','force':False}
        return '{}'
    with patch('subprocess.check_output',mock),patch('urllib.request.urlopen') as refresh:
        try:runpy.run_path(str(script),run_name='__main__')
        except ValueError:
            assert mode=='collision' and 'git/trees' not in calls
            return
        assert mode!='collision' and refresh.call_count==1 and calls[-1].startswith('git/refs')
if __name__=='__main__':
    old=Path.cwd()
    with TemporaryDirectory() as tmp,patch.dict(os.environ,GITHUB_REPOSITORY=repo):
        try:
            os.chdir(tmp)
            Path('out').mkdir()
            Path('out/latest.json').write_text(json.dumps(dict(repository=repo,displayVersion='26.12.20.1000',schema=1)))
            for mode in ('create','update','collision'):test(mode)
        finally:os.chdir(old)
    print('PASS public feed branch update and collision checks')
