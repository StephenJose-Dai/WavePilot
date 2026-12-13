"""Repackage the verified Debian payload, keeping exactly the same WavePilot executable."""
from pathlib import Path
import hashlib
import os
import json
import shutil
import subprocess as sp
import sys
import tempfile
import release

CPUS = {'x64': ('x86_64',62), 'x86': ('i686',3), 'armv7': ('armhf',40), 'arm64': ('aarch64',183)}
APP = 'tw.roc.wavepilot'
PROJECT = Path('ll-project')
OUT = Path('out')

def check_elf(path, cpu, runtime=False):
    with path.open('rb') as f:
        header = f.read(20)
    if (len(header)!=20 or header[:4]!=b'\x7fELF' or header[5]!=1 or
        int.from_bytes(header[18:20],'little')!=CPUS[cpu][1] or
        runtime and header[8:11]!=b'AI\x02'):
        raise ValueError(f'Invalid {cpu} executable: {path}')

def extract(deb, cpu, target):
    sp.run(['dpkg-deb','-x',deb,target],check=True)
    check_elf(target/'usr/bin/wavepilot',cpu)
    return target/'usr'

def fetch_runtime(cpu, folder):
    def fetch(url,path):
        sp.run(['curl','--retry','4','--max-time','120','-fsSL','--proto','=https',
                '--proto-redir','=https',url,'-o',path],check=True)
    name='runtime-'+CPUS[cpu][0]
    url='https://github.com/AppImage/type2-runtime/releases/download/continuous/'+name
    rt=folder/name
    fetch(url,rt)
    digest='sha256:'+hashlib.sha256(rt.read_bytes()).hexdigest()
    # No API call needed for the known runtime release.
    pinned={
        "runtime-aarch64": "sha256:9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900",
        "runtime-armhf": "sha256:acc940e0b091453490861ca7341135c7cbe6182d4aa7336c67fa5f51b0e77fcc",
        "runtime-i686": "sha256:a41afa671f6fcac781bc25f87e55104315ff0f2472d2cb610a1915db0d786b36",
        "runtime-x86_64": "sha256:617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46"
}
    if digest!=pinned[name]:
        token=os.getenv('GH_TOKEN')
        from urllib.request import Request, urlopen
        request=Request('https://api.github.com/repos/AppImage/type2-runtime/releases/tags/continuous',
                        headers={'Authorization':'Bearer '+token} if token else {})
        with urlopen(request,timeout=45) as response:
            raw=response.read(2**20)
        asset=next(a for a in json.loads(raw)['assets'] if a['name']==name)
        if asset['browser_download_url']!=url or digest!=asset['digest']:
            raise ValueError('Runtime SHA-256 mismatch')
    check_elf(rt,cpu,True)
    return rt

def appdir(deb,cpu,folder):
    root=folder/'WavePilot.AppDir'
    usr=extract(deb,cpu,root)
    (usr/'bin/wavepilot.appimage').touch()
    desktop=usr/'share/applications/wavepilot.desktop'
    desktop.write_text(desktop.read_text().replace('Exec=/usr/bin/wavepilot','Exec=wavepilot'))
    shutil.copyfile(desktop,root/'wavepilot.desktop')
    shutil.copyfile(usr/'share/icons/hicolor/256x256/apps/wavepilot.png',root/'wavepilot.png')
    (root/'.DirIcon').symlink_to('wavepilot.png')
    (root/'AppRun').write_text("""#!/bin/sh
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
export PATH="$here/usr/bin:$PATH"
export XDG_DATA_DIRS="$here/usr/share:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}"
exec "$here/usr/bin/wavepilot" "$@"
""")
    (root/'AppRun').chmod(0o755)
    return root

def appimage(cpu,stem):
    with tempfile.TemporaryDirectory() as tmp:
        folder=Path(tmp)
        root=appdir(OUT/(stem+'.deb'),cpu,folder)
        sp.run(['desktop-file-validate',root/'wavepilot.desktop'],check=True)
        rt=fetch_runtime(cpu,folder)
        fs=folder/'root.squashfs'
        sp.run(['mksquashfs',root,fs,'-comp','zstd','-all-root','-noappend','-no-progress'],check=True)
        target=OUT/(stem+'.AppImage')
        with target.open('wb') as output:
            for path in (rt,fs):
                with path.open('rb') as f:
                    shutil.copyfileobj(f,output)
        target.chmod(0o755)
        check_elf(target,cpu,True)
        check=folder/'check'
        sp.run(['unsquashfs','-offset',str(rt.stat().st_size),'-d',check,target],check=True)
        for file in ('AppRun','usr/bin/wavepilot','wavepilot.desktop','wavepilot.png','usr/bin/wavepilot.appimage'):
            if (check/file).read_bytes()!=(root/file).read_bytes():
                raise ValueError('AppImage verification failed: '+file)
        if cpu=='x64':
            sp.run([target.resolve(),'--appimage-extract','AppRun'],cwd=folder,check=True,timeout=30)
            if (folder/'squashfs-root/AppRun').read_bytes()!=(root/'AppRun').read_bytes():
                raise ValueError('Runtime could not extract AppRun')

def prepare(cpu,stem):
    deb=Path('input')/(stem+'.deb')
    digest=deb.with_suffix('.deb.sha256').read_text().split()[0]
    if hashlib.sha256(deb.read_bytes()).hexdigest()!=digest:
        raise ValueError('Debian payload SHA-256 mismatch')
    PROJECT.mkdir()
    usr=extract(deb,cpu,PROJECT/'payload')
    (usr/'bin/wavepilot.uab').touch()
    desktop=usr/'share/applications/wavepilot.desktop'
    text=desktop.read_text().replace('Exec=/usr/bin/wavepilot',f'Exec=/opt/apps/{APP}/files/bin/wavepilot').replace('Icon=wavepilot','Icon='+APP)
    desktop.rename(desktop.with_name(APP+'.desktop')).write_text(text)
    for icon in (usr/'share/icons').rglob('wavepilot.png'):
        icon.rename(icon.with_name(APP+'.png'))
    template=Path('scripts/ci/linglong.yaml.in').read_text()
    (PROJECT/'linglong.yaml').write_text(template.replace('@VERSION@',release.version()['version']+'.0'))

def collect(cpu,stem):
    (package,)=PROJECT.glob('*.uab')
    if package.is_symlink() or package.stat().st_size < (PROJECT/'payload/usr/bin/wavepilot').stat().st_size//10:
        raise ValueError('Invalid UAB output')
    with package.open('rb') as f:
        if f.read(4)==b'\x7fELF':
            check_elf(package,cpu)
    OUT.mkdir(exist_ok=True)
    shutil.copyfile(package,OUT/(stem+'.uab'))

if __name__=='__main__':
    action,cpu=sys.argv[1:]
    if cpu not in CPUS or (action!='appimage' and cpu not in ('x64','arm64')):
        raise ValueError('Unsupported CPU')
    stem=f"WavePilot-Linux-{cpu}-{release.version()['display']}"
    {'prepare':prepare,'collect':collect,'appimage':appimage}[action](cpu,stem)
