"""Exercise directory and forward-geocoding freshness without network traffic."""
from ui import client, check, issues, os, sync_playwright, wait_ui


def online_directory(b):
    p=client(b)
    p.evaluate("""()=>{
      window.WAVEPILOT_MAP_CONFIG={amapServiceKey:'fixture',tdtServiceKey:'fixture'};
      const base=window.__TAURI__.core.invoke;
      window.directory=[];window.forward=[];
      window.__TAURI__.core.invoke=(name,args)=>{
        if(name==='lookup_radioid_user'&&args.query==='9876543')return new Promise(resolve=>directory.push({args,resolve}));
        if(name==='amap_region')return Promise.resolve([]); // forward-only provider fixture
        if(name.endsWith('_registered'))return new Promise(resolve=>forward.push({name,args,resolve}));
        return base(name,args);
      };
      window.speak=streamId=>handleLink({token:linkToken,event:'rx',data:{
        sourceId:'9876543',destinationId:46001,streamId}});
      window.answer=(n,qth)=>directory[n].resolve({callsign:'T3STQ',dmrId:'9876543',name:'Test',qth});
      window.station=()=>recentStations.get('9876543');
      speak('one');answer(0,'wulumuqi · Xinjiang · China');
    }""")
    wait_ui(p,'forward.length===1')
    check(p.evaluate("""forward[0].name==='amap_registered'&&forward[0].args.address.includes('乌鲁木齐市')&&
         !/9876543|T3STQ/.test(JSON.stringify(forward[0].args))&&!station().point"""),
         'online query precedes local match and contains no radio ID or callsign')
    check(p.evaluate("$('stationRoster').textContent.includes('正在用地图解析')&&!/wulumuqi|乌鲁木齐/.test($('stationRoster').textContent+$('remoteAddressDisplay').textContent)"),
          'neither the raw entry nor a local guess is shown while the map is asked')
    p.evaluate('forward[0].resolve([87.61,43.82])')
    wait_ui(p,"station().point?.online&&mapRemotePosition.xy[0]===87.61")
    check(p.evaluate("activeQsoSegment.remoteFix.includes('87.610000')&&mapRemotePosition.region.includes('乌鲁木齐市')&&!mapRemotePosition.region.includes('wulumuqi')"),
          'point and Chinese name appear together')
    p.evaluate("speak('two')")
    check(p.evaluate('directory.length===1&&forward.length===1'),'frequent transmissions share fresh data')
    p.evaluate("""()=>{
      callerCache.get('9876543').until=0;
      speak('three');
      answer(1,'Pinbian countyHongh · China');
    }""")
    wait_ui(p,'forward.length===2')
    check(p.evaluate("forward[1].args.address.includes('屏边苗族自治县')&&!mapRemotePosition&&!activeQsoSegment.remoteFix"),
          'new RadioID address immediately invalidates old registration coordinates')
    p.evaluate('forward[1].resolve([103.81,23.09])')
    wait_ui(p,"mapRemotePosition?.online&&mapRemotePosition.xy[0]===103.81")
    check(p.evaluate("""qsoSegments.find(s=>s.streamId==='one').registeredQth.startsWith('wulumuqi')&&
      qsoSegments.find(s=>s.streamId==='one').remoteFix.includes('87.610000')&&
      activeQsoSegment.registeredQth.includes('Pinbian')&&activeQsoSegment.remoteFix.includes('103.810000')"""),
      'known past addresses and coordinates are preserved')
    p.evaluate("$('reloadStationMap').click()")
    wait_ui(p,'directory.length===3')
    p.evaluate("answer(2,'Springfield · IL · USA')")
    wait_ui(p,'forward.length===3')
    check(p.evaluate("forward[2].args.address.includes('Springfield')&&forward[2].args.address.includes('IL')"),
          'manual reload bypasses cached directory and sends overseas city and state')
    p.evaluate('forward[2].resolve(null)')
    wait_ui(p,"mapRemotePosition?.region.includes('Illinois')&&!mapRemotePosition.preview")
    check(p.evaluate("!mapRemotePosition.online&&mapRemotePosition.lon<0"),'overseas local fallback after empty result')
    p.evaluate("window.dispatchEvent(new Event('online'))")
    wait_ui(p,'forward.length===4')
    p.evaluate('forward[3].resolve([-89.65,39.78])')
    wait_ui(p,"mapRemotePosition?.online&&mapRemotePosition.lon===-89.65")
    p.evaluate("""()=>{
      updateParticipantMetadata({sourceId:'9876543',registeredQth:'Paris · France'});
      updateParticipantMetadata({sourceId:'9876543',registeredQth:'Oslo · Norway'});
      forward[5].resolve([10.75,59.91]);forward[4].resolve([2.35,48.85]);
    }""")
    wait_ui(p,'mapRemotePosition?.lon===10.75')
    check(p.evaluate("mapRemotePosition.region.includes('Oslo')"),'late response for former address discarded')
    p.evaluate("""()=>{
      updateParticipantMetadata({sourceId:'9876543',registeredQth:'Tokyo · Japan'});
      handleLink({token:linkToken,event:'gps',data:{sourceId:'9876543',streamId:'three',lat:31.1,lon:121.1,liveQth:'GPS area'}});
      forward[6].resolve([139.7,35.6]);
    }""")
    wait_ui(p,"mapRemotePosition?.source==='对端协议 GPS'")
    check(p.evaluate("mapRemotePosition.lon===121.1&&activeQsoSegment.remoteFix.includes('121.100000')"),
          'reported GPS beats a late online registration')
    p.close()


