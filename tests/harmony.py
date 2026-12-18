"""Test the UI actually packed into the HAP. Native APIs are fixtures, not a device."""
from pathlib import Path
import os, sys, mimetypes
from urllib.parse import urlsplit
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
hap = Path(sys.argv[1]) if len(sys.argv)>1 else next((root/'out').glob('*.hap'))
def asset(route):
    name = 'resources/rawfile/ui'+urlsplit(route.request.url).path
    if name not in z.namelist():
        route.abort()
        return
    route.fulfill(body=z.read(name),content_type=mimetypes.guess_type(name)[0] or 'text/plain')

def run(browser,width,height,deny=False):
    page = browser.new_page(viewport={'width':width,'height':height},has_touch=True)
    page.route('**/*',lambda r:asset(r) if r.request.url.startswith('https://wp.local/') else r.abort())
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_default_timeout(4500)
    page.goto('https://wp.local/index.html')
    page.evaluate("""deny=>{
      window.calls=[];
      const ch=new MessageChannel();
      let granted=false;
      ch.port1.onmessage=({data})=>{
        const {cmd,seq,args}=JSON.parse(data);
        calls.push(cmd);
        let value=null;
        switch(cmd){
          case 'vault_open':value={settings:{},credentials:{},imported:true};break;
          case 'vault_history_list':value=[];break;
          case 'get_device_resources':value={os:'HarmonyOS'};break;
          case 'device_access':
            if(args.request&&args.kind==='mic')granted=!deny;
            value=granted?'granted':args.request?'denied':'prompt';break;
          case 'host_region':value=['测试省','测试市','测试区'];break;
          case 'locate':value={coords:{latitude:25,longitude:118,accuracy:40},timestamp:Date.now()};break;
          case 'check_storage':value={directory:'/data/Recordings',data:true,recording:true};break;
          case 'codec_check':value=true;break;
          case 'fetch':value='{}';break;
          case 'mic':value=Array(480).fill(1);break;
        }
        ch.port1.postMessage(JSON.stringify({seq,value}));
      };
      window.postMessage('WavePilot','*',[ch.port2]);
    }""",deny)
    try:
        for _ in range(7):
            page.locator('#deviceConsent button[value=allow]').click()
        if deny:
            page.locator('#permissionErrorDetail').wait_for(state='visible')
            assert page.is_visible('#gpsGate')
        else:
            page.locator('#gpsGate.visible').wait_for(state='detached')
            assert page.evaluate("shell.os==='harmony' && !shell.desktop && !document.querySelector('#windowBar').offsetWidth")
            assert page.evaluate("calls.includes('locate') && calls.includes('check_storage') && document.documentElement.scrollWidth<=innerWidth+1")
            assert page.evaluate("calls.includes('host_region')")
            assert page.evaluate("document.querySelector('#gridView').getAttribute('aria-pressed')==='true'")
        assert page.evaluate("calls.includes('device_access') && !calls.includes('mic')")
        assert not errors,errors
        print('PASS packed UI',width,height,'denied' if deny else 'granted')
    except Exception:
        print(errors,page.evaluate("calls.slice(-15)"),page.locator('#permissionErrorDetail').text_content())
        raise
    finally:
        page.close()

with ZipFile(hap) as z,sync_playwright() as pw:
    browser=pw.chromium.launch(executable_path=os.getenv('CHROMIUM') or None,headless=True,args=['--no-sandbox'])
    for args in [(390,844),(1280,800),(390,844,True)]:run(browser,*args)
    browser.close()
