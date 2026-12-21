"""Test the UI actually packed into the HAP. Native APIs are fixtures, not a device."""
from pathlib import Path
import os, sys, mimetypes, time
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

def wait(page, condition):
    deadline = time.monotonic()+5
    while not page.evaluate(condition):
        if time.monotonic()>deadline:
            raise AssertionError((condition,page.evaluate("calls.slice(-10)")))
        page.wait_for_timeout(35)

def run(browser,width,height,deny=False):
    page = browser.new_page(viewport={'width':width,'height':height},has_touch=True)
    page.route('**/*',lambda r:asset(r) if r.request.url.startswith('https://wp.local/') else r.abort())
    # This fixture never contacts a real map provider or sends user coordinates.
    page.route('https://webapi.amap.com/maps?*',lambda r:r.fulfill(content_type='application/javascript',body='''
      window.AMap={Map:class{
        on(name,f){if(name==='complete')setTimeout(f,5)}
        setZoomAndCenter(){} resize(){} add(){} addLayer(){} clearMap(){} setFitView(){}
      },Marker:class{},Polyline:class{},Pixel:class{},TileLayer:{Satellite:class{},RoadNet:class{}},
      Geocoder:class{getAddress(xy,cb){cb('complete',{regeocode:{addressComponent:{province:'测试省'}}})}}};
      wavePilotAmapReady();
    '''))
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_default_timeout(4500)
    page.goto('https://wp.local/index.html',timeout=30000)
    page.evaluate("""deny=>{
      window.calls=[];window.services=[];window.saved=[];window.micOps=[];window.pcmSizes=[];window.recorded=[];
      const ch=new MessageChannel();
      let granted=false;
      const version='99.01.01.0001',file='WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+version+'.hap';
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
          case 'prepare_app_update':
            ch.port1.postMessage(JSON.stringify({progress:{version,downloaded:50,total:100,speed:20}}));
            value={status:'ready',file:args.name,size:100};break;
          case 'install_app_update':saved.push(args.name);value=args.name;break;
          case 'export_chunk':if(args.op==='finish'){saved.push(args.name);value=args.name;}break;
          case 'export_file':saved.push(args.name);value=true;break;
          case 'fetch':
            services.push(args.service);
            value=JSON.stringify({
              manifest:window.offerHap?{displayVersion:version,repository:'StephenJose-Dai/WavePilot',
                artifacts:{[file]:{size:100,sha256:'1'.repeat(64)}}}:null,
              gazetteer:{format:1,revision:'202001010000',files:{
                'base.json':{bytes:10,sha256:'a'.repeat(64)},'0.json':{bytes:20,sha256:'b'.repeat(64)}}},
              weather:{current:{temperature_2m:19.6,weather_code:0}},
              amap_registered:{status:'1',geocodes:[{level:'市',location:'118,25'}]},
              tdt_registered:{location:{lon:118,lat:25}},
              amap_region:{status:'1',regeocode:{addressComponent:{country:'A',province:'测试省',city:'新城市',district:'新区'}}},
              tdt_region:{result:{addressComponent:{nation:'A',province:'测试省',city:'新城市',county:'新区'}}}
            }[args.service]||{});
            if(args.service==='amap_static'||args.service.startsWith('tdt_tile_'))
              value='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
            break;
          case 'mic':
            micOps.push(args.op);
            setTimeout(()=>ch.port1.postMessage(JSON.stringify({seq,value:Array(480).fill(15)})),60);
            return;
          case 'dmr_pcm':pcmSizes.push(args.pcm.length);break;
          case 'record_pcm':recorded.push(args);value='/data/Recordings/'+args.name+'.wav';break;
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
            assert page.evaluate("!$('txGps')&&$('locationBroadcastToggle').checked")
            assert page.evaluate("document.querySelector('#recordFormat').options.length===4")
            assert page.evaluate("saveReport('WavePilot-system-logs.txt',new TextEncoder().encode('test'))")
            assert page.evaluate("saved.includes('WavePilot-system-logs.txt')")
            assert page.evaluate("(async()=>{const w=await fetchWeatherSnapshot({lat:24,lon:118},'local');return w.temp===20})()")
            page.evaluate("geoData.run(true)")
            assert page.evaluate("services.includes('gazetteer')&&geoData.revision===bundledGeo.revision")
            if page.evaluate("!$('gridView').hidden"):
                page.evaluate("navigate('location')")
                if page.evaluate("mapMode==='both'&&satelliteMode==='both'"):
                    page.evaluate("$('mapSatellite').click()")
                    wait(page,"satelliteOn&&amapComplete")
                    assert page.evaluate("amapFrame.getAttribute('sandbox')==='allow-scripts'")
                    child=page.frame(url='https://wp.local/amap.html')
                    assert child.evaluate("(()=>{try{return !!parent.__TAURI__}catch{return false}})()") is False
                    page.select_option('#mapProvider','tianditu')
                    page.evaluate("$('mapSatellite').click()")
                    wait(page,"satelliteOn&&services.some(v=>v.startsWith('tdt_tile_')&&v.endsWith('img'))")
                    assert page.evaluate("""async()=>{
                      const cfg=window.WAVEPILOT_MAP_CONFIG;
                      for(const [tag,key] of [['amap',cfg.amapServiceKey||cfg.amapKey],['tdt',cfg.tdtServiceKey||cfg.tdtKey]]){
                        const pt=await invoke(tag+'_registered',{address:'测试',key});
                        const region=await invoke(tag+'_region',{lat:25,lon:118,key});
                        if(pt[0]!==118||pt[1]!==25||region.join('/')!=='A/测试省/新城市/新区')return false;
                      }
                      return true;
                    }""")
                    print('PASS isolated AMap frame, both satellite modes, registered addresses and reverse lookup')
            else:
                wait(page,"calls.includes('host_region')")
                assert page.evaluate("$('gridView').getAttribute('aria-pressed')==='true'")
        assert page.evaluate("calls.includes('device_access') && !calls.includes('mic')")
        if not deny:
            page.evaluate("""()=>{
              navigate('radio');linkToken='local-test';connecting=true;
              handleLink({event:'online',token:linkToken,data:{dmrAudio:true}});
              $('recordToggle').checked=true;$('recordDownlink').checked=true;
              $('recordUplink').checked=true;$('swtxToggle').checked=true;paintDmr();
            }""")
            page.click('#pttButton')
            wait(page,"micOps[0]==='start'&&pcmSizes.includes(480)")
            page.evaluate("handleLink({event:'tx',token:linkToken,data:{sourceId:1234567,destinationId:46001}})")
            page.evaluate("handleLink({event:'tx-pcm',token:linkToken,data:{samples:Array(480).fill(12)}})")
            page.click('#pttButton')
            wait(page,"!capture&&micOps.includes('stop')&&pcmSizes.includes(0)")
            page.evaluate("""async()=>{
              const send=(event,data)=>handleLink({token:linkToken,event,data});
              send('rx',{sourceId:12345,destinationId:46001,streamId:'voice',callsign:'TEST1'});
              send('pcm',{samples:Array(480).fill(23)});
              send('end',{sourceId:12345,streamId:'voice'});
              await writing;
              showQsoDetail(activeQsoSession);
            }""")
            assert page.evaluate("""['TX','RX'].every(tag=>recorded.some(x=>x.name.includes('-'+tag+'-')&&x.finish&&x.pcm.length===480))""")
            page.click('#talkExpand')
            page.locator('#qsoTalkTimeline details.rx button').first.click()
            wait(page,"saved.some(n=>n.includes('-RX-')&&n.endsWith('.wav'))")
            page.click('#talkCollapse')
            wait(page,"!document.querySelector('#qsoTalkTimeline details[open]')")
            print('PASS PTT, TX/RX segmentation, bulk timeline and recording export bridge')
            page.evaluate("window.offerHap=true;navigate('about');$('checkAppUpdate').click()")
            wait(page,"$('appUpdateDialog').open")
            assert '未签名 HAP' in page.inner_text('#appUpdateHint')
            page.click('#acceptUpdate')
            wait(page,"$('installMethod').value==='save'")
            assert page.evaluate("$('installMethod').value==='save'&&$('installMethod').options.length===1")
            page.click('#acceptUpdate')
            wait(page,"saved.some(f=>f.endsWith('.hap'))")
            assert not page.evaluate("calls.includes('open_https')")
            print('PASS native HAP download bridge and save-only choice')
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
