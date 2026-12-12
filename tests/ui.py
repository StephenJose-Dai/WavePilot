"""Run the client UI against isolated Tauri, device and protocol fixtures."""
import csv, os, tempfile
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
issues=[]
def new(browser, width=1440,height=960):
    p=browser.new_page(viewport={'width':width,'height':height})
    p.set_default_timeout(5000)
    p.route('https://**/*',lambda r:r.abort())
    p.route('http://**/*',lambda r:r.abort())
    p.on('pageerror',lambda e:issues.append(str(e.stack)))
    return p
def check(cond,label):
    assert cond, (label,issues)
    print('PASS',label,flush=True)
def client(b,width=1440,height=960,desktop=True):
    p=new(b,width,height)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:'+str(desktop).lower()+'})')
    p.goto((root/'ui/index.html').as_uri())
    receive_first(p)
    return p

def receive_first(p):
    p.wait_for_function("connecting&&ops.some(o=>o[0]==='start_link')&&!!events['radio-link']")
    p.evaluate("""()=>{
      events['radio-link']({payload:{event:'online',token:linkToken}});
      events['radio-link']({payload:{event:'rx',token:linkToken,data:{
        callsign:'T3STB',sourceId:'4613253',destinationId:46001,gatewayId:461591002,
        info:'Slot2 Group 33',streamId:'stream-1'
      }}});
    }""")
    p.wait_for_function("connected && activeQsoSegment")