def provider_and_report(b):
    p=client(b,390,844,False)
    p.evaluate("""()=>{
      activeMap='tianditu';
      window.WAVEPILOT_MAP_CONFIG={amapServiceKey:'must-not-use',tdtServiceKey:'mock-service'};
      const base=window.__TAURI__.core.invoke;
      window.calls=[];
      window.__TAURI__.core.invoke=(cmd,args)=>cmd==='tdt_region'&&args.lon===121.57?
        Promise.resolve(['上海市','浦东新区']):cmd.endsWith('_registered')?
        new Promise(resolve=>calls.push({cmd,args,resolve})):base(cmd,args);
      beginRxTalkspurt({sourceId:501,streamId:'tdt',registeredQth:'Chengdu Xindu · Sichuan · China'});
      updateParticipantMetadata({sourceId:501,streamId:'tdt',liveQth:'上海市浦东新区'});
    }""")
    wait_ui(p,"calls.length===2")
    check(p.evaluate("""calls.every(c=>c.cmd==='tdt_registered'&&c.args.key==='mock-service')&&
        calls[0].args.address.includes('新都区')&&calls[1].args.address.includes('浦东新区')"""),
        'only the selected provider receives normalized addresses')
    p.evaluate("()=>{calls[1].resolve([121.57,31.22]);calls[0].resolve([104.16,30.83])}")
    wait_ui(p,"mapRemotePosition?.source==='上报地址'&&mapRemotePosition.lon===121.57&&mapRemotePosition.verifiedRegion")
    check(p.evaluate("""()=>{
      updateParticipantMetadata({sourceId:501,registeredQth:'Beijing · China'});
      return mapRemotePosition.region==='上海市 · 浦东新区'&&activeQsoSegment.reportedQth==='上海市浦东新区'&&calls.length===2;
    }"""),'reported address outranks registration, even if the latter changes')
    p.evaluate("""()=>{
      beginRxTalkspurt({sourceId:502,streamId:'dup',registeredQth:'上海市浦东新区'});
      beginRxTalkspurt({sourceId:503,streamId:'new',registeredQth:'Tokyo · Japan'});
      beginRxTalkspurt({sourceId:504,streamId:'same',registeredQth:'Tokyo · Japan'});
    }""")
    wait_ui(p,"recentStations.get('502').point?.online")
    check(p.evaluate("calls.length===3"),'same provider and address share in-flight and cached results')
    p.evaluate("calls[2].resolve([139.69,35.68])")
    wait_ui(p,"recentStations.get('503').point?.online&&recentStations.get('504').point?.online")
    p.evaluate("""()=>{
      for(const item of placeCache.values())item.until=0;
      recentStations.get('504').retryAt=0;
      expireStations();
    }""")
    wait_ui(p,"calls.length===4")
    p.evaluate("calls[3].resolve([139.75,35.69])")
    wait_ui(p,"mapRemotePosition?.lon===139.75")
    check(p.evaluate("recentStations.get('503').point.lon===139.69"),'a busy speaker can refresh without moving another station')
    p.evaluate("()=>{mapPatience=200;beginRxTalkspurt({sourceId:505,streamId:'slow',registeredQth:'Chengdu · Sichuan · China'})}")
    wait_ui(p,"recentStations.get('505').point?.preview")
    check(p.evaluate("!activeQsoSegment.remoteFix&&recentStations.get('505').point.region.includes('成都市')&&$('stationRoster').textContent.includes('成都市')"),'a slow map: local reference, kept out of history')
    p.evaluate("calls[4].resolve([2.35,48.85])") # an answer in another country
    wait_ui(p,"recentStations.get('505').point&&!recentStations.get('505').point.preview")
    check(p.evaluate("!recentStations.get('505').point.online&&recentStations.get('505').point.lon>100"),'an absurd answer of the map is not accepted')
    p.evaluate("()=>{beginRxTalkspurt({sourceId:506,streamId:'far',registeredQth:'Springfield · IL · USA'})}")
    wait_ui(p,"calls.length===6")
    p.evaluate("calls[5].resolve([113.2,23.1])")
    wait_ui(p,"recentStations.get('506').point&&!recentStations.get('506').placePending")
    check(p.evaluate("recentStations.get('506').point.lon<0"),'a foreign town is never put into China')
    p.evaluate("disconnectLink()")
    check(p.evaluate('!callerCache.size&&!placeCache.size&&!recentStations.size'),'disconnect clears live directory and geocoding caches')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        online_directory(browser)
        provider_and_report(browser)
        assert not issues,issues
        browser.close()
