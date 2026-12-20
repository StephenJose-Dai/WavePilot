"""End-to-end offline release inventory check. Run with python3 tests/verify_release.py."""
from pathlib import Path
import contextlib, io, itertools, json, os, subprocess, sys, tempfile
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/ci'))
import release


def check(binary):
    def verify(ok=True):
        result = subprocess.run([binary],cwd=root,capture_output=True,text=True)
        if (result.returncode == 0) != ok:
            raise AssertionError((flags,result.stdout,result.stderr))
    for flags in itertools.product((False, True),repeat=5):
        linux, appimage, uab, ipad, iphone = flags
        env = dict(INCLUDE_HARMONY_NEXT='false',WP_VERSION='26.12.18.1526',WP_PUBLIC_KEY='',GITHUB_REPOSITORY='example/WavePilot',
                   IOS_SIGNED='false', **{'INCLUDE_'+key:str(value).lower() for key,value in zip(
                       ('LINUX','APPIMAGE','LINGLONG','IPAD','IPHONE'),flags)})
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,env):
            root=Path(tmp)
            out=root/'out'
            out.mkdir()
            with patch.object(release,'OUT',out),contextlib.redirect_stdout(io.StringIO()):
                _,names=release.expected(release.version(),ipad,False,iphone)
                for name in names:
                    (out/name).write_bytes(name.encode())
                release.assemble()
            verify()
            if all(flags):
                file=out/'latest.json'
                manifest=json.loads(file.read_text(encoding='utf-8'))
                package=out/next(iter(names))
                original_bytes=package.read_bytes()
                package.write_bytes(b'X'*len(original_bytes))
                verify(False)
                package.write_bytes(original_bytes)
                targets=manifest['downloads']
                assert len(targets)==36
                original=targets['harmony-pad']
                targets['harmony-pad']=targets['harmony-phone']
                file.write_text(json.dumps(manifest))
                verify(False)
                del targets['harmony-pad']
                file.write_text(json.dumps(manifest))
                verify(False)
                targets['unrecognized']=original
                file.write_text(json.dumps(manifest))
                verify(False)
    print('PASS 32 release configurations, wrong APK, missing and substituted target')


if __name__ == '__main__':
    output=subprocess.check_output(['cargo','build','--locked','--manifest-path',
        str(ROOT/'tests/feed/Cargo.toml'),'--bin','verify','--message-format=json'],text=True)
    check(next(x['executable'] for x in map(json.loads,output.splitlines()) if x.get('executable')))