def permissions(b):
    p=new(b)
    # Neither a flag from a previous build nor saved state can skip the system checks.
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true});'+"""
        window.__WavePilotPreview=true;window.__WavePilotDemoMode=true;
        localStorage.setItem('wp-preview-entry','1');
        navigator.permissions.query=async({name})=>({state:name==='microphone'?'denied':'granted'});
    """)
    p.goto((root/'ui/index.html').as_uri())
    p.wait_for_selector('#permissionErrorDetail')
    check(p.evaluate("""$('gpsGate').classList.contains('visible') && !launchAttempted &&
        !connected && !ops.some(o=>o[0]==='start_link') && typeof enterDemoMode==='undefined' &&
        !document.querySelector('#enterDemoMode,#demoEntryPanel,#simulateGroupQso')"""),'denied permission stays gated even with obsolete flags')
    p.close()
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false});localStorage.clear()')
    p.goto((root/'ui/index.html').as_uri())
    p.wait_for_function("pinReady")
    check(p.evaluate("""$('gpsGate').classList.contains('visible') &&
        Array.from($('gpsGate').querySelectorAll('button')).map(x=>x.id).join(',')==='allowGps,exitWithoutGps' &&
        !qsoRecords.length && !qsoSegments.length && !selectedHost() && !mapOwnPosition"""),
          'clean install only offers permission check and exit, without sample sessions')
    p.click('#winClose')
    p.keyboard.press('Escape')
    check(not p.locator('#exitBox').is_visible(),'Escape cancels close on access gate')
    p.click('#allowGps')
    p.wait_for_function("launchAttempted")
    check(p.evaluate("!connected&&!connecting&&state.gpsMode==='system'&&!qsoRecords.length&&!allHosts('DMR').length"),
          'first run uses device position and empty unconfigured directory')
    p.close()

def fields_and_history(b):
    p=client(b)
    check(p.locator('#winPin').is_visible() and p.locator('#winPin').get_attribute('aria-pressed')=='false','desktop starts unpinned')
    p.click('#winPin')
    p.wait_for_function('shell.pinned && !pinBusy')
    fields=lambda:p.locator('#liveFields b').all_text_contents()
    check(fields()==['4613253','46001','461591002','Slot2 Group 33'],'screenshot fields')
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
        with p.expect_download() as dl:p.click('#exportQso')
        path=Path(d)/'out.csv';dl.value.save_as(path)
        with path.open(encoding='utf-8-sig',newline='') as f:rows=list(csv.reader(f))
        check(rows[0][6:10]==['SrcID','DestID','GWID','Info'] and all(len(row)==len(rows[0]) for row in rows) and any(r[6:10]==['7000001','77','9000123','Slot1 Group 77'] for r in rows),'CSV columns and content')
    p.evaluate("navigate('radio')")
    p.click('#connectButton')
    p.fill('#tgidInput','46001') if p.locator('#tgidInput').is_visible() else p.evaluate("()=>{accountTgid.value=tgidInput.value='46001';persist()}")
    p.locator('#autoStartRow').click()
    p.wait_for_function('pendingWrites.size===0')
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
    p.wait_for_function("ops.some(o=>o[0]==='shell_action'&&o[1].action==='quit')")
    check(p.evaluate("!connected&&!linkToken"),'exit closes session')
    p.close()

def multi(b):
    sizes={'windows':(1440,960),'macos':(1366,900),'iphone':(393,852),'ipad-landscape':(1194,834),
           'ipad-portrait':(834,1194),'android-tablet':(1024,768),'android-phone':(360,800)}
    for platform,(width,height) in sizes.items():
        f=client(b,width,height,platform in ['windows','macos'])
        check(f.locator('#winPin').is_visible()==(platform in ['windows','macos']),'desktop-only pin on '+platform)
        check(all(f.locator('#'+btn).is_visible()==(platform in ['windows','macos']) for btn in ['winMin','winMax','winClose','windowBar']),'window controls only on desktop '+platform)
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
      WavePilotRadioEvents.onRxStart({srcId:'12345',callsign:'TEST',lat:25.18,lon:118.19,liveQth:'Example'});
    }""")
    p.wait_for_function("document.querySelector('#locationMapSlot .station-map-tile')")
    check(p.evaluate("""()=>{
      const m=$('stationMap');
      return document.querySelectorAll('#stationMap').length===1&&document.querySelectorAll('.station-map-marker').length===2&&
        $('stationMapLink').style.display!=='none'&&$('mapRemoteRegion').textContent==='Example'&&
        !$('stationDistance').textContent.includes('等待')&&Array.from($('stationMapMarkers').children).every(el=>el.offsetTop>0&&el.offsetTop<m.clientHeight&&el.offsetLeft>0&&el.offsetLeft<m.clientWidth);
    }"""),'two live positions, link and distance in location map')
    p.evaluate("""()=>{window.prevZoom=stationMapState.zoom;$('stationMapZoomIn').click();setMapLayer('transit');navigate('radio')}""")
    p.wait_for_function("document.querySelector('#radioMapSlot .station-map-tile[src*=\"memomaps\"]')")
    check(p.evaluate("""$('stationMap')===window.originalMap && stationMapState.layer==='transit' && stationMapState.zoom===window.prevZoom+1"""),'console map keeps layer and zoom')
    p.evaluate("""()=>{navigate('location');setMapLayer('standard');$('openOwnMap').click()}""")
    check(p.evaluate("currentPage==='location' && stationMapState.zoom===12 && stationMapState.centerLon===mapOwnPosition.lon"),'locate own station in same page')
    p.evaluate("$('mapFitBoth').click()")
    check(p.evaluate("mapAutoFit && stationMapState.zoom===window.prevZoom"),'fit both from location page')
    p.evaluate("WavePilotRadioEvents.onRxStart({callsign:'OTHER',sourceId:7777})")
    check(p.evaluate("!mapRemotePosition && document.querySelectorAll('.station-map-marker').length===1 && $('mapRemoteCall').textContent==='' && $('stationMapLink').style.display==='none'"),'no stale position when speaker changes')
    p.reload()
    receive_first(p)
    check(p.evaluate("!$('ipv6Toggle').checked && !$('ipv6Audio').checked"),'manual IPv6 opt-out persists')
    p.evaluate("$('ipv6Audio').click()")
    check(p.evaluate("$('ipv6Toggle').checked && nodeConfig().ipv6"),'IPv6 audio switch syncs quick control')
    p.close()

