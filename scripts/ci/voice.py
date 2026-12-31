"""The AI voices: model in this repository, package, and news from upstream.

voice.py prepare   check the model, put it together with ONNX Runtime for the 64-bit
                   Windows package, write src-tauri/voice/dist/ and bundle.json
voice.py update    take over a newer model from VoxShift, if there is one. Also brings
                   in a model that is missing here. Changes files, commits nothing.

GitHub takes no file above 100 MB. The model therefore lies in src-tauri/voice/model/
in pieces of 40 MB, cut file by file: after an update only the pieces of changed files
are new. src-tauri/voice/model.json lists every file with its SHA-256.
"""
from pathlib import Path
import hashlib, json, os, re, shutil, subprocess, sys, tempfile, time, urllib.request, zipfile

ROOT=Path(__file__).resolve().parents[2]
VOICE=ROOT/'src-tauri/voice'
STORE=VOICE/'model'
DIST=VOICE/'dist'
PIECE=40<<20
RUNTIME=('onnxruntime.dll','DirectML.dll')
# ONNX Runtime needs these next to it. Not every computer has them.
REDIST=('msvcp140.dll','msvcp140_1.dll','vcruntime140.dll','vcruntime140_1.dll')

def listing():
    return json.loads((VOICE/'model.json').read_text(encoding='utf-8'))
def files_of(here):
    """Everything that belongs into models/: from VoxShift, and what WavePilot adds."""
    return [*here['files'],*here.get('extra',[])]
def digest(path):
    with path.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def good(path,item):
    return path.is_file() and path.stat().st_size==item['size'] and digest(path)==item['sha256']

