'use strict';
// The public offline index is independent of the application updater. Download
// only fixed JSON filenames. The server receives no user-supplied parameters.
const geoData=(()=>{
  const baseUrl='https://stephenjose-dai.github.io/WavePilot/geo-data/';
  const day=86400000;
  const messages={
    'zh-CN':['更新离线地名库','内置','检查中','下载中','已是最新','已更新','已保留当前版本，稍后重试','本机版本'],
    'zh-TW':['更新離線地名庫','內建','檢查中','下載中','已是最新','已更新','已保留目前版本，稍後重試','本機版本'],
    en:['Update offline places','Built in','Checking','Downloading','Up to date','Updated','Current data kept. Retry later','Installed']
  };
  let revision=bundledGeo.revision,status=1,progress='',db,working,ready,started=false;
  function paint(){
    const t=messages[getLang()]||messages['zh-CN'];
    $('updateGeoData').textContent=t[0];
    $('updateGeoData').disabled=status===2||status===3;
    $('geoDataStatus').textContent=t[status]+progress+' · '+revision;
  }
  function check(ok){if(!ok)throw Error('Invalid offline index');}
  function open(){
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open('wavepilot-places',1);
      req.onupgradeneeded=()=>req.result.createObjectStore('data');
      req.onerror=req.onblocked=()=>reject(Error('Index unavailable'));
      req.onsuccess=()=>resolve(req.result);
    });
  }
  function access(method,...args){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('data',method==='get'||method==='getAllKeys'?'readonly':'readwrite');
      const req=tx.objectStore('data')[method](...args);
      tx.oncomplete=()=>resolve(req.result);
      tx.onerror=tx.onabort=()=>reject(tx.error);
    });
  }
  async function fetchPart(name,meta){
    check(/^(manifest|base|\d{1,3})\.json$/.test(name));
    let raw;
    if(shell.os==='harmony'){
      raw=await invoke('fetch',{service:'gazetteer',query:name,key:meta?.sha256||'',size:meta?.bytes||0});
      check(typeof raw==='string'&&raw.length<=(meta?.bytes||65536));
    }else if(updateProxy.active){
      // The page itself cannot use the chosen proxy.
      raw=await bounded(invoke('update_places',{name,limit:meta?.bytes||65536}),65000);
      check(typeof raw==='string');
      if(meta){
        const bytes=new TextEncoder().encode(raw);
        check(bytes.length===meta.bytes);
        const sum=await crypto.subtle.digest('SHA-256',bytes);
        check(Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')===meta.sha256);
      }
    }else{
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),25000);
      try{
        const response=await fetch(baseUrl+name,{signal:controller.signal,cache:'no-store',credentials:'omit',
          redirect:'error',referrerPolicy:'no-referrer'});
        const limit=meta?.bytes||65536;
        check(response.ok&&Number(response.headers.get('Content-Length')||0)<=limit);
        const reader=response.body.getReader(),bytes=new Uint8Array(limit);
        let offset=0;
        for(;;){
          const {value,done}=await reader.read();
          if(done)break;
          if(offset+value.length>limit){controller.abort();check(false);}
          bytes.set(value,offset);offset+=value.length;
        }
        if(meta){
          check(offset===limit);
          const sum=await crypto.subtle.digest('SHA-256',bytes);
          check(Array.from(new Uint8Array(sum),n=>n.toString(16).padStart(2,'0')).join('')===meta.sha256);
        }
        raw=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,offset));
      }finally{clearTimeout(timer);}
    }
    return JSON.parse(raw);
  }
  function validateManifest(info){
    check(info?.format===1&&/^20\d{10}$/.test(info.revision)&&typeof info.revision==='string');
    const files=Object.entries(info.files);
    check(info.files['base.json']&&files.length>1&&files.length<=128);
    let total=0;
    for(const [name,file] of files){
      check(/^(base|\d{1,3})\.json$/.test(name)&&/^[a-f0-9]{64}$/.test(file.sha256));
      check(Number.isSafeInteger(file.bytes)&&file.bytes>0&&file.bytes<=7340032);
      total+=file.bytes;
    }
    check(total<=64*1024*1024);
  }
  function validateGroup(base,name,group){
    const expected=Object.keys(base.gazetteerBlocks).filter(code=>base.gazetteerBlocks[code]+'.json'===name);
    check(expected.length>0&&Object.keys(group).length===expected.length);
    for(const code of expected){
      const regions=Object.values(group[code]);
      check(regions.length);
      for(const [area,items] of regions){
        check(typeof area==='string'&&typeof items==='string');
        for(const row of items.split(';')){
          const [lon,lat,label,aliases]=row.split('|');
          check(label&&aliases&&lon&&lat&&Math.abs(+lon)<=180&&Math.abs(+lat)<=90);
        }
      }
    }
  }
  function prepare(info,data){
    for(const labels of [data.names.countries,data.names.provinces]){
      check(labels&&typeof labels==='object'&&!Array.isArray(labels));
      for(const [key,name] of Object.entries(labels))
        check(/^[A-Za-z ]{1,64}$/.test(key)&&typeof name==='string'&&name.trim()&&name.length<=100);
    }
    check(data.adminAreas.length===data.districtPinyin.length&&data.registeredPlaces.length===data.cityAliases.length);
    check(data.adminAreas.length>1000&&Object.keys(data.gazetteerBlocks).length>=200);
    for(const [code,id] of Object.entries(data.gazetteerBlocks))
      check(/^[A-Z]{2}$/.test(code)&&Number.isInteger(id)&&info.files[id+'.json']);
    for(const [cell,rows] of Object.entries(data.localityCells)){
      check(/^\d+$/.test(cell)&&typeof rows==='string');
      for(const row of rows.split(';')){
        const [code,lon,lat,region,label]=row.split('|');
        check(data.countryNames[code]&&typeof region==='string'&&label&&Math.abs(+lon)<=180&&Math.abs(+lat)<=90);
      }
    }
    return buildStationPlaces(data);
  }
  function use(info,data,index){
    stationPlaces=index;
    worldPlaces.use(data.gazetteerBlocks,id=>access('get',info.files[id+'.json'].sha256));
    revision=info.revision;
    // Refresh provisional names, leaving the selected live fixes intact.
    geography.refresh();
    if(mapOwnPosition&&state.gpsMode==='system')renderLocationStatus();
    for(const rec of recentStations.values()){
      if(!rec.area){
        if(rec.report&&!rec.point?.verifiedRegion)rec.reportRegion='';
        rec.lookup='';void showRegistered(rec.person);
        continue;
      }
      rec.area.nearby=nearbyPlace(rec.point);
      if(rec.area.region)continue;
      const area=geography.last(rec.point)||rec.area.nearby||rec.area.raw||coordinateLabel(rec.point);
      rec.point.region=rec.person.liveQth=area;
      if(reportSegments.get(activeQsoSegment)===rec.area&&!activeQsoSegment.verifiedArea){
        activeQsoSegment.liveQth=area;
        persistHistoryRecord('qso-segment',activeQsoSegment).catch(console.warn);
      }
      if(displayedStation===rec.person.key){
        if(activeQsoSegment?.direction!=='TX')updateStationCard(rec);
        $('remoteWeatherPlace').textContent=area;
      }
      refreshStationArea(rec);
    }
    if(activeQsoSession){persistActiveQsoSession();renderSessionParticipants();refreshQsoViews();}
    renderStationMap();
  }
  async function restore(){
    db=await open();
    const info=await access('get','active');
    if(!info||info.revision<=revision)return;
    validateManifest(info);
    const keys=new Set(await access('getAllKeys'));
    check(Object.values(info.files).every(f=>keys.has(f.sha256)));
    const data=await access('get',info.files['base.json'].sha256);
    use(info,data,prepare(info,data));status=7;paint();
  }
  async function update(manual){
    try{
      await ready;
      if(!launchAttempted||quitting||$('gpsGate').classList.contains('visible'))return;
      if(!db)db=await open();
      const now=Date.now(),checked=await access('get','checked');
      if(!manual&&checked<=now&&now-checked<day)return;
      check(navigator.onLine);
      status=2;paint();
      const info=await fetchPart('manifest.json');
      validateManifest(info);
      if(info.revision>revision){
        const files=info.files,names=['base.json',...Object.keys(files).filter(n=>n!=='base.json')];
        let data,index;
        status=3;
        for(const [i,name] of names.entries()){
          progress=' '+(i+1)+'/'+names.length;paint();
          const file=files[name],old=await access('get',file.sha256);
          const part=old||await fetchPart(name,file);
          if(name==='base.json'){data=part;index=prepare(info,data);}
          else validateGroup(data,name,part);
          if(!old)await access('put',part,file.sha256);
          await new Promise(resolve=>setTimeout(resolve,0));
        }
        // Commit only after the whole candidate has been validated. An
        // interrupted update cannot replace the current revision.
        await access('put',info,'active');
        use(info,data,index);status=5;
        const retained=new Set(Object.values(files).map(f=>f.sha256));
        for(const k of await access('getAllKeys'))
          if(/^[a-f0-9]{64}$/.test(k)&&!retained.has(k))await access('delete',k);
      }else status=4;
      await access('put',now,'checked');
    }catch{status=6;}
    finally{progress='';paint();}
  }
  function run(manual=false){
    return working??=update(manual).finally(()=>{working=null;});
  }
  function start(){
    if(started)return;
    started=true;
    $('updateGeoData').onclick=()=>run(true);
    ready=restore().catch(()=>{status=6;paint();});
    setTimeout(()=>run(),5000);
    setInterval(()=>run(),day);
    window.addEventListener('online',()=>run());
    paint();
  }
  return {start,paint,run,get revision(){return revision;}};
})();
