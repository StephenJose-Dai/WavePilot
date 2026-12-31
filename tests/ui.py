"""Run the client UI against isolated Tauri, device and protocol fixtures."""
import csv, os, tempfile, json, mimetypes, time
from urllib.parse import urlsplit
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
issues=[]
app_url='http://tauri.localhost/index.html'
csp=json.loads((root/'src-tauri/tauri.conf.json').read_text(encoding='utf-8'))['app']['security']['csp']

def app_asset(route):
    # A stable Tauri origin gives reloads persistent preferences. Never read a developer's Key.
    name=urlsplit(route.request.url).path.lstrip('/')
    if name=='map-config.local.js':name='map-config.example.js'
    asset=(root/'ui'/name).resolve()
    if not asset.is_relative_to(root/'ui') or not asset.is_file():
        route.fulfill(status=404)
        return
    mime=mimetypes.guess_type(asset.name)[0] or 'application/octet-stream'
    route.fulfill(body=asset.read_bytes(),content_type=mime,headers={'Content-Security-Policy':csp})


def new(browser, width=1440,height=960):
    p=browser.new_page(viewport={'width':width,'height':height})
    p.set_default_timeout(5000)
    p.route('https://**/*',lambda r:r.abort())
    p.route('http://**/*',lambda r:r.abort())
    p.route('http://tauri.localhost/**',app_asset)
    p.on('pageerror',lambda e:issues.append(str(e.stack)))
    return p
def wait_ui(page, condition):
    # Playwright's wait_for_function uses eval when polling, which the app CSP forbids.
    deadline=time.monotonic()+5
    while not page.evaluate("Boolean("+condition+")"):
        if time.monotonic()>=deadline: raise AssertionError((condition,issues))
        page.wait_for_timeout(35)

def check(cond,label):
    assert cond, (label,issues)
    print('PASS',label,flush=True)
def client(b,width=1440,height=960,desktop=True):
    p=new(b,width,height)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:'+str(desktop).lower()+'})')
    p.goto(app_url)
    receive_first(p)
    return p

def receive_first(p):
    wait_ui(p,"connecting&&ops.some(o=>o[0]==='start_link')&&!!events['radio-link']")
    p.evaluate("""()=>{
      events['radio-link']({payload:{event:'online',token:linkToken}});
      events['radio-link']({payload:{event:'rx',token:linkToken,data:{
        callsign:'T3STB',sourceId:'4613253',destinationId:46001,gatewayId:123456702,
        info:'Slot2 Group 33',streamId:'stream-1'
      }}});
    }""")
    wait_ui(p,"connected && activeQsoSegment")

def check_access_and_maps(b):
    for result in ('denied','prompt','unavailable'):
        p=new(b)
        p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+"""
          window.micCalls=0;
          navigator.mediaDevices.getUserMedia=()=>{micCalls++;throw Error('unexpected audio')};
          window.micResult='"""+result+"""';
          navigator.permissions.query=async({name})=>{
            if(name==='microphone'&&micResult==='unavailable')throw Error('not supported');
            return {state:name==='geolocation'?'granted':micResult};
          };
        """)
        p.goto(app_url)
        p.wait_for_selector('#micPending')
        if result=='denied':
            wait_ui(p,"accessRefused&&$('allowGps').disabled&&!launchAttempted&&!micCalls")
            p.close()
            continue
        p.click('#allowGps')
        check(p.evaluate("!launchAttempted&&!micCalls&&document.querySelector('.app-shell').inert"),'mic '+result+' holds startup')
        assert not p.locator('#acceptMicPending').count()
        p.evaluate("window.micResult='granted'")
        p.click('#allowGps')
        wait_ui(p,'launchAttempted&&!micCalls')
        check(p.evaluate("""()=>{
            const lat=state.gpsLat;
            applyFix({coords:{latitude:35,longitude:119,accuracy:1},timestamp:Date.now()-90000});
            applyFix({coords:{latitude:30,longitude:119,accuracy:250}});
            if(state.gpsLat!==lat)return false;
            applyFix({coords:{latitude:24,longitude:118,accuracy:4}});
            return state.gpsLat===24&&gpsAccuracy===4&&$('mapFixQuality').textContent.includes('4 米');
        }"""),'reject stale and degraded fixes, adopt precise fix')
        p.close()
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'both',satellite:'both',amapKey:'js',amapJs:true,amapServiceKey:'rest',tdtKey:'synthetic'}"))
    p.goto(app_url);p.click('#allowGps');wait_ui(p,'amapComplete')
    check(p.evaluate("!amapFrame&&ops.some(([n,a])=>n==='amap_static'&&a.key==='rest')"),'dual mode uses REST standard tiles')
    p.evaluate("""()=>{
        const invokeNative=window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke=(cmd,a)=>cmd==='tdt_tile'?Promise.reject('HTTP 403'):invokeNative(cmd,a);
    }""")
    import base64
    png=base64.b64decode(p.evaluate("document.createElement('canvas').toDataURL().split(',')[1]"))
    p.route('https://*.tianditu.gov.cn/**',lambda r:r.fulfill(content_type='image/png',body=png))
    p.select_option('#mapProvider','tianditu')
    wait_ui(p,"tiles.size&&[...tiles.values()].every(t=>t.loaded)")
    check(p.evaluate("[...tiles.values()].every(t=>t.img.src.includes('.tianditu.gov.cn/'))"),'same-provider TDT image retry')
    check(p.evaluate("tileRoute==='browser'"),'TDT keeps the working browser transport')
    p.close()

def primary_layers(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'both',satellite:'both',amapKey:'js',amapJs:true,amapServiceKey:'rest',tdtKey:'synthetic'}"))
    p.goto(app_url)
    p.evaluate("""()=>{
       const original=window.__TAURI__.core.invoke;
       HTMLImageElement.prototype.decode=undefined;
       window.tries=0;
       window.__TAURI__.core.invoke=async(cmd,args)=>{
         if(cmd==='amap_region')throw 'restType';
         if(cmd==='amap_static'&&++tries===1)throw 'network';
         if(cmd==='tdt_tile'&&window.blocked&&(window.blocked!=='layer'||args.layer==='img'))throw window.blocked;
         const out=await original(cmd,args);
         return cmd==='tdt_tile'?{data:Array.from(new Uint8Array(out))}:out;
       };
    }""")
    p.click('#allowGps')
    wait_ui(p,'amapComplete')
    check(p.evaluate("tries===2&&!amapFrame&&document.querySelector('.rest-map').naturalWidth>0"),'AMap primary retries independently of geocoder without decode()')
    p.select_option('#mapProvider','tianditu')
    wait_ui(p,"tiles.size&&[...tiles.values()].every(t=>t.loaded)")
    check(p.evaluate("tileRoute==='native'&&[...tiles.values()].every(t=>t.img.naturalWidth===256&&t.img.src.startsWith('blob:'))"),'TDT native WMTS base and labels without browser retry')
    p.evaluate("window.blocked='layer'")
    p.click('#mapSatellite')
    wait_ui(p,"!satelliteOn&&tiles.size&&[...tiles.values()].every(t=>t.loaded&&['vec','cva'].includes(t.args.layer))")
    check(p.evaluate("activeMap==='tianditu'&&!amapFrame"),'TDT failed imagery returns to its own standard map')
    p.evaluate("window.blocked='HTTP 429'")
    p.click('#mapSatellite')
    wait_ui(p,"tileError.includes('429')")
    check(p.evaluate("tileBlocked.has('*')&&[...tiles.values()].every(t=>t.failed)"),'TDT stops on quota rejection')
    p.close()

def permissions(b):
    p=new(b)
    # Neither a flag from a previous build nor saved state can skip the system checks.
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+"""
        window.__WavePilotPreview=true;window.__WavePilotDemoMode=true;
        localStorage.setItem('wp-preview-entry','1');
        navigator.permissions.query=async({name})=>({state:name==='geolocation'?'denied':'granted'});
    """)
    p.goto(app_url)
    p.wait_for_selector('#permissionErrorDetail')
    wait_ui(p,"accessRefused&&ops.some(([n,a])=>n==='shell_action'&&a.action==='quit')")
    check(p.evaluate('''()=>{
        document.querySelector('.nav-item[data-page=servers]').click();
        events['tray-command']({payload:'servers'});
        return quitting&&currentPage!=='servers'&&document.querySelector('.app-shell').inert;
    }'''),'denied location blocks menu and tray through forced exit')
    check(p.evaluate("""$('gpsGate').classList.contains('visible') && !launchAttempted &&
        !connected && !ops.some(o=>o[0]==='start_link') && typeof enterDemoMode==='undefined' &&
        !document.querySelector('#enterDemoMode,#demoEntryPanel,#simulateGroupQso')"""),'denied permission stays gated even with obsolete flags')
    p.close()
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false});localStorage.clear()')
    p.goto(app_url)
    wait_ui(p,"pinReady")
    check(p.evaluate("""$('gpsGate').classList.contains('visible') &&
        Array.from($('gpsGate').querySelectorAll('button:not([hidden])')).map(x=>x.id).join(',')==='allowGps,exitWithoutGps' &&
        !qsoRecords.length && !qsoSegments.length && !selectedHost() && !mapOwnPosition"""),
          'clean install only offers permission check and exit, without sample sessions')
    p.click('#winClose')
    p.keyboard.press('Escape')
    check(not p.locator('#exitBox').is_visible(),'Escape cancels close on access gate')
    p.click('#allowGps')
    wait_ui(p,"launchAttempted")
    check(p.evaluate("!connected&&!connecting&&state.gpsMode==='system'&&!qsoRecords.length&&allHosts('DMR').length>=40&&!selectedHost()"),
          'first run uses device position and built-in directory without a preselected server')
    p.close()

