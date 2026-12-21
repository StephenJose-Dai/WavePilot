'use strict';
// The generated policy is immutable. A stored UI preference cannot enable a disabled provider.
const mapMode=window.WAVEPILOT_MAP_CONFIG?.provider||'amap';
const satelliteMode=window.WAVEPILOT_MAP_CONFIG?.satellite||'none';
let activeMap=mapMode==='tianditu'?'tianditu':'amap',satelliteOn=false;
const isTdt=()=>activeMap==='tianditu';
const hasSatellite=()=>satelliteMode==='both'||satelliteMode===activeMap;
const tdtKey=()=>isTdt()?window.WAVEPILOT_MAP_CONFIG?.tdtKey:'';
const tdtServiceKey=()=>isTdt()?(window.WAVEPILOT_MAP_CONFIG?.tdtServiceKey||tdtKey()):'';
const tdtHolds=new Map();
let preferredTiles='';
function holdTdt(kind,error){
  if(!['HTTP 401','HTTP 403','HTTP 429','scope','key','quota'].includes(mapReason(error)))return;
  const until=Date.now()+300000;
  if(tdtHold(kind))return;
  const reason=tdtError(error)+' · 请检查'+(kind==='geo'?'地名服务':'图层')+'密钥、来源限制和配额';
  tdtHolds.set(kind,{until,reason});
  addSystem('天地图 '+reason+'，暂停该服务重试 5 分钟，可手动重新加载','WARN');
}
function tdtHold(kind){
  const held=tdtHolds.get(kind);
  if(held&&held.until>Date.now())return held.reason;
  tdtHolds.delete(kind);
  return '';
}
async function placeLookup(command,args){
  if(!command.startsWith('tdt_'))return invoke(command,args);
  if(tdtHold('geo'))throw Error('scope');
  try{return await invoke(command,args);}
  catch(e){holdTdt('geo',e);throw e;}
}
function paintMapOptions(){
  const grid=$('gridView').getAttribute('aria-pressed')==='true';
  $('mapProvider').hidden=mapMode!=='both'||grid;
  $('mapProvider').value=activeMap;
  $('mapSatellite').hidden=!hasSatellite()||grid;
  $('mapSatellite').setAttribute('aria-pressed',String(satelliteOn));
  $('mapSatellite').textContent=satelliteOn?'返回标准图':'卫星影像';
  $('gridView').textContent=grid?(isTdt()?'天地图':'高德地图'):'简洁定位图';
}
function initMapOptions(){
  paintMapOptions();
  $('mapProvider').onchange=e=>{
    if(mapMode!=='both'||!['amap','tianditu'].includes(e.target.value)||e.target.value===activeMap)return;
    resetMap();
    clearPastLookups();
    activeMap=e.target.value;satelliteOn=false;legacyJs=false;
    geography.refresh();
    paintMapOptions();
    if(mapOwnPosition&&state.gpsMode==='system'){clearAddress();mapOwnPosition.region='行政区信息待解析';}
    if(mapRemotePosition&&!recentStations.get(displayedStation)?.area)mapRemotePosition=null;
    for(const rec of recentStations.values()){
      if(rec.area)refreshStationArea(rec);
      else {
        rec.point=null;rec.lookup='';rec.reportRegion='';rec.placeRequest?.finish(null);
        rec.person.registeredRegion=registrationAreas.read(knownPlace(rec.person))?.region||'';
        if(displayedStation===rec.person.key)remoteLabel=registrationLabel(rec);
      }
      if(!rec.point)showRegistered(rec.person);
    }
    fitStationMap();renderLocationStatus();refreshWeatherSummary();
  };
  $('mapSatellite').onclick=()=>{
    if(!hasSatellite())return;
    const preview=!isTdt()&&!satelliteOn&&$('stationMapSdk').querySelector('.rest-map');
    satelliteOn=!satelliteOn;paintMapOptions();resetMap();
    if(preview)satellitePreview=preview;
    if(isTdt())renderStationMap();else fitStationMap();
  };
}
// Web Mercator WMTS. Share in-flight tiles during drag and discard obsolete requests.
const tiles=new Map();
let tileBusy=0,tileGeneration=0,tdtPlace='',tdtArea='',tileQueue=[];
function dropTile(tile){
  tile.img.cancelLoad?.();tile.img.removeAttribute('src');tile.img.remove();
  if(tile.url)URL.revokeObjectURL(tile.url);
  tiles.delete(tile.id);
}
function resetTdt(){
  tileGeneration++;tdtPlace=tdtArea='';tileQueue=[];tileError='';tileRoute=preferredTiles;tileBlocked.clear();
  for(const tile of tiles.values())dropTile(tile);
}
// Handle both binary Tauri IPC and its JSON representation on older WebViews.
function mapReason(e){return e?.message==='检查超时'?'timeout':String(e?.message||e);}
function rasterBytes(value){
  const data=value?.data??value;
  const bytes=ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength):new Uint8Array(data);
  if(!bytes.length)throw Error('decode');
  return bytes;
}
function rasterType(bytes){
  return ({255:'image/jpeg',137:'image/png',71:'image/gif',82:'image/webp'})[bytes[0]]||'application/octet-stream';
}
function loadRaster(img,src){
  // Some embedded browsers lack decode() or reject it even after a successful load.
  return new Promise((resolve,reject)=>{
    const finish=err=>{
      clearTimeout(timer);img.onload=img.onerror=img.cancelLoad=null;
      if(err)reject(Error(err));else resolve();
    };
    const timer=setTimeout(()=>finish('timeout'),8000);
    img.cancelLoad=()=>finish('cancelled');
    img.onload=()=>finish(img.naturalWidth&&img.naturalHeight?'':'decode');
    img.onerror=()=>finish('decode');
    img.src=src;
  });
}
let tileError='',tileRoute='';
const tileBlocked=new Map();
function tdtError(e){
  const s=mapReason(e);
  if(/^HTTP [0-9]{3}$/.test(s))return s;
  return ({network:'网络连接失败',key:'密钥未通过验证',tile:'未返回有效图片',size:'图片过大',
    scope:'来源或服务未获授权',quota:'配额或频率受限',decode:'图片解码失败',wmts:'WMTS 参数被拒绝',
    layer:'图层未启用',disabled:'未启用天地图',timeout:'请求超时'})[s]||'无法读取图像';
}
const currentTile=t=>isTdt()&&tiles.get(t.id)===t;
async function browserTile(tile){
  const {x,y,z,layer}=tile.args;
  const host=(x+3*y+(layer.startsWith('c')?4:0)+2)%8;
  const q=new URLSearchParams({SERVICE:'WMTS',REQUEST:'GetTile',VERSION:'1.0.0',
    LAYER:layer,STYLE:'default',TILEMATRIXSET:'w',FORMAT:'tiles',
    TILEMATRIX:z,TILEROW:y,TILECOL:x,tk:tdtKey()});
  tile.img.referrerPolicy='strict-origin';
  await loadRaster(tile.img,'https://t'+host+'.tianditu.gov.cn/'+layer+'_w/wmts?'+q);
}
async function nativeTile(tile){
  const bytes=rasterBytes(await bounded(invoke('tdt_tile',{key:tdtKey(),...tile.args}),11500));
  if(!currentTile(tile))return;
  tile.url=URL.createObjectURL(new Blob([bytes],{type:rasterType(bytes)}));
  await loadRaster(tile.img,tile.url);
}
async function tileLoad(tile){
  tileBusy++;
  const layer=tile.args.layer;
  const browserFirst=tileRoute==='browser';
  try{
    try{
      await (browserFirst?browserTile:nativeTile)(tile);
      if(currentTile(tile)&&!tileRoute)tileRoute=browserFirst?'browser':'native';
    }catch(first){
      if(!currentTile(tile))return;
      if(['HTTP 429','disabled','layer','quota','key'].includes(mapReason(first)))throw first;
      try{await (browserFirst?nativeTile:browserTile)(tile);}
      catch(second){throw browserFirst?second:first;}
      if(currentTile(tile)){
        if(!tileRoute)addSystem('天地图 '+layer+' · '+tdtError(first)+'，已通过 WebView 获取底图','WARN');
        preferredTiles=tileRoute=browserFirst?'native':'browser';
      }
    }
    if(currentTile(tile))tile.loaded=true;
  }catch(e){
    if(!currentTile(tile))return;
    if(!tileRoute)tileRoute='native';
    tile.failed=true;tile.img.removeAttribute('src');
    tile.reason=layer+' · '+tdtError(e);
    const scope=['HTTP 429','quota','key'].includes(mapReason(e))?'*':layer;
    holdTdt(scope,e);
    if(tdtHold(scope)){
      tileError=tile.reason=tdtHold(scope);
      if(scope==='*')tileBlocked.set('*',tileError);
      return;
    }
    if(['disabled','layer'].includes(mapReason(e))){
      tileBlocked.set(layer,tile.reason);
      if(mapReason(e)==='disabled')tileBlocked.set('*',tile.reason);
    }
    if(tileError!==tile.reason){
      tileError=tile.reason;addSystem('天地图 '+tileError,'WARN');
    }
  }finally{
    tileBusy--;
    if(isTdt()&&tiles.size)drainTiles();
  }
}
function drainTiles(){
  // Resolve the transport with the centre tile first, then reuse it for the viewport.
  while(tileBusy<(tileRoute?4:1)&&tileQueue.length){
    const tile=tileQueue.shift();
    if(!currentTile(tile)||tile.started)continue;
    tile.started=true;
    const reason=tdtHold('*')||tdtHold(tile.args.layer)||tileBlocked.get('*')||tileBlocked.get(tile.args.layer);
    if(reason){tile.failed=true;tile.reason=reason;continue;}
    tileLoad(tile);
  }
  const list=[...tiles.values()].filter(t=>!t.backdrop);
  if(list.some(t=>t.base)&&list.every(t=>!t.base||t.loaded)){
    for(const t of tiles.values())if(t.backdrop)dropTile(t);
  }
  for(const tile of list)if(tile.loaded)tile.img.style.visibility='visible';
  const bad=list.find(t=>t.failed&&t.base)||list.find(t=>t.failed);
  if(bad&&satelliteOn&&!tileBlocked.has('*')&&list.some(t=>t.base)&&list.filter(t=>t.base).every(t=>t.failed)){
    addSystem('天地图卫星底图不可用，已恢复天地图标准图','WARN');
    satelliteOn=false;paintMapOptions();resetMap();renderStationMap();
    toast('天地图卫星影像不可用，已恢复标准图','warn');
    return;
  }
  if(bad)mapNotice('天地图'+(bad.base?'底图':'注记')+' '+bad.reason+'，请重新加载',true);
  else if(list.length&&list.every(t=>t.loaded))mapNotice('');
  else mapNotice(list.some(t=>t.loaded&&t.base)?'正在加载其余图层…':'正在加载天地图…');
}
async function tdtResolve(){
  const p=mapOwnPosition;
  if(!p||state.gpsMode!=='system')return;
  const area=addressId(p);
  if(usableAddress(p.region)&&!addressAnchor.refresh)return;
  if(tdtPlace===area){
    if(tdtArea&&p.region!==tdtArea){p.region=tdtArea;renderLocationStatus();}
    return;
  }
  tdtArea='';tdtPlace=area;
  const gen=tileGeneration;
  let parts;
  try{parts=await placeLookup('tdt_region',{key:tdtServiceKey(),lon:p.lon,lat:p.lat});}catch{}
  if(!isTdt()||gen!==tileGeneration||tdtPlace!==area||!mapOwnPosition||addressId(mapOwnPosition)!==area||state.gpsMode!=='system')return;
  addressAnchor.refresh=false;
  const verified=partsRegion(parts);
  if(verified)geography.remember(mapOwnPosition,verified);
  const region=tdtArea=verified||(usableAddress(mapOwnPosition.region)?mapOwnPosition.region:'已定位 · 天地图未返回行政区');
  if(!usableAddress(region))scheduleAddressRetry(area);
  if(mapOwnPosition.region!==region){mapOwnPosition.region=region;renderLocationStatus();refreshWeatherSummary();}
}
function positionTile(tile,view,w,h){
  const {x,y,k}=cameraDelta(tile.view,view);
  const tx=w/2+x+tile.dx*k,ty=h/2+y+tile.dy*k;
  tile.img.style.transformOrigin='0 0';
  tile.img.style.transform='translate3d('+tx+'px,'+ty+'px,0) scale('+k+')';
}
function previewTiles(view){
  const map=$('stationMap'),w=map.clientWidth,h=map.clientHeight;
  for(const tile of tiles.values())positionTile(tile,view,w,h);
}
function renderTdt(){
  if(!isTdt()||mapMode==='amap')return;
  const sdk=$('stationMapSdk'),map=$('stationMap');
  $('stationMapMarkers').style.display='';$('stationMapOverlay').style.display='';
  renderStationMarkers();
  if(!tdtHold('*'))tileBlocked.delete('*');
  if(!tdtKey()){mapNotice('天地图未配置 TIANDITU_KEY',true);return;}
  sdk.style.display='block';
  if(!sdk.querySelector('.tdt-note')){
    const note=document.createElement('span');note.className='tdt-note';note.textContent='国家地理信息公共服务平台 · 天地图';sdk.append(note);
  }
  tdtResolve();
  const s=stationMapState,z=s.zoom,count=2**z,view=camera();
  const center=mercatorProject(s.centerLat,s.centerLon,z);
  const left=center.x-map.clientWidth/2,top=center.y-map.clientHeight/2;
  const keep=new Set(),layers=satelliteOn&&hasSatellite()?['img','cia']:['vec','cva'];
  tileQueue=[];
  for(const layer of layers){
    for(let row=Math.max(0,Math.floor(top/256));row<Math.min(count,Math.ceil((top+map.clientHeight)/256));row++){
      for(let col=Math.floor(left/256);col<Math.ceil((left+map.clientWidth)/256);col++){
        const id=[layer,z,col,row].join('/');keep.add(id);
        let tile=tiles.get(id);
        if(!tile){
          const img=new Image();img.className='tdt-tile';img.alt='';img.draggable=false;img.style.visibility='hidden';
          const base=layer===layers[0];img.style.zIndex=base?'0':'1';
          sdk.append(img);
          tile={id,img,base,args:{layer,x:((col%count)+count)%count,y:row,z}};
          tiles.set(id,tile);
        }
        tile.backdrop=false;tile.img.style.zIndex=tile.base?'1':'2';
        tile.view=view;tile.dx=col*256-center.x;tile.dy=row*256-center.y;
        positionTile(tile,view,map.clientWidth,map.clientHeight);
        if(!tile.started){
          tile.distance=Math.hypot(col*256+128-center.x,row*256+128-center.y);
          tileQueue.push(tile);
        }
      }
    }
  }
  // Keep only one previous base layer until the replacement tiles are decoded.
  const prior=[...tiles.values()].find(t=>!t.backdrop&&t.base&&t.loaded&&t.args.z!==z)?.args.z
    ??[...tiles.values()].find(t=>t.backdrop)?.args.z;
  for(const tile of tiles.values())if(!keep.has(tile.id)){
    if(tile.loaded&&tile.base&&tile.args.z===prior&&prior!==z){
      tile.backdrop=true;tile.img.style.zIndex='0';
      positionTile(tile,view,map.clientWidth,map.clientHeight);
    }else dropTile(tile);
  }
  tileQueue.sort((a,b)=>Number(b.base)-Number(a.base)||a.distance-b.distance);
  drainTiles();
}
