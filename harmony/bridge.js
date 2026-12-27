'use strict';
// Local ArkWeb page only. Display code shares the desktop/mobile command contract.
(()=>{
  const requests=new Map(),listeners=new Set(),watches=new Map();
  let port,seq=0,watchId=0,session='',timer=0;
  let ready,offer,transferGeneration=0;
  async function latestFeed(){
    const current=document.querySelector('meta[name=app-version]').content;
    return new Promise((resolve,reject)=>{
      let pending=4,best='',value,grace;
      for(const key of ['manifest','rawfeed','cdnfeed','release']){
        get(key).then(text=>{
          const v=JSON.parse(text),tag=v.displayVersion||v.tag_name?.replace(/^v/i,'');
          if(!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(tag)||v.draft||v.prerelease||
            (key==='release'?!v.tag_name:v.repository!=='StephenJose-Dai/WavePilot'))return;
          if(tag>best){best=tag;value=v;}
          if(key==='manifest')resolve(value);
          else grace??=setTimeout(()=>resolve(value),best>current?700:1500);
        }).catch(()=>{}).finally(()=>{
          if(--pending===0){clearTimeout(grace);if(value)resolve(value);else reject(Error('无法获取更新清单，请检查网络'));}
        });
      }
    });
  }

  const transfers=new Set();
  const connected=new Promise(ok=>{ready=ok;});
  window.addEventListener('message',e=>{
    if(port||(e.source&&e.source!==window)||e.data!=='WavePilot'||e.ports.length!==1)return;
    port=e.ports[0];
    port.onmessage=event=>{
      const packet=JSON.parse(event.data);
      if(packet.progress){for(const f of transfers)f({payload:packet.progress});return;}
      if(packet.backgroundUnavailable){addError('系统未允许后台音频任务');return;}
      if(packet.background){endCapture();return;}
      const request=requests.get(packet.seq);
      if(!request)return;
      requests.delete(packet.seq);clearTimeout(request.timer);
      if(packet.error)request.fail(new Error(packet.error));
      else request.ok(packet.value);
    };
    ready();
  });
  function send(cmd,args={}){
    return new Promise((ok,fail)=>{
      const id=++seq;
      const timer=setTimeout(()=>{
        requests.delete(id);fail(Error('鸿蒙系统服务未响应 · '+cmd));
      },!port?15000:cmd==='prepare_app_update'?600000:['install_app_update','export_file','export_chunk'].includes(cmd)?300000:cmd==='device_access'||cmd==='locate'?90000:30000);
      requests.set(id,{ok,fail,timer});
      connected.then(()=>{if(requests.has(id))port.postMessage(JSON.stringify({seq:id,cmd,args}));});
    });
  }
  async function pump(token){
    if(session!==token)return;
    try{
      for(const payload of await send('poll')){
        if(session!==token||payload.token!==token)continue;
        if(payload.event==='offline')session='';
        for(const f of listeners)f({payload});
      }
    }catch(err){
      if(session===token){
        session='';send('stop_link').catch(()=>{});
        for(const f of listeners)f({payload:{token,event:'offline',data:{message:err.message}}});
      }
    }
    if(session===token)timer=setTimeout(()=>pump(token),24);
  }
  let fixing;
  function locate(ok,fail,options){
    fixing??=send('locate',{request:!!options}).finally(()=>{fixing=null;});
    fixing.then(ok,e=>fail?.({code:e.message==='denied'?1:2,message:e.message}));
  }
  const geo={
    getCurrentPosition:locate,
    watchPosition(ok,fail){
      const id=++watchId;
      const start=Date.now();
      function next(early){
        if(watches.has(id))watches.set(id,setTimeout(tick,early&&Date.now()-start<30000?500:3000));
      }
      function tick(){
        locate(p=>{if(watches.has(id)&&!p?.waiting)ok(p);next(p?.waiting||p?.coords?.accuracy>50);},
          e=>{if(watches.has(id))fail?.(e);next(false);});
      }
      watches.set(id,null);tick();return id;
    },
    clearWatch(id){
      clearTimeout(watches.get(id));watches.delete(id);
      if(!watches.size)send('stop_location').catch(()=>{});
    }
  };
  Object.defineProperty(navigator,'geolocation',{value:geo});
  Object.defineProperty(navigator,'permissions',{value:{query:async({name})=>({
    state:await send('device_access',{kind:name==='microphone'?'mic':'location',request:false})
  })}});
  const get=(service,query='',useSaved=false)=>send('fetch',{service,query,useSaved});
  async function identity(query,useSaved){
    query=query.trim().toUpperCase();
    const root=JSON.parse(await get('radioid',query,useSaved));
    const candidates=root.results||root.data||(Array.isArray(root)?root:[root]);
    for(const r of candidates){
      const dmrId=String(r.id||r.radio_id||r.radioid||r.dmr_id||r.RADIO_ID||'');
      const callsign=String(r.callsign||r.call||r.CALLSIGN||'').toUpperCase();
      if(!dmrId||!callsign||(dmrId!==query&&callsign!==query))continue;
      const name=r.full_name||r.display_name||r.name||[r.fname||r.first_name,r.surname||r.last_name].filter(Boolean).join(' ');
      const valid=v=>/^(null|none|n\/a|undefined)$/i.test(String(v))?'':String(v||'').trim();
      const city=valid(r.city),state=valid(r.state||r.province),country=valid(r.country);
      return {callsign,dmrId,name,city,state,country,qth:[city,state,country].filter(Boolean).join(' · ')};
    }
    throw Error('未找到精确匹配的 RadioID 登记资料');
  }
  async function profile(a){
    const call=a.callsign.trim().toUpperCase(),id=String(a.dmrId||''),suffix=a.essid||'01';
    const hotspotId=/^\d{7}$/.test(id)&&/^\d{2}$/.test(suffix)?id+suffix:/^\d{7}(\d{2})?$/.test(id)?id:'';
    const [account,root,p]=await Promise.all([
      get('bm',call,a.useSaved).then(JSON.parse),
      get('bmdevices',call,a.useSaved).then(JSON.parse).catch(()=>[]),
      a.useSaved&&hotspotId?get('bmprofile',hotspotId,true).then(JSON.parse).catch(()=>null):null
    ]);
    const rows=root?.devices||root?.results||root;
    const devices=(Array.isArray(rows)?rows:[]).filter(d=>String(d.callsign||d.call||call).toUpperCase()===call)
      .slice(0,10).map(d=>({id:d.id||d.device_id||d.repeater_id,name:d.name||d.description,
        qth:[d.city,d.state||d.province||d.region,d.country].filter(Boolean).join(' · ')}));
    const groups=rows=>(Array.isArray(rows)?rows:[]).map(v=>v.talkgroup??v.group??v.id).filter(v=>v!=null).map(String);
    return {accountFound:!!account||devices.length>0,username:account?.username||call,name:account?.name||account?.displayName,
      hotspotId,devices,profileLoaded:!!p,staticTalkgroups:groups(p?.staticSubscriptions),dynamicTalkgroups:groups(p?.dynamicSubscriptions)};
  }
  async function directory({mode,customUrl}){
    const file={REF:'dplus.txt',XRF:'dextra.txt',DCS:'dcs.txt',DMR:'DMRHosts.txt',YSF:'YSFHosts.txt',FCS:'FCSHosts.txt',M17:'M17Hosts-full.csv',P25:'P25Hosts.txt',NXDN:'NXDNHosts.txt'}[mode];
    if(!file)throw Error('请手动添加服务器');
    let source='https://www.dudetronics.com/ar-dns/'+file;
    if(customUrl){
      const url=new URL(customUrl.replace(/\/+$/,'')+'/'+file);
      if(!['https:','http:'].includes(url.protocol)||url.username||url.password)throw Error('无效目录地址');
      source=url.href;
    }
    const text=customUrl?await get('custom_directory',source):await get('directory',file);
    const hosts=[];
    for(const s of text.split(/\r?\n/)){
      if(!s.trim()||s.trim().startsWith('#'))continue;
      const a=s.trim().split(mode==='M17'?',':['YSF','FCS'].includes(mode)?';':/\s+/).map(v=>v.trim());
      let [name,address,port]=a;
      if(mode==='DMR'){
        if(['DMRGateway','DMR2YSF','DMR2NXDN'].includes(name))continue;
        address=a[2];port=a[4];
      }else if(mode==='M17'||mode==='YSF'){
        name=a[mode==='YSF'?1:0];address=a[mode==='YSF'?3:2];port=a[4];
      }else if(mode==='FCS'){
        if(a[1]==='nn'||!a[2])continue;
        name=a[0]+' - '+a[1];address=a[2].slice(0,6).toLowerCase()+'.xreflector.net';port=62500;
      }else port=({REF:20001,XRF:30001,DCS:30051})[mode]||port;
      if(name&&address&&Number.isInteger(+port)&&+port>0&&+port<=65535)hosts.push({name,address,port:+port});
    }
    if(!hosts.length)throw Error('目录没有可识别的服务器');
    return {hosts:[...new Map(hosts.map(h=>[h.name,h])).values()],source,cached:false};
  }
  function xy(x,y){
    if(x==null||y==null||String(x).trim()===''||String(y).trim()===''||
      !(Math.abs(+x)<=180&&Math.abs(+y)<=90))throw Error('position');
    return [+x,+y];
  }
  async function maps(cmd,a){
    const cfg=window.WAVEPILOT_MAP_CONFIG;
    const tdt=cmd.startsWith('tdt_'),provider=tdt?'tianditu':'amap';
    if(cfg.provider!=='both'&&cfg.provider!==provider)throw Error('disabled');
    const key=tdt?(cmd==='tdt_tile'?cfg.tdtKey:cfg.tdtServiceKey||cfg.tdtKey):cfg.amapServiceKey||cfg.amapKey;
    if(!key||key!==a.key)throw Error('key');
    const q=tdt?{tk:key}:{key};
    let service=cmd;
    if(cmd==='tdt_tile'){
      const {layer,x,y,z}=a;
      if(!['vec','img','cva','cia'].includes(layer)||![x,y,z].every(Number.isInteger)||
        z<1||z>18||x<0||y<0||x>=2**z||y>=2**z)throw Error('tile');
      if(['img','cia'].includes(layer)&&!['both','tianditu'].includes(cfg.satellite))throw Error('disabled');
      const host=(x+3*y+(layer.startsWith('c')?4:0))%8;
      service+='_'+host+'_'+layer;
      Object.assign(q,{SERVICE:'WMTS',REQUEST:'GetTile',VERSION:'1.0.0',LAYER:layer,
        STYLE:'default',TILEMATRIXSET:'w',FORMAT:'tiles',TILEMATRIX:z,TILEROW:y,TILECOL:x});
    }else if(cmd.endsWith('_registered')){
      const address=a.address?.trim();
      if(!address||address.length>384)throw Error('address');
      if(tdt)q.ds=JSON.stringify({keyWord:address});
      else q.address=address;
    }else{
      const [lon,lat]=xy(a.lon,a.lat);
      if(tdt)Object.assign(q,{type:'geocode',postStr:JSON.stringify({lon,lat,ver:1})});
      else q.location=lon+','+lat;
      if(cmd==='amap_static'){
        if(![a.width,a.height,a.zoom].every(n=>Number.isInteger(n)&&n>0&&n<=1024)||a.zoom>17)throw Error('size');
        q.size=a.width+'*'+a.height;q.zoom=a.zoom;
      }
    }
    const raw=await get(service,new URLSearchParams(q).toString());
    if(cmd==='amap_static'||cmd==='tdt_tile'){
      const bytes=Uint8Array.from(atob(raw),c=>c.charCodeAt(0));
      if(![137,255,71,82].includes(bytes[0]))throw Error('tile');
      return bytes.buffer;
    }
    const data=JSON.parse(raw);
    if(!tdt&&data.status!=='1')throw Error('service');
    if(cmd==='tdt_registered'&&['国家','省'].includes(data.location?.level))throw Error('ambiguous');
    if(cmd==='tdt_registered')return xy(data.location?.lon,data.location?.lat);
    if(cmd==='amap_registered'){
      const point=data.geocodes?.[0];
      if(data.geocodes?.length!==1||!point?.level||['国家','省','未知'].includes(point.level))throw Error('ambiguous');
      return xy(...point.location.split(','));
    }
    const parts=(tdt?data.result:data.regeocode)?.addressComponent;
    const country=typeof parts?.nation==='string'&&parts.nation.trim()?'nation':'country';
    return [country,'province','city','county','district'].map(k=>parts?.[k]).filter(v=>typeof v==='string'&&v);
  }
  async function backup({source,custom}){
    const catalog=window.wpBackupSources,asset='vocoder_plugin.ohos.arm64';
    const dirs=source==='custom'?[custom]:[source,...(source===catalog.defaultSource?catalog.fallbackOrder:[])]
      .flatMap(k=>catalog.sources[k]?.directoryCandidates||[]).map(d=>d.replace(/^http:/,'https:'));
    for(const dir of dirs){
      const url=new URL(dir);
      if(url.protocol!=='https:'||url.username||url.password)throw Error('请使用不含账号密码的 HTTPS 地址');
      if(url.pathname.endsWith('/'))url.pathname+=asset;
      try{return await send('plugin_backup',{query:url.href});}
      catch(e){if(source==='custom')throw e;}
    }
    throw Error('未找到鸿蒙 ARM64 插件备份，当前使用内置声码器');
  }
  async function invoke(cmd,a={}){
    switch(cmd){
      case 'amap_static':case 'amap_registered':case 'amap_region':
      case 'tdt_registered':case 'tdt_region':case 'tdt_tile':return maps(cmd,a);
      case 'weather':{
        const [longitude,latitude]=xy(a.lon,a.lat);
        return JSON.parse(await get('weather',new URLSearchParams({latitude,longitude,current:'temperature_2m,weather_code',timezone:'auto'}).toString()));
      }
      case 'plugin_backup':return backup(a);
      case 'shell_state':return {desktop:false,tray:false,maximized:false,os:'harmony'};
      case 'start_link':
        clearTimeout(timer);session=a.token;
        await send(cmd,a);void pump(a.token);return;
      case 'stop_link':session='';clearTimeout(timer);return send(cmd);
      case 'sync_hosts':return directory(a);
      case 'lookup_radioid_user':return identity(a.query,a.useSaved);
      case 'lookup_brandmeister_profile':return profile(a);
      case 'get_public_ip':return (await get(a.ipv6?'ipv6':'ipv4')).trim();
      case 'app_update_info':return {repository:'StephenJose-Dai/WavePilot'};
      case 'check_app_update':{
        const r=await latestFeed();
        const latest=r.displayVersion||r.tag_name?.replace(/^v/i,'');
        if(!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(latest)||r.draft||r.prerelease||
          (r.displayVersion&&r.repository!=='StephenJose-Dai/WavePilot'))throw Error('更新清单无效');
        const file='WavePilot-HarmonyOS-NEXT-Phone-Pad-arm64-Unsigned-'+latest+'.hap';
        const asset=r.artifacts?.[file]||r.assets?.find(f=>f.name===file);
        const newer=latest>document.querySelector('meta[name=app-version]').content;
        offer={latest,version:latest,status:newer?(asset?'new':'unavailable'):'current',action:'download',
          notes:r.notes||r.body,file,platform:'harmony-next-arm64',unsigned:true,size:asset?.size,
          sha256:asset?.sha256||asset?.digest?.replace(/^sha256:/,'')};
        return offer;
      }
      case 'cancel_app_update':transferGeneration++;return send(cmd);
      case 'prepare_app_update':
      case 'install_app_update':
        if(offer?.status!=='new'||a.version!==offer.version)throw Error('请重新检查更新');
        {
          const request={name:offer.file,query:offer.version,offset:offer.size,value:offer.sha256};
          if(cmd==='install_app_update')return send(cmd,request);
          const generation=++transferGeneration;
          let last;
          for(const service of ['direct','fast1','fast2']){
            if(generation!==transferGeneration)throw Error('已取消下载');
            if(last)for(const f of transfers)f({payload:{phase:'retry',version:request.query,total:request.offset}});
            try{return await send(cmd,{...request,service});}
            catch(e){if(/取消|写入|空间|未响应/.test(e.message))throw e;last=e;}
          }
          throw last;
        }
      default:return send(cmd,a);
    }
  }
  window.__TAURI__={opener:{openUrl:query=>send('open_https',{query})},core:{invoke},event:{listen:async(name,f)=>{
    if(name==='app-update-progress'){transfers.add(f);return ()=>transfers.delete(f);}
    if(name==='radio-link')listeners.add(f);return ()=>listeners.delete(f);
  }}};
})();