def pieces(item):
    count=-(-item['size']//PIECE)
    return [item['path']] if count<2 else [f"{item['path']}.{i+1:02d}" for i in range(count)]
def stored(item):
    """Whether the repository holds this file, whole and unchanged."""
    h,size=hashlib.sha256(),0
    for name in pieces(item):
        if not (STORE/name).is_file():return False
        with (STORE/name).open('rb') as f:
            while data:=f.read(1<<20):h.update(data);size+=len(data)
    return size==item['size'] and h.hexdigest()==item['sha256']
def split(source,item):
    STORE.mkdir(parents=True,exist_ok=True)
    for old in STORE.glob(item['path']+'*'):old.unlink()
    with source.open('rb') as f:
        for name in pieces(item):(STORE/name).write_bytes(f.read(PIECE))
def join(item,target):
    with target.open('wb') as out:
        for name in pieces(item):out.write((STORE/name).read_bytes())
    if not good(target,item):raise SystemExit(f"Damaged model file {item['path']}")

def fetch(url,item,path):
    temp=path.with_suffix('.tmp')
    for attempt in range(5):
        try:
            with urllib.request.urlopen(url,timeout=60) as r,temp.open('wb') as f:shutil.copyfileobj(r,f,1<<20)
            if good(temp,item):
                temp.replace(path)
                return
            reason='wrong checksum'
        except OSError as e:reason=str(e)
        print(f'{path.name}: {reason}, attempt {attempt+1}',flush=True)
        time.sleep(5*(attempt+1))
    raise SystemExit(f'Cannot download {url}')

def newest(upstream):
    """The newest model tag of the other project, models-v1, models-v2 and so on."""
    out=subprocess.run(['git','ls-remote','--tags',upstream,'models-v*'],check=True,capture_output=True,text=True,
        env=dict(os.environ,GIT_TERMINAL_PROMPT='0')).stdout # a deleted project asks for a password
    tags=re.findall(r'refs/tags/(models-v(\d+))$',out,re.M)
    if not tags:raise LookupError('no model is offered any more')
    return max(tags,key=lambda t:int(t[1]))[0]
def number(tag):
    return int(tag.rsplit('v',1)[1])
def offered(upstream,tag):
    with urllib.request.urlopen(f'{upstream}/releases/download/{tag}/manifest.json',timeout=60) as r:m=json.loads(r.read(1<<20))
    for item in [*({**f,'name':f['path']} for f in m['files']),*m['chunks']]:
        # These become file names here.
        if not re.fullmatch(r'\w[\w.-]{0,80}',item['name'],re.A) or not re.fullmatch(r'[0-9a-f]{64}',item['sha256']) or not 0<item['size']<2**31:
            raise SystemExit('The upstream manifest is not usable')
    if sum(f['size'] for f in m['files'])!=sum(c['size'] for c in m['chunks']) or sum(c['size'] for c in m['chunks'])>18e8:
        raise SystemExit('The upstream model does not fit a package')
    return m
def unpack(parts,files,folder):
    """The parts, one after another, are the files, one after another."""
    left=iter(parts)
    source=next(left).open('rb')
    try:
        for item in files:
            need=item['size']
            with (folder/item['path']).open('wb') as out:
                while need:
                    data=source.read(min(need,1<<20))
                    if not data:
                        source.close()
                        source=next(left).open('rb')
                        continue
                    out.write(data)
                    need-=len(data)
            if not good(folder/item['path'],item):raise SystemExit(f"Damaged model file {item['path']}")
    finally:source.close()

def ported(upstream,known):
    """Files our own code was written after, that look different upstream now."""
    with tempfile.TemporaryDirectory() as t:
        subprocess.run(['git','clone','-q','--depth','1','--filter=blob:none','--no-checkout',upstream,t],check=True)
        changed=[]
        for name,sha in known.items():
            r=subprocess.run(['git','-C',t,'show','HEAD:'+name],capture_output=True)
            if r.returncode or hashlib.sha256(r.stdout).hexdigest()!=sha:changed.append(name)
        return changed

def update():
    here=listing()
    upstream=here['upstream']
    changed=False
    if not good(STORE/here['runtime']['name'],here['runtime']):
        STORE.mkdir(parents=True,exist_ok=True)
        fetch(here['runtime']['url'],here['runtime'],STORE/here['runtime']['name'])
        changed=True
    for f in here.get('extra',[]):
        if not stored(f):
            with tempfile.TemporaryDirectory(dir=VOICE) as t:
                fetch(f['url'],f,Path(t)/f['path']);split(Path(t)/f['path'],f)
            changed=True
    try:
        tag=newest(upstream)
        if number(tag)<number(here['tag']):raise LookupError(f"{here['tag']} was withdrawn")
        there=offered(upstream,tag)
        gone={f['path'] for f in here['files']}-{f['path'] for f in there['files']}
        if gone:raise LookupError(f"{', '.join(sorted(gone))} was withdrawn")
    except (OSError,LookupError,ValueError,subprocess.CalledProcessError) as e:
        # Gone or out of reach. Nothing is lost, everything needed is here.
        if not all(stored(f) for f in here['files']):raise SystemExit(f'The model is not here and upstream has none: {e}')
        print(f'::warning::VoxShift offers no usable model ({e}). The one in this repository stays in use.')
        return changed,here['tag'],[]
    files=[{k:f[k] for k in ('path','size','sha256')} for f in there['files']]
    wanted=[f for f in files if not stored(f)]
    if wanted:
        print(f"{tag}: {', '.join(f['path'] for f in wanted)}",flush=True)
        with tempfile.TemporaryDirectory(dir=VOICE) as t:
            t=Path(t)
            for c in there['chunks']:fetch(f"{upstream}/releases/download/{tag}/{c['name']}",c,t/c['name'])
            (t/'files').mkdir()
            unpack([t/c['name'] for c in there['chunks']],files,t/'files')
            for f in wanted:split(t/'files'/f['path'],f)
    keep={n for f in [*files,*here.get('extra',[])] for n in pieces(f)}|{here['runtime']['name']}
    for old in STORE.iterdir():
        if old.name not in keep:old.unlink()
    if wanted or (tag,files)!=(here['tag'],here['files']):
        here.update(tag=tag,files=files)
        (VOICE/'model.json').write_text(json.dumps(here,indent=1)+'\n',encoding='utf-8',newline='\n')
        changed=True
    return changed,tag,ported(upstream,here['ported'])

def runtime(listed,folder):
    wheel=STORE/listed['runtime']['name']
    if not good(wheel,listed['runtime']):raise SystemExit('Damaged ONNX Runtime')
    with zipfile.ZipFile(wheel) as z:
        for name in RUNTIME:(folder/name).write_bytes(z.read('onnxruntime/capi/'+name))
        (folder/'Licenses').mkdir(exist_ok=True)
        (folder/'Licenses/ONNX-Runtime.txt').write_bytes(z.read('onnxruntime/LICENSE'))
        (folder/'Licenses/ONNX-Runtime-ThirdParty.txt').write_bytes(z.read('onnxruntime/ThirdPartyNotices.txt'))

def redist(folder):
    base=Path(os.getenv('ProgramFiles','C:/Program Files'))/'Microsoft Visual Studio'
    found=sorted(base.glob('*/*/VC/Redist/MSVC/*/x64/Microsoft.VC*.CRT'))
    for home in reversed(found):
        if all((home/n).is_file() for n in REDIST):
            for n in REDIST:shutil.copyfile(home/n,folder/n)
            return
    raise SystemExit('The Visual C++ runtime was not found next to Visual Studio')

def installed():
    """Everything the package must hold, below voice-ai/."""
    return [*RUNTIME,*REDIST,*('models/'+f['path'] for f in files_of(listing())),
        *('voices/'+f.name for f in sorted((VOICE/'voices').glob('*.wav'))),
        'Licenses/GPL-3.0.txt','Licenses/README.md','Licenses/ONNX-Runtime.txt','Licenses/ONNX-Runtime-ThirdParty.txt']

def check(root):
    """Of an unpacked installer."""
    sizes={'models/'+f['path']:f['size'] for f in files_of(listing())}
    for name in installed():
        file=root/'voice-ai'/name
        if not file.is_file() or file.stat().st_size!=sizes.get(name,file.stat().st_size) or not file.stat().st_size:
            raise ValueError(f'AI voices: missing or damaged {name}')

def models(folder):
    folder.mkdir(parents=True)
    for f in files_of(listing()):join(f,folder/f['path'])

def prepare():
    here=listing()
    if not all(stored(f) for f in files_of(here)) or not good(STORE/here['runtime']['name'],here['runtime']):
        print('::warning::The AI model is not in this repository yet. Run the workflow "AI Voice Model" once. Downloading it for this build.')
        update()
    shutil.rmtree(DIST,ignore_errors=True)
    models(DIST/'models')
    runtime(listing(),DIST)
    redist(DIST)
    shutil.copyfile(VOICE/'LICENSE',DIST/'Licenses/GPL-3.0.txt')
    shutil.copyfile(VOICE/'README.md',DIST/'Licenses/README.md')
    shutil.copytree(VOICE/'voices',DIST/'voices')
    bundle()
    print('AI voices: runtime, model and',len(list((DIST/'voices').glob('*.wav'))),'voices are ready')

def bundle():
    missing=[n for n in installed() if not (DIST/n).is_file()]
    if missing:raise SystemExit(f'Missing {missing}')
    config={'bundle':{'resources':{f'voice/dist/{n}':f'voice-ai/{n}' for n in installed()}}}
    (DIST/'bundle.json').write_text(json.dumps(config,indent=1),encoding='utf-8')

if __name__=='__main__':
    if sys.argv[1:]==['prepare']:prepare()
    elif sys.argv[1:]==['update']:
        changed,tag,different=update()
        print('New model '+tag if changed else 'The model is up to date · '+tag)
        if different:print('Changed upstream:',*different)
        if os.getenv('GITHUB_OUTPUT'):
            with open(os.environ['GITHUB_OUTPUT'],'a',encoding='utf-8') as f:
                print(f"changed={str(changed).lower()}\ntag={tag}\nported={' '.join(different)}",file=f)
    else:raise SystemExit(__doc__)
