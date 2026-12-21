"""Network-isolated administrative-name and independent data update regressions."""
import hashlib
import json
from ui import client, receive_first, check, issues, os, sync_playwright, wait_ui, root


def unified(browser):
    p=client(browser)
    p.evaluate("""()=>{
      window.WAVEPILOT_MAP_CONFIG={amapServiceKey:'fixture'};
      const base=window.__TAURI__.core.invoke;
      window.areas=[];window.answer='新州';
      window.__TAURI__.core.invoke=(name,a)=>{
        if(name==='lookup_radioid_user')return Promise.resolve(null);
        if(name==='lookup_brandmeister_profile')return Promise.resolve({devices:[{qth:'旧热点地址'}]});
        if(name==='amap_registered'){areas.push(a);return Promise.resolve([102.1,23.2]);}
        if(name==='amap_region'){
          areas.push(a);
          if(a.lon>130)return new Promise(done=>window.oldResult=done);
          return Promise.resolve(['甲国',answer,'新区']);
        }
        return base(name,a);
      };
      window.speak=(id,fields)=>beginRxTalkspurt({sourceId:id,streamId:'audio'+id,callsign:'T3STA',...fields});
      applyRadioIdentity({callsign:'T3STA',dmrId:'1234567',qth:'旧州旧县'});
    }""")
    wait_ui(p,"$('identityQthDisplay').textContent.includes('新州')")
    check(p.evaluate("""$('profileLocation').value.includes('新区')&&state.registeredQth==='旧州旧县'
        &&$('originalIdentityQth').textContent.includes('旧州旧县')"""),'identity uses current name without changing the RadioID entry')
    p.evaluate("lookupBrandMeisterProfile(true)")
    wait_ui(p,"$('bmDeviceSummary').textContent.includes('新州')")
    check(p.evaluate("$('bmDeviceSummary').title==='旧热点地址'"),'BrandMeister device displays current area and retains original address')
    p.evaluate("""()=>speak(310,{lat:25.8,lon:105,liveQth:'旧州旧县',originalCallsign:'XX1ABC',
      originalQth:'旧海县',gatewayCallsign:'XX2ABC',gatewayLat:21,gatewayLon:115,gatewayQth:'旧区'})""")
    wait_ui(p,"activeQsoSegment.liveQth.includes('新州')&&['origin','gateway'].every(k=>activeQsoSegment[k].includes('新区'))")
    check(p.evaluate("""mapRemotePosition.lon===105&&mapRemotePosition.lat===25.8&&
        activeQsoSegment.reportedQth==='旧州旧县'&&activeQsoSegment.routeSources.origin.raw==='旧海县'&&
        activeQsoSegment.routeSources.gateway.raw==='旧区'&&$('remoteWeatherPlace').textContent.includes('新州')&&
        $('remoteRoute').textContent.includes('新州')&&qsoTable().some(row=>row.at(-1).includes('新区'))"""),
        'GPS beats text, and relay, gateway, weather and exports show the resolved area')
    p.evaluate("""()=>{
      updateParticipantMetadata({sourceId:310,streamId:'audio310',lat:25.8,lon:105,liveQth:'旧州旧县'});
      window.oldSeg=activeQsoSegment;
      speak(311,{liveQth:'文字旧州',registeredQth:'另一处登记地'});
    }""")
    wait_ui(p,"activeQsoSegment.liveQth.includes('新州')&&mapRemotePosition.source==='上报地址'")
    check(p.evaluate("""activeQsoSegment.reportedQth==='文字旧州'&&oldSeg.liveQth.includes('新州')&&
        !JSON.stringify(areas).match(/T3STA|XX1ABC|XX2ABC|1234567/)&&
        !storage.getItem('wp-registration-areas-v1').includes('文字旧州')"""),
        'text-only reports are reverse-checked, live data and station identities stay out of registration cache and queries')
    p.evaluate("""()=>{
      answer='改名州';$('reloadStationMap').click();
    }""")
    wait_ui(p,"$('identityQthDisplay').textContent.includes('改名州')&&mapRemotePosition.region.includes('改名州')")
    check(p.evaluate("oldSeg.liveQth.includes('新州')&&!oldSeg.liveQth.includes('改名州')"),'manual refresh preserves completed talkspurts')
    p.evaluate("""()=>{
      $('ipFallbackConsent').checked=true;
      useIpArea({longitude:131,latitude:31,city:'旧市'});
      useIpArea({longitude:109,latitude:34,city:'另一个旧市'});
    }""")
    wait_ui(p,"mapOwnPosition.region.includes('改名州')")
    p.evaluate("oldResult(['晚到的旧结果'])")
    check(p.evaluate("""state.gpsMode==='ip'&&mapOwnPosition.region.includes('IP 区域估算')&&mapOwnPosition.lon===109&&
      !mapOwnPosition.region.includes('晚到')&&$('localWeatherPlace').textContent.includes('改名州')&&
      $('locationRegion').textContent.includes('改名州')"""),'IP-derived area is labelled approximate, stale result ignored')
    p.evaluate("""()=>{
      window.oldResult=null;
      geography.device([{qth:'31.0, 135.0'}],'T3STA');
    }""")
    wait_ui(p,"typeof window.oldResult==='function'")
    p.evaluate("""()=>{
      applyRadioIdentity({callsign:'X8ABC',dmrId:'1234568',qth:'新账户地址'});
      oldResult(['上一台设备的地址']);
    }""")
    wait_ui(p,"$('identityQthDisplay').textContent.includes('改名州')")
    check(p.evaluate("$('bmDeviceSummary').textContent==='暂不可用'&&!$('bmDeviceSummary').title"),'old response cannot change a new account')
    p.close()