# Mock only the OS and the network edge. Load the same files as the packaged app.
stub="""({ready,login,auto,desktop=true})=>{
  const handlers={};window.ops=[];window.events=handlers;
  const node={name:'BM_MOCK',address:'127.0.0.1',port:62031};
  if(!localStorage.getItem('wavepilot-app-full'))localStorage.setItem('wavepilot-app-full',JSON.stringify({
    callsign:ready?'T3STE':'',dmrid:ready?'1234567':'',essid:'02',tgid:'46001',autoConnect:auto,
    selectedHosts:{DMR:node.name},savedNodes:{DMR:node},identityLookupQuery:ready?'1234567':''
  }));
  window.__TAURI__={event:{listen:async(name,fn)=>{handlers[name]=fn;}},core:{invoke:async(name,p={})=>{
    window.ops.push([name,p]);
    if(name==='shell_state')return {desktop,tray:desktop,autostart:localStorage.getItem('test.os.start')==='1',maximized:false,pinned:false,login};
    if(name==='set_window_pinned'){
      if(window.pinError)throw new Error('pin rejected');
      if(window.pinIgnored)return !p.enabled;
      return p.enabled;
    }
    if(name==='get_network_info')return {serverIps:[]};
    if(name==='lookup_radioid_user')return {callsign:'T3STE',dmrId:'1234567'};
    if(name==='lookup_brandmeister_profile')return {accountFound:false};
    if(name==='set_autostart'){localStorage.setItem('test.os.start',p.enabled?'1':'0');return p.enabled;}
    if(name==='shell_action'){if(p.action==='toggle')window.testMax=!window.testMax;return !!window.testMax;}
    return {};
  }}};
  Object.defineProperty(navigator,'geolocation',{value:{getCurrentPosition:ok=>ok({coords:{latitude:25,longitude:118,accuracy:20}}),watchPosition:()=>1,clearWatch:()=>{}}});
  Object.defineProperty(navigator,'permissions',{value:{query:async()=>({state:'granted'})}});
  Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia:async()=>({getTracks:()=>[]}),enumerateDevices:async()=>[{kind:'audiooutput'}]}});
}"""
def amap_credentials(b):
    from urllib.parse import urlsplit, parse_qs
    # Block real network traffic. Exercise the same loader used in the installed client.
    sdk="""window.codeAtScriptLoad=window._AMapSecurityConfig?.securityJsCode||'';
    window.AMap={
      Map:class {
        on(event,fn){if(event==='complete' && !window.noComplete)setTimeout(fn,5)}
        clearMap(){} add(){} resize(){} setZoomAndCenter(){} setFitView(){} destroy(){}
      },Marker:class {},Pixel:class {},Polyline:class {}
    };"""
    for mode in ['legacy','paired','empty','error','timeout']:
        p=new(b)
        secret='test-code' if mode=='paired' else ''
        key='' if mode=='empty' else 'test-key'
        p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
        requests=[]
        def intercept(route):
            requests.append(urlsplit(route.request.url))
            if mode=='error' and len(requests)==1:
                route.abort()
            else:
                route.fulfill(content_type='application/javascript',body=sdk)
        p.route('https://webapi.amap.com/maps?*',intercept)
        # Keep the first fallback tile loaded. An aborted image switches to OSM immediately.
        p.route('https://services.arcgisonline.com/**',lambda r:r.fulfill(
            content_type='image/svg+xml',body='<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"/>'))
        p.goto((root/'ui/index.html').as_uri())
        p.evaluate("config=>{window.WAVEPILOT_MAP_CONFIG=Object.freeze(config)}",
                   {'amapKey':key,'amapSecurityCode':secret})
        if mode=='timeout':
            p.evaluate("""()=>{
              window.noComplete=true;
              const original=window.setTimeout;
              window.setTimeout=(cb,ms,...args)=>original(cb,ms===12000?50:ms,...args);
            }""")
        if p.locator('#gpsGate').is_visible():p.click('#allowGps')
        p.wait_for_function("state.gpsLat===25&&!$('gpsGate').classList.contains('visible')")
        p.evaluate("navigate('location')")
        if mode in ('empty','error','timeout'):
            p.wait_for_function("document.querySelector('#stationMapTiles img[src*=arcgisonline]')")
            p.evaluate("renderStationMap()")
            check(len(requests)==(0 if mode=='empty' else 1) and
                  p.evaluate("""!mapCredentialStatus().hasAmap && $('stationMapSdk').style.display==='none' &&
                    $('mapProviderStatus').textContent.includes('备用')"""),'fallback without retry loop: '+mode)
            if mode!='error':
                p.close()
                continue
            p.evaluate("$('reloadStationMap').click()")
        p.wait_for_function("$('stationMapStatus').textContent.includes('高德标准地图已加载')")
        check(len(requests)==(2 if mode=='error' else 1) and
              all(r.netloc=='webapi.amap.com' and parse_qs(r.query)=={
                 'key':[key],'v':['2.0'],'plugin':['AMap.Geocoder']} for r in requests)
              and p.evaluate('window.codeAtScriptLoad')==secret
              and p.evaluate("!window._AMapSecurityConfig?.serviceHost && $('stationMapSdk').style.display==='block'")
              and (secret or p.evaluate("!window._AMapSecurityConfig")),
              'AMap direct SDK request and pre-load config: '+mode)
        p.evaluate("navigate('radio');renderStationMap()")
        check(not p.evaluate("document.body.innerText.includes('test-key')||document.body.innerText.includes('test-code')"),
              'no credential shown: '+mode)
        p.close()


