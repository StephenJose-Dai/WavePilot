"""Publish the public release manifest alone on a separate fast-forward branch."""
import json
import os
from pathlib import Path
import subprocess
from urllib.request import urlopen

BRANCH = 'wavepilot-updates'

def publish():
    repo = os.environ['GITHUB_REPOSITORY']
    raw = Path('out/latest.json').read_text(encoding='utf-8')
    data = json.loads(raw)
    if data['repository'] != repo or data['schema'] != 1:
        raise ValueError('Unexpected manifest repository or format')
    def api(path, body=None):
        cmd = ['gh','api',f'repos/{repo}/{path}']
        if body is not None:
            cmd += ['--method','PATCH' if path.startswith('git/refs/') else 'POST','--input','-']
        return json.loads(subprocess.check_output(cmd, text=True, input=json.dumps(body) if body else None))
    ref = 'refs/heads/' + BRANCH
    heads = api('git/matching-refs/heads/' + BRANCH)
    parents = [r['object']['sha'] for r in heads if r['ref'] == ref]
    if parents:
        existing = api('git/trees/' + parents[0])
        if existing.get('truncated') or [i['path'] for i in existing['tree']] != ['latest.json']:
            raise ValueError('Branch contains unrelated files, skipping feed refresh')
    tree = api('git/trees', {'tree':[{'type':'blob','mode':'100644','path':'latest.json','content':raw}]})
    commit = api('git/commits', {'message':'WavePilot '+data['displayVersion'], 'tree':tree['sha'], 'parents':parents})
    if parents:
        api('git/'+ref, {'sha':commit['sha'],'force':False})
    else:
        api('git/refs', {'ref':ref,'sha':commit['sha']})
    print('Published update manifest', commit['sha'])
    # Public cache invalidation only. No Authorization header is sent to the CDN.
    try:
        with urlopen(f'https://purge.jsdelivr.net/gh/{repo}@{BRANCH}/latest.json', timeout=8) as refresh:
            print('CDN cache refresh', refresh.status)
    except OSError as exc:
        print('::warning::CDN cache refresh deferred', exc)

if __name__ == '__main__':
    publish()
