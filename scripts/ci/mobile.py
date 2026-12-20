"""Prepare fresh Tauri mobile projects and validate the actual package payloads."""
import base64
from datetime import datetime, timezone, timedelta
import os
from pathlib import Path
import plistlib
import re
import secrets
import shutil
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from release import ROOT, NATIVE, OUT, ABIS, require, version, read_json, apple_filename

ANDROID = NATIVE/'gen/android'
APPLE = NATIVE/'gen/apple'

def android_init():
    manifest=ANDROID/'app/src/main/AndroidManifest.xml'
    xml=manifest.read_text()
    permissions=('FOREGROUND_SERVICE','FOREGROUND_SERVICE_MEDIA_PLAYBACK','WAKE_LOCK','POST_NOTIFICATIONS','ACCESS_FINE_LOCATION','ACCESS_COARSE_LOCATION','RECORD_AUDIO',
                 'MODIFY_AUDIO_SETTINGS','ACCESS_NETWORK_STATE','REQUEST_INSTALL_PACKAGES')
    lines=[f'    <uses-permission android:name="android.permission.{p}" />' for p in permissions
           if 'android.permission.'+p+'"' not in xml]
    require('<application' in xml, 'Missing Android application')
    xml=xml.replace('<application','\n'.join(lines)+'\n    <application',1)
    # Restored data cannot be opened without this installation's Android Keystore key.
    xml=re.sub(r'\s+android:allowBackup="[^"]+"','',xml)
    xml=xml.replace('<application','<application android:allowBackup="false"',1)
    if '.wavepilot.update"' not in xml:
        provider = """    <provider android:name=".WavePilotUpdateProvider"
            android:authorities="${applicationId}.wavepilot.update"
            android:exported="false" android:grantUriPermissions="true">
            <meta-data android:name="android.support.FILE_PROVIDER_PATHS"
                android:resource="@xml/wavepilot_update" />
        </provider>
    """
        require('</application>' in xml, 'No Android application closing tag')
        xml=xml.replace('</application>',provider+'</application>',1)
    if '.WavePilotRadioService' not in xml:
        xml=xml.replace('</application>', '''<service android:name=".WavePilotRadioService" android:exported="false"
            android:foregroundServiceType="mediaPlayback" android:stopWithTask="true" />
    </application>''',1)
    manifest.write_text(xml)
    update_paths=manifest.parent/'res/xml/wavepilot_update.xml'
    update_paths.parent.mkdir(parents=True,exist_ok=True)
    update_paths.write_text('<paths><cache-path name="updates" path="WavePilotUpdates/" /></paths>')
    strings=manifest.parent/'res/values/strings.xml'
    labels,count=re.subn(r'(<string name="(?:app_name|main_activity_title)">).*?(</string>)',
                         r'\g<1>频航WavePilot\g<2>',strings.read_text(encoding='utf8'))
    require(count==2,'Android launcher labels changed')
    strings.write_text(labels,encoding='utf8')
    activities=list((manifest.parent/'java').rglob('MainActivity.kt'))
    require(len(activities)==1,'Expected one Android launcher')
    activity=activities[0]
    source=activity.read_text()
    anchor='class MainActivity : TauriActivity() {'
    require(anchor in source,'Unexpected Android entry point')
    if 'private val askAudio' not in source:
        methods=Path(__file__).with_name('access.kt.inc').read_text()
        activity.write_text(source.replace(anchor,anchor+'\n'+methods)+
                            '\nclass WavePilotUpdateProvider : androidx.core.content.FileProvider()\n'+
                            Path(__file__).with_name('radio-service.kt.inc').read_text())

    gradle=ANDROID/'app/build.gradle.kts'
    build=gradle.read_text()
    match=re.search(r'compileSdk\s*=\s*(\d+)',build)
    require(match and match[1]=='37','Inspect new Tauri SDK requirements before upgrading CLI')
    require('minSdk = 24' in build,'Android 7.0 minimum changed')
    # Make the NDK picked by Gradle match the one used by cargo.
    build=re.sub(r'(?m)^\s*ndkVersion = "[^"]+"\n','\n',build)
    build=build.replace('android {\n','android {\n    ndkVersion = "28.2.13676358"\n',1)
    gradle.write_text(build)
    (ANDROID/'gradlew').chmod(0o755)

def apk_abis(path):
    with ZipFile(path) as z:
        return {m[1] for name in z.namelist() if (m:=re.fullmatch(r'lib/([^/]+)/libwavepilot_lib\.so',name))}

