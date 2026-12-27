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
    seg.remoteFix=fix;addSystem('对方 '+(seg.callsign||seg.sourceId)+' · '+fix+(m.corrected?' · 对方上报的'+m.corrected+'方向有误，已纠正':''));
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
  callerCache.clear();placeCache.clear();geography.clearLive();
  recentStations.clear();lastFixes.clear();earlyReports.clear();stationRegions.clear();clearPastLookups();
  displayedStation=remoteLabel='';mapRemotePosition=null;
}
function expireStations(now=Date.now()){
  for(const [key,report] of earlyReports)if(now-report.at>15000)earlyReports.delete(key);
  let changed=false;
  for(const [key,rec] of recentStations){
    if(key===speakerKey()&&connected&&navigator.onLine){
      if(now>=rec.checkDirectoryAt)void resolveCaller(rec.person.sourceId,linkToken);
      if(!rec.area&&now>=rec.retryAt)void showRegistered(rec.person);
      if(rec.area&&now>=rec.area.refreshAt){refreshStationArea(rec);renderStationMap();}
    }else if(connected&&navigator.onLine&&now-rec.last<stationLifetime){
      // A short call often ends before its lookup does. Finish stations that
      // still lack a name or a place, a few times at most.
      const incomplete=!rec.lastDirectory&&(!knownPlace(rec.person)||!rec.person.displayName);
      if(incomplete&&!rec.area&&activeQsoSession?.mode==='DMR'&&(rec.retries||0)<4&&now>=(rec.checkDirectoryAt??0)){
        rec.retries=(rec.retries||0)+1;void resolveCaller(rec.person.sourceId,linkToken);
      }
      if(!rec.point&&!rec.area&&now>=(rec.retryAt??0))void showRegistered(rec.person);
    }
    if(key!==speakerKey()&&now-rec.last>=stationLifetime){
      clearTimeout(rec.area?.timer);rec.placeRequest?.finish(null);recentStations.delete(key);changed=true;
    }
  }
  if(launchAttempted&&navigator.onLine)geography.tick(now);
  if(launchAttempted&&navigator.onLine&&now>=addressAnchor?.refreshAt){
    refreshHostRegion();renderStationMap();
  }
  if(!changed)return;
  if(!recentStations.has(displayedStation)){
    const latest=[...recentStations.values()].sort((a,b)=>b.last-a.last)[0];
    displayedStation=latest?.person.key||'';mapRemotePosition=latest?.point||null;
    remoteLabel=latest?registrationLabel(latest):'';refreshWeatherSummary();
  }
  renderStationMap();
}
setInterval(expireStations,5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)expireStations();});
function paintRoster(){
  const roster=$('stationRoster'),fragment=document.createDocumentFragment();
  const order=[...recentStations.values()].sort((a,b)=>b.last-a.last);
  for(const {person,point,placeState,placePending,report} of order){
    const tag=document.createElement('span'),current=person.key===speakerKey();
    tag.classList.toggle('speaking',current);
    const name=person.callsign&&person.callsign!=='未知台'?person.callsign:'ID '+person.key;
    const noPlace=recentStations.get(person.key)?.lastDirectory?'登记资料无地址':'正在查询位置';
    tag.textContent=(current?'正在发言 · ':'')+name+' · '+
      (report?'上报地址':!point?(knownPlace(person)?(placeState||(mapCanResolve()?'正在用地图解析':'登记地解析中')):noPlace):point.broad?'仅省级位置':point.source==='登记地估算'?'登记地':'定位'+(point.corrected?'（已纠正'+point.corrected+'）':''));
    if(!point&&!(placePending??mapCanResolve())&&(report||knownPlace(person)))tag.textContent+=' · '+(report||person.registeredRegion||person.registeredQth);
    if(point?.region)tag.textContent+=' · '+point.region.replace(/^登记地 · /,'');
    const detail=point?.verifiedRegion?'在线行政区 · ':point?.broad?'没有具体城市，标记放在省会 · ':point?.preview?'正在联网核对 · ':point?.online?'在线解析 · ':point?.qth?'离线参考 · ':'';
    tag.title=detail+(point?.region||report||knownPlace(person)||'尚未收到定位或可解析的登记地');
    if(person.reportedQth)tag.title+=' · 原上报地址 '+person.reportedQth;
    if(person.registeredRegion||point?.qth&&!point.region?.includes(point.qth))tag.title+=' · 原登记资料 '+person.registeredQth;
    fragment.append(tag);
  }
  roster.replaceChildren(fragment);roster.hidden=!order.length;
}
// A radio can supply an address, a fix, or just the name of its position service.
// Keep service names out of addresses, including events from older native clients.
function coordinateText(s){
  if(typeof s!=='string')return null;
  const input=s.slice(0,256).normalize('NFKC');
  const lat=/(?:纬度|緯度|\blat(?:itude)?\b)\s*[:=]?\s*([+-]?\d+(?:\.\d+)?)/i.exec(input);
  const lon=/(?:经度|經度|\b(?:lng|lon(?:gitude)?)\b)\s*[:=]?\s*([+-]?\d+(?:\.\d+)?)/i.exec(input);
  if(lat&&lon)return {lat:+lat[1],lon:+lon[1]};
  const point=/^\s*POINT\s*\(\s*([+-]?[\d.]+)\s+([+-]?[\d.]+)\s*\)\s*$/i.exec(input);
  if(point)return {lat:+point[2],lon:+point[1]};
  const pair=/^\s*([+-]?\d+(?:\.\d+)?)°?\s*[,;]\s*([+-]?\d+(?:\.\d+)?)°?\s*$/.exec(input);
  // An unlabelled pair with two possible axis orders is not a valid fix.
  if(pair&&Math.abs(+pair[1])>90)return {lon:+pair[1],lat:+pair[2]};
  if(pair&&Math.abs(+pair[2])>90)return {lon:+pair[2],lat:+pair[1]};
  return null;
}
function reportedArea(value){
  if(value&&typeof value==='object'){
    value=value.formattedAddress||value.formatted_address||
      composeAdminRegion([value.country||value.nation,value.province||value.state,value.city||value.prefecture,value.district||value.county].filter(v=>typeof v==='string'));
  }
  if(typeof value!=='string')return '';
  const s=value.trim().slice(0,180);
  if(!usableAddress(s)||coordinateText(s)||/^[\s\d+.,，;°-]+$/.test(s))return '';
  return /^(?:未收到实时位置|未上报|未知|未提供|待定位|等待位置|unknown|none|null|n\/a|(?:(?:对方|对端|DMR|GPS|GNSS|APRS|北斗|实时|定位|位置|坐标|上报|location|position|coordinates?|fix|WGS[- ]?84|[\s·:-]))+)$/i.test(s)?'':s;
}
function reportAddress(meta){
  if(meta.valid===false)return '';
  for(const v of [meta.liveQth,meta.live_qth,meta.gpsRegion,meta.gps_region,meta.region,
    meta.gpsAddress,meta.reportedAddress,meta.position?.address,meta.gps?.address,meta.location?.address,
    meta.position?.region,meta.gps?.region,meta.location?.region,meta.geometry?.properties?.address,
    meta.properties?.address,meta.address,meta.location]){
    const area=reportedArea(v);
    if(area)return area;
  }
  return '';
}
function reportedCoords(meta){
  if(!meta||meta.valid===false)return null;
  const number=v=>typeof v==='number'||(typeof v==='string'&&v.trim())?Number(v):NaN;
  const candidates=[meta,meta.coords,meta.gps,meta.position,meta.location,meta.geometry,meta.latLng];
  for(const src of candidates){
    if(!src||src.valid===false)continue;
    for(const item of src===meta?[src]:[src,src.coords,src.geometry]){
      if(!item||typeof item!=='object'||item.valid===false)continue;
      const pair=item.type==='Point'&&Array.isArray(item.coordinates)?item.coordinates:[];
      const lat=number(item.lat??item.latitude??item.gpsLat??item.gps_lat??item.Latitude??item.Lat??pair[1]);
      const lon=number(item.lon??item.lng??item.longitude??item.gpsLon??item.gpsLng??item.gps_lon??item.gps_lng??item.Longitude??item.Lng??item.Lon??pair[0]);
      if(Math.abs(lat)<=90&&Math.abs(lon)<=180&&(lat||lon)){
        return {lat,lon,...(item.corrected&&{corrected:item.corrected}),accuracy:item.accuracy??item.accuracyMeters??src.accuracy??meta.accuracy??meta.accuracyMeters};
      }
    }
  }
  for(const v of [meta.liveQth,meta.live_qth,meta.gps,meta.position,meta.location,meta.coordinates,meta.gpsRegion,meta.address]){
    const fix=coordinateText(v);
    if(fix&&Math.abs(fix.lat)<=90&&Math.abs(fix.lon)<=180&&(fix.lat||fix.lon))return fix;
  }
  return null;
}
function coordinateLabel(p){
  return '经度 '+p.lon.toFixed(5)+'° · 纬度 '+p.lat.toFixed(5)+'°';
}
function stationQth(p){
  const address=reportedArea(p?.liveQth);
  if(address)return address;
  const fix=coordinateText(p?.liveQth)||(/^对方(?:上次)?定位 /.test(p?.remoteFix)&&coordinateText(p.remoteFix));
  if(fix)return nearbyPlace(fix)||coordinateLabel(fix);
  return p.registeredRegion||knownPlace(p)||'未记录';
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
// Say what is happening instead of a permanent "waiting".
function missingPlace(rec){
  if(!rec)return tr('remoteWaiting');
  if(rec.lastDirectory)return '登记资料无地址';
  if(activeQsoSession?.mode!=='DMR'||!rec.person.sourceId)return '对方未提供位置';
  return callerCache.get(rec.person.sourceId)?.failed?'登记地查询失败，稍后重试':'正在查询登记地…';
}
// Province only: a map hint. Never logged, reverse-geocoded or measured.
function applyBroad(rec,qth,broad){
  applyPlace(rec,qth,null,broad,true);
  rec.point.broad=true;
  if(!qth)rec.point.region=broad.label;
  if(displayedStation===rec.person.key){
    remoteLabel=rec.point.region;
    if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    $('remoteWeatherPlace').textContent=rec.point.region;
  }
  renderStationMap();
}
// The map service names every place. Until it has answered, say so instead of
// showing numbers or a guess. The packaged tables only step in when it cannot.
let mapPatience=6000;
const mapCanResolve=()=>nativeApp&&navigator.onLine&&!!(stationServiceKey()||!isTdt()&&amapKeyValue());
const localFixLabel=(rec,fix)=>(rec.area.nearby??=nearbyPlace(fix))||rec.area.raw||coordinateLabel(fix);
function settleFix(rec,area){
  if(!stationAreaActive(rec,area)||!rec.point?.pending)return;
  rec.point.pending=false;area.waited=true;
  rec.point.region=localFixLabel(rec,rec.point);
  if(displayedStation===rec.person.key){
    if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    $('remoteWeatherPlace').textContent=rec.point.region;
  }
  renderStationMap();
}
// The last fix of each station outlives its map marker. Always say how old it is.
const lastFixes=new Map();
function gpsText(rec,region){
  const last=lastFixes.get(rec.person.key),minutes=last?Math.floor((Date.now()-last.at)/60000):0;
  if(rec.area||rec.report)return rec.area&&minutes>=2?region+'（'+minutes+' 分钟前上报）':region;
  if(last&&minutes<60)return '上次上报 '+Math.max(1,minutes)+' 分钟前 · '+(last.point.region||coordinateLabel(last.point));
  return '尚未收到对方 GPS';
}
function updateStationCard(rec){
  const region=rec.point?.region||rec.report||'';
  $('remoteAddressDisplay').textContent=region||remoteLabel||missingPlace(rec);
  $('remoteGpsDisplay').textContent=gpsText(rec,region);
}
// Reverse lookups are independent of the host and the currently selected speaker.
function stationAreaResult(rec,area,parts){
  if(!connected||area.provider!==activeMap)return;
  const region=partsRegion(parts);
  if(!stationAreaActive(rec,area)){
    // A moving station may already be on another transmission. Only backfill
    // segments still bound to this location and never move the current marker.
    if(region&&saveSegmentArea(area,region))refreshQsoViews();
    return;
  }
  if(!region){
    if(area.mode==='service'&&!isTdt()&&!usesWebService()&&amapKeyValue()){
      area.mode='sdk';renderStationMap();return;
    }
    area.mode='failed';settleFix(rec,area);
    if(area.retries>=3)area.refreshAt=Date.now()+placeLifetime;
    if(area.retries<3){
      area.timer=setTimeout(()=>{
        if(!stationAreaActive(rec,area))return;
        area.id='station-'+(++stationAddressSerial);area.mode='';
        resolveStationArea(rec);renderStationMap();
      },[8000,20000,60000][area.retries++]);
    }
    return;
  }
  geography.remember(area,region);
  area.region=region;area.mode='done';area.refreshAt=Date.now()+placeLifetime;
  rec.point.pending=false;rec.point.region=rec.person.liveQth=region;
  saveSegmentArea(area,region);
  if(displayedStation===rec.person.key){
    if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    $('remoteWeatherPlace').textContent=region;
  }
  persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();renderStationMap();
}
function saveSegmentArea(area,region){
  let changed=false;
  for(const seg of qsoSegments){
    if(seg.sessionId!==activeQsoSession?.id||reportSegments.get(seg)!==area||seg.liveQth===region&&seg.verifiedArea)continue;
    if(seg!==activeQsoSegment&&seg.verifiedArea)continue;
    seg.liveQth=region;seg.verifiedArea=true;changed=true;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
  }
  return changed;
}
// In-flight requests and successful addresses are shared only for an identical
// provider and point. Failed requests are evicted so retries really go online.
const stationRegions=new Map(),pastLookups=new Map();
function stationRegion(area,key){
  const tdt=isTdt();
  const [lon,lat]=tdt?[area.lon,area.lat]:amapPosition(area);
  const id=[activeMap,lon,lat].join(':');
  const cached=stationRegions.get(id);
  if(cached&&Date.now()<cached.until)return cached.promise;
  const entry={until:Infinity};
  entry.promise=bounded(placeLookup(tdt?'tdt_region':'amap_region',{key,lon,lat}),12000)
    .catch(()=>null).then(parts=>{
      if(!partsRegion(parts)&&stationRegions.get(id)===entry)stationRegions.delete(id);
      entry.until=Date.now()+placeLifetime;
      return parts;
    });
  if(stationRegions.size>=128)stationRegions.delete(stationRegions.keys().next().value);
  stationRegions.set(id,entry);
  return entry.promise;
}
function partsRegion(parts){
  const valid=Array.isArray(parts)?parts.map(reportedArea).filter(Boolean):[];
  return composeAdminRegion(valid).slice(0,100);
}
function resolvePastReport(seg,m){
  const area=newStationArea(m);
  reportSegments.set(seg,area);
  seg.liveQth=m.liveQth||nearbyPlace(m)||coordinateLabel(m);
  seg.qthSource='实时位置';
  seg.reportedQth=m.liveQth||'';
  const current=()=>connected&&activeQsoSession?.id===seg.sessionId&&
    reportSegments.get(seg)===area&&area.provider===activeMap;
  function finish(parts){
    const region=partsRegion(parts);
    if(!current()||!region)return;
    seg.liveQth=region;seg.verifiedArea=true;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
    refreshQsoViews();
  }
  if(m.lat==null){
    if(!m.liveQth)return;
    geography.text(m.liveQth,current,false).then(result=>{
      if(result&&current())finish([result]);
    });
  }else geography.reverse(area,current).then(finish);
}
function clearPastLookups(){
  for(const item of [...pastLookups.values()])item.finish(null);
  pastLookups.clear();
}
function stationServiceKey(){
  if(isTdt())return tdtServiceKey();
  return window.WAVEPILOT_MAP_CONFIG?.amapServiceKey||(usesWebService()?standardMapKey():'');
}
function resolveStationArea(rec){
  const area=rec.area;
  if(!area||area.mode||!stationAreaActive(rec,area)||!navigator.onLine)return;
  const tdt=isTdt();
  const key=stationServiceKey();
  if(key&&nativeApp){
    area.mode='service';
    const id=area.id;
    stationRegion(area,key).then(parts=>{
      if(area.id===id)stationAreaResult(rec,area,parts);
    });
  }else if(!tdt&&amapKeyValue()){
    area.mode='sdk';
  }
}
function refreshStationArea(rec){
  const area=rec.area;
  if(!area)return;
  if(area.provider!==activeMap){
    area.region='';
    rec.point.region=rec.person.liveQth=geography.last(rec.point)||nearbyPlace(rec.point)||area.raw||coordinateLabel(rec.point);
    if(displayedStation===rec.person.key&&activeQsoSegment?.direction!=='TX')updateStationCard(rec);
  }
  clearTimeout(area.timer);
  area.id='station-'+(++stationAddressSerial);
  // A new binding leaves completed talkspurts at their recorded name.
  if(area.region){
    rec.area={...newStationArea(area),region:area.region,raw:area.raw};
    if(reportSegments.get(activeQsoSegment)===area)reportSegments.set(activeQsoSegment,rec.area);
  }else{
    area.provider=activeMap;area.mode='';area.retries=0;area.refreshAt=Infinity;
  }
  resolveStationArea(rec);
}
function trackStation(person,meta,select){
  const key=person.key,rec=recentStations.get(key);
  if(!rec)return;
  const previous=rec.point,fix=reportedCoords(meta),address=reportAddress(meta);
  const registration=knownPlace(person);
  person.registeredRegion=registrationAreas.read(registration)?.region||'';
  if(fix){
    rec.report='';rec.lookup='';rec.placeRequest?.finish(null);
    const moved=!rec.area||haversineMeters(rec.area.lat,rec.area.lon,fix.lat,fix.lon)>75;
    if(moved){
      clearTimeout(rec.area?.timer);
      rec.area=newStationArea(fix);
    }
    if(address)rec.area.raw=address;
    rec.reportRegion='';
    const named=rec.area.region||geography.last(fix),area=rec.area,pending=!named&&!area.waited&&mapCanResolve();
    if(pending)area.patience??=setTimeout(()=>settleFix(rec,area),mapPatience);
    rec.point={...fix,stationKey:key,region:named||(pending?'正在用地图解析位置…':localFixLabel(rec,fix)),pending,source:'对端协议 GPS'};
    if(lastFixes.size>=256)lastFixes.delete(lastFixes.keys().next().value);
    lastFixes.set(key,{at:Date.now(),point:rec.point});
    resolveStationArea(rec);
  }else if(address&&rec.area){
    // Keep an on-air string as evidence, never as an authority over a fix.
    rec.area.raw=address;
    if(!rec.area.region&&!rec.point.pending)rec.point.region=geography.last(rec.point)||nearbyPlace(rec.point)||address;
    resolveStationArea(rec);
  }else if(address){
    if(rec.report!==address)rec.reportRegion='';
    rec.report=address;
    if(rec.point?.source!=='上报地址'||rec.point.qth!==address)rec.point=null;
  }
  if(rec.point?.source==='登记地估算'&&rec.point.qth!==knownPlace(person))rec.point=null;
  if(!rec.area&&!rec.report&&!knownPlace(person)&&rec.lookup){
    rec.lookup='';rec.retryAt=undefined;rec.placeRequest?.finish(null);
  }
  if(rec.point)rec.point.callsign=person.callsign;
  person.reportedQth=rec.area?.raw||rec.report||'';
  person.liveQth=rec.area?(rec.point.pending?localFixLabel(rec,rec.point):rec.point.region):rec.reportRegion||rec.report||'未收到实时位置';
  person.qthSource=rec.area?'实时位置':rec.report?'上报地址':'登记资料';
  const changed=fix&&(!previous||previous.lat!==fix.lat||previous.lon!==fix.lon||previous.source!==rec.point.source);
  if(changed||(select&&displayedStation!==key&&rec.point))mapAutoFit=true;
  if(select||displayedStation===key){
    const switched=displayedStation!==key;
    displayedStation=key;mapRemotePosition=rec.point;
    remoteLabel=registrationLabel(rec);
    if(select||activeQsoSegment?.direction!=='TX')updateStationCard(rec);
    if(switched||changed||!!previous!==!!rec.point)refreshWeatherSummary();
    else if(address)$('remoteWeatherPlace').textContent=person.liveQth;
  }
  renderStationMap();
  if(!rec.area)void showRegistered(person);
  else if(rec.area.refreshAt<=Date.now()&&navigator.onLine)refreshStationArea(rec);
}
function bindStationReport(segment,person){
  const area=recentStations.get(person.key)?.area;
  if(area)reportSegments.set(segment,area);
  segment.verifiedArea=!!area?.region||!!recentStations.get(person.key)?.point?.verifiedRegion;
  segment.liveQth=person.liveQth;segment.qthSource=person.qthSource;
  segment.registeredRegion=person.registeredRegion||'';
  segment.reportedQth=person.reportedQth||'';
}
function knownPlace(person){
  const qth=String(person?.registeredQth||'').trim();
  return /^(?:未收录|未记录|未提供|unknown|none|null|n\/a)$/i.test(qth)?'':qth;
}
// The isolated AMap SDK can resolve a registered address with a JS-only key.
// Send only the address and an opaque request id, never the station's identity.
function requestSdkPlace(rec,address){
  return new Promise(resolve=>{
    const id='place-'+(++stationAddressSerial);
    const timer=setTimeout(()=>finish(null),12000);
    function finish(xy){
      clearTimeout(timer);
      if(rec?.placeRequest?.id===id)rec.placeRequest=null;
      pastLookups.delete(id);
      resolve(xy);
    }
    if(rec)rec.placeRequest={id,address,finish};
    else pastLookups.set(id,{timer,point:{id,address},finish});
    renderStationMap();
  });
}
function sdkPlaces(){
  const forward=[...recentStations.values()].filter(rec=>rec.placeRequest).map(({placeRequest:{id,address}})=>({id,address}));
  return forward.concat([...pastLookups.values()].map(item=>item.point));
}
function validPlace(xy){
  return Array.isArray(xy)&&xy.length===2&&xy.every(Number.isFinite)&&Math.abs(xy[0])<=180&&Math.abs(xy[1])<=90&&xy.some(Boolean);
}
// Each provider has its own coordinate reference system and quota.
// Keep in-flight REST requests shared and expire the result, even for a busy room.
const placeLifetime=5*60*1000;
// A small data-only overlay on the packaged gazetteer. Only reference points
// for directory entries belong here, never live fixes or radio identifiers.
const registrationAreas=(()=>{
  const setting='wp-registration-areas-v1',limit=256;
  let rows;
  function entries(){
    if(rows)return rows;
    rows=new Map();
    try{
      for(const [id,region,xy] of JSON.parse(storage.getItem(setting)||'[]').slice(-limit)){
        if(typeof id==='string'&&/^[a-z]+:2:/.test(id)&&typeof region==='string'&&reportedArea(region)&&
           (xy===null||validPlace(xy)))rows.set(id,{region,xy});
      }
    }catch{rows.clear();}
    return rows;
  }
  // Entries without the 2 can stem from wrong local matches. They are not read.
  const index=qth=>activeMap+':2:'+qth.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
  function read(qth){
    if(!storage.ready||!qth||qth.length>384)return;
    return entries().get(index(qth));
  }
  function save(qth,region,xy){
    if(!storage.ready||!qth||qth.length>384||!region)return;
    const id=index(qth),cache=entries(),old=cache.get(id);
    if(old?.region===region&&String(old.xy)===String(xy))return;
    cache.delete(id);
    cache.set(id,{region,xy});
    if(cache.size>limit)cache.delete(cache.keys().next().value);
    const data=Array.from(cache,([key,item])=>[key,item.region,item.xy]);
    storage.setItem(setting,JSON.stringify(data)).catch(console.warn);
  }
  return {read,save};
})();

function registrationLabel(rec){
  const qth=knownPlace(rec.person);
  if(!rec.point&&!rec.report&&qth&&!rec.person.registeredRegion&&(rec.placePending??mapCanResolve()))return '正在用地图解析登记地…';
  return rec.reportRegion||rec.report||(qth?'登记地 · '+(rec.person.registeredRegion||qth):rec.point?.broad?rec.point.region:'');
}
// Preserve the original text and earlier transmissions. A refresh updates
// this station's summary and its most recent matching registration snapshot.
function setRegisteredRegion(rec,region){
  const person=rec.person;
  const changed=person.registeredRegion!==region;
  person.registeredRegion=region;
  const seg=qsoSegments.find(s=>s.sessionId===activeQsoSession?.id&&s.participantKey===person.key);
  if(seg&&(seg===activeQsoSegment||!seg.registeredRegion)&&seg.registeredQth===person.registeredQth&&
    seg.qthSource==='登记资料'&&seg.registeredRegion!==region){
    seg.registeredRegion=region;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
  }
  if(changed){persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();}
}

function setReportedRegion(rec,region,verified){
  rec.reportRegion=rec.person.liveQth=region;
  const seg=qsoSegments.find(s=>s.sessionId===activeQsoSession?.id&&s.participantKey===rec.person.key);
  if(seg?.reportedQth===rec.report&&seg.qthSource==='上报地址'&&(seg===activeQsoSegment||!seg.verifiedArea)){
    seg.liveQth=region;seg.verifiedArea=verified;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
  }
  persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();
}
function resolveRegistration(rec,known){
  const point=rec.point,ticket=rec.placeTicket;
  if(!nativeApp||!navigator.onLine||!point||point.preview||rec.area)return;
  const reported=rec.report||'';
  const current=()=>connected&&rec.point===point&&rec.placeTicket===ticket&&!rec.area&&(rec.report||'')===reported&&
    point.provider===activeMap&&recentStations.get(rec.person.key)===rec&&point.qth===(reported||knownPlace(rec.person));
  function finish(parts){
    if(!current())return;
    const region=partsRegion(parts);
    if(!region){
      rec.retryAt=Math.min(rec.retryAt,Date.now()+60000);
      return;
    }
    // Save a provider-native reference only if forward geocoding supplied it.
    const xy=point.xy||(isTdt()&&point.system==='天地图'?[point.lon,point.lat]:null);
    if(reported){
      point.region=region;
      setReportedRegion(rec,region,true);
    }else{
      registrationAreas.save(point.qth,region,xy);
      point.region='登记地 · '+region;
      setRegisteredRegion(rec,region);
    }
    point.verifiedRegion=true;
    // Start the next joint check after the reverse lookup has also expired.
    if(point.online)rec.retryAt=Date.now()+placeLifetime;
    if(displayedStation===rec.person.key){
      remoteLabel=point.region;
      if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
      $('remoteWeatherPlace').textContent=point.region;
    }
    renderStationMap();
  }
  if(known)finish(known);else geography.reverse(point,current).then(finish);
}

function requestSdkRegion(area,finish){
  if(pastLookups.size>=32){finish(null);return;}
  const id='lookup-'+(++stationAddressSerial);
  const timer=setTimeout(()=>complete(null),15000);
  function complete(parts){
    clearTimeout(timer);pastLookups.delete(id);finish(parts);
  }
  pastLookups.set(id,{timer,point:{id,key:id,xy:amapPosition(area)},finish:complete});
  renderStationMap();
}

function servicePlace(id,tdt,key,address){
  const old=placeCache.get(id);
  if(old&&Date.now()<old.until)return old;
  if(placeCache.size>=128&&!old)placeCache.delete(placeCache.keys().next().value);
  const entry={until:Infinity};
  entry.promise=bounded(placeLookup(tdt?'tdt_registered':'amap_registered',{key,address}),12000)
    .catch(()=>null).then(xy=>{
      const ok=validPlace(xy);entry.failed=!ok;
      entry.until=Date.now()+(ok?placeLifetime:60000);
      return ok?xy:null;
    });
  placeCache.set(id,entry);
  return entry;
}
function onlineAddress(parsed){
  // Keep street detail, state and country. For joined county/prefecture
  // spellings the administrative index supplies a clean query, not a final pin.
  if(parsed.address)return parsed.address;
  const w=parsed.world;
  if(w&&w.code!=='CN')return [w.city,w.state,w.country].filter(Boolean).join(' ');
  return parsed.offline?.label?.replace(/ · /g,'')||'';
}
async function refreshRegistered(rec,manual){
  if(rec.area)return;
  const person=rec.person;
  rec.lookup='';rec.placeTicket=(rec.placeTicket||0)+1;rec.placeRequest?.finish(null);
  if(!rec.report&&activeQsoSession?.mode==='DMR'){
    await resolveCaller(person.sourceId,linkToken,manual);
  }
  if(recentStations.get(person.key)===rec&&!rec.area)await showRegistered(person);
}
async function showRegistered(participant){
  const key=participant.key;
  const rec=recentStations.get(key)||(displayedStation===key&&connected&&touchStation(participant));
  if(!connected||!rec||rec.area)return;
  const report=rec.report||'',qth=report||knownPlace(participant);
  if(!qth){
    // The callsign itself names the issuing province.
    const broad=stationPlaces.byCallsign(participant.callsign);
    if(broad&&!rec.point)applyBroad(rec,'',broad);
    return;
  }
  const remembered=report?null:registrationAreas.read(qth);
  const provider=activeMap,tdt=isTdt();
  const lookup=provider+(report?':report:':':directory:')+qth;
  if(rec.lookup===lookup&&Date.now()<rec.retryAt)return;
  rec.placeRequest?.finish(null);
  const request=rec.placeTicket=(rec.placeTicket||0)+1;
  rec.lookup=lookup;rec.retryAt=Infinity;
  const current=()=>connected&&!rec.area&&rec.placeTicket===request&&rec.lookup===lookup&&
    activeMap===provider&&recentStations.get(key)===rec&&(rec.report||'')===report&&
    (rec.report||knownPlace(rec.person))===qth;
  const parsed=registeredQuery(qth,report?'':participant.callsign),address=onlineAddress(parsed);
  const checking=!!address&&mapCanResolve();
  rec.placeState=checking?'正在用地图解析':'登记地解析中';rec.placePending=checking;
  if(!rec.point)paintRoster();
  // What this map said earlier about the same entry is its own answer.
  if(checking&&!rec.point&&remembered?.xy&&remembered.region){
    applyPlace(rec,qth,remembered.xy,null,true,true);
    rec.point.region=(report?'':'登记地 · ')+remembered.region;
  }
  // Without an answer for a while a local reference is better than nothing. Do not commit that point
  // to the contact log while a better answer may still arrive.
  let fallback;
  const lookupLocal=()=>fallback??=geography.local(parsed);
  let preview;
  if(checking&&!rec.point){
    preview=setTimeout(async()=>{
      if(!current())return;
      const {offline}=await lookupLocal();
      if(current()&&rec.retryAt===Infinity&&offline&&!rec.point)applyPlace(rec,qth,null,offline,true);
    },mapPatience);
  }
  const result=checking?await geography.forward(parsed,current,rec):null;
  const xy=result?.xy;
  if(xy){
    // Point and name appear together, both from the map.
    const parts=await geography.reverse(placePoint(xy),current),named=!!partsRegion(parts);
    const label=named?{label:partsRegion(parts)}:(await lookupLocal()).offline;
    clearTimeout(preview);
    if(!current())return;
    rec.retryAt=result.until;rec.placePending=false;
    applyPlace(rec,qth,xy,label||null,false);
    resolveRegistration(rec,named?parts:null);
    return;
  }
  clearTimeout(preview);
  if(!current())return;
  rec.placePending=false;
  // Never demote a still relevant, verified address on a transient failure.
  if(rec.point?.online&&rec.point.qth===qth&&rec.point.provider===provider){
    rec.retryAt=Date.now()+60000;
    resolveRegistration(rec);
    return;
  }
  // A renamed place may no longer be searchable under its old name.
  // The previous verified reference can still be reverse-geocoded.
  if(remembered?.xy){
    rec.retryAt=Date.now()+60000;
    applyPlace(rec,qth,remembered.xy,null,false,true);
    resolveRegistration(rec);
    return;
  }
  const {offline,ambiguous}=await lookupLocal();
  if(!current())return;
  rec.retryAt=Date.now()+60000;
  if(!offline){
    const abroad=parsed.world&&parsed.world.code!=='CN';
    const broad=stationPlaces.province(qth,rec.report?'':participant.callsign)||(abroad?stationPlaces.region(qth):stationPlaces.byCallsign(participant.callsign));
    if(broad){applyBroad(rec,qth,broad);return;}
    rec.placeState=ambiguous?'登记地重名，地图未标出':'登记地，地图未标出';
    if(displayedStation===key){remoteLabel=registrationLabel(rec);if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);}
    paintRoster();return;
  }
  applyPlace(rec,qth,null,offline,false);
  resolveRegistration(rec);
}
function placePoint(xy){
  const [lon,lat]=xy,approx=isTdt()?null:wgs84ToGcj02(lat,lon);
  return approx?{lat:2*lat-approx[0],lon:2*lon-approx[1],xy}:{lat,lon};
}
function applyPlace(rec,qth,xy,offline,preview,fromCache=false){
  const participant=rec.person,key=participant.key,tdt=isTdt();
  const [lon,lat]=xy||[offline.lon,offline.lat];
  const point=xy?placePoint(xy):{lat,lon};
  const system=!xy?'WGS84':tdt?'天地图':'GCJ-02';
  // Retain the full directory entry until an administrative name is available.
  // A name that is only sure about the province or country keeps the entry beside it.
  const place=offline?.label,vague=/（[^）]*）$/.test(place||'');
  const city=place&&!vague?place:(place?place+' · ':'')+qth;
  const corrected=!rec.report&&registeredQuery(qth,participant.callsign);
  const region=rec.report?(rec.reportRegion||offline?.label||rec.report):
    corrected.corrected?'登记地 · '+(participant.registeredRegion||corrected.offline.label)+'（登记的省份有误，按城市识别）':
    '登记地 · '+(participant.registeredRegion||city);
  if(rec.report&&offline?.label&&!rec.reportRegion&&!preview){
    setReportedRegion(rec,region,false);
  }
  const source=rec.report?'上报地址':'登记地估算';
  const previous=rec.point;
  rec.point={...point,stationKey:key,region,qth,system,callsign:participant.callsign,source,
    provider:activeMap,online:!!xy&&!fromCache,preview};
  const label=coordinates({lon,lat},source+' '+system,null);
  const seg=qsoSegments.find(r=>r.sessionId===activeQsoSession?.id&&r.participantKey===key);
  if(!preview&&seg&&(seg===activeQsoSegment||!seg.remoteFix)&&seg.remoteFix!==label&&(!seg.remoteFix||/^(登记地估算|上报地址) /.test(seg.remoteFix))){
    seg.remoteFix=label;
    persistHistoryRecord('qso-segment',seg).catch(console.warn);
    addSystem('对方 '+participant.callsign+' · '+label);
  }
  if(displayedStation===key){
    mapRemotePosition=rec.point;refreshWeatherSummary();
    if(activeQsoSegment?.direction!=='TX')$('remoteAddressDisplay').textContent=region;
  }
  if(!previous||previous.lat!==point.lat||previous.lon!==point.lon)mapAutoFit=true;
  renderStationMap();
}
