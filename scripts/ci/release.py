"""WavePilot release coordinator. Only the final publish operation writes to GitHub."""
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess as sp
import sys
from datetime import datetime, timezone, timedelta
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / "out"
NATIVE = ROOT / "src-tauri"
ABIS = ("armeabi-v7a", "arm64-v8a", "x86", "x86_64")
DESKTOP = {"windows-i686": "Windows-x86", "windows-x86_64": "Windows-x64",
           "windows-aarch64": "Windows-arm64", "darwin-x86_64": "macOS-universal",
           "darwin-aarch64": "macOS-universal"}
REPO_RE = r"[A-Za-z0-9][A-Za-z0-9-]{0,38}/[A-Za-z0-9_.-]{1,100}"
def require(condition, message):
    if not condition:
        raise ValueError(message)

def version_info(raw):
    label = re.sub(r'^[vV]', '', raw.strip())
    if re.fullmatch(r"[0-9]{2}\.[0-9]{2}\.[0-9]{2}\.[0-9]{4}", label):
        date = datetime.strptime('20' + label, '%Y.%m.%d.%H%M')
        require(date.strftime('%Y.%m.%d.%H%M')[2:] == label, 'Invalid date or time')
        major, minor, patch = date.year % 100, date.month*100+date.day, date.hour*100+date.minute
    else:
        require(re.fullmatch(r"(0|[1-9][0-9]?)\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})",label),
                "Choose YY.MM.DD.HHmm or MAJOR.MINOR.PATCH")
        major, minor, patch = map(int,label.split('.'))
    code = major*20_000_000 + minor*10_000 + patch
    require(0 < code <= 2_100_000_000 and minor < 2000, "Version out of range")
    return dict(display=label, version=f'{major}.{minor}.{patch}', code=code, tag='v'+label)

def version():
    return version_info(os.environ["WP_VERSION"])

def repo():
    value = os.environ['GITHUB_REPOSITORY']
    require(re.fullmatch(REPO_RE,value) and value.split('/')[1] not in ('.','..'),"Invalid owner/repository")
    return value

def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n',encoding='utf-8')

def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'))

def update_file(path, pattern, replacement, count=1):
    source = path.read_text(encoding='utf-8')
    updated,n = re.subn(pattern,lambda m:m[1]+replacement+m[2],source,count=count)
    require(n>0, f'Missing field in {path.name}')
    path.write_text(updated,encoding='utf-8')

def plan():
    raw = os.getenv('INPUT_VERSION','').strip()
    publishing = os.getenv('PUBLISH')=='true'
    require(raw or not publishing, "A release requires a version")
    if not raw:
        raw = datetime.now(timezone(timedelta(hours=8))).strftime('%y.%m.%d.%H%M')
    v = version_info(raw)
    key = os.getenv('WP_PUBLIC_KEY','').strip()
    if key:
        pub = base64.b64decode(key,validate=True).decode().splitlines()
        require(len(pub)==2 and len(base64.b64decode(pub[1]))==42,'Invalid TAURI_UPDATER_PUBLIC_KEY')
    if publishing:
        require(bool(key)==(os.getenv('HAS_PRIVATE_KEY')=='true'),"Set both updater keys or neither")
        require(os.getenv('HAS_ANDROID')=='true','Release requires the persistent Android signing secrets')
    devices=[k for k in ('iphone','ipad') if os.getenv('INCLUDE_'+k.upper())=='true']
    if devices and os.getenv('IOS_SIGNED')=='true':
        require(os.getenv('HAS_APPLE')=='true','Ad Hoc requires an Apple Distribution certificate, team and provisioning profile')
    v['apple_devices']=json.dumps(devices,separators=(',',':'))
    with open(os.environ['GITHUB_OUTPUT'],'a',encoding='utf-8') as f:
        for k,x in v.items():
            print(f'{k}={x}',file=f)
    print(f"{repo()}  {v['display']}  package {v['version']}  Android versionCode {v['code']}")

