"""Local, single-device installation. Never access signing material on CI."""
import argparse
from getpass import getpass
from hashlib import sha256
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from harmony import verify
from mobile import inspect_adhoc
from release import NATIVE, read_json, require


def run(command):
    return sp.check_output(command, stderr=sp.STDOUT, text=True, errors='replace')


def install_apple(ipa):
    require(sys.platform == 'darwin', '请在装有 Xcode 的 Mac 上安装 Ad Hoc IPA')
    with ZipFile(ipa) as z:
        require(any(name.endswith('/embedded.mobileprovision') for name in z.namelist()),
                '未签名 IPA。请先在 Actions 导出 Apple Ad Hoc 版')
        require(all(not Path(n).is_absolute() and '..' not in Path(n).parts for n in z.namelist()),'非法 IPA 路径')
    with TemporaryDirectory() as tmp:
        sp.run(['/usr/bin/ditto','-x','-k',ipa,tmp],check=True)
        apps=list((Path(tmp)/'Payload').glob('*.app'))
        require(len(apps)==1 and not apps[0].is_symlink(),'未找到唯一的应用')
        app=apps[0]
        info=plistlib.loads((app/'Info.plist').read_bytes())
        identifier=read_json(NATIVE/'tauri.conf.json')['identifier']
        require(info['CFBundleIdentifier']==identifier,'应用标识与 WavePilot 不一致')
        profile,end=inspect_adhoc(app,identifier)
        path=Path(tmp)/'devices.json'
        run(['xcrun','devicectl','list','devices','--json-output',path])
        devices=[]
        for d in json.loads(path.read_text())['result']['devices']:
            hw=d.get('hardwareProperties',{})
            family={'iphone':1,'ipad':2}.get(hw.get('deviceType','').lower())
            if (hw.get('udid') in profile['ProvisionedDevices'] and family in info['UIDeviceFamily']
                    and d.get('connectionProperties',{}).get('transportType')=='wired'):
                devices.append(d['identifier'])
        require(len(devices)==1,'请用 USB 连接、解锁并信任一台已登记且匹配此 IPA 的设备，或使用 Apple Configurator')
        print(f'签名与设备匹配，请在 {end:%Y-%m-%d %H:%M UTC} 前更新')
        run(['xcrun','devicectl','device','install','app','--device',devices[0],app])


def java_arg(value):
    # JDK argument file. The command line, logs and CI never contain the passwords.
    v=str(value)
    require(not any(x in v for x in '\r\n\0'),'签名参数无效')
    return '"'+v.replace('\\','\\\\').replace('"','\\"')+'"'


def sign(hap, folder, signer, tmp):
    def single(ext):
        paths=list(folder.glob('*.'+ext))
        require(len(paths)==1,'签名目录应仅包含一个 .'+ext+' 文件')
        return paths[0]
    cert,profile,key=single('cer'),single('p7b'),single('p12')
    alias=os.getenv('WAVE_KEY_ALIAS') or input('密钥别名 > ').strip()
    require(alias,'请填写密钥别名')
    storepwd=getpass('密钥库密码 > ')
    keypwd=getpass('私钥密码（相同请按回车）> ') or storepwd
    signed=tmp/'WavePilot-signed.hap'
    opts=['-jar',signer,'sign-app','-mode','localSign','-keyAlias',alias,'-keyPwd',keypwd,
          '-appCertFile',cert,'-profileFile',profile,'-inFile',hap,'-signAlg','SHA256withECDSA',
          '-keystoreFile',key,'-keystorePwd',storepwd,'-outFile',signed,'-compatibleVersion','12','-signCode','1']
    config=tmp/'options'
    try:
        with open(config,'x',encoding='utf-8') as out:
            out.write('\n'.join(map(java_arg,opts)))
        run(['java','@'+str(config)])
    finally:
        config.unlink(missing_ok=True)
    return signed


def install_harmony(hap, signing, sign_only):
    verify(hap)
    sdk=Path(os.environ.get('DEVECO_SDK_HOME',''))/'default/openharmony/toolchains'
    signer=sdk/'lib/hap-sign-tool.jar'
    require(signer.is_file(),'请先设置 DEVECO_SDK_HOME 指向官方 DevEco 的 sdk 目录')
    with TemporaryDirectory() as tmp:
        root=Path(tmp)
        signed=sign(hap,signing,signer,root) if signing else hap
        chain,profile=root/'chain.cer',root/'profile.p7b'
        try:
            run(['java','-jar',signer,'verify-app','-inFile',signed,'-outCertChain',chain,'-outProfile',profile])
        except sp.CalledProcessError:
            raise ValueError('未签名或验签失败。请用 --sign 指定本机签名目录，或用 DevEco Studio 完成签名')
        require(all(p.is_file() and p.stat().st_size for p in (chain,profile)),'签名内容不完整')
        verify(signed)
        if sign_only:
            target=hap.with_name(hap.stem.replace('-Unsigned','')+'-DeviceSigned.hap')
            with target.open('xb') as dst, signed.open('rb') as src:
                shutil.copyfileobj(src,dst)
            target.with_suffix('.hap.sha256').write_text(sha256(target.read_bytes()).hexdigest()+'  '+target.name+'\n')
            print('仅供已登记设备使用，请勿公开分发', target)
            return
        hdc=sdk/('hdc.exe' if os.name=='nt' else 'hdc')
        ids=[s.strip() for s in run([hdc,'list','targets']).splitlines() if s.strip() and not s.startswith('[')]
        require(len(ids)==1,'请仅连接一台已登记的手机或平板，并允许 USB 调试')
        result=run([hdc,'-t',ids[0],'install','-r',signed])
        require('success' in result.lower() and 'fail' not in result.lower(),
                '系统拒绝安装，请检查设备登记、签名和版本号。不会自动卸载或清除数据')


def main():
    p=argparse.ArgumentParser()
    p.add_argument('package',type=Path)
    p.add_argument('--sign',type=Path,help='本地目录，含 .p12、.cer 和已签名 .p7b')
    p.add_argument('--sign-only',action='store_true')
    args=p.parse_args()
    pkg=args.package.resolve()
    require(not os.environ.get('CI'),'请在本机运行安装工具')
    checksum=pkg.with_suffix(pkg.suffix+'.sha256')
    if checksum.exists():
        require(sha256(pkg.read_bytes()).hexdigest()==checksum.read_text().split()[0].lower(),'SHA-256 校验失败')
    if pkg.suffix=='.hap':
        require(not args.sign_only or args.sign,'--sign-only 需要同时指定 --sign')
        install_harmony(pkg,args.sign.resolve() if args.sign else None,args.sign_only)
    elif pkg.suffix=='.ipa':
        install_apple(pkg)
    else:
        raise ValueError('请选择 WavePilot .hap 或 Ad Hoc .ipa')
    if not args.sign_only:
        print('已完成设备安装')


if __name__=='__main__':
    try:
        main()
    except sp.CalledProcessError:
        sys.exit('系统工具执行失败。请核对签名、密码、设备登记、连接及开发工具版本')
    except (OSError,ValueError,KeyError) as error:
        sys.exit(str(error))
