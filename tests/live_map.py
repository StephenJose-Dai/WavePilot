"""Additional regressions, using synthetic positions and PCM. Run with CHROMIUM set."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import os, threading
from ui import app_url, app_asset, root, csp, client, receive_first, new, stub, wait_ui, issues, sync_playwright, check


def world_qth(b):
    p=client(b)
    tests=[
      ('Pinbian countyHongh · China','屏边苗族自治县'),
      ('wulumuqi · Xinjiang · China','乌鲁木齐市'),
      ('Wulumuqi County · Xinjiang · China','乌鲁木齐县'),
      ('Pingbian County · Honghe · Yunnan · China','屏边'),
      ('München · Bayern · Deutschland','Munich'),
      ('东京 · 日本','Tokyo'),
      ('São Paulo · Brazil','São Paulo'),
      ('Bogotá · Colombia','Bogotá'),
      ('Springfield · IL · USA','Illinois'),
      ('Springfield · MA · USA','Massachusetts'),
      ('Springfield · USA','ambiguous'),
      ('Cape Town · South Africa','Cape Town'),
      ('Oslo · Norway','Oslo'),
      ('Brisbane · Australia','Brisbane'),
      ('zxxyyyzzz · Peru',None)]
    results=p.evaluate("""async queries=>Promise.all(queries.map(async s=>{
      const q=registeredQuery(s);
      const match=(q.world&&(!q.offline||q.world.state)&&await worldPlaces.search(q.world))||q;
      return match.ambiguous?'ambiguous':match.offline?.label||null;
    }))""",[s for s,_ in tests])
    errors=[(q,part,result) for (q,part),result in zip(tests,results)
            if not (part in (result or '') if part else result is None)]
    assert not errors, errors
    for i,(qth,label) in enumerate(tests[:3]+tests[8:10]):
        p.evaluate("""([i,registeredQth])=>{
          endRxTalkspurt({});
          beginRxTalkspurt({sourceId:String(880+i),callsign:'QTH'+i,streamId:'world-'+i,registeredQth});
        }""",[i,qth])
        wait_ui(p,"mapRemotePosition?.callsign==='QTH"+str(i)+"'&&mapRemotePosition.source==='登记地估算'")
        region=p.evaluate("mapRemotePosition.region")
        assert label in region and qth not in region and qth in p.evaluate("$('stationRoster').firstElementChild.title"),region
    check(True,'radio roster and map name the place, the original entry is in the tooltip')
    check(True,'countries, multilingual aliases, administrative pairs, abbreviations, homonyms and unknown QTH')
    p.close()


def general_places(b):
    p=client(b)
    stats=p.evaluate("""()=>{
      const stats={checked:0,resolved:0,duplicate:0,ambiguous:0,errors:[]};
      for(const [province,city,county,enCity,enCounty,lon,lat] of adminAreas){
        const label=composeAdminRegion([province,city,county]);
        for(const [n,query] of [province+city+county, county+' · '+city+' · '+province+' · 中国',
            enCity+' '+enCounty+' · '+province+' · China',
            enCounty+' District, '+enCity+' City, '+province+', China',enCity+' '+enCounty+' · China'].entries()){
          stats.checked++;
          const q=registeredQuery(query);
          if(q.offline?.label.startsWith(province)&&q.offline.label.endsWith(county)&&q.offline.lon===lon&&q.offline.lat===lat)stats.resolved++;
          else if(q.address?.startsWith(province)&&q.address.endsWith(county))stats.duplicate++;
          // Two counties of one city that are written alike: the city is certain.
          else if(n>=2&&(q.ambiguous||q.offline?.label.startsWith(province)&&adminAreas.filter(r=>r[1]===city&&r[4].replace(/[^a-z]/ig,'').toLowerCase()===enCounty.replace(/[^a-z]/ig,'').toLowerCase()).length>1))stats.ambiguous++;
          else if(stats.errors.length<10)stats.errors.push([query,q]);
        }
      }
      return stats;
    }""")
    assert not stats['errors'] and stats['resolved']>=stats['checked']*.97,stats
    check(True,'all administrative records · '+str(stats))
    check(p.evaluate("""()=>[
        ['廣東省深圳市南山區','南山区'],['Nanshan Qu, Shenzhen Shi, Guangdong, CN','南山区'],
        ['Xi’an Yanta · Shaanxi · China','雁塔区'],['Nanjing Jiangning · Shanghai Shandong Jiangsu · China','江宁区'],
        ['Haidian District, Beijing, China','海淀区'],['Xihu, Hangzhou, Zhejiang, China','西湖区'],
        ['陝西省西安市新城區','西安市'],['Qīngdǎo Láoshān District, Shandong, China','崂山区'],
        ['Chengdu · Xindu · Sichuan · China','新都区'],['Pudong New Area, Shanghai, China','浦东新区'],
        ['Taipei City · Taiwan','台北'],['Sydney, NSW, Australia','Sydney'],['Macao · China','澳门'],['Macau · China','澳门'],
        ['Chongqing · Sichuan Guizhou Chongqing Yunnan · China','重庆市'],['Shanghai/Pudong/China','浦东新区'],
        ['Tianjin · Tianjin Hebei Shanxi · China','天津市'],['Fuzhou · Fujian · Zhejiang Fujian Jiangxi · China','福州市'],
        ['Paris · France','Paris'],['London · England · United Kingdom','London']
      ].every(([s,part])=>registeredQuery(s).offline?.label.includes(part))&&
      !registeredQuery('Gulou · Jiangsu · China').offline&&
      (q=>q.corrected&&q.offline.label.includes('南山区'))(registeredQuery('Shenzhen Nanshan · Heilongjiang · China'))&&
      !registeredQuery('Unknown · Guangdong · China').address&&
      registeredQuery('Shenzhen Nanshan Tech Park · Guangdong · China').offline?.label.includes('南山')"""),
      'multiple provinces, district order, traditional names, accents, international names and ambiguity')
    check(p.evaluate("""()=>[
        [{gps:{coords:{latitude:34.2,longitude:108.93}}},108.93,34.2],
        [{location:{geometry:{type:'Point',coordinates:[-73.9,40.8]}}},-73.9,40.8],
        [{position:{Lat:'0',Lng:'115.04'}},115.04,0],
        [{gps_lat:-33.865,gps_lon:151.209},151.209,-33.865],
        [{liveQth:'经度 118.1° · 纬度 24.5°'},118.1,24.5],
        [{location:'latitude: 49.88 longitude: -119.2'},-119.2,49.88],
        [{position:'POINT(-4.2 40.3)'},-4.2,40.3],
        [{location:'24.5,118.2'},118.2,24.5]
      ].every(([input,x,y])=>{const m=normalizeStationMeta(input);return m.lat===y&&m.lon===x&&!m.liveQth;})&&
      !reportedCoords({location:'12,35'})&&!reportedCoords({position:{valid:false,coords:{lat:15,lon:38}}})&&
      !reportedCoords({gps_lat:91,gps_lon:160})&&!reportedCoords({lat:0,lon:0})&&
      !reportedArea('对方 DMR 定位')&&!reportedArea('GPS position')&&
      reportAddress({location:{address:{province:'安徽省',city:'合肥市',county:'肥西县'}}})==='安徽省 · 合肥市 · 肥西县'"""),
      'labelled axes, nested fixes, GeoJSON, explicit address, validation and ambiguous pairs')
    check(p.evaluate("""()=>[
        [117.66156,24.50927,'漳州'],[87.52533,43.83919,'乌鲁木齐'],
        [113.95319,22.56416,'南山区'],[121.56,25.04,'台北'],[151.209,-33.865,'Sydney'],
        [2.35,48.86,'Paris'],[139.69,35.69,'Tokyo']
      ].every(([lon,lat,name])=>nearbyPlace({lon,lat}).includes(name))&&
      !nearbyPlace({lat:-22.5,lon:112.5})&&!nearbyPlace({lat:0,lon:0})&&
      stationQth({liveQth:'经度 117.66156° · 纬度 24.50927°',registeredQth:'异地'}).includes('漳州')"""),
      'offline coordinates and history across different countries, no fabricated location at sea')
    p.close()


def address_and_route(b):
    p=client(b)
    check(p.evaluate("""()=>{
      const q=registeredQuery('Chengdu Xindu · Sichuan Guizhou Chongqing Yunnan · China');
      return q.offline?.label==='四川省 · 成都市 · 新都区'&&
        nearbyAdmin({lon:87.52533,lat:43.83919}).includes('乌鲁木齐市')&&
        !nearbyAdmin({lon:151,lat:-35});
    }"""),'city plus district, northwest GNSS and non-domestic fix')
    check(p.evaluate("""()=>{
      const row=activeQsoSession,fix=localCoordinates();
      row.localQth='行政区信息待解析';row.localFix=fix;
      const old={id:'away',localQth:'行政区信息待解析',localFix:'经度 88.1° · 纬度 42.1°'};
      qsoRecords.push(old);
      mapOwnPosition.region='测试省 · 测试市 · 测试区';
      reconcileLocalAddress(true);
      qsoRecords.pop();
      return row.localQth===mapOwnPosition.region&&old.localQth==='行政区信息待解析'&&
        !weatherPlace({lat:31.25,lon:121.5,region:'经度 121.50000° · 纬度 31.25000°'},false).includes('经度');
    }"""),'address repair never migrates a distant session or exposes coordinates as weather place')
    check(p.evaluate("""()=>{
      endRxTalkspurt({});
      beginRxTalkspurt({sourceId:'1234567',streamId:'original',callsign:'BG7XYZ',originalCallsign:'BV1ABC',gatewayCallsign:'BG7XYZ'});
      const alias=(streamId,talkerAlias)=>handleLink({token:linkToken,event:'alias',data:{streamId,sourceId:1234567,talkerAlias}});
      alias('original','BV1ABC Tom');
      alias('another','Wrong stream');
      const text=$('remoteRoute').textContent;
      return text.includes('BV1ABC Tom')&&text.includes('BG7XYZ')&&!text.includes('Wrong')&&
        qsoTable().some(row=>row.at(-1).includes('BV1ABC Tom'));
    }"""),'relay, original sender and on-air alias stay on the originating stream and export')
    check(p.evaluate("""()=>{
      endRxTalkspurt({});
      state.identityName='My Name';state.callsign=activeQsoSession.localCall;
      startQsoSegment('TX');
      return $('remoteCallsignDisplay').textContent===state.callsign+' My Name'&&$('remoteRoute').hidden;
    }"""),'local speaker name and no stale relay')
    check(p.evaluate("""async()=>{
      const base=window.__TAURI__.core.invoke;let n=0;
      window.__TAURI__.core.invoke=async(cmd,a)=>{if(cmd==='tdt_region'){n++;throw 'HTTP 403';}return base(cmd,a);};
      for(let i=0;i<4;i++)await placeLookup('tdt_region',{}).catch(()=>{});
      window.__TAURI__.core.invoke=base;
      return n===1&&!!tdtHold('geo')&&!tdtHold('vec');
    }"""),'geocoding authorization cooldown does not disable working tiles')
    p.close()
    for w in (360,820,1440):
        p=client(b,w,680,w>1000)
        check(p.evaluate("""async()=>{
          navigate('account');
          const sidebar=document.querySelector('.sidebar');
          const y=sidebar.getBoundingClientRect().top;
          document.querySelector('.main-area').style.minHeight='2600px';
          window.scrollTo(0,850);
          await new Promise(resolve=>requestAnimationFrame(resolve));
          return sidebar.offsetHeight>0&&Math.abs(y-sidebar.getBoundingClientRect().top)<1&&
            getComputedStyle(sidebar).position==='fixed';
        }"""),'navigation remains anchored '+str(w))
        p.close()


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
       $('stationMapMarkers').childElementCount===4 && $('stationMapOverlay').childElementCount===3 && sdkView().stations.filter(p=>p.current).length===1 &&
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


def station_reports(b):
    for width in (1440,390):
        p=new(b,width,865)
        p.add_init_script('('+stub+')({ready:true,login:false,auto:true,desktop:'+str(width>800).lower()+'})')
        p.route('**/map-config.local.js',lambda r:r.fulfill(content_type='application/javascript',
            body="window.WAVEPILOT_MAP_CONFIG={provider:'both',amapServiceKey:'rest',tdtKey:'synthetic'}"))
        p.goto(app_url)
        receive_first(p)
        wait_ui(p,"mapOwnPosition?.region.includes('泉州市')")
        p.evaluate("""()=>{
          window.pending=[];window.dir=[];window.host=mapOwnPosition.region;
          const old=window.__TAURI__.core.invoke;
          window.__TAURI__.core.invoke=(name,a)=>{
            if(name==='amap_registered')return new Promise(done=>dir.push({done,a}));
            if(name==='amap_region')return new Promise(done=>pending.push({done,a}));
            return old(name,a);
          };
          window.send=(event,data)=>handleLink({token:linkToken,event,data});
          send('rx',{sourceId:801,callsign:'A',streamId:'a',registeredQth:'Beijing · Beijing · China'});
          send('position',{sourceId:801,streamId:'a',lat:0,lon:0,liveQth:'对方 DMR 定位'});
          send('position',{sourceId:801,streamId:'a',lat:120,lon:115});
        }""")
        check(p.evaluate("dir.length===1&&dir[0].a.address.includes('北京')"),'known city still requests online geocoding')
        p.evaluate('dir.shift().done(null)')
        wait_ui(p,"mapRemotePosition?.source==='登记地估算'")
        check(p.evaluate("""mapRemotePosition?.source==='登记地估算'&&
          $('mapRemoteRegion').textContent.includes('北京市')&&
          $('remoteGpsDisplay').textContent==='尚未收到对方 GPS'&&pending.length===1&&
          pending[0].a.lon===amapPosition(mapRemotePosition)[0]"""),
          'no valid report preserves complete registered address')
        p.evaluate("""()=>{
          window.oldDirectoryArea=pending.shift();
          send('position',{sourceId:801,streamId:'a',lat:31.25,lon:121.5,liveQth:'对方 DMR 定位'});
          send('position',{sourceId:801,streamId:'a',lat:31.25,lon:121.5});
          updateParticipantMetadata({sourceId:801,registeredQth:'Changed directory entry'});
        }""")
        check(p.evaluate("""pending.length===1&&pending[0].a.lon===amapPosition(mapRemotePosition)[0]&&
          pending[0].a.lon!==121.5&&['mapRemoteRegion','stationRoster','remoteGpsDisplay','stationMapMarkers'].every(id=>
          $(id).textContent.includes('正在用地图解析')&&!/上海市|经度/.test($(id).textContent)&&!$(id).textContent.includes('对方 DMR 定位'))"""),
          'one AMap GCJ query per stable report, neither numbers nor a guess until its reply')
        p.evaluate("""()=>{
          send('end',{sourceId:801,streamId:'a'});
          send('rx',{sourceId:802,callsign:'B',streamId:'b',registeredQth:'测试街 · Macao · China'});
          send('gps',{sourceId:802,streamId:'b',position:{coords:{latitude:-22.5,longitude:112.5}}});
          oldDirectoryArea.done(['过期的登记地']);dir[0].done([111,35]);pending[0].done(['上海市','上海市','浦东新区']);pending[1].done([]);
        }""")
        wait_ui(p,"recentStations.get('801').point.region==='上海市 · 浦东新区'")
        check(p.evaluate("""dir[0].a.address.includes('澳门')&&mapRemotePosition.stationKey==='802'&&
          mapRemotePosition.lat===-22.5&&$('remoteAddressDisplay').textContent.includes('纬度 -22.50000°')&&
          $('stationRoster').textContent.includes('上海市 · 浦东新区')&&mapOwnPosition.region===host&&
          qsoSegments.find(s=>s.sourceId==='801').liveQth==='上海市 · 浦东新区'"""),
          'out of order directory and reverse results never cross stations or hide a southern fix')
        p.evaluate("""()=>{
          send('location',{source_id:802,stream_id:'b',latitude:'30',longitude:'116'});
          send('position',{sourceId:802,streamId:'b',lat:31,lon:117});
          pending[3].done(['安徽省','合肥市','测试区']);
          pending[2].done(['旧地址']);
        }""")
        wait_ui(p,"mapRemotePosition?.region.includes('合肥市')")
        check(p.evaluate("""['stationRoster','mapRemoteRegion','remoteAddressDisplay','remoteGpsDisplay','remoteWeatherPlace',
          'stationMapMarkers'].every(id=>$(id).textContent.includes('安徽省 · 合肥市 · 测试区'))&&
          activeQsoSegment.remoteFix.includes('经度 117.000000°')&&activeQsoSession.remoteQth.includes('合肥市')"""),
          'newest report wins across roster, card, map, weather and QSO history')
        p.evaluate("""()=>{
          send('position',{sourceId:803,streamId:'c',gps:{lat:24.5,lng:118.1}});
          send('rx',{sourceId:803,callsign:'C',streamId:'c',registeredQth:'Unknown'});
          $('mapProvider').value='tianditu';$('mapProvider').dispatchEvent(new Event('change'));
        }""")
        wait_ui(p,"mapRemotePosition?.region.includes('思明区')")
        p.evaluate("pending[4].done(['过期的高德结果'])")
        check(p.evaluate("""mapRemotePosition.stationKey==='803'&&mapRemotePosition.region.includes('思明区')&&
          ops.some(([n,a])=>n==='tdt_region'&&a.lon===118.1&&a.lat===24.5)&&
          $('mapRemoteRegion').textContent.includes('思明区')"""),
          'early GPS accepted, Tianditu receives WGS84 and rejects late AMap response')
        p.evaluate("""()=>{
          send('rx',{sourceId:804,callsign:'D',streamId:'d',registeredQth:'Other place',
                   liveQth:'福建省 · 厦门市 · 湖里区'});
        }""")
        wait_ui(p,"mapRemotePosition?.source==='上报地址'&&mapRemotePosition.verifiedRegion")
        check(p.evaluate("""mapRemotePosition.region==='福建省 · 厦门市 · 思明区'&&activeQsoSegment.reportedQth==='福建省 · 厦门市 · 湖里区'&&
          !$('remoteAddressDisplay').textContent.includes('Other place')"""),'reported address without GPS takes priority')
        p.evaluate("""()=>{
          send('rx',{sourceId:805,callsign:'E',streamId:'e',destinationId:91,gatewayId:7});
          send('frame',{srcId:805,streamId:'e',gpsLat:22.5,gpsLng:110});
        }""")
        check(p.evaluate("mapRemotePosition.lat===22.5&&mapRemotePosition.lon===110"),
          'voice metadata with no gateway still supplies coordinates')
        p.evaluate("""()=>{
          send('end',{sourceId:805,streamId:'e',lat:0,lon:-115,liveQth:'Reported area'});
        }""")
        check(p.evaluate("""mapRemotePosition.lat===0&&mapRemotePosition.lon===-115&&qsoSegments[0].reportedQth==='Reported area'&&
          mapRemotePosition.region===qsoSegments[0].liveQth"""),'position fields accepted on voice and end, zero latitude is valid')
        p.evaluate("""()=>{
          $('mapProvider').value='amap';$('mapProvider').dispatchEvent(new Event('change'));
          window.pending=[];
          send('rx',{sourceId:881,streamId:'old',callsign:'W1',registeredQth:'Wuhan Wuchang · Hubei · China'});
          send('end',{sourceId:881,streamId:'old'});
          send('rx',{sourceId:881,streamId:'new',callsign:'W1',gps:{coords:{longitude:113.95,latitude:22.56}}});
          send('gps',{sourceId:881,streamId:'old',liveQth:'经度 120.13333° · 纬度 30.26667°'});
          send('rx',{sourceId:882,streamId:'other',callsign:'W2',location:{geometry:{type:'Point',coordinates:[113.95,22.56]}}});
        }""")
        check(p.evaluate("""pending.length===2&&mapRemotePosition.stationKey==='882'&&
          qsoSegments.find(row=>row.streamId==='old').liveQth.includes('西湖')&&
          qsoSegments.find(row=>row.streamId==='new').liveQth.includes('南山')"""),
          'reverse lookup shared by coordinates without mixing speaker and historical reports')
        p.evaluate("""()=>{
          pending[1].done(['浙江省','杭州市','西湖区']);
          pending[0].done(['广东省','深圳市','南山区']);
        }""")
        wait_ui(p,"mapRemotePosition?.region==='广东省 · 深圳市 · 南山区'")
        check(p.evaluate("""qsoSegments.find(row=>row.streamId==='old').liveQth==='浙江省 · 杭州市 · 西湖区'&&
          ['new','other'].every(s=>qsoSegments.find(row=>row.streamId===s).liveQth==='广东省 · 深圳市 · 南山区')&&
          $('remoteWeatherPlace').textContent==='广东省 · 深圳市 · 南山区'&&mapRemotePosition.lon===113.95"""),
          'late positions repair only their own stream and update shared live weather, map and history')
        p.evaluate("""async()=>{
          send('rx',{sourceId:806,callsign:'F',streamId:'f',lat:30,lon:110});
          const outstanding=pending.at(-1);
          send('position',{sourceId:807,streamId:'future',lat:26,lon:110});
          await disconnectLink();
          outstanding.done(['Stale']);
        }""")
        check(p.evaluate("!earlyReports.size&&!recentStations.size&&!mapRemotePosition&&!$('stationRoster').textContent"),
          'disconnect drops unmatched and in-flight reports')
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
    wait_ui(p,"attempts===1&&accessRefused&&$('allowGps').disabled")
    check(p.evaluate("!launchAttempted&&!storageProof.recording&&document.querySelector('.app-shell').inert"),'directory refusal locks app until exit')
    p.reload()
    wait_ui(p,"storage.ready")
    p.evaluate("cancel=false")
    p.click('#allowGps')
    p.wait_for_timeout(5800)
    wait_ui(p,'launchAttempted')
    check(p.evaluate("waitingForFix&&!mapOwnPosition&&storageProof.directory==='primary:Documents/Test'&&attempts===1"),'stale coordinates discarded, confirmed permission retained')
    p.evaluate("emitFix({...fresh,timestamp:Date.now()})")
    check(p.evaluate("!waitingForFix&&gpsAccuracy===13&&mapOwnPosition.lat===25"),'fresh position arrives after stale callback')
    p.evaluate("probeStorage(true)")
    check(p.evaluate("attempts===1"),'persisted permission does not prompt again')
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
    p.reload()
    wait_ui(p,"!$('grantAudio').hidden&&storage.ready")
    p.check('#ipFallbackConsent')
    p.click('#allowGps')
    p.click('#allowTxMic')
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


def host_only(b):
    p=new(b)
    p.add_init_script('('+stub+')({ready:true,login:false,auto:false});'+"""
      window.inputs=[{kind:'audioinput',deviceId:'rdp',label:'Remote Audio'}];
      window.web='prompt';window.touches=0;window.prompts=0;window.alternate=0;
      window.remote=true;window.rdp=true;window.allowOS=true;
      navigator.permissions.query=async({name})=>({state:name==='microphone'?web:'granted'});
      navigator.geolocation.getCurrentPosition=ok=>{alternate++;ok({coords:{latitude:20,longitude:120,accuracy:1}})};
      navigator.mediaDevices.enumerateDevices=async()=>inputs;
      navigator.mediaDevices.getUserMedia=async options=>{
        touches++;window.audioOptions=options;
        const ac=window.sourceCtx=new AudioContext(),out=ac.createMediaStreamDestination();
        const osc=ac.createOscillator();osc.connect(out);osc.start();await ac.resume();
        window.inputTrack=out.stream.getAudioTracks()[0];return out.stream;
      };
      const cmd=window.__TAURI__.core.invoke;
      window.__TAURI__.core.invoke=async(n,a)=>{
        if(n==='shell_state')return {desktop:true,os:'windows'};
        if(n==='device_access'){
          if(a.kind==='mic')return allowOS?'granted':'denied';
          if(a.kind==='web-mic'){prompts++;web='granted';return web;}
          if(a.kind==='location')return {remoteSource:remote,remoteSession:rdp,
            timestamp:Date.now(),source:'Windows Wi-Fi',
            coords:{latitude:remote?20:26,longitude:110,accuracy:remote?1:24}};
        }
        return cmd(n,a);
      };
    """)
    p.goto(app_url)
    wait_ui(p,"!$('grantAudio').hidden&&storage.ready")
    p.check('#ipFallbackConsent')
    p.click('#allowGps')
    p.wait_for_selector('#micConsent[open]')
    check(p.evaluate("!launchAttempted&&!prompts&&!touches&&document.querySelector('.app-shell').inert"),'no application mic approval inferred from system access')
    p.click('#micConsent [value=cancel]')
    wait_ui(p,"accessRefused&&$('allowGps').disabled&&!$('permissionErrorDetail').hidden")
    check(p.evaluate('!launchAttempted&&!prompts&&!touches'),'declining mic access holds gate without capture')
    p.reload()
    wait_ui(p,"!$('grantAudio').hidden&&storage.ready")
    p.check('#ipFallbackConsent')
    p.click('#allowGps')
    p.click('#allowTxMic')
    wait_ui(p,"launchAttempted&&hostStatus==='redirected'")
    check(p.evaluate("""prompts===1&&!touches&&!alternate&&!mapOwnPosition&&state.gpsLat===null&&
        !localCoordinates()&&!$('hostLocationHelp').hidden&&waitingForFix&&inputProblem.includes('远程')"""),
          'ignores redirected 1m fix, WebView and IP substitute while permissions succeed')
    p.evaluate("""()=>{clearInterval(winFixTimer);remote=null;$('acceptCoarse').checked=true;return refreshFix()}""")
    check(p.evaluate("hostStatus==='unverified'&&!mapOwnPosition&&!alternate"),'unknown provenance in RDP never accepted as coarse')
    p.evaluate("""()=>{connected=true;dmrReady=true;createQsoSession();navigate('radio');paintDmr();
      beginRxTalkspurt({callsign:'EXAMPLE',sourceId:'701',streamId:'T'});
      endRxTalkspurt({streamId:'T'});
      updateParticipantMetadata({sourceId:'701',registeredQth:'Harbin Heilongjiang · Heilongjiang Jilin Liaoning · China'});
    }""")
    wait_ui(p,"mapRemotePosition?.source==='登记地估算'")
    check(p.evaluate("""!mapOwnPosition&&mapRemotePosition.lat>45&&mapRemotePosition.lat<46&&
        $('mapRemoteRegion').textContent.includes('哈尔滨')&&
        $('mapRemoteRegion').textContent.includes('哈尔滨市')&&
        !$('stationRoster').textContent.includes('估算')&&!$('stationMapMarkers').textContent.includes('城市估算')&&$('remoteGpsDisplay').textContent==='尚未收到对方 GPS'&&
        $('stationMapMarkers').childElementCount===1&&qsoSegments[0].remoteFix.includes('WGS84')"""),
          'Harbin registered after RX end appears with no host fix and no GPS mislabelling')
    check(p.evaluate("""registeredQuery('Fuzhou · Zhejiang Fujian Jiangxi · China').ambiguous&&
        registeredQuery('Fuzhou Fujian · Zhejiang Fujian Jiangxi · China').offline.label.includes('福州')&&
        !registeredQuery('None · Shanghai Shandong Jiangsu · China').address"""),'rejects ambiguous and missing cities')
    p.evaluate("""()=>{beginRxTalkspurt({callsign:'EXAMPLE2',sourceId:'702',streamId:'U',registeredQth:'Shenyang · Heilongjiang Jilin Liaoning · China'});
      updateParticipantMetadata({sourceId:'701',lat:44.2,lon:126.1});}""")
    check(p.evaluate("remotePoints().length===2&&mapRemotePosition.stationKey==='702'&&recentStations.get('701').point.lat===44.2"),
          'late GPS replaces only its own city, next speaker stays current')
    p.evaluate('()=>{remote=false;return refreshFix()}')
    check(p.evaluate("""!hostStatus&&!waitingForFix&&mapOwnPosition.lat===26&&gpsAccuracy===24&&
          !alternate&&$('hostLocationHelp').hidden&&$('stationMapMarkers').childElementCount===3"""),
          'accepts verified host Wi-Fi in an active RDP session and recovers map')
    p.evaluate("()=>toggleDmr()")
    check(p.evaluate("!capture&&!touches"),'RDP-only redirected input does not start microphone')
    p.evaluate("""()=>{inputs.push({kind:'audioinput',deviceId:'physical',label:'USB Microphone'});return toggleDmr()}""")
    wait_ui(p,"capture?.stream")
    check(p.evaluate("touches===1&&audioOptions.audio.deviceId.exact==='physical'&&inputTrack.readyState==='live'"),'TX selects host input only after click')
    p.evaluate("()=>toggleDmr()")
    check(p.evaluate("!capture&&inputTrack.readyState==='ended'&&touches===1"),'stop TX closes the media track')
    p.evaluate("sourceCtx.close()")
    p.evaluate("""async()=>{inputs.pop();await syncMicInputs();$('captureDevice').value='rdp';
      $('captureDevice').dispatchEvent(new Event('change'));}""")
    wait_ui(p,"!inputProblem")
    p.evaluate("()=>toggleDmr()")
    check(p.evaluate("touches===2&&audioOptions.audio.deviceId.exact==='rdp'&&!!capture?.stream"),'redirected microphone requires explicit selection and PTT')
    p.evaluate("()=>toggleDmr()")
    p.evaluate("sourceCtx.close()")
    p.evaluate("()=>{rdp=false;remote=true;return refreshFix()}")
    check(p.evaluate("hostStatus==='redirected'&&!mapOwnPosition&&remotePoints().length===2"),'remote signal outside RDP rejected without dropping other stations')
    p.evaluate("()=>{allowOS=false;return checkStartupPermissionStates()}")
    check(p.evaluate("$('gpsGate').classList.contains('visible')&&!capture&&touches===2"),'system denial overrides prior WebView grant')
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
    kept=p.evaluate('''async()=>{
        const run=async worklet=>{
          const ctx=new AudioContext(),osc=ctx.createOscillator();await ctx.resume();osc.frequency.value=440;osc.start();
          if(!worklet)Object.defineProperty(ctx,'audioWorklet',{value:null});
          const got=[];const tap=await tapMic(ctx,osc,f=>{if(f)got.push(...f);});
          const pause=ms=>new Promise(r=>setTimeout(r,ms));
          await pause(200);got.length=0;const start=ctx.currentTime;
          for(let i=0;i<5;i++){const t=performance.now();while(performance.now()-t<300);await pause(120);}
          const want=(ctx.currentTime-start)*8000;await pause(80);closeTap(tap);await ctx.close();
          let jumps=0;for(let i=2;i<got.length;i++)if(Math.abs(got[i]-2*Math.cos(2*Math.PI*440/8000)*got[i-1]+got[i-2])>.05)jumps++;
          return {part:got.length/want,jumps};
        };
        return {worklet:await run(true),window:await run(false)};
    }''')
    print(kept)
    check(kept['worklet']['part']>.93 and kept['worklet']['jumps']==0,'microphone loses nothing while the window is busy')
    p.close()


def mirrored_and_registered(b):
    p=client(b)
    p.evaluate("()=>{endRxTalkspurt({});window.send=(event,data)=>handleLink({token:linkToken,event,data})}")
    p.evaluate("""()=>{
      send('rx',{sourceId:4609001,callsign:'BG9JFQ',streamId:'h1'});
      send('position',{sourceId:4609001,streamId:'h1',lat:-36.08459,lon:103.4532});
    }""")
    check(p.evaluate("""mapRemotePosition.lat===36.08459&&mapRemotePosition.lon===103.4532&&/甘肃省.*兰州/.test(stationPlaces.nearby(mapRemotePosition))&&
      $('stationRoster').textContent.includes('已纠正南北纬')&&activeQsoSegment.remoteFix.includes('纬度 36.084590°')"""),
      'a mirrored latitude of a Chinese station is put right and marked')
    p.evaluate("""()=>{
      send('position',{sourceId:4609002,streamId:'h2',lat:-36.08459,lon:103.4532});
      send('rx',{sourceId:4609002,callsign:'BG9JFR',streamId:'h2'});
    }""")
    check(p.evaluate("mapRemotePosition.stationKey==='4609002'&&mapRemotePosition.lat===36.08459&&mapRemotePosition.corrected==='南北纬'"),'also when it precedes the voice')
    check(p.evaluate("""()=>{
      const h=(lat,lon,call,id)=>stationPlaces.hemisphere({lat,lon},call,id);
      return h(-36.08,103.45,'VK2ABC','5052001')===null&&      // not a Chinese station
        h(-33.87,151.21,'BG5ABC','4605001')===null&&           // Sydney
        h(-31.95,115.86,'BG1ABC','4601001')===null&&           // Perth, by a Beijing station
        h(-31.25,121.5,'BG4ABC','4604001')?.lat===31.25&&      // inland Australia mirrors Shanghai, its own province
        h(36.08,-103.45,'BG9JFQ','4609001')?.lon===103.45&&
        h(36.08,103.45,'BG9JFQ','4609001')===null&&h(-36.08,103.45,'','4609001')?.lat===36.08;
    }"""),'stations that really are in the south stay there')
    check(p.evaluate("""()=>{const q=s=>registeredQuery(s,'BG9SYY'),t='Qing Hai · Shaanxi Ningxia Gansu Qinghai · China';
      return !q(t).offline&&!q(t).world&&stationPlaces.province(t).label==='青海省（仅省级）'&&
        q('Beijing · Beijing · China').offline.label.includes('北京')}"""),'a province is not taken for a town')
    check(p.evaluate("""()=>[
        ['neimengguchifengshihongshanqu · Inner Mongolia · China','BG3LBO','内蒙古自治区 · 赤峰市 · 红山区'],
        ['Shandong Weihai · Beijing · China','BI4IPW','山东省 · 威海市'],['Zhongshan · Hunan Guangdong Guangxi Hainan · China','BD7NUS','广东省 · 中山市'],
        ['datong · Shaanxi Ningxia Gansu Qinghai · China','BI3THH','山西省 · 大同市'],['Chaoyang · Beijing · China','BG1AAA','北京市 · 朝阳区'],
        ['Baotou · Inner Mongolia · China','BG3HAF','内蒙古自治区 · 包头市'],['Urumqi · Xinjiang · China','BG0EET','新疆维吾尔自治区 · 乌鲁木齐市'],
        ['Fuzhou · China','BG5SLZ','福建省 · 福州市'],['Fuzhou · China','BG5IAA','江西省 · 抚州市'],['Xiameng · Zhejiang Fujian Jiangxi · China','BG5WIC','福建省 · 厦门市'],
        ['dg · Hunan Guangdong Guangxi Hainan · China','BD7IHG','广东省 · 东莞市'],['Shaanxi XiAn · China','BI9CQB','陕西省 · 西安市']
      ].every(([q,call,label])=>registeredQuery(q,call).offline?.label===label)"""),'pinyin joined, split, misspelt, abbreviated or under the wrong province')
    check(p.evaluate("""()=>[['Xinjiang · China','BG0FRZ','新疆'],['Si Chuan Sheng · China','BH8EFZ','四川省'],['Shanghai Shandong Jiangsu · China','BI4JYT','山东省']]
      .every(([q,call,name])=>!registeredQuery(q,call).offline&&stationPlaces.province(q,call).label.startsWith(name))"""),'a bare province never becomes a county')
    check(p.evaluate("""async()=>{
      const at=async q=>(await geography.local(registeredQuery(q))).offline?.label||'';
      return (await at('Kimswerd · Friesland · Netherlands')).includes('荷兰')&&(await at('Seoul · Seoul · Korea Republic Of')).includes('韩国')&&
        !(await at('Petersburg · Nebraska · United States')).includes('Virginia')&&!(await at('Krzeczow · lodzkie · Poland')).includes('Lesser')&&
        (await at('Waipu · North Island 1 · New Zealand')).includes('Waipu');
    }"""),'country and state spellings of the public user list')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        for test in (world_qth,general_places,address_and_route,stations,station_reports,animation,permission,windows_quality,host_only,mirrored_and_registered,playback):
            test(browser)
        assert not issues,issues
        browser.close()