def android_sign(variant):
    require(variant in ('android','androidpad'),'Invalid Android variant')
    label='AndroidPad' if variant=='androidpad' else 'Android'
    v=version()
    OUT.mkdir(exist_ok=True)
    app_id=read_json(NATIVE/'tauri.conf.json')['identifier']
    tools=Path(os.environ['ANDROID_HOME'])/'build-tools/37.0.0'
    choices={}
    for apk in (ANDROID/'app/build/outputs/apk').rglob('*.apk'):
        if 'release' not in apk.name.lower():continue
        abis=apk_abis(apk)
        require(abis and abis<=set(ABIS),f"Unexpected native libraries in {apk.name}")
        name='universal' if abis==set(ABIS) else next(iter(abis)) if len(abis)==1 else ''
        require(name and name not in choices,f'Unexpected duplicate or incomplete APK {apk.name}')
        choices[name]=apk
    require(set(choices)==set(ABIS)|{'universal'},f'Not all five APKs present: {list(choices)}')
    with TemporaryDirectory() as tmp:
        store=Path(tmp)/'sign.jks'
        key=os.getenv('ANDROID_KEYSTORE_BASE64','').strip()
        if key:
            store.write_bytes(base64.b64decode(key,validate=True))
            alias=os.environ['ANDROID_KEY_ALIAS']
            require(alias and os.getenv('ANDROID_STORE_PASSWORD') and os.getenv('ANDROID_KEY_PASSWORD'),
                    'Android signing secrets incomplete')
        else:
            require(os.environ.get('PUBLISH')=='false','Missing permanent Android signing key')
            print('::warning::Testing only. Temporary APK key cannot update an earlier installation.')
            alias='wavepilot-test'
            os.environ['ANDROID_STORE_PASSWORD']=os.environ['ANDROID_KEY_PASSWORD']=secrets.token_hex(18)
            sp.run(['keytool','-genkeypair','-keyalg','RSA','-keysize','3072','-validity','30',
                    '-alias',alias,'-keystore',str(store),'-storepass:env','ANDROID_STORE_PASSWORD',
                    '-keypass:env','ANDROID_KEY_PASSWORD','-dname','CN=WavePilot Testing'],check=True)
        for abi,apk in choices.items():
            dest=OUT/f"WavePilot-{label}-{abi}-{v['display']}.apk"
            aligned=Path(tmp)/(abi+'.apk')
            sp.run([tools/'zipalign','-P','16','-f','4',apk,aligned],check=True)
            sp.run([tools/'apksigner','sign','--ks',store,'--ks-key-alias',alias,
                    '--ks-pass','env:ANDROID_STORE_PASSWORD','--key-pass','env:ANDROID_KEY_PASSWORD',
                    '--v4-signing-enabled','false','--out',dest,aligned],check=True)
            sp.run([tools/'apksigner','verify','--verbose',dest],check=True)
            info=sp.check_output([tools/'aapt','dump','badging',dest],text=True)
            require(f"name='{app_id}'" in info and f"versionCode='{v['code']}'" in info and
                    f"versionName='{v['version']}'" in info and "sdkVersion:'24'" in info,
                    'Built APK package name, SDK or version mismatch')
            require(apk_abis(dest)==apk_abis(apk),'ABI changed during signing')
            require("application-label:'频航WavePilot'" in info,'Wrong Android launcher label')
            if abi=='universal':
                device='Pad' if variant=='androidpad' else 'Phone'
                shutil.copyfile(dest,OUT/f"WavePilot-HarmonyOS-APKCompat-{device}-{v['display']}.apk")

def link_avfoundation(text):
    # Rust builds a static archive. The application target must link the framework.
    def config(m):
        body=m[0]
        if 'PRODUCT_BUNDLE_IDENTIFIER =' not in body or 'AVFoundation' in body:
            return body
        existing=r'(?m)^([ \t]*OTHER_LDFLAGS\s*=\s*)'
        if re.search(existing,body):
            if re.search(existing+r'\(',body):
                return re.sub(existing+r'\(',r'\1("-framework", "AVFoundation", ',body,count=1)
            return re.sub(existing+r'([^;]+);',r'\1(\2, "-framework", "AVFoundation");',body,count=1)
        return body.replace('PRODUCT_BUNDLE_IDENTIFIER =',
            'OTHER_LDFLAGS = ("$(inherited)", "-framework", "AVFoundation");\n\t\t\t\tPRODUCT_BUNDLE_IDENTIFIER =',1)
    pattern=r'(?ms)^\s*buildSettings = \{.*?^\s*\};'
    result=re.sub(pattern,config,text)
    targets=[x for x in re.findall(pattern,result) if 'PRODUCT_BUNDLE_IDENTIFIER =' in x]
    require(targets and all('AVFoundation' in x for x in targets),'AVFoundation missing from iOS target')
    return result

def apple_init(device):
    family={'iphone':1,'ipad':2}[device]
    projects=list(APPLE.glob('*.xcodeproj/project.pbxproj'))
    require(len(projects)==1,'Expected one Xcode project')
    project=projects[0]
    text=project.read_text()
    text=re.sub(r'(?m)^\s*TARGETED_DEVICE_FAMILY = [^;]+;\s*$','',text)
    text,n=re.subn(r'(?m)^([ \t]*)PRODUCT_BUNDLE_IDENTIFIER = ',rf'\1TARGETED_DEVICE_FAMILY = {family};\n\1PRODUCT_BUNDLE_IDENTIFIER = ',text)
    require(n>0,'No Apple device target found')
    project.write_text(link_avfoundation(text))
    infos=list(APPLE.glob('*_iOS/Info.plist'))
    require(len(infos)==1,'No generated iOS plist')
    info=plistlib.loads(infos[0].read_bytes())
    info.update(UIBackgroundModes=["audio"],UIFileSharingEnabled=True,LSSupportsOpeningDocumentsInPlace=True,
        CFBundleDisplayName='频航WavePilot',NSMicrophoneUsageDescription='仅点击开始发射时采集电台语音。',
        NSLocationWhenInUseUsageDescription='用于显示本机电台位置、距离与当地天气。',
        NSLocalNetworkUsageDescription='用于连接用户配置的局域网电台节点。')
    infos[0].write_bytes(plistlib.dumps(info))