def fields_and_history(b):
    p=client(b)
    check(p.locator('#winPin').is_visible() and p.locator('#winPin').get_attribute('aria-pressed')=='false','desktop starts unpinned')
    p.click('#winPin')
    wait_ui(p,'shell.pinned && !pinBusy')
    fields=lambda:p.locator('#liveFields b').all_text_contents()
    check(fields()==['4613253','46001','123456702','Slot2 Group 33'],'screenshot fields')
    p.click('#winMin')
    p.click('#winMax');check(p.locator('#winMax').get_attribute('aria-pressed')=='true','maximize / restore')
    p.click('#winMax')
    p.click('#winClose');p.click('#exitNo')
    check(p.evaluate("connected && ops.some(o=>o[0]==='shell_action'&&o[1].action==='hide')"),'hide keeps connection')
    p.evaluate("events['shell-restored']()")
    check(p.locator('#winPin').get_attribute('aria-pressed')=='true','retain pin after minimize, maximize and tray')
    p.evaluate("""()=>{
      const r=WavePilotRadioEvents;
      r.onRxStart({src_id:7000001,dest_id:77,gw_id:1234,info:'Slot1 Group 77',stream_id:'s1'});
      r.onRxEnd({source_id:7000001,stream_id:'s1'});
      r.onRxStart({sourceId:7000001,destinationId:88,gatewayId:5678,info:'Slot2 Private 88',streamId:'s2'});
      r.onStationMetadata({sourceId:7000001,streamId:'s1',gatewayId:'9000123',callsign:'STATION1'});
      r.onRxEnd({source_id:7000001,stream_id:'s1'});
    }""")
    check(fields()==['7000001','88','5678','Slot2 Private 88'] and p.evaluate("activeQsoSegment.streamId==='s2'&&qsoSegments[1].gatewayId==='9000123'"),'late per-stream metadata does not overwrite a later call')
    p.evaluate("""()=>{
      const r=WavePilotRadioEvents;
      r.onRxStart({SrcID:'7000002',DestID:0,GWID:0,Info:'<i>text</i>'});
      r.onStationMetadata({srcId:7000001,callsign:'STATION1',gwId:777});
    }""")
    check(fields()==['7000002','0','0','<i>text</i>'] and not p.locator('#liveFields i').count(),'new speaker survives late identity, literal zero and text')
    p.evaluate("WavePilotRadioEvents.onRxStart({callsign:'NODATA'})")
    check(fields()==['—']*4,'no stale values for missing IDs')
    p.evaluate("WavePilotRadioEvents.onTxStart({SrcID:1234567,DestID:99,GWID:4321,Info:'Test TX'})")
    check(fields()==['1234567','99','4321','Test TX'],'TX source and destination')
    p.evaluate("WavePilotRadioEvents.onTxEnd({info:'TX ended'})")
    p.evaluate("navigate('qso')")
    p.fill('#qsoSearch','9000123')
    check(p.locator('#qsoRows tr').count()==1 and 'TX ended' in p.locator('#qsoRows').inner_text(),'search old gateway and show latest segment')
    p.click('#qsoRows button')
    check(p.locator('#qsoTalkTimeline .radio-fields').count()==6 and '9000123' in p.locator('#qsoTalkTimeline').inner_text(),'individual RX/TX timeline')
    p.click('#closeComponent')
    with tempfile.TemporaryDirectory() as d:
        import base64
        p.click('#exportQso')
        wait_ui(p,"qsoExportResult.textContent.includes('已保存')")
        path=Path(d)/'out.csv';path.write_bytes(base64.b64decode(p.evaluate('btoa(reportData)')))
        with path.open(encoding='utf-8-sig',newline='') as f:rows=list(csv.reader(f))
        check(rows[0][6:10]==['SrcID','DestID','GWID','Info'] and all(len(row)==len(rows[0]) for row in rows) and any(r[6:10]==['7000001','77','9000123','Slot1 Group 77'] for r in rows),'CSV columns and content')
    p.evaluate("navigate('radio')")
    p.click('#connectButton')
    p.fill('#tgidInput','46001') if p.locator('#tgidInput').is_visible() else p.evaluate("()=>{accountTgid.value=tgidInput.value='46001';persist()}")
    p.locator('#autoStartRow').click()
    wait_ui(p,'pendingWrites.size===0')
    p.reload()
    receive_first(p)
    check(p.locator('#winPin').get_attribute('aria-pressed')=='true','client remembers pinned state')
    p.click('#winPin')
    check(p.locator('#winPin').get_attribute('aria-pressed')=='false','client unpins')
    check(p.evaluate("document.getElementById('tgidInput').value==='46001' && document.getElementById('autoStart').checked && qsoSegments.some(s=>s.gatewayId==='9000123')"),'saved TGID, startup preference, history after reload')
    p.locator('label:has(#autoConnect)').click()
    p.reload();p.wait_for_timeout(1550)
    check(p.evaluate("!connected&&!connecting&&!$('autoConnect').checked"),'automatic connection can be disabled')
    p.click('#winClose');p.click('#exitYes')
    wait_ui(p,"ops.some(o=>o[0]==='shell_action'&&o[1].action==='quit')")
    check(p.evaluate("!connected&&!linkToken"),'exit closes session')
    p.close()

def full_screen(b):
    p=client(b)
    full="!!window.testFull&&shell.fullscreen";plain="!window.testFull&&!shell.fullscreen"
    covers="""()=>{const r=$('consoleStationMapCard').getBoundingClientRect(),m=$('stationMap').getBoundingClientRect();
      const own=(x,y)=>!!document.elementFromPoint(x,y)?.closest('#consoleStationMapCard');
      return r.x===0&&r.y===0&&r.width===innerWidth&&r.height===innerHeight&&m.height>innerHeight*.6&&
        own(5,5)&&own(innerWidth-5,5)&&own(5,innerHeight/2)&&own(innerWidth/2,innerHeight-5)&&document.documentElement.scrollWidth<=innerWidth+1}"""
    p.click('#winFull');wait_ui(p,full);check(p.locator('#winFull').get_attribute('aria-pressed')=='true','window goes full screen')
    p.keyboard.press('Escape');wait_ui(p,plain);p.keyboard.press('F11');wait_ui(p,full);p.keyboard.press('F11');wait_ui(p,plain)
    check(True,'Esc and F11')
    p.click('#winFull');wait_ui(p,full);p.click('#winMax');wait_ui(p,plain);check(not p.evaluate('!!window.testMax'),'restore button leaves full screen')
    for page in ['location','radio']:
        p.evaluate("p=>navigate(p)",page);p.click('#mapFull');wait_ui(p,full)
        check(p.evaluate(covers),'map covers the whole screen from '+page)
        if page=='location' and os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/mapfull.png')
        p.click('#mapFull');wait_ui(p,plain);check(p.evaluate("!mapFull.on&&$('stationMap').clientHeight<innerHeight*.6"),'window returns to its size')
    p.click('#winFull');wait_ui(p,full);p.click('#mapFull');check(p.evaluate(covers),'map full screen inside a full screen window')
    p.keyboard.press('Escape');p.wait_for_timeout(150);check(p.evaluate("!mapFull.on&&"+full),'leaving the map keeps the window full screen')
    p.click('#mapFull');p.keyboard.press('F11');wait_ui(p,plain);check(p.evaluate(covers),'leaving the window full screen keeps the map')
    p.keyboard.press('F11');wait_ui(p,full);p.evaluate("mapMessage({type:'key',key:'Escape'})");p.wait_for_timeout(150)
    check(p.evaluate("!mapFull.on&&"+full),'Esc inside the map frame')
    p.keyboard.press('Escape');wait_ui(p,plain)
    p.click('#mapFull');wait_ui(p,full);p.evaluate("navigate('logs')");wait_ui(p,plain);check(p.evaluate('!mapFull.on'),'changing the page closes the map')
    p.evaluate("navigate('radio')");p.evaluate("()=>{setMapFull(true);setMapFull(false);setMapFull(true);return setMapFull(false)}");wait_ui(p,plain)
    check(True,'rapid switching ends as asked')
    p.close()
    p=client(b,360,780,False);p.evaluate("navigate('location')");p.click('#mapFull');check(p.evaluate(covers.replace('.6','.5')),'map fills a phone')
    if os.getenv('SHOTS'):p.screenshot(path=os.environ['SHOTS']+'/mapphone.png')
    p.click('#mapFull');check(p.evaluate("!mapFull.on"),'and closes');p.close()

def multi(b):
    sizes={'windows':(1440,960),'macos':(1366,900),'iphone':(393,852),'ipad-landscape':(1194,834),
           'ipad-portrait':(834,1194),'android-tablet':(1024,768),'android-phone':(360,800)}
    for platform,(width,height) in sizes.items():
        f=client(b,width,height,platform in ['windows','macos'])
        check(f.locator('#winPin').is_visible()==(platform in ['windows','macos']),'desktop-only pin on '+platform)
        check(all(f.locator('#'+btn).is_visible()==(platform in ['windows','macos']) for btn in ['winMin','winMax','winFull','winClose','windowBar']),'window controls only on desktop '+platform)
        check(f.evaluate("""()=>['remoteIdDisplay','remoteDestId','remoteGwId','remoteInfo'].every(id=>{
          const el=document.getElementById(id),r=el.getBoundingClientRect();
          return r.width>0&&r.right<=innerWidth+1&&r.left>=0&&el.scrollWidth<=el.clientWidth+1
        })"""),'controls and readable IDs on '+platform)
        check(f.evaluate("""()=>{
          const mid=e=>{const r=e.getBoundingClientRect();return r.x+r.width/2};
          const x=mid($('pttButton'));
          return ['.ptt-head .eyebrow','#pttTitle','#txReady','#pttButton b','#pttButton small','#pttInstructionStart','#pttInstructionStop'].every(sel=>Math.abs(mid(document.querySelector(sel))-x)<1.1);
        }"""),'centered transmit panel on '+platform)
        f.evaluate("navigate('location')")
        check(f.evaluate("""()=>{
          const r=$('stationMap').getBoundingClientRect();
          return $('locationMapSlot').contains($('stationMap'))&&r.width>=220&&r.height>=290&&r.left>=0&&r.right<=innerWidth+1&&document.documentElement.scrollWidth<=innerWidth+1
        }"""),'interactive location map fits '+platform)
        f.close()