def configure(variant):
    require(variant in ('desktop','android','androidpad','iphone','ipad'),'Invalid build variant')
    v = version()
    label,sv = v['display'],v['version']
    pub = os.getenv("WP_PUBLIC_KEY","").strip()
    config = read_json(NATIVE/'tauri.conf.json')
    config['version']=sv
    config['bundle']['android'].update(versionCode=v['code'],autoIncrementVersionCode=False)
    config.setdefault('plugins',{})['updater']={'pubkey':pub,'requireSignedVersion':True,
        'endpoints':[f'https://github.com/{repo()}/releases/latest/download/latest.json']}
    if variant=='androidpad':
        config.update(identifier='club.daishenghui.wavepilotpad', productName='WavePilot Pad')
    if variant=='android':
        config.update(productName='WavePilot')
    if variant in ('iphone','ipad'):
        config.update(productName='WavePilot')
        config['bundle']['iOS']={'minimumSystemVersion':'15.0','bundleVersion':str(v['code'])}
        if os.getenv('APPLE_DEVELOPMENT_TEAM'):
            config['bundle']['iOS']['developmentTeam']=os.environ['APPLE_DEVELOPMENT_TEAM']
    if variant=='desktop' and not os.getenv('APPLE_SIGNING_IDENTITY'):
        config['bundle']['macOS']={'signingIdentity':'-'}
    write_json(NATIVE/'tauri.conf.json',config)
    for f in ('package.json','package-lock.json'):
        path=ROOT/f
        obj=read_json(path)
        obj['version']=sv
        if f=='package-lock.json':
            obj['packages']['']['version']=sv
        write_json(path,obj)
    for folder,name in [(NATIVE,'wavepilot'),(ROOT/'tests/radio','wavepilot-link-tests')]:
        update_file(folder/'Cargo.toml',r'(?m)^(version = ")[^"]+(")',sv)
        update_file(folder/'Cargo.lock',r'(name = "'+name+r'"\nversion = ")[^"]+(")',sv)
    update_file(ROOT/'ui/index.html',r'(<meta name="app-version" content=")[^"]+(")',label)
    update_file(ROOT/'ui/index.html',r'(<b id="appVersion">)[^<]+(</b>)',label)
    write_json(ROOT/'ui/build-info.json',dict(version=label,packageVersion=sv,repository=repo(),
               variant=variant,generatedAt=datetime.now(timezone.utc).isoformat()))
    sp.run(['node','scripts/prepare-map-config.mjs'],cwd=ROOT,check=True)
    print(f'Configured {variant} {label} for {repo()}')

def package_hashes():
    for package in sorted(OUT.iterdir()):
        if package.name.endswith(('.AppImage','.uab','.zip','.apk','.hap','.ipa','.dmg','.exe','.rpm','.deb','.app.tar.gz')):
            with package.open('rb') as f:
                digest=hashlib.file_digest(f,'sha256').hexdigest()
            (OUT/(package.name+'.sha256')).write_text(digest+'  '+package.name+'\n',encoding='ascii',newline='\n')

def portable(root,label):
    arch=label.split('-')[1]
    filename=f"WavePilot-Windows-Portable-{arch}-{version()['display']}.zip"
    with ZipFile(OUT/filename,'w',ZIP_DEFLATED) as z:
        for f in sorted(root.rglob('*')):
            rel=f.relative_to(root)
            if f.is_file() and (rel.parts[0] in ('Help','Licenses','voice-ai') or
                    len(rel.parts)==1 and (f.name=='wavepilot.exe' or f.suffix.lower()=='.dll')):
                z.write(f,rel.as_posix())
        z.writestr('portable.flag','WavePilot\n')

def check_windows_files(root, label):
    """Check the installed payload. The NSIS bootstrapper itself may be 32-bit."""
    import struct
    machine={'Windows-x86':0x14c,'Windows-x64':0x8664,'Windows-arm64':0xaa64}[label]
    for name in ('wavepilot.exe','vcruntime140.dll','msvcp140.dll'):
        file=root/name
        require(file.is_file(),f'{label}: missing {name} in installation directory')
        with file.open('rb') as f:
            require(f.read(2)==b'MZ',f'Invalid executable {name}')
            f.seek(60)
            offset=int.from_bytes(f.read(4),'little')
            f.seek(offset)
            require(f.read(4)==b'PE\0\0',f'Invalid PE header for {name}')
            arch=struct.unpack('<H',f.read(2))[0]
        # ARM64X runtime images can be loaded on Windows on Arm.
        valid={machine}
        if name.endswith('.dll') and machine==0xaa64:valid.add(0xa64e)
        require(arch in valid,f'{label}: wrong architecture for {name} (0x{arch:04x})')
    for name in ('Help/WavePilot.txt','Licenses/LICENSE.txt','Licenses/NOTICE.md'):
        file=root/name
        require(file.is_file() and file.stat().st_size>0,f'{label}: missing {name}')

def check_windows_installer(installer, label):
    from tempfile import TemporaryDirectory
    # 7-Zip is installed on the Windows GitHub runners. Do not execute the installer.
    tool=shutil.which('7z') or shutil.which('7z',path=str(Path(os.getenv('ProgramFiles','C:/Program Files'))/'7-Zip'))
    require(tool is not None,'Install 7-Zip to verify the NSIS payload')
    with TemporaryDirectory(prefix='wp-installer-') as directory:
        sp.run([tool,'x','-y','-bd','-bso0','-o'+directory,str(installer.resolve())],check=True)
        check_windows_files(Path(directory), label)
        if label=='Windows-x64':
            import voice
            voice.check(Path(directory))
        portable(Path(directory),label)
    print(f'{label}: verified EXE, VC++ runtime DLLs, help and licenses')

