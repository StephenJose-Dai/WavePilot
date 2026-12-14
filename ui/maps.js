'use strict';
// The generated policy is immutable. A stored UI preference cannot enable a disabled provider.
const mapMode=window.WAVEPILOT_MAP_CONFIG?.provider||'amap';
const satelliteMode=window.WAVEPILOT_MAP_CONFIG?.satellite||'none';
let activeMap=mapMode==='tianditu'?'tianditu':'amap',satelliteOn=false;
const isTdt=()=>activeMap==='tianditu';
const hasSatellite=()=>satelliteMode==='both'||satelliteMode===activeMap;
const tdtKey=()=>isTdt()?window.WAVEPILOT_MAP_CONFIG?.tdtKey:'';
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
    activeMap=e.target.value;satelliteOn=false;legacyJs=false;
    paintMapOptions();
    if(mapOwnPosition&&state.gpsMode==='system')mapOwnPosition.region='行政区信息待解析';
    if(mapRemotePosition?.source==='登记地估算')mapRemotePosition=null;
    const participant=activeQsoSession?.participants?.find(x=>x.key===displayedStation);
    if(participant&&!mapRemotePosition)showRegistered(participant);
    fitStationMap();renderLocationStatus();refreshWeatherSummary();
  };
  $('mapSatellite').onclick=()=>{
    if(!hasSatellite())return;
    satelliteOn=!satelliteOn;paintMapOptions();resetMap();renderStationMap();
  };
}
// Web Mercator WMTS. Share in-flight tiles during drag and discard obsolete requests.
const tiles=new Map();
let tileBusy=0,tileGeneration=0,tdtPlace='',tdtArea='',tileQueue=[];
function dropTile(tile){
  tile.img.remove();
  if(tile.url)URL.revokeObjectURL(tile.url);
  tiles.delete(tile.id);
}
function resetTdt(){
  tileGeneration++;tdtPlace=tdtArea='';tileQueue=[];
  for(const tile of tiles.values())dropTile(tile);
}
async function tileLoad(tile){
  tileBusy++;
  try{
    const bytes=new Uint8Array(await invoke('tdt_tile',{key:tdtKey(),...tile.args}));
    if(tiles.get(tile.id)!==tile)return;
    const type=bytes[0]===255?'image/jpeg':bytes[0]===137?'image/png':bytes[0]===71?'image/gif':'image/webp';
    tile.url=URL.createObjectURL(new Blob([bytes],{type}));
    tile.img.src=tile.url;
    await tile.img.decode();
    if(tiles.get(tile.id)===tile)tile.loaded=true;
  }catch{
    if(tiles.get(tile.id)===tile)tile.failed=true;
  }finally{
    tileBusy--;
    if(isTdt()&&tiles.size)drainTiles();
  }
}
function drainTiles(){
  while(tileBusy<6&&tileQueue.length){
    const tile=tileQueue.shift();
    if(tiles.get(tile.id)===tile&&!tile.started){tile.started=true;tileLoad(tile);}
  }
  const list=[...tiles.values()];
  if(list.some(t=>t.failed))mapNotice('天地图部分图层加载失败，请检查密钥、权限或配额后重新加载',true);
  else if(list.some(t=>t.loaded&&t.base))mapNotice('');
  else mapNotice('正在加载天地图…');
}
async function tdtResolve(){
  const p=mapOwnPosition;
  if(!p||state.gpsMode!=='system')return;
  const area=p.lat.toFixed(3)+','+p.lon.toFixed(3);
  if(tdtPlace===area){
    if(tdtArea&&p.region!==tdtArea){p.region=tdtArea;renderLocationStatus();}
    return;
  }
  tdtArea='';tdtPlace=area;
  const gen=tileGeneration;
  let parts;
  try{parts=await invoke('tdt_region',{key:tdtKey(),lon:p.lon,lat:p.lat});}catch{}
  if(!isTdt()||gen!==tileGeneration||tdtPlace!==area||!mapOwnPosition||state.gpsMode!=='system')return;
  const region=tdtArea=composeAdminRegion(parts)||'已定位 · 天地图未返回行政区';
  if(mapOwnPosition.region!==region){mapOwnPosition.region=region;renderLocationStatus();}
}
function renderTdt(){
  if(!isTdt()||mapMode==='amap')return;
  const sdk=$('stationMapSdk'),map=$('stationMap');
  $('stationMapMarkers').style.display='';$('stationMapOverlay').style.display='';
  renderStationMarkers();
  if(!tdtKey()){mapNotice('天地图未配置 TIANDITU_KEY',true);return;}
  sdk.style.display='block';
  if(!sdk.querySelector('.tdt-note')){
    const note=document.createElement('span');note.className='tdt-note';note.textContent='国家地理信息公共服务平台 · 天地图';sdk.append(note);
  }
  tdtResolve();
  const s=stationMapState,z=s.zoom,count=2**z;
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
          const img=new Image();img.className='tdt-tile';img.alt='';img.draggable=false;
          const base=layer===layers[0];img.style.zIndex=base?'0':'1';
          sdk.append(img);
          tile={id,img,base,args:{layer,x:((col%count)+count)%count,y:row,z}};
          tiles.set(id,tile);
        }
        tile.img.style.transform='translate3d('+Math.round(col*256-left)+'px,'+Math.round(row*256-top)+'px,0)';
        if(!tile.started)tileQueue.push(tile);
      }
    }
  }
  for(const tile of tiles.values())if(!keep.has(tile.id))dropTile(tile);
  drainTiles();
}
