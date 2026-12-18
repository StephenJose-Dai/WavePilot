"""Additional regressions, using synthetic positions and PCM. Run with CHROMIUM set."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os, threading
from ui import app_url, app_asset, root, csp, client, new, stub, wait_ui, issues, sync_playwright, check


def stations(b):
    p=client(b)
    p.evaluate("""()=>{
      navigate('location');
      for(const [i,callsign] of ['A','B','C'].entries()){
        beginRxTalkspurt({callsign,sourceId:String(i+1),streamId:callsign,
          lat:25.25+i,lon:118.5+i,liveQth:'Station '+callsign});
        if(i<2)endRxTalkspurt({streamId:callsign});
      }
    }""")
    check(p.evaluate("""remotePoints().length===3 && mapRemotePosition.callsign==='C'&&
       $('stationMapMarkers').childElementCount===4 && sdkView().stations.filter(p=>p.current).length===1 &&
       $('stationRoster').querySelector('.speaking').textContent.includes('C')"""),'A B C and local station coexist, C is current')
    p.evaluate("""()=>{
        updateParticipantMetadata({sourceId:'1',streamId:'A',lat:25.1,lon:119.2});
        updateParticipantMetadata({sourceId:'3',streamId:'C',lat:28.1,lon:119.2});
    }""")
    check(p.evaluate("recentStations.get('1').point.lat===25.1&&mapRemotePosition.lat===28.1&&displayedStation==='3'"),
          'late GPS does not switch current speaker')
    p.evaluate("""()=>{
        for(const rec of recentStations.values())rec.last=Date.now()-stationLifetime-1;
        expireStations();
    }""")
    check(p.evaluate("remotePoints().length===1&&mapRemotePosition.callsign==='C'&&$('stationMapMarkers').childElementCount===2"),
          'idle markers expire without dropping the current speaker or self')
    p.evaluate("endRxTalkspurt({streamId:'C'})")
    check(p.evaluate("mapRemotePosition.callsign==='C'&&recentStations.size===1"), 'end does not remove marker')
    p.evaluate("expireStations(Date.now()+stationLifetime+1)")
    check(p.evaluate("!mapRemotePosition&&!recentStations.size&&mapOwnPosition&&$('stationMapMarkers').childElementCount===1"),
          'only self after all speakers expire')
    p.evaluate("""async()=>{
      const old=window.__TAURI__.core.invoke;
      window.WAVEPILOT_MAP_CONFIG={amapKey:'test'};
      window.__TAURI__.core.invoke=(cmd,args)=>cmd==='amap_registered'?new Promise(r=>{window.land=r}):old(cmd,args);
      beginRxTalkspurt({sourceId:'4',callsign:'D',streamId:'D',registeredQth:'Somewhere'});
      beginRxTalkspurt({sourceId:'5',callsign:'E',streamId:'E',lat:28,lon:118});
      window.land([117,26]);await Promise.resolve();
    }""")
    wait_ui(p,"recentStations.get('4').point")
    check(p.evaluate("recentStations.get('4').point.source==='登记地估算'&&mapRemotePosition.callsign==='E'"),
          'registered position resolved after station change stays with its owner')
    p.evaluate("disconnectLink()")
    check(p.evaluate("!recentStations.size&&mapOwnPosition"),'disconnect clears remote positions only')
    p.close()


def animation(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',body="window.WAVEPILOT_MAP_CONFIG={provider:'both',satellite:'both',amapServiceKey:'rest',tdtKey:'synthetic'}"))
    p.goto(app_url)
    p.click('#allowGps')
    wait_ui(p,"amapComplete")
    for provider in ('amap','tianditu'):
        if provider=='tianditu':
            p.select_option('#mapProvider','tianditu')
            wait_ui(p,"tiles.size&&[...tiles.values()].every(t=>t.loaded)")
        result=p.evaluate("""async()=>{
            const start=stationMapState.zoom;
            const frames=new Set(),transform=new Set();
            $('stationMapZoomOut').click();
            while(zoomFrame){
              await new Promise(requestAnimationFrame);
              if(!visualCamera)break;
              const z=visualCamera.zoom;
              if(z<start&&z>start-1)frames.add(z);
              transform.add(document.querySelector('.rest-map,.tdt-tile').style.transform);
              if($('stationMapSdk').style.backgroundImage)throw Error('duplicate layer');
            }
            return [frames.size,transform.size,stationMapState.zoom===start-1];
        }""")
        check(result[0]>=2 and result[1]>=2 and result[2],provider+' animated zoom without duplicated background')
        if provider=='amap':wait_ui(p,"amapComplete")
        else:wait_ui(p,"[...tiles.values()].every(t=>!t.backdrop&&t.loaded)")
    p.close()


def permission(b):
    p=new(b,900,960)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false,desktop:false});'+"""
      window.chosen=false;window.cancel=true;window.attempts=0;
      window.WaveAccess={postMessage(){this.onmessage({data:'granted'})}};
      window.WaveFolders={postMessage(raw){
        const {id,cmd}=JSON.parse(raw);
        if(cmd==='choose'){attempts++;chosen=!cancel}
        this.onmessage({data:JSON.stringify({ok:chosen,value:chosen?'primary:Documents/Test':'取消',id})});
      }};
      window.fresh={coords:{latitude:25,longitude:118,accuracy:13}};
      navigator.geolocation.getCurrentPosition=ok=>ok({...fresh,timestamp:Date.now()-600000});
      navigator.geolocation.watchPosition=ok=>{window.emitFix=ok;return 9;};
    """)
    p.goto(app_url)
    p.click('#allowGps')
    wait_ui(p,"attempts===1&&!$('allowGps').disabled")
    check(p.evaluate("!launchAttempted&&!storageProof.recording&&document.querySelector('.app-shell').inert"),'directory cancellation holds gate')
    p.evaluate("cancel=false")
    p.click('#allowGps')
    p.wait_for_timeout(5800)
    wait_ui(p,'launchAttempted')
    check(p.evaluate("waitingForFix&&!mapOwnPosition&&storageProof.directory==='primary:Documents/Test'&&attempts===2"),'stale coordinates discarded, confirmed permission retained')
    p.evaluate("emitFix({...fresh,timestamp:Date.now()})")
    check(p.evaluate("!waitingForFix&&gpsAccuracy===13&&mapOwnPosition.lat===25"),'fresh position arrives after stale callback')
    p.evaluate("probeStorage(true)")
    check(p.evaluate("attempts===2"),'persisted permission does not prompt again')
    p.close()


def windows_quality(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false});'+"""
      window.network='IP';window.captureCount=0;
      navigator.mediaDevices.getUserMedia=()=>{captureCount++;throw Error('unexpected capture')};
      navigator.geolocation.getCurrentPosition=ok=>ok({coords:{latitude:21,longitude:115,accuracy:50000}});
      const command=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='shell_state')return {desktop:true,os:'windows'};
        if(n==='device_access'){
          if(a.kind==='mic')return 'granted';
          if(network==='denied')throw 'denied';
          const ip=network==='IP';
          return {timestamp:Date.now(),source:'Windows '+network,
            coords:{latitude:ip?21:23,longitude:115,accuracy:ip?50000:19}};
        }
        return command(n,a);
      };
    """)
    p.goto(app_url)
    p.click('#allowGps')
    wait_ui(p,"!$('coarseOption').hidden&&!$('allowGps').disabled")
    check(p.evaluate("!mapOwnPosition&&!launchAttempted&&$('permissionErrorDetail').textContent.includes('Windows IP')"),
          'Windows IP 50 km is identified, never silently used')
    p.check('#acceptCoarse')
    p.click('#allowGps')
    wait_ui(p,'launchAttempted')
    check(p.evaluate("coarseFix()&&gpsAccuracy===50000&&mapOwnPosition.lat===21"),'coarse fix requires explicit consent')
    p.evaluate("network='Wi-Fi';refreshFix()")
    wait_ui(p,"fixProvider==='Windows Wi-Fi'")
    check(p.evaluate("!coarseFix()&&gpsAccuracy===19&&mapOwnPosition.lat===23&&!captureCount"),'fresh Windows Wi-Fi replaces IP without capturing audio')
    p.evaluate("network='denied';refreshFix()")
    wait_ui(p,"$('gpsGate').classList.contains('visible')")
    check(p.evaluate("!mapOwnPosition&&!waitingForFix"),'real permission revocation clears the position')
    p.close()


def playback(b):
    # Chromium does not intercept addModule requests in Playwright page routes.
    class Assets(SimpleHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_GET(self):
            if self.path!='/rx-worklet.js':return self.send_error(404)
            self.send_response(200)
            self.send_header('Content-Type','text/javascript')
            self.send_header('Content-Security-Policy',csp)
            self.end_headers()
            self.wfile.write((root/'ui/rx-worklet.js').read_bytes())
    with ThreadingHTTPServer(('127.0.0.1',0),Assets) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        try:measure_output(b,'http://127.0.0.1:'+str(server.server_port))
        finally:server.shutdown()


def measure_output(b,origin):
    p=new(b)
    p.route(origin+'/**',lambda r:r.continue_() if r.request.url.endswith('/rx-worklet.js') else app_asset(r))
    p.add_init_script('('+stub+')({ready:false,login:false,auto:false})')
    p.goto(origin+'/index.html')
    p.click('#allowGps')
    wait_ui(p,'launchAttempted')
    p.evaluate("()=>{connected=true;dmrReady=true;$('swrxToggle').checked=true;resumeSpeaker()}")
    wait_ui(p,'!!rxNode')
    check(p.evaluate("""async()=>{
        await speaker.resume();
        const meter=speaker.createAnalyser();
        meter.fftSize=2048;rxNode.connect(meter);
        const block=new Float32Array(2048);
        for(let i=0;i<12;i++)playDmr({samples:Array(480).fill(8000)});
        enqueueRx('end');
        const deadline=performance.now()+2000;
        while(performance.now()<deadline){
          await new Promise(r=>setTimeout(r,20));
          meter.getFloatTimeDomainData(block);
          if(block.some(v=>v>0.3)){resetPlayback();closeDmr();return true;}
        }
        return false;
    }"""),'AudioWorklet produces nonzero PCM at the output of the real browser audio graph')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        for test in (stations,animation,permission,windows_quality,playback):
            test(browser)
        assert not issues,issues
        browser.close()
