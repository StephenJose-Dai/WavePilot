'use strict';
// Live positions never enter the persistent directory cache. No station names
// or radio IDs are added to map requests. All asynchronous consumers check
// ownership again after each lookup, including when changing providers.
const geography=(()=>{
  const live=new Map(),routes=new WeakMap();
  let sequence=0,identityTicket=0,identityDue=Infinity,ipTicket=0,ipDue=Infinity;
  const key=p=>[activeMap,p.lon,p.lat].join(':');
  const last=p=>live.get(key(p))||'';
  function remember(p,region){
    if(!p||!region)return;
    live.delete(key(p));live.set(key(p),region);
    if(live.size>256)live.delete(live.keys().next().value);
  }
  const canSdk=()=>!isTdt()&&!usesWebService()&&amapKeyValue()&&
    $('gridView').getAttribute('aria-pressed')!=='true';
  async function reverse(point,current){
    if(!nativeApp||!navigator.onLine||!current())return null;
    const token=stationServiceKey();
    if(token){
      const parts=await stationRegion(point,token);
      if(!current())return null;
      if(partsRegion(parts))return parts;
    }
    if(!canSdk())return null;
    return new Promise(resolve=>requestSdkRegion(point,resolve));
  }
  async function local(parsed){
    const {world}=parsed;
    const street=world&&/(?:路|街|巷|弄|大道|号|號)$|\b(?:road|avenue|street|boulevard|lane)\b/i.test(world.city);
    if(world&&!street&&(!parsed.offline||world.state)){
      const hit=await worldPlaces.search(world);
      if(hit&&world.code==='CN'){
        const offline=hit.offline&&stationPlaces.domestic(hit.offline,world.fit);
        if(offline)return {offline};
      }else if(hit)return hit;
    }
    return parsed;
  }
  // Map services answer almost anything with some point: a foreign town with one
  // in China, a misspelt one with a street of that name. The local tables know
  // roughly where it must be. They judge the answer, they do not replace it.
  async function plausible(parsed,xy){
    const point=placePoint(xy),code=parsed.world?.code||'CN';
    const reference=parsed.offline||(code==='CN'?null:(await local(parsed)).offline);
    if(reference)return haversineMeters(reference.lat,reference.lon,point.lat,point.lon)<300000;
    const around=stationPlaces.provincesAt(point);
    if(code!=='CN')return !around.size;
    const fit=parsed.world?.fit;
    return around.size>0&&(!fit?.length||fit.some(v=>around.has(v)));
  }
  async function forward(parsed,current,rec){
    const address=onlineAddress(parsed),token=stationServiceKey();
    if(!nativeApp||!navigator.onLine||!address||!current())return null;
    if(token){
      const entry=servicePlace(activeMap+':'+address,isTdt(),token,address);
      const xy=await entry.promise;
      if(!current())return null;
      if(xy&&await plausible(parsed,xy)&&current())return {xy,until:entry.until};
      if(!current())return null;
    }
    if(!canSdk())return null;
    const xy=await requestSdkPlace(rec,address);
    return current()&&validPlace(xy)&&await plausible(parsed,xy)&&current()?{xy,until:Date.now()+placeLifetime}:null;
  }
  // Former names can still resolve via a known reference or an unambiguous
  // gazetteer entry. A text-only report is never persisted as registration.
  async function text(qth,valid,persist=true){
    if(!qth)return '';
    const fix=reportedCoords({liveQth:qth});
    if(fix){
      const region=partsRegion(await reverse(fix,valid));
      if(!valid())return '';
      if(region)remember(fix,region);
      return region||last(fix)||nearbyPlace(fix)||coordinateLabel(fix);
    }
    if(!reportedArea(qth))return '';
    const provider=activeMap;
    const current=()=>valid()&&provider===activeMap;
    const cached=persist&&registrationAreas.read(qth),parsed=registeredQuery(qth);
    const result=await forward(parsed,current,null);
    if(!current())return '';
    const xy=result?.xy||cached?.xy;
    const {offline}=xy?{}:await local(parsed);
    const point=xy?(isTdt()?{lon:xy[0],lat:xy[1]}:{xy}):offline;
    if(!current())return '';
    const region=point&&partsRegion(await reverse(point,current));
    if(!current())return '';
    if(region&&persist)registrationAreas.save(qth,region,xy||null);
    return region||cached?.region||offline?.label||qth;
  }
  let deviceSource=null,deviceTicket=0,deviceDue=Infinity;
  const account=()=>$('accountCallsign').value.trim().toUpperCase();
  function device(devices,call){
    deviceSource=null;deviceTicket++;deviceDue=Infinity;
    const el=$('bmDeviceSummary');
    el.title='';
    if(!devices){el.textContent='暂不可用';return;}
    const first=devices[0];
    if(!first){el.textContent='未查询到登记设备';return;}
    const qth=knownPlace({registeredQth:first.qth}),prefix=devices.length+' 个 · ';
    el.textContent=prefix+(qth||first.name||first.id);
    if(!qth)return;
    el.title=qth;
    deviceSource={call,qth,prefix};
    refreshDevice();
  }
  function refreshDevice(){
    if(!deviceSource)return;
    const {call,qth,prefix}=deviceSource,ticket=++deviceTicket;
    if(account()!==call){device(null);return;}
    deviceDue=Date.now()+placeLifetime;
    const current=()=>deviceTicket===ticket&&account()===call;
    void text(qth,current).then(area=>{
      if(current()&&area)$('bmDeviceSummary').textContent=prefix+area;
    }).catch(console.warn);
  }
  function identity(){
    if(deviceSource&&account()!==deviceSource.call)device(null);
    const qth=knownPlace(state),call=state.callsign,id=state.dmrid,ticket=++identityTicket;
    identityDue=Date.now()+placeLifetime;
    if(!qth){
      $('originalIdentityQth').hidden=true;
      $('profileLocation').title=$('identityQthDisplay').title='';
      return;
    }
    const current=()=>ticket===identityTicket&&state.callsign===call&&state.dmrid===id&&knownPlace(state)===qth;
    const paint=region=>{
      if(!current()||!region)return;
      $('profileLocation').value=$('identityQthDisplay').textContent=region;
      $('profileLocation').title=$('identityQthDisplay').title=qth;
      $('originalIdentityQth').textContent=(getLang()==='en'?'Original registration · ':getLang()==='zh-TW'?'原登記資料 · ':'原登记资料 · ')+qth;
      $('originalIdentityQth').hidden=region===qth;
    };
    paint(registrationAreas.read(qth)?.region||qth);
    if(launchAttempted)void text(qth,current).then(paint).catch(console.warn);
  }
  function ip(){
    if(!mapOwnPosition||state.gpsMode!=='ip'||!$('ipFallbackConsent').checked)return;
    const point=mapOwnPosition,provider=activeMap,ticket=++ipTicket;
    ipDue=Date.now()+placeLifetime;
    const current=()=>ipTicket===ticket&&state.gpsMode==='ip'&&provider===activeMap&&
      $('ipFallbackConsent').checked&&mapOwnPosition?.lat===point.lat&&mapOwnPosition?.lon===point.lon;
    reverse(point,current).then(parts=>{
      if(!current())return;
      const name=partsRegion(parts);
      if(name)remember(point,name);
      const area=name||last(point)||nearbyPlace(point)||point.rawRegion;
      if(!area)return;
      const label='IP 区域估算 · '+area;
      if(mapOwnPosition.region===label)return;
      mapOwnPosition.region=label;renderLocationStatus();
    }).catch(console.warn);
  }
  function route(seg,field,value,query,qth,fix){
    if(!value)return;
    const raw=reportedArea(qth);
    const all=seg.routeSources??={};
    const before=all[field];
    if(before?.value===value&&!raw&&!fix)return;
    if(before?.value===value&&before.raw===raw&&before.fix?.lat===fix?.lat&&before.fix?.lon===fix?.lon)return;
    const source=all[field]={value,query,raw,fix};
    seg[field]=[value,raw].filter(Boolean).join(' · ');
    void resolveRoute(seg,field,source).catch(console.warn);
  }
  async function resolveRoute(seg,field,source){
    const provider=activeMap,ticket=++sequence;
    let pending=routes.get(seg);
    if(!pending)routes.set(seg,pending={});
    pending[field]={ticket,until:Date.now()+placeLifetime};
    const current=()=>activeQsoSession?.id===seg.sessionId&&pending[field].ticket===ticket&&
      activeMap===provider&&seg.routeSources?.[field]===source;
    const query=source.query?.toUpperCase();
    if(query&&nativeApp&&navigator.onLine){
      const user=await directoryEntry(query).promise;
      if(!current())return;
      if(user&&(String(user.callsign).toUpperCase()===query||String(user.dmrId)===query)){
        const call=String(user.callsign||'').toUpperCase();
        source.name=[!source.value.toUpperCase().includes(call)&&call,user.name].filter(Boolean).join(' · ');
        source.directory=knownPlace({registeredQth:user.qth});
      }
    }
    if(!current())return;
    const qth=source.raw||source.directory;
    function paint(area){
      if(!current()||!qsoSegments.includes(seg)||seg!==activeQsoSegment&&source.verified)return;
      const next=[source.value,source.name,area].filter(Boolean).join(' · ');
      if(area&&area!==source.raw&&area!==source.directory)source.verified=true;
      if(seg[field]===next)return;
      seg[field]=next;
      if($('liveFields').dataset.segment===seg.id)displayRoute(seg);
      persistHistoryRecord('qso-segment',seg).catch(console.warn);refreshQsoViews();
    }
    let area='';
    if(source.fix){
      area=partsRegion(await reverse(source.fix,current));
      if(current()&&area)remember(source.fix,area);
      area=area||last(source.fix)||nearbyPlace(source.fix)||qth||coordinateLabel(source.fix);
    }else if(qth){
      const cached=registrationAreas.read(qth)?.region;
      if(cached)paint(cached);
      area=await text(qth,current,!source.raw);
    }
    // The initial call can be synchronous, before startQsoSegment inserts seg.
    await Promise.resolve();
    paint(area);
  }
  function routesFor(seg,force){
    if(!seg?.routeSources||seg!==activeQsoSegment)return;
    for(const [field,source] of Object.entries(seg.routeSources)){
      if(force||Date.now()>=(routes.get(seg)?.[field]?.until||0))
        void resolveRoute(seg,field,source).catch(console.warn);
    }
  }
  function tick(now){
    if(now>=identityDue)identity();
    if(now>=deviceDue)refreshDevice();
    if(state.gpsMode==='ip'&&now>=ipDue)ip();
    routesFor(activeQsoSegment,false);
  }
  function refresh(){
    if(!launchAttempted)return;
    identity();refreshDevice();ip();
    routesFor(activeQsoSegment,true);
  }
  return {local,forward,reverse,text,identity,device,route,ip,tick,refresh,remember,last,clearLive:()=>live.clear()};
})();