def updates(browser):
    folder=root/'docs'/'geo-data'
    manifest=json.loads((folder/'manifest.json').read_bytes())
    base=json.loads((folder/'base.json').read_bytes())
    pos=next(i for i,v in enumerate(base['adminAreas']) if v[1]=='成都市' and v[2]=='新都区')
    base['adminAreas'][pos][2]='临时新都区'
    base['names']['countries']['NO']='New Norway'
    base['names']['provinces']['Sichuan']='临时新省'
    overrides={}
    def change(name,value):
        data=json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
        overrides[name]=data
        manifest['files'][name]={'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()}
    change('base.json',base)
    manifest['revision']='209901010101'
    hits=[]
    def reply(route):
        name=route.request.url.split('/')[-1]
        hits.append(name)
        data=json.dumps(manifest).encode() if name=='manifest.json' else overrides.get(name) or (folder/name).read_bytes()
        route.fulfill(status=200,content_type='application/json',headers={'Access-Control-Allow-Origin':'*'},body=data)
    p=client(browser)
    p.route('https://stephenjose-dai.github.io/WavePilot/geo-data/**',reply)
    p.set_default_timeout(60000)
    p.evaluate("""()=>{
      window.WAVEPILOT_MAP_CONFIG={};
      const {lon,lat}=registeredQuery('Chengdu Xindu · China').offline;
      beginRxTalkspurt({sourceId:869,streamId:'test869',callsign:'T8STA',lat,lon});
    }""")
    check(p.evaluate("mapRemotePosition.region.includes('新都区')"),'initial provisional name comes from bundled data')
    p.evaluate("geoData.run(true)")
    print('DATA',hits,p.locator('#geoDataStatus').text_content(),flush=True)
    check(p.evaluate("geoData.revision==='209901010101'&&registeredQuery('Chengdu Xindu · China').offline.label.includes('临时新都区')"),
          'new complete index activates without a client update')
    check(p.evaluate("""mapRemotePosition.region.includes('临时新省')&&activeQsoSegment.liveQth.includes('临时新都区')
        &&$('remoteWeatherPlace').textContent.includes('临时新都区')"""),'existing station, weather and active segment reflect data update')
    check(p.evaluate("""async()=>{const q=registeredQuery('Oslo · Norway');return q.world.country==='New Norway'&&
      (await worldPlaces.search(q.world)).offline.label.includes('New Norway')}"""),'overseas data block is read on demand')
    hits.clear()
    manifest['revision']='209901010102'
    manifest['files']['base.json']['sha256']='0'*64
    p.evaluate("geoData.run(true)")
    check(p.evaluate("geoData.revision==='209901010101'") and hits==['manifest.json','base.json'],
          'digest mismatch leaves last successful version active')
    hits.clear()
    p.reload()
    receive_first(p)
    wait_ui(p,"geoData.revision==='209901010101'")
    check(not hits and p.evaluate("registeredQuery('Chengdu Xindu · China').offline.label.includes('临时新都区')"),
          'restart restores verified offline dataset before any remote check')
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=os.getenv('CHROMIUM') or None)
        unified(browser)
        updates(browser)
        assert not issues,issues
        browser.close()
