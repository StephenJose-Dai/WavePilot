"""Generate a private signing key outside the checkout, or register an existing one."""
import argparse,base64,getpass,json,os,re,subprocess as sp
from pathlib import Path
DEFAULT='StephenJose-Dai/WavePilot'
def run():
    p=argparse.ArgumentParser(description="免费生成或复用 WavePilot Android 发布密钥。")
    p.add_argument('--repo',default=DEFAULT)
    p.add_argument('--store',type=Path,default=Path.home()/'.wavepilot'/'wavepilot-release.jks')
    p.add_argument('--alias',default='wavepilot')
    p.add_argument('--upload',action='store_true',help='通过已登录的 gh CLI 设置四项仓库 Secrets')
    opt=p.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9-]*/[a-zA-Z0-9._-]+',opt.repo):p.error('无效仓库名称')
    store=opt.store.expanduser().resolve()
    if store.is_relative_to(Path(__file__).resolve().parents[1]):p.error('密钥必须保存在本项目之外')
    if not re.fullmatch(r'[a-zA-Z0-9_.-]+',opt.alias):p.error('无效别名')
    names=['ANDROID_KEYSTORE_BASE64','ANDROID_KEY_ALIAS','ANDROID_STORE_PASSWORD','ANDROID_KEY_PASSWORD']
    if opt.upload:
        existing=json.loads(sp.check_output(['gh','secret','list','--repo',opt.repo,'--json','name']))
        if any(row['name'] in names for row in existing):
            p.error('已有 Android 签名配置。为确保旧版能升级，请在仓库设置中使用原密钥手动核对。')
        print('即将写入 GitHub 仓库 '+opt.repo+' 的 Actions Secrets。')
        if input('确认是你管理的仓库，请输入完整的 所有者/仓库名 继续：').strip()!=opt.repo:p.error('已取消')
    store.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
    os.umask(0o077)
    if not store.exists():
        pw=getpass.getpass('设置 JKS 与私钥共用密码（至少 12 位，请妥善备份）：')
        if len(pw)<12 or pw!=getpass.getpass('再次输入密码：'):p.error('密码不符合要求或两次输入不一致')
        keypw=pw
        sp.run(['keytool','-genkeypair','-keystore',str(store),'-alias',opt.alias,
                '-keyalg','RSA','-keysize','3072','-validity','10000','-storetype','JKS',
                '-dname','CN=WavePilot Android','-storepass:env','STOREPW','-keypass:env','STOREPW'],
                env=dict(os.environ,STOREPW=pw),check=True)
    else:
        print('继续使用已有签名文件',store)
        pw=getpass.getpass('密钥库密码：')
        keypw=getpass.getpass('私钥密码（相同时直接回车）：') or pw
    sp.run(['keytool','-certreq','-alias',opt.alias,'-keystore',str(store),'-storepass:env','STOREPW',
            '-keypass:env','KEYPW'],env=dict(os.environ,STOREPW=pw,KEYPW=keypw),check=True,stdout=sp.DEVNULL)
    print('请离线备份',store,'以及密码。请勿提交仓库。')
    data=base64.b64encode(store.read_bytes()).decode()
    if opt.upload:
        for name,value in zip(names,[data,opt.alias,pw,keypw]):
            sp.run(['gh','secret','set',name,'--repo',opt.repo],input=value.encode(),check=True)
        print('已设置四项签名 Secrets。')
    else:
        text=store.with_suffix('.jks.base64.txt')
        if text.exists() and text.read_text()!=data:p.error('同名 Base64 文件已存在，未覆盖')
        if not text.exists():
            with text.open('x',encoding='ascii') as f:f.write(data)
        print('请把以下值填入 GitHub Actions 的 Secrets。')
        print('ANDROID_KEYSTORE_BASE64  文件内容',text)
        print('ANDROID_KEY_ALIAS       ',opt.alias)
        print('ANDROID_STORE_PASSWORD   密钥库密码')
        print('ANDROID_KEY_PASSWORD     私钥密码')
        print('Base64 文件包含私钥。设置完成后请移除临时文本，保留 JKS 和密码的安全备份。')
if __name__=='__main__':run()