def map_and_ip(b):
    p=client(b,1464,920)
    check(p.evaluate("$('ipv6Toggle').checked && $('ipv6Audio').checked && nodeConfig().ipv6"),'IPv6 preferred in both controls and connection request by default')
    p.evaluate("$('ipv6Toggle').click()")
    check(p.evaluate("!$('ipv6Audio').checked && !nodeConfig().ipv6"),'IPv6 quick switch syncs secondary control')
    p.evaluate("""()=>{
      state.theme='light';applyTheme();window.originalMap=$('stationMap');
      navigate('location');
      WavePilotRadioEvents.onRxStart({srcId:'12345',callsign:'TEST',lat:25.18,lon:118.19,liveQth:'Example',registeredQth:'Other City'});
    }""")
    wait_ui(p,"document.querySelector('#locationMapSlot .station-map-marker')")
    check(p.evaluate("$('remoteAddressDisplay').textContent===mapRemotePosition.region && mapRemotePosition.region===nearbyPlace(mapRemotePosition) && activeQsoSegment.reportedQth==='Example' && mapRemotePosition.lat===25.18 && mapRemotePosition.lon===118.19"),'GPS overrides registered address')
    check(p.evaluate("""()=>{
      const m=$('stationMap');
      return document.querySelectorAll('#stationMap').length===1&&document.querySelectorAll('.station-map-marker').length===2&&
        $('stationMapLink').style.display!=='none'&&$('mapRemoteRegion').textContent===mapRemotePosition.region&&
        !$('stationDistance').textContent.includes('等待')&&Array.from($('stationMapMarkers').children).every(el=>el.offsetTop>0&&el.offsetTop<m.clientHeight&&el.offsetLeft>0&&el.offsetLeft<m.clientWidth);
    }"""),'two live positions, link and distance in location map')
    p.evaluate("""()=>{window.prevZoom=stationMapState.zoom;$('stationMapZoomIn').click();navigate('radio')}""")
    wait_ui(p,"document.querySelector('#radioMapSlot #stationMap')")
    check(p.evaluate("""$('stationMap')===window.originalMap && stationMapState.zoom===window.prevZoom+1 &&
      !document.querySelector('[data-map-layer],#mapProviderStatus,.map-service-card,#stationMapTiles')"""),
      'one shared AMap viewport keeps zoom without any provider or layer controls')
    p.evaluate("""()=>{navigate('location');$('openOwnMap').click()}""")
    check(p.evaluate("currentPage==='location' && stationMapState.zoom===12 && stationMapState.centerLon===mapOwnPosition.lon"),'locate own station in same page')
    p.evaluate("$('mapFitBoth').click()")
    check(p.evaluate("mapAutoFit && stationMapState.zoom===window.prevZoom"),'fit both from location page')
    p.evaluate("WavePilotRadioEvents.onRxStart({callsign:'OTHER',sourceId:7777})")
    check(p.evaluate("!mapRemotePosition && document.querySelectorAll('.station-map-marker').length===2 && document.querySelector('.station-map-marker.recent').textContent.includes('TEST') && $('mapRemoteCall').textContent==='' && $('stationMapLink').style.display!=='none' && $('stationMapOverlay').childElementCount===1"),'previous marker retains its line, no stale position attributed to new speaker')
    p.reload()
    receive_first(p)
    check(p.evaluate("!$('ipv6Toggle').checked && !$('ipv6Audio').checked"),'manual IPv6 opt-out persists')
    p.evaluate("$('ipv6Audio').click()")
    check(p.evaluate("$('ipv6Toggle').checked && nodeConfig().ipv6"),'IPv6 audio switch syncs quick control')
    p.close()