def check_adhoc(profile, identifier, team='', now=None):
    """Reject personal-development, expired, enterprise or unrelated profiles."""
    now = now or datetime.now(timezone.utc)
    entitlements = profile.get('Entitlements', {})
    require(profile.get('ProvisionedDevices') and not profile.get('ProvisionsAllDevices')
            and entitlements.get('get-task-allow') is False,
            'Use an Ad Hoc distribution profile with registered devices')
    require(not team or team in profile.get('TeamIdentifier', []), 'Apple team mismatch')
    ids = {prefix+'.'+identifier for prefix in profile.get('ApplicationIdentifierPrefix', [])}
    require(entitlements.get('application-identifier') in ids, 'Provisioning profile does not match this app')
    expiration = profile.get('ExpirationDate')
    require(isinstance(expiration, datetime), 'Missing provisioning profile expiration')
    if expiration.tzinfo is None:
        expiration = expiration.replace(tzinfo=timezone.utc)
    require(expiration > now, 'Expired Ad Hoc profile. Renew and rebuild the IPA.')
    return expiration


def inspect_adhoc(app, identifier):
    sp.run(['codesign','--verify','--deep','--strict',str(app)],check=True)
    profile=plistlib.loads(sp.check_output(['security','cms','-D','-i',app/'embedded.mobileprovision']))
    expiration=check_adhoc(profile, identifier, os.getenv('APPLE_DEVELOPMENT_TEAM',''))
    with TemporaryDirectory() as tmp:
        prefix=Path(tmp)/'signing'
        sp.run(['codesign','-d','--extract-certificates',str(prefix),str(app)],check=True)
        cert=Path(str(prefix)+'0').read_bytes()
        require(cert in profile.get('DeveloperCertificates', []),'Distribution certificate not in profile')
        end=sp.check_output(['openssl','x509','-inform','der','-noout','-enddate'], input=cert).decode().strip()
        cert_end=datetime.strptime(end.split('=',1)[1],'%b %d %H:%M:%S %Y GMT').replace(tzinfo=timezone.utc)
        expiration=min(expiration,cert_end)
        require(expiration>datetime.now(timezone.utc),'Expired distribution certificate')
    return profile, expiration


def apple_collect(device):
    signed=os.environ.get('IOS_SIGNED')=='true'
    family={'iphone':1,'ipad':2}[device]
    paths=list((APPLE/'build').rglob('*.ipa'))
    require(len(paths)==1,f'Expected one IPA, got {paths}')
    with ZipFile(paths[0]) as z:
        files=z.namelist()
        path=next(f for f in files if re.fullmatch('Payload/[^/]+[.]app/Info.plist',f))
        info=plistlib.loads(z.read(path))
        require(info.get('UIDeviceFamily')==[family],f'Unexpected device family for {device}')
        require(info['CFBundleIdentifier']==read_json(NATIVE/'tauri.conf.json')['identifier'],'Wrong iOS identifier')
        require(info['CFBundleShortVersionString']==version()['version'],'Wrong iOS app version')
        require('NSLocationWhenInUseUsageDescription' in info and 'NSMicrophoneUsageDescription' in info,'iOS permissions missing')
        prefix=path.removesuffix('Info.plist')
        require(prefix+info['CFBundleExecutable'] in files,'No IPA executable')
        if not signed:
            require(not any(n.endswith('embedded.mobileprovision') for n in files),'Unexpected embedded device profile')
        if signed:
            require(prefix+'_CodeSignature/CodeResources' in files,'IPA is not signed')
            with TemporaryDirectory() as tmp:
                sp.run(['/usr/bin/ditto','-x','-k',paths[0],tmp],check=True)
                app=Path(tmp)/prefix
                _,expires=inspect_adhoc(app, info['CFBundleIdentifier'])
                message=f"{device} Ad Hoc · 请在 {expires:%Y-%m-%d %H:%M UTC} 之前更新证书或描述文件并重新分发"
                print(message)
                if expires-datetime.now(timezone.utc)<timedelta(days=30):
                    print('::warning::'+message)
                if os.getenv('GITHUB_STEP_SUMMARY'):
                    with open(os.environ['GITHUB_STEP_SUMMARY'],'a',encoding='utf-8') as summary:
                        print(message,file=summary)
    OUT.mkdir(exist_ok=True)
    shutil.copyfile(paths[0],OUT/apple_filename(device,version()['display'],signed))

if __name__=='__main__':
    {'android-init':android_init,'android-sign':android_sign,
     'apple-init':apple_init,'apple-collect':apple_collect}[sys.argv[1]](*sys.argv[2:])
