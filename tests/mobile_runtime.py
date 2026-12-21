"""Use the production UI with an isolated Android permission and UDP boundary."""
import os
from ui import app_url, new, stub, check, client, wait_ui, issues, sync_playwright

def elapsed(browser):
    for width in [390, 1366]:
        p=client(browser,width,860)
        p.evaluate("""()=>{
          navigate('qso');
          const now=Date.now();
          activeQsoSession.startAtMs=now-65000;
          activeQsoSegment.startAtMs=now-5000;
          qsoRecords.push({...activeQsoSession,status:'completed',id:'other',duration:'01:00:00'});
          renderQso();showQsoDetail(activeQsoSession);
          window.openRow=$('qsoTalkTimeline').querySelector('details');
          openRow.open=true;
        }""")
        wait_ui(p,"parseDuration($('qsoDuration').textContent)>=3666")
        check(p.evaluate("""()=>{
          const t=parseDuration($('qsoDuration').textContent)-3600;
          return openRow.isConnected&&openRow.open&&
            ['#qsoRows','#qsoCards','#qsoDetailGrid'].every(id=>
              parseDuration(document.querySelector(id+' [data-running-id]').textContent)===t)&&
            parseDuration(openRow.querySelector('[data-running-id]').textContent)===t-60
        }"""),'active QSO, segment, summary and stable timeline '+str(width))
        p.evaluate("""async()=>{
          activeQsoSession.startAtMs-=3600000;
          document.dispatchEvent(new Event('visibilitychange'));
          await disconnectLink();
        }""")
        before=p.inner_text('#qsoDuration')
        p.wait_for_timeout(1150)
        check(before==p.inner_text('#qsoDuration') and before.startswith('02:01:') and
              p.evaluate("!document.querySelector('[data-running-id]')"),'resume and freeze at disconnect')
        p.close()