# Mock only the OS and the network edge. Load the same files as the packaged app.
stub="""({ready,login,auto,desktop=true})=>{
  const handlers={};window.ops=[];window.events=handlers;
  if(ready&&auto&&!sessionStorage.getItem('test.vault'))localStorage.setItem('wp-access-completed','2');
  const node={name:'BM_MOCK',address:'127.0.0.1',port:62031};
  if(!sessionStorage.getItem('test.vault')&&!localStorage.getItem('wavepilot-app-full'))localStorage.setItem('wavepilot-app-full',JSON.stringify({
    callsign:ready?'T3STE':'',dmrid:ready?'1234567':'',essid:'02',tgid:'46001',autoConnect:auto,
    selectedHosts:{DMR:node.name},savedNodes:{DMR:node},identityLookupQuery:ready?'1234567':''
  }));
  window.__TAURI__={event:{listen:async(name,fn)=>{handlers[name]=fn;}},core:{invoke:async(name,p={})=>{
    // Simulate persistence across reloads. Actual encryption and SQL are tested in the Rust suite.
    if(name.startsWith('vault_')){
      const v=JSON.parse(sessionStorage.getItem('test.vault')||'null')||
        {settings:{},credentials:{brandmeister:false,radioid:false},rows:{},imported:false};
      const commit=()=>sessionStorage.setItem('test.vault',JSON.stringify(v));
      const snap=()=>({settings:{...(!window.firstInstall?{'wp-device-consent':'1'}:{}),...v.settings},credentials:v.credentials,imported:v.imported});
      if(name==='vault_open'){
        if(window.blockVault)throw Error('test key unavailable');
        return snap();
      }
      if(name==='vault_finish_import'){
        Object.assign(v.settings,p.settings);v.imported=true;commit();return snap();
      }
      if(name==='vault_setting'){
        if(p.value===null)delete v.settings[p.key];else v.settings[p.key]=p.value;
      }
      if(name==='vault_credential'){
        v.credentials[p.service]=p.value!==null;
        window.ops.push([name,{service:p.service,saved:p.value!==null}]);
      }
      if(name==='vault_history_write'){
        if(window.rejectImport&&p.legacy)throw Error('test disk full');
        for(const row of p.rows)if(!p.legacy||!v.rows[row.id])v.rows[row.id]=row;
      }
      if(name==='vault_history_list')return Object.values(v.rows).filter(x=>x.kind===p.kind)
        .sort((a,b)=>b.timestampMs-a.timestampMs).slice(p.offset,p.offset+500);
      if(name==='vault_prune'){
        let removed=0;
        for(const [id,r] of Object.entries(v.rows))if(r.timestampMs<p.cutoff){delete v.rows[id];removed++;}
        commit();return removed;
      }
      commit();return;
    }
    if(name==='export_chunk'){
      if(p.op==='write'){
        if(!p.offset)window.reportData='';
        if(window.reportData.length!==p.offset)throw Error('bad offset');
        window.reportData+=atob(p.content);
      }
      if(p.op==='finish'){
        if(window.reportData.length!==p.size)throw Error('bad size');
        if(window.reportFail)throw Error('disk full');
        return window.reportCancel?false:p.name;
      }
      return true;
    }
    window.ops.push([name,p]);
    if(name==='check_storage')return {data:true,recording:true,directory:'Recordings/'};
    if(name==='shell_state')return {desktop,tray:false,autostart:localStorage.getItem('test.os.start')==='1',maximized:false,pinned:false,login};
    if(name==='set_window_pinned'){
      if(window.pinError)throw new Error('pin rejected');
      if(window.pinIgnored)return !p.enabled;
      return p.enabled;
    }
    if(name==='tdt_region')return ['福建省','厦门市','思明区'];
    if(name==='tdt_registered')return [118.1,24.5];
    if(name==='tdt_tile'){
      const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
      return Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),ch=>ch.charCodeAt(0)).buffer;
    }
    if(name==='amap_region'){
      if(p.key==='test-key')throw 'restType';
      return ['福建省','泉州市','测试区'];
    }
    if(name==='amap_static'){
      if(p.key==='test-key')throw 'restType';
      const canvas=document.createElement('canvas');canvas.width=p.width;canvas.height=p.height;
      return Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),ch=>ch.charCodeAt(0)).buffer;
    }
    if(name==='get_device_resources')return {model:'MOCK-MAINBOARD'};
    if(name==='get_network_info')return {serverIps:[]};
    if(name==='lookup_radioid_user')return {callsign:'T3STE',dmrId:'1234567'};
    if(name==='lookup_brandmeister_profile')return {accountFound:false};
    if(name==='set_autostart'){localStorage.setItem('test.os.start',p.enabled?'1':'0');return p.enabled;}
    if(name==='shell_action'){if(['fullscreen','windowed'].includes(p.action))window.testFull=p.action==='fullscreen';if(/full|windowed/.test(p.action))return !!window.testFull;if(p.action==='toggle')window.testMax=!window.testMax;return !!window.testMax;}
    return {};
  }}};
  Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition:ok=>ok({coords:{latitude:25,longitude:118,accuracy:20}}),watchPosition:()=>1,clearWatch:()=>{}}});
  Object.defineProperty(navigator,'permissions',{value:{query:async()=>({state:'granted'})}});
  Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[]}),enumerateDevices:async()=>[{kind:'audiooutput'}]}});
}"""
def amap_credentials(b):
    from urllib.parse import urlsplit,parse_qs
    from json import dumps
    sdk="""window.AMap={
      Map:class {
        constructor(el,options){window.info=options;if(options.layers)this.setLayers(options.layers);document.getElementById(el).textContent='Map'}
        on(event,fn){
          if(event==='error' && window.rejectKey)setTimeout(()=>fn({info:'INVALID_USER_SCODE test-code test-key'}),5);
          if(event==='complete' && !window.noComplete && !window.rejectKey)setTimeout(fn,10)
        }
        setLayers(layers){window.layerNames=layers.map(l=>l.name)}
        addLayer(layer){if(!window.pins)throw Error('road before imagery');window.layerNames.push(layer.name)}
        clearMap(){} add(items){window.pins=items.length} resize(){} setZoomAndCenter(){} setFitView(){} destroy(){}
        getZoom(){return 11} setZoom(z){window.newZoom=z}
      },TileLayer:{Satellite:class{constructor(){this.name='sat'}},RoadNet:class{constructor(){this.name='road'}}},Marker:class {},Pixel:class {},Polyline:class {},
      Geocoder:class {getAddress(xy,cb){window.geocoded=xy;window.geoCount=(window.geoCount||0)+1;if(window.geoFail){cb('error',window.geoKey?{info:'INVALID_USER_KEY'}:{});return;}setTimeout(()=>cb('complete',{regeocode:{addressComponent:{province:'福建省',city:'泉州市',district:'测试区'}}}),20)}}
    };if(window.geoLate){const Geo=AMap.Geocoder;delete AMap.Geocoder;AMap.plugin=(name,done)=>setTimeout(()=>{AMap.Geocoder=Geo;done()},50)}
    window.wavePilotAmapReady();"""
    frame=(root/'src-tauri/src/amap.html').read_text()
    for mode in ['legacy','paired','empty','error','timeout','bad-code','overseas','geo-fail','geo-key','geo-rest']:
        p=new(b)
        secret='test-code' if mode in ('paired','geo-rest') else ''
        key='' if mode=='empty' else 'test-key'
        p.add_init_script("if(window===top){("+stub+")({ready:false,login:false,auto:false})}")
        requests=[]
        unexpected=[]
        def observe(request):
            url=urlsplit(request.url)
            if url.scheme in ['http','https'] and url.hostname not in ['tauri.localhost','wpmap.localhost','webapi.amap.com','api.open-meteo.com']:
                unexpected.append(url.hostname)
        p.on('request',observe)
        def intercept(route):
            requests.append(urlsplit(route.request.url))
            if mode=='error' and len(requests)==1:
                route.abort()
            else:
                route.fulfill(content_type='application/javascript',body='window.geoLate='+dumps(mode=='paired')+';window.geoFail='+dumps(mode in ('geo-fail','geo-key','geo-rest'))+';window.geoKey='+dumps(mode in ('geo-key','geo-rest'))+';window.noComplete='+dumps(mode=='timeout')+';window.rejectKey='+dumps(mode=='bad-code')+';'+sdk)
        if mode=='paired':
            p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'amap',satellite:'amap'};"))
        p.route('http://wpmap.localhost/map',lambda r:r.fulfill(content_type='text/html',body=frame))
        p.route('https://webapi.amap.com/maps?*',intercept)
        p.goto(app_url)
        p.evaluate("config=>{window.WAVEPILOT_MAP_CONFIG=Object.freeze(config)}",
                   {'amapKey':key,'amapSecurityCode':secret,'amapServiceKey':'service-test' if mode=='geo-rest' else ''})
        if mode=='geo-rest':p.evaluate('legacyJs=true')  # Already in SDK mode, test geocoder fallback.
        if mode=='timeout':
            p.evaluate("""()=>{
              const original=window.setTimeout;
              window.setTimeout=(cb,ms,...args)=>original(cb,ms===12000?650:ms,...args);
            }""")
        if mode=='overseas':
            p.evaluate('()=>{navigator.geolocation.getCurrentPosition=ok=>ok({coords:{latitude:37.5,longitude:-122.1,accuracy:50}})}')
        p.click('#allowGps')
        wait_ui(p,"state.gpsLat!=null&&!$('gpsGate').classList.contains('visible')")
        p.evaluate("navigate('location')")
        if mode in ('empty','error','timeout','bad-code'):
            wait_ui(p,"amapFailure!==''")
            p.evaluate("renderStationMap()")
            check(not unexpected and len(requests)==(0 if mode=='empty' else 1) and
                  p.evaluate("""!amapFrame&&!document.querySelector('#stationMap img') &&
                    $('stationMapStatus').classList.contains('map-failure')"""),'AMap error without switching providers or retry loop: '+mode)
            if mode=='bad-code':
                status=p.locator('#stationMapStatus').text_content()
                check('AMAP_SECURITY_CODE' in status and 'test-code' not in status and 'test-key' not in status, 'AMap distinguishes a mismatched security code without logging secrets')
            if mode!='error':
                p.close()
                continue
            p.evaluate("$('reloadStationMap').click()")
        wait_ui(p,"amapComplete")
        child=p.frame(url='http://wpmap.localhost/map')
        check(len(requests)==(2 if mode=='error' else 1) and
              all(r.netloc=='webapi.amap.com' and parse_qs(r.query)=={
                 'key':[key],'v':['2.0'],'plugin':['AMap.Geocoder'],'callback':['wavePilotAmapReady']} for r in requests)
              and child.evaluate("window._AMapSecurityConfig?.securityJsCode||''")==secret
              and p.evaluate("!window.AMap && $('stationMapSdk').style.display==='block'"),
              'AMap direct SDK request in isolated frame: '+mode)
        if mode=='geo-fail':
            wait_ui(p,"mapOwnPosition.region==='已定位 · 高德地址查询失败'")
            check(child.evaluate("geoCount===2"),'one retry for geocoder service failure')
        elif mode=='geo-key':
            wait_ui(p,"mapOwnPosition.region.includes('Key 无效')")
            check(child.evaluate("geoCount===1"),'no retry for rejected geocoder key')
        else:
            wait_ui(p,"mapOwnPosition.region.includes('泉州市')")
        if mode=='geo-rest':
            check(p.evaluate("ops.filter(([n])=>n==='amap_region').length===1 && !$('localWeatherPlace').textContent.includes('Key')"),'native geocoder fallback after failed JS credential')
        check(not unexpected and child.evaluate("!!window.geocoded") and
              p.evaluate("!document.querySelector('[data-map-layer],#stationMapTiles,.map-service-card')"),
              'AMap alone handles geocoding and map rendering: '+mode)
        p.evaluate("navigate('radio');renderStationMap()")
        wait_ui(p,'amapComplete')
        p.evaluate("$('stationMapZoomIn').click()")
        p.frame(url='http://wpmap.localhost/map').wait_for_function("window.newZoom===12")
        check(not p.evaluate("document.body.innerText.includes('test-key')||document.body.innerText.includes('test-code')"),
              'no credential shown: '+mode)
        if mode=='paired':
            p.click('#mapSatellite')
            wait_ui(p,"amapComplete&&satelliteOn")
            child=p.frame(url='http://wpmap.localhost/map')
            check(child.evaluate("layerNames.join(',')==='sat,road'"),'AMap satellite and road labels')
            child.evaluate("""()=>{AMap.Geocoder=class{
              getLocation(query,cb){if(query==='测试路')cb('complete',{geocodes:[
                {level:'道路',location:{getLng:()=>117.5,getLat:()=>26.3}}]})}
              getAddress(xy,cb){const city=xy[0]<115?'甲市':'乙市';
              setTimeout(()=>cb('complete',{regeocode:{addressComponent:{province:'测试省',city}}}),city==='甲市'?90:10)}
            }}""")
            p.evaluate("""()=>{connected=true;createQsoSession();
              beginRxTalkspurt({sourceId:10,callsign:'AX',lat:26,lon:111,liveQth:'对方 DMR 定位'});
              beginRxTalkspurt({sourceId:11,callsign:'BX',lat:29,lon:119});
            }""")
            wait_ui(p,"recentStations.get('10').point.region.includes('甲市')&&mapRemotePosition.region.includes('乙市')")
            check(p.evaluate("""mapOwnPosition.region.includes('泉州市')&&$('remoteAddressDisplay').textContent.includes('乙市')&&
                  $('stationRoster').textContent.includes('甲市')&&!ops.some(([n])=>n==='amap_region')"""),
                  'JS-only AMap handles independent simultaneous remote lookups')
            p.evaluate("beginRxTalkspurt({sourceId:12,callsign:'CX',registeredQth:'测试路 · Fujian · China'})")
            wait_ui(p,"mapRemotePosition?.xy?.[0]===117.5")
            wait_ui(p,"mapRemotePosition?.region==='登记地 · 测试省 · 乙市'")
            check(p.evaluate("mapRemotePosition.qth==='测试路 · Fujian · China'&&!ops.some(([n])=>n==='amap_registered'||n==='amap_region')"),
                  'JS-only forward geocoding retains the full registry entry')
            p.click('#mapSatellite')
            wait_ui(p,"amapComplete&&!satelliteOn")
        p.close()


    # V2 imagery stalls. Only the compatibility imagery loads. No road overlay can invalidate it.
    p=new(b)
    p.add_init_script("if(window===top){("+stub+")({ready:false,login:false,auto:false})}")
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'amap',satellite:'amap',amapServiceKey:'rest',amapKey:'js',amapJs:true}"))
    p.route('http://wpmap.localhost/map',lambda r:r.fulfill(content_type='text/html',body=frame))
    versions=[]
    blocked='2.0'
    def satellite(route):
        v=parse_qs(urlsplit(route.request.url).query)['v'][0]
        versions.append(v)
        code='window.noComplete='+dumps(v==blocked)+';'+sdk.replace('window.layerNames.push(layer.name)',"throw Error('road unavailable')")
        route.fulfill(content_type='application/javascript',body=code)
    p.route('https://webapi.amap.com/maps?*',satellite)
    p.goto(app_url)
    p.click('#allowGps')
    wait_ui(p,'amapComplete')
    p.evaluate("""()=>{
      const set=window.realTimeout=window.setTimeout;
      window.setTimeout=(cb,ms,...args)=>set(cb,ms===12000?750:ms,...args);
    }""")
    p.click('#mapSatellite')
    wait_ui(p,"satelliteOn&&amapComplete&&roadWarning")
    check(versions==['1.4.15'],'working satellite renderer is requested first')
    p.click('#mapSatellite')
    wait_ui(p,"!satelliteOn&&amapComplete")
    blocked='1.4.15'
    p.click('#mapSatellite')
    wait_ui(p,"satelliteOn&&satellitePreview&&satellitePreview.naturalWidth>0")
    wait_ui(p,"satelliteOn&&amapComplete&&roadWarning")
    check(versions==['1.4.15','1.4.15','2.0'] and p.evaluate("!satellitePreview&&!amapFrame.style.pointerEvents"),'AMap satellite timeout retries imagery, road failure leaves imagery visible')
    p.click('#mapSatellite')
    wait_ui(p,"!satelliteOn&&amapComplete")
    p.click('#mapSatellite')
    wait_ui(p,"satelliteOn&&amapComplete")
    check(versions[-2:]==['2.0','2.0'] and len(versions)==4,'reuses successful satellite path within the session')
    p.click('#mapSatellite')
    wait_ui(p,"!satelliteOn&&amapComplete")
    # Most tiles are there, one hangs: "complete" never comes, the imagery is shown all the same.
    tiles=[]
    def tile(route):
        tiles.append(route.request.url)
        route.fulfill(content_type='image/gif',body=__import__('base64').b64decode('R0lGODlhAQABAAAAACw='))
    p.route('https://webst01.is.autonavi.com/**',tile)
    p.unroute('https://webapi.amap.com/maps?*')
    def partial(route):
        versions.append(parse_qs(urlsplit(route.request.url).query)['v'][0])
        route.fulfill(content_type='application/javascript',body='window.noComplete=true;for(let i=0;i<5;i++)new Image().src="https://webst01.is.autonavi.com/appmaptile?x="+i;'+sdk)
    p.route('https://webapi.amap.com/maps?*',partial)
    p.evaluate("()=>{window.setTimeout=window.realTimeout}")
    count=len(versions)
    p.click('#mapSatellite')
    wait_ui(p,"satelliteOn&&!!amapFrame&&!!satellitePreview")
    check(p.evaluate("(()=>{const f=getComputedStyle(amapFrame);return f.opacity==='1'&&satellitePreview.style.zIndex==='1'})()"),'satellite page is never transparent, the old picture lies on it')
    p.wait_for_timeout(3000)
    wait_ui(p,"satelliteOn&&amapComplete&&!satellitePreview")
    check(len(versions)==count+1 and len(tiles)==5,'one hanging tile does not hold the satellite imagery back')
    p.close()

