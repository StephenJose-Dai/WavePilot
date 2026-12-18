'use strict';
// Local ArkWeb page only. Display code shares the desktop/mobile command contract.
(()=>{
  const requests=new Map(),listeners=new Set(),watches=new Map();
  let port,seq=0,watchId=0,session='',timer=0;
  let ready;
  const connected=new Promise(ok=>{ready=ok;});
  window.addEventListener('message',e=>{
    if(port||e.data!=='WavePilot'||e.ports.length!==1)return;
    port=e.ports[0];
    port.onmessage=event=>{
      const packet=JSON.parse(event.data);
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
      },!port?15000:cmd==='device_access'||cmd==='locate'?90000:30000);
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
  function locate(ok,fail){
    fixing??=send('locate').finally(()=>{fixing=null;});
    fixing.then(ok,e=>fail?.({code:e.message==='denied'?1:2,message:e.message}));
  }
  const geo={
    getCurrentPosition:locate,
    watchPosition(ok,fail){
      const id=++watchId;
      const tick=()=>locate(p=>{if(watches.has(id))ok(p);},e=>{if(watches.has(id))fail?.(e);});
      watches.set(id,setInterval(tick,10000));tick();return id;
    },
    clearWatch(id){clearInterval(watches.get(id));watches.delete(id);}
  };
  Object.defineProperty(navigator,'geolocation',{value:geo});
  Object.defineProperty(navigator,'permissions',{value:{query:async({name})=>({
    state:await send('device_access',{kind:name==='microphone'?'mic':'location',request:false})
  })}});
  const get=(service,query='')=>send('fetch',{service,query});
  async function identity(query){
    query=query.trim().toUpperCase();
    const root=JSON.parse(await get('radioid',query));
    const candidates=root.results||root.data||(Array.isArray(root)?root:[root]);
    for(const r of candidates){
      const dmrId=String(r.id||r.radio_id||r.radioid||r.dmr_id||r.RADIO_ID||'');
      const callsign=String(r.callsign||r.call||r.CALLSIGN||'').toUpperCase();
      if(!dmrId||!callsign||(dmrId!==query&&callsign!==query))continue;
      const name=r.full_name||r.display_name||r.name||[r.fname||r.first_name,r.surname||r.last_name].filter(Boolean).join(' ');
      const city=r.city,state=r.state||r.province,country=r.country;
      return {callsign,dmrId,name,city,state,country,qth:[city,state,country].filter(Boolean).join(' · ')};
    }
    throw Error('未找到精确匹配的 RadioID 登记资料');
  }
  async function profile(a){
    const account=JSON.parse(await get('bm',a.callsign));
    const hotspotId=String(a.dmrId||'')+(/^\d{2}$/.test(a.essid)?a.essid:'');
    const devices=await get('bmdevices',a.callsign).then(JSON.parse).catch(()=>[]);
    const p=a.useSaved&&hotspotId?await get('bmprofile',hotspotId).then(JSON.parse).catch(()=>null):null;
    return {accountFound:!!account,username:account?.username,name:account?.name,hotspotId,devices:Array.isArray(devices)?devices:[],
      profileLoaded:!!p,staticTalkgroups:p?.staticSubscriptions||[],dynamicTalkgroups:p?.dynamicSubscriptions||[]};
  }
  async function directory({mode,customUrl}){
    const file={REF:'dplus.txt',XRF:'dextra.txt',DCS:'dcs.txt',DMR:'DMRHosts.txt',YSF:'YSFHosts.txt',FCS:'FCSHosts.txt',M17:'M17Hosts-full.csv',P25:'P25Hosts.txt',NXDN:'NXDNHosts.txt'}[mode];
    if(!file)throw Error('请手动添加服务器');
    const text=customUrl?await fetch(customUrl.replace(/\/+$/,'')+'/'+file,{credentials:'omit'}).then(r=>r.text()):await get('directory',file);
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
    return {hosts,cached:false};
  }
  async function invoke(cmd,a={}){
    switch(cmd){
      case 'shell_state':return {desktop:false,tray:false,maximized:false,os:'harmony'};
      case 'start_link':
        clearTimeout(timer);session=a.token;
        await send(cmd,a);void pump(a.token);return;
      case 'stop_link':session='';clearTimeout(timer);return send(cmd);
      case 'sync_hosts':return directory(a);
      case 'lookup_radioid_user':return identity(a.query);
      case 'lookup_brandmeister_profile':return profile(a);
      case 'get_public_ip':return (await get(a.ipv6?'ipv6':'ipv4')).trim();
      case 'app_update_info':return {repository:'StephenJose-Dai/WavePilot'};
      case 'check_app_update':{
        const r=JSON.parse(await get('release')),latest=r.tag_name.replace(/^v/i,'');
        if(!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(latest))throw Error('版本号格式无效');
        const newer=latest>document.querySelector('meta[name=app-version]').content;
        const hap=r.assets?.some(f=>f.name.endsWith('.hap')&&!/unsigned/i.test(f.name));
        return {latest,version:latest,status:newer?(hap?'new':'unavailable'):'current',action:'release',notes:r.body};
      }
      default:return send(cmd,a);
    }
  }
  window.__TAURI__={core:{invoke},event:{listen:async(name,f)=>{
    if(name==='radio-link')listeners.add(f);return ()=>listeners.delete(f);
  }}};
})();