def legacy_webview(browser):
    p=new(browser,390,844)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:false});'+"""
      const invoke=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(n,a)=>n==='shell_state'?{desktop:false,os:'android'}:invoke(n,a);
      navigator.permissions.query=async()=>({state:'prompt'});
      window.addEventListener('load',()=>{
        const pairs=Array.from({length:3},()=>new MessageChannel());
        pairs[0].port1.onmessage=({data})=>{
          const {cmd,id}=JSON.parse(data);
          const value=cmd==='list'?[]:cmd==='volume'?{total:50,available:20}:
            cmd==='locate'?'waiting':{grant:'fine',enabled:true};
          pairs[0].port1.postMessage(JSON.stringify({id,ok:true,value}));
        };
        pairs[1].port1.onmessage=({data})=>pairs[1].port1.postMessage(JSON.stringify({id:JSON.parse(data).id,ok:true,value:'local'}));
        pairs[2].port1.onmessage=()=>pairs[2].port1.postMessage('granted');
        dispatchEvent(new MessageEvent('message',{data:'wavepilot-device-ports',ports:pairs.map(p=>p.port2)}));
      });
    """)
    p.goto(app_url)
    wait_ui(p,"waitingForFix&&launchAttempted&&connecting")
    p.evaluate("navigate('permissions');refreshAccess()")
    wait_ui(p,"$('accessResults').textContent.includes('已授权 · 等待新坐标')")
    check(p.evaluate("!capture&&$('captureDevice').value==='android:auto'&&!txPosition()"),
          'legacy ports, missing labels and a valid grant without coordinates')
    p.close()

def satellite_location(browser):
    p=new(browser,390,844)
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',
        body="window.WAVEPILOT_MAP_CONFIG={provider:'amap',amapServiceKey:'fixture'}"))
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:false});'+"""
      const invoke=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='shell_state')return {desktop:false,os:'android'};
        if(n==='amap_region')return new Promise(resolve=>window.replyAddress=resolve);
        if(n==='check_app_update')return new Promise(resolve=>window.replyUpdate=resolve);
        return invoke(n,a);
      };
      navigator.geolocation.getCurrentPosition=()=>{throw Error('unexpected WebView lookup')};
      navigator.permissions.query=async()=>({state:'prompt'});
      window.phase='cold';window.gpsReads=0;window.stopped=false;
      window.WaveAccess={postMessage(){this.onmessage({data:'granted'})}};
      window.WaveFolders={postMessage(raw){
        const {id}=JSON.parse(raw);
        this.onmessage({data:JSON.stringify({id,ok:true,value:'primary:Documents/WavePilot'})});
      }};
      window.WaveDevice={postMessage(raw){
        const {id,cmd}=JSON.parse(raw);
        let value={grant:phase==='revoked'?'prompt':'fine',enabled:true};
        if(cmd==='stopLocation')stopped=true;
        if(cmd==='list')value=[];
        if(cmd==='locate'){
          gpsReads++;
          value={waiting:true,gps:true,visible:8};
          if(phase==='coarse')value={coords:{latitude:24,longitude:118,accuracy:1500},timestamp:Date.now()};
          if(phase==='satellite')value={coords:{latitude:24.25,longitude:118.125,accuracy:9},
            source:'Android 北斗参与定位',timestamp:Date.now(),systems:['北斗','GPS']};
        }
        this.onmessage({data:JSON.stringify({id,ok:true,value})});
      }};
    """)
    p.goto(app_url)
    wait_ui(p,"waitingForFix&&launchAttempted")
    p.evaluate("navigate('location')")
    check(p.evaluate("""!txPosition()&&!mapOwnPosition&&$('locationLiveState').textContent.includes('8')&&
          !$('locationConstellation').textContent.includes('北斗')"""),'visible satellites alone are not a position')
    # No user refresh or focus events while the GNSS receiver warms up.
    p.wait_for_timeout(8600)
    check(p.evaluate('gpsReads>=3&&waitingForFix&&!mapOwnPosition'),'cold start continues past the old eight-second stop')
    p.evaluate("phase='coarse'")
    wait_ui(p,"!$('allowApproximate').hidden")
    check(p.evaluate('waitingForFix&&!txPosition()&&!mapOwnPosition'),'no automatic use or sharing of a cellular estimate')
    p.evaluate("phase='satellite';navigate('status')")
    wait_ui(p,"!waitingForFix&&!!window.replyAddress")
    check(p.evaluate("""$('locationLongitude').textContent==='118.125000°'&&
        $('locationLatitude').textContent==='24.250000°'&&$('locationConstellation').textContent==='北斗 / GPS'&&
        mapOwnPosition.lat===24.25&&txPosition()[2]===9"""),'real fix updates coordinates independently of map and address')
    p.evaluate("replyAddress(['福建省','厦门市','思明区'])")
    wait_ui(p,"$('ownGpsDisplay').textContent.includes('思明区')")
    check(p.evaluate("!$('locationProvider').textContent.includes('IP')"),'late address appears without IP fallback')
    wait_ui(p,"!!window.replyUpdate")
    check(p.inner_text('#appUpdateStatus')=='正在检查更新','plain shared update status')
    p.evaluate("replyUpdate({status:'current'});phase='revoked';dispatchEvent(new Event('focus'))")
    wait_ui(p,"accessRefused&&stopped")
    check(p.evaluate("!mapOwnPosition&&!txPosition()&&$('locationLatitude').textContent==='—'"),'revoke releases receiver and clears coordinates')
    p.close()


def radio(browser):
    p=new(browser,438,900)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:false,desktop:false});'+"""
    window.firstInstall=true;
    navigator.permissions.query=async()=>({state:'prompt'});
    navigator.geolocation.getCurrentPosition=()=>{throw Error('should use native location')};
    navigator.mediaDevices.getUserMedia=()=>{throw Error('unexpected WebView recording')};
    window.phoneOps=[];window.grant='prompt';window.mic=false;window.gpsEnabled=true;
    window.WaveFolders={postMessage(raw){
      const {id}=JSON.parse(raw);
      this.onmessage({data:JSON.stringify({id,ok:true,value:'primary:Documents/WavePilot'})});
    }};
    window.WaveAccess={postMessage(op){
      if(op==='mic')mic=true;
      this.onmessage({data:mic?'granted':'prompt'});
    }};
    window.WaveDevice={postMessage(raw){
      const {id,cmd,device}=JSON.parse(raw);
      phoneOps.push(cmd);
      if(cmd==='radioService')(window.serviceOps??=[]).push(JSON.parse(raw).action);
      if(cmd==='authorize')grant='fine';
      if(cmd==='start')window.chosen=device;
      const value=cmd==='volume'?{total:128*2**30,available:71*2**30}:
        cmd==='list'?[{deviceId:'android:7',label:'内置麦克风'}]:
        cmd==='locate'?{timestamp:Date.now(),coords:{latitude:25,longitude:118,accuracy:15},source:'Android gps'}:
        ['read','start'].includes(cmd)?Array(480).fill(42):{grant,enabled:gpsEnabled};
      setTimeout(()=>this.onmessage({data:JSON.stringify({id,ok:true,value})}),cmd==='read'?31:7);
    }};
    const original=window.__TAURI__.core.invoke;
    window.__TAURI__.core.invoke=async (n,a)=>{
      if(n==='shell_state')return {desktop:false,os:'android'};
      if(n==='dmr_pcm'&&a.pcm.length&&!window.didDelay){
        window.didDelay=true;
        await new Promise(resolve=>setTimeout(resolve,310));
      }
      return original(n,a);
    };
    """)
    p.goto(app_url)
    for _ in range(7):p.click('#deviceConsent button[value=allow]')
    wait_ui(p,"launchAttempted&&!$('gpsGate').classList.contains('visible')")
    p.evaluate("navigate('permissions');refreshAccess()")
    wait_ui(p,"$('accessResults').textContent.includes('系统定位已授权')")
    check(p.evaluate("""!phoneOps.includes('start')&&phoneOps.filter(x=>x==='authorize').length===1&&
      $('captureDevice').value==='android:7'&&$('profileDeviceStorage').textContent.includes('128.0 GiB')&&gpsAccuracy===15"""),
      'first permission, volume and native input without capture')
    p.evaluate("gpsEnabled=false;dispatchEvent(new Event('focus'))")
    wait_ui(p,"$('accessResults').textContent.includes('系统定位服务关闭')")
    p.evaluate("gpsEnabled=true;dispatchEvent(new Event('focus'))")
    wait_ui(p,"$('accessResults').textContent.includes('Android gps')")
    p.evaluate("navigate('radio');$('protocolAdvanced').open=true;$('ccSelect').value='5';$('tgidInput').value='16777215'")
    for w in [320,360,390,438,600,768,1024]:
        p.set_viewport_size({'width':w,'height':900})
        p.wait_for_timeout(120)
        dims=p.evaluate("""()=>['slotSelect','ccSelect','tgidInput'].map(id=>{
          const r=$(id).getBoundingClientRect();
          return [Math.floor(r.width),Math.floor(r.height),Math.ceil(r.right)]
        })""")
        check(all(x>=78 and y>=32 and end<=w+1 for x,y,end in dims) and dims[2][0]>=95,
              'DMR control geometry '+str(w)+' '+str(dims))
    p.evaluate("$('tgidInput').value='46001';$('connectButton').click()")
    wait_ui(p,"connecting&&ops.some(o=>o[0]==='start_link')")
    check(p.evaluate("serviceOps.includes('start')&&!capture"),"foreground reception starts without capturing microphone")
    p.evaluate("""()=>{
      const data={attempt:1,total:4,family:'IPv6',endpoint:'[::1]:62031',elapsedMs:2010};
      handleLink({event:'rptl_repeat',token:linkToken,data});
      handleLink({event:'retry',token:linkToken,data:{...data,reason:'DMR RPTL · IPv6 · 未收到节点回包',attempt:2,
        endpoint:'127.0.0.1:62031',family:'IPv4'}});
      handleLink({event:'retry',token:'other',data:{reason:'stale'}});
    }""")
    check(p.evaluate("""connecting&&!connected&&!capture&&$('radioContext').textContent.includes('2/4')&&
        logs.server[0].message.includes('IPv4 · UDP 127.0.0.1:62031')&&logs.server[1].message.includes('原端口')&&
        !logs.server.some(e=>e.message.includes('stale'))"""),'retry reports previous and next endpoint without false online')
    p.evaluate("handleLink({event:'online',token:linkToken,data:{dmrAudio:true,endpoint:'127.0.0.1:62031',family:'IPv4',elapsedMs:6500}});$('pttButton').click()")
    check(p.evaluate("logs.server.some(e=>e.message.includes('127.0.0.1:62031 · 握手 6500 ms'))"),'successful endpoint and handshake elapsed time in server log')
    wait_ui(p,"ops.filter(([n,a])=>n==='dmr_pcm'&&a.pcm.length===480).length>=3")
    check(p.evaluate("""chosen==='android:7'&&capture.nativeLive&&capture.frames.length<=5&&
      ops.find(o=>o[0]==='start_link')[1].config.cc===5"""),'CC5, delayed IPC and automatic capture')
    p.evaluate("$('pttButton').click()")
    p.wait_for_timeout(160)
    check(p.evaluate("!capture&&phoneOps.includes('stop')&&!ops.filter(o=>o[0]==='dmr_pcm').at(-1)[1].pcm.length"),
          'release on stop and no later speech')
    p.evaluate("""async()=>{
      Object.defineProperty(navigator,'onLine',{value:false,configurable:true});
      await failLink('Network is unreachable (os error 101)',linkToken);
    }""")
    check(p.evaluate("!connected&&!connecting&&pendingRecovery.established"),'manual link waits for network')
    p.evaluate("""()=>{
      Object.defineProperty(navigator,'onLine',{value:true,configurable:true});
      dispatchEvent(new Event('online'));dispatchEvent(new Event('online'));
    }""")
    wait_ui(p,"connecting&&ops.filter(o=>o[0]==='start_link').length===2")
    p.evaluate("handleLink({event:'online',token:linkToken,data:{dmrAudio:true}});failLink('网络不可达',linkToken)")
    wait_ui(p,"pendingRecovery")
    p.evaluate("$('connectButton').click();dispatchEvent(new Event('online'))")
    check(p.evaluate("serviceOps.includes('stop')"),"manual disconnect releases foreground service")
    check(p.evaluate("!pendingRecovery&&!connecting&&!capture&&!transientLinkFailure('RPTK 密码校验被拒绝')"),
          'explicit cancellation, no re-key or authentication loop')
    p.evaluate("grant='prompt';dispatchEvent(new Event('focus'))")
    wait_ui(p,"accessRefused&&$('gpsGate').classList.contains('visible')")
    p.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        satellite_location(b)
        radio(b)
        legacy_webview(b)
        elapsed(b)
        b.close()
        assert not issues,issues