def client_fixes(b):
    p=new(b,1340,810)
    p.add_init_script("if(window===top){("+stub+")({ready:false,login:false,auto:false});"+"""
        localStorage.clear();
        const original=window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke=async(name,args={})=>{
          if(name==='get_public_ip')return window.noIp?null:args.ipv6?'2400:3200::1':'1.1.1.1';
          if(name==='get_network_info')return {localIpv4:'192.168.200.102',serverIps:['192.168.0.2']};
          if(name==='sync_hosts'){
            if(!window.allowSync)throw Error('Offline');
            return {hosts:[{name:'SYNCED',address:'radio.example.org',port:62031}]};
          }
          return original(name,args);
        }
    }""")
    p.route('https://api.open-meteo.com/**',lambda r:r.fulfill(json={'current':{'temperature_2m':19.6,'weather_code':1}}))
    p.goto(app_url)
    p.click('#allowGps')
    wait_ui(p,'launchAttempted&&!addressQuery&&!!networkInfo.publicIpv4')
    check(p.evaluate("localIpText()==='IPv4 1.1.1.1 · IPv6 2400:3200::1'"),'public v4/v6 used instead of interface addresses')
    p.evaluate("events['wavepilot-network-info']({payload:{local_ipv4:'192.168.200.102'}})")
    check('192.168.' not in p.locator('#ownIpDisplay').text_content(),'local IP events cannot overwrite public addresses')
    p.evaluate("window.noIp=true;$('refreshPublicIp').click()")
    wait_ui(p,'!addressQuery')
    check(p.locator('#ownIpDisplay').text_content()=='暂不可用','no LAN fallback on public query error')
    wait_ui(p,"$('localWeatherTemp').textContent==='20°C'")
    check('更新于' in p.locator('#localWeatherSource').text_content() and 'Open-' not in p.locator('#weatherStrip').text_content() and '接口' not in p.locator('#weatherStrip').text_content(),'weather only shows time and conditions')
    check(p.locator('#connectButton svg path').count()==1 and p.locator('.host-field button svg path').count()==1,'font-independent SVG connection buttons')
    check(p.evaluate("MODES.filter(m=>m!=='IAX').every(m=>allHosts(m).length>0)&&!allHosts('IAX').length&&!selectedHost()"),'offline hosts for nine protocols and no automatic node choice')
    p.evaluate("navigate('servers')")
    p.fill('#serverSearch','4602')
    check('BM_4602_China' in p.locator('#serverRows').inner_text(),'search built-in BM China')
    p.fill('#serverSearch','')
    p.evaluate('window.scrollTo({top:900,behavior:"instant"})')
    p.wait_for_timeout(300)
    check(p.evaluate("window.scrollY>100&&$('windowBar').getBoundingClientRect().top===0&&getComputedStyle($('windowBar')).position==='fixed'"),'window bar remains fixed after scrolling')
    p.evaluate("window.allowSync=true; syncServers('DMR')")
    check(p.evaluate("allHosts('DMR').some(h=>h.name==='SYNCED')&&allHosts('DMR').some(h=>h.name==='BM_4602_China')"),'remote directory merges with local choices')
    p.evaluate("window.allowSync=false;syncServers('DMR')")
    check(p.evaluate("allHosts('DMR').some(h=>h.name==='SYNCED')"),'failed refresh keeps previous directory')
    p.evaluate("navigate('accounts');$('accountCallsign').value='T3STE';lookupBrandMeisterProfile()")
    wait_ui(p,'!brandMeisterLookupBusy')
    check(p.locator('#bmHotspotStatus').text_content()=='仅查询公开资料' and not p.locator('#bmApiKey').is_visible(),'public profile does not require a token')
    p.locator('.bm-options summary').click()
    p.fill('#bmApiKey','fixture-bm-secret')
    p.click('#readBmProfile')
    wait_ui(p,"ops.some(([name,args])=>name==='lookup_brandmeister_profile'&&args.useSaved===true)")
    p.evaluate('persist()')
    check(not p.evaluate("JSON.stringify(localStorage).includes('fixture-bm-secret')"),'hotspot token kept out of WebView preferences')
    p.close()


