"""Offline tests. Mock GitHub and use temporary test files only."""
from pathlib import Path
import os, sys, unittest, json, hashlib, plistlib
from unittest.mock import patch
from tempfile import TemporaryDirectory
from zipfile import ZipFile

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts/ci'))
import release as r
import mobile

class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp=TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp=Path(tmp.name)
        self.out=self.tmp/'out'
        self.out.mkdir()
        for p in [patch.object(r,'OUT',self.out),patch.dict(os.environ,{
            'WP_VERSION':'26.12.13.0105','PUBLISH':'true','WP_PUBLIC_KEY':'','INCLUDE_IPAD':'true',
            'GITHUB_SHA':'a'*40,'GITHUB_REPOSITORY':'example/WavePilot','GITHUB_OUTPUT':str(self.tmp/'output')
        },clear=True)]:
            p.start()
            self.addCleanup(p.stop)
    def test_linglong_dependencies(self):
        # The old 25.2.0 binary was available without its develop module.
        # buildext would then log missing apt, continue and fail during ldd.
        ci=Path(__file__).resolve().parents[1]/'scripts/ci'
        manifest=(ci/'linglong.yaml.in').read_text()
        self.assertIn('base: org.deepin.base/25.2.2',manifest)
        depends=manifest.split('    depends:',1)[1].split('build: |',1)[0]
        for package in ('libwebkit2gtk-4.1-0','libjavascriptcoregtk-4.1-0','libsoup-3.0-0','libasound2-dev'):
            self.assertIn('      - '+package,depends.splitlines())
        self.assertIn('command -v apt',manifest)
        self.assertNotIn('--skip-check',(ci/'linglong-build.sh').read_text())

    def test_portable(self):
        (self.tmp/'wavepilot.exe').write_bytes(b'app')
        (self.tmp/'uninstall.exe').write_bytes(b'nsis')
        r.portable(self.tmp,'Windows-x64')
        with ZipFile(next(self.out.glob('*.zip'))) as z:
            self.assertEqual(set(z.namelist()),{'portable.flag','wavepilot.exe'})
        r.package_hashes()
        self.assertTrue(next(self.out.glob('*.zip.sha256')).is_file())
        self.assertFalse(any('Source' in f for f in r.expected(r.version(),False,False)[1]))
    def test_windows_installer_payload(self):
        import struct
        for name in ('Help/WavePilot.txt','Licenses/LICENSE.txt','Licenses/NOTICE.md'):
            path=self.tmp/name
            path.parent.mkdir(exist_ok=True)
            path.write_text('fixture')
        def pe(arch):
            return b'MZ'+bytes(58)+struct.pack('<I',64)+b'PE\0\0'+struct.pack('<H',arch)
        for label,arch in [('Windows-x86',0x14c),('Windows-x64',0x8664),('Windows-arm64',0xaa64)]:
            for name in ('wavepilot.exe','vcruntime140.dll','msvcp140.dll'):
                (self.tmp/name).write_bytes(pe(arch))
            r.check_windows_files(self.tmp,label)
            dll=self.tmp/'vcruntime140.dll'
            dll.write_bytes(pe(0x14c if arch!=0x14c else 0x8664))
            with self.assertRaisesRegex(ValueError,'wrong architecture'):r.check_windows_files(self.tmp,label)
            dll.unlink()
            with self.assertRaisesRegex(ValueError,'missing vcruntime140'):r.check_windows_files(self.tmp,label)
        dll.write_bytes(pe(0xa64e))
        r.check_windows_files(self.tmp,'Windows-arm64')
        (self.tmp/'Help/WavePilot.txt').unlink()
        with self.assertRaisesRegex(ValueError,'missing Help'):r.check_windows_files(self.tmp,'Windows-arm64')

    def test_windows_runtime_config(self):
        config=json.loads((r.NATIVE/'tauri.windows.conf.json').read_text(encoding='utf-8'))
        self.assertFalse(config['build']['windows']['staticVCRuntime'])
        self.assertTrue(config['bundle']['windows']['bundleVCRuntime'])
        for source in config['bundle']['resources']:
            self.assertTrue((r.NATIVE/source).is_file())

    def test_versions(self):
        self.assertEqual(r.version_info("V26.12.13.0105")['version'],'26.1213.105')
        for low,high in [('26.12.31.2359','27.01.01.0000'),('1.9.9999','1.10.0'),('1.1999.9999','2.0.0')]:
            self.assertLess(r.version_info(low)['code'],r.version_info(high)['code'])
        for bad in ['','26.02.29.0105','26.12.12.2561','1.2.3+abc','./tag','0.0.0','100.1.1','01.2.3','1.2000.3','1.2.3\nX=true']:
            with self.assertRaises(ValueError):r.version_info(bad)
    def test_plan(self):
        with self.assertRaises(ValueError):r.plan()
        os.environ.update(INPUT_VERSION='1.0.0')
        with self.assertRaisesRegex(ValueError,'Android'):r.plan()
        os.environ['HAS_ANDROID']='true'
        os.environ.update(INCLUDE_IPHONE='true',IOS_SIGNED='true')
        with self.assertRaisesRegex(ValueError,'Ad Hoc'):r.plan()
        os.environ.update(IOS_SIGNED='false')
        r.plan()
        self.assertIn('apple_devices=["iphone","ipad"]',(self.tmp/'output').read_text())
        os.environ.update(INCLUDE_IPHONE='false',INCLUDE_IPAD='false')
        r.plan()
        self.assertIn('tag=v1.0.0',(self.tmp/'output').read_text())
        os.environ.update(PUBLISH='false',INPUT_VERSION='')
        r.plan()
    def test_apks(self):
        for abis in [(abi,) for abi in r.ABIS]+[r.ABIS]:
            a=self.tmp/'test.apk'
            with ZipFile(a,'w') as z:
                for abi in abis:z.writestr(f'lib/{abi}/libwavepilot_lib.so',b'example')
                z.writestr('lib/other/libother.so',b'other')
            self.assertEqual(mobile.apk_abis(a),set(abis))
    def fill(self):
        files,inventory=r.expected(r.version(),True,False)
        self.assertEqual(len(set(files.values())),34)
        for name in inventory:(self.out/name).write_bytes(name.encode())
    def test_formats(self):
        for linux in (False,True):
            for app in (False,True):
                for ll in (False,True):
                    with patch.dict(os.environ,INCLUDE_LINUX=str(linux).lower(),INCLUDE_APPIMAGE=str(app).lower(),INCLUDE_LINGLONG=str(ll).lower()):
                        files,items=r.expected(r.version(),False,False)
                        self.assertEqual(len(items),19+linux*(8+4*app+2*ll))
                        self.assertNotIn('linux-armv7-uab',files)
    def test_distribution(self):
        files,inventory=r.expected(r.version(),False,True)
        self.assertEqual(len(inventory),34)
        self.assertNotIn('ipad-arm64',files)
        self.assertEqual(files['darwin-x86_64'],files['darwin-aarch64'])
        self.assertNotEqual(files['android-x86'],files['androidpad-x86'])
        self.fill()
        r.assemble()
        data=r.read_json(self.out/'latest.json')
        self.assertEqual(data['version'],'26.1213.105')
        self.assertEqual(data['platforms'],{})
        for line in (self.out/'SHA256SUMS.txt').read_text().splitlines():
            h,name=line.split('  ')
            self.assertEqual(h,hashlib.sha256((self.out/name).read_bytes()).hexdigest())
    def test_missing_or_unsigned(self):
        self.fill()
        next(self.out.glob('*.ipa')).rename(self.out/'UNSIGNED-TEST-ONLY.ipa')
        with self.assertRaises(ValueError):r.assemble()
    def test_apple_inventory(self):
        for ipad,iphone in [(True,False),(False,True),(True,True),(False,False)]:
            for adhoc in [False,True]:
                files,inventory=r.expected(r.version(),ipad,False,iphone,adhoc)
                self.assertEqual(len(inventory),33+ipad+iphone)
                for key,enabled in [('iphone',iphone),('ipad',ipad)]:
                    self.assertEqual(key+'-arm64' in files,enabled)
                    if enabled:self.assertEqual('Unsigned' in files[key+'-arm64'],not adhoc)
    def test_apple_linker_flags(self):
        project='buildSettings = {\n PRODUCT_NAME = Test;\n};\n'
        for flags in ('','"$(inherited)"','(\n "$(inherited)", "-lc++",\n )'):
            extra=f' OTHER_LDFLAGS = {flags};\n' if flags else ''
            project+='buildSettings = {\n PRODUCT_BUNDLE_IDENTIFIER = test;\n'+extra+'};\n'
        linked=mobile.link_avfoundation(project)
        self.assertEqual(linked.count('AVFoundation'),3)
        self.assertEqual(linked.count('$(inherited)'),3)
        self.assertIn('"-lc++"',linked)
        self.assertEqual(mobile.link_avfoundation(linked),linked)
        with self.assertRaises(ValueError):
            mobile.link_avfoundation('buildSettings = {\n};')
    def test_adhoc_profile(self):
        from datetime import datetime, timezone, timedelta
        now=datetime(2026,12,18,tzinfo=timezone.utc)
        profile=dict(ProvisionedDevices=['test'],TeamIdentifier=['TEAM'],ApplicationIdentifierPrefix=['PREFIX'],
                     ExpirationDate=datetime(2027,1,1),
                     Entitlements={'application-identifier':'PREFIX.app.test','get-task-allow':False})
        self.assertGreater(mobile.check_adhoc(profile,'app.test','TEAM',now),now)
        for change in [dict(ProvisionedDevices=[]),dict(TeamIdentifier=['OTHER']),dict(ProvisionsAllDevices=True),
                       dict(ExpirationDate=now-timedelta(days=1)),dict(Entitlements={'get-task-allow':True}),
                       dict(ApplicationIdentifierPrefix=['OTHER'])]:
            with self.assertRaises(ValueError):
                mobile.check_adhoc({**profile,**change},'app.test','TEAM',now)

    def test_collect_ipa(self):
        app=self.tmp/'apple'
        (app/'build').mkdir(parents=True)
        pb=app/'wavepilot.xcodeproj/project.pbxproj'
        pb.parent.mkdir()
        info=app/'wavepilot_iOS/Info.plist'
        info.parent.mkdir()
        with patch.object(mobile,'APPLE',app),patch.object(mobile,'OUT',self.out):
            for key,num in [('iphone',1),('ipad',2)]:
                pb.write_text(' buildSettings = {\n TARGETED_DEVICE_FAMILY = "1,2";\n PRODUCT_BUNDLE_IDENTIFIER = example;\n };\n')
                info.write_bytes(plistlib.dumps({}))
                mobile.apple_init(key)
                self.assertIn(f'TARGETED_DEVICE_FAMILY = {num};',pb.read_text())
                self.assertIn('"-framework", "AVFoundation"',pb.read_text())
                meta=plistlib.loads(info.read_bytes())
                self.assertEqual(meta['CFBundleDisplayName'],'频航WavePilot')
                meta.update(UIDeviceFamily=[num],CFBundleIdentifier=r.read_json(r.NATIVE/'tauri.conf.json')['identifier'],
                            CFBundleShortVersionString=r.version()['version'],CFBundleExecutable='WavePilot')
                with ZipFile(app/'build/test.ipa','w') as z:
                    z.writestr('Payload/WavePilot.app/Info.plist',plistlib.dumps(meta))
                    z.writestr('Payload/WavePilot.app/WavePilot',b'test')
                mobile.apple_collect(key)
                self.assertTrue((self.out/r.apple_filename(key,r.version()['display'],False)).exists())
                with self.assertRaisesRegex(ValueError,'device family'):
                    mobile.apple_collect('ipad' if num==1 else 'iphone')
                with patch.dict(os.environ,{'IOS_SIGNED':'true'}):
                    with self.assertRaisesRegex(ValueError,'not signed'):mobile.apple_collect(key)
    def test_publish(self):
        self.fill()
        r.assemble()
        calls=[]
        def gh(cmd,**kwargs):
            calls.append(cmd)
            if cmd[1:3]==['release','view']:
                return json.dumps({'assets':[dict(name=p.name,size=p.stat().st_size,state='uploaded') for p in self.out.iterdir()]})
            return 'v26.12.12.2231' if cmd[1]=='api' else ''
        with patch.object(r.sp,'check_output',side_effect=gh):r.publish()
        self.assertTrue('--draft' in calls[-3] and os.environ['GITHUB_SHA'] in calls[-3])
        self.assertTrue('--draft=false' in calls[-1] and '--latest' in calls[-1])
        self.assertIn('--generate-notes',calls[-3])
        with patch.dict(os.environ,{'WP_RELEASE_BODY':r'## 本次更新\n- 改进托盘'}),patch.object(r.sp,'check_output',side_effect=gh):r.publish()
        self.assertIn('--notes=## 本次更新\n- 改进托盘',calls[-3])
        for prior in ['v26.12.13.0105','v27.01.01.0000']:
            with patch.object(r.sp,'check_output',return_value=prior) as proc:
                with self.assertRaises(ValueError):r.publish()
                self.assertEqual(proc.call_count,1)
        with patch.object(r.sp,'check_output',side_effect=['','','','{"assets":[]}']) as proc:
            with self.assertRaisesRegex(ValueError,'incomplete'):r.publish()
            self.assertEqual(proc.call_count,4)
        os.environ['PUBLISH']='false'
        with patch.object(r.sp,'check_output') as proc:
            with self.assertRaises(ValueError):r.publish()
            proc.assert_not_called()

if __name__=='__main__':unittest.main(buffer=True,verbosity=2)
