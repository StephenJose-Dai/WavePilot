'use strict';
// Ordered writes keep short turn changes and final audio headers in sequence.
let writing=Promise.resolve(),track=null;
function recordAudio(dir,samples){
  const seg=activeQsoSegment;
  if(seg?.direction!==dir||!samples?.length||!$('recordToggle').checked||!$(dir==='RX'?'recordDownlink':'recordUplink').checked)return;
  if(track&&track.seg!==seg)flushTrack(true);
  if(!track)track={seg,session:activeQsoSession,folder:$('recordPath').value.trim(),format:$('recordFormat').value||'wav',pcm:[],id:makeHistoryId('audio')};
  if(track.failed)return;
  track.pcm.push(...samples);
  if(track.pcm.length>=3840)flushTrack(false);
}
function flushTrack(finish){
  const t=track;if(!t)return;
  if(finish)track=null;
  const pcm=t.pcm.splice(0);
  const {seg,session,id,folder}=t;
  if(!t.name){
    const d=new Date(seg.startAtMs),stamp=new Date(+d-d.getTimezoneOffset()*60000).toISOString().slice(0,19).replace(/[-:]/g,'').replace('T','-');
    const label=v=>String(v||'').replace(/[^0-9A-Za-z_-]/g,'').slice(0,18);
    t.name=['WP',stamp,'TG'+label(seg.destinationId),seg.direction,label(seg.callsign)||'ID',label(seg.sourceId),String(seg.sequence).padStart(3,'0'),label(seg.sessionId).slice(-8)].join('-');
  }
  writing=writing.then(async()=>{
    if(t.failed)return;
    try{
      let path=await invoke('record_pcm',{id,name:t.name,folder,format:t.format,pcm,finish});
      if(!path)throw Error('未返回录音路径');
      if(finish&&androidTree()){
        try{path=await treeOperation('save',path);}
        catch(e){
          path='私有备份 · '+path;
          if(storageProof){storageProof.recording=false;storageProof.error=errorText(e);}
          addSystem('录音导出失败，已保留应用内录音 · '+errorText(e),'WARN');
          toast('录音保存在应用内，请重新授权录音目录','warn');
        }
      }
      const first=!t.path;t.path=path;
      if(first||finish){
        seg.recording=true;seg.recordingStatus=path;session.recording=true;
        $('recordHint').textContent=(finish?'已保存 · ':'录音中 · ')+path;
        if(finish)addSystem(seg.direction+' 录音已保存 · '+path);
        $('recordState').textContent=finish?'已保存 · '+seg.direction:'录音中 · '+seg.direction;
        try{
          await persistHistoryRecord('qso-segment',seg);
          await persistHistoryRecord('qso',session);
        }catch{toast('录音文件已写入，通联记录更新失败','error');}
        if(currentPage==='qso')refreshQsoViews();
      }
    }catch(e){
      t.failed=true;seg.recording=false;$('recordState').textContent='录音失败';seg.recordingStatus='录音失败 · '+errorText(e);
      $('recordHint').textContent=seg.recordingStatus;addSystem(seg.recordingStatus,'WARN');toast(seg.recordingStatus,'error');
      await persistHistoryRecord('qso-segment',seg).catch(console.warn);
    }
  });
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden&&track?.pcm.length)flushTrack(false);
});
window.addEventListener('pagehide',()=>flushTrack(true));
function coordinates(p,source,accuracy){
  if(p?.lat==null||p.lon==null||!String(p.lat).trim()||!String(p.lon).trim()||!(Math.abs(+p.lat)<=90&&Math.abs(+p.lon)<=180))return '';
  const radius=Number(accuracy);
  return source+' · 经度 '+Number(p.lon).toFixed(6)+'° · 纬度 '+Number(p.lat).toFixed(6)+'° · 水平精度 '+(Number.isFinite(radius)&&radius>0?Math.ceil(radius)+' 米':'未知');
}
function localCoordinates(){
  return coordinates(mapOwnPosition,state.gpsMode==='ip'?'IP 估算':fixProvider+' WGS84',state.gpsMode==='ip'?null:gpsAccuracy);
}
function noteStation(seg,m){
  if(!seg||seg.direction!=='RX')return;
  const fix=coordinates(m,'对方定位 WGS84',m.accuracy??m.accuracyMeters);
  if(fix&&seg.remoteFix!==fix){
    seg.remoteFix=fix;addSystem('对方 '+(seg.callsign||seg.sourceId)+' · '+fix);
  }
  const model=String(m.deviceModel||m.radioModel||m.terminalModel||'').trim().slice(0,90);
  if(model)seg.device=model;
}
let displayedStation='',remoteLabel='';
const placeCache=new Map();
// Live markers expire independently of history and the local fix.
const recentStations=new Map(),stationLifetime=5*60*1000;
function speakerKey(){return activeQsoSegment?.direction==='RX'?activeQsoSegment.participantKey:'';}
function remotePoints(){return [...recentStations.values()].map(r=>r.point).filter(Boolean);}
function touchStation(person){
  const rec=recentStations.get(person.key)||{point:null};
  rec.person=person;rec.last=person.lastHeardAtMs||Date.now();
  recentStations.set(person.key,rec);
  return rec;
}
function renameStation(prev,person){
  if(prev===person.key)return;
  const rec=recentStations.get(prev);
  if(!rec)return;
  recentStations.delete(prev);
  recentStations.set(person.key,rec);
  if(rec.point)rec.point.stationKey=person.key;
  if(rec.lookup){rec.lookup='';rec.placeRequest?.finish(null);}
  if(displayedStation===prev)displayedStation=person.key;
}
function clearStations(){
  for(const rec of recentStations.values()){clearTimeout(rec.area?.timer);rec.placeRequest?.finish(null);}
  recentStations.clear();earlyReports.clear();
  displayedStation=remoteLabel='';mapRemotePosition=null;
}
function expireStations(now=Date.now()){
  for(const [key,report] of earlyReports)if(now-report.at>15000)earlyReports.delete(key);
  let changed=false;
  for(const [key,rec] of recentStations){
    if(key!==speakerKey()&&now-rec.last>=stationLifetime){
      clearTimeout(rec.area?.timer);rec.placeRequest?.finish(null);recentStations.delete(key);changed=true;
    }
  }
  if(!changed)return;
  if(!recentStations.has(displayedStation)){
    const latest=[...recentStations.values()].sort((a,b)=>b.last-a.last)[0];
    displayedStation=latest?.person.key||'';mapRemotePosition=latest?.point||null;
    remoteLabel=latest?.report||(latest&&knownPlace(latest.person)?'登记地 · '+latest.person.registeredQth:'');refreshWeatherSummary();
  }
  renderStationMap();
}
setInterval(expireStations,5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)expireStations();});
function paintRoster(){
  const roster=$('stationRoster'),fragment=document.createDocumentFragment();
  const order=[...recentStations.values()].sort((a,b)=>b.last-a.last);
  for(const {person,point,placeState,report} of order){
    const tag=document.createElement('span'),current=person.key===speakerKey();
    tag.classList.toggle('speaking',current);
    tag.textContent=(current?'正在发言 · ':'')+(person.callsign||person.key)+' · '+
      (report?'上报地址':!point?(knownPlace(person)?(placeState||'登记地解析中'):'等待位置'):point.source==='登记地估算'?'登记地':'定位');
    if(!point&&(report||knownPlace(person)))tag.textContent+=' · '+(report||person.registeredQth);
    if(point?.region)tag.textContent+=' · '+point.region.replace(/^登记地 · /,'');
    tag.title=point?.region||report||knownPlace(person)||'尚未收到定位或可解析的登记地';
    fragment.append(tag);
  }
  roster.replaceChildren(fragment);roster.hidden=!order.length;
}
// A radio can supply an address, a fix, or just the name of its position service.
// Keep service names out of addresses, including events from older native clients.
function reportedArea(value){
  if(typeof value!=='string')return '';
  const s=value.trim().slice(0,180);
  return usableAddress(s)&&!/^(?:未收到实时位置|未上报|未知|未提供|待定位|等待位置|unknown|none|null|n\/a|(?:对方\s*)?(?:(?:DMR|GPS|GNSS|APRS|北斗|实时)\s*)*(?:定位|位置|坐标|上报)?)$/i.test(s)?s:'';
}
function reportAddress(meta){
  for(const v of [meta.liveQth,meta.live_qth,meta.gpsRegion,meta.gps_region,meta.region,
    meta.gpsAddress,meta.reportedAddress,meta.position?.address,meta.gps?.address,meta.location?.address]){
    const area=reportedArea(v);
    if(area)return area;
  }
  return '';
}
function reportedCoords(meta){
  if(meta.valid===false)return null;
  const number=v=>(typeof v==='number'||typeof v==='string'&&v.trim())?Number(v):NaN;
  for(const item of [meta,meta.coords,meta.gps,meta.position?.coords,meta.position,meta.location,meta.geometry]){
    if(!item||typeof item!=='object'||item.valid===false)continue;
    const pair=item.type==='Point'&&Array.isArray(item.coordinates)?item.coordinates:[];
    const lat=number(item.lat??item.latitude??item.gpsLat??pair[1]);
    const lon=number(item.lon??item.lng??item.longitude??item.gpsLon??item.gpsLng??pair[0]);
    if(Math.abs(lat)<=90&&Math.abs(lon)<=180&&(lat||lon)){
      return {lat,lon,accuracy:item.accuracy??item.accuracyMeters??meta.accuracy??meta.accuracyMeters};
    }
  }
  return null;
}
function coordinateLabel(p){
  return '经度 '+p.lon.toFixed(5)+'° · 纬度 '+p.lat.toFixed(5)+'°';
}
function stationQth(p){
  return reportedArea(p?.liveQth)||knownPlace(p)||'未记录';
}
// Some bridges deliver the location just before the first voice event.
// Match by station and stream only, and drop unclaimed reports on disconnect.
const earlyReports=new Map();
function rememberStationReport(m){
  if(m.lat==null&&!m.liveQth||!m.sourceId&&!m.callsign&&!m.streamId)return;
  if(earlyReports.size>=64)earlyReports.delete(earlyReports.keys().next().value);
  const key=m.sourceId?'id:'+m.sourceId:m.callsign?'call:'+m.callsign.toUpperCase():'stream:'+m.streamId;
  earlyReports.set(key,{at:Date.now(),stream:m.streamId,fix:reportedCoords(m),address:m.liveQth});
}
function applyEarlyReport(m){
  for(const key of ['id:'+m.sourceId,'call:'+m.callsign.toUpperCase(),'stream:'+m.streamId]){
    const pending=earlyReports.get(key);
    if(!pending||(pending.stream&&pending.stream!==m.streamId))continue;
    earlyReports.delete(key);
    if(Date.now()-pending.at>15000||m.lat!=null||m.liveQth)continue;
    Object.assign(m,pending.fix,{liveQth:pending.address});
    break;
  }
}
const reportSegments=new WeakMap();
let stationAddressSerial=0;
function newStationArea(point){
  return {id:'station-'+(++stationAddressSerial),provider:activeMap,lat:point.lat,lon:point.lon,retries:0};
}
function stationAreaActive(rec,area){
  return connected&&recentStations.get(rec.person.key)===rec&&rec.area===area&&area.provider===activeMap;
}
function updateStationCard(rec){
  const region=rec.point?.region||rec.report||'';
  $('remoteAddressDisplay').textContent=region||remoteLabel||'等待位置';
  $('remoteGpsDisplay').textContent=rec.area||rec.report?region:'未收到实时位置';
}
// Reverse lookups are independent of the host and the currently selected speaker.
function stationAreaResult(rec,area,parts){
  if(!stationAreaActive(rec,area))return;
  const region=Array.isArray(parts)?composeAdminRegion(parts.filter(v=>typeof v==='string')).slice(0,100):'';
  if(!reportedArea(region)){
    if(area.mode==='service'&&!isTdt()&&!usesWebService()&&amapKeyValue()){
      area.mode='sdk';renderStationMap();return;
    }
    area.mode='failed';
    if(area.retries<3){
      area.timer=setTimeout(()=>{
        if(!stationAreaActive(rec,area))return;
        area.id='station-'+(++stationAddressSerial);area.mode='';
        resolveStationArea(rec);renderStationMap();
      },[8000,20000,60000][area.retries++]);
    }
    return;
  }
  area.region=region;area.mode='done';
  rec.point.region=rec.person.liveQth=region;
  for(const seg of qsoSegments){
    if(reportSegments.get(seg)!==area)continue;
    seg.liveQth=region;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
  }
  if(displayedStation===rec.person.key){
    if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    $('remoteWeatherPlace').textContent=region;
  }
  persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();renderStationMap();
}
function stationServiceKey(){
  if(isTdt())return tdtServiceKey();
  return window.WAVEPILOT_MAP_CONFIG?.amapServiceKey||(usesWebService()?standardMapKey():'');
}
function resolveStationArea(rec){
  const area=rec.area;
  if(!area||area.region||area.mode||!stationAreaActive(rec,area))return;
  const tdt=isTdt();
  const key=stationServiceKey();
  if(key&&nativeApp){
    area.mode='service';
    const [lon,lat]=tdt?[area.lon,area.lat]:amapPosition(area);
    const id=area.id;
    bounded(placeLookup(tdt?'tdt_region':'amap_region',{key,lon,lat}),12000)
      .catch(()=>null).then(parts=>{
        if(area.id===id)stationAreaResult(rec,area,parts);
      });
  }else if(!tdt&&amapKeyValue()){
    area.mode='sdk';
  }
}
function refreshStationArea(rec){
  const area=rec.area;
  if(!area||area.region)return;
  clearTimeout(area.timer);
  area.provider=activeMap;area.id='station-'+(++stationAddressSerial);
  area.mode='';area.retries=0;
  resolveStationArea(rec);
}
function trackStation(person,meta,select){
  const key=person.key,rec=recentStations.get(key);
  if(!rec)return;
  const previous=rec.point,fix=reportedCoords(meta),address=reportAddress(meta);
  if(fix){
    rec.report='';rec.lookup='';rec.placeRequest?.finish(null);
    const moved=!rec.area||haversineMeters(rec.area.lat,rec.area.lon,fix.lat,fix.lon)>75;
    if(moved||(address&&address!==rec.area.region)){
      clearTimeout(rec.area?.timer);
      rec.area=newStationArea(fix);
      if(address)rec.area.region=address;
    }
    rec.point={...fix,stationKey:key,region:rec.area.region||nearbyAdmin(fix)||coordinateLabel(fix),source:'对端协议 GPS'};
    resolveStationArea(rec);
  }else if(address&&rec.area){
    // A station may send its address in a second event after the numbers.
    clearTimeout(rec.area.timer);
    rec.area.id='station-'+(++stationAddressSerial);
    rec.area.region=rec.point.region=address;rec.area.mode='done';
  }else if(address){
    // A supplied place name can be mapped even without numerical coordinates.
    rec.report=address;
    if(rec.point?.source!=='上报地址'||rec.point.qth!==address)rec.point=null;
  }
  if(rec.point?.source==='登记地估算'&&rec.point.qth!==knownPlace(person))rec.point=null;
  if(rec.point)rec.point.callsign=person.callsign;
  person.liveQth=rec.area?rec.point.region:rec.report||'未收到实时位置';
  person.qthSource=rec.area?'实时位置':rec.report?'上报地址':'登记资料';
  const changed=fix&&(!previous||previous.lat!==fix.lat||previous.lon!==fix.lon||previous.source!==rec.point.source);
  if(changed||(select&&displayedStation!==key&&rec.point))mapAutoFit=true;
  if(select||displayedStation===key){
    const switched=displayedStation!==key;
    displayedStation=key;mapRemotePosition=rec.point;
    remoteLabel=rec.report||(knownPlace(person)?'登记地 · '+person.registeredQth:'');
    if(select||activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    if(switched||changed||!!previous!==!!rec.point)refreshWeatherSummary();
    else if(address)$('remoteWeatherPlace').textContent=address;
  }
  renderStationMap();
  if(!rec.point)showRegistered(person);
}
function bindStationReport(segment,person){
  const area=recentStations.get(person.key)?.area;
  if(area)reportSegments.set(segment,area);
  segment.liveQth=person.liveQth;segment.qthSource=person.qthSource;
}
function knownPlace(person){
  const qth=String(person.registeredQth||'').trim();
  return /^(?:未收录|未记录|未提供|unknown|none|null|n\/a)$/i.test(qth)?'':qth;
}
function placeName(s){
  return s.normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f\s'’.,_-]/g,'');
}
// Index once. A station's regional licensing group can contain several provinces.
const placeIndex=new Map(),provinceNames=new Set();
for(const row of registeredPlaces){
  provinceNames.add(placeName(row[1]));
  for(const name of new Set([row[0],...row[4].split('|')].filter(Boolean).map(placeName))){
    if(!placeIndex.has(name))placeIndex.set(name,[]);
    placeIndex.get(name).push(row);
  }
}
function registeredQuery(qth){
  const fields=qth.split(/\s*·\s*/).map(s=>s.trim());
  const [city,group='',country='']=fields;
  if(!city||/^(none|null|n\/a|unknown|未收录|未提供)$/i.test(city))return {};
  const china=/^(china|cn|chn|中国|中國|中华人民共和国|pr china)$/i;
  const cn=china.test(fields[fields.length-1]);
  if(!cn&&!/[一-鿿]/.test(city))return {address:fields.join(' ')};
  if(country&&!cn)return {address:fields.join(' ')};
  // Keep the territory when geocoding a place name shared by several cities.
  if(cn&&/^(?:macau|macao|澳门|澳門|hong kong|香港)$/i.test(group)){
    const territory=/^(?:hong kong|香港)$/i.test(group)?'香港':'澳门';
    return {address:territory+' '+city};
  }
  const district=districtMatch(city);
  if(district)return {offline:district};
  const compact=placeName(city).replace(/(?:city|shi)$/,'');
  let name=placeIndex.has(compact)?compact:placeName(city),region='';
  for(const province of provinceNames){
    if(name.length<=province.length)continue;
    const rest=name.endsWith(province)?name.slice(0,-province.length):
      name.startsWith(province)?name.slice(province.length):'';
    if(rest){region=province;name=rest.replace(/city$/,'');break;}
  }
  const provinces=Array.from(provinceNames).filter(k=>placeName(group).includes(k));
  let matches=placeIndex.get(name)||[];
  if(region)matches=matches.filter(r=>placeName(r[1])===region);
  else if(provinces.length)matches=matches.filter(r=>provinces.includes(placeName(r[1])));
  if(matches.length>1)return {ambiguous:true};
  const row=matches[0];
  const offline=row&&{lat:row[3],lon:row[2],label:row[4].split('|').find(n=>n.endsWith('市'))||row[4].split('|')[0]||row[0]};
  // A city-only Chinese address can have more precise provider results.
  if(offline&&cn)return {offline};
  if(provinces.length>1&&provinceNames.has(name)&&!offline)return {};
  return {address:cn?city:fields.join(' '),offline};
}
// The isolated AMap SDK can resolve a registered address with a JS-only key.
// Send only the address and an opaque request id, never the station's identity.
function requestSdkPlace(rec,address){
  return new Promise(resolve=>{
    const id='place-'+(++stationAddressSerial);
    const timer=setTimeout(()=>finish(null),12000);
    function finish(xy){
      clearTimeout(timer);
      if(rec.placeRequest?.id===id)rec.placeRequest=null;
      resolve(xy);
    }
    rec.placeRequest={id,address,finish};
    renderStationMap();
  });
}
function sdkPlaces(){
  return [...recentStations.values()].filter(rec=>rec.placeRequest).map(({placeRequest:{id,address}})=>({id,address}));
}
function validPlace(xy){
  return Array.isArray(xy)&&xy.length===2&&xy.every(Number.isFinite)&&Math.abs(xy[0])<=180&&Math.abs(xy[1])<=90&&xy.some(Boolean);
}
async function showRegistered(participant){
  const key=participant.key;
  const rec=recentStations.get(key)||(displayedStation===key&&connected&&touchStation(participant));
  if(!rec||rec.point)return;
  const qth=rec.report||knownPlace(participant);
  if(!qth)return;
  const provider=activeMap,tdt=isTdt();
  const token=stationServiceKey();
  const lookup=provider+':'+qth;
  if(rec.lookup===lookup&&Date.now()<rec.retryAt)return;
  rec.placeRequest?.finish(null);
  const request=rec.placeTicket=(rec.placeTicket||0)+1;
  rec.lookup=lookup;rec.retryAt=Infinity;rec.placeState='登记地解析中';
  const {address,offline,ambiguous}=registeredQuery(qth);
  let xy;
  if(address&&token&&nativeApp){
    if(!placeCache.has(lookup)){
      if(placeCache.size>=128)placeCache.clear();
      placeCache.set(lookup,placeLookup(tdt?'tdt_registered':'amap_registered',{key:token,address}).catch(()=>null));
    }
    xy=await placeCache.get(lookup);
    if(!validPlace(xy)){placeCache.delete(lookup);xy=null;}
  }
  if(request!==rec.placeTicket||rec.lookup!==lookup||provider!==activeMap||recentStations.get(key)!==rec)return;
  if(!xy&&address&&!offline&&!tdt&&!usesWebService()&&amapKeyValue()&&
      $('gridView').getAttribute('aria-pressed')!=='true'){
    xy=await requestSdkPlace(rec,address);
    if(!validPlace(xy))xy=null;
  }
  if(request!==rec.placeTicket||rec.lookup!==lookup)return;
  rec.lookup='';
  if(provider!==activeMap||recentStations.get(key)!==rec||rec.point||(rec.report||knownPlace(participant))!==qth||!connected)return;
  if(!xy&&!offline){
    rec.lookup=lookup;rec.retryAt=Date.now()+60000;
    rec.placeState=ambiguous?'登记地重名':'登记地未能定位';
    paintRoster();return;
  }
  const [lon,lat]=xy||[offline.lon,offline.lat];
  const approx=tdt||!xy?null:wgs84ToGcj02(lat,lon);
  const point=approx?{lat:2*lat-approx[0],lon:2*lon-approx[1],xy}:{lat,lon};
  const system=!xy?'WGS84':tdt?'天地图':'GCJ-02';
  // Geocoding supplies the pin only. Never replace the registered address with a city centroid label.
  const city=!xy&&offline?.label&&!qth.includes(offline.label)?offline.label+' · ':'';
  const region=rec.report||'登记地 · '+city+qth;
  const source=rec.report?'上报地址':'登记地估算';
  rec.point={...point,stationKey:key,region,qth,system,callsign:participant.callsign,source};
  const label=coordinates({lon,lat},source+' '+system,null);
  const seg=qsoSegments.find(r=>r.sessionId===activeQsoSession?.id&&r.participantKey===key);
  if(seg&&seg.remoteFix!==label&&(!seg.remoteFix||/^(登记地估算|上报地址) /.test(seg.remoteFix))){
    seg.remoteFix=label;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
    addSystem('对方 '+participant.callsign+' · '+label);
  }
  if(displayedStation===key){
    mapRemotePosition=rec.point;refreshWeatherSummary();
    if(activeQsoSegment?.direction!=='TX')$('remoteAddressDisplay').textContent=region;
  }
  mapAutoFit=true;renderStationMap();
}

// Resolve a multi-part RadioID town only when both the city and district match.
const districtIndex=new Map(),areaGrid=new Map();
for(const row of adminAreas){
  const [province,city,county,enCity,enCounty,lon,lat]=row;
  const cell=Math.floor(lon)+','+Math.floor(lat);
  if(!areaGrid.has(cell))areaGrid.set(cell,[]);
  areaGrid.get(cell).push(row);
  const short=city.replace(/市$/,''),district=county.replace(/[区县市]$/,'');
  for(const key of new Set([enCity+enCounty,enCounty+enCity,city+county,province+city+county,short+district,short+county].map(placeName))){
    if(!districtIndex.has(key))districtIndex.set(key,row);
    else if(districtIndex.get(key)!==row)districtIndex.set(key,null);
  }
}
function districtMatch(city){
  const r=districtIndex.get(placeName(city).replace(/(?:district|county|qu|xian)$/,''));
  if(r)return {lon:r[5],lat:r[6],label:composeAdminRegion(r.slice(0,3))};
}
// A nearby reference point is only a fallback. Never treat it as a provider
// result or use it for distance, transmission, coordinates or subsequent lookups.
function nearbyAdmin(p){
  if(!p||!Number.isFinite(p.lat)||!Number.isFinite(p.lon))return '';
  let best=30000,hit;
  for(let x=Math.floor(p.lon)-1;x<=Math.floor(p.lon)+1;x++){
    for(let y=Math.floor(p.lat)-1;y<=Math.floor(p.lat)+1;y++){
      for(const r of areaGrid.get(x+','+y)||[]){
        const d=haversineMeters(p.lat,p.lon,r[6],r[5]);
        if(d<best){best=d;hit=r;}
      }
    }
  }
  return hit?composeAdminRegion(hit.slice(0,best<3000?3:2))+'附近':'';
}