def pinning(b):
    p=new(b,360,680)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.goto((root/'ui/index.html').as_uri())
    pin=p.locator('#winPin')
    pin.wait_for()
    check(p.evaluate("!shell.pinned && !ops.some(o=>o[0]==='set_window_pinned') && $('winPin').getBoundingClientRect().left>=$('dragSurface').querySelector('b').getBoundingClientRect().right"),'desktop default and narrow title bar')
    p.evaluate('window.pinError=true')
    pin.click()
    p.wait_for_function('!pinBusy')
    check(p.evaluate("!shell.pinned && storage.getItem(pinKey)===null && $('toastRegion').textContent.includes('pin rejected')"),'failed pin keeps previous setting')
    p.evaluate('window.pinError=false;window.pinIgnored=true')
    pin.click()
    p.wait_for_function('!pinBusy')
    check(p.evaluate("!shell.pinned && storage.getItem(pinKey)===null"),'unconfirmed pin is not saved')
    p.evaluate('window.pinIgnored=false')
    pin.press('Space')
    p.wait_for_function("shell.pinned && !pinBusy")
    check(p.evaluate("storage.getItem(pinKey)==='1' && $('winPin').title==='取消置顶' && ops.at(-1)[0]==='set_window_pinned' && ops.at(-1)[1].enabled"),'pin from keyboard persists after confirmation')
    p.reload()
    p.wait_for_function('shell.pinned && !pinBusy')
    check(p.evaluate("ops.filter(o=>o[0]==='set_window_pinned'&&o[1].enabled).length===1 && !connected"),'restore pinned on startup without login')
    p.click('#winMax');p.click('#winMin');p.click('#winClose');p.click('#exitNo')
    p.evaluate("events['shell-restored']()")
    p.wait_for_function('!pinBusy')
    check(p.evaluate("shell.pinned && ops.filter(o=>o[0]==='set_window_pinned'&&o[1].enabled).length===2 && ops.some(o=>o[1].action==='hide')"),'reapply after restoring hidden window')
    pin.click()
    p.wait_for_function('!pinBusy')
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
        page.goto((root/'ui/index.html').as_uri())
        page.wait_for_function("window.events['radio-link']!==undefined")
        page.wait_for_timeout(400)
        if not ready or not auto:
            if page.locator('#gpsGate').is_visible():page.click('#allowGps')
            page.wait_for_timeout(350)
            check(page.evaluate("!connected&&!connecting&&!ops.some(o=>o[0]==='start_link')"),'no start on incomplete credentials or disabled setting')
            page.close();continue
        page.wait_for_function("ops.some(o=>o[0]==='start_link')")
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
        page.wait_for_function("ops.some(o=>o[0]==='shell_action'&&o[1].action==='quit')")
        check(page.evaluate("!connected && !pendingWrites.size"),'quit flushes writes')
        page.close()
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
        return result.action==='install'?'ready':'opened';
      }
      return fallback;
    };
    """)
    p.goto((root/'ui/index.html').as_uri())
    p.wait_for_function("ops.some(o=>o[0]==='start_link')")
    p.evaluate("events['radio-link']({payload:{event:'online',token:linkToken}})")
    p.click('.nav-item[data-page=about]')
    p.wait_for_selector('#appUpdateDialog[open]')
    check(p.locator('#autoAppUpdates').is_checked() and 'example/WavePilot' in p.inner_text('#appUpdateSource'),'auto on, repository visible')
    check(not p.locator('#appUpdateNotes img').count() and '<img' in p.inner_text('#appUpdateNotes'),'updater renders release notes as plain text')
    p.click('#postponeUpdate')
    p.wait_for_function("!$('appUpdateDialog').open")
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
    p.wait_for_timeout(100)
    p.evaluate("window.rejectSignature=false;result.version='27.101.102';result.latest='27.01.01.0102';dispatchEvent(new Event('online'))")
    p.wait_for_selector('#appUpdateDialog[open]')
    p.click('#acceptUpdate')
    p.wait_for_function("ops.some(o=>o[0]==='install_app_update'&&o[1].version==='27.101.102')")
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
    p.evaluate("result.status='new';result.action='download';result.platform='android-x86';$('checkAppUpdate').click()")
    p.wait_for_selector('#appUpdateDialog[open]')
    check(p.evaluate("$('appUpdateDialog').scrollWidth<=$('appUpdateDialog').clientWidth"),'narrow phone dialog fits')
    p.click('#acceptUpdate')
    check('下载链接' in p.inner_text('#appUpdateStatus') and p.evaluate("ops.filter(o=>o[0]==='install_app_update').length===1"),'system download path does not execute installer')
    p.wait_for_function("storage.getItem('wavepilot.autoAppUpdates')==='off'")
    p.reload()
    p.wait_for_function("launchAttempted")
    p.evaluate("wavePilotUpdates.automatic()")
    check(p.evaluate("!$('autoAppUpdates').checked&&!ops.some(o=>o[0]==='check_app_update')"),'auto check opt-out persists')
    p.close()

def mobile_native(b):
    for variant in ('iphone','ipad','android'):
        p=new(b,393 if variant!='ipad' else 1024,852)
        p.add_init_script('('+stub+')({ready:false,login:false,auto:false});'+"""
        const invokeMobile=window.__TAURI__.core.invoke;
        window.__TAURI__.core.invoke=async(name,args)=>{
          if(name==='shell_state')return {desktop:false,tray:false};
          if(name==='check_app_update')return {status:'new',latest:'27.01.01.0101',version:'27.101.101',
           action:'release',platform:window.testFlavor+'-arm64',appleSigning:'unsigned'};
          return invokeMobile(name,args);
        };
        navigator.mediaDevices.enumerateDevices=async()=>[{kind:'audioinput'}];
        window.testFlavor='"""+variant+"';")
        p.goto((root/'ui/index.html').as_uri())
        p.click('#allowGps')
        p.wait_for_function("launchAttempted")
        check(p.evaluate("!shell.desktop&&$('windowBar').hidden&&!$('gpsGate').classList.contains('visible')"),variant+' mobile startup with input-only audio enumeration')
        if variant!='android':
            p.wait_for_selector('#appUpdateDialog[open]')
            check('重新签名' in p.inner_text('#appUpdateHint'),variant+' personal signing notice')
        p.close()

if __name__=="__main__":
  with sync_playwright() as pw:
    browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
    try:
        permissions(browser);fields_and_history(browser);multi(browser);map_and_ip(browser);amap_credentials(browser);pinning(browser);native(browser);updates(browser);mobile_native(browser)
        assert not issues,issues
        print('PASS no uncaught errors')
    finally:
        if issues:print(issues)
        browser.close()