def locate_desktop(target,label):
    v=version()
    require(label in DESKTOP.values(),'Unknown package type')
    folder=NATIVE/'target'/target/'release/bundle'
    mac=label.startswith('macOS')
    files=list(folder.glob('dmg/*.dmg' if mac else 'nsis/*-setup.exe'))
    require(len(files)==1,f"Expected one installer, got {files}")
    OUT.mkdir(exist_ok=True)
    stem=f"WavePilot-{label}-{v['display']}"
    shutil.copyfile(files[0],OUT/(stem+files[0].suffix))
    if mac:
        apps=list(folder.glob('macos/*.app'))
        require(len(apps)==1,'Missing .app bundle')
        exe=apps[0]/'Contents/MacOS/wavepilot'
        # -verify_arch consumes all following arguments as architecture names.
        sp.run(['lipo',str(exe),'-verify_arch','arm64','x86_64'],check=True)
        sp.run(['codesign','--verify','--deep','--strict',str(apps[0])],check=True)
        if os.getenv('WP_VERIFY_NOTARIZATION')=='true':
            sp.run(['xcrun','stapler','validate',str(apps[0])],check=True)
            sp.run(['spctl','--assess','--type','execute',str(apps[0])],check=True)
        sp.run(['hdiutil','verify',str(files[0])],check=True)
        if os.getenv('WP_PUBLIC_KEY'):
            sp.run(['tar','-czf',str(OUT/(stem+'.app.tar.gz')),'-C',str(apps[0].parent),apps[0].name],
                   check=True,env=dict(os.environ,COPYFILE_DISABLE='1'))
    else:
        check_windows_installer(files[0], label)

def apple_filename(device,display,adhoc):
    name={'iphone':'iPhone','ipad':'iPad'}[device]
    kind='' if adhoc else '-Unsigned'
    return f'WavePilot-{name}-arm64{kind}-{display}.ipa'

def expected(v,ipad,signed,iphone=False,adhoc=False):
    label=v['display']
    files={k:f"WavePilot-{d}-{label}."+('dmg' if k.startswith('darwin-') else 'exe') for k,d in DESKTOP.items()}
    for flavor in ('Android','AndroidPad'):
        for abi in (*ABIS,'universal'):
            files[flavor.lower()+'-'+abi]=f'WavePilot-{flavor}-{abi}-{label}.apk'
    for device in ('Phone','Pad'):
        files['harmony-'+device.lower()]=f'WavePilot-HarmonyOS-APKCompat-{device}-{label}.apk'
    for device,wanted in [('ipad',ipad),('iphone',iphone)]:
        if wanted:files[device+'-arm64']=apple_filename(device,label,adhoc)
    for arch in ('x86','x64','arm64'):
        files['portable-'+arch]=f'WavePilot-Windows-Portable-{arch}-{label}.zip'
    if os.getenv('INCLUDE_LINUX','true')=='true':
        for arch in ('x86','x64','armv7','arm64'):
            for ext in ('deb','rpm'):
                files[f'linux-{arch}-{ext}']=f'WavePilot-Linux-{arch}-{label}.{ext}'
            if os.getenv('INCLUDE_APPIMAGE','true')=='true':
                files[f'linux-{arch}-appimage']=f'WavePilot-Linux-{arch}-{label}.AppImage'
            if arch in ('x64','arm64') and os.getenv('INCLUDE_LINGLONG','true')=='true':
                files[f'linux-{arch}-uab']=f'WavePilot-Linux-{arch}-{label}.uab'
    inventory=set(files.values())
    if signed:inventory.add(f'WavePilot-macOS-universal-{label}.app.tar.gz')
    return files,inventory

def sign(asset,sv,pub):
    cli=ROOT/'node_modules/.bin/tauri'
    sp.run([str(cli),'signer','sign','--app-version',sv,str(asset)],check=True,cwd=ROOT,
           stdin=sp.DEVNULL,stdout=sp.DEVNULL)
    sig=Path(str(asset)+'.sig').read_text().strip()
    raw=base64.b64decode(sig).decode().splitlines()
    key=base64.b64decode(base64.b64decode(pub).decode().splitlines()[1])
    require(base64.b64decode(raw[1])[2:10]==key[2:10],'Private and public updater keys do not match')
    require(raw[2].endswith('\tversion:'+sv),'Updater signature has no matching version')
    return sig

