"""Administrative changes without changing a RadioID entry. No live network."""
from ui import new, stub, app_url, client, receive_first, check, issues, os, sync_playwright, wait_ui


def fixture(p, provider='amap'):
    p.evaluate("""provider=>{
      activeMap=provider;
      window.WAVEPILOT_MAP_CONFIG={amapServiceKey:'amap-fixture',tdtServiceKey:'tdt-fixture'};
      const base=window.__TAURI__.core.invoke;
      window.forward=[];window.reverse=[];window.reference=[103.81,23.09];
      window.entry='Pinbian countyHongh · China';
      window.__TAURI__.core.invoke=(name,args)=>{
        if(name.endsWith('_registered')){
          forward.push({name,args});return Promise.resolve(reference);
        }
        if(name.endsWith('_region')&&Math.abs(args.lon-118)>1){
          return new Promise(resolve=>reverse.push({name,args,resolve}));
        }
        return base(name,args);
      };
      window.talk=(sourceId,registeredQth,streamId)=>beginRxTalkspurt({
        sourceId,registeredQth,streamId,callsign:'T3ST'+sourceId});
      window.label=()=>$('mapRemoteRegion').textContent;
      window.hasArea=text=>['stationRoster','mapRemoteRegion','remoteAddressDisplay','remoteWeatherPlace']
        .every(id=>$(id).textContent.includes(text))&&stationQth(activeQsoSegment).includes(text)&&
        activeQsoSession.remoteQth.includes(text);
    }""",provider)


def rename(b):
    p=client(b)
    fixture(p)
    p.evaluate("()=>{talk(910,entry,'old');talk(911,entry,'same')}")
    wait_ui(p,"reverse.length===1")
    check(p.evaluate("""forward.length===1&&reverse[0].name==='amap_region'&&
      reverse[0].args.lon===103.81&&reverse[0].args.lat===23.09&&
      Object.keys(reverse[0].args).sort().join()==='key,lat,lon'"""),
      'identical points share a single reverse query with native GCJ-02 and no identity')
    p.evaluate("reverse[0].resolve(['中国','云南省','红河州','屏边县'])")
    wait_ui(p,"hasArea('红河州')")
    p.evaluate("""()=>{
      talk(911,entry,'changed');
      $('reloadStationMap').click();
    }""")
    wait_ui(p,"reverse.length===2")
    p.evaluate("reverse[1].resolve(['中国','云南省','绿河州','屏边区'])")
    wait_ui(p,"hasArea('中国 · 云南省 · 绿河州 · 屏边区')")
    check(p.evaluate("""!label().includes('红河')&&mapRemotePosition.qth===entry&&
      activeQsoSegment.registeredQth===entry&&!activeQsoSegment.liveQth.includes('绿河')&&
      qsoSegments.find(s=>s.streamId==='same').registeredRegion.includes('红河')&&
      remotePoints().filter(s=>s.qth===entry).every(s=>s.region.includes('绿河'))"""),
      'manual refresh changes current labels and keeps original QTH, old transmission and live GPS separate')
    p.evaluate("""async()=>{
      await storage.flush();
      window.overlay=storage.getItem('wp-registration-areas-v1');
    }""")
    check(p.evaluate("""overlay.includes('绿河')&&!/T3ST|fixture/.test(overlay)&&!localStorage.getItem('wp-registration-areas-v1')"""),
          'offline overlay saves no credentials or station identifiers in the vault')
    p.reload()
    receive_first(p)
    fixture(p)
    p.evaluate("""()=>{
      Object.defineProperty(navigator,'onLine',{configurable:true,value:false});
      talk(911,entry,'restart');
    }""")
    wait_ui(p,"hasArea('绿河州')")
    check(p.evaluate("!reverse.length&&!forward.length&&mapRemotePosition.xy[0]===103.81&&!mapRemotePosition.online"),
          'offline restart retains the latest name and registered reference')
    p.evaluate("""()=>{
      delete navigator.onLine;window.reference=null;window.dispatchEvent(new Event('online'));
    }""")
    wait_ui(p,'reverse.length===1')
    p.evaluate("reverse[0].resolve(['云南省','新州','新区'])")
    wait_ui(p,"hasArea('新州')")
    check(p.evaluate("forward.length===1&&reverse[0].args.lon===103.81"),'retired forward name still resolves via the last provider reference')
    p.evaluate("""()=>{
      for(const e of stationRegions.values())e.until=0;
      recentStations.get('911').retryAt=0;
      expireStations();
    }""")
    wait_ui(p,"reverse.length===2")
    p.evaluate("reverse[1].resolve([])")
    wait_ui(p,"stationRegions.size===0")
    check(p.evaluate("hasArea('新州')"),'failed revalidation does not roll back a successful name')
    p.close()


