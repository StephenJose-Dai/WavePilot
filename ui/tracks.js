'use strict';
// Ordered writes keep short turn changes and final WAV headers in sequence.
let writing=Promise.resolve(),track=null;
function recordAudio(dir,samples){
  const seg=activeQsoSegment;
  if(seg?.direction!==dir||!samples?.length||!$('recordToggle').checked||!$(dir==='RX'?'recordDownlink':'recordUplink').checked)return;
  if(track&&track.seg!==seg)flushTrack(true);
  if(!track)track={seg,session:activeQsoSession,folder:$('recordPath').value.trim(),pcm:[],id:makeHistoryId('audio')};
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
      let path=await invoke('record_pcm',{id,name:t.name,folder,pcm,finish});
      if(!path)throw Error('未返回录音路径');
      if(finish&&androidTree()){
        try{path=await treeOperation('save',path);}
        catch(e){
          path='私有备份 · '+path;
          if(storageProof){storageProof.recording=false;storageProof.error=errorText(e);}
          addSystem('录音导出失败，已保留私有 WAV · '+errorText(e),'WARN');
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
  if(displayedStation===prev)displayedStation=person.key;
}
function clearStations(){
  recentStations.clear();
  displayedStation=remoteLabel='';mapRemotePosition=null;
}
function expireStations(now=Date.now()){
  let changed=false;
  for(const [key,rec] of recentStations){
    if(key!==speakerKey()&&now-rec.last>=stationLifetime){
      recentStations.delete(key);changed=true;
    }
  }
  if(!changed)return;
  if(!recentStations.has(displayedStation)){
    const latest=[...recentStations.values()].sort((a,b)=>b.last-a.last)[0];
    displayedStation=latest?.person.key||'';mapRemotePosition=latest?.point||null;
    remoteLabel='';refreshWeatherSummary();
  }
  renderStationMap();
}
setInterval(expireStations,5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)expireStations();});
function paintRoster(){
  const roster=$('stationRoster'),fragment=document.createDocumentFragment();
  const order=[...recentStations.values()].sort((a,b)=>b.last-a.last);
  for(const {person,point} of order){
    const tag=document.createElement('span'),current=person.key===speakerKey();
    tag.classList.toggle('speaking',current);
    tag.textContent=(current?'正在发言 · ':'')+(person.callsign||person.key)+' · '+
      (!point?'等待位置':point.source==='登记地估算'?'登记地':'定位');
    if(point?.region)tag.textContent+=' · '+point.region.replace(/^登记地 · /,'');
    tag.title=point?.region||'尚未收到定位或可解析的登记地';
    fragment.append(tag);
  }
  roster.replaceChildren(fragment);roster.hidden=!order.length;
}
function trackStation(person,meta,select){
  const key=person.key,rec=recentStations.get(key);
  if(!rec)return;
  const reported=person.liveQth&&person.liveQth!=='未收到实时位置'?person.liveQth:'';
  const gps=meta.lat!=null&&meta.lon!=null&&String(meta.lat).trim()&&String(meta.lon).trim()&&
    Math.abs(+meta.lat)<=90&&Math.abs(+meta.lon)<=180;
  const changed=gps&&(!rec.point||rec.point.lat!==+meta.lat||rec.point.lon!==+meta.lon||rec.point.source==='登记地估算');
  if(gps)rec.point={lat:+meta.lat,lon:+meta.lon,stationKey:key,region:reported||'对方实时位置',
    accuracy:meta.accuracy??meta.accuracyMeters,source:'对端协议 GPS'};
  if(rec.point)rec.point.callsign=person.callsign;
  if(select&&displayedStation!==key&&rec.point)mapAutoFit=true;
  if(select||displayedStation===key){
    const previous=mapRemotePosition;
    displayedStation=key;mapRemotePosition=rec.point;
    remoteLabel=person.registeredQth&&person.registeredQth!=='未收录'?'登记地 · '+person.registeredQth:'';
    if(select){
      $('remoteAddressDisplay').textContent=rec.point?.region||reported||remoteLabel||'等待位置';
      $('remoteGpsDisplay').textContent=rec.point?.region||reported||remoteLabel||'未收到实时位置';
    }
    if(previous!==mapRemotePosition&&(changed||previous?.stationKey!==key))refreshWeatherSummary();
  }
  if(changed)mapAutoFit=true;
  renderStationMap();
  if(!rec.point)showRegistered(person);
}
async function showRegistered(participant){
  const key=participant.key,qth=participant.registeredQth;
  if(!qth||['未收录','未记录','未提供'].includes(qth))return;
  const rec=recentStations.get(key)||(displayedStation===key&&connected&&touchStation(participant));
  if(!rec||rec.point)return;
  const provider=activeMap,tdt=isTdt(),token=tdt?tdtKey():standardMapKey(),lookup=provider+":"+qth;
  if(!token||!nativeApp)return;
  if(!placeCache.has(lookup)){
    if(placeCache.size>=128)placeCache.clear();
    placeCache.set(lookup,invoke(tdt?'tdt_registered':'amap_registered',{key:tdt?token:(window.WAVEPILOT_MAP_CONFIG?.amapServiceKey||token),address:qth.replaceAll(' · ',' ')}).catch(()=>null));
  }
  const xy=await placeCache.get(lookup);
  if(provider!==activeMap)return;
  if(!xy){placeCache.delete(lookup);return;}
  if(recentStations.get(key)!==rec||rec.point||participant.registeredQth!==qth||!connected)return;
  const [lon,lat]=xy;
  if(!Number.isFinite(lon)||!Number.isFinite(lat)||Math.abs(lon)>180||Math.abs(lat)>90)return;
  const approx=tdt?null:wgs84ToGcj02(lat,lon),p=tdt?{lat,lon}:{lat:2*lat-approx[0],lon:2*lon-approx[1]};
  rec.point={...p,xy:tdt?undefined:xy,stationKey:key,region:'登记地 · '+qth,callsign:participant.callsign,source:'登记地估算'};
  const label=coordinates({lon,lat},tdt?'登记地估算 天地图':'登记地估算 GCJ-02',null);
  const seg=qsoSegments.find(r=>r.sessionId===activeQsoSession?.id&&r.participantKey===key);
  if(seg&&!seg.remoteFix){seg.remoteFix=label;persistHistoryRecord('qso-segment',seg).catch(console.warn);addSystem('对方 '+participant.callsign+' · '+label);}
  if(displayedStation===key){mapRemotePosition=rec.point;refreshWeatherSummary();}
  mapAutoFit=true;renderStationMap();
}