def assemble():
    v=version()
    pub=os.getenv('WP_PUBLIC_KEY','').strip()
    ipad=os.getenv('INCLUDE_IPAD')=='true'
    iphone=os.getenv('INCLUDE_IPHONE')=='true'
    adhoc=os.getenv('IOS_SIGNED')=='true'
    files,inventory=expected(v,ipad,bool(pub),iphone,adhoc)
    # Developer HAP requires device signing and must stay out of automatic updates.
    if os.getenv('INCLUDE_HARMONY_NEXT')=='true':
        from harmony import verify
        name='WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+v['display']+'.hap'
        verify(OUT/name,v)
        inventory.add(name)
    entries=list(OUT.iterdir())
    require(all(p.is_file() and not p.is_symlink() and 0<p.stat().st_size<2**31 for p in entries),
            'Unexpected empty, oversized or invalid artifact')
    got={p.name for p in entries if not (p.suffix=='.sha256' and p.stem in inventory)}
    require(got==inventory,f'Unexpected files: {got-inventory}, missing: {inventory-got}')
    url=f"https://github.com/{repo()}/releases/download/{v['tag']}/"
    data=dict(schema=1,repository=repo(),displayVersion=v['display'],version=v['version'],
              pub_date=datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
              notes=os.getenv('WP_NOTES','').strip()[:1600] or 'WavePilot '+v['display'],
              platforms={},downloads=files,appleSigning='ad-hoc' if adhoc else 'unsigned')
    if pub:
        sigs={}
        for platform in DESKTOP:
            name=files[platform].replace('.dmg','.app.tar.gz')
            if name not in sigs:sigs[name]=sign(OUT/name,v['version'],pub)
            data['platforms'][platform]={'url':url+name,'signature':sigs[name]}
        # Keep the .app.tar.gz target for earlier clients. The interactive
        # installer is signed separately, under the same updater key.
        installer=files['darwin-aarch64']
        data['macInstaller']={'url':url+installer,'signature':sign(OUT/installer,v['version'],pub)}
    package_hashes()
    data['artifacts']={name:dict(size=(OUT/name).stat().st_size,
                                sha256=(OUT/(name+'.sha256')).read_text('ascii').split()[0])
                       for name in sorted(inventory)}
    write_json(OUT/'latest.json',data)
    with (OUT/'SHA256SUMS.txt').open('w',encoding='utf-8') as f:
        for p in sorted(OUT.iterdir()):
            if p.name=='SHA256SUMS.txt':continue
            with p.open('rb') as fd:
                h=hashlib.sha256()
                for block in iter(lambda:fd.read(1024*1024),b''):h.update(block)
            print(h.hexdigest()+'  '+p.name,file=f)
    print('Ready:',', '.join(sorted(p.name for p in OUT.iterdir())))

def publish():
    v=version()
    require(os.environ.get('PUBLISH')=='true','Release not requested')
    tag=v['tag']
    def gh(*args):
        return sp.check_output(['gh',*args],cwd=ROOT,text=True).strip()
    # Revalidate under the publish lock. Do not replace a tag or make an older build Latest.
    remote=gh('api',f'repos/{repo()}/releases','--paginate','--jq',
              '.[] | select(.prerelease==false) | .tag_name')
    for label in remote.splitlines():
        require(label!=tag,'Tag already has a release or draft')
        try:previous=version_info(label)
        except ValueError:continue
        require(previous['code']<v['code'],'Use a version higher than every prior WavePilot release')
    tags=gh('api',f'repos/{repo()}/git/matching-refs/tags/{tag}','--jq','.[].ref')
    require('refs/tags/'+tag not in tags.splitlines(),'Tag already exists')
    manifest=read_json(OUT/'latest.json')
    require(manifest['version']==v['version'] and manifest['repository']==repo(),'Stale upload manifest')
    page=ROOT/'docs'/'releases'/(v['display']+'.md')
    notes=os.getenv('WP_RELEASE_BODY','').strip().replace('\\n','\n')
    if not notes and page.is_file():notes=page.read_text(encoding='utf-8-sig').strip()
    if not notes:notes=os.getenv('WP_NOTES','').strip()
    option='--notes='+notes if notes else '--generate-notes'
    gh('release','create',tag,'--draft','--target',os.environ['GITHUB_SHA'],'--title','WavePilot '+v['display'],
       option, *[str(p) for p in sorted(OUT.iterdir())])
    assets=json.loads(gh('release','view',tag,'--json','assets'))['assets']
    require({(p.name,p.stat().st_size) for p in OUT.iterdir()}==
            {(x['name'],x['size']) for x in assets if x['state'].lower()=='uploaded'},
            'Draft upload incomplete. Release remains unpublished.')
    gh('release','edit',tag,'--draft=false','--latest')
    print('Published https://github.com/'+repo()+'/releases/tag/'+tag)

if __name__=='__main__':
    commands={'plan':plan,'configure':configure,'hashes':package_hashes,'desktop':locate_desktop,
              'assemble':assemble,'publish':publish}
    commands[sys.argv[1]](*sys.argv[2:])