def fallbacks(b):
    p=client(b,390,844,False)
    fixture(p,'tianditu')
    p.evaluate("()=>{reference=null;talk(920,entry,'county')}")
    wait_ui(p,"reverse.length===1")
    check(p.evaluate("""reverse[0].name==='tdt_region'&&reverse[0].args.lon===mapRemotePosition.lon&&
        reverse[0].args.lat===mapRemotePosition.lat&&reverse[0].args.key==='tdt-fixture'"""),
        'old name rejected, unique offline WGS84 point goes to the selected provider only')
    p.evaluate("reverse[0].resolve(['云南省','绿河州','新区'])")
    wait_ui(p,"hasArea('绿河州')")
    p.evaluate("""()=>{
      reference=[-89.65,39.78];
      updateParticipantMetadata({sourceId:920,registeredQth:'Springfield · IL · USA'});
    }""")
    wait_ui(p,"reverse.length===2")
    check(p.evaluate("!label().includes('绿河')&&!stationQth(activeQsoSegment).includes('绿河')"),
          'changed registration immediately drops old administrative data')
    p.evaluate("reverse[1].resolve(['New Country','New State','New City','New District'])")
    wait_ui(p,"hasArea('New Country · New State · New City · New District')")
    check(p.evaluate("activeQsoSegment.registeredQth.includes('Springfield')"),'country through district retained overseas')
    p.evaluate("""()=>{
      reference=[10.75,59.91];mapPatience=300;
      updateParticipantMetadata({sourceId:920,registeredQth:'Oslo · Norway'});
    }""")
    wait_ui(p,"reverse.length===3")
    p.evaluate("""()=>{
      updateParticipantMetadata({sourceId:920,streamId:'county',lat:26,lon:121,liveQth:'Radio address'});
      reverse[2].resolve(['Late area']);
    }""")
    check(p.evaluate("mapRemotePosition.pending&&mapRemotePosition.region.includes('正在用地图解析')&&!/经度|Radio/.test($('remoteAddressDisplay').textContent)&&activeQsoSegment.liveQth!==mapRemotePosition.region"),
          'a fix waits for the map, the log never stores the waiting text')
    wait_ui(p,"mapRemotePosition?.region==='Radio address'")
    check(p.evaluate("""mapRemotePosition.lon===121&&stationQth(activeQsoSegment)==='Radio address'&&
        !storage.getItem('wp-registration-areas-v1').includes('Late area')"""),
        'late administrative response cannot displace a real GPS report or update the cache')
    p.close()


def periodic_and_switch(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:true})')
    p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',
        body="window.WAVEPILOT_MAP_CONFIG={provider:'both',amapServiceKey:'rest',tdtKey:'synthetic'}"))
    p.goto(app_url)
    receive_first(p)
    wait_ui(p,"mapOwnPosition?.region.includes('泉州市')")
    p.evaluate("""()=>{
      const base=window.__TAURI__.core.invoke;
      window.replies=[];window.recentName='旧市';
      window.__TAURI__.core.invoke=(cmd,args)=>{
        if(cmd.endsWith('_registered'))return Promise.resolve([103.8,23]);
        if(cmd.endsWith('_region')){
          if(Math.abs(args.lon-103.8)<0.2)return new Promise(done=>replies.push({cmd,done}));
          return Promise.resolve(['本省',recentName]);
        }
        return base(cmd,args);
      };
      window.selectProvider=name=>{
        $('mapProvider').value=name;
        $('mapProvider').dispatchEvent(new Event('change'));
      };
      beginRxTalkspurt({sourceId:930,callsign:'T3ST',streamId:'active',registeredQth:'Pinbian countyHongh · China'});
    }""")
    wait_ui(p,'replies.length===1')
    p.evaluate("replies[0].done(['旧州','旧县'])")
    wait_ui(p,"mapRemotePosition?.region.includes('旧县')")
    p.evaluate("""()=>{
      window.originalNow=Date.now;
      window.shiftClock=ms=>{Date.now=()=>originalNow()+ms;expireStations()};
      shiftClock(180000);
    }""")
    check(p.evaluate("replies.length===1"),'no per-frame reverse traffic during the five-minute window')
    p.evaluate("()=>{recentName='新市';shiftClock(305000)}")
    wait_ui(p,"replies.length===2&&mapOwnPosition.region.includes('新市')")
    p.evaluate("replies[1].done(['新州','新区'])")
    wait_ui(p,"mapRemotePosition.region.includes('新区')")
    check(p.evaluate("stationQth(activeQsoSegment)==='新州 · 新区'"),'stationary host and continuous speaker refresh without clicking')
    p.evaluate("shiftClock(610000)")
    wait_ui(p,'replies.length===3')
    p.evaluate("selectProvider('tianditu')")
    wait_ui(p,"replies.length===4")
    check(p.evaluate("replies[3].cmd==='tdt_region'&&!mapRemotePosition?.region.includes('新区')"),'provider caches are isolated')
    p.evaluate("()=>{replies[3].done(['天地图市','南区']);replies[2].done(['过期结果'])}")
    wait_ui(p,"mapRemotePosition.region.includes('南区')")
    check(p.evaluate("stationQth(activeQsoSegment)==='天地图市 · 南区'&&!storage.getItem('wp-registration-areas-v1').includes('过期结果')"),
      'provider switch ignores a late reply')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        rename(browser)
        fallbacks(browser)
        periodic_and_switch(browser)
        assert not issues,issues
        browser.close()