def storage_upgrade_and_clear(b):
    p=new(b,1440,900)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false});'+"""
        if(!sessionStorage.getItem('test.vault'))window.blockVault=true;
    """)
    p.goto(app_url)
    p.locator('#vaultRetry').wait_for()
    check(p.evaluate("!storage.ready && !ops.length && localStorage.getItem('wavepilot-app-full')!==null"),
          'locked vault blocks app startup and leaves the old settings intact')
    p.evaluate("""async()=>{
      const now=Date.now();
      localStorage.setItem('unrelated','keep');
      localStorage.setItem('wavepilot-history-fallback-v1',JSON.stringify({server:[
        {id:'old-fallback',time:'old',kind:'server',message:'fallback-line',timestampMs:now,level:'INFO'}]}));
      await new Promise((ok,fail)=>{
        const req=indexedDB.open('wavepilot-history',2);
        req.onupgradeneeded=()=>req.result.createObjectStore('history',{keyPath:'id'});
        req.onsuccess=()=>{
          const db=req.result,tx=db.transaction('history','readwrite');
          for(let i=0;i<205;i++)tx.objectStore('history').put({
            id:'old-'+i,time:'old',kind:'system',message:'archive-line-'+i,timestampMs:now-i,level:'INFO'});
          tx.oncomplete=()=>{db.close();ok();};tx.onabort=fail;
        };
      });
      window.blockVault=false;window.rejectImport=true;
    }""")
    p.click('#vaultRetry')
    wait_ui(p,"$('vaultMessage').textContent.includes('test disk full')")
    check(p.evaluate("!storage.ready&&!!localStorage.getItem('wavepilot-history-fallback-v1')")
          and p.evaluate("async()=> (await indexedDB.databases()).some(db=>db.name==='wavepilot-history')"),
          'failed migration retains IndexedDB and localStorage for retry')
    p.evaluate('window.rejectImport=false')
    p.click('#vaultRetry')
    wait_ui(p,"storage.ready&&logs.system.filter(x=>x.id.startsWith('old-')).length===205&&logs.server.some(x=>x.id==='old-fallback')")
    check(p.evaluate("""async()=>!(await indexedDB.databases()).some(db=>db.name==='wavepilot-history')&&
        localStorage.getItem('unrelated')==='keep'&&!localStorage.getItem('wavepilot-history-fallback-v1')&&
        !localStorage.getItem('wavepilot-app-full')"""),'multi-batch import and cleanup only after both databases commit')
    p.click('#allowGps')
    wait_ui(p,"launchAttempted&&pendingWrites.size===0")
    p.evaluate("""async()=>{
      navigate('logs');addSystem('line-before-clear');addServerLog('server-not-hidden');
      await storage.flush();window.beforeClear=JSON.parse(sessionStorage.getItem('test.vault')).rows;
    }""")
    p.click('#clearLogView')
    check(p.evaluate("""!$('logConsole').querySelector('.log-line')&&
      JSON.stringify(beforeClear)===JSON.stringify(JSON.parse(sessionStorage.getItem('test.vault')).rows)"""),
      'clear view does not mutate persistent records')
    p.evaluate("addSystem('line-after-clear')")
    wait_ui(p,"$('logConsole').querySelectorAll('.log-line').length===1")
    check('line-after-clear' in p.locator('#logConsole').inner_text(),'new log rows appear after clear')
    p.click('#logTabs [data-log="server"]')
    check('server-not-hidden' in p.locator('#logConsole').inner_text(),'clear is scoped to one category')
    p.click('#logTabs [data-log="system"]')
    p.set_viewport_size({'width':360,'height':760})
    check(p.evaluate("document.querySelector('.log-actions').scrollWidth<=document.querySelector('.log-actions').clientWidth+1"),'clear and restore fit narrow window')
    p.click('#restoreLogView')
    check('line-before-clear' in p.locator('#logConsole').inner_text(),'restore returns hidden logs')
    p.click('#clearLogView')
    p.set_viewport_size({'width':1440,'height':900})
    p.evaluate("navigate('accounts')")
    p.fill('#radioIdApiToken','fixture-radio-token')
    p.click('#radioidSave')
    p.click('.bm-options summary')
    p.fill('#bmApiKey','fixture-brand-key')
    p.click('#brandmeisterSave')
    wait_ui(p,"storage.credentials.radioid&&storage.credentials.brandmeister&&pendingWrites.size===0")
    check(p.evaluate("""!$('bmApiKey').value&&!$('radioIdApiToken').value&&
      !/fixture-radio-token|fixture-brand-key/.test(JSON.stringify([localStorage,sessionStorage,logs,ops]))"""),
      'both credentials saved without copying values to preferences or logs')
    p.reload()
    wait_ui(p,"storage.ready&&logs.system.some(x=>x.message==='line-before-clear')&&!!$('allowGps').onclick")
    check(p.evaluate("""storage.credentials.radioid&&storage.credentials.brandmeister&&
      !$('bmApiKey').value&&!$('radioIdApiToken').value&&hiddenLogs.size===0"""),
      'reload restores credential status and log visibility')
    p.click('#allowGps')
    wait_ui(p,'launchAttempted')
    p.evaluate("navigate('accounts');$('identityLookupQuery').value='T3STE';lookupRadioIdentity(false)")
    wait_ui(p,"!radioIdentityLookupBusy&&['lookup_radioid_user','lookup_brandmeister_profile'].every(cmd=>ops.some(([n,a])=>n===cmd&&a.useSaved))")
    p.click('#radioidRemove')
    p.click('#closeComponent')
    check(p.evaluate('storage.credentials.radioid'),'cancel preserves previously stored API token')
    p.click('#radioidRemove')
    p.click('#confirmCredentialDelete')
    wait_ui(p,"!storage.credentials.radioid&&pendingWrites.size===0")
    p.reload()
    wait_ui(p,'storage.ready')
    check(p.evaluate('!storage.credentials.radioid&&storage.credentials.brandmeister'),
          'deleting one credential persists without deleting the other')
    wait_ui(p,"launchAttempted&&state.callsign==='T3STE'&&!$('gpsGate').classList.contains('visible')")
    p.evaluate("navigate('servers')")
    p.fill('#newHostName','QA-Local')
    p.fill('#newHostAddress','qa.invalid')
    p.fill('#newHostPort','62031')
    p.click('#addServer')
    p.fill('#serverSearch','QA-Local')
    p.locator('#serverRows .delete-node').click()
    p.click('#confirmDeleteNode')
    wait_ui(p,"!allHosts('DMR').some(n=>n.name==='QA-Local')&&pendingWrites.size===0")
    p.reload()
    wait_ui(p,'storage.ready&&!restoring')
    check(p.evaluate("!allHosts('DMR').some(n=>n.name==='QA-Local')&&!storage.getItem('wavepilot-app-full').includes('QA-Local')"),'deleted manual host cannot reappear from saved selection on restart')
    p.close()


def storage_and_about(b):
    p=client(b,1440,900)
    p.evaluate("navigate('about')")
    check(p.evaluate("""!document.querySelector('#localFolders,#openInstallFolder,#openDataFolder,#installFolderPath,#dataFolderPath')&&
          !/安装目录|数据目录|本机文件/.test($('page-about').textContent)"""),'about omits both folder paths and launch buttons')
    p.locator('#fontScale').fill('150')
    wait_ui(p,"state.fontScale===150&&$('fontValue').textContent==='150%'&&getComputedStyle(document.documentElement).fontSize==='24px'")
    check(p.evaluate("JSON.parse(storage.getItem('wavepilot-app-full')).fontScale===150"),'font size persisted')
    p.reload()
    receive_first(p)
    p.evaluate("navigate('about')")
    wait_ui(p,"$('fontScale').value==='150'&&getComputedStyle(document.documentElement).fontSize==='24px'")
    p.set_viewport_size({'width':360,'height':700})
    check(p.evaluate("['fontReset','fontScale','fontValue'].every(id=>$(id).getBoundingClientRect().right<=360)"),'font controls fit narrow screen after restart at 150%')
    p.click('#fontReset')
    check(p.evaluate("state.fontScale===100&&getComputedStyle(document.documentElement).fontSize==='16px'"),'restore font size')
    check(p.locator('#storageLicense').count()==0 and '天气数据来自' not in p.locator('#page-about').inner_text(),'clean about page')
    p.set_viewport_size({'width':360,'height':700})
    for lang in ('en','zh-TW','zh-CN'):
        p.evaluate("lang=>{state.language=lang;applyLanguage()}",lang)
        check(p.evaluate("""!document.querySelector('#localFolders') &&
          !/Open data folder|Open installation folder|開啟資料目錄|開啟安裝目錄|打开数据目录|打开安装目录/.test($('page-about').textContent)"""),
          'changing language leaves directory controls absent: '+lang)
    p.evaluate("""()=>{
        $('radioIdApiToken').value='test-token';$('bmApiKey').value='test-bm-api';
        $('bmPassword').value='test-secret';persist();
    }""")
    wait_ui(p,'pendingWrites.size===0')
    check(p.evaluate("""async()=>{
        const raw=storage.getItem('wavepilot-app-full'),conf=JSON.parse(raw);
        const db=JSON.parse(sessionStorage.getItem('test.vault'));
        const list=await loadHistoryRecords('qso'),segments=await loadHistoryRecords('qso-segment');
        return conf.callsign==='T3STE'&&conf.dmrid==='1234567'&&conf.tgid==='46001'&&
           !Object.hasOwn(conf,'gpsLat')&&!Object.hasOwn(conf,'gpsLon')&&
           db.imported&&!localStorage.getItem('wavepilot-app-full')&&list.length&&segments.length&&
           !/test-secret|test-token|test-bm-api/.test(JSON.stringify([localStorage,db,list,segments]));
    }"""),'preferences exclude exact position, typed secrets excluded from logs')
    p.close()

def permission_routes(b):
    for width,desktop in [(1366,True),(1024,False),(390,False)]:
        p=client(b,width,850,desktop)
        if width<=700:
            p.click('.mobile-more-item')
            p.click('.more-card[data-page=permissions]')
        else:
            p.click('.nav-item[data-page=permissions]')
        wait_ui(p,"currentPage==='permissions'&&$('accessResults').childElementCount>=8")
        check(p.locator('#accessRefresh').is_visible() and
              p.evaluate("$('accessCard').getBoundingClientRect().right<=innerWidth"),'permission page reachable '+str(width))
        p.evaluate("navigate('about')")
        for img in p.locator('.qr-grid img').all():
            img.click()
        check(p.url==app_url and len(p.context.pages)==1 and p.evaluate("!ops.some(o=>o[0].includes('open_url'))"),'QR images stay in app '+str(width))
        p.close()

def map_policy(b):
    for mode in ('amap','tianditu','both'):
      for sat in ('none','amap','tianditu','both'):
        p=new(b,393 if sat=='both' else 1360,820)
        p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
        conf=dict(provider=mode,satellite=sat)
        if mode!='amap':conf['tdtKey']='tdt-fixture'
        if mode!='tianditu':conf['amapKey']='amap-fixture'
        p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body='window.WAVEPILOT_MAP_CONFIG=Object.freeze('+json.dumps(conf)+');'))
        p.goto(app_url);p.click('#allowGps')
        wait_ui(p,'launchAttempted')
        assert p.locator('#mapProvider').is_visible()==(mode=='both')
        if mode!='tianditu':
            wait_ui(p,'amapComplete')
            assert p.locator('#mapSatellite').is_visible()==(sat in ('both','amap'))
            assert p.evaluate("activeMap==='amap'&&!ops.some(([n])=>n.startsWith('tdt_'))")
        if mode=='both':p.select_option('#mapProvider','tianditu')
        if mode!='amap':
            wait_ui(p,"mapOwnPosition.region.includes('思明区')&&tiles.size&&[...tiles.values()].every(t=>t.loaded)")
            assert p.evaluate("['vec','cva'].every(l=>ops.some(([n,a])=>n==='tdt_tile'&&a.layer===l))")
            assert p.locator('#mapSatellite').is_visible()==(sat in ('both','tianditu'))
            if sat in ('both','tianditu'):
                p.click('#mapSatellite')
                wait_ui(p,"['img','cia'].every(l=>ops.some(([n,a])=>n==='tdt_tile'&&a.layer===l))")
            if mode=='tianditu':
                p.evaluate("""async()=>{connected=true;displayedStation='test';await showRegistered({key:'test',registeredQth:'厦门市'});}""")
                assert p.evaluate("mapRemotePosition.lon===118.1&&!ops.some(([n])=>n.startsWith('amap_'))&&!amapFrame")
            else:
                p.select_option('#mapProvider','amap');wait_ui(p,"amapComplete&&tiles.size===0")
        check(True,'map selection '+mode+' satellite '+sat)
        p.close()

def single_key_map(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.goto(app_url)
    p.evaluate("window.WAVEPILOT_MAP_CONFIG={amapKey:'web-service-only'}")
    p.click('#allowGps')
    wait_ui(p,"amapComplete&&mapOwnPosition.region.includes('泉州市')")
    check(p.evaluate("""!amapFrame&&!!document.querySelector('.rest-map')&&
         ['amap_region','amap_static'].every(n=>ops.some(([cmd,a])=>cmd===n&&a.key==='web-service-only'))"""),'single Web Service key for AMap raster and reverse geocoding')
    p.evaluate("$('stationMapZoomIn').click()")
    wait_ui(p,"amapComplete&&ops.some(([n,a])=>n==='amap_static'&&a.zoom===12)")
    check(p.evaluate("$('stationMapStatus').hidden"),'no loaded overlay')
    p.locator('#stationMap').scroll_into_view_if_needed()
    box=p.locator('#stationMap').bounding_box()
    x,y=box['x']+70,box['y']+60
    p.mouse.move(x,y);p.mouse.down();p.mouse.move(x+45,y+23,steps=6)
    wait_ui(p,"stationMapState.dragging&&document.querySelector('.rest-map')?.style.transform.includes('translate3d')")
    p.mouse.up()
    wait_ui(p,"amapComplete&&!stationMapState.dragging")
    p.click('#gridView')
    check(p.evaluate("""!amapFrame&&!document.querySelector('.rest-map')&&
        $('stationMap').classList.contains('grid-only')&&!!document.querySelector('.station-map-marker.own')"""),'standalone position view without map imagery')
    p.click('#gridView')
    wait_ui(p,"amapComplete&&!!document.querySelector('.rest-map')")
    p.evaluate("navigate('accounts')")
    check(p.evaluate("$('profileDescription').value==='WavePilot'&&!document.querySelector('.qr-grid a,.qr-grid [data-external-url]')"),'fixed description and inert QR images')
    check(p.evaluate("weatherCodeText['zh-CN'][51]==='轻微细雨'&&Object.keys(weatherCodeText.en).length===28"),'complete weather vocabulary')
    p.close()

def tray_panel(b):
    ctx=b.new_context(viewport={"width":1440,"height":960})
    p=ctx.new_page()
    p.route("**/*",lambda r:r.abort())
    p.route("http://tauri.localhost/**",app_asset)
    p.add_init_script("("+stub+")({ready:true,login:false,auto:true})")
    p.goto(app_url)
    receive_first(p)
    p.evaluate("events['tray-command']({payload:'pin'})")
    wait_ui(p,"shell.pinned && !pinBusy")
    for target in ('servers','qso','logs','radio'):
        p.evaluate("target=>events['tray-command']({payload:target})",target)
        wait_ui(p,"currentPage==='"+target+"'")
    p.evaluate("events['tray-command']({payload:'permissions'})")
    wait_ui(p,"currentPage==='permissions'&&$('accessResults').childElementCount>=8")
    check(p.evaluate("$('accessResults').textContent.includes('麦克风')"),'permissions via tray')
    p.evaluate("dmrReady=true;paintDmr();hearDmr('rx',{sourceId:4613253,destinationId:$('tgidInput').value,callsign:'T3STB'})")
    check(p.evaluate("!$('pttButton').disabled&&$('tgRecentCount').textContent==='1'&&$('tgLiveCount').textContent==='1'"),'PTT remains available during RX')
    p.evaluate("closeQsoSegment('end');paintDmr();hearDmr('end',{sourceId:4613253,destinationId:$('tgidInput').value})")
    check(p.evaluate("!$('pttButton').disabled&&$('tgLiveCount').textContent==='0'"),'DMR ready after RX ends')
    p.keyboard.press("F1");p.keyboard.press("F2")
    check(p.evaluate("currentPage==='permissions'&&!document.querySelector('kbd,.nav-count,.nav-item .live-dot')"),'no menu shortcuts or badges')
    p.click('#accessLan')
    check(p.evaluate("$('accessHelp').textContent.includes('防火墙')"),'manual LAN help')
    p.check('#accessIp')
    wait_ui(p,"storage.getItem('wavepilot-ip-fallback-consent')==='1'")
    p.evaluate("""()=>{
      navigate('radio');
      navigator.mediaDevices.getUserMedia=async()=>{
        const ctx=window.fakeMic=new AudioContext(),osc=ctx.createOscillator(),out=ctx.createMediaStreamDestination();
        osc.connect(out);osc.start();await ctx.resume();return out.stream;
      };
    }""")
    p.click('#pttButton')
    wait_ui(p,"ops.some(([n,a])=>n==='dmr_pcm'&&a.pcm.length===480&&a.pcm.some(Boolean))")
    p.evaluate("handleLink({event:'tx',token:linkToken,data:{sourceId:1234567,destinationId:46001}})")
    check(p.evaluate("transmitting&&activeQsoSegment.direction==='TX'"),'Web Audio capture and acknowledged TX')
    p.click('#pttButton')
    wait_ui(p,"!capture&&!transmitting&&ops.some(([n,a])=>n==='dmr_pcm'&&!a.pcm.length)")
    p.evaluate("fakeMic.close()")
    p.evaluate("""async()=>{
        const old=window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke=async(n,a)=>{
          if(n==='record_pcm'){window.wav=a;return 'Recordings/'+a.name+'.wav'}
          if(n==='amap_registered')return [118.21,25.17];
          return old(n,a);
        };
        window.WAVEPILOT_MAP_CONFIG={amapKey:'test'};
        $('recordToggle').checked=true;$('recordDownlink').checked=true;
        const send=(event,data)=>handleLink({token:linkToken,event,data});
        send('rx',{sourceId:12345,destinationId:46001,streamId:'voice',callsign:'TEST1',registeredQth:'Test City'});
        await new Promise(r=>setTimeout(r,10));
        window.usedFallback=mapRemotePosition?.source==='登记地估算';
        send('position',{sourceId:12345,streamId:'voice',lat:25.25,lon:118.5,accuracyMeters:20,deviceModel:'TestRig',liveQth:'GPS'});
        send('pcm',{samples:Array(480).fill(23)});
        send('end',{sourceId:12345,streamId:'voice'});
        await writing;
    }""")
    check(p.evaluate("usedFallback&&mapRemotePosition.lat===25.25&&qsoSegments[0].remoteFix.includes('纬度 25.250000')&&qsoSegments[0].localFix.includes('经度')&&qsoSegments[0].device==='TestRig'"),'registered map fallback, live override and labelled coordinates')
    check(p.evaluate("wav.finish&&wav.pcm.length===480&&wav.name.includes('RX-TEST1')&&qsoSegments[0].recordingStatus.endsWith('.wav')"),'RX WAV flush and contact path')
    panel=p.context.new_page()
    panel.route('http://tauri.localhost/**',app_asset)
    panel.add_init_script("window.__TAURI__={core:{invoke:async(n,p)=>window.last=p.action}}")
    panel.set_viewport_size({'width':330,'height':356})
    panel.goto('http://tauri.localhost/tray.html')
    wait_ui(panel,"document.getElementById('state').textContent==='已连接'")
    check(panel.evaluate("document.body.scrollHeight<=356&&document.querySelector('footer').getBoundingClientRect().bottom<=356&&document.getElementById('node').textContent==='BM_MOCK'"),'tray status and capsule actions fit')
    panel.click('[data-go=logs]')
    check(panel.evaluate("window.last==='tray-logs'"),'tray navigation IPC')
    panel.close()
    ctx.close()

def pinning(b):
    p=new(b,360,680)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.goto(app_url)
    pin=p.locator('#winPin')
    pin.wait_for()
    check(p.evaluate("!shell.pinned && !ops.some(o=>o[0]==='set_window_pinned') && $('winPin').getBoundingClientRect().left>=$('dragSurface').querySelector('b').getBoundingClientRect().right"),'desktop default and narrow title bar')
    p.evaluate('window.pinError=true')
    pin.click()
    wait_ui(p,'!pinBusy')
    check(p.evaluate("!shell.pinned && storage.getItem(pinKey)===null && $('toastRegion').textContent.includes('pin rejected')"),'failed pin keeps previous setting')
    p.evaluate('window.pinError=false;window.pinIgnored=true')
    pin.click()
    wait_ui(p,'!pinBusy')
    check(p.evaluate("!shell.pinned && storage.getItem(pinKey)===null"),'unconfirmed pin is not saved')
    p.evaluate('window.pinIgnored=false')
    pin.press('Space')
    wait_ui(p,"shell.pinned && !pinBusy")
    check(p.evaluate("storage.getItem(pinKey)==='1' && $('winPin').title==='取消置顶' && ops.filter(o=>o[0]==='set_window_pinned').at(-1)[1].enabled"),'pin from keyboard persists after confirmation')
    p.reload()
    wait_ui(p,'shell.pinned && !pinBusy')
    check(p.evaluate("ops.filter(o=>o[0]==='set_window_pinned'&&o[1].enabled).length===1 && !connected"),'restore pinned on startup without login')
    p.click('#winMax');p.click('#winMin');p.click('#winClose');p.click('#exitNo')
    p.evaluate("events['shell-restored']()")
    wait_ui(p,'!pinBusy')
    check(p.evaluate("shell.pinned && ops.filter(o=>o[0]==='set_window_pinned'&&o[1].enabled).length===2 && ops.some(o=>o[1].action==='hide')"),'reapply after restoring hidden window')
    pin.click()
    wait_ui(p,'!pinBusy')
    check(p.evaluate("!shell.pinned && storage.getItem(pinKey)==='0' && ops.some(o=>o[0]==='set_window_pinned'&&!o[1].enabled)"),'unpin native request and save')
    p.reload()
    pin.wait_for()
    check(p.evaluate("!shell.pinned && !ops.some(o=>o[0]==='set_window_pinned')"),'unpin survives restart')
    p.close()

def native(b):
    import json
    for ready,login,auto in [(True,True,True),(True,False,True),(False,False,True),(True,False,False)]:
        page=new(b)
        page.add_init_script('('+stub+')('+json.dumps(dict(ready=ready,login=login,auto=auto))+')')
        page.goto(app_url)
        wait_ui(page,"window.events['radio-link']!==undefined")
        page.wait_for_timeout(400)
        if not ready or not auto:
            if page.locator('#gpsGate').is_visible():page.click('#allowGps')
            page.wait_for_timeout(350)
            check(page.evaluate("!connected&&!connecting&&!ops.some(o=>o[0]==='start_link')"),'no start on incomplete credentials or disabled setting')
            page.close();continue
        wait_ui(page,"ops.some(o=>o[0]==='start_link')")
        check(page.evaluate("connecting&&!connected&&!activeQsoSession&&ops.filter(o=>o[0]==='start_link').length===1&&ops.find(o=>o[0]==='start_link')[1].config.target==='46001'"),f'one login request before server ACK (login={login})')
        page.evaluate("events['radio-link']({payload:{event:'online',token:linkToken}})")
        page.evaluate("events['radio-link']({payload:{event:'rx',token:linkToken,data:{sourceId:'4613253',destinationId:81,gatewayId:456,streamId:'55',info:'Slot2 Group fe'}}})")
        check(page.evaluate("connected && activeQsoSegment.gatewayId==='456' && $('pttButton').disabled"),'native bridge handles ACK and RX')
        page.evaluate("""()=>{
          for(const [streamId,info] of [['55','Slot2 Group ff'],['55','Slot2 Group 00'],['54','Slot1 Group 12']]){
            events['radio-link']({payload:{event:'frame',token:linkToken,data:{sourceId:4613253,destinationId:81,gatewayId:456,streamId,info}}});
          }
        }""")
        check(page.evaluate("activeQsoSession.segmentCount===1 && $('remoteInfo').textContent==='Slot2 Group 00'"),'frame wrap and stale frame keep a single segment')
        page.evaluate("events['radio-link']({payload:{event:'end',token:linkToken,data:{sourceId:4613253,streamId:'55'}}})")
        check(page.evaluate("!activeQsoSegment && qsoSegments[0].info==='Slot2 Group 00'"),'last frame saved in history')
        page.locator('#autoStartRow').click()
        page.evaluate("events['shell-close']()")
        page.click('#exitNo')
        check(page.evaluate("connected && ops.some(o=>o[0]==='shell_action'&&o[1].action==='hide') && ops.some(o=>o[0]==='set_autostart'&&o[1].enabled)"),'native tray and OS startup bridge')
        page.click('#connectButton')
        page.evaluate("navigate('accounts')")
        page.fill('#bmPassword','local-test-key')
        page.locator('label:has(#rememberSecret)').click()
        page.click('#saveAccounts')
        check(page.evaluate("ops.some(o=>o[0]==='store_secret')&&!JSON.stringify(localStorage).includes('local-test-key')"),'credential vault request, no plaintext in settings')
        page.click('#winClose');page.click('#exitYes')
        wait_ui(page,"ops.some(o=>o[0]==='shell_action'&&o[1].action==='quit')")
        check(page.evaluate("!connected && !pendingWrites.size"),'quit flushes writes')
        page.close()
def render_budget(b):
    p=client(b)
    p.evaluate("""()=>{
      window.clears=0;
      const clear=CanvasRenderingContext2D.prototype.clearRect;
      CanvasRenderingContext2D.prototype.clearRect=function(...args){
        if(this.canvas.id==='voiceCanvas')clears++;
        return clear.apply(this,args);
      };
      window.rebuilt=0;
      const render=renderLogs;renderLogs=()=>{rebuilt++;return render()};
    }""")
    for tab in ('radio','about'):
        p.evaluate("name=>navigate(name)",tab)
        p.wait_for_timeout(450)
        if tab=="radio":p.locator("#voiceCanvas").scroll_into_view_if_needed()
        p.wait_for_timeout(250)
        p.evaluate("clears=0")
        p.wait_for_timeout(800)
        check(p.evaluate("clears===0"),tab+' has no recurring idle waveform redraw')
    p.evaluate("for(let i=0;i<30;i++)addSystem('fixture log '+i)")
    p.wait_for_timeout(150)
    check(p.evaluate("rebuilt===0"),'hidden logs stay off the rendering path')
    p.evaluate("navigate('logs')")
    check('fixture log 29' in p.inner_text('#logConsole'),'log panel catches up when opened')
    p.evaluate("navigate('radio')")
    p.wait_for_timeout(350)
    p.locator('#voiceCanvas').scroll_into_view_if_needed()
    wait_ui(p,"!drawWave.offscreen")
    p.wait_for_timeout(200)
    p.evaluate("clears=0;rxTime=performance.now();rxMeter=.6;wakeWave()")
    wait_ui(p,"clears>=2")
    wait_ui(p,"$('outputMeterText').textContent==='0%'")
    p.close()

def updates(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+"""
    window.result={status:'new',latest:'27.01.01.0101',version:'27.101.101',action:'install',notes:'<img src=x onerror="alert(1)">',platform:'windows-x86_64'};
    const native=window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke=async(name,args)=>{
      const fallback=await native(name,args);
      if(name==='app_update_info')return {repository:'example/WavePilot',signed:true};
      if(name==='check_app_update'){
        if(window.offline)throw Error('无法连接 GitHub');
        return window.result;
      }
      if(name==='prepare_app_update'){
        if(window.rejectSignature)throw Error('验签失败');
        if(window.delay)await new Promise((resolve,reject)=>{window.finish=resolve;window.stop=reject});
        return {status:'ready',size:2097152,file:result.action==='install'?'WavePilot.exe':'WavePilot.apk'};
      }
      if(name==='cancel_app_update'){window.stop(Error('cancel'));return true;}
      if(name==='install_app_update'){
        return args.method==='save'?'Downloads/WavePilot.apk':'已启动安装程序';
      }
      return fallback;
    };
    """)
    p.goto(app_url)
    wait_ui(p,"ops.some(o=>o[0]==='start_link')")
    p.evaluate("events['radio-link']({payload:{event:'online',token:linkToken}})")
    p.click('.nav-item[data-page=about]')
    p.wait_for_selector('#appUpdateDialog[open]')
    check(p.locator('#autoAppUpdates').is_checked() and not p.locator('#appUpdateSource').count(),'auto on, update source hidden')
    check(not p.locator('#appUpdateNotes img').count() and '<img' in p.inner_text('#appUpdateNotes'),'updater renders release notes as plain text')
    p.click('#postponeUpdate')
    wait_ui(p,"!$('appUpdateDialog').open")
    p.wait_for_timeout(90)
    p.evaluate("dispatchEvent(new Event('online'))")
    p.wait_for_timeout(100)
    check(p.evaluate("!$('appUpdateDialog').open&&!ops.some(o=>o[0]==='prepare_app_update')"),'postpone suppresses duplicate alert and avoids download')
    p.click('#checkAppUpdate')
    p.wait_for_selector('#appUpdateDialog[open]')
    p.evaluate("window.rejectSignature=true")
    p.click('#acceptUpdate')
    check('验签失败' in p.inner_text('#appUpdateHint') and p.evaluate("!ops.some(o=>o[0]==='install_app_update')"),'manual recheck and failed verification never install')
    p.click('#postponeUpdate')
    wait_ui(p,"!$('appUpdateDialog').open && $('checkAppUpdate').textContent==='检查更新'")
    p.evaluate("window.rejectSignature=false;result.version='27.101.102';result.latest='27.01.01.0102';dispatchEvent(new Event('online'))")
    p.wait_for_selector('#appUpdateDialog[open]')
    p.evaluate("quitApp=async()=>{window.didQuit=true}")
    p.click('#acceptUpdate')
    wait_ui(p,"window.didQuit&&ops.some(o=>o[0]==='install_app_update'&&o[1].version==='27.101.102'&&o[1].method==='wizard')")
    check(p.evaluate("ops.findIndex(o=>o[0]==='stop_link') < ops.findIndex(o=>o[0]==='install_app_update') && ops.some(o=>o[0]==='stop_link')"),'next version prompts, saves and stops link before approved install')
    p.wait_for_timeout(100)
    p.evaluate("$('autoAppUpdates').click();offline=true")
    p.click('#checkAppUpdate')
    check('无法连接' in p.inner_text('#appUpdateStatus'),'offline is not reported as current')
    p.evaluate("offline=false;result.status='unavailable'")
    p.click('#checkAppUpdate')
    check('暂未提供' in p.inner_text('#appUpdateStatus'),'missing platform package')
    p.evaluate("result.status='current'")
    p.click('#checkAppUpdate')
    check('最新版本' in p.inner_text('#appUpdateStatus'),'already current')
    p.set_viewport_size({'width':360,'height':760})
    p.evaluate("result.status='new';result.action='download';result.platform='android-x86';window.delay=true;$('checkAppUpdate').click()")
    p.wait_for_selector('#appUpdateDialog[open]')
    check(p.evaluate("$('appUpdateDialog').scrollWidth<=$('appUpdateDialog').clientWidth"),'narrow phone dialog fits')
    p.click('#acceptUpdate')
    wait_ui(p,"!!window.finish")
    p.evaluate("events['app-update-progress']({payload:{version:result.version,downloaded:1048576,total:2097152,speed:524288}})")
    check(p.evaluate("$('transferBar').value===50&&$('transferBytes').textContent==='1.00 MB / 2.00 MB'&&$('transferRate').textContent==='512.00 KB/s'"),'progress, sizes and speed')
    p.click('#cancelTransfer')
    wait_ui(p,"$('appUpdateHint').textContent.includes('已取消')")
    p.evaluate("window.finish=null")
    p.click('#acceptUpdate')
    wait_ui(p,"!!window.finish")
    p.click('#postponeUpdate')
    p.evaluate('''()=>{
      window.packages=[];
      window.WaveDevice={postMessage(raw){const args=JSON.parse(raw);packages.push(args);
        this.onmessage({data:JSON.stringify({id:args.id,ok:true,value:'已打开系统安装程序'})});}};
      window.finish();
    }''')
    wait_ui(p,"packages.some(a=>a.cmd==='updatePackage'&&a.method==='android')")
    check(p.evaluate("packages.filter(a=>a.cmd==='updatePackage').length===1"),'background transfer starts Android installer once')
    wait_ui(p,"storage.getItem('wavepilot.autoAppUpdates')==='off'")
    p.reload()
    wait_ui(p,"launchAttempted")
    p.evaluate("wavePilotUpdates.automatic()")
    check(p.evaluate("!$('autoAppUpdates').checked&&!ops.some(o=>o[0]==='check_app_update')"),'auto check opt-out persists')
    p.close()

def mobile_native(b):
    for variant in ('iphone','ipad','android','androidpad'):
        p=new(b,393 if 'pad' not in variant else 1024,852)
        p.add_init_script('('+stub+')({ready:false,login:false,auto:false});'+"""
        window.testAndroid="""+json.dumps('android' in variant)+""";
        window.calls=0;
        navigator.mediaDevices.getUserMedia=async()=>{calls++;throw Error('no capture allowed')};
        if(window.testAndroid)window.WaveAccess={postMessage:data=>{
          if(data==='status')WaveAccess.onmessage({data:window.granted?'granted':'prompt'});
          if(data==='mic'){window.granted=true;WaveAccess.onmessage({data:'granted'});}
        }};
        navigator.geolocation.getCurrentPosition=(ok,no,opt)=>opt.enableHighAccuracy?no({code:3}):ok({coords:{latitude:25,longitude:118,accuracy:2500}});
        const invokeMobile=window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke=async(name,args)=>{
          if(name==='check_storage')return {data:true,recording:true,directory:'Recordings/'};
    if(name==='shell_state')return {desktop:false,tray:false};
          if(name==='check_app_update')return {status:'new',latest:'27.01.01.0101',version:'27.101.101',
           action:'release',platform:window.testFlavor+'-arm64',appleSigning:'unsigned'};
          return invokeMobile(name,args);
        };
        navigator.mediaDevices.enumerateDevices=async()=>[{kind:'audioinput'}];
        window.testFlavor='"""+variant+"';")
        p.goto(app_url)
        p.click('#allowGps')
        p.wait_for_selector('#coarseOption')
        if 'android' in variant:check(p.evaluate("granted&&calls===0&&$('grantAudio').hidden&&document.querySelector('.app-shell').inert"),'Android requests mic permission without capture')
        check(p.evaluate("!launchAttempted&&calls===0"),'no silent downgrade to coarse fix')
        p.check('#acceptCoarse')
        p.click('#allowGps')
        wait_ui(p,"launchAttempted")
        check(p.evaluate("!shell.desktop&&$('windowBar').hidden&&!$('gpsGate').classList.contains('visible')"),variant+' mobile startup with input-only audio enumeration')
        check(p.evaluate('''()=>{
            applySize(true);
            const wheel=new WheelEvent('wheel',{ctrlKey:true,cancelable:true});
            window.dispatchEvent(wheel);
            return wheel.defaultPrevented&&calls===0&&gpsAccuracy===2500&&
              document.querySelector('.sidebar').getBoundingClientRect().width>0;
        }'''),variant+' no startup capture, coarse fix, page zoom blocked, menu present')
        if 'android' not in variant:
            p.wait_for_selector('#appUpdateDialog[open]')
            check('重新签名' in p.inner_text('#appUpdateHint'),variant+' personal signing notice')
        p.close()

if __name__=="__main__":
  with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
    try:
        check_access_and_maps(browser);full_screen(browser);primary_layers(browser);permission_routes(browser);map_policy(browser);single_key_map(browser);tray_panel(browser);storage_upgrade_and_clear(browser);client_fixes(browser);storage_and_about(browser);permissions(browser);fields_and_history(browser);multi(browser);map_and_ip(browser);amap_credentials(browser);pinning(browser);native(browser);render_budget(browser);updates(browser);mobile_native(browser)
        assert not issues,issues
        print('PASS no uncaught errors')
    finally:
        if issues:print(issues)
        browser.close()
