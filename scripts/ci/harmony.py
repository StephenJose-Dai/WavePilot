"""Build and inspect the single HarmonyOS NEXT phone/tablet module."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
from zipfile import ZipFile
from release import ROOT, OUT, version_info, require

PROJECT = ROOT/'harmony'
ENTRY = PROJECT/'entry'
RAW = ENTRY/'src/main/resources/rawfile/ui'
APP = PROJECT/'AppScope/app.json5'
DEFAULT = json.loads(APP.read_text())['app']['versionName']
BUNDLE = 'tw.roc.wavepilot'
LIB = 'libs/arm64-v8a/libwavepilot.so'


def read_policy(text):
    match = re.fullmatch(r'window\.WAVEPILOT_MAP_CONFIG = Object\.freeze\((.+)\);', text.strip())
    require(match, 'Malformed map configuration')
    cfg = json.loads(match[1])
    policy = json.loads((ROOT/'map-build.json').read_text())
    require(all(cfg.get(k)==policy[k] for k in ('provider','satellite')), 'Map policy mismatch')
    allowed = {'provider','satellite'}
    if cfg['provider'] != 'tianditu':
        allowed.update(['amapJs','amapServiceKey','amapKey','amapSecurityCode'])
    if cfg['provider'] != 'amap':
        allowed.update(['tdtKey','tdtServiceKey'])
    require(set(cfg)<=allowed, 'Unselected map configuration')
    return cfg


def prepare(version):
    app = json.loads(APP.read_text())
    app['app'].update(versionCode=version['code'], versionName=version['display'])
    APP.write_text(json.dumps(app, indent=2) + '\n')
    if RAW.exists():
        shutil.rmtree(RAW)
    shutil.copytree(ROOT/'ui', RAW, ignore=shutil.ignore_patterns(
        'tray.*', 'map-config.*', 'build-info.json', '*.local.*', '.*'))
    shutil.copyfile(PROJECT/'bridge.js', RAW/'harmony.js')
    # Generate only the selected providers. Never ship the private build inputs.
    config = ROOT/'ui/map-config.local.js'
    if os.environ.get('GITHUB_ACTIONS') == 'true':
        require(config.is_file(), 'Run the selected map configuration step first')
    else:
        subprocess.run(['node', 'scripts/prepare-map-config.mjs', '--harmony'], cwd=ROOT, check=True)
        config = RAW/'map-config.local.js'
    cfg = read_policy(config.read_text())
    if config.parent != RAW:
        shutil.copyfile(config, RAW/config.name)
    if cfg['provider'] != 'tianditu':
        shutil.copyfile(ROOT/'src-tauri/src/amap.html', RAW/'amap.html')
    catalog = json.loads((ROOT/'plugins/sources.json').read_text())
    (RAW/'backup-sources.js').write_text('window.wpBackupSources='+json.dumps(catalog)+';\n')
    path = RAW/'index.html'
    body = path.read_text()
    old = re.search(r'name="app-version" content="([^"]+)"', body).group(1)
    body = body.replace(old, version['display'])
    body = body.replace('<script src="storage.js">', '<script src="backup-sources.js"></script><script src="harmony.js"></script>\n<script src="storage.js">')
    if not any(cfg.get(k) for k in ('amapKey','amapServiceKey','tdtKey')):
        body = re.sub('id="gridView" +aria-pressed="false"', 'id="gridView" hidden aria-pressed="true"', body)
    policy = ("default-src 'self' resource:; script-src 'self' resource:; style-src 'self' resource: 'unsafe-inline'; "
              "img-src 'self' resource: data: blob: https:; connect-src 'self' resource: https:; "
              "worker-src 'self' resource: blob:; frame-src 'self' resource:; object-src 'none'; base-uri 'none'; form-action 'none'")
    path.write_text(body.replace('<head>', '<head>\n  <meta http-equiv="Content-Security-Policy" content="'+policy+'">'))


def verify(hap, version=None):
    with ZipFile(hap) as z:
        names = z.namelist()
        require(len(names) == len(set(names)) and z.testzip() is None, 'Corrupt package')
        require(not any(re.search(r'\.(apk|dex|p12|jks|keystore|key|pem|p7b)$', f, re.I) for f in names),
                'Unexpected Android or private signing material')
        manifest = json.loads(z.read('module.json'))
        app, module = manifest['app'], manifest['module']
        require(app['bundleName'] == BUNDLE and app['compileSdkType'] == 'HarmonyOS', 'Wrong app or SDK')
        if version:
            require(app['versionName'] == version['display'] and app['versionCode'] == version['code'], 'Wrong version')
        require(set(module['deviceTypes']) == {'phone','tablet'} and module['type'] == 'entry', 'Expected phone + tablet')
        required = {'INTERNET','MICROPHONE','LOCATION','APPROXIMATELY_LOCATION','KEEP_BACKGROUND_RUNNING'}
        require({p['name'] for p in module['requestPermissions']} == {'ohos.permission.'+p for p in required}, 'Permission mismatch')
        elf = z.read(LIB)
        require(elf[:6] == b'\x7fELF\x02\x01' and elf[18:20] == b'\xb7\x00' and b'napi_module_register' in elf,
                'Expected arm64 native module')
        require(len(z.read('ets/modules.abc')) > 1000, 'Missing ArkTS bytecode')
        prefix = 'resources/rawfile/ui/'
        html = z.read(prefix+'index.html').decode()
        if version:
            cfg = read_policy(z.read(prefix+'map-config.local.js').decode())
            require((prefix+'amap.html' in names)==(cfg['provider']!='tianditu'), 'Incorrect map frame')
            for resource in ('rx-worklet.js','tracks.js','voice-table.js','voice.js','dmr.js','proxy.js','databases.js','peer-access.js','rig.js','modem.js','registered-places.js','admin-areas.js','localities.js','place-names.js','world-places.js','places.js','reception.js','maps.js','harmony.js','exports.js','vendor/xlsx.full.min.js'):
                require(prefix+resource in names,'Missing '+resource)
            blocks=re.search(r'const gazetteerBlocks=(.+);',z.read(prefix+'place-names.js').decode())
            require(blocks, 'Missing country index')
            for group in set(json.loads(blocks[1]).values()):
                require(prefix+f'gazetteer/{group}.js' in names,'Missing place database')
            require('id="txGps"' not in html and html.count('id="locationBroadcastToggle"')==1,'GPS switch mismatch')
        require('src="harmony.js"' in html and app['versionName'] in html, 'Missing UI bridge or app version')
        for obj in re.findall(r'(?:src|href)="([a-zA-Z0-9_.\-/]+\.(?:js|css|png|webp))"', html):
            require(prefix+obj in names, 'Missing resource '+obj)
        print('Validated', BUNDLE, app['versionName'], 'HarmonyOS', app['compileSdkVersion'], 'arm64 phone/tablet')
        return app


def collect(version):
    hap = ENTRY/'build/default/outputs/default/entry-default-unsigned.hap'
    verify(hap, version)
    OUT.mkdir(exist_ok=True)
    target = OUT/('WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+version['display']+'.hap')
    shutil.copyfile(hap, target)
    target.with_suffix('.hap.sha256').write_text(hashlib.sha256(target.read_bytes()).hexdigest()+'  '+target.name+'\n')
    print(target)


def build():
    for command in [['bash','build-native.sh'],['ohpm','install','--all']]:
        subprocess.run(command, cwd=PROJECT, check=True)
    args = ['assembleHap','--mode','module','-p','product=default','-p','module=entry@default',
            '-p','buildMode=release','--no-daemon']
    # Use the matching, bundled Node and hvigor runtimes without downloading extra plugins.
    tools = Path(os.environ['DEVECO_SDK_HOME']).resolve().parent
    engine = tools/'hvigor/hvigor/bin/hvigor.js'
    if not engine.is_file():
        subprocess.run(['hvigorw',*args], cwd=PROJECT, check=True)
        return
    libs = PROJECT/'node_modules/@ohos'
    libs.mkdir(exist_ok=True, parents=True)
    for name in ('hvigor','hvigor-ohos-plugin'):
        link = libs/name
        target = tools/'hvigor'/name
        if not link.exists():
            link.symlink_to(target, target_is_directory=True)
        require(link.resolve()==target.resolve(), 'Remove stale hvigor symlink at '+str(link))
    env = os.environ.copy()
    env['NODE_PATH'] = str(libs.parent)
    env['PATH'] = str(tools/'tool/node/bin') + os.pathsep + env['PATH']
    sdk = tools/'sdk/default'
    env['LD_LIBRARY_PATH'] = os.pathsep.join([str(sdk/'openharmony/previewer/common/bin'),
        str(sdk/'hms/toolchains/lib'), env.get('LD_LIBRARY_PATH','')]).rstrip(os.pathsep)
    subprocess.run([tools/'tool/node/bin/node',engine,*args],env=env,cwd=PROJECT,check=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['prepare','collect','build','verify'])
    parser.add_argument('--version', default=os.environ.get('WP_VERSION') or DEFAULT)
    parser.add_argument('--file', type=Path)
    args = parser.parse_args()
    if args.action == 'verify':
        verify(args.file)
    else:
        v = version_info(args.version)
        if args.action in ('prepare','build'):
            prepare(v)
        if args.action == 'build':
            build()
        if args.action in ('collect','build'):
            collect(v)
